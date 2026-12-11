import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Archive,
  ArchiveRestore,
  Ban,
  Bell,
  BellOff,
  Bookmark,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock,
  MessageSquarePlus,
  NotebookPen,
  PanelLeftClose,
  Pin,
  Search,
  Timer,
  UserMinus,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import type {
  ContactDto,
  ContactRequestResultDto,
  ContactRequestsOverviewDto,
  ConversationDto,
  ConversationAlertMode,
  PresenceInfoDto,
  SavedBookmarkDto,
  TimedMuteDto,
  TypingUserDto,
} from "../../lib/types";
import { extractErrorMessage } from "../../lib/tauri-client";
import {
  formatDisappearingTimerLabel,
  formatLastActiveLabel,
  formatSidebarTimestamp,
  maskSpoilersInText,
} from "../../lib/formatting";
import {
  filterConversationsByTab,
  getPresenceMeta,
  resolveUserDisplayName,
  type SidebarConversationFilter,
} from "../../lib/conversations";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import {
  buildConversationPreviewLabel,
  filterConversations,
  getConversationTitle,
  getDraft,
  isConversationUnreadForDisplay,
  sortContactsForSidebar,
  sortConversationsForSidebar,
} from "../../lib/ui-polish";

export type SidebarTab = "conversations" | "contacts" | "saved";

export const PREWARM_DWELL_MS = 150;
const EMPTY_TYPING_USERS: TypingUserDto[] = [];

interface SidebarRowProps {
  conv: ConversationDto;
  currentUserId: string;
  active: boolean;
  online: boolean;
  typingUsers: TypingUserDto[];
  peerAvailability: PresenceInfoDto["availability"];
  isPinned: boolean;
  isMuted: boolean;
  isManuallyUnread: boolean;
  draftText: string;
  use24Hour: boolean;
  contactNicknames?: Record<string, string>;
  groupAvatarFailed: boolean;
  peerAvatarFailed: boolean;
  onSelectConversation: (conversationId: string) => void;
  onToggleMuted: (e: React.MouseEvent, conversationId: string) => void;
  onToggleManuallyUnread: (e: React.MouseEvent, conversationId: string) => void;
  onTogglePinned: (e: React.MouseEvent, conversationId: string) => void;
  onOpenContextMenu: (x: number, y: number, conv: ConversationDto) => void;
  onAvatarError: (url: string) => void;
  onPrewarmConversation?: (conversationId: string) => void;
}

