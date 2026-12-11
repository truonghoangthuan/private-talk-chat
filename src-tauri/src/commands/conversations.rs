use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use chrono::Utc;
use futures_util::stream::{self, StreamExt};
use tauri::{AppHandle, Emitter, Runtime, State};
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::crypto::aead::{
    decrypt_chat_background_media, detect_image_mime, encrypt_and_sign_chat_background,
    encrypt_and_sign_group_topic, encrypt_and_sign_message, is_valid_disappearing_ttl,
    validate_group_topic, verify_and_decrypt_chat_background_meta,
    verify_and_decrypt_group_topic, verify_and_decrypt_message, DecryptionStatus,
    EncryptedMessageEnvelope, SystemNoticeEnvelope, MAX_CHAT_BACKGROUND_BYTES,
};
use crate::crypto::keys::{
    compute_channel_fingerprint, generate_epoch_key, unwrap_epoch_key_for_recipient,
    wrap_epoch_key_for_recipient, WrappedEpochKeyBundle,
};
use crate::platform::dpapi::{epoch_cache_key, ConversationAlertMode};
use crate::state::{summary_payload_digest, CachedPreview, CachedTopic, ConversationMeta};
use crate::supabase::postgrest::{EncryptedNoticeInput, WrappedKeyRpcItem};
use crate::supabase::{
    ConversationMemberKeyRow, ConversationMemberRow, ConversationRow,
};

use super::{
    detect_avatar_mime_bytes, get_profile_cached, get_profiles_cached, resolve_avatar_url,
    resolve_group_avatar_url, validate_group_name, AppError, AppState, ConversationDto,
    ConversationMemberDto,
};

const MAX_GROUP_MEMBERS: usize = 100;

fn direct_pair_key(a: Uuid, b: Uuid) -> String {
    if a < b {
        format!("{a}:{b}")
    } else {
        format!("{b}:{a}")
    }
}

fn to_fixed_32(bytes: &[u8]) -> Result<[u8; 32], AppError> {
    bytes
        .try_into()
        .map_err(|_| AppError::new("CRYPTO_ERROR", "Invalid 32-byte key"))
}

fn to_fixed_12(bytes: &[u8]) -> Result<[u8; 12], AppError> {
    bytes
        .try_into()
        .map_err(|_| AppError::new("CRYPTO_ERROR", "Invalid 12-byte nonce"))
}

fn to_fixed_48(bytes: &[u8]) -> Result<[u8; 48], AppError> {
    bytes
        .try_into()
        .map_err(|_| AppError::new("CRYPTO_ERROR", "Invalid 48-byte wrapped key"))
}

fn validate_bg_object_path(conversation_id: Uuid, bg_id: Uuid, path: &str) -> bool {
    !path.contains("..") && path == format!("{conversation_id}/bg_{bg_id}.enc")
}

async fn verify_conversation_background_meta(
    state: &AppState,
    token: &str,
    conv: &ConversationRow,
    epoch_keys: &HashMap<(Uuid, i32), [u8; 32]>,
    profiles_map: &HashMap<Uuid, crate::supabase::ProfileRow>,
) -> (Option<String>, bool) {
    let any_present = conv.bg_id.is_some()
        || conv.bg_epoch.is_some()
        || conv.bg_updated_by.is_some()
        || conv.bg_object_path.is_some()
        || conv.bg_nonce.is_some()
        || conv.bg_ciphertext.is_some()
        || conv.bg_signature.is_some();
    if !any_present {
        return (None, false);
    }

    let (
        Some(bg_id),
        Some(bg_epoch),
        Some(bg_by),
        Some(bg_path),
        Some(bg_nonce),
        Some(bg_ct),
        Some(bg_sig),
    ) = (
        conv.bg_id,
        conv.bg_epoch,
        conv.bg_updated_by,
        conv.bg_object_path.as_deref(),
        conv.bg_nonce.as_deref(),
        conv.bg_ciphertext.as_deref(),
        conv.bg_signature.as_deref(),
    )
    else {
        return (None, true);
    };

    if !validate_bg_object_path(conv.id, bg_id, bg_path) {
        return (None, true);
    }

    let ep_opt = if let Some(k) = epoch_keys.get(&(conv.id, bg_epoch)) {
        Some(*k)
    } else {
        ensure_epoch_key(state, conv.id, bg_epoch).await.ok()
    };
    let prof_opt = if let Some(p) = profiles_map.get(&bg_by) {
        Some(p.clone())
    } else {
        get_profile_cached(state, token, bg_by).await.ok()
    };

    let (Some(ep_key), Some(updater_prof)) = (ep_opt, prof_opt) else {
        return (None, true);
    };
    let Ok(updater_sign) = to_fixed_32(&updater_prof.public_sign_key) else {
        return (None, true);
    };
    match verify_and_decrypt_chat_background_meta(
        conv.id,
        bg_id,
        bg_by,
        bg_epoch,
        &ep_key,
        &updater_sign,
        bg_nonce,
        bg_ct,
        bg_sig,
    ) {
        Ok(_) => (
            Some(super::media_protocol_url(&format!("/bg/{}/{bg_id}", conv.id))),
            false,
        ),
        Err(_) => (None, true),
    }
}

fn to_fixed_64(bytes: &[u8]) -> Result<[u8; 64], AppError> {
    bytes
        .try_into()
        .map_err(|_| AppError::new("CRYPTO_ERROR", "Invalid 64-byte signature"))
}

/// Ensures cached epoch keys exist in active DPAPI session by unwrapping any missing keys from Supabase.
pub async fn ensure_epoch_key(
    state: &AppState,
    conversation_id: Uuid,
    epoch: i32,
) -> Result<[u8; 32], AppError> {
    let sess = state.ensure_active_session().await?;
    let ck = epoch_cache_key(conversation_id, epoch);
    if let Some(key) = sess.cached_epoch_keys.get(&ck) {
        return Ok(*key);
    }

    let key_rows = state
        .supabase
        .list_member_keys_for_recipient(&sess.supabase_access_token, conversation_id, sess.user_id)
        .await?;

    let mut target_key: Option<[u8; 32]> = None;
    let unwrapped_pairs: Vec<(i32, [u8; 32])> = {
        let mut pairs = Vec::new();
        for row in key_rows {
            let distributor =
                get_profile_cached(state, &sess.supabase_access_token, row.distributor_id)
                    .await?;
            let dist_sign_pub = to_fixed_32(&distributor.public_sign_key)?;
            let bundle = WrappedEpochKeyBundle {
                ephemeral_pub_key: to_fixed_32(&row.ephemeral_pub_key)?,
                nonce: to_fixed_12(&row.nonce)?,
                wrapped_key: to_fixed_48(&row.wrapped_key)?,
                signature: to_fixed_64(&row.signature)?,
            };
            if let Ok(unwrapped) = unwrap_epoch_key_for_recipient(
                conversation_id,
                row.epoch,
                sess.user_id,
                &sess.x25519_private_key,
                row.distributor_id,
                &dist_sign_pub,
                &bundle,
            ) {
                pairs.push((row.epoch, *unwrapped));
                if row.epoch == epoch {
                    target_key = Some(*unwrapped);
                }
            }
        }
        pairs
    };

    if !unwrapped_pairs.is_empty() {
        state
            .mutate_session_for_user(sess.user_id, move |cur| {
                for (ep, key) in unwrapped_pairs {
                    cur.cached_epoch_keys
                        .insert(epoch_cache_key(conversation_id, ep), key);
                }
            })
            .await?;
    }

    target_key.ok_or_else(|| {
        AppError::new(
            "EPOCH_KEY_UNAVAILABLE",
            "Encryption key for this conversation epoch is unavailable.",
        )
    })
}

pub async fn load_conversation_dto(
    state: &AppState,
    conversation_id: Uuid,
) -> Result<ConversationDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let (conv, unread_map) = tokio::try_join!(
        state
            .supabase
            .get_conversation_by_id(&sess.supabase_access_token, conversation_id),
        state
            .supabase
            .rpc_get_unread_counts(&sess.supabase_access_token, sess.user_id)
    )?;
    let unread = unread_map.get(&conv.id).copied().unwrap_or(0);
    build_conversation_dto_with_unread(state, conv, unread).await
}

async fn build_conversation_dto(
    state: &AppState,
    conv: ConversationRow,
) -> Result<ConversationDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let unread_map = state
        .supabase
        .rpc_get_unread_counts(&sess.supabase_access_token, sess.user_id)
        .await
        .unwrap_or_default();
    let unread = unread_map.get(&conv.id).copied().unwrap_or(0);
    build_conversation_dto_with_unread(state, conv, unread).await
}

