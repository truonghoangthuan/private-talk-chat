# Phase 0 Research: Chat Customization & Workspace Controls

**Feature**: `018-chat-customization-controls`  
**Date**: 2026-12-11  
**Input**: `specs/018-chat-customization-controls/spec.md`, `.specify/memory/constitution.md`, existing Bloop codebase

## Summary of Design Principles

All five capabilities follow Bloop's Constitution (v1.0.0) and minimal-surface architecture: reuse existing cryptographic primitives (`ChaCha20-Poly1305`, `Ed25519`, `HKDF-SHA256`), existing storage (`chat-media` bucket, `DecryptedMediaCache`, `privatetalk-media://`), existing timeline notices (`SystemNoticeEnvelope`), and existing local layout persistence (`src/lib/preferences.ts`). Zero new third-party dependencies are introduced.

---

## Decision 1: E2EE Chat Background Storage, Cryptography & RAM Serving

- **Decision**: Store encrypted background image ciphertext in the existing private `chat-media` bucket at `<conversation_id>/bg_<bg_id>.enc` (`application/octet-stream`), store its signed and encrypted metadata envelope (`EncryptedChatBackgroundEnvelope`) in eight nullable `bg_*` columns on `public.conversations`, decrypt into the existing RAM-only `DecryptedMediaCache` (`Arc<Zeroizing<Vec<u8>>>`), and serve to the WebView over a new route `privatetalk-media://localhost/bg/<conversation_id>/<bg_id>` with `Cache-Control: no-store` and mandatory session-unlock gating.
- **Rationale**:
  - Satisfies Constitution Principles I–IV: server never sees plaintext image bytes, MIME type, or file dimensions; zero unencrypted temp files touch disk; session lock/logout (`clear_ephemeral_caches`) and group leave (`purge_local_conversation_state`) automatically zeroize cached background bytes.
  - Reuses existing `chat-media` RLS policies (`is_conversation_member` + `NOT is_direct_conversation_blocked` on upload) and streaming media timeouts without adding a new storage bucket or cache container.
  - Embedding `bg_id` (UUID v4) in the custom URI guarantees instant cache busting when a background is changed and clean reset when `bg_id` becomes `NULL`.
  - Using separate HKDF info strings (`privatetalk-bg-meta-aead-v1`, `privatetalk-bg-media-aead-v1`) and signature prefix (`privatetalk-bg-sig-v1`) ensures strict cryptographic domain separation from message attachments and group topics.
  - Verifying Ed25519 signature before AEAD decrypting metadata, verifying `SHA-256(ciphertext)` before AEAD decrypting the blob, and re-verifying image magic bytes after decryption ensures strict fail-closed rejection of any tampered payload.
  - Rendering via `<img src={backgroundUrl} onError={...} />` behind the timeline (rather than CSS `background-image`) lets React detect failed blob verification/fetch cleanly, revert to the default background, and display a clear warning banner (FR-004).
- **Alternatives considered**:
  - *Store backgrounds unencrypted in `avatars` bucket (like group avatars)*: Rejected — violates FR-004 and Constitution Principle II (chat backgrounds must be E2EE so the server cannot read them).
  - *Embed background image inside a regular chat message attachment*: Rejected — mixes background state into paginated message history, complicates loading the active background when history is long or truncated, and risks disappearing-timer expiry deleting the active background.
  - *Create a dedicated `DecryptedBackgroundCache` struct*: Rejected — unnecessary duplication; `DecryptedMediaCache` already provides bounded LRU (64 entries / 150 MiB), `Arc<Zeroizing<Vec<u8>>>`, single-flight coalescing, and automatic lifecycle cleanup keyed by `(conversation_id, uuid)`.

---

## Decision 2: Background Image Validation & Size Limit

- **Decision**: Accept `PNG`, `JPEG`, `WEBP`, and `GIF` files up to **10 MiB** (`10 * 1024 * 1024` bytes = `10,485,760` bytes), validated in Rust via magic-byte sniffing (`detect_pasted_image_mime`) AND header dimension parsing (`extract_image_dimensions` within `1..=16384` px) before encrypting or uploading.
- **Rationale**:
  - Covers all standard web image formats listed in FR-002 (including animated GIFs).
  - 10 MiB accommodates high-resolution 4K wallpapers and GIFs while keeping real-time sync under the 2-second target (SC-001) and preventing single backgrounds from dominating the 150 MiB RAM cache.
  - Requiring both magic-byte match and valid image header dimensions rejects renamed non-image files and corrupted/truncated files before any network call or activity notice (FR-002, Edge Case: invalid or oversized background image).
- **Alternatives considered**:
  - *50 MiB cap (same as general file attachments)*: Rejected — 50 MiB backgrounds cause sluggish decrypt/render on conversation switch and evict too many chat attachments from the 150 MiB RAM cache.
  - *5 MiB cap (same as avatars)*: Rejected — slightly tight for high-resolution desktop wallpapers or animated GIFs; 10 MiB is a better desktop ceiling.

---

## Decision 3: Background Readability & Focus-Loss Privacy Shield

