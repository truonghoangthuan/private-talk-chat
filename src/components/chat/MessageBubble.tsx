import { lazy, memo, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, AtSign, BarChart3, Bookmark, Check, Copy, Download, FileText, Forward, Image as ImageIcon, Pencil, Pin, PinOff, Quote, Reply, ShieldAlert, SmilePlus, Timer, Trash2, Users, X } from "lucide-react";
import { extractErrorMessage, handleExternalLinkClick, tauriClient } from "../../lib/tauri-client";
import type { MessageDto, SeenReceiptDto } from "../../lib/types";
import { extractSelectedMessageQuote, scheduleTextareaResize } from "../../lib/composer";
import { formatReactionTooltip, resolveQuickReactionEmojis } from "../../lib/reactions";
import { resolveUserDisplayName } from "../../lib/conversations";

const EmojiPickerPopover = lazy(() =>
  import("../common/EmojiPickerPopover").then((m) => ({ default: m.EmojiPickerPopover }))
);
import { formatDisappearingTimerLongLabel, formatRemainingExpiryLabel, formatSpoilerMediaLabel, maskSpoilersInText, messageMentionsAll } from "../../lib/formatting";
import {
  formatAttachmentSize,
  formatClockTime,
  formatFullMessageTimestamp,
  formatMessageTimestamp,
  getAttachmentExtensionBadge,
  getMessageCopyText,
  messageMentionsUser,
  resolveMessageBubbleEscapeAction,
  resolveMessageDeliveryState,
  shouldSubmitMessageEditOnKeyDown,
  shouldTriggerDoubleClickReply,
} from "../../lib/ui-polish";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import type { ProfilePreviewTarget } from "../common/UserProfileCard";
import { FormattedMessageText } from "./FormattedMessageText";
import { MediaViewer } from "./MediaViewer";

interface MessageBubbleProps {
  message: MessageDto;
  isOwn: boolean;
  isGroupedWithPrev?: boolean;
  isGroupedWithNext?: boolean;
  visibleSeenBy?: SeenReceiptDto[];
  isHighlighted?: boolean;
  /** Active in-conversation search query (issue #65); matches render with a `<mark>` highlight. */
  searchQuery?: string;
  /** Current viewer's own username (issue #102), used to detect and call out an "@mention" of them in a received message. */
  currentUsername?: string;
  currentUserId?: string;
  isGroup?: boolean;
  /** Render timestamps in 24-hour time instead of 12-hour AM/PM (issue #108). */
  use24Hour?: boolean;
  onEdit: (messageId: string, newText: string) => Promise<void>;
  onRemove: (messageId: string) => Promise<void>;
  onReply: (message: MessageDto, quotedText?: string | null) => void;
  onTogglePin: (message: MessageDto) => Promise<void>;
  onToggleReaction?: (messageId: string, emoji: string) => Promise<void>;
  isBookmarked?: boolean;
  onToggleBookmark?: (message: MessageDto) => Promise<void>;
  onJumpToMessage?: (messageId: string) => void;
  /** Set by the parent (issue #98) when this message should immediately enter edit mode — e.g. via the composer's "ArrowUp to edit last message" shortcut. */
  isAutoEdit?: boolean;
  /** Called once `isAutoEdit` has been consumed, so the parent can clear it and avoid re-triggering. */
  onAutoEditConsumed?: () => void;
  onRetryOutbox?: (clientId: string) => void;
  onCancelOutbox?: (clientId: string) => void;
  selectionMode?: boolean;
  isSelected?: boolean;
  onToggleSelect?: (messageId: string) => void;
  onForwardMessage?: (message: MessageDto) => void;
  onOpenLightbox?: (messageId: string) => void;
  groupHostId?: string | null;
  quickReactionEmojis?: string[];
  onCustomizeQuickReactions?: () => void;
  onVotePoll?: (messageId: string, optionIndices: number[]) => Promise<void>;
  onClosePoll?: (messageId: string) => Promise<void>;
  isLiveArrival?: boolean;
  expiryNowMs?: number;
  spoilerResetVersion?: number;
  contactNicknames?: Record<string, string>;
  onAvatarClick?: (target: ProfilePreviewTarget, anchorRect: DOMRect) => void;
}

export interface BuildMessageContextMenuParams {
  menuOpen: boolean;
  isOwn: boolean;
  message: MessageDto;
  isBookmarked?: boolean;
  isSelected?: boolean;
  selectedQuote?: string | null;
  copyText?: string | null;
  hasReactionHandler?: boolean;
  onReact?: () => void;
  onReply?: (message: MessageDto, quotedText?: string | null) => void;
  onQuoteReply?: () => void;
  onCopy?: () => void;
  onTogglePin?: (message: MessageDto) => Promise<void> | void;
  onToggleBookmark?: (message: MessageDto) => Promise<void> | void;
  onForwardMessage?: (message: MessageDto) => void;
  onToggleSelect?: (messageId: string) => void;
  onEditStart?: () => void;
  onConfirmRemove?: () => void;
}

