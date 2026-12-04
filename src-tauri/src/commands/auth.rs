use std::collections::HashMap;
use std::fs;
use std::path::Path;

use chrono::Utc;
use serde::Deserialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::crypto::kdf::{
    derive_key_wrapping_key, derive_recovery_auth_token, derive_recovery_wrapping_key,
    derive_supabase_auth_password, generate_recovery_key, parse_recovery_key,
};
use crate::crypto::keys::{
    compute_identity_fingerprint, generate_kdf_salt, unwrap_private_key_bundle,
    unwrap_recovery_private_key_bundle, wrap_private_key_bundle, wrap_recovery_private_key_bundle,
    IdentityKeyPair,
};
use crate::platform::dpapi::{
    delete_session_at_path, load_session_from_path, save_session_to_path, ConversationAlertMode,
    DpapiProtectedSession,
};
use crate::platform::taskbar::update_taskbar_unread_badge;
use crate::supabase::auth::jwt_is_expiring;
use crate::supabase::{ProfileKeyBackupRow, ProfileRow, SupabaseError};

use super::{
    connect_realtime_for_session, profile_to_dto, refresh_taskbar_badge, resolve_avatar_url,
    validate_display_name, validate_username, AppError, AppState, GeneratedRecoveryKeyDto,
    RecoveryKeyStatusDto, SessionRestoreDto, SessionRestoreStatus, UserProfileDto,
};

const MAX_AVATAR_BYTES: usize = 5 * 1024 * 1024; // 5 MB (5,242,880 bytes)

#[derive(Deserialize)]
pub struct RegisterArgs {
    pub username: String,
    pub password: String,
    pub display_name: String,
}

#[derive(Deserialize)]
pub struct LoginArgs {
    pub username: String,
    pub password: String,
}

#[derive(Deserialize)]
pub struct ProfileUpdateArgs {
    pub display_name: Option<String>,
    pub avatar_file_path: Option<String>,
}

fn validate_password(password: &str) -> Result<(), AppError> {
    if password.len() < 8 {
        return Err(AppError::new(
            "WEAK_PASSWORD",
            "Password must be at least 8 characters long.",
        ));
    }
    Ok(())
}

fn detect_avatar_mime_and_ext(path: &Path, bytes: &[u8]) -> Result<(&'static str, &'static str), AppError> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Ok(("image/png", "png"));
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Ok(("image/jpeg", "jpg"));
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Ok(("image/webp", "webp"));
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "png" => Ok(("image/png", "png")),
        "jpg" | "jpeg" => Ok(("image/jpeg", "jpg")),
        "webp" => Ok(("image/webp", "webp")),
        _ => Err(AppError::new(
            "UNSUPPORTED_MEDIA",
            "Avatar must be PNG, JPEG, or WEBP.",
        )),
    }
}

fn hydrate_org_for_user(
    state: &AppState,
    user_id: Uuid,
) -> (
    Vec<Uuid>,
    HashMap<Uuid, crate::platform::dpapi::TimedMuteEntry>,
) {
    let prefs = state.preferences.lock().expect("preferences mutex");
    let archived = prefs
        .archived_conversations_by_user
        .get(&user_id)
        .cloned()
        .unwrap_or_default();
    let timed = prefs
        .timed_mutes_by_user
        .get(&user_id)
        .cloned()
        .unwrap_or_default();
    (archived, timed)
}

fn hydrate_alert_modes_for_user(
    state: &AppState,
    user_id: Uuid,
) -> (
    Vec<Uuid>,
    HashMap<Uuid, crate::platform::dpapi::ConversationAlertMode>,
) {
    let modes = state
        .preferences
        .lock()
        .expect("preferences mutex")
        .conversation_alert_modes_by_user
        .get(&user_id)
        .cloned()
        .unwrap_or_default();
    let muted = modes
        .iter()
        .filter_map(|(cid, mode)| {
            (*mode == crate::platform::dpapi::ConversationAlertMode::Muted).then_some(*cid)
        })
        .collect();
    (muted, modes)
}

pub async fn auth_register_core(
    state: &AppState,
    args: RegisterArgs,
) -> Result<UserProfileDto, AppError> {
    let username = validate_username(&args.username)?;
    validate_password(&args.password)?;
    let display_name = validate_display_name(&args.display_name)?;

    let uname_kdf = username.clone();
    let pw_kdf = args.password.clone();
    let auth_pw = tokio::task::spawn_blocking(move || {
        derive_supabase_auth_password(&uname_kdf, &pw_kdf)
            .map(Zeroizing::new)
            .map_err(|_| AppError::new("CRYPTO_ERROR", "Credential derivation failed"))
    })
    .await
    .map_err(|_| AppError::new("CRYPTO_ERROR", "KDF task failed"))??;

    let tokens = state.supabase.auth_signup(&username, &auth_pw).await?;
    let pw_wrap = args.password.clone();
    let (kdf_salt, keys, wrapped_priv_keys) = tokio::task::spawn_blocking(move || {
        let kdf_salt = generate_kdf_salt();
        let wrapping_key = derive_key_wrapping_key(&pw_wrap, &kdf_salt)
            .map_err(|_| AppError::new("CRYPTO_ERROR", "Key wrapping derivation failed"))?;
        let keys = IdentityKeyPair::generate();
        let wrapped_priv_keys = wrap_private_key_bundle(&keys, &wrapping_key)
            .map_err(|_| AppError::new("CRYPTO_ERROR", "Private key wrapping failed"))?;
        Ok::<_, AppError>((kdf_salt, keys, wrapped_priv_keys))
    })
    .await
    .map_err(|_| AppError::new("CRYPTO_ERROR", "KDF task failed"))??;

    let now = Utc::now();
    let profile = ProfileRow {
        id: tokens.user_id,
        username: username.clone(),
        display_name: display_name.clone(),
        avatar_path: None,
        public_enc_key: keys.x25519_public.to_vec(),
        public_sign_key: keys.ed25519_public.to_vec(),
        share_last_active: true,
        last_active_at: Some(now),
        created_at: now,
        updated_at: now,
    };
    let backup = ProfileKeyBackupRow {
        id: tokens.user_id,
        wrapped_priv_keys: wrapped_priv_keys.clone(),
        kdf_salt: kdf_salt.to_vec(),
        updated_at: now,
        recovery_wrapped_priv_keys: None,
        recovery_kdf_salt: None,
        recovery_auth_hash: None,
        recovery_updated_at: None,
        recovery_failed_attempts: 0,
        recovery_locked_until: None,
    };

    state
        .supabase
        .insert_profile(&tokens.access_token, &profile)
        .await?;
    state
        .supabase
        .insert_profile_key_backup(&tokens.access_token, &backup)
        .await?;

    state.clear_ephemeral_caches();
    let (muted_conversation_ids, conversation_alert_modes) =
        hydrate_alert_modes_for_user(state, tokens.user_id);
    let (archived_conversation_ids, timed_mutes) =
        hydrate_org_for_user(state, tokens.user_id);

    let dpapi_session = DpapiProtectedSession {
        user_id: tokens.user_id,
        username: profile.username.clone(),
        display_name: profile.display_name.clone(),
        avatar_path: None,
        supabase_access_token: tokens.access_token.clone(),
        supabase_refresh_token: tokens.refresh_token,
        x25519_private_key: keys.x25519_private,
        ed25519_private_key: keys.ed25519_private,
        cached_epoch_keys: HashMap::new(),
        is_locked: false,
        wrapped_priv_keys: Some(wrapped_priv_keys),
        kdf_salt: Some(kdf_salt.to_vec()),
        muted_conversation_ids,
        conversation_alert_modes,
        outbox: Vec::new(),
        my_availability: crate::platform::dpapi::AvailabilityStatus::Available,
        my_status_note: None,
        my_status_expires_at: None,
        saved_bookmarks: Vec::new(),
        archived_conversation_ids,
        timed_mutes,
        local_read_watermarks: HashMap::new(),
        contact_nicknames: crate::platform::dpapi::load_contact_nicknames(
            &state.session_path,
            profile.id,
        )
        .map_err(|_| AppError::new("DPAPI_ERROR", "Failed to load local contact nicknames."))?,
        quick_send_emojis: HashMap::new(),
        quick_reaction_emojis: Vec::new(),
    };
    let emoji_prefs = crate::platform::dpapi::load_emoji_prefs(&state.session_path, profile.id)
        .map_err(|_| AppError::new("DPAPI_ERROR", "Failed to load local emoji preferences."))?;
    let mut dpapi_session = dpapi_session;
    if let Some(ep) = emoji_prefs {
        dpapi_session.quick_send_emojis = ep.quick_send_emojis.clone();
        dpapi_session.quick_reaction_emojis = ep.quick_reaction_emojis.clone();
    }

    let session_path = state.session_path.clone();
    let file_lock = std::sync::Arc::clone(&state.session_file_lock);
    let session_arc = std::sync::Arc::clone(&state.session);
    tokio::task::spawn_blocking(move || {
        let _file_guard = file_lock.lock().expect("session file lock");
        save_session_to_path(&session_path, &dpapi_session)
            .map_err(|_| AppError::new("DPAPI_ERROR", "Failed to persist Windows DPAPI session"))?;
        *session_arc.lock().expect("session mutex") = Some(dpapi_session);
        Ok::<_, AppError>(())
    })
    .await
    .map_err(|_| AppError::new("DPAPI_ERROR", "DPAPI save task failed"))??;
    tracing::info!(user_id = %profile.id, "Registered new account and sealed DPAPI session");

    let share_last = state
        .preferences
        .lock()
        .expect("preferences mutex")
        .share_last_active;
    let _ = state
        .supabase
        .rpc_set_last_active_sharing(&tokens.access_token, profile.id, share_last)
        .await;
    state
        .realtime
        .set_share_last_active(profile.id, share_last);
    let _ = super::realtime::reconcile_expired_messages_core(state, None).await;

    Ok(profile_to_dto(&profile))
}

