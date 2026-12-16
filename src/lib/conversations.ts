import {
  formatDisappearingTimerLabel,
  formatSpoilerMediaLabel,
  maskSpoilersInText,
  messageMentionsViewer,
} from "./formatting";
import type {
  AvailabilityStatus,
  ContactDto,
  ConversationAlertMode,
  ConversationDto,
  MessageDto,
  TimedMuteDto,
} from "./types";

export type SidebarConversationFilter = "all" | "unread" | "groups" | "archived";

export function filterConversationsByTab(
  conversations: ConversationDto[],
  filter: SidebarConversationFilter,
  archivedIds: string[],
  manuallyUnreadIds: string[]
): ConversationDto[] {
  const archivedSet = new Set(archivedIds);
  if (filter === "archived") {
    return conversations.filter((c) => archivedSet.has(c.id));
  }
  const active = conversations.filter((c) => !archivedSet.has(c.id));
  if (filter === "unread") {
    return active.filter((c) => isConversationUnreadForDisplay(c, manuallyUnreadIds));
  }
  if (filter === "groups") {
    return active.filter((c) => c.is_group);
  }
  return active;
}

export function formatTimedMuteRemaining(
  mutedUntil: string,
  now: Date = new Date()
): string | null {
  const targetMs = Date.parse(mutedUntil);
  if (Number.isNaN(targetMs)) return null;
  const diffMs = targetMs - now.getTime();
  if (diffMs <= 0) return null;
  const totalMinutes = Math.ceil(diffMs / 60_000);
  if (totalMinutes < 60) {
    return `${totalMinutes}m`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

export function buildTimedMuteEntry(
  durationHours: 1 | 8 | 24,
  currentMode: ConversationAlertMode,
  now: Date = new Date()
): TimedMuteDto {
  const previous_mode: ConversationAlertMode =
    currentMode === "muted" ? "all" : currentMode;
  const muted_until = new Date(now.getTime() + durationHours * 3600_000).toISOString();
  return { muted_until, previous_mode };
}

export function getPresenceMeta(availability: AvailabilityStatus): {
  label: string;
  dotClass: string;
} {
  switch (availability) {
    case "available":
      return { label: "Available", dotClass: "bg-[var(--status-online)]" };
    case "busy":
      return { label: "Busy", dotClass: "bg-[var(--status-warning)]" };
    case "dnd":
      return { label: "Do Not Disturb", dotClass: "bg-[var(--status-alert)]" };
    case "away":
      return { label: "Away", dotClass: "bg-[var(--status-warning)]/75" };
    case "offline":
    default:
      return { label: "Offline", dotClass: "bg-[var(--status-offline)]" };
  }
}

interface ConversationPreviewLabel {
  text: string;
  isDraft: boolean;
}

export interface MessageNotificationToast {
  id: string;
  conversationId: string;
  conversationTitle: string;
  senderDisplayName: string;
  preview: string;
}

export const MAX_MESSAGE_TOASTS = 4;
export const MESSAGE_TOAST_AUTO_DISMISS_MS = 6000;
const TOAST_PREVIEW_MAX_CHARS = 120;

export function resolveUserDisplayName(
  userId: string | null | undefined,
  fallbackDisplayName: string,
  contactNicknames?: Record<string, string>
): string {
  if (userId && contactNicknames) {
    const nick = contactNicknames[userId]?.trim();
    if (nick) return nick;
  }
  return fallbackDisplayName;
}

export function getConversationTitle(
  conv: ConversationDto,
  currentUserId: string,
  contactNicknames?: Record<string, string>
): string {
  if (conv.is_self) return "Note to Self";
  if (conv.is_group) return conv.name || "Untitled Group";
  const peer = conv.members.find((m) => m.user_id !== currentUserId);
  if (!peer) return "Direct Chat";
  return (
    resolveUserDisplayName(peer.user_id, peer.display_name, contactNicknames) ||
    peer.username ||
    "Direct Chat"
  );
}

export function filterConversations(
  conversations: ConversationDto[],
  query: string,
  currentUserId: string,
  contactNicknames?: Record<string, string>
): ConversationDto[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return conversations;
  return conversations.filter((conv) => {
    const title = getConversationTitle(conv, currentUserId, contactNicknames).toLowerCase();
    const preview = (conv.latest_preview || "").toLowerCase();
    if (conv.is_self && ("note to self".includes(needle) || "saved".includes(needle))) {
      return true;
    }
    if (!conv.is_group && !conv.is_self) {
      const peer = conv.members.find((m) => m.user_id !== currentUserId);
      if (
        peer &&
        (peer.display_name.toLowerCase().includes(needle) ||
          peer.username.toLowerCase().includes(needle))
      ) {
        return true;
      }
    }
    return title.includes(needle) || preview.includes(needle);
  });
}

export function isConversationUnreadForDisplay(
  conversation: ConversationDto,
  manuallyUnreadIds: string[]
): boolean {
  return conversation.unread_count > 0 || manuallyUnreadIds.includes(conversation.id);
}

export function filterUnreadOnlyConversations(
  conversations: ConversationDto[],
  unreadOnly: boolean,
  manuallyUnreadIds: string[] = []
): ConversationDto[] {
  if (!unreadOnly) return conversations;
  return conversations.filter((conv) => isConversationUnreadForDisplay(conv, manuallyUnreadIds));
}

export function sortConversationsForSidebar(
  conversations: ConversationDto[],
  pinnedIds: string[]
): ConversationDto[] {
  if (pinnedIds.length === 0) return conversations;
  const pinnedSet = new Set(pinnedIds);
  const pinned = conversations.filter((c) => pinnedSet.has(c.id));
  if (pinned.length === 0) return conversations;
  const rest = conversations.filter((c) => !pinnedSet.has(c.id));
  return [...pinned, ...rest];
}

export function getUnreadConversationIds(conversations: ConversationDto[]): string[] {
  return conversations.filter((conv) => conv.unread_count > 0).map((conv) => conv.id);
}

export function sumUnreadExcludingMuted(
  conversations: ConversationDto[],
  mutedIds: string[]
): number {
  if (mutedIds.length === 0) {
    return conversations.reduce((acc, c) => acc + c.unread_count, 0);
  }
  const mutedSet = new Set(mutedIds);
  return conversations.reduce(
    (acc, c) => (mutedSet.has(c.id) ? acc : acc + c.unread_count),
    0
  );
}

export function buildConversationPreviewLabel(
  latestPreview: string | null | undefined,
  draftText: string,
  emptyPlaceholder = "Encrypted channel ready"
): ConversationPreviewLabel {
  const trimmedDraft = draftText.trim();
  if (trimmedDraft) {
    return { text: `Draft: ${trimmedDraft}`, isDraft: true };
  }
  return {
    text: latestPreview ? maskSpoilersInText(latestPreview) : emptyPlaceholder,
    isDraft: false,
  };
}

export function buildQuickSwitcherResults(
  conversations: ConversationDto[],
  query: string,
  currentUserId: string,
  pinnedIds: string[],
  contactNicknames?: Record<string, string>
): ConversationDto[] {
  const ordered = sortConversationsForSidebar(conversations, pinnedIds);
  return filterConversations(ordered, query, currentUserId, contactNicknames);
}

export function filterContacts(
  contacts: ContactDto[],
  query: string,
  contactNicknames?: Record<string, string>
): ContactDto[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return contacts;
  return contacts.filter((c) => {
    const resolved = resolveUserDisplayName(c.id, c.display_name, contactNicknames).toLowerCase();
    const displayName = c.display_name.toLowerCase();
    const username = c.username.toLowerCase();
    return (
      resolved.includes(needle) || displayName.includes(needle) || username.includes(needle)
    );
  });
}

export function areAllVisibleContactsSelected(
  selectedIds: readonly string[],
  visibleIds: readonly string[]
): boolean {
  const selected = new Set(selectedIds);
  return visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));
}

