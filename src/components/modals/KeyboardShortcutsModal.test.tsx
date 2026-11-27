import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { KeyboardShortcutsModal } from "./KeyboardShortcutsModal";

it("keeps the close button above a keyboard-focusable scrollable shortcut list", () => {
  const markup = renderToStaticMarkup(<KeyboardShortcutsModal onClose={() => {}} />);

  expect(markup).toMatch(/<button[^>]+title="Close"[^>]*>.*<\/button>.*<ul[^>]+tabindex="0"[^>]+class="[^"]*overflow-y-auto/);
});

it("allows shortcut rows and oversized key badges to wrap", () => {
  const markup = renderToStaticMarkup(<KeyboardShortcutsModal onClose={() => {}} />);

  expect(markup).toMatch(/<li class="[^"]*\bflex-wrap\b/);
  expect(markup).toMatch(/<kbd class="[^"]*\bmax-w-full\b[^"]*\bwrap-anywhere\b/);
  expect(markup).not.toMatch(/<kbd class="[^"]*\bwhitespace-nowrap\b/);
});

it("documents the Ctrl/Cmd + L Quick Lock shortcut", () => {
  const markup = renderToStaticMarkup(<KeyboardShortcutsModal onClose={() => {}} />);
  expect(markup).toContain("Ctrl/Cmd + L");
  expect(markup).toContain("Quick Lock");
});