async fn clear_session_fail_closed(state: &AppState) {
    state.realtime.disconnect();
    state.clear_ephemeral_caches();
    let file_lock = std::sync::Arc::clone(&state.session_file_lock);
    let session_arc = std::sync::Arc::clone(&state.session);
    let session_path = state.session_path.clone();
    let _ = tokio::task::spawn_blocking(move || {
        let _file_guard = file_lock.lock().expect("session file lock");
        *session_arc.lock().expect("session mutex") = None;
        let _ = delete_session_at_path(&session_path);
    })
    .await;
}

#[allow(clippy::too_many_arguments)]
async fn build_unlocked_session_and_persist(
    state: &AppState,
    profile: ProfileRow,
    access_token: String,
    refresh_token: String,
    keys: IdentityKeyPair,
    wrapped_priv_keys: Vec<u8>,
    kdf_salt: Vec<u8>,
    preserved_outbox: Vec<crate::platform::dpapi::OutboxEntry>,
) -> Result<SessionRestoreDto, AppError> {
    state.clear_ephemeral_caches();
    let (muted_conversation_ids, conversation_alert_modes) =
        hydrate_alert_modes_for_user(state, profile.id);
    let (archived_conversation_ids, timed_mutes) = hydrate_org_for_user(state, profile.id);

    let session_path_local = state.session_path.clone();
    let uid = profile.id;
    let (nicknames, emoji_prefs) = tokio::task::spawn_blocking(move || {
        let nicks = crate::platform::dpapi::load_contact_nicknames(&session_path_local, uid)
            .map_err(|_| AppError::new("DPAPI_ERROR", "Failed to load local contact nicknames."))?;
        let ep = crate::platform::dpapi::load_emoji_prefs(&session_path_local, uid)
            .map_err(|_| AppError::new("DPAPI_ERROR", "Failed to load local emoji preferences."))?;
        Ok::<_, AppError>((nicks, ep))
    })
    .await
    .map_err(|_| AppError::new("DPAPI_ERROR", "Local DPAPI prefs load failed"))??;

    let mut dpapi_session = DpapiProtectedSession {
        user_id: profile.id,
        username: profile.username.clone(),
        display_name: profile.display_name.clone(),
        avatar_path: profile.avatar_path.clone(),
        supabase_access_token: access_token,
        supabase_refresh_token: refresh_token,
        x25519_private_key: keys.x25519_private,
        ed25519_private_key: keys.ed25519_private,
        cached_epoch_keys: HashMap::new(),
        is_locked: false,
        wrapped_priv_keys: Some(wrapped_priv_keys),
        kdf_salt: Some(kdf_salt),
        muted_conversation_ids,
        conversation_alert_modes,
        outbox: preserved_outbox,
        my_availability: crate::platform::dpapi::AvailabilityStatus::Available,
        my_status_note: None,
        my_status_expires_at: None,
        saved_bookmarks: Vec::new(),
        archived_conversation_ids,
        timed_mutes,
        local_read_watermarks: HashMap::new(),
        contact_nicknames: nicknames,
        quick_send_emojis: HashMap::new(),
        quick_reaction_emojis: Vec::new(),
    };
    if let Some(ep) = emoji_prefs {
        dpapi_session.quick_send_emojis = ep.quick_send_emojis.clone();
        dpapi_session.quick_reaction_emojis = ep.quick_reaction_emojis.clone();
    }

    let dto = unlocked_restore_dto(&dpapi_session, profile_to_dto(&profile));
    let session_path = state.session_path.clone();
    let file_lock = std::sync::Arc::clone(&state.session_file_lock);
    let session_arc = std::sync::Arc::clone(&state.session);
    tokio::task::spawn_blocking(move || {
        let _file_guard = file_lock.lock().expect("session file lock");
        save_session_to_path(&session_path, &dpapi_session)
            .map_err(|_| AppError::new("DPAPI_ERROR", "Failed to persist Windows DPAPI session"))?;
        *session_arc.lock().expect("session mutex") = Some(dpapi_session);
        Ok::<_, AppError>(())
    })
    .await
    .map_err(|_| AppError::new("DPAPI_ERROR", "DPAPI save task failed"))??;
    tracing::info!(user_id = %profile.id, "Authenticated and sealed DPAPI session");

    let share_last = state
        .preferences
        .lock()
        .expect("preferences mutex")
        .share_last_active;
    state
        .realtime
        .set_share_last_active(profile.id, share_last);

    Ok(dto)
}

