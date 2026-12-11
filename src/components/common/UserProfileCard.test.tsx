import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  computeProfileCardPosition,
  UserProfileCard,
  type AnchorRectLike,
} from "./UserProfileCard";

const sampleAnchor: AnchorRectLike = {
  top: 120,
  right: 90,
  bottom: 156,
  left: 54,
  width: 36,
  height: 36,
};

describe("UserProfileCard", () => {
  it("renders avatar image, display name, and @username for another user", () => {
    const html = renderToStaticMarkup(
      <UserProfileCard
        user={{
          userId: "u2",
          username: "bob",
          displayName: "Bob Builder",
          avatarUrl: "http://privatetalk-media.localhost/avatar/u2/a.png",
        }}
        currentUserId="u1"
        anchorRect={sampleAnchor}
        onClose={() => {}}
      />
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain("Bob Builder");
    expect(html).toContain("@bob");
    expect(html).toContain("http://privatetalk-media.localhost/avatar/u2/a.png");
  });

  it("renders uppercase initials fallback when avatarUrl is null", () => {
    const html = renderToStaticMarkup(
      <UserProfileCard
        user={{
          userId: "u2",
          username: "carol",
          displayName: "Carol Danvers",
          avatarUrl: null,
        }}
        currentUserId="u1"
        anchorRect={sampleAnchor}
        onClose={() => {}}
      />
    );
    expect(html).toContain(">CD<");
    expect(html).toContain("Carol Danvers");
    expect(html).toContain("@carol");
  });

  it("never renders when target user is currentUserId", () => {
    const html = renderToStaticMarkup(
      <UserProfileCard
        user={{
          userId: "u1",
          username: "alice",
          displayName: "Alice",
          avatarUrl: null,
        }}
        currentUserId="u1"
        anchorRect={sampleAnchor}
        onClose={() => {}}
      />
    );
    expect(html).toBe("");
  });

  it("clamps card coordinates inside viewport bounds with 12px margin", () => {
    // Near bottom-right corner -> flips left of anchor and clamps top
    const pos = computeProfileCardPosition(
      { top: 760, right: 1190, bottom: 790, left: 1150, width: 40, height: 30 },
      1200,
      800
    );
    expect(pos.left).toBeLessThanOrEqual(1200 - 240 - 12);
    expect(pos.left).toBeGreaterThanOrEqual(12);
    expect(pos.top).toBeLessThanOrEqual(800 - 88 - 12);
    expect(pos.top).toBeGreaterThanOrEqual(12);

    // Near top-left edge -> stays >= 12px
    const topLeft = computeProfileCardPosition(
      { top: 0, right: 20, bottom: 20, left: 0, width: 20, height: 20 },
      1200,
      800
    );
    expect(topLeft.left).toBeGreaterThanOrEqual(12);
    expect(topLeft.top).toBeGreaterThanOrEqual(12);
  });
});
