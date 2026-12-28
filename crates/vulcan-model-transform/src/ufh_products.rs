// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

//! Underfloor heating products for a target with no HEM Database products (FHS): the rows of the
//! HEM Database underfloor heating table (`UnderFloorHeating`, illustrative data), the same rows
//! HEM:EPC picks an underfloor heating product from. A product is optional on FHS: picked on the
//! emitter, it gives the blank system performance factor and thermal mass, and it names the floor
//! material the pipes are laid in.

use crate::ProductCandidate;

/// The one copy of the data: the HEM Database version the HEM:EPC target pins.
const TABLE: &str = include_str!("../../../data/hem_database/1.0.0a10/UnderFloorHeating.csv");

/// The key of the product list in `TransformOutput::product_candidates`.
pub(crate) const CANDIDATES_KEY: &str = "underfloor heating products";

/// One product of the table.
#[derive(Debug, Clone, PartialEq)]
pub struct UfhProduct {
    pub id: u64,
    pub label: String,
    /// The floor material the pipes are laid in (`structuralFloorMaterial`).
    pub floor_material: String,
    /// W/m²K (`systemPerformanceFactor`).
    pub system_performance_factor: f64,
    /// kJ/m²K (`equivalentSpecificThermalMass`).
    pub equivalent_specific_thermal_mass: f64,
}

/// Every product, in the table's order. A missing column or a value that is not a number stops
/// loudly: the table is part of the build.
fn all() -> &'static [UfhProduct] {
    static PRODUCTS: std::sync::OnceLock<Vec<UfhProduct>> = std::sync::OnceLock::new();
    PRODUCTS.get_or_init(|| {
        crate::epc_products::rows(TABLE)
            .into_iter()
            .map(|row| {
                let text = |field: &str| -> &str {
                    row.get(field)
                        .unwrap_or_else(|| panic!("UnderFloorHeating.csv has no {field} column"))
                };
                let number = |field: &str| -> f64 {
                    crate::builder::parse_finite(text(field)).unwrap_or_else(|| {
                        panic!("UnderFloorHeating.csv {field} '{}'", text(field))
                    })
                };
                let mut system_type = text("systemType").chars();
                let system_type = system_type
                    .next()
                    .map(|first| first.to_uppercase().chain(system_type).collect::<String>())
                    .unwrap_or_else(|| panic!("UnderFloorHeating.csv has a blank systemType"));
                UfhProduct {
                    id: crate::builder::parse_finite(text("productID"))
                        .filter(|id| *id >= 0.0 && id.fract() == 0.0)
                        .map(|id| id as u64)
                        .unwrap_or_else(|| {
                            panic!("UnderFloorHeating.csv productID '{}'", text("productID"))
                        }),
                    label: format!(
                        "{system_type}, {} {} mm, {}, pipes {} mm apart",
                        text("structuralFloorMaterial").to_lowercase(),
                        text("depthOfFloorStructuralMaterial"),
                        text("floorFinishCompatibility").to_lowercase(),
                        text("pipeCentres"),
                    ),
                    floor_material: text("structuralFloorMaterial").to_string(),
                    system_performance_factor: number("systemPerformanceFactor"),
                    equivalent_specific_thermal_mass: number("equivalentSpecificThermalMass"),
                }
            })
            .collect()
    })
}

/// The HEM Database underfloor heating product with this id.
pub fn find(id: u64) -> Option<&'static UfhProduct> {
    all().iter().find(|product| product.id == id)
}

/// The list an underfloor heating product picker shows.
pub(crate) fn candidates() -> Vec<ProductCandidate> {
    all()
        .iter()
        .map(|product| ProductCandidate {
            id: product.id,
            label: product.label.clone(),
            technology_type: "UnderfloorHeating".into(),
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
    fn a_screed_product_from_the_table() {
        let product = find(1000000).unwrap();
        assert_eq!(
            product.label,
            "In-screed, sand and cement screed 65 mm, tiles, pipes 200 mm apart"
        );
        assert_eq!(product.floor_material, "Sand and Cement Screed");
        assert_eq!(
            (
                product.system_performance_factor,
                product.equivalent_specific_thermal_mass
            ),
            (4.19, 119.4)
        );
        assert_eq!(all().len(), 34);
        let labels: std::collections::BTreeSet<&str> =
            all().iter().map(|product| product.label.as_str()).collect();
        assert_eq!(labels.len(), 34, "each product has its own label");
        assert!(find(42).is_none());
    }
}
