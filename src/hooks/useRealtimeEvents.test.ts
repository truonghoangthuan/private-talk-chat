import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Titlebar } from "../components/layout/Titlebar";
import type { ConversationDto, MessageDto, SavedBookmarkDto } from "../lib/types";
import {
  applyMessageUpsertToConversations,
  applyAttentionUpsertToConversations,
} from "../lib/conversations";
import {
  applyReadReceiptsBatch,
  upsertMessageWithReplySync,
} from "../lib/timeline";
import { ConversationViewCache } from "./useConversationMessages";
import { shouldAutoMarkIncomingSeen } from "./useRealtimeEvents";

function makeMsg(overrides: Partial<MessageDto> = {}): MessageDto {
  return {
    id: "m-1",
    conversation_id: "c-1",
    sender_id: "u-1",
    sender_username: "alice",
    sender_display_name: "Alice",
    sender_avatar_url: null,
    epoch: 1,
    reply_to: null,
    system_notice: null,
    text: "hello",
    attachment: null,
    is_forwarded: false,
    is_edited: false,
    edited_at: null,
    is_removed: false,
    removed_at: null,
    is_pinned: false,
    pinned_at: null,
    pinned_by_display_name: null,
    created_at: "2026-12-04T00:00:00Z",
    expires_at: null,
    status: "verified",
    seen_by: [],
    reactions: [],
    poll: null,
    ...overrides,
  };
}

function makeConv(overrides: Partial<ConversationDto> = {}): ConversationDto {
  return {
    id: "c-1",
    is_group: false,
    name: null,
    avatar_url: null,
    topic: null,
    host_id: null,
    current_epoch: 1,
    needs_rekey: false,
    channel_fingerprint: null,
    members: [],
    latest_preview: "hello",
    latest_timestamp: "2026-12-04T00:00:00Z",
    unread_count: 0,
    is_self: false,
    unread_attention_message_ids: [],
    disappearing_ttl_seconds: null,
    updated_at: "2026-12-04T00:00:00Z",
    ...overrides,
  };
}

