export type EmojiCategory =
  | "Smileys"
  | "Gestures"
  | "Hearts & Symbols"
  | "Celebration"
  | "Work & Tech"
  | "Objects"
  | "Nature"
  | "Food & Travel";

export const EMOJI_CATEGORIES: readonly EmojiCategory[] = [
  "Smileys",
  "Gestures",
  "Hearts & Symbols",
  "Celebration",
  "Work & Tech",
  "Objects",
  "Nature",
  "Food & Travel",
] as const;

export interface EmojiCatalogEntry {
  emoji: string;
  name: string;
  category: EmojiCategory;
  keywords: readonly string[];
}

function e(
  emoji: string,
  name: string,
  category: EmojiCategory,
  keywords: string[] = []
): EmojiCatalogEntry {
  return { emoji, name, category, keywords };
}

export const OFFLINE_EMOJI_CATALOG: readonly EmojiCatalogEntry[] = [
  // Original 20 curated emojis (1:1 match with Rust REACTION_EMOJI_CATALOG[0..20])
  e("👍", "thumbs up", "Gestures", ["approve", "like", "yes", "ok"]),
  e("👎", "thumbs down", "Gestures", ["dislike", "no"]),
  e("❤️", "red heart", "Hearts & Symbols", ["heart", "love", "like"]),
  e("😂", "joy", "Smileys", ["laugh", "lol", "funny", "tears"]),
  e("😮", "surprised", "Smileys", ["wow", "oh", "shock"]),
  e("😢", "sad", "Smileys", ["cry", "tear"]),
  e("😡", "angry", "Smileys", ["mad", "rage"]),
  e("🎉", "party popper", "Celebration", ["party", "congrats", "celebrate"]),
  e("🔥", "fire", "Nature", ["hot", "lit", "flame"]),
  e("👀", "eyes", "Gestures", ["look", "watching", "see"]),
  e("🙏", "folded hands", "Gestures", ["thanks", "please", "pray"]),
  e("✨", "sparkles", "Celebration", ["magic", "shine", "clean"]),
  e("💯", "hundred points", "Hearts & Symbols", ["100", "perfect"]),
  e("🚀", "rocket", "Work & Tech", ["launch", "ship", "fast", "space"]),
  e("👏", "clapping hands", "Gestures", ["clap", "bravo", "applause"]),
  e("🤔", "thinking", "Smileys", ["hmm", "wonder", "think"]),
  e("🫡", "salute", "Smileys", ["respect", "sir", "aye"]),
  e("✅", "check mark", "Hearts & Symbols", ["done", "yes", "verified", "ok"]),
  e("❓", "question mark", "Hearts & Symbols", ["what", "ask", "question"]),
  e("💙", "blue heart", "Hearts & Symbols", ["heart", "love", "blue"]),

  // Smileys (45)
  e("😀", "grinning", "Smileys", ["smile", "happy"]),
  e("😃", "smiley", "Smileys", ["happy", "grin"]),
  e("😄", "smile", "Smileys", ["happy", "joy"]),
  e("😁", "grin", "Smileys", ["teeth", "happy"]),
  e("😅", "sweat smile", "Smileys", ["nervous", "phew", "relief"]),
  e("🤣", "rofl", "Smileys", ["laugh", "lol"]),
  e("😊", "blush", "Smileys", ["warm", "happy"]),
  e("😇", "innocent", "Smileys", ["angel", "halo"]),
  e("🙂", "slightly smiling", "Smileys", ["ok", "fine"]),
  e("😉", "wink", "Smileys", ["flirt", "joke"]),
  e("😍", "heart eyes", "Smileys", ["love", "crush"]),
  e("🥰", "smiling hearts", "Smileys", ["love", "adore"]),
  e("😘", "kiss", "Smileys", ["love", "heart"]),
  e("😋", "yum", "Smileys", ["tasty", "delicious"]),
  e("😜", "wink tongue", "Smileys", ["silly", "playful"]),
  e("🤪", "zany", "Smileys", ["crazy", "goofy"]),
  e("🤨", "raised eyebrow", "Smileys", ["skeptical", "sus"]),
  e("🧐", "monocle", "Smileys", ["inspect", "curious"]),
  e("🤓", "nerd", "Smileys", ["glasses", "geek", "smart"]),
  e("😎", "sunglasses", "Smileys", ["cool", "chill"]),
  e("🥳", "partying", "Smileys", ["celebrate", "birthday"]),
  e("😏", "smirk", "Smileys", ["smug", "sly"]),
  e("😒", "unamused", "Smileys", ["meh", "annoyed"]),
  e("😞", "disappointed", "Smileys", ["sad", "down"]),
  e("😔", "pensive", "Smileys", ["sad", "thoughtful"]),
  e("😟", "worried", "Smileys", ["concern", "anxious"]),
  e("😕", "confused", "Smileys", ["unsure", "puzzled"]),
  e("🥺", "pleading", "Smileys", ["puppy", "please"]),
  e("😭", "sobbing", "Smileys", ["cry", "sad"]),
  e("😤", "triumph", "Smileys", ["huff", "frustrated"]),
  e("🤯", "mind blown", "Smileys", ["shock", "boom", "wow"]),
  e("😳", "flushed", "Smileys", ["blush", "embarrassed"]),
  e("🥵", "hot face", "Smileys", ["heat", "sweat"]),
  e("🥶", "cold face", "Smileys", ["freeze", "chill"]),
  e("😱", "scream", "Smileys", ["shock", "fear"]),
  e("😨", "fearful", "Smileys", ["scared", "nervous"]),
  e("😴", "sleeping", "Smileys", ["tired", "zzz", "nap"]),
  e("🤤", "drooling", "Smileys", ["yum", "hungry"]),
  e("🤢", "nauseated", "Smileys", ["sick", "gross"]),
  e("🤮", "vomiting", "Smileys", ["sick", "ew"]),
  e("🤧", "sneezing", "Smileys", ["cold", "sick"]),
  e("😷", "mask", "Smileys", ["sick", "medical"]),
  e("🤒", "thermometer", "Smileys", ["fever", "sick"]),
  e("🤠", "cowboy", "Smileys", ["yeehaw", "hat"]),
  e("🤡", "clown", "Smileys", ["joker", "silly"]),

  // Gestures (25)
  e("👌", "ok hand", "Gestures", ["ok", "perfect"]),
  e("🤌", "pinched fingers", "Gestures", ["chef", "italian"]),
  e("🤏", "pinching hand", "Gestures", ["tiny", "small"]),
  e("✌️", "victory", "Gestures", ["peace", "two"]),
  e("🤞", "crossed fingers", "Gestures", ["luck", "hope"]),
  e("🤟", "love you gesture", "Gestures", ["love", "rock"]),
  e("🤘", "metal", "Gestures", ["rock", "horns"]),
  e("🤙", "call me", "Gestures", ["shaka", "hang loose"]),
  e("👈", "point left", "Gestures", ["left", "back"]),
  e("👉", "point right", "Gestures", ["right", "next"]),
  e("👆", "point up", "Gestures", ["up", "above"]),
  e("👇", "point down", "Gestures", ["down", "below"]),
  e("☝️", "index up", "Gestures", ["one", "note"]),
  e("👋", "wave", "Gestures", ["hello", "hi", "bye"]),
  e("🤚", "raised back of hand", "Gestures", ["stop", "hand"]),
  e("🖐️", "hand splayed", "Gestures", ["five", "stop"]),
  e("✋", "raised hand", "Gestures", ["stop", "high five"]),
  e("🖖", "vulcan salute", "Gestures", ["spock", "live long"]),
  e("🤝", "handshake", "Gestures", ["deal", "agree", "partner"]),
  e("💪", "flexed biceps", "Gestures", ["strong", "muscle", "power"]),
  e("🫶", "heart hands", "Gestures", ["love", "care"]),
  e("🙌", "raising hands", "Gestures", ["hooray", "praise"]),
  e("👐", "open hands", "Gestures", ["hug", "open"]),
  e("🤲", "palms up", "Gestures", ["offer", "please"]),
  e("✍️", "writing hand", "Gestures", ["write", "note"]),

  // Hearts & Symbols (30)
  e("🧡", "orange heart", "Hearts & Symbols", ["heart", "love"]),
  e("💛", "yellow heart", "Hearts & Symbols", ["heart", "love"]),
  e("💚", "green heart", "Hearts & Symbols", ["heart", "love"]),
  e("💜", "purple heart", "Hearts & Symbols", ["heart", "love"]),
  e("🖤", "black heart", "Hearts & Symbols", ["heart", "dark"]),
  e("🤍", "white heart", "Hearts & Symbols", ["heart", "pure"]),
  e("🤎", "brown heart", "Hearts & Symbols", ["heart"]),
  e("💔", "broken heart", "Hearts & Symbols", ["heart", "sad"]),
  e("❤️‍🔥", "heart on fire", "Hearts & Symbols", ["heart", "passion"]),
  e("💕", "two hearts", "Hearts & Symbols", ["heart", "love"]),
  e("💞", "revolving hearts", "Hearts & Symbols", ["heart", "love"]),
  e("💓", "beating heart", "Hearts & Symbols", ["heart", "love"]),
  e("💗", "growing heart", "Hearts & Symbols", ["heart", "love"]),
  e("💖", "sparkling heart", "Hearts & Symbols", ["heart", "love"]),
  e("💘", "heart arrow", "Hearts & Symbols", ["heart", "cupid"]),
  e("💝", "heart ribbon", "Hearts & Symbols", ["heart", "gift"]),
  e("💟", "heart decoration", "Hearts & Symbols", ["heart"]),
  e("❗", "exclamation", "Hearts & Symbols", ["alert", "important"]),
  e("‼️", "double exclamation", "Hearts & Symbols", ["urgent", "bang"]),
  e("⁉️", "interrobang", "Hearts & Symbols", ["what", "surprise"]),
  e("❎", "cross mark button", "Hearts & Symbols", ["no", "cancel"]),
  e("❌", "cross mark", "Hearts & Symbols", ["no", "wrong", "delete"]),
  e("⭕", "hollow red circle", "Hearts & Symbols", ["circle", "yes"]),
  e("🚫", "prohibited", "Hearts & Symbols", ["ban", "no", "forbidden"]),
  e("⚠️", "warning", "Hearts & Symbols", ["caution", "alert"]),
  e("🔔", "bell", "Hearts & Symbols", ["notify", "alert", "ring"]),
  e("🔕", "bell slash", "Hearts & Symbols", ["mute", "dnd", "silent"]),
  e("💬", "speech balloon", "Hearts & Symbols", ["chat", "comment"]),
  e("💭", "thought balloon", "Hearts & Symbols", ["think", "idea"]),
  e("🗯️", "anger bubble", "Hearts & Symbols", ["shout", "mad"]),

  // Celebration (25)
  e("🎊", "confetti ball", "Celebration", ["party", "celebrate"]),
  e("🎈", "balloon", "Celebration", ["party", "birthday"]),
  e("🎁", "gift", "Celebration", ["present", "birthday"]),
  e("🎂", "birthday cake", "Celebration", ["cake", "party"]),
  e("🍰", "shortcake", "Celebration", ["cake", "dessert"]),
  e("🥂", "clinking glasses", "Celebration", ["cheers", "toast"]),
  e("🍾", "champagne", "Celebration", ["cheers", "celebrate"]),
  e("🍻", "beers", "Celebration", ["cheers", "drink"]),
  e("🏆", "trophy", "Celebration", ["win", "champion", "award"]),
  e("🥇", "first place", "Celebration", ["gold", "winner", "1"]),
  e("🥈", "second place", "Celebration", ["silver", "2"]),
  e("🥉", "third place", "Celebration", ["bronze", "3"]),
  e("🏅", "sports medal", "Celebration", ["medal", "win"]),
  e("🎖️", "military medal", "Celebration", ["honor", "award"]),
  e("🎗️", "reminder ribbon", "Celebration", ["awareness"]),
  e("🎫", "ticket", "Celebration", ["event", "pass"]),
  e("🎭", "performing arts", "Celebration", ["theater", "drama"]),
  e("🎨", "artist palette", "Celebration", ["art", "paint", "design"]),
  e("🎬", "clapper board", "Celebration", ["movie", "film"]),
  e("🎤", "microphone", "Celebration", ["sing", "audio"]),
  e("🎧", "headphones", "Celebration", ["music", "listen"]),
  e("🎵", "musical note", "Celebration", ["music", "song"]),
  e("🎶", "musical notes", "Celebration", ["music", "melody"]),
  e("🎸", "guitar", "Celebration", ["music", "rock"]),
  e("🥁", "drum", "Celebration", ["music", "beat"]),

  // Work & Tech (30)
  e("💻", "laptop", "Work & Tech", ["computer", "code", "dev"]),
  e("🖥️", "desktop", "Work & Tech", ["screen", "monitor"]),
  e("⌨️", "keyboard", "Work & Tech", ["type", "code"]),
  e("🖱️", "mouse", "Work & Tech", ["click"]),
  e("📱", "phone", "Work & Tech", ["mobile", "app"]),
  e("☎️", "telephone", "Work & Tech", ["call"]),
  e("📧", "email", "Work & Tech", ["mail", "message"]),
  e("📨", "incoming envelope", "Work & Tech", ["mail"]),
  e("📩", "envelope arrow", "Work & Tech", ["mail", "send"]),
  e("📝", "memo", "Work & Tech", ["note", "write", "doc"]),
  e("📋", "clipboard", "Work & Tech", ["copy", "paste", "list"]),
  e("📌", "pushpin", "Work & Tech", ["pin", "save"]),
  e("📍", "round pushpin", "Work & Tech", ["location", "pin"]),
  e("📎", "paperclip", "Work & Tech", ["attach", "file"]),
  e("🔒", "locked", "Work & Tech", ["security", "private", "lock"]),
  e("🔓", "unlocked", "Work & Tech", ["open", "unlock"]),
  e("🔑", "key", "Work & Tech", ["password", "secret", "auth"]),
  e("🔐", "locked with key", "Work & Tech", ["e2ee", "encrypted", "secure"]),
  e("🛡️", "shield", "Work & Tech", ["security", "protect", "vault"]),
  e("⚙️", "gear", "Work & Tech", ["settings", "config"]),
  e("🔧", "wrench", "Work & Tech", ["fix", "tool"]),
  e("🔨", "hammer", "Work & Tech", ["build", "tool"]),
  e("🛠️", "hammer and wrench", "Work & Tech", ["build", "repair"]),
  e("🧪", "test tube", "Work & Tech", ["test", "experiment", "lab"]),
  e("🔬", "microscope", "Work & Tech", ["debug", "inspect"]),
  e("📊", "bar chart", "Work & Tech", ["poll", "stats", "data"]),
  e("📈", "chart increasing", "Work & Tech", ["growth", "up"]),
  e("📉", "chart decreasing", "Work & Tech", ["down", "drop"]),
  e("🗂️", "card index dividers", "Work & Tech", ["archive", "folder"]),
  e("📁", "file folder", "Work & Tech", ["directory", "files"]),

  // Objects (30)
  e("💡", "light bulb", "Objects", ["idea", "tip", "bright"]),
  e("🔦", "flashlight", "Objects", ["light", "search"]),
  e("🕯️", "candle", "Objects", ["light"]),
  e("📚", "books", "Objects", ["read", "docs", "study"]),
  e("📖", "open book", "Objects", ["read", "manual"]),
  e("🔖", "bookmark", "Objects", ["save", "tag"]),
  e("🏷️", "label", "Objects", ["tag"]),
  e("💰", "money bag", "Objects", ["cash", "rich"]),
  e("💳", "credit card", "Objects", ["pay"]),
  e("💎", "gem stone", "Objects", ["diamond", "jewel"]),
  e("⚖️", "balance scale", "Objects", ["law", "fair"]),
  e("⏱️", "stopwatch", "Objects", ["timer", "fast"]),
  e("⏰", "alarm clock", "Objects", ["wake", "reminder"]),
  e("⏳", "hourglass", "Objects", ["wait", "loading"]),
  e("📅", "calendar", "Objects", ["date", "schedule"]),
  e("🗓️", "spiral calendar", "Objects", ["date", "plan"]),
  e("🗑️", "wastebasket", "Objects", ["delete", "trash"]),
  e("📦", "package", "Objects", ["box", "ship", "release"]),
  e("📫", "mailbox", "Objects", ["mail"]),
  e("✏️", "pencil", "Objects", ["edit", "draw"]),
  e("🖊️", "pen", "Objects", ["sign", "write"]),
  e("🔍", "magnifying glass left", "Objects", ["search", "find"]),
  e("🔎", "magnifying glass right", "Objects", ["search", "zoom"]),
  e("🧲", "magnet", "Objects", ["attract"]),
  e("💣", "bomb", "Objects", ["boom"]),
  e("🧨", "firecracker", "Objects", ["boom", "party"]),
  e("🪄", "magic wand", "Objects", ["magic"]),
  e("🎯", "bullseye", "Objects", ["target", "goal", "hit"]),
  e("🎲", "game die", "Objects", ["dice", "random"]),
  e("🧩", "puzzle piece", "Objects", ["solve", "fit"]),

  // Nature (25)
  e("🌟", "glowing star", "Nature", ["star", "shine"]),
  e("⭐", "star", "Nature", ["favorite", "rating"]),
  e("🌙", "crescent moon", "Nature", ["night", "dark"]),
  e("☀️", "sun", "Nature", ["day", "light", "bright"]),
  e("⛅", "sun behind cloud", "Nature", ["weather"]),
  e("⛈️", "thunderstorm", "Nature", ["storm", "rain"]),
  e("🌈", "rainbow", "Nature", ["color", "pride"]),
  e("❄️", "snowflake", "Nature", ["cold", "winter"]),
  e("💧", "droplet", "Nature", ["water", "sweat"]),
  e("🌊", "water wave", "Nature", ["ocean", "sea"]),
  e("⚡", "high voltage", "Nature", ["lightning", "fast", "zap"]),
  e("🌪️", "tornado", "Nature", ["wind", "storm"]),
  e("🌸", "cherry blossom", "Nature", ["flower", "spring"]),
  e("🌺", "hibiscus", "Nature", ["flower"]),
  e("🌻", "sunflower", "Nature", ["flower"]),
  e("🌹", "rose", "Nature", ["flower", "love"]),
  e("🌷", "tulip", "Nature", ["flower"]),
  e("🌱", "seedling", "Nature", ["plant", "grow"]),
  e("🌲", "evergreen tree", "Nature", ["tree", "forest"]),
  e("🍀", "four leaf clover", "Nature", ["luck", "green"]),
  e("🍁", "maple leaf", "Nature", ["autumn", "fall"]),
  e("🍂", "fallen leaf", "Nature", ["autumn"]),
  e("🐾", "paw prints", "Nature", ["pet", "dog", "cat"]),
  e("🦋", "butterfly", "Nature", ["bug", "fly"]),
  e("🐝", "honeybee", "Nature", ["bee", "buzz"]),

  // Food & Travel (30)
  e("☕", "hot beverage", "Food & Travel", ["coffee", "tea", "morning"]),
  e("🍵", "teacup", "Food & Travel", ["tea", "matcha"]),
  e("🧋", "bubble tea", "Food & Travel", ["boba", "tea"]),
  e("🍺", "beer mug", "Food & Travel", ["beer", "drink"]),
  e("🍷", "wine glass", "Food & Travel", ["wine", "drink"]),
  e("🍕", "pizza", "Food & Travel", ["food", "slice"]),
  e("🍔", "hamburger", "Food & Travel", ["burger", "food"]),
  e("🍟", "french fries", "Food & Travel", ["fries", "food"]),
  e("🌮", "taco", "Food & Travel", ["food"]),
  e("🍣", "sushi", "Food & Travel", ["food", "japan"]),
  e("🍜", "steaming bowl", "Food & Travel", ["ramen", "noodles"]),
  e("🍩", "doughnut", "Food & Travel", ["donut", "sweet"]),
  e("🍪", "cookie", "Food & Travel", ["sweet", "snack"]),
  e("🍫", "chocolate bar", "Food & Travel", ["sweet", "candy"]),
  e("🍎", "red apple", "Food & Travel", ["fruit"]),
  e("🍓", "strawberry", "Food & Travel", ["fruit", "berry"]),
  e("🥑", "avocado", "Food & Travel", ["fruit", "guac"]),
  e("🍋", "lemon", "Food & Travel", ["citrus", "sour"]),
  e("🌶️", "hot pepper", "Food & Travel", ["spicy", "chili"]),
  e("🚗", "automobile", "Food & Travel", ["car", "drive"]),
  e("🚕", "taxi", "Food & Travel", ["cab", "car"]),
  e("✈️", "airplane", "Food & Travel", ["flight", "travel"]),
  e("🛸", "flying saucer", "Food & Travel", ["ufo", "alien"]),
  e("🚂", "locomotive", "Food & Travel", ["train"]),
  e("🚢", "ship", "Food & Travel", ["boat", "cruise"]),
  e("🚲", "bicycle", "Food & Travel", ["bike", "ride"]),
  e("🏠", "house", "Food & Travel", ["home"]),
  e("🏢", "office building", "Food & Travel", ["work", "office"]),
  e("🌍", "globe", "Food & Travel", ["earth", "world"]),
  e("🗺️", "world map", "Food & Travel", ["map", "travel"]),
];