export function toggleVisibleContacts(selectedIds: string[], visibleIds: readonly string[]): string[] {
  if (!visibleIds.length) return selectedIds;
  if (areAllVisibleContactsSelected(selectedIds, visibleIds)) {
    const visible = new Set(visibleIds);
    return selectedIds.filter((id) => !visible.has(id));
  }
  return [...new Set([...selectedIds, ...visibleIds])];
}

export function sortContactsForSidebar(
  contacts: ContactDto[],
  onlineUserIds: Set<string>
): ContactDto[] {
  return [...contacts].sort((a, b) => {
    const aOnline = a.is_online || onlineUserIds.has(a.id);
    const bOnline = b.is_online || onlineUserIds.has(b.id);
    if (aOnline !== bOnline) return aOnline ? -1 : 1;

    const nameCmp = a.display_name.localeCompare(b.display_name, undefined, {
      sensitivity: "base",
    });
    if (nameCmp !== 0) return nameCmp;

    const userCmp = a.username.localeCompare(b.username, undefined, {
      sensitivity: "base",
    });
    if (userCmp !== 0) return userCmp;

    return a.id.localeCompare(b.id);
  });
}

export function getConversationSwitchDirection(
  key: string,
  altKey: boolean
): 1 | -1 | null {
  if (!altKey) return null;
  if (key === "ArrowDown") return 1;
  if (key === "ArrowUp") return -1;
  return null;
}

