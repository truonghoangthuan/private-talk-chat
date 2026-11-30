import { useState } from "react";
import { BarChart3, Plus, Trash2, X } from "lucide-react";
import { extractErrorMessage } from "../../lib/tauri-client";

export const POLL_MAX_QUESTION_LEN = 200;
export const POLL_MAX_OPTION_LEN = 80;
export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 6;

export function validatePollDraft(
  question: string,
  options: string[]
): { ok: true; question: string; options: string[] } | { ok: false; error: string } {
  const q = question.trim();
  if (!q) {
    return { ok: false, error: "Enter a poll question." };
  }
  if (q.length > POLL_MAX_QUESTION_LEN) {
    return {
      ok: false,
      error: `Question must be at most ${POLL_MAX_QUESTION_LEN} characters.`,
    };
  }
  if (options.length < POLL_MIN_OPTIONS || options.length > POLL_MAX_OPTIONS) {
    return {
      ok: false,
      error: `Provide between ${POLL_MIN_OPTIONS} and ${POLL_MAX_OPTIONS} options.`,
    };
  }
  const trimmedOptions = options.map((o) => o.trim());
  if (trimmedOptions.some((o) => !o)) {
    return { ok: false, error: "All poll options must be non-empty." };
  }
  if (trimmedOptions.some((o) => o.length > POLL_MAX_OPTION_LEN)) {
    return {
      ok: false,
      error: `Each option must be at most ${POLL_MAX_OPTION_LEN} characters.`,
    };
  }
  return { ok: true, question: q, options: trimmedOptions };
}

interface PollCreatorModalProps {
  onCreate: (question: string, options: string[], allowMultiple: boolean) => Promise<void>;
  onClose: () => void;
}

export function PollCreatorModal({ onCreate, onClose }: PollCreatorModalProps) {
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState<string[]>(["", ""]);
  const [allowMultiple, setAllowMultiple] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const validation = validatePollDraft(question, options);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validation.ok || busy) {
      if (!validation.ok) setError(validation.error);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onCreate(validation.question, validation.options, allowMultiple);
      onClose();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="animate-fade-in fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Create poll"
        className="animate-scale-in w-full max-w-md rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-[var(--accent-text)]" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Create Group Poll
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close poll creator"
            className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div>
            <div className="flex items-center justify-between mb-1">
              <label
                htmlFor="poll-question-input"
                className="text-xs font-medium text-[var(--text-secondary)]"
              >
                Question
              </label>
              <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                {question.trim().length}/{POLL_MAX_QUESTION_LEN}
              </span>
            </div>
            <input
              id="poll-question-input"
              type="text"
              value={question}
              maxLength={POLL_MAX_QUESTION_LEN}
              onChange={(e) => {
                setQuestion(e.target.value);
                setError(null);
              }}
              placeholder="Ask the group a question..."
              autoFocus
              className="w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-elevated)] px-3 py-2 text-sm text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-primary)]"
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[var(--text-secondary)]">
                Options ({options.length}/{POLL_MAX_OPTIONS})
              </span>
              {options.length < POLL_MAX_OPTIONS && (
                <button
                  type="button"
                  onClick={() => setOptions((prev) => [...prev, ""])}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-text)] hover:underline"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add option
                </button>
              )}
            </div>

            {options.map((opt, idx) => (
              <div key={idx} className="flex items-center gap-2">
                <input
                  type="text"
                  value={opt}
                  maxLength={POLL_MAX_OPTION_LEN}
                  onChange={(e) => {
                    const val = e.target.value;
                    setOptions((prev) => prev.map((item, i) => (i === idx ? val : item)));
                    setError(null);
                  }}
                  placeholder={`Option ${idx + 1}`}
                  aria-label={`Option ${idx + 1}`}
                  className="flex-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-elevated)] px-3 py-1.5 text-sm text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-primary)]"
                />
                {options.length > POLL_MIN_OPTIONS && (
                  <button
                    type="button"
                    onClick={() =>
                      setOptions((prev) => prev.filter((_, i) => i !== idx))
                    }
                    aria-label={`Remove option ${idx + 1}`}
                    className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--status-alert)] hover:bg-[var(--bg-hover)]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-[var(--border-subtle)]">
            <div>
              <p className="text-xs font-medium text-[var(--text-primary)]">
                Allow multiple choices
              </p>
              <p className="text-[11px] text-[var(--text-muted)]">
                Members can select more than one option
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={allowMultiple}
              aria-label="Allow multiple choices"
              onClick={() => setAllowMultiple((v) => !v)}
              className={`relative w-9 h-5 rounded-full transition-colors ${
                allowMultiple ? "bg-[var(--accent-primary)]" : "bg-[var(--bg-hover)]"
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${
                  allowMultiple ? "translate-x-4" : "translate-x-0"
                }`}
              />
            </button>
          </div>

          {error && (
            <p role="alert" className="text-xs text-[var(--status-alert)]">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!validation.ok || busy}
              className="px-4 py-1.5 rounded-lg text-xs font-medium bg-[var(--accent-primary)] text-white hover:bg-[var(--accent-primary)]/90 disabled:opacity-50"
            >
              {busy ? "Creating..." : "Create poll"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
