import { useState } from "react";
import { Eye, EyeOff, Lock, LogOut, ShieldCheck } from "lucide-react";
import { extractErrorMessage } from "../../lib/tauri-client";

interface LockScreenProps {
  username: string;
  displayName: string;
  onUnlock: (password: string) => Promise<void>;
  onSignOut: () => Promise<void>;
}

export function LockScreen({
  username,
  displayName,
  onUnlock,
  onSignOut,
}: LockScreenProps) {
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) {
      setError("Password is required.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await onUnlock(password);
      setPassword("");
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full w-full overflow-y-auto bg-[var(--bg-canvas)] text-[var(--text-primary)] flex items-center justify-center p-6">
      <div className="w-full max-w-sm rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 shadow-2xl space-y-5 animate-scale-in">
        <div className="flex flex-col items-center text-center space-y-2">
          <div className="w-12 h-12 rounded-2xl bg-[var(--accent-primary)]/15 text-[var(--accent-text)] flex items-center justify-center">
            <Lock className="w-6 h-6" />
          </div>
          <h1 className="text-lg font-semibold tracking-tight">Vault Locked</h1>
          <p className="text-xs text-[var(--text-muted)]">
            {displayName} (@{username})
          </p>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--status-online)]/10 text-[var(--status-online)] text-[11px] font-medium">
            <ShieldCheck className="w-3 h-3" />
            Keys zeroized in RAM
          </span>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label
              htmlFor="lock-screen-password"
              className="block text-xs font-medium text-[var(--text-muted)] mb-1"
            >
              Password
            </label>
            <div className="relative">
              <input
                id="lock-screen-password"
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoFocus
                placeholder="Enter password to unlock..."
                className="w-full px-3 py-2 pr-10 text-sm rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] focus:outline-none focus:border-[var(--accent-primary)]"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                {showPassword ? (
                  <EyeOff className="w-4 h-4" />
                ) : (
                  <Eye className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="p-2.5 rounded-xl bg-[var(--status-alert)]/10 border border-[var(--status-alert)]/30 text-xs text-[var(--status-alert)]"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={busy || !password}
            className="w-full py-2.5 rounded-xl bg-[var(--accent-primary)] hover:opacity-90 text-white text-sm font-medium transition-opacity disabled:opacity-50"
          >
            {busy ? "Unlocking..." : "Unlock Vault"}
          </button>
        </form>

        <div className="pt-2 border-t border-[var(--border-hairline)] flex justify-center">
          <button
            type="button"
            onClick={() => void onSignOut()}
            disabled={busy}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-[var(--text-muted)] hover:text-[var(--status-alert)] hover:bg-[var(--status-alert)]/10 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </div>
    </div>
  );
}
