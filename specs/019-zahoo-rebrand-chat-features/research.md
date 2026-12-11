# Research & Design Decisions: Zahoo Rebrand, Conversation Leaderboard, Profile Preview & Taskbar Badge Style

**Feature**: `019-zahoo-rebrand-chat-features`
**Date**: 2026-12-11

## Decision 1: Full-History Conversation Leaderboard Aggregation Without Server Plaintext

- **Decision**: Implement `conversation_leaderboard` in `src-tauri/src/commands/messages/search.rs` reusing `hydrate_conversation_for_search` and `state.search_index` (in-RAM decrypted `SearchIndex`) to count verified, non-removed, non-expired, non-system-notice messages per sender across the full conversation history.
- **Rationale**:
  - Preserves **Constitution Principle II (Mandatory E2EE / Zero Server Plaintext)** with zero SQL schema migrations and zero server-side knowledge of message types (system notices live exclusively inside `EncryptedMessageEnvelope.system_notice`).
  - Matches the existing `conversation_list_shared_items_core` architecture: validates session + conversation membership via `list_conversation_members` (fail-closed `FORBIDDEN` if caller is not a current member), hydrates uncached pages via `list_messages`, decrypts locally in memory, and aggregates in RAM.
  - Fixes two subtle gaps in `SearchIndex` hydration: (1) `hydrate_conversation_for_search` must explicitly skip `env.system_notice.is_some()` and index polls (`env.poll.as_ref().map(|p| p.question.as_str())`) just like `indexed_message_from_dto`; (2) `SearchIndexInner::insert_entry` must invalidate `fully_synced` for any conversation whose entries are LRU-evicted so counts never silently undercount after eviction.
  - Sorting applies descending `message_count`, then ascending case-insensitive effective display name (resolving `sess.contact_nicknames` in Rust so ties match the viewer's UI display name), then `username`, then `user_id` for total determinism.
- **Alternatives Considered**:
  - *PostgreSQL `GROUP BY sender_id` RPC*: Rejected because `system_notice` payloads are encrypted inside `ciphertext`—the server cannot distinguish system notices (group rename, avatar change, background change, disappearing timer change) from user messages without adding a new unencrypted server metadata column and migration, which leaks extra metadata and breaks parity with `LocalLoopbackStore`.
  - *Counting only loaded `messages` in React*: Rejected because it violates FR-004 (long conversations only load the latest timeline page until scrolled).

## Decision 2: Profile Preview Card Mounting & Privacy Blur Compliance

- **Decision**: Build a lightweight `src/components/common/UserProfileCard.tsx` component rendered inside `App.tsx`'s main workspace container (above chat content at `z-40`, strictly inside the blurred wrapper and below `privacyShieldOverlay`) using fixed viewport positioning clamped to `window.innerWidth`/`window.innerHeight`.
- **Rationale**:
  - All required data (`userId`, `username`, `displayName`, `avatarUrl`) already exists on `MessageDto`, `ConversationMemberDto`, and `ConversationLeaderboardEntryDto`; zero new IPC commands or network fetches are needed.
  - Rendering inside `App.tsx`'s blurred container (rather than portaling to `document.body`) automatically obeys **Focus-Loss Privacy Shield** (Constitution Principle I / FR-012) when the window blurs, without extra blur plumbing.
  - Trigger points: other-user message avatars in `MessageBubble.tsx`, direct-chat peer avatar in `ChatHeader.tsx`, and other-member avatars in `VaultInspector.tsx` (Members list + Leaderboard rows). Self avatars never trigger the card (FR-010).
- **Alternatives Considered**:
  - *`createPortal(..., document.body)`*: Rejected because a body portal can render outside the focus-loss blur wrapper unless explicitly hidden on `isWindowFocused === false`.
  - *Full modal dialog*: Rejected per spec ("simple card") and Ponytail minimalism.

## Decision 3: Windows Taskbar Badge Style State & Rendering

- **Decision**: Extend `DesktopPreferences` in `src-tauri/src/platform/preferences.rs` with `#[serde(default)] pub taskbar_badge_style: TaskbarBadgeStyle` (`Count` default, `Dot`), expose it in `DesktopPreferencesDto` / `preferences_update`, and update `src-tauri/src/platform/taskbar.rs` to render either the existing numeric badge or a solid `#EF4444` dot (no digits, radius 11.0 with subtle white border to 12.5, accessibility string `"Unread messages\0"`).
- **Rationale**:
  - `#[serde(default)]` preserves 100% backward compatibility with existing `preferences.json` files on upgrade.
  - `preferences_update` already invokes `refresh_taskbar_badge(&app, &state).await` after saving preferences.
  - Tracking both `DESIRED_BADGE_STYLE` and `APPLIED_BADGE_STYLE` atomics alongside `DESIRED_BADGE_COUNT` / `APPLIED_BADGE_COUNT` ensures switching between `Count` and `Dot` when `unread_count > 0` forces an immediate `ITaskbarList3::SetOverlayIcon` re-render, and `reapply_taskbar_unread_badge` preserves the active style when restoring from tray.
  - Using `"Unread messages\0"` in `Dot` mode respects privacy by not exposing exact unread counts via accessibility text.
- **Alternatives Considered**:
  - *Storing badge style in browser `localStorage`*: Rejected because Rust owns `ITaskbarList3::SetOverlayIcon` on startup, tray restore, and background realtime arrivals when the WebView may not trigger an IPC call.

## Decision 4: Rebrand from Bloop to Zahoo With Zero Upgrade Data Loss

- **Decision**:
  - Update user-facing product identity to **Zahoo** in `src-tauri/tauri.conf.json` (`productName: "Zahoo"`, window `title: "Zahoo"`), `index.html`, `package.json`, `src-tauri/Cargo.toml` (`description`, `authors`), `src-tauri/capabilities/default.json`, `src-tauri/src/platform/tray.rs`, `src-tauri/src/platform/notifications.rs`, `src-tauri/src/platform/startup.rs`, `src-tauri/src/commands/messages/link_preview.rs`, `src-tauri/src/lib.rs`, `src-tauri/windows/nsis-hooks.nsh`, and frontend components (`App.tsx`, `Titlebar.tsx`, `Sidebar.tsx`, `AuthScreen.tsx`, `ProfileModal.tsx`).
  - Keep internal compatibility identifiers unchanged: `tauri.conf.json` `identifier` (`"com.privatetalk.desktop"`), `%LOCALAPPDATA%\PrivateTalk\<profile>` DPAPI/preferences paths, `privatetalk-media://` custom protocol, Rust crate/lib name (`private_talk_desktop`), and browser `localStorage` keys (`bloop:*`).
  - Migrate Windows startup registry entries cleanly: `startup_value_name` switches to `"Zahoo"` / `"Zahoo_{safe}"`; `set_launch_at_startup` removes any legacy `"Bloop"` / `"Bloop_{safe}"` value; app startup reconciles legacy `"Bloop"` Run entries to `"Zahoo"` if present; NSIS preinstall stops both `${MAINBINARYNAME}.exe` and legacy `Bloop.exe`, and preuninstall removes both `"Zahoo"` and `"Bloop"` Run values.
  - Generate crisp Yahoo-inspired purple square (`#6001D2`) `"Zahoo!"` logo artwork (bold white `"Zahoo!"` with tilted exclamation mark) into `src/assets/app-icon.png`, `src-tauri/icons/icon.png`, multi-resolution `src-tauri/icons/icon.ico` (16/24/32/48/64/128/256 px), and all `src-tauri/icons/*.png` sizes.
- **Rationale**:
  - Tauri's NSIS bundler derives installer filename (`Zahoo_<version>_x64-setup.exe`), setup wizard branding, executable name (`Zahoo.exe`), Start Menu/Desktop shortcuts, and Add/Remove Programs name directly from `productName` + `bundle.icon` / `installerIcon` / `uninstallerIcon`.
  - Preserving `%LOCALAPPDATA%\PrivateTalk` and `localStorage` keys guarantees FR-021 / SC-006 (zero session, DPAPI key, or preference loss on upgrade).
- **Alternatives Considered**:
  - *Renaming `%LOCALAPPDATA%\PrivateTalk` and `localStorage` keys to `zahoo`*: Rejected because it risks stranding or corrupting existing users' DPAPI-encrypted sessions, local preferences, and custom profile scripts (`PRIVATE_TALK_PROFILE`) with no user-visible benefit.
