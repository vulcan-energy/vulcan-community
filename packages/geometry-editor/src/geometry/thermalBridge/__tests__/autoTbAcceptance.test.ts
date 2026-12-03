// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Acceptance schedules for the automatic thermal bridges: one model per shape, its complete roof,
 * floor and corner schedule (lengths along the drawn lines, Table 3.7 ψ, shared party junctions at
 * ψ/N). A code a schedule leaves out must have no rows. Window and door rows are not listed.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { registerFakeFabricPresets } from '../../../lib/__tests__/fakeFabricPresets';
import { bayParameters, drawHemieBundle, getHemieBundle } from '../../../lib/hemieBundles';
import { editorFloorsAndElementsForParsedCsv } from '../../../lib/floorDerivation';
import { drawRoofPart, partRoofParameters, roofOutlineChanged, roofParameters } from '../../../lib/roofPart';
import { createGeometryStore } from '../../../stores/geometryStore';
import { parseCsvToGeometry } from '../../io/parseCsvToGeometry';
import type { BuildingElementOpaque, Element } from '../../types';
import { proposeAutoThermalBridges } from '../autoThermalBridgePipeline';
import { getEffectiveLinearPsiForFacadeProposal, getPApportionedLinearPsiForEditor, sharedDwellingCountForPartyProposal } from '../linearTbPsi';
import { psiTable37ForCode } from '../../../lib/simplifiedFabricMap';
import type { FacadeOpeningTbProposal } from '../proposeFacadeOpenings';

// With the converter's floor zone, as in the app: a room in the roof fitted on the bungalow keeps
// its 2.40 m ceiling, so the walls under it take the 0.25 m floor zone (2.65 m) and the roof moves up.
registerFakeFabricPresets();

const FIXTURES = resolve(import.meta.dirname, '../__fixtures__');
/** An 11.08 × 7.12 m bungalow, walls 2.40 m, three windows and a door on its east wall. */
const BUNGALOW = resolve(import.meta.dirname, '../../../../../../apps/cli/src/__tests__/fixtures/epc_existing_building.csv');

type Row = FacadeOpeningTbProposal & { psi: number };
const OPENING_CODES = new Set(['E1', 'E2', 'E3', 'E4']);

function schedule(csv: string): Row[] {
  const { floors, elements } = editorFloorsAndElementsForParsedCsv(parseCsvToGeometry(csv));
  const byId = Object.fromEntries(elements.map((e) => [e.id, e])) as Record<string, Element>;
  return proposeAutoThermalBridges(elements, floors, 0)
    .map((p) => ({ ...p, psi: getEffectiveLinearPsiForFacadeProposal(p, null, byId) }));
}

const fixture = (name: string) => schedule(readFileSync(resolve(FIXTURES, name), 'utf-8'));

/** Total length per junction code, excluding window and door rows unless asked. */
function lengths(rows: Row[], { openings = false } = {}): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) {
    if (!openings && OPENING_CODES.has(r.junctionCode)) continue;
    out[r.junctionCode] = Math.round(((out[r.junctionCode] ?? 0) + r.suggestedLengthM) * 100) / 100;
  }
  return out;
}

const of = (rows: Row[], code: string) => rows.filter((r) => r.junctionCode === code);
const sumH = (rows: Row[]) => rows.reduce((s, r) => s + r.psi * r.suggestedLengthM, 0);

function expectSchedule(rows: Row[], expected: Record<string, number>) {
  const got = lengths(rows);
  for (const [code, L] of Object.entries(expected)) expect(got[code] ?? 0, code).toBeCloseTo(L, 1);
  // The schedule is complete: any other non-opening code is a row too many.
  expect(Object.keys(got).filter((c) => !(c in expected)), 'codes not in the schedule').toEqual([]);
}

function bungalowStore() {
  const store = createGeometryStore();
  store.getState().loadFromCSV(readFileSync(BUNGALOW, 'utf-8'));
  return store;
}

const elementNamed = (store: ReturnType<typeof createGeometryStore>, name: string) =>
  Object.values(store.getState().elementsById).find((e) => e.name === name)!;

/** The bungalow with its flat roof replaced by a roof part drawn over the whole storey. */
function bungalowRoof(parameters: Record<string, unknown>, extras: (store: ReturnType<typeof createGeometryStore>) => void = () => {}) {
  const store = bungalowStore();
  store.getState().removeElement(elementNamed(store, 'Flat Roof').id);
  const placed = drawRoofPart(store.getState(), { level: 0, at: { x: -0.8, y: -1.1 }, ...parameters } as never);
  if ('problem' in placed) throw new Error(placed.problem);
  extras(store);
  return schedule(store.getState().generateCSV({ allowUnresolvedMigration: true }));
}

/** The room-in-roof floor over the whole storey (drawn until the roof part draws it itself). */
function addRoomFloor(store: ReturnType<typeof createGeometryStore>) {
  const zoneId = elementNamed(store, 'Wall (S)').zoneId;
  store.getState().addElements([{
    name: 'Room floor', type: 'BuildingElementAdjacentConditionedSpace', zoneId, parent_element: null, pitch: 180, area: 78.89,
    coordinates: [{ x: -6.34, y: -4.66, z: 1 }, { x: 4.74, y: -4.66, z: 1 }, { x: 4.74, y: 2.46, z: 1 }, { x: -6.34, y: 2.46, z: 1 }],
  }] as never);
}

