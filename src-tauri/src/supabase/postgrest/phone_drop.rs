use base64::{engine::general_purpose::STANDARD as B64, Engine};
use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;
use uuid::Uuid;

use super::*;
use crate::crypto::phone_drop::{hash_write_token, PHONE_DROP_MAX_CIPHERTEXT_BYTES};
use crate::supabase::{PhoneDropChannelRow, PhoneDropItemRow, SupabaseClient, SupabaseError};

#[derive(Debug, Deserialize)]
struct RemotePhoneDropChannelDto {
    id: Uuid,
    user_id: Uuid,
    write_token_hash: String,
    created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
struct RemotePhoneDropItemDto {
    id: Uuid,
    channel_id: Uuid,
    user_id: Uuid,
    nonce: String,
    ciphertext: String,
    created_at: DateTime<Utc>,
    expires_at: DateTime<Utc>,
}

impl SupabaseClient {
    pub async fn upsert_phone_drop_channel(
        &self,
        access_token: &str,
        user_id: Uuid,
        channel_id: Uuid,
        write_token_hash: &[u8; 32],
    ) -> Result<PhoneDropChannelRow, SupabaseError> {
        if self.config.is_some() {
            let delete_path = format!("phone_drop_channels?user_id=eq.{user_id}");
            let (del_status, del_text) = self
                .postgrest_request(reqwest::Method::DELETE, &delete_path, access_token, None, &[])
                .await?;
            if is_auth_error(del_status.as_u16(), &del_text) {
                return Err(SupabaseError::AuthRejected(
                    "session expired, please log in again",
                ));
            }
            if !del_status.is_success() {
                return Err(SupabaseError::InvalidResponse);
            }

            let body = serde_json::json!({
                "id": channel_id,
                "user_id": user_id,
                "write_token_hash": vec_to_pg_bytea(write_token_hash),
            });
            let (status, text) = self
                .postgrest_request(
                    reqwest::Method::POST,
                    "phone_drop_channels",
                    access_token,
                    Some(&body),
                    &[("Prefer", "return=representation")],
                )
                .await?;
            if is_auth_error(status.as_u16(), &text) {
                return Err(SupabaseError::AuthRejected(
                    "session expired, please log in again",
                ));
            }
            if !status.is_success() {
                return Err(SupabaseError::InvalidResponse);
            }
            let rows: Vec<RemotePhoneDropChannelDto> =
                serde_json::from_str(&text).map_err(|_| SupabaseError::InvalidResponse)?;
            let row = rows.into_iter().next().ok_or(SupabaseError::InvalidResponse)?;
            return Ok(PhoneDropChannelRow {
                id: row.id,
                user_id: row.user_id,
                write_token_hash: pg_bytea_to_vec(&row.write_token_hash)?,
                created_at: row.created_at,
            });
        }

        let mut store = self.local_store.lock().expect("local store lock");
        store.phone_drop_items.retain(|item| item.user_id != user_id);
        let row = PhoneDropChannelRow {
            id: channel_id,
            user_id,
            write_token_hash: write_token_hash.to_vec(),
            created_at: Utc::now(),
        };
        store.phone_drop_channels.insert(user_id, row.clone());
        Ok(row)
    }

    pub async fn delete_phone_drop_channel(
        &self,
        access_token: &str,
        user_id: Uuid,
    ) -> Result<(), SupabaseError> {
        if self.config.is_some() {
            let path = format!("phone_drop_channels?user_id=eq.{user_id}");
            let (status, text) = self
                .postgrest_request(reqwest::Method::DELETE, &path, access_token, None, &[])
                .await?;
            if is_auth_error(status.as_u16(), &text) {
                return Err(SupabaseError::AuthRejected(
                    "session expired, please log in again",
                ));
            }
            if !status.is_success() {
                return Err(SupabaseError::InvalidResponse);
            }
            return Ok(());
        }

        let mut store = self.local_store.lock().expect("local store lock");
        store.phone_drop_channels.remove(&user_id);
        store.phone_drop_items.retain(|item| item.user_id != user_id);
        Ok(())
    }

