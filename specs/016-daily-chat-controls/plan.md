# Implementation Plan: Daily Chat Controls & Privacy Polish

**Branch**: `016-daily-chat-controls` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/016-daily-chat-controls/spec.md`

---

## Summary

Deliver 5 focused daily-chat and privacy features (`FR-001` through `FR-015`) across Bloop's existing Tauri v2 + React 19 + Rust + Supabase Windows desktop architecture with **zero** new Rust crates, **zero** new npm packages, one surgical SQL migration (`0013_disappearing_messages.sql`), three focused Tauri IPC commands (`conversation_set_disappearing_timer`, `conversation_quick_emoji_set`, `quick_reactions_set`), two new IPC events (`realtime:messages_expired`, `preferences:emoji_preferences_updated`), and strict compliance with Bloop Constitution v1.0.0:

1. **Filtered Local Message Search (US1 / FR-001..FR-003)**: Extend the strictly RAM-only `SearchIndex` (`src-tauri/src/state/search_index.rs`) to store `sender_username`, `attachment_is_spoiler`, and `expires_at`, and parse `from:<sender|me>`, `has:file|media|link`, and local calendar date predicates (`on:`, `after:`, `before:` in `YYYY-MM-DD`) inside `search_messages` without changing its IPC call signature. Match `from:` against username, original display name, and the active user's DPAPI `contact_nicknames`. Mirror a pure query parser/chip composer in `src/lib/search-filters.ts` powering quick filter chips in both `MessageSearchBar.tsx` (`Ctrl+F`) and `QuickSwitcherModal.tsx` (`Ctrl+K`), forwarding only `free_text` for inline `<mark>` highlighting.
2. **Per-Chat Disappearing Messages (US2 / FR-004..FR-006)**: Add `disappearing_ttl_seconds` (`NULL | 3600 | 86400 | 604800`), `disappearing_updated_by`, `disappearing_updated_at` on `public.conversations`, `expires_at` (immutable via `BEFORE UPDATE` trigger) on `public.messages`, RLS read wall (`expires_at IS NULL OR expires_at > now()`), insert deadline enforcement, atomic `set_conversation_disappearing_timer` RPC (host-only in groups, member-allowed in DMs and `Note to Self`, posting a persistent Ed25519-signed `SystemNoticeEnvelope::DisappearingTimerChanged` message), and `purge_expired_messages` RPC (hard-deleting expired rows with `ON DELETE CASCADE` on pins/reactions/polls/reads and returning `media_object_path` for `chat-media` storage deletion). Cryptographically bind whole-second UTC `expires_at` inside `EncryptedMessageEnvelope` (fail closed on mismatch with `row.expires_at`), mirror every rule in `LocalLoopbackStore`, evict locally in `lib.rs`'s existing 2-second loop + unlock/load + `privatetalk-media://`, and emit `realtime:messages_expired`.
3. **Quote-Selected-Text Reply (US3 / FR-007..FR-009)**: Add authenticated `reply_quote_text: Option<String>` (`1..=300` trimmed chars, requiring `reply_to_message_id`) and `reply_to_expires_at: Option<DateTime<Utc>>` inside `EncryptedMessageEnvelope` plus `OutboxEntry` (zeroized on `Drop`). Surface floating + context-menu `"Quote & Reply"` in `MessageBubble.tsx` only for non-empty single-bubble selections on verified, non-removed messages (blocking masked spoilers and masking revealed spoiler spans as `[Spoiler]`). Clear `quoted_text` in `resolve_reply_preview` whenever the parent is `Removed`, `Expired`, or `VerificationFailed`.
4. **Spoiler Media Attachments (US4 / FR-010..FR-012)**: Add authenticated `is_spoiler: bool` to `AttachmentMetadata` (validated fail-closed in `verify_and_decrypt_message` exclusively for inline image/video MIME types), propagate through `OutboxEntry`, `MediaAttachmentDto`, `SharedMediaItemDto`, `MessageReplyPreviewDto`, `SavedBookmarkEntry`, and `message_forward_core`. Add per-item `"Spoiler"` toggle on staged inline media in `MessageComposer.tsx`, render heavy blur + `"Spoiler · Click to view"` + `"Hide"` in `MediaViewer.tsx` (timeline, pinned view, and lightbox) and blurred thumbnails in `VaultInspector.tsx`, synchronously resetting via `spoilerResetVersion` on window focus loss, session lock, conversation switch, or lightbox step (pausing videos on re-blur), and mask all 6 secondary surfaces as `[Spoiler photo]` / `[Spoiler video]`.
5. **Custom Quick-Send Emoji & Custom Hover Reaction Bar (US5 / FR-013..FR-014)**: Persist per-user `quick_send_emojis: HashMap<Uuid, String>` and `quick_reaction_emojis: Vec<String>` (6 unique slots) strictly locally in Windows DPAPI-protected `%LOCALAPPDATA%\PrivateTalk\<profile>\emoji-prefs-<user_id>.dpapi` (`DpapiProtectedEmojiPreferences`, zeroized on `Drop`/lock/logout, zero network transmission). Validate all emojis against `crate::crypto::emoji_catalog::is_valid_reaction_emoji`, expose `conversation_quick_emoji_set` and `quick_reactions_set` emitting `preferences:emoji_preferences_updated`, hydrate into unlocked `SessionRestoreDto` (empty when locked), wire right-click/Vault Inspector quick-send emoji picker in `MessageComposer.tsx` / `VaultInspector.tsx`, and add a 6-slot swap-on-duplicate customizer + reset control in `ProfileModal.tsx` and `MessageBubble.tsx`.

