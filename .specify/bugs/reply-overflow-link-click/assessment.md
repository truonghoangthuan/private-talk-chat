# Bug Assessment: Reply Quote Horizontal Overflow & Unclickable External Links

- **Slug**: reply-overflow-link-click
- **Created**: 2026-12-10
- **Source**: pasted text (with two user-supplied desktop screenshots)
- **Verdict**: valid
- **Severity**: high

## Report (verbatim or summarized)

> There are some bugs reported from other users:
> 1. Reply to a long message, it overflow the windows screen.
> 2. Clicking on the link, it does not open the browser.

Screenshots confirm both symptoms in the Bloop Windows desktop client:
- **Screenshot 1**: A peer message replying to a long message (`📅 Ăn trưa Ngũ Đại 14/12 - 18/12 Mọi người vào bình chọn những ngày đi được nhé: https://event-planner-pi-olive.vercel...`) renders its reply quote box and message bubble extending past the right edge of the application window, clipping the bubble border and text.
- **Screenshot 2**: A message containing a blue underlined HTTPS link (`https://event-planner-pi-olive.vercel.app/e/3308?join=89445db27d434b66a90ae7bf1de65021&s=poll`) is rendered as an anchor, and the peer reports they cannot click to open it ("kh bấm vô để mở được rui").

## Symptom

1. **Reply overflow**: When a message replies to a long message (such as one containing a long sentence or URL), the message bubble and nested reply preview button break out of the `75%` max-width bubble row and overflow past the right edge of the window instead of truncating with an ellipsis inside the bubble.
2. **Broken external links**: Clicking any external `http(s)` link in message text, link preview cards, or the Vault Inspector's Shared Links tab does nothing instead of opening the URL in the user's default OS browser.

## Reproduction

### Bug 1: Reply quote horizontal overflow
1. Send or receive a long single- or multi-line message (e.g., 120+ characters including a URL).
2. Reply to that message with a short reply.
3. Observe the rendered reply bubble in the message timeline: the reply quote box and message bubble expand to the unwrapped single-line width of the parent message and overflow past the right edge of the chat pane / window.

### Bug 2: Clicking links does not open the browser
1. Send or receive a message containing an `http://` or `https://` URL (e.g., `https://example.com`).
2. Click the underlined link in the message bubble (or click a rendered link preview card, or a link entry under Vault Inspector -> Shared -> Links).
3. Observe that the default OS web browser does not launch and nothing happens.

## Suspected Code Paths

### Bug 1 (Reply overflow)
- `src/components/chat/MessageBubble.tsx:631` — Flex row `<div className="flex items-end gap-1.5 max-w-[75%]">` constrains the flex container to `75%`, but its bubble child is not allowed to shrink below min-content width.
- `src/components/chat/MessageBubble.tsx:792-805` — Message bubble `<div className="rounded-2xl px-3.5 py-2.5 ...">` is a flex item missing `min-w-0` (default CSS `min-width: auto` with `overflow: visible`), allowing wide descendants to blow past `max-w-[75%]`.
- `src/components/chat/MessageBubble.tsx:850-889` — Reply preview `<button className="mb-2 w-full text-left ...">` uses default `inline-block` without `block max-w-full overflow-hidden`, while its child `<div className="truncate opacity-80">` (`MessageBubble.tsx:872`) sets `white-space: nowrap`, giving the button and bubble an unwrapped single-line min-content width equal to the full replied-to message.
- `src/components/chat/MessageBubble.tsx:663,1197` — Hover action toolbars adjacent to the bubble lack `shrink-0`, allowing them to compress when the bubble reaches `max-w-[75%]`.
- `src/components/chat/MessageTimeline.tsx:323` — Timeline scroll container uses `overflow-y-auto` without `overflow-x-hidden`, permitting horizontal overflow inside the scroll region.
- `src/components/chat/MessageComposer.tsx:936` — Composer reply banner already uses `min-w-0` on text wrappers (`lines 913, 915`), though the cancel button lacks `shrink-0` (minor defensive check).

