// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! The dwelling's electricity supply, as Global Settings states it on HEM:FHS: whether mains
//! electricity exports to the grid, its export limit, and what takes surplus electricity first
//! when the supply has a battery and a PV diverter. The one owner of these rules; the editor's
//! rows are `ELECTRICITY_SUPPLY_LABELS` (`globalSettingsValidation.ts`).

use crate::{json_pointer, ValidationError};
use serde_json::{json, Value};

/// Metadata rows (Global Settings > Dwelling details > Electricity supply).
pub(crate) const EXPORT: &str = "ElectricitySupply_is_export_capable";
pub(crate) const EXPORT_LIMIT: &str = "ElectricitySupply_power_limit_export";
pub(crate) const PRIORITY: &str = "ElectricitySupply_priority";
/// The supply the rows describe: the dwelling's mains electricity.
pub(crate) const SUPPLY: &str = "mains elec";
/// What each `PRIORITY` value puts first, and the engine's other entry after it.
const PRIORITY_ORDERS: [(&str, [&str; 2]); 2] = [
    ("ElectricBattery", ["ElectricBattery", "diverter"]),
    ("diverter", ["diverter", "ElectricBattery"]),
];
const CODE: &str = "E_ELECTRICITY_SUPPLY";

/// The rows as the file states them: `None` where the file has no value.
pub(crate) struct Rows<'a> {
    pub export: Option<&'a Value>,
    pub limit: Option<&'a Value>,
    pub priority: Option<&'a Value>,
}

fn error(row: &str, message: String) -> ValidationError {
    ValidationError {
        row_path: None,
        code: CODE.into(),
        path: json_pointer(&["Metadata", row]),
        message,
        schema_path: None,
        keyword: None,
        setting: Some(row.into()),
        alternatives: Vec::new(),
        fix: None,
    }
}

/// Whether the target's schema takes an export limit on an electricity supply (HEM:FHS 1.0.0a9
/// does; 1.0.0a7 does not).
pub(crate) fn schema_takes_export_limit(schema: &Value) -> bool {
    schema
        .get("$defs")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .any(|(_, def)| def.pointer("/properties/power_limit_export").is_some())
}

/// Writes the rows onto mains electricity. A row the file does not state leaves the supply as
/// the conversion built it: exporting (`builtin_energy_supply`), no export limit, and the engine's
/// own order (the battery first). Run after the battery and the PV diverter are on the supply.
// method-note: fhs-electricity-supply
pub(crate) fn apply(
    model: &mut Value,
    rows: Rows,
    takes_export_limit: bool,
    errors: &mut Vec<ValidationError>,
) {
    let export = match rows.export {
        None => None,
        Some(Value::Bool(flag)) => Some(*flag),
        Some(Value::String(text)) if text.trim().eq_ignore_ascii_case("true") => Some(true),
        Some(Value::String(text)) if text.trim().eq_ignore_ascii_case("false") => Some(false),
        Some(other) => {
            errors.push(error(
                EXPORT,
                format!(
                    "Export to the grid is '{}', not Yes or No. Choose Yes or No for Export to the grid in Global Settings.",
                    cell_text(other)
                ),
            ));
            None
        }
    };
    let limit = match rows.limit {
        None => None,
        Some(Value::Number(number)) => number.as_f64(),
        Some(Value::String(text)) if crate::builder::parse_finite(text.trim()).is_some() => {
            crate::builder::parse_finite(text.trim())
        }
        Some(other) => {
            errors.push(error(EXPORT_LIMIT, format!("Export limit is '{}', not a number. Enter the export limit in kW in Global Settings, or clear the export limit for no limit.", cell_text(other))));
            None
        }
    };
    let priority = match rows.priority {
        None => None,
        Some(value) => {
            match PRIORITY_ORDERS
                .iter()
                .find(|(first, _)| value.as_str() == Some(first))
            {
                Some((_, order)) => Some(order),
                None => {
                    errors.push(error(PRIORITY, format!("Surplus electricity goes first to '{}', which Vulcan does not take. Choose Battery or PV diverter.", cell_text(value))));
                    None
                }
            }
        }
    };
    if export.is_none() && limit.is_none() && priority.is_none() {
        return;
    }
    let supply = &mut model["EnergySupply"][SUPPLY];
    if let Some(export) = export {
        supply["is_export_capable"] = json!(export);
    }
    if let Some(limit) = limit {
        let exports = supply.get("is_export_capable") != Some(&json!(false));
        if !takes_export_limit {
            errors.push(error(EXPORT_LIMIT, "This HEM version takes no export limit. Clear Export limit, or set HEM model version to HEM:FHS 1.0.0a9.".into()));
        } else if !exports {
            errors.push(error(EXPORT_LIMIT, "Export limit applies only to a dwelling that exports electricity to the grid. Clear Export limit, or set Export to the grid to Yes.".into()));
        } else {
            // The schema holds the limit to its range, and the editor shows its message at the field.
            supply["power_limit_export"] = json!(limit);
        }
    }
    // The order matters only when the supply has both; with one of them the engine's order is the same.
    if let Some(order) = priority {
        if supply.get("ElectricBattery").is_some() && supply.get("diverter").is_some() {
            supply["priority"] = json!(order);
        }
    }
}