---

## Technical Context

**Language/Version**: Rust 2021 (stable toolchain, Tauri v2 backend) + TypeScript 5.7 (`strict: true`, `noUnusedLocals`, `noUnusedParameters`, React 19, Vite 6)

**Primary Dependencies**:
- Rust (`src-tauri/Cargo.toml`): `tauri = "2"`, `tokio`, `reqwest = "0.12"`, `chacha20poly1305`, `x25519-dalek`, `ed25519-dalek`, `hkdf`, `sha2`, `zeroize`, `chrono`, `uuid`, `windows = "0.58"` (**0 new crates**)
- Frontend (`package.json`): `react`, `react-dom`, `@tauri-apps/api`, `lucide-react`, Tailwind CSS v4 (**0 new npm packages**)

**Storage**:
- Remote: Supabase PostgreSQL (`supabase/migrations/0013_disappearing_messages.sql` adding disappearing-timer columns on `conversations`, immutable `expires_at` on `messages`, RLS updates, and `set_conversation_disappearing_timer` + `purge_expired_messages` `SECURITY DEFINER` RPCs; full `LocalLoopbackStore` parity).
- Local Windows (DPAPI): `%LOCALAPPDATA%\PrivateTalk\<profile>\emoji-prefs-<user_id>.dpapi` (Windows `CryptProtectData`/`CryptUnprotectData` with `CRYPTPROTECT_UI_FORBIDDEN`, atomic temp-file swap, zeroized on lock/logout/`Drop`). Existing `session.dpapi`, `nicknames-<uid>.dpapi`, and `preferences.json` stay backward-compatible via `#[serde(default)]`.
- RAM-only (`Zeroizing`, cleared on Lock/Sign Out): `SearchIndex`, `DecryptedMediaCache`, `MediaDescriptorCache`, `DpapiProtectedSession.{quick_send_emojis, quick_reaction_emojis}`.

**Testing**:
- Rust: `cargo test --manifest-path src-tauri/Cargo.toml` (unit + integration + dedicated adversarial security suite `src-tauri/tests/daily_chat_controls_security.rs`)
- Frontend: `npm test` (`vitest run` across `src/**/*.test.{ts,tsx}`) + `npm run build` (`tsc && vite build`)

**Target Platform**: Windows 10 (1903+) & Windows 11 desktop (`x86_64-pc-windows-msvc`), WebView2, standard non-admin user accounts

**Project Type**: Tauri v2 Windows desktop application (`src/` React WebView + `src-tauri/` Rust core + `supabase/migrations/` SQL)

**Performance Goals**:
- Filtered local search across 2,000+ decrypted messages completes in `< 1 s` (`< 10 ms` in-memory scan after hydration, SC-001).
- Disappearing messages purge within `<= 60 s` of expiration (local eviction in `<= 2 s`, remote sweep `<= 30 s`, immediate on unlock/open, SC-002).
- `"Quote & Reply"` activates in 1 click (`< 2 s`, SC-004).
- Spoiler media re-blurs within `< 100 ms` on window focus loss, lock, or conversation switch (`< 16 ms` synchronous render reset, SC-005).
- Custom quick-send / hover reaction updates apply offline in `< 5 s` (`< 50 ms` DPAPI save + UI render, SC-006).

