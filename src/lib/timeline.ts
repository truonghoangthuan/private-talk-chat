import type {
  MessageDto,
  PinnedMessageDto,
  SavedBookmarkDto,
  SeenReceiptDto,
  SharedMediaItemDto,
  TypingUserDto,
  UserProfileDto,
} from "./types";
import { formatCalendarDateDivider } from "./formatting";

interface TimelineMessageItem {
  kind: "message";
  message: MessageDto;
  isGroupedWithPrev: boolean;
  isGroupedWithNext: boolean;
  visibleSeenBy: SeenReceiptDto[];
}

interface TimelineDateDividerItem {
  kind: "date_divider";
  id: string;
  label: string;
}

interface TimelineUnreadDividerItem {
  kind: "unread_divider";
  id: string;
}

type TimelineRenderItem =
  | TimelineMessageItem
  | TimelineDateDividerItem
  | TimelineUnreadDividerItem;

interface ScrollFollowState {
  shouldAutoScroll: boolean;
  unseenCount: number;
}

interface SearchHighlightSegment {
  text: string;
  isMatch: boolean;
}

const GROUP_WINDOW_MS = 120_000;
const SCROLL_BOTTOM_THRESHOLD_PX = 120;
const EMPTY_SEEN_BY: SeenReceiptDto[] = [];

export function findUnreadDividerMessageId(
  messages: MessageDto[],
  unreadCount: number,
  currentUserId: string
): string | null {
  if (unreadCount <= 0 || messages.length === 0) return null;

  let remaining = unreadCount;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const candidate = messages[i];
    if (candidate.sender_id === currentUserId) continue;
    remaining -= 1;
    if (remaining === 0) return candidate.id;
  }

  const oldestFromOther = messages.find((m) => m.sender_id !== currentUserId);
  return oldestFromOther ? oldestFromOther.id : null;
}

