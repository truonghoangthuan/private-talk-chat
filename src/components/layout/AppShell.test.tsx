import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AppShell, computeEffectiveSidebarWidth } from "./AppShell";
import { VaultInspector } from "../chat/VaultInspector";
import type { ConversationDto } from "../../lib/types";

describe("AppShell responsive layout", () => {
  it("clamps sidebar width so stage retains at least 320px while respecting MIN_SIDEBAR_WIDTH", () => {
    expect(computeEffectiveSidebarWidth(480, 720)).toBe(348);
    expect(computeEffectiveSidebarWidth(480, 1240, 558)).toBe(362);
    expect(computeEffectiveSidebarWidth(280, 440)).toBe(220);
    expect(computeEffectiveSidebarWidth(280, 1280)).toBe(280);
  });

  it("renders <main> with @container and Alabaster & Ink floating sheet styling on wide viewports", () => {
    const html = renderToStaticMarkup(
      <AppShell sidebar={<div>Sidebar</div>} stage={<div>Stage</div>} />
    );
    const mainTag = html.match(/<main[^>]*>/)?.[0] ?? "";
    expect(mainTag).toContain("@container");
    expect(mainTag).toContain("bg-[var(--bg-surface)]");
    expect(mainTag).toContain("shadow-[var(--shadow-sheet)]");
    expect(mainTag).toContain("rounded-2xl");
  });

  it("renders flush <main> without rounded-2xl and z-[45] drawer below 720px, and skips inline inspector reservation below 1240px", () => {
    const prevWindow = globalThis.window;
    try {
      (globalThis as unknown as { window: { innerWidth: number; matchMedia: (q: string) => { matches: boolean } } }).window = {
        innerWidth: 680,
        matchMedia: (q: string) => ({ matches: q.includes("719px") }),
      };
      const narrowHtml = renderToStaticMarkup(
        <AppShell sidebar={<div>Sidebar</div>} stage={<div>Stage</div>} onCloseSidebar={vi.fn()} />
      );
      const narrowMain = narrowHtml.match(/<main[^>]*>/)?.[0] ?? "";
      expect(narrowMain).not.toContain("rounded-2xl");
      expect(narrowHtml).toContain("z-[45]");

      (globalThis as unknown as { window: { innerWidth: number; matchMedia: (q: string) => { matches: boolean } } }).window = {
        innerWidth: 900,
        matchMedia: () => ({ matches: false }),
      };
      const midHtml = renderToStaticMarkup(
        <AppShell
          sidebar={<div>Sidebar</div>}
          stage={<div>Stage</div>}
          inspector={<div>Inspector</div>}
        />
      );
      const midAside = midHtml.match(/<aside[^>]*>/)?.[0] ?? "";
      expect(midAside).toContain("width:280px");
    } finally {
      (globalThis as unknown as { window: typeof prevWindow }).window = prevWindow;
    }
  });

  it("caps VaultInspector aside width with max-w-[calc(100vw-2rem)]", () => {
    const conversation: ConversationDto = {
      id: "conv-1",
      is_group: false,
      name: "Alice",
      host_id: null,
      current_epoch: 1,
      needs_rekey: false,
      channel_fingerprint: "fp-1",
      members: [],
      latest_preview: null,
      latest_timestamp: null,
      unread_count: 0,
      is_self: false,
      unread_attention_message_ids: [],
      updated_at: "2026-11-26T10:00:00Z",
    };
    const html = renderToStaticMarkup(
      <VaultInspector
        open={true}
        onClose={vi.fn()}
        conversation={conversation}
        messages={[]}
        pinnedMessages={[]}
        onlineUserIds={new Set()}
        currentUserId="me"
        onUnpinMessage={async () => {}}
        onOpenGroupDrawer={() => {}}
        onJumpToMessage={vi.fn()}
      />
    );
    const asideTag = html.match(/<aside[^>]*aria-label="Vault Inspector"[^>]*>/)?.[0] ?? "";
    expect(asideTag).toContain("max-w-[calc(100vw-2rem)]");
  });
});
