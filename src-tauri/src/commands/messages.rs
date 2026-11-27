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
    decrypt_media_attachment, encrypt_and_sign_message, encrypt_and_sign_reaction,
    encrypt_media_attachment, verify_and_decrypt_message, verify_and_decrypt_reaction,
    AttachmentMetadata, DecryptionStatus, EncryptedMessageEnvelope, EncryptedReactionEnvelope,
    CURATED_REACTION_EMOJIS,
};
use crate::crypto::keys::{generate_epoch_key, wrap_epoch_key_for_recipient};
use crate::platform::clipboard::{copy_image_bytes, sanitize_download_filename};
use crate::platform::dpapi::{epoch_cache_key, DpapiProtectedSession};
use crate::state::media_cache::{MediaCacheEntry, MediaDescriptor};
use crate::supabase::postgrest::WrappedKeyRpcItem;
use crate::supabase::{
    ConversationRow, MessageReactionRow, MessageRow, PinnedMessageRow,
};

use super::conversations::ensure_epoch_key;
use super::{
    get_profile_cached, get_profiles_cached, refresh_taskbar_badge, resolve_avatar_url,
    AppError, AppState, AttachmentKind, InitialConversationLoadDto, MediaAttachmentDto,
    MessageDto, MessageReplyPreviewDto, PinnedMessageDto, ReactionSummaryDto, SearchResultsDto,
    SeenReceiptDto,
};

const MAX_CHAT_MEDIA_BYTES: usize = 50 * 1024 * 1024; // 50 MB (52,428,800 bytes)
const MAX_PASTE_B64_LEN: usize = MAX_CHAT_MEDIA_BYTES.div_ceil(3) * 4;

#[derive(Debug, Clone, serde::Deserialize)]
pub struct PastedAttachmentInput {
    pub file_name: String,
    pub mime_type: String,
    pub bytes_base64: String,
}

fn detect_pasted_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    None
}

pub fn is_inline_media_mime(mime: &str) -> bool {
    matches!(
        mime,
        "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "video/mp4" | "video/webm"
    )
}

pub fn classify_attachment_kind(mime: &str) -> AttachmentKind {
    match mime {
        "image/png" | "image/jpeg" | "image/webp" | "image/gif" => AttachmentKind::Image,
        "video/mp4" | "video/webm" => AttachmentKind::Video,
        _ => AttachmentKind::File,
    }
}

pub fn is_executable_filename(file_name: &str) -> bool {
    let trimmed = file_name.trim().trim_end_matches('.');
    let ext = Path::new(trimmed)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "exe"
            | "bat"
            | "cmd"
            | "ps1"
            | "msi"
            | "vbs"
            | "scr"
            | "com"
            | "pif"
            | "lnk"
            | "hta"
            | "jar"
            | "js"
            | "jse"
            | "wsf"
            | "wsh"
            | "reg"
    )
}

pub fn detect_attachment_mime(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "pdf" => "application/pdf",
        "zip" => "application/zip",
        "gz" => "application/gzip",
        "tar" => "application/x-tar",
        "7z" => "application/x-7z-compressed",
        "txt" | "log" | "md" | "rs" | "ts" | "tsx" | "js" | "jsx" | "py" | "toml" | "yaml"
        | "yml" | "sql" => "text/plain",
        "json" => "application/json",
        "csv" => "text/csv",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        _ => "application/octet-stream",
    }
}

pub fn build_attachment_dto(
    conversation_id: Uuid,
    message_id: Uuid,
    att_meta: &AttachmentMetadata,
) -> MediaAttachmentDto {
    let kind = classify_attachment_kind(&att_meta.mime_type);
    let media_url = if kind == AttachmentKind::File {
        None
    } else {
        Some(super::media_protocol_url(&format!(
            "/{conversation_id}/{message_id}"
        )))
    };
    MediaAttachmentDto {
        mime_type: att_meta.mime_type.clone(),
        file_name: att_meta.file_name.clone(),
        size_bytes: att_meta.size_bytes,
        kind,
        is_executable: is_executable_filename(&att_meta.file_name),
        media_url,
    }
}

fn to_fixed_32(bytes: &[u8]) -> Result<[u8; 32], AppError> {
    bytes
        .try_into()
        .map_err(|_| AppError::new("CRYPTO_ERROR", "Invalid 32-byte key"))
}

/// Atomically rotates the group epoch key if a prior voluntary leave flagged `needs_rekey`.
/// If a concurrent sender wins the rotation race first, unwraps and adopts the winner's key.
async fn ensure_group_rekeyed_for_send(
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

pub async fn get_seen_receipts_for_message(
    state: &AppState,
    conversation_id: Uuid,
    message_id: Uuid,
) -> Result<Vec<SeenReceiptDto>, AppError> {
    let mut map = get_seen_receipts_for_messages(state, conversation_id, &[message_id]).await?;
    Ok(map.remove(&message_id).unwrap_or_default())
}

async fn resolve_pinned_map(
    state: &AppState,
    conversation_id: Uuid,
) -> (Vec<PinnedMessageRow>, HashMap<Uuid, (PinnedMessageRow, String)>) {
    let Ok(sess) = state.active_session() else {
        return (Vec::new(), HashMap::new());
    };
    let Ok(pins) = state
        .supabase
        .list_pinned_messages(&sess.supabase_access_token, sess.user_id, conversation_id)
        .await
    else {
        return (Vec::new(), HashMap::new());
    };
    let pinner_ids: Vec<Uuid> = pins.iter().map(|p| p.pinned_by).collect();
    let profiles = get_profiles_cached(state, &sess.supabase_access_token, &pinner_ids)
        .await
        .unwrap_or_default();
    let mut map = HashMap::with_capacity(pins.len());
    for pin in &pins {
        let display_name = profiles
            .get(&pin.pinned_by)
            .map(|p| p.display_name.clone())
            .unwrap_or_else(|| "Member".to_string());
        map.insert(pin.message_id, (pin.clone(), display_name));
    }
    (pins, map)
}

async fn resolve_reply_preview(
    state: &AppState,
    row: &MessageRow,
    parent_id: Uuid,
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
        return Ok(MessageReplyPreviewDto {
            message_id: parent_id.to_string(),
            sender_id: String::new(),
            sender_display_name: "Unknown".to_string(),
            status: DecryptionStatus::VerificationFailed,
            text: None,
            has_attachment: false,
            attachment_mime: None,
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
            has_attachment: false,
            attachment_mime: None,
            is_edited: parent_row.is_edited,
        });
    }

    let failed_preview = MessageReplyPreviewDto {
        message_id: parent_id.to_string(),
        sender_id: parent_row.sender_id.to_string(),
        sender_display_name: sender_display_name.clone(),
        status: DecryptionStatus::VerificationFailed,
        text: None,
        has_attachment: false,
        attachment_mime: None,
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
        Ok(env) => Ok(MessageReplyPreviewDto {
            message_id: parent_id.to_string(),
            sender_id: parent_row.sender_id.to_string(),
            sender_display_name,
            status: DecryptionStatus::Verified,
            text: env.text,
            has_attachment: env.attachment.is_some(),
            attachment_mime: env.attachment.map(|a| a.mime_type),
            is_edited: parent_row.is_edited,
        }),
        Err(_) => Ok(failed_preview),
    }
}