function localCalendarDayKey(isoString: string): string {
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export type BubbleClusterPosition = "single" | "top" | "middle" | "bottom";

export function resolveBubbleClusterPosition(
  isGroupedWithPrev: boolean,
  isGroupedWithNext: boolean
): BubbleClusterPosition {
  if (isGroupedWithPrev && isGroupedWithNext) return "middle";
  if (!isGroupedWithPrev && isGroupedWithNext) return "top";
  if (isGroupedWithPrev && !isGroupedWithNext) return "bottom";
  return "single";
}

export function getBubbleRadiusClass(
  isOwn: boolean,
  isGroupedWithPrev: boolean,
  isGroupedWithNext: boolean
): string {
  const pos = resolveBubbleClusterPosition(isGroupedWithPrev, isGroupedWithNext);
  if (pos === "single") return "rounded-2xl";
  if (pos === "top") return isOwn ? "rounded-2xl rounded-br-md" : "rounded-2xl rounded-bl-md";
  if (pos === "middle") {
    return isOwn ? "rounded-2xl rounded-tr-md rounded-br-md" : "rounded-2xl rounded-tl-md rounded-bl-md";
  }
  return isOwn ? "rounded-2xl rounded-tr-md" : "rounded-2xl rounded-tl-md";
}

export function shouldAutoLoadEarlierMessages(
  scrollTop: number,
  prevScrollTop: number,
  hasMoreHistory: boolean,
  loadingEarlier: boolean
): boolean {
  return hasMoreHistory && !loadingEarlier && scrollTop <= 120 && scrollTop < prevScrollTop;
}

export function canGroupMessages(
  a: MessageDto,
  b: MessageDto,
  unreadDividerMessageId: string | null = null
): boolean {
  return (
    !a.system_notice &&
    !b.system_notice &&
    a.sender_id === b.sender_id &&
    a.epoch === b.epoch &&
    b.id !== unreadDividerMessageId &&
    a.status === "verified" &&
    !a.is_removed &&
    b.status === "verified" &&
    !b.is_removed &&
    localCalendarDayKey(a.created_at) === localCalendarDayKey(b.created_at) &&
    Math.abs(Date.parse(b.created_at) - Date.parse(a.created_at)) <= GROUP_WINDOW_MS
  );
}

export function buildTimelineItems(
  messages: MessageDto[],
  unreadDividerMessageId: string | null = null,
  referenceNow: Date = new Date(),
  currentUserId?: string
): TimelineRenderItem[] {
  const visibleSeenByIndex: SeenReceiptDto[][] = new Array(messages.length);
  const placedReaders = new Set<string>();
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const rawSeen = messages[i].seen_by;
    if (rawSeen.length === 0) {
      visibleSeenByIndex[i] = EMPTY_SEEN_BY;
      continue;
    }
    const visible: SeenReceiptDto[] = [];
    for (const receipt of rawSeen) {
      if (currentUserId && receipt.user_id === currentUserId) continue;
      if (placedReaders.has(receipt.user_id)) continue;
      placedReaders.add(receipt.user_id);
      visible.push(receipt);
    }
    visibleSeenByIndex[i] = visible.length > 0 ? visible : EMPTY_SEEN_BY;
  }

  const items: TimelineRenderItem[] = [];
  let prevDayKey: string | null = null;

  for (let i = 0; i < messages.length; i += 1) {
    const current = messages[i];
    const prev = i > 0 ? messages[i - 1] : null;
    const next = i + 1 < messages.length ? messages[i + 1] : null;
    const dayKey = localCalendarDayKey(current.created_at);

    if (dayKey && dayKey !== prevDayKey) {
      items.push({
        kind: "date_divider",
        id: `date-${dayKey}`,
        label: formatCalendarDateDivider(current.created_at, referenceNow),
      });
      prevDayKey = dayKey;
    }

    if (current.id === unreadDividerMessageId) {
      items.push({ kind: "unread_divider", id: `unread-${current.id}` });
    }

    const isGroupedWithPrev =
      prev !== null && canGroupMessages(prev, current, unreadDividerMessageId);
    const isGroupedWithNext =
      next !== null && canGroupMessages(current, next, unreadDividerMessageId);

    items.push({
      kind: "message",
      message: current,
      isGroupedWithPrev,
      isGroupedWithNext,
      visibleSeenBy: visibleSeenByIndex[i],
    });
  }

  return items;
}

export function hasMoreOlderMessages(fetchedCount: number, limit: number): boolean {
  return fetchedCount >= limit;
}

export function mergeOlderMessages(
  existing: MessageDto[],
  older: MessageDto[]
): MessageDto[] {
  const existingIds = new Set(existing.map((m) => m.id));
  const newOlder = older.filter((m) => !existingIds.has(m.id));
  if (newOlder.length === 0) return existing;
  return [...newOlder, ...existing];
}

function sameSeenBy(a: SeenReceiptDto[], b: SeenReceiptDto[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].user_id !== b[i].user_id || a[i].seen_at !== b[i].seen_at) {
      return false;
    }
  }
  return true;
}

function sameMessageSurface(a: MessageDto, b: MessageDto): boolean {
  if (a === b) return true;
  if (
    a.text !== b.text ||
    a.status !== b.status ||
    a.is_edited !== b.is_edited ||
    a.edited_at !== b.edited_at ||
    a.is_removed !== b.is_removed ||
    a.removed_at !== b.removed_at ||
    a.is_pinned !== b.is_pinned ||
    a.pinned_at !== b.pinned_at ||
    a.pinned_by_display_name !== b.pinned_by_display_name ||
    a.expires_at !== b.expires_at ||
    a.attachment?.mime_type !== b.attachment?.mime_type ||
    a.attachment?.is_spoiler !== b.attachment?.is_spoiler ||
    a.attachment?.width !== b.attachment?.width ||
    a.attachment?.height !== b.attachment?.height ||
    a.reactions.length !== b.reactions.length ||
    !sameSeenBy(a.seen_by, b.seen_by)
  ) {
    return false;
  }
  for (let i = 0; i < a.reactions.length; i += 1) {
    const ar = a.reactions[i];
    const br = b.reactions[i];
    if (ar.emoji !== br.emoji || ar.count !== br.count || ar.reacted_by_me !== br.reacted_by_me) {
      return false;
    }
  }
  if (a.poll !== b.poll && JSON.stringify(a.poll) !== JSON.stringify(b.poll)) return false;
  if (a.reply_to !== b.reply_to && JSON.stringify(a.reply_to) !== JSON.stringify(b.reply_to)) {
    return false;
  }
  if (
    a.system_notice !== b.system_notice &&
    JSON.stringify(a.system_notice) !== JSON.stringify(b.system_notice)
  ) {
    return false;
  }
  return true;
}

