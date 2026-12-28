// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! The fix-sentence rule for the converter's messages, as the editor's `fixSentenceProblem`
//! (`fieldMessageCopy.test.ts`): the Elements panel shows a fix beside the element's name, so a
//! sentence that tells the assessor what to do names its object, never a bare "it" or "them".

use std::path::PathBuf;

use vulcan_model_transform::builder::{APP_FAULT_CODES, SCHEMA_CHECK_CODES};

use crate::message_rules::{literals, without_placeholders, NOT_MESSAGES};

/// The verbs a fix sentence starts with: what the assessor does.
const FIX_VERBS: &[&str] = &[
    "Add", "Align", "Change", "Check", "Choose", "Clear", "Connect", "Correct", "Delete",
    "Describe", "Draw", "Enter", "Extend", "Give", "Join", "Keep", "Label", "Leave", "Link",
    "Lower", "Make", "Measure", "Move", "Name", "Open", "Pick", "Place", "Put", "Raise", "Re-draw",
    "Redraw", "Reduce", "Remove", "Rename", "Replace", "Run", "Save", "Select", "Set", "Shorten",
    "Split", "State", "Switch", "Treat", "Turn", "Update", "Use", "Widen", "Model", "Increase",
    "Assign", "Apply", "Refit", "Refresh", "Snap", "Write", "Mark", "Combine", "Start", "Convert",
];

/// The text's sentences, cut where `shortFix` cuts them: after ". " before a capital.
fn sentences(text: &str) -> Vec<&str> {
    let text = text.trim();
    let mut start = 0;
    let mut out = Vec::new();
    // A sentence ends at ". " before a capital, a quote or a placeholder; a placeholder that holds
    // whole sentences (`{why} Pick its curve`) ends one too.
    let mut ends: Vec<usize> = text
        .match_indices(". ")
        .chain(text.match_indices("} "))
        .map(|(at, _)| at)
        .collect();
    ends.sort_unstable();
    for at in ends {
        if text[at + 2..]
            .starts_with(|c: char| c.is_ascii_uppercase() || c == '\'' || c == '"' || c == '{')
            && !text[..at].ends_with("e.g")
        {
            out.push(&text[start..=at]);
            start = at + 2;
        }
    }
    out.push(&text[start..]);
    out
}

/// Whether a sentence is a fix: it starts with a fix verb, with a placeholder that the code fills
/// with one before its object (`{} the value`, `{} '{label}'`: `metadata_labels::verb`), or with a
/// placeholder named for the fix (`{fix}`).
fn is_fix_sentence(sentence: &str) -> bool {
    let mut words = sentence.split([' ', ',', ':']);
    let first = words.next().unwrap_or_default();
    FIX_VERBS.contains(&first)
        || first.starts_with("{fix")
        || (first == "{}"
            && words
                .next()
                .is_some_and(|w| ["the", "a", "an", "its"].contains(&w) || w.starts_with('\'')))
}

/// The first fix sentence of the text that says a bare "it" or "them", if any: a sentence that
/// starts with a fix verb names what to change. Other sentences are not checked.
pub fn fix_sentence_problem(text: &str) -> Option<&str> {
    sentences(text).into_iter().find(|sentence| {
        is_fix_sentence(sentence)
            && without_placeholders(sentence)
                .to_ascii_lowercase()
                .split(|c: char| !c.is_ascii_alphabetic())
                .any(|word| word == "it" || word == "them")
    })
}

/// Whether an error's text has a fix: a fix sentence, or a sentence that is placeholders alone
/// (`{fix}`), which the code fills with a fix. The Elements panel shows that sentence beside the
/// element's name (`shortFix`).
pub fn has_fix(text: &str) -> bool {
    sentences(text).into_iter().any(|sentence| {
        is_fix_sentence(sentence)
            || !without_placeholders(sentence).contains(|c: char| c.is_ascii_alphabetic())
    })
}

/// A literal that is a whole message or its first part: three or more words from a capital, a
/// quote or a placeholder (a code, a key or the middle of a message is not).
fn is_message(text: &str) -> bool {
    text.split_whitespace().count() >= 3
        && text.starts_with(|c: char| c.is_ascii_uppercase() || c == '\'' || c == '{')
}