/** A bay's roof, a roof part over it: flat, one 35° slope from the front up to the wall (pitched), or the owner's default shape (hipped) at 35°. */
function roofBay(store: ReturnType<typeof bungalowStore>, anchorId: string, roof: 'flat' | 'pitched' | 'hipped') {
  const bayId = getHemieBundle(store.getState().elementsById[anchorId])!.bundle_id;
  const all = Object.values(store.getState().elementsById);
  const drawn = drawRoofPart(store.getState(), {
    ...partRoofParameters(all, bayId)!,
    ...(roof === 'flat' ? { flat: true } : roof === 'pitched' ? { edges: { 'Bay 1 left side': 'gable', 'Bay 1 right side': 'gable' }, pitchChoice: 35 } : { pitchChoice: 35 }),
  });
  if ('problem' in drawn) throw new Error(drawn.problem);
}

function bungalowBundle(kind: 'bay' | 'conservatory', parameters: Record<string, unknown>, dropWindow?: string) {
  const store = bungalowStore();
  if (dropWindow) store.getState().removeElement(elementNamed(store, dropWindow).id);
  const host = elementNamed(store, 'Wall (S)') as BuildingElementOpaque;
  // A part's roof is a roof part over it: `roof` and `roofPitch` say which. A bay's windows read as a saved bay's.
  const { roof, roofPitch, ...rest } = parameters;
  const placed = drawHemieBundle(store.getState() as never, kind, host, (kind === 'conservatory' ? rest : bayParameters(rest as never)) as never);
  if ('problem' in placed) throw new Error(placed.problem);
  if (kind === 'bay' && roof) roofBay(store, placed.anchorId, roof as 'flat' | 'pitched' | 'hipped');
  if (kind === 'conservatory' && roof) {
    const all = Object.values(store.getState().elementsById);
    const bundleId = getHemieBundle(store.getState().elementsById[placed.anchorId])!.bundle_id;
    const dual = { 'Conservatory 1 front': 'gable', 'Conservatory 1 left side': 'eaves', 'Conservatory 1 right side': 'eaves' } as const;
    const drawn = drawRoofPart(store.getState(), { ...partRoofParameters(all, bundleId)!, ...(roof === 'dual' ? { edges: dual } : {}), pitchChoice: roofPitch as number });
    if ('problem' in drawn) throw new Error(drawn.problem);
  }
  return schedule(store.getState().generateCSV({ allowUnresolvedMigration: true }));
}

const FOUR_CORNERS = { E16: 4 * 2.4 };
const BUNGALOW_FLOOR = { E5: 36.4 };

describe('B1 standard roofs on the bungalow (cold loft unless stated)', () => {
  it('flat', () => {
    const rows = schedule(readFileSync(BUNGALOW, 'utf-8'));
    expectSchedule(rows, { ...BUNGALOW_FLOOR, E14: 36.4, ...FOUR_CORNERS });
    expect(lengths(rows, { openings: true })).toMatchObject({ E1: 10.06, E3: 9.06, E4: 11.2 });
  });

  it('gable: eaves on the long sides, gables at ceiling level on plan', () => {
    expectSchedule(bungalowRoof({ edges: { 'Wall (E)': 'gable', 'Wall (W)': 'gable' } }), {
      ...BUNGALOW_FLOOR, E10: 22.16, E12: 14.24, ...FOUR_CORNERS,
    });
  });

  it('hipped: eaves all round, nothing on the hips', () => {
    expectSchedule(bungalowRoof({}), { ...BUNGALOW_FLOOR, E10: 36.4, ...FOUR_CORNERS });
  });

  it('mono: the high wall is the gable detail (E12), not R9', () => {
    const rows = bungalowRoof({ edges: { 'Wall (E)': 'gable', 'Wall (W)': 'gable', 'Wall (N)': 'gable' }, pitchChoice: 15 });
    expectSchedule(rows, { ...BUNGALOW_FLOOR, E10: 11.08, E12: 14.24 + 11.08, ...FOUR_CORNERS });
  });

  it('half-hip, as fitted', () => {
    expectSchedule(bungalowRoof({ edges: { 'Wall (E)': 'half-hip', 'Wall (W)': 'half-hip' }, halfHipHeight: 1 }), {
      ...BUNGALOW_FLOOR, E10: 32.4, E12: 4, ...FOUR_CORNERS,
    });
  });

  it('mansard with a loft: eaves only at the walls, nothing on the break line', () => {
    expectSchedule(bungalowRoof({ mansard: true, breakHeight: 2, upperPitch: 30 }), {
      ...BUNGALOW_FLOOR, E10: 36.4, ...FOUR_CORNERS,
    });
  });

  it('vaulted gable', () => {
    const rows = bungalowRoof({ edges: { 'Wall (E)': 'gable', 'Wall (W)': 'gable' }, use: 'vaulted', pitchChoice: 30 });
    expectSchedule(rows, { ...BUNGALOW_FLOOR, E11: 22.16, E13: 16.44, R4: 11.08, ...FOUR_CORNERS });
  });
});

