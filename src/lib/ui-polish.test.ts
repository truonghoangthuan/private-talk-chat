import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  loadComposerFormattingOpen,
  loadConversationAlertModes,
  loadSidebarCollapsed,
  reconcileConversationAlertModes,
  saveComposerFormattingOpen,
  saveConversationAlertModes,
  saveSidebarCollapsed,
} from "./preferences";
import {
  assessPasswordStrength,
  clampLightboxPan,
  getBubbleRadiusClass,
  getPasswordVisibilityToggleLabel,
  resolvePasswordInputType,
  buildConversationPreviewLabel,
  buildEmojiPickerOrder,
  buildQuickSwitcherResults,
  buildTimelineItems,
  computeComposerCharacterState,
  computeDocumentTitle,
  computeScrollFollowState,
  filterContacts,
  filterConversations,
  filterPinnedMessages,
  filterUnreadOnlyConversations,
  findMessageSearchMatches,
  findUnreadDividerMessageId,
  formatFullMessageTimestamp,
  formatMessageTimestamp,
  formatOfflineDuration,
  getAdjacentConversationId,
  getConversationSwitchDirection,
  getNextUnreadConversationId,
  getUnreadConversationJumpDirection,
  getUnreadForDisplayConversationIds,
  getConversationTitle,
  getDraft,
  getMessageCopyText,
  getUnreadConversationIds,
  insertTextAtCursor,
  isConversationUnreadForDisplay,
  isScrolledNearBottom,
  KEYBOARD_SHORTCUTS,
  hasMoreOlderMessages,
  mergeOlderMessages,
  loadComposerSendShortcutPreference,
  loadRecentEmojis,
  loadManuallyUnreadConversationIds,
  loadMutedConversationIds,
  reconcileMutedConversationIds,
  loadThemePreference,
  loadClockFormatPreference,
  QUICK_EMOJIS,
  recordRecentEmoji,
  resolveMessageDeliveryState,
  shouldTriggerDoubleClickReply,
  resolveComposerEscapeAction,
  resolveMessageBubbleEscapeAction,
  saveManuallyUnreadConversationIds,
  saveComposerSendShortcutPreference,
  saveMutedConversationIds,
  saveRecentEmojis,
  saveThemePreference,
  saveClockFormatPreference,
  shouldOpenConversationSearch,
  shouldOpenMediaLightbox,
  shouldOpenQuickSwitcher,
  shouldOpenShortcutsHelp,
  shouldFocusConversationFilter,
  shouldShowScrollToBottomButton,
  shouldSubmitComposerOnEnterKeyPress,
  shouldSubmitMessageEditOnKeyDown,
  sortConversationsForSidebar,
  splitMessageTextIntoFormatSegments,
  splitMessageTextIntoLinkSegments,
  splitTextForSearchHighlight,
  sumUnreadExcludingMuted,
  syncPinnedMessage,
  toggleManuallyUnreadConversationId,
  toggleMutedConversationId,
  togglePinnedConversationId,
  updateDraft,
  upsertMessageWithReplySync,
  shouldShowMessageNotificationToast,
  buildMessageNotificationPreview,
  appendMessageToast,
  dismissMessageToast,
  MAX_MESSAGE_TOASTS,
  detectMentionQuery,
  filterMentionCandidates,
  applyMentionSelection,
  clampSidebarWidth,
  loadSidebarWidth,
  saveSidebarWidth,
  MIN_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  DEFAULT_SIDEBAR_WIDTH,
  findLastEditableOwnMessageId,
  shouldTriggerEditLastMessage,
  messageMentionsUser,
  clampLightboxZoom,
  stepLightboxZoom,
  zoomFromWheelDelta,
  toggleDoubleClickZoom,
  MIN_LIGHTBOX_ZOOM,
  MAX_LIGHTBOX_ZOOM,
  getTimelineScrollBehavior,
  formatAttachmentSize,
  getAttachmentExtensionBadge,
  validateAttachmentPath,
  validateAvatarPath,
  clampAppZoomLevel,
  stepAppZoomLevel,
  loadAppZoomPreference,
  saveAppZoomPreference,
  resolveAppZoomShortcutAction,
  MIN_APP_ZOOM,
  MAX_APP_ZOOM,
  DEFAULT_APP_ZOOM,
  INLINE_FORMAT_MARKERS,
  resolveComposerFormatShortcut,
  toggleInlineFormatMarker,
  sortContactsForSidebar,
  createUserIdListStorage,
  applyMessageUpsertToConversations,
  createOptimisticMessage,
  reconcileOptimisticMessage,
  removeOptimisticMessage,
} from "./ui-polish";
import type { ContactDto, ConversationDto, MessageDto, PinnedMessageDto } from "./types";
import type { MessageNotificationToast } from "./ui-polish";

function makeMsg(overrides: Partial<MessageDto> = {}): MessageDto {
  return {
    id: "m1",
    conversation_id: "c1",
    sender_id: "u1",
    sender_username: "alice",
    sender_display_name: "Alice",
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
    created_at: "2026-11-20T00:00:00Z",
    seen_by: [],
    reactions: [],
    poll: null,
    ...overrides,
  };
}

describe("upsertMessageWithReplySync & syncPinnedMessage", () => {
  it("propagates parent edit and removal to reply_to previews", () => {
    const parent = makeMsg({ id: "m1", text: "original" });
    const reply = makeMsg({
      id: "m2",
      text: "reply",
      reply_to: {
        message_id: "m1",
        sender_id: "u1",
        sender_display_name: "Alice",
        status: "verified",
        text: "original",
        has_attachment: false,
        attachment_mime: null,
        is_edited: false,
      },
    });

    const afterEdit = upsertMessageWithReplySync(
      [parent, reply],
      makeMsg({ id: "m1", text: "edited text", is_edited: true })
    );
    expect(afterEdit[1].reply_to?.text).toBe("edited text");
    expect(afterEdit[1].reply_to?.is_edited).toBe(true);

    const afterRemove = upsertMessageWithReplySync(
      afterEdit,
      makeMsg({ id: "m1", status: "removed", is_removed: true, text: null })
    );
    expect(afterRemove[1].reply_to?.status).toBe("removed");
    expect(afterRemove[1].reply_to?.text).toBeNull();
    expect(afterRemove[1].reply_to?.has_attachment).toBe(false);
  });

  it("updates edited pinned messages and prunes removed ones", () => {
    const pin: PinnedMessageDto = {
      conversation_id: "c1",
      message_id: "m1",
      pinned_by_id: "u1",
      pinned_by_display_name: "Alice",
      pinned_at: "2026-11-20T00:01:00Z",
      message: makeMsg({ id: "m1", text: "original", is_pinned: true }),
    };

    const edited = syncPinnedMessage(
      [pin],
      makeMsg({ id: "m1", text: "updated", is_edited: true, is_pinned: true })
    );
    expect(edited).toHaveLength(1);
    expect(edited[0].message.text).toBe("updated");
    expect(edited[0].message.is_edited).toBe(true);

    const removed = syncPinnedMessage(
      edited,
      makeMsg({ id: "m1", status: "removed", is_removed: true, text: null })
    );
    expect(removed).toHaveLength(0);
  });
});

describe("getMessageCopyText", () => {
  it("returns trimmed text for a verified text message", () => {
    expect(getMessageCopyText(makeMsg({ text: "  hello world  " }))).toBe("hello world");
  });

  it("returns null for removed messages", () => {
    expect(
      getMessageCopyText(makeMsg({ is_removed: true, status: "removed", text: null }))
    ).toBeNull();
  });

  it("returns null for messages that failed verification", () => {
    expect(
      getMessageCopyText(makeMsg({ status: "verification_failed", text: null }))
    ).toBeNull();
  });

  it("returns null for attachment-only messages with no caption text", () => {
    expect(
      getMessageCopyText(
        makeMsg({
          text: null,
          attachment: {
            mime_type: "image/png",
            file_name: "photo.png",
            size_bytes: 1024,
            kind: "image",
            is_executable: false,
            media_url: "privatetalk-media://localhost/c1/m1",
          },
        })
      )
    ).toBeNull();
  });

  it("returns null for blank/whitespace-only text", () => {
    expect(getMessageCopyText(makeMsg({ text: "   " }))).toBeNull();
  });
});

function makeConv(overrides: Partial<ConversationDto> = {}): ConversationDto {
  return {
    id: "c1",
    is_group: false,
    name: null,
    host_id: null,
    current_epoch: 1,
    needs_rekey: false,
    channel_fingerprint: null,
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
        joined_at: "2026-11-20T00:00:00Z",
      },
      {
        user_id: "u2",
        username: "bob_builder",
        display_name: "Bob Builder",
        avatar_url: null,
        is_online: false,
        availability: "offline",
        status_note: null,
        is_host: false,
        joined_at: "2026-11-20T00:00:00Z",
      },
    ],
    latest_preview: "See you tomorrow",
    latest_timestamp: "2026-11-20T00:00:00Z",
    unread_count: 0,
    is_self: false,
    unread_attention_message_ids: [],
    updated_at: "2026-11-20T00:00:00Z",
    ...overrides,
  };
}

describe("getConversationTitle", () => {
  it("uses the group name for groups, falling back to Untitled Group", () => {
    expect(
      getConversationTitle(makeConv({ is_group: true, name: "Weekend Trip" }), "u1")
    ).toBe("Weekend Trip");
    expect(getConversationTitle(makeConv({ is_group: true, name: null }), "u1")).toBe(
      "Untitled Group"
    );
  });

  it("uses the peer's display name for direct chats, falling back to username then Direct Chat", () => {
    expect(getConversationTitle(makeConv(), "u1")).toBe("Bob Builder");

    const noDisplayName = makeConv();
    noDisplayName.members[1] = { ...noDisplayName.members[1], display_name: "" };
    expect(getConversationTitle(noDisplayName, "u1")).toBe("bob_builder");

    expect(getConversationTitle(makeConv({ members: [] }), "u1")).toBe("Direct Chat");
  });
});

describe("filterConversations", () => {
  const direct = makeConv({ id: "c1" });
  const group = makeConv({
    id: "c2",
    is_group: true,
    name: "Engineering Team",
    latest_preview: "Deploy is green",
    members: [],
  });

  it("returns every conversation unchanged for a blank query", () => {
    expect(filterConversations([direct, group], "", "u1")).toEqual([direct, group]);
    expect(filterConversations([direct, group], "   ", "u1")).toEqual([direct, group]);
  });

  it("matches case-insensitively against the resolved title", () => {
    expect(filterConversations([direct, group], "bob", "u1")).toEqual([direct]);
    expect(filterConversations([direct, group], "ENGINEERING", "u1")).toEqual([group]);
  });

  it("matches against the latest message preview", () => {
    expect(filterConversations([direct, group], "deploy", "u1")).toEqual([group]);
    expect(filterConversations([direct, group], "see you", "u1")).toEqual([direct]);
  });

  it("returns an empty list when nothing matches", () => {
    expect(filterConversations([direct, group], "nonexistent", "u1")).toEqual([]);
  });
});

describe("buildQuickSwitcherResults", () => {
  const pinned = makeConv({ id: "c1" });
  const direct = makeConv({ id: "c2" });
  const group = makeConv({
    id: "c3",
    is_group: true,
    name: "Engineering Team",
    latest_preview: "Deploy is green",
    members: [],
  });
  const all = [direct, group, pinned];

  it("orders pinned-first, same as sortConversationsForSidebar, for a blank query", () => {
    expect(buildQuickSwitcherResults(all, "", "u1", ["c1"])).toEqual([
      pinned,
      direct,
      group,
    ]);
  });

  it("returns every conversation (pinned-first) rather than none for a blank query", () => {
    expect(buildQuickSwitcherResults(all, "   ", "u1", [])).toEqual(all);
  });

  it("narrows by the same title/preview substring match filterConversations uses", () => {
    expect(buildQuickSwitcherResults(all, "engineering", "u1", [])).toEqual([group]);
    expect(buildQuickSwitcherResults(all, "deploy", "u1", [])).toEqual([group]);
  });

  it("applies the pinned-first order before narrowing by the query", () => {
    // Both "direct" and "pinned" share the same resolved title ("Bob Builder");
    // pinning c1 should still surface it ahead of c2 among the matches.
    expect(buildQuickSwitcherResults(all, "bob", "u1", ["c1"])).toEqual([pinned, direct]);
  });

  it("returns an empty list when nothing matches", () => {
    expect(buildQuickSwitcherResults(all, "nonexistent", "u1", [])).toEqual([]);
  });
});

describe("filterUnreadOnlyConversations", () => {
  const read = makeConv({ id: "c1", unread_count: 0 });
  const unread = makeConv({ id: "c2", unread_count: 3 });

  it("returns every conversation unchanged (same reference) when unreadOnly is false", () => {
    const input = [read, unread];
    expect(filterUnreadOnlyConversations(input, false)).toBe(input);
  });

  it("keeps only conversations with unread_count > 0 when unreadOnly is true", () => {
    expect(filterUnreadOnlyConversations([read, unread], true)).toEqual([unread]);
  });

  it("returns an empty list when nothing is unread", () => {
    expect(filterUnreadOnlyConversations([read], true)).toEqual([]);
  });

  it("also keeps conversations manually marked unread (issue #86)", () => {
    const manuallyUnread = makeConv({ id: "c3", unread_count: 0 });
    expect(
      filterUnreadOnlyConversations([read, manuallyUnread], true, ["c3"])
    ).toEqual([manuallyUnread]);
  });

  it("defaults manuallyUnreadIds to empty when omitted", () => {
    expect(filterUnreadOnlyConversations([read], true)).toEqual([]);
  });
});

describe("togglePinnedConversationId", () => {
  it("pins an unpinned conversation by appending its ID", () => {
    expect(togglePinnedConversationId([], "c1")).toEqual(["c1"]);
    expect(togglePinnedConversationId(["c1"], "c2")).toEqual(["c1", "c2"]);
  });

  it("unpins an already-pinned conversation by removing its ID", () => {
    expect(togglePinnedConversationId(["c1", "c2"], "c1")).toEqual(["c2"]);
    expect(togglePinnedConversationId(["c1"], "c1")).toEqual([]);
  });

  it("always returns a new array (never mutates the input)", () => {
    const original = ["c1"];
    const result = togglePinnedConversationId(original, "c2");
    expect(result).not.toBe(original);
    expect(original).toEqual(["c1"]);
  });
});

describe("sortConversationsForSidebar", () => {
  const c1 = makeConv({ id: "c1" });
  const c2 = makeConv({ id: "c2" });
  const c3 = makeConv({ id: "c3" });

  it("returns the list unchanged when nothing is pinned", () => {
    const list = [c1, c2, c3];
    expect(sortConversationsForSidebar(list, [])).toBe(list);
  });

  it("moves pinned conversations to the top, preserving relative order within each group", () => {
    expect(sortConversationsForSidebar([c1, c2, c3], ["c3"])).toEqual([c3, c1, c2]);
    expect(sortConversationsForSidebar([c1, c2, c3], ["c3", "c1"])).toEqual([c1, c3, c2]);
  });

  it("ignores pinned IDs that no longer match any conversation in the list", () => {
    expect(sortConversationsForSidebar([c1, c2], ["gone"])).toEqual([c1, c2]);
  });
});

describe("toggleMutedConversationId", () => {
  it("mutes an unmuted conversation by appending its ID", () => {
    expect(toggleMutedConversationId([], "c1")).toEqual(["c1"]);
    expect(toggleMutedConversationId(["c1"], "c2")).toEqual(["c1", "c2"]);
  });

  it("unmutes an already-muted conversation by removing its ID", () => {
    expect(toggleMutedConversationId(["c1", "c2"], "c1")).toEqual(["c2"]);
    expect(toggleMutedConversationId(["c1"], "c1")).toEqual([]);
  });

  it("always returns a new array (never mutates the input)", () => {
    const original = ["c1"];
    const result = toggleMutedConversationId(original, "c2");
    expect(result).not.toBe(original);
    expect(original).toEqual(["c1"]);
  });
});

describe("loadMutedConversationIds / saveMutedConversationIds", () => {
  let store: Record<string, string>;

  beforeEach(() => {
    store = {};
    (globalThis as { localStorage?: Storage }).localStorage = {
      getItem: (key: string) => (key in store ? store[key] : null),
      setItem: (key: string, value: string) => {
        store[key] = value;
      },
      removeItem: (key: string) => {
        delete store[key];
      },
      clear: () => {
        store = {};
      },
      get length() {
        return Object.keys(store).length;
      },
      key: (index: number) => Object.keys(store)[index] ?? null,
    } as Storage;
  });

  afterEach(() => {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  });

  it("returns an empty array when nothing is stored", () => {
    expect(loadMutedConversationIds("u1")).toEqual([]);
  });

  it("round-trips a saved muted set", () => {
    saveMutedConversationIds("u1", ["c1", "c2"]);
    expect(loadMutedConversationIds("u1")).toEqual(["c1", "c2"]);
  });

  it("scopes the muted set per user", () => {
    saveMutedConversationIds("u1", ["c1"]);
    saveMutedConversationIds("u2", ["c2"]);
    expect(loadMutedConversationIds("u1")).toEqual(["c1"]);
    expect(loadMutedConversationIds("u2")).toEqual(["c2"]);
  });

  it("returns an empty array for a corrupt/unexpected stored value", () => {
    store["bloop:muted-conversations:u1"] = "not-an-array";
    expect(loadMutedConversationIds("u1")).toEqual([]);
  });

  it("returns an empty array when localStorage is unavailable", () => {
    delete (globalThis as { localStorage?: Storage }).localStorage;
    expect(loadMutedConversationIds("u1")).toEqual([]);
    expect(() => saveMutedConversationIds("u1", ["c1"])).not.toThrow();
  });
});

describe("toggleManuallyUnreadConversationId", () => {
  it("flags an unflagged conversation by appending its ID", () => {
    expect(toggleManuallyUnreadConversationId([], "c1")).toEqual(["c1"]);
    expect(toggleManuallyUnreadConversationId(["c1"], "c2")).toEqual(["c1", "c2"]);
  });

  it("unflags an already-flagged conversation by removing its ID", () => {
    expect(toggleManuallyUnreadConversationId(["c1", "c2"], "c1")).toEqual(["c2"]);
    expect(toggleManuallyUnreadConversationId(["c1"], "c1")).toEqual([]);
  });

  it("always returns a new array (never mutates the input)", () => {
    const original = ["c1"];
    const result = toggleManuallyUnreadConversationId(original, "c2");
    expect(result).not.toBe(original);
    expect(original).toEqual(["c1"]);
  });
});

