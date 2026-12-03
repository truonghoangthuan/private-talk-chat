import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, Wifi, WifiOff, X } from "lucide-react";
import appIcon from "./assets/app-icon.png";
import { AppShell } from "./components/layout/AppShell";
import { Sidebar, type SidebarTab } from "./components/layout/Sidebar";
import { Titlebar } from "./components/layout/Titlebar";
import { UserStatusDock } from "./components/layout/UserStatusDock";
import { playNotificationChime } from "./lib/sound";
import { ChatHeader } from "./components/chat/ChatHeader";
import { PinnedMessageBanner } from "./components/chat/PinnedMessageBanner";
import { MessageTimeline } from "./components/chat/MessageTimeline";
import { MediaLightbox } from "./components/chat/MediaViewer";
import { VaultInspector } from "./components/chat/VaultInspector";
import { TypingIndicator } from "./components/chat/TypingIndicator";
import { MessageComposer } from "./components/chat/MessageComposer";
import { MessageSearchBar } from "./components/chat/MessageSearchBar";
import { MessageToastStack } from "./components/chat/MessageToastStack";
import { AuthScreen } from "./components/modals/AuthScreen";
import { LockScreen } from "./components/modals/LockScreen";
import { ProfileModal } from "./components/modals/ProfileModal";
import { GroupManageDrawer } from "./components/modals/GroupManageDrawer";
import { KeyboardShortcutsModal } from "./components/modals/KeyboardShortcutsModal";
import { ForwardMessageModal } from "./components/modals/ForwardMessageModal";
import { PollCreatorModal } from "./components/modals/PollCreatorModal";
import { QuickSwitcherModal } from "./components/modals/QuickSwitcherModal";
import { ContactNicknameModal } from "./components/modals/ContactNicknameModal";
import { tauriClient } from "./lib/tauri-client";
import { useDrafts } from "./hooks/useDrafts";
import { useConversationMessages } from "./hooks/useConversationMessages";
import { useRealtimeEvents } from "./hooks/useRealtimeEvents";
import { upsertMessageWithReplySync } from "./lib/timeline";
import { mergeConversationUpdate } from "./lib/conversations";
import { resolveQuickSendEmoji } from "./lib/reactions";
import {
  computeDocumentTitle,
  formatOfflineDuration,
  getAdjacentConversationId,
  getConversationSwitchDirection,
  getNextUnreadConversationId,
  getUnreadConversationJumpDirection,
  getUnreadForDisplayConversationIds,
  loadManuallyUnreadConversationIds,
  loadMutedConversationIds,
  loadPinnedConversationIds,
  reconcileConversationAlertModes,
  reconcileMutedConversationIds,
  saveConversationAlertModes,
  saveManuallyUnreadConversationIds,
  saveMutedConversationIds,
  savePinnedConversationIds,
  loadThemePreference,
  saveThemePreference,
  loadClockFormatPreference,
  saveClockFormatPreference,
  shouldOpenConversationSearch,
  shouldOpenQuickSwitcher,
  shouldOpenShortcutsHelp,
  shouldFocusConversationFilter,
  sortConversationsForSidebar,
  togglePinnedConversationId,
  sumUnreadExcludingMuted,
  toggleManuallyUnreadConversationId,
  toggleMutedConversationId,
  dismissMessageToast,
  loadAppZoomPreference,
  saveAppZoomPreference,
  stepAppZoomLevel,
  resolveAppZoomShortcutAction,
  DEFAULT_APP_ZOOM,
  applyMessageUpsertToConversations,
  clearAllAttentionIds,
  removeAttentionMessageId,
} from "./lib/ui-polish";
import {
  loadVaultInspectorOpen,
  saveVaultInspectorOpen,
} from "./lib/preferences";
import type {
  AvailabilityStatus,
  ContactDto,
  ContactRequestsOverviewDto,
  ConversationAlertMode,
  ConversationDto,
  DesktopPreferencesDto,
  MessageDto,
  NotificationPrivacyMode,
  PresenceInfoDto,
  SavedBookmarkDto,
  SharedMediaItemDto,
  TimedMuteDto,
  TypingUserDto,
  UpdateStatusDto,
  UserProfileDto,
} from "./lib/types";
import {
  buildConversationMediaGallery,
  type MessageNotificationToast,
  reconcileLightboxAfterRemoval,
} from "./lib/ui-polish";

const INITIAL_UPDATE_STATUS: UpdateStatusDto = {
  phase: "idle",
  current_version: __APP_VERSION__,
  latest_version: null,
  release_notes: null,
  published_at: null,
  progress_percent: null,
  downloaded_bytes: null,
  total_bytes: null,
  error_code: null,
  error_message: null,
};