async fn build_conversation_dto_with_unread(
    state: &AppState,
    conv: ConversationRow,
    unread_count: u32,
) -> Result<ConversationDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let member_rows = state
        .supabase
        .list_conversation_members(&sess.supabase_access_token, conv.id)
        .await?;

    let is_self = super::is_self_conversation(&conv, &member_rows, sess.user_id);
    let member_ids: Vec<Uuid> = member_rows.iter().map(|m| m.user_id).collect();
    let mut profiles_map =
        get_profiles_cached(state, &sess.supabase_access_token, &member_ids).await?;
    let mut epoch_keys: HashMap<(Uuid, i32), [u8; 32]> = HashMap::new();

    let mut members = Vec::with_capacity(member_rows.len());
    for mr in member_rows {
        let profile = match profiles_map.get(&mr.user_id) {
            Some(p) => p.clone(),
            None => get_profile_cached(state, &sess.supabase_access_token, mr.user_id).await?,
        };
        let avatar_url = resolve_avatar_url(&profile.avatar_path);
        let presence = state.realtime.get_user_presence(mr.user_id);
        let is_online = presence.availability != crate::platform::dpapi::AvailabilityStatus::Offline;
        let last_active_at = if is_online {
            None
        } else {
            state.realtime.resolve_peer_last_active(mr.user_id, Some(&profile))
        };
        members.push(ConversationMemberDto {
            user_id: mr.user_id.to_string(),
            username: profile.username,
            display_name: profile.display_name,
            avatar_url,
            is_online,
            availability: presence.availability,
            status_note: presence.status_note,
            last_active_at,
            is_host: conv.host_id == Some(mr.user_id),
            joined_at: mr.joined_at,
        });
    }

    let latest_msgs = state
        .supabase
        .list_messages(&sess.supabase_access_token, conv.id, 1, None, None)
        .await?;

    let mut latest_preview: Option<String> = None;
    let mut latest_timestamp = None;
    if let Some(last) = latest_msgs.last() {
        latest_timestamp = Some(last.created_at);
        if last.is_removed {
            latest_preview = Some("Message removed".to_string());
        } else if let (Some(nonce), Some(ct), Some(sig)) =
            (&last.nonce, &last.ciphertext, &last.signature)
        {
            if let (Ok(ep_key), Ok(sender_prof)) = (
                ensure_epoch_key(state, conv.id, last.epoch).await,
                get_profile_cached(state, &sess.supabase_access_token, last.sender_id).await,
            ) {
                epoch_keys.insert((conv.id, last.epoch), ep_key);
                profiles_map
                    .entry(last.sender_id)
                    .or_insert_with(|| sender_prof.clone());
                if let Ok(sender_sign) = to_fixed_32(&sender_prof.public_sign_key) {
                    match verify_and_decrypt_message(
                        conv.id,
                        last.id,
                        last.epoch,
                        &ep_key,
                        &sender_sign,
                        nonce,
                        ct,
                        sig,
                    ) {
                        Ok(env) if env.expires_at == last.expires_at => {
                            latest_preview = env
                                .text
                                .map(|t| super::spoiler::mask_spoilers(&t))
                                .or_else(|| {
                                    env.system_notice
                                        .as_ref()
                                        .map(super::messages::system_notice_preview)
                                })
                                .or_else(|| {
                                    env.poll.as_ref().map(|p| format!("Poll: {}", p.question))
                                })
                                .or_else(|| {
                                    env.attachment.as_ref().map(|a| {
                                        if a.is_spoiler {
                                            super::messages::spoiler_media_label(&a.mime_type)
                                                .to_string()
                                        } else {
                                            format!("[{}]", a.file_name)
                                        }
                                    })
                                });
                        }
                        Ok(_) | Err(DecryptionStatus::VerificationFailed) => {
                            latest_preview = Some("Verification failed — content blocked".to_string());
                        }
                        Err(_) => {}
                    }
                }
            }
        }
    }

    let channel_fingerprint = if conv.needs_rekey {
        None
    } else {
        let ep_res = if let Some(k) = epoch_keys.get(&(conv.id, conv.current_epoch)) {
            Ok(*k)
        } else {
            ensure_epoch_key(state, conv.id, conv.current_epoch).await
        };
        ep_res.ok().map(|ep_key| {
            epoch_keys.insert((conv.id, conv.current_epoch), ep_key);
            compute_channel_fingerprint(conv.id, conv.current_epoch, &ep_key)
        })
    };

    let avatar_url = if conv.is_group {
        resolve_group_avatar_url(&conv.avatar_path)
    } else {
        None
    };

    let mut topic: Option<String> = None;
    if conv.is_group {
        if let (
            Some(t_epoch),
            Some(t_by),
            Some(t_nonce),
            Some(t_ct),
            Some(t_sig),
        ) = (
            conv.topic_epoch,
            conv.topic_updated_by,
            conv.topic_nonce.as_deref(),
            conv.topic_ciphertext.as_deref(),
            conv.topic_signature.as_deref(),
        ) {
            if let (Ok(t_ep_key), Ok(updater_prof)) = (
                ensure_epoch_key(state, conv.id, t_epoch).await,
                get_profile_cached(state, &sess.supabase_access_token, t_by).await,
            ) {
                if let Ok(updater_sign) = to_fixed_32(&updater_prof.public_sign_key) {
                    if let Ok(env) = verify_and_decrypt_group_topic(
                        conv.id,
                        t_by,
                        t_epoch,
                        &t_ep_key,
                        &updater_sign,
                        t_nonce,
                        t_ct,
                        t_sig,
                    ) {
                        topic = Some(env.topic);
                    }
                }
            }
        }
    }

    let (background_url, background_verification_failed) = verify_conversation_background_meta(
        state,
        &sess.supabase_access_token,
        &conv,
        &epoch_keys,
        &profiles_map,
    )
    .await;

    let effective_unread =
        super::resolve_effective_unread(state, &sess, conv.id, unread_count, is_self).await;
    let unread_attention_message_ids = if conv.is_group && effective_unread > 0 && !is_self {
        scan_unread_attention_message_ids(
            state,
            &sess,
            &conv,
            effective_unread,
            &epoch_keys,
            &mut profiles_map,
        )
        .await
        .unwrap_or_default()
    } else {
        Vec::new()
    };

    Ok(ConversationDto {
        id: conv.id.to_string(),
        is_group: conv.is_group,
        name: conv.name,
        avatar_url,
        topic,
        host_id: conv.host_id.map(|id| id.to_string()),
        current_epoch: conv.current_epoch,
        needs_rekey: conv.needs_rekey,
        channel_fingerprint,
        members,
        latest_preview,
        latest_timestamp,
        unread_count: effective_unread,
        is_self,
        unread_attention_message_ids,
        disappearing_ttl_seconds: conv.disappearing_ttl_seconds.and_then(|v| u32::try_from(v).ok()),
        background_url,
        background_verification_failed,
        updated_at: conv.updated_at,
    })
}

