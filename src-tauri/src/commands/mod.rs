pub mod auth;
pub mod contacts;
pub mod conversations;
pub mod messages;
pub mod outbox;
pub mod updater;

use std::collections::{HashMap, HashSet};
use std::num::NonZeroUsize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use chrono::{DateTime, Utc};
use lru::LruCache;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Runtime};
use uuid::Uuid;

use crate::crypto::aead::DecryptionStatus;
use crate::crypto::keys::compute_identity_fingerprint;
use crate::platform::dpapi::{
    default_session_path, delete_session_at_path, save_session_to_path, ConversationAlertMode,
    DpapiProtectedSession, OutboxStatus,
};
use crate::platform::notifications::dispatch_message_notification;
use crate::platform::preferences::{
    default_preferences_path, is_valid_idle_lock_minutes, load_preferences_from_path,
    save_preferences_to_path, DesktopPreferences, NotificationPrivacyMode,
};
use crate::platform::taskbar::update_taskbar_unread_badge;
use crate::state::media_cache::{DecryptedMediaCache, MediaDescriptorCache};
use crate::state::search_index::SearchIndex;
use crate::state::{AvatarCache, ProfileCache};
use crate::supabase::auth::jwt_is_expiring;
use crate::supabase::realtime::RealtimeManager;
use crate::supabase::{ProfileRow, SupabaseClient, SupabaseConfig, SupabaseError};
use crate::updater::UpdaterManager;

#[derive(Debug, Clone, Serialize)]
pub struct AppError {
    pub code: String,
    pub message: String,
}

impl AppError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}

