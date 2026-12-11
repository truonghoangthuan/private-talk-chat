import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  Film,
  Image as ImageIcon,
  Link2,
  Pin,
  Settings2,
  ShieldCheck,
  Timer,
  Trophy,
  Users,
  X,
} from "lucide-react";
import {
  formatDisappearingTimerLongLabel,
  formatFileSize,
  formatLastActiveLabel,
  formatPinnedTimestamp,
  formatSpoilerMediaLabel,
  maskSpoilersInText,
} from "../../lib/formatting";
const EmojiPickerPopover = lazy(() =>
  import("../common/EmojiPickerPopover").then((m) => ({ default: m.EmojiPickerPopover }))
);
import { formatTimedMuteRemaining, getPresenceMeta, resolveUserDisplayName } from "../../lib/conversations";
import { extractErrorMessage, handleExternalLinkClick, tauriClient } from "../../lib/tauri-client";
import type {
  ConversationAlertMode,
  ConversationDto,
  ConversationLeaderboardDto,
  ConversationSharedItemsDto,
  MessageDto,
  PinnedMessageDto,
  PresenceInfoDto,
  SharedFileItemDto,
  SharedLinkItemDto,
  SharedMediaItemDto,
  TimedMuteDto,
} from "../../lib/types";
import { PinnedMessagesView } from "./PinnedMessagesView";
import type { ProfilePreviewTarget } from "../common/UserProfileCard";

type SharedItemsTab = "media" | "files" | "links";

function extractHttpUrlsClient(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s<>"'`]+/g) ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (let url of matches) {
    url = url.replace(/[.,:;!?]+$/, "");
    if (url.length > 8 && !seen.has(url)) {
      seen.add(url);
      out.push(url);
    }
  }
  return out;
}

