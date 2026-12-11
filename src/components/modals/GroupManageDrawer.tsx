import { useEffect, useId, useState } from "react";
import { Camera, Crown, LogOut, Search, Trash2, UserMinus, UserPlus, Users, X } from "lucide-react";
import { extractErrorMessage, tauriClient } from "../../lib/tauri-client";
import { formatLastActiveLabel } from "../../lib/formatting";
import type { ContactDto, ConversationDto } from "../../lib/types";
import {
  areAllVisibleContactsSelected,
  filterContacts,
  resolveUserDisplayName,
  toggleVisibleContacts,
} from "../../lib/conversations";

interface GroupManageDrawerProps {
  mode: "create" | "manage";
  currentUserId: string;
  contacts: ContactDto[];
  conversation: ConversationDto | null;
  onClose: () => void;
  onCreateGroup: (
    name: string,
    memberUserIds: string[],
    avatarFilePath?: string | null,
    topic?: string | null
  ) => Promise<void>;
  onRenameGroup: (conversationId: string, name: string) => Promise<void>;
  onUpdateGroupAvatar?: (conversationId: string, avatarFilePath: string | null) => Promise<void>;
  onUpdateGroupTopic?: (conversationId: string, topic: string | null) => Promise<void>;
  onAddMember: (conversationId: string, contactUserId: string) => Promise<void>;
  onRemoveMember: (conversationId: string, targetUserId: string) => Promise<void>;
  onLeaveGroup: (conversationId: string) => Promise<void>;
  contactNicknames?: Record<string, string>;
  onEditNickname?: (target: {
    userId: string;
    originalDisplayName: string;
    username: string;
  }) => void;
}

const MAX_GROUP_TOPIC_CHARS = 100;

