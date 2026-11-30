# Implementation Plan: Multi-File Drag-and-Drop Queue & Inline Paste Thumbnails

**Branch**: `013-multi-file-attachment-queue` | **Date**: 2026-11-30 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/013-multi-file-attachment-queue/spec.md`

## Summary

Upgrade Bloop's message composer from a single-attachment slot to an ordered, up-to-10-item attachment queue supporting multi-file drag-and-drop, multi-file native picker selection, and sequential clipboard image pastes, with inline in-memory thumbnails for both pasted and local images and sequential batch delivery with partial-failure recovery. Preserve existing single-attachment `EncryptedMessageEnvelope`, `message_send`, `outbox_enqueue`, and Supabase schemas with zero breaking changes by orchestrating ordered sends from the composer, fixing synchronous reply-target consumption in `useConversationMessages`, and adding one stateless, session-gated Rust IPC command (`message_preview_attachment_file`) that validates local file metadata upfront and generates bounded in-memory image thumbnails via existing Windows WIC bindings without writing temporary files to disk.

## Technical Context

**Language/Version**: TypeScript 5.7 (`strict: true`), React 19, Rust 2021 edition (Tauri v2)  
**Primary Dependencies**: `@tauri-apps/api` 2.2, `@tauri-apps/plugin-dialog` 2.8, Tailwind CSS v4, Lucide React; Rust `tauri` 2, `windows` 0.58 (`Win32_Graphics_Imaging` WIC already enabled), `base64` 0.22, `zeroize` 1 (zero new dependencies added)  
**Storage**: N/A (ephemeral composer queue in React state; zero disk persistence, zero database/schema changes)  
**Testing**: `vitest run` (`npm test`), `npm run build` (`tsc && vite build`), `cargo test --manifest-path src-tauri/Cargo.toml`  
**Target Platform**: Windows 10/11 Desktop (WebView2 + Tauri v2 Rust Core)  
**Project Type**: Desktop application (React/TypeScript WebView UI + Rust Core)  
**Performance Goals**: Inline thumbnails visible within `< 300 ms` of staging (SC-002); zero UI thread blocking on large files (up to 50 MB) via `tokio::task::spawn_blocking`  
**Constraints**: Max 10 staged attachments per batch; 50 MB per-attachment limit; zero unencrypted temporary files on disk; zero key leakage across IPC; CSP unchanged (`img-src 'self' data: blob: privatetalk-media: http://privatetalk-media.localhost`); immediate in-memory preview release on remove, send, chat switch, Quick Lock, or sign-out  
**Scale/Scope**: Single feature spanning 1 new Rust IPC command, 1 Rust test module, 1 Tauri client wrapper update, pure queue helpers in `src/lib/composer.ts`, 1 synchronous ref fix in `src/hooks/useConversationMessages.ts`, and composer UI/tests in `src/components/chat/MessageComposer.tsx`

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- **I. Security-First Architecture**: PASS — `message_preview_attachment_file` calls `state.ensure_active_session().await?` before touching the filesystem, rejects directories/non-files, enforces `0 < size <= 50 MB`, validates image magic bytes, and keeps `tauri.conf.json` CSP and `capabilities/default.json` permissions unchanged.
- **II. Mandatory End-to-End Message Encryption**: PASS — Every attachment in a batch is encrypted and signed client-side via existing `message_send` (`ChaCha20-Poly1305` + `Ed25519`) or DPAPI-protected `outbox_enqueue`. No plaintext touches Supabase.
- **III. Windows-Native Data Protection & Isolation**: PASS — Zero unencrypted temp files are created; WIC thumbnail decoding/downscaling uses `CreateStreamOnHGlobal` strictly in RAM with `Zeroizing<Vec<u8>>` for raw file and pixel buffers. Pasted image previews use WebView in-memory `blob:` URLs revoked immediately on remove/send/unmount.
- **IV. Zero-Leakage Observability & Fail-Closed Behavior**: PASS — No file contents, filenames, or paths are logged in `tracing` events or leaked across unauthorized boundaries. Locked/unauthenticated, missing, empty, directory, or oversized files fail closed with plain-text `AppError`. Corrupted images fail thumbnail decoding cleanly to `thumbnail_data_url: None` (icon fallback).
- **V. Test-First Verification & Security Gates**: PASS — Dedicated adversarial Rust tests in `src-tauri/tests/attachment_preview_security_tests.rs` verify locked/unauthenticated rejection, directory/empty/oversized (>50 MB) rejection, corrupted-image graceful fallback, and zero temp-file side effects, paired with Vitest queue, batch-send, partial-failure, and preview-revocation tests.
- **Simplicity & Minimal Attack Surface**: PASS — Zero new crates or npm packages, zero database migrations, zero new Rust RAM caches or custom protocol routes, zero breaking changes to `MessageComposerProps` or message envelopes.

