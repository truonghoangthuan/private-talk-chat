import type { ComposerSendShortcut } from "./preferences";

export const COMPOSER_SOFT_CHAR_LIMIT = 4000;

export interface ComposerCharacterState {
  show: boolean;
  remaining: number;
  isNearLimit: boolean;
  isOverLimit: boolean;
}

export type ComposerEscapeAction =
  | "close_emoji_picker"
  | "cancel_reply"
  | "clear_attachment"
  | "none";

export type MessageBubbleEscapeAction = "cancel_edit" | "cancel_remove_confirm" | "none";
export type AttachmentPreviewKind = "image" | "video" | "file";

export const ALLOWED_ATTACHMENT_EXTENSIONS = [
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "mp4",
  "webm",
] as const;

export const ALLOWED_AVATAR_EXTENSIONS = ["png", "jpg", "jpeg", "webp"] as const;

export type AttachmentValidationResult =
  | { ok: true }
  | { ok: false; error: string };

export type AttachmentPathValidationResult =
  | { ok: true; fileName: string; previewKind: AttachmentPreviewKind }
  | { ok: false; error: string };

export interface KeyboardShortcutEntry {
  keys: string;
  description: string;
}

export interface TextInsertionResult {
  text: string;
  cursor: number;
}

export interface MentionTriggerState {
  query: string;
  start: number;
}

export interface MentionCandidate {
  user_id: string;
  username: string;
  display_name: string;
}

const RECENT_EMOJIS_STORAGE_KEY = "bloop:recent-emoji";
const MAX_RECENT_EMOJIS = 8;
const MAX_MENTION_SUGGESTIONS = 6;

export const QUICK_EMOJIS: string[] = [
  "😀", "😂", "😍", "😮", "😢", "😡", "👍", "👎",
  "🙏", "🎉", "🔥", "❤️", "👀", "✅", "❌", "🚀",
];

export const KEYBOARD_SHORTCUTS: KeyboardShortcutEntry[] = [
  { keys: "Enter", description: "Send message, or save a message edit" },
  { keys: "Shift + Enter", description: "Insert a new line instead of sending/saving" },
  { keys: "↑ (empty composer)", description: "Edit your last message" },
  {
    keys: "Escape",
    description:
      "Cancel an active reply or clear a staged attachment, cancel an in-progress message edit, or dismiss a pending remove confirmation",
  },
  { keys: "Enter / Shift + Enter", description: "Jump to the next / previous search match" },
  { keys: "↓ / ↑", description: "Jump to the next / previous search match" },
  { keys: "Ctrl/Cmd + F", description: "Open search in the current conversation" },
  { keys: "Ctrl/Cmd + K", description: "Open the quick switcher to jump to any conversation" },
  { keys: "Alt + ↓ / ↑", description: "Switch to the next / previous conversation in the sidebar" },
  { keys: "Alt + Shift + ↓ / ↑", description: "Jump to the next / previous unread conversation" },
  { keys: "/", description: "Focus the sidebar's conversation filter box" },
  { keys: "?", description: "Show this keyboard shortcuts list" },
  { keys: "Ctrl/Cmd + = / -", description: "Increase / decrease the app's text size" },
  { keys: "Ctrl/Cmd + 0", description: "Reset the app's text size to 100%" },
  { keys: "Ctrl/Cmd + B", description: "Toggle **bold** on the selected composer text" },
  { keys: "Ctrl/Cmd + I", description: "Toggle *italic* on the selected composer text" },
  { keys: "Ctrl/Cmd + Shift + X", description: "Toggle ~~strikethrough~~ on the selected composer text" },
];

export const INLINE_FORMAT_MARKERS = {
  bold: "**",
  italic: "*",
  strikethrough: "~~",
} as const;

export type ComposerFormatShortcut = keyof typeof INLINE_FORMAT_MARKERS;