async fn build_seen_map_for_messages(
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
    Ok(out)
}

async fn decrypt_message_row(
    state: &AppState,
    row: MessageRow,
) -> Result<MessageDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let msg_id = row.id;
    let conv_id = row.conversation_id;
    let (_, pinned_map) = resolve_pinned_map(state, conv_id).await;
    let seen_map = build_seen_map_for_messages(
        state,
        &sess.supabase_access_token,
        conv_id,
        &[msg_id],
    )
    .await?;
    let seen_by = seen_map.get(&msg_id).cloned().unwrap_or_default();
    let mut dto = decrypt_message_row_with_context(state, &sess, row, &pinned_map, seen_by).await?;
    if !dto.is_removed && dto.status == DecryptionStatus::Verified {
        if let Ok(reactions) = hydrate_reactions_for_message(state, &sess, conv_id, msg_id).await {
            dto.reactions = reactions;
        }
    }
    Ok(dto)
}

async fn decrypt_message_row_with_context(
    state: &AppState,
    sess: &DpapiProtectedSession,
    row: MessageRow,
    pinned_map: &HashMap<Uuid, (PinnedMessageRow, String)>,
    seen_by: Vec<SeenReceiptDto>,
) -> Result<MessageDto, AppError> {
    let sender = get_profile_cached(state, &sess.supabase_access_token, row.sender_id).await?;
    let sender_avatar_url = resolve_avatar_url(&sender.avatar_path);

    if row.is_removed {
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
        });
    }

    let (Some(nonce), Some(ciphertext), Some(signature)) =
        (&row.nonce, &row.ciphertext, &row.signature)
    else {
        return Ok(failed_message_dto(row, sender.username, sender.display_name, sender_avatar_url, seen_by));
    };

    let Ok(epoch_key) = ensure_epoch_key(state, row.conversation_id, row.epoch).await else {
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
        Ok(env) => env,
        Err(_) => {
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
        match resolve_reply_preview(state, &row, parent_id).await {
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
            },
        );

        attachment_dto = Some(build_attachment_dto(row.conversation_id, row.id, att_meta));
    }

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
    }
}

pub async fn fetch_and_decrypt_single_message(
    state: &AppState,
    _conversation_id: Uuid,
    message_id: Uuid,
) -> Result<MessageDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let row = state
        .supabase
        .get_message(&sess.supabase_access_token, message_id)
        .await?;
    decrypt_message_row(state, row).await
}

async fn preload_conversation_epochs(
    state: &AppState,
    sess: &DpapiProtectedSession,
    cid: Uuid,
    needed_epochs: &[i32],
) -> Result<HashMap<i32, [u8; 32]>, AppError> {
    use crate::crypto::keys::{unwrap_epoch_key_for_recipient, WrappedEpochKeyBundle};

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
    let dist_ids: Vec<Uuid> = key_rows.iter().map(|k| k.distributor_id).collect();
    let dist_profiles =
        get_profiles_cached(state, &sess.supabase_access_token, &dist_ids).await?;

    let mut newly_unwrapped = Vec::new();
    for kr in key_rows {
        if epoch_keys.contains_key(&kr.epoch) {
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
            cid,
            kr.epoch,
            sess.user_id,
            &sess.x25519_private_key,
            kr.distributor_id,
            &dist_pub,
            &bundle,
        ) {
            epoch_keys.insert(kr.epoch, *unwrapped);
            newly_unwrapped.push((kr.epoch, *unwrapped));
        }
    }
    if !newly_unwrapped.is_empty() {
        state
            .mutate_session_for_user(sess.user_id, move |cur| {
                for (ep, k) in newly_unwrapped {
                    cur.cached_epoch_keys.insert(epoch_cache_key(cid, ep), k);
                }
            })
            .await?;
    }
    Ok(epoch_keys)
}

fn decrypt_envelope_in_memory(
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
}

fn build_reply_preview_from_parent(
    parent_row: &MessageRow,
    parent_env: Option<&EncryptedMessageEnvelope>,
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
            has_attachment: false,
            attachment_mime: None,
            is_edited: parent_row.is_edited,
        };
    }
    match parent_env {
        Some(env) => MessageReplyPreviewDto {
            message_id: parent_row.id.to_string(),
            sender_id: parent_row.sender_id.to_string(),
            sender_display_name,
            status: DecryptionStatus::Verified,
            text: env.text.clone(),
            has_attachment: env.attachment.is_some(),
            attachment_mime: env.attachment.as_ref().map(|a| a.mime_type.clone()),
            is_edited: parent_row.is_edited,
        },
        None => MessageReplyPreviewDto {
            message_id: parent_row.id.to_string(),
            sender_id: parent_row.sender_id.to_string(),
            sender_display_name,
            status: DecryptionStatus::VerificationFailed,
            text: None,
            has_attachment: false,
            attachment_mime: None,
            is_edited: parent_row.is_edited,
        },
    }
}