describe("US4 useRealtimeEvents batching, no-op short-circuits, and eviction", () => {
  it("applies realtime:read_receipts_batch across multiple messages in a single transition", () => {
    const m1 = makeMsg({ id: "m-1", seen_by: [] });
    const m2 = makeMsg({ id: "m-2", seen_by: [] });
    const m3 = makeMsg({ id: "m-3", seen_by: [] });
    const list = [m1, m2, m3];

    const receiptBob = {
      user_id: "u-2",
      username: "bob",
      display_name: "Bob",
      avatar_url: null,
      seen_at: "2026-12-04T00:01:00Z",
    };
    const updated = applyReadReceiptsBatch(list, [
      { message_id: "m-1", seen_by: [receiptBob] },
      {
        message_id: "m-3",
        seen_by: [{ ...receiptBob, seen_at: "2026-12-04T00:01:05Z" }],
      },
    ]);

    expect(updated).not.toBe(list);
    expect(updated[0].seen_by).toHaveLength(1);
    expect(updated[1]).toBe(m2);
    expect(updated[2].seen_by).toHaveLength(1);

    // Same receipts applied again return identical array reference (no redundant redraw).
    const noop = applyReadReceiptsBatch(updated, [
      { message_id: "m-1", seen_by: [{ ...receiptBob }] },
    ]);
    expect(noop).toBe(updated);
  });

  it("short-circuits already-reconciled self-sent message_upsert across timeline and sidebar", () => {
    const existing = makeMsg({
      id: "m-self",
      sender_id: "u-1",
      text: "already local",
      created_at: "2026-12-04T00:00:00Z",
    });
    const list = [existing];
    const nextList = upsertMessageWithReplySync(list, { ...existing });
    expect(nextList).toBe(list);

    const convs = [
      makeConv({
        id: "c-1",
        latest_preview: "already local",
        latest_timestamp: "2026-12-04T00:00:00Z",
        updated_at: "2026-12-04T00:00:00Z",
        unread_count: 0,
      }),
    ];
    const sidebarRes = applyMessageUpsertToConversations(
      convs,
      { ...existing },
      "u-1",
      "c-1",
      new Set()
    );
    expect(sidebarRes.next).toBe(convs);

    const attentionNext = applyAttentionUpsertToConversations(
      sidebarRes.next,
      { ...existing },
      "u-1",
      "alice",
      false
    );
    expect(attentionNext).toBe(convs);
  });

  it("prunes conversation caches, bookmarks, typing, toasts, and replyingTo on removal and expiry", async () => {
    const viewCache = new ConversationViewCache();
    const mKeep = makeMsg({ id: "m-keep", conversation_id: "c-1" });
    const mExpire = makeMsg({ id: "m-exp", conversation_id: "c-1" });
    viewCache.set("c-1", {
      messages: [mKeep, mExpire],
      pinnedMessages: [],
      hasMoreHistory: false,
      syncedAt: 1,
    });
    viewCache.set("c-2", {
      messages: [makeMsg({ id: "m-2", conversation_id: "c-2" })],
      pinnedMessages: [],
      hasMoreHistory: false,
      syncedAt: 1,
    });

    viewCache.evictExpired("c-1", ["m-exp"]);
    expect(viewCache.get("c-1")?.messages.map((m) => m.id)).toEqual(["m-keep"]);

    viewCache.evict("c-2");
    expect(viewCache.get("c-2")).toBeUndefined();

    const { pruneConversationRemovalState, pruneExpiredMessageUiState } = await import(
      "../lib/timeline"
    );

    const bookmarks: SavedBookmarkDto[] = [
      {
        conversation_id: "c-1",
        conversation_title: "Chat",
        message_id: "m-exp",
        sender_id: "u-1",
        sender_display_name: "Alice",
        text_preview: "old",
        attachment_file_name: null,
        message_created_at: "2026-12-04T00:00:00Z",
        saved_at: "2026-12-04T00:00:01Z",
      },
      {
        conversation_id: "c-2",
        conversation_title: "Group",
        message_id: "m-other",
        sender_id: "u-2",
        sender_display_name: "Bob",
        text_preview: "other",
        attachment_file_name: null,
        message_created_at: "2026-12-04T00:00:00Z",
        saved_at: "2026-12-04T00:00:01Z",
      },
    ];
    const expResult = pruneExpiredMessageUiState(
      {
        bookmarks,
        replyingTo: mExpire,
        toasts: [
          {
            id: "t-1",
            conversationId: "c-1",
            conversationTitle: "Chat",
            senderDisplayName: "Alice",
            preview: "hi",
            createdAt: 1,
          },
        ],
        lightboxMessageId: "m-exp",
      },
      [{ conversation_id: "c-1", message_ids: ["m-exp"] }]
    );
    expect(expResult.bookmarks.map((b) => b.message_id)).toEqual(["m-other"]);
    expect(expResult.replyingTo).toBeNull();
    expect(expResult.lightboxMessageId).toBeNull();

    const remResult = pruneConversationRemovalState(
      {
        typingByConv: {
          "c-2": [{ user_id: "u-2", display_name: "Bob" }],
          "c-1": [],
        },
        bookmarks,
        toasts: [
          {
            id: "t-2",
            conversationId: "c-2",
            conversationTitle: "Group",
            senderDisplayName: "Bob",
            preview: "hi",
            createdAt: 1,
          },
        ],
        replyingTo: makeMsg({ id: "m-2", conversation_id: "c-2" }),
      },
      "c-2"
    );
    expect(remResult.typingByConv["c-2"]).toBeUndefined();
    expect(remResult.bookmarks.map((b) => b.conversation_id)).toEqual(["c-1"]);
    expect(remResult.toasts).toEqual([]);
    expect(remResult.replyingTo).toBeNull();
  });

  it("does not mark active-conversation incoming messages seen or zero unread while window is unfocused", () => {
    const incoming = makeMsg({
      id: "m-unfocused",
      conversation_id: "c-1",
      sender_id: "u-2",
      created_at: "2026-12-04T00:05:00Z",
    });

    expect(shouldAutoMarkIncomingSeen(incoming, "u-1", false)).toBe(false);
    expect(shouldAutoMarkIncomingSeen(incoming, "u-1", true)).toBe(true);
    expect(shouldAutoMarkIncomingSeen(incoming, "u-1", undefined)).toBe(true);
    expect(
      shouldAutoMarkIncomingSeen(makeMsg({ id: "m-own", sender_id: "u-1" }), "u-1", true)
    ).toBe(false);

    const convs = [
      makeConv({
        id: "c-1",
        unread_count: 0,
        latest_timestamp: "2026-12-04T00:00:00Z",
      }),
    ];
    const unfocusedRes = applyMessageUpsertToConversations(
      convs,
      incoming,
      "u-1",
      null,
      new Set()
    );
    expect(unfocusedRes.incrementedUnread).toBe(true);
    expect(unfocusedRes.next[0].unread_count).toBe(1);

    const focusedRes = applyMessageUpsertToConversations(
      convs,
      incoming,
      "u-1",
      "c-1",
      new Set()
    );
    expect(focusedRes.incrementedUnread).toBe(false);
    expect(focusedRes.next[0].unread_count).toBe(0);
  });

  it("hides Titlebar unread count badge when window is unfocused", () => {
    const focusedHtml = renderToStaticMarkup(
      React.createElement(Titlebar, {
        unlocked: true,
        sidebarCollapsed: true,
        unreadConversationCount: 5,
        isWindowFocused: true,
        onToggleSidebar: () => {},
      })
    );
    expect(focusedHtml).toContain("5 unread conversations");

    const blurredHtml = renderToStaticMarkup(
      React.createElement(Titlebar, {
        unlocked: true,
        sidebarCollapsed: true,
        unreadConversationCount: 5,
        isWindowFocused: false,
        onToggleSidebar: () => {},
      })
    );
    expect(blurredHtml).not.toContain("5 unread conversations");
  });

  it("mounts useRealtimeEvents, dispatches presence/upsert/read/delete/removal events, and unlistens on cleanup", async () => {
    const states: unknown[] = [];
    const refs: Array<{ current: unknown }> = [];
    const effects: Array<{ deps?: unknown[]; fn?: () => void | (() => void); cleanup?: () => void }> = [];
    let cursor = 0;
    const sameDeps = (a?: unknown[], b?: unknown[]) =>
      Boolean(a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i])));

    vi.resetModules();
    vi.doMock("react", async (importOriginal) => {
      const actual = await importOriginal<typeof import("react")>();
      return {
        ...actual,
        useState: <T,>(init: T | (() => T)) => {
          const idx = cursor++;
          if (!(idx in states)) states[idx] = typeof init === "function" ? (init as () => T)() : init;
          return [
            states[idx] as T,
            (next: T | ((prev: T) => T)) => {
              states[idx] = typeof next === "function" ? (next as (p: T) => T)(states[idx] as T) : next;
            },
          ] as const;
        },
        useRef: <T,>(init: T) => {
          const idx = cursor++;
          if (!(idx in refs)) refs[idx] = { current: init };
          return refs[idx] as { current: T };
        },
        useEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
          const idx = cursor++;
          const prev = effects[idx];
          if (!prev || !sameDeps(prev.deps, deps)) effects[idx] = { ...prev, deps, fn };
        },
      };
    });

    try {
      const { tauriClient } = await import("../lib/tauri-client");
      const { useRealtimeEvents } = await import("./useRealtimeEvents");

      const listeners = new Map<string, (payload: unknown) => void>();
      const unlistenSpies = new Map<string, ReturnType<typeof vi.fn>>();
      const hookEvents = [
        "onPresenceChanged",
        "onTypingChanged",
        "onMessageUpsert",
        "onReadReceiptsBatch",
        "onConversationUpdated",
        "onContactAdded",
        "onPinsChanged",
        "onReactionsChanged",
        "onPollUpdated",
        "onConversationRemoved",
        "onConversationOrganizationUpdated",
        "onMessagesExpired",
        "onMessageDeleted",
      ] as const;
      const spies = hookEvents.map((name) =>
        vi.spyOn(tauriClient, name).mockImplementation((async (cb: (payload: unknown) => void) => {
          listeners.set(name, cb);
          const unlisten = vi.fn();
          unlistenSpies.set(name, unlisten);
          return unlisten;
        }) as never)
      );
      const markSeenSpy = vi.spyOn(tauriClient, "messageMarkSeen").mockResolvedValue(undefined);

      let onlineUserIds = new Set<string>();
      let presenceByUser: Record<string, import("../lib/types").PresenceInfoDto> = {};
      let messages: MessageDto[] = [makeMsg({ id: "m-1", conversation_id: "c-1", seen_by: [] })];
      let conversations: ConversationDto[] = [makeConv({ id: "c-1", unread_count: 0 })];
      const deletedPayloads: Array<{ message_id: string; conversation_id: string | null }> = [];
      const removedIds: string[] = [];

      const selectedConversationIdRef = { current: "c-1" as string | null };
      const conversationsRef = { current: conversations };
      const isWindowFocusedRef = { current: false };
      const userRef = {
        current: {
          id: "u-1",
          username: "alice",
          display_name: "Alice",
          avatar_url: null,
          identity_fingerprint: "fp-alice",
        },
      };
      const mutedConversationIdsRef = { current: [] as string[] };

      cursor = 0;
      useRealtimeEvents({
        userId: "u-1",
        userRef,
        selectedConversationIdRef,
        conversationsRef,
        mutedConversationIdsRef,
        isWindowFocusedRef,
        setOnlineUserIds: (next) => {
          onlineUserIds = typeof next === "function" ? next(onlineUserIds) : next;
        },
        setPresenceByUser: (next) => {
          presenceByUser = typeof next === "function" ? next(presenceByUser) : next;
        },
        setTypingByConv: () => {},
        setMessages: (next) => {
          messages = typeof next === "function" ? next(messages) : next;
        },
        setPinnedMessages: () => {},
        setMessageToasts: () => {},
        setConversations: (next) => {
          conversations = typeof next === "function" ? next(conversations) : next;
          conversationsRef.current = conversations;
        },
        onRefreshContactsAndConversations: async () => {},
        onConversationRemoved: (cid) => removedIds.push(cid),
        onMessageDeleted: (payload) => deletedPayloads.push(payload),
      });

      for (const eff of effects) {
        if (eff?.fn) {
          const fn = eff.fn;
          eff.fn = undefined;
          eff.cleanup = fn() || undefined;
        }
      }
      await new Promise((r) => setTimeout(r, 0));

      expect(listeners.size).toBe(hookEvents.length);

      // 1. Presence updates onlineUserIds and presenceByUser.
      listeners.get("onPresenceChanged")!({
        online_user_ids: ["u-2"],
        presence_by_user: {
          "u-2": {
            user_id: "u-2",
            is_online: true,
            availability: "available",
            status_note: "working",
          },
        },
      });
      expect(onlineUserIds.has("u-2")).toBe(true);
      expect(presenceByUser["u-2"]?.status_note).toBe("working");

      // 2. Incoming upsert while unfocused updates messages, skips markSeen, and increments unread.
      listeners.get("onMessageUpsert")!(
        makeMsg({
          id: "m-live-1",
          conversation_id: "c-1",
          sender_id: "u-2",
          text: "unfocused ping",
          created_at: "2026-12-04T00:05:00Z",
        })
      );
      expect(messages.some((m) => m.id === "m-live-1")).toBe(true);
      expect(markSeenSpy).not.toHaveBeenCalled();
      expect(conversations[0].unread_count).toBe(1);

      // 3. Incoming upsert while focused calls messageMarkSeen.
      isWindowFocusedRef.current = true;
      listeners.get("onMessageUpsert")!(
        makeMsg({
          id: "m-live-2",
          conversation_id: "c-1",
          sender_id: "u-2",
          text: "focused ping",
          created_at: "2026-12-04T00:06:00Z",
        })
      );
      expect(markSeenSpy).toHaveBeenCalledWith("c-1", "m-live-2");

      // 4. Read receipts batch updates matching message seen_by.
      listeners.get("onReadReceiptsBatch")!({
        conversation_id: "c-1",
        receipts: [
          {
            message_id: "m-1",
            seen_by: [
              {
                user_id: "u-2",
                username: "bob",
                display_name: "Bob",
                avatar_url: null,
                seen_at: "2026-12-04T00:07:00Z",
              },
            ],
          },
        ],
      });
      expect(messages.find((m) => m.id === "m-1")?.seen_by).toHaveLength(1);

      // 5. Deletion event forwards payload to onMessageDeleted.
      listeners.get("onMessageDeleted")!({ message_id: "m-del", conversation_id: null });
      expect(deletedPayloads).toEqual([{ message_id: "m-del", conversation_id: null }]);

      // 6. Conversation removal removes c-1 from state and triggers callback.
      listeners.get("onConversationRemoved")!({ conversation_id: "c-1" });
      expect(conversations).toEqual([]);
      expect(removedIds).toEqual(["c-1"]);

      // 7. Cleanup invokes all unlisten callbacks.
      effects.forEach((e) => e?.cleanup?.());
      await new Promise((r) => setTimeout(r, 0));
      for (const name of hookEvents) {
        expect(unlistenSpies.get(name)).toHaveBeenCalledTimes(1);
      }

      spies.forEach((s) => s.mockRestore());
      markSeenSpy.mockRestore();
    } finally {
      effects.forEach((e) => e?.cleanup?.());
      vi.doUnmock("react");
      vi.resetModules();
    }
  });
});
