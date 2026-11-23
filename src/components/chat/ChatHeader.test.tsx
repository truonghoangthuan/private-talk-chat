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

it.each(["comfortable", "compact"] as const)(
  "names header actions explicitly in %s mode",
  (density) => {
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
        density={density}
        onToggleDensity={() => {}}
        onExportConversation={() => {}}
      />,
    );

    expect(markup).toMatch(/<button[^>]*aria-label="Export conversation"[^>]*>/);
    expect(markup).toMatch(/<button(?=[^>]*aria-label="Search in conversation")(?=[^>]*aria-pressed="false")[^>]*>/);
    expect(markup).toMatch(new RegExp(
      `<button(?=[^>]*aria-label="Compact message spacing")(?=[^>]*aria-pressed="${density === "compact"}")[^>]*>`,
    ));
  },
);