pub async fn auth_login_hydrated_core(
    state: &AppState,
    args: LoginArgs,
) -> Result<SessionRestoreDto, AppError> {
    let username = validate_username(&args.username)?;
    if args.password.is_empty() {
        return Err(AppError::new("INVALID_CREDENTIALS", "Password is required."));
    }

    let uname_kdf = username.clone();
    let pw_kdf = args.password.clone();
    let auth_pw = tokio::task::spawn_blocking(move || {
        derive_supabase_auth_password(&uname_kdf, &pw_kdf)
            .map(Zeroizing::new)
            .map_err(|_| AppError::new("CRYPTO_ERROR", "Credential derivation failed"))
    })
    .await
    .map_err(|_| AppError::new("CRYPTO_ERROR", "KDF task failed"))??;

    let tokens = state.supabase.auth_signin(&username, &auth_pw).await?;
    let (profile, backup) = tokio::try_join!(
        state
            .supabase
            .get_profile(&tokens.access_token, tokens.user_id),
        state
            .supabase
            .get_profile_key_backup(&tokens.access_token, tokens.user_id),
    )?;

    let pw_unwrap = args.password.clone();
    let wrapped_bytes = backup.wrapped_priv_keys.clone();
    let salt_bytes = backup.kdf_salt.clone();
    let keys = tokio::task::spawn_blocking(move || {
        let wrapping_key = derive_key_wrapping_key(&pw_unwrap, &salt_bytes)
            .map_err(|_| AppError::new("CRYPTO_ERROR", "Key wrapping derivation failed"))?;
        unwrap_private_key_bundle(&wrapped_bytes, &wrapping_key)
            .map_err(|_| AppError::new("VERIFICATION_FAILED", "Private key verification failed"))
    })
    .await
    .map_err(|_| AppError::new("CRYPTO_ERROR", "KDF task failed"))??;

    build_unlocked_session_and_persist(
        state,
        profile,
        tokens.access_token,
        tokens.refresh_token,
        keys,
        backup.wrapped_priv_keys,
        backup.kdf_salt,
        Vec::new(),
    )
    .await
}

pub async fn auth_login_core(
    state: &AppState,
    args: LoginArgs,
) -> Result<UserProfileDto, AppError> {
    let dto = auth_login_hydrated_core(state, args).await?;
    if let Ok(sess) = state.active_session() {
        let share_last = state
            .preferences
            .lock()
            .expect("preferences mutex")
            .share_last_active;
        let _ = state
            .supabase
            .rpc_set_last_active_sharing(&sess.supabase_access_token, sess.user_id, share_last)
            .await;
        let _ = super::realtime::reconcile_expired_messages_core(state, None).await;
    }
    dto.profile
        .ok_or_else(|| AppError::new("INTERNAL_ERROR", "Missing profile after login"))
}

async fn try_refresh_restored_session(
    state: &AppState,
    restored: &mut DpapiProtectedSession,
) -> Result<(), SupabaseError> {
    let _guard = state.refresh_lock.lock().await;
    let tokens = state
        .supabase
        .auth_refresh(&restored.supabase_refresh_token)
        .await?;
    restored.supabase_access_token = tokens.access_token;
    restored.supabase_refresh_token = tokens.refresh_token;
    let snapshot = restored.clone();
    let session_path = state.session_path.clone();
    let file_lock = std::sync::Arc::clone(&state.session_file_lock);
    let _ = tokio::task::spawn_blocking(move || {
        let _file_guard = file_lock.lock().expect("session file lock");
        let _ = save_session_to_path(&session_path, &snapshot);
    })
    .await;
    Ok(())
}

fn alert_modes_dto(restored: &DpapiProtectedSession) -> HashMap<String, ConversationAlertMode> {
    restored
        .conversation_alert_modes
        .iter()
        .map(|(cid, mode)| (cid.to_string(), *mode))
        .collect()
}

fn unauthenticated_restore_dto() -> SessionRestoreDto {
    SessionRestoreDto {
        status: SessionRestoreStatus::Unauthenticated,
        profile: None,
        locked_username: None,
        locked_display_name: None,
        muted_conversation_ids: Vec::new(),
        conversation_alert_modes: HashMap::new(),
        my_availability: crate::platform::dpapi::AvailabilityStatus::Offline,
        my_status_note: None,
        my_status_expires_at: None,
        archived_conversation_ids: Vec::new(),
        timed_mutes: HashMap::new(),
        bookmarked_message_ids: Vec::new(),
        contact_nicknames: HashMap::new(),
        quick_send_emojis: HashMap::new(),
        quick_reaction_emojis: Vec::new(),
    }
}

fn locked_restore_dto(username: String, display_name: String) -> SessionRestoreDto {
    SessionRestoreDto {
        status: SessionRestoreStatus::Locked,
        profile: None,
        locked_username: Some(username),
        locked_display_name: Some(display_name),
        muted_conversation_ids: Vec::new(),
        conversation_alert_modes: HashMap::new(),
        my_availability: crate::platform::dpapi::AvailabilityStatus::Away,
        my_status_note: None,
        my_status_expires_at: None,
        archived_conversation_ids: Vec::new(),
        timed_mutes: HashMap::new(),
        bookmarked_message_ids: Vec::new(),
        contact_nicknames: HashMap::new(),
        quick_send_emojis: HashMap::new(),
        quick_reaction_emojis: Vec::new(),
    }
}

fn unlocked_restore_dto(
    restored: &DpapiProtectedSession,
    profile: UserProfileDto,
) -> SessionRestoreDto {
    SessionRestoreDto {
        status: SessionRestoreStatus::Unlocked,
        profile: Some(profile),
        locked_username: None,
        locked_display_name: None,
        muted_conversation_ids: restored
            .muted_conversation_ids
            .iter()
            .map(ToString::to_string)
            .collect(),
        conversation_alert_modes: alert_modes_dto(restored),
        my_availability: restored.my_availability,
        my_status_note: restored.my_status_note.clone(),
        my_status_expires_at: restored.my_status_expires_at,
        archived_conversation_ids: restored
            .archived_conversation_ids
            .iter()
            .map(ToString::to_string)
            .collect(),
        timed_mutes: restored
            .timed_mutes
            .iter()
            .map(|(cid, entry)| {
                (
                    cid.to_string(),
                    crate::commands::dto::TimedMuteDto {
                        muted_until: entry.muted_until,
                        previous_mode: entry.previous_mode,
                    },
                )
            })
            .collect(),
        bookmarked_message_ids: restored
            .saved_bookmarks
            .iter()
            .map(|b| b.message_id.to_string())
            .collect(),
        contact_nicknames: restored
            .contact_nicknames
            .iter()
            .map(|(k, v)| (k.to_string(), v.clone()))
            .collect(),
        quick_send_emojis: restored
            .quick_send_emojis
            .iter()
            .map(|(k, v)| (k.to_string(), v.clone()))
            .collect(),
        quick_reaction_emojis: restored.quick_reaction_emojis.clone(),
    }
}

