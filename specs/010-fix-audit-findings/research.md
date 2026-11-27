# Research & Design Decisions: Audit Remediation & Quality Hardening

**Feature**: `010-fix-audit-findings`
**Date**: 2026-11-27

All technical unknowns were resolved by auditing the existing Rust core (`src-tauri/src/`), PostgreSQL migrations (`supabase/migrations/0001`–`0006`), and React/TypeScript WebView (`src/`). Decisions below follow minimal-change discipline: reuse existing primitives, delete dead code, and introduce no new third-party dependencies.

---

## 1. Locked-Session Sealed Notifications & Realtime Token Continuity (FR-001)

- **Decision**: Intercept `messages` `INSERT` events in `connect_realtime_for_session` (`src-tauri/src/commands/mod.rs`) before calling `fetch_and_decrypt_single_message`. When `session.is_locked` is true and `sender_id != current_user`, skip decryption and `realtime:message_upsert` emission entirely; if the main window is unfocused/hidden and `conversation_id` is not in `session.muted_conversation_ids`, dispatch a sealed notification (`"Bloop"` / `"New encrypted message"`) directly via `dispatch_message_notification`. Update the Realtime `token_provider` to refresh an expiring Supabase JWT even while `is_locked == true` without unwrapping private keys, and start Realtime on `auth_restore_session` when restored in `Locked` state.
- **Rationale**: Currently `fetch_and_decrypt_single_message` calls `ensure_active_session()`, which returns `SESSION_LOCKED` before notification dispatch is ever reached. Using the already-present `postgres_changes` metadata (`conversation_id`, `sender_id`) delivers sealed notifications with zero decryption and zero secret exposure, and keeping the Realtime JWT fresh prevents silent drop-offs during multi-hour locks.
- **Alternatives considered**:
  - *Allowing `fetch_and_decrypt_single_message` while locked*: Rejected; violates Quick Lock zeroization guarantees and Constitution Principle I.
  - *Polling unread counts while locked*: Rejected; adds unnecessary background HTTP traffic when Realtime already delivers `INSERT` metadata.

## 2. Muted Conversation Synchronization Across Sign-In, Unlock & Restore (FR-002)

- **Decision**: Keep `DpapiProtectedSession.muted_conversation_ids` as the Rust-side enforcement source for desktop notifications and taskbar badge counts, and synchronize it immediately whenever an authenticated user becomes active in `src/App.tsx`:
  - On `auth_restore_session` / `auth_unlock_session`: if Rust returns a non-empty `muted_conversation_ids`, persist it to `localStorage`; if Rust returns empty (e.g., fresh `auth_login` where DPAPI initializes `Vec::new()`), load the user's `localStorage` muted IDs and immediately invoke `tauriClient.preferencesUpdate({ mutedConversationIds })`.
  - Reuse the existing `preferences_update` IPC command, which persists into `session.dpapi` and immediately triggers `refresh_taskbar_badge`.
- **Rationale**: Eliminates the sign-in gap where `localStorage` knows a chat is muted but Rust's fresh `DpapiProtectedSession` starts empty, causing notifications and taskbar badge leaks until the user toggles mute again. Zero new IPC commands or DB tables required.
- **Alternatives considered**:
  - *Storing muted conversations in Supabase*: Rejected; leaks per-user conversation mute preferences to the server and adds schema complexity for a local desktop notification preference.

## 3. Quick-Lock Unlock JWT Refresh & Cached Avatar Preservation (FR-003)

- **Decision**:
  1. Update `cached_profile_dto` in `src-tauri/src/commands/auth.rs` to compute `avatar_url: resolve_avatar_url(&restored.avatar_path)` instead of `None`.
  2. In `auth_unlock_session_core`, after unwrapping private keys and clearing `is_locked = false`, refresh the Supabase JWT under `state.refresh_lock` whenever `jwt_is_expiring(&updated.supabase_access_token, 60)` is true or if `get_profile` returns `SupabaseError::AuthRejected`. Persist refreshed tokens into `state.session` and `session.dpapi` before returning so `auth_unlock_session` passes a valid JWT to `connect_realtime_for_session` and `refresh_taskbar_badge`.
  3. On `SupabaseError::NetworkError` (completely offline unlock), preserve the unlocked session and return `cached_profile_dto(&updated)` without logging out or crashing. On `SupabaseError::AuthRejected` from the refresh endpoint itself, clear the session fail-closed and return `AUTH_REJECTED`.
