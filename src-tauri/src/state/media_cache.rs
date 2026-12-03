use std::num::NonZeroUsize;
use std::sync::Mutex;

use chrono::{DateTime, Utc};
use lru::LruCache;
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::crypto::aead::AttachmentMetadata;

const MAX_CACHE_ENTRIES: usize = 64;
const MAX_CACHE_BYTES: usize = 150 * 1024 * 1024; // 150 MiB ceiling
const MAX_DESCRIPTOR_ENTRIES: usize = 512;

#[derive(Clone)]
pub struct MediaCacheEntry {
    pub mime_type: String,
    pub bytes: Zeroizing<Vec<u8>>,
    pub expires_at: Option<DateTime<Utc>>,
}

#[derive(Clone)]
pub struct MediaDescriptor {
    pub epoch: i32,
    pub media_object_path: String,
    pub attachment: AttachmentMetadata,
    pub expires_at: Option<DateTime<Utc>>,
}

/// Bounded LRU cache storing verified attachment descriptors for lazy on-demand decryption.
pub struct MediaDescriptorCache {
    inner: Mutex<LruCache<String, MediaDescriptor>>,
}

impl Default for MediaDescriptorCache {
    fn default() -> Self {
        Self::new()
    }
}

impl MediaDescriptorCache {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(LruCache::new(
                NonZeroUsize::new(MAX_DESCRIPTOR_ENTRIES).expect("non-zero"),
            )),
        }
    }

    pub fn insert(&self, conversation_id: Uuid, message_id: Uuid, desc: MediaDescriptor) {
        let key = DecryptedMediaCache::cache_key(conversation_id, message_id);
        let mut guard = self.inner.lock().expect("media descriptor cache mutex");
        guard.put(key, desc);
    }

    pub fn get(&self, conversation_id: Uuid, message_id: Uuid) -> Option<MediaDescriptor> {
        let key = DecryptedMediaCache::cache_key(conversation_id, message_id);
        let mut guard = self.inner.lock().expect("media descriptor cache mutex");
        guard.get(&key).cloned()
    }

    pub fn remove(&self, conversation_id: Uuid, message_id: Uuid) {
        let key = DecryptedMediaCache::cache_key(conversation_id, message_id);
        let mut guard = self.inner.lock().expect("media descriptor cache mutex");
        guard.pop(&key);
    }

    pub fn remove_conversation(&self, conversation_id: Uuid) {
        let prefix = format!("{conversation_id}/");
        let mut guard = self.inner.lock().expect("media descriptor cache mutex");
        let keys: Vec<String> = guard
            .iter()
            .filter(|(k, _)| k.starts_with(&prefix))
            .map(|(k, _)| k.clone())
            .collect();
        for k in keys {
            guard.pop(&k);
        }
    }

    pub fn clear(&self) {
        let mut guard = self.inner.lock().expect("media descriptor cache mutex");
        guard.clear();
    }

    pub fn evict_expired(&self, now: DateTime<Utc>) -> Vec<(Uuid, Uuid)> {
        let mut guard = self.inner.lock().expect("media descriptor cache mutex");
        let expired: Vec<String> = guard
            .iter()
            .filter(|(_, d)| d.expires_at.is_some_and(|exp| exp <= now))
            .map(|(k, _)| k.clone())
            .collect();
        let mut out = Vec::with_capacity(expired.len());
        for k in expired {
            guard.pop(&k);
            if let Some((c, m)) = parse_cache_key(&k) {
                out.push((c, m));
            }
        }
        out
    }
}

fn parse_cache_key(key: &str) -> Option<(Uuid, Uuid)> {
    let (c, m) = key.split_once('/')?;
    Some((Uuid::parse_str(c).ok()?, Uuid::parse_str(m).ok()?))
}

struct InnerCache {
    lru: LruCache<String, MediaCacheEntry>,
    total_bytes: usize,
}

/// Thread-safe in-memory LRU cache for decrypted media served via `privatetalk-media://`.
/// Uses `Zeroizing<Vec<u8>>` so evicted or cleared entries zero memory on drop.
pub struct DecryptedMediaCache {
    inner: Mutex<InnerCache>,
}

impl Default for DecryptedMediaCache {
    fn default() -> Self {
        Self::new()
    }
}

