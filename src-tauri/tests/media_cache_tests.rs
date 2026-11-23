use private_talk_lib::crypto::aead::AttachmentMetadata;
use private_talk_lib::state::media_cache::{DecryptedMediaCache, MediaDescriptor, MediaDescriptorCache};
use uuid::Uuid;
use zeroize::Zeroizing;

#[test]
fn decrypted_media_cache_tracks_exact_bytes_across_75_inserts_and_evictions() {
    let cache = DecryptedMediaCache::new();
    let cid = Uuid::new_v4();
    let mut ids = Vec::with_capacity(75);

    for i in 0..75usize {
        let mid = Uuid::new_v4();
        ids.push(mid);
        let payload = Zeroizing::new(vec![(i & 0xFF) as u8; 1024]);
        cache.insert(cid, mid, "image/png".to_string(), payload);
    }

    // LRU retains the newest 64 items, each 1024 bytes -> exact 65_536 total_bytes (zero drift).
    assert_eq!(cache.total_bytes(), 64 * 1024);

    for old_id in &ids[..11] {
        assert!(cache.get(cid, *old_id).is_none(), "oldest 11 entries must be evicted");
    }
    for recent_id in &ids[11..] {
        assert!(cache.get(cid, *recent_id).is_some(), "latest 64 entries must stay cached");
    }

    // Replacing an existing entry updates byte accounting cleanly.
    let target = ids[74];
    cache.insert(cid, target, "image/png".to_string(), Zeroizing::new(vec![9u8; 2048]));
    assert_eq!(cache.total_bytes(), 63 * 1024 + 2048);

    cache.remove(cid, target);
    assert_eq!(cache.total_bytes(), 63 * 1024);

    cache.clear();
    assert_eq!(cache.total_bytes(), 0);
}

#[test]
fn media_descriptor_cache_stores_evicts_and_clears_descriptors() {
    let desc_cache = MediaDescriptorCache::new();
    let cid = Uuid::new_v4();
    let mid = Uuid::new_v4();

    desc_cache.insert(
        cid,
        mid,
        MediaDescriptor {
            epoch: 2,
            media_object_path: format!("{cid}/{mid}.enc"),
            attachment: AttachmentMetadata {
                mime_type: "image/png".to_string(),
                file_name: "shot.png".to_string(),
                size_bytes: 512,
                media_nonce: "nonce".to_string(),
                media_sha256: "sha".to_string(),
            },
        },
    );

    let got = desc_cache.get(cid, mid).expect("descriptor cached");
    assert_eq!(got.epoch, 2);
    assert_eq!(got.attachment.file_name, "shot.png");

    desc_cache.remove(cid, mid);
    assert!(desc_cache.get(cid, mid).is_none());

    desc_cache.insert(cid, mid, got);
    desc_cache.clear();
    assert!(desc_cache.get(cid, mid).is_none());
}
