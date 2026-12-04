import { useEffect, useRef, useState } from "react";
import { Check, Keyboard, Lock, Moon, Settings, Sun } from "lucide-react";
import {
  computeStatusExpiryTimestamp,
  formatStatusExpiryRemaining,
  getPresenceMeta,
  type StatusExpiryPreset,
} from "../../lib/conversations";
import type { AvailabilityStatus, UserProfileDto } from "../../lib/types";

const SELECTABLE_STATUSES: AvailabilityStatus[] = ["available", "busy", "dnd", "away"];

const EXPIRY_PRESETS: Array<{ value: StatusExpiryPreset; label: string }> = [
  { value: "30m", label: "30 minutes" },
  { value: "1h", label: "1 hour" },
  { value: "4h", label: "4 hours" },
  { value: "today", label: "Today" },
  { value: "never", label: "Don't clear" },
];

interface UserStatusDockProps {
  user: UserProfileDto;
  darkMode: boolean;
  myAvailability?: AvailabilityStatus;
  myStatusNote?: string | null;
  myStatusExpiresAt?: string | null;
  onChangePresence?: (
    availability: AvailabilityStatus,
    statusNote: string | null,
    expiresAt?: string | null
  ) => Promise<void>;
  onToggleDarkMode: () => void;
  onLockSession: () => void;
  onOpenShortcuts: () => void;
  onOpenProfile: () => void;
}

