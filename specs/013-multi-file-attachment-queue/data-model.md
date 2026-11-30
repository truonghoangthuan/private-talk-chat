# Data Model: Multi-File Attachment Queue & Inline Paste Thumbnails

**Feature**: `013-multi-file-attachment-queue`  
**Date**: 2026-11-30

No persistent database tables, Supabase migrations, or `EncryptedMessageEnvelope` schema changes are introduced. All new structures are transient IPC DTOs or ephemeral React UI state.

---

## 1. Rust / IPC DTO

### `StagedAttachmentPreviewDto`

Returned by `message_preview_attachment_file(file_path)` (`src-tauri/src/commands/dto.rs` & `src/lib/types.ts`).

| Field | Rust Type | TypeScript Type | Description & Constraints |
|-------|-----------|-----------------|---------------------------|
| `file_name` | `String` | `string` | Sanitized display filename extracted from `file_path` (path separators and control characters stripped). |
| `size_bytes` | `u64` | `number` | Verified byte length on disk; strictly `1 <= size_bytes <= 52_428_800` (50 MB). |
| `mime_type` | `String` | `string` | Detected MIME type (`detect_attachment_mime`, refined by magic-byte detection when an image thumbnail is produced). |
| `kind` | `AttachmentKind` | `AttachmentKind` | `"image" \| "video" \| "file"` (`classify_attachment_kind`). |
| `thumbnail_data_url` | `Option<String>` | `string \| null` | In-memory `data:<mime>;base64,...` URI for decodable images (`<= 256 KiB` passthrough or WIC-downscaled `<= 256×256` PNG); strictly `null` for `video`, `file`, or undecodable/corrupted images. |

**Validation Rules (Fail-Closed in Rust)**:
- Active unlocked session required (`ensure_active_session()` -> `NOT_AUTHENTICATED` or `SESSION_LOCKED`).
- `fs::metadata(path)` must succeed and `meta.is_file()` must be `true` (rejects missing files, unreadable paths, and directories).
- `size_bytes == 0` -> `INVALID_ATTACHMENT`.
- `size_bytes > 52_428_800` -> `FILE_TOO_LARGE`.
- For `kind == AttachmentKind::Image`, file bytes are read into `Zeroizing<Vec<u8>>` and re-checked against `0 < len <= 52_428_800` (TOCTOU guard). If magic bytes (`PNG`, `JPEG`, `WEBP`, `GIF`) do not match or WIC decoding fails, `thumbnail_data_url` falls back to `None` without failing the command.

---

## 2. Frontend Composer Entities (`src/lib/composer.ts`)

### `StagedAttachmentItem`

Represents one pending item in the active conversation's composer queue.

| Field | Type | Description & Constraints |
|-------|------|---------------------------|
| `id` | `string` | Unique client-side identifier for React keys, per-item removal, and `onError` fallback tracking. |
| `source` | `"file" \| "pasted"` | Discriminates local disk files from in-memory clipboard pastes. |
| `filePath` | `string \| undefined` | Verbatim native filesystem path; present iff `source === "file"`. |
| `normalizedPathKey` | `string \| undefined` | Case-insensitive, slash-normalized path key used only for deduplicating local files within the current queue. |
| `pastedAttachment` | `PastedAttachmentInput \| undefined` | `{ file_name, mime_type, bytes_base64 }`; present iff `source === "pasted"`. |
| `fileName` | `string` | Display filename (sanitized for local files; disambiguated for repeated clipboard pastes, e.g., `pasted-image.png`, `pasted-image-2.png`). |
| `sizeBytes` | `number` | File/blob size in bytes (`1 <= sizeBytes <= 52_428_800`), formatted via `formatAttachmentSize(sizeBytes)`. |
| `previewKind` | `AttachmentPreviewKind` | `"image" \| "video" \| "file"`. |
| `previewUrl` | `string \| null` | In-memory preview URI: `blob:` URL (for pasted images) or bounded `data:` URL (for local images); `null` for non-images or thumbnail decode fallback. |

### `BatchSendProgress`

Transient UI progress state during multi-attachment submission.

| Field | Type | Description |
|-------|------|-------------|
| `current` | `number` | 1-based index of the attachment currently being encrypted/sent (or queued offline). |
| `total` | `number` | Total number of attachments in the active batch snapshot (`1..=10`). |

### Constants

- `MAX_STAGED_ATTACHMENTS = 10`
- `MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024` (existing)

---

## 3. State Transitions & Lifecycle

```text
[Empty Queue]
   │
   ├─ drop / pick local files ──► deduplicate normalizedPathKey ──► inspect via Rust IPC (up to 10 valid)
   │                                  ├─ valid ──► append StagedAttachmentItem (with optional data: thumbnail)
   │                                  ├─ invalid (>50 MB / empty / dir / unreadable) ──► skip + record error
   │                                  └─ over cap (>10) ──► skip remaining without I/O + record warning
   │
   ├─ paste clipboard image ────► validate MIME + size <= 50 MB + queue.length < 10
   │                                  └─ valid ──► encode base64 + createObjectURL ──► append StagedAttachmentItem
   │
[Staged Queue (1..10 items)]
   │
   ├─ remove(id) ───────────────► revoke blob: URL (if any) ──► remove single item; keep draft & other items
   ├─ Clear all / Escape ───────► revoke all blob: URLs ──► empty queue; keep draft
   ├─ img onError(id) ──────────► revoke blob: URL (if any) ──► set item.previewUrl = null (icon tile fallback)
   ├─ conversation switch /
   │  Quick Lock / sign-out ────► MessageComposer unmounts ──► revoke all blob: URLs via ref cleanup; state GC'd
   │
   └─ submit (batch send) ──────► lock sendingRef + sending=true, progress={1, N}
                                      ├─ item 0 succeeds ──► revoke item 0 blob:, remove item 0, clear text + reply + draft
                                      ├─ item k succeeds ──► revoke item k blob:, remove item k, progress={k+2, N}
                                      ├─ item k fails ─────► halt loop; items k..N-1 stay staged; show error; unlock sending
                                      └─ all N succeed ────► queue empty; unlock sending; progress=null
```
