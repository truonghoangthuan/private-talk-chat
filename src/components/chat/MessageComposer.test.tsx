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
  const button = markup.match(/<button\b[^>]*title="Attach files \(up to 50 MB each\)"[^>]*>/)?.[0];
  expect(button).toContain('aria-label="Attach files (up to 50 MB each)"');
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
        is_forwarded: false,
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
  // State order in MessageComposer: text, stagedAttachments, error, sending,
  // sendingProgress, isDragOver, showEmojiPicker
  for (let i = 0; i < 6; i++) {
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

it("renders multi-file staged attachment tray with thumbnails, extension badges, sizes, and Clear all", () => {
  const staged = [
    {
      id: "img-1",
      source: "pasted" as const,
      fileName: "pasted-image.png",
      sizeBytes: 2048,
      previewKind: "image" as const,
      previewUrl: "blob:http://localhost/shot-1",
    },
    {
      id: "vid-2",
      source: "file" as const,
      filePath: "C:\\media\\clip.mp4",
      normalizedPathKey: "c:/media/clip.mp4",
      fileName: "clip.mp4",
      sizeBytes: 1572864,
      previewKind: "video" as const,
      previewUrl: null,
    },
    {
      id: "doc-3",
      source: "file" as const,
      filePath: "C:\\docs\\notes.pdf",
      normalizedPathKey: "c:/docs/notes.pdf",
      fileName: "notes.pdf",
      sizeBytes: 512,
      previewKind: "file" as const,
      previewUrl: null,
    },
    {
      id: "img-fallback",
      source: "file" as const,
      filePath: "C:\\pics\\corrupt.png",
      normalizedPathKey: "c:/pics/corrupt.png",
      fileName: "corrupt.png",
      sizeBytes: 120,
      previewKind: "image" as const,
      previewUrl: null,
    },
  ];

  // 0: text, 1: stagedAttachments
  initialState.mockImplementationOnce((v) => v);
  initialState.mockReturnValueOnce(staged);

  const markup = renderToStaticMarkup(
    <MessageComposer
      replyingTo={null}
      onCancelReply={() => {}}
      onSend={async () => {}}
      onTypingChange={() => {}}
    />,
  );

  expect(markup).toContain('role="list"');
  expect(markup).toContain('aria-label="Staged attachments"');
  expect(markup).toContain('aria-label="Clear all staged attachments"');
  expect(markup).toContain('src="blob:http://localhost/shot-1"');
  expect(markup).toContain("2.0 KB");
  expect(markup).toContain("1.5 MB");
  expect(markup).toContain("512 B");
  expect(markup).toContain("MP4");
  expect(markup).toContain("PDF");
  expect(markup).toContain('aria-label="Remove pasted-image.png"');
  expect(markup).toContain('aria-label="Remove corrupt.png"');
});

it("renders batch sending progress and multi-file drag-over dropzone prompt", () => {
  const staged = [
    {
      id: "1",
      source: "file" as const,
      filePath: "C:\\a\\1.png",
      normalizedPathKey: "c:/a/1.png",
      fileName: "1.png",
      sizeBytes: 100,
      previewKind: "image" as const,
      previewUrl: "data:image/png;base64,AA==",
    },
    {
      id: "2",
      source: "file" as const,
      filePath: "C:\\a\\2.png",
      normalizedPathKey: "c:/a/2.png",
      fileName: "2.png",
      sizeBytes: 200,
      previewKind: "image" as const,
      previewUrl: null,
    },
  ];
  // 0: text, 1: stagedAttachments, 2: error, 3: sending, 4: sendingProgress, 5: isDragOver
  initialState.mockImplementationOnce((v) => v);
  initialState.mockReturnValueOnce(staged);
  initialState.mockImplementationOnce((v) => v);
  initialState.mockReturnValueOnce(true);
  initialState.mockReturnValueOnce({ current: 2, total: 2 });
  initialState.mockReturnValueOnce(true);

  const markup = renderToStaticMarkup(
    <MessageComposer
      replyingTo={null}
      onCancelReply={() => {}}
      onSend={async () => {}}
      onTypingChange={() => {}}
    />,
  );

  expect(markup).toContain("Sending 2 of 2...");
  expect(markup).toContain("Drop to attach files (up to 10 files, 50 MB each)");
});
