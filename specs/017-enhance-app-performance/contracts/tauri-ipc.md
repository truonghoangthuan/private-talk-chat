# Tauri IPC Contract: Smooth & Fast Application Performance Enhancement

**Feature**: `017-enhance-app-performance` | **Date**: 2026-12-04

> **Contract Sync Reminder (`AGENTS.md`)**: When implementing, append these new/modified IPC commands, DTO extensions, and events to `specs/001-private-talk-chat/contracts/tauri-ipc.md`.

---

## 1. New Tauri IPC Commands

### `attachment_stage_pasted_bytes`
- **Purpose**: Stage raw pasted image/file bytes directly into RAM (`StagedPasteCache`) via Tauri v2 raw binary IPC body without JS base64 encoding or disk temp files (`FR-008`, `FR-005`).
- **Transport**: `tauri::ipc::Request` with `InvokeBody::Raw(Vec<u8>)`.
  - Frontend call: `invoke<StagedPasteDto>("attachment_stage_pasted_bytes", arrayBuffer, { headers: { "x-file-name": encodeURIComponent(fileName), "x-mime-type": mimeType } })`.
- **Auth / Security Gate**: Requires unlocked active session (`ensure_active_session`). Rejects payloads `> 52_428_800` bytes (`PAYLOAD_TOO_LARGE`), total staged cache `> 150 MiB`, or unrecognized/mismatched pasted image bytes.
- **Processing**: Runs inside `spawn_blocking` — detects canonical MIME via magic bytes when image, extracts authoritative `(width, height)` via `extract_image_dimensions`, stores `Zeroizing<Vec<u8>>` in `StagedPasteCache`.
- **Response (`StagedPasteDto`)**:
  ```ts
  export interface StagedPasteDto {
    paste_id: string;
    file_name: string;
    mime_type: string;
    size_bytes: number;
    kind: AttachmentKind;
    is_executable: boolean;
    width?: number | null;
    height?: number | null;
  }
  ```

### `attachment_discard_staged_paste`
- **Purpose**: Immediately remove and zeroize a discarded staged paste blob from `StagedPasteCache` (`FR-008`).
- **Request**: `{ paste_id: string }` (UUID).
- **Response**: `void` (`Ok(())` even if already consumed/absent).

### `message_remove_batch`
- **Purpose**: Atomically remove up to 100 sender-owned messages in a single conversation without N sequential IPC/RPC/DPAPI round trips (`FR-009`, `FR-017`).
- **Request**: `{ conversation_id: string, message_ids: string[] }` (`1..=100` UUIDs).
- **Auth / Security Gate**: Requires unlocked active session; server RPC `remove_sent_messages_batch` enforces conversation membership and `sender_id = auth.uid()` for every message ID (rejects unauthorized IDs fail-closed).
- **Side Effects**:
  - Single dirty-checked DPAPI bookmark prune.
  - Parallel best-effort `delete_storage_object` cleanup for removed media attachments.
  - Immediate eviction from `media_cache`, `media_descriptor_cache`, `search_index`, and `conversation_summary_cache`.
  - Records removed IDs in `recent_sent_ids` so realtime `UPDATE` echoes do not trigger redundant re-fetches.
- **Response**: `{ removed_ids: string[], updated_messages: MessageDto[] }`.

---

## 2. Modified Tauri IPC Commands

### `auth_login` & `auth_recover_account` (`FR-011`, `FR-010`)
- **Change**: Return full hydrated `SessionRestoreDto` (same shape as `auth_restore_session`, including `profile`, `nicknames`, `quick_send_emojis`, `quick_reaction_emojis`, `muted_conversation_ids`, `alert_modes`, `timed_mutes`, `archived_conversation_ids`, `bookmarked_message_ids`) so frontend enters the workspace directly without invoking a redundant `auth_restore_session`.
- `auth_recover_account` constructs the unlocked session directly from freshly derived keys without calling `auth_login_core` (eliminating duplicate Argon2id KDF).
- Non-essential housekeeping (`rpc_set_last_active_sharing`, `reconcile_expired_messages_core`, `refresh_taskbar_badge`) runs asynchronously after returning.

### `auth_unlock_session` & `auth_restore_session` (`FR-010`)
- **Change**: Return `SessionRestoreDto` immediately upon local credential/DPAPI verification using locally protected `cached_profile_dto` (`< 400 ms` regardless of network latency).
- Background housekeeping task runs asynchronously: JWT refresh (if expiring), `get_profile` refresh (emits `session:profile_updated` only when changed), dirty-checked mute/status/expiry reconciliation, `rpc_set_last_active_sharing`, realtime connection, outbox flush, and taskbar badge refresh.
- Offline/transient errors in background housekeeping never lock the session or corrupt `session.dpapi`.

### `message_send` & `outbox_enqueue_batch` (`FR-005`, `FR-008`)
- **Extended Inputs** (backward-compatible optional fields):
  - `pasted_blob_id?: string | null` — consumes pre-staged `Zeroizing<Vec<u8>>` directly from `StagedPasteCache` (zero base64). Legacy `pasted?: PastedAttachmentInput | null` remains accepted for backward compatibility.
  - `attachment_width?: number | null`, `attachment_height?: number | null` — optional video dimension hints (`1..=16384`; ignored for images where Rust extracts authoritative dimensions from verified bytes).

