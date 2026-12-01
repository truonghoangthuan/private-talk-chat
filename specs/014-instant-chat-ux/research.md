# Phase 0 Research & Architectural Decisions: Instant Chat UX & Rich Conversation Context

**Feature Branch**: `014-instant-chat-ux`  
**Date**: 2026-11-30  
**Spec**: [spec.md](spec.md)

All technical unknowns from `spec.md` were resolved against Bloop's existing Tauri v2 + React 19 + Rust + Supabase architecture and the Bloop Constitution (v1.0.0). Every decision below prioritizes **minimal new code, zero new Rust crates, zero new npm packages, and strict security/privacy boundaries**.

---

## Decision 1: Delivery State Progression, Double-Click Reply Guard & Quick Reaction (`👍`) Send

- **Decision**: Implement all three US1 interactions purely in the React presentation layer (`src/lib/timeline.ts`, `src/components/chat/MessageBubble.tsx`, `src/components/chat/MessageComposer.tsx`) reusing the existing message send, optimistic placeholder, offline outbox, and reply flows with zero backend or IPC changes.
  - **Delivery State (`resolveMessageDeliveryState`)**: Derive `"queued" | "sending" | "failed" | "sent" | "seen" | null` from existing `MessageDto` fields (`outboxStatus`, `pending`, `seen_by`, `status`, `is_removed`, `isOwn`). For the sender's own verified, non-removed messages with zero `seen_by` receipts and no pending/outbox flags, render a compact check icon + `Sent` label in the metadata row (forcing metadata visibility on own messages even inside grouped runs so `Sent` is always explicit); once `seen_by.length > 0`, replace `Sent` with existing seen-receipt avatars/tooltips.
  - **Double-Click Reply (`shouldTriggerDoubleClickReply`)**: Attach `onMouseDown` + `onDoubleClick` to the verified, non-removed, non-editing, non-pending bubble body. Reject when the target matches interactive or code-copy selectors (`a, button, input, textarea, select, label, video, audio, img, pre, code, [role="button"], [data-no-dblclick-reply]`) or when the user already had an active text selection prior to the double-click (distinguishing accidental single-word browser selection during a genuine double-click from intentional highlight-to-copy, clearing any single-word selection after opening reply). Add a `useEffect` in `MessageComposer` focusing `textareaRef` whenever `replyingTo?.id` changes.
  - **Quick Reaction (`👍`) Send**: When `!text.trim() && !hasAttachment`, swap the disabled Send button in `MessageComposer` for an enabled `type="button"` quick-reaction button (`👍`) that calls `onSend("👍", undefined)`. Because `handleSendMessage` in `useConversationMessages` already attaches `replyingTo` and routes through `outboxEnqueue` when offline, quick-reaction sends inherit E2EE, reply binding, and offline queuing automatically.
- **Rationale**: Zero backend/schema surface area; reuses proven optimistic reconciliation and outbox paths; guarantees 100% `Sent` visibility even when recipients disable read receipts (`send_read_receipts = false`).
- **Alternatives considered**:
  - *Adding a separate `delivered_at` column in Postgres*: Rejected — Bloop persists messages directly on `insert_message`, so server persistence already equals `Sent` delivery.
  - *Blocking double-click reply whenever `window.getSelection().toString()` is non-empty*: Rejected — in Chromium/WebView2, double-clicking a word inside `<p class="select-text">` populates `window.getSelection()` before `dblclick` fires, which would break double-click reply on text bubbles. Tracking pre-click selection state plus excluding `<pre>`/`<code>` and interactive targets handles both real WebView2 clicks and active selections cleanly.

---

## Decision 2: Top Pinned-Message Banner Over Existing Hydrated Pin State

