use std::sync::{Arc, Mutex};

use chrono::{TimeZone, Utc};
use private_talk_lib::supabase::{ProfileKeyBackupRow, SupabaseClient, SupabaseConfig};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use uuid::Uuid;

async fn spawn_recording_http<F>(handler: F) -> (String, Arc<Mutex<Vec<(String, String)>>>)
where
    F: Fn(&str, &str) -> (u16, String) + Send + Sync + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    let recorded = Arc::new(Mutex::new(Vec::new()));
    let recorded_srv = Arc::clone(&recorded);
    let handler = Arc::new(handler);

    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                break;
            };
            let recorded_req = Arc::clone(&recorded_srv);
            let handler = Arc::clone(&handler);
            tokio::spawn(async move {
                let mut buf = Vec::new();
                let mut tmp = [0u8; 4096];
                let mut header_end = None;
                let mut content_len = 0usize;
                loop {
                    let n = sock.read(&mut tmp).await.unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                    if header_end.is_none() {
                        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            let end = pos + 4;
                            header_end = Some(end);
                            let headers_str = String::from_utf8_lossy(&buf[..end]);
                            for line in headers_str.lines() {
                                if let Some(val) = line
                                    .to_ascii_lowercase()
                                    .strip_prefix("content-length:")
                                {
                                    content_len = val.trim().parse().unwrap_or(0);
                                }
                            }
                        }
                    }
                    if let Some(end) = header_end {
                        if buf.len() >= end + content_len {
                            break;
                        }
                    }
                }
                let raw = String::from_utf8_lossy(&buf).to_string();
                let first_line = raw.lines().next().unwrap_or("").to_string();
                let body = header_end
                    .map(|end| String::from_utf8_lossy(&buf[end..]).to_string())
                    .unwrap_or_default();
                recorded_req.lock().unwrap().push((first_line.clone(), body.clone()));
                let (status, resp_body) = handler(&first_line, &body);
                let status_line = if status == 200 { "200 OK" } else { "400 Bad Request" };
                let resp = format!(
                    "HTTP/1.1 {status_line}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    resp_body.len(),
                    resp_body
                );
                let _ = sock.write_all(resp.as_bytes()).await;
            });
        }
    });

    (format!("http://{addr}"), recorded)
}

#[tokio::test]
async fn postgrest_pagination_scoped_reads_and_rpc_requests_match_contract() {
    let cid = Uuid::new_v4();
    let uid = Uuid::new_v4();
    let mid1 = Uuid::new_v4();
    let mid2 = Uuid::new_v4();

    let (url, recorded) = spawn_recording_http(move |line, _| {
        if line.starts_with("GET /rest/v1/messages") {
            return (200, "[]".to_string());
        }
        if line.starts_with("GET /rest/v1/message_reads") {
            return (200, "[]".to_string());
        }
        if line.starts_with("POST /rest/v1/rpc/get_unread_counts") {
            return (
                200,
                serde_json::json!([{ "conversation_id": cid, "unread_count": 7 }]).to_string(),
            );
        }
        if line.starts_with("POST /rest/v1/rpc/rename_group_conversation") {
            return (
                200,
                serde_json::json!({
                    "id": cid,
                    "is_group": true,
                    "name": "Renamed",
                    "direct_pair_key": null,
                    "host_id": uid,
                    "current_epoch": 1,
                    "needs_rekey": false,
                    "created_at": "2026-01-01T00:00:00Z",
                    "updated_at": "2026-01-01T00:00:00Z"
                })
                .to_string(),
            );
        }
        if line.starts_with("POST /rest/v1/profile_key_backups") {
            return (200, "{}".to_string());
        }
        if line.starts_with("GET /rest/v1/profile_key_backups") {
            return (
                200,
                serde_json::json!([{
                    "id": uid,
                    "wrapped_priv_keys": "\\x0102",
                    "kdf_salt": "\\x0304",
                    "updated_at": "2026-01-01T00:00:00Z"
                }])
                .to_string(),
            );
        }
        if line.starts_with("GET /rest/v1/profiles") {
            return (200, "[]".to_string());
        }
        (404, "{}".to_string())
    })
    .await;

    let client = SupabaseClient::new(Some(SupabaseConfig {
        url,
        anon_key: "anon".to_string(),
    }));

    // 1. list_messages encodes `before` with UTC `Z` suffix and zero raw `+` chars.
    let cursor = Utc.with_ymd_and_hms(2026, 5, 10, 14, 30, 0).unwrap();
    client
        .list_messages("tok", cid, 50, Some(cursor))
        .await
        .expect("list_messages");

    // 2. list_message_reads_for_messages sends scoped `message_id=in.(...)`.
    client
        .list_message_reads_for_messages("tok", cid, &[mid1, mid2])
        .await
        .expect("scoped reads");

    // 3. get_unread_counts RPC.
    let counts = client.rpc_get_unread_counts("tok", uid).await.expect("unread");
    assert_eq!(counts.get(&cid), Some(&7));

    // 4. rename_group calls rename_group_conversation RPC.
    let renamed = client
        .rename_group("tok", cid, "Renamed")
        .await
        .expect("rename");
    assert_eq!(renamed.name.as_deref(), Some("Renamed"));

    // 5. profile_key_backups POST & GET.
    client
        .insert_profile_key_backup(
            "tok",
            &ProfileKeyBackupRow {
                id: uid,
                wrapped_priv_keys: vec![1, 2],
                kdf_salt: vec![3, 4],
                updated_at: Utc::now(),
            },
        )
        .await
        .expect("insert backup");
    let backup = client
        .get_profile_key_backup("tok", uid)
        .await
        .expect("get backup");
    assert_eq!(backup.wrapped_priv_keys, vec![1, 2]);

    // 6. get_profiles_by_ids uses id=in.(...).
    client
        .get_profiles_by_ids("tok", &[uid])
        .await
        .expect("profiles batch");

    let reqs = recorded.lock().unwrap();
    let msg_line = &reqs[0].0;
    assert!(msg_line.contains("created_at=lt.2026-05-10T14%3A30%3A00Z") || msg_line.contains("created_at=lt.2026-05-10T14:30:00Z"));
    assert!(!msg_line.contains('+'), "cursor must never contain raw '+': {msg_line}");

    let reads_line = &reqs[1].0;
    assert!(reads_line.contains("message_id=in."), "missing scoped filter: {reads_line}");
    assert!(reads_line.contains(&mid1.to_string()));
    assert!(reads_line.contains(&mid2.to_string()));

    assert!(reqs[2].0.starts_with("POST /rest/v1/rpc/get_unread_counts"));
    assert!(reqs[3].0.starts_with("POST /rest/v1/rpc/rename_group_conversation"));
    assert!(reqs[4].0.starts_with("POST /rest/v1/profile_key_backups"));
    assert!(reqs[5].0.starts_with("GET /rest/v1/profile_key_backups"));
    assert!(reqs[6].0.contains("profiles?id=in."));
}
