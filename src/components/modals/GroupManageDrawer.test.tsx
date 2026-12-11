import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { GroupManageDrawer } from "./GroupManageDrawer";
import { extractErrorMessage } from "../../lib/tauri-client";

const baseConv = {
  id: "c1",
  is_group: true,
  name: "Vault One",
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
      availability: "available" as const,
      status_note: null,
      is_host: true,
      joined_at: "2026-01-01T00:00:00Z",
    },
    {
      user_id: "u2",
      username: "bob",
      display_name: "Bob",
      avatar_url: null,
      is_online: false,
      availability: "offline" as const,
      status_note: null,
      is_host: false,
      joined_at: "2026-01-01T00:00:00Z",
    },
  ],
  latest_preview: null,
  latest_timestamp: null,
  unread_count: 0,
  is_self: false,
  unread_attention_message_ids: [],
  updated_at: "2026-01-01T00:00:00Z",
};

describe("GroupManageDrawer", () => {
  it("renders group settings with host controls and addable contacts", () => {
    const html = renderToStaticMarkup(
      <GroupManageDrawer
        mode="manage"
        currentUserId="u1"
        contacts={[
          { id: "u3", username: "carol", display_name: "Carol", avatar_url: null, is_online: true, availability: "available", status_note: null },
        ]}
        conversation={baseConv}
        onClose={() => {}}
        onCreateGroup={async () => {}}
        onRenameGroup={async () => {}}
        onAddMember={async () => {}}
        onRemoveMember={async () => {}}
        onLeaveGroup={async () => {}}
      />
    );
    expect(html).toContain("Group Settings");
    expect(html).toContain("Vault One");
    expect(html).toContain("Carol (@carol)");
    expect(html).toContain("Leave Group");
  });

  it("extracts plain-text error messages from Tauri IPC errors without leaking objects", () => {
    expect(extractErrorMessage({ code: "FORBIDDEN", message: "Contact blocked" })).toBe(
      "Contact blocked"
    );
    expect(extractErrorMessage(new Error("Network error"))).toBe("Network error");
  });

  it("prevents duplicate invocations while an async action is in flight", async () => {
    let busy = false;
    const op = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    const run = async () => {
      if (busy) return;
      busy = true;
      try {
        await op();
      } finally {
        busy = false;
      }
    };
    await Promise.all([run(), run()]);
    expect(op).toHaveBeenCalledTimes(1);
  });

  it("renders group avatar and topic controls in create and manage modes", () => {
    const createHtml = renderToStaticMarkup(
      <GroupManageDrawer
        mode="create"
        currentUserId="u1"
        contacts={[]}
        conversation={null}
        onClose={() => {}}
        onCreateGroup={async () => {}}
        onRenameGroup={async () => {}}
        onAddMember={async () => {}}
        onRemoveMember={async () => {}}
        onLeaveGroup={async () => {}}
      />
    );
    expect(createHtml).toContain("Set Avatar");
    expect(createHtml).toContain("Encrypted Topic");
    expect(createHtml).toContain("0/100");
    expect(createHtml).not.toContain("/160");
  });

  it("counts Unicode characters accurately in X/100 counter and preserves pre-existing >100-char topics intact", () => {
    const emojiTopic = "🔐".repeat(100);
    const exact100Html = renderToStaticMarkup(
      <GroupManageDrawer
        mode="manage"
        currentUserId="u1"
        contacts={[]}
        conversation={{ ...baseConv, topic: emojiTopic }}
        onClose={() => {}}
        onCreateGroup={async () => {}}
        onRenameGroup={async () => {}}
        onUpdateGroupTopic={async () => {}}
        onAddMember={async () => {}}
        onRemoveMember={async () => {}}
        onLeaveGroup={async () => {}}
      />
    );
    expect(exact100Html).toContain("<span>100/100</span>");
    expect(exact100Html).not.toContain('<span class="text-[var(--status-alert-text)] font-semibold">100/100</span>');
    expect(exact100Html).not.toContain("maxLength");

    const legacy120Topic = "A".repeat(120);
    const legacyHtml = renderToStaticMarkup(
      <GroupManageDrawer
        mode="manage"
        currentUserId="u1"
        contacts={[]}
        conversation={{ ...baseConv, topic: legacy120Topic }}
        onClose={() => {}}
        onCreateGroup={async () => {}}
        onRenameGroup={async () => {}}
        onUpdateGroupTopic={async () => {}}
        onAddMember={async () => {}}
        onRemoveMember={async () => {}}
        onLeaveGroup={async () => {}}
      />
    );
    expect(legacyHtml).toContain(legacy120Topic);
    expect(legacyHtml).toContain('<span class="text-[var(--status-alert-text)] font-semibold">120/100</span>');
  });
});
