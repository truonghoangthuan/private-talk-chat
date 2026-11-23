import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Sidebar } from "./Sidebar";

it.each([0, 1, 101])("names the unread filter with %i unread conversations", (count) => {
  const markup = renderToStaticMarkup(
    <Sidebar
      currentUserId="demo"
      contacts={[]}
      conversations={Array.from({ length: count }, (_, index) => ({
        id: String(index), is_group: true, name: "Demo group", host_id: null,
        current_epoch: 1, needs_rekey: false, channel_fingerprint: null, members: [],
        latest_preview: null, latest_timestamp: null, unread_count: 1, updated_at: "2026-01-01T00:00:00Z",
      }))}
      selectedConversationId={null}
      onlineUserIds={new Set()}
      typingByConversation={{}}
      mutedConversationIds={[]}
      manuallyUnreadConversationIds={[]}
      drafts={{}}
      activeTab="conversations"
      onTabChange={() => {}}
      onToggleMuted={() => {}}
      onToggleManuallyUnread={() => {}}
      onMarkAllRead={async () => {}}
      onAddContactByUsername={async () => {}}
      onStartDirectChat={async () => {}}
      onSelectConversation={() => {}}
      onOpenCreateGroup={() => {}}
    />,
  );
  const button = markup.match(/<button[^>]*aria-label="Unread conversations only"[^>]*>/)?.[0];
  expect(button).toBeDefined();
  expect(button).toContain('aria-pressed="false"');
  const id = button?.match(/aria-describedby="([^"]+)"/)?.[1];
  expect(id).toBeDefined();
  expect(markup).toContain(`<span id="${id}" hidden="">${count} unread ${count === 1 ? "conversation" : "conversations"}</span>`);
});
