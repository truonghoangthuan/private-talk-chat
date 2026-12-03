# Implementation Plan: Everyday Chat Boosters

**Branch**: `015-everyday-chat-boosters` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/015-everyday-chat-boosters/spec.md`

---

## Summary

Deliver 5 daily-use chat enhancements (`FR-001` through `FR-016`) across Bloop's existing Tauri v2 + React 19 + Rust + Supabase Windows desktop architecture with **zero** new Rust crates, **zero** new npm packages, one surgical SQL RPC migration (`0012_note_to_self.sql`), two focused Tauri IPC commands (`conversation_open_note_to_self`, `contact_nickname_set`), and full compliance with the Bloop Constitution (v1.0.0):

1. **Inline `:emoji:` Shortcode Autocomplete (US1 / FR-001..FR-003)**: Add code-context-aware `:query` detection (`>= 2` chars after start/whitespace) and `applyEmojiShortcodeSelection` in `src/lib/composer.ts`, prefix-first + recents-aware `searchEmojiShortcodes` (top 8) over the existing offline `OFFLINE_EMOJI_CATALOG` in `src/lib/emoji-catalog.ts`, and keyboard-navigable popup handling (`ArrowUp`/`ArrowDown`/`Enter`/`Tab`/`Escape`) inside `MessageComposer.tsx` (mutually exclusive with `@mention`). Zero Rust/IPC changes.
2. **Inline Spoiler Text `||text||` (US2 / FR-004..FR-006)**: Keep `||...||` inside the existing signed `EncryptedMessageEnvelope.text` (preserving edit/forward automatically). Share one deterministic code-excluding spoiler grammar across `src-tauri/src/commands/spoiler.rs` (`mask_spoilers`) and `src/lib/formatting.ts` (`maskSpoilersInText` + spoiler token segment), add a `Spoiler` button to `MessageComposer`'s formatting toolbar, render interactive `<button data-no-dblclick-reply="true">` spoiler chips in `FormattedMessageText.tsx` that reset synchronously via `spoilerResetVersion` on window focus loss, session lock, or conversation switch, and mask spoilers as `[Spoiler]` across all 6 secondary surfaces (sidebar preview, reply quotes, pinned banner, search snippets + shared links, saved bookmarks, in-app toasts & OS notifications).
3. **Unread `@` Mention & Direct Reply Jump Navigation (US3 / FR-007..FR-009)**: Compute chronologically ordered `unread_attention_message_ids: Vec<String>` client-side in Rust (`conversation_list_core`) exclusively for conversations with `effective_unread > 0` and `!is_self` by scanning bounded unread pages (up to 500 messages), decrypting with cached epoch keys (fail closed), and checking `@username`/`@all` + same-conversation parent reply ownership. Expose `unread_attention_message_ids` on `ConversationDto`, maintain incrementally on live `realtime:message_upsert` events, show a sidebar `@` badge, and render a floating `@` jump pill in `MessageTimeline.tsx` that reuses `scrollToMessage` (`message_list_around`) and clears items via `IntersectionObserver`, jump activation, or `Mark all as read`.
4. **Personal `Note to Self` Encrypted Space (US4 / FR-010..FR-012)**: Extend `public.create_conversation_with_keys` (`supabase/migrations/0012_note_to_self.sql`) and `LocalLoopbackStore` to accept a 1-member non-group conversation with canonical unique `direct_pair_key = "<caller_id>:<caller_id>"` wrapped exclusively for the caller's own keys; add `conversation_open_note_to_self` IPC + `ConversationDto.is_self`; suppress typing broadcasts (`typing_set_status`), unread badges, notifications, sounds, and multi-party actions; add 1-click entry points in Sidebar, Contacts tab, and Quick Switcher (`Ctrl+K`).
5. **Private Local Contact Nicknames (US5 / FR-013..FR-016)**: Persist per-user, per-profile nicknames strictly locally in Windows DPAPI-encrypted `%LOCALAPPDATA%\PrivateTalk\<profile>\nicknames-<user_id>.dpapi` (`src-tauri/src/platform/dpapi.rs`, zeroized on lock/logout/`Drop`, never transmitted to Supabase); expose `contact_nicknames` in unlocked `SessionRestoreDto` (empty when locked) and `contact_nickname_set` IPC emitting `preferences:contact_nicknames_updated`; apply local nickname lookup in Rust OS notifications (`realtime.rs`) and across all React surfaces via one `resolveUserDisplayName` helper + one shared `ContactNicknameModal` accessible from Contacts, Direct Chat header, and Group Member lists, while ensuring `@mention` autocomplete matches nicknames and always inserts canonical `@username`.

---

## Technical Context

**Language/Version**: Rust 2021 (stable toolchain, Tauri v2 backend) + TypeScript 5.7 (`strict: true`, React 19, Vite 6)

**Primary Dependencies**:
- Rust (`src-tauri/Cargo.toml`): `tauri = "2"`, `tokio`, `reqwest = "0.12"`, `chacha20poly1305`, `x25519-dalek`, `ed25519-dalek`, `hkdf`, `sha2`, `zeroize`, `chrono`, `uuid`, `windows = "0.58"` (**0 new crates**)
- Frontend (`package.json`): `react`, `react-dom`, `@tauri-apps/api`, `lucide-react`, Tailwind CSS v4 (**0 new npm packages**)

**Storage**:
- Remote: Supabase PostgreSQL (`supabase/migrations/0012_note_to_self.sql` updating `public.create_conversation_with_keys` only — 0 new tables, 0 new columns; matching `LocalLoopbackStore` parity).
- Local Windows (DPAPI): `%LOCALAPPDATA%\PrivateTalk\<profile>\nicknames-<user_id>.dpapi` (Windows `CryptProtectData`/`CryptUnprotectData` with `CRYPTPROTECT_UI_FORBIDDEN`, atomic temp-file swap, zeroized in memory on lock/logout/`Drop`). Existing `session.dpapi` and `preferences.json` formats remain backward-compatible.
- RAM-only (`Zeroizing`, cleared on Lock/Sign Out): `DpapiProtectedSession.contact_nicknames`, `SearchIndex` (spoilers masked prior to snippet/URL extraction).

**Testing**:
- Rust: `cargo test --manifest-path src-tauri/Cargo.toml` (unit + integration + dedicated adversarial security suite `src-tauri/tests/everyday_chat_boosters_security.rs`)
- Frontend: `npm test` (`vitest run` across `src/**/*.test.{ts,tsx}`) + `npm run build` (`tsc && vite build`)

**Target Platform**: Windows 10 (1903+) & Windows 11 desktop (`x86_64-pc-windows-msvc`), WebView2, standard non-admin user accounts

**Project Type**: Tauri v2 Windows desktop application (`src/` React WebView + `src-tauri/` Rust core + `supabase/migrations/` SQL)

**Performance Goals**:
- `:emoji:` shortcode autocomplete renders within `< 50 ms` locally (`< 1 ms` typical over 255 offline entries, SC-001).
- Revealed spoilers re-mask within `< 100 ms` on focus loss, lock, or conversation switch (`< 16 ms` synchronous render reset, SC-002).
- Unread `@` jump navigation reaches any mention/reply across 100+ unread messages in 1 click per item using bounded unread scans and `message_list_around` (SC-003).
- `Note to Self` opens and sends encrypted messages/files in `< 3 s` from Sidebar, Contacts, or Quick Switcher (SC-004).
- Setting/clearing a local contact nickname updates all visible UI surfaces within `< 100 ms` (`< 16 ms` single React render, zero refetches, SC-005).

**Constraints**:
- Zero server plaintext for messages, spoilers, `@mention`/reply attention classification, `Note to Self` payloads, and local contact nicknames.
- Zero network transmission of local contact nicknames; strict per-user + `PRIVATE_TALK_PROFILE` DPAPI isolation.
- Fail-closed behavior on AEAD/Ed25519 failures, tampered DPAPI nickname files, invalid `reply_to_message_id` references, and disallowed multi-party RPCs on `Note to Self`.
- Zero-leakage errors and logs (`tracing`, `AppError`, `SupabaseError`); full focus-loss privacy blur preserved.

**Scale/Scope**: Single-user Windows desktop client supporting 50+ conversations, 100-member groups, 255 offline catalog emojis, up to 500-message bounded unread attention scan per unread conversation, and 1–64 character local nicknames.

---

## Constitution Check

*GATE: Evaluated before Phase 0 research and re-verified after Phase 1 design.*

| Constitution Principle | Pre-Design Gate | Post-Design Verification |
| --- | --- | --- |
| **I. Security-First Architecture** | PASS | `0012_note_to_self.sql` restricts 1-member creation exclusively to `dedup_member_ids = [caller_id]` with unique `direct_pair_key = "<caller_id>:<caller_id>"`; group/block RPCs reject `Note to Self`. Spoilers mask deterministically across all 6 secondary preview surfaces in both Rust and TS, and auto-hide on focus loss/lock/switch. Nicknames never leave the device and never enter `@mention` message text. |
| **II. Mandatory End-to-End Message Encryption** | PASS | `Note to Self` encrypts and signs all messages, attachments, and link previews exclusively for the user's own X25519/Ed25519 keys. `||spoiler||` travels strictly inside `EncryptedMessageEnvelope.text`. Unread `@` mention/reply scanning operates solely on client-decrypted verified envelopes (zero server plaintext or mention metadata). |
| **III. Windows-Native Data Protection & Isolation** | PASS | Local contact nicknames persist exclusively in Windows DPAPI-protected `%LOCALAPPDATA%\PrivateTalk\<profile>\nicknames-<user_id>.dpapi`, respecting `PRIVATE_TALK_PROFILE` and user boundaries, with zero unencrypted temp files and explicit `Zeroize` cleanup on lock/logout/`Drop`. |
| **IV. Zero-Leakage Observability & Fail-Closed Behavior** | PASS | Zero spoiler text, message plaintexts, or local nicknames logged in `tracing`, `AppError`, or `SupabaseError`. Unverified (`VerificationFailed`) and removed messages are excluded from `@` badges/jump pill and never expose spoiler text. Tampered or foreign-user DPAPI nickname files fail closed without leaking data. |
| **V. Test-First Verification & Security Gates** | PASS | Dedicated adversarial Rust test suite (`src-tauri/tests/everyday_chat_boosters_security.rs`) verifies unauthorized/duplicate `Note to Self` rejection, group-action fail-closed rejection on `Note to Self`, DPAPI nickname tamper/cross-user/cross-profile isolation and zero-network invariants, spoiler masking across previews/bookmarks/search/notifications, and fail-closed unread `@` attention filtering; Vitest suites verify `:emoji:` autocomplete, spoiler parser/reset, `@` jump pill, `Note to Self` UI gating, and nickname resolution/`@mention` canonical insertion. |
| **Windows Constraints & Dependency Hygiene** | PASS | **0 new Rust crates**, **0 new npm packages**, zero CSP relaxations (`tauri.conf.json` unchanged), zero new Tauri capability permissions (`capabilities/default.json` unchanged), `PRIVATE_TALK_PROFILE` isolation preserved. |

**Gate Result**: **PASS** (zero violations).

---

## Project Structure

### Documentation (this feature)

```text
specs/015-everyday-chat-boosters/
├── plan.md                                      # This file (/speckit-plan output)
├── research.md                                  # Phase 0 architectural & threat decisions
├── data-model.md                                # Phase 1 transient, DTO, DPAPI & SQL entities
├── quickstart.md                                # Phase 1 end-to-end validation guide
├── contracts/
│   ├── tauri-ipc.md                             # New/modified IPC commands, DTOs & events
│   └── supabase-schema-and-realtime.md          # Migration 0012, loopback parity & Realtime rules
└── tasks.md                                     # Phase 2 output (/speckit-tasks — not created here)
```

### Source Code (repository root)

```text
supabase/migrations/
└── 0012_note_to_self.sql                        # Allow 1-member self conv in create_conversation_with_keys

