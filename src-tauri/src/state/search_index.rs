use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use chrono::{DateTime, Utc};
use lru::LruCache;
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::commands::{MessageDto, SearchHitDto};
use crate::crypto::aead::DecryptionStatus;

pub const DEFAULT_MAX_INDEXED_MESSAGES: usize = 10_000;
pub const DEFAULT_MAX_INDEXED_BYTES: usize = 32 * 1024 * 1024;

pub struct IndexedMessage {
    pub message_id: Uuid,
    pub conversation_id: Uuid,
    pub sender_id: Uuid,
    pub sender_display_name: String,
    pub created_at: DateTime<Utc>,
    pub text: Zeroizing<String>,
    pub text_lower: Zeroizing<String>,
    pub file_name: Option<Zeroizing<String>>,
    pub file_name_lower: Option<Zeroizing<String>>,
}

impl IndexedMessage {
    pub fn approx_bytes(&self) -> usize {
        self.text.len()
            + self.text_lower.len()
            + self.file_name.as_ref().map_or(0, |s| s.len())
            + self.file_name_lower.as_ref().map_or(0, |s| s.len())
            + self.sender_display_name.len()
            + 128
    }
}

struct SearchIndexInner {
    entries: LruCache<(Uuid, Uuid), IndexedMessage>,
    by_conv: HashMap<Uuid, HashSet<Uuid>>,
    total_bytes: usize,
    max_entries: usize,
    max_bytes: usize,
    fully_synced: HashSet<Uuid>,
    oldest_cursor: HashMap<Uuid, (DateTime<Utc>, Uuid)>,
    hydrated_count: HashMap<Uuid, usize>,
}

impl SearchIndexInner {
    fn new(max_entries: usize, max_bytes: usize) -> Self {
        Self {
            entries: LruCache::unbounded(),
            by_conv: HashMap::new(),
            total_bytes: 0,
            max_entries,
            max_bytes,
            fully_synced: HashSet::new(),
            oldest_cursor: HashMap::new(),
            hydrated_count: HashMap::new(),
        }
    }

    fn insert_entry(&mut self, entry: IndexedMessage) {
        let key = (entry.conversation_id, entry.message_id);
        let new_bytes = entry.approx_bytes();
        if self.max_entries == 0 || new_bytes > self.max_bytes {
            self.remove_entry(key.0, key.1);
            return;
        }
        if let Some(old) = self.entries.pop(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(old.approx_bytes());
        } else {
            self.by_conv.entry(key.0).or_default().insert(key.1);
        }
        self.total_bytes = self.total_bytes.saturating_add(new_bytes);
        self.entries.put(key, entry);

        while self.entries.len() > self.max_entries || self.total_bytes > self.max_bytes {
            let Some(((ev_cid, ev_mid), evicted)) = self.entries.pop_lru() else {
                break;
            };
            self.total_bytes = self.total_bytes.saturating_sub(evicted.approx_bytes());
            if let Some(set) = self.by_conv.get_mut(&ev_cid) {
                set.remove(&ev_mid);
                if set.is_empty() {
                    self.by_conv.remove(&ev_cid);
                }
            }
        }
    }

    fn remove_entry(&mut self, cid: Uuid, mid: Uuid) {
        if let Some(old) = self.entries.pop(&(cid, mid)) {
            self.total_bytes = self.total_bytes.saturating_sub(old.approx_bytes());
        }
        if let Some(set) = self.by_conv.get_mut(&cid) {
            set.remove(&mid);
            if set.is_empty() {
                self.by_conv.remove(&cid);
            }
        }
    }
}

/// Strictly RAM-only search index storing `Zeroizing<String>` entries for verified messages.
/// Never persisted to disk; cleared on Quick Lock and Sign Out.
pub struct SearchIndex {
    inner: Mutex<SearchIndexInner>,
}

impl Default for SearchIndex {
    fn default() -> Self {
        Self::new()
    }
}

impl SearchIndex {
    pub fn new() -> Self {
        Self::with_limits(DEFAULT_MAX_INDEXED_MESSAGES, DEFAULT_MAX_INDEXED_BYTES)
    }

    pub fn with_limits(max_entries: usize, max_bytes: usize) -> Self {
        Self {
            inner: Mutex::new(SearchIndexInner::new(max_entries, max_bytes)),
        }
    }

    pub fn entry_count(&self) -> usize {
        self.inner.lock().expect("search index mutex").entries.len()
    }

