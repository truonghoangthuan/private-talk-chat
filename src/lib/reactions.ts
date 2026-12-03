import { OFFLINE_EMOJI_CATALOG } from "./emoji-catalog";
import { resolveUserDisplayName } from "./conversations";
import type { ReactionReactorDto } from "./types";

export const CURATED_REACTION_EMOJIS = OFFLINE_EMOJI_CATALOG.map((e) => e.emoji);

export const QUICK_REACTION_EMOJIS = [
  "👍",
  "❤️",
  "😂",
  "😮",
  "😢",
  "🎉",
  "🔥",
] as const;

const CATALOG_SET = new Set<string>(CURATED_REACTION_EMOJIS);

export function isCuratedReactionEmoji(emoji: string): boolean {
  return CATALOG_SET.has(emoji);
}

export function formatReactionTooltip(
  reactors: ReactionReactorDto[],
  currentUserId: string,
  contactNicknames?: Record<string, string>
): string {
  if (reactors.length === 0) return "";
  const names = [...reactors]
    .sort((a, b) => {
      const aMe = a.user_id === currentUserId ? 0 : 1;
      const bMe = b.user_id === currentUserId ? 0 : 1;
      if (aMe !== bMe) return aMe - bMe;
      const aName = resolveUserDisplayName(a.user_id, a.display_name, contactNicknames);
      const bName = resolveUserDisplayName(b.user_id, b.display_name, contactNicknames);
      return aName.localeCompare(bName);
    })
    .map((r) =>
      r.user_id === currentUserId
        ? "You"
        : resolveUserDisplayName(r.user_id, r.display_name, contactNicknames)
    );

  if (names.length <= 6) {
    return names.join(", ");
  }
  const shown = names.slice(0, 5).join(", ");
  return `${shown}, and ${names.length - 5} more`;
}