export function buildMessageContextMenuItems({
  menuOpen,
  isOwn,
  message,
  isBookmarked = false,
  isSelected = false,
  selectedQuote = null,
  copyText = null,
  hasReactionHandler = false,
  onReact,
  onReply,
  onQuoteReply,
  onCopy,
  onTogglePin,
  onToggleBookmark,
  onForwardMessage,
  onToggleSelect,
  onEditStart,
  onConfirmRemove,
}: BuildMessageContextMenuParams): ContextMenuItem[] {
  if (!menuOpen) return [];
  const items: ContextMenuItem[] = [];
  if (hasReactionHandler && onReact) {
    items.push({
      id: "react",
      label: "Add reaction",
      icon: <SmilePlus className="w-3.5 h-3.5" />,
      onSelect: onReact,
    });
  }
  if (onReply) {
    items.push({
      id: "reply",
      label: "Reply",
      icon: <Reply className="w-3.5 h-3.5" />,
      onSelect: () => onReply(message),
    });
  }
  if (selectedQuote && onQuoteReply) {
    items.push({
      id: "quote_reply",
      label: "Quote & Reply",
      icon: <Quote className="w-3.5 h-3.5" />,
      onSelect: onQuoteReply,
    });
  }
  if (copyText && onCopy) {
    items.push({
      id: "copy",
      label: "Copy text",
      icon: <Copy className="w-3.5 h-3.5" />,
      onSelect: onCopy,
    });
  }
  if (onTogglePin) {
    items.push({
      id: "pin",
      label: message.is_pinned ? "Unpin message" : "Pin message",
      icon: message.is_pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />,
      onSelect: () => void onTogglePin(message),
    });
  }
  if (onToggleBookmark) {
    items.push({
      id: "bookmark",
      label: isBookmarked ? "Unsave message" : "Save message",
      icon: <Bookmark className={`w-3.5 h-3.5 ${isBookmarked ? "fill-current" : ""}`} />,
      onSelect: () => void onToggleBookmark(message),
    });
  }
  if (onForwardMessage && !message.poll) {
    items.push({
      id: "forward",
      label: "Forward",
      icon: <Forward className="w-3.5 h-3.5" />,
      onSelect: () => onForwardMessage(message),
    });
  }
  if (onToggleSelect) {
    items.push({
      id: "select",
      label: isSelected ? "Deselect" : "Select",
      icon: <Check className="w-3.5 h-3.5" />,
      onSelect: () => onToggleSelect(message.id),
    });
  }
  if (isOwn && message.text && !message.poll && onEditStart) {
    items.push({
      id: "edit",
      label: "Edit message",
      icon: <Pencil className="w-3.5 h-3.5" />,
      onSelect: onEditStart,
    });
  }
  if (isOwn && onConfirmRemove) {
    items.push({
      id: "remove",
      label: "Remove message",
      icon: <Trash2 className="w-3.5 h-3.5" />,
      danger: true,
      onSelect: onConfirmRemove,
    });
  }
  return items;
}

