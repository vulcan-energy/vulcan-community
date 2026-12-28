// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! The copy rules for messages that reach the assessor (UI_Conventions §5 and §7), as a scan of a
//! crate's string literals. One owner: the converter's `message_copy` test runs it on the converter,
//! and the host crates that pass engine messages on run it on theirs.

use std::path::PathBuf;

/// Words with a lower-case letter before a capital that are not model keys: units, names and the
/// editor's label for a heat pump's efficiency (`CoP`; its key is `cop`).
const MIXED_CASE_WORDS: [&str; 6] = ["kW", "kWh", "kWp", "kgCO2e", "ECaaS", "CoP"];

/// Phrases a message must not show: the editor names each thing by its label.
const PHRASES: [&str; 2] = ["CSV column", "Wet Emitter"];

/// Words of a UI action (any case, as a word with -s or -ing): a message says what to enter or
/// change, with "choose" for a choice; where a button fixes it, every surface that shows the message
/// shows the button beside it (`issueAction`). "Selected" and "selection" name a state, not an action.
const UI_ACTIONS: [&str; 3] = ["click", "select", "button"];

/// The labels of the editor's buttons that fix an issue (`issueAction`,
/// a part's Add roof, a conservatory's Set as heated and open), as the editor shows them: a
/// message says what to change, and the button does it.
const FIX_BUTTON_LABELS: [&str; 7] = [
    "Detach",
    "Place again",
    "Join parts",
    "Add roof",
    "Use the first preset",
    "Add thermal bridges",
    "Set as heated and open",
];

/// Hedges (UI_Conventions §7): a message states the fact and what the assessor does.
const HEDGE_WORDS: [&str; 5] = ["might", "possibly", "perhaps", "probably", "please"];
const HEDGE_PAIRS: [(&str, &str); 7] = [
    ("may", "be"),
    ("may", "not"),
    ("may", "differ"),
    ("may", "need"),
    ("may", "have"),
    ("may", "change"),
    ("be", "aware"),
];

/// One name for each thing: `synonyms.json` maps a variant to the word the UI uses (each entry an owner
/// decision, cited beside it). The lint rule `vulcan/plain-words` reads the same list.
const SYNONYMS: &str = include_str!("synonyms.json");

/// Each variant in the text, as `variant → word to use`: a whole-word match (a plural too), except
/// inside the word to use or a kept phrase ("vent" in "air vent" or "trickle vent").
pub fn synonym_hits(text: &str) -> Vec<String> {
    let list: serde_json::Map<String, serde_json::Value> =
        serde_json::from_str(SYNONYMS).expect("synonyms.json");
    let lower = text.to_ascii_lowercase();
    let words: Vec<&str> = lower
        .split(|c: char| !c.is_ascii_alphabetic())
        .filter(|word| !word.is_empty())
        .collect();
    // The word ranges where `phrase` (or its plural) stands.
    let at = |phrase: &str| -> Vec<(usize, usize)> {
        let p: Vec<String> = phrase
            .to_ascii_lowercase()
            .split(' ')
            .map(str::to_string)
            .collect();
        (0..words.len().saturating_sub(p.len() - 1))
            .filter(|&i| {
                p.iter().enumerate().all(|(k, w)| {
                    words[i + k] == w || k == p.len() - 1 && words[i + k] == format!("{w}s")
                })
            })
            .map(|i| (i, i + p.len()))
            .collect()
    };
    let mut found = Vec::new();
    for (variant, entry) in &list {
        let canonical = entry["use"].as_str().expect("use");
        let kept: Vec<(usize, usize)> = std::iter::once(canonical)
            .chain(
                entry["keep"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|k| k.as_str()),
            )
            .flat_map(&at)
            .collect();
        if at(variant)
            .iter()
            .any(|&(a, b)| !kept.iter().any(|&(c, d)| c <= a && b <= d))
        {
            found.push(format!("{variant} → {canonical}"));
        }
    }
    found
}

/// Calls whose text is for a developer or is a pattern to match, not a message.
pub const NOT_MESSAGES: [&str; 16] = [
    "panic!(",
    "unreachable!(",
    "todo!(",
    "assert!(",
    "assert_eq!(",
    "debug_assert!(",
    "eprintln!(",
    "println!(",
    "debug!(",
    "trace!(",
    "info!(",
    "warn!(",
    "error!(",
    ".expect(",
    "contains(",
    "starts_with(",
];

