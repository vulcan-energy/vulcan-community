// @vitest-environment node
// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Detach changes who owns a roof, not the building: a storey's height is the same before, during and after it, in the
// editor and in HEM:EPC. The rooms are the real model WASM's (`rooms_in_roof`); the editor's own tests take a stand-in
// that reads no Use (`fakeRoomsInRoof.ts`).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

import { convertOpenedCsv, epcSchemaText } from '../convert';
import { EPC_TARGET_BUNDLE_ID, savedCsvRulesForProfile } from '../profiles';
import { loadModelWasm, modelWasmAvailable } from '../wasm';
import type { Element } from '../../../../packages/geometry-editor/src/geometry/types';
import { validateElementCore } from '../../../../packages/geometry-editor/src/geometry/validation/validateElement';
import { registerModelRules } from '../../../../packages/geometry-editor/src/lib/modelRules';
import { getElementEffectiveArea } from '../../../../packages/geometry-editor/src/lib/elementArea';
import { detachPart, getHemieBundle, ROOF_USE_KEY } from '../../../../packages/geometry-editor/src/lib/hemieBundles';
import { savedCsvOnOpen } from '../../../../packages/geometry-editor/src/lib/savedCsvOnOpen';
import { drawRoofPart, fittedRoofAnchors, type RoofParameters } from '../../../../packages/geometry-editor/src/lib/roofPart';
import { calculateSuggestedVentilationHeight } from '../../../../packages/geometry-editor/src/lib/zoneDerivation';
import { drawRoomPlan, randomRoomPlans, type RoomPlan } from '../../../../packages/geometry-editor/src/lib/__tests__/support/roomPlans';
import { createGeometryStore } from '../../../../packages/geometry-editor/src/stores/geometryStore';
import { unavailableGeometrySchemaPort } from '../../../../packages/geometry-editor-host/src/schemaPort';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const EPC_DEFAULTS = readFileSync(`${root}data/defaults/defaults_template_epc.json`, 'utf8');
// The bungalow's settings (an existing building on HEM:EPC), with its own drawing taken out.
const SETTINGS = readFileSync(`${root}apps/cli/src/__tests__/fixtures/epc_existing_building.csv`, 'utf8')
  .replace(/^(Metadata.*\n)/, `$1TargetBundleId,${EPC_TARGET_BUNDLE_ID}\nHEMIE_construction_sheltered_wall,"{""wall_construction_type"":""cavity""}"\n`)
  // Its living room of 50 m² is larger than some storeys drawn here.
  .replace(',TRUE,50,28.89,', ',TRUE,20,58.89,');
const EXISTING = { ...unavailableGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) } as never;
type Store = ReturnType<typeof createGeometryStore>;
type Slope = Element & { pitch?: number; height?: number; base_height?: number; is_unheated_pitched_roof?: boolean };
const all = (store: Store) => Object.values(store.getState().elementsById) as Slope[];
const named = (store: Store, name: string) => all(store).find((e) => e.name === name)!;

let wasm: Awaited<ReturnType<typeof loadModelWasm>>;

const opened = (csv: string): Store => {
  const store = createGeometryStore({ schemaPort: EXISTING });
  store.getState().loadFromCSV(csv);
  return store;
};
const blank = (): Store => {
  const store = opened(SETTINGS);
  // The home keeps its systems, so that a plan drawn on it can run.
  store.getState().removeElements(all(store).filter((e) => (e.coordinates?.length ?? 0) > 1 || e.type.startsWith('BuildingElement') || e.type === 'Vents').map((e) => e.id));
  return store;
};
const saved = (store: Store) => store.getState().generateCSV({ allowUnresolvedMigration: true });
const drawn = (plan: RoomPlan): Store => {
  const store = blank();
  if (!drawRoomPlan(store, plan)) throw new Error('not drawn');
  return store;
};
const detachRoofs = (store: Store) => {
  for (const { id } of fittedRoofAnchors(all(store))) detachPart(store, store.getState().elementsById[id]!);
};
const toMillimetre = (value: unknown): unknown => JSON.parse(JSON.stringify(value), (_, v: unknown) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v));
/** Where each element stands and its area, by name. */
const stands = (store: Store) => Object.fromEntries(all(store).map((e) => [e.name, JSON.stringify(toMillimetre({ height: e.height ?? 0, base: e.base_height, pitch: e.pitch,
  area: getElementEffectiveArea(e, store.getState().elementsById, store.getState().floors), face: e.extra_json?.geometry_face }))]));
