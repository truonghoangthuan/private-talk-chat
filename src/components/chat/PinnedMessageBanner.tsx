import { useEffect, useMemo, useState } from "react";
import { ChevronRight, Pin } from "lucide-react";
import type { PinnedMessageDto } from "../../lib/types";
import { formatSpoilerMediaLabel, maskSpoilersInText } from "../../lib/formatting";
import { resolveUserDisplayName } from "../../lib/conversations";

interface PinnedMessageBannerProps {
  conversationId: string;
  pinnedMessages: PinnedMessageDto[];
  contactNicknames?: Record<string, string>;
  onJumpToMessage: (messageId: string) => void;
  onOpenAllPins: () => void;
}

function formatPinPreview(pin: PinnedMessageDto): string {
  const { message } = pin;
  if (message.text && message.text.trim()) {
    return maskSpoilersInText(message.text.trim());
  }
  if (message.poll) {
    return `Poll: ${message.poll.question}`;
  }
  if (message.attachment) {
    return message.attachment.is_spoiler
      ? formatSpoilerMediaLabel(message.attachment.mime_type)
      : `[${message.attachment.file_name}]`;
  }
  return "Encrypted message";
}

export function PinnedMessageBanner({
  conversationId,
  pinnedMessages,
  contactNicknames,
  onJumpToMessage,
  onOpenAllPins,
}: PinnedMessageBannerProps) {
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    setActiveIndex(0);
  }, [conversationId]);

  const validPins = useMemo(() => {
    return pinnedMessages
      .filter((p) => p.message.status === "verified" && !p.message.is_removed)
      .slice()
      .sort((a, b) => b.pinned_at.localeCompare(a.pinned_at));
  }, [pinnedMessages]);

  if (validPins.length === 0) {
    return null;
  }

  const safeIndex = activeIndex % validPins.length;
  const activePin = validPins[safeIndex];
  const preview = formatPinPreview(activePin);

  const handleBannerClick = () => {
    onJumpToMessage(activePin.message_id);
    if (validPins.length > 1) {
      setActiveIndex((prev) => (prev + 1) % validPins.length);
    }
  };

  return (
    <div
      className="flex items-center justify-between gap-2 px-4 py-1.5 bg-[var(--bg-surface)]/85 border-b border-[var(--border-hairline)] text-xs"
      role="region"
      aria-label="Pinned message"
    >
      <button
        type="button"
        onClick={handleBannerClick}
        className="flex-1 min-w-0 flex items-center gap-2 text-left rounded-md px-1.5 py-0.5 hover:bg-[var(--bg-hover)] transition-colors"
        title="Jump to pinned message"
      >
        <Pin className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
        <span className="font-semibold text-[var(--accent-text)] shrink-0">
          {resolveUserDisplayName(
            activePin.message.sender_id,
            activePin.message.sender_display_name,
            contactNicknames
          )}:
        </span>
        <span className="truncate text-[var(--text-primary)]">{preview}</span>
        {validPins.length > 1 && (
          <span className="shrink-0 ml-1 px-1.5 py-0.5 rounded bg-[var(--accent-primary)]/15 text-[var(--accent-text)] font-medium tabular-nums">
            {safeIndex + 1} of {validPins.length}
          </span>
        )}
      </button>

      <button
        type="button"
        onClick={onOpenAllPins}
        className="shrink-0 inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
        aria-label="View all pinned messages"
        title="View all pinned messages"
      >
        <span>Pins</span>
        <ChevronRight className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
