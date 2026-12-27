// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! Schema projection shared by standalone conversion and changed scenarios.
//! Projection uses declarations, never validator error lists: a failed conditional
//! can report valid declared fields as unevaluated alongside the actual error.
use crate::{
    clone_for_hem_validation, schema_validation::normalized_schema_document, ValidationError,
    ValidationResult,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::hash::{Hash, Hasher};

thread_local! {
    /// Compiled `if` conditions for the schema projected most recently on this
    /// thread, keyed by that schema's content hash. Every condition embeds the
    /// schema's definitions, so compiling one per visited instance dominated
    /// preparation; a different schema content starts a fresh cache.
    static CONDITIONS: RefCell<(u64, HashMap<String, jsonschema::Validator>)> =
        RefCell::new((0, HashMap::new()));
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SchemaOmission {
    pub code: String,
    pub path: String,
    pub message: String,
    /// A lodgement-evidence notice's stated value, without the instruction the message adds
    /// ("'Wall (N)' states its U-value: 0.18"); none on any other notice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// The values that rule a field out, when a conditional branch of the schema forbids it
    /// (`{"variable_flow": false}`: fixed flow takes no maximum flow rate; `{}` when the rule's
    /// test is not a simple value); none on any other omission.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub condition: Option<Value>,
    /// The CSV row the omission is on, as `ValidationError::row_path`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FinalizedModel {
    pub model: Value,
    pub omissions: Vec<SchemaOmission>,
    pub validation: ValidationResult,
}

thread_local! {
    /// The compiled validator of the schema finalized most recently on this thread, keyed by
    /// its content hash. A target schema (EPC: 623 KB) is compiled once, not per model.
    static VALIDATOR: RefCell<Option<(u64, std::rc::Rc<jsonschema::Validator>)>> =
        const { RefCell::new(None) };
}

fn schema_hash(schema: &Value) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    schema.to_string().hash(&mut hasher);
    hasher.finish()
}

pub fn finalize_model(candidate: &Value, schema: &Value) -> Result<FinalizedModel, String> {
    finalize_model_explained(candidate, schema, &|_| false)
}

/// [`finalize_model`], where `explained` says which model paths a converter error already
/// explains: a set of alternatives there stays one error, which that converter error stands for
/// (`transform_geometry_csv` drops it), rather than the field errors of the form read as the
/// value's.
pub fn finalize_model_explained(
    candidate: &Value,
    schema: &Value,
    explained: &dyn Fn(&str) -> bool,
) -> Result<FinalizedModel, String> {
    let (model, omissions) = project_model(candidate, schema)?;
    let schema = normalized_schema_document(schema.clone());
    let key = schema_hash(&schema);
    let validator = VALIDATOR.with(|cache| -> Result<_, String> {
        let mut cache = cache.borrow_mut();
        if let Some((cached, validator)) = cache.as_ref() {
            if *cached == key {
                return Ok(validator.clone());
            }
        }
        let validator =
            std::rc::Rc::new(jsonschema::validator_for(&schema).map_err(|e| e.to_string())?);
        *cache = Some((key, validator.clone()));
        Ok(validator)
    })?;
    let validation_model = clone_for_hem_validation(&model);
    let errors = validator
        .iter_errors(&validation_model)
        .flat_map(|e| {
            matching_alternative_errors(&e, &schema, explained)
                .into_iter()
                .map(|e| {
                    let schema_path = e.schema_path().to_string();
                    let keyword = schema_path.rsplit('/').next().map(str::to_owned);
                    let mut path = e.instance_path().to_string();
                    // An element's U-value-or-resistance alternatives name no field: the
                    // error sits on the U-value, so no other `oneOf` reads as them.
                    if keyword.as_deref() == Some("oneOf")
                        && schema_at(&schema, &schema_path).is_some_and(u_value_or_resistance)
                    {
                        path.push_str(U_VALUE_OR_RESISTANCE_FIELD);
                    }
                    ValidationError {
                        row_path: None,
                        code: "E026".into(),
                        path,
                        message: e.to_string(),
                        keyword,
                        setting: None,
                        alternatives: Vec::new(),
                        fix: None,
                        schema_path: Some(schema_path),
                    }
                })
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    // A failed conditional reports its declared fields as unevaluated beside the real error at
    // or under that path (a per-metre radiator without `n` lists `c_per_m` and `length`, and its
    // system lists `emitters`). Projection already removed undeclared fields, so only the real
    // error is kept.
    let real_error_at = |path: &str| {
        errors.iter().any(|e| {
            e.keyword.as_deref() != Some("unevaluatedProperties")
                && (e.path == path || e.path.starts_with(&format!("{path}/")))
        })
    };
    let errors = errors
        .iter()
        .filter(|e| {
            e.keyword.as_deref() != Some("unevaluatedProperties") || !real_error_at(&e.path)
        })
        .filter(|e| !unchosen_condition(e, &schema, &validation_model, &errors))
        .cloned()
        .collect::<Vec<_>>();
    Ok(FinalizedModel {
        model,
        omissions,
        validation: ValidationResult {
            is_valid: errors.is_empty(),
            errors,
        },
    })
}

/// A conditional's required fields on a value that does not state what the condition tests: an
/// `if` whose properties are each a `const` holds when those fields are absent, so a heat pump
/// with no source type is asked for its heat network inputs, and a ground floor with no floor
/// type for a basement's depth (an `if` that is `anyOf` such tests). Only where each tested field
/// has its own missing-field error in `errors`; the conditional's fields follow once it is stated.
fn unchosen_condition(
    error: &ValidationError,
    schema: &Value,
    model: &Value,
    errors: &[ValidationError],
) -> bool {
    let Some(then) = error
        .schema_path
        .as_deref()
        .filter(|_| error.keyword.as_deref() == Some("required"))
        .and_then(|path| path.strip_suffix("/then/required"))
    else {
        return false;
    };
    let (Some(condition), Some(value)) = (
        schema_at(schema, &format!("{then}/if")),
        model.pointer(&error.path).and_then(Value::as_object),
    ) else {
        return false;
    };
    // The `if`'s own tests and those of each alternative under it. An alternative that tests
    // anything but its fields' properties (a `required`, a `not`) may be what holds: no claim.
    let alternatives: Vec<&Value> = ["anyOf", "oneOf"]
        .iter()
        .filter_map(|keyword| condition[*keyword].as_array())
        .flatten()
        .collect();
    if alternatives.iter().any(|a| {
        a.as_object()
            .is_none_or(|a| a.keys().any(|k| k != "properties"))
    }) {
        return false;
    }
    let condition: Vec<(&String, &Value)> = std::iter::once(condition)
        .chain(alternatives)
        .filter_map(|c| c["properties"].as_object())
        .flatten()
        .collect();
    let asked = |field: &str| {
        errors.iter().any(|e| {
            e.path == error.path
                && e.keyword.as_deref() == Some("required")
                && e.message == format!("\"{field}\" is a required property")
        })
    };
    !condition.is_empty()
        && condition.iter().all(|(field, test)| {
            test.get("const").is_some() && !value.contains_key(field.as_str()) && asked(field)
        })
}

/// Where an error on a building element's U-value-or-resistance alternatives sits, under the
/// element (`epc_mappings.rs` puts HEM:EPC's own error there too).
pub(crate) const U_VALUE_OR_RESISTANCE_FIELD: &str = "/u_value";

/// A `oneOf` whose alternatives require exactly one of the U-value and the thermal resistance
/// (FHS states only `required`; HEM:EPC also refuses null for the field).
pub(crate) fn u_value_or_resistance(alternatives: &Value) -> bool {
    let mut stated: Vec<&str> = alternatives
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(
            |branch| match branch.get("required")?.as_array()?.as_slice() {
                [field] => field.as_str(),
                _ => None,
            },
        )
        .collect();
    stated.sort_unstable();
    alternatives.as_array().is_some_and(|a| a.len() == 2)
        && stated == ["thermal_resistance_construction", "u_value"]
}

/// The schema value an error's schema path names, through the `$ref`s on that path.
fn schema_at<'a>(root: &'a Value, schema_path: &str) -> Option<&'a Value> {
    let mut node = root;
    for segment in schema_path.split('/').skip(1) {
        let segment = segment.replace("~1", "/").replace("~0", "~");
        node = match node {
            _ if segment == "$ref" => resolve(node, root).ok()?,
            Value::Array(items) => items.get(crate::builder::parse_number::<usize>(&segment)?)?,
            _ => node.get(&segment)?,
        };
    }
    Some(node)
}

/// The errors that say why a value matches none of its `anyOf`/`oneOf` alternatives: those of
/// the one alternative the value is written as. An alternative is not the value's when it fails
/// on the value's own type (an object against `null`), on a direct field's `const` (the
/// `type` that picks a hot water source's form), or on a missing direct field that must be a
/// `const` (HEM:EPC's existing-building forms require `model_type: hemie`, which a new build's
/// system never states; not where `explained` says a converter error names the fault). When
/// exactly one alternative is left, its errors are reported; otherwise the alternatives error
/// itself stays.
fn matching_alternative_errors<'a, 'i>(
    error: &'a jsonschema::ValidationError<'i>,
    schema: &Value,
    explained: &dyn Fn(&str) -> bool,
) -> Vec<&'a jsonschema::ValidationError<'i>> {
    use jsonschema::error::ValidationErrorKind as Kind;
    let (Kind::AnyOf { context } | Kind::OneOfNotValid { context }) = error.kind() else {
        return vec![error];
    };
    let path = error.instance_path().to_string();
    // The constant-field rule's schema; none where a converter error explains the value.
    let constants = (!explained(&path)).then_some(schema);
    match value_forms(context, &path, constants).as_slice() {
        [only] => only
            .iter()
            .flat_map(|e| matching_alternative_errors(e, schema, explained))
            .collect(),
        _ => vec![error],
    }
}

type Branch = Vec<jsonschema::ValidationError<'static>>;

/// A nested set of alternatives a branch fails at `path` itself (a discriminated union inside one
/// of the outer forms).
fn nested_set<'a>(branch: &'a Branch, path: &str) -> Option<&'a [Branch]> {
    use jsonschema::error::ValidationErrorKind as Kind;
    branch.iter().find_map(|e| match e.kind() {
        Kind::AnyOf { context } | Kind::OneOfNotValid { context }
            if e.instance_path().to_string() == path =>
        {
            Some(context.as_slice())
        }
        _ => None,
    })
}

