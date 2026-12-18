use base64::{engine::general_purpose::STANDARD as B64, Engine};
use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;
use uuid::Uuid;

use super::*;
use crate::crypto::phone_drop::{
    hash_write_token, PhoneDropSender, PHONE_DROP_MAX_CIPHERTEXT_BYTES,
};
use crate::supabase::{
    PhoneDropChannelRow, PhoneDropItemRow, PhoneDropPhoneListEntry, SupabaseClient, SupabaseError,
};

pub const PHONE_DROP_TTL_HOURS: i64 = 24;
pub const PHONE_DROP_MAX_ACTIVE_ITEMS: usize = 50;
pub const PHONE_DROP_MAX_ACTIVE_BYTES: usize = 40 * 1024 * 1024;
pub const PHONE_DROP_INLINE_MAX_CIPHERTEXT_BYTES: usize = 131_072;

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
    sender: String,
    nonce: String,
    ciphertext: String,
    created_at: DateTime<Utc>,
    expires_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
struct RemotePhoneDropListEntryDto {
    id: Uuid,
    sender: String,
    byte_size: usize,
    nonce_b64: Option<String>,
    ciphertext_b64: Option<String>,
    created_at: DateTime<Utc>,
    expires_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
struct RemotePhoneDropGetItemDto {
    id: Uuid,
    sender: String,
    nonce_b64: String,
    ciphertext_b64: String,
    created_at: DateTime<Utc>,
    expires_at: DateTime<Utc>,
}

fn decode_pg_base64(raw: &str) -> Result<Vec<u8>, SupabaseError> {
    let cleaned: String = raw.chars().filter(|c| !c.is_ascii_whitespace()).collect();
    B64.decode(&cleaned).map_err(|_| SupabaseError::InvalidResponse)
}

fn parse_remote_item(r: RemotePhoneDropItemDto) -> Result<PhoneDropItemRow, SupabaseError> {
    let sender = PhoneDropSender::from_str_strict(&r.sender)
        .map_err(|_| SupabaseError::InvalidResponse)?;
    Ok(PhoneDropItemRow {
        id: r.id,
        channel_id: r.channel_id,
        user_id: r.user_id,
        sender,
        nonce: pg_bytea_to_vec(&r.nonce)?,
        ciphertext: pg_bytea_to_vec(&r.ciphertext)?,
        created_at: r.created_at,
        expires_at: r.expires_at,
    })
}

fn prune_and_check_caps(
    store: &mut crate::supabase::LocalLoopbackStore,
    channel_id: Uuid,
    new_ciphertext_len: usize,
    now: DateTime<Utc>,
) -> Result<(), SupabaseError> {
    store
        .phone_drop_items
        .retain(|item| !(item.channel_id == channel_id && item.expires_at <= now));

    let mut active_count = 0usize;
    let mut active_bytes = 0usize;
    for item in store
        .phone_drop_items
        .iter()
        .filter(|item| item.channel_id == channel_id)
    {
        active_count += 1;
        active_bytes = active_bytes.saturating_add(item.ciphertext.len());
    }

    if active_count >= PHONE_DROP_MAX_ACTIVE_ITEMS
        || active_bytes.saturating_add(new_ciphertext_len) > PHONE_DROP_MAX_ACTIVE_BYTES
    {
        return Err(SupabaseError::Conflict("TOO_MANY_REQUESTS"));
    }
    Ok(())
}

impl SupabaseClient {
    pub async fn get_phone_drop_channel(
        &self,
        access_token: &str,
        user_id: Uuid,
    ) -> Result<Option<PhoneDropChannelRow>, SupabaseError> {
        if self.config.is_some() {
            let query = [("user_id", format!("eq.{user_id}")), ("limit", "1".to_string())];
            let rows: Vec<RemotePhoneDropChannelDto> = self
                .postgrest_get_query_json("phone_drop_channels", &query, access_token)
                .await?;
            let Some(row) = rows.into_iter().next() else {
                return Ok(None);
            };
            return Ok(Some(PhoneDropChannelRow {
                id: row.id,
                user_id: row.user_id,
                write_token_hash: pg_bytea_to_vec(&row.write_token_hash)?,
                created_at: row.created_at,
            }));
        }

        let store = self.local_store.lock().expect("local store lock");
        Ok(store.phone_drop_channels.get(&user_id).cloned())
    }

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

