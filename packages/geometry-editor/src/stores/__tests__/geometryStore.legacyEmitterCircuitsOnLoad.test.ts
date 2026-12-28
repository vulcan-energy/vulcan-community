// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createGeometryStore } from '../geometryStore';
import { parseCsvSections } from '../../geometry/io/csvSectionRows';
import type { Element } from '../../geometry/types';
import { validateElementCore } from '../../geometry/validation/validateElement';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';

// A real HEM:FHS file saved before emitters named their space heating: five radiators in Zone 1
// with no space_heat_system column, one heat pump (hp), no circuit row.
const fixtures = join(import.meta.dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures');
const saved = readFileSync(join(fixtures, 'saved_emitters/before_circuits.csv'), 'utf8');

describe('opening a file saved before emitters named their space heating', () => {
  it('adds the circuit each run made, with the values it ran with, links the emitters, lists both, and saves the new shape', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const { notices } = store.getState().loadFromCSV(saved);
    const elements = Object.values(store.getState().elementsById) as (Element & { space_heat_system?: string })[];
    const circuit = elements.find((element) => element.name === 'Zone 1 radiator')!;
    expect(circuit).toMatchObject({ type: 'System', subcategory: 'SpaceHeatSystem' });
    expect(circuit.extra_json).toEqual({ SpaceHeatSystem: { 'Zone 1 radiator': {
      type: 'WetDistribution', Zone: 'Zone 1', design_flow_temp: 55, temp_diff_emit_dsgn: 10, variable_flow: true,
      min_flow_rate: 3, max_flow_rate: 18, HeatSource: { name: 'hp', temp_flow_limit_upper: 65 },
      ecodesign_controller: { ecodesign_control_class: 2, min_outdoor_temp: -4, max_outdoor_temp: 20, min_flow_temp: 30 },
    } } });
    const emitters = elements.filter((element) => element.type === 'WetEmitter');
    expect(emitters).toHaveLength(5);
    expect(emitters.every((emitter) => emitter.space_heat_system === 'Zone 1 radiator')).toBe(true);
    // Values the model ran with before Vulcan asked for them: one for the circuit and one for each emitter's link.
    const notice = notices.join(' ');
    expect(notice).toMatch(/wrote in \d+ values the model ran with before Vulcan asked for them/);
    expect(notice).toContain("Vulcan added space heating 'Zone 1 radiator', the circuit each run used: Design flow temperature 55 °C,");
    expect(notice).toContain('Heat source hp');
    expect(notice).toContain("Space heating of 5 emitters (Radiator GF A, Radiator GF B, Radiator, Radiator 1, Radiator 1 1) is now 'Zone 1 radiator'");
    // The save writes the links and the circuit row: the next open changes nothing.
    const csv = store.getState().generateCSV();
    const sections = parseCsvSections(csv);
    expect(sections.find((section) => section.name === 'Wet Emitters')!.rows.map((row) => row.data.space_heat_system))
      .toEqual(Array(5).fill('Zone 1 radiator'));
    const reopened = createGeometryStore({ defaultDefaultsPath: null });
    expect(reopened.getState().loadFromCSV(csv).notices.join(' ')).not.toContain('Zone 1 radiator');
    expect(Object.values(reopened.getState().elementsById).filter((element) => element.name === 'Zone 1 radiator')).toHaveLength(1);
  });

  it('leaves a file of version 5 or later with no link column as saved: its emitters still ask for their space heating', () => {
    // From version 5 the editor asked for each emitter's space heating before a run: no run made a circuit.
    const newer = saved.replace('Metadata,,,,,,,,,,,,,\n', 'Metadata,,,,,,,,,,,,,\nVulcanCsvVersion,6\n');
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().loadFromCSV(newer);
    const elementsById = store.getState().elementsById;
    const elements = Object.values(elementsById) as (Element & { space_heat_system?: string })[];
    expect(elements.some((element) => element.name === 'Zone 1 radiator')).toBe(false);
    const emitters = elements.filter((element) => element.type === 'WetEmitter');
    expect(emitters.every((emitter) => emitter.space_heat_system === undefined)).toBe(true);
    expect(validateElementCore(emitters[0]!, { schemaPort: canonicalGeometrySchemaPort, elementsById }).issues.map((issue) => issue.message))
      .toEqual(expect.arrayContaining([expect.stringMatching(/Choose its space heating\.$/)]));
    // The save writes the link column, blank: the next open cannot take it for a file saved before links.
    const csv = store.getState().generateCSV();
    const header = parseCsvSections(csv).find((section) => section.name === 'Wet Emitters')!.columnHeaders;
    expect(header).toContain('space_heat_system');
  });
});
