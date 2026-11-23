import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import * as preferences from "../../lib/preferences";
import { MessageComposer } from "./MessageComposer";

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
        created_at: "2026-11-23T00:00:00Z", seen_by: [],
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
