// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// An outside wall with one floor on both sides of it (`outsideWallsInFloors`): the run stops, as HEM gets a wrong floor
// area, or a heat loss through a wall inside the home. Each fix the message names is done here as the user does it, and
// the fault is then gone with no other in its place. A home drawn right has no such error.

import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../../geometry-editor-host/src/editorServicePorts';
import { emptyGeometryInspectorContributions } from '../../../../../geometry-editor-host/src/inspectorContributions';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../../geometry-editor-host/src/workspaceResourcePort';
import { shortFix } from '../../../components/canvas/elementsZonesPanelModel';
import { ElementCreator } from '../../../components/ElementCreator';
import { registerFakeFabricPresets } from '../../../lib/__tests__/fakeFabricPresets';
import { buildDormerBundleDraft } from '../../../lib/dormerGeometry';
import { canonicalGeometrySchemaPort } from '../../../lib/geometrySchemaPort';
import { bayOpeningInHost, bayWindowsAtPlacement, drawHemieBundle, getHemieBundle, splitWallAt } from '../../../lib/hemieBundles';
import { createGeometryStore, GeometryStoreProvider } from '../../../stores/geometryStore';
import type { BuildingElementOpaque, Element, ElementType } from '../../types';

registerFakeFabricPresets();

type P = [number, number];
type Spec = Record<string, unknown> & { name: string; type: ElementType; coordinates: Array<{ x: number; y: number; z: number }> };
type Store = ReturnType<typeof createGeometryStore>;

const at = (points: P[], z: number) => points.map(([x, y]) => ({ x, y, z }));
const rect = (x0: number, y0: number, x1: number, y1: number): P[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const wall = (name: string, a: P, b: P, z = 0, more: Record<string, unknown> = {}): Spec => ({
  name, type: 'BuildingElementOpaque', pitch: 90, height: 2.5, base_height: 2.5 * z, width: Math.hypot(b[0] - a[0], b[1] - a[1]), coordinates: at([a, b], z), ...more,
});
const walls = (prefix: string, plan: P[], z = 0, more: Record<string, unknown> = {}) =>
  plan.map((a, i) => wall(`${prefix}${i}`, a, plan[(i + 1) % plan.length]!, z, more));
const ground = (name: string, plan: P[]): Spec => ({ name, type: 'BuildingElementGround', floor_type: 'Slab_no_edge_insulation', pitch: 180, coordinates: at(plan, 0) });
const upper = (name: string, plan: P[], z = 1): Spec => ({ name, type: 'BuildingElementAdjacentConditionedSpace', pitch: 180, coordinates: at(plan, z) });

const UNHEATED = { type: 'BuildingElementAdjacentUnconditionedSpace_Simple' };
const PARTY = { type: 'BuildingElementPartyWall' };
const INTERNAL = { type: 'BuildingElementAdjacentConditionedSpace' };

/** The plan turned by `degrees` and rounded to the centimetre, as a plan turned to north is saved. */
const turned = (specs: Spec[], degrees: number): Spec[] => {
  const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  const cm = (v: number) => Math.round(v * 100) / 100;
  return specs.map((e) => ({ ...e, ...(typeof e.orientation360 === 'number' ? { orientation360: (e.orientation360 - degrees + 360) % 360 } : {}), coordinates: e.coordinates.map(({ x, y, z }) => ({ x: cm(x * c - y * s), y: cm(x * s + y * c), z })) }));
};
const drawn = (specs: Spec[]): Store => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.getState().addZone({ name: 'Zone 1' } as never);
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements(specs.map((e) => ({ ...e, zoneId })) as never);
  return store;
};
const all = (store: Store) => Object.values(store.getState().elementsById) as Element[];
const named = (store: Store, name: string) => all(store).find((e) => e.name === name)!;
/** The errors about where elements are drawn (the values the drawing does not give, such as a U-value, are not this check's). */
const placed = (store: Store) => all(store).flatMap((e) => store.getState().validateElement(e).issues
  .filter((issue) => issue.fieldKey === 'coordinates').map((issue) => issue.message.replace(`${e.name} (${e.type}): `, '')));
const faults = (specs: Spec[]) => placed(drawn(specs));
const garageWallWarnings = (store: Store) => store.getState().validateElement(named(store, 'Garage wall')).warnings.map((w) => w.message);
const setPlan = (store: Store, name: string, plan: P[]) => {
  const { id, coordinates } = named(store, name);
  store.getState().updateElement(id, { coordinates: at(plan, coordinates[0]!.z) } as Partial<Element>);
};
const remove = (store: Store, ...names: string[]) => names.forEach((name) => store.getState().removeElement(named(store, name).id));
/** Split wall, at a point on the wall. */
const split = (store: Store, name: string, [x, y]: P) => {
  const done = splitWallAt(store.getState() as never, named(store, name) as BuildingElementOpaque, { x, y });
  if ('problem' in done) throw new Error(done.problem);
};

