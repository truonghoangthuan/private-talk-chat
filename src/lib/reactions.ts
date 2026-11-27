export const CURATED_REACTION_EMOJIS = [
  "👍",
  "👎",
  "❤️",
  "😂",
  "😮",
  "😢",
  "😡",
  "🎉",
  "🔥",
  "👀",
  "🙏",
  "✨",
  "💯",
  "🚀",
  "👏",
  "🤔",
  "🫡",
  "✅",
  "❓",
  "💙",
] as const;

export const QUICK_REACTION_EMOJIS = [
  "👍",
  "❤️",
  "😂",
  "😮",
  "😢",
  "🎉",
  "🔥",
] as const;

export type CuratedReactionEmoji = (typeof CURATED_REACTION_EMOJIS)[number];

export function isCuratedReactionEmoji(emoji: string): emoji is CuratedReactionEmoji {
  return (CURATED_REACTION_EMOJIS as readonly string[]).includes(emoji);
}
