import { Bold, Code, EyeOff, Italic, Quote, SquareCode, Strikethrough } from "lucide-react";
import type { ComposerFormatStyle } from "../../lib/ui-polish";

interface ComposerFormattingToolbarProps {
  onApplyFormat: (style: ComposerFormatStyle) => void;
}

export function ComposerFormattingToolbar({ onApplyFormat }: ComposerFormattingToolbarProps) {
  return (
        <div
          className="mb-1.5 flex items-center gap-1 text-[var(--text-muted)]"
          role="toolbar"
          aria-label="Message formatting"
        >
          {(
            [
              { style: "bold", label: "Bold", title: "Bold (Ctrl+B)", Icon: Bold },
              { style: "italic", label: "Italic", title: "Italic (Ctrl+I)", Icon: Italic },
              {
                style: "strikethrough",
                label: "Strikethrough",
                title: "Strikethrough (Ctrl+Shift+X)",
                Icon: Strikethrough,
              },
              {
                style: "spoiler",
                label: "Spoiler",
                title: "Spoiler (||text||)",
                Icon: EyeOff,
              },
              {
                style: "inline_code",
                label: "Inline Code",
                title: "Inline Code (Ctrl+E)",
                Icon: Code,
              },
              { style: "code_block", label: "Code Block", title: "Code Block", Icon: SquareCode },
              { style: "quote", label: "Quote", title: "Quote", Icon: Quote },
            ] as const
          ).map(({ style, label, title, Icon }) => (
            <button
              key={style}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onApplyFormat(style)}
              aria-label={label}
              title={title}
              className="ui-icon-btn-sm"
            >
              <Icon className="w-3.5 h-3.5" />
            </button>
          ))}
        </div>
  );
}
