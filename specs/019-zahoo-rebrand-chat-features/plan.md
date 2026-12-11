# Implementation Plan: Zahoo Rebrand, Conversation Leaderboard, Profile Preview & Taskbar Badge Style

**Branch**: `019-zahoo-rebrand-chat-features` | **Date**: 2026-12-11 | **Spec**: [spec.md](file:///c:/work/temp/playground/private-talk-chat/specs/019-zahoo-rebrand-chat-features/spec.md)

**Input**: Feature specification from `/specs/019-zahoo-rebrand-chat-features/spec.md`

## Summary

Deliver four focused user features with minimal code footprint and zero security regressions:
1. **Conversation Leaderboard**: Add `conversation_leaderboard` Tauri IPC command backed by existing RAM-only `SearchIndex` + `hydrate_conversation_for_search` (zero SQL migrations, zero server plaintext), rendered as a Leaderboard section inside `VaultInspector.tsx`.
2. **User Profile Preview Card**: Add lightweight `UserProfileCard.tsx` anchored popover rendered inside `App.tsx`'s blurred workspace container (so the focus-loss privacy shield covers it), triggered when clicking another participant's avatar in `MessageBubble.tsx`, `ChatHeader.tsx`, and `VaultInspector.tsx`.
3. **Configurable Windows Taskbar Notification Badge Style**: Add `TaskbarBadgeStyle` (`count` default | `dot`) to `DesktopPreferences`, `preferences_update`, `taskbar.rs` BGRA/HICON overlay renderer (tracking both desired/applied count and style atomics), and `ProfileModal.tsx`.
4. **Rebrand Bloop → Zahoo + Installer + Yahoo-Style Purple Square `"Zahoo!"` Logo**: Update all user-facing brand strings, NSIS bundler config/hooks, startup registry naming with legacy `"Bloop"` cleanup/migration, and regenerate all in-app, taskbar, tray, and installer icon assets while keeping internal `%LOCALAPPDATA%\PrivateTalk` and `localStorage` keys intact for lossless upgrades.

## Technical Context

**Language/Version**: Rust 2021 (Tauri v2 desktop core) + TypeScript 5 (`strict: true`, React 19, Vite, Tailwind CSS v4)

**Primary Dependencies**: Tauri v2 (`tauri`, `tauri-plugin-notification`, `tauri-plugin-dialog`), Windows Win32 API (`windows` crate: `ITaskbarList3`, GDI `CreateIconIndirect`, `HKCU\...\Run` registry, DPAPI), `lucide-react`, `vitest`, `@testing-library/react`

**Storage**: Existing local per-profile `preferences.json` (`%LOCALAPPDATA%\PrivateTalk\<profile>\preferences.json`), existing DPAPI session (`session.dpapi`), existing RAM-only `SearchIndex` (zero new database tables or migrations)

**Testing**: `cargo test --manifest-path src-tauri/Cargo.toml` (Rust unit + adversarial/security tests), `npm test` (`vitest run`), `npm run build` (TypeScript + Vite)

**Target Platform**: Windows 10/11 desktop (x64, NSIS installer)

**Project Type**: Desktop app (Tauri v2 Rust backend + React WebView UI)

**Performance Goals**: Leaderboard loads in <1s (sub-millisecond once conversation is hydrated in RAM `SearchIndex`); profile preview card opens in <200ms (pure client-side render); taskbar badge style switch updates Win32 overlay within <1s

**Constraints**: Strict Constitution compliance — zero server plaintext, no keys over IPC, no unencrypted temp files, fail-closed membership/decryption checks, full-viewport focus-loss privacy blur, backward-compatible upgrade from Bloop without session or preference loss

**Scale/Scope**: 4 discrete features touching ~18 existing files + 1 new React component (`UserProfileCard.tsx`) + regenerated icon assets + focused unit/security tests

## Constitution Check

*GATE: Evaluated before Phase 0 research and re-evaluated after Phase 1 design.*

| Principle | Pre-Design Status | Post-Design Status | Verification Notes |
|-----------|-------------------|--------------------|--------------------|
| **I. Security-First Architecture** | PASS | PASS | Least-privilege design; no new Tauri permissions or CSP relaxations; profile preview card mounts inside the focus-loss blur wrapper. |
| **II. Mandatory End-to-End Message Encryption** | PASS | PASS | Leaderboard counts messages via local RAM-only decryption (`SearchIndex`); zero plaintext or system-notice metadata leaked to Supabase. |
| **III. Windows-Native Data Protection & Isolation** | PASS | PASS | Preserves `%LOCALAPPDATA%\PrivateTalk\<profile>` DPAPI isolation across the Zahoo rebrand; `taskbar_badge_style` stored in existing per-profile `preferences.json`; startup registry migration cleans up legacy `Bloop` entries cleanly per profile. |
| **IV. Zero-Leakage Observability & Fail-Closed Behavior** | PASS | PASS | `conversation_leaderboard` fails closed (`FORBIDDEN`) for non-members/removed members and skips unverified/tampered messages; `Dot` mode accessibility label (`"Unread messages"`) avoids exposing exact unread counts; zero plaintext logged. |
| **V. Test-First Verification & Security Gates** | PASS | PASS | Dedicated Rust security/unit tests cover non-member leaderboard rejection, system-notice/removed-message exclusion, `Dot` vs `Count` bitmap & accessibility semantics, and `Zahoo` startup migration/legacy cleanup; Vitest tests cover `UserProfileCard`, `VaultInspector` leaderboard, and `ProfileModal` badge style selector. |

No Constitution violations exist.

## Project Structure

### Documentation (this feature)

```text
specs/019-zahoo-rebrand-chat-features/
├── plan.md              # This file (/speckit-plan output)
├── research.md          # Phase 0 design decisions
├── data-model.md        # Phase 1 DTOs, state transitions, storage rules
├── quickstart.md        # Phase 1 verification & manual QA guide
├── contracts/
│   └── tauri-ipc.md     # Phase 1 IPC command contracts
└── tasks.md             # Phase 2 output (/speckit-tasks - not created here)
```

### Source Code (repository root)

```text
src-tauri/
├── tauri.conf.json                      # productName "Zahoo", window title "Zahoo"
├── Cargo.toml                           # Zahoo package description/authors (keep lib name)
├── capabilities/default.json            # Zahoo capability description
├── windows/nsis-hooks.nsh               # Stop legacy Bloop.exe, clean both Zahoo & Bloop Run keys
├── icons/                               # Regenerated purple square "Zahoo!" PNGs + multi-res icon.ico
├── src/
│   ├── lib.rs                           # Register conversation_leaderboard; startup Run-key migration; Zahoo panic text
│   ├── state/
│   │   └── search_index.rs              # Exclude system_notice; invalidate fully_synced on LRU eviction; count_messages_by_sender
│   ├── platform/
│   │   ├── preferences.rs               # TaskbarBadgeStyle enum + DesktopPreferences.taskbar_badge_style
│   │   ├── taskbar.rs                   # Dot & Count renderers + desired/applied style atomics
│   │   ├── startup.rs                   # "Zahoo" Run key + legacy "Bloop" cleanup & migration
│   │   ├── tray.rs                      # "Open Zahoo", "Quit Zahoo", "Zahoo — Encrypted Desktop Chat"
│   │   └── notifications.rs             # Sealed notification title "Zahoo"
│   └── commands/
│       ├── dto.rs                       # ConversationLeaderboardDto, ConversationLeaderboardEntryDto, DesktopPreferencesDto.taskbar_badge_style
│       ├── preferences.rs               # Wire taskbar_badge_style in get/update + refresh_taskbar_badge
│       └── messages/
│           ├── search.rs                # Fix hydrate_conversation_for_search (skip system_notice, include polls) + conversation_leaderboard command
│           └── link_preview.rs          # User-Agent "ZahooLinkPreview/1.0"
└── tests/
    ├── daily_chat_essentials_security.rs # Update startup assertions + test legacy Bloop cleanup
    ├── quick_lock_and_privacy_tests.rs   # Update sealed notification title to "Zahoo"
    └── zahoo_features_security.rs        # New tests: leaderboard auth/exclusion/tie-breaking, taskbar dot vs count rendering & preference persistence

src/
├── assets/
│   └── app-icon.png                     # Regenerated purple square "Zahoo!" logo
├── lib/
│   ├── types.ts                         # TaskbarBadgeStyle, ConversationLeaderboardDto, ConversationLeaderboardEntryDto
│   └── tauri-client.ts                  # conversationLeaderboard(), preferencesUpdate taskbarBadgeStyle
├── components/
│   ├── common/
│   │   ├── UserProfileCard.tsx          # New simple avatar/display-name/username preview card
│   │   └── UserProfileCard.test.tsx     # New component tests
│   ├── chat/
│   │   ├── MessageBubble.tsx            # Clickable other-user avatar trigger
│   │   ├── MessageTimeline.tsx          # Pass onAvatarClick prop down
│   │   ├── ChatHeader.tsx               # Clickable direct-chat peer avatar trigger
│   │   ├── VaultInspector.tsx           # Leaderboard section + clickable other-member avatars
│   │   └── VaultInspector.test.tsx      # Leaderboard rendering & avatar preview tests
│   ├── layout/
│   │   ├── Titlebar.tsx                 # "Zahoo"
│   │   └── Sidebar.tsx                  # "Zahoo"
│   └── modals/
│       ├── AuthScreen.tsx               # "Zahoo"
│       └── ProfileModal.tsx             # Taskbar badge style selector + "Start Zahoo when Windows signs in"
└── App.tsx                              # Profile preview card state/mount inside blur wrapper + "Zahoo" strings

index.html                               # <title>Zahoo</title>
package.json                             # "name": "zahoo"
specs/001-private-talk-chat/contracts/tauri-ipc.md  # Sync canonical IPC contract per AGENTS.md
```

**Structure Decision**: Reuse the existing two-layer Tauri desktop architecture (`src-tauri/` Rust core + `src/` React UI) with zero new crates, zero new npm packages, and zero database migrations.

## Complexity Tracking

No Constitution violations; table intentionally left empty.