const HOUSE = rect(0, 0, 10, 6);
/** The two parts of a 12 × 12 m floor round a courtyard of 4 × 4 m in its middle. */
const YARD_WEST: P[] = [[0, 0], [12, 0], [12, 4], [4, 4], [4, 12], [0, 12]];
const YARD_EAST: P[] = [[12, 4], [12, 12], [4, 12], [4, 8], [8, 8], [8, 4]];
const house = () => [...walls('House ', HOUSE), ground('Ground', HOUSE)];
/** An attic drawn by hand: knee walls `s` in from the eaves, and gables along the whole house. */
const attic = (s: number, floor: P[] = HOUSE, z = 1) => [
  wall('Knee S', [0, s], [10, s], z, { height: s }), wall('Knee N', [10, 6 - s], [0, 6 - s], z, { height: s }),
  wall('Gable W', [0, 6], [0, 0], z), wall('Gable E', [10, 0], [10, 6], z), upper('Attic', floor, z),
];
/** The slope at 45 degrees over the south half of the house, from its eaves at the attic's floor, and a dormer drawn by hand in it: its flat roof meets the slope 2.3 m in. */
const slope = (): Spec => ({ name: 'Slope', type: 'BuildingElementOpaque', pitch: 45, is_unheated_pitched_roof: false, base_height: 2.5, height: 3 * Math.SQRT2, width: 10, orientation360: 180, coordinates: at(rect(0, 0, 10, 3), 1) });
const cheek = (name: string, a: P, b: P, bottom: Array<{ t: number; h: number }>) => wall(name, a, b, 1, { height: 1.15, extra_json: { geometry_face: { kind: 'profiled-line-face', top_profile: [{ t: 0, h: 2.3 }, { t: 1, h: 2.3 }], bottom_profile: bottom } } });
/** The two heated slopes at 45 degrees over the house, their lower edges `s` in from its walls and as high as the slope is there. */
const slopesOver = (s: number): Spec[] => [slope(), { ...slope(), name: 'Slope N', orientation360: 0 }].map((e, i) => ({ ...e, base_height: 2.5 + s, height: (3 - s) * Math.SQRT2, coordinates: at(i ? [[10, 6 - s], [0, 6 - s], [0, 3], [10, 3]] : rect(0, s, 10, 3), 1) }));
/** The attic's gables between knee walls `s` in from the eaves, up to the ridge. */
const gablesOver = (s: number) => [wall('Gable W', [0, 6 - s], [0, s], 1), wall('Gable E', [10, s], [10, 6 - s], 1)].map((e) => ({ ...e, height: (s + 3) / 2, extra_json: { geometry_face: { kind: 'profiled-line-face', top_profile: [{ t: 0, h: s }, { t: 0.5, h: 3 }, { t: 1, h: s }], bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] } } }));
/** A garage 3 m wide in the east of the house: the house's walls stop at it. */
const besideGarage = () => [wall('Front', [0, 0], [7, 0]), wall('Garage wall', [7, 0], [7, 6]), wall('Rear', [7, 6], [0, 6]), wall('Side', [0, 6], [0, 0])];

/** A 4 m kitchen on the south wall of the house, and the floor of both in one. */
const kitchenWalls = () => [wall('Kitchen S', [3, -4], [7, -4]), wall('Kitchen E', [7, -4], [7, 0]), wall('Kitchen W', [3, 0], [3, -4])];
const WITH_KITCHEN: P[] = [[0, 0], [3, 0], [3, -4], [7, -4], [7, 0], [10, 0], [10, 6], [0, 6]];

/** The one message, on the floor: `names` as it lists the walls. */
const SAID = (names: string) => (names.includes(' and ')
  ? `The floor is on both sides of outside walls. Move the floor's edges to ${names}, or delete the parts of the walls that are inside the home.`
  : `The floor is on both sides of an outside wall. Move the floor's edge to ${names}, or delete the part of the wall that is inside the home.`);
const isCrossed = (message: string) => message.startsWith('The floor is on both sides of');

