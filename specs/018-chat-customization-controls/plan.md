# Implementation Plan: Chat Customization & Workspace Controls

**Branch**: `018-chat-customization-controls` | **Date**: 2026-12-11 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `specs/018-chat-customization-controls/spec.md`

## Summary

Deliver five cohesive chat customization and desktop ergonomics enhancements with minimal new surface area by reusing Bloop's existing E2EE primitives, RAM-only media pipeline, atomic notice RPC pattern, and local layout preferences:

1. **Shared E2EE Chat Background with Attribution (P1)**: Encrypt custom local images (`PNG`, `JPG`, `WEBP`, `GIF`, <= 10 MiB) per conversation epoch using `ChaCha20-Poly1305` + `Ed25519` into the existing private `chat-media` bucket, persist signed encrypted metadata on `public.conversations` alongside an atomic `ChatBackgroundChanged` activity notice, decrypt strictly into `DecryptedMediaCache` (`Arc<Zeroizing<Vec<u8>>>`), and serve via `privatetalk-media://localhost/bg/<conversation_id>/<bg_id>` with `Cache-Control: no-store`, contrast scrim, and focus-loss privacy shield coverage.
2. **Group Name & Avatar Change Notices (P1)**: Extend `SystemNoticeEnvelope` / `SystemNoticeDto` with `GroupNameChanged` and `GroupAvatarChanged` variants and update `rename_group_conversation` / `update_group_avatar` RPCs to atomically record encrypted notices (suppressing no-op updates and initial group creation).
3. **Collapsible Left Sidebar (P2)**: Add `bloop:sidebar-collapsed` local preference independent of `bloop:sidebar-width`, unmount `<aside>` and its resize separator in `AppShell.tsx` when collapsed, expose an always-visible top-left toggle with unread badge in `Titlebar.tsx` (plus collapse control in `Sidebar.tsx`), and bind `Ctrl/Cmd + \`.
4. **Zoom & Drag Pan in Image Viewer (P2)**: Add bounded pointer drag-to-pan (`clampLightboxPan` in `src/lib/timeline.ts`) to `MediaLightbox.tsx` when zoomed above 100%, prevent drag-release backdrop dismissal, reset pan on reset/switch/close, re-clamp on window resize, and block all zoom/pan inputs on unrevealed spoilers.
5. **Group Topic 100-Character Maximum (P3)**: Enforce a 100-Unicode-character write limit (`MAX_GROUP_TOPIC_CHARS = 100`) on group create/edit in Rust and `GroupManageDrawer.tsx` (`X/100` counter via `Array.from`), while retaining a 160-character legacy decrypt bound (`verify_and_decrypt_group_topic`) so pre-existing longer topics continue displaying cleanly.

## Technical Context

**Language/Version**: TypeScript 5.8 (React 19, strict mode) + Rust 2021 edition (Tauri v2) + PostgreSQL / PLpgSQL (Supabase)  
**Primary Dependencies**: Tauri v2 (`tauri-plugin-dialog`, `tauri-plugin-notification`), `chacha20poly1305`, `ed25519-dalek`, `hkdf`, `sha2`, `zeroize`, `lru`, `reqwest`, Tailwind CSS v4, Lucide React (zero new dependencies)  
**Storage**: Supabase PostgreSQL (`public.conversations`, `public.messages`) + Supabase Storage (`chat-media` private bucket, `avatars` bucket) + RAM-only `DecryptedMediaCache` (`Zeroizing<Vec<u8>>`) + `localStorage` (`bloop:sidebar-collapsed`, `bloop:sidebar-width`)  
**Testing**: `cargo test --manifest-path src-tauri/Cargo.toml` (unit + integration + adversarial security tests in `src-tauri/tests/`), `npm test` (Vitest unit & component tests), `npm run build` (TypeScript + Vite production check)  
**Target Platform**: Windows 10/11 desktop (WebView2 + Win32 native boundaries)  
**Project Type**: Tauri v2 desktop application (React WebView presentation + Rust security/crypto/network core + Supabase backend)  
**Performance Goals**: Background change/reset sync < 2 s (SC-001); sidebar collapse/expand < 150 ms (SC-004); 60 fps pointer drag-pan (`translate3d` GPU compositing); zero N+1 profile/epoch fetches in `conversation_list`  
**Constraints**: Max 10 MiB chat background image (`PNG`/`JPEG`/`WEBP`/`GIF`); zero server plaintext; zero unencrypted temp files on disk; zero private keys over IPC; strict fail-closed verification; 150 MiB total `DecryptedMediaCache` RAM ceiling  
**Scale/Scope**: Single SQL migration (`0015_chat_customization_controls.sql`), 1 new Tauri IPC command (`conversation_set_background`), 1 new `privatetalk-media://` route (`/bg/<conv_id>/<bg_id>`), 3 new `SystemNoticeEnvelope` variants, targeted edits across ~15 existing files

