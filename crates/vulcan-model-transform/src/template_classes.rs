// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! The class of every leaf of the pinned defaults templates (`template_classes.json`): what the
//! converter may take from the template into HEM input (principle 3). Each HEM target bundle pins
//! its template's bytes, so the converter never fixes a template value by editing the file: it
//! strips the leaves no model may take (`strip`), names a design fact the model does not state,
//! and supplies a method value from code. The editor reads the same table, so it shows no default
//! the converter does not use (`geometry-editor` `lib/templateClasses.ts`).

use serde::Deserialize;
use serde_json::Value;
use std::sync::LazyLock;

/// What a template leaf is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Class {
    /// The assessor states it. Stripped; the converter names it when absent.
    DesignFact,
    /// A method value the converter gives from code, with its source. Stripped.
    Supplied,
    /// No engine reads it. Stripped.
    Drop,
    /// Equals its source (`value`). Kept.
    Convention,
    /// A name, a type or an empty container. Kept.
    Structural,
    /// The converter deletes, rebuilds or never reads it, or the CSV owns it. Kept.
    Unreachable,
}

impl Class {
    pub(crate) fn stripped(self) -> bool {
        matches!(self, Self::DesignFact | Self::Supplied | Self::Drop)
    }
}

#[derive(Debug, Deserialize)]
pub(crate) struct Leaf {
    pub(crate) path: String,
    pub(crate) class: Class,
    /// A design fact's Metadata row, which the target names when the model does not state it
    /// (the gate test checks it).
    #[serde(default)]
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) row: Option<String>,
    /// A convention's value: the template's must equal it (the gate test checks it).
    #[serde(default)]
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) value: Option<Value>,
}

#[derive(Deserialize)]
struct Table {
    leaves: Vec<Leaf>,
}

pub(crate) static LEAVES: LazyLock<Vec<Leaf>> = LazyLock::new(|| {
    serde_json::from_str::<Table>(include_str!("template_classes.json"))
        .expect("template_classes.json is the table")
        .leaves
});

/// Whether a pattern (`*` one segment, a final `**` anything below) matches a leaf's segments.
fn matches(pattern: &str, segments: &[String]) -> bool {
    let parts: Vec<&str> = pattern.split('/').skip(1).collect();
    if parts.last() == Some(&"**") {
        let head = &parts[..parts.len() - 1];
        return segments.len() > head.len()
            && head.iter().zip(segments).all(|(p, s)| *p == "*" || p == s);
    }
    parts.len() == segments.len() && parts.iter().zip(segments).all(|(p, s)| *p == "*" || p == s)
}

/// The table row of a leaf: the first that matches.
pub(crate) fn class_of(segments: &[String]) -> Option<&'static Leaf> {
    LEAVES.iter().find(|leaf| matches(&leaf.path, segments))
}

/// Every leaf of a template: a scalar, or an empty object or array.
#[cfg(test)]
pub(crate) fn leaves(value: &Value) -> Vec<Vec<String>> {
    fn walk(value: &Value, at: &mut Vec<String>, out: &mut Vec<Vec<String>>) {
        let children: Vec<(String, &Value)> = match value {
            Value::Object(map) => map.iter().map(|(k, v)| (k.clone(), v)).collect(),
            Value::Array(items) => items
                .iter()
                .enumerate()
                .map(|(i, v)| (i.to_string(), v))
                .collect(),
            _ => Vec::new(),
        };
        if children.is_empty() {
            out.push(at.clone());
        }
        for (key, child) in children {
            at.push(key);
            walk(child, at, out);
            at.pop();
        }
    }
    let mut out = Vec::new();
    walk(value, &mut Vec::new(), &mut out);
    out
}

