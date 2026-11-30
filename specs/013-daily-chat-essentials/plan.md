# Implementation Plan: Daily Chat Essentials & Desktop Usability Suite

**Branch**: `013-daily-chat-essentials` | **Date**: 2026-11-30 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/013-daily-chat-essentials/spec.md`

---

## Summary

Deliver 10 daily messaging and Windows desktop usability features (`FR-001` through `FR-011`) across Bloop's existing two-tier Tauri v2 + React 19 + Rust + Supabase architecture while upholding every Bloop Constitution (v1.0.0) security invariant and adding **zero** new Rust crates or npm packages:

1. **Multi-File Queue & Pre-Send Image Preview (`FR-001`)**: Stage up to 10 attachments (`<= 50 MiB` each) via multi-select picker, multi-file drag-and-drop, and clipboard paste; render in-memory image thumbnails (`URL.createObjectURL` for pastes; `attachment_stage_preview` using direct base64 `<= 2 MiB` or existing Windows WIC scaler in RAM for larger images, zero temp files); dispatch batches atomically via `outbox_enqueue_batch` through the existing single-flight FIFO outbox.
2. **Vault Inspector Shared Files & Shared Links (`FR-002`)**: Extend the RAM-only `Zeroizing` `SearchIndex` with verified attachment metadata and client-side `http://`/`https://` URL extraction; expose `conversation_list_shared_items` to hydrate full encrypted history locally and serve reverse-chronological `Media`, `Files` (verified Save + executable confirmation), and `Links` (open + Jump-to-Message) with zero plaintext sent to or queried from Supabase.
3. **Availability Status & Short Status Note (`FR-003`)**: Extend existing Supabase Realtime `presence:global` payloads with `availability` (`available | busy | dnd | away`, `offline` when disconnected) and a 0–60 char `status_note`, persisted in `DpapiProtectedSession` across reconnects, switched to `away` (note hidden) during Quick Lock, and enforcing full `Do Not Disturb` alert/toast/chime suppression in both Rust and React.
4. **Reaction Details & Offline Emoji Search (`FR-004`)**: Populate `reactors` (`user_id`, `display_name`) on `ReactionSummaryDto` inside existing reaction hydration (zero extra queries on hover); expand the curated emoji allowlist to a bundled offline ~240-emoji catalog shared between `src/lib/emoji-catalog.ts` and `src-tauri/src/crypto/emoji_catalog.rs` (zero network requests, fail-closed reaction validation), rendered via one reusable `EmojiPickerPopover`.
5. **Saved Messages / Bookmarks (`FR-005`)**: Persist up to 500 bookmarks strictly inside Windows DPAPI `DpapiProtectedSession` (zeroized on drop, zero remote schema changes), exposed via `bookmark_toggle` / `bookmark_list` and a sidebar `Saved` tab with live verification/edit refresh, automatic removal of deleted/unverified/departed-group entries, concealment while Quick-Locked, and complete purge on Sign Out.
6. **Chat Archiving, Timed Mute & Sidebar Filters (`FR-006`)**: Persist per-user `archived_conversation_ids` and `timed_mutes` (`muted_until`, `previous_mode`) alongside `conversation_alert_modes`; sweep expired mutes on restore/login/unlock and inside the existing 2-second background timer; auto-unarchive unmuted archived chats on incoming verified messages; replace the single Unread toggle with `All | Unread | Groups | Archived` sidebar filter pills.
7. **Launch at Windows Startup Minimized to Tray (`FR-007`)**: Add `platform/startup.rs` using `Win32_System_Registry` on the existing `windows` crate to manage `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` (zero elevation, profile-isolated, cleaned up in NSIS uninstaller) launching with `--startup-minimized` directly into the system tray (`visible: false` in `tauri.conf.json`, shown immediately on normal launch).
8. **Read-Receipt & Typing Privacy Toggles (`FR-008`)**: Add `send_read_receipts` and `show_typing_indicators` (both `true` by default) to `DesktopPreferences`; block outgoing typing frames when typing indicators are off; skip `public.message_reads` writes and track `local_read_watermarks` in `DpapiProtectedSession` (paired with an indexed `HEAD` count query when newer messages arrive) so local unread badges remain accurate with zero outgoing seen receipts.
9. **Group `@all` Mention (`FR-009`)**: Add `@all` to group-only mention autocomplete and whole-token `@all` matching in Rust and React so group members see highlights and receive alerts in `Mentions Only` mode while strictly obeying `Muted`, `Do Not Disturb`, and Quick-Lock silence rules.
10. **Lightbox Gallery Navigation (`FR-010`)**: Consolidate single-item lightbox modals into one conversation-scoped `MediaLightbox` stepping across all verified inline images and videos via Prev/Next buttons and Left/Right arrow keys with `N / Total` counter, automatic zoom reset, active-item Copy/Save, and clean removal handling.
11. **End-to-End Encrypted Group Quick Polls (`FR-011`)**: Embed validated `PollDefinitionEnvelope` inside `EncryptedMessageEnvelope` (`ChaCha20-Poly1305` + `Ed25519`, group-only) and add one minimal SQL migration (`0010_group_polls.sql`) for encrypted `public.poll_votes` and Ed25519-signed immutable `public.poll_closures` with defense-in-depth RLS, Realtime subscriptions, `remove_sent_message` cleanup, and full `LocalLoopbackStore` parity.

