import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Sidebar } from "./Sidebar";

function renderSidebar(count: number, selectedConversationId: string | null = null) {
  return renderToStaticMarkup(
    <Sidebar
      currentUserId="demo"
      contacts={[]}
      conversations={Array.from({ length: count }, (_, index) => ({
        id: String(index), is_group: true, name: `Demo group ${index}`, host_id: null,
        current_epoch: 1, needs_rekey: false, channel_fingerprint: null, members: [],
        latest_preview: null, latest_timestamp: null, unread_count: 1, updated_at: "2026-01-01T00:00:00Z",
      }))}
      selectedConversationId={selectedConversationId}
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
}

it.each([0, 1, 101])("names the unread filter with %i unread conversations", (count) => {
  const markup = renderSidebar(count);
  const button = markup.match(/<button[^>]*aria-label="Unread conversations only"[^>]*>/)?.[0];
  expect(button).toBeDefined();
  expect(button).toContain('aria-pressed="false"');
  const id = button?.match(/aria-describedby="([^"]+)"/)?.[1];
  expect(id).toBeDefined();
  expect(markup).toContain(`<span id="${id}" hidden="">${count} unread ${count === 1 ? "conversation" : "conversations"}</span>`);
});

it("marks only the open conversation button as current", () => {
  const markup = renderSidebar(2, "1");
  expect(markup.match(/aria-current="true"/g)).toHaveLength(1);
  expect(markup).toMatch(/<button[^>]*aria-current="true"[^>]*>(?:(?!<\/button>).)*Demo group 1/);
});

it.each([null, "not-listed"])("marks no row as current when selection is %s", (selection) => {
  expect(renderSidebar(2, selection)).not.toContain("aria-current");
});

it("renders timestamps on active rows and keeps idle previews full-width without inline action buttons", () => {
  const markup = renderSidebar(1);
  expect(markup).toContain("Jan 1");
  expect(markup).toContain("opacity-0 pointer-events-none");
});

it("renders incoming/outgoing requests, remove/block actions, and blocked users section", () => {
  const markup = renderToStaticMarkup(
    <Sidebar
      currentUserId="me"
      contacts={[
        { id: "u1", username: "bob", display_name: "Bob", avatar_url: null, is_online: true, availability: "available", status_note: null },
      ]}
      contactRequests={{
        incoming: [
          {
            user_id: "u2",
            username: "carol",
            display_name: "Carol",
            avatar_url: null,
            direction: "incoming",
            created_at: "2026-01-01T00:00:00Z",
          },
        ],
        outgoing: [
          {
            user_id: "u3",
            username: "dave",
            display_name: "Dave",
            avatar_url: null,
            direction: "outgoing",
            created_at: "2026-01-01T00:00:00Z",
          },
        ],
        blocked: [
          {
            user_id: "u4",
            username: "eve",
            display_name: "Eve",
            avatar_url: null,
            blocked_at: "2026-01-01T00:00:00Z",
          },
        ],
      }}
      conversations={[]}
      selectedConversationId={null}
      onlineUserIds={new Set()}
      typingByConversation={{}}
      mutedConversationIds={[]}
      manuallyUnreadConversationIds={[]}
      drafts={{}}
      activeTab="contacts"
      onTabChange={() => {}}
      onToggleMuted={() => {}}
      onToggleManuallyUnread={() => {}}
      onMarkAllRead={async () => {}}
      onAddContactByUsername={async () => {}}
      onRespondContactRequest={async () => {}}
      onRemoveContact={async () => {}}
      onBlockUser={async () => {}}
      onUnblockUser={async () => {}}
      onStartDirectChat={async () => {}}
      onSelectConversation={() => {}}
      onOpenCreateGroup={() => {}}
    />,
  );
  expect(markup).toContain("Pending Requests (1)");
  expect(markup).toContain('aria-label="Accept carol"');
  expect(markup).toContain('aria-label="Decline carol"');
  expect(markup).toContain('aria-label="Block carol"');
  expect(markup).toContain("Sent Requests (1)");
  expect(markup).toContain('aria-label="Remove bob"');
  expect(markup).toContain('aria-label="Block bob"');
  expect(markup).toContain("Blocked Users (1)");
});