export function UserStatusDock({
  user,
  darkMode,
  myAvailability = "available",
  myStatusNote = null,
  myStatusExpiresAt = null,
  onChangePresence,
  onToggleDarkMode,
  onLockSession,
  onOpenShortcuts,
  onOpenProfile,
}: UserStatusDockProps) {
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const [draftNote, setDraftNote] = useState(myStatusNote ?? "");
  const [expiryPreset, setExpiryPreset] = useState<StatusExpiryPreset>("never");
  const [savingStatus, setSavingStatus] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setAvatarFailed(false);
  }, [user.avatar_url]);

  useEffect(() => {
    setDraftNote(myStatusNote ?? "");
  }, [myStatusNote]);

  useEffect(() => {
    if (!statusOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setStatusOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [statusOpen]);

  const presenceMeta = getPresenceMeta(myAvailability);
  const remainingExpiry = formatStatusExpiryRemaining(myStatusExpiresAt);

  const applyPresence = async (
    nextAvailability: AvailabilityStatus,
    nextNote: string | null,
    nextPreset: StatusExpiryPreset = expiryPreset
  ) => {
    if (!onChangePresence) return;
    setStatusError(null);
    setSavingStatus(true);
    try {
      const expiresAt =
        nextAvailability === "available" && !nextNote
          ? null
          : computeStatusExpiryTimestamp(nextPreset);
      await onChangePresence(nextAvailability, nextNote, expiresAt);
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : "Failed to update status");
    } finally {
      setSavingStatus(false);
    }
  };

  return (
    <div className="relative shrink-0 border-t border-[var(--border-hairline)] bg-[var(--bg-surface)]/95 px-2.5 py-2.5 flex items-center justify-between gap-2">
      {statusOpen && onChangePresence && (
        <div
          ref={popoverRef}
          role="dialog"
          aria-label="Availability status"
          className="absolute bottom-full left-2.5 right-2.5 mb-2 z-30 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3 shadow-xl space-y-2.5"
        >
          <div className="space-y-1">
            {SELECTABLE_STATUSES.map((st) => {
              const meta = getPresenceMeta(st);
              const active = myAvailability === st;
              return (
                <button
                  key={st}
                  type="button"
                  disabled={savingStatus}
                  onClick={() => void applyPresence(st, draftNote.trim() || null)}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
                    active
                      ? "bg-[var(--accent-primary)]/12 text-[var(--accent-text)] font-semibold"
                      : "hover:bg-[var(--bg-hover)] text-[var(--text-primary)]"
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <span className={`w-2 h-2 rounded-full ${meta.dotClass}`} />
                    {meta.label}
                  </span>
                  {active && <Check className="w-3.5 h-3.5" />}
                </button>
              );
            })}
          </div>
          <div className="space-y-1 pt-1 border-t border-[var(--border-hairline)]">
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                maxLength={60}
                value={draftNote}
                onChange={(e) => setDraftNote(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void applyPresence(myAvailability, draftNote.trim() || null);
                  }
                }}
                placeholder="Set a status note (0–60 chars)..."
                aria-label="Status note"
                className="flex-1 px-2 py-1 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs focus:outline-none focus:border-[var(--accent-primary)]"
              />
              <button
                type="button"
                disabled={savingStatus}
                onClick={() => void applyPresence(myAvailability, draftNote.trim() || null)}
                className="px-2 py-1 rounded-lg bg-[var(--accent-primary)] text-white text-[11px] font-medium"
              >
                Save
              </button>
              {myStatusNote && (
                <button
                  type="button"
                  disabled={savingStatus}
                  onClick={() => {
                    setDraftNote("");
                    void applyPresence(myAvailability, null);
                  }}
                  className="px-2 py-1 rounded-lg border border-[var(--border-hairline)] text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  Clear
                </button>
              )}
            </div>
            <div className="flex items-center justify-between gap-2 pt-0.5">
              <label
                htmlFor="status-expiry-select"
                className="text-[10px] text-[var(--text-muted)]"
              >
                Clear after
              </label>
              <select
                id="status-expiry-select"
                aria-label="Clear status after"
                value={expiryPreset}
                disabled={savingStatus}
                onChange={(e) => {
                  const preset = e.target.value as StatusExpiryPreset;
                  setExpiryPreset(preset);
                  if (myAvailability !== "available" || myStatusNote) {
                    void applyPresence(myAvailability, draftNote.trim() || null, preset);
                  }
                }}
                className="px-1.5 py-0.5 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[10px] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-primary)]"
              >
                {EXPIRY_PRESETS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
            {remainingExpiry && (
              <p className="text-[10px] text-[var(--accent-text)] font-medium">
                Clears in {remainingExpiry}
              </p>
            )}
            <p className="text-[10px] text-[var(--text-muted)]">
              Visible to contacts &amp; group members
            </p>
            {statusError && (
              <p className="text-[11px] text-[#EF4444]" role="alert">
                {statusError}
              </p>
            )}
          </div>
        </div>
      )}

      <div className="flex items-center gap-1 min-w-0 flex-1">
        <button
          type="button"
          onClick={() => (onChangePresence ? setStatusOpen((v) => !v) : onOpenProfile())}
          aria-label="Availability status"
          title={`${presenceMeta.label}${myStatusNote ? ` — ${myStatusNote}` : ""}`}
          className="relative shrink-0 p-1 rounded-full hover:bg-[var(--bg-hover)] transition-colors"
        >
          {user.avatar_url && !avatarFailed ? (
            <img
              src={user.avatar_url}
              alt=""
              decoding="async"
              onError={() => setAvatarFailed(true)}
              className="w-8 h-8 rounded-full object-cover"
            />
          ) : (
            <div
              aria-hidden="true"
              className="w-8 h-8 rounded-full bg-[var(--accent-primary)]/18 text-[var(--accent-text)] text-xs font-semibold flex items-center justify-center"
            >
              {user.display_name.slice(0, 2).toUpperCase()}
            </div>
          )}
          <span
            aria-hidden="true"
            className={`absolute bottom-1 right-1 w-2.5 h-2.5 rounded-full ${presenceMeta.dotClass} ring-2 ring-[var(--bg-surface)]`}
          />
        </button>
        <button
          type="button"
          onClick={onOpenProfile}
          aria-label="Profile and settings"
          title={`${user.display_name} (@${user.username})`}
          className="min-w-0 flex-1 rounded-xl px-1.5 py-1 hover:bg-[var(--bg-hover)] transition-colors text-left"
        >
          <div className="text-xs font-semibold truncate text-[var(--text-primary)]">
            {user.display_name}
          </div>
          <div className="text-[11px] truncate text-[var(--text-muted)]">
            {myStatusNote ? `${presenceMeta.label} · ${myStatusNote}` : `@${user.username}`}
          </div>
        </button>
      </div>

      <div className="flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          onClick={onLockSession}
          aria-label="Lock session"
          title="Quick Lock (Ctrl+L)"
          className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--accent-text)] hover:bg-[var(--bg-hover)] transition-colors"
        >
          <Lock className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onToggleDarkMode}
          aria-label="Dark mode"
          aria-pressed={darkMode}
          title={darkMode ? "Switch to Cerulean Daylight (Light)" : "Switch to Sealed Vault Mica (Dark)"}
          className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--accent-text)] hover:bg-[var(--bg-hover)] transition-colors"
        >
          {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>

        <button
          type="button"
          onClick={onOpenShortcuts}
          aria-label="Keyboard shortcuts"
          title="Keyboard shortcuts (?)"
          className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--accent-text)] hover:bg-[var(--bg-hover)] transition-colors"
        >
          <Keyboard className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onOpenProfile}
          aria-label="Open settings"
          title="Profile & Settings"
          className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--accent-text)] hover:bg-[var(--bg-hover)] transition-colors"
        >
          <Settings className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
