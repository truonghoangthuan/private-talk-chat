import { describe, expect, it } from "vitest";
import {
  formatDisappearingTimerLabel,
  formatLastActiveLabel,
  formatRemainingExpiryLabel,
  getInitials,
  isJumboEmojiMessage,
  maskSpoilersInText,
  messageMentionsAll,
  messageMentionsViewer,
  parseMessageBlocks,
  splitMessageTextIntoSpoilerSegments,
} from "./formatting";
import {
  computeStatusExpiryTimestamp,
  formatStatusExpiryRemaining,
  getPresenceMeta,
} from "./conversations";
import {
  splitMessageTextIntoFormatSegments,
  splitTextForSearchHighlight,
} from "./ui-polish";

describe("parseMessageBlocks", () => {
  it("parses fenced code blocks with language tag and preserved indentation", () => {
    const input = "Here is code:\n```rust\nfn main() {\n    println!(\"hi\");\n}\n```\nDone.";
    expect(parseMessageBlocks(input)).toEqual([
      { type: "paragraph", text: "Here is code:" },
      {
        type: "code_block",
        language: "rust",
        code: "fn main() {\n    println!(\"hi\");\n}",
      },
      { type: "paragraph", text: "Done." },
    ]);
  });

  it("falls back safely on unclosed code fences", () => {
    const input = "```ts\nconst x = 1;";
    expect(parseMessageBlocks(input)).toEqual([
      { type: "paragraph", text: "```ts\nconst x = 1;" },
    ]);
  });

  it("parses consecutive > blockquote lines", () => {
    const input = "> line one\n> line two\nnormal line";
    expect(parseMessageBlocks(input)).toEqual([
      { type: "blockquote", text: "line one\nline two" },
      { type: "paragraph", text: "normal line" },
    ]);
  });

  it("preserves inline formatting and search highlighting inside parsed blockquotes", () => {
    const blocks = parseMessageBlocks("> check **urgent** `token`");
    expect(blocks).toEqual([{ type: "blockquote", text: "check **urgent** `token`" }]);
    const first = blocks[0];
    if (first.type !== "blockquote") throw new Error("expected blockquote");
    const fmt = splitMessageTextIntoFormatSegments(first.text);
    expect(fmt.some((s) => s.bold && s.text === "urgent")).toBe(true);
    expect(fmt.some((s) => s.code && s.text === "token")).toBe(true);
    const hl = splitTextForSearchHighlight(fmt[1].text, "urg");
    expect(hl).toEqual([
      { text: "urg", isMatch: true },
      { text: "ent", isMatch: false },
    ]);
  });
});

describe("group @all mention helpers", () => {
  it("matches @all only at token boundaries and ignores emails", () => {
    expect(messageMentionsAll("ping @all please")).toBe(true);
    expect(messageMentionsAll("@ALL!")).toBe(true);
    expect(messageMentionsAll("hello @allen")).toBe(false);
    expect(messageMentionsAll("email@all.com")).toBe(false);
  });

  it("matches @all for viewer only when isGroup is true", () => {
    expect(messageMentionsViewer("heads up @all", "bob", false)).toBe(false);
    expect(messageMentionsViewer("heads up @all", "bob", true)).toBe(true);
    expect(messageMentionsViewer("hey @bob", "bob", false)).toBe(true);
  });
});

describe("isJumboEmojiMessage", () => {
  it("matches 1 to 3 standalone emoji graphemes including skin tones, ZWJ, flags, keycaps, and whitespace", () => {
    expect(isJumboEmojiMessage("👍")).toBe(true);
    expect(isJumboEmojiMessage(" 👍🏽  👨‍👩‍👧‍👦 🇺🇸 ")).toBe(true);
    expect(isJumboEmojiMessage("1️⃣🎉")).toBe(true);
  });

  it("rejects 4+ emojis, mixed text, digits, links, and code blocks", () => {
    expect(isJumboEmojiMessage("👍👍👍👍")).toBe(false);
    expect(isJumboEmojiMessage("👍 hello")).toBe(false);
    expect(isJumboEmojiMessage("123")).toBe(false);
    expect(isJumboEmojiMessage("https://example.com")).toBe(false);
    expect(isJumboEmojiMessage("```\n👍\n```")).toBe(false);
    expect(isJumboEmojiMessage("   ")).toBe(false);
    expect(isJumboEmojiMessage(null)).toBe(false);
  });
});