fn cached_profile_dto(restored: &DpapiProtectedSession) -> UserProfileDto {
    let keys = IdentityKeyPair::from_private_bytes(
        restored.x25519_private_key,
        restored.ed25519_private_key,
    );
    UserProfileDto {
        id: restored.user_id.to_string(),
        username: restored.username.clone(),
        display_name: restored.display_name.clone(),
        avatar_url: resolve_avatar_url(&restored.avatar_path),
        identity_fingerprint: compute_identity_fingerprint(
            &keys.x25519_public,
            &keys.ed25519_public,
        ),
    }
}

pub async fn auth_restore_session_state_core(
    state: &AppState,
) -> Result<SessionRestoreDto, AppError> {
    auth_restore_session_core_inner(state, true).await
}

async fn auth_restore_session_core_inner(
    state: &AppState,
    await_expiring_refresh: bool,
) -> Result<SessionRestoreDto, AppError> {
    let session_path = state.session_path.clone();
    let file_lock = std::sync::Arc::clone(&state.session_file_lock);
    let loaded = tokio::task::spawn_blocking(move || {
        let _file_guard = file_lock.lock().expect("session file lock");
        let mut restored = match load_session_from_path(&session_path) {
            Ok(Some(s)) => s,
            Ok(None) => return Ok::<_, AppError>(None),
            Err(_) => {
                let _ = delete_session_at_path(&session_path);
                return Ok(None);
            }
        };
        if !restored.is_locked {
            restored.contact_nicknames =
                crate::platform::dpapi::load_contact_nicknames(&session_path, restored.user_id)
                    .map_err(|_| {
                        AppError::new("DPAPI_ERROR", "Failed to load local contact nicknames.")
                    })?;
            if let Some(ep) =
                crate::platform::dpapi::load_emoji_prefs(&session_path, restored.user_id).map_err(
                    |_| AppError::new("DPAPI_ERROR", "Failed to load local emoji preferences."),
                )?
            {
                restored.quick_send_emojis = ep.quick_send_emojis.clone();
                restored.quick_reaction_emojis = ep.quick_reaction_emojis.clone();
            }
        }
        Ok(Some(restored))
    })
    .await
    .map_err(|_| AppError::new("DPAPI_ERROR", "DPAPI load task failed"))??;

    let mut restored = match loaded {
        Some(s) => s,
        None => return Ok(unauthenticated_restore_dto()),
    };

    for entry in &mut restored.outbox {
        if entry.status == crate::platform::dpapi::OutboxStatus::Sending {
            entry.status = crate::platform::dpapi::OutboxStatus::Queued;
        }
    }

    if restored.is_locked {
        for val in restored.contact_nicknames.values_mut() {
            use zeroize::Zeroize;
            val.zeroize();
        }
        restored.contact_nicknames.clear();
        for val in restored.quick_send_emojis.values_mut() {
            use zeroize::Zeroize;
            val.zeroize();
        }
        restored.quick_send_emojis.clear();
        for item in &mut restored.quick_reaction_emojis {
            use zeroize::Zeroize;
            item.zeroize();
        }
        restored.quick_reaction_emojis.clear();
        let dto = locked_restore_dto(restored.username.clone(), restored.display_name.clone());
        *state.session.lock().expect("session mutex") = Some(restored);
        return Ok(dto);
    }

    if await_expiring_refresh && jwt_is_expiring(&restored.supabase_access_token, 60) {
        if let Err(SupabaseError::AuthRejected(_)) =
            try_refresh_restored_session(state, &mut restored).await
        {
            clear_session_fail_closed(state).await;
            return Ok(unauthenticated_restore_dto());
        }
    }

    let uid = restored.user_id;
    let share_last = state
        .preferences
        .lock()
        .expect("preferences mutex")
        .share_last_active;
    state.realtime.set_share_last_active(uid, share_last);
    *state.session.lock().expect("session mutex") = Some(restored);

    let now = chrono::Utc::now();
    let _ = super::reconcile_expired_timed_mutes(state, uid, now).await;
    let _ = super::realtime::reconcile_expired_status(state, uid, now).await;

    let final_sess = state
        .active_session()
        .map_err(|_| AppError::new("NOT_AUTHENTICATED", "No active session"))?;
    let dto = cached_profile_dto(&final_sess);
    Ok(unlocked_restore_dto(&final_sess, dto))
}

pub async fn auth_logout_core(state: &AppState) -> Result<(), AppError> {
    if let Ok(sess) = state.active_session() {
        let share_last = state
            .preferences
            .lock()
            .expect("preferences mutex")
            .share_last_active;
        if share_last {
            let _ = state
                .supabase
                .rpc_touch_last_active(&sess.supabase_access_token, sess.user_id)
                .await;
        }
    }
    state.realtime.disconnect();
    state.clear_ephemeral_caches();
    let file_lock = std::sync::Arc::clone(&state.session_file_lock);
    let session_arc = std::sync::Arc::clone(&state.session);
    let session_path = state.session_path.clone();
    tokio::task::spawn_blocking(move || {
        let _file_guard = file_lock.lock().expect("session file lock");
        *session_arc.lock().expect("session mutex") = None;
        let _ = delete_session_at_path(&session_path);
    })
    .await
    .map_err(|_| AppError::new("DPAPI_ERROR", "Logout cleanup task failed"))?;
    Ok(())
}

