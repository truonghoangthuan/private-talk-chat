use private_talk_lib::platform::notifications::{
    notification_chime_wav_bytes, should_request_window_attention,
};
use private_talk_lib::platform::tray::{composite_tray_unread_dot, format_tray_tooltip};

#[test]
fn tray_tooltip_formats_zero_singular_plural_and_overflow_counts() {
    assert_eq!(format_tray_tooltip(0), "Zahoo — Encrypted Desktop Chat");
    assert_eq!(format_tray_tooltip(1), "Zahoo — 1 unread message");
    assert_eq!(format_tray_tooltip(7), "Zahoo — 7 unread messages");
    assert_eq!(format_tray_tooltip(99), "Zahoo — 99 unread messages");
    assert_eq!(format_tray_tooltip(100), "Zahoo — 99+ unread messages");
}

#[test]
fn tray_unread_dot_composites_red_indicator_in_top_right_and_handles_invalid_input() {
    let w = 32u32;
    let h = 32u32;
    let base = vec![0u8; (w * h * 4) as usize];
    let badged = composite_tray_unread_dot(&base, w, h);
    assert_eq!(badged.len(), base.len());

    // Top-right quadrant must contain bright #EF4444 red dot pixels
    let mut red_top_right = 0usize;
    let mut non_zero_bottom_left = 0usize;
    for y in 0..h {
        for x in 0..w {
            let idx = ((y * w + x) * 4) as usize;
            let (r, g, b, a) = (badged[idx], badged[idx + 1], badged[idx + 2], badged[idx + 3]);
            if x >= w / 2 && y < h / 2 && r == 239 && g == 68 && b == 68 && a == 255 {
                red_top_right += 1;
            }
            if x < w / 2 && y >= h / 2 && a != 0 {
                non_zero_bottom_left += 1;
            }
        }
    }
    assert!(
        red_top_right >= 40,
        "expected visible red unread dot in top-right quadrant, got {red_top_right} pixels"
    );
    assert_eq!(
        non_zero_bottom_left, 0,
        "unread dot must not bleed into bottom-left quadrant"
    );

    // Mismatched buffer size fails safely without panicking
    let malformed = vec![1u8, 2, 3];
    assert_eq!(composite_tray_unread_dot(&malformed, 32, 32), malformed);
    assert!(composite_tray_unread_dot(&[], 0, 0).is_empty());
}

#[test]
fn embedded_chime_wav_is_valid_pcm_and_clearly_audible() {
    let bytes = notification_chime_wav_bytes();
    assert!(bytes.len() > 44, "WAV must contain RIFF header + PCM samples");
    assert_eq!(&bytes[0..4], b"RIFF");
    assert_eq!(&bytes[8..12], b"WAVE");
    assert_eq!(&bytes[12..16], b"fmt ");
    assert_eq!(&bytes[36..40], b"data");

    let audio_format = u16::from_le_bytes([bytes[20], bytes[21]]);
    let channels = u16::from_le_bytes([bytes[22], bytes[23]]);
    let sample_rate = u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]);
    let bits_per_sample = u16::from_le_bytes([bytes[34], bytes[35]]);
    let data_len = u32::from_le_bytes([bytes[40], bytes[41], bytes[42], bytes[43]]) as usize;

    assert_eq!(audio_format, 1, "must be uncompressed PCM for PlaySoundW");
    assert_eq!(channels, 1);
    assert_eq!(bits_per_sample, 16);
    assert_eq!(bytes.len(), 44 + data_len);

    let duration_ms = (data_len as u64 * 1000) / (sample_rate as u64 * channels as u64 * 2);
    assert!(
        duration_ms >= 300,
        "chime duration {duration_ms}ms too short to reliably hear"
    );

    let peak = bytes[44..]
        .chunks_exact(2)
        .map(|c| i16::from_le_bytes([c[0], c[1]]).unsigned_abs())
        .max()
        .unwrap_or(0);
    assert!(
        peak >= 22_000,
        "chime peak amplitude {peak}/32767 too quiet"
    );
}

#[test]
fn window_attention_requests_only_when_visible_and_unfocused() {
    assert!(should_request_window_attention(true, false));
    assert!(!should_request_window_attention(true, true));
    assert!(!should_request_window_attention(false, false));
    assert!(!should_request_window_attention(false, true));
}
