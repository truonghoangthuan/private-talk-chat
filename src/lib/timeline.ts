import type { MessageDto, PinnedMessageDto, UserProfileDto } from "./types";
import { formatFullMessageTimestamp } from "./formatting";

export interface TimelineMessageItem {
  kind: "message";
  message: MessageDto;
  isGroupedWithPrev: boolean;
}

export interface TimelineEpochMarkerItem {
  kind: "epoch_divider";
  id: string;
  epoch: number;
  label: string;
}

export interface TimelineUnreadDividerItem {
  kind: "unread_divider";
  id: string;
}

export type TimelineRenderItem =
  | TimelineMessageItem
  | TimelineEpochMarkerItem
  | TimelineUnreadDividerItem;

export interface ScrollFollowState {
  shouldAutoScroll: boolean;
  unseenCount: number;
}

export interface SearchHighlightSegment {
  text: string;
  isMatch: boolean;
}

const GROUP_WINDOW_MS = 120_000;
const SCROLL_BOTTOM_THRESHOLD_PX = 120;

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

export function buildTimelineItems(
  messages: MessageDto[],
  unreadDividerMessageId: string | null = null
): TimelineRenderItem[] {
  const items: TimelineRenderItem[] = [];

  for (let i = 0; i < messages.length; i += 1) {
    const current = messages[i];
    const prev = i > 0 ? messages[i - 1] : null;

    if (prev && current.epoch !== prev.epoch) {
      items.push({
        kind: "epoch_divider",
        id: `epoch-${current.epoch}-${current.id}`,
        epoch: current.epoch,
        label: `Epoch ${current.epoch} • Key rotated`,
      });
    }

    if (current.id === unreadDividerMessageId) {
      items.push({ kind: "unread_divider", id: `unread-${current.id}` });
    }

    const withinGroupWindow =
      prev !== null &&
      Math.abs(Date.parse(current.created_at) - Date.parse(prev.created_at)) <= GROUP_WINDOW_MS;

    const isGroupedWithPrev =
      prev !== null &&
      current.epoch === prev.epoch &&
      current.sender_id === prev.sender_id &&
      current.status === "verified" &&
      !current.is_removed &&
      prev.status === "verified" &&
      !prev.is_removed &&
      withinGroupWindow;

    items.push({
      kind: "message",
      message: current,
      isGroupedWithPrev,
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

export function upsertMessageWithReplySync(
  messages: MessageDto[],
  updated: MessageDto
): MessageDto[] {
  const exists = messages.some((m) => m.id === updated.id);
  const base = exists
    ? messages.map((m) => (m.id === updated.id ? updated : m))
    : [...messages, updated];

  const isRemoved = updated.is_removed || updated.status === "removed";
  const nextStatus = isRemoved ? "removed" : updated.status;

  return base.map((m) => {
    if (!m.reply_to || m.reply_to.message_id !== updated.id) return m;
    if (nextStatus !== "verified") {
      return {
        ...m,
        reply_to: {
          ...m.reply_to,
          status: nextStatus,
          text: null,
          has_attachment: false,
          attachment_mime: null,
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
    is_pinned: false,
    pinned_at: null,
    pinned_by_display_name: null,
    is_edited: false,
    edited_at: null,
    is_removed: false,
    removed_at: null,
    created_at: new Date().toISOString(),
    seen_by: [],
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
  if (updated.is_removed || updated.status !== "verified") {
    return pinned.filter((p) => p.message_id !== updated.id);
  }
  return pinned.map((p) =>
    p.message_id === updated.id ? { ...p, message: updated } : p
  );
}

export function buildConversationExportText(
  messages: MessageDto[],
  conversationTitle: string,
  exportedAt: Date = new Date(),
  use24Hour: boolean = false
): string {
  const header = `Bloop conversation export — ${conversationTitle}\nExported ${formatFullMessageTimestamp(
    exportedAt.toISOString(),
    use24Hour
  )}\n${"=".repeat(60)}`;

  if (messages.length === 0) {
    return `${header}\n(no messages)\n`;
  }

  const lines = messages.map((message) => {
    const timestamp = formatFullMessageTimestamp(message.created_at, use24Hour);
    let body: string;
    if (message.is_removed || message.status === "removed") {
      body = "Message removed";
    } else if (message.status === "verification_failed") {
      body = "Unverified message";
    } else {
      const parts: string[] = [];
      if (message.text) parts.push(message.text);
      if (message.attachment) parts.push(`[Attachment: ${message.attachment.file_name}]`);
      body = parts.length > 0 ? parts.join(" ") : "[Empty message]";
      if (message.is_edited) body += " (edited)";
    }
    return `[${timestamp}] ${message.sender_display_name}: ${body}`;
  });

  return `${header}\n${lines.join("\n")}\n`;
}

export function buildConversationExportFilename(
  conversationTitle: string,
  exportedAt: Date = new Date()
): string {
  const slug = conversationTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const datePart = exportedAt.toISOString().slice(0, 10);
  return `bloop-export-${slug || "conversation"}-${datePart}.txt`;
}

export function downloadTextFile(filename: string, content: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  try {
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  } catch {
    // Download unavailable in this environment; nothing to recover from.
  }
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

export function filterPinnedMessages(
  pinned: PinnedMessageDto[],
  query: string
): PinnedMessageDto[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return pinned;
  return pinned.filter((entry) => {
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
