import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PhoneDropModal } from "./PhoneDropModal";

describe("PhoneDropModal", () => {
  it("renders unpaired state with dropBaseUrl input and Create Pairing Link button", () => {
    const html = renderToStaticMarkup(
      <PhoneDropModal
        status={{ paired: false, channel_id: null, drop_base_url: null, created_at: null }}
        onPairCreate={vi.fn()}
        onUnpair={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(html).toContain("Drop Page URL");
    expect(html).toContain("Create Pairing Link");
    expect(html).not.toContain("Unpair Phone");
  });

  it("renders paired state with Unpair Phone button and initial pairing link when provided", () => {
    const html = renderToStaticMarkup(
      <PhoneDropModal
        status={{
          paired: true,
          channel_id: "ch-1",
          drop_base_url: "https://drop.example.com/",
          created_at: "2026-12-17T00:00:00Z",
        }}
        initialPairingUrl="https://drop.example.com/#abc.def.ghi.jkl.mno"
        onPairCreate={vi.fn()}
        onUnpair={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(html).toContain("Unpair Phone");
    expect(html).toContain("https://drop.example.com/#abc.def.ghi.jkl.mno");
    expect(html).toContain("Copy Link");
  });
});