- **Rationale**: Directly fixes both root causes of post-lock avatar loss and stalled Realtime after >1 hour locks while gracefully supporting offline unlock (Edge Case 2).
- **Alternatives considered**:
  - *Re-running full `auth_login_core` on every unlock*: Rejected; breaks offline unlock and unnecessarily forces remote auth when local DPAPI key unwrapping + JWT refresh suffices.

## 4. Offline Banner Copy Honesty (FR-004)

- **Decision**: Update the offline banner in `src/App.tsx` to `"You’re offline. Messages can’t be sent until your connection is back."`.
- **Rationale**: Matches actual runtime behavior (no persistent offline outbox exists) with a single-line copy fix.
- **Alternatives considered**:
  - *Implementing a persistent encrypted offline send queue*: Explicitly out of scope per spec Assumptions.

## 5. Contact Consent Requests, Removal & Fail-Closed Blocking (FR-005, FR-006)

- **Decision**: Preserve `public.contacts` exclusively as the accepted mutual contacts table (ensuring 100% automatic backward compatibility for existing contacts) and add two minimal tables in `supabase/migrations/0007_audit_remediation.sql`:
  - `public.contact_requests (requester_id, recipient_id, created_at)` with `SELECT` RLS limited to `requester_id` or `recipient_id`.
  - `public.blocked_users (blocker_id, blocked_id, created_at)` with `SELECT` RLS limited to `blocker_id`.
  - Enforce all mutations through `SECURITY DEFINER` RPCs: `send_contact_request`, `respond_contact_request`, `remove_contact`, `block_user`, `unblock_user`, plus helper `is_blocked_between(uuid, uuid)`.
  - Revoke/drop legacy `add_mutual_contact(text)` so older/modified clients cannot bypass recipient consent.
  - Handle simultaneous mutual requests atomically inside `send_contact_request`: if the reverse pending request exists, delete it and insert both mutual rows into `public.contacts`.
  - Update `create_conversation_with_keys` and RLS policy `conversation_members_insert_contact_or_self` to check `NOT public.is_blocked_between(...)` alongside accepted `public.contacts` membership. Blocking removes `contacts` and `contact_requests` rows between the pair while leaving existing group memberships/epochs intact.
  - Mirror all rules identically in `LocalLoopbackStore` (`src-tauri/src/supabase/postgrest.rs`) and add `contact_requests` + `contacts` (`*` events) to Realtime subscriptions.
- **Rationale**: Keeping `public.contacts` as accepted-only avoids breaking any existing query or RLS policy while cleanly modeling pending requests and directional blocks with zero ambiguity.
- **Alternatives considered**:
  - *Adding a `status` column to `public.contacts`*: Rejected; requires rewriting every existing query and RLS check referencing `public.contacts`, and complicates directional block ownership (who blocked whom must remain private to the blocker).

## 6. Bulk Read Watermark RPC Beyond 100 Messages (FR-009)

- **Decision**: Add `public.mark_conversation_read_up_to(p_conversation_id uuid, p_up_to_message_id uuid) RETURNS integer` (`SECURITY DEFINER`) in `0007_audit_remediation.sql`, mirroring `mark_all_conversations_read()` from migration `0006`. It verifies authentication, verifies caller membership in `p_conversation_id`, validates that `p_up_to_message_id` belongs to `p_conversation_id` (returning `FORBIDDEN`/`NOT_FOUND` or 0 rows fail-closed otherwise), and performs a single set-based `INSERT INTO public.message_reads ... ON CONFLICT DO NOTHING` for all non-removed messages from other senders with `(created_at, id) <= (cutoff_ts, p_up_to_message_id)`.
- **Rationale**: Replaces downloading 100 encrypted message payloads and client-side diffing in `message_mark_seen_core` with a single O(1)-round-trip server metadata operation that handles arbitrary backlog depth (100, 250, 10,000+ unread messages).
- **Alternatives considered**:
  - *Paginating `list_messages` in a Rust loop*: Rejected; downloads ciphertexts unnecessarily and takes multiple round-trips proportional to unread count.

## 7. Batched Conversation Previews & Group Participant Credentials (FR-010)

- **Decision**:
  1. Add `public.get_latest_messages_for_user() RETURNS SETOF public.messages` (`SECURITY DEFINER`) using `SELECT DISTINCT ON (m.conversation_id) m.* FROM public.messages m INNER JOIN public.conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = auth.uid() ORDER BY m.conversation_id, m.created_at DESC, m.id DESC` (backed by existing `idx_messages_conversation_created`). Replace the per-conversation `buffer_unordered(8)` loop in `conversation_list_core` with a single RPC call.
  2. Replace the serial per-member `get_profile` loops in `conversation_create_group_core`, `rotate_epoch_and_remove`, and `ensure_group_rekeyed_for_send` with the already-existing `get_profiles_cached(state, token, &ids)` helper.
