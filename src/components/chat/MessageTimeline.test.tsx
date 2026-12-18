import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MessageBubble } from "./MessageBubble";
import { MessageBubblePoll } from "./MessageBubblePoll";
import { MessageFileAttachment } from "./MessageFileAttachment";
import { MessageTimeline } from "./MessageTimeline";
import { EmojiPickerPopover } from "../common/EmojiPickerPopover";
import { formatClockTime } from "../../lib/formatting";
import {
  buildTimelineItems,
  canGroupMessages,
  getBubbleRadiusClass,
  resolveBubbleClusterPosition,
  shouldAutoLoadEarlierMessages,
  upsertMessageWithReplySync,
} from "../../lib/timeline";
import type { MessageDto, PinnedMessageDto } from "../../lib/types";

function makeMessage(overrides: Partial<MessageDto> = {}): MessageDto {
  return {
    id: "m1",
    conversation_id: "c1",
    sender_id: "u1",
    sender_username: "alice",
    sender_display_name: "Alice",
    sender_avatar_url: null,
    epoch: 1,
    status: "verified",
    text: "Hello world",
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
    created_at: "2026-11-26T15:05:00.000Z",
    seen_by: [],
    reactions: [],
    poll: null,
    ...overrides,
  };
}

describe("MessageBubble timeline polish", () => {
  it("always renders Edited label even when isGroupedWithNext is true", () => {
    const html = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({ is_edited: true })}
        isOwn
        isGroupedWithNext
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(html).toContain("Edited");
    expect(html).toContain("timeline-message-row");
  });

  it("formats seen-receipt tooltip with 24-hour time when use24Hour is true", () => {
    const seenAt = "2026-11-26T16:30:00.000Z";
    const expectedTime = formatClockTime(seenAt, true);
    const html = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({
          seen_by: [
            {
              user_id: "u2",
              username: "bob",
              display_name: "Bob",
              avatar_url: null,
              seen_at: seenAt,
            },
          ],
        })}
        isOwn
        use24Hour
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(html).toContain(`Seen by Bob • ${expectedTime}`);
    expect(html).not.toContain(">Sent<");
  });

  it("renders explicit Sent indicator on own verified persisted messages without seen receipts even when grouped", () => {
    const html = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({ seen_by: [] })}
        isOwn
        isGroupedWithNext
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(html).toContain(">Sent<");
  });

  it("does not render Sent indicator on peer messages or pending messages", () => {
    const peerHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({ sender_id: "u2", seen_by: [] })}
        isOwn={false}
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(peerHtml).not.toContain(">Sent<");

    const pendingHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({ pending: true, seen_by: [] })}
        isOwn
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(pendingHtml).not.toContain(">Sent<");
    expect(pendingHtml).toContain("Sending...");
  });

  it("renders 2-letter word initials on sender avatar, 1-code-point initial on 16px seen badge, and subtle border on own bubble", () => {
    const peerHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({ sender_id: "u2", sender_display_name: "Alice Vance" })}
        isOwn={false}
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(peerHtml).toContain(">AV</div>");

    const ownHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({
          seen_by: [
            {
              user_id: "u3",
              username: "rocket",
              display_name: "🚀 Rocket",
              avatar_url: null,
              seen_at: "2026-11-26T16:30:00.000Z",
            },
          ],
        })}
        isOwn
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(ownHtml).toContain(">🚀</span>");
    expect(ownHtml).toContain("border-black/10 dark:border-white/10");
  });

  it("renders standalone 1-3 emoji verified messages at jumbo scale only without attachment or poll", () => {
    const jumboHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({ text: "🔥💯" })}
        isOwn
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(jumboHtml).toContain("text-[2.25rem]");

    const fourEmojiHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({ text: "🔥🔥🔥🔥" })}
        isOwn
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(fourEmojiHtml).not.toContain("text-[2.25rem]");
  });

  it("renders text-only link preview card on verified messages with zero img tags and hides on verification_failed", () => {
    const preview = {
      url: "https://example.com/post",
      title: "Example Post",
      description: "Encrypted summary",
      site_name: "Example",
    };
    const verifiedHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({ text: "Read https://example.com/post", link_preview: preview })}
        isOwn
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(verifiedHtml).toContain("Example Post");
    expect(verifiedHtml).toContain("Encrypted summary");
    expect(verifiedHtml).toContain("Example");
    expect(verifiedHtml).not.toContain("<img");

    const failedHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({
          status: "verification_failed",
          text: "Read https://example.com/post",
          link_preview: preview,
        })}
        isOwn
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(failedHtml).not.toContain("Example Post");
    expect(failedHtml).toContain("Verification failed — content blocked");
  });

  it("renders signed DisappearingTimerChanged system notice pill, expiry indicator, and Expired message reply preview", () => {
    const noticeHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({
          text: null,
          system_notice: { kind: "disappearing_timer_changed", ttl_seconds: 3600 },
        })}
        isOwn
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(noticeHtml).toContain("Alice set disappearing messages to 1 hour");

    const expiringHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
          reply_to: {
            message_id: "parent-exp",
            sender_id: "u2",
            sender_display_name: "Bob",
            status: "expired",
            text: null,
            quoted_text: null,
            has_attachment: false,
            attachment_mime: null,
            attachment_is_spoiler: false,
            is_edited: false,
          },
        })}
        isOwn
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(expiringHtml).toContain("Expired message");
    expect(expiringHtml).toContain("Expires in");

    const quotedReplyHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({
          reply_to: {
            message_id: "parent-quoted",
            sender_id: "u2",
            sender_display_name: "Bob",
            status: "verified",
            text: "First sentence. Focused phrase here. Last sentence.",
            quoted_text: "Focused phrase here.",
            has_attachment: false,
            attachment_mime: null,
            attachment_is_spoiler: false,
            is_edited: false,
          },
        })}
        isOwn
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(quotedReplyHtml).toContain("Focused phrase here.");
    expect(quotedReplyHtml).not.toContain("Last sentence.");
  });
});