        prune_and_check_caps(&mut store, channel_id, ciphertext.len(), now)?;

        store.phone_drop_items.push(PhoneDropItemRow {
            id: item_id,
            channel_id,
            user_id,
            sender: PhoneDropSender::Phone,
            nonce: nonce.to_vec(),
            ciphertext: ciphertext.to_vec(),
            created_at: now,
            expires_at: now + Duration::hours(PHONE_DROP_TTL_HOURS),
        });
        Ok(())
    }

    pub async fn send_phone_drop_from_desktop(
        &self,
        access_token: &str,
        user_id: Uuid,
        channel_id: Uuid,
        item_id: Uuid,
        nonce: &[u8; 12],
        ciphertext: &[u8],
    ) -> Result<PhoneDropItemRow, SupabaseError> {
        if ciphertext.len() < 17 || ciphertext.len() > PHONE_DROP_MAX_CIPHERTEXT_BYTES {
            return Err(SupabaseError::Forbidden("INVALID_CIPHERTEXT_SIZE"));
        }

        if self.config.is_some() {
            let body = serde_json::json!({
                "p_channel_id": channel_id,
                "p_item_id": item_id,
                "p_nonce_b64": B64.encode(nonce),
                "p_ciphertext_b64": B64.encode(ciphertext),
            });
            let (status, text) = self
                .postgrest_request(
                    reqwest::Method::POST,
                    "rpc/send_phone_drop_from_desktop",
                    access_token,
                    Some(&body),
                    &[],
                )
                .await?;
            if is_auth_error(status.as_u16(), &text) {
                return Err(SupabaseError::AuthRejected(
                    "session expired, please log in again",
                ));
            }
            if status.as_u16() == 403 || text.contains("FORBIDDEN") {
                return Err(SupabaseError::Forbidden("FORBIDDEN"));
            }
            if text.contains("TOO_MANY_REQUESTS") {
                return Err(SupabaseError::Conflict("TOO_MANY_REQUESTS"));
            }
            if !status.is_success() {
                return Err(SupabaseError::InvalidResponse);
            }
            let row: RemotePhoneDropItemDto =
                serde_json::from_str(&text).map_err(|_| SupabaseError::InvalidResponse)?;
            return parse_remote_item(row);
        }

        let now = Utc::now();
        let mut store = self.local_store.lock().expect("local store lock");
        let owns_channel = store
            .phone_drop_channels
            .get(&user_id)
            .is_some_and(|c| c.id == channel_id);
        if !owns_channel {
            return Err(SupabaseError::Forbidden("FORBIDDEN"));
        }

        prune_and_check_caps(&mut store, channel_id, ciphertext.len(), now)?;

        let row = PhoneDropItemRow {
            id: item_id,
            channel_id,
            user_id,
            sender: PhoneDropSender::Desktop,
            nonce: nonce.to_vec(),
            ciphertext: ciphertext.to_vec(),
            created_at: now,
            expires_at: now + Duration::hours(PHONE_DROP_TTL_HOURS),
        };
        store.phone_drop_items.push(row.clone());
        Ok(row)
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
                ("order", "created_at.asc,id.asc".to_string()),
            ];
            let rows: Vec<RemotePhoneDropItemDto> = self
                .postgrest_get_query_json("phone_drop_items", &query, access_token)
                .await?;
            return rows.into_iter().map(parse_remote_item).collect();
        }

        let now = Utc::now();
        let store = self.local_store.lock().expect("local store lock");
        let mut items: Vec<PhoneDropItemRow> = store
            .phone_drop_items
            .iter()
            .filter(|item| item.user_id == user_id && item.expires_at > now)
            .cloned()
            .collect();
        items.sort_by_key(|item| (item.created_at, item.id));
        Ok(items)
    }

    pub async fn get_phone_drop_item_by_id(
        &self,
        access_token: &str,
        user_id: Uuid,
        item_id: Uuid,
    ) -> Result<Option<PhoneDropItemRow>, SupabaseError> {
        if self.config.is_some() {
            let now_str = Utc::now().to_rfc3339();
            let query = [
                ("user_id", format!("eq.{user_id}")),
                ("id", format!("eq.{item_id}")),
                ("expires_at", format!("gt.{now_str}")),
                ("limit", "1".to_string()),
            ];
            let rows: Vec<RemotePhoneDropItemDto> = self
                .postgrest_get_query_json("phone_drop_items", &query, access_token)
                .await?;
            return rows.into_iter().next().map(parse_remote_item).transpose();
        }

        let now = Utc::now();
        let store = self.local_store.lock().expect("local store lock");
        Ok(store
            .phone_drop_items
            .iter()
            .find(|item| item.user_id == user_id && item.id == item_id && item.expires_at > now)
            .cloned())
    }

    pub async fn list_phone_drop_items_for_phone(
        &self,
        channel_id: Uuid,
        write_token: &[u8; 32],
        known_ids: &[Uuid],
    ) -> Result<Vec<PhoneDropPhoneListEntry>, SupabaseError> {
        if known_ids.len() > 200 {
            return Err(SupabaseError::Forbidden("INVALID_INPUT"));
        }

        if self.config.is_some() {
            let body = serde_json::json!({
                "p_channel_id": channel_id,
                "p_write_token_b64": B64.encode(write_token),
                "p_known_ids": known_ids,
            });
            let (status, text) = self
                .postgrest_anon_request(
                    reqwest::Method::POST,
                    "rpc/list_phone_drop_items",
                    Some(&body),
                    &[],
                )
                .await?;
            if status.as_u16() == 401 || status.as_u16() == 403 || text.contains("FORBIDDEN") {
                return Err(SupabaseError::Forbidden("FORBIDDEN"));
            }
            if !status.is_success() {
                return Err(SupabaseError::InvalidResponse);
            }
            let rows: Vec<RemotePhoneDropListEntryDto> =
                serde_json::from_str(&text).map_err(|_| SupabaseError::InvalidResponse)?;
            let mut out = Vec::with_capacity(rows.len());
            for r in rows {
                let sender = PhoneDropSender::from_str_strict(&r.sender)
                    .map_err(|_| SupabaseError::InvalidResponse)?;
                let nonce = r
                    .nonce_b64
                    .as_deref()
                    .map(decode_pg_base64)
                    .transpose()?;
                let ciphertext = r
                    .ciphertext_b64
                    .as_deref()
                    .map(decode_pg_base64)
                    .transpose()?;
                out.push(PhoneDropPhoneListEntry {
                    id: r.id,
                    sender,
                    byte_size: r.byte_size,
                    nonce,
                    ciphertext,
                    created_at: r.created_at,
                    expires_at: r.expires_at,
                });
            }
            return Ok(out);
        }

        let now = Utc::now();
        let token_hash = hash_write_token(write_token);
        let store = self.local_store.lock().expect("local store lock");
        let valid_channel = store
            .phone_drop_channels
            .values()
            .any(|c| c.id == channel_id && c.write_token_hash == token_hash.as_slice());
        if !valid_channel {
            return Err(SupabaseError::Forbidden("FORBIDDEN"));
        }

        let mut rows: Vec<&PhoneDropItemRow> = store
            .phone_drop_items
            .iter()
            .filter(|item| item.channel_id == channel_id && item.expires_at > now)
            .collect();
        rows.sort_by_key(|item| (item.created_at, item.id));

        Ok(rows
            .into_iter()
            .map(|item| {
                let inline = !known_ids.contains(&item.id)
                    && item.ciphertext.len() <= PHONE_DROP_INLINE_MAX_CIPHERTEXT_BYTES;
                PhoneDropPhoneListEntry {
                    id: item.id,
                    sender: item.sender,
                    byte_size: item.ciphertext.len(),
                    nonce: inline.then(|| item.nonce.clone()),
                    ciphertext: inline.then(|| item.ciphertext.clone()),
                    created_at: item.created_at,
                    expires_at: item.expires_at,
                }
            })
            .collect())
    }

    pub async fn get_phone_drop_item_for_phone(
        &self,
        channel_id: Uuid,
        write_token: &[u8; 32],
        item_id: Uuid,
    ) -> Result<Option<PhoneDropItemRow>, SupabaseError> {
        if self.config.is_some() {
            let body = serde_json::json!({
                "p_channel_id": channel_id,
                "p_write_token_b64": B64.encode(write_token),
                "p_item_id": item_id,
            });
            let (status, text) = self
                .postgrest_anon_request(
                    reqwest::Method::POST,
                    "rpc/get_phone_drop_item",
                    Some(&body),
                    &[],
                )
                .await?;
            if status.as_u16() == 401 || status.as_u16() == 403 || text.contains("FORBIDDEN") {
                return Err(SupabaseError::Forbidden("FORBIDDEN"));
            }
            if !status.is_success() {
                return Err(SupabaseError::InvalidResponse);
            }
            let rows: Vec<RemotePhoneDropGetItemDto> =
                serde_json::from_str(&text).map_err(|_| SupabaseError::InvalidResponse)?;
            let Some(r) = rows.into_iter().next() else {
                return Ok(None);
            };
            let sender = PhoneDropSender::from_str_strict(&r.sender)
                .map_err(|_| SupabaseError::InvalidResponse)?;
            let nonce = decode_pg_base64(&r.nonce_b64)?;
            let ciphertext = decode_pg_base64(&r.ciphertext_b64)?;
            return Ok(Some(PhoneDropItemRow {
                id: r.id,
                channel_id,
                user_id: Uuid::nil(),
                sender,
                nonce,
                ciphertext,
                created_at: r.created_at,
                expires_at: r.expires_at,
            }));
        }

        let now = Utc::now();
        let token_hash = hash_write_token(write_token);
        let store = self.local_store.lock().expect("local store lock");
        let valid_channel = store
            .phone_drop_channels
            .values()
            .any(|c| c.id == channel_id && c.write_token_hash == token_hash.as_slice());
        if !valid_channel {
            return Err(SupabaseError::Forbidden("FORBIDDEN"));
        }

        Ok(store
            .phone_drop_items
            .iter()
            .find(|item| {
                item.channel_id == channel_id && item.id == item_id && item.expires_at > now
            })
            .cloned())
    }

    pub async fn unpair_phone_drop_by_token(
        &self,
        channel_id: Uuid,
        write_token: &[u8; 32],
    ) -> Result<(), SupabaseError> {
        if self.config.is_some() {
            let body = serde_json::json!({
                "p_channel_id": channel_id,
                "p_write_token_b64": B64.encode(write_token),
            });
            let (status, text) = self
                .postgrest_anon_request(
                    reqwest::Method::POST,
                    "rpc/unpair_phone_drop",
                    Some(&body),
                    &[],
                )
                .await?;
            if status.as_u16() == 401 || status.as_u16() == 403 || text.contains("FORBIDDEN") {
                return Err(SupabaseError::Forbidden("FORBIDDEN"));
            }
            if !status.is_success() {
                return Err(SupabaseError::InvalidResponse);
            }
            return Ok(());
        }

        let token_hash = hash_write_token(write_token);
        let mut store = self.local_store.lock().expect("local store lock");
        let user_id = store
            .phone_drop_channels
            .values()
            .find(|c| c.id == channel_id && c.write_token_hash == token_hash.as_slice())
            .map(|c| c.user_id)
            .ok_or(SupabaseError::Forbidden("FORBIDDEN"))?;
        store.phone_drop_channels.remove(&user_id);
        store
            .phone_drop_items
            .retain(|item| item.channel_id != channel_id);
        Ok(())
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

#[cfg(test)]
mod tests {
    use super::decode_pg_base64;

    #[test]
    fn decode_pg_base64_strips_postgres_newlines() {
        assert_eq!(decode_pg_base64("SGVs\nbG8=\n").unwrap(), b"Hello");
    }
}