pub async fn conversation_list_core(state: &AppState) -> Result<Vec<ConversationDto>, AppError> {
    let sess = state.ensure_active_session().await?;
    let token = &sess.supabase_access_token;
    let (convs, unread_map) = tokio::try_join!(
        state
            .supabase
            .list_conversations_for_user(token, sess.user_id),
        state.supabase.rpc_get_unread_counts(token, sess.user_id)
    )?;
    if convs.is_empty() {
        return Ok(Vec::new());
    }

    let conv_ids: Vec<Uuid> = convs.iter().map(|c| c.id).collect();
    let (all_members, latest_rows) = tokio::try_join!(
        state
            .supabase
            .list_conversation_members_for_conversations(token, &conv_ids),
        state
            .supabase
            .rpc_get_latest_messages_for_user(token, sess.user_id)
    )?;

    let mut latest_by_conv = HashMap::with_capacity(conv_ids.len());
    for row in latest_rows {
        latest_by_conv.insert(row.conversation_id, Some(row));
    }

    let mut members_by_conv: HashMap<Uuid, Vec<ConversationMemberRow>> =
        HashMap::with_capacity(convs.len());
    let mut profile_id_set: HashSet<Uuid> = HashSet::new();
    for mr in all_members {
        profile_id_set.insert(mr.user_id);
        members_by_conv
            .entry(mr.conversation_id)
            .or_default()
            .push(mr);
    }

    let now = Utc::now();
    let mut epoch_keys: HashMap<(Uuid, i32), [u8; 32]> = HashMap::new();
    let mut missing_key_cid_set: HashSet<Uuid> = HashSet::new();

    for c in &convs {
        if let Some(last) = latest_by_conv.get(&c.id).and_then(|o| o.as_ref()) {
            profile_id_set.insert(last.sender_id);
        }
        if let Some(t_by) = c.topic_updated_by {
            profile_id_set.insert(t_by);
        }
        if let Some(bg_by) = c.bg_updated_by {
            profile_id_set.insert(bg_by);
        }

        let mut needed_epochs: Vec<i32> = Vec::with_capacity(4);
        if !c.needs_rekey {
            needed_epochs.push(c.current_epoch);
        }
        if let Some(bg_epoch) = c.bg_epoch {
            needed_epochs.push(bg_epoch);
        }
        if let Some(last) = latest_by_conv.get(&c.id).and_then(|o| o.as_ref()) {
            let row_digest = match (&last.nonce, &last.ciphertext, &last.signature) {
                (Some(n), Some(ct), Some(sig)) => Some(summary_payload_digest(n, ct, sig)),
                _ => None,
            };
            let preview_cached = row_digest.is_some()
                && state
                    .conversation_summary_cache
                    .get_preview(c.id)
                    .is_some_and(|p| {
                        p.message_id == last.id
                            && p.edited_at == last.edited_at
                            && p.is_removed == last.is_removed
                            && p.expires_at == last.expires_at
                            && p.payload_digest == row_digest
                            && last.expires_at.is_none_or(|exp| exp > now)
                    });
            if !last.is_removed && !preview_cached {
                needed_epochs.push(last.epoch);
            }
        }
        if c.is_group {
            if let (Some(t_epoch), Some(t_nonce), Some(t_ct), Some(t_sig)) = (
                c.topic_epoch,
                c.topic_nonce.as_deref(),
                c.topic_ciphertext.as_deref(),
                c.topic_signature.as_deref(),
            ) {
                let topic_digest = summary_payload_digest(t_nonce, t_ct, t_sig);
                let topic_cached = state
                    .conversation_summary_cache
                    .get_topic(c.id)
                    .is_some_and(|t| {
                        t.topic_epoch == t_epoch
                            && Some(t.topic_updated_at) == c.topic_updated_at
                            && t.payload_digest == topic_digest
                    });
                if !topic_cached {
                    needed_epochs.push(t_epoch);
                }
            }
        }

        for ep in needed_epochs {
            let ck = epoch_cache_key(c.id, ep);
            if let Some(k) = sess.cached_epoch_keys.get(&ck) {
                epoch_keys.insert((c.id, ep), *k);
            } else {
                missing_key_cid_set.insert(c.id);
            }
        }
    }

    let profile_ids: Vec<Uuid> = profile_id_set.into_iter().collect();
    let missing_key_cids: Vec<Uuid> = missing_key_cid_set.into_iter().collect();

    let profiles_fut = get_profiles_cached(state, token, &profile_ids);
    let keys_fut = async {
        if missing_key_cids.is_empty() {
            Ok(Vec::new())
        } else {
            state
                .supabase
                .list_member_keys_for_conversations(token, &missing_key_cids, sess.user_id)
                .await
                .map_err(AppError::from)
        }
    };

    let (mut profiles_map, key_rows) = tokio::try_join!(profiles_fut, keys_fut)?;

    let mut extra_profile_ids: HashSet<Uuid> = HashSet::new();
    for kr in &key_rows {
        if !profiles_map.contains_key(&kr.distributor_id) {
            extra_profile_ids.insert(kr.distributor_id);
        }
    }
    if !extra_profile_ids.is_empty() {
        let extra_vec: Vec<Uuid> = extra_profile_ids.into_iter().collect();
        let extra_profiles = get_profiles_cached(state, token, &extra_vec).await?;
        profiles_map.extend(extra_profiles);
    }

    // Unwrap all fetched epoch keys and persist in one DPAPI write if any were added.
    let mut newly_unwrapped: Vec<(Uuid, i32, [u8; 32])> = Vec::new();
    for kr in key_rows {
        let Some(dist) = profiles_map.get(&kr.distributor_id) else {
            continue;
        };
        let Ok(dist_sign_pub) = to_fixed_32(&dist.public_sign_key) else {
            continue;
        };
        let (Ok(eph), Ok(nonce), Ok(wrapped), Ok(sig)) = (
            to_fixed_32(&kr.ephemeral_pub_key),
            to_fixed_12(&kr.nonce),
            to_fixed_48(&kr.wrapped_key),
            to_fixed_64(&kr.signature),
        ) else {
            continue;
        };
        let bundle = WrappedEpochKeyBundle {
            ephemeral_pub_key: eph,
            nonce,
            wrapped_key: wrapped,
            signature: sig,
        };
        if let Ok(unwrapped) = unwrap_epoch_key_for_recipient(
            kr.conversation_id,
            kr.epoch,
            sess.user_id,
            &sess.x25519_private_key,
            kr.distributor_id,
            &dist_sign_pub,
            &bundle,
        ) {
            epoch_keys.insert((kr.conversation_id, kr.epoch), *unwrapped);
            newly_unwrapped.push((kr.conversation_id, kr.epoch, *unwrapped));
        }
    }
    if !newly_unwrapped.is_empty() {
        state
            .mutate_session_for_user(sess.user_id, move |cur| {
                for (cid, ep, key) in newly_unwrapped {
                    cur.cached_epoch_keys
                        .insert(epoch_cache_key(cid, ep), key);
                }
            })
            .await?;
    }

    let mut out = Vec::with_capacity(convs.len());
    let mut attention_targets: Vec<(usize, ConversationRow, u32)> = Vec::new();

    for (idx, conv) in convs.into_iter().enumerate() {
        let server_unread = unread_map.get(&conv.id).copied().unwrap_or(0);
        let member_rows = members_by_conv.remove(&conv.id).unwrap_or_default();
        let is_self = super::is_self_conversation(&conv, &member_rows, sess.user_id);
        let member_ids_meta: Vec<Uuid> = member_rows.iter().map(|m| m.user_id).collect();
        state.conversation_summary_cache.insert_meta(
            conv.id,
            ConversationMeta {
                is_group: conv.is_group,
                is_self_note: is_self,
                host_id: conv.host_id,
                member_ids: member_ids_meta,
                updated_at: conv.updated_at,
            },
        );

        let effective_unread =
            super::resolve_effective_unread(state, &sess, conv.id, server_unread, is_self).await;
        let alert_mode = super::resolve_effective_alert_mode(&sess, conv.id, now);
        let needs_attention_scan = conv.is_group
            && !is_self
            && effective_unread > 0
            && alert_mode == ConversationAlertMode::MentionsOnly;

        let mut members = Vec::with_capacity(member_rows.len());
        for mr in member_rows {
            let profile = match profiles_map.get(&mr.user_id) {
                Some(p) => p.clone(),
                None => get_profile_cached(state, token, mr.user_id).await?,
            };
            let avatar_url = resolve_avatar_url(&profile.avatar_path);
            let presence = state.realtime.get_user_presence(mr.user_id);
            let is_online =
                presence.availability != crate::platform::dpapi::AvailabilityStatus::Offline;
            let last_active_at = if is_online {
                None
            } else {
                state
                    .realtime
                    .resolve_peer_last_active(mr.user_id, Some(&profile))
            };
            members.push(ConversationMemberDto {
                user_id: mr.user_id.to_string(),
                username: profile.username,
                display_name: profile.display_name,
                avatar_url,
                is_online,
                availability: presence.availability,
                status_note: presence.status_note,
                last_active_at,
                is_host: conv.host_id == Some(mr.user_id),
                joined_at: mr.joined_at,
            });
        }

        let mut latest_preview: Option<String> = None;
        let mut latest_timestamp = None;
        if let Some(last) = latest_by_conv.get(&conv.id).and_then(|o| o.as_ref()) {
            latest_timestamp = Some(last.created_at);
            if last.is_removed {
                let text = "Message removed".to_string();
                latest_preview = Some(text.clone());
                state.conversation_summary_cache.insert_preview(
                    conv.id,
                    CachedPreview {
                        message_id: last.id,
                        edited_at: last.edited_at,
                        is_removed: true,
                        preview_text: Zeroizing::new(text),
                        sender_id: last.sender_id,
                        expires_at: last.expires_at,
                        payload_digest: None,
                    },
                );
            } else if let (Some(nonce), Some(ct), Some(sig)) =
                (&last.nonce, &last.ciphertext, &last.signature)
            {
                let row_digest = summary_payload_digest(nonce, ct, sig);
                if let Some(cached) = state
                    .conversation_summary_cache
                    .get_preview(conv.id)
                    .filter(|p| {
                        p.message_id == last.id
                            && p.edited_at == last.edited_at
                            && !p.is_removed
                            && p.expires_at == last.expires_at
                            && p.payload_digest == Some(row_digest)
                            && last.expires_at.is_none_or(|exp| exp > now)
                    })
                {
                    latest_preview = Some(cached.preview_text.to_string());
                } else {
                    let ep_key_opt = if let Some(k) = epoch_keys.get(&(conv.id, last.epoch)) {
                        Some(*k)
                    } else {
                        ensure_epoch_key(state, conv.id, last.epoch).await.ok()
                    };
                    if let (Some(ep_key), Some(sender_prof)) =
                        (ep_key_opt, profiles_map.get(&last.sender_id))
                    {
                        if let Ok(sender_sign) = to_fixed_32(&sender_prof.public_sign_key) {
                            match verify_and_decrypt_message(
                                conv.id,
                                last.id,
                                last.epoch,
                                &ep_key,
                                &sender_sign,
                                nonce,
                                ct,
                                sig,
                            ) {
                                Ok(env) if env.expires_at == last.expires_at => {
                                    latest_preview = env
                                        .text
                                        .map(|t| super::spoiler::mask_spoilers(&t))
                                        .or_else(|| {
                                            env.system_notice
                                                .as_ref()
                                                .map(super::messages::system_notice_preview)
                                        })
                                        .or_else(|| {
                                            env.poll.as_ref().map(|p| format!("Poll: {}", p.question))
                                        })
                                        .or_else(|| {
                                            env.attachment.as_ref().map(|a| {
                                                if a.is_spoiler {
                                                    super::messages::spoiler_media_label(&a.mime_type)
                                                        .to_string()
                                                } else {
                                                    format!("[{}]", a.file_name)
                                                }
                                            })
                                        });
                                    if let Some(ref p_text) = latest_preview {
                                        state.conversation_summary_cache.insert_preview(
                                            conv.id,
                                            CachedPreview {
                                                message_id: last.id,
                                                edited_at: last.edited_at,
                                                is_removed: false,
                                                preview_text: Zeroizing::new(p_text.clone()),
                                                sender_id: last.sender_id,
                                                expires_at: last.expires_at,
                                                payload_digest: Some(row_digest),
                                            },
                                        );
                                    }
                                }
                                Ok(_) | Err(DecryptionStatus::VerificationFailed) => {
                                    latest_preview =
                                        Some("Verification failed — content blocked".to_string());
                                }
                                Err(_) => {}
                            }
                        }
                    }
                }
            }
        }

        let channel_fingerprint = if conv.needs_rekey {
            None
        } else {
            epoch_keys
                .get(&(conv.id, conv.current_epoch))
                .map(|ep_key| compute_channel_fingerprint(conv.id, conv.current_epoch, ep_key))
        };

        let avatar_url = if conv.is_group {
            resolve_group_avatar_url(&conv.avatar_path)
        } else {
            None
        };

        let mut topic: Option<String> = None;
        if conv.is_group {
            if let (
                Some(t_epoch),
                Some(t_by),
                Some(t_nonce),
                Some(t_ct),
                Some(t_sig),
            ) = (
                conv.topic_epoch,
                conv.topic_updated_by,
                conv.topic_nonce.as_deref(),
                conv.topic_ciphertext.as_deref(),
                conv.topic_signature.as_deref(),
            ) {
                let topic_digest = summary_payload_digest(t_nonce, t_ct, t_sig);
                if let Some(cached_topic) = state
                    .conversation_summary_cache
                    .get_topic(conv.id)
                    .filter(|t| {
                        t.topic_epoch == t_epoch
                            && Some(t.topic_updated_at) == conv.topic_updated_at
                            && t.payload_digest == topic_digest
                    })
                {
                    topic = Some(cached_topic.topic_text.to_string());
                } else {
                    let t_ep_opt = if let Some(k) = epoch_keys.get(&(conv.id, t_epoch)) {
                        Some(*k)
                    } else {
                        ensure_epoch_key(state, conv.id, t_epoch).await.ok()
                    };
                    let updater_opt = if let Some(p) = profiles_map.get(&t_by) {
                        Some(p.clone())
                    } else {
                        get_profile_cached(state, token, t_by).await.ok()
                    };
                    if let (Some(t_ep_key), Some(updater_prof)) = (t_ep_opt, updater_opt) {
                        if let Ok(updater_sign) = to_fixed_32(&updater_prof.public_sign_key) {
                            if let Ok(env) = verify_and_decrypt_group_topic(
                                conv.id,
                                t_by,
                                t_epoch,
                                &t_ep_key,
                                &updater_sign,
                                t_nonce,
                                t_ct,
                                t_sig,
                            ) {
                                topic = Some(env.topic.clone());
                                if let Some(updated_at) = conv.topic_updated_at {
                                    state.conversation_summary_cache.insert_topic(
                                        conv.id,
                                        CachedTopic {
                                            topic_updated_at: updated_at,
                                            topic_epoch: t_epoch,
                                            topic_text: Zeroizing::new(env.topic),
                                            payload_digest: topic_digest,
                                        },
                                    );
                                }
                            } else {
                                state.conversation_summary_cache.remove_topic(conv.id);
                            }
                        }
                    }
                }
            } else {
                state.conversation_summary_cache.remove_topic(conv.id);
            }
        }

        let (background_url, background_verification_failed) = verify_conversation_background_meta(
            state,
            token,
            &conv,
            &epoch_keys,
            &profiles_map,
        )
        .await;

        let conv_id = conv.id;
        let conv_is_group = conv.is_group;
        let conv_name = conv.name.clone();
        let conv_host_id = conv.host_id;
        let conv_current_epoch = conv.current_epoch;
        let conv_needs_rekey = conv.needs_rekey;
        let conv_disappearing_ttl = conv.disappearing_ttl_seconds;
        let conv_updated_at = conv.updated_at;

        if needs_attention_scan {
            attention_targets.push((idx, conv, effective_unread));
        }

        out.push(ConversationDto {
            id: conv_id.to_string(),
            is_group: conv_is_group,
            name: conv_name,
            avatar_url,
            topic,
            host_id: conv_host_id.map(|id| id.to_string()),
            current_epoch: conv_current_epoch,
            needs_rekey: conv_needs_rekey,
            channel_fingerprint,
            members,
            latest_preview,
            latest_timestamp,
            unread_count: effective_unread,
            is_self,
            unread_attention_message_ids: Vec::new(),
            disappearing_ttl_seconds: conv_disappearing_ttl.and_then(|v| u32::try_from(v).ok()),
            background_url,
            background_verification_failed,
            updated_at: conv_updated_at,
        });
    }

    if !attention_targets.is_empty() {
        let scanned = stream::iter(attention_targets.into_iter().map(|(idx, conv, eff)| {
            let pmap = &profiles_map;
            let ekeys = &epoch_keys;
            let sess_ref = &sess;
            async move {
                let ids = scan_unread_attention_message_ids(
                    state, sess_ref, &conv, eff, ekeys, pmap,
                )
                .await
                .unwrap_or_default();
                (idx, conv.id, ids)
            }
        }))
        .buffer_unordered(4)
        .collect::<Vec<_>>()
        .await;
        for (idx, cid, ids) in scanned {
            let parsed_ids: HashSet<Uuid> =
                ids.iter().filter_map(|s| Uuid::parse_str(s).ok()).collect();
            state
                .conversation_summary_cache
                .set_unread_attention(cid, parsed_ids);
            out[idx].unread_attention_message_ids = ids;
        }
    }

    Ok(out)
}