/** The zone's floor area, volume and rest of dwelling, worked out from the drawing. */
const space = (store: Store) => {
  const { floorArea, volume, restofdwelling_area: rest } = store.getState().zones[0]!;
  return { floorArea, volume, rest };
};
/** The height from the lowest floor to the top of the heated space. */
const heated = (store: Store) => calculateSuggestedVentilationHeight(all(store), store.getState().floors, { offset: store.getState().globalOrientationOffset });
/** Each value of `after` that is more than 0.1% from `before`: the walls and slopes are saved to the centimetre. */
const apart = (before: ReturnType<typeof space>, after: ReturnType<typeof space>) =>
  (Object.keys(before) as Array<keyof typeof before>).filter((key) => Math.abs((after[key] ?? 0) - (before[key] ?? 0)) > 0.001 * Math.abs(before[key] ?? 0)).map((key) => `${key} ${before[key]} > ${after[key]}`);
/**
 * As `apart`, for a detached vaulted ceiling, whose space goes up to its slopes as drawn: with the 0.25 m floor zone under an upper
 * storey, and within 1% for a slope cut so that its first corners are not along its foot, which a roof part's volume takes as its foot.
 */
const vaultApart = (before: ReturnType<typeof space>, after: ReturnType<typeof space>, { tall, main: [long, wide] }: RoomPlan) => {
  const zone = after.volume! - before.volume!;
  const most = (tall ? 0.25 * long * wide : 0) + 0.01 * before.volume!;
  return [...apart({ ...before, volume: 0 }, { ...after, volume: 0 }), ...(zone > -0.001 * before.volume! && zone < most ? [] : [`volume ${before.volume} > ${after.volume}`])];
};
const heights = (store: Store) => Object.fromEntries(all(store).filter((e) => /^[WU]\d/.test(e.name)).map((e) => [e.name, toMillimetre(e.height)]));

/** What the converter says of the model as saved: its HEM:EPC refusals, whether the input can run, and each storey's height by building part. */
const converted = (csv: string) => {
  const response = convertOpenedCsv(wasm, csv, 'epc', epcSchemaText, EPC_DEFAULTS);
  const found = response.validation?.errors ?? [];
  const errors = found.filter((e) => e.code.startsWith('E_EPC_HEMIE'));
  return { runs: found.length === 0, errors: errors.map((e) => e.message),
    /** The element and field each refusal is on: the editor shows it there. */
    at: errors.map((e) => (e as unknown as { path: string }).path.split('/').slice(4).join('/')),
    ceilings: JSON.stringify('json' in response ? response.json : null).match(/"ceiling_height":[\d.]+/g) ?? [] };
};

const PLAN: RoomPlan = { main: [10, 6], parts: [], mainEnd: 'gable', bearing: 0, bay: false };
const roomAt = (kneeWallHeight: number): RoomPlan['room'] => ({ roomWalls: 'common', kneeWallHeight, maxCeilingHeight: Math.max(2.3, kneeWallHeight + 0.2) });
const slopes = (store: Store) => all(store).filter((e) => e.type === 'BuildingElementOpaque' && e.coordinates.length > 2 && !e.is_unheated_pitched_roof);