    pub fn total_bytes(&self) -> usize {
        self.inner.lock().expect("search index mutex").total_bytes
    }

    pub fn upsert_indexed(&self, entry: IndexedMessage) {
        let mut guard = self.inner.lock().expect("search index mutex");
        guard.insert_entry(entry);
    }

    pub fn upsert_dto(&self, dto: &MessageDto) {
        let Ok(cid) = Uuid::parse_str(&dto.conversation_id) else {
            return;
        };
        let Ok(mid) = Uuid::parse_str(&dto.id) else {
            return;
        };
        if dto.status != DecryptionStatus::Verified || dto.is_removed {
            self.remove_message(cid, mid);
            return;
        }
        let Ok(sid) = Uuid::parse_str(&dto.sender_id) else {
            return;
        };
        let text_raw = dto.text.as_deref().unwrap_or("");
        let file_raw = dto.attachment.as_ref().map(|a| a.file_name.as_str());
        if text_raw.is_empty() && file_raw.is_none() {
            return;
        }

        let entry = IndexedMessage {
            message_id: mid,
            conversation_id: cid,
            sender_id: sid,
            sender_display_name: dto.sender_display_name.clone(),
            created_at: dto.created_at,
            text: Zeroizing::new(text_raw.to_string()),
            text_lower: Zeroizing::new(text_raw.to_lowercase()),
            file_name: file_raw.map(|f| Zeroizing::new(f.to_string())),
            file_name_lower: file_raw.map(|f| Zeroizing::new(f.to_lowercase())),
        };

        let mut guard = self.inner.lock().expect("search index mutex");
        guard.insert_entry(entry);
    }

    pub fn upsert_dtos(&self, dtos: &[MessageDto]) {
        let mut guard = self.inner.lock().expect("search index mutex");
        for dto in dtos {
            let Ok(cid) = Uuid::parse_str(&dto.conversation_id) else {
                continue;
            };
            let Ok(mid) = Uuid::parse_str(&dto.id) else {
                continue;
            };
            if dto.status != DecryptionStatus::Verified || dto.is_removed {
                guard.remove_entry(cid, mid);
                continue;
            }
            let Ok(sid) = Uuid::parse_str(&dto.sender_id) else {
                continue;
            };
            let text_raw = dto.text.as_deref().unwrap_or("");
            let file_raw = dto.attachment.as_ref().map(|a| a.file_name.as_str());
            if text_raw.is_empty() && file_raw.is_none() {
                continue;
            }
            guard.insert_entry(IndexedMessage {
                message_id: mid,
                conversation_id: cid,
                sender_id: sid,
                sender_display_name: dto.sender_display_name.clone(),
                created_at: dto.created_at,
                text: Zeroizing::new(text_raw.to_string()),
                text_lower: Zeroizing::new(text_raw.to_lowercase()),
                file_name: file_raw.map(|f| Zeroizing::new(f.to_string())),
                file_name_lower: file_raw.map(|f| Zeroizing::new(f.to_lowercase())),
            });
        }
    }

    pub fn remove_message(&self, conversation_id: Uuid, message_id: Uuid) {
        let mut guard = self.inner.lock().expect("search index mutex");
        guard.remove_entry(conversation_id, message_id);
    }

    pub fn remove_conversation(&self, conversation_id: Uuid) {
        let mut guard = self.inner.lock().expect("search index mutex");
        if let Some(mids) = guard.by_conv.remove(&conversation_id) {
            for mid in mids {
                if let Some(old) = guard.entries.pop(&(conversation_id, mid)) {
                    guard.total_bytes = guard.total_bytes.saturating_sub(old.approx_bytes());
                }
            }
        }
        guard.fully_synced.remove(&conversation_id);
        guard.oldest_cursor.remove(&conversation_id);
        guard.hydrated_count.remove(&conversation_id);
    }

    pub fn is_fully_synced(&self, conversation_id: Uuid) -> bool {
        self.inner
            .lock()
            .expect("search index mutex")
            .fully_synced
            .contains(&conversation_id)
    }

    pub fn hydrated_count(&self, conversation_id: Uuid) -> usize {
        self.inner
            .lock()
            .expect("search index mutex")
            .hydrated_count
            .get(&conversation_id)
            .copied()
            .unwrap_or(0)
    }