export function computeSharedMediaRevision(messages: MessageDto[]): string {
  let count = 0;
  let lastKey = "";
  for (const m of messages) {
    if (m.status !== "verified" || m.is_removed) continue;
    const hasAttachment = m.attachment !== null;
    const hasLink =
      !hasAttachment && Boolean(m.text && /https?:\/\/[^\s<>"'`]+/.test(m.text));
    if (hasAttachment || hasLink) {
      count += 1;
      lastKey = `${m.id}:${m.edited_at ?? m.created_at}`;
    }
  }
  return `${count}:${lastKey}`;
}

export function computeLeaderboardRevision(messages: MessageDto[]): string {
  let count = 0;
  let lastKey = "";
  for (const m of messages) {
    if (m.pending || m.status !== "verified" || m.is_removed || m.system_notice) continue;
    count += 1;
    lastKey = m.id;
  }
  return `${count}:${lastKey}`;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return (name.trim().slice(0, 2) || "?").toUpperCase();
}

function LeaderboardAvatar({
  avatarUrl,
  displayName,
}: {
  avatarUrl: string | null;
  displayName: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [avatarUrl]);
  if (avatarUrl && !failed) {
    return (
      <img
        src={avatarUrl}
        alt={displayName}
        decoding="async"
        onError={() => setFailed(true)}
        className="w-6 h-6 rounded-full object-cover shrink-0 border border-[var(--border-hairline)]"
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className="w-6 h-6 rounded-full bg-[var(--accent-primary)]/15 text-[var(--accent-text)] text-[10px] font-semibold flex items-center justify-center shrink-0"
    >
      {getInitials(displayName)}
    </span>
  );
}

interface VaultInspectorProps {
  open: boolean;
  conversation: ConversationDto;
  currentUserId: string;
  onlineUserIds: Set<string>;
  presenceByUser?: Record<string, PresenceInfoDto>;
  messages: MessageDto[];
  pinnedMessages: PinnedMessageDto[];
  use24Hour?: boolean;
  spoilerResetVersion?: number;
  contactNicknames?: Record<string, string>;
  onEditNickname?: (target: {
    userId: string;
    originalDisplayName: string;
    username: string;
  }) => void;
  onClose: () => void;
  onJumpToMessage: (messageId: string) => void;
  onUnpinMessage: (messageId: string) => Promise<void>;
  onOpenGroupDrawer: () => void;
  alertMode?: ConversationAlertMode;
  onChangeAlertMode?: (mode: ConversationAlertMode) => void;
  timedMute?: TimedMuteDto;
  onSetTimedMute?: (durationHours: 1 | 8 | 24 | null) => void;
  onOpenLightbox?: (messageId: string) => void;
  onSharedMediaLoaded?: (media: SharedMediaItemDto[]) => void;
  onSetDisappearingTimer?: (ttlSeconds: number | null) => Promise<void>;
  onSetBackground?: (imageFilePath: string | null) => Promise<void>;
  quickSendEmoji?: string;
  onChangeQuickSendEmoji?: (emoji: string | null) => Promise<void>;
  initialLeaderboard?: ConversationLeaderboardDto | null;
  initialLeaderboardError?: string | null;
  onAvatarClick?: (target: ProfilePreviewTarget, anchorRect: DOMRect) => void;
}

export function VaultInspector({
  open,
  conversation,
  currentUserId,
  onlineUserIds,
  presenceByUser = {},
  messages,
  pinnedMessages,
  use24Hour = false,
  spoilerResetVersion = 0,
  contactNicknames,
  onEditNickname,
  onClose,
  onJumpToMessage,
  onUnpinMessage,
  onOpenGroupDrawer,
  alertMode = "all",
  onChangeAlertMode,
  timedMute,
  onSetTimedMute,
  onOpenLightbox,
  onSharedMediaLoaded,
  onSetDisappearingTimer,
  onSetBackground,
  quickSendEmoji = "👍",
  onChangeQuickSendEmoji,
  initialLeaderboard = null,
  initialLeaderboardError = null,
  onAvatarClick,
}: VaultInspectorProps) {
  const [safetyExpanded, setSafetyExpanded] = useState(
    () => conversation.is_group && conversation.needs_rekey
  );
  const [sharedTab, setSharedTab] = useState<SharedItemsTab>("media");
  const [sharedItems, setSharedItems] = useState<ConversationSharedItemsDto | null>(null);
  const [leaderboard, setLeaderboard] = useState<ConversationLeaderboardDto | null>(initialLeaderboard);
  const [leaderboardLoading, setLeaderboardLoading] = useState(false);
  const [leaderboardError, setLeaderboardError] = useState<string | null>(initialLeaderboardError);
  const [confirmExecFileId, setConfirmExecFileId] = useState<string | null>(null);
  const [savingFileId, setSavingFileId] = useState<string | null>(null);
  const [sharedActionError, setSharedActionError] = useState<string | null>(null);
  const [showAllMedia, setShowAllMedia] = useState(false);
  const [timerBusy, setTimerBusy] = useState(false);
  const [timerError, setTimerError] = useState<string | null>(null);
  const [bgBusy, setBgBusy] = useState(false);
  const [bgError, setBgError] = useState<string | null>(null);
  const [quickSendPickerOpen, setQuickSendPickerOpen] = useState(false);
  const [quickSendBusy, setQuickSendBusy] = useState(false);
  const [isWideLayout, setIsWideLayout] = useState<boolean>(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(min-width: 1120px)").matches
      : true
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia("(min-width: 1120px)");
    setIsWideLayout(mql.matches);
    const onChange = (e: MediaQueryListEvent) => setIsWideLayout(e.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  const sharedMediaRevision = useMemo(() => computeSharedMediaRevision(messages), [messages]);
  const leaderboardRevision = useMemo(() => computeLeaderboardRevision(messages), [messages]);

  useEffect(() => {
    setSafetyExpanded(conversation.is_group && conversation.needs_rekey);
    setSharedTab("media");
    setSharedItems(null);
    setLeaderboard(null);
    setLeaderboardError(null);
    setLeaderboardLoading(false);
    setConfirmExecFileId(null);
    setSharedActionError(null);
    setShowAllMedia(false);
    setTimerError(null);
    setBgError(null);
  }, [conversation.id, conversation.is_group, conversation.needs_rekey]);

  useEffect(() => {
    if (!open || typeof tauriClient.conversationLeaderboard !== "function") return;
    let cancelled = false;
    setLeaderboardLoading(true);
    setLeaderboardError(null);
    tauriClient
      .conversationLeaderboard(conversation.id)
      .then((res) => {
        if (!cancelled) {
          setLeaderboard(res);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLeaderboardError(extractErrorMessage(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLeaderboardLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, conversation.id, leaderboardRevision, conversation.members.length]);

  useEffect(() => {
    if (!open || typeof tauriClient.conversationListSharedItems !== "function") return;
    let cancelled = false;
    tauriClient
      .conversationListSharedItems(conversation.id)
      .then((res) => {
        if (!cancelled) {
          setSharedItems(res);
          onSharedMediaLoaded?.(res.media);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, conversation.id, sharedMediaRevision, onSharedMediaLoaded]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const liveBlockedIds = useMemo(
    () =>
      new Set(
        messages
          .filter((m) => m.is_removed || m.status !== "verified")
          .map((m) => m.id)
      ),
    [messages]
  );

  const mediaMessages = useMemo(
    () =>
      messages.filter(
        (m) =>
          m.status === "verified" &&
          !m.is_removed &&
          m.attachment !== null &&
          m.attachment.kind !== "file"
      ),
    [messages]
  );

  const mergedMediaItems: SharedMediaItemDto[] = useMemo(() => {
    const byId = new Map<string, SharedMediaItemDto>();
    for (const m of mediaMessages) {
      const att = m.attachment!;
      byId.set(m.id, {
        message_id: m.id,
        sender_id: m.sender_id,
        sender_display_name: m.sender_display_name,
        created_at: m.created_at,
        file_name: att.file_name,
        mime_type: att.mime_type,
        size_bytes: att.size_bytes,
        kind: att.kind === "video" ? "video" : "image",
        is_spoiler: Boolean(att.is_spoiler),
        media_url: att.media_url ?? "",
      });
    }
    for (const item of sharedItems?.media ?? []) {
      if (!liveBlockedIds.has(item.message_id) && !byId.has(item.message_id)) {
        byId.set(item.message_id, item);
      }
    }
    return Array.from(byId.values()).sort((a, b) => b.created_at.localeCompare(a.created_at));
  }, [mediaMessages, sharedItems, liveBlockedIds]);

  const mergedFileItems: SharedFileItemDto[] = useMemo(() => {
    const byId = new Map<string, SharedFileItemDto>();
    for (const m of messages) {
      if (
        m.status === "verified" &&
        !m.is_removed &&
        m.attachment &&
        m.attachment.kind === "file"
      ) {
        byId.set(m.id, {
          message_id: m.id,
          sender_id: m.sender_id,
          sender_display_name: m.sender_display_name,
          created_at: m.created_at,
          file_name: m.attachment.file_name,
          mime_type: m.attachment.mime_type,
          size_bytes: m.attachment.size_bytes,
          is_executable: m.attachment.is_executable,
        });
      }
    }
    for (const item of sharedItems?.files ?? []) {
      if (!liveBlockedIds.has(item.message_id) && !byId.has(item.message_id)) {
        byId.set(item.message_id, item);
      }
    }
    return Array.from(byId.values()).sort((a, b) => b.created_at.localeCompare(a.created_at));
  }, [messages, sharedItems, liveBlockedIds]);

  const mergedLinkItems: SharedLinkItemDto[] = useMemo(() => {
    const byKey = new Map<string, SharedLinkItemDto>();
    const liveMessageIds = new Set(messages.map((m) => m.id));
    for (const m of messages) {
      if (m.status === "verified" && !m.is_removed && m.text) {
        for (const url of extractHttpUrlsClient(maskSpoilersInText(m.text))) {
          byKey.set(`${m.id}:${url}`, {
            message_id: m.id,
            sender_id: m.sender_id,
            sender_display_name: m.sender_display_name,
            created_at: m.created_at,
            url,
          });
        }
      }
    }
    for (const item of sharedItems?.links ?? []) {
      if (!liveMessageIds.has(item.message_id) && !liveBlockedIds.has(item.message_id)) {
        byKey.set(`${item.message_id}:${item.url}`, item);
      }
    }
    return Array.from(byKey.values()).sort((a, b) => b.created_at.localeCompare(a.created_at));
  }, [messages, sharedItems, liveBlockedIds]);

  const handleSaveSharedFile = async (item: SharedFileItemDto) => {
    setSharedActionError(null);
    setSavingFileId(item.message_id);
    try {
      await tauriClient.messageSaveAttachment(conversation.id, item.message_id);
      setConfirmExecFileId(null);
    } catch (err) {
      setSharedActionError(extractErrorMessage(err));
    } finally {
      setSavingFileId(null);
    }
  };

  if (!open) return null;

  const displayedMedia = showAllMedia ? mergedMediaItems : mergedMediaItems.slice(0, 12);

  const content = (
    <aside
      aria-label="Vault Inspector"
      className="w-80 shrink-0 h-full border-l border-[var(--border-hairline)] bg-[var(--bg-surface)] flex flex-col overflow-hidden"
    >
      <div className="h-14 shrink-0 px-4 border-b border-[var(--border-hairline)] flex items-center justify-between">
        <div className="flex items-center gap-2 min-w-0">
          <ShieldCheck className="w-4 h-4 shrink-0 text-[var(--accent-text)]" />
          <h3 className="text-sm font-semibold truncate">Vault Inspector</h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Vault Inspector"
          className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-hairline)]">
        {conversation.is_group && (conversation.avatar_url || conversation.topic) && (
          <section className="p-4 flex items-center gap-3">
            {conversation.avatar_url ? (
              <img
                src={conversation.avatar_url}
                alt={conversation.name ?? "Group avatar"}
                decoding="async"
                className="w-10 h-10 rounded-full object-cover shrink-0 border border-[var(--border-hairline)]"
              />
            ) : (
              <div className="w-10 h-10 rounded-full bg-[var(--accent-primary)]/15 text-[var(--accent-text)] flex items-center justify-center shrink-0">
                <Users className="w-4 h-4" />
              </div>
            )}
            <div className="min-w-0">
              <div className="text-xs font-semibold truncate">
                {conversation.name || "Untitled Group"}
              </div>
              {conversation.topic && (
                <p className="text-[11px] text-[var(--text-muted)] line-clamp-2 mt-0.5">
                  {conversation.topic}
                </p>
              )}
            </div>
          </section>
        )}

        {!conversation.is_self && (
          <section className="p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-1.5">
                  <Timer className="w-3.5 h-3.5" />
                  Disappearing messages
                </h4>
                <p className="text-[11px] text-[var(--text-muted)]">
                  Applies to newly sent messages only
                </p>
              </div>
              {onSetDisappearingTimer &&
              (!conversation.is_group || conversation.host_id === currentUserId) ? (
                <select
                  aria-label="Disappearing messages timer"
                  disabled={timerBusy}
                  value={
                    conversation.disappearing_ttl_seconds == null
                      ? "off"
                      : String(conversation.disappearing_ttl_seconds)
                  }
                  onChange={async (e) => {
                    const raw = e.target.value;
                    const nextTtl = raw === "off" ? null : Number(raw);
                    setTimerError(null);
                    setTimerBusy(true);
                    try {
                      await onSetDisappearingTimer(nextTtl);
                    } catch (err) {
                      setTimerError(extractErrorMessage(err));
                    } finally {
                      setTimerBusy(false);
                    }
                  }}
                  className="px-2 py-1 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-primary)] disabled:opacity-50"
                >
                  <option value="off">Off</option>
                  <option value="3600">1 hour</option>
                  <option value="86400">24 hours</option>
                  <option value="604800">7 days</option>
                </select>
              ) : (
                <span className="text-xs font-medium text-[var(--text-primary)]">
                  {formatDisappearingTimerLongLabel(conversation.disappearing_ttl_seconds)}
                </span>
              )}
            </div>
            {conversation.is_group && conversation.host_id !== currentUserId && (
              <p className="text-[11px] text-[var(--text-muted)]">
                Only the group host can change disappearing messages.
              </p>
            )}
            {timerError && (
              <p className="text-[11px] text-[#EF4444]" role="alert">
                {timerError}
              </p>
            )}
          </section>
        )}

        {onSetBackground && (
          <section className="p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-1.5">
                  <ImageIcon className="w-3.5 h-3.5" />
                  Chat background
                </h4>
                <p className="text-[11px] text-[var(--text-muted)]">
                  End-to-end encrypted for this chat
                </p>
              </div>
              {conversation.background_url && (
                <img
                  src={conversation.background_url}
                  alt="Current chat background preview"
                  decoding="async"
                  className="w-14 h-9 rounded-lg object-cover shrink-0 border border-[var(--border-hairline)]"
                />
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={bgBusy}
                onClick={async () => {
                  const filePath = await tauriClient.pickBackgroundImageFile();
                  if (!filePath) return;
                  setBgError(null);
                  setBgBusy(true);
                  try {
                    await onSetBackground(filePath);
                  } catch (err) {
                    setBgError(extractErrorMessage(err));
                  } finally {
                    setBgBusy(false);
                  }
                }}
                className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition-colors"
              >
                {conversation.background_url ? "Change background" : "Set background"}
              </button>
              {conversation.background_url && (
                <button
                  type="button"
                  disabled={bgBusy}
                  onClick={async () => {
                    setBgError(null);
                    setBgBusy(true);
                    try {
                      await onSetBackground(null);
                    } catch (err) {
                      setBgError(extractErrorMessage(err));
                    } finally {
                      setBgBusy(false);
                    }
                  }}
                  className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition-colors"
                >
                  Reset
                </button>
              )}
            </div>
            {bgError && (
              <p className="text-[11px] text-[#EF4444]" role="alert">
                {bgError}
              </p>
            )}
          </section>
        )}

        {onChangeQuickSendEmoji && (
          <section className="p-4 space-y-2 relative">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Quick-send emoji
                </h4>
                <p className="text-[11px] text-[var(--text-muted)]">
                  Empty-composer send button for this chat
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={quickSendBusy}
                  onClick={() => setQuickSendPickerOpen((v) => !v)}
                  aria-label={`Change quick-send emoji (${quickSendEmoji})`}
                  className="px-2.5 py-1 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm hover:bg-[var(--bg-hover)] disabled:opacity-50"
                >
                  {quickSendEmoji}
                </button>
                {quickSendEmoji !== "👍" && (
                  <button
                    type="button"
                    disabled={quickSendBusy}
                    onClick={async () => {
                      setQuickSendPickerOpen(false);
                      setQuickSendBusy(true);
                      try {
                        await onChangeQuickSendEmoji(null);
                      } finally {
                        setQuickSendBusy(false);
                      }
                    }}
                    className="px-2 py-1 rounded-lg border border-[var(--border-hairline)] text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                  >
                    Reset to 👍
                  </button>
                )}
              </div>
            </div>
            {quickSendPickerOpen && (
              <div className="relative z-20 pt-1">
                <Suspense fallback={null}>
                  <EmojiPickerPopover
                    onSelect={async (emoji) => {
                      setQuickSendPickerOpen(false);
                      setQuickSendBusy(true);
                      try {
                        await onChangeQuickSendEmoji(emoji);
                      } finally {
                        setQuickSendBusy(false);
                      }
                    }}
                    onClose={() => setQuickSendPickerOpen(false)}
                    align="right"
                  />
                </Suspense>
              </div>
            )}
          </section>
        )}

        {onChangeAlertMode && !conversation.is_self && (
          <section className="p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Alerts
                </h4>
                <p className="text-[11px] text-[var(--text-muted)]">
                  {timedMute
                    ? `Muted (${formatTimedMuteRemaining(timedMute.muted_until) ?? "expiring"} left)`
                    : "Per-chat notification policy"}
                </p>
              </div>
              <select
                aria-label="Conversation alert mode"
                value={alertMode}
                onChange={(e) => onChangeAlertMode(e.target.value as ConversationAlertMode)}
                className="px-2 py-1 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-primary)]"
              >
                <option value="all">All Messages</option>
                <option value="mentions_only">Mentions Only</option>
                <option value="muted">Muted</option>
              </select>
            </div>
            {onSetTimedMute && (
              <div className="flex items-center gap-1 flex-wrap">
                {([1, 8, 24] as const).map((hrs) => (
                  <button
                    key={hrs}
                    type="button"
                    onClick={() => onSetTimedMute(hrs)}
                    className="px-2 py-0.5 rounded-md border border-[var(--border-hairline)] text-[10px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    Mute {hrs}h
                  </button>
                ))}
              </div>
            )}
          </section>
        )}
        {/* Shared Media / Files / Links */}
        <section className="p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-1.5">
              {sharedTab === "media" ? (
                <>
                  <ImageIcon className="w-3.5 h-3.5" />
                  Shared Media ({mergedMediaItems.length})
                </>
              ) : sharedTab === "files" ? (
                <>
                  <FileText className="w-3.5 h-3.5" />
                  Shared Files ({mergedFileItems.length})
                </>
              ) : (
                <>
                  <Link2 className="w-3.5 h-3.5" />
                  Shared Links ({mergedLinkItems.length})
                </>
              )}
            </h4>
            {sharedTab === "media" && mergedMediaItems.length > 12 && (
              <button
                type="button"
                onClick={() => setShowAllMedia((v) => !v)}
                className="text-xs font-medium text-[var(--accent-text)] hover:underline"
              >
                {showAllMedia ? "Show less" : `Show all (${mergedMediaItems.length})`}
              </button>
            )}
          </div>

          <div
            role="tablist"
            aria-label="Shared items"
            className="grid grid-cols-3 gap-1 rounded-lg bg-[var(--bg-canvas)] p-1 border border-[var(--border-hairline)]"
          >
            {(
              [
                { id: "media", label: `Media (${mergedMediaItems.length})` },
                { id: "files", label: `Files (${mergedFileItems.length})` },
                { id: "links", label: `Links (${mergedLinkItems.length})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={sharedTab === tab.id}
                onClick={() => {
                  setSharedTab(tab.id);
                  setSharedActionError(null);
                }}
                className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors ${
                  sharedTab === tab.id
                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {sharedActionError && (
            <p className="text-[11px] text-[#EF4444]" role="alert">
              {sharedActionError}
            </p>
          )}

          {sharedTab === "media" &&
            (mergedMediaItems.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">
                No verified media attachments yet.
              </p>
            ) : (
              <div className="grid grid-cols-3 gap-1.5">
                {displayedMedia.map((item) => {
                  const isVideo = item.kind === "video";
                  const isSpoiler = Boolean(item.is_spoiler);
                  return (
                    <button
                      key={item.message_id}
                      type="button"
                      onClick={() => {
                        if (onOpenLightbox) {
                          onOpenLightbox(item.message_id);
                        } else {
                          onJumpToMessage(item.message_id);
                        }
                      }}
                      title={isSpoiler ? formatSpoilerMediaLabel(item.kind) : item.file_name}
                      className="relative aspect-square rounded-lg overflow-hidden border border-[var(--border-hairline)] bg-[var(--bg-surface-elevated)] hover:border-[var(--accent-primary)] transition-colors group"
                    >
                      {isVideo ? (
                        <div
                          className={`w-full h-full flex flex-col items-center justify-center gap-1 text-[var(--text-muted)] ${
                            isSpoiler ? "blur-md brightness-50" : ""
                          }`}
                        >
                          <Film className="w-5 h-5 text-[var(--accent-text)]" />
                          <span className="text-[10px] px-1 truncate max-w-full">
                            {isSpoiler ? formatSpoilerMediaLabel(item.kind) : item.file_name}
                          </span>
                        </div>
                      ) : (
                        <img
                          src={item.media_url}
                          alt={isSpoiler ? formatSpoilerMediaLabel(item.kind) : item.file_name}
                          decoding="async"
                          loading="lazy"
                          className={`w-full h-full object-cover transition-transform ${
                            isSpoiler
                              ? "blur-2xl scale-110 brightness-50 pointer-events-none select-none"
                              : "group-hover:scale-105"
                          }`}
                        />
                      )}
                      {isSpoiler && (
                        <span className="absolute inset-0 flex items-center justify-center text-[10px] font-semibold text-white bg-black/30">
                          Spoiler
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}

          {sharedTab === "files" &&
            (mergedFileItems.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">
                No verified files shared yet.
              </p>
            ) : (
              <ul className="space-y-2 max-h-64 overflow-y-auto">
                {mergedFileItems.map((item) => {
                  const ext = item.file_name.includes(".")
                    ? item.file_name.split(".").pop()?.toUpperCase() ?? "FILE"
                    : "FILE";
                  const confirmingExec = confirmExecFileId === item.message_id;
                  return (
                    <li
                      key={item.message_id}
                      className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 p-2 text-xs space-y-1.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="px-1.5 py-0.5 rounded bg-[var(--accent-primary)]/15 text-[10px] font-bold text-[var(--accent-text)] shrink-0">
                            {ext.slice(0, 4)}
                          </span>
                          <div className="min-w-0">
                            <p className="truncate font-medium text-[var(--text-primary)]">
                              {item.file_name}
                            </p>
                            <p className="text-[10px] text-[var(--text-muted)]">
                              {formatFileSize(item.size_bytes)} ·{" "}
                              {resolveUserDisplayName(
                                item.sender_id,
                                item.sender_display_name,
                                contactNicknames
                              )}{" "}
                              · {formatPinnedTimestamp(item.created_at, use24Hour)}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={savingFileId === item.message_id}
                          onClick={() => {
                            if (item.is_executable && !confirmingExec) {
                              setConfirmExecFileId(item.message_id);
                            } else {
                              void handleSaveSharedFile(item);
                            }
                          }}
                          aria-label={`Save ${item.file_name}`}
                          className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[var(--border-hairline)] hover:border-[var(--accent-primary)]/50 hover:bg-[var(--bg-hover)] text-[11px] font-medium"
                        >
                          <Download className="w-3 h-3" />
                          Save
                        </button>
                      </div>
                      {confirmingExec && (
                        <div className="flex items-center justify-between gap-2 rounded-md bg-[#F59E0B]/10 border border-[#F59E0B]/30 px-2 py-1 text-[11px] text-[#F59E0B]">
                          <span className="flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            Executable file. Save anyway?
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => void handleSaveSharedFile(item)}
                              className="px-1.5 py-0.5 rounded bg-[#F59E0B] text-white font-medium"
                            >
                              Confirm Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmExecFileId(null)}
                              className="px-1.5 py-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            ))}

          {sharedTab === "links" &&
            (mergedLinkItems.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">
                No verified links shared yet.
              </p>
            ) : (
              <ul className="space-y-2 max-h-64 overflow-y-auto">
                {mergedLinkItems.map((item) => (
                  <li
                    key={`${item.message_id}:${item.url}`}
                    className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 p-2 text-xs space-y-1"
                  >
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => handleExternalLinkClick(e, item.url)}
                      className="flex items-center gap-1.5 font-medium text-[var(--accent-text)] hover:underline break-all"
                    >
                      <ExternalLink className="w-3 h-3 shrink-0" />
                      <span className="truncate">{item.url}</span>
                    </a>
                    <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                      <span>
                        {resolveUserDisplayName(
                          item.sender_id,
                          item.sender_display_name,
                          contactNicknames
                        )}{" "}
                        · {formatPinnedTimestamp(item.created_at, use24Hour)}
                      </span>
                      <button
                        type="button"
                        onClick={() => onJumpToMessage(item.message_id)}
                        className="font-medium text-[var(--accent-text)] hover:underline"
                      >
                        Jump to message
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            ))}
        </section>

        {/* Pinned Messages */}
        <section className="p-4 space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-1.5">
              <Pin className="w-3.5 h-3.5" />
              Pinned Messages ({pinnedMessages.length})
            </h4>
          </div>
          <div className="max-h-72 overflow-y-auto -mx-2">
            <PinnedMessagesView
              pinnedMessages={pinnedMessages}
              currentUserId={currentUserId}
              onJumpToMessage={onJumpToMessage}
              onUnpinMessage={onUnpinMessage}
              compact
              use24Hour={use24Hour}
              spoilerResetVersion={spoilerResetVersion}
              contactNicknames={contactNicknames}
            />
          </div>
        </section>

        {/* Conversation Leaderboard */}
        <section className="p-4 space-y-2.5" aria-label="Conversation Leaderboard">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-1.5">
              <Trophy className="w-3.5 h-3.5 text-[#F59E0B]" />
              Leaderboard
            </h4>
            {leaderboard && (
              <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                {leaderboard.total_messages} total
              </span>
            )}
          </div>
          {leaderboardError ? (
            <p className="text-xs text-[#EF4444]" role="alert">
              {leaderboardError}
            </p>
          ) : leaderboardLoading && !leaderboard ? (
            <p className="text-xs text-[var(--text-muted)]">Loading leaderboard...</p>
          ) : leaderboard && leaderboard.entries.length > 0 ? (
            <ol className="space-y-1.5 max-h-60 overflow-y-auto">
              {leaderboard.entries.map((entry) => {
                const resolvedName = resolveUserDisplayName(
                  entry.user_id,
                  entry.display_name,
                  contactNicknames
                );
                return (
                  <li
                    key={entry.user_id}
                    className="flex items-center justify-between gap-2 text-xs py-1 rounded-lg px-1.5 hover:bg-[var(--bg-hover)]/60 transition-colors"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-6 shrink-0 text-[11px] font-semibold tabular-nums text-[var(--text-muted)]">
                        #{entry.rank}
                      </span>
                      {entry.user_id !== currentUserId && onAvatarClick ? (
                        <button
                          type="button"
                          data-profile-preview-trigger="true"
                          aria-label={`View profile for ${resolvedName}`}
                          onClick={(e) =>
                            onAvatarClick(
                              {
                                userId: entry.user_id,
                                username: entry.username,
                                displayName: resolvedName,
                                avatarUrl: entry.avatar_url,
                              },
                              e.currentTarget.getBoundingClientRect()
                            )
                          }
                          className="rounded-full shrink-0 hover:opacity-90 focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)] cursor-pointer"
                        >
                          <LeaderboardAvatar
                            avatarUrl={entry.avatar_url}
                            displayName={resolvedName}
                          />
                        </button>
                      ) : (
                        <LeaderboardAvatar
                          avatarUrl={entry.avatar_url}
                          displayName={resolvedName}
                        />
                      )}
                      <span
                        className="truncate font-medium text-[var(--text-primary)]"
                        title={
                          contactNicknames?.[entry.user_id]
                            ? `${entry.display_name} (@${entry.username})`
                            : `@${entry.username}`
                        }
                      >
                        {resolvedName}
                        {entry.user_id === currentUserId ? " (You)" : ""}
                      </span>
                    </div>
                    <span className="shrink-0 tabular-nums font-semibold text-[var(--text-primary)]">
                      {entry.message_count}{" "}
                      <span className="font-normal text-[10px] text-[var(--text-muted)]">
                        {entry.message_count === 1 ? "msg" : "msgs"}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="text-xs text-[var(--text-muted)]">No members to rank yet.</p>
          )}
        </section>

        {/* Members & Group Controls */}
        <section className="p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5" />
              Members ({conversation.members.length})
            </h4>
            {conversation.is_group && (
              <button
                type="button"
                onClick={onOpenGroupDrawer}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--border-hairline)] hover:border-[var(--accent-primary)]/50 hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
              >
                <Settings2 className="w-3 h-3" />
                Manage
              </button>
            )}
          </div>
          <ul className="space-y-1.5">
            {conversation.members.map((member) => {
              const memberPresence = presenceByUser[member.user_id] ?? {
                availability:
                  member.is_online || onlineUserIds.has(member.user_id)
                    ? member.availability !== "offline"
                      ? member.availability
                      : ("available" as const)
                    : ("offline" as const),
                status_note: member.status_note,
              };
              const meta = getPresenceMeta(memberPresence.availability);
              const memberDisplayName = resolveUserDisplayName(
                member.user_id,
                member.display_name,
                contactNicknames
              );
              return (
                <li
                  key={member.user_id}
                  className="flex items-center justify-between gap-2 text-xs py-1"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      aria-hidden="true"
                      className={`w-2 h-2 rounded-full shrink-0 ${meta.dotClass}`}
                    />
                    {member.user_id !== currentUserId && onAvatarClick ? (
                      <button
                        type="button"
                        data-profile-preview-trigger="true"
                        aria-label={`View profile for ${memberDisplayName}`}
                        onClick={(e) =>
                          onAvatarClick(
                            {
                              userId: member.user_id,
                              username: member.username,
                              displayName: memberDisplayName,
                              avatarUrl: member.avatar_url,
                            },
                            e.currentTarget.getBoundingClientRect()
                          )
                        }
                        className="rounded-full shrink-0 hover:opacity-90 focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)] cursor-pointer"
                      >
                        <LeaderboardAvatar
                          avatarUrl={member.avatar_url}
                          displayName={memberDisplayName}
                        />
                      </button>
                    ) : (
                      <LeaderboardAvatar
                        avatarUrl={member.avatar_url}
                        displayName={memberDisplayName}
                      />
                    )}
                    <div className="min-w-0">
                      <span
                        className="truncate font-medium text-[var(--text-primary)] block"
                        title={
                          contactNicknames?.[member.user_id]
                            ? `${member.display_name} (@${member.username})`
                            : `@${member.username}`
                        }
                      >
                        {memberDisplayName}
                        {member.user_id === currentUserId ? " (You)" : ""}
                      </span>
                      {memberPresence.status_note ? (
                        <span className="truncate text-[10px] text-[var(--text-muted)] block">
                          {memberPresence.status_note}
                        </span>
                      ) : (
                        memberPresence.availability === "offline" &&
                        (() => {
                          const lastActive = formatLastActiveLabel(member.last_active_at);
                          return lastActive ? (
                            <span className="truncate text-[10px] text-[var(--text-muted)] block">
                              {lastActive}
                            </span>
                          ) : null;
                        })()
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {member.user_id !== currentUserId && onEditNickname && (
                      <button
                        type="button"
                        onClick={() =>
                          onEditNickname({
                            userId: member.user_id,
                            originalDisplayName: member.display_name,
                            username: member.username,
                          })
                        }
                        aria-label={`Set local nickname for ${member.username}`}
                        title="Set local nickname"
                        className="px-1.5 py-0.5 rounded text-[10px] font-medium text-[var(--text-muted)] hover:text-[var(--accent-text)] hover:bg-[var(--bg-hover)]"
                      >
                        {contactNicknames?.[member.user_id] ? "Edit" : "Nickname"}
                      </button>
                    )}
                    {member.is_host && (
                      <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-medium bg-[var(--accent-primary)]/15 text-[var(--accent-text)]">
                        Host
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>

        {/* Collapsible Channel Safety Verification */}
        <section className="p-4 space-y-2">
          <button
            type="button"
            onClick={() => setSafetyExpanded((v) => !v)}
            aria-expanded={safetyExpanded}
            className="w-full flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
          >
            <span className="flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-[var(--status-online)]" />
              Channel Safety Seal
            </span>
            {safetyExpanded ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
          </button>
          {safetyExpanded && (
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-elevated)] p-3 space-y-1.5 text-xs">
              <p className="text-[var(--text-muted)]">
                ChaCha20-Poly1305 AEAD + Ed25519 signatures (Epoch{" "}
                {conversation.current_epoch}).
              </p>
              {conversation.is_group && conversation.needs_rekey && (
                <p className="text-[#F59E0B] font-medium">
                  Pending key rotation (rotates automatically on next message).
                </p>
              )}
              {conversation.channel_fingerprint && (
                <div className="font-mono text-[11px] break-all text-[var(--text-primary)] select-text pt-1">
                  {conversation.channel_fingerprint}
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </aside>
  );

  if (isWideLayout) {
    return <div className="flex h-full">{content}</div>;
  }

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/45 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div className="h-full" onClick={(e) => e.stopPropagation()}>
        {content}
      </div>
    </div>
  );
}