pub async fn profile_update_core(
    state: &AppState,
    args: ProfileUpdateArgs,
) -> Result<UserProfileDto, AppError> {
    let sess = state.ensure_active_session().await?;

    let validated_name = match args.display_name {
        Some(ref name) => Some(validate_display_name(name)?),
        None => None,
    };

    let mut uploaded_avatar: Option<(String, String, Vec<u8>)> = None;
    if let Some(ref file_path_str) = args.avatar_file_path {
        let file_path = Path::new(file_path_str);
        let meta = fs::metadata(file_path)
            .map_err(|_| AppError::new("IO_ERROR", "Unable to read selected avatar file."))?;
        if meta.len() as usize > MAX_AVATAR_BYTES {
            return Err(AppError::new(
                "FILE_TOO_LARGE",
                "Avatar image exceeds the 5 MB limit.",
            ));
        }

        let bytes = fs::read(file_path)
            .map_err(|_| AppError::new("IO_ERROR", "Unable to read avatar file."))?;
        if bytes.len() > MAX_AVATAR_BYTES {
            return Err(AppError::new(
                "FILE_TOO_LARGE",
                "Avatar image exceeds the 5 MB limit.",
            ));
        }

        let (mime, ext) = detect_avatar_mime_and_ext(file_path, &bytes)?;
        let object_path = format!("{}/avatar-{}.{}", sess.user_id, uuid::Uuid::new_v4(), ext);

        state
            .supabase
            .upload_storage_object(
                &sess.supabase_access_token,
                "avatars",
                &object_path,
                mime,
                bytes.clone(),
            )
            .await?;

        uploaded_avatar = Some((object_path, mime.to_string(), bytes));
    }

    let uploaded_avatar_path = uploaded_avatar.as_ref().map(|(p, _, _)| p.as_str());
    let updated = state
        .supabase
        .update_profile(
            &sess.supabase_access_token,
            sess.user_id,
            validated_name.as_deref(),
            uploaded_avatar_path,
        )
        .await?;

    state.profile_cache.invalidate(sess.user_id);
    if let Some(ref old_ap) = sess.avatar_path {
        state.avatar_cache.invalidate(old_ap);
        if uploaded_avatar.is_some() && updated.avatar_path.as_deref() != Some(old_ap.as_str()) {
            let _ = state
                .supabase
                .delete_storage_object(&sess.supabase_access_token, "avatars", old_ap)
                .await;
        }
    }
    if let Some((new_ap, mime, bytes)) = uploaded_avatar {
        state.avatar_cache.insert(new_ap, mime, bytes);
    }

    let next_display_name = updated.display_name.clone();
    let next_avatar_path = updated.avatar_path.clone();
    state
        .mutate_session_for_user(sess.user_id, move |cur| {
            cur.display_name = next_display_name;
            cur.avatar_path = next_avatar_path;
        })
        .await?;

    Ok(profile_to_dto(&updated))
}

#[tauri::command]
pub async fn auth_register<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    username: String,
    password: String,
    display_name: String,
) -> Result<UserProfileDto, AppError> {
    let dto = auth_register_core(
        &state,
        RegisterArgs {
            username,
            password,
            display_name,
        },
    )
    .await?;
    if let Ok(sess) = state.active_session() {
        connect_realtime_for_session(&app, &state, &sess);
        refresh_taskbar_badge(&app, &state).await;
        let app_clone = app.clone();
        tauri::async_runtime::spawn(async move {
            use tauri::Manager;
            let st = app_clone.state::<AppState>();
            let _ = super::outbox::outbox_flush_core(&st, Some(&app_clone)).await;
        });
    }
    Ok(dto)
}
fn spawn_post_unlock_housekeeping<R: Runtime>(app: AppHandle<R>) {
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let Ok(mut sess) = state.active_session() else {
            return;
        };
        if sess.is_locked {
            return;
        }
        let uid = sess.user_id;
        let mut jwt_refreshed = false;

        if jwt_is_expiring(&sess.supabase_access_token, 60) {
            if let Err(SupabaseError::AuthRejected(_)) =
                try_refresh_restored_session(&state, &mut sess).await
            {
                clear_session_fail_closed(&state).await;
                update_taskbar_unread_badge(&app, 0);
                let _ = app.emit("session:locked", unauthenticated_restore_dto());
                return;
            }
            jwt_refreshed = true;
            if let Ok(latest) = state.active_session() {
                if !latest.is_locked && latest.user_id == uid {
                    sess = latest;
                }
            }
        }

        let remote_profile = match state
            .supabase
            .get_profile(&sess.supabase_access_token, uid)
            .await
        {
            Ok(p) => Some(p),
            Err(SupabaseError::AuthRejected(_)) => {
                match try_refresh_restored_session(&state, &mut sess).await {
                    Ok(()) => {
                        jwt_refreshed = true;
                        match state
                            .supabase
                            .get_profile(&sess.supabase_access_token, uid)
                            .await
                        {
                            Ok(p) => Some(p),
                            Err(SupabaseError::AuthRejected(_)) => {
                                clear_session_fail_closed(&state).await;
                                update_taskbar_unread_badge(&app, 0);
                                let _ = app.emit("session:locked", unauthenticated_restore_dto());
                                return;
                            }
                            Err(_) => None,
                        }
                    }
                    Err(SupabaseError::AuthRejected(_)) => {
                        clear_session_fail_closed(&state).await;
                        update_taskbar_unread_badge(&app, 0);
                        let _ = app.emit("session:locked", unauthenticated_restore_dto());
                        return;
                    }
                    Err(_) => None,
                }
            }
            Err(_) => None,
        };

        if let Some(p) = remote_profile {
            let p_dto = profile_to_dto(&p);
            let next_uname = p.username.clone();
            let next_dname = p.display_name.clone();
            let next_av = p.avatar_path.clone();
            if let Ok(Some(_)) = state
                .mutate_session_if_dirty(uid, move |cur| {
                    if cur.username != next_uname
                        || cur.display_name != next_dname
                        || cur.avatar_path != next_av
                    {
                        cur.username = next_uname;
                        cur.display_name = next_dname;
                        cur.avatar_path = next_av;
                        true
                    } else {
                        false
                    }
                })
                .await
            {
                let _ = app.emit("session:profile_updated", &p_dto);
            }
        }

        let now = chrono::Utc::now();
        if matches!(
            super::reconcile_expired_timed_mutes(&state, uid, now).await,
            Ok(true)
        ) {
            if let Ok(s) = state.active_session() {
                super::emit_conversation_organization_updated(&app, &s);
            }
        }
        if matches!(
            super::realtime::reconcile_expired_status(&state, uid, now).await,
            Ok(true)
        ) {
            super::realtime::emit_presence_changed(&app, &state);
        }
        if let Ok(grouped) = super::realtime::reconcile_expired_messages_core(&state, None).await {
            if !grouped.is_empty() {
                super::realtime::emit_messages_expired(&app, &grouped);
            }
        }
        let share_last = state
            .preferences
            .lock()
            .expect("preferences mutex")
            .share_last_active;
        state.realtime.set_share_last_active(uid, share_last);
        if let Ok(s) = state.active_session() {
            let _ = state
                .supabase
                .rpc_set_last_active_sharing(&s.supabase_access_token, uid, share_last)
                .await;
            if jwt_refreshed {
                connect_realtime_for_session(&app, &state, &s);
            }
        }
        refresh_taskbar_badge(&app, &state).await;
        let _ = super::outbox::outbox_flush_core(&state, Some(&app)).await;
    });
}

#[tauri::command]
pub async fn auth_login<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    username: String,
    password: String,
) -> Result<SessionRestoreDto, AppError> {
    let dto = auth_login_hydrated_core(&state, LoginArgs { username, password }).await?;
    if let Ok(sess) = state.active_session() {
        connect_realtime_for_session(&app, &state, &sess);
        spawn_post_unlock_housekeeping(app.clone());
    }
    Ok(dto)
}

#[tauri::command]
pub async fn auth_restore_session<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
) -> Result<SessionRestoreDto, AppError> {
    let dto = auth_restore_session_core_inner(&state, false).await?;
    match dto.status {
        SessionRestoreStatus::Unlocked => {
            if let Ok(sess) = state.active_session() {
                connect_realtime_for_session(&app, &state, &sess);
                spawn_post_unlock_housekeeping(app.clone());
            }
        }
        SessionRestoreStatus::Locked => {
            update_taskbar_unread_badge(&app, 0);
            if let Ok(sess) = state.active_session() {
                connect_realtime_for_session(&app, &state, &sess);
            }
        }
        SessionRestoreStatus::Unauthenticated => {}
    }
    Ok(dto)
}

