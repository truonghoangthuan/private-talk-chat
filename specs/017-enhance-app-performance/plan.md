# Implementation Plan: Smooth & Fast Application Performance Enhancement

**Branch**: `017-enhance-app-performance` | **Date**: 2026-12-04 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/017-enhance-app-performance/spec.md`

---

## Summary

Eliminate Bloop's measured UI, IPC, Rust backend, DPAPI I/O, media-serving, and PostgreSQL bottlenecks (`FR-001` through `FR-018`) across the existing Tauri v2 + React 19 + Rust + Supabase architecture with **0 new Rust crates**, **0 new npm packages**, **0 CSP/capability edits**, one focused SQL migration (`0014_performance_indexes_and_batch_ops.sql`), three surgical Tauri IPC commands (`attachment_stage_pasted_bytes`, `attachment_discard_staged_paste`, `message_remove_batch`), and two IPC events (`realtime:read_receipts_batch`, `session:profile_updated`), while strictly preserving every Bloop Constitution v1.0.0 security invariant:

1. **Instant Conversation Switching & Stable Media Timelines (US1 / FR-001..FR-005)**: Add a bounded 15-conversation RAM-only LRU view cache in `useConversationMessages.ts` (with monotonic sequence guarding for rapid A -> B -> C switches, synchronous clear on unvisited switches to eliminate stale-chat flashes, and live-only `animate-message-in` tracking). Collapse Rust history loading (`message_load_initial_core` / `message_list_core` / `message_list_around_core`) to `<= 3` parallel network waves by moving reactions and group poll metadata into Wave 2, fixing `get_conversation_by_id` bytea deserialization, offloading batch decryption (`>= 16` messages) to `spawn_blocking`, and skipping pin/read/reaction fetches on brand-new live `INSERT` messages. Add authenticated optional `width`/`height` (`1..=16384`, fail-closed validated) inside `AttachmentMetadata` (authoritatively parsed from image headers in Rust; bounded fallback for legacy messages) so `MediaViewer.tsx` reserves exact aspect boxes (`0 px` post-load scroll shift).
2. **Effortless Typing, Pasting & Instant Message Interactions (US2 / FR-006..FR-009)**: Stabilize `.timeline-message-row` CSS containment (removing `:hover` `content-visibility` churn and per-row `backdrop-blur-xs`), repair broken `React.memo` boundaries across `MessageTimeline`, `MessageBubble`, and `Sidebar` (memoized `SidebarRow`, scoped 30 s tick inside `ChatHeader` only, isolated typing/draft props, deduplicated `onLastActiveMap`), construct bubble `ContextMenu` items lazily only when open, consolidate N per-bubble expiry intervals into one focused-only shared timer in `MessageTimeline`, unmount `VaultInspector` while closed (and remove dual responsive DOM rendering + key `conversationListSharedItems` on a media/link revision token), and coalesce composer textarea resize into `requestAnimationFrame`. Replace 50 MB main-thread JS base64 + double-base64 outbox paste encoding with RAM-only binary IPC staging (`attachment_stage_pasted_bytes` -> `StagedPasteCache` `Zeroizing<Vec<u8>>`). Serve `typing_set_status` Note-to-Self checks from RAM `ConversationSummaryCache`. Make emoji reactions, poll votes, and bookmarks optimistic/reload-free (eliminating N+1 bookmark member/epoch loops and redundant `refreshContactsAndConversations()` calls), and add atomic `message_remove_batch`.
3. **Rapid Session Unlock, Lean Startup & Silent Idle Operation (US3 / FR-010..FR-013)**: Return `SessionRestoreDto` immediately upon local Argon2id/DPAPI verification on unlock and restore using locally protected `cached_profile_dto` (`< 400 ms`), moving profile refresh (emitting `session:profile_updated` on delta), expiry reconciliation, presence sharing, realtime connect, outbox flush, and taskbar badge sync to an offline-safe background task. Return hydrated `SessionRestoreDto` directly from `auth_login` and `auth_recover_account` (removing duplicate Argon2id and redundant frontend `authRestoreSession`). Split secondary dialogs, drawers, `VaultInspector`, `MediaLightbox`, and `EmojiPickerPopover`/`emoji-catalog.ts` into `React.lazy` chunks (`>= 25%` smaller initial entry JS). Make `mutate_session_if_dirty` skip `CryptProtectData` + disk swap whenever no field changed, pre-check idle mute/status reconcilers in memory (`0` idle DPAPI writes per 5 min), keep `OutboxStatus::Sending` RAM-only (1 DPAPI commit per drain batch), deduplicate focus-loss transitions via `wasFocusedRef`, and pause decorative CSS animations and JS intervals behind the full-viewport privacy blur shield.
4. **Storm-Free Live Messaging, Fast Unread Sidebar & Smooth Media Playback (US4 / FR-014..FR-017)**: Suppress self-sent edit/remove realtime echoes, coalesce `message_reads` over a 75 ms window into `realtime:read_receipts_batch`, cache verified previews/topics/metadata/unread-attention in RAM `ConversationSummaryCache` (batching historical epochs upfront and restricting unread attention scans strictly to `is_group && MentionsOnly` capped at `effective_unread.min(200)` with incremental live updates — `0` 50–500 message rescans on bursts). Refactor `DecryptedMediaCache` and `AvatarCache` to `Arc<Zeroizing<Vec<u8>>>` with single-flight miss deduplication and RFC 9110 HTTP `Range` (`206 Partial Content`) support in `privatetalk-media://` with entry and pre-respond lock re-checks. Ship SQL migration `0014_performance_indexes_and_batch_ops.sql` adding 7 targeted indexes (member keys + child `message_id` + `conversations.updated_at`), dropping 3 redundant prefix indexes, adding `list_conversations_for_user` + `remove_sent_messages_batch`, and enforcing `expires_at` filtering consistently across all `SECURITY DEFINER` RPCs and `LocalLoopbackStore`.

