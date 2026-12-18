use std::fs;

use base64::{engine::general_purpose::STANDARD as B64, engine::general_purpose::URL_SAFE_NO_PAD as B64URL, Engine};
use chrono::Utc;
use rand_core::{OsRng, RngCore};
use serde::Serialize;
use tauri::{AppHandle, Runtime, State};
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::commands::messages::extract_image_dimensions;
use crate::commands::{AppError, AppState};
use crate::crypto::phone_drop::{
    decrypt_phone_drop, encrypt_phone_drop, hash_write_token, PhoneDropPayload, PhoneDropSender,
    PHONE_DROP_MAX_TEXT_BYTES,
};
use crate::platform::clipboard::{copy_image_bytes, sanitize_download_filename};
use crate::platform::dpapi::PersistedPhoneDropPairing;
use crate::state::media_cache::MediaCacheEntry;
use crate::supabase::PhoneDropItemRow;

const MAX_EAGER_PHONE_DROP_IMAGES: usize = 16;

#[derive(Debug, Clone, Serialize)]
pub struct PhoneDropStatusDto {
    pub paired: bool,
    pub channel_id: Option<String>,
    pub drop_base_url: Option<String>,
    pub created_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PhoneDropPairCreatedDto {
    pub channel_id: String,
    pub pairing_url: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PhoneDropItemDto {
    pub id: String,
    pub sender: PhoneDropSender,
    pub created_at: String,
    pub expires_at: String,
    pub status: &'static str,
    pub kind: Option<&'static str>,
    pub text: Option<String>,
    pub file_name: Option<String>,
    pub mime_type: Option<String>,
    pub byte_size: Option<usize>,
    pub media_url: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

pub fn phone_drop_media_url(channel_id: Uuid, item_id: Uuid) -> String {
    crate::commands::media_protocol_url(&format!("/phone-drop/{channel_id}/{item_id}"))
}

fn is_active_pairing_unlocked(state: &AppState, channel_id: Uuid) -> bool {
    let guard = state.session.lock().expect("session lock");
    guard
        .as_ref()
        .filter(|s| !s.is_locked)
        .and_then(|s| s.phone_drop_pairing.as_ref())
        .is_some_and(|p| p.channel_id == channel_id)
}

fn verification_failed_dto(row: &PhoneDropItemRow) -> PhoneDropItemDto {
    PhoneDropItemDto {
        id: row.id.to_string(),
        sender: row.sender,
        created_at: row.created_at.to_rfc3339(),
        expires_at: row.expires_at.to_rfc3339(),
        status: "verification_failed",
        kind: None,
        text: None,
        file_name: None,
        mime_type: None,
        byte_size: None,
        media_url: None,
        width: None,
        height: None,
    }
}

fn decrypt_row_to_dto(
    key: &[u8; 32],
    channel_id: Uuid,
    row: &PhoneDropItemRow,
) -> (PhoneDropItemDto, Option<(String, Zeroizing<Vec<u8>>)>) {
    if row.channel_id != channel_id || row.expires_at <= Utc::now() {
        return (verification_failed_dto(row), None);
    }

    let Ok(payload) = decrypt_phone_drop(
        key,
        channel_id,
        row.id,
        row.sender,
        &row.nonce,
        &row.ciphertext,
    ) else {
        return (verification_failed_dto(row), None);
    };

    match payload {
        PhoneDropPayload::Text(text) => (
            PhoneDropItemDto {
                id: row.id.to_string(),
                sender: row.sender,
                created_at: row.created_at.to_rfc3339(),
                expires_at: row.expires_at.to_rfc3339(),
                status: "ok",
                kind: Some("text"),
                text: Some(text),
                file_name: None,
                mime_type: None,
                byte_size: None,
                media_url: None,
                width: None,
                height: None,
            },
            None,
        ),
        PhoneDropPayload::Image {
            file_name,
            mime_type,
            bytes,
        } => {
            let byte_size = bytes.len();
            let dims = extract_image_dimensions(&bytes);
            let dto = PhoneDropItemDto {
                id: row.id.to_string(),
                sender: row.sender,
                created_at: row.created_at.to_rfc3339(),
                expires_at: row.expires_at.to_rfc3339(),
                status: "ok",
                kind: Some("image"),
                text: None,
                file_name: Some(file_name),
                mime_type: Some(mime_type.clone()),
                byte_size: Some(byte_size),
                media_url: Some(phone_drop_media_url(channel_id, row.id)),
                width: dims.map(|(w, _)| w),
                height: dims.map(|(_, h)| h),
            };
            (dto, Some((mime_type, bytes)))
        }
    }
}

pub fn validate_drop_base_url(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 256 {
        return Err(AppError::new(
            "INVALID_URL",
            "Drop page URL must be between 1 and 256 characters.",
        ));
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(AppError::new(
            "INVALID_URL",
            "Drop page URL must not contain whitespace or control characters.",
        ));
    }
    if trimmed.contains('?') || trimmed.contains('#') {
        return Err(AppError::new(
            "INVALID_URL",
            "Drop page URL must not contain query strings or fragments.",
        ));
    }
    let Some(rest) = trimmed.strip_prefix("https://") else {
        return Err(AppError::new(
            "INVALID_URL",
            "Drop page URL must use https://.",
        ));
    };
    let host = rest.split('/').next().unwrap_or("");
    if host.is_empty() || host.contains('@') {
        return Err(AppError::new(
            "INVALID_URL",
            "Drop page URL must contain a valid HTTPS host.",
        ));
    }
    Ok(trimmed.to_string())
}

pub fn phone_drop_status_core(state: &AppState) -> Result<PhoneDropStatusDto, AppError> {
    let sess = state.active_session()?;
    if sess.is_locked {
        return Err(AppError::new("SESSION_LOCKED", "Session is locked."));
    }
    Ok(match sess.phone_drop_pairing {
        Some(ref p) => PhoneDropStatusDto {
            paired: true,
            channel_id: Some(p.channel_id.to_string()),
            drop_base_url: Some(p.drop_base_url.clone()),
            created_at: Some(p.created_at.to_rfc3339()),
        },
        None => PhoneDropStatusDto {
            paired: false,
            channel_id: None,
            drop_base_url: None,
            created_at: None,
        },
    })
}

pub async fn clear_stale_phone_drop_pairing_core(
    state: &AppState,
    expected_channel_id: Option<Uuid>,
) -> Result<bool, AppError> {
    let sess = state.active_session()?;
    let Some(ref pairing) = sess.phone_drop_pairing else {
        return Ok(false);
    };
    if expected_channel_id.is_some_and(|cid| cid != pairing.channel_id) {
        return Ok(false);
    }
    let channel_id = pairing.channel_id;
    let uid = sess.user_id;

    state.media_cache.remove_conversation(channel_id);

    let session_path = state.session_path.clone();
    let file_lock = std::sync::Arc::clone(&state.session_file_lock);
    tokio::task::spawn_blocking(move || {
        let _guard = file_lock.lock().expect("session file lock");
        crate::platform::dpapi::save_phone_drop_pairing(&session_path, uid, None)
    })
    .await
    .map_err(|_| AppError::new("DPAPI_ERROR", "Phone drop persistence task failed."))?
    .map_err(|_| AppError::new("DPAPI_ERROR", "Failed to clear phone drop pairing."))?;

    state
        .mutate_session_for_user(uid, move |cur| {
            if cur
                .phone_drop_pairing
                .as_ref()
                .is_some_and(|p| p.channel_id == channel_id)
            {
                cur.phone_drop_pairing = None;
            }
        })
        .await?;
    Ok(true)
}

pub async fn phone_drop_pair_create_core(
    state: &AppState,
    drop_base_url: String,
) -> Result<PhoneDropPairCreatedDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let base_url = validate_drop_base_url(&drop_base_url)?;

    if let Some(ref old_pairing) = sess.phone_drop_pairing {
        state.media_cache.remove_conversation(old_pairing.channel_id);
    }

    let channel_id = Uuid::new_v4();
    let mut key = Zeroizing::new([0u8; 32]);
    let mut write_token = Zeroizing::new([0u8; 32]);
    OsRng.fill_bytes(&mut *key);
    OsRng.fill_bytes(&mut *write_token);

    let token_hash = hash_write_token(&write_token);
    let row = state
        .supabase
        .upsert_phone_drop_channel(
            &sess.supabase_access_token,
            sess.user_id,
            channel_id,
            &token_hash,
        )
        .await
        .map_err(AppError::from)?;

    let pairing = PersistedPhoneDropPairing {
        channel_id,
        key: *key,
        drop_base_url: base_url.clone(),
        created_at: row.created_at,
    };

    let pairing_for_disk = pairing.clone();
    let session_path = state.session_path.clone();
    let file_lock = std::sync::Arc::clone(&state.session_file_lock);
    let uid = sess.user_id;
    tokio::task::spawn_blocking(move || {
        let _guard = file_lock.lock().expect("session file lock");
        crate::platform::dpapi::save_phone_drop_pairing(
            &session_path,
            uid,
            Some(&pairing_for_disk),
        )
    })
    .await
    .map_err(|_| AppError::new("DPAPI_ERROR", "Phone drop persistence task failed."))?
    .map_err(|_| AppError::new("DPAPI_ERROR", "Failed to persist phone drop pairing."))?;

    state
        .mutate_session_for_user(sess.user_id, move |cur| {
            cur.phone_drop_pairing = Some(pairing);
        })
        .await?;

    let (supabase_url, anon_key) = state.supabase.supabase_url_and_anon_key();
    let fragment = format!(
        "{}.{}.{}.{}.{}",
        B64URL.encode(channel_id.as_bytes()),
        B64URL.encode(&*key),
        B64URL.encode(&*write_token),
        B64URL.encode(supabase_url.as_bytes()),
        B64URL.encode(anon_key.as_bytes()),
    );

    Ok(PhoneDropPairCreatedDto {
        channel_id: channel_id.to_string(),
        pairing_url: format!("{base_url}#{fragment}"),
        created_at: row.created_at.to_rfc3339(),
    })
}

pub async fn phone_drop_unpair_core(state: &AppState) -> Result<(), AppError> {
    let sess = state.ensure_active_session().await?;
    if let Some(ref pairing) = sess.phone_drop_pairing {
        state.media_cache.remove_conversation(pairing.channel_id);
    }

    state
        .supabase
        .delete_phone_drop_channel(&sess.supabase_access_token, sess.user_id)
        .await
        .map_err(AppError::from)?;

    let session_path = state.session_path.clone();
    let file_lock = std::sync::Arc::clone(&state.session_file_lock);
    let uid = sess.user_id;
    tokio::task::spawn_blocking(move || {
        let _guard = file_lock.lock().expect("session file lock");
        crate::platform::dpapi::save_phone_drop_pairing(&session_path, uid, None)
    })
    .await
    .map_err(|_| AppError::new("DPAPI_ERROR", "Phone drop persistence task failed."))?
    .map_err(|_| AppError::new("DPAPI_ERROR", "Failed to clear phone drop pairing."))?;

    state
        .mutate_session_for_user(sess.user_id, |cur| {
            cur.phone_drop_pairing = None;
        })
        .await?;
    Ok(())
}

pub async fn phone_drop_list_items_core(state: &AppState) -> Result<Vec<PhoneDropItemDto>, AppError> {
    let sess = state.ensure_active_session().await?;
    let Some(pairing) = sess.phone_drop_pairing.as_ref() else {
        return Err(AppError::new("NOT_PAIRED", "Phone drop is not paired."));
    };

    let server_channel = state
        .supabase
        .get_phone_drop_channel(&sess.supabase_access_token, sess.user_id)
        .await
        .map_err(AppError::from)?;
    if server_channel.is_none_or(|ch| ch.id != pairing.channel_id) {
        let _ = clear_stale_phone_drop_pairing_core(state, Some(pairing.channel_id)).await;
        return Err(AppError::new(
            "NOT_PAIRED",
            "Phone drop pairing was revoked.",
        ));
    }

    let rows = state
        .supabase
        .list_phone_drop_items(&sess.supabase_access_token, sess.user_id)
        .await
        .map_err(AppError::from)?;

    let mut dtos = Vec::with_capacity(rows.len());
    let mut decrypted_images: Vec<(Uuid, chrono::DateTime<Utc>, String, Zeroizing<Vec<u8>>)> =
        Vec::new();

    for row in &rows {
        let (dto, img) = decrypt_row_to_dto(&pairing.key, pairing.channel_id, row);
        if let Some((mime_type, bytes)) = img {
            decrypted_images.push((row.id, row.expires_at, mime_type, bytes));
        }
        dtos.push(dto);
    }

    // Eagerly cache at most the 16 newest valid images so Phone Drop does not thrash chat media.
    if is_active_pairing_unlocked(state, pairing.channel_id) {
        for (item_id, expires_at, mime_type, bytes) in
            decrypted_images.into_iter().rev().take(MAX_EAGER_PHONE_DROP_IMAGES)
        {
            state.media_cache.insert_with_expiry(
                pairing.channel_id,
                item_id,
                mime_type,
                bytes,
                Some(expires_at),
            );
        }
    }

    Ok(dtos)
}

pub async fn decrypt_phone_drop_item_by_id_core(
    state: &AppState,
    item_id: Uuid,
) -> Result<Option<PhoneDropItemDto>, AppError> {
    let sess = state.ensure_active_session().await?;
    let Some(pairing) = sess.phone_drop_pairing.as_ref() else {
        return Ok(None);
    };
    let Some(row) = state
        .supabase
        .get_phone_drop_item_by_id(&sess.supabase_access_token, sess.user_id, item_id)
        .await
        .map_err(AppError::from)?
    else {
        return Ok(None);
    };
    let (dto, img) = decrypt_row_to_dto(&pairing.key, pairing.channel_id, &row);
    if let Some((mime_type, bytes)) = img {
        if is_active_pairing_unlocked(state, pairing.channel_id) {
            state.media_cache.insert_with_expiry(
                pairing.channel_id,
                row.id,
                mime_type,
                bytes,
                Some(row.expires_at),
            );
        }
    }
    Ok(Some(dto))
}

pub async fn phone_drop_send_text_core(
    state: &AppState,
    text: String,
) -> Result<PhoneDropItemDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let Some(pairing) = sess.phone_drop_pairing.as_ref() else {
        return Err(AppError::new("NOT_PAIRED", "Phone drop is not paired."));
    };
    if text.is_empty() || text.len() > PHONE_DROP_MAX_TEXT_BYTES {
        return Err(AppError::new(
            "INVALID_INPUT",
            "Text must be between 1 and 65536 UTF-8 bytes.",
        ));
    }

    let item_id = Uuid::new_v4();
    let payload = PhoneDropPayload::Text(text.clone());
    let (nonce, ciphertext) = encrypt_phone_drop(
        &pairing.key,
        pairing.channel_id,
        item_id,
        PhoneDropSender::Desktop,
        &payload,
    )
    .map_err(|e| AppError::new("CRYPTO_ERROR", &e))?;

    let row = state
        .supabase
        .send_phone_drop_from_desktop(
            &sess.supabase_access_token,
            sess.user_id,
            pairing.channel_id,
            item_id,
            &nonce,
            &ciphertext,
        )
        .await
        .map_err(AppError::from)?;

    Ok(PhoneDropItemDto {
        id: row.id.to_string(),
        sender: row.sender,
        created_at: row.created_at.to_rfc3339(),
        expires_at: row.expires_at.to_rfc3339(),
        status: "ok",
        kind: Some("text"),
        text: Some(text),
        file_name: None,
        mime_type: None,
        byte_size: None,
        media_url: None,
        width: None,
        height: None,
    })
}

pub async fn phone_drop_send_image_core(
    state: &AppState,
    file_name: String,
    mime_type: String,
    bytes_base64: String,
) -> Result<PhoneDropItemDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let Some(pairing) = sess.phone_drop_pairing.as_ref() else {
        return Err(AppError::new("NOT_PAIRED", "Phone drop is not paired."));
    };

