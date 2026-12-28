// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A stand-in for the host's Rust `system_field_defaults` (`epc_mappings.rs`), which the test setup registers for every
 * test. It answers from `vulcan-model-transform/tests/fixtures/system_field_defaults.json`, which Rust holds to its own
 * list (`the_system_defaults_that_need_only_a_type_are_listed`), so the values have one owner.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SystemFieldDefaultsRule } from '../systemFieldDefaults';

const table = JSON.parse(readFileSync(
  resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/system_field_defaults.json'),
  'utf8',
)) as { epc: unknown; other: unknown };

export const fakeSystemFieldDefaults: SystemFieldDefaultsRule = (epc) => JSON.stringify(epc ? table.epc : table.other);
