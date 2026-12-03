# Data Model: Everyday Chat Boosters

**Feature**: `015-everyday-chat-boosters` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md)

This document defines all transient, IPC, DPAPI, and PostgreSQL data entities introduced or extended by `015-everyday-chat-boosters`. No new database tables and no changes to `EncryptedMessageEnvelope` wire fields are required.

---

## 1. Inline `:emoji:` Shortcode Autocomplete (Frontend Transient State)

### `EmojiShortcodeTriggerState` (`src/lib/composer.ts`)

| Field | Type | Validation / Rules |
| --- | --- | --- |
| `query` | `string` | Matched shortcode query after `:`, length `>= 2`, characters matching `/^[a-zA-Z0-9_+-]+$/`. |
| `start` | `number` | Character index of the opening `:` in composer `text`; must be `0` or immediately preceded by whitespace (`/\s/`), and cursor must be outside inline code (`` `...` ``) and fenced code blocks (`` ```...``` ``). |

### `EmojiShortcodeMatch` (reuses `EmojiCatalogEntry` from `src/lib/emoji-catalog.ts`)

| Field | Type | Notes |
| --- | --- | --- |
| `emoji` | `string` | Unicode emoji grapheme inserted as `${emoji} `. |
| `name` | `string` | Canonical display label (e.g. `"rocket"`). |
| `category` | `EmojiCategory` | Offline catalog category. |
| `keywords` | `readonly string[]` | Local offline search aliases. |

**Ranking & Lifecycle**:
- `searchEmojiShortcodes(query, recentEmojis, limit = 8)` ranks: (0) exact normalized name match, (1) name prefix match, (2) keyword exact/prefix match, (3) name or keyword substring match; ties break by `recentEmojis` index then catalog order.
- Selection updates `bloop:recent-emoji` via `recordRecentEmoji` / `saveRecentEmojis` (`MAX_RECENT_EMOJIS = 8`).
- Mutually exclusive with `MentionTriggerState`: active `@mention` suppresses `:emoji:` popup.

---

## 2. Inline Spoiler Spans (`||text||`) (Inline Text Grammar & UI View State)

### Grammar (Shared by `src/lib/formatting.ts` and `src-tauri/src/commands/spoiler.rs`)

