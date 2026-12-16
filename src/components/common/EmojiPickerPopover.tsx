import { useEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import {
  EMOJI_CATEGORIES,
  type EmojiCategory,
  searchEmojiCatalog,
} from "../../lib/emoji-catalog";
import { loadRecentEmojis, saveRecentEmojis } from "../../lib/ui-polish";

interface EmojiPickerPopoverProps {
  onSelect: (emoji: string) => void;
  onClose?: () => void;
  align?: "left" | "right";
}

export function EmojiPickerPopover({
  onSelect,
  onClose,
  align = "left",
}: EmojiPickerPopoverProps) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<EmojiCategory | "All">("All");
  const [recentEmojis, setRecentEmojis] = useState<string[]>(() => loadRecentEmojis());
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const filtered = useMemo(
    () => searchEmojiCatalog(query, category),
    [query, category]
  );

  const handlePick = (emoji: string) => {
    const nextRecent = [emoji, ...recentEmojis.filter((e) => e !== emoji)].slice(0, 8);
    setRecentEmojis(nextRecent);
    saveRecentEmojis(nextRecent);
    onSelect(emoji);
  };

  return (
    <div
      role="dialog"
      aria-label="Emoji picker"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose?.();
        }
      }}
      className={`animate-scale-in w-72 rounded-xl bg-[var(--bg-surface-elevated)] border border-[var(--border-elevated)] shadow-[var(--shadow-elevated)] p-2 space-y-2 ${
        align === "right" ? "right-0" : "left-0"
      }`}
    >
      <div className="relative flex items-center">
        <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 pointer-events-none" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search emoji..."
          aria-label="Search emoji"
          className="ui-input w-full pl-8 pr-8 py-1.5 text-xs"
        />
        {query && (
          <button
            type="button"
            onClick={() => setQuery("")}
            aria-label="Clear emoji search"
            className="ui-icon-btn-sm absolute right-1"
          >
            <X className="w-3 h-3" />
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          onClick={() => setCategory("All")}
          className={`ui-focus-ring shrink-0 min-h-7 px-2 py-0.5 rounded-md text-xs font-medium transition-colors ${
            category === "All"
              ? "bg-[var(--accent-primary)]/15 text-[var(--accent-text)]"
              : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
          }`}
        >
          All
        </button>
        {EMOJI_CATEGORIES.map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setCategory(cat)}
            className={`ui-focus-ring shrink-0 min-h-7 px-2 py-0.5 rounded-md text-xs font-medium transition-colors ${
              category === cat
                ? "bg-[var(--accent-primary)]/15 text-[var(--accent-text)]"
                : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            {cat}
          </button>
        ))}
      </div>

      {!query && category === "All" && recentEmojis.length > 0 && (
        <div className="space-y-1">
          <div className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] px-1">
            Recent
          </div>
          <div className="w-full grid grid-cols-8 gap-0.5">
            {recentEmojis.slice(0, 8).map((emoji) => (
              <button
                key={`recent-${emoji}`}
                type="button"
                onClick={() => handlePick(emoji)}
                className="ui-focus-ring motion-safe:active:scale-90 w-full h-8 flex items-center justify-center text-lg rounded-lg hover:bg-[var(--bg-hover)] transition-colors"
                title={emoji}
              >
                {emoji}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="max-h-48 overflow-y-auto overflow-x-hidden pr-1">
        {filtered.length === 0 ? (
          <p className="py-4 text-center text-xs text-[var(--text-muted)]">
            No matching emojis
          </p>
        ) : (
          <div className="w-full grid grid-cols-8 gap-0.5">
            {filtered.map((entry) => (
              <button
                key={entry.emoji}
                type="button"
                onClick={() => handlePick(entry.emoji)}
                className="ui-focus-ring motion-safe:active:scale-90 w-full h-8 flex items-center justify-center text-lg rounded-lg hover:bg-[var(--bg-hover)] transition-colors"
                title={entry.name}
                aria-label={entry.name}
              >
                {entry.emoji}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