impl From<SupabaseError> for AppError {
    fn from(err: SupabaseError) -> Self {
        let code = match &err {
            SupabaseError::NetworkError => "NETWORK_ERROR",
            SupabaseError::AuthRejected(_) => "AUTH_REJECTED",
            SupabaseError::NotFound(_) => "NOT_FOUND",
            SupabaseError::Conflict(_) => "CONFLICT",
            SupabaseError::Forbidden(_) => "FORBIDDEN",
            SupabaseError::InvalidResponse => "INVALID_RESPONSE",
        };
        Self::new(code, err.to_string())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UserProfileDto {
    pub id: String,
    pub username: String,
    pub display_name: String,
    pub avatar_url: Option<String>,
    pub identity_fingerprint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContactDto {
    pub id: String,
    pub username: String,
    pub display_name: String,
    pub avatar_url: Option<String>,
    pub is_online: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ContactRequestStatus {
    Pending,
    Accepted,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContactRequestResultDto {
    pub status: ContactRequestStatus,
    pub contact: ContactDto,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ContactRequestDirection {
    Incoming,
    Outgoing,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContactRequestDto {
    pub user_id: String,
    pub username: String,
    pub display_name: String,
    pub avatar_url: Option<String>,
    pub direction: ContactRequestDirection,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlockedUserDto {
    pub user_id: String,
    pub username: String,
    pub display_name: String,
    pub avatar_url: Option<String>,
    pub blocked_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContactRequestsOverviewDto {
    pub incoming: Vec<ContactRequestDto>,
    pub outgoing: Vec<ContactRequestDto>,
    pub blocked: Vec<BlockedUserDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConversationMemberDto {
    pub user_id: String,
    pub username: String,
    pub display_name: String,
    pub avatar_url: Option<String>,
    pub is_online: bool,
    pub is_host: bool,
    pub joined_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConversationDto {
    pub id: String,
    pub is_group: bool,
    pub name: Option<String>,
    pub host_id: Option<String>,
    pub current_epoch: i32,
    pub needs_rekey: bool,
    pub channel_fingerprint: Option<String>,
    pub members: Vec<ConversationMemberDto>,
    pub latest_preview: Option<String>,
    pub latest_timestamp: Option<DateTime<Utc>>,
    pub unread_count: u32,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AttachmentKind {
    Image,
    Video,
    File,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaAttachmentDto {
    pub mime_type: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub kind: AttachmentKind,
    pub is_executable: bool,
    pub media_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SeenReceiptDto {
    pub user_id: String,
    pub username: String,
    pub display_name: String,
    pub avatar_url: Option<String>,
    pub seen_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MessageReplyPreviewDto {
    pub message_id: String,
    pub sender_id: String,
    pub sender_display_name: String,
    pub status: DecryptionStatus,
    pub text: Option<String>,
    pub has_attachment: bool,
    pub attachment_mime: Option<String>,
    pub is_edited: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReactionSummaryDto {
    pub emoji: String,
    pub count: u32,
    pub reacted_by_me: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionRestoreStatus {
    Unauthenticated,
    Locked,
    Unlocked,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionRestoreDto {
    pub status: SessionRestoreStatus,
    pub profile: Option<UserProfileDto>,
    pub locked_username: Option<String>,
    pub locked_display_name: Option<String>,
    pub muted_conversation_ids: Vec<String>,
    pub conversation_alert_modes: HashMap<String, ConversationAlertMode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DesktopPreferencesDto {
    pub notification_privacy: NotificationPrivacyMode,
    pub close_to_tray: bool,
    pub lock_on_windows_lock: bool,
    pub idle_lock_minutes: u32,
    pub notification_sound_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MessageDto {
    pub id: String,
    pub conversation_id: String,
    pub sender_id: String,
    pub sender_username: String,
    pub sender_display_name: String,
    pub sender_avatar_url: Option<String>,
    pub epoch: i32,
    pub status: DecryptionStatus,
    pub text: Option<String>,
    pub attachment: Option<MediaAttachmentDto>,
    pub reply_to: Option<MessageReplyPreviewDto>,
    pub is_forwarded: bool,
    pub is_pinned: bool,
    pub pinned_at: Option<DateTime<Utc>>,
    pub pinned_by_display_name: Option<String>,
    pub is_edited: bool,
    pub edited_at: Option<DateTime<Utc>>,
    pub is_removed: bool,
    pub removed_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub seen_by: Vec<SeenReceiptDto>,
    pub reactions: Vec<ReactionSummaryDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchHitDto {
    pub conversation_id: String,
    pub message_id: String,
    pub sender_id: String,
    pub sender_display_name: String,
    pub created_at: DateTime<Utc>,
    pub snippet: String,
    pub matched_file_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchResultsDto {
    pub hits: Vec<SearchHitDto>,
    pub total_matches: usize,
    pub synced_conversations: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutboxItemDto {
    pub client_id: String,
    pub conversation_id: String,
    pub text: Option<String>,
    pub attachment_file_name: Option<String>,
    pub reply_to_message_id: Option<String>,
    pub status: OutboxStatus,
    pub error_message: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecoveryKeyStatusDto {
    pub has_recovery_key: bool,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GeneratedRecoveryKeyDto {
    pub recovery_key: String,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PinnedMessageDto {
    pub conversation_id: String,
    pub message_id: String,
    pub pinned_by_id: String,
    pub pinned_by_display_name: String,
    pub pinned_at: DateTime<Utc>,
    pub message: MessageDto,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InitialConversationLoadDto {
    pub messages: Vec<MessageDto>,
    pub pinned_messages: Vec<PinnedMessageDto>,
}

pub type OutboxPastedBlob = (String, String, zeroize::Zeroizing<Vec<u8>>);
pub type OutboxPastedBlobCache = Mutex<HashMap<Uuid, OutboxPastedBlob>>;

pub struct AppState {
    pub session: Arc<Mutex<Option<DpapiProtectedSession>>>,
    pub session_file_lock: Arc<Mutex<()>>,
    pub refresh_lock: tokio::sync::Mutex<()>,
    pub outbox_flush_lock: tokio::sync::Mutex<()>,
    pub outbox_pasted_blobs: OutboxPastedBlobCache,
    pub session_path: PathBuf,
    pub preferences_path: PathBuf,
    pub preferences: Mutex<DesktopPreferences>,
    pub preferences_file_lock: Mutex<()>,
    pub quitting: AtomicBool,
    pub toast_conversations: Mutex<LruCache<i32, Uuid>>,
    pub supabase: SupabaseClient,
    pub media_cache: DecryptedMediaCache,
    pub media_descriptor_cache: MediaDescriptorCache,
    pub search_index: SearchIndex,
    pub profile_cache: ProfileCache,
    pub avatar_cache: AvatarCache,
    pub realtime: RealtimeManager,
    pub updater: Arc<UpdaterManager>,
    pub recent_sent_ids: Mutex<LruCache<Uuid, Instant>>,
    pub badge_refresh_pending: Arc<AtomicBool>,
    pub pending_seen_batch: Arc<Mutex<HashSet<(Uuid, Uuid)>>>,
    pub seen_batch_scheduled: Arc<AtomicBool>,
}

impl AppState {
    pub fn from_env() -> Self {
        let preferences_path = default_preferences_path(None);
        let preferences = load_preferences_from_path(&preferences_path);
        Self {
            session: Arc::new(Mutex::new(None)),
            session_file_lock: Arc::new(Mutex::new(())),
            refresh_lock: tokio::sync::Mutex::new(()),
            outbox_flush_lock: tokio::sync::Mutex::new(()),
            outbox_pasted_blobs: Mutex::new(HashMap::new()),
            session_path: default_session_path(None),
            preferences_path,
            preferences: Mutex::new(preferences),
            preferences_file_lock: Mutex::new(()),
            quitting: AtomicBool::new(false),
            toast_conversations: Mutex::new(LruCache::new(NonZeroUsize::new(64).expect("nonzero"))),
            supabase: SupabaseClient::new(SupabaseConfig::from_env()),
            media_cache: DecryptedMediaCache::new(),
            media_descriptor_cache: MediaDescriptorCache::new(),
            search_index: SearchIndex::new(),
            profile_cache: ProfileCache::new(),
            avatar_cache: AvatarCache::new(),
            realtime: RealtimeManager::new(),
            updater: Arc::new(UpdaterManager::from_env()),
            recent_sent_ids: Mutex::new(LruCache::new(NonZeroUsize::new(64).expect("nonzero"))),
            badge_refresh_pending: Arc::new(AtomicBool::new(false)),
            pending_seen_batch: Arc::new(Mutex::new(HashSet::new())),
            seen_batch_scheduled: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn new_for_test(session_path: PathBuf, supabase: SupabaseClient) -> Self {
        let preferences_path = session_path.with_file_name("preferences.json");
        let preferences = load_preferences_from_path(&preferences_path);
        Self {
            session: Arc::new(Mutex::new(None)),
            session_file_lock: Arc::new(Mutex::new(())),
            refresh_lock: tokio::sync::Mutex::new(()),
            outbox_flush_lock: tokio::sync::Mutex::new(()),
            outbox_pasted_blobs: Mutex::new(HashMap::new()),
            session_path,
            preferences_path,
            preferences: Mutex::new(preferences),
            preferences_file_lock: Mutex::new(()),
            quitting: AtomicBool::new(false),
            toast_conversations: Mutex::new(LruCache::new(NonZeroUsize::new(64).expect("nonzero"))),
            supabase,
            media_cache: DecryptedMediaCache::new(),
            media_descriptor_cache: MediaDescriptorCache::new(),
            search_index: SearchIndex::new(),
            profile_cache: ProfileCache::new(),
            avatar_cache: AvatarCache::new(),
            realtime: RealtimeManager::new(),
            updater: Arc::new(UpdaterManager::from_env()),
            recent_sent_ids: Mutex::new(LruCache::new(NonZeroUsize::new(64).expect("nonzero"))),
            badge_refresh_pending: Arc::new(AtomicBool::new(false)),
            pending_seen_batch: Arc::new(Mutex::new(HashSet::new())),
            seen_batch_scheduled: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn active_session(&self) -> Result<DpapiProtectedSession, AppError> {
        self.session
            .lock()
            .expect("session mutex")
            .clone()
            .ok_or_else(|| AppError::new("NOT_AUTHENTICATED", "No active session"))
    }

    /// Applies targeted field mutations only if `expected_user_id` is still signed in,
    /// then persists atomically under `session_file_lock` inside `spawn_blocking`
    /// so post-logout tasks never resurrect disk state or block Tokio workers.
    pub async fn mutate_session_for_user<F>(
        &self,
        expected_user_id: Uuid,
        mutator: F,
    ) -> Result<Option<DpapiProtectedSession>, AppError>
    where
        F: FnOnce(&mut DpapiProtectedSession) + Send + 'static,
    {
        let file_lock = Arc::clone(&self.session_file_lock);
        let session_arc = Arc::clone(&self.session);
        let session_path = self.session_path.clone();
        tokio::task::spawn_blocking(move || {
            let _file_guard = file_lock.lock().expect("session file lock");
            let snapshot = {
                let mut guard = session_arc.lock().expect("session mutex");
                let Some(cur) = guard.as_mut() else {
                    return Ok(None);
                };
                if cur.user_id != expected_user_id {
                    return Ok(None);
                }
                mutator(cur);
                cur.clone()
            };
            save_session_to_path(&session_path, &snapshot)
                .map_err(|_| AppError::new("DPAPI_ERROR", "Failed to persist Windows DPAPI session"))?;
            Ok(Some(snapshot))
        })
        .await
        .map_err(|_| AppError::new("DPAPI_ERROR", "Session persistence task failed"))?
    }

    /// Returns the active session, refreshing an expired or near-expiry Supabase JWT
    /// under `refresh_lock` so single-use refresh tokens are never raced.
    pub async fn ensure_active_session(&self) -> Result<DpapiProtectedSession, AppError> {
        let sess = self.active_session()?;
        if sess.is_locked {
            return Err(AppError::new("SESSION_LOCKED", "Session is locked."));
        }
        if !jwt_is_expiring(&sess.supabase_access_token, 60) {
            return Ok(sess);
        }

        let _guard = self.refresh_lock.lock().await;
        let current = self.active_session()?;
        if !jwt_is_expiring(&current.supabase_access_token, 60) {
            return Ok(current);
        }

        match self
            .supabase
            .auth_refresh(&current.supabase_refresh_token)
            .await
        {
            Ok(tokens) => {
                let updated = self
                    .mutate_session_for_user(current.user_id, move |cur| {
                        cur.supabase_access_token = tokens.access_token;
                        cur.supabase_refresh_token = tokens.refresh_token;
                    })
                    .await?
                    .ok_or_else(|| AppError::new("NOT_AUTHENTICATED", "No active session"))?;
                self.realtime.push_access_token(&updated.supabase_access_token);
                Ok(updated)
            }
            Err(SupabaseError::AuthRejected(_)) => {
                self.realtime.disconnect();
                self.media_cache.clear();
                self.media_descriptor_cache.clear();
                self.search_index.clear();
                self.profile_cache.clear();
                self.avatar_cache.clear();
                self.outbox_pasted_blobs
                    .lock()
                    .expect("outbox pasted blobs")
                    .clear();
                let file_lock = Arc::clone(&self.session_file_lock);
                let session_arc = Arc::clone(&self.session);
                let session_path = self.session_path.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    let _file_guard = file_lock.lock().expect("session file lock");
                    *session_arc.lock().expect("session mutex") = None;
                    let _ = delete_session_at_path(&session_path);
                })
                .await;
                Err(AppError::from(SupabaseError::AuthRejected(
                    "session expired, please log in again",
                )))
            }
            Err(err) => Err(AppError::from(err)),
        }
    }
}

pub fn validate_username(username: &str) -> Result<String, AppError> {
    let trimmed = username.trim();
    let valid = (3..=32).contains(&trimmed.len())
        && trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_');
    if !valid {
        return Err(AppError::new(
            "INVALID_USERNAME",
            "Username must be 3-32 ASCII letters, numbers, or underscores.",
        ));
    }
    Ok(trimmed.to_string())
}

pub fn validate_display_name(display_name: &str) -> Result<String, AppError> {
    let trimmed = display_name.trim();
    let len = trimmed.chars().count();
    if !(1..=64).contains(&len) {
        return Err(AppError::new(
            "INVALID_DISPLAY_NAME",
            "Display name must be between 1 and 64 characters.",
        ));
    }
    Ok(trimmed.to_string())
}

pub fn validate_group_name(name: &str) -> Result<String, AppError> {
    let trimmed = name.trim();
    let len = trimmed.chars().count();
    if !(1..=80).contains(&len) {
        return Err(AppError::new(
            "INVALID_GROUP_NAME",
            "Group name must be between 1 and 80 characters.",
        ));
    }
    Ok(trimmed.to_string())
}

pub fn validate_avatar_object_path(path: &str) -> Option<(Uuid, &str)> {
    let mut parts = path.split('/');
    let user_str = parts.next()?;
    let filename = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    let uid = Uuid::parse_str(user_str).ok()?;
    if filename.is_empty()
        || filename.contains("..")
        || !filename
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return None;
    }
    let lower = filename.to_ascii_lowercase();
    if !(lower.ends_with(".png")
        || lower.ends_with(".jpg")
        || lower.ends_with(".jpeg")
        || lower.ends_with(".webp"))
    {
        return None;
    }
    Some((uid, filename))
}

pub fn media_protocol_url(path: &str) -> String {
    let normalized = if path.starts_with('/') {
        path.to_string()
    } else {
        format!("/{path}")
    };
    #[cfg(windows)]
    {
        format!("http://privatetalk-media.localhost{normalized}")
    }
    #[cfg(not(windows))]
    {
        format!("privatetalk-media://localhost{normalized}")
    }
}

pub fn resolve_avatar_url(avatar_path: &Option<String>) -> Option<String> {
    let path = avatar_path.as_deref()?;
    let (uid, filename) = validate_avatar_object_path(path)?;
    Some(media_protocol_url(&format!("/avatar/{uid}/{filename}")))
}

pub fn detect_avatar_mime_bytes(filename: &str, bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    let lower = filename.to_ascii_lowercase();
    if lower.ends_with(".png") {
        Some("image/png")
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        Some("image/jpeg")
    } else if lower.ends_with(".webp") {
        Some("image/webp")
    } else {
        None
    }
}

pub async fn load_verified_avatar_bytes(
    state: &AppState,
    avatar_key: &str,
) -> Result<crate::state::AvatarCacheEntry, AppError> {
    let sess = state.ensure_active_session().await?;
    if let Some(entry) = state.avatar_cache.get(avatar_key) {
        return Ok(entry);
    }
    let (_, filename) = validate_avatar_object_path(avatar_key)
        .ok_or_else(|| AppError::new("INVALID_ID", "Invalid avatar path"))?;
    let bytes = state
        .supabase
        .download_storage_object(&sess.supabase_access_token, "avatars", avatar_key)
        .await?;
    if bytes.len() > 5 * 1024 * 1024 {
        return Err(AppError::new("FILE_TOO_LARGE", "Avatar exceeds 5 MB limit."));
    }
    let mime = detect_avatar_mime_bytes(filename, &bytes)
        .ok_or_else(|| AppError::new("UNSUPPORTED_MEDIA", "Unsupported avatar format."))?;
    state
        .avatar_cache
        .insert(avatar_key.to_string(), mime.to_string(), bytes.clone());
    Ok(crate::state::AvatarCacheEntry {
        mime_type: mime.to_string(),
        bytes,
    })
}

pub async fn get_profiles_cached(
    state: &AppState,
    access_token: &str,
    user_ids: &[Uuid],
) -> Result<HashMap<Uuid, ProfileRow>, AppError> {
    let (mut result, misses) = state.profile_cache.get_many(user_ids);
    if !misses.is_empty() {
        let fetched = state
            .supabase
            .get_profiles_by_ids(access_token, &misses)
            .await?;
        state.profile_cache.insert_many(&fetched);
        for row in fetched {
            result.insert(row.id, row);
        }
    }
    Ok(result)
}

pub async fn get_profile_cached(
    state: &AppState,
    access_token: &str,
    user_id: Uuid,
) -> Result<ProfileRow, AppError> {
    if let Some(row) = state.profile_cache.get(user_id) {
        return Ok(row);
    }
    let row = state.supabase.get_profile(access_token, user_id).await?;
    state.profile_cache.insert(row.clone());
    Ok(row)
}

pub fn profile_to_dto(profile: &ProfileRow) -> UserProfileDto {
    let avatar_url = resolve_avatar_url(&profile.avatar_path);
    let identity_fingerprint = match (
        <[u8; 32]>::try_from(profile.public_enc_key.as_slice()),
        <[u8; 32]>::try_from(profile.public_sign_key.as_slice()),
    ) {
        (Ok(enc), Ok(sign)) => compute_identity_fingerprint(&enc, &sign),
        _ => String::new(),
    };
    UserProfileDto {
        id: profile.id.to_string(),
        username: profile.username.clone(),
        display_name: profile.display_name.clone(),
        avatar_url,
        identity_fingerprint,
    }
}

pub async fn compute_total_unread(
    state: &AppState,
    sess: &DpapiProtectedSession,
) -> Result<u32, AppError> {
    let counts = state
        .supabase
        .rpc_get_unread_counts(&sess.supabase_access_token, sess.user_id)
        .await?;
    Ok(counts
        .iter()
        .filter(|(cid, _)| {
            sess.conversation_alert_modes.get(cid) != Some(&ConversationAlertMode::Muted)
                && !sess.muted_conversation_ids.contains(cid)
        })
        .map(|(_, &v)| v)
        .fold(0u32, |acc, v| acc.saturating_add(v)))
}

pub fn preferences_get_core(state: &AppState) -> DesktopPreferencesDto {
    let prefs = state.preferences.lock().expect("preferences mutex");
    DesktopPreferencesDto {
        notification_privacy: prefs.notification_privacy,
        close_to_tray: prefs.close_to_tray,
        lock_on_windows_lock: prefs.lock_on_windows_lock,
        idle_lock_minutes: prefs.idle_lock_minutes,
        notification_sound_enabled: prefs.notification_sound_enabled,
    }
}

#[tauri::command]
pub fn preferences_get(state: tauri::State<'_, AppState>) -> Result<DesktopPreferencesDto, AppError> {
    Ok(preferences_get_core(&state))
}

pub async fn preferences_update_core(
    state: &AppState,
    notification_privacy: Option<NotificationPrivacyMode>,
    close_to_tray: Option<bool>,
    lock_on_windows_lock: Option<bool>,
    idle_lock_minutes: Option<u32>,
    notification_sound_enabled: Option<bool>,
    muted_conversation_ids: Option<Vec<String>>,
    conversation_alert_modes: Option<HashMap<String, ConversationAlertMode>>,
) -> Result<DesktopPreferencesDto, AppError> {
    if let Some(mins) = idle_lock_minutes {
        if !is_valid_idle_lock_minutes(mins) {
            return Err(AppError::new(
                "INVALID_PREFERENCE",
                "idle_lock_minutes must be one of 0, 5, 15, or 30.",
            ));
        }
    }

    let updated_prefs = {
        let _file_guard = state
            .preferences_file_lock
            .lock()
            .expect("preferences file lock");
        let mut prefs = state.preferences.lock().expect("preferences mutex");
        if let Some(np) = notification_privacy {
            prefs.notification_privacy = np;
        }
        if let Some(ctt) = close_to_tray {
            prefs.close_to_tray = ctt;
        }
        if let Some(lowl) = lock_on_windows_lock {
            prefs.lock_on_windows_lock = lowl;
        }
        if let Some(ilm) = idle_lock_minutes {
            prefs.idle_lock_minutes = ilm;
        }
        if let Some(nse) = notification_sound_enabled {
            prefs.notification_sound_enabled = nse;
        }
        save_preferences_to_path(&state.preferences_path, &prefs)
            .map_err(|_| AppError::new("IO_ERROR", "Failed to persist desktop preferences"))?;
        prefs.clone()
    };

    if let Some(modes_raw) = conversation_alert_modes {
        let mut parsed_modes = HashMap::with_capacity(modes_raw.len());
        let mut parsed_muted = Vec::new();
        for (raw_cid, mode) in modes_raw {
            let cid = Uuid::parse_str(raw_cid.trim())
                .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
            parsed_modes.insert(cid, mode);
            if mode == ConversationAlertMode::Muted {
                parsed_muted.push(cid);
            }
        }
        if let Ok(sess) = state.active_session() {
            state
                .mutate_session_for_user(sess.user_id, move |cur| {
                    cur.conversation_alert_modes = parsed_modes;
                    cur.muted_conversation_ids = parsed_muted;
                })
                .await?;
        }
    } else if let Some(muted_raw) = muted_conversation_ids {
        let mut parsed_muted = Vec::with_capacity(muted_raw.len());
        for raw in muted_raw {
            let cid = Uuid::parse_str(raw.trim())
                .map_err(|_| AppError::new("INVALID_ID", "Invalid muted conversation ID"))?;
            if !parsed_muted.contains(&cid) {
                parsed_muted.push(cid);
            }
        }
        if let Ok(sess) = state.active_session() {
            state
                .mutate_session_for_user(sess.user_id, move |cur| {
                    cur.muted_conversation_ids = parsed_muted.clone();
                    for (_, m) in cur.conversation_alert_modes.iter_mut() {
                        if *m == ConversationAlertMode::Muted {
                            *m = ConversationAlertMode::All;
                        }
                    }
                    for cid in parsed_muted {
                        cur.conversation_alert_modes.insert(cid, ConversationAlertMode::Muted);
                    }
                })
                .await?;
        }
    }

    Ok(DesktopPreferencesDto {
        notification_privacy: updated_prefs.notification_privacy,
        close_to_tray: updated_prefs.close_to_tray,
        lock_on_windows_lock: updated_prefs.lock_on_windows_lock,
        idle_lock_minutes: updated_prefs.idle_lock_minutes,
        notification_sound_enabled: updated_prefs.notification_sound_enabled,
    })
}

#[tauri::command]
pub async fn preferences_update<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, AppState>,
    notification_privacy: Option<NotificationPrivacyMode>,
    close_to_tray: Option<bool>,
    lock_on_windows_lock: Option<bool>,
    idle_lock_minutes: Option<u32>,
    notification_sound_enabled: Option<bool>,
    muted_conversation_ids: Option<Vec<String>>,
    conversation_alert_modes: Option<HashMap<String, ConversationAlertMode>>,
) -> Result<DesktopPreferencesDto, AppError> {
    let dto = preferences_update_core(
        &state,
        notification_privacy,
        close_to_tray,
        lock_on_windows_lock,
        idle_lock_minutes,
        notification_sound_enabled,
        muted_conversation_ids,
        conversation_alert_modes,
    )
    .await?;
    refresh_taskbar_badge(&app, &state).await;
    Ok(dto)
}

#[tauri::command]
pub fn window_set_theme<R: Runtime>(app: AppHandle<R>, dark: bool) {
    if let Some(window) = app.get_webview_window("main") {
        crate::platform::window::apply_window_frame_attributes(&window, dark);
    }
}

pub fn message_mentions_user(text: Option<&str>, username: &str) -> bool {
    let Some(body) = text else {
        return false;
    };
    let target = username.trim().to_ascii_lowercase();
    if target.is_empty() {
        return false;
    }
    let body_lower = body.to_ascii_lowercase();
    let bytes = body_lower.as_bytes();
    let needle = format!("@{target}");
    let mut start = 0usize;
    while let Some(rel) = body_lower[start..].find(&needle) {
        let idx = start + rel;
        let before_ok = idx == 0 || bytes[idx - 1].is_ascii_whitespace();
        let after_idx = idx + needle.len();
        let after_ok = after_idx >= bytes.len()
            || !(bytes[after_idx].is_ascii_alphanumeric() || bytes[after_idx] == b'_');
        if before_ok && after_ok {
            return true;
        }
        start = idx + 1;
    }
    false
}

pub fn should_notify_for_message(
    mode: ConversationAlertMode,
    is_locked: bool,
    is_focused: bool,
    sender_id: Uuid,
    current_user_id: Uuid,
    is_mention_or_reply: bool,
) -> bool {
    if sender_id == current_user_id || is_focused || mode == ConversationAlertMode::Muted {
        return false;
    }
    match mode {
        ConversationAlertMode::All => true,
        ConversationAlertMode::MentionsOnly => !is_locked && is_mention_or_reply,
        ConversationAlertMode::Muted => false,
    }
}

pub async fn refresh_taskbar_badge<R: Runtime>(app: &AppHandle<R>, state: &AppState) {
    if let Ok(sess) = state.ensure_active_session().await {
        if let Ok(total) = compute_total_unread(state, &sess).await {
            update_taskbar_unread_badge(app, total);
        }
    } else {
        update_taskbar_unread_badge(app, 0);
    }
}

pub fn schedule_taskbar_badge_refresh<R: Runtime>(app: AppHandle<R>) {
    let st = app.state::<AppState>();
    if st.badge_refresh_pending.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        let st = app.state::<AppState>();
        st.badge_refresh_pending.store(false, Ordering::SeqCst);
        refresh_taskbar_badge(&app, &st).await;
    });
}

pub fn should_dispatch_locked_sealed_notification(
    sender_id: Uuid,
    current_user_id: Uuid,
    is_focused: bool,
    is_muted: bool,
) -> bool {
    sender_id != current_user_id && !is_focused && !is_muted
}

pub fn connect_realtime_for_session<R: Runtime>(
    app: &AppHandle<R>,
    state: &AppState,
    sess: &DpapiProtectedSession,
) {
    state.realtime.set_user_online(sess.user_id, true);
    if let Some(cfg) = state.supabase.config.clone() {
        let app_handle = app.clone();
        let current_user = sess.user_id;
        let provider_app = app.clone();
        let token_provider: crate::supabase::realtime::TokenProvider = Arc::new(move || {
            let h = provider_app.clone();
            Box::pin(async move {
                let st = h.state::<AppState>();
                let sess = st.active_session().ok()?;
                if !jwt_is_expiring(&sess.supabase_access_token, 60) {
                    return Some(sess.supabase_access_token.clone());
                }
                if sess.is_locked {
                    let _guard = st.refresh_lock.lock().await;
                    let latest = st.active_session().ok()?;
                    if !jwt_is_expiring(&latest.supabase_access_token, 60) {
                        return Some(latest.supabase_access_token.clone());
                    }
                    let tokens = st
                        .supabase
                        .auth_refresh(&latest.supabase_refresh_token)
                        .await
                        .ok()?;
                    let new_access = tokens.access_token.clone();
                    let new_refresh = tokens.refresh_token;
                    let updated = st
                        .mutate_session_for_user(latest.user_id, move |cur| {
                            cur.supabase_access_token = new_access;
                            cur.supabase_refresh_token = new_refresh;
                        })
                        .await
                        .ok()??;
                    return Some(updated.supabase_access_token.clone());
                }
                st.ensure_active_session()
                    .await
                    .ok()
                    .map(|s| s.supabase_access_token.clone())
            })
        });
        state.realtime.connect_remote(
            cfg,
            sess.user_id,
            sess.supabase_access_token.clone(),
            Some(token_provider),
            move |val| {
                let event = val.get("event").and_then(|e| e.as_str()).unwrap_or("");
                if event == "realtime_connected" {
                    let app_clone = app_handle.clone();
                    tauri::async_runtime::spawn(async move {
                        let st = app_clone.state::<AppState>();
                        let _ = outbox::outbox_flush_core(&st, Some(&app_clone)).await;
                    });
                } else if event == "presence_state" || event == "presence_diff" {
                    let ids = app_handle
                        .state::<AppState>()
                        .realtime
                        .online_user_ids();
                    let _ = app_handle.emit(
                        "realtime:presence_changed",
                        serde_json::json!({ "online_user_ids": ids }),
                    );
                } else if event == "broadcast" {
                    if let Some(cid_s) = val
                        .pointer("/payload/payload/conversation_id")
                        .and_then(|v| v.as_str())
                    {
                        if let Ok(cid) = Uuid::parse_str(cid_s) {
                            let typing_users = app_handle
                                .state::<AppState>()
                                .realtime
                                .prune_and_get_typing(cid);
                            let _ = app_handle.emit(
                                "realtime:typing_changed",
                                serde_json::json!({
                                    "conversation_id": cid.to_string(),
                                    "typing_users": typing_users,
                                }),
                            );
                        }
                    }
                } else if event == "postgres_changes" {
                    let table = val
                        .pointer("/payload/data/table")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let app_clone = app_handle.clone();
                    match table {
                        "messages" => {
                            let is_insert = val
                                .pointer("/payload/data/type")
                                .and_then(|v| v.as_str())
                                == Some("INSERT");
                            let conv_id_opt = val
                                .pointer("/payload/data/record/conversation_id")
                                .and_then(|v| v.as_str())
                                .and_then(|s| Uuid::parse_str(s).ok());
                            let sender_opt = val
                                .pointer("/payload/data/record/sender_id")
                                .and_then(|v| v.as_str())
                                .and_then(|s| Uuid::parse_str(s).ok());
                            let msg_id_opt = val
                                .pointer("/payload/data/record/id")
                                .and_then(|v| v.as_str())
                                .and_then(|s| Uuid::parse_str(s).ok());

                            if is_insert && sender_opt == Some(current_user) {
                                if let Some(mid) = msg_id_opt {
                                    let st = app_handle.state::<AppState>();
                                    let mut guard = st.recent_sent_ids.lock().expect("recent_sent_ids");
                                    if let Some(sent_at) = guard.get(&mid).copied() {
                                        guard.pop(&mid);
                                        if sent_at.elapsed() < std::time::Duration::from_secs(15) {
                                            return;
                                        }
                                    }
                                }
                            }

                            tauri::async_runtime::spawn(async move {
                                let st = app_clone.state::<AppState>();
                                if let Ok(sess) = st.active_session() {
                                    if sess.is_locked {
                                        if is_insert {
                                            if let (Some(cid), Some(sid)) =
                                                (conv_id_opt, sender_opt)
                                            {
                                                let is_focused = app_clone
                                                    .get_webview_window("main")
                                                    .and_then(|w| w.is_focused().ok())
                                                    .unwrap_or(false);
                                                let mode = sess
                                                    .conversation_alert_modes
                                                    .get(&cid)
                                                    .copied()
                                                    .unwrap_or_else(|| {
                                                        if sess.muted_conversation_ids.contains(&cid) {
                                                            ConversationAlertMode::Muted
                                                        } else {
                                                            ConversationAlertMode::All
                                                        }
                                                    });
                                                if should_notify_for_message(
                                                    mode,
                                                    true,
                                                    is_focused,
                                                    sid,
                                                    current_user,
                                                    false,
                                                ) {
                                                    dispatch_message_notification(
                                                        &app_clone,
                                                        cid,
                                                        "",
                                                        "",
                                                        NotificationPrivacyMode::Sealed,
                                                        true,
                                                        &st.toast_conversations,
                                                    );
                                                    let sound_on = st
                                                        .preferences
                                                        .lock()
                                                        .expect("preferences mutex")
                                                        .notification_sound_enabled;
                                                    if sound_on {
                                                        let _ = app_clone.emit(
                                                            "notification:play_sound",
                                                            serde_json::json!({ "conversation_id": cid.to_string() }),
                                                        );
                                                    }
                                                }
                                            }
                                        }
                                        return;
                                    }
                                }
                                schedule_taskbar_badge_refresh(app_clone.clone());

                                if let (Some(cid), Some(mid), Some(sid)) =
                                    (conv_id_opt, msg_id_opt, sender_opt)
                                {
                                    if let Ok(dto) = messages::fetch_and_decrypt_single_message(
                                        &st, cid, mid,
                                    )
                                    .await
                                    {
                                        let _ = app_clone.emit("realtime:message_upsert", &dto);
                                        if sid != current_user && !dto.is_removed {
                                            let is_focused = app_clone
                                                .get_webview_window("main")
                                                .and_then(|w| w.is_focused().ok())
                                                .unwrap_or(false);
                                            if !is_focused {
                                                let (mode, is_locked, my_username) = st
                                                    .active_session()
                                                    .map(|s| {
                                                        let m = s
                                                            .conversation_alert_modes
                                                            .get(&cid)
                                                            .copied()
                                                            .unwrap_or_else(|| {
                                                                if s.muted_conversation_ids.contains(&cid) {
                                                                    ConversationAlertMode::Muted
                                                                } else {
                                                                    ConversationAlertMode::All
                                                                }
                                                            });
                                                        (m, s.is_locked, s.username.clone())
                                                    })
                                                    .unwrap_or((ConversationAlertMode::All, false, String::new()));
                                                let is_mention_or_reply =
                                                    message_mentions_user(dto.text.as_deref(), &my_username)
                                                        || dto
                                                            .reply_to
                                                            .as_ref()
                                                            .is_some_and(|r| r.sender_id == current_user.to_string());
                                                if should_notify_for_message(
                                                    mode,
                                                    is_locked,
                                                    is_focused,
                                                    sid,
                                                    current_user,
                                                    is_mention_or_reply,
                                                ) {
                                                    let (privacy, sound_on) = {
                                                        let p = st.preferences.lock().expect("preferences mutex");
                                                        (p.notification_privacy, p.notification_sound_enabled)
                                                    };
                                                    let preview = dto
                                                        .text
                                                        .as_deref()
                                                        .unwrap_or("Sent an encrypted attachment");
                                                    dispatch_message_notification(
                                                        &app_clone,
                                                        cid,
                                                        &dto.sender_display_name,
                                                        preview,
                                                        privacy,
                                                        is_locked,
                                                        &st.toast_conversations,
                                                    );
                                                    if sound_on {
                                                        let _ = app_clone.emit(
                                                            "notification:play_sound",
                                                            serde_json::json!({ "conversation_id": cid.to_string() }),
                                                        );
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            });
                        }
                        "message_reads" => {
                            let conv_id_opt = val
                                .pointer("/payload/data/record/conversation_id")
                                .and_then(|v| v.as_str())
                                .and_then(|s| Uuid::parse_str(s).ok());
                            let msg_id_opt = val
                                .pointer("/payload/data/record/message_id")
                                .and_then(|v| v.as_str())
                                .and_then(|s| Uuid::parse_str(s).ok());
                            schedule_taskbar_badge_refresh(app_clone.clone());
                            if let (Some(cid), Some(mid)) = (conv_id_opt, msg_id_opt) {
                                let st = app_clone.state::<AppState>();
                                st.pending_seen_batch
                                    .lock()
                                    .expect("pending_seen_batch")
                                    .insert((cid, mid));
                                if !st.seen_batch_scheduled.swap(true, Ordering::SeqCst) {
                                    tauri::async_runtime::spawn(async move {
                                        tokio::time::sleep(std::time::Duration::from_millis(100))
                                            .await;
                                        let st = app_clone.state::<AppState>();
                                        st.seen_batch_scheduled.store(false, Ordering::SeqCst);
                                        let items: Vec<(Uuid, Uuid)> = {
                                            let mut guard = st
                                                .pending_seen_batch
                                                .lock()
                                                .expect("pending_seen_batch");
                                            guard.drain().collect()
                                        };
                                        let mut by_conv: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
                                        for (c, m) in items {
                                            by_conv.entry(c).or_default().push(m);
                                        }
                                        for (c, mids) in by_conv {
                                            if let Ok(seen_map) =
                                                messages::get_seen_receipts_for_messages(
                                                    &st, c, &mids,
                                                )
                                                .await
                                            {
                                                for m in mids {
                                                    let seen_by =
                                                        seen_map.get(&m).cloned().unwrap_or_default();
                                                    let _ = app_clone.emit(
                                                        "realtime:message_seen",
                                                        serde_json::json!({
                                                            "conversation_id": c.to_string(),
                                                            "message_id": m.to_string(),
                                                            "seen_by": seen_by,
                                                        }),
                                                    );
                                                }
                                            }
                                        }
                                    });
                                }
                            }
                        }
                        "pinned_messages" => {
                            let conv_id_opt = val
                                .pointer("/payload/data/record/conversation_id")
                                .or_else(|| val.pointer("/payload/data/old_record/conversation_id"))
                                .and_then(|v| v.as_str())
                                .and_then(|s| Uuid::parse_str(s).ok());
                            let msg_id_opt = val
                                .pointer("/payload/data/record/message_id")
                                .or_else(|| val.pointer("/payload/data/old_record/message_id"))
                                .and_then(|v| v.as_str())
                                .and_then(|s| Uuid::parse_str(s).ok());
                            if let Some(cid) = conv_id_opt {
                                let _ = app_clone.emit(
                                    "realtime:pins_changed",
                                    serde_json::json!({ "conversation_id": cid.to_string() }),
                                );
                                if let Some(mid) = msg_id_opt {
                                    tauri::async_runtime::spawn(async move {
                                        let st = app_clone.state::<AppState>();
                                        if let Ok(dto) = messages::fetch_and_decrypt_single_message(
                                            &st, cid, mid,
                                        )
                                        .await
                                        {
                                            let _ = app_clone.emit("realtime:message_upsert", &dto);
                                        }
                                    });
                                }
                            }
                        }
                        "message_reactions" => {
                            let conv_id_opt = val
                                .pointer("/payload/data/record/conversation_id")
                                .or_else(|| val.pointer("/payload/data/old_record/conversation_id"))
                                .and_then(|v| v.as_str())
                                .and_then(|s| Uuid::parse_str(s).ok());
                            let msg_id_opt = val
                                .pointer("/payload/data/record/message_id")
                                .or_else(|| val.pointer("/payload/data/old_record/message_id"))
                                .and_then(|v| v.as_str())
                                .and_then(|s| Uuid::parse_str(s).ok());
                            if let (Some(cid), Some(mid)) = (conv_id_opt, msg_id_opt) {
                                tauri::async_runtime::spawn(async move {
                                    let st = app_clone.state::<AppState>();
                                    let Ok(sess) = st.active_session() else {
                                        return;
                                    };
                                    if sess.is_locked {
                                        return;
                                    }
                                    if let Ok(reactions) =
                                        messages::hydrate_reactions_for_message(&st, &sess, cid, mid)
                                            .await
                                    {
                                        let _ = app_clone.emit(
                                            "realtime:reactions_changed",
                                            serde_json::json!({
                                                "conversation_id": cid.to_string(),
                                                "message_id": mid.to_string(),
                                                "reactions": reactions,
                                            }),
                                        );
                                    }
                                });
                            }
                        }
                        "conversations" | "conversation_members" => {
                            let conv_id_opt = val
                                .pointer("/payload/data/record/conversation_id")
                                .or_else(|| val.pointer("/payload/data/record/id"))
                                .and_then(|v| v.as_str())
                                .and_then(|s| Uuid::parse_str(s).ok());
                            tauri::async_runtime::spawn(async move {
                                let st = app_clone.state::<AppState>();
                                if let Some(cid) = conv_id_opt {
                                    if let Ok(conv) =
                                        conversations::load_conversation_dto(&st, cid).await
                                    {
                                        let _ =
                                            app_clone.emit("realtime:conversation_updated", &conv);
                                    }
                                }
                            });
                        }
                        "contacts" | "contact_requests" | "blocked_users" => {
                            let _ = app_clone.emit("realtime:contact_added", serde_json::json!({}));
                        }
                        _ => {}
                    }
                }
            },
        );
    }
}

use tauri::Manager;
