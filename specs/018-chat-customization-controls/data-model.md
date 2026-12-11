# Data Model: Chat Customization & Workspace Controls

**Feature**: `018-chat-customization-controls`  
**Date**: 2026-12-11  
**Spec**: [spec.md](./spec.md)

## 1. Cryptographic Envelopes (Rust Core — `src-tauri/src/crypto/aead.rs`)

### 1.1 `EncryptedChatBackgroundEnvelope` (New)

Stored encrypted inside `public.conversations.bg_ciphertext` using an HKDF subkey derived from the conversation epoch key, and authenticated with an Ed25519 signature by `bg_updated_by`.

| Field | Type | Validation Rules |
|---|---|---|
| `mime_type` | `String` | Allowlist: `"image/png"`, `"image/jpeg"`, `"image/webp"`, `"image/gif"` |
| `size_bytes` | `u64` | `1..=10_485_760` (10 MiB max) |
| `media_nonce` | `String` | Base64-encoded 12-byte ChaCha20-Poly1305 nonce for the encrypted image blob |
| `media_sha256` | `String` | Base64-encoded 32-byte SHA-256 digest of the encrypted image blob in `chat-media` |

**Domain Separation & Verification Order (Fail-Closed)**:
- Metadata HKDF-SHA256: `salt = conversation_id (16B) || bg_id (16B)`, `ikm = epoch_key (32B)`, `info = b"privatetalk-bg-meta-aead-v1"`.
- Metadata AAD: `conversation_id (16B) || bg_id (16B) || updated_by (16B) || epoch (4B BE)` (52 bytes).
- Metadata Ed25519 signature input: `b"privatetalk-bg-sig-v1" || conversation_id || bg_id || updated_by || epoch (4B BE) || nonce (12B) || SHA-256(ciphertext)`.
- Image blob HKDF-SHA256: `salt = conversation_id (16B) || bg_id (16B)`, `ikm = epoch_key (32B)`, `info = b"privatetalk-bg-media-aead-v1"`.
- Image blob AAD: `conversation_id (16B) || bg_id (16B) || epoch (4B BE)` (36 bytes).
- Verification order:
  1. Validate `bg_object_path == format!("{conversation_id}/bg_{bg_id}.enc")` (reject path traversal or cross-conversation paths).
  2. Verify Ed25519 signature of `bg_updated_by` BEFORE AEAD decrypting metadata.
  3. AEAD decrypt metadata JSON and validate `mime_type`, `size_bytes`, `media_nonce` (12B), `media_sha256` (32B).
  4. Download ciphertext blob from `chat-media` bucket and verify `SHA-256(blob) == media_sha256` BEFORE AEAD decrypting blob.
  5. AEAD decrypt blob into `Zeroizing<Vec<u8>>`, confirm `plain.len() as u64 == size_bytes`, and confirm magic-byte MIME (`detect_pasted_image_mime`) matches `envelope.mime_type`.
  6. Any failure aborts fail-closed (`DecryptionStatus::VerificationFailed`); no unverified bytes enter `DecryptedMediaCache`.

### 1.2 `SystemNoticeEnvelope` (Extended)

Serialized inside `EncryptedMessageEnvelope.system_notice` (`public.messages`, `expires_at = NULL`).

```rust
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SystemNoticeEnvelope {
    DisappearingTimerChanged { ttl_seconds: Option<u32> },
    ChatBackgroundChanged { is_reset: bool },
    GroupNameChanged { new_name: String },
    GroupAvatarChanged { is_removed: bool },
}
```