export function applyReadReceiptsBatch(
  messages: MessageDto[],
  receipts: Array<{ message_id: string; seen_by: SeenReceiptDto[] }>
): MessageDto[] {
  if (receipts.length === 0 || messages.length === 0) return messages;
  const byId = new Map<string, SeenReceiptDto[]>();
  for (const r of receipts) {
    byId.set(r.message_id, r.seen_by);
  }
  let changed = false;
  const next = messages.map((m) => {
    const nextSeen = byId.get(m.id);
    if (!nextSeen || sameSeenBy(m.seen_by, nextSeen)) return m;
    changed = true;
    return { ...m, seen_by: nextSeen };
  });
  return changed ? next : messages;
}

export function pruneExpiredMessageUiState<TToast extends { id?: string; conversationId: string }>(
  input: {
    bookmarks: SavedBookmarkDto[];
    replyingTo: MessageDto | null;
    toasts: TToast[];
    lightboxMessageId: string | null;
  },
  expiredBatches: Array<{ conversation_id: string; message_ids: string[] }>
): {
  bookmarks: SavedBookmarkDto[];
  replyingTo: MessageDto | null;
  toasts: TToast[];
  lightboxMessageId: string | null;
} {
  const expiredIds = new Set<string>();
  for (const batch of expiredBatches) {
    for (const mid of batch.message_ids) {
      expiredIds.add(mid);
    }
  }
  if (expiredIds.size === 0) return input;
  return {
    bookmarks: input.bookmarks.filter((b) => !expiredIds.has(b.message_id)),
    replyingTo: input.replyingTo && expiredIds.has(input.replyingTo.id) ? null : input.replyingTo,
    toasts: input.toasts.filter((t) => !(t.id && expiredIds.has(t.id))),
    lightboxMessageId:
      input.lightboxMessageId && expiredIds.has(input.lightboxMessageId)
        ? null
        : input.lightboxMessageId,
  };
}

export function pruneConversationRemovalState<TToast extends { conversationId: string }>(
  input: {
    typingByConv: Record<string, TypingUserDto[]>;
    bookmarks: SavedBookmarkDto[];
    toasts: TToast[];
    replyingTo: MessageDto | null;
  },
  conversationId: string
): {
  typingByConv: Record<string, TypingUserDto[]>;
  bookmarks: SavedBookmarkDto[];
  toasts: TToast[];
  replyingTo: MessageDto | null;
} {
  const nextTyping =
    conversationId in input.typingByConv ? { ...input.typingByConv } : input.typingByConv;
  if (conversationId in nextTyping) {
    delete nextTyping[conversationId];
  }
  return {
    typingByConv: nextTyping,
    bookmarks: input.bookmarks.filter((b) => b.conversation_id !== conversationId),
    toasts: input.toasts.filter((t) => t.conversationId !== conversationId),
    replyingTo:
      input.replyingTo && input.replyingTo.conversation_id === conversationId
        ? null
        : input.replyingTo,
  };
}

