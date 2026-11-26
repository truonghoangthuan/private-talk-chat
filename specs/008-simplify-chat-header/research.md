# Research: Simplify Chat Header

**Feature**: `008-simplify-chat-header`
**Date**: 2026-11-26

## Decision 1: UI-Only Removal of Fingerprint and Epoch Displays

- **Decision**: Remove channel fingerprint rendering and group epoch text only in the React WebView layer (`src/components/chat/ChatHeader.tsx`, `src/components/chat/MessageTimeline.tsx`, `src/lib/timeline.ts`). Keep `ConversationDto.channel_fingerprint`, `ConversationDto.current_epoch`, `MessageDto.epoch`, all Tauri IPC payloads, and all Rust cryptographic/epoch rotation logic untouched.
- **Rationale**: FR-007 requires zero weakening of end-to-end encryption, group key rotation, signature verification, or fail-closed handling. Keeping backend DTOs intact avoids unnecessary IPC contract churn and preserves all existing Rust crypto tests.
- **Alternatives considered**:
  - Removing `channel_fingerprint` from Rust `ConversationDto` and Tauri IPC: Rejected because it touches Rust/IPC boundaries unnecessarily without security benefit and increases diff surface.

## Decision 2: Delete Dead Density and Plaintext Export Code in the Frontend

- **Decision**: Remove the compact spacing state, `localStorage` read/write helpers (`loadMessageDensityPreference`, `saveMessageDensityPreference`, `getMessageDensityClasses`, `MessageDensityPreference`, `MessageDensityClasses`, `MESSAGE_DENSITY_STORAGE_KEY` in `src/lib/preferences.ts`), and plaintext `.txt` export helpers (`buildConversationExportText`, `buildConversationExportFilename`, `downloadTextFile` in `src/lib/timeline.ts`) along with their props and handlers in `src/App.tsx`, `src/components/chat/ChatHeader.tsx`, `src/components/chat/MessageTimeline.tsx`, and `src/components/chat/MessageBubble.tsx`. Inline the existing standard ("comfortable") spacing classes directly in `MessageBubble.tsx` (`mt-1` / `mt-4 first:mt-0` and `px-3.5 py-2.5`).
- **Rationale**:
  - Satisfies FR-003, FR-004, and FR-005 cleanly.
  - Because `bloop:message-density` is never read again, any user with a previously saved `"compact"` preference automatically renders with standard comfortable spacing without needing a migration step.
  - Deleting plaintext `.txt` export helpers removes an unencrypted plaintext output path, directly aligning with Constitution Principle I (Security-First Architecture) and Principle III (no unencrypted local plaintext files).
  - Avoids dead code and satisfies TypeScript `noUnusedLocals` / `noUnusedParameters` (`strict: true`).
- **Alternatives considered**:
  - Hiding only the buttons in `ChatHeader.tsx` while leaving unused state, props, and helpers in `App.tsx`, `preferences.ts`, and `timeline.ts`: Rejected because it leaves dead code, keeps an orphaned `localStorage` read that would violate FR-004 for returning users who previously enabled compact mode, and leaves unused plaintext export code in the bundle.

## Decision 3: Timeline Grouping Across Epoch Boundaries

- **Decision**: Remove `TimelineEpochMarkerItem` from `TimelineRenderItem` in `src/lib/timeline.ts`, remove `epoch_divider` emission in `buildTimelineItems`, remove the `epoch_divider` render branch in `src/components/chat/MessageTimeline.tsx`, and remove the `current.epoch === prev.epoch` check from `isGroupedWithPrev`.
- **Rationale**: With the `Epoch N • Key rotated` divider removed (FR-008), keeping an invisible grouping break across epochs creates an unexplained visual gap between consecutive same-sender messages sent within 120 seconds. Removing the epoch check from visual grouping makes key rotation seamless in the timeline while `MessageDto.epoch` remains intact for verification and crypto.
- **Alternatives considered**:
  - Keeping `current.epoch === prev.epoch` in `isGroupedWithPrev`: Rejected because it would produce an unexplained vertical gap between messages when no divider is shown.

## Decision 4: Group Subtitle Formatting

- **Decision**: Render the group subtitle as `` `${conversation.members.length} members` `` (removing only `` ` • Epoch ${conversation.current_epoch}` ``).
- **Rationale**: Matches the existing copy pattern in `ChatHeader.tsx` with the minimal change needed to satisfy FR-002 and all edge cases (no trailing `•` separator for 0, 1, or N members).
- **Alternatives considered**:
  - Adding singular/plural branching (`1 member` vs `N members`): Deferred as unnecessary copy change outside the requested removal; can be changed trivially if desired.
