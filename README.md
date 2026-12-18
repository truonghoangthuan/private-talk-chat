# Zahoo

Zahoo is a desktop messaging app for 64-bit Windows 10 and 11. It supports one-to-one and group chats with end-to-end encryption for messages and attachments.

[Download for Windows](https://github.com/truonghoangthuan/private-talk-chat/releases/latest) · [Changelog](CHANGELOG.md)

## Install on Windows

Open the [latest GitHub release](https://github.com/truonghoangthuan/private-talk-chat/releases/latest) and download the `PrivateTalk_<version>_x64-setup.exe` installer from **Assets**. The installer still uses the `PrivateTalk` filename, while the app is named Zahoo. Zahoo uses the Microsoft Edge WebView2 Runtime.

After installing, create an account with a username and password. Add a contact by their exact username to start a chat, or select contacts when creating a group.

## Features

- **Messaging:** Reply to, forward, edit, or remove your own messages, pin messages, react with emoji, create group polls, send spoilers and disappearing messages, and keep private notes in Note to Self. See typing indicators, online presence, and read receipts in real time.
- **Media:** Send encrypted image and video attachments up to 50 MB via a multi-file queue. Supported formats are PNG, JPEG, WebP, GIF, MP4, and WebM.
- **Phone Drop:** Transfer encrypted text and images between your phone and desktop over a two-way 24-hour feed paired by QR code.
- **Groups:** Invite contacts, manage membership, and share conversation history with new members. Zahoo rotates the group encryption key when a member leaves or is removed.
- **Windows integration:** Get native notifications, unread taskbar badges, system tray support, optional launch at startup, and idle session locking. Zahoo blurs its window when it loses focus.

## How Zahoo handles chat data

The Rust core encrypts messages and attachments before sending them to Supabase and verifies incoming content before displaying it. It uses ChaCha20-Poly1305 for authenticated encryption, X25519 for key agreement, and Ed25519 for signatures. The app derives a separate credential for Supabase Auth rather than sending the raw password, and protects its local session cache with Windows DPAPI.

End-to-end encryption applies to chat content. Supabase still handles account data, profiles, and conversation metadata. See the [data model](specs/001-private-talk-chat/data-model.md) and [project constitution](.specify/memory/constitution.md) for implementation details and security requirements.

## Develop locally

### Prerequisites

- 64-bit Windows 10 or 11 with Microsoft Edge WebView2 Runtime
- Node.js 22 or newer and npm
- Stable Rust with the `x86_64-pc-windows-msvc` target and Visual Studio Build Tools with the **Desktop development with C++** workload
- Supabase CLI and Docker Desktop if you want to run Supabase locally

### Set up and run

From the repository root in PowerShell, install dependencies:

```powershell
npm ci
```

To use a local Supabase backend, start it and apply pending [database migrations](supabase/migrations/):

```powershell
supabase start
supabase migration up --local
supabase status
```

Set the project URL and the client-facing anon key in the same PowerShell session you’ll use to launch Zahoo. For a hosted project, apply all repository migrations to that project and use its URL and anon key instead. Do not use a service-role key in the desktop app.

```powershell
$env:PRIVATE_TALK_SUPABASE_URL = "http://127.0.0.1:54321"
$env:PRIVATE_TALK_SUPABASE_ANON_KEY = "<anon-key>"
npm run tauri dev
```

If neither Supabase setting is configured, an unconfigured development build uses an in-memory backend for basic local testing. Use Supabase to test messaging across app instances. Set `PRIVATE_TALK_PROFILE` to a distinct value in each shell before launching to keep local sessions separate.

### Build and test

| Command | Purpose |
| --- | --- |
| `npm run build` | Type-check and build the frontend. |
| `npm test` | Run Vitest tests. |
| `npx playwright install chromium` | Install the browser required for the UI suite. |
| `npm run test:e2e` | Run Playwright UI tests with a mocked Tauri backend. |
| `cargo test --manifest-path src-tauri/Cargo.toml` | Run Rust unit and integration tests. |
| `npm run tauri build` | Build the Windows desktop bundle. |

## Repository layout

- [`src/`](src/) contains the React, TypeScript, and Tailwind CSS frontend.
- [`src-tauri/`](src-tauri/) contains the Tauri v2 app, Rust cryptography, Supabase client, auto-updater, and Windows integrations.
- [`phone-drop-web/`](phone-drop-web/) contains the static web companion for two-way Phone Drop.
- [`supabase/`](supabase/) contains local backend configuration and PostgreSQL migrations.
- [`specs/`](specs/) contains feature specifications, contracts, and validation scenarios. Start with the [core chat quickstart](specs/001-private-talk-chat/quickstart.md).