export function getAdjacentConversationId(
  orderedIds: string[],
  currentId: string | null,
  direction: 1 | -1
): string | null {
  if (orderedIds.length === 0) return null;
  const currentIndex = currentId ? orderedIds.indexOf(currentId) : -1;
  if (currentIndex === -1) {
    return direction === 1 ? orderedIds[0] : orderedIds[orderedIds.length - 1];
  }
  const nextIndex = (currentIndex + direction + orderedIds.length) % orderedIds.length;
  return orderedIds[nextIndex];
}

export function getUnreadConversationJumpDirection(
  key: string,
  altKey: boolean,
  shiftKey: boolean
): 1 | -1 | null {
  if (!altKey || !shiftKey) return null;
  if (key === "ArrowDown") return 1;
  if (key === "ArrowUp") return -1;
  return null;
}

export function getUnreadForDisplayConversationIds(
  conversations: ConversationDto[],
  manuallyUnreadIds: string[]
): string[] {
  return conversations
    .filter((conv) => isConversationUnreadForDisplay(conv, manuallyUnreadIds))
    .map((conv) => conv.id);
}

export function getNextUnreadConversationId(
  orderedIds: string[],
  currentId: string | null,
  direction: 1 | -1,
  unreadIds: string[]
): string | null {
  const n = orderedIds.length;
  if (n === 0 || unreadIds.length === 0) return null;
  const unreadSet = new Set(unreadIds);
  const currentIndex = currentId ? orderedIds.indexOf(currentId) : -1;
  for (let step = 1; step <= n; step++) {
    const idx = (((currentIndex + direction * step) % n) + n) % n;
    const candidateId = orderedIds[idx];
    if (unreadSet.has(candidateId)) return candidateId;
  }
  return null;
}

export function shouldShowMessageNotificationToast(
  message: MessageDto,
  currentUserId: string,
  selectedConversationId: string | null,
  mutedConversationIds: string[],
  alertMode?: ConversationAlertMode,
  currentUsername?: string,
  myAvailability?: AvailabilityStatus,
  isGroup: boolean = false
): boolean {
  if (myAvailability === "dnd") return false;
  if (message.sender_id === currentUserId) return false;
  if (message.is_removed || message.status !== "verified") return false;
  if (message.conversation_id === selectedConversationId) return false;
  if (alertMode === "muted" || mutedConversationIds.includes(message.conversation_id)) {
    return false;
  }
  if (alertMode === "mentions_only") {
    const isDirectReply = message.reply_to?.sender_id === currentUserId;
    const isMention = messageMentionsViewer(message.text, currentUsername, isGroup);
    return isDirectReply || isMention;
  }
  return true;
}

export function buildMessageNotificationPreview(message: MessageDto): string {
  const trimmed = message.text?.trim();
  if (trimmed) {
    const masked = maskSpoilersInText(trimmed);
    return masked.length > TOAST_PREVIEW_MAX_CHARS
      ? `${masked.slice(0, TOAST_PREVIEW_MAX_CHARS)}…`
      : masked;
  }
  if (message.poll) {
    const q = `Poll: ${message.poll.question}`;
    return q.length > TOAST_PREVIEW_MAX_CHARS
      ? `${q.slice(0, TOAST_PREVIEW_MAX_CHARS)}…`
      : q;
  }
  if (message.attachment?.is_spoiler) {
    return formatSpoilerMediaLabel(message.attachment.mime_type);
  }
  if (message.attachment) return "Sent an attachment";
  return "Sent a message";
}

export function appendMessageToast(
  toasts: MessageNotificationToast[],
  toast: MessageNotificationToast
): MessageNotificationToast[] {
  const withoutDuplicate = toasts.filter((t) => t.id !== toast.id);
  return [...withoutDuplicate, toast].slice(-MAX_MESSAGE_TOASTS);
}

export function dismissMessageToast(
  toasts: MessageNotificationToast[],
  id: string
): MessageNotificationToast[] {
  if (!toasts.some((t) => t.id === id)) return toasts;
  return toasts.filter((t) => t.id !== id);
}

