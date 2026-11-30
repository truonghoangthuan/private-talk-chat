# Data Model: Daily Chat Essentials & Desktop Usability Suite

**Feature**: `013-daily-chat-essentials` | **Date**: 2026-11-30 | **Spec**: [spec.md](spec.md)

This document defines all new and extended local, cryptographic, IPC, and database entities for `013-daily-chat-essentials`.

---

## 1. Cryptographic Envelopes (`src-tauri/src/crypto/aead.rs`)

### 1.1 Extended `EncryptedMessageEnvelope`
Embedded inside `public.messages.ciphertext` (`ChaCha20-Poly1305` + `Ed25519` bound to `(conversation_id, message_id, epoch)`):

| Field | Type | Default / Serde | Validation |
| --- | --- | --- | --- |
| `text` | `Option<String>` | existing | Optional caption or text body |
| `attachment` | `Option<AttachmentMetadata>` | existing | Optional encrypted attachment descriptor |
| `reply_to_message_id` | `Option<Uuid>` | `skip_serializing_if = "Option::is_none"` | Same conversation, not self-referential |
| `is_forwarded` | `bool` | `skip_serializing_if = "is_false"` | Existing forwarded marker |
| `poll` | `Option<PollDefinitionEnvelope>` | `#[serde(default, skip_serializing_if = "Option::is_none")]` | **NEW (`FR-011`)**: Group conversations only; cannot coexist with `attachment` |

### 1.2 `PollDefinitionEnvelope`
| Field | Type | Validation Rules (Enforced on Create & Decrypt) |
| --- | --- | --- |
| `question` | `String` | Trimmed length `1..=200` Unicode scalar chars |
| `options` | `Vec<String>` | Count `2..=6`; each option trimmed length `1..=80` Unicode scalar chars |
| `allow_multiple` | `bool` | `false` = Single choice (default), `true` = Multiple choices |

**Fail-Closed Rules**:
- Any message containing `poll: Some(p)` where validation fails OR `conversation.is_group == false` MUST return `DecryptionStatus::VerificationFailed` with `text: None`, `attachment: None`, `poll: None`.
- Editing (`message_edit`) or forwarding (`message_forward`) a poll message is rejected fail-closed (`INVALID_STATE`).

### 1.3 `EncryptedPollVoteEnvelope`
Stored encrypted in `public.poll_votes`:

| Field | Type | Validation Rules |
| --- | --- | --- |
| `option_indices` | `Vec<u8>` | Non-empty (`1..=6`), strictly ascending unique indices; every `idx < poll.options.len()`; if `!poll.allow_multiple`, `option_indices.len() == 1` |

- **Key derivation**: `HKDF-SHA256(salt = message_id || user_id, ikm = epoch_key, info = b"privatetalk-poll-vote-aead-v1") -> [u8; 32]` (`Zeroizing`).
- **AEAD**: `ChaCha20-Poly1305` with random 12-byte nonce and `AAD = conversation_id || message_id || user_id || epoch.to_be_bytes()`.
- **Signature**: `Ed25519(b"privatetalk-poll-vote-sig-v1" || conversation_id || message_id || user_id || epoch.to_be_bytes() || nonce || SHA256(ciphertext))` verified BEFORE AEAD decrypt.
- **Retraction**: Retracting all selections deletes the `(conversation_id, message_id, user_id)` row in `public.poll_votes`.

### 1.4 Signed Poll Closure Payload
Stored in `public.poll_closures`:
- **Signature input**: `b"privatetalk-poll-close-v1" || conversation_id || message_id || closed_by || epoch.to_be_bytes()`.
- **Signer authorization**: `closed_by == poll_message.sender_id || Some(closed_by) == conversation.host_id`.
- **Fail-closed verification**: Invalid signature or unauthorized `closed_by` causes the closure row to be rejected.

### 1.5 Expanded Offline Reaction Emoji Catalog (`FR-004`)
- `src-tauri/src/crypto/emoji_catalog.rs`: Static `&[&str]` (~240 daily emojis, strict superset of the original 20 `CURATED_REACTION_EMOJIS`), indexed in `OnceLock<HashSet<&'static str>>`.
- `EncryptedReactionEnvelope`: Unchanged wire shape `{ emojis: Vec<String> }`, validated against `is_valid_reaction_emoji(emoji)` (`1..=20` unique catalog emojis per user per message; max 20 distinct emojis per message). Fits well inside existing `message_reactions.ciphertext` `1024`-byte check constraint.

---

## 2. Local Windows Protected State (`DpapiProtectedSession`)

Persisted encrypted via Windows DPAPI at `%LOCALAPPDATA%\PrivateTalk\<profile>\session.dpapi` (`src-tauri/src/platform/dpapi.rs`). All newly added fields use `#[serde(default)]` for seamless backward-compatible deserialization of existing sessions.

