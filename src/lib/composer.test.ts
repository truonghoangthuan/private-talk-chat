import { describe, expect, it } from "vitest";
import {
  applyComposerFormatting,
  applyEmojiShortcodeSelection,
  applyMentionSelection,
  detectEmojiShortcodeQuery,
  filterMentionCandidates,
  INLINE_FORMAT_MARKERS,
  isCursorInsideCodeContext,
} from "./composer";

describe("isCursorInsideCodeContext", () => {
  it("detects inline code spans and fenced code blocks", () => {
    expect(isCursorInsideCodeContext("hello `:roc", 11)).toBe(true);
    expect(isCursorInsideCodeContext("hello `code` :roc", 17)).toBe(false);
    expect(isCursorInsideCodeContext("```\n:roc", 8)).toBe(true);
    expect(isCursorInsideCodeContext("```\ncode\n```\n:roc", 17)).toBe(false);
    expect(isCursorInsideCodeContext("plain text :roc", 15)).toBe(false);
  });
});

describe("detectEmojiShortcodeQuery", () => {
  it("matches :query of length >= 2 at start or after whitespace", () => {
    expect(detectEmojiShortcodeQuery(":roc", 4)).toEqual({ query: "roc", start: 0 });
    expect(detectEmojiShortcodeQuery("Ship it :roc", 12)).toEqual({ query: "roc", start: 8 });
    expect(detectEmojiShortcodeQuery("line1\n:fire", 11)).toEqual({ query: "fire", start: 6 });
    expect(detectEmojiShortcodeQuery(":+1", 3)).toEqual({ query: "+1", start: 0 });
    expect(detectEmojiShortcodeQuery(":thumbs_up", 10)).toEqual({ query: "thumbs_up", start: 0 });
  });

  it("rejects single-char queries, emoticons, timestamps, URLs, mid-word colons, and code contexts", () => {
    expect(detectEmojiShortcodeQuery(":a", 2)).toBeNull();
    expect(detectEmojiShortcodeQuery("Meet at 12:30 :)", 16)).toBeNull();
    expect(detectEmojiShortcodeQuery("12:30", 5)).toBeNull();
    expect(detectEmojiShortcodeQuery("https://example.com", 19)).toBeNull();
    expect(detectEmojiShortcodeQuery("foo:bar", 7)).toBeNull();
    expect(detectEmojiShortcodeQuery("`:roc`", 5)).toBeNull();
    expect(detectEmojiShortcodeQuery("```\n:roc", 8)).toBeNull();
    expect(detectEmojiShortcodeQuery(":roc ", 5)).toBeNull();
  });
});

describe("applyEmojiShortcodeSelection", () => {
  it("replaces :query with emoji plus trailing space and advances cursor", () => {
    const res = applyEmojiShortcodeSelection("Ship it :roc", 8, 12, "🚀");
    expect(res).toEqual({ text: "Ship it 🚀 ", cursor: 8 + "🚀 ".length });
  });

  it("preserves text after cursor", () => {
    const res = applyEmojiShortcodeSelection("Go :fir now", 3, 7, "🔥");
    expect(res).toEqual({ text: "Go 🔥  now", cursor: 3 + "🔥 ".length });
  });
});

describe("spoiler composer formatting", () => {
  it("wraps and unwraps selected text with || markers", () => {
    expect(INLINE_FORMAT_MARKERS.spoiler).toBe("||");
    const wrapped = applyComposerFormatting("hello secret world", 6, 12, "spoiler");
    expect(wrapped).toEqual({
      text: "hello ||secret|| world",
      selectionStart: 8,
      selectionEnd: 14,
    });
    const unwrapped = applyComposerFormatting(
      wrapped.text,
      wrapped.selectionStart,
      wrapped.selectionEnd,
      "spoiler"
    );
    expect(unwrapped).toEqual({
      text: "hello secret world",
      selectionStart: 6,
      selectionEnd: 12,
    });
  });
});

describe("nickname-aware @mention filtering", () => {
  it("matches by local nickname while applyMentionSelection still inserts canonical @username", () => {
    const members = [
      { user_id: "u2", username: "dev_x92", display_name: "Original Name" },
    ];
    const nicknames = { u2: "Minh — Backend" };
    const matched = filterMentionCandidates(members, "minh", false, nicknames);
    expect(matched).toHaveLength(1);
    expect(matched[0].username).toBe("dev_x92");

    const inserted = applyMentionSelection("hi @minh", 3, 8, matched[0].username);
    expect(inserted.text).toBe("hi @dev_x92 ");
  });
});
