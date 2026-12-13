use std::collections::{HashMap, HashSet};

use chrono::Utc;
use tauri::State;
use uuid::Uuid;

use crate::crypto::aead::{
    encrypt_and_sign_reaction, verify_and_decrypt_message, verify_and_decrypt_reaction, EncryptedReactionEnvelope,
};
use crate::crypto::emoji_catalog::{is_valid_reaction_emoji, reaction_emoji_index};
use crate::platform::dpapi::DpapiProtectedSession;
use crate::supabase::MessageReactionRow;

use crate::commands::conversations::ensure_epoch_key;
use crate::commands::{
    get_profile_cached, get_profiles_cached,
    AppError, AppState, ReactionReactorDto, ReactionSummaryDto,
};

use super::{ensure_group_rekeyed_for_send, preload_conversation_epochs};

pub(super) fn aggregate_reaction_rows(
    conversation_id: Uuid,
    current_user_id: Uuid,
    rows: &[MessageReactionRow],
    profiles: &HashMap<Uuid, crate::supabase::ProfileRow>,
    epoch_keys: &HashMap<i32, [u8; 32]>,
) -> HashMap<Uuid, Vec<ReactionSummaryDto>> {
    // Aggregate per (message_id, emoji) -> (count, reacted_by_me, reactors_by_user_id)
    let mut by_msg: HashMap<Uuid, HashMap<String, (u32, bool, HashMap<Uuid, String>)>> =
        HashMap::new();
    for row in rows {
        let Some(epoch_key) = epoch_keys.get(&row.epoch) else {
            continue;
        };
        let Some(profile) = profiles.get(&row.user_id) else {
            continue;
        };
        let Ok(pub_sign): Result<[u8; 32], _> = profile.public_sign_key.as_slice().try_into() else {
            continue;
        };
        let Ok(env) = verify_and_decrypt_reaction(
            conversation_id,
            row.message_id,
            row.user_id,
            row.epoch,
            epoch_key,
            &pub_sign,
            &row.nonce,
            &row.ciphertext,
            &row.signature,
        ) else {
            continue;
        };
        let counts = by_msg.entry(row.message_id).or_default();
        let is_me = row.user_id == current_user_id;
        for emoji in env.emojis {
            let entry = counts
                .entry(emoji)
                .or_insert_with(|| (0, false, HashMap::new()));
            if !entry.2.contains_key(&row.user_id) {
                entry.0 += 1;
                entry.2.insert(row.user_id, profile.display_name.clone());
            }
            if is_me {
                entry.1 = true;
            }
        }
    }

    let mut out = HashMap::new();
    let my_id_str = current_user_id.to_string();
    for (msg_id, counts) in by_msg {
        let mut keyed: Vec<(usize, ReactionSummaryDto)> = counts
            .into_iter()
            .filter_map(|(emoji, (count, reacted_by_me, reactor_map))| {
                let cat_idx = reaction_emoji_index(&emoji)?;
                let mut reactors: Vec<ReactionReactorDto> = reactor_map
                    .into_iter()
                    .map(|(uid, display_name)| ReactionReactorDto {
                        user_id: uid.to_string(),
                        display_name,
                    })
                    .collect();
                reactors.sort_by(|a, b| {
                    let a_me = a.user_id == my_id_str;
                    let b_me = b.user_id == my_id_str;
                    b_me.cmp(&a_me)
                        .then_with(|| a.display_name.to_lowercase().cmp(&b.display_name.to_lowercase()))
                        .then_with(|| a.user_id.cmp(&b.user_id))
                });
                Some((
                    cat_idx,
                    ReactionSummaryDto {
                        emoji,
                        count,
                        reacted_by_me,
                        reactors,
                    },
                ))
            })
            .collect();
        keyed.sort_by_key(|(idx, _)| *idx);
        out.insert(msg_id, keyed.into_iter().map(|(_, dto)| dto).collect());
    }
    out
}

