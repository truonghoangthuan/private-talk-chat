# Phase 1 Data Model: Daily Chat Speed, Smoothness & Micro-Detail UI/UX Refinement

**Branch**: `020-refine-chat-ui-speed` | **Date**: 2026-12-11 | **Spec**: [spec.md](spec.md)

> **Storage & Boundary Summary**: Zero PostgreSQL schema changes, zero Rust DPAPI struct changes, and zero Tauri IPC DTO changes. All entities below operate strictly inside the WebView presentation and session-scoped RAM cache layer (`src/`), preserving every Constitution v1.0.0 security boundary.

---

## 1. Semantic Visual Token Set (`src/styles/globals.css`)

Theme-adaptive CSS custom properties governing color, contrast, multi-tier borders, elevation, and focus indicators across `:root` (Light — "Zahoo Daylight") and `.dark` (Dark — "Zahoo Vault Night").

| Token | Light Mode (`:root`) | Dark Mode (`.dark`) | Purpose & Verified Contrast |
|-------|----------------------|---------------------|-----------------------------|
| `--bg-canvas` | `#F5F4F9` | `#0B0C14` | Primary timeline & app backdrop |
| `--bg-surface` | `#FFFFFF` | `#121420` | Titlebar, sidebar, chat header, composer, modal card base |
| `--bg-surface-elevated` | `#FAF9FD` | `#191C2C` | Floating popovers, context menus, hover action pills, profile card |
| `--bg-bubble` | `#6D28D9` | `#5B21B6` | Outgoing own message bubble (`#FFFFFF` text: `7.56:1` light, `9.35:1` dark) |
| `--bg-bubble-peer` | `#EFEFF6` | `#171A29` | Incoming peer message bubble (`--text-primary`: `16.0:1` light, `14.5:1` dark) |
| `--bg-hover` | `rgba(17, 19, 34, 0.06)` | `rgba(244, 245, 250, 0.07)` | Standard hover fill on rows and ghost buttons |
| `--bg-hover-strong` | `rgba(17, 19, 34, 0.11)` | `rgba(244, 245, 250, 0.12)` | Active press / emphasized hover fill |
| `--accent-primary` | `#6D28D9` | `#7C3AED` | Primary buttons, unread badges, active indicators (`#FFFFFF` text: `7.56:1` / `5.70:1`) |
| `--accent-primary-hover` | `#5B21B6` | `#6D28D9` | Primary button hover fill |
| `--accent-text` | `#5B21B6` | `#C4B5FD` | Accent text, `@mentions`, links, active icon tint (`>= 7.8:1` light, `>= 8.4:1` dark) |
| `--text-primary` | `#111322` | `#F4F5FA` | Primary body & heading text (`>= 14.1:1`) |
| `--text-secondary` | `#333A52` | `#C5CAE0` | Secondary labels, historical banners, subheadings (`>= 9.3:1`) |
| `--text-muted` | `#525B76` | `#949BB8` | Timestamps, previews, helper copy, placeholders (`>= 6.1:1` light, `>= 5.6:1` dark) |
| `--status-online` | `#10B981` | `#10B981` | Online presence indicator dot |
| `--status-online-text` | `#047857` | `#34D399` | Readable `"E2EE"`, `"Online"`, `"typing..."` text (`>= 4.89:1` light, `>= 8.7:1` dark) |
| `--status-warning` | `#D97706` | `#F59E0B` | Warning / mention border & badge accent |
| `--status-warning-text` | `#B45309` | `#FBBF24` | Readable `"Draft:"`, timer, executable warning text (`>= 5.00:1` light, `>= 9.1:1` dark) |
| `--status-alert` | `#DC2626` | `#DC2626` | Destructive button background (`#FFFFFF` text: `4.83:1`) |
| `--status-alert-text` | `#B91C1C` | `#F87171` | Destructive text & inline error notices (`>= 6.4:1` light, `>= 5.6:1` dark) |
| `--border-subtle` / `--border-hairline` | `rgba(17, 19, 34, 0.08)` | `rgba(244, 245, 250, 0.08)` | Tier 1: Passive structural layout dividers |
| `--border-default` | `rgba(17, 19, 34, 0.15)` | `rgba(244, 245, 250, 0.14)` | Tier 2: Cards, message bubbles, chips, banners |
| `--border-control` | `#8B93AC` | `#5A6280` | Tier 2b: Interactive inputs, selects, outlined buttons (`>= 3.10:1` boundary contrast) |
| `--border-elevated` | `rgba(17, 19, 34, 0.14)` | `rgba(244, 245, 250, 0.18)` | Tier 3: Floating action pills, context menus, popovers, modals |
| `--shadow-elevated` | `0 10px 28px -6px rgba(17,19,34,0.14), 0 2px 6px -1px rgba(17,19,34,0.07)` | `0 14px 34px -6px rgba(0,0,0,0.58), 0 3px 10px -2px rgba(0,0,0,0.38)` | Layered depth for floating surfaces |
| `--focus-ring` | `#7C3AED` | `#A78BFA` | `2px` `:focus-visible` keyboard ring (`>= 5.1:1` contrast) |

**Validation Invariants**:
- Zero components may reference undefined CSS custom properties.
- Readable text elements MUST maintain `>= 4.5:1` contrast against their effective surface in both themes; interactive input/outlined-button borders MUST maintain `>= 3.0:1` contrast.

---

## 2. Grouped Message Cluster Geometry (`src/lib/timeline.ts`)