    pub async fn submit_phone_drop(
        &self,
        channel_id: Uuid,
        write_token: &[u8; 32],
        item_id: Uuid,
        nonce: &[u8; 12],
        ciphertext: &[u8],
    ) -> Result<(), SupabaseError> {
        if ciphertext.len() < 17 || ciphertext.len() > PHONE_DROP_MAX_CIPHERTEXT_BYTES {
            return Err(SupabaseError::Forbidden("INVALID_CIPHERTEXT_SIZE"));
        }

        if self.config.is_some() {
            let body = serde_json::json!({
                "p_channel_id": channel_id,
                "p_write_token_b64": B64.encode(write_token),
                "p_item_id": item_id,
                "p_nonce_b64": B64.encode(nonce),
                "p_ciphertext_b64": B64.encode(ciphertext),
            });
            let (status, text) = self
                .postgrest_anon_request(
                    reqwest::Method::POST,
                    "rpc/submit_phone_drop",
                    Some(&body),
                    &[],
                )
                .await?;
            if status.as_u16() == 401 || status.as_u16() == 403 || text.contains("FORBIDDEN") {
                return Err(SupabaseError::Forbidden("FORBIDDEN"));
            }
            if text.contains("TOO_MANY_REQUESTS") {
                return Err(SupabaseError::Conflict("TOO_MANY_REQUESTS"));
            }
            if !status.is_success() {
                return Err(SupabaseError::InvalidResponse);
            }
            return Ok(());
        }

        let now = Utc::now();
        let token_hash = hash_write_token(write_token);
        let mut store = self.local_store.lock().expect("local store lock");
        let user_id = store
            .phone_drop_channels
            .values()
            .find(|c| c.id == channel_id && c.write_token_hash == token_hash.as_slice())
            .map(|c| c.user_id)
            .ok_or(SupabaseError::Forbidden("FORBIDDEN"))?;

        store
            .phone_drop_items
            .retain(|item| !(item.channel_id == channel_id && item.expires_at <= now));

        let active_count = store
            .phone_drop_items
            .iter()
            .filter(|item| item.channel_id == channel_id)
            .count();
        if active_count >= 20 {
            return Err(SupabaseError::Conflict("TOO_MANY_REQUESTS"));
        }

        store.phone_drop_items.push(PhoneDropItemRow {
            id: item_id,
            channel_id,
            user_id,
            nonce: nonce.to_vec(),
            ciphertext: ciphertext.to_vec(),
            created_at: now,
            expires_at: now + Duration::minutes(15),
        });
        Ok(())
    }

    pub async fn list_phone_drop_items(
        &self,
        access_token: &str,
        user_id: Uuid,
    ) -> Result<Vec<PhoneDropItemRow>, SupabaseError> {
        if self.config.is_some() {
            let now_str = Utc::now().to_rfc3339();
            let query = [
                ("user_id", format!("eq.{user_id}")),
                ("expires_at", format!("gt.{now_str}")),
                ("order", "created_at.asc".to_string()),
            ];
            let rows: Vec<RemotePhoneDropItemDto> = self
                .postgrest_get_query_json("phone_drop_items", &query, access_token)
                .await?;
            let mut out = Vec::with_capacity(rows.len());
            for r in rows {
                out.push(PhoneDropItemRow {
                    id: r.id,
                    channel_id: r.channel_id,
                    user_id: r.user_id,
                    nonce: pg_bytea_to_vec(&r.nonce)?,
                    ciphertext: pg_bytea_to_vec(&r.ciphertext)?,
                    created_at: r.created_at,
                    expires_at: r.expires_at,
                });
            }
            return Ok(out);
        }

        let now = Utc::now();
        let store = self.local_store.lock().expect("local store lock");
        let mut items: Vec<PhoneDropItemRow> = store
            .phone_drop_items
            .iter()
            .filter(|item| item.user_id == user_id && item.expires_at > now)
            .cloned()
            .collect();
        items.sort_by_key(|item| item.created_at);
        Ok(items)
    }

    pub async fn delete_phone_drop_item(
        &self,
        access_token: &str,
        item_id: Uuid,
    ) -> Result<(), SupabaseError> {
        if self.config.is_some() {
            let path = format!("phone_drop_items?id=eq.{item_id}");
            let (status, text) = self
                .postgrest_request(reqwest::Method::DELETE, &path, access_token, None, &[])
                .await?;
            if is_auth_error(status.as_u16(), &text) {
                return Err(SupabaseError::AuthRejected(
                    "session expired, please log in again",
                ));
            }
            if !status.is_success() {
                return Err(SupabaseError::InvalidResponse);
            }
            return Ok(());
        }

        let mut store = self.local_store.lock().expect("local store lock");
        store.phone_drop_items.retain(|item| item.id != item_id);
        Ok(())
    }
}
