import { useCallback, useEffect, useRef, useState } from "react";
import { tauriClient } from "../lib/tauri-client";
import type {
  ConversationDto,
  MessageDto,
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
  onActivateMessagesTab: () => void;
  onResetConversationUi: () => void;
  onMessageCommitted: (msg: MessageDto) => void;
  onClearConversationUnread: (conversationId: string) => void;
  onRestoreDraft: (conversationId: string, text: string) => void;
}

export function useConversationMessages({
  user,
  selectedConversationId,
  conversationsRef,
  onActivateMessagesTab,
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
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const [autoEditMessageId, setAutoEditMessageId] = useState<string | null>(null);
  const [unreadDividerMessageId, setUnreadDividerMessageId] = useState<string | null>(null);

  const selectedConvRef = useRef<string | null>(selectedConversationId);
  selectedConvRef.current = selectedConversationId;
  const replyingToRef = useRef<MessageDto | null>(replyingTo);
  replyingToRef.current = replyingTo;

  const scrollRafRef = useRef<number | null>(null);
  const scrollDelayTimerRef = useRef<number | null>(null);
  const highlightClearTimerRef = useRef<number | null>(null);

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
    setReplyingTo(null);
    onResetConversationUi();
    setHighlightedMessageId(null);
    setUnreadDividerMessageId(null);
    setHasMoreHistory(false);
    setLoadingEarlierMessages(false);
    if (!user || !selectedConversationId) {
      tauriClient.realtimeSetActiveConversation(null).catch(() => {});
      setMessages([]);
      setPinnedMessages([]);
      return;
    }
    tauriClient.realtimeSetActiveConversation(selectedConversationId).catch(() => {});
    const unreadSnapshot =
      conversationsRef.current.find((c) => c.id === selectedConversationId)?.unread_count ?? 0;
    let cancelled = false;
    tauriClient
      .messageLoadInitial(selectedConversationId, 50)
      .then(({ messages: list, pinned_messages: pins }) => {
        if (cancelled) return;
        setMessages(list);
        setPinnedMessages(pins);
        setHasMoreHistory(hasMoreOlderMessages(list.length, 50));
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
    (messageId: string) => {
      onActivateMessagesTab();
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
    [onActivateMessagesTab, cancelPendingScroll]
  );

  const handleEditLastMessage = useCallback(() => {
    if (!user) return;
    const targetId = findLastEditableOwnMessageId(messages, user.id);
    if (!targetId) return;
    scrollToMessage(targetId);
    setAutoEditMessageId(targetId);
  }, [messages, user, scrollToMessage]);

  const handleLoadEarlierMessages = useCallback(async () => {
    if (!selectedConversationId || loadingEarlierMessages) return;
    const oldest = messages[0];
    if (!oldest) return;
    setLoadingEarlierMessages(true);
    try {
      const older = await tauriClient.messageList(selectedConversationId, 50, oldest.created_at);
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
      pastedAttachment?: PastedAttachmentInput
    ) => {
      if (!user || !selectedConversationId) return;
      const convId = selectedConversationId;
      const replyTarget = replyingToRef.current;

      if (!attachmentPath && !pastedAttachment && text) {
        const conv = conversationsRef.current.find((c) => c.id === convId);
        const optimistic = createOptimisticMessage({
          conversationId: convId,
          user,
          text,
          epoch: conv?.current_epoch ?? 1,
          replyingTo: replyTarget,
        });
        setReplyingTo(null);
        setMessages((prev) => [...prev, optimistic]);
        try {
          const sent = await tauriClient.messageSend(convId, text, undefined, replyTarget?.id);
          if (selectedConvRef.current === convId) {
            setMessages((prev) => reconcileOptimisticMessage(prev, optimistic.id, sent));
          }
          onMessageCommitted(sent);
        } catch (err) {
          if (selectedConvRef.current === convId) {
            setMessages((prev) => removeOptimisticMessage(prev, optimistic.id));
            setReplyingTo((cur) => cur ?? replyTarget);
          } else {
            onRestoreDraft(convId, text);
          }
          throw err;
        }
        return;
      }

      const sent = await tauriClient.messageSend(
        convId,
        text,
        attachmentPath,
        replyTarget?.id,
        pastedAttachment
      );
      setReplyingTo(null);
      if (selectedConvRef.current === convId) {
        setMessages((prev) => upsertMessageWithReplySync(prev, sent));
      }
      onMessageCommitted(sent);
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

  const handleCancelReply = useCallback(() => setReplyingTo(null), []);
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

  const resetOnLogout = useCallback(() => {
    cancelPendingScroll();
    setMessages([]);
    setPinnedMessages([]);
    setReplyingTo(null);
    setHasMoreHistory(false);
    setLoadingEarlierMessages(false);
    setUnreadDividerMessageId(null);
    setHighlightedMessageId(null);
    setAutoEditMessageId(null);
  }, [cancelPendingScroll]);

  return {
    messages,
    setMessages,
    pinnedMessages,
    setPinnedMessages,
    hasMoreHistory,
    loadingEarlierMessages,
    replyingTo,
    setReplyingTo,
    highlightedMessageId,
    autoEditMessageId,
    unreadDividerMessageId,
    scrollToMessage,
    handleEditLastMessage,
    handleLoadEarlierMessages,
    handleSendMessage,
    handleEditMessage,
    handleRemoveMessage,
    handleTogglePinMessage,
    handleUnpinMessage,
    handleToggleReaction,
    handleCancelReply,
    handleAutoEditConsumed,
    resetOnLogout,
  };
}
