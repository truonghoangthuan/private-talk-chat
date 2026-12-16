import { useEffect, type RefObject } from "react";
import type { EmojiCatalogEntry } from "../../lib/emoji-catalog";

interface ComposerEmojiShortcodeListProps {
  candidates: EmojiCatalogEntry[];
  listRef: RefObject<HTMLDivElement | null>;
  activeIndex: number;
  onSelect: (entry: EmojiCatalogEntry) => void;
  onHover: (index: number) => void;
}

export function ComposerEmojiShortcodeList({ candidates, listRef, activeIndex, onSelect, onHover }: ComposerEmojiShortcodeListProps) {
  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, listRef]);

  return (
          <div
            ref={listRef}
            role="listbox"
            aria-label="Emoji shortcode suggestions"
            className="animate-slide-up-fade absolute bottom-full left-0 mb-2 z-20 w-72 max-h-64 overflow-y-auto rounded-xl bg-[var(--bg-surface-elevated)] border border-[var(--border-elevated)] shadow-[var(--shadow-elevated)] py-1"
          >
            {candidates.map((entry, index) => (
              <button
                key={`${entry.emoji}-${entry.name}`}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                data-index={index}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelect(entry);
                }}
                onMouseEnter={() => onHover(index)}
                className={`ui-focus-ring-inset w-full flex items-center gap-2.5 px-3 py-1.5 text-left text-sm transition-colors ${
                  index === activeIndex
                    ? "bg-[var(--accent-primary)]/10 text-[var(--accent-text)]"
                    : "hover:bg-[var(--bg-hover)]"
                }`}
              >
                <span className="text-base leading-none shrink-0" aria-hidden="true">
                  {entry.emoji}
                </span>
                <span className="truncate font-medium">
                  :{entry.name.replace(/\s+/g, "_")}:
                </span>
              </button>
            ))}
          </div>
  );
}
