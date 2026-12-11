import { lazy, Suspense, useEffect, useId, useState } from "react";
import {
  AlertTriangle,
  Clock,
  Download,
  LogOut,
  Minus,
  Plus,
  RefreshCw,
  ShieldCheck,
  Type,
  Upload,
  X,
} from "lucide-react";
import { extractErrorMessage, tauriClient } from "../../lib/tauri-client";
import { resolveUserDisplayName } from "../../lib/conversations";
import { resolveQuickReactionEmojis, updateQuickReactionSlot } from "../../lib/reactions";
const EmojiPickerPopover = lazy(() =>
  import("../common/EmojiPickerPopover").then((m) => ({ default: m.EmojiPickerPopover }))
);
import type {
  BlockedUserDto,
  DesktopPreferencesDto,
  IdleLockMinutes,
  NotificationPrivacyMode,
  TaskbarBadgeStyle,
  UpdateStatusDto,
  UserProfileDto,
} from "../../lib/types";
import {
  extractFileName,
  MAX_APP_ZOOM,
  MIN_APP_ZOOM,
  validateAvatarPath,
} from "../../lib/ui-polish";

interface ProfileModalProps {
  user: UserProfileDto;
  updateStatus: UpdateStatusDto;
  contactNicknames?: Record<string, string>;
  /** Whether message timestamps render in 24-hour time (issue #108). */
  use24Hour: boolean;
  onToggleClockFormat: () => void;
  /** App-wide text size, as a percentage (80-150, default 100). */
  appZoom: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  desktopPreferences?: DesktopPreferencesDto;
  onUpdateDesktopPreferences?: (patch: {
    notificationPrivacy?: NotificationPrivacyMode;
    closeToTray?: boolean;
    lockOnWindowsLock?: boolean;
    idleLockMinutes?: IdleLockMinutes;
    notificationSoundEnabled?: boolean;
    launchAtStartup?: boolean;
    sendReadReceipts?: boolean;
    showTypingIndicators?: boolean;
    generateLinkPreviews?: boolean;
    shareLastActive?: boolean;
    taskbarBadgeStyle?: TaskbarBadgeStyle;
  }) => Promise<void>;
  blockedUsers?: BlockedUserDto[];
  onUnblockUser?: (targetUserId: string) => Promise<void>;
  onCheckUpdate: () => void;
  onInstallUpdate: () => void;
  onLogout?: () => void;
  quickReactionEmojis?: string[];
  onSetQuickReactions?: (emojis: string[] | null) => Promise<void>;
  onClose: () => void;
  onSave: (displayName?: string, avatarFilePath?: string) => Promise<void>;
}

