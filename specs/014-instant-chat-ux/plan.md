# Implementation Plan: Instant Chat UX & Rich Conversation Context

**Branch**: `014-instant-chat-ux` | **Date**: 2026-11-30 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/014-instant-chat-ux/spec.md`

---

## Summary

Deliver 6 high-frequency chat usability and context features (`FR-001` through `FR-023`) across Bloop's existing Tauri v2 + React 19 + Rust + Supabase desktop architecture with **zero** new Rust crates, **zero** new npm packages, one focused PostgreSQL migration (`0011_group_identity_and_last_active.sql`), and full adherence to the Bloop Constitution (v1.0.0):

1. **Sent Indicator, Double-Click Reply & Quick `👍` Send (US1 / FR-001..FR-004)**: Derive `Queued | Sending | Failed | Sent | Seen` cleanly in `src/lib/timeline.ts` and render an explicit `Sent` confirmation on every persisted own verified message until seen (remaining visible when read receipts are disabled); add interactive-element & selection-safe double-click-to-reply on `MessageBubble` with automatic composer focus; show a one-click `👍` send button in an empty `MessageComposer` that sends encrypted `👍` messages through the existing send/reply/outbox pipeline.
2. **Top Pinned-Message Bar (US2 / FR-005..FR-007)**: Render a compact `PinnedMessageBanner` directly beneath `ChatHeader` over the already-hydrated `pinnedMessages` state, cycling newest-first across verified non-removed pins (`N of M`), jumping via `scrollToMessage` (including off-page history loads), auto-hiding when zero valid pins remain, and linking directly to the full Pinned Messages view in `VaultInspector`.
3. **Visible Formatting Toolbar & Jumbo Emojis (US3 / FR-008..FR-009)**: Extend `src/lib/composer.ts` to apply `Bold`, `Italic`, `Strikethrough`, `Inline Code`, `Code Block`, and `Quote` on selections or cursor without stealing focus via a visible composer toolbar; detect 1–3 standalone grapheme emojis (including ZWJ sequences, skin tones, flags, and keycaps) using native `Intl.Segmenter` in `src/lib/formatting.ts` to render expressive jumbo emojis.
4. **Privacy-Safe Sender-Fetched E2EE Link Previews (US4 / FR-010..FR-015)**: Add `link_preview_fetch` in Rust (`src-tauri/src/commands/messages/link_preview.rs`) with DNS-pinned SSRF protection (blocking loopback, RFC1918 private, link-local/metadata, IPv6 ULA/mapped, non-`http(s)` schemes, credentials, >3 redirects, non-HTML content, >256 KiB bodies, and >3s latency); seal validated text-only `LinkPreviewMetadata` inside `EncryptedMessageEnvelope` (`ChaCha20-Poly1305` + `Ed25519`), propagate through outbox and `message_edit` URL re-evaluation, add the `"Generate link previews when composing"` Settings toggle, and render strictly from verified decrypted payloads with zero recipient requests.
5. **Group Avatars & Encrypted Group Topics (US5 / FR-016..FR-018)**: Store group avatars in the existing private `avatars` bucket at `groups/<conversation_id>/<uuid>.<ext>` under member-only Storage RLS, served via `privatetalk-media://localhost/avatar/groups/<conversation_id>/<filename>`; store group topics encrypted and signed under domain-separated HKDF + `ChaCha20-Poly1305` + `Ed25519` bound to `(conversation_id, updated_by, epoch)` on `public.conversations` via narrow `SECURITY DEFINER` RPCs (`update_group_avatar`, `update_group_topic`), enforcing epoch rekey on post-leave updates and fail-closed suppression on tampering; surface across `Sidebar`, `QuickSwitcherModal`, `ChatHeader`, `VaultInspector`, and `GroupManageDrawer`.
6. **"Last Active" Relative Timestamp & Auto-Expiring Status Notes (US6 / FR-019..FR-022)**: Add `share_last_active` and `last_active_at` to `public.profiles` with server-enforced NULL clearing on opt-out (`set_last_active_sharing`, `touch_last_active`) and Realtime presence opt-out signaling so peers see `Active <relative>` when shared and plain `Offline` when disabled; add `my_status_expires_at` to `DpapiProtectedSession` with `30m / 1h / 4h / Today / Don't clear` presets in `UserStatusDock`, swept automatically in the existing 2-second background timer and on session restore/unlock.

---

## Technical Context

**Language/Version**: Rust 2021 (stable toolchain, Tauri v2 backend) + TypeScript 5.7 (`strict: true`, React 19, Vite 6)

