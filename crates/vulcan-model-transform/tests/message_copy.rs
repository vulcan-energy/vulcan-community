// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! The converter's messages (errors, notices, run blockers) reach the assessor as written, so a
//! message names a field by its label in the editor and says what to do, never a model key
//! (`vent_type`, `extra_json`), a model type or row name (any camel-case word: `SpaceHeatSystem`,
//! `NumberOfBedrooms`), the CSV section `Metadata` or a CSV row or column
//! (UI_Conventions §5 and §7), nor a UI action ("click", "Select this") or a fix button's label
//! ("Detach", "Place again"): where a button fixes it, the run control shows the button beside
//! the message.
//! The scan (`message_rules`) reads every string literal of three or more words in the
//! production source, except the text of a developer macro (`panic!`, `debug!`, `assert!`), an
//! `expect` or a text match (`contains`, `starts_with`), and raw strings (data, not messages).

#[path = "message_rules/fix.rs"]
mod fix;
mod message_rules;
mod source_scan;

#[test]
fn messages_name_no_internal_tokens() {
    let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let found = message_rules::findings(&source_scan::production_sources(&src, true), &[]);
    assert!(
        found.is_empty(),
        "{}:\n{}",
        message_rules::FIX,
        found.join("\n")
    );
}

#[test]
fn the_scan_finds_each_kind_of_token() {
    for (text, token) in [
        ("Ventilation needs vent_type here.", "vent_type"),
        (
            "Light '{name}' missing a value in extra_json.",
            "extra_json",
        ),
        ("Enter it in the CSV column now.", "CSV column"),
        ("Systems row '{name}' has no Type.", "row"),
        (
            "SpaceHeatSystem '{name}' has no emitters.",
            "SpaceHeatSystem",
        ),
        ("Set NumberOfBedrooms first.", "NumberOfBedrooms"),
        ("The Metadata section has no value.", "Metadata"),
        ("In the Fabric tab, click Use the first preset.", "click"),
        ("Select this line to fix it.", "select"),
        ("Layer 1: select a material.", "select"),
        ("Press the Join button.", "button"),
        ("Remove the roof, or choose Detach on 'C 1'.", "Detach"),
        ("Select Add roof on 'C 1'.", "Add roof"),
        (
            "Add a background vent to the kitchen.",
            "background vent → air vent",
        ),
        ("Vent '{name}' has no area.", "vent → air vent"),
        ("It uses the DESNZ default.", "DESNZ default → default"),
    ] {
        assert!(
            message_rules::internal_tokens(text)
                .iter()
                .any(|t| t == token),
            "{text}"
        );
    }
    assert!(message_rules::internal_tokens(
        "Radiator '{row_name}' has no length. Enter the length."
    )
    .is_empty());
    assert!(message_rules::internal_tokens("The battery stores 5 kWh for ECaaS.").is_empty());
    // A state, not an action.
    assert!(message_rules::internal_tokens("The selected wall has no area.").is_empty());
    // The word to use, and a phrase the owner kept, are not variants.
    assert!(message_rules::internal_tokens(
        "Air vents and trickle vents count. The vent area per perimeter is fine. It uses the default."
    )
    .is_empty());
    let (_, text, _) =
        message_rules::literals("let x = format!(\"Enter the \\\n    width.\");").remove(0);
    assert_eq!(text, "Enter the width.");
    // An escape is not part of a word: `\nEnter` is not a camel-case name.
    let (_, text, _) =
        message_rules::literals("let x = \"The wall has no width.\\nEnter it.\";").remove(0);
    assert!(message_rules::internal_tokens(&text).is_empty(), "{text}");
}

/// A message names a model field by its label (`field_words`, which reads the editor's
/// `field_labels.json`) and a stored value by `value_words`, both in `metadata_labels.rs`:
/// never a key split at its underscores elsewhere ("temp diff emit dsgn" for the design
/// temperature drop), and no second `fn field_words`. `metadata_labels::
/// every_schema_field_reads_as_words` holds `field_words` to plain words.
#[test]
fn a_message_names_a_field_by_its_label() {
    let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let found: Vec<String> = source_scan::production_sources(&src, true)
        .iter()
        .filter(|(path, _)| !path.ends_with("metadata_labels.rs"))
        .flat_map(|(path, text)| {
            text.lines()
                .enumerate()
                .filter(|(_, line)| {
                    line.contains(".replace('_'") || line.contains("fn field_words")
                })
                .map(move |(i, line)| format!("{}:{}: {}", path.display(), i + 1, line.trim()))
        })
        .collect();
    assert!(
        found.is_empty(),
        "Name the field with crate::metadata_labels::field_words, a value with value_words:\n{}",
        found.join("\n")
    );
}

/// A sentence that tells the assessor what to do names its object (`fix::fix_sentence_problem`):
/// the Elements panel shows the fix beside the element's name.
#[test]
fn every_fix_sentence_stands_alone() {
    let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let found = fix::fix_findings(&source_scan::production_sources(&src, true));
    assert!(
        found.is_empty(),
        "Name what to change in each sentence that starts with a verb, not \"it\" or \"them\":\n{}",
        found.join("\n")
    );
}

