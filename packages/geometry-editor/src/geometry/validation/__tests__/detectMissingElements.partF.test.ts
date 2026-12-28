// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Integration tests: detectMissingElements with Part F context.
//
// Verifies that Part F findings translate into MissingElement rows on the elements panel
// with the right pillQualifier text and a batchPlan when applicable.

import { describe, it, expect } from 'vitest';
import { detectMissingElements } from '../detectMissingElements';
import { evaluatePartF } from '../partF/rules';
import { ELEMENT_TYPE_COMPACT_LABELS } from '../../../lib/elementTypeMetadata';
// @ts-expect-error the lint config is plain JavaScript
import { synonymHit } from '../../../../../../eslint.config.js';
import { createGeometryStore } from '../../../stores/geometryStore';
import type {
  Element,
  BuildingElementOpaque,
  BuildingElementTransparent,
  MechanicalVentilation,
  SpaceLabel,
  System,
  Vents,
  WetEmitter,
  Zone,
} from '../../types';

let nextId = 0;
const newId = () => `el-${++nextId}`;

const realWall = (zoneId: string): BuildingElementOpaque => ({
  id: newId(),
  name: `Wall-${nextId}`,
  zoneId,
  type: 'BuildingElementOpaque',
  width: 1,
  height: 1,
  area: 1,
  parent_element: null,
  coordinates: [{ x: 0, y: 0, z: 0 }],
  isPlaceholder: false,
});

const window = (zoneId: string, name: string, x: number, y: number): BuildingElementTransparent => ({
  id: newId(),
  name,
  zoneId,
  type: 'BuildingElementTransparent',
  width: 1,
  height: 1,
  area: 1,
  parent_element: null,
  coordinates: [{ x, y, z: 1.5 }],
  isPlaceholder: false,
});

const mv = (
  vent_type: MechanicalVentilation['vent_type'],
  flowM3h: number,
): MechanicalVentilation => ({
  id: newId(),
  name: `mv-${nextId}`,
  type: 'MechanicalVentilation',
  vent_type,
  parent_element: null,
  coordinates: [{ x: 0, y: 0, z: 0 }],
  isPlaceholder: false,
  extra_json: { design_outdoor_air_flow_rate: flowM3h },
});

const hotWater = (
  subcategory: 'Bath' | 'MixerShower' | 'OtherWaterUseDetails' | 'InstantElecShower',
): Element => ({
  id: newId(),
  name: subcategory,
  type: 'HotWaterDemand',
  subcategory,
  flowrate: subcategory === 'Bath' ? undefined : 8,
  size: subcategory === 'Bath' ? 100 : undefined,
  allow_low_flowrate: subcategory === 'MixerShower' ? false : undefined,
  rated_power: subcategory === 'InstantElecShower' ? 9 : undefined,
  isPlaceholder: false,
} as Element);

const wetEmitter = (zoneId: string, overrides: Partial<WetEmitter> = {}): WetEmitter => ({
  id: newId(),
  name: `Radiator-${nextId}`,
  zoneId,
  type: 'WetEmitter',
  subcategory: 'radiator',
  unit_number: 1,
  parent_element: null,
  coordinates: [{ x: 0, y: 0, z: 0 }],
  isPlaceholder: false,
  ...overrides,
} as WetEmitter);

const spaceHeatSystem = (zoneId: string, name = 'Zone 1 radiator system'): System => ({
  id: newId(),
  name,
  zoneId,
  type: 'System',
  subcategory: 'SpaceHeatSystem',
  system_preset: 'instant_elec_heater',
  extra_json: {
    SpaceHeatSystem: {
      [name]: {
        type: 'InstantElecHeater',
        EnergySupply: 'mains elec',
        rated_power: 2.5,
      },
    },
  },
  parent_element: null,
  coordinates: [{ x: 0, y: 0, z: 0 }],
  isPlaceholder: false,
} as System);