### 2.1 New Fields on `DpapiProtectedSession`
| Field | Type | Default | Zeroized on Drop | Purpose |
| --- | --- | --- | --- | --- |
| `my_availability` | `AvailabilityStatus` | `Available` | Reset on drop | Persists user availability across reconnects/restarts (`FR-003`) |
| `my_status_note` | `Option<String>` | `None` | Yes (`zeroize()`) | Persists user 0–60 char status note while signed in (`FR-003`) |
| `saved_bookmarks` | `Vec<SavedBookmarkEntry>` | `Vec::new()` | Yes (preview strings) | Windows DPAPI-protected saved messages (`FR-005`, max 500) |
| `archived_conversation_ids` | `Vec<Uuid>` | `Vec::new()` | Cleared | Archived conversation IDs (`FR-006`) |
| `timed_mutes` | `HashMap<Uuid, TimedMuteEntry>` | `HashMap::new()` | Cleared | Timed mute expirations + prior alert modes (`FR-006`) |
| `local_read_watermarks` | `HashMap<Uuid, LocalReadWatermark>` | `HashMap::new()` | Cleared | Local read tracking when `send_read_receipts == false` (`FR-008`) |

### 2.2 `SavedBookmarkEntry`
| Field | Type | Notes |
| --- | --- | --- |
| `conversation_id` | `Uuid` | Originating conversation |
| `message_id` | `Uuid` | Unique bookmarked verified message ID |
| `sender_id` | `Uuid` | Original message sender |
| `sender_display_name` | `String` | Cached display name (zeroized on drop) |
| `text_preview` | `Option<String>` | Verified snippet / poll question (max 240 chars; zeroized on drop) |
| `attachment_file_name` | `Option<String>` | Verified attachment filename if any (zeroized on drop) |
| `message_created_at` | `DateTime<Utc>` | Original message timestamp |
| `saved_at` | `DateTime<Utc>` | Bookmark creation timestamp (sort descending) |

### 2.3 `TimedMuteEntry`
| Field | Type | Notes |
| --- | --- | --- |
| `muted_until` | `DateTime<Utc>` | Explicit UTC expiration timestamp (`+1h`, `+8h`, `+24h`) |
| `previous_mode` | `ConversationAlertMode` | Mode to restore on expiry (`All` or `MentionsOnly`; never `Muted`) |

### 2.4 `LocalReadWatermark`
| Field | Type | Notes |
| --- | --- | --- |
| `created_at` | `DateTime<Utc>` | Timestamp of highest locally-read message |
| `message_id` | `Uuid` | Tie-breaker matching `(created_at, id)` ordering |

### 2.5 Extended `OutboxEntry`
| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `sequence` | `u64` | `0` | Monotonic per-enqueue sequence ensuring deterministic FIFO ordering for same-millisecond multi-file batches (`FR-001`) |

---

## 3. Non-Sensitive Desktop Preferences (`preferences.json`)

Persisted atomically at `%LOCALAPPDATA%\PrivateTalk\<profile>\preferences.json` (`src-tauri/src/platform/preferences.rs`). Never stores message plaintexts, bookmarks, keys, or tokens.

### New Fields on `DesktopPreferences` (`#[serde(default)]`)
| Field | Type | Default | Purpose |
| --- | --- | --- | --- |
| `launch_at_startup` | `bool` | `false` | Mirrors HKCU Windows Run registration (`FR-007`) |
| `send_read_receipts` | `bool` | `true` | Controls outgoing `message_reads` writes (`FR-008`) |
| `show_typing_indicators` | `bool` | `true` | Controls outgoing typing broadcast frames (`FR-008`) |
| `archived_conversations_by_user` | `HashMap<Uuid, Vec<Uuid>>` | `{}` | Per-user archived conversation IDs (`FR-006`) |
| `timed_mutes_by_user` | `HashMap<Uuid, HashMap<Uuid, TimedMuteEntry>>` | `{}` | Per-user timed mute records (`FR-006`) |

---

## 4. RAM-Only Ephemeral Structures (Cleared on Quick Lock & Sign Out)

### 4.1 Extended `IndexedMessage` (`src-tauri/src/state/search_index.rs`)
Adds lightweight verified fields to support `<1s` Vault Inspector `Shared Media`, `Shared Files`, and `Shared Links` queries (`FR-002`, `FR-010`) without any disk storage:

| Field | Type | Notes |
| --- | --- | --- |
| `attachment_kind` | `Option<AttachmentKind>` | `Image`, `Video`, or `File` |
| `attachment_mime_type` | `Option<String>` | Verified MIME type |
| `attachment_size_bytes` | `Option<u64>` | Verified file size |
| `attachment_is_executable` | `bool` | Result of `is_executable_filename` |
| `extracted_urls` | `Vec<Zeroizing<String>>` | Deduplicated `http://`/`https://` URLs extracted locally from verified `text` |