export const MessageBubble = memo(function MessageBubble({
  message,
  isOwn,
  isGroupedWithPrev = false,
  isGroupedWithNext = false,
  visibleSeenBy,
  isHighlighted = false,
  searchQuery = "",
  currentUsername = "",
  currentUserId = "",
  isGroup = false,
  use24Hour = false,
  onEdit,
  onRemove,
  onReply,
  onTogglePin,
  onToggleReaction,
  isBookmarked = false,
  onToggleBookmark,
  onJumpToMessage,
  isAutoEdit = false,
  onAutoEditConsumed,
  onRetryOutbox,
  onCancelOutbox,
  selectionMode = false,
  isSelected = false,
  onToggleSelect,
  onForwardMessage,
  onOpenLightbox,
  groupHostId = null,
  quickReactionEmojis,
  onCustomizeQuickReactions,
  onVotePoll,
  onClosePoll,
  isLiveArrival = false,
  expiryNowMs,
  spoilerResetVersion = 0,
  contactNicknames,
  onAvatarClick,
}: MessageBubbleProps) {
  const renderedSeenBy = visibleSeenBy ?? message.seen_by;
  const senderDisplay = resolveUserDisplayName(
    message.sender_id,
    message.sender_display_name,
    contactNicknames
  );
  const [editing, setEditing] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [draftText, setDraftText] = useState(message.text || "");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [senderAvatarFailed, setSenderAvatarFailed] = useState(false);
  const [failedSeenAvatars, setFailedSeenAvatars] = useState<Set<string>>(() => new Set());
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  const [reactionPickerOpen, setReactionPickerOpen] = useState(false);
  const [showAllReactions, setShowAllReactions] = useState(false);
  const [reactionPickerPos, setReactionPickerPos] = useState<{ left: number; top: number } | null>(null);
  const [savingFile, setSavingFile] = useState(false);
  const [confirmExecSave, setConfirmExecSave] = useState(false);
  const [fileSaveError, setFileSaveError] = useState<string | null>(null);
  const [selectedQuote, setSelectedQuote] = useState<string | null>(null);
  const editTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastEditHeightRef = useRef<number>(0);
  const editResizeCancelRef = useRef<(() => void) | null>(null);
  const reactionPickerRef = useRef<HTMLDivElement | null>(null);
  const reactionTriggerRef = useRef<HTMLButtonElement | null>(null);

  useLayoutEffect(() => {
    if (!reactionPickerOpen || typeof window === "undefined") {
      setReactionPickerPos(null);
      return;
    }
    const trigger = reactionTriggerRef.current;
    const picker = reactionPickerRef.current;
    if (!trigger || !picker) return;
    const tr = trigger.getBoundingClientRect();
    const pr = picker.getBoundingClientRect();
    const pad = 8;
    const gap = 6;
    const aboveTop = tr.top - pr.height - gap;
    const rawTop = aboveTop >= pad ? aboveTop : tr.bottom + gap;
    const top = Math.max(pad, Math.min(rawTop, window.innerHeight - pr.height - pad));
    const rawLeft = isOwn ? tr.right - pr.width : tr.left;
    const left = Math.max(pad, Math.min(rawLeft, window.innerWidth - pr.width - pad));
    setReactionPickerPos({ left, top });
  }, [reactionPickerOpen, showAllReactions, isOwn]);

  useEffect(() => {
    if (!reactionPickerOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        reactionPickerRef.current &&
        !reactionPickerRef.current.contains(target) &&
        !(reactionTriggerRef.current && reactionTriggerRef.current.contains(target))
      ) {
        setReactionPickerOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setReactionPickerOpen(false);
      }
    };
    const handleDismiss = () => setReactionPickerOpen(false);
    document.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", handleDismiss, true);
    window.addEventListener("resize", handleDismiss);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleDismiss, true);
      window.removeEventListener("resize", handleDismiss);
    };
  }, [reactionPickerOpen]);

  const copyText = getMessageCopyText(message);

  // Enter edit mode automatically when the parent flags this message via
  // the composer's "ArrowUp to edit last message" shortcut (issue #98),
  // instead of requiring a hover + click on a message that may have
  // scrolled out of view. `onAutoEditConsumed` is called right away so
  // the parent clears the flag and this effect doesn't re-fire.
  useEffect(() => {
    if (!isAutoEdit) return;
    setDraftText(message.text || "");
    setEditing(true);
    onAutoEditConsumed?.();
  }, [isAutoEdit, message.text, onAutoEditConsumed]);

  const resizeEditTextarea = (shouldShrinkCheck = false) => {
    const el = editTextareaRef.current;
    if (!el) return;
    editResizeCancelRef.current?.();
    editResizeCancelRef.current = scheduleTextareaResize(
      el,
      lastEditHeightRef,
      window.requestAnimationFrame.bind(window),
      window.cancelAnimationFrame.bind(window),
      160,
      shouldShrinkCheck
    );
  };

  // Autosize once the textarea mounts (editing starts) so an existing
  // multi-line message doesn't open clipped to a single row.
  useEffect(() => {
    if (editing) {
      resizeEditTextarea(true);
    } else {
      lastEditHeightRef.current = 0;
    }
    return () => {
      editResizeCancelRef.current?.();
      editResizeCancelRef.current = null;
    };
  }, [editing]);

  const effectiveExpiryNowMs = expiryNowMs && expiryNowMs > 0 ? expiryNowMs : Date.now();
  const expiryLabel = useMemo(
    () =>
      message.expires_at
        ? formatRemainingExpiryLabel(message.expires_at, new Date(effectiveExpiryNowMs))
        : null,
    [message.expires_at, effectiveExpiryNowMs]
  );

  const handleCopy = async () => {
    if (!copyText) return;
    try {
      await navigator.clipboard.writeText(copyText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard access unavailable; silently ignore (non-critical UX affordance).
    }
  };

  const { timestampDisplay, fullTimestamp } = useMemo(() => {
    const { timeLabel, dateLabel } = formatMessageTimestamp(message.created_at, new Date(), use24Hour);
    return {
      timestampDisplay: dateLabel ? `${dateLabel}, ${timeLabel}` : timeLabel,
      fullTimestamp: formatFullMessageTimestamp(message.created_at, use24Hour),
    };
  }, [message.created_at, use24Hour]);

  // Slack/Discord "you were mentioned" highlight (issue #102): only ever
  // called out on a received message — the viewer's own sends are never
  // highlighted back at them.
  const directlyMentioned = useMemo(
    () => !isOwn && messageMentionsUser(message.text, currentUsername),
    [isOwn, message.text, currentUsername]
  );
  const mentionedEveryone = useMemo(
    () => !isOwn && isGroup && messageMentionsAll(message.text),
    [isOwn, isGroup, message.text]
  );
  const mentionsMe = directlyMentioned || mentionedEveryone;

  const submitEdit = async () => {
    const trimmed = draftText.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      await onEdit(message.id, trimmed);
      setEditing(false);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitEdit();
  };

  const handleEditKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (shouldSubmitMessageEditOnKeyDown(e.key, e.shiftKey)) {
      e.preventDefault();
      if (!busy) void submitEdit();
    }
  };

  const handleRemove = async () => {
    setBusy(true);
    try {
      await onRemove(message.id);
    } finally {
      setBusy(false);
    }
  };

  const spacingClass = isGroupedWithPrev ? "mt-1" : "mt-4 first:mt-0";

  const handleBubbleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if ((e.key === "F10" && e.shiftKey) || e.key === "ContextMenu") {
      if (message.status === "verified" && !message.is_removed && !message.pending && !editing) {
        e.preventDefault();
        const rect = e.currentTarget.getBoundingClientRect();
        setMenuPos({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
        return;
      }
    }
    if (e.key !== "Escape") return;
    const action = resolveMessageBubbleEscapeAction(editing, confirmingRemove);
    if (action === "cancel_edit") {
      e.preventDefault();
      e.stopPropagation();
      setEditing(false);
    } else if (action === "cancel_remove_confirm") {
      e.preventDefault();
      e.stopPropagation();
      setConfirmingRemove(false);
    }
    // action === "none": let Escape propagate (e.g. to close an unrelated modal).
  };

  // Fail-closed verification banner (Constitution Principle IV & Contract §1.2 / §4)
  if (message.status === "verification_failed") {
    return (
      <div className={`${spacingClass} flex flex-col ${isOwn ? "items-end" : "items-start"}`}>
        <div className="max-w-md rounded-2xl px-3.5 py-2.5 bg-[#EF4444]/10 border border-[#EF4444]/40 text-[#EF4444] flex items-center gap-2 text-xs font-medium">
          <ShieldAlert className="w-4 h-4 shrink-0" />
          <span>Verification failed — content blocked</span>
        </div>
        <span className="mt-1 text-xs text-[var(--text-muted)]">
          {senderDisplay} • <span title={fullTimestamp}>{timestampDisplay}</span>
        </span>
      </div>
    );
  }

  // Removed message pill (FR-010)
  if (message.is_removed || message.status === "removed") {
    return (
      <div className={`${spacingClass} flex flex-col ${isOwn ? "items-end" : "items-start"}`}>
        <div className="px-3.5 py-2 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/50 text-xs italic text-[var(--text-muted)]">
          Message removed
        </div>
        <span className="mt-1 text-xs text-[var(--text-muted)]">
          {senderDisplay} • <span title={fullTimestamp}>{timestampDisplay}</span>
        </span>
      </div>
    );
  }

  if (message.system_notice) {
    const notice = message.system_notice;
    let noticeText = "";
    let NoticeIcon = Timer;
    let iconClass = "w-3 h-3 shrink-0 text-[var(--accent-text)]";

    switch (notice.kind) {
      case "disappearing_timer_changed": {
        const ttl = notice.ttl_seconds;
        noticeText =
          ttl == null
            ? `${senderDisplay} turned off disappearing messages`
            : `${senderDisplay} set disappearing messages to ${formatDisappearingTimerLongLabel(ttl)}`;
        NoticeIcon = Timer;
        iconClass = "w-3 h-3 shrink-0 text-amber-500";
        break;
      }
      case "chat_background_changed": {
        noticeText = notice.is_reset
          ? `${senderDisplay} reset the chat background to default`
          : `${senderDisplay} changed the chat background`;
        NoticeIcon = ImageIcon;
        break;
      }
      case "group_name_changed": {
        noticeText = `${senderDisplay} changed the group name to "${notice.new_name}"`;
        NoticeIcon = Pencil;
        break;
      }
      case "group_avatar_changed": {
        noticeText = notice.is_removed
          ? `${senderDisplay} removed the group avatar`
          : `${senderDisplay} changed the group avatar`;
        NoticeIcon = Users;
        break;
      }
    }

    return (
      <div id={`msg-${message.id}`} className="my-3 flex flex-col items-center text-center">
        <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)]/85 backdrop-blur-xs text-[11px] text-[var(--text-muted)]">
          <NoticeIcon className={iconClass} />
          <span>{noticeText}</span>
        </div>
        <span className="mt-1 text-[10px] text-[var(--text-muted)]" title={fullTimestamp}>
          {timestampDisplay}
        </span>
      </div>
    );
  }

  const menuItems: ContextMenuItem[] = menuPos
    ? buildMessageContextMenuItems({
        menuOpen: true,
        isOwn,
        message,
        isBookmarked,
        isSelected,
        selectedQuote,
        copyText,
        hasReactionHandler: Boolean(onToggleReaction),
        onReact: () => {
          setShowAllReactions(false);
          setReactionPickerOpen(true);
        },
        onReply,
        onQuoteReply: () => {
          onReply(message, selectedQuote);
          setSelectedQuote(null);
          if (typeof window !== "undefined") {
            window.getSelection()?.removeAllRanges();
          }
        },
        onCopy: () => void handleCopy(),
        onTogglePin,
        onToggleBookmark,
        onForwardMessage,
        onToggleSelect,
        onEditStart: () => {
          setDraftText(message.text || "");
          setEditing(true);
        },
        onConfirmRemove: () => setConfirmingRemove(true),
      })
    : [];

  const isOutbox = Boolean(message.outboxStatus);
  const deliveryState = resolveMessageDeliveryState(message, isOwn);

  const handleBubbleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    const hasInteractiveAncestor = Boolean(
      target?.closest(
        "[data-no-dblclick-reply], a, button, input, textarea, select, code, pre, img, video, audio"
      )
    );
    const selectedText =
      typeof window !== "undefined" ? window.getSelection()?.toString() ?? "" : "";
    if (
      shouldTriggerDoubleClickReply({
        message,
        editing,
        selectionMode,
        targetTagName: target?.tagName ?? null,
        hasInteractiveAncestor,
        selectedText,
      })
    ) {
      onReply(message);
    }
  };

  const refreshSelectionQuote = () => {
    if (
      typeof window === "undefined" ||
      editing ||
      message.pending ||
      isOutbox ||
      message.status !== "verified" ||
      message.is_removed ||
      Boolean(message.system_notice)
    ) {
      setSelectedQuote(null);
      return;
    }
    const q = extractSelectedMessageQuote(window.getSelection(), message.id);
    setSelectedQuote(q);
  };

  return (
    <div
      id={`msg-${message.id}`}
      tabIndex={0}
      onKeyDown={handleBubbleKeyDown}
      onMouseUp={refreshSelectionQuote}
      onKeyUp={refreshSelectionQuote}
      onContextMenu={(e) => {
        if (editing || message.pending || isOutbox) return;
        e.preventDefault();
        refreshSelectionQuote();
        setMenuPos({ x: e.clientX, y: e.clientY });
      }}
      className={`relative ${spacingClass} timeline-message-row ${isLiveArrival ? "animate-message-in " : ""}group flex flex-col focus:outline-none ${isOwn ? "items-end" : "items-start"}`}
    >
      {selectedQuote && (
        <div
          data-no-dblclick-reply="true"
          className={`mb-1 flex ${isOwn ? "justify-end" : "justify-start ml-9"}`}
        >
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              onReply(message, selectedQuote);
              setSelectedQuote(null);
              if (typeof window !== "undefined") {
                window.getSelection()?.removeAllRanges();
              }
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--bg-surface-elevated)] border border-[var(--border-hairline)] shadow-md text-xs font-medium text-[var(--accent-text)] hover:bg-[var(--bg-hover)] transition-colors"
          >
            <Quote className="w-3 h-3" />
            <span>Quote &amp; Reply</span>
          </button>
        </div>
      )}
      {!isOwn && !isGroupedWithPrev && (
        <span className="mb-1 ml-9 text-xs font-medium text-[var(--text-muted)]">
          {senderDisplay}
        </span>
      )}

      <div className="flex items-end gap-1.5 max-w-[75%]">
        {selectionMode && onToggleSelect && !isOutbox && (
          <input
            type="checkbox"
            checked={isSelected}
            onChange={() => onToggleSelect(message.id)}
            aria-label="Select message"
            className="mb-2 w-4 h-4 accent-[var(--accent-primary)] cursor-pointer shrink-0"
          />
        )}
        {!isOwn && (
          <div className="w-7 shrink-0 flex justify-center">
            {!isGroupedWithNext &&
              (() => {
                const avatarVisual =
                  message.sender_avatar_url && !senderAvatarFailed ? (
                    <img
                      src={message.sender_avatar_url}
                      alt=""
                      decoding="async"
                      onError={() => setSenderAvatarFailed(true)}
                      className="w-7 h-7 rounded-full object-cover"
                    />
                  ) : (
                    <div
                      aria-hidden="true"
                      className="w-7 h-7 rounded-full bg-[var(--accent-primary)]/18 text-[var(--accent-text)] text-[11px] font-semibold flex items-center justify-center"
                    >
                      {senderDisplay.slice(0, 2).toUpperCase()}
                    </div>
                  );
                if (!onAvatarClick) {
                  return avatarVisual;
                }
                return (
                  <button
                    type="button"
                    data-profile-preview-trigger="true"
                    aria-label={`View profile for ${senderDisplay}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onAvatarClick(
                        {
                          userId: message.sender_id,
                          username: message.sender_username,
                          displayName: senderDisplay,
                          avatarUrl: message.sender_avatar_url,
                        },
                        e.currentTarget.getBoundingClientRect()
                      );
                    }}
                    className="rounded-full hover:opacity-90 focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)] transition-opacity cursor-pointer"
                  >
                    {avatarVisual}
                  </button>
                );
              })()}
          </div>
        )}
        {isOwn && !editing && !message.pending && !isOutbox && (
          <div
            className={`${
              confirmingRemove ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
            } flex items-center gap-1 transition-opacity mb-1 shrink-0`}
          >
            {confirmingRemove ? (
              <>
                <button
                  type="button"
                  onClick={handleRemove}
                  disabled={busy}
                  className="px-2 py-0.5 rounded-md bg-[#EF4444] text-white text-xs font-medium hover:bg-[#EF4444]/90 disabled:opacity-50"
                >
                  Confirm
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmingRemove(false)}
                  disabled={busy}
                  className="px-2 py-0.5 rounded-md hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  Cancel
                </button>
              </>
            ) : (
              <>
                {onToggleReaction && (
                  <button
                    ref={reactionTriggerRef}
                    type="button"
                    onClick={() => {
                      setShowAllReactions(false);
                      setReactionPickerOpen((v) => !v);
                    }}
                    disabled={busy}
                    aria-label="Add reaction"
                    className="p-1 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--accent-text)]"
                    title="React"
                  >
                    <SmilePlus className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onReply(message)}
                  disabled={busy}
                  aria-label="Reply to message"
                  className="p-1 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  title="Reply"
                >
                  <Reply className="w-3.5 h-3.5" />
                </button>
                {onToggleBookmark && (
                  <button
                    type="button"
                    onClick={() => void onToggleBookmark(message)}
                    disabled={busy}
                    aria-label={isBookmarked ? "Unsave message" : "Save message"}
                    aria-pressed={isBookmarked}
                    className={`p-1 rounded-md hover:bg-[var(--bg-hover)] ${
                      isBookmarked
                        ? "text-[var(--accent-text)]"
                        : "text-[var(--text-muted)] hover:text-[var(--accent-text)]"
                    }`}
                    title={isBookmarked ? "Unsave" : "Save"}
                  >
                    <Bookmark className={`w-3.5 h-3.5 ${isBookmarked ? "fill-current" : ""}`} />
                  </button>
                )}
                {copyText && (
                  <button
                    type="button"
                    onClick={() => void handleCopy()}
                    disabled={busy}
                    aria-label="Copy message text"
                    className="p-1 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    title={copied ? "Copied!" : "Copy text"}
                  >
                    {copied ? (
                      <Check className="w-3.5 h-3.5 text-[#10B981]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void onTogglePin(message)}
                  disabled={busy}
                  aria-label={message.is_pinned ? "Unpin message" : "Pin message"}
                  className="p-1 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--accent-text)]"
                  title={message.is_pinned ? "Unpin message" : "Pin message"}
                >
                  {message.is_pinned ? (
                    <PinOff className="w-3.5 h-3.5" />
                  ) : (
                    <Pin className="w-3.5 h-3.5" />
                  )}
                </button>
                {message.text && !message.poll && (
                  <button
                    type="button"
                    onClick={() => {
                      setDraftText(message.text || "");
                      setEditing(true);
                    }}
                    disabled={busy}
                    aria-label="Edit message"
                    className="p-1 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    title="Edit message"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setConfirmingRemove(true)}
                  disabled={busy}
                  aria-label="Remove message"
                  className="p-1 rounded-md hover:bg-[#EF4444]/15 text-[var(--text-muted)] hover:text-[#EF4444]"
                  title="Remove message"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </>
            )}
          </div>
        )}

        <div
          onDoubleClick={handleBubbleDoubleClick}
          className={`min-w-0 max-w-full rounded-2xl px-3.5 py-2.5 text-[14px] leading-[1.5] border transition-shadow ${
            isOwn
              ? "bg-[var(--bg-bubble)] text-white border-[var(--border-hairline)]"
              : mentionsMe
              ? "bg-[#F59E0B]/10 text-[var(--text-primary)] border-[#F59E0B]/50"
              : "bg-[var(--bg-bubble-peer)] text-[var(--text-primary)] border-[var(--border-hairline)]"
          } ${message.pending ? "opacity-75" : ""} ${
            isHighlighted
              ? "ring-2 ring-[var(--accent-primary)] ring-offset-2 ring-offset-[var(--bg-canvas)]"
              : ""
          }`}
        >
          {editing ? (
            <form onSubmit={handleSaveEdit} className="flex items-end gap-1.5 min-w-[220px] max-w-sm">
              <textarea
                ref={editTextareaRef}
                value={draftText}
                onChange={(e) => {
                  const next = e.target.value;
                  setDraftText(next);
                  resizeEditTextarea(next.length < draftText.length);
                }}
                onKeyDown={handleEditKeyDown}
                autoFocus
                rows={1}
                className="flex-1 px-2 py-1 rounded-lg bg-black/25 text-white text-xs leading-[1.4] resize-none overflow-y-hidden max-h-40 focus:outline-none"
              />
              <button
                type="submit"
                disabled={busy}
                className="p-1 rounded-md bg-white/20 hover:bg-white/30 shrink-0"
                title="Save (Enter)"
              >
                <Check className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="p-1 rounded-md hover:bg-[var(--bg-hover)] shrink-0"
                title="Cancel (Esc)"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </form>
          ) : (
            <>
              {message.is_forwarded && (
                <div
                  className={`mb-1 inline-flex items-center gap-1 text-[10px] font-medium italic ${
                    isOwn ? "text-white/80" : "text-[var(--text-muted)]"
                  }`}
                >
                  <Forward className="w-3 h-3" />
                  <span>Forwarded</span>
                </div>
              )}
              {message.reply_to && (
                <button
                  type="button"
                  onClick={() => onJumpToMessage?.(message.reply_to!.message_id)}
                  className={`mb-2 block w-full max-w-full overflow-hidden text-left px-2.5 py-1.5 rounded-lg border-l-2 text-xs transition-colors ${
                    isOwn
                      ? "bg-black/20 border-white/70 text-white/90 hover:bg-black/30"
                      : "bg-[var(--bg-canvas)]/70 border-[var(--accent-primary)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="font-semibold truncate">
                      {resolveUserDisplayName(
                        message.reply_to.sender_id,
                        message.reply_to.sender_display_name,
                        contactNicknames
                      )}
                    </span>
                    {message.reply_to.status === "verified" && message.reply_to.is_edited && (
                      <span className="italic opacity-75 shrink-0">Edited</span>
                    )}
                  </div>
                  <div className="truncate opacity-80">
                    {message.reply_to.status === "removed"
                      ? "Message removed"
                      : message.reply_to.status === "expired"
                      ? "Expired message"
                      : message.reply_to.status === "verification_failed"
                      ? "Unverified message"
                      : message.reply_to.quoted_text
                      ? `“${maskSpoilersInText(message.reply_to.quoted_text)}”`
                      : (message.reply_to.text ? maskSpoilersInText(message.reply_to.text) : null) ||
                        (message.reply_to.has_attachment
                          ? message.reply_to.attachment_is_spoiler
                            ? formatSpoilerMediaLabel(message.reply_to.attachment_mime)
                            : "Encrypted attachment"
                          : "Encrypted message")}
                  </div>
                </button>
              )}
              {message.text && (
                <div data-message-quote-root={message.id}>
                  <FormattedMessageText
                    text={message.text}
                    searchQuery={searchQuery}
                    isOwn={isOwn}
                    spoilerResetVersion={spoilerResetVersion}
                    jumbo={
                      message.status === "verified" &&
                      !message.is_removed &&
                      !message.attachment &&
                      !message.poll
                    }
                  />
                </div>
              )}
              {message.status === "verified" &&
                !message.is_removed &&
                message.link_preview && (
                  <a
                    href={message.link_preview.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-no-dblclick-reply="true"
                    onClick={(e) => handleExternalLinkClick(e, message.link_preview!.url)}
                    className={`mt-2 block rounded-xl border px-3 py-2 text-left transition-colors ${
                      isOwn
                        ? "bg-black/20 border-white/20 hover:bg-black/30 text-white"
                        : "bg-[var(--bg-canvas)]/70 border-[var(--border-hairline)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)]"
                    }`}
                  >
                    {message.link_preview.site_name && (
                      <div
                        className={`text-[10px] font-semibold uppercase tracking-wider truncate ${
                          isOwn ? "text-white/75" : "text-[var(--text-muted)]"
                        }`}
                      >
                        {message.link_preview.site_name}
                      </div>
                    )}
                    <div className="text-xs font-semibold line-clamp-2">
                      {message.link_preview.title}
                    </div>
                    {message.link_preview.description && (
                      <div
                        className={`mt-0.5 text-[11px] line-clamp-2 ${
                          isOwn ? "text-white/80" : "text-[var(--text-muted)]"
                        }`}
                      >
                        {message.link_preview.description}
                      </div>
                    )}
                  </a>
                )}
              {message.poll && (() => {
                const poll = message.poll;
                const canClose =
                  !poll.is_closed &&
                  (message.sender_id === currentUserId || groupHostId === currentUserId);
                const myIndices = poll.options
                  .filter((o) => o.voted_by_me)
                  .map((o) => o.index);
                const handleOptionClick = async (optIndex: number, votedByMe: boolean) => {
                  if (poll.is_closed || busy || !onVotePoll) return;
                  const next = poll.allow_multiple
                    ? votedByMe
                      ? myIndices.filter((i) => i !== optIndex)
                      : [...myIndices, optIndex].sort((a, b) => a - b)
                    : votedByMe
                      ? []
                      : [optIndex];
                  setBusy(true);
                  try {
                    await onVotePoll(message.id, next);
                  } finally {
                    setBusy(false);
                  }
                };
                return (
                  <div
                    className={`mt-1 w-72 max-w-full rounded-xl border p-3 space-y-2.5 ${
                      isOwn
                        ? "border-white/25 bg-black/20 text-white"
                        : "border-[var(--border-hairline)] bg-[var(--bg-canvas)]/80 text-[var(--text-primary)]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2 min-w-0">
                        <BarChart3 className="w-4 h-4 shrink-0 mt-0.5 opacity-80" />
                        <div className="min-w-0">
                          <p className="text-xs font-semibold break-words">{poll.question}</p>
                          <p className="text-[10px] opacity-75">
                            {poll.allow_multiple ? "Multiple choice" : "Single choice"}
                          </p>
                        </div>
                      </div>
                      {poll.is_closed && (
                        <span className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold bg-black/25">
                          Closed
                        </span>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      {poll.options.map((opt) => {
                        const pct =
                          poll.total_voters > 0
                            ? Math.round((opt.vote_count / poll.total_voters) * 100)
                            : 0;
                        const voterNames = opt.voters
                          .map((v) =>
                            v.user_id === currentUserId
                              ? "You"
                              : resolveUserDisplayName(v.user_id, v.display_name, contactNicknames)
                          )
                          .join(", ");
                        return (
                          <div key={opt.index} className="space-y-0.5">
                            <button
                              type="button"
                              disabled={poll.is_closed || busy || !onVotePoll}
                              onClick={() => void handleOptionClick(opt.index, opt.voted_by_me)}
                              className={`relative w-full overflow-hidden rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors disabled:cursor-default ${
                                opt.voted_by_me
                                  ? isOwn
                                    ? "border-white/60 bg-white/15"
                                    : "border-[var(--accent-primary)] bg-[var(--accent-primary)]/10"
                                  : isOwn
                                    ? "border-white/20 hover:bg-white/10"
                                    : "border-[var(--border-hairline)] hover:bg-[var(--bg-hover)]"
                              }`}
                            >
                              <div
                                className={`absolute inset-y-0 left-0 transition-all duration-200 ${
                                  isOwn ? "bg-white/20" : "bg-[var(--accent-primary)]/20"
                                }`}
                                style={{ width: `${pct}%` }}
                              />
                              <div className="relative flex items-center justify-between gap-2">
                                <span className="flex items-center gap-1.5 font-medium truncate">
                                  {opt.voted_by_me && <Check className="w-3.5 h-3.5 shrink-0" />}
                                  <span className="truncate">{opt.label}</span>
                                </span>
                                <span className="shrink-0 text-[11px] tabular-nums opacity-85">
                                  {opt.vote_count} ({pct}%)
                                </span>
                              </div>
                            </button>
                            {voterNames && (
                              <p className="px-1 text-[10px] opacity-75 truncate" title={voterNames}>
                                {voterNames}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1 text-[10px] opacity-80">
                      <span>
                        {poll.total_voters} {poll.total_voters === 1 ? "voter" : "voters"}
                        {poll.is_closed && poll.closed_by_display_name
                          ? ` • Closed by ${resolveUserDisplayName(
                              poll.closed_by_id,
                              poll.closed_by_display_name,
                              contactNicknames
                            )}`
                          : ""}
                      </span>
                      {canClose && onClosePoll && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            try {
                              await onClosePoll(message.id);
                            } finally {
                              setBusy(false);
                            }
                          }}
                          className="font-semibold underline hover:opacity-100 disabled:opacity-50"
                        >
                          Close Poll
                        </button>
                      )}
                    </div>
                  </div>
                );
              })()}
              {message.attachment &&
                (message.attachment.kind === "file" ? (
                  <div
                    className={`mt-1.5 rounded-xl border px-3 py-2.5 max-w-xs ${
                      isOwn
                        ? "border-white/25 bg-black/20 text-white"
                        : "border-[var(--border-hairline)] bg-[var(--bg-canvas)]/80 text-[var(--text-primary)]"
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <div
                        className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                          isOwn ? "bg-white/15" : "bg-[var(--bg-surface)] border border-[var(--border-hairline)]"
                        }`}
                      >
                        <FileText className="w-4 h-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium truncate" title={message.attachment.file_name}>
                          {message.attachment.file_name}
                        </div>
                        <div className="flex items-center gap-1.5 mt-0.5 text-[10px] opacity-80">
                          <span className="px-1.5 py-0.2 rounded bg-black/15 font-mono uppercase">
                            {getAttachmentExtensionBadge(message.attachment.file_name)}
                          </span>
                          <span>{formatAttachmentSize(message.attachment.size_bytes)}</span>
                          {message.attachment.is_executable && (
                            <span className="inline-flex items-center gap-0.5 text-[#F59E0B] font-semibold">
                              <AlertTriangle className="w-3 h-3" />
                              Executable
                            </span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={savingFile}
                        onClick={async () => {
                          if (message.attachment?.is_executable && !confirmExecSave) {
                            setConfirmExecSave(true);
                            return;
                          }
                          setConfirmExecSave(false);
                          setFileSaveError(null);
                          setSavingFile(true);
                          try {
                            await tauriClient.messageSaveAttachment(message.conversation_id, message.id);
                          } catch (err) {
                            setFileSaveError(extractErrorMessage(err));
                          } finally {
                            setSavingFile(false);
                          }
                        }}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1 shrink-0 transition-colors disabled:opacity-50 ${
                          isOwn
                            ? "bg-white/20 hover:bg-white/30 text-white"
                            : "bg-[var(--accent-primary)] hover:opacity-90 text-white"
                        }`}
                        title="Save encrypted file to disk"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>{savingFile ? "Saving..." : "Save"}</span>
                      </button>
                    </div>
                    {confirmExecSave && (
                      <div className="mt-2 pt-2 border-t border-white/15 text-[11px] flex flex-col gap-1.5">
                        <span className="text-[#F59E0B] font-medium">
                          Executable file ({message.attachment.file_name}). Only save files from trusted senders.
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={async () => {
                              setConfirmExecSave(false);
                              setFileSaveError(null);
                              setSavingFile(true);
                              try {
                                await tauriClient.messageSaveAttachment(message.conversation_id, message.id);
                              } catch (err) {
                                setFileSaveError(extractErrorMessage(err));
                              } finally {
                                setSavingFile(false);
                              }
                            }}
                            className="px-2 py-1 rounded bg-[#F59E0B] text-[#1A1A1A] font-semibold hover:opacity-90"
                          >
                            Confirm Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmExecSave(false)}
                            className="px-2 py-1 rounded bg-black/20 hover:bg-black/30"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                    {fileSaveError && (
                      <div className="mt-1.5 text-[11px] text-[#EF4444]">{fileSaveError}</div>
                    )}
                  </div>
                ) : (
                  <MediaViewer
                    conversationId={message.conversation_id}
                    messageId={message.id}
                    attachment={message.attachment}
                    isOwn={isOwn}
                    spoilerResetVersion={spoilerResetVersion}
                    onOpenLightbox={onOpenLightbox}
                  />
                ))}
            </>
          )}
        </div>

        {!isOwn && (
          <div className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 flex items-center gap-1 transition-opacity mb-1 shrink-0">
            {onToggleReaction && (
              <button
                ref={reactionTriggerRef}
                type="button"
                onClick={() => {
                  setShowAllReactions(false);
                  setReactionPickerOpen((v) => !v);
                }}
                disabled={busy}
                aria-label="Add reaction"
                className="p-1 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--accent-text)]"
                title="React"
              >
                <SmilePlus className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => onReply(message)}
              disabled={busy}
              aria-label="Reply to message"
              className="p-1 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              title="Reply"
            >
              <Reply className="w-3.5 h-3.5" />
            </button>
            {copyText && (
              <button
                type="button"
                onClick={() => void handleCopy()}
                disabled={busy}
                aria-label="Copy message text"
                className="p-1 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                title={copied ? "Copied!" : "Copy text"}
              >
                {copied ? (
                  <Check className="w-3.5 h-3.5 text-[#10B981]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => void onTogglePin(message)}
              disabled={busy}
              aria-label={message.is_pinned ? "Unpin message" : "Pin message"}
              className="p-1 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--accent-text)]"
              title={message.is_pinned ? "Unpin message" : "Pin message"}
            >
              {message.is_pinned ? (
                <PinOff className="w-3.5 h-3.5" />
              ) : (
                <Pin className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        )}
      </div>

      {reactionPickerOpen &&
        onToggleReaction &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={reactionPickerRef}
            style={
              reactionPickerPos
                ? { left: reactionPickerPos.left, top: reactionPickerPos.top }
                : { left: 8, top: 8, visibility: "hidden" }
            }
            className="fixed z-50"
          >
            {showAllReactions ? (
              <Suspense fallback={null}>
                <EmojiPickerPopover
                  onSelect={(emoji) => {
                    setReactionPickerOpen(false);
                    void onToggleReaction(message.id, emoji);
                  }}
                  onClose={() => setReactionPickerOpen(false)}
                  align={isOwn ? "right" : "left"}
                />
              </Suspense>
            ) : (
              <div className="flex flex-wrap items-center gap-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-elevated)] p-1.5 shadow-lg max-w-xs">
                {resolveQuickReactionEmojis(quickReactionEmojis).map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => {
                      setReactionPickerOpen(false);
                      void onToggleReaction(message.id, emoji);
                    }}
                    aria-label={`React with ${emoji}`}
                    className="w-7 h-7 rounded-lg hover:bg-[var(--bg-hover)] flex items-center justify-center text-sm transition-colors"
                  >
                    {emoji}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setShowAllReactions(true)}
                  aria-label="More reactions"
                  className="px-2 h-7 rounded-lg text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  More
                </button>
                {onCustomizeQuickReactions && (
                  <button
                    type="button"
                    onClick={() => {
                      setReactionPickerOpen(false);
                      onCustomizeQuickReactions();
                    }}
                    aria-label="Customize quick reactions"
                    title="Customize quick reactions"
                    className="px-1.5 h-7 rounded-lg text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    Edit
                  </button>
                )}
              </div>
            )}
          </div>,
          document.body
        )}

      {message.reactions.length > 0 && (
        <div
          data-no-dblclick-reply="true"
          className={`mt-1.5 flex flex-wrap items-center gap-1 ${!isOwn ? "ml-9" : ""}`}
        >
          {message.reactions.map((r) => {
            const reactorText = formatReactionTooltip(
              r.reactors ?? [],
              currentUserId,
              contactNicknames
            );
            return (
              <div key={r.emoji} className="relative group">
                <button
                  type="button"
                  onClick={() => onToggleReaction && void onToggleReaction(message.id, r.emoji)}
                  aria-pressed={r.reacted_by_me}
                  aria-label={reactorText ? `${r.emoji} ${r.count}: ${reactorText}` : `${r.emoji} ${r.count}`}
                  title={reactorText || undefined}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs border transition-colors ${
                    r.reacted_by_me
                      ? "bg-[var(--accent-primary)]/18 border-[var(--accent-primary)]/60 text-[var(--accent-text)] font-medium"
                      : "bg-[var(--bg-surface)] border-[var(--border-hairline)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <span>{r.emoji}</span>
                  <span className="tabular-nums">{r.count}</span>
                </button>
                {reactorText && (
                  <div
                    role="tooltip"
                    className="pointer-events-none hidden group-hover:block group-focus-within:block absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 z-30 whitespace-nowrap rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-elevated)] px-2 py-1 text-[11px] text-[var(--text-primary)] shadow-lg"
                  >
                    {reactorText}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {(!isGroupedWithNext ||
        message.is_edited ||
        message.is_pinned ||
        expiryLabel !== null ||
        mentionsMe ||
        deliveryState !== null ||
        renderedSeenBy.length > 0 ||
        message.pending ||
        message.outboxStatus) && (
        <div className={`mt-1 flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)] ${!isOwn ? "ml-9" : ""}`}>
          {!isGroupedWithNext && <span title={fullTimestamp}>{timestampDisplay}</span>}
          {expiryLabel && (
            <span
              className="inline-flex items-center gap-1 text-amber-500"
              title={`Expires at ${message.expires_at}`}
            >
              <Timer className="w-3 h-3" />
              <span>{expiryLabel === "Expiring..." ? expiryLabel : `Expires in ${expiryLabel}`}</span>
            </span>
          )}
          {deliveryState === "sent" && (
            <span
              className="inline-flex items-center gap-0.5 text-[var(--text-muted)] opacity-85"
              title="Sent"
            >
              <Check className="w-3 h-3" />
              <span>Sent</span>
            </span>
          )}
          {message.outboxStatus === "queued" && <span className="italic opacity-80">Queued (offline)</span>}
          {message.outboxStatus === "sending" && <span className="italic opacity-80">Sending...</span>}
          {message.outboxStatus === "failed" && (
            <span className="inline-flex items-center gap-1.5 text-[#EF4444]">
              <span className="font-medium">
                Failed{message.outboxError ? `: ${message.outboxError}` : ""}
              </span>
              {onRetryOutbox && (
                <button
                  type="button"
                  onClick={() => onRetryOutbox(message.id)}
                  className="px-1.5 py-0.5 rounded bg-[#EF4444]/15 hover:bg-[#EF4444]/25 font-semibold"
                >
                  Retry
                </button>
              )}
              {onCancelOutbox && (
                <button
                  type="button"
                  onClick={() => onCancelOutbox(message.id)}
                  className="px-1.5 py-0.5 rounded bg-black/10 hover:bg-black/20 text-[var(--text-muted)]"
                >
                  Cancel
                </button>
              )}
            </span>
          )}
          {message.pending && !message.outboxStatus && <span className="italic opacity-80">Sending...</span>}
          {message.is_edited && <span className="italic">Edited</span>}
          {message.is_pinned && (
            <span className="inline-flex items-center gap-1 text-[var(--accent-text)] font-medium">
              <Pin className="w-3 h-3" />
              Pinned
            </span>
          )}
          {mentionsMe && (
            <span className="inline-flex items-center gap-1 text-[#F59E0B] font-medium">
              <AtSign className="w-3 h-3" />
              {directlyMentioned ? "Mentioned you" : "Mentioned everyone"}
            </span>
          )}

          {renderedSeenBy.length > 0 && (
            <div
              className="flex items-center -space-x-1.5 pl-1"
              title={renderedSeenBy
                .map(
                  (s) =>
                    `Seen by ${resolveUserDisplayName(s.user_id, s.display_name, contactNicknames)} • ${formatClockTime(s.seen_at, use24Hour)}`
                )
                .join("\n")}
            >
              {renderedSeenBy.slice(0, 5).map((s) => {
                const seenName = resolveUserDisplayName(s.user_id, s.display_name, contactNicknames);
                return s.avatar_url && !failedSeenAvatars.has(s.avatar_url) ? (
                  <img
                    key={s.user_id}
                    src={s.avatar_url}
                    alt={seenName}
                    decoding="async"
                    onError={() =>
                      setFailedSeenAvatars((prev) => {
                        const url = s.avatar_url!;
                        if (prev.has(url)) return prev;
                        const next = new Set(prev);
                        next.add(url);
                        return next;
                      })
                    }
                    className="w-4 h-4 rounded-full object-cover ring-1 ring-[var(--bg-canvas)]"
                  />
                ) : (
                  <span
                    key={s.user_id}
                    className="w-4 h-4 rounded-full bg-[var(--accent-primary)]/80 text-white text-[10px] font-bold flex items-center justify-center ring-1 ring-[var(--bg-canvas)]"
                  >
                    {seenName.slice(0, 1).toUpperCase()}
                  </span>
                );
              })}
            </div>
          )}
        </div>
      )}

      {menuPos && (
        <ContextMenu
          x={menuPos.x}
          y={menuPos.y}
          items={menuItems}
          onClose={() => setMenuPos(null)}
          ariaLabel="Message actions"
        />
      )}
    </div>
  );
});
