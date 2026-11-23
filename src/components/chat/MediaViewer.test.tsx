import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MediaViewer } from "./MediaViewer";

it("names the image thumbnail button by its action and filename", () => {
  const markup = renderToStaticMarkup(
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

  expect(markup).toMatch(/<button[^>]*aria-label="View full-size image: Example\.png"[^>]*>/);
});