describe('one floor on both sides of an outside wall', () => {
  it('stops the run for a floor drawn across a garage, until its edge moves to the wall', () => {
    const store = drawn([...besideGarage(), ground('Ground', HOUSE)]);
    expect(placed(store)).toEqual([SAID("'Garage wall'")]);
    expect(store.getState().zones[0]!.floorArea).toBe(60);
    // One message for the fault: no second one about the corners past the wall, before the fix or after it.
    const corners = () => store.getState().validateElement(named(store, 'Ground')).warnings.filter((w) => w.message.includes('corners do not meet'));
    expect(corners()).toEqual([]);
    setPlan(store, 'Ground', rect(0, 0, 7, 6));
    expect(placed(store)).toEqual([]);
    expect(corners()).toEqual([]);
    expect(store.getState().zones[0]!.floorArea).toBe(42);
    store.getState().undo();
    expect(placed(store)).toEqual([SAID("'Garage wall'")]);
    store.getState().redo();
    expect(placed(store)).toEqual([]);
  });

  it('leads to a garage with no walls of its own but the one to the home, or to a heated room', () => {
    const outer = [wall('Garage S', [7, 0], [10, 0]), wall('Garage E', [10, 0], [10, 6]), wall('Garage N', [10, 6], [7, 6])];
    const store = drawn([...besideGarage(), ...outer, ground('Ground', HOUSE)]);
    expect(placed(store)).toEqual([SAID("'Garage wall'")]);
    setPlan(store, 'Ground', rect(0, 0, 7, 6));
    expect(placed(store)).toEqual([expect.stringMatching(/enclose 18\.0 m² that no floor covers\. Draw a Ground floor there, like the floor beside it, or another kind of floor if something else is below\. Or move the walls to the edges of the floors\.$/)]);
    remove(store, 'Garage S', 'Garage E', 'Garage N');
    expect(placed(store)).toEqual([]);
    expect(store.getState().zones[0]!.floorArea).toBe(42);

    const heated = drawn([...besideGarage(), ...outer, ground('Ground', HOUSE)]);
    remove(heated, 'Garage wall');
    expect(placed(heated)).toEqual([]);
    expect(heated.getState().zones[0]!.floorArea).toBe(60);
  });

  // 4 m of the house's 10 m wall are inside the home. The other 6 m are outside and stay (`floorAcrossWall.test.ts` of the CLI).
  it.each([0, 0.3, -0.25])('stops the run for one floor under a house and its kitchen, drawn %s m past the walls, until the part of the wall between them is deleted', (by) => {
    const floor: P[] = [[0 - by, 0 - by], [3 - by, 0 - by], [3 - by, -4 - by], [7 + by, -4 - by], [7 + by, 0 - by], [10 + by, 0 - by], [10 + by, 6 + by], [0 - by, 6 + by]];
    const store = drawn([...walls('House ', HOUSE), ...kitchenWalls(), ground('Ground', floor)]);
    expect(placed(store)).toEqual([SAID("'House 0'")]);
    split(store, 'House 0', [7, 0]);
    split(store, 'House 0', [3, 0]);
    remove(store, 'House 0 (3)');
    expect(placed(store)).toEqual([]);
    expect(named(store, 'House 0').coordinates.map(({ x }) => x)).toEqual([0, 3]);
    expect(named(store, 'House 0 (2)').coordinates.map(({ x }) => x)).toEqual([7, 10]);
  });

  it('stops the run for the ends of an old outside wall left beside a wide opening, until they are deleted', () => {
    const big = rect(0, -4, 10, 6);
    const store = drawn([...walls('House ', big), ground('Ground', big), wall('Old W', [0, 0], [3, 0]), wall('Old E', [7, 0], [10, 0])]);
    expect(placed(store)).toEqual([SAID("'Old W' and 'Old E'")]);
    remove(store, 'Old W', 'Old E');
    expect(placed(store)).toEqual([]);
    expect(store.getState().zones[0]!.floorArea).toBe(100);
  });

  it('names a party wall, an outside wall and a wall in the floor for a part in one message', () => {
    const store = drawn([...walls('House ', HOUSE), ...kitchenWalls(), ground('Ground', WITH_KITCHEN), wall('Party', [5, 0], [5, 6], 0, PARTY), wall('Stub', [8, 0], [8, 4])]);
    expect(placed(store)).toEqual([SAID("'House 0', 'Party' and 'Stub'")]);
    remove(store, 'Party', 'Stub');
    expect(placed(store)).toEqual([SAID("'House 0'")]);
  });

  it('counts a wall drawn twice, once for the house and once for the extension', () => {
    const store = drawn([...walls('House ', HOUSE), ...kitchenWalls(), wall('Kitchen N', [7, 0], [3, 0]), ground('Ground', WITH_KITCHEN)]);
    expect(placed(store)).toEqual([SAID("'House 0' and 'Kitchen N'")]);
  });

  it('stops the run for one floor over a courtyard, on each storey, until the floor is in parts round it', () => {
    const plan = (z: number) => [...walls(`Out${z} `, rect(0, 0, 12, 12), z), ...walls(`Yard${z} `, rect(4, 4, 8, 8), z)];
    const store = drawn([...plan(0), ground('Ground', rect(0, 0, 12, 12)), ...plan(1), upper('First floor', rect(0, 0, 12, 12))]);
    expect(placed(store)).toEqual([0, 1].map((z) => SAID(`'Yard${z} 0', 'Yard${z} 1', 'Yard${z} 2' and 'Yard${z} 3'`)));
    for (const [name, make] of [['Ground', ground], ['First floor', upper]] as const) {
      setPlan(store, name, YARD_WEST);
      store.getState().addElement({ ...make(`${name} east`, YARD_EAST), zoneId: store.getState().zones[0]!.id } as never);
    }
    expect(placed(store)).toEqual([]);
    expect(store.getState().zones[0]!.floorArea).toBe(256);
  });

  it('names both walls once for an attic floor drawn to the eaves behind two knee walls, until its edges move to the walls', () => {
    const store = drawn([...house(), ...attic(1.2)]);
    expect(placed(store)).toEqual([SAID("'Knee S' and 'Knee N'")]);
    // The same under the slope that rests on a knee wall: its top does not rise through it.
    expect(faults([...house(), slope(), ...attic(1.2)])).toEqual([SAID("'Knee S' and 'Knee N'")]);
    setPlan(store, 'Attic', rect(0, 1.2, 10, 4.8));
    expect(placed(store)).toEqual([]);
    expect(store.getState().zones[0]!.floorArea).toBe(96);
  });

  // Under slopes that go on to the eaves the heated roof ends at the walls too: with the floor alone moved, it would hold the loft behind them.
  it.each([0, 17])('leaves no notice once the floor and the heated roof end at the knee walls, or the walls are deleted (turned %s)', (degrees) => {
    for (const s of [0.5, 1.2, 1.9, 2.4]) {
      const wrong = turned([...house(), ...slopesOver(0), ...gablesOver(s), ...attic(s).filter((e) => !e.name.startsWith('Gable'))], degrees);
      const said = (store: Store) => all(store).flatMap((e) => { const { issues, warnings } = store.getState().validateElement(e); return [...issues, ...warnings].map(({ message }) => message); });
      const store = drawn(wrong);
      const before = said(store);
      expect(before.filter((message) => isCrossed(message.replace(/^.*?\): /, '')) || message.includes('heated roof'))).toEqual([expect.stringContaining(SAID("'Knee S' and 'Knee N'"))]);
      const right = Object.fromEntries(turned([upper('Attic', rect(0, s, 10, 6 - s)), ...slopesOver(s)], degrees).map((e) => [e.name, e]));
      for (const [name, { coordinates, base_height }] of Object.entries(right)) store.getState().updateElement(named(store, name).id, { coordinates, ...(base_height === undefined ? {} : { base_height }) } as Partial<Element>);
      expect(said(store).filter((message) => !before.includes(message)), `${s}`).toEqual([]);
      expect(placed(store)).toEqual([]);
      const open = drawn(wrong);
      remove(open, 'Knee S', 'Knee N');
      // As the same attic drawn with no knee walls: the ends of its gables then meet no other wall of the storey.
      expect(said(open).sort(), `${s}`).toEqual(said(drawn(wrong.filter((e) => !e.name.startsWith('Knee')))).sort());
      expect(placed(open)).toEqual([]);
    }
  });

  it.each([[0.05, false], [0.3, false], [1, true]])('a floor drawn %s m past one outside wall (named: %s)', (past, isNamed) => {
    for (const degrees of [0, 17]) expect(faults(turned([...house().slice(0, 4), ground('Ground', rect(0, 0, 10 + past, 6))], degrees))).toEqual(isNamed ? [SAID("'House 1'")] : []);
  });

  // A side of 0.5 m2 or more is a fault: a chimney breast or a riser is drawing slack.
  it('is quiet for less than 0.5 m² of floor past a wall, and names all or none of the walls 0.35 m in', () => {
    const breast = (deep: number): Spec[] => { const plan: P[] = [[0, 0], [4, 0], [4, deep], [5.2, deep], [5.2, 0], [10, 0], [10, 6], [0, 6]]; return [...walls('W ', plan), ground('Ground', HOUSE)]; };
    const riser = (wide: number) => [...house(), ...walls('Riser ', rect(4, 2, 4 + wide, 2 + wide))];
    for (const degrees of [0, 17]) {
      for (const specs of [breast(0.4), riser(0.5)]) expect(faults(turned(specs, degrees)), `${degrees}`).toEqual([]);
      expect(faults(turned(breast(0.6), degrees)), `${degrees}`).toEqual([SAID("'W 1', 'W 2' and 'W 3'")]);
      expect(faults(turned(riser(0.8), degrees)), `${degrees}`).toEqual([SAID("'Riser 0', 'Riser 1', 'Riser 2' and 'Riser 3'")]);
    }
    // The same distance past each wall: at the slack no wall is named, over it each one.
    const past = (by: number) => drawn([...walls('House ', HOUSE), ground('Ground', rect(-by, -by, 10 + by, 6 + by))]);
    expect(placed(past(0.35))).toEqual([]);
    const store = past(0.36);
    expect(placed(store)).toEqual([SAID("'House 0', 'House 1', 'House 2' and 'House 3'")]);
    setPlan(store, 'Ground', HOUSE);
    expect(placed(store)).toEqual([]);
  });

  it('names the walls round a garage in the corner of a floor', () => {
    const corner: P[] = [[0, 0], [7, 0], [7, 3], [10, 3], [10, 6], [0, 6]];
    const store = drawn([...walls('House ', corner), ground('Ground', HOUSE)]);
    expect(placed(store)).toEqual([SAID("'House 1' and 'House 2'")]);
    setPlan(store, 'Ground', corner);
    expect(placed(store)).toEqual([]);
  });

  it('counts a party wall and a wall to an unheated space as outside, and an Internal element as inside', () => {
    const between = (more: Record<string, unknown>) => faults([...besideGarage().map((w) => (w.name === 'Garage wall' ? { ...w, ...more } as Spec : w)), ground('Ground', HOUSE)]);
    expect(between(UNHEATED)).toEqual([SAID("'Garage wall'")]);
    expect(between(PARTY)).toEqual([SAID("'Garage wall'")]);
    expect(between(INTERNAL)).toEqual([]);
  });

  it('finds knee walls on a floor 0.1 to 0.3 m over the walls below it', () => {
    for (const up of [0.1, 0.3]) expect(faults([...house(), ...attic(1.2).map((e) => (e.name === 'Attic' ? e : { ...e, base_height: 2.5 + up }))])).toEqual([SAID("'Knee S' and 'Knee N'")]);
  });

  it('reads the floors of every zone, each against the walls of both', () => {
    const zoned = (specs: Spec[]) => {
      const store = drawn(specs);
      store.getState().addZone({ name: 'Zone 2' } as never);
      for (const name of ['East', 'Between']) store.getState().updateElement(named(store, name).id, { zoneId: store.getState().zones[1]!.id } as Partial<Element>);
      return placed(store).filter(isCrossed);
    };
    const between = wall('Between', [5, 0], [5, 6]);
    expect(zoned([...house().slice(0, 4), between, ground('West', rect(0, 0, 5, 6)), ground('East', rect(5, 0, 10, 6))])).toEqual([]);
    expect(zoned([...house().slice(0, 4), between, ground('West', rect(0, 0, 6, 6)), ground('East', rect(6, 0, 10, 6))])).toEqual([SAID("'Between'")]);
  });

  it('gives each floor its own message, on each storey', () => {
    const top = attic(1.2, HOUSE, 2);
    expect(faults([...besideGarage(), ground('Ground', HOUSE), ...walls('First ', HOUSE, 1), upper('First floor', HOUSE), ...top]))
      .toEqual([SAID("'Garage wall'"), SAID("'Knee S' and 'Knee N'")]);
    // Two floors one over the other on one storey: the wall cuts the large one only.
    expect(faults([...besideGarage(), ground('Ground', HOUSE), upper('Rug', rect(1, 1, 3, 3), 0)])).toEqual([SAID("'Garage wall'")]);
  });

  it('finds the fault at every bearing', () => {
    for (const degrees of [0, 7, 23, 45, 90, 133]) {
      expect(faults(turned([...besideGarage(), ground('Ground', HOUSE)], degrees)), `${degrees}`).toEqual([SAID("'Garage wall'")]);
      expect(faults(turned([...house(), ...attic(0.5)], degrees)), `${degrees}`).toEqual([SAID("'Knee S' and 'Knee N'")]);
      expect(faults(turned([...house(), ...attic(1.2, rect(0, 1.2, 10, 4.8))], degrees)), `${degrees}`).toEqual([]);
    }
  });

  it('opens a saved model that has the fault, with the error on its floor', () => {
    const csv = drawn([...besideGarage(), ground('Ground', HOUSE)]).getState().generateCSV({ allowUnresolvedMigration: true });
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    store.getState().loadFromCSV(csv);
    expect(placed(store)).toEqual([SAID("'Garage wall'")]);
  });

  it('shows the message on the floor, and its fix in the Elements list', () => {
    const store = drawn([...besideGarage(), ground('Ground', HOUSE)]);
    const floor = named(store, 'Ground');
    render(
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <ElementCreator selection={{ type: 'element', id: floor.id } as never} setSelection={vi.fn()} useCard={false} inspectorContributions={emptyGeometryInspectorContributions} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    expect(screen.getAllByText((text) => text.includes(SAID("'Garage wall'")))).toHaveLength(1);
    const issue = store.getState().validateElement(floor).issues.find((i) => i.fieldKey === 'coordinates')!;
    expect(shortFix(issue.message, floor)).toBe("Move the floor's edge to 'Garage wall', or delete the part of the wall that is inside the home");
  });
});

