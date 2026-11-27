import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, Download, Loader2, Minus, Plus, X } from "lucide-react";
import { tauriClient } from "../../lib/tauri-client";
import type { MediaAttachmentDto } from "../../lib/types";
import {
  MAX_LIGHTBOX_ZOOM,
  MIN_LIGHTBOX_ZOOM,
  shouldOpenMediaLightbox,
  stepLightboxZoom,
  toggleDoubleClickZoom,
  zoomFromWheelDelta,
} from "../../lib/ui-polish";

interface MediaViewerProps {
  conversationId: string;
  messageId: string;
  attachment: MediaAttachmentDto;
  isOwn?: boolean;
}

export function MediaViewer({
  conversationId,
  messageId,
  attachment,
  isOwn = false,
}: MediaViewerProps) {
  const isVideo = attachment.mime_type.startsWith("video/");
  const isExpandable = shouldOpenMediaLightbox(attachment.mime_type);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [zoom, setZoom] = useState(MIN_LIGHTBOX_ZOOM);
  const [downloading, setDownloading] = useState(false);
  const [copyingImage, setCopyingImage] = useState(false);
  const [imageCopied, setImageCopied] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (!actionError) return;
    const timer = setTimeout(() => setActionError(null), 4000);
    return () => clearTimeout(timer);
  }, [actionError]);

  const handleDownload = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (downloading) return;
    setActionError(null);
    setDownloading(true);
    try {
      await tauriClient.messageSaveAttachment(conversationId, messageId);
    } catch (err) {
      const msg =
        typeof err === "object" && err !== null && "message" in err
          ? String((err as { message: unknown }).message)
          : String(err);
      setActionError(`Save failed: ${msg}`);
    } finally {
      setDownloading(false);
    }
  };

  const handleCopyImage = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (copyingImage) return;
    setActionError(null);
    setCopyingImage(true);
    try {
      await tauriClient.messageCopyImage(conversationId, messageId);
      setImageCopied(true);
      setTimeout(() => setImageCopied(false), 1500);
    } catch (err) {
      const msg =
        typeof err === "object" && err !== null && "message" in err
          ? String((err as { message: unknown }).message)
          : String(err);
      setActionError(`Copy failed: ${msg}`);
    } finally {
      setCopyingImage(false);
    }
  };

  // Always reopen the lightbox at the normal fit size (issue #117) rather
  // than remembering the zoom level from a previous viewing.
  useEffect(() => {
    if (!lightboxOpen) setZoom(MIN_LIGHTBOX_ZOOM);
  }, [lightboxOpen]);

  useEffect(() => {
    if (!lightboxOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore the +/-/0 keys while Ctrl/Cmd is held — that combo is
      // claimed app-wide for the text-size shortcut (`Ctrl`/`Cmd` +
      // `=`/`-`/`0`, see `resolveAppZoomShortcutAction`), so a bare
      // image-zoom bump should never also fire alongside it.
      if (e.ctrlKey || e.metaKey) return;
      if (e.key === "Escape") setLightboxOpen(false);
      else if (e.key === "+" || e.key === "=") setZoom((z) => stepLightboxZoom(z, 1));
      else if (e.key === "-" || e.key === "_") setZoom((z) => stepLightboxZoom(z, -1));
      else if (e.key === "0") setZoom(MIN_LIGHTBOX_ZOOM);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [lightboxOpen]);

  const lightbox = lightboxOpen ? (
    <div
      className="animate-fade-in fixed inset-0 z-40 bg-black/85 backdrop-blur-xs flex items-center justify-center p-6"
      onClick={() => setLightboxOpen(false)}
      onWheel={(e) => {
        e.preventDefault();
        setZoom((z) => zoomFromWheelDelta(z, e.deltaY));
      }}
    >
      <button
        type="button"
        onClick={(e) => void handleCopyImage(e)}
        disabled={copyingImage}
        className="absolute top-4 right-28 p-2 rounded-lg bg-black/40 text-white hover:bg-black/60 disabled:opacity-60 transition-colors"
        title={imageCopied ? "Copied!" : "Copy image"}
        aria-label="Copy image"
      >
        {copyingImage ? (
          <Loader2 className="w-5 h-5 animate-spin" />
        ) : imageCopied ? (
          <Check className="w-5 h-5 text-[#10B981]" />
        ) : (
          <Copy className="w-5 h-5" />
        )}
      </button>
      <button
        type="button"
        onClick={(e) => void handleDownload(e)}
        disabled={downloading}
        className="absolute top-4 right-16 p-2 rounded-lg bg-black/40 text-white hover:bg-black/60 disabled:opacity-60 transition-colors"
        title="Download attachment"
        aria-label="Download attachment"
      >
        {downloading ? (
          <Loader2 className="w-5 h-5 animate-spin" />
        ) : (
          <Download className="w-5 h-5" />
        )}
      </button>
      <button
        type="button"
        onClick={() => setLightboxOpen(false)}
        className="absolute top-4 right-4 p-2 rounded-lg bg-black/40 text-white hover:bg-black/60 transition-colors"
        title="Close (Esc)"
        aria-label="Close image viewer"
      >
        <X className="w-5 h-5" />
      </button>
      <img
        src={attachment.media_url}
        alt={attachment.file_name}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => {
          e.stopPropagation();
          setZoom((z) => toggleDoubleClickZoom(z));
        }}
        style={{ transform: `scale(${zoom})` }}
        title="Double-click to zoom"
        className={`animate-scale-in max-w-full max-h-full object-contain rounded-lg transition-transform duration-150 ${
          zoom > MIN_LIGHTBOX_ZOOM ? "cursor-zoom-out" : "cursor-zoom-in"
        }`}
      />
      <div
        className="absolute bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-1 rounded-lg bg-black/40 p-1 text-white"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => setZoom((z) => stepLightboxZoom(z, -1))}
          disabled={zoom <= MIN_LIGHTBOX_ZOOM}
          className="p-1.5 rounded-md hover:bg-white/15 disabled:opacity-40 disabled:hover:bg-transparent transition-colors"
          title="Zoom out (-)"
          aria-label="Zoom out"
        >
          <Minus className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => setZoom(MIN_LIGHTBOX_ZOOM)}
          className="px-2 py-1 text-xs font-medium rounded-md hover:bg-white/15 transition-colors tabular-nums"
          title="Reset zoom (0)"
          aria-label={`Reset zoom (${Math.round(zoom * 100)}%)`}
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          type="button"
          onClick={() => setZoom((z) => stepLightboxZoom(z, 1))}
          disabled={zoom >= MAX_LIGHTBOX_ZOOM}
          className="p-1.5 rounded-md hover:bg-white/15 disabled:opacity-40 disabled:hover:bg-transparent transition-colors"
          title="Zoom in (+)"
          aria-label="Zoom in"
        >
          <Plus className="w-4 h-4" />
        </button>
      </div>
    </div>
  ) : null;

  return (
    <div
      className={`mt-1.5 overflow-hidden rounded-xl border border-[var(--border-hairline)] max-w-sm ${
        isOwn ? "bg-black/20" : "bg-[var(--bg-surface)]/80"
      }`}
    >
      {isVideo ? (
        <video
          src={attachment.media_url}
          controls
          preload="metadata"
          className="w-full max-h-72 object-contain bg-black"
        />
      ) : (
        <button
          type="button"
          onClick={() => isExpandable && setLightboxOpen(true)}
          className={`block w-full ${isExpandable ? "cursor-zoom-in" : ""}`}
          title={isExpandable ? "Click to view full size" : undefined}
          aria-label={isExpandable ? `View full-size image: ${attachment.file_name}` : undefined}
        >
          <img
            src={attachment.media_url}
            alt={attachment.file_name}
            className="w-full max-h-72 object-cover"
            loading="lazy"
          />
        </button>
      )}
      <div
        className={`px-2.5 py-1 text-xs flex items-center justify-between gap-2 ${
          isOwn ? "text-white/90" : "text-[var(--text-muted)]"
        }`}
      >
        <span className="truncate">{attachment.file_name}</span>
        <span className="flex items-center gap-1.5 shrink-0">
          <span>{(attachment.size_bytes / 1024).toFixed(0)} KB</span>
          {!isVideo && (
            <button
              type="button"
              onClick={(e) => void handleCopyImage(e)}
              disabled={copyingImage}
              className="p-0.5 rounded hover:bg-white/15 disabled:opacity-60 transition-colors"
              title={imageCopied ? "Copied!" : "Copy image"}
              aria-label="Copy image"
            >
              {copyingImage ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : imageCopied ? (
                <Check className="w-3.5 h-3.5 text-[#10B981]" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={(e) => void handleDownload(e)}
            disabled={downloading}
            className="p-0.5 rounded hover:bg-white/15 disabled:opacity-60 transition-colors"
            title="Download attachment"
            aria-label="Download attachment"
          >
            {downloading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
          </button>
        </span>
      </div>

      {actionError && (
        <div
          role="alert"
          className="px-2.5 py-1.5 text-[11px] text-[var(--status-alert)] bg-[var(--status-alert)]/10 border-t border-[var(--status-alert)]/25"
        >
          {actionError}
        </div>
      )}

      {lightbox && (typeof document !== "undefined" ? createPortal(lightbox, document.body) : lightbox)}
    </div>
  );
}
