// @ts-expect-error -- node:fs types not included in browser tsconfig.json
import { readFileSync } from "node:fs";
// @ts-expect-error -- node:url types not included in browser tsconfig.json
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(
  fileURLToPath(new URL("./globals.css", import.meta.url)),
  "utf8"
);

describe("globals.css Batch 1 design-system contract", () => {
  it("defines --status-alert-hover (#B91C1C) and --status-offline (#64748B) in light and dark themes and wires danger hover", () => {
    expect(css.match(/--status-alert-hover:\s*#B91C1C;/gi)).toHaveLength(2);
    expect(css.match(/--status-offline:\s*#64748B;/gi)).toHaveLength(2);
    expect(css).toMatch(
      /\.ui-btn-danger:hover:not\(:disabled\)\s*\{\s*background-color:\s*var\(--status-alert-hover\);/
    );
  });

  it("applies default padding-inline and gap to text/icon buttons without widening square icon-only buttons", () => {
    expect(css).toMatch(
      /\.ui-btn-primary,\s*\.ui-btn-secondary,\s*\.ui-btn-ghost,\s*\.ui-btn-danger\s*\{[^}]*padding-inline:\s*0\.75rem;[^}]*gap:\s*0\.375rem;/s
    );
    const iconBtnBlock = css.match(/\.ui-icon-btn\s*\{[^}]*\}/)?.[0] ?? "";
    const iconBtnSmBlock = css.match(/\.ui-icon-btn-sm\s*\{[^}]*\}/)?.[0] ?? "";
    expect(iconBtnBlock).not.toContain("padding-inline");
    expect(iconBtnSmBlock).not.toContain("padding-inline");
  });

  it("restores pointer cursor on enabled interactive controls and styles native select options", () => {
    expect(css).toMatch(/button:not\(:disabled\)[^{]*\{\s*cursor:\s*pointer;\s*\}/s);
    expect(css).toMatch(
      /select\s+option\s*\{[^}]*background-color:\s*var\(--bg-surface-elevated\);[^}]*color:\s*var\(--text-primary\);/s
    );
  });

  it("replaces clipped double outline on .ui-input with smooth focus-ring box-shadow halo", () => {
    const focusVisibleOutline = css.match(/\.ui-input:focus-visible\s*\{[^}]*\}/)?.[0] ?? "";
    expect(focusVisibleOutline).not.toContain("outline: 2px solid");
    expect(css).toMatch(
      /\.ui-input:focus,\s*\.ui-input:focus-visible\s*\{[^}]*outline:\s*none;[^}]*border-color:\s*var\(--focus-ring\);[^}]*box-shadow:\s*0 0 0 3px color-mix\(in srgb,\s*var\(--focus-ring\)\s*22%,\s*transparent\);/s
    );
  });

  it("defines .ui-switch and .ui-switch-thumb without stripping checked thumb translateX under prefers-reduced-motion", () => {
    expect(css).toMatch(/\.ui-switch\[aria-checked="true"\]\s*\.ui-switch-thumb\s*\{[^}]*translateX\(1rem\)/s);
    const reducedMotion = css.split("@media (prefers-reduced-motion: reduce)")[1] ?? "";
    expect(reducedMotion).toContain(".ui-switch");
    expect(reducedMotion).not.toMatch(/\.ui-switch-thumb[^{]*\{[^}]*transform:\s*none/s);
  });

  it("enables class-based .dark variant for Tailwind v4 utilities", () => {
    expect(css).toMatch(/@import\s+"tailwindcss";\s*@custom-variant\s+dark\s+\(&:where\(\.dark,\s*\.dark\s+\*\)\);/);
  });

  it("scopes base cursor and select option rules inside @layer base so @layer utilities wins", () => {
    expect(css).toMatch(/@layer\s+base\s*\{[\s\S]*button:not\(:disabled\)[\s\S]*select\s+option[\s\S]*\}/);
  });
});