/// The known limitations (AGENTS.md "Limitations"): each error code with its DESNZ or MHCLG
/// question and method note. Such an error says what the engine or method cannot take and has no
/// fix of ours. The editor's rule (`fieldMessageCopy.test.ts`) reads the same list.
pub fn limitations() -> serde_json::Map<String, serde_json::Value> {
    let path =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/message_limitations.json");
    serde_json::from_str(&std::fs::read_to_string(path).expect("the limitations list"))
        .expect("the limitations list is JSON")
}

/// The codes a statement can give its error: a code literal, or `error("TOPIC", ...)` in the
/// HEM:EPC converter, whose code is `E_EPC_HEMIE_TOPIC`.
fn names_code(statement: &str, code: &str) -> bool {
    statement.contains(&format!("\"{code}\""))
        || code
            .strip_prefix("E_EPC_HEMIE_")
            .is_some_and(|topic| statement.contains(&format!("error(\"{topic}\"")))
}

/// The statements that build an error the person fixes: the converter's error helpers,
/// `BuildError::new` and `push_non_fatal`. An app fault, a schema check (`BuildError::is_plain`)
/// and a known limitation carry no fix.
fn builds_error(statement: &str) -> bool {
    ["error(", "BuildError::new(", "push_non_fatal("]
        .iter()
        .any(|call| statement.contains(call))
        && carries_fix(statement)
}

/// Whether the error a statement builds carries a fix: not a library error, an engine refusal's
/// summary, an app fault, a schema check or a known limitation.
fn carries_fix(statement: &str) -> bool {
    // A library error's format (`#[error("CSV parsing failed: {0}")]`): a conversion that fails as a
    // whole, which the panel shows whole on its Model row, never as a fix.
    !statement.contains("#[error(")
        // An engine refusal's summary (`fhs_preflight_error`): the panel shows its user message, an
        // argument that is often a constant.
        && !statement.contains("fhs_preflight_error(")
        && !APP_FAULT_CODES
            .iter()
            .chain(SCHEMA_CHECK_CODES)
            .map(|code| code.to_string())
            .chain(limitations().into_iter().map(|(code, _)| code))
            .any(|code| names_code(statement, &code))
}

/// Each message literal with a fix sentence that says a bare "it" or "them", and each error with
/// no fix sentence, as `file:line: text`. An error's literals are read together: a statement
/// can pass its fix as its own argument (`fhs_preflight_error`'s user message).
pub fn fix_findings(sources: &[(PathBuf, String)]) -> Vec<String> {
    let mut found = Vec::new();
    for (path, code) in sources {
        let file = path.file_name().expect("a file").to_string_lossy();
        // Each error statement (by where it starts): its first message, and whether any literal has a fix.
        let mut errors: Vec<(*const u8, String, bool)> = Vec::new();
        let mask = quoted(code);
        let bound = bound_error_texts(code, &mask);
        for (statement, text, line) in literals(code) {
            if NOT_MESSAGES.iter().any(|call| statement.contains(call)) {
                continue;
            }
            if let Some(sentence) = fix_sentence_problem(&text) {
                found.push(format!("{file}:{line} \"{sentence}\" in: {text}"));
            }
            if !is_message(&text) {
                continue;
            }
            let at = statement.as_ptr() as usize - code.as_ptr() as usize + statement.len();
            // A text built apart and passed in (`let message = format!(…); push(errors, …, message)`)
            // or set as an error's `message:` field is that error's text, one alternative each.
            if !builds_error(statement) {
                // A whole message: built by `format!` or made a `String` ("….to_string()"), and a
                // sentence (a part such as "WWHRS configuration {value}" goes into one).
                let end = (at..code.len()).find(|&i| !mask[i]).unwrap_or(code.len());
                let whole = statement.trim_end().ends_with("format!(")
                    || [".to_string()", ".into()", ".to_owned()"]
                        .iter()
                        .any(|made| code[end..].starts_with(made));
                let formatted = whole && (text.trim_end().ends_with('.') || text.contains(". "));
                // Its own statement builds an error or notice: read there, or not an error.
                let in_error_call = ERROR_CALLS
                    .iter()
                    .chain(&["notice("])
                    .any(|call| statement.contains(call));
                if formatted
                    && !in_error_call
                    && (bound.iter().any(|(from, to)| (*from..*to).contains(&at))
                        || in_error_struct(code, &mask, at))
                    && !has_fix(&text)
                {
                    found.push(format!("{file}:{line} no fix sentence in: {text}"));
                }
                continue;
            }
            let fixed = has_fix(&text);
            match errors
                .iter_mut()
                .find(|(start, ..)| *start == statement.as_ptr())
            {
                Some(error) => error.2 |= fixed,
                None => errors.push((
                    statement.as_ptr(),
                    format!("{file}:{line} no fix sentence in: {text}"),
                    fixed,
                )),
            }
        }
        found.extend(
            errors
                .into_iter()
                .filter(|(.., fixed)| !fixed)
                .map(|(_, finding, _)| finding),
        );
    }
    found
}

