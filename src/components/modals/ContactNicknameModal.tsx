import { useState } from "react";
import { Lock, Tag, X } from "lucide-react";
import { extractErrorMessage } from "../../lib/tauri-client";

interface ContactNicknameModalProps {
  targetUserId: string;
  originalDisplayName: string;
  username: string;
  currentNickname?: string;
  onSave: (targetUserId: string, nickname: string | null) => Promise<void>;
  onClose: () => void;
}

export function ContactNicknameModal({
  targetUserId,
  originalDisplayName,
  username,
  currentNickname = "",
  onSave,
  onClose,
}: ContactNicknameModalProps) {
  const [value, setValue] = useState(currentNickname);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trimmed = value.trim();
  const charCount = Array.from(trimmed).length;
  const isOverLimit = charCount > 64;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isOverLimit) {
      setError("Nickname must be 64 characters or fewer.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSave(targetUserId, charCount > 0 ? trimmed : null);
      onClose();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSave(targetUserId, null);
      onClose();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="contact-nickname-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[var(--border-hairline)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Tag className="w-4 h-4 text-[var(--accent-text)]" />
            <h3 id="contact-nickname-modal-title" className="text-sm font-semibold">
              Local Nickname
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-4">
          <div className="rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] px-3 py-2.5 text-xs space-y-0.5">
            <div className="font-medium text-[var(--text-primary)]">
              Original profile name: {originalDisplayName}
            </div>
            <div className="text-[var(--text-muted)]">Username: @{username}</div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="contact-nickname-input"
              className="block text-xs font-medium text-[var(--text-primary)]"
            >
              Private nickname (1–64 characters)
            </label>
            <input
              id="contact-nickname-input"
              type="text"
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={originalDisplayName}
              maxLength={160}
              className="w-full px-3 py-2 text-sm rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] focus:outline-none focus:border-[var(--accent-primary)]"
            />
            <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1">
                <Lock className="w-3 h-3" />
                Stored only on this Windows device in your encrypted profile.
              </span>
              <span className={isOverLimit ? "text-[#EF4444] font-medium" : undefined}>
                {charCount}/64
              </span>
            </div>
          </div>

          {error && <p className="text-xs text-[#EF4444]">{error}</p>}

          <div className="flex items-center justify-between gap-2 pt-1">
            {currentNickname ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleClear()}
                className="px-3 py-1.5 rounded-xl text-xs font-medium text-[#EF4444] hover:bg-[#EF4444]/10 disabled:opacity-50"
              >
                Clear nickname
              </button>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className="px-3.5 py-1.5 rounded-xl border border-[var(--border-hairline)] text-xs font-medium hover:bg-[var(--bg-hover)] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy || isOverLimit}
                className="px-4 py-1.5 rounded-xl bg-[var(--accent-primary)] text-white text-xs font-semibold hover:bg-[var(--accent-primary)]/90 disabled:opacity-50"
              >
                {busy ? "Saving..." : "Save"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
