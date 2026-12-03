# Data Model: Daily Chat Controls & Privacy Polish

**Feature**: `016-daily-chat-controls` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md)

This document defines the cryptographic envelope extensions, SQL schema extensions, DPAPI local storage structs, in-memory cache/index extensions, IPC DTO extensions, validation rules, and state transitions across all five user stories.

---

## 1. Cryptographic Envelopes (`src-tauri/src/crypto/aead.rs`)

### `AttachmentMetadata` (Extended)

Serialized inside `EncryptedMessageEnvelope` (ChaCha20-Poly1305 AEAD + Ed25519 signature).

| Field | Type | Default | Validation Rules |
| --- | --- | --- | --- |
| `mime_type` | `String` | required | Existing MIME validation |
| `file_name` | `String` | required | Existing filename sanitization |
| `size_bytes` | `u64` | required | `<= 52_428_800` (50 MiB) |
| `media_nonce` | `String` | required | Base64 12-byte AEAD nonce |
| `media_sha256` | `String` | required | Base64 32-byte ciphertext digest |
| `is_spoiler` *(new)* | `bool` | `false` (`skip_serializing_if = "is_false"`) | If `true`, `mime_type` MUST satisfy `is_inline_media_mime(&mime_type)` (`image/png`, `image/jpeg`, `image/webp`, `image/gif`, `video/mp4`, `video/webm`); otherwise `verify_and_decrypt_message` returns `Err(DecryptionStatus::VerificationFailed)`. |

### `SystemNoticeEnvelope` *(New)*

Authenticated system notice embedded inside `EncryptedMessageEnvelope` (zero server plaintext; sender authenticated by Ed25519 signature).

```rust
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SystemNoticeEnvelope {
    DisappearingTimerChanged {
        ttl_seconds: Option<u32>,
    },
}
```

**Validation Rules**:
- `ttl_seconds` MUST be `None` (`Off`) or `Some(3600)` (`1h`), `Some(86400)` (`24h`), or `Some(604800)` (`7d`). Any other value fails closed (`VerificationFailed`).
- When `envelope.system_notice.is_some()`:
  - `envelope.text`, `envelope.attachment`, `envelope.poll`, `envelope.link_preview`, `envelope.reply_to_message_id`, `envelope.reply_quote_text`, `envelope.expires_at` MUST all be `None` and `envelope.is_forwarded` MUST be `false`; otherwise fail closed (`VerificationFailed`).

### `EncryptedMessageEnvelope` (Extended)

| Field | Type | Default | Validation Rules |
| --- | --- | --- | --- |
| `text` | `Option<String>` | `None` | Existing rules |
| `attachment` | `Option<AttachmentMetadata>` | `None` | See `AttachmentMetadata` above |
| `reply_to_message_id` | `Option<Uuid>` | `None` | Must not equal own `message_id`; must belong to same `conversation_id` |
| `reply_quote_text` *(new)* | `Option<String>` | `None` | If `Some(s)`: `reply_to_message_id` MUST be `Some(_)`; `s.trim() == s`; `1..=300` Unicode scalar chars; no control chars other than `\n`; fails closed (`VerificationFailed`) on violation. Masked via `mask_spoilers` on send and decode. |
| `reply_to_expires_at` *(new)* | `Option<DateTime<Utc>>` | `None` | If `Some(_)`: `reply_to_message_id` MUST be `Some(_)`; normalized to whole UTC seconds (`subsec_nanos == 0`). When parent row exists, MUST equal `parent_row.expires_at` or fail closed. |
| `is_forwarded` | `bool` | `false` | Preserves `attachment.is_spoiler` when forwarding verified media |
| `poll` | `Option<PollDefinitionEnvelope>` | `None` | Existing rules |
| `link_preview` | `Option<LinkPreviewMetadata>` | `None` | Existing rules |
| `expires_at` *(new)* | `Option<DateTime<Utc>>` | `None` | Normalized to whole UTC seconds (`subsec_nanos == 0`). MUST exactly match `messages.expires_at` row column on decode; any mismatch fails closed (`VerificationFailed`). Preserved unchanged across `message_edit`. |
| `system_notice` *(new)* | `Option<SystemNoticeEnvelope>` | `None` | See `SystemNoticeEnvelope` above |