### `message_load_initial`, `message_list`, `message_list_around` (`FR-004`)
- **Signature**: Unchanged.
- **Behavior**: Parallelizes metadata retrieval into <= 3 network waves (reactions and group poll votes/closures fetched in Wave 2 alongside reads/profiles/epochs; `message_list` scroll-up skips redundant `list_pinned_messages`). Offloads decryption of >= 16 messages to `spawn_blocking`.

### `message_toggle_reaction`, `poll_vote`, `poll_close`, `bookmark_list`, `typing_set_status` (`FR-008`, `FR-009`)
- **Signature**: Unchanged.
- **Behavior**:
  - `message_toggle_reaction`: drops redundant `list_conversation_members` and post-write re-fetch pass; returns updated `Vec<ReactionSummaryDto>` directly from local verified mutation.
  - `poll_vote` / `poll_close`: uses `conversation_meta_cache` / `get_conversation_by_id` instead of `list_conversations_for_user`; checks closure without hydrating all votes twice.
  - `bookmark_list`: filters to bookmarked conversations first and batches `list_conversation_members_for_conversations` + `list_member_keys_for_conversations`.
  - `typing_set_status`: reads `is_self_note` from `conversation_meta_cache` (0 HTTP calls on cache hit).

---

## 3. Extended DTOs (`src-tauri/src/commands/dto.rs` & `src/lib/types.ts`)

| DTO | Added Optional Fields | Notes |
| --- | --- | --- |
| `MediaAttachmentDto` | `width?: number \| null`, `height?: number \| null` | Verified pixel dimensions (`1..=16384`) for inline image/video only; `null`/`undefined` on legacy or file attachments |
| `SharedMediaItemDto` | `width?: number \| null`, `height?: number \| null` | Verified dimensions for Vault Inspector media grid & lightbox |
| `StagedFilePreviewDto` | `width?: number \| null`, `height?: number \| null` | Populated during `attachment_stage_preview` for local image files |

---

## 4. New Tauri Events

### `realtime:read_receipts_batch` (`FR-014`)
- **Purpose**: Coalesces bursts of `message_reads` updates per conversation over a 75 ms window into one frontend state update.
- **Payload**:
  ```ts
  export interface ReadReceiptItemPayload {
    message_id: string;
    seen_by: MessageSeenByDto[];
  }
  export interface ReadReceiptsBatchPayload {
    conversation_id: string;
    receipts: ReadReceiptItemPayload[];
  }
  ```

### `session:profile_updated` (`FR-010`)
- **Purpose**: Delivered asynchronously when post-unlock / post-restore background profile synchronization detects a delta compared to locally cached `cached_profile_dto`.
- **Payload**: `UserProfileDto` (only public profile fields — never keys or tokens).

---

## 5. Custom URI Protocol Contract: `privatetalk-media://` (`FR-016`, `FR-018`)

- **Endpoints**:
  - `privatetalk-media://localhost/<conversation_id>/<message_id>`
  - `privatetalk-media://localhost/avatar/<user_id>/<filename>`
- **Security Gates**:
  1. Entry check (`state.is_session_unlocked()`): returns `403 Forbidden` (empty body) if locked or unauthenticated.
  2. Post-fetch pre-respond check (`state.is_session_unlocked()`): immediately re-checks before calling `responder.respond(...)` so locking mid-download or mid-video-seek fails closed with `403 Forbidden`.
  3. Expired message check (`entry.expires_at <= now`): evicts and returns `404 Not Found`.
  4. Non-inline MIME check: returns `415 Unsupported Media Type`.
- **Byte-Range Support (RFC 9110)**:
  - All `200`/`206` responses include `Accept-Ranges: bytes`, `Cache-Control: no-store`, `Content-Type`, and `Content-Length`.
  - Valid `Range: bytes=<start>-<end>` / `bytes=<start>-` / `bytes=-<suffix>` -> `206 Partial Content` with `Content-Range: bytes <start>-<end>/<total>` and only the requested byte slice.
  - Malformed or out-of-bounds `Range` -> `416 Range Not Satisfiable` with `Content-Range: bytes */<total>` and empty body.

---

## 6. Fail-Closed UI Contract

- **No Key Material Over IPC**: `StagedPasteCache`, `ConversationSummaryCache`, `DecryptedMediaCache`, and `AvatarCache` keep all keys and `Zeroizing` byte buffers strictly in Rust. Frontend receives only verified `MessageDto`, `ConversationDto`, `StagedPasteDto`, and `privatetalk-media://` URLs.
- **Stale-Chat Zero-Flash**: Switching to an unvisited conversation synchronously clears `messages` and `pinnedMessages` before displaying the target conversation's loading state.
- **VerificationFailed & Expiry Integrity**: Frontend `ConversationViewCache` never bypasses `decryption_status === "verification_failed"`, never renders plaintext for failed/expired messages, and synchronously wipes on session lock, sign-out, group leave, or `realtime:messages_expired`.
- **Focus-Loss Privacy Shield**: Full-viewport blur remains immediate across AuthScreen, LockScreen, and workspace; `spoilerResetVersion` increments on every `focused: true -> false` transition while decorative CSS animations and JS intervals pause while obscured.
