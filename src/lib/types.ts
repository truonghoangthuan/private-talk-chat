export type DecryptionStatus = "verified" | "verification_failed" | "removed";

export interface UserProfileDto {
  id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  identity_fingerprint: string;
}

export interface ContactDto {
  id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  is_online: boolean;
}

export type ContactRequestStatus = "pending" | "accepted";

export interface ContactRequestResultDto {
  status: ContactRequestStatus;
  contact: ContactDto;
}

export interface ContactRequestDto {
  user_id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  direction: "incoming" | "outgoing";
  created_at: string;
}

export interface BlockedUserDto {
  user_id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  blocked_at: string;
}

export interface ContactRequestsOverviewDto {
  incoming: ContactRequestDto[];
  outgoing: ContactRequestDto[];
  blocked: BlockedUserDto[];
}

export interface ConversationMemberDto {
  user_id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  is_online: boolean;
  is_host: boolean;
  joined_at: string;
}

export interface ConversationDto {
  id: string;
  is_group: boolean;
  name: string | null;
  host_id: string | null;
  current_epoch: number;
  needs_rekey: boolean;
  channel_fingerprint: string | null;
  members: ConversationMemberDto[];
  latest_preview: string | null;
  latest_timestamp: string | null;
  unread_count: number;
  updated_at: string;
}

export type AttachmentKind = "image" | "video" | "file";

export interface MediaAttachmentDto {
  mime_type: string;
  file_name: string;
  size_bytes: number;
  kind: AttachmentKind;
  is_executable: boolean;
  /** Present only for inline media (`image` | `video`); strictly `null` for general `file` attachments. */
  media_url: string | null;
}

export interface PastedAttachmentInput {
  file_name: string;
  mime_type: string;
  bytes_base64: string;
}

export interface StagedAttachmentPreviewDto {
  file_name: string;
  size_bytes: number;
  mime_type: string;
  kind: AttachmentKind;
  thumbnail_data_url: string | null;
}

export interface SeenReceiptDto {
  user_id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  seen_at: string;
}

export interface MessageReplyPreviewDto {
  message_id: string;
  sender_id: string;
  sender_display_name: string;
  status: DecryptionStatus;
  text: string | null;
  has_attachment: boolean;
  attachment_mime: string | null;
  is_edited: boolean;
}

export interface ReactionSummaryDto {
  emoji: string;
  count: number;
  reacted_by_me: boolean;
}

export type SessionRestoreStatus = "unauthenticated" | "locked" | "unlocked";

export type ConversationAlertMode = "all" | "mentions_only" | "muted";

export interface SessionRestoreDto {
  status: SessionRestoreStatus;
  profile: UserProfileDto | null;
  locked_username: string | null;
  locked_display_name: string | null;
  muted_conversation_ids: string[];
  conversation_alert_modes: Record<string, ConversationAlertMode>;
}

export type NotificationPrivacyMode = "sealed" | "sender_only" | "full_preview";

export type IdleLockMinutes = 0 | 5 | 15 | 30;

export interface DesktopPreferencesDto {
  notification_privacy: NotificationPrivacyMode;
  close_to_tray: boolean;
  lock_on_windows_lock: boolean;
  idle_lock_minutes: IdleLockMinutes;
  notification_sound_enabled: boolean;
}

export interface MessageDto {
  id: string;
  conversation_id: string;
  sender_id: string;
  sender_username: string;
  sender_display_name: string;
  sender_avatar_url: string | null;
  epoch: number;
  status: DecryptionStatus;
  text: string | null;
  attachment: MediaAttachmentDto | null;
  reply_to: MessageReplyPreviewDto | null;
  is_forwarded: boolean;
  is_pinned: boolean;
  pinned_at: string | null;
  pinned_by_display_name: string | null;
  is_edited: boolean;
  edited_at: string | null;
  is_removed: boolean;
  removed_at: string | null;
  created_at: string;
  seen_by: SeenReceiptDto[];
  reactions: ReactionSummaryDto[];
  /** Client-only optimistic placeholder flag; never serialized over IPC. */
  pending?: boolean;
  /** Client-only offline outbox status; never serialized over IPC. */
  outboxStatus?: OutboxStatus;
  /** Client-only offline outbox error message; never serialized over IPC. */
  outboxError?: string | null;
}

export interface SearchHitDto {
  conversation_id: string;
  message_id: string;
  sender_id: string;
  sender_display_name: string;
  created_at: string;
  snippet: string;
  matched_file_name: string | null;
}

export interface SearchResultsDto {
  hits: SearchHitDto[];
  total_matches: number;
  synced_conversations: number;
}

export type OutboxStatus = "queued" | "sending" | "failed";

export interface OutboxItemDto {
  client_id: string;
  conversation_id: string;
  text: string | null;
  attachment_file_name: string | null;
  attachment_mime_type: string | null;
  attachment_kind: AttachmentKind | null;
  reply_to_message_id: string | null;
  status: OutboxStatus;
  error_message: string | null;
  created_at: string;
}

export interface RecoveryKeyStatusDto {
  has_recovery_key: boolean;
  updated_at: string | null;
}

export interface GeneratedRecoveryKeyDto {
  recovery_key: string;
  updated_at: string;
}

export interface PinnedMessageDto {
  conversation_id: string;
  message_id: string;
  pinned_by_id: string;
  pinned_by_display_name: string;
  pinned_at: string;
  message: MessageDto;
}

export interface InitialConversationLoadDto {
  messages: MessageDto[];
  pinned_messages: PinnedMessageDto[];
}

export interface TypingUserDto {
  user_id: string;
  display_name: string;
}

export interface AppError {
  code: string;
  message: string;
}

export type UpdatePhase =
  | "idle"
  | "checking"
  | "up_to_date"
  | "available"
  | "downloading"
  | "installing"
  | "verification_failed"
  | "error";

export interface UpdateStatusDto {
  phase: UpdatePhase;
  current_version: string;
  latest_version: string | null;
  release_notes: string | null;
  published_at: string | null;
  progress_percent: number | null;
  downloaded_bytes: number | null;
  total_bytes: number | null;
  error_code: string | null;
  error_message: string | null;
}
