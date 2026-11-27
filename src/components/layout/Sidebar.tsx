import { memo, useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  Bell,
  BellOff,
  CheckCheck,
  Circle,
  MailCheck,
  MessageSquarePlus,
  Pin,
  Search,
  UserPlus,
  Users,
} from "lucide-react";
import type { ContactDto, ConversationDto, TypingUserDto } from "../../lib/types";
import { formatSidebarTimestamp } from "../../lib/formatting";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import {
  buildConversationPreviewLabel,
  filterConversations,
  filterUnreadOnlyConversations,
  getConversationTitle,
  getDraft,
  isConversationUnreadForDisplay,
  loadPinnedConversationIds,
  savePinnedConversationIds,
  sortContactsForSidebar,
  sortConversationsForSidebar,
  togglePinnedConversationId,
} from "../../lib/ui-polish";

export type SidebarTab = "conversations" | "contacts";

interface SidebarProps {
  currentUserId: string;
  contacts: ContactDto[];
  conversations: ConversationDto[];
  selectedConversationId: string | null;
  onlineUserIds: Set<string>;
  typingByConversation: Record<string, TypingUserDto[]>;
  mutedConversationIds: string[];
  /** Conversations flagged "mark as unread" despite having zero real unread messages (issue #86). */
  manuallyUnreadConversationIds: string[];
  /** Unsent per-conversation composer drafts, so the preview line can surface "Draft: ..." (issue #84). */
  drafts: Record<string, string>;
  use24Hour?: boolean;
  statusDock?: ReactNode;
  activeTab: SidebarTab;
  onTabChange: (tab: SidebarTab) => void;
  onToggleMuted: (conversationId: string) => void;
  onToggleManuallyUnread: (conversationId: string) => void;
  /** Bulk "mark all as read" action (issue #96) — clears every real and manually-flagged unread conversation. */
  onMarkAllRead: () => Promise<void>;
  onAddContactByUsername: (username: string) => Promise<void>;
  onStartDirectChat: (contactUserId: string) => Promise<void>;
  onSelectConversation: (conversationId: string) => void;
  onOpenCreateGroup: () => void;
  onOpenGroupSettings?: (conversationId: string) => void;
  onLeaveGroup?: (conversationId: string) => void;
}

