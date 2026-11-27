import { useEffect } from "react";
import { MessageSquare, X } from "lucide-react";
import type { MessageNotificationToast } from "../../lib/ui-polish";
import { MESSAGE_TOAST_AUTO_DISMISS_MS } from "../../lib/ui-polish";

interface MessageToastStackProps {
  toasts: MessageNotificationToast[];
  onOpenConversation: (conversationId: string) => void;
  onDismiss: (toastId: string) => void;
}

/**
 * Fixed top-right stack of transient "new message in another conversation"
 * toasts (issue #82) — Slack/Discord/Telegram's convention of calling out
 * which conversation and what briefly arrived, instead of only the
 * sidebar's unread badge ticking up silently. Renders nothing when there's
 * nothing to show. Deliberately mounted inside the app's existing
 * focus-loss privacy-blur container (see `App.tsx`) rather than above it,
 * so a toast's sender/preview text is hidden the same way every other
 * message is while the window is unfocused.
 */
export function MessageToastStack({
  toasts,
  onOpenConversation,
  onDismiss,
}: MessageToastStackProps) {
  if (toasts.length === 0) return null;

  return (
    <div className="fixed top-4 right-4 z-40 flex flex-col gap-2 w-80 max-w-[calc(100%-2rem)] pointer-events-none">
      {toasts.map((toast) => (
        <MessageToastCard
          key={toast.id}
          toast={toast}
          onOpenConversation={onOpenConversation}
          onDismiss={onDismiss}
        />
      ))}
    </div>
  );
}

function MessageToastCard({
  toast,
  onOpenConversation,
  onDismiss,
}: {
  toast: MessageNotificationToast;
  onOpenConversation: (conversationId: string) => void;
  onDismiss: (toastId: string) => void;
}) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    const timer = setTimeout(() => onDismiss(toast.id), MESSAGE_TOAST_AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [toast.id]);

  return (
    <div className="animate-slide-up-fade pointer-events-auto flex items-start gap-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] shadow-xl hover:border-[var(--accent-primary)]/50 transition-colors">
      <button
        type="button"
        onClick={() => {
          onOpenConversation(toast.conversationId);
          onDismiss(toast.id);
        }}
        className="flex min-w-0 flex-1 items-start gap-2.5 rounded-l-xl p-3 pr-0 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent-primary)]"
      >
        <span className="w-8 h-8 shrink-0 rounded-lg bg-[var(--accent-primary)]/15 text-[var(--accent-text)] flex items-center justify-center">
          <MessageSquare className="w-4 h-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-semibold text-[var(--text-primary)]">
            {toast.senderDisplayName}
            <span className="font-normal text-[var(--text-muted)]"> in {toast.conversationTitle}</span>
          </span>
          <span className="block text-xs text-[var(--text-muted)] truncate mt-0.5">
            {toast.preview}
          </span>
        </span>
      </button>
      <button
        type="button"
        onClick={() => onDismiss(toast.id)}
        aria-label="Dismiss notification"
        title="Dismiss"
        className="m-2 shrink-0 rounded-md p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)]"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