describe("MessageTimeline historical jump-to-present banner", () => {
  it("renders Viewing older messages and Jump to present with new count when detached", () => {
    const html = renderToStaticMarkup(
      <MessageTimeline
        messages={[makeMessage()]}
        currentUserId="u1"
        highlightedMessageId={null}
        onEditMessage={async () => {}}
        onRemoveMessage={async () => {}}
        onReplyMessage={() => {}}
        onTogglePinMessage={async () => {}}
        onJumpToMessage={() => {}}
        isViewingHistorical
        historicalNewCount={3}
        onJumpToPresent={() => {}}
      />
    );
    expect(html).toContain("Viewing older messages");
    expect(html).toContain("3 new");
    expect(html).toContain("Jump to present");
  });

  it("does not render historical banner when anchored to present", () => {
    const html = renderToStaticMarkup(
      <MessageTimeline
        messages={[makeMessage()]}
        currentUserId="u1"
        highlightedMessageId={null}
        onEditMessage={async () => {}}
        onRemoveMessage={async () => {}}
        onReplyMessage={() => {}}
        onTogglePinMessage={async () => {}}
        onJumpToMessage={() => {}}
        isViewingHistorical={false}
        historicalNewCount={0}
        onJumpToPresent={() => {}}
      />
    );
    expect(html).not.toContain("Viewing older messages");
    expect(html).not.toContain("Jump to present");
  });
});