- **Scope**: Inline text within `EncryptedMessageEnvelope.text` (encrypted via existing `ChaCha20-Poly1305` + `Ed25519`).
- **Exclusions**: Fenced code blocks (` ``` `) and inline code spans (`` `...` ``) are skipped verbatim.
- **Valid Span**: Paired `||<inner>||` within a single line where:
  - `<inner>` is non-empty (`inner.len() >= 1` char).
  - First char of `<inner>` is NOT whitespace and NOT `|`.
  - Last char of `<inner>` is NOT whitespace and NOT `|`.
- **Masking Transform (`mask_spoilers` / `maskSpoilersInText`)**: Replaces every valid `||<inner>||` outside code with literal `[Spoiler]`. Invalid/unclosed `||text`, empty `||||`, spaced `a || b || c`, and code spans remain literal.

### Frontend Render Segment (`src/lib/formatting.ts`)

Extend `MessageFormatSegment.type` (or pre-pass segment union) with `"spoiler"`:

| Variant | Fields | Rendering |
| --- | --- | --- |
| `spoiler` | `text: string` (inner content without `||`) | Interactive `<button type="button" data-no-dblclick-reply="true" aria-pressed={revealed}>`. Inner inline formatting/links render only when `revealed === true`. |

### Transient Reveal State Transitions

```text
[Masked (default)]
   │  click / Enter / Space on specific span
   ▼
[Revealed (this span only)]
   │  click / Enter / Space again
   │  OR window:focus_changed(false) / window blur / document.hidden
   │  OR session:locked / handleLockSession
   │  OR active conversation switched (spoilerResetVersion++)
   ▼
[Masked]
```

---

## 3. Unread `@` Attention Items (Rust Computed -> Frontend State)

### Extension to `ConversationDto` (`src-tauri/src/commands/dto.rs` & `src/lib/types.ts`)

| Field | Rust Type | TS Type | Semantics |
| --- | --- | --- | --- |
| `is_self` | `bool` | `boolean` | `true` iff single-member `Note to Self` conversation. |
| `unread_attention_message_ids` | `Vec<String>` | `string[]` | Chronologically sorted (oldest-first) UUIDs of unread, verified, non-removed messages from other participants mentioning viewer (`@username` or `@all`) or directly replying to a message authored by viewer. Always empty when `is_self == true` or `unread_count == 0`. |

### Rust Evaluation Rules (`src-tauri/src/commands/conversations.rs`)

A message row `m` qualifies for `unread_attention_message_ids` iff ALL hold:
1. `!is_self` and `effective_unread > 0`.
2. `m.sender_id != current_user_id` and `!m.is_removed`.
3. `m.id` is NOT in `message_reads` for `current_user_id`, AND if `local_read_watermarks[cid]` exists, `(m.created_at, m.id) > (wm.created_at, wm.message_id)`.
4. `unwrap_message_envelope` succeeds (`DecryptionStatus::Verified`) — fails closed on AEAD/Ed25519 error.
5. Either:
   - `message_mentions_user_or_all(env.text.as_deref(), &my_username, conv.is_group)` is `true`, OR
   - `env.reply_to_message_id` is `Some(parent_id)` where `parent_id != m.id`, parent belongs to the same `conversation_id`, and `parent.sender_id == current_user_id`.
6. Scan window bounded to the newest `min(max(effective_unread, 50), 500)` messages (up to 5 pages of 100), stopping early once `effective_unread` unread rows or watermark cutoff is reached.

### Frontend State Transitions

- **Hydrate**: Copied from `ConversationDto.unread_attention_message_ids` on `conversation_list`.
- **Realtime Upsert (`realtime:message_upsert`)**:
  - If `msg.is_removed || msg.status !== "verified"`: remove `msg.id` from `conv.unread_attention_message_ids`.
  - Else if `msg.sender_id !== currentUser.id` and (`messageMentionsViewer(msg.text, currentUser.username, conv.is_group) || msg.reply_to?.sender_id === currentUser.id`): append `msg.id` (deduplicated) if not already in viewport.
  - If an edited verified message no longer mentions/replies to viewer: remove `msg.id`.
- **Viewed / Cleared**:
  - Message `msg-<id>` becomes visible in `MessageTimeline` viewport (`IntersectionObserver`) OR `@` jump pill navigates to and highlights `id` -> remove `id` from `conv.unread_attention_message_ids`.
  - `Mark all as read` (`conversation_mark_all_read`) -> clear `unread_attention_message_ids = []` across all conversations.

---

## 4. `Note to Self` Conversation Entity

### PostgreSQL Representation (`public.conversations` + `public.conversation_members` + `public.conversation_member_keys`)

No new columns or tables. Uses existing schema invariants:

| Table | Column / Constraint | `Note to Self` Value |
| --- | --- | --- |
| `public.conversations` | `is_group` | `false` |
| `public.conversations` | `name` | `NULL` |
| `public.conversations` | `host_id` | `NULL` |
| `public.conversations` | `direct_pair_key` (`UNIQUE`) | `<user_id>:<user_id>` (lowercase UUID text) |
| `public.conversations` | `current_epoch` | `1` |
| `public.conversations` | `needs_rekey` | `false` |
| `public.conversation_members` | Rows | Exactly 1 row: `(conversation_id, user_id = caller_id, role = 'member')` |
| `public.conversation_member_keys` | Rows | Exactly 1 row for epoch `1`: `recipient_id = caller_id`, `distributor_id = caller_id`, X25519-wrapped to caller's public enc key + Ed25519-signed by caller's sign key |

**Identification Predicate (`is_self_conversation`)**:
`!conv.is_group && members.len() == 1 && members[0].user_id == current_user_id` (and `direct_pair_key == Some("{user_id}:{user_id}")`).

---

## 5. Private Local Contact Nicknames (Windows DPAPI Storage + IPC)

### On-Disk DPAPI File (`src-tauri/src/platform/dpapi.rs`)

- **Path**: `%LOCALAPPDATA%\PrivateTalk\<PRIVATE_TALK_PROFILE_or_root>\nicknames-<user_id>.dpapi` (resolved via `session_path.with_file_name(format!("nicknames-{user_id}.dpapi"))`).
- **Protection**: Windows DPAPI (`CryptProtectData` / `CryptUnprotectData` with `CRYPTPROTECT_UI_FORBIDDEN`), atomic temp-file replace. Never written in plaintext, never transmitted to Supabase.

### `DpapiProtectedNicknames` (`src-tauri/src/platform/dpapi.rs`)

```rust
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DpapiProtectedNicknames {
    pub version: u32,                    // = 1
    pub user_id: Uuid,                   // must match authenticated session.user_id on load
    pub nicknames: HashMap<Uuid, String>, // target_user_id -> trimmed nickname (1..=64 chars)
}
```

- **Zeroization**: Implements `Drop` calling `.zeroize()` on every nickname string value and clearing the map.
- **In-Memory Session Field**: `DpapiProtectedSession.contact_nicknames: HashMap<Uuid, String>` (serde `#[serde(default)]`, zeroized in `DpapiProtectedSession::drop`, omitted/empty in `locked_restore_dto`).
- **Fail-Closed Load Rules**:
  - File absent -> returns empty `HashMap`.
  - DPAPI unwrap failure, JSON parse failure, unsupported version, or `payload.user_id != expected_user_id` -> logs safe error (no path PII/nickname values), fails closed with `AppError::Storage` / empty sanitized map without exposing foreign user data.

### Validation Rules (`contact_nickname_set`)

| Rule | Check | Error |
| --- | --- | --- |
| Auth & Lock | Requires unlocked authenticated session | `AppError::Auth` / `AppError::SessionLocked` |
| Target UUID | Must parse as valid `Uuid` | `AppError::Validation` |
| Self Exclusion | `target_user_id != session.user_id` | `AppError::Validation("Cannot set a local nickname for yourself.")` |
| Clear | `nickname.is_none()` or `nickname.trim().is_empty()` | Removes entry from map |
| Length | `trimmed.chars().count() <= 64` | `AppError::Validation("Nickname must be 64 characters or fewer.")` |
| Characters | Rejects ASCII/Unicode control chars (`c.is_control()`) | `AppError::Validation("Nickname contains invalid characters.")` |

### Extension to `SessionRestoreDto` (`src-tauri/src/commands/dto.rs` & `src/lib/types.ts`)

| Field | Rust Type | TS Type | Locked Behavior |
| --- | --- | --- | --- |
| `contact_nicknames` | `HashMap<String, String>` | `Record<string, string>` | Always `{}` when `is_locked == true` or unauthenticated; populated when unlocked. |