/// A message whose fix sentence says to Refit or to Place again carries that fix
/// (`fix::named_fix_missing`): the button shows beside it on every surface (`issueAction`).
#[test]
fn a_message_that_names_a_fix_button_carries_its_fix() {
    let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let found = fix::named_fix_findings(&source_scan::production_sources(&src, true));
    assert!(
        found.is_empty(),
        "Wrap the error in with_fix(IssueFix::…) for the fix its message names:\n{}",
        found.join("\n")
    );
}

#[test]
fn the_named_fix_rule_reads_each_fix_sentence() {
    for (statement, text, missing) in [
        (
            "error(\"BAY\", path, format!(",
            "Bay '{name}' lost a wall. Place the bay again.",
            Some("IssueFix::PlaceAgain"),
        ),
        (
            "with_fix(IssueFix::PlaceAgain, error(\"BAY\", path, format!(",
            "Bay '{name}' lost a wall. Place the bay again.",
            None,
        ),
        (
            "format!(",
            "{subject} is cut. Refit {object}.",
            Some("IssueFix::Refit"),
        ),
        (
            "with_fix(IssueFix::Refit, error(\"X\", path, format!(",
            "{subject} is cut. Refit {object}.",
            None,
        ),
        (
            "error(\"ROOF\", path, format!(",
            "The roof is not in the model. Draw the part again.",
            None,
        ),
        (
            "error(\"BAY\", path, format!(",
            "The bay moved. Choose Place again to move the bay onto the wall.",
            Some("IssueFix::PlaceAgain"),
        ),
    ] {
        assert_eq!(fix::named_fix_missing(statement, text), missing, "{text}");
    }
}

#[test]
fn the_fix_sentence_rule_reads_each_fix_sentence() {
    for (text, problem) in [
        ("The wall has no width. Enter the width.", None),
        ("The wall has no width. Enter it.", Some("Enter it.")),
        (
            "Choose the wall it sits in.",
            Some("Choose the wall it sits in."),
        ),
        ("Remove them. The wall has no width.", Some("Remove them.")),
        ("The wall has no width. The editor needs it.", None),
        ("The wall has no width.", None),
        ("The wall has no width. {fix}.", None),
    ] {
        assert_eq!(fix::fix_sentence_problem(text), problem, "{text}");
    }
}

/// Each known limitation names its question and its method note, so the gap is tracked upstream.
#[test]
fn each_limitation_names_its_question_and_method_note() {
    let limitations = fix::limitations();
    assert!(!limitations.is_empty());
    for (code, source) in limitations {
        let source = source.as_str().unwrap_or_default();
        assert!(
            source.contains("question E") && source.contains("method note "),
            "{code}: {source}"
        );
    }
}

/// Every converter error has a fix sentence (`fix::has_fix`): the Elements panel shows it as the
/// row's fix, never a sentence that only states the fault.
#[test]
fn an_error_has_a_fix_sentence() {
    for (text, fixed) in [
        ("The wall has no width. Enter the width.", true),
        ("Wall '{name}': choose its type.", false),
        ("The wall has no width. There is no default.", false),
        ("The wall has no width. {fix}", true),
        (
            "'{label}' is not stated. {} '{label}' in Global Settings.",
            true,
        ),
        ("{} is basement '{}'.", false),
        ("{who} needs a product. {fix}.{listed}", true),
    ] {
        assert_eq!(fix::has_fix(text), fixed, "{text}");
    }
}

/// The fix rule reads a message built apart and passed to an error (`let message = format!(…)`,
/// then `push(errors, …, message)`), and an error's `message:` field, as it reads a literal in the
/// call; a part only interpolated into the message, and a notice, are not read.
#[test]
fn the_fix_rule_reads_a_message_built_apart() {
    let findings = |code: &str| fix::fix_findings(&[("x.rs".into(), code.to_string())]);
    let bound = "fn f() {\n    let message = format!(\"The wall {w} has no width. There is no default.\");\n    push(errors, path, message);\n}\n";
    assert_eq!(findings(bound).len(), 1, "{bound}");
    assert!(findings(&bound.replace("There is no default.", "Enter the width.")).is_empty());
    let field = "fn f() {\n    errors.push(ValidationError {\n        code: \"E_X\".into(),\n        message: format!(\"The wall {w} has no width. There is no default.\"),\n    });\n}\n";
    assert_eq!(findings(field).len(), 1, "{field}");
    // After a field with braces of its own, and a `"…".to_string()` bound and passed in.
    let braced = field.replace(
        "        message:",
        "        condition: Some(Foo { a: 1 }),\n        message:",
    );
    assert_eq!(findings(&braced).len(), 1, "{braced}");
    let string = "fn f() {\n    let message = \"The wall has no width. There is no default.\".to_string();\n    push(errors, path, message);\n}\n";
    assert_eq!(findings(string).len(), 1, "{string}");
    let part = "fn f() {\n    let join = format!(\"Or set {x} to Yes. Vulcan then joins them.\");\n    push_non_fatal(\"E027\", path, &format!(\"Too many segments. Combine the objects.{join}\"));\n}\n";
    assert!(findings(part).is_empty(), "{part}");
    let notice = "fn f() {\n    let fix = 1;\n    notices.push(notice(path, format!(\"The wall {w} uses the default. There is no more.\")));\n    errors.push(error(\"X\", path, fix));\n}\n";
    assert!(findings(notice).is_empty(), "{notice}");
}