- **Decision**: Render a dedicated single-line `PinnedMessageBanner` component directly below `ChatHeader` in `src/App.tsx`, driven entirely by the existing `pinnedMessages: PinnedMessageDto[]` state already loaded by `message_load_initial` and updated live by `realtime:pins_changed` and `syncPinnedMessage`.
  - Filter defensively to verified, non-removed pins (`status === "verified" && !is_removed`) ordered newest-pinned first (matching `message_list_pinned`).
  - Maintain local `activeIndex` per `conversationId`, clamping/shifting cleanly whenever the active pin is unpinned, removed, or fails verification, and returning `null` when zero valid pins remain.
  - Clicking the banner jumps via existing `scrollToMessage(activePin.message_id)` (which calls `message_list_around` when off-page and highlights the target) and advances `activeIndex = (activeIndex + 1) % validPins.length`.
  - Include a compact `"Pins"` / `"View all"` button (`e.stopPropagation()`) that opens `VaultInspector` to the Pinned Messages list.
- **Rationale**: Zero new IPC calls, zero duplicate queries, immediate display on conversation load (SC-003), and full fail-closed consistency with existing pin verification.
- **Alternatives considered**:
  - *Fetching a separate "latest pin" IPC endpoint*: Rejected — `message_load_initial` already hydrates all verified pinned messages in one batched round-trip.

---

## Decision 3: Composer Formatting Toolbar & Grapheme-Accurate Jumbo Emoji Rendering