*Post-Phase-1 Re-check*: All gates remain PASS. Stateless `data:` thumbnails (capped at 256×256 via WIC for images `> 256 KiB`) eliminate any risk of leaked Rust RAM cache entries across lock/logout/chat-switch.

## Project Structure

### Documentation (this feature)

```text
specs/013-multi-file-attachment-queue/
├── plan.md                      # This file (/speckit-plan command output)
├── research.md                  # Phase 0 design decisions and rationale
├── data-model.md                # Phase 1 entities, DTOs, validation rules, and state transitions
├── quickstart.md                # Phase 1 runnable validation and test guide
├── contracts/
│   └── tauri-ipc.md             # Phase 1 IPC command, client wrapper, and UI behavior contract
└── tasks.md                     # Phase 2 output (/speckit-tasks command - NOT created by /speckit-plan)
```

### Source Code (repository root)

```text
src-tauri/
├── src/
│   ├── lib.rs                                       # Register message_preview_attachment_file in invoke_handler
│   ├── commands/
│   │   ├── dto.rs                                   # Add StagedAttachmentPreviewDto
│   │   └── messages/
│   │       └── media.rs                             # Add message_preview_attachment_file_core + command
│   └── platform/
│       └── clipboard.rs                             # Add in-memory WIC thumbnail scaler helper (or small helper in media.rs/platform)
└── tests/
    └── attachment_preview_security_tests.rs         # Negative & functional Rust tests for preview/validation

src/
├── lib/
│   ├── types.ts                                     # Add StagedAttachmentPreviewDto
│   ├── tauri-client.ts                              # Add messagePreviewAttachmentFile; multi-select pickAttachmentFiles
│   ├── composer.ts                                  # Queue types, MAX_STAGED_ATTACHMENTS, pure queue/dedup/batch helpers, Up-Arrow guard
│   └── ui-polish.test.ts                            # Unit tests for queue helpers & Up-Arrow guard
├── hooks/
│   └── useConversationMessages.ts                   # Clear replyingToRef.current synchronously when item 1 consumes reply
└── components/
    └── chat/
        ├── MessageComposer.tsx                      # Multi-file queue tray, inline thumbnails, batch send & partial-failure recovery
        └── MessageComposer.test.tsx                 # Component & interaction tests for multi-file tray, a11y, and cleanup

specs/001-private-talk-chat/contracts/
└── tauri-ipc.md                                     # Append 013-multi-file-attachment-queue IPC contract note
```

**Structure Decision**: Follow the existing two-layer Tauri desktop architecture (`src/` React UI + `src-tauri/` Rust Core) without introducing new modules, packages, or protocol handlers. Keep pure queue logic in `src/lib/composer.ts` (re-exported via `src/lib/ui-polish.ts`) so all deduplication, cap enforcement, filename disambiguation, and keyboard-guard rules are unit-testable without DOM/Tauri mocks.

## Complexity Tracking

No Constitution violations require justification.
