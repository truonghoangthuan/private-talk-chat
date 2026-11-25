import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { TypingIndicator } from "./TypingIndicator";

it("allows an unbroken display name to wrap without shrinking the typing dots", () => {
  const name = "LongDisplayName".repeat(12);
  const markup = renderToStaticMarkup(
    <TypingIndicator typingUsers={[{ user_id: "demo", display_name: name }]} />
  );

  expect(markup).toMatch(/<span class="[^\"]*\bshrink-0\b[^\"]*"><span[^>]*typing-dot-1/);
  expect(markup).toContain(`class="min-w-0 [overflow-wrap:anywhere] italic">${name} is typing...`);
});