impl DecryptedMediaCache {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(InnerCache {
                lru: LruCache::new(NonZeroUsize::new(MAX_CACHE_ENTRIES).expect("non-zero")),
                total_bytes: 0,
            }),
        }
    }

    pub fn cache_key(conversation_id: Uuid, message_id: Uuid) -> String {
        format!("{conversation_id}/{message_id}")
    }

    pub fn insert(
        &self,
        conversation_id: Uuid,
        message_id: Uuid,
        mime_type: String,
        bytes: Zeroizing<Vec<u8>>,
    ) {
        self.insert_with_expiry(conversation_id, message_id, mime_type, bytes, None);
    }

    pub fn insert_with_expiry(
        &self,
        conversation_id: Uuid,
        message_id: Uuid,
        mime_type: String,
        bytes: Zeroizing<Vec<u8>>,
        expires_at: Option<DateTime<Utc>>,
    ) {
        let key = Self::cache_key(conversation_id, message_id);
        let entry_size = bytes.len();
        if entry_size > MAX_CACHE_BYTES {
            return;
        }

        let mut guard = self.inner.lock().expect("media cache mutex");
        if let Some(prev) = guard.lru.pop(&key) {
            guard.total_bytes = guard.total_bytes.saturating_sub(prev.bytes.len());
        }

        while guard.total_bytes + entry_size > MAX_CACHE_BYTES {
            if let Some((_, evicted)) = guard.lru.pop_lru() {
                guard.total_bytes = guard.total_bytes.saturating_sub(evicted.bytes.len());
            } else {
                break;
            }
        }

        if let Some((_, evicted)) = guard.lru.push(
            key,
            MediaCacheEntry {
                mime_type,
                bytes,
                expires_at,
            },
        ) {
            guard.total_bytes = guard.total_bytes.saturating_sub(evicted.bytes.len());
        }
        guard.total_bytes += entry_size;
    }

    pub fn get(&self, conversation_id: Uuid, message_id: Uuid) -> Option<MediaCacheEntry> {
        let key = Self::cache_key(conversation_id, message_id);
        let mut guard = self.inner.lock().expect("media cache mutex");
        guard.lru.get(&key).cloned()
    }

    pub fn remove(&self, conversation_id: Uuid, message_id: Uuid) {
        let key = Self::cache_key(conversation_id, message_id);
        let mut guard = self.inner.lock().expect("media cache mutex");
        if let Some(removed) = guard.lru.pop(&key) {
            guard.total_bytes = guard.total_bytes.saturating_sub(removed.bytes.len());
        }
    }

    pub fn remove_conversation(&self, conversation_id: Uuid) {
        let prefix = format!("{conversation_id}/");
        let mut guard = self.inner.lock().expect("media cache mutex");
        let keys: Vec<String> = guard
            .lru
            .iter()
            .filter(|(k, _)| k.starts_with(&prefix))
            .map(|(k, _)| k.clone())
            .collect();
        for k in keys {
            if let Some(removed) = guard.lru.pop(&k) {
                guard.total_bytes = guard.total_bytes.saturating_sub(removed.bytes.len());
            }
        }
    }

    pub fn clear(&self) {
        let mut guard = self.inner.lock().expect("media cache mutex");
        guard.lru.clear();
        guard.total_bytes = 0;
    }

    pub fn total_bytes(&self) -> usize {
        let guard = self.inner.lock().expect("media cache mutex");
        guard.total_bytes
    }

    pub fn evict_expired(&self, now: DateTime<Utc>) -> Vec<(Uuid, Uuid)> {
        let mut guard = self.inner.lock().expect("media cache mutex");
        let expired: Vec<String> = guard
            .lru
            .iter()
            .filter(|(_, entry)| entry.expires_at.is_some_and(|exp| exp <= now))
            .map(|(k, _)| k.clone())
            .collect();
        let mut out = Vec::with_capacity(expired.len());
        for k in expired {
            if let Some(removed) = guard.lru.pop(&k) {
                guard.total_bytes = guard.total_bytes.saturating_sub(removed.bytes.len());
            }
            if let Some((c, m)) = parse_cache_key(&k) {
                out.push((c, m));
            }
        }
        out
    }
}