---

## Technical Context

**Language/Version**: Rust 2021 (stable toolchain, Tauri v2 backend) + TypeScript 5.7 (`strict: true`, React 19, Vite 6)

**Primary Dependencies**:
- Rust (`src-tauri/Cargo.toml`): `tauri = "2"` (`tray-icon`), `tauri-plugin-dialog = "2"`, `tauri-plugin-notification = "2"`, `chacha20poly1305`, `x25519-dalek`, `ed25519-dalek`, `argon2`, `hkdf`, `sha2`, `zeroize`, `reqwest`, `tokio`, `tokio-tungstenite`, `lru`, `chrono`, `uuid`, `windows = "0.58"` (adding only feature flag `"Win32_System_Registry"`; reusing existing `"Win32_Graphics_Imaging"` for WIC thumbnails — **0 new crates**)
- Frontend (`package.json`): `react`, `react-dom`, `@tauri-apps/api`, `@tauri-apps/plugin-dialog`, `lucide-react`, Tailwind CSS v4 (**0 new npm packages**)

**Storage**:
- Remote: Supabase PostgreSQL (`supabase/migrations/0010_group_polls.sql` adding `poll_votes`, `poll_closures`, RLS, Realtime publication, and `remove_sent_message` cleanup), Supabase Storage (`chat-media` 50 MiB encrypted blobs), Supabase Realtime (`postgres_changes`, `presence:global`, `room:<cid>`); exact parity in `LocalLoopbackStore`.
- Local Windows: `%LOCALAPPDATA%\PrivateTalk\<profile>\session.dpapi` (Windows DPAPI sealed session including availability/note, bookmarks, outbox, archive/timed-mutes, and local read watermarks), `%LOCALAPPDATA%\PrivateTalk\<profile>\preferences.json` (non-sensitive desktop settings), `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` (opt-in per-user startup entry).
- RAM-only (`Zeroizing`, cleared on Quick Lock & Sign Out): `DecryptedMediaCache`, `SearchIndex` (with verified shared files/links/media metadata), `OutboxPastedBlobCache` (150 MiB aggregate / 50 MiB per file), `RealtimeManager` presence map.

**Testing**:
- Rust: `cargo test --manifest-path src-tauri/Cargo.toml` (unit + integration + adversarial fail-closed tests under `src-tauri/tests/`)
- Frontend: `npm test` (`vitest run` across `src/**/*.test.{ts,tsx}`) + `npm run build` (`tsc && vite build`)

**Target Platform**: Windows 10 (1903+) & Windows 11 desktop (`x86_64-pc-windows-msvc`), WebView2, standard non-admin user accounts

**Project Type**: Tauri v2 Windows desktop application (`src/` React WebView + `src-tauri/` Rust core + `supabase/migrations/` SQL)

**Performance Goals**:
- Vault Inspector Shared Files / Shared Links lookup across `1,000+` messages in `<1 s` cold / `<10 ms` warm (SC-002).
- Availability & status note live propagation to online peers within `2 s` (SC-003).
- Offline emoji catalog keyword search `<100 ms` per keystroke (SC-004).
- Saved bookmark Jump-to-Message `<1 s` (SC-005).
- Lightbox gallery step `<150 ms` per step with 100% zoom reset accuracy (SC-009).

