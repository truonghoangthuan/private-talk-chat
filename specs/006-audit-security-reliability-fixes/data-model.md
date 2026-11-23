# Data Model: Audit Security, Reliability & Lean Remediation

**Feature**: `006-audit-security-reliability-fixes`  
**Date**: 2026-11-23  
**Spec**: [spec.md](spec.md)

---

## 1. PostgreSQL Schema Changes (`supabase/migrations/0004_security_reliability_remediation.sql`)

### 1.1 `public.profile_key_backups` (New Table — FR-001)

Isolates user-owned encrypted private key material and KDF salt away from the readable `public.profiles` directory.

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| `id` | `uuid` | `PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE` | Matches `auth.uid()` |
| `wrapped_priv_keys` | `bytea` | `NOT NULL CHECK (octet_length(wrapped_priv_keys) = 92)` | 12-byte nonce + 64-byte `(x25519 \|\| ed25519)` + 16-byte Poly1305 tag |
| `kdf_salt` | `bytea` | `NOT NULL CHECK (octet_length(kdf_salt) = 16)` | Random 16-byte Argon2id salt |
| `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Last key backup update |

**Migration rule**: Backfill from `public.profiles` before dropping `wrapped_priv_keys` and `kdf_salt` from `public.profiles`.

### 1.2 `public.profiles` (Altered — FR-001)

Retains ONLY public directory & cryptographic verification fields:
- `id` (`uuid`, PK)
- `username` (`citext`, UNIQUE, `^[a-zA-Z0-9_]{3,32}$`)
- `display_name` (`text`, 1–64 chars)
- `avatar_path` (`text`, nullable)
- `public_enc_key` (`bytea`, 32 bytes — X25519 public key)
- `public_sign_key` (`bytea`, 32 bytes — Ed25519 verifying key)
- `created_at` (`timestamptz`)
- `updated_at` (`timestamptz`)

Removed columns: `wrapped_priv_keys`, `kdf_salt`.

### 1.3 `public.conversations` (Altered — FR-003, FR-005, FR-006)

Added column:
- `needs_rekey` (`boolean NOT NULL DEFAULT false`): Set to `true` when any member voluntarily leaves a group with remaining participants; cleared atomically to `false` by `rotate_group_epoch_key` or host removal (`remove_or_leave_group_member`).

Invariants:
- For direct conversations (`is_group = false`), `direct_pair_key` is ALWAYS computed server-side inside `create_conversation_with_keys` as `LEAST(u1::text, u2::text) || ':' || GREATEST(u1::text, u2::text)`.
- Direct `INSERT` and `UPDATE` via PostgREST RLS are removed; all mutations go through validated `SECURITY DEFINER` RPCs (`create_conversation_with_keys`, `rename_group_conversation`, `remove_or_leave_group_member`, `rotate_group_epoch_key`) and the `messages` `AFTER INSERT` `updated_at` trigger.

---

## 2. Cryptographic & DTO Structures (Rust Core <-> WebView UI)

### 2.1 Authentic Key Fingerprints (FR-020)

Computed exclusively in `src-tauri/src/crypto/keys.rs` using `SHA-256` (truncated to 64 bits / 8 bytes, uppercase hex grouped as `"XXXX • XXXX • XXXX • XXXX"`):

- **Identity Fingerprint**:
  ```text
  SHA-256("privatetalk-id-fp-v1:" || x25519_public[32] || ed25519_public[32])[0..8]
  ```
- **Channel Fingerprint**:
  ```text
  SHA-256("privatetalk-chan-fp-v1:" || conversation_id[16] || epoch_be[4] || epoch_key[32])[0..8]
  ```
  - Never exposes raw `epoch_key` or private keys across IPC (one-way cryptographic digest).
  - Returns `None` on `ConversationDto` if `needs_rekey` is pending or epoch key is unavailable.

### 2.2 Updated IPC DTOs

- **`UserProfileDto`** (`src-tauri/src/commands/mod.rs`, `src/lib/types.ts`):
  - Adds `identity_fingerprint: String` (authentic 64-bit SHA-256 digest of own public keys).
- **`ConversationDto`** (`src-tauri/src/commands/mod.rs`, `src/lib/types.ts`):
  - Adds `needs_rekey: bool` (informational state; Rust handles rekey transparently on next send).
  - Adds `channel_fingerprint: Option<String>` (authentic 64-bit SHA-256 digest of verified current epoch key).
- **`ProfileKeyBackupRow`** (Rust internal only, `src-tauri/src/supabase/mod.rs` — NEVER crosses IPC):
  - `{ id: Uuid, wrapped_priv_keys: Vec<u8>, kdf_salt: Vec<u8>, updated_at: DateTime<Utc> }`.

---

## 3. Rust In-Memory Caches & State Lifecycles

### 3.1 `DecryptedMediaCache` (`src-tauri/src/state/media_cache.rs` — FR-015)

- Bounded LRU cache: `MAX_CACHE_ENTRIES = 64`, `MAX_CACHE_BYTES = 150 * 1024 * 1024`.
- **Invariant**: `total_bytes == lru.iter().map(|(_, v)| v.bytes.len()).sum()` holds after every `insert`, `remove`, and `clear`.
- Uses `lru.push(key, entry)` so capacity-64 evictions immediately decrement `total_bytes` and drop the `Zeroizing<Vec<u8>>` payload.

### 3.2 `MediaDescriptorCache` (`src-tauri/src/state/media_cache.rs` — FR-018)

Stores verified, non-secret attachment retrieval metadata needed for lazy on-demand download & decryption inside `privatetalk-media://`, `message_save_attachment`, and `message_copy_image`:

