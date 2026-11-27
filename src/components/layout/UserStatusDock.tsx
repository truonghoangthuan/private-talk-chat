import { useEffect, useState } from "react";
import { Keyboard, Lock, Moon, Settings, Sun } from "lucide-react";
import type { UserProfileDto } from "../../lib/types";

interface UserStatusDockProps {
  user: UserProfileDto;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  onLockSession: () => void;
  onOpenShortcuts: () => void;
  onOpenProfile: () => void;
}

export function UserStatusDock({
  user,
  darkMode,
  onToggleDarkMode,
  onLockSession,
  onOpenShortcuts,
  onOpenProfile,
}: UserStatusDockProps) {
  const [avatarFailed, setAvatarFailed] = useState(false);

  useEffect(() => {
    setAvatarFailed(false);
  }, [user.avatar_url]);

  return (
    <div className="shrink-0 border-t border-[var(--border-hairline)] bg-[var(--bg-surface)]/95 px-2.5 py-2.5 flex items-center justify-between gap-2">
      <button
        type="button"
        onClick={onOpenProfile}
        aria-label="Profile and settings"
        title={`${user.display_name} (@${user.username})`}
        className="flex items-center gap-2.5 min-w-0 flex-1 rounded-xl px-1.5 py-1 hover:bg-[var(--bg-hover)] transition-colors text-left"
      >
        <div className="relative shrink-0">
          {user.avatar_url && !avatarFailed ? (
            <img
              src={user.avatar_url}
              alt=""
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
            className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-[var(--status-online)] ring-2 ring-[var(--bg-surface)]"
          />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-xs font-semibold truncate text-[var(--text-primary)]">
            {user.display_name}
          </div>
          <div className="text-[11px] truncate text-[var(--text-muted)]">
            @{user.username}
          </div>
        </div>
      </button>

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