/// Shared 2-pass batched decryption + reply resolution for `message_load_initial_core`,
/// `message_list_core`, and `message_list_pinned_core`.
async fn hydrate_messages_batched(
    state: &AppState,
    sess: &DpapiProtectedSession,
    cid: Uuid,
    rows: Vec<MessageRow>,
    pinned_map: &HashMap<Uuid, (PinnedMessageRow, String)>,
    mut profiles: HashMap<Uuid, crate::supabase::ProfileRow>,
    mut seen_map: HashMap<Uuid, Vec<SeenReceiptDto>>,
    mut epoch_keys: HashMap<i32, [u8; 32]>,
) -> Result<Vec<MessageDto>, AppError> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }

    // Ensure any sender profiles or epochs not already preloaded are batch-fetched before Pass 1.
    let missing_senders: Vec<Uuid> = rows
        .iter()
        .map(|r| r.sender_id)
        .filter(|id| !profiles.contains_key(id))
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let missing_epochs: Vec<i32> = rows
        .iter()
        .filter(|r| !r.is_removed && !epoch_keys.contains_key(&r.epoch))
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
        profiles.extend(extra_profs);
        epoch_keys.extend(extra_eps);
    }

    // Pass 1: verify & decrypt all rows in memory, build in-page map, gather off-page reply IDs.
    let in_page_ids: HashSet<Uuid> = rows.iter().map(|r| r.id).collect();
    let mut pass1: Vec<(MessageRow, Option<EncryptedMessageEnvelope>, bool)> =
        Vec::with_capacity(rows.len());
    let mut in_page_decoded: HashMap<Uuid, (MessageRow, Option<EncryptedMessageEnvelope>)> =
        HashMap::with_capacity(rows.len());
    let mut off_page_reply_set: HashSet<Uuid> = HashSet::new();

    for row in rows {
        let env = decrypt_envelope_in_memory(&row, &epoch_keys, &profiles);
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

    // Wave 3 (conditional): batch-fetch off-page reply targets and any missing profiles/epochs.
    let mut off_page_decoded: HashMap<Uuid, (MessageRow, Option<EncryptedMessageEnvelope>)> =
        HashMap::new();
    if !off_page_reply_set.is_empty() {
        let off_ids: Vec<Uuid> = off_page_reply_set.into_iter().collect();
        let off_rows = state
            .supabase
            .get_messages_by_ids(&sess.supabase_access_token, &off_ids)
            .await?;

        let off_missing_senders: Vec<Uuid> = off_rows
            .iter()
            .filter(|r| r.conversation_id == cid && !profiles.contains_key(&r.sender_id))
            .map(|r| r.sender_id)
            .collect::<HashSet<_>>()
            .into_iter()
            .collect();
        let off_missing_epochs: Vec<i32> = off_rows
            .iter()
            .filter(|r| r.conversation_id == cid && !r.is_removed && !epoch_keys.contains_key(&r.epoch))
            .map(|r| r.epoch)
            .collect::<HashSet<_>>()
            .into_iter()
            .collect();

        if !off_missing_senders.is_empty() || !off_missing_epochs.is_empty() {
            let (extra_profs, extra_eps) = tokio::try_join!(
                async {
                    if off_missing_senders.is_empty() {
                        Ok(HashMap::new())
                    } else {
                        get_profiles_cached(
                            state,
                            &sess.supabase_access_token,
                            &off_missing_senders,
                        )
                        .await
                    }
                },
                async {
                    if off_missing_epochs.is_empty() {
                        Ok(HashMap::new())
                    } else {
                        preload_conversation_epochs(state, sess, cid, &off_missing_epochs).await
                    }
                }
            )?;
            profiles.extend(extra_profs);
            epoch_keys.extend(extra_eps);
        }

        for r in off_rows {
            let decoded = if r.conversation_id == cid {
                decrypt_envelope_in_memory(&r, &epoch_keys, &profiles)
            } else {
                None
            };
            off_page_decoded.insert(r.id, (r, decoded));
        }
    }

    let id_vec: Vec<Uuid> = in_page_ids.iter().copied().collect();
    let mut reactions_map = hydrate_reactions_for_messages(state, &sess, cid, &id_vec).await?;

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
                        &profiles,
                    ))
                }
            } else {
                Some(MessageReplyPreviewDto {
                    message_id: parent_id.to_string(),
                    sender_id: String::new(),
                    sender_display_name: "Unknown".to_string(),
                    status: DecryptionStatus::VerificationFailed,
                    text: None,
                    has_attachment: false,
                    attachment_mime: None,
                    is_edited: false,
                })
            }
        } else {
            None
        };

        if cross_conv_failed || (envelope.attachment.is_some() && row.media_object_path.is_none()) {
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
        });
    }

    state.search_index.upsert_dtos(&out);
    Ok(out)
}