export const SidebarRow = memo(function SidebarRow({
  conv,
  currentUserId,
  active,
  online,
  typingUsers,
  peerAvailability,
  isPinned,
  isMuted,
  isManuallyUnread,
  draftText,
  use24Hour,
  contactNicknames,
  groupAvatarFailed,
  peerAvatarFailed,
  onSelectConversation,
  onToggleMuted,
  onToggleManuallyUnread,
  onTogglePinned,
  onOpenContextMenu,
  onAvatarError,
  onPrewarmConversation,
}: SidebarRowProps) {
  const prewarmTimerRef = useRef<number | null>(null);

  const cancelPrewarm = useCallback(() => {
    if (prewarmTimerRef.current !== null) {
      window.clearTimeout(prewarmTimerRef.current);
      prewarmTimerRef.current = null;
    }
  }, []);

  const armPrewarm = useCallback(() => {
    if (active || !onPrewarmConversation || prewarmTimerRef.current !== null) return;
    prewarmTimerRef.current = window.setTimeout(() => {
      prewarmTimerRef.current = null;
      onPrewarmConversation(conv.id);
    }, PREWARM_DWELL_MS);
  }, [active, conv.id, onPrewarmConversation]);

  useEffect(() => cancelPrewarm, [cancelPrewarm]);
  const typing = typingUsers.filter((t) => t.user_id !== currentUserId);
  const title = getConversationTitle(conv, currentUserId, contactNicknames);
  const peer = !conv.is_group
    ? conv.members.find((m) => m.user_id !== currentUserId)
    : undefined;
  const peerAvatarUrl = peer?.avatar_url;
  const showPeerAvatar = Boolean(peerAvatarUrl && !peerAvatarFailed);
  const previewLabel = buildConversationPreviewLabel(conv.latest_preview, draftText);
  const rowTimestamp = formatSidebarTimestamp(
    conv.latest_timestamp || conv.updated_at,
    new Date(),
    use24Hour
  );

  return (
    <div
      onMouseEnter={armPrewarm}
      onMouseLeave={cancelPrewarm}
      onContextMenu={(e) => {
        e.preventDefault();
        onOpenContextMenu(e.clientX, e.clientY, conv);
      }}
      className={`group relative w-full flex items-center px-1 py-0.5 rounded-xl transition-colors ${
        active
          ? "bg-[var(--accent-primary)]/15 text-[var(--text-primary)]"
          : "hover:bg-[var(--bg-hover)] text-[var(--text-primary)]"
      }`}
    >
      <button
        type="button"
        onFocus={armPrewarm}
        onBlur={cancelPrewarm}
        onClick={() => {
          cancelPrewarm();
          onSelectConversation(conv.id);
        }}
        onKeyDown={(e) => {
          if ((e.key === "F10" && e.shiftKey) || e.key === "ContextMenu") {
            e.preventDefault();
            const rect = e.currentTarget.getBoundingClientRect();
            onOpenContextMenu(rect.right - 20, rect.top + rect.height / 2, conv);
          }
        }}
        aria-current={active || undefined}
        className="ui-focus-ring-inset flex-1 flex items-center gap-3 min-w-0 px-2 py-2 rounded-xl text-left"
      >
        <div className="relative shrink-0">
          {conv.is_group && conv.avatar_url && !groupAvatarFailed ? (
            <img
              src={conv.avatar_url}
              alt={title}
              decoding="async"
              onError={() => onAvatarError(conv.avatar_url!)}
              className="w-9 h-9 rounded-full object-cover"
            />
          ) : showPeerAvatar && peerAvatarUrl ? (
            <img
              src={peerAvatarUrl}
              alt={title}
              decoding="async"
              onError={() => onAvatarError(peerAvatarUrl)}
              className="w-9 h-9 rounded-full object-cover"
            />
          ) : (
            <div className="w-9 h-9 rounded-full bg-[var(--accent-primary)]/20 text-[var(--accent-text)] text-xs font-semibold flex items-center justify-center">
              {conv.is_self ? (
                <NotebookPen className="w-4 h-4" />
              ) : conv.is_group ? (
                <Users className="w-4 h-4" />
              ) : (
                title.slice(0, 2).toUpperCase()
              )}
            </div>
          )}
          {!conv.is_self && (
            <span
              className={`absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full ring-2 ring-[var(--bg-surface)] ${
                conv.is_group
                  ? online
                    ? "bg-[var(--status-online)]"
                    : "bg-slate-500"
                  : getPresenceMeta(peerAvailability).dotClass
              }`}
            />
          )}
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1 min-w-0">
              {isPinned && (
                <Pin
                  className="w-3 h-3 shrink-0 text-[var(--accent-text)]"
                  aria-label="Pinned"
                />
              )}
              <span className="text-[0.84375rem] leading-5 font-semibold truncate">{title}</span>
              {formatDisappearingTimerLabel(conv.disappearing_ttl_seconds) && (
                <Timer
                  className="w-3 h-3 shrink-0 text-[var(--status-warning-text)]"
                  aria-label={`Disappearing messages ${formatDisappearingTimerLabel(conv.disappearing_ttl_seconds)}`}
                />
              )}
              {isMuted && (
                <BellOff
                  className="w-3 h-3 shrink-0 text-[var(--text-muted)]"
                  aria-label="Muted"
                />
              )}
            </span>
            <span className="flex items-center gap-1.5 shrink-0">
              {rowTimestamp && (
                <span className="text-xs tabular-nums text-[var(--text-muted)]">
                  {rowTimestamp}
                </span>
              )}
              {conv.unread_attention_message_ids.length > 0 && (
                <span
                  className="shrink-0 min-w-4 h-4 px-1 rounded-full bg-[var(--accent-primary)]/15 text-[var(--accent-text)] text-xs font-bold flex items-center justify-center tabular-nums"
                  aria-label={`${conv.unread_attention_message_ids.length} unread mentions or replies`}
                  title={`${conv.unread_attention_message_ids.length} unread mentions or replies`}
                >
                  @
                </span>
              )}
              {conv.unread_count > 0 && (
                <span
                  className={`shrink-0 min-w-4 h-4 px-1 rounded-full text-xs font-bold flex items-center justify-center tabular-nums ${
                    isMuted
                      ? "bg-[var(--bg-hover)] text-[var(--text-muted)]"
                      : "bg-[var(--accent-primary)] text-white"
                  }`}
                >
                  {conv.unread_count > 99 ? "99+" : conv.unread_count}
                </span>
              )}
              {conv.unread_count === 0 && isManuallyUnread && (
                <span
                  className={`shrink-0 w-2.5 h-2.5 rounded-full ${
                    isMuted ? "bg-[var(--text-muted)]" : "bg-[var(--accent-primary)]"
                  }`}
                  title="Marked unread"
                  aria-label="Marked unread"
                />
              )}
            </span>
          </div>

          {typing.length > 0 ? (
            <p className="text-xs italic text-[var(--status-online-text)] truncate">
              {typing
                .map((t) => resolveUserDisplayName(t.user_id, t.display_name, contactNicknames))
                .join(", ")}{" "}
              typing...
            </p>
          ) : (
            <p
              className={`text-xs truncate ${
                previewLabel.isDraft
                  ? "text-[var(--status-warning-text)] font-medium"
                  : "text-[var(--text-muted)]"
              }`}
            >
              {previewLabel.text}
            </p>
          )}
        </div>
      </button>
      <div className="absolute right-2 top-1/2 -translate-y-1/2 z-10 flex items-center gap-0.5 rounded-lg bg-[var(--bg-surface-elevated)]/95 border border-[var(--border-elevated)] shadow-[var(--shadow-elevated)] px-1 py-0.5 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto transition-opacity">
        {!conv.is_self && (
          <button
            type="button"
            onClick={(e) => onToggleMuted(e, conv.id)}
            title={isMuted ? "Unmute conversation" : "Mute conversation"}
            aria-pressed={isMuted}
            className={`ui-icon-btn-sm ${
              isMuted
                ? "!text-[var(--text-primary)]"
                : "hover:!text-[var(--accent-text)]"
            }`}
          >
            {isMuted ? (
              <BellOff className="w-3.5 h-3.5" />
            ) : (
              <Bell className="w-3.5 h-3.5" />
            )}
          </button>
        )}
        {!conv.is_self && conv.unread_count === 0 && (
          <button
            type="button"
            onClick={(e) => onToggleManuallyUnread(e, conv.id)}
            title={isManuallyUnread ? "Mark as read" : "Mark as unread"}
            aria-pressed={isManuallyUnread}
            className={`ui-icon-btn-sm ${
              isManuallyUnread
                ? "!text-[var(--accent-text)]"
                : "hover:!text-[var(--accent-text)]"
            }`}
          >
            <Circle className={`w-3.5 h-3.5 ${isManuallyUnread ? "fill-current" : ""}`} />
          </button>
        )}
        <button
          type="button"
          onClick={(e) => onTogglePinned(e, conv.id)}
          title={isPinned ? "Unpin conversation" : "Pin conversation to top"}
          aria-pressed={isPinned}
          className={`ui-icon-btn-sm ${
            isPinned
              ? "!text-[var(--accent-text)]"
              : "hover:!text-[var(--accent-text)]"
          }`}
        >
          <Pin className={`w-3.5 h-3.5 ${isPinned ? "fill-current" : ""}`} />
        </button>
      </div>
    </div>
  );
});