describe('B2 room in the roof on the bungalow (knee wall 0.90, flat ceiling 2.0 wide at 4.80)', () => {
  const room = { use: 'room', kneeWallHeight: 0.9, maxCeilingHeight: 2.4, ceilingWidth: 2 };

  it('common walls, gable: one R6 on the flat-ceiling line', () => {
    const rows = bungalowRoof({ ...room, edges: { 'Wall (E)': 'gable', 'Wall (W)': 'gable' } }, addRoomFloor);
    expectSchedule(rows, {
      ...BUNGALOW_FLOOR, E6: 36.4, E11: 22.16, E12: 4, E13: 11.88, E16: 4 * 3.55, R6: 22.16,
    });
  });

  it('set-in walls: E6 at the knee-wall foot, R8 at its top', () => {
    const rows = bungalowRoof({
      ...room, roomWalls: 'set-in', roomWidth: 5, kneeWallHeight: 1, ceilingWidth: 1.5,
      edges: { 'Wall (E)': 'gable', 'Wall (W)': 'gable' },
    });
    // The gables across the room (E6 2 × 5.00) need the room's floor: see the room-in-roof floor follow-up.
    // A knee wall to the eaves void is a wall to an unheated space, so its corners count as an
    // external wall's: each of the two knee walls meets each room gable at a convex corner over the
    // knee wall's 1.00 m, 4 × 1.00 on top of the house's four corners.
    expectSchedule(rows, {
      ...BUNGALOW_FLOOR, E6: 22.16, E10: 22.16, E12: 4.24 + 3, E13: 8.96, E16: 4 * 2.65 + 4 * 1.0, R6: 22.16, R8: 22.16,
    });
  });

  it('hipped, common walls: R6 round the flat ceiling and R10 on the hips', () => {
    const rows = bungalowRoof(room, addRoomFloor);
    expectSchedule(rows, { ...BUNGALOW_FLOOR, E6: 36.4, E11: 36.4, E16: 4 * 3.55, R6: 15.92, R10: 15.68 });
    expect(of(rows, 'R10').map((r) => r.suggestedLengthM)).toEqual([3.92, 3.92, 3.92, 3.92]);
  });
});

describe('B3 bays on the bungalow south wall (opening 2.40, depth 0.80)', () => {
  const opening = { centre: 2.0, openingWidth: 2.4, depth: 0.8 };

  it('box bay, flat roof: the host span is inside, E17 where the bay meets the host', () => {
    const rows = bungalowBundle('bay', { ...opening, roof: 'flat', windowWidth: 2.0, windowHeight: 1.2 });
    expectSchedule(rows, { E5: 38, E14: 38, E16: 6 * 2.4, E17: 2 * 2.4 });
    // Placing the bay splits the host into 'Wall (S)' (0.80) and 'Wall (S) (2)' (7.88) either side of the span.
    const host = of(rows, 'E5').filter((r) => r.parentElementForTb === 'Wall (S)' || r.parentElementForTb === 'Wall (S) (2)');
    expect(host.map((r) => r.suggestedLengthM).sort()).toEqual([0.8, 7.88]);
  });

  it('canted bay, single-plane roof: verges on the raked sides, the back edge against the host wall', () => {
    const rows = bungalowBundle('bay', {
      ...opening, frontWidth: 1.4, roof: 'pitched', windowWidth: 1.2, windowHeight: 1.2,
      sideWindows: true, sideWindowWidth: 0.6, sideWindowHeight: 1.2,
    });
    // The bay roof is drawn heated (rafter level): E11 at its eaves and R8 at the host (E10 and
    // E24 once the bay roof is insulated at ceiling level). It rises 0.80 × tan 35° = 0.56 over the
    // wall head, above the bungalow's flat roof: an end wall closes it there, with a corner (E16) at
    // each end and E24 where the flat roof meets it.
    const rise = 0.8 * Math.tan((35 * Math.PI) / 180);
    expectSchedule(rows, { E5: 37.28, E11: 1.4, E13: 2.2, E14: 34, E16: 6 * 2.4 + 2 * rise, E17: 2 * 2.4, E24: 2.4, R8: 2.4 });
  });
});

describe('B3 box bay on a two-storey host', () => {
  it('E6 carries on across the host, the bay roof meets the wall above (E24), the main eaves stay whole', () => {
    const store = createGeometryStore();
    store.getState().loadFromCSV(readFileSync(resolve(FIXTURES, 'semi.csv'), 'utf-8'));
    const host = elementNamed(store, 'Wall (S)') as BuildingElementOpaque;
    const placed = drawHemieBundle(store.getState() as never, 'bay', host, { centre: 6.5, openingWidth: 2.4, depth: 0.8 } as never);
    if ('problem' in placed) throw new Error(placed.problem);
    roofBay(store, placed.anchorId, 'flat');
    const rows = schedule(store.getState().generateCSV({ allowUnresolvedMigration: true }));
    expect(of(rows, 'E24').map((r) => r.suggestedLengthM)).toEqual([2.4]);
    expect(lengths(of(rows, 'E6').filter((r) => r.parentElementForTb === 'Wall (S) 1')).E6).toBeCloseTo(8, 1);
    expect(of(rows, 'E14').filter((r) => r.openingName === 'Flat Roof' && r.coordinates[0]!.y === 0).map((r) => r.suggestedLengthM)).toEqual([8]);
    // The host's pieces either side of the span: 'Wall (S)' and 'Wall (S) (2)'.
    const hostFoot = of(rows, 'E5').filter((r) => r.parentElementForTb === 'Wall (S)' || r.parentElementForTb === 'Wall (S) (2)');
    expect(lengths(hostFoot).E5).toBeCloseTo(8 - 2.4, 1);
  });
});