/// Whether `at` is a direct field of the value at `path`.
fn direct_field(path: &str, at: &str) -> bool {
    at.strip_prefix(path)
        .and_then(|rest| rest.strip_prefix('/'))
        .is_some_and(|field| !field.contains('/'))
}

/// Whether a branch reads the value as a map whose entries are of another type: two or more
/// direct fields fail on type at one schema location, which only a map's entry schema gives
/// (HEM:EPC's `Zone` as zones by name, read against an existing building's one HEMIE zone).
/// An array's items share one schema location too: they are not fields, so not counted.
fn map_of_other_entries(branch: &Branch, path: &str) -> bool {
    use jsonschema::error::ValidationErrorKind as Kind;
    let mut fields: HashMap<String, HashSet<String>> = HashMap::new();
    for e in branch {
        let at = e.instance_path().to_string();
        let item = at
            .rsplit('/')
            .next()
            .is_some_and(|key| !key.is_empty() && key.bytes().all(|b| b.is_ascii_digit()));
        if matches!(e.kind(), Kind::Type { .. }) && direct_field(path, &at) && !item {
            fields
                .entry(e.schema_path().to_string())
                .or_default()
                .insert(at);
        }
    }
    fields.values().any(|fields| fields.len() >= 2)
}

/// Whether a branch fails on the value's own type or on a direct field's `const`.
fn wrong_type_or_constant(branch: &Branch, path: &str) -> bool {
    use jsonschema::error::ValidationErrorKind as Kind;
    branch.iter().any(|e| {
        let at = e.instance_path().to_string();
        match e.kind() {
            Kind::Type { .. } => at == path,
            Kind::Constant { .. } => direct_field(path, &at),
            _ => false,
        }
    })
}

/// The innermost forms a branch stands for, each with the levels above it (their errors at the
/// path count for the form too: an existing-building form's own `model_type` beside its nested
/// volume forms). A branch with no nested set at the path is one form.
fn leaf_forms<'a>(branch: &'a Branch, path: &str) -> Vec<Vec<&'a Branch>> {
    match nested_set(branch, path) {
        Some(context) => context
            .iter()
            .filter(|b| !wrong_type_or_constant(b, path))
            .flat_map(|b| leaf_forms(b, path))
            .map(|mut chain| {
                chain.push(branch);
                chain
            })
            .collect(),
        None => vec![vec![branch]],
    }
}

