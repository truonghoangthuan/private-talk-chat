# Quickstart Validation Guide: Audit Remediation (`021-remediate-audit-findings`)

**Date**: 2026-12-11 | **Plan**: [plan.md](plan.md) | **Spec**: [spec.md](spec.md)

---

## 1. Prerequisites

- Windows 10/11 (`x86_64-pc-windows-msvc`)
- Node.js 22+ and `npm`
- Rust stable toolchain (`cargo`)
- Optional for live PostgreSQL RLS verification: local Supabase PostgreSQL instance (`scripts/test-rls.ps1`)
- Optional for installer upgrade verification: NSIS + `npm run tauri build`

---

## 2. Automated Verification Commands

Run all gates after implementation edits:

```powershell
# 1. Frontend type-checking (app + e2e/scripts via tsconfig.tools.json) and Vite build
npm run build

# 2. Frontend unit & mounted hook/component tests (must run with zero raw source-string tests)
npm test

# 3. Rust crypto, storage path, refresh race, Unicode snippet, rekey, expiry, presence, pagination & outbox tests
cargo test --manifest-path src-tauri/Cargo.toml

# 4. Live PostgreSQL RLS & RPC security suite (covering migrations 0001..0016)
./scripts/test-rls.ps1
```

---

## 3. End-to-End Validation Matrix (SC-001 through SC-010)

| Outcome | Validation Scenario | Expected Result |
| --- | --- | --- |
| **SC-001** | Run `cargo test` adversarial tests (traversal storage paths, low-order X25519 keys) + `./scripts/test-rls.ps1` (direct `conversation_members`/`conversation_member_keys` inserts, former-member re-add, blocked/needs_rekey/immutable `messages` updates, `anon`/third-party helper RPC calls). | 100% of adversarial probes fail closed (`42501` / `VerificationFailed`); former-member re-add succeeds cleanly. |
| **SC-002** | Inspect `.github/workflows/release.yml`; validate workflow dispatch tag input with `$(...)` or quotes. | Untrusted inputs bind via `env:` only; tag regex rejects invalid tag without shell interpolation or signing-key exposure. |
| **SC-003** | Run Rust session-refresh race tests (`restore` + concurrent `ensure_active_session` + mid-refresh `lock` / `logout` / `user_switch`). | Single refresh updates RAM + `session.dpapi`; locked sessions never leak zeroed keys or resurrect private keys onto disk; rejected User A refresh leaves User B intact. |
| **SC-004** | Send and edit messages containing bare domains (`https://example.com`) and redirecting URLs; verify decryption across sender and peer. | Exact message URL preserved in signed `LinkPreviewDto`; `verify_and_decrypt_message` returns `Verified` on edit and peer receipt. |
| **SC-005** | Search index query on `40+` repeated `İ` prefix; trigger group leave/kick with queued outbox; trigger `session:locked` with `status = "unauthenticated"`. | Zero snippet panic/mutex poison; `outbox:updated` delivers `{ items: [...] }` cleanly without UI crash; unauthenticated session routes to `<AuthScreen />`. |
| **SC-006** | Simulate presence status/note edits and multi-device partial disconnect; hold locked realtime connection past token expiry; send `messages` `DELETE` lacking `conversation_id`. | Peer stays Online until last `phx_ref` leaves; locked WS refreshes `access_token` and reconnects on errors; local caches/UI evict by `message_id`. |
| **SC-007** | Open `<Titlebar />`, drawers, modals, `ContextMenu`, reaction picker, and `MediaLightbox`, then unfocus window; open `PinnedMessagesView` with unverified/removed/expired/file pins. | Blur covers 100% of viewport (`z-[200]`), hides titlebar unread count, closes popovers; blocked pins show warning; file attachments render safe file card. |
| **SC-008** | Paginate >1,000 rows (`reads`, `reactions`, `poll_votes`, `members`, `epoch_keys`, `contacts`); cancel queued item #2 during item #1 upload and interrupt after item #1 delivery. | All rows retrieved via `Range` pagination; cancelled item #2 never sends; delivered item #1 never re-sends on restart. |
| **SC-009** | Install legacy `Bloop` NSIS build (with custom-profile `Run` entry), then run `Zahoo` upgrade installer. | `%LOCALAPPDATA%\Bloop`, legacy shortcuts, and `Bloop` uninstall key removed; `Zahoo` single install remains; `%LOCALAPPDATA%\PrivateTalk` preserved. |
| **SC-010** | Inspect `.github/workflows/release.yml`, `git ls-files`, `package.json`, `Cargo.toml`, `src-tauri/icons/`. | `npm test` in release workflow; `.agents/` & `.pr-screenshots/` untracked (~47 MB removed); unused deps/targets/15 icons gone; all suites pass. |
