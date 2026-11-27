import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import * as preferences from "../../lib/preferences";
import {
  encodeBytesToBase64,
  extractPastedImageFile,
  MAX_ATTACHMENT_BYTES,
} from "../../lib/composer";
import { MessageComposer } from "./MessageComposer";

const { initialState } = vi.hoisted(() => ({ initialState: vi.fn((value: unknown) => value) }));
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return { ...react, useState: (value: unknown) => react.useState(initialState(value)) };
});

it("explicitly names the attachment picker with the same guidance as its tooltip", () => {
  const markup = renderToStaticMarkup(
    <MessageComposer
      replyingTo={null}
      onCancelReply={() => {}}
      onSend={async () => {}}
      onTypingChange={() => {}}
    />,
  );
  const button = markup.match(/<button\b[^>]*title="Attach image, GIF, or video \(up to 50 MB\)"[^>]*>/)?.[0];
  expect(button).toContain('aria-label="Attach image, GIF, or video (up to 50 MB)"');
});

it("explicitly names the icon-only submit button", () => {
  const markup = renderToStaticMarkup(
    <MessageComposer
      replyingTo={null}
      onCancelReply={() => {}}
      onSend={async () => {}}
      onTypingChange={() => {}}
    />,
  );
  const button = markup.match(/<button\b[^>]*type="submit"[^>]*>/)?.[0];
  expect(button).toContain('aria-label="Send encrypted message"');
  expect(button).toContain('title="Send encrypted message"');
});

it("explicitly names the cancel reply button in the reply preview", () => {
  const markup = renderToStaticMarkup(
    <MessageComposer
      replyingTo={{
        id: "message", conversation_id: "chat", sender_id: "sender",
        sender_username: "alex", sender_display_name: "Alex", sender_avatar_url: null,
        epoch: 1, status: "verified", text: "Hello", attachment: null, reply_to: null,
        is_pinned: false, pinned_at: null, pinned_by_display_name: null,
        is_edited: false, edited_at: null, is_removed: false, removed_at: null,
        created_at: "2026-11-23T00:00:00Z", seen_by: [], reactions: [],
      }}
      onCancelReply={() => {}}
      onSend={async () => {}}
      onTypingChange={() => {}}
    />,
  );
  const button = markup.match(/<button\b[^>]*title="Cancel reply"[^>]*>/)?.[0];
  expect(button).toContain('aria-label="Cancel reply"');
});

it("gives the message textbox an explicit label without replacing its placeholder", () => {
  const markup = renderToStaticMarkup(
    <MessageComposer
      replyingTo={null}
      onCancelReply={() => {}}
      onSend={async () => {}}
      onTypingChange={() => {}}
    />,
  );
  const textbox = markup.match(/<textarea\b[^>]*>/)?.[0];

  expect(textbox).toContain('aria-label="Write an encrypted message"');
  expect(textbox).toContain('placeholder="Write an encrypted message..."');
});

it("exposes the emoji picker trigger as initially collapsed", () => {
  const markup = renderToStaticMarkup(
    <MessageComposer
      replyingTo={null}
      onCancelReply={() => {}}
      onSend={async () => {}}
      onTypingChange={() => {}}
    />,
  );
  const trigger = markup.match(/<button\b[^>]*title="Insert emoji"[^>]*>/)?.[0];

  expect(trigger).toContain('aria-expanded="false"');
  expect(trigger).toContain('aria-label="Insert emoji"');
});

it.each([
  ["enter", false],
  ["ctrl_enter", true],
] as const)("exposes the send shortcut toggle in %s mode", (shortcut, pressed) => {
  const preference = vi.spyOn(preferences, "loadComposerSendShortcutPreference").mockReturnValue(shortcut);
  try {
    const markup = renderToStaticMarkup(
      <MessageComposer
        replyingTo={null}
        onCancelReply={() => {}}
        onSend={async () => {}}
        onTypingChange={() => {}}
      />,
    );
    const trigger = markup.match(/<button\b[^>]*title="Send with:[^>]*>/)?.[0];

    expect(trigger).toContain('aria-label="Require Ctrl or Command plus Enter to send"');
    expect(trigger).toContain(`aria-pressed="${pressed}"`);
  } finally {
    preference.mockRestore();
  }
});

it("defaults the composer textarea to overflow-y-hidden instead of permanent overflow-y-auto", () => {
  const markup = renderToStaticMarkup(
    <MessageComposer
      replyingTo={null}
      onCancelReply={() => {}}
      onSend={async () => {}}
      onTypingChange={() => {}}
    />,
  );
  const textbox = markup.match(/<textarea\b[^>]*>/)?.[0];
  expect(textbox).toContain("overflow-y-hidden");
  expect(textbox).not.toContain("overflow-y-auto");
});

it("renders the open emoji picker popover with w-max so 8 columns do not collapse", () => {
  // State order in MessageComposer: text, attachmentPath, pastedAttachment, attachmentName,
  // attachmentPreviewKind, error, sending, isDragOver, showEmojiPicker
  for (let i = 0; i < 8; i++) {
    initialState.mockImplementationOnce((v) => v);
  }
  initialState.mockReturnValueOnce(true);
  const markup = renderToStaticMarkup(
    <MessageComposer
      replyingTo={null}
      onCancelReply={() => {}}
      onSend={async () => {}}
      onTypingChange={() => {}}
    />,
  );
  expect(markup).toContain("w-max grid grid-cols-[repeat(8,2rem)]");
});

it("extracts valid pasted images without plain text and rejects disallowed or oversized blobs", () => {
  const makeFile = (name: string, type: string, size: number) =>
    ({ name, type, size } as unknown as File);

  const png = makeFile("shot.png", "image/png", 128);
  const extracted = extractPastedImageFile({
    getData: () => "",
    items: [{ kind: "file", type: "image/png", getAsFile: () => png }],
  });
  expect(extracted).toEqual({
    ok: true,
    file: png,
    fileName: "shot.png",
    mimeType: "image/png",
  });

  // Mixed plain text + image must not hijack normal text paste
  const withText = extractPastedImageFile({
    getData: (fmt) => (fmt === "text/plain" ? "copied text" : ""),
    items: [{ kind: "file", type: "image/png", getAsFile: () => png }],
  });
  expect(withText).toBeNull();

  // Disallowed image MIME
  const svg = makeFile("icon.svg", "image/svg+xml", 64);
  expect(
    extractPastedImageFile({
      getData: () => "",
      items: [{ kind: "file", type: "image/svg+xml", getAsFile: () => svg }],
    }),
  ).toEqual({
    ok: false,
    error: "Allowed pasted image formats: PNG, JPG, WEBP, GIF.",
  });

  // Oversized blob (> 50 MB)
  const huge = makeFile("huge.png", "image/png", MAX_ATTACHMENT_BYTES + 1);
  expect(
    extractPastedImageFile({
      getData: () => "",
      items: [{ kind: "file", type: "image/png", getAsFile: () => huge }],
    }),
  ).toEqual({
    ok: false,
    error: "Attachment exceeds the 50 MB limit.",
  });

  expect(encodeBytesToBase64(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe("iVBORw==");
});
