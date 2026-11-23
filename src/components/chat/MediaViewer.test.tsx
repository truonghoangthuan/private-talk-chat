import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MediaViewer } from "./MediaViewer";

function renderImageAttachment() {
  return renderToStaticMarkup(
    <MediaViewer
      conversationId="demo-conversation"
      messageId="demo-message"
      attachment={{
        mime_type: "image/png",
        file_name: "Example.png",
        size_bytes: 1024,
        media_url: "/example.png",
      }}
    />,
  );
}

it("names the image thumbnail button by its action and filename", () => {
  expect(renderImageAttachment()).toMatch(/<button[^>]*aria-label="View full-size image: Example\.png"[^>]*>/);
});

it.each(["Copy image", "Download attachment"])("explicitly names the %s button", (name) => {
  expect(renderImageAttachment()).toMatch(new RegExp(`<button[^>]*aria-label="${name}"[^>]*>`));
});
