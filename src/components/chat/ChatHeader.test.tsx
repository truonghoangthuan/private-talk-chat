import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ChatHeader } from "./ChatHeader";

it.each(["comfortable", "compact"] as const)(
  "exposes a stable compact-spacing toggle name in %s mode",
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
      />,
    );

    expect(markup).toMatch(new RegExp(
      `<button(?=[^>]*aria-label="Compact message spacing")(?=[^>]*aria-pressed="${density === "compact"}")[^>]*>`,
    ));
  },
);
