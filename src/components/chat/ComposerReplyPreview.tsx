import { Reply, X } from "lucide-react";
import { resolveUserDisplayName } from "../../lib/conversations";
import { formatSpoilerMediaLabel, maskSpoilersInText } from "../../lib/formatting";
import type { MessageDto } from "../../lib/types";

interface ComposerReplyPreviewProps {
  replyingTo: MessageDto;
  replyQuoteText: string | null;
  contactNicknames?: Record<string, string>;
  onCancelReply: () => void;
}

export function ComposerReplyPreview({ replyingTo, replyQuoteText, contactNicknames, onCancelReply }: ComposerReplyPreviewProps) {
  return (
        <div className="animate-slide-up-fade mb-2 flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-[var(--accent-primary)]/10 border-l-2 border-[var(--accent-primary)] text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <Reply className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
            <div className="min-w-0">
              <span className="font-medium text-[var(--accent-text)]">
                Replying to{" "}
                {resolveUserDisplayName(
                  replyingTo.sender_id,
                  replyingTo.sender_display_name,
                  contactNicknames
                )}
              </span>
              <p className="truncate text-[var(--text-muted)]">
                {replyQuoteText
                  ? `“${maskSpoilersInText(replyQuoteText)}”`
                  : (replyingTo.text ? maskSpoilersInText(replyingTo.text) : null) ||
                    (replyingTo.attachment
                      ? replyingTo.attachment.is_spoiler
                        ? formatSpoilerMediaLabel(replyingTo.attachment.mime_type)
                        : `Attachment: ${replyingTo.attachment.file_name}`
                      : "Encrypted message")}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancelReply}
            className="ui-icon-btn-sm shrink-0"
            aria-label="Cancel reply"
            title="Cancel reply"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
  );
}
