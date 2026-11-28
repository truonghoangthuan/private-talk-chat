import { memo, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, AtSign, Check, Copy, Download, FileText, Forward, Pencil, Pin, PinOff, Reply, ShieldAlert, SmilePlus, Trash2, X } from "lucide-react";
import { extractErrorMessage, tauriClient } from "../../lib/tauri-client";
import type { MessageDto } from "../../lib/types";
import { CURATED_REACTION_EMOJIS, QUICK_REACTION_EMOJIS } from "../../lib/reactions";
import {
  formatAttachmentSize,
  formatClockTime,
  formatFullMessageTimestamp,
  formatMessageTimestamp,
  getAttachmentExtensionBadge,
  getMessageCopyText,
  messageMentionsUser,
  resolveMessageBubbleEscapeAction,
  shouldSubmitMessageEditOnKeyDown,
} from "../../lib/ui-polish";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { FormattedMessageText } from "./FormattedMessageText";
import { MediaViewer } from "./MediaViewer";

interface MessageBubbleProps {
  message: MessageDto;
  isOwn: boolean;
  isGroupedWithPrev?: boolean;
  isGroupedWithNext?: boolean;
  isHighlighted?: boolean;
  /** Active in-conversation search query (issue #65); matches render with a `<mark>` highlight. */
  searchQuery?: string;
  /** Current viewer's own username (issue #102), used to detect and call out an "@mention" of them in a received message. */
  currentUsername?: string;
  /** Render timestamps in 24-hour time instead of 12-hour AM/PM (issue #108). */
  use24Hour?: boolean;
  onEdit: (messageId: string, newText: string) => Promise<void>;
  onRemove: (messageId: string) => Promise<void>;
  onReply: (message: MessageDto) => void;
  onTogglePin: (message: MessageDto) => Promise<void>;
  onToggleReaction?: (messageId: string, emoji: string) => Promise<void>;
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
}

