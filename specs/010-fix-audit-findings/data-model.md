# Data Model: Audit Remediation & Quality Hardening

**Feature**: `010-fix-audit-findings`
**Date**: 2026-11-27

## 1. PostgreSQL Entities (`supabase/migrations/0007_audit_remediation.sql`)

### 1.1 `public.contacts` *(existing, semantics unchanged)*
Represents **accepted mutual contacts** only. All existing rows remain valid and accepted upon migration with zero data rewrite.
- `user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE`
- `contact_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE`
- `created_at timestamptz NOT NULL DEFAULT now()`
- Primary key: `(user_id, contact_id)`; check `user_id <> contact_id`.
- Invariant: Always symmetric (`(A, B)` and `(B, A)` exist together), and disjoint from `public.blocked_users` for the same pair.

### 1.2 `public.contact_requests` *(new)*
Represents an unaccepted directional contact request.
- `requester_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE`
- `recipient_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE`
- `created_at timestamptz NOT NULL DEFAULT now()`
- Primary key: `(requester_id, recipient_id)`
- Check: `requester_id <> recipient_id`
- Index: `idx_contact_requests_recipient_created ON public.contact_requests (recipient_id, created_at DESC)`
- Invariants:
  - Cannot exist if `(requester_id, recipient_id)` is already in `public.contacts`.
  - Cannot exist if `is_blocked_between(requester_id, recipient_id)` is true.
  - Submitting `(B, A)` while `(A, B)` is pending atomically deletes `(A, B)` and inserts mutual `(A, B)` + `(B, A)` into `public.contacts`.

### 1.3 `public.blocked_users` *(new)*
Represents a directional user block enforced fail-closed against unsolicited contact requests, direct chats, and group additions.
- `blocker_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE`
- `blocked_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE`
- `created_at timestamptz NOT NULL DEFAULT now()`
- Primary key: `(blocker_id, blocked_id)`
- Check: `blocker_id <> blocked_id`
- Index: `idx_blocked_users_blocked ON public.blocked_users (blocked_id)`
- Invariants:
  - Creating a block deletes any mutual `public.contacts` rows and any `public.contact_requests` rows between `blocker_id` and `blocked_id`.
  - Creating a block does **not** alter existing `conversation_members` or `conversation_member_keys` rows (preserves shared group key epochs).
  - Deleting a block (`unblock_user`) does **not** restore `public.contacts`; a new contact request is required.
  - Only `blocker_id` may `SELECT` their own rows.

---

## 2. Contact Relationship State Transitions

```text
[None]
  |-- send_contact_request(A -> B) -----------> [Pending (A -> B)]
  |-- block_user(A -> B) ---------------------> [Blocked (A -> B)]

[Pending (A -> B)]
  |-- send_contact_request(B -> A) -----------> [Accepted Mutual (A <-> B)]  (simultaneous reconciliation)
  |-- respond_contact_request(B, accept) -----> [Accepted Mutual (A <-> B)]
  |-- respond_contact_request(B, decline) ----> [None]
  |-- block_user(B -> A) or (A -> B) ---------> [Blocked]

[Accepted Mutual (A <-> B)]
  |-- remove_contact(A or B) -----------------> [None]
  |-- block_user(A -> B) ---------------------> [Blocked (A -> B)]

[Blocked (A -> B)]
  |-- send_contact_request / start DM / add to group ---> REJECTED (FORBIDDEN / CONTACT_BLOCKED)
  |-- unblock_user(A -> B) -------------------> [None]
```

---

## 3. Rust & TypeScript DTOs

### 3.1 New Contact Request & Block DTOs
Rust (`src-tauri/src/commands/mod.rs`) and TypeScript (`src/lib/types.ts`):

- **`ContactRequestStatus`**: `"pending" | "accepted"`
- **`ContactRequestResultDto`**:
  - `status: ContactRequestStatus`
  - `contact: ContactDto`
- **`ContactRequestDto`**:
  - `user_id: string` (peer user ID: requester for incoming, recipient for outgoing)
  - `username: string`
  - `display_name: string`
  - `avatar_url: string | null`
  - `direction: "incoming" | "outgoing"`
  - `created_at: string` (RFC 3339)
- **`BlockedUserDto`**:
  - `user_id: string`
  - `username: string`
  - `display_name: string`
  - `avatar_url: string | null`
  - `blocked_at: string` (RFC 3339)
- **`ContactRequestsOverviewDto`**:
  - `incoming: ContactRequestDto[]`
  - `outgoing: ContactRequestDto[]`
  - `blocked: BlockedUserDto[]`

### 3.2 Existing Entities & Local State Models
- **`DpapiProtectedSession`** (`src-tauri/src/platform/dpapi.rs`): No breaking schema change. Uses existing `avatar_path: Option<String>` in `cached_profile_dto` and existing `muted_conversation_ids: Vec<Uuid>` synchronized on sign-in, restore, and unlock.
- **`ConversationDto`** (`src-tauri/src/commands/mod.rs` / `src/lib/types.ts`): Existing `needs_rekey: boolean` already serialized; now surfaced subtly in `VaultInspector` under Channel Safety Seal.
- **LocalLoopbackStore** (`src-tauri/src/supabase/mod.rs`): Extended with:
  - `contact_requests: Vec<ContactRequestRow>` (`requester_id`, `recipient_id`, `created_at`)
  - `blocked_users: Vec<BlockedUserRow>` (`blocker_id`, `blocked_id`, `created_at`)
- **Frontend UI Modal State** (`src/App.tsx`):
  - Single union `type ActiveModal = null | "profile" | "shortcuts" | "quick_switcher" | "group_create" | "group_manage"` replacing 4 independent booleans.
  - `pinnedConversationIds: string[]` lifted into `App.tsx` alongside `mutedConversationIds` and `manuallyUnreadConversationIds`.
