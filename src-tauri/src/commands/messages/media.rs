use std::fs;
use std::path::Path;

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use tauri::{AppHandle, Runtime, State};
use uuid::Uuid;
use zeroize::Zeroizing;

pub use crate::crypto::aead::is_inline_media_mime;

use crate::crypto::aead::{
    decrypt_media_attachment, verify_and_decrypt_message,
    AttachmentMetadata,
};
use crate::platform::clipboard::{
    copy_image_bytes, generate_image_thumbnail_data_url, sanitize_download_filename,
};
use crate::state::media_cache::{MediaCacheEntry, MediaDescriptor};

use crate::commands::conversations::ensure_epoch_key;
use crate::commands::{
    get_profile_cached,
    AppError, AppState, AttachmentKind, MediaAttachmentDto, StagedFilePreviewDto,
};

use super::to_fixed_32;

pub(crate) const MAX_CHAT_MEDIA_BYTES: usize = 50 * 1024 * 1024; // 50 MB (52,428,800 bytes)
pub(crate) const MAX_PASTE_B64_LEN: usize = MAX_CHAT_MEDIA_BYTES.div_ceil(3) * 4;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct PastedAttachmentInput {
    pub file_name: String,
    pub mime_type: String,
    pub bytes_base64: String,
}

pub(crate) fn detect_pasted_image_mime(bytes: &[u8]) -> Option<&'static str> {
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
        Some(crate::commands::media_protocol_url(&format!(
            "/{conversation_id}/{message_id}"
        )))
    };
    MediaAttachmentDto {
        mime_type: att_meta.mime_type.clone(),
        file_name: att_meta.file_name.clone(),
        size_bytes: att_meta.size_bytes,
        kind,
        is_executable: is_executable_filename(&att_meta.file_name),
        is_spoiler: att_meta.is_spoiler,
        media_url,
    }
}