Derived presentation state computed deterministically per `TimelineMessageItem` during `buildTimelineItems(...)`.

```ts
export type BubbleClusterPosition = "single" | "top" | "middle" | "bottom";
```

### Grouping Eligibility Rules (`canGroupMessages(prev, curr, unreadDividerMessageId)`)
Two adjacent timeline messages `prev` and `curr` group together if and only if ALL hold:
1. `prev.sender_id === curr.sender_id`
2. `prev.epoch === curr.epoch` (breaks across group key rotation boundaries)
3. `prev.status === "verified" && !prev.is_removed && curr.status === "verified" && !curr.is_removed`
4. `!prev.system_notice && !curr.system_notice`
5. `localCalendarDayKey(prev.created_at) === localCalendarDayKey(curr.created_at)` (breaks across date dividers)
6. `Math.abs(Date.parse(curr.created_at) - Date.parse(prev.created_at)) <= 120_000` (2-minute burst window)
7. `curr.id !== unreadDividerMessageId` (breaks across `"New messages"` unread divider)

### State Mapping & Corner Radii
- `!isGroupedWithPrev && !isGroupedWithNext` → `"single"`: `rounded-2xl` (all 4 corners `16px`)
- `!isGroupedWithPrev && isGroupedWithNext` → `"top"`: outer corners `16px`, sender-side bottom corner softened to `6px` (`rounded-2xl rounded-br-md` if `isOwn`, `rounded-2xl rounded-bl-md` if peer)
- `isGroupedWithPrev && isGroupedWithNext` → `"middle"`: outer corners `16px`, sender-side top & bottom corners softened to `6px` (`rounded-2xl rounded-tr-md rounded-br-md` if `isOwn`, `rounded-2xl rounded-tl-md rounded-bl-md` if peer)
- `isGroupedWithPrev && !isGroupedWithNext` → `"bottom"`: outer corners `16px`, sender-side top corner softened to `6px` (`rounded-2xl rounded-tr-md` if `isOwn`, `rounded-2xl rounded-tl-md` if peer)

---

## 3. Prewarmed Conversation Snapshot (`src/hooks/useConversationMessages.ts`)

Reuses `ConversationViewSnapshot` inside the session-scoped, RAM-only `ConversationViewCache` (`MAX_CACHED_CONVERSATIONS = 15`, `MAX_CACHED_MESSAGES_PER_CONVERSATION = 50`).

### Lifecycle & Security State Transitions
1. **Idle** → **Dwell Armed**: User hovers or focuses an unvisited `SidebarRow` (`conversationId !== selectedConversationId`, `!cache.peek(conversationId)`). Starts a `150 ms` timer.
2. **Dwell Armed** → **Cancelled**: Pointer leaves or focus blurs before `150 ms`. Timer cleared; `0` IPC calls made.
3. **Dwell Armed** → **Prewarming (Single-Flight)**: `150 ms` elapses while unlocked, online, and `prewarmInFlight === null`. Captures `epochAtStart = cacheEpochRef.current` and invokes `tauriClient.messageLoadInitial(conversationId, 50)`.
4. **Prewarming** → **Cached**: IPC resolves; if `cacheEpochRef.current === epochAtStart`, user is still unlocked, conversation is still in `conversationsRef.current`, and `selectedConvRef.current !== conversationId`, stores bounded snapshot (`<= 50` verified messages + `pinnedMessages` + `hasMoreHistory`) in `ConversationViewCache`.
5. **Any State** → **Purged**: On Quick Lock, idle/OS auto-lock, sign-out (`cacheEpochRef.current += 1; viewCache.clear()`), group departure (`viewCache.evict(cid)`), or disappearing-message expiry (`viewCache.evictExpired(cid, messageIds)`), pending timers cancel and in-memory snapshots are immediately dropped. Never written to `localStorage`, `IndexedDB`, or disk.

---

## 4. Non-Destructive Failed-Send Recovery State (`src/components/chat/MessageComposer.tsx`)

Transient in-memory state held inside `MessageComposer` (cleared on conversation switch, lock, or sign-out):

```ts
export interface FailedSendRecoveryState {
  rejectedText: string;
  errorMessage: string;
}
```

### Transition Rules
1. **Submit**: `MessageComposer` captures `submittedText`, clears `text` (`""`) and composer UI synchronously (`< 30 ms`), and calls `onSend(...)` asynchronously.
2. **Success or Network-Offline Fallback**: `onSend` either commits the message or queues it into the DPAPI outbox on `NETWORK_ERROR`; recovery state remains `null`.
3. **Non-Network Rejection + Empty Composer**: If `latestTextRef.current.trim().length === 0`, `submittedText` is restored directly into `text` and `error` displays `errorMessage`.
4. **Non-Network Rejection + Active Newer Draft**: If `latestTextRef.current.trim().length > 0`, active `text` is untouched and `FailedSendRecoveryState` renders an alert banner with **Restore** (appends `rejectedText` safely) and **Copy** (copies `rejectedText` to clipboard) plus **Dismiss**.

---

## 5. Composer Formatting Toolbar Preference (`src/lib/preferences.ts`)

Non-sensitive UI layout preference stored alongside `bloop:sidebar-collapsed` and `bloop:vault-inspector-open`:

- **Storage Key**: `"bloop:composer-formatting-open"`
- **Values**: `"true"` (expanded) | `"false"` or absent (collapsed — **default**)
- **Helpers**: `loadComposerFormattingOpen(): boolean` (returns `false` by default) and `saveComposerFormattingOpen(open: boolean): void`