async fn scan_unread_attention_message_ids(
    state: &AppState,
    sess: &crate::platform::dpapi::DpapiProtectedSession,
    conv: &crate::supabase::ConversationRow,
    effective_unread: u32,
    epoch_keys: &HashMap<(Uuid, i32), [u8; 32]>,
    profiles_map: &HashMap<Uuid, crate::supabase::ProfileRow>,
) -> Result<Vec<String>, AppError> {
    let token = &sess.supabase_access_token;
    let watermark = sess.local_read_watermarks.get(&conv.id);
    let max_scan = (effective_unread as usize).min(200);
    if max_scan == 0 {
        return Ok(Vec::new());
    }
    let mut local_profiles: HashMap<Uuid, crate::supabase::ProfileRow> = HashMap::new();

    let mut scanned = 0usize;
    let mut before_ts: Option<chrono::DateTime<chrono::Utc>> = None;
    let mut before_id: Option<Uuid> = None;
    let mut matches: Vec<(chrono::DateTime<chrono::Utc>, Uuid)> = Vec::new();

    while scanned < max_scan {
        let page_limit = (max_scan - scanned).min(100) as u32;
        let rows = state
            .supabase
            .list_messages(token, conv.id, page_limit, before_ts, before_id)
            .await?;
        if rows.is_empty() {
            break;
        }
        scanned += rows.len();
        let oldest_row = rows.first().expect("non-empty");
        before_ts = Some(oldest_row.created_at);
        before_id = Some(oldest_row.id);

        let mut hit_watermark = false;
        let mut candidate_indices: Vec<usize> = Vec::new();
        let mut candidate_ids: Vec<Uuid> = Vec::new();
        for (idx, row) in rows.iter().enumerate() {
            if let Some(wm) = watermark {
                if (row.created_at, row.id) <= (wm.created_at, wm.message_id) {
                    hit_watermark = true;
                    continue;
                }
            }
            if row.is_removed || row.sender_id == sess.user_id {
                continue;
            }
            candidate_indices.push(idx);
            candidate_ids.push(row.id);
        }

        if !candidate_ids.is_empty() {
            let read_ids = state
                .supabase
                .list_user_read_message_ids(token, conv.id, sess.user_id, &candidate_ids)
                .await
                .unwrap_or_default();

            let mut missing_senders: Vec<Uuid> = Vec::new();
            for &idx in &candidate_indices {
                let row = &rows[idx];
                if !read_ids.contains(&row.id)
                    && !profiles_map.contains_key(&row.sender_id)
                    && !local_profiles.contains_key(&row.sender_id)
                {
                    missing_senders.push(row.sender_id);
                }
            }
            if !missing_senders.is_empty() {
                missing_senders.sort();
                missing_senders.dedup();
                if let Ok(extra) = get_profiles_cached(state, token, &missing_senders).await {
                    local_profiles.extend(extra);
                }
            }

            let mut pending_reply_checks: Vec<(chrono::DateTime<chrono::Utc>, Uuid, Uuid)> =
                Vec::new();
            let mut parent_ids: Vec<Uuid> = Vec::new();

            for &idx in &candidate_indices {
                let row = &rows[idx];
                if read_ids.contains(&row.id) {
                    continue;
                }
                let (Some(nonce), Some(ct), Some(sig)) =
                    (&row.nonce, &row.ciphertext, &row.signature)
                else {
                    continue;
                };
                let ep_key = if let Some(k) = epoch_keys.get(&(conv.id, row.epoch)) {
                    *k
                } else if let Ok(k) = ensure_epoch_key(state, conv.id, row.epoch).await {
                    k
                } else {
                    continue;
                };
                let Some(sender_prof) = profiles_map
                    .get(&row.sender_id)
                    .or_else(|| local_profiles.get(&row.sender_id))
                else {
                    continue;
                };
                let Ok(sender_sign) = to_fixed_32(&sender_prof.public_sign_key) else {
                    continue;
                };
                let Ok(env) = verify_and_decrypt_message(
                    conv.id,
                    row.id,
                    row.epoch,
                    &ep_key,
                    &sender_sign,
                    nonce,
                    ct,
                    sig,
                ) else {
                    continue;
                };
                if env.expires_at != row.expires_at || env.system_notice.is_some() {
                    continue;
                }

                if super::message_mentions_user_or_all(
                    env.text.as_deref(),
                    &sess.username,
                    conv.is_group,
                ) {
                    matches.push((row.created_at, row.id));
                } else if let Some(parent_id) = env.reply_to_message_id {
                    if parent_id != row.id {
                        pending_reply_checks.push((row.created_at, row.id, parent_id));
                        parent_ids.push(parent_id);
                    }
                }
            }

            if !parent_ids.is_empty() {
                parent_ids.sort();
                parent_ids.dedup();
                if let Ok(parents) = state
                    .supabase
                    .get_messages_by_ids(token, &parent_ids)
                    .await
                {
                    let valid_parents: HashSet<Uuid> = parents
                        .into_iter()
                        .filter(|p| p.conversation_id == conv.id && p.sender_id == sess.user_id)
                        .map(|p| p.id)
                        .collect();
                    for (ts, mid, pid) in pending_reply_checks {
                        if valid_parents.contains(&pid) {
                            matches.push((ts, mid));
                        }
                    }
                }
            }
        }

        if hit_watermark || rows.len() < page_limit as usize {
            break;
        }
    }

    matches.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    Ok(matches.into_iter().map(|(_, id)| id.to_string()).collect())
}

pub async fn conversation_open_note_to_self_core(
    state: &AppState,
) -> Result<ConversationDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let dpk = direct_pair_key(sess.user_id, sess.user_id);
    if let Some(existing) = state
        .supabase
        .find_direct_conversation(&sess.supabase_access_token, &dpk)
        .await?
    {
        return build_conversation_dto(state, existing).await;
    }

    let now = Utc::now();
    let conv_id = Uuid::new_v4();
    let conv = ConversationRow {
        id: conv_id,
        is_group: false,
        name: None,
        direct_pair_key: Some(dpk),
        host_id: None,
        current_epoch: 1,
        needs_rekey: false,
        avatar_path: None,
        topic_epoch: None,
        topic_updated_by: None,
        topic_nonce: None,
        topic_ciphertext: None,
        topic_signature: None,
        topic_updated_at: None,
        disappearing_ttl_seconds: None,
        disappearing_updated_by: None,
        disappearing_updated_at: None,
        bg_id: None,
        bg_epoch: None,
        bg_updated_by: None,
        bg_object_path: None,
        bg_nonce: None,
        bg_ciphertext: None,
        bg_signature: None,
        bg_updated_at: None,
        created_at: now,
        updated_at: now,
    };

    let members = vec![ConversationMemberRow {
        conversation_id: conv_id,
        user_id: sess.user_id,
        joined_at: now,
        added_by: sess.user_id,
    }];

    let self_profile = state
        .supabase
        .get_profile(&sess.supabase_access_token, sess.user_id)
        .await?;
    let epoch_key = generate_epoch_key();
    let rec_pub = to_fixed_32(&self_profile.public_enc_key)?;
    let bundle = wrap_epoch_key_for_recipient(
        conv_id,
        1,
        &epoch_key,
        sess.user_id,
        &rec_pub,
        sess.user_id,
        &sess.ed25519_private_key,
    )
    .map_err(|_| AppError::new("CRYPTO_ERROR", "Epoch key wrapping failed"))?;

    let wrapped_rows = vec![ConversationMemberKeyRow {
        conversation_id: conv_id,
        epoch: 1,
        recipient_id: sess.user_id,
        distributor_id: sess.user_id,
        ephemeral_pub_key: bundle.ephemeral_pub_key.to_vec(),
        nonce: bundle.nonce.to_vec(),
        wrapped_key: bundle.wrapped_key.to_vec(),
        signature: bundle.signature.to_vec(),
        created_at: now,
    }];

    let created = state
        .supabase
        .create_conversation(
            &sess.supabase_access_token,
            &conv,
            &members,
            &wrapped_rows,
        )
        .await?;

    if created.id == conv_id {
        let ep_bytes = *epoch_key;
        state
            .mutate_session_for_user(sess.user_id, move |cur| {
                cur.cached_epoch_keys
                    .insert(epoch_cache_key(created.id, 1), ep_bytes);
            })
            .await?;
    }

    build_conversation_dto(state, created).await
}

pub async fn conversation_start_direct_core(
    state: &AppState,
    contact_user_id: &str,
) -> Result<ConversationDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let target_id = Uuid::parse_str(contact_user_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid contact user ID"))?;

    let contacts = state
        .supabase
        .list_contacts(&sess.supabase_access_token, sess.user_id)
        .await?;
    let target_profile = contacts
        .into_iter()
        .find(|c| c.id == target_id)
        .ok_or_else(|| {
            AppError::new(
                "CONTACT_REQUIRED",
                "Add this user as a contact by username first.",
            )
        })?;

    let dpk = direct_pair_key(sess.user_id, target_id);
    if let Some(existing) = state
        .supabase
        .find_direct_conversation(&sess.supabase_access_token, &dpk)
        .await?
    {
        return build_conversation_dto(state, existing).await;
    }

    let now = Utc::now();
    let conv_id = Uuid::new_v4();
    let conv = ConversationRow {
        id: conv_id,
        is_group: false,
        name: None,
        direct_pair_key: Some(dpk),
        host_id: None,
        current_epoch: 1,
        needs_rekey: false,
        avatar_path: None,
        topic_epoch: None,
        topic_updated_by: None,
        topic_nonce: None,
        topic_ciphertext: None,
        topic_signature: None,
        topic_updated_at: None,
        disappearing_ttl_seconds: None,
        disappearing_updated_by: None,
        disappearing_updated_at: None,
        bg_id: None,
        bg_epoch: None,
        bg_updated_by: None,
        bg_object_path: None,
        bg_nonce: None,
        bg_ciphertext: None,
        bg_signature: None,
        bg_updated_at: None,
        created_at: now,
        updated_at: now,
    };

    let members = vec![
        ConversationMemberRow {
            conversation_id: conv_id,
            user_id: sess.user_id,
            joined_at: now,
            added_by: sess.user_id,
        },
        ConversationMemberRow {
            conversation_id: conv_id,
            user_id: target_id,
            joined_at: now,
            added_by: sess.user_id,
        },
    ];

    let self_profile = state
        .supabase
        .get_profile(&sess.supabase_access_token, sess.user_id)
        .await?;
    let epoch_key = generate_epoch_key();

    let mut wrapped_rows = Vec::with_capacity(2);
    for recipient in [&self_profile, &target_profile] {
        let rec_pub = to_fixed_32(&recipient.public_enc_key)?;
        let bundle = wrap_epoch_key_for_recipient(
            conv_id,
            1,
            &epoch_key,
            recipient.id,
            &rec_pub,
            sess.user_id,
            &sess.ed25519_private_key,
        )
        .map_err(|_| AppError::new("CRYPTO_ERROR", "Epoch key wrapping failed"))?;

        wrapped_rows.push(ConversationMemberKeyRow {
            conversation_id: conv_id,
            epoch: 1,
            recipient_id: recipient.id,
            distributor_id: sess.user_id,
            ephemeral_pub_key: bundle.ephemeral_pub_key.to_vec(),
            nonce: bundle.nonce.to_vec(),
            wrapped_key: bundle.wrapped_key.to_vec(),
            signature: bundle.signature.to_vec(),
            created_at: now,
        });
    }

    let saved = state
        .supabase
        .create_conversation(&sess.supabase_access_token, &conv, &members, &wrapped_rows)
        .await?;

    // Cache local Epoch 1 key ONLY if our proposed conversation won the creation race.
    if saved.id == conv.id {
        let saved_id = saved.id;
        let ep_key_val = *epoch_key;
        state
            .mutate_session_for_user(sess.user_id, move |cur| {
                cur.cached_epoch_keys
                    .insert(epoch_cache_key(saved_id, 1), ep_key_val);
            })
            .await?;
    }

    build_conversation_dto(state, saved).await
}

fn sanitize_and_validate_group_topic_input(
    raw: Option<String>,
) -> Result<Option<String>, AppError> {
    let Some(text) = raw else {
        return Ok(None);
    };
    let cleaned: String = text.chars().filter(|c| !c.is_control()).collect();
    let trimmed = cleaned.trim().to_string();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if !validate_group_topic(&trimmed) {
        return Err(AppError::new(
            "INVALID_GROUP_TOPIC",
            "Group topic must be 100 characters or fewer.",
        ));
    }
    Ok(Some(trimmed))
}