export function applyMessageUpsertToConversations(
  conversations: ConversationDto[],
  msg: MessageDto,
  currentUserId: string,
  selectedConversationId: string | null,
  countedMessageIds?: Set<string>
): { next: ConversationDto[]; found: boolean; incrementedUnread: boolean } {
  const idx = conversations.findIndex((c) => c.id === msg.conversation_id);
  if (idx === -1) return { next: conversations, found: false, incrementedUnread: false };

  const target = conversations[idx];
  const noticePreview =
    msg.system_notice?.kind === "disappearing_timer_changed"
      ? msg.system_notice.ttl_seconds == null
        ? "Disappearing messages turned off"
        : `Disappearing messages set to ${formatDisappearingTimerLabel(msg.system_notice.ttl_seconds) ?? `${msg.system_notice.ttl_seconds}s`}`
      : msg.system_notice?.kind === "chat_background_changed"
      ? msg.system_notice.is_reset
        ? "Reset the chat background to default"
        : "Changed the chat background"
      : msg.system_notice?.kind === "group_name_changed"
      ? `Changed the group name to "${msg.system_notice.new_name}"`
      : msg.system_notice?.kind === "group_avatar_changed"
      ? msg.system_notice.is_removed
        ? "Removed the group avatar"
        : "Changed the group avatar"
      : null;
  const nextPreview = msg.is_removed
    ? "Message removed"
    : msg.status === "verification_failed"
    ? "Verification failed — content blocked"
    : noticePreview ||
      (msg.text ? maskSpoilersInText(msg.text) : null) ||
      (msg.attachment
        ? msg.attachment.is_spoiler
          ? formatSpoilerMediaLabel(msg.attachment.mime_type)
          : `[${msg.attachment.file_name}]`
        : target.latest_preview);

  const isLatestOrNewer =
    !target.latest_timestamp || msg.created_at >= target.latest_timestamp;
  const isStrictlyNewer =
    !target.latest_timestamp || msg.created_at > target.latest_timestamp;
  const alreadyCounted = countedMessageIds?.has(msg.id) ?? false;
  const shouldIncrementUnread =
    !target.is_self &&
    !msg.is_removed &&
    !msg.is_edited &&
    !msg.system_notice &&
    msg.sender_id !== currentUserId &&
    msg.conversation_id !== selectedConversationId &&
    !alreadyCounted &&
    isStrictlyNewer;

  const nextLatestPreview = isLatestOrNewer ? nextPreview : target.latest_preview;
  const nextLatestTimestamp = isLatestOrNewer ? msg.created_at : target.latest_timestamp;
  const nextUpdatedAt =
    msg.created_at > target.updated_at ? msg.created_at : target.updated_at;
  const nextUnreadCount = shouldIncrementUnread
    ? target.unread_count + 1
    : msg.conversation_id === selectedConversationId && msg.sender_id !== currentUserId
    ? 0
    : target.unread_count;

  if (
    nextLatestPreview === target.latest_preview &&
    nextLatestTimestamp === target.latest_timestamp &&
    nextUpdatedAt === target.updated_at &&
    nextUnreadCount === target.unread_count
  ) {
    return { next: conversations, found: true, incrementedUnread: false };
  }

  const updated: ConversationDto = {
    ...target,
    latest_preview: nextLatestPreview,
    latest_timestamp: nextLatestTimestamp,
    updated_at: nextUpdatedAt,
    unread_count: nextUnreadCount,
  };

  const next = [...conversations];
  next[idx] = updated;
  next.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  return { next, found: true, incrementedUnread: shouldIncrementUnread };
}

export function isMessageAttentionForViewer(
  msg: MessageDto,
  currentUserId: string,
  currentUsername: string,
  isGroup: boolean
): boolean {
  if (msg.is_removed || msg.status !== "verified" || msg.system_notice) return false;
  if (msg.sender_id === currentUserId) return false;
  if (messageMentionsViewer(msg.text, currentUsername, isGroup)) return true;
  return msg.reply_to?.sender_id === currentUserId;
}

export function applyAttentionUpsertToConversations(
  conversations: ConversationDto[],
  msg: MessageDto,
  currentUserId: string,
  currentUsername: string,
  isVisibleInViewport: boolean = false
): ConversationDto[] {
  const idx = conversations.findIndex((c) => c.id === msg.conversation_id);
  if (idx === -1) return conversations;
  const target = conversations[idx];
  if (target.is_self) return conversations;

  const existing = target.unread_attention_message_ids;
  const hasId = existing.includes(msg.id);
  const qualifies =
    !isVisibleInViewport &&
    isMessageAttentionForViewer(msg, currentUserId, currentUsername, target.is_group);

  if (qualifies && !hasId) {
    const next = [...conversations];
    next[idx] = { ...target, unread_attention_message_ids: [...existing, msg.id] };
    return next;
  }
  if (!qualifies && hasId) {
    const next = [...conversations];
    next[idx] = {
      ...target,
      unread_attention_message_ids: existing.filter((id) => id !== msg.id),
    };
    return next;
  }
  return conversations;
}