export function ProfileModal({
  user,
  updateStatus,
  contactNicknames,
  use24Hour,
  onToggleClockFormat,
  appZoom,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  desktopPreferences,
  onUpdateDesktopPreferences,
  blockedUsers = [],
  onUnblockUser,
  onCheckUpdate,
  onInstallUpdate,
  onLogout,
  quickReactionEmojis,
  onSetQuickReactions,
  onClose,
  onSave,
}: ProfileModalProps) {
  const titleId = useId();
  const [displayName, setDisplayName] = useState(user.display_name);
  const [avatarFilePath, setAvatarFilePath] = useState<string>("");
  const [avatarPreviewUrl, setAvatarPreviewUrl] = useState<string | null>(null);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [curPw, setCurPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [pwMsg, setPwMsg] = useState<string | null>(null);
  const [pwBusy, setPwBusy] = useState(false);
  const [recStatus, setRecStatus] = useState<{ has_recovery_key: boolean; updated_at: string | null } | null>(null);
  const [recPw, setRecPw] = useState("");
  const [generatedRecKey, setGeneratedRecKey] = useState<string | null>(null);
  const [recSavedChecked, setRecSavedChecked] = useState(false);
  const [recBusy, setRecBusy] = useState(false);
  const [recMsg, setRecMsg] = useState<string | null>(null);
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);
  const [editingReactionSlot, setEditingReactionSlot] = useState<number | null>(null);
  const [reactionPrefsBusy, setReactionPrefsBusy] = useState(false);
  const [reactionPrefsError, setReactionPrefsError] = useState<string | null>(null);

  useEffect(() => {
    tauriClient
      .authRecoveryKeyStatus()
      .then(setRecStatus)
      .catch(() => {});
  }, []);

  useEffect(() => {
    setAvatarFailed(false);
  }, [user.avatar_url]);

  const recoverySavePending = Boolean(generatedRecKey && !recSavedChecked);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !recoverySavePending) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, recoverySavePending]);

  const handlePickAvatar = async () => {
    setError(null);
    try {
      const selectedPath = await tauriClient.pickAvatarFile();
      if (!selectedPath) return;
      const validation = validateAvatarPath(selectedPath);
      if (!validation.ok) {
        setError(validation.error);
        return;
      }
      const preview = await tauriClient.avatarPreviewFile(selectedPath);
      setAvatarFilePath(selectedPath);
      setAvatarPreviewUrl(preview);
      setAvatarFailed(false);
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const handleDiscardProfile = () => {
    setDisplayName(user.display_name);
    setAvatarFilePath("");
    setAvatarPreviewUrl(null);
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const dn = displayName.trim();
    if (dn.length < 1 || dn.length > 64) {
      setError("Display name must be between 1 and 64 characters.");
      return;
    }

    setSaving(true);
    try {
      await onSave(
        dn !== user.display_name ? dn : undefined,
        avatarFilePath.trim() || undefined
      );
      onClose();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const effectiveAvatarUrl = avatarPreviewUrl || (!avatarFailed ? user.avatar_url : null);
  const isProfileDirty = displayName.trim() !== user.display_name || Boolean(avatarFilePath);

  return (
    <div
      className="animate-fade-in fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={() => {
        if (!recoverySavePending) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
        className="animate-scale-in w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 shadow-2xl"
      >
        <div className="flex items-center justify-between mb-5">
          <h2 id={titleId} className="text-base font-semibold">Profile &amp; Settings</h2>
          <button
            type="button"
            disabled={recoverySavePending}
            onClick={() => {
              if (!recoverySavePending) onClose();
            }}
            aria-label="Close settings"
            className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)] disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="flex items-center gap-4">
            {effectiveAvatarUrl ? (
              <img
                src={effectiveAvatarUrl}
                alt={displayName}
                onError={() => setAvatarFailed(true)}
                className="w-16 h-16 rounded-full object-cover ring-2 ring-[var(--accent-primary)]/50"
              />
            ) : (
              <div className="w-16 h-16 rounded-full bg-[var(--accent-primary)] text-white font-semibold flex items-center justify-center">
                {displayName.slice(0, 2).toUpperCase()}
              </div>
            )}
            <div className="flex-1 space-y-1.5">
              <button
                type="button"
                onClick={() => void handlePickAvatar()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs font-medium hover:border-[var(--accent-primary)] hover:bg-[var(--bg-hover)] transition-colors"
              >
                <Upload className="w-3.5 h-3.5" />
                {avatarFilePath
                  ? `Selected: ${extractFileName(avatarFilePath)}`
                  : "Choose Avatar (≤ 5 MB)"}
              </button>
              <p className="text-xs text-[var(--text-muted)]">
                @{user.username} • PNG, JPEG, or WEBP
              </p>
              <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs text-[var(--text-muted)]">
                <ShieldCheck className="w-3.5 h-3.5 text-[#10B981]" />
                <span>Identity</span>
                <span className="font-mono font-medium text-[var(--text-primary)]">
                  {user.identity_fingerprint}
                </span>
              </div>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-muted)] mb-1">
              Display Name (1–64 chars)
            </label>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] focus:outline-none focus:border-[var(--accent-primary)]"
            />
          </div>

          {error && (
            <div className="p-2.5 rounded-xl bg-[#EF4444]/10 border border-[#EF4444]/30 text-xs text-[#EF4444]">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            {isProfileDirty && (
              <button
                type="button"
                onClick={handleDiscardProfile}
                className="px-4 py-2 rounded-xl text-xs font-medium text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
              >
                Discard
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs font-medium text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={saving || !isProfileDirty}
              className="px-4 py-2 rounded-xl bg-[var(--accent-primary)] text-white text-xs font-medium hover:opacity-90 disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save Profile"}
            </button>
          </div>
        </form>

        <div className="mt-5 pt-4 border-t border-[var(--border-hairline)] space-y-2.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Instant Preferences
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock className="w-3.5 h-3.5 text-[var(--text-muted)]" />
              <div>
                <h3 className="text-xs font-semibold">24-Hour Clock</h3>
                <p className="text-xs text-[var(--text-muted)]">
                  Show message timestamps in 24-hour time instead of AM/PM
                </p>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={use24Hour}
              onClick={onToggleClockFormat}
              title={use24Hour ? "Switch to 12-hour clock" : "Switch to 24-hour clock"}
              className={`relative w-9 h-5 rounded-full transition-colors shrink-0 ${
                use24Hour ? "bg-[var(--accent-primary)]" : "bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${
                  use24Hour ? "translate-x-4" : "translate-x-0"
                }`}
              />
            </button>
          </div>
        </div>

        <div className="mt-4 pt-4 border-t border-[var(--border-hairline)] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Type className="w-3.5 h-3.5 text-[var(--text-muted)]" />
              <div>
                <h3 className="text-xs font-semibold">Text Size</h3>
                <p className="text-xs text-[var(--text-muted)]">
                  Scale text and spacing across the app ({MIN_APP_ZOOM}%–{MAX_APP_ZOOM}%)
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={onZoomOut}
                disabled={appZoom <= MIN_APP_ZOOM}
                title="Decrease text size (Ctrl/Cmd + -)"
                className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-40 disabled:hover:bg-transparent transition-colors"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onResetZoom}
                title="Reset text size to 100% (Ctrl/Cmd + 0)"
                className="px-2 py-1 rounded-lg text-xs font-mono font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors tabular-nums"
              >
                {appZoom}%
              </button>
              <button
                type="button"
                onClick={onZoomIn}
                disabled={appZoom >= MAX_APP_ZOOM}
                title="Increase text size (Ctrl/Cmd + =)"
                className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-40 disabled:hover:bg-transparent transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {onSetQuickReactions && (
            <div className="pt-3 border-t border-[var(--border-hairline)] space-y-2 relative">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-semibold">Quick Reactions</h3>
                  <p className="text-xs text-[var(--text-muted)]">
                    Customize the 6 hover reaction shortcuts (stored locally in DPAPI)
                  </p>
                </div>
                <button
                  type="button"
                  disabled={reactionPrefsBusy}
                  onClick={async () => {
                    setEditingReactionSlot(null);
                    setReactionPrefsError(null);
                    setReactionPrefsBusy(true);
                    try {
                      await onSetQuickReactions(null);
                    } catch (err) {
                      setReactionPrefsError(extractErrorMessage(err));
                    } finally {
                      setReactionPrefsBusy(false);
                    }
                  }}
                  className="px-2 py-1 rounded-lg text-[11px] font-medium border border-[var(--border-hairline)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                >
                  Reset to defaults
                </button>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {resolveQuickReactionEmojis(quickReactionEmojis).map((emoji, slotIdx) => (
                  <button
                    key={slotIdx}
                    type="button"
                    disabled={reactionPrefsBusy}
                    onClick={() =>
                      setEditingReactionSlot((cur) => (cur === slotIdx ? null : slotIdx))
                    }
                    aria-label={`Quick reaction slot ${slotIdx + 1}: ${emoji}`}
                    aria-pressed={editingReactionSlot === slotIdx}
                    className={`w-9 h-9 rounded-xl border text-base flex items-center justify-center transition-colors ${
                      editingReactionSlot === slotIdx
                        ? "border-[var(--accent-primary)] bg-[var(--accent-primary)]/15"
                        : "border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
              {editingReactionSlot !== null && (
                <div className="relative z-20 pt-1">
                  <Suspense fallback={null}>
                    <EmojiPickerPopover
                      onSelect={async (emoji) => {
                        const next = updateQuickReactionSlot(
                          resolveQuickReactionEmojis(quickReactionEmojis),
                          editingReactionSlot,
                          emoji
                        );
                        setEditingReactionSlot(null);
                        setReactionPrefsError(null);
                        setReactionPrefsBusy(true);
                        try {
                          await onSetQuickReactions(next);
                        } catch (err) {
                          setReactionPrefsError(extractErrorMessage(err));
                        } finally {
                          setReactionPrefsBusy(false);
                        }
                      }}
                      onClose={() => setEditingReactionSlot(null)}
                      align="left"
                    />
                  </Suspense>
                </div>
              )}
              {reactionPrefsError && (
                <p className="text-[11px] text-[#EF4444]" role="alert">
                  {reactionPrefsError}
                </p>
              )}
            </div>
          )}
        </div>

        {desktopPreferences && onUpdateDesktopPreferences && (
          <div className="mt-4 pt-4 border-t border-[var(--border-hairline)] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold">Notification Privacy</h3>
                <p className="text-xs text-[var(--text-muted)]">
                  Controls what Windows desktop alerts show while unfocused
                </p>
              </div>
              <select
                aria-label="Notification Privacy"
                value={desktopPreferences.notification_privacy}
                onChange={(e) =>
                  void onUpdateDesktopPreferences({
                    notificationPrivacy: e.target.value as NotificationPrivacyMode,
                  })
                }
                className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-primary)]"
              >
                <option value="sealed">Sealed</option>
                <option value="sender_only">Sender Only</option>
                <option value="full_preview">Full Preview</option>
              </select>
            </div>

            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold">Taskbar notification badge</h3>
                <p className="text-xs text-[var(--text-muted)]">
                  Choose unread count or a minimal red dot on Windows taskbar
                </p>
              </div>
              <select
                aria-label="Taskbar notification badge"
                value={desktopPreferences.taskbar_badge_style ?? "count"}
                onChange={(e) =>
                  void onUpdateDesktopPreferences({
                    taskbarBadgeStyle: e.target.value as TaskbarBadgeStyle,
                  })
                }
                className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-primary)]"
              >
                <option value="count">Unread count (1–99+)</option>
                <option value="dot">Simple red dot</option>
              </select>
            </div>

            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold">Minimize to system tray on close</h3>
                <p className="text-xs text-[var(--text-muted)]">
                  Keep encrypted notifications active when closing the window
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-label="Minimize to system tray on close"
                aria-checked={desktopPreferences.close_to_tray}
                onClick={() =>
                  void onUpdateDesktopPreferences({
                    closeToTray: !desktopPreferences.close_to_tray,
                  })
                }
                className={`relative w-9 h-5 rounded-full transition-colors shrink-0 ${
                  desktopPreferences.close_to_tray
                    ? "bg-[var(--accent-primary)]"
                    : "bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                }`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${
                    desktopPreferences.close_to_tray ? "translate-x-4" : "translate-x-0"
                  }`}
                />
              </button>
            </div>

            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold">Lock when Windows locks</h3>
                <p className="text-xs text-[var(--text-muted)]">
                  Auto-lock vault on Win+L, user switch, or sleep
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-label="Lock when Windows locks"
                aria-checked={desktopPreferences.lock_on_windows_lock}
                onClick={() =>
                  void onUpdateDesktopPreferences({
                    lockOnWindowsLock: !desktopPreferences.lock_on_windows_lock,
                  })
                }
                className={`relative w-9 h-5 rounded-full transition-colors shrink-0 ${
                  desktopPreferences.lock_on_windows_lock
                    ? "bg-[var(--accent-primary)]"
                    : "bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                }`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${
                    desktopPreferences.lock_on_windows_lock ? "translate-x-4" : "translate-x-0"
                  }`}
                />
              </button>
            </div>

            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold">Auto-lock after inactivity</h3>
                <p className="text-xs text-[var(--text-muted)]">
                  Quick-Lock vault after idle period
                </p>
              </div>
              <select
                aria-label="Auto-lock after inactivity"
                value={desktopPreferences.idle_lock_minutes}
                onChange={(e) =>
                  void onUpdateDesktopPreferences({
                    idleLockMinutes: Number(e.target.value) as IdleLockMinutes,
                  })
                }
                className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-primary)]"
              >
                <option value={0}>Off</option>
                <option value={5}>5 min</option>
                <option value={15}>15 min</option>
                <option value={30}>30 min</option>
              </select>
            </div>

            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold">Notification sounds</h3>
                <p className="text-xs text-[var(--text-muted)]">
                  Play subtle chime on qualifying alerts
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-label="Notification sounds"
                aria-checked={desktopPreferences.notification_sound_enabled}
                onClick={() =>
                  void onUpdateDesktopPreferences({
                    notificationSoundEnabled: !desktopPreferences.notification_sound_enabled,
                  })
                }
                className={`relative w-9 h-5 rounded-full transition-colors shrink-0 ${
                  desktopPreferences.notification_sound_enabled
                    ? "bg-[var(--accent-primary)]"
                    : "bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                }`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${
                    desktopPreferences.notification_sound_enabled ? "translate-x-4" : "translate-x-0"
                  }`}
                />
              </button>
            </div>

            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-medium">Start Zahoo when Windows signs in</div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  Launch minimized to the system tray at Windows sign-in
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-label="Start Zahoo when Windows signs in"
                aria-checked={desktopPreferences.launch_at_startup}
                onClick={() =>
                  void onUpdateDesktopPreferences({
                    launchAtStartup: !desktopPreferences.launch_at_startup,
                  }).catch((err) => setError(extractErrorMessage(err)))
                }
                className={`relative w-9 h-5 rounded-full transition-colors shrink-0 ${
                  desktopPreferences.launch_at_startup
                    ? "bg-[var(--accent-primary)]"
                    : "bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                }`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${
                    desktopPreferences.launch_at_startup ? "translate-x-4" : "translate-x-0"
                  }`}
                />
              </button>
            </div>
            <div className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--border-subtle)]">
              <div>
                <p className="text-xs font-medium text-[var(--text-primary)]">
                  Send read receipts
                </p>
                <p className="text-[11px] text-[var(--text-muted)]">
                  Let others see when you have read their messages
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={desktopPreferences.send_read_receipts}
                aria-label="Send read receipts"
                onClick={() =>
                  void onUpdateDesktopPreferences({
                    sendReadReceipts: !desktopPreferences.send_read_receipts,
                  })
                }
                className={`relative w-9 h-5 rounded-full transition-colors ${
                  desktopPreferences.send_read_receipts
                    ? "bg-[var(--accent-primary)]"
                    : "bg-[var(--bg-hover)]"
                }`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${
                    desktopPreferences.send_read_receipts ? "translate-x-4" : "translate-x-0"
                  }`}
                />
              </button>
            </div>
            <div className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--border-subtle)]">
              <div>
                <p className="text-xs font-medium text-[var(--text-primary)]">
                  Show typing indicators
                </p>
                <p className="text-[11px] text-[var(--text-muted)]">
                  Broadcast when you are typing in the active conversation
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={desktopPreferences.show_typing_indicators}
                aria-label="Show typing indicators"
                onClick={() =>
                  void onUpdateDesktopPreferences({
                    showTypingIndicators: !desktopPreferences.show_typing_indicators,
                  })
                }
                className={`relative w-9 h-5 rounded-full transition-colors ${
                  desktopPreferences.show_typing_indicators
                    ? "bg-[var(--accent-primary)]"
                    : "bg-[var(--bg-hover)]"
                }`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${
                    desktopPreferences.show_typing_indicators ? "translate-x-4" : "translate-x-0"
                  }`}
                />
              </button>
            </div>

            <div className="flex items-center justify-between gap-3 py-1">
              <div>
                <p className="text-xs font-medium text-[var(--text-primary)]">
                  Generate link previews when composing
                </p>
                <p className="text-[11px] text-[var(--text-muted)]">
                  Fetch text-only webpage titles on your device before encrypting
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={desktopPreferences.generate_link_previews ?? true}
                aria-label="Generate link previews when composing"
                onClick={() =>
                  void onUpdateDesktopPreferences({
                    generateLinkPreviews: !(desktopPreferences.generate_link_previews ?? true),
                  })
                }
                className={`relative w-9 h-5 rounded-full transition-colors ${
                  (desktopPreferences.generate_link_previews ?? true)
                    ? "bg-[var(--accent-primary)]"
                    : "bg-[var(--bg-hover)]"
                }`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${
                    (desktopPreferences.generate_link_previews ?? true)
                      ? "translate-x-4"
                      : "translate-x-0"
                  }`}
                />
              </button>
            </div>

            <div className="flex items-center justify-between gap-3 py-1">
              <div>
                <p className="text-xs font-medium text-[var(--text-primary)]">
                  Share last active time
                </p>
                <p className="text-[11px] text-[var(--text-muted)]">
                  Let mutual contacts and group peers see when you were last active
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={desktopPreferences.share_last_active ?? true}
                aria-label="Share last active time"
                onClick={() =>
                  void onUpdateDesktopPreferences({
                    shareLastActive: !(desktopPreferences.share_last_active ?? true),
                  })
                }
                className={`relative w-9 h-5 rounded-full transition-colors ${
                  (desktopPreferences.share_last_active ?? true)
                    ? "bg-[var(--accent-primary)]"
                    : "bg-[var(--bg-hover)]"
                }`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${
                    (desktopPreferences.share_last_active ?? true)
                      ? "translate-x-4"
                      : "translate-x-0"
                  }`}
                />
              </button>
            </div>
          </div>
        )}

        {blockedUsers.length > 0 && onUnblockUser && (
          <div className="mt-4 pt-4 border-t border-[var(--border-hairline)] space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Blocked Users ({blockedUsers.length})
            </div>
            <div className="max-h-32 overflow-y-auto space-y-1.5">
              {blockedUsers.map((b) => (
                <div
                  key={b.user_id}
                  className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium truncate">
                      {resolveUserDisplayName(b.user_id, b.display_name, contactNicknames)}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] truncate">@{b.username}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      void onUnblockUser(b.user_id).catch((err) =>
                        setError(extractErrorMessage(err))
                      );
                    }}
                    className="px-2 py-1 rounded-md border border-[var(--border-hairline)] text-[11px] font-medium hover:bg-[var(--bg-hover)] shrink-0"
                  >
                    Unblock
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="mt-4 pt-4 border-t border-[var(--border-hairline)] space-y-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Password &amp; Offline Recovery
          </div>

          <div className="space-y-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] p-3">
            <div className="text-xs font-semibold">Change Password</div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="password"
                value={curPw}
                onChange={(e) => setCurPw(e.target.value)}
                placeholder="Current password"
                className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-xs focus:outline-none focus:border-[var(--accent-primary)]"
              />
              <input
                type="password"
                value={newPw}
                onChange={(e) => setNewPw(e.target.value)}
                placeholder="New password (8+ chars)"
                className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-xs focus:outline-none focus:border-[var(--accent-primary)]"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[var(--text-muted)]">
                {pwMsg ?? "Re-wraps your identity keys locally."}
              </span>
              <button
                type="button"
                disabled={pwBusy || !curPw || newPw.length < 8}
                onClick={async () => {
                  setPwBusy(true);
                  setPwMsg(null);
                  try {
                    await tauriClient.authChangePassword(curPw, newPw);
                    setCurPw("");
                    setNewPw("");
                    setPwMsg("Password updated.");
                  } catch (err) {
                    setPwMsg(extractErrorMessage(err));
                  } finally {
                    setPwBusy(false);
                  }
                }}
                className="px-2.5 py-1 rounded-lg bg-[var(--accent-primary)] text-white text-xs font-medium disabled:opacity-40"
              >
                {pwBusy ? "Updating..." : "Update"}
              </button>
            </div>
          </div>

          <div className="space-y-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold">Offline Recovery Key</span>
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)]">
                {recStatus?.has_recovery_key ? "Configured" : "Not configured"}
              </span>
            </div>
            {generatedRecKey ? (
              <div className="space-y-2">
                <div className="p-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] font-mono text-xs select-all break-all">
                  {generatedRecKey}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                    <input
                      type="checkbox"
                      checked={recSavedChecked}
                      onChange={(e) => setRecSavedChecked(e.target.checked)}
                    />
                    I have saved this key offline
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void navigator.clipboard.writeText(generatedRecKey)}
                      className="px-2 py-1 rounded border border-[var(--border-hairline)] text-[11px] hover:bg-[var(--bg-hover)]"
                    >
                      Copy
                    </button>
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="px-2 py-1 rounded border border-[var(--border-hairline)] text-[11px] hover:bg-[var(--bg-hover)]"
                    >
                      Print
                    </button>
                    <button
                      type="button"
                      disabled={!recSavedChecked}
                      onClick={() => {
                        setGeneratedRecKey(null);
                        setRecSavedChecked(false);
                      }}
                      className="px-2 py-1 rounded bg-[var(--accent-primary)] text-white text-[11px] disabled:opacity-40"
                    >
                      Done
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <input
                    type="password"
                    value={recPw}
                    onChange={(e) => setRecPw(e.target.value)}
                    placeholder="Current password to generate"
                    className="flex-1 px-2.5 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-xs focus:outline-none focus:border-[var(--accent-primary)]"
                  />
                  <button
                    type="button"
                    disabled={recBusy || !recPw}
                    onClick={async () => {
                      if (recStatus?.has_recovery_key && !confirmRegenerate) {
                        setConfirmRegenerate(true);
                        return;
                      }
                      setRecBusy(true);
                      setRecMsg(null);
                      try {
                        const res = await tauriClient.authGenerateRecoveryKey(recPw);
                        setRecPw("");
                        setConfirmRegenerate(false);
                        setGeneratedRecKey(res.recovery_key);
                        setRecSavedChecked(false);
                        setRecStatus({ has_recovery_key: true, updated_at: res.updated_at });
                      } catch (err) {
                        setRecMsg(extractErrorMessage(err));
                      } finally {
                        setRecBusy(false);
                      }
                    }}
                    className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-xs font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40 shrink-0"
                  >
                    {recBusy
                      ? "Generating..."
                      : confirmRegenerate
                      ? "Confirm Regenerate"
                      : recStatus?.has_recovery_key
                      ? "Regenerate"
                      : "Generate"}
                  </button>
                  {confirmRegenerate && (
                    <button
                      type="button"
                      onClick={() => setConfirmRegenerate(false)}
                      className="px-2 py-1.5 rounded-lg border border-[var(--border-hairline)] text-xs text-[var(--text-muted)] hover:bg-[var(--bg-hover)] shrink-0"
                    >
                      Cancel
                    </button>
                  )}
                </div>
                {confirmRegenerate && (
                  <p className="text-[11px] text-[#F59E0B]">
                    Generating a new recovery key will permanently invalidate your previous key.
                  </p>
                )}
                {recMsg && <p className="text-[11px] text-[#EF4444]">{recMsg}</p>}
              </div>
            )}
          </div>
        </div>

        <div className="mt-4 pt-4 border-t border-[var(--border-hairline)] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold">Application Update</h3>
              <p className="text-xs text-[var(--text-muted)]">
                Installed v{updateStatus.current_version}
                {updateStatus.phase === "up_to_date" && " • Up to date"}
                {updateStatus.phase === "checking" && " • Checking..."}
                {updateStatus.phase === "available" &&
                  updateStatus.latest_version &&
                  ` • v${updateStatus.latest_version} available`}
                {updateStatus.phase === "downloading" &&
                  ` • Downloading ${updateStatus.progress_percent ?? 0}%`}
                {updateStatus.phase === "installing" && " • Launching installer..."}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onCheckUpdate}
                disabled={
                  updateStatus.phase === "checking" ||
                  updateStatus.phase === "downloading" ||
                  updateStatus.phase === "installing"
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-xs font-medium hover:border-[var(--accent-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${
                    updateStatus.phase === "checking" ? "animate-spin" : ""
                  }`}
                />
                Check for update
              </button>
              {updateStatus.phase === "available" && (
                <button
                  type="button"
                  onClick={onInstallUpdate}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent-primary)] text-white text-xs font-medium hover:bg-[var(--accent-primary)]/90"
                >
                  <Download className="w-3.5 h-3.5" />
                  Update
                </button>
              )}
            </div>
          </div>

          {updateStatus.release_notes &&
            (updateStatus.phase === "available" ||
              updateStatus.phase === "downloading" ||
              updateStatus.phase === "installing") && (
              <p className="text-xs text-[var(--text-muted)] bg-[var(--bg-canvas)] border border-[var(--border-hairline)] rounded-xl p-2.5 whitespace-pre-wrap max-h-24 overflow-y-auto">
                {updateStatus.release_notes}
              </p>
            )}

          {updateStatus.phase === "downloading" && (
            <div className="w-full h-1.5 rounded-full bg-[var(--bg-canvas)] overflow-hidden">
              <div
                className="h-full bg-[var(--accent-primary)] transition-all"
                style={{ width: `${updateStatus.progress_percent ?? 0}%` }}
              />
            </div>
          )}

          {updateStatus.phase === "verification_failed" && (
            <div className="p-2.5 rounded-xl bg-[#EF4444]/10 border border-[#EF4444]/30 text-xs text-[#EF4444] flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Security Warning: Update signature or integrity check failed and
                installation was blocked.
                {updateStatus.error_message
                  ? ` (${updateStatus.error_message})`
                  : ""}
              </span>
            </div>
          )}

          {updateStatus.phase === "error" && updateStatus.error_message && (
            <div className="p-2.5 rounded-xl bg-[#EF4444]/10 border border-[#EF4444]/30 text-xs text-[#EF4444]">
              {updateStatus.error_message}
            </div>
          )}
        </div>

        {onLogout && (
          <div className="mt-4 pt-4 border-t border-[var(--border-hairline)] flex justify-end">
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--status-alert)]/35 text-xs font-medium text-[var(--status-alert)] hover:bg-[var(--status-alert)]/10 transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
