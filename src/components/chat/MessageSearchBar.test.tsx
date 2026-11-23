import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MessageSearchBar } from "./MessageSearchBar";

it("shows the loaded-history scope and describes the search input with it", () => {
  const markup = renderToStaticMarkup(
    <MessageSearchBar messages={[]} onJumpToMessage={() => {}} onClose={() => {}} />
  );
  const descriptionId = markup.match(/<input[^>]+aria-describedby="([^"]+)"/)?.[1];

  expect(descriptionId).toBeTruthy();
  expect(markup).toContain(`id="${descriptionId}"`);
  expect(markup).toMatch(/>Search only covers loaded messages\.<\/p>/);
});
