import { describe, expect, it } from "vitest";
import { parseMessageBlocks } from "./formatting";
import {
  splitMessageTextIntoFormatSegments,
  splitTextForSearchHighlight,
} from "./ui-polish";

describe("parseMessageBlocks", () => {
  it("parses fenced code blocks with language tag and preserved indentation", () => {
    const input = "Here is code:\n```rust\nfn main() {\n    println!(\"hi\");\n}\n```\nDone.";
    expect(parseMessageBlocks(input)).toEqual([
      { type: "paragraph", text: "Here is code:" },
      {
        type: "code_block",
        language: "rust",
        code: "fn main() {\n    println!(\"hi\");\n}",
      },
      { type: "paragraph", text: "Done." },
    ]);
  });

  it("falls back safely on unclosed code fences", () => {
    const input = "```ts\nconst x = 1;";
    expect(parseMessageBlocks(input)).toEqual([
      { type: "paragraph", text: "```ts\nconst x = 1;" },
    ]);
  });

  it("parses consecutive > blockquote lines", () => {
    const input = "> line one\n> line two\nnormal line";
    expect(parseMessageBlocks(input)).toEqual([
      { type: "blockquote", text: "line one\nline two" },
      { type: "paragraph", text: "normal line" },
    ]);
  });

  it("preserves inline formatting and search highlighting inside parsed blockquotes", () => {
    const blocks = parseMessageBlocks("> check **urgent** `token`");
    expect(blocks).toEqual([{ type: "blockquote", text: "check **urgent** `token`" }]);
    const first = blocks[0];
    if (first.type !== "blockquote") throw new Error("expected blockquote");
    const fmt = splitMessageTextIntoFormatSegments(first.text);
    expect(fmt.some((s) => s.bold && s.text === "urgent")).toBe(true);
    expect(fmt.some((s) => s.code && s.text === "token")).toBe(true);
    const hl = splitTextForSearchHighlight(fmt[1].text, "urg");
    expect(hl).toEqual([
      { text: "urg", isMatch: true },
      { text: "ent", isMatch: false },
    ]);
  });
});