describe('B3 box bay with a hipped roof part on a two-storey host', () => {
  it('eaves on the three free walls, R8 along the whole abutment (the hip triangles\' raked edges too), R10 on the hips', () => {
    const store = createGeometryStore();
    store.getState().loadFromCSV(readFileSync(resolve(FIXTURES, 'semi.csv'), 'utf-8'));
    const host = elementNamed(store, 'Wall (S)') as BuildingElementOpaque;
    const placed = drawHemieBundle(store.getState() as never, 'bay', host, { centre: 6.5, openingWidth: 2.4, depth: 0.8 } as never);
    if ('problem' in placed) throw new Error(placed.problem);
    roofBay(store, placed.anchorId, 'hipped');
    const rows = schedule(store.getState().generateCSV({ allowUnresolvedMigration: true }));
    const bay = (code: string) => of(rows, code).filter((r) => r.parentElementForTb?.startsWith('Bay 1')).map((r) => r.suggestedLengthM);
    // At 35°, each hip rises 0.8 × tan 35° = 0.56 m over its 0.8 m run.
    expect(bay('E11')).toEqual([0.8, 2.4, 0.8]);
    expect(bay('R8')).toEqual([0.98, 0.8, 0.98]);
    expect(bay('R10')).toEqual([1.26, 1.26]);
    expect(bay('E17')).toEqual([2.7, 2.7]);
    expect(bay('E24')).toEqual([]);
  });
});

describe('B3 box bay as tall as the bungalow wall, under a hipped house roof at 45°', () => {
  /** The bay's rows by code, and the house slope behind it, under a cold loft or a warm (vaulted) house roof. */
  const bayUnder = (use: 'loft' | 'vaulted') => {
    const store = bungalowStore();
    store.getState().removeElement(elementNamed(store, 'Flat Roof').id);
    const house = drawRoofPart(store.getState(), { level: 0, at: { x: -0.8, y: -1.1 }, ...(use === 'vaulted' ? { use } : {}) } as never);
    if ('problem' in house) throw new Error(house.problem);
    const host = elementNamed(store, 'Wall (S)') as BuildingElementOpaque;
    const placed = drawHemieBundle(store.getState() as never, 'bay', host, bayParameters({ centre: 2.0, openingWidth: 2.4, depth: 0.8 } as never) as never);
    if ('problem' in placed) throw new Error(placed.problem);
    roofBay(store, placed.anchorId, 'hipped');
    const rows = schedule(store.getState().generateCSV({ allowUnresolvedMigration: true }));
    const bay = (code: string) => of(rows, code).filter((r) => r.openingName.includes('Bay 1')).map((r) => r.suggestedLengthM).sort();
    const slope = 'Roof 1 Wall (S) slope';
    const eaves = (code: string) => of(rows, code).filter((r) => r.parentElementForTb === slope).map((r) => r.suggestedLengthM).sort();
    return { store, rows, bay, eaves };
  };

  it('warm: its hipped roof runs into the house roof: R10 on its hips and both valleys, R4 on its short ridge, no R8 where no wall is', () => {
    const { rows, bay, eaves } = bayUnder('vaulted');
    // 35° bay planes against the 45° house slope: the hips meet 0.40 behind the wall at 0.84 m,
    // a ridge runs on to the house slope (0.84 behind the wall), and each valley climbs from the
    // wall corner to it: √(1.20² + 0.84² + 0.84²) = 1.69 m.
    expect(bay('E11')).toEqual([0.8, 0.8, 2.4]);
    expect(bay('R10')).toEqual([1.69, 1.69, 1.89, 1.89]);
    expect(bay('R4')).toEqual([0.44]);
    expect(bay('R8')).toEqual([]);
    expect(of(rows, 'E17').map((r) => r.suggestedLengthM)).toEqual([2.4, 2.4]);
    // The house eaves stop either side of the bay: the 11.08 m wall less the 2.40 m opening.
    expect(eaves('E11')).toEqual([0.8, 7.88]);
    expect(eaves('E11').reduce((s, l) => s + l, 0)).toBeCloseTo(11.08 - 2.4, 2);
  });

  it('warm: a hand edit that keeps the area moves a tagged valley off the house slope: no R10 there, and the outline shows changed', () => {
    const { store } = bayUnder('vaulted');
    const all = () => Object.values(store.getState().elementsById);
    const left = elementNamed(store, 'Bay 1 roof left side slope');
    const anchor = () => all().find((e) => getHemieBundle(e)?.part && roofParameters(e))!;
    expect(roofOutlineChanged(anchor(), all())).toBe(false);
    // The left slope moved 0.30 m north: the same area, its valley edge off the house slope.
    store.getState().updateElementsBulk({ [left.id]: { coordinates: left.coordinates.map((q) => ({ ...q, y: q.y + 0.3 })) } as Partial<Element> });
    expect(roofOutlineChanged(anchor(), all())).toBe(true);
    const rows = schedule(store.getState().generateCSV({ allowUnresolvedMigration: true }));
    const valleys = of(rows, 'R10').filter((r) => r.openingName.endsWith('↔ Roof 1 Wall (S) slope'));
    expect(valleys.map((r) => r.parentElementForTb)).toEqual(['Bay 1 roof right side slope']);
  });

  it('cold: its heated roof stops at the wall line on its wall to the loft, with the knee wall rows; the loft piece behind it has no junction and no R10 valley', () => {
    const { rows, bay, eaves } = bayUnder('loft');
    expect(bay('E11')).toEqual([0.8, 0.8, 2.4]);
    // The hips from the front corners to the wall line: √(0.80² + 0.80² + 0.56²) = 1.26 m.
    expect(bay('R10')).toEqual([1.26, 1.26]);
    expect(bay('R4')).toEqual([]);
    // The wall to the loft takes a set-in knee wall's rows. R8 at its head, along the whole wall
    // line: the front slope's top and each hip triangle's raked edge, √(0.80² + 0.56²) = 0.98 m.
    expect(bay('R8')).toEqual([0.8, 0.98, 0.98]);
    // E6 at its foot, on the house wall's head, where the cold house slope meets it.
    expect(of(rows, 'E6').filter((r) => r.parentElementForTb === 'Bay 1 roof wall to the loft').map((r) => r.suggestedLengthM)).toEqual([2.4]);
    expect(rows.filter((r) => r.openingName.includes('over the loft'))).toEqual([]);
    expect(of(rows, 'E17').map((r) => r.suggestedLengthM)).toEqual([2.4, 2.4]);
    expect(eaves('E10')).toEqual([0.8, 7.88]);
    expect(eaves('E10').reduce((s, l) => s + l, 0)).toBeCloseTo(11.08 - 2.4, 2);
  });
});

