import { useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Film,
  Image as ImageIcon,
  Pin,
  Settings2,
  ShieldCheck,
  Users,
  X,
} from "lucide-react";
import type {
  ConversationAlertMode,
  ConversationDto,
  MessageDto,
  PinnedMessageDto,
} from "../../lib/types";
import { MediaViewer } from "./MediaViewer";
import { PinnedMessagesView } from "./PinnedMessagesView";

interface VaultInspectorProps {
  open: boolean;
  conversation: ConversationDto;
  currentUserId: string;
  onlineUserIds: Set<string>;
  messages: MessageDto[];
  pinnedMessages: PinnedMessageDto[];
  use24Hour?: boolean;
  onClose: () => void;
  onJumpToMessage: (messageId: string) => void;
  onUnpinMessage: (messageId: string) => Promise<void>;
  onOpenGroupDrawer: () => void;
  alertMode?: ConversationAlertMode;
  onChangeAlertMode?: (mode: ConversationAlertMode) => void;
}

export function VaultInspector({
  open,
  conversation,
  currentUserId,
  onlineUserIds,
  messages,
  pinnedMessages,
  use24Hour = false,
  onClose,
  onJumpToMessage,
  onUnpinMessage,
  onOpenGroupDrawer,
  alertMode = "all",
  onChangeAlertMode,
}: VaultInspectorProps) {
  const [safetyExpanded, setSafetyExpanded] = useState(
    () => conversation.is_group && conversation.needs_rekey
  );
  const [showAllMedia, setShowAllMedia] = useState(false);
  const [selectedMediaMessage, setSelectedMediaMessage] =
    useState<MessageDto | null>(null);

  useEffect(() => {
    setSafetyExpanded(conversation.is_group && conversation.needs_rekey);
    setShowAllMedia(false);
    setSelectedMediaMessage(null);
  }, [conversation.id, conversation.is_group, conversation.needs_rekey]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (selectedMediaMessage) {
          setSelectedMediaMessage(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose, selectedMediaMessage]);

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

  if (!open) return null;

  const displayedMedia = showAllMedia
    ? [...mediaMessages].reverse()
    : mediaMessages.slice(-12).reverse();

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
        {onChangeAlertMode && (
          <section className="p-4 flex items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Alerts
              </h4>
              <p className="text-[11px] text-[var(--text-muted)]">
                Per-chat notification policy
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
          </section>
        )}
        {/* Shared Media */}
        <section className="p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-1.5">
              <ImageIcon className="w-3.5 h-3.5" />
              Shared Media ({mediaMessages.length})
            </h4>
            {mediaMessages.length > 12 && (
              <button
                type="button"
                onClick={() => setShowAllMedia((v) => !v)}
                className="text-xs font-medium text-[var(--accent-text)] hover:underline"
              >
                {showAllMedia ? "Show less" : `Show all (${mediaMessages.length})`}
              </button>
            )}
          </div>
          {mediaMessages.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)]">
              No verified media attachments yet.
            </p>
          ) : (
            <div className="grid grid-cols-3 gap-1.5">
              {displayedMedia.map((msg) => {
                const att = msg.attachment!;
                const isVideo = att.mime_type.startsWith("video/");
                return (
                  <button
                    key={msg.id}
                    type="button"
                    onClick={() => setSelectedMediaMessage(msg)}
                    title={att.file_name}
                    className="relative aspect-square rounded-lg overflow-hidden border border-[var(--border-hairline)] bg-[var(--bg-surface-elevated)] hover:border-[var(--accent-primary)] transition-colors group"
                  >
                    {isVideo ? (
                      <div className="w-full h-full flex flex-col items-center justify-center gap-1 text-[var(--text-muted)]">
                        <Film className="w-5 h-5 text-[var(--accent-text)]" />
                        <span className="text-[10px] px-1 truncate max-w-full">
                          {att.file_name}
                        </span>
                      </div>
                    ) : (
                      <img
                        src={att.media_url ?? undefined}
                        alt={att.file_name}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          )}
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
            />
          </div>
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
              const isOnline =
                member.is_online || onlineUserIds.has(member.user_id);
              return (
                <li
                  key={member.user_id}
                  className="flex items-center justify-between gap-2 text-xs py-1"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      aria-hidden="true"
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        isOnline ? "bg-[var(--status-online)]" : "bg-slate-500"
                      }`}
                    />
                    <span className="truncate font-medium text-[var(--text-primary)]">
                      {member.display_name}
                      {member.user_id === currentUserId ? " (You)" : ""}
                    </span>
                  </div>
                  {member.is_host && (
                    <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-medium bg-[var(--accent-primary)]/15 text-[var(--accent-text)]">
                      Host
                    </span>
                  )}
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

      {selectedMediaMessage && selectedMediaMessage.attachment && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-6"
          onClick={() => setSelectedMediaMessage(null)}
        >
          <div
            className="relative max-w-2xl w-full rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-medium truncate text-[var(--text-primary)]">
                {selectedMediaMessage.attachment.file_name}
              </span>
              <button
                type="button"
                onClick={() => setSelectedMediaMessage(null)}
                aria-label="Close media preview"
                className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <MediaViewer
              conversationId={selectedMediaMessage.conversation_id}
              messageId={selectedMediaMessage.id}
              attachment={selectedMediaMessage.attachment}
              isOwn={selectedMediaMessage.sender_id === currentUserId}
            />
          </div>
        </div>
      )}
    </aside>
  );

  return (
    <>
      <div className="hidden min-[1120px]:flex h-full">{content}</div>
      <div
        className="min-[1120px]:hidden fixed inset-0 z-40 flex justify-end bg-black/45 backdrop-blur-[1px]"
        onClick={onClose}
      >
        <div className="h-full" onClick={(e) => e.stopPropagation()}>
          {content}
        </div>
      </div>
    </>
  );
}
