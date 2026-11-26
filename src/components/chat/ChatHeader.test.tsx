import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ChatHeader } from "./ChatHeader";

it.each([true, false])("labels the settings button only for group chats (is_group=%s)", (isGroup) => {
  const markup = renderToStaticMarkup(
    <ChatHeader
      conversation={{
        id: "demo", is_group: isGroup, name: "Demo Group", host_id: null,
        current_epoch: 1, needs_rekey: false, channel_fingerprint: null,
        members: [], latest_preview: null, latest_timestamp: null,
        unread_count: 0, updated_at: "",
      }}
      currentUserId="demo-user"
      onlineUserIds={new Set()}
      activeTab="messages"
      pinnedCount={0}
      searchOpen={false}
      onTabChange={() => {}}
      onToggleSearch={() => {}}
      onOpenGroupDrawer={() => {}}
    />,
  );

  expect(/<\/svg>Group Settings<\/button>/.test(markup)).toBe(isGroup);
});

it.each([null, "/demo-avatar.png"])("keeps the header avatar decorative (%s)", (avatarUrl) => {
  const markup = renderToStaticMarkup(
    <ChatHeader
      conversation={{
        id: "demo", is_group: false, name: null, host_id: null,
        current_epoch: 1, needs_rekey: false, channel_fingerprint: null,
        members: [{
          user_id: "peer", username: "demo-peer", display_name: "Demo Peer",
          avatar_url: avatarUrl, is_online: false, is_host: false, joined_at: "",
        }],
        latest_preview: null, latest_timestamp: null, unread_count: 0, updated_at: "",
      }}
      currentUserId="demo-user"
      onlineUserIds={new Set()}
      activeTab="messages"
      pinnedCount={0}
      searchOpen={false}
      onTabChange={() => {}}
      onToggleSearch={() => {}}
      onOpenGroupDrawer={() => {}}
    />,
  );

  expect(markup).toMatch(/<h2[^>]*>Demo Peer<\/h2>/);
  expect(markup).toMatch(/<p[^>]*>Offline<\/p>/);
  if (avatarUrl) {
    expect(markup).toMatch(/<img(?=[^>]*src="\/demo-avatar\.png")(?=[^>]*alt="")[^>]*>/);
  } else {
    expect(markup).toMatch(/<div[^>]*aria-hidden="true"[^>]*>DE<\/div>/);
  }
});

it("renders essential toolbar actions without export or compact spacing buttons", () => {
  const markup = renderToStaticMarkup(
    <ChatHeader
      conversation={{
        id: "demo", is_group: false, name: null, host_id: null,
        current_epoch: 1, needs_rekey: false, channel_fingerprint: null,
        members: [], latest_preview: null, latest_timestamp: null,
        unread_count: 0, updated_at: "",
      }}
      currentUserId="demo-user"
      onlineUserIds={new Set()}
      activeTab="messages"
      pinnedCount={0}
      searchOpen={false}
      onTabChange={() => {}}
      onToggleSearch={() => {}}
      onOpenGroupDrawer={() => {}}
    />,
  );

  expect(markup).toMatch(/<button(?=[^>]*aria-label="Search in conversation")(?=[^>]*aria-pressed="false")[^>]*>/);
  expect(markup).toContain(">Messages</button>");
  expect(markup).toContain("Pinned</span>");
  expect(markup).not.toContain('aria-label="Export conversation"');
  expect(markup).not.toContain('aria-label="Compact message spacing"');
});

it.each([true, false])("never renders channel_fingerprint even when populated (is_group=%s)", (isGroup) => {
  const fingerprint = "EB45 • 8629 • A024 • 4E04";
  const markup = renderToStaticMarkup(
    <ChatHeader
      conversation={{
        id: "demo", is_group: isGroup, name: "Demo Group", host_id: null,
        current_epoch: 2, needs_rekey: false, channel_fingerprint: fingerprint,
        members: [], latest_preview: null, latest_timestamp: null,
        unread_count: 0, updated_at: "",
      }}
      currentUserId="demo-user"
      onlineUserIds={new Set()}
      activeTab="messages"
      pinnedCount={0}
      searchOpen={false}
      onTabChange={() => {}}
      onToggleSearch={() => {}}
      onOpenGroupDrawer={() => {}}
    />,
  );

  expect(markup).not.toContain(fingerprint);
  expect(markup).toContain("E2EE");
});

it.each([0, 1, 3])("renders group subtitle as '%i members' without an Epoch suffix", (memberCount) => {
  const members = Array.from({ length: memberCount }, (_, i) => ({
    user_id: `u${i}`, username: `user${i}`, display_name: `User ${i}`,
    avatar_url: null, is_online: false, is_host: i === 0, joined_at: "",
  }));
  const markup = renderToStaticMarkup(
    <ChatHeader
      conversation={{
        id: "demo", is_group: true, name: "Team", host_id: "u0",
        current_epoch: 3, needs_rekey: false, channel_fingerprint: "EB45 • 8629 • A024 • 4E04",
        members, latest_preview: null, latest_timestamp: null,
        unread_count: 0, updated_at: "",
      }}
      currentUserId="u0"
      onlineUserIds={new Set()}
      activeTab="messages"
      pinnedCount={0}
      searchOpen={false}
      onTabChange={() => {}}
      onToggleSearch={() => {}}
      onOpenGroupDrawer={() => {}}
    />,
  );

  expect(markup).toMatch(new RegExp(`<p[^>]*>${memberCount} members</p>`));
  expect(markup).not.toContain("Epoch");
});