describe.skipIf(!modelWasmAvailable())('a roof detached', () => {
  beforeAll(async () => {
    wasm = await loadModelWasm();
    registerModelRules(wasm as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh.');
  });

  it('leaves each wall and roof plane, each storey height and each refusal as it was on random plans, and through save and open', () => {
    const wrong: string[] = [];
    const seen = { read: 0, converted: 0, tall: 0, over: 0, vaulted: 0, bay: 0, high: 0 };
    for (const plan of randomRoomPlans(160)) {
      const store = blank();
      if (!drawRoomPlan(store, plan)) continue;
      // The upper storey's floor, which the plan leaves out: without it the storey below is open to a detached vaulted ceiling.
      if (plan.tall && plan.use) store.getState().addElements([{ name: 'F2 floor', type: 'BuildingElementAdjacentConditionedSpace', zoneId: store.getState().zones[0]!.id, pitch: 180, area: plan.main[0] * plan.main[1],
        coordinates: all(store).filter((e) => /^U\d/.test(e.name)).map((e) => e.coordinates[0]!) }] as never);
      const [before, was, room] = [stands(store), converted(saved(store)), space(store)];
      seen.read += 1;
      if (was.runs && was.ceilings.length) {
        seen.converted += 1;
        seen.tall += +!!plan.tall;
        seen.over += +!!plan.over;
        seen.vaulted += +!!plan.use;
        seen.bay += +plan.bay;
        seen.high += +((plan.room?.kneeWallHeight ?? 0) > 1.8);
      }
      // Another part's roof over the room goes with the roof part (`detachHemieBundle`).
      const over = all(store).filter((e) => getHemieBundle(e)?.run_on === 'loft').map((e) => e.name);
      detachRoofs(store);
      const [after, csv] = [stands(store), saved(store)];
      const [now, again] = [converted(csv), opened(csv)];
      const moved = Object.keys(before).filter((name) => (over.includes(name) ? name in after : before[name] !== after[name]));
      const differ = [
        ...moved, ...(JSON.stringify(heights(again)) === JSON.stringify(heights(store)) ? [] : ['the model opened again']),
        ...(JSON.stringify(was.ceilings) === JSON.stringify(now.ceilings) ? [] : [`${was.ceilings.join()} > ${now.ceilings.join()} ${now.errors.join(' ')}`]),
        ...[space(store), space(again)].flatMap((now) => (plan.use ? vaultApart(room, now, plan) : apart(room, now))),
        ...(was.runs && !now.runs ? ['the input can no longer run'] : []),
      ];
      if (differ.length) wrong.push(`${JSON.stringify(plan)}: ${differ.join(', ')}`);
    }
    expect(wrong).toEqual([]);
    expect(seen.read).toBeGreaterThan(50);
    for (const [kind, count] of Object.entries(seen)) expect(count, kind).toBeGreaterThan(1);
  }, 240_000);

  it('keeps the Use on its heated slopes, and on no other element', () => {
    for (const [plan, use] of [[{ ...PLAN, room: roomAt(1) }, 'room'], [{ ...PLAN, use: 'vaulted' }, 'vaulted']] as Array<[RoomPlan, string]>) {
      const store = drawn(plan);
      detachRoofs(store);
      expect(all(store).filter((e) => e.extra_json?.[ROOF_USE_KEY]).map((e) => e.id).sort()).toEqual(slopes(store).map((e) => e.id).sort());
      expect(new Set(slopes(store).map((e) => e.extra_json?.[ROOF_USE_KEY]))).toEqual(new Set([use]));
      expect(slopes(opened(saved(store))).map((e) => e.extra_json?.[ROOF_USE_KEY])).toEqual(slopes(store).map(() => use));
    }
  });

  const detached = (plan: RoomPlan): Store => {
    const store = drawn(plan);
    detachRoofs(store);
    return store;
  };
  const update = (store: Store, name: string, changes: object) => store.getState().updateElement(named(store, name).id, changes as Partial<Element>);
  const refusals = (store: Store) => converted(saved(store)).errors;

  it('a vaulted ceiling stays one: no storey wall gains a floor zone, and the converter finds no room', () => {
    const store = drawn({ ...PLAN, use: 'vaulted' });
    const [before, top] = [heights(store), heated(store)];
    // Its ridge is over the walls, so the height is the vault's, before Detach and after it.
    expect(top).toBeGreaterThan(Math.max(...all(store).filter((e) => e.type === 'BuildingElementOpaque' && e.coordinates.length === 2 && !getHemieBundle(e)).map((e) => e.height!)) + 1);
    detachRoofs(store);
    expect(heights(store)).toEqual(before);
    expect(heated(store)).toBeCloseTo(top, 1);
    expect(refusals(store)).toEqual([]);
  });

  it('a detached room keeps its floor and volume, asks for no floor, and a floor drawn in it is the room\'s', () => {
    const plans: Record<string, RoomPlan> = {
      'over the whole storey': { ...PLAN, room: roomAt(1) },
      'over a part of the storey, a cold loft beside it': { ...PLAN, room: { ...roomAt(1)!, roomLength: 6 } },
      'between set-in walls': { ...PLAN, room: { roomWalls: 'set-in', kneeWallHeight: 1.2, maxCeilingHeight: 2.3, roomWidth: 4.5 } },
      'over one wing of an L': { ...PLAN, parts: [{ side: 'N', from: 0, width: 4, depth: 4, turned: 0, end: 'gable' }], wing: 0, room: roomAt(1) },
      'under a hipped roof': { ...PLAN, mainEnd: 'eaves', room: roomAt(1) },
      'one of two roofs': { ...PLAN, tall: true, over: { roomLength: 5, kneeWallHeight: 1 }, parts: [{ side: 'E', from: 0, width: 4, depth: 4, turned: 0, end: 'eaves' }], room: roomAt(1) },
    };
    for (const [name, plan] of Object.entries(plans)) {
      const store = drawn(plan);
      const asked = () => {
        const { elementsById, zones } = store.getState();
        return all(store).flatMap((e) => validateElementCore(e, { schemaPort: EXISTING, elementsById, zones }).issues.map((i) => i.message)).filter((m) => m.includes('on F2') && m.includes('that no floor covers'));
      };
      const [fitted, before, top] = [space(store), asked(), heated(store)];
      detachRoofs(store);
      expect(heated(store), name).toBeCloseTo(top, 1);
      expect(apart(fitted, space(store)), name).toEqual([]);
      expect(asked(), name).toEqual(before);
      if (name !== 'over the whole storey') continue;
      const corners = [[0, 0], [10, 0], [10, 6], [0, 6]].map(([x, y]) => ({ x, y, z: 1 }));
      store.getState().addElements([{ name: 'Room floor', type: 'BuildingElementAdjacentConditionedSpace', zoneId: store.getState().zones[0]!.id, pitch: 180, area: 60, coordinates: corners }] as never);
      expect(apart(fitted, space(store))).toEqual([]);
    }
  });

  it('a detached room with one knee wall higher than the other holds the volume under its slopes', () => {
    // 10 x 6 m, a flat ceiling at 2.3 m between slopes from 1 m; then one side starts at 1.5 m, to the same ceiling.
    const store = detached({ ...PLAN, room: roomAt(1) });
    const before = space(store).volume!;
    const slope = named(store, 'Roof 1 W0 slope');
    const run = Math.max(...slope.coordinates.map((q) => q.y)) - Math.min(...slope.coordinates.map((q) => q.y));
    update(store, 'Roof 1 W0 knee wall', { height: 1.5 });
    update(store, slope.name, { base_height: slope.base_height! + 0.5, pitch: (Math.atan(0.8 / run) * 180) / Math.PI });
    expect(space(store).volume! - before).toBeCloseTo((10 * run * 0.5) / 2, 0);
    expect(space(store).floorArea).toBeCloseTo(120, 1);
  });

  it('a detached room with a dormer keeps its floor and volume', () => {
    const store = opened(readFileSync(`${root}packages/geometry-editor/src/geometry/__fixtures__/roofs/bungalow_rir_dormer.csv`, 'utf8'));
    expect(all(store).some((e) => e.extra_json?.dormer_bundle)).toBe(true);
    const before = space(store);
    detachRoofs(store);
    expect(all(store).some((e) => e.extra_json?.[ROOF_USE_KEY] === 'room')).toBe(true);
    expect(apart(before, space(store))).toEqual([]);
  });

  it('a floor area that the assessor types stays through Detach', () => {
    const store = drawn({ ...PLAN, use: 'vaulted' });
    store.getState().updateZone(store.getState().zones[0]!.id, { floorArea: 77, _floorAreaUserOverride: true } as never);
    const before = space(store);
    detachRoofs(store);
    // The 17 m2 over the 60 drawn are of a floor in the space under the slopes, 60 x 4, so they add none.
    expect([before.floorArea, space(store).floorArea, space(store).volume]).toEqual([77, 77, 240]);
  });

  it('a mean height that the assessor types stays, with the drawing\'s beside it, under a fitted roof and a detached one', () => {
    const store = drawn({ ...PLAN, use: 'vaulted' });
    const zone = () => store.getState().zones[0]!;
    // 60 m2 to a mean height of 4 m: the 2.5 m storey and half the 3 m rise of the slopes.
    expect(zone()).toMatchObject({ height: 4, volume: 240, _derivedHeight: 4 });
    const top = heated(store);
    store.getState().updateZone(zone().id, { height: 3, _heightUserOverride: true });
    for (const step of [() => {}, () => detachRoofs(store)]) {
      step();
      expect(zone()).toMatchObject({ height: 3, volume: 180, _derivedHeight: 4 });
      expect(opened(saved(store)).getState().zones[0]).toMatchObject({ height: 3, volume: 180, _derivedHeight: 4, _heightUserOverride: true });
      // The ventilation zone height is the drawing's: the top of the space, not its mean height.
      expect(heated(store)).toBeCloseTo(top, 1);
    }
    store.getState().updateZone(zone().id, { height: 4, _heightUserOverride: false });
    expect(zone()).toMatchObject({ height: 4, volume: 240 });
  });

  it('a file from an earlier Vulcan with the storeys\' height lists no change of it, and one with a typed height keeps its volume as a mean height', () => {
    const csv = saved(drawn({ ...PLAN, use: 'vaulted' })).replace(/^VulcanWriter,\d+/m, 'VulcanWriter,29');
    const lines = (file: string) => { const store = createGeometryStore({ schemaPort: unavailableGeometrySchemaPort as never }); return { zone: () => store.getState().zones[0]!, said: store.getState().loadFromCSV(file).notices.join('\n').split('\n').filter((line) => /^\W*Zone 1 /.test(line)) }; };
    const row = (volume: number, height: number) => csv.replace(/^(Zone 1,Zone),[^,]*,([^,]*),[^,]*/m, `$1,${volume},$2,${height}`);
    const old = lines(row(240, 2.5));
    expect(old.said).toEqual([]);
    expect(old.zone()).toMatchObject({ height: 4, volume: 240 });
    // The storeys typed at 3 m: 60 x 3 and the vault's 90 went to HEM. That is a mean height of 4.5 m.
    for (const file of [row(270, 3).replace(/^ProvenanceMarkersVersion,.*\n/m, ''), row(270, 3).replace(/^(VulcanWriter,29.*\n)/m, '$1_height_user_override,Zone 1,,,,,,,,,,,,,\n')]) {
      const typed = lines(file);
      expect(typed.said).toEqual([expect.stringContaining('Zone 1 height changed from 3 to 4.5, because it is now the mean height of the zone, with the space under the roof')]);
      expect(typed.zone()).toMatchObject({ height: 4.5, volume: 270, _derivedHeight: 4, _heightUserOverride: true });
      const run = savedCsvOnOpen(file, savedCsvRulesForProfile('fhs'));
      expect(run.zones).toEqual([expect.stringContaining('Zone 1 height: the file says 3 m and the run uses 4.5 m')]);
      expect(run.csv).toMatch(/^Zone 1,Zone,270,60,4\.5/m);
      // Its own result holds the mean height already.
      expect(savedCsvOnOpen(run.csv, savedCsvRulesForProfile('fhs'))).toMatchObject({ csv: run.csv, zones: [] });
    }
  });

  it('a wall drawn on the room\'s floor beside it moves no height, whatever the wall is', () => {
    const store = detached({ ...PLAN, parts: [{ side: 'N', from: 0, width: 4, depth: 4, turned: 0, end: 'gable' }], tall: true, room: roomAt(1.9) });
    const before = heights(store);
    const wall = named(store, 'U0');
    store.getState().addElements([{ ...wall, id: undefined, name: 'New wall', height: 2.4, coordinates: [{ x: 14, y: 0, z: 1 }, { x: 18, y: 0, z: 1 }] }] as never);
    expect(heights(store)).toEqual(before);
  });

  // Lowered 0.5 m, a slope crosses the level top of the storey wall under each end: that wall does not hold it.
  // The last two stand on a storey wall, beside the higher top of a wall of their own.
  const wing = (from: number, width: number, depth: number, side: 'E' | 'S', end: 'gable' | 'eaves') => ({ side, from, width, depth, turned: 0, end });
  it.each([
    { ...PLAN, room: roomAt(1) }, { ...PLAN, use: 'vaulted' }, { ...PLAN, mainEnd: 'eaves', use: 'vaulted' }, { ...PLAN, mainEnd: 'eaves', room: roomAt(1) },
    { ...PLAN, main: [10.43, 4.99], mainEnd: 'eaves', parts: [wing(0.16, 4.42, 3.07, 'E', 'gable'), wing(0.84, 8.39, 2.76, 'S', 'eaves')], use: 'vaulted' },
    { ...PLAN, main: [9.78, 6.03], mainEnd: 'eaves', parts: [wing(0.79, 4.76, 3.23, 'E', 'gable'), wing(0.39, 9.08, 4.45, 'S', 'eaves')], use: 'vaulted' },
  ] as RoomPlan[])('slopes raised or lowered off their walls are refused, and the heights the messages name put them back: plan %#', (plan) => {
    for (const [by, side] of [[0.12, 'above'], [-0.12, 'below'], [-0.5, 'below'], [-0.9, 'below']] as const) {
      for (const count of [1, 2]) {
        const store = detached(plan);
        const before = converted(saved(store));
        expect(before.runs).toBe(true);
        const moved = slopes(store).slice(0, count);
        for (const slope of moved) update(store, slope.name, { base_height: slope.base_height! + by });
        const { errors, at } = converted(saved(store));
        const messages = errors.filter((m) => m.startsWith("Roof slope '"));
        expect(messages).toHaveLength(count);
        expect(at).toEqual(expect.arrayContaining(moved.map((slope) => `${slope.name}/base_height`)));
        for (const message of messages) {
          const [, name, off, base] = /^Roof slope '(.+)' is ([\d.]+) m (?:above|below) the top of '.+'\. Set the slope's base height to ([\d.]+) m\.$/.exec(message)!;
          expect(message).toContain(` ${side} `);
          expect(Number(off)).toBeCloseTo(Math.abs(by));
          update(store, name!, { base_height: Number(base) });
        }
        expect(converted(saved(store))).toEqual(before);
      }
    }
  });

  it('a room left with a knee wall on one side is refused, and each fix the message names clears it', () => {
    const plan: RoomPlan = { ...PLAN, room: roomAt(1) };
    const left = () => {
      const store = detached(plan);
      const wall = named(store, 'Roof 1 W0 knee wall');
      store.getState().removeElement(wall.id);
      return { store, wall };
    };
    const { store, wall } = left();
    expect(refusals(store)).toEqual(["HEM:EPC takes knee walls on both sides of a room in the roof or on neither, and this room has 'Roof 1 W2 knee wall' on one side only. Draw a knee wall on the other side. If the building has no wall there, remove 'Roof 1 W2 knee wall' and set the base height of the roof slopes to the top of the storey wall below."]);
    store.getState().addElements([{ ...wall, id: undefined, name: 'New knee wall' }] as never);
    expect(converted(saved(store)).runs).toBe(true);
    const { store: other } = left();
    other.getState().removeElement(named(other, 'Roof 1 W2 knee wall').id);
    for (const slope of slopes(other)) update(other, slope.name, { base_height: named(other, 'W0').height! });
    expect(converted(saved(other)).runs).toBe(true);
  });

  it('an extension beside a house with a short room in its loft converts as it did, and each height stays', () => {
    const extension: RoomPlan['parts'] = [{ side: 'E', from: 0, width: 4, depth: 4, turned: 0, end: 'eaves' }];
    const over = { roomLength: 5, kneeWallHeight: 1 };
    for (const plan of [{ use: 'vaulted' }, { room: roomAt(1) }] as Array<Partial<RoomPlan>>) {
      const store = drawn({ ...PLAN, tall: true, over, parts: extension, ...plan });
      const [before, was] = [stands(store), converted(saved(store))];
      // HEM:EPC takes no room here whose end at the house has no gable: the refusal stays too.
      expect(was.runs).toBe(plan.use === 'vaulted');
      const own = fittedRoofAnchors(all(store)).filter((e) => e.coordinates[0]!.z === 1);
      expect(own).toHaveLength(1);
      detachPart(store, own[0]!);
      expect(stands(store)).toEqual(before);
      expect(converted(saved(store))).toEqual(was);
    }
  });

  it('Unheated pitched roof set to Yes and then to No leaves each slope its Use', () => {
    for (const [plan, use] of [[{ ...PLAN, room: roomAt(1) }, 'room'], [{ ...PLAN, use: 'vaulted' }, 'vaulted']] as Array<[RoomPlan, string]>) {
      const store = detached(plan);
      const before = heights(store);
      const names = slopes(store).map((e) => e.name);
      for (const yes of [true, false]) for (const name of names) update(store, name, { is_unheated_pitched_roof: yes });
      expect(names.map((name) => named(store, name).extra_json?.[ROOF_USE_KEY])).toEqual(names.map(() => use));
      expect(heights(store)).toEqual(before);
    }
  });

  it('a room\'s slopes with no wall under them are refused, and Unheated pitched roof set to Yes makes them a loft\'s', () => {
    const store = detached({ ...PLAN, room: roomAt(1) });
    store.getState().removeElements(all(store).filter((e) => e.coordinates.length === 2 && e.coordinates[0]!.z === 1).map((e) => e.id));
    const names = slopes(store).map((e) => e.name).sort();
    const { errors, at } = converted(saved(store));
    const [message] = errors.filter((m) => m.includes('no wall of a room is under'));
    expect(message).toBe(`${names.map((n) => `'${n}'`).join(', ')} are the roof of a room in the roof, but no wall of a room is under them. Set Unheated pitched roof to Yes on ${names.map((n) => `'${n}'`).join(', ')}.`);
    expect(names.map((name) => `${name}/is_unheated_pitched_roof`)).toContain(at[errors.indexOf(message!)]);
    for (const name of names) update(store, name, { is_unheated_pitched_roof: true });
    expect(refusals(store)).toEqual([]);
  });

  it('a deleted gable moves no height, as on the fitted roof', () => {
    const store = detached({ ...PLAN, room: roomAt(1) });
    const before = heights(store);
    store.getState().removeElement(all(store).find((e) => / gable$/.test(e.name))!.id);
    expect(heights(store)).toEqual(before);
  });

  it('slopes of a room and of a vaulted ceiling over one storey are refused, and one fitted roof in their place converts', () => {
    const store = detached({ ...PLAN, room: roomAt(1) });
    const [slope] = slopes(store);
    update(store, slope!.name, { extra_json: { ...slope!.extra_json, [ROOF_USE_KEY]: 'vaulted' } });
    const [message] = refusals(store).filter((m) => m.endsWith(', then fit one roof over the storey.'));
    // As the user does it: delete each element the fix names, then fit.
    const gone = [...message!.split(' Delete ')[1]!.matchAll(/'([^']+)'/g)].map((m) => named(store, m[1]!).id);
    expect(gone).toHaveLength(slopes(store).length + 4);
    store.getState().removeElements(gone);
    const fit = drawRoofPart(store.getState(), { level: 0, at: { x: 5, y: 3 }, use: 'room', edges: { W1: 'gable', W3: 'gable' }, ...roomAt(1) } as RoofParameters);
    expect(fit).not.toHaveProperty('problem');
    expect(refusals(store)).toEqual([]);
  });

  it('a house copied, mirrored or turned after Detach keeps each height', () => {
    const plan: RoomPlan = { ...PLAN, parts: [{ side: 'N', from: 0, width: 4, depth: 4, turned: 0, end: 'gable' }], room: roomAt(1.9) };
    const before = heights(detached(plan));
    const mirrored = detached(plan);
    mirrored.getState().mirrorSelectedElements(all(mirrored).map((e) => e.id), 'left-right');
    expect(heights(opened(saved(mirrored)))).toEqual(before);
    const copied = detached(plan);
    const [ids, count] = [all(copied).map((e) => e.id), slopes(copied).length];
    copied.getState().moveSelectedElements(ids, 40, 0);
    copied.getState().duplicateElements(ids);
    expect(slopes(copied).filter((e) => e.extra_json?.[ROOF_USE_KEY] === 'room')).toHaveLength(2 * count);
    copied.getState().removeElements(ids);
    expect(Object.values(heights(opened(saved(copied)))).sort()).toEqual(Object.values(before).sort());
  });

  it('no part of a roof is told to come down to a ceiling or to its walls: slopes, a half-hip, and a rooflight up the roof', () => {
    const plans: Array<[string, Partial<RoomPlan>]> = [['room', { room: roomAt(1) }], ['room, half-hipped', { room: { ...roomAt(1)!, halfHipHeight: 1.2 } }], ['vault', { use: 'vaulted' }],
      ['vault, half-hipped', { use: 'vaulted', room: { halfHipHeight: 1.2 } }], ['loft, half-hipped', { use: 'loft', room: { halfHipHeight: 1.2 } }]];
    for (const [name, extra] of plans) {
      for (const byHand of [false, true]) {
        const store = detached({ ...PLAN, ...extra });
        // As drawn by hand: no slope keeps the Use that Detach gives it.
        if (byHand) for (const e of slopes(store)) { const { [ROOF_USE_KEY]: _use, ...rest } = e.extra_json!; update(store, e.name, { extra_json: rest }); }
        const planes = all(store).filter((e) => / slope$/.test(e.name));
        const slope = planes[0] as Element & { height: number; base_height: number; pitch: number; orientation360: number };
        const starts = new Set(planes.map((e) => e.base_height));
        expect(starts.size, name).toBe(name.endsWith('half-hipped') ? 2 : 1);
        const [x, y] = (['x', 'y'] as const).map((axis) => slope.coordinates.reduce((sum, c) => sum + c[axis], 0) / slope.coordinates.length) as [number, number];
        const at = (dx: number, dy: number) => ({ x: x + dx, y: y + dy, z: slope.coordinates[0]!.z });
        store.getState().addElements([{ type: 'BuildingElementTransparent', name: 'Rooflight', zoneId: slope.zoneId, parent_element: slope.name, width: 0.4, height: 0.4, area: 0.16,
          pitch: slope.pitch, orientation360: slope.orientation360, base_height: Math.round((slope.base_height + slope.height * Math.sin((slope.pitch * Math.PI) / 180) * 0.8) * 100) / 100,
          coordinates: [at(-0.2, -0.1), at(0.2, -0.1), at(0.2, 0.1), at(-0.2, 0.1)] }] as never);
        expect(all(store).some((e) => e.name === 'Rooflight')).toBe(true);
        const said = all(store).flatMap((e) => store.getState().validateElement(e, store.getState().elementsById).warnings.map((w) => w.message))
          .filter((message) => /ceiling of its storey|above its walls/.test(message));
        expect(said, name).toEqual([]);
      }
    }
  });

  it('a hip end raised on its own still sits above its walls', () => {
    const store = detached({ ...PLAN, use: 'loft', room: { halfHipHeight: 1.2 } });
    const hip = all(store).filter((e) => / slope$/.test(e.name)).reduce((a, b) => (a.base_height! > b.base_height! ? a : b));
    const said = () => store.getState().validateElement(store.getState().elementsById[hip.id]!, store.getState().elementsById).warnings.map((w) => w.message).filter((m) => /above its walls/.test(m));
    expect(said()).toEqual([]);
    store.getState().updateElement(hip.id, { base_height: hip.base_height! + 1 } as Partial<Element>);
    expect(said()).toHaveLength(1);
  });
});