describe("loadManuallyUnreadConversationIds / saveManuallyUnreadConversationIds", () => {
  let store: Record<string, string>;

  beforeEach(() => {
    store = {};
    (globalThis as { localStorage?: Storage }).localStorage = {
      getItem: (key: string) => (key in store ? store[key] : null),
      setItem: (key: string, value: string) => {
        store[key] = value;
      },
      removeItem: (key: string) => {
        delete store[key];
      },
      clear: () => {
        store = {};
      },
      get length() {
        return Object.keys(store).length;
      },
      key: (index: number) => Object.keys(store)[index] ?? null,
    } as Storage;
  });

  afterEach(() => {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  });

  it("returns an empty array when nothing is stored", () => {
    expect(loadManuallyUnreadConversationIds("u1")).toEqual([]);
  });

  it("round-trips a saved manually-unread set", () => {
    saveManuallyUnreadConversationIds("u1", ["c1", "c2"]);
    expect(loadManuallyUnreadConversationIds("u1")).toEqual(["c1", "c2"]);
  });

  it("scopes the manually-unread set per user", () => {
    saveManuallyUnreadConversationIds("u1", ["c1"]);
    saveManuallyUnreadConversationIds("u2", ["c2"]);
    expect(loadManuallyUnreadConversationIds("u1")).toEqual(["c1"]);
    expect(loadManuallyUnreadConversationIds("u2")).toEqual(["c2"]);
  });

  it("returns an empty array for a corrupt/unexpected stored value", () => {
    store["bloop:manually-unread-conversations:u1"] = "not-an-array";
    expect(loadManuallyUnreadConversationIds("u1")).toEqual([]);
  });

  it("returns an empty array when localStorage is unavailable", () => {
    delete (globalThis as { localStorage?: Storage }).localStorage;
    expect(loadManuallyUnreadConversationIds("u1")).toEqual([]);
    expect(() => saveManuallyUnreadConversationIds("u1", ["c1"])).not.toThrow();
  });
});

describe("isConversationUnreadForDisplay", () => {
  it("is true when the conversation has a real unread count", () => {
    expect(isConversationUnreadForDisplay(makeConv({ unread_count: 2 }), [])).toBe(true);
  });

  it("is true when manually flagged despite zero real unread count", () => {
    expect(
      isConversationUnreadForDisplay(makeConv({ id: "c1", unread_count: 0 }), ["c1"])
    ).toBe(true);
  });

  it("is false when neither condition holds", () => {
    expect(
      isConversationUnreadForDisplay(makeConv({ id: "c1", unread_count: 0 }), ["c2"])
    ).toBe(false);
  });
});

describe("getUnreadConversationIds", () => {
  it("returns an empty array when nothing is unread", () => {
    expect(
      getUnreadConversationIds([
        makeConv({ id: "c1", unread_count: 0 }),
        makeConv({ id: "c2", unread_count: 0 }),
      ])
    ).toEqual([]);
  });

  it("returns only the IDs of conversations with a real unread count", () => {
    expect(
      getUnreadConversationIds([
        makeConv({ id: "c1", unread_count: 0 }),
        makeConv({ id: "c2", unread_count: 3 }),
        makeConv({ id: "c3", unread_count: 1 }),
      ])
    ).toEqual(["c2", "c3"]);
  });

  it("ignores manually-marked-unread conversations with zero real unread count", () => {
    // getUnreadConversationIds only cares about server-tracked unread_count;
    // the manual flag (issue #86) is cleared separately by the caller since
    // it needs no message_mark_seen IPC round trip.
    expect(getUnreadConversationIds([makeConv({ id: "c1", unread_count: 0 })])).toEqual([]);
  });

  it("preserves input order", () => {
    expect(
      getUnreadConversationIds([
        makeConv({ id: "c3", unread_count: 2 }),
        makeConv({ id: "c1", unread_count: 1 }),
      ])
    ).toEqual(["c3", "c1"]);
  });

  it("returns an empty array for an empty conversation list", () => {
    expect(getUnreadConversationIds([])).toEqual([]);
  });
});

describe("sumUnreadExcludingMuted", () => {
  const c1 = makeConv({ id: "c1", unread_count: 3 });
  const c2 = makeConv({ id: "c2", unread_count: 5 });
  const c3 = makeConv({ id: "c3", unread_count: 0 });

  it("sums every conversation's unread_count when nothing is muted", () => {
    expect(sumUnreadExcludingMuted([c1, c2, c3], [])).toBe(8);
  });

  it("excludes muted conversations from the total", () => {
    expect(sumUnreadExcludingMuted([c1, c2, c3], ["c2"])).toBe(3);
    expect(sumUnreadExcludingMuted([c1, c2, c3], ["c1", "c2"])).toBe(0);
  });

  it("ignores muted IDs that don't match any conversation in the list", () => {
    expect(sumUnreadExcludingMuted([c1, c2], ["gone"])).toBe(8);
  });
});

describe("loadThemePreference / saveThemePreference", () => {
  let store: Record<string, string>;

  beforeEach(() => {
    store = {};
    (globalThis as { localStorage?: Storage }).localStorage = {
      getItem: (key: string) => (key in store ? store[key] : null),
      setItem: (key: string, value: string) => {
        store[key] = value;
      },
      removeItem: (key: string) => {
        delete store[key];
      },
      clear: () => {
        store = {};
      },
      get length() {
        return Object.keys(store).length;
      },
      key: (index: number) => Object.keys(store)[index] ?? null,
    } as Storage;
  });

  afterEach(() => {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  });

  it("falls back to the system preference when nothing has been saved yet", () => {
    expect(loadThemePreference(true)).toBe(true);
    expect(loadThemePreference(false)).toBe(false);
  });

  it("round-trips an explicitly saved preference, overriding the system default", () => {
    saveThemePreference(false);
    expect(loadThemePreference(true)).toBe(false);

    saveThemePreference(true);
    expect(loadThemePreference(false)).toBe(true);
  });

  it("falls back to the system preference when localStorage is unavailable", () => {
    delete (globalThis as { localStorage?: Storage }).localStorage;
    expect(loadThemePreference(true)).toBe(true);
    expect(() => saveThemePreference(false)).not.toThrow();
  });

  it("falls back to the system preference on a corrupt/unexpected stored value", () => {
    store["bloop:dark-mode"] = "not-a-valid-theme";
    expect(loadThemePreference(false)).toBe(false);
  });
});

describe("isScrolledNearBottom", () => {
  it("is true when flush against the bottom edge", () => {
    expect(isScrolledNearBottom(880, 1000, 120, 120)).toBe(true);
  });

  it("is true within the default 120px threshold", () => {
    expect(isScrolledNearBottom(800, 1000, 120, 120)).toBe(true);
  });

  it("is false once scrolled past the threshold", () => {
    expect(isScrolledNearBottom(400, 1000, 120, 120)).toBe(false);
  });

  it("is true for a short list that doesn't overflow the viewport", () => {
    expect(isScrolledNearBottom(0, 100, 400, 120)).toBe(true);
  });

  it("honors a custom threshold", () => {
    expect(isScrolledNearBottom(700, 1000, 120, 200)).toBe(true);
    expect(isScrolledNearBottom(700, 1000, 120, 150)).toBe(false);
  });
});

describe("computeScrollFollowState", () => {
  it("auto-scrolls and clears unseen when already near the bottom", () => {
    expect(computeScrollFollowState(10, 11, true, 0)).toEqual({
      shouldAutoScroll: true,
      unseenCount: 0,
    });
  });

  it("auto-scrolls when nothing was actually added (edit/removal), even scrolled up", () => {
    expect(computeScrollFollowState(10, 10, false, 3)).toEqual({
      shouldAutoScroll: true,
      unseenCount: 0,
    });
  });

  it("accumulates unseen count instead of scrolling when reading history", () => {
    expect(computeScrollFollowState(10, 11, false, 0)).toEqual({
      shouldAutoScroll: false,
      unseenCount: 1,
    });
  });

  it("keeps accumulating unseen count across repeated updates while scrolled up", () => {
    const first = computeScrollFollowState(10, 11, false, 0);
    const second = computeScrollFollowState(11, 13, false, first.unseenCount);
    expect(second).toEqual({ shouldAutoScroll: false, unseenCount: 3 });
  });

  it("resets unseen count back to zero once the viewer scrolls back near the bottom", () => {
    expect(computeScrollFollowState(13, 14, true, 3)).toEqual({
      shouldAutoScroll: true,
      unseenCount: 0,
    });
  });
});

describe("shouldShowScrollToBottomButton", () => {
  it("hides the button while already near the bottom", () => {
    expect(shouldShowScrollToBottomButton(true, 0)).toBe(false);
  });

  it("shows the plain button once scrolled away from the bottom with nothing unseen", () => {
    expect(shouldShowScrollToBottomButton(false, 0)).toBe(true);
  });

  it("defers to the 'N new messages' pill instead of double-showing a button", () => {
    expect(shouldShowScrollToBottomButton(false, 2)).toBe(false);
  });

  it("stays hidden near the bottom even if a stale unseen count lingers", () => {
    expect(shouldShowScrollToBottomButton(true, 2)).toBe(false);
  });
});

describe("updateDraft & getDraft", () => {
  it("stores a draft and reads it back for the right conversation only", () => {
    let drafts = updateDraft({}, "c1", "hello there");
    expect(getDraft(drafts, "c1")).toBe("hello there");
    expect(getDraft(drafts, "c2")).toBe("");

    drafts = updateDraft(drafts, "c2", "second conversation draft");
    expect(getDraft(drafts, "c1")).toBe("hello there");
    expect(getDraft(drafts, "c2")).toBe("second conversation draft");
  });

  it("returns an empty string for a null conversation id", () => {
    expect(getDraft({ c1: "leftover" }, null)).toBe("");
  });

  it("clears the entry when text is blank or whitespace-only", () => {
    const withDraft = updateDraft({}, "c1", "draft text");
    const cleared = updateDraft(withDraft, "c1", "   ");
    expect(getDraft(cleared, "c1")).toBe("");
    expect(Object.keys(cleared)).not.toContain("c1");
  });

  it("returns the same map reference when the update is a no-op", () => {
    const empty: Record<string, string> = {};
    expect(updateDraft(empty, "c1", "")).toBe(empty);

    const withDraft = updateDraft({}, "c1", "same text");
    expect(updateDraft(withDraft, "c1", "same text")).toBe(withDraft);
  });

  it("never leaks one conversation's draft into another's", () => {
    const afterTypingInC1 = updateDraft({}, "c1", "draft for c1");
    // Switching to c2 should read an empty draft, not c1's leftover text.
    expect(getDraft(afterTypingInC1, "c2")).toBe("");
  });
});

describe("buildConversationPreviewLabel", () => {
  it("prefixes a non-empty draft with 'Draft: ' and flags it as a draft", () => {
    expect(buildConversationPreviewLabel("their last message", "hey there")).toEqual({
      text: "Draft: hey there",
      isDraft: true,
    });
  });

  it("falls back to the latest message preview when there is no draft", () => {
    expect(buildConversationPreviewLabel("their last message", "")).toEqual({
      text: "their last message",
      isDraft: false,
    });
  });

  it("falls back to the empty-channel placeholder when both are blank", () => {
    expect(buildConversationPreviewLabel(null, "   ")).toEqual({
      text: "Encrypted channel ready",
      isDraft: false,
    });
    expect(buildConversationPreviewLabel(undefined, "")).toEqual({
      text: "Encrypted channel ready",
      isDraft: false,
    });
  });

  it("treats a whitespace-only draft as no draft at all", () => {
    expect(buildConversationPreviewLabel("their last message", "   ")).toEqual({
      text: "their last message",
      isDraft: false,
    });
  });

  it("trims the draft text before prefixing it", () => {
    expect(buildConversationPreviewLabel(null, "  padded draft  ")).toEqual({
      text: "Draft: padded draft",
      isDraft: true,
    });
  });

  it("accepts a custom empty-channel placeholder", () => {
    expect(buildConversationPreviewLabel(null, "", "No messages yet")).toEqual({
      text: "No messages yet",
      isDraft: false,
    });
  });
});

describe("formatMessageTimestamp", () => {
  const referenceNow = new Date(2026, 10, 20, 15, 30); // Nov 20, 2026, 15:30 local

  it("returns no date label for a message sent earlier the same day", () => {
    const sentToday = new Date(2026, 10, 20, 9, 5).toISOString();
    const { dateLabel } = formatMessageTimestamp(sentToday, referenceNow);
    expect(dateLabel).toBeNull();
  });

  it('labels a message sent the previous calendar day as "Yesterday"', () => {
    const sentYesterday = new Date(2026, 10, 19, 23, 59).toISOString();
    const { dateLabel } = formatMessageTimestamp(sentYesterday, referenceNow);
    expect(dateLabel).toBe("Yesterday");
  });

  it("uses a short date without a year for an older message in the same year", () => {
    const sentEarlierThisYear = new Date(2026, 10, 18, 12, 0).toISOString();
    const { dateLabel } = formatMessageTimestamp(sentEarlierThisYear, referenceNow);
    expect(dateLabel).not.toBeNull();
    expect(dateLabel).not.toContain("2026");
  });

  it("includes the year for a message sent in a prior year", () => {
    const sentLastYear = new Date(2025, 10, 18, 12, 0).toISOString();
    const { dateLabel } = formatMessageTimestamp(sentLastYear, referenceNow);
    expect(dateLabel).toContain("2025");
  });

  it("treats a future-dated message (clock skew) the same as today: no date label", () => {
    const sentInFuture = new Date(2026, 10, 21, 8, 0).toISOString();
    const { dateLabel } = formatMessageTimestamp(sentInFuture, referenceNow);
    expect(dateLabel).toBeNull();
  });

  it("always returns a non-empty time label regardless of date bucket", () => {
    const sentLongAgo = new Date(2024, 0, 1, 7, 45).toISOString();
    const { timeLabel } = formatMessageTimestamp(sentLongAgo, referenceNow);
    expect(timeLabel.length).toBeGreaterThan(0);
  });

  it("renders a 24-hour time label without AM/PM when use24Hour is true (issue #108)", () => {
    const sentAfternoon = new Date(2026, 10, 20, 13, 5).toISOString();
    const { timeLabel } = formatMessageTimestamp(sentAfternoon, referenceNow, true);
    expect(timeLabel).toContain("13");
    expect(timeLabel).not.toMatch(/AM|PM/i);
  });

  it("renders a 12-hour AM/PM time label by default (use24Hour omitted)", () => {
    const sentAfternoon = new Date(2026, 10, 20, 13, 5).toISOString();
    const { timeLabel } = formatMessageTimestamp(sentAfternoon, referenceNow);
    expect(timeLabel).toMatch(/AM|PM/i);
  });
});

describe("formatFullMessageTimestamp", () => {
  it("includes the full weekday, month, day, and year", () => {
    const sent = new Date(2025, 10, 20, 14, 32, 45).toISOString();
    const full = formatFullMessageTimestamp(sent);
    expect(full).toContain("Thursday");
    expect(full).toContain("November");
    expect(full).toContain("20");
    expect(full).toContain("2025");
  });

  it("includes seconds, unlike the compact formatMessageTimestamp time label", () => {
    const sent = new Date(2025, 10, 20, 14, 32, 45).toISOString();
    const full = formatFullMessageTimestamp(sent);
    const { timeLabel } = formatMessageTimestamp(sent);
    expect(full.length).toBeGreaterThan(timeLabel.length);
    expect(full).not.toBe(timeLabel);
  });

  it("joins the date and time with a connecting word", () => {
    const sent = new Date(2025, 0, 1, 0, 0, 0).toISOString();
    expect(formatFullMessageTimestamp(sent)).toContain(" at ");
  });

  it("produces a different full timestamp for messages on different days", () => {
    const first = formatFullMessageTimestamp(new Date(2025, 10, 20, 9, 0).toISOString());
    const second = formatFullMessageTimestamp(new Date(2025, 10, 21, 9, 0).toISOString());
    expect(first).not.toBe(second);
  });

  it("renders a 24-hour time without AM/PM when use24Hour is true (issue #108)", () => {
    const sent = new Date(2025, 10, 20, 13, 32, 45).toISOString();
    const full = formatFullMessageTimestamp(sent, true);
    expect(full).toContain("13:32:45");
    expect(full).not.toMatch(/AM|PM/i);
  });

  it("renders a 12-hour AM/PM time by default (use24Hour omitted)", () => {
    const sent = new Date(2025, 10, 20, 13, 32, 45).toISOString();
    const full = formatFullMessageTimestamp(sent);
    expect(full).toMatch(/AM|PM/i);
  });
});

describe("loadClockFormatPreference / saveClockFormatPreference", () => {
  let store: Record<string, string>;

  beforeEach(() => {
    store = {};
    (globalThis as { localStorage?: Storage }).localStorage = {
      getItem: (key: string) => (key in store ? store[key] : null),
      setItem: (key: string, value: string) => {
        store[key] = value;
      },
      removeItem: (key: string) => {
        delete store[key];
      },
      clear: () => {
        store = {};
      },
      get length() {
        return Object.keys(store).length;
      },
      key: (index: number) => Object.keys(store)[index] ?? null,
    } as Storage;
  });

  afterEach(() => {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  });

  it('defaults to "12h" when nothing has been saved yet', () => {
    expect(loadClockFormatPreference()).toBe("12h");
  });

  it("round-trips an explicitly saved preference", () => {
    saveClockFormatPreference("24h");
    expect(loadClockFormatPreference()).toBe("24h");

    saveClockFormatPreference("12h");
    expect(loadClockFormatPreference()).toBe("12h");
  });

  it('falls back to "12h" when localStorage is unavailable', () => {
    delete (globalThis as { localStorage?: Storage }).localStorage;
    expect(loadClockFormatPreference()).toBe("12h");
    expect(() => saveClockFormatPreference("24h")).not.toThrow();
  });

  it('falls back to "12h" on a corrupt/unexpected stored value', () => {
    store["bloop:clock-format"] = "not-a-valid-format";
    expect(loadClockFormatPreference()).toBe("12h");
  });
});

