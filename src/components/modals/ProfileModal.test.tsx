import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ProfileModal } from "./ProfileModal";

describe("ProfileModal", () => {
  it("renders Taskbar notification badge style selector and Zahoo startup label", () => {
    const html = renderToStaticMarkup(
      <ProfileModal
        user={{
          id: "u1",
          username: "alice",
          display_name: "Alice",
          avatar_url: null,
          identity_fingerprint: "fp",
        }}
        updateStatus={{
          phase: "idle",
          current_version: "1.0.0",
          latest_version: null,
          release_notes: null,
          published_at: null,
          progress_percent: null,
          downloaded_bytes: null,
          total_bytes: null,
          error_code: null,
          error_message: null,
        }}
        use24Hour={false}
        onToggleClockFormat={() => {}}
        appZoom={100}
        onZoomIn={() => {}}
        onZoomOut={() => {}}
        onResetZoom={() => {}}
        desktopPreferences={{
          notification_privacy: "sealed",
          close_to_tray: true,
          lock_on_windows_lock: true,
          idle_lock_minutes: 15,
          notification_sound_enabled: true,
          launch_at_startup: false,
          send_read_receipts: true,
          show_typing_indicators: true,
          taskbar_badge_style: "dot",
        }}
        onUpdateDesktopPreferences={async () => {}}
        onCheckUpdate={() => {}}
        onInstallUpdate={() => {}}
        onClose={() => {}}
        onSave={async () => {}}
      />
    );
    expect(html).toContain('aria-label="Taskbar notification badge"');
    expect(html).toContain("Unread count (1–99+)");
    expect(html).toContain("Simple red dot");
    expect(html).toContain("Start Zahoo when Windows signs in");
  });

  it("renders all preference switches with .ui-switch and .ui-switch-thumb primitives", () => {
    const html = renderToStaticMarkup(
      <ProfileModal
        user={{ id: "u1", username: "alice", display_name: "Alice", avatar_url: null, identity_fingerprint: "fp" }}
        updateStatus={{
          phase: "idle", current_version: "1.0.0", latest_version: null, release_notes: null,
          published_at: null, progress_percent: null, downloaded_bytes: null, total_bytes: null,
          error_code: null, error_message: null,
        }}
        use24Hour={true}
        onToggleClockFormat={() => {}}
        sendShortcut="ctrl_enter"
        onChangeSendShortcut={() => {}}
        appZoom={100}
        onZoomIn={() => {}}
        onZoomOut={() => {}}
        onResetZoom={() => {}}
        desktopPreferences={{
          notification_privacy: "sealed", close_to_tray: true, lock_on_windows_lock: false,
          idle_lock_minutes: 15, notification_sound_enabled: true, launch_at_startup: false,
          send_read_receipts: true, show_typing_indicators: true, taskbar_badge_style: "count",
        }}
        onUpdateDesktopPreferences={async () => {}}
        onCheckUpdate={() => {}}
        onInstallUpdate={() => {}}
        onClose={() => {}}
        onSave={async () => {}}
      />
    );
    expect(html.match(/role="switch"/g)).toHaveLength(10);
    expect(html.match(/ui-switch-thumb/g)).toHaveLength(10);
    expect(html).toContain("Send with Ctrl+Enter");
  });

  it("copyTextWithFeedback sets copied state only on resolved clipboard write and swallows rejections", async () => {
    const { copyTextWithFeedback } = await import("../../lib/formatting");
    let copied = false;
    expect(
      await copyTextWithFeedback("KEY-123", () => { copied = true; }, async () => {
        throw new Error("Denied");
      })
    ).toBe(false);
    expect(copied).toBe(false);

    expect(
      await copyTextWithFeedback("KEY-123", () => { copied = true; }, async () => {})
    ).toBe(true);
    expect(copied).toBe(true);
  });

  it("renders password visibility toggles for Change Password and Recovery Key inputs in ProfileSecurityBackupSection", () => {
    const html = renderToStaticMarkup(
      <ProfileModal
        user={{ id: "u1", username: "alice", display_name: "Alice", avatar_url: null, identity_fingerprint: "fp" }}
        updateStatus={{
          phase: "idle", current_version: "1.0.0", latest_version: null, release_notes: null,
          published_at: null, progress_percent: null, downloaded_bytes: null, total_bytes: null,
          error_code: null, error_message: null,
        }}
        use24Hour={false}
        onToggleClockFormat={() => {}}
        appZoom={100}
        onZoomIn={() => {}}
        onZoomOut={() => {}}
        onResetZoom={() => {}}
        onCheckUpdate={() => {}}
        onInstallUpdate={() => {}}
        onClose={() => {}}
        onSave={async () => {}}
      />
    );
    expect(html.match(/aria-label="Show password"/g)).toHaveLength(3);
  });

  it("toggles password visibility and renders strength meter when new password is entered", async () => {
    const states: unknown[] = [];
    const memos: Array<{ deps?: unknown[]; value: unknown }> = [];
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
        useMemo: <T,>(fn: () => T, deps?: unknown[]) => {
          const idx = cursor++;
          if (!memos[idx] || !sameDeps(memos[idx].deps, deps)) memos[idx] = { deps, value: fn() };
          return memos[idx].value as T;
        },
        useRef: <T,>(init: T) => ({ current: init }),
        useEffect: () => {},
      };
    });

    const walk = (
      node: unknown,
      visit: (el: { type: unknown; props: Record<string, unknown> }) => void
    ): void => {
      if (Array.isArray(node)) {
        node.forEach((c) => walk(c, visit));
        return;
      }
      if (!node || typeof node !== "object") return;
      const el = node as { type?: unknown; props?: Record<string, unknown> };
      if (el.props) {
        visit({ type: el.type, props: el.props });
        if ("children" in el.props) walk(el.props.children, visit);
      }
    };

    try {
      const { ProfileSecurityBackupSection } = await import("./ProfileSecurityBackupSection");
      const render = () => {
        cursor = 0;
        return ProfileSecurityBackupSection({ onRecoverySavePendingChange: () => {} });
      };

      let tree = render();
      let newPwInput: { props: Record<string, unknown> } | undefined;
      const toggleButtons: Array<{ props: Record<string, unknown> }> = [];
      walk(tree, (el) => {
        if (el.type === "input" && el.props.placeholder === "New password (8+ chars)") {
          newPwInput = el;
        }
        if (el.type === "button" && el.props["aria-label"] === "Show password") {
          toggleButtons.push(el);
        }
      });
      expect(newPwInput?.props.type).toBe("password");
      expect(toggleButtons).toHaveLength(3);

      (toggleButtons[1].props.onClick as () => void)();
      (newPwInput!.props.onChange as (e: { target: { value: string } }) => void)({
        target: { value: "Correct9Horse!" },
      });
      tree = render();

      let updatedType: unknown;
      let hideCount = 0;
      let meterText = "";
      walk(tree, (el) => {
        if (el.type === "input" && el.props.placeholder === "New password (8+ chars)") {
          updatedType = el.props.type;
        }
        if (el.type === "button" && el.props["aria-label"] === "Hide password") {
          hideCount++;
        }
        if (el.type === "div" && el.props["aria-live"] === "polite") {
          meterText = JSON.stringify(el.props.children);
        }
      });
      expect(updatedType).toBe("text");
      expect(hideCount).toBe(1);
      expect(meterText).toContain("Strong");
    } finally {
      vi.doUnmock("react");
      vi.resetModules();
    }
  });
});