**Primary Dependencies**:
- Rust (`src-tauri/Cargo.toml`): `tauri = "2"`, `reqwest = "0.12"` (`rustls-tls`, `stream`, `Url`, `resolve_to_addrs`), `tokio`, `tokio-tungstenite`, `chacha20poly1305`, `x25519-dalek`, `ed25519-dalek`, `hkdf`, `sha2`, `zeroize`, `chrono`, `uuid`, `lru`, `windows = "0.58"` (**0 new crates**)
- Frontend (`package.json`): `react`, `react-dom`, `@tauri-apps/api`, `@tauri-apps/plugin-dialog`, `lucide-react`, Tailwind CSS v4, native `Intl.Segmenter` (**0 new npm packages**)

**Storage**:
- Remote: Supabase PostgreSQL (`supabase/migrations/0011_group_identity_and_last_active.sql` extending `public.conversations`, `public.profiles`, `storage.objects` RLS, and adding 4 narrow `SECURITY DEFINER` RPCs), Supabase Storage (`avatars` bucket `groups/<conv_id>/*`), Supabase Realtime (`presence:global`, `postgres_changes`); exact parity in `LocalLoopbackStore`.
- Local Windows: `%LOCALAPPDATA%\PrivateTalk\<profile>\session.dpapi` (adds `my_status_expires_at` and `OutboxEntry.link_preview`, both zeroized on `Drop`), `%LOCALAPPDATA%\PrivateTalk\<profile>\preferences.json` (adds `generate_link_previews` and `share_last_active`, both default `true`).
- RAM-only (`Zeroizing`, cleared on Lock/Sign Out): `AvatarCache` (reused for group avatars), `RealtimeManager` `peer_last_active` map.

**Testing**:
- Rust: `cargo test --manifest-path src-tauri/Cargo.toml` (unit + integration + adversarial security tests in `src-tauri/tests/instant_chat_ux_security.rs`)
- Frontend: `npm test` (`vitest run` across `src/**/*.test.{ts,tsx}`) + `npm run build` (`tsc && vite build`)

**Target Platform**: Windows 10 (1903+) & Windows 11 desktop (`x86_64-pc-windows-msvc`), WebView2, standard non-admin user accounts

**Project Type**: Tauri v2 Windows desktop application (`src/` React WebView + `src-tauri/` Rust core + `supabase/migrations/` SQL)

