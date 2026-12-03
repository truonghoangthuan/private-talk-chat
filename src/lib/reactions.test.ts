import { describe, expect, it } from "vitest";
import {
  DEFAULT_QUICK_REACTION_EMOJIS,
  resolveQuickReactionEmojis,
  resolveQuickSendEmoji,
  updateQuickReactionSlot,
} from "./reactions";

describe("custom quick emojis & hover reactions helpers", () => {
  it("provides 6 defaults and validates overrides cleanly", () => {
    expect(DEFAULT_QUICK_REACTION_EMOJIS).toEqual(["👍", "❤️", "😂", "😮", "😢", "🔥"]);
    expect(resolveQuickReactionEmojis(null)).toEqual([...DEFAULT_QUICK_REACTION_EMOJIS]);
    expect(resolveQuickReactionEmojis(["👍"])).toEqual([...DEFAULT_QUICK_REACTION_EMOJIS]);
    expect(
      resolveQuickReactionEmojis(["👍", "👍", "😂", "😮", "😢", "🔥"])
    ).toEqual([...DEFAULT_QUICK_REACTION_EMOJIS]);
    expect(
      resolveQuickReactionEmojis(["🚀", "❤️", "😂", "😮", "😢", "🔥"])
    ).toEqual(["🚀", "❤️", "😂", "😮", "😢", "🔥"]);
  });

  it("updates slots and swaps positions on duplicate emoji without introducing duplicates", () => {
    const base = [...DEFAULT_QUICK_REACTION_EMOJIS];
    const replaced = updateQuickReactionSlot(base, 0, "🚀");
    expect(replaced).toEqual(["🚀", "❤️", "😂", "😮", "😢", "🔥"]);

    // Assigning slot 1 to emoji currently in slot 3 swaps slots 1 and 3 cleanly.
    const swapped = updateQuickReactionSlot(replaced, 1, "😮");
    expect(swapped).toEqual(["🚀", "😮", "😂", "❤️", "😢", "🔥"]);

    // Non-catalog emoji is ignored.
    expect(updateQuickReactionSlot(swapped, 1, "not-an-emoji")).toEqual(swapped);
  });

  it("resolves per-conversation quick-send emoji with fallback to 👍", () => {
    expect(resolveQuickSendEmoji({}, "c1")).toBe("👍");
    expect(resolveQuickSendEmoji({ c1: "❤️" }, "c1")).toBe("❤️");
    expect(resolveQuickSendEmoji({ c1: "invalid" }, "c1")).toBe("👍");
  });
});
