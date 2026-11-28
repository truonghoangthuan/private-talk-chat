use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use chrono::{DateTime, Utc};
use uuid::Uuid;
use zeroize::Zeroizing;

use crate::commands::{MessageDto, SearchHitDto};
use crate::crypto::aead::DecryptionStatus;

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

#[derive(Default)]
struct SearchIndexInner {
    by_conv: HashMap<Uuid, HashMap<Uuid, IndexedMessage>>,
    fully_synced: HashSet<Uuid>,
    oldest_synced_at: HashMap<Uuid, DateTime<Utc>>,
}

/// Strictly RAM-only search index storing `Zeroizing<String>` entries for verified messages.
/// Never persisted to disk; cleared on Quick Lock and Sign Out.
#[derive(Default)]
pub struct SearchIndex {
    inner: Mutex<SearchIndexInner>,
}

impl SearchIndex {
    pub fn new() -> Self {
        Self::default()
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
        guard.by_conv.entry(cid).or_default().insert(mid, entry);
    }

    pub fn upsert_dtos(&self, dtos: &[MessageDto]) {
        for dto in dtos {
            self.upsert_dto(dto);
        }
    }

    pub fn remove_message(&self, conversation_id: Uuid, message_id: Uuid) {
        let mut guard = self.inner.lock().expect("search index mutex");
        if let Some(conv_map) = guard.by_conv.get_mut(&conversation_id) {
            conv_map.remove(&message_id);
        }
    }

    pub fn remove_conversation(&self, conversation_id: Uuid) {
        let mut guard = self.inner.lock().expect("search index mutex");
        guard.by_conv.remove(&conversation_id);
        guard.fully_synced.remove(&conversation_id);
        guard.oldest_synced_at.remove(&conversation_id);
    }

    pub fn is_fully_synced(&self, conversation_id: Uuid) -> bool {
        let guard = self.inner.lock().expect("search index mutex");
        guard.fully_synced.contains(&conversation_id)
    }

    pub fn oldest_synced_at(&self, conversation_id: Uuid) -> Option<DateTime<Utc>> {
        let guard = self.inner.lock().expect("search index mutex");
        guard.oldest_synced_at.get(&conversation_id).copied()
    }

    pub fn mark_page_synced(
        &self,
        conversation_id: Uuid,
        oldest: Option<DateTime<Utc>>,
        reached_end: bool,
    ) {
        let mut guard = self.inner.lock().expect("search index mutex");
        if let Some(ts) = oldest {
            guard
                .oldest_synced_at
                .entry(conversation_id)
                .and_modify(|cur| {
                    if ts < *cur {
                        *cur = ts;
                    }
                })
                .or_insert(ts);
        }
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
                if let Some(conv_map) = guard.by_conv.get(&cid) {
                    for msg in conv_map.values() {
                        if msg_matches(msg, &q) {
                            matches.push(msg);
                        }
                    }
                }
            }
            None => {
                for conv_map in guard.by_conv.values() {
                    for msg in conv_map.values() {
                        if msg_matches(msg, &q) {
                            matches.push(msg);
                        }
                    }
                }
            }
        }

        matches.sort_by(|a, b| b.created_at.cmp(&a.created_at));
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
        guard.by_conv.clear();
        guard.fully_synced.clear();
        guard.oldest_synced_at.clear();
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
