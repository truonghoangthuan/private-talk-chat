use base64::{engine::general_purpose::STANDARD as B64, Engine};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    BlockedUserRow, ContactRequestRow, ConversationMemberKeyRow, ConversationMemberRow,
    ConversationRow, LocalLoopbackStore, MessageReactionRow, MessageReadRow, MessageRow,
    PinnedMessageRow, ProfileKeyBackupRow, ProfileRow, SupabaseClient, SupabaseError,
};

fn is_blocked_between(store: &LocalLoopbackStore, a: Uuid, b: Uuid) -> bool {
    store
        .blocked_users
        .iter()
        .any(|row| (row.blocker_id == a && row.blocked_id == b) || (row.blocker_id == b && row.blocked_id == a))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WrappedKeyRpcItem {
    pub recipient_id: Uuid,
    pub ephemeral_pub_key_b64: String,
    pub nonce_b64: String,
    pub wrapped_key_b64: String,
    pub signature_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RemoteProfileDto {
    id: Uuid,
    username: String,
    display_name: String,
    avatar_path: Option<String>,
    public_enc_key: String,
    public_sign_key: String,
    created_at: chrono::DateTime<Utc>,
    updated_at: chrono::DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RemoteProfileKeyBackupDto {
    id: Uuid,
    wrapped_priv_keys: String,
    kdf_salt: String,
    updated_at: chrono::DateTime<Utc>,
}

fn pg_bytea_to_vec(hex_or_b64: &str) -> Result<Vec<u8>, SupabaseError> {
    if let Some(stripped) = hex_or_b64.strip_prefix("\\x") {
        hex::decode(stripped).map_err(|_| SupabaseError::InvalidResponse)
    } else {
        B64.decode(hex_or_b64).map_err(|_| SupabaseError::InvalidResponse)
    }
}

fn vec_to_pg_bytea(bytes: &[u8]) -> String {
    format!("\\x{}", hex::encode(bytes))
}

impl TryFrom<RemoteProfileDto> for ProfileRow {
    type Error = SupabaseError;

    fn try_from(value: RemoteProfileDto) -> Result<Self, Self::Error> {
        Ok(Self {
            id: value.id,
            username: value.username,
            display_name: value.display_name,
            avatar_path: value.avatar_path,
            public_enc_key: pg_bytea_to_vec(&value.public_enc_key)?,
            public_sign_key: pg_bytea_to_vec(&value.public_sign_key)?,
            created_at: value.created_at,
            updated_at: value.updated_at,
        })
    }
}

impl TryFrom<RemoteProfileKeyBackupDto> for ProfileKeyBackupRow {
    type Error = SupabaseError;

    fn try_from(value: RemoteProfileKeyBackupDto) -> Result<Self, Self::Error> {
        Ok(Self {
            id: value.id,
            wrapped_priv_keys: pg_bytea_to_vec(&value.wrapped_priv_keys)?,
            kdf_salt: pg_bytea_to_vec(&value.kdf_salt)?,
            updated_at: value.updated_at,
            recovery_wrapped_priv_keys: None,
            recovery_kdf_salt: None,
            recovery_auth_hash: None,
            recovery_updated_at: None,
            recovery_failed_attempts: 0,
            recovery_locked_until: None,
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RemoteMessageDto {
    id: Uuid,
    conversation_id: Uuid,
    sender_id: Uuid,
    epoch: i32,
    nonce: Option<String>,
    ciphertext: Option<String>,
    signature: Option<String>,
    media_object_path: Option<String>,
    is_edited: bool,
    edited_at: Option<chrono::DateTime<Utc>>,
    is_removed: bool,
    removed_at: Option<chrono::DateTime<Utc>>,
    created_at: chrono::DateTime<Utc>,
}

impl TryFrom<RemoteMessageDto> for MessageRow {
    type Error = SupabaseError;

    fn try_from(v: RemoteMessageDto) -> Result<Self, Self::Error> {
        Ok(Self {
            id: v.id,
            conversation_id: v.conversation_id,
            sender_id: v.sender_id,
            epoch: v.epoch,
            nonce: v.nonce.as_deref().map(pg_bytea_to_vec).transpose()?,
            ciphertext: v.ciphertext.as_deref().map(pg_bytea_to_vec).transpose()?,
            signature: v.signature.as_deref().map(pg_bytea_to_vec).transpose()?,
            media_object_path: v.media_object_path,
            is_edited: v.is_edited,
            edited_at: v.edited_at,
            is_removed: v.is_removed,
            removed_at: v.removed_at,
            created_at: v.created_at,
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RemoteKeyDto {
    conversation_id: Uuid,
    epoch: i32,
    recipient_id: Uuid,
    distributor_id: Uuid,
    ephemeral_pub_key: String,
    nonce: String,
    wrapped_key: String,
    signature: String,
    created_at: chrono::DateTime<Utc>,
}

impl TryFrom<RemoteKeyDto> for ConversationMemberKeyRow {
    type Error = SupabaseError;

    fn try_from(v: RemoteKeyDto) -> Result<Self, Self::Error> {
        Ok(Self {
            conversation_id: v.conversation_id,
            epoch: v.epoch,
            recipient_id: v.recipient_id,
            distributor_id: v.distributor_id,
            ephemeral_pub_key: pg_bytea_to_vec(&v.ephemeral_pub_key)?,
            nonce: pg_bytea_to_vec(&v.nonce)?,
            wrapped_key: pg_bytea_to_vec(&v.wrapped_key)?,
            signature: pg_bytea_to_vec(&v.signature)?,
            created_at: v.created_at,
        })
    }
}

fn is_auth_error(status: u16, body: &str) -> bool {
    status == 401
        || body.contains("PGRST303")
        || body.contains("JWT expired")
        || body.contains("NOT_AUTHENTICATED")
}

impl SupabaseClient {
    pub async fn insert_profile(
        &self,
        access_token: &str,
        profile: &ProfileRow,
    ) -> Result<(), SupabaseError> {
        if let Some(cfg) = &self.config {
            let body = serde_json::json!({
                "id": profile.id,
                "username": profile.username,
                "display_name": profile.display_name,
                "avatar_path": profile.avatar_path,
                "public_enc_key": vec_to_pg_bytea(&profile.public_enc_key),
                "public_sign_key": vec_to_pg_bytea(&profile.public_sign_key),
            });
            let resp = self
                .http
                .post(format!("{}/rest/v1/profiles", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&body)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                return Err(SupabaseError::Conflict("profile creation failed"));
            }
            return Ok(());
        }

        let mut store = self.local_store.lock().expect("local store lock");
        store.profiles.insert(profile.id, profile.clone());
        Ok(())
    }

    pub async fn insert_profile_key_backup(
        &self,
        access_token: &str,
        backup: &ProfileKeyBackupRow,
    ) -> Result<(), SupabaseError> {
        if let Some(cfg) = &self.config {
            let body = serde_json::json!({
                "id": backup.id,
                "wrapped_priv_keys": vec_to_pg_bytea(&backup.wrapped_priv_keys),
                "kdf_salt": vec_to_pg_bytea(&backup.kdf_salt),
            });
            let resp = self
                .http
                .post(format!("{}/rest/v1/profile_key_backups", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&body)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                return Err(SupabaseError::Conflict("key backup creation failed"));
            }
            return Ok(());
        }

        let mut store = self.local_store.lock().expect("local store lock");
        store.profile_key_backups.insert(backup.id, backup.clone());
        Ok(())
    }

    pub async fn get_profile_key_backup(
        &self,
        access_token: &str,
        user_id: Uuid,
    ) -> Result<ProfileKeyBackupRow, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .get(format!(
                    "{}/rest/v1/profile_key_backups?id=eq.{}",
                    cfg.url, user_id
                ))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected(
                        "session expired, please log in again",
                    ));
                }
                return Err(SupabaseError::NotFound("key backup"));
            }
            let mut rows: Vec<RemoteProfileKeyBackupDto> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            let row = rows.pop().ok_or(SupabaseError::NotFound("key backup"))?;
            return row.try_into();
        }

        let store = self.local_store.lock().expect("local store lock");
        store
            .profile_key_backups
            .get(&user_id)
            .cloned()
            .ok_or(SupabaseError::NotFound("key backup"))
    }

    pub async fn update_profile_key_backup(
        &self,
        access_token: &str,
        user_id: Uuid,
        wrapped_priv_keys: &[u8],
        kdf_salt: &[u8],
    ) -> Result<(), SupabaseError> {
        if let Some(cfg) = &self.config {
            let body = serde_json::json!({
                "wrapped_priv_keys": vec_to_pg_bytea(wrapped_priv_keys),
                "kdf_salt": vec_to_pg_bytea(kdf_salt),
                "updated_at": Utc::now(),
            });
            let resp = self
                .http
                .patch(format!(
                    "{}/rest/v1/profile_key_backups?id=eq.{}",
                    cfg.url, user_id
                ))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&body)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected("session expired"));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            return Ok(());
        }

        let mut store = self.local_store.lock().expect("local store lock");
        let row = store
            .profile_key_backups
            .get_mut(&user_id)
            .ok_or(SupabaseError::NotFound("key backup"))?;
        row.wrapped_priv_keys = wrapped_priv_keys.to_vec();
        row.kdf_salt = kdf_salt.to_vec();
        row.updated_at = Utc::now();
        Ok(())
    }

    pub async fn rpc_set_recovery_key_backup(
        &self,
        access_token: &str,
        user_id: Uuid,
        recovery_wrapped_priv_keys: &[u8],
        recovery_kdf_salt: &[u8],
        recovery_auth_token: &str,
    ) -> Result<chrono::DateTime<Utc>, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/set_recovery_key_backup", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({
                    "p_recovery_wrapped_priv_keys": vec_to_pg_bytea(recovery_wrapped_priv_keys),
                    "p_recovery_kdf_salt": vec_to_pg_bytea(recovery_kdf_salt),
                    "p_recovery_auth_token": recovery_auth_token,
                }))
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected("session expired"));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            let ts: chrono::DateTime<Utc> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return Ok(ts);
        }

        let mut store = self.local_store.lock().expect("local store lock");
        let row = store
            .profile_key_backups
            .get_mut(&user_id)
            .ok_or(SupabaseError::NotFound("key backup"))?;
        let now = Utc::now();
        row.recovery_wrapped_priv_keys = Some(recovery_wrapped_priv_keys.to_vec());
        row.recovery_kdf_salt = Some(recovery_kdf_salt.to_vec());
        row.recovery_auth_hash = Some(recovery_auth_token.to_string());
        row.recovery_updated_at = Some(now);
        row.recovery_failed_attempts = 0;
        row.recovery_locked_until = None;
        Ok(now)
    }

    pub async fn rpc_get_recovery_key_status(
        &self,
        access_token: &str,
        user_id: Uuid,
    ) -> Result<(bool, Option<chrono::DateTime<Utc>>), SupabaseError> {
        if let Some(cfg) = &self.config {
            #[derive(Deserialize)]
            struct StatusRow {
                has_recovery_key: bool,
                updated_at: Option<chrono::DateTime<Utc>>,
            }
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/get_recovery_key_status", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({}))
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected("session expired"));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            let mut rows: Vec<StatusRow> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return Ok(rows
                .pop()
                .map(|r| (r.has_recovery_key, r.updated_at))
                .unwrap_or((false, None)));
        }

        let store = self.local_store.lock().expect("local store lock");
        Ok(store
            .profile_key_backups
            .get(&user_id)
            .map(|r| {
                (
                    r.recovery_auth_hash.is_some() && r.recovery_wrapped_priv_keys.is_some(),
                    r.recovery_updated_at,
                )
            })
            .unwrap_or((false, None)))
    }

    pub async fn rpc_fetch_recovery_backup(
        &self,
        username: &str,
        recovery_auth_token: &str,
    ) -> Result<(Uuid, Vec<u8>, Vec<u8>), SupabaseError> {
        if let Some(cfg) = &self.config {
            #[derive(Deserialize)]
            struct FetchRow {
                user_id: Uuid,
                recovery_wrapped_priv_keys: String,
                recovery_kdf_salt: String,
            }
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/fetch_recovery_backup", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(&cfg.anon_key)
                .json(&serde_json::json!({
                    "p_username": username,
                    "p_recovery_auth_token": recovery_auth_token,
                }))
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let text = resp.text().await.unwrap_or_default();
                if text.contains("RECOVERY_RATE_LIMITED") {
                    return Err(SupabaseError::Forbidden("recovery rate limited"));
                }
                return Err(SupabaseError::AuthRejected("invalid recovery key"));
            }
            let mut rows: Vec<FetchRow> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            let row = rows
                .pop()
                .ok_or(SupabaseError::AuthRejected("invalid recovery key"))?;
            return Ok((
                row.user_id,
                pg_bytea_to_vec(&row.recovery_wrapped_priv_keys)?,
                pg_bytea_to_vec(&row.recovery_kdf_salt)?,
            ));
        }

        let mut store = self.local_store.lock().expect("local store lock");
        let norm = username.trim().to_ascii_lowercase();
        let Some(target_id) = store
            .profiles
            .values()
            .find(|p| p.username.trim().to_ascii_lowercase() == norm)
            .map(|p| p.id)
        else {
            return Err(SupabaseError::AuthRejected("invalid recovery key"));
        };
        let Some(row) = store.profile_key_backups.get_mut(&target_id) else {
            return Err(SupabaseError::AuthRejected("invalid recovery key"));
        };
        if row
            .recovery_locked_until
            .is_some_and(|until| until > Utc::now())
        {
            return Err(SupabaseError::Forbidden("recovery rate limited"));
        }
        let (Some(hash), Some(wrapped), Some(salt)) = (
            row.recovery_auth_hash.clone(),
            row.recovery_wrapped_priv_keys.clone(),
            row.recovery_kdf_salt.clone(),
        ) else {
            return Err(SupabaseError::AuthRejected("invalid recovery key"));
        };
        if &hash != recovery_auth_token {
            row.recovery_failed_attempts += 1;
            if row.recovery_failed_attempts >= 5 {
                row.recovery_locked_until = Some(Utc::now() + chrono::Duration::minutes(15));
            }
            return Err(SupabaseError::AuthRejected("invalid recovery key"));
        }
        Ok((target_id, wrapped.clone(), salt.clone()))
    }

    pub async fn rpc_complete_account_recovery(
        &self,
        username: &str,
        recovery_auth_token: &str,
        new_auth_password: &str,
        new_wrapped_priv_keys: &[u8],
        new_kdf_salt: &[u8],
    ) -> Result<Uuid, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/complete_account_recovery", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(&cfg.anon_key)
                .json(&serde_json::json!({
                    "p_username": username,
                    "p_recovery_auth_token": recovery_auth_token,
                    "p_new_auth_password": new_auth_password,
                    "p_new_wrapped_priv_keys": vec_to_pg_bytea(new_wrapped_priv_keys),
                    "p_new_kdf_salt": vec_to_pg_bytea(new_kdf_salt),
                }))
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let text = resp.text().await.unwrap_or_default();
                if text.contains("RECOVERY_RATE_LIMITED") {
                    return Err(SupabaseError::Forbidden("recovery rate limited"));
                }
                return Err(SupabaseError::AuthRejected("invalid recovery key"));
            }
            let uid: Uuid = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return Ok(uid);
        }

        let mut store = self.local_store.lock().expect("local store lock");
        let norm = username.trim().to_ascii_lowercase();
        let Some(target_id) = store
            .profiles
            .values()
            .find(|p| p.username.trim().to_ascii_lowercase() == norm)
            .map(|p| p.id)
        else {
            return Err(SupabaseError::AuthRejected("invalid recovery key"));
        };
        {
            let Some(row) = store.profile_key_backups.get_mut(&target_id) else {
                return Err(SupabaseError::AuthRejected("invalid recovery key"));
            };
            if row
                .recovery_locked_until
                .is_some_and(|until| until > Utc::now())
            {
                return Err(SupabaseError::Forbidden("recovery rate limited"));
            }
            if row.recovery_auth_hash.as_deref() != Some(recovery_auth_token) {
                row.recovery_failed_attempts += 1;
                if row.recovery_failed_attempts >= 5 {
                    row.recovery_locked_until = Some(Utc::now() + chrono::Duration::minutes(15));
                }
                return Err(SupabaseError::AuthRejected("invalid recovery key"));
            }
            row.wrapped_priv_keys = new_wrapped_priv_keys.to_vec();
            row.kdf_salt = new_kdf_salt.to_vec();
            row.recovery_failed_attempts = 0;
            row.recovery_locked_until = None;
            row.updated_at = Utc::now();
        }
        store
            .auth_passwords
            .insert(norm, (target_id, new_auth_password.to_string()));
        Ok(target_id)
    }

    pub async fn get_profile(
        &self,
        access_token: &str,
        user_id: Uuid,
    ) -> Result<ProfileRow, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .get(format!("{}/rest/v1/profiles?id=eq.{}", cfg.url, user_id))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected(
                        "session expired, please log in again",
                    ));
                }
                return Err(SupabaseError::NotFound("profile"));
            }
            let mut rows: Vec<RemoteProfileDto> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            let row = rows.pop().ok_or(SupabaseError::NotFound("profile"))?;
            return row.try_into();
        }

        let store = self.local_store.lock().expect("local store lock");
        store
            .profiles
            .get(&user_id)
            .cloned()
            .ok_or(SupabaseError::NotFound("profile"))
    }

    pub async fn update_profile(
        &self,
        access_token: &str,
        user_id: Uuid,
        display_name: Option<&str>,
        avatar_path: Option<&str>,
    ) -> Result<ProfileRow, SupabaseError> {
        if let Some(cfg) = &self.config {
            let mut patch = serde_json::Map::new();
            if let Some(dn) = display_name {
                patch.insert("display_name".into(), serde_json::json!(dn));
            }
            if let Some(ap) = avatar_path {
                patch.insert("avatar_path".into(), serde_json::json!(ap));
            }
            patch.insert("updated_at".into(), serde_json::json!(Utc::now()));

            let resp = self
                .http
                .patch(format!("{}/rest/v1/profiles?id=eq.{}", cfg.url, user_id))
                .header("apikey", &cfg.anon_key)
                .header("Prefer", "return=representation")
                .bearer_auth(access_token)
                .json(&patch)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                return Err(SupabaseError::InvalidResponse);
            }
            let mut rows: Vec<RemoteProfileDto> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            let row = rows.pop().ok_or(SupabaseError::NotFound("profile"))?;
            return row.try_into();
        }

        let mut store = self.local_store.lock().expect("local store lock");
        let prof = store
            .profiles
            .get_mut(&user_id)
            .ok_or(SupabaseError::NotFound("profile"))?;
        if let Some(dn) = display_name {
            prof.display_name = dn.to_string();
        }
        if let Some(ap) = avatar_path {
            prof.avatar_path = Some(ap.to_string());
        }
        prof.updated_at = Utc::now();
        Ok(prof.clone())
    }

    pub async fn rpc_send_contact_request(
        &self,
        access_token: &str,
        caller_id: Uuid,
        target_username: &str,
    ) -> Result<(bool, ProfileRow), SupabaseError> {
        if let Some(cfg) = &self.config {
            #[derive(Deserialize)]
            struct SendContactResp {
                status: String,
                profile: RemoteProfileDto,
            }
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/send_contact_request", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({ "target_username": target_username }))
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if resp.status().as_u16() == 404 {
                return Err(SupabaseError::NotFound("No user found"));
            }
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected(
                        "session expired, please log in again",
                    ));
                }
                if text.contains("USER_NOT_FOUND") {
                    return Err(SupabaseError::NotFound("No user found"));
                }
                if text.contains("CANNOT_ADD_SELF") {
                    return Err(SupabaseError::Conflict("cannot add yourself as a contact"));
                }
                if text.contains("CONTACT_BLOCKED") || status == 403 {
                    return Err(SupabaseError::Forbidden("cannot send contact request"));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            let dto: SendContactResp = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            let accepted = dto.status == "accepted";
            let profile: ProfileRow = dto.profile.try_into()?;
            return Ok((accepted, profile));
        }

        let mut store = self.local_store.lock().expect("local store lock");
        let normalized = target_username.trim().to_ascii_lowercase();
        let target = store
            .profiles
            .values()
            .find(|p| p.username.to_ascii_lowercase() == normalized)
            .cloned()
            .ok_or(SupabaseError::NotFound("No user found"))?;

        if target.id == caller_id {
            return Err(SupabaseError::Conflict("cannot add yourself as a contact"));
        }
        if is_blocked_between(&store, caller_id, target.id) {
            return Err(SupabaseError::Forbidden("cannot send contact request"));
        }

        if store
            .contacts
            .get(&caller_id)
            .is_some_and(|list| list.contains(&target.id))
        {
            return Ok((true, target));
        }

        let has_reverse = store
            .contact_requests
            .iter()
            .any(|r| r.requester_id == target.id && r.recipient_id == caller_id);
        if has_reverse {
            store.contact_requests.retain(|r| {
                !((r.requester_id == target.id && r.recipient_id == caller_id)
                    || (r.requester_id == caller_id && r.recipient_id == target.id))
            });
            let entry_a = store.contacts.entry(caller_id).or_default();
            if !entry_a.contains(&target.id) {
                entry_a.push(target.id);
            }
            let entry_b = store.contacts.entry(target.id).or_default();
            if !entry_b.contains(&caller_id) {
                entry_b.push(caller_id);
            }
            return Ok((true, target));
        }

        if !store
            .contact_requests
            .iter()
            .any(|r| r.requester_id == caller_id && r.recipient_id == target.id)
        {
            store.contact_requests.push(ContactRequestRow {
                requester_id: caller_id,
                recipient_id: target.id,
                created_at: Utc::now(),
            });
        }
        Ok((false, target))
    }

    pub async fn rpc_respond_contact_request(
        &self,
        access_token: &str,
        caller_id: Uuid,
        requester_id: Uuid,
        accept: bool,
    ) -> Result<(), SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/respond_contact_request", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({
                    "p_requester_id": requester_id,
                    "p_action": if accept { "accept" } else { "decline" },
                }))
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected(
                        "session expired, please log in again",
                    ));
                }
                if text.contains("REQUEST_NOT_FOUND") || status == 404 {
                    return Err(SupabaseError::NotFound("contact request not found"));
                }
                if text.contains("CONTACT_BLOCKED") || status == 403 {
                    return Err(SupabaseError::Forbidden("cannot accept contact request"));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            return Ok(());
        }

        let mut store = self.local_store.lock().expect("local store lock");
        let exists = store
            .contact_requests
            .iter()
            .any(|r| r.requester_id == requester_id && r.recipient_id == caller_id);
        if !exists {
            return Err(SupabaseError::NotFound("contact request not found"));
        }
        store.contact_requests.retain(|r| {
            !((r.requester_id == requester_id && r.recipient_id == caller_id)
                || (r.requester_id == caller_id && r.recipient_id == requester_id))
        });
        if accept {
            if is_blocked_between(&store, caller_id, requester_id) {
                return Err(SupabaseError::Forbidden("cannot accept contact request"));
            }
            let entry_a = store.contacts.entry(caller_id).or_default();
            if !entry_a.contains(&requester_id) {
                entry_a.push(requester_id);
            }
            let entry_b = store.contacts.entry(requester_id).or_default();
            if !entry_b.contains(&caller_id) {
                entry_b.push(caller_id);
            }
        }
        Ok(())
    }

    pub async fn rpc_cancel_contact_request(
        &self,
        access_token: &str,
        caller_id: Uuid,
        recipient_id: Uuid,
    ) -> Result<(), SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/cancel_contact_request", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({
                    "p_recipient_id": recipient_id,
                }))
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected(
                        "session expired, please log in again",
                    ));
                }
                if text.contains("REQUEST_NOT_FOUND") || status == 404 {
                    return Err(SupabaseError::NotFound("contact request not found"));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            return Ok(());
        }

        let mut store = self.local_store.lock().expect("local store lock");
        let before = store.contact_requests.len();
        store
            .contact_requests
            .retain(|r| !(r.requester_id == caller_id && r.recipient_id == recipient_id));
        if store.contact_requests.len() == before {
            return Err(SupabaseError::NotFound("contact request not found"));
        }
        Ok(())
    }

    pub async fn rpc_remove_contact(
        &self,
        access_token: &str,
        caller_id: Uuid,
        contact_id: Uuid,
    ) -> Result<(), SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/remove_contact", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({ "p_contact_id": contact_id }))
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected(
                        "session expired, please log in again",
                    ));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            return Ok(());
        }

        let mut store = self.local_store.lock().expect("local store lock");
        if let Some(list) = store.contacts.get_mut(&caller_id) {
            list.retain(|id| *id != contact_id);
        }
        if let Some(list) = store.contacts.get_mut(&contact_id) {
            list.retain(|id| *id != caller_id);
        }
        store.contact_requests.retain(|r| {
            !((r.requester_id == caller_id && r.recipient_id == contact_id)
                || (r.requester_id == contact_id && r.recipient_id == caller_id))
        });
        Ok(())
    }

    pub async fn rpc_block_user(
        &self,
        access_token: &str,
        caller_id: Uuid,
        target_user_id: Uuid,
    ) -> Result<(), SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/block_user", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({ "p_target_user_id": target_user_id }))
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected(
                        "session expired, please log in again",
                    ));
                }
                if text.contains("CANNOT_BLOCK_SELF") {
                    return Err(SupabaseError::Conflict("cannot block yourself"));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            return Ok(());
        }

        if target_user_id == caller_id {
            return Err(SupabaseError::Conflict("cannot block yourself"));
        }
        let mut store = self.local_store.lock().expect("local store lock");
        if !store
            .blocked_users
            .iter()
            .any(|b| b.blocker_id == caller_id && b.blocked_id == target_user_id)
        {
            store.blocked_users.push(BlockedUserRow {
                blocker_id: caller_id,
                blocked_id: target_user_id,
                created_at: Utc::now(),
            });
        }
        if let Some(list) = store.contacts.get_mut(&caller_id) {
            list.retain(|id| *id != target_user_id);
        }
        if let Some(list) = store.contacts.get_mut(&target_user_id) {
            list.retain(|id| *id != caller_id);
        }
        store.contact_requests.retain(|r| {
            !((r.requester_id == caller_id && r.recipient_id == target_user_id)
                || (r.requester_id == target_user_id && r.recipient_id == caller_id))
        });
        Ok(())
    }

    pub async fn rpc_unblock_user(
        &self,
        access_token: &str,
        caller_id: Uuid,
        target_user_id: Uuid,
    ) -> Result<(), SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/unblock_user", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({ "p_target_user_id": target_user_id }))
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected(
                        "session expired, please log in again",
                    ));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            return Ok(());
        }

        let mut store = self.local_store.lock().expect("local store lock");
        store
            .blocked_users
            .retain(|b| !(b.blocker_id == caller_id && b.blocked_id == target_user_id));
        Ok(())
    }

    pub async fn list_contact_requests(
        &self,
        access_token: &str,
        caller_id: Uuid,
    ) -> Result<Vec<ContactRequestRow>, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .get(format!(
                    "{}/rest/v1/contact_requests?or=(requester_id.eq.{},recipient_id.eq.{})&order=created_at.desc",
                    cfg.url, caller_id, caller_id
                ))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected(
                        "session expired, please log in again",
                    ));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            return resp
                .json::<Vec<ContactRequestRow>>()
                .await
                .map_err(|_| SupabaseError::InvalidResponse);
        }

        let store = self.local_store.lock().expect("local store lock");
        let mut rows: Vec<ContactRequestRow> = store
            .contact_requests
            .iter()
            .filter(|r| r.requester_id == caller_id || r.recipient_id == caller_id)
            .cloned()
            .collect();
        rows.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        Ok(rows)
    }

    pub async fn list_blocked_users(
        &self,
        access_token: &str,
        caller_id: Uuid,
    ) -> Result<Vec<BlockedUserRow>, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .get(format!(
                    "{}/rest/v1/blocked_users?blocker_id=eq.{}&order=created_at.desc",
                    cfg.url, caller_id
                ))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected(
                        "session expired, please log in again",
                    ));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            return resp
                .json::<Vec<BlockedUserRow>>()
                .await
                .map_err(|_| SupabaseError::InvalidResponse);
        }

        let store = self.local_store.lock().expect("local store lock");
        let mut rows: Vec<BlockedUserRow> = store
            .blocked_users
            .iter()
            .filter(|b| b.blocker_id == caller_id)
            .cloned()
            .collect();
        rows.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        Ok(rows)
    }

    pub async fn list_contacts(
        &self,
        access_token: &str,
        caller_id: Uuid,
    ) -> Result<Vec<ProfileRow>, SupabaseError> {
        if let Some(cfg) = &self.config {
            #[derive(Deserialize)]
            struct ContactJoin {
                contact_id: Uuid,
            }
            let resp = self
                .http
                .get(format!(
                    "{}/rest/v1/contacts?user_id=eq.{}&select=contact_id",
                    cfg.url, caller_id
                ))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                return Err(SupabaseError::InvalidResponse);
            }
            let joins: Vec<ContactJoin> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            if joins.is_empty() {
                return Ok(vec![]);
            }
            let ids: Vec<String> = joins.iter().map(|j| j.contact_id.to_string()).collect();
            let resp2 = self
                .http
                .get(format!(
                    "{}/rest/v1/profiles?id=in.({})",
                    cfg.url,
                    ids.join(",")
                ))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            let rows: Vec<RemoteProfileDto> = resp2
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return rows.into_iter().map(TryInto::try_into).collect();
        }

        let store = self.local_store.lock().expect("local store lock");
        let ids = store.contacts.get(&caller_id).cloned().unwrap_or_default();
        Ok(ids
            .into_iter()
            .filter_map(|id| store.profiles.get(&id).cloned())
            .collect())
    }

    pub async fn create_conversation(
        &self,
        access_token: &str,
        conv: &ConversationRow,
        members: &[ConversationMemberRow],
        keys: &[ConversationMemberKeyRow],
    ) -> Result<ConversationRow, SupabaseError> {
        if let Some(cfg) = &self.config {
            let member_ids: Vec<Uuid> = members.iter().map(|m| m.user_id).collect();
            let wrapped_keys: Vec<WrappedKeyRpcItem> = keys
                .iter()
                .map(|k| WrappedKeyRpcItem {
                    recipient_id: k.recipient_id,
                    ephemeral_pub_key_b64: B64.encode(&k.ephemeral_pub_key),
                    nonce_b64: B64.encode(&k.nonce),
                    wrapped_key_b64: B64.encode(&k.wrapped_key),
                    signature_b64: B64.encode(&k.signature),
                })
                .collect();

            let rpc_resp = self
                .http
                .post(format!("{}/rest/v1/rpc/create_conversation_with_keys", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({
                    "conv_id": conv.id,
                    "p_is_group": conv.is_group,
                    "p_name": conv.name,
                    "p_direct_pair_key": conv.direct_pair_key,
                    "p_member_ids": member_ids,
                    "p_wrapped_keys": wrapped_keys,
                }))
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;

            if !rpc_resp.status().is_success() {
                let status = rpc_resp.status().as_u16();
                let text = rpc_resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected(
                        "session expired, please log in again",
                    ));
                }
                if status == 403 || text.contains("CONTACT_REQUIRED") || text.contains("42501") {
                    return Err(SupabaseError::Forbidden("cannot create conversation"));
                }
                return Err(SupabaseError::Conflict("conversation creation failed"));
            }
            return rpc_resp
                .json::<ConversationRow>()
                .await
                .map_err(|_| SupabaseError::InvalidResponse);
        }

        let mut store = self.local_store.lock().expect("local store lock");
        for m in members {
            if m.user_id != m.added_by {
                if is_blocked_between(&store, m.added_by, m.user_id) {
                    return Err(SupabaseError::Forbidden("contact blocked"));
                }
                if !store
                    .contacts
                    .get(&m.added_by)
                    .is_some_and(|list| list.contains(&m.user_id))
                {
                    return Err(SupabaseError::Forbidden("contact required"));
                }
            }
        }
        let mut stored_conv = conv.clone();
        if !stored_conv.is_group {
            if members.len() != 2 {
                return Err(SupabaseError::Conflict("direct chat requires 2 members"));
            }
            let (a, b) = (members[0].user_id, members[1].user_id);
            let canonical_dpk = if a < b { format!("{a}:{b}") } else { format!("{b}:{a}") };
            if let Some(existing) = store
                .conversations
                .values()
                .find(|c| c.direct_pair_key.as_deref() == Some(canonical_dpk.as_str()))
                .cloned()
            {
                return Ok(existing);
            }
            stored_conv.direct_pair_key = Some(canonical_dpk);
        }
        store.conversations.insert(stored_conv.id, stored_conv.clone());
        store.members.extend(members.iter().cloned());
        store.member_keys.extend(keys.iter().cloned());
        Ok(stored_conv)
    }

    pub async fn find_direct_conversation(
        &self,
        access_token: &str,
        direct_pair_key: &str,
    ) -> Result<Option<ConversationRow>, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .get(format!(
                    "{}/rest/v1/conversations?direct_pair_key=eq.{}",
                    cfg.url, direct_pair_key
                ))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                return Err(SupabaseError::InvalidResponse);
            }
            let mut rows: Vec<ConversationRow> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return Ok(rows.pop());
        }

        let store = self.local_store.lock().expect("local store lock");
        Ok(store
            .conversations
            .values()
            .find(|c| c.direct_pair_key.as_deref() == Some(direct_pair_key))
            .cloned())
    }

    pub async fn list_conversations_for_user(
        &self,
        access_token: &str,
        user_id: Uuid,
    ) -> Result<Vec<ConversationRow>, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .get(format!("{}/rest/v1/conversations?order=updated_at.desc", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                return Err(SupabaseError::InvalidResponse);
            }
            return resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse);
        }

        let store = self.local_store.lock().expect("local store lock");
        let my_conv_ids: Vec<Uuid> = store
            .members
            .iter()
            .filter(|m| m.user_id == user_id)
            .map(|m| m.conversation_id)
            .collect();
        let mut convs: Vec<ConversationRow> = store
            .conversations
            .values()
            .filter(|c| my_conv_ids.contains(&c.id))
            .cloned()
            .collect();
        convs.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        Ok(convs)
    }

    pub async fn list_conversation_members(
        &self,
        access_token: &str,
        conversation_id: Uuid,
    ) -> Result<Vec<ConversationMemberRow>, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .get(format!(
                    "{}/rest/v1/conversation_members?conversation_id=eq.{}&order=joined_at.asc,user_id.asc",
                    cfg.url, conversation_id
                ))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                return Err(SupabaseError::InvalidResponse);
            }
            return resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse);
        }

        let store = self.local_store.lock().expect("local store lock");
        let mut rows: Vec<_> = store
            .members
            .iter()
            .filter(|m| m.conversation_id == conversation_id)
            .cloned()
            .collect();
        rows.sort_by(|a, b| a.joined_at.cmp(&b.joined_at).then(a.user_id.cmp(&b.user_id)));
        Ok(rows)
    }

    pub async fn list_member_keys_for_recipient(
        &self,
        access_token: &str,
        conversation_id: Uuid,
        recipient_id: Uuid,
    ) -> Result<Vec<ConversationMemberKeyRow>, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .get(format!(
                    "{}/rest/v1/conversation_member_keys?conversation_id=eq.{}&recipient_id=eq.{}&order=epoch.asc",
                    cfg.url, conversation_id, recipient_id
                ))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                return Err(SupabaseError::InvalidResponse);
            }
            let dtos: Vec<RemoteKeyDto> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return dtos.into_iter().map(TryInto::try_into).collect();
        }

        let store = self.local_store.lock().expect("local store lock");
        let mut rows: Vec<_> = store
            .member_keys
            .iter()
            .filter(|k| k.conversation_id == conversation_id && k.recipient_id == recipient_id)
            .cloned()
            .collect();
        rows.sort_by_key(|k| k.epoch);
        Ok(rows)
    }

    pub async fn rename_group(
        &self,
        access_token: &str,
        conversation_id: Uuid,
        new_name: &str,
    ) -> Result<ConversationRow, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/rename_group_conversation", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({
                    "conv_id": conversation_id,
                    "new_name": new_name,
                }))
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected(
                        "session expired, please log in again",
                    ));
                }
                return Err(SupabaseError::Forbidden("cannot rename group"));
            }
            return resp
                .json::<ConversationRow>()
                .await
                .map_err(|_| SupabaseError::InvalidResponse);
        }

        let mut store = self.local_store.lock().expect("local store lock");
        let conv = store
            .conversations
            .get_mut(&conversation_id)
            .ok_or(SupabaseError::NotFound("conversation"))?;
        conv.name = Some(new_name.to_string());
        conv.updated_at = Utc::now();
        Ok(conv.clone())
    }

    pub async fn add_group_member_with_keys(
        &self,
        access_token: &str,
        member: ConversationMemberRow,
        historical_keys: Vec<ConversationMemberKeyRow>,
    ) -> Result<(), SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp_m = self
                .http
                .post(format!("{}/rest/v1/conversation_members", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({
                    "conversation_id": member.conversation_id,
                    "user_id": member.user_id,
                    "added_by": member.added_by,
                }))
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp_m.status().is_success() {
                return Err(SupabaseError::Forbidden("cannot add member"));
            }

            let key_bodies: Vec<_> = historical_keys
                .iter()
                .map(|k| {
                    serde_json::json!({
                        "conversation_id": k.conversation_id,
                        "epoch": k.epoch,
                        "recipient_id": k.recipient_id,
                        "distributor_id": k.distributor_id,
                        "ephemeral_pub_key": vec_to_pg_bytea(&k.ephemeral_pub_key),
                        "nonce": vec_to_pg_bytea(&k.nonce),
                        "wrapped_key": vec_to_pg_bytea(&k.wrapped_key),
                        "signature": vec_to_pg_bytea(&k.signature),
                    })
                })
                .collect();
            let resp_k = self
                .http
                .post(format!("{}/rest/v1/conversation_member_keys", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&key_bodies)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp_k.status().is_success() {
                return Err(SupabaseError::InvalidResponse);
            }
            return Ok(());
        }

        let mut store = self.local_store.lock().expect("local store lock");
        if is_blocked_between(&store, member.added_by, member.user_id) {
            return Err(SupabaseError::Forbidden("contact blocked"));
        }
        if !store
            .contacts
            .get(&member.added_by)
            .is_some_and(|list| list.contains(&member.user_id))
        {
            return Err(SupabaseError::Forbidden("contact required"));
        }
        if store
            .members
            .iter()
            .any(|m| m.conversation_id == member.conversation_id && m.user_id == member.user_id)
        {
            return Err(SupabaseError::Conflict("member already in group"));
        }
        store.members.push(member);
        store.member_keys.extend(historical_keys);
        Ok(())
    }

    pub async fn rpc_remove_or_leave_group_member(
        &self,
        access_token: &str,
        caller_id: Uuid,
        conversation_id: Uuid,
        target_user_id: Uuid,
        new_epoch: Option<i32>,
        new_wrapped_keys: &[WrappedKeyRpcItem],
    ) -> Result<(), SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/remove_or_leave_group_member", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({
                    "conv_id": conversation_id,
                    "target_user_id": target_user_id,
                    "new_epoch": new_epoch,
                    "new_wrapped_keys": new_wrapped_keys,
                }))
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected(
                        "session expired, please log in again",
                    ));
                }
                return Err(SupabaseError::Forbidden("cannot remove or leave member"));
            }
            return Ok(());
        }

        let mut store = self.local_store.lock().expect("local store lock");
        let conv = store
            .conversations
            .get(&conversation_id)
            .cloned()
            .ok_or(SupabaseError::NotFound("conversation"))?;
        if !conv.is_group {
            return Err(SupabaseError::Forbidden("not a group conversation"));
        }
        if caller_id != target_user_id && Some(caller_id) != conv.host_id {
            return Err(SupabaseError::Forbidden("only host can remove members"));
        }

        let before_len = store.members.len();
        store
            .members
            .retain(|m| !(m.conversation_id == conversation_id && m.user_id == target_user_id));
        if store.members.len() == before_len {
            return Err(SupabaseError::Forbidden("NOT_A_MEMBER"));
        }

        let mut remaining: Vec<_> = store
            .members
            .iter()
            .filter(|m| m.conversation_id == conversation_id)
            .cloned()
            .collect();

        if remaining.is_empty() {
            store.conversations.remove(&conversation_id);
            store.member_keys.retain(|k| k.conversation_id != conversation_id);
            store.messages.retain(|m| m.conversation_id != conversation_id);
            store.reads.retain(|r| r.conversation_id != conversation_id);
            store.pinned_messages.retain(|p| p.conversation_id != conversation_id);
            return Ok(());
        }

        remaining.sort_by(|a, b| a.joined_at.cmp(&b.joined_at).then(a.user_id.cmp(&b.user_id)));
        let next_host_id = if Some(target_user_id) == conv.host_id {
            Some(remaining[0].user_id)
        } else {
            conv.host_id
        };

        if caller_id == target_user_id {
            if new_epoch.is_some() || !new_wrapped_keys.is_empty() {
                return Err(SupabaseError::Forbidden("leaver cannot supply post-leave keys"));
            }
            if let Some(c) = store.conversations.get_mut(&conversation_id) {
                c.host_id = next_host_id;
                c.needs_rekey = true;
                c.updated_at = Utc::now();
            }
            return Ok(());
        }

        let Some(epoch_val) = new_epoch else {
            return Err(SupabaseError::Conflict("missing new_epoch for host removal"));
        };
        if epoch_val != conv.current_epoch + 1 {
            return Err(SupabaseError::Conflict("invalid epoch increment"));
        }
        let remaining_ids: std::collections::HashSet<Uuid> =
            remaining.iter().map(|m| m.user_id).collect();
        let mut seen = std::collections::HashSet::with_capacity(new_wrapped_keys.len());
        for item in new_wrapped_keys {
            if !remaining_ids.contains(&item.recipient_id) || !seen.insert(item.recipient_id) {
                return Err(SupabaseError::Forbidden("invalid recipient key set"));
            }
        }
        if seen.len() != remaining_ids.len() {
            return Err(SupabaseError::Conflict("incomplete recipient key set"));
        }

        if let Some(c) = store.conversations.get_mut(&conversation_id) {
            c.host_id = next_host_id;
            c.current_epoch = epoch_val;
            c.needs_rekey = false;
            c.updated_at = Utc::now();
        }

        for item in new_wrapped_keys {
            store.member_keys.push(ConversationMemberKeyRow {
                conversation_id,
                epoch: epoch_val,
                recipient_id: item.recipient_id,
                distributor_id: caller_id,
                ephemeral_pub_key: B64
                    .decode(&item.ephemeral_pub_key_b64)
                    .map_err(|_| SupabaseError::InvalidResponse)?,
                nonce: B64
                    .decode(&item.nonce_b64)
                    .map_err(|_| SupabaseError::InvalidResponse)?,
                wrapped_key: B64
                    .decode(&item.wrapped_key_b64)
                    .map_err(|_| SupabaseError::InvalidResponse)?,
                signature: B64
                    .decode(&item.signature_b64)
                    .map_err(|_| SupabaseError::InvalidResponse)?,
                created_at: Utc::now(),
            });
        }
        Ok(())
    }

    pub async fn rpc_rotate_group_epoch_key(
        &self,
        access_token: &str,
        caller_id: Uuid,
        conversation_id: Uuid,
        expected_epoch: i32,
        new_wrapped_keys: &[WrappedKeyRpcItem],
    ) -> Result<ConversationRow, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/rotate_group_epoch_key", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({
                    "conv_id": conversation_id,
                    "expected_epoch": expected_epoch,
                    "new_wrapped_keys": new_wrapped_keys,
                }))
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected(
                        "session expired, please log in again",
                    ));
                }
                return Err(SupabaseError::Forbidden("cannot rotate group epoch key"));
            }
            return resp
                .json::<ConversationRow>()
                .await
                .map_err(|_| SupabaseError::InvalidResponse);
        }

        let mut store = self.local_store.lock().expect("local store lock");
        let conv = store
            .conversations
            .get(&conversation_id)
            .cloned()
            .ok_or(SupabaseError::NotFound("conversation"))?;
        if !conv.is_group {
            return Err(SupabaseError::Forbidden("not a group conversation"));
        }
        if !store
            .members
            .iter()
            .any(|m| m.conversation_id == conversation_id && m.user_id == caller_id)
        {
            return Err(SupabaseError::Forbidden("NOT_A_MEMBER"));
        }
        if !conv.needs_rekey || conv.current_epoch != expected_epoch {
            return Ok(conv);
        }

        let member_ids: std::collections::HashSet<Uuid> = store
            .members
            .iter()
            .filter(|m| m.conversation_id == conversation_id)
            .map(|m| m.user_id)
            .collect();
        let mut seen = std::collections::HashSet::with_capacity(new_wrapped_keys.len());
        for item in new_wrapped_keys {
            if !member_ids.contains(&item.recipient_id) || !seen.insert(item.recipient_id) {
                return Err(SupabaseError::Forbidden("invalid recipient key set"));
            }
        }
        if seen.len() != member_ids.len() {
            return Err(SupabaseError::Conflict("incomplete recipient key set"));
        }

        let next_epoch = expected_epoch + 1;
        let updated = {
            let c = store
                .conversations
                .get_mut(&conversation_id)
                .ok_or(SupabaseError::NotFound("conversation"))?;
            c.current_epoch = next_epoch;
            c.needs_rekey = false;
            c.updated_at = Utc::now();
            c.clone()
        };

        for item in new_wrapped_keys {
            store.member_keys.push(ConversationMemberKeyRow {
                conversation_id,
                epoch: next_epoch,
                recipient_id: item.recipient_id,
                distributor_id: caller_id,
                ephemeral_pub_key: B64
                    .decode(&item.ephemeral_pub_key_b64)
                    .map_err(|_| SupabaseError::InvalidResponse)?,
                nonce: B64
                    .decode(&item.nonce_b64)
                    .map_err(|_| SupabaseError::InvalidResponse)?,
                wrapped_key: B64
                    .decode(&item.wrapped_key_b64)
                    .map_err(|_| SupabaseError::InvalidResponse)?,
                signature: B64
                    .decode(&item.signature_b64)
                    .map_err(|_| SupabaseError::InvalidResponse)?,
                created_at: Utc::now(),
            });
        }
        Ok(updated)
    }

    pub async fn insert_message(
        &self,
        access_token: &str,
        msg: &MessageRow,
    ) -> Result<MessageRow, SupabaseError> {
        if let Some(cfg) = &self.config {
            let body = serde_json::json!({
                "id": msg.id,
                "conversation_id": msg.conversation_id,
                "sender_id": msg.sender_id,
                "epoch": msg.epoch,
                "nonce": msg.nonce.as_deref().map(vec_to_pg_bytea),
                "ciphertext": msg.ciphertext.as_deref().map(vec_to_pg_bytea),
                "signature": msg.signature.as_deref().map(vec_to_pg_bytea),
                "media_object_path": msg.media_object_path,
            });
            let resp = self
                .http
                .post(format!("{}/rest/v1/messages", cfg.url))
                .header("apikey", &cfg.anon_key)
                .header("Prefer", "return=representation")
                .bearer_auth(access_token)
                .json(&body)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                return Err(SupabaseError::Forbidden("message send rejected"));
            }
            let mut rows: Vec<RemoteMessageDto> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            let row = rows.pop().ok_or(SupabaseError::InvalidResponse)?;
            return row.try_into();
        }

        let mut store = self.local_store.lock().expect("local store lock");
        if let Some(conv) = store.conversations.get(&msg.conversation_id) {
            if conv.needs_rekey {
                return Err(SupabaseError::Forbidden(
                    "group requires rekey before sending messages",
                ));
            }
        }
        store.messages.push(msg.clone());
        if let Some(conv) = store.conversations.get_mut(&msg.conversation_id) {
            conv.updated_at = msg.created_at;
        }
        Ok(msg.clone())
    }

    pub async fn list_messages(
        &self,
        access_token: &str,
        conversation_id: Uuid,
        limit: u32,
        before: Option<chrono::DateTime<Utc>>,
    ) -> Result<Vec<MessageRow>, SupabaseError> {
        let clamped_limit = limit.clamp(1, 100);
        if let Some(cfg) = &self.config {
            let conv_filter = format!("eq.{conversation_id}");
            let limit_str = clamped_limit.to_string();
            let mut params: Vec<(&str, String)> = vec![
                ("conversation_id", conv_filter),
                ("order", "created_at.desc".to_string()),
                ("limit", limit_str),
            ];
            if let Some(b) = before {
                params.push((
                    "created_at",
                    format!(
                        "lt.{}",
                        b.to_rfc3339_opts(chrono::SecondsFormat::AutoSi, true)
                    ),
                ));
            }
            let resp = self
                .http
                .get(format!("{}/rest/v1/messages", cfg.url))
                .query(&params)
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                return Err(SupabaseError::InvalidResponse);
            }
            let rows: Vec<RemoteMessageDto> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            let mut out: Vec<MessageRow> = rows
                .into_iter()
                .map(TryInto::try_into)
                .collect::<Result<_, _>>()?;
            out.reverse();
            return Ok(out);
        }

        let store = self.local_store.lock().expect("local store lock");
        let mut msgs: Vec<MessageRow> = store
            .messages
            .iter()
            .filter(|m| m.conversation_id == conversation_id)
            .filter(|m| before.map(|b| m.created_at < b).unwrap_or(true))
            .cloned()
            .collect();
        msgs.sort_by(|a, b| a.created_at.cmp(&b.created_at));
        if msgs.len() > clamped_limit as usize {
            msgs = msgs.split_off(msgs.len() - clamped_limit as usize);
        }
        Ok(msgs)
    }

    pub async fn list_messages_around(
        &self,
        access_token: &str,
        conversation_id: Uuid,
        target_message_id: Uuid,
        window: u32,
    ) -> Result<Vec<MessageRow>, SupabaseError> {
        let clamped = window.clamp(10, 100);
        let half_before = (clamped / 2).max(1);
        let half_after = (clamped - half_before).max(1);

        let target = self.get_message(access_token, target_message_id).await?;
        if target.conversation_id != conversation_id {
            return Err(SupabaseError::NotFound("message not in conversation"));
        }

        if let Some(cfg) = &self.config {
            let target_ts = target
                .created_at
                .to_rfc3339_opts(chrono::SecondsFormat::AutoSi, true);
            let conv_filter = format!("eq.{conversation_id}");
            let before_params: Vec<(&str, String)> = vec![
                ("conversation_id", conv_filter.clone()),
                ("created_at", format!("lte.{target_ts}")),
                ("order", "created_at.desc".to_string()),
                ("limit", half_before.to_string()),
            ];
            let after_params: Vec<(&str, String)> = vec![
                ("conversation_id", conv_filter),
                ("created_at", format!("gt.{target_ts}")),
                ("order", "created_at.asc".to_string()),
                ("limit", half_after.to_string()),
            ];
            let (before_resp, after_resp) = tokio::try_join!(
                async {
                    self.http
                        .get(format!("{}/rest/v1/messages", cfg.url))
                        .query(&before_params)
                        .header("apikey", &cfg.anon_key)
                        .bearer_auth(access_token)
                        .send()
                        .await
                        .map_err(|_| SupabaseError::NetworkError)
                },
                async {
                    self.http
                        .get(format!("{}/rest/v1/messages", cfg.url))
                        .query(&after_params)
                        .header("apikey", &cfg.anon_key)
                        .bearer_auth(access_token)
                        .send()
                        .await
                        .map_err(|_| SupabaseError::NetworkError)
                }
            )?;
            if !before_resp.status().is_success() || !after_resp.status().is_success() {
                return Err(SupabaseError::InvalidResponse);
            }
            let before_dtos: Vec<RemoteMessageDto> = before_resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            let after_dtos: Vec<RemoteMessageDto> = after_resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;

            let mut out: Vec<MessageRow> = before_dtos
                .into_iter()
                .map(TryInto::try_into)
                .collect::<Result<_, _>>()?;
            out.reverse();
            for dto in after_dtos {
                let row: MessageRow = dto.try_into()?;
                if !out.iter().any(|r| r.id == row.id) {
                    out.push(row);
                }
            }
            return Ok(out);
        }

        let store = self.local_store.lock().expect("local store lock");
        let mut before: Vec<MessageRow> = store
            .messages
            .iter()
            .filter(|m| m.conversation_id == conversation_id && m.created_at <= target.created_at)
            .cloned()
            .collect();
        before.sort_by(|a, b| a.created_at.cmp(&b.created_at));
        if before.len() > half_before as usize {
            before = before.split_off(before.len() - half_before as usize);
        }
        let mut after: Vec<MessageRow> = store
            .messages
            .iter()
            .filter(|m| m.conversation_id == conversation_id && m.created_at > target.created_at)
            .cloned()
            .collect();
        after.sort_by(|a, b| a.created_at.cmp(&b.created_at));
        after.truncate(half_after as usize);
        for row in after {
            if !before.iter().any(|r| r.id == row.id) {
                before.push(row);
            }
        }
        Ok(before)
    }

    pub async fn rpc_get_latest_messages_for_user(
        &self,
        access_token: &str,
        caller_id: Uuid,
    ) -> Result<Vec<MessageRow>, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/get_latest_messages_for_user", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({}))
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected(
                        "session expired, please log in again",
                    ));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            let rows: Vec<RemoteMessageDto> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return rows.into_iter().map(TryInto::try_into).collect();
        }

        let store = self.local_store.lock().expect("local store lock");
        let my_convs: std::collections::HashSet<Uuid> = store
            .members
            .iter()
            .filter(|m| m.user_id == caller_id)
            .map(|m| m.conversation_id)
            .collect();
        let mut latest_by_conv: std::collections::HashMap<Uuid, MessageRow> =
            std::collections::HashMap::new();
        for msg in &store.messages {
            if !my_convs.contains(&msg.conversation_id) {
                continue;
            }
            let replace = match latest_by_conv.get(&msg.conversation_id) {
                None => true,
                Some(cur) => (msg.created_at, msg.id) > (cur.created_at, cur.id),
            };
            if replace {
                latest_by_conv.insert(msg.conversation_id, msg.clone());
            }
        }
        Ok(latest_by_conv.into_values().collect())
    }

    pub async fn get_message(
        &self,
        access_token: &str,
        message_id: Uuid,
    ) -> Result<MessageRow, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .get(format!("{}/rest/v1/messages?id=eq.{}", cfg.url, message_id))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                return Err(SupabaseError::NotFound("message"));
            }
            let mut rows: Vec<RemoteMessageDto> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            let row = rows.pop().ok_or(SupabaseError::NotFound("message"))?;
            return row.try_into();
        }

        let store = self.local_store.lock().expect("local store lock");
        store
            .messages
            .iter()
            .find(|m| m.id == message_id)
            .cloned()
            .ok_or(SupabaseError::NotFound("message"))
    }

    pub async fn update_edited_message(
        &self,
        access_token: &str,
        caller_id: Uuid,
        message_id: Uuid,
        nonce: &[u8; 12],
        ciphertext: &[u8],
        signature: &[u8; 64],
    ) -> Result<MessageRow, SupabaseError> {
        if let Some(cfg) = &self.config {
            let patch = serde_json::json!({
                "nonce": vec_to_pg_bytea(nonce),
                "ciphertext": vec_to_pg_bytea(ciphertext),
                "signature": vec_to_pg_bytea(signature),
                "is_edited": true,
                "edited_at": Utc::now(),
            });
            let resp = self
                .http
                .patch(format!(
                    "{}/rest/v1/messages?id=eq.{}&sender_id=eq.{}&is_removed=eq.false",
                    cfg.url, message_id, caller_id
                ))
                .header("apikey", &cfg.anon_key)
                .header("Prefer", "return=representation")
                .bearer_auth(access_token)
                .json(&patch)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                return Err(SupabaseError::Forbidden("cannot edit message"));
            }
            let mut rows: Vec<RemoteMessageDto> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            let row = rows.pop().ok_or(SupabaseError::Forbidden("cannot edit message"))?;
            return row.try_into();
        }

        let mut store = self.local_store.lock().expect("local store lock");
        let msg = store
            .messages
            .iter_mut()
            .find(|m| m.id == message_id)
            .ok_or(SupabaseError::NotFound("message"))?;
        if msg.sender_id != caller_id {
            return Err(SupabaseError::Forbidden("cannot edit another user's message"));
        }
        if msg.is_removed {
            return Err(SupabaseError::Conflict("cannot edit removed message"));
        }
        msg.nonce = Some(nonce.to_vec());
        msg.ciphertext = Some(ciphertext.to_vec());
        msg.signature = Some(signature.to_vec());
        msg.is_edited = true;
        msg.edited_at = Some(Utc::now());
        Ok(msg.clone())
    }

    pub async fn rpc_remove_sent_message(
        &self,
        access_token: &str,
        caller_id: Uuid,
        message_id: Uuid,
    ) -> Result<Option<String>, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/remove_sent_message", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({ "msg_id": message_id }))
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                return Err(SupabaseError::Forbidden("cannot remove message"));
            }
            let old_path: Option<String> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return Ok(old_path);
        }

        let mut store = self.local_store.lock().expect("local store lock");
        let msg = store
            .messages
            .iter_mut()
            .find(|m| m.id == message_id)
            .ok_or(SupabaseError::NotFound("message"))?;
        if msg.sender_id != caller_id {
            return Err(SupabaseError::Forbidden("cannot remove another user's message"));
        }
        let old_path = msg.media_object_path.take();
        msg.ciphertext = None;
        msg.nonce = None;
        msg.signature = None;
        msg.media_object_path = None;
        msg.is_removed = true;
        msg.removed_at = Some(Utc::now());
        store.pinned_messages.retain(|p| p.message_id != message_id);
        store.reactions.retain(|r| r.message_id != message_id);
        Ok(old_path)
    }

    pub async fn upsert_message_reads(
        &self,
        access_token: &str,
        reads: &[MessageReadRow],
    ) -> Result<(), SupabaseError> {
        if reads.is_empty() {
            return Ok(());
        }
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .post(format!("{}/rest/v1/message_reads", cfg.url))
                .header("apikey", &cfg.anon_key)
                .header("Prefer", "resolution=ignore-duplicates")
                .bearer_auth(access_token)
                .json(reads)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                return Err(SupabaseError::InvalidResponse);
            }
            return Ok(());
        }

        let mut store = self.local_store.lock().expect("local store lock");
        for row in reads {
            if !store.reads.iter().any(|r| {
                r.conversation_id == row.conversation_id
                    && r.message_id == row.message_id
                    && r.user_id == row.user_id
            }) {
                store.reads.push(row.clone());
            }
        }
        Ok(())
    }

    pub async fn list_message_reads_for_messages(
        &self,
        access_token: &str,
        conversation_id: Uuid,
        message_ids: &[Uuid],
    ) -> Result<Vec<MessageReadRow>, SupabaseError> {
        if message_ids.is_empty() {
            return Ok(vec![]);
        }
        if let Some(cfg) = &self.config {
            let mut all = Vec::new();
            for chunk in message_ids.chunks(50) {
                let ids_joined: Vec<String> = chunk.iter().map(Uuid::to_string).collect();
                let resp = self
                    .http
                    .get(format!("{}/rest/v1/message_reads", cfg.url))
                    .query(&[
                        ("conversation_id", format!("eq.{conversation_id}")),
                        ("message_id", format!("in.({})", ids_joined.join(","))),
                    ])
                    .header("apikey", &cfg.anon_key)
                    .bearer_auth(access_token)
                    .send()
                    .await
                    .map_err(|_| SupabaseError::NetworkError)?;
                if !resp.status().is_success() {
                    return Err(SupabaseError::InvalidResponse);
                }
                let mut rows: Vec<MessageReadRow> = resp
                    .json()
                    .await
                    .map_err(|_| SupabaseError::InvalidResponse)?;
                all.append(&mut rows);
            }
            return Ok(all);
        }

        let id_set: std::collections::HashSet<Uuid> = message_ids.iter().copied().collect();
        let store = self.local_store.lock().expect("local store lock");
        Ok(store
            .reads
            .iter()
            .filter(|r| r.conversation_id == conversation_id && id_set.contains(&r.message_id))
            .cloned()
            .collect())
    }

    pub async fn rpc_mark_conversation_read_up_to(
        &self,
        access_token: &str,
        caller_id: Uuid,
        conversation_id: Uuid,
        up_to_message_id: Uuid,
    ) -> Result<u32, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .post(format!(
                    "{}/rest/v1/rpc/mark_conversation_read_up_to",
                    cfg.url
                ))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({
                    "p_conversation_id": conversation_id,
                    "p_up_to_message_id": up_to_message_id,
                }))
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected(
                        "session expired, please log in again",
                    ));
                }
                if status == 403 || text.contains("NOT_A_MEMBER") {
                    return Err(SupabaseError::Forbidden("not a member of conversation"));
                }
                if status == 404 || text.contains("MESSAGE_NOT_FOUND") {
                    return Err(SupabaseError::NotFound("message not found in conversation"));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            let count: i64 = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return Ok(count.max(0) as u32);
        }

        let mut store = self.local_store.lock().expect("local store lock");
        if !store
            .members
            .iter()
            .any(|m| m.conversation_id == conversation_id && m.user_id == caller_id)
        {
            return Err(SupabaseError::Forbidden("not a member of conversation"));
        }
        let cutoff_ts = store
            .messages
            .iter()
            .find(|m| m.id == up_to_message_id && m.conversation_id == conversation_id)
            .map(|m| m.created_at)
            .ok_or(SupabaseError::NotFound("message not found in conversation"))?;

        let existing: std::collections::HashSet<Uuid> = store
            .reads
            .iter()
            .filter(|r| r.conversation_id == conversation_id && r.user_id == caller_id)
            .map(|r| r.message_id)
            .collect();
        let to_insert: Vec<Uuid> = store
            .messages
            .iter()
            .filter(|m| {
                m.conversation_id == conversation_id
                    && m.sender_id != caller_id
                    && !m.is_removed
                    && !existing.contains(&m.id)
                    && (m.created_at < cutoff_ts
                        || (m.created_at == cutoff_ts && m.id <= up_to_message_id))
            })
            .map(|m| m.id)
            .collect();
        let inserted = to_insert.len() as u32;
        let now = Utc::now();
        for mid in to_insert {
            store.reads.push(MessageReadRow {
                conversation_id,
                message_id: mid,
                user_id: caller_id,
                seen_at: now,
            });
        }
        Ok(inserted)
    }

    pub async fn rpc_mark_all_conversations_read(
        &self,
        access_token: &str,
        caller_id: Uuid,
    ) -> Result<u32, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/mark_all_conversations_read", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({}))
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected(
                        "session expired, please log in again",
                    ));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            let count: i64 = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return Ok(count.max(0) as u32);
        }

        let mut store = self.local_store.lock().expect("local store lock");
        let my_convs: std::collections::HashSet<Uuid> = store
            .members
            .iter()
            .filter(|m| m.user_id == caller_id)
            .map(|m| m.conversation_id)
            .collect();
        let already_read: std::collections::HashSet<(Uuid, Uuid)> = store
            .reads
            .iter()
            .filter(|r| r.user_id == caller_id)
            .map(|r| (r.conversation_id, r.message_id))
            .collect();
        let now = Utc::now();
        let to_insert: Vec<MessageReadRow> = store
            .messages
            .iter()
            .filter(|m| {
                my_convs.contains(&m.conversation_id)
                    && m.sender_id != caller_id
                    && !m.is_removed
                    && !already_read.contains(&(m.conversation_id, m.id))
            })
            .map(|m| MessageReadRow {
                conversation_id: m.conversation_id,
                message_id: m.id,
                user_id: caller_id,
                seen_at: now,
            })
            .collect();
        let inserted = to_insert.len() as u32;
        store.reads.extend(to_insert);
        Ok(inserted)
    }

    pub async fn rpc_get_unread_counts(
        &self,
        access_token: &str,
        caller_id: Uuid,
    ) -> Result<std::collections::HashMap<Uuid, u32>, SupabaseError> {
        #[derive(Deserialize)]
        struct UnreadCountRow {
            conversation_id: Uuid,
            unread_count: i64,
        }

        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/get_unread_counts", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({}))
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected(
                        "session expired, please log in again",
                    ));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            let rows: Vec<UnreadCountRow> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return Ok(rows
                .into_iter()
                .map(|r| (r.conversation_id, r.unread_count.max(0) as u32))
                .collect());
        }

        let store = self.local_store.lock().expect("local store lock");
        let my_convs: Vec<Uuid> = store
            .members
            .iter()
            .filter(|m| m.user_id == caller_id)
            .map(|m| m.conversation_id)
            .collect();
        let read_set: std::collections::HashSet<(Uuid, Uuid)> = store
            .reads
            .iter()
            .filter(|r| r.user_id == caller_id)
            .map(|r| (r.conversation_id, r.message_id))
            .collect();

        let mut map: std::collections::HashMap<Uuid, u32> =
            my_convs.iter().map(|&id| (id, 0)).collect();
        for m in &store.messages {
            if map.contains_key(&m.conversation_id)
                && m.sender_id != caller_id
                && !m.is_removed
                && !read_set.contains(&(m.conversation_id, m.id))
            {
                *map.entry(m.conversation_id).or_insert(0) += 1;
            }
        }
        Ok(map)
    }

    pub async fn get_profiles_by_ids(
        &self,
        access_token: &str,
        user_ids: &[Uuid],
    ) -> Result<Vec<ProfileRow>, SupabaseError> {
        if user_ids.is_empty() {
            return Ok(vec![]);
        }
        if let Some(cfg) = &self.config {
            let mut out = Vec::new();
            for chunk in user_ids.chunks(50) {
                let ids: Vec<String> = chunk.iter().map(Uuid::to_string).collect();
                let resp = self
                    .http
                    .get(format!("{}/rest/v1/profiles", cfg.url))
                    .query(&[("id", format!("in.({})", ids.join(",")))])
                    .header("apikey", &cfg.anon_key)
                    .bearer_auth(access_token)
                    .send()
                    .await
                    .map_err(|_| SupabaseError::NetworkError)?;
                if !resp.status().is_success() {
                    let status = resp.status().as_u16();
                    let text = resp.text().await.unwrap_or_default();
                    if is_auth_error(status, &text) {
                        return Err(SupabaseError::AuthRejected(
                            "session expired, please log in again",
                        ));
                    }
                    return Err(SupabaseError::InvalidResponse);
                }
                let rows: Vec<RemoteProfileDto> = resp
                    .json()
                    .await
                    .map_err(|_| SupabaseError::InvalidResponse)?;
                for r in rows {
                    out.push(r.try_into()?);
                }
            }
            return Ok(out);
        }

        let store = self.local_store.lock().expect("local store lock");
        Ok(user_ids
            .iter()
            .filter_map(|id| store.profiles.get(id).cloned())
            .collect())
    }

    pub async fn pin_message(
        &self,
        access_token: &str,
        caller_id: Uuid,
        conversation_id: Uuid,
        message_id: Uuid,
    ) -> Result<PinnedMessageRow, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .post(format!(
                    "{}/rest/v1/pinned_messages?on_conflict=conversation_id,message_id",
                    cfg.url
                ))
                .header("apikey", &cfg.anon_key)
                .header("Prefer", "resolution=merge-duplicates,return=representation")
                .bearer_auth(access_token)
                .json(&serde_json::json!({
                    "conversation_id": conversation_id,
                    "message_id": message_id,
                    "pinned_by": caller_id,
                }))
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                return Err(SupabaseError::Forbidden("cannot pin message"));
            }
            let mut rows: Vec<PinnedMessageRow> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return rows.pop().ok_or(SupabaseError::InvalidResponse);
        }

        let mut store = self.local_store.lock().expect("local store lock");
        if !store
            .members
            .iter()
            .any(|m| m.conversation_id == conversation_id && m.user_id == caller_id)
        {
            return Err(SupabaseError::Forbidden("not a conversation member"));
        }
        let msg = store
            .messages
            .iter()
            .find(|m| m.id == message_id)
            .ok_or(SupabaseError::NotFound("message"))?;
        if msg.conversation_id != conversation_id {
            return Err(SupabaseError::Forbidden("message belongs to another conversation"));
        }
        if msg.is_removed {
            return Err(SupabaseError::Conflict("cannot pin removed message"));
        }
        let now = Utc::now();
        if let Some(existing) = store
            .pinned_messages
            .iter_mut()
            .find(|p| p.conversation_id == conversation_id && p.message_id == message_id)
        {
            existing.pinned_by = caller_id;
            existing.pinned_at = now;
            return Ok(existing.clone());
        }
        let row = PinnedMessageRow {
            conversation_id,
            message_id,
            pinned_by: caller_id,
            pinned_at: now,
        };
        store.pinned_messages.push(row.clone());
        Ok(row)
    }

    pub async fn unpin_message(
        &self,
        access_token: &str,
        caller_id: Uuid,
        conversation_id: Uuid,
        message_id: Uuid,
    ) -> Result<(), SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .delete(format!(
                    "{}/rest/v1/pinned_messages?conversation_id=eq.{}&message_id=eq.{}",
                    cfg.url, conversation_id, message_id
                ))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                return Err(SupabaseError::Forbidden("cannot unpin message"));
            }
            return Ok(());
        }

        let mut store = self.local_store.lock().expect("local store lock");
        if !store
            .members
            .iter()
            .any(|m| m.conversation_id == conversation_id && m.user_id == caller_id)
        {
            return Err(SupabaseError::Forbidden("not a conversation member"));
        }
        store
            .pinned_messages
            .retain(|p| !(p.conversation_id == conversation_id && p.message_id == message_id));
        Ok(())
    }

    pub async fn list_pinned_messages(
        &self,
        access_token: &str,
        caller_id: Uuid,
        conversation_id: Uuid,
    ) -> Result<Vec<PinnedMessageRow>, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .get(format!(
                    "{}/rest/v1/pinned_messages?conversation_id=eq.{}&order=pinned_at.desc",
                    cfg.url, conversation_id
                ))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                return Err(SupabaseError::Forbidden("cannot list pinned messages"));
            }
            return resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse);
        }

        let store = self.local_store.lock().expect("local store lock");
        if !store
            .members
            .iter()
            .any(|m| m.conversation_id == conversation_id && m.user_id == caller_id)
        {
            return Err(SupabaseError::Forbidden("not a conversation member"));
        }
        let mut rows: Vec<PinnedMessageRow> = store
            .pinned_messages
            .iter()
            .filter(|p| p.conversation_id == conversation_id)
            .cloned()
            .collect();
        rows.sort_by(|a, b| b.pinned_at.cmp(&a.pinned_at));
        Ok(rows)
    }

    pub async fn get_conversation_by_id(
        &self,
        access_token: &str,
        conversation_id: Uuid,
    ) -> Result<ConversationRow, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .get(format!(
                    "{}/rest/v1/conversations?id=eq.{}",
                    cfg.url, conversation_id
                ))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected(
                        "session expired, please log in again",
                    ));
                }
                return Err(SupabaseError::NotFound("conversation"));
            }
            let mut rows: Vec<ConversationRow> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return rows
                .pop()
                .ok_or(SupabaseError::NotFound("conversation"));
        }

        let store = self.local_store.lock().expect("local store lock");
        store
            .conversations
            .get(&conversation_id)
            .cloned()
            .ok_or(SupabaseError::NotFound("conversation"))
    }

    pub async fn list_conversation_members_for_conversations(
        &self,
        access_token: &str,
        conversation_ids: &[Uuid],
    ) -> Result<Vec<ConversationMemberRow>, SupabaseError> {
        if conversation_ids.is_empty() {
            return Ok(vec![]);
        }
        if let Some(cfg) = &self.config {
            let mut out = Vec::new();
            for chunk in conversation_ids.chunks(50) {
                let ids: Vec<String> = chunk.iter().map(Uuid::to_string).collect();
                let resp = self
                    .http
                    .get(format!("{}/rest/v1/conversation_members", cfg.url))
                    .query(&[
                        ("conversation_id", format!("in.({})", ids.join(","))),
                        ("order", "joined_at.asc,user_id.asc".to_string()),
                    ])
                    .header("apikey", &cfg.anon_key)
                    .bearer_auth(access_token)
                    .send()
                    .await
                    .map_err(|_| SupabaseError::NetworkError)?;
                if !resp.status().is_success() {
                    let status = resp.status().as_u16();
                    let text = resp.text().await.unwrap_or_default();
                    if is_auth_error(status, &text) {
                        return Err(SupabaseError::AuthRejected(
                            "session expired, please log in again",
                        ));
                    }
                    return Err(SupabaseError::InvalidResponse);
                }
                let mut rows: Vec<ConversationMemberRow> = resp
                    .json()
                    .await
                    .map_err(|_| SupabaseError::InvalidResponse)?;
                out.append(&mut rows);
            }
            return Ok(out);
        }

        let id_set: std::collections::HashSet<Uuid> = conversation_ids.iter().copied().collect();
        let store = self.local_store.lock().expect("local store lock");
        let mut rows: Vec<_> = store
            .members
            .iter()
            .filter(|m| id_set.contains(&m.conversation_id))
            .cloned()
            .collect();
        rows.sort_by(|a, b| a.joined_at.cmp(&b.joined_at).then(a.user_id.cmp(&b.user_id)));
        Ok(rows)
    }

    pub async fn list_member_keys_for_conversations(
        &self,
        access_token: &str,
        conversation_ids: &[Uuid],
        recipient_id: Uuid,
    ) -> Result<Vec<ConversationMemberKeyRow>, SupabaseError> {
        if conversation_ids.is_empty() {
            return Ok(vec![]);
        }
        if let Some(cfg) = &self.config {
            let mut out = Vec::new();
            for chunk in conversation_ids.chunks(50) {
                let ids: Vec<String> = chunk.iter().map(Uuid::to_string).collect();
                let resp = self
                    .http
                    .get(format!("{}/rest/v1/conversation_member_keys", cfg.url))
                    .query(&[
                        ("conversation_id", format!("in.({})", ids.join(","))),
                        ("recipient_id", format!("eq.{recipient_id}")),
                        ("order", "epoch.asc".to_string()),
                    ])
                    .header("apikey", &cfg.anon_key)
                    .bearer_auth(access_token)
                    .send()
                    .await
                    .map_err(|_| SupabaseError::NetworkError)?;
                if !resp.status().is_success() {
                    let status = resp.status().as_u16();
                    let text = resp.text().await.unwrap_or_default();
                    if is_auth_error(status, &text) {
                        return Err(SupabaseError::AuthRejected(
                            "session expired, please log in again",
                        ));
                    }
                    return Err(SupabaseError::InvalidResponse);
                }
                let dtos: Vec<RemoteKeyDto> = resp
                    .json()
                    .await
                    .map_err(|_| SupabaseError::InvalidResponse)?;
                for dto in dtos {
                    out.push(dto.try_into()?);
                }
            }
            return Ok(out);
        }

        let id_set: std::collections::HashSet<Uuid> = conversation_ids.iter().copied().collect();
        let store = self.local_store.lock().expect("local store lock");
        let mut rows: Vec<_> = store
            .member_keys
            .iter()
            .filter(|k| id_set.contains(&k.conversation_id) && k.recipient_id == recipient_id)
            .cloned()
            .collect();
        rows.sort_by_key(|k| k.epoch);
        Ok(rows)
    }

    pub async fn get_messages_by_ids(
        &self,
        access_token: &str,
        message_ids: &[Uuid],
    ) -> Result<Vec<MessageRow>, SupabaseError> {
        if message_ids.is_empty() {
            return Ok(vec![]);
        }
        if let Some(cfg) = &self.config {
            let mut out = Vec::new();
            for chunk in message_ids.chunks(50) {
                let ids: Vec<String> = chunk.iter().map(Uuid::to_string).collect();
                let resp = self
                    .http
                    .get(format!("{}/rest/v1/messages", cfg.url))
                    .query(&[("id", format!("in.({})", ids.join(",")))])
                    .header("apikey", &cfg.anon_key)
                    .bearer_auth(access_token)
                    .send()
                    .await
                    .map_err(|_| SupabaseError::NetworkError)?;
                if !resp.status().is_success() {
                    let status = resp.status().as_u16();
                    let text = resp.text().await.unwrap_or_default();
                    if is_auth_error(status, &text) {
                        return Err(SupabaseError::AuthRejected(
                            "session expired, please log in again",
                        ));
                    }
                    return Err(SupabaseError::InvalidResponse);
                }
                let dtos: Vec<RemoteMessageDto> = resp
                    .json()
                    .await
                    .map_err(|_| SupabaseError::InvalidResponse)?;
                for dto in dtos {
                    out.push(dto.try_into()?);
                }
            }
            return Ok(out);
        }

        let id_set: std::collections::HashSet<Uuid> = message_ids.iter().copied().collect();
        let store = self.local_store.lock().expect("local store lock");
        Ok(store
            .messages
            .iter()
            .filter(|m| id_set.contains(&m.id))
            .cloned()
            .collect())
    }

    pub async fn list_user_read_message_ids(
        &self,
        access_token: &str,
        conversation_id: Uuid,
        user_id: Uuid,
        message_ids: &[Uuid],
    ) -> Result<std::collections::HashSet<Uuid>, SupabaseError> {
        if message_ids.is_empty() {
            return Ok(std::collections::HashSet::new());
        }
        if let Some(cfg) = &self.config {
            #[derive(Deserialize)]
            struct ReadIdRow {
                message_id: Uuid,
            }
            let mut out = std::collections::HashSet::new();
            for chunk in message_ids.chunks(50) {
                let ids: Vec<String> = chunk.iter().map(Uuid::to_string).collect();
                let resp = self
                    .http
                    .get(format!("{}/rest/v1/message_reads", cfg.url))
                    .query(&[
                        ("conversation_id", format!("eq.{conversation_id}")),
                        ("user_id", format!("eq.{user_id}")),
                        ("message_id", format!("in.({})", ids.join(","))),
                        ("select", "message_id".to_string()),
                    ])
                    .header("apikey", &cfg.anon_key)
                    .bearer_auth(access_token)
                    .send()
                    .await
                    .map_err(|_| SupabaseError::NetworkError)?;
                if !resp.status().is_success() {
                    let status = resp.status().as_u16();
                    let text = resp.text().await.unwrap_or_default();
                    if is_auth_error(status, &text) {
                        return Err(SupabaseError::AuthRejected(
                            "session expired, please log in again",
                        ));
                    }
                    return Err(SupabaseError::InvalidResponse);
                }
                let rows: Vec<ReadIdRow> = resp
                    .json()
                    .await
                    .map_err(|_| SupabaseError::InvalidResponse)?;
                out.extend(rows.into_iter().map(|r| r.message_id));
            }
            return Ok(out);
        }

        let id_set: std::collections::HashSet<Uuid> = message_ids.iter().copied().collect();
        let store = self.local_store.lock().expect("local store lock");
        Ok(store
            .reads
            .iter()
            .filter(|r| {
                r.conversation_id == conversation_id
                    && r.user_id == user_id
                    && id_set.contains(&r.message_id)
            })
            .map(|r| r.message_id)
            .collect())
    }

    pub async fn list_reactions_for_messages(
        &self,
        access_token: &str,
        conversation_id: Uuid,
        message_ids: &[Uuid],
    ) -> Result<Vec<MessageReactionRow>, SupabaseError> {
        #[derive(Deserialize)]
        struct RemoteReactionDto {
            conversation_id: Uuid,
            message_id: Uuid,
            user_id: Uuid,
            epoch: i32,
            nonce: String,
            ciphertext: String,
            signature: String,
            updated_at: chrono::DateTime<Utc>,
        }

        if message_ids.is_empty() {
            return Ok(Vec::new());
        }

        if let Some(cfg) = &self.config {
            let mut out = Vec::new();
            for chunk in message_ids.chunks(50) {
                let ids: Vec<String> = chunk.iter().map(Uuid::to_string).collect();
                let resp = self
                    .http
                    .get(format!("{}/rest/v1/message_reactions", cfg.url))
                    .query(&[
                        ("conversation_id", format!("eq.{conversation_id}")),
                        ("message_id", format!("in.({})", ids.join(","))),
                        ("select", "*".to_string()),
                    ])
                    .header("apikey", &cfg.anon_key)
                    .bearer_auth(access_token)
                    .send()
                    .await
                    .map_err(|_| SupabaseError::NetworkError)?;
                if !resp.status().is_success() {
                    let status = resp.status().as_u16();
                    let text = resp.text().await.unwrap_or_default();
                    if is_auth_error(status, &text) {
                        return Err(SupabaseError::AuthRejected(
                            "session expired, please log in again",
                        ));
                    }
                    return Err(SupabaseError::InvalidResponse);
                }
                let dtos: Vec<RemoteReactionDto> = resp
                    .json()
                    .await
                    .map_err(|_| SupabaseError::InvalidResponse)?;
                for dto in dtos {
                    out.push(MessageReactionRow {
                        conversation_id: dto.conversation_id,
                        message_id: dto.message_id,
                        user_id: dto.user_id,
                        epoch: dto.epoch,
                        nonce: pg_bytea_to_vec(&dto.nonce)?,
                        ciphertext: pg_bytea_to_vec(&dto.ciphertext)?,
                        signature: pg_bytea_to_vec(&dto.signature)?,
                        updated_at: dto.updated_at,
                    });
                }
            }
            return Ok(out);
        }

        let id_set: std::collections::HashSet<Uuid> = message_ids.iter().copied().collect();
        let store = self.local_store.lock().expect("local store lock");
        Ok(store
            .reactions
            .iter()
            .filter(|r| r.conversation_id == conversation_id && id_set.contains(&r.message_id))
            .cloned()
            .collect())
    }

    pub async fn upsert_message_reaction(
        &self,
        access_token: &str,
        row: &MessageReactionRow,
    ) -> Result<(), SupabaseError> {
        if let Some(cfg) = &self.config {
            let body = serde_json::json!({
                "conversation_id": row.conversation_id,
                "message_id": row.message_id,
                "user_id": row.user_id,
                "epoch": row.epoch,
                "nonce": vec_to_pg_bytea(&row.nonce),
                "ciphertext": vec_to_pg_bytea(&row.ciphertext),
                "signature": vec_to_pg_bytea(&row.signature),
                "updated_at": row.updated_at,
            });
            let resp = self
                .http
                .post(format!("{}/rest/v1/message_reactions", cfg.url))
                .query(&[("on_conflict", "conversation_id,message_id,user_id")])
                .header("apikey", &cfg.anon_key)
                .header("Prefer", "resolution=merge-duplicates")
                .bearer_auth(access_token)
                .json(&body)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected(
                        "session expired, please log in again",
                    ));
                }
                if status == 403 {
                    return Err(SupabaseError::Forbidden("reaction not permitted"));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            return Ok(());
        }

        let mut store = self.local_store.lock().expect("local store lock");
        let is_member = store
            .members
            .iter()
            .any(|m| m.conversation_id == row.conversation_id && m.user_id == row.user_id);
        if !is_member {
            return Err(SupabaseError::Forbidden("not a conversation member"));
        }
        let needs_rekey = store
            .conversations
            .get(&row.conversation_id)
            .map(|c| c.needs_rekey)
            .unwrap_or(true);
        if needs_rekey {
            return Err(SupabaseError::Forbidden("conversation needs rekey"));
        }
        let msg_valid = store.messages.iter().any(|m| {
            m.id == row.message_id
                && m.conversation_id == row.conversation_id
                && !m.is_removed
        });
        if !msg_valid {
            return Err(SupabaseError::Forbidden("target message unavailable or removed"));
        }
        if let Some(existing) = store.reactions.iter_mut().find(|r| {
            r.conversation_id == row.conversation_id
                && r.message_id == row.message_id
                && r.user_id == row.user_id
        }) {
            *existing = row.clone();
        } else {
            store.reactions.push(row.clone());
        }
        Ok(())
    }

    pub async fn delete_message_reaction(
        &self,
        access_token: &str,
        conversation_id: Uuid,
        message_id: Uuid,
        user_id: Uuid,
    ) -> Result<(), SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .delete(format!("{}/rest/v1/message_reactions", cfg.url))
                .query(&[
                    ("conversation_id", format!("eq.{conversation_id}")),
                    ("message_id", format!("eq.{message_id}")),
                    ("user_id", format!("eq.{user_id}")),
                ])
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                if is_auth_error(status, &text) {
                    return Err(SupabaseError::AuthRejected(
                        "session expired, please log in again",
                    ));
                }
                return Err(SupabaseError::Forbidden("cannot delete reaction"));
            }
            return Ok(());
        }

        let mut store = self.local_store.lock().expect("local store lock");
        let is_member = store
            .members
            .iter()
            .any(|m| m.conversation_id == conversation_id && m.user_id == user_id);
        if !is_member {
            return Err(SupabaseError::Forbidden("not a conversation member"));
        }
        store.reactions.retain(|r| {
            !(r.conversation_id == conversation_id
                && r.message_id == message_id
                && r.user_id == user_id)
        });
        Ok(())
    }
}
