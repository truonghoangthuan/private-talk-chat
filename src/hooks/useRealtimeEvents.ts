import { useEffect, useRef } from "react";
import { playNotificationChime } from "../lib/sound";
import { tauriClient } from "../lib/tauri-client";
import type {
  ConversationAlertMode,
  ConversationDto,
  MessageDto,
  PinnedMessageDto,
  TypingUserDto,
  UserProfileDto,
} from "../lib/types";
import {
  appendMessageToast,
  applyMessageUpsertToConversations,
  buildMessageNotificationPreview,
  getConversationTitle,
  type MessageNotificationToast,
  shouldShowMessageNotificationToast,
  syncPinnedMessage,
  upsertMessageWithReplySync,
} from "../lib/ui-polish";

interface UseRealtimeEventsOptions {
  userId: string | null;
  userRef: React.MutableRefObject<UserProfileDto | null>;
  selectedConversationIdRef: React.MutableRefObject<string | null>;
  conversationsRef: React.MutableRefObject<ConversationDto[]>;
  mutedConversationIdsRef: React.MutableRefObject<string[]>;
  conversationAlertModesRef?: React.MutableRefObject<Record<string, ConversationAlertMode>>;
  notificationSoundEnabledRef?: React.MutableRefObject<boolean>;
  isWindowFocusedRef?: React.MutableRefObject<boolean>;
  setOnlineUserIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  setTypingByConv: React.Dispatch<React.SetStateAction<Record<string, TypingUserDto[]>>>;
  setMessages: React.Dispatch<React.SetStateAction<MessageDto[]>>;
  setPinnedMessages: React.Dispatch<React.SetStateAction<PinnedMessageDto[]>>;
  setMessageToasts: React.Dispatch<React.SetStateAction<MessageNotificationToast[]>>;
  setConversations: React.Dispatch<React.SetStateAction<ConversationDto[]>>;
  onRefreshContactsAndConversations: () => Promise<void>;
  onConversationRemoved?: (conversationId: string) => void;
  isViewingHistoricalRef?: React.MutableRefObject<boolean>;
  onHistoricalNewMessage?: () => void;
}

const MAX_COUNTED_UNREAD_IDS = 500;