- **Decision**:
  - **Formatting Toolbar**: Extend `src/lib/composer.ts` (which already contains `toggleInlineFormatMarker` for `**bold**`, `*italic*`, `~~strikethrough~~`) with `applyComposerFormatting(text, start, end, format)` covering all 6 actions: `bold`, `italic`, `strikethrough`, `inline_code` (`` ` ``), `code_block` (```` ```\n...\n``` ````), and `quote` (`> ` per selected line, toggling off if already quoted). Render a compact, visible formatting strip above the textarea inside `MessageComposer` (with a collapse toggle button `Aa` defaulting to visible for first-attempt discoverability per SC-004). Every toolbar button uses `onMouseDown={(e) => e.preventDefault()}` and restores `focus()` + selection range in `requestAnimationFrame`.
  - **Jumbo Emoji (`isJumboEmojiMessage`)**: Add a pure function in `src/lib/formatting.ts` using the built-in `Intl.Segmenter(undefined, { granularity: "grapheme" })` (native in WebView2/Chromium and Node 20+, zero dependencies). Ignore whitespace-only graphemes; verify remaining grapheme count is `1..=3` and every grapheme matches an emoji cluster (keycap sequence `/^[0-9#*]\uFE0F?\u20E3$/u`, regional-indicator flag pair `/^\p{Regional_Indicator}{2}$/u`, or `\p{Extended_Pictographic}` cluster without ASCII alphanumerics). Render jumbo emoji in `FormattedMessageText` / `MessageBubble` only for verified, non-removed messages without attachments or polls.
- **Rationale**: `FormattedMessageText` already renders all 6 markdown/block styles (`parseMessageBlocks` + `splitMessageTextIntoFormatSegments`), and `Intl.Segmenter` accurately treats ZWJ family emojis, skin-tone modifiers, flags, and keycaps as single visible emojis with zero external packages.
- **Alternatives considered**:
  - *Adding a third-party `graphemer` or rich-text WYSIWYG editor package*: Rejected — violates Constitution Dependency Hygiene and adds unnecessary complexity when Bloop already parses and renders markdown safely as React elements.

---

## Decision 4: Privacy-Safe Sender-Fetched E2EE Link Previews (SSRF & DNS-Rebinding Hardened)

- **Decision**:
  - **Encrypted Envelope**: Add optional `link_preview: Option<LinkPreviewMetadata>` (`url`, `title`, optional `description`, optional `site_name` — strictly text-only, zero image/favicon URLs) to `EncryptedMessageEnvelope` in `src-tauri/src/crypto/aead.rs`. Validate `validate_link_preview` during both encryption and `verify_and_decrypt_message` (fail closed to `DecryptionStatus::VerificationFailed` if malformed, non-`http(s)`, control characters present, or exceeding length bounds).
  - **SSRF-Safe Rust Fetcher (`src-tauri/src/commands/messages/link_preview.rs`, zero new crates)**:
    - Exposed via `link_preview_fetch(url: String) -> Result<Option<LinkPreviewDto>, AppError>`, gated on unlocked active session and `preferences.generate_link_previews == true`.
    - Parses URL via `reqwest::Url::parse`; enforces `http`/`https` scheme only, forbids embedded credentials (`username`/`password`), forbids `localhost`, `*.localhost`, `*.local`, `*.internal`.
    - Resolves DNS via `tokio::net::lookup_host` inside a single 3-second total timeout (`Duration::from_secs(3)`), checks **every** returned IPv4/IPv6 address against `is_forbidden_ip` (loopback, RFC1918 private, link-local `169.254.0.0/16`, CGNAT `100.64.0.0/10`, unspecified, multicast, documentation/reserved, IPv6 ULA `fc00::/7`, link-local `fe80::/10`, IPv4-mapped `::ffff:0:0/96` recursively checked).
    - Builds an ephemeral `reqwest::Client` per hop with `redirect(Policy::none())` and `resolve_to_addrs(host, &validated_addrs)` to **pin DNS** against rebinding/TOCTOU, manually following up to 3 redirects while re-running full URL + DNS + IP validation on every hop. Sends zero cookies/credentials and a neutral `User-Agent`.
    - Requires `2xx` status and `Content-Type` starting with `text/html` or `application/xhtml+xml`; streams chunks up to `256 KiB` (stopping early on `</head>`).
    - Parses `<head>` metadata in pure Rust (`og:title` -> `twitter:title` -> `<title>`; `og:description` -> `twitter:description` -> `meta[name="description"]`; `og:site_name` -> hostname without `www.`), decodes standard HTML entities, strips control chars, truncates (`title <= 200`, `description <= 300`, `site_name <= 100`), and returns `Ok(None)` silently on any error without logging the URL or preview contents.
  - **Send, Outbox & Edit Integrity**:
    - `message_send` verifies any supplied `link_preview.url` appears in the message text and passes `validate_link_preview` before sealing into `EncryptedMessageEnvelope`.
    - `OutboxEntry` persists optional `link_preview` inside DPAPI (zeroized on `Drop`) so offline-queued messages preserve previews on flush.
    - `message_edit_core` re-evaluates the first URL in `new_text`: clears `link_preview` if no URL remains, retains existing `link_preview` if the first URL is unchanged, or fetches a new preview (when `generate_link_previews` is enabled) if the first URL changed (FR-015).
    - Recipients render `message.link_preview` purely from verified decrypted `MessageDto` with zero outbound network requests; `MessageBubble` renders nothing on `verification_failed` or `removed`.
  - **No Security Bypass Flags**: Per Constitution Principle I, never expose a loopback-bypass flag; test SSRF rejection end-to-end against `validate_preview_url` / `is_forbidden_ip` / `link_preview_fetch_core`, and test HTML parsing/caps directly against `parse_html_link_preview`.
- **Rationale**: Prevents SSRF, DNS rebinding, recipient IP leakage, server plaintext URL exposure, and tracking pixels while adding 0 crates and keeping compose latency unaffected.
- **Alternatives considered**:
  - *Fetching in WebView via `fetch()`*: Rejected — blocked by tight CSP `connect-src`, blocked by CORS on most websites, and risks leaking WebView cookies/headers.
  - *Supabase Edge Function preview proxy*: Rejected — violates Constitution Principle II (Zero Server Plaintext) by exposing plaintext URLs to the server.
  - *Adding `scraper` or `html5ever` crates*: Rejected — unnecessary dependency bloat for `<head>` `<meta>`/`<title>` extraction.

---

## Decision 5: Group Avatars (Member-Scoped Storage RLS) & Epoch-Bound E2EE Group Topics

- **Decision**:
  - **Group Avatars**: Store group avatars in the existing private `avatars` Supabase Storage bucket under object key `groups/<conversation_id>/<uuid>.<ext>` (PNG, JPG, WEBP `<= 5 MiB`).
    - Narrow existing `storage.objects` policies in Migration `0011` so `groups/<conv_id>/*` objects are readable, insertable, updatable, and deletable **only** by active conversation members (`public.is_conversation_member(((storage.foldername(name))[2])::uuid, auth.uid())`), while keeping `<user_id>/*` policies intact for profile avatars. Mirror exact membership checks in `LocalLoopbackStore`.
    - Extend `privatetalk-media://` URI parser (`src-tauri/src/lib.rs`) to accept `/avatar/groups/<conversation_id>/<filename>`, reusing existing RAM `AvatarCache`, MIME magic-byte verification, `avatar_preview_file`, and `pickAvatarFile`.
    - Add narrow `SECURITY DEFINER` RPC `update_group_avatar(p_conv_id uuid, p_avatar_path text)` enforcing active group membership and regex path validation (`^groups/<conv_id>/[a-zA-Z0-9._-]+\.(png|jpg|jpeg|webp)$`), deleting the replaced object on change/removal.
  - **Encrypted Group Topics**:
    - Follow Bloop's existing domain-separated `ChaCha20-Poly1305` + `Ed25519` pattern in `src-tauri/src/crypto/aead.rs`:
      - `GROUP_TOPIC_AEAD_INFO = b"privatetalk-group-topic-aead-v1"`
      - `GROUP_TOPIC_SIG_PREFIX = b"privatetalk-group-topic-sig-v1"`
      - Subkey: `HKDF-SHA256(salt = conversation_id || updated_by, ikm = epoch_key, info = GROUP_TOPIC_AEAD_INFO)`
      - AAD: `conversation_id (16B) || updated_by (16B) || epoch.to_be_bytes() (4B)`
      - Signature input: `GROUP_TOPIC_SIG_PREFIX || conversation_id || updated_by || epoch.to_be_bytes() || nonce (12B) || SHA256(ciphertext) (32B)`
      - Plaintext JSON: `EncryptedGroupTopicEnvelope { topic: String }` (trimmed, `1..=160` Unicode chars, no control chars).
    - Persist ciphertext columns on `public.conversations` (`topic_epoch`, `topic_updated_by`, `topic_nonce`, `topic_ciphertext`, `topic_signature`, `topic_updated_at`) with an all-null-or-all-non-null check constraint and a narrow `SECURITY DEFINER` RPC `update_group_topic(...)` requiring active group membership, `NOT needs_rekey`, and `p_topic_epoch = current_epoch`.
    - Because PostgreSQL `bytea` columns arrive from PostgREST as `\xHEX` strings, introduce `RemoteConversationDto` in `src-tauri/src/supabase/postgrest/mod.rs` (matching `RemoteMessageDto`) to convert `bytea` fields into `ConversationRow`.
    - When setting/updating a topic while `needs_rekey == true`, first run `ensure_group_rekeyed_for_send` so the topic always uses the new post-leave epoch key. When decrypting in `build_conversation_dto_with_unread` and `conversation_list_core`, verify Ed25519 signature BEFORE AEAD decrypt and fail closed (`topic: None`, never surfacing unverified text).
    - Existing Realtime subscription on `public.conversations` already calls `load_conversation_dto` and emits `realtime:conversation_updated`, giving instant cross-member sync for both group avatars and topics with zero new Realtime subscriptions.
- **Rationale**: Enforces least privilege on group avatars (non-members cannot download them), zero server plaintext for topics, cryptographic epoch binding across key rotations, and zero new Realtime tables/channels.
- **Alternatives considered**:
  - *Creating a new `group-avatars` storage bucket*: Rejected — reusing the private `avatars` bucket with a `groups/` prefix and member-scoped RLS avoids bucket sprawl and reuses `load_verified_avatar_bytes` + `AvatarCache`.
  - *Storing group topic as a special pinned message*: Rejected — spec explicitly requires persistent group topic independent of pinned message slots.

---

## Decision 6: Privacy-Gated "Last Active" Timestamp & Auto-Expiring Status Notes

- **Decision**:
  - **"Last Active" Persistence & Privacy Enforcement**:
    - Add `share_last_active boolean NOT NULL DEFAULT true` and `last_active_at timestamptz NULL` to `public.profiles` in Migration `0011`, plus two minimal `SECURITY DEFINER` RPCs:
      - `set_last_active_sharing(p_enabled boolean)`: updates caller's `share_last_active = p_enabled`; when `false`, immediately sets `last_active_at = NULL`; when `true`, sets `last_active_at = now()`.
      - `touch_last_active()`: updates caller's `last_active_at = now()` **only** when `share_last_active = true`.
    - Add `share_last_active: bool` (default `true`) to `DesktopPreferences` / `DesktopPreferencesDto` / `preferences_update`. Sync to Postgres via `set_last_active_sharing` on toggle and on session restore/login/unlock; call `touch_last_active` on login, unlock, Realtime connect, throttled ~90s heartbeat while unlocked, and clean logout/quit.
    - Include `share_last_active: bool` in the Realtime `presence:global` track payload. When a peer disconnects (`presence_diff` leave): if their last tracked `share_last_active` was `true`, record `Utc::now()` in `RealtimeManager`'s in-memory `peer_last_active` map; if `false`, store `None` (suppressing any stale cached `last_active_at`!). Emit `last_active_by_user` alongside `presence_by_user` in `realtime:presence_changed` and expose `last_active_at: Option<DateTime<Utc>>` on `ContactDto` and `ConversationMemberDto`.
    - Format relative labels via pure `formatLastActiveLabel(iso, now)` (`Active just now` `< 60s`, `Active Xm ago` `< 60m`, `Active Xh ago` `< 24h`, `Active Mon D` / `Active Mon D, YYYY` `>= 24h`) refreshed by a 30-second UI clock tick across `ChatHeader`, `Sidebar` Contacts, `VaultInspector`, and `GroupManageDrawer`.
  - **Auto-Expiring Status Notes & Availability**:
    - Mirror the proven `timed_mutes` architecture: add `#[serde(default)] pub my_status_expires_at: Option<DateTime<Utc>>` to `DpapiProtectedSession` (cleared in `Drop`), `my_status_expires_at` to `SessionRestoreDto`, and optional `expires_at` parameter + `status_expires_at` return field to `presence_set_status` / `PresenceInfoDto`.
    - Add `reconcile_expired_status(state, user_id, now)` resetting `my_status_note = None`, `my_status_expires_at = None`, and `my_availability = AvailabilityStatus::Available` when `now >= expires_at`, pushing cleared presence to `RealtimeManager` and emitting `realtime:presence_changed`.
    - Invoke `reconcile_expired_status` inside the existing 2-second background timer in `src-tauri/src/lib.rs` (guaranteeing expiry within ~2s, far inside SC-007's 60s budget) and during `auth_restore_session_state_core` and `auth_unlock_session_core`.
    - In `UserStatusDock.tsx`, add expiration presets (`30 minutes`, `1 hour`, `4 hours`, `Today` = local `23:59:59`, `Don't clear`) and show the live remaining expiry countdown in the popover.
- **Rationale**: Enforces opt-out privacy at both PostgreSQL (`last_active_at = NULL`) and Realtime layers (zero fabricated disconnect timestamps when opted out), reuses the existing 2-second timer and `realtime:presence_changed` event, and adds zero extra background tasks or tables.
- **Alternatives considered**:
  - *Computing "Last active" purely from client-observed Realtime disconnects without DB storage*: Rejected — peers logging in after a contact already went offline would see no timestamp at all.
  - *Adding a separate `user_activity` table*: Rejected — two nullable/defaulted columns on `public.profiles` with server-enforced NULL clearing on opt-out is simpler and avoids an extra join on every contact/member list load.
