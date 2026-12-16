import { useMemo, useState } from "react";
import { Calendar, FileText, Image as ImageIcon, Link2, User } from "lucide-react";
import type { ConversationMemberDto } from "../../lib/types";
import { resolveUserDisplayName } from "../../lib/conversations";
import {
  localIsoDateDaysAgo,
  parseSearchFilters,
  setDateFilter,
  setFromFilter,
  toggleHasFilter,
  type SearchHasFilter,
} from "../../lib/search-filters";

interface SearchFilterChipsProps {
  query: string;
  onChangeQuery: (next: string) => void;
  members?: ConversationMemberDto[];
  currentUserId?: string;
  contactNicknames?: Record<string, string>;
  invalidFilters?: string[];
}

export function SearchFilterChips({
  query,
  onChangeQuery,
  members = [],
  currentUserId,
  contactNicknames,
  invalidFilters = [],
}: SearchFilterChipsProps) {
  const parsed = useMemo(() => parseSearchFilters(query), [query]);
  const [customDateMode, setCustomDateMode] = useState(false);

  const memberOptions = useMemo(() => {
    const seen = new Set<string>();
    const out: { label: string; value: string }[] = [];
    for (const m of members) {
      if (m.user_id === currentUserId || seen.has(m.user_id)) continue;
      seen.add(m.user_id);
      const display = resolveUserDisplayName(m.user_id, m.display_name, contactNicknames);
      out.push({ label: display, value: display });
    }
    out.sort((a, b) => a.label.localeCompare(b.label));
    return out;
  }, [members, currentUserId, contactNicknames]);

  const activeFrom = parsed.from[0] ?? "";
  const today = localIsoDateDaysAgo(0);
  const last7 = localIsoDateDaysAgo(7);
  const last30 = localIsoDateDaysAgo(30);

  const activeDatePreset = parsed.on === today
    ? "today"
    : parsed.after === last7
    ? "7d"
    : parsed.after === last30
    ? "30d"
    : parsed.on || parsed.after || parsed.before
    ? "custom"
    : "";

  const chipCls = (active: boolean) =>
    `ui-focus-ring motion-safe:active:scale-[0.97] focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--focus-ring)] inline-flex items-center gap-1 min-h-7 px-2.5 py-0.5 rounded-full text-xs font-medium border transition-colors ${
      active
        ? "bg-[var(--accent-primary)]/15 text-[var(--accent-text)] border-[var(--accent-primary)]/40"
        : "text-[var(--text-muted)] border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
    }`;

  const mergedInvalid =
    invalidFilters.length > 0 ? invalidFilters : parsed.invalidTokens;

  return (
    <div className="basis-full flex flex-col gap-1 pt-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <label className={chipCls(Boolean(activeFrom))}>
          <User className="w-3 h-3 shrink-0" />
          <span>From</span>
          <select
            aria-label="Filter by sender"
            value={activeFrom}
            onChange={(e) => onChangeQuery(setFromFilter(query, e.target.value || null))}
            className="bg-transparent text-xs focus:outline-none cursor-pointer max-w-[110px]"
          >
            <option value="">Any</option>
            <option value="me">Me</option>
            {memberOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
            {activeFrom &&
              activeFrom !== "me" &&
              !memberOptions.some((m) => m.value.toLowerCase() === activeFrom.toLowerCase()) && (
                <option value={activeFrom}>{activeFrom}</option>
              )}
          </select>
        </label>

        {(
          [
            { key: "file", label: "File", Icon: FileText },
            { key: "media", label: "Media", Icon: ImageIcon },
            { key: "link", label: "Link", Icon: Link2 },
          ] as { key: SearchHasFilter; label: string; Icon: typeof FileText }[]
        ).map(({ key, label, Icon }) => {
          const active = parsed.has.includes(key);
          return (
            <button
              key={key}
              type="button"
              aria-pressed={active}
              onClick={() => onChangeQuery(toggleHasFilter(query, key))}
              className={chipCls(active)}
            >
              <Icon className="w-3 h-3" />
              <span>{label}</span>
            </button>
          );
        })}

        <label className={chipCls(Boolean(activeDatePreset))}>
          <Calendar className="w-3 h-3 shrink-0" />
          <span>Date</span>
          <select
            aria-label="Filter by date"
            value={customDateMode && !activeDatePreset ? "custom" : activeDatePreset}
            onChange={(e) => {
              const v = e.target.value;
              if (!v) {
                setCustomDateMode(false);
                let next = setDateFilter(query, "on", null);
                next = setDateFilter(next, "after", null);
                next = setDateFilter(next, "before", null);
                onChangeQuery(next);
              } else if (v === "today") {
                setCustomDateMode(false);
                onChangeQuery(setDateFilter(query, "on", today));
              } else if (v === "7d") {
                setCustomDateMode(false);
                let next = setDateFilter(query, "before", null);
                next = setDateFilter(next, "after", last7);
                onChangeQuery(next);
              } else if (v === "30d") {
                setCustomDateMode(false);
                let next = setDateFilter(query, "before", null);
                next = setDateFilter(next, "after", last30);
                onChangeQuery(next);
              } else if (v === "custom") {
                setCustomDateMode(true);
              }
            }}
            className="bg-transparent text-xs focus:outline-none cursor-pointer"
          >
            <option value="">Anytime</option>
            <option value="today">Today</option>
            <option value="7d">Last 7d</option>
            <option value="30d">Last 30d</option>
            <option value="custom">Custom...</option>
          </select>
        </label>

        {(customDateMode || activeDatePreset === "custom") && (
          <input
            type="date"
            aria-label="Custom date filter"
            value={parsed.on ?? parsed.after ?? ""}
            onChange={(e) =>
              onChangeQuery(setDateFilter(query, "on", e.target.value || null))
            }
            className="ui-input px-1.5 py-0.5 text-xs"
          />
        )}
      </div>

      {mergedInvalid.length > 0 && (
        <p role="note" className="text-xs text-[var(--status-warning-text)]">
          Ignored invalid filter{mergedInvalid.length > 1 ? "s" : ""}:{" "}
          {mergedInvalid.join(", ")}
        </p>
      )}
    </div>
  );
}
