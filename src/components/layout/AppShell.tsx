import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useEscapeLayer } from "../../hooks/useDialogFocusAndEscape";
import {
  clampSidebarWidth,
  DEFAULT_SIDEBAR_WIDTH,
  loadSidebarWidth,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  saveSidebarWidth,
} from "../../lib/ui-polish";

interface AppShellProps {
  sidebar: ReactNode;
  stage: ReactNode;
  inspector?: ReactNode;
  sidebarCollapsed?: boolean;
  onCloseSidebar?: () => void;
}

const KEYBOARD_RESIZE_STEP_PX = 16;
export const NARROW_LAYOUT_BREAKPOINT_PX = 720;
const MIN_STAGE_WIDTH_PX = 320;
const WIDE_SHELL_CHROME_PX = 52;
const INLINE_INSPECTOR_WIDTH_PX = 320;

export function computeEffectiveSidebarWidth(
  preferredWidth: number,
  viewportWidth: number,
  reservedWidthPx = WIDE_SHELL_CHROME_PX
): number {
  const clampedPreferred = clampSidebarWidth(preferredWidth);
  const maxForStage = viewportWidth - MIN_STAGE_WIDTH_PX - reservedWidthPx;
  return Math.max(MIN_SIDEBAR_WIDTH, Math.min(clampedPreferred, maxForStage));
}

