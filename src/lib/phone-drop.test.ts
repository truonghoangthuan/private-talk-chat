import { beforeEach, describe, expect, it } from "vitest";
import {
  buildPhoneDropSidebarPreview,
  countUnreadPhoneDropItems,
  filterActivePhoneDropItems,
  getPhoneDropLastReadAt,
  isNewerIsoTimestamp,
  setPhoneDropLastReadAt,
} from "./phone-drop";
import type { PhoneDropItemDto } from "./types";

function makeItem(overrides: Partial<PhoneDropItemDto> = {}): PhoneDropItemDto {
  return {
    id: "item-1",
    sender: "phone",
    created_at: "2026-12-18T10:00:00.000Z",
    expires_at: "2026-12-19T10:00:00.000Z",
    status: "ok",
    kind: "text",
    text: "hello",
    file_name: null,
    mime_type: null,
    byte_size: null,
    media_url: null,
    width: null,
    height: null,
    ...overrides,
  };
}

describe("phone-drop helpers", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, String(v));
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
        clear: () => store.clear(),
      },
      configurable: true,
    });
  });

  it("persists lastReadAt per user in localStorage", () => {
    expect(getPhoneDropLastReadAt("user-a")).toBeNull();
    setPhoneDropLastReadAt("user-a", "2026-12-18T10:05:00.000Z");
    expect(getPhoneDropLastReadAt("user-a")).toBe("2026-12-18T10:05:00.000Z");
    expect(getPhoneDropLastReadAt("user-b")).toBeNull();
  });

  it("counts only non-expired phone items strictly newer than lastReadAt", () => {
    const nowMs = Date.parse("2026-12-18T12:00:00.000Z");
    const items: PhoneDropItemDto[] = [
      makeItem({
        id: "old-phone",
        sender: "phone",
        created_at: "2026-12-18T09:00:00.000Z",
        expires_at: "2026-12-19T09:00:00.000Z",
      }),
      makeItem({
        id: "desktop-reply",
        sender: "desktop",
        created_at: "2026-12-18T11:00:00.000Z",
        expires_at: "2026-12-19T11:00:00.000Z",
      }),
      makeItem({
        id: "new-phone",
        sender: "phone",
        created_at: "2026-12-18T11:30:00.000Z",
        expires_at: "2026-12-19T11:30:00.000Z",
      }),
      makeItem({
        id: "expired-phone",
        sender: "phone",
        created_at: "2026-12-17T11:00:00.000Z",
        expires_at: "2026-12-18T11:00:00.000Z",
      }),
    ];

    expect(countUnreadPhoneDropItems(items, null, nowMs)).toBe(2);
    expect(countUnreadPhoneDropItems(items, "2026-12-18T10:00:00.000Z", nowMs)).toBe(1);

    setPhoneDropLastReadAt("u1", "2026-12-18T11:30:00.000Z");
    expect(countUnreadPhoneDropItems(items, getPhoneDropLastReadAt("u1"), nowMs)).toBe(0);
  });

  it("filters out expired items", () => {
    const nowMs = Date.parse("2026-12-18T12:00:00.000Z");
    const items = [
      makeItem({ id: "expired", expires_at: "2026-12-18T12:00:00.000Z" }),
      makeItem({ id: "active", expires_at: "2026-12-18T12:00:01.000Z" }),
    ];
    expect(filterActivePhoneDropItems(items, nowMs).map((i) => i.id)).toEqual(["active"]);
  });

  it("formats sidebar previews", () => {
    expect(buildPhoneDropSidebarPreview(false, null)).toBe("Pair phone to start");
    expect(buildPhoneDropSidebarPreview(true, null)).toBe("No drops in the last 24h");
    expect(buildPhoneDropSidebarPreview(true, makeItem({ text: "hello world" }))).toBe("hello world");
    expect(
      buildPhoneDropSidebarPreview(
        true,
        makeItem({ kind: "image", text: null, file_name: "photo.png" })
      )
    ).toBe("Image · photo.png");
    expect(
      buildPhoneDropSidebarPreview(
        true,
        makeItem({ status: "verification_failed", kind: null, text: null })
      )
    ).toBe("Verification failed");
  });

  it("compares ISO timestamps chronologically across +00:00 and Z formats", () => {
    expect(
      isNewerIsoTimestamp("2026-12-18T10:00:00.500000+00:00", "2026-12-18T10:00:00.100Z")
    ).toBe(true);
    expect(
      isNewerIsoTimestamp("2026-12-18T10:00:00.050000+00:00", "2026-12-18T10:00:00.100Z")
    ).toBe(false);
    expect(isNewerIsoTimestamp("2026-12-18T10:00:00.000Z", null)).toBe(true);
  });
});