- Key: `(conversation_id: Uuid, message_id: Uuid)`
- Value: `MediaDescriptor { epoch: i32, media_object_path: String, attachment: AttachmentMetadata }`
- Capacity: Bounded LRU (512 entries); cleared on `auth_logout` and evicted on `message_remove`.
- Fallback: If evicted from descriptor cache, loader calls `get_message` + `verify_and_decrypt_message` fail-closed before downloading the encrypted blob.

### 3.3 `ProfileCache` & `AvatarCache` (`src-tauri/src/state/mod.rs` — FR-018)

- **`ProfileCache`**: `Mutex<HashMap<Uuid, CachedProfile { row: ProfileRow, fetched_at: Instant }>>`, TTL = 5 minutes. Batch-hydrated via `get_profiles_by_ids`. Invalidated for `user_id` on `profile_update`; cleared on `auth_logout`.
- **`AvatarCache`**: `Mutex<LruCache<String, String>>` (capacity 128, maps `avatar_path -> data:<mime>;base64,...`). Invalidated on `profile_update`; cleared on `auth_logout`.

### 3.4 Atomic `DpapiProtectedSession` Lifecycle (FR-008)

- All session mutations post-await go through `AppState::mutate_session_for_user(expected_user_id, |sess| ...)`:
  1. Acquires `session` mutex, asserts `Some(cur)` with `cur.user_id == expected_user_id`.
  2. Mutates only the targeted field (`cached_epoch_keys`, `display_name`, `avatar_path`, or rotated tokens).
  3. Releases `session` mutex after cloning snapshot, acquires `session_file_lock`, writes `session.dpapi.tmp.<uuid>`, and atomically replaces `session.dpapi`.
- If `auth_logout` ran while a network call was in flight, `session` is `None`, so `mutate_session_for_user` becomes a no-op and never recreates `session.dpapi`.

---

## 4. State Transitions

### 4.1 Group Post-Leave Rekey Lifecycle (FR-002, FR-005)

```text
[Active Group: epoch = E, needs_rekey = false]
   │
   ├── Host removes member M
   │     └─ remove_or_leave_group_member(conv, M, E+1, keys_for_remaining)
   │     └─ [Active Group: epoch = E+1, needs_rekey = false]
   │
   ├── Member M voluntarily leaves (remaining > 0)
   │     └─ remove_or_leave_group_member(conv, M, NULL, [])
   │     └─ (if M was host, host_id -> earliest remaining member)
   │     └─ [Pending Rekey: epoch = E, needs_rekey = true]
   │          │
   │          ├─ Any message INSERT while needs_rekey = true -> REJECTED by RLS
   │          │
   │          └─ Remaining member R calls message_send:
   │               ├─ Sees conv.needs_rekey == true
   │               ├─ Generates fresh epoch_key(E+1), wraps for all current members
   │               ├─ Calls rotate_group_epoch_key(conv, E, wrapped_keys)
   │               │    ├─ First racer wins: epoch = E+1, needs_rekey = false, keys inserted
   │               │    └─ Concurrent second racer: receives already-rotated row (epoch = E+1),
   │               │       discards its local key, unwraps winner's key via ensure_epoch_key
   │               └─ Encrypts & sends message under epoch E+1
   │
   └── Final remaining member leaves (remaining == 0)
         └─ Conversation and cascading rows deleted
```

### 4.2 Updater Configuration & Verification States (FR-004, FR-016)

- **Release build with valid `PRIVATE_TALK_UPDATER_PUBKEY`**: `trusted_pubkey = Some([u8; 32])`, runtime env vars ignored.
- **Any build without valid pubkey**: `trusted_pubkey = None` -> `check_for_updates` / `install_update` immediately return `UpdatePhase::VerificationFailed` (`UPDATE_NOT_CONFIGURED`).
- **Debug/test build**: Allows explicit `UpdaterConfig` injection in tests or `#[cfg(debug_assertions)]` runtime env overrides.