describe("computeComposerCharacterState", () => {
  it("hides the counter while comfortably under the limit", () => {
    expect(computeComposerCharacterState(10, 100)).toEqual({
      show: false,
      remaining: 90,
      isNearLimit: false,
      isOverLimit: false,
    });
  });

  it("keeps the counter hidden right up to the 80% threshold", () => {
    expect(computeComposerCharacterState(79, 100)).toEqual({
      show: false,
      remaining: 21,
      isNearLimit: false,
      isOverLimit: false,
    });
  });

  it("shows an amber near-limit counter once within the last 20% of the limit", () => {
    expect(computeComposerCharacterState(80, 100)).toEqual({
      show: true,
      remaining: 20,
      isNearLimit: true,
      isOverLimit: false,
    });
  });

  it("shows exactly at the limit as near-limit, not yet over", () => {
    expect(computeComposerCharacterState(100, 100)).toEqual({
      show: true,
      remaining: 0,
      isNearLimit: true,
      isOverLimit: false,
    });
  });

  it("flips to the over-limit state once length exceeds the limit", () => {
    expect(computeComposerCharacterState(101, 100)).toEqual({
      show: true,
      remaining: -1,
      isNearLimit: true,
      isOverLimit: true,
    });
  });

  it("reports a larger negative remaining count the further over the limit it goes", () => {
    const state = computeComposerCharacterState(150, 100);
    expect(state.isOverLimit).toBe(true);
    expect(state.remaining).toBe(-50);
  });

  it("defaults to the shared soft limit when none is passed", () => {
    const farState = computeComposerCharacterState(1000);
    expect(farState.show).toBe(false);
    const nearState = computeComposerCharacterState(3300);
    expect(nearState.show).toBe(true);
  });
});

describe("resolveComposerEscapeAction", () => {
  it("cancels the reply when a reply is active, regardless of attachment state", () => {
    expect(resolveComposerEscapeAction(true, false)).toBe("cancel_reply");
    expect(resolveComposerEscapeAction(true, true)).toBe("cancel_reply");
  });

  it("clears the attachment when there's no reply but an attachment is staged", () => {
    expect(resolveComposerEscapeAction(false, true)).toBe("clear_attachment");
  });

  it("does nothing when there's neither a reply nor an attachment", () => {
    expect(resolveComposerEscapeAction(false, false)).toBe("none");
  });

  it("closes an open emoji picker before anything else", () => {
    expect(resolveComposerEscapeAction(true, true, true)).toBe("close_emoji_picker");
    expect(resolveComposerEscapeAction(false, false, true)).toBe("close_emoji_picker");
  });

  it("defaults the emoji picker flag to closed when omitted", () => {
    expect(resolveComposerEscapeAction(false, true)).toBe("clear_attachment");
  });
});

describe("insertTextAtCursor", () => {
  it("inserts at the caret when there's no selection", () => {
    expect(insertTextAtCursor("hi !", 3, 3, "👍")).toEqual({ text: "hi 👍!", cursor: 5 });
  });

  it("replaces a selected range like typing over it", () => {
    expect(insertTextAtCursor("hello world", 6, 11, "there")).toEqual({
      text: "hello there",
      cursor: 11,
    });
  });

  it("appends when the cursor is at the end of the text", () => {
    // Emoji outside the Basic Multilingual Plane are UTF-16 surrogate pairs,
    // so the cursor advances by the emoji's UTF-16 length, not 1.
    expect(insertTextAtCursor("gg", 2, 2, "🎉")).toEqual({ text: "gg🎉", cursor: 4 });
  });

  it("inserts into empty text", () => {
    expect(insertTextAtCursor("", 0, 0, "🔥")).toEqual({ text: "🔥", cursor: 2 });
  });

  it("clamps out-of-bounds selection to the text length", () => {
    expect(insertTextAtCursor("abc", 10, 20, "!")).toEqual({ text: "abc!", cursor: 4 });
  });

  it("handles a reversed selection (end before start) the same as a forward one", () => {
    expect(insertTextAtCursor("hello world", 11, 6, "there")).toEqual({
      text: "hello there",
      cursor: 11,
    });
  });
});

describe("QUICK_EMOJIS", () => {
  it("is a non-empty list of unique, non-blank emoji", () => {
    expect(QUICK_EMOJIS.length).toBeGreaterThan(0);
    expect(new Set(QUICK_EMOJIS).size).toBe(QUICK_EMOJIS.length);
    for (const emoji of QUICK_EMOJIS) {
      expect(emoji.trim().length).toBeGreaterThan(0);
    }
  });
});

describe("recordRecentEmoji", () => {
  it("adds a newly-used emoji to the front of an empty list", () => {
    expect(recordRecentEmoji([], "🔥")).toEqual(["🔥"]);
  });

  it("moves an already-recorded emoji to the front instead of duplicating it", () => {
    expect(recordRecentEmoji(["🔥", "👍", "🎉"], "👍")).toEqual(["👍", "🔥", "🎉"]);
  });

  it("caps the list at 8 entries, dropping the oldest", () => {
    const eightOldest = ["a", "b", "c", "d", "e", "f", "g", "h"];
    expect(recordRecentEmoji(eightOldest, "new")).toEqual([
      "new", "a", "b", "c", "d", "e", "f", "g",
    ]);
  });
});

describe("buildEmojiPickerOrder", () => {
  it("returns the curated list unchanged when nothing has been used yet", () => {
    expect(buildEmojiPickerOrder(QUICK_EMOJIS, [])).toBe(QUICK_EMOJIS);
  });

  it("floats recently-used emoji to the front, most recent first", () => {
    expect(buildEmojiPickerOrder(["😀", "😂", "👍", "🔥"], ["🔥", "👍"])).toEqual([
      "🔥", "👍", "😀", "😂",
    ]);
  });

  it("ignores recent entries that aren't part of the curated list", () => {
    expect(buildEmojiPickerOrder(["😀", "😂"], ["🛑", "😂"])).toEqual(["😂", "😀"]);
  });
});

describe("loadRecentEmojis / saveRecentEmojis", () => {
  let store: Record<string, string>;

  beforeEach(() => {
    store = {};
    (globalThis as { localStorage?: Storage }).localStorage = {
      getItem: (key: string) => (key in store ? store[key] : null),
      setItem: (key: string, value: string) => {
        store[key] = value;
      },
      removeItem: (key: string) => {
        delete store[key];
      },
      clear: () => {
        store = {};
      },
      get length() {
        return Object.keys(store).length;
      },
      key: (index: number) => Object.keys(store)[index] ?? null,
    } as Storage;
  });

  afterEach(() => {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  });

  it("returns an empty array when nothing has been saved yet", () => {
    expect(loadRecentEmojis()).toEqual([]);
  });

  it("round-trips a saved recent-emoji list", () => {
    saveRecentEmojis(["🔥", "👍"]);
    expect(loadRecentEmojis()).toEqual(["🔥", "👍"]);
  });

  it("returns an empty array when localStorage is unavailable", () => {
    delete (globalThis as { localStorage?: Storage }).localStorage;
    expect(loadRecentEmojis()).toEqual([]);
    expect(() => saveRecentEmojis(["🔥"])).not.toThrow();
  });

  it("returns an empty array on a corrupt/unexpected stored value", () => {
    store["bloop:recent-emoji"] = JSON.stringify({ not: "an array" });
    expect(loadRecentEmojis()).toEqual([]);
  });

  it("filters out non-string entries from a malformed stored array", () => {
    store["bloop:recent-emoji"] = JSON.stringify(["🔥", 42, null, "👍"]);
    expect(loadRecentEmojis()).toEqual(["🔥", "👍"]);
  });
});

describe("resolveMessageBubbleEscapeAction", () => {
  it("cancels an in-progress edit, regardless of remove-confirm state", () => {
    expect(resolveMessageBubbleEscapeAction(true, false)).toBe("cancel_edit");
    expect(resolveMessageBubbleEscapeAction(true, true)).toBe("cancel_edit");
  });

  it("dismisses the remove-confirmation prompt when not editing", () => {
    expect(resolveMessageBubbleEscapeAction(false, true)).toBe("cancel_remove_confirm");
  });

  it("does nothing when neither editing nor confirming a remove", () => {
    expect(resolveMessageBubbleEscapeAction(false, false)).toBe("none");
  });
});

describe("shouldOpenMediaLightbox", () => {
  it("opens the lightbox for any image mime type", () => {
    expect(shouldOpenMediaLightbox("image/png")).toBe(true);
    expect(shouldOpenMediaLightbox("image/jpeg")).toBe(true);
    expect(shouldOpenMediaLightbox("image/webp")).toBe(true);
    expect(shouldOpenMediaLightbox("image/gif")).toBe(true);
  });

  it("does not open the lightbox for video, since <video controls> already has its own fullscreen", () => {
    expect(shouldOpenMediaLightbox("video/mp4")).toBe(false);
    expect(shouldOpenMediaLightbox("video/webm")).toBe(false);
  });

  it("does not open the lightbox for an unrecognized or empty mime type", () => {
    expect(shouldOpenMediaLightbox("application/octet-stream")).toBe(false);
    expect(shouldOpenMediaLightbox("")).toBe(false);
  });
});

describe("findMessageSearchMatches", () => {
  it("returns message IDs matching a case-insensitive substring, in original order", () => {
    const messages = [
      makeMsg({ id: "m1", text: "Hello there" }),
      makeMsg({ id: "m2", text: "unrelated message" }),
      makeMsg({ id: "m3", text: "say HELLO world" }),
    ];
    expect(findMessageSearchMatches(messages, "hello")).toEqual(["m1", "m3"]);
  });

  it("returns an empty array for a blank or whitespace-only query", () => {
    const messages = [makeMsg({ id: "m1", text: "Hello there" })];
    expect(findMessageSearchMatches(messages, "")).toEqual([]);
    expect(findMessageSearchMatches(messages, "   ")).toEqual([]);
  });

  it("excludes removed, unverified, and attachment-only (textless) messages", () => {
    const messages = [
      makeMsg({ id: "m1", text: "secret plan", is_removed: true }),
      makeMsg({ id: "m2", text: "secret plan", status: "verification_failed" }),
      makeMsg({ id: "m3", text: null }),
      makeMsg({ id: "m4", text: "the secret plan" }),
    ];
    expect(findMessageSearchMatches(messages, "secret")).toEqual(["m4"]);
  });

  it("trims surrounding whitespace from the query before matching", () => {
    const messages = [makeMsg({ id: "m1", text: "Hello there" })];
    expect(findMessageSearchMatches(messages, "  hello  ")).toEqual(["m1"]);
  });
});

describe("shouldSubmitMessageEditOnKeyDown", () => {
  it("submits on a plain Enter", () => {
    expect(shouldSubmitMessageEditOnKeyDown("Enter", false)).toBe(true);
  });

  it("does not submit on Shift+Enter, leaving the default newline insert", () => {
    expect(shouldSubmitMessageEditOnKeyDown("Enter", true)).toBe(false);
  });

  it("does not submit on any other key", () => {
    expect(shouldSubmitMessageEditOnKeyDown("a", false)).toBe(false);
    expect(shouldSubmitMessageEditOnKeyDown("Escape", false)).toBe(false);
  });
});

describe("findUnreadDividerMessageId", () => {
  const msgs = [
    makeMsg({ id: "m1", sender_id: "u1" }),
    makeMsg({ id: "m2", sender_id: "u1" }),
    makeMsg({ id: "m3", sender_id: "u2" }),
    makeMsg({ id: "m4", sender_id: "u1" }),
    makeMsg({ id: "m5", sender_id: "u2" }),
  ];

  it("returns null when there is nothing unread", () => {
    expect(findUnreadDividerMessageId(msgs, 0, "u1")).toBeNull();
    expect(findUnreadDividerMessageId(msgs, -1, "u1")).toBeNull();
  });

  it("returns null for an empty message list", () => {
    expect(findUnreadDividerMessageId([], 3, "u1")).toBeNull();
  });

  it("anchors at the earliest message in the unread streak, counting only other senders", () => {
    // Viewer is u1; unreadCount=1 should land on the last message from someone else (m5).
    expect(findUnreadDividerMessageId(msgs, 1, "u1")).toBe("m5");
    // unreadCount=2 must skip the viewer's own m4 and land on the next other-sender message (m3).
    expect(findUnreadDividerMessageId(msgs, 2, "u1")).toBe("m3");
  });

  it("anchors at the oldest loaded other-sender message when unreadCount exceeds what's loaded", () => {
    expect(findUnreadDividerMessageId(msgs, 99, "u1")).toBe("m3");
  });

  it("returns null when every loaded message is the viewer's own", () => {
    const ownOnly = [makeMsg({ id: "a", sender_id: "u1" }), makeMsg({ id: "b", sender_id: "u1" })];
    expect(findUnreadDividerMessageId(ownOnly, 5, "u1")).toBeNull();
  });
});

describe("buildTimelineItems unread divider", () => {
  it("inserts an unread_divider item directly above the target message", () => {
    const msgs = [
      makeMsg({ id: "m1", epoch: 1 }),
      makeMsg({ id: "m2", epoch: 1 }),
      makeMsg({ id: "m3", epoch: 1 }),
    ];
    const items = buildTimelineItems(msgs, "m2");
    const kinds = items.map((i) => i.kind);
    expect(kinds).toEqual(["date_divider", "message", "unread_divider", "message", "message"]);
  });

  it("omits the divider entirely when the target id is null", () => {
    const msgs = [makeMsg({ id: "m1" }), makeMsg({ id: "m2" })];
    const items = buildTimelineItems(msgs, null);
    expect(items.every((i) => i.kind !== "unread_divider")).toBe(true);
  });
});

describe("splitMessageTextIntoLinkSegments", () => {
  it("returns a single plain-text segment when there is no URL", () => {
    expect(splitMessageTextIntoLinkSegments("hello world")).toEqual([
      { text: "hello world", isLink: false },
    ]);
  });

  it("returns an empty array for empty text", () => {
    expect(splitMessageTextIntoLinkSegments("")).toEqual([]);
  });

  it("detects a bare URL as its own link segment", () => {
    expect(splitMessageTextIntoLinkSegments("https://example.com")).toEqual([
      { text: "https://example.com", isLink: true },
    ]);
  });

  it("splits surrounding text around an inline URL", () => {
    expect(splitMessageTextIntoLinkSegments("see https://example.com/path now")).toEqual([
      { text: "see ", isLink: false },
      { text: "https://example.com/path", isLink: true },
      { text: " now", isLink: false },
    ]);
  });

  it("trims a trailing sentence period off the link", () => {
    expect(splitMessageTextIntoLinkSegments("check https://example.com.")).toEqual([
      { text: "check ", isLink: false },
      { text: "https://example.com", isLink: true },
      { text: ".", isLink: false },
    ]);
  });

  it("trims an unmatched wrapping closing paren off the link", () => {
    expect(splitMessageTextIntoLinkSegments("(https://example.com)")).toEqual([
      { text: "(", isLink: false },
      { text: "https://example.com", isLink: true },
      { text: ")", isLink: false },
    ]);
  });

  it("keeps a closing paren that is balanced inside the URL itself", () => {
    const url = "https://en.wikipedia.org/wiki/Cat_(disambiguation)";
    expect(splitMessageTextIntoLinkSegments(url)).toEqual([{ text: url, isLink: true }]);
  });

  it("detects multiple URLs in the same message", () => {
    const text = "a https://one.example then https://two.example b";
    expect(splitMessageTextIntoLinkSegments(text)).toEqual([
      { text: "a ", isLink: false },
      { text: "https://one.example", isLink: true },
      { text: " then ", isLink: false },
      { text: "https://two.example", isLink: true },
      { text: " b", isLink: false },
    ]);
  });

  it("does not treat a bare domain without a scheme as a link", () => {
    expect(splitMessageTextIntoLinkSegments("visit www.example.com please")).toEqual([
      { text: "visit www.example.com please", isLink: false },
    ]);
  });
});

describe("splitMessageTextIntoFormatSegments", () => {
  const plain = (text: string) => ({
    text,
    bold: false,
    italic: false,
    strikethrough: false,
    code: false,
  });

  it("returns an empty array for empty text", () => {
    expect(splitMessageTextIntoFormatSegments("")).toEqual([]);
  });

  it("returns a single plain segment when there are no markers", () => {
    expect(splitMessageTextIntoFormatSegments("hello world")).toEqual([plain("hello world")]);
  });

  it("parses **bold** text", () => {
    expect(splitMessageTextIntoFormatSegments("say **hello** now")).toEqual([
      plain("say "),
      { text: "hello", bold: true, italic: false, strikethrough: false, code: false },
      plain(" now"),
    ]);
  });

  it("parses *italic* text", () => {
    expect(splitMessageTextIntoFormatSegments("say *hello* now")).toEqual([
      plain("say "),
      { text: "hello", bold: false, italic: true, strikethrough: false, code: false },
      plain(" now"),
    ]);
  });

  it("parses ~~strikethrough~~ text", () => {
    expect(splitMessageTextIntoFormatSegments("say ~~hello~~ now")).toEqual([
      plain("say "),
      { text: "hello", bold: false, italic: false, strikethrough: true, code: false },
      plain(" now"),
    ]);
  });

  it("parses `inline code`", () => {
    expect(splitMessageTextIntoFormatSegments("run `ls -la` now")).toEqual([
      plain("run "),
      { text: "ls -la", bold: false, italic: false, strikethrough: false, code: true },
      plain(" now"),
    ]);
  });

  it("does not let a single-* italic marker eat into a **bold** pair", () => {
    expect(splitMessageTextIntoFormatSegments("**bold** then *italic*")).toEqual([
      { text: "bold", bold: true, italic: false, strikethrough: false, code: false },
      plain(" then "),
      { text: "italic", bold: false, italic: true, strikethrough: false, code: false },
    ]);
  });

  it("handles multiple markers of different kinds in one message", () => {
    expect(splitMessageTextIntoFormatSegments("**a** *b* ~~c~~ `d`")).toEqual([
      { text: "a", bold: true, italic: false, strikethrough: false, code: false },
      plain(" "),
      { text: "b", bold: false, italic: true, strikethrough: false, code: false },
      plain(" "),
      { text: "c", bold: false, italic: false, strikethrough: true, code: false },
      plain(" "),
      { text: "d", bold: false, italic: false, strikethrough: false, code: true },
    ]);
  });

  it("leaves an unmatched lone asterisk as plain text", () => {
    expect(splitMessageTextIntoFormatSegments("3 * 4 = 12")).toEqual([plain("3 * 4 = 12")]);
  });

  it("leaves markers with a leading/trailing space as plain text (not emphasis)", () => {
    expect(splitMessageTextIntoFormatSegments("this * is not * italic")).toEqual([
      plain("this * is not * italic"),
    ]);
  });

  it("does not format across a code span containing asterisks", () => {
    expect(splitMessageTextIntoFormatSegments("`a**b`")).toEqual([
      { text: "a**b", bold: false, italic: false, strikethrough: false, code: true },
    ]);
  });
});