    let raw_bytes = B64
        .decode(bytes_base64.trim())
        .map_err(|_| AppError::new("INVALID_INPUT", "Invalid base64 image payload."))?;
    let safe_name = sanitize_download_filename(&file_name);
    let byte_size = raw_bytes.len();
    let dims = extract_image_dimensions(&raw_bytes);

    let item_id = Uuid::new_v4();
    let payload = PhoneDropPayload::Image {
        file_name: safe_name.clone(),
        mime_type: mime_type.clone(),
        bytes: Zeroizing::new(raw_bytes.clone()),
    };
    let (nonce, ciphertext) = encrypt_phone_drop(
        &pairing.key,
        pairing.channel_id,
        item_id,
        PhoneDropSender::Desktop,
        &payload,
    )
    .map_err(|e| AppError::new("INVALID_MEDIA", &e))?;

    let row = state
        .supabase
        .send_phone_drop_from_desktop(
            &sess.supabase_access_token,
            sess.user_id,
            pairing.channel_id,
            item_id,
            &nonce,
            &ciphertext,
        )
        .await
        .map_err(AppError::from)?;

    if is_active_pairing_unlocked(state, pairing.channel_id) {
        state.media_cache.insert_with_expiry(
            pairing.channel_id,
            row.id,
            mime_type.clone(),
            Zeroizing::new(raw_bytes),
            Some(row.expires_at),
        );
    }

