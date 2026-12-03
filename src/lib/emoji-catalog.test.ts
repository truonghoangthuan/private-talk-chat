import { describe, expect, it } from "vitest";
import { searchEmojiShortcodes } from "./emoji-catalog";

describe("searchEmojiShortcodes", () => {
  it("ranks exact name, name prefix, keyword exact/prefix, and substring matches", () => {
    const rocketMatches = searchEmojiShortcodes("roc", []);
    expect(rocketMatches.length).toBeGreaterThan(0);
    expect(rocketMatches[0].name).toBe("rocket");
    expect(rocketMatches[0].emoji).toBe("🚀");

    const fireExact = searchEmojiShortcodes("fire", []);
    expect(fireExact[0].name).toBe("fire");
    expect(fireExact[0].emoji).toBe("🔥");

    const shipExact = searchEmojiShortcodes("ship", []);
    expect(shipExact[0].emoji).toBe("🚢");

    const launchKeyword = searchEmojiShortcodes("launch", []);
    expect(launchKeyword[0].emoji).toBe("🚀");
  });

  it("normalizes underscores and hyphens in shortcode queries", () => {
    const thumbsUp = searchEmojiShortcodes("thumbs_up", []);
    expect(thumbsUp[0].name).toBe("thumbs up");
    expect(thumbsUp[0].emoji).toBe("👍");
  });

  it("breaks ties using recentEmojis recency", () => {
    const matches = searchEmojiShortcodes("heart", ["💙"]);
    const blueIdx = matches.findIndex((m) => m.emoji === "💙");
    expect(blueIdx).toBeGreaterThanOrEqual(0);
    // Within the same keyword tier, recent emoji comes first
    const loveMatches = searchEmojiShortcodes("love", ["💙", "❤️"]);
    const bluePos = loveMatches.findIndex((m) => m.emoji === "💙");
    const redPos = loveMatches.findIndex((m) => m.emoji === "❤️");
    expect(bluePos).toBeGreaterThanOrEqual(0);
    expect(redPos).toBeGreaterThan(bluePos);
  });

  it("limits results to 8 by default and returns empty for empty/non-matching queries", () => {
    expect(searchEmojiShortcodes("a", []).length).toBeLessThanOrEqual(8);
    expect(searchEmojiShortcodes("zzzz_no_match", [])).toEqual([]);
    expect(searchEmojiShortcodes("   ", [])).toEqual([]);
  });
});