export function searchEmojiCatalog(
  query: string,
  category?: EmojiCategory | "All"
): EmojiCatalogEntry[] {
  const q = query.trim().toLowerCase();
  return OFFLINE_EMOJI_CATALOG.filter((entry) => {
    if (category && category !== "All" && entry.category !== category) {
      return false;
    }
    if (!q) return true;
    if (entry.emoji === q) return true;
    if (entry.name.toLowerCase().includes(q)) return true;
    return entry.keywords.some((kw) => kw.toLowerCase().includes(q));
  });
}

export function searchEmojiShortcodes(
  query: string,
  recentEmojis: readonly string[],
  limit: number = 8
): EmojiCatalogEntry[] {
  const q = query.trim().toLowerCase().replace(/[_-]+/g, " ");
  if (!q || limit <= 0) return [];

  const recentRank = new Map<string, number>();
  recentEmojis.forEach((emoji, idx) => {
    if (!recentRank.has(emoji)) recentRank.set(emoji, idx);
  });

  const scored: Array<{ entry: EmojiCatalogEntry; tier: number; recent: number; idx: number }> = [];
  for (let idx = 0; idx < OFFLINE_EMOJI_CATALOG.length; idx++) {
    const entry = OFFLINE_EMOJI_CATALOG[idx];
    const name = entry.name.toLowerCase();
    let tier = -1;
    if (name === q) {
      tier = 0;
    } else if (name.startsWith(q)) {
      tier = 1;
    } else if (entry.keywords.some((kw) => {
      const k = kw.toLowerCase();
      return k === q || k.startsWith(q);
    })) {
      tier = 2;
    } else if (name.includes(q) || entry.keywords.some((kw) => kw.toLowerCase().includes(q))) {
      tier = 3;
    }
    if (tier !== -1) {
      scored.push({
        entry,
        tier,
        recent: recentRank.get(entry.emoji) ?? Number.MAX_SAFE_INTEGER,
        idx,
      });
    }
  }

  scored.sort((a, b) => a.tier - b.tier || a.recent - b.recent || a.idx - b.idx);
  return scored.slice(0, limit).map((s) => s.entry);
}