it("orders controlled pinnedConversationIds at the top of the sidebar", () => {
  const convs = [
    {
      id: "c1", is_group: true, name: "Alpha", host_id: null,
      current_epoch: 1, needs_rekey: false, channel_fingerprint: null, members: [],
      latest_preview: null, latest_timestamp: null, unread_count: 0, updated_at: "2026-01-02T00:00:00Z",
    },
    {
      id: "c2", is_group: true, name: "Beta", host_id: null,
      current_epoch: 1, needs_rekey: false, channel_fingerprint: null, members: [],
      latest_preview: null, latest_timestamp: null, unread_count: 0, updated_at: "2026-01-01T00:00:00Z",
    },
  ];
  const html = renderToStaticMarkup(
    <Sidebar
      currentUserId="me"
      contacts={[]}
      conversations={convs}
      selectedConversationId={null}
      onlineUserIds={new Set()}
      typingByConversation={{}}
      mutedConversationIds={[]}
      pinnedConversationIds={["c2"]}
      manuallyUnreadConversationIds={[]}
      drafts={{}}
      activeTab="conversations"
      onTabChange={() => {}}
      onToggleMuted={() => {}}
      onTogglePinned={() => {}}
      onToggleManuallyUnread={() => {}}
      onMarkAllRead={async () => {}}
      onAddContactByUsername={async () => {}}
      onStartDirectChat={async () => {}}
      onSelectConversation={() => {}}
      onOpenCreateGroup={() => {}}
    />
  );
  expect(html.indexOf("Beta")).toBeLessThan(html.indexOf("Alpha"));
});

it("renders Saved tab list, Jump and Unsave callbacks, empty state, and 3-tab navigation", () => {
  const emptyHtml = renderToStaticMarkup(
    <Sidebar
      currentUserId="me"
      contacts={[]}
      conversations={[]}
      selectedConversationId={null}
      onlineUserIds={new Set()}
      typingByConversation={{}}
      mutedConversationIds={[]}
      manuallyUnreadConversationIds={[]}
      drafts={{}}
      activeTab="saved"
      onTabChange={() => {}}
      onToggleMuted={() => {}}
      onToggleManuallyUnread={() => {}}
      onMarkAllRead={async () => {}}
      onAddContactByUsername={async () => {}}
      onStartDirectChat={async () => {}}
      onSelectConversation={() => {}}
      onOpenCreateGroup={() => {}}
      savedBookmarks={[]}
    />,
  );
  expect(emptyHtml).toContain("No saved messages yet.");
  expect(emptyHtml).toContain('id="sidebar-tab-saved"');

  const populatedHtml = renderToStaticMarkup(
    <Sidebar
      currentUserId="me"
      contacts={[]}
      conversations={[]}
      selectedConversationId={null}
      onlineUserIds={new Set()}
      typingByConversation={{}}
      mutedConversationIds={[]}
      manuallyUnreadConversationIds={[]}
      drafts={{}}
      activeTab="saved"
      onTabChange={() => {}}
      onToggleMuted={() => {}}
      onToggleManuallyUnread={() => {}}
      onMarkAllRead={async () => {}}
      onAddContactByUsername={async () => {}}
      onStartDirectChat={async () => {}}
      onSelectConversation={() => {}}
      onOpenCreateGroup={() => {}}
      savedBookmarks={[
        {
          conversation_id: "c1",
          conversation_title: "Design Team",
          message_id: "m1",
          sender_id: "u1",
          sender_display_name: "Bob",
          text_preview: "Ship checklist",
          attachment_file_name: null,
          message_created_at: "2026-11-26T10:00:00Z",
          saved_at: "2026-11-26T11:00:00Z",
        },
      ]}
      onJumpToBookmark={() => {}}
      onRemoveBookmark={() => {}}
    />,
  );
  expect(populatedHtml).toContain("Design Team");
  expect(populatedHtml).toContain("Ship checklist");
  expect(populatedHtml).toContain("Jump");
  expect(populatedHtml).toContain("Unsave");
});