describe("formatLastActiveLabel & status expiry helpers", () => {
  it("formats relative last active timestamps and returns null when hidden", () => {
    const now = new Date("2026-11-30T15:00:00Z");
    expect(formatLastActiveLabel(null, now)).toBeNull();
    expect(formatLastActiveLabel("2026-11-30T14:59:30Z", now)).toBe("Active just now");
    expect(formatLastActiveLabel("2026-11-30T14:45:00Z", now)).toBe("Active 15m ago");
    expect(formatLastActiveLabel("2026-11-30T12:00:00Z", now)).toBe("Active 3h ago");
    expect(formatLastActiveLabel("2026-10-05T12:00:00Z", now)).toBe("Active Oct 5");
    expect(formatLastActiveLabel("2025-10-05T12:00:00Z", now)).toBe("Active Oct 5, 2025");
  });

  it("computes status expiry presets and remaining labels", () => {
    const now = new Date("2026-11-30T15:00:00Z");
    expect(computeStatusExpiryTimestamp("never", now)).toBeNull();
    const in30 = computeStatusExpiryTimestamp("30m", now);
    expect(in30).toBe("2026-11-30T15:30:00.000Z");
    expect(formatStatusExpiryRemaining(in30, now)).toBe("30m");
    const in4h = computeStatusExpiryTimestamp("4h", now);
    expect(formatStatusExpiryRemaining(in4h, now)).toBe("4h");
    const today = computeStatusExpiryTimestamp("today", now);
    expect(today).toBeTruthy();
    expect(new Date(today!).getHours()).toBe(23);
    expect(new Date(today!).getMinutes()).toBe(59);
  });
});

describe("inline spoiler grammar", () => {
  it("masks valid spoilers and preserves code spans, fences, and non-spoiler ||", () => {
    expect(maskSpoilersInText("||secret||")).toBe("[Spoiler]");
    expect(maskSpoilersInText("Hello ||two words||!")).toBe("Hello [Spoiler]!");
    expect(maskSpoilersInText("||https://example.com/hidden||")).toBe("[Spoiler]");
    expect(maskSpoilersInText("||||")).toBe("||||");
    expect(maskSpoilersInText("||unclosed")).toBe("||unclosed");
    expect(maskSpoilersInText("a || b || c")).toBe("a || b || c");
    expect(maskSpoilersInText("`||code||`")).toBe("`||code||`");
    expect(maskSpoilersInText("```\n||fenced||\n```\n||live||")).toBe(
      "```\n||fenced||\n```\n[Spoiler]"
    );
  });

  it("splits spoiler segments before linkification and keeps emoji spoilers non-jumbo", () => {
    expect(isJumboEmojiMessage("||🔥||")).toBe(false);
    expect(splitMessageTextIntoSpoilerSegments("see ||https://example.com|| now")).toEqual([
      { type: "text", text: "see " },
      { type: "spoiler", text: "https://example.com" },
      { type: "text", text: " now" },
    ]);
    expect(splitMessageTextIntoSpoilerSegments("`||literal||` ||hidden||")).toEqual([
      { type: "text", text: "`||literal||` " },
      { type: "spoiler", text: "hidden" },
    ]);
  });
});

describe("disappearing timer formatting helpers", () => {
  it("formats disappearing timer TTL badges and remaining message expiry labels", () => {
    expect(formatDisappearingTimerLabel(null)).toBeNull();
    expect(formatDisappearingTimerLabel(undefined)).toBeNull();
    expect(formatDisappearingTimerLabel(3600)).toBe("1h");
    expect(formatDisappearingTimerLabel(86400)).toBe("24h");
    expect(formatDisappearingTimerLabel(604800)).toBe("7d");

    const now = new Date("2026-12-03T12:00:00Z");
    expect(formatRemainingExpiryLabel(null, now)).toBeNull();
    expect(formatRemainingExpiryLabel("2026-12-03T11:59:59Z", now)).toBe("Expiring...");
    expect(formatRemainingExpiryLabel("2026-12-03T12:00:45Z", now)).toBe("45s left");
    expect(formatRemainingExpiryLabel("2026-12-03T12:42:00Z", now)).toBe("42m left");
    expect(formatRemainingExpiryLabel("2026-12-03T15:30:00Z", now)).toBe("3h 30m left");
    expect(formatRemainingExpiryLabel("2026-12-06T12:00:00Z", now)).toBe("3d left");
  });
});

describe("getInitials", () => {
  it("extracts two word initials, two characters for single words, and '?' for blank names without splitting Unicode surrogate pairs", () => {
    expect(getInitials("Alice Vance")).toBe("AV");
    expect(getInitials("  demo   peer ")).toBe("DP");
    expect(getInitials("Alice")).toBe("AL");
    expect(getInitials("b")).toBe("B");
    expect(getInitials("🚀 Rocket")).toBe("🚀R");
    expect(getInitials("🔥")).toBe("🔥");
    expect(getInitials("   ")).toBe("?");
    expect(getInitials("")).toBe("?");
  });
});

describe("getPresenceMeta offline token", () => {
  it("uses tokenized --status-offline instead of raw slate utility", () => {
    expect(getPresenceMeta("offline").dotClass).toBe("bg-[var(--status-offline)]");
  });
});