describe("computeDocumentTitle", () => {
  it("returns the plain app name when there are no unread messages", () => {
    expect(computeDocumentTitle("Zahoo", 0)).toBe("Zahoo");
  });

  it("returns the plain app name for a negative count (defensive)", () => {
    expect(computeDocumentTitle("Zahoo", -1)).toBe("Zahoo");
  });

  it("prefixes the unread count ahead of the app name", () => {
    expect(computeDocumentTitle("Zahoo", 3)).toBe("(3) Zahoo");
  });

  it("caps the displayed count at 99+ like the sidebar/nav-rail badges", () => {
    expect(computeDocumentTitle("Zahoo", 100)).toBe("(99+) Zahoo");
    expect(computeDocumentTitle("Zahoo", 99)).toBe("(99) Zahoo");
  });
});

describe("formatOfflineDuration", () => {
  it("formats sub-minute durations as whole seconds", () => {
    expect(formatOfflineDuration(0)).toBe("0s");
    expect(formatOfflineDuration(45_000)).toBe("45s");
  });

  it("rounds to the nearest second", () => {
    expect(formatOfflineDuration(1_400)).toBe("1s");
    expect(formatOfflineDuration(1_600)).toBe("2s");
  });

  it("formats minutes with a trailing seconds remainder", () => {
    expect(formatOfflineDuration(90_000)).toBe("1m 30s");
  });

  it("omits a zero seconds remainder", () => {
    expect(formatOfflineDuration(60_000)).toBe("1m");
  });

  it("formats hours with a trailing minutes remainder", () => {
    expect(formatOfflineDuration(3_660_000)).toBe("1h 1m");
  });

  it("omits a zero minutes remainder", () => {
    expect(formatOfflineDuration(3_600_000)).toBe("1h");
  });

  it("clamps negative or non-finite input to zero", () => {
    expect(formatOfflineDuration(-500)).toBe("0s");
    expect(formatOfflineDuration(NaN)).toBe("0s");
  });
});

describe("shouldOpenShortcutsHelp", () => {
  it("opens on a bare '?' press outside any editable field", () => {
    expect(shouldOpenShortcutsHelp("?", null, false)).toBe(true);
    expect(shouldOpenShortcutsHelp("?", "BUTTON", false)).toBe(true);
    expect(shouldOpenShortcutsHelp("?", "DIV", false)).toBe(true);
  });

  it("ignores every other key", () => {
    expect(shouldOpenShortcutsHelp("Enter", null, false)).toBe(false);
    expect(shouldOpenShortcutsHelp("/", null, false)).toBe(false);
    expect(shouldOpenShortcutsHelp("a", null, false)).toBe(false);
  });

  it("is suppressed while typing in an input, textarea, or select", () => {
    expect(shouldOpenShortcutsHelp("?", "INPUT", false)).toBe(false);
    expect(shouldOpenShortcutsHelp("?", "TEXTAREA", false)).toBe(false);
    expect(shouldOpenShortcutsHelp("?", "SELECT", false)).toBe(false);
    // Tag name casing from the DOM is always uppercase, but stay forgiving.
    expect(shouldOpenShortcutsHelp("?", "textarea", false)).toBe(false);
  });

  it("is suppressed inside a contenteditable element regardless of tag", () => {
    expect(shouldOpenShortcutsHelp("?", "DIV", true)).toBe(false);
  });
});

describe("shouldOpenConversationSearch", () => {
  it("opens on Ctrl+F", () => {
    expect(shouldOpenConversationSearch("f", true)).toBe(true);
  });

  it("matches the key case-insensitively", () => {
    expect(shouldOpenConversationSearch("F", true)).toBe(true);
  });

  it("requires the Ctrl/Cmd modifier", () => {
    expect(shouldOpenConversationSearch("f", false)).toBe(false);
  });

  it("ignores every other key even with the modifier held", () => {
    expect(shouldOpenConversationSearch("g", true)).toBe(false);
    expect(shouldOpenConversationSearch("Enter", true)).toBe(false);
  });
});

describe("shouldOpenQuickSwitcher", () => {
  it("opens on Ctrl+K", () => {
    expect(shouldOpenQuickSwitcher("k", true)).toBe(true);
  });

  it("matches the key case-insensitively", () => {
    expect(shouldOpenQuickSwitcher("K", true)).toBe(true);
  });

  it("requires the Ctrl/Cmd modifier", () => {
    expect(shouldOpenQuickSwitcher("k", false)).toBe(false);
  });

  it("ignores every other key even with the modifier held", () => {
    expect(shouldOpenQuickSwitcher("f", true)).toBe(false);
    expect(shouldOpenQuickSwitcher("Enter", true)).toBe(false);
  });
});

describe("shouldFocusConversationFilter", () => {
  it("focuses the filter on a bare '/' press outside any editable field", () => {
    expect(shouldFocusConversationFilter("/", null, false)).toBe(true);
    expect(shouldFocusConversationFilter("/", "BUTTON", false)).toBe(true);
    expect(shouldFocusConversationFilter("/", "DIV", false)).toBe(true);
  });

  it("ignores every other key", () => {
    expect(shouldFocusConversationFilter("Enter", null, false)).toBe(false);
    expect(shouldFocusConversationFilter("?", null, false)).toBe(false);
    expect(shouldFocusConversationFilter("a", null, false)).toBe(false);
  });

  it("is suppressed while typing in an input, textarea, or select", () => {
    expect(shouldFocusConversationFilter("/", "INPUT", false)).toBe(false);
    expect(shouldFocusConversationFilter("/", "TEXTAREA", false)).toBe(false);
    expect(shouldFocusConversationFilter("/", "SELECT", false)).toBe(false);
    // Tag name casing from the DOM is always uppercase, but stay forgiving.
    expect(shouldFocusConversationFilter("/", "input", false)).toBe(false);
  });

  it("is suppressed inside a contenteditable element regardless of tag", () => {
    expect(shouldFocusConversationFilter("/", "DIV", true)).toBe(false);
  });
});

describe("KEYBOARD_SHORTCUTS", () => {
  it("has a non-empty, unique list of shortcut entries", () => {
    expect(KEYBOARD_SHORTCUTS.length).toBeGreaterThan(0);
    const keys = KEYBOARD_SHORTCUTS.map((entry) => entry.keys);
    expect(new Set(keys).size).toBe(keys.length);
    for (const entry of KEYBOARD_SHORTCUTS) {
      expect(entry.keys.length).toBeGreaterThan(0);
      expect(entry.description.length).toBeGreaterThan(0);
    }
  });
});

describe("findLastEditableOwnMessageId", () => {
  it("returns null when there are no messages", () => {
    expect(findLastEditableOwnMessageId([], "u1")).toBeNull();
  });

  it("returns null when the user has never sent a message", () => {
    const messages = [makeMsg({ id: "m1", sender_id: "u2" })];
    expect(findLastEditableOwnMessageId(messages, "u1")).toBeNull();
  });

  it("returns the most recent own message, ignoring other senders", () => {
    const messages = [
      makeMsg({ id: "m1", sender_id: "u1" }),
      makeMsg({ id: "m2", sender_id: "u2" }),
      makeMsg({ id: "m3", sender_id: "u1" }),
    ];
    expect(findLastEditableOwnMessageId(messages, "u1")).toBe("m3");
  });

  it("skips a removed own message, falling back to an earlier eligible one", () => {
    const messages = [
      makeMsg({ id: "m1", sender_id: "u1" }),
      makeMsg({ id: "m2", sender_id: "u1", is_removed: true }),
    ];
    expect(findLastEditableOwnMessageId(messages, "u1")).toBe("m1");
  });

  it("skips an unverified own message", () => {
    const messages = [
      makeMsg({ id: "m1", sender_id: "u1" }),
      makeMsg({ id: "m2", sender_id: "u1", status: "verification_failed" }),
    ];
    expect(findLastEditableOwnMessageId(messages, "u1")).toBe("m1");
  });

  it("skips an attachment-only own message with no text", () => {
    const messages = [
      makeMsg({ id: "m1", sender_id: "u1" }),
      makeMsg({ id: "m2", sender_id: "u1", text: null }),
    ];
    expect(findLastEditableOwnMessageId(messages, "u1")).toBe("m1");
  });

  it("returns null when every own message is ineligible", () => {
    const messages = [
      makeMsg({ id: "m1", sender_id: "u1", is_removed: true }),
      makeMsg({ id: "m2", sender_id: "u1", text: null }),
    ];
    expect(findLastEditableOwnMessageId(messages, "u1")).toBeNull();
  });
});

describe("shouldTriggerEditLastMessage", () => {
  it("fires when the composer is empty and no mention dropdown is open", () => {
    expect(shouldTriggerEditLastMessage("", false)).toBe(true);
  });

  it("does not fire when the composer has text", () => {
    expect(shouldTriggerEditLastMessage("hello", false)).toBe(false);
  });

  it("does not fire while the mention dropdown is open, even with empty text", () => {
    expect(shouldTriggerEditLastMessage("", true)).toBe(false);
  });
});

describe("splitTextForSearchHighlight", () => {
  it("returns an empty array for empty text", () => {
    expect(splitTextForSearchHighlight("", "foo")).toEqual([]);
  });

  it("returns the whole text unmatched when the query is blank", () => {
    expect(splitTextForSearchHighlight("Hello world", "")).toEqual([
      { text: "Hello world", isMatch: false },
    ]);
    expect(splitTextForSearchHighlight("Hello world", "   ")).toEqual([
      { text: "Hello world", isMatch: false },
    ]);
  });

  it("returns the whole text unmatched when there is no match", () => {
    expect(splitTextForSearchHighlight("Hello world", "xyz")).toEqual([
      { text: "Hello world", isMatch: false },
    ]);
  });

  it("splits out a single match in the middle of the text", () => {
    expect(splitTextForSearchHighlight("Hello world", "world")).toEqual([
      { text: "Hello ", isMatch: false },
      { text: "world", isMatch: true },
    ]);
  });

  it("matches case-insensitively while preserving original casing", () => {
    expect(splitTextForSearchHighlight("Hello World", "WORLD")).toEqual([
      { text: "Hello ", isMatch: false },
      { text: "World", isMatch: true },
    ]);
  });

  it("finds every non-overlapping occurrence of the query", () => {
    expect(splitTextForSearchHighlight("ba na na", "na")).toEqual([
      { text: "ba ", isMatch: false },
      { text: "na", isMatch: true },
      { text: " ", isMatch: false },
      { text: "na", isMatch: true },
    ]);
  });

  it("treats a query matching the entire text as a single match segment", () => {
    expect(splitTextForSearchHighlight("secret", "secret")).toEqual([
      { text: "secret", isMatch: true },
    ]);
  });

  it("trims surrounding whitespace from the query before matching", () => {
    expect(splitTextForSearchHighlight("Hello world", "  world  ")).toEqual([
      { text: "Hello ", isMatch: false },
      { text: "world", isMatch: true },
    ]);
  });
});

describe("filterPinnedMessages", () => {
  function makePin(overrides: Partial<PinnedMessageDto> = {}): PinnedMessageDto {
    return {
      conversation_id: "c1",
      message_id: "m1",
      pinned_by_id: "u1",
      pinned_by_display_name: "Alice",
      pinned_at: "2026-11-20T00:01:00Z",
      message: makeMsg({ id: "m1", text: "Let's meet at 5pm" }),
      ...overrides,
    };
  }

  it("returns every pin unchanged for a blank/whitespace-only query", () => {
    const pins = [makePin(), makePin({ message_id: "m2" })];
    expect(filterPinnedMessages(pins, "")).toBe(pins);
    expect(filterPinnedMessages(pins, "   ")).toBe(pins);
  });

  it("matches case-insensitively against the message text", () => {
    const pins = [
      makePin({ message_id: "m1", message: makeMsg({ id: "m1", text: "Deploy at noon" }) }),
      makePin({ message_id: "m2", message: makeMsg({ id: "m2", text: "Lunch plans" }) }),
    ];
    expect(filterPinnedMessages(pins, "DEPLOY").map((p) => p.message_id)).toEqual(["m1"]);
  });

  it("matches against the sender's display name", () => {
    const pins = [
      makePin({
        message_id: "m1",
        message: makeMsg({ id: "m1", text: "hi", sender_display_name: "Bob" }),
      }),
      makePin({
        message_id: "m2",
        message: makeMsg({ id: "m2", text: "hey", sender_display_name: "Carol" }),
      }),
    ];
    expect(filterPinnedMessages(pins, "bob").map((p) => p.message_id)).toEqual(["m1"]);
  });

  it("matches an attachment-only pin (no text) by sender name", () => {
    const pins = [
      makePin({
        message_id: "m1",
        message: makeMsg({
          id: "m1",
          text: null,
          sender_display_name: "Dana",
          attachment: {
            file_name: "photo.png",
            mime_type: "image/png",
            size_bytes: 1024,
            kind: "image",
            is_executable: false,
            media_url: "privatetalk-media://localhost/c1/m1",
          },
        }),
      }),
    ];
    expect(filterPinnedMessages(pins, "dana")).toHaveLength(1);
    expect(filterPinnedMessages(pins, "nonexistent")).toHaveLength(0);
  });

  it("returns an empty array when nothing matches", () => {
    const pins = [makePin()];
    expect(filterPinnedMessages(pins, "no match here")).toEqual([]);
  });
});

describe("getConversationSwitchDirection", () => {
  it("returns null without Alt held, regardless of key", () => {
    expect(getConversationSwitchDirection("ArrowDown", false)).toBeNull();
    expect(getConversationSwitchDirection("ArrowUp", false)).toBeNull();
    expect(getConversationSwitchDirection("a", false)).toBeNull();
  });

  it("returns 1 for Alt+ArrowDown and -1 for Alt+ArrowUp", () => {
    expect(getConversationSwitchDirection("ArrowDown", true)).toBe(1);
    expect(getConversationSwitchDirection("ArrowUp", true)).toBe(-1);
  });

  it("returns null for any other key even with Alt held", () => {
    expect(getConversationSwitchDirection("ArrowLeft", true)).toBeNull();
    expect(getConversationSwitchDirection("f", true)).toBeNull();
    expect(getConversationSwitchDirection("Enter", true)).toBeNull();
  });
});

describe("getAdjacentConversationId", () => {
  const ids = ["a", "b", "c"];

  it("returns null when there are no conversations", () => {
    expect(getAdjacentConversationId([], "a", 1)).toBeNull();
    expect(getAdjacentConversationId([], null, -1)).toBeNull();
  });

  it("steps forward and wraps past the last entry", () => {
    expect(getAdjacentConversationId(ids, "a", 1)).toBe("b");
    expect(getAdjacentConversationId(ids, "b", 1)).toBe("c");
    expect(getAdjacentConversationId(ids, "c", 1)).toBe("a");
  });

  it("steps backward and wraps past the first entry", () => {
    expect(getAdjacentConversationId(ids, "c", -1)).toBe("b");
    expect(getAdjacentConversationId(ids, "b", -1)).toBe("a");
    expect(getAdjacentConversationId(ids, "a", -1)).toBe("c");
  });

  it("falls back to the first entry stepping forward when nothing is selected", () => {
    expect(getAdjacentConversationId(ids, null, 1)).toBe("a");
  });

  it("falls back to the last entry stepping backward when nothing is selected", () => {
    expect(getAdjacentConversationId(ids, null, -1)).toBe("c");
  });

  it("falls back the same way when currentId isn't in the list", () => {
    expect(getAdjacentConversationId(ids, "not-there", 1)).toBe("a");
    expect(getAdjacentConversationId(ids, "not-there", -1)).toBe("c");
  });

  it("wraps correctly for a single-conversation list", () => {
    expect(getAdjacentConversationId(["only"], "only", 1)).toBe("only");
    expect(getAdjacentConversationId(["only"], "only", -1)).toBe("only");
  });
});

describe("getUnreadConversationJumpDirection", () => {
  it("returns null unless both Alt and Shift are held", () => {
    expect(getUnreadConversationJumpDirection("ArrowDown", false, false)).toBeNull();
    expect(getUnreadConversationJumpDirection("ArrowDown", true, false)).toBeNull();
    expect(getUnreadConversationJumpDirection("ArrowDown", false, true)).toBeNull();
  });

  it("returns 1 for Alt+Shift+ArrowDown and -1 for Alt+Shift+ArrowUp", () => {
    expect(getUnreadConversationJumpDirection("ArrowDown", true, true)).toBe(1);
    expect(getUnreadConversationJumpDirection("ArrowUp", true, true)).toBe(-1);
  });

  it("returns null for any other key even with both modifiers held", () => {
    expect(getUnreadConversationJumpDirection("ArrowLeft", true, true)).toBeNull();
    expect(getUnreadConversationJumpDirection("k", true, true)).toBeNull();
  });
});

describe("getUnreadForDisplayConversationIds", () => {
  it("includes conversations with a real unread count or the manual flag", () => {
    const conversations = [
      makeConv({ id: "a", unread_count: 3 }),
      makeConv({ id: "b", unread_count: 0 }),
      makeConv({ id: "c", unread_count: 0 }),
    ];
    expect(getUnreadForDisplayConversationIds(conversations, ["c"])).toEqual(["a", "c"]);
  });

  it("returns an empty array when nothing is unread", () => {
    const conversations = [makeConv({ id: "a", unread_count: 0 })];
    expect(getUnreadForDisplayConversationIds(conversations, [])).toEqual([]);
  });
});