- **Decision**: Render the custom background inside `MessageTimeline`'s container as a full-bleed `object-cover` `<img>` layer (`pointer-events-none select-none`) topped by a theme-aware readability scrim (`bg-[var(--bg-canvas)]/70` in light and dark modes), and apply crisp translucent pill surfaces (`bg-[var(--bg-surface)]/90 backdrop-blur-xs`) to date dividers, system notices, and empty-state copy when a custom background is active. Rely on the existing full-viewport privacy shield in `src/App.tsx` (`z-[100] backdrop-blur-2xl bg-[var(--bg-canvas)]/85`) and additionally hide/blur the background layer when `!isWindowFocused`.
- **Rationale**:
  - Preserves legibility of incoming/outgoing bubbles, muted timestamps, date dividers, system notices, and composer boundaries in both light and dark themes (FR-006) without requiring user-tunable opacity sliders nobody asked for.
  - Guarantees custom backgrounds are completely obscured on window focus loss (`window:focus_changed`, `blur`, `visibilitychange`).
- **Alternatives considered**:
  - *CSS `background-image` on `<main>`*: Rejected — cannot detect image load/verification errors via `onError`, and bleeds under the header/composer instead of scoping cleanly to the message timeline.
  - *User-configurable blur/opacity sliders*: Rejected — out of scope per spec and unnecessary UI complexity.

---

## Decision 4: Authenticated Activity Notices & Atomic RPCs

- **Decision**: Extend `SystemNoticeEnvelope` / `SystemNoticeDto` with three new tagged variants:
  - `ChatBackgroundChanged { is_reset: bool }`
  - `GroupNameChanged { new_name: String }`
  - `GroupAvatarChanged { is_removed: bool }`
  Persist each notice atomically inside the corresponding PostgreSQL `SECURITY DEFINER` RPC alongside the `public.conversations` update:
  - New RPC `public.set_conversation_background(...)`
  - Updated RPC `public.rename_group_conversation(...)` (drop old 2-arg overload, recreate with trailing `DEFAULT NULL` notice params)
  - Updated RPC `public.update_group_avatar(...)` (drop old 2-arg overload, recreate with trailing `DEFAULT NULL` notice params so initial group creation passes `NULL` and skips notice emission)
- **Rationale**:
  - Exact continuation of the existing `set_conversation_disappearing_timer` pattern (`0013_disappearing_messages.sql`): single Postgres transaction guarantees zero orphaned/fake notices on permission failure or network error, and zero silent updates missing a notice.
  - Every notice is a standard E2EE, Ed25519-signed row in `public.messages` with `expires_at = NULL`, so Realtime (`realtime:message_upsert`), pagination, fail-closed verification (`DecryptionStatus::VerificationFailed`), local contact nicknames (`resolveUserDisplayName`), and departed-member display names work automatically.
  - No-op guards in both Rust and SQL suppress duplicate notices when saving an unchanged group name, removing an already-absent group avatar, or resetting an already-default chat background (FR-010).
  - Group rekey consistency: Rust calls `ensure_group_rekeyed_for_send` before encrypting notices or backgrounds so post-leave rekey is completed atomically and removed members cannot decrypt subsequent changes.
  - `canGroupMessages` in `src/lib/timeline.ts` is updated to never visually group system notices with regular messages.
- **Alternatives considered**:
  - *Separate two-step client flow (update conversation, then call `message_send`)*: Rejected — non-atomic; network drop between calls leaves either a missing notice or a spoofable client-side notice.
  - *New `conversation_events` table*: Rejected — duplicates E2EE message transport, Realtime subscription, pagination, and fail-closed verification logic already built for `public.messages`.

---

## Decision 5: Collapsible Left Sidebar Placement, Shortcut & Persistence

