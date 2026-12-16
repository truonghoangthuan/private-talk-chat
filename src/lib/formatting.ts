interface MessageTextSegment {
  text: string;
  isLink: boolean;
}

interface MessageFormatSegment {
  text: string;
  bold: boolean;
  italic: boolean;
  strikethrough: boolean;
  code: boolean;
}

interface MessageTimestampLabel {
  timeLabel: string;
  dateLabel: string | null;
}

const INLINE_FORMAT_PATTERN =
  /\*\*([^\s*](?:[^*]*[^\s*])?)\*\*|~~([^\s~](?:[^~]*[^\s~])?)~~|`([^`]+)`|\*([^\s*](?:[^*]*[^\s*])?)\*/g;
const MESSAGE_URL_PATTERN = /https?:\/\/[^\s]+/gi;

const TIME_FORMAT_12H = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  hour12: true,
});
const TIME_FORMAT_24H = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const DATE_SAME_YEAR_FORMAT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});
const DATE_OTHER_YEAR_FORMAT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const FULL_DATE_FORMAT = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  year: "numeric",
  month: "long",
  day: "numeric",
});
const FULL_TIME_FORMAT_12H = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: true,
});
const FULL_TIME_FORMAT_24H = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
const MENTION_REGEX_CACHE = new Map<string, RegExp>();

function plainFormatSegment(text: string): MessageFormatSegment {
  return { text, bold: false, italic: false, strikethrough: false, code: false };
}

export function splitMessageTextIntoFormatSegments(text: string): MessageFormatSegment[] {
  if (!text) return [];

  const segments: MessageFormatSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  INLINE_FORMAT_PATTERN.lastIndex = 0;

  while ((match = INLINE_FORMAT_PATTERN.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push(plainFormatSegment(text.slice(lastIndex, match.index)));
    }
    if (match[1] !== undefined) {
      segments.push({ text: match[1], bold: true, italic: false, strikethrough: false, code: false });
    } else if (match[2] !== undefined) {
      segments.push({ text: match[2], bold: false, italic: false, strikethrough: true, code: false });
    } else if (match[3] !== undefined) {
      segments.push({ text: match[3], bold: false, italic: false, strikethrough: false, code: true });
    } else {
      segments.push({ text: match[4], bold: false, italic: true, strikethrough: false, code: false });
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    segments.push(plainFormatSegment(text.slice(lastIndex)));
  }

  return segments;
}

interface MessageSpoilerSegment {
  type: "text" | "spoiler";
  text: string;
}

function findValidSpoilerCloseInLine(line: string, innerStart: number): number {
  let searchFrom = innerStart;
  while (true) {
    const closeIdx = line.indexOf("||", searchFrom);
    if (closeIdx === -1) return -1;
    if (closeIdx > innerStart) {
      const lastChar = line[closeIdx - 1];
      if (!/\s/.test(lastChar) && lastChar !== "|") {
        return closeIdx;
      }
    }
    searchFrom = closeIdx + 2;
  }
}

export function splitMessageTextIntoSpoilerSegments(text: string): MessageSpoilerSegment[] {
  if (!text) return [];
  if (!text.includes("||")) return [{ type: "text", text }];

  const segments: MessageSpoilerSegment[] = [];
  const pushText = (chunk: string) => {
    if (!chunk) return;
    const prev = segments[segments.length - 1];
    if (prev && prev.type === "text") {
      prev.text += chunk;
    } else {
      segments.push({ type: "text", text: chunk });
    }
  };

  const lines = text.split("\n");
  let idx = 0;
  while (idx < lines.length) {
    const rawLine = lines[idx];
    const trimmed = rawLine.replace(/\r$/, "");
    if (/^```[A-Za-z0-9_+-]*\s*$/.test(trimmed)) {
      const closeIdx = lines.findIndex(
        (l, j) => j > idx && /^```\s*$/.test(l.replace(/\r$/, ""))
      );
      if (closeIdx !== -1) {
        const blockText =
          lines.slice(idx, closeIdx + 1).join("\n") + (closeIdx + 1 < lines.length ? "\n" : "");
        pushText(blockText);
        idx = closeIdx + 1;
        continue;
      }
    }

    let i = 0;
    let buf = "";
    while (i < rawLine.length) {
      if (rawLine[i] === "`") {
        const closeTick = rawLine.indexOf("`", i + 1);
        if (closeTick !== -1) {
          buf += rawLine.slice(i, closeTick + 1);
          i = closeTick + 1;
          continue;
        }
        buf += "`";
        i += 1;
        continue;
      }

      if (rawLine.startsWith("||", i)) {
        const innerStart = i + 2;
        const firstChar = rawLine[innerStart];
        if (firstChar !== undefined && !/\s/.test(firstChar) && firstChar !== "|") {
          const closeIdx = findValidSpoilerCloseInLine(rawLine, innerStart);
          if (closeIdx !== -1) {
            if (buf) {
              pushText(buf);
              buf = "";
            }
            segments.push({ type: "spoiler", text: rawLine.slice(innerStart, closeIdx) });
            i = closeIdx + 2;
            continue;
          }
        }
        buf += "||";
        i += 2;
        continue;
      }

      buf += rawLine[i];
      i += 1;
    }

    if (idx + 1 < lines.length) {
      buf += "\n";
    }
    pushText(buf);
    idx += 1;
  }

  return segments;
}

