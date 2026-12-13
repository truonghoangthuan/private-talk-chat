import { EyeOff, Film, Image as ImageIcon, X } from "lucide-react";
import { formatFileSize, MAX_STAGED_ATTACHMENTS, type StagedAttachmentItem } from "../../lib/ui-polish";

interface ComposerStagedAttachmentsProps {
  items: StagedAttachmentItem[];
  onClearAll: () => void;
  onToggleSpoiler: (id: string) => void;
  onRemove: (id: string) => void;
}

export function ComposerStagedAttachments({ items, onClearAll, onToggleSpoiler, onRemove }: ComposerStagedAttachmentsProps) {
  const stagedAttachments = items;
  return (
        <div className="animate-slide-up-fade mb-2 rounded-xl border border-[var(--border-default)] bg-[var(--bg-canvas)]/70 p-2">
          <div className="mb-1.5 flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span className="font-medium tabular-nums">
              Staged attachments ({stagedAttachments.length} / {MAX_STAGED_ATTACHMENTS})
            </span>
            <button
              type="button"
              onClick={() => onClearAll()}
              className="ui-btn-ghost !min-h-7 !px-2 !py-0.5 text-xs"
            >
              Clear all
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {stagedAttachments.map((item) => {
              const ext = item.fileName.includes(".")
                ? item.fileName.split(".").pop()?.toUpperCase() ?? "FILE"
                : "FILE";
              return (
                <div
                  key={item.id}
                  className="group relative flex items-center gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] pl-1.5 pr-2 py-1 text-xs"
                >
                  {item.kind === "image" && item.previewUrl ? (
                    <img
                      src={item.previewUrl}
                      alt={item.fileName}
                      className="w-10 h-10 rounded-md object-cover shrink-0 bg-[var(--bg-canvas)]"
                    />
                  ) : (
                    <span className="w-9 h-9 rounded-md bg-[var(--accent-primary)]/15 text-[var(--accent-text)] flex flex-col items-center justify-center shrink-0">
                      {item.kind === "video" ? (
                        <Film className="w-4 h-4" />
                      ) : item.kind === "image" ? (
                        <ImageIcon className="w-4 h-4" />
                      ) : (
                        <span className="text-[0.625rem] font-bold tracking-tight">{ext.slice(0, 4)}</span>
                      )}
                    </span>
                  )}
                  <div className="min-w-0 max-w-[160px]">
                    <p className="truncate font-medium text-[var(--text-primary)]">{item.fileName}</p>
                    <p className="text-xs tabular-nums text-[var(--text-muted)]">
                      {item.sizeBytes > 0 ? formatFileSize(item.sizeBytes) : ext}
                    </p>
                  </div>
                  {(item.kind === "image" || item.kind === "video") && (
                    <button
                      type="button"
                      onClick={() => onToggleSpoiler(item.id)}
                      aria-pressed={Boolean(item.isSpoiler)}
                      aria-label={
                        item.isSpoiler
                          ? `Unmark ${item.fileName} as spoiler`
                          : `Mark ${item.fileName} as spoiler`
                      }
                      title={item.isSpoiler ? "Spoiler enabled" : "Mark as spoiler"}
                      className={`px-2 py-0.5 min-h-7 rounded-md text-xs font-medium inline-flex items-center gap-1 transition-all ui-focus-ring motion-safe:active:scale-[0.97] ${
                        item.isSpoiler
                          ? "bg-[var(--accent-primary)] text-white"
                          : "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <EyeOff className="w-3 h-3" />
                      <span>Spoiler</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onRemove(item.id)}
                    className="ui-icon-btn-sm"
                    aria-label={`Remove ${item.fileName}`}
                    title={`Remove ${item.fileName}`}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
  );
}