describe('B3 box bay as tall as the bungalow wall, a 35° mono with gable ends, under a house roof', () => {
  /** The bay's rows by code, in the middle of the wall: under a warm (vaulted) 45° house roof, a cold loft, or the flat roof. */
  const monoUnder = (house: 'loft' | 'vaulted' | 'flat', housePitch?: number) => {
    const store = bungalowStore();
    if (house !== 'flat') {
      store.getState().removeElement(elementNamed(store, 'Flat Roof').id);
      const roof = drawRoofPart(store.getState(), { level: 0, at: { x: -0.8, y: -1.1 }, ...(house === 'vaulted' ? { use: house } : {}), ...(housePitch ? { pitchChoice: housePitch } : {}) } as never);
      if ('problem' in roof) throw new Error(roof.problem);
    }
    for (const w of Object.values(store.getState().elementsById).filter((e) => e.type === 'BuildingElementTransparent' && e.parent_element === 'Wall (S)')) store.getState().removeElement(w.id);
    const host = elementNamed(store, 'Wall (S)') as BuildingElementOpaque;
    const placed = drawHemieBundle(store.getState() as never, 'bay', host, bayParameters({ centre: 5.54, openingWidth: 2.4, depth: 0.8 } as never) as never);
    if ('problem' in placed) throw new Error(placed.problem);
    roofBay(store, placed.anchorId, 'pitched');
    const rows = schedule(store.getState().generateCSV({ allowUnresolvedMigration: true }));
    const bay = (code: string) => of(rows, code).filter((r) => r.openingName.includes('Bay 1')).map((r) => r.suggestedLengthM).sort();
    return { rows, bay };
  };

  // 35° bay slope against the 45° house slope: it rises 0.80 × tan 35° = 0.56 over the wall head
  // and meets the house slope 0.56 / (1 − tan 35°) = 1.87 m behind the wall line.
  it('warm: it runs on to a valley; a wall each side stands on the house slope (R8 on each foot), under the bay slope\'s verges', () => {
    const { bay } = monoUnder('vaulted');
    expect(bay('E11')).toEqual([2.4]);
    // Each verge: the side wall's gable and the wall over the house roof, (0.80 + 1.87) / cos 35°.
    expect(bay('E13')).toEqual([3.26, 3.26]);
    expect(bay('R10')).toEqual([2.4]);
    // Each wall's foot on the house slope: 1.87 × √2.
    expect(bay('R8')).toEqual([2.64, 2.64]);
  });

  it('cold: the heated slope stops at the wall line on its wall to the loft: R8 at its head, E6 at its foot', () => {
    const { rows, bay } = monoUnder('loft');
    expect(bay('E11')).toEqual([2.4]);
    expect(bay('R8')).toEqual([2.4]);
    expect(bay('E13')).toEqual([0.98, 0.98]);
    expect(of(rows, 'E6').filter((r) => r.parentElementForTb === 'Bay 1 roof wall to the loft').map((r) => r.suggestedLengthM)).toEqual([2.4]);
    expect(rows.filter((r) => r.openingName.includes('over the loft'))).toEqual([]);
  });

  it('cold, the house roof as steep as the bay roof (35°): no run-on; the end wall on the house eaves: R8 at the bay slope\'s top, E24 where the cold house roof meets it', () => {
    const { rows, bay } = monoUnder('loft', 35);
    expect(bay('R8')).toEqual([2.4]);
    expect(of(rows, 'E24').filter((r) => r.openingName === 'Roof 1 Wall (S) slope ↔ Bay 1 roof end wall').map((r) => r.suggestedLengthM)).toEqual([2.4]);
    expect(bay('E13')).toEqual([0.98, 0.98]);
    expect(bay('R10')).toEqual([]);
  });

  it('flat: the end wall over the flat roof: R8 at the bay slope\'s top, E24 where the flat roof meets it', () => {
    const { bay } = monoUnder('flat');
    expect(bay('R8')).toEqual([2.4]);
    expect(bay('E24')).toEqual([2.4]);
    expect(bay('E13')).toEqual([0.98, 0.98]);
  });
});