describe("getNextUnreadConversationId", () => {
  const ids = ["a", "b", "c", "d"];

  it("returns null when there are no conversations or nothing is unread", () => {
    expect(getNextUnreadConversationId([], "a", 1, ["a"])).toBeNull();
    expect(getNextUnreadConversationId(ids, "a", 1, [])).toBeNull();
  });

  it("skips read conversations to find the next unread one, wrapping around", () => {
    expect(getNextUnreadConversationId(ids, "a", 1, ["c"])).toBe("c");
    expect(getNextUnreadConversationId(ids, "c", 1, ["a"])).toBe("a");
  });

  it("skips read conversations stepping backward, wrapping around", () => {
    expect(getNextUnreadConversationId(ids, "b", -1, ["d"])).toBe("d");
    expect(getNextUnreadConversationId(ids, "a", -1, ["b"])).toBe("b");
  });

  it("finds the nearest unread conversation, not just any unread one", () => {
    expect(getNextUnreadConversationId(ids, "a", 1, ["b", "d"])).toBe("b");
    expect(getNextUnreadConversationId(ids, "d", -1, ["a", "c"])).toBe("c");
  });

  it("wraps back to currentId when it's the only unread conversation", () => {
    expect(getNextUnreadConversationId(ids, "a", 1, ["a"])).toBe("a");
  });
});

describe("filterContacts", () => {
  function makeContact(overrides: Partial<ContactDto> = {}): ContactDto {
    return {
      id: "u1",
      username: "alice",
      display_name: "Alice Nguyen",
      avatar_url: null,
      is_online: true,
      availability: "available",
      status_note: null,
      ...overrides,
    };
  }

  it("returns every contact unchanged for a blank/whitespace-only query", () => {
    const contacts = [makeContact(), makeContact({ id: "u2", username: "bob" })];
    expect(filterContacts(contacts, "")).toBe(contacts);
    expect(filterContacts(contacts, "   ")).toBe(contacts);
  });

  it("matches case-insensitively against the display name", () => {
    const contacts = [
      makeContact({ id: "u1", display_name: "Alice Nguyen" }),
      makeContact({ id: "u2", display_name: "Bob Tran", username: "bobt" }),
    ];
    expect(filterContacts(contacts, "ALICE").map((c) => c.id)).toEqual(["u1"]);
  });

  it("matches against the username (with or without the @ the caller types)", () => {
    const contacts = [
      makeContact({ id: "u1", display_name: "Alice Nguyen", username: "alice" }),
      makeContact({ id: "u2", display_name: "Bob Tran", username: "bobt" }),
    ];
    expect(filterContacts(contacts, "bobt").map((c) => c.id)).toEqual(["u2"]);
  });

  it("matches a substring anywhere in the name, not just a prefix", () => {
    const contacts = [makeContact({ id: "u1", display_name: "Alice Nguyen" })];
    expect(filterContacts(contacts, "guye")).toHaveLength(1);
  });

  it("returns an empty array when nothing matches", () => {
    const contacts = [makeContact()];
    expect(filterContacts(contacts, "zzz-nonexistent")).toEqual([]);
  });

  it("trims surrounding whitespace from the query before matching", () => {
    const contacts = [makeContact({ id: "u1", display_name: "Alice Nguyen" })];
    expect(filterContacts(contacts, "  alice  ")).toHaveLength(1);
  });
});

describe("assessPasswordStrength", () => {
  it("scores anything under 8 characters as Too short / 0, regardless of complexity", () => {
    expect(assessPasswordStrength("aB3!")).toEqual({ label: "Too short", score: 0 });
    expect(assessPasswordStrength("")).toEqual({ label: "Too short", score: 0 });
  });

  it("scores an 8-9 char single-class password as Weak", () => {
    expect(assessPasswordStrength("aaaaaaaa")).toEqual({ label: "Weak", score: 1 });
    expect(assessPasswordStrength("password")).toEqual({ label: "Weak", score: 1 });
  });

  it("scores a 14+ char single-class password as Fair via length milestones alone", () => {
    expect(assessPasswordStrength("aaaaaaaaaaaaaa")).toEqual({ label: "Fair", score: 2 });
  });

  it("scores a short password with 3 character classes as Fair", () => {
    expect(assessPasswordStrength("aaaaaaB3")).toEqual({ label: "Fair", score: 2 });
  });

  it("scores a 10+ char password with 3 character classes as Good", () => {
    expect(assessPasswordStrength("aaaaaaaaaaB3")).toEqual({ label: "Good", score: 3 });
  });

  it("scores a long password with 3+ character classes as Strong", () => {
    expect(assessPasswordStrength("Correct9Horse!")).toEqual({ label: "Strong", score: 4 });
  });

  it("never exceeds a score of 4 even with every class and extreme length", () => {
    expect(assessPasswordStrength("Th1s-Is-A-Very-Long-P@ssw0rd-123!")).toEqual({
      label: "Strong",
      score: 4,
    });
  });
});

describe("resolvePasswordInputType", () => {
  it("masks the password by default (visible: false)", () => {
    expect(resolvePasswordInputType(false)).toBe("password");
  });

  it("reveals the password when visible: true", () => {
    expect(resolvePasswordInputType(true)).toBe("text");
  });
});

describe("getPasswordVisibilityToggleLabel", () => {
  it("offers to show the password while it is currently masked", () => {
    expect(getPasswordVisibilityToggleLabel(false)).toBe("Show password");
  });

  it("offers to hide the password while it is currently revealed", () => {
    expect(getPasswordVisibilityToggleLabel(true)).toBe("Hide password");
  });
});

describe("shouldShowMessageNotificationToast", () => {
  it("shows a toast for a verified message from someone else in a background, unmuted conversation", () => {
    const msg = makeMsg({ conversation_id: "c2", sender_id: "u2" });
    expect(shouldShowMessageNotificationToast(msg, "u1", "c1", [])).toBe(true);
  });

  it("suppresses a toast for the viewer's own message", () => {
    const msg = makeMsg({ conversation_id: "c2", sender_id: "u1" });
    expect(shouldShowMessageNotificationToast(msg, "u1", "c1", [])).toBe(false);
  });

  it("suppresses a toast for the conversation already open", () => {
    const msg = makeMsg({ conversation_id: "c1", sender_id: "u2" });
    expect(shouldShowMessageNotificationToast(msg, "u1", "c1", [])).toBe(false);
  });

  it("suppresses a toast for a muted conversation", () => {
    const msg = makeMsg({ conversation_id: "c2", sender_id: "u2" });
    expect(shouldShowMessageNotificationToast(msg, "u1", "c1", ["c2"])).toBe(false);
  });

  it("suppresses a toast for a removed message", () => {
    const msg = makeMsg({
      conversation_id: "c2",
      sender_id: "u2",
      is_removed: true,
      status: "removed",
      text: null,
    });
    expect(shouldShowMessageNotificationToast(msg, "u1", "c1", [])).toBe(false);
  });

  it("suppresses a toast for a message that failed verification", () => {
    const msg = makeMsg({
      conversation_id: "c2",
      sender_id: "u2",
      status: "verification_failed",
      text: null,
    });
    expect(shouldShowMessageNotificationToast(msg, "u1", "c1", [])).toBe(false);
  });

  it("still shows a toast when nothing is selected yet", () => {
    const msg = makeMsg({ conversation_id: "c2", sender_id: "u2" });
    expect(shouldShowMessageNotificationToast(msg, "u1", null, [])).toBe(true);
  });
});

describe("buildMessageNotificationPreview", () => {
  it("returns trimmed message text", () => {
    expect(buildMessageNotificationPreview(makeMsg({ text: "  hey there  " }))).toBe(
      "hey there"
    );
  });

  it("truncates long text with an ellipsis", () => {
    const longText = "a".repeat(200);
    const preview = buildMessageNotificationPreview(makeMsg({ text: longText }));
    expect(preview.length).toBe(121);
    expect(preview.endsWith("…")).toBe(true);
  });

  it("falls back to a generic attachment label when there is no text", () => {
    const msg = makeMsg({
      text: null,
      attachment: {
        mime_type: "image/png",
        file_name: "photo.png",
        size_bytes: 1024,
        kind: "image",
        is_executable: false,
        media_url: "privatetalk-media://localhost/c1/m1",
      },
    });
    expect(buildMessageNotificationPreview(msg)).toBe("Sent an attachment");
  });

  it("falls back to a generic message label with neither text nor attachment", () => {
    expect(buildMessageNotificationPreview(makeMsg({ text: null }))).toBe("Sent a message");
  });
});

describe("appendMessageToast & dismissMessageToast", () => {
  function makeToast(id: string): MessageNotificationToast {
    return {
      id,
      conversationId: "c2",
      conversationTitle: "Bob Builder",
      senderDisplayName: "Bob",
      preview: "hey",
    };
  }

  it("appends a new toast", () => {
    const result = appendMessageToast([], makeToast("m1"));
    expect(result).toEqual([makeToast("m1")]);
  });

  it("de-duplicates by message id instead of stacking a second toast", () => {
    const result = appendMessageToast([makeToast("m1")], {
      ...makeToast("m1"),
      preview: "updated",
    });
    expect(result).toHaveLength(1);
    expect(result[0].preview).toBe("updated");
  });

  it("caps the list at MAX_MESSAGE_TOASTS, dropping the oldest first", () => {
    let toasts: MessageNotificationToast[] = [];
    for (let i = 0; i < MAX_MESSAGE_TOASTS + 2; i += 1) {
      toasts = appendMessageToast(toasts, makeToast(`m${i}`));
    }
    expect(toasts).toHaveLength(MAX_MESSAGE_TOASTS);
    expect(toasts[0].id).toBe("m2");
    expect(toasts[toasts.length - 1].id).toBe(`m${MAX_MESSAGE_TOASTS + 1}`);
  });

  it("dismisses a toast by id", () => {
    const toasts = [makeToast("m1"), makeToast("m2")];
    const result = dismissMessageToast(toasts, "m1");
    expect(result).toEqual([makeToast("m2")]);
  });

  it("returns the same array reference when the id isn't present", () => {
    const toasts = [makeToast("m1")];
    expect(dismissMessageToast(toasts, "missing")).toBe(toasts);
  });
});

describe("detectMentionQuery", () => {
  it("detects an in-progress @token at the caret", () => {
    expect(detectMentionQuery("hey @ali", 8)).toEqual({ query: "ali", start: 4 });
  });

  it("detects a bare @ with an empty query", () => {
    expect(detectMentionQuery("@", 1)).toEqual({ query: "", start: 0 });
  });

  it("returns null when there is no @ before the caret", () => {
    expect(detectMentionQuery("hello there", 11)).toBeNull();
  });

  it("does not trigger on an email-like @ with no preceding whitespace", () => {
    expect(detectMentionQuery("foo@bar", 7)).toBeNull();
  });

  it("does not trigger once whitespace ends the token", () => {
    expect(detectMentionQuery("hey @alice typing", 11)).toBeNull();
  });

  it("re-anchors to the most recent @ when multiple are present", () => {
    expect(detectMentionQuery("cc @alice and @bo", 17)).toEqual({ query: "bo", start: 14 });
  });

  it("ignores caret positions beyond the text length", () => {
    expect(detectMentionQuery("@ali", 99)).toEqual({ query: "ali", start: 0 });
  });
});

describe("filterMentionCandidates", () => {
  const members = [
    { user_id: "u1", username: "alice", display_name: "Alice Anderson" },
    { user_id: "u2", username: "bob", display_name: "Bob Builder" },
    { user_id: "u3", username: "alina", display_name: "Alina Carter" },
  ];

  it("matches by username or display name substring, case-insensitively", () => {
    expect(filterMentionCandidates(members, "ali").map((m) => m.user_id)).toEqual([
      "u1",
      "u3",
    ]);
  });

  it("ranks a prefix match ahead of a mid-string match", () => {
    const withMidMatch = [
      ...members,
      { user_id: "u4", username: "carlito", display_name: "Carl Alito" },
    ];
    const result = filterMentionCandidates(withMidMatch, "ali");
    // "alice"/"alina" are username-prefix matches; "carlito" only matches
    // mid-string on display name "Alito", so it must rank last.
    expect(result[result.length - 1].user_id).toBe("u4");
  });

  it("returns every member (capped) for an empty/blank query", () => {
    expect(filterMentionCandidates(members, "")).toHaveLength(3);
  });

  it("returns no candidates when nothing matches", () => {
    expect(filterMentionCandidates(members, "zzz")).toEqual([]);
  });

  it("caps results at 6 even when every member matches", () => {
    const many = Array.from({ length: 10 }, (_, i) => ({
      user_id: `u${i}`,
      username: `user${i}`,
      display_name: `User ${i}`,
    }));
    expect(filterMentionCandidates(many, "user")).toHaveLength(6);
  });
});

describe("applyMentionSelection", () => {
  it("replaces the @query token with @username plus a trailing space", () => {
    const result = applyMentionSelection("hey @ali", 4, 8, "alice");
    expect(result).toEqual({ text: "hey @alice ", cursor: 11 });
  });

  it("preserves text after the caret when the token is mid-sentence", () => {
    const result = applyMentionSelection("hey @al can you help", 4, 7, "alice");
    expect(result.text).toBe("hey @alice  can you help");
    expect(result.text.slice(0, result.cursor)).toBe("hey @alice ");
  });

  it("handles a bare @ with an empty query", () => {
    const result = applyMentionSelection("@", 0, 1, "bob");
    expect(result).toEqual({ text: "@bob ", cursor: 5 });
  });
});

describe("clampSidebarWidth", () => {
  it("passes through a value already within range", () => {
    expect(clampSidebarWidth(300)).toBe(300);
  });

  it("clamps below the minimum up to MIN_SIDEBAR_WIDTH", () => {
    expect(clampSidebarWidth(10)).toBe(MIN_SIDEBAR_WIDTH);
    expect(clampSidebarWidth(-50)).toBe(MIN_SIDEBAR_WIDTH);
  });

  it("clamps above the maximum down to MAX_SIDEBAR_WIDTH", () => {
    expect(clampSidebarWidth(9999)).toBe(MAX_SIDEBAR_WIDTH);
  });

  it("rounds a fractional width to a whole pixel", () => {
    expect(clampSidebarWidth(300.6)).toBe(301);
  });

  it("falls back to the default for non-finite input", () => {
    expect(clampSidebarWidth(NaN)).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(clampSidebarWidth(Infinity)).toBe(DEFAULT_SIDEBAR_WIDTH);
  });
});

describe("loadSidebarWidth / saveSidebarWidth", () => {
  let store: Record<string, string>;

  beforeEach(() => {
    store = {};
    (globalThis as { localStorage?: Storage }).localStorage = {
      getItem: (key: string) => (key in store ? store[key] : null),
      setItem: (key: string, value: string) => {
        store[key] = value;
      },
      removeItem: (key: string) => {
        delete store[key];
      },
      clear: () => {
        store = {};
      },
      get length() {
        return Object.keys(store).length;
      },
      key: (index: number) => Object.keys(store)[index] ?? null,
    } as Storage;
  });

  afterEach(() => {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  });

  it("falls back to the default width when nothing has been saved yet", () => {
    expect(loadSidebarWidth()).toBe(DEFAULT_SIDEBAR_WIDTH);
  });

  it("round-trips an explicitly saved width", () => {
    saveSidebarWidth(340);
    expect(loadSidebarWidth()).toBe(340);
  });

  it("clamps a saved width that falls outside the allowed range on save", () => {
    saveSidebarWidth(5000);
    expect(loadSidebarWidth()).toBe(MAX_SIDEBAR_WIDTH);
  });

  it("falls back to the default on a corrupt stored value", () => {
    store["bloop:sidebar-width"] = "not-a-number";
    expect(loadSidebarWidth()).toBe(DEFAULT_SIDEBAR_WIDTH);
  });

  it("falls back to the default when localStorage is unavailable", () => {
    delete (globalThis as { localStorage?: Storage }).localStorage;
    expect(loadSidebarWidth()).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(() => saveSidebarWidth(300)).not.toThrow();
  });
});

describe("messageMentionsUser", () => {
  it("matches a mention at the start of the text", () => {
    expect(messageMentionsUser("@john can you take a look?", "john")).toBe(true);
  });

  it("matches a mention mid-sentence preceded by whitespace", () => {
    expect(messageMentionsUser("hey @john check this out", "john")).toBe(true);
  });

  it("matches case-insensitively", () => {
    expect(messageMentionsUser("hey @John check this out", "john")).toBe(true);
    expect(messageMentionsUser("hey @john check this out", "John")).toBe(true);
  });

  it("matches when the mention is immediately followed by punctuation", () => {
    expect(messageMentionsUser("done, @john.", "john")).toBe(true);
    expect(messageMentionsUser("cc @john, @jane", "john")).toBe(true);
  });

  it("does not match a longer username that merely starts with the same text", () => {
    expect(messageMentionsUser("hey @johnsmith, got a sec?", "john")).toBe(false);
  });

  it("does not match a mid-word '@' (e.g. an email-like token)", () => {
    expect(messageMentionsUser("reach me at me@john.com", "john")).toBe(false);
  });

  it("does not match when there is no '@' mention at all", () => {
    expect(messageMentionsUser("john, can you take a look?", "john")).toBe(false);
  });

  it("returns false for null/empty text", () => {
    expect(messageMentionsUser(null, "john")).toBe(false);
    expect(messageMentionsUser(undefined, "john")).toBe(false);
    expect(messageMentionsUser("", "john")).toBe(false);
  });

  it("returns false for a blank/whitespace-only username", () => {
    expect(messageMentionsUser("hey @john", "")).toBe(false);
    expect(messageMentionsUser("hey @john", "   ")).toBe(false);
  });

  it("escapes regex-special characters in the username", () => {
    expect(messageMentionsUser("hey @john.doe check this", "john.doe")).toBe(true);
    expect(messageMentionsUser("hey @johnXdoe check this", "john.doe")).toBe(false);
  });
});

