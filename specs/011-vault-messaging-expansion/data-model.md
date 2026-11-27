# Data Model: Vault Messaging Expansion & Desktop Security Suite

**Feature**: `011-vault-messaging-expansion` | **Date**: 2026-11-27

---

## 1. Cryptographic Envelopes & Key Wrappers (Rust Core — `src-tauri/src/crypto/`)

### 1.1 `EncryptedMessageEnvelope` (Extended in `crypto/aead.rs`)

```rust
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EncryptedMessageEnvelope {
    pub text: Option<String>,
    pub attachment: Option<AttachmentMetadata>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_to_message_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub is_forwarded: bool,
}
```

- **Backward compatibility**: Older envelopes omitting `is_forwarded` deserialize as `false`.
- **Integrity**: Authenticated by `ChaCha20-Poly1305` (AAD = `conversation_id || message_id || epoch`) and outer `Ed25519` signature. Server never sees `is_forwarded`, `file_name`, or `mime_type`.
- **Validation**:
  - `AttachmentMetadata.file_name` sanitized via `sanitize_download_filename` before encryption and before disk save.
  - `AttachmentMetadata.size_bytes` MUST satisfy `1 <= size_bytes <= 52_428_800` (50 MiB).

### 1.2 Offline Recovery Key Primitives (`crypto/kdf.rs` & `crypto/keys.rs`)

- **Recovery Key Format**: 20 random bytes (160 bits entropy from `OsRng`) encoded in Crockford Base32 (`0123456789ABCDEFGHJKMNPQRSTVWXYZ`) as 32 chars formatted in 8 groups of 4: `XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX`.
- **Split-Credential Derivation**:
  - `derive_recovery_auth_token(username, recovery_bytes) -> Zeroizing<String>` (64-char hex):
    - `salt = SHA-256("privatetalk-recovery-auth-v1:" || lower(trim(username)))[..16]`
    - `HKDF-SHA256(salt, ikm = recovery_bytes, info = b"recovery-auth")` -> 32 bytes hex-encoded.
    - Sent to server for bcrypt verification; never used to encrypt private keys.
  - `derive_recovery_wrapping_key(recovery_bytes, recovery_kdf_salt) -> Zeroizing<[u8; 32]>`:
    - `HKDF-SHA256(salt = recovery_kdf_salt [16B], ikm = recovery_bytes, info = b"recovery-key-wrap")` -> 32-byte AEAD key.
    - Strictly local; never transmitted.
- **Recovery Bundle Wrapping**:
  - `wrap_recovery_private_key_bundle(keys, recovery_wrapping_key) -> Vec<u8>` (92 bytes: `12B nonce || 64B ciphertext || 16B Poly1305 tag`, AAD = `b"privatetalk-recovery-keys-v1"`).
  - `unwrap_recovery_private_key_bundle(wrapped, recovery_wrapping_key) -> Result<IdentityKeyPair, CryptoError>` (fail-closed on length/tag mismatch).

---

## 2. Database Entities (PostgreSQL — `supabase/migrations/0007_vault_messaging_expansion.sql`)

### 2.1 `public.contact_requests` (New — Unified with `010-fix-audit-findings`)

| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | `PRIMARY KEY DEFAULT gen_random_uuid()` | Request identifier |
| `requester_id` | `uuid` | `NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE` | Sender of request |
| `recipient_id` | `uuid` | `NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE` | Target user |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Request timestamp |

- Constraints: `UNIQUE (requester_id, recipient_id)`, `CHECK (requester_id <> recipient_id)`.
- Indexes: `idx_contact_requests_recipient (recipient_id, created_at DESC)`, `idx_contact_requests_requester (requester_id, created_at DESC)`.
- Lifecycle: Pending rows only. `Accept` deletes row + inserts mutual `public.contacts`; `Decline`/`Cancel` deletes row; `Block` deletes row + inserts `public.user_blocks`.

### 2.2 `public.user_blocks` (New — Unified with `010-fix-audit-findings`)

| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `blocker_id` | `uuid` | `NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE` | User initiating block |
| `blocked_id` | `uuid` | `NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE` | Blocked user |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Block timestamp |

- Constraints: `PRIMARY KEY (blocker_id, blocked_id)`, `CHECK (blocker_id <> blocked_id)`.
- Index: `idx_user_blocks_blocked (blocked_id)`.

### 2.3 `public.profile_key_backups` (Extended)

Existing columns (`id`, `wrapped_priv_keys`, `kdf_salt`, `updated_at`) remain unchanged. Added columns:

| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `recovery_wrapped_priv_keys` | `bytea` | `NULL CHECK (recovery_wrapped_priv_keys IS NULL OR octet_length(recovery_wrapped_priv_keys) = 92)` | AEAD-wrapped identity keys under recovery wrapping key |
| `recovery_kdf_salt` | `bytea` | `NULL CHECK (recovery_kdf_salt IS NULL OR octet_length(recovery_kdf_salt) = 16)` | Random 16-byte salt for recovery wrapping key |
| `recovery_auth_hash` | `text` | `NULL` | Bcrypt hash (`gen_salt('bf', 10)`) of derived `recovery_auth_token` |
| `recovery_updated_at` | `timestamptz` | `NULL` | Timestamp of last recovery key generation |
| `recovery_failed_attempts` | `integer` | `NOT NULL DEFAULT 0` | Consecutive failed recovery attempts |
| `recovery_locked_until` | `timestamptz` | `NULL` | Temporary brute-force cooldown (15 min after 5 failures) |

- Note: Owner RLS `SELECT`/`UPDATE` policies remain restricted to `auth.uid() = id`; `recovery_auth_hash` is never selected by normal client queries (client only reads `has_recovery_key` boolean via RPC or non-hash column check).