    Ok(PhoneDropItemDto {
        id: row.id.to_string(),
        sender: row.sender,
        created_at: row.created_at.to_rfc3339(),
        expires_at: row.expires_at.to_rfc3339(),
        status: "ok",
        kind: Some("image"),
        text: None,
        file_name: Some(safe_name),
        mime_type: Some(mime_type),
        byte_size: Some(byte_size),
        media_url: Some(phone_drop_media_url(pairing.channel_id, row.id)),
        width: dims.map(|(w, _)| w),
        height: dims.map(|(_, h)| h),
    })
}

pub async fn phone_drop_delete_item_core(state: &AppState, item_id: String) -> Result<(), AppError> {
    let sess = state.ensure_active_session().await?;
    let id = Uuid::parse_str(item_id.trim())
        .map_err(|_| AppError::new("INVALID_ID", "Invalid phone drop item ID."))?;
    state
        .supabase
        .delete_phone_drop_item(&sess.supabase_access_token, id)
        .await
        .map_err(AppError::from)?;
    state.media_cache.remove_by_message_id(id);
    Ok(())
}

pub async fn load_verified_phone_drop_image_bytes(
    state: &AppState,
    channel_id: Uuid,
    item_id: Uuid,
) -> Result<(MediaCacheEntry, String), AppError> {
    let sess = state.ensure_active_session().await?;
    let Some(pairing) = sess.phone_drop_pairing.as_ref() else {
        return Err(AppError::new("NOT_PAIRED", "Phone drop is not paired."));
    };
    if pairing.channel_id != channel_id {
        return Err(AppError::new(
            "NOT_FOUND",
            "Phone drop channel does not match active pairing.",
        ));
    }

    if let Some(entry) = state.media_cache.get(channel_id, item_id) {
        if entry.expires_at.is_some_and(|exp| exp <= Utc::now()) {
            state.media_cache.remove(channel_id, item_id);
            return Err(AppError::new("NOT_FOUND", "Phone drop item expired."));
        }
        let ext = match entry.mime_type.as_str() {
            "image/png" => "png",
            "image/jpeg" => "jpg",
            "image/webp" => "webp",
            "image/gif" => "gif",
            _ => "bin",
        };
        return Ok((entry, format!("phone-drop.{ext}")));
    }

    let Some(row) = state
        .supabase
        .get_phone_drop_item_by_id(&sess.supabase_access_token, sess.user_id, item_id)
        .await
        .map_err(AppError::from)?
    else {
        return Err(AppError::new("NOT_FOUND", "Phone drop item not found."));
    };

    if row.channel_id != channel_id || row.expires_at <= Utc::now() {
        return Err(AppError::new("NOT_FOUND", "Phone drop item unavailable."));
    }

    let payload = decrypt_phone_drop(
        &pairing.key,
        channel_id,
        row.id,
        row.sender,
        &row.nonce,
        &row.ciphertext,
    )
    .map_err(|_| AppError::new("DECRYPTION_FAILED", "Failed to verify phone drop item."))?;

    let PhoneDropPayload::Image {
        file_name,
        mime_type,
        bytes,
    } = payload
    else {
        return Err(AppError::new(
            "INVALID_MEDIA",
            "Phone drop item is not an image.",
        ));
    };

    if !is_active_pairing_unlocked(state, channel_id) {
        return Err(AppError::new(
            "SESSION_LOCKED",
            "Session locked during phone drop media fetch.",
        ));
    }
    state.media_cache.insert_with_expiry(
        channel_id,
        row.id,
        mime_type,
        bytes,
        Some(row.expires_at),
    );

    let entry = state
        .media_cache
        .get(channel_id, row.id)
        .ok_or_else(|| AppError::new("CACHE_ERROR", "Failed to cache decrypted image."))?;
    Ok((entry, file_name))
}

