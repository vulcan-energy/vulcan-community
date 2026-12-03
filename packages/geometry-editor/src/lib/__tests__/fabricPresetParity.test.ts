// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The editor's tests stand in for the converter's fabric preset rules (`fakeFabricPresets.ts`).
 * This holds the stand-in to the Rust rules' answers: `vulcan-model-transform`
 * `tests/fabric_preset_parity.rs` checks the table against Rust and rewrites it with
 * FABRIC_PRESET_PARITY_WRITE=1.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeFabricPresetRules as fake } from './fakeFabricPresets';
import { classifyOpaqueFabricVariantFromElement } from '../opaqueFabricVariant';

type Case = { id: string; preset: string | Record<string, unknown> | null; type: string; element: Record<string, unknown>; expected: unknown };
const table = JSON.parse(readFileSync(
  resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/fabric_preset_parity.json'),
  'utf8',
)) as { catalogue: unknown; elements: Case[]; checks: { id: string; text: string; expected: unknown }[] };

const catalogue = JSON.parse(fake.presets()) as { built_in: { name: string }[] };
const presetJson = (preset: Case['preset']) => preset === null ? undefined
  : JSON.stringify(typeof preset === 'string' ? catalogue.built_in.find((item) => item.name === preset) : preset);

describe('the fabric preset stand-in gives the Rust rules\' answers', () => {
  it('has the cases', () => {
    expect(table.elements.length).toBeGreaterThan(100);
    expect(table.checks.length).toBeGreaterThan(20);
  });

  it('gives the built-in presets and the values a preset sets', () => {
    expect(catalogue).toEqual(table.catalogue);
  });

  it.each(table.elements.map((item) => [item.id, item] as const))('%s', (_id, item) => {
    expect(JSON.parse(fake.element(presetJson(item.preset), item.type, JSON.stringify(item.element)))).toEqual(item.expected);
  });

  // The defaults lookup's opaque variant restates the converter's door and roof rule: it must agree.
  const opaque = table.elements.filter((item) => item.type === 'BuildingElementOpaque' && item.preset === null);
  it.each(opaque.map((item) => [item.id, item] as const))('the defaults variant of %s', (_id, item) => {
    const variant = classifyOpaqueFabricVariantFromElement(item.element);
    expect(variant === 'external_door' ? 'door' : variant).toBe((item.expected as { row: string }).row);
  });

  it.each(table.checks.map((item) => [item.id, item] as const))('%s', (_id, item) => {
    const out = fake.check(item.text);
    expect(out ? JSON.parse(out) : null).toEqual(item.expected);
  });
});