#[tauri::command]
pub async fn auth_logout<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    auth_logout_core(&state).await?;
    update_taskbar_unread_badge(&app, 0);
    Ok(())
}

#[tauri::command]
pub async fn profile_update(
    state: State<'_, AppState>,
    display_name: Option<String>,
    avatar_file_path: Option<String>,
) -> Result<UserProfileDto, AppError> {
    profile_update_core(
        &state,
        ProfileUpdateArgs {
            display_name,
            avatar_file_path,
        },
    )
    .await
}

pub async fn avatar_preview_file_core(
    state: &AppState,
    file_path_str: &str,
) -> Result<String, AppError> {
    let _sess = state.ensure_active_session().await?;
    let file_path = Path::new(file_path_str);
    let meta = fs::metadata(file_path)
        .map_err(|_| AppError::new("IO_ERROR", "Unable to read selected avatar file."))?;
    if meta.len() as usize > MAX_AVATAR_BYTES {
        return Err(AppError::new(
            "FILE_TOO_LARGE",
            "Avatar image exceeds the 5 MB limit.",
        ));
    }
    let bytes = fs::read(file_path)
        .map_err(|_| AppError::new("IO_ERROR", "Unable to read avatar file."))?;
    if bytes.len() > MAX_AVATAR_BYTES {
        return Err(AppError::new(
            "FILE_TOO_LARGE",
            "Avatar image exceeds the 5 MB limit.",
        ));
    }
    let mime = if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        "image/png"
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg"
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else {
        return Err(AppError::new(
            "UNSUPPORTED_MEDIA",
            "Avatar must be a valid PNG, JPEG, or WEBP image.",
        ));
    };
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    Ok(format!("data:{mime};base64,{}", B64.encode(&bytes)))
}

#[tauri::command]
pub async fn avatar_preview_file(
    state: State<'_, AppState>,
    file_path: String,
) -> Result<String, AppError> {
    avatar_preview_file_core(&state, &file_path).await
}

/// Synchronously zeroizes all in-RAM private/epoch keys and clears transient caches
/// so OS lock events (`Win+L` / suspend) seal the vault in <500 ms before async DPAPI persistence.
pub fn seal_session_keys_immediately(state: &AppState) -> bool {
    use zeroize::Zeroize;
    state.clear_ephemeral_caches();

    let mut guard = state.session.lock().expect("session mutex");
    let Some(cur) = guard.as_mut() else {
        return false;
    };
    if cur.is_locked {
        return false;
    }
    cur.x25519_private_key.zeroize();
    cur.ed25519_private_key.zeroize();
    for key in cur.cached_epoch_keys.values_mut() {
        key.zeroize();
    }
    cur.cached_epoch_keys.clear();
    for val in cur.contact_nicknames.values_mut() {
        val.zeroize();
    }
    cur.contact_nicknames.clear();
    cur.is_locked = true;
    true
}

pub async fn auth_lock_session_core(state: &AppState) -> Result<SessionRestoreDto, AppError> {
    state.clear_ephemeral_caches();

    let file_lock = std::sync::Arc::clone(&state.session_file_lock);
    let session_arc = std::sync::Arc::clone(&state.session);
    let session_path = state.session_path.clone();

    let (username, display_name) = tokio::task::spawn_blocking(move || {
        use zeroize::Zeroize;
        let _file_guard = file_lock.lock().expect("session file lock");
        let snapshot = {
            let mut guard = session_arc.lock().expect("session mutex");
            let cur = guard
                .as_mut()
                .ok_or_else(|| AppError::new("NOT_AUTHENTICATED", "No active session"))?;
            cur.x25519_private_key.zeroize();
            cur.ed25519_private_key.zeroize();
            for key in cur.cached_epoch_keys.values_mut() {
                key.zeroize();
            }
            cur.cached_epoch_keys.clear();
            for val in cur.contact_nicknames.values_mut() {
                val.zeroize();
            }
            cur.contact_nicknames.clear();
            for val in cur.quick_send_emojis.values_mut() {
                val.zeroize();
            }
            cur.quick_send_emojis.clear();
            for item in &mut cur.quick_reaction_emojis {
                item.zeroize();
            }
            cur.quick_reaction_emojis.clear();
            cur.is_locked = true;
            cur.clone()
        };
        save_session_to_path(&session_path, &snapshot)
            .map_err(|_| AppError::new("DPAPI_ERROR", "Failed to seal locked DPAPI session"))?;
        Ok::<_, AppError>((snapshot.username.clone(), snapshot.display_name.clone()))
    })
    .await
    .map_err(|_| AppError::new("DPAPI_ERROR", "Lock task failed"))??;

    if let Ok(sess) = state.active_session() {
        state.realtime.set_locked_away(sess.user_id, true);
    }

    Ok(locked_restore_dto(username, display_name))
}

pub async fn auth_unlock_session_core(
    state: &AppState,
    password: &str,
) -> Result<SessionRestoreDto, AppError> {
    if password.is_empty() {
        return Err(AppError::new("INVALID_CREDENTIALS", "Password is required."));
    }

    let current = state.active_session()?;
    let (Some(wrapped), Some(salt)) = (
        current.wrapped_priv_keys.clone(),
        current.kdf_salt.clone(),
    ) else {
        // Legacy pre-009 DPAPI session without local wrapped_priv_keys: verify via hydrated login.
        return auth_login_hydrated_core(
            state,
            LoginArgs {
                username: current.username.clone(),
                password: password.to_string(),
            },
        )
        .await;
    };

    let pw = password.to_string();
    let session_path_local = state.session_path.clone();
    let uid = current.user_id;
    let (keys, loaded_nicknames, loaded_emoji_prefs) = tokio::task::spawn_blocking(move || {
        let wrapping_key = derive_key_wrapping_key(&pw, &salt)
            .map_err(|_| AppError::new("CRYPTO_ERROR", "Key wrapping derivation failed"))?;
        let keys = unwrap_private_key_bundle(&wrapped, &wrapping_key)
            .map_err(|_| AppError::new("INVALID_CREDENTIALS", "Incorrect password."))?;
        let nicks = crate::platform::dpapi::load_contact_nicknames(&session_path_local, uid)
            .map_err(|_| {
                AppError::new("DPAPI_ERROR", "Failed to load local contact nicknames.")
            })?;
        let ep = crate::platform::dpapi::load_emoji_prefs(&session_path_local, uid).map_err(
            |_| AppError::new("DPAPI_ERROR", "Failed to load local emoji preferences."),
        )?;
        Ok::<_, AppError>((keys, nicks, ep))
    })
    .await
    .map_err(|_| AppError::new("CRYPTO_ERROR", "Unlock KDF task failed"))??;

    let now = chrono::Utc::now();
    let updated = state
        .mutate_session_if_dirty(current.user_id, move |cur| {
            cur.x25519_private_key = keys.x25519_private;
            cur.ed25519_private_key = keys.ed25519_private;
            cur.is_locked = false;
            cur.contact_nicknames = loaded_nicknames;
            if let Some(ep) = loaded_emoji_prefs {
                cur.quick_send_emojis = ep.quick_send_emojis.clone();
                cur.quick_reaction_emojis = ep.quick_reaction_emojis.clone();
            } else {
                cur.quick_send_emojis.clear();
                cur.quick_reaction_emojis.clear();
            }
            for entry in &mut cur.outbox {
                if entry.status == crate::platform::dpapi::OutboxStatus::Sending {
                    entry.status = crate::platform::dpapi::OutboxStatus::Queued;
                }
            }
            if cur.my_status_expires_at.is_some_and(|exp| now >= exp) {
                cur.my_availability = crate::platform::dpapi::AvailabilityStatus::Available;
                cur.my_status_note = None;
                cur.my_status_expires_at = None;
            }
            true
        })
        .await?
        .ok_or_else(|| AppError::new("NOT_AUTHENTICATED", "No active session"))?;

    let share_last = state
        .preferences
        .lock()
        .expect("preferences mutex")
        .share_last_active;
    state
        .realtime
        .set_share_last_active(updated.user_id, share_last);
    state.realtime.set_local_presence(
        updated.user_id,
        updated.my_availability,
        updated.my_status_note.clone(),
    );
    state.realtime.set_locked_away(updated.user_id, false);
    let profile_dto = cached_profile_dto(&updated);
    Ok(unlocked_restore_dto(&updated, profile_dto))
}

