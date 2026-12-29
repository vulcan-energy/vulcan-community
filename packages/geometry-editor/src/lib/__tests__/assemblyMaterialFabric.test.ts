// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { unavailableGeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';
import {
  getPartyWallFabricFields,
  getPartyWallCavityFields,
  readPartyWallFabricValue,
  partyWallFabricPatch,
  partyWallTakesLining,
  adjustConstructionResistanceForHeatedAdjacentElement,
  applyHeatedAdjacentHalfToArealJPerM2K,
  isVulcanUiPartyFloorElement,
} from '../assemblyMaterialFabric';

describe('adjustConstructionResistanceForHeatedAdjacentElement', () => {
  it('halves construction resistance for party walls', () => {
    expect(
      adjustConstructionResistanceForHeatedAdjacentElement('BuildingElementPartyWall', 2.4, 2.1),
    ).toEqual({ rMean: 1.2, rSeries: 1.05 });
  });

  it('leaves other element modes unchanged', () => {
    expect(
      adjustConstructionResistanceForHeatedAdjacentElement('BuildingElementOpaque', 2.4, 2.1),
    ).toEqual({ rMean: 2.4, rSeries: 2.1 });
  });

  it('halves for adjacent conditioned elements regardless of party-floor flag', () => {
    expect(
      adjustConstructionResistanceForHeatedAdjacentElement('BuildingElementAdjacentConditionedSpace', 2.4, 2.1),
    ).toEqual({ rMean: 1.2, rSeries: 1.05 });
  });
});

describe('applyHeatedAdjacentHalfToArealJPerM2K', () => {
  it('halves for party wall and adjacent conditioned elements', () => {
    expect(applyHeatedAdjacentHalfToArealJPerM2K(100_000, 'BuildingElementPartyWall')).toBe(50_000);
    expect(
      applyHeatedAdjacentHalfToArealJPerM2K(100_000, 'BuildingElementAdjacentConditionedSpace'),
    ).toBe(50_000);
    expect(
      applyHeatedAdjacentHalfToArealJPerM2K(100_000, 'BuildingElementOpaque'),
    ).toBe(100_000);
  });
});

describe('isVulcanUiPartyFloorElement', () => {
  it('only treats horizontal adjacent conditioned polygons as party floors', () => {
    expect(
      isVulcanUiPartyFloorElement({
        type: 'BuildingElementAdjacentConditionedSpace',
        coordinates: [
          { x: 0, y: 0, z: 0 },
          { x: 1, y: 0, z: 0 },
          { x: 1, y: 1, z: 0 },
        ],
        pitch: 0,
        extra_json: { _vulcan_ui_party_element: true },
      }),
    ).toBe(true);
    expect(
      isVulcanUiPartyFloorElement({
        type: 'BuildingElementAdjacentConditionedSpace',
        coordinates: [
          { x: 0, y: 0, z: 0 },
          { x: 1, y: 0, z: 0 },
        ],
        pitch: 90,
        extra_json: { _vulcan_ui_party_element: true },
      }),
    ).toBe(false);
    expect(
      isVulcanUiPartyFloorElement({
        type: 'BuildingElementAdjacentConditionedSpace',
        coordinates: [
          { x: 0, y: 0, z: 0 },
          { x: 1, y: 0, z: 0 },
          { x: 1, y: 1, z: 0 },
        ],
        pitch: 30,
        extra_json: { _vulcan_ui_party_element: true },
      }),
    ).toBe(false);
  });
});

describe('target-aware party-wall fabric fields', () => {
  it.each([
    ['a7', { u_value: {}, thermal_resistance_construction: {} }, ['u_value', 'thermal_resistance_construction']],
    ['a8', { u_value: false, thermal_resistance_construction: {} }, ['thermal_resistance_construction']],
    ['a9', { u_value: false, u_value_whole_wall: {}, thermal_resistance_construction: {} }, ['u_value_whole_wall', 'thermal_resistance_construction']],
  ])('uses schema permissions for %s, including false properties', (_target, properties, keys) => {
    const port = { ...unavailableGeometrySchemaPort, availability: 'available' as const, getElementSubschema: () => ({ properties }) };
    expect(getPartyWallFabricFields(port, 'fhs').map((field) => field.key)).toEqual(keys);
  });

  it('does not expose fields until the selected schema is ready', () => {
    const port = { ...unavailableGeometrySchemaPort, availability: 'available' as const, getElementSubschema: () => null };
    expect(getPartyWallFabricFields(port, 'fhs')).toEqual([]);
  });

  it('does not reinterpret a legacy U as half-construction U', () => {
    expect(readPartyWallFabricValue({ u_value: 0.25 }, 'u_value')).toBeNull();
    expect(readPartyWallFabricValue({ u_value: 0.25, u_value_interpretation: 'whole_wall' }, 'u_value')).toBeNull();
    expect(readPartyWallFabricValue({ u_value: 0.25, u_value_interpretation: 'half_construction' }, 'u_value')).toBe(0.25);
  });

  it('records explicitly authored meaning without replacing other facts', () => {
    const extra = { u_value: 0.3, u_value_whole_wall: 0.2, thermal_resistance_construction: 2 };
    expect({ ...extra, ...partyWallFabricPatch('u_value_whole_wall', 0.24) }).toEqual({ ...extra, u_value_whole_wall: 0.24 });
    expect(partyWallFabricPatch('u_value', 0.4)).toEqual({ u_value: 0.4, u_value_interpretation: 'half_construction', u_value_interpreted_value: 0.4 });
    expect(partyWallFabricPatch('thermal_resistance_construction', 3)).toEqual({ thermal_resistance_construction: 3, construction_basis: 'half' });
  });
});


it('filters party-wall cavity choices and resistance using the selected schema', () => {
  const root = { $defs: { Cavity: { enum: ['solid', 'defined_resistance'] } } };
  const port = { ...unavailableGeometrySchemaPort, availability: 'available' as const,
    getRootSchema: () => root,
    getElementSubschema: () => ({ properties: { party_wall_cavity_type: { $ref: '#/$defs/Cavity' }, thermal_resistance_cavity: {} } }),
  };
  expect(getPartyWallCavityFields(port, 'fhs')).toEqual({ options: [{ value: 'solid', label: 'Solid' }, { value: 'defined_resistance', label: 'Defined resistance' }], supportsResistance: true });
  expect(getPartyWallCavityFields({ ...port, getElementSubschema: () => ({ properties: { party_wall_cavity_type: { enum: ['solid'] }, thermal_resistance_cavity: false } }) }, 'fhs')).toEqual({ options: [{ value: 'solid', label: 'Solid' }], supportsResistance: false });
});

describe('partyWallTakesLining', () => {
  it('takes a lining only on an unfilled or filled unsealed cavity, or on an existing building\'s blank cavity', () => {
    for (const cavity of ['unfilled_unsealed', 'unfilled_sealed', 'filled_unsealed']) expect(partyWallTakesLining(cavity, false)).toBe(true);
    for (const cavity of ['solid', 'filled_sealed', 'defined_resistance']) expect(partyWallTakesLining(cavity, true)).toBe(false);
    expect(partyWallTakesLining(undefined, true)).toBe(true);
    expect(partyWallTakesLining('', false)).toBe(false);
  });
});