export function maskSpoilersInText(text: string): string {
  if (!text || !text.includes("||")) return text;
  return splitMessageTextIntoSpoilerSegments(text)
    .map((seg) => (seg.type === "spoiler" ? "[Spoiler]" : seg.text))
    .join("");
}

export function splitMessageTextIntoLinkSegments(text: string): MessageTextSegment[] {
  if (!text) return [];

  const segments: MessageTextSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  MESSAGE_URL_PATTERN.lastIndex = 0;

  while ((match = MESSAGE_URL_PATTERN.exec(text)) !== null) {
    let url = match[0];
    let end = match.index + url.length;

    while (url.length > 0) {
      const lastChar = url[url.length - 1];
      if (/[.,!?;:'"]/.test(lastChar)) {
        url = url.slice(0, -1);
        end -= 1;
        continue;
      }
      if (lastChar === ")" || lastChar === "]" || lastChar === "}") {
        const opener = lastChar === ")" ? "(" : lastChar === "]" ? "[" : "{";
        const openCount = url.split(opener).length - 1;
        const closeCount = url.split(lastChar).length - 1;
        if (closeCount > openCount) {
          url = url.slice(0, -1);
          end -= 1;
          continue;
        }
      }
      break;
    }

    if (!url) continue;

    if (match.index > lastIndex) {
      segments.push({ text: text.slice(lastIndex, match.index), isLink: false });
    }
    segments.push({ text: url, isLink: true });
    lastIndex = end;
  }

  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), isLink: false });
  }

  return segments;
}

export function formatMessageTimestamp(
  isoString: string,
  referenceNow: Date = new Date(),
  use24Hour: boolean = false
): MessageTimestampLabel {
  const sent = new Date(isoString);
  const timeLabel = (use24Hour ? TIME_FORMAT_24H : TIME_FORMAT_12H).format(sent);

  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayDiff = Math.round((startOfDay(referenceNow) - startOfDay(sent)) / 86_400_000);

  if (dayDiff <= 0) return { timeLabel, dateLabel: null };
  if (dayDiff === 1) return { timeLabel, dateLabel: "Yesterday" };

  const sameYear = sent.getFullYear() === referenceNow.getFullYear();
  const dateLabel = (sameYear ? DATE_SAME_YEAR_FORMAT : DATE_OTHER_YEAR_FORMAT).format(sent);
  return { timeLabel, dateLabel };
}

