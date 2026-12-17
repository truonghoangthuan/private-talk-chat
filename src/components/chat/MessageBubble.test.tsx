import { afterEach, describe, expect, it, vi } from "vitest";

describe("MessageBubble reaction picker Escape layering", () => {
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("react");
    vi.doUnmock("react-dom");
  });

  it("closes only the reaction picker on Escape without dismissing an underlying useEscapeLayer", async () => {
    const states: unknown[] = [];
    const refs: Array<{ current: unknown }> = [];
    const memos: Array<{ deps?: unknown[]; value: unknown }> = [];
    const effects: Array<{
      deps?: unknown[];
      fn?: () => void | (() => void);
      cleanup?: () => void;
    }> = [];
    let cursor = 0;
    const sameDeps = (a?: unknown[], b?: unknown[]) =>
      Boolean(a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i])));

    vi.resetModules();
    vi.doMock("react", async () => {
      const actual = await vi.importActual<typeof import("react")>("react");
      return {
        ...actual,
        useState: <T,>(init: T | (() => T)) => {
          const idx = cursor++;
          if (!(idx in states)) states[idx] = typeof init === "function" ? (init as () => T)() : init;
          return [
            states[idx] as T,
            (next: T | ((prev: T) => T)) => {
              states[idx] = typeof next === "function" ? (next as (p: T) => T)(states[idx] as T) : next;
            },
          ] as const;
        },
        useRef: <T,>(init: T) => {
          const idx = cursor++;
          if (!(idx in refs)) refs[idx] = { current: init };
          return refs[idx] as { current: T };
        },
        useMemo: <T,>(fn: () => T, deps?: unknown[]) => {
          const idx = cursor++;
          if (!memos[idx] || !sameDeps(memos[idx].deps, deps)) memos[idx] = { deps, value: fn() };
          return memos[idx].value as T;
        },
        useLayoutEffect: () => {},
        useEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
          const idx = cursor++;
          const prev = effects[idx];
          if (!prev || !sameDeps(prev.deps, deps)) effects[idx] = { ...prev, deps, fn };
        },
      };
    });
    vi.doMock("react-dom", async () => {
      const actual = await vi.importActual<typeof import("react-dom")>("react-dom");
      return {
        ...actual,
        createPortal: (node: unknown) => node,
      };
    });

    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevDocument = (globalThis as { document?: unknown }).document;
    const winListeners = new Map<string, Array<(e?: unknown) => void>>();
    (globalThis as Record<string, unknown>).window = {
      addEventListener: (ev: string, fn: (e?: unknown) => void) => {
        winListeners.set(ev, [...(winListeners.get(ev) ?? []), fn]);
      },
      removeEventListener: (ev: string, fn: (e?: unknown) => void) => {
        winListeners.set(ev, (winListeners.get(ev) ?? []).filter((f) => f !== fn));
      },
    };
    (globalThis as Record<string, unknown>).document = {
      addEventListener: () => {},
      removeEventListener: () => {},
    };

    const walk = (
      node: unknown,
      visit: (el: { type: unknown; props: Record<string, unknown> }) => void
    ): void => {
      if (Array.isArray(node)) {
        node.forEach((child) => walk(child, visit));
        return;
      }
      if (!node || typeof node !== "object") return;
      const el = node as { type?: unknown; props?: Record<string, unknown> };
      if (el.props) {
        visit({ type: el.type, props: el.props });
        walk(el.props.children, visit);
      }
    };
    const flushEffects = () => {
      for (const eff of effects) {
        if (eff?.fn) {
          const fn = eff.fn;
          eff.fn = undefined;
          eff.cleanup?.();
          eff.cleanup = fn() || undefined;
        }
      }
    };

    try {
      const { useEscapeLayer } = await import("../../hooks/useDialogFocusAndEscape");
      const { MessageBubble } = await import("./MessageBubble");
      const BubbleFn = (MessageBubble as unknown as { type: (props: unknown) => unknown }).type;
      const inspectorEscape = vi.fn();

      const render = (isOwnFlag = false) => {
        cursor = 0;
        useEscapeLayer({ active: true, onEscape: inspectorEscape });
        return BubbleFn({
          message: {
            id: "m1",
            conversation_id: "c1",
            sender_id: isOwnFlag ? "u1" : "u2",
            sender_username: "alice",
            sender_display_name: "Alice",
            sender_avatar_url: null,
            text: "Hello",
            status: "verified",
            created_at: "2026-01-01T00:00:00Z",
            is_removed: false,
            reactions: [],
            seen_by: [],
          },
          isOwn: isOwnFlag,
          onReply: () => {},
          onToggleReaction: () => {},
          onPin: () => {},
          onEdit: async () => {},
          onRemove: () => {},
        });
      };

      let tree = render();
      flushEffects();
      let reactBtn: { props: Record<string, unknown> } | undefined;
      walk(tree, (el) => {
        if (el.type === "button" && el.props["aria-label"] === "Add reaction") {
          reactBtn = el;
        }
      });
      expect(reactBtn).toBeDefined();

      (reactBtn!.props.onClick as () => void)();
      tree = render();
      flushEffects();

      const event = {
        key: "Escape",
        defaultPrevented: false,
        isComposing: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation: () => {},
      };
      for (const fn of [...(winListeners.get("keydown") ?? [])]) {
        fn(event);
      }
      expect(inspectorEscape).not.toHaveBeenCalled();

      // Open inline edit and verify width-mirroring container up to max-w-lg.
      tree = render(true);
      let editBtn: { props: Record<string, unknown> } | undefined;
      walk(tree, (el) => {
        if (el.type === "button" && el.props["aria-label"] === "Edit message") {
          editBtn = el;
        }
      });
      expect(editBtn).toBeDefined();
      (editBtn!.props.onClick as () => void)();
      tree = render(true);
      let mirrorFound = false;
      let textareaHasMinW0 = false;
      let wrapperHasMaxWLg = false;
      walk(tree, (el) => {
        if (
          el.type === "div" &&
          typeof el.props.className === "string" &&
          el.props.className.includes("min-w-[220px]") &&
          el.props.className.includes("max-w-lg")
        ) {
          wrapperHasMaxWLg = true;
        }
        if (
          el.type === "div" &&
          el.props["aria-hidden"] === "true" &&
          typeof el.props.className === "string" &&
          el.props.className.includes("invisible") &&
          el.props.className.includes("whitespace-pre-wrap")
        ) {
          mirrorFound = true;
        }
        if (
          el.type === "textarea" &&
          typeof el.props.className === "string" &&
          el.props.className.includes("min-w-0")
        ) {
          textareaHasMinW0 = true;
        }
      });
      expect(wrapperHasMaxWLg).toBe(true);
      expect(mirrorFound).toBe(true);
      expect(textareaHasMinW0).toBe(true);
    } finally {
      effects.forEach((e) => e?.cleanup?.());
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
    }
  }, 15000);
});