export const Sidebar = memo(function Sidebar({
  currentUserId,
  contacts,
  conversations,
  selectedConversationId,
  onlineUserIds,
  typingByConversation,
  mutedConversationIds,
  manuallyUnreadConversationIds,
  drafts,
  use24Hour = false,
  statusDock,
  activeTab,
  onTabChange,
  onToggleMuted,
  onToggleManuallyUnread,
  onMarkAllRead,
  onAddContactByUsername,
  onStartDirectChat,
  onSelectConversation,
  onOpenCreateGroup,
  onOpenGroupSettings,
  onLeaveGroup,
}: SidebarProps) {
  const [usernameInput, setUsernameInput] = useState("");
  const [searchError, setSearchError] = useState<string | null>(null);
  const [contactError, setContactError] = useState<string | null>(null);
  const [startingContactId, setStartingContactId] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [failedAvatars, setFailedAvatars] = useState<Set<string>>(new Set());
  const [conversationQuery, setConversationQuery] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const unreadCountId = useId();
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [menuState, setMenuState] = useState<{
    x: number;
    y: number;
    conv: ConversationDto;
  } | null>(null);
  const [pinnedIds, setPinnedIds] = useState<string[]>(() =>
    loadPinnedConversationIds(currentUserId)
  );

  // Reload the pinned set if the signed-in user changes (e.g. switching
  // accounts without restarting the app), so one user's pinned chats never
  // bleed into another's sidebar.
  useEffect(() => {
    setPinnedIds(loadPinnedConversationIds(currentUserId));
  }, [currentUserId]);

  const handleTogglePinned = (e: React.MouseEvent, conversationId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setPinnedIds((prev) => {
      const next = togglePinnedConversationId(prev, conversationId);
      savePinnedConversationIds(currentUserId, next);
      return next;
    });
  };

  const handleToggleMuted = (e: React.MouseEvent, conversationId: string) => {
    e.preventDefault();
    e.stopPropagation();
    onToggleMuted(conversationId);
  };

  const handleToggleManuallyUnread = (e: React.MouseEvent, conversationId: string) => {
    e.preventDefault();
    e.stopPropagation();
    onToggleManuallyUnread(conversationId);
  };

  const handleMarkAllRead = async () => {
    if (markingAllRead) return;
    setMarkingAllRead(true);
    try {
      await onMarkAllRead();
    } finally {
      setMarkingAllRead(false);
    }
  };

  const markAvatarFailed = (url: string) => {
    setFailedAvatars((prev) => {
      if (prev.has(url)) return prev;
      const next = new Set(prev);
      next.add(url);
      return next;
    });
  };

  const handleAddContact = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = usernameInput.trim();
    if (!trimmed) return;
    setSearchError(null);
    setSearching(true);
    try {
      await onAddContactByUsername(trimmed);
      setUsernameInput("");
    } catch (err) {
      const msg =
        typeof err === "object" && err !== null && "message" in err
          ? String((err as { message: unknown }).message)
          : String(err);
      setSearchError(msg);
    } finally {
      setSearching(false);
    }
  };

  const handleStartDirectChat = async (contactId: string) => {
    if (startingContactId) return;
    setContactError(null);
    setStartingContactId(contactId);
    try {
      await onStartDirectChat(contactId);
    } catch (err) {
      const msg =
        typeof err === "object" && err !== null && "message" in err
          ? String((err as { message: unknown }).message)
          : String(err);
      setContactError(msg);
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

  const filteredConversations = filterConversations(
    conversations,
    conversationQuery,
    currentUserId
  );
  const visibleConversations = filterUnreadOnlyConversations(
    filteredConversations,
    unreadOnly,
    manuallyUnreadConversationIds
  );
  const orderedConversations = sortConversationsForSidebar(visibleConversations, pinnedIds);
  const unreadConversationCount = conversations.filter((c) =>
    isConversationUnreadForDisplay(c, manuallyUnreadConversationIds)
  ).length;

  const conversationsTabRef = useRef<HTMLButtonElement>(null);
  const contactsTabRef = useRef<HTMLButtonElement>(null);

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    let nextTab: SidebarTab | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      nextTab = activeTab === "conversations" ? "contacts" : "conversations";
    } else if (e.key === "Home") {
      nextTab = "conversations";
    } else if (e.key === "End") {
      nextTab = "contacts";
    }
    if (!nextTab) return;
    e.preventDefault();
    onTabChange(nextTab);
    if (nextTab === "conversations") {
      conversationsTabRef.current?.focus();
    } else {
      contactsTabRef.current?.focus();
    }
  };

  const orderedContacts = sortContactsForSidebar(contacts, onlineUserIds);

  return (
    <div className="flex flex-col h-full min-w-0">
      <div className="p-4 border-b border-[var(--border-hairline)] shrink-0">
        <div className="flex items-center justify-between mb-3">
          <h1 className="text-sm font-semibold tracking-tight">Bloop</h1>
          <button
            type="button"
            onClick={onOpenCreateGroup}
            className="p-1.5 rounded-lg hover:bg-[var(--accent-primary)]/10 text-[var(--text-muted)] hover:text-[var(--accent-text)] transition-colors"
            title="Create group chat"
          >
            <MessageSquarePlus className="w-4 h-4" />
          </button>
        </div>

        <div
          role="tablist"
          aria-label="Sidebar view"
          className="grid grid-cols-2 p-0.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs"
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
            className={`inline-flex items-center justify-center gap-1.5 min-w-0 px-2 py-1 rounded-md font-medium transition-colors ${
              activeTab === "conversations"
                ? "bg-[var(--accent-primary)] text-white"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span className="truncate">Conversations</span>
            {unreadConversationCount > 0 && (
              <span
                className={`shrink-0 px-1.5 rounded-full text-[11px] font-semibold ${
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
            className={`inline-flex items-center justify-center min-w-0 px-2 py-1 rounded-md font-medium transition-colors ${
              activeTab === "contacts"
                ? "bg-[var(--accent-primary)] text-white"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span className="truncate">Contacts ({contacts.length})</span>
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
          <div className="p-3 border-b border-[var(--border-hairline)] shrink-0">
            <form onSubmit={handleAddContact} className="flex gap-1.5">
              <div className="relative flex-1 min-w-0">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  type="text"
                  value={usernameInput}
                  onChange={(e) => setUsernameInput(e.target.value)}
                  placeholder="Exact username..."
                  aria-label="Add contact by exact username"
                  className="w-full min-w-0 pl-8 pr-2.5 py-1.5 text-xs rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] focus:outline-none focus:border-[var(--accent-primary)]"
                />
              </div>
              <button
                type="submit"
                disabled={searching || !usernameInput.trim()}
                className="shrink-0 px-2.5 py-1.5 rounded-lg bg-[var(--accent-primary)] text-white text-xs font-medium hover:bg-[var(--accent-primary)]/90 disabled:opacity-40 flex items-center gap-1 transition-colors"
                title="Add Contact"
                aria-label="Add Contact"
              >
                <UserPlus className="w-3.5 h-3.5" />
              </button>
            </form>
            {searchError && (
              <p className="mt-1.5 text-xs text-[#EF4444]">{searchError}</p>
            )}
            {contactError && (
              <p className="mt-1.5 text-xs text-[#EF4444]">{contactError}</p>
            )}
          </div>

          <div className="flex-1 overflow-y-auto overflow-x-hidden px-2 py-2 space-y-0.5">
            {orderedContacts.length === 0 ? (
              <div className="px-3 py-6 text-xs text-center text-[var(--text-muted)]">
                No mutual contacts yet. Add a contact by exact username above.
              </div>
            ) : (
              orderedContacts.map((c) => {
                const online = c.is_online || onlineUserIds.has(c.id);
                const showAvatar = Boolean(c.avatar_url && !failedAvatars.has(c.avatar_url));
                return (
                  <button
                    key={c.id}
                    type="button"
                    disabled={startingContactId !== null}
                    onClick={() => handleStartDirectChat(c.id)}
                    className="w-full flex items-center gap-3 min-w-0 px-2.5 py-2 rounded-xl hover:bg-[var(--bg-hover)] disabled:opacity-50 transition-colors text-left"
                    title={`Chat with ${c.display_name} (@${c.username})`}
                  >
                    <div className="relative shrink-0">
                      {showAvatar && c.avatar_url ? (
                        <img
                          src={c.avatar_url}
                          alt={c.display_name}
                          onError={() => markAvatarFailed(c.avatar_url!)}
                          className="w-9 h-9 rounded-full object-cover"
                        />
                      ) : (
                        <div className="w-9 h-9 rounded-full bg-[var(--accent-primary)]/20 text-[var(--accent-text)] text-xs font-semibold flex items-center justify-center">
                          {c.display_name.slice(0, 1).toUpperCase()}
                        </div>
                      )}
                      <span
                        className={`absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full ring-2 ring-[var(--bg-surface)] ${
                          online ? "bg-[#10B981]" : "bg-slate-500"
                        }`}
                      />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-semibold truncate">{c.display_name}</div>
                      <div className="text-xs text-[var(--text-muted)] truncate">
                        @{c.username}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      ) : (
        <div
          id="sidebar-panel-conversations"
          role="tabpanel"
          aria-labelledby="sidebar-tab-conversations"
          className="flex-1 overflow-y-auto overflow-x-hidden px-2 py-2 space-y-0.5"
        >
          <div className="px-2 pb-2 flex items-center gap-1.5">
            <div className="relative flex-1 min-w-0">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              id="sidebar-conversation-filter"
              value={conversationQuery}
              onChange={(e) => setConversationQuery(e.target.value)}
              placeholder="Filter conversations..."
              aria-label="Filter conversations"
              className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] focus:outline-none focus:border-[var(--accent-primary)]"
            />
          </div>
          <button
            type="button"
            onClick={() => setUnreadOnly((v) => !v)}
            aria-label="Unread conversations only"
            aria-describedby={unreadCountId}
            aria-pressed={unreadOnly}
            title={unreadOnly ? "Show all conversations" : "Show unread conversations only"}
            className={`shrink-0 inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
              unreadOnly
                ? "bg-[var(--accent-primary)] border-[var(--accent-primary)] text-white"
                : "border-[var(--border-hairline)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <MailCheck className="w-3.5 h-3.5" />
            {unreadConversationCount > 0 && (
              <span
                className={`min-w-4 px-1 rounded-full text-[11px] font-semibold ${
                  unreadOnly ? "bg-white/20" : "bg-[var(--bg-hover)]"
                }`}
              >
                {unreadConversationCount > 99 ? "99+" : unreadConversationCount}
              </span>
            )}
          </button>
          <span id={unreadCountId} hidden>
            {unreadConversationCount} unread {unreadConversationCount === 1 ? "conversation" : "conversations"}
          </span>
          <button
            type="button"
            onClick={() => void handleMarkAllRead()}
            disabled={unreadConversationCount === 0 || markingAllRead}
            title="Mark all conversations as read"
            className="shrink-0 p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--accent-text)] hover:bg-[var(--bg-hover)] disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-[var(--text-muted)] transition-colors"
          >
            <CheckCheck className="w-3.5 h-3.5" />
          </button>
        </div>
        <div className="px-2 py-1 text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
          Conversations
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
            No unread conversations.
          </div>
        ) : (
          orderedConversations.map((conv) => {
            const active = conv.id === selectedConversationId;
            const online = isConversationOnline(conv);
            const typing = (typingByConversation[conv.id] || []).filter(
              (t) => t.user_id !== currentUserId
            );
            const title = getConversationTitle(conv, currentUserId);
            const peer = !conv.is_group
              ? conv.members.find((m) => m.user_id !== currentUserId)
              : undefined;
            const peerAvatarUrl = peer?.avatar_url;
            const showPeerAvatar = Boolean(peerAvatarUrl && !failedAvatars.has(peerAvatarUrl));
            const isPinned = pinnedIds.includes(conv.id);
            const isMuted = mutedConversationIds.includes(conv.id);
            const isManuallyUnread = manuallyUnreadConversationIds.includes(conv.id);
            const previewLabel = buildConversationPreviewLabel(
              conv.latest_preview,
              getDraft(drafts, conv.id)
            );
            const rowTimestamp = formatSidebarTimestamp(
              conv.latest_timestamp || conv.updated_at,
              new Date(),
              use24Hour
            );

            return (
              <div
                key={conv.id}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenuState({ x: e.clientX, y: e.clientY, conv });
                }}
                className={`group relative w-full flex items-center px-1 py-0.5 rounded-xl transition-colors ${
                  active
                    ? "bg-[var(--accent-primary)]/15 text-[var(--text-primary)]"
                    : "hover:bg-[var(--bg-hover)] text-[var(--text-primary)]"
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectConversation(conv.id)}
                  onKeyDown={(e) => {
                    if ((e.key === "F10" && e.shiftKey) || e.key === "ContextMenu") {
                      e.preventDefault();
                      const rect = e.currentTarget.getBoundingClientRect();
                      setMenuState({ x: rect.right - 20, y: rect.top + rect.height / 2, conv });
                    }
                  }}
                  aria-current={active || undefined}
                  className="flex-1 flex items-center gap-3 min-w-0 px-2 py-2 text-left"
                >
                <div className="relative shrink-0">
                  {showPeerAvatar && peerAvatarUrl ? (
                    <img
                      src={peerAvatarUrl}
                      alt={title}
                      onError={() => markAvatarFailed(peerAvatarUrl)}
                      className="w-9 h-9 rounded-full object-cover"
                    />
                  ) : (
                    <div className="w-9 h-9 rounded-full bg-[var(--accent-primary)]/20 text-[var(--accent-text)] text-xs font-semibold flex items-center justify-center">
                      {conv.is_group ? (
                        <Users className="w-4 h-4" />
                      ) : (
                        title.slice(0, 2).toUpperCase()
                      )}
                    </div>
                  )}
                  <span
                    className={`absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full ring-2 ring-[var(--bg-surface)] ${
                      online ? "bg-[var(--status-online)]" : "bg-slate-500"
                    }`}
                  />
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
                      <span className="text-xs font-semibold truncate">{title}</span>
                      {isMuted && (
                        <BellOff
                          className="w-3 h-3 shrink-0 text-[var(--text-muted)]"
                          aria-label="Muted"
                        />
                      )}
                    </span>
                    <span className="flex items-center gap-1.5 shrink-0">
                      {rowTimestamp && (
                        <span className="text-[11px] text-[var(--text-muted)]">
                          {rowTimestamp}
                        </span>
                      )}
                      {conv.unread_count > 0 && (
                        <span
                          className={`shrink-0 min-w-4 h-4 px-1 rounded-full text-xs font-bold flex items-center justify-center ${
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
                    <p className="text-xs italic text-[var(--status-online)] truncate">
                      {typing.map((t) => t.display_name).join(", ")} typing...
                    </p>
                  ) : (
                    <p
                      className={`text-xs truncate ${
                        previewLabel.isDraft
                          ? "text-[#F59E0B]"
                          : "text-[var(--text-muted)]"
                      }`}
                    >
                      {previewLabel.text}
                    </p>
                  )}
                </div>
                </button>
                <div className="absolute right-2 top-1/2 -translate-y-1/2 z-10 flex items-center gap-0.5 rounded-lg bg-[var(--bg-surface-elevated)]/95 border border-[var(--border-hairline)] shadow-sm px-1 py-0.5 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto transition-opacity">
                  <button
                    type="button"
                    onClick={(e) => handleToggleMuted(e, conv.id)}
                    title={isMuted ? "Unmute conversation" : "Mute conversation"}
                    aria-pressed={isMuted}
                    className={`p-1 rounded-md transition-colors ${
                      isMuted
                        ? "text-[var(--text-primary)]"
                        : "text-[var(--text-muted)] hover:text-[var(--accent-text)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {isMuted ? (
                      <BellOff className="w-3.5 h-3.5" />
                    ) : (
                      <Bell className="w-3.5 h-3.5" />
                    )}
                  </button>
                  {conv.unread_count === 0 && (
                    <button
                      type="button"
                      onClick={(e) => handleToggleManuallyUnread(e, conv.id)}
                      title={isManuallyUnread ? "Mark as read" : "Mark as unread"}
                      aria-pressed={isManuallyUnread}
                      className={`p-1 rounded-md transition-colors ${
                        isManuallyUnread
                          ? "text-[var(--accent-text)]"
                          : "text-[var(--text-muted)] hover:text-[var(--accent-text)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <Circle className={`w-3.5 h-3.5 ${isManuallyUnread ? "fill-current" : ""}`} />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={(e) => handleTogglePinned(e, conv.id)}
                    title={isPinned ? "Unpin conversation" : "Pin conversation to top"}
                    aria-pressed={isPinned}
                    className={`p-1 rounded-md transition-colors ${
                      isPinned
                        ? "text-[var(--accent-text)]"
                        : "text-[var(--text-muted)] hover:text-[var(--accent-text)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <Pin className={`w-3.5 h-3.5 ${isPinned ? "fill-current" : ""}`} />
                  </button>
                </div>
              </div>
            );
          })
        )}
        </div>
      )}
      {statusDock}
      {menuState && (() => {
        const { conv } = menuState;
        const isPinned = pinnedIds.includes(conv.id);
        const isMuted = mutedConversationIds.includes(conv.id);
        const isManuallyUnread = manuallyUnreadConversationIds.includes(conv.id);
        const items: ContextMenuItem[] = [
          ...(conv.unread_count === 0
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
            onSelect: () => {
              setPinnedIds((prev) => {
                const next = togglePinnedConversationId(prev, conv.id);
                savePinnedConversationIds(currentUserId, next);
                return next;
              });
            },
          },
          {
            id: "toggle-mute",
            label: isMuted ? "Unmute" : "Mute",
            icon: isMuted ? <Bell className="w-3.5 h-3.5" /> : <BellOff className="w-3.5 h-3.5" />,
            onSelect: () => onToggleMuted(conv.id),
          },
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