/// The fix buttons a fix sentence names, as (its start, a word in it, the fix its error carries):
/// a message that says to Refit or to Place again, or to choose either button, carries that fix
/// (`with_fix`), so every surface that shows the message shows the button beside it
/// (`issueAction`). The editor's rule (`fieldMessageCopy.test.ts`) reads the same names.
const NAMED_FIXES: [(&str, &str, &str); 4] = [
    ("Place ", " again", "IssueFix::PlaceAgain"),
    ("Choose Place again", "", "IssueFix::PlaceAgain"),
    ("Refit ", "", "IssueFix::Refit"),
    ("Choose Refit", "", "IssueFix::Refit"),
];

/// The fix a fix sentence of `text` names that its statement does not carry, if any.
pub fn named_fix_missing(statement: &str, text: &str) -> Option<&'static str> {
    sentences(text)
        .into_iter()
        .find_map(|sentence| {
            NAMED_FIXES
                .iter()
                .find(|(start, word, _)| sentence.starts_with(start) && sentence.contains(word))
        })
        .map(|(.., fix)| *fix)
        .filter(|fix| !statement.contains(fix))
}

/// Each message literal whose fix sentence names a fix button its error does not carry, as
/// `file:line: text`.
pub fn named_fix_findings(sources: &[(PathBuf, String)]) -> Vec<String> {
    let mut found = Vec::new();
    for (path, code) in sources {
        let file = path.file_name().expect("a file").to_string_lossy();
        for (statement, text, line) in literals(code) {
            if NOT_MESSAGES.iter().any(|call| statement.contains(call)) {
                continue;
            }
            if let Some(fix) = named_fix_missing(statement, &text) {
                found.push(format!("{file}:{line} needs {fix}: {text}"));
            }
        }
    }
    found
}

