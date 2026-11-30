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
      inspectorOpen={false}
      pinnedCount={0}
      searchOpen={false}
      onToggleInspector={() => {}}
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
          avatar_url: avatarUrl, is_online: false, availability: "offline", status_note: null, is_host: false, joined_at: "",
        }],
        latest_preview: null, latest_timestamp: null, unread_count: 0, updated_at: "",
      }}
      currentUserId="demo-user"
      onlineUserIds={new Set()}
      inspectorOpen={false}
      pinnedCount={0}
      searchOpen={false}
      onToggleInspector={() => {}}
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

it("renders essential toolbar actions including Vault Inspector toggle without tab swapping", () => {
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
      inspectorOpen={false}
      pinnedCount={2}
      searchOpen={false}
      onToggleInspector={() => {}}
      onToggleSearch={() => {}}
      onOpenGroupDrawer={() => {}}
    />,
  );

  expect(markup).toMatch(/<button(?=[^>]*aria-label="Search in conversation")(?=[^>]*aria-pressed="false")[^>]*>/);
  expect(markup).toMatch(/<button(?=[^>]*aria-label="Vault Inspector")(?=[^>]*aria-pressed="false")[^>]*>/);
  expect(markup).toContain(">2</span>");
  expect(markup).not.toContain('role="tablist"');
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
      inspectorOpen={false}
      pinnedCount={0}
      searchOpen={false}
      onToggleInspector={() => {}}
      onToggleSearch={() => {}}
      onOpenGroupDrawer={() => {}}
    />,
  );

  expect(markup).not.toContain(fingerprint);
  expect(markup).not.toContain("EB45");
});

it("displays peer availability label and status note from presenceByUser", () => {
  const markup = renderToStaticMarkup(
    <ChatHeader
      conversation={{
        id: "demo", is_group: false, name: null, host_id: null,
        current_epoch: 1, needs_rekey: false, channel_fingerprint: null,
        members: [{
          user_id: "peer", username: "demo-peer", display_name: "Demo Peer",
          avatar_url: null, is_online: true, availability: "available", status_note: null, is_host: false, joined_at: "",
        }],
        latest_preview: null, latest_timestamp: null, unread_count: 0, updated_at: "",
      }}
      currentUserId="demo-user"
      onlineUserIds={new Set(["peer"])}
      presenceByUser={{
        peer: { availability: "dnd", status_note: "Deep work" },
      }}
      inspectorOpen={false}
      pinnedCount={0}
      searchOpen={false}
      onToggleInspector={() => {}}
      onToggleSearch={() => {}}
      onOpenGroupDrawer={() => {}}
    />,
  );

  expect(markup).toContain("Do Not Disturb · Deep work");
});
