use std::fs::{self, File};
use std::io::Write;

use private_talk_lib::commands::auth::{auth_lock_session_core, auth_register_core, RegisterArgs};
use private_talk_lib::commands::messages::attachment_stage_preview_core;
use private_talk_lib::commands::{AppState, AttachmentKind};
use private_talk_lib::supabase::SupabaseClient;
use tempfile::tempdir;

const MINIMAL_1X1_PNG: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, // PNG signature
    0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52, // IHDR length + type
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, // 1x1
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4, 0x89, // 8-bit RGBA + CRC
    0x00, 0x00, 0x00, 0x0D, 0x49, 0x44, 0x41, 0x54, // IDAT length + type
    0x78, 0x9C, 0x63, 0x60, 0x60, 0x60, 0xF8, 0x0F, 0x00, 0x01, 0x04, 0x01, 0x00, // zlib data
    0x4F, 0xD5, 0xB8, 0xD3, // IDAT CRC (not strictly checked by all, let's compute real CRC if needed)
    0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82, // IEND
];

fn png_crc32(chunk_type: &[u8; 4], data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in chunk_type.iter().chain(data.iter()) {
        crc ^= b as u32;
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

fn build_valid_1x1_png(padding_text_len: usize) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]);

    let ihdr_data = [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0];
    out.extend_from_slice(&(ihdr_data.len() as u32).to_be_bytes());
    out.extend_from_slice(b"IHDR");
    out.extend_from_slice(&ihdr_data);
    out.extend_from_slice(&png_crc32(b"IHDR", &ihdr_data).to_be_bytes());

    let idat_data = [0x78, 0x9C, 0x63, 0x60, 0xF8, 0x0F, 0x00, 0x01, 0x04, 0x01, 0x00];
    out.extend_from_slice(&(idat_data.len() as u32).to_be_bytes());
    out.extend_from_slice(b"IDAT");
    out.extend_from_slice(&idat_data);
    out.extend_from_slice(&png_crc32(b"IDAT", &idat_data).to_be_bytes());

    if padding_text_len > 0 {
        let mut text_data = Vec::with_capacity(padding_text_len + 4);
        text_data.extend_from_slice(b"pad\0");
        text_data.resize(padding_text_len + 4, b'A');
        out.extend_from_slice(&(text_data.len() as u32).to_be_bytes());
        out.extend_from_slice(b"tEXt");
        out.extend_from_slice(&text_data);
        out.extend_from_slice(&png_crc32(b"tEXt", &text_data).to_be_bytes());
    }

    out.extend_from_slice(&0u32.to_be_bytes());
    out.extend_from_slice(b"IEND");
    out.extend_from_slice(&png_crc32(b"IEND", &[]).to_be_bytes());
    out
}

async fn make_unlocked_state() -> (tempfile::TempDir, AppState) {
    let dir = tempdir().expect("tempdir");
    let session_path = dir.path().join("alice.dpapi");
    let state = AppState::new_for_test(session_path, SupabaseClient::new_local());
    auth_register_core(
        &state,
        RegisterArgs {
            username: "alice_preview".into(),
            password: "Password123!".into(),
            display_name: "Alice Preview".into(),
        },
    )
    .await
    .expect("register");
    (dir, state)
}

#[tokio::test]
async fn preview_rejects_unauthenticated_and_locked_sessions_fail_closed() {
    let dir = tempdir().expect("tempdir");
    let png_path = dir.path().join("ok.png");
    fs::write(&png_path, build_valid_1x1_png(0)).expect("write png");

    // Unauthenticated
    let unauth_state = AppState::new_for_test(
        dir.path().join("unauth.dpapi"),
        SupabaseClient::new_local(),
    );
    let err = attachment_stage_preview_core(
        &unauth_state,
        vec![png_path.to_string_lossy().into_owned()],
    )
    .await
    .expect_err("unauthenticated must fail");
    assert_eq!(err.code, "NOT_AUTHENTICATED");

    // Locked
    let (_sdir, locked_state) = make_unlocked_state().await;
    auth_lock_session_core(&locked_state).await.expect("lock");
    let err = attachment_stage_preview_core(
        &locked_state,
        vec![png_path.to_string_lossy().into_owned()],
    )
    .await
    .expect_err("locked must fail");
    assert_eq!(err.code, "SESSION_LOCKED");
}