export function upsertMessageWithReplySync(
  messages: MessageDto[],
  updated: MessageDto
): MessageDto[] {
  const existingIdx = messages.findIndex((m) => m.id === updated.id);
  const targetUnchanged =
    existingIdx !== -1 && sameMessageSurface(messages[existingIdx], updated);

  const isRemoved = updated.is_removed || updated.status === "removed";
  const nextStatus = isRemoved ? "removed" : updated.status;

  let anyReplyChanged = false;
  for (const m of messages) {
    if (!m.reply_to || m.reply_to.message_id !== updated.id) continue;
    if (nextStatus !== "verified") {
      if (
        m.reply_to.status !== nextStatus ||
        m.reply_to.text !== null ||
        m.reply_to.quoted_text !== null ||
        m.reply_to.has_attachment !== false
      ) {
        anyReplyChanged = true;
        break;
      }
    } else if (
      m.reply_to.status !== "verified" ||
      m.reply_to.text !== updated.text ||
      m.reply_to.has_attachment !== Boolean(updated.attachment) ||
      m.reply_to.attachment_mime !== (updated.attachment?.mime_type ?? null) ||
      m.reply_to.attachment_is_spoiler !== Boolean(updated.attachment?.is_spoiler) ||
      m.reply_to.is_edited !== updated.is_edited
    ) {
      anyReplyChanged = true;
      break;
    }
  }

  if (targetUnchanged && !anyReplyChanged) {
    return messages;
  }

  const base =
    existingIdx !== -1
      ? targetUnchanged
        ? messages
        : messages.map((m) => (m.id === updated.id ? updated : m))
      : [...messages, updated];

  if (!anyReplyChanged) {
    return base;
  }

  return base.map((m) => {
    if (!m.reply_to || m.reply_to.message_id !== updated.id) return m;
    if (nextStatus !== "verified") {
      return {
        ...m,
        reply_to: {
          ...m.reply_to,
          status: nextStatus,
          text: null,
          quoted_text: null,
          has_attachment: false,
          attachment_mime: null,
          attachment_is_spoiler: false,
        },
      };
    }
    return {
      ...m,
      reply_to: {
        ...m.reply_to,
        status: "verified",
        text: updated.text,
        has_attachment: Boolean(updated.attachment),
        attachment_mime: updated.attachment?.mime_type ?? null,
        attachment_is_spoiler: Boolean(updated.attachment?.is_spoiler),
        is_edited: updated.is_edited,
      },
    };
  });
}

