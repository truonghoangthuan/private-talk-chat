import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { FormattedMessageText, SpoilerSpan } from "./FormattedMessageText";

const stateOverrides = vi.hoisted(() => ({
  values: [] as unknown[],
  setters: [] as Array<ReturnType<typeof vi.fn>>,
}));

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  let idx = 0;
  return {
    ...react,
    useState: (initial: unknown) => {
      if (stateOverrides.values.length > 0) {
        const currentIdx = idx++ % stateOverrides.values.length;
        return [stateOverrides.values[currentIdx], stateOverrides.setters[currentIdx]];
      }
      return react.useState(initial);
    },
  };
});

describe("FormattedMessageText spoilers", () => {
  it("renders valid spoilers as masked interactive buttons with double-click reply suppression", () => {
    const html = renderToStaticMarkup(
      <FormattedMessageText text="Meet ||at midnight|| ok" spoilerResetVersion={0} />
    );
    expect(html).toContain('data-no-dblclick-reply="true"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("at midnight");
  });

  it("does not linkify URLs inside masked spoilers or jumbo-size emoji spoilers", () => {
    const urlHtml = renderToStaticMarkup(
      <FormattedMessageText text="||https://secret.example||" />
    );
    expect(urlHtml).not.toContain("<a ");
    expect(urlHtml).toContain('aria-pressed="false"');

    const emojiHtml = renderToStaticMarkup(
      <FormattedMessageText text="||🔥||" jumbo />
    );
    expect(emojiHtml).not.toContain("2.25rem");
    expect(emojiHtml).toContain('aria-pressed="false"');
  });

  it("keeps code-fenced and spaced || literal", () => {
    const html = renderToStaticMarkup(
      <FormattedMessageText text="`||code||` and a || b || c" />
    );
    expect(html).not.toContain('aria-pressed="false"');
  });

  it("toggles reveal on click, stops double-click propagation, and resets synchronously on resetVersion change", () => {
    const setRevealed = vi.fn();
    const setPrevReset = vi.fn();
    stateOverrides.values = [false, 0];
    stateOverrides.setters = [setRevealed, setPrevReset];

    const el = SpoilerSpan({ text: "secret", searchQuery: "", isOwn: false, resetVersion: 0 });
    const clickStop = vi.fn();
    el.props.onClick({ stopPropagation: clickStop });
    expect(clickStop).toHaveBeenCalledTimes(1);
    expect(setRevealed).toHaveBeenCalledTimes(1);
    const updater = setRevealed.mock.calls[0][0] as (prev: boolean) => boolean;
    expect(updater(false)).toBe(true);
    expect(updater(true)).toBe(false);

    const dblStop = vi.fn();
    el.props.onDoubleClick({ stopPropagation: dblStop });
    expect(dblStop).toHaveBeenCalledTimes(1);

    setRevealed.mockClear();
    setPrevReset.mockClear();
    stateOverrides.values = [true, 0];
    SpoilerSpan({ text: "secret", searchQuery: "", isOwn: false, resetVersion: 1 });
    expect(setPrevReset).toHaveBeenCalledWith(1);
    expect(setRevealed).toHaveBeenCalledWith(false);

    stateOverrides.values = [];
    stateOverrides.setters = [];
  });

  it("prevents default navigation and invokes openExternalUrl via handleExternalLinkClick", async () => {
    const { handleExternalLinkClick, tauriClient } = await import("../../lib/tauri-client");
    const spy = vi.spyOn(tauriClient, "openExternalUrl").mockResolvedValue(undefined);
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();

    handleExternalLinkClick({ preventDefault, stopPropagation }, "https://example.com/test?x=1");

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith("https://example.com/test?x=1");
    spy.mockRestore();
  });
});