describe("MessageTimeline poll card rendering", () => {
  it("renders poll options, percentage bars, voter attribution, and creator/host-only Close Poll", () => {
    const pollMsg = makeMessage({
      id: "m-poll",
      sender_id: "u1",
      text: null,
      poll: {
        question: "Ship today?",
        allow_multiple: false,
        options: [
          {
            index: 0,
            label: "Yes",
            vote_count: 2,
            voted_by_me: true,
            voters: [
              { user_id: "u1", display_name: "Alice" },
              { user_id: "u2", display_name: "Bob" },
            ],
          },
          {
            index: 1,
            label: "No",
            vote_count: 0,
            voted_by_me: false,
            voters: [],
          },
        ],
        total_voters: 2,
        is_closed: false,
        closed_by_id: null,
        closed_by_display_name: null,
        closed_at: null,
      },
    });

    const creatorHtml = renderToStaticMarkup(
      <MessageTimeline
        messages={[pollMsg]}
        currentUserId="u1"
        groupHostId="u1"
        isGroup
        highlightedMessageId={null}
        onEditMessage={async () => {}}
        onRemoveMessage={async () => {}}
        onReplyMessage={() => {}}
        onTogglePinMessage={async () => {}}
        onJumpToMessage={() => {}}
        onVotePoll={async () => {}}
        onClosePoll={async () => {}}
      />
    );
    expect(creatorHtml).toContain("Ship today?");
    expect(creatorHtml).toContain("2 (100%)");
    expect(creatorHtml).toContain("You, Bob");
    expect(creatorHtml).toContain("Close Poll");
    expect(creatorHtml).not.toContain('aria-label="Edit message"');

    const memberHtml = renderToStaticMarkup(
      <MessageTimeline
        messages={[pollMsg]}
        currentUserId="u3"
        groupHostId="u1"
        isGroup
        highlightedMessageId={null}
        onEditMessage={async () => {}}
        onRemoveMessage={async () => {}}
        onReplyMessage={() => {}}
        onTogglePinMessage={async () => {}}
        onJumpToMessage={() => {}}
        onVotePoll={async () => {}}
        onClosePoll={async () => {}}
      />
    );
    expect(memberHtml).not.toContain("Close Poll");
  });

  it("renders EmojiPickerPopover with wrapped categories and overflow-x-hidden grid without w-max", () => {
    const html = renderToStaticMarkup(<EmojiPickerPopover onSelect={() => {}} />);
    expect(html).toContain("flex-wrap");
    expect(html).toContain("overflow-x-hidden");
    expect(html).toContain("grid-cols-8");
    expect(html).not.toContain("w-max");
    expect(html).not.toContain("overflow-x-auto");
  });

  it("clears quoted_text and attachment_is_spoiler when parent is removed via upsertMessageWithReplySync", () => {
    const parent = makeMessage({
      id: "parent-1",
      text: "Secret parent sentence.",
    });
    const child = makeMessage({
      id: "child-1",
      reply_to: {
        message_id: "parent-1",
        sender_id: "u1",
        sender_display_name: "Alice",
        status: "verified",
        text: "Secret parent sentence.",
        quoted_text: "parent sentence",
        has_attachment: true,
        attachment_mime: "image/png",
        attachment_is_spoiler: true,
        is_edited: false,
      },
    });
    const synced = upsertMessageWithReplySync([parent, child], {
      ...parent,
      is_removed: true,
      status: "removed",
      text: null,
    });
    const updatedChild = synced.find((m) => m.id === "child-1")!;
    expect(updatedChild.reply_to?.status).toBe("removed");
    expect(updatedChild.reply_to?.text).toBeNull();
    expect(updatedChild.reply_to?.quoted_text).toBeNull();
    expect(updatedChild.reply_to?.attachment_is_spoiler).toBe(false);
  });

  it("renders animate-message-in ONLY when isLiveArrival is true", () => {
    const historyHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({ id: "hist-1" })}
        isOwn={false}
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(historyHtml).not.toContain("animate-message-in");

    const liveHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({ id: "live-1" })}
        isOwn={false}
        isLiveArrival
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(liveHtml).toContain("animate-message-in");
  });

  it("constructs ContextMenu items lazily only when menuPos is set and supports expiryNowMs prop", async () => {
    const bubbleMod = await import("./MessageBubble");
    const closedItems = bubbleMod.buildMessageContextMenuItems({
      menuOpen: false,
      isOwn: true,
      message: makeMessage(),
    });
    expect(closedItems).toEqual([]);

    const expiryHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({
          id: "exp-1",
          expires_at: new Date(Date.UTC(2026, 10, 24, 1, 0, 0)).toISOString(),
        })}
        expiryNowMs={Date.UTC(2026, 10, 24, 0, 30, 0)}
        isOwn
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(expiryHtml).toContain("Expires in 30m");
  });

  it("renders SidebarRow as memoized and invokes single-batch multi-delete through MessageTimeline", async () => {
    const { vi } = await import("vitest");
    const { SidebarRow } = await import("../layout/Sidebar");
    expect(SidebarRow).toHaveProperty("$$typeof", Symbol.for("react.memo"));

    const states: unknown[] = [];
    const refs: Array<{ current: unknown }> = [];
    const memos: Array<{ deps?: unknown[]; value: unknown }> = [];
    const effects: Array<{ deps?: unknown[]; fn?: () => void | (() => void); cleanup?: () => void }> = [];
    let cursor = 0;
    const sameDeps = (a?: unknown[], b?: unknown[]) =>
      Boolean(a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i])));

    vi.resetModules();
    vi.doMock("react", async (importOriginal) => {
      const actual = await importOriginal<typeof import("react")>();
      return {
        ...actual,
        memo: <T,>(fn: T) => fn,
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
        useMemo: <T,>(fn: () => T, deps?: unknown[]) => {
          const idx = cursor++;
          if (!memos[idx] || !sameDeps(memos[idx].deps, deps)) memos[idx] = { deps, value: fn() };
          return memos[idx].value as T;
        },
        useCallback: <T,>(fn: T, deps?: unknown[]) => {
          const idx = cursor++;
          if (!memos[idx] || !sameDeps(memos[idx].deps, deps)) memos[idx] = { deps, value: fn };
          return memos[idx].value as T;
        },
        useEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
          const idx = cursor++;
          const prev = effects[idx];
          if (!prev || !sameDeps(prev.deps, deps)) effects[idx] = { ...prev, deps, fn };
        },
        useLayoutEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
          const idx = cursor++;
          const prev = effects[idx];
          if (!prev || !sameDeps(prev.deps, deps)) effects[idx] = { ...prev, deps, fn };
        },
      };
    });

    const walk = (node: unknown, visit: (el: { type: unknown; props: Record<string, unknown> }) => void): void => {
      if (Array.isArray(node)) {
        node.forEach((child) => walk(child, visit));
        return;
      }
      if (!node || typeof node !== "object") return;
      const el = node as { type?: unknown; props?: Record<string, unknown> };
      if (el.props) {
        visit({ type: el.type, props: el.props });
        walk(el.props.children, visit);
      }
    };
    const textOf = (node: unknown): string => {
      if (typeof node === "string" || typeof node === "number") return String(node);
      if (Array.isArray(node)) return node.map(textOf).join("");
      if (node && typeof node === "object" && "props" in node) {
        return textOf((node as { props?: { children?: unknown } }).props?.children);
      }
      return "";
    };

    try {
      const { MessageTimeline: MountedTimeline } = await import("./MessageTimeline");
      const TimelineFn = MountedTimeline as unknown as (props: Record<string, unknown>) => unknown;
      const onRemoveMessage = vi.fn(async () => {});
      const onRemoveMessagesBatch = vi.fn(async () => {});
      const props = {
        conversationId: "c1",
        messages: [
          makeMessage({ id: "m1", created_at: "2026-11-26T15:01:00.000Z" }),
          makeMessage({ id: "m2", created_at: "2026-11-26T15:02:00.000Z" }),
        ],
        currentUserId: "u1",
        highlightedMessageId: null,
        onRemoveMessage,
        onRemoveMessagesBatch,
        onEditMessage: async () => {},
        onReplyMessage: () => {},
        onTogglePinMessage: async () => {},
      };
      const render = () => {
        cursor = 0;
        return TimelineFn(props);
      };

      let tree = render();
      const toggleFns: Array<(id: string) => void> = [];
      walk(tree, (el) => {
        if (typeof el.props.onToggleSelect === "function") {
          toggleFns.push(el.props.onToggleSelect as (id: string) => void);
        }
      });
      expect(toggleFns.length).toBe(2);
      toggleFns[0]("m1");
      toggleFns[1]("m2");

      tree = render();
      let removeBtn: (() => void) | undefined;
      walk(tree, (el) => {
        if (el.type === "button" && textOf(el.props.children).trim() === "Remove") {
          removeBtn = el.props.onClick as () => void;
        }
      });
      expect(removeBtn).toBeTypeOf("function");
      removeBtn!();

      tree = render();
      let confirmBtn: (() => Promise<void>) | undefined;
      walk(tree, (el) => {
        if (el.type === "button" && textOf(el.props.children).includes("Confirm Remove (2)")) {
          confirmBtn = el.props.onClick as () => Promise<void>;
        }
      });
      expect(confirmBtn).toBeTypeOf("function");
      await confirmBtn!();

      expect(onRemoveMessagesBatch).toHaveBeenCalledTimes(1);
      expect(onRemoveMessagesBatch).toHaveBeenCalledWith(["m1", "m2"]);
      expect(onRemoveMessage).not.toHaveBeenCalled();
    } finally {
      effects.forEach((e) => e?.cleanup?.());
      vi.doUnmock("react");
      vi.resetModules();
    }
  });

  it("wraps MessageBubble and SidebarRow in React.memo, short-circuits syncPinnedMessage, and prunes expired toasts", async () => {
    const { SidebarRow } = await import("../layout/Sidebar");
    const { pruneExpiredMessageUiState, syncPinnedMessage } = await import("../../lib/timeline");

    expect((MessageBubble as unknown as { $$typeof?: symbol }).$$typeof).toBe(
      Symbol.for("react.memo")
    );
    expect((SidebarRow as unknown as { $$typeof?: symbol }).$$typeof).toBe(
      Symbol.for("react.memo")
    );

    const pinned: PinnedMessageDto[] = [
      {
        conversation_id: "c1",
        message_id: "pin-1",
        pinned_by_id: "u1",
        pinned_by_display_name: "Alice",
        pinned_at: "2026-12-01T10:01:00.000Z",
        message: makeMessage({ id: "pin-1", text: "Pinned" }),
      },
    ];
    const untouched = syncPinnedMessage(pinned, makeMessage({ id: "other-msg", text: "Unpinned" }));
    expect(untouched).toBe(pinned);

    const updatedPinned = syncPinnedMessage(
      pinned,
      makeMessage({ id: "pin-1", text: "Edited pin" })
    );
    expect(updatedPinned[0]?.message.text).toBe("Edited pin");

    const pruned = pruneExpiredMessageUiState(
      {
        bookmarks: [],
        replyingTo: null,
        toasts: [
          { id: "m-exp", conversationId: "c1" },
          { id: "m-keep", conversationId: "c1" },
        ],
        lightboxMessageId: null,
      },
      [{ conversation_id: "c1", message_ids: ["m-exp"] }]
    );
    expect(pruned.toasts).toEqual([{ id: "m-keep", conversationId: "c1" }]);
  });

  it("places each reader's seen avatar only on their furthest-read message, excludes currentUserId, and keeps Sent suppressed on earlier own messages", () => {
    const bob = {
      user_id: "u2",
      username: "bob",
      display_name: "Bob",
      avatar_url: null,
      seen_at: "2026-12-09T10:00:00Z",
    };
    const carol = {
      user_id: "u3",
      username: "carol",
      display_name: "Carol",
      avatar_url: null,
      seen_at: "2026-12-09T10:01:00Z",
    };
    const me = {
      user_id: "u1",
      username: "alice",
      display_name: "Alice",
      avatar_url: null,
      seen_at: "2026-12-09T10:02:00Z",
    };

    const m1 = makeMessage({
      id: "m1",
      sender_id: "u1",
      created_at: "2026-12-09T09:58:00Z",
      seen_by: [bob, carol],
    });
    const m2 = makeMessage({
      id: "m2",
      sender_id: "u1",
      created_at: "2026-12-09T09:59:00Z",
      seen_by: [bob, carol],
    });
    const m3 = makeMessage({
      id: "m3",
      sender_id: "u2",
      created_at: "2026-12-09T10:00:30Z",
      seen_by: [me, carol],
    });

    const items = buildTimelineItems([m1, m2, m3], null, new Date("2026-12-09T12:00:00Z"), "u1");
    const msgItems = items.filter((i) => i.kind === "message");
    expect(msgItems).toHaveLength(3);
    expect(msgItems[0].visibleSeenBy).toEqual([]);
    expect(msgItems[1].visibleSeenBy.map((s) => s.user_id)).toEqual(["u2"]);
    expect(msgItems[2].visibleSeenBy.map((s) => s.user_id)).toEqual(["u3"]);

    // When Bob reads m3 too, Bob moves off m2 onto m3.
    const m3Updated = { ...m3, seen_by: [me, carol, bob] };
    const updatedItems = buildTimelineItems(
      [m1, m2, m3Updated],
      null,
      new Date("2026-12-09T12:00:00Z"),
      "u1"
    );
    const updatedMsgItems = updatedItems.filter((i) => i.kind === "message");
    expect(updatedMsgItems[1].visibleSeenBy).toEqual([]);
    expect(updatedMsgItems[2].visibleSeenBy.map((s) => s.user_id)).toEqual(["u3", "u2"]);

    // Earlier own message with visibleSeenBy=[] still suppresses "Sent" because message.seen_by is non-empty.
    const earlierBubbleHtml = renderToStaticMarkup(
      <MessageBubble
        message={m1}
        isOwn
        visibleSeenBy={msgItems[0].visibleSeenBy}
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(earlierBubbleHtml).not.toContain(">Sent<");
    expect(earlierBubbleHtml).not.toContain("Seen by Bob");
  });

  it("applies flex-shrink and overflow-hidden guards on reply bubbles and timeline", () => {
    const longReply = "📅 ".repeat(40) + "https://event-planner-pi-olive.vercel.app/e/3308?join=abc";
    const replyBubbleHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({
          id: "m-reply",
          text: "Ok",
          reply_to: {
            message_id: "m0",
            sender_id: "u2",
            sender_display_name: "Bob",
            text: longReply,
            quoted_text: null,
            has_attachment: false,
            attachment_is_spoiler: false,
            attachment_mime: null,
            is_edited: false,
            status: "verified",
          },
        })}
        isOwn={false}
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(replyBubbleHtml).toContain("min-w-0 max-w-full");
    expect(replyBubbleHtml).toContain("block w-full max-w-full overflow-hidden");

    const timelineHtml = renderToStaticMarkup(
      <MessageTimeline
        messages={[makeMessage()]}
        currentUserId="u1"
        highlightedMessageId={null}
        onEditMessage={async () => {}}
        onRemoveMessage={async () => {}}
        onReplyMessage={() => {}}
        onTogglePinMessage={async () => {}}
        onJumpToMessage={() => {}}
      />
    );
    expect(timelineHtml).toContain("overflow-y-auto overflow-x-hidden");
  });

  it("renders chat_background_changed, group_name_changed, and group_avatar_changed notices with local nicknames and blocks unverified notices", () => {
    const cases: Array<{ notice: MessageDto["system_notice"]; expected: string }> = [
      {
        notice: { kind: "chat_background_changed", is_reset: false },
        expected: "Ally changed the chat background",
      },
      {
        notice: { kind: "chat_background_changed", is_reset: true },
        expected: "Ally reset the chat background to default",
      },
      {
        notice: { kind: "group_name_changed", new_name: "Release Vault" },
        expected: "Ally changed the group name to &quot;Release Vault&quot;",
      },
      {
        notice: { kind: "group_avatar_changed", is_removed: false },
        expected: "Ally changed the group avatar",
      },
      {
        notice: { kind: "group_avatar_changed", is_removed: true },
        expected: "Ally removed the group avatar",
      },
    ];

    for (const c of cases) {
      const html = renderToStaticMarkup(
        <MessageBubble
          message={makeMessage({ text: null, system_notice: c.notice })}
          isOwn={false}
          contactNicknames={{ u1: "Ally" }}
          onEdit={async () => {}}
          onRemove={async () => {}}
          onReply={() => {}}
          onTogglePin={async () => {}}
        />
      );
      expect(html).toContain(c.expected);
    }

    const tamperedHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({
          status: "verification_failed",
          text: null,
          system_notice: { kind: "group_name_changed", new_name: "Spoofed" },
        })}
        isOwn={false}
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(tamperedHtml).toContain("Verification failed — content blocked");
    expect(tamperedHtml).not.toContain("Spoofed");

    // Never group system notices with adjacent messages
    const noticeMsg = makeMessage({
      id: "m-notice",
      text: null,
      system_notice: { kind: "chat_background_changed", is_reset: false },
      created_at: "2026-12-09T10:00:00Z",
    });
    const textMsg = makeMessage({
      id: "m-text",
      text: "Hello",
      created_at: "2026-12-09T10:00:05Z",
    });
    const items = buildTimelineItems([noticeMsg, textMsg]);
    const msgItems = items.filter((i) => i.kind === "message");
    expect(msgItems[0].isGroupedWithNext).toBe(false);
    expect(msgItems[1].isGroupedWithPrev).toBe(false);
  });

  it("renders custom background layer with contrast scrim, hides on focus loss, and fails closed when backgroundVerificationFailed is true", () => {
    const bgUrl = "privatetalk-media://localhost/bg/c1/b1";
    const focusedHtml = renderToStaticMarkup(
      <MessageTimeline
        messages={[makeMessage()]}
        currentUserId="u1"
        highlightedMessageId={null}
        isWindowFocused={true}
        backgroundUrl={bgUrl}
        onEditMessage={async () => {}}
        onRemoveMessage={async () => {}}
        onReplyMessage={() => {}}
        onTogglePinMessage={async () => {}}
        onJumpToMessage={() => {}}
      />
    );
    expect(focusedHtml).toContain('data-testid="chat-background-layer"');
    expect(focusedHtml).toContain(bgUrl);
    expect(focusedHtml).toContain("bg-[var(--bg-canvas)]/70");

    const blurredHtml = renderToStaticMarkup(
      <MessageTimeline
        messages={[makeMessage()]}
        currentUserId="u1"
        highlightedMessageId={null}
        isWindowFocused={false}
        backgroundUrl={bgUrl}
        onEditMessage={async () => {}}
        onRemoveMessage={async () => {}}
        onReplyMessage={() => {}}
        onTogglePinMessage={async () => {}}
        onJumpToMessage={() => {}}
      />
    );
    expect(blurredHtml).not.toContain('data-testid="chat-background-layer"');

    const failedHtml = renderToStaticMarkup(
      <MessageTimeline
        messages={[makeMessage()]}
        currentUserId="u1"
        highlightedMessageId={null}
        isWindowFocused={true}
        backgroundUrl={bgUrl}
        backgroundVerificationFailed={true}
        onEditMessage={async () => {}}
        onRemoveMessage={async () => {}}
        onReplyMessage={() => {}}
        onTogglePinMessage={async () => {}}
        onJumpToMessage={() => {}}
      />
    );
    expect(failedHtml).not.toContain('data-testid="chat-background-layer"');
    expect(failedHtml).toContain(
      "Custom chat background failed integrity verification and was blocked."
    );
  });

  it("renders a calm 5-bubble skeleton on cold loads, #unread-id anchor, and gates top-scroll auto-pagination", () => {
    const skeletonHtml = renderToStaticMarkup(
      <MessageTimeline
        conversationId="c-cold"
        messages={[]}
        currentUserId="u1"
        highlightedMessageId={null}
        loadingMessages={true}
        onEditMessage={async () => {}}
        onRemoveMessage={async () => {}}
        onReplyMessage={() => {}}
        onTogglePinMessage={async () => {}}
        onJumpToMessage={() => {}}
      />
    );
    expect(skeletonHtml).toContain('role="status"');
    expect(skeletonHtml).toContain('aria-label="Loading messages"');

    const unreadHtml = renderToStaticMarkup(
      <MessageTimeline
        conversationId="c-unread"
        messages={[makeMessage({ id: "m1" }), makeMessage({ id: "m2", sender_id: "u2" })]}
        currentUserId="u1"
        highlightedMessageId={null}
        unreadDividerMessageId="m2"
        onEditMessage={async () => {}}
        onRemoveMessage={async () => {}}
        onReplyMessage={() => {}}
        onTogglePinMessage={async () => {}}
        onJumpToMessage={() => {}}
      />
    );
    expect(unreadHtml).toContain('id="unread-m2"');
    expect(unreadHtml).toContain("New messages");

    expect(shouldAutoLoadEarlierMessages(80, 150, true, false)).toBe(true);
    expect(shouldAutoLoadEarlierMessages(80, 50, true, false)).toBe(false);
    expect(shouldAutoLoadEarlierMessages(80, 150, false, false)).toBe(false);
    expect(shouldAutoLoadEarlierMessages(80, 150, true, true)).toBe(false);
    expect(shouldAutoLoadEarlierMessages(140, 200, true, false)).toBe(false);
  });

  it("applies asymmetric cluster radii, breaks across unread/epoch/system/verification boundaries, and renders top-corner floating pill", () => {
    expect(resolveBubbleClusterPosition(false, false)).toBe("single");
    expect(resolveBubbleClusterPosition(false, true)).toBe("top");
    expect(resolveBubbleClusterPosition(true, true)).toBe("middle");
    expect(resolveBubbleClusterPosition(true, false)).toBe("bottom");

    expect(getBubbleRadiusClass(true, false, true)).toContain("rounded-br-md");
    expect(getBubbleRadiusClass(true, true, true)).toContain("rounded-tr-md rounded-br-md");
    expect(getBubbleRadiusClass(false, true, false)).toContain("rounded-tl-md");

    const m1 = makeMessage({ id: "m1", sender_id: "u1", epoch: 1, created_at: "2026-11-26T15:05:00.000Z" });
    const m2 = makeMessage({ id: "m2", sender_id: "u1", epoch: 1, created_at: "2026-11-26T15:05:10.000Z" });
    const mEpochBreak = makeMessage({ id: "m3", sender_id: "u1", epoch: 2, created_at: "2026-11-26T15:05:20.000Z" });
    const mSystem = makeMessage({
      id: "m4",
      sender_id: "u1",
      epoch: 2,
      created_at: "2026-11-26T15:05:30.000Z",
      system_notice: { kind: "disappearing_timer_changed", ttl_seconds: 60 },
    });
    const mAfterSystem = makeMessage({ id: "m5", sender_id: "u1", epoch: 2, created_at: "2026-11-26T15:05:40.000Z" });

    expect(canGroupMessages(m1, m2, "m2")).toBe(false);
    expect(canGroupMessages(m1, m2, null)).toBe(true);
    expect(canGroupMessages(m2, mEpochBreak, null)).toBe(false);
    expect(canGroupMessages(mEpochBreak, mSystem, null)).toBe(false);
    expect(canGroupMessages(mSystem, mAfterSystem, null)).toBe(false);

    const groupedHtml = renderToStaticMarkup(
      <MessageBubble
        message={m1}
        isOwn={true}
        isGroupedWithPrev={false}
        isGroupedWithNext={true}
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
        onToggleReaction={async () => {}}
      />
    );
    expect(groupedHtml).toContain("rounded-br-md");
    expect(groupedHtml).toContain('aria-label="Add reaction"');
    expect(groupedHtml).toContain('aria-label="Reply to message"');
    expect(groupedHtml).toContain('aria-label="Edit message"');
    expect(groupedHtml).toContain('aria-label="More message actions"');
    expect(groupedHtml).not.toContain('aria-label="Remove message"');
    expect(groupedHtml).not.toContain('aria-label="Pin message"');

    const peerHtml = renderToStaticMarkup(
      <MessageBubble
        message={m2}
        isOwn={false}
        isGroupedWithPrev={true}
        isGroupedWithNext={true}
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(peerHtml).toContain("rounded-tl-md rounded-bl-md");
    expect(peerHtml).toContain('aria-label="Copy message text"');
    expect(peerHtml).toContain('aria-label="More message actions"');
  });
});