export function AppShell({
  sidebar,
  stage,
  inspector,
  sidebarCollapsed = false,
  onCloseSidebar,
}: AppShellProps) {
  const sidebarId = useId();
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => loadSidebarWidth());
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1280
  );
  const [isNarrow, setIsNarrow] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    if (typeof window.matchMedia === "function") {
      return window.matchMedia(`(max-width: ${NARROW_LAYOUT_BREAKPOINT_PX - 1}px)`).matches;
    }
    return window.innerWidth < NARROW_LAYOUT_BREAKPOINT_PX;
  });
  const [isResizing, setIsResizing] = useState(false);
  const widthRef = useRef(sidebarWidth);
  widthRef.current = sidebarWidth;
  const rafRef = useRef<number | null>(null);
  const pendingWidthRef = useRef<number | null>(null);
  const drawerRef = useRef<HTMLElement | null>(null);

  useEscapeLayer({
    active: isNarrow && !sidebarCollapsed && Boolean(onCloseSidebar),
    onEscape: () => onCloseSidebar?.(),
  });

  useEffect(() => {
    if (isNarrow && !sidebarCollapsed) {
      drawerRef.current?.focus();
    }
  }, [isNarrow, sidebarCollapsed]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq =
      typeof window.matchMedia === "function"
        ? window.matchMedia(`(max-width: ${NARROW_LAYOUT_BREAKPOINT_PX - 1}px)`)
        : null;
    const syncViewport = () => {
      setViewportWidth(window.innerWidth);
      setIsNarrow(mq ? mq.matches : window.innerWidth < NARROW_LAYOUT_BREAKPOINT_PX);
    };
    syncViewport();
    window.addEventListener("resize", syncViewport);
    mq?.addEventListener("change", syncViewport);
    return () => {
      window.removeEventListener("resize", syncViewport);
      mq?.removeEventListener("change", syncViewport);
    };
  }, []);

  useEffect(() => {
    if (!isResizing) return;

    const handleMouseMove = (e: MouseEvent) => {
      const nextWidth = clampSidebarWidth(e.clientX);
      pendingWidthRef.current = nextWidth;
      if (rafRef.current !== null) return;
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        const targetWidth = pendingWidthRef.current;
        if (targetWidth !== null && targetWidth !== widthRef.current) {
          setSidebarWidth(targetWidth);
        }
      });
    };
    const handleMouseUp = () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      const finalWidth = pendingWidthRef.current ?? widthRef.current;
      pendingWidthRef.current = null;
      if (finalWidth !== widthRef.current) {
        setSidebarWidth(finalWidth);
      }
      setIsResizing(false);
      saveSidebarWidth(finalWidth);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      pendingWidthRef.current = null;
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [isResizing]);

  const zoomScale =
    typeof window !== "undefined" && typeof getComputedStyle === "function"
      ? (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) / 16
      : 1;
  const reservedWidthPx =
    Math.ceil(WIDE_SHELL_CHROME_PX * zoomScale) +
    (inspector ? Math.ceil(INLINE_INSPECTOR_WIDTH_PX * zoomScale) : 0);
  const effectiveSidebarWidth = computeEffectiveSidebarWidth(
    sidebarWidth,
    viewportWidth,
    reservedWidthPx
  );

  return (
    <div
      className={`flex flex-1 min-h-0 w-screen overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)] select-none ${
        !isNarrow ? "px-3 pb-3 gap-3" : ""
      } ${isResizing && !sidebarCollapsed && !isNarrow ? "cursor-col-resize" : ""}`}
    >
      {!sidebarCollapsed && isNarrow && (
        <div
          className="fixed top-8 inset-x-0 bottom-0 z-40 flex bg-black/50 backdrop-blur-xs"
          onClick={() => onCloseSidebar?.()}
        >
          <aside
            ref={drawerRef}
            id={sidebarId}
            role="dialog"
            aria-modal="true"
            aria-label="Sidebar navigation"
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
            className="w-72 max-w-[calc(100vw-3rem)] h-full bg-[var(--bg-canvas)] border-r border-[var(--border-subtle)] shadow-[var(--shadow-elevated)] flex flex-col outline-none"
          >
            {sidebar}
          </aside>
        </div>
      )}
      {!sidebarCollapsed && !isNarrow && (
        <>
          <aside
            id={sidebarId}
            style={{ width: effectiveSidebarWidth }}
            className="shrink-0 max-w-full bg-[var(--bg-canvas)] flex flex-col"
          >
            {sidebar}
          </aside>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize sidebar"
            aria-controls={sidebarId}
            aria-valuemin={MIN_SIDEBAR_WIDTH}
            aria-valuemax={MAX_SIDEBAR_WIDTH}
            aria-valuenow={effectiveSidebarWidth}
            aria-valuetext={`${effectiveSidebarWidth} pixels`}
            tabIndex={0}
            title="Drag, use Left/Right arrows, or Double-click to reset sidebar width"
            onDoubleClick={() => {
              setSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
              saveSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
            }}
            onKeyDown={(e) => {
              let nextWidth: number;
              switch (e.key) {
                case "ArrowLeft": nextWidth = sidebarWidth - KEYBOARD_RESIZE_STEP_PX; break;
                case "ArrowRight": nextWidth = sidebarWidth + KEYBOARD_RESIZE_STEP_PX; break;
                case "Home": nextWidth = MIN_SIDEBAR_WIDTH; break;
                case "End": nextWidth = MAX_SIDEBAR_WIDTH; break;
                default: return;
              }
              e.preventDefault();
              nextWidth = clampSidebarWidth(nextWidth);
              if (nextWidth !== sidebarWidth) {
                setSidebarWidth(nextWidth);
                saveSidebarWidth(nextWidth);
              }
            }}
            onMouseDown={(e) => {
              e.preventDefault();
              setIsResizing(true);
            }}
            className="ui-focus-ring-inset relative w-1 shrink-0 cursor-col-resize hover:bg-[var(--accent-primary)]/40 active:bg-[var(--accent-primary)]/60 focus-visible:bg-[var(--accent-primary)] transition-colors after:content-[''] after:absolute after:inset-y-0 after:-inset-x-1"
          />
        </>
      )}
      <main className="@container flex-1 min-w-0 flex flex-col overflow-hidden bg-[var(--bg-surface)] sm:rounded-2xl sm:border sm:border-[var(--border-subtle)] sm:shadow-[var(--shadow-sheet)]">
        {stage}
      </main>
      {inspector}
    </div>
  );
}
