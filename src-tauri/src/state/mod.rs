use std::collections::HashMap;
use std::num::NonZeroUsize;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use lru::LruCache;
use uuid::Uuid;

use crate::supabase::ProfileRow;

pub mod media_cache;
pub mod search_index;

const PROFILE_TTL: Duration = Duration::from_secs(300);
const PROFILE_CACHE_CAP: usize = 512;
const AVATAR_CACHE_CAP: usize = 64;
const AVATAR_CACHE_MAX_BYTES: usize = 32 * 1024 * 1024; // 32 MiB ceiling

#[derive(Clone)]
struct CachedProfile {
    row: ProfileRow,
    fetched_at: Instant,
}

/// Bounded LRU + TTL in-memory cache of public `ProfileRow` entries to avoid N+1 profile queries.
pub struct ProfileCache {
    inner: Mutex<LruCache<Uuid, CachedProfile>>,
}

impl Default for ProfileCache {
    fn default() -> Self {
        Self::new()
    }
}

impl ProfileCache {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(LruCache::new(
                NonZeroUsize::new(PROFILE_CACHE_CAP).expect("non-zero"),
            )),
        }
    }

    pub fn get(&self, user_id: Uuid) -> Option<ProfileRow> {
        let now = Instant::now();
        let mut guard = self.inner.lock().expect("profile cache mutex");
        let expired = match guard.peek(&user_id) {
            Some(entry) => now.duration_since(entry.fetched_at) >= PROFILE_TTL,
            None => return None,
        };
        if expired {
            guard.pop(&user_id);
            return None;
        }
        guard.get(&user_id).map(|e| e.row.clone())
    }

    pub fn get_many(&self, user_ids: &[Uuid]) -> (HashMap<Uuid, ProfileRow>, Vec<Uuid>) {
        let now = Instant::now();
        let mut guard = self.inner.lock().expect("profile cache mutex");
        let mut hits = HashMap::new();
        let mut misses = Vec::new();
        for &uid in user_ids {
            let status = guard
                .peek(&uid)
                .map(|entry| now.duration_since(entry.fetched_at) < PROFILE_TTL);
            match status {
                Some(true) => {
                    if let Some(entry) = guard.get(&uid) {
                        hits.insert(uid, entry.row.clone());
                        continue;
                    }
                }
                Some(false) => {
                    guard.pop(&uid);
                }
                None => {}
            }
            if !misses.contains(&uid) {
                misses.push(uid);
            }
        }
        (hits, misses)
    }

    pub fn insert(&self, row: ProfileRow) {
        self.insert_at(row, Instant::now());
    }

    pub fn insert_at(&self, row: ProfileRow, fetched_at: Instant) {
        let mut guard = self.inner.lock().expect("profile cache mutex");
        guard.put(row.id, CachedProfile { row, fetched_at });
    }

    pub fn insert_many(&self, rows: &[ProfileRow]) {
        let now = Instant::now();
        let mut guard = self.inner.lock().expect("profile cache mutex");
        for row in rows {
            guard.put(
                row.id,
                CachedProfile {
                    row: row.clone(),
                    fetched_at: now,
                },
            );
        }
    }

    pub fn invalidate(&self, user_id: Uuid) {
        let mut guard = self.inner.lock().expect("profile cache mutex");
        guard.pop(&user_id);
    }

    pub fn clear(&self) {
        let mut guard = self.inner.lock().expect("profile cache mutex");
        guard.clear();
    }

    pub fn len(&self) -> usize {
        let guard = self.inner.lock().expect("profile cache mutex");
        guard.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

#[derive(Clone)]
pub struct AvatarCacheEntry {
    pub mime_type: String,
    pub bytes: Vec<u8>,
}

struct AvatarInnerCache {
    lru: LruCache<String, AvatarCacheEntry>,
    total_bytes: usize,
}

/// Dedicated bounded LRU cache mapping `<user_id>/<filename>` -> raw avatar bytes + MIME.
pub struct AvatarCache {
    inner: Mutex<AvatarInnerCache>,
}

impl Default for AvatarCache {
    fn default() -> Self {
        Self::new()
    }
}

impl AvatarCache {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(AvatarInnerCache {
                lru: LruCache::new(NonZeroUsize::new(AVATAR_CACHE_CAP).expect("non-zero")),
                total_bytes: 0,
            }),
        }
    }

    pub fn get(&self, avatar_path: &str) -> Option<AvatarCacheEntry> {
        let mut guard = self.inner.lock().expect("avatar cache mutex");
        guard.lru.get(avatar_path).cloned()
    }

    pub fn insert(&self, avatar_path: String, mime_type: String, bytes: Vec<u8>) {
        let entry_size = bytes.len();
        if entry_size > AVATAR_CACHE_MAX_BYTES {
            return;
        }
        let mut guard = self.inner.lock().expect("avatar cache mutex");
        if let Some(prev) = guard.lru.pop(&avatar_path) {
            guard.total_bytes = guard.total_bytes.saturating_sub(prev.bytes.len());
        }
        while guard.total_bytes + entry_size > AVATAR_CACHE_MAX_BYTES {
            if let Some((_, evicted)) = guard.lru.pop_lru() {
                guard.total_bytes = guard.total_bytes.saturating_sub(evicted.bytes.len());
            } else {
                break;
            }
        }
        if let Some((_, evicted)) = guard
            .lru
            .push(avatar_path, AvatarCacheEntry { mime_type, bytes })
        {
            guard.total_bytes = guard.total_bytes.saturating_sub(evicted.bytes.len());
        }
        guard.total_bytes += entry_size;
    }

    pub fn invalidate(&self, avatar_path: &str) {
        let mut guard = self.inner.lock().expect("avatar cache mutex");
        if let Some(removed) = guard.lru.pop(avatar_path) {
            guard.total_bytes = guard.total_bytes.saturating_sub(removed.bytes.len());
        }
    }

    pub fn clear(&self) {
        let mut guard = self.inner.lock().expect("avatar cache mutex");
        guard.lru.clear();
        guard.total_bytes = 0;
    }

    pub fn total_bytes(&self) -> usize {
        let guard = self.inner.lock().expect("avatar cache mutex");
        guard.total_bytes
    }
}