---

## Technical Context

**Language/Version**: Rust 2021 (stable toolchain, Tauri v2) + TypeScript 5.7 (`strict: true`, `noUnusedLocals`, `noUnusedParameters`, React 19, Vite 6)

**Primary Dependencies**:
- Rust (`src-tauri/Cargo.toml`): `tauri = "2"`, `tokio = "1"`, `futures-util = "0.3"`, `reqwest = "0.12"`, `chacha20poly1305`, `x25519-dalek`, `ed25519-dalek`, `argon2 = "0.5"`, `hkdf`, `sha2`, `zeroize`, `lru = "0.12"`, `chrono`, `uuid`, `windows = "0.58"` (**0 new crates**)
- Frontend (`package.json`): `react@^19.0.0`, `react-dom@^19.0.0`, `@tauri-apps/api@^2.2.0`, `@tauri-apps/plugin-dialog@^2.8.4`, `lucide-react@^0.475.0`, Tailwind CSS v4 (**0 new npm packages**)

**Storage**:
- Remote: Supabase PostgreSQL (`supabase/migrations/0014_performance_indexes_and_batch_ops.sql`: 7 targeted B-tree indexes, 3 redundant prefix indexes dropped, `list_conversations_for_user` + `remove_sent_messages_batch` RPCs, expiry-consistent updates to `get_unread_counts` / `get_latest_messages_for_user` / `mark_conversation_read_up_to` / `mark_all_conversations_read`; full `LocalLoopbackStore` parity).
- Local Windows (DPAPI): Existing `%LOCALAPPDATA%\PrivateTalk\<profile>\session.dpapi`, `nicknames-<uid>.dpapi`, `emoji-prefs-<uid>.dpapi`, and `preferences.json` unchanged on disk; `OutboxEntry` adds backward-compatible `#[serde(default)]` `attachment_width`/`attachment_height`; dirty-tracked write-through skips unchanged disk flushes.
- RAM-only (`Zeroizing`, wiped on Lock / Sign Out / Group Leave / Expiry): `DecryptedMediaCache` (`Arc<Zeroizing<Vec<u8>>>`), `AvatarCache` (`Arc<Zeroizing<Vec<u8>>>`), `StagedPasteCache` (16 entries / 150 MiB), `ConversationSummaryCache` (256 convs, `Zeroizing<String>` previews/topics), and frontend `ConversationViewCache` (15 convs, latest page).

**Testing**:
- Rust: `cargo test --manifest-path src-tauri/Cargo.toml` (existing crypto/DPAPI/security suites + new `src-tauri/tests/performance_security.rs`)
- Frontend: `npm test` (`vitest run` across `src/**/*.test.{ts,tsx}`) + `npm run build` (`tsc && vite build`)

**Target Platform**: Windows 10 (1903+) & Windows 11 64-bit desktop (`x86_64-pc-windows-msvc`), WebView2, standard non-admin user accounts