fn read_and_validate_group_avatar_file(
    file_path: &str,
) -> Result<(&'static str, &'static str, Vec<u8>), AppError> {
    let bytes = std::fs::read(file_path)
        .map_err(|_| AppError::new("IO_ERROR", "Unable to read group avatar file."))?;
    if bytes.is_empty() || bytes.len() > 5 * 1024 * 1024 {
        return Err(AppError::new(
            "FILE_TOO_LARGE",
            "Group avatar must be between 1 byte and 5 MB.",
        ));
    }
    let mime = detect_avatar_mime_bytes("", &bytes).ok_or_else(|| {
        AppError::new(
            "UNSUPPORTED_MEDIA",
            "Group avatar must be a PNG, JPG, or WEBP image.",
        )
    })?;
    let ext = match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        _ => return Err(AppError::new("UNSUPPORTED_MEDIA", "Unsupported avatar format.")),
    };
    Ok((ext, mime, bytes))
}

pub async fn conversation_create_group_core(
    state: &AppState,
    name: &str,
    member_user_ids: Vec<String>,
) -> Result<ConversationDto, AppError> {
    conversation_create_group_with_identity_core(state, name, member_user_ids, None, None).await
}

pub async fn conversation_create_group_with_identity_core(
    state: &AppState,
    name: &str,
    member_user_ids: Vec<String>,
    avatar_file_path: Option<String>,
    topic: Option<String>,
) -> Result<ConversationDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let group_name = validate_group_name(name)?;
    let validated_topic = sanitize_and_validate_group_topic_input(topic)?;
    let prepared_avatar = match avatar_file_path.as_deref().map(str::trim).filter(|s| !s.is_empty())
    {
        Some(path) => Some(read_and_validate_group_avatar_file(path)?),
        None => None,
    };

    let contacts = state
        .supabase
        .list_contacts(&sess.supabase_access_token, sess.user_id)
        .await?;

    let mut unique_ids = vec![sess.user_id];
    for id_str in member_user_ids {
        let uid = Uuid::parse_str(&id_str)
            .map_err(|_| AppError::new("INVALID_ID", "Invalid member user ID"))?;
        if uid != sess.user_id && !unique_ids.contains(&uid) {
            if !contacts.iter().any(|c| c.id == uid) {
                return Err(AppError::new(
                    "CONTACT_REQUIRED",
                    "All group members must be in your contacts.",
                ));
            }
            unique_ids.push(uid);
        }
    }

    if unique_ids.len() > MAX_GROUP_MEMBERS {
        return Err(AppError::new(
            "GROUP_LIMIT_EXCEEDED",
            "Group chats support up to 100 members.",
        ));
    }

    let now = Utc::now();
    let conv_id = Uuid::new_v4();
    let conv = ConversationRow {
        id: conv_id,
        is_group: true,
        name: Some(group_name),
        direct_pair_key: None,
        host_id: Some(sess.user_id),
        current_epoch: 1,
        needs_rekey: false,
        avatar_path: None,
        topic_epoch: None,
        topic_updated_by: None,
        topic_nonce: None,
        topic_ciphertext: None,
        topic_signature: None,
        topic_updated_at: None,
        disappearing_ttl_seconds: None,
        disappearing_updated_by: None,
        disappearing_updated_at: None,
        bg_id: None,
        bg_epoch: None,
        bg_updated_by: None,
        bg_object_path: None,
        bg_nonce: None,
        bg_ciphertext: None,
        bg_signature: None,
        bg_updated_at: None,
        created_at: now,
        updated_at: now,
    };

    let members: Vec<ConversationMemberRow> = unique_ids
        .iter()
        .map(|uid| ConversationMemberRow {
            conversation_id: conv_id,
            user_id: *uid,
            joined_at: now,
            added_by: sess.user_id,
        })
        .collect();

    let epoch_key = generate_epoch_key();
    let profiles_map =
        get_profiles_cached(state, &sess.supabase_access_token, &unique_ids).await?;
    let mut wrapped_rows = Vec::with_capacity(unique_ids.len());
    for uid in unique_ids {
        let prof = match profiles_map.get(&uid) {
            Some(p) => p.clone(),
            None => get_profile_cached(state, &sess.supabase_access_token, uid).await?,
        };
        let rec_pub = to_fixed_32(&prof.public_enc_key)?;
        let bundle = wrap_epoch_key_for_recipient(
            conv_id,
            1,
            &epoch_key,
            uid,
            &rec_pub,
            sess.user_id,
            &sess.ed25519_private_key,
        )
        .map_err(|_| AppError::new("CRYPTO_ERROR", "Epoch key wrapping failed"))?;

        wrapped_rows.push(ConversationMemberKeyRow {
            conversation_id: conv_id,
            epoch: 1,
            recipient_id: uid,
            distributor_id: sess.user_id,
            ephemeral_pub_key: bundle.ephemeral_pub_key.to_vec(),
            nonce: bundle.nonce.to_vec(),
            wrapped_key: bundle.wrapped_key.to_vec(),
            signature: bundle.signature.to_vec(),
            created_at: now,
        });
    }

    let mut saved = state
        .supabase
        .create_conversation(&sess.supabase_access_token, &conv, &members, &wrapped_rows)
        .await?;

    // Cache local Epoch 1 key ONLY if our proposed conversation won the creation race.
    if saved.id == conv.id {
        let saved_id = saved.id;
        let ep_key_val = *epoch_key;
        state
            .mutate_session_for_user(sess.user_id, move |cur| {
                cur.cached_epoch_keys
                    .insert(epoch_cache_key(saved_id, 1), ep_key_val);
            })
            .await?;

        if let Some((ext, mime, bytes)) = prepared_avatar {
            let obj_path = format!("groups/{saved_id}/{}.{ext}", Uuid::new_v4());
            state
                .supabase
                .upload_storage_object(
                    &sess.supabase_access_token,
                    "avatars",
                    &obj_path,
                    mime,
                    bytes.clone(),
                )
                .await?;
            saved = state
                .supabase
                .rpc_update_group_avatar(
                    &sess.supabase_access_token,
                    sess.user_id,
                    saved_id,
                    Some(&obj_path),
                    None,
                )
                .await?;
            state.avatar_cache.insert(obj_path, mime.to_string(), bytes);
        }

        if let Some(topic_text) = validated_topic {
            let enc_topic = encrypt_and_sign_group_topic(
                saved_id,
                sess.user_id,
                1,
                &epoch_key,
                &sess.ed25519_private_key,
                &topic_text,
            )
            .map_err(|_| AppError::new("CRYPTO_ERROR", "Group topic encryption failed"))?;
            saved = state
                .supabase
                .rpc_update_group_topic(
                    &sess.supabase_access_token,
                    sess.user_id,
                    saved_id,
                    Some(1),
                    Some(&enc_topic.nonce),
                    Some(&enc_topic.ciphertext),
                    Some(&enc_topic.signature),
                )
                .await?;
        }
    }

    build_conversation_dto(state, saved).await
}

fn encrypt_system_notice(
    conversation_id: Uuid,
    epoch: i32,
    epoch_key: &[u8; 32],
    ed25519_private_key: &[u8; 32],
    notice: SystemNoticeEnvelope,
) -> Result<(Uuid, crate::crypto::aead::EncryptedMessagePayload), AppError> {
    let notice_msg_id = Uuid::new_v4();
    let envelope = EncryptedMessageEnvelope {
        text: None,
        attachment: None,
        reply_to_message_id: None,
        reply_quote_text: None,
        reply_to_expires_at: None,
        is_forwarded: false,
        poll: None,
        link_preview: None,
        expires_at: None,
        system_notice: Some(notice),
    };
    let enc = encrypt_and_sign_message(
        conversation_id,
        notice_msg_id,
        epoch,
        epoch_key,
        ed25519_private_key,
        &envelope,
    )
    .map_err(|_| AppError::new("CRYPTO_ERROR", "System notice encryption failed"))?;
    Ok((notice_msg_id, enc))
}

async fn finalize_system_notice_dto(
    state: &AppState,
    access_token: &str,
    notice_msg_id: Uuid,
) -> Result<super::MessageDto, AppError> {
    state
        .recent_sent_ids
        .lock()
        .expect("recent_sent_ids")
        .put(notice_msg_id, std::time::Instant::now());
    let notice_row = state
        .supabase
        .get_message(access_token, notice_msg_id)
        .await?;
    super::messages::decrypt_message_row(state, notice_row).await
}

pub async fn conversation_update_group_avatar_with_notice_core(
    state: &AppState,
    conversation_id: &str,
    avatar_file_path: Option<String>,
) -> Result<(ConversationDto, Option<super::MessageDto>), AppError> {
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
    let conv = state
        .supabase
        .get_conversation_by_id(&sess.supabase_access_token, cid)
        .await?;
    if !conv.is_group {
        return Err(AppError::new(
            "FORBIDDEN",
            "Only group conversations support custom avatars.",
        ));
    }
    let members = state
        .supabase
        .list_conversation_members(&sess.supabase_access_token, cid)
        .await?;
    if !members.iter().any(|m| m.user_id == sess.user_id) {
        return Err(AppError::new(
            "FORBIDDEN",
            "You are not a member of this conversation.",
        ));
    }
    let old_path = conv.avatar_path.clone();
    let trimmed_path = avatar_file_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if trimmed_path.is_none() && old_path.is_none() {
        let dto = build_conversation_dto(state, conv).await?;
        return Ok((dto, None));
    }

    let prepared_avatar = match trimmed_path {
        Some(path) => Some(read_and_validate_group_avatar_file(path)?),
        None => None,
    };

    let (active_epoch, epoch_key) =
        super::messages::ensure_group_rekeyed_for_send(state, &sess, &conv).await?;
    let (notice_msg_id, notice_enc) = encrypt_system_notice(
        cid,
        active_epoch,
        &epoch_key,
        &sess.ed25519_private_key,
        SystemNoticeEnvelope::GroupAvatarChanged {
            is_removed: prepared_avatar.is_none(),
        },
    )?;
    let notice_input = EncryptedNoticeInput {
        notice_id: notice_msg_id,
        epoch: active_epoch,
        nonce: &notice_enc.nonce,
        ciphertext: &notice_enc.ciphertext,
        signature: &notice_enc.signature,
    };

    let updated = match prepared_avatar {
        Some((ext, mime, bytes)) => {
            let new_path = format!("groups/{cid}/{}.{ext}", Uuid::new_v4());
            state
                .supabase
                .upload_storage_object(
                    &sess.supabase_access_token,
                    "avatars",
                    &new_path,
                    mime,
                    bytes.clone(),
                )
                .await?;
            let rpc_res = state
                .supabase
                .rpc_update_group_avatar(
                    &sess.supabase_access_token,
                    sess.user_id,
                    cid,
                    Some(&new_path),
                    Some(notice_input),
                )
                .await;
            let row = match rpc_res {
                Ok(r) => r,
                Err(err) => {
                    let _ = state
                        .supabase
                        .delete_storage_object(&sess.supabase_access_token, "avatars", &new_path)
                        .await;
                    return Err(err.into());
                }
            };
            state.avatar_cache.insert(new_path, mime.to_string(), bytes);
            row
        }
        None => {
            state
                .supabase
                .rpc_update_group_avatar(
                    &sess.supabase_access_token,
                    sess.user_id,
                    cid,
                    None,
                    Some(notice_input),
                )
                .await?
        }
    };

    if let Some(prev) = old_path {
        state.avatar_cache.invalidate(&prev);
        let _ = state
            .supabase
            .delete_storage_object(&sess.supabase_access_token, "avatars", &prev)
            .await;
    }

    let notice_dto =
        finalize_system_notice_dto(state, &sess.supabase_access_token, notice_msg_id).await?;
    let conv_dto = build_conversation_dto(state, updated).await?;
    Ok((conv_dto, Some(notice_dto)))
}

