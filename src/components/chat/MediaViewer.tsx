import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronLeft, ChevronRight, Copy, Download, Loader2, Maximize2, Minus, Plus, X } from "lucide-react";
import { tauriClient, extractErrorMessage } from "../../lib/tauri-client";
import type { MediaAttachmentDto } from "../../lib/types";
import {
  type ConversationMediaGalleryItem,
  MAX_LIGHTBOX_ZOOM,
  MIN_LIGHTBOX_ZOOM,
  resolveLightboxStepIndex,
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
  onOpenLightbox?: (messageId: string) => void;
}

export function MediaViewer({
  conversationId,
  messageId,
  attachment,
  isOwn = false,
  onOpenLightbox,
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
      setActionError(`Save failed: ${extractErrorMessage(err)}`);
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
      setActionError(`Copy failed: ${extractErrorMessage(err)}`);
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
        src={attachment.media_url ?? undefined}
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
        <div className="relative group">
          <video
            src={attachment.media_url ?? undefined}
            controls
            preload="metadata"
            className="w-full max-h-72 object-contain bg-black"
          />
          {onOpenLightbox && (
            <button
              type="button"
              onClick={() => onOpenLightbox(messageId)}
              className="absolute top-2 right-2 p-1.5 rounded-lg bg-black/55 text-white opacity-0 group-hover:opacity-100 focus:opacity-100 hover:bg-black/75 transition-opacity"
              title="Open in gallery"
              aria-label={`View full-size video: ${attachment.file_name}`}
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => {
            if (!isExpandable) return;
            if (onOpenLightbox) {
              onOpenLightbox(messageId);
            } else {
              setLightboxOpen(true);
            }
          }}
          className={`block w-full ${isExpandable ? "cursor-zoom-in" : ""}`}
          title={isExpandable ? "Click to view full size" : undefined}
          aria-label={isExpandable ? `View full-size image: ${attachment.file_name}` : undefined}
        >
          <img
            src={attachment.media_url ?? undefined}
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

      {!onOpenLightbox &&
        lightbox &&
        (typeof document !== "undefined" ? createPortal(lightbox, document.body) : lightbox)}
    </div>
  );
}

export interface MediaLightboxProps {
  items: ConversationMediaGalleryItem[];
  activeMessageId: string | null;
  onSelectMessageId: (messageId: string | null) => void;
}

export function MediaLightbox({
  items,
  activeMessageId,
  onSelectMessageId,
}: MediaLightboxProps) {
  const activeIndex = activeMessageId
    ? items.findIndex((item) => item.messageId === activeMessageId)
    : -1;
  const activeItem = activeIndex >= 0 ? items[activeIndex] : null;

  const [zoom, setZoom] = useState(MIN_LIGHTBOX_ZOOM);
  const [downloading, setDownloading] = useState(false);
  const [copyingImage, setCopyingImage] = useState(false);
  const [imageCopied, setImageCopied] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    setZoom(MIN_LIGHTBOX_ZOOM);
    setActionError(null);
    setImageCopied(false);
  }, [activeItem?.messageId]);

  useEffect(() => {
    if (!actionError) return;
    const timer = setTimeout(() => setActionError(null), 4000);
    return () => clearTimeout(timer);
  }, [actionError]);

  useEffect(() => {
    if (!activeItem) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onSelectMessageId(null);
        return;
      }
      if (e.ctrlKey || e.metaKey) return;
      if (e.key === "ArrowLeft") {
        const nextIdx = resolveLightboxStepIndex(activeIndex, items.length, -1);
        if (nextIdx >= 0 && nextIdx !== activeIndex) {
          onSelectMessageId(items[nextIdx].messageId);
        }
      } else if (e.key === "ArrowRight") {
        const nextIdx = resolveLightboxStepIndex(activeIndex, items.length, 1);
        if (nextIdx >= 0 && nextIdx !== activeIndex) {
          onSelectMessageId(items[nextIdx].messageId);
        }
      } else if (activeItem.kind === "image") {
        if (e.key === "+" || e.key === "=") setZoom((z) => stepLightboxZoom(z, 1));
        else if (e.key === "-" || e.key === "_") setZoom((z) => stepLightboxZoom(z, -1));
        else if (e.key === "0") setZoom(MIN_LIGHTBOX_ZOOM);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activeItem, activeIndex, items, onSelectMessageId]);

  if (!activeItem) return null;

  const isVideo = activeItem.kind === "video";
  const hasPrev = activeIndex > 0;
  const hasNext = activeIndex < items.length - 1;

  const stepTo = (direction: 1 | -1, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const nextIdx = resolveLightboxStepIndex(activeIndex, items.length, direction);
    if (nextIdx >= 0 && nextIdx !== activeIndex) {
      onSelectMessageId(items[nextIdx].messageId);
    }
  };

  const handleDownload = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (downloading) return;
    setActionError(null);
    setDownloading(true);
    try {
      await tauriClient.messageSaveAttachment(activeItem.conversationId, activeItem.messageId);
    } catch (err) {
      setActionError(`Save failed: ${extractErrorMessage(err)}`);
    } finally {
      setDownloading(false);
    }
  };

  const handleCopyImage = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (copyingImage || isVideo) return;
    setActionError(null);
    setCopyingImage(true);
    try {
      await tauriClient.messageCopyImage(activeItem.conversationId, activeItem.messageId);
      setImageCopied(true);
      setTimeout(() => setImageCopied(false), 1500);
    } catch (err) {
      setActionError(`Copy failed: ${extractErrorMessage(err)}`);
    } finally {
      setCopyingImage(false);
    }
  };

  const content = (
    <div
      className="animate-fade-in fixed inset-0 z-40 bg-black/85 backdrop-blur-xs flex items-center justify-center p-6"
      onClick={() => onSelectMessageId(null)}
      onWheel={(e) => {
        if (isVideo) return;
        e.preventDefault();
        setZoom((z) => zoomFromWheelDelta(z, e.deltaY));
      }}
    >
      <div
        className="absolute top-4 left-4 flex items-center gap-2 rounded-lg bg-black/50 px-3 py-1.5 text-xs text-white"
        onClick={(e) => e.stopPropagation()}
      >
        <span className="tabular-nums font-semibold">
          {activeIndex + 1} / {items.length}
        </span>
        <span className="truncate max-w-[220px] text-white/80">{activeItem.fileName}</span>
      </div>

      {!isVideo && (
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
      )}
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
        onClick={() => onSelectMessageId(null)}
        className="absolute top-4 right-4 p-2 rounded-lg bg-black/40 text-white hover:bg-black/60 transition-colors"
        title="Close (Esc)"
        aria-label="Close image viewer"
      >
        <X className="w-5 h-5" />
      </button>

      <button
        type="button"
        onClick={(e) => stepTo(-1, e)}
        disabled={!hasPrev}
        className="absolute left-4 top-1/2 -translate-y-1/2 p-2.5 rounded-full bg-black/50 text-white hover:bg-black/75 disabled:opacity-30 disabled:hover:bg-black/50 transition-colors"
        title="Previous media (Left arrow)"
        aria-label="Previous media"
      >
        <ChevronLeft className="w-6 h-6" />
      </button>

      {isVideo ? (
        <video
          key={activeItem.messageId}
          src={activeItem.mediaUrl}
          controls
          preload="metadata"
          onClick={(e) => e.stopPropagation()}
          className="max-w-full max-h-[82vh] rounded-lg bg-black shadow-2xl"
        />
      ) : (
        <img
          key={activeItem.messageId}
          src={activeItem.mediaUrl}
          alt={activeItem.fileName}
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
      )}

      <button
        type="button"
        onClick={(e) => stepTo(1, e)}
        disabled={!hasNext}
        className="absolute right-4 top-1/2 -translate-y-1/2 p-2.5 rounded-full bg-black/50 text-white hover:bg-black/75 disabled:opacity-30 disabled:hover:bg-black/50 transition-colors"
        title="Next media (Right arrow)"
        aria-label="Next media"
      >
        <ChevronRight className="w-6 h-6" />
      </button>

      {actionError && (
        <div
          role="alert"
          onClick={(e) => e.stopPropagation()}
          className="absolute top-16 left-1/2 -translate-x-1/2 px-3 py-1.5 rounded-lg text-xs text-white bg-red-600/90 shadow-lg"
        >
          {actionError}
        </div>
      )}

      {!isVideo && (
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
      )}
    </div>
  );

  return typeof document !== "undefined" ? createPortal(content, document.body) : content;
}