**Project Type**: Tauri v2 Windows desktop application (`src/` React WebView + `src-tauri/` Rust core + `supabase/migrations/` SQL)

**Performance Goals**:
- Cached conversation revisit renders in `< 50 ms` with `0` stale-chat frames (`SC-001`).
- Unvisited conversation open completes in `<= 3` sequential network waves (`>= 50%` fewer) with `0 px` post-load vertical scroll shift on sized media (`SC-002`).
- Session unlock transitions to interactive workspace in `< 400 ms` post-verification regardless of network latency (`SC-003`).
- Unlocked idle session performs `0` DPAPI disk writes over 5 minutes (`SC-004`).
- 10–25 MB paste, 150-message live typing/presence, and 200-message hover/scroll keep main-thread input freezes `< 50 ms` (`SC-005`).
- 10-message unselected group burst triggers `0` 50–500 message unread rescans; self-send triggers `0` redundant conversation-summary refetches (`SC-006`).
- 30 MB cached video serving/seeking performs `0` full-buffer copies per request; initial workspace entry JS shrinks by `>= 25%` (`SC-007`).

**Constraints**:
- Zero server plaintext (dimensions sealed inside `AttachmentMetadata`; zero unencrypted metadata columns added).
- Zero private/epoch keys over Tauri IPC; zero unencrypted temp files on disk (pasted attachments staged strictly in RAM `StagedPasteCache`).
- Fail closed on tampered dimensions, expired messages/media, unauthorized bulk deletes, and session lock mid-media-stream.
- Zero-leakage logs/errors; immediate full-viewport focus-loss privacy blur preserved across all screens.

**Scale/Scope**: Single-user Windows desktop client supporting 50+ conversations, 100-member groups, 50–500 loaded messages per conversation, 50 MiB attachments, 15-conversation frontend view cache, 64-entry / 150 MiB RAM media cache, and 16-entry / 150 MiB RAM staged paste cache.

---

## Constitution Check

*GATE: Evaluated before Phase 0 research and re-verified after Phase 1 design.*

| Constitution Principle | Pre-Design Gate | Post-Design Verification |
| --- | --- | --- |
| **I. Security-First Architecture** | PASS | `remove_sent_messages_batch` enforces conversation membership and `sender_id = auth.uid()` across every row atomically (max 100 IDs) in PostgreSQL `SECURITY DEFINER` RPC and `LocalLoopbackStore`. `list_conversations_for_user` joins `conversation_members` on `auth.uid()`. `privatetalk-media://` checks `is_session_unlocked()` on entry AND immediately before `responder.respond(...)` so mid-stream locks return `403 Forbidden`. Full-viewport focus-loss blur remains immediate across AuthScreen, LockScreen, and workspace. |
| **II. Mandatory End-to-End Message Encryption** | PASS | Attachment `width`/`height` live strictly inside ChaCha20-Poly1305 + Ed25519 `AttachmentMetadata` (zero plaintext SQL columns). Cryptographic parameters (Argon2id 64 MiB / `t=3` / `p=4`, X25519, Ed25519, ChaCha20-Poly1305) are untouched. |
| **III. Windows-Native Data Protection & Isolation** | PASS | Zero unencrypted temp files: pasted bytes move via binary IPC directly into RAM `StagedPasteCache` (`Zeroizing<Vec<u8>>`). Dirty-tracked DPAPI preserves atomic write-through whenever durable state changes (`CRYPTPROTECT_UI_FORBIDDEN`, `PRIVATE_TALK_PROFILE` preserved) while eliminating `0`-delta idle writes. All RAM caches (`DecryptedMediaCache`, `AvatarCache`, `StagedPasteCache`, `ConversationSummaryCache`, frontend `ConversationViewCache`) wipe and zeroize immediately on lock, sign-out, group leave, or expiry. |
| **IV. Zero-Leakage Observability & Fail-Closed Behavior** | PASS | Zero plaintexts, filenames, tokens, or keys logged in `tracing` or errors (including background post-unlock housekeeping failures). `verify_and_decrypt_message` fails closed (`VerificationFailed`) on zero, `> 16384`, half-populated, or non-media `width`/`height`. `privatetalk-media://` fails closed (`403`/`404`/`415`/`416`) on lock, expiry, non-inline MIME, or invalid `Range`. Frontend `ConversationViewCache` never renders plaintext for failed/expired entries. |
| **V. Test-First Verification & Security Gates** | PASS | Dedicated adversarial Rust test suite (`src-tauri/tests/performance_security.rs`) verifies fail-closed dimension tampering, zero idle DPAPI writes, mid-stream lock `403` on HTTP `Range` requests, single-flight cache eviction/zeroization on lock/leave/expiry, `StagedPasteCache` cap & wipe, unauthorized/cross-conv `remove_sent_messages_batch` rejection, and expiry-consistent SQL/loopback RPCs. Vitest covers cache switching/eviction, zero stale flash, memoization, lazy menus, shared timer, blur pause, and optimistic rollbacks. |
| **Windows Constraints & Dependency Hygiene** | PASS | **0 new Rust crates**, **0 new npm packages**, **0 CSP edits**, **0 Tauri capability edits**, `PRIVATE_TALK_PROFILE` isolation intact. |

