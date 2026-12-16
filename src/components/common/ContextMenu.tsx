import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
  ariaLabel?: string;
}

export function clampFloatingTopBelowTitlebar(
  rawTop: number,
  overlayHeight: number,
  viewportHeight: number,
  rootFontSizePx = 16,
  pad = 8
): number {
  const minTop = Math.round(rootFontSizePx * 2) + pad;
  const maxTop = Math.max(minTop, viewportHeight - overlayHeight - pad);
  return Math.max(minTop, Math.min(rawTop, maxTop));
}

export function ContextMenu({
  x,
  y,
  items,
  onClose,
  ariaLabel = "Context menu",
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el || typeof window === "undefined") return;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    const clampedLeft = Math.max(
      pad,
      Math.min(x, window.innerWidth - rect.width - pad)
    );
    const rootFontSizePx =
      parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 16;
    const clampedTop = clampFloatingTopBelowTitlebar(
      y,
      rect.height,
      window.innerHeight,
      rootFontSizePx,
      pad
    );
    setPos({ left: clampedLeft, top: clampedTop });
  }, [x, y, items.length]);

  useEffect(() => {
    const el = menuRef.current;
    const firstEnabled = el?.querySelector<HTMLButtonElement>(
      'button[role="menuitem"]:not(:disabled)'
    );
    firstEnabled?.focus();

    const onMouseDown = (e: MouseEvent) => {
      if (el && !el.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (!el) return;
      const buttons = Array.from(
        el.querySelectorAll<HTMLButtonElement>(
          'button[role="menuitem"]:not(:disabled)'
        )
      );
      if (buttons.length === 0) return;
      const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === "ArrowDown") {
        e.preventDefault();
        buttons[(idx + 1) % buttons.length]?.focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        buttons[(idx - 1 + buttons.length) % buttons.length]?.focus();
      } else if (e.key === "Home") {
        e.preventDefault();
        buttons[0]?.focus();
      } else if (e.key === "End") {
        e.preventDefault();
        buttons[buttons.length - 1]?.focus();
      }
    };

    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel}
      style={{ left: pos.left, top: pos.top }}
      className="fixed z-50 min-w-44 rounded-xl border border-[var(--border-elevated)] bg-[var(--bg-surface-elevated)] p-1 shadow-[var(--shadow-elevated)] animate-scale-in"
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          disabled={item.disabled}
          onClick={() => {
            onClose();
            item.onSelect();
          }}
          className={`ui-focus-ring-inset w-full min-h-8 flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium text-left transition-colors disabled:opacity-40 ${
            item.danger
              ? "text-[var(--status-alert-text)] hover:bg-[var(--status-alert)]/10 focus-visible:bg-[var(--status-alert)]/10"
              : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)]"
          }`}
        >
          {item.icon && <span className="shrink-0">{item.icon}</span>}
          <span className="truncate">{item.label}</span>
        </button>
      ))}
    </div>,
    document.body
  );
}
