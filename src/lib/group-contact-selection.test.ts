import { describe, expect, it } from "vitest";
import { areAllVisibleContactsSelected, toggleVisibleContacts } from "./conversations";

describe("group contact bulk selection", () => {
  it("selects missing matches without duplicating existing selections", () => {
    expect(toggleVisibleContacts(["hidden", "a"], ["a", "b", "b"]))
      .toEqual(["hidden", "a", "b"]);
  });

  it("clears only matching contacts when all matches are selected", () => {
    expect(toggleVisibleContacts(["a", "hidden", "b"], ["a", "b"]))
      .toEqual(["hidden"]);
  });

  it("leaves the selection untouched when nothing matches", () => {
    const selected = ["hidden"];
    expect(toggleVisibleContacts(selected, [])).toBe(selected);
  });

  it("offers clearing only when at least one match exists and every match is selected", () => {
    expect(areAllVisibleContactsSelected(["a", "hidden"], ["a"])).toBe(true);
    expect(areAllVisibleContactsSelected(["a"], ["a", "b"])).toBe(false);
    expect(areAllVisibleContactsSelected(["a"], [])).toBe(false);
  });
});
