use std::collections::{HashMap, HashSet};

use tauri::{AppHandle, Emitter, Runtime, State};
use uuid::Uuid;

use crate::crypto::aead::DecryptionStatus;
use crate::supabase::{
    MessageRow, PinnedMessageRow,
};

use crate::commands::{
    get_profile_cached, get_profiles_cached,
    AppError, AppState,
    MessageDto, PinnedMessageDto,
};

use super::{
    build_seen_map_for_messages, decrypt_message_row, fetch_and_decrypt_single_message,
    hydrate_messages_batched, preload_conversation_epochs,
};

pub(super) async fn resolve_pinned_map(
    state: &AppState,
    conversation_id: Uuid,
) -> (Vec<PinnedMessageRow>, HashMap<Uuid, (PinnedMessageRow, String)>) {
    let Ok(sess) = state.active_session() else {
        return (Vec::new(), HashMap::new());
    };
    let Ok(pins) = state
        .supabase
        .list_pinned_messages(&sess.supabase_access_token, sess.user_id, conversation_id)
        .await
    else {
        return (Vec::new(), HashMap::new());
    };
    let pinner_ids: Vec<Uuid> = pins.iter().map(|p| p.pinned_by).collect();
    let profiles = get_profiles_cached(state, &sess.supabase_access_token, &pinner_ids)
        .await
        .unwrap_or_default();
    let mut map = HashMap::with_capacity(pins.len());
    for pin in &pins {
        let display_name = profiles
            .get(&pin.pinned_by)
            .map(|p| p.display_name.clone())
            .unwrap_or_else(|| "Member".to_string());
        map.insert(pin.message_id, (pin.clone(), display_name));
    }
    (pins, map)
}