pub async fn message_load_initial_core(
    state: &AppState,
    conversation_id: &str,
    limit: u32,
) -> Result<InitialConversationLoadDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;

    // Wave 1: messages + pinned metadata concurrently (no duplicate pinned_messages query).
    let (page_rows, pins) = tokio::try_join!(
        state
            .supabase
            .list_messages(&sess.supabase_access_token, cid, limit, None),
        async {
            Ok::<_, crate::supabase::SupabaseError>(
                state
                    .supabase
                    .list_pinned_messages(&sess.supabase_access_token, sess.user_id, cid)
                    .await
                    .unwrap_or_default(),
            )
        }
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

    let mut all_msg_ids: Vec<Uuid> = page_rows.iter().map(|r| r.id).collect();
    all_msg_ids.extend_from_slice(&off_page_pin_ids);

    let mut preload_user_ids: HashSet<Uuid> = page_rows.iter().map(|r| r.sender_id).collect();
    for p in &pins {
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

    // Wave 2: off-page pin rows + sender/pinner profiles + seen receipts + epoch keys concurrently.
    let (off_pin_rows, profiles, seen_map, epoch_keys) = tokio::try_join!(
        async {
            if off_page_pin_ids.is_empty() {
                Ok(Vec::new())
            } else {
                state
                    .supabase
                    .get_messages_by_ids(&sess.supabase_access_token, &off_page_pin_ids)
                    .await
                    .map_err(AppError::from)
            }
        },
        get_profiles_cached(state, &sess.supabase_access_token, &preload_user_vec),
        build_seen_map_for_messages(state, &sess.supabase_access_token, cid, &all_msg_ids),
        preload_conversation_epochs(state, &sess, cid, &needed_epochs),
    )?;

    let mut pinned_map: HashMap<Uuid, (PinnedMessageRow, String)> =
        HashMap::with_capacity(pins.len());
    for pin in &pins {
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

    let mut hydrated = hydrate_messages_batched(
        state,
        &sess,
        cid,
        combined_rows,
        &pinned_map,
        profiles,
        seen_map,
        epoch_keys,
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
        let pinner_name = pinned_map
            .get(&pin.message_id)
            .map(|(_, name)| name.clone())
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

    let (rows, pins) = tokio::try_join!(
        state
            .supabase
            .list_messages(&sess.supabase_access_token, cid, limit, before_dt),
        async {
            Ok::<_, crate::supabase::SupabaseError>(
                state
                    .supabase
                    .list_pinned_messages(&sess.supabase_access_token, sess.user_id, cid)
                    .await
                    .unwrap_or_default(),
            )
        }
    )?;

    let mut user_ids: HashSet<Uuid> = rows.iter().map(|r| r.sender_id).collect();
    for p in &pins {
        user_ids.insert(p.pinned_by);
    }
    let user_vec: Vec<Uuid> = user_ids.into_iter().collect();
    let msg_ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();
    let needed_epochs: Vec<i32> = rows
        .iter()
        .filter(|r| !r.is_removed)
        .map(|r| r.epoch)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();

    let (profiles, seen_map, epoch_keys) = tokio::try_join!(
        get_profiles_cached(state, &sess.supabase_access_token, &user_vec),
        build_seen_map_for_messages(state, &sess.supabase_access_token, cid, &msg_ids),
        preload_conversation_epochs(state, &sess, cid, &needed_epochs),
    )?;

    let mut pinned_map = HashMap::with_capacity(pins.len());
    for pin in &pins {
        let name = profiles
            .get(&pin.pinned_by)
            .map(|p| p.display_name.clone())
            .unwrap_or_else(|| "Member".to_string());
        pinned_map.insert(pin.message_id, (pin.clone(), name));
    }

    hydrate_messages_batched(
        state,
        &sess,
        cid,
        rows,
        &pinned_map,
        profiles,
        seen_map,
        epoch_keys,
    )
    .await
}

pub async fn message_send_core(
    state: &AppState,
    conversation_id: &str,
    text: Option<String>,
    attachment_path: Option<String>,
    reply_to_message_id: Option<String>,
    pasted_attachment: Option<PastedAttachmentInput>,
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

    if attachment_path.is_some() && pasted_attachment.is_some() {
        return Err(AppError::new(
            "INVALID_ATTACHMENT",
            "Cannot provide both attachment_path and pasted_attachment.",
        ));
    }

    let trimmed_text = text
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    if trimmed_text.is_none() && attachment_path.is_none() && pasted_attachment.is_none() {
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
        Some(MessageReplyPreviewDto {
            message_id: parent_id.to_string(),
            sender_id: parent_row.sender_id.to_string(),
            sender_display_name: parent_sender.display_name,
            status: DecryptionStatus::Verified,
            text: parent_env.text,
            has_attachment: parent_env.attachment.is_some(),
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
                Ok::<_, AppError>((mime_type, file_name, raw_bytes.len() as u64, raw_bytes, enc_media))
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
                if raw_bytes.is_empty() {
                    return Err(AppError::new(
                        "INVALID_ATTACHMENT",
                        "Pasted image payload is empty.",
                    ));
                }
                if raw_bytes.len() > MAX_CHAT_MEDIA_BYTES {
                    return Err(AppError::new(
                        "FILE_TOO_LARGE",
                        "Attachment exceeds the 50 MB limit.",
                    ));
                }
                let detected_mime = detect_pasted_image_mime(&raw_bytes).ok_or_else(|| {
                    AppError::new(
                        "UNSUPPORTED_MEDIA",
                        "Allowed pasted image formats: PNG, JPG, WEBP, GIF.",
                    )
                })?;
                let claimed = match pasted.mime_type.trim().to_ascii_lowercase().as_str() {
                    "image/jpg" => "image/jpeg".to_string(),
                    other => other.to_string(),
                };
                if claimed != detected_mime {
                    return Err(AppError::new(
                        "UNSUPPORTED_MEDIA",
                        "Pasted image bytes do not match declared MIME type.",
                    ));
                }
                let enc_media =
                    encrypt_media_attachment(cid, msg_id, active_epoch, &epoch_key, &raw_bytes)
                        .map_err(|_| AppError::new("CRYPTO_ERROR", "Media encryption failed"))?;
                let size_bytes = raw_bytes.len() as u64;
                let file_name = sanitize_download_filename(&pasted.file_name);
                Ok::<_, AppError>((detected_mime, file_name, size_bytes, raw_bytes, enc_media))
            })
            .await
            .map_err(|_| AppError::new("CRYPTO_ERROR", "Media preparation task failed"))??,
        )
    } else {
        None
    };

    if let Some((mime_type, file_name, size_bytes, raw_bytes, enc_media)) = prepared_media {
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
            .insert(cid, msg_id, mime_type.to_string(), raw_bytes);

        attachment_meta = Some(AttachmentMetadata {
            mime_type: mime_type.to_string(),
            file_name,
            size_bytes,
            media_nonce: B64.encode(enc_media.media_nonce),
            media_sha256: B64.encode(enc_media.media_sha256),
        });
        media_object_path = Some(obj_path);
    }

    let envelope = EncryptedMessageEnvelope {
        text: trimmed_text.clone(),
        attachment: attachment_meta.clone(),
        reply_to_message_id: reply_uuid,
        is_forwarded: false,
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

    let updated_envelope = EncryptedMessageEnvelope {
        text: Some(trimmed),
        attachment: existing_envelope.attachment,
        reply_to_message_id: existing_envelope.reply_to_message_id,
        is_forwarded: existing_envelope.is_forwarded,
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

    decrypt_message_row(state, updated_row).await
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
    let wiped = state
        .supabase
        .get_message(&sess.supabase_access_token, mid)
        .await?;
    decrypt_message_row(state, wiped).await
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

    let inserted = state
        .supabase
        .rpc_mark_conversation_read_up_to(&sess.supabase_access_token, sess.user_id, cid, target_mid)
        .await?;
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
) -> Result<Vec<MessageDto>, AppError> {
    message_list_core(&state, &conversation_id, limit, before).await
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

    let (rows, pins) = tokio::try_join!(
        state
            .supabase
            .list_messages_around(&sess.supabase_access_token, cid, target_mid, window),
        async {
            Ok::<_, crate::supabase::SupabaseError>(
                state
                    .supabase
                    .list_pinned_messages(&sess.supabase_access_token, sess.user_id, cid)
                    .await
                    .unwrap_or_default(),
            )
        }
    )?;
    if rows.is_empty() {
        return Ok(Vec::new());
    }

    let mut user_ids: HashSet<Uuid> = rows.iter().map(|r| r.sender_id).collect();
    for p in &pins {
        user_ids.insert(p.pinned_by);
    }
    let user_vec: Vec<Uuid> = user_ids.into_iter().collect();
    let msg_ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();
    let needed_epochs: Vec<i32> = rows
        .iter()
        .filter(|r| !r.is_removed)
        .map(|r| r.epoch)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();

    let (profiles, seen_map, epoch_keys) = tokio::try_join!(
        get_profiles_cached(state, &sess.supabase_access_token, &user_vec),
        build_seen_map_for_messages(state, &sess.supabase_access_token, cid, &msg_ids),
        preload_conversation_epochs(state, &sess, cid, &needed_epochs),
    )?;

    let mut pinned_map = HashMap::with_capacity(pins.len());
    for pin in &pins {
        let name = profiles
            .get(&pin.pinned_by)
            .map(|p| p.display_name.clone())
            .unwrap_or_else(|| "Member".to_string());
        pinned_map.insert(pin.message_id, (pin.clone(), name));
    }

    hydrate_messages_batched(
        state,
        &sess,
        cid,
        rows,
        &pinned_map,
        profiles,
        seen_map,
        epoch_keys,
    )
    .await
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
    if trimmed.is_empty() {
        return Ok(SearchResultsDto {
            hits: Vec::new(),
            total_matches: 0,
            synced_conversations: 0,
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

    let mut synced_conversations = 0usize;
    for cid in &conv_ids {
        if !state.search_index.is_fully_synced(*cid) {
            loop {
                let before = state.search_index.oldest_synced_at(*cid);
                let rows = state
                    .supabase
                    .list_messages(&sess.supabase_access_token, *cid, 100, before)
                    .await?;
                let reached_end = rows.len() < 100;
                let oldest = rows.iter().map(|r| r.created_at).min();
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
                    let (profiles, epoch_keys) = tokio::try_join!(
                        get_profiles_cached(state, &sess.supabase_access_token, &user_ids),
                        preload_conversation_epochs(state, &sess, *cid, &needed_epochs),
                    )?;
                    let _ = hydrate_messages_batched(
                        state,
                        &sess,
                        *cid,
                        rows,
                        &HashMap::new(),
                        profiles,
                        HashMap::new(),
                        epoch_keys,
                    )
                    .await?;
                }
                state.search_index.mark_page_synced(*cid, oldest, reached_end);
                if reached_end {
                    break;
                }
            }
        }
        synced_conversations += 1;
    }

    let clamped_limit = limit.clamp(1, 200);
    let (hits, total_matches) = state.search_index.search(trimmed, target_cid, clamped_limit);
    Ok(SearchResultsDto {
        hits,
        total_matches,
        synced_conversations,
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
        attachment: Option<(AttachmentMetadata, Zeroizing<Vec<u8>>)>,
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
        let mut new_att_meta: Option<AttachmentMetadata> = None;
        let mut new_media_path: Option<String> = None;

        if let Some((orig_meta, raw_bytes)) = item.attachment {
            let enc_media = encrypt_media_attachment(
                target_cid,
                new_mid,
                target_epoch,
                &target_epoch_key,
                &raw_bytes,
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
            state.media_cache.insert(
                target_cid,
                new_mid,
                orig_meta.mime_type.clone(),
                raw_bytes,
            );
            new_att_meta = Some(AttachmentMetadata {
                mime_type: orig_meta.mime_type,
                file_name: sanitize_download_filename(&orig_meta.file_name),
                size_bytes: orig_meta.size_bytes,
                media_nonce: B64.encode(enc_media.media_nonce),
                media_sha256: B64.encode(enc_media.media_sha256),
            });
            new_media_path = Some(obj_path);
        }

        let env = EncryptedMessageEnvelope {
            text: item.text.clone(),
            attachment: new_att_meta.clone(),
            reply_to_message_id: None,
            is_forwarded: true,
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
) -> Result<MessageDto, AppError> {
    let dto = message_send_core(
        &state,
        &conversation_id,
        text,
        attachment_path,
        reply_to_message_id,
        pasted_attachment,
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

pub async fn message_pin_core(
    state: &AppState,
    conversation_id: &str,
    message_id: &str,
) -> Result<PinnedMessageDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
    let mid = Uuid::parse_str(message_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid message ID"))?;

    let members = state
        .supabase
        .list_conversation_members(&sess.supabase_access_token, cid)
        .await?;
    if !members.iter().any(|m| m.user_id == sess.user_id) {
        return Err(AppError::new("FORBIDDEN", "Not a conversation member."));
    }

    let row = state
        .supabase
        .get_message(&sess.supabase_access_token, mid)
        .await?;
    if row.conversation_id != cid {
        return Err(AppError::new(
            "FORBIDDEN",
            "Message does not belong to this conversation.",
        ));
    }
    if row.is_removed {
        return Err(AppError::new(
            "MESSAGE_REMOVED",
            "Removed messages cannot be pinned.",
        ));
    }

    let pre_dto = decrypt_message_row(state, row.clone()).await?;
    if pre_dto.status != DecryptionStatus::Verified {
        return Err(AppError::new(
            "VERIFICATION_FAILED",
            "Unverified messages cannot be pinned.",
        ));
    }

    let pin_row = state
        .supabase
        .pin_message(&sess.supabase_access_token, sess.user_id, cid, mid)
        .await?;
    let pinner_name = get_profile_cached(state, &sess.supabase_access_token, pin_row.pinned_by)
        .await
        .map(|p| p.display_name)
        .unwrap_or_else(|_| "Member".to_string());

    let mut message_dto = pre_dto;
    message_dto.is_pinned = true;
    message_dto.pinned_at = Some(pin_row.pinned_at);
    message_dto.pinned_by_display_name = Some(pinner_name.clone());

    Ok(PinnedMessageDto {
        conversation_id: cid.to_string(),
        message_id: mid.to_string(),
        pinned_by_id: pin_row.pinned_by.to_string(),
        pinned_by_display_name: pinner_name,
        pinned_at: pin_row.pinned_at,
        message: message_dto,
    })
}

pub async fn message_unpin_core(
    state: &AppState,
    conversation_id: &str,
    message_id: &str,
) -> Result<(), AppError> {
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
    let mid = Uuid::parse_str(message_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid message ID"))?;

    let members = state
        .supabase
        .list_conversation_members(&sess.supabase_access_token, cid)
        .await?;
    if !members.iter().any(|m| m.user_id == sess.user_id) {
        return Err(AppError::new("FORBIDDEN", "Not a conversation member."));
    }

    state
        .supabase
        .unpin_message(&sess.supabase_access_token, sess.user_id, cid, mid)
        .await?;
    Ok(())
}

pub async fn message_list_pinned_core(
    state: &AppState,
    conversation_id: &str,
) -> Result<Vec<PinnedMessageDto>, AppError> {
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;

    let (members, pins) = tokio::try_join!(
        state
            .supabase
            .list_conversation_members(&sess.supabase_access_token, cid),
        state
            .supabase
            .list_pinned_messages(&sess.supabase_access_token, sess.user_id, cid)
    )?;
    if !members.iter().any(|m| m.user_id == sess.user_id) {
        return Err(AppError::new("FORBIDDEN", "Not a conversation member."));
    }
    if pins.is_empty() {
        return Ok(Vec::new());
    }

    let pin_msg_ids: Vec<Uuid> = pins
        .iter()
        .map(|p| p.message_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let rows_all = state
        .supabase
        .get_messages_by_ids(&sess.supabase_access_token, &pin_msg_ids)
        .await?;
    let rows: Vec<MessageRow> = rows_all
        .into_iter()
        .filter(|r| r.conversation_id == cid && !r.is_removed)
        .collect();

    let mut user_ids: HashSet<Uuid> = rows.iter().map(|r| r.sender_id).collect();
    for p in &pins {
        user_ids.insert(p.pinned_by);
    }
    let user_vec: Vec<Uuid> = user_ids.into_iter().collect();
    let valid_ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();
    let needed_epochs: Vec<i32> = rows
        .iter()
        .map(|r| r.epoch)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();

    let (profiles, seen_map, epoch_keys) = tokio::try_join!(
        get_profiles_cached(state, &sess.supabase_access_token, &user_vec),
        build_seen_map_for_messages(state, &sess.supabase_access_token, cid, &valid_ids),
        preload_conversation_epochs(state, &sess, cid, &needed_epochs),
    )?;

    let mut pinned_map = HashMap::with_capacity(pins.len());
    for pin in &pins {
        let name = profiles
            .get(&pin.pinned_by)
            .map(|p| p.display_name.clone())
            .unwrap_or_else(|| "Member".to_string());
        pinned_map.insert(pin.message_id, (pin.clone(), name));
    }

    let hydrated = hydrate_messages_batched(
        state,
        &sess,
        cid,
        rows,
        &pinned_map,
        profiles,
        seen_map,
        epoch_keys,
    )
    .await?;
    let dto_by_id: HashMap<String, MessageDto> =
        hydrated.into_iter().map(|d| (d.id.clone(), d)).collect();

    let mut out = Vec::new();
    for pin in pins {
        let mid_str = pin.message_id.to_string();
        let Some(dto) = dto_by_id.get(&mid_str) else {
            continue;
        };
        if dto.status != DecryptionStatus::Verified {
            continue;
        }
        let pinner_name = pinned_map
            .get(&pin.message_id)
            .map(|(_, name)| name.clone())
            .unwrap_or_else(|| "Member".to_string());
        out.push(PinnedMessageDto {
            conversation_id: cid.to_string(),
            message_id: mid_str,
            pinned_by_id: pin.pinned_by.to_string(),
            pinned_by_display_name: pinner_name,
            pinned_at: pin.pinned_at,
            message: dto.clone(),
        });
    }
    Ok(out)
}

#[tauri::command]
pub async fn message_pin<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    conversation_id: String,
    message_id: String,
) -> Result<PinnedMessageDto, AppError> {
    let pinned = message_pin_core(&state, &conversation_id, &message_id).await?;
    let _ = app.emit(
        "realtime:pins_changed",
        serde_json::json!({ "conversation_id": pinned.conversation_id }),
    );
    let _ = app.emit("realtime:message_upsert", &pinned.message);
    Ok(pinned)
}

#[tauri::command]
pub async fn message_unpin<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    conversation_id: String,
    message_id: String,
) -> Result<(), AppError> {
    message_unpin_core(&state, &conversation_id, &message_id).await?;
    let _ = app.emit(
        "realtime:pins_changed",
        serde_json::json!({ "conversation_id": conversation_id }),
    );
    if let (Ok(cid), Ok(mid)) = (
        Uuid::parse_str(&conversation_id),
        Uuid::parse_str(&message_id),
    ) {
        if let Ok(dto) = fetch_and_decrypt_single_message(&state, cid, mid).await {
            let _ = app.emit("realtime:message_upsert", &dto);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn message_list_pinned(
    state: State<'_, AppState>,
    conversation_id: String,
) -> Result<Vec<PinnedMessageDto>, AppError> {
    message_list_pinned_core(&state, &conversation_id).await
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

/// Resolves, downloads (on cache miss), cryptographically verifies, and caches decrypted attachment bytes in RAM.
pub async fn load_verified_media_bytes(
    state: &AppState,
    conversation_id: Uuid,
    message_id: Uuid,
) -> Result<(MediaCacheEntry, String), AppError> {
    let sess = state.ensure_active_session().await?;

    let desc = match state.media_descriptor_cache.get(conversation_id, message_id) {
        Some(d) => d,
        None => {
            let row = state
                .supabase
                .get_message(&sess.supabase_access_token, message_id)
                .await?;
            if row.conversation_id != conversation_id || row.is_removed {
                return Err(AppError::new("NOT_FOUND", "Attachment not available."));
            }
            let (Some(n), Some(c), Some(s), Some(obj_path)) = (
                &row.nonce,
                &row.ciphertext,
                &row.signature,
                &row.media_object_path,
            ) else {
                return Err(AppError::new("VERIFICATION_FAILED", "Attachment verification failed."));
            };
            let epoch_key = ensure_epoch_key(state, conversation_id, row.epoch).await?;
            let sender = get_profile_cached(state, &sess.supabase_access_token, row.sender_id).await?;
            let sender_pub = to_fixed_32(&sender.public_sign_key)?;
            let envelope = verify_and_decrypt_message(
                row.conversation_id,
                row.id,
                row.epoch,
                &epoch_key,
                &sender_pub,
                n,
                c,
                s,
            )
            .map_err(|_| AppError::new("VERIFICATION_FAILED", "Attachment message failed verification."))?;
            let att_meta = envelope
                .attachment
                .ok_or_else(|| AppError::new("NOT_FOUND", "Message has no attachment."))?;
            let d = MediaDescriptor {
                epoch: row.epoch,
                media_object_path: obj_path.clone(),
                attachment: att_meta,
            };
            state
                .media_descriptor_cache
                .insert(conversation_id, message_id, d.clone());
            d
        }
    };

    if let Some(entry) = state.media_cache.get(conversation_id, message_id) {
        return Ok((entry, desc.attachment.file_name));
    }

    let members = state
        .supabase
        .list_conversation_members(&sess.supabase_access_token, conversation_id)
        .await?;
    if !members.iter().any(|m| m.user_id == sess.user_id) {
        return Err(AppError::new("FORBIDDEN", "Not a conversation member."));
    }

    let epoch_key = ensure_epoch_key(state, conversation_id, desc.epoch).await?;
    let enc_blob = state
        .supabase
        .download_storage_object(&sess.supabase_access_token, "chat-media", &desc.media_object_path)
        .await?;
    let desc_epoch = desc.epoch;
    let desc_attachment = desc.attachment.clone();
    let plain_media = tokio::task::spawn_blocking(move || {
        decrypt_media_attachment(
            conversation_id,
            message_id,
            desc_epoch,
            &epoch_key,
            &desc_attachment,
            &enc_blob,
        )
        .map_err(|_| AppError::new("VERIFICATION_FAILED", "Attachment decryption verification failed."))
    })
    .await
    .map_err(|_| AppError::new("CRYPTO_ERROR", "Media decryption task failed"))??;

    state.media_cache.insert(
        conversation_id,
        message_id,
        desc.attachment.mime_type.clone(),
        plain_media.clone(),
    );

    Ok((
        MediaCacheEntry {
            mime_type: desc.attachment.mime_type,
            bytes: plain_media,
        },
        desc.attachment.file_name,
    ))
}

#[tauri::command]
pub async fn message_save_attachment<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    conversation_id: String,
    message_id: String,
) -> Result<bool, AppError> {
    let cid = Uuid::parse_str(&conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
    let mid = Uuid::parse_str(&message_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid message ID"))?;

    let (entry, raw_name) = load_verified_media_bytes(&state, cid, mid).await?;
    let safe_name = sanitize_download_filename(&raw_name);

    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_file_name(&safe_name)
        .save_file(move |file_path| {
            let _ = tx.send(file_path);
        });
    let chosen = rx
        .await
        .map_err(|_| AppError::new("DIALOG_ERROR", "Save dialog aborted."))?;
    let Some(file_path) = chosen else {
        return Ok(false);
    };
    let dest = file_path
        .into_path()
        .map_err(|_| AppError::new("IO_ERROR", "Unsupported destination file path."))?;
    fs::write(&dest, &*entry.bytes)
        .map_err(|_| AppError::new("IO_ERROR", "Failed writing attachment to destination."))?;
    Ok(true)
}

#[tauri::command]
pub async fn message_copy_image(
    state: State<'_, AppState>,
    conversation_id: String,
    message_id: String,
) -> Result<(), AppError> {
    let cid = Uuid::parse_str(&conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
    let mid = Uuid::parse_str(&message_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid message ID"))?;

    let (entry, _) = load_verified_media_bytes(&state, cid, mid).await?;
    if !matches!(
        entry.mime_type.as_str(),
        "image/png" | "image/jpeg" | "image/webp" | "image/gif"
    ) {
        return Err(AppError::new(
            "UNSUPPORTED_MEDIA",
            "Only PNG, JPEG, WEBP, and GIF images can be copied to the clipboard.",
        ));
    }

    copy_image_bytes(&entry.mime_type, &entry.bytes)
}

#[tauri::command]
pub async fn typing_set_status<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    conversation_id: String,
    is_typing: bool,
) -> Result<(), AppError> {
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(&conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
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

pub async fn hydrate_reactions_for_messages(
    state: &AppState,
    sess: &DpapiProtectedSession,
    conversation_id: Uuid,
    message_ids: &[Uuid],
) -> Result<HashMap<Uuid, Vec<ReactionSummaryDto>>, AppError> {
    if message_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = state
        .supabase
        .list_reactions_for_messages(&sess.supabase_access_token, conversation_id, message_ids)
        .await?;
    if rows.is_empty() {
        return Ok(HashMap::new());
    }

    let user_ids: Vec<Uuid> = rows
        .iter()
        .map(|r| r.user_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let epochs: Vec<i32> = rows
        .iter()
        .map(|r| r.epoch)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();

    let profiles = get_profiles_cached(state, &sess.supabase_access_token, &user_ids).await?;
    let mut epoch_keys: HashMap<i32, [u8; 32]> = HashMap::new();
    for ep in epochs {
        if let Ok(key) = ensure_epoch_key(state, conversation_id, ep).await {
            epoch_keys.insert(ep, key);
        }
    }

    // Aggregate per (message_id, emoji) -> (count, reacted_by_me)
    let mut by_msg: HashMap<Uuid, HashMap<String, (u32, bool)>> = HashMap::new();
    for row in rows {
        let Some(epoch_key) = epoch_keys.get(&row.epoch) else {
            continue;
        };
        let Some(profile) = profiles.get(&row.user_id) else {
            continue;
        };
        let Ok(pub_sign): Result<[u8; 32], _> = profile.public_sign_key.as_slice().try_into() else {
            continue;
        };
        let Ok(env) = verify_and_decrypt_reaction(
            conversation_id,
            row.message_id,
            row.user_id,
            row.epoch,
            epoch_key,
            &pub_sign,
            &row.nonce,
            &row.ciphertext,
            &row.signature,
        ) else {
            continue;
        };
        let counts = by_msg.entry(row.message_id).or_default();
        let is_me = row.user_id == sess.user_id;
        for emoji in env.emojis {
            let entry = counts.entry(emoji).or_insert((0, false));
            entry.0 += 1;
            if is_me {
                entry.1 = true;
            }
        }
    }

    let mut out = HashMap::new();
    for (msg_id, counts) in by_msg {
        let mut list = Vec::new();
        for &emoji in &CURATED_REACTION_EMOJIS {
            if let Some(&(count, reacted_by_me)) = counts.get(emoji) {
                list.push(ReactionSummaryDto {
                    emoji: emoji.to_string(),
                    count,
                    reacted_by_me,
                });
            }
        }
        out.insert(msg_id, list);
    }
    Ok(out)
}

pub async fn hydrate_reactions_for_message(
    state: &AppState,
    sess: &DpapiProtectedSession,
    conversation_id: Uuid,
    message_id: Uuid,
) -> Result<Vec<ReactionSummaryDto>, AppError> {
    let mut map =
        hydrate_reactions_for_messages(state, sess, conversation_id, &[message_id]).await?;
    Ok(map.remove(&message_id).unwrap_or_default())
}

pub async fn message_toggle_reaction_core(
    state: &AppState,
    conversation_id: &str,
    message_id: &str,
    emoji: &str,
) -> Result<Vec<ReactionSummaryDto>, AppError> {
    if !CURATED_REACTION_EMOJIS.contains(&emoji) {
        return Err(AppError::new(
            "INVALID_REACTION",
            "Reaction emoji is not in the curated allowlist.",
        ));
    }
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
    let mid = Uuid::parse_str(message_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid message ID"))?;
    let sess = state.ensure_active_session().await?;

    let conv = state
        .supabase
        .get_conversation_by_id(&sess.supabase_access_token, cid)
        .await?;
    let members = state
        .supabase
        .list_conversation_members(&sess.supabase_access_token, cid)
        .await?;
    if !members.iter().any(|m| m.user_id == sess.user_id) {
        return Err(AppError::new(
            "FORBIDDEN",
            "You are not a member of this conversation.",
        ));
    }

    let (active_epoch, active_epoch_key) = ensure_group_rekeyed_for_send(state, &sess, &conv).await?;

    let msg_rows = state
        .supabase
        .get_messages_by_ids(&sess.supabase_access_token, &[mid])
        .await?;
    let target_msg = msg_rows
        .into_iter()
        .find(|m| m.id == mid && m.conversation_id == cid)
        .ok_or_else(|| AppError::new("NOT_FOUND", "Message not found in conversation"))?;
    if target_msg.is_removed {
        return Err(AppError::new(
            "INVALID_STATE",
            "Cannot react to a removed message.",
        ));
    }

    let sender_prof =
        get_profile_cached(state, &sess.supabase_access_token, target_msg.sender_id).await?;
    let sender_pub: [u8; 32] = sender_prof
        .public_sign_key
        .as_slice()
        .try_into()
        .map_err(|_| AppError::new("CRYPTO_ERROR", "Invalid sender sign key"))?;
    let msg_key = ensure_epoch_key(state, cid, target_msg.epoch).await?;
    let (Some(m_nonce), Some(m_ct), Some(m_sig)) = (
        target_msg.nonce.as_deref(),
        target_msg.ciphertext.as_deref(),
        target_msg.signature.as_deref(),
    ) else {
        return Err(AppError::new(
            "VERIFICATION_FAILED",
            "Cannot react to unverified message.",
        ));
    };
    if verify_and_decrypt_message(
        cid,
        mid,
        target_msg.epoch,
        &msg_key,
        &sender_pub,
        m_nonce,
        m_ct,
        m_sig,
    )
    .is_err()
    {
        return Err(AppError::new(
            "VERIFICATION_FAILED",
            "Cannot react to unverified message.",
        ));
    }

    let existing_rows = state
        .supabase
        .list_reactions_for_messages(&sess.supabase_access_token, cid, &[mid])
        .await?;
    let mut distinct_emojis: HashSet<String> = HashSet::new();
    let mut my_emojis: Vec<String> = Vec::new();

    if !existing_rows.is_empty() {
        let user_ids: Vec<Uuid> = existing_rows.iter().map(|r| r.user_id).collect();
        let profs = get_profiles_cached(state, &sess.supabase_access_token, &user_ids).await?;
        for row in existing_rows {
            let Ok(ep_key) = ensure_epoch_key(state, cid, row.epoch).await else {
                continue;
            };
            let Some(prof) = profs.get(&row.user_id) else {
                continue;
            };
            let Ok(pub_k): Result<[u8; 32], _> = prof.public_sign_key.as_slice().try_into() else {
                continue;
            };
            if let Ok(env) = verify_and_decrypt_reaction(
                cid,
                mid,
                row.user_id,
                row.epoch,
                &ep_key,
                &pub_k,
                &row.nonce,
                &row.ciphertext,
                &row.signature,
            ) {
                for e in &env.emojis {
                    distinct_emojis.insert(e.clone());
                }
                if row.user_id == sess.user_id {
                    my_emojis = env.emojis;
                }
            }
        }
    }

    if let Some(pos) = my_emojis.iter().position(|e| e == emoji) {
        my_emojis.remove(pos);
    } else {
        if !distinct_emojis.contains(emoji) && distinct_emojis.len() >= 20 {
            return Err(AppError::new(
                "REACTION_LIMIT_EXCEEDED",
                "Maximum 20 distinct emojis per message reached.",
            ));
        }
        my_emojis.push(emoji.to_string());
    }

    if my_emojis.is_empty() {
        state
            .supabase
            .delete_message_reaction(&sess.supabase_access_token, cid, mid, sess.user_id)
            .await?;
    } else {
        let payload = encrypt_and_sign_reaction(
            cid,
            mid,
            sess.user_id,
            active_epoch,
            &active_epoch_key,
            &sess.ed25519_private_key,
            &EncryptedReactionEnvelope { emojis: my_emojis },
        )
        .map_err(|_| AppError::new("CRYPTO_ERROR", "Failed to encrypt reaction"))?;
        let row = MessageReactionRow {
            conversation_id: cid,
            message_id: mid,
            user_id: sess.user_id,
            epoch: active_epoch,
            nonce: payload.nonce.to_vec(),
            ciphertext: payload.ciphertext,
            signature: payload.signature.to_vec(),
            updated_at: Utc::now(),
        };
        state
            .supabase
            .upsert_message_reaction(&sess.supabase_access_token, &row)
            .await?;
    }

    hydrate_reactions_for_message(state, &sess, cid, mid).await
}

#[tauri::command]
pub async fn message_toggle_reaction(
    state: State<'_, AppState>,
    conversation_id: String,
    message_id: String,
    emoji: String,
) -> Result<Vec<ReactionSummaryDto>, AppError> {
    message_toggle_reaction_core(&state, &conversation_id, &message_id, &emoji).await
}