/**
 * Merges a `realtime:conversation_updated` payload into the conversation list without
 * discarding client-tracked `unread_attention_message_ids` on stale or non-clearance updates.
 */
export function mergeConversationUpdate(
  conversations: ConversationDto[],
  incoming: ConversationDto
): ConversationDto[] {
  const existing = conversations.find((c) => c.id === incoming.id);
  let merged: ConversationDto;
  if (!existing) {
    merged = incoming.is_self
      ? { ...incoming, unread_count: 0, unread_attention_message_ids: [] }
      : incoming;
  } else if (incoming.is_self) {
    merged = {
      ...incoming,
      unread_count: 0,
      unread_attention_message_ids: [],
    };
  } else if (incoming.updated_at < existing.updated_at) {
    const mergedAttention = [...existing.unread_attention_message_ids];
    for (const id of incoming.unread_attention_message_ids) {
      if (!mergedAttention.includes(id)) mergedAttention.push(id);
    }
    merged = {
      ...incoming,
      latest_preview: existing.latest_preview,
      latest_timestamp: existing.latest_timestamp,
      unread_count: existing.unread_count,
      updated_at: existing.updated_at,
      unread_attention_message_ids: mergedAttention,
    };
  } else {
    let nextAttention: string[];
    if (incoming.unread_count === 0) {
      nextAttention = [];
    } else if (incoming.unread_attention_message_ids.length > 0) {
      nextAttention = incoming.unread_attention_message_ids;
    } else if (
      incoming.unread_count >= existing.unread_count &&
      existing.unread_attention_message_ids.length > 0
    ) {
      nextAttention = existing.unread_attention_message_ids;
    } else {
      nextAttention = [];
    }
    merged = {
      ...incoming,
      unread_attention_message_ids: nextAttention,
    };
  }

  const next = existing
    ? conversations.map((c) => (c.id === incoming.id ? merged : c))
    : [merged, ...conversations];
  return [...next].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}

export function removeAttentionMessageId(
  conversations: ConversationDto[],
  conversationId: string,
  messageId: string
): ConversationDto[] {
  const idx = conversations.findIndex((c) => c.id === conversationId);
  if (idx === -1) return conversations;
  const target = conversations[idx];
  if (!target.unread_attention_message_ids.includes(messageId)) return conversations;
  const next = [...conversations];
  next[idx] = {
    ...target,
    unread_attention_message_ids: target.unread_attention_message_ids.filter(
      (id) => id !== messageId
    ),
  };
  return next;
}

export function clearAllAttentionIds(conversations: ConversationDto[]): ConversationDto[] {
  let changed = false;
  const next = conversations.map((c) => {
    if (c.unread_attention_message_ids.length === 0) return c;
    changed = true;
    return { ...c, unread_attention_message_ids: [] };
  });
  return changed ? next : conversations;
}

export type StatusExpiryPreset = "30m" | "1h" | "4h" | "today" | "never";

export function computeStatusExpiryTimestamp(
  preset: StatusExpiryPreset,
  now: Date = new Date()
): string | null {
  if (preset === "never") return null;
  if (preset === "30m") return new Date(now.getTime() + 30 * 60_000).toISOString();
  if (preset === "1h") return new Date(now.getTime() + 60 * 60_000).toISOString();
  if (preset === "4h") return new Date(now.getTime() + 4 * 60 * 60_000).toISOString();
  const endOfDay = new Date(now.getTime());
  endOfDay.setHours(23, 59, 59, 0);
  if (endOfDay.getTime() <= now.getTime()) {
    endOfDay.setDate(endOfDay.getDate() + 1);
  }
  return endOfDay.toISOString();
}

export function formatStatusExpiryRemaining(
  expiresAt: string | null | undefined,
  now: Date = new Date()
): string | null {
  if (!expiresAt) return null;
  const ms = Date.parse(expiresAt);
  if (Number.isNaN(ms) || ms <= now.getTime()) return null;
  const totalMin = Math.max(1, Math.ceil((ms - now.getTime()) / 60_000));
  if (totalMin < 60) return `${totalMin}m`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}