export const MessageBubble = memo(function MessageBubble({
  message,
  isOwn,
  isGroupedWithPrev = false,
  isGroupedWithNext = false,
  isHighlighted = false,
  searchQuery = "",
  currentUsername = "",
  use24Hour = false,
  onEdit,
  onRemove,
  onReply,
  onTogglePin,
  onToggleReaction,
  onJumpToMessage,
  isAutoEdit = false,
  onAutoEditConsumed,
  onRetryOutbox,
  onCancelOutbox,
  selectionMode = false,
  isSelected = false,
  onToggleSelect,
  onForwardMessage,
}: MessageBubbleProps) {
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
  const [savingFile, setSavingFile] = useState(false);
  const [confirmExecSave, setConfirmExecSave] = useState(false);
  const [fileSaveError, setFileSaveError] = useState<string | null>(null);
  const editTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const reactionPickerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!reactionPickerOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (
        reactionPickerRef.current &&
        !reactionPickerRef.current.contains(e.target as Node)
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
    document.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("keydown", handleKeyDown);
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

  const resizeEditTextarea = () => {
    const el = editTextareaRef.current;
    if (!el) return;
    el.style.overflowY = "hidden";
    el.style.height = "auto";
    const borderY = el.offsetHeight - el.clientHeight;
    const nextHeight = el.scrollHeight + borderY;
    el.style.height = `${Math.min(nextHeight, 160)}px`;
    el.style.overflowY = nextHeight > 160 ? "auto" : "hidden";
  };

  // Autosize once the textarea mounts (editing starts) so an existing
  // multi-line message doesn't open clipped to a single row.
  useEffect(() => {
    if (editing) resizeEditTextarea();
  }, [editing]);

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
  const mentionsMe = useMemo(
    () => !isOwn && messageMentionsUser(message.text, currentUsername),
    [isOwn, message.text, currentUsername]
  );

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
          {message.sender_display_name} • <span title={fullTimestamp}>{timestampDisplay}</span>
        </span>
      </div>
    );
  }

  // Removed message pill (FR-010)
  if (message.is_removed || message.status === "removed") {
    return (
      <div className={`${spacingClass} flex flex-col ${isOwn ? "items-end" : "items-start"}`}>
        <div className="px-3.5 py-2 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/50 backdrop-blur-xs text-xs italic text-[var(--text-muted)]">
          Message removed
        </div>
        <span className="mt-1 text-xs text-[var(--text-muted)]">
          {message.sender_display_name} • <span title={fullTimestamp}>{timestampDisplay}</span>
        </span>
      </div>
    );
  }

  const menuItems: ContextMenuItem[] = [
    ...(onToggleReaction
      ? [
          {
            id: "react",
            label: "Add reaction",
            icon: <SmilePlus className="w-3.5 h-3.5" />,
            onSelect: () => {
              setShowAllReactions(false);
              setReactionPickerOpen(true);
            },
          },
        ]
      : []),
    {
      id: "reply",
      label: "Reply",
      icon: <Reply className="w-3.5 h-3.5" />,
      onSelect: () => onReply(message),
    },
    ...(copyText
      ? [
          {
            id: "copy",
            label: "Copy text",
            icon: <Copy className="w-3.5 h-3.5" />,
            onSelect: () => void handleCopy(),
          },
        ]
      : []),
    {
      id: "pin",
      label: message.is_pinned ? "Unpin message" : "Pin message",
      icon: message.is_pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />,
      onSelect: () => void onTogglePin(message),
    },
    ...(onForwardMessage
      ? [
          {
            id: "forward",
            label: "Forward",
            icon: <Forward className="w-3.5 h-3.5" />,
            onSelect: () => onForwardMessage(message),
          },
        ]
      : []),
    ...(onToggleSelect
      ? [
          {
            id: "select",
            label: isSelected ? "Deselect" : "Select",
            icon: <Check className="w-3.5 h-3.5" />,
            onSelect: () => onToggleSelect(message.id),
          },
        ]
      : []),
    ...(isOwn && message.text
      ? [
          {
            id: "edit",
            label: "Edit message",
            icon: <Pencil className="w-3.5 h-3.5" />,
            onSelect: () => {
              setDraftText(message.text || "");
              setEditing(true);
            },
          },
        ]
      : []),
    ...(isOwn
      ? [
          {
            id: "remove",
            label: "Remove message",
            icon: <Trash2 className="w-3.5 h-3.5" />,
            danger: true,
            onSelect: () => setConfirmingRemove(true),
          },
        ]
      : []),
  ];

  const isOutbox = Boolean(message.outboxStatus);

  return (
    <div
      id={`msg-${message.id}`}
      tabIndex={0}
      onKeyDown={handleBubbleKeyDown}
      onContextMenu={(e) => {
        if (editing || message.pending || isOutbox) return;
        e.preventDefault();
        setMenuPos({ x: e.clientX, y: e.clientY });
      }}
      className={`relative ${spacingClass} timeline-message-row animate-message-in group flex flex-col focus:outline-none ${isOwn ? "items-end" : "items-start"}`}
    >
      {!isOwn && !isGroupedWithPrev && (
        <span className="mb-1 ml-9 text-xs font-medium text-[var(--text-muted)]">
          {message.sender_display_name}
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
              (message.sender_avatar_url && !senderAvatarFailed ? (
                <img
                  src={message.sender_avatar_url}
                  alt=""
                  onError={() => setSenderAvatarFailed(true)}
                  className="w-7 h-7 rounded-full object-cover"
                />
              ) : (
                <div
                  aria-hidden="true"
                  className="w-7 h-7 rounded-full bg-[var(--accent-primary)]/18 text-[var(--accent-text)] text-[11px] font-semibold flex items-center justify-center"
                >
                  {message.sender_display_name.slice(0, 2).toUpperCase()}
                </div>
              ))}
          </div>
        )}
        {isOwn && !editing && !message.pending && !isOutbox && (
          <div
            className={`${
              confirmingRemove ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
            } flex items-center gap-1 transition-opacity mb-1`}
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
                {message.text && (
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
          className={`rounded-2xl px-3.5 py-2.5 text-[14px] leading-[1.5] border transition-shadow ${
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
                  setDraftText(e.target.value);
                  resizeEditTextarea();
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
                  className={`mb-2 w-full text-left px-2.5 py-1.5 rounded-lg border-l-2 text-xs transition-colors ${
                    isOwn
                      ? "bg-black/20 border-white/70 text-white/90 hover:bg-black/30"
                      : "bg-[var(--bg-canvas)]/70 border-[var(--accent-primary)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="font-semibold truncate">
                      {message.reply_to.sender_display_name}
                    </span>
                    {message.reply_to.status === "verified" && message.reply_to.is_edited && (
                      <span className="italic opacity-75 shrink-0">Edited</span>
                    )}
                  </div>
                  <div className="truncate opacity-80">
                    {message.reply_to.status === "removed"
                      ? "Message removed"
                      : message.reply_to.status === "verification_failed"
                      ? "Unverified message"
                      : message.reply_to.text ||
                        (message.reply_to.has_attachment
                          ? "Encrypted attachment"
                          : "Encrypted message")}
                  </div>
                </button>
              )}
              {message.text && (
                <FormattedMessageText
                  text={message.text}
                  searchQuery={searchQuery}
                  isOwn={isOwn}
                />
              )}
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
                  />
                ))}
            </>
          )}
        </div>

        {!isOwn && (
          <div className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 flex items-center gap-1 transition-opacity mb-1">
            {onToggleReaction && (
              <button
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

      {reactionPickerOpen && onToggleReaction && (
        <div
          ref={reactionPickerRef}
          className={`absolute bottom-full mb-1.5 z-30 flex flex-wrap items-center gap-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-elevated)] p-1.5 shadow-lg max-w-xs ${
            isOwn ? "right-0" : "left-9"
          }`}
        >
          {(showAllReactions ? CURATED_REACTION_EMOJIS : QUICK_REACTION_EMOJIS).map((emoji) => (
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
          {!showAllReactions && (
            <button
              type="button"
              onClick={() => setShowAllReactions(true)}
              aria-label="More reactions"
              className="px-2 h-7 rounded-lg text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              More
            </button>
          )}
        </div>
      )}

      {message.reactions.length > 0 && (
        <div className={`mt-1.5 flex flex-wrap items-center gap-1 ${!isOwn ? "ml-9" : ""}`}>
          {message.reactions.map((r) => (
            <button
              key={r.emoji}
              type="button"
              onClick={() => onToggleReaction && void onToggleReaction(message.id, r.emoji)}
              aria-pressed={r.reacted_by_me}
              aria-label={`${r.emoji} ${r.count}`}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs border transition-colors ${
                r.reacted_by_me
                  ? "bg-[var(--accent-primary)]/18 border-[var(--accent-primary)]/60 text-[var(--accent-text)] font-medium"
                  : "bg-[var(--bg-surface)] border-[var(--border-hairline)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <span>{r.emoji}</span>
              <span className="tabular-nums">{r.count}</span>
            </button>
          ))}
        </div>
      )}

      {(!isGroupedWithNext || message.is_edited || message.is_pinned || mentionsMe || message.seen_by.length > 0 || message.pending || message.outboxStatus) && (
        <div className={`mt-1 flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)] ${!isOwn ? "ml-9" : ""}`}>
          {!isGroupedWithNext && <span title={fullTimestamp}>{timestampDisplay}</span>}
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
              Mentioned you
            </span>
          )}

          {message.seen_by.length > 0 && (
            <div
              className="flex items-center -space-x-1.5 pl-1"
              title={message.seen_by
                .map(
                  (s) =>
                    `Seen by ${s.display_name} • ${formatClockTime(s.seen_at, use24Hour)}`
                )
                .join("\n")}
            >
              {message.seen_by.slice(0, 5).map((s) =>
                s.avatar_url && !failedSeenAvatars.has(s.avatar_url) ? (
                  <img
                    key={s.user_id}
                    src={s.avatar_url}
                    alt={s.display_name}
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
                    {s.display_name.slice(0, 1).toUpperCase()}
                  </span>
                )
              )}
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