    pub fn oldest_cursor(&self, conversation_id: Uuid) -> Option<(DateTime<Utc>, Uuid)> {
        self.inner
            .lock()
            .expect("search index mutex")
            .oldest_cursor
            .get(&conversation_id)
            .copied()
    }

    pub fn mark_page_synced(
        &self,
        conversation_id: Uuid,
        oldest: Option<(DateTime<Utc>, Uuid)>,
        page_len: usize,
        reached_end: bool,
    ) {
        let mut guard = self.inner.lock().expect("search index mutex");
        if let Some((ts, id)) = oldest {
            guard
                .oldest_cursor
                .entry(conversation_id)
                .and_modify(|cur| {
                    if (ts, id) < *cur {
                        *cur = (ts, id);
                    }
                })
                .or_insert((ts, id));
        }
        *guard.hydrated_count.entry(conversation_id).or_insert(0) += page_len;
        if reached_end {
            guard.fully_synced.insert(conversation_id);
        }
    }

    pub fn search(
        &self,
        query: &str,
        conversation_id: Option<Uuid>,
        limit: usize,
    ) -> (Vec<SearchHitDto>, usize) {
        let q = query.trim().to_lowercase();
        if q.is_empty() {
            return (Vec::new(), 0);
        }

        let guard = self.inner.lock().expect("search index mutex");
        let mut matches: Vec<&IndexedMessage> = Vec::new();
        match conversation_id {
            Some(cid) => {
                if let Some(mids) = guard.by_conv.get(&cid) {
                    for mid in mids {
                        if let Some(msg) = guard.entries.peek(&(cid, *mid)) {
                            if msg_matches(msg, &q) {
                                matches.push(msg);
                            }
                        }
                    }
                }
            }
            None => {
                for (_, msg) in guard.entries.iter() {
                    if msg_matches(msg, &q) {
                        matches.push(msg);
                    }
                }
            }
        }

        matches.sort_by(|a, b| {
            b.created_at
                .cmp(&a.created_at)
                .then_with(|| b.message_id.cmp(&a.message_id))
        });
        let total_matches = matches.len();
        let hits = matches
            .into_iter()
            .take(limit)
            .map(|msg| {
                let matched_file_name = msg
                    .file_name
                    .as_ref()
                    .zip(msg.file_name_lower.as_ref())
                    .and_then(|(orig, low)| {
                        if low.contains(&q) {
                            Some(orig.to_string())
                        } else {
                            None
                        }
                    });
                let snippet = build_snippet(&msg.text, &msg.text_lower, &q, matched_file_name.as_deref());
                SearchHitDto {
                    conversation_id: msg.conversation_id.to_string(),
                    message_id: msg.message_id.to_string(),
                    sender_id: msg.sender_id.to_string(),
                    sender_display_name: msg.sender_display_name.clone(),
                    created_at: msg.created_at,
                    snippet,
                    matched_file_name,
                }
            })
            .collect();

        (hits, total_matches)
    }

    pub fn clear(&self) {
        let mut guard = self.inner.lock().expect("search index mutex");
        guard.entries.clear();
        guard.by_conv.clear();
        guard.total_bytes = 0;
        guard.fully_synced.clear();
        guard.oldest_cursor.clear();
        guard.hydrated_count.clear();
    }
}

fn msg_matches(msg: &IndexedMessage, query_lower: &str) -> bool {
    msg.text_lower.contains(query_lower)
        || msg
            .file_name_lower
            .as_ref()
            .is_some_and(|f| f.contains(query_lower))
}

fn build_snippet(
    text: &str,
    text_lower: &str,
    query_lower: &str,
    matched_file: Option<&str>,
) -> String {
    if text.is_empty() {
        return matched_file.map(ToString::to_string).unwrap_or_default();
    }
    if let Some(byte_idx) = text_lower.find(query_lower) {
        // Slice safely on char boundaries around the match.
        let char_idx = text_lower[..byte_idx].chars().count();
        let start_char = char_idx.saturating_sub(32);
        let chars: Vec<char> = text.chars().collect();
        let end_char = (start_char + 120).min(chars.len());
        let mut out: String = chars[start_char..end_char].iter().collect();
        if start_char > 0 {
            out.insert_str(0, "...");
        }
        if end_char < chars.len() {
            out.push_str("...");
        }
        return out;
    }
    let truncated: String = text.chars().take(120).collect();
    if text.chars().count() > 120 {
        format!("{truncated}...")
    } else {
        truncated
    }
}