/// Which bytes of `code` are in a string, a char or a comment, so that brackets there are not code.
fn quoted(code: &str) -> Vec<bool> {
    let bytes = code.as_bytes();
    let mut mask = vec![false; bytes.len()];
    let mut i = 0;
    while i < bytes.len() {
        let end = match bytes[i] {
            b'/' if bytes.get(i + 1) == Some(&b'/') => {
                code[i..].find('\n').map_or(bytes.len(), |n| i + n)
            }
            b'r' if i > 0
                && !(bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_')
                && {
                    let hashes = code[i + 1..].bytes().take_while(|b| *b == b'#').count();
                    bytes.get(i + 1 + hashes) == Some(&b'"')
                } =>
            {
                let hashes = code[i + 1..].bytes().take_while(|b| *b == b'#').count();
                let close = format!("\"{}", "#".repeat(hashes));
                let open = i + 2 + hashes;
                open + code[open..].find(&close).expect("a closed raw string") + close.len()
            }
            b'\'' if bytes.get(i + 2) == Some(&b'\'') => i + 3,
            b'\'' if bytes.get(i + 1) == Some(&b'\\') => {
                i + 3 + code[i + 3..].find('\'').expect("a closed char") + 1
            }
            b'"' => {
                let mut j = i + 1;
                while bytes[j] != b'"' {
                    j += if bytes[j] == b'\\' { 2 } else { 1 };
                }
                j + 1
            }
            _ => {
                i += 1;
                continue;
            }
        };
        mask[i..end].iter_mut().for_each(|m| *m = true);
        i = end;
    }
    mask
}

/// The end of the bracketed code that opens at `open` (`(`, `[` or `{`).
fn close_of(code: &str, mask: &[bool], open: usize) -> usize {
    let mut depth = 0i32;
    for (i, b) in code.bytes().enumerate().skip(open) {
        match b {
            _ if mask[i] => {}
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => {
                depth -= 1;
                if depth == 0 {
                    return i + 1;
                }
            }
            _ => {}
        }
    }
    code.len()
}

/// The end of the statement that runs from `from`: its `;` outside brackets, or the bracket that
/// closes around it.
fn statement_end(code: &str, mask: &[bool], from: usize) -> usize {
    let mut depth = 0i32;
    for (i, b) in code.bytes().enumerate().skip(from) {
        match b {
            _ if mask[i] => {}
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => {
                depth -= 1;
                if depth < 0 {
                    return i;
                }
            }
            b';' if depth == 0 => return i,
            _ => {}
        }
    }
    code.len()
}

/// The calls that build an error from a text they are given.
const ERROR_CALLS: [&str; 5] = [
    "error(",
    "push_non_fatal(",
    "BuildError::new(",
    "push(errors",
    "push(&mut errors",
];

/// The spans of `let` statements whose bound name an error call later in the same function takes
/// (`error(…, message)`, `push(errors, …, message)`): the message literals there are its text.
fn bound_error_texts(code: &str, mask: &[bool]) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    for (at, _) in code.match_indices("let ") {
        if mask[at]
            || at > 0
                && (code.as_bytes()[at - 1].is_ascii_alphanumeric()
                    || code.as_bytes()[at - 1] == b'_')
        {
            continue;
        }
        let Some(eq) = (at + 4..code.len()).find(|&i| {
            !mask[i]
                && code.as_bytes()[i] == b'='
                && !matches!(code.as_bytes().get(i + 1), Some(b'=' | b'>'))
                && !matches!(code.as_bytes()[i - 1], b'=' | b'!' | b'<' | b'>')
        }) else {
            continue;
        };
        let names: Vec<&str> = code[at + 4..eq]
            .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
            .filter(|w| {
                w.starts_with(|c: char| c.is_ascii_lowercase()) && !["mut", "ref"].contains(w)
            })
            .collect();
        let end = statement_end(code, mask, eq + 1);
        // To the end of the function the binding is in.
        let rest = &code[end..];
        let function_end = [
            "\nfn ",
            "\npub fn ",
            "\npub(crate) fn ",
            "\n    fn ",
            "\n    pub fn ",
            "\n    pub(crate) fn ",
        ]
        .iter()
        .filter_map(|f| rest.find(f))
        .min()
        .map_or(code.len(), |n| end + n);
        let taken = ERROR_CALLS.iter().any(|call| {
            code[end..function_end].match_indices(call).any(|(c, _)| {
                let call_at = end + c;
                if mask[call_at] {
                    return false;
                }
                let open = call_at + code[call_at..].find('(').expect("a call");
                let close = close_of(code, mask, open);
                // The name as an argument, outside the call's strings: a name only interpolated
                // into a format (`{join}`) is a part of the message, not the message.
                let bare: String = (call_at..close)
                    .map(|i| {
                        if mask[i] {
                            ' '
                        } else {
                            code.as_bytes()[i] as char
                        }
                    })
                    .collect();
                carries_fix(&code[call_at..close])
                    && names.iter().any(|name| {
                        bare.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
                            .any(|w| w == *name)
                    })
            })
        });
        if taken {
            spans.push((eq, end));
        }
    }
    spans
}

/// Whether the literal at `at` is the `message:` field of a `ValidationError { … }` that is not an
/// app fault, a schema check or a known limitation, also after a field with braces of its own.
fn in_error_struct(code: &str, mask: &[bool], at: usize) -> bool {
    let before = code[..at].trim_end();
    if !before
        .strip_suffix("format!(")
        .unwrap_or(before)
        .trim_end()
        .ends_with("message:")
    {
        return false;
    }
    // The bracket that opens around the field.
    let field = code[..at].rfind("message:").expect("the field");
    let mut depth = 0;
    for i in (0..field).rev() {
        match code.as_bytes()[i] {
            _ if mask[i] => {}
            b'}' | b')' | b']' => depth += 1,
            b'{' | b'(' | b'[' if depth > 0 => depth -= 1,
            b'{' => {
                return code[..i].trim_end().ends_with("ValidationError")
                    && carries_fix(&code[i..close_of(code, mask, i)]);
            }
            b'(' | b'[' => return false,
            _ => {}
        }
    }
    false
}
