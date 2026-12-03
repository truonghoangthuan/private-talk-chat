import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ContactNicknameModal } from "./ContactNicknameModal";

describe("ContactNicknameModal", () => {
  it("counts Unicode scalar characters rather than UTF-16 code units against the 64-character limit", () => {
    const fortyEmojis = "😀".repeat(40);
    expect(fortyEmojis.length).toBe(80);
    const validHtml = renderToStaticMarkup(
      <ContactNicknameModal
        targetUserId="u2"
        originalDisplayName="Bob"
        username="bob"
        currentNickname={fortyEmojis}
        onSave={async () => {}}
        onClose={() => {}}
      />
    );
    expect(validHtml).toContain("40/64");
    expect(validHtml).not.toContain('type="submit" disabled=""');

    const sixtyFiveEmojis = "😀".repeat(65);
    const overLimitHtml = renderToStaticMarkup(
      <ContactNicknameModal
        targetUserId="u2"
        originalDisplayName="Bob"
        username="bob"
        currentNickname={sixtyFiveEmojis}
        onSave={async () => {}}
        onClose={() => {}}
      />
    );
    expect(overLimitHtml).toContain("65/64");
    expect(overLimitHtml).toContain('type="submit" disabled=""');
  });
});