**Performance Goals**:
- `Sent` indicator appears within `<1 s` of persistence; double-click reply & quick `👍` send execute in `<1 s` (SC-001, SC-002).
- Top pinned banner renders immediately on conversation load (0 extra round-trips) with 1-click jump (SC-003).
- Sender-side link preview fetches resolve within `<2 s` typical / `<= 3 s` hard cap without blocking send (SC-005).
- Expired statuses clear within `~2 s` via existing background tick (well within SC-007's `60 s` target).

**Constraints**:
- Zero server plaintext for link preview URLs/titles/descriptions and group topics.
- Zero automatic outbound requests from recipient devices when rendering link previews; zero remote image/favicon hotlinking.
- Strict DNS-pinned SSRF protection with zero security-bypass flags.
- Member-only Storage RLS for `groups/<conv_id>/*` avatars; server-enforced `last_active_at = NULL` when `share_last_active = false`.
- Zero-leakage errors and logs (`tracing`, `AppError`, `SupabaseError`); full focus-loss privacy blur and session-lock protection.

**Scale/Scope**: Single-user Windows desktop client supporting 50+ conversations, up to 100-member groups, 160-char encrypted group topics, 5 MiB group avatars, and 256 KiB HTML preview fetch cap.

---

## Constitution Check

*GATE: Evaluated before Phase 0 research and re-verified after Phase 1 design.*

| Constitution Principle | Pre-Design Gate | Post-Design Verification |
| --- | --- | --- |
| **I. Security-First Architecture** | PASS | Sender-only link preview fetcher enforces DNS-pinned SSRF IPv4/IPv6 blocking, redirect re-validation, `http(s)`-only, 3s timeout, 256 KiB HTML cap, zero cookies, and zero security-bypass flags. Group avatar storage policies restrict `groups/<conv_id>/*` to active members only (narrowing `avatars_select_authenticated`). Group avatar/topic and last-active updates use narrow `SECURITY DEFINER` RPCs enforcing auth, membership, `is_group`, `needs_rekey`, and `current_epoch`. Disabling `share_last_active` nulls `profiles.last_active_at` at the DB and signals opt-out over Realtime. |
| **II. Mandatory End-to-End Message Encryption** | PASS | Link previews travel strictly inside `EncryptedMessageEnvelope` (`ChaCha20-Poly1305` + `Ed25519`), keeping zero plaintext URLs or metadata on Supabase. Group topics use domain-separated HKDF-SHA256 + `ChaCha20-Poly1305` + `Ed25519` bound to `(conversation_id, updated_by, epoch)`, rotating to the new epoch on post-leave updates so removed members cannot decrypt new topics. |
| **III. Windows-Native Data Protection & Isolation** | PASS | `my_status_expires_at` and queued `OutboxEntry.link_preview` are sealed inside `DpapiProtectedSession` (`%LOCALAPPDATA%\PrivateTalk\<profile>\session.dpapi`) and zeroized in `Drop`. Group avatars use RAM-only `AvatarCache` served via `privatetalk-media://` with `Cache-Control: no-store` and zero unencrypted temp files. Non-sensitive toggles persist in profile-isolated `preferences.json`. |
| **IV. Zero-Leakage Observability & Fail-Closed Behavior** | PASS | Zero URLs, link preview titles/descriptions, group topics, or status notes logged in `tracing`, `AppError`, or `SupabaseError`. Malformed/tampered link previews fail closed (`DecryptionStatus::VerificationFailed`, `link_preview: None`). Tampered/unverified group topics fail closed (`topic: None`, never displayed). Unverified/removed pins are excluded from the top pinned banner. Unfocused and locked states keep all new UI surfaces shielded. |
| **V. Test-First Verification & Security Gates** | PASS | Dedicated adversarial Rust test suite (`src-tauri/tests/instant_chat_ux_security.rs`) verifies SSRF/private-IP/non-web-scheme/HTML-cap rejection, tampered link-preview fail-closed rejection, message-edit preview clearing, tampered/wrong-epoch/post-removal group topic rejection, non-member group avatar rejection, last-active opt-out nulling, and DPAPI status expiry reconciliation; Vitest unit/component tests verify delivery states, double-click guards, jumbo emoji graphemes, formatting toolbar, pinned banner cycling, link preview card rendering, and status expiry presets. |
| **Windows Constraints & Dependency Hygiene** | PASS | **0 new Rust crates**, **0 new npm packages**, zero CSP relaxations (`tauri.conf.json` unchanged), zero new Tauri capability permissions (`capabilities/default.json` unchanged), and `PRIVATE_TALK_PROFILE` isolation preserved. |

**Gate Result**: **PASS** (zero violations).

---

## Project Structure

### Documentation (this feature)

```text
specs/014-instant-chat-ux/
├── plan.md                                      # This file (/speckit-plan output)
├── research.md                                  # Phase 0 architectural & threat decisions
├── data-model.md                                # Phase 1 crypto, DPAPI, DTO & SQL entities
├── quickstart.md                                # Phase 1 end-to-end validation guide
├── contracts/
│   ├── tauri-ipc.md                             # New/updated Tauri commands, DTOs, events & URI routes
│   └── supabase-schema-and-realtime.md          # Migration 0011, Storage RLS, RPCs, Presence & loopback parity
└── tasks.md                                     # Phase 2 output (/speckit-tasks — not created here)
```

### Source Code (repository root)

```text
supabase/migrations/
└── 0011_group_identity_and_last_active.sql      # Group avatar/topic columns, profiles last_active, Storage RLS, 4 RPCs

src-tauri/
├── src/
│   ├── lib.rs                                   # /avatar/groups/<cid>/<file> URI route, status expiry & last_active tick, register 3 IPC cmds
│   ├── crypto/
│   │   └── aead.rs                              # LinkPreviewMetadata in EncryptedMessageEnvelope; EncryptedGroupTopicEnvelope AEAD+Ed25519
│   ├── platform/
│   │   ├── dpapi.rs                             # DpapiProtectedSession.my_status_expires_at, OutboxEntry.link_preview + Drop zeroize
│   │   └── preferences.rs                       # DesktopPreferences: generate_link_previews, share_last_active
│   ├── supabase/
│   │   ├── mod.rs                               # ConversationRow avatar/topic fields, ProfileRow last_active/share_last_active
│   │   ├── storage.rs                           # LocalLoopbackStore group-member enforcement for avatars/groups/<cid>/*
│   │   ├── realtime.rs                          # share_last_active in presence track frame, peer_last_active tracking on leave
│   │   └── postgrest/
│   │       ├── mod.rs                           # RemoteConversationDto (bytea decoding), updated RemoteProfileDto
│   │       ├── conversations.rs                 # rpc_update_group_avatar, rpc_update_group_topic + loopback parity
│   │       └── profiles.rs                      # rpc_set_last_active_sharing, rpc_touch_last_active + loopback parity
│   └── commands/
│       ├── mod.rs                               # Group avatar path validation & URL resolver
│       ├── dto.rs                               # LinkPreviewDto + ConversationDto, MessageDto, ContactDto, MemberDto, Prefs/Session DTOs
│       ├── auth.rs                              # Reconcile expired status + sync/touch last_active on login/restore/unlock/logout
│       ├── contacts.rs                          # Populate ContactDto.last_active_at
│       ├── conversations.rs                     # Decrypt group topic fail-closed, resolve group avatar, new group avatar/topic commands
│       ├── preferences.rs                       # Handle generate_link_previews & share_last_active updates
│       ├── realtime.rs                          # presence_set_status expires_at, reconcile_expired_status, emit last_active_by_user
│       ├── outbox.rs                            # Forward optional LinkPreviewMetadata through outbox enqueue & flush
│       └── messages/
│           ├── mod.rs                           # Attach/validate link_preview on send, re-evaluate/clear on edit, map to MessageDto
│           └── link_preview.rs                  # New: DNS-pinned SSRF-safe sender-side HTML <head> preview fetcher + link_preview_fetch IPC
└── tests/
    └── instant_chat_ux_security.rs              # Adversarial & integration tests across SSRF, crypto, group auth, last-active & expiry

src/
├── lib/
│   ├── types.ts                                 # LinkPreviewDto & updated DTO interfaces
│   ├── tauri-client.ts                          # linkPreviewFetch, conversationUpdateGroupAvatar/Topic, updated signatures & events
│   ├── formatting.ts                            # isJumboEmojiMessage (Intl.Segmenter), formatLastActiveLabel
│   ├── composer.ts                              # applyComposerFormatting (6 styles), first-URL extraction helper
│   ├── timeline.ts                              # resolveMessageDeliveryState, shouldTriggerDoubleClickReply
│   ├── conversations.ts                         # StatusExpiryPreset helpers (computeStatusExpiryTimestamp, formatStatusExpiryRemaining)
│   └── ui-polish.ts                             # Re-exports for existing consumers
├── hooks/
│   ├── useConversationMessages.ts               # Pass optional linkPreview through optimistic/send/outbox paths
│   └── useRealtimeEvents.ts                     # Sync last_active_by_user & local expired status from realtime:presence_changed
├── components/
│   ├── chat/
│   │   ├── PinnedMessageBanner.tsx              # New: compact cycling top pinned-message bar
│   │   ├── ChatHeader.tsx                       # Group avatar, decrypted group topic subtitle, peer last-active label
│   │   ├── FormattedMessageText.tsx             # Jumbo emoji rendering for verified 1..=3 emoji-only messages
│   │   ├── MessageBubble.tsx                    # Sent indicator, double-click reply guard, verified text-only link preview card
│   │   ├── MessageComposer.tsx                  # Formatting toolbar, dismissible composer link preview card, quick 👍 button, reply focus
│   │   └── VaultInspector.tsx                   # Group avatar & topic display, offline member last-active labels
│   ├── layout/
│   │   ├── Sidebar.tsx                          # Group avatars in chat rows, offline contact last-active labels
│   │   └── UserStatusDock.tsx                   # Expiration presets & live remaining expiry display in status popover
│   └── modals/
│       ├── GroupManageDrawer.tsx                # Group avatar picker/remove + encrypted group topic editor (create & manage)
│       ├── ProfileModal.tsx                     # "Generate link previews when composing" & "Share last active time" toggles
│       └── QuickSwitcherModal.tsx               # Group avatars in quick switcher results
└── App.tsx                                      # Mount PinnedMessageBanner, wire group avatar/topic, last-active tick, status expiry & prefs
```

**Structure Decision**: Extends Bloop's existing two-tier Tauri v2 layout (`src/` presentation + `src-tauri/` Rust core + `supabase/migrations/` SQL) with only 2 new source files (`src-tauri/src/commands/messages/link_preview.rs` and `src/components/chat/PinnedMessageBanner.tsx`), 1 new SQL migration (`0011_group_identity_and_last_active.sql`), and 1 new Rust security test file (`src-tauri/tests/instant_chat_ux_security.rs`), plus targeted additions to existing modules and Vitest test suites.

---

## Complexity Tracking

No Constitution Check violations. Zero new dependencies, zero new Realtime tables, zero new background threads.
