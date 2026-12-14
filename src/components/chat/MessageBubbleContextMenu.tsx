import { Bookmark, Check, Copy, Forward, Pencil, Pin, PinOff, Quote, Reply, SmilePlus, Trash2 } from "lucide-react";
import type { MessageDto } from "../../lib/types";
import type { ContextMenuItem } from "../common/ContextMenu";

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
