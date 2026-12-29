// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: CC-BY-4.0

// Files that cannot or do not carry an SPDX header, by name. Anything else without a
// header fails: the header (or an entry here) is the opt-in to publication. An entry
// ending in / covers a folder; one starting with **/ covers that file name anywhere.
export const HEADERLESS = [
  ['LICENSES/', 'the licence named by each text'],
  ['LICENSE', 'AGPL-3.0-only'],
  ['**/package.json', 'AGPL-3.0-only'],
  ['**/tsconfig.json', 'AGPL-3.0-only'],
  ['tsconfig.phase1a.json', 'AGPL-3.0-only'],
  ['tsconfig.test.json', 'AGPL-3.0-only'],
  ['**/.gitignore', 'AGPL-3.0-only'],
  ['.gitmodules', 'AGPL-3.0-only'],
  ['packages/geometry-editor/doctor.config.jsonc', 'AGPL-3.0-only'],
  ['data/defaults/', 'AGPL-3.0-only'],
  ['crates/vulcan-model-transform/src/template_classes.json', 'AGPL-3.0-only'],
  ['crates/vulcan-model-transform/src/part_glazing_shared.json', 'AGPL-3.0-only'],
  ['crates/vulcan-model-transform/src/message_limitations.json', 'AGPL-3.0-only'],
  ['crates/vulcan-model-transform/src/field_labels.json', 'AGPL-3.0-only'],
  ['crates/vulcan-model-transform/src/fabric_values.json', 'AGPL-3.0-only'],
  ['crates/vulcan-model-transform/src/geometry_tolerances.json', 'AGPL-3.0-only'],
  ['crates/vulcan-model-transform/src/model_file_words.json', 'AGPL-3.0-only'],
  ['crates/vulcan-model-transform/src/hemie_tables.json', 'AGPL-3.0-only'],
  ['crates/vulcan-model-transform/tests/message_rules/synonyms.json', 'AGPL-3.0-only'],
  ['crates/vulcan-model-transform/tests/message_rules/abbreviations.json', 'AGPL-3.0-only'],
  ['apps/cli/src/__tests__/fixtures/', 'AGPL-3.0-only'],
  ['crates/vulcan-model-transform/tests/fixtures/desnz_demo_inputs/PROVENANCE.md', 'AGPL-3.0-only'],
  ['crates/vulcan-model-transform/tests/fixtures/desnz_demo_inputs/', 'MIT'],
  ['crates/vulcan-model-transform/tests/fixtures/', 'AGPL-3.0-only'],
  ['crates/vulcan-model-wasm/tests/fixtures/', 'AGPL-3.0-only'],
  ['packages/geometry-editor/src/geometry/__fixtures__/roofs/', 'AGPL-3.0-only'],
  ['packages/geometry-editor/src/geometry/__fixtures__/conservatory_footprints/', 'AGPL-3.0-only'],
  ['packages/geometry-editor/src/geometry/__fixtures__/drawn_bearings.json', 'AGPL-3.0-only'],
  ['packages/geometry-editor/src/lib/__tests__/floorZoneSetIn/', 'AGPL-3.0-only'],
  ['apps/geometry-editor/src/assets/ifc/ifcopenshell-0.8.3+34a1bc6-cp313-cp313-emscripten_4_0_9_wasm32.whl.NOTICE.md', 'AGPL-3.0-only'],
  ...['ADDITIONAL_TERMS.md', 'AGENTS.md', 'ATTRIBUTION.md', 'CHANGELOG.md', 'CITATION.cff', 'CLA-ENTITY.md',
    'CLA-INDIVIDUAL.md', 'CODE_OF_CONDUCT.md', 'CONTRIBUTING.md', 'NOTICE', 'PATH_RIGHTS.md', 'README.md',
    'SBOM.cdx.json', 'SECURITY.md', 'TRADEMARKS.md', 'vulcan-origin.json', '.github/', 'docs/',
    'data/assembly_library/', 'packages/geometry-editor/src/geometry/thermalBridge/__fixtures__/',
    ...['example_semi_detached', 'two_storey_sheltered_north', 'two_storey_sheltered_west', 'two_storey_storey_height_door']
      .map((name) => `packages/geometry-editor/src/geometry/__fixtures__/${name}.csv`),
  ].map((path) => [path, 'CC-BY-4.0']),
  ['deployment/', 'Apache-2.0'],
  ['data/schemas/', 'MIT'],
  ['data/hem_database/', 'MIT'],
  ['data/engine-facts/', 'MIT'],
  ['data/junction_psi_defaults/', 'OGL-UK-3.0'],
];
/** The licence a header-less file has by its entry here (the first entry that names it), or undefined. */
export const headerlessLicence = (candidatePath) => HEADERLESS.find(([entry]) =>
  entry.endsWith('/') ? candidatePath.startsWith(entry)
    : entry.startsWith('**/') ? candidatePath.split('/').at(-1) === entry.slice(3)
      : candidatePath === entry)?.[1];