#[tauri::command]
pub async fn auth_lock_session<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
) -> Result<SessionRestoreDto, AppError> {
    let dto = auth_lock_session_core(&state).await?;
    update_taskbar_unread_badge(&app, 0);
    super::realtime::emit_presence_changed(&app, &state);
    Ok(dto)
}

#[tauri::command]
pub async fn auth_unlock_session<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    password: String,
) -> Result<SessionRestoreDto, AppError> {
    let dto = auth_unlock_session_core(&state, &password).await?;
    if let Ok(sess) = state.active_session() {
        connect_realtime_for_session(&app, &state, &sess);
        spawn_post_unlock_housekeeping(app.clone());
    }
    Ok(dto)
}

async fn verify_current_password_against_session(
    sess: &DpapiProtectedSession,
    current_password: &str,
) -> Result<IdentityKeyPair, AppError> {
    if current_password.is_empty() {
        return Err(AppError::new("INVALID_CREDENTIALS", "Current password is required."));
    }
    let (Some(wrapped), Some(salt)) = (
        sess.wrapped_priv_keys.clone(),
        sess.kdf_salt.clone(),
    ) else {
        return Err(AppError::new(
            "INVALID_CREDENTIALS",
            "Missing local key backup; please sign out and sign back in.",
        ));
    };
    let pw = current_password.to_string();
    tokio::task::spawn_blocking(move || {
        let wrapping_key = derive_key_wrapping_key(&pw, &salt)
            .map_err(|_| AppError::new("CRYPTO_ERROR", "Key wrapping derivation failed"))?;
        unwrap_private_key_bundle(&wrapped, &wrapping_key)
            .map_err(|_| AppError::new("INVALID_CREDENTIALS", "Current password is incorrect."))
    })
    .await
    .map_err(|_| AppError::new("CRYPTO_ERROR", "KDF task failed"))?
}

pub async fn auth_change_password_core(
    state: &AppState,
    current_password: &str,
    new_password: &str,
) -> Result<(), AppError> {
    let sess = state.ensure_active_session().await?;
    validate_password(new_password)?;
    let keys = verify_current_password_against_session(&sess, current_password).await?;

    let uname = sess.username.clone();
    let old_pw = current_password.to_string();
    let new_pw = new_password.to_string();
    let (old_auth_pw, new_auth_pw, new_salt, new_wrapped) =
        tokio::task::spawn_blocking(move || {
            let old_auth_pw = derive_supabase_auth_password(&uname, &old_pw)
                .map(Zeroizing::new)
                .map_err(|_| AppError::new("CRYPTO_ERROR", "Credential derivation failed"))?;
            let new_auth_pw = derive_supabase_auth_password(&uname, &new_pw)
                .map(Zeroizing::new)
                .map_err(|_| AppError::new("CRYPTO_ERROR", "Credential derivation failed"))?;
            let new_salt = generate_kdf_salt();
            let wrapping_key = derive_key_wrapping_key(&new_pw, &new_salt)
                .map_err(|_| AppError::new("CRYPTO_ERROR", "Key wrapping derivation failed"))?;
            let new_wrapped = wrap_private_key_bundle(&keys, &wrapping_key)
                .map_err(|_| AppError::new("CRYPTO_ERROR", "Private key wrapping failed"))?;
            Ok::<_, AppError>((old_auth_pw, new_auth_pw, new_salt.to_vec(), new_wrapped))
        })
        .await
        .map_err(|_| AppError::new("CRYPTO_ERROR", "KDF task failed"))??;

    state
        .supabase
        .rpc_change_account_password(
            &sess.supabase_access_token,
            sess.user_id,
            &old_auth_pw,
            &new_auth_pw,
            &new_wrapped,
            &new_salt,
        )
        .await?;

    state
        .mutate_session_for_user(sess.user_id, move |cur| {
            cur.wrapped_priv_keys = Some(new_wrapped);
            cur.kdf_salt = Some(new_salt);
        })
        .await?;

    Ok(())
}

#[tauri::command]
pub async fn auth_change_password(
    state: State<'_, AppState>,
    current_password: String,
    new_password: String,
) -> Result<(), AppError> {
    auth_change_password_core(&state, &current_password, &new_password).await
}

pub async fn auth_recovery_key_status_core(
    state: &AppState,
) -> Result<RecoveryKeyStatusDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let (has_recovery_key, updated_at) = state
        .supabase
        .rpc_get_recovery_key_status(&sess.supabase_access_token, sess.user_id)
        .await?;
    Ok(RecoveryKeyStatusDto {
        has_recovery_key,
        updated_at,
    })
}

#[tauri::command]
pub async fn auth_recovery_key_status(
    state: State<'_, AppState>,
) -> Result<RecoveryKeyStatusDto, AppError> {
    auth_recovery_key_status_core(&state).await
}