### 4.2 `PresenceState` (`src-tauri/src/supabase/realtime.rs`)
| Field | Type | Notes |
| --- | --- | --- |
| `status` | `AvailabilityStatus` | `Available`, `Busy`, `Dnd`, `Away`, `Offline` |
| `status_note` | `Option<String>` | `0..=60` chars, stripped of control characters |

- `RealtimeManager` stores `presence_by_user: Arc<Mutex<HashMap<Uuid, PresenceState>>>`, `local_presence: Arc<Mutex<PresenceState>>`, and `locked_away: Arc<AtomicBool>`.

### 4.3 `StagedAttachmentItem` (Frontend React RAM Only, `src/lib/composer.ts`)
Temporary in-memory composer array (max `10` items):
- `id: string`
- `source: "path" | "pasted"`
- `filePath?: string`
- `pasted?: PastedAttachmentInput`
- `fileName: string`
- `mimeType: string`
- `sizeBytes: number`
- `kind: AttachmentKind`
- `previewUrl: string | null` (`data:` from Rust WIC/direct encode or `blob:` revoked on cleanup)
- `isExecutable: boolean`

---

## 5. Database Entities (`supabase/migrations/0010_group_polls.sql`)

### 5.1 `public.poll_votes`
| Column | Type | Constraints |
| --- | --- | --- |
| `conversation_id` | `uuid` | `NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE` |
| `message_id` | `uuid` | `NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE` |
| `user_id` | `uuid` | `NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE` |
| `epoch` | `integer` | `NOT NULL CHECK (epoch >= 1)` |
| `nonce` | `bytea` | `NOT NULL CHECK (octet_length(nonce) = 12)` |
| `ciphertext` | `bytea` | `NOT NULL CHECK (octet_length(ciphertext) BETWEEN 18 AND 512)` |
| `signature` | `bytea` | `NOT NULL CHECK (octet_length(signature) = 64)` |
| `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()` |
| **PK** | `(conversation_id, message_id, user_id)` | Index on `(conversation_id, message_id)` |

### 5.2 `public.poll_closures`
| Column | Type | Constraints |
| --- | --- | --- |
| `conversation_id` | `uuid` | `NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE` |
| `message_id` | `uuid` | `NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE` |
| `closed_by` | `uuid` | `NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE` |
| `epoch` | `integer` | `NOT NULL CHECK (epoch >= 1)` |
| `signature` | `bytea` | `NOT NULL CHECK (octet_length(signature) = 64)` |
| `closed_at` | `timestamptz` | `NOT NULL DEFAULT now()` |
| **PK** | `(conversation_id, message_id)` | Immutable once inserted (no UPDATE/DELETE RLS policies) |

### 5.3 `LocalLoopbackStore` Parity (`src-tauri/src/supabase/mod.rs`)
Adds `poll_votes: Vec<PollVoteRow>` and `poll_closures: Vec<PollClosureRow>` enforcing identical membership, group-only, `needs_rekey`, creator/host closure, and post-close vote rejection rules.

---

## 6. State Transitions

### 6.1 Timed Mute Lifecycle
```text
All / MentionsOnly
   │  mute(duration = 1h | 8h | 24h)
   ▼
Muted (timed_mutes[cid] = { muted_until, previous_mode })
   ├── [now >= muted_until] ──▶ previous_mode (All / MentionsOnly), entry deleted
   ├── [user sets All/MentionsOnly] ──▶ chosen mode, entry deleted
   └── [user sets Indefinite Mute] ──▶ Muted, entry deleted
```

### 6.2 Conversation Archive Lifecycle
```text
Active (All / Unread / Groups)
   │  Archive action
   ▼
Archived
   ├── [Unarchive action] ──▶ Active
   ├── [New verified incoming msg & effective mode != Muted] ──▶ Active (auto-unarchive)
   └── [New verified incoming msg & effective mode == Muted] ──▶ Archived (stays archived)
```

### 6.3 Availability Lifecycle
```text
Signed Out / Disconnected ──▶ Offline
   │  Sign In / Unlock
   ▼
User-Selected State (Available | Busy | Dnd | Away) + optional Note (0–60 chars)
   ├── [Quick Lock] ──▶ Broadcasts Away (note hidden); saved selection preserved in session
   ├── [Unlock] ──▶ Restores & re-broadcasts saved selection + note
   ├── [Network Drop -> Reconnect] ──▶ Auto re-tracks active state (Away if locked, saved state if unlocked)
   └── [Sign Out] ──▶ Disconnects presence (peers see Offline), session purged
```

### 6.4 Poll Lifecycle
```text
Open (verified group message with PollDefinitionEnvelope, no poll_closures row)
   ├── [Member votes / switches / retracts] ──▶ Upsert/delete encrypted poll_votes row; live tally update
   ├── [Creator or Host closes] ──▶ Insert signed poll_closures row ──▶ Closed
   └── [Creator removes message] ──▶ remove_sent_message wipes message + poll_votes + poll_closures
Closed
   └── [Any vote / change / retract] ──▶ Rejected fail-closed by RLS and Rust command (POLL_CLOSED)
```