export interface FormatToggleResult {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

export function updateDraft(
  drafts: Record<string, string>,
  conversationId: string,
  text: string
): Record<string, string> {
  if (!text.trim()) {
    if (!(conversationId in drafts)) return drafts;
    const next = { ...drafts };
    delete next[conversationId];
    return next;
  }
  if (drafts[conversationId] === text) return drafts;
  return { ...drafts, [conversationId]: text };
}

export function getDraft(
  drafts: Record<string, string>,
  conversationId: string | null
): string {
  if (!conversationId) return "";
  return drafts[conversationId] ?? "";
}

export function computeComposerCharacterState(
  length: number,
  limit: number = COMPOSER_SOFT_CHAR_LIMIT
): ComposerCharacterState {
  const remaining = limit - length;
  const isOverLimit = remaining < 0;
  const isNearLimit = isOverLimit || remaining <= limit * 0.2;
  return { show: isNearLimit, remaining, isNearLimit, isOverLimit };
}

export function resolveComposerEscapeAction(
  hasReply: boolean,
  hasAttachment: boolean,
  hasEmojiPickerOpen: boolean = false
): ComposerEscapeAction {
  if (hasEmojiPickerOpen) return "close_emoji_picker";
  if (hasReply) return "cancel_reply";
  if (hasAttachment) return "clear_attachment";
  return "none";
}

export function resolveMessageBubbleEscapeAction(
  isEditing: boolean,
  isConfirmingRemove: boolean
): MessageBubbleEscapeAction {
  if (isEditing) return "cancel_edit";
  if (isConfirmingRemove) return "cancel_remove_confirm";
  return "none";
}

export function extractFileName(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

export function validateAttachmentPath(
  filePath: string
): AttachmentPathValidationResult {
  const fileName = extractFileName(filePath.trim());
  const dotIdx = fileName.lastIndexOf(".");
  const ext = dotIdx >= 0 ? fileName.slice(dotIdx + 1).toLowerCase() : "";
  if (!(ALLOWED_ATTACHMENT_EXTENSIONS as readonly string[]).includes(ext)) {
    return { ok: false, error: "Allowed formats: PNG, JPG, WEBP, GIF, MP4, WEBM." };
  }
  const previewKind: AttachmentPreviewKind =
    ext === "mp4" || ext === "webm" ? "video" : "image";
  return { ok: true, fileName, previewKind };
}

export function validateAvatarPath(filePath: string): AttachmentValidationResult {
  const fileName = extractFileName(filePath.trim());
  const dotIdx = fileName.lastIndexOf(".");
  const ext = dotIdx >= 0 ? fileName.slice(dotIdx + 1).toLowerCase() : "";
  if (!(ALLOWED_AVATAR_EXTENSIONS as readonly string[]).includes(ext)) {
    return { ok: false, error: "Avatar must be PNG, JPEG, or WEBP." };
  }
  return { ok: true };
}

export function shouldOpenShortcutsHelp(
  key: string,
  activeElementTagName: string | null,
  isContentEditable: boolean
): boolean {
  if (key !== "?") return false;
  if (isContentEditable) return false;
  const tag = activeElementTagName?.toUpperCase() ?? "";
  return tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT";
}

export function shouldOpenConversationSearch(key: string, ctrlOrMetaKey: boolean): boolean {
  return ctrlOrMetaKey && key.toLowerCase() === "f";
}

export function shouldFocusConversationFilter(
  key: string,
  activeElementTagName: string | null,
  isContentEditable: boolean
): boolean {
  if (key !== "/") return false;
  if (isContentEditable) return false;
  const tag = activeElementTagName?.toUpperCase() ?? "";
  return tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT";
}

export function shouldOpenQuickSwitcher(key: string, ctrlOrMetaKey: boolean): boolean {
  return ctrlOrMetaKey && key.toLowerCase() === "k";
}

export function recordRecentEmoji(recent: string[], emoji: string): string[] {
  const withoutEmoji = recent.filter((e) => e !== emoji);
  return [emoji, ...withoutEmoji].slice(0, MAX_RECENT_EMOJIS);
}

export function buildEmojiPickerOrder(allEmojis: string[], recent: string[]): string[] {
  const validRecent = recent.filter((e) => allEmojis.includes(e));
  if (validRecent.length === 0) return allEmojis;
  const rest = allEmojis.filter((e) => !validRecent.includes(e));
  return [...validRecent, ...rest];
}

export function loadRecentEmojis(): string[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(RECENT_EMOJIS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((e): e is string => typeof e === "string");
  } catch {
    return [];
  }
}

export function saveRecentEmojis(recent: string[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(RECENT_EMOJIS_STORAGE_KEY, JSON.stringify(recent));
  } catch {
    // Storage unavailable or full; recent-emoji order just won't persist this session.
  }
}

export function insertTextAtCursor(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  insertion: string
): TextInsertionResult {
  const length = text.length;
  const start = Math.max(0, Math.min(length, selectionStart, selectionEnd));
  const end = Math.max(0, Math.min(length, Math.max(selectionStart, selectionEnd)));
  const nextText = text.slice(0, start) + insertion + text.slice(end);
  return { text: nextText, cursor: start + insertion.length };
}

export function detectMentionQuery(text: string, cursor: number): MentionTriggerState | null {
  const upToCursor = text.slice(0, Math.max(0, Math.min(cursor, text.length)));
  const at = upToCursor.lastIndexOf("@");
  if (at === -1) return null;
  if (at > 0 && !/\s/.test(upToCursor[at - 1])) return null;
  const token = upToCursor.slice(at + 1);
  if (/\s/.test(token)) return null;
  return { query: token, start: at };
}

export function filterMentionCandidates<T extends MentionCandidate>(
  members: T[],
  query: string
): T[] {
  const needle = query.trim().toLowerCase();
  const ranked = members
    .map((member) => {
      const username = member.username.toLowerCase();
      const displayName = member.display_name.toLowerCase();
      if (needle && !username.includes(needle) && !displayName.includes(needle)) return null;
      const prefixRank = username.startsWith(needle) || displayName.startsWith(needle) ? 0 : 1;
      return { member, prefixRank };
    })
    .filter((entry): entry is { member: T; prefixRank: number } => entry !== null)
    .sort(
      (a, b) =>
        a.prefixRank - b.prefixRank || a.member.display_name.localeCompare(b.member.display_name)
    );
  return ranked.slice(0, MAX_MENTION_SUGGESTIONS).map((entry) => entry.member);
}

export function applyMentionSelection(
  text: string,
  start: number,
  cursor: number,
  username: string
): TextInsertionResult {
  const before = text.slice(0, Math.max(0, Math.min(start, text.length)));
  const after = text.slice(Math.max(0, Math.min(cursor, text.length)));
  const inserted = `@${username} `;
  return { text: before + inserted + after, cursor: before.length + inserted.length };
}

export function shouldTriggerEditLastMessage(
  text: string,
  hasMentionDropdownOpen: boolean
): boolean {
  if (hasMentionDropdownOpen) return false;
  return text.length === 0;
}

export function shouldSubmitComposerOnEnterKeyPress(
  preference: ComposerSendShortcut,
  shiftKey: boolean,
  ctrlKey: boolean,
  metaKey: boolean
): boolean {
  if (preference === "ctrl_enter") return ctrlKey || metaKey;
  return !shiftKey;
}

export function resolveAppZoomShortcutAction(
  key: string,
  ctrlOrMetaKey: boolean
): "zoom_in" | "zoom_out" | "reset" | null {
  if (!ctrlOrMetaKey) return null;
  if (key === "=" || key === "+") return "zoom_in";
  if (key === "-" || key === "_") return "zoom_out";
  if (key === "0") return "reset";
  return null;
}

export function resolveComposerFormatShortcut(
  key: string,
  ctrlOrMetaKey: boolean,
  shiftKey: boolean
): ComposerFormatShortcut | null {
  if (!ctrlOrMetaKey) return null;
  const lowerKey = key.toLowerCase();
  if (!shiftKey && lowerKey === "b") return "bold";
  if (!shiftKey && lowerKey === "i") return "italic";
  if (shiftKey && lowerKey === "x") return "strikethrough";
  return null;
}

export function toggleInlineFormatMarker(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  marker: string
): FormatToggleResult {
  const length = text.length;
  const start = Math.max(0, Math.min(length, selectionStart, selectionEnd));
  const end = Math.max(0, Math.min(length, Math.max(selectionStart, selectionEnd)));
  const markerLen = marker.length;

  const hasSelection = end > start;
  const alreadyWrapped =
    hasSelection &&
    text.slice(Math.max(0, start - markerLen), start) === marker &&
    text.slice(end, end + markerLen) === marker;

  if (alreadyWrapped) {
    const nextText =
      text.slice(0, start - markerLen) + text.slice(start, end) + text.slice(end + markerLen);
    return { text: nextText, selectionStart: start - markerLen, selectionEnd: end - markerLen };
  }

  const nextText = text.slice(0, start) + marker + text.slice(start, end) + marker + text.slice(end);
  const newStart = start + markerLen;
  const newEnd = hasSelection ? end + markerLen : newStart;
  return { text: nextText, selectionStart: newStart, selectionEnd: newEnd };
}
