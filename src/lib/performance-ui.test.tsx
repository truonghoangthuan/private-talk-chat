import { describe, expect, it, vi } from "vitest";

describe("US3 startup, focus-loss deduplication, and hydrated session flows", () => {
  it("deduplicates simultaneous blur + visibilitychange + window:focus_changed on true -> false edge", async () => {
    const { nextFocusTransition } = await import("./window-focus");

    const wasFocusedRef = { current: true };
    let spoilerResetVersion = 0;

    for (const nextFocus of [false, false, false]) {
      const edge = nextFocusTransition(wasFocusedRef.current, nextFocus);
      wasFocusedRef.current = nextFocus;
      if (edge.shouldResetSpoilers) spoilerResetVersion += 1;
    }
    expect(spoilerResetVersion).toBe(1);

    const regain = nextFocusTransition(wasFocusedRef.current, true);
    wasFocusedRef.current = true;
    expect(regain.shouldResetSpoilers).toBe(false);

    const secondBlur = nextFocusTransition(wasFocusedRef.current, false);
    expect(secondBlur.shouldResetSpoilers).toBe(true);
  });

  it("exposes applyHydratedSessionRestore and tauriClient.onSessionProfileUpdated", async () => {
    const { applyHydratedSessionRestore } = await import("./window-focus");
    const { tauriClient } = await import("./tauri-client");

    expect(typeof tauriClient.onSessionProfileUpdated).toBe("function");

    const restoreSpy = vi.spyOn(tauriClient, "authRestoreSession");
    const calls: string[] = [];
    applyHydratedSessionRestore(
      {
        status: "unlocked",
        profile: {
          id: "u1",
          username: "alice",
          display_name: "Alice",
          avatar_url: null,
          identity_fingerprint: "fp",
        },
        locked_username: null,
        locked_display_name: null,
        muted_conversation_ids: ["c1"],
        conversation_alert_modes: { c1: "muted" },
        my_availability: "available",
        my_status_note: null,
        my_status_expires_at: null,
        archived_conversation_ids: ["c2"],
        timed_mutes: {},
        bookmarked_message_ids: ["m1"],
        contact_nicknames: { u2: "Bobbie" },
        quick_send_emojis: { c1: "🔥" },
        quick_reaction_emojis: ["👍"],
      },
      {
        setUser: () => calls.push("setUser"),
        setContactNicknames: () => calls.push("setContactNicknames"),
        setQuickSendEmojis: () => calls.push("setQuickSendEmojis"),
        setQuickReactionEmojis: () => calls.push("setQuickReactionEmojis"),
        setBookmarkedMessageIds: () => calls.push("setBookmarkedMessageIds"),
        setArchivedConversationIds: () => calls.push("setArchivedConversationIds"),
        setTimedMutes: () => calls.push("setTimedMutes"),
        hydrateAlertModes: () => calls.push("hydrateAlertModes"),
      }
    );

    expect(restoreSpy).not.toHaveBeenCalled();
    expect(calls).toContain("setUser");
    expect(calls).toContain("hydrateAlertModes");
    vi.restoreAllMocks();
  });

  it("pauses animations via [data-window-blurred='true'] rules in globals.css", async () => {
    const fsSpec = "node:fs";
    const pathSpec = "node:path";
    const fs = (await import(/* @vite-ignore */ fsSpec)) as {
      readFileSync: (p: string, enc: string) => string;
    };
    const path = (await import(/* @vite-ignore */ pathSpec)) as {
      resolve: (...parts: string[]) => string;
    };
    const cwd = (globalThis as { process?: { cwd: () => string } }).process?.cwd() ?? ".";
    const globalsCss = fs.readFileSync(path.resolve(cwd, "src/styles/globals.css"), "utf8");
    expect(globalsCss).toContain('data-window-blurred="true"');
    expect(globalsCss).toContain("animation-play-state: paused !important");
  });

  it("rejects non-local URLs in probeVideoDimensionsFromUrl and parses ReadReceiptsBatchPayload with receipts field", async () => {
    const { probeVideoDimensionsFromUrl } = await import("./composer");
    expect(await probeVideoDimensionsFromUrl("https://evil.example/video.mp4")).toBeNull();

    const payload: import("./types").ReadReceiptsBatchPayload = {
      conversation_id: "c1",
      receipts: [{ message_id: "m1", seen_by: [] }],
    };
    expect(payload.receipts).toHaveLength(1);
  });

  it("enforces US3 readable typography floor, edit-vs-reading size parity, tabular-nums counters, and rem text-zoom scaling", async () => {
    const fsSpec = "node:fs";
    const pathSpec = "node:path";
    const fs = (await import(/* @vite-ignore */ fsSpec)) as {
      readFileSync: (p: string, enc: string) => string;
      readdirSync: (p: string, opts: { withFileTypes: boolean }) => {
        name: string;
        isDirectory: () => boolean;
      }[];
    };
    const path = (await import(/* @vite-ignore */ pathSpec)) as {
      resolve: (...parts: string[]) => string;
      join: (...parts: string[]) => string;
    };
    const cwd = (globalThis as { process?: { cwd: () => string } }).process?.cwd() ?? ".";
    const bubbleSrc = fs.readFileSync(path.resolve(cwd, "src/components/chat/MessageBubble.tsx"), "utf8");
    expect(bubbleSrc).toContain("text-sm leading-[1.5]");
    expect(bubbleSrc).not.toContain('text-xs leading-[1.4]');
    expect(bubbleSrc).toContain("tabular-nums");

    const sidebarSrc = fs.readFileSync(path.resolve(cwd, "src/components/layout/Sidebar.tsx"), "utf8");
    expect(sidebarSrc).toContain("text-[0.84375rem] leading-5 font-semibold");
    expect(sidebarSrc).toContain("text-xs");
    expect(sidebarSrc).toContain("tabular-nums");

    const collectTsx = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...collectTsx(full));
        else if (entry.name.endsWith(".tsx") && !entry.name.endsWith(".test.tsx")) out.push(full);
      }
      return out;
    };

    const componentFiles = collectTsx(path.resolve(cwd, "src/components"));
    const legacySub12Violations: string[] = [];
    for (const filePath of componentFiles) {
      const content = fs.readFileSync(filePath, "utf8");
      if (/text-\[(?:9|10|11)px\]/.test(content)) {
        legacySub12Violations.push(filePath);
      }
    }
    expect(legacySub12Violations).toEqual([]);
  });
});
