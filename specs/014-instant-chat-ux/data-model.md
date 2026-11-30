# Data Model: Instant Chat UX & Rich Conversation Context

**Feature Branch**: `014-instant-chat-ux`  
**Date**: 2026-11-30  
**Spec**: [spec.md](spec.md)

This document defines all cryptographic envelopes, local Windows DPAPI/preferences schemas, IPC DTO updates, PostgreSQL columns/RPCs, and client state transitions for feature `014-instant-chat-ux`.

---

## 1. Cryptographic Envelopes (`src-tauri/src/crypto/aead.rs`)

### 1.1 `LinkPreviewMetadata` (Inside `EncryptedMessageEnvelope`)

Sealed inside the existing `ChaCha20-Poly1305` + `Ed25519` message payload. Never transmitted or stored in plaintext outside the device.

| Field | Type | Constraints |
| --- | --- | --- |
| `url` | `String` | Required; `http://` or `https://` scheme; `<= 2048` chars; no whitespace or control characters; must match a URL present in `EncryptedMessageEnvelope.text` |
| `title` | `String` | Required; trimmed `1..=200` Unicode scalar chars; no control characters |
| `description` | `Option<String>` | Optional (`skip_serializing_if = "Option::is_none"`); if `Some`, trimmed `1..=300` chars; no control characters |
| `site_name` | `Option<String>` | Optional (`skip_serializing_if = "Option::is_none"`); if `Some`, trimmed `1..=100` chars; no control characters |

- **No remote image/favicon fields** (FR-012).
- **Extension to `EncryptedMessageEnvelope`**:
  - `#[serde(default, skip_serializing_if = "Option::is_none")] pub link_preview: Option<LinkPreviewMetadata>`
- **Fail-Closed Validation**: `verify_and_decrypt_message` runs `validate_link_preview(lp)` whenever `envelope.link_preview.is_some()` and returns `Err(DecryptionStatus::VerificationFailed)` if invalid.

### 1.2 `EncryptedGroupTopicEnvelope` & `EncryptedGroupTopicPayload`

Domain-separated AEAD + Ed25519 encryption bound to `(conversation_id, updated_by, epoch)`.

- **Constants**:
  - `GROUP_TOPIC_AEAD_INFO = b"privatetalk-group-topic-aead-v1"`
  - `GROUP_TOPIC_SIG_PREFIX = b"privatetalk-group-topic-sig-v1"`
- **Subkey**: `HKDF-SHA256(salt = conversation_id (16B) || updated_by (16B), ikm = epoch_key (32B), info = GROUP_TOPIC_AEAD_INFO) -> Zeroizing<[u8; 32]>`
- **AAD**: `conversation_id (16B) || updated_by (16B) || epoch.to_be_bytes() (4B)` (36 bytes)
- **Signature Input**: `GROUP_TOPIC_SIG_PREFIX || conversation_id || updated_by || epoch.to_be_bytes() || nonce (12B) || SHA256(ciphertext) (32B)`

| Struct / Field | Type | Constraints |
| --- | --- | --- |
| `EncryptedGroupTopicEnvelope.topic` | `String` | Trimmed `1..=160` Unicode scalar chars; no control characters |
| `EncryptedGroupTopicPayload.nonce` | `[u8; 12]` | Random 96-bit `OsRng` nonce |
| `EncryptedGroupTopicPayload.ciphertext` | `Vec<u8>` | ChaCha20-Poly1305 ciphertext + 16B Poly1305 tag (`1..=2048` bytes) |
| `EncryptedGroupTopicPayload.signature` | `[u8; 64]` | Ed25519 signature by `updated_by` |

- **Fail-Closed Verification**: `verify_and_decrypt_group_topic` checks `nonce.len() == 12`, `signature.len() == 64`, verifies Ed25519 signature BEFORE AEAD decrypt, decrypts with AAD, and validates `validate_group_topic(&env.topic)`. Any failure yields `Err(DecryptionStatus::VerificationFailed)` and surfaces `topic: None` on `ConversationDto`.

---

## 2. Local Windows Persistence

### 2.1 `DpapiProtectedSession` (`src-tauri/src/platform/dpapi.rs`)

Stored encrypted at `%LOCALAPPDATA%\PrivateTalk\<profile>\session.dpapi` and zeroized in `Drop`.

| Added Field | Type | Default / Drop Behavior |
| --- | --- | --- |
| `my_status_expires_at` | `Option<DateTime<Utc>>` | `#[serde(default)]` (`None`); cleared to `None` in `Drop` |
| `OutboxEntry.link_preview` | `Option<LinkPreviewMetadata>` | `#[serde(default)]` (`None`); `url`, `title`, `description`, `site_name` zeroized in `Drop` |

### 2.2 `DesktopPreferences` (`src-tauri/src/platform/preferences.rs`)

Stored in `%LOCALAPPDATA%\PrivateTalk\<profile>\preferences.json` (non-secret booleans only).

| Added Field | Type | Default | Description |
| --- | --- | --- | --- |
| `generate_link_previews` | `bool` | `true` (`#[serde(default = "default_true")]`) | Enables sender-side URL preview fetching in the composer and on link edits |
| `share_last_active` | `bool` | `true` (`#[serde(default = "default_true")]`) | Controls recording and sharing of `last_active_at` with mutual contacts and shared-group peers |

---

## 3. Remote Database Schema Additions (Migration `0011_group_identity_and_last_active.sql`)

### 3.1 `public.conversations` Extensions