- **Rationale**: Drops 50 sidebar preview requests to 1 and drops 50–100 sequential group member credential fetches to 1–2 chunked batch requests using existing infrastructure.
- **Alternatives considered**:
  - *Denormalizing `latest_message_id` onto `public.conversations`*: Rejected; requires maintaining extra trigger logic on message insert/delete when `DISTINCT ON` already uses the composite `(conversation_id, created_at DESC)` index cleanly for typical user conversation counts.

## 8. Timeline Scrolling, Reaction Picker, Modals & State Deduplication (FR-007, FR-008, FR-011–FR-016)

- **Decision**:
  - **Manual unread clearing (FR-007)**: Route keyboard adjacent-chat (`Alt+Up/Down`), next-unread (`Alt+Shift+Up/Down`), `MessageToastStack` clicks, and post-unlock pending conversation opens through `handleSelectConversation` / `handleSelectConversationRef.current`.
  - **Group Settings drawer (FR-008)**: Guard `onAddMember`, `onRemoveMember`, and `onLeaveGroup` with `busy` lock + `try/catch/finally` displaying `extractErrorMessage(err)`; reset drawer state on `[conversation?.id, conversation?.name, mode]` change.
  - **Reaction picker (FR-011)**: Render picker as an `absolute z-30` popover anchored above/adjacent to the bubble (zero flow height, zero vertical layout shift) with document `mousedown` outside-click and `Escape` dismissal.
  - **Edited label & 24h clock (FR-012)**: Always show `"Edited"` when `message.is_edited` regardless of `isGroupedWithNext`; route seen-receipt tooltips and `PinnedMessagesView` timestamps through `use24Hour`-aware `Intl.DateTimeFormat` helpers in `src/lib/formatting.ts`.
  - **Shared media expand (FR-013)**: Add `showAllMedia` toggle in `VaultInspector` (reset on conversation change) whenever `mediaMessages.length > 12`.
  - **Accessible non-stacking modals (FR-014)**: Replace competing booleans (`profileOpen`, `shortcutsHelpOpen`, `quickSwitcherOpen`, `groupDrawerMode`) in `App.tsx` with a single `activeModal` union state; add `role="dialog"`, `aria-modal="true"`, `aria-labelledby` to `KeyboardShortcutsModal` and `aria-modal="true"` to `QuickSwitcherModal`.
  - **Unified session purge, version & error extraction (FR-015)**: Route all lock/sign-out flows through `purgeSessionUiState` (invoking `resetOnLogout` to cancel pending scroll timers); remove stale `"0.4.4"` fallback in `App.tsx` and `"0.3.0"` in `e2e/mocks/tauri-core.ts` in favor of `__APP_VERSION__`; standardize all 6 ad-hoc error extractors on `extractErrorMessage`; remove no-op `handleActivateMessagesTab` / `onActivateMessagesTab`.
  - **Pinned ordering, 300+ message scroll & pending rekey UI (FR-016)**:
    - Lift `pinnedConversationIds` state and toggle callback into `App.tsx` (matching `mutedConversationIds`) so Sidebar, Quick Switcher, and keyboard navigation share one live state source.
    - Add CSS `content-visibility: auto; contain-intrinsic-size: auto 72px;` on timeline message rows (`src/styles/globals.css` / `MessageBubble.tsx`) plus `useMemo` for Vault Inspector `mediaMessages`. This leverages WebView2's native Chromium layout/paint skipping for offscreen messages with zero new dependencies while preserving `document.getElementById("msg-...")` jump-to-message and browser search highlight behavior.
    - Render a subtle pending key-rotation indicator inside `VaultInspector`'s `Channel Safety Seal` section whenever `conversation.is_group && conversation.needs_rekey`.
- **Rationale**: Solves every UI/UX, accessibility, and performance finding with minimal diff and zero external library bloat.
- **Alternatives considered**:
  - *Adding `@tanstack/react-virtual` for `MessageTimeline`*: Rejected under Ponytail & Constitution simplicity gate — variable-height bubbles with images/videos, inline edit textareas, and `document.getElementById("msg-...")` jump-to-message require complex height measurement workarounds, whereas native Chromium `content-visibility: auto` achieves smooth 300+ message scrolling in WebView2 with 2 lines of CSS and zero dependency risk.
