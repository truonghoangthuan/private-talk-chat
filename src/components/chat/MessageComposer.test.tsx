import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import * as preferences from "../../lib/preferences";
import { MessageComposer } from "./MessageComposer";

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