**Constraints**:
- Zero server plaintext for search queries/filters, quoted reply excerpts, disappearing-timer change notices, spoiler-media flags, and custom quick emojis.
- Fail closed on AEAD/Ed25519 failures, `env.expires_at != row.expires_at`, unauthorized non-host group timer updates, malformed `reply_quote_text` / `is_spoiler` on non-media files, cross-conversation replies, expired media requests, and foreign-user/tampered DPAPI emoji files.
- Zero unencrypted temporary files on disk for decrypted spoiler media (`privatetalk-media://` RAM-only with `Cache-Control: no-store`).
- Zero-leakage errors and logs; full focus-loss privacy blur preserved.

**Scale/Scope**: Single-user Windows desktop client supporting 50+ conversations, 100-member groups, 10,000 RAM-indexed messages (32 MiB cap), 64-entry / 150 MiB RAM media cache, 255 offline catalog emojis, 300-char quote excerpts, and up to 500 per-conversation quick-send emoji overrides.

---

## Constitution Check

*GATE: Evaluated before Phase 0 research and re-verified after Phase 1 design.*

| Constitution Principle | Pre-Design Gate | Post-Design Verification |
| --- | --- | --- |
| **I. Security-First Architecture** | PASS | Disappearing timer updates enforce host-only authorization in groups and member/block checks in `set_conversation_disappearing_timer` RPC + `LocalLoopbackStore`. `messages_select_member` RLS and client checks refuse expired reads; `messages_prevent_expires_at_change` blocks edit-time deadline extension. Spoiler media defaults obscured everywhere and auto-reblurs on focus loss/lock/switch. |
| **II. Mandatory End-to-End Message Encryption** | PASS | `expires_at`, `reply_quote_text`, `reply_to_expires_at`, `AttachmentMetadata.is_spoiler`, and `SystemNoticeEnvelope::DisappearingTimerChanged` are all sealed inside ChaCha20-Poly1305 + Ed25519 `EncryptedMessageEnvelope`. Search filtering runs 100% locally on RAM-decrypted messages; zero filter tokens or plaintext ever reach Supabase. |
| **III. Windows-Native Data Protection & Isolation** | PASS | Custom quick emojis persist exclusively in Windows DPAPI-protected `%LOCALAPPDATA%\PrivateTalk\<profile>\emoji-prefs-<user_id>.dpapi` with `CRYPTPROTECT_UI_FORBIDDEN`, per-user/per-profile isolation, `Drop` zeroization, and zero network transmission. Decrypted spoiler media stays strictly in `DecryptedMediaCache` (`Zeroizing<Vec<u8>>`) with zero temp files. |
| **IV. Zero-Leakage Observability & Fail-Closed Behavior** | PASS | Zero search terms, filter tokens, quoted excerpts, spoiler filenames, or expiring plaintexts logged in `tracing`, `AppError`, or `SupabaseError`. Mismatched `env.expires_at != row.expires_at`, `is_spoiler` on non-media files, invalid `reply_quote_text`, tampered DPAPI files, and expired media fetches all fail closed. Removed/expired parent messages clear `quoted_text` (`text: None, quoted_text: None`). |
| **V. Test-First Verification & Security Gates** | PASS | Dedicated adversarial Rust test suite (`src-tauri/tests/daily_chat_controls_security.rs`) covers tampered `expires_at` stripping/extension, non-host group timer rejection, expired message/media/bookmark/search/pin purge (including post-unlock), `is_spoiler` on non-media fail-closed rejection, cross-conversation/removed/expired `reply_quote_text` fail-closed rejection, spoiler-quote masking, DPAPI emoji tamper/cross-user/cross-profile isolation, and zero-network local search filters. Vitest suites cover filter parser/chips, quote selection sanitizer, spoiler media blur/reset, timer UI gating, and custom emoji controls. |
| **Windows Constraints & Dependency Hygiene** | PASS | **0 new Rust crates**, **0 new npm packages**, zero CSP changes (`tauri.conf.json` unchanged), zero new Tauri capability permissions (`capabilities/default.json` unchanged), `PRIVATE_TALK_PROFILE` preserved. |

