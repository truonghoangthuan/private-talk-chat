use super::*;

/// Atomically rotates the group epoch key if a prior voluntary leave flagged `needs_rekey`.
/// If a concurrent sender wins the rotation race first, unwraps and adopts the winner's key.
pub(crate) async fn ensure_group_rekeyed_for_send(
    state: &AppState,
    sess: &DpapiProtectedSession,
    conv: &ConversationRow,
) -> Result<(i32, [u8; 32]), AppError> {
    if !conv.is_group || !conv.needs_rekey {
        let key = ensure_epoch_key(state, conv.id, conv.current_epoch).await?;
        return Ok((conv.current_epoch, key));
    }

    let members = state
        .supabase
        .list_conversation_members(&sess.supabase_access_token, conv.id)
        .await?;
    let expected_epoch = conv.current_epoch;
    let next_epoch = expected_epoch + 1;
    let new_epoch_key = generate_epoch_key();

    let member_ids: Vec<Uuid> = members.iter().map(|m| m.user_id).collect();
    let profiles_map =
        super::get_profiles_cached(state, &sess.supabase_access_token, &member_ids).await?;
    let mut self_bundle: Option<crate::crypto::keys::WrappedEpochKeyBundle> = None;
    let mut wrapped_items = Vec::with_capacity(members.len());
    for m in &members {
        let prof = match profiles_map.get(&m.user_id) {
            Some(p) => p.clone(),
            None => get_profile_cached(state, &sess.supabase_access_token, m.user_id).await?,
        };
        let bundle = crate::commands::conversations::wrap_epoch_bundle_for_member(
            conv.id,
            next_epoch,
            &new_epoch_key,
            m.user_id,
            &prof.public_enc_key,
            sess.user_id,
            &sess.ed25519_private_key,
            "Post-leave epoch key wrapping failed",
        )?;

        if m.user_id == sess.user_id {
            self_bundle = Some(bundle.clone());
        }
        wrapped_items.push(crate::commands::conversations::bundle_to_rpc_item(
            m.user_id,
            &bundle,
        ));
    }

    let saved = state
        .supabase
        .rpc_rotate_group_epoch_key(
            &sess.supabase_access_token,
            sess.user_id,
            conv.id,
            expected_epoch,
            &wrapped_items,
        )
        .await?;

    // Check if our own wrapped key is the stored one (we won the rotation) or another sender beat us.
    let key_rows = state
        .supabase
        .list_member_keys_for_recipient(&sess.supabase_access_token, conv.id, sess.user_id)
        .await?;
    let we_won = saved.current_epoch == next_epoch
        && self_bundle.as_ref().is_some_and(|sb| {
            key_rows.iter().any(|k| {
                k.epoch == next_epoch
                    && k.distributor_id == sess.user_id
                    && k.ephemeral_pub_key.as_slice() == sb.ephemeral_pub_key
                    && k.nonce.as_slice() == sb.nonce
                    && k.wrapped_key.as_slice() == sb.wrapped_key
                    && k.signature.as_slice() == sb.signature
            })
        });

    if we_won {
        let conv_id = conv.id;
        let ep_val = *new_epoch_key;
        state
            .mutate_session_for_user(sess.user_id, move |cur| {
                cur.cached_epoch_keys
                    .insert(epoch_cache_key(conv_id, next_epoch), ep_val);
            })
            .await?;
        Ok((next_epoch, *new_epoch_key))
    } else {
        let winner_key = ensure_epoch_key(state, conv.id, saved.current_epoch).await?;
        Ok((saved.current_epoch, winner_key))
    }
}

