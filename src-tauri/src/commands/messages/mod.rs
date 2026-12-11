use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::time::Instant;

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use chrono::{DateTime, Utc};
use tauri::{AppHandle, Emitter, Runtime, State};
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::crypto::aead::{
    encrypt_and_sign_message, encrypt_media_attachment, verify_and_decrypt_message,
    AttachmentMetadata, DecryptionStatus, EncryptedMessageEnvelope, SystemNoticeEnvelope,
};
use crate::crypto::keys::{generate_epoch_key, wrap_epoch_key_for_recipient};
use crate::platform::clipboard::sanitize_download_filename;
use crate::platform::dpapi::{epoch_cache_key, DpapiProtectedSession};
use crate::state::media_cache::MediaDescriptor;
use crate::supabase::postgrest::WrappedKeyRpcItem;
use crate::supabase::{
    ConversationRow, MessageRow, PinnedMessageRow,
};

use crate::commands::conversations::ensure_epoch_key;
use crate::commands::{
    get_profile_cached, get_profiles_cached, refresh_taskbar_badge, resolve_avatar_url,
    AppError, AppState, BatchRemoveMessagesDto, ConversationMeta, InitialConversationLoadDto,
    LinkPreviewDto, MessageDto, MessageReplyPreviewDto, PinnedMessageDto, SeenReceiptDto,
    SystemNoticeDto,
};

pub mod bookmarks;
pub mod link_preview;
pub mod media;
pub mod pins;
pub mod polls;
pub mod reactions;
pub mod search;

pub use bookmarks::*;
pub use link_preview::*;
pub use media::*;
pub use pins::*;
pub use polls::*;
pub use reactions::*;
pub use search::*;

pub(super) fn to_fixed_32(bytes: &[u8]) -> Result<[u8; 32], AppError> {
    bytes
        .try_into()
        .map_err(|_| AppError::new("CRYPTO_ERROR", "Invalid 32-byte key"))
}

pub(crate) fn spoiler_media_label(mime_type: &str) -> &'static str {
    match mime_type {
        "video/mp4" | "video/webm" => "[Spoiler video]",
        _ => "[Spoiler photo]",
    }
}

pub(crate) fn compute_message_expires_at(
    ttl_seconds: Option<i32>,
    now: DateTime<Utc>,
) -> Option<DateTime<Utc>> {
    let ttl = ttl_seconds?;
    if ttl <= 0 {
        return None;
    }
    DateTime::from_timestamp(now.timestamp() + i64::from(ttl), 0)
}

pub(crate) fn system_notice_to_dto(notice: &SystemNoticeEnvelope) -> SystemNoticeDto {
    match notice {
        SystemNoticeEnvelope::DisappearingTimerChanged { ttl_seconds } => {
            SystemNoticeDto::DisappearingTimerChanged {
                ttl_seconds: *ttl_seconds,
            }
        }
        SystemNoticeEnvelope::ChatBackgroundChanged { is_reset } => {
            SystemNoticeDto::ChatBackgroundChanged {
                is_reset: *is_reset,
            }
        }
        SystemNoticeEnvelope::GroupNameChanged { new_name } => SystemNoticeDto::GroupNameChanged {
            new_name: new_name.clone(),
        },
        SystemNoticeEnvelope::GroupAvatarChanged { is_removed } => {
            SystemNoticeDto::GroupAvatarChanged {
                is_removed: *is_removed,
            }
        }
    }
}

pub(crate) fn system_notice_dto_preview(notice: &SystemNoticeDto) -> String {
    match notice {
        SystemNoticeDto::DisappearingTimerChanged { ttl_seconds: None } => {
            "Disappearing messages turned off".to_string()
        }
        SystemNoticeDto::DisappearingTimerChanged {
            ttl_seconds: Some(3600),
        } => "Disappearing messages set to 1h".to_string(),
        SystemNoticeDto::DisappearingTimerChanged {
            ttl_seconds: Some(86400),
        } => "Disappearing messages set to 24h".to_string(),
        SystemNoticeDto::DisappearingTimerChanged {
            ttl_seconds: Some(604800),
        } => "Disappearing messages set to 7d".to_string(),
        SystemNoticeDto::DisappearingTimerChanged {
            ttl_seconds: Some(secs),
        } => format!("Disappearing messages set to {secs}s"),
        SystemNoticeDto::ChatBackgroundChanged { is_reset: false } => {
            "Changed the chat background".to_string()
        }
        SystemNoticeDto::ChatBackgroundChanged { is_reset: true } => {
            "Reset the chat background to default".to_string()
        }
        SystemNoticeDto::GroupNameChanged { new_name } => {
            format!("Changed the group name to \"{new_name}\"")
        }
        SystemNoticeDto::GroupAvatarChanged { is_removed: false } => {
            "Changed the group avatar".to_string()
        }
        SystemNoticeDto::GroupAvatarChanged { is_removed: true } => {
            "Removed the group avatar".to_string()
        }
    }
}

pub(crate) fn system_notice_preview(notice: &SystemNoticeEnvelope) -> String {
    system_notice_dto_preview(&system_notice_to_dto(notice))
}

pub(crate) fn sanitize_and_validate_reply_quote(
    raw: Option<String>,
    has_reply: bool,
) -> Result<Option<String>, AppError> {
    let Some(raw_text) = raw else {
        return Ok(None);
    };
    if !has_reply {
        return Err(AppError::new(
            "VALIDATION_ERROR",
            "Quoted excerpt requires a reply target message.",
        ));
    }
    let trimmed = raw_text.trim();
    if trimmed.is_empty() {
        return Err(AppError::new(
            "VALIDATION_ERROR",
            "Quoted excerpt cannot be empty.",
        ));
    }
    if trimmed.chars().count() > 300 || !crate::crypto::aead::is_valid_reply_quote_text(trimmed) {
        return Err(AppError::new(
            "VALIDATION_ERROR",
            "Quoted excerpt must be 1 to 300 characters without invalid control characters.",
        ));
    }
    let masked = super::spoiler::mask_spoilers(trimmed);
    let final_masked = if masked.chars().count() > 300 {
        let truncated: String = masked.chars().take(299).collect();
        format!("{truncated}…")
    } else {
        masked
    };
    if !crate::crypto::aead::is_valid_reply_quote_text(&final_masked) {
        return Err(AppError::new(
            "VALIDATION_ERROR",
            "Quoted excerpt contains invalid content.",
        ));
    }
    Ok(Some(final_masked))
}

fn verified_reply_quote(raw_quote: Option<&str>) -> Option<String> {
    raw_quote
        .map(super::spoiler::mask_spoilers)
        .filter(|q| crate::crypto::aead::is_valid_reply_quote_text(q))
}

/// Atomically rotates the group epoch key if a prior voluntary leave flagged `needs_rekey`.
/// If a concurrent sender wins the rotation race first, unwraps and adopts the winner's key.
pub(super) async fn ensure_group_rekeyed_for_send(
    state: &AppState,
    sess: &DpapiProtectedSession,
    conv: &ConversationRow,
) -> Result<(i32, [u8; 32]), AppError> {
    if !conv.is_group || !conv.needs_rekey {
        let key = ensure_epoch_key(state, conv.id, conv.current_epoch).await?;
        return Ok((conv.current_epoch, key));
    }

    let members = state
        .supabase
        .list_conversation_members(&sess.supabase_access_token, conv.id)
        .await?;
    let expected_epoch = conv.current_epoch;
    let next_epoch = expected_epoch + 1;
    let new_epoch_key = generate_epoch_key();

    let member_ids: Vec<Uuid> = members.iter().map(|m| m.user_id).collect();
    let profiles_map =
        super::get_profiles_cached(state, &sess.supabase_access_token, &member_ids).await?;
    let mut wrapped_items = Vec::with_capacity(members.len());
    for m in &members {
        let prof = match profiles_map.get(&m.user_id) {
            Some(p) => p.clone(),
            None => get_profile_cached(state, &sess.supabase_access_token, m.user_id).await?,
        };
        let rec_pub = to_fixed_32(&prof.public_enc_key)?;
        let bundle = wrap_epoch_key_for_recipient(
            conv.id,
            next_epoch,
            &new_epoch_key,
            m.user_id,
            &rec_pub,
            sess.user_id,
            &sess.ed25519_private_key,
        )
        .map_err(|_| AppError::new("CRYPTO_ERROR", "Post-leave epoch key wrapping failed"))?;

        wrapped_items.push(WrappedKeyRpcItem {
            recipient_id: m.user_id,
            ephemeral_pub_key_b64: B64.encode(bundle.ephemeral_pub_key),
            nonce_b64: B64.encode(bundle.nonce),
            wrapped_key_b64: B64.encode(bundle.wrapped_key),
            signature_b64: B64.encode(bundle.signature),
        });
    }

    let saved = state
        .supabase
        .rpc_rotate_group_epoch_key(
            &sess.supabase_access_token,
            sess.user_id,
            conv.id,
            expected_epoch,
            &wrapped_items,
        )
        .await?;

    // Check if our own wrapped key is the stored one (we won the rotation) or another sender beat us.
    let key_rows = state
        .supabase
        .list_member_keys_for_recipient(&sess.supabase_access_token, conv.id, sess.user_id)
        .await?;
    let we_won = saved.current_epoch == next_epoch
        && key_rows
            .iter()
            .any(|k| k.epoch == next_epoch && k.distributor_id == sess.user_id);

    if we_won {
        let conv_id = conv.id;
        let ep_val = *new_epoch_key;
        state
            .mutate_session_for_user(sess.user_id, move |cur| {
                cur.cached_epoch_keys
                    .insert(epoch_cache_key(conv_id, next_epoch), ep_val);
            })
            .await?;
        Ok((next_epoch, *new_epoch_key))
    } else {
        let winner_key = ensure_epoch_key(state, conv.id, saved.current_epoch).await?;
        Ok((saved.current_epoch, winner_key))
    }
}

pub async fn get_seen_receipts_for_messages(
    state: &AppState,
    conversation_id: Uuid,
    message_ids: &[Uuid],
) -> Result<HashMap<Uuid, Vec<SeenReceiptDto>>, AppError> {
    let sess = state.ensure_active_session().await?;
    build_seen_map_for_messages(state, &sess.supabase_access_token, conversation_id, message_ids)
        .await
}

async fn resolve_reply_preview(
    state: &AppState,
    row: &MessageRow,
    parent_id: Uuid,
    reply_quote_text: Option<&str>,
    reply_to_expires_at: Option<DateTime<Utc>>,
) -> Result<MessageReplyPreviewDto, ()> {
    if parent_id == row.id {
        return Err(());
    }
    let sess = state.active_session().map_err(|_| ())?;
    let Ok(parent_row) = state
        .supabase
        .get_message(&sess.supabase_access_token, parent_id)
        .await
    else {
        let missing_status = if reply_to_expires_at.is_some_and(|exp| exp <= Utc::now()) {
            DecryptionStatus::Expired
        } else {
            DecryptionStatus::VerificationFailed
        };
        return Ok(MessageReplyPreviewDto {
            message_id: parent_id.to_string(),
            sender_id: String::new(),
            sender_display_name: "Unknown".to_string(),
            status: missing_status,
            text: None,
            quoted_text: None,
            has_attachment: false,
            attachment_mime: None,
            attachment_is_spoiler: false,
            is_edited: false,
        });
    };

    if parent_row.conversation_id != row.conversation_id {
        return Err(());
    }

    let sender_display_name = get_profile_cached(state, &sess.supabase_access_token, parent_row.sender_id)
        .await
        .map(|p| p.display_name)
        .unwrap_or_else(|_| "Member".to_string());

    if parent_row.is_removed {
        return Ok(MessageReplyPreviewDto {
            message_id: parent_id.to_string(),
            sender_id: parent_row.sender_id.to_string(),
            sender_display_name,
            status: DecryptionStatus::Removed,
            text: None,
            quoted_text: None,
            has_attachment: false,
            attachment_mime: None,
            attachment_is_spoiler: false,
            is_edited: parent_row.is_edited,
        });
    }

    let failed_preview = MessageReplyPreviewDto {
        message_id: parent_id.to_string(),
        sender_id: parent_row.sender_id.to_string(),
        sender_display_name: sender_display_name.clone(),
        status: DecryptionStatus::VerificationFailed,
        text: None,
        quoted_text: None,
        has_attachment: false,
        attachment_mime: None,
        attachment_is_spoiler: false,
        is_edited: parent_row.is_edited,
    };

    let (Some(n), Some(c), Some(s)) =
        (&parent_row.nonce, &parent_row.ciphertext, &parent_row.signature)
    else {
        return Ok(failed_preview);
    };
    let Ok(epoch_key) = ensure_epoch_key(state, parent_row.conversation_id, parent_row.epoch).await
    else {
        return Ok(failed_preview);
    };
    let Ok(sender_prof) = get_profile_cached(state, &sess.supabase_access_token, parent_row.sender_id).await
    else {
        return Ok(failed_preview);
    };
    let Ok(sender_sign_pub) = to_fixed_32(&sender_prof.public_sign_key) else {
        return Ok(failed_preview);
    };

    match verify_and_decrypt_message(
        parent_row.conversation_id,
        parent_row.id,
        parent_row.epoch,
        &epoch_key,
        &sender_sign_pub,
        n,
        c,
        s,
    ) {
        Ok(env) => {
            if env.expires_at != parent_row.expires_at {
                return Ok(failed_preview);
            }
            if parent_row.expires_at.is_some_and(|exp| exp <= Utc::now()) {
                return Ok(MessageReplyPreviewDto {
                    message_id: parent_id.to_string(),
                    sender_id: parent_row.sender_id.to_string(),
                    sender_display_name,
                    status: DecryptionStatus::Expired,
                    text: None,
                    quoted_text: None,
                    has_attachment: false,
                    attachment_mime: None,
                    attachment_is_spoiler: false,
                    is_edited: parent_row.is_edited,
                });
            }
            Ok(MessageReplyPreviewDto {
                message_id: parent_id.to_string(),
                sender_id: parent_row.sender_id.to_string(),
                sender_display_name,
                status: DecryptionStatus::Verified,
                text: env
                    .text
                    .map(|t| super::spoiler::mask_spoilers(&t))
                    .or_else(|| env.poll.as_ref().map(|p| format!("Poll: {}", p.question))),
                quoted_text: verified_reply_quote(reply_quote_text),
                has_attachment: env.attachment.is_some(),
                attachment_is_spoiler: env.attachment.as_ref().is_some_and(|a| a.is_spoiler),
                attachment_mime: env.attachment.map(|a| a.mime_type),
                is_edited: parent_row.is_edited,
            })
        }
        Err(_) => Ok(failed_preview),
    }
}