### Bug 2 (External link clicks)
- `src/components/chat/FormattedMessageText.tsx:106-118` — Inline URLs render as plain `<a href={segment.text} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>` with no Tauri IPC call.
- `src/components/chat/MessageBubble.tsx:909-942` — Link preview cards render as plain `<a href={message.link_preview.url} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>` with no Tauri IPC call.
- `src/components/chat/VaultInspector.tsx:757-765` — Shared Links entries render as plain `<a href={item.url} target="_blank" rel="noopener noreferrer">` with no `onClick` handler.
- `src-tauri/Cargo.toml:23-26` & `package.json:15-21` — Tauri `2.12.7` is configured with `tauri-plugin-dialog` and `tauri-plugin-notification` only; no opener plugin or custom URL-open command exists.
- `src-tauri/src/lib.rs:486-563` — No `open_external_url` Tauri IPC command is registered, and no WebView `on_new_window` handler delegates external URLs to the OS.
- `src-tauri/capabilities/default.json:6-15` — Minimal capability set (no opener plugin permissions).

## Root Cause Hypothesis

**Bug 1 (Confidence: high)**: In CSS Flexbox, a flex item defaults to `min-width: auto` when `overflow` is `visible`. Inside `MessageBubble.tsx`, the reply snippet (`line 872`) applies Tailwind's `truncate` (`white-space: nowrap; overflow: hidden; text-overflow: ellipsis`), which computes a `min-content` width equal to the entire unwrapped reply text. Because the bubble `<div>` (`line 792`) is a flex child of `max-w-[75%]` (`line 631`) without `min-w-0`, and the reply `<button>` (`line 851`) lacks `block max-w-full overflow-hidden`, the bubble refuses to shrink below the unwrapped reply width and overflows past both `max-w-[75%]` and the window edge.

**Bug 2 (Confidence: high)**: In Tauri v2 (`2.12.7`) on Windows WebView2, `<a target="_blank" rel="noopener noreferrer">` does not open the OS default browser by default (`NewWindowRequested` is suppressed/unhandled unless explicitly wired via a Rust opener or plugin). All three link renderers (`FormattedMessageText.tsx`, `MessageBubble.tsx`, `VaultInspector.tsx`) rely solely on browser `<a target="_blank">` semantics without calling into Rust, so every link click is silently dropped.

## Proposed Remediation

**Preferred**:
1. **Fix Bug 1 (CSS flex-shrinking & overflow containment)**:
   - Add `min-w-0 max-w-full` to the bubble `<div>` in `src/components/chat/MessageBubble.tsx:792`.
   - Add `block max-w-full overflow-hidden` to the reply quote `<button>` in `src/components/chat/MessageBubble.tsx:851`.
   - Add `shrink-0` to the own/peer hover action toolbars (`MessageBubble.tsx:663,1197`) and composer reply cancel button (`MessageComposer.tsx:936`).
   - Add `overflow-x-hidden` to the timeline scroll container (`src/components/chat/MessageTimeline.tsx:323`).

2. **Fix Bug 2 (Fail-closed Windows-native `open_external_url` IPC command)**:
   - Add a small, zero-new-dependency Rust IPC command `open_external_url(url: String)` (e.g., in `src-tauri/src/commands/mod.rs` + platform helper in `src-tauri/src/platform/window.rs` or `platform/mod.rs`) and register it in `src-tauri/src/lib.rs`:
     - Validate input strictly before invoking the OS shell: trim/reject empty, length `> 2048`, NUL bytes, ASCII control chars, or whitespace; parse with `reqwest::Url::parse` (already in `Cargo.toml`); allow **only** `http` and `https` schemes with a non-empty host; canonicalize via `parsed.as_str()`.
     - On `#[cfg(windows)]`, launch using `windows::Win32::UI::Shell::ShellExecuteW` (already enabled via `Win32_UI_Shell` in `Cargo.toml`) with verb `"open"` and `SW_SHOWNORMAL`, checking `result.0 as isize > 32`.
     - Return generic `AppError` strings without logging or echoing URL payloads (Constitution Principle IV).
   - Expose `tauriClient.openExternalUrl(url)` in `src/lib/tauri-client.ts` and a thin shared click helper (calling `e.preventDefault(); e.stopPropagation();` before invoking `tauriClient.openExternalUrl(url)`), then wire all three external link sites (`FormattedMessageText.tsx:106`, `MessageBubble.tsx:909`, `VaultInspector.tsx:757`) through it.
   - Document `open_external_url` in `specs/001-private-talk-chat/contracts/tauri-ipc.md`.