---

## 3. Windows Local State & Preferences (`src-tauri/src/platform/` & `src-tauri/src/state/`)

### 3.1 `DesktopPreferences` (`%LOCALAPPDATA%\PrivateTalk\<profile>\preferences.json`)

```rust
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct DesktopPreferences {
    pub notification_privacy: NotificationPrivacyMode, // default: Sealed
    pub close_to_tray: bool,                           // default: true
    pub lock_on_windows_lock: bool,                    // default: true
    pub idle_lock_minutes: u32,                        // 0 | 5 | 15 (default) | 30
    pub notification_sound_enabled: bool,              // default: true
}
```

- Validation: `idle_lock_minutes` MUST be one of `{0, 5, 15, 30}`; any other value is rejected with `INVALID_PREFERENCE`.

### 3.2 `DpapiProtectedSession` (`%LOCALAPPDATA%\PrivateTalk\<profile>\session.dpapi`)

Existing fields preserved; extended with `#[serde(default)]`:

```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ConversationAlertMode {
    #[default]
    All,
    MentionsOnly,
    Muted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OutboxStatus {
    Queued,
    Sending,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutboxEntry {
    pub client_id: Uuid,
    pub conversation_id: Uuid,
    pub text: Option<String>,
    pub attachment_path: Option<String>,
    pub attachment_file_name: Option<String>,
    pub has_pasted_attachment: bool,
    pub reply_to_message_id: Option<Uuid>,
    pub status: OutboxStatus,
    pub error_message: Option<String>,
    pub retry_count: u32,
    pub created_at: DateTime<Utc>,
}
```

Added fields on `DpapiProtectedSession`:
- `#[serde(default)] pub conversation_alert_modes: HashMap<Uuid, ConversationAlertMode>` (migrates legacy `muted_conversation_ids` entries to `Muted` on load; keeps `muted_conversation_ids` synchronized for backward compatibility).
- `#[serde(default)] pub outbox: Vec<OutboxEntry>` (zeroized in `Drop`: each entry's `text`, `attachment_path`, `attachment_file_name`, `error_message` are zeroized and cleared).

### 3.3 `SearchIndex` (RAM-Only — `src-tauri/src/state/search_index.rs`)

```rust
pub struct IndexedMessage {
    pub message_id: Uuid,
    pub conversation_id: Uuid,
    pub sender_id: Uuid,
    pub sender_display_name: String,
    pub created_at: DateTime<Utc>,
    pub text: Zeroizing<String>,
    pub text_lower: Zeroizing<String>,
    pub file_name: Option<Zeroizing<String>>,
    pub file_name_lower: Option<Zeroizing<String>>,
}
```

- Stored per `conversation_id` inside `Mutex<SearchIndexInner>` with `fully_synced: HashSet<Uuid>` and `oldest_synced_at: HashMap<Uuid, DateTime<Utc>>`.
- **Invariants**:
  - NEVER persisted to disk.
  - Only accepts `DecryptionStatus::Verified` and `!is_removed` messages.
  - `upsert` replaces existing entry on edit; `remove_message` deletes on removal; `remove_conversation` purges on group leave; `clear()` drops and zeroizes all entries on Quick Lock and Sign Out.

### 3.4 `OutboxPastedBlobCache` (RAM-Only — `AppState`)

- `Mutex<HashMap<Uuid, (String, String, Zeroizing<Vec<u8>>)>>` mapping `client_id -> (file_name, mime_type, raw_bytes)` for offline clipboard-pasted images.
- Bounded to max 50 MiB total across pending pasted items; cleared and zeroized on Quick Lock and Sign Out.

---

## 4. State Transitions

### 4.1 Contact Relationship State Machine

```text
[None] --send_contact_request--> [Pending (requester -> recipient)]
[Pending] --accept (by recipient) OR reciprocal send--> [Accepted (mutual contacts)]
[Pending] --decline (by recipient) OR cancel (by requester)--> [None]
[Pending | Accepted | None] --block (by user)--> [Blocked (blocker -> blocked)]
[Blocked] --unblock (by blocker)--> [None]  (never auto-restores Accepted)
[Accepted] --remove_contact (either user)--> [None]
```

### 4.2 Outbox Entry State Machine

```text
[Queued] --flush picks up (session unlocked)--> [Sending]
[Sending] --server accepts--> [Delivered] (removed from outbox, emits outbox:delivered)
[Sending] --NETWORK_ERROR--> [Queued] (awaits reconnect / next flush)
[Sending] --permanent error / missing file / >3 retries--> [Failed { error_message }]
[Failed] --outbox_retry--> [Queued] (resets retry_count, triggers flush)
[Queued | Failed] --outbox_cancel--> [Removed]
[Any] --auth_lock_session--> [Paused in DPAPI] (flush halted until unlock)
[Any] --auth_logout--> [Purged] (session.dpapi deleted)
```

### 4.3 Vault Lock & Recovery State Machine

```text
[Unlocked] --Win+L / OS Suspend / Idle Timeout / Manual Lock--> [Locked]
  (keys zeroized, media_cache + search_index + outbox_pasted_blobs cleared, session:locked emitted)
[Locked] --auth_unlock_session(valid password)--> [Unlocked]
  (keys unwrapped, JWT refreshed if expiring, realtime resumed, outbox flush triggered)
[Unauthenticated] --auth_recover_account(username, recovery_key, new_password)--> [Unlocked]
  (recovery backup fetched & unwrapped locally -> re-wrapped under new_password -> atomic server update -> fresh login)
```