| Column | SQL Type | Constraints |
| --- | --- | --- |
| `avatar_path` | `text NULL` | Valid only when `is_group = true`; matches `^groups/<id>/[a-zA-Z0-9._-]+\.(png\|jpg\|jpeg\|webp)$` |
| `topic_epoch` | `integer NULL` | `CHECK (topic_epoch IS NULL OR topic_epoch >= 1)` |
| `topic_updated_by` | `uuid NULL` | `REFERENCES public.profiles(id)` |
| `topic_nonce` | `bytea NULL` | `CHECK (topic_nonce IS NULL OR octet_length(topic_nonce) = 12)` |
| `topic_ciphertext` | `bytea NULL` | `CHECK (topic_ciphertext IS NULL OR octet_length(topic_ciphertext) BETWEEN 1 AND 2048)` |
| `topic_signature` | `bytea NULL` | `CHECK (topic_signature IS NULL OR octet_length(topic_signature) = 64)` |
| `topic_updated_at` | `timestamptz NULL` | Timestamp of last topic update |

Table-level constraints:
- `conversations_group_avatar_only`: `avatar_path IS NULL OR is_group = true`
- `conversations_group_topic_tuple`: Either all 5 topic crypto columns (`topic_epoch`, `topic_updated_by`, `topic_nonce`, `topic_ciphertext`, `topic_signature`) are `NULL`, OR all 5 are `NOT NULL` and `is_group = true`.

### 3.2 `public.profiles` Extensions

| Column | SQL Type | Constraints |
| --- | --- | --- |
| `share_last_active` | `boolean NOT NULL DEFAULT true` | Server-enforced privacy flag |
| `last_active_at` | `timestamptz NULL` | Automatically nulled when `share_last_active = false`; updated only via `touch_last_active()` / `set_last_active_sharing(true)` |

---

## 4. IPC & Presentation DTO Extensions (`src-tauri/src/commands/dto.rs` & `src/lib/types.ts`)

| DTO | Added / Updated Fields | Notes |
| --- | --- | --- |
| `LinkPreviewDto` (new) | `url: string`, `title: string`, `description: string \| null`, `site_name: string \| null` | Text-only verified link preview metadata |
| `MessageDto` | `link_preview: LinkPreviewDto \| null` | Strictly `null` on `verification_failed` or `removed` |
| `OutboxBatchItemInput` | `link_preview?: LinkPreviewDto \| null` | Optional sender-approved preview for queued items |
| `ConversationDto` | `avatar_url: string \| null`, `topic: string \| null` | `avatar_url` uses `privatetalk-media://` (`/avatar/groups/<cid>/<file>`); `topic` is `null` if unset or verification fails |
| `ContactDto` | `last_active_at: string \| null` | `null` when peer disables `share_last_active` or has never been recorded |
| `ConversationMemberDto` | `last_active_at: string \| null` | Same privacy gate as `ContactDto` |
| `PresenceInfoDto` | `status_expires_at?: string \| null`, `last_active_at?: string \| null` | Expiry returned for local user; `last_active_at` populated for offline peers who share activity |
| `SessionRestoreDto` | `my_status_expires_at: string \| null` | Restored after expiry sweep on app launch / unlock |
| `DesktopPreferencesDto` | `generate_link_previews: boolean`, `share_last_active: boolean` | Both default `true` |

---

## 5. Client-Side State Machines & Transitions

### 5.1 Outgoing Message Delivery State

```text
Compose -> (offline) -> Queued -> Sending -> Sent -> Seen (when seen_by.length > 0)
        -> (online)  -> Sending -> Sent -> Seen (when seen_by.length > 0)
        -> (error)   -> Failed  --[Retry]--> Sending -> Sent -> Seen
```

- `Sent` persists indefinitely if recipients are offline or have `send_read_receipts = false`.
- `Seen` supersedes `Sent` as soon as at least one recipient receipt exists.

### 5.2 Top Pinned-Message Banner State

- Derived list: `validPins = pinnedMessages.filter(p => p.message.status === "verified" && !p.message.is_removed)`.
- State: `activeIndex: number` (reset to `0` on `conversationId` change).
- Transition on click: `scrollToMessage(validPins[activeIndex].message_id)` -> `activeIndex = (activeIndex + 1) % validPins.length`.
- Transition on live removal / unpin / verification failure: if `validPins.length === 0`, banner unmounts; otherwise `activeIndex = activeIndex % validPins.length` so the next valid pin is immediately active.

### 5.3 Composer Link Preview State

```text
Idle --(text contains first http(s) URL & pref on & url != dismissedUrl)--> Loading
Loading --(fetch resolves non-null & url still matches)--> Ready(preview)
Loading --(fetch resolves null / error / timeout <= 3s)--> Idle
Ready(preview) --(click Dismiss X)--> Dismissed(url)
Ready(preview) --(URL removed or changed)--> Idle / Loading(newUrl)
Ready(preview) --(Send)--> attaches preview to message_send / outboxEnqueue, resets to Idle
```

### 5.4 Status Expiry Lifecycle

```text
Active(availability, note, expires_at = T)
  |-- [2s background tick / auth_restore_session / auth_unlock_session: now >= T]
  v
Cleared(availability = Available, note = None, expires_at = None)
  -> Saved to DPAPI session
  -> Tracked to Realtime presence:global
  -> Emitted via realtime:presence_changed to UI
```

### 5.5 Group Topic Key Rotation Lifecycle

- **Member Added**: Existing `add_group_member_with_keys` shares epochs `1..=current_epoch`, allowing the new member to verify and decrypt the current `topic_epoch` topic immediately.
- **Host Removes Member**: `current_epoch` increments to `E+1` and wraps keys exclusively to remaining members. Remaining members still decrypt an existing epoch-`E` topic; any subsequent topic update encrypts under `E+1` (unreadable by removed member).
- **Member Leaves Voluntarily**: `needs_rekey = true`. Next topic update triggers `ensure_group_rekeyed_for_send` first, rotating to `E+1` before encrypting and persisting the topic under `E+1`.
