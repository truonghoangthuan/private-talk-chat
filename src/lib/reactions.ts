import { resolveUserDisplayName } from "./conversations";
import type { ReactionReactorDto } from "./types";

// Keep curated reaction emojis decoupled from `emoji-catalog.ts` metadata so
// search keywords/names stay inside the lazy emoji picker chunk.
export const CURATED_REACTION_EMOJIS: readonly string[] =
  "👍 👎 ❤️ 😂 😮 😢 😡 🎉 🔥 👀 🙏 ✨ 💯 🚀 👏 🤔 🫡 ✅ ❓ 💙 😀 😃 😄 😁 😅 🤣 😊 😇 🙂 😉 😍 🥰 😘 😋 😜 🤪 🤨 🧐 🤓 😎 🥳 😏 😒 😞 😔 😟 😕 🥺 😭 😤 🤯 😳 🥵 🥶 😱 😨 😴 🤤 🤢 🤮 🤧 😷 🤒 🤠 🤡 👌 🤌 🤏 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ 👋 🤚 🖐️ ✋ 🖖 🤝 💪 🫶 🙌 👐 🤲 ✍️ 🧡 💛 💚 💜 🖤 🤍 🤎 💔 ❤️‍🔥 💕 💞 💓 💗 💖 💘 💝 💟 ❗ ‼️ ⁉️ ❎ ❌ ⭕ 🚫 ⚠️ 🔔 🔕 💬 💭 🗯️ 🎊 🎈 🎁 🎂 🍰 🥂 🍾 🍻 🏆 🥇 🥈 🥉 🏅 🎖️ 🎗️ 🎫 🎭 🎨 🎬 🎤 🎧 🎵 🎶 🎸 🥁 💻 🖥️ ⌨️ 🖱️ 📱 ☎️ 📧 📨 📩 📝 📋 📌 📍 📎 🔒 🔓 🔑 🔐 🛡️ ⚙️ 🔧 🔨 🛠️ 🧪 🔬 📊 📈 📉 🗂️ 📁 💡 🔦 🕯️ 📚 📖 🔖 🏷️ 💰 💳 💎 ⚖️ ⏱️ ⏰ ⏳ 📅 🗓️ 🗑️ 📦 📫 ✏️ 🖊️ 🔍 🔎 🧲 💣 🧨 🪄 🎯 🎲 🧩 🌟 ⭐ 🌙 ☀️ ⛅ ⛈️ 🌈 ❄️ 💧 🌊 ⚡ 🌪️ 🌸 🌺 🌻 🌹 🌷 🌱 🌲 🍀 🍁 🍂 🐾 🦋 🐝 ☕ 🍵 🧋 🍺 🍷 🍕 🍔 🍟 🌮 🍣 🍜 🍩 🍪 🍫 🍎 🍓 🥑 🍋 🌶️ 🚗 🚕 ✈️ 🛸 🚂 🚢 🚲 🏠 🏢 🌍 🗺️".split(
    " "
  );

export const DEFAULT_QUICK_REACTION_EMOJIS = [
  "👍",
  "❤️",
  "😂",
  "😮",
  "😢",
  "🔥",
] as const;

export const QUICK_REACTION_EMOJIS = DEFAULT_QUICK_REACTION_EMOJIS;

const CATALOG_SET = new Set<string>(CURATED_REACTION_EMOJIS);

export function isCuratedReactionEmoji(emoji: string): boolean {
  return CATALOG_SET.has(emoji);
}

export function resolveQuickReactionEmojis(
  emojis: readonly string[] | null | undefined
): string[] {
  if (!emojis || emojis.length !== 6) {
    return [...DEFAULT_QUICK_REACTION_EMOJIS];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of emojis) {
    const trimmed = item.trim();
    if (!isCuratedReactionEmoji(trimmed) || seen.has(trimmed)) {
      return [...DEFAULT_QUICK_REACTION_EMOJIS];
    }
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function updateQuickReactionSlot(
  current: readonly string[],
  slotIndex: number,
  emoji: string
): string[] {
  const base = resolveQuickReactionEmojis(current);
  const nextEmoji = emoji.trim();
  if (
    slotIndex < 0 ||
    slotIndex >= base.length ||
    !isCuratedReactionEmoji(nextEmoji)
  ) {
    return base;
  }
  const existingIdx = base.indexOf(nextEmoji);
  if (existingIdx === slotIndex) return base;
  const next = [...base];
  if (existingIdx !== -1) {
    next[existingIdx] = next[slotIndex];
  }
  next[slotIndex] = nextEmoji;
  return next;
}

export function resolveQuickSendEmoji(
  map: Record<string, string> | null | undefined,
  conversationId: string | null | undefined
): string {
  if (!map || !conversationId) return "👍";
  const candidate = map[conversationId]?.trim();
  return candidate && isCuratedReactionEmoji(candidate) ? candidate : "👍";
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