**Alternatives**:
- *Use `tauri-plugin-opener` instead of `ShellExecuteW`*: Adds two new dependencies (`tauri-plugin-opener` in `Cargo.toml` and `@tauri-apps/plugin-opener` in `package.json`) and expands `src-tauri/capabilities/default.json`. Given `Win32_UI_Shell` and `reqwest::Url` are already in `Cargo.toml`, a direct ~35-line fail-closed Rust command better aligns with Constitution Dependency Hygiene and Minimal Attack Surface.
- *Wrap reply quote text (`line-clamp-2 break-words`) instead of single-line `truncate`*: Avoids single-line `nowrap` altogether, though `min-w-0` on the bubble is still required to prevent any other `truncate` descendant (e.g., file attachment names or poll voter lines) from overflowing the flex container. Keeping single-line `truncate` with `min-w-0` preserves the existing visual design with a minimal diff.

**Files likely to change**:
- `src/components/chat/MessageBubble.tsx`
- `src/components/chat/MessageTimeline.tsx`
- `src/components/chat/MessageComposer.tsx`
- `src/components/chat/FormattedMessageText.tsx`
- `src/components/chat/VaultInspector.tsx`
- `src/lib/tauri-client.ts`
- `src-tauri/src/platform/mod.rs` (or `src-tauri/src/platform/window.rs`)
- `src-tauri/src/commands/mod.rs`
- `src-tauri/src/lib.rs`
- `specs/001-private-talk-chat/contracts/tauri-ipc.md`
- `src/components/chat/MessageTimeline.test.tsx` / `src/components/chat/FormattedMessageText.test.tsx` / `src/components/chat/VaultInspector.test.tsx`
- `src-tauri/tests/` (new or existing security/IPC negative test file)

**Tests to add or update**:
- **Rust negative/adversarial tests (Constitution Principle V)**: Verify `validate_external_url` accepts valid `http://` and `https://` URLs and fails closed on `file://`, `javascript:`, `data:`, `ms-msdt:`, `smb://`, UNC paths (`\\server\share`), empty strings, NUL/control characters, whitespace, embedded credentials if disallowed, and URLs exceeding 2048 chars.
- **Frontend unit/render tests**:
  - Assert `MessageBubble` reply container has `min-w-0` on the bubble and `block`/`overflow-hidden`/`max-w-full` on the reply quote button so long reply text cannot force horizontal overflow.
  - Assert clicking links in `FormattedMessageText` (including revealed spoiler links), `MessageBubble` link preview cards, and `VaultInspector` Shared Links prevents default navigation and invokes `tauriClient.openExternalUrl` with the expected URL.

## Risks & Considerations

- **OS shell execution security (Constitution Principles I, IV, V)**: Passing unvalidated strings to `ShellExecuteW` risks protocol-handler abuse (`file://`, `ms-msdt:`, `search-ms:`, local executables, UNC SMB leaks). Strict `http`/`https` scheme allowlisting, control-char rejection, and canonicalized URL serialization mitigate this; negative tests are mandatory.
- **Zero-leakage observability (Constitution Principle IV)**: Message URLs are decrypted chat content (screenshot 2 contains a private join token `?join=...`). Never log the raw URL or include it in `AppError` messages.
- **Spoiler interaction**: Links rendered inside revealed `SpoilerSpan` (`FormattedMessageText.tsx:200`) sit inside a `<button>` element; keeping `e.stopPropagation()` alongside `e.preventDefault()` ensures clicking a revealed link opens the browser without re-masking the spoiler.
- **Hover action bar width in `max-w-[75%]`**: Because hover actions sit inside the same `max-w-[75%]` flex row as the bubble, adding `shrink-0` to action bars ensures buttons stay usable on long bubbles; verify visually at `minWidth: 900` so own/peer bubbles retain comfortable reading width.
- **Browser-only / Vitest fallback**: When running outside Tauri (e.g., `npm run dev` in a standard browser or unit tests), guard the IPC call or let tests mock `tauriClient.openExternalUrl` cleanly.

## Open Questions

- [NEEDS CLARIFICATION: Should `open_external_url` allow `http(s)` links pointing to `localhost` / RFC1918 private IPs (useful for developers sharing local links), or apply the same private-host blocklist as `link_preview.rs`?]