describe('B4 lean-to conservatory whose top meets the house eaves', () => {
  it('its top edge at the house eaves height is no valley: no R10', () => {
    const store = bungalowStore();
    store.getState().removeElement(elementNamed(store, 'Flat Roof').id);
    const house = drawRoofPart(store.getState(), { level: 0, at: { x: -0.8, y: -1.1 } } as never);
    if ('problem' in house) throw new Error(house.problem);
    for (const w of Object.values(store.getState().elementsById).filter((e) => e.type === 'BuildingElementTransparent' && e.parent_element === 'Wall (S)')) store.getState().removeElement(w.id);
    const host = elementNamed(store, 'Wall (S)') as BuildingElementOpaque;
    // 1.60 m walls and 3.00 m deep: at 14.93° the lean-to's top is 1.60 + 3.00 × tan 14.93° = 2.40, the house eaves.
    const placed = drawHemieBundle(store.getState() as never, 'conservatory', host, {
      centre: 5.94, width: 3.6, depth: 3.0, wallHeight: 1.6, dwarfWallHeight: 0.72, roofGlazingFraction: 0.8, conservatoryType: 'non-separated',
    } as never);
    if ('problem' in placed) throw new Error(placed.problem);
    const all = Object.values(store.getState().elementsById);
    const bundleId = getHemieBundle(store.getState().elementsById[placed.anchorId])!.bundle_id;
    const drawn = drawRoofPart(store.getState(), { ...partRoofParameters(all, bundleId)!, pitchChoice: 14.93 });
    if ('problem' in drawn) throw new Error(drawn.problem);
    const rows = schedule(store.getState().generateCSV({ allowUnresolvedMigration: true }));
    expect(of(rows, 'R10').filter((r) => r.openingName.includes('Conservatory 1'))).toEqual([]);
  });
});

describe('B3 box bay on a host wall drawn over two storeys', () => {
  it('the main roof edge over the bay keeps its whole length', () => {
    // The semi with its south wall drawn as one 5.40 m wall over both storeys.
    const csv = readFileSync(resolve(FIXTURES, 'semi.csv'), 'utf-8')
      .replace(/^Wall \(S\) 1,.*\n/m, '')
      .replace('Wall (S),Zone 1,BuildingElementOpaque,18.06,90,8.0,2.7,', 'Wall (S),Zone 1,BuildingElementOpaque,38.22,90,8.0,5.4,')
      .replace(/(Win FF S,[^\n]*?)Wall \(S\) 1/, '$1Wall (S)');
    const store = createGeometryStore();
    store.getState().loadFromCSV(csv);
    const host = elementNamed(store, 'Wall (S)') as BuildingElementOpaque;
    expect(host.height).toBe(5.4);
    const placed = drawHemieBundle(store.getState() as never, 'bay', host, { centre: 6.5, openingWidth: 2.4, depth: 0.8, wallHeight: 2.7 } as never);
    if ('problem' in placed) throw new Error(placed.problem);
    roofBay(store, placed.anchorId, 'flat');
    const rows = schedule(store.getState().generateCSV({ allowUnresolvedMigration: true }));
    expect(of(rows, 'E14').filter((r) => r.openingName === 'Flat Roof' && r.coordinates[0]!.y === 0).map((r) => r.suggestedLengthM)).toEqual([8]);
  });
});