export function App() {
  const [user, setUser] = useState<UserProfileDto | null>(null);
  const [lockedSession, setLockedSession] = useState<{
    username: string;
    displayName: string;
  } | null>(null);
  const [booting, setBooting] = useState(true);
  const [darkMode, setDarkMode] = useState<boolean>(() =>
    loadThemePreference(
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)").matches
        : true
    )
  );
  const [use24Hour, setUse24Hour] = useState<boolean>(
    () => loadClockFormatPreference() === "24h"
  );
  // App-wide text size preference (`Ctrl`/`Cmd` + `=`/`-`/`0`, or the
  // Profile Settings control), expressed as a percentage applied to the
  // document root's font size so every rem-based Tailwind text/spacing
  // utility across the whole app scales together.
  const [appZoom, setAppZoom] = useState<number>(() => loadAppZoomPreference());
  const [contacts, setContacts] = useState<ContactDto[]>([]);
  const [contactRequests, setContactRequests] = useState<ContactRequestsOverviewDto>({
    incoming: [],
    outgoing: [],
    blocked: [],
  });
  const [conversations, setConversations] = useState<ConversationDto[]>([]);
  const [selectedConversationId, setSelectedConversationId] = useState<
    string | null
  >(null);
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(() =>
    loadVaultInspectorOpen()
  );
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>("conversations");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const { drafts, getDraft, flushDraft, clearDrafts } = useDrafts();
  const [onlineUserIds, setOnlineUserIds] = useState<Set<string>>(new Set());
  const [typingByConv, setTypingByConv] = useState<
    Record<string, TypingUserDto[]>
  >({});
  const [activeModal, setActiveModal] = useState<
    null | "profile" | "shortcuts" | "quick_switcher" | "group_create" | "group_manage" | "poll_create"
  >(null);
  const [forwardingMessageIds, setForwardingMessageIds] = useState<string[] | null>(null);
  const [lightboxMessageId, setLightboxMessageId] = useState<string | null>(null);
  const [hydratedSharedMedia, setHydratedSharedMedia] = useState<SharedMediaItemDto[]>([]);
  const lastLightboxIndexRef = useRef<number>(0);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatusDto>(
    INITIAL_UPDATE_STATUS
  );
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false);
  const [isWindowFocused, setIsWindowFocused] = useState<boolean>(() =>
    typeof document !== "undefined" ? document.hasFocus() : true
  );
  const [spoilerResetVersion, setSpoilerResetVersion] = useState(0);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== "undefined" ? navigator.onLine : true
  );
  const [reconnectNotice, setReconnectNotice] = useState<string | null>(null);
  const [mutedConversationIds, setMutedConversationIds] = useState<string[]>([]);
  const [conversationAlertModes, setConversationAlertModes] = useState<
    Record<string, ConversationAlertMode>
  >({});
  const [pinnedConversationIds, setPinnedConversationIds] = useState<string[]>([]);
  const [desktopPreferences, setDesktopPreferences] = useState<DesktopPreferencesDto>({
    notification_privacy: "sealed",
    close_to_tray: true,
    lock_on_windows_lock: true,
    idle_lock_minutes: 15,
    notification_sound_enabled: true,
    launch_at_startup: false,
    send_read_receipts: true,
    show_typing_indicators: true,
  });
  const [manuallyUnreadConversationIds, setManuallyUnreadConversationIds] = useState<string[]>(
    []
  );
  const [messageToasts, setMessageToasts] = useState<MessageNotificationToast[]>([]);
  const [presenceByUser, setPresenceByUser] = useState<Record<string, PresenceInfoDto>>({});
  const [myAvailability, setMyAvailability] = useState<AvailabilityStatus>("available");
  const [myStatusNote, setMyStatusNote] = useState<string | null>(null);
  const [myStatusExpiresAt, setMyStatusExpiresAt] = useState<string | null>(null);
  const [, setLastActiveTick] = useState(0);
  const [savedBookmarks, setSavedBookmarks] = useState<SavedBookmarkDto[]>([]);
  const [bookmarkedMessageIds, setBookmarkedMessageIds] = useState<Set<string>>(() => new Set());
  const [archivedConversationIds, setArchivedConversationIds] = useState<string[]>([]);
  const [timedMutes, setTimedMutes] = useState<Record<string, TimedMuteDto>>({});
  const [contactNicknames, setContactNicknames] = useState<Record<string, string>>({});
  const [quickSendEmojis, setQuickSendEmojis] = useState<Record<string, string>>({});
  const [quickReactionEmojis, setQuickReactionEmojis] = useState<string[]>([]);
  const [nicknameTarget, setNicknameTarget] = useState<{
    userId: string;
    originalDisplayName: string;
    username: string;
  } | null>(null);
  const myAvailabilityRef = useRef<AvailabilityStatus>(myAvailability);
  myAvailabilityRef.current = myAvailability;
  // Refs (not state) so the `onMessageUpsert` realtime handler below always
  // reads the latest value without needing `conversations`/
  // `mutedConversationIds` in its effect's dependency array — adding them
  // there would tear down and re-subscribe every realtime listener on
  // every single incoming message (since `conversations` changes on each
  // one via `refreshContactsAndConversations`), which is unnecessary churn
  // for a value this handler only ever reads, never reacts to directly.
  const conversationsRef = useRef<ConversationDto[]>(conversations);
  const mutedConversationIdsRef = useRef<string[]>(mutedConversationIds);
  const conversationAlertModesRef = useRef<Record<string, ConversationAlertMode>>(conversationAlertModes);
  const notificationSoundEnabledRef = useRef<boolean>(desktopPreferences.notification_sound_enabled);
  const isWindowFocusedRef = useRef<boolean>(isWindowFocused);
  const contactNicknamesRef = useRef<Record<string, string>>(contactNicknames);
  contactNicknamesRef.current = contactNicknames;
  const pinnedConversationIdsRef = useRef<string[]>(pinnedConversationIds);
  const userRef = useRef<UserProfileDto | null>(user);
  const selectedConversationIdRef = useRef<string | null>(selectedConversationId);
  const manuallyUnreadConversationIdsRef = useRef<string[]>(manuallyUnreadConversationIds);
  const pendingOpenConversationIdRef = useRef<string | null>(null);
  const handleSelectConversationRef = useRef<(conversationId: string) => void>(() => {});
  userRef.current = user;
  selectedConversationIdRef.current = selectedConversationId;
  conversationAlertModesRef.current = conversationAlertModes;
  notificationSoundEnabledRef.current = desktopPreferences.notification_sound_enabled;
  isWindowFocusedRef.current = isWindowFocused;
  pinnedConversationIdsRef.current = pinnedConversationIds;
  manuallyUnreadConversationIdsRef.current = manuallyUnreadConversationIds;

  const handleCheckUpdate = useCallback(() => {
    setUpdateBannerDismissed(false);
    tauriClient
      .updateCheck(false)
      .then(setUpdateStatus)
      .catch(() => {});
  }, []);

  const handleInstallUpdate = useCallback(() => {
    tauriClient
      .updateInstall()
      .then(setUpdateStatus)
      .catch(() => {});
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
    saveThemePreference(darkMode);
  }, [darkMode]);

  useEffect(() => {
    saveClockFormatPreference(use24Hour ? "24h" : "12h");
  }, [use24Hour]);

  useEffect(() => {
    document.documentElement.style.fontSize = `${appZoom}%`;
    saveAppZoomPreference(appZoom);
  }, [appZoom]);

  // Reload the muted-conversation set whenever the signed-in user changes
  // (login, logout, or switching accounts without restarting the app), so
  // one user's muted chats never bleed into another's unread badges/title.
  useEffect(() => {
    setMutedConversationIds(user ? loadMutedConversationIds(user.id) : []);
    setPinnedConversationIds(user ? loadPinnedConversationIds(user.id) : []);
  }, [user?.id]);

  const handleTogglePinnedConversation = useCallback(
    (conversationId: string) => {
      if (!user) return;
      setPinnedConversationIds((prev) => {
        const next = togglePinnedConversationId(prev, conversationId);
        savePinnedConversationIds(user.id, next);
        return next;
      });
    },
    [user]
  );

  // Same per-user reload for the manually-marked-unread set (issue #86) —
  // a purely client-side "come back to this later" flag, separate from
  // muting/pinning, that otherwise shouldn't survive a switch to a
  // different signed-in account on this machine.
  useEffect(() => {
    setManuallyUnreadConversationIds(user ? loadManuallyUnreadConversationIds(user.id) : []);
  }, [user?.id]);

  useEffect(() => {
    setSidebarTab("conversations");
  }, [user?.id]);

  const handleSetConversationAlertMode = useCallback(
    (conversationId: string, mode: ConversationAlertMode) => {
      if (!user) return;
      setConversationAlertModes((prev) => {
        const nextModes = { ...prev, [conversationId]: mode };
        const nextMuted = Object.entries(nextModes)
          .filter(([, m]) => m === "muted")
          .map(([id]) => id);
        setMutedConversationIds(nextMuted);
        saveMutedConversationIds(user.id, nextMuted);
        saveConversationAlertModes(user.id, nextModes);
        void tauriClient
          .preferencesUpdate({ conversationAlertModes: nextModes })
          .catch(() => {});
        return nextModes;
      });
    },
    [user]
  );

  const handleToggleMutedConversation = useCallback(
    (conversationId: string) => {
      if (!user) return;
      setMutedConversationIds((prev) => {
        const next = toggleMutedConversationId(prev, conversationId);
        const nowMuted = next.includes(conversationId);
        saveMutedConversationIds(user.id, next);
        setConversationAlertModes((modes) => {
          const nextModes: Record<string, ConversationAlertMode> = {
            ...modes,
            [conversationId]: nowMuted ? "muted" : "all",
          };
          saveConversationAlertModes(user.id, nextModes);
          void tauriClient
            .preferencesUpdate({ mutedConversationIds: next, conversationAlertModes: nextModes })
            .catch(() => {});
          return nextModes;
        });
        return next;
      });
    },
    [user]
  );

  const resetOnLogoutRef = useRef<() => void>(() => {});

  const purgeSessionUiState = useCallback(() => {
    resetOnLogoutRef.current();
    setLockedSession(null);
    pendingOpenConversationIdRef.current = null;
    setUser(null);
    setSelectedConversationId(null);
    setContacts([]);
    setContactRequests({ incoming: [], outgoing: [], blocked: [] });
    setConversations([]);
    setConversationAlertModes({});
    setForwardingMessageIds(null);
    clearDrafts();
    setMessageToasts([]);
    setOnlineUserIds(new Set());
    setPresenceByUser({});
    setMyAvailability("available");
    setMyStatusNote(null);
    setMyStatusExpiresAt(null);
    setSavedBookmarks([]);
    setBookmarkedMessageIds(new Set());
    setArchivedConversationIds([]);
    setTimedMutes({});
    setContactNicknames({});
    setQuickSendEmojis({});
    setQuickReactionEmojis([]);
    setNicknameTarget(null);
    setTypingByConv({});
    setSearchOpen(false);
    setSearchQuery("");
    setActiveModal(null);
  }, [clearDrafts]);

  const handleSignOut = useCallback(async () => {
    await tauriClient.realtimeSetActiveConversation(null).catch(() => {});
    await tauriClient.authLogout();
    purgeSessionUiState();
  }, [purgeSessionUiState]);

  const handleLockSession = useCallback(async () => {
    if (!userRef.current) return;
    try {
      const dto = await tauriClient.authLockSession();
      setSpoilerResetVersion((v) => v + 1);
      purgeSessionUiState();
      setLockedSession({
        username: dto.locked_username || userRef.current.username,
        displayName: dto.locked_display_name || userRef.current.display_name,
      });
    } catch {
      // Ignore if already locked/unauthenticated
    }
  }, [purgeSessionUiState]);

  const hydrateAlertModes = useCallback(
    (
      userId: string,
      rustModes: Record<string, ConversationAlertMode>,
      rustMutedIds: string[]
    ) => {
      const { alertModes, needsRustSync: modesNeedSync } =
        reconcileConversationAlertModes(userId, rustModes);
      const { mutedIds, needsRustSync: mutedNeedSync } =
        reconcileMutedConversationIds(userId, rustMutedIds);
      setConversationAlertModes(alertModes);
      setMutedConversationIds(mutedIds);
      if (modesNeedSync || mutedNeedSync) {
        void tauriClient
          .preferencesUpdate({
            conversationAlertModes: alertModes,
            mutedConversationIds: mutedIds,
          })
          .catch(() => {});
      }
    },
    []
  );

  const handleUnlockSession = useCallback(
    async (password: string) => {
      const dto = await tauriClient.authUnlockSession(password);
      if (dto.status === "unlocked" && dto.profile) {
        setMyAvailability(dto.my_availability ?? "available");
        setMyStatusNote(dto.my_status_note ?? null);
        setMyStatusExpiresAt(dto.my_status_expires_at ?? null);
        setBookmarkedMessageIds(new Set(dto.bookmarked_message_ids ?? []));
        setArchivedConversationIds(dto.archived_conversation_ids ?? []);
        setTimedMutes(dto.timed_mutes ?? {});
        setContactNicknames(dto.contact_nicknames ?? {});
        setQuickSendEmojis(dto.quick_send_emojis ?? {});
        setQuickReactionEmojis(dto.quick_reaction_emojis ?? []);
        void tauriClient
          .bookmarkList()
          .then(setSavedBookmarks)
          .catch(() => {});
        const pendingCid = pendingOpenConversationIdRef.current;
        pendingOpenConversationIdRef.current = null;
        setLockedSession(null);
        setUser(dto.profile);
        hydrateAlertModes(
          dto.profile.id,
          dto.conversation_alert_modes ?? {},
          dto.muted_conversation_ids
        );
        if (pendingCid) {
          handleSelectConversationRef.current(pendingCid);
        }
      }
    },
    [hydrateAlertModes]
  );

  const handleUpdateDesktopPreferences = useCallback(
    async (patch: {
      notificationPrivacy?: NotificationPrivacyMode;
      closeToTray?: boolean;
      lockOnWindowsLock?: boolean;
      idleLockMinutes?: number;
      notificationSoundEnabled?: boolean;
      launchAtStartup?: boolean;
      sendReadReceipts?: boolean;
      showTypingIndicators?: boolean;
    }) => {
      const updated = await tauriClient.preferencesUpdate(patch);
      setDesktopPreferences(updated);
    },
    []
  );

  const handleToggleManuallyUnreadConversation = useCallback(
    (conversationId: string) => {
      if (!user) return;
      setManuallyUnreadConversationIds((prev) => {
        const next = toggleManuallyUnreadConversationId(prev, conversationId);
        saveManuallyUnreadConversationIds(user.id, next);
        return next;
      });
    },
    [user]
  );

  // Opening a conversation clears any manual "mark as unread" flag on it
  // (issue #86) — mirrors Gmail/Outlook, where actually reading a thread
  // again undoes a manual unread mark the same way it would a real one.
  const handleSelectConversation = useCallback(
    (conversationId: string) => {
      setSelectedConversationId(conversationId);
      if (!user) return;
      setManuallyUnreadConversationIds((prev) => {
        if (!prev.includes(conversationId)) return prev;
        const next = prev.filter((id) => id !== conversationId);
        saveManuallyUnreadConversationIds(user.id, next);
        return next;
      });
    },
    [user]
  );
  handleSelectConversationRef.current = handleSelectConversation;

  useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);

  useEffect(() => {
    mutedConversationIdsRef.current = mutedConversationIds;
  }, [mutedConversationIds]);

  // Mirror the total unread message count into the window/document title
  // (e.g. "(3) Bloop") so there's a way to tell at a glance whether anything
  // new has arrived while minimized, behind other windows, or just not
  // focused — matching the Slack/Discord/Gmail convention (issue #42).
  // Muted conversations (see `mutedConversationIds`) are excluded from the
  // count, same as the nav-rail's `totalUnread` below, so a muted chat
  // never puts a number back in front of the app the viewer just silenced.
  // Computed directly from `conversations` rather than reusing the
  // render-scoped `totalUnread` further down, since this effect must run
  // unconditionally (reverting the title to plain "Bloop" once
  // conversations are cleared on logout, before the authenticated view's
  // early return would even compute that render-scoped value).
  useEffect(() => {
    const totalUnreadForTitle = sumUnreadExcludingMuted(conversations, mutedConversationIds);
    document.title = computeDocumentTitle("Bloop", totalUnreadForTitle);
  }, [conversations, mutedConversationIds]);

  useEffect(() => {
    setSpoilerResetVersion((v) => v + 1);
  }, [selectedConversationId]);

  useEffect(() => {
    const onFocus = () => setIsWindowFocused(!document.hidden);
    const onBlur = () => {
      setIsWindowFocused(false);
      setSpoilerResetVersion((v) => v + 1);
    };
    const onVisibilityChange = () => {
      const focused = !document.hidden && document.hasFocus();
      setIsWindowFocused(focused);
      if (!focused) {
        setSpoilerResetVersion((v) => v + 1);
      }
    };

    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibilityChange);

    let active = true;
    const unlistenPromise = tauriClient
      .onWindowFocusChanged(({ focused }) => {
        if (active) {
          const nextFocused = focused && !document.hidden;
          setIsWindowFocused(nextFocused);
          if (!nextFocused) {
            setSpoilerResetVersion((v) => v + 1);
          }
        }
      })
      .catch(() => null);

    return () => {
      active = false;
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      unlistenPromise.then((fn) => fn?.());
    };
  }, []);

  // Surface OS-level network connectivity loss/recovery (issue #46): the
  // app otherwise gives no feedback when `navigator.onLine` goes false, so
  // sends and realtime updates would silently stop working with no
  // explanation. `offlineSince` is a plain local timestamp (not state) since
  // it only feeds the one-shot duration calculation on reconnect and
  // shouldn't itself trigger a re-render.
  useEffect(() => {
    let offlineSince: number | null =
      typeof navigator !== "undefined" && !navigator.onLine ? Date.now() : null;

    const handleOffline = () => {
      offlineSince = Date.now();
      setIsOnline(false);
      setReconnectNotice(null);
    };
    const handleOnline = () => {
      setIsOnline(true);
      if (offlineSince !== null) {
        setReconnectNotice(formatOfflineDuration(Date.now() - offlineSince));
        offlineSince = null;
      }
      void tauriClient.outboxFlush().catch(() => {});
    };

    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    return () => {
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
    };
  }, []);

  // Auto-dismiss the "Back online" confirmation a few seconds after it
  // appears, same convention as other transient confirmations in the app.
  useEffect(() => {
    if (reconnectNotice === null) return;
    const timer = setTimeout(() => setReconnectNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [reconnectNotice]);

  // Open the keyboard shortcuts help modal on the conventional `?` key
  // (Slack/Discord/Linear), unless the user is actively typing in an
  // editable field — see `shouldOpenShortcutsHelp` (issue #48). Also open
  // the in-conversation search bar on Ctrl+F / Cmd+F — the browser/Slack/
  // Discord "find" convention — as an alternative to the header's search
  // icon, overriding the browser's own native find-in-page since there's
  // nothing for it to search within a desktop webview shell. And focus the
  // sidebar's conversation filter box on a bare `/` press, the Slack/
  // Linear/GitHub "jump to search" convention (issue #78).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement as HTMLElement | null;
      const zoomAction = resolveAppZoomShortcutAction(e.key, e.ctrlKey || e.metaKey);
      if (zoomAction) {
        e.preventDefault();
        if (zoomAction === "reset") setAppZoom(DEFAULT_APP_ZOOM);
        else setAppZoom((z) => stepAppZoomLevel(z, zoomAction === "zoom_in" ? 1 : -1));
        return;
      }
      if (
        shouldOpenShortcutsHelp(
          e.key,
          active?.tagName ?? null,
          active?.isContentEditable ?? false
        )
      ) {
        setActiveModal("shortcuts");
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "l" && userRef.current) {
        e.preventDefault();
        void handleLockSession();
        return;
      }
      if (shouldOpenConversationSearch(e.key, e.ctrlKey || e.metaKey) && selectedConversationIdRef.current) {
        e.preventDefault();
        setSearchOpen(true);
        return;
      }
      if (shouldOpenQuickSwitcher(e.key, e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        setActiveModal("quick_switcher");
        return;
      }
      if (
        shouldFocusConversationFilter(
          e.key,
          active?.tagName ?? null,
          active?.isContentEditable ?? false
        )
      ) {
        e.preventDefault();
        setSidebarTab("conversations");
        requestAnimationFrame(() => {
          document.getElementById("sidebar-conversation-filter")?.focus();
        });
        return;
      }
      const curConvs = conversationsRef.current;
      const curSelected = selectedConversationIdRef.current;
      const unreadJumpDirection = getUnreadConversationJumpDirection(
        e.key,
        e.altKey,
        e.shiftKey
      );
      if (unreadJumpDirection !== null && curConvs.length > 0) {
        e.preventDefault();
        const orderedIds = sortConversationsForSidebar(
          curConvs,
          pinnedConversationIdsRef.current
        ).map((c) => c.id);
        const unreadIds = getUnreadForDisplayConversationIds(
          curConvs,
          manuallyUnreadConversationIdsRef.current
        );
        const nextUnreadId = getNextUnreadConversationId(
          orderedIds,
          curSelected,
          unreadJumpDirection,
          unreadIds
        );
        if (nextUnreadId) handleSelectConversationRef.current(nextUnreadId);
        return;
      }
      const direction = getConversationSwitchDirection(e.key, e.altKey);
      if (direction !== null && curConvs.length > 0) {
        e.preventDefault();
        const orderedIds = sortConversationsForSidebar(
          curConvs,
          pinnedConversationIdsRef.current
        ).map((c) => c.id);
        const nextId = getAdjacentConversationId(orderedIds, curSelected, direction);
        if (nextId) handleSelectConversationRef.current(nextId);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const refreshContactsAndConversations = useCallback(async () => {
    const [cList, reqOverview, convList] = await Promise.all([
      tauriClient.contactList(),
      tauriClient.contactListRequests(),
      tauriClient.conversationList(),
    ]);
    setContacts(cList);
    setContactRequests(reqOverview);
    setConversations(convList);
  }, []);

  // Bulk "mark all as read" (issue #96) — mirrors the per-conversation flow
  // the selection effect already runs (fetch recent messages, mark the last
  // incoming one seen), applied to every conversation with a real unread
  // count, plus clearing the purely client-side manually-marked-unread flag
  // (issue #86) on every conversation that has it. One conversation failing
  // (e.g. a transient network error) shouldn't block marking the rest.
  const handleMarkAllConversationsRead = useCallback(async () => {
    if (!user) return;
    await tauriClient.conversationMarkAllRead();
    setConversations((prev) => clearAllAttentionIds(prev));
    setManuallyUnreadConversationIds((prev) => {
      if (prev.length === 0) return prev;
      saveManuallyUnreadConversationIds(user.id, []);
      return [];
    });
    await refreshContactsAndConversations();
  }, [user, refreshContactsAndConversations]);

  useEffect(() => {
    void tauriClient.windowSetTheme(darkMode).catch(() => {});
  }, [darkMode]);

  useEffect(() => {
    let active = true;
    const unlisten = tauriClient
      .onNotificationPlaySound(() => {
        if (active && myAvailabilityRef.current !== "dnd") playNotificationChime();
      })
      .catch(() => null);
    return () => {
      active = false;
      unlisten.then((fn) => fn?.());
    };
  }, []);

  useEffect(() => {
    tauriClient
      .preferencesGet()
      .then(setDesktopPreferences)
      .catch(() => {});
    tauriClient
      .authRestoreSession()
      .then((restored) => {
        if (!restored) return;
        if (restored.status === "locked") {
          setLockedSession({
            username: restored.locked_username || "",
            displayName: restored.locked_display_name || "Locked User",
          });
        } else if (restored.status === "unlocked" && restored.profile) {
          setUser(restored.profile);
          setMyAvailability(restored.my_availability ?? "available");
          setMyStatusNote(restored.my_status_note ?? null);
          setMyStatusExpiresAt(restored.my_status_expires_at ?? null);
          setBookmarkedMessageIds(new Set(restored.bookmarked_message_ids ?? []));
          setArchivedConversationIds(restored.archived_conversation_ids ?? []);
          setTimedMutes(restored.timed_mutes ?? {});
          setContactNicknames(restored.contact_nicknames ?? {});
          setQuickSendEmojis(restored.quick_send_emojis ?? {});
          setQuickReactionEmojis(restored.quick_reaction_emojis ?? []);
          void tauriClient
            .bookmarkList()
            .then(setSavedBookmarks)
            .catch(() => {});
          hydrateAlertModes(
            restored.profile.id,
            restored.conversation_alert_modes ?? {},
            restored.muted_conversation_ids
          );
        }
      })
      .catch(() => {})
      .finally(() => setBooting(false));
  }, []);

  useEffect(() => {
    let active = true;
    const unlisten = tauriClient
      .onSessionLocked((dto) => {
        if (!active) return;
        setSpoilerResetVersion((v) => v + 1);
        purgeSessionUiState();
        setLockedSession({
          username: dto.locked_username || "",
          displayName: dto.locked_display_name || "Locked User",
        });
      })
      .catch(() => null);
    return () => {
      active = false;
      unlisten.then((fn) => fn?.());
    };
  }, [purgeSessionUiState]);

  useEffect(() => {
    let active = true;
    const unlisten = tauriClient
      .onContactNicknamesUpdated(({ contact_nicknames }) => {
        if (!active) return;
        setContactNicknames(contact_nicknames);
      })
      .catch(() => null);
    return () => {
      active = false;
      unlisten.then((fn) => fn?.());
    };
  }, []);

  useEffect(() => {
    let active = true;
    const unlisten = tauriClient
      .onEmojiPreferencesUpdated((prefs) => {
        if (!active) return;
        setQuickSendEmojis(prefs.quick_send_emojis ?? {});
        setQuickReactionEmojis(prefs.quick_reaction_emojis ?? []);
      })
      .catch(() => null);
    return () => {
      active = false;
      unlisten.then((fn) => fn?.());
    };
  }, []);

  useEffect(() => {
    let active = true;
    const unlisten = tauriClient
      .onNotificationOpenConversation(({ conversation_id }) => {
        if (!active) return;
        if (userRef.current) {
          handleSelectConversationRef.current(conversation_id);
        } else {
          pendingOpenConversationIdRef.current = conversation_id;
        }
      })
      .catch(() => null);
    return () => {
      active = false;
      unlisten.then((fn) => fn?.());
    };
  }, []);

  useEffect(() => {
    let active = true;
    const unlistenPromise = tauriClient.onUpdateStateChanged((status) => {
      if (active) {
        setUpdateStatus(status);
        if (status.phase === "available") {
          setUpdateBannerDismissed(false);
        }
      }
    });
    tauriClient
      .updateGetStatus()
      .then((status) => {
        if (active) setUpdateStatus(status);
      })
      .catch(() => {});
    tauriClient
      .updateCheck(true)
      .then((status) => {
        if (active) setUpdateStatus(status);
      })
      .catch(() => {});

    return () => {
      active = false;
      unlistenPromise.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    if (!user) return;
    refreshContactsAndConversations();
  }, [user, refreshContactsAndConversations]);

  useEffect(() => {
    if (!user) clearDrafts();
  }, [user?.id, clearDrafts]);

  const handleResetConversationUi = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery("");
  }, []);
  const handleToggleInspector = useCallback(() => {
    setInspectorOpen((prev) => {
      const next = !prev;
      saveVaultInspectorOpen(next);
      return next;
    });
  }, []);
  const handleMessageCommitted = useCallback(
    (sent: MessageDto) => {
      if (!user) return;
      setConversations((prev) =>
        applyMessageUpsertToConversations(prev, sent, user.id, sent.conversation_id).next
      );
    },
    [user]
  );

  const handleClearConversationUnread = useCallback((conversationId: string) => {
    setConversations((prev) => {
      const target = prev.find((c) => c.id === conversationId);
      if (!target || target.unread_count === 0) return prev;
      return prev.map((c) => (c.id === conversationId ? { ...c, unread_count: 0 } : c));
    });
  }, []);

  const {
    messages,
    setMessages,
    pinnedMessages,
    setPinnedMessages,
    hasMoreHistory,
    loadingEarlierMessages,
    isViewingHistorical,
    isViewingHistoricalRef,
    historicalNewCount,
    setHistoricalNewCount,
    handleJumpToPresent,
    replyingTo,
    replyQuoteText,
    handleStartReply,
    highlightedMessageId,
    autoEditMessageId,
    unreadDividerMessageId,
    scrollToMessage,
    scheduleJumpToMessage,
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
  } = useConversationMessages({
    user,
    selectedConversationId,
    conversationsRef,
    onResetConversationUi: handleResetConversationUi,
    onMessageCommitted: handleMessageCommitted,
    onClearConversationUnread: handleClearConversationUnread,
    onRestoreDraft: flushDraft,
  });
  resetOnLogoutRef.current = resetOnLogout;

  const handleAddContactByUsername = useCallback(
    async (uname: string) => {
      const res = await tauriClient.contactAddByUsername(uname);
      await refreshContactsAndConversations();
      return res;
    },
    [refreshContactsAndConversations]
  );

  const handleRespondContactRequest = useCallback(
    async (requesterId: string, accept: boolean) => {
      await tauriClient.contactRespondRequest(requesterId, accept);
      await refreshContactsAndConversations();
    },
    [refreshContactsAndConversations]
  );

  const handleCancelContactRequest = useCallback(
    async (recipientId: string) => {
      await tauriClient.contactCancelRequest(recipientId);
      await refreshContactsAndConversations();
    },
    [refreshContactsAndConversations]
  );

  const handleRemoveContact = useCallback(
    async (contactUserId: string) => {
      await tauriClient.contactRemove(contactUserId);
      await refreshContactsAndConversations();
    },
    [refreshContactsAndConversations]
  );

  const handleBlockUser = useCallback(
    async (targetUserId: string) => {
      await tauriClient.contactBlock(targetUserId);
      await refreshContactsAndConversations();
    },
    [refreshContactsAndConversations]
  );

  const handleUnblockUser = useCallback(
    async (targetUserId: string) => {
      await tauriClient.contactUnblock(targetUserId);
      await refreshContactsAndConversations();
    },
    [refreshContactsAndConversations]
  );

  const handleStartDirectChat = useCallback(
    async (contactId: string) => {
      const conv = await tauriClient.conversationStartDirect(contactId);
      await refreshContactsAndConversations();
      setSelectedConversationId(conv.id);
      setSidebarTab("conversations");
    },
    [refreshContactsAndConversations]
  );

  const handleOpenCreateGroup = useCallback(() => setActiveModal("group_create"), []);

  const handleOpenGroupSettings = useCallback(
    (conversationId: string) => {
      handleSelectConversation(conversationId);
      setActiveModal("group_manage");
    },
    [handleSelectConversation]
  );

  const handleLeaveGroup = useCallback(
    async (conversationId: string) => {
      await tauriClient.conversationLeaveGroup(conversationId);
      setSelectedConversationId((cur) => (cur === conversationId ? null : cur));
      flushDraft(conversationId, "");
      await refreshContactsAndConversations();
    },
    [flushDraft, refreshContactsAndConversations]
  );

  const handleDraftChangeForActive = useCallback(
    (text: string) => {
      if (selectedConversationId) {
        flushDraft(selectedConversationId, text);
      }
    },
    [selectedConversationId, flushDraft]
  );

  const handleTypingChangeForActive = useCallback(
    (isTyping: boolean) => {
      if (selectedConversationId && desktopPreferences.show_typing_indicators) {
        const activeConv = conversationsRef.current.find(
          (c) => c.id === selectedConversationId
        );
        if (activeConv?.is_self) return;
        tauriClient.typingSetStatus(selectedConversationId, isTyping).catch(() => {});
      }
    },
    [selectedConversationId, desktopPreferences.show_typing_indicators]
  );

  const handleOpenNoteToSelf = useCallback(async () => {
    const conv = await tauriClient.conversationOpenNoteToSelf();
    setConversations((prev) => {
      const exists = prev.some((c) => c.id === conv.id);
      const next = exists ? prev.map((c) => (c.id === conv.id ? conv : c)) : [conv, ...prev];
      return [...next].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    });
    handleSelectConversation(conv.id);
  }, [handleSelectConversation]);

  const handleConversationRemoved = useCallback((cid: string) => {
    setTypingByConv((prev) => {
      if (!(cid in prev)) return prev;
      const next = { ...prev };
      delete next[cid];
      return next;
    });
    if (selectedConversationIdRef.current === cid) {
      setSelectedConversationId(null);
      setActiveModal((m) => (m === "group_manage" ? null : m));
      setForwardingMessageIds(null);
    }
  }, []);

  const handleHistoricalNewMessage = useCallback(() => {
    setHistoricalNewCount((c) => c + 1);
  }, [setHistoricalNewCount]);

  useEffect(() => {
    if (!user?.id) return;
    const id = window.setInterval(() => {
      setLastActiveTick((t) => (t + 1) % 1_000_000);
    }, 30_000);
    return () => window.clearInterval(id);
  }, [user?.id]);

  useRealtimeEvents({
    userId: user?.id ?? null,
    userRef,
    selectedConversationIdRef,
    conversationsRef,
    mutedConversationIdsRef,
    conversationAlertModesRef,
    myAvailabilityRef,
    notificationSoundEnabledRef,
    isWindowFocusedRef,
    contactNicknamesRef,
    setOnlineUserIds,
    setPresenceByUser,
    onLastActiveMap: (lastActiveByUser) => {
      setContacts((prev) =>
        prev.map((c) =>
          Object.prototype.hasOwnProperty.call(lastActiveByUser, c.id)
            ? { ...c, last_active_at: lastActiveByUser[c.id] }
            : c
        )
      );
      setConversations((prev) =>
        prev.map((conv) => ({
          ...conv,
          members: conv.members.map((m) =>
            Object.prototype.hasOwnProperty.call(lastActiveByUser, m.user_id)
              ? { ...m, last_active_at: lastActiveByUser[m.user_id] }
              : m
          ),
        }))
      );
    },
    onLocalPresenceSync: (local) => {
      setMyAvailability(local.availability);
      setMyStatusNote(local.status_note);
      if (local.availability === "available" && !local.status_note) {
        setMyStatusExpiresAt(null);
      }
    },
    setTypingByConv,
    setMessages,
    setPinnedMessages,
    setMessageToasts,
    setConversations,
    onRefreshContactsAndConversations: refreshContactsAndConversations,
    onConversationRemoved: handleConversationRemoved,
    isViewingHistoricalRef,
    onHistoricalNewMessage: handleHistoricalNewMessage,
    onConversationOrganizationUpdated: (payload) => {
      setConversationAlertModes(payload.conversation_alert_modes);
      setMutedConversationIds(payload.muted_conversation_ids);
      setTimedMutes(payload.timed_mutes);
      setArchivedConversationIds(payload.archived_conversation_ids);
    },
    onMessagesExpired: ({ conversation_id, message_ids }) => {
      const expiredSet = new Set(message_ids);
      if (expiredSet.size === 0) return;
      if (conversation_id === selectedConversationIdRef.current) {
        setMessages((prev) =>
          prev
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
            )
        );
        setPinnedMessages((prev) => prev.filter((p) => !expiredSet.has(p.message_id)));
        setHydratedSharedMedia((prev) => prev.filter((item) => !expiredSet.has(item.message_id)));
      }
      setBookmarkedMessageIds((prev) => {
        let changed = false;
        const next = new Set(prev);
        for (const id of expiredSet) {
          if (next.delete(id)) changed = true;
        }
        return changed ? next : prev;
      });
      setSavedBookmarks((prev) => prev.filter((b) => !expiredSet.has(b.message_id)));
      setConversations((prev) =>
        prev.map((c) =>
          c.id === conversation_id
            ? {
                ...c,
                unread_attention_message_ids: c.unread_attention_message_ids.filter(
                  (id) => !expiredSet.has(id)
                ),
              }
            : c
        )
      );
      void refreshContactsAndConversations();
    },
  });

  const activeConversation =
    conversations.find((c) => c.id === selectedConversationId) || null;

  const galleryItems = useMemo(
    () =>
      activeConversation
        ? buildConversationMediaGallery(messages, hydratedSharedMedia, activeConversation.id)
        : [],
    [activeConversation, messages, hydratedSharedMedia]
  );

  useEffect(() => {
    setLightboxMessageId(null);
    setHydratedSharedMedia([]);
    lastLightboxIndexRef.current = 0;
  }, [selectedConversationId]);

  useEffect(() => {
    if (!lightboxMessageId) return;
    const idx = galleryItems.findIndex((item) => item.messageId === lightboxMessageId);
    if (idx >= 0) {
      lastLightboxIndexRef.current = idx;
      return;
    }
    setLightboxMessageId((prev) =>
      reconcileLightboxAfterRemoval(galleryItems, prev, lastLightboxIndexRef.current)
    );
  }, [galleryItems, lightboxMessageId]);

  if (booting) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-[var(--bg-canvas)] text-xs text-[var(--text-muted)]">
        Restoring Windows DPAPI session...
      </div>
    );
  }

  const privacyShieldOverlay = !isWindowFocused ? (
    <div
      role="status"
      aria-live="polite"
      className="absolute inset-0 z-[100] backdrop-blur-2xl bg-[var(--bg-canvas)]/85 flex flex-col items-center justify-center gap-3 select-none"
    >
      <img
        src={appIcon}
        alt="Bloop"
        className="w-14 h-14 rounded-2xl object-cover shadow-lg"
      />
      <p className="text-sm font-medium text-[var(--text-primary)]">
        Window unfocused — content hidden for privacy
      </p>
    </div>
  ) : null;

  if (!user && lockedSession) {
    return (
      <div className="flex flex-col h-screen w-screen overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
        <Titlebar unlocked={false} />
        <div className="relative flex-1 min-h-0 overflow-hidden">
          <div
            className={!isWindowFocused ? "h-full w-full select-none pointer-events-none" : "h-full w-full"}
            aria-hidden={!isWindowFocused}
          >
            <LockScreen
              username={lockedSession.username}
              displayName={lockedSession.displayName}
              onUnlock={handleUnlockSession}
              onSignOut={handleSignOut}
            />
          </div>
          {privacyShieldOverlay}
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex flex-col h-screen w-screen overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
        <Titlebar unlocked={false} />
        <div className="relative flex-1 min-h-0 overflow-hidden">
          <div
            className={
              !isWindowFocused
                ? "h-full w-full select-none pointer-events-none"
                : "h-full w-full"
            }
            aria-hidden={!isWindowFocused}
          >
            {updateStatus.phase === "available" && !updateBannerDismissed && (
              <div className="fixed top-3 left-1/2 -translate-x-1/2 z-40 flex items-center gap-3 px-4 py-2 rounded-xl border border-[var(--accent-primary)]/40 bg-[var(--bg-surface)] shadow-xl text-xs">
                <span>
                  Update v{updateStatus.latest_version} available
                </span>
                <button
                  type="button"
                  onClick={handleInstallUpdate}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--accent-primary)] text-white font-medium hover:bg-[var(--accent-primary)]/90"
                >
                  <Download className="w-3.5 h-3.5" />
                  Update
                </button>
                <button
                  type="button"
                  onClick={() => setUpdateBannerDismissed(true)}
                  className="p-1 rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                  title="Dismiss"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            <AuthScreen
              updateStatus={updateStatus}
              onCheckUpdate={handleCheckUpdate}
              onInstallUpdate={handleInstallUpdate}
              onLogin={async (u, p) => {
                const prof = await tauriClient.authLogin(u, p);
                setUser(prof);
                void tauriClient
                  .authRestoreSession()
                  .then((restored) => {
                    setContactNicknames(restored.contact_nicknames ?? {});
                    setQuickSendEmojis(restored.quick_send_emojis ?? {});
                    setQuickReactionEmojis(restored.quick_reaction_emojis ?? []);
                    hydrateAlertModes(
                      prof.id,
                      restored.conversation_alert_modes ?? {},
                      restored.muted_conversation_ids
                    );
                  })
                  .catch(() => {
                    hydrateAlertModes(prof.id, {}, loadMutedConversationIds(prof.id));
                  });
              }}
              onRegister={async (u, p, dn) => {
                const prof = await tauriClient.authRegister(u, p, dn);
                setUser(prof);
                hydrateAlertModes(prof.id, {}, loadMutedConversationIds(prof.id));
              }}
              onRecoverAccount={async (u, rk, np) => {
                const prof = await tauriClient.authRecoverAccount(u, rk, np);
                setUser(prof);
                void tauriClient
                  .authRestoreSession()
                  .then((restored) => {
                    setContactNicknames(restored.contact_nicknames ?? {});
                    setQuickSendEmojis(restored.quick_send_emojis ?? {});
                    setQuickReactionEmojis(restored.quick_reaction_emojis ?? []);
                    hydrateAlertModes(
                      prof.id,
                      restored.conversation_alert_modes ?? {},
                      restored.muted_conversation_ids
                    );
                  })
                  .catch(() => {
                    hydrateAlertModes(prof.id, {}, loadMutedConversationIds(prof.id));
                  });
              }}
            />
          </div>
          {privacyShieldOverlay}
        </div>
      </div>
    );
  }

  const activeTypingUsers = activeConversation
    ? (typingByConv[activeConversation.id] || []).filter(
        (t) => t.user_id !== user.id
      )
    : [];

  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <Titlebar
        unlocked={true}
        onOpenSearch={() => setActiveModal("quick_switcher")}
      />
      <div className="relative flex-1 min-h-0 overflow-hidden">
        <div
          className={
            !isWindowFocused
              ? "h-full w-full flex flex-col select-none pointer-events-none"
              : "h-full w-full flex flex-col"
          }
          aria-hidden={!isWindowFocused}
        >
        <AppShell
        sidebar={
          <Sidebar
            currentUserId={user.id}
            contacts={contacts}
            contactRequests={contactRequests}
            conversations={conversations}
            selectedConversationId={selectedConversationId}
            onlineUserIds={onlineUserIds}
            presenceByUser={presenceByUser}
            typingByConversation={typingByConv}
            mutedConversationIds={mutedConversationIds}
            pinnedConversationIds={pinnedConversationIds}
            manuallyUnreadConversationIds={manuallyUnreadConversationIds}
            drafts={drafts}
            use24Hour={use24Hour}
            statusDock={
              <UserStatusDock
                user={user}
                darkMode={darkMode}
                myAvailability={myAvailability}
                myStatusNote={myStatusNote}
                myStatusExpiresAt={myStatusExpiresAt}
                onChangePresence={async (availability, statusNote, expiresAt) => {
                  const res = await tauriClient.presenceSetStatus(
                    availability,
                    statusNote,
                    expiresAt
                  );
                  setMyAvailability(res.availability);
                  setMyStatusNote(res.status_note);
                  setMyStatusExpiresAt(res.status_expires_at ?? null);
                }}
                onToggleDarkMode={() => setDarkMode((d) => !d)}
                onLockSession={() => {
                  void handleLockSession();
                }}
                onOpenShortcuts={() => setActiveModal("shortcuts")}
                onOpenProfile={() => setActiveModal("profile")}
              />
            }
            activeTab={sidebarTab}
            onTabChange={setSidebarTab}
            onToggleMuted={handleToggleMutedConversation}
            conversationAlertModes={conversationAlertModes}
            onSetConversationAlertMode={handleSetConversationAlertMode}
            onTogglePinned={handleTogglePinnedConversation}
            onToggleManuallyUnread={handleToggleManuallyUnreadConversation}
            onMarkAllRead={handleMarkAllConversationsRead}
            onAddContactByUsername={handleAddContactByUsername}
            onRespondContactRequest={handleRespondContactRequest}
            onCancelContactRequest={handleCancelContactRequest}
            onRemoveContact={handleRemoveContact}
            onBlockUser={handleBlockUser}
            onUnblockUser={handleUnblockUser}
            onStartDirectChat={handleStartDirectChat}
            onSelectConversation={handleSelectConversation}
            onOpenCreateGroup={handleOpenCreateGroup}
            onOpenGroupSettings={handleOpenGroupSettings}
            onLeaveGroup={handleLeaveGroup}
            savedBookmarks={savedBookmarks}
            onJumpToBookmark={(cid, mid) => {
              if (cid === selectedConversationId) {
                scrollToMessage(mid);
              } else {
                scheduleJumpToMessage(cid, mid);
                setSelectedConversationId(cid);
              }
            }}
            onRemoveBookmark={(cid, mid) => {
              void tauriClient
                .bookmarkToggle(cid, mid)
                .then((res) => {
                  setBookmarkedMessageIds(new Set(res.bookmarked_message_ids));
                  setSavedBookmarks((prev) => prev.filter((b) => b.message_id !== mid));
                })
                .catch(() => {});
            }}
            archivedConversationIds={archivedConversationIds}
            timedMutes={timedMutes}
            onToggleArchived={(cid) => {
              const next = archivedConversationIds.includes(cid)
                ? archivedConversationIds.filter((id) => id !== cid)
                : [...archivedConversationIds, cid];
              setArchivedConversationIds(next);
              void tauriClient.preferencesUpdate({ archivedConversationIds: next }).catch(() => {});
            }}
            onOpenNoteToSelf={handleOpenNoteToSelf}
            contactNicknames={contactNicknames}
            onEditNickname={setNicknameTarget}
            onSetTimedMute={(cid, durationHours) => {
              if (!user) return;
              if (durationHours === null) {
                const nextTimed = { ...timedMutes };
                const prevMode = nextTimed[cid]?.previous_mode ?? "all";
                delete nextTimed[cid];
                const nextModes = { ...conversationAlertModes, [cid]: prevMode };
                const nextMuted = Object.entries(nextModes).filter(([, m]) => m === "muted").map(([id]) => id);
                setTimedMutes(nextTimed);
                setConversationAlertModes(nextModes);
                setMutedConversationIds(nextMuted);
                saveConversationAlertModes(user.id, nextModes);
                saveMutedConversationIds(user.id, nextMuted);
                void tauriClient
                  .preferencesUpdate({
                    timedMutes: nextTimed,
                    conversationAlertModes: nextModes,
                    mutedConversationIds: nextMuted,
                  })
                  .catch(() => {});
                return;
              }
              const curMode = conversationAlertModes[cid] ?? (mutedConversationIds.includes(cid) ? "muted" : "all");
              const entry: TimedMuteDto = {
                muted_until: new Date(Date.now() + durationHours * 3600_000).toISOString(),
                previous_mode: curMode === "muted" ? "all" : curMode,
              };
              const nextTimed = { ...timedMutes, [cid]: entry };
              const nextModes = { ...conversationAlertModes, [cid]: "muted" as const };
              const nextMuted = Array.from(new Set([...mutedConversationIds, cid]));
              setTimedMutes(nextTimed);
              setConversationAlertModes(nextModes);
              setMutedConversationIds(nextMuted);
              saveConversationAlertModes(user.id, nextModes);
              saveMutedConversationIds(user.id, nextMuted);
              void tauriClient
                .preferencesUpdate({
                  timedMutes: nextTimed,
                  conversationAlertModes: nextModes,
                  mutedConversationIds: nextMuted,
                })
                .catch(() => {});
            }}
          />
        }
        inspector={
          activeConversation ? (
            <VaultInspector
              open={inspectorOpen}
              conversation={activeConversation}
              currentUserId={user.id}
              onlineUserIds={onlineUserIds}
              presenceByUser={presenceByUser}
              messages={messages}
              pinnedMessages={pinnedMessages}
              use24Hour={use24Hour}
              spoilerResetVersion={spoilerResetVersion}
              contactNicknames={contactNicknames}
              onEditNickname={setNicknameTarget}
              onClose={() => {
                setInspectorOpen(false);
                saveVaultInspectorOpen(false);
              }}
              onJumpToMessage={scrollToMessage}
              onUnpinMessage={handleUnpinMessage}
              onOpenGroupDrawer={() => setActiveModal("group_manage")}
              onOpenLightbox={setLightboxMessageId}
              onSharedMediaLoaded={setHydratedSharedMedia}
              onSetDisappearingTimer={async (ttlSeconds) => {
                const updated = await tauriClient.conversationSetDisappearingTimer(
                  activeConversation.id,
                  ttlSeconds
                );
                setConversations((prev) => mergeConversationUpdate(prev, updated));
              }}
              quickSendEmoji={resolveQuickSendEmoji(quickSendEmojis, activeConversation.id)}
              onChangeQuickSendEmoji={async (emoji) => {
                const prefs = await tauriClient.conversationQuickEmojiSet(
                  activeConversation.id,
                  emoji
                );
                setQuickSendEmojis(prefs.quick_send_emojis);
                setQuickReactionEmojis(prefs.quick_reaction_emojis);
              }}
              alertMode={
                conversationAlertModes[activeConversation.id] ??
                (mutedConversationIds.includes(activeConversation.id) ? "muted" : "all")
              }
              onChangeAlertMode={(mode) =>
                handleSetConversationAlertMode(activeConversation.id, mode)
              }
              timedMute={timedMutes[activeConversation.id]}
              onSetTimedMute={(durationHours) => {
                if (!user || durationHours === null) return;
                const curMode =
                  conversationAlertModes[activeConversation.id] ??
                  (mutedConversationIds.includes(activeConversation.id) ? "muted" : "all");
                const entry: TimedMuteDto = {
                  muted_until: new Date(Date.now() + durationHours * 3600_000).toISOString(),
                  previous_mode: curMode === "muted" ? "all" : curMode,
                };
                const nextTimed = { ...timedMutes, [activeConversation.id]: entry };
                const nextModes = {
                  ...conversationAlertModes,
                  [activeConversation.id]: "muted" as const,
                };
                const nextMuted = Array.from(
                  new Set([...mutedConversationIds, activeConversation.id])
                );
                setTimedMutes(nextTimed);
                setConversationAlertModes(nextModes);
                setMutedConversationIds(nextMuted);
                saveConversationAlertModes(user.id, nextModes);
                saveMutedConversationIds(user.id, nextMuted);
                void tauriClient
                  .preferencesUpdate({
                    timedMutes: nextTimed,
                    conversationAlertModes: nextModes,
                    mutedConversationIds: nextMuted,
                  })
                  .catch(() => {});
              }}
            />
          ) : undefined
        }
        stage={
          <>
            {!isOnline && (
              <div className="px-4 py-2 border-b border-[var(--border-hairline)] bg-red-500/10 flex items-center gap-2 text-xs">
                <WifiOff className="w-3.5 h-3.5" />
                <span>
                  You&rsquo;re offline. New messages are queued locally and will send automatically when reconnected.
                </span>
              </div>
            )}
            {isOnline && reconnectNotice && (
              <div className="px-4 py-2 border-b border-[var(--border-hairline)] bg-emerald-500/10 flex items-center justify-between gap-3 text-xs">
                <span className="inline-flex items-center gap-2">
                  <Wifi className="w-3.5 h-3.5" />
                  Back online — you were offline for {reconnectNotice}.
                </span>
                <button
                  type="button"
                  onClick={() => setReconnectNotice(null)}
                  className="px-2 py-1 rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                >
                  Dismiss
                </button>
              </div>
            )}
            {updateStatus.phase === "available" && !updateBannerDismissed && (
              <div className="px-4 py-2 border-b border-[var(--border-hairline)] bg-[var(--accent-primary)]/10 flex items-center justify-between gap-3 text-xs">
                <span>
                  Bloop v{updateStatus.latest_version} is available.
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleInstallUpdate}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--accent-primary)] text-white font-medium hover:bg-[var(--accent-primary)]/90"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Update
                  </button>
                  <button
                    type="button"
                    onClick={() => setUpdateBannerDismissed(true)}
                    className="px-2 py-1 rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}
            {activeConversation ? (
              <>
                <ChatHeader
                  conversation={activeConversation}
                  currentUserId={user.id}
                  onlineUserIds={onlineUserIds}
                  presenceByUser={presenceByUser}
                  inspectorOpen={inspectorOpen}
                  pinnedCount={pinnedMessages.length}
                  searchOpen={searchOpen}
                  onToggleInspector={handleToggleInspector}
                  onToggleSearch={() => {
                    setSearchOpen((v) => !v);
                    setSearchQuery("");
                  }}
                  onOpenGroupDrawer={() => setActiveModal("group_manage")}
                  contactNicknames={contactNicknames}
                  onEditNickname={setNicknameTarget}
                />
                <PinnedMessageBanner
                  conversationId={activeConversation.id}
                  pinnedMessages={pinnedMessages}
                  contactNicknames={contactNicknames}
                  onJumpToMessage={scrollToMessage}
                  onOpenAllPins={() => {
                    setInspectorOpen(true);
                    saveVaultInspectorOpen(true);
                  }}
                />
                {searchOpen && (
                  <MessageSearchBar
                    conversationId={activeConversation.id}
                    messages={messages}
                    members={activeConversation.members}
                    currentUserId={user.id}
                    contactNicknames={contactNicknames}
                    onJumpToMessage={scrollToMessage}
                    onClose={() => {
                      setSearchOpen(false);
                      setSearchQuery("");
                    }}
                    onQueryChange={setSearchQuery}
                  />
                )}
                <>
                  <MessageTimeline
                      key={`timeline-${activeConversation.id}`}
                      messages={messages}
                      currentUserId={user.id}
                      highlightedMessageId={highlightedMessageId}
                      unreadDividerMessageId={unreadDividerMessageId}
                      searchQuery={searchOpen ? searchQuery : ""}
                      currentUsername={user.username}
                      use24Hour={use24Hour}
                      spoilerResetVersion={spoilerResetVersion}
                      hasMoreHistory={hasMoreHistory}
                      loadingEarlier={loadingEarlierMessages}
                      onLoadEarlier={handleLoadEarlierMessages}
                      onEditMessage={handleEditMessage}
                      onRemoveMessage={handleRemoveMessage}
                      onReplyMessage={handleStartReply}
                      onTogglePinMessage={handleTogglePinMessage}
                      onToggleReaction={handleToggleReaction}
                      bookmarkedMessageIds={bookmarkedMessageIds}
                      onToggleBookmarkMessage={async (msg) => {
                        const res = await tauriClient.bookmarkToggle(msg.conversation_id, msg.id);
                        setBookmarkedMessageIds(new Set(res.bookmarked_message_ids));
                        const list = await tauriClient.bookmarkList().catch(() => null);
                        if (list) setSavedBookmarks(list);
                      }}
                      onJumpToMessage={scrollToMessage}
                      unreadAttentionMessageIds={activeConversation.unread_attention_message_ids}
                      onJumpToAttention={(messageId) => {
                        scrollToMessage(messageId);
                        setConversations((prev) =>
                          removeAttentionMessageId(prev, activeConversation.id, messageId)
                        );
                      }}
                      onAttentionMessageViewed={(messageId) =>
                        setConversations((prev) =>
                          removeAttentionMessageId(prev, activeConversation.id, messageId)
                        )
                      }
                      contactNicknames={contactNicknames}
                      autoEditMessageId={autoEditMessageId}
                      onAutoEditConsumed={handleAutoEditConsumed}
                      onRetryOutbox={(cid) => void tauriClient.outboxRetry(cid)}
                      onCancelOutbox={(cid) => void tauriClient.outboxCancel(cid)}
                      onForwardMessages={(ids) => setForwardingMessageIds(ids)}
                      isViewingHistorical={isViewingHistorical}
                      historicalNewCount={historicalNewCount}
                      onJumpToPresent={() => void handleJumpToPresent()}
                      isGroup={activeConversation.is_group}
                      groupHostId={activeConversation.host_id}
                      onOpenLightbox={setLightboxMessageId}
                      quickReactionEmojis={quickReactionEmojis}
                      onCustomizeQuickReactions={() => setActiveModal("profile")}
                      onVotePoll={handleVotePoll}
                      onClosePoll={handleClosePoll}
                    />
                    <TypingIndicator
                      typingUsers={activeTypingUsers}
                      contactNicknames={contactNicknames}
                    />
                    <MessageComposer
                      key={`composer-${activeConversation.id}`}
                      initialText={getDraft(activeConversation.id)}
                      members={activeConversation.members}
                      isGroup={activeConversation.is_group}
                      contactNicknames={contactNicknames}
                      generateLinkPreviews={desktopPreferences?.generate_link_previews ?? true}
                      onOpenPollCreator={
                        activeConversation.is_group
                          ? () => setActiveModal("poll_create")
                          : undefined
                      }
                      onEditLastMessage={handleEditLastMessage}
                      onDraftChange={handleDraftChangeForActive}
                      replyingTo={replyingTo}
                      replyQuoteText={replyQuoteText}
                      quickSendEmoji={resolveQuickSendEmoji(quickSendEmojis, activeConversation.id)}
                      onChangeQuickSendEmoji={async (emoji) => {
                        const prefs = await tauriClient.conversationQuickEmojiSet(
                          activeConversation.id,
                          emoji
                        );
                        setQuickSendEmojis(prefs.quick_send_emojis);
                        setQuickReactionEmojis(prefs.quick_reaction_emojis);
                      }}
                      onCancelReply={handleCancelReply}
                      onSend={handleSendMessage}
                      onTypingChange={handleTypingChangeForActive}
                    />
                </>
              </>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center text-center p-8">
                <img
                  src={appIcon}
                  alt="Bloop"
                  className="w-14 h-14 rounded-2xl object-cover shadow-md mb-3"
                />
                <h2 className="text-base font-semibold mb-1">
                  Bloop E2EE Workspace
                </h2>
                <p className="text-xs text-[var(--text-muted)] max-w-xs">
                  Select a conversation or add a contact by exact username to
                  start an encrypted chat.
                </p>
              </div>
            )}
          </>
        }
      />

      {activeModal === "profile" && (
        <ProfileModal
          user={user}
          updateStatus={updateStatus}
          contactNicknames={contactNicknames}
          use24Hour={use24Hour}
          onToggleClockFormat={() => setUse24Hour((v) => !v)}
          appZoom={appZoom}
          onZoomIn={() => setAppZoom((z) => stepAppZoomLevel(z, 1))}
          onZoomOut={() => setAppZoom((z) => stepAppZoomLevel(z, -1))}
          onResetZoom={() => setAppZoom(DEFAULT_APP_ZOOM)}
          desktopPreferences={desktopPreferences}
          onUpdateDesktopPreferences={handleUpdateDesktopPreferences}
          blockedUsers={contactRequests.blocked}
          onUnblockUser={handleUnblockUser}
          onCheckUpdate={handleCheckUpdate}
          onInstallUpdate={handleInstallUpdate}
          onLogout={handleSignOut}
          quickReactionEmojis={quickReactionEmojis}
          onSetQuickReactions={async (emojis) => {
            const prefs = await tauriClient.quickReactionsSet(emojis);
            setQuickSendEmojis(prefs.quick_send_emojis);
            setQuickReactionEmojis(prefs.quick_reaction_emojis);
          }}
          onClose={() => setActiveModal(null)}
          onSave={async (dn, avatarPath) => {
            const updated = await tauriClient.profileUpdate(dn, avatarPath);
            setUser(updated);
          }}
        />
      )}

      {(activeModal === "group_create" || activeModal === "group_manage") && (
        <GroupManageDrawer
          mode={activeModal === "group_create" ? "create" : "manage"}
          currentUserId={user.id}
          contacts={contacts}
          conversation={activeConversation}
          onClose={() => setActiveModal(null)}
          onCreateGroup={async (name, memberIds, avatarFilePath, topic) => {
            const created = await tauriClient.conversationCreateGroup(
              name,
              memberIds,
              avatarFilePath,
              topic
            );
            await refreshContactsAndConversations();
            setSelectedConversationId(created.id);
          }}
          onRenameGroup={async (cid, name) => {
            await tauriClient.conversationRenameGroup(cid, name);
            await refreshContactsAndConversations();
          }}
          onUpdateGroupAvatar={async (cid, avatarFilePath) => {
            await tauriClient.conversationUpdateGroupAvatar(cid, avatarFilePath);
            await refreshContactsAndConversations();
          }}
          onUpdateGroupTopic={async (cid, topic) => {
            await tauriClient.conversationUpdateGroupTopic(cid, topic);
            await refreshContactsAndConversations();
          }}
          onAddMember={async (cid, uid) => {
            await tauriClient.conversationAddGroupMember(cid, uid);
            await refreshContactsAndConversations();
          }}
          onRemoveMember={async (cid, uid) => {
            await tauriClient.conversationRemoveGroupMember(cid, uid);
            await refreshContactsAndConversations();
          }}
          onLeaveGroup={handleLeaveGroup}
          contactNicknames={contactNicknames}
          onEditNickname={setNicknameTarget}
        />
      )}

      {activeModal === "shortcuts" && (
        <KeyboardShortcutsModal onClose={() => setActiveModal(null)} />
      )}

      {forwardingMessageIds && activeConversation && (
        <ForwardMessageModal
          conversations={conversations}
          currentUserId={user.id}
          sourceConversationId={activeConversation.id}
          messageCount={forwardingMessageIds.length}
          contactNicknames={contactNicknames}
          onForward={async (targetConversationId) => {
            await tauriClient.messageForward(
              activeConversation.id,
              forwardingMessageIds,
              targetConversationId
            );
            await refreshContactsAndConversations();
          }}
          onClose={() => setForwardingMessageIds(null)}
        />
      )}

      {activeModal === "quick_switcher" && (
        <QuickSwitcherModal
          conversations={conversations}
          currentUserId={user.id}
          pinnedConversationIds={pinnedConversationIds}
          contactNicknames={contactNicknames}
          onSelectConversation={handleSelectConversation}
          onOpenNoteToSelf={handleOpenNoteToSelf}
          onJumpToGlobalSearchHit={(cid, mid) => {
            if (cid === selectedConversationIdRef.current) {
              void scrollToMessage(mid);
            } else {
              scheduleJumpToMessage(cid, mid);
              handleSelectConversation(cid);
            }
          }}
          onClose={() => setActiveModal(null)}
        />
      )}

      {nicknameTarget && (
        <ContactNicknameModal
          targetUserId={nicknameTarget.userId}
          originalDisplayName={nicknameTarget.originalDisplayName}
          username={nicknameTarget.username}
          currentNickname={contactNicknames[nicknameTarget.userId] ?? ""}
          onSave={async (targetUserId, nickname) => {
            const updated = await tauriClient.contactNicknameSet(targetUserId, nickname);
            setContactNicknames(updated);
          }}
          onClose={() => setNicknameTarget(null)}
        />
      )}

      {activeModal === "poll_create" && activeConversation?.is_group && (
        <PollCreatorModal
          onCreate={async (question, options, allowMultiple) => {
            const created = await tauriClient.pollCreate(
              activeConversation.id,
              question,
              options,
              allowMultiple
            );
            if (selectedConversationIdRef.current === created.conversation_id) {
              setMessages((prev) => upsertMessageWithReplySync(prev, created));
            }
            handleMessageCommitted(created);
            await refreshContactsAndConversations();
          }}
          onClose={() => setActiveModal(null)}
        />
      )}

      {activeConversation && (
        <MediaLightbox
          items={galleryItems}
          activeMessageId={lightboxMessageId}
          spoilerResetVersion={spoilerResetVersion}
          onSelectMessageId={setLightboxMessageId}
        />
      )}

      <MessageToastStack
        toasts={messageToasts}
        onOpenConversation={handleSelectConversation}
        onDismiss={(toastId) =>
          setMessageToasts((prev) => dismissMessageToast(prev, toastId))
        }
      />
        </div>
        {privacyShieldOverlay}
      </div>
    </div>
  );
}

export default App;