export function useRealtimeEvents({
  userId,
  userRef,
  selectedConversationIdRef,
  conversationsRef,
  mutedConversationIdsRef,
  conversationAlertModesRef,
  notificationSoundEnabledRef,
  isWindowFocusedRef,
  setOnlineUserIds,
  setTypingByConv,
  setMessages,
  setPinnedMessages,
  setMessageToasts,
  setConversations,
  onRefreshContactsAndConversations,
  onConversationRemoved,
  isViewingHistoricalRef,
  onHistoricalNewMessage,
}: UseRealtimeEventsOptions) {
  const countedUnreadIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    countedUnreadIdsRef.current.clear();
    if (!userId) return;
    let cancelled = false;

    const unlisteners = Promise.all([
      tauriClient.onPresenceChanged(({ online_user_ids }) => {
        setOnlineUserIds(new Set(online_user_ids));
      }),
      tauriClient.onTypingChanged(({ conversation_id, typing_users }) => {
        setTypingByConv((prev) => ({
          ...prev,
          [conversation_id]: typing_users,
        }));
      }),
      tauriClient.onMessageUpsert((msg) => {
        const currentUser = userRef.current;
        if (!currentUser) return;
        const activeConvId = selectedConversationIdRef.current;

        if (msg.conversation_id === activeConvId) {
          if (isViewingHistoricalRef?.current) {
            setMessages((prev) => {
              if (prev.some((m) => m.id === msg.id)) {
                return upsertMessageWithReplySync(prev, msg);
              }
              queueMicrotask(() => onHistoricalNewMessage?.());
              return prev;
            });
          } else {
            setMessages((prev) => upsertMessageWithReplySync(prev, msg));
          }
          setPinnedMessages((prev) => syncPinnedMessage(prev, msg));
          if (msg.sender_id !== currentUser.id && !msg.is_removed) {
            tauriClient.messageMarkSeen(msg.conversation_id, msg.id).catch(() => {});
          }
        } else if (
          shouldShowMessageNotificationToast(
            msg,
            currentUser.id,
            activeConvId,
            mutedConversationIdsRef.current,
            conversationAlertModesRef?.current[msg.conversation_id],
            currentUser.username
          )
        ) {
          if (isWindowFocusedRef?.current && notificationSoundEnabledRef?.current) {
            playNotificationChime();
          }
          const conv = conversationsRef.current.find((c) => c.id === msg.conversation_id);
          if (conv) {
            setMessageToasts((prev) =>
              appendMessageToast(prev, {
                id: msg.id,
                conversationId: msg.conversation_id,
                conversationTitle: getConversationTitle(conv, currentUser.id),
                senderDisplayName: msg.sender_display_name,
                preview: buildMessageNotificationPreview(msg),
              })
            );
          }
        }

        const knownConversation = conversationsRef.current.some(
          (c) => c.id === msg.conversation_id
        );
        if (!knownConversation) {
          onRefreshContactsAndConversations();
          return;
        }
        setConversations((prev) => {
          const res = applyMessageUpsertToConversations(
            prev,
            msg,
            currentUser.id,
            activeConvId,
            countedUnreadIdsRef.current
          );
          if (res.incrementedUnread) {
            const set = countedUnreadIdsRef.current;
            if (set.size >= MAX_COUNTED_UNREAD_IDS) {
              const oldest = set.values().next().value;
              if (oldest !== undefined) set.delete(oldest);
            }
            set.add(msg.id);
          }
          return res.next;
        });
      }),
      tauriClient.onMessageSeen(({ conversation_id, message_id, seen_by }) => {
        if (conversation_id === selectedConversationIdRef.current) {
          setMessages((prev) =>
            prev.map((m) => (m.id === message_id ? { ...m, seen_by } : m))
          );
        }
      }),
      tauriClient.onConversationUpdated((conv) => {
        setConversations((prev) => {
          const exists = prev.some((c) => c.id === conv.id);
          const next = exists
            ? prev.map((c) => (c.id === conv.id ? conv : c))
            : [conv, ...prev];
          return [...next].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
        });
      }),
      tauriClient.onContactAdded(() => {
        onRefreshContactsAndConversations();
      }),
      tauriClient.onPinsChanged(({ conversation_id }) => {
        if (conversation_id === selectedConversationIdRef.current) {
          tauriClient
            .messageListPinned(conversation_id)
            .then(setPinnedMessages)
            .catch(() => {});
        }
      }),
      tauriClient.onReactionsChanged(({ conversation_id, message_id, reactions }) => {
        if (conversation_id === selectedConversationIdRef.current) {
          setMessages((prev) =>
            prev.map((m) => (m.id === message_id ? { ...m, reactions } : m))
          );
        }
      }),
      tauriClient.onConversationRemoved(({ conversation_id }) => {
        setConversations((prev) => prev.filter((c) => c.id !== conversation_id));
        onConversationRemoved?.(conversation_id);
      }),
    ]);

    unlisteners.then((fns) => {
      if (cancelled) {
        fns.forEach((fn) => fn());
      }
    });

    return () => {
      cancelled = true;
      unlisteners.then((fns) => fns.forEach((fn) => fn()));
    };
  }, [
    userId,
    userRef,
    selectedConversationIdRef,
    conversationsRef,
    mutedConversationIdsRef,
    setOnlineUserIds,
    setTypingByConv,
    setMessages,
    setPinnedMessages,
    setMessageToasts,
    setConversations,
    onRefreshContactsAndConversations,
    onConversationRemoved,
    isViewingHistoricalRef,
    onHistoricalNewMessage,
  ]);
}
