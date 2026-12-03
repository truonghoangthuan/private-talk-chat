import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { extractErrorCode, tauriClient } from "../lib/tauri-client";
import type {
  ConversationDto,
  MessageDto,
  OutboxItemDto,
  PastedAttachmentInput,
  PinnedMessageDto,
  UserProfileDto,
} from "../lib/types";
import {
  createOptimisticMessage,
  findLastEditableOwnMessageId,
  findUnreadDividerMessageId,
  hasMoreOlderMessages,
  mergeOlderMessages,
  reconcileOptimisticMessage,
  removeOptimisticMessage,
  respectReducedMotion,
  syncPinnedMessage,
  upsertMessageWithReplySync,
} from "../lib/ui-polish";

interface UseConversationMessagesOptions {
  user: UserProfileDto | null;
  selectedConversationId: string | null;
  conversationsRef: React.MutableRefObject<ConversationDto[]>;
  onResetConversationUi: () => void;
  onMessageCommitted: (msg: MessageDto) => void;
  onClearConversationUnread: (conversationId: string) => void;
  onRestoreDraft: (conversationId: string, text: string) => void;
}

export function useConversationMessages({
  user,
  selectedConversationId,
  conversationsRef,
  onResetConversationUi,
  onMessageCommitted,
  onClearConversationUnread,
  onRestoreDraft,
}: UseConversationMessagesOptions) {
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [pinnedMessages, setPinnedMessages] = useState<PinnedMessageDto[]>([]);
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [loadingEarlierMessages, setLoadingEarlierMessages] = useState(false);
  const [replyingTo, setReplyingTo] = useState<MessageDto | null>(null);
  const [replyQuoteText, setReplyQuoteText] = useState<string | null>(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const [autoEditMessageId, setAutoEditMessageId] = useState<string | null>(null);
  const [unreadDividerMessageId, setUnreadDividerMessageId] = useState<string | null>(null);
  const [outboxItems, setOutboxItems] = useState<OutboxItemDto[]>([]);
  const [isViewingHistorical, setIsViewingHistorical] = useState(false);
  const [historicalNewCount, setHistoricalNewCount] = useState(0);

  const selectedConvRef = useRef<string | null>(selectedConversationId);
  selectedConvRef.current = selectedConversationId;
  const messagesRef = useRef<MessageDto[]>(messages);
  messagesRef.current = messages;
  const isViewingHistoricalRef = useRef<boolean>(isViewingHistorical);
  isViewingHistoricalRef.current = isViewingHistorical;
  const latestKnownMessageIdRef = useRef<string | null>(null);
  const replyingToRef = useRef<MessageDto | null>(replyingTo);
  replyingToRef.current = replyingTo;
  const replyQuoteTextRef = useRef<string | null>(replyQuoteText);
  replyQuoteTextRef.current = replyQuoteText;

  const scrollRafRef = useRef<number | null>(null);
  const scrollDelayTimerRef = useRef<number | null>(null);
  const highlightClearTimerRef = useRef<number | null>(null);
  const pendingJumpRef = useRef<{ conversationId: string; messageId: string } | null>(null);

  const cancelPendingScroll = useCallback(() => {
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    if (scrollDelayTimerRef.current !== null) {
      window.clearTimeout(scrollDelayTimerRef.current);
      scrollDelayTimerRef.current = null;
    }
    if (highlightClearTimerRef.current !== null) {
      window.clearTimeout(highlightClearTimerRef.current);
      highlightClearTimerRef.current = null;
    }
  }, []);

  useEffect(() => cancelPendingScroll, [cancelPendingScroll]);

  useEffect(() => {
    if (!user) {
      setOutboxItems([]);
      return;
    }
    let active = true;
    tauriClient
      .outboxList()
      .then((items) => {
        if (active) setOutboxItems(items);
      })
      .catch(() => {});
    const p1 = tauriClient
      .onOutboxUpdated(({ items }) => {
        if (active) setOutboxItems(items);
      })
      .catch(() => null);
    const p2 = tauriClient
      .onOutboxDelivered(({ client_id, message }) => {
        if (!active) return;
        setOutboxItems((prev) => prev.filter((item) => item.client_id !== client_id));
        if (selectedConvRef.current === message.conversation_id) {
          setMessages((prev) => upsertMessageWithReplySync(prev, message));
        }
        onMessageCommitted(message);
      })
      .catch(() => null);
    return () => {
      active = false;
      p1.then((fn) => fn?.());
      p2.then((fn) => fn?.());
    };
  }, [user, onMessageCommitted]);

  useEffect(() => {
    setReplyingTo(null);
    onResetConversationUi();
    setHighlightedMessageId(null);
    setUnreadDividerMessageId(null);
    setHasMoreHistory(false);
    setLoadingEarlierMessages(false);
    setIsViewingHistorical(false);
    setHistoricalNewCount(0);
    latestKnownMessageIdRef.current = null;
    if (!user || !selectedConversationId) {
      tauriClient.realtimeSetActiveConversation(null).catch(() => {});
      setMessages([]);
      setPinnedMessages([]);
      return;
    }
    tauriClient.realtimeSetActiveConversation(selectedConversationId).catch(() => {});
    const unreadSnapshot =
      conversationsRef.current.find((c) => c.id === selectedConversationId)?.unread_count ?? 0;
    const pendingJump =
      pendingJumpRef.current?.conversationId === selectedConversationId
        ? pendingJumpRef.current
        : null;
    if (pendingJump) {
      pendingJumpRef.current = null;
    }
    let cancelled = false;
    Promise.all([
      tauriClient.messageLoadInitial(selectedConversationId, 50),
      pendingJump
        ? tauriClient.messageListAround(selectedConversationId, pendingJump.messageId, 50).catch(() => [])
        : Promise.resolve(null),
    ])
      .then(([{ messages: list, pinned_messages: pins }, around]) => {
        if (cancelled) return;
        const latestId = list[list.length - 1]?.id ?? null;
        latestKnownMessageIdRef.current = latestId;
        const detached = Boolean(
          around && around.length > 0 && latestId && !around.some((m) => m.id === latestId)
        );
        const resolved = around && around.length > 0 ? around : list;
        messagesRef.current = resolved;
        setMessages(resolved);
        setPinnedMessages(pins);
        setIsViewingHistorical(detached);
        setHistoricalNewCount(0);
        setHasMoreHistory(around && around.length > 0 ? true : hasMoreOlderMessages(list.length, 50));
        setUnreadDividerMessageId(findUnreadDividerMessageId(list, unreadSnapshot, user.id));
        const lastIncoming = [...list]
          .reverse()
          .find((m) => m.sender_id !== user.id && !m.is_removed);
        if (lastIncoming) {
          tauriClient
            .messageMarkSeen(selectedConversationId, lastIncoming.id)
            .then(() => {
              if (!cancelled) onClearConversationUnread(selectedConversationId);
            })
            .catch(() => {});
        } else if (unreadSnapshot > 0) {
          onClearConversationUnread(selectedConversationId);
        }
        if (pendingJump) {
          void scrollToMessage(pendingJump.messageId);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMessages([]);
          setPinnedMessages([]);
          setHasMoreHistory(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    user,
    selectedConversationId,
    conversationsRef,
    onResetConversationUi,
    onClearConversationUnread,
  ]);

  const scrollToMessage = useCallback(
    async (messageId: string) => {
      const cid = selectedConvRef.current;
      if (cid && !messagesRef.current.some((m) => m.id === messageId)) {
        try {
          const around = await tauriClient.messageListAround(cid, messageId, 50);
          if (selectedConvRef.current === cid && around.length > 0) {
            const latestId = latestKnownMessageIdRef.current;
            const detached = Boolean(latestId && !around.some((m) => m.id === latestId));
            messagesRef.current = around;
            setMessages(around);
            setIsViewingHistorical(detached);
            if (detached) {
              setHistoricalNewCount(0);
            }
            setHasMoreHistory(true);
          }
        } catch {
          // Fall through to best-effort DOM scroll.
        }
      }
      cancelPendingScroll();
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        scrollDelayTimerRef.current = window.setTimeout(() => {
          scrollDelayTimerRef.current = null;
          const el = document.getElementById(`msg-${messageId}`);
          if (el) {
            el.scrollIntoView({ behavior: respectReducedMotion("smooth"), block: "center" });
            setHighlightedMessageId(messageId);
            highlightClearTimerRef.current = window.setTimeout(() => {
              highlightClearTimerRef.current = null;
              setHighlightedMessageId((cur) => (cur === messageId ? null : cur));
            }, 1800);
          }
        }, 30);
      });
    },
    [cancelPendingScroll]
  );

  const handleEditLastMessage = useCallback(() => {
    if (!user) return;
    const targetId = findLastEditableOwnMessageId(messages, user.id);
    if (!targetId) return;
    scrollToMessage(targetId);
    setAutoEditMessageId(targetId);
  }, [messages, user, scrollToMessage]);

  const handleJumpToPresent = useCallback(async () => {
    const cid = selectedConvRef.current;
    if (!cid) return;
    try {
      const { messages: list, pinned_messages: pins } =
        await tauriClient.messageLoadInitial(cid, 50);
      if (selectedConvRef.current !== cid) return;
      latestKnownMessageIdRef.current = list[list.length - 1]?.id ?? null;
      messagesRef.current = list;
      setMessages(list);
      setPinnedMessages(pins);
      setHasMoreHistory(hasMoreOlderMessages(list.length, 50));
      setIsViewingHistorical(false);
      setHistoricalNewCount(0);
    } catch {
      // Leave current slice intact on transient failure.
    }
  }, []);

  const handleLoadEarlierMessages = useCallback(async () => {
    if (!selectedConversationId || loadingEarlierMessages) return;
    const oldest = messages[0];
    if (!oldest) return;
    setLoadingEarlierMessages(true);
    try {
      const older = await tauriClient.messageList(
        selectedConversationId,
        50,
        oldest.created_at,
        oldest.id
      );
      setMessages((prev) => mergeOlderMessages(prev, older));
      setHasMoreHistory(hasMoreOlderMessages(older.length, 50));
    } catch {
      // Leave hasMoreHistory as-is for retry.
    } finally {
      setLoadingEarlierMessages(false);
    }
  }, [selectedConversationId, messages, loadingEarlierMessages]);

  const handleSendMessage = useCallback(
    async (
      text?: string,
      attachmentPath?: string,
      pastedAttachment?: PastedAttachmentInput,
      attachments?: import("../lib/composer").StagedAttachmentItem[],
      linkPreview?: import("../lib/types").LinkPreviewDto | null
    ) => {
      if (!user || !selectedConversationId) return;
      const convId = selectedConversationId;
      const replyTarget = replyingToRef.current;
      const replyQuote = replyTarget ? replyQuoteTextRef.current : null;

      const firstSpoiler = Boolean(attachments?.[0]?.isSpoiler);

      if (attachments && attachments.length > 0) {
        const batchItems: import("../lib/types").OutboxBatchItemInput[] = attachments.map(
          (item, index) => ({
            text: index === 0 ? text : undefined,
            attachment_path: item.source === "path" ? item.filePath : undefined,
            reply_to_message_id: index === 0 ? replyTarget?.id : undefined,
            reply_quote_text: index === 0 ? replyQuote : null,
            attachment_is_spoiler: Boolean(item.isSpoiler),
            pasted_attachment: item.source === "pasted" ? item.pasted : undefined,
            link_preview: index === 0 ? linkPreview ?? null : null,
          })
        );
        const queued = await tauriClient.outboxEnqueueBatch(convId, batchItems);
        setReplyingTo(null);
        setReplyQuoteText(null);
        setOutboxItems((prev) => {
          const next = [...prev];
          for (const q of queued) {
            if (!next.some((i) => i.client_id === q.client_id)) {
              next.push(q);
            }
          }
          return next;
        });
        return;
      }

      if (typeof navigator !== "undefined" && !navigator.onLine) {
        const queued = await tauriClient.outboxEnqueue(
          convId,
          text,
          attachmentPath,
          replyTarget?.id,
          pastedAttachment,
          linkPreview,
          replyQuote,
          firstSpoiler
        );
        setReplyingTo(null);
        setReplyQuoteText(null);
        setOutboxItems((prev) =>
          prev.some((i) => i.client_id === queued.client_id) ? prev : [...prev, queued]
        );
        return;
      }

      if (!attachmentPath && !pastedAttachment && text) {
        const conv = conversationsRef.current.find((c) => c.id === convId);
        const optimistic = createOptimisticMessage({
          conversationId: convId,
          user,
          text,
          epoch: conv?.current_epoch ?? 1,
          replyingTo: replyTarget,
        });
        if (optimistic.reply_to && replyQuote) {
          optimistic.reply_to = {
            ...optimistic.reply_to,
            quoted_text: replyQuote,
          };
        }
        setReplyingTo(null);
        setReplyQuoteText(null);
        setMessages((prev) => [...prev, optimistic]);
        try {
          const sent = await tauriClient.messageSend(
            convId,
            text,
            undefined,
            replyTarget?.id,
            undefined,
            linkPreview,
            replyQuote
          );
          if (selectedConvRef.current === convId) {
            setMessages((prev) => reconcileOptimisticMessage(prev, optimistic.id, sent));
          }
          onMessageCommitted(sent);
        } catch (err) {
          if (extractErrorCode(err) === "NETWORK_ERROR") {
            if (selectedConvRef.current === convId) {
              setMessages((prev) => removeOptimisticMessage(prev, optimistic.id));
            }
            const queued = await tauriClient.outboxEnqueue(
              convId,
              text,
              undefined,
              replyTarget?.id,
              undefined,
              linkPreview,
              replyQuote
            );
            setOutboxItems((prev) =>
              prev.some((i) => i.client_id === queued.client_id) ? prev : [...prev, queued]
            );
            return;
          }
          if (selectedConvRef.current === convId) {
            setMessages((prev) => removeOptimisticMessage(prev, optimistic.id));
            setReplyingTo((cur) => cur ?? replyTarget);
            setReplyQuoteText((cur) => cur ?? replyQuote);
          } else {
            onRestoreDraft(convId, text);
          }
          throw err;
        }
        return;
      }

      try {
        const sent = await tauriClient.messageSend(
          convId,
          text,
          attachmentPath,
          replyTarget?.id,
          pastedAttachment,
          linkPreview,
          replyQuote,
          firstSpoiler
        );
        setReplyingTo(null);
        setReplyQuoteText(null);
        if (selectedConvRef.current === convId) {
          setMessages((prev) => upsertMessageWithReplySync(prev, sent));
        }
        onMessageCommitted(sent);
      } catch (err) {
        if (extractErrorCode(err) === "NETWORK_ERROR") {
          const queued = await tauriClient.outboxEnqueue(
            convId,
            text,
            attachmentPath,
            replyTarget?.id,
            pastedAttachment,
            linkPreview,
            replyQuote,
            firstSpoiler
          );
          setReplyingTo(null);
          setReplyQuoteText(null);
          setOutboxItems((prev) =>
            prev.some((i) => i.client_id === queued.client_id) ? prev : [...prev, queued]
          );
          return;
        }
        throw err;
      }
    },
    [user, selectedConversationId, conversationsRef, onMessageCommitted, onRestoreDraft]
  );

  const handleEditMessage = useCallback(async (mid: string, text: string) => {
    const updated = await tauriClient.messageEdit(mid, text);
    setMessages((prev) => upsertMessageWithReplySync(prev, updated));
    setPinnedMessages((prev) => syncPinnedMessage(prev, updated));
  }, []);

  const handleRemoveMessage = useCallback(async (mid: string) => {
    const wiped = await tauriClient.messageRemove(mid);
    setMessages((prev) => upsertMessageWithReplySync(prev, wiped));
    setPinnedMessages((prev) => syncPinnedMessage(prev, wiped));
  }, []);

  const handleTogglePinMessage = useCallback(
    async (msg: MessageDto) => {
      if (!selectedConversationId) return;
      if (msg.is_pinned) {
        await tauriClient.messageUnpin(selectedConversationId, msg.id);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === msg.id
              ? {
                  ...m,
                  is_pinned: false,
                  pinned_at: null,
                  pinned_by_display_name: null,
                }
              : m
          )
        );
      } else {
        const pinned = await tauriClient.messagePin(selectedConversationId, msg.id);
        setMessages((prev) => prev.map((m) => (m.id === msg.id ? pinned.message : m)));
      }
      const updatedPins = await tauriClient.messageListPinned(selectedConversationId);
      setPinnedMessages(updatedPins);
    },
    [selectedConversationId]
  );

  const handleUnpinMessage = useCallback(
    async (mid: string) => {
      if (!selectedConversationId) return;
      await tauriClient.messageUnpin(selectedConversationId, mid);
      const updatedPins = await tauriClient.messageListPinned(selectedConversationId);
      setPinnedMessages(updatedPins);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === mid
            ? {
                ...m,
                is_pinned: false,
                pinned_at: null,
                pinned_by_display_name: null,
              }
            : m
        )
      );
    },
    [selectedConversationId]
  );

  const handleStartReply = useCallback(
    (msg: MessageDto, quoteText?: string | null) => {
      setReplyingTo(msg);
      setReplyQuoteText(quoteText ?? null);
    },
    []
  );
  const handleCancelReply = useCallback(() => {
    setReplyingTo(null);
    setReplyQuoteText(null);
  }, []);
  const handleAutoEditConsumed = useCallback(() => setAutoEditMessageId(null), []);

  const handleToggleReaction = useCallback(
    async (messageId: string, emoji: string) => {
      if (!selectedConversationId) return;
      const updatedReactions = await tauriClient.messageToggleReaction(
        selectedConversationId,
        messageId,
        emoji
      );
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, reactions: updatedReactions } : m))
      );
    },
    [selectedConversationId]
  );

  const handleVotePoll = useCallback(
    async (messageId: string, optionIndices: number[]) => {
      if (!selectedConversationId) return;
      const updatedPoll = await tauriClient.pollVote(
        selectedConversationId,
        messageId,
        optionIndices
      );
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, poll: updatedPoll } : m))
      );
    },
    [selectedConversationId]
  );

  const handleClosePoll = useCallback(
    async (messageId: string) => {
      if (!selectedConversationId) return;
      const updatedPoll = await tauriClient.pollClose(selectedConversationId, messageId);
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, poll: updatedPoll } : m))
      );
    },
    [selectedConversationId]
  );

  const resetOnLogout = useCallback(() => {
    cancelPendingScroll();
    setMessages([]);
    setOutboxItems([]);
    setPinnedMessages([]);
    setReplyingTo(null);
    setReplyQuoteText(null);
    setHasMoreHistory(false);
    setLoadingEarlierMessages(false);
    setUnreadDividerMessageId(null);
    setHighlightedMessageId(null);
    setAutoEditMessageId(null);
    setIsViewingHistorical(false);
    setHistoricalNewCount(0);
    latestKnownMessageIdRef.current = null;
  }, [cancelPendingScroll]);

  const mergedMessages = useMemo(() => {
    if (!user || !selectedConversationId) return messages;
    const convOutbox = outboxItems.filter((item) => item.conversation_id === selectedConversationId);
    if (convOutbox.length === 0) return messages;
    const existingIds = new Set(messages.map((m) => m.id));
    const messageById = new Map(messages.map((m) => [m.id, m]));
    const extras: MessageDto[] = convOutbox
      .filter((item) => !existingIds.has(item.client_id))
      .map((item) => {
        const replyParent = item.reply_to_message_id
          ? messageById.get(item.reply_to_message_id)
          : undefined;
        return {
          id: item.client_id,
          conversation_id: item.conversation_id,
          sender_id: user.id,
          sender_username: user.username,
          sender_display_name: user.display_name,
          sender_avatar_url: user.avatar_url,
          epoch: 1,
          status: "verified",
          text: item.text,
          attachment: item.attachment_file_name
            ? {
                mime_type: item.attachment_mime_type ?? "application/octet-stream",
                file_name: item.attachment_file_name,
                size_bytes: 0,
                kind: item.attachment_kind ?? "file",
                is_executable: false,
                is_spoiler: Boolean(item.attachment_is_spoiler),
                media_url: null,
              }
            : null,
          reply_to: replyParent
            ? {
                message_id: replyParent.id,
                sender_id: replyParent.sender_id,
                sender_display_name: replyParent.sender_display_name,
                status: replyParent.status,
                text: replyParent.text,
                quoted_text: item.reply_quote_text ?? null,
                has_attachment: Boolean(replyParent.attachment),
                attachment_mime: replyParent.attachment?.mime_type ?? null,
                is_edited: replyParent.is_edited,
              }
            : null,
          is_forwarded: false,
          is_pinned: false,
          pinned_at: null,
          pinned_by_display_name: null,
          is_edited: false,
          edited_at: null,
          is_removed: false,
          removed_at: null,
          created_at: item.created_at,
          seen_by: [],
          reactions: [],
          poll: null,
          pending: item.status !== "failed",
          outboxStatus: item.status,
          outboxError: item.error_message,
        };
      });
    return extras.length > 0 ? [...messages, ...extras] : messages;
  }, [messages, outboxItems, user, selectedConversationId]);

  const scheduleJumpToMessage = useCallback((conversationId: string, messageId: string) => {
    pendingJumpRef.current = { conversationId, messageId };
  }, []);

  return {
    messages: mergedMessages,
    setMessages,
    pinnedMessages,
    setPinnedMessages,
    hasMoreHistory,
    loadingEarlierMessages,
    isViewingHistorical,
    isViewingHistoricalRef,
    historicalNewCount,
    setHistoricalNewCount,
    replyingTo,
    replyQuoteText,
    setReplyingTo,
    handleStartReply,
    highlightedMessageId,
    autoEditMessageId,
    unreadDividerMessageId,
    scrollToMessage,
    scheduleJumpToMessage,
    handleJumpToPresent,
    handleEditLastMessage,
    handleLoadEarlierMessages,
    handleSendMessage,
    handleEditMessage,
    handleRemoveMessage,
    handleTogglePinMessage,
    handleUnpinMessage,
    handleToggleReaction,
    handleVotePoll,
    handleClosePoll,
    handleCancelReply,
    handleAutoEditConsumed,
    resetOnLogout,
  };
}
