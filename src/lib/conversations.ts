import type { ContactDto, ConversationAlertMode, ConversationDto, MessageDto } from "./types";

export interface ConversationPreviewLabel {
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

export function getConversationTitle(
  conv: ConversationDto,
  currentUserId: string
): string {
  if (conv.is_group) return conv.name || "Untitled Group";
  const peer = conv.members.find((m) => m.user_id !== currentUserId);
  return peer?.display_name || peer?.username || "Direct Chat";
}

export function filterConversations(
  conversations: ConversationDto[],
  query: string,
  currentUserId: string
): ConversationDto[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return conversations;
  return conversations.filter((conv) => {
    const title = getConversationTitle(conv, currentUserId).toLowerCase();
    const preview = (conv.latest_preview || "").toLowerCase();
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
  return { text: latestPreview || emptyPlaceholder, isDraft: false };
}

export function buildQuickSwitcherResults(
  conversations: ConversationDto[],
  query: string,
  currentUserId: string,
  pinnedIds: string[]
): ConversationDto[] {
  const ordered = sortConversationsForSidebar(conversations, pinnedIds);
  return filterConversations(ordered, query, currentUserId);
}

export function filterContacts(contacts: ContactDto[], query: string): ContactDto[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return contacts;
  return contacts.filter((c) => {
    const displayName = c.display_name.toLowerCase();
    const username = c.username.toLowerCase();
    return displayName.includes(needle) || username.includes(needle);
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

function messageMentionsUsername(
  text: string | null | undefined,
  username: string | undefined
): boolean {
  if (!text || !username) return false;
  const escaped = username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^A-Za-z0-9_])@${escaped}(?:$|[^A-Za-z0-9_])`, "i").test(text);
}

export function shouldShowMessageNotificationToast(
  message: MessageDto,
  currentUserId: string,
  selectedConversationId: string | null,
  mutedConversationIds: string[],
  alertMode?: ConversationAlertMode,
  currentUsername?: string
): boolean {
  if (message.sender_id === currentUserId) return false;
  if (message.is_removed || message.status !== "verified") return false;
  if (message.conversation_id === selectedConversationId) return false;
  if (alertMode === "muted" || mutedConversationIds.includes(message.conversation_id)) {
    return false;
  }
  if (alertMode === "mentions_only") {
    const isDirectReply = message.reply_to?.sender_id === currentUserId;
    const isMention = messageMentionsUsername(message.text, currentUsername);
    return isDirectReply || isMention;
  }
  return true;
}

export function buildMessageNotificationPreview(message: MessageDto): string {
  const trimmed = message.text?.trim();
  if (trimmed) {
    return trimmed.length > TOAST_PREVIEW_MAX_CHARS
      ? `${trimmed.slice(0, TOAST_PREVIEW_MAX_CHARS)}…`
      : trimmed;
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
  const nextPreview = msg.is_removed
    ? "Message removed"
    : msg.status === "verification_failed"
    ? "Verification failed — content blocked"
    : msg.text || (msg.attachment ? `[${msg.attachment.file_name}]` : target.latest_preview);

  const isLatestOrNewer =
    !target.latest_timestamp || msg.created_at >= target.latest_timestamp;
  const isStrictlyNewer =
    !target.latest_timestamp || msg.created_at > target.latest_timestamp;
  const alreadyCounted = countedMessageIds?.has(msg.id) ?? false;
  const shouldIncrementUnread =
    !msg.is_removed &&
    !msg.is_edited &&
    msg.sender_id !== currentUserId &&
    msg.conversation_id !== selectedConversationId &&
    !alreadyCounted &&
    isStrictlyNewer;

  const updated: ConversationDto = {
    ...target,
    latest_preview: isLatestOrNewer ? nextPreview : target.latest_preview,
    latest_timestamp: isLatestOrNewer ? msg.created_at : target.latest_timestamp,
    updated_at:
      msg.created_at > target.updated_at ? msg.created_at : target.updated_at,
    unread_count: shouldIncrementUnread
      ? target.unread_count + 1
      : msg.conversation_id === selectedConversationId && msg.sender_id !== currentUserId
      ? 0
      : target.unread_count,
  };

  const next = [...conversations];
  next[idx] = updated;
  next.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  return { next, found: true, incrementedUnread: shouldIncrementUnread };
}
