// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! Radiator types for a target with no HEM Database products (FHS): each type and height of the
//! HEM Database radiator table (`ConvectorRadiator`, illustrative aggregated data), the same rows
//! HEM:EPC picks a radiator's product from. The converter gives a radiator its type's output,
//! exponent, convective fraction and thermal mass, per metre of its length. A radiator has no
//! default type: it states its type, or its own values.

use crate::ProductCandidate;

/// The one copy of the data: the HEM Database version the HEM:EPC target pins.
const TABLE: &str = include_str!("../../../data/hem_database/1.0.0a10/ConvectorRadiator.csv");

/// The key of the type list in `TransformOutput::product_candidates`.
pub(crate) const CANDIDATES_KEY: &str = "radiator types";

/// One type and height. Per metre of length: `c_per_m` (kW/K^n, the table's `cValue`, which HEM
/// reads for a product radiator) and `thermal_mass_per_m` (kWh/K). The table's output at ΔT50 is
/// not read: it differs from `cValue` x 50^n by up to 20 % on some rows, and HEM runs `cValue`.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct RadiatorType {
    pub id: u64,
    pub label: String,
    pub n: f64,
    pub frac_convective: f64,
    pub thermal_mass_per_m: f64,
    pub c_per_m: f64,
}

/// A panel type's plain name; a column radiator's ("2-column") is its own. Every target's type list shows it.
pub(crate) fn type_name(code: &str) -> String {
    match code {
        "T10" => "Single panel, no fins (T10)".into(),
        "T11" => "Single panel (T11)".into(),
        "T20" => "Double panel, no fins (T20)".into(),
        "T21" => "Double panel plus (T21)".into(),
        "T22" => "Double panel (T22)".into(),
        "T33" => "Triple panel (T33)".into(),
        column => format!("{column} radiator"),
    }
}

/// Every type, panels then columns, each by height.
pub(crate) fn all() -> &'static [RadiatorType] {
    static TYPES: std::sync::OnceLock<Vec<RadiatorType>> = std::sync::OnceLock::new();
    TYPES.get_or_init(|| {
        let number = |row: &crate::epc_products::Row, field: &str| -> f64 {
            crate::builder::parse_finite(&row[field])
                .unwrap_or_else(|| panic!("ConvectorRadiator.csv {field} '{}'", row[field]))
        };
        let mut types: Vec<(bool, String, f64, RadiatorType)> = crate::epc_products::rows(TABLE)
            .into_iter()
            .map(|row| {
                let code = row["type"].clone();
                let height = number(&row, "height");
                let kind = (!code.starts_with('T'), code.clone(), height);
                let id = number(&row, "productID") as u64;
                (
                    kind.0,
                    kind.1,
                    kind.2,
                    RadiatorType {
                        id,
                        label: format!("{}, {} mm", type_name(&code), row["height"]),
                        n: number(&row, "nCoefficients"),
                        frac_convective: number(&row, "convectiveHeatingRadiation"),
                        thermal_mass_per_m: number(&row, "thermalMass"),
                        c_per_m: number(&row, "cValue"),
                    },
                )
            })
            .collect();
        types.sort_by(|a, b| (a.0, &a.1).cmp(&(b.0, &b.1)).then(a.2.total_cmp(&b.2)));
        types.into_iter().map(|(.., t)| t).collect()
    })
}

impl RadiatorType {
    /// One metre's output at a 50 K mean water-to-air difference (W), as HEM runs it.
    pub fn output_dt50_per_m(&self) -> f64 {
        self.c_per_m * 1000.0 * 50_f64.powf(self.n)
    }
}

pub(crate) fn find(id: u64) -> Option<&'static RadiatorType> {
    all().iter().find(|t| t.id == id)
}

/// The list a radiator's type picker shows.
pub(crate) fn candidates() -> Vec<ProductCandidate> {
    all()
        .iter()
        .map(|t| ProductCandidate {
            id: t.id,
            label: t.label.clone(),
            technology_type: "Radiator".into(),
            radiator_type: None,
            height: None,
            unsupported: None,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_double_panel_600_mm_from_the_table() {
        let t = find(650047).unwrap();
        assert_eq!(t.label, "Double panel (T22), 600 mm");
        assert_eq!((t.n, t.frac_convective), (1.3295, 0.82));
        assert_eq!((t.thermal_mass_per_m, t.c_per_m), (0.0125, 0.0093671));
        assert!((t.output_dt50_per_m() - 1699.75).abs() < 0.01);
        let labels: Vec<&str> = all().iter().map(|t| t.label.as_str()).collect();
        assert_eq!(labels.len(), 295);
        assert_eq!(labels[0], "Single panel, no fins (T10), 450 mm");
        assert!(labels.contains(&"2-column radiator, 600 mm"));
    }
}