describe('B3 bow front (D4: a curve is one wall)', () => {
  /** The box bay with its front redrawn as `facets` straight walls on an arc bulging 0.3 m. */
  function bow(facets: number, curved: boolean) {
    const store = bungalowStore();
    const host = elementNamed(store, 'Wall (S)') as BuildingElementOpaque;
    const placed = drawHemieBundle(store.getState() as never, 'bay', host, { centre: 2.0, openingWidth: 2.4, depth: 0.8 } as never);
    if ('problem' in placed) throw new Error(placed.problem);
    roofBay(store, placed.anchorId, 'flat');
    const front = elementNamed(store, 'Bay 1 front') as BuildingElementOpaque;
    const tag = front.extra_json!.hemie_bundle as Record<string, unknown>;
    const [a, b] = front.coordinates;
    const chord = Math.hypot(b.x - a.x, b.y - a.y);
    const bulge = 0.3;
    const radius = (chord * chord / 4 + bulge * bulge) / (2 * bulge);
    const half = Math.asin(chord / 2 / radius);
    const centre = { x: (a.x + b.x) / 2, y: a.y + (radius - bulge) };
    const point = (k: number) => {
      const t = -half + (2 * half * k) / facets;
      return { x: centre.x + radius * Math.sin(t), y: centre.y - radius * Math.cos(t), z: a.z };
    };
    // The floor and roof follow the curve too.
    const left = elementNamed(store, 'Bay 1 left side').coordinates[0];
    const right = elementNamed(store, 'Bay 1 right side').coordinates[1];
    const roof = Object.values(store.getState().elementsById).find((e) => getHemieBundle(e)?.kind === 'roof')!;
    for (const name of ['Bay 1 floor', roof.name]) {
      const part = elementNamed(store, name);
      const z = part.coordinates[0].z;
      const outline = [left, ...Array.from({ length: facets + 1 }, (_, k) => point(k)), right].map((p) => ({ x: p.x, y: p.y, z }));
      store.getState().updateElement(part.id, { coordinates: outline } as never);
    }
    store.getState().removeElement(front.id);
    store.getState().addElements(Array.from({ length: facets }, (_, k) => ({
      ...front, id: undefined, name: `Bay 1 facet ${k}`, parent_element: null,
      coordinates: [point(k), point(k + 1)],
      extra_json: { hemie_bundle: { ...tag, role: `facet-${k}-wall`, parameters: undefined, ...(curved ? { curved: true } : {}) } },
    })) as never);
    return schedule(store.getState().generateCSV({ allowUnresolvedMigration: true }));
  }

  it('no corner between facets, so the total does not depend on how many facets draw it', () => {
    const six = bow(6, true);
    const twelve = bow(12, true);
    expect(of(twelve, 'E16').length).toBe(of(six, 'E16').length);
    expect(Math.abs(sumH(twelve) - sumH(six))).toBeLessThan(0.05);
    // Untagged, every facet joint is a corner and the total grows with the drawing's resolution.
    expect(sumH(bow(12, false)) - sumH(twelve)).toBeGreaterThan(1);
  });
});

describe('B4 conservatory on the bungalow south wall (3.60 × 3.00, dwarf wall to 0.72)', () => {
  const conservatory = { centre: 5.94, width: 3.6, depth: 3.0, wallHeight: 2.4, dwarfWallHeight: 0.72, roofGlazingFraction: 0.8 };

  it('non-separated, dual roof: junctions follow the opaque frame', () => {
    const rows = bungalowBundle('conservatory', {
      ...conservatory, roof: 'dual', roofPitch: 25, conservatoryType: 'non-separated',
    }, 'Window 1 1');
    expectSchedule(rows, {
      E5: 42.4, E11: 6, E13: 3.98, E14: 32.8, E16: 6 * 2.4, E17: 2 * 2.4, R1: 6, R4: 3, R8: 3.98,
    });
    const glazing = rows.filter((r) => r.openingName.startsWith('Conservatory'));
    expect(lengths(glazing, { openings: true })).toMatchObject({ E3: 9.6, E4: 2 * 1.68 });
    expect(of(glazing, 'E1')).toEqual([]);
    expect(of(rows, 'R2').concat(of(rows, 'R3'), of(rows, 'R11'))).toEqual([]);
  });

  it('non-separated, lean-to', () => {
    const rows = bungalowBundle('conservatory', {
      ...conservatory, wallHeight: 2.2, dwarfWallHeight: 0.66, roof: 'lean-to', roofPitch: 15, conservatoryType: 'non-separated',
    }, 'Window 1 1');
    const glazing = rows.filter((r) => r.openingName.startsWith('Conservatory'));
    expect(of(glazing, 'E1')).toEqual([]);
    expect(lengths(glazing, { openings: true }).E3).toBeCloseTo(9.6, 1);
    expect(lengths(glazing, { openings: true }).E4).toBeCloseTo(2 * 1.54, 1);
    // The side walls rise to the roof at the host (3.00 m), so they meet the 2.40 m host over 2.40.
    expect(lengths(rows)).toMatchObject({ E5: 42.4, E11: 3.6, E13: 6.22, E14: 32.8, E17: 2 * 2.4, R1: 3.6, R8: 3.6 });
    expect(of(rows, 'E16').filter((r) => r.parentElementForTb?.startsWith('Conservatory')).map((r) => r.suggestedLengthM)).toEqual([2.2, 2.2]);
  });

  it('separated: the host wall keeps its junctions and the conservatory takes none', () => {
    const rows = bungalowBundle('conservatory', {
      ...conservatory, roof: 'dual', roofPitch: 25, conservatoryType: 'separated',
    }, 'Window 1 1');
    expectSchedule(rows, { ...BUNGALOW_FLOOR, E14: 36.4, ...FOUR_CORNERS });
  });
});

