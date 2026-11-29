# Data Model: Full-Repository Audit Remediation & Hardening

**Feature**: `012-fix-audit-items`  
**Date**: 2026-11-28

---

## 1. PostgreSQL Schema & RPC Entities (`supabase/migrations/0009_audit_remediation_hardening.sql`)

### 1.1 Recovery Lockout State (on `public.profile_key_backups`)

Existing columns reused without adding tables:
- `recovery_failed_attempts integer NOT NULL DEFAULT 0`
- `recovery_locked_until timestamptz NULL`

**State Transitions**:
1. `Unlocked / Active` (`recovery_locked_until IS NULL` or `<= now()`):
   - If `recovery_locked_until IS NOT NULL AND recovery_locked_until <= now()`, reset `recovery_failed_attempts = 0, recovery_locked_until = NULL` prior to token verification.
   - Invalid token -> `recovery_failed_attempts += 1`; if `>= 5`, set `recovery_locked_until = now() + interval '15 minutes'`; commit and return `status = 'invalid_key'`.
   - Valid token (`complete_account_recovery`) -> update `auth.users.encrypted_password` + `profile_key_backups`, reset `recovery_failed_attempts = 0, recovery_locked_until = NULL`, commit and return `status = 'ok'`.
2. `Locked Out` (`recovery_locked_until > now()`):
   - Any attempt (valid or invalid) -> do NOT mutate `recovery_failed_attempts` or `recovery_locked_until`; return `status = 'rate_limited'`.

### 1.2 Composite Pagination Index (on `public.messages`)

- Index: `idx_messages_conv_created_id ON public.messages (conversation_id, created_at DESC, id DESC)`
- Supports deterministic keyset pagination `(created_at, id) < (before_ts, before_id)`.

### 1.3 Direct-Chat Block Helper & Policy Predicates

- Helper: `public.is_direct_conversation_blocked(conv_id uuid, uid uuid) RETURNS boolean`
  - True iff `EXISTS (SELECT 1 FROM public.conversations c JOIN public.conversation_members cm ON cm.conversation_id = c.id AND cm.user_id <> uid WHERE c.id = conv_id AND c.is_group = false AND EXISTS (SELECT 1 FROM public.blocked_users bu WHERE (bu.blocker_id = uid AND bu.blocked_id = cm.user_id) OR (bu.blocker_id = cm.user_id AND bu.blocked_id = uid)))`.
- Enforced on:
  - `public.messages` (`messages_insert_sender`)
  - `storage.objects` (`chat_media_insert_member` for bucket `'chat-media'`)
  - `public.message_reactions` (`message_reactions_insert_own`, `message_reactions_update_own`)

---

## 2. Rust Core Entities

### 2.1 Signed Release Manifest v2 (`src-tauri/src/updater/mod.rs`)

`ReleaseManifest` JSON fields remain unchanged for wire simplicity, while `canonical_signing_payload` upgrades to v2:

| Field | Bound in v2 Signature | Validation Rule |
|-------|------------------------|-----------------|
| `version` | Yes | Strict `MAJOR.MINOR.PATCH` (`SemanticVersion`) |
| `installer_sha256` | Yes | 64 lowercase hex chars |
| `installer_size_bytes` | Yes | `1..=104_857_600` (100 MiB) |
| `installer_file_name` | Yes | Safe `.exe` filename, no path separators or `..` |
| `installer_url` | Yes | `https://github.com/truonghoangthuan/private-talk-chat/releases/download/...` (or loopback HTTP only when `allow_loopback_http == true`), no userinfo or `..` |
| `notes` | Yes (via `SHA-256(notes.trim())`) | `1..=4000` chars |
| `draft` / `prerelease` | Validated `false` | Fail closed if `true` |

### 2.2 Outbox Entry & DTO (`src-tauri/src/platform/dpapi.rs`, `src-tauri/src/commands/dto.rs`)

Additions (backward-compatible via `#[serde(default)]`):
- `OutboxEntry`:
  - `attachment_mime_type: Option<String>`
  - `attachment_kind: Option<AttachmentKind>` (`"image" | "video" | "file"`)
- `OutboxItemDto`:
  - `attachment_mime_type: Option<String>`
  - `attachment_kind: Option<AttachmentKind>`

