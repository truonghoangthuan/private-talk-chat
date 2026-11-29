# Quickstart Validation Guide: Full-Repository Audit Remediation & Hardening

**Feature**: `012-fix-audit-items`  
**Date**: 2026-11-28

Use this guide after implementation to verify every functional requirement (`FR-001`–`FR-015`) and success criterion (`SC-001`–`SC-008`).

---

## Prerequisites

- Windows 10/11 with Rust toolchain (`cargo`), Node.js (`npm`), and PowerShell (`pwsh`).
- Optional for live transactional PostgreSQL RLS verification: local Supabase CLI (`supabase start`) or Docker/PostgreSQL with migrations `0001`–`0009` applied.
- Reference contracts:
  - [data-model.md](data-model.md)
  - [contracts/tauri-ipc.md](contracts/tauri-ipc.md)
  - [contracts/supabase-schema-and-realtime.md](contracts/supabase-schema-and-realtime.md)

---

## 1. Automated Verification Commands

Run all three core verification suites from the repository root:

```powershell
# 1. Frontend TypeScript strict check + Vite production bundle
npm run build

# 2. Frontend unit & component test suite (Vitest)
npm test

# 3. Rust core, crypto, DPAPI, updater, outbox, search & security test suite
cargo test --manifest-path src-tauri/Cargo.toml
```

Expected outcome: 100% pass with zero TypeScript errors, zero Rust warnings/failures, and zero new entries in `package.json` or `src-tauri/Cargo.toml`.

---

## 2. Live Transactional PostgreSQL RLS Suite (SC-001, SC-003, FR-014)

Apply migrations `0001`–`0009` to a local Supabase/PostgreSQL instance, then execute:

```powershell
./scripts/test-rls.ps1
```

Expected outcome:
- Prints `RLS security tests PASSED.` with exit code `0`.
- Confirms contact-request workflow, direct-chat block rejection (`messages`, `chat-media`, `message_reactions`) with groups unaffected, 5-attempt persistent recovery lockout rejecting a 6th valid-key attempt, atomic password change, and atomic group member key distribution.

---

## 3. End-to-End Manual Desktop Scenarios (Optional Smoke Check)

Launch the desktop app (`npm run tauri dev`) with two isolated profiles (`$env:PRIVATE_TALK_PROFILE='alice'`, `$env:PRIVATE_TALK_PROFILE='bob'`) to spot-check:

1. **Direct-chat block (SC-003)**: In an existing 1-to-1 chat, Bob blocks Alice -> both sides fail closed when sending a message, uploading media, or reacting; Bob receives zero notifications; shared group chat continues working.
2. **Realtime group kick & outbox purge (SC-004)**: Queue an offline message in a group on Bob's client, have Alice (host) kick Bob -> Bob's sidebar drops the group within 2 seconds, active view/drawer closes cleanly, and queued outbox items for that group disappear.
3. **Outbox offline preview & transient recovery (SC-005, SC-007)**: Queue an offline reply and image attachment -> queued bubble shows reply preview and image indicator immediately; restore connectivity or simulate transient blip -> auto-delivers within 15 seconds.
4. **Historical jump continuity (FR-007)**: Jump to a pinned/searched message >50 messages back, send a new live message from the other profile -> historical slice remains intact with a `"Jump to present"` button rather than welding live messages onto old history; clicking `"Jump to present"` loads latest messages cleanly.
5. **Mentions Only persistence (SC-007)**: Set a chat to `Mentions Only`, sign out, sign back in -> chat retains `Mentions Only` in Vault Inspector, Sidebar, and background notification filtering.

---

## 4. Hygiene & Dependency Checks (SC-008)

```powershell
# Confirm mobile icon directories are removed (35 unused mobile icon files)
Test-Path src-tauri/icons/android
Test-Path src-tauri/icons/ios

# Confirm zero new external dependencies were added
git diff -- src-tauri/Cargo.toml package.json
```

Expected outcome: Both `Test-Path` checks return `False`; zero new dependencies in `Cargo.toml` and `package.json`; net dead/duplicated code volume decreases by at least 200 lines.