/// The alternatives of one set the value at `path` can be written as. A form is not the value's
/// when it fails on the value's own type, on a direct field's `const`, or holds a nested set none
/// of whose forms is the value's. With `constants`, also when each of its innermost forms
/// requires a direct `const` field the value lacks that another remaining innermost form (of
/// any set here) does not require: HEM:EPC's existing-building forms and their `model_type`;
/// and when it reads the value as a map whose entries are of another type.
fn value_forms<'a>(
    context: &'a [Branch],
    path: &str,
    constants: Option<&Value>,
) -> Vec<&'a Branch> {
    use jsonschema::error::ValidationErrorKind as Kind;
    let forms: Vec<&Branch> = context
        .iter()
        .filter(|branch| !wrong_type_or_constant(branch, path))
        .filter(|branch| !leaf_forms(branch, path).is_empty())
        .collect();
    let Some(schema) = constants else {
        return forms;
    };
    let forms: Vec<&Branch> = forms
        .into_iter()
        .filter(|branch| !map_of_other_entries(branch, path))
        .collect();
    let leaves: Vec<Vec<&Branch>> = forms.iter().flat_map(|b| leaf_forms(b, path)).collect();
    let missing = |chain: &Vec<&Branch>| -> Vec<String> {
        chain
            .iter()
            .flat_map(|branch| branch.iter())
            .filter(|e| e.instance_path().to_string() == path)
            .filter_map(|e| match e.kind() {
                Kind::Required { property } => property.as_str().map(str::to_string),
                _ => None,
            })
            .collect()
    };
    // A missing field every remaining form asks for tells none of them apart.
    let mut every_form_asks = leaves.first().map(missing).unwrap_or_default();
    for leaf in leaves.iter().skip(1) {
        let asked = missing(leaf);
        every_form_asks.retain(|field| asked.contains(field));
    }
    let lacks_constant = |chain: &Vec<&Branch>| {
        chain.iter().flat_map(|branch| branch.iter()).any(|e| {
            let Kind::Required { property } = e.kind() else {
                return false;
            };
            let schema_path = e.schema_path().to_string();
            e.instance_path().to_string() == path
                && property.as_str().is_some_and(|field| {
                    !every_form_asks.iter().any(|asked| asked == field)
                        && schema_path
                            .strip_suffix("/required")
                            .and_then(|object| schema_at(schema, object))
                            .and_then(|object| object["properties"].get(field))
                            .is_some_and(|field| field.get("const").is_some())
                })
        })
    };
    forms
        .into_iter()
        .filter(|branch| {
            leaf_forms(branch, path)
                .into_iter()
                .any(|chain| !lacks_constant(&chain))
        })
        .collect()
}

/// The source is never mutated. `General.built_form` is product/SAP metadata;
/// retain it in the prepared model and exclude it only at the engine boundary.
pub fn project_model(
    candidate: &Value,
    schema: &Value,
) -> Result<(Value, Vec<SchemaOmission>), String> {
    let schema = normalized_schema_document(schema.clone());
    let schema_key = schema_hash(&schema);
    CONDITIONS.with(|cache| {
        let mut cache = cache.borrow_mut();
        if cache.0 != schema_key {
            *cache = (schema_key, HashMap::new());
        }
    });
    let mut model = candidate.clone();
    let mut omissions = Vec::new();
    loop {
        let prior_omissions = omissions.len();
        project(&mut model, &[&schema], &schema, "", &mut omissions)?;
        // Removing an undeclared condition input can change the applicable branch.
        // Projection only removes fields, so reaching no further omissions terminates.
        if omissions.len() == prior_omissions {
            break;
        }
    }
    omissions.sort_by(|a, b| a.path.cmp(&b.path));
    Ok((model, omissions))
}

fn pointer(path: &str, key: &str) -> String {
    format!("{}/{}", path, key.replace('~', "~0").replace('/', "~1"))
}

fn resolve<'a>(schema: &'a Value, root: &'a Value) -> Result<&'a Value, String> {
    let Some(reference) = schema.get("$ref").and_then(Value::as_str) else {
        return Ok(schema);
    };
    let fragment = reference
        .strip_prefix('#')
        .ok_or_else(|| format!("Unsupported external schema reference {reference}"))?;
    root.pointer(fragment)
        .ok_or_else(|| format!("Unresolved schema reference {reference}"))
}

/// `root` must be the schema `project_model` keyed the condition cache with.
fn matches_condition(condition: &Value, instance: &Value, root: &Value) -> Result<bool, String> {
    CONDITIONS.with(|cache| {
        let conditions = &mut cache.borrow_mut().1;
        let key = condition.to_string();
        if !conditions.contains_key(&key) {
            let mut document = json!({"allOf": [condition]});
            for key in ["$schema", "$defs", "definitions"] {
                if let Some(value) = root.get(key) {
                    document[key] = value.clone();
                }
            }
            let validator = jsonschema::validator_for(&document).map_err(|e| e.to_string())?;
            conditions.insert(key.clone(), validator);
        }
        Ok(conditions[&key].is_valid(instance))
    })
}

// Select variants by value kind and explicit discriminators, not by full validity.
// An invalid declared optional field must not deselect its own branch. Ambiguous
// alternatives are preserved unchanged, leaving validation to report ambiguity.
fn compatible(
    schema: &Value,
    instance: &Value,
    root: &Value,
    depth: usize,
) -> Result<bool, String> {
    compatible_with(schema, instance, root, depth, false)
}