**Fail-Closed Validation Rules inside `verify_and_decrypt_message`**:
- All `system_notice` envelopes MUST have `text == None`, `attachment == None`, `poll == None`, `link_preview == None`, `reply_to_message_id == None`, `reply_quote_text == None`, `reply_to_expires_at == None`, `expires_at == None`, and `is_forwarded == false`.
- `DisappearingTimerChanged`: `ttl_seconds` in `{ None, Some(3600), Some(86400), Some(604800) }`.
- `ChatBackgroundChanged`: boolean `is_reset` (`false` = set/changed, `true` = reset to default).
- `GroupNameChanged`: `new_name` must be trimmed, non-empty, no control characters, and `1..=80` Unicode characters (same bounds as `validate_group_name`).
- `GroupAvatarChanged`: boolean `is_removed` (`false` = set/changed, `true` = removed).
- Actor identity is always derived from the Ed25519-verified `messages.sender_id` (resolved via `public.profiles` and viewer's local `contact_nicknames`).

### 1.3 `EncryptedGroupTopicEnvelope` Validation Split

| Operation | Constant | Max Length (Unicode chars) | Behavior |
|---|---|---|---|
| Create / Edit (`encrypt_and_sign_group_topic`, `sanitize_and_validate_group_topic_input`) | `MAX_GROUP_TOPIC_CHARS` | `100` (after trimming, no control chars) | Rejects `> 100` with `INVALID_GROUP_TOPIC` |
| Read / Decrypt (`verify_and_decrypt_group_topic`) | `MAX_LEGACY_GROUP_TOPIC_CHARS` | `160` (after trimming, no control chars) | Preserves decryption of pre-existing 101–160 char topics (FR-020) |

---

## 2. Database Schema Delta (`supabase/migrations/0015_chat_customization_controls.sql`)

### 2.1 `public.conversations` New Columns

| Column | Type | Nullable | Constraints |
|---|---|---|---|
| `bg_id` | `uuid` | YES | Part of all-null-or-all-non-null tuple `conversations_bg_tuple` |
| `bg_epoch` | `integer` | YES | `bg_epoch IS NULL OR bg_epoch >= 1` |
| `bg_updated_by` | `uuid` | YES | `REFERENCES public.profiles(id)` |
| `bg_object_path` | `text` | YES | Matches `^<id>/bg_<bg_id>\.enc$` and contains no `..` |
| `bg_nonce` | `bytea` | YES | `octet_length(bg_nonce) = 12` |
| `bg_ciphertext` | `bytea` | YES | `octet_length(bg_ciphertext) BETWEEN 1 AND 2048` |
| `bg_signature` | `bytea` | YES | `octet_length(bg_signature) = 64` |
| `bg_updated_at` | `timestamptz` | YES | Set by `set_conversation_background` RPC; `NULL` when default |

**Relationship**: Each conversation (direct chat, group chat, or Saved Notes) holds at most one active background tuple (`bg_*`). Historical changes are recorded chronologically as encrypted `public.messages` rows containing `SystemNoticeEnvelope::ChatBackgroundChanged`.

**State Transitions (`Conversation Background`)**:
- `Default (all bg_* = NULL)` --[set valid image]--> `Custom (bg_id = new_uuid, bg_epoch = current_epoch)` + atomic `ChatBackgroundChanged { is_reset: false }` notice.
- `Custom (bg_id = A)` --[set new valid image]--> `Custom (bg_id = B)` + atomic `ChatBackgroundChanged { is_reset: false }` notice + best-effort delete of old `chat-media` object A and RAM cache eviction of A.
- `Custom (bg_id = A)` --[reset to default]--> `Default (all bg_* = NULL)` + atomic `ChatBackgroundChanged { is_reset: true }` notice + best-effort delete of old `chat-media` object A and RAM cache eviction of A.
- `Default (all bg_* = NULL)` --[reset to default]--> **No-op** (returns unchanged conversation, emits NO notice).

---

## 3. In-Memory RAM Caches (Rust Core — `src-tauri/src/state/`)

- **Reuses `DecryptedMediaCache`** (`src-tauri/src/state/media_cache.rs`):
  - Decrypted background bytes stored as `MediaCacheEntry { mime_type, bytes: Arc<Zeroizing<Vec<u8>>>, expires_at: None }` keyed by `(conversation_id, bg_id)`.
  - Automatically inherits the 64-entry / 150 MiB LRU cap, zeroization on eviction/drop, single-flight coalescing (`inflight`), lock/logout clearing (`clear_ephemeral_caches`), and group-leave purging (`purge_local_conversation_state`).
- **No unencrypted temp files**: Background bytes never touch disk after decryption.

---

## 4. IPC DTO Changes (`src-tauri/src/commands/dto.rs` & `src/lib/types.ts`)

### 4.1 `ConversationDto` Additions

| Field | Rust Type | TypeScript Type | Semantics |
|---|---|---|---|
| `background_url` | `Option<String>` | `string \| null` | `Some("privatetalk-media://localhost/bg/<conv_id>/<bg_id>")` when metadata verified; `None` when default or failed |
| `background_verification_failed` | `bool` (`#[serde(default)]`) | `boolean` | `true` only when conversation has `bg_*` columns present that failed signature/AEAD verification (fail-closed signal) |

### 4.2 `SystemNoticeDto` Extensions

```ts
export type SystemNoticeDto =
  | { kind: "disappearing_timer_changed"; ttl_seconds: number | null }
  | { kind: "chat_background_changed"; is_reset: boolean }
  | { kind: "group_name_changed"; new_name: string }
  | { kind: "group_avatar_changed"; is_removed: boolean };
```

---

## 5. Client-Side Workspace & Viewer State (`src/lib/`)

### 5.1 Workspace Layout Preference (`src/lib/preferences.ts`)

| Storage Key | Type | Default | Helpers |
|---|---|---|---|
| `bloop:sidebar-collapsed` | `"true" \| "false"` | `false` (expanded) | `loadSidebarCollapsed(): boolean`, `saveSidebarCollapsed(collapsed: boolean): void` |
| `bloop:sidebar-width` *(existing, preserved untouched)* | integer string `[220..480]` | `280` | `loadSidebarWidth()`, `saveSidebarWidth()` |

Collapsing never mutates `bloop:sidebar-width`, ensuring exact width restoration across collapses and restarts.

### 5.2 Image Viewer Pan State (`src/lib/timeline.ts` & `src/components/chat/MediaLightbox.tsx`)

| State / Helper | Shape / Signature | Invariants |
|---|---|---|
| `LightboxPanOffset` | `{ x: number; y: number }` | Screen-pixel translation applied before `scale(zoom)` via `translate3d(x, y, 0) scale(zoom)` |
| `clampLightboxPan(offset, zoom, imgW, imgH, vpW, vpH)` | Pure function returning `LightboxPanOffset` | Returns `{ x: 0, y: 0 }` when `zoom <= 1`; clamps `|x| <= max(0, (imgW * zoom - vpW) / 2)` and `|y| <= max(0, (imgH * zoom - vpH) / 2)` |
