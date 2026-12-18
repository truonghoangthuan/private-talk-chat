use std::time::Instant;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64URL, Engine};
use chrono::Utc;
use rand_core::{OsRng, RngCore};
use serde::Serialize;
use tauri::State;
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::commands::{AppError, AppState};
use crate::crypto::phone_drop::{decrypt_phone_drop, hash_write_token, PhoneDropPayload, PhoneDropSender};
use crate::platform::clipboard::copy_image_bytes;
use crate::platform::dpapi::PersistedPhoneDropPairing;
use crate::state::media_cache::StagedPasteEntry;
use crate::supabase::PhoneDropItemRow;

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
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PhoneDropReceivedDto {
    Text {
        id: String,
        text: String,
        created_at: String,
    },
    Image {
        id: String,
        paste_id: String,
        file_name: String,
        mime_type: String,
        byte_size: usize,
        created_at: String,
    },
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

pub async fn phone_drop_pair_create_core(
    state: &AppState,
    drop_base_url: String,
) -> Result<PhoneDropPairCreatedDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let base_url = validate_drop_base_url(&drop_base_url)?;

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

pub async fn process_phone_drop_item_core(
    state: &AppState,
    item: &PhoneDropItemRow,
) -> Result<PhoneDropReceivedDto, AppError> {
    let sess = state.ensure_active_session().await?;
    if item.user_id != sess.user_id || item.expires_at <= Utc::now() {
        return Err(AppError::new("NOT_FOUND", "Phone drop item unavailable."));
    }
    let Some(pairing) = sess.phone_drop_pairing.as_ref() else {
        return Err(AppError::new("NOT_PAIRED", "Phone drop is not paired."));
    };
    if item.channel_id != pairing.channel_id {
        return Err(AppError::new(
            "CHANNEL_MISMATCH",
            "Phone drop item belongs to a revoked channel.",
        ));
    }

    let payload = decrypt_phone_drop(
        &pairing.key,
        pairing.channel_id,
        item.id,
        PhoneDropSender::Phone,
        &item.nonce,
        &item.ciphertext,
    )
    .map_err(|_| AppError::new("DECRYPTION_FAILED", "Failed to decrypt phone drop item."))?;

    state
        .supabase
        .delete_phone_drop_item(&sess.supabase_access_token, item.id)
        .await
        .map_err(AppError::from)?;

    let dto = match payload {
        PhoneDropPayload::Text(text) => PhoneDropReceivedDto::Text {
            id: item.id.to_string(),
            text,
            created_at: item.created_at.to_rfc3339(),
        },
        PhoneDropPayload::Image {
            file_name,
            mime_type,
            bytes,
        } => {
            let byte_size = bytes.len();
            let paste_id = state.staged_paste_cache.insert(StagedPasteEntry {
                file_name: file_name.clone(),
                mime_type: mime_type.clone(),
                bytes,
                width: None,
                height: None,
                created_at: Instant::now(),
            })?;
            PhoneDropReceivedDto::Image {
                id: item.id.to_string(),
                paste_id: paste_id.to_string(),
                file_name,
                mime_type,
                byte_size,
                created_at: item.created_at.to_rfc3339(),
            }
        }
    };

    Ok(dto)
}

pub async fn phone_drop_poll_core(state: &AppState) -> Result<Vec<PhoneDropReceivedDto>, AppError> {
    let _poll_guard = state.phone_drop_poll_lock.lock().await;
    let sess = state.ensure_active_session().await?;
    if sess.phone_drop_pairing.is_none() {
        return Ok(Vec::new());
    }
    let items = state
        .supabase
        .list_phone_drop_items(&sess.supabase_access_token, sess.user_id)
        .await
        .map_err(AppError::from)?;

    let mut received = Vec::with_capacity(items.len());
    for item in &items {
        if let Ok(dto) = process_phone_drop_item_core(state, item).await {
            received.push(dto);
        }
    }
    Ok(received)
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
pub async fn phone_drop_poll(
    state: State<'_, AppState>,
) -> Result<Vec<PhoneDropReceivedDto>, AppError> {
    phone_drop_poll_core(&state).await
}

#[tauri::command]
pub async fn phone_drop_copy_staged_image(
    state: State<'_, AppState>,
    paste_id: String,
) -> Result<(), AppError> {
    let sess = state.active_session()?;
    if sess.is_locked {
        return Err(AppError::new("SESSION_LOCKED", "Session is locked."));
    }
    let pid = Uuid::parse_str(paste_id.trim())
        .map_err(|_| AppError::new("INVALID_ID", "Invalid staged paste id."))?;
    let (mime_type, bytes) = state
        .staged_paste_cache
        .get_bytes(pid)
        .ok_or_else(|| AppError::new("NOT_FOUND", "Staged image no longer available."))?;
    copy_image_bytes(&mime_type, bytes.as_slice())
}