src-tauri/
├── src/
│   ├── lib.rs                                   # Register conversation_open_note_to_self, contact_nickname_set
│   ├── platform/
│   │   └── dpapi.rs                             # DpapiProtectedNicknames, save/load nicknames-<uid>.dpapi, Session.contact_nicknames + Drop zeroize
│   ├── state/
│   │   └── search_index.rs                      # Mask spoilers before snippet slicing & shared URL extraction
│   ├── supabase/
│   │   └── postgrest/
│   │       └── conversations.rs                 # LocalLoopbackStore 1-member self conv parity
│   └── commands/
│       ├── mod.rs                               # Expose spoiler helper + is_self_conversation helper
│       ├── spoiler.rs                           # Pure mask_spoilers(text) matching frontend grammar + unit tests
│       ├── dto.rs                               # ConversationDto.{is_self, unread_attention_message_ids}, SessionRestoreDto.contact_nicknames
│       ├── auth.rs                              # Load/hydrate DPAPI nicknames on login/register/restore/unlock; zeroize on lock/logout
│       ├── contacts.rs                          # contact_nickname_set command (validate, DPAPI persist, local event, zero network)
│       ├── conversations.rs                     # conversation_open_note_to_self, bounded unread attention scan, mask latest_preview
│       ├── realtime.rs                          # Mask spoiler in OS notifications + resolve sender_display via contact_nicknames
│       └── messages/
│           ├── mod.rs                           # Mask spoiler in reply previews; suppress typing_set_status on is_self
│           └── bookmarks.rs                     # Mask spoiler in bookmark previews (write+read); "Note to Self" title
└── tests/
    └── everyday_chat_boosters_security.rs       # Adversarial security & fail-closed test suite (Constitution Principle V)

