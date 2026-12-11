use base64::{engine::general_purpose::STANDARD as B64, Engine};
use chrono::Utc;
use uuid::Uuid;

use super::*;
use crate::supabase::{
    ConversationMemberKeyRow, ConversationMemberRow,
    ConversationRow, SupabaseClient, SupabaseError,
};

impl SupabaseClient {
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
            let dto = rpc_resp
                .json::<RemoteConversationDto>()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return dto.try_into();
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
            let canonical_dpk = if members.len() == 1 {
                if members[0].user_id != members[0].added_by {
                    return Err(SupabaseError::Forbidden("caller must own self conversation"));
                }
                let uid = members[0].user_id;
                format!("{uid}:{uid}")
            } else if members.len() == 2 {
                let (a, b) = (members[0].user_id, members[1].user_id);
                if a < b { format!("{a}:{b}") } else { format!("{b}:{a}") }
            } else {
                return Err(SupabaseError::Conflict("INVALID_DIRECT_MEMBERS"));
            };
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
            let rows: Vec<RemoteConversationDto> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return rows.into_iter().next().map(TryInto::try_into).transpose();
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
                .post(format!("{}/rest/v1/rpc/list_conversations_for_user", cfg.url))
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
            let rows: Vec<RemoteConversationDto> = resp
                .json()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return rows.into_iter().map(TryInto::try_into).collect();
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
        convs.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then_with(|| b.id.cmp(&a.id)));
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
                .json::<Vec<ConversationMemberRow>>()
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
        caller_id: Uuid,
        conversation_id: Uuid,
        new_name: &str,
        notice: Option<EncryptedNoticeInput<'_>>,
    ) -> Result<ConversationRow, SupabaseError> {
        if let Some(cfg) = &self.config {
            let mut body = serde_json::json!({
                "conv_id": conversation_id,
                "new_name": new_name,
            });
            if let Some(n) = notice {
                body["p_notice_id"] = serde_json::json!(n.notice_id);
                body["p_epoch"] = serde_json::json!(n.epoch);
                body["p_nonce"] = serde_json::json!(vec_to_pg_bytea(n.nonce));
                body["p_ciphertext"] = serde_json::json!(vec_to_pg_bytea(n.ciphertext));
                body["p_signature"] = serde_json::json!(vec_to_pg_bytea(n.signature));
            }
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/rename_group_conversation", cfg.url))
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
                if text.contains("REKEY_REQUIRED") {
                    return Err(SupabaseError::Conflict("REKEY_REQUIRED"));
                }
                if status == 403 || text.contains("FORBIDDEN") || text.contains("NOT_A_MEMBER") || text.contains("42501") {
                    return Err(SupabaseError::Forbidden("cannot rename group"));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            let dto = resp
                .json::<RemoteConversationDto>()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return dto.try_into();
        }

        let mut store = self.local_store.lock().expect("local store lock");
        if !store
            .members
            .iter()
            .any(|m| m.conversation_id == conversation_id && m.user_id == caller_id)
        {
            return Err(SupabaseError::Forbidden("NOT_A_MEMBER"));
        }
        let trimmed = new_name.trim();
        let char_len = trimmed.chars().count();
        if !(1..=80).contains(&char_len) {
            return Err(SupabaseError::InvalidResponse);
        }
        let conv = store
            .conversations
            .get(&conversation_id)
            .ok_or(SupabaseError::NotFound("conversation"))?
            .clone();
        if !conv.is_group {
            return Err(SupabaseError::Forbidden("not a group conversation"));
        }
        if conv.name.as_deref() == Some(trimmed) {
            return Ok(conv);
        }
        if let Some(n) = notice {
            if conv.needs_rekey {
                return Err(SupabaseError::Conflict("REKEY_REQUIRED"));
            }
            if n.epoch != conv.current_epoch
                || n.nonce.len() != 12
                || n.ciphertext.is_empty()
                || n.ciphertext.len() > 4096
                || n.signature.len() != 64
            {
                return Err(SupabaseError::InvalidResponse);
            }
        }
        let now = Utc::now();
        let updated = {
            let c = store
                .conversations
                .get_mut(&conversation_id)
                .expect("conversation checked");
            c.name = Some(trimmed.to_string());
            c.updated_at = now;
            c.clone()
        };
        if let Some(n) = notice {
            store.messages.push(crate::supabase::MessageRow {
                id: n.notice_id,
                conversation_id,
                sender_id: caller_id,
                epoch: n.epoch,
                nonce: Some(n.nonce.to_vec()),
                ciphertext: Some(n.ciphertext.to_vec()),
                signature: Some(n.signature.to_vec()),
                media_object_path: None,
                is_edited: false,
                edited_at: None,
                is_removed: false,
                removed_at: None,
                expires_at: None,
                created_at: now,
            });
        }
        Ok(updated)
    }

    pub async fn add_group_member_with_keys(
        &self,
        access_token: &str,
        member: ConversationMemberRow,
        historical_keys: Vec<ConversationMemberKeyRow>,
    ) -> Result<(), SupabaseError> {
        if let Some(cfg) = &self.config {
            let key_items: Vec<_> = historical_keys
                .iter()
                .map(|k| {
                    serde_json::json!({
                        "epoch": k.epoch,
                        "recipient_id": k.recipient_id,
                        "ephemeral_pub_key_b64": B64.encode(&k.ephemeral_pub_key),
                        "nonce_b64": B64.encode(&k.nonce),
                        "wrapped_key_b64": B64.encode(&k.wrapped_key),
                        "signature_b64": B64.encode(&k.signature),
                    })
                })
                .collect();
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/add_group_member_with_keys", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({
                    "p_conversation_id": member.conversation_id,
                    "p_target_user_id": member.user_id,
                    "p_wrapped_keys": key_items,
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
                if status == 409 || text.contains("23505") || text.contains("ALREADY_A_MEMBER") {
                    return Err(SupabaseError::Conflict("member already in group"));
                }
                if status == 403
                    || text.contains("FORBIDDEN")
                    || text.contains("CONTACT_REQUIRED")
                    || text.contains("USER_BLOCKED")
                {
                    return Err(SupabaseError::Forbidden("cannot add member"));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            return Ok(());
        }

        let mut store = self.local_store.lock().expect("local store lock");
        let conv = store
            .conversations
            .get(&member.conversation_id)
            .cloned()
            .ok_or(SupabaseError::NotFound("conversation"))?;
        if !conv.is_group {
            return Err(SupabaseError::Forbidden("not a group conversation"));
        }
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
        let current_count = store
            .members
            .iter()
            .filter(|m| m.conversation_id == member.conversation_id)
            .count();
        if current_count >= 100 {
            return Err(SupabaseError::Forbidden("group limit exceeded"));
        }
        let mut seen_epochs = std::collections::HashSet::with_capacity(conv.current_epoch as usize);
        for k in &historical_keys {
            if k.conversation_id != member.conversation_id
                || k.recipient_id != member.user_id
                || k.epoch < 1
                || k.epoch > conv.current_epoch
                || !seen_epochs.insert(k.epoch)
            {
                return Err(SupabaseError::InvalidResponse);
            }
        }
        if seen_epochs.len() != conv.current_epoch as usize {
            return Err(SupabaseError::InvalidResponse);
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
            store.reactions.retain(|r| r.conversation_id != conversation_id);
            store.poll_votes.retain(|v| v.conversation_id != conversation_id);
            store.poll_closures.retain(|c| c.conversation_id != conversation_id);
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
            let dto = resp
                .json::<RemoteConversationDto>()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return dto.try_into();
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

    pub async fn rpc_update_group_avatar(
        &self,
        access_token: &str,
        caller_id: Uuid,
        conversation_id: Uuid,
        avatar_path: Option<&str>,
        notice: Option<EncryptedNoticeInput<'_>>,
    ) -> Result<ConversationRow, SupabaseError> {
        if let Some(cfg) = &self.config {
            let mut body = serde_json::json!({
                "p_conv_id": conversation_id,
                "p_avatar_path": avatar_path,
            });
            if let Some(n) = notice {
                body["p_notice_id"] = serde_json::json!(n.notice_id);
                body["p_epoch"] = serde_json::json!(n.epoch);
                body["p_nonce"] = serde_json::json!(vec_to_pg_bytea(n.nonce));
                body["p_ciphertext"] = serde_json::json!(vec_to_pg_bytea(n.ciphertext));
                body["p_signature"] = serde_json::json!(vec_to_pg_bytea(n.signature));
            }
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/update_group_avatar", cfg.url))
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
                if text.contains("REKEY_REQUIRED") {
                    return Err(SupabaseError::Conflict("REKEY_REQUIRED"));
                }
                if status == 403 || text.contains("FORBIDDEN") || text.contains("42501") {
                    return Err(SupabaseError::Forbidden("cannot update group avatar"));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            let dto = resp
                .json::<RemoteConversationDto>()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return dto.try_into();
        }

        let mut store = self.local_store.lock().expect("local store lock");
        if !store
            .members
            .iter()
            .any(|m| m.conversation_id == conversation_id && m.user_id == caller_id)
        {
            return Err(SupabaseError::Forbidden("NOT_A_MEMBER"));
        }
        if let Some(p) = avatar_path {
            if crate::commands::validate_group_avatar_object_path(p)
                .is_none_or(|(cid, _)| cid != conversation_id)
            {
                return Err(SupabaseError::InvalidResponse);
            }
        }
        let conv = store
            .conversations
            .get(&conversation_id)
            .ok_or(SupabaseError::NotFound("conversation"))?
            .clone();
        if !conv.is_group {
            return Err(SupabaseError::Forbidden("not a group conversation"));
        }
        if avatar_path.is_none() && conv.avatar_path.is_none() {
            return Ok(conv);
        }
        if let Some(n) = notice {
            if conv.needs_rekey {
                return Err(SupabaseError::Conflict("REKEY_REQUIRED"));
            }
            if n.epoch != conv.current_epoch
                || n.nonce.len() != 12
                || n.ciphertext.is_empty()
                || n.ciphertext.len() > 4096
                || n.signature.len() != 64
            {
                return Err(SupabaseError::InvalidResponse);
            }
        }
        let now = Utc::now();
        let updated = {
            let c = store
                .conversations
                .get_mut(&conversation_id)
                .expect("conversation checked");
            c.avatar_path = avatar_path.map(str::to_string);
            c.updated_at = now;
            c.clone()
        };
        if let Some(n) = notice {
            store.messages.push(crate::supabase::MessageRow {
                id: n.notice_id,
                conversation_id,
                sender_id: caller_id,
                epoch: n.epoch,
                nonce: Some(n.nonce.to_vec()),
                ciphertext: Some(n.ciphertext.to_vec()),
                signature: Some(n.signature.to_vec()),
                media_object_path: None,
                is_edited: false,
                edited_at: None,
                is_removed: false,
                removed_at: None,
                expires_at: None,
                created_at: now,
            });
        }
        Ok(updated)
    }

    pub async fn rpc_update_group_topic(
        &self,
        access_token: &str,
        caller_id: Uuid,
        conversation_id: Uuid,
        topic_epoch: Option<i32>,
        topic_nonce: Option<&[u8]>,
        topic_ciphertext: Option<&[u8]>,
        topic_signature: Option<&[u8]>,
    ) -> Result<ConversationRow, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/update_group_topic", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({
                    "p_conv_id": conversation_id,
                    "p_topic_epoch": topic_epoch,
                    "p_topic_nonce": topic_nonce.map(vec_to_pg_bytea),
                    "p_topic_ciphertext": topic_ciphertext.map(vec_to_pg_bytea),
                    "p_topic_signature": topic_signature.map(vec_to_pg_bytea),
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
                if text.contains("REKEY_REQUIRED") {
                    return Err(SupabaseError::Conflict("REKEY_REQUIRED"));
                }
                if status == 403 || text.contains("FORBIDDEN") || text.contains("42501") {
                    return Err(SupabaseError::Forbidden("cannot update group topic"));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            let dto = resp
                .json::<RemoteConversationDto>()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return dto.try_into();
        }

        let mut store = self.local_store.lock().expect("local store lock");
        if !store
            .members
            .iter()
            .any(|m| m.conversation_id == conversation_id && m.user_id == caller_id)
        {
            return Err(SupabaseError::Forbidden("NOT_A_MEMBER"));
        }
        let conv = store
            .conversations
            .get_mut(&conversation_id)
            .ok_or(SupabaseError::NotFound("conversation"))?;
        if !conv.is_group {
            return Err(SupabaseError::Forbidden("not a group conversation"));
        }
        let now = Utc::now();
        let Some(ct) = topic_ciphertext else {
            conv.topic_epoch = None;
            conv.topic_updated_by = None;
            conv.topic_nonce = None;
            conv.topic_ciphertext = None;
            conv.topic_signature = None;
            conv.topic_updated_at = None;
            conv.updated_at = now;
            return Ok(conv.clone());
        };
        if conv.needs_rekey {
            return Err(SupabaseError::Conflict("REKEY_REQUIRED"));
        }
        if topic_epoch != Some(conv.current_epoch) {
            return Err(SupabaseError::Conflict("INVALID_EPOCH"));
        }
        let (Some(nonce), Some(sig)) = (topic_nonce, topic_signature) else {
            return Err(SupabaseError::InvalidResponse);
        };
        if nonce.len() != 12 || ct.is_empty() || ct.len() > 2048 || sig.len() != 64 {
            return Err(SupabaseError::InvalidResponse);
        }
        conv.topic_epoch = topic_epoch;
        conv.topic_updated_by = Some(caller_id);
        conv.topic_nonce = Some(nonce.to_vec());
        conv.topic_ciphertext = Some(ct.to_vec());
        conv.topic_signature = Some(sig.to_vec());
        conv.topic_updated_at = Some(now);
        conv.updated_at = now;
        Ok(conv.clone())
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn rpc_set_conversation_disappearing_timer(
        &self,
        access_token: &str,
        caller_id: Uuid,
        conversation_id: Uuid,
        ttl_seconds: Option<i32>,
        notice_id: Uuid,
        epoch: i32,
        nonce: &[u8],
        ciphertext: &[u8],
        signature: &[u8],
    ) -> Result<ConversationRow, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .post(format!(
                    "{}/rest/v1/rpc/set_conversation_disappearing_timer",
                    cfg.url
                ))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({
                    "p_conv_id": conversation_id,
                    "p_ttl_seconds": ttl_seconds,
                    "p_notice_id": notice_id,
                    "p_epoch": epoch,
                    "p_nonce": vec_to_pg_bytea(nonce),
                    "p_ciphertext": vec_to_pg_bytea(ciphertext),
                    "p_signature": vec_to_pg_bytea(signature),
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
                if text.contains("REKEY_REQUIRED") {
                    return Err(SupabaseError::Conflict("REKEY_REQUIRED"));
                }
                if status == 404 || text.contains("NOT_FOUND") || text.contains("P0002") {
                    return Err(SupabaseError::NotFound("conversation"));
                }
                if status == 403 || text.contains("FORBIDDEN") || text.contains("42501") {
                    return Err(SupabaseError::Forbidden(
                        "cannot update disappearing timer",
                    ));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            let dto = resp
                .json::<RemoteConversationDto>()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return dto.try_into();
        }

        let mut store = self.local_store.lock().expect("local store lock");
        if !store
            .members
            .iter()
            .any(|m| m.conversation_id == conversation_id && m.user_id == caller_id)
        {
            return Err(SupabaseError::Forbidden("NOT_A_MEMBER"));
        }
        if is_direct_conversation_blocked(&store, conversation_id, caller_id) {
            return Err(SupabaseError::Forbidden("direct conversation is blocked"));
        }
        let conv = store
            .conversations
            .get(&conversation_id)
            .ok_or(SupabaseError::NotFound("conversation"))?
            .clone();
        if conv.is_group && conv.host_id != Some(caller_id) {
            return Err(SupabaseError::Forbidden(
                "only group host can change disappearing timer",
            ));
        }
        if conv.needs_rekey {
            return Err(SupabaseError::Conflict("REKEY_REQUIRED"));
        }
        if !matches!(ttl_seconds, None | Some(3600) | Some(86400) | Some(604800)) {
            return Err(SupabaseError::InvalidResponse);
        }
        if epoch != conv.current_epoch
            || nonce.len() != 12
            || ciphertext.is_empty()
            || ciphertext.len() > 4096
            || signature.len() != 64
        {
            return Err(SupabaseError::InvalidResponse);
        }
        let now = Utc::now();
        let updated = {
            let conv_mut = store
                .conversations
                .get_mut(&conversation_id)
                .expect("conversation checked");
            conv_mut.disappearing_ttl_seconds = ttl_seconds;
            conv_mut.disappearing_updated_by = Some(caller_id);
            conv_mut.disappearing_updated_at = Some(now);
            conv_mut.updated_at = now;
            conv_mut.clone()
        };
        store.messages.push(crate::supabase::MessageRow {
            id: notice_id,
            conversation_id,
            sender_id: caller_id,
            epoch,
            nonce: Some(nonce.to_vec()),
            ciphertext: Some(ciphertext.to_vec()),
            signature: Some(signature.to_vec()),
            media_object_path: None,
            is_edited: false,
            edited_at: None,
            is_removed: false,
            removed_at: None,
            expires_at: None,
            created_at: now,
        });
        Ok(updated)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn rpc_set_conversation_background(
        &self,
        access_token: &str,
        caller_id: Uuid,
        conversation_id: Uuid,
        bg_id: Option<Uuid>,
        bg_epoch: Option<i32>,
        bg_object_path: Option<&str>,
        bg_nonce: Option<&[u8]>,
        bg_ciphertext: Option<&[u8]>,
        bg_signature: Option<&[u8]>,
        notice_id: Uuid,
        notice_epoch: i32,
        notice_nonce: &[u8],
        notice_ciphertext: &[u8],
        notice_signature: &[u8],
    ) -> Result<ConversationRow, SupabaseError> {
        if let Some(cfg) = &self.config {
            let resp = self
                .http
                .post(format!("{}/rest/v1/rpc/set_conversation_background", cfg.url))
                .header("apikey", &cfg.anon_key)
                .bearer_auth(access_token)
                .json(&serde_json::json!({
                    "p_conv_id": conversation_id,
                    "p_bg_id": bg_id,
                    "p_bg_epoch": bg_epoch,
                    "p_bg_object_path": bg_object_path,
                    "p_bg_nonce": bg_nonce.map(vec_to_pg_bytea),
                    "p_bg_ciphertext": bg_ciphertext.map(vec_to_pg_bytea),
                    "p_bg_signature": bg_signature.map(vec_to_pg_bytea),
                    "p_notice_id": notice_id,
                    "p_notice_epoch": notice_epoch,
                    "p_notice_nonce": vec_to_pg_bytea(notice_nonce),
                    "p_notice_ciphertext": vec_to_pg_bytea(notice_ciphertext),
                    "p_notice_signature": vec_to_pg_bytea(notice_signature),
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
                if text.contains("REKEY_REQUIRED") {
                    return Err(SupabaseError::Conflict("REKEY_REQUIRED"));
                }
                if status == 404 || text.contains("NOT_FOUND") || text.contains("P0002") {
                    return Err(SupabaseError::NotFound("conversation"));
                }
                if status == 403 || text.contains("FORBIDDEN") || text.contains("42501") {
                    return Err(SupabaseError::Forbidden("cannot update chat background"));
                }
                return Err(SupabaseError::InvalidResponse);
            }
            let dto = resp
                .json::<RemoteConversationDto>()
                .await
                .map_err(|_| SupabaseError::InvalidResponse)?;
            return dto.try_into();
        }

        let mut store = self.local_store.lock().expect("local store lock");
        if !store
            .members
            .iter()
            .any(|m| m.conversation_id == conversation_id && m.user_id == caller_id)
        {
            return Err(SupabaseError::Forbidden("NOT_A_MEMBER"));
        }
        if is_direct_conversation_blocked(&store, conversation_id, caller_id) {
            return Err(SupabaseError::Forbidden("direct conversation is blocked"));
        }
        let conv = store
            .conversations
            .get(&conversation_id)
            .ok_or(SupabaseError::NotFound("conversation"))?
            .clone();
        if bg_id.is_none() && conv.bg_id.is_none() {
            return Ok(conv);
        }
        if conv.needs_rekey {
            return Err(SupabaseError::Conflict("REKEY_REQUIRED"));
        }
        if notice_epoch != conv.current_epoch
            || notice_nonce.len() != 12
            || notice_ciphertext.is_empty()
            || notice_ciphertext.len() > 4096
            || notice_signature.len() != 64
        {
            return Err(SupabaseError::InvalidResponse);
        }
        if let Some(bid) = bg_id {
            let expected_path = format!("{conversation_id}/bg_{bid}.enc");
            let (Some(ep), Some(path), Some(bn), Some(bct), Some(bsig)) = (
                bg_epoch,
                bg_object_path,
                bg_nonce,
                bg_ciphertext,
                bg_signature,
            ) else {
                return Err(SupabaseError::InvalidResponse);
            };
            if ep != conv.current_epoch
                || path.contains("..")
                || path != expected_path
                || bn.len() != 12
                || bct.is_empty()
                || bct.len() > 2048
                || bsig.len() != 64
            {
                return Err(SupabaseError::InvalidResponse);
            }
        }
        let now = Utc::now();
        let updated = {
            let conv_mut = store
                .conversations
                .get_mut(&conversation_id)
                .expect("conversation checked");
            if let Some(bid) = bg_id {
                conv_mut.bg_id = Some(bid);
                conv_mut.bg_epoch = bg_epoch;
                conv_mut.bg_updated_by = Some(caller_id);
                conv_mut.bg_object_path = bg_object_path.map(str::to_string);
                conv_mut.bg_nonce = bg_nonce.map(|v| v.to_vec());
                conv_mut.bg_ciphertext = bg_ciphertext.map(|v| v.to_vec());
                conv_mut.bg_signature = bg_signature.map(|v| v.to_vec());
                conv_mut.bg_updated_at = Some(now);
            } else {
                conv_mut.bg_id = None;
                conv_mut.bg_epoch = None;
                conv_mut.bg_updated_by = None;
                conv_mut.bg_object_path = None;
                conv_mut.bg_nonce = None;
                conv_mut.bg_ciphertext = None;
                conv_mut.bg_signature = None;
                conv_mut.bg_updated_at = None;
            }
            conv_mut.updated_at = now;
            conv_mut.clone()
        };
        store.messages.push(crate::supabase::MessageRow {
            id: notice_id,
            conversation_id,
            sender_id: caller_id,
            epoch: notice_epoch,
            nonce: Some(notice_nonce.to_vec()),
            ciphertext: Some(notice_ciphertext.to_vec()),
            signature: Some(notice_signature.to_vec()),
            media_object_path: None,
            is_edited: false,
            edited_at: None,
            is_removed: false,
            removed_at: None,
            expires_at: None,
            created_at: now,
        });
        Ok(updated)
    }

}
