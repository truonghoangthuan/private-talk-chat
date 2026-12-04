use std::future::Future;

use chrono::Utc;
use futures_util::future::try_join_all;
use uuid::Uuid;

use super::*;
use crate::supabase::{
    ConversationMemberKeyRow, ConversationMemberRow, ConversationRow, MessageReactionRow,
    MessageReadRow, MessageRow, PinnedMessageRow, PollClosureRow, PollVoteRow, ProfileRow,
    SupabaseClient, SupabaseError,
};

async fn run_chunked<'a, T, F, Fut>(ids: &'a [Uuid], fetch: F) -> Result<Vec<T>, SupabaseError>
where
    F: Fn(&'a [Uuid]) -> Fut,
    Fut: Future<Output = Result<Vec<T>, SupabaseError>>,
{
    let chunks: Vec<&'a [Uuid]> = ids.chunks(50).collect();
    if chunks.len() <= 1 {
        return match chunks.first() {
            Some(chunk) => fetch(chunk).await,
            None => Ok(Vec::new()),
        };
    }
    let pages = try_join_all(chunks.into_iter().map(fetch)).await?;
    let total: usize = pages.iter().map(Vec::len).sum();
    let mut out = Vec::with_capacity(total);
    for mut page in pages {
        out.append(&mut page);
    }
    Ok(out)
}

impl SupabaseClient {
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
                "expires_at": msg.expires_at,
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
        if is_direct_conversation_blocked(&store, msg.conversation_id, msg.sender_id) {
            return Err(SupabaseError::Forbidden("direct conversation is blocked"));
        }
        if let Some(conv) = store.conversations.get(&msg.conversation_id) {
            if conv.needs_rekey {
                return Err(SupabaseError::Forbidden(
                    "group requires rekey before sending messages",
                ));
            }
            if let Some(ttl) = conv.disappearing_ttl_seconds {
                let now = Utc::now();
                let Some(exp) = msg.expires_at else {
                    return Err(SupabaseError::Forbidden("expires_at required by disappearing timer"));
                };
                if exp <= now - chrono::Duration::seconds(60)
                    || exp > now + chrono::Duration::seconds(i64::from(ttl) + 300)
                {
                    return Err(SupabaseError::Forbidden("expires_at out of allowed timer window"));
                }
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
        before_id: Option<Uuid>,
    ) -> Result<Vec<MessageRow>, SupabaseError> {
        let clamped_limit = limit.clamp(1, 100);
        if let Some(cfg) = &self.config {
            let conv_filter = format!("eq.{conversation_id}");
            let limit_str = clamped_limit.to_string();
            let mut params: Vec<(&str, String)> = vec![
                ("conversation_id", conv_filter),
                ("order", "created_at.desc,id.desc".to_string()),
                ("limit", limit_str),
            ];
            if let Some(b) = before {
                let ts = b.to_rfc3339_opts(chrono::SecondsFormat::AutoSi, true);
                if let Some(bid) = before_id {
                    params.push((
                        "or",
                        format!("(created_at.lt.{ts},and(created_at.eq.{ts},id.lt.{bid}))"),
                    ));
                } else {
                    params.push(("created_at", format!("lt.{ts}")));
                }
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

        let now = Utc::now();
        let store = self.local_store.lock().expect("local store lock");
        let mut msgs: Vec<MessageRow> = store
            .messages
            .iter()
            .filter(|m| m.conversation_id == conversation_id)
            .filter(|m| !m.expires_at.is_some_and(|exp| exp <= now))
            .filter(|m| match (before, before_id) {
                (Some(b), Some(bid)) => {
                    m.created_at < b || (m.created_at == b && m.id < bid)
                }
                (Some(b), None) => m.created_at < b,
                (None, _) => true,
            })
            .cloned()
            .collect();
        msgs.sort_by(|a, b| {
            a.created_at
                .cmp(&b.created_at)
                .then_with(|| a.id.cmp(&b.id))
        });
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
                (
                    "or",
                    format!(
                        "(created_at.lt.{target_ts},and(created_at.eq.{target_ts},id.lte.{}))",
                        target.id
                    ),
                ),
                ("order", "created_at.desc,id.desc".to_string()),
                ("limit", half_before.to_string()),
            ];
            let after_params: Vec<(&str, String)> = vec![
                ("conversation_id", conv_filter),
                (
                    "or",
                    format!(
                        "(created_at.gt.{target_ts},and(created_at.eq.{target_ts},id.gt.{}))",
                        target.id
                    ),
                ),
                ("order", "created_at.asc,id.asc".to_string()),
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

        let now = Utc::now();
        let store = self.local_store.lock().expect("local store lock");
        let mut before: Vec<MessageRow> = store
            .messages
            .iter()
            .filter(|m| {
                m.conversation_id == conversation_id
                    && !m.expires_at.is_some_and(|exp| exp <= now)
                    && (m.created_at < target.created_at
                        || (m.created_at == target.created_at && m.id <= target.id))
            })
            .cloned()
            .collect();
        before.sort_by(|a, b| {
            a.created_at
                .cmp(&b.created_at)
                .then_with(|| a.id.cmp(&b.id))
        });
        if before.len() > half_before as usize {
            before = before.split_off(before.len() - half_before as usize);
        }
        let mut after: Vec<MessageRow> = store
            .messages
            .iter()
            .filter(|m| {
                m.conversation_id == conversation_id
                    && !m.expires_at.is_some_and(|exp| exp <= now)
                    && (m.created_at > target.created_at
                        || (m.created_at == target.created_at && m.id > target.id))
            })
            .cloned()
            .collect();
        after.sort_by(|a, b| {
            a.created_at
                .cmp(&b.created_at)
                .then_with(|| a.id.cmp(&b.id))
        });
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
        let now = Utc::now();
        for msg in &store.messages {
            if !my_convs.contains(&msg.conversation_id)
                || msg.expires_at.is_some_and(|exp| exp <= now)
            {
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

        let now = Utc::now();
        let store = self.local_store.lock().expect("local store lock");
        let caller_uid = access_token
            .strip_prefix("local-access-")
            .and_then(|s| Uuid::parse_str(s).ok());
        store
            .messages
            .iter()
            .find(|m| {
                m.id == message_id
                    && !m.expires_at.is_some_and(|exp| exp <= now)
                    && caller_uid.map_or(true, |uid| {
                        store
                            .members
                            .iter()
                            .any(|mem| mem.conversation_id == m.conversation_id && mem.user_id == uid)
                    })
            })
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
        store.poll_votes.retain(|v| v.message_id != message_id);
        store.poll_closures.retain(|c| c.message_id != message_id);
        Ok(old_path)
    }

    pub async fn rpc_remove_sent_messages_batch(
        &self,
        access_token: &str,
        caller_id: Uuid,
        conversation_id: Uuid,
        message_ids: &[Uuid],
    ) -> Result<Vec<(Uuid, Option<String>)>, SupabaseError> {
        #[derive(Deserialize)]
        struct BatchRemovedRow {
            id: Uuid,
            media_object_path: Option<String>,
        }

        if message_ids.is_empty() || message_ids.len() > 100 {
            return Err(SupabaseError::Conflict("BATCH_LIMIT_EXCEEDED"));
        }

        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/remove_sent_messages_batch", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({
                    "p_conversation_id": conversation_id,
                    "p_message_ids": message_ids,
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
                if text.contains("BATCH_LIMIT_EXCEEDED") {
                    return Err(SupabaseError::Conflict("BATCH_LIMIT_EXCEEDED"));
                }
                return Err(SupabaseError::Forbidden("cannot remove messages"));
            }
            let rows: Vec<BatchRemovedRow> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return Ok(rows
                .into_iter()
                .map(|r| (r.id, r.media_object_path))
                .collect());
        }

        let mut store = self.local_store.lock().expect("local store lock");
        let is_member = store
            .members
            .iter()
            .any(|m| m.conversation_id == conversation_id && m.user_id == caller_id);
        if !is_member {
            return Err(SupabaseError::Forbidden("NOT_CONVERSATION_MEMBER"));
        }
        let id_set: std::collections::HashSet<Uuid> = message_ids.iter().copied().collect();
        let has_forbidden = store.messages.iter().any(|m| {
            id_set.contains(&m.id)
                && (m.conversation_id != conversation_id
                    || (!m.is_removed && m.sender_id != caller_id))
        });
        if has_forbidden {
            return Err(SupabaseError::Forbidden("FORBIDDEN_MESSAGE_REMOVE"));
        }

        let now = Utc::now();
        let mut removed = Vec::new();
        let mut removed_ids = std::collections::HashSet::new();
        for msg in &mut store.messages {
            if msg.conversation_id == conversation_id
                && id_set.contains(&msg.id)
                && msg.sender_id == caller_id
                && !msg.is_removed
            {
                let old_path = msg.media_object_path.take();
                msg.ciphertext = None;
                msg.nonce = None;
                msg.signature = None;
                msg.media_object_path = None;
                msg.is_removed = true;
                msg.removed_at = Some(now);
                removed_ids.insert(msg.id);
                removed.push((msg.id, old_path));
            }
        }
        if !removed_ids.is_empty() {
            store
                .pinned_messages
                .retain(|p| !(p.conversation_id == conversation_id && removed_ids.contains(&p.message_id)));
            store
                .reactions
                .retain(|r| !(r.conversation_id == conversation_id && removed_ids.contains(&r.message_id)));
            store
                .poll_votes
                .retain(|v| !(v.conversation_id == conversation_id && removed_ids.contains(&v.message_id)));
            store
                .poll_closures
                .retain(|c| !(c.conversation_id == conversation_id && removed_ids.contains(&c.message_id)));
        }
        Ok(removed)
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
            return run_chunked(message_ids, |chunk| async move {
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
                resp.json()
                    .await
                    .map_err(|_| SupabaseError::InvalidResponse)
            })
            .await;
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

        let now = Utc::now();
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
                    && !m.expires_at.is_some_and(|exp| exp <= now)
                    && !existing.contains(&m.id)
                    && (m.created_at < cutoff_ts
                        || (m.created_at == cutoff_ts && m.id <= up_to_message_id))
            })
            .map(|m| m.id)
            .collect();
        let inserted = to_insert.len() as u32;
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
                    && !m.expires_at.is_some_and(|exp| exp <= now)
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

        let now = Utc::now();
        let mut map: std::collections::HashMap<Uuid, u32> =
            my_convs.iter().map(|&id| (id, 0)).collect();
        for m in &store.messages {
            if map.contains_key(&m.conversation_id)
                && m.sender_id != caller_id
                && !m.is_removed
                && !m.expires_at.is_some_and(|exp| exp <= now)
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
            return run_chunked(user_ids, |chunk| async move {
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
                rows.into_iter().map(TryInto::try_into).collect()
            })
            .await;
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
            let mut rows: Vec<RemoteConversationDto> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return rows
                .pop()
                .map(TryInto::try_into)
                .transpose()?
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
            return run_chunked(conversation_ids, |chunk| async move {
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
                resp.json()
                    .await
                    .map_err(|_| SupabaseError::InvalidResponse)
            })
            .await;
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
            return run_chunked(conversation_ids, |chunk| async move {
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
                dtos.into_iter().map(TryInto::try_into).collect()
            })
            .await;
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
            return run_chunked(message_ids, |chunk| async move {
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
                dtos.into_iter().map(TryInto::try_into).collect()
            })
            .await;
        }

        let now = Utc::now();
        let id_set: std::collections::HashSet<Uuid> = message_ids.iter().copied().collect();
        let store = self.local_store.lock().expect("local store lock");
        Ok(store
            .messages
            .iter()
            .filter(|m| id_set.contains(&m.id) && !m.expires_at.is_some_and(|exp| exp <= now))
            .cloned()
            .collect())
    }

    pub async fn rpc_purge_expired_messages(
        &self,
        access_token: &str,
        caller_id: Uuid,
        conversation_id: Option<Uuid>,
    ) -> Result<Vec<(Uuid, Uuid, Option<String>)>, SupabaseError> {
        #[derive(Deserialize)]
        struct PurgedExpiredRow {
            id: Uuid,
            conversation_id: Uuid,
            media_object_path: Option<String>,
        }

        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/purge_expired_messages", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({ "p_conv_id": conversation_id }))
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
                if status == 403 || text.contains("FORBIDDEN") || text.contains("42501") {
                    return Err(SupabaseError::Forbidden("cannot purge expired messages"));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            let rows: Vec<PurgedExpiredRow> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return Ok(rows
                .into_iter()
                .map(|r| (r.id, r.conversation_id, r.media_object_path))
                .collect());
        }

        let mut store = self.local_store.lock().expect("local store lock");
        if let Some(cid) = conversation_id {
            if !store
                .members
                .iter()
                .any(|m| m.conversation_id == cid && m.user_id == caller_id)
            {
                return Err(SupabaseError::Forbidden("NOT_A_MEMBER"));
            }
        }
        let my_convs: std::collections::HashSet<Uuid> = store
            .members
            .iter()
            .filter(|m| m.user_id == caller_id)
            .map(|m| m.conversation_id)
            .collect();
        let now = Utc::now();
        let mut purged: Vec<(Uuid, Uuid, Option<String>)> = Vec::new();
        let mut purged_ids: std::collections::HashSet<Uuid> = std::collections::HashSet::new();
        store.messages.retain(|m| {
            let should_delete = m.expires_at.is_some_and(|exp| exp <= now)
                && conversation_id.map_or(true, |c| m.conversation_id == c)
                && my_convs.contains(&m.conversation_id);
            if should_delete {
                purged_ids.insert(m.id);
                purged.push((m.id, m.conversation_id, m.media_object_path.clone()));
                false
            } else {
                true
            }
        });
        if !purged_ids.is_empty() {
            store.pinned_messages.retain(|p| !purged_ids.contains(&p.message_id));
            store.reads.retain(|r| !purged_ids.contains(&r.message_id));
            store.reactions.retain(|r| !purged_ids.contains(&r.message_id));
            store.poll_votes.retain(|v| !purged_ids.contains(&v.message_id));
            store.poll_closures.retain(|c| !purged_ids.contains(&c.message_id));
        }
        Ok(purged)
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
            let rows = run_chunked(message_ids, |chunk| async move {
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
                Ok(rows.into_iter().map(|r| r.message_id).collect())
            })
            .await?;
            return Ok(rows.into_iter().collect());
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
            return run_chunked(message_ids, |chunk| async move {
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
                dtos.into_iter()
                    .map(|dto| {
                        Ok(MessageReactionRow {
                            conversation_id: dto.conversation_id,
                            message_id: dto.message_id,
                            user_id: dto.user_id,
                            epoch: dto.epoch,
                            nonce: pg_bytea_to_vec(&dto.nonce)?,
                            ciphertext: pg_bytea_to_vec(&dto.ciphertext)?,
                            signature: pg_bytea_to_vec(&dto.signature)?,
                            updated_at: dto.updated_at,
                        })
                    })
                    .collect()
            })
            .await;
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
        if is_direct_conversation_blocked(&store, row.conversation_id, row.user_id) {
            return Err(SupabaseError::Forbidden("direct conversation is blocked"));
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

    pub async fn count_unread_messages_after(
        &self,
        access_token: &str,
        conversation_id: Uuid,
        user_id: Uuid,
        created_at: chrono::DateTime<Utc>,
        message_id: Uuid,
    ) -> Result<u32, SupabaseError> {
        if let Some(cfg) = &self.config {
            let ts = created_at.to_rfc3339();
            let or_filter = format!("(created_at.gt.{ts},and(created_at.eq.{ts},id.gt.{message_id}))");
            let resp = self
                .http
                .head(format!("{}/rest/v1/messages", cfg.url))
                .header("apikey", &cfg.anon_key)
                .header("Prefer", "count=exact")
                .bearer_auth(access_token)
                .query(&[
                    ("conversation_id", format!("eq.{conversation_id}")),
                    ("sender_id", format!("neq.{user_id}")),
                    ("is_removed", "eq.false".to_string()),
                    ("or", or_filter),
                ])
                .send()
                .await
                .map_err(|_| SupabaseError::NetworkError)?;
            if !resp.status().is_success() {
                return Err(SupabaseError::Forbidden("cannot count unread messages"));
            }
            let total = resp
                .headers()
                .get("content-range")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.rsplit('/').next())
                .and_then(|n| n.parse::<u32>().ok())
                .unwrap_or(0);
            return Ok(total);
        }

        let now = Utc::now();
        let store = self.local_store.lock().expect("local store lock");
        let count = store
            .messages
            .iter()
            .filter(|m| {
                m.conversation_id == conversation_id
                    && m.sender_id != user_id
                    && !m.is_removed
                    && !m.expires_at.is_some_and(|exp| exp <= now)
                    && (m.created_at > created_at
                        || (m.created_at == created_at && m.id > message_id))
            })
            .count();
        Ok(u32::try_from(count).unwrap_or(u32::MAX))
    }

    pub async fn list_poll_votes_for_messages(
        &self,
        access_token: &str,
        conversation_id: Uuid,
        message_ids: &[Uuid],
    ) -> Result<Vec<PollVoteRow>, SupabaseError> {
        #[derive(Deserialize)]
        struct RemotePollVoteDto {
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
            return run_chunked(message_ids, |chunk| async move {
                let ids: Vec<String> = chunk.iter().map(Uuid::to_string).collect();
                let resp = self
                    .http
                    .get(format!("{}/rest/v1/poll_votes", cfg.url))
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
                let dtos: Vec<RemotePollVoteDto> = resp
                    .json()
                    .await
                    .map_err(|_| SupabaseError::InvalidResponse)?;
                dtos.into_iter()
                    .map(|dto| {
                        Ok(PollVoteRow {
                            conversation_id: dto.conversation_id,
                            message_id: dto.message_id,
                            user_id: dto.user_id,
                            epoch: dto.epoch,
                            nonce: pg_bytea_to_vec(&dto.nonce)?,
                            ciphertext: pg_bytea_to_vec(&dto.ciphertext)?,
                            signature: pg_bytea_to_vec(&dto.signature)?,
                            updated_at: dto.updated_at,
                        })
                    })
                    .collect()
            })
            .await;
        }

        let id_set: std::collections::HashSet<Uuid> = message_ids.iter().copied().collect();
        let store = self.local_store.lock().expect("local store lock");
        Ok(store
            .poll_votes
            .iter()
            .filter(|v| v.conversation_id == conversation_id && id_set.contains(&v.message_id))
            .cloned()
            .collect())
    }

    pub async fn upsert_poll_vote(
        &self,
        access_token: &str,
        row: &PollVoteRow,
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
                .post(format!("{}/rest/v1/poll_votes", cfg.url))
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
                return Err(SupabaseError::Forbidden("cannot upsert poll vote"));
            }
            return Ok(());
        }

        let mut store = self.local_store.lock().expect("local store lock");
        let conv = store
            .conversations
            .get(&row.conversation_id)
            .ok_or(SupabaseError::NotFound("conversation"))?;
        if !conv.is_group {
            return Err(SupabaseError::Forbidden("polls require a group conversation"));
        }
        if conv.needs_rekey {
            return Err(SupabaseError::Forbidden("conversation needs rekey"));
        }
        let is_member = store
            .members
            .iter()
            .any(|m| m.conversation_id == row.conversation_id && m.user_id == row.user_id);
        if !is_member {
            return Err(SupabaseError::Forbidden("not a conversation member"));
        }
        let msg_valid = store.messages.iter().any(|m| {
            m.id == row.message_id
                && m.conversation_id == row.conversation_id
                && !m.is_removed
        });
        if !msg_valid {
            return Err(SupabaseError::Forbidden("target poll unavailable or removed"));
        }
        if let Some(existing) = store.poll_votes.iter_mut().find(|v| {
            v.conversation_id == row.conversation_id
                && v.message_id == row.message_id
                && v.user_id == row.user_id
        }) {
            *existing = row.clone();
        } else {
            store.poll_votes.push(row.clone());
        }
        Ok(())
    }

    pub async fn delete_poll_vote(
        &self,
        access_token: &str,
        conversation_id: Uuid,
        message_id: Uuid,
        user_id: Uuid,
    ) -> Result<(), SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .delete(format!("{}/rest/v1/poll_votes", cfg.url))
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
                return Err(SupabaseError::Forbidden("cannot delete poll vote"));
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
        store.poll_votes.retain(|v| {
            !(v.conversation_id == conversation_id
                && v.message_id == message_id
                && v.user_id == user_id)
        });
        Ok(())
    }

    pub async fn list_poll_closures_for_messages(
        &self,
        access_token: &str,
        conversation_id: Uuid,
        message_ids: &[Uuid],
    ) -> Result<Vec<PollClosureRow>, SupabaseError> {
        #[derive(Deserialize)]
        struct RemotePollClosureDto {
            conversation_id: Uuid,
            message_id: Uuid,
            closed_by: Uuid,
            epoch: i32,
            signature: String,
            closed_at: chrono::DateTime<Utc>,
        }

        if message_ids.is_empty() {
            return Ok(Vec::new());
        }

        if let Some(cfg) = &self.config {
            return run_chunked(message_ids, |chunk| async move {
                let ids: Vec<String> = chunk.iter().map(Uuid::to_string).collect();
                let resp = self
                    .http
                    .get(format!("{}/rest/v1/poll_closures", cfg.url))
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
                let dtos: Vec<RemotePollClosureDto> = resp
                    .json()
                    .await
                    .map_err(|_| SupabaseError::InvalidResponse)?;
                dtos.into_iter()
                    .map(|dto| {
                        Ok(PollClosureRow {
                            conversation_id: dto.conversation_id,
                            message_id: dto.message_id,
                            closed_by: dto.closed_by,
                            epoch: dto.epoch,
                            signature: pg_bytea_to_vec(&dto.signature)?,
                            closed_at: dto.closed_at,
                        })
                    })
                    .collect()
            })
            .await;
        }

        let id_set: std::collections::HashSet<Uuid> = message_ids.iter().copied().collect();
        let store = self.local_store.lock().expect("local store lock");
        Ok(store
            .poll_closures
            .iter()
            .filter(|c| c.conversation_id == conversation_id && id_set.contains(&c.message_id))
            .cloned()
            .collect())
    }

    pub async fn insert_poll_closure(
        &self,
        access_token: &str,
        row: &PollClosureRow,
    ) -> Result<(), SupabaseError> {
        if let Some(cfg) = &self.config {
            let body = serde_json::json!({
                "conversation_id": row.conversation_id,
                "message_id": row.message_id,
                "closed_by": row.closed_by,
                "epoch": row.epoch,
                "signature": vec_to_pg_bytea(&row.signature),
                "closed_at": row.closed_at,
            });
            let resp = self
                .http
                .post(format!("{}/rest/v1/poll_closures", cfg.url))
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
                    return Err(SupabaseError::AuthRejected(
                        "session expired, please log in again",
                    ));
                }
                return Err(SupabaseError::Forbidden("cannot close poll"));
            }
            return Ok(());
        }

        let mut store = self.local_store.lock().expect("local store lock");
        let conv = store
            .conversations
            .get(&row.conversation_id)
            .ok_or(SupabaseError::NotFound("conversation"))?;
        if !conv.is_group {
            return Err(SupabaseError::Forbidden("polls require a group conversation"));
        }
        let is_member = store
            .members
            .iter()
            .any(|m| m.conversation_id == row.conversation_id && m.user_id == row.closed_by);
        if !is_member {
            return Err(SupabaseError::Forbidden("not a conversation member"));
        }
        let msg = store
            .messages
            .iter()
            .find(|m| {
                m.id == row.message_id
                    && m.conversation_id == row.conversation_id
                    && !m.is_removed
            })
            .ok_or(SupabaseError::NotFound("poll message"))?;
        if msg.sender_id != row.closed_by && conv.host_id != Some(row.closed_by) {
            return Err(SupabaseError::Forbidden("only poll creator or group host can close poll"));
        }
        if store
            .poll_closures
            .iter()
            .any(|c| c.conversation_id == row.conversation_id && c.message_id == row.message_id)
        {
            return Err(SupabaseError::Conflict("poll already closed"));
        }
        store.poll_closures.push(row.clone());
        Ok(())
    }
}
