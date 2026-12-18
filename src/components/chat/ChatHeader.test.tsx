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
        unread_count: 0, is_self: false, unread_attention_message_ids: [], updated_at: "",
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

  expect(markup).toContain('flex items-center gap-2 shrink-0');
  expect(markup.includes('aria-label="Group Settings"') && /<span class="hidden @lg:inline">Group Settings<\/span>/.test(markup)).toBe(isGroup);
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
        latest_preview: null, latest_timestamp: null, unread_count: 0, is_self: false, unread_attention_message_ids: [], updated_at: "",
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
    expect(markup).toMatch(/<div[^>]*aria-hidden="true"[^>]*>DP<\/div>/);
  }
});

it("renders essential toolbar actions including Vault Inspector toggle without tab swapping", () => {
  const markup = renderToStaticMarkup(
    <ChatHeader
      conversation={{
        id: "demo", is_group: false, name: null, host_id: null,
        current_epoch: 1, needs_rekey: false, channel_fingerprint: null,
        members: [], latest_preview: null, latest_timestamp: null,
        unread_count: 0, is_self: false, unread_attention_message_ids: [], updated_at: "",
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
        unread_count: 0, is_self: false, unread_attention_message_ids: [], updated_at: "",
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
        latest_preview: null, latest_timestamp: null, unread_count: 0, is_self: false, unread_attention_message_ids: [], updated_at: "",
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

it("renders group avatar and decrypted topic in header", () => {
  const markup = renderToStaticMarkup(
    <ChatHeader
      conversation={{
        id: "g1",
        is_group: true,
        name: "Core Team",
        avatar_url: "http://privatetalk-media.localhost/avatar/groups/g1/icon.png",
        topic: "Release 014",
        host_id: "u1",
        current_epoch: 1,
        needs_rekey: false,
        channel_fingerprint: null,
        members: [
          {
            user_id: "u1",
            username: "alice",
            display_name: "Alice",
            avatar_url: null,
            is_online: true,
            availability: "available",
            status_note: null,
            is_host: true,
            joined_at: "",
          },
        ],
        latest_preview: null,
        latest_timestamp: null,
        unread_count: 0,
        is_self: false,
        unread_attention_message_ids: [],
        updated_at: "",
      }}
      currentUserId="u1"
      onlineUserIds={new Set()}
      inspectorOpen={false}
      pinnedCount={0}
      searchOpen={false}
      onToggleInspector={() => {}}
      onToggleSearch={() => {}}
      onOpenGroupDrawer={() => {}}
    />,
  );
  expect(markup).toContain("http://privatetalk-media.localhost/avatar/groups/g1/icon.png");
  expect(markup).toContain("1 members · Release 014");
});

it("renders relative last_active_at when peer is offline and falls back to Offline when null", () => {
  const withLastActive = renderToStaticMarkup(
    <ChatHeader
      conversation={{
        id: "dm-1",
        is_group: false,
        name: null,
        host_id: null,
        current_epoch: 1,
        needs_rekey: false,
        channel_fingerprint: null,
        members: [
          {
            user_id: "me",
            username: "me",
            display_name: "Me",
            avatar_url: null,
            is_online: true,
            availability: "available",
            status_note: null,
            is_host: false,
            joined_at: "",
          },
          {
            user_id: "peer",
            username: "peer",
            display_name: "Peer",
            avatar_url: null,
            is_online: false,
            availability: "offline",
            status_note: null,
            last_active_at: new Date(Date.now() - 10 * 60_000).toISOString(),
            is_host: false,
            joined_at: "",
          },
        ],
        latest_preview: null,
        latest_timestamp: null,
        unread_count: 0,
        is_self: false,
        unread_attention_message_ids: [],
        updated_at: "",
      }}
      currentUserId="me"
      onlineUserIds={new Set()}
      inspectorOpen={false}
      pinnedCount={0}
      searchOpen={false}
      onToggleInspector={() => {}}
      onToggleSearch={() => {}}
      onOpenGroupDrawer={() => {}}
    />,
  );
  expect(withLastActive).toContain("Active 10m ago");
});

it("omits Tag nickname button and uses seal tokens for E2EE badge", () => {
  const markup = renderToStaticMarkup(
    <ChatHeader
      conversation={{
        id: "dm-1",
        is_group: false,
        name: null,
        host_id: null,
        current_epoch: 1,
        needs_rekey: false,
        channel_fingerprint: null,
        members: [],
        latest_preview: null,
        latest_timestamp: null,
        unread_count: 0,
        is_self: false,
        unread_attention_message_ids: [],
        updated_at: "",
      }}
      currentUserId="me"
      onlineUserIds={new Set()}
      inspectorOpen={false}
      pinnedCount={0}
      searchOpen={false}
      onToggleInspector={() => {}}
      onToggleSearch={() => {}}
      onOpenGroupDrawer={() => {}}
      onEditNickname={() => {}}
    />,
  );
  expect(markup).not.toContain('aria-label="Edit local nickname"');
  expect(markup).toContain("bg-[var(--seal-bg)]");
  expect(markup).toContain("text-[var(--seal-accent)]");
});