describe("peer vs own theme tokens in MessageFileAttachment and MessageBubblePoll", () => {
  it("avoids dark-only white/15 and black/20 classes on peer file attachments and closed polls", () => {
    const fileMsg = makeMessage({
      sender_id: "u2",
      attachment: {
        file_name: "setup.exe",
        mime_type: "application/octet-stream",
        size_bytes: 4096,
        kind: "file",
        is_executable: true,
        media_url: null,
      },
    });
    const peerFileHtml = renderToStaticMarkup(
      <MessageFileAttachment
        message={fileMsg}
        isOwn={false}
        savingFile={false}
        setSavingFile={() => {}}
        confirmExecSave={true}
        setConfirmExecSave={() => {}}
        fileSaveError={null}
        setFileSaveError={() => {}}
      />
    );
    expect(peerFileHtml).toContain("bg-[var(--accent-primary)]/15");
    expect(peerFileHtml).toContain("border-[var(--border-subtle)]");
    expect(peerFileHtml).not.toContain("border-white/15");

    const pollMsg = makeMessage({
      sender_id: "u2",
      poll: {
        question: "Ship today?",
        allow_multiple: false,
        is_closed: true,
        closed_at: "2026-11-26T16:30:00.000Z",
        closed_by_id: "u2",
        closed_by_display_name: "Bob",
        total_voters: 1,
        options: [{ index: 0, label: "Yes", vote_count: 1, voted_by_me: false, voters: [] }],
      },
    });
    const peerPollHtml = renderToStaticMarkup(
      <MessageBubblePoll
        message={pollMsg}
        isOwn={false}
        currentUserId="u1"
        groupHostId="u2"
        busy={false}
        setBusy={() => {}}
      />
    );
    expect(peerPollHtml).toContain("bg-[var(--bg-hover-strong)]");
    expect(peerPollHtml).not.toContain("bg-black/25");
  });

  it("uses pt-5 scroll top padding, z-20 floating jump pill, and -top-3 bubble action bar", async () => {
    const { NewMessageJumpButton } = await import("./MessageTimeline");
    const { MessageBubble } = await import("./MessageBubble");

    const emptyHtml = renderToStaticMarkup(
      <MessageTimeline
        conversationId="c1"
        messages={[]}
        currentUserId="u1"
        highlightedMessageId={null}
        onEditMessage={async () => {}}
        onRemoveMessage={async () => {}}
        onReplyMessage={() => {}}
        onTogglePinMessage={async () => {}}
        onJumpToMessage={() => {}}
      />
    );
    expect(emptyHtml).toContain("pt-5 pb-4");
    expect(emptyHtml).toContain("Messages are end-to-end encrypted");

    const jumpHtml = renderToStaticMarkup(
      <NewMessageJumpButton count={2} onClick={() => {}} />
    );
    expect(jumpHtml).toContain("z-20");

    const bubbleHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage()}
        isOwn
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(bubbleHtml).toContain("absolute -top-3");
    expect(bubbleHtml).not.toContain("absolute -top-4");
  });

  it("uses unified px-3 sm:px-5 gutters, max-w-4xl stream measure, max-w-[min(75%,42rem)] bubbles, and text-xs avatar fallback", () => {
    const timelineHtml = renderToStaticMarkup(
      <MessageTimeline
        conversationId="c1"
        messages={[makeMessage()]}
        currentUserId="u1"
        highlightedMessageId={null}
        onEditMessage={async () => {}}
        onRemoveMessage={async () => {}}
        onReplyMessage={() => {}}
        onTogglePinMessage={async () => {}}
        onJumpToMessage={() => {}}
      />
    );
    expect(timelineHtml).toContain("px-3 sm:px-5");
    expect(timelineHtml).toContain("w-full max-w-4xl mx-auto");

    const peerBubbleHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({ sender_id: "u2", sender_display_name: "Bob" })}
        isOwn={false}
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(peerBubbleHtml).toContain("max-w-[min(75%,42rem)]");
    expect(peerBubbleHtml).not.toContain("text-[0.6875rem]");
  });
});