describe('B5 extension (8 × 6 two-storey plus a 4 × 3 single-storey rear extension)', () => {
  it('corners follow each storey; the extension roof runs into the wall above it', () => {
    const rows = fixture('l_rear_extension.csv');
    expectSchedule(rows, { E5: 34, E6: 24, E10: 16, E12: 12, E14: 10, E16: 23.85, E17: 2.65, E24: 4 });
    expect(of(rows, 'E16').map((r) => r.suggestedLengthM).sort()).toEqual([2.65, 2.65, 2.65, 5.3, 5.3, 5.3]);
  });
});

describe('B6 floors', () => {
  it('semi: P1 at ψ/2', () => {
    const rows = fixture('semi.csv');
    expect(lengths(rows)).toMatchObject({ E5: 22, E6: 22, P1: 6, P2: 6 });
    expect(of(rows, 'P1')[0]!.psi).toBeCloseTo(0.16, 3);
  });

  it('overhang: E20 under the walls on the exposed floor, E21 at the wall head under it', () => {
    // The roof strip over the overhang meets the main roof at one level: one deck, edged all round.
    expectSchedule(fixture('overhang.csv'), { E5: 28, E6: 20, E14: 30, E16: 8 * 2.65, E20: 10, E21: 8 });
  });

  it('room over a garage: E20 round the floor over the garage, drawn as an area', () => {
    const rows = fixture('room_over_garage.csv');
    expect(lengths(rows).E20).toBeCloseTo(14, 1);
  });

  it('heated basement', () => {
    const rows = fixture('heated_basement.csv');
    expect(lengths(rows)).toMatchObject({ E22: 28, E16: 4 * 7.8 });
    expect(lengths(of(rows, 'E6').filter((r) => r.coordinates[0]!.z === 0)).E6).toBeCloseTo(28, 1);
  });
});

describe('B7 party walls', () => {
  it('semi: shared junctions at ψ/2', () => {
    const rows = fixture('semi.csv');
    expect(lengths(rows)).toMatchObject({ E18: 4 * 2.7, P1: 6, P2: 6, P4: 6 });
    expect(of(rows, 'E18').every((r) => Math.abs(r.psi - 0.12) < 1e-9)).toBe(true);
    expect(of(rows, 'P4')[0]!.psi).toBeCloseTo(0.24, 3);
  });

  it('stepped party wall', () => {
    const rows = fixture('semi_partial_party.csv');
    expect(lengths(rows)).toMatchObject({ P1: 4, E5: 24, E18: 4 * 2.7 });
    expect(of(rows, 'P1')[0]!.psi).toBeCloseTo(0.16, 3);
    expect(of(rows, 'E16').filter((r) => r.coordinates[0]!.x === 8 && r.coordinates[0]!.y === 6).map((r) => r.suggestedLengthM)).toEqual([2.7]);
  });
});

describe('D2 shared junctions take ψ/N', () => {
  it('a party wall meeting a party floor is shared three ways', () => {
    const party = { id: 'pw', type: 'BuildingElementPartyWall' } as Element;
    const partyFloor = {
      id: 'pf', type: 'BuildingElementAdjacentConditionedSpace', pitch: 0,
      coordinates: [{ x: 0, y: 0, z: 1 }, { x: 1, y: 0, z: 1 }, { x: 1, y: 1, z: 1 }],
      extra_json: { _vulcan_ui_party_element: true },
    } as unknown as Element;
    const internalFloor = { ...partyFloor, id: 'if', extra_json: {} } as Element;
    const byId = { pw: party, pf: partyFloor, if: internalFloor } as Record<string, Element>;
    const row = (hosts: [string, string]) => ({ openingId: hosts[1], hostElementIds: hosts });
    expect(sharedDwellingCountForPartyProposal(row(['pw', 'if']), byId)).toBe(2);
    expect(sharedDwellingCountForPartyProposal(row(['pw', 'pf']), byId)).toBe(3);
    // The element editor reads the same N from a saved row's links.
    const saved = (b: string) => ({ _vulcan_ui_tb_adjacent_element_id: 'pw', thermal_bridge_source: { host_wall_id: 'pw', host_wall_b_id: b } });
    expect(getPApportionedLinearPsiForEditor('P7', null, byId, saved('pf'))).toBeCloseTo(psiTable37ForCode('P7') / 3, 9);
    expect(getPApportionedLinearPsiForEditor('P1', null, byId, saved('if'))).toBeCloseTo(0.16, 9);
  });
});

describe('B8 corners', () => {
  it('a 45° chamfer: both 135° corners count', () => {
    expect(of(fixture('semi_chamfer.csv'), 'E16').map((r) => r.suggestedLengthM)).toEqual([5.4, 5.4, 5.4]);
  });
});

describe('totals', () => {
  it('the non-separated conservatory adds its frame schedule, not a steel lintel round its eaves', () => {
    const base = sumH(schedule(readFileSync(BUNGALOW, 'utf-8')).filter((r) => r.openingName !== 'Window 1 1'));
    const rows = bungalowBundle('conservatory', {
      centre: 5.94, width: 3.6, depth: 3.0, wallHeight: 2.4, dwarfWallHeight: 0.72, roofGlazingFraction: 0.8,
      roof: 'dual', roofPitch: 25, conservatoryType: 'non-separated',
    }, 'Window 1 1');
    expect(sumH(rows) - base).toBeCloseTo(7.68, 1);
  });
});
