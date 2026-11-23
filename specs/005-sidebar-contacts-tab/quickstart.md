# Quickstart Validation Guide: Sidebar Contacts Tab

**Feature**: `005-sidebar-contacts-tab`  
**Date**: 2026-11-22

Use these commands and scenarios to verify the Sidebar Contacts Tab end-to-end after implementation. See [contracts/sidebar-ui.md](./contracts/sidebar-ui.md) and [data-model.md](./data-model.md) for the exact component and ordering specifications.

## Prerequisites

- Node.js / npm dependencies installed (`npm install`)
- Playwright browsers installed (already configured via `playwright.config.ts`)
- Rust toolchain available for full workspace regression check

## Automated Verification Commands

```powershell
# 1. Frontend TypeScript strict check + Vite production bundle
npm run build

# 2. Frontend unit tests (includes sortContactsForSidebar)
npm test

# 3. End-to-end UI tests (includes sidebar-contacts.spec.ts + existing specs)
npm run test:e2e

# 4. Rust regression check (confirms no backend/security regressions)
cargo test --manifest-path src-tauri/Cargo.toml
```

## End-to-End Validation Scenarios

### Scenario 1: Default Tab & Removal of Horizontal Strip (US1, SC-001, SC-003)
1. Launch app (`npm run tauri dev` or Playwright mock server) and sign in with an account having 3+ contacts.
2. Confirm **Conversations** tab is active (`aria-selected="true"`) and no horizontal contact strip appears above the conversation list.
3. Confirm the **Contacts** tab displays the exact count (`Contacts (N)`).
4. Click **Contacts** tab and confirm all mutual contacts render in a vertical list with avatar/initials, online dot, display name, and `@username`.
5. Resize sidebar down to minimum width (`220px`) and verify `scrollWidth <= clientWidth` (zero horizontal scrollbar) with long names/usernames truncated via ellipsis.

### Scenario 2: Online-First Alphabetical Ordering (FR-005)
1. Open the **Contacts** tab with a mix of online and offline contacts.
2. Confirm all online contacts appear above all offline contacts, and each group is sorted alphabetically by display name (case-insensitive).

### Scenario 3: Start Direct Chat & Error Handling (US2, SC-002)
1. From the **Contacts** tab, click any contact row.
2. Confirm the direct conversation opens in the main chat stage and the sidebar switches back to **Conversations** with that conversation highlighted.
3. Trigger a simulated start-chat failure and confirm the sidebar stays on **Contacts** and displays an inline error message.
4. Confirm clicking a second contact while a start-chat request is in flight is prevented.

### Scenario 4: Add Mutual Contact & Empty State (US3, FR-009, FR-010)
1. Confirm the "Exact username..." input is not shown on the **Conversations** tab and appears exclusively inside the **Contacts** tab.
2. With 0 contacts, confirm the Contacts tab renders an empty-state prompt guiding the user to add a contact by exact username.
3. Submit an unknown username and confirm an inline error appears without blocking retry.
4. Submit a valid exact username and confirm the input clears, the tab count increments, and the new contact appears in sorted order.

### Scenario 5: Cross-Cutting Edge Cases & Regression Checks (FR-011, FR-012, FR-013, SC-004)
1. With unread conversations present, switch to the **Contacts** tab and confirm the **Conversations** tab displays the unread count badge.
2. Focus the active tab and press `ArrowRight` / `ArrowLeft` / `Home` / `End` to confirm keyboard tab switching.
3. While on the **Contacts** tab, press `/` (outside any input) and confirm the sidebar switches to **Conversations** and focuses `#sidebar-conversation-filter`.
4. While on the **Contacts** tab, blur the window and confirm the full-viewport privacy blur obscures the sidebar.
5. Sign out (or switch accounts) and sign back in; confirm the sidebar resets to the **Conversations** tab.
6. Confirm existing conversation filter, unread-only filter, mark-all-as-read, pin, mute, mark-as-unread, and create-group actions work without regression.