pub(super) async fn resolve_conversation_meta(
    state: &AppState,
    sess: &DpapiProtectedSession,
    cid: Uuid,
) -> Result<crate::state::ConversationMeta, AppError> {
    if let Some(meta) = state
        .conversation_summary_cache
        .get_meta(cid)
        .filter(|m| !m.member_ids.is_empty())
    {
        return Ok(meta);
    }
    let (conv, members) = tokio::try_join!(
        state
            .supabase
            .get_conversation_by_id(&sess.supabase_access_token, cid),
        state
            .supabase
            .list_conversation_members(&sess.supabase_access_token, cid),
    )?;
    let is_self_note = crate::commands::is_self_conversation(&conv, &members, sess.user_id);
    let meta = crate::state::ConversationMeta {
        is_group: conv.is_group,
        is_self_note,
        host_id: conv.host_id,
        member_ids: members.into_iter().map(|m| m.user_id).collect(),
        updated_at: conv.updated_at,
    };
    state
        .conversation_summary_cache
        .insert_meta(cid, meta.clone());
    Ok(meta)
}

pub(super) fn build_seen_map_from_rows(
    reads: &[crate::supabase::MessageReadRow],
    profiles: &HashMap<Uuid, crate::supabase::ProfileRow>,
) -> HashMap<Uuid, Vec<SeenReceiptDto>> {
    let mut out: HashMap<Uuid, Vec<SeenReceiptDto>> = HashMap::new();
    for r in reads {
        if let Some(prof) = profiles.get(&r.user_id) {
            let avatar_url = resolve_avatar_url(&prof.avatar_path);
            out.entry(r.message_id).or_default().push(SeenReceiptDto {
                user_id: r.user_id.to_string(),
                username: prof.username.clone(),
                display_name: prof.display_name.clone(),
                avatar_url,
                seen_at: r.seen_at,
            });
        }
    }
    out
}

pub(super) async fn build_seen_map_for_messages(
    state: &AppState,
    access_token: &str,
    conversation_id: Uuid,
    message_ids: &[Uuid],
) -> Result<HashMap<Uuid, Vec<SeenReceiptDto>>, AppError> {
    if message_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let reads = state
        .supabase
        .list_message_reads_for_messages(access_token, conversation_id, message_ids)
        .await?;
    let reader_ids: Vec<Uuid> = reads.iter().map(|r| r.user_id).collect();
    let profiles = get_profiles_cached(state, access_token, &reader_ids).await?;
    Ok(build_seen_map_from_rows(&reads, &profiles))
}

pub(super) async fn decrypt_message_row_with_options(
    state: &AppState,
    row: MessageRow,
    is_new_insert: bool,
) -> Result<MessageDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let msg_id = row.id;
    let conv_id = row.conversation_id;
    if is_new_insert {
        let empty_pins = HashMap::new();
        return decrypt_message_row_with_context(
            state,
            &sess,
            row,
            &empty_pins,
            Vec::new(),
            true,
        )
        .await;
    }
    let single_msg_ids = [msg_id];
    let ((_, pinned_map), seen_map, reactions_res) = tokio::join!(
        resolve_pinned_map(state, conv_id),
        build_seen_map_for_messages(state, &sess.supabase_access_token, conv_id, &single_msg_ids),
        hydrate_reactions_for_message(state, &sess, conv_id, msg_id),
    );
    let seen_by = seen_map?.get(&msg_id).cloned().unwrap_or_default();
    let mut dto =
        decrypt_message_row_with_context(state, &sess, row, &pinned_map, seen_by, false).await?;
    if !dto.is_removed && dto.status == DecryptionStatus::Verified {
        if let Ok(reactions) = reactions_res {
            dto.reactions = reactions;
        }
    }
    Ok(dto)
}

pub(super) async fn decrypt_message_row(
    state: &AppState,
    row: MessageRow,
) -> Result<MessageDto, AppError> {
    decrypt_message_row_with_options(state, row, false).await
}

async fn decrypt_message_row_with_context(
    state: &AppState,
    sess: &DpapiProtectedSession,
    row: MessageRow,
    pinned_map: &HashMap<Uuid, (PinnedMessageRow, String)>,
    seen_by: Vec<SeenReceiptDto>,
    is_new_insert: bool,
) -> Result<MessageDto, AppError> {
    if row.is_removed {
        let sender = get_profile_cached(state, &sess.supabase_access_token, row.sender_id).await?;
        let sender_avatar_url = resolve_avatar_url(&sender.avatar_path);
        state.media_cache.remove(row.conversation_id, row.id);
        state.media_descriptor_cache.remove(row.conversation_id, row.id);
        return Ok(MessageDto {
            id: row.id.to_string(),
            conversation_id: row.conversation_id.to_string(),
            sender_id: row.sender_id.to_string(),
            sender_username: sender.username,
            sender_display_name: sender.display_name,
            sender_avatar_url,
            epoch: row.epoch,
            status: DecryptionStatus::Removed,
            text: None,
            attachment: None,
            reply_to: None,
            is_forwarded: false,
            is_pinned: false,
            pinned_at: None,
            pinned_by_display_name: None,
            is_edited: row.is_edited,
            edited_at: row.edited_at,
            is_removed: true,
            removed_at: row.removed_at,
            created_at: row.created_at,
            seen_by,
            reactions: Vec::new(),
            poll: None,
            link_preview: None,
            expires_at: None,
            system_notice: None,
        });
    }

    let (sender, epoch_key_res) = tokio::join!(
        get_profile_cached(state, &sess.supabase_access_token, row.sender_id),
        ensure_epoch_key(state, row.conversation_id, row.epoch),
    );
    let sender = sender?;
    let sender_avatar_url = resolve_avatar_url(&sender.avatar_path);

    let (Some(nonce), Some(ciphertext), Some(signature)) =
        (&row.nonce, &row.ciphertext, &row.signature)
    else {
        return Ok(failed_message_dto(row, sender.username, sender.display_name, sender_avatar_url, seen_by));
    };

    let Ok(epoch_key) = epoch_key_res else {
        return Ok(failed_message_dto(row, sender.username, sender.display_name, sender_avatar_url, seen_by));
    };

    let Ok(sender_sign_pub) = to_fixed_32(&sender.public_sign_key) else {
        return Ok(failed_message_dto(row, sender.username, sender.display_name, sender_avatar_url, seen_by));
    };

    let envelope = match verify_and_decrypt_message(
        row.conversation_id,
        row.id,
        row.epoch,
        &epoch_key,
        &sender_sign_pub,
        nonce,
        ciphertext,
        signature,
    ) {
        Ok(env) if env.expires_at == row.expires_at => env,
        _ => {
            return Ok(failed_message_dto(
                row,
                sender.username,
                sender.display_name,
                sender_avatar_url,
                seen_by,
            ));
        }
    };

    let reply_to = if let Some(parent_id) = envelope.reply_to_message_id {
        match resolve_reply_preview(
            state,
            &row,
            parent_id,
            envelope.reply_quote_text.as_deref(),
            envelope.reply_to_expires_at,
        )
        .await
        {
            Ok(preview) => Some(preview),
            Err(()) => {
                return Ok(failed_message_dto(
                    row,
                    sender.username,
                    sender.display_name,
                    sender_avatar_url,
                    seen_by,
                ));
            }
        }
    } else {
        None
    };

    if envelope.attachment.is_some() && row.media_object_path.is_none() {
        return Ok(failed_message_dto(
            row,
            sender.username,
            sender.display_name,
            sender_avatar_url,
            seen_by,
        ));
    }

    let mut attachment_dto = None;
    if let (Some(att_meta), Some(obj_path)) = (&envelope.attachment, &row.media_object_path) {
        state.media_descriptor_cache.insert(
            row.conversation_id,
            row.id,
            MediaDescriptor {
                epoch: row.epoch,
                media_object_path: obj_path.clone(),
                attachment: att_meta.clone(),
                expires_at: envelope.expires_at,
            },
        );

        attachment_dto = Some(build_attachment_dto(row.conversation_id, row.id, att_meta));
    }

    let poll_dto = if let Some(poll_def) = envelope.poll {
        let meta = resolve_conversation_meta(state, sess, row.conversation_id).await?;
        if !meta.is_group {
            return Ok(failed_message_dto(
                row,
                sender.username,
                sender.display_name,
                sender_avatar_url,
                seen_by,
            ));
        }
        if is_new_insert {
            Some(build_empty_poll_state(&poll_def))
        } else {
            let active_member_ids: HashSet<Uuid> = meta.member_ids.into_iter().collect();
            let mut hydrated = hydrate_polls_for_messages(
                state,
                sess,
                row.conversation_id,
                true,
                meta.host_id,
                &active_member_ids,
                &[(row.id, row.sender_id, poll_def)],
            )
            .await?;
            hydrated.remove(&row.id)
        }
    } else {
        None
    };

    let (is_pinned, pinned_at, pinned_by_display_name) = match pinned_map.get(&row.id) {
        Some((pin, name)) => (true, Some(pin.pinned_at), Some(name.clone())),
        None => (false, None, None),
    };

    let dto = MessageDto {
        id: row.id.to_string(),
        conversation_id: row.conversation_id.to_string(),
        sender_id: row.sender_id.to_string(),
        sender_username: sender.username,
        sender_display_name: sender.display_name,
        sender_avatar_url,
        epoch: row.epoch,
        status: DecryptionStatus::Verified,
        text: envelope.text,
        attachment: attachment_dto,
        reply_to,
        is_forwarded: envelope.is_forwarded,
        is_pinned,
        pinned_at,
        pinned_by_display_name,
        is_edited: row.is_edited,
        edited_at: row.edited_at,
        is_removed: false,
        removed_at: None,
        created_at: row.created_at,
        seen_by,
        reactions: Vec::new(),
        poll: poll_dto,
        link_preview: envelope.link_preview.map(to_link_preview_dto),
        expires_at: envelope.expires_at,
        system_notice: envelope.system_notice.as_ref().map(system_notice_to_dto),
    };
    state.search_index.upsert_dto(&dto);
    Ok(dto)
}

fn failed_message_dto(
    row: MessageRow,
    sender_username: String,
    sender_display_name: String,
    sender_avatar_url: Option<String>,
    seen_by: Vec<SeenReceiptDto>,
) -> MessageDto {
    MessageDto {
        id: row.id.to_string(),
        conversation_id: row.conversation_id.to_string(),
        sender_id: row.sender_id.to_string(),
        sender_username,
        sender_display_name,
        sender_avatar_url,
        epoch: row.epoch,
        status: DecryptionStatus::VerificationFailed,
        text: None,
        attachment: None,
        reply_to: None,
        is_forwarded: false,
        is_pinned: false,
        pinned_at: None,
        pinned_by_display_name: None,
        is_edited: row.is_edited,
        edited_at: row.edited_at,
        is_removed: false,
        removed_at: None,
        created_at: row.created_at,
        seen_by,
        reactions: Vec::new(),
        poll: None,
        link_preview: None,
        expires_at: None,
        system_notice: None,
    }
}

pub async fn fetch_and_decrypt_single_message_with_digest(
    state: &AppState,
    _conversation_id: Uuid,
    message_id: Uuid,
    is_new_insert: bool,
) -> Result<(MessageDto, Option<[u8; 32]>), AppError> {
    let sess = state.ensure_active_session().await?;
    let row = state
        .supabase
        .get_message(&sess.supabase_access_token, message_id)
        .await?;
    let digest = match (&row.nonce, &row.ciphertext, &row.signature) {
        (Some(n), Some(ct), Some(sig)) => Some(crate::state::summary_payload_digest(n, ct, sig)),
        _ => None,
    };
    let dto = decrypt_message_row_with_options(state, row, is_new_insert).await?;
    Ok((dto, digest))
}

pub async fn fetch_and_decrypt_single_message(
    state: &AppState,
    conversation_id: Uuid,
    message_id: Uuid,
    is_new_insert: bool,
) -> Result<MessageDto, AppError> {
    let (dto, _) = fetch_and_decrypt_single_message_with_digest(
        state,
        conversation_id,
        message_id,
        is_new_insert,
    )
    .await?;
    Ok(dto)
}

