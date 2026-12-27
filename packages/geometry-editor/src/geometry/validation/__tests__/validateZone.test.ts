// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { validateZone } from '../validateZone';
import type { Element, Zone } from '../../types';

const zone: Zone = {
  id: 'z1',
  name: 'Living',
  floorArea: 30,
  height: 2.4,
  volume: 72,
  simplifiedThermalBridging: false,
};
const wall = { id: 'w1', name: 'Wall', type: 'BuildingElementOpaque', zoneId: 'z1' } as Element;
const bridge = { id: 'tb1', name: 'E1', type: 'ThermalBridgeLinear', zoneId: 'z1' } as Element;

// A zone with no bridges is the converter's E_ZONE_THERMAL_BRIDGING (editor_rule_owners.rs), not a zone issue.
it('leaves a zone with no thermal bridges to the converter', () => {
  for (const complianceValidationEnabled of [false, true]) {
    for (const simplifiedThermalBridgingOffered of [false, true]) {
      const result = validateZone(zone, { floors: [], elementsById: { w1: wall }, complianceValidationEnabled, simplifiedThermalBridgingOffered, constructionBands: false });
      expect([...result.issues, ...result.warnings].filter((i) => i.fieldKey === 'simplifiedThermalBridging')).toEqual([]);
    }
  }
});

describe('validateZone where the target takes thermal-bridge records only', () => {
  const offered = { simplifiedThermalBridgingOffered: false, constructionBands: false };
  it('reports a stale simplified tick as an issue', () => {
    const result = validateZone({ ...zone, simplifiedThermalBridging: true }, { floors: [], elementsById: { w1: wall }, ...offered });
    expect(result.issues).toContainEqual(expect.objectContaining({ fieldKey: 'simplifiedThermalBridging', message: 'This HEM version does not use simplified thermal bridging. Set simplified thermal bridging to No, then add the thermal bridges.' }));
  });
});

// A new build (HEM:FHS, HEM:EPC) may take the simplified total for early design; an assessment needs each junction.
describe('validateZone on a ticked zone the target reads', () => {
  const NOTE = 'The HEM guidance asks for a psi for each junction of a new dwelling, not simplified thermal bridging';
  const findings = (context: Partial<Parameters<typeof validateZone>[1]>) => {
    const result = validateZone({ ...zone, simplifiedThermalBridging: true }, { floors: [], simplifiedThermalBridgingOffered: true, constructionBands: false, ...context });
    return [...result.issues.map((i) => ['issue', i.message]), ...result.warnings.map((w) => ['warning', w.message])];
  };
  it('notes, without blocking, that an assessment needs a psi for each junction', () => {
    expect(findings({ elementsById: { w1: wall } })).toEqual([['warning', `${NOTE}.`]]);
    expect(findings({ elementsById: { w1: wall, tb1: bridge } })).toEqual([
      ['warning', `${NOTE}. It also replaces the zone's thermal bridges in the calculation.`],
    ]);
  });
  it('says nothing on an existing building, which takes the age band', () => {
    expect(findings({ elementsById: { w1: wall, tb1: bridge }, constructionBands: true })).toEqual([]);
  });
});

// An existing building's converter reads only the zone's areas: no height or volume finding there.
it('checks the zone height and volume only where the target reads them', () => {
  const odd = { ...zone, height: 0, volume: 0, _heightUserOverride: true, _derivedHeight: 2.4 } as Zone;
  const keys = (constructionBands: boolean) => {
    const result = validateZone(odd, { floors: [], constructionBands, simplifiedThermalBridgingOffered: true });
    return [...result.issues, ...result.warnings].map((i) => i.fieldKey).filter((key) => key === 'height' || key === 'volume');
  };
  expect(keys(false)).toEqual(['height', 'volume', 'height']);
  expect(keys(true)).toEqual([]);
});

