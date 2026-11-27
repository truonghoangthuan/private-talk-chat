# Data Model: Sealed Vault UI Redesign, Quality Fixes & Tier 1 Messaging Upgrades

**Feature**: `009-sealed-vault-ux-overhaul`  
**Date**: 2026-11-26  

---

## 1. Cryptographic Envelopes & Domain Constants (`src-tauri/src/crypto/aead.rs`)

### 1.1 Curated Reaction Allowlist (`CURATED_REACTION_EMOJIS`)
Fixed 20-emoji allowlist enforced identically in Rust and TypeScript (zero external asset fetches):
`["👍", "👎", "❤️", "😂", "😮", "😢", "😡", "🎉", "🔥", "👀", "🙏", "✨", "💯", "🚀", "👏", "🤔", "🫡", "✅", "❓", "💙"]`

- Maximum distinct emojis per message: `20`
- Maximum emojis per user on a single message: `20` (deduplicated, non-empty when stored; empty set deletes the row)

### 1.2 `EncryptedReactionEnvelope`
Serialized to JSON inside `Zeroizing<Vec<u8>>` prior to `ChaCha20-Poly1305` encryption:

| Field | Type | Constraints |
|-------|------|-------------|
| `emojis` | `Vec<String>` | `1..=20` unique entries; every entry MUST belong to `CURATED_REACTION_EMOJIS`. |

### 1.3 Cryptographic Derivation & Signature Binding
- **Subkey Derivation**: `HKDF-SHA256` with IKM = `epoch_key` (`[u8; 32]`), salt = `message_id.as_bytes() || user_id.as_bytes()` (`32` bytes), `info = b"privatetalk-reaction-aead-v1"` → `Zeroizing<[u8; 32]>`.
- **Nonce**: `12` random bytes from `OsRng`.
- **AEAD Associated Data (AAD)**: `conversation_id (16B) || message_id (16B) || user_id (16B) || epoch.to_be_bytes() (4B)` (`52` bytes).
- **Ed25519 Signature Input**: `b"privatetalk-reaction-sig-v1" || conversation_id (16B) || message_id (16B) || user_id (16B) || epoch.to_be_bytes() (4B) || nonce (12B) || SHA256(ciphertext) (32B)`.
- **Fail-Closed Verification Rule**: Verify `Ed25519` signature against `profiles[user_id].public_sign_key` BEFORE `ChaCha20-Poly1305` decryption; after decryption, verify `emojis` is non-empty (`1..=20`), unique, and a subset of `CURATED_REACTION_EMOJIS`. Any failure discards the row (`Err(DecryptionStatus::VerificationFailed)`) without rendering.

---

## 2. Database Entities (`supabase/migrations/0006_reactions_and_bulk_read.sql` & `LocalLoopbackStore`)

### 2.1 `public.message_reactions` (`MessageReactionRow`)

| Column | PostgreSQL Type | Rust Type | Constraints |
|--------|-----------------|-----------|-------------|
| `conversation_id` | `uuid NOT NULL` | `Uuid` | `REFERENCES public.conversations(id) ON DELETE CASCADE`, PK part 1 |
| `message_id` | `uuid NOT NULL` | `Uuid` | `REFERENCES public.messages(id) ON DELETE CASCADE`, PK part 2 |
| `user_id` | `uuid NOT NULL` | `Uuid` | `REFERENCES public.profiles(id) ON DELETE CASCADE`, PK part 3 |
| `epoch` | `integer NOT NULL` | `i32` | `CHECK (epoch >= 1)` |
| `nonce` | `bytea NOT NULL` | `Vec<u8>` | `CHECK (octet_length(nonce) = 12)` |
| `ciphertext` | `bytea NOT NULL` | `Vec<u8>` | `CHECK (octet_length(ciphertext) BETWEEN 18 AND 1024)` |
| `signature` | `bytea NOT NULL` | `Vec<u8>` | `CHECK (octet_length(signature) = 64)` |
| `updated_at` | `timestamptz NOT NULL` | `DateTime<Utc>` | `DEFAULT now()` |

- **Primary Key**: `(conversation_id, message_id, user_id)`
- **Index**: `idx_message_reactions_conv_msg ON public.message_reactions (conversation_id, message_id)`
- **Message Removal Cascade**: `public.remove_sent_message(msg_id)` explicitly executes `DELETE FROM public.message_reactions WHERE message_id = msg_id` alongside `pinned_messages` cleanup before wiping message ciphertext.

---

## 3. Windows DPAPI Session & Local Device State (`src-tauri/src/platform/`)

### 3.1 `DpapiProtectedSession` (`platform/dpapi.rs`)
Persisted at `%LOCALAPPDATA%\PrivateTalk\<profile>\session.dpapi` using Windows `CryptProtectData` (`CRYPTPROTECT_UI_FORBIDDEN`):