pub async fn conversation_update_group_avatar_core(
    state: &AppState,
    conversation_id: &str,
    avatar_file_path: Option<String>,
) -> Result<ConversationDto, AppError> {
    let (conv_dto, _) =
        conversation_update_group_avatar_with_notice_core(state, conversation_id, avatar_file_path)
            .await?;
    Ok(conv_dto)
}

pub async fn conversation_update_group_topic_core(
    state: &AppState,
    conversation_id: &str,
    topic: Option<String>,
) -> Result<ConversationDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
    let validated_topic = sanitize_and_validate_group_topic_input(topic)?;
    let conv = state
        .supabase
        .get_conversation_by_id(&sess.supabase_access_token, cid)
        .await?;
    if !conv.is_group {
        return Err(AppError::new(
            "FORBIDDEN",
            "Only group conversations support group topics.",
        ));
    }

    let updated = match validated_topic {
        None => {
            state
                .supabase
                .rpc_update_group_topic(
                    &sess.supabase_access_token,
                    sess.user_id,
                    cid,
                    None,
                    None,
                    None,
                    None,
                )
                .await?
        }
        Some(topic_text) => {
            let (active_epoch, epoch_key) =
                crate::commands::messages::ensure_group_rekeyed_for_send(state, &sess, &conv)
                    .await?;
            let enc = encrypt_and_sign_group_topic(
                cid,
                sess.user_id,
                active_epoch,
                &epoch_key,
                &sess.ed25519_private_key,
                &topic_text,
            )
            .map_err(|_| AppError::new("CRYPTO_ERROR", "Group topic encryption failed"))?;
            state
                .supabase
                .rpc_update_group_topic(
                    &sess.supabase_access_token,
                    sess.user_id,
                    cid,
                    Some(active_epoch),
                    Some(&enc.nonce),
                    Some(&enc.ciphertext),
                    Some(&enc.signature),
                )
                .await?
        }
    };

    state.conversation_summary_cache.remove_topic(cid);
    build_conversation_dto(state, updated).await
}

pub async fn conversation_rename_group_with_notice_core(
    state: &AppState,
    conversation_id: &str,
    name: &str,
) -> Result<(ConversationDto, Option<super::MessageDto>), AppError> {
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
    let valid_name = validate_group_name(name)?;
    let conv = state
        .supabase
        .get_conversation_by_id(&sess.supabase_access_token, cid)
        .await?;
    if !conv.is_group {
        return Err(AppError::new(
            "FORBIDDEN",
            "Only group conversations can be renamed.",
        ));
    }
    let members = state
        .supabase
        .list_conversation_members(&sess.supabase_access_token, cid)
        .await?;
    if !members.iter().any(|m| m.user_id == sess.user_id) {
        return Err(AppError::new(
            "FORBIDDEN",
            "You are not a member of this conversation.",
        ));
    }

    if conv.name.as_deref() == Some(valid_name.as_str()) {
        let dto = build_conversation_dto(state, conv).await?;
        return Ok((dto, None));
    }

    let (active_epoch, epoch_key) =
        super::messages::ensure_group_rekeyed_for_send(state, &sess, &conv).await?;
    let (notice_msg_id, notice_enc) = encrypt_system_notice(
        cid,
        active_epoch,
        &epoch_key,
        &sess.ed25519_private_key,
        SystemNoticeEnvelope::GroupNameChanged {
            new_name: valid_name.clone(),
        },
    )?;

    let updated = state
        .supabase
        .rename_group(
            &sess.supabase_access_token,
            sess.user_id,
            cid,
            &valid_name,
            Some(EncryptedNoticeInput {
                notice_id: notice_msg_id,
                epoch: active_epoch,
                nonce: &notice_enc.nonce,
                ciphertext: &notice_enc.ciphertext,
                signature: &notice_enc.signature,
            }),
        )
        .await?;
    state.conversation_summary_cache.remove_conversation(cid);
    let notice_dto =
        finalize_system_notice_dto(state, &sess.supabase_access_token, notice_msg_id).await?;
    let conv_dto = build_conversation_dto(state, updated).await?;
    Ok((conv_dto, Some(notice_dto)))
}

pub async fn conversation_rename_group_core(
    state: &AppState,
    conversation_id: &str,
    name: &str,
) -> Result<ConversationDto, AppError> {
    let (conv_dto, _) =
        conversation_rename_group_with_notice_core(state, conversation_id, name).await?;
    Ok(conv_dto)
}

pub async fn conversation_add_group_member_core(
    state: &AppState,
    conversation_id: &str,
    contact_user_id: &str,
) -> Result<ConversationDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
    let target_id = Uuid::parse_str(contact_user_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid contact user ID"))?;

    let conv = state
        .supabase
        .get_conversation_by_id(&sess.supabase_access_token, cid)
        .await
        .map_err(|_| AppError::new("NOT_FOUND", "Group conversation not found"))?;
    if !conv.is_group {
        return Err(AppError::new("NOT_FOUND", "Group conversation not found"));
    }

    let existing_members = state
        .supabase
        .list_conversation_members(&sess.supabase_access_token, cid)
        .await?;
    if existing_members.len() >= MAX_GROUP_MEMBERS {
        return Err(AppError::new(
            "GROUP_LIMIT_EXCEEDED",
            "Group chats support up to 100 members.",
        ));
    }

    let contacts = state
        .supabase
        .list_contacts(&sess.supabase_access_token, sess.user_id)
        .await?;
    let target_profile = contacts
        .into_iter()
        .find(|c| c.id == target_id)
        .ok_or_else(|| {
            AppError::new(
                "CONTACT_REQUIRED",
                "Only contacts can be added to a group.",
            )
        })?;

    let target_pub = to_fixed_32(&target_profile.public_enc_key)?;
    let now = Utc::now();

    // Grant all historical epoch keys 1..=current_epoch so the new member decrypts full history (FR-008).
    let mut historical_keys = Vec::with_capacity(conv.current_epoch as usize);
    for epoch in 1..=conv.current_epoch {
        let ep_key = ensure_epoch_key(state, cid, epoch).await?;
        let bundle = wrap_epoch_key_for_recipient(
            cid,
            epoch,
            &ep_key,
            target_id,
            &target_pub,
            sess.user_id,
            &sess.ed25519_private_key,
        )
        .map_err(|_| AppError::new("CRYPTO_ERROR", "Historical key wrapping failed"))?;

        historical_keys.push(ConversationMemberKeyRow {
            conversation_id: cid,
            epoch,
            recipient_id: target_id,
            distributor_id: sess.user_id,
            ephemeral_pub_key: bundle.ephemeral_pub_key.to_vec(),
            nonce: bundle.nonce.to_vec(),
            wrapped_key: bundle.wrapped_key.to_vec(),
            signature: bundle.signature.to_vec(),
            created_at: now,
        });
    }

    let member_row = ConversationMemberRow {
        conversation_id: cid,
        user_id: target_id,
        joined_at: now,
        added_by: sess.user_id,
    };

    state
        .supabase
        .add_group_member_with_keys(&sess.supabase_access_token, member_row, historical_keys)
        .await?;

    state.conversation_summary_cache.remove_conversation(cid);
    load_conversation_dto(state, cid).await
}

async fn rotate_epoch_and_remove(
    state: &AppState,
    cid: Uuid,
    target_user_id: Uuid,
) -> Result<Option<ConversationDto>, AppError> {
    let sess = state.ensure_active_session().await?;
    let conv = state
        .supabase
        .get_conversation_by_id(&sess.supabase_access_token, cid)
        .await
        .map_err(|_| AppError::new("NOT_FOUND", "Group conversation not found"))?;
    if !conv.is_group {
        return Err(AppError::new("NOT_FOUND", "Group conversation not found"));
    }

    if target_user_id != sess.user_id && conv.host_id != Some(sess.user_id) {
        return Err(AppError::new(
            "FORBIDDEN",
            "Only the group host can remove other members.",
        ));
    }

    let members = state
        .supabase
        .list_conversation_members(&sess.supabase_access_token, cid)
        .await?;
    let remaining: Vec<_> = members
        .into_iter()
        .filter(|m| m.user_id != target_user_id)
        .collect();

    let new_epoch = conv.current_epoch + 1;
    let new_epoch_key = generate_epoch_key();
    let remaining_ids: Vec<Uuid> = remaining.iter().map(|m| m.user_id).collect();
    let profiles_map =
        get_profiles_cached(state, &sess.supabase_access_token, &remaining_ids).await?;
    let mut wrapped_items = Vec::with_capacity(remaining.len());

    for rem in &remaining {
        let prof = match profiles_map.get(&rem.user_id) {
            Some(p) => p.clone(),
            None => get_profile_cached(state, &sess.supabase_access_token, rem.user_id).await?,
        };
        let pub_key = to_fixed_32(&prof.public_enc_key)?;
        let bundle = wrap_epoch_key_for_recipient(
            cid,
            new_epoch,
            &new_epoch_key,
            rem.user_id,
            &pub_key,
            sess.user_id,
            &sess.ed25519_private_key,
        )
        .map_err(|_| AppError::new("CRYPTO_ERROR", "Epoch rotation key wrapping failed"))?;

        wrapped_items.push(WrappedKeyRpcItem {
            recipient_id: rem.user_id,
            ephemeral_pub_key_b64: B64.encode(bundle.ephemeral_pub_key),
            nonce_b64: B64.encode(bundle.nonce),
            wrapped_key_b64: B64.encode(bundle.wrapped_key),
            signature_b64: B64.encode(bundle.signature),
        });
    }

    state
        .supabase
        .rpc_remove_or_leave_group_member(
            &sess.supabase_access_token,
            sess.user_id,
            cid,
            target_user_id,
            Some(new_epoch),
            &wrapped_items,
        )
        .await?;

    if target_user_id == sess.user_id || remaining.is_empty() {
        return Ok(None);
    }

    let ep_key_val = *new_epoch_key;
    state
        .mutate_session_for_user(sess.user_id, move |cur| {
            cur.cached_epoch_keys
                .insert(epoch_cache_key(cid, new_epoch), ep_key_val);
        })
        .await?;
    state.conversation_summary_cache.remove_conversation(cid);

    Ok(Some(load_conversation_dto(state, cid).await?))
}