### `DecryptionStatus` (Extended)

```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DecryptionStatus {
    Verified,
    VerificationFailed,
    Removed,
    Expired, // Used on MessageReplyPreviewDto when an expiring parent has elapsed/been purged
}
```

---

## 2. Database Schema Extensions (`supabase/migrations/0013_disappearing_messages.sql`)

### `public.conversations` (Extended Columns)

| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `disappearing_ttl_seconds` | `integer NULL` | `CHECK (disappearing_ttl_seconds IS NULL OR disappearing_ttl_seconds IN (3600, 86400, 604800))` | Active timer for newly sent messages (`NULL` = Off) |
| `disappearing_updated_by` | `uuid NULL` | `REFERENCES public.profiles(id)` | Actor who last set/cleared the timer |
| `disappearing_updated_at` | `timestamptz NULL` | — | Timestamp of last timer change |

### `public.messages` (Extended Columns & Index)

| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `expires_at` | `timestamptz NULL` | Immutable after insert (`BEFORE UPDATE` trigger raises `EXPIRES_AT_IMMUTABLE`). Must be non-null when `conversations.disappearing_ttl_seconds IS NOT NULL` for normal inserts (`messages_insert_sender` RLS). | Whole-second UTC expiration deadline |

- **Partial index**: `idx_messages_expires_at ON public.messages (expires_at) WHERE expires_at IS NOT NULL` for fast `purge_expired_messages` sweeps.
- **Cascading deletions**: Existing `ON DELETE CASCADE` foreign keys on `pinned_messages`, `message_reads`, `message_reactions`, `poll_votes`, and `poll_closures` automatically remove dependent rows when `purge_expired_messages` hard-deletes expired `messages` rows.

---

## 3. Local Windows DPAPI Storage (`src-tauri/src/platform/dpapi.rs`)

### `DpapiProtectedEmojiPreferences` *(New)*

Persisted atomically to `%LOCALAPPDATA%\PrivateTalk\<profile>\emoji-prefs-<user_id>.dpapi` via Windows `CryptProtectData` (`CRYPTPROTECT_UI_FORBIDDEN`).

| Field | Type | Validation & Lifecycle |
| --- | --- | --- |
| `version` | `u32` | Currently `1` |
| `user_id` | `Uuid` | Must match active authenticated `sess.user_id`; mismatch fails closed (ignored/rejected) |
| `quick_send_emojis` | `HashMap<Uuid, String>` | Per-conversation override for empty-composer quick-send button; every value MUST satisfy `is_valid_reaction_emoji`. Absent entry = `"👍"`. Max 500 entries. |
| `quick_reaction_emojis` | `Vec<String>` | Empty (`[]`) means use built-in 6 defaults `["👍", "❤️", "😂", "😮", "😢", "🔥"]`; when non-empty, MUST have exact length `6`, zero duplicates, every entry valid in offline catalog. |

- **Memory hygiene**: Implements `Drop` zeroizing every emoji `String` and clearing collections. Hydrated into `DpapiProtectedSession` on login/register/restore/unlock; zeroized and cleared on Quick Lock and Sign Out. Never transmitted over the network.

### `DpapiProtectedSession` (Extended Fields)

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `quick_send_emojis` | `HashMap<Uuid, String>` | empty | Hydrated from `emoji-prefs-<uid>.dpapi`; zeroized on `Drop`/lock/logout |
| `quick_reaction_emojis` | `Vec<String>` | empty | Hydrated from `emoji-prefs-<uid>.dpapi`; zeroized on `Drop`/lock/logout |

### `OutboxEntry` (Extended Fields)

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `reply_quote_text` | `Option<String>` | `None` | Zeroized on `Drop`; preserved across offline queue/retry |
| `attachment_is_spoiler` | `bool` | `false` | Preserved per item in multi-file batches and offline queue/retry |

### `SavedBookmarkEntry` (Extended Fields)

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `attachment_is_spoiler` | `bool` | `false` | When `true`, `attachment_file_name` is stored as `"[Spoiler photo]"` or `"[Spoiler video]"` rather than the original filename |
| `expires_at` | `Option<DateTime<Utc>>` | `None` | Enables instant local bookmark eviction when a bookmarked disappearing message reaches expiration (even offline) |

---

