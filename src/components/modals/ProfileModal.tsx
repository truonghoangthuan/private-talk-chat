import { useEffect, useId, useState } from "react";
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
import type {
  DesktopPreferencesDto,
  NotificationPrivacyMode,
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
  }) => Promise<void>;
  onCheckUpdate: () => void;
  onInstallUpdate: () => void;
  onLogout?: () => void;
  onClose: () => void;
  onSave: (displayName?: string, avatarFilePath?: string) => Promise<void>;
}

export function ProfileModal({
  user,
  updateStatus,
  use24Hour,
  onToggleClockFormat,
  appZoom,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  desktopPreferences,
  onUpdateDesktopPreferences,
  onCheckUpdate,
  onInstallUpdate,
  onLogout,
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

  useEffect(() => {
    setAvatarFailed(false);
  }, [user.avatar_url]);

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
      const msg =
        typeof err === "object" && err !== null && "message" in err
          ? String((err as { message: unknown }).message)
          : String(err);
      setError(msg);
    } finally {
      setSaving(false);
    }
  };

  const effectiveAvatarUrl = avatarPreviewUrl || (!avatarFailed ? user.avatar_url : null);
  const isProfileDirty = displayName.trim() !== user.display_name || Boolean(avatarFilePath);

  return (
    <div
      className="animate-fade-in fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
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
            onClick={onClose}
            aria-label="Close settings"
            className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)]"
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
          </div>
        )}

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