pub async fn conversation_remove_group_member_core(
    state: &AppState,
    conversation_id: &str,
    target_user_id: &str,
) -> Result<ConversationDto, AppError> {
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
    let tid = Uuid::parse_str(target_user_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid target user ID"))?;

    rotate_epoch_and_remove(state, cid, tid)
        .await?
        .ok_or_else(|| AppError::new("GROUP_CLOSED", "Group closed"))
}

pub async fn purge_local_conversation_state(
    state: &AppState,
    user_id: Uuid,
    cid: Uuid,
) -> Result<bool, AppError> {
    state.media_cache.remove_conversation(cid);
    state.media_descriptor_cache.remove_conversation(cid);
    state.search_index.remove_conversation(cid);
    state.conversation_summary_cache.remove_conversation(cid);

    let prefix = format!("{cid}:");
    let removed_ids: Arc<std::sync::Mutex<Vec<Uuid>>> =
        Arc::new(std::sync::Mutex::new(Vec::new()));
    let removed_ids_ref = Arc::clone(&removed_ids);
    state
        .mutate_session_if_dirty(user_id, move |cur| {
            let prev_keys = cur.cached_epoch_keys.len();
            cur.cached_epoch_keys
                .retain(|k, _| !k.starts_with(&prefix));
            let prev_bm = cur.saved_bookmarks.len();
            cur.saved_bookmarks.retain(|b| b.conversation_id != cid);
            let mut ids = removed_ids_ref.lock().expect("removed_ids");
            cur.outbox.retain(|e| {
                if e.conversation_id == cid {
                    ids.push(e.client_id);
                    false
                } else {
                    true
                }
            });
            cur.cached_epoch_keys.len() != prev_keys
                || cur.saved_bookmarks.len() != prev_bm
                || !ids.is_empty()
        })
        .await?;

    let ids = removed_ids.lock().expect("removed_ids");
    if !ids.is_empty() {
        let mut blobs = state
            .outbox_pasted_blobs
            .lock()
            .expect("outbox pasted blobs");
        for id in ids.iter() {
            blobs.remove(id);
        }
        return Ok(true);
    }
    Ok(false)
}

pub async fn conversation_leave_group_core(
    state: &AppState,
    conversation_id: &str,
) -> Result<bool, AppError> {
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;

    // Self-leave must not generate or upload any post-leave epoch key; remaining members rekey.
    state
        .supabase
        .rpc_remove_or_leave_group_member(
            &sess.supabase_access_token,
            sess.user_id,
            cid,
            sess.user_id,
            None,
            &[],
        )
        .await?;

    purge_local_conversation_state(state, sess.user_id, cid).await
}

#[tauri::command]
pub async fn conversation_list(
    state: State<'_, AppState>,
) -> Result<Vec<ConversationDto>, AppError> {
    conversation_list_core(&state).await
}

#[tauri::command]
pub async fn conversation_open_note_to_self<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
) -> Result<ConversationDto, AppError> {
    let dto = conversation_open_note_to_self_core(&state).await?;
    let _ = app.emit("realtime:conversation_updated", &dto);
    Ok(dto)
}

#[tauri::command]
pub async fn conversation_start_direct<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    contact_user_id: String,
) -> Result<ConversationDto, AppError> {
    let dto = conversation_start_direct_core(&state, &contact_user_id).await?;
    let _ = app.emit("realtime:conversation_updated", &dto);
    Ok(dto)
}

#[tauri::command]
pub async fn conversation_create_group<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    name: String,
    member_user_ids: Vec<String>,
    avatar_file_path: Option<String>,
    topic: Option<String>,
) -> Result<ConversationDto, AppError> {
    let dto = conversation_create_group_with_identity_core(
        &state,
        &name,
        member_user_ids,
        avatar_file_path,
        topic,
    )
    .await?;
    let _ = app.emit("realtime:conversation_updated", &dto);
    Ok(dto)
}

#[tauri::command]
pub async fn conversation_update_group_avatar<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    conversation_id: String,
    avatar_file_path: Option<String>,
) -> Result<ConversationDto, AppError> {
    let (dto, notice_dto) = conversation_update_group_avatar_with_notice_core(
        &state,
        &conversation_id,
        avatar_file_path,
    )
    .await?;
    if let Some(notice) = notice_dto {
        let _ = app.emit("realtime:conversation_updated", &dto);
        let _ = app.emit("realtime:message_upsert", &notice);
    }
    Ok(dto)
}

#[tauri::command]
pub async fn conversation_update_group_topic<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    conversation_id: String,
    topic: Option<String>,
) -> Result<ConversationDto, AppError> {
    let dto = conversation_update_group_topic_core(&state, &conversation_id, topic).await?;
    let _ = app.emit("realtime:conversation_updated", &dto);
    Ok(dto)
}

#[tauri::command]
pub async fn conversation_rename_group<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    conversation_id: String,
    name: String,
) -> Result<ConversationDto, AppError> {
    let (dto, notice_dto) =
        conversation_rename_group_with_notice_core(&state, &conversation_id, &name).await?;
    if let Some(notice) = notice_dto {
        let _ = app.emit("realtime:conversation_updated", &dto);
        let _ = app.emit("realtime:message_upsert", &notice);
    }
    Ok(dto)
}

#[tauri::command]
pub async fn conversation_add_group_member<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    conversation_id: String,
    contact_user_id: String,
) -> Result<ConversationDto, AppError> {
    let dto =
        conversation_add_group_member_core(&state, &conversation_id, &contact_user_id).await?;
    let _ = app.emit("realtime:conversation_updated", &dto);
    Ok(dto)
}

#[tauri::command]
pub async fn conversation_remove_group_member<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    conversation_id: String,
    target_user_id: String,
) -> Result<ConversationDto, AppError> {
    let dto =
        conversation_remove_group_member_core(&state, &conversation_id, &target_user_id).await?;
    let _ = app.emit("realtime:conversation_updated", &dto);
    Ok(dto)
}

#[tauri::command]
pub async fn conversation_leave_group<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    conversation_id: String,
) -> Result<(), AppError> {
    let outbox_changed = conversation_leave_group_core(&state, &conversation_id).await?;
    if outbox_changed {
        let _ = app.emit("outbox:updated", serde_json::json!({}));
    }
    let _ = app.emit(
        "realtime:conversation_removed",
        serde_json::json!({ "conversation_id": conversation_id }),
    );
    super::refresh_taskbar_badge(&app, &state).await;
    Ok(())
}

pub async fn conversation_mark_all_read_core(state: &AppState) -> Result<u32, AppError> {
    let sess = state.ensure_active_session().await?;
    let send_receipts = state
        .preferences
        .lock()
        .expect("preferences mutex")
        .send_read_receipts;

    if !send_receipts {
        let convs = state
            .supabase
            .list_conversations_for_user(&sess.supabase_access_token, sess.user_id)
            .await?;
        let mut updates = Vec::new();
        for conv in convs {
            if let Ok(rows) = state
                .supabase
                .list_messages(&sess.supabase_access_token, conv.id, 1, None, None)
                .await
            {
                if let Some(last) = rows.into_iter().next() {
                    updates.push((
                        conv.id,
                        crate::platform::dpapi::LocalReadWatermark {
                            created_at: last.created_at,
                            message_id: last.id,
                        },
                    ));
                }
            }
        }
        state
            .mutate_session_if_dirty(sess.user_id, move |cur| {
                let mut changed = false;
                for (cid, wm) in updates {
                    let should_update = cur
                        .local_read_watermarks
                        .get(&cid)
                        .map(|existing| {
                            (wm.created_at, wm.message_id)
                                > (existing.created_at, existing.message_id)
                        })
                        .unwrap_or(true);
                    if should_update {
                        cur.local_read_watermarks.insert(cid, wm);
                        changed = true;
                    }
                }
                changed
            })
            .await?;
        state.conversation_summary_cache.clear_all_unread_attention();
        return Ok(0);
    }

    let count = state
        .supabase
        .rpc_mark_all_conversations_read(&sess.supabase_access_token, sess.user_id)
        .await?;
    state.conversation_summary_cache.clear_all_unread_attention();
    Ok(count)
}

#[tauri::command]
pub async fn conversation_mark_all_read<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
) -> Result<u32, AppError> {
    let count = conversation_mark_all_read_core(&state).await?;
    crate::platform::taskbar::update_taskbar_unread_badge(&app, 0);
    Ok(count)
}

pub async fn conversation_set_disappearing_timer_core(
    state: &AppState,
    conversation_id: &str,
    ttl_seconds: Option<u32>,
) -> Result<(ConversationDto, super::MessageDto), AppError> {
    if !is_valid_disappearing_ttl(ttl_seconds) {
        return Err(AppError::new(
            "VALIDATION_ERROR",
            "Disappearing timer must be Off, 1h, 24h, or 7d.",
        ));
    }
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
    let conv = state
        .supabase
        .get_conversation_by_id(&sess.supabase_access_token, cid)
        .await?;
    let members = state
        .supabase
        .list_conversation_members(&sess.supabase_access_token, cid)
        .await?;
    if !members.iter().any(|m| m.user_id == sess.user_id) {
        return Err(AppError::new(
            "FORBIDDEN",
            "You are not a member of this conversation.",
        ));
    }
    if conv.is_group && conv.host_id != Some(sess.user_id) {
        return Err(AppError::new(
            "FORBIDDEN",
            "Only the group host can change disappearing messages.",
        ));
    }

    let (active_epoch, epoch_key) =
        super::messages::ensure_group_rekeyed_for_send(state, &sess, &conv).await?;
    let notice_msg_id = Uuid::new_v4();
    let notice_envelope = EncryptedMessageEnvelope {
        text: None,
        attachment: None,
        reply_to_message_id: None,
        reply_quote_text: None,
        reply_to_expires_at: None,
        is_forwarded: false,
        poll: None,
        link_preview: None,
        expires_at: None,
        system_notice: Some(SystemNoticeEnvelope::DisappearingTimerChanged { ttl_seconds }),
    };
    let enc = encrypt_and_sign_message(
        cid,
        notice_msg_id,
        active_epoch,
        &epoch_key,
        &sess.ed25519_private_key,
        &notice_envelope,
    )
    .map_err(|_| AppError::new("CRYPTO_ERROR", "System notice encryption failed"))?;

    let updated_conv = state
        .supabase
        .rpc_set_conversation_disappearing_timer(
            &sess.supabase_access_token,
            sess.user_id,
            cid,
            ttl_seconds.map(|v| v as i32),
            notice_msg_id,
            active_epoch,
            &enc.nonce,
            &enc.ciphertext,
            &enc.signature,
        )
        .await?;

    state
        .recent_sent_ids
        .lock()
        .expect("recent_sent_ids")
        .put(notice_msg_id, std::time::Instant::now());

    let notice_row = state
        .supabase
        .get_message(&sess.supabase_access_token, notice_msg_id)
        .await?;
    let notice_dto = super::messages::decrypt_message_row(state, notice_row).await?;
    let conv_dto = build_conversation_dto(state, updated_conv).await?;
    Ok((conv_dto, notice_dto))
}

#[tauri::command]
pub async fn conversation_set_disappearing_timer<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    conversation_id: String,
    ttl_seconds: Option<u32>,
) -> Result<ConversationDto, AppError> {
    let (conv_dto, notice_dto) =
        conversation_set_disappearing_timer_core(&state, &conversation_id, ttl_seconds).await?;
    let _ = app.emit("realtime:conversation_updated", &conv_dto);
    let _ = app.emit("realtime:message_upsert", &notice_dto);
    Ok(conv_dto)
}

fn read_and_validate_background_image(path: &str) -> Result<(&'static str, Vec<u8>), AppError> {
    let bytes = std::fs::read(path)
        .map_err(|_| AppError::new("IO_ERROR", "Could not read the selected image file."))?;
    if bytes.is_empty() || bytes.len() > MAX_CHAT_BACKGROUND_BYTES {
        return Err(AppError::new(
            "FILE_TOO_LARGE",
            "Background image must be between 1 byte and 10 MiB.",
        ));
    }
    let mime = detect_image_mime(&bytes).ok_or_else(|| {
        AppError::new(
            "UNSUPPORTED_MEDIA",
            "Background image must be a valid PNG, JPG, WEBP, or GIF image.",
        )
    })?;
    if super::messages::extract_image_dimensions(&bytes).is_none() {
        return Err(AppError::new(
            "UNSUPPORTED_MEDIA",
            "Background image header is invalid or exceeds 16384x16384 dimensions.",
        ));
    }
    Ok((mime, bytes))
}

