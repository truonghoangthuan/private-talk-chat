import { useEffect, type RefObject } from "react";
import type { ConversationMemberDto } from "../../lib/types";
import { resolveUserDisplayName } from "../../lib/conversations";
import { getInitials } from "../../lib/formatting";

interface ComposerMentionListProps {
  candidates: ConversationMemberDto[];
  listRef: RefObject<HTMLDivElement | null>;
  activeIndex: number;
  contactNicknames?: Record<string, string>;
  onSelect: (member: ConversationMemberDto) => void;
  onHover: (index: number) => void;
}

export function ComposerMentionList({ candidates, listRef, activeIndex, contactNicknames, onSelect, onHover }: ComposerMentionListProps) {
  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, listRef]);

  return (
          <div
            ref={listRef}
            role="listbox"
            aria-label="Mention suggestions"
            className="animate-slide-up-fade absolute bottom-full left-0 mb-2 z-20 w-64 max-h-56 overflow-y-auto rounded-xl bg-[var(--bg-surface-elevated)] border border-[var(--border-elevated)] shadow-[var(--shadow-elevated)] py-1"
          >
            {candidates.map((member, index) => {
              const resolvedName =
                member.user_id === "__all__"
                  ? member.display_name
                  : resolveUserDisplayName(member.user_id, member.display_name, contactNicknames);
              return (
              <button
                key={member.user_id}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                data-index={index}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelect(member);
                }}
                onMouseEnter={() => onHover(index)}
                className={`ui-focus-ring-inset w-full flex items-center gap-2 px-3 py-1.5 text-left text-sm transition-colors ${
                  index === activeIndex
                    ? "bg-[var(--accent-primary)]/10 text-[var(--accent-text)]"
                    : "hover:bg-[var(--bg-hover)]"
                }`}
              >
                <span className="w-6 h-6 rounded-full bg-[var(--accent-primary)]/20 flex items-center justify-center text-[0.6875rem] font-semibold text-[var(--accent-text)] shrink-0">
                  {getInitials(resolvedName)}
                </span>
                <span className="truncate font-medium">{resolvedName}</span>
                <span className="text-xs text-[var(--text-muted)] truncate">
                  @{member.username}
                </span>
              </button>
              );
            })}
          </div>
  );
}
