import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MessageSearchBar } from "./MessageSearchBar";

it("exposes a named search landmark for conversation messages", () => {
  const markup = renderToStaticMarkup(
    <MessageSearchBar messages={[]} onJumpToMessage={() => {}} onClose={() => {}} />
  );
  expect(markup).toMatch(/^<div\b(?=[^>]*\brole="search")(?=[^>]*\baria-label="Conversation messages")/);
});

it("explicitly names the icon-only navigation and close buttons", () => {
  const markup = renderToStaticMarkup(
    <MessageSearchBar messages={[]} onJumpToMessage={() => {}} onClose={() => {}} />
  );
  for (const label of ["Previous match", "Next match", "Close search"]) {
    const button = markup.match(new RegExp(`<button[^>]+title="${label}"[^>]*>`))?.[0];
    expect(button, label).toContain(`aria-label="${label}"`);
  }
});

it("provides a visible keyboard focus outline on the search field", () => {
  const markup = renderToStaticMarkup(
    <MessageSearchBar messages={[]} onJumpToMessage={() => {}} onClose={() => {}} />
  );
  expect(markup.match(/<input[^>]+class="([^"]+)"/)?.[1]?.split(" "))
    .toContain("focus-visible:outline-2");
});

it("provides a visible keyboard focus outline on the search buttons", () => {
  const markup = renderToStaticMarkup(
    <MessageSearchBar messages={[]} onJumpToMessage={() => {}} onClose={() => {}} />
  );
  for (const title of ["Previous match", "Next match", "Close search"]) {
    const button = markup.match(new RegExp(`<button[^>]+title="${title}"[^>]*>`))?.[0];
    expect(button, title).toContain("focus-visible:outline-2");
  }
});

it("shows the loaded-history scope and describes the search input with it", () => {
  const markup = renderToStaticMarkup(
    <MessageSearchBar messages={[]} onJumpToMessage={() => {}} onClose={() => {}} />
  );
  const descriptionId = markup.match(/<input[^>]+aria-describedby="([^"]+)"/)?.[1];

  expect(descriptionId).toBeTruthy();
  expect(markup).toContain(`id="${descriptionId}"`);
  expect(markup).toMatch(/>Search only covers loaded messages\.<\/p>/);
});

it("renders quick filter chips and optional member picker when conversationId is provided", () => {
  const markup = renderToStaticMarkup(
    <MessageSearchBar
      conversationId="conv-1"
      messages={[]}
      members={[
        {
          user_id: "u1",
          username: "alice",
          display_name: "Alice",
          avatar_url: null,
          is_online: true,
          availability: "available",
          status_note: null,
          is_host: true,
          joined_at: "2026-12-01T00:00:00Z",
        },
      ]}
      currentUserId="u1"
      contactNicknames={{}}
      onJumpToMessage={() => {}}
      onClose={() => {}}
    />
  );
  expect(markup).toContain("File");
  expect(markup).toContain("Media");
  expect(markup).toContain("Link");
  expect(markup).toContain("From");
  expect(markup).toContain("Date");
});

it("forwards only freeText to onQueryChange helper", async () => {
  const { extractFreeTextForHighlight } = await import("../../lib/search-filters");
  expect(extractFreeTextForHighlight('from:@alice has:file release notes')).toBe("release notes");
  expect(extractFreeTextForHighlight('has:link after:2026-12-01')).toBe("");
});