const bedroomLabel = (cx: number, cy: number, size = 4): SpaceLabel => ({
  id: newId(),
  name: `bedroom-${nextId}`,
  zoneId: 'zone-1',
  storey: 0,
  room_type: 'bedroom',
  coordinates: [
    { x: cx - size / 2, y: cy - size / 2, z: 0 },
    { x: cx + size / 2, y: cy - size / 2, z: 0 },
    { x: cx + size / 2, y: cy + size / 2, z: 0 },
    { x: cx - size / 2, y: cy + size / 2, z: 0 },
  ],
});

const zone = (): Zone => ({
  id: 'zone-1',
  name: 'Zone 1',
  floorArea: 100,
  height: 2.5,
  isPlaceholder: false,
});

function elementsById(els: Element[]): Record<string, Element> {
  return Object.fromEntries(els.map((e) => [e.id, e]));
}

const partFCtx = (over: object = {}) => ({
  spaceLabels: [],
  totalFloorAreaM2: 100,
  bedrooms: 4,
  habitableRooms: 5,
  wetRooms: 3,
  bathrooms: 2,
  utilityRooms: 0,
  sanitaryAccommodations: 0,
  storeys: 2,
  isKitchenVentExternal: true,
  ...over,
});

describe('detectMissingElements + Part F', () => {
  it('does not count an unlinked wet emitter as a zone SpaceHeatSystem', () => {
    const z1 = zone();
    const radiator = wetEmitter(z1.id);

    const missing = detectMissingElements(
      [z1],
      elementsById([radiator]),
      { complianceValidationEnabled: true, partOActiveCoolingRequired: false },
      partFCtx(),
    );

    expect(missing.find((m) => m.path === '/Zone/Zone 1/SpaceHeatSystem')).toBeTruthy();
  });

  it('does not count a category-only SpaceHeatSystem shell as zone space heating', () => {
    const z1 = zone();
    const system = {
      ...spaceHeatSystem(z1.id),
      system_preset: undefined,
      extra_json: undefined,
    } as System;

    const missing = detectMissingElements(
      [z1],
      elementsById([system]),
      { complianceValidationEnabled: true, partOActiveCoolingRequired: false },
      partFCtx(),
    );

    expect(missing.find((m) => m.path === '/Zone/Zone 1/SpaceHeatSystem')).toBeTruthy();
  });

  it('accepts an authored SpaceHeatSystem element for zone space heating', () => {
    const z1 = zone();
    const system = spaceHeatSystem(z1.id);

    const missing = detectMissingElements(
      [z1],
      elementsById([system]),
      { complianceValidationEnabled: true, partOActiveCoolingRequired: false },
      partFCtx(),
    );

    expect(missing.find((m) => m.path === '/Zone/Zone 1/SpaceHeatSystem')).toBeUndefined();
  });

  it('multi-storey FHS compliance runs with a bath and no shower', () => {
    // The notional's WWHRS goes on every shower and on none when there is none: the FHS wrapper
    // runs a bath-only house of two storeys.
    const z1 = zone();
    const wall = realWall(z1.id);
    const bath = hotWater('Bath');

    const missing = detectMissingElements(
      [z1],
      elementsById([wall, bath]),
      { complianceValidationEnabled: true, partOActiveCoolingRequired: false },
      partFCtx({ storeys: 2 }),
    );

    expect(missing.find((m) => m.path === '/HotWaterDemand/Shower')).toBeUndefined();
    expect(missing.find((m) => m.path === '/HotWaterDemand/ShowerOrBath')).toBeUndefined();
  });

  it('multi-storey FHS compliance asks for a shower or a bath when there is neither', () => {
    const z1 = zone();
    const wall = realWall(z1.id);

    const missing = detectMissingElements(
      [z1],
      elementsById([wall]),
      { complianceValidationEnabled: true, partOActiveCoolingRequired: false },
      partFCtx({ storeys: 2 }),
    );

    expect(missing.find((m) => m.path === '/HotWaterDemand/Shower')).toBeUndefined();
    expect(missing.find((m) => m.path === '/HotWaterDemand/ShowerOrBath')).toMatchObject({ blocksRun: true });
  });

  // The HEM:EPC wrapper stops the same way (DESNZ question E141): every target that requires a tap gets the row.
  it('a target that requires a tap asks for a shower or a bath, naming its calculation', () => {
    const z1 = zone();
    const missing = detectMissingElements(
      [z1],
      elementsById([realWall(z1.id), hotWater('OtherWaterUseDetails')]),
      { complianceValidationEnabled: false, buildingRegulationsChecks: false, modelValidityChecks: true, requiresHotWaterTap: true, targetLabel: 'HEM:EPC' },
    );

    expect(missing.find((m) => m.path === '/HotWaterDemand/ShowerOrBath')).toMatchObject({
      blocksRun: true, message: 'Add a shower or a bath, because HEM:EPC cannot run without one.' });
  });

  it('single-storey FHS compliance runs with a bath and no shower', () => {
    const z1 = zone();
    const wall = realWall(z1.id);
    const bath = hotWater('Bath');

    const missing = detectMissingElements(
      [z1],
      elementsById([wall, bath]),
      { complianceValidationEnabled: true, partOActiveCoolingRequired: false },
      partFCtx({ storeys: 1 }),
    );

    expect(missing.find((m) => m.path === '/HotWaterDemand/Shower')).toBeUndefined();
    expect(missing.find((m) => m.path === '/HotWaterDemand/ShowerOrBath')).toBeUndefined();
  });

  it.each(['MixerShower', 'InstantElecShower'] as const)('FHS compliance accepts an authored %s as the shower or bath', (subcategory) => {
    const z1 = zone();
    const missing = detectMissingElements(
      [z1],
      elementsById([realWall(z1.id), hotWater(subcategory)]),
      { complianceValidationEnabled: true, partOActiveCoolingRequired: false },
      partFCtx({ storeys: 2 }),
    );

    expect(missing.find((m) => m.path === '/HotWaterDemand/ShowerOrBath')).toBeUndefined();
  });

  it('cMEV with no vents produces a single merged background-vent pill (area + count combined)', () => {
    // area + count rules both close via the same batched CTA — emitting both as separate
    // pills would produce two clicks that do exactly the same thing. detectMissingElements
    // merges them into one pill labelled with both gaps.
    const z1 = zone();
    const wall = realWall(z1.id);
    const cmev = mv('Centralised continuous MEV', 200);
    const els = [wall, cmev];

    const missing = detectMissingElements(
      [z1],
      elementsById(els),
      { complianceValidationEnabled: true, partOActiveCoolingRequired: false },
      partFCtx({ spaceLabels: [bedroomLabel(0, 0)] }),
    );

    const partFRows = missing.filter((m) => m.path.startsWith('/InfiltrationVentilation/'));
    // Exactly one pill — the merged one — for the continuous-pathway background shortfall.
    expect(partFRows).toHaveLength(1);
    const row = partFRows[0]!;
    expect(row.type).toBe('Vents');
    expect(row.requiredBy).toBe('fhs');
    expect(row.path).toBe('/InfiltrationVentilation/background_area_continuous');
    expect(row.pillQualifier).toMatch(/0 \/ 6 air vents · 0 \/ 200 cm²/);
    expect(row.batchPlan).toBeTruthy();
    expect(row.batchPlan!.drafts).toHaveLength(6); // bedrooms (4) + 2
  });

  it('Part F context omitted → no Part F rows (existing behaviour preserved)', () => {
    const z1 = zone();
    const wall = realWall(z1.id);
    const cmev = mv('Centralised continuous MEV', 200);
    const els = [wall, cmev];

    const missing = detectMissingElements([z1], elementsById(els), { complianceValidationEnabled: true, partOActiveCoolingRequired: false });
    const partFRows = missing.filter((m) => m.path.startsWith('/InfiltrationVentilation/'));
    expect(partFRows).toHaveLength(0);
  });

  it('compliance disabled → no Part F rows even with full context', () => {
    const z1 = zone();
    const wall = realWall(z1.id);
    const cmev = mv('Centralised continuous MEV', 200);
    const els = [wall, cmev];

    const missing = detectMissingElements(
      [z1],
      elementsById(els),
      { complianceValidationEnabled: false, partOActiveCoolingRequired: false },
      partFCtx({ spaceLabels: [bedroomLabel(0, 0)] }),
    );
    expect(missing).toHaveLength(0);
  });

  it('placeholder-only model (no real elements) → no Part F rows', () => {
    const z1 = zone();
    const placeholder: BuildingElementOpaque = { ...realWall(z1.id), isPlaceholder: true };
    const cmev: MechanicalVentilation = { ...mv('Centralised continuous MEV', 200), isPlaceholder: true };

    const missing = detectMissingElements(
      [z1],
      elementsById([placeholder, cmev]),
      { complianceValidationEnabled: true, partOActiveCoolingRequired: false },
      partFCtx(),
    );
    const partFRows = missing.filter((m) => m.path.startsWith('/InfiltrationVentilation/'));
    expect(partFRows).toHaveLength(0);
  });

  it('missing dwelling counts → no Part F rows (avoids double-flagging vs Dwelling Details)', () => {
    const z1 = zone();
    const wall = realWall(z1.id);
    const cmev = mv('Centralised continuous MEV', 200);

    const missing = detectMissingElements(
      [z1],
      elementsById([wall, cmev]),
      { complianceValidationEnabled: true, partOActiveCoolingRequired: false },
      partFCtx({ habitableRooms: undefined }),
    );
    const partFRows = missing.filter((m) => m.path.startsWith('/InfiltrationVentilation/'));
    expect(partFRows).toHaveLength(0);
  });

  it('background-area batchPlan parents vents to bedroom windows', () => {
    const z1 = zone();
    const wall = realWall(z1.id);
    const wnd = window(z1.id, 'BedroomWindow', 0, 0);
    const cmev = mv('Centralised continuous MEV', 200);

    const missing = detectMissingElements(
      [z1],
      elementsById([wall, wnd, cmev]),
      { complianceValidationEnabled: true, partOActiveCoolingRequired: false },
      partFCtx({ spaceLabels: [bedroomLabel(0, 0)] }),
    );
    const areaRow = missing.find((m) => m.path.endsWith('/background_area_continuous'));
    expect(areaRow).toBeTruthy();
    expect(areaRow!.batchPlan!.drafts.length).toBeGreaterThan(0);
    expect(areaRow!.batchPlan!.drafts.every((v) => v.parent_element === 'BedroomWindow')).toBe(true);
  });

  it('whole-dwelling extract finding emits NO MissingElement (per-element issues handle it)', () => {
    const z1 = zone();
    const wall = realWall(z1.id);
    // 4 bedroom, 100 m² → 133.2 m³/h required; supply only 50.
    const cmev = mv('Centralised continuous MEV', 50);
    // Add enough vents so the area/count checks don't fire and we isolate whole-dwelling.
    const enoughVents: Vents[] = Array.from({ length: 6 }, (_, i) => ({
      id: newId(),
      name: `vent-${i}`,
      type: 'Vents',
      area_cm2: 50,
      mid_height_air_flow_path: 1.5,
      parent_element: '',
      coordinates: [{ x: 0, y: 0, z: 0 }],
      isPlaceholder: false,
    }));
    const missing = detectMissingElements(
      [z1],
      elementsById([wall, cmev, ...enoughVents]),
      { complianceValidationEnabled: true, partOActiveCoolingRequired: false },
      partFCtx(),
    );
    expect(missing.find((m) => m.path.endsWith('/whole_dwelling_continuous'))).toBeUndefined();
  });

  it('large_imev finding emits NO MissingElement (sizing on existing iMEV)', () => {
    const z1 = zone();
    const wall = realWall(z1.id);
    // 2 iMEV, neither meeting the 30 l/s = 108 m³/h kitchen threshold.
    const imev1 = mv('Intermittent MEV', 60);
    const imev2 = mv('Intermittent MEV', 60);
    // Pad vents so background rules don't fire.
    const padVents: Vents[] = Array.from({ length: 5 }, (_, i) => ({
      id: newId(),
      name: `vent-${i}`,
      type: 'Vents',
      area_cm2: 200,
      mid_height_air_flow_path: 1.5,
      parent_element: '',
      coordinates: [{ x: 0, y: 0, z: 0 }],
      isPlaceholder: false,
    }));
    const missing = detectMissingElements(
      [z1],
      elementsById([wall, imev1, imev2, ...padVents]),
      { complianceValidationEnabled: true, partOActiveCoolingRequired: false },
      partFCtx({
        bedrooms: 1,
        habitableRooms: 5,
        wetRooms: 2,
        bathrooms: 2,
        storeys: 2,
      }),
    );
    expect(missing.find((m) => m.path.endsWith('/large_imev'))).toBeUndefined();
  });

  it('MVHR + background vents (rule K) emits NO MissingElement (deletion fix on existing vents)', () => {
    const z1 = zone();
    const wall = realWall(z1.id);
    const mvhr = mv('MVHR', 200);
    const offendingVent: Vents = {
      id: newId(),
      name: 'OffendingVent',
      type: 'Vents',
      area_cm2: 80,
      mid_height_air_flow_path: 1.5,
      parent_element: '',
      coordinates: [{ x: 0, y: 0, z: 0 }],
      isPlaceholder: false,
    };
    const missing = detectMissingElements(
      [z1],
      elementsById([wall, mvhr, offendingVent]),
      { complianceValidationEnabled: true, partOActiveCoolingRequired: false },
      partFCtx(),
    );
    expect(missing.find((m) => m.path.endsWith('/mvhr_no_background_vents'))).toBeUndefined();
  });

  it('Both pathways present and both failing → two merged pills (one per pathway)', () => {
    // Sub-agent review #1 flagged this as untested. When iMEV + cMEV both exist and both
    // fall short of background area/count, mergeBackgroundFindings should emit one merged
    // pill per pathway — not collapse them across pathways.
    const z1 = zone();
    const wall = realWall(z1.id);
    const imev = mv('Intermittent MEV', 5);    // far below intermittent threshold
    const cmev = mv('Centralised continuous MEV', 5);  // far below continuous threshold
    const missing = detectMissingElements(
      [z1],
      elementsById([wall, imev, cmev]),
      { complianceValidationEnabled: true, partOActiveCoolingRequired: false },
      partFCtx({
        bedrooms: 4,
        habitableRooms: 5,
        wetRooms: 3,
        bathrooms: 2,
        storeys: 2,
      }),
    );
    const partFRows = missing.filter((m) => m.path.startsWith('/InfiltrationVentilation/'));
    const bgRows = partFRows.filter((m) => m.path.includes('background_'));
    // Two merged pills — one for continuous, one for intermittent. Each has its own qualifier.
    expect(bgRows).toHaveLength(2);
    const paths = bgRows.map((m) => m.path).sort();
    expect(paths).toEqual([
      '/InfiltrationVentilation/background_area_continuous',
      '/InfiltrationVentilation/background_area_intermittent',
    ]);
  });

  // A message that counts air vents builds its noun from the type's label, the word the Elements panel shows
  // (one name per thing: the synonyms list the lint and the converter's copy scan read).
  it('Part F rows, their fix plans and the MVHR finding name air vents by the type label', () => {
    const noun = ELEMENT_TYPE_COMPACT_LABELS.Vents.toLowerCase();
    const z1 = zone();
    const window1 = window(z1.id, 'W1', 0, 0);
    const missing = detectMissingElements(
      [z1],
      elementsById([realWall(z1.id), window1, mv('Intermittent MEV', 5), mv('Centralised continuous MEV', 5)]),
      { complianceValidationEnabled: true, partOActiveCoolingRequired: false },
      partFCtx({ bedrooms: 4, habitableRooms: 5, wetRooms: 3, bathrooms: 2, storeys: 2 }),
    );
    const rows = missing.filter((m) => m.path.includes('background_'));
    const vent = { id: 'v', name: 'V', type: 'Vents', area_cm2: 40, mid_height_air_flow_path: 1.5, parent_element: 'W1',
      coordinates: [{ x: 0, y: 0, z: 0 }], isPlaceholder: false } as Vents;
    const mvhr = evaluatePartF({ bedrooms: 1, habitableRooms: 2, wetRooms: 1, bathrooms: 1, utilityRooms: 0, sanitaryAccommodations: 0,
      storeys: 1, isKitchenVentExternal: true, totalFloorAreaM2: 50, vents: [vent], mechanicalVentilation: [mv('MVHR', 200) as MechanicalVentilation] })
      .filter((f) => f.rule === 'mvhr_no_background_vents');
    const texts = [...rows.flatMap((r) => [r.pillQualifier, r.message, r.batchPlan?.summary]),
      ...mvhr.flatMap((f) => [f.shortLabel, f.fullMessage])];
    expect(rows).toHaveLength(2);
    expect(mvhr).toHaveLength(1);
    for (const text of texts) {
      expect(text?.toLowerCase()).toContain(noun);
      expect(synonymHit(text), text).toBeUndefined();
    }
  });

  it('Orphan count finding without an area partner passes through unmerged', () => {
    // If a model has plenty of vent area but too few vents (e.g. one big vent, only 1 of 5
    // required), only the count rule fires for that pathway. The merge logic should leave it
    // alone rather than fail to find a partner. Synthesised by giving 1 huge vent.
    const z1 = zone();
    const wall = realWall(z1.id);
    const cmev = mv('Centralised continuous MEV', 200);
    const oneHugeVent: Vents = {
      id: newId(),
      name: 'huge',
      type: 'Vents',
      area_cm2: 9999, // way over the area threshold
      mid_height_air_flow_path: 1.5,
      parent_element: '',
      coordinates: [{ x: 0, y: 0, z: 0 }],
      isPlaceholder: false,
    };
    const missing = detectMissingElements(
      [z1],
      elementsById([wall, cmev, oneHugeVent]),
      { complianceValidationEnabled: true, partOActiveCoolingRequired: false },
      partFCtx({ bedrooms: 4, habitableRooms: 5 }),
    );
    const partFRows = missing.filter((m) => m.path.startsWith('/InfiltrationVentilation/'));
    const bgRows = partFRows.filter((m) => m.path.includes('background_'));
    // Only count rule fires (area is met). Merge sees no partner → emits the count rule alone.
    expect(bgRows).toHaveLength(1);
    expect(bgRows[0]!.path).toBe('/InfiltrationVentilation/background_count_continuous');
  });

  it('Intermittent pathway: area + count rules merge for intermittent pathway too', () => {
    const z1 = zone();
    const wall = realWall(z1.id);
    // 3 iMEV with sufficient large vent for kitchen, but no background vents at all.
    const imev1 = mv('Intermittent MEV', 110);
    const imev2 = mv('Intermittent MEV', 60);
    const imev3 = mv('Intermittent MEV', 60);
    const missing = detectMissingElements(
      [z1],
      elementsById([wall, imev1, imev2, imev3]),
      { complianceValidationEnabled: true, partOActiveCoolingRequired: false },
      partFCtx({
        bedrooms: 2,
        habitableRooms: 4,
        wetRooms: 3,
        bathrooms: 1,
        utilityRooms: 0,
        sanitaryAccommodations: 1,
        storeys: 2,
      }),
    );
    const partFRows = missing.filter((m) => m.path.startsWith('/InfiltrationVentilation/'));
    // Exactly one merged background pill — not two.
    const bgRows = partFRows.filter((m) => m.path.includes('background_'));
    expect(bgRows).toHaveLength(1);
    expect(bgRows[0]!.pillQualifier).toMatch(/\d+ \/ \d+ air vents · \d+ \/ \d+ cm²/);
  });

  it('imev_count finding still emits a MissingElement (add another iMEV is the right action)', () => {
    const z1 = zone();
    const wall = realWall(z1.id);
    // 1 iMEV, 3 wet rooms → 2 missing.
    const imev = mv('Intermittent MEV', 110);
    const padVents: Vents[] = Array.from({ length: 5 }, (_, i) => ({
      id: newId(),
      name: `vent-${i}`,
      type: 'Vents',
      area_cm2: 200,
      mid_height_air_flow_path: 1.5,
      parent_element: '',
      coordinates: [{ x: 0, y: 0, z: 0 }],
      isPlaceholder: false,
    }));
    const missing = detectMissingElements(
      [z1],
      elementsById([wall, imev, ...padVents]),
      { complianceValidationEnabled: true, partOActiveCoolingRequired: false },
      partFCtx({
        bedrooms: 1,
        habitableRooms: 5,
        wetRooms: 3,
        bathrooms: 2,
        storeys: 2,
      }),
    );
    const row = missing.find((m) => m.path.endsWith('/imev_count'));
    expect(row).toBeTruthy();
    expect(row!.type).toBe('MechanicalVentilation');
    expect(row!.batchPlan).toBeUndefined();
  });
});

