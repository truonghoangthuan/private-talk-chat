import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PhoneDropConversationView } from "./PhoneDropConversationView";
import type { PhoneDropItemDto, PhoneDropStatusDto } from "../../lib/types";

const PAIRED_STATUS: PhoneDropStatusDto = {
  paired: true,
  channel_id: "ch-1",
  drop_base_url: "https://drop.example.com/",
  created_at: "2026-12-18T10:00:00.000Z",
};

const UNPAIRED_STATUS: PhoneDropStatusDto = {
  paired: false,
  channel_id: null,
  drop_base_url: null,
  created_at: null,
};

describe("PhoneDropConversationView", () => {
  it("renders unpaired setup view with Pair Phone button", () => {
    const html = renderToStaticMarkup(
      <PhoneDropConversationView
        status={UNPAIRED_STATUS}
        items={[]}
        onOpenPairingModal={() => {}}
        onSendText={async () => {}}
        onSendImage={async () => {}}
        onCopyImage={async () => {}}
        onSaveImage={async () => {}}
        onDeleteItem={async () => {}}
      />
    );
    expect(html).toContain("Phone Drop");
    expect(html).toContain("Pair Phone");
    expect(html).toContain("Not paired");
  });

  it("renders two-way text & image bubbles and fail-closed warning without leaking", () => {
    const items: PhoneDropItemDto[] = [
      {
        id: "p1",
        sender: "phone",
        created_at: "2026-12-18T10:00:00.000Z",
        expires_at: "2026-12-19T10:00:00.000Z",
        status: "ok",
        kind: "text",
        text: "from phone",
        file_name: null,
        mime_type: null,
        byte_size: null,
        media_url: null,
        width: null,
        height: null,
      },
      {
        id: "d1",
        sender: "desktop",
        created_at: "2026-12-18T10:01:00.000Z",
        expires_at: "2026-12-19T10:01:00.000Z",
        status: "ok",
        kind: "image",
        text: null,
        file_name: "snap.png",
        mime_type: "image/png",
        byte_size: 1234,
        media_url: "http://privatetalk-media.localhost/phone-drop/ch-1/d1",
        width: 100,
        height: 100,
      },
      {
        id: "bad1",
        sender: "phone",
        created_at: "2026-12-18T10:02:00.000Z",
        expires_at: "2026-12-19T10:02:00.000Z",
        status: "verification_failed",
        kind: null,
        text: null,
        file_name: null,
        mime_type: null,
        byte_size: null,
        media_url: null,
        width: null,
        height: null,
      },
    ];

    const html = renderToStaticMarkup(
      <PhoneDropConversationView
        status={PAIRED_STATUS}
        items={items}
        onOpenPairingModal={() => {}}
        onSendText={async () => {}}
        onSendImage={async () => {}}
        onCopyImage={async () => {}}
        onSaveImage={async () => {}}
        onDeleteItem={async () => {}}
      />
    );

    expect(html).toContain("from phone");
    expect(html).toContain("http://privatetalk-media.localhost/phone-drop/ch-1/d1");
    expect(html).toContain("Copy");
    expect(html).toContain("Save");
    expect(html).toContain("Delete");
    expect(html).toContain("Verification failed");
    expect(html).toContain("justify-start");
    expect(html).toContain("justify-end");
  });
});
