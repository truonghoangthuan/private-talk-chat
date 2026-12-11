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
});