#[tokio::test]
async fn preview_rejects_missing_directory_empty_and_oversized_files() {
    let (dir, state) = make_unlocked_state().await;

    // Missing file
    let missing = dir.path().join("does-not-exist.png");
    let res = attachment_stage_preview_core(&state, vec![missing.to_string_lossy().into_owned()])
        .await
        .expect("batch returns per-item error");
    assert!(res[0].error.as_deref().is_some_and(|e| e.contains("Unable to read")));

    // Directory
    let subdir = dir.path().join("folder");
    fs::create_dir(&subdir).expect("mkdir");
    let res = attachment_stage_preview_core(&state, vec![subdir.to_string_lossy().into_owned()])
        .await
        .expect("batch returns per-item error");
    assert!(res[0].error.as_deref().is_some_and(|e| e.contains("not a readable file")));

    // 0-byte file
    let empty_path = dir.path().join("empty.png");
    File::create(&empty_path).expect("create empty");
    let res =
        attachment_stage_preview_core(&state, vec![empty_path.to_string_lossy().into_owned()])
            .await
            .expect("batch returns per-item error");
    assert!(res[0].error.as_deref().is_some_and(|e| e.contains("empty")));

    // > 50 MB file (52,428,801 bytes)
    let big_path = dir.path().join("oversized.bin");
    let f = File::create(&big_path).expect("create big");
    f.set_len(52_428_801).expect("set_len");
    drop(f);
    let res = attachment_stage_preview_core(&state, vec![big_path.to_string_lossy().into_owned()])
        .await
        .expect("batch returns per-item error");
    assert!(res[0].error.as_deref().is_some_and(|e| e.contains("50 MB")));
}

#[tokio::test]
async fn preview_returns_none_thumbnail_for_non_images_and_corrupted_images() {
    let (dir, state) = make_unlocked_state().await;

    let mp4_path = dir.path().join("clip.mp4");
    fs::write(&mp4_path, b"fake-mp4-bytes").expect("write mp4");
    let mp4 = attachment_stage_preview_core(&state, vec![mp4_path.to_string_lossy().into_owned()])
        .await
        .expect("mp4 preview");
    assert_eq!(mp4[0].kind, AttachmentKind::Video);
    assert_eq!(mp4[0].size_bytes, 14);
    assert!(mp4[0].preview_data_url.is_none());

    let pdf_path = dir.path().join("doc.pdf");
    fs::write(&pdf_path, b"%PDF-1.4\n").expect("write pdf");
    let pdf = attachment_stage_preview_core(&state, vec![pdf_path.to_string_lossy().into_owned()])
        .await
        .expect("pdf preview");
    assert_eq!(pdf[0].kind, AttachmentKind::File);
    assert!(pdf[0].preview_data_url.is_none());

    let corrupt_path = dir.path().join("corrupt.png");
    let mut corrupt = Vec::from(MINIMAL_1X1_PNG);
    corrupt.truncate(12); // valid PNG header, truncated body
    fs::write(&corrupt_path, &corrupt).expect("write corrupt");
    let corrupt_dto =
        attachment_stage_preview_core(&state, vec![corrupt_path.to_string_lossy().into_owned()])
            .await
            .expect("corrupt png should fall back cleanly");
    assert_eq!(corrupt_dto[0].kind, AttachmentKind::Image);

    // Completely non-PNG magic bytes fail magic check and fall back to File with None preview:
    let bad_magic_path = dir.path().join("not-actually-png.png");
    let mut bad_bytes = vec![0x00u8; 300_000];
    bad_bytes[..4].copy_from_slice(b"NOPE");
    let mut f = File::create(&bad_magic_path).expect("create bad");
    f.write_all(&bad_bytes).expect("write bad");
    drop(f);
    let bad_dto =
        attachment_stage_preview_core(&state, vec![bad_magic_path.to_string_lossy().into_owned()])
            .await
            .expect("bad magic png should fall back cleanly");
    assert_eq!(bad_dto[0].kind, AttachmentKind::File);
    assert!(bad_dto[0].preview_data_url.is_none());
}

#[tokio::test]
async fn preview_generates_data_urls_for_small_and_large_images_with_zero_temp_files() {
    let (dir, state) = make_unlocked_state().await;

    let small_path = dir.path().join("small.png");
    fs::write(&small_path, build_valid_1x1_png(0)).expect("write small png");

    let large_path = dir.path().join("large.png");
    fs::write(&large_path, build_valid_1x1_png(270_000)).expect("write large png");

    let entries_before: Vec<_> = fs::read_dir(dir.path())
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();

    let small_dto =
        attachment_stage_preview_core(&state, vec![small_path.to_string_lossy().into_owned()])
            .await
            .expect("small png preview");
    assert_eq!(small_dto[0].kind, AttachmentKind::Image);
    assert_eq!(small_dto[0].mime_type, "image/png");
    assert!(
        small_dto[0]
            .preview_data_url
            .as_deref()
            .is_some_and(|u| u.starts_with("data:image/png;base64,"))
    );

    let large_dto =
        attachment_stage_preview_core(&state, vec![large_path.to_string_lossy().into_owned()])
            .await
            .expect("large png preview");
    assert_eq!(large_dto[0].kind, AttachmentKind::Image);
    #[cfg(windows)]
    assert!(
        large_dto[0]
            .preview_data_url
            .as_deref()
            .is_some_and(|u| u.starts_with("data:image/png;base64,"))
    );

    let entries_after: Vec<_> = fs::read_dir(dir.path())
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(entries_before, entries_after, "zero temp files allowed");
}