async fn unwrap_and_cache_epoch_rows(
    state: &AppState,
    sess: &DpapiProtectedSession,
    key_rows: Vec<crate::supabase::ConversationMemberKeyRow>,
    keys_by_conv: &mut HashMap<Uuid, HashMap<i32, [u8; 32]>>,
) -> Result<(), AppError> {
    use crate::crypto::keys::{unwrap_epoch_key_for_recipient, WrappedEpochKeyBundle};

    if key_rows.is_empty() {
        return Ok(());
    }
    let dist_ids: Vec<Uuid> = key_rows
        .iter()
        .map(|k| k.distributor_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let dist_profiles =
        get_profiles_cached(state, &sess.supabase_access_token, &dist_ids).await?;

    let mut newly_unwrapped: Vec<(Uuid, i32, [u8; 32])> = Vec::new();
    for kr in key_rows {
        let conv_map = keys_by_conv.entry(kr.conversation_id).or_default();
        if conv_map.contains_key(&kr.epoch) {
            continue;
        }
        let Some(dist) = dist_profiles.get(&kr.distributor_id) else {
            continue;
        };
        let Ok(dist_pub) = to_fixed_32(&dist.public_sign_key) else {
            continue;
        };
        let (Ok(eph), Ok(nonce), Ok(wrapped), Ok(sig)) = (
            to_fixed_32(&kr.ephemeral_pub_key),
            kr.nonce.as_slice().try_into(),
            kr.wrapped_key.as_slice().try_into(),
            kr.signature.as_slice().try_into(),
        ) else {
            continue;
        };
        let bundle = WrappedEpochKeyBundle {
            ephemeral_pub_key: eph,
            nonce,
            wrapped_key: wrapped,
            signature: sig,
        };
        if let Ok(unwrapped) = unwrap_epoch_key_for_recipient(
            kr.conversation_id,
            kr.epoch,
            sess.user_id,
            &sess.x25519_private_key,
            kr.distributor_id,
            &dist_pub,
            &bundle,
        ) {
            conv_map.insert(kr.epoch, *unwrapped);
            newly_unwrapped.push((kr.conversation_id, kr.epoch, *unwrapped));
        }
    }
    if !newly_unwrapped.is_empty() {
        let _ = state
            .mutate_session_if_dirty(sess.user_id, move |cur| {
                let mut changed = false;
                for (cid, ep, k) in newly_unwrapped {
                    let cache_k = epoch_cache_key(cid, ep);
                    if !cur.cached_epoch_keys.contains_key(&cache_k) {
                        cur.cached_epoch_keys.insert(cache_k, k);
                        changed = true;
                    }
                }
                changed
            })
            .await?;
    }
    Ok(())
}

pub(super) async fn preload_multi_conversation_epochs(
    state: &AppState,
    sess: &DpapiProtectedSession,
    epochs_by_conv: &HashMap<Uuid, HashSet<i32>>,
) -> Result<HashMap<Uuid, HashMap<i32, [u8; 32]>>, AppError> {
    let mut keys_by_conv: HashMap<Uuid, HashMap<i32, [u8; 32]>> = HashMap::new();
    let mut missing_cids: Vec<Uuid> = Vec::new();
    for (&cid, epochs) in epochs_by_conv {
        let conv_map = keys_by_conv.entry(cid).or_default();
        let mut missing = false;
        for &ep in epochs {
            if let Some(k) = sess.cached_epoch_keys.get(&epoch_cache_key(cid, ep)) {
                conv_map.insert(ep, *k);
            } else {
                missing = true;
            }
        }
        if missing {
            missing_cids.push(cid);
        }
    }
    if !missing_cids.is_empty() {
        let key_rows = state
            .supabase
            .list_member_keys_for_conversations(&sess.supabase_access_token, &missing_cids, sess.user_id)
            .await?;
        unwrap_and_cache_epoch_rows(state, sess, key_rows, &mut keys_by_conv).await?;
    }
    Ok(keys_by_conv)
}

pub(super) async fn preload_conversation_epochs(
    state: &AppState,
    sess: &DpapiProtectedSession,
    cid: Uuid,
    needed_epochs: &[i32],
) -> Result<HashMap<i32, [u8; 32]>, AppError> {
    let mut epoch_keys: HashMap<i32, [u8; 32]> = HashMap::new();
    let mut missing = false;
    for &ep in needed_epochs {
        if let Some(k) = sess.cached_epoch_keys.get(&epoch_cache_key(cid, ep)) {
            epoch_keys.insert(ep, *k);
        } else {
            missing = true;
        }
    }
    if !missing {
        return Ok(epoch_keys);
    }

    let key_rows = state
        .supabase
        .list_member_keys_for_recipient(&sess.supabase_access_token, cid, sess.user_id)
        .await?;
    let mut by_conv = HashMap::new();
    by_conv.insert(cid, epoch_keys);
    unwrap_and_cache_epoch_rows(state, sess, key_rows, &mut by_conv).await?;
    Ok(by_conv.remove(&cid).unwrap_or_default())
}

pub(super) fn decrypt_envelope_in_memory(
    row: &MessageRow,
    epoch_keys: &HashMap<i32, [u8; 32]>,
    profiles: &HashMap<Uuid, crate::supabase::ProfileRow>,
) -> Option<EncryptedMessageEnvelope> {
    if row.is_removed {
        return None;
    }
    let (Some(nonce), Some(ciphertext), Some(signature)) =
        (&row.nonce, &row.ciphertext, &row.signature)
    else {
        return None;
    };
    let epoch_key = epoch_keys.get(&row.epoch)?;
    let sender = profiles.get(&row.sender_id)?;
    let sender_sign_pub = to_fixed_32(&sender.public_sign_key).ok()?;
    verify_and_decrypt_message(
        row.conversation_id,
        row.id,
        row.epoch,
        epoch_key,
        &sender_sign_pub,
        nonce,
        ciphertext,
        signature,
    )
    .ok()
    .filter(|env| env.expires_at == row.expires_at)
}

fn build_reply_preview_from_parent(
    parent_row: &MessageRow,
    parent_env: Option<&EncryptedMessageEnvelope>,
    reply_quote_text: Option<&str>,
    reply_to_expires_at: Option<DateTime<Utc>>,
    profiles: &HashMap<Uuid, crate::supabase::ProfileRow>,
) -> MessageReplyPreviewDto {
    let sender_display_name = profiles
        .get(&parent_row.sender_id)
        .map(|p| p.display_name.clone())
        .unwrap_or_else(|| "Member".to_string());
    if parent_row.is_removed {
        return MessageReplyPreviewDto {
            message_id: parent_row.id.to_string(),
            sender_id: parent_row.sender_id.to_string(),
            sender_display_name,
            status: DecryptionStatus::Removed,
            text: None,
            quoted_text: None,
            has_attachment: false,
            attachment_mime: None,
            attachment_is_spoiler: false,
            is_edited: parent_row.is_edited,
        };
    }
    match parent_env {
        Some(env)
            if env.expires_at == parent_row.expires_at
                && (reply_to_expires_at.is_none() || parent_row.expires_at == reply_to_expires_at) =>
        {
            if parent_row.expires_at.is_some_and(|exp| exp <= Utc::now()) {
                MessageReplyPreviewDto {
                    message_id: parent_row.id.to_string(),
                    sender_id: parent_row.sender_id.to_string(),
                    sender_display_name,
                    status: DecryptionStatus::Expired,
                    text: None,
                    quoted_text: None,
                    has_attachment: false,
                    attachment_mime: None,
                    attachment_is_spoiler: false,
                    is_edited: parent_row.is_edited,
                }
            } else {
                MessageReplyPreviewDto {
                    message_id: parent_row.id.to_string(),
                    sender_id: parent_row.sender_id.to_string(),
                    sender_display_name,
                    status: DecryptionStatus::Verified,
                    text: env
                        .text
                        .as_deref()
                        .map(super::spoiler::mask_spoilers)
                        .or_else(|| env.poll.as_ref().map(|p| format!("Poll: {}", p.question))),
                    quoted_text: verified_reply_quote(reply_quote_text),
                    has_attachment: env.attachment.is_some(),
                    attachment_mime: env.attachment.as_ref().map(|a| a.mime_type.clone()),
                    attachment_is_spoiler: env.attachment.as_ref().is_some_and(|a| a.is_spoiler),
                    is_edited: parent_row.is_edited,
                }
            }
        }
        _ => MessageReplyPreviewDto {
            message_id: parent_row.id.to_string(),
            sender_id: parent_row.sender_id.to_string(),
            sender_display_name,
            status: DecryptionStatus::VerificationFailed,
            text: None,
            quoted_text: None,
            has_attachment: false,
            attachment_mime: None,
            attachment_is_spoiler: false,
            is_edited: parent_row.is_edited,
        },
    }
}

struct Wave2HydrationData {
    conv_meta: crate::state::ConversationMeta,
    profiles: HashMap<Uuid, crate::supabase::ProfileRow>,
    epoch_keys: HashMap<i32, [u8; 32]>,
    read_rows: Vec<crate::supabase::MessageReadRow>,
    reaction_rows: Vec<crate::supabase::MessageReactionRow>,
    poll_votes: Vec<crate::supabase::PollVoteRow>,
    poll_closures: Vec<crate::supabase::PollClosureRow>,
}

fn decrypt_pass1_rows(
    rows: Vec<MessageRow>,
    epoch_keys: &HashMap<i32, [u8; 32]>,
    profiles: &HashMap<Uuid, crate::supabase::ProfileRow>,
) -> (
    Vec<(MessageRow, Option<EncryptedMessageEnvelope>, bool)>,
    HashMap<Uuid, (MessageRow, Option<EncryptedMessageEnvelope>)>,
    HashSet<Uuid>,
) {
    let in_page_ids: HashSet<Uuid> = rows.iter().map(|r| r.id).collect();
    let mut pass1 = Vec::with_capacity(rows.len());
    let mut in_page_decoded = HashMap::with_capacity(rows.len());
    let mut off_page_reply_set = HashSet::new();

    for row in rows {
        let env = decrypt_envelope_in_memory(&row, epoch_keys, profiles);
        let mut self_ref_failed = false;
        if let Some(ref e) = env {
            if let Some(pid) = e.reply_to_message_id {
                if pid == row.id {
                    self_ref_failed = true;
                } else if !in_page_ids.contains(&pid) {
                    off_page_reply_set.insert(pid);
                }
            }
        }
        in_page_decoded.insert(row.id, (row.clone(), env.clone()));
        pass1.push((row, env, self_ref_failed));
    }

    (pass1, in_page_decoded, off_page_reply_set)
}

async fn hydrate_messages_with_wave2(
    state: &AppState,
    sess: &DpapiProtectedSession,
    cid: Uuid,
    rows: Vec<MessageRow>,
    pinned_map: &HashMap<Uuid, (PinnedMessageRow, String)>,
    mut wave2: Wave2HydrationData,
) -> Result<Vec<MessageDto>, AppError> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }

    let missing_senders: Vec<Uuid> = rows
        .iter()
        .map(|r| r.sender_id)
        .filter(|id| !wave2.profiles.contains_key(id))
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let missing_epochs: Vec<i32> = rows
        .iter()
        .filter(|r| !r.is_removed && !wave2.epoch_keys.contains_key(&r.epoch))
        .map(|r| r.epoch)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();

    if !missing_senders.is_empty() || !missing_epochs.is_empty() {
        let (extra_profs, extra_eps) = tokio::try_join!(
            async {
                if missing_senders.is_empty() {
                    Ok(HashMap::new())
                } else {
                    get_profiles_cached(state, &sess.supabase_access_token, &missing_senders).await
                }
            },
            async {
                if missing_epochs.is_empty() {
                    Ok(HashMap::new())
                } else {
                    preload_conversation_epochs(state, sess, cid, &missing_epochs).await
                }
            }
        )?;
        wave2.profiles.extend(extra_profs);
        wave2.epoch_keys.extend(extra_eps);
    }

    // Pass 1: verify & decrypt all rows in memory (offload batches >= 16 to spawn_blocking).
    let (pass1, in_page_decoded, off_page_reply_set) = if rows.len() >= 16 {
        let eps = wave2.epoch_keys.clone();
        let profs = wave2.profiles.clone();
        tokio::task::spawn_blocking(move || decrypt_pass1_rows(rows, &eps, &profs))
            .await
            .map_err(|_| AppError::new("CRYPTO_ERROR", "Message decryption task failed"))?
    } else {
        decrypt_pass1_rows(rows, &wave2.epoch_keys, &wave2.profiles)
    };

    // Wave 3 (conditional): fetch off-page reply rows + any missing profiles/epochs across replies, reads, reactions, polls.
    let mut off_page_decoded: HashMap<Uuid, (MessageRow, Option<EncryptedMessageEnvelope>)> =
        HashMap::new();
    let off_rows = if off_page_reply_set.is_empty() {
        Vec::new()
    } else {
        let off_ids: Vec<Uuid> = off_page_reply_set.into_iter().collect();
        state
            .supabase
            .get_messages_by_ids(&sess.supabase_access_token, &off_ids)
            .await?
    };

    let mut w3_missing_users: HashSet<Uuid> = HashSet::new();
    let mut w3_missing_epochs: HashSet<i32> = HashSet::new();
    for r in &off_rows {
        if r.conversation_id == cid {
            if !wave2.profiles.contains_key(&r.sender_id) {
                w3_missing_users.insert(r.sender_id);
            }
            if !r.is_removed && !wave2.epoch_keys.contains_key(&r.epoch) {
                w3_missing_epochs.insert(r.epoch);
            }
        }
    }
    for r in &wave2.read_rows {
        if !wave2.profiles.contains_key(&r.user_id) {
            w3_missing_users.insert(r.user_id);
        }
    }
    for r in &wave2.reaction_rows {
        if !wave2.profiles.contains_key(&r.user_id) {
            w3_missing_users.insert(r.user_id);
        }
        if !wave2.epoch_keys.contains_key(&r.epoch) {
            w3_missing_epochs.insert(r.epoch);
        }
    }
    for v in &wave2.poll_votes {
        if !wave2.profiles.contains_key(&v.user_id) {
            w3_missing_users.insert(v.user_id);
        }
        if !wave2.epoch_keys.contains_key(&v.epoch) {
            w3_missing_epochs.insert(v.epoch);
        }
    }
    for c in &wave2.poll_closures {
        if !wave2.profiles.contains_key(&c.closed_by) {
            w3_missing_users.insert(c.closed_by);
        }
    }

    if !w3_missing_users.is_empty() || !w3_missing_epochs.is_empty() {
        let missing_u_vec: Vec<Uuid> = w3_missing_users.into_iter().collect();
        let missing_e_vec: Vec<i32> = w3_missing_epochs.into_iter().collect();
        let (extra_profs, extra_eps) = tokio::try_join!(
            async {
                if missing_u_vec.is_empty() {
                    Ok(HashMap::new())
                } else {
                    get_profiles_cached(state, &sess.supabase_access_token, &missing_u_vec).await
                }
            },
            async {
                if missing_e_vec.is_empty() {
                    Ok(HashMap::new())
                } else {
                    preload_conversation_epochs(state, sess, cid, &missing_e_vec).await
                }
            }
        )?;
        wave2.profiles.extend(extra_profs);
        wave2.epoch_keys.extend(extra_eps);
    }

    for r in off_rows {
        let decoded = if r.conversation_id == cid {
            decrypt_envelope_in_memory(&r, &wave2.epoch_keys, &wave2.profiles)
        } else {
            None
        };
        off_page_decoded.insert(r.id, (r, decoded));
    }

    let mut seen_map = build_seen_map_from_rows(&wave2.read_rows, &wave2.profiles);
    let mut reactions_map = aggregate_reaction_rows(
        cid,
        sess.user_id,
        &wave2.reaction_rows,
        &wave2.profiles,
        &wave2.epoch_keys,
    );

    let poll_defs: Vec<(Uuid, Uuid, crate::crypto::aead::PollDefinitionEnvelope)> = pass1
        .iter()
        .filter_map(|(r, maybe_env, self_ref_failed)| {
            if r.is_removed || *self_ref_failed {
                return None;
            }
            maybe_env
                .as_ref()
                .and_then(|env| env.poll.clone())
                .map(|p| (r.id, r.sender_id, p))
        })
        .collect();
    let conv_is_group = wave2.conv_meta.is_group;
    let active_member_ids: HashSet<Uuid> = wave2.conv_meta.member_ids.iter().copied().collect();
    let mut polls_map = if conv_is_group && !poll_defs.is_empty() {
        aggregate_poll_rows(
            cid,
            sess.user_id,
            true,
            wave2.conv_meta.host_id,
            &active_member_ids,
            &poll_defs,
            &wave2.poll_votes,
            &wave2.poll_closures,
            &wave2.profiles,
            &wave2.epoch_keys,
        )
    } else {
        HashMap::new()
    };

    let profiles = wave2.profiles;
    // Pass 2: assemble MessageDto list with fail-closed reply & attachment invariants.
    let mut out = Vec::with_capacity(pass1.len());
    for (row, maybe_env, self_ref_failed) in pass1 {
        let seen_by = seen_map.remove(&row.id).unwrap_or_default();
        let sender = profiles.get(&row.sender_id);
        let sender_username = sender
            .map(|p| p.username.clone())
            .unwrap_or_else(|| "member".to_string());
        let sender_display_name = sender
            .map(|p| p.display_name.clone())
            .unwrap_or_else(|| "Member".to_string());
        let sender_avatar_url = sender.and_then(|p| resolve_avatar_url(&p.avatar_path));

        if row.is_removed {
            state.media_cache.remove(row.conversation_id, row.id);
            state.media_descriptor_cache.remove(row.conversation_id, row.id);
            out.push(MessageDto {
                id: row.id.to_string(),
                conversation_id: row.conversation_id.to_string(),
                sender_id: row.sender_id.to_string(),
                sender_username,
                sender_display_name,
                sender_avatar_url,
                epoch: row.epoch,
                status: DecryptionStatus::Removed,
                text: None,
                attachment: None,
                reply_to: None,
                is_forwarded: false,
                is_pinned: false,
                pinned_at: None,
                pinned_by_display_name: None,
                is_edited: row.is_edited,
                edited_at: row.edited_at,
                is_removed: true,
                removed_at: row.removed_at,
                created_at: row.created_at,
                seen_by,
                reactions: Vec::new(),
                poll: None,
                link_preview: None,
                expires_at: None,
                system_notice: None,
            });
            continue;
        }

        if self_ref_failed {
            out.push(failed_message_dto(
                row,
                sender_username,
                sender_display_name,
                sender_avatar_url,
                seen_by,
            ));
            continue;
        }

        let Some(envelope) = maybe_env else {
            out.push(failed_message_dto(
                row,
                sender_username,
                sender_display_name,
                sender_avatar_url,
                seen_by,
            ));
            continue;
        };

        let mut cross_conv_failed = false;
        let reply_to = if let Some(parent_id) = envelope.reply_to_message_id {
            if let Some((p_row, p_env)) = in_page_decoded
                .get(&parent_id)
                .or_else(|| off_page_decoded.get(&parent_id))
            {
                if p_row.conversation_id != row.conversation_id {
                    cross_conv_failed = true;
                    None
                } else {
                    Some(build_reply_preview_from_parent(
                        p_row,
                        p_env.as_ref(),
                        envelope.reply_quote_text.as_deref(),
                        envelope.reply_to_expires_at,
                        &profiles,
                    ))
                }
            } else {
                let missing_status = if envelope
                    .reply_to_expires_at
                    .is_some_and(|exp| exp <= Utc::now())
                {
                    DecryptionStatus::Expired
                } else {
                    DecryptionStatus::VerificationFailed
                };
                Some(MessageReplyPreviewDto {
                    message_id: parent_id.to_string(),
                    sender_id: String::new(),
                    sender_display_name: "Unknown".to_string(),
                    status: missing_status,
                    text: None,
                    quoted_text: None,
                    has_attachment: false,
                    attachment_mime: None,
                    attachment_is_spoiler: false,
                    is_edited: false,
                })
            }
        } else {
            None
        };

        if cross_conv_failed
            || (envelope.attachment.is_some() && row.media_object_path.is_none())
            || (!conv_is_group && envelope.poll.is_some())
        {
            out.push(failed_message_dto(
                row,
                sender_username,
                sender_display_name,
                sender_avatar_url,
                seen_by,
            ));
            continue;
        }

        let mut attachment_dto = None;
        if let (Some(att_meta), Some(obj_path)) = (&envelope.attachment, &row.media_object_path) {
            state.media_descriptor_cache.insert(
                row.conversation_id,
                row.id,
                MediaDescriptor {
                    epoch: row.epoch,
                    media_object_path: obj_path.clone(),
                    attachment: att_meta.clone(),
                    expires_at: envelope.expires_at,
                },
            );
            attachment_dto = Some(build_attachment_dto(row.conversation_id, row.id, att_meta));
        }

        let (is_pinned, pinned_at, pinned_by_display_name) = match pinned_map.get(&row.id) {
            Some((pin, name)) => (true, Some(pin.pinned_at), Some(name.clone())),
            None => (false, None, None),
        };

        out.push(MessageDto {
            id: row.id.to_string(),
            conversation_id: row.conversation_id.to_string(),
            sender_id: row.sender_id.to_string(),
            sender_username,
            sender_display_name,
            sender_avatar_url,
            epoch: row.epoch,
            status: DecryptionStatus::Verified,
            text: envelope.text,
            attachment: attachment_dto,
            reply_to,
            is_forwarded: envelope.is_forwarded,
            is_pinned,
            pinned_at,
            pinned_by_display_name,
            is_edited: row.is_edited,
            edited_at: row.edited_at,
            is_removed: false,
            removed_at: None,
            created_at: row.created_at,
            seen_by,
            reactions: reactions_map.remove(&row.id).unwrap_or_default(),
            poll: polls_map.remove(&row.id),
            link_preview: envelope.link_preview.map(to_link_preview_dto),
            expires_at: envelope.expires_at,
            system_notice: envelope.system_notice.as_ref().map(system_notice_to_dto),
        });
    }

    state.search_index.upsert_dtos(&out);
    Ok(out)
}