pub async fn load_verified_background_bytes(
    state: &AppState,
    conversation_id: Uuid,
    bg_id: Uuid,
) -> Result<crate::state::media_cache::MediaCacheEntry, AppError> {
    let sess = state.ensure_active_session().await?;

    if let Some(entry) = state.media_cache.get(conversation_id, bg_id) {
        return Ok(entry);
    }

    let sf_key = format!("bg:{conversation_id}/{bg_id}");
    let (entry, _) = state
        .media_cache
        .inflight
        .run(&sf_key, || async {
            if let Some(entry) = state.media_cache.get(conversation_id, bg_id) {
                return Ok((entry, String::new()));
            }
            let members = state
                .supabase
                .list_conversation_members(&sess.supabase_access_token, conversation_id)
                .await?;
            if !members.iter().any(|m| m.user_id == sess.user_id) {
                return Err(AppError::new(
                    "FORBIDDEN",
                    "You are not a member of this conversation.",
                ));
            }
            let conv = state
                .supabase
                .get_conversation_by_id(&sess.supabase_access_token, conversation_id)
                .await?;
            if conv.bg_id != Some(bg_id) {
                return Err(AppError::new("NOT_FOUND", "Chat background not found."));
            }
            let (
                Some(bg_epoch),
                Some(bg_by),
                Some(bg_path),
                Some(bg_nonce),
                Some(bg_ct),
                Some(bg_sig),
            ) = (
                conv.bg_epoch,
                conv.bg_updated_by,
                conv.bg_object_path.as_deref(),
                conv.bg_nonce.as_deref(),
                conv.bg_ciphertext.as_deref(),
                conv.bg_signature.as_deref(),
            )
            else {
                return Err(AppError::new(
                    "VERIFICATION_FAILED",
                    "Chat background metadata is incomplete.",
                ));
            };
            if !validate_bg_object_path(conversation_id, bg_id, bg_path) {
                return Err(AppError::new(
                    "VERIFICATION_FAILED",
                    "Chat background object path failed validation.",
                ));
            }
            let epoch_key = ensure_epoch_key(state, conversation_id, bg_epoch).await?;
            let updater = get_profile_cached(state, &sess.supabase_access_token, bg_by).await?;
            let updater_pub = to_fixed_32(&updater.public_sign_key)?;
            let meta = verify_and_decrypt_chat_background_meta(
                conversation_id,
                bg_id,
                bg_by,
                bg_epoch,
                &epoch_key,
                &updater_pub,
                bg_nonce,
                bg_ct,
                bg_sig,
            )
            .map_err(|_| {
                AppError::new(
                    "VERIFICATION_FAILED",
                    "Chat background metadata failed verification.",
                )
            })?;

            let enc_blob = state
                .supabase
                .download_storage_object(&sess.supabase_access_token, "chat-media", bg_path)
                .await?;
            let meta_clone = meta.clone();
            let plain = tokio::task::spawn_blocking(move || {
                decrypt_chat_background_media(
                    conversation_id,
                    bg_id,
                    bg_epoch,
                    &epoch_key,
                    &meta_clone,
                    &enc_blob,
                )
            })
            .await
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Background decryption task failed"))?
            .map_err(|_| {
                AppError::new(
                    "VERIFICATION_FAILED",
                    "Chat background image failed integrity verification.",
                )
            })?;

            if super::messages::extract_image_dimensions(&plain).is_none() {
                return Err(AppError::new(
                    "VERIFICATION_FAILED",
                    "Decrypted chat background image has invalid dimensions.",
                ));
            }

            let plain_arc = Arc::new(plain);
            state.media_cache.insert(
                conversation_id,
                bg_id,
                meta.mime_type.clone(),
                plain_arc.clone(),
            );
            let cached = state.media_cache.get(conversation_id, bg_id).unwrap_or(
                crate::state::media_cache::MediaCacheEntry {
                    mime_type: meta.mime_type,
                    bytes: plain_arc,
                    expires_at: None,
                },
            );
            Ok((cached, String::new()))
        })
        .await?;
    Ok(entry)
}

pub async fn conversation_set_background_core(
    state: &AppState,
    conversation_id: &str,
    image_file_path: Option<String>,
) -> Result<(ConversationDto, Option<super::MessageDto>), AppError> {
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
    let conv = state
        .supabase
        .get_conversation_by_id(&sess.supabase_access_token, cid)
        .await?;
    let members = state
        .supabase
        .list_conversation_members(&sess.supabase_access_token, cid)
        .await?;
    if !members.iter().any(|m| m.user_id == sess.user_id) {
        return Err(AppError::new(
            "FORBIDDEN",
            "You are not a member of this conversation.",
        ));
    }

    let old_bg_id = conv.bg_id;
    let old_bg_object_path = conv.bg_object_path.clone();

    let Some(raw_path) = image_file_path else {
        if old_bg_id.is_none() {
            let conv_dto = build_conversation_dto(state, conv).await?;
            return Ok((conv_dto, None));
        }

        let (active_epoch, epoch_key) =
            super::messages::ensure_group_rekeyed_for_send(state, &sess, &conv).await?;
        let notice_msg_id = Uuid::new_v4();
        let notice_envelope = EncryptedMessageEnvelope {
            text: None,
            attachment: None,
            reply_to_message_id: None,
            reply_quote_text: None,
            reply_to_expires_at: None,
            is_forwarded: false,
            poll: None,
            link_preview: None,
            expires_at: None,
            system_notice: Some(SystemNoticeEnvelope::ChatBackgroundChanged { is_reset: true }),
        };
        let notice_enc = encrypt_and_sign_message(
            cid,
            notice_msg_id,
            active_epoch,
            &epoch_key,
            &sess.ed25519_private_key,
            &notice_envelope,
        )
        .map_err(|_| AppError::new("CRYPTO_ERROR", "System notice encryption failed"))?;

        let updated_conv = state
            .supabase
            .rpc_set_conversation_background(
                &sess.supabase_access_token,
                sess.user_id,
                cid,
                None,
                None,
                None,
                None,
                None,
                None,
                notice_msg_id,
                active_epoch,
                &notice_enc.nonce,
                &notice_enc.ciphertext,
                &notice_enc.signature,
            )
            .await?;

        if let Some(prev_id) = old_bg_id {
            state.media_cache.remove(cid, prev_id);
        }
        if let Some(prev_path) = old_bg_object_path.as_deref() {
            let _ = state
                .supabase
                .delete_storage_object(&sess.supabase_access_token, "chat-media", prev_path)
                .await;
        }
        state
            .recent_sent_ids
            .lock()
            .expect("recent_sent_ids")
            .put(notice_msg_id, std::time::Instant::now());

        let notice_row = state
            .supabase
            .get_message(&sess.supabase_access_token, notice_msg_id)
            .await?;
        let notice_dto = super::messages::decrypt_message_row(state, notice_row).await?;
        let conv_dto = build_conversation_dto(state, updated_conv).await?;
        return Ok((conv_dto, Some(notice_dto)));
    };

    let trimmed_path = raw_path.trim().to_string();
    if trimmed_path.is_empty() {
        return Err(AppError::new(
            "IO_ERROR",
            "Could not read the selected image file.",
        ));
    }

    let (mime, raw_bytes) =
        tokio::task::spawn_blocking(move || read_and_validate_background_image(&trimmed_path))
            .await
            .map_err(|_| AppError::new("INTERNAL_ERROR", "Failed to read background image"))??;

    let (active_epoch, epoch_key) =
        super::messages::ensure_group_rekeyed_for_send(state, &sess, &conv).await?;
    let bg_id = Uuid::new_v4();
    let bg_object_path = format!("{cid}/bg_{bg_id}.enc");

    let enc_bg = encrypt_and_sign_chat_background(
        cid,
        bg_id,
        sess.user_id,
        active_epoch,
        &epoch_key,
        &sess.ed25519_private_key,
        mime,
        &raw_bytes,
    )
    .map_err(|_| AppError::new("CRYPTO_ERROR", "Chat background encryption failed"))?;

    let notice_msg_id = Uuid::new_v4();
    let notice_envelope = EncryptedMessageEnvelope {
        text: None,
        attachment: None,
        reply_to_message_id: None,
        reply_quote_text: None,
        reply_to_expires_at: None,
        is_forwarded: false,
        poll: None,
        link_preview: None,
        expires_at: None,
        system_notice: Some(SystemNoticeEnvelope::ChatBackgroundChanged { is_reset: false }),
    };
    let notice_enc = encrypt_and_sign_message(
        cid,
        notice_msg_id,
        active_epoch,
        &epoch_key,
        &sess.ed25519_private_key,
        &notice_envelope,
    )
    .map_err(|_| AppError::new("CRYPTO_ERROR", "System notice encryption failed"))?;

    state
        .supabase
        .upload_storage_object(
            &sess.supabase_access_token,
            "chat-media",
            &bg_object_path,
            "application/octet-stream",
            enc_bg.media_ciphertext,
        )
        .await?;

    let rpc_res = state
        .supabase
        .rpc_set_conversation_background(
            &sess.supabase_access_token,
            sess.user_id,
            cid,
            Some(bg_id),
            Some(active_epoch),
            Some(&bg_object_path),
            Some(&enc_bg.meta_nonce),
            Some(&enc_bg.meta_ciphertext),
            Some(&enc_bg.meta_signature),
            notice_msg_id,
            active_epoch,
            &notice_enc.nonce,
            &notice_enc.ciphertext,
            &notice_enc.signature,
        )
        .await;

    let updated_conv = match rpc_res {
        Ok(c) => c,
        Err(err) => {
            let _ = state
                .supabase
                .delete_storage_object(&sess.supabase_access_token, "chat-media", &bg_object_path)
                .await;
            return Err(err.into());
        }
    };

    state
        .media_cache
        .insert(cid, bg_id, mime.to_string(), Zeroizing::new(raw_bytes));
    if let Some(prev_id) = old_bg_id {
        state.media_cache.remove(cid, prev_id);
    }
    if let Some(prev_path) = old_bg_object_path.as_deref() {
        let _ = state
            .supabase
            .delete_storage_object(&sess.supabase_access_token, "chat-media", prev_path)
            .await;
    }

    state
        .recent_sent_ids
        .lock()
        .expect("recent_sent_ids")
        .put(notice_msg_id, std::time::Instant::now());

    let notice_row = state
        .supabase
        .get_message(&sess.supabase_access_token, notice_msg_id)
        .await?;
    let notice_dto = super::messages::decrypt_message_row(state, notice_row).await?;
    let conv_dto = build_conversation_dto(state, updated_conv).await?;
    Ok((conv_dto, Some(notice_dto)))
}

#[tauri::command]
pub async fn conversation_set_background<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    conversation_id: String,
    image_file_path: Option<String>,
) -> Result<ConversationDto, AppError> {
    let (conv_dto, notice_dto) =
        conversation_set_background_core(&state, &conversation_id, image_file_path).await?;
    if let Some(notice) = notice_dto {
        let _ = app.emit("realtime:conversation_updated", &conv_dto);
        let _ = app.emit("realtime:message_upsert", &notice);
    }
    Ok(conv_dto)
}
