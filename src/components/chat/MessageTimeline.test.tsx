import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { NewMessageJumpButton } from "./MessageTimeline";

it.each([
  [1, "1 new message"],
  [3, "3 new messages"],
])("names the jump action while preserving the visible count (%i)", (count, label) => {
  const markup = renderToStaticMarkup(<NewMessageJumpButton count={count} onClick={() => {}} />);

  expect(markup).toContain(`${label}</button>`);
  expect(markup).toContain(`aria-label="${label}, jump to latest"`);
});
