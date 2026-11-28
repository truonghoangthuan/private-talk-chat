import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { VaultInspector } from "./VaultInspector";
import type { ConversationDto, MessageDto } from "../../lib/types";

const baseConv: ConversationDto = {
  id: "c1",
  is_group: true,
  name: "Vault Team",
  host_id: "u1",
  current_epoch: 2,
  needs_rekey: false,
  channel_fingerprint: "AA11 • BB22",
  members: [],
  latest_preview: null,
  latest_timestamp: null,
  unread_count: 0,
  updated_at: "2026-11-26T10:00:00Z",
};

function makeMediaMsg(idx: number): MessageDto {
  return {
    id: `m-${idx}`,
    conversation_id: "c1",
    sender_id: "u1",
    sender_username: "alice",
    sender_display_name: "Alice",
    sender_avatar_url: null,
    epoch: 1,
    status: "verified",
    text: null,
    attachment: {
      mime_type: "image/png",
      file_name: `img-${idx}.png`,
      size_bytes: 100,
      kind: "image",
      is_executable: false,
      media_url: `privatetalk-media://localhost/c1/m-${idx}`,
    },
    reply_to: null,
    is_forwarded: false,
    is_pinned: false,
    pinned_at: null,
    pinned_by_display_name: null,
    is_edited: false,
    edited_at: null,
    is_removed: false,
    removed_at: null,
    created_at: "2026-11-26T10:00:00Z",
    seen_by: [],
    reactions: [],
  };
}

describe("VaultInspector", () => {
  it("shows Show all toggle when more than 12 verified media attachments exist", () => {
    const messages = Array.from({ length: 15 }, (_, i) => makeMediaMsg(i));
    const html = renderToStaticMarkup(
      <VaultInspector
        open
        conversation={baseConv}
        currentUserId="u1"
        onlineUserIds={new Set()}
        messages={messages}
        pinnedMessages={[]}
        onClose={() => {}}
        onJumpToMessage={() => {}}
        onUnpinMessage={async () => {}}
        onOpenGroupDrawer={() => {}}
      />
    );
    expect(html).toContain("Shared Media (15)");
    expect(html).toContain("Show all (15)");
  });

  it("displays pending key rotation indicator when group needs_rekey is true", () => {
    const html = renderToStaticMarkup(
      <VaultInspector
        open
        conversation={{ ...baseConv, needs_rekey: true }}
        currentUserId="u1"
        onlineUserIds={new Set()}
        messages={[]}
        pinnedMessages={[]}
        onClose={() => {}}
        onJumpToMessage={() => {}}
        onUnpinMessage={async () => {}}
        onOpenGroupDrawer={() => {}}
      />
    );
    expect(html).toContain("Pending key rotation (rotates automatically on next message).");
  });
});