export function formatSidebarTimestamp(
  isoString: string | null | undefined,
  referenceNow: Date = new Date(),
  use24Hour: boolean = false
): string {
  if (!isoString) return "";
  const sent = new Date(isoString);
  if (Number.isNaN(sent.getTime())) return "";
  const { timeLabel, dateLabel } = formatMessageTimestamp(isoString, referenceNow, use24Hour);
  return dateLabel ?? timeLabel;
}

export function formatCalendarDateDivider(
  isoString: string,
  referenceNow: Date = new Date()
): string {
  const sent = new Date(isoString);
  if (Number.isNaN(sent.getTime())) return "";
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayDiff = Math.round((startOfDay(referenceNow) - startOfDay(sent)) / 86_400_000);
  if (dayDiff === 0) return "Today";
  if (dayDiff === 1) return "Yesterday";
  const sameYear = sent.getFullYear() === referenceNow.getFullYear();
  return (sameYear ? DATE_SAME_YEAR_FORMAT : DATE_OTHER_YEAR_FORMAT).format(sent);
}

export function formatFullMessageTimestamp(
  isoString: string,
  use24Hour: boolean = false
): string {
  const sent = new Date(isoString);
  const datePart = FULL_DATE_FORMAT.format(sent);
  const timePart = (use24Hour ? FULL_TIME_FORMAT_24H : FULL_TIME_FORMAT_12H).format(sent);
  return `${datePart} at ${timePart}`;
}

export function formatClockTime(
  isoString: string,
  use24Hour: boolean = false
): string {
  const sent = new Date(isoString);
  if (Number.isNaN(sent.getTime())) return "";
  return (use24Hour ? TIME_FORMAT_24H : TIME_FORMAT_12H).format(sent);
}

export function formatPinnedTimestamp(
  isoString: string,
  use24Hour: boolean = false
): string {
  const sent = new Date(isoString);
  if (Number.isNaN(sent.getTime())) return "";
  const sameYear = sent.getFullYear() === new Date().getFullYear();
  const datePart = (sameYear ? DATE_SAME_YEAR_FORMAT : DATE_OTHER_YEAR_FORMAT).format(sent);
  return `${datePart}, ${formatClockTime(isoString, use24Hour)}`;
}

export function computeDocumentTitle(appName: string, totalUnread: number): string {
  if (totalUnread <= 0) return appName;
  const display = totalUnread > 99 ? "99+" : String(totalUnread);
  return `(${display}) ${appName}`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatOfflineDuration(durationMs: number): string {
  const totalSeconds =
    Number.isFinite(durationMs) && durationMs > 0 ? Math.round(durationMs / 1000) : 0;
  if (totalSeconds < 60) return `${totalSeconds}s`;

  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) {
    return seconds > 0 ? `${totalMinutes}m ${seconds}s` : `${totalMinutes}m`;
  }

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
}

export function messageMentionsUser(
  text: string | null | undefined,
  username: string
): boolean {
  const trimmedUsername = username.trim();
  if (!text || !trimmedUsername) return false;
  const cacheKey = trimmedUsername.toLowerCase();
  let pattern = MENTION_REGEX_CACHE.get(cacheKey);
  if (!pattern) {
    const escaped = trimmedUsername.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    pattern = new RegExp(`(^|\\s)@${escaped}(?!\\w)`, "i");
    if (MENTION_REGEX_CACHE.size >= 64) {
      MENTION_REGEX_CACHE.clear();
    }
    MENTION_REGEX_CACHE.set(cacheKey, pattern);
  }
  return pattern.test(text);
}

const ALL_MENTION_REGEX = /(^|\s)@all(?!\w)/i;

export function messageMentionsAll(text: string | null | undefined): boolean {
  if (!text) return false;
  return ALL_MENTION_REGEX.test(text);
}