pub async fn load_verified_media_bytes(
    state: &AppState,
    conversation_id: Uuid,
    message_id: Uuid,
) -> Result<(MediaCacheEntry, String), AppError> {
    let sess = state.ensure_active_session().await?;

    let desc = match state.media_descriptor_cache.get(conversation_id, message_id) {
        Some(d) => {
            if d.expires_at.is_some_and(|exp| exp <= chrono::Utc::now()) {
                state.media_cache.remove(conversation_id, message_id);
                state.media_descriptor_cache.remove(conversation_id, message_id);
                return Err(AppError::new("NOT_FOUND", "Attachment expired."));
            }
            d
        }
        None => {
            let row = state
                .supabase
                .get_message(&sess.supabase_access_token, message_id)
                .await?;
            if row.conversation_id != conversation_id
                || row.is_removed
                || row.expires_at.is_some_and(|exp| exp <= chrono::Utc::now())
            {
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
            if envelope.expires_at != row.expires_at {
                return Err(AppError::new("VERIFICATION_FAILED", "Attachment message failed verification."));
            }
            let att_meta = envelope
                .attachment
                .ok_or_else(|| AppError::new("NOT_FOUND", "Message has no attachment."))?;
            let d = MediaDescriptor {
                epoch: row.epoch,
                media_object_path: obj_path.clone(),
                attachment: att_meta,
                expires_at: envelope.expires_at,
            };
            state
                .media_descriptor_cache
                .insert(conversation_id, message_id, d.clone());
            d
        }
    };

    if let Some(entry) = state.media_cache.get(conversation_id, message_id) {
        if entry.expires_at.is_some_and(|exp| exp <= chrono::Utc::now()) {
            state.media_cache.remove(conversation_id, message_id);
            state.media_descriptor_cache.remove(conversation_id, message_id);
            return Err(AppError::new("NOT_FOUND", "Attachment expired."));
        }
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

    state.media_cache.insert_with_expiry(
        conversation_id,
        message_id,
        desc.attachment.mime_type.clone(),
        plain_media.clone(),
        desc.expires_at,
    );

    Ok((
        MediaCacheEntry {
            mime_type: desc.attachment.mime_type,
            bytes: plain_media,
            expires_at: desc.expires_at,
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

const MAX_STAGED_PREVIEW_ITEMS: usize = 10;
const DIRECT_PREVIEW_MAX_BYTES: usize = 2 * 1024 * 1024;

pub async fn attachment_stage_preview_core(
    state: &AppState,
    file_paths: Vec<String>,
) -> Result<Vec<StagedFilePreviewDto>, AppError> {
    let _sess = state.ensure_active_session().await?;
    if file_paths.len() > MAX_STAGED_PREVIEW_ITEMS {
        return Err(AppError::new(
            "TOO_MANY_ATTACHMENTS",
            format!("You can attach up to {MAX_STAGED_PREVIEW_ITEMS} files per batch."),
        ));
    }

    tokio::task::spawn_blocking(move || {
        let mut results = Vec::with_capacity(file_paths.len());
        for raw_path in file_paths {
            let path = Path::new(&raw_path);
            let raw_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("attachment");
            let file_name = sanitize_download_filename(raw_name);
            let mime_type = detect_attachment_mime(path).to_string();
            let kind = classify_attachment_kind(&mime_type);
            let is_executable = is_executable_filename(&file_name);

            let meta = match fs::metadata(path) {
                Ok(m) if m.is_file() => m,
                Ok(_) => {
                    results.push(StagedFilePreviewDto {
                        file_path: raw_path,
                        file_name,
                        mime_type,
                        size_bytes: 0,
                        kind,
                        is_executable,
                        preview_data_url: None,
                        error: Some("Selected path is not a readable file.".to_string()),
                    });
                    continue;
                }
                Err(_) => {
                    results.push(StagedFilePreviewDto {
                        file_path: raw_path,
                        file_name,
                        mime_type,
                        size_bytes: 0,
                        kind,
                        is_executable,
                        preview_data_url: None,
                        error: Some("Unable to read attachment file.".to_string()),
                    });
                    continue;
                }
            };

            let size_bytes = meta.len();
            if size_bytes == 0 {
                results.push(StagedFilePreviewDto {
                    file_path: raw_path,
                    file_name,
                    mime_type,
                    size_bytes: 0,
                    kind,
                    is_executable,
                    preview_data_url: None,
                    error: Some("Attachment file cannot be empty.".to_string()),
                });
                continue;
            }
            if size_bytes as usize > MAX_CHAT_MEDIA_BYTES {
                results.push(StagedFilePreviewDto {
                    file_path: raw_path,
                    file_name,
                    mime_type,
                    size_bytes,
                    kind,
                    is_executable,
                    preview_data_url: None,
                    error: Some("Attachment exceeds the 50 MB limit.".to_string()),
                });
                continue;
            }

            let mut preview_data_url = None;
            let mut effective_mime = mime_type;
            let mut effective_kind = kind;
            if kind == AttachmentKind::Image {
                if let Ok(raw) = fs::read(path) {
                    let bytes = Zeroizing::new(raw);
                    if let Some(magic_mime) = detect_pasted_image_mime(&bytes) {
                        effective_mime = magic_mime.to_string();
                        effective_kind = AttachmentKind::Image;
                        if bytes.len() <= DIRECT_PREVIEW_MAX_BYTES {
                            preview_data_url = Some(format!(
                                "data:{};base64,{}",
                                magic_mime,
                                B64.encode(&*bytes)
                            ));
                        } else {
                            preview_data_url = generate_image_thumbnail_data_url(&bytes, 256);
                        }
                    } else {
                        effective_mime = "application/octet-stream".to_string();
                        effective_kind = AttachmentKind::File;
                    }
                }
            }

            results.push(StagedFilePreviewDto {
                file_path: raw_path,
                file_name,
                mime_type: effective_mime,
                size_bytes,
                kind: effective_kind,
                is_executable,
                preview_data_url,
                error: None,
            });
        }
        results
    })
    .await
    .map_err(|_| AppError::new("IO_ERROR", "Failed staging attachment previews."))
}

#[tauri::command]
pub async fn attachment_stage_preview(
    state: State<'_, AppState>,
    file_paths: Vec<String>,
) -> Result<Vec<StagedFilePreviewDto>, AppError> {
    attachment_stage_preview_core(&state, file_paths).await
}

