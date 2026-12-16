import { describe, expect, it } from "vitest";
import {
  isTopmostOverlayLayer,
  registerOverlayLayer,
  resolveFocusTrapNextIndex,
  shouldHandleOverlayEscape,
} from "./useDialogFocusAndEscape";

describe("useDialogFocusAndEscape pure coordination helpers", () => {
  it("tracks LIFO topmost layer across 3 stacked surfaces (inspector -> drawer -> nickname modal)", () => {
    const stack: symbol[] = [];
    const inspector = Symbol("inspector");
    const drawer = Symbol("drawer");
    const nickname = Symbol("nickname");

    const unregisterInspector = registerOverlayLayer(stack, inspector);
    expect(isTopmostOverlayLayer(stack, inspector)).toBe(true);

    const unregisterDrawer = registerOverlayLayer(stack, drawer);
    expect(isTopmostOverlayLayer(stack, inspector)).toBe(false);
    expect(isTopmostOverlayLayer(stack, drawer)).toBe(true);

    const unregisterNickname = registerOverlayLayer(stack, nickname);
    expect(isTopmostOverlayLayer(stack, drawer)).toBe(false);
    expect(isTopmostOverlayLayer(stack, nickname)).toBe(true);

    unregisterNickname();
    expect(isTopmostOverlayLayer(stack, drawer)).toBe(true);

    unregisterDrawer();
    expect(isTopmostOverlayLayer(stack, inspector)).toBe(true);

    unregisterInspector();
    expect(stack).toHaveLength(0);
  });

  it("ignores Escape when defaultPrevented or IME isComposing is true", () => {
    expect(shouldHandleOverlayEscape({ key: "Enter", defaultPrevented: false })).toBe(false);
    expect(shouldHandleOverlayEscape({ key: "Escape", defaultPrevented: true })).toBe(false);
    expect(
      shouldHandleOverlayEscape({ key: "Escape", defaultPrevented: false, isComposing: true })
    ).toBe(false);
    expect(
      shouldHandleOverlayEscape({ key: "Escape", defaultPrevented: false, isComposing: false })
    ).toBe(true);
  });

  it("wraps Tab and Shift+Tab focus indices including when focus starts outside the dialog (-1)", () => {
    expect(resolveFocusTrapNextIndex(0, -1, false)).toBe(-1);
    expect(resolveFocusTrapNextIndex(4, 3, false)).toBe(0);
    expect(resolveFocusTrapNextIndex(4, 1, false)).toBe(-1); // native Tab handles middle steps
    expect(resolveFocusTrapNextIndex(4, 0, true)).toBe(3);
    expect(resolveFocusTrapNextIndex(4, -1, false)).toBe(0);
    expect(resolveFocusTrapNextIndex(4, -1, true)).toBe(3);
  });
});