export function messageMentionsViewer(
  text: string | null | undefined,
  username: string | undefined,
  isGroup: boolean = false
): boolean {
  if (username && messageMentionsUser(text, username)) return true;
  if (isGroup && messageMentionsAll(text)) return true;
  return false;
}

type PasswordStrengthLabel = "Too short" | "Weak" | "Fair" | "Good" | "Strong";

interface PasswordStrengthResult {
  label: PasswordStrengthLabel;
  score: 0 | 1 | 2 | 3 | 4;
}

export function assessPasswordStrength(password: string): PasswordStrengthResult {
  if (password.length < 8) {
    return { label: "Too short", score: 0 };
  }
  const classCount =
    (/[a-z]/.test(password) ? 1 : 0) +
    (/[A-Z]/.test(password) ? 1 : 0) +
    (/[0-9]/.test(password) ? 1 : 0) +
    (/[^a-zA-Z0-9]/.test(password) ? 1 : 0);

  let points = 0;
  if (password.length >= 10) points += 1;
  if (password.length >= 14) points += 1;
  if (classCount >= 2) points += 1;
  if (classCount >= 3) points += 1;

  const score = Math.min(4, Math.max(1, points)) as 1 | 2 | 3 | 4;
  const labelsByScore: Record<1 | 2 | 3 | 4, PasswordStrengthLabel> = {
    1: "Weak",
    2: "Fair",
    3: "Good",
    4: "Strong",
  };
  return { label: labelsByScore[score], score };
}

export function resolvePasswordInputType(visible: boolean): "text" | "password" {
  return visible ? "text" : "password";
}

export function getPasswordVisibilityToggleLabel(visible: boolean): string {
  return visible ? "Hide password" : "Show password";
}

type MessageBlock =
  | { type: "code_block"; language: string | null; code: string }
  | { type: "blockquote"; text: string }
  | { type: "paragraph"; text: string };

/**
 * Pure block parser splitting verified message text into fenced code blocks (```lang\n...\n```),
 * consecutive `>` blockquote lines, and regular paragraphs. Unclosed fences fall back safely to paragraph.
 */
export function parseMessageBlocks(text: string): MessageBlock[] {
  const lines = text.split(/\r?\n/);
  const blocks: MessageBlock[] = [];
  let paraBuf: string[] = [];
  let quoteBuf: string[] = [];

  const flushPara = () => {
    if (paraBuf.length > 0) {
      blocks.push({ type: "paragraph", text: paraBuf.join("\n") });
      paraBuf = [];
    }
  };
  const flushQuote = () => {
    if (quoteBuf.length > 0) {
      blocks.push({ type: "blockquote", text: quoteBuf.join("\n") });
      quoteBuf = [];
    }
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fenceMatch = line.match(/^```([A-Za-z0-9_+-]*)\s*$/);
    if (fenceMatch) {
      let closeIdx = -1;
      for (let j = i + 1; j < lines.length; j++) {
        if (/^```\s*$/.test(lines[j])) {
          closeIdx = j;
          break;
        }
      }
      if (closeIdx !== -1) {
        flushPara();
        flushQuote();
        const lang = fenceMatch[1] ? fenceMatch[1] : null;
        blocks.push({
          type: "code_block",
          language: lang,
          code: lines.slice(i + 1, closeIdx).join("\n"),
        });
        i = closeIdx + 1;
        continue;
      }
    }

    if (/^>\s?/.test(line)) {
      flushPara();
      quoteBuf.push(line.replace(/^>\s?/, ""));
      i += 1;
      continue;
    }

    flushQuote();
    paraBuf.push(line);
    i += 1;
  }

  flushQuote();
  flushPara();
  return blocks;
}

const GRAPHEME_SEGMENTER =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

const EMOJI_GRAPHEME_RE =
  /^(?:\p{Extended_Pictographic}(?:\uFE0F|\uFE0E)?(?:\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\uFE0E)?(?:\p{Emoji_Modifier})?)*|\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3)$/u;

