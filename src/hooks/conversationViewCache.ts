import type { MessageDto, PinnedMessageDto } from "../lib/types";
import { hasMoreOlderMessages } from "../lib/ui-polish";

export const MAX_CACHED_CONVERSATIONS = 15;
const MAX_CACHED_MESSAGES_PER_CONVERSATION = 50;

export interface ConversationViewSnapshot {
  messages: MessageDto[];
  pinnedMessages: PinnedMessageDto[];
  hasMoreHistory: boolean;
  syncedAt: number;
}

function degradeExpiredReplyTargets(
  messages: MessageDto[],
  expiredSet: Set<string>
): MessageDto[] {
  return messages
    .filter((m) => !expiredSet.has(m.id))
    .map((m) =>
      m.reply_to && expiredSet.has(m.reply_to.message_id)
        ? {
            ...m,
            reply_to: {
              ...m.reply_to,
              status: "expired" as const,
              text: null,
              quoted_text: null,
              has_attachment: false,
              attachment_mime: null,
              attachment_is_spoiler: false,
            },
          }
        : m
    );
}

/**
 * Bounded RAM-only LRU view cache storing at most 15 verified conversation pages (<= 50 messages each).
 * Never persisted to disk or WebView storage; wiped synchronously on lock, sign-out, leave, or expiry.
 */
export class ConversationViewCache {
  private map = new Map<string, ConversationViewSnapshot>();

  get(conversationId: string): ConversationViewSnapshot | undefined {
    const existing = this.map.get(conversationId);
    if (!existing) return undefined;
    this.map.delete(conversationId);
    this.map.set(conversationId, existing);
    return existing;
  }

  peek(conversationId: string): ConversationViewSnapshot | undefined {
    return this.map.get(conversationId);
  }

  set(conversationId: string, snapshot: ConversationViewSnapshot): void {
    const bounded: ConversationViewSnapshot = {
      ...snapshot,
      messages:
        snapshot.messages.length > MAX_CACHED_MESSAGES_PER_CONVERSATION
          ? snapshot.messages.slice(-MAX_CACHED_MESSAGES_PER_CONVERSATION)
          : snapshot.messages,
    };
    if (this.map.has(conversationId)) {
      this.map.delete(conversationId);
    } else if (this.map.size >= MAX_CACHED_CONVERSATIONS) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey);
      }
    }
    this.map.set(conversationId, bounded);
  }

  evict(conversationId: string): void {
    this.map.delete(conversationId);
  }

  removeByMessageId(messageId: string): void {
    this.evictExpired(null, [messageId]);
  }

  evictExpired(conversationId: string | null, expiredMessageIds: string[]): void {
    if (expiredMessageIds.length === 0) return;
    const expiredSet = new Set(expiredMessageIds);
    const apply = (cid: string, snap: ConversationViewSnapshot) => {
      this.map.set(cid, {
        ...snap,
        messages: degradeExpiredReplyTargets(snap.messages, expiredSet),
        pinnedMessages: snap.pinnedMessages.filter((p) => !expiredSet.has(p.message_id)),
      });
    };
    if (conversationId) {
      const snap = this.map.get(conversationId);
      if (snap) apply(conversationId, snap);
      return;
    }
    for (const [cid, snap] of this.map.entries()) {
      apply(cid, snap);
    }
  }

  clear(): void {
    this.map.clear();
  }

  size(): number {
    return this.map.size;
  }
}

export function createPrewarmController(
  cache: ConversationViewCache,
  loadInitial: (conversationId: string, limit: number) => Promise<{
    messages: MessageDto[];
    pinned_messages: PinnedMessageDto[];
  }>
) {
  let cacheEpoch = 0;
  let inFlightId: string | null = null;

  return {
    invalidateAll() {
      cacheEpoch += 1;
      inFlightId = null;
      cache.clear();
    },
    getInFlightId() {
      return inFlightId;
    },
    getEpoch() {
      return cacheEpoch;
    },
    async prewarm(
      conversationId: string,
      canCommit: () => boolean
    ): Promise<boolean> {
      if (!conversationId || !canCommit()) return false;
      if (inFlightId !== null) return false;
      if (cache.peek(conversationId)) return false;

      const epochAtStart = cacheEpoch;
      inFlightId = conversationId;
      try {
        const { messages: list, pinned_messages: pins } = await loadInitial(conversationId, 50);
        if (cacheEpoch !== epochAtStart || !canCommit()) {
          return false;
        }
        cache.set(conversationId, {
          messages: list,
          pinnedMessages: pins,
          hasMoreHistory: hasMoreOlderMessages(list.length, 50),
          syncedAt: Date.now(),
        });
        return true;
      } catch {
        return false;
      } finally {
        if (inFlightId === conversationId) {
          inFlightId = null;
        }
      }
    },
  };
}

export function createConversationSwitchTracker(cache: ConversationViewCache) {
  let currentSeq = 0;
  return {
    beginSwitch(conversationId: string) {
      currentSeq += 1;
      const seq = currentSeq;
      const cached = cache.get(conversationId);
      if (cached) {
        return {
          seq,
          cacheHit: true,
          loading: false,
          messages: cached.messages,
          pinnedMessages: cached.pinnedMessages,
          hasMoreHistory: cached.hasMoreHistory,
        };
      }
      return {
        seq,
        cacheHit: false,
        loading: true,
        messages: [] as MessageDto[],
        pinnedMessages: [] as PinnedMessageDto[],
        hasMoreHistory: false,
      };
    },
    isCurrent(seq: number): boolean {
      return seq === currentSeq;
    },
  };
}