## 4. RAM-Only Caches & Search Index (`src-tauri/src/state/`)

### `IndexedMessage` (`search_index.rs`, Extended)

| Field | Type | Notes |
| --- | --- | --- |
| `sender_username` | `String` | Canonical username (without `@`) |
| `sender_username_lower` | `String` | Pre-lowercased for fast `from:` matching |
| `sender_display_name_lower` | `String` | Pre-lowercased for fast `from:` matching |
| `attachment_is_spoiler` | `bool` | Masks search snippets as `[Spoiler photo]` / `[Spoiler video]`; excludes spoiler media filenames from `matched_file_name`; propagated to `SharedMediaItemDto.is_spoiler` |
| `expires_at` | `Option<DateTime<Utc>>` | Checked on every `search()` and `list_shared_items()` call so expired messages are never returned even prior to sweep |

### `ParsedSearchQuery` *(New, RAM-only transient)*

| Field | Type | Semantics |
| --- | --- | --- |
| `free_text` | `String` | Remaining non-filter terms (lowercased); empty allowed when at least one valid filter is present |
| `from_filters` | `Vec<String>` | Lowercased sender predicates (leading `@` stripped; `"me"` resolves to `current_user_id`); multiple `from:` predicates combine with OR |
| `has_file` | `bool` | Matches `attachment_kind == Some(AttachmentKind::File)` |
| `has_media` | `bool` | Matches `attachment_kind` in `{Image, Video}` |
| `has_link` | `bool` | Matches `!extracted_urls.is_empty()` |
| `on_date` | `Option<NaiveDate>` | Local calendar date equality (`msg_local_date == d`) |
| `after_date` | `Option<NaiveDate>` | Inclusive lower bound (`msg_local_date >= d`) |
| `before_date` | `Option<NaiveDate>` | Inclusive upper bound (`msg_local_date <= d`) |
| `invalid_filters` | `Vec<String>` | Malformed tokens (e.g., `after:2026-99-99`, `has:bad`) surfaced as non-fatal UI hints |

### `MediaDescriptor` & `MediaCacheEntry` (`media_cache.rs`, Extended)

- Add `pub expires_at: Option<DateTime<Utc>>` on both `MediaDescriptor` and `MediaCacheEntry`.
- `resolve_media_protocol_sync` and `load_verified_media_bytes` reject any entry with `expires_at <= Utc::now()`, evicting it immediately and returning `404 Not Found`.

---

## 5. State Transitions

### Disappearing Message Lifecycle

```text
[Conversation timer = T ∈ {1h, 24h, 7d}]
        │
        ▼ (user sends message or outbox flushes)
[Encrypted & Signed]
  env.expires_at = floor_sec(now) + T
  row.expires_at = env.expires_at
        │
        ├──► (sender edits text before expires_at)
        │      Re-encrypts envelope preserving EXACT original env.expires_at;
        │      SQL trigger blocks any change to row.expires_at.
        │
        ├──► (tampering: row.expires_at != env.expires_at)
        │      Client fails closed -> DecryptionStatus::VerificationFailed (no text/media).
        │
        ▼ (now >= expires_at — while open, locked, or offline)
[Expired / Purged]
  1. SQL RLS `messages_select_member` blocks all reads immediately.
  2. Client local timer / unlock / load immediately evicts from:
     timeline, DecryptedMediaCache, MediaDescriptorCache, SearchIndex,
     pinned list, Vault Inspector shared items, SavedBookmarks.
  3. `purge_expired_messages` RPC hard-deletes row (cascading pins, reactions, reads, polls)
     and returns `media_object_path`; client deletes encrypted object from `chat-media`.
  4. Child replies carrying `reply_to_expires_at <= now` render `DecryptionStatus::Expired`
     ("Expired message", text=None, quoted_text=None).
```

### Spoiler Media Reveal State (Client UI Only — Ephemeral)

```text
[Mounted / Switched / Focus Lost / Session Locked / Lightbox Step Changed]
        │
        ▼
    [Blurred]  (heavy blur + "Spoiler · Click to view"; video paused, controls hidden)
        │  ▲
 click  │  │ "Hide" button OR spoilerResetVersion++ (blur / lock / switch)
        ▼  │
   [Revealed]  (clear inline/lightbox view from RAM cache + "Hide" toggle)
```
