# Quickstart Validation Guide: Audit Security, Reliability & Lean Remediation

**Feature**: `006-audit-security-reliability-fixes`  
**Date**: 2026-11-23  
**Spec**: [spec.md](spec.md) | **Plan**: [plan.md](plan.md)

Use this guide after implementation to verify every remediated finding end-to-end.

---

## 1. Prerequisites

- Windows 10/11 (64-bit) with Rust toolchain (`1.85+`), Node.js (`22+`), and npm.
- Optional (for live-DB RLS security tests): Docker Desktop + Supabase CLI (`supabase start`).

---

## 2. Offline Automated Verification Gate (Always Runnable)

Run all three default verification commands from repository root:

```powershell
# 1. Frontend TypeScript strict check + production bundle
npm run build

# 2. Frontend unit tests (Vitest)
npm test

# 3. Rust crypto, DPAPI, updater, cache, mock-HTTP PostgREST, mock-WS Realtime, and session race tests
cargo test --manifest-path src-tauri/Cargo.toml
```

Expected outcomes:
- Zero TypeScript or Rust compiler warnings/errors.
- All Vitest tests pass (including consolidated `localStorage` preference helpers and split modules).
- All Rust tests pass, including new regression tests:
  - `media_cache_tests`: 75-item insert sequence verifies exact `total_bytes` accounting with zero drift.
  - `postgrest_http_tests`: verifies `before` cursor uses `Z` UTC encoding, `message_reads` uses `message_id=in.(...)`, and `profile_key_backups` / `rename_group_conversation` / `get_unread_counts` endpoints match [contracts/supabase-schema-and-realtime.md](contracts/supabase-schema-and-realtime.md).
  - `realtime_protocol_tests`: verifies `presence_state` hydration, `phx_join`/`phx_leave` on `realtime:room:<cid>`, typing broadcast delivery, `access_token` refresh push, and automatic reconnect after forced close.
  - `group_epoch_rotation_tests`: verifies self-leave sets `needs_rekey` without leaver-generated key, first remaining sender rotates epoch atomically, concurrent senders converge, and removed/outsider leave calls fail closed.
  - `conversation_creation_tests`: verifies simultaneous DM start never poisons the losing client's DPAPI epoch key cache.
  - `auth_refresh_tests`: verifies in-flight operations finishing after `auth_logout` never resurrect `session.dpapi` and never overwrite a newer rotated refresh token.
  - `updater_security_tests`: verifies missing pubkey fails closed (`UPDATE_NOT_CONFIGURED`), zero-key signature fails closed, slow chunked download (>30s simulated) succeeds, and stalled chunk times out cleanly.

---

## 3. Live PostgreSQL / Supabase RLS Security Suite (FR-001, FR-002, FR-003, FR-005, FR-006, FR-014)

With local Supabase running:

```powershell
supabase start
supabase db reset
.\scripts\test-rls.ps1
```

Expected outcomes (all adversarial assertions MUST pass):
1. User B querying `public.profiles` and `public.profile_key_backups` receives zero rows of User A's `wrapped_priv_keys` / `kdf_salt`, while User A reads their own row.
2. Outsider / removed User C calling `remove_or_leave_group_member` fails with `NOT_A_MEMBER`.
3. Non-host User B sending `UPDATE public.conversations SET host_id = ..., current_epoch = 1` is rejected by RLS; calling `rename_group_conversation` succeeds for `name` only.
4. After User B self-leaves Group G, `needs_rekey = true`, direct `INSERT INTO public.messages` under the old epoch is rejected by RLS, and `rotate_group_epoch_key` by a remaining member advances `current_epoch` and re-enables sends (rejecting non-member recipients).
5. User C calling `create_conversation_with_keys` with Alice and Bob's pair key cannot probe or squat Alice and Bob's direct conversation.
6. With >1,500 rows in `public.message_reads`, `get_unread_counts()` returns exact unread counts.

---

## 4. Manual Desktop Smoke Checks (Two Isolated Profiles)

```powershell
# Terminal 1
$env:PRIVATE_TALK_PROFILE="alice"; npm run tauri dev

# Terminal 2
$env:PRIVATE_TALK_PROFILE="bob"; npm run tauri dev -- -- --no-watch
```

Verify interactively:
1. **History Pagination**: In a chat with >50 messages, click "Load earlier messages" twice; older pages prepend cleanly with zero duplicates.
2. **Native Attachment Save & Copy**: Click Download on a decrypted image/video -> Windows "Save As" dialog opens with sanitized filename and saves cleanly. Click Copy Image -> paste into Paint/Word succeeds.
3. **Presence & Typing**: Start Bob while Alice is already signed in -> Alice appears online immediately; typing on Alice displays typing indicator on Bob in <1s.
4. **Logout Isolation**: Alice drafts text in composer, receives unread badge `(1) Bloop`, clicks Sign Out -> title resets to `Bloop`, Bob signs in on the same window -> zero leftover drafts, toasts, or conversations from Alice.
5. **Authentic Fingerprints**: Inspect Identity fingerprint in Profile Settings and Channel fingerprint in Chat Header -> both display 64-bit `XXXX • XXXX • XXXX • XXXX` digests derived from real keys.
6. **Dependency & Lean Audit**: Verify `package.json` omits `@radix-ui/*` and `@tauri-apps/plugin-notification`, and `src-tauri/Cargo.toml` omits `rand` and `reqwest` `multipart`.
