import { describe, expect, it } from "vitest";
import {
  applyAttentionUpsertToConversations,
  clearAllAttentionIds,
  filterContacts,
  filterConversations,
  getConversationTitle,
  isMessageAttentionForViewer,
  mergeConversationUpdate,
  removeAttentionMessageId,
  resolveUserDisplayName,
} from "./conversations";
import { formatReactionTooltip } from "./reactions";
import type { ConversationDto, MessageDto } from "./types";

function makeConv(overrides: Partial<ConversationDto> = {}): ConversationDto {
  return {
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
    unread_count: 1,
    is_self: false,
    unread_attention_message_ids: [],
    updated_at: "2026-12-03T00:00:00Z",
    ...overrides,
  };
}

function makeMsg(overrides: Partial<MessageDto> = {}): MessageDto {
  return {
    id: "m1",
    conversation_id: "c1",
    sender_id: "u2",
    sender_username: "bob",
    sender_display_name: "Bob",
    sender_avatar_url: null,
    epoch: 1,
    status: "verified",
    text: "hello",
    attachment: null,
    reply_to: null,
    is_forwarded: false,
    is_pinned: false,
    pinned_at: null,
    pinned_by_display_name: null,
    is_edited: false,
    edited_at: null,
    is_removed: false,
    removed_at: null,
    reactions: [],
    seen_by: [],
    poll: null,
    link_preview: null,
    created_at: "2026-12-03T00:01:00Z",
    ...overrides,
  };
}

describe("unread attention helpers", () => {
  it("detects mentions and direct replies for verified incoming messages only", () => {
    expect(
      isMessageAttentionForViewer(makeMsg({ text: "ping @alice" }), "u1", "alice", true)
    ).toBe(true);
    expect(
      isMessageAttentionForViewer(makeMsg({ text: "ping @all" }), "u1", "alice", true)
    ).toBe(true);
    expect(
      isMessageAttentionForViewer(
        makeMsg({
          text: "reply",
          reply_to: {
            message_id: "m0",
            sender_id: "u1",
            sender_display_name: "Alice",
            status: "verified",
            text: "hi",
            has_attachment: false,
            attachment_mime: null,
            is_edited: false,
          },
        }),
        "u1",
        "alice",
        false
      )
    ).toBe(true);

    // Exclusions: own, unverified, removed, self-conv
    expect(
      isMessageAttentionForViewer(makeMsg({ sender_id: "u1", text: "@alice" }), "u1", "alice", true)
    ).toBe(false);
    expect(
      isMessageAttentionForViewer(
        makeMsg({ status: "verification_failed", text: "@alice" }),
        "u1",
        "alice",
        true
      )
    ).toBe(false);
    expect(
      isMessageAttentionForViewer(makeMsg({ is_removed: true, text: "@alice" }), "u1", "alice", true)
    ).toBe(false);
  });

  it("appends on upsert, removes on edit-away or removal, and clears per-id or globally", () => {
    let convs = [makeConv()];
    convs = applyAttentionUpsertToConversations(
      convs,
      makeMsg({ id: "m1", text: "hey @alice" }),
      "u1",
      "alice"
    );
    expect(convs[0].unread_attention_message_ids).toEqual(["m1"]);

    // Edit away mention -> removed
    convs = applyAttentionUpsertToConversations(
      convs,
      makeMsg({ id: "m1", text: "never mind", is_edited: true }),
      "u1",
      "alice"
    );
    expect(convs[0].unread_attention_message_ids).toEqual([]);

    convs = applyAttentionUpsertToConversations(
      convs,
      makeMsg({ id: "m2", text: "@all" }),
      "u1",
      "alice"
    );
    expect(removeAttentionMessageId(convs, "c1", "m2")[0].unread_attention_message_ids).toEqual([]);
    expect(clearAllAttentionIds(convs)[0].unread_attention_message_ids).toEqual([]);
  });

  it("mergeConversationUpdate preserves or updates unread_attention_message_ids across Realtime updates", () => {
    const base = makeConv({
      id: "c1",
      unread_count: 1,
      unread_attention_message_ids: ["m1"],
      updated_at: "2026-12-03T00:05:00Z",
    });

    // Authoritative empty fallback when unread_count did not drop preserves existing attention IDs
    const emptyFallback = makeConv({
      id: "c1",
      name: "Ops Renamed",
      unread_count: 1,
      unread_attention_message_ids: [],
      updated_at: "2026-12-03T00:05:00Z",
    });
    const preserved = mergeConversationUpdate([base], emptyFallback);
    expect(preserved[0].name).toBe("Ops Renamed");
    expect(preserved[0].unread_attention_message_ids).toEqual(["m1"]);

    // Populated backend DTO replaces attention list when unread > 0
    const populated = mergeConversationUpdate(
      [base],
      makeConv({
        id: "c1",
        unread_count: 2,
        unread_attention_message_ids: ["m1", "m2"],
        updated_at: "2026-12-03T00:06:00Z",
      })
    );
    expect(populated[0].unread_attention_message_ids).toEqual(["m1", "m2"]);

    // Out-of-order older conversation_updated preserves newer message state & merges IDs
    const stale = mergeConversationUpdate(
      populated,
      makeConv({
        id: "c1",
        name: "Ops OlderRename",
        unread_count: 0,
        unread_attention_message_ids: [],
        updated_at: "2026-12-03T00:04:00Z",
      })
    );
    expect(stale[0].name).toBe("Ops OlderRename");
    expect(stale[0].unread_count).toBe(2);
    expect(stale[0].unread_attention_message_ids).toEqual(["m1", "m2"]);

    // External partial read reducing unread_count adopts smaller backend attention list
    const partialRead = mergeConversationUpdate(
      populated,
      makeConv({
        id: "c1",
        unread_count: 1,
        unread_attention_message_ids: [],
        updated_at: "2026-12-03T00:06:00Z",
      })
    );
    expect(partialRead[0].unread_attention_message_ids).toEqual([]);

    // Read clearance at same or newer timestamp clears attention IDs
    const cleared = mergeConversationUpdate(
      populated,
      makeConv({
        id: "c1",
        unread_count: 0,
        unread_attention_message_ids: ["m1"],
        updated_at: "2026-12-03T00:06:00Z",
      })
    );
    expect(cleared[0].unread_attention_message_ids).toEqual([]);
  });
});

