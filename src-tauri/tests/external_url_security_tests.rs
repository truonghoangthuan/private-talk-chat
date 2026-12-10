use private_talk_lib::platform::window::validate_external_url;

#[test]
fn accepts_valid_http_and_https_urls() {
    assert_eq!(
        validate_external_url("https://example.com/path?a=1&b=2#frag").unwrap(),
        "https://example.com/path?a=1&b=2#frag"
    );
    assert_eq!(
        validate_external_url("http://localhost:3000/callback").unwrap(),
        "http://localhost:3000/callback"
    );
    assert_eq!(
        validate_external_url("https://192.168.1.10:8443/").unwrap(),
        "https://192.168.1.10:8443/"
    );
}

#[test]
fn rejects_non_http_schemes_and_unc_paths() {
    for bad in [
        "file:///C:/Windows/System32/cmd.exe",
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "ms-msdt:/id%20PCWDiagnostic",
        "search-ms:query=secret",
        "smb://server/share/file",
        r"\\server\share\file",
        "ftp://example.com/file",
        "mailto:user@example.com",
    ] {
        assert!(
            validate_external_url(bad).is_err(),
            "expected rejection for {bad}"
        );
    }
}

#[test]
fn rejects_empty_oversized_control_whitespace_and_credentials() {
    assert!(validate_external_url("").is_err());
    assert!(validate_external_url("   ").is_err());
    assert!(validate_external_url(" https://example.com").is_err());
    assert!(validate_external_url("https://example.com\0").is_err());
    assert!(validate_external_url("https://example.com/\nfoo").is_err());
    assert!(validate_external_url("https://example.com/\x07").is_err());
    assert!(validate_external_url("https://user:pass@example.com/").is_err());
    assert!(validate_external_url("https://user@example.com/").is_err());
    assert!(validate_external_url("https://").is_err());
    assert!(validate_external_url("http://").is_err());
    assert!(validate_external_url("https://:8080/path").is_err());

    let too_long = format!("https://example.com/{}", "a".repeat(2040));
    assert!(too_long.len() > 2048);
    assert!(validate_external_url(&too_long).is_err());
}
