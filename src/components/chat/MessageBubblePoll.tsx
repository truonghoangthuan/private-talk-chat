import { BarChart3, Check } from "lucide-react";
import type { MessageDto } from "../../lib/types";
import { resolveUserDisplayName } from "../../lib/conversations";

interface MessageBubblePollProps {
  message: MessageDto;
  isOwn: boolean;
  currentUserId: string;
  groupHostId: string | null;
  contactNicknames?: Record<string, string>;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onVotePoll?: (messageId: string, optionIndices: number[]) => Promise<void>;
  onClosePoll?: (messageId: string) => Promise<void>;
}

export function MessageBubblePoll({ message, isOwn, currentUserId, groupHostId, contactNicknames, busy, setBusy, onVotePoll, onClosePoll }: MessageBubblePollProps) {
  const poll = message.poll;
  if (!poll) return null;
                const canClose =
                  !poll.is_closed &&
                  (message.sender_id === currentUserId || groupHostId === currentUserId);
                const myIndices = poll.options
                  .filter((o) => o.voted_by_me)
                  .map((o) => o.index);
                const handleOptionClick = async (optIndex: number, votedByMe: boolean) => {
                  if (poll.is_closed || busy || !onVotePoll) return;
                  const next = poll.allow_multiple
                    ? votedByMe
                      ? myIndices.filter((i) => i !== optIndex)
                      : [...myIndices, optIndex].sort((a, b) => a - b)
                    : votedByMe
                      ? []
                      : [optIndex];
                  setBusy(true);
                  try {
                    await onVotePoll(message.id, next);
                  } finally {
                    setBusy(false);
                  }
                };
                return (
                  <div
                    className={`mt-1 w-72 max-w-full rounded-xl border p-3 space-y-2.5 ${
                      isOwn
                        ? "border-white/25 bg-black/20 text-white"
                        : "border-[var(--border-default)] bg-[var(--bg-canvas)]/80 text-[var(--text-primary)]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2 min-w-0">
                        <BarChart3 className="w-4 h-4 shrink-0 mt-0.5 opacity-80" />
                        <div className="min-w-0">
                          <p className="text-xs font-semibold break-words">{poll.question}</p>
                          <p className="text-xs opacity-75">
                            {poll.allow_multiple ? "Multiple choice" : "Single choice"}
                          </p>
                        </div>
                      </div>
                      {poll.is_closed && (
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${isOwn ? "bg-black/25 text-white/90" : "bg-[var(--bg-hover-strong)] text-[var(--text-secondary)]"}`}>
                          Closed
                        </span>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      {poll.options.map((opt) => {
                        const pct =
                          poll.total_voters > 0
                            ? Math.round((opt.vote_count / poll.total_voters) * 100)
                            : 0;
                        const voterNames = opt.voters
                          .map((v) =>
                            v.user_id === currentUserId
                              ? "You"
                              : resolveUserDisplayName(v.user_id, v.display_name, contactNicknames)
                          )
                          .join(", ");
                        return (
                          <div key={opt.index} className="space-y-0.5">
                            <button
                              type="button"
                              disabled={poll.is_closed || busy || !onVotePoll}
                              onClick={() => void handleOptionClick(opt.index, opt.voted_by_me)}
                              className={`relative w-full overflow-hidden rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors ui-focus-ring disabled:cursor-default ${
                                opt.voted_by_me
                                  ? isOwn
                                    ? "border-white/60 bg-white/15"
                                    : "border-[var(--accent-primary)] bg-[var(--accent-primary)]/10"
                                  : isOwn
                                    ? "border-white/20 hover:bg-white/10"
                                    : "border-[var(--border-default)] hover:bg-[var(--bg-hover)]"
                              }`}
                            >
                              <div
                                className={`absolute inset-y-0 left-0 transition-all duration-200 ${
                                  isOwn ? "bg-white/20" : "bg-[var(--accent-primary)]/20"
                                }`}
                                style={{ width: `${pct}%` }}
                              />
                              <div className="relative flex items-center justify-between gap-2">
                                <span className="flex items-center gap-1.5 font-medium truncate">
                                  {opt.voted_by_me && <Check className="w-3.5 h-3.5 shrink-0" />}
                                  <span className="truncate">{opt.label}</span>
                                </span>
                                <span className="shrink-0 text-xs tabular-nums opacity-85">
                                  {opt.vote_count} ({pct}%)
                                </span>
                              </div>
                            </button>
                            {voterNames && (
                              <p className="px-1 text-xs opacity-75 truncate" title={voterNames}>
                                {voterNames}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1 text-xs tabular-nums opacity-80">
                      <span>
                        {poll.total_voters} {poll.total_voters === 1 ? "voter" : "voters"}
                        {poll.is_closed && poll.closed_by_display_name
                          ? ` • Closed by ${resolveUserDisplayName(
                              poll.closed_by_id,
                              poll.closed_by_display_name,
                              contactNicknames
                            )}`
                          : ""}
                      </span>
                      {canClose && onClosePoll && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            try {
                              await onClosePoll(message.id);
                            } finally {
                              setBusy(false);
                            }
                          }}
                          className="min-h-7 px-1.5 rounded font-semibold underline hover:opacity-100 disabled:opacity-50 ui-focus-ring motion-safe:active:scale-[0.97]"
                        >
                          Close Poll
                        </button>
                      )}
                    </div>
                  </div>
                );
}
