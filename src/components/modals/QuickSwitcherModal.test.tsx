import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { QuickSwitcherModal } from "./QuickSwitcherModal";

const { initialState } = vi.hoisted(() => ({ initialState: vi.fn((value: unknown) => value) }));
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return { ...react, useState: (value: unknown) => react.useState(initialState(value)) };
});

function renderEmptySwitcher() {
  return renderToStaticMarkup(
    <QuickSwitcherModal
      conversations={[]}
      currentUserId="demo"
      pinnedConversationIds={[]}
      onSelectConversation={() => {}}
      onClose={() => {}}
    />
  );
}

it("explains when there are no conversations to switch to", () => {
  const markup = renderEmptySwitcher();
  expect(markup).toContain("No conversations yet.");
  expect(markup).not.toContain("No conversations match");
});

it("mounts an empty status before the user starts filtering", () => {
  expect(renderEmptySwitcher()).toMatch(/<span[^>]*role="status"[^>]*><\/span>/);
});

it("offers a named close button even without conversation results", () => {
  expect(renderEmptySwitcher()).toMatch(/<button\b[^>]*type="button"[^>]*aria-label="Close Quick Switcher"/);
});

it("renders synthetic Note to Self entry when conversation filter results are empty", () => {
  const emptyMarkup = renderToStaticMarkup(
    <QuickSwitcherModal
      conversations={[]}
      currentUserId="demo"
      pinnedConversationIds={[]}
      onSelectConversation={() => {}}
      onOpenNoteToSelf={async () => {}}
      onClose={() => {}}
    />
  );
  expect(emptyMarkup).toContain("Note to Self");
  expect(emptyMarkup).not.toContain("No conversations yet.");

  // query = "note" with unrelated conversations yields results = []
  initialState.mockImplementationOnce((v) => v); // mode
  initialState.mockReturnValueOnce("note"); // query
  const filteredMarkup = renderToStaticMarkup(
    <QuickSwitcherModal
      conversations={[
        {
          id: "c1",
          is_group: true,
          name: "Ops",
          host_id: "u1",
          current_epoch: 1,
          needs_rekey: false,
          channel_fingerprint: null,
          members: [],
          latest_preview: null,
          latest_timestamp: null,
          unread_count: 0,
          is_self: false,
          unread_attention_message_ids: [],
          updated_at: "2026-12-03T00:00:00Z",
        },
      ]}
      currentUserId="demo"
      pinnedConversationIds={[]}
      onSelectConversation={() => {}}
      onOpenNoteToSelf={async () => {}}
      onClose={() => {}}
    />
  );
  expect(filteredMarkup).toContain("Note to Self");
  expect(filteredMarkup).not.toContain('No conversations match "note"');
});

it("resolves contactNicknames for global search hit senders", () => {
  initialState.mockReturnValueOnce("messages"); // mode
  initialState.mockReturnValueOnce("deploy"); // query
  initialState.mockImplementationOnce((v) => v); // activeIndex
  initialState.mockReturnValueOnce([
    {
      conversation_id: "c1",
      message_id: "m1",
      sender_id: "u2",
      sender_display_name: "Original Bob",
      created_at: "2026-12-03T00:00:00Z",
      snippet: "Ready to deploy",
      matched_file_name: null,
    },
  ]); // messageHits

  const markup = renderToStaticMarkup(
    <QuickSwitcherModal
      conversations={[
        {
          id: "c1",
          is_group: true,
          name: "Ops",
          host_id: "u1",
          current_epoch: 1,
          needs_rekey: false,
          channel_fingerprint: null,
          members: [],
          latest_preview: null,
          latest_timestamp: null,
          unread_count: 0,
          is_self: false,
          unread_attention_message_ids: [],
          updated_at: "2026-12-03T00:00:00Z",
        },
      ]}
      currentUserId="demo"
      pinnedConversationIds={[]}
      contactNicknames={{ u2: "Bob (Ops)" }}
      onSelectConversation={() => {}}
      onJumpToGlobalSearchHit={() => {}}
      onClose={() => {}}
    />
  );
  expect(markup).toContain("Bob (Ops)");
  expect(markup).not.toContain("Original Bob");
});
