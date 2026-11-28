import chimeUrl from "../assets/notify-chime.wav";

let audioEl: HTMLAudioElement | null = null;

export function playNotificationChime(): void {
  try {
    if (!audioEl) {
      audioEl = new Audio(chimeUrl);
      audioEl.volume = 0.45;
    }
    audioEl.currentTime = 0;
    void audioEl.play().catch(() => {});
  } catch {
    // Ignore audio playback failures in restricted WebView environments.
  }
}