describe('a home drawn right has no such error', () => {
  const cases: Record<string, Spec[]> = {
    'a floor to the walls': house(),
    'a floor to the inner face, 0.3 m in': [...walls('House ', HOUSE), ground('Ground', rect(0.3, 0.3, 9.7, 5.7))],
    'a floor to the outer face, 0.3 m out': [...walls('House ', HOUSE), ground('Ground', rect(-0.3, -0.3, 10.3, 6.3))],
    'an L plan': [...walls('L ', [[0, 0], [10, 0], [10, 4], [4, 4], [4, 9], [0, 9]]), ground('Ground', [[0, 0], [10, 0], [10, 4], [4, 4], [4, 9], [0, 9]])],
    'a T plan in two floors': [wall('A', [0, 0], [10, 0]), wall('B', [10, 0], [10, 4]), wall('C1', [10, 4], [7, 4]), wall('C2', [3, 4], [0, 4]), wall('D', [0, 4], [0, 0]),
      wall('E', [7, 4], [7, 9]), wall('F', [7, 9], [3, 9]), wall('G', [3, 9], [3, 4]), ground('Bar', rect(0, 0, 10, 4)), ground('Stem', rect(3, 4, 7, 9))],
    'a courtyard, its floor in two parts round it': [...walls('Out ', rect(0, 0, 12, 12)), ...walls('Yard ', rect(4, 4, 8, 8)),
      ground('West', YARD_WEST), ground('East', YARD_EAST)],
    'a short return of a wall into the room': [...house(), wall('Nib', [5, 0], [5, 0.3])],
    'the floor of the house and of its extension, each to the wall between them': [...walls('House ', HOUSE), ...kitchenWalls(), ground('Ground', HOUSE), ground('Kitchen floor', rect(3, -4, 7, 0))],
    'the same, the kitchen floor drawn 0.05 m into the house': [...walls('House ', HOUSE), ...kitchenWalls(), ground('Ground', HOUSE), ground('Kitchen floor', rect(3, -4, 7, 0.05))],
    'two floors that meet at a party wall': [...house().slice(0, 4), wall('Between', [5, 0], [5, 6], 0, PARTY), ground('West', rect(0, 0, 5, 6)), ground('East', rect(5, 0, 10, 6))],
    'a step of 0.3 m in a wall, the floor straight over it': [wall('S', [0, 0], [5, 0]), wall('Step', [5, 0], [5, 0.3]), wall('S2', [5, 0.3], [10, 0.3]), wall('E', [10, 0.3], [10, 6]), wall('N', [10, 6], [0, 6]), wall('W', [0, 6], [0, 0]), ground('Ground', HOUSE)],
    'two wings that meet at a slant of 30 degrees': (() => { const plan: P[] = [[0, 0], [10, 0], [10, 4], [3, 4], [9.06, 7.5], [7.06, 10.96], [0, 6.89]]; return [...walls('V ', plan), ground('Ground', plan)]; })(),
    'two wings 0.2 m apart': (() => { const plan: P[] = [[0, 0], [10, 0], [10, 6], [5.1, 6], [5.1, 2], [4.9, 2], [4.9, 6], [0, 6]]; return [...walls('U ', plan), ground('Ground', plan)]; })(),
    'a flat round a stair core, its floor in two parts': [...walls('Out ', rect(0, 0, 12, 12)), ...walls('Core ', rect(4, 4, 8, 8), 0, UNHEATED), ground('West', YARD_WEST), ground('East', YARD_EAST)],
    'an open porch, a carport and a garden wall': [...house(), wall('Porch W', [2, 0], [2, -2]), wall('Porch E', [4, 0], [4, -2]), wall('Carport', [10, 0], [13, 0]), wall('Garden', [0, 9], [10, 9])],
    'a terrace between party walls': [wall('Front', [0, 0], [6, 0]), wall('Party E', [6, 0], [6, 8], 0, PARTY), wall('Rear', [6, 8], [0, 8]), wall('Party W', [0, 8], [0, 0], 0, PARTY), ground('Ground', rect(0, 0, 6, 8))],
    'an integral garage under a full first floor': [...besideGarage().map((w) => (w.name === 'Garage wall' ? { ...w, ...UNHEATED } as Spec : w)), ground('Ground', rect(0, 0, 7, 6)), ...walls('First ', HOUSE, 1), upper('First floor', rect(0, 0, 7, 6)),
      { name: 'Over garage', type: 'BuildingElementAdjacentUnconditionedSpace_Simple', pitch: 180, coordinates: at(rect(7, 0, 10, 6), 1) }],
    'a first floor past the ground floor walls': [...house(), ...walls('First ', rect(0, -1, 10, 6), 1), upper('First floor', HOUSE),
      { name: 'Overhang', type: 'BuildingElementOpaque', pitch: 180, base_height: 2.5, coordinates: at(rect(0, -1, 10, 0), 1) }],
    'a storey set in behind a balcony, with a storey over both': [...house(), ...walls('First ', rect(0, 1.5, 10, 6), 1), upper('First floor', rect(0, 1.5, 10, 6)), ...walls('Second ', HOUSE, 2), upper('Second floor', HOUSE, 2)],
    'a storey set in, the ground floor past it': [...house(), ...walls('First ', rect(2, 1, 8, 5), 1), upper('First floor', rect(2, 1, 8, 5))],
    'a basement under half the house': [...walls('Base ', rect(0, 0, 5, 6)), ground('Basement', rect(0, 0, 5, 6)), ...walls('Up ', HOUSE, 1), upper('Ground', HOUSE)],
    'a wall that ends at a corner of the floor': [...house(), wall('Garden', [10, 6], [14, 9]), wall('Along', [10, 0], [14, 0])],
    'an attic floor 0.3 m over the walls below, knee walls on it': [...house(), ...attic(1.2, rect(0, 1.2, 10, 4.8)).map((e) => (e.name === 'Attic' ? e : { ...e, base_height: 2.8 }))],
    'a dormer front that stands on the slope, beside a wall 5 m high': [...house().map((e) => (e.name === 'House 3' ? { ...e, height: 5 } : e)), slope(), wall('Gable W', [0, 6], [0, 0], 1), wall('Gable E', [10, 0], [10, 6], 1), wall('Dormer', [3, 1], [7, 1], 1, { base_height: 3.5, height: 1.1 }), upper('Attic', HOUSE)],
    'a split level, each half with its floor': [...walls('Low ', rect(0, 0, 5, 6)), ground('Low floor', rect(0, 0, 5, 6)),
      ...walls('High ', rect(5, 0, 10, 6), 0, { base_height: 1.25 }).filter((w) => w.name !== 'High 3'), ground('High floor', rect(5, 0, 10, 6))],
    'two zones with an Internal wall between them': [...house(), wall('Between', [5, 0], [5, 6], 0, INTERNAL)],
    'knee walls, the floor to them': [...house(), ...attic(1.2, rect(0, 1.2, 10, 4.8))],
    // The floor runs under a wall that starts above it: a dormer's front up the slope, a wall over a lower roof.
    'an attic floor to the eaves under a dormer front that starts above it': [...house(), wall('Gable W', [0, 6], [0, 0], 1), wall('Gable E', [10, 0], [10, 6], 1), wall('Dormer', [0, 1], [10, 1], 1, { base_height: 3.5 }), upper('Attic', HOUSE)],
    'the same, with no other wall on the storey': [...house(), slope(), wall('Dormer', [0, 1], [10, 1], 1, { base_height: 3.5 }), upper('Attic', HOUSE)],
    'a dormer in the line of the house wall, its cheeks shaped to the slope': [...house(), slope(), wall('Front', [3, 0], [7, 0], 1, { height: 2.3 }),
      cheek('Cheek W', [3, 2.3], [3, 0], [{ t: 0, h: 2.3 }, { t: 1, h: 0 }]), cheek('Cheek E', [7, 0], [7, 2.3], [{ t: 0, h: 0 }, { t: 1, h: 2.3 }]), wall('Gable W', [0, 6], [0, 0], 1), wall('Gable E', [10, 0], [10, 6], 1), upper('Attic', HOUSE)],
    'a clerestory wall over the middle of a bungalow': [...house(), wall('Clerestory', [0, 3], [10, 3], 0, { base_height: 2.5, height: 1 })],
  };
  it.each(Object.entries(cases))('%s', (_, specs) => {
    for (const degrees of [0, 17, 23]) expect(faults(turned(specs, degrees)), `${degrees}`).toEqual([]);
  });

  // The slopes meet at a ridge 3 m over the attic's floor. The dormer is x 3 to 7, y `y0` to where its roof meets the south slope.
  const heated = (name: string, plan: P[], pitch: number, base: number, orientation360 = 180): Spec => ({ name, type: 'BuildingElementOpaque', pitch, is_unheated_pitched_roof: false, base_height: base, height: 1, width: 1, orientation360, coordinates: at(plan, 1) });
  const around = (x0: number, y0: number, x1: number, y1: number, cut: boolean) => [
    ...(cut ? [heated('S west', rect(0, 0, x0, 3), 45, 2.5), heated('S east', rect(x1, 0, 10, 3), 45, 2.5), heated('S over', rect(x0, y1, x1, 3), 45, 2.5 + y1), ...(y0 > 0 ? [heated('S under', rect(x0, 0, x1, y0), 45, 2.5)] : [])] : [heated('S', rect(0, 0, 10, 3), 45, 2.5)]),
    heated('N', [[10, 6], [0, 6], [0, 3], [10, 3]], 45, 2.5, 0),
  ];
  const attics = () => [...house(), wall('Gable W', [0, 6], [0, 0], 1), wall('Gable E', [10, 0], [10, 6], 1), upper('Attic', HOUSE)];
  /** The dormer's walls drawn from the attic's floor, by hand: as high as its roof, or (`face`) with only the height over the slope typed. */
  const fromFloor = (y0: number, y1: number, face = false) => [wall('Front', [3, y0], [7, y0], 1, { height: face ? y1 - y0 : y1 }),
    wall('Cheek W', [3, y1], [3, y0], 1, { height: face ? (y1 - y0) / 2 : y1 }), wall('Cheek E', [7, y0], [7, y1], 1, { height: face ? (y1 - y0) / 2 : y1 })];
  /** The same walls with their base height where each meets the slope lowest. */
  const fromSlope = (y0: number, y1: number) => fromFloor(y0, y1).map((w) => ({ ...w, base_height: 2.5 + y0, height: y1 - y0 }));
  const shaped = (y0: number, y1: number) => [wall('Front', [3, y0], [7, y0], 1, { height: y1, extra_json: { geometry_face: { kind: 'profiled-line-face', top_profile: [{ t: 0, h: y1 }, { t: 1, h: y1 }], bottom_profile: [{ t: 0, h: y0 }, { t: 1, h: y0 }] } } }),
    ...[['Cheek W', [3, y1], [3, y0], y1, y0], ['Cheek E', [7, y0], [7, y1], y0, y1]].map(([name, a, b, h0, h1]) => ({ ...wall(name as string, a as P, b as P, 1, { height: (y1 - y0) / 2, extra_json: { geometry_face: { kind: 'profiled-line-face', top_profile: [{ t: 0, h: y1 }, { t: 1, h: y1 }], bottom_profile: [{ t: 0, h: h0 }, { t: 1, h: h1 }] } } }) }))];
  /** Each dormer's roof: flat, a gable with its ridge along y, a catslide of 20 degrees that meets the slope at y1. */
  const tops: Record<string, (y0: number, y1: number) => Spec[]> = {
    flat: (y0, y1) => [heated('D', rect(3, y0, 7, y1), 0, 2.5 + y1)],
    gabled: (y0, y1) => [heated('D west', [[3, y1], [3, y0], [5, y0], [5, 3]], 20, 2.5 + y1, 270), heated('D east', [[7, y0], [7, y1], [5, 3], [5, y0]], 20, 2.5 + y1, 90)],
    catslide: (y0, y1) => [heated('D', rect(3, y0, 7, y1), 20, 2.5 + y1 - (y1 - y0) * Math.tan(Math.PI / 9))],
    'not drawn': () => [],
  };
  const BEARINGS = [0, 17, 23, 90, 180, 200];
  const crossed = (specs: Spec[]) => faults(specs).filter(isCrossed);
  /** Each dormer up the slope, in the line of the house wall and near the ridge, the slope whole or in pieces round it. */
  const dormers = Object.entries(tops).flatMap(([top, roof]) => [[0.8, 2.1], [0, 2.1], [2.3, 2.9]].flatMap(([y0, y1]) => [false, true].map((cut) =>
    [`${top}, ${y0} m up, slope ${cut ? 'in pieces' : 'whole'}`, y0!, y1!, [...attics(), ...around(3, y0!, 7, y1!, cut), ...roof(y0!, y1!)]] as [string, number, number, Spec[]])));
  it.each(dormers)('a dormer drawn by hand on the slope: %s', (_, y0, y1, home) => {
    for (const degrees of BEARINGS) {
      expect(crossed(turned([...home, ...shaped(y0, y1)], degrees)), `bottom on roof at ${degrees}`).toEqual([]);
      if (y0 > 0) expect(crossed(turned([...home, ...fromSlope(y0, y1)], degrees)), `base height on the slope at ${degrees}`).toEqual([]);
    }
  });

  // Drawn from the floor, a dormer's walls run down under the slope inside the home. A roof that ends at them keeps the check quiet.
  it.each(dormers)('a dormer drawn from the floor stops the run where no roof ends at its walls: %s', (name, y0, y1, home) => {
    const names = y0 > 0 ? "'Front', 'Cheek W' and 'Cheek E'" : "'Cheek W' and 'Cheek E'";
    for (const degrees of BEARINGS) {
      expect(crossed(turned([...home, ...fromFloor(y0, y1)], degrees)), `${degrees}`).toEqual(name.startsWith('not drawn') && name.endsWith('whole') ? [SAID(names)] : []);
    }
  });

  it.each(['mono-pitch', 'gable-front', 'flat', 'hip'] as const)('a dormer from the tool, and the same with its part taken off: %s', (dormerType) => {
    for (const degrees of BEARINGS) for (const y of [0.05, 1, 1.8]) for (const detached of [false, true]) {
      const store = drawn(turned([...attics(), ...around(0, 0, 0, 0, false)], degrees));
      const [centre] = turned([{ name: '', type: 'BuildingElementOpaque', coordinates: at([[5, y]], 1) }], degrees)[0]!.coordinates;
      const draft = buildDormerBundleDraft({ host: named(store, 'S') as BuildingElementOpaque, dormerType, windowCenterPlanPoint: centre!, globalOrientationOffset: 0, floors: store.getState().floors })!;
      const walls = draft.members.filter((m) => m.updates.coordinates?.length === 2 && m.type === 'BuildingElementOpaque');
      expect(walls).toHaveLength(3);
      const extraOf = ({ dormer_bundle, ...rest }: Record<string, unknown>) => (detached ? rest : { dormer_bundle, ...rest });
      store.getState().addElements(draft.members.map((m) => ({ ...m.updates, name: m.name, type: m.type, zoneId: store.getState().zones[0]!.id, extra_json: extraOf(m.updates.extra_json as Record<string, unknown>) })) as never);
      expect(placed(store).filter(isCrossed), `${y} m up at ${degrees}`).toEqual([]);
    }
  });

  // The figures: `floorAcrossWall.test.ts` of the CLI, and the converter's `take_out_behind_roofs`.
  it('is quiet where a roof plane of the storey ends at the wall, and stops the other wrong homes', () => {
    const lean = (base: number) => heated('Lean', rect(3, -4, 7, 0), 20, base);
    const slopes = around(0, 0, 0, 0, false);
    const kitchen = [...walls('House ', HOUSE), ...kitchenWalls(), ground('Ground', WITH_KITCHEN)];
    const gable = { extra_json: { geometry_face: { kind: 'profiled-line-face', top_profile: [{ t: 0, h: 2.5 }, { t: 0.5, h: 5.5 }, { t: 1, h: 2.5 }], bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] } }, height: 4 };
    // A roof of a bungalow on its own storey: `drop` puts the attic's slopes on the ground storey.
    const drop = (specs: Spec[]) => specs.map((e) => ({ ...e, coordinates: e.coordinates.map((p) => ({ ...p, z: 0 })) }));
    const knees = SAID("'Knee S' and 'Knee N'");
    const homes: Array<[string, Spec[], string | null]> = [
      ...[0.5, 1.2, 1.9, 2.4].map((s): [string, Spec[], string] => [`knee walls ${s} m in`, [...house(), ...slopes, ...attic(s)], knees]),
      ['a dormer in a knee wall', [...house(), ...slopes, ...attic(1.2), heated('D', rect(3, 1.2, 7, 2.1), 0, 4.6)], knees],
      ['a kitchen under a lean-to that meets the wall at the eaves', [...kitchen, ...slopes, lean(2.5)], SAID("'House 0'")],
      ['a kitchen roof below the eaves', [...kitchen, ...drop([...slopes, lean(0.8)])], null],
      ['a kitchen lean-to above the eaves', [...kitchen, ...drop([...slopes, lean(3.2)])], null],
      ['a garage under the house roof', [...besideGarage(), ground('Ground', HOUSE), ...slopes], SAID("'Garage wall'")],
      // Known miss: the converter takes nothing out for a flat roof.
      ['a bungalow and a garage on its gable end', [...besideGarage().map((w) => (w.name === 'Garage wall' ? { ...w, ...gable } : w)), ground('Ground', HOUSE), ...drop([heated('S', rect(0, 0, 7, 3), 45, 2.5), heated('N', [[7, 6], [0, 6], [0, 3], [7, 3]], 45, 2.5, 0), heated('Garage roof', rect(7, 0, 10, 6), 0, 2.5)])], null],
      ['a wall under a valley', [...besideGarage(), ground('Ground', HOUSE), ...drop([heated('West', [[0, 6], [0, 0], [7, 0], [7, 6]], 20, 2.5, 270), heated('East', [[10, 0], [10, 6], [7, 6], [7, 0]], 20, 2.5, 90)])], null],
    ];
    for (const degrees of BEARINGS) for (const [name, specs, message] of homes) {
      expect(crossed(turned(specs, degrees)), `${name} at ${degrees}`).toEqual(message ? [message] : []);
    }
  });

  // A wall within 0.05 m of its storey's base stands there (`FLOOR_STACK_TOLERANCE_M`). A higher one has its own warning.
  it('counts a wall a little above the floor, and one of a storey drawn on a plinth', () => {
    const garage = (base: number, wallBase = base) => faults([...besideGarage().map((w) => ({ ...w, base_height: w.name === 'Garage wall' ? wallBase : base })), ground('Ground', HOUSE)]);
    expect(garage(0, 0.05)).toEqual([SAID("'Garage wall'")]);
    expect(garage(0.15)).toEqual([SAID("'Garage wall'")]);
    const step = drawn([...besideGarage().map((w) => (w.name === 'Garage wall' ? { ...w, base_height: 0.15 } : w)), ground('Ground', HOUSE)]);
    expect(placed(step)).toEqual([]);
    expect(garageWallWarnings(step)).toEqual([expect.stringContaining('base height')]);
  });

  // The wall is open where the bay is: split there, or, in a model saved before Vulcan split it, with the opening's
  // area taken out of a whole wall.
  it.each(['split', 'whole'])('one floor over a house and its bay, the bay\'s own floor deleted, the wall %s', (form) => {
    const store = drawn(house());
    const done = drawHemieBundle(store.getState(), 'bay', named(store, 'House 0') as BuildingElementOpaque, { centre: 5, openingWidth: 3, depth: 1, frontWidth: 3, ...bayWindowsAtPlacement('box') } as never);
    if ('problem' in done) throw new Error(done.problem);
    const role = (name: string) => all(store).find((e) => (getHemieBundle(e) as { role?: string } | null)?.role === name)!;
    store.getState().removeElement(role('floor').id);
    if (form === 'whole') {
      const [host, rest] = all(store).filter((e) => e.extra_json?.hemie_host_split).sort((p) => (p.name === 'House 0' ? -1 : 1));
      store.getState().removeElement(rest!.id);
      store.getState().updateElement(host!.id, { coordinates: at([[0, 0], [10, 0]], 0), extra_json: {} } as Partial<Element>);
      store.getState().updateElement(role('front-wall').id, { extra_json: { ...role('front-wall').extra_json, parent_netting_area: 7.5 } } as Partial<Element>);
    }
    setPlan(store, 'Ground', [[0, 0], [3.5, 0], [3.5, -1], [6.5, -1], [6.5, 0], [10, 0], [10, 6], [0, 6]]);
    expect(all(store).some((e) => bayOpeningInHost(e, all(store)))).toBe(form === 'whole');
    expect(placed(store).filter(isCrossed)).toEqual([]);
  });
});
