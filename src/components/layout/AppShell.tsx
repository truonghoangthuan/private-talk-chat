import { useEffect, useId, useRef, useState, type ReactNode } from "react";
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
}

const KEYBOARD_RESIZE_STEP_PX = 16;

export function AppShell({
  sidebar,
  stage,
  inspector,
  sidebarCollapsed = false,
}: AppShellProps) {
  const sidebarId = useId();
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => loadSidebarWidth());
  const [isResizing, setIsResizing] = useState(false);
  const widthRef = useRef(sidebarWidth);
  widthRef.current = sidebarWidth;
  const rafRef = useRef<number | null>(null);
  const pendingWidthRef = useRef<number | null>(null);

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

  return (
    <div
      className={`flex flex-1 min-h-0 w-screen overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)] select-none ${
        isResizing && !sidebarCollapsed ? "cursor-col-resize" : ""
      }`}
    >
      {!sidebarCollapsed && (
        <>
          <aside
            id={sidebarId}
            style={{ width: sidebarWidth }}
            className="shrink-0 max-w-full border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-col"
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
            aria-valuenow={sidebarWidth}
            aria-valuetext={`${sidebarWidth} pixels`}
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
      <main className="flex-1 min-w-0 flex flex-col bg-[var(--bg-canvas)]">
        {stage}
      </main>
      {inspector}
    </div>
  );
}