pub async fn message_pin_core(
    state: &AppState,
    conversation_id: &str,
    message_id: &str,
) -> Result<PinnedMessageDto, AppError> {
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
    let mid = Uuid::parse_str(message_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid message ID"))?;

    let members = state
        .supabase
        .list_conversation_members(&sess.supabase_access_token, cid)
        .await?;
    if !members.iter().any(|m| m.user_id == sess.user_id) {
        return Err(AppError::new("FORBIDDEN", "Not a conversation member."));
    }

    let row = state
        .supabase
        .get_message(&sess.supabase_access_token, mid)
        .await?;
    if row.conversation_id != cid {
        return Err(AppError::new(
            "FORBIDDEN",
            "Message does not belong to this conversation.",
        ));
    }
    if row.is_removed {
        return Err(AppError::new(
            "MESSAGE_REMOVED",
            "Removed messages cannot be pinned.",
        ));
    }
    if super::is_message_expired(row.expires_at, chrono::Utc::now()) {
        return Err(AppError::new(
            "MESSAGE_EXPIRED",
            "Expired messages cannot be pinned.",
        ));
    }

    let pre_dto = decrypt_message_row(state, row.clone()).await?;
    if pre_dto.status != DecryptionStatus::Verified {
        return Err(AppError::new(
            "VERIFICATION_FAILED",
            "Unverified messages cannot be pinned.",
        ));
    }
    if pre_dto.system_notice.is_some() {
        return Err(AppError::new(
            "INVALID_STATE",
            "System notices cannot be pinned.",
        ));
    }

    let pin_row = state
        .supabase
        .pin_message(&sess.supabase_access_token, sess.user_id, cid, mid)
        .await?;
    let pinner_name = get_profile_cached(state, &sess.supabase_access_token, pin_row.pinned_by)
        .await
        .map(|p| p.display_name)
        .unwrap_or_else(|_| "Member".to_string());

    let mut message_dto = pre_dto;
    message_dto.is_pinned = true;
    message_dto.pinned_at = Some(pin_row.pinned_at);
    message_dto.pinned_by_display_name = Some(pinner_name.clone());

    Ok(PinnedMessageDto {
        conversation_id: cid.to_string(),
        message_id: mid.to_string(),
        pinned_by_id: pin_row.pinned_by.to_string(),
        pinned_by_display_name: pinner_name,
        pinned_at: pin_row.pinned_at,
        message: message_dto,
    })
}

pub async fn message_unpin_core(
    state: &AppState,
    conversation_id: &str,
    message_id: &str,
) -> Result<(), AppError> {
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;
    let mid = Uuid::parse_str(message_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid message ID"))?;

    let members = state
        .supabase
        .list_conversation_members(&sess.supabase_access_token, cid)
        .await?;
    if !members.iter().any(|m| m.user_id == sess.user_id) {
        return Err(AppError::new("FORBIDDEN", "Not a conversation member."));
    }

    state
        .supabase
        .unpin_message(&sess.supabase_access_token, sess.user_id, cid, mid)
        .await?;
    Ok(())
}

pub async fn message_list_pinned_core(
    state: &AppState,
    conversation_id: &str,
) -> Result<Vec<PinnedMessageDto>, AppError> {
    let sess = state.ensure_active_session().await?;
    let cid = Uuid::parse_str(conversation_id)
        .map_err(|_| AppError::new("INVALID_ID", "Invalid conversation ID"))?;

    let (members, pins) = tokio::try_join!(
        state
            .supabase
            .list_conversation_members(&sess.supabase_access_token, cid),
        state
            .supabase
            .list_pinned_messages(&sess.supabase_access_token, sess.user_id, cid)
    )?;
    if !members.iter().any(|m| m.user_id == sess.user_id) {
        return Err(AppError::new("FORBIDDEN", "Not a conversation member."));
    }
    if pins.is_empty() {
        return Ok(Vec::new());
    }

    let pin_msg_ids: Vec<Uuid> = pins
        .iter()
        .map(|p| p.message_id)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let rows_all = state
        .supabase
        .get_messages_by_ids(&sess.supabase_access_token, &pin_msg_ids)
        .await?;
    let now = chrono::Utc::now();
    let rows: Vec<MessageRow> = rows_all
        .into_iter()
        .filter(|r| {
            r.conversation_id == cid
                && !r.is_removed
                && !super::is_message_expired(r.expires_at, now)
        })
        .collect();

    let mut user_ids: HashSet<Uuid> = rows.iter().map(|r| r.sender_id).collect();
    for p in &pins {
        user_ids.insert(p.pinned_by);
    }
    let user_vec: Vec<Uuid> = user_ids.into_iter().collect();
    let valid_ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();
    let needed_epochs: Vec<i32> = rows
        .iter()
        .map(|r| r.epoch)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();

    let (profiles, seen_map, epoch_keys) = tokio::try_join!(
        get_profiles_cached(state, &sess.supabase_access_token, &user_vec),
        build_seen_map_for_messages(state, &sess.supabase_access_token, cid, &valid_ids),
        preload_conversation_epochs(state, &sess, cid, &needed_epochs),
    )?;

    let mut pinned_map = HashMap::with_capacity(pins.len());
    for pin in &pins {
        let name = profiles
            .get(&pin.pinned_by)
            .map(|p| p.display_name.clone())
            .unwrap_or_else(|| "Member".to_string());
        pinned_map.insert(pin.message_id, (pin.clone(), name));
    }

    let hydrated = hydrate_messages_batched(
        state,
        &sess,
        cid,
        rows,
        &pinned_map,
        profiles,
        seen_map,
        epoch_keys,
    )
    .await?;
    let dto_by_id: HashMap<String, MessageDto> =
        hydrated.into_iter().map(|d| (d.id.clone(), d)).collect();

    let mut out = Vec::new();
    for pin in pins {
        let mid_str = pin.message_id.to_string();
        let Some(dto) = dto_by_id.get(&mid_str) else {
            continue;
        };
        if dto.status != DecryptionStatus::Verified {
            continue;
        }
        let pinner_name = pinned_map
            .get(&pin.message_id)
            .map(|(_, name)| name.clone())
            .unwrap_or_else(|| "Member".to_string());
        out.push(PinnedMessageDto {
            conversation_id: cid.to_string(),
            message_id: mid_str,
            pinned_by_id: pin.pinned_by.to_string(),
            pinned_by_display_name: pinner_name,
            pinned_at: pin.pinned_at,
            message: dto.clone(),
        });
    }
    Ok(out)
}

#[tauri::command]
pub async fn message_pin<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    conversation_id: String,
    message_id: String,
) -> Result<PinnedMessageDto, AppError> {
    let pinned = message_pin_core(&state, &conversation_id, &message_id).await?;
    let _ = app.emit(
        "realtime:pins_changed",
        serde_json::json!({ "conversation_id": pinned.conversation_id }),
    );
    let _ = app.emit("realtime:message_upsert", &pinned.message);
    Ok(pinned)
}

#[tauri::command]
pub async fn message_unpin<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    conversation_id: String,
    message_id: String,
) -> Result<(), AppError> {
    message_unpin_core(&state, &conversation_id, &message_id).await?;
    let _ = app.emit(
        "realtime:pins_changed",
        serde_json::json!({ "conversation_id": conversation_id }),
    );
    if let (Ok(cid), Ok(mid)) = (
        Uuid::parse_str(&conversation_id),
        Uuid::parse_str(&message_id),
    ) {
        if let Ok(dto) = fetch_and_decrypt_single_message(&state, cid, mid, false).await {
            let _ = app.emit("realtime:message_upsert", &dto);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn message_list_pinned(
    state: State<'_, AppState>,
    conversation_id: String,
) -> Result<Vec<PinnedMessageDto>, AppError> {
    message_list_pinned_core(&state, &conversation_id).await
}

