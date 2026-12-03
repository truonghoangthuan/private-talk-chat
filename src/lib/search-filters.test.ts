import { describe, expect, it } from "vitest";
import {
  extractFreeTextForHighlight,
  parseSearchFilters,
  setDateFilter,
  setFromFilter,
  toggleHasFilter,
} from "./search-filters";

describe("search-filters", () => {
  it("parses typed filter tokens and quoted sender values", () => {
    const parsed = parseSearchFilters('from:"Bobby Ops" has:file has:link after:2026-12-01 invoice');
    expect(parsed.from).toEqual(["Bobby Ops"]);
    expect(parsed.has).toEqual(["file", "link"]);
    expect(parsed.after).toBe("2026-12-01");
    expect(parsed.freeText).toBe("invoice");
    expect(parsed.invalidTokens).toEqual([]);
  });

  it("extracts only freeText for inline <mark> highlighting", () => {
    expect(extractFreeTextForHighlight('from:@alice has:media after:2026-12-01 deploy')).toBe("deploy");
    expect(extractFreeTextForHighlight('from:me has:link')).toBe("");
    expect(extractFreeTextForHighlight('has:file "quarter report"')).toBe('"quarter report"');
  });

  it("records invalid filter tokens without throwing", () => {
    const parsed = parseSearchFilters("has:unknown after:2026-99-99 on:bad from: deploy");
    expect(parsed.invalidTokens).toEqual(["has:unknown", "after:2026-99-99", "on:bad", "from:"]);
    expect(parsed.freeText).toBe("deploy");
  });

  it("toggles has:, sets from:, and sets date filters cleanly", () => {
    let q = "budget";
    q = toggleHasFilter(q, "file");
    expect(q).toBe("has:file budget");
    q = setFromFilter(q, "Alice Ops");
    expect(q).toBe('from:"Alice Ops" has:file budget');
    q = setDateFilter(q, "after", "2026-12-01");
    expect(q).toBe('from:"Alice Ops" has:file after:2026-12-01 budget');
    // Toggling same has:file removes it while keeping other filters and free text
    q = toggleHasFilter(q, "file");
    expect(q).toBe('from:"Alice Ops" after:2026-12-01 budget');
    // Clearing from and date leaves only free text
    q = setFromFilter(q, null);
    q = setDateFilter(q, "after", null);
    expect(q).toBe("budget");
  });
});