interface SidebarProps {
  currentUserId: string;
  contacts: ContactDto[];
  contactRequests?: ContactRequestsOverviewDto;
  conversations: ConversationDto[];
  selectedConversationId: string | null;
  onlineUserIds: Set<string>;
  presenceByUser?: Record<string, PresenceInfoDto>;
  typingByConversation: Record<string, TypingUserDto[]>;
  mutedConversationIds: string[];
  pinnedConversationIds?: string[];
  /** Conversations flagged "mark as unread" despite having zero real unread messages (issue #86). */
  manuallyUnreadConversationIds: string[];
  /** Unsent per-conversation composer drafts, so the preview line can surface "Draft: ..." (issue #84). */
  drafts: Record<string, string>;
  use24Hour?: boolean;
  statusDock?: ReactNode;
  activeTab: SidebarTab;
  onTabChange: (tab: SidebarTab) => void;
  onToggleMuted: (conversationId: string) => void;
  conversationAlertModes?: Record<string, ConversationAlertMode>;
  onSetConversationAlertMode?: (conversationId: string, mode: ConversationAlertMode) => void;
  onTogglePinned?: (conversationId: string) => void;
  onToggleManuallyUnread: (conversationId: string) => void;
  /** Bulk "mark all as read" action (issue #96) — clears every real and manually-flagged unread conversation. */
  onMarkAllRead: () => Promise<void>;
  onAddContactByUsername: (username: string) => Promise<ContactRequestResultDto | void>;
  onRespondContactRequest?: (requesterId: string, accept: boolean) => Promise<void>;
  onCancelContactRequest?: (recipientId: string) => Promise<void>;
  onRemoveContact?: (contactUserId: string) => Promise<void>;
  onBlockUser?: (targetUserId: string) => Promise<void>;
  onUnblockUser?: (targetUserId: string) => Promise<void>;
  onStartDirectChat: (contactUserId: string) => Promise<void>;
  onSelectConversation: (conversationId: string) => void;
  onOpenCreateGroup: () => void;
  onOpenGroupSettings?: (conversationId: string) => void;
  onLeaveGroup?: (conversationId: string) => void;
  savedBookmarks?: SavedBookmarkDto[];
  onJumpToBookmark?: (conversationId: string, messageId: string) => void;
  onRemoveBookmark?: (conversationId: string, messageId: string) => void;
  archivedConversationIds?: string[];
  timedMutes?: Record<string, TimedMuteDto>;
  onToggleArchived?: (conversationId: string) => void;
  onSetTimedMute?: (conversationId: string, durationHours: 1 | 8 | 24 | null) => void;
  onOpenNoteToSelf?: () => Promise<void>;
  contactNicknames?: Record<string, string>;
  defaultBlockedExpanded?: boolean;
  onEditNickname?: (target: {
    userId: string;
    originalDisplayName: string;
    username: string;
  }) => void;
  onCollapseSidebar?: () => void;
  onPrewarmConversation?: (conversationId: string) => void;
}

export interface BuildConversationContextMenuOptions {
  conv: ConversationDto;
  isPinned: boolean;
  isMuted: boolean;
  isManuallyUnread: boolean;
  isArchived: boolean;
  timedMute?: TimedMuteDto;
  alertMode: ConversationAlertMode;
  onToggleManuallyUnread: (conversationId: string) => void;
  onToggleMuted: (conversationId: string) => void;
  onTogglePinned?: (conversationId: string) => void;
  onToggleArchived?: (conversationId: string) => void;
  onSetTimedMute?: (conversationId: string, durationHours: 1 | 8 | 24 | null) => void;
  onSetConversationAlertMode?: (conversationId: string, mode: ConversationAlertMode) => void;
  onOpenGroupSettings?: (conversationId: string) => void;
  onLeaveGroup?: (conversationId: string) => void;
}

export function buildConversationContextMenuItems({
  conv,
  isPinned,
  isMuted,
  isManuallyUnread,
  isArchived,
  timedMute,
  alertMode,
  onToggleManuallyUnread,
  onToggleMuted,
  onTogglePinned,
  onToggleArchived,
  onSetTimedMute,
  onSetConversationAlertMode,
  onOpenGroupSettings,
  onLeaveGroup,
}: BuildConversationContextMenuOptions): ContextMenuItem[] {
  return [
    ...(!conv.is_self && conv.unread_count === 0
      ? [
          {
            id: "toggle-unread",
            label: isManuallyUnread ? "Mark as read" : "Mark as unread",
            icon: <Circle className="w-3.5 h-3.5" />,
            onSelect: () => onToggleManuallyUnread(conv.id),
          },
        ]
      : []),
    {
      id: "toggle-pin",
      label: isPinned ? "Unpin conversation" : "Pin to top",
      icon: <Pin className="w-3.5 h-3.5" />,
      onSelect: () => onTogglePinned?.(conv.id),
    },
    ...(onToggleArchived
      ? [
          {
            id: "toggle-archive",
            label: isArchived ? "Unarchive chat" : "Archive chat",
            icon: isArchived ? (
              <ArchiveRestore className="w-3.5 h-3.5" />
            ) : (
              <Archive className="w-3.5 h-3.5" />
            ),
            onSelect: () => onToggleArchived(conv.id),
          },
        ]
      : []),
    ...(!conv.is_self && onSetTimedMute
      ? [
          {
            id: "mute-1h",
            label: timedMute ? "Mute for 1 hour (reset)" : "Mute for 1 hour",
            icon: <Clock className="w-3.5 h-3.5" />,
            onSelect: () => onSetTimedMute(conv.id, 1),
          },
          {
            id: "mute-8h",
            label: "Mute for 8 hours",
            icon: <Clock className="w-3.5 h-3.5" />,
            onSelect: () => onSetTimedMute(conv.id, 8),
          },
          {
            id: "mute-24h",
            label: "Mute for 24 hours",
            icon: <Clock className="w-3.5 h-3.5" />,
            onSelect: () => onSetTimedMute(conv.id, 24),
          },
        ]
      : []),
    ...(!conv.is_self && onSetConversationAlertMode
      ? [
          {
            id: "alert-all",
            label: alertMode === "all" ? "Alerts: All Messages ✓" : "Alerts: All Messages",
            icon: <Bell className="w-3.5 h-3.5" />,
            onSelect: () => onSetConversationAlertMode(conv.id, "all"),
          },
          {
            id: "alert-mentions",
            label:
              alertMode === "mentions_only"
                ? "Alerts: Mentions Only ✓"
                : "Alerts: Mentions Only",
            icon: <Bell className="w-3.5 h-3.5" />,
            onSelect: () => onSetConversationAlertMode(conv.id, "mentions_only"),
          },
          {
            id: "alert-muted",
            label: alertMode === "muted" ? "Alerts: Muted ✓" : "Alerts: Muted",
            icon: <BellOff className="w-3.5 h-3.5" />,
            onSelect: () => onSetConversationAlertMode(conv.id, "muted"),
          },
        ]
      : !conv.is_self
      ? [
          {
            id: "toggle-mute",
            label: isMuted ? "Unmute" : "Mute",
            icon: isMuted ? <Bell className="w-3.5 h-3.5" /> : <BellOff className="w-3.5 h-3.5" />,
            onSelect: () => onToggleMuted(conv.id),
          },
        ]
      : []),
    ...(conv.is_group && onOpenGroupSettings
      ? [
          {
            id: "group-settings",
            label: "Group Settings",
            icon: <Users className="w-3.5 h-3.5" />,
            onSelect: () => onOpenGroupSettings(conv.id),
          },
        ]
      : []),
    ...(conv.is_group && onLeaveGroup
      ? [
          {
            id: "leave-group",
            label: "Leave Group",
            danger: true,
            onSelect: () => onLeaveGroup(conv.id),
          },
        ]
      : []),
  ];
}

