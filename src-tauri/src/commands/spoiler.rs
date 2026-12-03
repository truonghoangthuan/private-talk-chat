pub fn mask_spoilers(text: &str) -> String {
    if !text.contains("||") {
        return text.to_string();
    }

    let lines: Vec<&str> = text.split('\n').collect();
    let mut out_lines: Vec<String> = Vec::with_capacity(lines.len());
    let mut idx = 0usize;

    while idx < lines.len() {
        let raw_line = lines[idx];
        let trimmed = raw_line.trim_end_matches('\r');
        if is_opening_fence(trimmed) {
            if let Some(close_idx) = ((idx + 1)..lines.len())
                .find(|&j| lines[j].trim_end_matches('\r').trim_end() == "```")
            {
                for line in &lines[idx..=close_idx] {
                    out_lines.push((*line).to_string());
                }
                idx = close_idx + 1;
                continue;
            }
        }
        out_lines.push(mask_spoilers_in_line(raw_line));
        idx += 1;
    }

    out_lines.join("\n")
}

fn is_opening_fence(line: &str) -> bool {
    let Some(rest) = line.strip_prefix("```") else {
        return false;
    };
    let tag = rest.trim_end();
    tag.chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '+' | '-'))
}

fn mask_spoilers_in_line(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut i = 0usize;
    let bytes = line.as_bytes();

    while i < bytes.len() {
        if bytes[i] == b'`' {
            if let Some(rel_close) = line[i + 1..].find('`') {
                let end = i + 1 + rel_close;
                out.push_str(&line[i..=end]);
                i = end + 1;
                continue;
            }
            out.push('`');
            i += 1;
            continue;
        }

        if line[i..].starts_with("||") {
            let inner_start = i + 2;
            if let Some(first_ch) = line[inner_start..].chars().next() {
                if !first_ch.is_whitespace() && first_ch != '|' {
                    if let Some(close_idx) = find_valid_spoiler_close(line, inner_start) {
                        out.push_str("[Spoiler]");
                        i = close_idx + 2;
                        continue;
                    }
                }
            }
            out.push_str("||");
            i += 2;
            continue;
        }

        let ch = line[i..].chars().next().expect("valid utf8 boundary");
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

fn find_valid_spoiler_close(line: &str, inner_start: usize) -> Option<usize> {
    let mut search_from = inner_start;
    while let Some(rel) = line[search_from..].find("||") {
        let close_idx = search_from + rel;
        if close_idx > inner_start {
            if let Some(last_ch) = line[inner_start..close_idx].chars().next_back() {
                if !last_ch.is_whitespace() && last_ch != '|' {
                    return Some(close_idx);
                }
            }
        }
        search_from = close_idx + 2;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::mask_spoilers;

    #[test]
    fn masks_valid_single_line_spoilers_and_preserves_invalid_or_code() {
        assert_eq!(mask_spoilers("||secret||"), "[Spoiler]");
        assert_eq!(mask_spoilers("Hey ||two words|| ok"), "Hey [Spoiler] ok");
        assert_eq!(mask_spoilers("||🔥||"), "[Spoiler]");
        assert_eq!(
            mask_spoilers("||one|| and ||two||"),
            "[Spoiler] and [Spoiler]"
        );
        assert_eq!(
            mask_spoilers("||https://secret.example/a||"),
            "[Spoiler]"
        );

        // Invalid / literal cases
        assert_eq!(mask_spoilers("||||"), "||||");
        assert_eq!(mask_spoilers("||unclosed"), "||unclosed");
        assert_eq!(mask_spoilers("a || b || c"), "a || b || c");
        assert_eq!(mask_spoilers("|| leading||"), "|| leading||");
        assert_eq!(mask_spoilers("||trailing ||"), "||trailing ||");
        assert_eq!(mask_spoilers("`||code||`"), "`||code||`");
        assert_eq!(
            mask_spoilers("```rust\nlet x = ||secret||;\n```\n||real||"),
            "```rust\nlet x = ||secret||;\n```\n[Spoiler]"
        );
    }
}