describe("loadComposerSendShortcutPreference / saveComposerSendShortcutPreference", () => {
  let store: Record<string, string>;

  beforeEach(() => {
    store = {};
    (globalThis as { localStorage?: Storage }).localStorage = {
      getItem: (key: string) => (key in store ? store[key] : null),
      setItem: (key: string, value: string) => {
        store[key] = value;
      },
      removeItem: (key: string) => {
        delete store[key];
      },
      clear: () => {
        store = {};
      },
      get length() {
        return Object.keys(store).length;
      },
      key: (index: number) => Object.keys(store)[index] ?? null,
    } as Storage;
  });

  afterEach(() => {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  });

  it("defaults to 'enter' when nothing has been saved yet", () => {
    expect(loadComposerSendShortcutPreference()).toBe("enter");
  });

  it("round-trips an explicitly saved preference", () => {
    saveComposerSendShortcutPreference("ctrl_enter");
    expect(loadComposerSendShortcutPreference()).toBe("ctrl_enter");
    saveComposerSendShortcutPreference("enter");
    expect(loadComposerSendShortcutPreference()).toBe("enter");
  });

  it("falls back to 'enter' on a corrupt stored value", () => {
    store["bloop:composer-send-shortcut"] = "not-a-valid-value";
    expect(loadComposerSendShortcutPreference()).toBe("enter");
  });

  it("falls back to 'enter' when localStorage is unavailable, and save is a no-op", () => {
    delete (globalThis as { localStorage?: Storage }).localStorage;
    expect(loadComposerSendShortcutPreference()).toBe("enter");
    expect(() => saveComposerSendShortcutPreference("ctrl_enter")).not.toThrow();
  });
});

describe("shouldSubmitComposerOnEnterKeyPress", () => {
  it("'enter' preference: sends on a bare Enter", () => {
    expect(shouldSubmitComposerOnEnterKeyPress("enter", false, false, false)).toBe(true);
  });

  it("'enter' preference: Shift+Enter inserts a newline instead of sending", () => {
    expect(shouldSubmitComposerOnEnterKeyPress("enter", true, false, false)).toBe(false);
  });

  it("'enter' preference: ignores Ctrl/Cmd, since Enter alone already sends", () => {
    expect(shouldSubmitComposerOnEnterKeyPress("enter", false, true, false)).toBe(true);
    expect(shouldSubmitComposerOnEnterKeyPress("enter", false, false, true)).toBe(true);
  });

  it("'ctrl_enter' preference: a bare Enter inserts a newline instead of sending", () => {
    expect(shouldSubmitComposerOnEnterKeyPress("ctrl_enter", false, false, false)).toBe(false);
  });

  it("'ctrl_enter' preference: Shift+Enter (no Ctrl/Cmd) still inserts a newline", () => {
    expect(shouldSubmitComposerOnEnterKeyPress("ctrl_enter", true, false, false)).toBe(false);
  });

  it("'ctrl_enter' preference: Ctrl+Enter sends", () => {
    expect(shouldSubmitComposerOnEnterKeyPress("ctrl_enter", false, true, false)).toBe(true);
  });

  it("'ctrl_enter' preference: Cmd+Enter (metaKey) sends too, for macOS", () => {
    expect(shouldSubmitComposerOnEnterKeyPress("ctrl_enter", false, false, true)).toBe(true);
  });

  it("'ctrl_enter' preference: Ctrl+Shift+Enter still sends (Shift doesn't override Ctrl)", () => {
    expect(shouldSubmitComposerOnEnterKeyPress("ctrl_enter", true, true, false)).toBe(true);
  });
});

describe("hasMoreOlderMessages", () => {
  it("returns true when the fetched page is exactly as full as requested", () => {
    expect(hasMoreOlderMessages(50, 50)).toBe(true);
  });

  it("returns true when the fetched page somehow exceeds the limit", () => {
    expect(hasMoreOlderMessages(51, 50)).toBe(true);
  });

  it("returns false when the fetched page came back short (the start of history)", () => {
    expect(hasMoreOlderMessages(12, 50)).toBe(false);
  });

  it("returns false for an empty page", () => {
    expect(hasMoreOlderMessages(0, 50)).toBe(false);
  });
});

describe("mergeOlderMessages", () => {
  it("prepends a fresh older page ahead of the already-loaded messages", () => {
    const existing = [makeMsg({ id: "m3" }), makeMsg({ id: "m4" })];
    const older = [makeMsg({ id: "m1" }), makeMsg({ id: "m2" })];
    expect(mergeOlderMessages(existing, older).map((m) => m.id)).toEqual([
      "m1",
      "m2",
      "m3",
      "m4",
    ]);
  });

  it("de-duplicates any older message that overlaps the existing boundary", () => {
    const existing = [makeMsg({ id: "m2" }), makeMsg({ id: "m3" })];
    // The server's `before` cursor boundary message (m2) comes back again.
    const older = [makeMsg({ id: "m1" }), makeMsg({ id: "m2" })];
    expect(mergeOlderMessages(existing, older).map((m) => m.id)).toEqual([
      "m1",
      "m2",
      "m3",
    ]);
  });

  it("returns the same array reference when the older page has nothing new", () => {
    const existing = [makeMsg({ id: "m1" }), makeMsg({ id: "m2" })];
    const older = [makeMsg({ id: "m1" })];
    expect(mergeOlderMessages(existing, older)).toBe(existing);
  });

  it("returns the same array reference for an empty older page", () => {
    const existing = [makeMsg({ id: "m1" })];
    expect(mergeOlderMessages(existing, [])).toBe(existing);
  });
});

describe("clampLightboxZoom", () => {
  it("passes through a value already within range", () => {
    expect(clampLightboxZoom(2)).toBe(2);
  });

  it("clamps below the minimum up to MIN_LIGHTBOX_ZOOM", () => {
    expect(clampLightboxZoom(0.5)).toBe(MIN_LIGHTBOX_ZOOM);
    expect(clampLightboxZoom(-3)).toBe(MIN_LIGHTBOX_ZOOM);
  });

  it("clamps above the maximum down to MAX_LIGHTBOX_ZOOM", () => {
    expect(clampLightboxZoom(99)).toBe(MAX_LIGHTBOX_ZOOM);
  });

  it("falls back to MIN_LIGHTBOX_ZOOM for non-finite input", () => {
    expect(clampLightboxZoom(NaN)).toBe(MIN_LIGHTBOX_ZOOM);
    expect(clampLightboxZoom(Infinity)).toBe(MIN_LIGHTBOX_ZOOM);
  });
});

describe("stepLightboxZoom", () => {
  it("increases zoom by one step", () => {
    expect(stepLightboxZoom(1, 1)).toBeCloseTo(1.25);
  });

  it("decreases zoom by one step", () => {
    expect(stepLightboxZoom(2, -1)).toBeCloseTo(1.75);
  });

  it("clamps at MAX_LIGHTBOX_ZOOM when stepping up past it", () => {
    expect(stepLightboxZoom(MAX_LIGHTBOX_ZOOM, 1)).toBe(MAX_LIGHTBOX_ZOOM);
  });

  it("clamps at MIN_LIGHTBOX_ZOOM when stepping down past it", () => {
    expect(stepLightboxZoom(MIN_LIGHTBOX_ZOOM, -1)).toBe(MIN_LIGHTBOX_ZOOM);
  });
});

describe("zoomFromWheelDelta", () => {
  it("zooms in on a negative deltaY (scroll up)", () => {
    expect(zoomFromWheelDelta(1, -100)).toBeGreaterThan(1);
  });

  it("zooms out on a positive deltaY (scroll down)", () => {
    expect(zoomFromWheelDelta(2, 100)).toBeLessThan(2);
  });

  it("never scrolls below MIN_LIGHTBOX_ZOOM", () => {
    expect(zoomFromWheelDelta(MIN_LIGHTBOX_ZOOM, 10000)).toBe(MIN_LIGHTBOX_ZOOM);
  });

  it("never scrolls above MAX_LIGHTBOX_ZOOM", () => {
    expect(zoomFromWheelDelta(MAX_LIGHTBOX_ZOOM, -10000)).toBe(MAX_LIGHTBOX_ZOOM);
  });
});

describe("toggleDoubleClickZoom", () => {
  it("zooms in to 2x from the fit size", () => {
    expect(toggleDoubleClickZoom(MIN_LIGHTBOX_ZOOM)).toBe(2);
  });

  it("resets to MIN_LIGHTBOX_ZOOM from any zoomed-in level", () => {
    expect(toggleDoubleClickZoom(2)).toBe(MIN_LIGHTBOX_ZOOM);
    expect(toggleDoubleClickZoom(MAX_LIGHTBOX_ZOOM)).toBe(MIN_LIGHTBOX_ZOOM);
  });
});

describe("clampAppZoomLevel", () => {
  it("passes through a value already within range", () => {
    expect(clampAppZoomLevel(120)).toBe(120);
  });

  it("clamps below the minimum up to MIN_APP_ZOOM", () => {
    expect(clampAppZoomLevel(10)).toBe(MIN_APP_ZOOM);
    expect(clampAppZoomLevel(-50)).toBe(MIN_APP_ZOOM);
  });

  it("clamps above the maximum down to MAX_APP_ZOOM", () => {
    expect(clampAppZoomLevel(9999)).toBe(MAX_APP_ZOOM);
  });

  it("rounds a fractional percentage to a whole number", () => {
    expect(clampAppZoomLevel(110.6)).toBe(111);
  });

  it("falls back to the default for non-finite input", () => {
    expect(clampAppZoomLevel(NaN)).toBe(DEFAULT_APP_ZOOM);
    expect(clampAppZoomLevel(Infinity)).toBe(DEFAULT_APP_ZOOM);
  });
});

describe("stepAppZoomLevel", () => {
  it("steps up by one increment", () => {
    expect(stepAppZoomLevel(100, 1)).toBe(110);
  });

  it("steps down by one increment", () => {
    expect(stepAppZoomLevel(100, -1)).toBe(90);
  });

  it("clamps at MAX_APP_ZOOM when stepping up past it", () => {
    expect(stepAppZoomLevel(MAX_APP_ZOOM, 1)).toBe(MAX_APP_ZOOM);
  });

  it("clamps at MIN_APP_ZOOM when stepping down past it", () => {
    expect(stepAppZoomLevel(MIN_APP_ZOOM, -1)).toBe(MIN_APP_ZOOM);
  });
});

describe("resolveAppZoomShortcutAction", () => {
  it("returns null when Ctrl/Cmd is not held", () => {
    expect(resolveAppZoomShortcutAction("=", false)).toBeNull();
    expect(resolveAppZoomShortcutAction("-", false)).toBeNull();
    expect(resolveAppZoomShortcutAction("0", false)).toBeNull();
  });

  it("returns zoom_in for Ctrl/Cmd + = or +", () => {
    expect(resolveAppZoomShortcutAction("=", true)).toBe("zoom_in");
    expect(resolveAppZoomShortcutAction("+", true)).toBe("zoom_in");
  });

  it("returns zoom_out for Ctrl/Cmd + - or _", () => {
    expect(resolveAppZoomShortcutAction("-", true)).toBe("zoom_out");
    expect(resolveAppZoomShortcutAction("_", true)).toBe("zoom_out");
  });

  it("returns reset for Ctrl/Cmd + 0", () => {
    expect(resolveAppZoomShortcutAction("0", true)).toBe("reset");
  });

  it("returns null for an unrelated key even with Ctrl/Cmd held", () => {
    expect(resolveAppZoomShortcutAction("k", true)).toBeNull();
  });
});

describe("loadAppZoomPreference / saveAppZoomPreference", () => {
  let store: Record<string, string>;

  beforeEach(() => {
    store = {};
    (globalThis as { localStorage?: Storage }).localStorage = {
      getItem: (key: string) => (key in store ? store[key] : null),
      setItem: (key: string, value: string) => {
        store[key] = value;
      },
      removeItem: (key: string) => {
        delete store[key];
      },
      clear: () => {
        store = {};
      },
      get length() {
        return Object.keys(store).length;
      },
      key: (index: number) => Object.keys(store)[index] ?? null,
    } as Storage;
  });

  afterEach(() => {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  });

  it("defaults to DEFAULT_APP_ZOOM when nothing is stored", () => {
    expect(loadAppZoomPreference()).toBe(DEFAULT_APP_ZOOM);
  });

  it("round-trips a saved zoom level", () => {
    saveAppZoomPreference(130);
    expect(loadAppZoomPreference()).toBe(130);
  });

  it("clamps a corrupt/out-of-range stored value on load", () => {
    store["bloop:app-zoom-level"] = "999";
    expect(loadAppZoomPreference()).toBe(MAX_APP_ZOOM);
  });

  it("falls back to the default for a non-numeric stored value", () => {
    store["bloop:app-zoom-level"] = "not-a-number";
    expect(loadAppZoomPreference()).toBe(DEFAULT_APP_ZOOM);
  });
});

describe("resolveComposerFormatShortcut", () => {
  it("returns null when Ctrl/Cmd is not held", () => {
    expect(resolveComposerFormatShortcut("b", false, false)).toBeNull();
    expect(resolveComposerFormatShortcut("i", false, false)).toBeNull();
    expect(resolveComposerFormatShortcut("x", false, true)).toBeNull();
  });

  it("returns bold for Ctrl/Cmd + b (case-insensitive, no shift)", () => {
    expect(resolveComposerFormatShortcut("b", true, false)).toBe("bold");
    expect(resolveComposerFormatShortcut("B", true, false)).toBe("bold");
  });

  it("returns italic for Ctrl/Cmd + i (no shift)", () => {
    expect(resolveComposerFormatShortcut("i", true, false)).toBe("italic");
  });

  it("returns strikethrough for Ctrl/Cmd + Shift + x", () => {
    expect(resolveComposerFormatShortcut("x", true, true)).toBe("strikethrough");
  });

  it("returns null for bold/italic combos with Shift also held", () => {
    expect(resolveComposerFormatShortcut("b", true, true)).toBeNull();
    expect(resolveComposerFormatShortcut("i", true, true)).toBeNull();
  });

  it("returns null for strikethrough's combo without Shift", () => {
    expect(resolveComposerFormatShortcut("x", true, false)).toBeNull();
  });

  it("returns null for an unrelated key even with Ctrl/Cmd held", () => {
    expect(resolveComposerFormatShortcut("k", true, false)).toBeNull();
  });
});

describe("toggleInlineFormatMarker", () => {
  it("wraps a selection in the marker", () => {
    const result = toggleInlineFormatMarker("hello world", 0, 5, INLINE_FORMAT_MARKERS.bold);
    expect(result.text).toBe("**hello** world");
    expect(result.selectionStart).toBe(2);
    expect(result.selectionEnd).toBe(7);
  });

  it("wraps a mid-string selection without disturbing the rest of the text", () => {
    const result = toggleInlineFormatMarker("hello world", 6, 11, INLINE_FORMAT_MARKERS.italic);
    expect(result.text).toBe("hello *world*");
    expect(result.selectionStart).toBe(7);
    expect(result.selectionEnd).toBe(12);
  });

  it("un-wraps a selection already wrapped by that exact marker (toggle off)", () => {
    const result = toggleInlineFormatMarker("**hello** world", 2, 7, INLINE_FORMAT_MARKERS.bold);
    expect(result.text).toBe("hello world");
    expect(result.selectionStart).toBe(0);
    expect(result.selectionEnd).toBe(5);
  });

  it("re-wraps on a third toggle (toggle on, off, on)", () => {
    const first = toggleInlineFormatMarker("hello", 0, 5, INLINE_FORMAT_MARKERS.strikethrough);
    expect(first.text).toBe("~~hello~~");
    const second = toggleInlineFormatMarker(
      first.text,
      first.selectionStart,
      first.selectionEnd,
      INLINE_FORMAT_MARKERS.strikethrough
    );
    expect(second.text).toBe("hello");
    const third = toggleInlineFormatMarker(
      second.text,
      second.selectionStart,
      second.selectionEnd,
      INLINE_FORMAT_MARKERS.strikethrough
    );
    expect(third.text).toBe("~~hello~~");
  });

  it("inserts an empty marker pair with the caret in between when there's no selection", () => {
    const result = toggleInlineFormatMarker("hello ", 6, 6, INLINE_FORMAT_MARKERS.bold);
    expect(result.text).toBe("hello ****");
    expect(result.selectionStart).toBe(8);
    expect(result.selectionEnd).toBe(8);
  });

  it("swaps an out-of-order selection range", () => {
    const result = toggleInlineFormatMarker("hello world", 5, 0, INLINE_FORMAT_MARKERS.bold);
    expect(result.text).toBe("**hello** world");
  });

  it("does not falsely detect an already-wrapped selection near the start of the text", () => {
    const result = toggleInlineFormatMarker("hi", 0, 2, INLINE_FORMAT_MARKERS.bold);
    expect(result.text).toBe("**hi**");
  });
});

describe("sortContactsForSidebar", () => {
  const makeContact = (overrides: Partial<ContactDto> = {}): ContactDto => ({
    id: "u1",
    username: "alice",
    display_name: "Alice",
    avatar_url: null,
    is_online: false,
    availability: "offline",
    status_note: null,
    ...overrides,
  });

  it("handles an empty array", () => {
    expect(sortContactsForSidebar([], new Set())).toEqual([]);
  });

  it("places online contacts (via is_online or onlineUserIds) before offline contacts", () => {
    const offline = makeContact({ id: "u1", display_name: "Aaron", is_online: false });
    const onlineProp = makeContact({ id: "u2", display_name: "Zack", is_online: true });
    const onlineSet = makeContact({ id: "u3", display_name: "Maya", is_online: false });

    const sorted = sortContactsForSidebar([offline, onlineProp, onlineSet], new Set(["u3"]));
    expect(sorted.map((c) => c.id)).toEqual(["u3", "u2", "u1"]);
  });

  it("sorts case-insensitively by display_name within each group, tie-breaking by username then id", () => {
    const b = makeContact({ id: "u2", username: "b_user", display_name: "bob", is_online: true });
    const a1 = makeContact({ id: "u3", username: "alice_b", display_name: "Alice", is_online: true });
    const a2 = makeContact({ id: "u1", username: "Alice_a", display_name: "alice", is_online: true });
    const same1 = makeContact({ id: "u5", username: "same", display_name: "Carol", is_online: false });
    const same2 = makeContact({ id: "u4", username: "same", display_name: "carol", is_online: false });

    const sorted = sortContactsForSidebar([same1, b, a1, same2, a2], new Set());
    expect(sorted.map((c) => c.id)).toEqual(["u1", "u3", "u2", "u4", "u5"]);
  });

  it("never mutates the input array", () => {
    const input = [
      makeContact({ id: "u1", display_name: "Zed", is_online: false }),
      makeContact({ id: "u2", display_name: "Amy", is_online: true }),
    ];
    const snapshot = [...input];
    const sorted = sortContactsForSidebar(input, new Set());
    expect(sorted).not.toBe(input);
    expect(input).toEqual(snapshot);
  });
});