describe('validateZone living area split', () => {
  const primary = (fields: Partial<Zone>) => validateZone({ ...zone, ...fields } as Zone, { floors: [], complianceValidationEnabled: true, primaryFhsZoneId: 'z1', simplifiedThermalBridgingOffered: true, constructionBands: false })
    .issues.filter((i) => i.fieldKey === 'livingroom_area' || i.fieldKey === 'restofdwelling_area').map((i) => i.message);

  it('says what is wrong and what to do, in the field\'s words, with no internal key (UI_Conventions §5)', () => {
    // One fault, one message: the rest of the dwelling follows from the living room area.
    expect(primary({})).toEqual(['Enter the living room area, or label the living room.']);
    expect(primary({ livingroom_area: -1, restofdwelling_area: 31 } as Partial<Zone>)).toEqual(['Enter the living room area. It must be more than 0 m².']);
    expect(primary({ livingroom_area: 0, restofdwelling_area: 30 } as Partial<Zone>)).toEqual(['Enter the living room area. It must be more than 0 m².']);
    expect(primary({ livingroom_area: 40, restofdwelling_area: -10 } as Partial<Zone>))
      .toEqual(['The living room area is more than the treated floor area of 30 m². Enter a smaller area.']);
    for (const message of [...primary({}), ...primary({ livingroom_area: 40 } as Partial<Zone>)]) {
      expect(message).not.toMatch(/_area|FHS:/);
    }
  });
});

// An existing building takes its thermal bridging from the age band (HEMIE), not the zone's rows.
it('checks no thermal bridging on an existing building', () => {
  const findings = (z: Zone, complianceValidationEnabled: boolean, simplifiedThermalBridgingOffered = true) => {
    const result = validateZone(z, { floors: [],
      elementsById: { w1: wall, tb1: bridge }, complianceValidationEnabled, simplifiedThermalBridgingOffered, constructionBands: true,
    });
    return [...result.issues, ...result.warnings].filter((i) => i.fieldKey === 'simplifiedThermalBridging');
  };
  expect(findings({ ...zone, simplifiedThermalBridging: true }, false)).toEqual([]);
  expect(findings({ ...zone, simplifiedThermalBridging: true }, false, false)).toEqual([]);
  expect(validateZone(zone, { floors: [], elementsById: { w1: wall }, constructionBands: true, simplifiedThermalBridgingOffered: true }).warnings).toEqual([]);
  expect(validateZone(zone, { floors: [], elementsById: { w1: wall }, complianceValidationEnabled: true, constructionBands: true, simplifiedThermalBridgingOffered: true }).issues).toEqual([]);
});

it('names the storeys with no treated floor and the kinds of floor that count', () => {
  const ground = { id: 'g', name: 'g', type: 'BuildingElementGround', zoneId: 'z1',
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }, { x: 5, y: 5, z: 0 }, { x: 0, y: 5, z: 0 }] } as unknown as Element;
  const storeyWall = (id: string, z: number) => ({ id, name: id, type: 'BuildingElementOpaque', zoneId: 'z1', pitch: 90, height: 2.5, width: 4,
    coordinates: [{ x: 0, y: 0, z }, { x: 4, y: 0, z }] }) as unknown as Element;
  const warnings = (elements: Element[]) => validateZone(zone, { floors: [], elementsById: Object.fromEntries(elements.map((el) => [el.id, el])), simplifiedThermalBridgingOffered: false, constructionBands: false })
    .warnings.map((warning) => warning.message).filter((message) => message.includes('no treated floor'));
  expect(warnings([ground, storeyWall('w0', 0), storeyWall('w1', 1)]))
    .toEqual(['F2 has no treated floor. Draw a ground floor, an exposed floor or an internal floor on F2, if F2 is a storey.']);
  expect(warnings([ground, storeyWall('w0', 0), storeyWall('w1', 1), storeyWall('w2', 2)]))
    .toEqual(['F2 and F3 have no treated floor. Draw a ground floor, an exposed floor or an internal floor on each, if they are storeys.']);
});
