import type { MessageDto } from "../../lib/types";
import { formatReactionTooltip } from "../../lib/reactions";

interface MessageReactionChipsProps {
  message: MessageDto;
  isOwn: boolean;
  currentUserId: string;
  contactNicknames?: Record<string, string>;
  onToggleReaction?: (messageId: string, emoji: string) => Promise<void>;
}

export function MessageReactionChips({ message, isOwn, currentUserId, contactNicknames, onToggleReaction }: MessageReactionChipsProps) {
  return (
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
                  className={`inline-flex items-center gap-1 px-2 min-h-7 rounded-full text-xs border transition-all ui-focus-ring motion-safe:active:scale-[0.97] ${
                    r.reacted_by_me
                      ? "bg-[var(--accent-primary)]/18 border-[var(--accent-primary)]/60 text-[var(--accent-text)] font-medium"
                      : "bg-[var(--bg-surface)] border-[var(--border-default)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <span>{r.emoji}</span>
                  <span className="tabular-nums">{r.count}</span>
                </button>
                {reactorText && (
                  <div
                    role="tooltip"
                    className="pointer-events-none hidden group-hover:block group-focus-within:block absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 z-30 whitespace-nowrap rounded-lg border border-[var(--border-elevated)] bg-[var(--bg-surface-elevated)] px-2 py-1 text-xs text-[var(--text-primary)] shadow-[var(--shadow-elevated)]"
                  >
                    {reactorText}
                  </div>
                )}
              </div>
            );
          })}
        </div>
  );
}
