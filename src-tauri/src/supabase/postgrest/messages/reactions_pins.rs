use super::*;

impl SupabaseClient {
    pub async fn pin_message(
        &self,
        access_token: &str,
        caller_id: Uuid,
        conversation_id: Uuid,
        message_id: Uuid,
    ) -> Result<PinnedMessageRow, SupabaseError> {
        if self.config.is_some() {
            let (status, text) = self
                .postgrest_request(
                    reqwest::Method::POST,
                    "pinned_messages?on_conflict=conversation_id,message_id",
                    access_token,
                    Some(&serde_json::json!({
                        "conversation_id": conversation_id,
                        "message_id": message_id,
                        "pinned_by": caller_id,
                    })),
                    &[("Prefer", "resolution=merge-duplicates,return=representation")],
                )
                .await?;
            if !status.is_success() {
                return Err(SupabaseError::Forbidden("cannot pin message"));
            }
            let mut rows: Vec<PinnedMessageRow> =
                serde_json::from_str(&text).map_err(|_| SupabaseError::InvalidResponse)?;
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
        if msg.expires_at.is_some_and(|exp| exp <= now) {
            return Err(SupabaseError::Forbidden("cannot pin expired message"));
        }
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
        if self.config.is_some() {
            let (status, _) = self
                .postgrest_request(
                    reqwest::Method::DELETE,
                    &format!(
                        "pinned_messages?conversation_id=eq.{}&message_id=eq.{}",
                        conversation_id, message_id
                    ),
                    access_token,
                    None,
                    &[],
                )
                .await?;
            if !status.is_success() {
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
        if self.config.is_some() {
            return self
                .postgrest_get_json(
                    &format!("pinned_messages?conversation_id=eq.{conversation_id}&order=pinned_at.desc"),
                    access_token,
                    &[],
                )
                .await
                .map_err(|err| match err {
                    SupabaseError::InvalidResponse => SupabaseError::Forbidden("cannot list pinned messages"),
                    other => other,
                });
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

        if self.config.is_some() {
            return run_chunked(message_ids, |chunk| async move {
                let ids: Vec<String> = chunk.iter().map(Uuid::to_string).collect();
                let dtos: Vec<RemoteReactionDto> = self
                    .postgrest_get_paginated(
                        &format!(
                            "message_reactions?conversation_id=eq.{conversation_id}&message_id=in.({})&select=*&order=message_id.asc,user_id.asc",
                            ids.join(",")
                        ),
                        access_token,
                    )
                    .await?;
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
        if self.config.is_some() {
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
            let (status, text) = self
                .postgrest_request(
                    reqwest::Method::POST,
                    "message_reactions?on_conflict=conversation_id,message_id,user_id",
                    access_token,
                    Some(&body),
                    &[("Prefer", "resolution=merge-duplicates")],
                )
                .await?;
            if !status.is_success() {
                if is_auth_error(status.as_u16(), &text) {
                    return Err(SupabaseError::AuthRejected("session expired, please log in again"));
                }
                if status.as_u16() == 403 {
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
        let now = Utc::now();
        let msg_valid = store.messages.iter().any(|m| {
            m.id == row.message_id
                && m.conversation_id == row.conversation_id
                && !m.is_removed
                && m.expires_at.is_none_or(|exp| exp > now)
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
        if self.config.is_some() {
            self.postgrest_exec(
                reqwest::Method::DELETE,
                &format!(
                    "message_reactions?conversation_id=eq.{conversation_id}&message_id=eq.{message_id}&user_id=eq.{user_id}"
                ),
                access_token,
                None,
                &[],
                SupabaseError::Forbidden("cannot delete reaction"),
            )
            .await?;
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