describe('detectMissingElements — MVHR ductwork row', () => {
  it('routes an MVHR with no ductwork in one history step, then the row is gone', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const { addFloor, addZone, addElement, addSpaceLabel } = store.getState();
    addFloor('Ground', 2.4);
    addZone({ name: 'Zone', floorArea: 20, height: 2.4, volume: 48 });
    const zoneId = store.getState().zones[0]!.id;
    addElement({
      type: 'BuildingElementOpaque', name: 'Wall', zoneId, height: 2.4, width: 10, area: 24, pitch: 90,
      parent_element: null, coordinates: [{ x: -5, y: -2, z: 0 }, { x: 5, y: -2, z: 0 }],
    });
    addElement({
      type: 'MechanicalVentilation', name: 'MVHR 1', vent_type: 'MVHR', parent_element: null,
      coordinates: [{ x: 0, y: 0, z: 0 }],
    });
    addSpaceLabel({
      zoneId, room_type: 'kitchen',
      coordinates: [{ x: 4, y: 2, z: 0 }, { x: 6, y: 2, z: 0 }, { x: 6, y: 4, z: 0 }, { x: 4, y: 4, z: 0 }],
    });

    const row = store.getState().detectMissingElements().find((m) => m.type === 'MechanicalVentilationDuctwork');
    expect(row).toMatchObject({ requiredBy: 'fhs', pillQualifier: 'MVHR 1' });
    // Kitchen extract L (2) + intake run and riser to its terminal: the wall is the only host, so exhaust has none.
    expect(row!.batchPlan!.drafts.map((d) => d.type)).toEqual([
      'MechanicalVentilationDuctwork', 'MechanicalVentilationDuctwork', 'MechanicalVentilationDuctwork',
      'MechanicalVentilationDuctwork', 'MechanicalVentilationTerminal',
    ]);

    const historyBefore = store.getState().history.length;
    const ids = store.getState().addElements(row!.batchPlan!.drafts);
    expect(ids).toHaveLength(5);
    expect(store.getState().history).toHaveLength(historyBefore + 1);
    const terminal = store.getState().elementsById[ids[4]!]!;
    expect(terminal).toMatchObject({ host_element: 'Wall', coordinates: [{ x: 0, y: -2, z: 2.4 }] });
    expect(store.getState().elementsById[ids[3]!]!.coordinates[1]).toEqual(terminal.coordinates[0]);
    expect(store.getState().validateElement(terminal).issues).toEqual([]);
    expect(store.getState().detectMissingElements().some((m) => m.type === 'MechanicalVentilationDuctwork')).toBe(false);
  });
});
