import { useEffect, useRef, type RefObject } from "react";

const overlayStack: symbol[] = [];
const modalTrapStack: symbol[] = [];

const FOCUSABLE_SELECTOR =
  'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

export function registerOverlayLayer(stack: symbol[], id: symbol): () => void {
  const existingIdx = stack.indexOf(id);
  if (existingIdx !== -1) {
    stack.splice(existingIdx, 1);
  }
  stack.push(id);
  return () => {
    const idx = stack.indexOf(id);
    if (idx !== -1) {
      stack.splice(idx, 1);
    }
  };
}

export function isTopmostOverlayLayer(stack: readonly symbol[], id: symbol): boolean {
  return stack.length > 0 && stack[stack.length - 1] === id;
}

export function shouldHandleOverlayEscape(event: {
  key: string;
  defaultPrevented: boolean;
  isComposing?: boolean;
}): boolean {
  return event.key === "Escape" && !event.defaultPrevented && !event.isComposing;
}

export function resolveFocusTrapNextIndex(
  total: number,
  activeIndex: number,
  shiftKey: boolean
): number {
  if (total <= 0) return -1;
  if (activeIndex === -1) return shiftKey ? total - 1 : 0;
  if (!shiftKey && activeIndex >= total - 1) return 0;
  if (shiftKey && activeIndex <= 0) return total - 1;
  return -1;
}

export interface UseEscapeLayerOptions {
  active: boolean;
  onEscape: () => void;
  blocked?: boolean;
}

export function useEscapeLayer({
  active,
  onEscape,
  blocked = false,
}: UseEscapeLayerOptions): void {
  const layerIdRef = useRef<symbol>(Symbol("escape-layer"));
  const onEscapeRef = useRef(onEscape);
  const blockedRef = useRef(blocked);
  onEscapeRef.current = onEscape;
  blockedRef.current = blocked;

  useEffect(() => {
    if (!active || typeof window === "undefined") return;
    const id = layerIdRef.current;
    const unregister = registerOverlayLayer(overlayStack, id);
    const onKeyDown = (e: KeyboardEvent) => {
      if (!shouldHandleOverlayEscape(e)) return;
      if (!isTopmostOverlayLayer(overlayStack, id)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!blockedRef.current) {
        onEscapeRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      unregister();
    };
  }, [active]);
}

export interface UseDialogFocusAndEscapeOptions {
  active?: boolean;
  onEscape: () => void;
  blocked?: boolean;
  trapFocus?: boolean;
}

export function useDialogFocusAndEscape(
  dialogRef: RefObject<HTMLElement | null>,
  { active = true, onEscape, blocked = false, trapFocus = true }: UseDialogFocusAndEscapeOptions
): void {
  useEscapeLayer({ active, onEscape, blocked });
  const trapIdRef = useRef<symbol>(Symbol("modal-trap"));

  useEffect(() => {
    if (!active || !trapFocus || typeof window === "undefined") return;
    const id = trapIdRef.current;
    const unregister = registerOverlayLayer(modalTrapStack, id);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      if (!isTopmostOverlayLayer(modalTrapStack, id)) return;
      const root = dialogRef.current;
      if (!root) return;
      const nodes = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => el.closest('[aria-hidden="true"]') === null
      );
      const activeIndex = nodes.indexOf(document.activeElement as HTMLElement);
      const nextIdx = resolveFocusTrapNextIndex(nodes.length, activeIndex, e.shiftKey);
      if (nextIdx >= 0) {
        e.preventDefault();
        nodes[nextIdx]?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      unregister();
    };
  }, [active, trapFocus, dialogRef]);
}