export function createOptimisticMessage(params: {
  conversationId: string;
  user: UserProfileDto;
  text: string;
  epoch: number;
  replyingTo: MessageDto | null;
  clientId?: string;
}): MessageDto {
  const id =
    params.clientId ??
    (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? `optimistic-${crypto.randomUUID()}`
      : `optimistic-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  return {
    id,
    conversation_id: params.conversationId,
    sender_id: params.user.id,
    sender_username: params.user.username,
    sender_display_name: params.user.display_name,
    sender_avatar_url: params.user.avatar_url,
    epoch: params.epoch,
    status: "verified",
    text: params.text,
    attachment: null,
    reply_to: params.replyingTo
      ? {
          message_id: params.replyingTo.id,
          sender_id: params.replyingTo.sender_id,
          sender_display_name: params.replyingTo.sender_display_name,
          status: params.replyingTo.status,
          text: params.replyingTo.text,
          has_attachment: Boolean(params.replyingTo.attachment),
          attachment_mime: params.replyingTo.attachment?.mime_type ?? null,
          is_edited: params.replyingTo.is_edited,
        }
      : null,
    is_forwarded: false,
    is_pinned: false,
    pinned_at: null,
    pinned_by_display_name: null,
    is_edited: false,
    edited_at: null,
    is_removed: false,
    removed_at: null,
    created_at: new Date().toISOString(),
    seen_by: [],
    reactions: [],
    poll: null,
    pending: true,
  };
}

export function reconcileOptimisticMessage(
  messages: MessageDto[],
  optimisticId: string,
  confirmed: MessageDto
): MessageDto[] {
  const alreadyPresent = messages.some((m) => m.id === confirmed.id);
  const replaced = alreadyPresent
    ? messages.filter((m) => m.id !== optimisticId)
    : messages.map((m) => (m.id === optimisticId ? confirmed : m));
  return upsertMessageWithReplySync(replaced, confirmed);
}

export function removeOptimisticMessage(
  messages: MessageDto[],
  optimisticId: string
): MessageDto[] {
  if (!messages.some((m) => m.id === optimisticId)) return messages;
  return messages.filter((m) => m.id !== optimisticId);
}

export function getMessageCopyText(message: MessageDto): string | null {
  if (message.is_removed || message.status !== "verified") return null;
  const trimmed = message.text?.trim();
  return trimmed ? trimmed : null;
}

export function syncPinnedMessage(
  pinned: PinnedMessageDto[],
  updated: MessageDto
): PinnedMessageDto[] {
  if (!pinned.some((p) => p.message_id === updated.id)) {
    return pinned;
  }
  if (updated.is_removed || updated.status !== "verified") {
    return pinned.filter((p) => p.message_id !== updated.id);
  }
  return pinned.map((p) =>
    p.message_id === updated.id ? { ...p, message: updated } : p
  );
}

export function isScrolledNearBottom(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
  thresholdPx: number = SCROLL_BOTTOM_THRESHOLD_PX
): boolean {
  const distanceFromBottom = scrollHeight - scrollTop - clientHeight;
  return distanceFromBottom <= thresholdPx;
}

export function respectReducedMotion(behavior: ScrollBehavior): ScrollBehavior {
  return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : behavior;
}

export function getTimelineScrollBehavior(
  prevMessageCount: number,
  nextMessageCount: number
): ScrollBehavior {
  return prevMessageCount === 0 && nextMessageCount > 0 ? "auto" : "smooth";
}

export function computeScrollFollowState(
  prevMessageCount: number,
  nextMessageCount: number,
  wasNearBottom: boolean,
  prevUnseenCount: number
): ScrollFollowState {
  const added = Math.max(0, nextMessageCount - prevMessageCount);
  if (wasNearBottom || added === 0) {
    return { shouldAutoScroll: true, unseenCount: 0 };
  }
  return { shouldAutoScroll: false, unseenCount: prevUnseenCount + added };
}

export function shouldShowScrollToBottomButton(
  isNearBottom: boolean,
  unseenCount: number
): boolean {
  return !isNearBottom && unseenCount === 0;
}

type PinnedMessageBlockReason = "removed" | "expired" | "verification_failed";

export function getPinnedMessageBlockReason(
  entry: PinnedMessageDto,
  nowMs: number = Date.now()
): PinnedMessageBlockReason | null {
  const { message } = entry;
  if (message.is_removed || message.status === "removed") {
    return "removed";
  }
  if (
    message.status === "expired" ||
    (message.expires_at != null && Date.parse(message.expires_at) <= nowMs)
  ) {
    return "expired";
  }
  if (message.status !== "verified") {
    return "verification_failed";
  }
  return null;
}

export function filterPinnedMessages(
  pinned: PinnedMessageDto[],
  query: string
): PinnedMessageDto[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return pinned;
  return pinned.filter((entry) => {
    if (getPinnedMessageBlockReason(entry) !== null) return false;
    const text = (entry.message.text || "").toLowerCase();
    const sender = entry.message.sender_display_name.toLowerCase();
    return text.includes(needle) || sender.includes(needle);
  });
}

export function findMessageSearchMatches(
  messages: MessageDto[],
  query: string
): string[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  return messages
    .filter((m) => getMessageCopyText(m)?.toLowerCase().includes(needle))
    .map((m) => m.id);
}

export function splitTextForSearchHighlight(
  text: string,
  query: string
): SearchHighlightSegment[] {
  if (!text) return [];
  const trimmedQuery = query.trim();
  if (!trimmedQuery) return [{ text, isMatch: false }];

  const lowerText = text.toLowerCase();
  const lowerQuery = trimmedQuery.toLowerCase();
  const segments: SearchHighlightSegment[] = [];
  let index = 0;

  while (index < text.length) {
    const matchIndex = lowerText.indexOf(lowerQuery, index);
    if (matchIndex === -1) {
      segments.push({ text: text.slice(index), isMatch: false });
      break;
    }
    if (matchIndex > index) {
      segments.push({ text: text.slice(index, matchIndex), isMatch: false });
    }
    const matchEnd = matchIndex + trimmedQuery.length;
    segments.push({ text: text.slice(matchIndex, matchEnd), isMatch: true });
    index = matchEnd;
  }

  return segments;
}

export function shouldSubmitMessageEditOnKeyDown(key: string, shiftKey: boolean): boolean {
  return key === "Enter" && !shiftKey;
}

export function findLastEditableOwnMessageId(
  messages: MessageDto[],
  currentUserId: string
): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const candidate = messages[i];
    if (candidate.sender_id !== currentUserId) continue;
    if (candidate.is_removed || candidate.status !== "verified") continue;
    if (!candidate.text) continue;
    return candidate.id;
  }
  return null;
}

export function shouldOpenMediaLightbox(mimeType: string): boolean {
  return mimeType.startsWith("image/");
}

export const MIN_LIGHTBOX_ZOOM = 1;
export const MAX_LIGHTBOX_ZOOM = 4;
const LIGHTBOX_ZOOM_STEP = 0.25;
const LIGHTBOX_WHEEL_ZOOM_SENSITIVITY = 0.0015;

export interface LightboxPanOffset {
  x: number;
  y: number;
}

export function clampLightboxPan(
  offset: LightboxPanOffset,
  zoom: number,
  imageWidth: number,
  imageHeight: number,
  viewportWidth: number,
  viewportHeight: number
): LightboxPanOffset {
  if (
    !Number.isFinite(zoom) ||
    zoom <= MIN_LIGHTBOX_ZOOM ||
    imageWidth <= 0 ||
    imageHeight <= 0 ||
    viewportWidth <= 0 ||
    viewportHeight <= 0
  ) {
    return { x: 0, y: 0 };
  }
  const maxX = Math.max(0, (imageWidth * zoom - viewportWidth) / 2);
  const maxY = Math.max(0, (imageHeight * zoom - viewportHeight) / 2);
  const clamp = (val: number, max: number) => {
    const safe = Number.isFinite(val) ? val : 0;
    const clamped = Math.max(-max, Math.min(max, safe));
    return clamped === 0 ? 0 : clamped;
  };
  return {
    x: clamp(offset.x, maxX),
    y: clamp(offset.y, maxY),
  };
}

export function clampLightboxZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return MIN_LIGHTBOX_ZOOM;
  return Math.min(MAX_LIGHTBOX_ZOOM, Math.max(MIN_LIGHTBOX_ZOOM, zoom));
}

export function stepLightboxZoom(current: number, direction: 1 | -1): number {
  return clampLightboxZoom(current + direction * LIGHTBOX_ZOOM_STEP);
}

export function zoomFromWheelDelta(current: number, deltaY: number): number {
  return clampLightboxZoom(current - deltaY * LIGHTBOX_WHEEL_ZOOM_SENSITIVITY);
}

export function toggleDoubleClickZoom(current: number): number {
  return current > MIN_LIGHTBOX_ZOOM ? MIN_LIGHTBOX_ZOOM : 2;
}

export interface ConversationMediaGalleryItem {
  messageId: string;
  conversationId: string;
  createdAt: string;
  kind: "image" | "video";
  mimeType: string;
  fileName: string;
  mediaUrl: string;
  sizeBytes: number;
  isSpoiler?: boolean;
}

export function buildConversationMediaGallery(
  messages: MessageDto[],
  sharedMedia: SharedMediaItemDto[] = [],
  conversationId: string = ""
): ConversationMediaGalleryItem[] {
  const excludedIds = new Set<string>();
  const byId = new Map<string, ConversationMediaGalleryItem>();

  for (const m of messages) {
    if (m.is_removed || m.status !== "verified") {
      excludedIds.add(m.id);
      continue;
    }
    const att = m.attachment;
    if (
      !att ||
      att.is_executable ||
      !att.media_url ||
      (att.kind !== "image" && att.kind !== "video")
    ) {
      continue;
    }
    byId.set(m.id, {
      messageId: m.id,
      conversationId: m.conversation_id,
      createdAt: m.created_at,
      kind: att.kind,
      mimeType: att.mime_type,
      fileName: att.file_name,
      mediaUrl: att.media_url,
      sizeBytes: att.size_bytes,
      isSpoiler: Boolean(att.is_spoiler),
    });
  }

  for (const item of sharedMedia) {
    if (excludedIds.has(item.message_id) || byId.has(item.message_id) || !item.media_url) {
      continue;
    }
    byId.set(item.message_id, {
      messageId: item.message_id,
      conversationId,
      createdAt: item.created_at,
      kind: item.kind,
      mimeType: item.mime_type,
      fileName: item.file_name,
      mediaUrl: item.media_url,
      sizeBytes: item.size_bytes,
      isSpoiler: Boolean(item.is_spoiler),
    });
  }

  return Array.from(byId.values()).sort((a, b) => {
    const timeCmp = a.createdAt.localeCompare(b.createdAt);
    return timeCmp !== 0 ? timeCmp : a.messageId.localeCompare(b.messageId);
  });
}

export function resolveLightboxStepIndex(
  currentIndex: number,
  total: number,
  direction: 1 | -1
): number {
  if (total <= 0) return -1;
  return Math.min(total - 1, Math.max(0, currentIndex + direction));
}

export function reconcileLightboxAfterRemoval(
  items: ConversationMediaGalleryItem[],
  activeMessageId: string | null,
  previousIndex: number
): string | null {
  if (!activeMessageId || items.length === 0) return null;
  if (items.some((i) => i.messageId === activeMessageId)) return activeMessageId;
  const clamped = Math.min(Math.max(0, previousIndex), items.length - 1);
  return items[clamped].messageId;
}

type MessageDeliveryState = "queued" | "sending" | "failed" | "sent" | "seen";

export function resolveMessageDeliveryState(
  message: MessageDto,
  isOwn: boolean
): MessageDeliveryState | null {
  if (!isOwn) return null;
  if (message.outboxStatus === "queued") return "queued";
  if (message.outboxStatus === "sending") return "sending";
  if (message.outboxStatus === "failed") return "failed";
  if (message.pending) return "sending";
  if (message.status !== "verified" || message.is_removed) return null;
  if (message.seen_by.length > 0) return "seen";
  return "sent";
}

const DOUBLE_CLICK_REPLY_IGNORED_TAGS = new Set([
  "A",
  "BUTTON",
  "INPUT",
  "TEXTAREA",
  "SELECT",
  "CODE",
  "PRE",
  "IMG",
  "VIDEO",
  "AUDIO",
  "LABEL",
  "OPTION",
]);

export function shouldTriggerDoubleClickReply(params: {
  message: MessageDto;
  editing: boolean;
  selectionMode: boolean;
  targetTagName?: string | null;
  hasInteractiveAncestor: boolean;
  selectedText: string;
}): boolean {
  const { message, editing, selectionMode, targetTagName, hasInteractiveAncestor, selectedText } =
    params;
  if (
    message.status !== "verified" ||
    message.is_removed ||
    Boolean(message.pending) ||
    Boolean(message.outboxStatus) ||
    editing ||
    selectionMode
  ) {
    return false;
  }
  if (hasInteractiveAncestor) return false;
  if (targetTagName && DOUBLE_CLICK_REPLY_IGNORED_TAGS.has(targetTagName.toUpperCase())) {
    return false;
  }
  if (selectedText.trim().length > 0) return false;
  return true;
}
