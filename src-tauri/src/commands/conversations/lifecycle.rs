use super::*;

fn direct_pair_key(a: Uuid, b: Uuid) -> String {
    if a < b {
        format!("{a}:{b}")
    } else {
        format!("{b}:{a}")
    }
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
    let bundle = wrap_epoch_bundle_for_member(
        conv_id,
        1,
        &epoch_key,
        sess.user_id,
        &self_profile.public_enc_key,
        sess.user_id,
        &sess.ed25519_private_key,
        "Epoch key wrapping failed",
    )?;
    let wrapped_rows = vec![bundle_to_member_key_row(
        conv_id,
        1,
        sess.user_id,
        sess.user_id,
        &bundle,
        now,
    )];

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
        let bundle = wrap_epoch_bundle_for_member(
            conv_id,
            1,
            &epoch_key,
            recipient.id,
            &recipient.public_enc_key,
            sess.user_id,
            &sess.ed25519_private_key,
            "Epoch key wrapping failed",
        )?;
        wrapped_rows.push(bundle_to_member_key_row(
            conv_id,
            1,
            recipient.id,
            sess.user_id,
            &bundle,
            now,
        ));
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
        let bundle = wrap_epoch_bundle_for_member(
            conv_id,
            1,
            &epoch_key,
            uid,
            &prof.public_enc_key,
            sess.user_id,
            &sess.ed25519_private_key,
            "Epoch key wrapping failed",
        )?;
        wrapped_rows.push(bundle_to_member_key_row(
            conv_id,
            1,
            uid,
            sess.user_id,
            &bundle,
            now,
        ));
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

pub(super) fn encrypt_system_notice(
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

pub(super) async fn finalize_system_notice_dto(
    state: &AppState,
    access_token: &str,
    notice_msg_id: Uuid,
) -> Result<crate::commands::MessageDto, AppError> {
    state
        .recent_sent_ids
        .lock()
        .expect("recent_sent_ids")
        .put(notice_msg_id, std::time::Instant::now());
    let notice_row = state
        .supabase
        .get_message(access_token, notice_msg_id)
        .await?;
    crate::commands::messages::decrypt_message_row(state, notice_row).await
}

pub async fn conversation_update_group_avatar_with_notice_core(
    state: &AppState,
    conversation_id: &str,
    avatar_file_path: Option<String>,
) -> Result<(ConversationDto, Option<crate::commands::MessageDto>), AppError> {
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
        crate::commands::messages::ensure_group_rekeyed_for_send(state, &sess, &conv).await?;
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
) -> Result<(ConversationDto, Option<crate::commands::MessageDto>), AppError> {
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
        crate::commands::messages::ensure_group_rekeyed_for_send(state, &sess, &conv).await?;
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

    let now = Utc::now();

    // Grant all historical epoch keys 1..=current_epoch so the new member decrypts full history (FR-008).
    let mut historical_keys = Vec::with_capacity(conv.current_epoch as usize);
    for epoch in 1..=conv.current_epoch {
        let ep_key = ensure_epoch_key(state, cid, epoch).await?;
        let bundle = wrap_epoch_bundle_for_member(
            cid,
            epoch,
            &ep_key,
            target_id,
            &target_profile.public_enc_key,
            sess.user_id,
            &sess.ed25519_private_key,
            "Historical key wrapping failed",
        )?;
        historical_keys.push(bundle_to_member_key_row(
            cid,
            epoch,
            target_id,
            sess.user_id,
            &bundle,
            now,
        ));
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
        let bundle = wrap_epoch_bundle_for_member(
            cid,
            new_epoch,
            &new_epoch_key,
            rem.user_id,
            &prof.public_enc_key,
            sess.user_id,
            &sess.ed25519_private_key,
            "Epoch rotation key wrapping failed",
        )?;
        wrapped_items.push(bundle_to_rpc_item(rem.user_id, &bundle));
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
        crate::commands::outbox::emit_current_outbox_updated(&app, &state);
    }
    let _ = app.emit(
        "realtime:conversation_removed",
        serde_json::json!({ "conversation_id": conversation_id }),
    );
    crate::commands::refresh_taskbar_badge(&app, &state).await;
    Ok(())
}