/// Shared batched decryption + reply resolution used by `message_list_pinned_core`.
#[allow(clippy::too_many_arguments)]
pub(super) async fn hydrate_messages_batched(
    state: &AppState,
    sess: &DpapiProtectedSession,
    cid: Uuid,
    rows: Vec<MessageRow>,
    pinned_map: &HashMap<Uuid, (PinnedMessageRow, String)>,
    profiles: HashMap<Uuid, crate::supabase::ProfileRow>,
    seen_map: HashMap<Uuid, Vec<SeenReceiptDto>>,
    epoch_keys: HashMap<i32, [u8; 32]>,
) -> Result<Vec<MessageDto>, AppError> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let msg_ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();
    let (conv_meta, reaction_rows) = tokio::try_join!(
        resolve_conversation_meta(state, sess, cid),
        async {
            state
                .supabase
                .list_reactions_for_messages(&sess.supabase_access_token, cid, &msg_ids)
                .await
                .map_err(AppError::from)
        },
    )?;
    let (poll_votes, poll_closures) = if conv_meta.is_group {
        tokio::try_join!(
            state
                .supabase
                .list_poll_votes_for_messages(&sess.supabase_access_token, cid, &msg_ids),
            state
                .supabase
                .list_poll_closures_for_messages(&sess.supabase_access_token, cid, &msg_ids),
        )?
    } else {
        (Vec::new(), Vec::new())
    };
    let mut out = hydrate_messages_with_wave2(
        state,
        sess,
        cid,
        rows,
        pinned_map,
        Wave2HydrationData {
            conv_meta,
            profiles,
            epoch_keys,
            read_rows: Vec::new(),
            reaction_rows,
            poll_votes,
            poll_closures,
        },
    )
    .await?;
    for dto in &mut out {
        if let Ok(mid) = Uuid::parse_str(&dto.id) {
            if let Some(seen) = seen_map.get(&mid) {
                dto.seen_by = seen.clone();
            }
        }
    }
    Ok(out)
}

async fn fetch_wave2_and_hydrate_page(
    state: &AppState,
    sess: &DpapiProtectedSession,
    cid: Uuid,
    conv_meta: crate::state::ConversationMeta,
    page_rows: Vec<MessageRow>,
    pins: &[PinnedMessageRow],
    off_page_pin_ids: &[Uuid],
) -> Result<Vec<MessageDto>, AppError> {
    let mut all_msg_ids: Vec<Uuid> = page_rows.iter().map(|r| r.id).collect();
    all_msg_ids.extend_from_slice(off_page_pin_ids);

    let mut preload_user_ids: HashSet<Uuid> = page_rows.iter().map(|r| r.sender_id).collect();
    for p in pins {
        preload_user_ids.insert(p.pinned_by);
    }
    let preload_user_vec: Vec<Uuid> = preload_user_ids.into_iter().collect();
    let needed_epochs: Vec<i32> = page_rows
        .iter()
        .filter(|r| !r.is_removed)
        .map(|r| r.epoch)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();

    // Wave 2: off-page pin rows + sender/pinner profiles + reads + epochs + reactions + group polls concurrently.
    let (
        off_pin_rows,
        profiles,
        read_rows,
        epoch_keys,
        reaction_rows,
        poll_votes,
        poll_closures,
    ) = tokio::try_join!(
        async {
            if off_page_pin_ids.is_empty() {
                Ok(Vec::new())
            } else {
                state
                    .supabase
                    .get_messages_by_ids(&sess.supabase_access_token, off_page_pin_ids)
                    .await
                    .map_err(AppError::from)
            }
        },
        get_profiles_cached(state, &sess.supabase_access_token, &preload_user_vec),
        async {
            if all_msg_ids.is_empty() {
                Ok(Vec::new())
            } else {
                state
                    .supabase
                    .list_message_reads_for_messages(
                        &sess.supabase_access_token,
                        cid,
                        &all_msg_ids,
                    )
                    .await
                    .map_err(AppError::from)
            }
        },
        preload_conversation_epochs(state, sess, cid, &needed_epochs),
        async {
            if all_msg_ids.is_empty() {
                Ok(Vec::new())
            } else {
                state
                    .supabase
                    .list_reactions_for_messages(
                        &sess.supabase_access_token,
                        cid,
                        &all_msg_ids,
                    )
                    .await
                    .map_err(AppError::from)
            }
        },
        async {
            if !conv_meta.is_group || all_msg_ids.is_empty() {
                Ok(Vec::new())
            } else {
                state
                    .supabase
                    .list_poll_votes_for_messages(
                        &sess.supabase_access_token,
                        cid,
                        &all_msg_ids,
                    )
                    .await
                    .map_err(AppError::from)
            }
        },
        async {
            if !conv_meta.is_group || all_msg_ids.is_empty() {
                Ok(Vec::new())
            } else {
                state
                    .supabase
                    .list_poll_closures_for_messages(
                        &sess.supabase_access_token,
                        cid,
                        &all_msg_ids,
                    )
                    .await
                    .map_err(AppError::from)
            }
        },
    )?;

    let mut pinned_map: HashMap<Uuid, (PinnedMessageRow, String)> =
        HashMap::with_capacity(pins.len());
    for pin in pins {
        let name = profiles
            .get(&pin.pinned_by)
            .map(|p| p.display_name.clone())
            .unwrap_or_else(|| "Member".to_string());
        pinned_map.insert(pin.message_id, (pin.clone(), name));
    }

    let mut combined_rows = page_rows;
    for r in off_pin_rows {
        if r.conversation_id == cid && !r.is_removed {
            combined_rows.push(r);
        }
    }

    hydrate_messages_with_wave2(
        state,
        sess,
        cid,
        combined_rows,
        &pinned_map,
        Wave2HydrationData {
            conv_meta,
            profiles,
            epoch_keys,
            read_rows,
            reaction_rows,
            poll_votes,
            poll_closures,
        },
    )
    .await
}