/// Each ordinary string literal with the text of its statement before it, and its line.
pub fn literals(code: &str) -> Vec<(&str, String, usize)> {
    let bytes = code.as_bytes();
    let mut out = Vec::new();
    let (mut i, mut statement) = (0, 0);
    while i < bytes.len() {
        match bytes[i] {
            b'/' if bytes.get(i + 1) == Some(&b'/') => {
                i = code[i..].find('\n').map_or(bytes.len(), |n| i + n);
                continue;
            }
            b';' | b'{' | b'}' => statement = i + 1,
            b'r' if !(bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_') && {
                let hashes = code[i + 1..].bytes().take_while(|b| *b == b'#').count();
                bytes.get(i + 1 + hashes) == Some(&b'"')
            } =>
            {
                // A raw string: skip it whole.
                let hashes = code[i + 1..].bytes().take_while(|b| *b == b'#').count();
                let close = format!("\"{}", "#".repeat(hashes));
                let open = i + 2 + hashes;
                i = open + code[open..].find(&close).expect("a closed raw string") + close.len();
                continue;
            }
            // A char ('"'), or an escaped one ('\'', '\u{b0}'); a lifetime has no closing quote.
            b'\'' if bytes.get(i + 2) == Some(&b'\'') => {
                i += 3;
                continue;
            }
            b'\'' if bytes.get(i + 1) == Some(&b'\\') => {
                i += 3 + code[i + 3..].find('\'').expect("a closed char") + 1;
                continue;
            }
            b'"' => {
                let mut j = i + 1;
                while bytes[j] != b'"' {
                    j += if bytes[j] == b'\\' { 2 } else { 1 };
                }
                // A line ending in `\` continues the text after the next line's indent.
                let text = code[i + 1..j]
                    .split("\\\n")
                    .map(str::trim_start)
                    .collect::<Vec<_>>()
                    .join("")
                    .replace("\\n", "\n")
                    .replace("\\t", "\t");
                let line = code[..i].matches('\n').count() + 1;
                out.push((&code[statement..i], text, line));
                i = j + 1;
                continue;
            }
            _ => {}
        }
        i += 1;
    }
    out
}

/// The text with each `{…}` placeholder removed: its value is not the literal's words.
pub fn without_placeholders(text: &str) -> String {
    let mut out = String::new();
    let mut depth = 0;
    for c in text.chars() {
        match c {
            '{' => depth += 1,
            '}' if depth > 0 => depth -= 1,
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    out
}

/// The internal tokens a message's words hold.
pub fn internal_tokens(text: &str) -> Vec<String> {
    let words = without_placeholders(text);
    let mut found: Vec<String> = words
        .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .filter(|word| {
            let camel = word
                .as_bytes()
                .windows(2)
                .any(|pair| pair[0].is_ascii_lowercase() && pair[1].is_ascii_uppercase());
            word.trim_matches('_').contains('_')
                || camel && !MIXED_CASE_WORDS.contains(word)
                || matches!(word.to_ascii_lowercase().as_str(), "row" | "rows")
                || *word == "Metadata"
        })
        .map(str::to_string)
        .collect();
    found.extend(
        PHRASES
            .iter()
            .filter(|name| words.contains(*name))
            .map(|name| name.to_string()),
    );
    let lower = words.to_ascii_lowercase();
    found.extend(
        FIX_BUTTON_LABELS
            .iter()
            .filter(|label| words.contains(*label))
            .map(|label| label.to_string()),
    );
    let lowered: Vec<&str> = lower
        .split(|c: char| !c.is_ascii_alphabetic())
        .filter(|word| !word.is_empty())
        .collect();
    found.extend(
        UI_ACTIONS
            .iter()
            .filter(|action| {
                lowered.iter().any(|word| {
                    word.strip_prefix(**action)
                        .is_some_and(|rest| matches!(rest, "" | "s" | "ing"))
                })
            })
            .map(|action| action.to_string()),
    );
    found.extend(
        lowered
            .iter()
            .filter(|word| HEDGE_WORDS.contains(word))
            .map(|word| word.to_string()),
    );
    found.extend(
        lowered
            .windows(2)
            .filter(|pair| HEDGE_PAIRS.contains(&(pair[0], pair[1])))
            .map(|pair| format!("{} {}", pair[0], pair[1])),
    );
    found.extend(synonym_hits(&words));
    found
}

/// Each literal of three or more words in the sources that breaks a rule, as `file:line [tokens]: text`.
/// `also_not_messages`: the caller's own calls whose text never reaches the assessor.
pub fn findings(sources: &[(PathBuf, String)], also_not_messages: &[&str]) -> Vec<String> {
    let mut found = Vec::new();
    for (path, code) in sources {
        for (statement, text, line) in literals(code) {
            if text.split_whitespace().count() < 3
                || NOT_MESSAGES
                    .iter()
                    .chain(also_not_messages)
                    .any(|call| statement.contains(call))
            {
                continue;
            }
            let tokens = internal_tokens(&text);
            if !tokens.is_empty() {
                let file = path.file_name().expect("a file").to_string_lossy();
                found.push(format!("{file}:{line} {tokens:?}: {text}"));
            }
        }
    }
    found
}

/// The failure text for `findings`.
pub const FIX: &str = "Name the field by its label in the editor and say what to enter or change, never a UI action, and state the fact with no hedge (UI_Conventions §7); call each thing by the one name in synonyms.json";
