import { describe, expect, it } from "vitest";
import { NOTIFICATION_CHIME_VOLUME } from "./sound";

describe("notification chime volume", () => {
  it("uses a strong audible volume level", () => {
    expect(NOTIFICATION_CHIME_VOLUME).toBeGreaterThanOrEqual(0.8);
    expect(NOTIFICATION_CHIME_VOLUME).toBeLessThanOrEqual(1.0);
  });
});
