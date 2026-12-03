export type SearchHasFilter = "file" | "media" | "link";
export type SearchDateKind = "on" | "after" | "before";

export interface ParsedSearchFilters {
  freeText: string;
  from: string[];
  has: SearchHasFilter[];
  on?: string;
  after?: string;
  before?: string;
  invalidTokens: string[];
}

function tokenizeSearchQuery(raw: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let inQuotes = false;

  for (const ch of raw) {
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
      continue;
    }
    if (/\s/.test(ch) && !inQuotes) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function stripOuterQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1);
  }
  if (trimmed.startsWith('"')) {
    return trimmed.slice(1);
  }
  return trimmed;
}

function isValidIsoDate(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const [y, m, d] = raw.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function parseSearchFilters(query: string): ParsedSearchFilters {
  const result: ParsedSearchFilters = {
    freeText: "",
    from: [],
    has: [],
    invalidTokens: [],
  };
  const freeTokens: string[] = [];

  for (const token of tokenizeSearchQuery(query)) {
    const colon = token.indexOf(":");
    if (colon > 0) {
      const key = token.slice(0, colon).toLowerCase();
      const rawVal = token.slice(colon + 1);
      if (key === "from") {
        const val = stripOuterQuotes(rawVal).trim().replace(/^@+/, "").trim();
        if (!val) {
          result.invalidTokens.push(token);
        } else {
          result.from.push(val);
        }
        continue;
      }
      if (key === "has") {
        const val = stripOuterQuotes(rawVal).trim().toLowerCase();
        if (val === "file" || val === "media" || val === "link") {
          if (!result.has.includes(val)) {
            result.has.push(val);
          }
        } else {
          result.invalidTokens.push(token);
        }
        continue;
      }
      if (key === "on" || key === "after" || key === "before") {
        const val = stripOuterQuotes(rawVal).trim();
        if (isValidIsoDate(val)) {
          result[key] = val;
        } else {
          result.invalidTokens.push(token);
        }
        continue;
      }
    }
    freeTokens.push(token);
  }

  result.freeText = freeTokens.join(" ").trim();
  return result;
}

function formatFromToken(sender: string): string {
  const clean = sender.trim().replace(/^@+/, "");
  return /\s/.test(clean) ? `from:"${clean}"` : `from:${clean}`;
}

export function formatSearchFilters(
  parsed: Omit<ParsedSearchFilters, "invalidTokens">
): string {
  const parts: string[] = [];
  for (const sender of parsed.from) {
    if (sender.trim()) {
      parts.push(formatFromToken(sender));
    }
  }
  for (const kind of parsed.has) {
    parts.push(`has:${kind}`);
  }
  if (parsed.on) parts.push(`on:${parsed.on}`);
  if (parsed.after) parts.push(`after:${parsed.after}`);
  if (parsed.before) parts.push(`before:${parsed.before}`);
  if (parsed.freeText.trim()) parts.push(parsed.freeText.trim());
  return parts.join(" ");
}

export function toggleHasFilter(query: string, kind: SearchHasFilter): string {
  const parsed = parseSearchFilters(query);
  const exists = parsed.has.includes(kind);
  const nextHas = exists
    ? parsed.has.filter((item) => item !== kind)
    : [...parsed.has, kind];
  return formatSearchFilters({ ...parsed, has: nextHas });
}

export function setFromFilter(query: string, sender: string | null): string {
  const parsed = parseSearchFilters(query);
  const clean = sender?.trim().replace(/^@+/, "") ?? "";
  return formatSearchFilters({
    ...parsed,
    from: clean ? [clean] : [],
  });
}

export function setDateFilter(
  query: string,
  kind: SearchDateKind,
  date: string | null
): string {
  const parsed = parseSearchFilters(query);
  const next = { ...parsed };
  if (!date || !isValidIsoDate(date)) {
    delete next[kind];
  } else {
    next[kind] = date;
    if (kind === "on") {
      delete next.after;
      delete next.before;
    } else {
      delete next.on;
    }
  }
  return formatSearchFilters(next);
}

export function extractFreeTextForHighlight(query: string): string {
  return parseSearchFilters(query).freeText;
}

export function localIsoDateDaysAgo(daysAgo: number): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}