**Gate Result**: **PASS** (zero violations).

---

## Project Structure

### Documentation (this feature)

```text
specs/017-enhance-app-performance/
├── plan.md                                      # This file (/speckit-plan output)
├── research.md                                  # Phase 0 root-cause audit & architectural decisions
├── data-model.md                                # Phase 1 envelope, DPAPI, RAM caches, SQL & state machines
├── quickstart.md                                # Phase 1 automated & manual validation guide
├── contracts/
│   ├── tauri-ipc.md                             # New/modified IPC commands, DTOs, events & media Range contract
│   └── supabase-schema-and-realtime.md          # Migration 0014 indexes, RPCs, loopback parity & realtime coalescing
├── checklists/
│   └── requirements.md                          # Spec quality checklist
└── tasks.md                                     # Phase 2 output (/speckit-tasks — not created here)
```

### Source Code (repository root)

```text
supabase/migrations/
└── 0014_performance_indexes_and_batch_ops.sql   # 7 targeted indexes, drop 3 redundant indexes, list_conversations_for_user, remove_sent_messages_batch, expiry-consistent RPCs

specs/001-private-talk-chat/contracts/
├── tauri-ipc.md                                 # Sync new/modified IPC commands, DTOs, events & media Range per AGENTS.md
└── supabase-schema-and-realtime.md              # Sync migration 0014 per AGENTS.md

src-tauri/
├── src/
│   ├── lib.rs                                   # Register 3 new commands; HTTP Range (206/416) + entry/pre-respond lock check on privatetalk-media://; lightweight unlocked_user_id() in 2s loop
│   ├── crypto/
│   │   └── aead.rs                              # AttachmentMetadata.{width, height} + fail-closed validation in verify_and_decrypt_message
│   ├── platform/
│   │   └── dpapi.rs                             # OutboxEntry.{attachment_width, attachment_height} (#[serde(default)])
│   ├── state/
│   │   ├── mod.rs                               # AvatarCache Arc<Zeroizing<Vec<u8>>> + single-flight; ConversationSummaryCache (meta/previews/topics/unread_attention, Zeroizing)
│   │   └── media_cache.rs                       # DecryptedMediaCache Arc<Zeroizing<Vec<u8>>> + single-flight; StagedPasteCache (16 entries / 150 MiB, Zeroizing)
│   ├── supabase/
│   │   └── postgrest/
│   │       ├── conversations.rs                 # list_conversations_for_user RPC; empty-group local cleanup parity
│   │       └── messages.rs                      # Fix get_conversation_by_id DTO; rpc_remove_sent_messages_batch; local expires_at filters; parallel try_join_all chunk fan-outs
│   └── commands/
│       ├── mod.rs                               # mutate_session_if_dirty, unlocked_user_id/is_session_unlocked, outbox_sending_ids, clear_ephemeral_caches (incl. staged pastes & summary cache)
│       ├── dto.rs                               # StagedPasteDto, BatchRemoveMessagesDto, ReadReceiptsBatchPayload, optional width/height on MediaAttachment/SharedMedia/StagedFilePreview
│       ├── auth.rs                              # Non-blocking unlock/restore (<400ms) + async post_unlock_housekeeping + session:profile_updated; hydrated auth_login/auth_recover_account (no double Argon2id)
│       ├── preferences.rs                       # Pre-check has_expired_timed_mutes before spawn_blocking + dirty-tracked mutate
│       ├── outbox.rs                            # Consume pasted_blob_id raw bytes (0 double base64); RAM-only OutboxStatus::Sending + 1 DPAPI commit per drain batch
│       ├── conversations.rs                     # ConversationSummaryCache for previews/topics/meta; batch historical epochs; MentionsOnly-only attention scan capped at effective_unread.min(200)
│       ├── realtime.rs                          # Pre-check has_expired_status; suppress self edit/remove echoes; 75ms read-receipt coalescer (realtime:read_receipts_batch); incremental unread attention; new-insert fast path
│       └── messages/
│           ├── mod.rs                           # <=3-wave parallel history load; spawn_blocking batch decrypt; single-message new-insert fast path; message_remove_batch; cached typing_set_status
│           ├── media.rs                         # extract_image_dimensions (PNG/JPEG/WEBP/GIF); attachment_stage_pasted_bytes (raw binary IPC) & attachment_discard_staged_paste; single-flight load_verified_media_bytes
│           ├── reactions.rs                     # Drop redundant member query & post-write re-fetch pass
│           ├── polls.rs                         # Use conversation_meta_cache / get_conversation_by_id; single-pass closure check
│           └── bookmarks.rs                     # Filter bookmarked convs first + batch member & epoch queries
└── tests/
    └── performance_security.rs                  # Adversarial security & performance-invariant test suite (Constitution Principle V)

src/
├── lib/
│   ├── types.ts                                 # Sync width/height, StagedPasteDto, BatchRemoveMessagesDto, ReadReceiptsBatchPayload
│   ├── tauri-client.ts                          # attachmentStagePastedBytes (binary ArrayBuffer), attachmentDiscardStagedPaste, messageRemoveBatch, onReadReceiptsBatch, onSessionProfileUpdated
│   └── composer.ts                              # Remove main-thread base64 paste path; track pasteId & optional video dimensions
├── styles/
│   └── globals.css                              # Stable contain: layout style on .timeline-message-row; [data-window-blurred="true"] animation-play-state: paused
├── hooks/
│   ├── useConversationMessages.ts               # Bounded 15-conv RAM LRU view cache, loadSeq guard, sync clear on unvisited switch, liveMessageIds tracking, optimistic reaction/poll, batch remove, cache wipe/evict
│   └── useRealtimeEvents.ts                     # Handle realtime:read_receipts_batch & session:profile_updated; skip no-op self upserts; incremental unread/summary updates
├── components/
│   ├── chat/
│   │   ├── MessageTimeline.tsx                  # Fix memo boundary; single focused-only 15s expiry timer; batch multi-delete call
│   │   ├── MessageBubble.tsx                    # Live-only animate-message-in; lazy ContextMenu build; remove per-bubble setInterval & backdrop-blur-xs; rAF edit textarea resize
│   │   ├── MediaViewer.tsx                      # Exact aspect-ratio container from verified width/height + bounded legacy fallback + decoding="async"; split MediaLightbox for React.lazy
│   │   ├── MessageComposer.tsx                  # rAF coalesced resize; binary IPC paste staging; tracked typing state; lazy EmojiPickerPopover
│   │   ├── ChatHeader.tsx                       # Scoped 30s relative-time tick (paused when window blurred)
│   │   └── VaultInspector.tsx                   # Single responsive DOM render; sharedMediaRevision key for conversationListSharedItems; lazy avatars/thumbnails
│   └── layout/
│       └── Sidebar.tsx                          # Extract React.memo SidebarRow; useMemo filter/sort; pass per-row draft/typing slice
└── App.tsx                                      # React.lazy secondary views; remove root 30s tick & redundant authRestoreSession; mount VaultInspector only when open; deduplicated focus-loss blur + data-window-blurred; stable useCallback props; complete lock/leave/expiry cache wipes
```

**Structure Decision**: Reuse Bloop's existing three-layer desktop architecture (`src/`, `src-tauri/`, `supabase/migrations/`) with zero new crates or npm packages, adding only one SQL migration (`0014_performance_indexes_and_batch_ops.sql`) and one Rust security/performance test suite (`src-tauri/tests/performance_security.rs`).

---

## Complexity Tracking

No Constitution violations or unjustified complexity introduced. Every optimization directly addresses a measured bottleneck using existing stack primitives (`tokio::try_join!`, `watch` channels, `Arc<Zeroizing<Vec<u8>>>`, Tauri v2 raw binary IPC, `React.lazy`, `React.memo`, CSS `contain` / `aspect-ratio`, and PostgreSQL B-tree indexes).
