import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { MediaViewer } from "./MediaViewer";

const { initialState } = vi.hoisted(() => ({ initialState: vi.fn((value: unknown) => value) }));
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return { ...react, useState: (value: unknown) => react.useState(initialState(value)) };
});

function renderImageAttachment() {
  return renderToStaticMarkup(
    <MediaViewer
      conversationId="demo-conversation"
      messageId="demo-message"
      attachment={{
        mime_type: "image/png",
        file_name: "Example.png",
        size_bytes: 1024,
        kind: "image",
        is_executable: false,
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

it("names the viewer controls and includes the current zoom in the reset action", () => {
  // Static rendering cannot click the thumbnail; seed the open viewer at 150%.
  initialState.mockReturnValueOnce(true).mockReturnValueOnce(1.5);
  const markup = renderImageAttachment();
  expect(markup).toContain("fixed inset-0 z-40");
  expect(markup).not.toContain("fixed inset-0 z-50");
  for (const name of ["Close image viewer", "Zoom out", "Reset zoom (150%)", "Zoom in"]) {
    expect(markup).toContain(`aria-label="${name}"`);
  }
});

it("renders user-facing alert when save or copy action fails", () => {
  initialState
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(1)
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(false)
    .mockReturnValueOnce("Copy failed: Clipboard unavailable");
  const markup = renderImageAttachment();
  expect(markup).toContain('role="alert"');
  expect(markup).toContain("Copy failed: Clipboard unavailable");
});
