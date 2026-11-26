# Data Model: Simplify Chat Header

**Feature**: `008-simplify-chat-header`
**Date**: 2026-11-26

## Scope

No backend, database, DPAPI, or Tauri IPC data models change. All changes are restricted to frontend TypeScript view-model types and local browser preference keys.

## Unchanged Backend / IPC DTOs (`src/lib/types.ts`)

- `ConversationDto`: Retains `current_epoch: number` and `channel_fingerprint: string | null` unchanged to preserve IPC compatibility and underlying E2EE/key-rotation behavior (FR-007).
- `MessageDto`: Retains `epoch: number` unchanged.

## Modified Frontend View Models

### `TimelineRenderItem` (`src/lib/timeline.ts`)

- **Removed variant**: `TimelineEpochMarkerItem` (`kind: "epoch_divider"`, `id`, `epoch`, `label`).
- **Retained variants**:
  - `TimelineMessageItem`: `{ kind: "message"; message: MessageDto; isGroupedWithPrev: boolean }`
  - `TimelineUnreadDividerItem`: `{ kind: "unread_divider"; id: string }`
- **Grouping rule**: `isGroupedWithPrev` is true when `prev !== null`, `current.sender_id === prev.sender_id`, both messages have `status === "verified"` and `!is_removed`, and timestamps are within `120_000` ms. Epoch differences no longer emit a divider or split visual grouping.

## Removed Frontend Types & Client Preferences

### Message Density Preference (`src/lib/preferences.ts`)

- **Removed types**: `MessageDensityPreference`, `MessageDensityClasses`.
- **Removed storage key**: `bloop:message-density` (no longer read or written; any legacy value in `localStorage` is ignored, guaranteeing standard comfortable spacing per FR-004).
- **Removed functions**: `loadMessageDensityPreference`, `saveMessageDensityPreference`, `getMessageDensityClasses`.

### Conversation Plaintext Export (`src/lib/timeline.ts`)

- **Removed functions**: `buildConversationExportText`, `buildConversationExportFilename`, `downloadTextFile`.