src/
├── lib/
│   ├── types.ts                                 # ConversationDto.{is_self, unread_attention_message_ids}, SessionRestoreDto.contact_nicknames
│   ├── tauri-client.ts                          # conversationOpenNoteToSelf, contactNicknameSet, onContactNicknamesUpdated
│   ├── emoji-catalog.ts                         # searchEmojiShortcodes(query, recentEmojis, limit = 8)
│   ├── composer.ts                              # isCursorInsideCodeContext, detectEmojiShortcodeQuery, applyEmojiShortcodeSelection, "spoiler" toolbar style, nickname-aware filterMentionCandidates
│   ├── formatting.ts                            # maskSpoilersInText, spoiler segment parser (code-safe, pre-linkify)
│   ├── conversations.ts                         # resolveUserDisplayName, is_self title/filter/preview masking, unread attention helpers
│   ├── reactions.ts                             # Optional nickname resolution in formatReactionTooltip
│   └── *.test.ts                                # Unit tests for shortcodes, spoilers, attention helpers, nicknames
├── hooks/
│   ├── useConversationMessages.ts               # Unread attention queue coordination with scrollToMessage & viewed clearance
│   └── useRealtimeEvents.ts                     # Incremental unread_attention_message_ids updates, masked toast previews, nickname labels
├── components/
│   ├── chat/
│   │   ├── MessageComposer.tsx                  # Inline :emoji: popup, Spoiler toolbar button, masked reply banner, nickname-aware @mentions
│   │   ├── FormattedMessageText.tsx             # Interactive SpoilerSpan button with synchronous spoilerResetVersion re-masking
│   │   ├── MessageBubble.tsx                    # Pass spoilerResetVersion, masked reply quotes, resolved nicknames
│   │   ├── MessageTimeline.tsx                  # Floating @ jump pill + IntersectionObserver viewed clearance
│   │   ├── PinnedMessageBanner.tsx              # Masked spoiler preview + resolved nickname
│   │   ├── PinnedMessagesView.tsx               # Pass spoilerResetVersion + resolved nicknames
│   │   ├── ChatHeader.tsx                       # Note to Self presentation; direct-chat nickname edit trigger + original name tooltip
│   │   ├── TypingIndicator.tsx                  # Resolved nicknames
│   │   └── VaultInspector.tsx                   # Hide Alerts for is_self; member list nickname edit triggers + resolved nicknames
│   ├── layout/
│   │   └── Sidebar.tsx                          # Sidebar @ badge, Note to Self entry (sidebar + contacts), masked previews, contact nickname edit & display
│   └── modals/
│       ├── ContactNicknameModal.tsx             # Single reusable modal for setting/clearing local nicknames (1-64 chars)
│       ├── QuickSwitcherModal.tsx               # Always-available Note to Self entry, masked previews/snippets, nickname search & display
│       ├── ForwardMessageModal.tsx              # Note to Self title & nickname display
│       ├── GroupManageDrawer.tsx                # Group member nickname edit triggers & nickname search/display
│       └── ProfileModal.tsx                     # Resolved nickname alongside original name/@username where relevant
└── App.tsx                                      # contactNicknames state, spoilerResetVersion, handleOpenNoteToSelf, suppress self typing, wire props
```

**Structure Decision**: Reuse Bloop's existing three-layer desktop layout (`src/` React WebView, `src-tauri/` Rust core, `supabase/migrations/` SQL) with only two tiny focused new source files (`src-tauri/src/commands/spoiler.rs` for shared Rust spoiler masking and `src/components/modals/ContactNicknameModal.tsx` to avoid duplicating nickname-edit forms across 3 UI surfaces), plus one new SQL migration and one new Rust adversarial test file.

---

## Complexity Tracking

No Constitution violations or unjustified complexity introduced. All five features reuse existing cryptographic primitives, IPC patterns, pagination/jump mechanisms, and storage boundaries with zero new dependencies.
