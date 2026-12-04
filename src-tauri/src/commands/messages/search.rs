use std::collections::{HashMap, HashSet};

use futures_util::stream::{self, StreamExt};
use tauri::State;
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::commands::messages::{
    classify_attachment_kind, is_executable_filename,
};
use crate::commands::{
    get_profiles_cached, AppError, AppState, ConversationSharedItemsDto, SearchResultsDto,
};
use crate::state::media_cache::MediaDescriptor;
use crate::state::search_index::{extract_http_urls, parse_search_query, IndexedMessage};
use crate::supabase::ProfileRow;

use super::{decrypt_envelope_in_memory, preload_conversation_epochs};

const GLOBAL_HYDRATE_CAP_PER_CONV: usize = 200;
const SINGLE_CONV_MAX_PAGES_PER_CALL: usize = 5;
const GLOBAL_HYDRATE_CONCURRENCY: usize = 4;

async fn hydrate_conversation_for_search(
    state: &AppState,
    sess: &crate::platform::dpapi::DpapiProtectedSession,
    cid: Uuid,
    max_pages: usize,
    max_total_hydrated: Option<usize>,
) -> Result<(), AppError> {
    if state.search_index.is_fully_synced(cid) {
        return Ok(());
    }
    for _ in 0..max_pages {
        if let Some(cap) = max_total_hydrated {
            if state.search_index.hydrated_count(cid) >= cap {
                break;
            }
        }
        let cursor = state.search_index.oldest_cursor(cid);
        let (before_ts, before_id) = match cursor {
            Some((ts, id)) => (Some(ts), Some(id)),
            None => (None, None),
        };
        let rows = state
            .supabase
            .list_messages(&sess.supabase_access_token, cid, 100, before_ts, before_id)
            .await?;
        let page_len = rows.len();
        let reached_end = page_len < 100;
        let oldest = rows
            .iter()
            .map(|r| (r.created_at, r.id))
            .min();

        if !rows.is_empty() {
            let user_ids: Vec<Uuid> = rows
                .iter()
                .map(|r| r.sender_id)
                .collect::<HashSet<_>>()
                .into_iter()
                .collect();
            let needed_epochs: Vec<i32> = rows
                .iter()
                .filter(|r| !r.is_removed)
                .map(|r| r.epoch)
                .collect::<HashSet<_>>()
                .into_iter()
                .collect();
            let (profiles, epoch_keys): (HashMap<Uuid, ProfileRow>, HashMap<i32, [u8; 32]>) =
                tokio::try_join!(
                    get_profiles_cached(state, &sess.supabase_access_token, &user_ids),
                    preload_conversation_epochs(state, sess, cid, &needed_epochs),
                )?;

            let now = chrono::Utc::now();
            for row in rows {
                if row.is_removed {
                    continue;
                }
                let Some(env) = decrypt_envelope_in_memory(&row, &epoch_keys, &profiles) else {
                    continue;
                };
                if env.expires_at.is_some_and(|exp| exp <= now) {
                    continue;
                }
                let (sender_username, sender_display_name) = profiles
                    .get(&row.sender_id)
                    .map(|p| (p.username.clone(), p.display_name.clone()))
                    .unwrap_or_default();
                let text_raw = env.text.as_deref().unwrap_or("");
                let file_raw = env.attachment.as_ref().map(|a| a.file_name.as_str());
                if text_raw.is_empty() && file_raw.is_none() {
                    continue;
                }
                if let (Some(att), Some(obj_path)) =
                    (env.attachment.as_ref(), row.media_object_path.as_ref())
                {
                    state.media_descriptor_cache.insert(
                        row.conversation_id,
                        row.id,
                        MediaDescriptor {
                            epoch: row.epoch,
                            media_object_path: obj_path.clone(),
                            attachment: att.clone(),
                            expires_at: env.expires_at,
                        },
                    );
                }
                let attachment_kind = env
                    .attachment
                    .as_ref()
                    .map(|a| classify_attachment_kind(&a.mime_type));
                state.search_index.upsert_indexed(IndexedMessage {
                    message_id: row.id,
                    conversation_id: row.conversation_id,
                    sender_id: row.sender_id,
                    sender_username_lower: sender_username.to_lowercase(),
                    sender_username,
                    sender_display_name_lower: sender_display_name.to_lowercase(),
                    sender_display_name,
                    created_at: row.created_at,
                    text: Zeroizing::new(text_raw.to_string()),
                    text_lower: Zeroizing::new(text_raw.to_lowercase()),
                    file_name: file_raw.map(|f| Zeroizing::new(f.to_string())),
                    file_name_lower: file_raw.map(|f| Zeroizing::new(f.to_lowercase())),
                    attachment_kind,
                    attachment_mime_type: env.attachment.as_ref().map(|a| a.mime_type.clone()),
                    attachment_size_bytes: env.attachment.as_ref().map(|a| a.size_bytes),
                    attachment_is_executable: env
                        .attachment
                        .as_ref()
                        .is_some_and(|a| is_executable_filename(&a.file_name)),
                    attachment_is_spoiler: env.attachment.as_ref().is_some_and(|a| a.is_spoiler),
                    attachment_width: env.attachment.as_ref().and_then(|a| a.width),
                    attachment_height: env.attachment.as_ref().and_then(|a| a.height),
                    expires_at: env.expires_at,
                    extracted_urls: extract_http_urls(&super::super::spoiler::mask_spoilers(
                        text_raw,
                    )),
                });
            }
        }
        state
            .search_index
            .mark_page_synced(cid, oldest, page_len, reached_end);
        if reached_end {
            break;
        }
    }
    Ok(())
}