pub async fn phone_drop_copy_image_core(state: &AppState, item_id: String) -> Result<(), AppError> {
    let sess = state.ensure_active_session().await?;
    let Some(pairing) = sess.phone_drop_pairing.as_ref() else {
        return Err(AppError::new("NOT_PAIRED", "Phone drop is not paired."));
    };
    let iid = Uuid::parse_str(item_id.trim())
        .map_err(|_| AppError::new("INVALID_ID", "Invalid phone drop item ID."))?;
    let (entry, _) = load_verified_phone_drop_image_bytes(state, pairing.channel_id, iid).await?;
    copy_image_bytes(&entry.mime_type, entry.bytes.as_slice())
}

#[tauri::command]
pub async fn phone_drop_status(state: State<'_, AppState>) -> Result<PhoneDropStatusDto, AppError> {
    phone_drop_status_core(&state)
}

#[tauri::command]
pub async fn phone_drop_pair_create(
    state: State<'_, AppState>,
    drop_base_url: String,
) -> Result<PhoneDropPairCreatedDto, AppError> {
    phone_drop_pair_create_core(&state, drop_base_url).await
}

#[tauri::command]
pub async fn phone_drop_unpair(state: State<'_, AppState>) -> Result<(), AppError> {
    phone_drop_unpair_core(&state).await
}

