# Quickstart Validation Guide: Simplify Chat Header

**Feature**: `008-simplify-chat-header`
**Date**: 2026-11-26

## Prerequisites

- Node.js / npm dependencies installed (`npm install`)
- Rust toolchain installed (for verifying zero backend/crypto regressions)

## Automated Verification

Run the frontend unit tests, TypeScript + Vite production build, and Rust test suite from the repository root:

```powershell
npm test
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
```

### Expected Outcomes

1. `npm test` passes:
   - `src/components/chat/ChatHeader.test.tsx` verifies:
     - Channel fingerprint text is absent even when `conversation.channel_fingerprint` is populated (both direct and group chats).
     - Group subtitle renders `${count} members` with no `• Epoch` suffix (including 0, 1, and multiple members).
     - Direct subtitle renders `Online` / `Offline` unchanged.
     - Compact spacing and Export conversation buttons are absent.
     - E2EE badge, Search button, Messages/Pinned tabs, and Group Settings button (groups only) remain present.
   - `src/components/chat/MessageTimeline.test.tsx` and `src/lib/ui-polish.test.ts` verify:
     - Multi-epoch message lists emit zero `epoch_divider` items and render no `Epoch N • Key rotated` divider.
     - Message bubbles use standard comfortable spacing (`mt-1` / `mt-4 first:mt-0`, `px-3.5 py-2.5`).
2. `npm run build` passes with zero TypeScript (`strict`, `noUnusedLocals`, `noUnusedParameters`) or Vite bundling errors.
3. `cargo test --manifest-path src-tauri/Cargo.toml` passes with zero regressions in crypto, DPAPI, or group epoch rotation tests.

## Manual Desktop Verification (Optional)

Launch the desktop app with `npm run tauri dev` and verify:

1. **Direct chat**: Header shows avatar + status dot, title, `E2EE` badge, `Online`/`Offline`, Search, and Messages/Pinned tabs. No hex channel fingerprint, no compact toggle, no export button.
2. **Group chat**: Header shows group title, `E2EE` badge, `N members` (no `• Epoch N`), Search, Messages/Pinned tabs, and `Group Settings`.
3. **Key rotation**: Add or remove a group member to trigger epoch rotation, send a message, and confirm no `Epoch N • Key rotated` divider appears in the timeline and messages decrypt normally.
4. **Legacy compact preference**: If `localStorage.setItem("bloop:message-density", "compact")` is set before reload, messages still render with standard comfortable spacing.

See [ui-chat-header-contract.md](./contracts/ui-chat-header-contract.md) and [data-model.md](./data-model.md) for full component and state details.