/// Remove every leaf no model may take from the template (`Class::stripped`), and any object or
/// array that strip empties. A leaf the table does not list is kept: the gate test fails on it.
pub(crate) fn strip(defaults: &mut Value) {
    fn walk(value: &mut Value, at: &mut Vec<String>) -> bool {
        match value {
            Value::Object(map) if !map.is_empty() => {
                map.retain(|key, child| {
                    at.push(key.clone());
                    let keep = walk(child, at);
                    at.pop();
                    keep
                });
                !map.is_empty()
            }
            Value::Array(items) if !items.is_empty() => {
                let mut index = 0;
                items.retain_mut(|child| {
                    at.push(index.to_string());
                    index += 1;
                    let keep = walk(child, at);
                    at.pop();
                    keep
                });
                !items.is_empty()
            }
            _ => !class_of(at).is_some_and(|leaf| leaf.class.stripped()),
        }
    }
    walk(defaults, &mut Vec::new());
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ModelProfile;

    /// The templates the HEM target bundles pin, byte for byte: every FHS target pins
    /// `defaults_template.json` (sha256 f9447c40…) and HEM:EPC `defaults_template_epc.json`
    /// (3dad35fa…), and the release gate holds the files to those bytes. The converter changes what it takes from them, never the files.
    const PINNED: [(&str, &str, ModelProfile); 2] = [
        (
            "defaults_template.json",
            include_str!("../../../data/defaults/defaults_template.json"),
            ModelProfile::Fhs,
        ),
        (
            "defaults_template_epc.json",
            include_str!("../../../data/defaults/defaults_template_epc.json"),
            ModelProfile::Epc,
        ),
    ];

    fn pinned() -> Vec<(&'static str, Value, ModelProfile)> {
        PINNED
            .iter()
            .map(|(name, json, profile)| (*name, serde_json::from_str(json).unwrap(), *profile))
            .collect()
    }

    /// The gate: a template leaf the table does not class could reach HEM input unseen.
    #[test]
    fn every_pinned_template_leaf_is_classed() {
        let mut unclassed = Vec::new();
        for (name, template, _) in pinned() {
            for leaf in leaves(&template) {
                if class_of(&leaf).is_none() {
                    unclassed.push(format!("{name}: /{}", leaf.join("/")));
                }
            }
        }
        assert!(
            unclassed.is_empty(),
            "Class these leaves in template_classes.json:\n{}",
            unclassed.join("\n")
        );
    }

    #[test]
    fn every_row_of_the_table_classes_a_pinned_leaf() {
        let templates = pinned();
        let all: Vec<Vec<String>> = templates.iter().flat_map(|(_, t, _)| leaves(t)).collect();
        let dead: Vec<&str> = LEAVES
            .iter()
            .filter(|row| {
                !all.iter()
                    .any(|leaf| std::ptr::eq(class_of(leaf).unwrap(), *row))
            })
            .map(|row| row.path.as_str())
            .collect();
        assert!(dead.is_empty(), "No pinned leaf takes these rows: {dead:?}");
    }

    #[test]
    fn a_convention_equals_its_source() {
        for (name, template, _) in pinned() {
            for leaf in leaves(&template) {
                let row = class_of(&leaf).unwrap();
                if row.class == Class::Convention {
                    let pointer =
                        crate::json_pointer(&leaf.iter().map(String::as_str).collect::<Vec<_>>());
                    assert_eq!(
                        template.pointer(&pointer),
                        row.value.as_ref(),
                        "{name}: {pointer} differs from its source: class it supplied and give the source value in code"
                    );
                }
            }
        }
    }

    /// A design fact on a Metadata row is named when absent: the target requires the row.
    #[test]
    fn a_metadata_design_fact_is_a_required_row() {
        for (name, template, profile) in pinned() {
            for leaf in leaves(&template) {
                let row = class_of(&leaf).unwrap();
                if let (Class::DesignFact, Some(metadata)) = (row.class, &row.row) {
                    assert!(
                        profile.required_metadata_rows().contains(&metadata.as_str())
                            || profile.desnz_default_rows().contains(&metadata.as_str())
                            // The party walls give it (HEM:EPC).
                            || metadata == "General_build_type"
                                && profile.derives_build_type_from_party_walls(),
                        "{name}: {metadata} is a design fact, but the target does not require it"
                    );
                }
            }
        }
    }

    #[test]
    fn strip_leaves_no_stripped_leaf_and_keeps_the_rest() {
        for (name, template, _) in pinned() {
            let mut stripped = template.clone();
            strip(&mut stripped);
            let left = leaves(&stripped);
            for leaf in &left {
                assert!(
                    !class_of(leaf).unwrap().class.stripped(),
                    "{name}: /{} left",
                    leaf.join("/")
                );
            }
            let kept = leaves(&template)
                .into_iter()
                .filter(|leaf| !class_of(leaf).unwrap().class.stripped())
                .count();
            assert_eq!(left.len(), kept, "{name}: strip removed a kept leaf");
        }
    }
}