fn cell_text(value: &Value) -> String {
    value
        .as_str()
        .map_or_else(|| value.to_string(), str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model() -> Value {
        json!({"EnergySupply": {SUPPLY: {"fuel": "electricity", "is_export_capable": true,
            "ElectricBattery": {"capacity": 5}, "diverter": {"HeatSource": "immersion"}}}})
    }

    fn run(
        model: &mut Value,
        export: Option<Value>,
        limit: Option<Value>,
        priority: Option<Value>,
        takes: bool,
    ) -> Vec<ValidationError> {
        let mut errors = Vec::new();
        apply(
            model,
            Rows {
                export: export.as_ref(),
                limit: limit.as_ref(),
                priority: priority.as_ref(),
            },
            takes,
            &mut errors,
        );
        errors
    }

    #[test]
    fn no_row_leaves_the_supply_as_built() {
        let mut built = model();
        assert!(run(&mut built, None, None, None, true).is_empty());
        assert_eq!(built, model());
    }

    #[test]
    fn the_rows_set_export_its_limit_and_the_order() {
        let mut built = model();
        assert!(run(
            &mut built,
            Some(json!(true)),
            Some(json!(3.68)),
            Some(json!("diverter")),
            true
        )
        .is_empty());
        let supply = &built["EnergySupply"][SUPPLY];
        assert_eq!(supply["is_export_capable"], json!(true));
        assert_eq!(supply["power_limit_export"], json!(3.68));
        assert_eq!(supply["priority"], json!(["diverter", "ElectricBattery"]));
        let mut built = model();
        assert!(run(
            &mut built,
            Some(json!("FALSE")),
            None,
            Some(json!("ElectricBattery")),
            true
        )
        .is_empty());
        assert_eq!(
            built["EnergySupply"][SUPPLY]["is_export_capable"],
            json!(false)
        );
        assert_eq!(
            built["EnergySupply"][SUPPLY]["priority"],
            json!(["ElectricBattery", "diverter"])
        );
    }

    #[test]
    fn the_order_is_written_only_when_the_supply_has_a_battery_and_a_diverter() {
        let mut built = model();
        built["EnergySupply"][SUPPLY]
            .as_object_mut()
            .unwrap()
            .remove("diverter");
        assert!(run(&mut built, None, None, Some(json!("diverter")), true).is_empty());
        assert!(built["EnergySupply"][SUPPLY].get("priority").is_none());
    }

    #[test]
    fn a_limit_is_refused_at_its_row_where_the_target_or_the_supply_cannot_take_it() {
        // HEM:FHS 1.0.0a7's schema takes no export limit.
        let mut built = model();
        let errors = run(&mut built, None, Some(json!(3.68)), None, false);
        assert_eq!(
            errors
                .iter()
                .map(|e| (e.code.as_str(), e.path.as_str()))
                .collect::<Vec<_>>(),
            [(CODE, "/Metadata/ElectricitySupply_power_limit_export")]
        );
        assert!(
            errors[0]
                .message
                .starts_with("This HEM version takes no export limit."),
            "{}",
            errors[0].message
        );
        assert!(built["EnergySupply"][SUPPLY]
            .get("power_limit_export")
            .is_none());
        // A supply that does not export takes no limit (the engine refuses the pair).
        let mut built = model();
        let errors = run(
            &mut built,
            Some(json!(false)),
            Some(json!(3.68)),
            None,
            true,
        );
        assert_eq!(errors.len(), 1);
        assert!(
            errors[0].message.contains("set Export to the grid to Yes"),
            "{}",
            errors[0].message
        );
        assert!(built["EnergySupply"][SUPPLY]
            .get("power_limit_export")
            .is_none());
    }

    #[test]
    fn a_value_the_rows_cannot_take_is_an_error_naming_it() {
        let mut built = model();
        let errors = run(
            &mut built,
            Some(json!("maybe")),
            Some(json!("lots")),
            Some(json!("grid")),
            true,
        );
        let rows: Vec<_> = errors.iter().map(|e| e.setting.clone().unwrap()).collect();
        assert_eq!(rows, [EXPORT, EXPORT_LIMIT, PRIORITY]);
        assert_eq!(built, model());
    }

    #[test]
    fn the_schema_says_whether_the_target_takes_an_export_limit() {
        let a9 = json!({"$defs": {"ElectricityFuelProperties": {"properties": {"is_export_capable": {}, "power_limit_export": {}}}}});
        let a7 = json!({"$defs": {"ElectricityFuelProperties": {"properties": {"is_export_capable": {}}}}});
        assert!(schema_takes_export_limit(&a9));
        assert!(!schema_takes_export_limit(&a7));
    }
}
