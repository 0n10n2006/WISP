//! Search by meaning: "vacation" also finds the Holiday folder, "money" the
//! cash and funds files. A tiny static embedding model (MinishLab
//! potion-base-2M, MIT, quantised to int8 by `scripts/quantize_model.py`) is
//! built into Wisp: no download, no network, a few microseconds per query.
//!
//! The model never sees a file: it maps the query to nearby words that
//! already occur in indexed names, and the name index does the rest.

use std::collections::HashMap;
use std::sync::OnceLock;

pub const DIM: usize = 64;

static VOCAB: &str = include_str!("../assets/potion-2m.vocab.txt");
static WEIGHTS: &[u8] = include_bytes!("../assets/potion-2m.i8");

pub struct Model {
    ids: HashMap<&'static str, u32>,
    scales: Vec<f32>,
    rows: &'static [u8],
}

/// The built-in model (loaded on first use, ~5 ms).
pub fn model() -> &'static Model {
    static M: OnceLock<Model> = OnceLock::new();
    M.get_or_init(|| {
        let ids: HashMap<&str, u32> = VOCAB.lines().zip(0u32..).collect();
        let n = ids.len();
        let (scales, rows) = WEIGHTS.split_at(n * 4);
        assert_eq!(
            rows.len(),
            n * DIM,
            "model file doesn't match its vocabulary"
        );
        Model {
            ids,
            scales: scales
                .as_chunks::<4>()
                .0
                .iter()
                .map(|b| f32::from_le_bytes(*b))
                .collect(),
            rows,
        }
    })
}

impl Model {
    /// WordPiece ids of one lowercase word (greedy longest match), or None
    /// when part of it isn't in the vocabulary.
    fn pieces(&self, word: &str, out: &mut Vec<u32>) -> bool {
        let mut start = 0;
        let mut buf = String::new();
        while start < word.len() {
            let mut end = word.len();
            let id = loop {
                if end == start {
                    return false;
                }
                if word.is_char_boundary(end) {
                    buf.clear();
                    if start > 0 {
                        buf.push_str("##");
                    }
                    buf.push_str(&word[start..end]);
                    if let Some(&id) = self.ids.get(buf.as_str()) {
                        break id;
                    }
                }
                end -= 1;
            };
            out.push(id);
            start = end;
        }
        true
    }

    /// How many pieces a word splits into (0: unknown). Real words are one
    /// or two; long code identifiers many more.
    pub fn piece_count(&self, word: &str) -> usize {
        let mut v = Vec::new();
        if self.pieces(word, &mut v) {
            v.len()
        } else {
            0
        }
    }

    /// Unit-length embedding of `text` (mean of its pieces), or None when
    /// nothing in it is known.
    pub fn embed(&self, text: &str) -> Option<[f32; DIM]> {
        let lower = text.to_lowercase();
        let mut ids = Vec::new();
        for w in lower
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| !w.is_empty())
        {
            let mark = ids.len();
            if !self.pieces(w, &mut ids) {
                ids.truncate(mark);
            }
        }
        if ids.is_empty() {
            return None;
        }
        let mut v = [0f32; DIM];
        for &id in &ids {
            let i = id as usize;
            let s = self.scales[i];
            for (x, &q) in v.iter_mut().zip(&self.rows[i * DIM..(i + 1) * DIM]) {
                *x += q as i8 as f32 * s;
            }
        }
        let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
        if norm == 0.0 {
            return None;
        }
        v.iter_mut().for_each(|x| *x /= norm);
        Some(v)
    }
}

/// Words that occur in indexed names, with their embeddings (int8, unit
/// length × 127), for finding the ones nearest a query.
#[derive(Default)]
pub struct Terms {
    words: Vec<String>,
    vecs: Vec<[i8; DIM]>,
}

/// Whether a word is worth a place in [`Terms`]: plain letters, word-sized,
/// and made of few pieces (not `exportfunctionviadecoder`).
fn worth_keeping(m: &Model, w: &str) -> bool {
    (3..=16).contains(&w.len())
        && w.bytes().all(|b| b.is_ascii_lowercase())
        && (1..=3).contains(&m.piece_count(w))
}

impl Terms {
    // ponytail: brute-force scan, ~1 ms per 30k words; an ANN index if
    // vocabularies reach millions.
    pub fn build(words: impl IntoIterator<Item = String>) -> Self {
        let m = model();
        let mut t = Terms::default();
        for w in words {
            if !worth_keeping(m, &w) {
                continue;
            }
            if let Some(v) = m.embed(&w) {
                t.vecs.push(v.map(|x| (x * 127.0).round() as i8));
                t.words.push(w);
            }
        }
        t
    }

    pub fn len(&self) -> usize {
        self.words.len()
    }

    pub fn is_empty(&self) -> bool {
        self.words.is_empty()
    }

    /// Up to `k` words at least `min` similar to `q` (cosine), best first.
    pub fn near(&self, q: &[f32; DIM], k: usize, min: f32) -> Vec<(&str, f32)> {
        let qi = q.map(|x| (x * 127.0).round() as i32);
        let floor = (min * 127.0 * 127.0) as i32;
        let mut out: Vec<(usize, i32)> = Vec::new();
        for (i, v) in self.vecs.iter().enumerate() {
            let dot: i32 = v.iter().zip(&qi).map(|(&a, &b)| a as i32 * b).sum();
            if dot >= floor {
                out.push((i, dot));
            }
        }
        out.sort_unstable_by_key(|o| std::cmp::Reverse(o.1));
        out.into_iter()
            .take(k)
            .map(|(i, d)| (self.words[i].as_str(), d as f32 / (127.0 * 127.0)))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn related_words_are_near_and_noise_is_not() {
        let m = model();
        assert!(m.embed("").is_none() && m.embed("!!").is_none());
        let a = m.embed("Holiday").unwrap();
        assert!((a.iter().map(|x| x * x).sum::<f32>() - 1.0).abs() < 1e-4);
        assert_eq!(m.piece_count("holiday"), 1);
        assert!(m.piece_count("exportfunctionpcodeviadecoderscript") > 2);

        let terms = Terms::build(
            [
                "holiday",
                "trip",
                "invoice",
                "kernel",
                "cash",
                "funds",
                "music",
                "ab",
                "x1",
                "exportfunctionpcodeviadecoderscript",
            ]
            .map(String::from),
        );
        assert_eq!(terms.len(), 7);
        let words = |q: &str| -> Vec<String> {
            terms
                .near(&m.embed(q).unwrap(), 3, 0.5)
                .into_iter()
                .map(|(w, _)| w.to_string())
                .collect()
        };
        assert_eq!(
            words("vacation").first().map(String::as_str),
            Some("holiday")
        );
        let money = words("money");
        assert!(money.contains(&"cash".into()) && money.contains(&"funds".into()));
        assert!(!money.contains(&"kernel".into()));
        assert_eq!(words("song"), vec!["music".to_string()]);
    }
}