**Gate Result**: **PASS** (zero violations).

---

## Project Structure

### Documentation (this feature)

```text
specs/016-daily-chat-controls/
├── plan.md                                      # This file (/speckit-plan output)
├── research.md                                  # Phase 0 architectural & threat decisions
├── data-model.md                                # Phase 1 envelopes, SQL, DPAPI, caches & transitions
├── quickstart.md                                # Phase 1 end-to-end validation guide
├── contracts/
│   ├── tauri-ipc.md                             # New/modified IPC commands, DTOs & events
│   └── supabase-schema-and-realtime.md          # Migration 0013, RLS, RPCs, loopback & Realtime
├── checklists/
│   └── requirements.md                          # Spec quality checklist (16/16 passed)
└── tasks.md                                     # Phase 2 output (/speckit-tasks — not created here)
```

### Source Code (repository root)

```text
supabase/migrations/
└── 0013_disappearing_messages.sql               # conversations timer cols, messages.expires_at, immutability trigger, RLS, RPCs

specs/001-private-talk-chat/contracts/
├── tauri-ipc.md                                 # Sync new/modified IPC commands, DTOs & events per AGENTS.md
└── supabase-schema-and-realtime.md              # Sync migration 0013 contract per AGENTS.md

src-tauri/
├── src/
│   ├── lib.rs                                   # Register 3 new commands; 2s loop local/remote expiry sweep; media protocol expires_at gate
│   ├── crypto/
│   │   └── aead.rs                              # AttachmentMetadata.is_spoiler, SystemNoticeEnvelope, EncryptedMessageEnvelope.{expires_at, reply_quote_text, reply_to_expires_at, system_notice}, DecryptionStatus::Expired + fail-closed validators
│   ├── platform/
│   │   └── dpapi.rs                             # DpapiProtectedEmojiPreferences, save/load emoji-prefs-<uid>.dpapi, OutboxEntry & SavedBookmarkEntry extensions, Drop zeroization
│   ├── state/
│   │   ├── media_cache.rs                       # expires_at on MediaDescriptor & MediaCacheEntry + evict_expired helper
│   │   └── search_index.rs                      # ParsedSearchQuery (from:/has:/on:/after:/before:), sender_username/is_spoiler/expires_at indexing, spoiler media snippet masking, evict_expired
│   ├── supabase/
│   │   ├── mod.rs                               # ConversationRow & MessageRow disappearing fields
│   │   └── postgrest/
│   │       ├── mod.rs                           # RemoteConversationDto & RemoteMessageDto field wiring
│   │       ├── conversations.rs                 # rpc_set_conversation_disappearing_timer + LocalLoopbackStore parity
│   │       └── messages.rs                      # expires_at insert/filter/immutability + rpc_purge_expired_messages + LocalLoopbackStore parity
│   └── commands/
│       ├── dto.rs                               # SystemNoticeDto, EmojiPreferencesDto, extended Conversation/Message/Reply/Attachment/SharedMedia/Outbox/Search/SessionRestore DTOs
│       ├── auth.rs                              # Hydrate DPAPI emoji prefs + run expired-message purge on login/restore/unlock; zeroize on lock/logout
│       ├── preferences.rs                       # conversation_quick_emoji_set, quick_reactions_set commands + local event emission
│       ├── conversations.rs                     # conversation_set_disappearing_timer, expose disappearing_ttl_seconds, spoiler-media preview masking
│       ├── outbox.rs                            # Propagate reply_quote_text & attachment_is_spoiler through enqueue/batch/flush
│       ├── realtime.rs                          # Handle messages DELETE -> realtime:messages_expired, reconcile_expired_messages, mask spoiler media in OS notifications
│       └── messages/
│           ├── mod.rs                           # Authenticated expires_at binding & edit preservation, reply_quote_text validation & spoiler masking, resolve_reply_preview Expired/quoted_text, message_forward spoiler preservation
│           ├── media.rs                         # build_attachment_dto is_spoiler, load_verified_media_bytes expiry fail-closed gate
│           ├── bookmarks.rs                     # Spoiler media masked bookmark names, expires_at tracking & expired bookmark pruning
│           └── search.rs                        # Pass nicknames/user_id/now into SearchIndex::search, hydrate sender_username/is_spoiler/expires_at
└── tests/
    └── daily_chat_controls_security.rs          # Adversarial security & fail-closed test suite (Constitution Principle V)

src/
├── lib/
│   ├── types.ts                                 # Sync all new/extended DTOs & DecryptionStatus ("expired")
│   ├── tauri-client.ts                          # conversationSetDisappearingTimer, conversationQuickEmojiSet, quickReactionsSet, extended messageSend/outbox, onMessagesExpired, onEmojiPreferencesUpdated
│   ├── search-filters.ts                        # Pure typed search filter parser, chip toggle builder, freeText extractor & date helpers (+ search-filters.test.ts)
│   ├── reactions.ts                             # 6-slot DEFAULT_QUICK_REACTION_EMOJIS, swap-on-duplicate helper (+ reactions.test.ts)
│   ├── composer.ts                              # StagedAttachmentItem.isSpoiler, quote selection sanitizer/truncator (300 chars + spoiler masking)
│   ├── formatting.ts                            # formatDisappearingTimerLabel, formatRemainingExpiryLabel, spoiler media preview label helper
│   └── conversations.ts                         # Disappearing timer badge & spoiler-media preview helpers
├── hooks/
│   ├── useConversationMessages.ts               # Handle realtime:messages_expired eviction + parent reply degradation + replyQuoteText/isSpoiler send wiring
│   └── useRealtimeEvents.ts                     # Subscribe to realtime:messages_expired & preferences:emoji_preferences_updated; mask spoiler media in toasts
├── components/
│   ├── chat/
│   │   ├── MessageSearchBar.tsx                 # Quick filter chip bar (From, File, Media, Link, Date), invalid filter hint, pass freeText only for <mark>
│   │   ├── ChatHeader.tsx                       # Persistent disappearing timer badge (e.g. 1h / 24h / 7d)
│   │   ├── MessageComposer.tsx                  # Per-item Spoiler toggle on staged images/videos, quoted excerpt in reply banner, per-chat quick-send emoji + right-click picker/reset
│   │   ├── MessageBubble.tsx                    # System notice pill, remaining expiry tooltip, single-bubble "Quote & Reply" selection pill + context item, quoted reply rendering & Expired state, customizable 6 hover reactions
│   │   ├── MediaViewer.tsx                      # Spoiler heavy blur overlay + "Spoiler · Click to view" + "Hide" + video pause + spoilerResetVersion / lightbox-step reset
│   │   ├── PinnedMessageBanner.tsx              # Mask spoiler media preview ([Spoiler photo] / [Spoiler video])
│   │   ├── PinnedMessagesView.tsx               # Pass isSpoiler + spoilerResetVersion to MediaViewer
│   │   └── VaultInspector.tsx                   # Disappearing timer selector (host-only in groups), blurred spoiler thumbnails, per-chat quick-send emoji row
│   ├── layout/
│   │   └── Sidebar.tsx                          # Persistent disappearing timer badge on rows, masked spoiler media previews & bookmarks
│   └── modals/
│       ├── QuickSwitcherModal.tsx               # Quick filter chip bar in global Messages search + invalid filter hint
│       └── ProfileModal.tsx                     # 6-slot Quick Reactions customizer (offline EmojiPickerPopover + swap-on-duplicate + Reset to defaults)
└── App.tsx                                      # quickSendEmojis & quickReactionEmojis state, disappearing timer handler, reply-quote state, realtime:messages_expired lightbox/bookmark sync
```

**Structure Decision**: Reuse Bloop's existing three-layer desktop architecture (`src/` React WebView, `src-tauri/` Rust core, `supabase/migrations/` SQL) adding only one small pure TS helper (`src/lib/search-filters.ts`) plus one SQL migration (`0013_disappearing_messages.sql`) and one Rust security test file (`src-tauri/tests/daily_chat_controls_security.rs`). No new crates, npm packages, or extra architectural layers.

---

## Complexity Tracking

No Constitution violations or unjustified complexity introduced. All five features build directly on Bloop's existing AEAD/Ed25519 message envelope, RAM `SearchIndex`, `DecryptedMediaCache`, DPAPI per-user file storage (`nicknames-<uid>.dpapi` pattern), `spoilerResetVersion`, and 2-second background lifecycle loop with zero new dependencies.