export function GroupManageDrawer({
  mode,
  currentUserId,
  contacts,
  conversation,
  onClose,
  onCreateGroup,
  onRenameGroup,
  onUpdateGroupAvatar,
  onUpdateGroupTopic,
  onAddMember,
  onRemoveMember,
  onLeaveGroup,
  contactNicknames,
  onEditNickname,
}: GroupManageDrawerProps) {
  const [groupName, setGroupName] = useState(
    mode === "manage" && conversation?.name ? conversation.name : ""
  );
  const [groupTopic, setGroupTopic] = useState(
    mode === "manage" && conversation?.topic ? conversation.topic : ""
  );
  const [stagedAvatarPath, setStagedAvatarPath] = useState<string | null>(null);
  const [stagedAvatarPreview, setStagedAvatarPreview] = useState<string | null>(null);
  const [selectedContactIds, setSelectedContactIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmingRemoveUserId, setConfirmingRemoveUserId] = useState<string | null>(null);
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const [contactQuery, setContactQuery] = useState("");
  const titleId = useId();

  useEffect(() => {
    setGroupName(mode === "manage" && conversation?.name ? conversation.name : "");
    setGroupTopic(mode === "manage" && conversation?.topic ? conversation.topic : "");
    setStagedAvatarPath(null);
    setStagedAvatarPreview(null);
    setSelectedContactIds([]);
    setError(null);
    setBusy(false);
    setConfirmingRemoveUserId(null);
    setConfirmingLeave(false);
    setContactQuery("");
  }, [conversation?.id, conversation?.name, conversation?.topic, mode]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const isHost = conversation?.host_id === currentUserId;
  const existingMemberIds = new Set(
    conversation?.members.map((m) => m.user_id) || []
  );
  const addableContacts = contacts.filter((c) => !existingMemberIds.has(c.id));
  const filteredContacts = filterContacts(contacts, contactQuery, contactNicknames);
  const visibleContactIds = filteredContacts.map((contact) => contact.id);
  const allVisibleSelected = areAllVisibleContactsSelected(selectedContactIds, visibleContactIds);
  const filteredAddableContacts = filterContacts(addableContacts, contactQuery, contactNicknames);
  const trimmedTopic = groupTopic.trim();
  const topicCharCount = Array.from(trimmedTopic).length;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    const trimmed = groupName.trim();
    if (trimmed.length < 1 || trimmed.length > 80) {
      setError("Group name must be 1–80 characters.");
      return;
    }
    if (topicCharCount > MAX_GROUP_TOPIC_CHARS) {
      setError("Group topic must be 100 characters or fewer.");
      return;
    }
    setBusy(true);
    try {
      await onCreateGroup(
        trimmed,
        selectedContactIds,
        stagedAvatarPath,
        trimmedTopic || null
      );
      onClose();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!conversation || busy) return;
    setError(null);
    const trimmed = groupName.trim();
    if (trimmed.length < 1 || trimmed.length > 80) {
      setError("Group name must be 1–80 characters.");
      return;
    }
    setBusy(true);
    try {
      await onRenameGroup(conversation.id, trimmed);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePickGroupAvatar = async () => {
    if (busy) return;
    setError(null);
    try {
      const path = await tauriClient.pickAvatarFile();
      if (!path) return;
      if (mode === "create") {
        const preview = await tauriClient.avatarPreviewFile(path);
        setStagedAvatarPath(path);
        setStagedAvatarPreview(preview);
      } else if (conversation && onUpdateGroupAvatar) {
        setBusy(true);
        try {
          await onUpdateGroupAvatar(conversation.id, path);
        } finally {
          setBusy(false);
        }
      }
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const handleRemoveGroupAvatar = async () => {
    if (busy) return;
    setError(null);
    if (mode === "create") {
      setStagedAvatarPath(null);
      setStagedAvatarPreview(null);
      return;
    }
    if (conversation && onUpdateGroupAvatar) {
      setBusy(true);
      try {
        await onUpdateGroupAvatar(conversation.id, null);
      } catch (err) {
        setError(extractErrorMessage(err));
      } finally {
        setBusy(false);
      }
    }
  };

  const handleSaveTopic = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!conversation || !onUpdateGroupTopic || busy) return;
    setError(null);
    if (topicCharCount > MAX_GROUP_TOPIC_CHARS) {
      setError("Group topic must be 100 characters or fewer.");
      return;
    }
    setBusy(true);
    try {
      await onUpdateGroupTopic(conversation.id, trimmedTopic || null);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="animate-fade-in fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex justify-end"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
        className="animate-slide-in-right w-full max-w-sm h-full bg-[var(--bg-surface)] border-l border-[var(--border-hairline)] p-5 flex flex-col"
      >
        <div className="flex items-center justify-between mb-5">
          <h2 id={titleId} className="text-base font-semibold">
            {mode === "create" ? "New Group Chat" : "Group Settings"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close group dialog"
            className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && (
          <div className="mb-3 p-2.5 rounded-xl bg-[#EF4444]/10 border border-[#EF4444]/30 text-xs text-[#EF4444]">
            {error}
          </div>
        )}

        {mode === "create" ? (
          <form onSubmit={handleCreate} className="flex-1 flex flex-col gap-4">
            <div className="flex items-center gap-3">
              {stagedAvatarPreview ? (
                <img
                  src={stagedAvatarPreview}
                  alt="Group avatar preview"
                  className="w-12 h-12 rounded-full object-cover border border-[var(--border-hairline)] shrink-0"
                />
              ) : (
                <div className="w-12 h-12 rounded-full bg-[var(--accent-primary)]/15 text-[var(--accent-text)] flex items-center justify-center shrink-0">
                  <Users className="w-5 h-5" />
                </div>
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handlePickGroupAvatar()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] hover:bg-[var(--bg-hover)] text-xs font-medium"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>{stagedAvatarPreview ? "Change Avatar" : "Set Avatar"}</span>
                </button>
                {stagedAvatarPreview && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRemoveGroupAvatar()}
                    aria-label="Remove group avatar"
                    className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[#EF4444] hover:bg-[#EF4444]/10"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-muted)] mb-1">
                Group Name (1–80 chars)
              </label>
              <input
                type="text"
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder="Project Vault"
                className="w-full px-3 py-2 text-sm rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] focus:outline-none focus:border-[var(--accent-primary)]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-muted)] mb-1">
                Encrypted Topic (optional,{" "}
                <span
                  className={
                    topicCharCount > MAX_GROUP_TOPIC_CHARS
                      ? "text-[#EF4444] font-semibold"
                      : undefined
                  }
                >
                  {topicCharCount}/{MAX_GROUP_TOPIC_CHARS}
                </span>
                )
              </label>
              <input
                type="text"
                value={groupTopic}
                onChange={(e) => setGroupTopic(e.target.value)}
                placeholder="Weekly sync & release notes"
                className="w-full px-3 py-2 text-xs rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] focus:outline-none focus:border-[var(--accent-primary)]"
              />
            </div>

            <div className="flex-1 overflow-y-auto">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2 text-xs font-medium">
                <div className="text-[var(--text-muted)]">
                  Select Contacts{" "}
                  <span role="status">({selectedContactIds.length} selected)</span>
                </div>
                {visibleContactIds.length > 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      setSelectedContactIds((previous) => toggleVisibleContacts(previous, visibleContactIds))
                    }
                    className="rounded px-1.5 py-1 hover:bg-[var(--bg-hover)] disabled:opacity-50"
                  >
                    {allVisibleSelected ? "Clear all" : "Select all"}
                    {contactQuery.trim() ? " matches" : ""}
                  </button>
                )}
              </div>
              {contacts.length > 5 && (
                <div className="relative mb-2">
                  <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-muted)]" />
                  <input
                    type="text"
                    value={contactQuery}
                    onChange={(e) => setContactQuery(e.target.value)}
                    placeholder="Filter contacts..."
                    className="w-full pl-8 pr-3 py-2 text-xs rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] focus:outline-none focus:border-[var(--accent-primary)]"
                  />
                </div>
              )}
              <div className="space-y-1.5">
                {filteredContacts.map((c) => {
                  const checked = selectedContactIds.includes(c.id);
                  return (
                    <label
                      key={c.id}
                      className="flex items-center gap-2.5 p-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] cursor-pointer text-xs"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setSelectedContactIds((prev) =>
                            checked
                              ? prev.filter((id) => id !== c.id)
                              : [...prev, c.id]
                          )
                        }
                      />
                      <span className="flex-1 truncate font-medium">
                        {resolveUserDisplayName(c.id, c.display_name, contactNicknames)} (@{c.username})
                      </span>
                    </label>
                  );
                })}
                {contactQuery.trim() && filteredContacts.length === 0 && (
                  <div className="text-xs text-[var(--text-muted)] text-center py-3">
                    No contacts match "{contactQuery.trim()}".
                  </div>
                )}
              </div>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 rounded-xl bg-[var(--accent-primary)] text-white text-xs font-medium hover:bg-[var(--accent-primary)]/90 disabled:opacity-50"
            >
              {busy ? "Creating Group..." : "Create Encrypted Group"}
            </button>
          </form>
        ) : (
          conversation && (
            <div className="flex-1 flex flex-col gap-5 overflow-y-auto">
              <div className="flex items-center gap-3">
                {conversation.avatar_url ? (
                  <img
                    src={conversation.avatar_url}
                    alt={conversation.name ?? "Group avatar"}
                    className="w-12 h-12 rounded-full object-cover border border-[var(--border-hairline)] shrink-0"
                  />
                ) : (
                  <div className="w-12 h-12 rounded-full bg-[var(--accent-primary)]/15 text-[var(--accent-text)] flex items-center justify-center shrink-0">
                    <Users className="w-5 h-5" />
                  </div>
                )}
                {onUpdateGroupAvatar && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handlePickGroupAvatar()}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] hover:bg-[var(--bg-hover)] text-xs font-medium"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      <span>{conversation.avatar_url ? "Change Avatar" : "Set Avatar"}</span>
                    </button>
                    {conversation.avatar_url && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRemoveGroupAvatar()}
                        aria-label="Remove group avatar"
                        className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[#EF4444] hover:bg-[#EF4444]/10"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                )}
              </div>

              <form onSubmit={handleRename} className="flex gap-2">
                <input
                  type="text"
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  className="flex-1 px-3 py-2 text-xs rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] focus:outline-none focus:border-[var(--accent-primary)]"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="px-3 py-2 rounded-xl bg-[var(--accent-primary)] text-white text-xs font-medium"
                >
                  Rename
                </button>
              </form>

              {onUpdateGroupTopic && (
                <form onSubmit={handleSaveTopic} className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--text-muted)]">
                    Encrypted Group Topic (
                    <span
                      className={
                        topicCharCount > MAX_GROUP_TOPIC_CHARS
                          ? "text-[#EF4444] font-semibold"
                          : undefined
                      }
                    >
                      {topicCharCount}/{MAX_GROUP_TOPIC_CHARS}
                    </span>
                    )
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={groupTopic}
                      onChange={(e) => setGroupTopic(e.target.value)}
                      placeholder="Add an encrypted topic..."
                      className="flex-1 px-3 py-2 text-xs rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] focus:outline-none focus:border-[var(--accent-primary)]"
                    />
                    <button
                      type="submit"
                      disabled={busy}
                      className="px-3 py-2 rounded-xl bg-[var(--accent-primary)] text-white text-xs font-medium"
                    >
                      Save
                    </button>
                    {conversation.topic && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          if (!onUpdateGroupTopic || busy) return;
                          setBusy(true);
                          try {
                            await onUpdateGroupTopic(conversation.id, null);
                            setGroupTopic("");
                          } catch (err) {
                            setError(extractErrorMessage(err));
                          } finally {
                            setBusy(false);
                          }
                        }}
                        className="px-2.5 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] hover:bg-[var(--bg-hover)] text-xs text-[var(--text-muted)]"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </form>
              )}

              <div>
                <div className="text-xs font-medium text-[var(--text-muted)] mb-2">
                  Members ({conversation.members.length}) • Epoch{" "}
                  {conversation.current_epoch}
                </div>
                <div className="space-y-1.5">
                  {conversation.members.map((m) => (
                    <div
                      key={m.user_id}
                      className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`w-2 h-2 rounded-full ${
                            m.is_online ? "bg-[#10B981]" : "bg-slate-500"
                          }`}
                        />
                        <span
                          className="text-xs font-medium truncate"
                          title={
                            contactNicknames?.[m.user_id]
                              ? `${m.display_name} (@${m.username})`
                              : `@${m.username}`
                          }
                        >
                          {resolveUserDisplayName(m.user_id, m.display_name, contactNicknames)}
                        </span>
                        {m.user_id !== currentUserId && onEditNickname && (
                          <button
                            type="button"
                            onClick={() =>
                              onEditNickname({
                                userId: m.user_id,
                                originalDisplayName: m.display_name,
                                username: m.username,
                              })
                            }
                            aria-label={`Set local nickname for ${m.username}`}
                            className="text-[10px] text-[var(--accent-text)] hover:underline shrink-0"
                          >
                            {contactNicknames?.[m.user_id] ? "Edit" : "Nickname"}
                          </button>
                        )}
                        {!m.is_online &&
                          (() => {
                            const lastActive = formatLastActiveLabel(m.last_active_at);
                            return lastActive ? (
                              <span className="text-[10px] text-[var(--text-muted)] shrink-0">
                                · {lastActive}
                              </span>
                            ) : null;
                          })()}
                        {m.is_host && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[var(--accent-primary)]/15 text-[var(--accent-text)] text-xs">
                            <Crown className="w-3 h-3" />
                            Host
                          </span>
                        )}
                      </div>
                      {isHost && m.user_id !== currentUserId && (
                        confirmingRemoveUserId === m.user_id ? (
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={async () => {
                                if (busy) return;
                                setError(null);
                                setBusy(true);
                                try {
                                  await onRemoveMember(conversation.id, m.user_id);
                                  setConfirmingRemoveUserId(null);
                                } catch (err) {
                                  setError(extractErrorMessage(err));
                                } finally {
                                  setBusy(false);
                                }
                              }}
                              disabled={busy}
                              className="px-2 py-0.5 rounded-md bg-[#EF4444] text-white text-xs font-medium hover:bg-[#EF4444]/90 disabled:opacity-50"
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmingRemoveUserId(null)}
                              disabled={busy}
                              className="px-2 py-0.5 rounded-md hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmingRemoveUserId(m.user_id)}
                            disabled={busy}
                            className="p-1 rounded-lg hover:bg-[#EF4444]/15 text-[#EF4444]"
                            title="Remove member & rotate group key"
                          >
                            <UserMinus className="w-3.5 h-3.5" />
                          </button>
                        )
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {addableContacts.length > 0 && (
                <div>
                  <div className="text-xs font-medium text-[var(--text-muted)] mb-2">
                    Add Contacts (shares full history)
                  </div>
                  {addableContacts.length > 5 && (
                    <div className="relative mb-2">
                      <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-muted)]" />
                      <input
                        type="text"
                        value={contactQuery}
                        onChange={(e) => setContactQuery(e.target.value)}
                        placeholder="Filter contacts..."
                        className="w-full pl-8 pr-3 py-2 text-xs rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] focus:outline-none focus:border-[var(--accent-primary)]"
                      />
                    </div>
                  )}
                  <div className="space-y-1.5">
                    {filteredAddableContacts.map((c) => (
                      <div
                        key={c.id}
                        className="flex items-center justify-between gap-2 p-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                      >
                        <span className="text-xs truncate">
                          {resolveUserDisplayName(c.id, c.display_name, contactNicknames)} (@{c.username})
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            if (busy) return;
                            setError(null);
                            setBusy(true);
                            try {
                              await onAddMember(conversation.id, c.id);
                            } catch (err) {
                              setError(extractErrorMessage(err));
                            } finally {
                              setBusy(false);
                            }
                          }}
                          disabled={busy}
                          className="px-2 py-1 rounded-lg bg-[var(--accent-primary)]/15 hover:bg-[var(--bg-hover)] text-[var(--accent-text)] text-xs font-medium flex items-center gap-1"
                        >
                          <UserPlus className="w-3 h-3" />
                          Add
                        </button>
                      </div>
                    ))}
                    {contactQuery.trim() && filteredAddableContacts.length === 0 && (
                      <div className="text-xs text-[var(--text-muted)] text-center py-3">
                        No contacts match "{contactQuery.trim()}".
                      </div>
                    )}
                  </div>
                </div>
              )}

              {confirmingLeave ? (
                <div className="mt-auto flex items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      if (busy) return;
                      setError(null);
                      setBusy(true);
                      try {
                        await onLeaveGroup(conversation.id);
                        setConfirmingLeave(false);
                        onClose();
                      } catch (err) {
                        setError(extractErrorMessage(err));
                      } finally {
                        setBusy(false);
                      }
                    }}
                    disabled={busy}
                    className="flex-1 py-2.5 rounded-xl bg-[#EF4444] hover:bg-[#EF4444]/90 text-white text-xs font-medium disabled:opacity-50"
                  >
                    Confirm Leave
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingLeave(false)}
                    disabled={busy}
                    className="px-4 py-2.5 rounded-xl border border-[var(--border-hairline)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmingLeave(true)}
                  disabled={busy}
                  className="mt-auto w-full py-2.5 rounded-xl bg-[#EF4444]/15 hover:bg-[#EF4444]/25 text-[#EF4444] text-xs font-medium flex items-center justify-center gap-1.5"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Leave Group
                </button>
              )}
            </div>
          )
        )}
      </div>
    </div>
  );
}