describe("createUserIdListStorage", () => {
  it("toggles IDs immutably and handles missing localStorage gracefully", () => {
    const store = createUserIdListStorage("test:list:");
    const added = store.toggle([], "c1");
    expect(added).toEqual(["c1"]);
    expect(store.toggle(added, "c1")).toEqual([]);
    expect(store.load("user-1")).toEqual([]);
  });
});

describe("applyMessageUpsertToConversations", () => {
  it("updates preview, unread_count, and sort order incrementally without full reload", () => {
    const c1 = makeConv({
      id: "c1",
      latest_preview: "old 1",
      latest_timestamp: "2026-11-20T08:00:00Z",
      updated_at: "2026-11-20T08:00:00Z",
      unread_count: 0,
    });
    const c2 = makeConv({
      id: "c2",
      latest_preview: "old 2",
      latest_timestamp: "2026-11-20T09:00:00Z",
      updated_at: "2026-11-20T09:00:00Z",
      unread_count: 0,
    });
    const incoming = makeMsg({
      id: "m-new",
      conversation_id: "c1",
      sender_id: "u2",
      text: "Incoming msg",
      created_at: "2026-11-20T10:00:00Z",
    });

    const { next, found } = applyMessageUpsertToConversations(
      [c2, c1],
      incoming,
      "u1",
      "c2"
    );
    expect(found).toBe(true);
    expect(next.map((c) => c.id)).toEqual(["c1", "c2"]);
    expect(next[0].latest_preview).toBe("Incoming msg");
    expect(next[0].unread_count).toBe(1);

    const unknown = applyMessageUpsertToConversations(
      [c2, c1],
      makeMsg({ conversation_id: "c-unknown" }),
      "u1",
      null
    );
    expect(unknown.found).toBe(false);
  });
});

describe("optimistic text send helpers & cached formatters", () => {
  it("appends, reconciles, dedupes on realtime race, and rolls back optimistic messages", () => {
    const alice = {
      id: "u1",
      username: "alice",
      display_name: "Alice",
      avatar_url: null,
      identity_fingerprint: "fp",
    };
    const parent = makeMsg({ id: "m-parent", text: "Original" });
    const optimistic = createOptimisticMessage({
      conversationId: "c1",
      user: alice,
      text: "Hello optimistic",
      epoch: 2,
      replyingTo: parent,
      clientId: "optimistic-1",
    });

    expect(optimistic.id).toBe("optimistic-1");
    expect(optimistic.pending).toBe(true);
    expect(optimistic.status).toBe("verified");
    expect(optimistic.reply_to?.message_id).toBe("m-parent");
    expect(optimistic.reply_to?.text).toBe("Original");

    const listWithPending = [parent, optimistic];
    const confirmed = makeMsg({
      id: "m-real",
      text: "Hello optimistic",
      epoch: 2,
      reply_to: optimistic.reply_to,
    });

    // Normal reconcile swaps optimistic ID for confirmed message
    const reconciled = reconcileOptimisticMessage(listWithPending, "optimistic-1", confirmed);
    expect(reconciled.map((m) => m.id)).toEqual(["m-parent", "m-real"]);
    expect(reconciled[1].pending).toBeUndefined();

    // Realtime arrival before IPC resolve: both m-real and optimistic-1 present -> dedupes cleanly
    const raced = reconcileOptimisticMessage(
      [parent, optimistic, confirmed],
      "optimistic-1",
      confirmed
    );
    expect(raced.map((m) => m.id)).toEqual(["m-parent", "m-real"]);

    // Failure rollback removes only optimistic bubble
    const rolledBack = removeOptimisticMessage(listWithPending, "optimistic-1");
    expect(rolledBack.map((m) => m.id)).toEqual(["m-parent"]);
  });

  it("formats timestamps and mentions accurately across repeated calls", () => {
    const now = new Date("2026-11-20T15:00:00Z");
    const sameDay = formatMessageTimestamp("2026-11-20T09:05:00Z", now, true);
    expect(sameDay.dateLabel).toBeNull();
    expect(sameDay.timeLabel).toMatch(/\d{2}:\d{2}/);

    const sameYear = formatMessageTimestamp("2026-10-05T09:05:00Z", now, false);
    expect(sameYear.dateLabel).toBeTruthy();

    const priorYear = formatMessageTimestamp("2025-10-05T09:05:00Z", now, false);
    expect(priorYear.dateLabel).toContain("2025");

    expect(formatFullMessageTimestamp("2026-11-20T09:05:00Z", true)).toContain("at");
    expect(messageMentionsUser("hey @Alice check this", "alice")).toBe(true);
    expect(messageMentionsUser("hey @alice_2 check this", "alice")).toBe(false);
  });
});

describe("applyMessageUpsertToConversations unread accuracy", () => {
  it("does not increment unread on edits, pin updates, or duplicate IDs, and updates latest_preview on latest edit", () => {
    const conv = makeConv({
      id: "c1",
      latest_preview: "Initial text",
      latest_timestamp: "2026-11-20T10:00:00Z",
      updated_at: "2026-11-20T10:00:00Z",
      unread_count: 1,
    });
    const counted = new Set<string>(["m1"]);

    // Edit of latest message: preview updates, unread stays 1
    const edited = makeMsg({
      id: "m1",
      conversation_id: "c1",
      sender_id: "u2",
      text: "Edited latest",
      is_edited: true,
      created_at: "2026-11-20T10:00:00Z",
    });
    const afterEdit = applyMessageUpsertToConversations([conv], edited, "u1", "c2", counted);
    expect(afterEdit.found).toBe(true);
    expect(afterEdit.incrementedUnread).toBe(false);
    expect(afterEdit.next[0].unread_count).toBe(1);
    expect(afterEdit.next[0].latest_preview).toBe("Edited latest");

    // Pin update on existing message (same timestamp): unread stays 1
    const pinned = makeMsg({
      id: "m1",
      conversation_id: "c1",
      sender_id: "u2",
      text: "Edited latest",
      is_pinned: true,
      created_at: "2026-11-20T10:00:00Z",
    });
    const afterPin = applyMessageUpsertToConversations(afterEdit.next, pinned, "u1", "c2", counted);
    expect(afterPin.incrementedUnread).toBe(false);
    expect(afterPin.next[0].unread_count).toBe(1);

    // Strictly newer message increments once, and repeat with counted Set stays at 2
    const newer = makeMsg({
      id: "m2",
      conversation_id: "c1",
      sender_id: "u2",
      text: "Brand new",
      created_at: "2026-11-20T10:05:00Z",
    });
    const afterNew = applyMessageUpsertToConversations(afterPin.next, newer, "u1", "c2", counted);
    expect(afterNew.incrementedUnread).toBe(true);
    expect(afterNew.next[0].unread_count).toBe(2);
    counted.add("m2");

    const afterDup = applyMessageUpsertToConversations(afterNew.next, newer, "u1", "c2", counted);
    expect(afterDup.incrementedUnread).toBe(false);
    expect(afterDup.next[0].unread_count).toBe(2);

    // Unknown conversation returns found: false
    const unknown = applyMessageUpsertToConversations(
      afterDup.next,
      makeMsg({ id: "m3", conversation_id: "c-missing" }),
      "u1",
      "c2",
      counted
    );
    expect(unknown.found).toBe(false);
    expect(unknown.incrementedUnread).toBe(false);
  });
});

describe("buildTimelineItems", () => {
  it("groups consecutive verified same-sender messages within 120s in the same epoch", () => {
    const m1 = makeMsg({ id: "m1", created_at: "2026-11-20T00:00:00.000Z" });
    const m2 = makeMsg({ id: "m2", created_at: "2026-11-20T00:01:59.000Z" });
    const m3 = makeMsg({ id: "m3", created_at: "2026-11-20T00:04:01.000Z" });

    const items = buildTimelineItems([m1, m2, m3]);
    const msgItems = items.filter((i) => i.kind === "message");

    expect(msgItems).toHaveLength(3);
    expect(msgItems[0]).toMatchObject({ kind: "message", isGroupedWithPrev: false });
    expect(msgItems[1]).toMatchObject({ kind: "message", isGroupedWithPrev: true });
    expect(msgItems[2]).toMatchObject({ kind: "message", isGroupedWithPrev: false });
  });

  it("emits zero epoch dividers and breaks bubble grouping across epochs", () => {
    const m1 = makeMsg({ id: "m1", epoch: 1, created_at: "2026-11-20T00:00:00.000Z" });
    const m2 = makeMsg({ id: "m2", epoch: 2, created_at: "2026-11-20T00:00:10.000Z" });

    const items = buildTimelineItems([m1, m2]);
    const msgItems = items.filter((i) => i.kind === "message");

    expect(items.filter((i) => i.kind !== "message" && i.kind !== "date_divider")).toHaveLength(0);
    expect(msgItems).toHaveLength(2);
    expect(msgItems[0]).toMatchObject({ kind: "message", isGroupedWithPrev: false, isGroupedWithNext: false });
    expect(msgItems[1]).toMatchObject({ kind: "message", isGroupedWithPrev: false, isGroupedWithNext: false });
  });

  it("never groups verification_failed or removed messages", () => {
    const m1 = makeMessageCompat({ id: "m1", created_at: "2026-11-20T00:00:00.000Z" });
    const mFailed = makeMessageCompat({
      id: "m2",
      status: "verification_failed",
      text: null,
      created_at: "2026-11-20T00:00:10.000Z",
    });
    const mAfterFailed = makeMessageCompat({ id: "m3", created_at: "2026-11-20T00:00:20.000Z" });
    const mRemoved = makeMessageCompat({
      id: "m4",
      is_removed: true,
      status: "removed",
      text: null,
      created_at: "2026-11-20T00:00:30.000Z",
    });

    const items = buildTimelineItems([m1, mFailed, mAfterFailed, mRemoved]);
    const msgItems = items.filter((i) => i.kind === "message");

    expect(msgItems.every((item) => item.kind === "message" && !item.isGroupedWithPrev)).toBe(true);
  });
});

function makeMessageCompat(overrides: Partial<MessageDto> = {}): MessageDto {
  return makeMsg({ conversation_id: "conv-1", sender_id: "user-a", ...overrides });
}

describe("upsertMessageWithReplySync deduplication", () => {
  it("deduplicates when realtime:message_upsert and messageSend return the same id", () => {
    const sent = makeMsg({ id: "msg-dup", text: "Test 3" });
    const afterRealtime = upsertMessageWithReplySync([], sent);
    const afterSendResolve = upsertMessageWithReplySync(afterRealtime, sent);

    expect(afterSendResolve).toHaveLength(1);
    expect(afterSendResolve[0].id).toBe("msg-dup");
  });
});