describe("Note to Self conversation helpers", () => {
  it("resolves Note to Self title and matches note/self/saved queries", () => {
    const selfConv = makeConv({
      id: "self-1",
      is_group: false,
      is_self: true,
      name: null,
      members: [
        {
          user_id: "u1",
          username: "alice",
          display_name: "Alice",
          avatar_url: null,
          is_online: true,
          availability: "available",
          status_note: null,
          is_host: false,
          joined_at: "2026-12-03T00:00:00Z",
        },
      ],
    });
    expect(getConversationTitle(selfConv, "u1")).toBe("Note to Self");
    expect(filterConversations([selfConv], "note", "u1")).toHaveLength(1);
    expect(filterConversations([selfConv], "self", "u1")).toHaveLength(1);
    expect(filterConversations([selfConv], "saved", "u1")).toHaveLength(1);
  });
});

describe("local contact nickname resolution", () => {
  it("prefers local nickname and falls back to original display name", () => {
    const nicknames = { u2: "Bob (Ops)" };
    expect(resolveUserDisplayName("u2", "Bob Builder", nicknames)).toBe("Bob (Ops)");
    expect(resolveUserDisplayName("u3", "Carol", nicknames)).toBe("Carol");
    expect(resolveUserDisplayName("u2", "Bob Builder", {})).toBe("Bob Builder");
  });

  it("updates getConversationTitle, filterConversations, and filterContacts", () => {
    const nicknames = { u2: "Minh — Backend" };
    const dm = makeConv({
      id: "dm-1",
      is_group: false,
      members: [
        {
          user_id: "u1",
          username: "me",
          display_name: "Me",
          avatar_url: null,
          is_online: true,
          availability: "available",
          status_note: null,
          is_host: false,
          joined_at: "2026-12-03T00:00:00Z",
        },
        {
          user_id: "u2",
          username: "dev_x92",
          display_name: "Original Name",
          avatar_url: null,
          is_online: false,
          availability: "offline",
          status_note: null,
          is_host: false,
          joined_at: "2026-12-03T00:00:00Z",
        },
      ],
    });
    expect(getConversationTitle(dm, "u1", nicknames)).toBe("Minh — Backend");
    expect(filterConversations([dm], "backend", "u1", nicknames)).toHaveLength(1);
    expect(filterConversations([dm], "original", "u1", nicknames)).toHaveLength(1);

    const contacts = [
      {
        id: "u2",
        username: "dev_x92",
        display_name: "Original Name",
        avatar_url: null,
        is_online: false,
        availability: "offline" as const,
        status_note: null,
      },
    ];
    expect(filterContacts(contacts, "minh", nicknames)).toHaveLength(1);
    expect(filterContacts(contacts, "dev_x92", nicknames)).toHaveLength(1);
    expect(filterContacts(contacts, "original", nicknames)).toHaveLength(1);

    expect(
      formatReactionTooltip(
        [
          { user_id: "u1", display_name: "Me" },
          { user_id: "u2", display_name: "Original Name" },
        ],
        "u1",
        nicknames
      )
    ).toBe("You, Minh — Backend");
  });
});
