import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { NavRail } from "./NavRail";

it.each([false, true])("exposes the dark theme toggle state (%s)", (darkMode) => {
  const noop = () => {};
  const markup = renderToStaticMarkup(
    <NavRail
      user={{ id: "demo", username: "demo", display_name: "Demo User", avatar_url: null, identity_fingerprint: "" }}
      totalUnread={0}
      darkMode={darkMode}
      updateStatus={{
        phase: "idle", current_version: "0.4.2", latest_version: null,
        release_notes: null, published_at: null, progress_percent: null,
        downloaded_bytes: null, total_bytes: null, error_code: null, error_message: null,
      }}
      onToggleTheme={noop}
      onOpenProfile={noop}
      onOpenShortcutsHelp={noop}
      onCheckUpdate={noop}
      onInstallUpdate={noop}
      onLogout={noop}
    />,
  );

  const button = markup.match(/<button[^>]*aria-label="Dark theme"[^>]*>/)?.[0];
  expect(button).toBeDefined();
  expect(button).toContain(`aria-pressed="${darkMode}"`);
  expect(button).toContain(`title="Switch to ${darkMode ? "light" : "dark"} theme"`);
});

it.each([
  { avatar: null, unread: 0 },
  { avatar: null, unread: 1 },
  { avatar: "/avatar.png", unread: 120 },
])("names the profile action with $unread unread messages", ({ avatar, unread }) => {
  const markup = renderToStaticMarkup(
    <NavRail
      user={{ id: "demo", username: "demo", display_name: "Demo User", avatar_url: avatar, identity_fingerprint: "" }}
      totalUnread={unread}
      darkMode={false}
      updateStatus={{
        phase: "idle", current_version: "0.4.2", latest_version: null,
        release_notes: null, published_at: null, progress_percent: null,
        downloaded_bytes: null, total_bytes: null, error_code: null, error_message: null,
      }}
      onToggleTheme={() => {}}
      onOpenProfile={() => {}}
      onOpenShortcutsHelp={() => {}}
      onCheckUpdate={() => {}}
      onInstallUpdate={() => {}}
      onLogout={() => {}}
    />,
  );

  const button = markup.match(/<button[^>]*aria-label="Open profile settings"[^>]*>/)?.[0];
  expect(button).toBeDefined();
  expect(button).toContain("focus-visible:outline-2");
  expect(button).toContain("focus-visible:outline-offset-4");
  const descriptionId = button?.match(/aria-describedby="([^"]+)"/)?.[1];
  if (unread > 0) {
    expect(descriptionId).toBeDefined();
    expect(markup).toContain(`id="${descriptionId}">${unread} unread ${unread === 1 ? "message" : "messages"}</span>`);
  } else {
    expect(descriptionId).toBeUndefined();
  }
});