pub async fn hydrate_reactions_for_messages(
    state: &AppState,
    sess: &DpapiProtectedSession,
    conversation_id: Uuid,
    message_ids: &[Uuid],
) -> Result<HashMap<Uuid, Vec<ReactionSummaryDto>>, AppError> {
    if message_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = state
        .supabase
        .list_reactions_for_messages(&sess.supabase_access_token, conversation_id, message_ids)
        .await?;
    if rows.is_empty() {
        return Ok(HashMap::new());
    }

    let user_ids: Vec<Uuid> = rows
        .iter()
        .map(|r| r.user_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let epochs: Vec<i32> = rows
        .iter()
        .map(|r| r.epoch)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();

    let (profiles, epoch_keys) = tokio::try_join!(
        get_profiles_cached(state, &sess.supabase_access_token, &user_ids),
        preload_conversation_epochs(state, sess, conversation_id, &epochs),
    )?;

    Ok(aggregate_reaction_rows(
        conversation_id,
        sess.user_id,
        &rows,
        &profiles,
        &epoch_keys,
    ))
}

pub async fn hydrate_reactions_for_message(
    state: &AppState,
    sess: &DpapiProtectedSession,
    conversation_id: Uuid,
    message_id: Uuid,
) -> Result<Vec<ReactionSummaryDto>, AppError> {
    let Ok(row) = state
        .supabase
        .get_message(&sess.supabase_access_token, message_id)
        .await
    else {
        return Ok(Vec::new());
    };
    let now = Utc::now();
    if row.conversation_id != conversation_id
        || row.is_removed
        || super::is_message_expired(row.expires_at, now)
    {
        return Ok(Vec::new());
    }
    let (Some(nonce), Some(ct), Some(sig)) = (&row.nonce, &row.ciphertext, &row.signature)
    else {
        return Ok(Vec::new());
    };
    let Ok(epoch_key) = ensure_epoch_key(state, conversation_id, row.epoch).await else {
        return Ok(Vec::new());
    };
    let Ok(sender_profile) =
        get_profile_cached(state, &sess.supabase_access_token, row.sender_id).await
    else {
        return Ok(Vec::new());
    };
    let Ok(sender_pub): Result<[u8; 32], _> = sender_profile.public_sign_key.as_slice().try_into()
    else {
        return Ok(Vec::new());
    };
    let Ok(env) = verify_and_decrypt_message(
        row.conversation_id,
        row.id,
        row.epoch,
        &epoch_key,
        &sender_pub,
        nonce,
        ct,
        sig,
    ) else {
        return Ok(Vec::new());
    };
    if env.expires_at != row.expires_at || super::is_message_expired(env.expires_at, now) {
        return Ok(Vec::new());
    }

    let mut map =
        hydrate_reactions_for_messages(state, sess, conversation_id, &[message_id]).await?;
    Ok(map.remove(&message_id).unwrap_or_default())
}

pub async fn message_toggle_reaction_core(
    state: &AppState,
    conversation_id: &str,
    message_id: &str,
    emoji: &str,
) -> Result<Vec<ReactionSummaryDto>, AppError> {
    if !is_valid_reaction_emoji(emoji) {
        return Err(AppError::new(
            "INVALID_REACTION",
            "Reaction emoji is not in the curated allowlist.",
        ));
    }
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
    let mid = Uuid::parse_str(message_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid message ID"))?;
    let sess = state.ensure_active_session().await?;

    let mids = [mid];
    let (conv, msg_rows, mut existing_rows) = tokio::try_join!(
        state
            .supabase
            .get_conversation_by_id(&sess.supabase_access_token, cid),
        state
            .supabase
            .get_messages_by_ids(&sess.supabase_access_token, &mids),
        state
            .supabase
            .list_reactions_for_messages(&sess.supabase_access_token, cid, &mids),
    )?;

    let (active_epoch, active_epoch_key) = ensure_group_rekeyed_for_send(state, &sess, &conv).await?;

    let target_msg = msg_rows
        .into_iter()
        .find(|m| m.id == mid && m.conversation_id == cid)
        .ok_or_else(|| AppError::new("NOT_FOUND", "Message not found in conversation"))?;
    if target_msg.is_removed {
        return Err(AppError::new(
            "INVALID_STATE",
            "Cannot react to a removed message.",
        ));
    }
    if super::is_message_expired(target_msg.expires_at, Utc::now()) {
        return Err(AppError::new(
            "MESSAGE_EXPIRED",
            "Cannot react to an expired message.",
        ));
    }

    let sender_prof =
        get_profile_cached(state, &sess.supabase_access_token, target_msg.sender_id).await?;
    let sender_pub: [u8; 32] = sender_prof
        .public_sign_key
        .as_slice()
        .try_into()
        .map_err(|_| AppError::new("CRYPTO_ERROR", "Invalid sender sign key"))?;
    let msg_key = ensure_epoch_key(state, cid, target_msg.epoch).await?;
    let (Some(m_nonce), Some(m_ct), Some(m_sig)) = (
        target_msg.nonce.as_deref(),
        target_msg.ciphertext.as_deref(),
        target_msg.signature.as_deref(),
    ) else {
        return Err(AppError::new(
            "VERIFICATION_FAILED",
            "Cannot react to unverified message.",
        ));
    };
    let Ok(target_env) = verify_and_decrypt_message(
        cid,
        mid,
        target_msg.epoch,
        &msg_key,
        &sender_pub,
        m_nonce,
        m_ct,
        m_sig,
    ) else {
        return Err(AppError::new(
            "VERIFICATION_FAILED",
            "Cannot react to unverified message.",
        ));
    };
    if target_env.expires_at != target_msg.expires_at {
        return Err(AppError::new(
            "VERIFICATION_FAILED",
            "Cannot react to unverified message.",
        ));
    }

    let mut distinct_emojis: HashSet<String> = HashSet::new();
    let mut my_emojis: Vec<String> = Vec::new();
    let mut user_ids_set: HashSet<Uuid> = HashSet::new();
    user_ids_set.insert(sess.user_id);
    let mut needed_epochs_set: HashSet<i32> = HashSet::new();
    needed_epochs_set.insert(active_epoch);
    for r in &existing_rows {
        user_ids_set.insert(r.user_id);
        needed_epochs_set.insert(r.epoch);
    }
    let user_ids: Vec<Uuid> = user_ids_set.into_iter().collect();
    let needed_epochs: Vec<i32> = needed_epochs_set.into_iter().collect();

    let (profs, mut epoch_keys) = tokio::try_join!(
        get_profiles_cached(state, &sess.supabase_access_token, &user_ids),
        preload_conversation_epochs(state, &sess, cid, &needed_epochs),
    )?;
    epoch_keys.entry(active_epoch).or_insert(active_epoch_key);

    for row in &existing_rows {
        let Some(ep_key) = epoch_keys.get(&row.epoch) else {
            continue;
        };
        let Some(prof) = profs.get(&row.user_id) else {
            continue;
        };
        let Ok(pub_k): Result<[u8; 32], _> = prof.public_sign_key.as_slice().try_into() else {
            continue;
        };
        if let Ok(env) = verify_and_decrypt_reaction(
            cid,
            mid,
            row.user_id,
            row.epoch,
            ep_key,
            &pub_k,
            &row.nonce,
            &row.ciphertext,
            &row.signature,
        ) {
            for e in &env.emojis {
                distinct_emojis.insert(e.clone());
            }
            if row.user_id == sess.user_id {
                my_emojis = env.emojis;
            }
        }
    }

    if let Some(pos) = my_emojis.iter().position(|e| e == emoji) {
        my_emojis.remove(pos);
    } else {
        if !distinct_emojis.contains(emoji) && distinct_emojis.len() >= 20 {
            return Err(AppError::new(
                "REACTION_LIMIT_EXCEEDED",
                "Maximum 20 distinct emojis per message reached.",
            ));
        }
        my_emojis.push(emoji.to_string());
    }

    existing_rows.retain(|r| r.user_id != sess.user_id);
    if my_emojis.is_empty() {
        state
            .supabase
            .delete_message_reaction(&sess.supabase_access_token, cid, mid, sess.user_id)
            .await?;
    } else {
        let payload = encrypt_and_sign_reaction(
            cid,
            mid,
            sess.user_id,
            active_epoch,
            &active_epoch_key,
            &sess.ed25519_private_key,
            &EncryptedReactionEnvelope { emojis: my_emojis },
        )
        .map_err(|_| AppError::new("CRYPTO_ERROR", "Failed to encrypt reaction"))?;
        let row = MessageReactionRow {
            conversation_id: cid,
            message_id: mid,
            user_id: sess.user_id,
            epoch: active_epoch,
            nonce: payload.nonce.to_vec(),
            ciphertext: payload.ciphertext,
            signature: payload.signature.to_vec(),
            updated_at: Utc::now(),
        };
        state
            .supabase
            .upsert_message_reaction(&sess.supabase_access_token, &row)
            .await?;
        existing_rows.push(row);
    }

    let mut aggregated =
        aggregate_reaction_rows(cid, sess.user_id, &existing_rows, &profs, &epoch_keys);
    Ok(aggregated.remove(&mid).unwrap_or_default())
}

#[tauri::command]
pub async fn message_toggle_reaction(
    state: State<'_, AppState>,
    conversation_id: String,
    message_id: String,
    emoji: String,
) -> Result<Vec<ReactionSummaryDto>, AppError> {
    message_toggle_reaction_core(&state, &conversation_id, &message_id, &emoji).await
}
