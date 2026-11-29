//! Minimal incremental Server-Sent Events parser for `alt=sse` streams.

#[derive(Default)]
pub struct SseParser {
    /// Raw bytes: a character split across two network chunks is only
    /// decoded once both halves are here.
    buf: Vec<u8>,
    /// How far `buf` has been searched for the end of an event.
    scanned: usize,
}

impl SseParser {
    pub fn new() -> Self {
        Self::default()
    }

    /// Feed raw bytes; returns the `data` payload of every complete event.
    pub fn push(&mut self, chunk: &[u8]) -> Vec<String> {
        // Line ends may be CRLF; payloads are JSON, where a CR is escaped.
        self.buf
            .extend(chunk.iter().copied().filter(|&b| b != b'\r'));
        let mut out = Vec::new();
        let mut start = 0;
        let mut from = self.scanned.saturating_sub(1);
        while let Some(rel) = self.buf[from..].windows(2).position(|w| w == b"\n\n") {
            let end = from + rel + 2;
            if let Some(data) = parse_event(&String::from_utf8_lossy(&self.buf[start..end])) {
                out.push(data);
            }
            start = end;
            from = end;
        }
        self.buf.drain(..start);
        self.scanned = self.buf.len();
        out
    }

    /// Bytes buffered while waiting for the end of an event.
    pub fn pending(&self) -> usize {
        self.buf.len()
    }

    /// Flush a trailing event that was not terminated by a blank line.
    pub fn finish(&mut self) -> Option<String> {
        let rest = std::mem::take(&mut self.buf);
        self.scanned = 0;
        parse_event(&String::from_utf8_lossy(&rest))
    }
}

fn parse_event(event: &str) -> Option<String> {
    let data: Vec<&str> = event
        .lines()
        .filter_map(|l| l.strip_prefix("data:"))
        .map(|d| d.strip_prefix(' ').unwrap_or(d))
        .collect();
    if data.is_empty() {
        None
    } else {
        Some(data.join("\n"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_events_split_across_chunks() {
        let mut p = SseParser::new();
        assert!(p.push(b"data: {\"a\":").is_empty());
        let out = p.push(b"1}\n\ndata: {\"b\":2}\r\n\r\ndata: {\"c\"");
        assert_eq!(out, vec!["{\"a\":1}", "{\"b\":2}"]);
        assert!(p.push(b":3}").is_empty());
        assert_eq!(p.finish().as_deref(), Some("{\"c\":3}"));
    }

    #[test]
    fn a_character_split_between_chunks_survives() {
        let mut p = SseParser::new();
        let bytes = "data: caf\u{e9} \u{1f600}\n\n".as_bytes();
        let mut out = Vec::new();
        for b in bytes {
            out.extend(p.push(std::slice::from_ref(b)));
        }
        assert_eq!(out, vec!["caf\u{e9} \u{1f600}"]);
    }

    #[test]
    fn ignores_comments_and_multiline_data() {
        let mut p = SseParser::new();
        let out = p.push(b": keepalive\n\nevent: x\ndata: line1\ndata: line2\n\n");
        assert_eq!(out, vec!["line1\nline2"]);
    }
}