pub async fn search_messages_core(
    state: &AppState,
    query: &str,
    conversation_id: Option<&str>,
    limit: usize,
) -> Result<SearchResultsDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let trimmed = query.trim();
    let target_cid = match conversation_id {
        Some(raw) if !raw.trim().is_empty() => Some(
            Uuid::parse_str(raw.trim())
                .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?,
        ),
        _ => None,
    };
    let parsed_preview = parse_search_query(trimmed);
    if trimmed.is_empty()
        || (parsed_preview.free_text.is_empty() && !parsed_preview.has_any_valid_filter())
    {
        return Ok(SearchResultsDto {
            hits: Vec::new(),
            total_matches: 0,
            synced_conversations: 0,
            invalid_filters: parsed_preview.invalid_filters,
        });
    }

    let conv_ids: Vec<Uuid> = match target_cid {
        Some(cid) => vec![cid],
        None => state
            .supabase
            .list_conversations_for_user(&sess.supabase_access_token, sess.user_id)
            .await?
            .into_iter()
            .map(|c| c.id)
            .collect(),
    };

    let synced_conversations = conv_ids.len();
    if let Some(cid) = target_cid {
        hydrate_conversation_for_search(state, &sess, cid, SINGLE_CONV_MAX_PAGES_PER_CALL, None)
            .await?;
    } else {
        let results: Vec<Result<(), AppError>> = stream::iter(conv_ids.into_iter().map(|cid| {
            hydrate_conversation_for_search(
                state,
                &sess,
                cid,
                2,
                Some(GLOBAL_HYDRATE_CAP_PER_CONV),
            )
        }))
        .buffer_unordered(GLOBAL_HYDRATE_CONCURRENCY)
        .collect()
        .await;
        for res in results {
            res?;
        }
    }

    let clamped_limit = limit.clamp(1, 200);
    let (hits, total_matches, invalid_filters) = state.search_index.search_with_filters(
        trimmed,
        target_cid,
        clamped_limit,
        sess.user_id,
        &sess.contact_nicknames,
        chrono::Utc::now(),
        None,
    );
    Ok(SearchResultsDto {
        hits,
        total_matches,
        synced_conversations,
        invalid_filters,
    })
}

#[tauri::command]
pub async fn search_messages(
    state: State<'_, AppState>,
    query: String,
    conversation_id: Option<String>,
    limit: Option<usize>,
) -> Result<SearchResultsDto, AppError> {
    search_messages_core(
        &state,
        &query,
        conversation_id.as_deref(),
        limit.unwrap_or(50),
    )
    .await
}

const SHARED_ITEMS_MAX_PAGES_PER_CALL: usize = 25;

pub async fn conversation_list_shared_items_core(
    state: &AppState,
    conversation_id: &str,
) -> Result<ConversationSharedItemsDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(conversation_id.trim())
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
    let members = state
        .supabase
        .list_conversation_members(&sess.supabase_access_token, cid)
        .await?;
    if !members.iter().any(|m| m.user_id == sess.user_id) {
        return Err(AppError::new("FORBIDDEN", "Not a conversation member."));
    }
    hydrate_conversation_for_search(state, &sess, cid, SHARED_ITEMS_MAX_PAGES_PER_CALL, None)
        .await?;
    Ok(state.search_index.list_shared_items(cid))
}

#[tauri::command]
pub async fn conversation_list_shared_items(
    state: State<'_, AppState>,
    conversation_id: String,
) -> Result<ConversationSharedItemsDto, AppError> {
    conversation_list_shared_items_core(&state, &conversation_id).await
}