/// `strict` also requires each required `const` discriminator to be present, a required `enum`
/// one to be in its list (a supply's fuel), and every value of a map to suit the map's value
/// schema. Only the tie-break for alternatives that remain after presence uses it (EPC: a
/// full-input map beside a HEMIE map).
fn compatible_with(
    schema: &Value,
    instance: &Value,
    root: &Value,
    depth: usize,
    strict: bool,
) -> Result<bool, String> {
    if depth > 128 {
        return Err("Schema reference nesting exceeds 128".into());
    }
    let resolved = resolve(schema, root)?;
    if !std::ptr::eq(resolved, schema) {
        return compatible_with(resolved, instance, root, depth + 1, strict);
    }
    if let Some(kind) = schema.get("type").and_then(Value::as_str) {
        let matches = match kind {
            "object" => instance.is_object(),
            "array" => instance.is_array(),
            "null" => instance.is_null(),
            "string" => instance.is_string(),
            "boolean" => instance.is_boolean(),
            "number" | "integer" => instance.is_number(),
            _ => true,
        };
        if !matches {
            return Ok(false);
        }
    }
    if let Some(properties) = schema.get("properties").and_then(Value::as_object) {
        for (key, definition) in properties {
            let required = || {
                let required = schema.get("required").and_then(Value::as_array);
                required.is_some_and(|required| required.iter().any(|r| r == key))
            };
            if let Some(actual) = instance.get(key) {
                if let Some(expected) = definition.get("const") {
                    if actual != expected {
                        return Ok(false);
                    }
                }
                // Enumerations can constrain ordinary declared inputs, not just
                // discriminators. Invalid enum values must remain validation errors.
                let listed = definition.get("enum").and_then(Value::as_array);
                if strict && required() && listed.is_some_and(|l| !l.contains(actual)) {
                    return Ok(false);
                }
            } else if strict && definition.get("const").is_some() && required() {
                return Ok(false);
            }
        }
    }
    if strict {
        if let (Some(values), Some(value_schema)) = (
            instance.as_object(),
            schema.get("additionalProperties").filter(|v| v.is_object()),
        ) {
            if schema.get("properties").is_none() {
                for value in values.values() {
                    if !compatible_with(value_schema, value, root, depth + 1, true)? {
                        return Ok(false);
                    }
                }
            }
        }
    }
    for keyword in ["oneOf", "anyOf"] {
        if let Some(branches) = schema.get(keyword).and_then(Value::as_array) {
            let mut any = false;
            for branch in branches {
                any |= compatible_with(branch, instance, root, depth + 1, strict)?;
            }
            if !any {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

fn selected_branches<'a>(
    branches: &'a [Value],
    instance: &Value,
    root: &'a Value,
    depth: usize,
) -> Result<Vec<&'a Value>, String> {
    let mut selected = Vec::new();
    for branch in branches {
        if compatible(branch, instance, root, depth + 1)? {
            selected.push(branch);
        }
    }
    if selected.len() > 1 {
        let mut with_required = Vec::new();
        for branch in &selected {
            let resolved = resolve(branch, root)?;
            let present = resolved
                .get("required")
                .and_then(Value::as_array)
                .is_none_or(|required| {
                    required
                        .iter()
                        .filter_map(Value::as_str)
                        .all(|key| instance.get(key).is_some())
                });
            if present {
                with_required.push(*branch);
            }
        }
        // Do not erase an invalid declared field by selecting a branch based on
        // its validation result. Only presence distinguishes structural alternatives.
        if !with_required.is_empty() {
            selected = with_required;
        }
    }
    if selected.len() > 1 {
        let mut strict = Vec::new();
        for branch in &selected {
            if compatible_with(branch, instance, root, depth + 1, true)? {
                strict.push(*branch);
            }
        }
        if !strict.is_empty() {
            selected = strict;
        }
    }
    Ok(selected)
}

fn applicable<'a>(
    schema: &'a Value,
    instance: &Value,
    root: &'a Value,
    nodes: &mut Vec<&'a Value>,
    depth: usize,
) -> Result<(), String> {
    if depth > 128 {
        return Err("Schema reference nesting exceeds 128".into());
    }
    nodes.push(schema);
    let resolved = resolve(schema, root)?;
    if !std::ptr::eq(resolved, schema) {
        applicable(resolved, instance, root, nodes, depth + 1)?;
    }
    if let Some(all) = schema.get("allOf").and_then(Value::as_array) {
        for branch in all {
            applicable(branch, instance, root, nodes, depth + 1)?;
        }
    }
    if let Some(condition) = schema.get("if") {
        let matches = matches_condition(condition, instance, root)?;
        // A successful `if` also evaluates its property declarations.
        if matches {
            applicable(condition, instance, root, nodes, depth + 1)?;
        }
        let branch = if matches { "then" } else { "else" };
        if let Some(branch) = schema.get(branch) {
            applicable(branch, instance, root, nodes, depth + 1)?;
        }
    }
    for keyword in ["oneOf", "anyOf"] {
        if let Some(branches) = schema.get(keyword).and_then(Value::as_array) {
            let selected = selected_branches(branches, instance, root, depth)?;
            if selected.len() == 1 {
                applicable(selected[0], instance, root, nodes, depth + 1)?;
            }
        }
    }
    Ok(())
}

/// When `node` is the `then` or `else` of a conditional among `nodes`, the values its `if` states:
/// each tested field's `const` (`else` of a one-field true-or-false test takes the other value),
/// or `None` inside when the test is not that simple. `None` when `node` is no such branch.
fn branch_condition(node: &Value, nodes: &[&Value]) -> Option<Option<Value>> {
    nodes.iter().find_map(|parent| {
        let then = parent.get("then").is_some_and(|b| std::ptr::eq(b, node));
        let otherwise = parent.get("else").is_some_and(|b| std::ptr::eq(b, node));
        if !then && !otherwise {
            return None;
        }
        let tested = parent
            .get("if")
            .and_then(|c| c.get("properties"))
            .and_then(Value::as_object)
            .and_then(|properties| {
                properties
                    .iter()
                    .map(|(k, v)| v.get("const").map(|c| (k.clone(), c.clone())))
                    .collect::<Option<serde_json::Map<_, _>>>()
            })
            .filter(|tested| !tested.is_empty());
        Some(tested.and_then(|mut tested| {
            if then {
                return Some(Value::Object(tested));
            }
            let (key, value) = tested.iter_mut().next()?;
            let negated = !value.as_bool()?;
            let key = key.clone();
            (tested.len() == 1).then(|| json!({ key: negated }))
        }))
    })
}

fn key_matches(pattern: &str, key: &str) -> Result<bool, String> {
    let schema = json!({"type":"string", "pattern":pattern});
    jsonschema::validator_for(&schema)
        .map(|v| v.is_valid(&Value::String(key.into())))
        .map_err(|e| e.to_string())
}

fn project(
    value: &mut Value,
    schemas: &[&Value],
    root: &Value,
    path: &str,
    omissions: &mut Vec<SchemaOmission>,
) -> Result<(), String> {
    let mut nodes = Vec::new();
    for schema in schemas {
        applicable(schema, value, root, &mut nodes, 0)?;
    }
    let mut ambiguous = false;
    let mut product_forms = Vec::new();
    for node in &nodes {
        for keyword in ["oneOf", "anyOf"] {
            if let Some(branches) = node.get(keyword).and_then(Value::as_array) {
                let selected = selected_branches(branches, value, root, 0)?;
                ambiguous |= selected.len() != 1;
                if selected.len() > 1 && value.get("product_id").is_some() {
                    for form in selected {
                        let mut form_nodes = Vec::new();
                        applicable(form, value, root, &mut form_nodes, 0)?;
                        product_forms.push(form_nodes);
                    }
                }
            }
        }
    }
    if let Some(object) = value.as_object_mut() {
        let keys = object.keys().cloned().collect::<Vec<_>>();
        let mut removed = BTreeSet::new();
        let rules = nodes
            .iter()
            .map(|node| branch_condition(node, &nodes))
            .collect::<Vec<_>>();
        for key in keys {
            if path == "/General" && key == "built_form" {
                continue;
            }
            let mut children = Vec::new();
            let mut declared = false;
            let mut local_forbidden = false;
            let mut condition = None;
            let mut unevaluated_closed = false;
            for (node, rule) in nodes.iter().zip(&rules) {
                unevaluated_closed |=
                    node.get("unevaluatedProperties") == Some(&Value::Bool(false));
                let mut locally_declared = false;
                if let Some(property) = node.get("properties").and_then(|p| p.get(&key)) {
                    locally_declared = true;
                    // A branch that sets a key to `false` forbids it for this instance. A
                    // conditional's branch that allows it only as null (HEMIE's flow rates)
                    // forbids a stated value; the editor hides the field the same way
                    // (systemSchemaFlatten.ts). A chosen `oneOf` alternative does not: it is
                    // picked by the fields present, not a rule on them.
                    local_forbidden |= property == &Value::Bool(false);
                    if let Some(rule) = rule {
                        if property == &json!({"type":"null"})
                            && object.get(&key).is_some_and(|v| !v.is_null())
                        {
                            local_forbidden = true;
                            condition = condition
                                .or_else(|| Some(rule.clone().unwrap_or_else(|| json!({}))));
                        }
                    }
                    children.push(property);
                }
                if let Some(patterns) = node.get("patternProperties").and_then(Value::as_object) {
                    for (pattern, child) in patterns {
                        if key_matches(pattern, &key)? {
                            locally_declared = true;
                            children.push(child);
                        }
                    }
                }
                declared |= locally_declared;
                if !locally_declared {
                    match node.get("additionalProperties") {
                        Some(Value::Bool(false)) => local_forbidden = true,
                        Some(Value::Bool(true)) => declared = true,
                        Some(child) if child.is_object() => {
                            declared = true;
                            children.push(child);
                        }
                        _ => {}
                    }
                }
            }
            // Ambiguous unions are validation errors, not permission to erase fields, except one that
            // no form of a stated product takes: the product gives it.
            let refuses = |node: &&Value| {
                node["additionalProperties"] == false && node["properties"].get(&key).is_none()
            };
            local_forbidden |= !product_forms.is_empty()
                && product_forms.iter().all(|form| form.iter().any(refuses));
            if local_forbidden || (unevaluated_closed && !declared && !ambiguous) {
                removed.insert(key.clone());
                omissions.push(SchemaOmission { row_path: None, condition, label: None, code:"TARGET_FIELD_OMITTED".into(), path:pointer(path, &key), message:"Field is not allowed by the selected target schema in this context; the authored source is preserved.".into() });
            } else if !children.is_empty() {
                project(
                    object.get_mut(&key).unwrap(),
                    &children,
                    root,
                    &pointer(path, &key),
                    omissions,
                )?;
            }
        }
        for key in removed {
            object.remove(&key);
        }
    } else if let Some(array) = value.as_array_mut() {
        for (index, child) in array.iter_mut().enumerate() {
            let children = nodes
                .iter()
                .filter_map(|n| {
                    n.get("prefixItems")
                        .and_then(Value::as_array)
                        .and_then(|p| p.get(index))
                        .or_else(|| n.get("items"))
                })
                .collect::<Vec<_>>();
            if !children.is_empty() {
                project(
                    child,
                    &children,
                    root,
                    &pointer(path, &index.to_string()),
                    omissions,
                )?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_failed_conditional_reports_only_its_real_error() {
        // The shape of the FHS wet emitter schema: an `allOf` conditional nesting another.
        let schema = json!({"properties":{"emitters":{"type":"array","items":{
            "properties":{"type":{}},"unevaluatedProperties":false,
            "allOf":[{"if":{"properties":{"type":{"const":"radiator"}}},
                "then":{"required":["n"],"properties":{"length":{},"n":{}},
                    "if":{"required":["length"]},"then":{"properties":{"c_per_m":{}}}}}]}}},
            "unevaluatedProperties":false});
        let output = finalize_model(
            &json!({"emitters":[{"type":"radiator","c_per_m":0.01,"length":1.4}]}),
            &schema,
        )
        .unwrap();
        let errors: Vec<_> = output
            .validation
            .errors
            .iter()
            .map(|e| (e.path.as_str(), e.keyword.as_deref()))
            .collect();
        assert_eq!(errors, vec![("/emitters/0", Some("required"))]);
    }

    #[test]
    fn a_nullable_form_missing_its_constant_still_names_its_fields() {
        // An optional system (a back boiler's room heater): its form or null. Null is ruled out
        // by the value's type, so the one form left reports its own missing fields.
        let schema = json!({"properties":{"heater":{"anyOf":[
            {"type":"object","properties":{"type":{"const":"Room"},"supply":{"type":"string"}},"required":["type","supply"]},
            {"type":"null"}]}}});
        let mut errors: Vec<_> = finalize_model(&json!({"heater":{}}), &schema)
            .unwrap()
            .validation
            .errors
            .into_iter()
            .map(|e| e.message)
            .collect();
        errors.sort();
        assert_eq!(
            errors,
            [
                "\"supply\" is a required property",
                "\"type\" is a required property"
            ]
        );
    }

    #[test]
    fn a_constant_form_with_a_nested_set_is_still_not_the_values_form() {
        // HEM:EPC's cylinder: the new-build form, or the existing-building form that needs
        // `model_type: hemie` and states its size one of several ways (a nested set).
        let schema = json!({"properties":{"tank":{"anyOf":[
            {"type":"object","properties":{"volume":{"type":"number"}},"required":["volume"]},
            {"type":"object","properties":{"model_type":{"const":"hemie"},"volume":{"type":"number"},"category":{"type":"string"}},
             "required":["model_type"],"oneOf":[{"required":["volume"]},{"required":["category"]}]}]}}});
        let errors: Vec<_> = finalize_model(&json!({"tank":{}}), &schema)
            .unwrap()
            .validation
            .errors
            .into_iter()
            .map(|e| e.message)
            .collect();
        assert_eq!(errors, ["\"volume\" is a required property"]);
    }

    #[test]
    fn a_condition_on_an_unstated_field_asks_for_nothing_yet() {
        // The shape of HEM:EPC's heat pump: a heat network source needs its network inputs.
        let schema = json!({"properties":{"hp":{"type":"object","required":["source_type"],
            "properties":{"source_type":{"type":"string"},"network":{"type":"string"}},
            "allOf":[{"if":{"properties":{"source_type":{"const":"HeatNetwork"}}},"then":{"required":["network"]}}]}}});
        let errors = |model: Value| -> Vec<String> {
            finalize_model(&model, &schema)
                .unwrap()
                .validation
                .errors
                .into_iter()
                .map(|e| e.message)
                .collect()
        };
        assert_eq!(
            errors(json!({"hp":{}})),
            ["\"source_type\" is a required property"]
        );
        assert_eq!(
            errors(json!({"hp":{"source_type":"HeatNetwork"}})),
            ["\"network\" is a required property"]
        );
    }

    #[test]
    fn a_form_that_needs_a_constant_field_the_value_lacks_is_not_its_form() {
        // The shape of HEM:EPC's heat sources: the new-build form, and the existing-building form
        // that also requires `model_type: hemie`. A value without `model_type` is the new-build form.
        let schema = json!({"properties":{"HeatSourceWet":{"additionalProperties":{"anyOf":[
            {"type":"object","properties":{"type":{"const":"HeatPump"},"source_type":{"type":"string"}},"required":["type","source_type"]},
            {"type":"object","properties":{"type":{"const":"HeatPump"},"model_type":{"const":"hemie"},"age":{"type":"string"}},"required":["type","model_type","age"]}]}}}});
        let errors = |model: Value| -> Vec<(String, String)> {
            finalize_model(&model, &schema)
                .unwrap()
                .validation
                .errors
                .into_iter()
                .map(|e| (e.path, e.message))
                .collect()
        };
        assert_eq!(
            errors(json!({"HeatSourceWet":{"hp":{"type":"HeatPump"}}})),
            [(
                "/HeatSourceWet/hp".to_owned(),
                "\"source_type\" is a required property".to_owned()
            )]
        );
        // A missing field that is not a constant does not tell the forms apart: the whole set stays.
        let both = errors(json!({"HeatSourceWet":{"hp":{"type":"HeatPump","model_type":"hemie"}}}));
        assert_eq!(both.len(), 1, "{both:?}");
        assert!(both[0].1.contains("anyOf"), "{both:?}");
    }

    #[test]
    fn a_value_matching_no_alternative_reports_the_errors_of_the_one_it_is_written_as() {
        // The shape of a hot water source: its forms, each picked by its `type`, or null.
        let form = |kind: &str| json!({"type":"object","properties":{"type":{"const":kind},"HeatSourceWet":{"type":"string"}},"required":["type","HeatSourceWet"]});
        let schema = |forms: Value| json!({"properties":{"HotWaterSource":{"additionalProperties":{"anyOf":[forms,{"type":"null"}]}}}});
        let errors = |schema: &Value, model: Value| -> Vec<(String, String)> {
            finalize_model(&model, schema)
                .unwrap()
                .validation
                .errors
                .into_iter()
                .map(|e| (e.path, e.message))
                .collect()
        };
        let combi = json!({"HotWaterSource":{"Hot water":{"type":"CombiBoiler"}}});
        let one_set = schema(json!({"oneOf":[form("CombiBoiler"), form("StorageTank")]}));
        assert_eq!(
            errors(&one_set, combi.clone()),
            [(
                "/HotWaterSource/Hot water".to_owned(),
                "\"HeatSourceWet\" is a required property".to_owned()
            )]
        );
        // A type no form takes, or two forms the value could be, keep the alternatives error.
        let unknown = errors(
            &one_set,
            json!({"HotWaterSource":{"Hot water":{"type":"Kettle"}}}),
        );
        assert!(
            unknown.len() == 1 && unknown[0].1.contains("not valid under any"),
            "{unknown:?}"
        );
        let two_sets = schema(
            json!({"anyOf":[{"oneOf":[form("CombiBoiler")]},{"oneOf":[form("CombiBoiler")]}]}),
        );
        let ambiguous = errors(&two_sets, combi);
        assert!(
            ambiguous.len() == 1 && ambiguous[0].1.contains("not valid under any"),
            "{ambiguous:?}"
        );
    }

    #[test]
    fn the_u_value_or_resistance_alternatives_sit_on_the_u_value_and_no_other_one_of_does() {
        // FHS: a building element states exactly one of the two (inline). The core schema: an
        // element is one of its forms, each picked by its `type` (through a `$ref`).
        let fhs = json!({"properties":{"Zone":{"additionalProperties":{"properties":{"BuildingElement":{"additionalProperties":{
            "properties":{"type":{},"u_value":{},"thermal_resistance_construction":{}},
            "oneOf":[{"required":["thermal_resistance_construction"]},{"required":["u_value"]}]}}}}}}});
        let core = json!({"$defs":{"Element":{"oneOf":[
                {"properties":{"type":{"const":"BuildingElementOpaque"}},"required":["type"]},
                {"properties":{"type":{"const":"BuildingElementGround"}},"required":["type"]}]}},
            "properties":{"Zone":{"additionalProperties":{"properties":{"BuildingElement":{"additionalProperties":{"$ref":"#/$defs/Element"}}}}}}});
        let errors = |schema: &Value, element: Value| -> Vec<(String, Option<String>)> {
            finalize_model(
                &json!({"Zone":{"Z":{"BuildingElement":{"Wall":element}}}}),
                schema,
            )
            .unwrap()
            .validation
            .errors
            .into_iter()
            .map(|e| (e.path, e.keyword))
            .collect()
        };
        let on_u_value = vec![(
            "/Zone/Z/BuildingElement/Wall/u_value".to_owned(),
            Some("oneOf".to_owned()),
        )];
        // Neither stated, or both.
        assert_eq!(
            errors(&fhs, json!({"type":"BuildingElementOpaque"})),
            on_u_value
        );
        assert_eq!(
            errors(
                &fhs,
                json!({"type":"BuildingElementOpaque","u_value":1,"thermal_resistance_construction":1})
            ),
            on_u_value
        );
        // A form the core schema does not take stays on the element.
        assert_eq!(
            errors(&core, json!({"type":"Kettle"})),
            [(
                "/Zone/Z/BuildingElement/Wall".to_owned(),
                Some("oneOf".to_owned())
            )]
        );
        // The HEM:EPC schema's element forms: each picked by its `type` through a `$ref`, with
        // alternatives that also refuse null.
        let epc: Value = serde_json::from_str(include_str!(
            "../../../data/schemas/hem_epc_orchestrator_input.schema.json"
        ))
        .unwrap();
        let epc = json!({"$defs": epc["$defs"], "properties":{"Zone":{"additionalProperties":{
            "properties":{"BuildingElement": epc["$defs"]["Zone"]["properties"]["BuildingElement"]}}}}});
        let wall = json!({"type":"BuildingElementOpaque","pitch":90,"orientation360":0,"area":10,
            "height":2.5,"width":4,"base_height":0,"solar_absorption_coeff":0.6,
            "areal_heat_capacity":"Medium","mass_distribution_class":"I"});
        let one_of: Vec<_> = errors(&epc, wall)
            .into_iter()
            .filter(|(_, keyword)| keyword.as_deref() == Some("oneOf"))
            .collect();
        assert!(one_of.contains(&on_u_value[0]), "{one_of:#?}");
    }

    /// The HEM:EPC schema's forms, each picked by a `type` (and a ground floor's by its
    /// `floor_type`) through a `$ref`: an error names what the value's own form lacks.
    #[test]
    fn an_error_under_hem_epc_forms_is_the_value_s_own_form_s() {
        let epc: Value = serde_json::from_str(include_str!(
            "../../../data/schemas/hem_epc_orchestrator_input.schema.json"
        ))
        .unwrap();
        let errors = |schema: &Value, model: Value| -> Vec<(String, Option<String>, String)> {
            finalize_model(&model, schema)
                .unwrap()
                .validation
                .errors
                .into_iter()
                .map(|e| (e.path, e.keyword, e.message))
                .collect()
        };
        let element = "/Zone/Z/BuildingElement/E";
        let elements = json!({"$defs": epc["$defs"], "properties":{"Zone":{"additionalProperties":{
            "properties":{"BuildingElement": epc["$defs"]["Zone"]["properties"]["BuildingElement"]}}}}});
        let in_zone = |e: Value| json!({"Zone":{"Z":{"BuildingElement":{"E": e}}}});
        let alternatives_on_element = |errors: &[(String, Option<String>, String)]| {
            errors.iter().any(|(path, keyword, _)| {
                path == element && matches!(keyword.as_deref(), Some("oneOf" | "anyOf"))
            })
        };
        // A wall: no error on its forms.
        let wall = errors(
            &elements,
            in_zone(json!({"type":"BuildingElementOpaque","pitch":90,
            "orientation360":0,"area":10,"height":2.5,"width":4,"base_height":0,
            "solar_absorption_coeff":0.6,"areal_heat_capacity":"Medium","mass_distribution_class":"I"})),
        );
        assert!(!alternatives_on_element(&wall), "{wall:#?}");
        // A ground floor of a form HEM:EPC takes, without its perimeter: that field's error.
        let floor = errors(
            &elements,
            in_zone(json!({"type":"BuildingElementGround",
            "floor_type":"Slab_no_edge_insulation","area":50,"total_area":50,"u_value":0.2,
            "thermal_resistance_floor_construction":2,"psi_wall_floor_junc":0.1,
            "thickness_walls":0.3,"areal_heat_capacity":"Medium","mass_distribution_class":"I",
            "pitch":180})),
        );
        assert!(!alternatives_on_element(&floor), "{floor:#?}");
        assert!(
            floor.iter().any(|(path, keyword, message)| path == element
                && keyword.as_deref() == Some("required")
                && message.contains("\"perimeter\"")),
            "{floor:#?}"
        );
        // A floor type HEM:EPC does not take: the forms error stays, on the element.
        let kettle = errors(
            &elements,
            in_zone(json!({"type":"BuildingElementGround","floor_type":"Kettle"})),
        );
        assert!(alternatives_on_element(&kettle), "{kettle:#?}");
        // A HEMIE heat source of a type only the EPC forms take: the EPC form's own fields, never
        // its `model_type` as a field to remove (the projection drops what a form does not declare).
        let sources = json!({"$defs": epc["$defs"], "properties":{
            "HotWaterSource": epc["properties"]["HotWaterSource"],
            "HeatSourceWet": epc["properties"]["HeatSourceWet"]}});
        let hemie = errors(
            &sources,
            json!({
            "HotWaterSource":{"hw":{"type":"HIU","model_type":"hemie"}},
            "HeatSourceWet":{"boiler":{"type":"Boiler","model_type":"hemie"}}}),
        );
        for section in ["/HotWaterSource/hw", "/HeatSourceWet/boiler"] {
            let own: Vec<_> = hemie
                .iter()
                .filter(|(path, ..)| path.starts_with(section))
                .collect();
            assert!(
                !own.is_empty()
                    && own.iter().all(|(_, keyword, message)| keyword.as_deref()
                        == Some("required")
                        && !message.contains("model_type")),
                "{hemie:#?}"
            );
        }
    }

    #[test]
    fn a_property_a_matching_branch_sets_to_false_is_omitted() {
        let schema = json!({"properties":{"shape":{},"diameter":{"type":"number"},"perimeter":{"type":"number"}},"allOf":[
            {"if":{"properties":{"shape":{"const":"circular"}}},"then":{"properties":{"perimeter":false}}},
            {"if":{"properties":{"shape":{"const":"rectangular"}}},"then":{"properties":{"diameter":false}}}]});
        let output = finalize_model(
            &json!({"shape":"rectangular","diameter":200,"perimeter":400}),
            &schema,
        )
        .unwrap();
        assert_eq!(output.model, json!({"shape":"rectangular","perimeter":400}));
        assert_eq!(output.omissions[0].path, "/diameter");
        let circular = json!({"shape":"circular","diameter":200});
        assert_eq!(finalize_model(&circular, &schema).unwrap().model, circular);
    }

    #[test]
    fn a_value_a_matching_branch_allows_only_as_null_is_omitted() {
        // HEMIE's heating circuit: fixed flow takes no minimum or maximum flow rate.
        let schema = json!({"properties":{"variable_flow":{"type":"boolean"},"max_flow_rate":{"type":"number"},"design_flow_rate":{"type":"number"}},
            "allOf":[{"if":{"properties":{"variable_flow":{"const":true}},"required":["variable_flow"]},
                "then":{"properties":{"design_flow_rate":{"type":"null"}}},
                "else":{"properties":{"max_flow_rate":{"type":"null"}}}}]});
        let fixed = json!({"variable_flow":false,"design_flow_rate":3.6,"max_flow_rate":21.0});
        let output = finalize_model(&fixed, &schema).unwrap();
        assert_eq!(
            output.model,
            json!({"variable_flow":false,"design_flow_rate":3.6})
        );
        assert_eq!(output.omissions[0].path, "/max_flow_rate");
        // The omission names the rule's condition, so the notice can say why.
        assert_eq!(
            output.omissions[0].condition,
            Some(json!({"variable_flow": false}))
        );
        // A rule whose test is not a simple value still says a rule left the field out.
        let unsimple = json!({"properties":{"emitters":{},"thermal_mass":{}},
            "allOf":[{"if":{"required":["emitters"]},"then":{"properties":{"thermal_mass":{"type":"null"}}}}]});
        let output = finalize_model(&json!({"emitters":[],"thermal_mass":1.0}), &unsimple).unwrap();
        assert_eq!(output.omissions[0].condition, Some(json!({})));
        // A stated null is what the branch allows: nothing to omit.
        let null = json!({"variable_flow":false,"design_flow_rate":3.6,"max_flow_rate":null});
        let output = finalize_model(&null, &schema).unwrap();
        assert_eq!(output.model, null);
        assert!(output.omissions.is_empty());
    }

    #[test]
    fn a_chosen_alternative_that_allows_a_field_only_as_null_does_not_omit_it() {
        // HEM:EPC's extract fan: an alternative picked by its required fields is not a rule
        // on the instance, and a stated value it allows only as null stays a validation error.
        let schema = json!({"properties":{"position_exhaust":{},"orientation360":{},"pitch":{}},
            "oneOf":[{"properties":{"position_exhaust":{"type":"null"}},"required":["orientation360","pitch"]},
                {"properties":{"orientation360":{"type":"null"}},"required":["position_exhaust"]}]});
        let fan = json!({"position_exhaust":"top","orientation360":90});
        let output = finalize_model(&fan, &schema).unwrap();
        assert_eq!(output.model, fan);
        assert!(output.omissions.is_empty());
    }

    #[test]
    fn conditional_invalid_declared_data_survives_and_obsolete_fields_are_reported() {
        let schema = json!({"type":"object","properties":{"type":{"type":"string"}},"allOf":[{"if":{"properties":{"type":{"const":"window"}}},"then":{"properties":{"parts":{"type":"array"},"width":{"type":"number"}}}}],"unevaluatedProperties":false});
        let source = json!({"type":"window","parts":"invalid","width":2,"obsolete":1});
        let output = finalize_model(&source, &schema).unwrap();
        assert_eq!(
            output.model,
            json!({"type":"window","parts":"invalid","width":2})
        );
        assert!(!output.validation.is_valid);
        assert_eq!(output.omissions[0].path, "/obsolete");
        assert_eq!(source["obsolete"], 1);
        let again = finalize_model(&output.model, &schema).unwrap();
        assert_eq!(again.model, output.model);
        assert!(again.omissions.is_empty());
        assert_eq!(again.validation, output.validation);
    }
    #[test]
    fn named_entries_refs_and_arrays_are_projected() {
        let schema = json!({"$defs":{"entry":{"properties":{"parts":{"type":"array","items":{"properties":{"height":{}},"additionalProperties":false}}},"unevaluatedProperties":false}},"additionalProperties":{"$ref":"#/$defs/entry"}});
        let output = finalize_model(
            &json!({"name/a":{"parts":[{"height":2,"legacy":3}],"obsolete":4}}),
            &schema,
        )
        .unwrap();
        assert_eq!(output.model, json!({"name/a":{"parts":[{"height":2}]}}));
        assert_eq!(
            output
                .omissions
                .iter()
                .map(|o| o.path.as_str())
                .collect::<Vec<_>>(),
            vec!["/name~1a/obsolete", "/name~1a/parts/0/legacy"]
        );
    }
    #[test]
    fn additional_properties_is_local_but_unevaluated_properties_spans_applicable_branches() {
        let base = json!({"properties":{"a":{}},"allOf":[{"properties":{"b":{}}}],"unevaluatedProperties":false});
        assert_eq!(
            project_model(&json!({"a":1,"b":2,"c":3}), &base).unwrap().0,
            json!({"a":1,"b":2})
        );
        let local = json!({"properties":{"a":{}},"allOf":[{"properties":{"b":{}}}],"additionalProperties":false});
        assert_eq!(
            project_model(&json!({"a":1,"b":2}), &local).unwrap().0,
            json!({"a":1})
        );
    }
    #[test]
    fn scalar_bridges_and_invalid_optional_values_remain_invalid() {
        let schema = json!({"properties":{"ThermalBridging":{"type":"object"},"optional":{"type":"number"}},"unevaluatedProperties":false});
        let output =
            finalize_model(&json!({"ThermalBridging":0.1,"optional":"bad"}), &schema).unwrap();
        assert!(!output.validation.is_valid);
        assert!(output.omissions.is_empty());
        assert_eq!(output.model["ThermalBridging"], 0.1);
    }
}

#[cfg(test)]
mod conditional_regressions {
    use super::*;
    #[test]
    fn cached_conditions_follow_schema_content_not_condition_text() {
        // Same `if` text, different referenced definition: a new schema must recompile.
        let schema = |mode: &str| json!({"$defs":{"c":{"properties":{"mode":{"const":mode}},"required":["mode"]}},"properties":{"mode":{}},"if":{"$ref":"#/$defs/c"},"then":{"properties":{"x":{}}},"unevaluatedProperties":false});
        let source = json!({"mode":"a","x":1});
        assert_eq!(project_model(&source, &schema("a")).unwrap().0, source);
        assert_eq!(
            project_model(&source, &schema("b")).unwrap().0,
            json!({"mode":"a"})
        );
        assert_eq!(project_model(&source, &schema("a")).unwrap().0, source);
    }
    #[test]
    fn named_pattern_and_else_fields_follow_context_without_erasing_invalid_data() {
        let schema = json!({"patternProperties":{"^system_":{"properties":{"mode":{}},"if":{"properties":{"mode":{"const":"MVHR"}}},"then":{"properties":{"ductwork":{"type":"array"}}},"else":{"properties":{"airflow":{"type":"number"}}},"unevaluatedProperties":false}},"additionalProperties":false});
        let output = finalize_model(
            &json!({"system_one":{"mode":"MVHR","ductwork":"bad","airflow":5,"legacy":8}}),
            &schema,
        )
        .unwrap();
        assert_eq!(
            output.model,
            json!({"system_one":{"mode":"MVHR","ductwork":"bad"}})
        );
        assert!(!output.validation.is_valid);
        assert_eq!(output.omissions.len(), 2);
    }
    #[test]
    fn changing_condition_after_removal_is_finalized_in_one_call() {
        let schema = json!({"if":{"required":["switch"]},"then":{"properties":{"x":{}}},"else":{"properties":{"y":{}}},"unevaluatedProperties":false});
        let output = finalize_model(&json!({"switch":true,"x":2}), &schema).unwrap();
        let again = finalize_model(&output.model, &schema).unwrap();
        assert_eq!(output.model, again.model);
        assert!(again.omissions.is_empty());
    }
    #[test]
    fn invalid_optional_enum_does_not_select_a_branch_that_erases_it() {
        let schema = json!({"oneOf":[{"properties":{"mode":{"enum":["valid"]}},"additionalProperties":false},{"properties":{},"additionalProperties":false}],"unevaluatedProperties":false});
        let source = json!({"mode":"invalid"});
        let output = finalize_model(&source, &schema).unwrap();
        assert_eq!(output.model, source);
        assert!(!output.validation.is_valid);
        assert!(output.omissions.is_empty());
    }
    #[test]
    fn ambiguous_variants_never_become_valid_by_erasure() {
        let schema = json!({"oneOf":[{"properties":{"a":{"type":"number"}},"additionalProperties":false},{"properties":{"b":{"type":"number"}},"additionalProperties":false}],"unevaluatedProperties":false});
        let source = json!({"a":"bad","b":2});
        let output = finalize_model(&source, &schema).unwrap();
        assert_eq!(output.model, source);
        assert!(!output.validation.is_valid);
        assert!(output.omissions.is_empty());
    }
}