| Field | Type | Default (`#[serde(default)]`) | Lifecycle Behavior |
|-------|------|-------------------------------|--------------------|
| `user_id` | `Uuid` | required | Preserved while Quick-Locked; deleted on `Sign Out`. |
| `username` | `String` | required | Displayed on `LockScreen` while Quick-Locked. |
| `display_name` | `String` | required | Displayed on `LockScreen` while Quick-Locked. |
| `avatar_path` | `Option<String>` | `None` | Preserved across lock/unlock. |
| `supabase_access_token` | `String` | required | Zeroized on `Drop`; used for Realtime channel presence while in tray. |
| `supabase_refresh_token` | `String` | required | Zeroized on `Drop`. |
| `x25519_private_key` | `[u8; 32]` | required | **Zeroized (`[0u8; 32]`) on Quick Lock** in RAM and on disk; restored on password unlock. |
| `ed25519_private_key` | `[u8; 32]` | required | **Zeroized (`[0u8; 32]`) on Quick Lock** in RAM and on disk; restored on password unlock. |
| `cached_epoch_keys` | `HashMap<String, [u8; 32]>` | `{}` | **Zeroized & cleared on Quick Lock**; lazily re-unwrapped after unlock. |
| `is_locked` | `bool` | `false` | When `true`, blocks `ensure_active_session()` (`SESSION_LOCKED`) and `privatetalk-media://` (`403`). |
| `wrapped_priv_keys` | `Option<Vec<u8>>` | `None` | 92-byte Argon2id+AEAD encrypted key backup enabling offline/online password verification on unlock. |
| `kdf_salt` | `Option<Vec<u8>>` | `None` | 16-byte Argon2id salt paired with `wrapped_priv_keys`. |
| `muted_conversation_ids` | `Vec<Uuid>` | `[]` | Per-user muted conversation IDs excluded from taskbar badges and desktop notifications. |

### 3.2 Session State Transitions
```text
Unauthenticated ──(register / login)──► Unlocked
Unlocked        ──(Quick Lock: Ctrl+L / dock / tray)──► Locked (keys + caches zeroized, session.dpapi has is_locked=true)
Locked          ──(app restart)──► Locked (never auto-unlocks without password)
Locked          ──(auth_unlock_session with valid password)──► Unlocked (keys unwrapped & restored)
Unlocked/Locked ──(auth_logout / Sign Out)──► Unauthenticated (session.dpapi deleted)
```

### 3.3 `DesktopPreferences` (`platform/preferences.rs`)
Non-secret device preferences persisted atomically at `%LOCALAPPDATA%\PrivateTalk\<profile>\preferences.json`:

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `notification_privacy` | `NotificationPrivacyMode` | `"sealed"` | `"sealed"` (`"New encrypted message"`), `"sender_only"` (sender/group name only), `"full_preview"` (sender + truncated message snippet; overridden to `"sealed"` whenever session is `Locked`). |
| `close_to_tray` | `bool` | `true` | When `true`, clicking window `X` hides main window to Windows system tray instead of exiting. |

---

## 4. IPC & Frontend DTO Additions (`src/lib/types.ts` & `src-tauri/src/commands/mod.rs`)

### 4.1 `ReactionSummaryDto` (embedded in `MessageDto.reactions`)
| Field | Type | Description |
|-------|------|-------------|
| `emoji` | `string` | Validated emoji from `CURATED_REACTION_EMOJIS`. |
| `count` | `number` (`u32`) | Number of active verified participants who reacted with `emoji` (`>= 1`). |
| `reacted_by_me` | `boolean` | Whether the current authenticated viewer reacted with `emoji`. |

`MessageDto` gains `reactions: ReactionSummaryDto[]` (empty array `[]` when removed, verification failed, or un-reacted).

### 4.2 `SessionRestoreDto` & `DesktopPreferencesDto`
- `SessionRestoreDto`:
  - `status: "unauthenticated" | "locked" | "unlocked"`
  - `profile: UserProfileDto | null` (populated when `"unlocked"`)
  - `locked_username: string | null` (populated when `"locked"`)
  - `locked_display_name: string | null` (populated when `"locked"`)
  - `muted_conversation_ids: string[]` (synced from `DpapiProtectedSession` on unlock/login)
- `DesktopPreferencesDto`:
  - `notification_privacy: "sealed" | "sender_only" | "full_preview"`
  - `close_to_tray: boolean`

### 4.3 Frontend Timeline & UI State Models (`src/lib/timeline.ts`, `src/lib/preferences.ts`)
- `TimelineDateDividerItem`: `{ kind: "date_divider"; id: string; label: string }` (`"Today"`, `"Yesterday"`, or localized calendar date).
- `TimelineMessageItem`: `{ kind: "message"; message: MessageDto; isGroupedWithPrev: boolean; isGroupedWithNext: boolean }` (same sender, verified, non-removed, same local calendar day, `<= 120_000 ms` apart; avatar & timestamp anchor to `!isGroupedWithNext`).
- `VaultInspectorSection`: `"media" | "pinned" | "members" | "safety"`, persisted open/closed per window in `localStorage["bloop:vault-inspector-open"]`.
