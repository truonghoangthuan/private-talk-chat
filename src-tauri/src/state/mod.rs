use std::collections::HashMap;
use std::num::NonZeroUsize;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use lru::LruCache;
use uuid::Uuid;

use crate::supabase::ProfileRow;

pub mod media_cache;

const PROFILE_TTL: Duration = Duration::from_secs(300);
const AVATAR_CACHE_CAP: usize = 128;

#[derive(Clone)]
struct CachedProfile {
    row: ProfileRow,
    fetched_at: Instant,
}

/// Bounded-TTL in-memory cache of public `ProfileRow` entries to avoid N+1 profile queries.
pub struct ProfileCache {
    inner: Mutex<HashMap<Uuid, CachedProfile>>,
}

impl Default for ProfileCache {
    fn default() -> Self {
        Self::new()
    }
}

impl ProfileCache {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(HashMap::new()),
        }
    }

    pub fn get(&self, user_id: Uuid) -> Option<ProfileRow> {
        let now = Instant::now();
        let mut guard = self.inner.lock().expect("profile cache mutex");
        match guard.get(&user_id) {
            Some(entry) if now.duration_since(entry.fetched_at) < PROFILE_TTL => {
                Some(entry.row.clone())
            }
            Some(_) => {
                guard.remove(&user_id);
                None
            }
            None => None,
        }
    }

    pub fn get_many(&self, user_ids: &[Uuid]) -> (HashMap<Uuid, ProfileRow>, Vec<Uuid>) {
        let now = Instant::now();
        let mut guard = self.inner.lock().expect("profile cache mutex");
        let mut hits = HashMap::new();
        let mut misses = Vec::new();
        for &uid in user_ids {
            if let Some(entry) = guard.get(&uid) {
                if now.duration_since(entry.fetched_at) < PROFILE_TTL {
                    hits.insert(uid, entry.row.clone());
                    continue;
                }
                guard.remove(&uid);
            }
            if !misses.contains(&uid) {
                misses.push(uid);
            }
        }
        (hits, misses)
    }

    pub fn insert(&self, row: ProfileRow) {
        let mut guard = self.inner.lock().expect("profile cache mutex");
        guard.insert(
            row.id,
            CachedProfile {
                row,
                fetched_at: Instant::now(),
            },
        );
    }

    pub fn insert_many(&self, rows: &[ProfileRow]) {
        let now = Instant::now();
        let mut guard = self.inner.lock().expect("profile cache mutex");
        for row in rows {
            guard.insert(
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
        guard.remove(&user_id);
    }

    pub fn clear(&self) {
        let mut guard = self.inner.lock().expect("profile cache mutex");
        guard.clear();
    }
}

/// Bounded LRU cache mapping `avatar_path` -> `data:<mime>;base64,...`.
pub struct AvatarCache {
    inner: Mutex<LruCache<String, String>>,
}

impl Default for AvatarCache {
    fn default() -> Self {
        Self::new()
    }
}

impl AvatarCache {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(LruCache::new(
                NonZeroUsize::new(AVATAR_CACHE_CAP).expect("non-zero"),
            )),
        }
    }

    pub fn get(&self, avatar_path: &str) -> Option<String> {
        let mut guard = self.inner.lock().expect("avatar cache mutex");
        guard.get(avatar_path).cloned()
    }

    pub fn insert(&self, avatar_path: String, data_url: String) {
        let mut guard = self.inner.lock().expect("avatar cache mutex");
        guard.put(avatar_path, data_url);
    }

    pub fn invalidate(&self, avatar_path: &str) {
        let mut guard = self.inner.lock().expect("avatar cache mutex");
        guard.pop(avatar_path);
    }

    pub fn clear(&self) {
        let mut guard = self.inner.lock().expect("avatar cache mutex");
        guard.clear();
    }
}