- **Decision**:
  - Persist collapsed state in `localStorage` under `bloop:sidebar-collapsed` via `loadSidebarCollapsed()` / `saveSidebarCollapsed()` in `src/lib/preferences.ts`, completely independent of `bloop:sidebar-width`.
  - Render an always-visible sidebar toggle button (`PanelLeftClose` / `PanelLeftOpen`) in the top-left of `Titlebar.tsx` whenever `unlocked === true` (covering both active conversations and the empty no-conversation state), plus a collapse button in `Sidebar.tsx`'s header for discoverability.
  - When collapsed, unmount the `<aside>` and resize separator in `AppShell.tsx` so `<main>` reclaims 100% of horizontal width with no hidden keyboard tab stops, and display an unread indicator badge on the top-left expand button whenever any non-archived conversation has unread messages (real `unread_count > 0` or manually flagged unread).
  - Bind **`Ctrl/Cmd + \`** as the keyboard shortcut (verified zero conflicts — `Ctrl/Cmd + B` is already bound to bold formatting in the composer) and document it in `KEYBOARD_SHORTCUTS` (`src/lib/composer.ts` / `KeyboardShortcutsModal.tsx`). Pressing `/` while collapsed automatically expands the sidebar before focusing the conversation filter.
- **Rationale**:
  - Follows the exact persistence pattern of `bloop:sidebar-width` and `bloop:vault-inspector-open` (zero Rust IPC roundtrips needed for pure client layout state).
  - Placing the expand button in `Titlebar.tsx` guarantees it stays anchored in the top-left workspace bar regardless of whether a conversation is selected, without duplicating controls across `ChatHeader` and the empty-state pane (FR-012, FR-014).
  - `Ctrl/Cmd + \` is the desktop standard (Slack, Notion, Linear, Obsidian) and avoids colliding with `Ctrl/Cmd + B` (composer bold).
- **Alternatives considered**:
  - *Store `sidebar_collapsed` in Rust `preferences.json`*: Rejected — `sidebar_width` and `vault_inspector_open` already live in `localStorage`; splitting width and collapsed state across two stores adds unnecessary IPC churn and divergence risk.
  - *Use `Ctrl/Cmd + B` shortcut*: Rejected — already assigned to bold formatting in `MessageComposer` and `KEYBOARD_SHORTCUTS`.
  - *CSS `width: 0` transition keeping DOM mounted*: Rejected — leaves focusable sidebar controls and the resize separator in the tab order while hidden; conditional unmount is instantaneous (<16 ms, well under SC-004's 150 ms) and accessibility-clean.

---

## Decision 6: Full-Screen Image Viewer Drag-to-Pan & Spoiler Guard

- **Decision**:
  - Add pure clamping helper `clampLightboxPan(offset, zoom, imageWidth, imageHeight, viewportWidth, viewportHeight)` to `src/lib/timeline.ts` so bounds math is unit-tested directly.
  - In `src/components/chat/MediaLightbox.tsx`, track `pan: { x: number; y: number }` and `isDragging: boolean` using Pointer Events (`onPointerDown` / `onPointerMove` / `onPointerUp` / `onPointerCancel` with `setPointerCapture`), `draggable={false}`, and `transform: translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`.
  - Disable CSS transform transition while `isDragging` for 1:1 pointer tracking; show `cursor-grab` when zoomed and `cursor-grabbing` while dragging.
  - Suppress the backdrop `onClick` close handler immediately after a completed drag gesture (moved > 3 px) so releasing the pointer never dismisses the viewer (FR-017).
  - Re-clamp `pan` on zoom changes and `window` `resize` events; reset `pan` to `{ x: 0, y: 0 }` when `zoom <= 1`, on reset (`0` / reset button), on switching items, on spoiler hide, or on close.
  - Guard keyboard zoom (`+`/`-`/`0`) and hide/disable the zoom toolbar while `isLightboxBlurred` is true (closing an existing gap for FR-018).
- **Rationale**:
  - `translate3d` before `scale` keeps pan coordinates in intuitive screen pixels (1 px pointer delta = 1 px image movement) and stays GPU-composited.
  - Pointer capture keeps dragging smooth even when the cursor moves over the dark backdrop or edge of the window, and cleanly separates drag-release from backdrop-click dismissal.
  - Zero external pan/zoom library needed (~70 lines total).
- **Alternatives considered**:
  - *Third-party pan/zoom library (`react-zoom-pan-pinch`)*: Rejected — violates Constitution dependency hygiene and Ponytail simplicity rules for a 70-line bounded pointer handler.
  - *Native overflow scroll container*: Rejected — does not support drag-to-pan cursor ergonomics, breaks centered framing, and conflicts with scroll-wheel zoom.

---

## Decision 7: Group Topic 100-Character Maximum with Legacy Read Compatibility

- **Decision**:
  - Split group topic validation in `src-tauri/src/crypto/aead.rs` into:
    - `MAX_GROUP_TOPIC_CHARS = 100` enforced by `validate_group_topic()` (used on encrypt/create/edit).
    - `MAX_LEGACY_GROUP_TOPIC_CHARS = 160` enforced by `validate_group_topic_for_decrypt()` (used only inside `verify_and_decrypt_group_topic()`).
  - Update `sanitize_and_validate_group_topic_input()` in `src-tauri/src/commands/conversations.rs` to return `"Group topic must be 100 characters or fewer."`.
  - In `src/components/modals/GroupManageDrawer.tsx`, count Unicode characters with `Array.from(groupTopic.trim()).length` (matching Rust `.chars().count()`), show `X/100` in both create and manage modes, avoid UTF-16 HTML `maxLength` mismatches (and allow pre-existing >100-char topics to display intact in the edit field), highlight over-limit counters in red, and reject submission >100 characters with clear inline validation error.
- **Rationale**:
  - Strictly satisfies both FR-019 (100-character max on create and edit, Unicode-consistent after trimming) and FR-020 (previously saved 101–160-character topics continue to decrypt and display without `VerificationFailed`).
  - Avoids UTF-16 surrogate pair discrepancies (e.g., emojis counting as 2 in JS `.length` / HTML `maxLength` vs 1 in Rust `.chars().count()`).
- **Alternatives considered**:
  - *Change `validate_group_topic` everywhere to 100*: Rejected — would break decryption of existing 101–160-char topics, violating FR-020 and SC-006.
  - *Keep HTML `maxLength={100}`*: Rejected — counts UTF-16 code units instead of Unicode scalar values and truncates/mishandles surrogate pairs compared to Rust's `.chars().count()`.