## Constitution Check

*GATE: Evaluated before Phase 0 research and re-verified after Phase 1 design.*

| Principle | Pre-Research Gate | Post-Design Verification |
|---|---|---|
| **I. Security-First Architecture** | PASS — Threat model covers spoofed notices, tampered backgrounds, cross-conversation path traversal, blocked-peer uploads, and spoiler bypasses. | PASS — Atomic `SECURITY DEFINER` RPCs enforce membership, `NOT is_direct_conversation_blocked`, `NOT needs_rekey`, and regex path validation (`<conv_id>/bg_<bg_id>.enc`). No insecure defaults or plaintext fallbacks. |
| **II. Mandatory E2EE** | PASS — All chat backgrounds and activity notices must be encrypted and signed on device before upload. | PASS — Backgrounds use domain-separated HKDF-SHA256 + `ChaCha20-Poly1305` + `Ed25519` (`privatetalk-bg-meta-aead-v1`, `privatetalk-bg-media-aead-v1`, `privatetalk-bg-sig-v1`) into `chat-media` (`application/octet-stream`); notices use existing `encrypt_and_sign_message`. |
| **III. Windows-Native Data Protection & Isolation** | PASS — No decrypted backgrounds or keys written to temp files or world-readable directories. | PASS — Decrypted background bytes live strictly in `DecryptedMediaCache` (`Arc<Zeroizing<Vec<u8>>>`), zeroized on eviction, lock, logout, and group leave; served only over `privatetalk-media://` with `Cache-Control: no-store` and session-unlock check. |
| **IV. Zero-Leakage Observability & Fail-Closed** | PASS — All verification failures must abort without rendering unverified content or logging secrets/plaintexts. | PASS — Ed25519 signature verified before AEAD decrypt; SHA-256 verified before blob decrypt; post-decrypt magic bytes re-checked; tampered notices render `VerificationFailed` warning; tampered backgrounds revert to default theme with user warning; zero plaintext/secret logging. |
| **V. Test-First Verification & Security Gates** | PASS — Every crypto, RPC, protocol, and boundary change requires automated negative/adversarial tests. | PASS — Dedicated Rust security test suite (`src-tauri/tests/chat_customization_security.rs`) + updated `instant_chat_ux_security.rs` + Vitest tests (`MediaLightbox`, `AppShell`/`Sidebar`/`Titlebar`, `GroupManageDrawer`, `MessageBubble`/`MessageTimeline`, `ui-polish.test.ts`) cover tampered signatures, wrong-conversation paths, locked-session `403`, blocked-peer rejection, removed-member exclusion, no-op suppression, and legacy 101–160 char topic decryption. |
| **Dependency Hygiene & Minimal Attack Surface** | PASS — No new crates or npm packages required. | PASS — Zero new dependencies; reuses `chat-media`, `DecryptedMediaCache`, `SystemNoticeEnvelope`, `localStorage` preferences, and native Pointer Events. |

## Project Structure

### Documentation (this feature)

```text
specs/018-chat-customization-controls/
├── plan.md              # This file (/speckit-plan output)
├── research.md          # Phase 0 design decisions & rationale
├── data-model.md        # Cryptographic envelopes, schema delta, caches, DTOs, UI state
├── quickstart.md        # Automated & manual E2E verification scenarios
├── contracts/
│   ├── tauri-ipc.md                       # IPC commands, privatetalk-media:// /bg route, fail-closed UI contracts
│   └── supabase-schema-and-realtime.md    # 0015 migration, RPCs, RLS, Realtime, LocalLoopbackStore parity
└── tasks.md             # Phase 2 output (/speckit-tasks - not created here)
```