**Constraints**:
- Zero server plaintext for messages, attachments, filenames, URLs, reactions, poll questions/options, or poll votes.
- Zero private/wrapping/epoch keys across Tauri IPC; zero unencrypted temporary preview or bookmark files on disk.
- All crypto, signature, authorization, membership, poll-closure, and non-catalog reaction checks MUST fail closed.
- Zero-leakage errors and logs (`AppError`, `SupabaseError`, `tracing`).
- Guard all Win32 calls with `#[cfg(windows)]`; preserve `PRIVATE_TALK_PROFILE` isolation and Focus-Loss Privacy Shield across all screens.

**Scale/Scope**: Single-user Windows desktop client supporting 50+ conversations, up to 100-member groups, 1,000–10,000+ locally indexed messages, 10-file send batches (`<= 50 MiB` each), up to 500 local bookmarks, and ~240 bundled offline emojis.

---

## Constitution Check

*GATE: Evaluated before Phase 0 and re-verified after Phase 1 design.*

| Constitution Principle | Pre-Design Gate | Post-Design Verification |
| --- | --- | --- |
| **I. Security-First Architecture** | PASS | Poll voting & closing enforced at both PostgreSQL RLS and local Rust verification (`creator` or `host` only; post-close votes rejected; group-only); executable save confirmation preserved in Vault Inspector Shared Files; Shared Links strictly allow `http://`/`https://`; opt-in HKCU startup requires zero admin elevation; read-receipt & typing toggles default safely and prevent unintended leakage. |
| **II. Mandatory End-to-End Message Encryption** | PASS | Multi-file attachments use existing per-file `ChaCha20-Poly1305` + `SHA-256` + `Ed25519` pipeline; Shared Files/Links index runs 100% locally in RAM; `@all` detection runs 100% client-side (`Mentions Only` silent while locked); poll definitions live inside `EncryptedMessageEnvelope` and votes use domain-separated HKDF + `ChaCha20-Poly1305` + `Ed25519` (`0` plaintext poll bytes on Supabase); expanded reactions keep existing AEAD + Ed25519 encryption and strict catalog allowlist. |
| **III. Windows-Native Data Protection & Isolation** | PASS | Saved bookmarks, availability/note, local read watermarks, and outbox batches are sealed in `DpapiProtectedSession` (`%LOCALAPPDATA%\PrivateTalk\<profile>\session.dpapi`, zeroized on `Drop`); image thumbnails generated strictly in RAM (WIC / direct data URL / blob URL, `0` temp files); `SearchIndex` and `OutboxPastedBlobCache` remain RAM-only `Zeroizing` structures wiped on Quick Lock and Sign Out; HKCU startup entry respects `PRIVATE_TALK_PROFILE`. |
| **IV. Zero-Leakage Observability & Fail-Closed Behavior** | PASS | Zero plaintexts, URLs, bookmark previews, poll contents, tokens, or keys logged in `tracing`, `AppError`, or `SupabaseError`. Tampered/unverified/removed messages are excluded from Shared Files, Shared Links, Saved Bookmarks, and Lightbox Gallery; non-catalog reactions, invalid/DM polls, unauthorized closures, post-close votes, and removed-member votes all fail closed; OS startup registry errors return explicit `STARTUP_REGISTRY_ERROR` without mutating saved state. |
| **V. Test-First Verification & Security Gates** | PASS | Dedicated Rust adversarial/integration test suite `src-tauri/tests/daily_chat_essentials_security.rs` plus Vitest unit/component tests planned covering every fail-closed cryptographic, privacy, authorization, DPAPI lock/logout, and Windows startup boundary. |
| **Windows Constraints & Dependency Hygiene** | PASS | **0 new Rust crates**, **0 new npm packages**; only 1 additional feature flag (`Win32_System_Registry`) on existing `windows = "0.58"` crate; all Win32 code guarded by `#[cfg(windows)]`; CSP and `capabilities/default.json` unchanged. |

**Gate Result**: **PASS** (zero violations).

---

## Project Structure

### Documentation (this feature)