export const Sidebar = memo(function Sidebar({
  currentUserId,
  contacts,
  contactRequests = { incoming: [], outgoing: [], blocked: [] },
  conversations,
  selectedConversationId,
  onlineUserIds,
  presenceByUser = {},
  typingByConversation,
  mutedConversationIds,
  pinnedConversationIds = [],
  manuallyUnreadConversationIds,
  drafts,
  use24Hour = false,
  statusDock,
  activeTab,
  onTabChange,
  onToggleMuted,
  conversationAlertModes = {},
  onSetConversationAlertMode,
  onTogglePinned,
  onToggleManuallyUnread,
  onMarkAllRead,
  onAddContactByUsername,
  onRespondContactRequest,
  onCancelContactRequest,
  onRemoveContact,
  onBlockUser,
  onUnblockUser,
  onStartDirectChat,
  onSelectConversation,
  onOpenCreateGroup,
  onOpenGroupSettings,
  onLeaveGroup,
  savedBookmarks = [],
  onJumpToBookmark,
  onRemoveBookmark,
  archivedConversationIds = [],
  timedMutes = {},
  onToggleArchived,
  onSetTimedMute,
  onOpenNoteToSelf,
  contactNicknames,
  defaultBlockedExpanded = false,
  onEditNickname,
  onCollapseSidebar,
  onPrewarmConversation,
}: SidebarProps) {
  const [usernameInput, setUsernameInput] = useState("");
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchNotice, setSearchNotice] = useState<string | null>(null);
  const [contactError, setContactError] = useState<string | null>(null);
  const [startingContactId, setStartingContactId] = useState<string | null>(null);
  const [busyContactActionId, setBusyContactActionId] = useState<string | null>(null);
  const [blockedExpanded, setBlockedExpanded] = useState(defaultBlockedExpanded);
  const [searching, setSearching] = useState(false);
  const [failedAvatars, setFailedAvatars] = useState<Set<string>>(new Set());
  const [conversationQuery, setConversationQuery] = useState("");
  const [convFilter, setConvFilter] = useState<SidebarConversationFilter>("all");
  const unreadCountId = useId();
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [menuState, setMenuState] = useState<{
    x: number;
    y: number;
    conv: ConversationDto;
  } | null>(null);
  const pinnedIds = pinnedConversationIds;

  const handleTogglePinned = useCallback(
    (e: React.MouseEvent, conversationId: string) => {
      e.preventDefault();
      e.stopPropagation();
      onTogglePinned?.(conversationId);
    },
    [onTogglePinned]
  );

  const handleToggleMuted = useCallback(
    (e: React.MouseEvent, conversationId: string) => {
      e.preventDefault();
      e.stopPropagation();
      onToggleMuted(conversationId);
    },
    [onToggleMuted]
  );

  const handleToggleManuallyUnread = useCallback(
    (e: React.MouseEvent, conversationId: string) => {
      e.preventDefault();
      e.stopPropagation();
      onToggleManuallyUnread(conversationId);
    },
    [onToggleManuallyUnread]
  );

  const handleOpenRowMenu = useCallback(
    (x: number, y: number, conv: ConversationDto) => {
      setMenuState({ x, y, conv });
    },
    []
  );

  const handleMarkAllRead = async () => {
    if (markingAllRead) return;
    setMarkingAllRead(true);
    try {
      await onMarkAllRead();
    } finally {
      setMarkingAllRead(false);
    }
  };

  const markAvatarFailed = useCallback((url: string) => {
    setFailedAvatars((prev) => {
      if (prev.has(url)) return prev;
      const next = new Set(prev);
      next.add(url);
      return next;
    });
  }, []);

  const handleAddContact = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = usernameInput.trim();
    if (!trimmed) return;
    setSearchError(null);
    setSearchNotice(null);
    setSearching(true);
    try {
      const res = await onAddContactByUsername(trimmed);
      setUsernameInput("");
      if (res && res.status === "pending") {
        setSearchNotice(`Contact request sent to @${res.contact.username}.`);
      }
    } catch (err) {
      setSearchError(extractErrorMessage(err));
    } finally {
      setSearching(false);
    }
  };

  const runContactAction = async (id: string, fn: () => Promise<void>) => {
    if (busyContactActionId) return;
    setContactError(null);
    setBusyContactActionId(id);
    try {
      await fn();
    } catch (err) {
      setContactError(extractErrorMessage(err));
    } finally {
      setBusyContactActionId(null);
    }
  };

  const handleStartDirectChat = async (contactId: string) => {
    if (startingContactId) return;
    setContactError(null);
    setStartingContactId(contactId);
    try {
      await onStartDirectChat(contactId);
    } catch (err) {
      setContactError(extractErrorMessage(err));
    } finally {
      setStartingContactId(null);
    }
  };

  const isConversationOnline = (conv: ConversationDto) => {
    if (conv.is_group) {
      return conv.members.some(
        (m) => m.user_id !== currentUserId && (m.is_online || onlineUserIds.has(m.user_id))
      );
    }
    const peer = conv.members.find((m) => m.user_id !== currentUserId);
    return peer ? peer.is_online || onlineUserIds.has(peer.user_id) : false;
  };

  const filteredConversations = useMemo(
    () => filterConversations(conversations, conversationQuery, currentUserId, contactNicknames),
    [conversations, conversationQuery, currentUserId, contactNicknames]
  );
  const visibleConversations = useMemo(
    () =>
      filterConversationsByTab(
        filteredConversations,
        convFilter,
        archivedConversationIds,
        manuallyUnreadConversationIds
      ),
    [filteredConversations, convFilter, archivedConversationIds, manuallyUnreadConversationIds]
  );
  const orderedConversations = useMemo(
    () => sortConversationsForSidebar(visibleConversations, pinnedIds),
    [visibleConversations, pinnedIds]
  );
  const archivedSet = useMemo(() => new Set(archivedConversationIds), [archivedConversationIds]);
  const unreadConversationCount = useMemo(
    () =>
      conversations.filter(
        (c) => !archivedSet.has(c.id) && isConversationUnreadForDisplay(c, manuallyUnreadConversationIds)
      ).length,
    [conversations, archivedSet, manuallyUnreadConversationIds]
  );
  const archivedCount = useMemo(
    () => conversations.filter((c) => archivedSet.has(c.id)).length,
    [conversations, archivedSet]
  );

  const conversationsTabRef = useRef<HTMLButtonElement>(null);
  const contactsTabRef = useRef<HTMLButtonElement>(null);
  const savedTabRef = useRef<HTMLButtonElement>(null);

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const order: SidebarTab[] = ["conversations", "contacts", "saved"];
    const idx = order.indexOf(activeTab);
    let nextTab: SidebarTab | null = null;
    if (e.key === "ArrowRight") {
      nextTab = order[(idx + 1) % order.length];
    } else if (e.key === "ArrowLeft") {
      nextTab = order[(idx - 1 + order.length) % order.length];
    } else if (e.key === "Home") {
      nextTab = "conversations";
    } else if (e.key === "End") {
      nextTab = "saved";
    }
    if (!nextTab) return;
    e.preventDefault();
    onTabChange(nextTab);
    if (nextTab === "conversations") {
      conversationsTabRef.current?.focus();
    } else if (nextTab === "contacts") {
      contactsTabRef.current?.focus();
    } else {
      savedTabRef.current?.focus();
    }
  };

  const orderedContacts = useMemo(
    () => sortContactsForSidebar(contacts, onlineUserIds),
    [contacts, onlineUserIds]
  );

  return (
    <div className="flex flex-col h-full min-w-0">
      <div className="p-4 border-b border-[var(--border-subtle)] shrink-0">
        <div className="flex items-center justify-between mb-3">
          <h1 className="text-[0.9375rem] leading-5 font-semibold tracking-tight">Zahoo</h1>
          <div className="flex items-center gap-1">
            {onCollapseSidebar && (
              <button
                type="button"
                onClick={onCollapseSidebar}
                aria-label="Collapse sidebar"
                title="Collapse sidebar (Ctrl+\)"
                className="ui-icon-btn"
              >
                <PanelLeftClose className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onOpenCreateGroup}
              className="ui-icon-btn hover:bg-[var(--accent-primary)]/10 hover:text-[var(--accent-text)]"
              title="Create group chat"
            >
              <MessageSquarePlus className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div
          role="tablist"
          aria-label="Sidebar view"
          className="grid grid-cols-3 p-0.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-default)] text-xs"
        >
          <button
            ref={conversationsTabRef}
            id="sidebar-tab-conversations"
            type="button"
            role="tab"
            aria-selected={activeTab === "conversations"}
            aria-controls="sidebar-panel-conversations"
            tabIndex={activeTab === "conversations" ? 0 : -1}
            onClick={() => onTabChange("conversations")}
            onKeyDown={handleTabKeyDown}
            className={`ui-focus-ring-inset inline-flex items-center justify-center gap-1.5 min-w-0 min-h-8 px-2 py-1 rounded-md font-medium transition-colors ${
              activeTab === "conversations"
                ? "bg-[var(--accent-primary)] text-white"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span className="truncate">Conversations</span>
            {unreadConversationCount > 0 && (
              <span
                className={`shrink-0 px-1.5 rounded-full text-xs font-semibold tabular-nums ${
                  activeTab === "conversations"
                    ? "bg-white/20 text-white"
                    : "bg-[var(--bg-surface)] text-[var(--text-muted)]"
                }`}
              >
                {unreadConversationCount > 99 ? "99+" : unreadConversationCount}
              </span>
            )}
          </button>
          <button
            ref={contactsTabRef}
            id="sidebar-tab-contacts"
            type="button"
            role="tab"
            aria-selected={activeTab === "contacts"}
            aria-controls="sidebar-panel-contacts"
            tabIndex={activeTab === "contacts" ? 0 : -1}
            onClick={() => onTabChange("contacts")}
            onKeyDown={handleTabKeyDown}
            className={`ui-focus-ring-inset inline-flex items-center justify-center min-w-0 min-h-8 px-2 py-1 rounded-md font-medium tabular-nums transition-colors ${
              activeTab === "contacts"
                ? "bg-[var(--accent-primary)] text-white"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span className="truncate">Contacts ({contacts.length})</span>
            {contactRequests.incoming.length > 0 && (
              <span
                className={`ml-1.5 shrink-0 px-1.5 rounded-full text-xs font-semibold tabular-nums ${
                  activeTab === "contacts"
                    ? "bg-white/20 text-white"
                    : "bg-[var(--accent-primary)] text-white"
                }`}
              >
                {contactRequests.incoming.length}
              </span>
            )}
          </button>
          <button
            ref={savedTabRef}
            id="sidebar-tab-saved"
            type="button"
            role="tab"
            aria-selected={activeTab === "saved"}
            aria-controls="sidebar-panel-saved"
            tabIndex={activeTab === "saved" ? 0 : -1}
            onClick={() => onTabChange("saved")}
            onKeyDown={handleTabKeyDown}
            className={`ui-focus-ring-inset inline-flex items-center justify-center gap-1 min-w-0 min-h-8 px-2 py-1 rounded-md font-medium transition-colors ${
              activeTab === "saved"
                ? "bg-[var(--accent-primary)] text-white"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span className="truncate">Saved</span>
            {savedBookmarks.length > 0 && (
              <span
                className={`shrink-0 px-1.5 rounded-full text-xs font-semibold tabular-nums ${
                  activeTab === "saved"
                    ? "bg-white/20 text-white"
                    : "bg-[var(--bg-surface)] text-[var(--text-muted)]"
                }`}
              >
                {savedBookmarks.length}
              </span>
            )}
          </button>
        </div>
      </div>

      {activeTab === "contacts" ? (
        <div
          id="sidebar-panel-contacts"
          role="tabpanel"
          aria-labelledby="sidebar-tab-contacts"
          className="flex-1 flex flex-col min-h-0 overflow-hidden"
        >
          <div className="p-3 border-b border-[var(--border-subtle)] shrink-0">
            <form onSubmit={handleAddContact} className="flex gap-1.5">
              <div className="relative flex-1 min-w-0">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={usernameInput}
                  onChange={(e) => setUsernameInput(e.target.value)}
                  placeholder="Exact username..."
                  aria-label="Add contact by exact username"
                  className="ui-input w-full min-w-0 pl-8 pr-2.5 py-1.5 text-xs"
                />
              </div>
              <button
                type="submit"
                disabled={searching || !usernameInput.trim()}
                className="ui-btn-primary !min-h-8 shrink-0 px-2.5 py-1.5 text-xs gap-1"
                title="Send Request"
                aria-label="Send Request"
              >
                <UserPlus className="w-3.5 h-3.5" />
              </button>
            </form>
            {searchNotice && (
              <p className="mt-1.5 text-xs text-[var(--accent-text)]">{searchNotice}</p>
            )}
            {searchError && (
              <p className="mt-1.5 text-xs text-[var(--status-alert-text)]">{searchError}</p>
            )}
            {contactError && (
              <p className="mt-1.5 text-xs text-[var(--status-alert-text)]">{contactError}</p>
            )}
          </div>
          {onOpenNoteToSelf && (
            <div className="px-2 pt-2 shrink-0">
              <button
                type="button"
                onClick={() => void onOpenNoteToSelf()}
                className="ui-focus-ring-inset w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)] text-left transition-colors"
              >
                <span className="w-8 h-8 rounded-full bg-[var(--accent-primary)]/15 text-[var(--accent-text)] flex items-center justify-center shrink-0">
                  <NotebookPen className="w-4 h-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[0.84375rem] leading-5 font-semibold truncate">Note to Self</span>
                  <span className="block text-xs text-[var(--text-muted)] truncate">
                    Personal encrypted space
                  </span>
                </span>
              </button>
            </div>
          )}

          <div className="flex-1 overflow-y-auto overflow-x-hidden px-2 py-2 space-y-3">
            {contactRequests.incoming.length > 0 && (
              <div>
                <div className="px-2 pb-1 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] tabular-nums">
                  Pending Requests ({contactRequests.incoming.length})
                </div>
                <div className="space-y-1">
                  {contactRequests.incoming.map((req) => (
                    <div
                      key={`in-${req.user_id}`}
                      className="flex items-center gap-2 px-2.5 py-2 rounded-xl bg-[var(--bg-canvas)]/60 border border-[var(--border-default)]"
                    >
                      <div className="flex-1 min-w-0">
                        <div className="text-[0.84375rem] leading-5 font-semibold truncate">
                          {resolveUserDisplayName(req.user_id, req.display_name, contactNicknames)}
                        </div>
                        <div className="text-xs text-[var(--text-muted)] truncate">@{req.username}</div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {onRespondContactRequest && (
                          <>
                            <button
                              type="button"
                              disabled={busyContactActionId !== null}
                              onClick={() =>
                                void runContactAction(req.user_id, () =>
                                  onRespondContactRequest(req.user_id, true)
                                )
                              }
                              title="Accept request"
                              aria-label={`Accept ${req.username}`}
                              className="ui-btn-primary !min-h-7 !min-w-7 p-1.5"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={busyContactActionId !== null}
                              onClick={() =>
                                void runContactAction(req.user_id, () =>
                                  onRespondContactRequest(req.user_id, false)
                                )
                              }
                              title="Decline request"
                              aria-label={`Decline ${req.username}`}
                              className="ui-btn-secondary !min-h-7 !min-w-7 p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                        {onBlockUser && (
                          <button
                            type="button"
                            disabled={busyContactActionId !== null}
                            onClick={() =>
                              void runContactAction(req.user_id, () => onBlockUser(req.user_id))
                            }
                            title="Block user"
                            aria-label={`Block ${req.username}`}
                            className="ui-icon-btn-sm !text-[var(--status-alert-text)] hover:!bg-[var(--status-alert)]/10"
                          >
                            <Ban className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {contactRequests.outgoing.length > 0 && (
              <div>
                <div className="px-2 pb-1 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] tabular-nums">
                  Sent Requests ({contactRequests.outgoing.length})
                </div>
                <div className="space-y-1">
                  {contactRequests.outgoing.map((req) => (
                    <div
                      key={`out-${req.user_id}`}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-[var(--bg-canvas)]/40 border border-[var(--border-default)]"
                    >
                      <div className="min-w-0">
                        <div className="text-[0.84375rem] leading-5 font-semibold truncate">
                          {resolveUserDisplayName(req.user_id, req.display_name, contactNicknames)}
                        </div>
                        <div className="text-xs text-[var(--text-muted)] truncate">@{req.username}</div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="text-xs text-[var(--text-muted)]">Pending</span>
                        {onCancelContactRequest && (
                          <button
                            type="button"
                            disabled={busyContactActionId !== null}
                            onClick={() =>
                              void runContactAction(req.user_id, () =>
                                onCancelContactRequest(req.user_id)
                              )
                            }
                            title="Cancel request"
                            aria-label={`Cancel request to ${req.username}`}
                            className="ui-btn-secondary !min-h-7 px-2 py-0.5 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-0.5">
              {orderedContacts.length === 0 ? (
                <div className="px-3 py-6 text-xs text-center text-[var(--text-muted)]">
                  No mutual contacts yet. Send a contact request by exact username above.
                </div>
              ) : (
                orderedContacts.map((c) => {
                  const online = c.is_online || onlineUserIds.has(c.id);
                  const showAvatar = Boolean(c.avatar_url && !failedAvatars.has(c.avatar_url));
                  const resolvedName = resolveUserDisplayName(c.id, c.display_name, contactNicknames);
                  return (
                    <div
                      key={c.id}
                      className="group relative flex items-center rounded-xl hover:bg-[var(--bg-hover)] transition-colors"
                    >
                      <button
                        type="button"
                        disabled={startingContactId !== null}
                        onClick={() => handleStartDirectChat(c.id)}
                        className="ui-focus-ring-inset flex-1 flex items-center gap-3 min-w-0 px-2.5 py-2 rounded-xl disabled:opacity-50 text-left"
                        title={`Chat with ${resolvedName} (@${c.username})`}
                      >
                        <div className="relative shrink-0">
                          {showAvatar && c.avatar_url ? (
                            <img
                              src={c.avatar_url}
                              alt={resolvedName}
                              decoding="async"
                              onError={() => markAvatarFailed(c.avatar_url!)}
                              className="w-9 h-9 rounded-full object-cover"
                            />
                          ) : (
                            <div className="w-9 h-9 rounded-full bg-[var(--accent-primary)]/20 text-[var(--accent-text)] text-xs font-semibold flex items-center justify-center">
                              {resolvedName.slice(0, 1).toUpperCase()}
                            </div>
                          )}
                          <span
                            className={`absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full ring-2 ring-[var(--bg-surface)] ${
                              online ? "bg-[var(--status-online)]" : "bg-slate-500"
                            }`}
                          />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="text-[0.84375rem] leading-5 font-semibold truncate">{resolvedName}</div>
                          <div className="text-xs text-[var(--text-muted)] truncate">
                            {(() => {
                              const lastActive = !online ? formatLastActiveLabel(c.last_active_at) : null;
                              return lastActive ? `@${c.username} · ${lastActive}` : `@${c.username}`;
                            })()}
                          </div>
                        </div>
                      </button>
                      {(onEditNickname || onRemoveContact || onBlockUser) && (
                        <div className="flex items-center gap-0.5 pr-1.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                          {onEditNickname && (
                            <button
                              type="button"
                              onClick={() =>
                                onEditNickname({
                                  userId: c.id,
                                  originalDisplayName: c.display_name,
                                  username: c.username,
                                })
                              }
                              title="Set local nickname"
                              aria-label={`Set local nickname for ${c.username}`}
                              className="ui-icon-btn-sm px-2 text-xs font-medium hover:!text-[var(--accent-text)] hover:!bg-[var(--bg-surface-elevated)]"
                            >
                              {contactNicknames?.[c.id] ? "Edit" : "Nick"}
                            </button>
                          )}
                          {onRemoveContact && (
                            <button
                              type="button"
                              disabled={busyContactActionId !== null}
                              onClick={() =>
                                void runContactAction(c.id, () => onRemoveContact(c.id))
                              }
                              title="Remove contact"
                              aria-label={`Remove ${c.username}`}
                              className="ui-icon-btn-sm hover:!bg-[var(--bg-surface-elevated)]"
                            >
                              <UserMinus className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {onBlockUser && (
                            <button
                              type="button"
                              disabled={busyContactActionId !== null}
                              onClick={() =>
                                void runContactAction(c.id, () => onBlockUser(c.id))
                              }
                              title="Block user"
                              aria-label={`Block ${c.username}`}
                              className="ui-icon-btn-sm !text-[var(--status-alert-text)] hover:!bg-[var(--status-alert)]/10"
                            >
                              <Ban className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {contactRequests.blocked.length > 0 && (
              <div className="pt-2 border-t border-[var(--border-subtle)]">
                <button
                  type="button"
                  onClick={() => setBlockedExpanded((v) => !v)}
                  aria-expanded={blockedExpanded}
                  className="ui-focus-ring w-full flex items-center justify-between px-2 py-1.5 rounded-lg text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] hover:text-[var(--text-primary)] tabular-nums"
                >
                  <span>Blocked Users ({contactRequests.blocked.length})</span>
                  {blockedExpanded ? (
                    <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )}
                </button>
                {blockedExpanded && (
                  <div className="mt-1 space-y-1">
                    {contactRequests.blocked.map((b) => (
                      <div
                        key={`blk-${b.user_id}`}
                        className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-[var(--bg-canvas)]/40 border border-[var(--border-default)]"
                      >
                        <div className="min-w-0">
                          <div className="text-[0.84375rem] leading-5 font-semibold truncate">
                            {resolveUserDisplayName(b.user_id, b.display_name, contactNicknames)}
                          </div>
                          <div className="text-xs text-[var(--text-muted)] truncate">@{b.username}</div>
                        </div>
                        {onUnblockUser && (
                          <button
                            type="button"
                            disabled={busyContactActionId !== null}
                            onClick={() =>
                              void runContactAction(b.user_id, () => onUnblockUser(b.user_id))
                            }
                            className="ui-btn-secondary !min-h-7 shrink-0 px-2.5 py-1 text-xs"
                          >
                            Unblock
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      ) : activeTab === "saved" ? (
        <div
          id="sidebar-panel-saved"
          role="tabpanel"
          aria-labelledby="sidebar-tab-saved"
          className="flex-1 overflow-y-auto overflow-x-hidden px-3 py-3 space-y-2"
        >
          {savedBookmarks.length === 0 ? (
            <div className="py-10 px-4 text-center space-y-1">
              <Bookmark className="w-6 h-6 mx-auto text-[var(--text-muted)] opacity-60" />
              <p className="text-xs font-medium text-[var(--text-muted)]">
                No saved messages yet.
              </p>
              <p className="text-xs text-[var(--text-muted)]">
                Save any verified message to access it quickly from here.
              </p>
            </div>
          ) : (
            savedBookmarks.map((b) => {
              const bookmarkConv = conversations.find((c) => c.id === b.conversation_id);
              const bookmarkConvTitle = bookmarkConv
                ? getConversationTitle(bookmarkConv, currentUserId, contactNicknames)
                : b.conversation_title;
              return (
              <div
                key={b.message_id}
                className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-canvas)]/60 p-2.5 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
                  <span className="truncate font-semibold text-[var(--text-primary)]">
                    {bookmarkConvTitle}
                  </span>
                  <span className="shrink-0 tabular-nums">{formatSidebarTimestamp(b.saved_at)}</span>
                </div>
                <p className="text-xs text-[var(--text-muted)] truncate">
                  {resolveUserDisplayName(b.sender_id, b.sender_display_name, contactNicknames)}
                </p>
                <p className="text-xs text-[var(--text-primary)] line-clamp-2 break-words">
                  {(b.text_preview ? maskSpoilersInText(b.text_preview) : null) ||
                    (b.attachment_is_spoiler
                      ? b.attachment_file_name || "[Spoiler photo]"
                      : b.attachment_file_name
                      ? `Attachment: ${b.attachment_file_name}`
                      : "Encrypted message")}
                </p>
                <div className="flex items-center justify-end gap-2 pt-0.5">
                  {onJumpToBookmark && (
                    <button
                      type="button"
                      onClick={() => onJumpToBookmark(b.conversation_id, b.message_id)}
                      className="ui-btn-ghost !min-h-7 px-2 py-0.5 text-xs !text-[var(--accent-text)] hover:!bg-[var(--accent-primary)]/10"
                    >
                      Jump
                    </button>
                  )}
                  {onRemoveBookmark && (
                    <button
                      type="button"
                      onClick={() => onRemoveBookmark(b.conversation_id, b.message_id)}
                      className="ui-btn-ghost !min-h-7 px-2 py-0.5 text-xs hover:!text-[var(--status-alert-text)] hover:!bg-[var(--status-alert)]/10"
                    >
                      Unsave
                    </button>
                  )}
                </div>
              </div>
            );
            })
          )}
        </div>
      ) : (
        <div
          id="sidebar-panel-conversations"
          role="tabpanel"
          aria-labelledby="sidebar-tab-conversations"
          className="flex-1 overflow-y-auto overflow-x-hidden px-2 py-2 space-y-0.5"
        >
          <div className="px-2 pb-1.5 flex items-center gap-1.5">
            <div className="relative flex-1 min-w-0">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="text"
                id="sidebar-conversation-filter"
                value={conversationQuery}
                onChange={(e) => setConversationQuery(e.target.value)}
                placeholder="Filter conversations..."
                aria-label="Filter conversations"
                className="ui-input w-full pl-8 pr-2.5 py-1.5 text-xs"
              />
            </div>
            <button
              type="button"
              onClick={() => void handleMarkAllRead()}
              disabled={unreadConversationCount === 0 || markingAllRead}
              title="Mark all conversations as read"
              className="ui-icon-btn shrink-0 hover:text-[var(--accent-text)]"
            >
              <CheckCheck className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="px-2 pb-2 flex items-center gap-1 flex-wrap" role="group" aria-label="Conversation filters">
            {(
              [
                { id: "all", label: "All" },
                { id: "unread", label: unreadConversationCount > 0 ? `Unread (${unreadConversationCount})` : "Unread" },
                { id: "groups", label: "Groups" },
                { id: "archived", label: archivedCount > 0 ? `Archived (${archivedCount})` : "Archived" },
              ] as const
            ).map((pill) => (
              <button
                key={pill.id}
                type="button"
                aria-pressed={convFilter === pill.id}
                aria-label={pill.id === "unread" ? "Unread conversations only" : undefined}
                aria-describedby={pill.id === "unread" ? unreadCountId : undefined}
                onClick={() => setConvFilter(pill.id)}
                className={`ui-focus-ring min-h-7 px-2.5 py-0.5 rounded-full text-xs font-medium tabular-nums transition-colors ${
                  convFilter === pill.id
                    ? "bg-[var(--accent-primary)] text-white"
                    : "bg-[var(--bg-canvas)] border border-[var(--border-control)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                {pill.label}
              </button>
            ))}
            <span id={unreadCountId} hidden>
              {unreadConversationCount} unread {unreadConversationCount === 1 ? "conversation" : "conversations"}
            </span>
          </div>
          <div className="px-2 py-1 flex items-center justify-between text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
            <span>{convFilter === "archived" ? "Archived" : "Conversations"}</span>
            {onOpenNoteToSelf && !conversations.some((c) => c.is_self) && (
              <button
                type="button"
                onClick={() => void onOpenNoteToSelf()}
                className="ui-focus-ring inline-flex items-center gap-1 min-h-7 px-1.5 normal-case tracking-normal font-medium text-xs text-[var(--accent-text)] hover:underline rounded"
                title="Open Note to Self"
              >
                <NotebookPen className="w-3 h-3" />
                Note to Self
              </button>
            )}
          </div>
          {conversations.length === 0 ? (
            <div className="px-3 py-6 text-xs text-center text-[var(--text-muted)]">
              No conversations yet. Select a contact or create a group.
            </div>
          ) : filteredConversations.length === 0 ? (
            <div className="px-3 py-6 text-xs text-center text-[var(--text-muted)]">
              No conversations match "{conversationQuery.trim()}".
            </div>
          ) : orderedConversations.length === 0 ? (
            <div className="px-3 py-6 text-xs text-center text-[var(--text-muted)]">
              {convFilter === "unread"
                ? "No unread conversations."
                : convFilter === "groups"
                ? "No group conversations."
                : convFilter === "archived"
                ? "No archived conversations."
                : "No active conversations."}
            </div>
          ) : (
          orderedConversations.map((conv) => {
            const peer = !conv.is_group
              ? conv.members.find((m) => m.user_id !== currentUserId)
              : undefined;
            const peerPres = peer ? presenceByUser[peer.user_id] : undefined;
            const peerAvailability: PresenceInfoDto["availability"] = peer
              ? peerPres
                ? peerPres.availability
                : peer.is_online || onlineUserIds.has(peer.user_id)
                ? peer.availability !== "offline"
                  ? peer.availability
                  : "available"
                : "offline"
              : "offline";

            return (
              <SidebarRow
                key={conv.id}
                conv={conv}
                currentUserId={currentUserId}
                active={conv.id === selectedConversationId}
                online={isConversationOnline(conv)}
                typingUsers={typingByConversation[conv.id] ?? EMPTY_TYPING_USERS}
                peerAvailability={peerAvailability}
                isPinned={pinnedIds.includes(conv.id)}
                isMuted={mutedConversationIds.includes(conv.id)}
                isManuallyUnread={manuallyUnreadConversationIds.includes(conv.id)}
                draftText={getDraft(drafts, conv.id)}
                use24Hour={use24Hour}
                contactNicknames={contactNicknames}
                groupAvatarFailed={Boolean(conv.avatar_url && failedAvatars.has(conv.avatar_url))}
                peerAvatarFailed={Boolean(peer?.avatar_url && failedAvatars.has(peer.avatar_url))}
                onSelectConversation={onSelectConversation}
                onToggleMuted={handleToggleMuted}
                onToggleManuallyUnread={handleToggleManuallyUnread}
                onTogglePinned={handleTogglePinned}
                onOpenContextMenu={handleOpenRowMenu}
                onAvatarError={markAvatarFailed}
                onPrewarmConversation={onPrewarmConversation}
              />
            );
          })
        )}
        </div>
      )}
      {statusDock}
      {menuState && (() => {
        const { conv } = menuState;
        const isMuted = mutedConversationIds.includes(conv.id);
        const items = buildConversationContextMenuItems({
          conv,
          isPinned: pinnedIds.includes(conv.id),
          isMuted,
          isManuallyUnread: manuallyUnreadConversationIds.includes(conv.id),
          isArchived: archivedSet.has(conv.id),
          timedMute: timedMutes[conv.id],
          alertMode: conversationAlertModes[conv.id] ?? (isMuted ? "muted" : "all"),
          onToggleManuallyUnread,
          onToggleMuted,
          onTogglePinned,
          onToggleArchived,
          onSetTimedMute,
          onSetConversationAlertMode,
          onOpenGroupSettings,
          onLeaveGroup,
        });
        return (
          <ContextMenu
            x={menuState.x}
            y={menuState.y}
            items={items}
            onClose={() => setMenuState(null)}
            ariaLabel="Conversation actions"
          />
        );
      })()}
    </div>
  );
});
