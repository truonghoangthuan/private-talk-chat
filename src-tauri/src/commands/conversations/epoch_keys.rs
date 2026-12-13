use super::*;

pub(crate) fn to_fixed_32(bytes: &[u8]) -> Result<[u8; 32], AppError> {
    bytes
        .try_into()
        .map_err(|_| AppError::new("CRYPTO_ERROR", "Invalid 32-byte key"))
}

pub(super) fn to_fixed_12(bytes: &[u8]) -> Result<[u8; 12], AppError> {
    bytes
        .try_into()
        .map_err(|_| AppError::new("CRYPTO_ERROR", "Invalid 12-byte nonce"))
}

pub(super) fn to_fixed_48(bytes: &[u8]) -> Result<[u8; 48], AppError> {
    bytes
        .try_into()
        .map_err(|_| AppError::new("CRYPTO_ERROR", "Invalid 48-byte wrapped key"))
}


pub(super) fn to_fixed_64(bytes: &[u8]) -> Result<[u8; 64], AppError> {
    bytes
        .try_into()
        .map_err(|_| AppError::new("CRYPTO_ERROR", "Invalid 64-byte signature"))
}

pub(crate) fn try_unwrap_epoch_key_row(
    row: &ConversationMemberKeyRow,
    recipient_id: Uuid,
    x25519_private_key: &[u8; 32],
    dist_sign_pub_bytes: &[u8],
) -> Option<[u8; 32]> {
    let dist_sign_pub = to_fixed_32(dist_sign_pub_bytes).ok()?;
    let bundle = WrappedEpochKeyBundle {
        ephemeral_pub_key: to_fixed_32(&row.ephemeral_pub_key).ok()?,
        nonce: to_fixed_12(&row.nonce).ok()?,
        wrapped_key: to_fixed_48(&row.wrapped_key).ok()?,
        signature: to_fixed_64(&row.signature).ok()?,
    };
    unwrap_epoch_key_for_recipient(
        row.conversation_id,
        row.epoch,
        recipient_id,
        x25519_private_key,
        row.distributor_id,
        &dist_sign_pub,
        &bundle,
    )
    .ok()
    .map(|u| *u)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn wrap_epoch_bundle_for_member(
    conversation_id: Uuid,
    epoch: i32,
    epoch_key: &[u8; 32],
    recipient_id: Uuid,
    recipient_enc_pub_bytes: &[u8],
    distributor_id: Uuid,
    distributor_sign_priv: &[u8; 32],
    err_msg: &'static str,
) -> Result<WrappedEpochKeyBundle, AppError> {
    let rec_pub = to_fixed_32(recipient_enc_pub_bytes)?;
    wrap_epoch_key_for_recipient(
        conversation_id,
        epoch,
        epoch_key,
        recipient_id,
        &rec_pub,
        distributor_id,
        distributor_sign_priv,
    )
    .map_err(|_| AppError::new("CRYPTO_ERROR", err_msg))
}

pub(crate) fn bundle_to_member_key_row(
    conversation_id: Uuid,
    epoch: i32,
    recipient_id: Uuid,
    distributor_id: Uuid,
    bundle: &WrappedEpochKeyBundle,
    created_at: chrono::DateTime<Utc>,
) -> ConversationMemberKeyRow {
    ConversationMemberKeyRow {
        conversation_id,
        epoch,
        recipient_id,
        distributor_id,
        ephemeral_pub_key: bundle.ephemeral_pub_key.to_vec(),
        nonce: bundle.nonce.to_vec(),
        wrapped_key: bundle.wrapped_key.to_vec(),
        signature: bundle.signature.to_vec(),
        created_at,
    }
}

pub(crate) fn bundle_to_rpc_item(
    recipient_id: Uuid,
    bundle: &WrappedEpochKeyBundle,
) -> WrappedKeyRpcItem {
    WrappedKeyRpcItem {
        recipient_id,
        ephemeral_pub_key_b64: B64.encode(bundle.ephemeral_pub_key),
        nonce_b64: B64.encode(bundle.nonce),
        wrapped_key_b64: B64.encode(bundle.wrapped_key),
        signature_b64: B64.encode(bundle.signature),
    }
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
            if let Some(unwrapped) = try_unwrap_epoch_key_row(
                &row,
                sess.user_id,
                &sess.x25519_private_key,
                &distributor.public_sign_key,
            ) {
                pairs.push((row.epoch, unwrapped));
                if row.epoch == epoch {
                    target_key = Some(unwrapped);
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

