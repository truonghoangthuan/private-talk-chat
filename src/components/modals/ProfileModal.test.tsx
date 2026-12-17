import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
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
    expect(html.match(/role="switch"/g)).toHaveLength(9);
    expect(html.match(/ui-switch-thumb/g)).toHaveLength(9);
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
});