export function isJumboEmojiMessage(text: string | null | undefined): boolean {
  if (!text) return false;
  const trimmed = text.trim();
  if (!trimmed) return false;

  const segments = GRAPHEME_SEGMENTER
    ? Array.from(GRAPHEME_SEGMENTER.segment(trimmed), (s) => s.segment)
    : Array.from(trimmed);

  const nonWhitespace = segments.filter((seg) => seg.trim().length > 0);
  if (nonWhitespace.length < 1 || nonWhitespace.length > 3) {
    return false;
  }
  return nonWhitespace.every((seg) => EMOJI_GRAPHEME_RE.test(seg));
}

export function formatLastActiveLabel(
  isoTimestamp: string | null | undefined,
  now: Date = new Date()
): string | null {
  if (!isoTimestamp) return null;
  const ms = Date.parse(isoTimestamp);
  if (Number.isNaN(ms)) return null;
  const diffSec = Math.max(0, Math.floor((now.getTime() - ms) / 1000));
  if (diffSec < 60) return "Active just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `Active ${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `Active ${diffHours}h ago`;
  const d = new Date(ms);
  const month = d.toLocaleString("en-US", { month: "short" });
  const day = d.getDate();
  if (d.getFullYear() === now.getFullYear()) {
    return `Active ${month} ${day}`;
  }
  return `Active ${month} ${day}, ${d.getFullYear()}`;
}

export function formatDisappearingTimerLabel(
  ttlSeconds: number | null | undefined
): string | null {
  if (ttlSeconds === 3600) return "1h";
  if (ttlSeconds === 86400) return "24h";
  if (ttlSeconds === 604800) return "7d";
  return null;
}

export function formatDisappearingTimerLongLabel(
  ttlSeconds: number | null | undefined
): string {
  if (ttlSeconds === 3600) return "1 hour";
  if (ttlSeconds === 86400) return "24 hours";
  if (ttlSeconds === 604800) return "7 days";
  return "Off";
}

export function formatRemainingExpiryLabel(
  expiresAt: string | null | undefined,
  now: Date = new Date()
): string | null {
  if (!expiresAt) return null;
  const targetMs = Date.parse(expiresAt);
  if (Number.isNaN(targetMs)) return null;
  const diffSec = Math.floor((targetMs - now.getTime()) / 1000);
  if (diffSec <= 0) return "Expiring...";
  if (diffSec < 60) return `${diffSec}s left`;
  const totalMin = Math.floor(diffSec / 60);
  if (totalMin < 60) return `${totalMin}m left`;
  const totalHours = Math.floor(totalMin / 60);
  if (totalHours < 24) {
    const mins = totalMin % 60;
    return mins > 0 ? `${totalHours}h ${mins}m left` : `${totalHours}h left`;
  }
  const days = Math.floor(totalHours / 24);
  return `${days}d left`;
}

export function formatSpoilerMediaLabel(
  kindOrMime: string | null | undefined
): "[Spoiler photo]" | "[Spoiler video]" {
  if (kindOrMime === "video" || kindOrMime?.toLowerCase().startsWith("video/")) {
    return "[Spoiler video]";
  }
  return "[Spoiler photo]";
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    const first = Array.from(parts[0])[0] ?? "";
    const second = Array.from(parts[1])[0] ?? "";
    return `${first}${second}`.toUpperCase();
  }
  if (parts.length === 1) {
    return Array.from(parts[0]).slice(0, 2).join("").toUpperCase();
  }
  return "?";
}

export async function copyTextWithFeedback(
  text: string,
  onCopied: () => void,
  writeText: ((val: string) => Promise<void>) | undefined =
    typeof navigator !== "undefined" && navigator.clipboard?.writeText
      ? navigator.clipboard.writeText.bind(navigator.clipboard)
      : undefined
): Promise<boolean> {
  if (!text || !writeText) return false;
  try {
    await writeText(text);
    onCopied();
    return true;
  } catch {
    return false;
  }
}