**Retry State Transitions**:
- `Queued` -> `Sending` (during flush)
- `Sending` -> Delivered (removed from `outbox`, `outbox:delivered` + `outbox:updated` emitted)
- `Sending` -> Transient `NETWORK_ERROR` and `retry_count < 3`: `retry_count += 1`, `status = Queued`, schedule single deduplicated timer with backoff `base_delay * 2^(retry_count - 1)` (`2s`, `4s`, `8s`)
- `Sending` -> Non-transient error OR `retry_count >= 3`: `status = Failed`, retain `error_message` for manual Retry/Cancel
- Conversation removed/left -> all entries with `entry.conversation_id == cid` purged from `outbox` and `outbox_pasted_blobs`

### 2.3 Desktop Preferences (`src-tauri/src/platform/preferences.rs`)

Addition to `DesktopPreferences` (persisted in `preferences.json` via shared `platform::atomic_replace_file`):
- `#[serde(default)] pub conversation_alert_modes_by_user: HashMap<Uuid, HashMap<Uuid, ConversationAlertMode>>`

**Lifecycle**:
- Survives `auth_logout` (which deletes `session.dpapi` but preserves `preferences.json`).
- Restored into `DpapiProtectedSession.conversation_alert_modes` and derived `muted_conversation_ids` whenever `user_id` signs in (`auth_login_core`, `auth_register_core`, `auth_recover_account_core`).
- Updated atomically whenever `preferences_update_core` modifies `conversation_alert_modes` or `muted_conversation_ids` for the active user.

### 2.4 Bounded Search Index (`src-tauri/src/state/search_index.rs`)

- Constants:
  - `DEFAULT_MAX_INDEXED_MESSAGES: usize = 10_000`
  - `DEFAULT_MAX_INDEXED_BYTES: usize = 32 * 1024 * 1024` (32 MiB)
- Internal state (`SearchIndexInner`):
  - `entries: LruCache<(Uuid, Uuid), IndexedMessage>` (evicts oldest accessed/inserted entries first)
  - `by_conv: HashMap<Uuid, HashSet<Uuid>>` (O(1) per-conversation lookup and deletion)
  - `total_bytes: usize` (tracks exact sum of `IndexedMessage::approx_bytes()`)
  - `max_entries: usize`, `max_bytes: usize`
  - `fully_synced: HashSet<Uuid>`
  - `oldest_cursor: HashMap<Uuid, (DateTime<Utc>, Uuid)>` (composite pagination cursor for progressive scanning)
  - `hydrated_count: HashMap<Uuid, usize>` (tracks how many recent messages have been hydrated per conversation)
- **Zeroization**: `IndexedMessage` stores `text`, `text_lower`, `file_name`, `file_name_lower` in `Zeroizing<String>`, guaranteeing memory scrubbing on LRU eviction, message removal, conversation removal, Quick Lock, and Sign Out.

---

## 3. Frontend UI State Entities

### 3.1 Timeline Window State (`src/hooks/useConversationMessages.ts`)

| Field | Type | Description |
|-------|------|-------------|
| `isViewingHistorical` | `boolean` | `true` when timeline is displaying a detached `messageListAround` slice that does not include the latest live window |
| `historicalNewCount` | `number` | Count of new live messages received for the active conversation while `isViewingHistorical === true` |
| `oldestCursor` | `{ created_at: string; id: string }` | Derived from `messages[0]` and passed to `tauriClient.messageList(cid, 50, oldest.created_at, oldest.id)` |

**State Transitions**:
1. Open conversation (`messageLoadInitial`) -> `isViewingHistorical = false`, `historicalNewCount = 0`.
2. Jump to message already inside loaded `messages` -> smooth scroll in place; `isViewingHistorical` unchanged (`false`).
3. Jump to message outside loaded `messages` -> fetch `messageListAround`; if slice does not contain latest known live message ID, set `isViewingHistorical = true`, `historicalNewCount = 0`.
4. Live `realtime:message_upsert` while `isViewingHistorical === true`:
   - If `msg.id` exists in current slice -> update in place (edit/remove/pin sync).
   - Else -> keep slice unchanged, increment `historicalNewCount`.
5. Click `"Jump to present"` (or send a message) -> call `messageLoadInitial(cid, 50)`, set `isViewingHistorical = false`, `historicalNewCount = 0`, scroll to bottom.

### 3.2 Per-User Alert Modes Storage (`src/lib/preferences.ts`)

- Key: `bloop:alert-modes:<userId>` -> JSON `Record<string, ConversationAlertMode>` (`"all" | "mentions_only" | "muted"`).
- Reconciled on login, restore, and unlock alongside `muted_conversation_ids` and synced to Rust via `preferencesUpdate({ conversationAlertModes })`.
