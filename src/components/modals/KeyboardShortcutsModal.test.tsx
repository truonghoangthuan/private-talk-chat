import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { KeyboardShortcutsModal } from "./KeyboardShortcutsModal";

it("keeps the close button above a keyboard-focusable scrollable shortcut list", () => {
  const markup = renderToStaticMarkup(<KeyboardShortcutsModal onClose={() => {}} />);

  expect(markup).toMatch(/<button[^>]+title="Close"[^>]*>.*<\/button>.*<ul[^>]+tabindex="0"[^>]+class="[^"]*overflow-y-auto/);
});