pub async fn message_load_initial_core(
    state: &AppState,
    conversation_id: &str,
    limit: u32,
) -> Result<InitialConversationLoadDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;

    // Wave 1: messages + pinned metadata + conversation metadata concurrently.
    let (page_rows, pins, conv_meta) = tokio::try_join!(
        async {
            state
                .supabase
                .list_messages(&sess.supabase_access_token, cid, limit, None, None)
                .await
                .map_err(AppError::from)
        },
        async {
            Ok::<_, AppError>(
                state
                    .supabase
                    .list_pinned_messages(&sess.supabase_access_token, sess.user_id, cid)
                    .await
                    .unwrap_or_default(),
            )
        },
        resolve_conversation_meta(state, &sess, cid),
    )?;

    let page_ids: HashSet<Uuid> = page_rows.iter().map(|r| r.id).collect();
    let page_count = page_rows.len();

    let off_page_pin_ids: Vec<Uuid> = pins
        .iter()
        .map(|p| p.message_id)
        .filter(|id| !page_ids.contains(id))
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();

    let mut hydrated = fetch_wave2_and_hydrate_page(
        state,
        &sess,
        cid,
        conv_meta,
        page_rows,
        &pins,
        &off_page_pin_ids,
    )
    .await?;

    let off_pin_dtos: Vec<MessageDto> = hydrated.split_off(page_count);
    let messages = hydrated;

    let mut dto_by_id: HashMap<String, MessageDto> = HashMap::new();
    for m in &messages {
        dto_by_id.insert(m.id.clone(), m.clone());
    }
    for m in off_pin_dtos {
        dto_by_id.insert(m.id.clone(), m);
    }

    let mut pinned_messages = Vec::new();
    for pin in pins {
        let mid_str = pin.message_id.to_string();
        let Some(dto) = dto_by_id.get(&mid_str) else {
            continue;
        };
        if dto.is_removed || dto.status != DecryptionStatus::Verified {
            continue;
        }
        let pinner_name = dto
            .pinned_by_display_name
            .clone()
            .unwrap_or_else(|| "Member".to_string());
        pinned_messages.push(PinnedMessageDto {
            conversation_id: cid.to_string(),
            message_id: mid_str,
            pinned_by_id: pin.pinned_by.to_string(),
            pinned_by_display_name: pinner_name,
            pinned_at: pin.pinned_at,
            message: dto.clone(),
        });
    }

    Ok(InitialConversationLoadDto {
        messages,
        pinned_messages,
    })
}

pub async fn message_list_core(
    state: &AppState,
    conversation_id: &str,
    limit: u32,
    before: Option<String>,
    before_id: Option<String>,
) -> Result<Vec<MessageDto>, AppError> {
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
    let before_dt = before
        .as_deref()
        .map(DateTime::parse_from_rfc3339)
        .transpose()
        .map_err(|_| AppError::new("INVALID_CURSOR", "Invalid pagination cursor"))?
        .map(|dt| dt.with_timezone(&Utc));
    let before_uuid = match before_id.as_deref() {
        Some(raw) if !raw.trim().is_empty() => Some(
            Uuid::parse_str(raw.trim())
                .map_err(|_| AppError::new("INVALID_CURSOR", "Invalid pagination cursor ID"))?,
        ),
        _ => None,
    };

    // Wave 1 (scroll-up pagination skips redundant list_pinned_messages).
    let (rows, conv_meta) = tokio::try_join!(
        async {
            state
                .supabase
                .list_messages(&sess.supabase_access_token, cid, limit, before_dt, before_uuid)
                .await
                .map_err(AppError::from)
        },
        resolve_conversation_meta(state, &sess, cid),
    )?;
    if rows.is_empty() {
        return Ok(Vec::new());
    }

    fetch_wave2_and_hydrate_page(state, &sess, cid, conv_meta, rows, &[], &[]).await
}

pub async fn message_send_core(
    state: &AppState,
    conversation_id: &str,
    text: Option<String>,
    attachment_path: Option<String>,
    reply_to_message_id: Option<String>,
    pasted_attachment: Option<PastedAttachmentInput>,
) -> Result<MessageDto, AppError> {
    message_send_with_preview_core(
        state,
        conversation_id,
        text,
        attachment_path,
        reply_to_message_id,
        pasted_attachment,
        None,
    )
    .await
}

