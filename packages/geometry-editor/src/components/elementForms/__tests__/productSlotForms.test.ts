// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The element form each product slot's model root belongs to. A slot belongs to a row the converter notes
 * (Systems rows, emitter rows, ventilation rows); a Zone building element or an energy supply battery notes
 * none, so it has no row and no form.
 */
const FORM_OF_SLOT_ROOT: Record<string, string | null> = {
  HeatSourceWet: 'system',
  HeatSourceWarmAir: 'system',
  SpaceHeatSystem: 'system', // emitters of it: wetEmitter
  InfiltrationVentilation: 'mechanicalVentilation',
  HotWaterSource: 'system',
  PreHeatedWaterSource: 'system',
  WWHRS: 'system',
  HotWaterDemand: 'hotWaterDemand',
  EnergySupply: null,
  Zone: null,
};

const formSources = import.meta.glob<string>('../*.tsx', { query: '?raw', import: 'default', eager: true });
const read = (url: string) => readFileSync(new URL(url, import.meta.url), 'utf8');

describe('product slots', () => {
  const rust = read('../../../../../../crates/vulcan-model-transform/src/epc_mappings.rs');
  const table = rust.slice(rust.indexOf('PRODUCT_SLOTS: &[SlotRule]'), rust.indexOf('pub(crate) fn collect'));
  const roots = new Set([...table.matchAll(/(?:slot\(\s*|path: )&\["(\w+)"/g)].map((m) => m[1]));

  it('every slot root has a form, or none because it has no row', () => {
    expect(roots.size).toBeGreaterThan(5);
    for (const root of roots) expect(FORM_OF_SLOT_ROOT, root).toHaveProperty(root);
  });

  it('every form a slot can belong to places ctx.productSlots', () => {
    const forms = new Set([...Object.values(FORM_OF_SLOT_ROOT).filter((f): f is string => !!f), 'wetEmitter']);
    for (const form of forms) expect(Object.entries(formSources).find(([path]) => path.endsWith('/' + form + '.tsx'))?.[1], form).toContain('ctx.productSlots');
  });
});
