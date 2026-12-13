import { Archive, ArchiveRestore, Bell, BellOff, Circle, Clock, Pin, Users } from "lucide-react";
import type { ConversationAlertMode, ConversationDto, TimedMuteDto } from "../../lib/types";
import type { ContextMenuItem } from "../common/ContextMenu";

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