pub async fn auth_generate_recovery_key_core(
    state: &AppState,
    current_password: &str,
) -> Result<GeneratedRecoveryKeyDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let keys = verify_current_password_against_session(&sess, current_password).await?;

    let uname = sess.username.clone();
    let (formatted_key, rec_wrapped, rec_salt, rec_auth_token) =
        tokio::task::spawn_blocking(move || {
            let (rec_bytes, formatted) = generate_recovery_key();
            let rec_salt = generate_kdf_salt();
            let rec_wrap_key = derive_recovery_wrapping_key(&rec_bytes, &rec_salt)
                .map_err(|_| AppError::new("CRYPTO_ERROR", "Recovery KDF failed"))?;
            let rec_wrapped = wrap_recovery_private_key_bundle(&keys, &rec_wrap_key)
                .map_err(|_| AppError::new("CRYPTO_ERROR", "Recovery key wrapping failed"))?;
            let rec_auth_token = derive_recovery_auth_token(&uname, &rec_bytes)
                .map_err(|_| AppError::new("CRYPTO_ERROR", "Recovery auth token failed"))?;
            Ok::<_, AppError>((formatted, rec_wrapped, rec_salt.to_vec(), rec_auth_token))
        })
        .await
        .map_err(|_| AppError::new("CRYPTO_ERROR", "Recovery generation task failed"))??;

    let updated_at = state
        .supabase
        .rpc_set_recovery_key_backup(
            &sess.supabase_access_token,
            sess.user_id,
            &rec_wrapped,
            &rec_salt,
            &rec_auth_token,
        )
        .await?;

    Ok(GeneratedRecoveryKeyDto {
        recovery_key: formatted_key.to_string(),
        updated_at,
    })
}

#[tauri::command]
pub async fn auth_generate_recovery_key(
    state: State<'_, AppState>,
    current_password: String,
) -> Result<GeneratedRecoveryKeyDto, AppError> {
    auth_generate_recovery_key_core(&state, &current_password).await
}

pub async fn auth_recover_account_hydrated_core(
    state: &AppState,
    username: &str,
    recovery_key: &str,
    new_password: &str,
) -> Result<SessionRestoreDto, AppError> {
    let username = validate_username(username)?;
    validate_password(new_password)?;

    let rec_bytes = parse_recovery_key(recovery_key).map_err(|_| {
        AppError::new(
            "INVALID_RECOVERY_KEY",
            "Recovery key is invalid or account recovery is unavailable.",
        )
    })?;
    let rec_auth_token = derive_recovery_auth_token(&username, &rec_bytes)
        .map_err(|_| AppError::new("CRYPTO_ERROR", "Recovery auth derivation failed"))?;

    let (recovered_uid, rec_wrapped, rec_salt) = state
        .supabase
        .rpc_fetch_recovery_backup(&username, &rec_auth_token)
        .await
        .map_err(|err| match err {
            SupabaseError::Forbidden(_) => AppError::new(
                "RECOVERY_RATE_LIMITED",
                "Too many failed recovery attempts. Try again in 15 minutes.",
            ),
            SupabaseError::AuthRejected(_) => AppError::new(
                "INVALID_RECOVERY_KEY",
                "Recovery key is invalid or account recovery is unavailable.",
            ),
            other => AppError::from(other),
        })?;

    let uname = username.clone();
    let new_pw = new_password.to_string();
    let (keys, new_auth_pw, new_wrapped, new_salt) = tokio::task::spawn_blocking(move || {
        let rec_wrap_key = derive_recovery_wrapping_key(&rec_bytes, &rec_salt)
            .map_err(|_| AppError::new("INVALID_RECOVERY_KEY", "Recovery key is invalid."))?;
        let keys = unwrap_recovery_private_key_bundle(&rec_wrapped, &rec_wrap_key).map_err(|_| {
            AppError::new(
                "INVALID_RECOVERY_KEY",
                "Recovery key is invalid or backup integrity check failed.",
            )
        })?;
        let new_salt = generate_kdf_salt();
        let new_wrap_key = derive_key_wrapping_key(&new_pw, &new_salt)
            .map_err(|_| AppError::new("CRYPTO_ERROR", "Key wrapping derivation failed"))?;
        let new_wrapped = wrap_private_key_bundle(&keys, &new_wrap_key)
            .map_err(|_| AppError::new("CRYPTO_ERROR", "Private key wrapping failed"))?;
        let new_auth_pw = derive_supabase_auth_password(&uname, &new_pw)
            .map(Zeroizing::new)
            .map_err(|_| AppError::new("CRYPTO_ERROR", "Credential derivation failed"))?;
        Ok::<_, AppError>((keys, new_auth_pw, new_wrapped, new_salt.to_vec()))
    })
    .await
    .map_err(|_| AppError::new("CRYPTO_ERROR", "Recovery KDF task failed"))??;

    state
        .supabase
        .rpc_complete_account_recovery(
            &username,
            &rec_auth_token,
            &new_auth_pw,
            &new_wrapped,
            &new_salt,
        )
        .await
        .map_err(|err| match err {
            SupabaseError::Forbidden(_) => AppError::new(
                "RECOVERY_RATE_LIMITED",
                "Too many failed recovery attempts. Try again in 15 minutes.",
            ),
            SupabaseError::AuthRejected(_) => AppError::new(
                "INVALID_RECOVERY_KEY",
                "Recovery key is invalid or account recovery is unavailable.",
            ),
            other => AppError::from(other),
        })?;

    let preserved_outbox: Vec<crate::platform::dpapi::OutboxEntry> = state
        .active_session()
        .ok()
        .or_else(|| load_session_from_path(&state.session_path).ok().flatten())
        .filter(|s| s.user_id == recovered_uid)
        .map(|s| {
            s.outbox
                .iter()
                .cloned()
                .map(|mut e| {
                    if e.status == crate::platform::dpapi::OutboxStatus::Sending {
                        e.status = crate::platform::dpapi::OutboxStatus::Queued;
                    }
                    e
                })
                .collect()
        })
        .unwrap_or_default();

    let tokens = state.supabase.auth_signin(&username, &new_auth_pw).await?;
    let profile = state
        .supabase
        .get_profile(&tokens.access_token, tokens.user_id)
        .await?;

    build_unlocked_session_and_persist(
        state,
        profile,
        tokens.access_token,
        tokens.refresh_token,
        keys,
        new_wrapped,
        new_salt,
        preserved_outbox,
    )
    .await
}

pub async fn auth_recover_account_core(
    state: &AppState,
    username: &str,
    recovery_key: &str,
    new_password: &str,
) -> Result<UserProfileDto, AppError> {
    let dto = auth_recover_account_hydrated_core(state, username, recovery_key, new_password).await?;
    if let Ok(sess) = state.active_session() {
        let share_last = state
            .preferences
            .lock()
            .expect("preferences mutex")
            .share_last_active;
        let _ = state
            .supabase
            .rpc_set_last_active_sharing(&sess.supabase_access_token, sess.user_id, share_last)
            .await;
        let _ = super::realtime::reconcile_expired_messages_core(state, None).await;
    }
    dto.profile
        .ok_or_else(|| AppError::new("INTERNAL_ERROR", "Missing profile after recovery"))
}

#[tauri::command]
pub async fn auth_recover_account<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    username: String,
    recovery_key: String,
    new_password: String,
) -> Result<SessionRestoreDto, AppError> {
    let dto = auth_recover_account_hydrated_core(&state, &username, &recovery_key, &new_password).await?;
    if let Ok(sess) = state.active_session() {
        connect_realtime_for_session(&app, &state, &sess);
        spawn_post_unlock_housekeeping(app.clone());
    }
    Ok(dto)
}