describe("validateAttachmentPath", () => {
  it("accepts allowed image and video extensions case-insensitively", () => {
    expect(validateAttachmentPath("C:\\Users\\alice\\Pictures\\photo.PNG")).toEqual({
      ok: true,
      fileName: "photo.PNG",
      previewKind: "image",
    });
    expect(validateAttachmentPath("/tmp/clip.WebM")).toEqual({
      ok: true,
      fileName: "clip.WebM",
      previewKind: "video",
    });
  });

  it("accepts general file extensions as file previewKind and formats sizes", () => {
    expect(validateAttachmentPath("C:\\Users\\alice\\report.pdf")).toEqual({
      ok: true,
      fileName: "report.pdf",
      previewKind: "file",
    });
    expect(validateAttachmentPath("C:\\Users\\alice\\payload.exe")).toEqual({
      ok: true,
      fileName: "payload.exe",
      previewKind: "file",
    });
    expect(formatAttachmentSize(512)).toBe("512 B");
    expect(formatAttachmentSize(2048)).toBe("2.0 KB");
    expect(formatAttachmentSize(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(getAttachmentExtensionBadge("archive.zip")).toBe("ZIP");
    expect(getAttachmentExtensionBadge("README")).toBe("FILE");
  });
});

describe("validateAvatarPath", () => {
  it("accepts png/jpg/jpeg/webp and rejects other extensions", () => {
    expect(validateAvatarPath("C:\\avatars\\me.JPEG")).toEqual({ ok: true });
    expect(validateAvatarPath("C:\\avatars\\anim.gif")).toEqual({
      ok: false,
      error: "Avatar must be PNG, JPEG, or WEBP.",
    });
  });
});

describe("getTimelineScrollBehavior", () => {
  it("uses auto on initial conversation load and smooth on incremental messages", () => {
    expect(getTimelineScrollBehavior(0, 50)).toBe("auto");
    expect(getTimelineScrollBehavior(50, 51)).toBe("smooth");
    expect(getTimelineScrollBehavior(0, 0)).toBe("smooth");
  });
});

describe("buildTimelineItems date dividers & burst grouping", () => {
  it("inserts calendar date dividers and anchors isGroupedWithNext at burst end", () => {
    const refNow = new Date("2026-11-26T18:00:00");
    const items = buildTimelineItems(
      [
        makeMsg({ id: "m1", created_at: "2026-11-25T10:00:00" }),
        makeMsg({ id: "m2", created_at: "2026-11-26T10:00:00" }),
        makeMsg({ id: "m3", created_at: "2026-11-26T10:01:00" }),
      ],
      null,
      refNow
    );
    expect(items.map((i) => i.kind)).toEqual([
      "date_divider",
      "message",
      "date_divider",
      "message",
      "message",
    ]);
    expect((items[0] as { label: string }).label).toBe("Yesterday");
    expect((items[2] as { label: string }).label).toBe("Today");
    expect((items[3] as { isGroupedWithPrev: boolean; isGroupedWithNext: boolean }).isGroupedWithPrev).toBe(false);
    expect((items[3] as { isGroupedWithPrev: boolean; isGroupedWithNext: boolean }).isGroupedWithNext).toBe(true);
    expect((items[4] as { isGroupedWithPrev: boolean; isGroupedWithNext: boolean }).isGroupedWithPrev).toBe(true);
    expect((items[4] as { isGroupedWithPrev: boolean; isGroupedWithNext: boolean }).isGroupedWithNext).toBe(false);
  });
});

describe("reconcileMutedConversationIds", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    (globalThis as { localStorage?: Storage }).localStorage = {
      get length() {
        return store.size;
      },
      clear: () => store.clear(),
      getItem: (k: string) => store.get(k) ?? null,
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      removeItem: (k: string) => {
        store.delete(k);
      },
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
  });

  afterEach(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  it("persists non-empty Rust muted list to localStorage without redundant sync", () => {
    const res = reconcileMutedConversationIds("u1", ["c1", "c2"]);
    expect(res).toEqual({ mutedIds: ["c1", "c2"], needsRustSync: false });
    expect(loadMutedConversationIds("u1")).toEqual(["c1", "c2"]);
  });

  it("falls back to localStorage and flags Rust sync when Rust muted list is empty", () => {
    saveMutedConversationIds("u1", ["c3"]);
    const res = reconcileMutedConversationIds("u1", []);
    expect(res).toEqual({ mutedIds: ["c3"], needsRustSync: true });
  });

  it("returns empty with no sync needed when both Rust and localStorage are empty", () => {
    const res = reconcileMutedConversationIds("u1", []);
    expect(res).toEqual({ mutedIds: [], needsRustSync: false });
  });
});

describe("shouldShowMessageNotificationToast with alertMode", () => {
  const baseMsg = {
    id: "m1",
    conversation_id: "c2",
    sender_id: "u2",
    sender_username: "bob",
    sender_display_name: "Bob",
    sender_avatar_url: null,
    epoch: 1,
    status: "verified" as const,
    text: "hello team",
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
    created_at: "2026-11-27T00:00:00Z",
    seen_by: [],
    reactions: [],
    poll: null,
  };

  it("gates mentions_only to @mentions and direct replies to self", () => {
    expect(shouldShowMessageNotificationToast(baseMsg, "u1", "c1", [], "mentions_only", "alice")).toBe(false);
    expect(
      shouldShowMessageNotificationToast(
        { ...baseMsg, text: "ping @Alice!" },
        "u1",
        "c1",
        [],
        "mentions_only",
        "alice"
      )
    ).toBe(true);
    expect(
      shouldShowMessageNotificationToast(
        {
          ...baseMsg,
          reply_to: {
            message_id: "m0",
            sender_id: "u1",
            sender_display_name: "Alice",
            status: "verified" as const,
            text: "hi",
            has_attachment: false,
            attachment_mime: null,
            is_edited: false,
          },
        },
        "u1",
        "c1",
        [],
        "mentions_only",
        "alice"
      )
    ).toBe(true);
    expect(shouldShowMessageNotificationToast(baseMsg, "u1", "c1", [], "muted", "alice")).toBe(false);
    expect(shouldShowMessageNotificationToast(baseMsg, "u1", "c1", [], "all", "alice")).toBe(true);
  });
});

describe("per-user conversation alert mode persistence", () => {
  let store: Record<string, string>;

  beforeEach(() => {
    store = {};
    (globalThis as { localStorage?: Storage }).localStorage = {
      getItem: (key: string) => (key in store ? store[key] : null),
      setItem: (key: string, value: string) => {
        store[key] = value;
      },
      removeItem: (key: string) => {
        delete store[key];
      },
      clear: () => {
        store = {};
      },
      get length() {
        return Object.keys(store).length;
      },
      key: (index: number) => Object.keys(store)[index] ?? null,
    } as Storage;
  });

  afterEach(() => {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  });

  it("persists mentions_only per user ID across sign-out and sign-in", () => {
    saveConversationAlertModes("u1", { c1: "mentions_only", c2: "muted" });
    saveConversationAlertModes("u2", { c1: "all" });

    expect(loadConversationAlertModes("u1")).toEqual({
      c1: "mentions_only",
      c2: "muted",
    });
    expect(loadConversationAlertModes("u2")).toEqual({ c1: "all" });

    const rec = reconcileConversationAlertModes("u1", {});
    expect(rec.alertModes).toEqual({ c1: "mentions_only", c2: "muted" });
    expect(rec.needsRustSync).toBe(true);

    const recFromRust = reconcileConversationAlertModes("u1", {
      c1: "mentions_only",
      c2: "muted",
    });
    expect(recFromRust.alertModes).toEqual({ c1: "mentions_only", c2: "muted" });
    expect(recFromRust.needsRustSync).toBe(false);
  });

  it("suppresses toast notifications when myAvailability is dnd", async () => {
    const { shouldShowMessageNotificationToast, getPresenceMeta } = await import("./ui-polish");
    const msg = makeMsg({ id: "m-dnd", sender_id: "u2", conversation_id: "c2", text: "ping @alice" });
    expect(
      shouldShowMessageNotificationToast(msg, "u1", "c1", [], "all", "alice", "dnd")
    ).toBe(false);
    expect(
      shouldShowMessageNotificationToast(msg, "u1", "c1", [], "all", "alice", "available")
    ).toBe(true);
    expect(getPresenceMeta("offline").label).toBe("Offline");
    expect(getPresenceMeta("dnd").label).toBe("Do Not Disturb");
  });

  it("searches offline emoji catalog and formats reaction tooltips with You first", async () => {
    const { searchEmojiCatalog } = await import("./emoji-catalog");
    const { formatReactionTooltip } = await import("./reactions");

    const rockets = searchEmojiCatalog("rocket");
    expect(rockets.some((e) => e.emoji === "🚀")).toBe(true);
    const hearts = searchEmojiCatalog("heart", "Hearts & Symbols");
    expect(hearts.length).toBeGreaterThan(5);
    expect(hearts.every((e) => e.category === "Hearts & Symbols")).toBe(true);

    expect(
      formatReactionTooltip(
        [
          { user_id: "u2", display_name: "Bob" },
          { user_id: "u1", display_name: "Alice" },
          { user_id: "u3", display_name: "Carol" },
        ],
        "u1"
      )
    ).toBe("You, Bob, Carol");
  });

  it("filters conversations by All, Unread, Groups, Archived and formats timed mutes", async () => {
    const {
      buildTimedMuteEntry,
      filterConversationsByTab,
      formatTimedMuteRemaining,
    } = await import("./conversations");
    const c1 = makeConv({ id: "c1", is_group: false, unread_count: 2 });
    const c2 = makeConv({ id: "c2", is_group: true, unread_count: 0 });
    const c3 = makeConv({ id: "c3", is_group: true, unread_count: 1 });
    const all = [c1, c2, c3];
    const archived = ["c3"];

    expect(filterConversationsByTab(all, "all", archived, []).map((c) => c.id)).toEqual(["c1", "c2"]);
    expect(filterConversationsByTab(all, "unread", archived, []).map((c) => c.id)).toEqual(["c1"]);
    expect(filterConversationsByTab(all, "groups", archived, []).map((c) => c.id)).toEqual(["c2"]);
    expect(filterConversationsByTab(all, "archived", archived, []).map((c) => c.id)).toEqual(["c3"]);

    const now = new Date("2026-11-30T12:00:00Z");
    const mute = buildTimedMuteEntry(8, "mentions_only", now);
    expect(mute.previous_mode).toBe("mentions_only");
    expect(formatTimedMuteRemaining(mute.muted_until, now)).toBe("8h");
  });

  it("defaults launch_at_startup to false in DesktopPreferencesDto", () => {
    const prefs: import("./types").DesktopPreferencesDto = {
      notification_privacy: "sealed",
      close_to_tray: true,
      lock_on_windows_lock: true,
      idle_lock_minutes: 15,
      notification_sound_enabled: true,
      launch_at_startup: false,
      send_read_receipts: true,
      show_typing_indicators: true,
    };
    expect(prefs.launch_at_startup).toBe(false);
    expect(prefs.send_read_receipts).toBe(true);
    expect(prefs.show_typing_indicators).toBe(true);
    expect(prefs.taskbar_badge_style).toBeUndefined();
  });

  it("resolves message delivery states (queued | sending | failed | sent | seen | null)", () => {
    expect(resolveMessageDeliveryState(makeMsg({ outboxStatus: "queued" }), true)).toBe("queued");
    expect(resolveMessageDeliveryState(makeMsg({ outboxStatus: "sending" }), true)).toBe("sending");
    expect(resolveMessageDeliveryState(makeMsg({ outboxStatus: "failed" }), true)).toBe("failed");
    expect(resolveMessageDeliveryState(makeMsg({ pending: true }), true)).toBe("sending");
    expect(resolveMessageDeliveryState(makeMsg({ seen_by: [] }), true)).toBe("sent");
    expect(
      resolveMessageDeliveryState(
        makeMsg({
          seen_by: [
            {
              user_id: "u2",
              username: "bob",
              display_name: "Bob",
              avatar_url: null,
              seen_at: "2026-11-30T12:01:00Z",
            },
          ],
        }),
        true
      )
    ).toBe("seen");
    expect(resolveMessageDeliveryState(makeMsg({ status: "verification_failed" }), true)).toBeNull();
    expect(resolveMessageDeliveryState(makeMsg({ is_removed: true }), true)).toBeNull();
    expect(resolveMessageDeliveryState(makeMsg({ seen_by: [] }), false)).toBeNull();
  });

  it("guards double-click reply against interactive targets, code blocks, selection, and non-verified states", () => {
    const verified = makeMsg();
    expect(
      shouldTriggerDoubleClickReply({
        message: verified,
        editing: false,
        selectionMode: false,
        targetTagName: "P",
        hasInteractiveAncestor: false,
        selectedText: "",
      })
    ).toBe(true);
    expect(
      shouldTriggerDoubleClickReply({
        message: verified,
        editing: false,
        selectionMode: false,
        targetTagName: "A",
        hasInteractiveAncestor: false,
        selectedText: "",
      })
    ).toBe(false);
    expect(
      shouldTriggerDoubleClickReply({
        message: verified,
        editing: false,
        selectionMode: false,
        targetTagName: "CODE",
        hasInteractiveAncestor: true,
        selectedText: "",
      })
    ).toBe(false);
    expect(
      shouldTriggerDoubleClickReply({
        message: verified,
        editing: false,
        selectionMode: false,
        targetTagName: "DIV",
        hasInteractiveAncestor: false,
        selectedText: "selected text",
      })
    ).toBe(false);
    expect(
      shouldTriggerDoubleClickReply({
        message: makeMsg({ status: "verification_failed" }),
        editing: false,
        selectionMode: false,
        targetTagName: "DIV",
        hasInteractiveAncestor: false,
        selectedText: "",
      })
    ).toBe(false);
    expect(
      shouldTriggerDoubleClickReply({
        message: makeMsg({ is_removed: true }),
        editing: false,
        selectionMode: false,
        targetTagName: "DIV",
        hasInteractiveAncestor: false,
        selectedText: "",
      })
    ).toBe(false);
    expect(
      shouldTriggerDoubleClickReply({
        message: makeMsg({ pending: true }),
        editing: false,
        selectionMode: false,
        targetTagName: "DIV",
        hasInteractiveAncestor: false,
        selectedText: "",
      })
    ).toBe(false);
  });

  it("persists bloop:sidebar-collapsed independently of bloop:sidebar-width and exposes Ctrl/Cmd + \\ shortcut", () => {
    const store = new Map<string, string>();
    const prevStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });
    try {
      saveSidebarWidth(360);
      expect(loadSidebarCollapsed()).toBe(false);
      saveSidebarCollapsed(true);
      expect(loadSidebarCollapsed()).toBe(true);
      expect(loadSidebarWidth()).toBe(360);
      saveSidebarCollapsed(false);
      expect(loadSidebarCollapsed()).toBe(false);
      expect(loadSidebarWidth()).toBe(360);
    } finally {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: prevStorage,
      });
    }

    expect(
      KEYBOARD_SHORTCUTS.some((s) => s.keys === "Ctrl/Cmd + \\" && /sidebar/i.test(s.description))
    ).toBe(true);
  });

  it("clamps MediaLightbox pan offsets across unzoomed, 4-corner, asymmetric-axis, and resized viewports", () => {
    expect(clampLightboxPan({ x: 120, y: -90 }, 1, 1600, 1200, 1000, 800)).toEqual({
      x: 0,
      y: 0,
    });
    // Image 800x600 at 2x = 1600x1200 inside 1000x800 viewport -> maxX = 300, maxY = 200
    expect(clampLightboxPan({ x: 500, y: 500 }, 2, 800, 600, 1000, 800)).toEqual({
      x: 300,
      y: 200,
    });
    expect(clampLightboxPan({ x: -500, y: -500 }, 2, 800, 600, 1000, 800)).toEqual({
      x: -300,
      y: -200,
    });
    // Ultra-wide image where zoomed height still fits viewport -> Y clamps to 0 while X pans
    expect(clampLightboxPan({ x: 400, y: 150 }, 2, 900, 300, 1000, 800)).toEqual({
      x: 400,
      y: 0,
    });
    // Window resize expands viewport -> re-clamp tightens bounds
    expect(clampLightboxPan({ x: 300, y: 200 }, 2, 800, 600, 1400, 1000)).toEqual({
      x: 100,
      y: 100,
    });
  });

  it("verifies US2 Zahoo token contrast ratios, primitive definitions, and defined CSS custom properties across src/", async () => {
    const fsSpec = "node:fs";
    const pathSpec = "node:path";
    const fs = (await import(/* @vite-ignore */ fsSpec)) as {
      readFileSync: (p: string, enc: string) => string;
      readdirSync: (p: string, opts: { withFileTypes: boolean }) => {
        name: string;
        isDirectory: () => boolean;
      }[];
    };
    const path = (await import(/* @vite-ignore */ pathSpec)) as {
      resolve: (...parts: string[]) => string;
      join: (...parts: string[]) => string;
    };
    const cwd = (globalThis as { process?: { cwd: () => string } }).process?.cwd() ?? ".";
    const css = fs.readFileSync(path.resolve(cwd, "src/styles/globals.css"), "utf8");

    const extractBlock = (pattern: RegExp): Record<string, string> => {
      const block = css.match(pattern)?.[1] ?? "";
      const vars: Record<string, string> = {};
      for (const m of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
        vars[m[1]] = m[2].trim();
      }
      return vars;
    };

    const light = extractBlock(/:root\s*\{([\s\S]*?)\}/);
    const dark = extractBlock(/\.dark\s*\{([\s\S]*?)\}/);

    const parseHex = (hex: string): [number, number, number] => {
      const clean = hex.replace("#", "").trim();
      return [
        parseInt(clean.slice(0, 2), 16),
        parseInt(clean.slice(2, 4), 16),
        parseInt(clean.slice(4, 6), 16),
      ];
    };
    const relLum = (rgb: [number, number, number]) => {
      const lin = rgb.map((c) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
    };
    const contrast = (fgHex: string, bgHex: string) => {
      const l1 = relLum(parseHex(fgHex));
      const l2 = relLum(parseHex(bgHex));
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    for (const [themeName, tokens] of [
      ["light", light],
      ["dark", dark],
    ] as const) {
      expect(contrast(tokens["--text-primary"], tokens["--bg-canvas"]), `${themeName} text-primary/canvas`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens["--text-secondary"], tokens["--bg-canvas"]), `${themeName} text-secondary/canvas`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens["--text-muted"], tokens["--bg-canvas"]), `${themeName} text-muted/canvas`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens["--text-muted"], tokens["--bg-surface"]), `${themeName} text-muted/surface`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens["--accent-text"], tokens["--bg-surface"]), `${themeName} accent-text/surface`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens["--status-online-text"], tokens["--bg-surface"]), `${themeName} online-text/surface`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens["--status-warning-text"], tokens["--bg-surface"]), `${themeName} warning-text/surface`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens["--status-alert-text"], tokens["--bg-surface"]), `${themeName} alert-text/surface`).toBeGreaterThanOrEqual(4.5);
      expect(contrast("#ffffff", tokens["--bg-bubble"]), `${themeName} white/own-bubble`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens["--status-warning-on-bubble"], tokens["--bg-bubble"]), `${themeName} warning-on-bubble/own-bubble`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens["--status-alert-on-bubble"], tokens["--bg-bubble"]), `${themeName} alert-on-bubble/own-bubble`).toBeGreaterThanOrEqual(4.5);
      expect(contrast("#ffffff", tokens["--accent-primary"]), `${themeName} white/accent`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens["--border-control"], tokens["--bg-canvas"]), `${themeName} border-control/canvas`).toBeGreaterThanOrEqual(3.0);
      expect(contrast(tokens["--focus-ring"], tokens["--bg-canvas"]), `${themeName} focus-ring/canvas`).toBeGreaterThanOrEqual(3.0);
    }

    for (const cls of [
      ".ui-focus-ring",
      ".ui-focus-ring-inset",
      ".ui-input",
      ".ui-btn-primary",
      ".ui-btn-secondary",
      ".ui-btn-ghost",
      ".ui-btn-danger",
      ".ui-icon-btn",
      ".ui-icon-btn-sm",
      "prefers-reduced-motion: reduce",
    ]) {
      expect(css).toContain(cls);
    }

    const definedVars = new Set([...Object.keys(light), ...Object.keys(dark)]);
    const collectSrc = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...collectSrc(full));
        else if (/\.(ts|tsx|css)$/.test(entry.name) && !entry.name.endsWith(".test.ts") && !entry.name.endsWith(".test.tsx")) {
          out.push(full);
        }
      }
      return out;
    };
    const undefinedVars: string[] = [];
    for (const file of collectSrc(path.resolve(cwd, "src"))) {
      const text = fs.readFileSync(file, "utf8");
      for (const m of text.matchAll(/var\((--[a-z0-9-]+)/gi)) {
        if (!definedVars.has(m[1])) {
          undefinedVars.push(`${file}:${m[1]}`);
        }
      }
    }
    expect(undefinedVars).toEqual([]);

    const rawPaletteViolations: string[] = [];
    for (const file of collectSrc(path.resolve(cwd, "src/components"))) {
      const text = fs.readFileSync(file, "utf8");
      if (/\b(?:text|bg|border)-(?:red|amber|yellow|emerald|green|blue|sky)-\d+/.test(text) || text.includes("#10B981")) {
        rawPaletteViolations.push(file);
      }
    }
    const conversationsSrc = fs.readFileSync(path.resolve(cwd, "src/lib/conversations.ts"), "utf8");
    if (/#(?:F59E0B|EF4444|EAB308)/i.test(conversationsSrc)) {
      rawPaletteViolations.push("src/lib/conversations.ts");
    }
    expect(rawPaletteViolations).toEqual([]);

    const authSrc = fs.readFileSync(path.resolve(cwd, "src/components/modals/AuthScreen.tsx"), "utf8");
    expect(authSrc).not.toContain("tabIndex={-1}");
    expect(authSrc).toContain("min-h-7");

    const timelineSrc = fs.readFileSync(path.resolve(cwd, "src/components/chat/MessageTimeline.tsx"), "utf8");
    expect(timelineSrc).toContain("ui-btn-primary !min-h-8");
    expect(timelineSrc).toContain("bg-[var(--bg-surface-elevated)] border border-[var(--border-elevated)] shadow-[var(--shadow-elevated)]");
    expect(timelineSrc).not.toContain("active:scale-95");

    const bubbleSrc = fs.readFileSync(path.resolve(cwd, "src/components/chat/MessageBubble.tsx"), "utf8");
    expect(bubbleSrc).not.toContain("group flex flex-col focus:outline-none");
    expect(bubbleSrc).toContain("ui-focus-ring-inset rounded-xl");
    expect(bubbleSrc).toContain("min-h-7 px-2 py-0.5 rounded bg-[var(--status-alert)]/15");
    expect(bubbleSrc).toContain("inline-flex items-center gap-1.5 min-h-7 px-2.5 py-1 rounded-full");

    const formattedTextSrc = fs.readFileSync(path.resolve(cwd, "src/components/chat/FormattedMessageText.tsx"), "utf8");
    expect(formattedTextSrc).toContain("min-h-7 rounded px-2 py-0.5");

    const composerSrc = fs.readFileSync(path.resolve(cwd, "src/components/chat/MessageComposer.tsx"), "utf8");
    expect(composerSrc).toContain("ui-focus-ring motion-safe:active:scale-[0.97]");
    expect(timelineSrc).toContain("ui-focus-ring motion-safe:active:scale-[0.97]");
  });

  it("persists bloop:composer-formatting-open (default false) and exposes asymmetric BubbleClusterPosition classes", () => {
    const store = new Map<string, string>();
    const prevStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });
    try {
      expect(loadComposerFormattingOpen()).toBe(false);
      saveComposerFormattingOpen(true);
      expect(loadComposerFormattingOpen()).toBe(true);
      saveComposerFormattingOpen(false);
      expect(loadComposerFormattingOpen()).toBe(false);
    } finally {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: prevStorage,
      });
    }

    expect(getBubbleRadiusClass(true, false, false)).toBe("rounded-2xl");
    expect(getBubbleRadiusClass(false, false, false)).toBe("rounded-2xl");
    expect(getBubbleRadiusClass(true, false, true)).toBe("rounded-2xl rounded-br-md");
    expect(getBubbleRadiusClass(true, true, true)).toBe("rounded-2xl rounded-tr-md rounded-br-md");
    expect(getBubbleRadiusClass(true, true, false)).toBe("rounded-2xl rounded-tr-md");
    expect(getBubbleRadiusClass(false, false, true)).toBe("rounded-2xl rounded-bl-md");
    expect(getBubbleRadiusClass(false, true, true)).toBe("rounded-2xl rounded-tl-md rounded-bl-md");
    expect(getBubbleRadiusClass(false, true, false)).toBe("rounded-2xl rounded-tl-md");
  });
});
