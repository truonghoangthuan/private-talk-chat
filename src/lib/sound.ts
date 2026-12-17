import chimeUrl from "../assets/notify-chime.wav";

export const NOTIFICATION_CHIME_VOLUME = 0.85;

let audioEl: HTMLAudioElement | null = null;

export function playNotificationChime(): void {
  try {
    if (!audioEl) {
      audioEl = new Audio(chimeUrl);
      audioEl.volume = NOTIFICATION_CHIME_VOLUME;
    }
    audioEl.currentTime = 0;
    void audioEl.play().catch(() => {});
  } catch {
    // Ignore audio playback failures in restricted WebView environments.
  }
}