#[tauri::command]
pub async fn phone_drop_list_items(
    state: State<'_, AppState>,
) -> Result<Vec<PhoneDropItemDto>, AppError> {
    phone_drop_list_items_core(&state).await
}

#[tauri::command]
pub async fn phone_drop_send_text(
    state: State<'_, AppState>,
    text: String,
) -> Result<PhoneDropItemDto, AppError> {
    phone_drop_send_text_core(&state, text).await
}

#[tauri::command]
pub async fn phone_drop_send_image(
    state: State<'_, AppState>,
    file_name: String,
    mime_type: String,
    bytes_base64: String,
) -> Result<PhoneDropItemDto, AppError> {
    phone_drop_send_image_core(&state, file_name, mime_type, bytes_base64).await
}

#[tauri::command]
pub async fn phone_drop_delete_item(
    state: State<'_, AppState>,
    item_id: String,
) -> Result<(), AppError> {
    phone_drop_delete_item_core(&state, item_id).await
}

#[tauri::command]
pub async fn phone_drop_copy_image(
    state: State<'_, AppState>,
    item_id: String,
) -> Result<(), AppError> {
    phone_drop_copy_image_core(&state, item_id).await
}

#[tauri::command]
pub async fn phone_drop_save_image<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    item_id: String,
) -> Result<bool, AppError> {
    let sess = state.ensure_active_session().await?;
    let Some(pairing) = sess.phone_drop_pairing.as_ref() else {
        return Err(AppError::new("NOT_PAIRED", "Phone drop is not paired."));
    };
    let iid = Uuid::parse_str(item_id.trim())
        .map_err(|_| AppError::new("INVALID_ID", "Invalid phone drop item ID."))?;
    let (entry, raw_name) =
        load_verified_phone_drop_image_bytes(&state, pairing.channel_id, iid).await?;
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
    fs::write(&dest, entry.bytes.as_slice())
        .map_err(|_| AppError::new("IO_ERROR", "Failed writing image to destination."))?;
    Ok(true)
}