### Source Code (repository root)

```text
supabase/migrations/
└── 0015_chat_customization_controls.sql   # New: bg_* columns/constraints, chat_media delete RLS hardening, atomic RPCs

src-tauri/
├── src/
│   ├── lib.rs                             # Register /bg/<conv_id>/<bg_id> protocol route & conversation_set_background command
│   ├── crypto/aead.rs                     # EncryptedChatBackgroundEnvelope + crypto helpers, 3 SystemNoticeEnvelope variants, 100/160 topic split
│   ├── commands/
│   │   ├── dto.rs                         # ConversationDto bg fields, SystemNoticeDto variants
│   │   ├── conversations.rs               # conversation_set_background, atomic notices in rename/avatar, no-op checks, load_verified_background_bytes, 100-char topic error
│   │   └── messages/mod.rs                # system_notice_to_dto & system_notice_preview for new variants
│   └── supabase/
│       ├── mod.rs                         # ConversationRow bg_* fields
│       └── postgrest/
│           ├── mod.rs                     # RemoteConversationDto bg_* fields
│           └── conversations.rs           # rpc_set_conversation_background + updated rename_group & rpc_update_group_avatar + LocalLoopbackStore parity
└── tests/
    ├── chat_customization_security.rs     # New: negative/adversarial crypto, protocol, RPC, no-op, epoch rotation tests
    └── instant_chat_ux_security.rs        # Update group topic 100-char write + 160-char legacy decrypt tests

src/
├── App.tsx                                # Sidebar collapsed state, Ctrl+\ shortcut, unread badge count, background wiring
├── lib/
│   ├── types.ts                           # ConversationDto bg fields, SystemNoticeDto variants
│   ├── tauri-client.ts                    # conversationSetBackground, pickBackgroundImageFile
│   ├── preferences.ts                     # loadSidebarCollapsed, saveSidebarCollapsed
│   ├── composer.ts                        # KEYBOARD_SHORTCUTS entry for Ctrl/Cmd + \
│   └── timeline.ts                        # clampLightboxPan, exclude system_notice from canGroupMessages
└── components/
    ├── layout/
    │   ├── AppShell.tsx                   # sidebarCollapsed prop (unmount aside + separator cleanly)
    │   ├── Titlebar.tsx                   # Top-left sidebar toggle button + unread badge when collapsed
    │   └── Sidebar.tsx                    # Collapse sidebar button in header
    ├── chat/
    │   ├── MessageTimeline.tsx            # Custom background <img> layer, contrast scrim, onError fail-closed warning, focus-loss defense
    │   ├── MessageBubble.tsx              # Render new system_notice variants with local nicknames
    │   ├── VaultInspector.tsx             # Chat background preview, Set/Change & Reset controls
    │   └── MediaLightbox.tsx              # Pointer drag-to-pan, resize re-clamp, backdrop-click guard, spoiler zoom/pan lock
    └── modals/
        └── GroupManageDrawer.tsx          # Unicode X/100 counter & validation (create + manage), legacy >100 display support

specs/001-private-talk-chat/contracts/
├── tauri-ipc.md                           # Sync canonical IPC contract on implementation (per AGENTS.md checklist)
└── supabase-schema-and-realtime.md        # Sync canonical Supabase contract on implementation (per AGENTS.md checklist)
```

**Structure Decision**: Existing Tauri v2 desktop monorepo layout (`src/` React WebView, `src-tauri/` Rust core + integration security tests, `supabase/migrations/` SQL migrations). All five features slot directly into existing modules with zero new top-level directories, crates, or frontend packages.

## Complexity Tracking

No Constitution violations require justification. All design choices reuse existing Bloop abstractions (`chat-media`, `DecryptedMediaCache`, `privatetalk-media://`, `SystemNoticeEnvelope`, `localStorage` workspace preferences).