pub async fn message_send_with_preview_core(
    state: &AppState,
    conversation_id: &str,
    text: Option<String>,
    attachment_path: Option<String>,
    reply_to_message_id: Option<String>,
    pasted_attachment: Option<PastedAttachmentInput>,
    link_preview: Option<LinkPreviewDto>,
) -> Result<MessageDto, AppError> {
    message_send_with_options_core(
        state,
        conversation_id,
        text,
        attachment_path,
        reply_to_message_id,
        pasted_attachment,
        link_preview,
        None,
        false,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn message_send_with_options_core(
    state: &AppState,
    conversation_id: &str,
    text: Option<String>,
    attachment_path: Option<String>,
    reply_to_message_id: Option<String>,
    pasted_attachment: Option<PastedAttachmentInput>,
    link_preview: Option<LinkPreviewDto>,
    reply_quote_text: Option<String>,
    attachment_is_spoiler: bool,
) -> Result<MessageDto, AppError> {
    message_send_with_media_dims_core(
        state,
        conversation_id,
        text,
        attachment_path,
        reply_to_message_id,
        pasted_attachment,
        link_preview,
        reply_quote_text,
        attachment_is_spoiler,
        None,
        None,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn message_send_with_media_dims_core(
    state: &AppState,
    conversation_id: &str,
    text: Option<String>,
    attachment_path: Option<String>,
    reply_to_message_id: Option<String>,
    pasted_attachment: Option<PastedAttachmentInput>,
    link_preview: Option<LinkPreviewDto>,
    reply_quote_text: Option<String>,
    attachment_is_spoiler: bool,
    attachment_width: Option<u32>,
    attachment_height: Option<u32>,
) -> Result<MessageDto, AppError> {
    message_send_full_core(
        state,
        conversation_id,
        text,
        attachment_path,
        reply_to_message_id,
        pasted_attachment,
        None,
        None,
        link_preview,
        reply_quote_text,
        attachment_is_spoiler,
        attachment_width,
        attachment_height,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn message_send_full_core(
    state: &AppState,
    conversation_id: &str,
    text: Option<String>,
    attachment_path: Option<String>,
    reply_to_message_id: Option<String>,
    pasted_attachment: Option<PastedAttachmentInput>,
    pasted_blob_id: Option<String>,
    preloaded_pasted: Option<(String, String, Zeroizing<Vec<u8>>)>,
    link_preview: Option<LinkPreviewDto>,
    reply_quote_text: Option<String>,
    attachment_is_spoiler: bool,
    attachment_width: Option<u32>,
    attachment_height: Option<u32>,
) -> Result<MessageDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;

    let reply_uuid = match reply_to_message_id.as_deref() {
        Some(raw) if !raw.trim().is_empty() => Some(
            Uuid::parse_str(raw.trim())
                .map_err(|_| AppError::new("INVALID_ID", "Invalid reply message ID"))?,
        ),
        _ => None,
    };
    let sanitized_reply_quote = sanitize_and_validate_reply_quote(reply_quote_text, reply_uuid.is_some())?;

    let has_any_pasted = pasted_attachment.is_some()
        || pasted_blob_id
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty())
        || preloaded_pasted.is_some();

    if attachment_is_spoiler && attachment_path.is_none() && !has_any_pasted {
        return Err(AppError::new(
            "VALIDATION_ERROR",
            "Spoiler flag requires a photo or video attachment.",
        ));
    }

    if attachment_path.is_some() && has_any_pasted {
        return Err(AppError::new(
            "INVALID_ATTACHMENT",
            "Cannot provide both attachment_path and pasted_attachment.",
        ));
    }

    let trimmed_text = text
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    if trimmed_text.is_none() && attachment_path.is_none() && !has_any_pasted {
        return Err(AppError::new(
            "EMPTY_MESSAGE",
            "Message cannot be empty without an attachment.",
        ));
    }

    let conv = state
        .supabase
        .get_conversation_by_id(&sess.supabase_access_token, cid)
        .await?;
    let (active_epoch, epoch_key) =
        ensure_group_rekeyed_for_send(state, &sess, &conv).await?;

    let msg_id = Uuid::new_v4();
    let msg_expires_at = compute_message_expires_at(conv.disappearing_ttl_seconds, Utc::now());
    let mut reply_to_expires_at = None;

    let reply_preview = if let Some(parent_id) = reply_uuid {
        if parent_id == msg_id {
            return Err(AppError::new(
                "VERIFICATION_FAILED",
                "Cannot reply to an unverified message.",
            ));
        }
        let parent_row = state
            .supabase
            .get_message(&sess.supabase_access_token, parent_id)
            .await?;
        if parent_row.conversation_id != cid {
            return Err(AppError::new(
                "FORBIDDEN",
                "Cannot reply to a message from another conversation.",
            ));
        }
        if parent_row.is_removed {
            return Err(AppError::new(
                "MESSAGE_REMOVED",
                "Cannot reply to a removed message.",
            ));
        }
        if parent_row.expires_at.is_some_and(|exp| exp <= Utc::now()) {
            return Err(AppError::new(
                "MESSAGE_EXPIRED",
                "Cannot reply to an expired message.",
            ));
        }
        let (Some(n), Some(c), Some(s)) = (
            &parent_row.nonce,
            &parent_row.ciphertext,
            &parent_row.signature,
        ) else {
            return Err(AppError::new(
                "VERIFICATION_FAILED",
                "Cannot reply to an unverified message.",
            ));
        };
        let parent_epoch_key = if parent_row.epoch == active_epoch {
            epoch_key
        } else {
            ensure_epoch_key(state, cid, parent_row.epoch).await?
        };
        let parent_sender =
            get_profile_cached(state, &sess.supabase_access_token, parent_row.sender_id).await?;
        let parent_sign_pub = to_fixed_32(&parent_sender.public_sign_key)?;
        let parent_env = verify_and_decrypt_message(
            cid,
            parent_row.id,
            parent_row.epoch,
            &parent_epoch_key,
            &parent_sign_pub,
            n,
            c,
            s,
        )
        .map_err(|_| {
            AppError::new(
                "VERIFICATION_FAILED",
                "Cannot reply to an unverified message.",
            )
        })?;
        if parent_env.expires_at != parent_row.expires_at {
            return Err(AppError::new(
                "VERIFICATION_FAILED",
                "Cannot reply to an unverified message.",
            ));
        }
        if parent_env.system_notice.is_some() {
            return Err(AppError::new(
                "INVALID_STATE",
                "Cannot reply to a system notice.",
            ));
        }
        reply_to_expires_at = parent_row.expires_at;
        Some(MessageReplyPreviewDto {
            message_id: parent_id.to_string(),
            sender_id: parent_row.sender_id.to_string(),
            sender_display_name: parent_sender.display_name,
            status: DecryptionStatus::Verified,
            text: parent_env.text.as_deref().map(super::spoiler::mask_spoilers),
            quoted_text: sanitized_reply_quote.clone(),
            has_attachment: parent_env.attachment.is_some(),
            attachment_is_spoiler: parent_env.attachment.as_ref().is_some_and(|a| a.is_spoiler),
            attachment_mime: parent_env.attachment.map(|a| a.mime_type),
            is_edited: parent_row.is_edited,
        })
    } else {
        None
    };

    let mut attachment_meta: Option<AttachmentMetadata> = None;
    let mut media_object_path: Option<String> = None;

    let prepared_media = if let Some(path_str) = attachment_path {
        Some(
            tokio::task::spawn_blocking(move || {
                let path = Path::new(&path_str);
                let meta = fs::metadata(path)
                    .map_err(|_| AppError::new("IO_ERROR", "Unable to read attachment file."))?;
                if meta.len() == 0 {
                    return Err(AppError::new(
                        "INVALID_ATTACHMENT",
                        "Attachment file cannot be empty.",
                    ));
                }
                if meta.len() as usize > MAX_CHAT_MEDIA_BYTES {
                    return Err(AppError::new(
                        "FILE_TOO_LARGE",
                        "Attachment exceeds the 50 MB limit.",
                    ));
                }
                let mime_type = detect_attachment_mime(path);
                let raw_bytes = Zeroizing::new(
                    fs::read(path)
                        .map_err(|_| AppError::new("IO_ERROR", "Unable to read attachment file."))?,
                );
                if raw_bytes.is_empty() {
                    return Err(AppError::new(
                        "INVALID_ATTACHMENT",
                        "Attachment file cannot be empty.",
                    ));
                }
                if raw_bytes.len() > MAX_CHAT_MEDIA_BYTES {
                    return Err(AppError::new(
                        "FILE_TOO_LARGE",
                        "Attachment exceeds the 50 MB limit.",
                    ));
                }
                let enc_media =
                    encrypt_media_attachment(cid, msg_id, active_epoch, &epoch_key, &raw_bytes)
                        .map_err(|_| AppError::new("CRYPTO_ERROR", "Media encryption failed"))?;
                let raw_name = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("attachment");
                let file_name = sanitize_download_filename(raw_name);
                let dims = if mime_type.starts_with("image/") {
                    extract_image_dimensions(&raw_bytes)
                } else if is_inline_media_mime(mime_type) {
                    validate_media_dimensions(attachment_width, attachment_height)
                } else {
                    None
                };
                Ok::<_, AppError>((
                    mime_type.to_string(),
                    file_name,
                    raw_bytes.len() as u64,
                    raw_bytes,
                    enc_media,
                    dims,
                ))
            })
            .await
            .map_err(|_| AppError::new("CRYPTO_ERROR", "Media preparation task failed"))??,
        )
    } else if let Some((file_name, mime_type, raw_bytes)) = preloaded_pasted {
        Some(
            tokio::task::spawn_blocking(move || {
                let (detected_mime, safe_name, dims) =
                    validate_pasted_image_bytes(&raw_bytes, &file_name, &mime_type)?;
                let enc_media =
                    encrypt_media_attachment(cid, msg_id, active_epoch, &epoch_key, &raw_bytes)
                        .map_err(|_| AppError::new("CRYPTO_ERROR", "Media encryption failed"))?;
                let size_bytes = raw_bytes.len() as u64;
                Ok::<_, AppError>((
                    detected_mime,
                    safe_name,
                    size_bytes,
                    raw_bytes,
                    enc_media,
                    dims,
                ))
            })
            .await
            .map_err(|_| AppError::new("CRYPTO_ERROR", "Media preparation task failed"))??,
        )
    } else if let Some(blob_id_raw) = pasted_blob_id.as_deref().filter(|s| !s.trim().is_empty()) {
        let pid = Uuid::parse_str(blob_id_raw.trim())
            .map_err(|_| AppError::new("INVALID_ID", "Invalid staged paste ID"))?;
        let entry = state.staged_paste_cache.take(pid).ok_or_else(|| {
            AppError::new("NOT_FOUND", "Pasted image is no longer in memory; please paste again.")
        })?;
        Some(
            tokio::task::spawn_blocking(move || {
                let (detected_mime, safe_name, dims) = validate_pasted_image_bytes(
                    &entry.bytes,
                    &entry.file_name,
                    &entry.mime_type,
                )?;
                let enc_media =
                    encrypt_media_attachment(cid, msg_id, active_epoch, &epoch_key, &entry.bytes)
                        .map_err(|_| AppError::new("CRYPTO_ERROR", "Media encryption failed"))?;
                let size_bytes = entry.bytes.len() as u64;
                Ok::<_, AppError>((
                    detected_mime,
                    safe_name,
                    size_bytes,
                    entry.bytes,
                    enc_media,
                    dims.or_else(|| validate_media_dimensions(entry.width, entry.height)),
                ))
            })
            .await
            .map_err(|_| AppError::new("CRYPTO_ERROR", "Media preparation task failed"))??,
        )
    } else if let Some(pasted) = pasted_attachment {
        Some(
            tokio::task::spawn_blocking(move || {
                let b64_trimmed = pasted.bytes_base64.trim();
                if b64_trimmed.is_empty() {
                    return Err(AppError::new(
                        "INVALID_ATTACHMENT",
                        "Pasted image payload is empty.",
                    ));
                }
                if b64_trimmed.len() > MAX_PASTE_B64_LEN {
                    return Err(AppError::new(
                        "FILE_TOO_LARGE",
                        "Attachment exceeds the 50 MB limit.",
                    ));
                }
                let raw_bytes = Zeroizing::new(
                    B64.decode(b64_trimmed).map_err(|_| {
                        AppError::new("INVALID_ATTACHMENT", "Invalid base64 image payload.")
                    })?,
                );
                let (detected_mime, safe_name, dims) =
                    validate_pasted_image_bytes(&raw_bytes, &pasted.file_name, &pasted.mime_type)?;
                let enc_media =
                    encrypt_media_attachment(cid, msg_id, active_epoch, &epoch_key, &raw_bytes)
                        .map_err(|_| AppError::new("CRYPTO_ERROR", "Media encryption failed"))?;
                let size_bytes = raw_bytes.len() as u64;
                Ok::<_, AppError>((
                    detected_mime,
                    safe_name,
                    size_bytes,
                    raw_bytes,
                    enc_media,
                    dims,
                ))
            })
            .await
            .map_err(|_| AppError::new("CRYPTO_ERROR", "Media preparation task failed"))??,
        )
    } else {
        None
    };

    if let Some((mime_type, file_name, size_bytes, raw_bytes, enc_media, dims)) = prepared_media {
        if attachment_is_spoiler && !is_inline_media_mime(&mime_type) {
            return Err(AppError::new(
                "VALIDATION_ERROR",
                "Only photos and videos can be marked as spoilers.",
            ));
        }
        let obj_path = format!("{cid}/{msg_id}.enc");
        state
            .supabase
            .upload_storage_object(
                &sess.supabase_access_token,
                "chat-media",
                &obj_path,
                "application/octet-stream",
                enc_media.ciphertext,
            )
            .await?;

        state
            .media_cache
            .insert_with_expiry(cid, msg_id, mime_type.to_string(), raw_bytes, msg_expires_at);

        attachment_meta = Some(AttachmentMetadata {
            mime_type: mime_type.to_string(),
            file_name,
            size_bytes,
            media_nonce: B64.encode(enc_media.media_nonce),
            media_sha256: B64.encode(enc_media.media_sha256),
            is_spoiler: attachment_is_spoiler,
            width: dims.map(|d| d.0),
            height: dims.map(|d| d.1),
        });
        media_object_path = Some(obj_path);
    }

    let validated_preview = link_preview
        .and_then(from_link_preview_dto)
        .filter(|lp| trimmed_text.as_deref().is_some_and(|t| t.contains(&lp.url)));

    let envelope = EncryptedMessageEnvelope {
        text: trimmed_text.clone(),
        attachment: attachment_meta.clone(),
        reply_to_message_id: reply_uuid,
        reply_quote_text: sanitized_reply_quote,
        reply_to_expires_at,
        is_forwarded: false,
        poll: None,
        link_preview: validated_preview.clone(),
        expires_at: msg_expires_at,
        system_notice: None,
    };
    let enc_msg = encrypt_and_sign_message(
        cid,
        msg_id,
        active_epoch,
        &epoch_key,
        &sess.ed25519_private_key,
        &envelope,
    )
    .map_err(|_| AppError::new("CRYPTO_ERROR", "Message encryption failed"))?;

    let row = MessageRow {
        id: msg_id,
        conversation_id: cid,
        sender_id: sess.user_id,
        epoch: active_epoch,
        nonce: Some(enc_msg.nonce.to_vec()),
        ciphertext: Some(enc_msg.ciphertext),
        signature: Some(enc_msg.signature.to_vec()),
        media_object_path: media_object_path.clone(),
        is_edited: false,
        edited_at: None,
        is_removed: false,
        removed_at: None,
        expires_at: envelope.expires_at,
        created_at: Utc::now(),
    };

    let inserted = state
        .supabase
        .insert_message(&sess.supabase_access_token, &row)
        .await?;

    state
        .recent_sent_ids
        .lock()
        .expect("recent_sent_ids")
        .put(msg_id, Instant::now());

    let attachment_dto = if let (Some(att_meta), Some(obj_path)) =
        (attachment_meta, media_object_path)
    {
        state.media_descriptor_cache.insert(
            cid,
            msg_id,
            MediaDescriptor {
                epoch: active_epoch,
                media_object_path: obj_path,
                attachment: att_meta.clone(),
                expires_at: msg_expires_at,
            },
        );
        Some(build_attachment_dto(cid, msg_id, &att_meta))
    } else {
        None
    };

    let cached_prof = state.profile_cache.get(sess.user_id);
    let (sender_username, sender_display_name, sender_avatar_path) = match cached_prof {
        Some(p) => (p.username, p.display_name, p.avatar_path),
        None => (
            sess.username.clone(),
            sess.display_name.clone(),
            sess.avatar_path.clone(),
        ),
    };
    let sender_avatar_url = resolve_avatar_url(&sender_avatar_path);

    let dto = MessageDto {
        id: inserted.id.to_string(),
        conversation_id: inserted.conversation_id.to_string(),
        sender_id: inserted.sender_id.to_string(),
        sender_username,
        sender_display_name,
        sender_avatar_url,
        epoch: inserted.epoch,
        status: DecryptionStatus::Verified,
        text: trimmed_text,
        attachment: attachment_dto,
        reply_to: reply_preview,
        is_forwarded: false,
        is_pinned: false,
        pinned_at: None,
        pinned_by_display_name: None,
        is_edited: inserted.is_edited,
        edited_at: inserted.edited_at,
        is_removed: false,
        removed_at: None,
        created_at: inserted.created_at,
        seen_by: Vec::new(),
        reactions: Vec::new(),
        poll: None,
        link_preview: envelope.link_preview.map(to_link_preview_dto),
        expires_at: envelope.expires_at,
        system_notice: envelope.system_notice.as_ref().map(system_notice_to_dto),
    };
    state.search_index.upsert_dto(&dto);
    Ok(dto)
}

pub async fn message_edit_core(
    state: &AppState,
    message_id: &str,
    new_text: &str,
) -> Result<MessageDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let mid = Uuid::parse_str(message_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid message ID"))?;
    let trimmed = new_text.trim().to_string();
    if trimmed.is_empty() {
        return Err(AppError::new(
            "EMPTY_MESSAGE",
            "Edited message text cannot be empty.",
        ));
    }

    let existing = state
        .supabase
        .get_message(&sess.supabase_access_token, mid)
        .await?;
    if existing.sender_id != sess.user_id {
        return Err(AppError::new(
            "FORBIDDEN",
            "You can only edit your own messages.",
        ));
    }
    if existing.is_removed {
        return Err(AppError::new(
            "MESSAGE_REMOVED",
            "Removed messages cannot be edited.",
        ));
    }

    let epoch_key = ensure_epoch_key(state, existing.conversation_id, existing.epoch).await?;
    let sender_prof = get_profile_cached(state, &sess.supabase_access_token, existing.sender_id).await?;
    let sender_pub = to_fixed_32(&sender_prof.public_sign_key)?;

    // Preserve existing attachment metadata and reply linkage; fail closed if unverified.
    let (Some(n), Some(c), Some(s)) = (&existing.nonce, &existing.ciphertext, &existing.signature)
    else {
        return Err(AppError::new(
            "VERIFICATION_FAILED",
            "Cannot edit an unverified message.",
        ));
    };
    let existing_envelope = verify_and_decrypt_message(
        existing.conversation_id,
        existing.id,
        existing.epoch,
        &epoch_key,
        &sender_pub,
        n,
        c,
        s,
    )
    .map_err(|_| {
        AppError::new(
            "VERIFICATION_FAILED",
            "Cannot edit a message that fails integrity verification.",
        )
    })?;

    if existing_envelope.expires_at != existing.expires_at {
        return Err(AppError::new(
            "VERIFICATION_FAILED",
            "Cannot edit a message that fails integrity verification.",
        ));
    }
    if existing.expires_at.is_some_and(|exp| exp <= Utc::now()) {
        return Err(AppError::new(
            "MESSAGE_EXPIRED",
            "Expired messages cannot be edited.",
        ));
    }
    if existing_envelope.system_notice.is_some() {
        return Err(AppError::new(
            "INVALID_STATE",
            "System notices cannot be edited.",
        ));
    }
    if existing_envelope.poll.is_some() {
        return Err(AppError::new("INVALID_STATE", "Polls cannot be edited."));
    }

    let next_link_preview = match extract_first_http_url(&trimmed) {
        None => None,
        Some(first_url) => {
            if existing_envelope
                .link_preview
                .as_ref()
                .is_some_and(|lp| lp.url == first_url)
            {
                existing_envelope.link_preview
            } else {
                let enabled = state
                    .preferences
                    .lock()
                    .expect("preferences mutex")
                    .generate_link_previews;
                if enabled {
                    fetch_link_preview_safe(&first_url).await
                } else {
                    None
                }
            }
        }
    };

    let updated_envelope = EncryptedMessageEnvelope {
        text: Some(trimmed),
        attachment: existing_envelope.attachment,
        reply_to_message_id: existing_envelope.reply_to_message_id,
        reply_quote_text: existing_envelope.reply_quote_text,
        reply_to_expires_at: existing_envelope.reply_to_expires_at,
        is_forwarded: existing_envelope.is_forwarded,
        poll: None,
        link_preview: next_link_preview,
        expires_at: existing_envelope.expires_at,
        system_notice: None,
    };
    let enc = encrypt_and_sign_message(
        existing.conversation_id,
        existing.id,
        existing.epoch,
        &epoch_key,
        &sess.ed25519_private_key,
        &updated_envelope,
    )
    .map_err(|_| AppError::new("CRYPTO_ERROR", "Message re-encryption failed"))?;

    let updated_row = state
        .supabase
        .update_edited_message(
            &sess.supabase_access_token,
            sess.user_id,
            mid,
            &enc.nonce,
            &enc.ciphertext,
            &enc.signature,
        )
        .await?;

    state
        .recent_sent_ids
        .lock()
        .expect("recent_sent_ids")
        .put(mid, Instant::now());

    decrypt_message_row(state, updated_row).await
}

fn build_removed_message_dto(
    existing: &MessageRow,
    sender_username: String,
    sender_display_name: String,
    sender_avatar_url: Option<String>,
    removed_at: DateTime<Utc>,
) -> MessageDto {
    MessageDto {
        id: existing.id.to_string(),
        conversation_id: existing.conversation_id.to_string(),
        sender_id: existing.sender_id.to_string(),
        sender_username,
        sender_display_name,
        sender_avatar_url,
        epoch: existing.epoch,
        status: DecryptionStatus::Removed,
        text: None,
        attachment: None,
        reply_to: None,
        is_forwarded: false,
        is_pinned: false,
        pinned_at: None,
        pinned_by_display_name: None,
        is_edited: existing.is_edited,
        edited_at: existing.edited_at,
        is_removed: true,
        removed_at: Some(removed_at),
        created_at: existing.created_at,
        seen_by: Vec::new(),
        reactions: Vec::new(),
        poll: None,
        link_preview: None,
        expires_at: None,
        system_notice: None,
    }
}

pub async fn message_remove_core(
    state: &AppState,
    message_id: &str,
) -> Result<MessageDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let mid = Uuid::parse_str(message_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid message ID"))?;

    let existing = state
        .supabase
        .get_message(&sess.supabase_access_token, mid)
        .await?;
    if existing.sender_id != sess.user_id {
        return Err(AppError::new(
            "FORBIDDEN",
            "You can only remove your own messages.",
        ));
    }

    let old_media_path = state
        .supabase
        .rpc_remove_sent_message(&sess.supabase_access_token, sess.user_id, mid)
        .await?;

    let _ = state
        .mutate_session_if_dirty(sess.user_id, move |cur| {
            let before = cur.saved_bookmarks.len();
            cur.saved_bookmarks.retain(|b| b.message_id != mid);
            cur.saved_bookmarks.len() != before
        })
        .await;

    if let Some(obj_path) = old_media_path {
        if let Err(err) = state
            .supabase
            .delete_storage_object(&sess.supabase_access_token, "chat-media", &obj_path)
            .await
        {
            tracing::warn!(message_id = %mid, error = %err, "Failed deleting chat-media blob; row wiped");
        }
    }

    state.media_cache.remove(existing.conversation_id, mid);
    state.media_descriptor_cache.remove(existing.conversation_id, mid);
    state.search_index.remove_message(existing.conversation_id, mid);
    state
        .conversation_summary_cache
        .remove_conversation(existing.conversation_id);
    state
        .recent_sent_ids
        .lock()
        .expect("recent_sent_ids")
        .put(mid, Instant::now());

    let sender_profile =
        get_profile_cached(state, &sess.supabase_access_token, existing.sender_id)
            .await
            .ok();
    let (sender_username, sender_display_name, sender_avatar_url) = match sender_profile {
        Some(p) => (
            p.username,
            p.display_name,
            resolve_avatar_url(&p.avatar_path),
        ),
        None => (
            sess.username.clone(),
            sess.display_name.clone(),
            resolve_avatar_url(&sess.avatar_path),
        ),
    };

    Ok(build_removed_message_dto(
        &existing,
        sender_username,
        sender_display_name,
        sender_avatar_url,
        Utc::now(),
    ))
}

pub async fn message_remove_batch_core(
    state: &AppState,
    conversation_id: &str,
    message_ids: Vec<String>,
) -> Result<BatchRemoveMessagesDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(conversation_id.trim())
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
    if message_ids.is_empty() || message_ids.len() > 100 {
        return Err(AppError::new(
            "INVALID_BATCH",
            "Batch must contain between 1 and 100 message IDs.",
        ));
    }

    let mut unique_ids = Vec::with_capacity(message_ids.len());
    let mut seen = HashSet::with_capacity(message_ids.len());
    for raw in &message_ids {
        let mid = Uuid::parse_str(raw.trim())
            .map_err(|_| AppError::new("INVALID_ID", "Invalid message ID"))?;
        if seen.insert(mid) {
            unique_ids.push(mid);
        }
    }

    let existing_rows = state
        .supabase
        .get_messages_by_ids(&sess.supabase_access_token, &unique_ids)
        .await?;
    let existing_map: HashMap<Uuid, MessageRow> =
        existing_rows.into_iter().map(|r| (r.id, r)).collect();

    for &mid in &unique_ids {
        let Some(row) = existing_map.get(&mid) else {
            return Err(AppError::new("NOT_FOUND", "Message not found."));
        };
        if row.conversation_id != cid {
            return Err(AppError::new(
                "NOT_FOUND",
                "Message does not belong to this conversation.",
            ));
        }
        if row.sender_id != sess.user_id {
            return Err(AppError::new(
                "FORBIDDEN",
                "You can only remove your own messages.",
            ));
        }
    }

    let removed_pairs = state
        .supabase
        .rpc_remove_sent_messages_batch(&sess.supabase_access_token, sess.user_id, cid, &unique_ids)
        .await?;
    let removed_set: HashSet<Uuid> = removed_pairs.iter().map(|(id, _)| *id).collect();
    if removed_set.len() != unique_ids.len() {
        return Err(AppError::new(
            "FORBIDDEN",
            "One or more messages could not be removed.",
        ));
    }

    let removed_for_bm = removed_set.clone();
    let _ = state
        .mutate_session_if_dirty(sess.user_id, move |cur| {
            let before = cur.saved_bookmarks.len();
            cur.saved_bookmarks
                .retain(|b| !removed_for_bm.contains(&b.message_id));
            cur.saved_bookmarks.len() != before
        })
        .await;

    let delete_futs: Vec<_> = removed_pairs
        .iter()
        .filter_map(|(_, obj_path)| obj_path.as_ref())
        .map(|obj_path| {
            state
                .supabase
                .delete_storage_object(&sess.supabase_access_token, "chat-media", obj_path)
        })
        .collect();
    if !delete_futs.is_empty() {
        let _ = futures_util::future::join_all(delete_futs).await;
    }

    let now = Utc::now();
    {
        let mut recent = state.recent_sent_ids.lock().expect("recent_sent_ids");
        let stamp = Instant::now();
        for &mid in &unique_ids {
            recent.put(mid, stamp);
            state.media_cache.remove(cid, mid);
            state.media_descriptor_cache.remove(cid, mid);
            state.search_index.remove_message(cid, mid);
        }
    }
    state.conversation_summary_cache.remove_conversation(cid);

    let sender_profile =
        get_profile_cached(state, &sess.supabase_access_token, sess.user_id)
            .await
            .ok();
    let (sender_username, sender_display_name, sender_avatar_url) = match sender_profile {
        Some(p) => (
            p.username,
            p.display_name,
            resolve_avatar_url(&p.avatar_path),
        ),
        None => (
            sess.username.clone(),
            sess.display_name.clone(),
            resolve_avatar_url(&sess.avatar_path),
        ),
    };

    let mut removed_ids = Vec::with_capacity(unique_ids.len());
    let mut updated_messages = Vec::with_capacity(unique_ids.len());
    for mid in unique_ids {
        if let Some(row) = existing_map.get(&mid) {
            removed_ids.push(mid.to_string());
            updated_messages.push(build_removed_message_dto(
                row,
                sender_username.clone(),
                sender_display_name.clone(),
                sender_avatar_url.clone(),
                now,
            ));
        }
    }

    Ok(BatchRemoveMessagesDto {
        removed_ids,
        updated_messages,
    })
}

pub async fn message_mark_seen_core(
    state: &AppState,
    conversation_id: &str,
    up_to_message_id: &str,
) -> Result<bool, AppError> {
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
    let target_mid = Uuid::parse_str(up_to_message_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid message ID"))?;

    let send_receipts = state
        .preferences
        .lock()
        .expect("preferences mutex")
        .send_read_receipts;

    if !send_receipts {
        let rows = state
            .supabase
            .get_messages_by_ids(&sess.supabase_access_token, &[target_mid])
            .await?;
        if let Some(target_row) = rows
            .into_iter()
            .find(|r| r.id == target_mid && r.conversation_id == cid)
        {
            let wm = crate::platform::dpapi::LocalReadWatermark {
                created_at: target_row.created_at,
                message_id: target_row.id,
            };
            state
                .mutate_session_if_dirty(sess.user_id, move |cur| {
                    let should_update = cur
                        .local_read_watermarks
                        .get(&cid)
                        .map(|existing| {
                            (wm.created_at, wm.message_id)
                                > (existing.created_at, existing.message_id)
                        })
                        .unwrap_or(true);
                    if should_update {
                        cur.local_read_watermarks.insert(cid, wm);
                    }
                    should_update
                })
                .await?;
        }
        state
            .conversation_summary_cache
            .clear_unread_attention(cid);
        return Ok(false);
    }

    let inserted = state
        .supabase
        .rpc_mark_conversation_read_up_to(&sess.supabase_access_token, sess.user_id, cid, target_mid)
        .await?;
    state
        .conversation_summary_cache
        .clear_unread_attention(cid);
    Ok(inserted > 0)
}

#[tauri::command]
pub async fn message_load_initial(
    state: State<'_, AppState>,
    conversation_id: String,
    limit: u32,
) -> Result<InitialConversationLoadDto, AppError> {
    message_load_initial_core(&state, &conversation_id, limit).await
}

#[tauri::command]
pub async fn message_list(
    state: State<'_, AppState>,
    conversation_id: String,
    limit: u32,
    before: Option<String>,
    before_id: Option<String>,
) -> Result<Vec<MessageDto>, AppError> {
    message_list_core(&state, &conversation_id, limit, before, before_id).await
}

pub async fn message_list_around_core(
    state: &AppState,
    conversation_id: &str,
    target_message_id: &str,
    window: u32,
) -> Result<Vec<MessageDto>, AppError> {
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
    let target_mid = Uuid::parse_str(target_message_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid target message ID"))?;

    let (rows, pins, conv_meta) = tokio::try_join!(
        async {
            state
                .supabase
                .list_messages_around(&sess.supabase_access_token, cid, target_mid, window)
                .await
                .map_err(AppError::from)
        },
        async {
            Ok::<_, AppError>(
                state
                    .supabase
                    .list_pinned_messages(&sess.supabase_access_token, sess.user_id, cid)
                    .await
                    .unwrap_or_default(),
            )
        },
        resolve_conversation_meta(state, &sess, cid),
    )?;
    if rows.is_empty() {
        return Ok(Vec::new());
    }

    fetch_wave2_and_hydrate_page(state, &sess, cid, conv_meta, rows, &pins, &[]).await
}

#[tauri::command]
pub async fn message_list_around(
    state: State<'_, AppState>,
    conversation_id: String,
    target_message_id: String,
    window: Option<u32>,
) -> Result<Vec<MessageDto>, AppError> {
    message_list_around_core(
        &state,
        &conversation_id,
        &target_message_id,
        window.unwrap_or(50),
    )
    .await
}

pub async fn message_forward_core(
    state: &AppState,
    source_conversation_id: &str,
    message_ids: &[String],
    target_conversation_id: &str,
) -> Result<Vec<MessageDto>, AppError> {
    if message_ids.is_empty() {
        return Err(AppError::new(
            "INVALID_BATCH",
            "Select at least one message to forward.",
        ));
    }
    if message_ids.len() > 50 {
        return Err(AppError::new(
            "BATCH_TOO_LARGE",
            "Cannot forward more than 50 messages at once.",
        ));
    }

    let sess = state.ensure_active_session().await?;
    let source_cid = Uuid::parse_str(source_conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid source conversation ID"))?;
    let target_cid = Uuid::parse_str(target_conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid target conversation ID"))?;

    let mut msg_uuids = Vec::with_capacity(message_ids.len());
    let mut seen = HashSet::new();
    for raw in message_ids {
        let mid = Uuid::parse_str(raw.trim())
            .map_err(|_| AppError::new("INVALID_ID", "Invalid message ID"))?;
        if seen.insert(mid) {
            msg_uuids.push(mid);
        }
    }

    // Verify caller membership in both source and target conversations.
    let (src_members, tgt_members, target_conv, rows) = tokio::try_join!(
        state
            .supabase
            .list_conversation_members(&sess.supabase_access_token, source_cid),
        state
            .supabase
            .list_conversation_members(&sess.supabase_access_token, target_cid),
        state
            .supabase
            .get_conversation_by_id(&sess.supabase_access_token, target_cid),
        state
            .supabase
            .get_messages_by_ids(&sess.supabase_access_token, &msg_uuids),
    )?;

    if !src_members.iter().any(|m| m.user_id == sess.user_id)
        || !tgt_members.iter().any(|m| m.user_id == sess.user_id)
    {
        return Err(AppError::new(
            "FORBIDDEN",
            "You must be a member of both source and target conversations.",
        ));
    }

    let mut row_map: HashMap<Uuid, MessageRow> = HashMap::with_capacity(rows.len());
    for r in rows {
        if r.conversation_id == source_cid {
            row_map.insert(r.id, r);
        }
    }

    let mut ordered_rows = Vec::with_capacity(msg_uuids.len());
    for mid in &msg_uuids {
        let row = row_map
            .remove(mid)
            .ok_or_else(|| AppError::new("NOT_FOUND", "Message not found in source conversation."))?;
        if row.is_removed {
            return Err(AppError::new(
                "MESSAGE_REMOVED",
                "Removed messages cannot be forwarded.",
            ));
        }
        ordered_rows.push(row);
    }

    // Pass 1 (fail-closed): decrypt and verify ALL selected messages + attachments before sending any.
    let sender_ids: Vec<Uuid> = ordered_rows
        .iter()
        .map(|r| r.sender_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let needed_epochs: Vec<i32> = ordered_rows
        .iter()
        .map(|r| r.epoch)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let (profiles, epoch_keys) = tokio::try_join!(
        get_profiles_cached(state, &sess.supabase_access_token, &sender_ids),
        preload_conversation_epochs(state, &sess, source_cid, &needed_epochs),
    )?;

    struct VerifiedForwardItem {
        text: Option<String>,
        attachment: Option<(AttachmentMetadata, std::sync::Arc<Zeroizing<Vec<u8>>>)>,
    }

    let mut verified_items = Vec::with_capacity(ordered_rows.len());
    for row in &ordered_rows {
        let (Some(n), Some(c), Some(s)) = (&row.nonce, &row.ciphertext, &row.signature) else {
            return Err(AppError::new(
                "VERIFICATION_FAILED",
                "Cannot forward an unverified message.",
            ));
        };
        let ep_key = epoch_keys.get(&row.epoch).ok_or_else(|| {
            AppError::new("VERIFICATION_FAILED", "Missing epoch key for forwarded message.")
        })?;
        let sender_prof = profiles.get(&row.sender_id).ok_or_else(|| {
            AppError::new("VERIFICATION_FAILED", "Missing sender profile.")
        })?;
        let sender_pub = to_fixed_32(&sender_prof.public_sign_key)?;
        let env = verify_and_decrypt_message(
            source_cid,
            row.id,
            row.epoch,
            ep_key,
            &sender_pub,
            n,
            c,
            s,
        )
        .map_err(|_| {
            AppError::new(
                "VERIFICATION_FAILED",
                "Cannot forward a message that fails integrity verification.",
            )
        })?;

        if env.expires_at != row.expires_at {
            return Err(AppError::new(
                "VERIFICATION_FAILED",
                "Cannot forward a message that fails integrity verification.",
            ));
        }
        if row.expires_at.is_some_and(|exp| exp <= Utc::now()) {
            return Err(AppError::new(
                "MESSAGE_EXPIRED",
                "Expired messages cannot be forwarded.",
            ));
        }
        if env.system_notice.is_some() {
            return Err(AppError::new(
                "INVALID_STATE",
                "System notices cannot be forwarded.",
            ));
        }
        if env.poll.is_some() {
            return Err(AppError::new("INVALID_STATE", "Polls cannot be forwarded."));
        }

        let verified_att = if let Some(att_meta) = env.attachment {
            let (entry, _) = load_verified_media_bytes(state, source_cid, row.id).await?;
            Some((att_meta, entry.bytes))
        } else {
            None
        };

        verified_items.push(VerifiedForwardItem {
            text: env.text,
            attachment: verified_att,
        });
    }

    // Pass 2: re-encrypt under target conversation's active epoch key with is_forwarded = true.
    let (target_epoch, target_epoch_key) =
        ensure_group_rekeyed_for_send(state, &sess, &target_conv).await?;

    let cached_prof = state.profile_cache.get(sess.user_id);
    let (sender_username, sender_display_name, sender_avatar_path) = match cached_prof {
        Some(p) => (p.username, p.display_name, p.avatar_path),
        None => (
            sess.username.clone(),
            sess.display_name.clone(),
            sess.avatar_path.clone(),
        ),
    };
    let sender_avatar_url = resolve_avatar_url(&sender_avatar_path);

    let mut out_dtos = Vec::with_capacity(verified_items.len());
    for item in verified_items {
        let new_mid = Uuid::new_v4();
        let fwd_expires_at =
            compute_message_expires_at(target_conv.disappearing_ttl_seconds, Utc::now());
        let mut new_att_meta: Option<AttachmentMetadata> = None;
        let mut new_media_path: Option<String> = None;

        if let Some((orig_meta, raw_bytes)) = item.attachment {
            let enc_media = encrypt_media_attachment(
                target_cid,
                new_mid,
                target_epoch,
                &target_epoch_key,
                raw_bytes.as_slice(),
            )
            .map_err(|_| AppError::new("CRYPTO_ERROR", "Forwarded media encryption failed"))?;
            let obj_path = format!("{target_cid}/{new_mid}.enc");
            state
                .supabase
                .upload_storage_object(
                    &sess.supabase_access_token,
                    "chat-media",
                    &obj_path,
                    "application/octet-stream",
                    enc_media.ciphertext,
                )
                .await?;
            state.media_cache.insert_with_expiry(
                target_cid,
                new_mid,
                orig_meta.mime_type.clone(),
                raw_bytes,
                fwd_expires_at,
            );
            new_att_meta = Some(AttachmentMetadata {
                mime_type: orig_meta.mime_type,
                file_name: sanitize_download_filename(&orig_meta.file_name),
                size_bytes: orig_meta.size_bytes,
                media_nonce: B64.encode(enc_media.media_nonce),
                media_sha256: B64.encode(enc_media.media_sha256),
                is_spoiler: orig_meta.is_spoiler,
                width: orig_meta.width,
                height: orig_meta.height,
            });
            new_media_path = Some(obj_path);
        }

        let env = EncryptedMessageEnvelope {
            text: item.text.clone(),
            attachment: new_att_meta.clone(),
            reply_to_message_id: None,
            reply_quote_text: None,
            reply_to_expires_at: None,
            is_forwarded: true,
            poll: None,
            link_preview: None,
            expires_at: fwd_expires_at,
            system_notice: None,
        };
        let enc_msg = encrypt_and_sign_message(
            target_cid,
            new_mid,
            target_epoch,
            &target_epoch_key,
            &sess.ed25519_private_key,
            &env,
        )
        .map_err(|_| AppError::new("CRYPTO_ERROR", "Forwarded message encryption failed"))?;

        let row = MessageRow {
            id: new_mid,
            conversation_id: target_cid,
            sender_id: sess.user_id,
            epoch: target_epoch,
            nonce: Some(enc_msg.nonce.to_vec()),
            ciphertext: Some(enc_msg.ciphertext),
            signature: Some(enc_msg.signature.to_vec()),
            media_object_path: new_media_path.clone(),
            is_edited: false,
            edited_at: None,
            is_removed: false,
            removed_at: None,
            expires_at: env.expires_at,
            created_at: Utc::now(),
        };
        let inserted = state
            .supabase
            .insert_message(&sess.supabase_access_token, &row)
            .await?;
        state
            .recent_sent_ids
            .lock()
            .expect("recent_sent_ids")
            .put(new_mid, Instant::now());

        let att_dto = if let (Some(att_meta), Some(obj_path)) = (new_att_meta, new_media_path) {
            state.media_descriptor_cache.insert(
                target_cid,
                new_mid,
                MediaDescriptor {
                    epoch: target_epoch,
                    media_object_path: obj_path,
                    attachment: att_meta.clone(),
                    expires_at: fwd_expires_at,
                },
            );
            Some(build_attachment_dto(target_cid, new_mid, &att_meta))
        } else {
            None
        };

        let dto = MessageDto {
            id: inserted.id.to_string(),
            conversation_id: inserted.conversation_id.to_string(),
            sender_id: inserted.sender_id.to_string(),
            sender_username: sender_username.clone(),
            sender_display_name: sender_display_name.clone(),
            sender_avatar_url: sender_avatar_url.clone(),
            epoch: inserted.epoch,
            status: DecryptionStatus::Verified,
            text: item.text,
            attachment: att_dto,
            reply_to: None,
            is_forwarded: true,
            is_pinned: false,
            pinned_at: None,
            pinned_by_display_name: None,
            is_edited: false,
            edited_at: None,
            is_removed: false,
            removed_at: None,
            created_at: inserted.created_at,
            seen_by: Vec::new(),
            reactions: Vec::new(),
            poll: None,
            link_preview: None,
            expires_at: fwd_expires_at,
            system_notice: None,
        };
        state.search_index.upsert_dto(&dto);
        out_dtos.push(dto);
    }

    Ok(out_dtos)
}

#[tauri::command]
pub async fn message_forward(
    state: State<'_, AppState>,
    source_conversation_id: String,
    message_ids: Vec<String>,
    target_conversation_id: String,
) -> Result<Vec<MessageDto>, AppError> {
    message_forward_core(
        &state,
        &source_conversation_id,
        &message_ids,
        &target_conversation_id,
    )
    .await
}

#[tauri::command]
pub async fn message_send<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    conversation_id: String,
    text: Option<String>,
    attachment_path: Option<String>,
    reply_to_message_id: Option<String>,
    pasted_attachment: Option<PastedAttachmentInput>,
    pasted_blob_id: Option<String>,
    link_preview: Option<LinkPreviewDto>,
    reply_quote_text: Option<String>,
    attachment_is_spoiler: Option<bool>,
    attachment_width: Option<u32>,
    attachment_height: Option<u32>,
) -> Result<MessageDto, AppError> {
    let dto = message_send_full_core(
        &state,
        &conversation_id,
        text,
        attachment_path,
        reply_to_message_id,
        pasted_attachment,
        pasted_blob_id,
        None,
        link_preview,
        reply_quote_text,
        attachment_is_spoiler.unwrap_or(false),
        attachment_width,
        attachment_height,
    )
    .await?;
    let _ = app.emit("realtime:message_upsert", &dto);
    Ok(dto)
}

#[tauri::command]
pub async fn message_edit<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    message_id: String,
    new_text: String,
) -> Result<MessageDto, AppError> {
    let dto = message_edit_core(&state, &message_id, &new_text).await?;
    let _ = app.emit("realtime:message_upsert", &dto);
    Ok(dto)
}

#[tauri::command]
pub async fn message_remove<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    message_id: String,
) -> Result<MessageDto, AppError> {
    let dto = message_remove_core(&state, &message_id).await?;
    let _ = app.emit("realtime:message_upsert", &dto);
    let _ = app.emit(
        "realtime:pins_changed",
        serde_json::json!({ "conversation_id": dto.conversation_id }),
    );
    Ok(dto)
}

#[tauri::command]
pub async fn message_remove_batch<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    conversation_id: String,
    message_ids: Vec<String>,
) -> Result<BatchRemoveMessagesDto, AppError> {
    let res = message_remove_batch_core(&state, &conversation_id, message_ids).await?;
    for dto in &res.updated_messages {
        let _ = app.emit("realtime:message_upsert", dto);
    }
    if !res.updated_messages.is_empty() {
        let _ = app.emit(
            "realtime:pins_changed",
            serde_json::json!({ "conversation_id": conversation_id }),
        );
    }
    Ok(res)
}

#[tauri::command]
pub async fn message_mark_seen<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    conversation_id: String,
    up_to_message_id: String,
) -> Result<(), AppError> {
    if message_mark_seen_core(&state, &conversation_id, &up_to_message_id).await? {
        refresh_taskbar_badge(&app, &state).await;
    }
    Ok(())
}

pub async fn resolve_typing_is_self_note(
    state: &AppState,
    sess: &DpapiProtectedSession,
    cid: Uuid,
) -> Result<bool, AppError> {
    if let Some(meta) = state.conversation_summary_cache.get_meta(cid) {
        return Ok(meta.is_self_note);
    }
    let self_dpk = format!("{}:{}", sess.user_id, sess.user_id);
    if let Ok(conv) = state
        .supabase
        .get_conversation_by_id(&sess.supabase_access_token, cid)
        .await
    {
        let is_self_note =
            !conv.is_group && conv.direct_pair_key.as_deref() == Some(self_dpk.as_str());
        state.conversation_summary_cache.insert_meta(
            cid,
            ConversationMeta {
                is_group: conv.is_group,
                is_self_note,
                host_id: conv.host_id,
                member_ids: Vec::new(),
                updated_at: conv.updated_at,
            },
        );
        return Ok(is_self_note);
    }
    Ok(false)
}

/// Resolves, downloads (on cache miss), cryptographically verifies, and caches decrypted attachment bytes in RAM.
#[tauri::command]
pub async fn typing_set_status<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    conversation_id: String,
    is_typing: bool,
) -> Result<(), AppError> {
    let sess = state.ensure_active_session().await?;
    let show_typing = state
        .preferences
        .lock()
        .expect("preferences mutex")
        .show_typing_indicators;
    if !show_typing {
        return Ok(());
    }
    let cid = Uuid::parse_str(&conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
    if resolve_typing_is_self_note(&state, &sess, cid).await? {
        return Ok(());
    }
    state
        .realtime
        .broadcast_typing(cid, sess.user_id, &sess.display_name, is_typing);
    let _ = app.emit(
        "realtime:typing_changed",
        serde_json::json!({
            "conversation_id": cid.to_string(),
            "typing_users": state.realtime.prune_and_get_typing(cid),
        }),
    );
    Ok(())
}

#[tauri::command]
pub async fn realtime_set_active_conversation(
    state: State<'_, AppState>,
    conversation_id: Option<String>,
) -> Result<(), AppError> {
    let cid = match conversation_id {
        Some(raw) if !raw.trim().is_empty() => Some(
            Uuid::parse_str(raw.trim())
                .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?,
        ),
        _ => None,
    };
    state.realtime.set_active_conversation(cid);
    Ok(())
}

