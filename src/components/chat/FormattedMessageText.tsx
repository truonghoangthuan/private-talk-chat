import { useMemo, useState } from "react";
import { Check, Copy } from "lucide-react";
import { isJumboEmojiMessage, parseMessageBlocks } from "../../lib/formatting";
import {
  splitMessageTextIntoFormatSegments,
  splitMessageTextIntoLinkSegments,
  splitTextForSearchHighlight,
} from "../../lib/ui-polish";

function CodeBlock({
  language,
  code,
  isOwn,
}: {
  language: string | null;
  code: string;
  isOwn: boolean;
}) {
  const [copied, setCopied] = useState(false);

  return (
    <div
      data-no-dblclick-reply="true"
      className={`my-1.5 rounded-xl overflow-hidden border text-xs ${
        isOwn
          ? "border-white/20 bg-black/30"
          : "border-[var(--border-hairline)] bg-[var(--bg-canvas)]"
      }`}
    >
      <div
        className={`flex items-center justify-between px-2.5 py-1 border-b text-[10px] font-mono ${
          isOwn
            ? "border-white/15 bg-black/20 text-white/80"
            : "border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
        }`}
      >
        <span>{language || "code"}</span>
        <button
          type="button"
          onClick={async (e) => {
            e.stopPropagation();
            try {
              await navigator.clipboard.writeText(code);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            } catch {
              // Clipboard unavailable.
            }
          }}
          className="inline-flex items-center gap-1 hover:opacity-80"
        >
          {copied ? (
            <>
              <Check className="w-3 h-3 text-[#10B981]" />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="p-2.5 overflow-x-auto font-mono text-[11px] leading-[1.45] select-text">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function InlineFormattedLine({
  text,
  searchQuery,
  isOwn,
}: {
  text: string;
  searchQuery: string;
  isOwn: boolean;
}) {
  const segments = useMemo(
    () =>
      splitMessageTextIntoLinkSegments(text).map((segment) => {
        if (segment.isLink) {
          return { kind: "link" as const, text: segment.text };
        }
        return {
          kind: "text" as const,
          formatSegments: splitMessageTextIntoFormatSegments(segment.text).map((fseg) => ({
            ...fseg,
            highlighted: splitTextForSearchHighlight(fseg.text, searchQuery),
          })),
        };
      }),
    [text, searchQuery]
  );

  return (
    <>
      {segments.map((segment, i) =>
        segment.kind === "link" ? (
          <a
            key={i}
            href={segment.text}
            target="_blank"
            rel="noopener noreferrer"
            data-no-dblclick-reply="true"
            onClick={(e) => e.stopPropagation()}
            className={`underline underline-offset-2 [overflow-wrap:break-word] ${
              isOwn ? "text-white hover:text-white/80" : "text-[var(--accent-text)] hover:opacity-80"
            }`}
          >
            {segment.text}
          </a>
        ) : (
          <span key={i}>
            {segment.formatSegments.map((fseg, k) => {
              const highlighted = fseg.highlighted.map((hseg, j) =>
                hseg.isMatch ? (
                  <mark key={j} className="rounded-sm px-0.5 bg-[#F59E0B] text-[#1A1A1A]">
                    {hseg.text}
                  </mark>
                ) : (
                  <span key={j}>{hseg.text}</span>
                )
              );
              const formatClassName = [
                fseg.bold && "font-semibold",
                fseg.italic && "italic",
                fseg.strikethrough && "line-through",
                fseg.code &&
                  `font-mono text-[0.85em] px-1 py-0.5 rounded ${
                    isOwn ? "bg-black/20" : "bg-[var(--bg-canvas)]"
                  }`,
              ]
                .filter(Boolean)
                .join(" ");
              return (
                <span key={k} className={formatClassName || undefined}>
                  {highlighted}
                </span>
              );
            })}
          </span>
        )
      )}
    </>
  );
}

export function FormattedMessageText({
  text,
  searchQuery = "",
  isOwn = false,
  jumbo = false,
}: {
  text: string;
  searchQuery?: string;
  isOwn?: boolean;
  jumbo?: boolean;
}) {
  const isJumbo = useMemo(() => jumbo && isJumboEmojiMessage(text), [jumbo, text]);
  const blocks = useMemo(() => (isJumbo ? [] : parseMessageBlocks(text)), [isJumbo, text]);

  if (isJumbo) {
    return (
      <div className="text-[2.25rem] leading-[1.2] tracking-wide select-text py-0.5">
        {text.trim()}
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      {blocks.map((block, idx) => {
        if (block.type === "code_block") {
          return <CodeBlock key={idx} language={block.language} code={block.code} isOwn={isOwn} />;
        }
        if (block.type === "blockquote") {
          return (
            <blockquote
              key={idx}
              className={`pl-2.5 border-l-2 whitespace-pre-wrap break-words select-text ${
                isOwn
                  ? "border-white/60 text-white/90"
                  : "border-[var(--accent-primary)] text-[var(--text-muted)]"
              }`}
            >
              <InlineFormattedLine text={block.text} searchQuery={searchQuery} isOwn={isOwn} />
            </blockquote>
          );
        }
        return (
          <p key={idx} className="whitespace-pre-wrap break-words select-text">
            <InlineFormattedLine text={block.text} searchQuery={searchQuery} isOwn={isOwn} />
          </p>
        );
      })}
    </div>
  );
}