```text
specs/013-daily-chat-essentials/
├── plan.md                                      # This file (/speckit-plan output)
├── research.md                                  # Phase 0 architectural & threat decisions
├── data-model.md                                # Phase 1 local, crypto, IPC & SQL entities
├── quickstart.md                                # Phase 1 end-to-end validation guide
├── contracts/
│   ├── tauri-ipc.md                             # New/updated Tauri commands, DTOs & events
│   └── supabase-schema-and-realtime.md          # Migration 0010, RLS, Presence & loopback parity
└── tasks.md                                     # Phase 2 output (/speckit-tasks — not created here)
```

### Source Code (repository root)

```text
supabase/migrations/
└── 0010_group_polls.sql                         # NEW: poll_votes, poll_closures, RLS, Realtime pub, remove_sent_message cleanup

src-tauri/
├── Cargo.toml                                   # Add "Win32_System_Registry" feature to existing windows = "0.58"
├── tauri.conf.json                              # Set main window "visible": false (shown on normal start, hidden on --startup-minimized)
├── windows/nsis-hooks.nsh                       # Remove HKCU Run "Bloop" entry in NSIS_HOOK_PREUNINSTALL
├── src/
│   ├── lib.rs                                   # Register new commands, handle --startup-minimized visibility, add timed-mute expiry check to 2s timer
│   ├── crypto/
│   │   ├── mod.rs                               # Export emoji_catalog
│   │   ├── emoji_catalog.rs                     # NEW: ~240 curated reaction emoji allowlist (superset of original 20)
│   │   └── aead.rs                              # PollDefinitionEnvelope on EncryptedMessageEnvelope, EncryptedPollVoteEnvelope, poll vote/close crypto, catalog validation
│   ├── platform/
│   │   ├── mod.rs                               # Export startup module
│   │   ├── dpapi.rs                             # Add AvailabilityStatus, SavedBookmarkEntry, TimedMuteEntry, LocalReadWatermark, OutboxEntry.sequence + Drop zeroization
│   │   ├── preferences.rs                       # Add launch_at_startup, send_read_receipts, show_typing_indicators, archived/timed-mute per-user maps
│   │   ├── clipboard.rs                         # Reuse WIC helper (or add in-RAM WIC image thumbnail downscaler <= 256px)
│   │   └── startup.rs                           # NEW: #[cfg(windows)] HKCU\...\Run read/set/remove without elevation
│   ├── state/
│   │   └── search_index.rs                      # Add verified attachment metadata + local http(s) URL extraction + shared-items query
│   ├── supabase/
│   │   ├── mod.rs                               # Add PollVoteRow, PollClosureRow & LocalLoopbackStore fields
│   │   ├── realtime.rs                          # Rich PresenceState (availability + status_note), locked_away toggle, poll_votes/poll_closures subscriptions
│   │   └── postgrest/messages.rs                # Poll vote/closure CRUD + loopback parity, count_unread_messages_after, remove_sent_message poll cleanup
│   └── commands/
│       ├── dto.rs                               # New & extended DTOs per contracts/tauri-ipc.md
│       ├── mod.rs                               # Update compute_total_unread for timed mutes & local read watermarks
│       ├── auth.rs                              # Hydrate/reconcile timed mutes, archive, bookmarks, presence; locked-away presence on lock/unlock
│       ├── contacts.rs                          # Include availability & status_note on ContactDto
│       ├── conversations.rs                     # Include availability/status_note on members, poll preview, local read watermarks, prune bookmarks on leave
│       ├── preferences.rs                       # Extend preferences_update (startup registry, privacy toggles, archive, timed mutes), DND & @all notification gating
│       ├── outbox.rs                            # Add outbox_enqueue_batch, FIFO sequence ordering, 150 MiB aggregate pasted-blob RAM cap
│       ├── realtime.rs                          # Emit presence_by_user, realtime:poll_updated, auto-unarchive unmuted chats, DND & @all alert checks
│       └── messages/
│           ├── mod.rs                           # Hydrate polls, reject poll edit/forward, honor send_read_receipts & show_typing_indicators, prune bookmarks on remove
│           ├── media.rs                         # Add attachment_stage_preview (in-RAM thumbnail + per-item validation)
│           ├── reactions.rs                     # Populate reactors on ReactionSummaryDto; validate against expanded emoji catalog
│           ├── search.rs                        # Add conversation_list_shared_items reusing history hydration + SearchIndex
│           ├── bookmarks.rs                     # NEW: bookmark_toggle, bookmark_list (DPAPI-protected, live verification & pruning)
│           └── polls.rs                         # NEW: poll_create, poll_vote, poll_close & fail-closed hydration
└── tests/
    └── daily_chat_essentials_security.rs        # NEW: Adversarial & integration tests for FR-001..FR-011 fail-closed gates

src/
├── lib/
│   ├── types.ts                                 # Mirror all new & extended IPC DTOs
│   ├── tauri-client.ts                          # Wrappers & listeners for new commands/events + pickAttachmentFiles (multiple: true)
│   ├── emoji-catalog.ts                         # NEW: ~240 bundled offline categorized & keyword-searchable emojis
│   ├── reactions.ts                             # Re-export catalog & quick emojis + formatReactionTooltip helper
│   ├── formatting.ts                            # Add messageMentionsAll & messageMentionsViewer helpers
│   ├── composer.ts                              # Multi-file staging helpers (max 10, paste filename disambiguation) + @all mention candidate
│   ├── conversations.ts                         # Sidebar filter helpers (all/unread/groups/archived), DND + @all toast gating, presence meta helper, poll preview
│   └── ui-polish.ts                             # Re-export new pure helpers for test compatibility
├── hooks/
│   ├── useConversationMessages.ts               # Multi-file batch send via outboxEnqueueBatch, poll create/vote/close handlers
│   └── useRealtimeEvents.ts                     # Handle presence_by_user, realtime:poll_updated, organization updates, DND suppression, auto-unarchive
├── components/
│   ├── common/
│   │   └── EmojiPickerPopover.tsx               # NEW: Shared offline searchable categorized emoji picker (composer + reactions)
│   ├── layout/
│   │   ├── Sidebar.tsx                          # Add Saved tab, All/Unread/Groups/Archived filter pills, Archive & Timed Mute menu items, presence dots/notes
│   │   └── UserStatusDock.tsx                   # Availability selector popover (Available/Busy/DND/Away) + 60-char status note input
│   ├── chat/
│   │   ├── ChatHeader.tsx                       # Display peer availability color, label & status note
│   │   ├── MessageComposer.tsx                  # Multi-file preview strip (thumbnails + chips + remove), shared EmojiPickerPopover, @all, group Poll trigger
│   │   ├── MessageBubble.tsx                    # Reaction "Who Reacted" tooltip/popover, Bookmark action/indicator, @all highlight, inline PollCard
│   │   ├── MessageTimeline.tsx                  # Wire onOpenLightbox, bookmark toggle, poll vote/close, isGroup prop
│   │   ├── MediaViewer.tsx                      # Add unified conversation-scoped MediaLightbox gallery (Prev/Next, arrows, N/Total, zoom reset, video support)
│   │   └── VaultInspector.tsx                   # Add Shared Files & Shared Links tabs, Timed Mute controls & countdown, member status/notes, shared lightbox launch
│   └── modals/
│       ├── ProfileModal.tsx                     # Add Startup minimized toggle, Send read receipts toggle, Show typing indicators toggle
│       └── PollCreatorModal.tsx                 # NEW: Lightweight group poll creation modal (question, 2–6 options, single/multi toggle)
└── App.tsx                                      # Wire presence map, bookmarks, archive/timed-mutes, unified MediaLightbox, startup/privacy prefs
```

**Structure Decision**: Retain Bloop's exact two-tier Tauri architecture (`src/` pure UI + `src-tauri/` Rust security core + `supabase/migrations/`). Only add focused modules where distinct domains warrant separation (`crypto/emoji_catalog.rs`, `platform/startup.rs`, `commands/messages/bookmarks.rs`, `commands/messages/polls.rs`, `lib/emoji-catalog.ts`, `components/common/EmojiPickerPopover.tsx`, `components/modals/PollCreatorModal.tsx`), keeping all other changes cleanly inside existing modules.

---

## Complexity Tracking

No Constitution violations or extra architectural layers introduced. Every requirement is satisfied within the existing Tauri + Supabase + Windows DPAPI + Win32 stack with zero added Rust crates or npm packages.
