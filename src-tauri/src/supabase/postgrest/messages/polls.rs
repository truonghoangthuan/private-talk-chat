use super::*;

impl SupabaseClient {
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

        if self.config.is_some() {
            return run_chunked(message_ids, |chunk| async move {
                let ids: Vec<String> = chunk.iter().map(Uuid::to_string).collect();
                let dtos: Vec<RemotePollVoteDto> = self
                    .postgrest_get_paginated(
                        &format!(
                            "poll_votes?conversation_id=eq.{conversation_id}&message_id=in.({})&select=*&order=message_id.asc,user_id.asc",
                            ids.join(",")
                        ),
                        access_token,
                    )
                    .await?;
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
            self.postgrest_exec(
                reqwest::Method::POST,
                "poll_votes?on_conflict=conversation_id,message_id,user_id",
                access_token,
                Some(&body),
                &[("Prefer", "resolution=merge-duplicates")],
                SupabaseError::Forbidden("cannot upsert poll vote"),
            )
            .await?;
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
        let now = Utc::now();
        let msg_valid = store.messages.iter().any(|m| {
            m.id == row.message_id
                && m.conversation_id == row.conversation_id
                && !m.is_removed
                && m.expires_at.is_none_or(|exp| exp > now)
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
        if self.config.is_some() {
            self.postgrest_exec(
                reqwest::Method::DELETE,
                &format!(
                    "poll_votes?conversation_id=eq.{conversation_id}&message_id=eq.{message_id}&user_id=eq.{user_id}"
                ),
                access_token,
                None,
                &[],
                SupabaseError::Forbidden("cannot delete poll vote"),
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

        if self.config.is_some() {
            return run_chunked(message_ids, |chunk| async move {
                let ids: Vec<String> = chunk.iter().map(Uuid::to_string).collect();
                let dtos: Vec<RemotePollClosureDto> = self
                    .postgrest_get_json(
                        &format!(
                            "poll_closures?conversation_id=eq.{conversation_id}&message_id=in.({})&select=*",
                            ids.join(",")
                        ),
                        access_token,
                        &[],
                    )
                    .await?;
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
        if self.config.is_some() {
            let body = serde_json::json!({
                "conversation_id": row.conversation_id,
                "message_id": row.message_id,
                "closed_by": row.closed_by,
                "epoch": row.epoch,
                "signature": vec_to_pg_bytea(&row.signature),
                "closed_at": row.closed_at,
            });
            self.postgrest_exec(
                reqwest::Method::POST,
                "poll_closures",
                access_token,
                Some(&body),
                &[],
                SupabaseError::Forbidden("cannot close poll"),
            )
            .await?;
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
        let now = Utc::now();
        let msg = store
            .messages
            .iter()
            .find(|m| {
                m.id == row.message_id
                    && m.conversation_id == row.conversation_id
                    && !m.is_removed
                    && m.expires_at.is_none_or(|exp| exp > now)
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
