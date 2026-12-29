// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi } from 'vitest';
import polygonClipping from 'polygon-clipping';
import type { BuildingElementOpaque, BuildingElementTransparent, Element } from '../../geometry/types';
import { drawHemieBundle, getHemieBundle, getHemieBundleMembers, getHostSplit, hemieBundleParts } from '../hemieBundles';
import { deletionSet } from '../deletionSet';
import { roofToolMiss, roofToolStorey, roofToolTarget, slopeFacing, redrawFittedRoofsOnOpen, roomOverFromPoint, roomWingCheck, type RoomWingPick, type RedrawCause, __drawByRuleForTests, roomFloorFields, defaultRoomPosition, resetKneeToRoofHeight, roofKneeHeight, edgesAfterKindChange, roomGable, drawRoofPart, fitRoofPart, roofPartPreview, roomEndGables, handDrawnRoofOver, lowestStoreyPoint, roofBlankNotice, roofOutlineChanged, roofRefitOffered, roofFaultIssue, roofParameters, roomEavesWarning, roofRoom, roomSpan, sameRoof, outlineWallName, roofWings, roomOverChoices, wingWall, roofWingLabels, WHOLE_ROOF_LABEL, wallRuns, joinShort, partsOn, ROOM_FIELD_LABELS, selectPlacedRoof, roofShape, shapeEdges, turnedEdges, withRoofPartReasons, roofPartFit, wallStoreysChanged, type RoofParameters, ROOF_NOT_DRAWN } from '../roofPart';
import { resolveIssueTarget } from '../issueTarget';
import { roundToTwoDecimals } from '../../geometry/constants';
import { roofOutline, storeyOutline } from './drawnOutline';
import { isPointInPolygon2D } from '../pointInPolygon';
import { distToRing } from '../roofCutouts';
import { createGeometryStore } from '../../stores/geometryStore';
import { roofExtendsPastWalls, validateElementCore } from '../../geometry/validation/validateElement';
import { pointInsidePolygon, roofPartSpaces } from '../roofPartSpace';
import { calculatePolygonArea } from '../polygonSync';
import { ROOM_FLOOR_SPLIT_PROBLEM } from '../zoneDerivation';
import { buildGeometry3DPrimitives } from '../geometry3dMapper';
import { liftedRoofsOnOpen, restRoofOnWalls, withEffectiveStoreyHeights } from '../zoneDerivation';
import { compactElementMessage } from '../../geometry/validation/types';
import { fakeFabricPresetRules, registerFakeFabricPresets } from './fakeFabricPresets';
import { setFabricPresetRules } from '../fabricPreset';
import { failModelRules } from '../modelRules';
import { registerFakeModelRules } from './fakeModelRules';
import { expectModelRules } from '../windowOpenArea';
import { currentUndoToast, dismissUndoToast } from '../undoToast';
import { elementIssueActions } from '../elementIssueActions';
import { fitted as fittedSemi } from './fittedRoofFixtures';
import { setConverterFloorZoneSource } from '../converterFloorZone';
import { wallFaceProblem } from '../profileLineFace';
import { roomParameters, storeyOf, wallElements } from './support/roofRoomSweep';
import { deriveSlopedElementDimensions, hasSelfIntersectingPolygonEdges } from '../slopedElementDimensions';
import fhs from '../../../../../data/schemas/input_fhs.schema.json';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../geometrySchemaPort';
import { asOlderWriter } from './olderWriter';
import { OPEN_FIXES, withWriterRow } from '../../geometry/io/openFixes';
import { roofTopElevationAtPlanM } from '../roofTopElevationAtPlanM';
import { asSavedBefore20December } from './support/roomsSavedBefore20December';

/** The open's redraw of `cause` alone, on a file due every fix. */
const redrawOnly = (state: Parameters<typeof redrawFittedRoofsOnOpen>[0], cause: RedrawCause) => {
  const { zone: _zone, refused: _refused, ...out } = redrawFittedRoofsOnOpen(state, () => () => {}, (c) => c === cause, { uncut: true, zone: false, step: true });
  return out;
};

// The converter's floor zone: fitting a room in the roof keeps the ceiling height below it.
registerFakeFabricPresets();

let n = 0;
const wall = (name: string, a: [number, number], b: [number, number], level = 0, type: Element['type'] = 'BuildingElementOpaque') => ({
  id: `w${(n += 1)}`, name, type, zoneId: 'z', parent_element: null,
  coordinates: [{ x: a[0], y: a[1], z: level }, { x: b[0], y: b[1], z: level }],
  width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 2.5 * level,
}) as unknown as Element;

/** A semi, 8 × 5, its party wall on the west; a 3 cm jog in the front wall. */
const semi = (level = 0): Element[] => [
  wall('Front', [0, 0], [4, 0], level),
  wall('Front jog', [4, 0], [4, 0.03], level),
  wall('Front 2', [4, 0.03], [8, 0.03], level),
  wall('East', [8, 0.03], [8, 5], level),
  wall('Rear', [8, 5], [0, 5], level),
  wall('Party', [0, 5], [0, 0], level, 'BuildingElementPartyWall'),
];
const at = { x: 4, y: 2.5 };

describe("the Roof tool's storey", () => {
  // The house plan (8 × 5 m) with an extension on its east side, drawn on F1; every roof here sits on the floor above its storey.
  const lean = [wall('Lean W', [8, 1], [11, 1]), wall('Lean S', [11, 1], [11, 4]), wall('Lean E', [11, 4], [8, 4])];
  const plane = (name: string, [x1, y1]: [number, number], [x2, y2]: [number, number], z: number, pitch = 0) => ({ id: name, name, type: 'BuildingElementOpaque', zoneId: 'z',
    parent_element: null, pitch, orientation360: 180, base_height: 2.5 * z, area: (x2 - x1) * (y2 - y1),
    coordinates: [[x1, y1], [x2, y1], [x2, y2], [x1, y2]].map(([x, y]) => ({ x: x!, y: y!, z })) }) as unknown as Element;
  const flatOverLean = plane('Flat', [8, 1], [11, 4], 1);
  const byHand = (z: number) => [plane('Slope S', [0, 0], [8, 2.5], z, 35), plane('Slope N', [0, 2.5], [8, 5.03], z, 35)];
  const house = [...semi(0), ...semi(1)];
  const inLean = { x: 9.5, y: 2.5 };

  it.each<[string, Element[], number, number]>([
    ['a house, on its lower storey', house, 0, 1],
    ['a house, on its top storey', house, 1, 1],
    ['a house and an extension with no roof at all: the top storey first', [...house, ...lean], 0, 1],
    ['a flat roof on the extension, a bare house', [...house, ...lean, flatOverLean], 0, 1],
    ['the house roofed by hand, a bare extension', [...house, ...lean, ...byHand(2)], 1, 0],
    ['the same, already on the extension', [...house, ...lean, ...byHand(2)], 0, 0],
    ['three storeys under a flat roof, a bare extension', [...house, ...semi(2), ...lean, plane('Top', [0, 0], [8, 5.03], 3)], 2, 0],
    ['part of the house roofed: the click works on both storeys, so it stays', [...house, ...lean, plane('Slope S', [0, 0], [8, 2.5], 2, 35)], 0, 0],
    ['a bungalow seen on its roof floor, where the click works', semi(0), 1, 1],
    ['a bungalow seen two floors up', semi(0), 2, 0],
    ['every part roofed', [...house, ...lean, flatOverLean, ...byHand(2)], 0, 0],
    ['no walls', [], 2, 2],
  ])('%s', (_, elements, from, to) => {
    expect(roofToolStorey(elements, from)).toBe(to);
  });

  it('a click in no outline names the storey the roof there goes on, above or below, and none that has a roof there', () => {
    expect(roofToolTarget(house, 0, at)).toBeNull();
    expect(roofToolMiss(house, 0, at)).toBe('The roof here goes on F2. Set the floor to F2, then click here.');
    expect(roofToolMiss([...house, ...byHand(2)], 0, at)).toBe('F2 already has a roof here.');
    const tall = [...house, ...semi(2), ...lean];
    expect(roofToolTarget(tall, 2, inLean)).toBeNull();
    expect(roofToolMiss(tall, 2, inLean)).toBe('The roof here goes on F1. Set the floor to F1, then click here.');
    expect(roofToolMiss([...tall, flatOverLean], 2, inLean)).toBe('F1 already has a roof here.');
    expect(roofToolMiss(house, 0, { x: 40, y: 40 })).toBe('Click inside a storey outline: the roof is fitted to its walls.');
  });
});

describe('roof part', () => {
  it('opens a fitted roof an older editor saved in whole degrees, off its drawing by under 0.5°, with no orientation line', () => {
    // A north offset of 30.3° turns each slope 0.3° off a whole degree. The older editor saved every
    // bearing as a whole degree; the editor now keeps decimals, and the saved values stand.
    const num = (e: Element, key: string) => (e as unknown as Record<string, number>)[key]!;
    const store = createGeometryStore();
    store.setState({ globalOrientationOffset: 30.3 } as never);
    store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
    const zoneId = store.getState().zones[0].id;
    store.getState().addElements(semi().map((e) => ({ ...e, id: undefined, zoneId })) as never);
    const placed = drawRoofPart(store.getState(), { level: 0, at } as RoofParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    const first = createGeometryStore();
    first.getState().loadFromCSV(store.getState().generateCSV());
    const slopes = Object.values(first.getState().elementsById).filter((e) => e.type === 'BuildingElementOpaque' && num(e, 'pitch') > 0 && num(e, 'pitch') < 90);
    expect(slopes.length).toBeGreaterThan(0);
    expect(slopes.some((e) => !Number.isInteger(num(e, 'orientation360')))).toBe(true);
    first.setState((s) => ({ elementsById: Object.fromEntries(Object.entries(s.elementsById).map(([id, e]) => [id,
      typeof (e as { orientation360?: unknown }).orientation360 === 'number' ? { ...e, orientation360: Math.round(num(e, 'orientation360')) } as Element : e])) }));
    const { notices } = createGeometryStore().getState().loadFromCSV(first.getState().generateCSV());
    expect(notices.join('\n')).not.toMatch(/orientation/);
  });

  it('fits a semi hipped with a party gable, with no clicks', () => {
    const outline = storeyOutline(semi(), 0, at)!;
    expect(outline.edges.map((e) => [e.wall, e.fixed])).toEqual([
      ['Front', null], ['East', null], ['Rear', null], ['Party', 'party'],
    ]);
    expect(outline.eaves).toBe(2.5);
    const p: RoofParameters = { level: 0, at };
    expect(roofShape(outline, p)).toBe('hipped');
    const fit = fitRoofPart(outline, p);
    expect('faces' in fit && fit.faces).toHaveLength(3);
    // Turn is hidden: the party wall fixes the roof.
    expect(turnedEdges(outline, p)).toBeNull();
  });

  describe('a storey with walls at two heights', () => {
    // Front, Rear and Party at 2.5 m (18 m); East at 3 m (5 m).
    const mixed = () => semi().map((e) => (e.name === 'East' ? { ...e, height: 3 } as Element : e));
    const fitted = (elements: Element[]) => {
      const store = createGeometryStore();
      store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
      const zoneId = store.getState().zones[0].id;
      store.getState().addElements(elements.map((e) => ({ ...e, id: undefined, zoneId })) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at } as RoofParameters);
      if ('problem' in placed) throw new Error(placed.problem);
      return store;
    };
    const roofOf = (store: ReturnType<typeof createGeometryStore>) => Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof');
    const eavesOf = (store: ReturnType<typeof createGeometryStore>) => roofParameters(roofOf(store).find((m) => roofParameters(m))!)!.eaves;
    const byName = (store: ReturnType<typeof createGeometryStore>, name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!;
    const offEaves = (store: ReturnType<typeof createGeometryStore>, name: string) => (({ issues, warnings }) => [...issues, ...warnings])(validateElementCore(byName(store, name), { schemaPort: canonicalGeometrySchemaPort, elementsById: store.getState().elementsById }))
      .filter((w) => /eaves/.test(w.message)).map((w) => [w.fieldKey, compactElementMessage(w.message, byName(store, name))]);

    it('takes its eaves from the height most of the wall length reaches, not the tallest wall', () => {
      expect(storeyOutline(mixed(), 0, at)!.eaves).toBe(2.5);
      // A tie goes to the taller.
      expect(storeyOutline(semi().map((e) => (e.name === 'Front' || e.name === 'Front 2' || e.name === 'Rear' ? { ...e, height: 3 } as Element : e)), 0, at)!.eaves).toBe(3);
    });

    it('a wall off the eaves warns, with the height that meets them; the walls at the eaves do not', () => {
      const store = fitted(mixed());
      expect(eavesOf(store)).toBe(2.5);
      expect(offEaves(store, 'East')).toEqual([['height', 'This wall stands 0.5 m above the eaves of Roof 1. Set the wall height to 2.5 m.']]);
      expect(offEaves(store, 'Front')).toEqual([]);
      expect(offEaves(store, 'Party')).toEqual([]);
    });

    // The run counts the strip of a wall above the eaves as wall and as roof (owner, 21 Dec): an error with Use.
    it.each([['East', 2.6, 0.1], ['East', 2.75, 0.25], ['East', 3, 0.5], ['Front', 2.7, 0.2], ['Front', 3, 0.5]])(
      '%s raised to %s m, above the eaves of a fitted roof stops the run; its Use sets the wall to the eaves',
      (name, height, gap) => {
        const store = fittedSemi();
        store.getState().updateElement(byName(store, name).id, { height } as never);
        expect(eavesOf(store)).toBe(2.5);
        const shown = () => {
          const element = byName(store, name);
          const { issues, warnings } = validateElementCore(element, { schemaPort: canonicalGeometrySchemaPort, elementsById: store.getState().elementsById });
          return { element, issues: issues.filter((i) => /eaves/.test(i.message)), warnings: warnings.filter((w) => /eaves/.test(w.message)) };
        };
        const { element, issues, warnings } = shown();
        expect(warnings).toEqual([]);
        expect(issues.map((i) => [i.fieldKey, i.fix, compactElementMessage(i.message, element)]))
          .toEqual([['height', 'eaves_height', `This wall stands ${gap} m above the eaves of Roof 1. Set the wall height to 2.5 m.`]]);
        // The element editor's button for the message, as the user clicks it.
        const action = elementIssueActions(store, element, { issues, warnings }, false).get(compactElementMessage(issues[0]!.message, element))!;
        expect(action.label).toBe('Use 2.5 m');
        action.run();
        expect((byName(store, name) as BuildingElementOpaque).height).toBe(2.5);
        expect(eavesOf(store)).toBe(2.5);
        expect(shown().issues).toEqual([]);
        dismissUndoToast();
      },
    );

    it('a wall whose base is above the eaves stops the run with the base to set, and no height to use', () => {
      const store = fittedSemi();
      store.getState().updateElement(byName(store, 'East').id, { base_height: 2.6 } as never);
      const found = () => {
        const element = byName(store, 'East');
        const { issues, warnings } = validateElementCore(element, { schemaPort: canonicalGeometrySchemaPort, elementsById: store.getState().elementsById });
        return { element, issues, warnings, eaves: [...issues, ...warnings].filter((i) => /eaves/.test(i.message)) };
      };
      const { element, issues, warnings, eaves } = found();
      expect(eaves.map((i) => [i.fieldKey, i.fix, compactElementMessage(i.message, element)]))
        .toEqual([['base_height', undefined, 'The base of this wall is above the eaves of Roof 1. Set the base below 2.5 m.']]);
      expect(issues).toContain(eaves[0]);
      expect([...elementIssueActions(store, element, { issues, warnings }, false).keys()]).not.toContain(compactElementMessage(eaves[0]!.message, element));
      // The fix the message names, as the user types it: the base back to the floor.
      store.getState().updateElement(byName(store, 'East').id, { base_height: 0 } as never);
      expect(found().eaves).toEqual([]);
      expect(eavesOf(store)).toBe(2.5);
    });

    it('walls raised that the roof follows take no eaves issue', () => {
      const store = fittedSemi();
      store.getState().updateElementsBulk(Object.fromEntries(['Front', 'East'].map((name) => [byName(store, name).id, { height: 2.7 }])) as never);
      expect(eavesOf(store)).toBe(2.7);
      for (const name of ['Front', 'East']) expect(offEaves(store, name)).toEqual([]);
      // A wall below the eaves still warns: the run goes on.
      const rear = byName(store, 'Rear');
      const { issues, warnings } = validateElementCore(rear, { schemaPort: canonicalGeometrySchemaPort, elementsById: store.getState().elementsById });
      expect(issues.filter((i) => /eaves/.test(i.message))).toEqual([]);
      expect(warnings.filter((w) => /eaves/.test(w.message)).map((w) => [w.fix, compactElementMessage(w.message, rear)]))
        .toEqual([[undefined, 'This wall stands 0.2 m below the eaves of Roof 1. Set the wall height to 2.7 m.']]);
    });

    it('a door is not a wall of the roof: it takes no eaves warning, and its height does not count in the eaves', () => {
      // Doors along most of Front and Rear, as a reopened model holds them (with a base height).
      const door = (host: string): Element => {
        const wall = semi().find((e) => e.name === host)!;
        return { ...wall, id: `${host} door`, name: `${host} door`, is_external_door: true, parent_element: host, base_height: 0, height: 2 } as Element;
      };
      const withDoors = [...semi(), door('Rear'), door('East'), door('Front')];
      expect(storeyOutline(withDoors, 0, at)!.eaves).toBe(2.5);
      expect(storeyOutline(withDoors, 0, at)!.edges.map((e) => e.wall)).toEqual(storeyOutline(semi(), 0, at)!.edges.map((e) => e.wall));
      const store = fitted(withDoors);
      expect(eavesOf(store)).toBe(2.5);
      expect(offEaves(store, 'East door')).toEqual([]);
    });

    it('a roof the eaves fix could not fit again keeps its saved planes: the edge-kind fix after it does not redraw it', () => {
      // As an earlier version left it: fitted with gable ends while every wall stood at 3 m, then East made a
      // party wall with the edges kept, and every wall but Front lowered to 2.5 m.
      const old = fitted(semi().map((e) => ({ ...e, height: 3 }) as Element));
      const anchorOf = (store: ReturnType<typeof createGeometryStore>) => roofOf(store).find((m) => roofParameters(m))!;
      const picked = roofPartFit(Object.values(old.getState().elementsById), roofParameters(anchorOf(old))!, old.getState());
      if (!('fit' in picked)) throw new Error(picked.problem);
      const gabled = drawRoofPart(old.getState(), { ...roofParameters(anchorOf(old))!, edges: shapeEdges(picked.outline, picked.fit, 'gable') }, anchorOf(old));
      if ('problem' in gabled) throw new Error(gabled.problem);
      const named = Object.keys(roofParameters(anchorOf(old))!.edges ?? {});
      expect(named).toContain('East');
      old.getState().writeAs('derived', () => old.getState().updateElement(byName(old, 'East').id, { type: 'BuildingElementPartyWall' } as never));
      old.setState((s) => ({ elementsById: Object.fromEntries(Object.entries(s.elementsById).map(([id, e]) => [id,
        e.coordinates?.length === 2 && !getHemieBundle(e) && e.name !== 'Front' ? { ...e, height: 2.5 } as Element : e])) }));
      const planes = () => roofOf(old).map((m) => JSON.stringify(m.coordinates)).sort();
      const before = planes();
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
      const broken = { ...old.getState(), updateElementsBulk: () => { throw new TypeError('boom'); } };
      const eaves = redrawOnly(broken as never, 'tallestWallEavesOnOpen');
      quiet.mockRestore();
      expect(eaves.problems).toHaveLength(1);
      expect(eaves.problems[0]).toMatch(/^Vulcan could not fit Roof 1 again on the walls most of its outline stands on\. The roof keeps its saved planes\./);
      const kinds = redrawOnly(old.getState(), 'staleRoofEdgeKindsOnOpen');
      expect(kinds).toEqual({ drawn: [], updated: [], problems: [], removed: [], named: [], unhosted: [] });
      expect(planes()).toEqual(before);
      // Nothing of the roof changes: its saved edges stay, for Refit.
      expect(roofParameters(anchorOf(old))).toMatchObject({ eaves: 3, edges: { East: 'gable' } });
    });

    it('a roof an earlier version kept the gable edges of, and fitted to its tallest wall, is fitted again on open with both fixed', () => {
      // As an earlier version left it: fitted with gable ends while every wall stood at 3 m, then East made a
      // party wall with the edges kept, and every wall but Front lowered to 2.5 m.
      const old = fitted(semi().map((e) => ({ ...e, height: 3 }) as Element));
      const anchorOf = (store: ReturnType<typeof createGeometryStore>) => roofOf(store).find((m) => roofParameters(m))!;
      const picked = roofPartFit(Object.values(old.getState().elementsById), roofParameters(anchorOf(old))!, old.getState());
      if (!('fit' in picked)) throw new Error(picked.problem);
      const gabled = drawRoofPart(old.getState(), { ...roofParameters(anchorOf(old))!, edges: shapeEdges(picked.outline, picked.fit, 'gable') }, anchorOf(old));
      if ('problem' in gabled) throw new Error(gabled.problem);
      const named = Object.keys(roofParameters(anchorOf(old))!.edges ?? {});
      expect(named).toContain('East');
      old.getState().writeAs('derived', () => old.getState().updateElement(byName(old, 'East').id, { type: 'BuildingElementPartyWall' } as never));
      old.setState((s) => ({ elementsById: Object.fromEntries(Object.entries(s.elementsById).map(([id, e]) => [id,
        e.coordinates?.length === 2 && !getHemieBundle(e) && e.name !== 'Front' ? { ...e, height: 2.5 } as Element : e])) }));
      const opened = createGeometryStore();
      const { notices } = opened.getState().loadFromCSV(asOlderWriter(old.getState().generateCSV()));
      expect(eavesOf(opened)).toBe(2.5);
      expect(roofParameters(anchorOf(opened))!.edges).not.toHaveProperty('East');
      expect(roofRefitOffered(anchorOf(opened), Object.values(opened.getState().elementsById))).toBe(false);
      // Gable ends still, the east gable a party gable: the stale edge name changed nothing drawn, so one line, for the eaves.
      const now = roofPartFit(Object.values(opened.getState().elementsById), roofParameters(anchorOf(opened))!, opened.getState());
      if (!('fit' in now)) throw new Error(now.problem);
      expect(roofShape(now.outline, roofParameters(anchorOf(opened))!)).toBe('gable');
      expect(notices.join('\n').match(/Roof 1/g)).toHaveLength(1);
      expect(notices.join('\n')).toContain('Vulcan fitted Roof 1 again on the walls most of its outline stands on, at 2.5 m: an earlier version fitted it to its tallest wall, at 3 m.');
      expect(createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV()).notices.join('\n')).not.toMatch(/Roof 1/);
    });

    it('walls raised under a roof that no longer fits do not warn: Refit owns that case', () => {
      const store = fitted(semi());
      store.setState((s) => ({ elementsById: Object.fromEntries(Object.entries(s.elementsById).map(([id, e]) => [id,
        e.coordinates?.length === 2 && !getHemieBundle(e) ? { ...e, height: 2.7 } as Element : e])) }));
      expect(roofRefitOffered(roofOf(store).find((m) => roofParameters(m))!, Object.values(store.getState().elementsById))).toBe(true);
      for (const name of ['Front', 'East', 'Rear', 'Party']) expect(offEaves(store, name)).toEqual([]);
    });

    it('a roof an earlier version fitted to the tallest wall is fitted again on open, with the notice; this version\'s save opens with none', () => {
      // As an earlier version left it: fitted while every wall stood at 3 m, the eaves at the tallest wall.
      const old = fitted(semi().map((e) => ({ ...e, height: 3 }) as Element));
      expect(eavesOf(old)).toBe(3);
      old.setState((s) => ({ elementsById: Object.fromEntries(Object.entries(s.elementsById).map(([id, e]) => [id,
        e.coordinates?.length === 2 && !getHemieBundle(e) && e.name !== 'East' ? { ...e, height: 2.5 } as Element : e])) }));
      const opened = createGeometryStore();
      const { notices } = opened.getState().loadFromCSV(asOlderWriter(old.getState().generateCSV()));
      expect(eavesOf(opened)).toBe(2.5);
      expect(Math.min(...roofOf(opened).filter((m) => (m.coordinates?.length ?? 0) >= 3).map((m) => (m as { base_height: number }).base_height))).toBe(2.5);
      expect(notices.join('\n')).toContain('Vulcan fitted Roof 1 again on the walls most of its outline stands on, at 2.5 m: an earlier version fitted it to its tallest wall, at 3 m.');
      const again = createGeometryStore();
      expect(again.getState().loadFromCSV(opened.getState().generateCSV()).notices.join('\n')).not.toMatch(/Roof 1/);
    });
  });

  it('gable ends sit on the short sides; Turn moves them round', () => {
    const detached = semi().map((e) => (e.name === 'Party' ? { ...e, type: 'BuildingElementOpaque' } as Element : e));
    const outline = storeyOutline(detached, 0, at)!;
    const fit = fitRoofPart(outline, { level: 0, at });
    const edges = shapeEdges(outline, 'faces' in fit ? fit : null, 'gable');
    expect(edges).toEqual({ Front: 'eaves', East: 'gable', Rear: 'eaves', Party: 'gable' });
    expect(roofShape(outline, { level: 0, at, edges })).toBe('gable');
    expect(turnedEdges(outline, { level: 0, at, edges })).toEqual({ Front: 'gable', East: 'eaves', Rear: 'gable', Party: 'eaves' });
  });

  it('Gable on an L whose wing is square: the gable is at the wing\'s end, wherever the outline starts', () => {
    const ring: Array<[number, number]> = [[0, 0], [9, 0], [9, 4], [4, 4], [4, 8], [0, 8]];
    const walls = ring.map((a, i) => wall(`W${i}`, a, ring[(i + 1) % 6]!));
    for (let k = 0; k < 6; k += 1) {
      const outline = storeyOutline([...walls.slice(k), ...walls.slice(0, k)], 0, at)!;
      const fit = fitRoofPart(outline, { level: 0, at });
      const edges = shapeEdges(outline, 'faces' in fit ? fit : null, 'gable');
      expect([k, edges.W1, edges.W3, edges.W4]).toEqual([k, 'gable', 'eaves', 'gable']);
    }
  });

  it('Gable on an L, a T and a Z: a gable at the end of each wing only, at each bearing', () => {
    // A front wall along two wings (the L's W0, the Z's W0 and W4) is the end of neither: it keeps its eaves.
    const plans: Array<[string, Array<[number, number]>, string[][]]> = [
      ['L', [[0, 0], [12, 0], [12, 6], [6, 6], [6, 14], [0, 14]], [['W1', 'W4']]],
      ['T', [[0, 0], [12, 0], [12, 6], [8, 6], [8, 14], [4, 14], [4, 6], [0, 6]], [['W1', 'W4', 'W7']]],
      // A Z is the same plan turned half round: its two cuts into wings tie, and the fit takes the first, from where the
      // outline starts. Either way the short piece between the big wings has no gable, so W1 or W5 is a gable, not both.
      ['Z', [[0, 0], [8, 0], [8, 5], [14, 5], [14, 11], [6, 11], [6, 6], [0, 6]], [['W1', 'W3', 'W7'], ['W3', 'W5', 'W7']]],
    ];
    for (const [name, ring, ends] of plans) {
      for (const deg of [0, 30, 90, 200]) {
        const a = (deg * Math.PI) / 180;
        const turn = ([x, y]: [number, number]): [number, number] => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
        const walls = ring.map((q, i) => wall(`W${i}`, turn(q), turn(ring[(i + 1) % ring.length]!)));
        const inside = turn([3, 3]);
        const where = { x: inside[0], y: inside[1] };
        const outline = storeyOutline(walls, 0, where)!;
        const fit = fitRoofPart(outline, { level: 0, at: where });
        const edges = shapeEdges(outline, 'faces' in fit ? fit : null, 'gable');
        const gables = Object.entries(edges).filter(([, t]) => t === 'gable').map(([w]) => w).sort();
        expect([name, deg, ends.some((e) => e.join() === gables.join())]).toEqual([name, deg, true]);
        expect([name, deg, 'faces' in fitRoofPart(outline, { level: 0, at: where, edges })]).toEqual([name, deg, true]);
      }
    }
  });

  it('a mid-terrace deeper than wide: gable ends are its party walls, and the ridge follows the pitch', () => {
    // 5.5 wide, 7.3 deep, party walls east and west: the free edges are the short ones.
    const terrace = [
      wall('Front', [0, 0], [5.5, 0]),
      wall('Party E', [5.5, 0], [5.5, 7.3], 0, 'BuildingElementPartyWall'),
      wall('Rear', [5.5, 7.3], [0, 7.3]),
      wall('Party W', [0, 7.3], [0, 0], 0, 'BuildingElementPartyWall'),
    ];
    const outline = storeyOutline(terrace, 0, { x: 2.75, y: 3.65 })!;
    const p: RoofParameters = { level: 0, at: { x: 2.75, y: 3.65 } };
    const fit = fitRoofPart(outline, p);
    const edges = shapeEdges(outline, 'faces' in fit ? fit : null, 'gable');
    expect(edges).toEqual({ Front: 'eaves', Rear: 'eaves' });
    expect(roofShape(outline, p)).toBe('gable');
    const ridge = (pitchChoice: RoofParameters['pitchChoice']) => {
      const f = fitRoofPart(outline, { ...p, edges, pitchChoice });
      return 'ridge' in f ? f.ridge.height : NaN;
    };
    expect(ridge('Average')).toBeCloseTo(3.65, 2);
    expect(ridge('Moderate')).toBeCloseTo(3.65 * Math.tan((35 * Math.PI) / 180), 2);
  });

  it('a corner house with party walls on two adjacent sides keeps eaves on its gable roof', () => {
    const corner = [
      wall('Front', [0, 0], [8, 0]),
      wall('Party E', [8, 0], [8, 5], 0, 'BuildingElementPartyWall'),
      wall('Party N', [8, 5], [0, 5], 0, 'BuildingElementPartyWall'),
      wall('West', [0, 5], [0, 0]),
    ];
    const outline = storeyOutline(corner, 0, { x: 4, y: 2.5 })!;
    const fit = fitRoofPart(outline, { level: 0, at: { x: 4, y: 2.5 } });
    const edges = shapeEdges(outline, 'faces' in fit ? fit : null, 'gable');
    expect(Object.values(edges)).toContain('eaves');
  });

  it('a mansard is drawn, and tagged, only with its break height and upper pitch', () => {
    const outline = storeyOutline(semi(), 0, at)!;
    const p: RoofParameters = { level: 0, at, mansard: true };
    expect(roofShape(outline, p)).toBe('hipped');
    // The Shape field still shows what was picked.
    expect(roofShape(outline, p, true)).toBe('mansard');
    expect(roofBlankNotice('Roof 1', outline, p)?.message).toBe('Give Roof 1 a break height and an upper pitch.');
    expect(roofBlankNotice('Roof 1', outline, { ...p, breakHeight: 2 })?.message).toBe('Give Roof 1 an upper pitch.');
    const full = { ...p, breakHeight: 2, upperPitch: 30 };
    expect(roofShape(outline, full)).toBe('mansard');
    expect(roofBlankNotice('Roof 1', outline, full)).toBeNull();
    expect(roofBlankNotice('Roof 1', outline, { level: 0, at, edges: { East: 'half-hip' } })?.message).toBe('Give Roof 1 a half-hip height.');
    // Every blank field is named at once.
    expect(roofBlankNotice('Roof 1', outline, { ...p, edges: { East: 'half-hip' } })?.message).toBe('Give Roof 1 a break height, an upper pitch and a half-hip height.');
  });

  it('Turn is only offered on a four-edge outline', () => {
    const lPlan = [
      wall('A', [0, 0], [10, 0]), wall('B', [10, 0], [10, 5]), wall('C', [10, 5], [7, 5]), wall('D', [7, 5], [7, 9]),
      wall('E', [7, 9], [3, 9]), wall('F', [3, 9], [3, 5]), wall('G', [3, 5], [0, 5]), wall('H', [0, 5], [0, 0]),
    ];
    const outline = storeyOutline(lPlan, 0, { x: 5, y: 2 })!;
    expect(outline.edges).toHaveLength(8);
    expect(turnedEdges(outline, { level: 0, at, edges: { E: 'gable', H: 'gable', B: 'gable' } })).toBeNull();
    const mono = Object.fromEntries(outline.edges.map((e) => [e.wall, e.wall === 'A' ? 'eaves' : 'gable'] as const));
    expect(roofShape(outline, { level: 0, at, edges: mono })).toBe('mono');
    expect(turnedEdges(outline, { level: 0, at, edges: mono })).toBeNull();
  });

  it('a one-storey wing stops at the main wall, which it abuts', () => {
    const house = [
      ...semi(1),
      wall('G front', [0, 0], [8, 0]), wall('G east', [8, 0], [8, 8]), wall('G rear', [8, 8], [0, 8]), wall('G west', [0, 8], [0, 0]),
    ];
    const outline = storeyOutline(house, 0, { x: 4, y: 6.5 })!;
    expect(outline.edges.find((e) => e.fixed === 'abuts')).toBeTruthy();
    expect(storeyOutline(house, 0, { x: 4, y: 2 })).toBeNull();
  });

  it('fits the house outline on a storey holding a conservatory, without its walls', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().addZone({ name: 'Dwelling', floorArea: 48, height: 2.5, volume: 120 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([
      wall('South', [0, 0], [8, 0]), wall('East', [8, 0], [8, 6]), wall('North', [8, 6], [0, 6]), wall('West', [0, 6], [0, 0]),
    ].map((e) => ({ ...e, id: undefined, zoneId })) as never);
    const south = Object.values(store.getState().elementsById).find((e) => e.name === 'South') as never;
    const placed = drawHemieBundle(store.getState(), 'conservatory', south, {
      centre: 4, width: 3, depth: 3, conservatoryType: 'non-separated', wallHeight: 2.4, dwarfWallHeight: 0.6,
    });
    if ('problem' in placed) throw new Error(placed.problem);
    const all = () => Object.values(store.getState().elementsById);
    // The south wall is split where the conservatory meets it: the roof still takes its whole line.
    expect(all().some((e) => getHostSplit(e))).toBe(true);
    const outline = storeyOutline(all(), 0, { x: 4, y: 3 })!;
    expect(outline.edges.map((e) => e.wall).sort()).toEqual(['East', 'North', 'South', 'West']);
    expect(outline.eaves).toBe(2.5);
    const roof = drawRoofPart(store.getState(), { level: 0, at: { x: 4, y: 3 } });
    expect('anchorId' in roof).toBe(true);
  });

  it('names a roof drawn again as flat after its shape, and keeps a name the user gave', () => {
    const store = createGeometryStore();
    store.getState().addElements(semi().map((e) => ({ ...e, id: undefined })) as never);
    const placed = drawRoofPart(store.getState(), { level: 0, at, pitchChoice: 'Steep' });
    if ('problem' in placed) throw new Error(placed.problem);
    const members = () => Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof');
    const names = () => members().map((e) => e.name).sort();
    const redraw = (p: Partial<RoofParameters>) => {
      const done = drawRoofPart(store.getState(), { level: 0, at, ...p }, store.getState().elementsById[placed.anchorId]);
      if ('problem' in done) throw new Error(done.problem);
    };
    expect(names().every((name) => name.endsWith(' slope'))).toBe(true);
    // The round 8 tester's flat roof kept "… slope" from the shape it was first drawn with.
    redraw({ flat: true });
    expect(names()).toEqual(['Roof 1 Rear flat']);
    // A name the user gave stays through a shape change; the others follow the shape.
    store.getState().updateElement(members()[0]!.id, { name: 'Main roof' } as never);
    redraw({ pitchChoice: 'Steep' });
    expect(names()).toContain('Main roof');
    expect(names().filter((name) => name !== 'Main roof').every((name) => name.endsWith(' slope'))).toBe(true);
  });

  it('draws, refits by role, shows an outline change and deletes whole', () => {
    const store = createGeometryStore();
    store.getState().addElements(semi().map((e) => ({ ...e, id: undefined })) as never);
    const placed = drawRoofPart(store.getState(), { level: 0, at, pitchChoice: 'Steep' });
    if ('problem' in placed) throw new Error(placed.problem);
    const members = () => Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof');
    expect(members()).toHaveLength(3);
    const anchor = store.getState().elementsById[placed.anchorId];
    expect(getHemieBundle(anchor)).toMatchObject({ shape: 'hipped', pitch_choice: 'Steep', bundle_name: 'Roof 1' });
    expect((members() as BuildingElementOpaque[]).every((m) => m.pitch === 55 && m.coordinates[0].z === 1 && m.is_unheated_pitched_roof)).toBe(true);
    expect(members().every((m) => (m as { base_height?: number }).base_height === 2.5)).toBe(true);

    const fabric = members()[1];
    store.getState().updateElement(fabric.id, { extra_json: { ...fabric.extra_json, u_value: 0.2 } } as never);
    const again = drawRoofPart(store.getState(), { level: 0, at, pitchChoice: 30 }, store.getState().elementsById[placed.anchorId]);
    expect('anchorId' in again).toBe(true);
    expect(members()).toHaveLength(3);
    expect(store.getState().elementsById[fabric.id].extra_json?.u_value).toBe(0.2);
    expect(getHemieBundle(members()[0])?.pitch_choice).toBe(30);

    const all = () => Object.values(store.getState().elementsById);
    const east = all().find((e) => e.name === 'East')!;
    expect(roofOutlineChanged(store.getState().elementsById[placed.anchorId], all())).toBe(false);
    store.getState().updateElement(east.id, { coordinates: [{ x: 9, y: 0.03, z: 0 }, { x: 9, y: 5, z: 0 }] } as never);
    expect(roofOutlineChanged(store.getState().elementsById[placed.anchorId], all())).toBe(true);

    expect(deletionSet(store.getState().elementsById, [fabric.id]).ids).toHaveLength(3);
  });

  it('no member is written with area or width 0: a sliver within a crack of the roof below is not drawn, and a real one stores at least 0.01', () => {
    // A half-hipped house 10 × 6.6 m with a wing turned 5° on its east end. At a half-hip of 0.8 m and 35°, a half-hip
    // plane shows over a needle of 0.0001 m² (drawn, it is 'Roof 1 W4 slope 2'): the roof below lies within a crack of it,
    // so the fit does not draw it. At 1 m and 40°, the wing's half-hip shows over a triangle 6 cm wide, under 0.005 m²:
    // no plane below covers it within a crack, so it is real roof, and stores 0.01 m², the save's one unit.
    const drawn = (pitch: number, halfHipHeight: number, wing: number) => {
      const t = (5 * Math.PI) / 180;
      const b = { x: 10 + 3 * Math.cos(t), y: 3 * Math.sin(t) };
      const c = { x: b.x - wing * Math.sin(t), y: b.y + wing * Math.cos(t) };
      const ring = [{ x: 0, y: 0 }, { x: 10, y: 0 }, b, c, { x: 10, y: c.y - (c.x - 10) * Math.tan(t) }, { x: 10, y: 6.6 }, { x: 0, y: 6.6 }]
        .map((p) => [Math.round(p.x * 1000) / 1000, Math.round(p.y * 1000) / 1000] as [number, number]);
      const walls = ring.map((a, i) => ({ name: `W${i}`, a, b: ring[(i + 1) % ring.length]! }));
      const types = ['eaves', 'eaves', 'half-hip', 'eaves', 'half-hip', 'eaves', 'half-hip'] as const;
      const store = createGeometryStore();
      store.getState().addElements(wallElements(walls) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at: { x: 5, y: 3.3 }, edges: Object.fromEntries(walls.map((w, i) => [w.name, types[i]!])), pitchChoice: pitch, halfHipHeight } as never);
      if ('problem' in placed) throw new Error(placed.problem);
      return Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof') as BuildingElementOpaque[];
    };
    const needle = drawn(35, 0.8, 3.86);
    expect(needle.filter((m) => m.area === 0 || m.width === 0)).toEqual([]);
    expect(needle.map((m) => m.name)).not.toContain('Roof 1 W4 slope 2');
    const sliver = drawn(40, 1, 2.5);
    expect(sliver.filter((m) => m.area === 0 || m.width === 0)).toEqual([]);
    expect(sliver.find((m) => m.name === 'Roof 1 W2 slope')).toMatchObject({ area: 0.01 });
  });

  it('a slope faces down its plane and is sized by that way where its first edge is a stub a millimetre long at its eaves', () => {
    // A slope at 35° from eaves along y = 0, its ring as a fit can leave it: two eaves corners a millimetre apart, the
    // edge between them facing south-west.
    const tan = Math.tan((35 * Math.PI) / 180);
    const ring = [[0, 0.001], [0.001, 0], [6, 0], [6, 3], [0, 3]].map(([x, y]) => ({ x: x!, y: y!, z: y! * tan }));
    expect(slopeFacing(ring, ring, true, 0)).toEqual({ orientation360: 180, footless: true });
    // From its foot, the same way, sized by that edge.
    const fromFoot = [...ring.slice(1), ring[0]!];
    expect(slopeFacing(fromFoot, fromFoot, true, 0)).toEqual({ orientation360: 180, footless: false });
  });

  describe('a roof slope height', () => {
    // 8 × 7, gables at the ends, a room 6.49 m wide on 1.296 m knee walls: each slope's pitch comes
    // from the room (20.43° as stored). Unrounded, its height rounds to 3.74 m, 1 cm over the
    // stored pitch's.
    const roomRoof = () => {
      const store = createGeometryStore();
      store.getState().addZone({ name: 'Zone 1', floorArea: 56, height: 2.5, volume: 140 });
      const zoneId = store.getState().zones[0].id;
      store.getState().addElements([wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 7]), wall('Rear', [8, 7], [0, 7]), wall('West', [0, 7], [0, 0])]
        .map((e) => ({ ...e, id: undefined, zoneId })) as never);
      const p = { level: 0, at: { x: 4, y: 3.5 }, use: 'room', pitchChoice: 36.69, edges: { East: 'gable', West: 'gable' }, maxCeilingHeight: 2.6, kneeWallHeight: 1.296, roomWidth: 6.49 } as RoofParameters;
      const placed = drawRoofPart(store.getState(), p);
      if ('problem' in placed) throw new Error(placed.problem);
      // A refit writes the planes it keeps, as an open writes a roof saved as its measurements onto its anchor.
      const refit = drawRoofPart(store.getState(), p, store.getState().elementsById[placed.anchorId]);
      if ('problem' in refit) throw new Error(refit.problem);
      const slopes = () => Object.values(store.getState().elementsById)
        .filter((e) => getHemieBundle(e)?.kind === 'roof' && /slope$/.test(e.name)) as BuildingElementOpaque[];
      return { store, slopes };
    };
    const planeHeight = (store: ReturnType<typeof createGeometryStore>, e: Element) => deriveSlopedElementDimensions(e, store.getState().globalOrientationOffset)!.height;
    const heightWarnings = (store: ReturnType<typeof createGeometryStore>, e: Element) => validateElementCore(e, { schemaPort: canonicalGeometrySchemaPort, elementsById: store.getState().elementsById })
      .warnings.filter((w) => /sloped height/.test(w.message));

    it('is the height of the plane at the pitch the draw stores, so the plane never warns against itself', () => {
      const { store, slopes } = roomRoof();
      expect(slopes()).toHaveLength(2);
      for (const slope of slopes()) {
        expect(slope.pitch).toBe(20.43);
        expect(slope.height).toBe(planeHeight(store, slope));
        expect((slope as { _heightUserOverride?: boolean })._heightUserOverride).not.toBe(true);
        expect(heightWarnings(store, slope)).toEqual([]);
      }
    });

    it('an earlier draw saved at the unrounded pitch is corrected on open, with the notice', () => {
      const { store, slopes } = roomRoof();
      const [old, typed] = slopes() as [BuildingElementOpaque, BuildingElementOpaque];
      const plane = planeHeight(store, old);
      expect(plane).toBe(3.73);
      // As the 10 Dec and earlier releases drew it: 1 cm over its plane, marked as typed.
      store.getState().updateElement(old.id, { height: 3.74, _heightUserOverride: true } as never);
      // A height the user typed stays, even 1 cm off: no pitch that rounds to the stored one gives it.
      store.getState().updateElement(typed.id, { height: 3.72, _heightUserOverride: true } as never);
      const opened = createGeometryStore();
      const { notices, upgraded } = opened.getState().loadFromCSV(asOlderWriter(store.getState().generateCSV()));
      // The fix leaves the model unsaved.
      expect(upgraded).toBe(true);
      const byName = (name: string) => Object.values(opened.getState().elementsById).find((e) => e.name === name) as BuildingElementOpaque;
      expect(byName(old.name)).toMatchObject({ height: 3.73, _heightUserOverride: false });
      expect(heightWarnings(opened, byName(old.name))).toEqual([]);
      expect(notices.join('\n')).toContain(`${old.name} height changed from 3.74 m to 3.73 m`);
      expect(byName(typed.name)).toMatchObject({ height: 3.72, _heightUserOverride: true });
      expect(notices.join('\n')).not.toContain(`${typed.name} height`);
    });
  });

  it('a slope a refit adds takes the fabric the others agree on', () => {
    const store = createGeometryStore();
    store.getState().addElements(semi().map((e) => ({ ...e, id: undefined })) as never);
    const placed = drawRoofPart(store.getState(), { level: 0, at, edges: { East: 'gable' } });
    if ('problem' in placed) throw new Error(placed.problem);
    const members = () => Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof');
    expect(members()).toHaveLength(2);
    store.getState().updateElementsBulk(Object.fromEntries(members().map((m) => [m.id, { extra_json: { ...m.extra_json, u_value: 0.2 } }])) as never);
    drawRoofPart(store.getState(), { level: 0, at, edges: {} }, store.getState().elementsById[placed.anchorId]);
    expect(members()).toHaveLength(3);
    expect(members().map((m) => m.extra_json?.u_value)).toEqual([0.2, 0.2, 0.2]);
  });

  it('fitted over heated hand-drawn planes: vaulted, their fabric, and their roof window moves to a new slope', () => {
    const store = createGeometryStore();
    const plane = (name: string, y0: number, y1: number) => ({
      name, type: 'BuildingElementOpaque', zoneId: 'z', parent_element: null, pitch: 30, orientation360: 0, base_height: 2.5,
      width: 8, height: 2.5, area: 20, extra_json: { u_value: 0.3 }, is_unheated_pitched_roof: false,
      coordinates: [{ x: 0, y: y0, z: 1 }, { x: 8, y: y0, z: 1 }, { x: 8, y: y1, z: 1 }, { x: 0, y: y1, z: 1 }],
    });
    store.getState().addElements([
      ...semi().map((e) => ({ ...e, id: undefined })),
      plane('Hand front', 0, 2.5),
      plane('Hand rear', 2.5, 5),
      {
        name: 'Roof window', type: 'BuildingElementTransparent', zoneId: 'z', parent_element: 'Hand front', pitch: 30, orientation360: 0,
        base_height: 2.8, width: 2, height: 1, area: 2,
        coordinates: [{ x: 3, y: 0.5, z: 1 }, { x: 5, y: 0.5, z: 1 }, { x: 5, y: 1.5, z: 1 }, { x: 3, y: 1.5, z: 1 }],
      },
    ] as never);
    const all = Object.values(store.getState().elementsById);
    const outline = storeyOutline(all, 0, at)!;
    const replace = handDrawnRoofOver(all, outline, 0);
    expect(replace.map((e) => e.name)).toEqual(['Hand front', 'Hand rear', 'Roof window']);
    const placed = drawRoofPart(store.getState(), { level: 0, at }, undefined, replace);
    if ('problem' in placed) throw new Error(placed.problem);
    const part = Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof');
    // Three slopes, and the party gable under the vault.
    const members = part.filter((m) => !getHemieBundle(m)!.role.startsWith('gable:'));
    expect(members).toHaveLength(3);
    expect(part.filter((m) => getHemieBundle(m)!.role.startsWith('gable:')).map((m) => [m.name, m.type])).toEqual([['Roof 1 Party gable', 'BuildingElementPartyWall']]);
    expect(roofParameters(store.getState().elementsById[placed.anchorId])?.use).toBe('vaulted');
    expect(members.every((m) => m.extra_json?.u_value === 0.3 && (m as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof === false)).toBe(true);
    const window = Object.values(store.getState().elementsById).find((e) => e.name === 'Roof window') as BuildingElementTransparent;
    const host = members.find((m) => m.name === window.parent_element)!;
    expect(host.name).toBe('Roof 1 Front slope');
    expect(window.pitch).toBe(45);
    // Its foot lies in the slope's plane: 0.5 m in from the eaves at 45°.
    expect((window as { base_height?: number }).base_height).toBeCloseTo(3, 1);
    expect((window as { orientation360?: number }).orientation360).toBe((host as { orientation360?: number }).orientation360);
    expect(Object.values(store.getState().elementsById).some((e) => e.name.startsWith('Hand '))).toBe(false);
  });

  it('a roof window the roof drawn over hand-drawn planes turns to another face goes on no slope, and the notice names it', () => {
    const store = createGeometryStore();
    store.getState().addElements([
      ...semi().map((e) => ({ ...e, id: undefined })),
      {
        name: 'Hand front', type: 'BuildingElementOpaque', zoneId: 'z', parent_element: null, pitch: 30, orientation360: 0, base_height: 2.5,
        width: 8, height: 2.5, area: 20, is_unheated_pitched_roof: true,
        coordinates: [{ x: 0, y: 0, z: 1 }, { x: 8, y: 0, z: 1 }, { x: 8, y: 2.5, z: 1 }, { x: 0, y: 2.5, z: 1 }],
      },
      // At the east end: the new roof's hip end is under it, at 45°, and faces east.
      {
        name: 'Corner window', type: 'BuildingElementTransparent', zoneId: 'z', parent_element: 'Hand front', pitch: 30, orientation360: 0,
        width: 0.5, height: 0.7, area: 0.35,
        coordinates: [{ x: 7.3, y: 1.6, z: 1 }, { x: 7.8, y: 1.6, z: 1 }, { x: 7.8, y: 2.2, z: 1 }, { x: 7.3, y: 2.2, z: 1 }],
      },
    ] as never);
    const all = Object.values(store.getState().elementsById);
    const before = all.find((e) => e.name === 'Corner window')!.coordinates;
    const placed = drawRoofPart(store.getState(), { level: 0, at }, undefined, handDrawnRoofOver(all, storeyOutline(all, 0, at)!, 0));
    if ('problem' in placed) throw new Error(placed.problem);
    expect(placed.unplaced).toEqual(['Corner window']);
    const window = Object.values(store.getState().elementsById).find((e) => e.name === 'Corner window')!;
    expect(window.parent_element).toBeNull();
    expect(window.coordinates).toEqual(before);
  });

  it('a roof window on a hand-drawn overhang the new roof does not cover is kept on no slope, and the notice names it', () => {
    const store = createGeometryStore();
    store.getState().addElements([
      ...semi().map((e) => ({ ...e, id: undefined })),
      // The plane runs 0.6 m past the front wall: its middle is over the house, so the roof replaces it.
      {
        name: 'Hand front', type: 'BuildingElementOpaque', zoneId: 'z', parent_element: null, pitch: 30, orientation360: 0, base_height: 2.5,
        width: 8, height: 3.1, area: 24.8, is_unheated_pitched_roof: true,
        coordinates: [{ x: 0, y: -0.6, z: 1 }, { x: 8, y: -0.6, z: 1 }, { x: 8, y: 2.5, z: 1 }, { x: 0, y: 2.5, z: 1 }],
      },
      {
        name: 'Eaves window', type: 'BuildingElementTransparent', zoneId: 'z', parent_element: 'Hand front', pitch: 30, orientation360: 0,
        width: 0.5, height: 0.4, area: 0.2,
        coordinates: [{ x: 3, y: -0.5, z: 1 }, { x: 3.5, y: -0.5, z: 1 }, { x: 3.5, y: -0.1, z: 1 }, { x: 3, y: -0.1, z: 1 }],
      },
    ] as never);
    const all = Object.values(store.getState().elementsById);
    const before = all.find((e) => e.name === 'Eaves window')!.coordinates;
    dismissUndoToast();
    const placed = drawRoofPart(store.getState(), { level: 0, at }, undefined, handDrawnRoofOver(all, storeyOutline(all, 0, at)!, 0));
    if ('problem' in placed) throw new Error(placed.problem);
    expect(placed.unplaced).toEqual(['Eaves window']);
    const window = Object.values(store.getState().elementsById).find((e) => e.name === 'Eaves window')!;
    expect(window.parent_element).toBeNull();
    expect(window.coordinates).toEqual(before);
    expect(currentUndoToast()?.message).toContain('Vulcan could not place Eaves window on the new roof. Place it again.');
    const issues = () => validateElementCore(Object.values(store.getState().elementsById).find((e) => e.name === 'Eaves window')!,
      { schemaPort: canonicalGeometrySchemaPort, elementsById: store.getState().elementsById }).issues.filter((w) => w.fieldKey === 'parent_element').map((w) => w.message);
    expect(issues()).toEqual(['Eaves window (BuildingElementTransparent): This element is not on a roof. Move the element onto a roof.']);
    // The fix: move it up onto the front slope, and choose that slope in On.
    const front = Object.values(store.getState().elementsById).find((e) => getHemieBundle(e)?.role === 'slope:Front')!;
    store.getState().updateElement(window.id, { coordinates: before.map((q) => ({ ...q, y: q.y + 1 })), parent_element: front.name });
    expect(issues()).toEqual([]);
  });

  it('a roof window drawn as a line lies on its new slope; one drawn as a shape is in its plane already', () => {
    const store = createGeometryStore();
    store.getState().addElements([
      ...semi().map((e) => ({ ...e, id: undefined })),
      {
        name: 'Hand front', type: 'BuildingElementOpaque', zoneId: 'z', parent_element: null, pitch: 30, orientation360: 0, base_height: 2.5,
        width: 8, height: 5, area: 40, is_unheated_pitched_roof: true,
        coordinates: [{ x: 0, y: 0, z: 1 }, { x: 8, y: 0, z: 1 }, { x: 8, y: 5, z: 1 }, { x: 0, y: 5, z: 1 }],
      },
      {
        name: 'Line window', type: 'BuildingElementTransparent', zoneId: 'z', parent_element: 'Hand front', pitch: 30, orientation360: 0,
        base_height: 2.8, width: 2, height: 1, area: 2, coordinates: [{ x: 3, y: 0.5, z: 1 }, { x: 5, y: 0.5, z: 1 }],
      },
      {
        name: 'Shape window', type: 'BuildingElementTransparent', zoneId: 'z', parent_element: 'Hand front', pitch: 30, orientation360: 0,
        base_height: 2.8, width: 1, height: 1, area: 1,
        coordinates: [{ x: 6, y: 0.5, z: 1 }, { x: 7, y: 0.5, z: 1 }, { x: 7, y: 1.5, z: 1 }, { x: 6, y: 1.5, z: 1 }],
      },
    ] as never);
    const all = Object.values(store.getState().elementsById);
    const placed = drawRoofPart(store.getState(), { level: 0, at }, undefined, handDrawnRoofOver(all, storeyOutline(all, 0, at)!, 0));
    if ('problem' in placed) throw new Error(placed.problem);
    const byName = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!;
    const line = byName('Line window');
    const slope = byName(line.parent_element!) as Element & { pitch: number; base_height: number };
    const [a, b] = slope.coordinates;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    // The slope's height at a plan point: rising at its pitch in from its first edge (its eaves).
    const onSlope = (q: { x: number; y: number }) => slope.base_height
      + Math.tan((slope.pitch * Math.PI) / 180) * ((b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x)) / len;
    const points = (line.extra_json?.geometry_face as { kind: string; points: Array<{ x: number; y: number; z: number }> });
    expect(points.kind).toBe('planar-face-3d');
    expect(points.points).toHaveLength(4);
    for (const q of points.points) expect(q.z).toBeCloseTo(onSlope(q) + 0.02, 2);
    // From its foot edge, its height up the slope.
    const [p0, , , p3] = points.points;
    expect(Math.hypot(p3.x - p0.x, p3.y - p0.y, p3.z - p0.z)).toBeCloseTo(1, 2);
    expect(byName('Shape window').extra_json?.geometry_face).toBeUndefined();
  });

  it('a wing beside a two-storey house takes its eaves from its own walls, not the house wall it abuts', () => {
    const tall = (name: string, a: [number, number], b: [number, number]) => ({ ...wall(name, a, b), height: 2.75 }) as Element;
    const elements = [
      tall('Front', [0, 0], [8, 0]), tall('East', [8, 0], [8, 5]), tall('Rear', [8, 5], [0, 5]), tall('West', [0, 5], [0, 0]),
      wall('Front 1', [0, 0], [8, 0], 1), wall('East 1', [8, 0], [8, 5], 1), wall('Rear 1', [8, 5], [0, 5], 1), wall('West 1', [0, 5], [0, 0], 1),
      wall('Wing S', [8, 1], [11, 1]), wall('Wing E', [11, 1], [11, 4]), wall('Wing N', [11, 4], [8, 4]),
    ];
    const outline = storeyOutline(elements, 0, { x: 10, y: 2.5 })!;
    expect(outline.edges.find((e) => e.wall === 'East')?.fixed).toBe('abuts');
    expect(outline.eaves).toBe(2.5);
  });

  describe('room in the roof', () => {
    // Detached, 8 × 5 and square.
    const detached = () => [wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 5]), wall('Rear', [8, 5], [0, 5]), wall('Party', [0, 5], [0, 0])];
    const gables = { East: 'gable', Party: 'gable' } as const;
    const room = (walls: Element[], p: Partial<RoofParameters>) => {
      const store = createGeometryStore();
      store.getState().addElements(walls.map((e) => ({ ...e, id: undefined })) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at, use: 'room', ...p } as RoofParameters);
      if ('problem' in placed) throw new Error(placed.problem);
      const all = () => Object.values(store.getState().elementsById);
      const members = () => all().filter((e) => getHemieBundle(e)?.kind === 'roof');
      const role = (m: Element) => getHemieBundle(m)!.role.split(':')[0];
      const of = (r: string) => members().filter((m) => role(m) === r);
      return { store, placed, all, members, of };
    };
    const num = (e: Element, key: string) => (e as unknown as Record<string, number>)[key];
    /** The room drawn in a zone, so the storey walls take the floor zone and the plan saves. */
    const zonedRoom = (walls: Element[], p: Partial<RoofParameters>) => {
      const store = createGeometryStore();
      store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
      const zoneId = store.getState().zones[0].id;
      store.getState().addElements(walls.map((e) => ({ ...e, id: undefined, zoneId })) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at, use: 'room', maxCeilingHeight: 2.1, kneeWallHeight: 1.1, ...p } as RoofParameters);
      if ('problem' in placed) throw new Error(placed.problem);
      return store;
    };
    const ground = (name: string, ring: number[][]) => ({
      name, type: 'BuildingElementGround', zoneId: 'z', parent_element: null, pitch: 180, area: 1,
      coordinates: ring.map(([x, y]) => ({ x, y, z: 0 })),
    }) as unknown as Element;
    /** Each storey wall's height, with its top where Vulcan steps it; the roof's eaves and its knee walls' base. */
    const floorZoneShapes = (store: ReturnType<typeof zonedRoom>, names: string[]) => {
      const all = Object.values(store.getState().elementsById);
      const byName = (name: string) => all.find((e) => e.name === name)!;
      // A stepped wall holds its mean height, as Save writes it; the step is in its face.
      const walls = Object.fromEntries(names.map((name) => {
        const face = byName(name).extra_json?.geometry_face as { top_profile: unknown; set_by: unknown } | undefined;
        return [name, face ? [num(byName(name), 'height'), face.set_by, face.top_profile] : num(byName(name), 'height')];
      }));
      const roof = all.filter((e) => getHemieBundle(e)?.kind === 'roof');
      const knees = roof.filter((m) => getHemieBundle(m)!.role.startsWith('knee')).map((m) => num(m, 'base_height'));
      return { walls, eaves: roofParameters(roof.find((m) => roofParameters(m))!)!.eaves, knees };
    };
    const step = (h0: number, ...rest: number[]) => {
      // [h0, t1, h1, t2, h2, ...]: h0 from the start, stepping at each t to the next height.
      const points = [{ t: 0, h: h0 }];
      for (let i = 0; i < rest.length; i += 2) points.push({ t: rest[i]!, h: points[points.length - 1]!.h }, { t: Math.round((rest[i]! + 1e-6) * 1e6) / 1e6, h: rest[i + 1]! });
      return [...points, { t: 1, h: points[points.length - 1]!.h }];
    };

    it('a room on a splayed plan over 2 or 3 drawn floors draws where the split of the floors under it threw, and its floors add up', () => {
      // 8 m of ridge, the rear wall splayed from 6 m at the east gable to 4 m at the west, to the
      // centimetre. Each case but the last threw before the split clipped at the micron.
      const rear = (x: number) => 4 + x / 4;
      const floorSets: number[][][][] = [
        [[[0, 0], [8, 0], [8, 2], [0, 2]], [[0, 2], [8, 2], [8, 6], [0, 4]]],
        [[[0, 0], [4, 0], [4, rear(4)], [0, 4]], [[4, 0], [8, 0], [8, 6], [4, rear(4)]]],
        [[[0, 0], [2.7, 0], [2.7, rear(2.7)], [0, 4]], [[2.7, 0], [5.3, 0], [5.3, rear(5.3)], [2.7, rear(2.7)]], [[5.3, 0], [8, 0], [8, 6], [5.3, rear(5.3)]]],
      ];
      const cases: [number, number, 'East' | 'West' | undefined, number][] = [
        [0, 2, undefined, 3.65], [90, 1, 'West', 6], [98, 0, 'East', 1.2], [98, 0, 'West', 4.7], [98, 0, undefined, 2.25], [133, 0, 'West', 2.25], [133, 1, 'West', 2.25],
        [17, 2, 'East', 3.65],
      ];
      const failed = cases.flatMap(([deg, set, roomPosition, roomLength]) => {
        const t = (deg * Math.PI) / 180;
        const turn = ([x, y]: number[]): [number, number] => [Math.round((x! * Math.cos(t) - y! * Math.sin(t)) * 100) / 100, Math.round((x! * Math.sin(t) + y! * Math.cos(t)) * 100) / 100];
        const splayed = [wall('Front', turn([0, 0]), turn([8, 0])), wall('East', turn([8, 0]), turn([8, 6])), wall('Rear', turn([8, 6]), turn([0, 4])), wall('West', turn([0, 4]), turn([0, 0]))];
        const [x, y] = turn([4, 2]);
        const store = createGeometryStore();
        store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
        const zoneId = store.getState().zones[0].id;
        store.getState().addElements([...splayed, ...floorSets[set]!.map((r, i) => ground(`G${i}`, r.map(turn)))].map((e) => ({ ...e, id: undefined, zoneId })) as never);
        const placed = drawRoofPart(store.getState(), { level: 0, at: { x, y }, use: 'room', maxCeilingHeight: 2.1, kneeWallHeight: 1.1, edges: { East: 'gable', West: 'gable' }, roomLength, roomPosition } as RoofParameters);
        const all = Object.values(store.getState().elementsById);
        // The storey's floors and the room's: the zone holds both.
        const storey = all.filter((e) => e.type === 'BuildingElementGround').reduce((sum, e) => sum + calculatePolygonArea(e.coordinates), 0);
        const zone = store.getState().zones[0].floorArea ?? 0;
        const room = roofPartSpaces(all)[0]?.floorArea ?? 0;
        return 'problem' in placed || Math.abs(zone - storey - room) > 0.05 ? [`${deg}° ${set} ${roomPosition} ${roomLength}: ${'problem' in placed ? placed.problem : `${zone} = ${storey} + ${room}`}`] : [];
      });
      expect(failed).toEqual([]);
    });

    it('a room over 2 drawn floors of a plain rectangle: the floor areas are as before the split clipped at the micron', () => {
      const floors = [ground('G0', [[0, 0], [4, 0], [4, 5], [0, 5]]), ground('G1', [[4, 0], [8, 0], [8, 5], [4, 5]])];
      for (const roomPosition of ['East', 'Party', undefined]) {
        const store = zonedRoom([...detached(), ...floors], { edges: gables, roomLength: 3, roomPosition });
        expect([store.getState().zones[0].floorArea, roofPartSpaces(Object.values(store.getState().elementsById))[0]?.floorArea]).toEqual([55, 15]);
      }
    });

    it('a split of the floors under a room that polygon-clipping cannot make refuses the draw and the open, and stops the run', () => {
      // The house 8 × 5 on two floors, west and east; the room against the east gable, so the west floor is beside it.
      const floors = [ground('G0', [[0, 0], [4, 0], [4, 5], [0, 5]]), ground('G1', [[4, 0], [8, 0], [8, 5], [4, 5]])];
      const p = { level: 0, at, use: 'room', maxCeilingHeight: 2.1, kneeWallHeight: 1.1, edges: gables, roomLength: 3, roomPosition: 'East' } as RoofParameters;
      const model = () => {
        const store = createGeometryStore();
        store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
        const zoneId = store.getState().zones[0].id;
        store.getState().addElements([...detached(), ...floors].map((e) => ({ ...e, id: undefined, zoneId })) as never);
        return store;
      };
      // polygon-clipping failing on float noise, as it does on some splayed plans, in the split only.
      const failing = () => {
        const real = { intersection: polygonClipping.intersection, difference: polygonClipping.difference };
        const fail = (op: keyof typeof real) => vi.spyOn(polygonClipping, op).mockImplementation((geom, ...geoms) => {
          if (new Error().stack?.includes('storeyBesideFloors')) throw new Error('Unable to complete output ring starting at [0, 0].');
          return real[op](geom, ...geoms);
        });
        const spies = [fail('intersection'), fail('difference')];
        return () => spies.forEach((spy) => spy.mockRestore());
      };
      const drawn = model();
      const placed = drawRoofPart(drawn.getState(), p);
      if ('problem' in placed) throw new Error(placed.problem);
      // The model as an outside tool writes it: the roof as its measurements only.
      const anchor = drawn.getState().elementsById[placed.anchorId]!;
      const file = createGeometryStore();
      file.getState().loadFromCSV(drawn.getState().generateCSV());
      for (const m of Object.values(file.getState().elementsById)) if (getHemieBundle(m)?.kind === 'roof' && m.name !== anchor.name) file.getState().removeElement(m.id);
      const fileAnchor = Object.values(file.getState().elementsById).find((e) => e.name === anchor.name)!;
      file.getState().updateElement(fileAnchor.id, { coordinates: [] } as never);
      const csv = file.getState().generateCSV();
      const restore = failing();
      try {
        const refused = model();
        expect(drawRoofPart(refused.getState(), p)).toEqual({ problem: ROOM_FLOOR_SPLIT_PROBLEM });
        expect(Object.values(refused.getState().elementsById).some((e) => getHemieBundle(e)?.kind === 'roof')).toBe(false);
        const { warnings } = createGeometryStore().getState().loadFromCSV(csv);
        expect(warnings.join('\n')).toContain(`${ROOF_NOT_DRAWN}Roof 1. ${ROOM_FLOOR_SPLIT_PROBLEM}`);
        // The file as Vulcan saved it, planes and all: it opens as saved, and the room's Length has an
        // error, which stops the run, as the floor zone under the room would go to HEM wrong.
        const opened = createGeometryStore();
        opened.getState().loadFromCSV(drawn.getState().generateCSV());
        const openedAnchor = Object.values(opened.getState().elementsById).find((e) => e.name === anchor.name)!;
        expect(Object.values(opened.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof').length)
          .toBe(Object.values(drawn.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof').length);
        const result = validateElementCore(openedAnchor, { schemaPort: canonicalGeometrySchemaPort, elementsById: { ...opened.getState().elementsById } });
        expect(result.hasIssues).toBe(true);
        expect(result.issues.filter((w) => w.message.endsWith(ROOM_FLOOR_SPLIT_PROBLEM)).map((w) => w.fieldKey)).toEqual(['roomLength']);
      } finally {
        restore();
      }
    });

    describe('the floor zone under a room in the roof shorter than the roof', () => {
      it('a room in the middle: the front and rear walls step up under it only; the gables stay; the whole roof sits one floor zone up', () => {
        const store = zonedRoom(detached(), { edges: gables, roomLength: 4 });
        expect(floorZoneShapes(store, ['Front', 'East', 'Rear', 'Party'])).toEqual({
          walls: { Front: [2.63, 'floor-zone', step(2.5, 0.25, 2.75, 0.75, 2.5)], East: 2.5, Rear: [2.63, 'floor-zone', step(2.5, 0.25, 2.75, 0.75, 2.5)], Party: 2.5 },
          eaves: 2.75,
          knees: [2.75, 2.75],
        });
      });

      it('a room against a gable: that gable wall is under the room, the side walls step up under it', () => {
        const store = zonedRoom(detached(), { edges: gables, roomLength: 3, roomPosition: 'East' });
        expect(floorZoneShapes(store, ['Front', 'East', 'Rear', 'Party'])).toEqual({
          walls: { Front: [2.59, 'floor-zone', step(2.5, 0.625, 2.75)], East: 2.75, Rear: [2.59, 'floor-zone', step(2.75, 0.375, 2.5)], Party: 2.5 },
          eaves: 2.75,
          knees: [2.75, 2.75],
        });
      });

      it('saved, each opens as drawn: the open fixes for an earlier version take the roof part with its room as the draw puts it', () => {
        // Deep enough that a set-in room stays clear of the front and rear walls, its slopes reaching the floor inside them:
        // the eaves stay on the walls, one floor zone over those under the loft.
        const deep = () => [wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 9]), wall('Rear', [8, 9], [0, 9]), wall('Party', [0, 9], [0, 0])];
        const setIn = { roomWalls: 'set-in', roomWidth: 5, ceilingWidth: 2, kneeWallHeight: 0.3 } as const;
        for (const [walls, q] of [
          [detached(), { roomLength: 4 }], [detached(), { roomLength: 3, roomPosition: 'East' }], [detached(), {}],
          [deep(), { ...setIn, roomLength: 4 }], [deep(), { ...setIn, roomLength: 3, roomPosition: 'East' }], [deep(), setIn],
          // Over most of the side walls: they carry the room at their step's top, which a save writes as their mean height.
          [deep(), { ...setIn, roomLength: 5, roomPosition: 'East' }], [detached(), { roomLength: 5, roomPosition: 'East' }],
        ] as const) {
          const store = zonedRoom([...walls], { edges: gables, ...q });
          // As drawn, the roof part over its room is where the rule puts it, not a roof an earlier version lifted.
          expect(liftedRoofsOnOpen(Object.values(store.getState().elementsById), store.getState().floorsForZones()).roofs).toEqual([]);
          // Opened once first: the fixture's walls take the orientation of their drawing.
          const first = createGeometryStore();
          expect(first.getState().loadFromCSV(store.getState().generateCSV()).notices.join('\n')).not.toContain('earlier version');
          const saved = first.getState().generateCSV();
          const opened = createGeometryStore();
          expect(opened.getState().loadFromCSV(saved).notices).toEqual([]);
          expect(opened.getState().generateCSV()).toBe(saved);
        }
      });

      it('over most of a two-storey house\'s side walls, saved, it opens as drawn: those walls carry the room at their step\'s top, not the mean height a save writes', () => {
        const store = createGeometryStore();
        store.getState().addZone({ name: 'Zone 1', floorArea: 144, height: 5.25, volume: 400 });
        const zoneId = store.getState().zones[0].id;
        const deep = () => [wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 9]), wall('Rear', [8, 9], [0, 9]), wall('Party', [0, 9], [0, 0])];
        const ground = deep().map((e) => ({ ...e, height: 2.75 }) as Element);
        const upper = deep().map((e) => ({ ...e, name: `${e.name} 1`, coordinates: e.coordinates.map((q) => ({ ...q, z: 1 })), base_height: 2.75 }) as Element);
        store.getState().addElements([...ground, ...upper].map((e) => ({ ...e, id: undefined, zoneId })) as never);
        const placed = drawRoofPart(store.getState(), {
          level: 1, at, use: 'room', edges: { 'East 1': 'gable', 'Party 1': 'gable' }, maxCeilingHeight: 2.1, kneeWallHeight: 0.3,
          roomWalls: 'set-in', roomWidth: 5, ceilingWidth: 2, roomLength: 5, roomPosition: 'East 1',
        } as RoofParameters);
        if ('problem' in placed) throw new Error(placed.problem);
        const first = createGeometryStore();
        expect(first.getState().loadFromCSV(store.getState().generateCSV()).notices.join('\n')).not.toContain('tallest wall below');
        const saved = first.getState().generateCSV();
        const opened = createGeometryStore();
        expect(opened.getState().loadFromCSV(saved).notices).toEqual([]);
        expect(opened.getState().generateCSV()).toBe(saved);
        // A ceiling height typed then moves the stepped walls with the others.
        const f1 = opened.getState().floors.find((f) => f.zIndex === 1)!;
        opened.getState().updateFloor(f1.id, { height: 2.3, heightUserOverride: true });
        const tops = Object.values(opened.getState().elementsById).filter((e) => /^(Front|Rear) 1$/.test(e.name))
          .map((e) => (e.extra_json?.geometry_face as { top_profile: Array<{ h: number }> }).top_profile.map((q) => q.h));
        expect(tops).toEqual([[2.3, 2.3, 2.55, 2.55], [2.55, 2.55, 2.3, 2.3]]);
      });

      it('a room the length of the roof: every wall under it, no step, as before', () => {
        const store = zonedRoom(detached(), { edges: gables });
        expect(floorZoneShapes(store, ['Front', 'East', 'Rear', 'Party'])).toEqual({
          walls: { Front: 2.75, East: 2.75, Rear: 2.75, Party: 2.75 },
          eaves: 2.75,
          knees: [2.75, 2.75],
        });
      });
    });

    it('a room in the roof drawn on a roof storey with no walls yet: a panel there stays on the walls under it, and rises with them', () => {
      // A house 6 × 10 with a taller extension 3 × 10 beside it under one roof, and a panel on the
      // roof storey (z 1) at the top of the house walls, before any roof, as the address estimate
      // writes them. The room's walls are the roof storey's first walls.
      const store = createGeometryStore();
      store.getState().addZone({ name: 'Zone 1', floorArea: 90, height: 2.5, volume: 225 });
      const zoneId = store.getState().zones[0].id;
      const tall = (e: Element) => ({ ...e, height: 3.08, base_height: 0.15 }) as Element;
      const walls = [
        { ...wall('South', [0, 0], [6, 0]), base_height: 0.15 }, { ...wall('East', [6, 0], [6, 10]), base_height: 0.15 }, { ...wall('North', [6, 10], [0, 10]), base_height: 0.15 },
        tall(wall('Ext North', [0, 10], [-3, 10])), tall(wall('Ext West', [-3, 10], [-3, 0])), tall(wall('Ext South', [-3, 0], [0, 0])),
      ] as Element[];
      const panel = {
        id: 'pv', name: 'PV 1', type: 'OnSiteGeneration', generation_type: 'PhotovoltaicSystem', parent_element: null,
        coordinates: [{ x: 1, y: 1, z: 1 }, { x: 5, y: 1, z: 1 }, { x: 5, y: 2, z: 1 }, { x: 1, y: 2, z: 1 }],
        width: 4, height: 1.5, pitch: 45, orientation360: 180, base_height: 2.65,
      } as unknown as Element;
      store.getState().addElements([...walls, panel].map((e) => ({ ...e, id: undefined, zoneId })) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at: { x: 1.5, y: 5 }, use: 'room', edges: { East: 'gable', 'Ext West': 'gable' }, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 } as RoofParameters);
      if ('problem' in placed) throw new Error(placed.problem);
      const byName = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!;
      // The house walls take the floor zone (2.5 to 2.75 m) and the panel rises with them, 0.25 m. The
      // room's walls stand on the taller extension: they do not move the panel down to where the storey
      // would stand on the house walls (before the fix it went down to 2.32 m).
      expect(num(byName('South'), 'height')).toBe(2.75);
      expect(num(byName('PV 1'), 'base_height')).toBe(2.9);
    });

    it('a room in the roof moves only what stands on the walls it raises: an attached garage\'s flat roof and its roof window stay on its walls; open puts those an earlier build lifted back', () => {
      // The house 8 × 5; a garage 3 × 3 against its east wall, its own walls 2.3 m, a flat roof on them with a roof window.
      const store = createGeometryStore();
      // States its terrain, so an older writer's open runs only the roof's fix (suburbanTerrainOnOpen has its own test).
      store.getState().setComplianceSettings({ Ventilation_terrain_class: 'Suburban' });
      store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
      const zoneId = store.getState().zones[0].id;
      const garage = [wall('Garage S', [8, 0], [11, 0]), wall('Garage E', [11, 0], [11, 3]), wall('Garage N', [11, 3], [8, 3])]
        .map((e) => ({ ...e, height: 2.3 }) as Element);
      const flat = {
        id: 'flat', name: 'Garage roof', type: 'BuildingElementOpaque', parent_element: null,
        coordinates: [{ x: 8, y: 0, z: 1 }, { x: 11, y: 0, z: 1 }, { x: 11, y: 3, z: 1 }, { x: 8, y: 3, z: 1 }],
        width: 3, height: 3, area: 9, pitch: 0, orientation360: 0, base_height: 2.3,
      } as unknown as Element;
      const light = {
        id: 'light', name: 'Garage roof window', type: 'BuildingElementTransparent', parent_element: 'Garage roof',
        coordinates: [{ x: 9, y: 1, z: 1 }, { x: 10, y: 1, z: 1 }, { x: 10, y: 2, z: 1 }, { x: 9, y: 2, z: 1 }],
        width: 1, height: 1, area: 1, pitch: 0, orientation360: 0, base_height: 2.3,
      } as unknown as Element;
      store.getState().addElements([...detached(), ...garage, flat, light].map((e) => ({ ...e, id: undefined, zoneId })) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at, use: 'room', edges: gables, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 } as RoofParameters);
      if ('problem' in placed) throw new Error(placed.problem);
      const byName = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!;
      // The house walls take the floor zone; the garage's walls, its roof and the window in it stay where they were.
      expect(['Front', 'East', 'Rear', 'Party', 'Garage S', 'Garage E', 'Garage N'].map((name) => num(byName(name), 'height')))
        .toEqual([2.75, 2.75, 2.75, 2.75, 2.3, 2.3, 2.3]);
      expect(['Garage roof', 'Garage roof window'].map((name) => num(byName(name), 'base_height'))).toEqual([2.3, 2.3]);
      // Saved so, it opens unchanged. Saved as an earlier build left it, the roof and its window 0.25 m up, both go back down.
      // (Opened once first: the fixture's walls take the orientation of their drawing.)
      const first = createGeometryStore();
      first.getState().loadFromCSV(store.getState().generateCSV());
      const saved = first.getState().generateCSV();
      expect(createGeometryStore().getState().loadFromCSV(saved).notices).toEqual([]);
      first.setState((s) => ({ elementsById: Object.fromEntries(Object.entries(s.elementsById).map(([id, e]) => [id,
        e.name.startsWith('Garage roof') ? { ...e, base_height: 2.55 } as Element : e])) }));
      const opened = createGeometryStore();
      expect(opened.getState().loadFromCSV(asOlderWriter(first.getState().generateCSV())).notices.join('\n')).toContain(
        'Garage roof base height changed from 2.55 m to 2.3 m, because an earlier version put the roof one floor zone above its walls');
      expect(opened.getState().generateCSV()).toBe(saved);
    });

    it('a garage roof part stays on its walls under a room in the house roof; open takes one an earlier build lifted back down, eaves too, so it fits again', () => {
      const store = createGeometryStore();
      // States its terrain, so an older writer's open runs only the roof's fix (suburbanTerrainOnOpen has its own test).
      store.getState().setComplianceSettings({ Ventilation_terrain_class: 'Suburban' });
      store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
      const zoneId = store.getState().zones[0].id;
      // A garage 3 × 3, 1 m from the house: its own storey outline, its roof part fitted to its 2.3 m walls.
      const garage = [wall('Garage S', [9, 0], [12, 0]), wall('Garage E', [12, 0], [12, 3]), wall('Garage N', [12, 3], [9, 3]), wall('Garage W', [9, 3], [9, 0])]
        .map((e) => ({ ...e, height: 2.3 }) as Element);
      store.getState().addElements([...detached(), ...garage].map((e) => ({ ...e, id: undefined, zoneId })) as never);
      const garageRoof = drawRoofPart(store.getState(), { level: 0, at: { x: 10.5, y: 1.5 } } as RoofParameters);
      if ('problem' in garageRoof) throw new Error(garageRoof.problem);
      const bundle = getHemieBundle(store.getState().elementsById[garageRoof.anchorId]!)!.bundle_id;
      const parts = () => Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.bundle_id === bundle);
      const bases = parts().map((e) => num(e, 'base_height'));
      const placed = drawRoofPart(store.getState(), { level: 0, at, use: 'room', edges: gables, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 } as RoofParameters);
      if ('problem' in placed) throw new Error(placed.problem);
      expect(parts().map((e) => num(e, 'base_height'))).toEqual(bases);
      const first = createGeometryStore();
      first.getState().loadFromCSV(store.getState().generateCSV());
      const saved = first.getState().generateCSV();
      expect(createGeometryStore().getState().loadFromCSV(saved).notices).toEqual([]);
      // As an earlier build left it: every member 0.25 m up, the eaves it was fitted to too.
      first.setState((s) => ({ elementsById: Object.fromEntries(Object.entries(s.elementsById).map(([id, e]) => {
        const tag = getHemieBundle(e);
        if (tag?.bundle_id !== bundle) return [id, e];
        const p = tag.parameters as { eaves?: number } | undefined;
        const lifted = { ...e, base_height: num(e, 'base_height') + 0.25 } as Element;
        return [id, typeof p?.eaves === 'number'
          ? { ...lifted, extra_json: { ...e.extra_json, hemie_bundle: { ...tag, parameters: { ...p, eaves: p.eaves + 0.25 } } } } as Element
          : lifted];
      })) }));
      const lifted = Object.values(first.getState().elementsById);
      expect(roofOutlineChanged(lifted.find((e) => getHemieBundle(e)?.bundle_id === bundle && roofParameters(e))!, lifted)).toBe(true);
      const opened = createGeometryStore();
      expect(opened.getState().loadFromCSV(asOlderWriter(first.getState().generateCSV())).notices.join('\n')).toContain('base height changed from 2.55 m to 2.3 m');
      expect(opened.getState().generateCSV()).toBe(saved);
      const now = Object.values(opened.getState().elementsById);
      expect(now.filter((e) => roofParameters(e)).some((e) => roofOutlineChanged(e, now))).toBe(false);
      // Eaves the user typed apart from the lifted base stay, with their source; the planes still go down.
      const anchor = Object.values(first.getState().elementsById).find((e) => roofParameters(e)?.eaves === 2.55)!;
      first.setState((s) => ({ elementsById: { ...s.elementsById, [anchor.id]: { ...anchor, extra_json: { ...anchor.extra_json,
        hemie_bundle: { ...getHemieBundle(anchor)!, parameters: { ...roofParameters(anchor)!, eaves: 2.7 } } } } as Element } }));
      const reopened = createGeometryStore();
      reopened.getState().loadFromCSV(asOlderWriter(first.getState().generateCSV()));
      const kept = Object.values(reopened.getState().elementsById).find((e) => e.name === anchor.name)!;
      expect([num(kept, 'base_height'), roofParameters(kept)!.eaves]).toEqual([2.3, 2.7]);
      expect(reopened.getState().provenance[kept.id]?.['/hemie_bundle/parameters/eaves']).toBe('user');
    });

    it('open lowers a lifted garage roof part and draws an older house fit again in one notice, each moved once', () => {
      const store = createGeometryStore();
      store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
      const zoneId = store.getState().zones[0].id;
      const garage = [wall('Garage S', [9, 0], [12, 0]), wall('Garage E', [12, 0], [12, 3]), wall('Garage N', [12, 3], [9, 3]), wall('Garage W', [9, 3], [9, 0])]
        .map((e) => ({ ...e, height: 2.3 }) as Element);
      store.getState().addElements([...detached(), ...garage].map((e) => ({ ...e, id: undefined, zoneId })) as never);
      const garageRoof = drawRoofPart(store.getState(), { level: 0, at: { x: 10.5, y: 1.5 } } as RoofParameters);
      if ('problem' in garageRoof) throw new Error(garageRoof.problem);
      const garageBundle = getHemieBundle(store.getState().elementsById[garageRoof.anchorId]!)!.bundle_id;
      const placed = drawRoofPart(store.getState(), { level: 0, at, use: 'room', edges: gables, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 } as RoofParameters);
      if ('problem' in placed) throw new Error(placed.problem);
      const houseBundle = getHemieBundle(store.getState().elementsById[placed.anchorId]!)!.bundle_id;
      const first = createGeometryStore();
      first.getState().loadFromCSV(store.getState().generateCSV());
      const fitted = Object.values(first.getState().elementsById);
      const slope = fitted
        .find((e) => getHemieBundle(e)?.bundle_id === houseBundle && getHemieBundle(e)!.role.startsWith('slope') && e.coordinates.length >= 4 && !roofParameters(e))!;
      const top = Math.max(...slope.coordinates.map((q) => (q as { z?: number }).z ?? 0));
      // As an earlier build left it: the garage roof part 0.25 m up, eaves too; the house slope's top corners 0.4 m off the fit.
      first.getState().writeAs('derived', () => first.setState((s) => ({ elementsById: Object.fromEntries(Object.entries(s.elementsById).map(([id, e]) => {
        if (id === slope.id) return [id, { ...e, coordinates: e.coordinates.map((q) => ((q as { z?: number }).z === top ? { ...q, x: q.x + 0.4 } : q)) } as Element];
        const tag = getHemieBundle(e);
        if (tag?.bundle_id !== garageBundle) return [id, e];
        const p = tag.parameters as { eaves?: number } | undefined;
        const lifted = { ...e, base_height: num(e, 'base_height') + 0.25 } as Element;
        return [id, typeof p?.eaves === 'number'
          ? { ...lifted, extra_json: { ...e.extra_json, hemie_bundle: { ...tag, parameters: { ...p, eaves: p.eaves + 0.25 } } } } as Element
          : lifted];
      })) })));
      const before = Object.values(first.getState().elementsById);
      const opened = createGeometryStore();
      const { notices } = opened.getState().loadFromCSV(asOlderWriter(first.getState().generateCSV()));
      expect(notices).toHaveLength(1);
      expect(notices[0]).toContain('Roof 1 base height changed from 2.55 m to 2.3 m, because an earlier version put the roof one floor zone above its walls');
      expect(notices[0]).toContain('Vulcan drew Roof 2 again: an earlier version fitted it another way, or you edited it by hand before 9 December 2026. If you edited the roof by hand, edit it again.');
      const after = Object.values(opened.getState().elementsById);
      const at2 = (list: Element[], name: string) => list.find((e) => e.name === name)!;
      // The garage roof part goes down once, by the floor zone; the house roof takes the fit's planes.
      for (const e of before.filter((m) => getHemieBundle(m)?.bundle_id === garageBundle)) expect(num(at2(after, e.name), 'base_height')).toBeCloseTo(num(e, 'base_height') - 0.25, 6);
      for (const e of fitted.filter((m) => getHemieBundle(m)?.bundle_id === houseBundle)) expect(at2(after, e.name).coordinates).toEqual(e.coordinates);
      expect(roofParameters(after.find((e) => getHemieBundle(e)?.bundle_id === houseBundle && roofParameters(e))!)!.drawn).toBeUndefined();
      expect(roofParameters(after.find((e) => getHemieBundle(e)?.bundle_id === garageBundle && roofParameters(e))!)!.drawn).toBeUndefined();
      // Saved so, it opens with no notice.
      expect(createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV()).notices).toEqual([]);
    });

    it('a room in the roof over a two-storey house leaves a ground-floor garage roof as the user set it, a floor zone over its walls', () => {
      const store = createGeometryStore();
      store.getState().addZone({ name: 'Zone 1', floorArea: 80, height: 5.25, volume: 200 });
      const zoneId = store.getState().zones[0].id;
      const ground = detached().map((e) => ({ ...e, height: 2.75 }) as Element);
      const first = detached().map((e) => ({ ...e, name: `${e.name} 1`, coordinates: e.coordinates.map((q) => ({ ...q, z: 1 })), base_height: 2.75 }) as Element);
      const garage = [wall('Garage S', [9, 0], [12, 0]), wall('Garage E', [12, 0], [12, 3]), wall('Garage N', [12, 3], [9, 3]), wall('Garage W', [9, 3], [9, 0])]
        .map((e) => ({ ...e, height: 2.3 }) as Element);
      const flat = {
        name: 'Garage roof', type: 'BuildingElementOpaque', parent_element: null,
        coordinates: [{ x: 9, y: 0, z: 1 }, { x: 12, y: 0, z: 1 }, { x: 12, y: 3, z: 1 }, { x: 9, y: 3, z: 1 }],
        width: 3, height: 3, area: 9, pitch: 0, orientation360: 0, base_height: 2.55,
      } as unknown as Element;
      store.getState().addElements([...ground, ...first, ...garage, flat].map((e) => ({ ...e, id: undefined, zoneId })) as never);
      const placed = drawRoofPart(store.getState(), { level: 1, at, use: 'room', edges: { 'East 1': 'gable', 'Party 1': 'gable' }, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 } as RoofParameters);
      if ('problem' in placed) throw new Error(placed.problem);
      const roofOf = (s: typeof store) => num(Object.values(s.getState().elementsById).find((e) => e.name === 'Garage roof')!, 'base_height');
      expect(roofOf(store)).toBe(2.55);
      const opened = createGeometryStore();
      expect(opened.getState().loadFromCSV(store.getState().generateCSV()).notices.join('\n')).not.toContain('Garage roof');
      expect(roofOf(opened)).toBe(2.55);
    });

    it('one roof over a room shorter than it: each side one slope, its eaves level, and the walls under the eaves rise to them along the whole side', () => {
      // A semi 4 m wide and 8.9 m deep, its ridge along the 4 m, gables west and east (party).
      const house = () => [wall('S', [0, 0], [4, 0]), wall('E', [4, 0], [4, 8.9], 0, 'BuildingElementPartyWall'), wall('N', [4, 8.9], [0, 8.9]), wall('W', [0, 8.9], [0, 0])];
      const draw3d = (q: Partial<RoofParameters>, walls = house()) => {
        const { store } = room(walls, q);
        const { elementsById, floors } = store.getState();
        return buildGeometry3DPrimitives({ elementsById, elementIds: Object.keys(elementsById), floors, globalOrientationOffset: 0 });
      };
      const semi = { at: { x: 2, y: 4.45 }, edges: { W: 'gable', E: 'gable' }, kneeWallHeight: 0.9, maxCeilingHeight: 2.6, ceilingWidth: 3.4 } as const;
      const r2 = (n: number) => Math.round(n * 100) / 100;
      /** Along the eaves at plan y (0 south, 8.9 north): the slopes' feet and the tops of the walls under them, by x. */
      const eaves = (prims: ReturnType<typeof draw3d>, y: number) => {
        const slopes = prims.filter((p): p is Extract<typeof p, { kind: 'polygon-sloped' }> => p.kind === 'polygon-sloped' && p.points.some((q) => Math.abs(q[1] - y) < 1e-6));
        const walls = prims.flatMap((p): Array<[number, number, number]> => {
          if (p.kind === 'wall-segment' && Math.abs(p.start[1] - y) < 1e-6 && Math.abs(p.end[1] - y) < 1e-6) return [[Math.min(p.start[0], p.end[0]), Math.max(p.start[0], p.end[0]), r2(p.baseElevationM + p.heightM)]];
          return [];
        });
        return { slopes: new Set(slopes.map((p) => `${r2(p.baseElevationM)}@${p.pitchDeg}`)), top: (x: number) => Math.max(...walls.filter(([lo, hi]) => lo - 1e-6 <= x && x <= hi + 1e-6).map(([, , t]) => t)) };
      };
      // Common walls: the eaves at the knee wall top, 2.75 + 0.9 m: a full-length room; one 2.5 m long against the party gable or in the middle, loft beyond.
      for (const q of [{}, { roomLength: 2.5, roomPosition: 'E' }, { roomLength: 2.5 }]) {
        for (const y of [0, 8.9]) {
          const side = eaves(draw3d({ ...semi, roomWalls: 'common', ...q }), y);
          expect([...side.slopes]).toEqual(['3.65@31.72']);
          expect([0.1, 0.75, 1.4, 2, 2.6, 3.9].map(side.top)).toEqual(Array(6).fill(3.65));
        }
      }
      // Hipped at both ends (the 8 × 5 house), the room in the middle: the walls rise to the eaves under the hips' loft too.
      const front = eaves(draw3d({ maxCeilingHeight: 2.1, kneeWallHeight: 1.1, roomLength: 4 }, detached()), 0);
      expect(front.slopes.size).toBe(1);
      expect([0.1, 1, 3, 5, 7.9].map(front.top)).toEqual(Array(5).fill(Number([...front.slopes][0].split('@')[0])));
      // Set in, the eaves raised over the storey walls: the walls rise to them beside the void and the loft alike.
      const setIn = eaves(draw3d({ ...semi, roomWalls: 'set-in', roomWidth: 8.5, ceilingWidth: 3.4, roomLength: 2.5, roomPosition: 'E' }), 0);
      expect(setIn.slopes.size).toBe(1);
      const [foot] = [...setIn.slopes].map((s) => Number(s.split('@')[0]));
      expect(foot).toBeGreaterThan(2.75);
      expect([0.1, 0.75, 2, 3.9].map(setIn.top)).toEqual(Array(4).fill(foot));
    });

    it('the walls that close a loft rise to the roof in 3D: gable, party gable and half-hip ends, and under raised eaves; drawn as the roof\'s', () => {
      // Drawn only: HEM counts the loft as outside the envelope. Each face is [plan x, elevation, plan y].
      const house = () => [wall('S', [0, 0], [4, 0]), wall('E', [4, 0], [4, 8.9], 0, 'BuildingElementPartyWall'), wall('N', [4, 8.9], [0, 8.9]), wall('W', [0, 8.9], [0, 0])];
      const semi = { at: { x: 2, y: 4.45 }, edges: { W: 'gable', E: 'gable' } } as const;
      const r2 = (n: number) => Math.round(n * 100) / 100;
      const loftWalls = (walls: Element[], q: Partial<RoofParameters>) => {
        const { store } = room(walls, q);
        const { elementsById, floors } = store.getState();
        const prims = buildGeometry3DPrimitives({ elementsById, elementIds: Object.keys(elementsById), floors, globalOrientationOffset: 0 });
        // The walls drawn for a roof slope (a click selects the roof): not the roof part's own members' faces.
        const drawn = prims.filter((p) => (p.kind === 'wall-segment' || p.kind === 'planar-face') && p.closesLoft);
        return drawn.map((p) => [p.elementType === 'BuildingElementPartyWall' ? 'party' : 'wall', p.kind === 'wall-segment'
          ? JSON.stringify([p.start.map(r2), p.end.map(r2), r2(p.baseElevationM), r2(p.baseElevationM + p.heightM)])
          : p.kind === 'planar-face' ? JSON.stringify(p.points.map((v) => v.map(r2)).sort((x, y) => x[0] - y[0] || x[2] - y[2] || x[1] - y[1])) : '']).sort();
      };
      // A loft at 45° over walls 2.5 m tall: a triangle at each end up to the 6.95 m ridge, the party gable in the party wall's style.
      expect(loftWalls(house(), { ...semi, use: 'loft' })).toEqual([
        ['party', '[[4,2.5,0],[4,2.5,4.45],[4,6.95,4.45]]'],
        ['party', '[[4,2.5,4.45],[4,6.95,4.45],[4,2.5,8.9]]'],
        ['wall', '[[0,2.5,0],[0,2.5,4.45],[0,6.95,4.45]]'],
        ['wall', '[[0,2.5,4.45],[0,6.95,4.45],[0,2.5,8.9]]'],
      ].sort());
      // Open to an extension with a flat roof at the storey's top: no wall is under the middle of that gable, and it closes over the flat roof's edge.
      const flat = { ...wall('Flat', [4, 3], [7, 3]), pitch: 0, height: 3, width: 3, area: 9, base_height: 2.5, is_unheated_pitched_roof: false, coordinates: [[4, 3], [7, 3], [7, 6], [4, 6]].map(([x, y]) => ({ x, y, z: 1 })) } as unknown as Element;
      const open = [wall('S', [0, 0], [4, 0]), wall('E', [4, 0], [4, 3]), wall('XS', [4, 3], [7, 3]), wall('XE', [7, 3], [7, 6]), wall('XN', [7, 6], [4, 6]), wall('E2', [4, 6], [4, 8.9]), wall('N', [4, 8.9], [0, 8.9]), wall('W', [0, 8.9], [0, 0]), flat];
      const east = loftWalls(open, { at: { x: 2, y: 4.45 }, edges: { W: 'gable', E: 'gable', E2: 'gable', Flat: 'gable' }, use: 'loft' }).map(([, f]) => f).filter((f) => f.startsWith('[[4,'));
      expect(east).toEqual(['[[4,2.5,0],[4,2.5,3],[4,5.5,3]]', '[[4,2.5,3],[4,5.5,3],[4,2.5,4.45],[4,6.95,4.45]]', '[[4,2.5,4.45],[4,6.95,4.45],[4,2.5,6],[4,5.4,6]]', '[[4,2.5,6],[4,5.4,6],[4,2.5,8.9]]']);
      // A room 2.5 m long against the party gable, eaves raised to 3.65 m: the west end rises from the eaves to the 6.4 m ridge;
      // under the loft's eaves a strip, from the top of the storey wall (2.5 m, the 0.25 m floor zone under the loft) up; at the party end only the loft over the flat ceiling, above the room's own gable (5.35 m).
      expect(loftWalls(house(), { ...semi, kneeWallHeight: 0.9, maxCeilingHeight: 2.6, ceilingWidth: 3.4, roomLength: 2.5, roomPosition: 'E' })).toEqual([
        ['party', '[[4,5.35,2.75],[4,5.35,4.45],[4,6.4,4.45]]'],
        ['party', '[[4,5.35,4.45],[4,6.4,4.45],[4,5.35,6.15]]'],
        ['wall', '[[0,0],[1.5,0],2.5,3.65]'],
        ['wall', '[[1.5,8.9],[0,8.9],2.5,3.65]'],
        ['wall', '[[0,2.5,0],[0,3.65,0],[0,2.5,4.45],[0,6.4,4.45]]'],
        ['wall', '[[0,2.5,4.45],[0,6.4,4.45],[0,2.5,8.9],[0,3.65,8.9]]'],
      ].sort());
      // A front wall in two pieces: the strip under the loft's eaves over both.
      const split = () => [wall('S', [0, 0], [1, 0]), wall('S2', [1, 0], [4, 0]), ...house().slice(1)];
      expect(loftWalls(split(), { ...semi, kneeWallHeight: 0.9, maxCeilingHeight: 2.6, ceilingWidth: 3.4, roomLength: 2.5, roomPosition: 'E' }).filter(([, f]) => f.endsWith(',2.5,3.65]'))).toEqual([
        ['wall', '[[0,0],[1,0],2.5,3.65]'],
        ['wall', '[[1,0],[1.5,0],2.5,3.65]'],
        ['wall', '[[1.5,8.9],[0,8.9],2.5,3.65]'],
      ]);
      // Hipped all round: no gable, the eaves on the walls, so nothing.
      expect(loftWalls(detached(), { use: 'loft' })).toEqual([]);
      // A half-hip 1 m up the east end: the gable rises to the hip's foot, and under it.
      expect(loftWalls(detached(), { use: 'loft', edges: { East: 'half-hip', Party: 'gable' }, halfHipHeight: 1 }).filter(([, f]) => f.includes('[8,') || f.startsWith('[[8,'))).toEqual([
        ['wall', '[[8,1],[8,4],2.5,3.5]'],
        ['wall', '[[8,2.5,0],[8,2.5,1],[8,3.5,1]]'],
        ['wall', '[[8,2.5,4],[8,3.5,4],[8,2.5,5]]'],
      ]);
    });

    it('a loft wall is drawn under the roof only: not against the house a lean-to abuts, and on the wall line under an overhang', () => {
      const r2 = (n: number) => Math.round(n * 100) / 100;
      /** The walls drawn to close lofts, each as its roof's name and [plan x, elevation, plan y] points or [start, end, bottom, top]. */
      const closing = (els: Element[], roof?: Partial<RoofParameters> & { at: { x: number; y: number } }) => {
        const store = createGeometryStore();
        store.getState().addElements(els.map((e) => ({ ...e, id: undefined })) as never);
        if (roof) {
          const placed = drawRoofPart(store.getState(), { level: 0, use: 'loft', ...roof } as RoofParameters);
          if ('problem' in placed) throw new Error(placed.problem);
        }
        const { elementsById, floors } = store.getState();
        return buildGeometry3DPrimitives({ elementsById, elementIds: Object.keys(elementsById), floors, globalOrientationOffset: 0 })
          .flatMap((p) => (p.kind === 'wall-segment' && p.closesLoft ? [[elementsById[p.elementId].name, JSON.stringify([p.start, p.end, r2(p.baseElevationM), r2(p.baseElevationM + p.heightM)])]]
            : p.kind === 'planar-face' && p.closesLoft ? [[elementsById[p.elementId].name, JSON.stringify(p.points.map((v) => v.map(r2)).sort((x, y) => x[0] - y[0] || x[2] - y[2] || x[1] - y[1]))]] : []))
          .sort();
      };
      const house = () => [wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 5]), wall('Rear', [8, 5], [0, 5]), wall('Party', [0, 5], [0, 0])];
      const upper = () => [wall('Front 1', [0, 0], [8, 0], 1), wall('East 1', [8, 0], [8, 5], 1), wall('Rear 1', [8, 5], [0, 5], 1), wall('Party 1', [0, 5], [0, 0], 1)];
      const wing = () => [wall('Wing S', [8, 1], [11, 1]), wall('Wing E', [11, 1], [11, 4]), wall('Wing N', [11, 4], [8, 4])];
      // A lean-to drawn by hand over the wing, unheated, rising 15° to the house's east wall (3.3 m there).
      const leanTo = { ...wall('Lean-to roof', [11, 4], [11, 1]), coordinates: [{ x: 11, y: 4, z: 1 }, { x: 11, y: 1, z: 1 }, { x: 8, y: 1, z: 1 }, { x: 8, y: 4, z: 1 }], pitch: 15, orientation360: 90, base_height: 2.5, is_unheated_pitched_roof: true, width: 3, height: 3.1 } as unknown as Element;
      // Its two side walls rise to it; nothing on the house's wall (x 8): the house roof beyond it, or the storey above, rises higher.
      const cheeks = [
        ['Lean-to roof', '[[8,2.5,1],[8,3.3,1],[11,2.5,1]]'],
        ['Lean-to roof', '[[8,2.5,4],[8,3.3,4],[11,2.5,4]]'],
      ];
      const oneStorey = closing([...house(), ...wing(), leanTo], { at: { x: 4, y: 2.5 }, edges: { East: 'gable', Party: 'gable' } });
      expect(oneStorey.filter(([name]) => name === 'Lean-to roof')).toEqual(cheeks);
      // The house's own east gable still rises over the lean-to, to its 5 m ridge.
      expect(oneStorey.filter(([name, f]) => name !== 'Lean-to roof' && f.startsWith('[[8,'))).toEqual([
        ['Roof 1 Front slope', '[[8,2.5,0],[8,2.5,2.5],[8,5,2.5]]'],
        ['Roof 1 Rear slope', '[[8,2.5,2.5],[8,5,2.5],[8,2.5,5]]'],
      ]);
      expect(closing([...house(), ...upper(), ...wing(), leanTo])).toEqual(cheeks);
      // A mono roof part on the wing against a two-storey house: its side walls only.
      expect(closing([...house(), ...upper(), ...wing()], { at: { x: 10, y: 2.5 }, edges: { 'Wing S': 'gable', 'Wing N': 'gable' } })).toEqual([
        ['Roof 1 Wing E slope', '[[8,2.5,1],[8,5.5,1],[11,2.5,1]]'],
        ['Roof 1 Wing E slope', '[[8,2.5,4],[8,5.5,4],[11,2.5,4]]'],
      ]);
      // A slope drawn by hand 0.3 m past the end walls: each end wall rises to it on its own line, to 5 m.
      const overhung = { ...wall('Hand roof', [-0.3, 0], [8.3, 0]), coordinates: [{ x: -0.3, y: 0, z: 1 }, { x: 8.3, y: 0, z: 1 }, { x: 8.3, y: 2.5, z: 1 }, { x: -0.3, y: 2.5, z: 1 }], pitch: 45, orientation360: 180, base_height: 2.5, is_unheated_pitched_roof: true, width: 8.6, height: 3.5 } as unknown as Element;
      // A wall set in 0.25 m behind the west end wall, under the same overhang: only the wall nearest the edge rises.
      expect(closing([...house(), wall('Set in', [0.25, 2.5], [0.25, 0]), overhung])).toEqual([
        ['Hand roof', '[[0,2.5,0],[0,2.5,2.5],[0,5,2.5]]'],
        ['Hand roof', '[[8,2.5,0],[8,2.5,2.5],[8,5,2.5]]'],
      ]);
      // A flat roof from the verge on, at the walls' top or a storey higher, stands in for no wall: the end wall is there and closes the gable.
      for (const z of [1, 2]) {
        const flat = { ...wall('Flat', [8.3, 1], [11, 1], z), pitch: 0, base_height: 3, coordinates: [[8.3, 1], [11, 1], [11, 4], [8.3, 4]].map(([x, y]) => ({ x, y, z })), is_unheated_pitched_roof: false } as unknown as Element;
        expect(closing([...house(), overhung, flat])).toEqual(closing([...house(), overhung]));
      }
    });

    describe('a roof above its walls', () => {
      // A two-storey house and a garage 3 × 3 against its east wall, its own walls 2.3 m.
      const garageWalls = () => [wall('Garage S', [8, 0], [11, 0]), wall('Garage E', [11, 0], [11, 3]), wall('Garage N', [11, 3], [8, 3])]
        .map((e) => ({ ...e, height: 2.3 }) as Element);
      const plane = (name: string, base: number, pts: Array<[number, number]>, extra: object = {}) => ({
        name, type: 'BuildingElementOpaque', parent_element: null, coordinates: pts.map(([x, y]) => ({ x, y, z: 1 })),
        width: 3, height: 3, area: 9, pitch: 0, orientation360: 0, base_height: base, ...extra,
      }) as unknown as Element;
      const garageRoof = [[8, 0], [11, 0], [11, 3], [8, 3]] as Array<[number, number]>;
      const model = (extra: Element[], walls = garageWalls()) => {
        const store = createGeometryStore();
        store.getState().addZone({ name: 'Zone 1', floorArea: 80, height: 5.25, volume: 200 });
        const zoneId = store.getState().zones[0].id;
        const ground = detached().map((e) => ({ ...e, height: 2.75 }) as Element);
        const upper = detached().map((e) => ({ ...e, name: `${e.name} 1`, coordinates: e.coordinates.map((q) => ({ ...q, z: 1 })), base_height: 2.75 }) as Element);
        store.getState().addElements([...ground, ...upper, ...walls, ...extra].map((e) => ({ ...e, id: undefined, zoneId })) as never);
        const byName = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!;
        const warnings = (name: string) => store.getState().validateElement(byName(name), store.getState().elementsById).warnings
          .filter((w) => w.fix === 'rest_on_walls').map((w) => compactElementMessage(w.message, byName(name)));
        return { store, byName, warnings };
      };

      it('warns on a garage roof a storey copy left a floor zone up, and Rest on walls puts it down with its roof window', () => {
        const { store, byName, warnings } = model([
          plane('Garage roof', 2.55, garageRoof),
          { ...plane('Garage roof window', 2.55, [[9, 1], [10, 1], [10, 2], [9, 2]]), type: 'BuildingElementTransparent', parent_element: 'Garage roof' } as Element,
        ]);
        expect(warnings('Garage roof')).toEqual(['Garage roof sits 0.25 m above its walls. Lower the roof onto its walls.']);
        // Its base is also below its storey's floor: the walls under it judge it, so the base says one thing.
        expect(store.getState().validateElement(byName('Garage roof'), store.getState().elementsById).warnings.filter((w) => w.fieldKey === 'base_height')).toHaveLength(1);
        const elements = Object.values(store.getState().elementsById);
        const moved = restRoofOnWalls(byName('Garage roof'), elements, withEffectiveStoreyHeights(store.getState().floors, elements));
        store.getState().updateElementsBulk(moved);
        expect(['Garage roof', 'Garage roof window'].map((name) => num(byName(name), 'base_height'))).toEqual([2.3, 2.3]);
        expect(warnings('Garage roof')).toEqual([]);
      });

      it('does not warn on a roof on its walls, on a flat roof behind a parapet, or on a roof on walls of its own storey', () => {
        expect(model([plane('Garage roof', 2.3, garageRoof)]).warnings('Garage roof')).toEqual([]);
        // The walls run up past the deck to make the parapet.
        expect(model([plane('Garage roof', 2.6, garageRoof)], garageWalls().map((e) => ({ ...e, height: 2.9 }) as Element)).warnings('Garage roof')).toEqual([]);
        // The parapet drawn as short walls on the storey above, on the walls the deck rests on.
        const parapet = garageWalls().map((e) => ({ ...e, name: `${e.name} parapet`, coordinates: e.coordinates.map((q) => ({ ...q, z: 1 })), base_height: 2.3, height: 0.6 }) as Element);
        expect(model([plane('Garage roof', 2.3, garageRoof), ...parapet]).warnings('Garage roof')).toEqual([]);
        // A roof on walls of its own storey, as a dormer's roof on its cheeks.
        const cheeks = garageWalls().map((e) => ({ ...e, name: `${e.name} cheek`, coordinates: e.coordinates.map((q) => ({ ...q, z: 1 })), base_height: 2.3, height: 1.2 }) as Element);
        expect(model([plane('Garage roof', 3.5, garageRoof), ...cheeks]).warnings('Garage roof')).toEqual([]);
      });

      it('blames walls saved at base 0 upstairs, not the roof: open puts them on the storey below, and the roof does not warn', () => {
        // A Standard External Wall preset fault: every first-floor wall saved at base 0.
        const ring = (level: number, height: number, x0 = 0) => detached().map((e) => ({ ...e, name: `${e.name} ${level}${x0 ? ' apart' : ''}`, height, base_height: 0,
          coordinates: e.coordinates.map((q) => ({ ...q, x: q.x + x0, z: level })) }) as Element);
        const file = (upper: Element[]) => {
          const store = createGeometryStore();
          store.getState().addZone({ name: 'Zone 1', floorArea: 80, height: 6, volume: 240 });
          const zoneId = store.getState().zones[0].id;
          const roofOver = { name: 'Main roof', type: 'BuildingElementOpaque', parent_element: null, coordinates: [[0, 0], [8, 0], [8, 5], [0, 5]].map(([x, y]) => ({ x: x + (upper[0]!.coordinates[0]!.x > 8 ? 20 : 0), y, z: 2 })),
            width: 8, height: 5, area: 40, pitch: 0, orientation360: 0, base_height: 6 } as unknown as Element;
          store.getState().addElements([...ring(0, 3.5), ...upper, roofOver].map((e) => ({ ...e, id: undefined, zoneId })) as never);
          return store;
        };
        // As saved, the roof is not blamed for the walls under it standing in the ground storey.
        const saved = file(ring(1, 2.5));
        const { elementsById } = saved.getState();
        const roofSaved = Object.values(elementsById).find((e) => e.name === 'Main roof')!;
        expect(saved.getState().validateElement(roofSaved, elementsById).warnings.filter((w) => w.fix === 'rest_on_walls')).toEqual([]);
        const opened = createGeometryStore();
        const { notices } = opened.getState().loadFromCSV(asOlderWriter(saved.getState().generateCSV()));
        const all = () => Object.values(opened.getState().elementsById);
        expect(all().filter((e) => e.name.endsWith(' 1')).map((e) => num(e, 'base_height'))).toEqual([3.5, 3.5, 3.5, 3.5]);
        expect(notices.join('\n')).toContain('Front 1');
        const roof = all().find((e) => e.name === 'Main roof')!;
        expect(opened.getState().validateElement(roof, opened.getState().elementsById).warnings.filter((w) => w.fix === 'rest_on_walls')).toEqual([]);
        // Saved and opened again: no notice, nothing moves.
        const resaved = opened.getState().generateCSV();
        const again = createGeometryStore();
        expect(again.getState().loadFromCSV(resaved).notices).toEqual([]);
        expect(again.getState().generateCSV()).toBe(resaved);
        // A storey drawn beside the ground storey, not over it, stays where it was saved.
        const apart = createGeometryStore();
        apart.getState().loadFromCSV(file(ring(1, 2.5, 20)).getState().generateCSV());
        expect(Object.values(apart.getState().elementsById).filter((e) => e.name.endsWith(' 1 apart')).map((e) => num(e, 'base_height'))).toEqual([0, 0, 0, 0]);
      });

      it('does not warn on a roof with a room in the roof under it', () => {
        const store = createGeometryStore();
        store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
        const zoneId = store.getState().zones[0].id;
        store.getState().addElements(detached().map((e) => ({ ...e, id: undefined, zoneId })) as never);
        const placed = drawRoofPart(store.getState(), { level: 0, at, use: 'room', edges: gables, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 } as RoofParameters);
        if ('problem' in placed) throw new Error(placed.problem);
        const { elementsById } = store.getState();
        expect(Object.values(elementsById).flatMap((e) => store.getState().validateElement(e, elementsById).warnings.filter((w) => w.fix === 'rest_on_walls'))).toEqual([]);
      });
    });

    it('set in: pitch from the measurements; room, void and ceiling slopes, sheltered knee walls, gables between them', () => {
      // w 5, wᵢ 2.8, h_v 2.1, w_c 0.8, h_w 1.1: tan θ = 2(2.1 − 1.1)/(2.8 − 0.8) = 1.
      // The physical pitch the measurements give, not HEM:EPC's (which adds its 0.25 m floor gap): HEM:EPC accepts this room.
      const { of, all } = room(detached(), { edges: gables, roomWalls: 'set-in', roomWidth: 2.8, maxCeilingHeight: 2.1, ceilingWidth: 0.8, kneeWallHeight: 1.1 });
      expect(of('slope').map((m) => num(m, 'pitch'))).toEqual([45, 45]);
      expect(of('slope').every((m) => (m as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof === false)).toBe(true);
      expect(of('void')).toHaveLength(2);
      expect(of('over')).toHaveLength(2);
      expect([...of('void'), ...of('over')].every((m) => (m as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof)).toBe(true);
      // The storey under the room keeps its 2.5 m ceiling: its walls take the 0.25 m floor zone,
      // and the roof moves up with them.
      expect(all().filter((e) => !getHemieBundle(e)).map((e) => num(e, 'height'))).toEqual([2.75, 2.75, 2.75, 2.75]);
      // The slope rises from the eaves on the walls (1.1 m in, at 45°, it is 1.1 m up).
      expect(of('void').map((m) => num(m, 'base_height'))).toEqual([2.75, 2.75]);
      expect(of('slope').map((m) => num(m, 'base_height'))).toEqual([3.85, 3.85]);
      expect(of('over').map((m) => num(m, 'base_height'))).toEqual([4.85, 4.85]);
      const knees = of('knee');
      // A wall to unheated space keeps its moved base in `_base_height`, as every cascade writes it.
      expect(knees.map((k) => [k.type, num(k, 'height'), num(k, '_base_height') ?? num(k, 'base_height'), k.coordinates[0].z])).toEqual([
        ['BuildingElementAdjacentUnconditionedSpace_Simple', 1.1, 2.75, 1],
        ['BuildingElementAdjacentUnconditionedSpace_Simple', 1.1, 2.75, 1],
      ]);
      const gable = of('gable');
      expect(gable).toHaveLength(2);
      // Between the knee walls (2.8 m), up to the flat ceiling at 2.1 m.
      expect(gable.map((g) => num(g, 'width'))).toEqual([2.8, 2.8]);
      const profile = (gable[0].extra_json as { geometry_face: { top_profile: Array<{ h: number }> } }).geometry_face.top_profile;
      expect(Math.max(...profile.map((q) => q.h))).toBeCloseTo(2.1, 6);
      expect(Math.min(...profile.map((q) => q.h))).toBeCloseTo(1.1, 6);
      // The room's walls do not change the outline under the roof.
      expect(storeyOutline(all(), 0, at)!.edges.every((e) => e.fixed === null)).toBe(true);
    });

    it('set in, the slope meeting the floor short of the storey walls: the eaves stay, and the void runs from them to the knee wall tops', () => {
      // A 7 m deep semi; wᵢ 4.0, h_v 2.4, h_w 1.0, w_c 1.0: tan θ = 2(1.4)/3, so a slope from the
      // eaves would pass 0.4 m over the knee wall tops, 1.5 m in.
      const deep = () => [wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 7]), wall('Rear', [8, 7], [0, 7]), wall('Party', [0, 7], [0, 0])];
      const { of } = room(deep(), { at: { x: 4, y: 3.5 }, edges: gables, roomWalls: 'set-in', roomWidth: 4, maxCeilingHeight: 2.4, ceilingWidth: 1, kneeWallHeight: 1 });
      const pitch = (Math.atan(2.8 / 3) * 180) / Math.PI;
      expect(of('slope').map((m) => num(m, 'pitch'))).toEqual([pitch, pitch].map((x) => Math.round(x * 100) / 100));
      // The room's slope from the knee wall tops to the max height; the void from the eaves, at atan(1.0/1.5).
      expect(of('void').map((m) => [num(m, 'base_height'), num(m, 'pitch')])).toEqual([[2.75, 33.69], [2.75, 33.69]]);
      expect(of('slope').map((m) => num(m, 'base_height'))).toEqual([3.75, 3.75]);
      expect(of('over').map((m) => num(m, 'base_height'))).toEqual([5.15, 5.15]);
      expect(of('knee').map((k) => [num(k, 'height'), k.coordinates[0].y])).toEqual([[1, 1.5], [1, 5.5]]);
      const profile = (of('gable')[0].extra_json as { geometry_face: { top_profile: Array<{ h: number }> } }).geometry_face.top_profile;
      expect([Math.min(...profile.map((q) => q.h)), Math.max(...profile.map((q) => q.h))]).toEqual([1, 2.4]);
    });

    it('common: the storey walls run on up as external knee walls; the eaves rise by the knee height', () => {
      // What is set on a storey wall, its layers included, is on the room's walls that continue it.
      const wall_layers = [{ material: 'Brick', thickness_mm: 210 }];
      const { of } = room(detached().map((e) => ({ ...e, extra_json: { wall_layers } }) as Element), { edges: gables, roomWalls: 'common', maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
      expect([...of('knee'), ...of('gable')].map((m) => m.extra_json?.wall_layers)).toEqual([wall_layers, wall_layers, wall_layers, wall_layers]);
      // tan θ = 2(2.1 − 1.1)/5.
      expect(num(of('slope')[0], 'pitch')).toBeCloseTo((Math.atan(0.4) * 180) / Math.PI, 1);
      expect(of('void')).toHaveLength(0);
      expect(of('over')).toHaveLength(0);
      expect(of('slope').map((m) => num(m, 'base_height'))).toEqual([3.85, 3.85]);
      expect(of('knee').map((k) => [k.type, num(k, 'width')])).toEqual([['BuildingElementOpaque', 8], ['BuildingElementOpaque', 8]]);
      expect(of('gable').map((g) => num(g, 'width'))).toEqual([5, 5]);
    });

    it('a room with no flat ceiling, its slopes meeting at the max ceiling height: each gable top runs in order, on a plan at a bearing to the centimetre', () => {
      // The ridge is at the max ceiling height, so the cut at that height falls a hair either side
      // of it: those points once saved three tops at one distance along the gable.
      const bad: string[] = [];
      for (const turn of [0, 22.6, 61.3]) for (const hv of [2.2, 3.15]) for (const w of [3.4, 4.1, 5.83]) {
        const c = Math.cos((turn * Math.PI) / 180);
        const s = Math.sin((turn * Math.PI) / 180);
        const pt = (x: number, y: number): [number, number] => [Math.round((x * c - y * s) * 100) / 100, Math.round((x * s + y * c) * 100) / 100];
        const [a, b, d, e] = [pt(-w / 2, -2.9), pt(w / 2, -2.9), pt(w / 2, 2.9), pt(-w / 2, 2.9)];
        const walls = [wall('Front', a, b, 0, 'BuildingElementPartyWall'), wall('East', b, d), wall('Rear', d, e, 0, 'BuildingElementPartyWall'), wall('Party', e, a)];
        const { of } = room(walls, { at: { x: 0, y: 0 }, edges: { Front: 'gable', Rear: 'gable' }, roomWalls: 'common', maxCeilingHeight: hv, kneeWallHeight: 0 });
        for (const g of of('gable')) {
          const top = (g.extra_json?.geometry_face as { top_profile: Array<{ t: number; h: number }> }).top_profile;
          if (wallFaceProblem(top, [{ t: 0, h: 0 }, { t: 1, h: 0 }], num(g, 'width'))) bad.push(`${turn} ${hv} ${w} ${JSON.stringify(top)}`);
        }
      }
      expect(bad).toEqual([]);
    });

    it.each([[6, 2], [49, 3]])('a side gable keeps its corner where the slopes meet, on a plan at %s° to %s decimals', (turn, decimals) => {
      // Gable side and end, 2.3 m and 3.4 m, eaves on the other two: at 40° the side is 2.3 × tan 40° tall for 1.1 m, then falls to the rear.
      const [c, s] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
      const pt = (x: number, y: number): [number, number] => [Number((1.234 + x * c - y * s).toFixed(decimals)), Number((-2.345 + x * s + y * c).toFixed(decimals))];
      const [a, b, d, e] = [pt(0, 0), pt(2.3, 0), pt(2.3, 3.4), pt(0, 3.4)];
      const [x, y] = pt(1.15, 1.7);
      const store = createGeometryStore();
      store.getState().addZone({ name: 'Dwelling', floorArea: 7.8, height: 2.4, volume: 18.8 } as never);
      const zoneId = store.getState().zones[0]!.id;
      store.getState().addElements([wall('Front', a, b), wall('Side', b, d), wall('Rear', d, e), wall('West', e, a)].map((w) => ({ ...w, zoneId })) as never);
      expect(drawRoofPart(store.getState(), { level: 0, at: { x, y }, pitchChoice: 40, use: 'vaulted', edges: { Front: 'gable', Side: 'gable' } } as never)).not.toHaveProperty('problem');
      const side = Object.values(store.getState().elementsById).find((w) => w.name === 'Roof 1 Side gable')!;
      expect((side as { area?: number }).area).toBeCloseTo(2.3 * Math.tan((40 * Math.PI) / 180) * (1.1 + 1.15), 1);
    });

    it('open puts a gable top saved with points at one distance along the wall back in order, and lists it', () => {
      const store = zonedRoom(detached(), { edges: gables, roomWalls: 'common', maxCeilingHeight: 2.2, kneeWallHeight: 0 });
      const saved = store.getState().generateCSV();
      const ridge = '{""t"":0.5,""h"":2.2}';
      expect(saved.split(ridge)).toHaveLength(3);
      // As an earlier version saved it: three points at the ridge, on each gable.
      const old = asOlderWriter(saved.replaceAll(ridge, `${ridge},${ridge},${ridge}`));
      const opened = createGeometryStore();
      const { notices } = opened.getState().loadFromCSV(old);
      const gableTops = Object.values(opened.getState().elementsById).filter((e) => getHemieBundle(e)?.role.startsWith('gable:'))
        .map((g) => [g.name, (g.extra_json?.geometry_face as { top_profile: unknown }).top_profile]);
      expect(gableTops).toEqual(['Roof 1 East gable', 'Roof 1 Party gable'].map((name) => [name, [{ t: 0, h: 0 }, { t: 0.5, h: 2.2 }, { t: 1, h: 0 }]]));
      expect(notices.join('\n')).toContain('Roof 1 East gable top edge is now without 2 repeated points, because an earlier version saved them at one place along the wall');
      expect(createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV()).notices).toEqual([]);
    });

    it('a shorter room: in the middle, loft at its ends, walls to the loft facing it, the roof area kept and its floor counted once', () => {
      const planArea = (ring: Array<{ x: number; y: number }>) => Math.abs(ring.reduce((s, q, i) => s + q.x * ring[(i + 1) % ring.length].y - ring[(i + 1) % ring.length].x * q.y, 0)) / 2;
      const p = { edges: gables, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 };
      const full = room(detached(), p);
      const short = room(detached(), { ...p, roomLength: 4 });
      const slopes = (members: Element[]) => members.filter((m) => (m.coordinates?.length ?? 0) >= 3);
      const area = (members: Element[]) => slopes(members).reduce((s, m) => s + planArea(m.coordinates), 0);
      expect(area(short.members())).toBeCloseTo(area(full.members()), 6);
      // The room runs x 2 to 6 of the 8 m ridge: its slopes there, loft 2 m at each end.
      expect(short.of('slope').map((m) => planArea(m.coordinates))).toEqual([10, 10]);
      expect(short.of('slope').every((m) => (m as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof === false)).toBe(true);
      expect(short.of('loft').map((m) => planArea(m.coordinates))).toEqual([5, 5, 5, 5]);
      expect(short.of('loft').every((m) => (m as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof === true)).toBe(true);
      // Its slopes are the roof's: the same pitch and eaves.
      expect(new Set(slopes(short.members()).map((m) => num(m, 'pitch'))).size).toBe(1);
      expect(short.of('knee').map((k) => [num(k, 'width'), Math.min(...k.coordinates.map((q) => q.x))])).toEqual([[4, 2], [4, 2]]);
      // No gable on the house's end walls: the loft is there. A wall to the loft at each end of the room, facing it.
      const ends = short.of('gable');
      expect(ends.map((g) => [g.type, num(g, 'width'), g.coordinates[0].x, num(g, 'orientation360')]).sort((x, y) => Number(x[2]) - Number(y[2]))).toEqual([
        ['BuildingElementAdjacentUnconditionedSpace_Simple', 5, 2, 270],
        ['BuildingElementAdjacentUnconditionedSpace_Simple', 5, 6, 90],
      ]);
      expect(ends.map((g) => g.name).sort()).toEqual(['Roof 1 wall to the loft', 'Roof 1 wall to the loft 2']);
      expect(ends.map((g) => getHemieBundle(g)!.role).sort()).toEqual(['gable:loft', 'gable:loft:2']);
      const profile = (ends[0].extra_json as { geometry_face: { top_profile: Array<{ h: number }> } }).geometry_face.top_profile;
      expect([Math.min(...profile.map((q) => q.h)), Math.max(...profile.map((q) => q.h))]).toEqual([1.1, 2.1]);
      // The room's floor: its own length only.
      const floor = (all: Element[]) => roofPartSpaces(all).map((s) => s.floorArea);
      expect(floor(full.all())).toEqual([40]);
      expect(floor(short.all())).toEqual([20]);
      // Too long: a problem, as the width is.
      expect(fitRoofPart(storeyOutline(detached(), 0, at)!, { level: 0, at, use: 'room', ...p, roomLength: 8.5 }))
        .toEqual({ problem: 'Make the length more than 0 and at most the roof length (8 m).' });
      // The full length is no shorter room.
      expect(room(detached(), { ...p, roomLength: 8 }).of('gable').map((g) => g.type)).toEqual(['BuildingElementOpaque', 'BuildingElementOpaque']);
    });

    it('a shorter room under a mono roof keeps its high back wall over its own length', () => {
      // Mono: the front is the eaves, the rear the high wall; the room runs x 2 to 6.
      const { of } = room(detached(), { edges: { East: 'gable', Rear: 'gable', Party: 'gable' }, maxCeilingHeight: 2.1, kneeWallHeight: 1.1, roomLength: 4 });
      const gable = of('gable');
      const back = gable.filter((g) => getHemieBundle(g)!.role === 'gable:Rear');
      expect(back.map((g) => [g.type, num(g, 'width'), Math.min(...g.coordinates.map((q) => q.x)), Math.max(...g.coordinates.map((q) => q.x))])).toEqual([['BuildingElementOpaque', 4, 2, 6]]);
      expect(gable.filter((g) => g.type === 'BuildingElementAdjacentUnconditionedSpace_Simple')).toHaveLength(2);
      // The house's side walls are the loft's.
      expect(gable.some((g) => ['gable:East', 'gable:Party'].includes(getHemieBundle(g)!.role))).toBe(false);
    });

    it('a knee wall height typed on the wall stays through a refit, a set-in change and a wall rename; a part edit that takes the wall away says so; a new part height sets every knee wall', () => {
      const { store, of, all, members } = room(detached(), { edges: gables, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
      // The anchor: the first slope drawn, a void slope once the walls are set in.
      const anchor = () => members().find((m) => roofParameters(m))!;
      const notices: string[] = [];
      const redraw = (next: Partial<RoofParameters>) => {
        const drawn = drawRoofPart(store.getState(), { ...roofParameters(anchor())!, ...next }, anchor());
        if ('problem' in drawn) throw new Error(drawn.problem);
        notices.push(...(drawn.notes ?? []));
      };
      // South first: the front knee wall, then the rear.
      const knees = () => of('knee').sort((a, b) => a.coordinates[0].y - b.coordinates[0].y);
      const heights = () => knees().map((k) => num(k, 'height'));
      const typed = () => knees().map((k) => (k as { _heightUserOverride?: boolean })._heightUserOverride === true);
      // A height with no marker is the drawing's: a refit draws it again at the part's height.
      store.getState().updateElement(knees()[0]!.id, { height: 1.4 });
      redraw({});
      expect(heights()).toEqual([1.1, 1.1]);
      // One the user typed on the wall (the wall form writes the marker) stays.
      store.getState().updateElement(knees()[0]!.id, { height: 1.4, _heightUserOverride: true } as never);
      redraw({});
      expect([heights(), knees().map((k) => num(k, 'area'))]).toEqual([[1.4, 1.1], [11.2, 8.8]]);
      redraw({ maxCeilingHeight: 2.3 });
      expect(heights()).toEqual([1.4, 1.1]);
      // Set in, then common again: the knee walls take new roles, and the typed height goes with its side.
      redraw({ roomWalls: 'set-in', roomWidth: 2.8, ceilingWidth: 0.8 });
      expect([heights(), typed()]).toEqual([[1.4, 1.1], [true, false]]);
      redraw({ roomWalls: 'common', roomWidth: undefined, ceilingWidth: undefined });
      expect([heights(), typed()]).toEqual([[1.4, 1.1], [true, false]]);
      expect(notices).toEqual([]);
      const roofName = getHemieBundle(anchor())!.bundle_name ?? anchor().name;
      // A renamed storey wall renames the knee wall's role with it (the store's rename): the height stays.
      store.getState().updateElement(all().find((e) => e.name === 'Front')!.id, { name: 'South' });
      redraw({});
      expect([heights(), typed()]).toEqual([[1.4, 1.1], [true, false]]);
      expect(notices).toEqual([]);
      // A new Knee wall height on the part sets every knee wall, and the notice names the one the user had typed.
      const front = knees()[0]!.name;
      redraw({ kneeWallHeight: 1.2 });
      expect([heights(), typed()]).toEqual([[1.2, 1.2], [false, false]]);
      expect(notices.splice(0)).toEqual([`${roofName}: ${front} takes the new Knee wall height.`]);
      // A part edit that takes the typed knee wall away (the ridge turned: the front is a gable now) names it.
      store.getState().updateElement(knees()[0]!.id, { height: 1.4, _heightUserOverride: true } as never);
      redraw({ edges: { South: 'gable', Rear: 'gable' } });
      expect(notices.splice(0)).toEqual([`${roofName}: the roof has no knee wall now where ${front} was. Vulcan did not keep the height that you set on it. Set the height on the new wall.`]);
    });

    it('"Use the knee wall height" on a typed knee wall draws it again at the part\'s height in one undo step, or writes nothing', () => {
      const { store, of } = room(detached(), { edges: gables, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
      const front = () => of('knee').sort((a, b) => a.coordinates[0].y - b.coordinates[0].y)[0]!;
      const state = () => [num(front(), 'height'), num(front(), 'area'), (front() as { _heightUserOverride?: boolean })._heightUserOverride];
      // A zone, so the model can be saved: undo steps are saved models.
      store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
      const zoneId = store.getState().zones[0]!.id;
      store.getState().updateElementsBulk(Object.fromEntries(Object.keys(store.getState().elementsById).map((id) => [id, { zoneId }])));
      store.getState().updateElement(front().id, { height: 1.4, _heightUserOverride: true } as never);
      store.getState().seedHistory('typed');
      expect(roofKneeHeight(front(), Object.values(store.getState().elementsById))).toBe(1.1);
      // A roof that cannot be drawn (its point is off every storey) refuses, and the wall keeps the typed height.
      const anchor = of('slope').find((m) => roofParameters(m))!;
      const tag = getHemieBundle(anchor)!;
      store.getState().updateElement(anchor.id, { extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...roofParameters(anchor)!, at: { x: 500, y: 500 } } } } } as never);
      expect(resetKneeToRoofHeight(store, front())).toEqual(expect.any(String));
      expect(state()).toEqual([1.4, 11.2, true]);
      store.getState().updateElement(anchor.id, { extra_json: anchor.extra_json } as never);
      store.getState().seedHistory('typed');
      expect(resetKneeToRoofHeight(store, front())).toBeNull();
      expect(state()).toEqual([1.1, 8.8, false]);
      // One undo gives back the typed height and its marker.
      expect(store.getState().canUndo).toBe(true);
      store.getState().undo();
      expect(state()).toEqual([1.4, 11.2, true]);
    });

    it('a shorter room under a hipped roof with no knee walls: its walls to the loft are its walls', () => {
      const { of } = room(detached(), { maxCeilingHeight: 2.1, kneeWallHeight: 0, roomLength: 4 });
      expect(of('gable').map((g) => g.type)).toEqual(Array(2).fill('BuildingElementAdjacentUnconditionedSpace_Simple'));
      expect(of('knee')).toHaveLength(0);
    });

    it('a length on a roof of more than one wing, or with less than 0.3 m of loft at an end, is a problem', () => {
      const ell = [wall('A', [0, 0], [8, 0]), wall('B', [8, 0], [8, 4]), wall('C', [8, 4], [4, 4]), wall('D', [4, 4], [4, 8]), wall('E', [4, 8], [0, 8]), wall('F', [0, 8], [0, 0])];
      const p = { maxCeilingHeight: 2.1, kneeWallHeight: 1.1 };
      expect(fitRoofPart(storeyOutline(ell, 0, { x: 2, y: 2 })!, { level: 0, at: { x: 2, y: 2 }, use: 'room', ...p, roomLength: 3 }))
        .toEqual({ problem: 'Vulcan can give a length only to a room under one ridge. Leave Length blank: the room runs to the gables. Or set Room over to one wing.' });
      // 8 m long: 7.5 leaves 0.25 m at each end, less than a solid wall is thick.
      expect(fitRoofPart(storeyOutline(detached(), 0, at)!, { level: 0, at, use: 'room', edges: gables, ...p, roomLength: 7.5 }))
        .toEqual({ problem: 'A length over 7.4 m leaves less than 0.3 m of loft at each end. Leave Length blank: the room runs to the gables. Or set Room position to a gable.' });
      expect('problem' in fitRoofPart(storeyOutline(detached(), 0, at)!, { level: 0, at, use: 'room', edges: gables, ...p, roomLength: 7.4 })).toBe(false);
    });

    it('the converter\'s refusal of a roof part it could not draw says the roof editor\'s reason', () => {
      const ell = [wall('A', [0, 0], [8, 0]), wall('B', [8, 0], [8, 4]), wall('C', [8, 4], [4, 4]), wall('D', [4, 4], [4, 8]), wall('E', [4, 8], [0, 8]), wall('F', [0, 8], [0, 0])];
      const parameters = { level: 0, at: { x: 2, y: 2 }, use: 'room', maxCeilingHeight: 2.1, kneeWallHeight: 1.1, roomLength: 3 };
      const anchor = { id: 'r', name: 'Roof 1', type: 'BuildingElementOpaque', zoneId: 'z', parent_element: null, coordinates: [],
        extra_json: { hemie_bundle: { kind: 'roof', bundle_id: 'b', bundle_name: 'Roof 1', role: 'roof', parameters } } } as unknown as Element;
      const refused = { source: 'schema' as const, code: 'E_ROOF_PART_NOT_DRAWN', path: '/Zone/Zone 1/BuildingElement/Roof 1',
        message: "Vulcan could not draw roof part 'Roof 1' from its measurements. Its roof editor says why: change the measurements there, or delete the roof part and draw the roof." };
      const other = { source: 'schema' as const, code: 'E066', path: '/Zone/Zone 1/BuildingElement/Roof 1', message: 'Enter the U-value.' };
      const model = (anchorNow: Element) => ({ zones: [{ id: 'z', name: 'Zone 1' }], elements: [...ell, anchorNow], basis: createGeometryStore().getState() });
      expect(withRoofPartReasons([refused, other], model(anchor)).map((i) => i.message)).toEqual([
        "Vulcan could not draw roof part 'Roof 1' from its measurements. Vulcan can give a length only to a room under one ridge. Leave Length blank: the room runs to the gables. Or set Room over to one wing. Or delete the roof part and draw the roof.",
        'Enter the U-value.',
      ]);
      // A roof part the editor can now fit (the model changed since the check) keeps the converter's words.
      const fits = { ...anchor, extra_json: { hemie_bundle: { ...getHemieBundle(anchor)!, parameters: { ...parameters, roomLength: undefined } } } } as unknown as Element;
      expect(withRoofPartReasons([refused], model(fits))[0]!.message).toBe(refused.message);
      // The roof part is found by the element the path resolves to, not by its name alone: another
      // zone's element of the same name is not it.
      const elsewhere = { ...anchor, id: 'r2', zoneId: 'z2' } as Element;
      expect(withRoofPartReasons([refused], { zones: [{ id: 'z', name: 'Zone 1' }, { id: 'z2', name: 'Zone 2' }], elements: [...ell, elsewhere, fits], basis: createGeometryStore().getState() })[0]!.message).toBe(refused.message);
    });

    describe('Room position', () => {
      // Party wall on the west (x 0), an external gable on the east (x 8).
      const semiDetached = () => detached().map((e) => (e.name === 'Party' ? { ...e, type: 'BuildingElementPartyWall' } as Element : e));
      const p = { edges: gables, maxCeilingHeight: 2.1, kneeWallHeight: 1.1, roomLength: 4 };
      const planArea = (ring: Array<{ x: number; y: number }>) => Math.abs(ring.reduce((s, q, i) => s + q.x * ring[(i + 1) % ring.length].y - ring[(i + 1) % ring.length].x * q.y, 0)) / 2;
      const xs = (m: Element) => [Math.min(...m.coordinates.map((q) => q.x)), Math.max(...m.coordinates.map((q) => q.x))];

      it('against the party gable: that gable is the room\'s end wall, a wall to the loft at the other end, loft only beyond it', () => {
        const { of } = room(semiDetached(), { ...p, roomPosition: 'Party' });
        expect(of('gable').map((g) => [getHemieBundle(g)!.role, g.type, num(g, 'width'), g.coordinates[0].x, num(g, 'orientation360')]).sort()).toEqual([
          ['gable:Party', 'BuildingElementPartyWall', 5, 0, 270],
          ['gable:loft', 'BuildingElementAdjacentUnconditionedSpace_Simple', 5, 4, 90],
        ]);
        expect(of('slope').map(xs)).toEqual([[0, 4], [0, 4]]);
        expect(of('loft').map(xs)).toEqual([[4, 8], [4, 8]]);
        expect(of('loft').map((m) => planArea(m.coordinates))).toEqual([10, 10]);
        expect(of('knee').map(xs)).toEqual([[0, 4], [0, 4]]);
      });

      it('against the external gable at the other end: the mirror', () => {
        const { of } = room(semiDetached(), { ...p, roomPosition: 'East' });
        expect(of('gable').map((g) => [getHemieBundle(g)!.role, g.type, g.coordinates[0].x, num(g, 'orientation360')]).sort()).toEqual([
          ['gable:East', 'BuildingElementOpaque', 8, 90],
          ['gable:loft', 'BuildingElementAdjacentUnconditionedSpace_Simple', 4, 270],
        ]);
        expect(of('slope').map(xs)).toEqual([[4, 8], [4, 8]]);
        expect(of('loft').map(xs)).toEqual([[0, 4], [0, 4]]);
      });

      it('no position is the middle, as saved models before it drew', () => {
        const { of } = room(semiDetached(), p);
        expect(of('gable').map((g) => [g.type, g.coordinates[0].x]).sort()).toEqual([
          ['BuildingElementAdjacentUnconditionedSpace_Simple', 2],
          ['BuildingElementAdjacentUnconditionedSpace_Simple', 6],
        ]);
      });

      it('the end gables, the way each faces, and the default: the one party gable, else the middle', () => {
        const ends = (walls: Element[], edges = gables as RoofParameters['edges']) => {
          const outline = storeyOutline(walls, 0, at)!;
          const fit = fitRoofPart(outline, { level: 0, at, edges });
          if ('problem' in fit) throw new Error(fit.problem);
          return roomEndGables(outline, { edges }, fit);
        };
        expect(ends(semiDetached()).map((g) => [g.wall, g.party, g.faces]).sort()).toEqual([['East', false, 90], ['Party', true, 270]]);
        expect(new Set(ends(semiDetached()).map((g) => g.end)).size).toBe(2);
        expect(defaultRoomPosition(ends(semiDetached()))).toBe('Party');
        expect(defaultRoomPosition(ends(detached()))).toBeUndefined();
        const terrace = semiDetached().map((e) => (e.name === 'East' ? { ...e, type: 'BuildingElementPartyWall' } as Element : e));
        expect(defaultRoomPosition(ends(terrace))).toBeUndefined();
        // A hip end is no gable to stand against.
        expect(ends(detached(), {}).map((g) => g.wall)).toEqual([]);
      });

      it('a position that names no gable at an end now, or leaves less than 0.3 m of loft, is a problem', () => {
        const fit = (q: Partial<RoofParameters>) => fitRoofPart(storeyOutline(semiDetached(), 0, at)!, { level: 0, at, use: 'room', ...p, ...q });
        const named = { problem: 'Room position names a wall that is no longer a gable at an end of the ridge. Set Room position to Middle or to a gable.' };
        // East made a hip end, or a wall gone.
        expect(fit({ roomPosition: 'East', edges: {} })).toEqual(named);
        expect(fit({ roomPosition: 'Gone' })).toEqual(named);
        expect(fit({ roomPosition: 'Party', roomLength: 7.8 })).toEqual({ problem: 'A length over 7.7 m leaves less than 0.3 m of loft at the other end. Leave Length blank: the room runs to the gables.' });
        expect('problem' in fit({ roomPosition: 'Party', roomLength: 7.7 })).toBe(false);
        // A room the roof's full length has no position to refuse.
        expect('problem' in fit({ roomPosition: 'Gone', roomLength: undefined })).toBe(false);
      });

      /** As `room`, in a zone, so the model saves. */
      const zoned = (q: Partial<RoofParameters>) => {
        const store = createGeometryStore();
        store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
        const zoneId = store.getState().zones[0].id;
        store.getState().addElements(semiDetached().map((e) => ({ ...e, id: undefined, zoneId })) as never);
        const placed = drawRoofPart(store.getState(), { level: 0, at, use: 'room', ...p, ...q } as RoofParameters);
        if ('problem' in placed) throw new Error(placed.problem);
        return { store, placed };
      };

      it('saves and opens with the room where it was', () => {
        const { store } = zoned({ roomPosition: 'Party' });
        // The fixture's walls take their bearings on the first open; the second is the round trip.
        const first = createGeometryStore();
        first.getState().loadFromCSV(store.getState().generateCSV());
        const csv = first.getState().generateCSV();
        expect(csv).toContain('""roomPosition"":""Party""');
        const opened = createGeometryStore();
        expect(opened.getState().loadFromCSV(csv).notices).toEqual([]);
        expect(opened.getState().generateCSV()).toBe(csv);
      });

      it('a preview draws what the choice would, and leaves the model, its history and its saved state as they were', () => {
        const { store, placed } = zoned({});
        store.getState().setLastSavedCsv(store.getState().generateCSV());
        const before = store.getState();
        const anchor = before.elementsById[placed.anchorId];
        const preview = roofPartPreview(before, { ...roofParameters(anchor)!, roomPosition: 'Party' }, anchor)!;
        const after = store.getState();
        expect(after.elementsById).toBe(before.elementsById);
        expect([after.history, after.historyIndex, after.lastSavedCsv]).toEqual([before.history, before.historyIndex, before.lastSavedCsv]);
        expect(after.history).toBe(before.history);
        expect(after.generateCSV()).toBe(after.lastSavedCsv);
        // Only what changes: the walls at the room's ends move (two walls to the loft become the party
        // gable and one wall to the loft), and its knee walls with it; the storey's walls stay out of it.
        const walls = (es: Element[]) => es.filter((e) => e.coordinates.length === 2).map((e) => [e.type, e.coordinates[0].x]).sort();
        expect(walls(preview.elements)).toEqual([
          ['BuildingElementAdjacentUnconditionedSpace_Simple', 4], ['BuildingElementOpaque', 0], ['BuildingElementOpaque', 4], ['BuildingElementPartyWall', 0],
        ]);
        expect(walls(preview.replaces.map((id) => before.elementsById[id]))).toEqual([
          ['BuildingElementAdjacentUnconditionedSpace_Simple', 2], ['BuildingElementAdjacentUnconditionedSpace_Simple', 6], ['BuildingElementOpaque', 2], ['BuildingElementOpaque', 6],
        ]);
        // The storey's walls do not move with the room's position (checked against the click below).
        expect(preview.replaces.some((id) => !getHemieBundle(before.elementsById[id]))).toBe(false);
        // A click draws what the preview showed.
        const drawn = drawRoofPart(after, { ...roofParameters(anchor)!, roomPosition: 'Party' }, anchor);
        if ('problem' in drawn) throw new Error(drawn.problem);
        expect(walls(Object.values(store.getState().elementsById).filter((e) => /^(gable|knee)/.test(getHemieBundle(e)?.role ?? '')))).toEqual(walls(preview.elements));
        const storey = (es: Record<string, Element>) => Object.values(es).filter((e) => !getHemieBundle(e)).map((e) => JSON.stringify([e.id, e.coordinates, (e as { base_height?: number }).base_height])).sort();
        expect(storey(store.getState().elementsById)).toEqual(storey(before.elementsById));
        // Only their floor zone follows the room: the party wall comes under it whole, the side walls step up under it.
        expect(floorZoneShapes(store, ['Front', 'East', 'Rear', 'Party']).walls).toEqual({
          Front: [2.63, 'floor-zone', step(2.75, 0.5, 2.5)], East: 2.5, Rear: [2.62, 'floor-zone', step(2.5, 0.5, 2.75)], Party: 2.75,
        });
        // A draw that is refused previews nothing.
        expect(roofPartPreview(store.getState(), { ...roofParameters(anchor)!, roomPosition: 'Gone' }, anchor)).toBeNull();
      });
    });

    it('a shorter room set in: its walls to the loft run between its knee walls', () => {
      const { of } = room(detached(), { edges: gables, roomWalls: 'set-in', roomWidth: 2.8, maxCeilingHeight: 2.1, ceilingWidth: 0.8, kneeWallHeight: 1.1, roomLength: 3 });
      expect(of('gable').map((g) => num(g, 'width'))).toEqual([2.8, 2.8]);
      expect(of('knee').map((k) => num(k, 'width'))).toEqual([3, 3]);
      expect(of('slope')).toHaveLength(2);
      expect(of('over')).toHaveLength(2);
      expect(of('void')).toHaveLength(2);
    });

    it('a panel on a roof part saved as its parameters only sits on the roof the open draws, so the saved model opens again as it is', () => {
      const store = createGeometryStore();
      store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
      const zoneId = store.getState().zones[0].id;
      store.getState().addElements(detached().map((e) => ({ ...e, id: undefined, zoneId })) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at, use: 'room', edges: gables, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
      if ('problem' in placed) throw new Error(placed.problem);
      const again = createGeometryStore();
      again.getState().loadFromCSV(store.getState().generateCSV());
      const anchorId = Object.values(again.getState().elementsById).find((e) => getHemieBundle(e)?.parameters)!.id;
      for (const m of Object.values(again.getState().elementsById)) if (getHemieBundle(m)?.kind === 'roof' && m.id !== anchorId) again.getState().removeElement(m.id);
      again.getState().updateElement(anchorId, { coordinates: [] } as never);
      // As the address estimate writes a panel: on the roof storey, its foot at the top of the walls.
      const file = [...again.getState().generateCSV().split('\n').filter((line) => !line.startsWith('Provenance,')), '',
        'On-Site Generation,,,,,,,,,,',
        'Name,Type,generation_type,pitch,orientation360,base_height,peak_power,width,height,coords,extra_json',
        'PV 1,OnSiteGeneration,PhotovoltaicSystem,45,180,2.5,,4,1.5,"2,0.2,1|6,0.2,1|6,1.2,1|2,1.2,1","{""EnergySupply"":""mains elec"",""shading"":[],""mounting_type"":""rail-mounted""}"', ''].join('\n');
      const opened = createGeometryStore();
      opened.getState().loadFromCSV(file);
      const panel = Object.values(opened.getState().elementsById).find((e) => e.name === 'PV 1') as unknown as { _pvHostRoofId?: string };
      expect(panel._pvHostRoofId).toBeDefined();
      expect(createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV()).notices).toEqual([]);
    });

    it('a panel on a roof part saved as its parameters only, with its pitch, orientation and base height left out, takes them from the roof the open draws', () => {
      // As the address estimate writes a panel on a roof with a room in it: the editor draws the
      // roof, so the file cannot state what its pieces give the panel.
      const store = createGeometryStore();
      store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
      const zoneId = store.getState().zones[0].id;
      store.getState().addElements(detached().map((e) => ({ ...e, id: undefined, zoneId })) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at, use: 'room', edges: gables, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
      if ('problem' in placed) throw new Error(placed.problem);
      const again = createGeometryStore();
      again.getState().loadFromCSV(store.getState().generateCSV());
      const anchorId = Object.values(again.getState().elementsById).find((e) => getHemieBundle(e)?.parameters)!.id;
      for (const m of Object.values(again.getState().elementsById)) if (getHemieBundle(m)?.kind === 'roof' && m.id !== anchorId) again.getState().removeElement(m.id);
      again.getState().updateElement(anchorId, { coordinates: [] } as never);
      const file = [...again.getState().generateCSV().split('\n').filter((line) => !line.startsWith('Provenance,')), '',
        'On-Site Generation,,,,,,,,,,',
        'Name,Type,generation_type,pitch,orientation360,base_height,peak_power,width,height,coords,extra_json',
        'PV 1,OnSiteGeneration,PhotovoltaicSystem,,,,,4,1.5,"2,0.2,1|6,0.2,1|6,1.2,1|2,1.2,1","{""EnergySupply"":""mains elec"",""shading"":[],""mounting_type"":""rail-mounted""}"', ''].join('\n');
      const opened = createGeometryStore();
      expect(opened.getState().loadFromCSV(file).notices).toEqual(['Opening the model drew Roof 1 from its measurements and raised the walls under its room (Front from 2.5 m to 2.75 m, East from 2.5 m to 2.75 m, Rear from 2.5 m to 2.75 m and Party from 2.5 m to 2.75 m).']);
      const panel = Object.values(opened.getState().elementsById).find((e) => e.name === 'PV 1') as unknown as { _pvHostRoofId: string; pitch: number; orientation360: number; base_height: number };
      const roof = opened.getState().elementsById[panel._pvHostRoofId] as unknown as { pitch: number; orientation360: number };
      expect([panel.pitch, panel.orientation360]).toEqual([roof.pitch, roof.orientation360]);
      // Its foot on the roof's surface, above the walls (2.5 m) and the floor zone.
      expect(panel.base_height).toBeGreaterThan(2.75);
      expect(createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV()).notices).toEqual([]);
    });

    it('a room in the roof saved as its parameters only, over a house beside a longer extension at its own ceiling height, raises the house walls', () => {
      // As the address estimate writes a home whose extension's top storey has its own ceiling height (2.3 m), on more
      // of the storey's length than the house walls under the room (2.4 m): the draw raises the walls the room is over
      // by the floor zone on their own ceiling height, so HEM gets 2.4 m there (`hemie.rs` takes the floor zone off).
      const store = createGeometryStore();
      store.getState().addZone({ name: 'Zone 1', floorArea: 100, height: 2.4, volume: 240 });
      const zoneId = store.getState().zones[0].id;
      const at24 = (e: Element) => ({ ...e, height: 2.4 }) as Element;
      const house = detached().map(at24);
      const extension = [wall('Ext S', [8, 0], [20, 0]), wall('Ext E', [20, 0], [20, 5]), wall('Ext N', [20, 5], [8, 5])].map((e) => ({ ...e, height: 2.3 }) as Element);
      const floors = [ground('House floor', [[0, 0], [8, 0], [8, 5], [0, 5]]), ground('Ext floor', [[8, 0], [20, 0], [20, 5], [8, 5]])];
      store.getState().addElements([...house, ...extension, ...floors].map((e) => ({ ...e, id: undefined, zoneId })) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at, use: 'room', edges: gables, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
      if ('problem' in placed) throw new Error(placed.problem);
      const heights = (s: typeof store) => Object.values(s.getState().elementsById).filter((e) => e.coordinates?.length === 2 && !getHemieBundle(e)).map((e) => [e.name, num(e, 'height')]);
      const drawn = [['Front', 2.65], ['East', 2.65], ['Rear', 2.65], ['Party', 2.65], ['Ext S', 2.3], ['Ext E', 2.3], ['Ext N', 2.3]];
      expect(heights(store)).toEqual(drawn);
      // The same file with the room as its parameters only, the walls at their ceiling heights.
      const again = createGeometryStore();
      again.getState().loadFromCSV(store.getState().generateCSV());
      const anchorId = Object.values(again.getState().elementsById).find((e) => getHemieBundle(e)?.parameters)!.id;
      for (const m of Object.values(again.getState().elementsById)) if (getHemieBundle(m)?.kind === 'roof' && m.id !== anchorId) again.getState().removeElement(m.id);
      again.getState().updateElement(anchorId, { coordinates: [] } as never);
      expect(heights(again)).toEqual(drawn.map(([name, h]) => [name, h === 2.65 ? 2.4 : h]));
      const file = again.getState().generateCSV().split('\n').filter((line) => !line.startsWith('Provenance,')).join('\n');
      const opened = createGeometryStore();
      expect(opened.getState().loadFromCSV(file).notices).toEqual(['Opening the model drew Roof 1 from its measurements and raised the walls under its room (Front from 2.4 m to 2.65 m, East from 2.4 m to 2.65 m, Rear from 2.4 m to 2.65 m and Party from 2.4 m to 2.65 m).']);
      expect(heights(opened)).toEqual(drawn);
      expect(createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV()).notices).toEqual([]);
    });

    it('a room in a lower extension\'s roof saved as its parameters only, beside a storey over the house, opens with its slope on its knee walls and no older-fit fix', () => {
      // As the address estimate writes a room under a lean-to on a one-storey extension of a two-storey house: the
      // extension's walls, most of the ground storey's length, at the ceiling height, which the room's draw raises by
      // the floor zone. Before the raise those walls carry the new room 0.25 m lower; that must not move the storey
      // over the house or the house's roof, nor leave the anchor slope the draw wrote just before its knee walls
      // below them (an open fix then moved it, and the estimate's first open threw). The editor draw alone passes
      // without the fix too (step 4 stands the walls back on the walls below); the open from the parameters only,
      // which runs no step 4, is what catches it.
      const store = createGeometryStore();
      store.getState().addZone({ name: 'Zone 1', floorArea: 64, height: 2.5, volume: 160 });
      const zoneId = store.getState().zones[0].id;
      const house = (level: number) => [wall(`Front ${level}`, [0, 0], [3, 0], level), wall(`East ${level}`, [3, 0], [3, 3], level),
        wall(`Rear ${level}`, [3, 3], [0, 3], level), wall(`West ${level}`, [0, 3], [0, 0], level)];
      const extension = [wall('Ext S', [3, 0], [9, 0]), wall('Ext E', [9, 0], [9, 3]), wall('Ext N', [9, 3], [3, 3])].map((e) => ({ ...e, height: 2.25 }) as Element);
      // The house's roof, drawn by hand on the storey over the house's upper walls.
      const houseRoof = { ...wall('House roof', [0, 0], [3, 0], 2), coordinates: [[0, 0], [3, 0], [3, 3], [0, 3]].map(([x, y]) => ({ x, y, z: 2 })), pitch: 30, base_height: 5, height: 1.7, width: 3 } as unknown as Element;
      store.getState().addElements([...house(0), ...house(1), ...extension, houseRoof].map((e) => ({ ...e, id: undefined, zoneId })) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at: { x: 6, y: 1.5 }, use: 'room', edges: { 'Ext E': 'eaves', 'Ext S': 'gable', 'Ext N': 'gable' },
        roomWalls: 'common', maxCeilingHeight: 2, kneeWallHeight: 1.7 });
      if ('problem' in placed) throw new Error(placed.problem);
      const upper = (s: typeof store) => Object.values(s.getState().elementsById).filter((e) => / 1$/.test(e.name) || e.name === 'House roof').map((e) => [e.name, num(e, 'base_height')]);
      expect(upper(store)).toEqual([['Front 1', 2.5], ['East 1', 2.5], ['Rear 1', 2.5], ['West 1', 2.5], ['House roof', 5]]);
      const again = createGeometryStore();
      again.getState().loadFromCSV(store.getState().generateCSV());
      const anchorId = Object.values(again.getState().elementsById).find((e) => getHemieBundle(e)?.parameters)!.id;
      for (const m of Object.values(again.getState().elementsById)) if (getHemieBundle(m)?.kind === 'roof' && m.id !== anchorId) again.getState().removeElement(m.id);
      again.getState().updateElement(anchorId, { coordinates: [] } as never);
      const file = again.getState().generateCSV().split('\n').filter((line) => !line.startsWith('Provenance,')).join('\n');
      const opened = createGeometryStore();
      const { notices, noticeKinds } = opened.getState().loadFromCSV(file);
      expect(upper(opened)).toEqual([['Front 1', 2.5], ['East 1', 2.5], ['Rear 1', 2.5], ['West 1', 2.5], ['House roof', 5]]);
      expect(notices).toEqual(['Opening the model drew Roof 1 from its measurements and raised the walls under its room (Ext S from 2.25 m to 2.5 m, Ext E from 2.25 m to 2.5 m and Ext N from 2.25 m to 2.5 m).']);
      expect(noticeKinds).not.toContain('values');
      const members = Object.values(opened.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof');
      const knee = members.find((m) => getHemieBundle(m)!.role.startsWith('knee'))!;
      const slope = members.find((m) => getHemieBundle(m)!.parameters)!;
      expect(num(slope, 'base_height')).toBeCloseTo(num(knee, 'base_height') + num(knee, 'height'), 2);
      expect(roofOutlineChanged(slope, Object.values(opened.getState().elementsById))).toBe(false);
      expect(createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV()).notices).toEqual([]);
    });

    it('a roof part saved as its parameters only, on a storey a wall beside it stands taller than, opens as its fit draws it, with no older-fit fix', () => {
      // As the address estimate writes a room in the roof beside an extension 2 cm taller than its eaves:
      // the storey above stood on the extension's walls, and the room's new walls stand on the eaves. The draw's anchor stays
      // where the draw put it (`cascadeFloorStackChange`), so the same open's older-fit pass finds nothing to fix.
      const store = createGeometryStore();
      store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
      const zoneId = store.getState().zones[0].id;
      store.getState().addElements([...detached(), wall('Annex', [12, 0], [12, 3])].map((e) => ({ ...e, id: undefined, zoneId, ...(e.name === 'Annex' ? { height: 2.52 } : {}) })) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at, use: 'room', edges: gables, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
      if ('problem' in placed) throw new Error(placed.problem);
      const again = createGeometryStore();
      again.getState().loadFromCSV(store.getState().generateCSV());
      const anchorId = Object.values(again.getState().elementsById).find((e) => getHemieBundle(e)?.parameters)!.id;
      for (const m of Object.values(again.getState().elementsById)) if (getHemieBundle(m)?.kind === 'roof' && m.id !== anchorId) again.getState().removeElement(m.id);
      again.getState().updateElement(anchorId, { coordinates: [] } as never);
      const file = again.getState().generateCSV().split('\n').filter((line) => !line.startsWith('Provenance,')).join('\n');
      const opened = createGeometryStore();
      const { notices, noticeKinds } = opened.getState().loadFromCSV(file);
      expect(notices.join('\n')).toContain('Opening the model drew Roof 1 from its measurements');
      expect(notices.join('\n')).not.toContain('an earlier version put it below');
      expect(noticeKinds).not.toContain('values');
      expect(createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV()).notices).toEqual([]);
    });

    it('a roof part saved as its parameters only opens drawn, as the editor saves it; fabric rows with no plane keep their fabric', () => {
      const store = createGeometryStore();
      store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
      const zoneId = store.getState().zones[0].id;
      store.getState().addElements(detached().map((e) => ({ ...e, id: undefined, zoneId })) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at, use: 'room', edges: gables, maxCeilingHeight: 2.1, kneeWallHeight: 1.1, roomLength: 4 });
      if ('problem' in placed) throw new Error(placed.problem);
      // The drawn model as the editor opens and saves it.
      const again = createGeometryStore();
      again.getState().loadFromCSV(store.getState().generateCSV());
      const saved = again.getState().generateCSV();
      // As an outside tool writes it: the anchor with its parameters, no plane.
      const anchorId = Object.values(again.getState().elementsById).find((e) => getHemieBundle(e)?.parameters)!.id;
      for (const m of Object.values(again.getState().elementsById)) if (getHemieBundle(m)?.kind === 'roof' && m.id !== anchorId) again.getState().removeElement(m.id);
      again.getState().updateElement(anchorId, { coordinates: [] } as never);
      // The removal lowers the walls under the room (no floor zone without it) and records the
      // anchor's eaves as edited; an outside tool's file has no Provenance row.
      const file = () => again.getState().generateCSV().split('\n').filter((line) => !line.startsWith('Provenance,')).join('\n');
      const parametersOnly = file();
      expect(parametersOnly).not.toBe(saved);
      const opened = createGeometryStore();
      const loaded = opened.getState().loadFromCSV(parametersOnly);
      expect(loaded.warnings).toEqual([]);
      // Drawing it moves the walls under the room up by the floor zone, and the zone's values with the
      // room: the draw's sentence covers them, in one line.
      expect(loaded.notices).toEqual(['Opening the model drew Roof 1 from its measurements and raised the walls under its room (Front from 2.5 m to 2.63 m and Rear from 2.5 m to 2.63 m).']);
      expect(opened.getState().generateCSV()).toBe(saved);
      // A file that states the zone's values with the room in them (as an outside tool works them
      // out): they are what a Save writes, so the notice does not list them.
      const zoneRow = (csv: string) => csv.split('\n').find((line) => line.startsWith('Zone 1,Zone,'))!;
      expect(zoneRow(parametersOnly)).not.toBe(zoneRow(saved));
      const statedWithRoom = parametersOnly.replace(zoneRow(parametersOnly), zoneRow(saved));
      expect(createGeometryStore().getState().loadFromCSV(statedWithRoom).notices).toEqual(['Opening the model drew Roof 1 from its measurements and raised the walls under its room (Front from 2.5 m to 2.63 m and Rear from 2.5 m to 2.63 m).']);
      // Walls saved with no height (column 6 blank): the notice says nothing of raising them.
      const walls = new Set(Object.values(again.getState().elementsById).filter((e) => e.coordinates?.length === 2 && !getHemieBundle(e) && e.type === 'BuildingElementOpaque').map((e) => `${e.name},`));
      expect(walls.size).toBe(4);
      const noHeight = parametersOnly.split('\n').map((line) => ([...walls].some((w) => line.startsWith(w)) ? line.split(',').map((cell, i) => (i === 6 ? '' : cell)).join(',') : line)).join('\n');
      expect(createGeometryStore().getState().loadFromCSV(noHeight).notices).toEqual(['Opening the model drew Roof 1 from its measurements.']);
      // Saved and opened again, it stays as drawn.
      const reopened = createGeometryStore();
      reopened.getState().loadFromCSV(saved);
      expect(reopened.getState().generateCSV()).toBe(saved);

      // The anchor's fabric goes to every slope drawn; a knee wall row with its role and no plane keeps its own.
      const anchor = again.getState().elementsById[anchorId];
      again.getState().updateElement(anchorId, { extra_json: { ...anchor.extra_json, u_value: 0.2 } } as never);
      again.getState().addElements([{ name: 'Roof 1 Front knee wall', type: 'BuildingElementOpaque', zoneId: anchor.zoneId, parent_element: null, coordinates: [],
        extra_json: { hemie_bundle: { kind: 'roof', bundle_id: getHemieBundle(anchor)!.bundle_id, role: 'knee:Front' }, u_value: 0.5 } }] as never);
      const withFabric = createGeometryStore();
      withFabric.getState().loadFromCSV(file());
      const roofOf = () => Object.values(withFabric.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof');
      const kind = (m: Element) => getHemieBundle(m)!.role.split(':')[0];
      expect(roofOf().filter((m) => kind(m) === 'slope').map((m) => m.extra_json?.u_value)).toEqual([0.2, 0.2]);
      expect(roofOf().filter((m) => kind(m) === 'knee').map((m) => [m.name, m.extra_json?.u_value, m.coordinates.length])).toEqual([
        ['Roof 1 Front knee wall', 0.5, 2],
        ['Roof 1 Rear knee wall', undefined, 2],
      ]);

      // A row whose role the drawing does not make (East is a gable end, so it has no knee wall) goes: a data-loss warning.
      again.getState().addElements([{ name: 'Roof 1 East knee wall', type: 'BuildingElementOpaque', zoneId: anchor.zoneId, parent_element: null, coordinates: [],
        extra_json: { hemie_bundle: { kind: 'roof', bundle_id: getHemieBundle(anchor)!.bundle_id, role: 'knee:East' }, u_value: 0.7 } }] as never);
      const withStray = createGeometryStore();
      const strayLoad = withStray.getState().loadFromCSV(file());
      expect(Object.values(withStray.getState().elementsById).some((e) => e.name === 'Roof 1 East knee wall')).toBe(false);
      expect(strayLoad.warnings.join('\n').match(/Roof 1 East knee wall.*/g)).toEqual(['Roof 1 East knee wall row in Exposed Elements is left out, because Vulcan drew its roof again without it.']);
    });

    it('a roof part saved as its parameters only, with a column the target does not take: each loss is reported once', async () => {
      configureGeometrySchemaAssetSource({ loadText: async () => JSON.stringify(fhs) });
      await canonicalGeometrySchemaPort.preload('fhs');
      try {
        const store = createGeometryStore();
        store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
        const zoneId = store.getState().zones[0].id;
        store.getState().addElements(detached().map((e) => ({ ...e, id: undefined, zoneId })) as never);
        const placed = drawRoofPart(store.getState(), { level: 0, at, use: 'room', edges: gables, maxCeilingHeight: 2.1, kneeWallHeight: 1.1, roomLength: 4 });
        if ('problem' in placed) throw new Error(placed.problem);
        const again = createGeometryStore();
        again.getState().loadFromCSV(store.getState().generateCSV());
        const anchor = Object.values(again.getState().elementsById).find((e) => getHemieBundle(e)?.parameters)!;
        for (const m of Object.values(again.getState().elementsById)) if (getHemieBundle(m)?.kind === 'roof' && m.id !== anchor.id) again.getState().removeElement(m.id);
        again.getState().updateElement(anchor.id, { coordinates: [] } as never);
        // A row whose role the drawing does not make goes on open.
        again.getState().addElements([{ name: 'Roof 1 East knee wall', type: 'BuildingElementOpaque', zoneId: anchor.zoneId, parent_element: null, coordinates: [],
          extra_json: { hemie_bundle: { kind: 'roof', bundle_id: getHemieBundle(anchor)!.bundle_id, role: 'knee:East' }, u_value: 0.7 } }] as never);
        const wallName = Object.values(again.getState().elementsById).find((e) => e.type === 'BuildingElementOpaque' && !getHemieBundle(e) && e.coordinates?.length === 2)!.name;
        // The stray row and a wall each add a column the FHS schema does not take.
        const lines = again.getState().generateCSV().split('\n').filter((line) => !line.startsWith('Provenance,'));
        const header = lines.findIndex((line, i) => i > 0 && lines[i - 1]!.startsWith('Exposed Elements'));
        lines[header] += ',zz_extra';
        for (const name of ['Roof 1 East knee wall', wallName]) {
          const row = lines.findIndex((line) => line.startsWith(`${name},`));
          lines[row] += ',7';
        }
        const opened = createGeometryStore({ schemaPort: canonicalGeometrySchemaPort });
        const { warnings } = opened.getState().loadFromCSV(lines.join('\n'));
        const text = warnings.join('\n');
        expect(text.split('Roof 1 East knee wall')).toHaveLength(2);
        expect(text).toContain(`${wallName}: the zz_extra column (7) is left out`);
        expect(text.split(`${wallName}: the zz_extra column`)).toHaveLength(2);
        expect(opened.getState().lateLoadNotice).toBeNull();
      } finally {
        resetGeometrySchemaAssetsForTests();
      }
    });

    it('a pitched roof saved as its parameters only: the notice says it was drawn, and nothing of walls', () => {
      const store = createGeometryStore();
      store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
      const zoneId = store.getState().zones[0].id;
      store.getState().addElements(detached().map((e) => ({ ...e, id: undefined, zoneId })) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at, edges: gables });
      if ('problem' in placed) throw new Error(placed.problem);
      // As the editor saves it, then as an outside tool writes it.
      const again = createGeometryStore();
      again.getState().loadFromCSV(store.getState().generateCSV());
      const anchorId = Object.values(again.getState().elementsById).find((e) => getHemieBundle(e)?.parameters)!.id;
      for (const m of Object.values(again.getState().elementsById)) if (getHemieBundle(m)?.kind === 'roof' && m.id !== anchorId) again.getState().removeElement(m.id);
      again.getState().updateElement(anchorId, { coordinates: [] } as never);
      const opened = createGeometryStore();
      const loaded = opened.getState().loadFromCSV(again.getState().generateCSV().split('\n').filter((line) => !line.startsWith('Provenance,')).join('\n'));
      expect(loaded.notices).toEqual(['Opening the model drew Roof 1 from its measurements.']);
    });

    it('a room saved with the floor area the file states: the notice gives the drawn area when it differs, and the model keeps no stated area', () => {
      const measures = { use: 'room' as const, kneeWallHeight: 1, maxCeilingHeight: 2.4, ceilingWidth: 1, edges: gables };
      const openWith = (stated: (floor: number) => number) => {
        const store = createGeometryStore();
        store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
        const zoneId = store.getState().zones[0].id;
        store.getState().addElements(detached().map((e) => ({ ...e, id: undefined, zoneId })) as never);
        const placed = drawRoofPart(store.getState(), { level: 0, at, ...measures });
        if ('problem' in placed) throw new Error(placed.problem);
        const floor = roofPartSpaces(Object.values(store.getState().elementsById))[0]!.floorArea;
        const anchor = store.getState().elementsById[placed.anchorId]!;
        for (const m of Object.values(store.getState().elementsById)) if (getHemieBundle(m)?.kind === 'roof' && m.id !== anchor.id) store.getState().removeElement(m.id);
        store.getState().updateElement(anchor.id, { coordinates: [], extra_json: { ...anchor.extra_json, hemie_bundle: { ...getHemieBundle(anchor)!, parameters: { level: 0, at, ...measures, roomFloor: stated(floor) } } } } as never);
        const opened = createGeometryStore();
        const { notices } = opened.getState().loadFromCSV(store.getState().generateCSV());
        expect(opened.getState().generateCSV()).not.toContain('roomFloor');
        return { floor, notice: notices.find((n) => n.includes('drew Roof 1'))! };
      };
      expect(openWith((floor) => floor + 0.3).notice).not.toContain('floor area');
      const { floor, notice } = openWith((f) => f + 3);
      expect(notice).toContain(`Its room has a floor area of ${floor} m², and the EPC gives ${Math.round((floor + 3) * 100) / 100} m². Check the room's Length against the survey.`);
      // The fields the roof editor shows: Room over on a roof with wings or a named wing, Width for set-in walls.
      const wing = { length: 1 } as never;
      expect([roomFloorFields({}, []), roomFloorFields({ roomWalls: 'set-in' }, []), roomFloorFields({ roomWalls: 'set-in' }, [wing, wing]), roomFloorFields({ roomWing: 'West' }, [])])
        .toEqual(['Length', 'Width and Length', 'Room over, Width and Length', 'Room over and Length']);
    });

    // An L, 10 × 6 with a 4 × 4 wing, hipped, turned to a bearing or square to the axes, saved and opened.
    const savedL = (deg: number) => {
      const t = (deg * Math.PI) / 180;
      const turn = ([x, y]: [number, number]): [number, number] => [Math.round((x * Math.cos(t) - y * Math.sin(t)) * 1000) / 1000, Math.round((x * Math.sin(t) + y * Math.cos(t)) * 1000) / 1000];
      const plan: Array<[number, number]> = [[0, 0], [10, 0], [10, 6], [4, 6], [4, 10], [0, 10]];
      const store = createGeometryStore();
      // States its terrain, so an older writer's open runs only the roof's fix (suburbanTerrainOnOpen has its own test).
      store.getState().setComplianceSettings({ Ventilation_terrain_class: 'Suburban' });
      store.getState().addZone({ name: 'Zone 1', floorArea: 76, height: 2.5, volume: 190 });
      const zoneId = store.getState().zones[0].id;
      store.getState().addElements(plan.map((a, i) => ({ ...wall(`W${i}`, turn(a), turn(plan[(i + 1) % plan.length])), id: undefined, zoneId })) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at: { x: turn([2, 3])[0], y: turn([2, 3])[1] } });
      if ('problem' in placed) throw new Error(placed.problem);
      const again = createGeometryStore();
      again.getState().loadFromCSV(store.getState().generateCSV());
      return again;
    };
    const lAnchor = (s: ReturnType<typeof createGeometryStore>) => Object.values(s.getState().elementsById).find((e) => getHemieBundle(e)?.kind === 'roof' && roofParameters(e))!;
    const lSlope = (s: ReturnType<typeof createGeometryStore>) => Object.values(s.getState().elementsById)
      .find((e) => getHemieBundle(e)?.role.startsWith('slope') && e.coordinates.length >= 4 && !roofParameters(e))!;

    it('a fitted roof whose saved planes are not what the fit draws now is drawn again on open, and the notice says so', () => {
      for (const deg of [0, 30]) {
        const saved = savedL(deg).getState().generateCSV();
        const opened = createGeometryStore();
        expect(opened.getState().loadFromCSV(saved).notices).toEqual([]);
        expect(opened.getState().generateCSV()).toBe(saved);
      }
      // A slope saved starting at another corner and running the other way round: the open sizes it from its first edge, a
      // side of the slope, so the open draws it again, sized by the way it faces, and the notice says so.
      const turned = savedL(30);
      const plane = lSlope(turned);
      // (Written as a file holds it, not as a hand edit, which would mark the roof.)
      turned.getState().writeAs('derived', () => turned.setState((state) => ({ elementsById: { ...state.elementsById, [plane.id]: { ...plane, coordinates: [...plane.coordinates.slice(1), plane.coordinates[0]!].reverse() } } })));
      const reopened = createGeometryStore();
      const why = 'because an earlier version took it from one edge of the slope, not from the way the slope faces.';
      expect(reopened.getState().loadFromCSV(turned.getState().generateCSV()).notices).toEqual([
        `Opening the model drew Roof 1 again: an earlier version fitted it another way, or you edited it by hand before 9 December 2026. If you edited the roof by hand, edit it again.\n${plane.name} width changed from 2.97 m to 7 m, ${why}\n${plane.name} height changed from 10 m to 4.24 m, ${why}`,
      ]);
      expect(Object.values(reopened.getState().elementsById).find((e) => e.name === plane.name)).toMatchObject({ width: 7, height: 4.24 });
      // An older fit at 30° put a slope's top corner 0.4 m off (or the user moved it): the file as it holds it.
      const older = savedL(30);
      const slope = lSlope(older);
      const top = Math.max(...slope.coordinates.map((q) => (q as { z?: number }).z ?? 0));
      older.getState().writeAs('derived', () => older.setState((state) => ({ elementsById: { ...state.elementsById, [slope.id]: { ...slope, coordinates: slope.coordinates.map((q) => ((q as { z?: number }).z === top ? { ...q, x: q.x + 0.4 } : q)) } } })));
      expect(roofParameters(lAnchor(older))!.drawn).toBeUndefined();
      const opened = createGeometryStore();
      expect(opened.getState().loadFromCSV(older.getState().generateCSV()).notices)
        .toEqual(['Opening the model drew Roof 1 again: an earlier version fitted it another way, or you edited it by hand before 9 December 2026. If you edited the roof by hand, edit it again.']);
      // With one corner off, the slope had another area: the notice gives the roof's before and after.
      const short = savedL(30);
      const corner = slope.coordinates.findIndex((q) => (q as { z?: number }).z === top);
      const ring = slope.coordinates.map((q, i) => (i === corner ? { ...q, x: q.x + 1.5 } : q));
      short.getState().writeAs('derived', () => short.setState((state) => ({ elementsById: { ...state.elementsById, [lSlope(short).id]: { ...lSlope(short), coordinates: ring } } })));
      const area = (st: ReturnType<typeof createGeometryStore>) => getHemieBundleMembers(Object.values(st.getState().elementsById), getHemieBundle(lAnchor(st))!.bundle_id)
        .filter((e) => e.coordinates.length >= 3).reduce((sum, e) => sum + num(e, 'area'), 0);
      const plan = (points: Array<{ x: number; y: number }>) => Math.abs(points.reduce((sum, p, i) => sum + p.x * points[(i + 1) % points.length]!.y - points[(i + 1) % points.length]!.x * p.y, 0)) / 2;
      const was = area(opened) + (plan(ring) - plan(slope.coordinates)) / Math.cos((num(slope, 'pitch') * Math.PI) / 180);
      const said = createGeometryStore().getState().loadFromCSV(short.getState().generateCSV()).notices.join().match(/The area of its slopes changed from ([\d.]+) m² to ([\d.]+) m²\. If you edited/)!;
      // (The file gives it as its width by its height.)
      expect(Math.abs(Number(said[1]) - was)).toBeLessThan(0.3);
      expect(Number(said[2])).toBeCloseTo(area(opened), 2);
      expect(Math.abs(was - area(opened))).toBeGreaterThan(0.6);
      const named = (st: ReturnType<typeof createGeometryStore>) => Object.values(st.getState().elementsById).find((e) => e.name === slope.name)!.coordinates
        .map((q) => [Math.round(q.x * 1000) / 1000, Math.round(q.y * 1000) / 1000]);
      // The roof as the fit draws it, not as the file held it.
      expect(named(opened)).not.toEqual(named(older));
      expect(named(opened)).toEqual(named(savedL(30)));
      expect(roofParameters(lAnchor(opened))!.drawn).toBeUndefined();
      // Saved so, it opens with no notice.
      expect(createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV()).notices).toEqual([]);
      // One the user drew over (kept as drawn) keeps its planes.
      const own = lAnchor(older);
      older.getState().writeAs('derived', () => older.setState((state) => ({ elementsById: { ...state.elementsById, [own.id]: { ...state.elementsById[own.id]!, extra_json: { ...own.extra_json, hemie_bundle: { ...getHemieBundle(own)!, parameters: { ...roofParameters(own)!, drawn: true } } } } as Element } })));
      const kept = createGeometryStore();
      expect(kept.getState().loadFromCSV(older.getState().generateCSV()).notices).toEqual([]);
      expect(named(kept)).toEqual(named(older));
    });

    it('a fitted roof saved with a repeated corner opens with the corner removed, one line in the values notice, and no redraw', () => {
      // As an earlier fit saved a slope cut on the line where two wings meet (the 10 Dec release).
      for (const deg of [0, 30]) {
        const older = savedL(deg);
        const slope = lSlope(older);
        const repeated = [slope.coordinates[0]!, ...slope.coordinates];
        older.getState().writeAs('derived', () => older.setState((state) => ({ elementsById: { ...state.elementsById, [slope.id]: { ...slope, coordinates: repeated } } })));
        const saved = asOlderWriter(older.getState().generateCSV());
        const opened = createGeometryStore();
        const { notices } = opened.getState().loadFromCSV(saved);
        expect(notices).toEqual([
          `Opening the model updated 1 value. Save to keep it.\n${slope.name} corners changed from ${repeated.length} to ${slope.coordinates.length}, because an earlier version drew a corner twice, so the plane crossed itself.`,
        ]);
        const now = Object.values(opened.getState().elementsById).find((e) => e.name === slope.name)!;
        expect(now.coordinates.map((q) => [q.x, q.y])).toEqual(slope.coordinates.map((q) => [q.x, q.y]));
        expect(roofParameters(lAnchor(opened))!.drawn).toBeUndefined();
        // Saved so, it opens with no notice.
        expect(createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV()).notices).toEqual([]);
      }
    });

    /**
     * A Z cut at its third junction: one wall's slope is two pieces that meet at a corner. An earlier
     * version saved them as one plane whose outline passed through that corner twice, and a plane
     * along a line, with no area, beside it. `hosted`: windows and panels on them, by piece.
     */
    const pinchedZ = () => {
      const plan: Array<[number, number]> = [[0, 0], [6, 0], [6, 4], [10, 4], [10, 8], [4, 8], [4, 4], [0, 4]];
      const store = createGeometryStore();
      store.getState().addZone({ name: 'Zone 1', floorArea: 48, height: 2.5, volume: 120 });
      const zoneId = store.getState().zones[0].id;
      store.getState().addElements(plan.map((a, i) => ({ ...wall(`W${i}`, a, plan[(i + 1) % plan.length]), id: undefined, zoneId })) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at: { x: 1, y: 1 }, junction: 2 } as RoofParameters);
      if ('problem' in placed) throw new Error(placed.problem);
      const named = (name: string) => Object.values(store.getState().elementsById).find((e) => e.name === name)!;
      const [one, two] = [named('Roof 1 W0 slope'), named('Roof 1 W0 slope 2')];
      const key = (q: { x: number; y: number }) => `${q.x},${q.y}`;
      const i = one.coordinates.findIndex((q) => two.coordinates.some((r) => key(r) === key(q)));
      const j = two.coordinates.findIndex((r) => key(r) === key(one.coordinates[i]!));
      const from = <T,>(ring: T[], k: number) => [...ring.slice(k), ...ring.slice(0, k)];
      const pinched = [...from(one.coordinates, i), ...from(two.coordinates, j)];
      const [a, b] = [one.coordinates[0]!, one.coordinates[1]!];
      const mid = { ...a, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const tag = getHemieBundle(two)!;
      const line = { ...two, id: 'flat-line', name: 'Roof 1 W0 slope 3', coordinates: [a, mid, b, mid], extra_json: { ...two.extra_json, hemie_bundle: { ...tag, role: tag.role.replace(/2$/, '3') } } };
      // A window and a panel on each piece, a window on the line over the second piece, a panel on it over no roof.
      const centre = (e: Element) => ({ x: e.coordinates.reduce((t, q) => t + q.x, 0) / e.coordinates.length, y: e.coordinates.reduce((t, q) => t + q.y, 0) / e.coordinates.length });
      const square = (c: { x: number; y: number }) => [[-0.1, -0.1], [0.1, -0.1], [0.1, 0.1], [-0.1, 0.1]].map(([dx, dy]) => ({ x: c.x + dx!, y: c.y + dy!, z: 0 }));
      const window = (name: string, host: string, c: { x: number; y: number }) => ({ id: name, name, type: 'BuildingElementTransparent', zoneId, parent_element: host, pitch: 45, orientation360: 180, base_height: 3, width: 0.2, height: 0.2, area: 0.04, coordinates: square(c) });
      const panel = (name: string, host: string, c: { x: number; y: number }) => ({ id: name, name, type: 'OnSiteGeneration', generation_type: 'PhotovoltaicSystem', zoneId, parent_element: host, pitch: 45, orientation360: 180, base_height: 3, width: 0.2, height: 0.2, coordinates: square(c) });
      const hosted = [
        window('Window A', one.name, centre(one)), panel('PV A', one.name, { x: centre(one).x + 0.3, y: centre(one).y }),
        window('Window B', one.name, centre(two)), panel('PV B', one.name, { x: centre(two).x + 0.2, y: centre(two).y }),
        window('Window C', line.name, { x: centre(two).x - 0.2, y: centre(two).y }), panel('PV C', line.name, { x: 50, y: 50 }),
        window('Window D', line.name, { x: 50, y: 50 }),
      ] as unknown as Element[];
      store.getState().writeAs('derived', () => store.setState((state) => {
        const { [two.id]: _gone, ...rest } = state.elementsById;
        return {
          elementsById: { ...rest, [one.id]: { ...one, coordinates: pinched }, [line.id]: line, ...Object.fromEntries(hosted.map((e) => [e.id, e])) },
          elementIds: [...state.elementIds.filter((id) => id !== two.id), line.id, ...hosted.map((e) => e.id)],
        };
      }));
      return store.getState().generateCSV();
    };

    it('a fitted roof saved with a plane that touched itself is drawn again on open, its windows and panels on the plane under each', () => {
      const opened = createGeometryStore();
      const { notices, warnings } = opened.getState().loadFromCSV(pinchedZ());
      const byName = (name: string) => Object.values(opened.getState().elementsById).find((e) => e.name === name);
      expect(notices.join('\n')).toContain('Vulcan drew Roof 1 again: an earlier version fitted it another way, or you edited it by hand before 9 December 2026. If you edited the roof by hand, edit it again.');
      expect(byName('Roof 1 W0 slope 3')).toBeUndefined();
      // The notice says the roof was drawn again, so the save does not warn of a lost row.
      expect(warnings.join('\n')).not.toContain('W0 slope 3 row');
      for (const name of ['Roof 1 W0 slope', 'Roof 1 W0 slope 2']) expect(hasSelfIntersectingPolygonEdges(byName(name)!.coordinates)).toBe(false);
      // A window by its roof's name; a panel on the plane under it, as each open finds it.
      expect(['Window A', 'Window B', 'Window C'].map((name) => byName(name)?.parent_element ?? null)).toEqual(['Roof 1 W0 slope', 'Roof 1 W0 slope 2', 'Roof 1 W0 slope 2']);
      const panelRoof = (name: string) => {
        const id = (byName(name) as unknown as { _pvHostRoofId?: string })._pvHostRoofId;
        return id ? opened.getState().elementsById[id]!.name : null;
      };
      expect(['PV A', 'PV B', 'PV C'].map(panelRoof)).toEqual(['Roof 1 W0 slope', 'Roof 1 W0 slope 2', null]);
      // Window D was over no roof: its link is lost when the model is saved, and the save's warning says so, once, with the reason.
      expect(byName('Window D')?.parent_element ?? null).toBeNull();
      expect(warnings.join('\n')).toContain('Window D roof (Roof 1 W0 slope 3) needs a check: move it onto a roof, because no plane of Roof 1 is under it now. The run stops until the window is on a roof.');
      expect(warnings.join('\n')).not.toContain('Window D linked');
      expect(roofParameters(lAnchor(opened))!.drawn).toBeUndefined();
      // Saved so, it opens with no notice.
      expect(createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV()).notices).toEqual([]);
    });

    it('a saved Junction an earlier version numbered another way keeps its cut when the roof is drawn again on open', () => {
      const plan: Array<[number, number]> = [[0, 0], [6, 0], [6, 4], [10, 4], [10, 8], [4, 8], [4, 4], [0, 4]];
      const drawn = (junction: number) => {
        const store = createGeometryStore();
        store.getState().addZone({ name: 'Zone 1', floorArea: 48, height: 2.5, volume: 120 });
        store.getState().addElements(plan.map((a, i) => ({ ...wall(`W${i}`, a, plan[(i + 1) % plan.length]), id: undefined, zoneId: store.getState().zones[0].id })) as never);
        const placed = drawRoofPart(store.getState(), { level: 0, at: { x: 1, y: 1 }, junction } as RoofParameters);
        if ('problem' in placed) throw new Error(placed.problem);
        return store;
      };
      const planes = (store: ReturnType<typeof createGeometryStore>) => Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof')
        .map((e) => `${e.name} ${e.coordinates.map((q) => `${q.x.toFixed(2)},${q.y.toFixed(2)}`).sort().join(' ')}`).sort();
      const older = drawn(1);
      const anchor = lAnchor(older);
      older.getState().writeAs('derived', () => older.setState((state) => ({ elementsById: { ...state.elementsById, [anchor.id]: { ...anchor, extra_json: { ...anchor.extra_json, hemie_bundle: { ...getHemieBundle(anchor)!, parameters: { ...roofParameters(anchor)!, junction: 2 } } } } as Element } })));
      const opened = createGeometryStore();
      opened.getState().loadFromCSV(older.getState().generateCSV());
      expect(planes(drawn(1))).not.toEqual(planes(drawn(2)));
      expect(planes(opened)).toEqual(planes(drawn(1)));
      expect(roofParameters(lAnchor(opened))!.junction).toBe(1);
    });

    it('a window or panel whose centre is on no plane of the roof drawn again on open loses its roof, and the open says so', () => {
      // An older fit's front slope (over W0) ran 1 m past the front eaves, with a panel and a window on the overrun.
      const older = savedL(0);
      const slope = Object.values(older.getState().elementsById).find((e) => getHemieBundle(e)?.role === 'slope:W0')!;
      const low = Math.min(...slope.coordinates.map((q) => q.y));
      const square = [[2.8, low - 0.7], [3.2, low - 0.7], [3.2, low - 0.3], [2.8, low - 0.3]].map(([x, y]) => ({ x: x!, y: y!, z: 1 }));
      const on = { zoneId: slope.zoneId, pitch: 45, orientation360: 180, base_height: 3, width: 0.4, height: 0.4, coordinates: square };
      const extra = [
        { ...on, id: 'PV 1', name: 'PV 1', type: 'OnSiteGeneration', generation_type: 'PhotovoltaicSystem' },
        { ...on, id: 'PV 2', name: 'PV 2', type: 'OnSiteGeneration', generation_type: 'PhotovoltaicSystem', coordinates: square.map((q) => ({ ...q, y: q.y + 1 })) },
        { ...on, id: 'Window 1', name: 'Window 1', type: 'BuildingElementTransparent', parent_element: slope.name, area: 0.16 },
      ] as unknown as Element[];
      older.getState().writeAs('derived', () => older.setState((state) => ({
        elementsById: { ...state.elementsById, [slope.id]: { ...slope, coordinates: slope.coordinates.map((q) => (q.y === low ? { ...q, y: low - 1 } : q)) }, ...Object.fromEntries(extra.map((e) => [e.id, e])) },
        elementIds: [...state.elementIds, ...extra.map((e) => e.id)],
      })));
      const opened = createGeometryStore();
      const { notices, warnings } = opened.getState().loadFromCSV(older.getState().generateCSV());
      expect(notices.join('\n')).toContain('drew Roof 1 again');
      expect(warnings.join('\n')).toContain(`Window 1 roof (${slope.name}) needs a check: move it onto a roof, because no plane of Roof 1 is under it now. The run stops until the window is on a roof.`);
      expect(warnings).toContain('Vulcan could not place PV 1 on Roof 1. Place it again.');
      // A panel on the roof still is not in it.
      expect(warnings.join('\n')).not.toContain('PV 2');
    });

    it('a room whose floor area changes when its roof is drawn again on open: the notice gives it before and after', () => {
      const store = createGeometryStore();
      store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
      const zoneId = store.getState().zones[0].id;
      store.getState().addElements(detached().map((e) => ({ ...e, id: undefined, zoneId })) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at, edges: gables, use: 'room', kneeWallHeight: 1, maxCeilingHeight: 2.4, ceilingWidth: 1 });
      if ('problem' in placed) throw new Error(placed.problem);
      const all = () => Object.values(store.getState().elementsById);
      const floor = roofPartSpaces(all())[0]!.floorArea;
      // An older fit's slope ended 1 m short of the gable.
      const slope = all().find((e) => getHemieBundle(e)?.role.startsWith('slope'))!;
      const high = Math.max(...slope.coordinates.map((q) => q.x));
      const deep = Math.max(...slope.coordinates.map((q) => q.y)) - Math.min(...slope.coordinates.map((q) => q.y));
      store.getState().writeAs('derived', () => store.setState((state) => ({ elementsById: { ...state.elementsById, [slope.id]: { ...slope, coordinates: slope.coordinates.map((q) => (q.x === high ? { ...q, x: q.x - 1 } : q)) } as Element } })));
      const { notices } = createGeometryStore().getState().loadFromCSV(store.getState().generateCSV());
      const said = /The room's floor area changed from ([\d.]+) m² to ([\d.]+) m²\./.exec(notices.join('\n'))!;
      expect(Number(said[2])).toBeCloseTo(floor, 1);
      expect(Number(said[1])).toBeCloseTo(floor - deep, 1);
    });

    it('a fitted roof whose anchor and eaves an older open moved off its other planes opens with them back on the roof, and the notice lists it', () => {
      // As the 10 Dec and earlier releases saved a roof drawn on open: the anchor plane and the eaves 0.57 m low.
      const lowered = (anchorToo: boolean, eavesToo: boolean) => {
        const s = savedL(0);
        const anchor = lAnchor(s);
        const tag = getHemieBundle(anchor)!;
        const p = roofParameters(anchor)!;
        const base = (anchor as unknown as { base_height: number }).base_height;
        s.getState().writeAs('derived', () => s.setState((state) => ({ elementsById: { ...state.elementsById, [anchor.id]: {
          ...anchor, ...(anchorToo ? { base_height: base - 0.57 } : {}),
          extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...p, eaves: eavesToo ? p.eaves! - 0.57 : p.eaves } } },
        } as Element } })));
        return { file: s.getState().generateCSV(), base, eaves: p.eaves!, name: anchor.name };
      };
      const { file, base, eaves, name } = lowered(true, true);
      const opened = createGeometryStore();
      expect(opened.getState().loadFromCSV(file).notices.join('\n'))
        .toContain(`${name} base height changed from ${Math.round((base - 0.57) * 100) / 100} m to ${base} m, because an earlier version put it off the rest of its roof`);
      expect((lAnchor(opened) as unknown as { base_height: number }).base_height).toBe(base);
      expect(roofParameters(lAnchor(opened))!.eaves).toBe(eaves);
      expect(createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV()).notices).toEqual([]);
      // The anchor alone, or the eaves alone, is not that state: the open keeps the file's values.
      for (const [anchorToo, eavesToo] of [[true, false], [false, true]] as const) {
        const one = lowered(anchorToo, eavesToo);
        const again = createGeometryStore();
        again.getState().loadFromCSV(one.file);
        expect(again.getState().generateCSV()).toBe(one.file);
      }
      // Nor is one where another plane is off the step the rest share: the open keeps the file's values.
      const uneven = savedL(0);
      const other = getHemieBundleMembers(Object.values(uneven.getState().elementsById), getHemieBundle(lAnchor(uneven))!.bundle_id)
        .find((m) => m.id !== lAnchor(uneven).id && typeof (m as unknown as { base_height?: number }).base_height === 'number')!;
      const lowAnchor = lAnchor(uneven);
      const tag = getHemieBundle(lowAnchor)!;
      uneven.getState().writeAs('derived', () => uneven.setState((state) => ({ elementsById: { ...state.elementsById,
        [other.id]: { ...other, base_height: (other as unknown as { base_height: number }).base_height + 0.2 } as Element,
        [lowAnchor.id]: { ...lowAnchor, base_height: base - 0.57, extra_json: { ...lowAnchor.extra_json, hemie_bundle: { ...tag, parameters: { ...roofParameters(lowAnchor)!, eaves: eaves - 0.57 } } } } as Element,
      } })));
      const kept = createGeometryStore();
      expect(kept.getState().loadFromCSV(uneven.getState().generateCSV()).notices.join('\n')).not.toContain('earlier version put it below');
      expect((lAnchor(kept) as unknown as { base_height: number }).base_height).toBeCloseTo(base - 0.57, 6);
    });

    it('a hand edit of a fitted roof\'s planes keeps the roof as drawn: a corner moved, the roof moved, a plane deleted; a redraw from the roof editor does not', () => {
      const edits: Record<string, (s: ReturnType<typeof createGeometryStore>) => void> = {
        corner: (s) => {
          const e = lSlope(s);
          s.getState().updateElement(e.id, { coordinates: e.coordinates.map((q, i) => (i === 0 ? { ...q, x: q.x + 0.3 } : q)) });
        },
        moved: (s) => {
          const members = Object.values(s.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof');
          s.getState().updateElementsBulk(Object.fromEntries(members.map((e) => [e.id, { coordinates: e.coordinates.map((q) => ({ ...q, x: q.x + 1 })) }])) as Record<string, Partial<Element>>);
        },
        deleted: (s) => { s.getState().removeElement(lSlope(s).id); },
      };
      for (const [name, edit] of Object.entries(edits)) {
        const s = savedL(30);
        edit(s);
        expect(roofParameters(lAnchor(s))!.drawn, name).toBe(true);
        // As saved, it opens as it is.
        const saved = s.getState().generateCSV();
        const opened = createGeometryStore();
        expect(opened.getState().loadFromCSV(saved).notices, name).toEqual([]);
        expect(opened.getState().generateCSV(), name).toBe(saved);
      }
      const s = savedL(30);
      const redrawn = drawRoofPart(s.getState(), { ...roofParameters(lAnchor(s))!, pitchChoice: 40 }, lAnchor(s));
      if ('problem' in redrawn) throw new Error(redrawn.problem);
      expect(roofParameters(lAnchor(s))!.drawn).toBeUndefined();
    });

    it('a plane pitched, raised or turned by hand marks the roof, and undo takes the mark back; the whole house moved or turned, or its walls raised by a floor zone, does not', () => {
      const marked = (s: ReturnType<typeof createGeometryStore>) => !!roofParameters(lAnchor(s))!.drawn;
      for (const patch of [{ pitch: 50 }, { base_height: 2.7 }, { orientation360: 10 }]) {
        const s = savedL(30);
        s.getState().updateElement(lSlope(s).id, patch as Partial<Element>);
        expect(marked(s), JSON.stringify(patch)).toBe(true);
        s.getState().undo();
        expect(marked(s), JSON.stringify(patch)).toBe(false);
      }
      // Every element moved or turned by the same move: the roof moved with its walls.
      const moveAll = (s: ReturnType<typeof createGeometryStore>, ids: string[], f: (q: { x: number; y: number }) => { x: number; y: number }) =>
        s.getState().updateElementsBulk(Object.fromEntries(ids.map((id) => [id, { coordinates: s.getState().elementsById[id]!.coordinates.map((q) => ({ ...q, ...f(q) })) }])) as Record<string, Partial<Element>>);
      const roofIds = (s: ReturnType<typeof createGeometryStore>) => Object.values(s.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof').map((e) => e.id);
      const quarter = (q: { x: number; y: number }) => ({ x: -q.y, y: q.x });
      let s = savedL(30);
      moveAll(s, Object.keys(s.getState().elementsById), (q) => ({ x: q.x + 2, y: q.y - 1 }));
      expect(marked(s)).toBe(false);
      s = savedL(30);
      moveAll(s, Object.keys(s.getState().elementsById), quarter);
      expect(marked(s)).toBe(false);
      // One wall and a plane moved together: a hand edit.
      s = savedL(30);
      moveAll(s, [Object.values(s.getState().elementsById).find((e) => e.name === 'W0')!.id, lSlope(s).id], (q) => ({ x: q.x + 0.5, y: q.y }));
      expect(marked(s)).toBe(true);
      // A roof turned by 17° with each corner stored to the millimetre, its planes starting with a
      // 1 cm edge (a corner on a straight edge, as a file may hold): the turn read off that edge is
      // far enough off to move the far corners more than the 2 mm the check allows; read off the
      // longest edge, it holds.
      {
        const semiStore = createGeometryStore();
        semiStore.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
        const semiZone = semiStore.getState().zones[0].id;
        semiStore.getState().addElements(semi().map((e) => ({ ...e, id: undefined, zoneId: semiZone })) as never);
        const drawnSemi = drawRoofPart(semiStore.getState(), { level: 0, at });
        if ('problem' in drawnSemi) throw new Error(drawnSemi.problem);
        const planes = Object.values(semiStore.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof' && e.coordinates.length >= 3);
        const withStep = (ring: Element['coordinates']) => {
          const [a, b] = [ring[0]!, ring[1]!];
          const d = Math.hypot(b.x - a.x, b.y - a.y);
          return [a, { ...a, x: a.x + ((b.x - a.x) / d) * 0.01, y: a.y + ((b.y - a.y) / d) * 0.01 }, ...ring.slice(1)];
        };
        semiStore.getState().writeAs('derived', () => semiStore.setState((st) => ({ elementsById: { ...st.elementsById, ...Object.fromEntries(planes.map((e) => [e.id, { ...e, coordinates: withStep(e.coordinates) }])) } })));
        const t = (17 * Math.PI) / 180;
        const mm = (v: number) => Math.round(v * 1000) / 1000;
        moveAll(semiStore, Object.keys(semiStore.getState().elementsById), (q) => ({ x: mm(q.x * Math.cos(t) - q.y * Math.sin(t)), y: mm(q.x * Math.sin(t) + q.y * Math.cos(t)) }));
        expect(marked(semiStore)).toBe(false);
      }
      // The roof alone turned: a hand edit.
      s = savedL(30);
      moveAll(s, roofIds(s), quarter);
      expect(marked(s)).toBe(true);
      // A storey drawn over the house: its walls take the floor zone, and the roof rises with them.
      s = savedL(0);
      const zoneId = s.getState().zones[0].id;
      s.getState().addElements([[0, 0, 10, 0], [10, 0, 10, 6], [10, 6, 0, 6], [0, 6, 0, 0]].map(([ax, ay, bx, by], i) => ({ ...wall(`U${i}`, [ax, ay], [bx, by], 1), id: undefined, zoneId })) as never);
      expect(num(Object.values(s.getState().elementsById).find((e) => e.name === 'W0')!, 'height')).toBe(2.75);
      expect(marked(s)).toBe(false);
    });

    it('the whole house moved, turned or mirrored: the roof still finds its storey, fitted as it is', () => {
      const ids = (s: ReturnType<typeof createGeometryStore>) => Object.keys(s.getState().elementsById);
      const fits = (s: ReturnType<typeof createGeometryStore>) => {
        const anchor = lAnchor(s);
        const p = roofParameters(anchor)!;
        const all = Object.values(s.getState().elementsById);
        return { found: !!roofOutline(all, p), changed: roofOutlineChanged(anchor, all), drawn: !!p.drawn };
      };
      const fitted = { found: true, changed: false, drawn: false };
      const roofIds = (s: ReturnType<typeof createGeometryStore>) => Object.values(s.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof').map((e) => e.id);
      for (const move of [
        // Far enough that the point the roof was placed at is off the plan.
        (s: ReturnType<typeof createGeometryStore>) => s.getState().updateElementsBulk(Object.fromEntries(ids(s).map((id) => [id, { coordinates: s.getState().elementsById[id]!.coordinates.map((q) => ({ ...q, x: q.x + 20, y: q.y - 15 })) }])) as Record<string, Partial<Element>>),
        (s: ReturnType<typeof createGeometryStore>) => s.getState().rotateSelectedElements(ids(s), 90),
        (s: ReturnType<typeof createGeometryStore>) => s.getState().mirrorSelectedElements(ids(s), 'left-right'),
        (s: ReturnType<typeof createGeometryStore>) => s.getState().mirrorSelectedElements(ids(s), 'top-bottom'),
      ]) {
        const s = savedL(0);
        move(s);
        expect(fits(s)).toEqual(fitted);
      }
      // The roof alone turned or mirrored: its walls stay, and so does the point it was placed at (a hand edit).
      for (const move of [
        (s: ReturnType<typeof createGeometryStore>) => s.getState().rotateSelectedElements(roofIds(s), 90),
        (s: ReturnType<typeof createGeometryStore>) => s.getState().mirrorSelectedElements(roofIds(s), 'left-right'),
      ]) {
        const s = savedL(0);
        const before = roofParameters(lAnchor(s))!.at;
        move(s);
        expect(roofParameters(lAnchor(s))!.at).toEqual(before);
        expect(fits(s)).toEqual({ found: true, changed: false, drawn: true });
      }
    });

    describe('a roof an earlier version left off its storey', () => {
      /** A house of `plan` with a fitted roof, saved and opened. */
      const savedPlan = (plan: Array<[number, number]>, at: { x: number; y: number }) => {
        const store = createGeometryStore();
        store.getState().addZone({ name: 'Zone 1', floorArea: 76, height: 2.5, volume: 190 });
        const zoneId = store.getState().zones[0].id;
        store.getState().addElements(plan.map((a, i) => ({ ...wall(`W${i}`, a, plan[(i + 1) % plan.length]), id: undefined, zoneId })) as never);
        const placed = drawRoofPart(store.getState(), { level: 0, at });
        if ('problem' in placed) throw new Error(placed.problem);
        const again = createGeometryStore();
        again.getState().loadFromCSV(store.getState().generateCSV());
        return again;
      };
      /** As an earlier version left it: what `pick` names moved, the roof's placing point and outline not. */
      const leftBehind = (s: ReturnType<typeof createGeometryStore>, pick: (e: Element) => boolean, dx: number, dy: number) =>
        s.getState().writeAs('derived', () => s.setState((st) => ({ elementsById: Object.fromEntries(Object.entries(st.elementsById).map(([id, e]) => [id, pick(e) ? { ...e, coordinates: e.coordinates.map((q) => ({ ...q, x: q.x + dx, y: q.y + dy })) } : e])) })));
      const reopened = (s: ReturnType<typeof createGeometryStore>) => {
        const opened = createGeometryStore();
        const { notices } = opened.getState().loadFromCSV(asOlderWriter(s.getState().generateCSV()));
        return { opened, notice: notices.join('\n') };
      };
      const LINE = 'Roof 1 is now over its storey, because an earlier version did not move it with the house';

      for (const [shape, plan, at] of [
        ['an L', [[0, 0], [10, 0], [10, 6], [4, 6], [4, 10], [0, 10]], { x: 2, y: 3 }],
        // Thin arms: the mean of the planes' corners is in the notch.
        ['a thin L', [[0, 0], [10, 0], [10, 1.5], [1.5, 1.5], [1.5, 10], [0, 10]], { x: 0.75, y: 0.75 }],
        ['a U', [[0, 0], [12, 0], [12, 8], [9, 8], [9, 3], [3, 3], [3, 8], [0, 8]], { x: 1.5, y: 1.5 }],
      ] as Array<[string, Array<[number, number]>, { x: number; y: number }]>) {
        it(`${shape}: open puts it back over its storey and says so; saved again, it opens with no notice`, () => {
          const s = savedPlan(plan, at);
          leftBehind(s, () => true, 20, -15);
          expect(roofOutline(Object.values(s.getState().elementsById), roofParameters(lAnchor(s))!)).toBeNull();
          const { opened, notice } = reopened(s);
          expect(notice).toContain(LINE);
          const anchor = lAnchor(opened);
          const all = Object.values(opened.getState().elementsById);
          expect(roofOutline(all, roofParameters(anchor)!)).not.toBeNull();
          expect(roofOutlineChanged(anchor, all)).toBe(false);
          expect(createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV()).notices).toEqual([]);
        });
      }

      it('a roof with a 0.5 m overhang, and one with a plane of no area, go back over their storey', () => {
        // Its planes drawn 0.5 m past the walls all round.
        const overhang = savedPlan([[0, 0], [10, 0], [10, 6], [0, 6]], { x: 2, y: 3 });
        overhang.getState().writeAs('derived', () => overhang.setState((st) => ({ elementsById: Object.fromEntries(Object.entries(st.elementsById).map(([id, e]) => [id,
          getHemieBundle(e)?.kind === 'roof' && e.coordinates.length >= 3 ? { ...e, coordinates: e.coordinates.map((q) => ({ ...q, x: 5 + (q.x - 5) * 1.1, y: 3 + (q.y - 3) * (7 / 6) })) } : e])) })));
        leftBehind(overhang, () => true, 20, -15);
        expect(reopened(overhang).notice).toContain(LINE);
        // A plane whose corners lie on one line.
        const flat = savedL(0);
        const plane = Object.values(flat.getState().elementsById).find((e) => getHemieBundle(e)?.kind === 'roof' && e.coordinates.length >= 3 && !roofParameters(e))!;
        const sliver = { ...plane, id: 'sliver', name: 'Roof 1 sliver', coordinates: [0, 1, 2].map((k) => ({ ...plane.coordinates[0]!, x: k, y: 0 })) } as Element;
        flat.getState().writeAs('derived', () => flat.setState((st) => ({ elementsById: { ...st.elementsById, sliver }, elementIds: [...st.elementIds, 'sliver'] })));
        leftBehind(flat, () => true, 20, -15);
        expect(reopened(flat).notice).toContain(LINE);
      });

      it('a roof not wholly over one storey stays as it is: half over the house, or over no walls', () => {
        const isWall = (e: Element) => !getHemieBundle(e) && e.coordinates.length === 2;
        // The house's walls moved 3 m east from under the roof.
        const half = savedL(0);
        leftBehind(half, isWall, 3, 0);
        const before = roofParameters(lAnchor(half));
        const opened = reopened(half);
        expect(opened.notice).not.toContain('Roof 1 is now over its storey');
        expect(roofParameters(lAnchor(opened.opened))).toEqual(before);
        // Its walls far away: no storey under it.
        const canopy = savedL(0);
        leftBehind(canopy, isWall, 50, 0);
        const alone = reopened(canopy);
        expect(alone.notice).not.toContain('Roof 1 is now over its storey');
        expect(roofParameters(lAnchor(alone.opened))).toEqual(roofParameters(lAnchor(canopy)));
      });
    });

    it('a refit that removes the plane under a PV panel puts it on the plane under it now: its pitch and facing follow, a typed one stays', () => {
      const s = savedL(0);
      const zoneId = s.getState().zones[0].id;
      // The hip slope over W1 (the east end), which a gable there removes.
      const hip = Object.values(s.getState().elementsById).find((e) => getHemieBundle(e)?.role === 'slope:W1')!;
      const c = { x: 9.4, y: 3 };
      // Placed as the draw tool places a panel, its values from the roof.
      const ids = [0, 1].map(() => s.getState().addMissingElement({ type: 'OnSiteGeneration', zoneId }, { x: c.x, y: c.y, z: 1 })!);
      type Panel = Element & { pitch?: number; orientation360?: number; _pvHostRoofId?: string };
      const panel = (k: number) => s.getState().elementsById[ids[k]!]! as Panel;
      // Moved onto the hip, as a drag does.
      for (const id of ids) s.getState().updateElement(id, { coordinates: [[-0.25, -0.25], [0.25, -0.25], [0.25, 0.25], [-0.25, 0.25]].map(([dx, dy]) => ({ x: c.x + dx!, y: c.y + dy!, z: 1 })) });
      expect([panel(0)._pvHostRoofId, panel(0).pitch, panel(0).orientation360]).toEqual([hip.id, (hip as Panel).pitch, (hip as Panel).orientation360]);
      // The second with a pitch the user typed.
      s.getState().updateElement(ids[1]!, { pitch: 15, _pitchUserOverride: true } as Partial<Element>);
      const p = roofParameters(lAnchor(s))!;
      const done = drawRoofPart(s.getState(), { ...p, edges: { ...p.edges, W1: 'gable' } as RoofParameters['edges'] }, lAnchor(s));
      if ('problem' in done) throw new Error(done.problem);
      expect(s.getState().elementsById[hip.id]).toBeUndefined();
      const host = s.getState().elementsById[panel(0)._pvHostRoofId!]! as Panel;
      expect(getHemieBundle(host)?.kind).toBe('roof');
      expect([panel(0).pitch, panel(0).orientation360]).toEqual([host.pitch, host.orientation360]);
      expect(panel(0).orientation360).not.toBe((hip as Panel).orientation360);
      expect(panel(1).pitch).toBe(15);
    });

    it('a refit puts each roof window on the new plane under it, and says which it could not place', () => {
      const s = savedL(0);
      const zoneId = s.getState().zones[0].id;
      const slope = lSlope(s);
      const c = slope.coordinates.reduce((m, q) => ({ x: m.x + q.x / slope.coordinates.length, y: m.y + q.y / slope.coordinates.length }), { x: 0, y: 0 });
      const at = (x: number, y: number, name: string) => ({
        name, type: 'BuildingElementTransparent', zoneId, parent_element: slope.name, width: 0.6, height: 0.8, area: 0.48,
        coordinates: [{ x, y, z: 1 }, { x: x + 0.6, y, z: 1 }, { x: x + 0.6, y: y + 0.5, z: 1 }, { x, y: y + 0.5, z: 1 }],
      });
      const pv = (name: string) => ({ ...at(c.x - 0.3, c.y - 0.25, name), type: 'OnSiteGeneration', generation_type: 'PhotovoltaicSystem', parent_element: null, peak_power: 1 });
      s.getState().addElements([at(c.x - 0.3, c.y - 0.25, 'Roof window 1'), at(c.x - 0.3, c.y - 0.25, 'Roof window 2'), pv('PV array 1'), pv('PV array 2')] as never);
      const named = (name: string) => Object.values(s.getState().elementsById).find((e) => e.name === name)!;
      const hostOf = (name: string) => (named(name) as { _pvHostRoofId?: string })._pvHostRoofId;
      for (const name of ['PV array 1', 'PV array 2']) s.getState().updateElement(named(name).id, { coordinates: named(name).coordinates.map((q) => ({ ...q })) });
      expect(hostOf('PV array 2')).toBe(slope.id);
      // Roof window 2 and PV array 2 lie off the roof (as an older file could hold them); the roof is refitted from a gable.
      for (const name of ['Roof window 2', 'PV array 2']) {
        const e = named(name);
        s.getState().writeAs('derived', () => s.setState((st) => ({ elementsById: { ...st.elementsById, [e.id]: { ...e, coordinates: e.coordinates.map((q) => ({ ...q, x: q.x + 30 })) } } })));
      }
      const p = roofParameters(lAnchor(s))!;
      const done = drawRoofPart(s.getState(), { ...p, edges: { ...p.edges, W1: 'gable' } as RoofParameters['edges'] }, lAnchor(s));
      if ('problem' in done) throw new Error(done.problem);
      const byName = (name: string) => Object.values(s.getState().elementsById).find((e) => e.name === name)!;
      const host = byName(byName('Roof window 1').parent_element!);
      expect(getHemieBundle(host)?.kind).toBe('roof');
      expect((byName('Roof window 1') as { pitch?: number }).pitch).toBe((host as { pitch?: number }).pitch);
      expect(getHemieBundle(s.getState().elementsById[hostOf('PV array 1')!]!)?.kind).toBe('roof');
      expect(done.unplaced).toEqual(['Roof window 2', 'PV array 2']);
      expect(currentUndoToast()?.message).toBe('Vulcan could not place Roof window 2, PV array 2 on the new roof. Place them again.');
      // Each keeps its place, on no roof.
      expect(byName('Roof window 2').parent_element).toBeNull();
      // It keeps the tilt of the old roof, which no roof now gives it: the run stops.
      expect((byName('Roof window 2') as { pitch?: number }).pitch).toBe((slope as { pitch?: number }).pitch);
      const issues = (name: string) => validateElementCore(byName(name), { schemaPort: canonicalGeometrySchemaPort, elementsById: s.getState().elementsById }).issues
        .filter((w) => w.fieldKey === 'parent_element').map((w) => w.message);
      expect(issues('Roof window 2')).toEqual(['Roof window 2 (BuildingElementTransparent): This element is not on a roof. Move the element onto a roof.']);
      expect(issues('Roof window 1')).toEqual([]);
      expect(hostOf('PV array 2')).toBeUndefined();
    });

    /** A room in the roof as the editor saves it, and as an outside tool writes it: the anchor with its parameters, no plane. */
    const savedAndParametersOnly = (role?: (slopes: string[]) => string, name?: string) => {
      const store = createGeometryStore();
      store.getState().addZone({ name: 'Zone 1', floorArea: 40, height: 2.5, volume: 100 });
      const zoneId = store.getState().zones[0].id;
      store.getState().addElements(detached().map((e) => ({ ...e, id: undefined, zoneId })) as never);
      const placed = drawRoofPart(store.getState(), { level: 0, at, use: 'room', edges: gables, maxCeilingHeight: 2.1, kneeWallHeight: 1.1, roomLength: 4 });
      if ('problem' in placed) throw new Error(placed.problem);
      const again = createGeometryStore();
      again.getState().loadFromCSV(store.getState().generateCSV());
      const saved = again.getState().generateCSV();
      const anchor = Object.values(again.getState().elementsById).find((e) => getHemieBundle(e)?.parameters)!;
      const slopes = Object.values(again.getState().elementsById).flatMap((e) => (getHemieBundle(e)?.role.startsWith('slope') ? [getHemieBundle(e)!.role] : []));
      for (const m of Object.values(again.getState().elementsById)) if (getHemieBundle(m)?.kind === 'roof' && m.id !== anchor.id) again.getState().removeElement(m.id);
      again.getState().updateElement(anchor.id, { coordinates: [] } as never);
      if (role) again.getState().updateElement(anchor.id, { ...(name ? { name } : {}), extra_json: { ...anchor.extra_json, hemie_bundle: { ...getHemieBundle(anchor)!, role: role(slopes) } } } as never);
      const file = again.getState().generateCSV().split('\n').filter((line) => !line.startsWith('Provenance,')).join('\n');
      return { saved, file };
    };
    const roofMembers = (store: ReturnType<typeof createGeometryStore>) => Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof');

    it('a room in the roof the floor zone refuses is a problem, not a roof drawn', () => {
      const store = createGeometryStore();
      store.getState().addElements(detached().map((e) => ({ ...e, id: undefined })) as never);
      setConverterFloorZoneSource(null);
      try {
        const placed = drawRoofPart(store.getState(), { level: 0, at, use: 'room', edges: gables, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
        expect(placed).toEqual({ problem: expect.stringMatching(/cannot read the floor zone/) });
        expect(roofMembers(store)).toEqual([]);
      } finally {
        setFabricPresetRules(fakeFabricPresetRules);
      }
    });

    type Store = ReturnType<typeof createGeometryStore>;
    /**
     * Opens `file` in a host that loads its rules later (the web and Community apps); `meanwhile` runs before the
     * rules arrive, which they do after it (setFabricPresetRules) unless it failed them.
     */
    const openWhileRulesLoad = (file: string, meanwhile: (opened: Store) => void = () => {}) => {
      setFabricPresetRules(null);
      expectModelRules();
      dismissUndoToast();
      try {
        const opened = createGeometryStore();
        const loaded = opened.getState().loadFromCSV(file);
        meanwhile(opened);
        return { opened, loaded };
      } finally {
        expectModelRules(false);
        registerFakeModelRules();
        setFabricPresetRules(fakeFabricPresetRules);
      }
    };
    const undrawn = (store: Store) => expect(roofMembers(store).map((m) => m.coordinates.length)).toEqual([0]);
    const FAILED = /^Vulcan could not draw Roof 1\. Vulcan cannot read the floor zone, because the fabric presets could not load\. The converter did not start\./;

    it('a room in the roof saved as its parameters only, opened before the rules: drawn when they arrive, and the notice says so then', () => {
      const { saved, file } = savedAndParametersOnly();
      // Nothing drawn, nothing half drawn, until the rules arrive: the anchor is as the file wrote it.
      const { opened, loaded } = openWhileRulesLoad(file, undrawn);
      expect(loaded.warnings).toEqual([]);
      expect(loaded.notices).toEqual([]);
      expect(opened.getState().lateLoadNotice).toContain('Opening the model drew Roof 1 from its measurements and raised the walls under its room (Front from 2.5 m to 2.63 m and Rear from 2.5 m to 2.63 m).');
      expect(opened.getState().generateCSV()).toBe(saved);
    });

    it('opened before rules that then fail to load: the late notice says why it is not drawn, once', () => {
      const { file } = savedAndParametersOnly();
      const { opened, loaded } = openWhileRulesLoad(file, (store) => {
        failModelRules('The converter did not start.');
        undrawn(store);
      });
      expect(loaded.notices).toEqual([]);
      expect(opened.getState().lateLoadNotice).toMatch(FAILED);
      expect(currentUndoToast()).toBeNull();
    });

    it('a model closed before the rules arrive draws nothing later', () => {
      const { file } = savedAndParametersOnly();
      const { opened } = openWhileRulesLoad(file, (store) => store.getState().dispose());
      undrawn(opened);
      expect(opened.getState().lateLoadNotice).toBeNull();
    });

    it('opened where the rules could not load: not drawn, and the open says why, once', () => {
      const { file } = savedAndParametersOnly();
      setFabricPresetRules(null);
      expectModelRules();
      failModelRules('The converter did not start.');
      dismissUndoToast();
      try {
        const opened = createGeometryStore();
        const loaded = opened.getState().loadFromCSV(file);
        expect(loaded.notices).toEqual([]);
        expect(loaded.warnings).toEqual([expect.stringMatching(FAILED)]);
        undrawn(opened);
        expect(currentUndoToast()).toBeNull();
      } finally {
        expectModelRules(false);
        registerFakeModelRules();
        setFabricPresetRules(fakeFabricPresetRules);
      }
    });

    it('opened in a host with no rules (a script): drawn at once where it can be, and the open says why where it cannot', () => {
      const { file } = savedAndParametersOnly();
      setFabricPresetRules(null);
      try {
        const opened = createGeometryStore();
        const loaded = opened.getState().loadFromCSV(file);
        expect(loaded.warnings).toEqual(['Vulcan could not draw Roof 1. Vulcan cannot read the floor zone, because the fabric presets are not available. Reload the page.']);
        undrawn(opened);
        expect(opened.getState().lateLoadNotice).toBeNull();
      } finally {
        setFabricPresetRules(fakeFabricPresetRules);
      }
    });

    it('a roof part saved as its parameters only, its anchor written with another slope\'s role, opens drawn with the anchor as its first slope', () => {
      // The first slope's name, or the bundle's own (as the address estimate writes it).
      for (const name of [undefined, 'Roof 1']) {
        const { saved, file } = savedAndParametersOnly((slopes) => slopes[1]!, name);
        const opened = createGeometryStore();
        const loaded = opened.getState().loadFromCSV(file);
        expect(loaded.warnings).toEqual([]);
        expect(loaded.notices).toEqual(['Opening the model drew Roof 1 from its measurements and raised the walls under its room (Front from 2.5 m to 2.63 m and Rear from 2.5 m to 2.63 m).']);
        expect(opened.getState().generateCSV()).toBe(name ? saved.replace(/^Roof 1 Front slope,/m, `${name},`) : saved);
      }
    });

    it('set in, then common: the knee walls become external walls', () => {
      const p = { edges: gables, roomWalls: 'set-in' as const, roomWidth: 2.8, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 };
      const { store, placed, of } = room(detached(), p);
      drawRoofPart(store.getState(), { level: 0, at, use: 'room', ...p, roomWalls: 'common', roomWidth: undefined }, store.getState().elementsById[placed.anchorId]);
      expect(of('knee').map((k) => k.type)).toEqual(['BuildingElementOpaque', 'BuildingElementOpaque']);
    });

    it('a hipped semi: a party gable, a knee wall under the hip, drawn as a loft until the measurements are given', () => {
      const blank = room(semi(), { roomWalls: 'set-in' });
      expect(blank.of('knee')).toHaveLength(0);
      expect(roofBlankNotice('Roof 1', storeyOutline(blank.all(), 0, at)!, roofParameters(blank.store.getState().elementsById[blank.placed.anchorId])!)?.message)
        .toBe('Give Roof 1 a width and a max ceiling height.');
      const { of } = room(semi(), { roomWalls: 'set-in', roomWidth: 2.8, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
      expect(of('knee')).toHaveLength(3);
      expect(of('gable').map((g) => g.type)).toEqual(['BuildingElementPartyWall']);
    });

    it('common walls need a knee wall height: until given, a hipped roof is a loft and the notice names it', () => {
      const blank = room(detached(), { maxCeilingHeight: 2.1 });
      expect(blank.of('knee')).toHaveLength(0);
      expect(blank.of('slope').every((m) => (m as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof)).toBe(true);
      expect(roofBlankNotice('Roof 1', storeyOutline(blank.all(), 0, at)!, roofParameters(blank.store.getState().elementsById[blank.placed.anchorId])!)?.message)
        .toBe('Give Roof 1 a knee wall height.');
      // Hipped all round, its knee walls are the room's only walls.
      const { of } = room(detached(), { maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
      expect(of('knee').map((k) => k.type)).toEqual(Array(4).fill('BuildingElementOpaque'));
      expect(of('gable')).toHaveLength(0);
      // With no knee walls and no gable the room would have no walls at all.
      expect(fitRoofPart(storeyOutline(detached(), 0, at)!, { level: 0, at, use: 'room', maxCeilingHeight: 2.1, kneeWallHeight: 0 }))
        .toEqual({ problem: 'A room under a hipped roof needs knee walls: give a knee wall height above 0.' });
      // One gable and a hip end: HEM:EPC takes the hip end's wall from the knee wall under it.
      expect(fitRoofPart(storeyOutline(detached(), 0, at)!, { level: 0, at, use: 'room', edges: { East: 'gable' }, maxCeilingHeight: 2.1, kneeWallHeight: 0 }))
        .toEqual({ problem: 'A room under a hipped roof needs knee walls: give a knee wall height above 0.' });
    });

    it('a room too wide for a roof with gables at a corner is told the full width: the roof slopes one way', () => {
      // Gables on two sides that meet: the roof rises to their corner, with no ridge between gable
      // ends. No slope faces away from the front one: one slope across, up to Rear (`slopesOneWay`).
      const fit = fitRoofPart(storeyOutline(detached(), 0, at)!, { level: 0, at, use: 'room', edges: { Rear: 'gable', Party: 'gable' }, roomWalls: 'set-in', roomWidth: 7.5, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
      expect(fit).toEqual({ problem: 'Make the width at most the full width (5 m).' });
      // Gables at the two ends of one ridge: the width alone.
      const ends = fitRoofPart(storeyOutline(detached(), 0, at)!, { level: 0, at, use: 'room', edges: gables, roomWalls: 'set-in', roomWidth: 7.5, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
      expect(ends).toEqual({ problem: 'Make the width at most the full width (5 m).' });
    });

    it('a set-in room that leaves a sliver of eaves beside its knee walls draws, with a warning at its width', () => {
      // Full width 5 m: 4.9 m leaves 5 cm of eaves each side, most often a width measured on other wall lines.
      const placed = (roomWidth: number) => room(detached(), { edges: gables, roomWalls: 'set-in', roomWidth, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
      const warning = 'This width leaves less than 0.3 m of eaves beside each knee wall. Check that you measured the width on the plan\'s wall lines, or set Walls at the foot of the slopes to Common.';
      const warned = (roomWidth: number) => {
        const { store, placed: part } = placed(roomWidth);
        const elementsById = store.getState().elementsById;
        return roomEavesWarning(elementsById[part.anchorId], Object.values(elementsById));
      };
      expect(warned(4.9)).toBe(warning);
      // A width within 5 cm of the full width is drawn with common walls (`setInAsWide`): no eaves, no warning.
      expect(warned(4.94)).toBe(warning);
      expect(warned(5)).toBeNull();
      expect(warned(4.4)).toBeNull();
      // A width rounded up to the centimetre: no warning.
      expect(warned(4.41)).toBeNull();
      // It still draws, and the warning shows at Width.
      const { store, placed: part } = placed(4.9);
      const anchor = store.getState().elementsById[part.anchorId];
      expect('faces' in fitRoofPart(storeyOutline(detached(), 0, at)!, roofParameters(anchor)!)).toBe(true);
      const fields = validateElementCore(anchor, { schemaPort: canonicalGeometrySchemaPort, elementsById: store.getState().elementsById })
        .warnings.filter((w) => w.message.endsWith(warning)).map((w) => w.fieldKey);
      expect(fields).toEqual(['roomWidth']);
    });

    it('a room in the roof with gables at more than two ends: the converter\'s stop shows at the roof\'s Use choice', () => {
      // A T, 12 × 5 with a 4 × 4 stem, a gable at the end of each of its three wings. The converter alone counts the
      // ends (hemie.rs room_in_roof, E_EPC_HEMIE_ROOM_THIRD_GABLE) and puts its stop at the anchor's use, which the
      // roof's editor shows at its Use choice.
      const t = [wall('Front', [0, 0], [12, 0]), wall('East', [12, 0], [12, 5]), wall('Rear E', [12, 5], [8, 5]), wall('Stem E', [8, 5], [8, 9]), wall('Stem N', [8, 9], [4, 9]), wall('Stem W', [4, 9], [4, 5]), wall('Rear W', [4, 5], [0, 5]), wall('West', [0, 5], [0, 0])];
      const { store, placed } = room(t, { maxCeilingHeight: 2.1, kneeWallHeight: 1.1, edges: { East: 'gable', West: 'gable', 'Stem N': 'gable' } });
      const anchor = store.getState().elementsById[placed.anchorId];
      const zones = [{ id: anchor.zoneId!, name: 'Zone 1' }];
      expect(resolveIssueTarget(`/Zone/Zone 1/BuildingElement/${anchor.name}/use`, { zones, elements: Object.values(store.getState().elementsById) }))
        .toMatchObject({ elementId: anchor.id, fieldKey: 'use' });
    });

    describe('a room over one wing of an L', () => {
      // The main part 8 × 5 and a rear wing 3 × 3 at its east end.
      const l = () => [wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 8]), wall('Wing N', [8, 8], [5, 8]), wall('Wing W', [5, 8], [5, 5]), wall('Rear', [5, 5], [0, 5]), wall('West', [0, 5], [0, 0])];
      const measures = { maxCeilingHeight: 2.1, kneeWallHeight: 1.1 };
      const plan = (e: Element) => e.coordinates.map((q) => [q.x, q.y]);
      const within = (e: Element, [x0, x1]: number[], [y0, y1]: number[]) => e.coordinates.every((q) => q.x >= x0 - 0.05 && q.x <= x1 + 0.05 && q.y >= y0 - 0.05 && q.y <= y1 + 0.05);

      it('the rear wing: one ridge, its gable and a wall to the loft at the junction, a knee wall each side, no wings warning', () => {
        const { of } = room(l(), { ...measures, edges: { 'Wing N': 'gable' }, roomWing: 'Wing N' });
        expect(of('knee').map((k) => [k.name, plan(k)]).sort()).toEqual([
          ['Roof 1 East knee wall', [[8, 5], [8, 8]]],
          ['Roof 1 Wing W knee wall', [[5, 8], [5, 5]]],
        ]);
        expect(of('gable').map((g) => g.name).sort()).toEqual(['Roof 1 Wing N gable', 'Roof 1 wall to the loft']);
        const loft = of('gable').find((g) => g.name === 'Roof 1 wall to the loft')!;
        expect(plan(loft).map(([, y]) => y)).toEqual([5, 5]);
        expect(num(loft, 'width')).toBe(3);
        // The room's slopes are the wing's own; the main roof is loft.
        const heated = of('slope').filter((m) => !(m as unknown as { is_unheated_pitched_roof: boolean }).is_unheated_pitched_roof);
        expect(heated).toHaveLength(2);
        expect(heated.every((m) => within(m, [5, 8], [5, 8]))).toBe(true);
        expect(of('loft').length).toBeGreaterThan(0);
      });

      it('the main part: its whole length, past the rear wing on its side, whose roof over the room is loft', () => {
        const { of, all } = room(l(), { ...measures, edges: { West: 'gable' }, roomWing: 'West' });
        // The rear wall stops at the wing: there a knee wall to the wing's loft.
        expect(of('knee').map((k) => [k.name, k.type, num(k, 'width')]).sort()).toEqual([
          ['Roof 1 East knee wall', 'BuildingElementOpaque', 5], ['Roof 1 Front knee wall', 'BuildingElementOpaque', 8],
          ['Roof 1 Rear knee wall 2', 'BuildingElementAdjacentUnconditionedSpace_Simple', 3], ['Roof 1 Rear knee wall', 'BuildingElementOpaque', 5],
        ]);
        expect(of('gable').map((g) => g.name)).toEqual(['Roof 1 West gable']);
        expect(roofPartSpaces(all())[0]!.floorArea).toBe(8 * 5);
        const heated = of('slope').filter((m) => !(m as unknown as { is_unheated_pitched_roof: boolean }).is_unheated_pitched_roof);
        expect(heated.every((m) => within(m, [0, 8], [0, 5]))).toBe(true);
        // Each plane once: the slopes are the floor over the cosine of their pitch, those under the wing's roof too.
        expect(heated.reduce((sum, m) => sum + num(m, 'area') * Math.cos((num(m, 'pitch') * Math.PI) / 180), 0)).toBeCloseTo(40, 0);
      });

      it.each([{ roomWalls: 'common' }, { roomWalls: 'set-in', roomWidth: 2.5 }] as const)('a narrower wing beside a taller roof, $roomWalls walls: its wall to the loft is the room\'s own section, as its gable is, at any bearing', (own) => {
        for (let deg = 0; deg < 360; deg += 7) {
          const [c, s] = [Math.cos(deg * Math.PI / 180), Math.sin(deg * Math.PI / 180)];
          const turn = ([x, y]: number[]): [number, number] => [Math.round((at.x + (x! - at.x) * c - (y! - at.y) * s) * 100) / 100, Math.round((at.y + (x! - at.x) * s + (y! - at.y) * c) * 100) / 100];
          const plan: Array<[string, number[]]> = [['Front', [0, 0]], ['East', [8, 0]], ['Wing S', [8, 1.5]], ['Wing E', [11, 1.5]], ['Rear', [11, 5]], ['West', [0, 5]]];
          const { of } = room(plan.map(([name, q], i) => wall(name, turn(q), turn(plan[(i + 1) % plan.length]![1]))), { maxCeilingHeight: 2, kneeWallHeight: 0.8, ...own, edges: { 'Wing E': 'gable', West: 'gable', East: 'gable' }, roomWing: 'Wing E' });
          const [gable, loft] = ['Roof 1 Wing E gable', 'Roof 1 wall to the loft'].map((name) => { const g = of('gable').find((m) => m.name === name)!; return num(g, 'width') * num(g, 'height'); });
          expect(Math.abs(loft! - gable!), `${deg}°: ${loft} for ${gable} m²`).toBeLessThan(0.06);
        }
      });

      // Each floor worked out by hand: the length of the room's own part by its width, whatever part is on its side.
      const squarePlans: Array<[string, Array<[string, number, number]>, string[], string, number]> = [
        ['a stepped house, the room over its west half', [['Front', 0, 0], ['East', 10, 0], ['Rear E', 10, 6], ['Step', 5, 6], ['Rear W', 5, 6.6], ['West', 0, 6.6]], ['East', 'West'], 'West', 5 * 6.6],
        ['hipped, a part in line with the front', [['Front', 0, 0], ['Part E', 13, 0], ['Part N', 13, 4.5], ['East', 10, 4.5], ['Rear', 10, 7], ['West', 0, 7]], [], 'West', 10 * 7],
        ['hipped, the west end stepped out', [['Front', -0.6, 0], ['East', 10, 0], ['Rear', 10, 6], ['West B', 0, 6], ['Step', 0, 4], ['West A', -0.6, 4]], [], 'East', 10 * 6],
        ['hipped, a rear part and an east part', [['Front', 0, 0], ['East A', 10, 0], ['Part S', 10, 1], ['Part E', 13, 1], ['Part N', 13, 4], ['East B', 10, 4], ['Rear E', 10, 6.6], ['Back E', 8, 6.6], ['Back N', 8, 9.6], ['Back W', 5, 9.6], ['Rear W', 5, 6.6], ['West', 0, 6.6]], [], 'West', 10 * 6.6],
      ];
      const squareWalls = (corners: Array<[string, number, number]>, deg: number) => {
        const t = (deg * Math.PI) / 180;
        const on = ([, x, y]: [string, number, number]): [number, number] => [Math.round((x * Math.cos(t) - y * Math.sin(t)) * 100) / 100, Math.round((x * Math.sin(t) + y * Math.cos(t)) * 100) / 100];
        return { walls: corners.map((c, i) => wall(c[0], on(c), on(corners[(i + 1) % corners.length]!))), at: { x: on(['', 2, 3])[0], y: on(['', 2, 3])[1] } };
      };
      // At 23° the fit cuts the stepped house along its rear walls, so its west end is the 0.6 m strip's: the roof itself.
      it.each(squarePlans.flatMap(([name, ...rest]) => [0, 23].filter((deg) => deg === 0 || !name.startsWith('a stepped')).map((deg) => [name, deg, ...rest] as const)))('%s, plan at %s°: the room has all of the floor of its part', (_name, deg, corners, gabled, roomWing, floor) => {
        const { walls, at: where } = squareWalls(corners, deg);
        const { store } = room(walls, { at: where, edges: Object.fromEntries(gabled.map((g) => [g, 'gable' as const])), roomWing, maxCeilingHeight: 2.1, kneeWallHeight: 0.6, roomWalls: 'common' });
        expect(Math.abs(roofPartSpaces(Object.values(store.getState().elementsById))[0]!.floorArea - floor)).toBeLessThan(0.1);
      });

      it('an east part and a rear part both turned, the room over the rear part: the draw ends, its walls closed', () => {
        // A cut that ends on a corner leaves a stretch of no length, which the walls once looped on.
        const corners: Array<[string, number, number]> = [['East', -6.55, 7.51], ['Rear', -9.52, 5.86], ['Part A', -7.02, 1.35], ['Part End', -9.32, -2.34], ['Part B', -5.43, -4.76], ['West', -3.76, -2.08], ['Front', 0, 0], ['Ext S', -4.72, 8.52], ['Ext E', -5.85, 9.04]];
        const { members, all } = room(corners.map(([name, x, y], i) => wall(name, [x, y], [corners[(i + 1) % corners.length]![1], corners[(i + 1) % corners.length]![2]])), { at: { x: -2.79, y: -0.63 }, edges: { West: 'gable', 'Part End': 'gable' }, roomWing: 'Part End', maxCeilingHeight: 2, kneeWallHeight: 0.3, roomWalls: 'common' });
        expect(members().filter((m) => getHemieBundle(m)!.role.startsWith('gable')).length).toBeGreaterThan(1);
        expect(roofPartSpaces(all())[0]!.floorArea).toBeGreaterThan(2);
      });

      it('two turned parts, a junction that only one of its two wings is found to have: the room is drawn', () => {
        const corners: Array<[string, number, number]> = [['Rear A', -9.66, -3.61], ['Rear End', -11.75, -3.48], ['Rear B', -11.86, -5.2], ['Part A', -10.04, -5.31], ['Part End', -8.06, -8.54], ['Part B', -5.51, -6.98], ['Rear', -5.94, -6.27], ['West', -1.74, -7.27], ['Front', 0, 0], ['East', -8.31, 1.99]];
        const { all } = room(corners.map(([name, x, y], i) => wall(name, [x, y], [corners[(i + 1) % corners.length]![1], corners[(i + 1) % corners.length]![2]])), { at: { x: -1.84, y: -3.4 }, edges: { 'Rear End': 'gable', 'Part End': 'gable', West: 'gable', East: 'gable' }, roomWing: 'West', maxCeilingHeight: 2.1, kneeWallHeight: 0.6, roomWalls: 'common' });
        expect(roofPartSpaces(all())[0]!.floorArea).toBeGreaterThan(20);
      });

      it('a wall that two wings have within the tolerance does not name one: the draw is refused with its fix, never drawn with no room, on open too', () => {
        const corners: Array<[string, number, number]> = [['Front', 0, 0], ['GE1', 11.14, 0], ['PS', 11.14, 0.6], ['GPE', 13.83, 0.6], ['PN', 13.83, 2.93], ['GE2', 11.14, 2.93], ['RearE', 11.14, 5.4], ['RE', 9.5, 5.4], ['GRN', 9.5, 7.19], ['RW', 6.96, 7.19], ['RearW', 6.96, 5.4], ['GW', 0, 5.4]];
        const walls = corners.map(([name, x, y], i) => wall(name, [x, y], [corners[(i + 1) % corners.length]![1], corners[(i + 1) % corners.length]![2]]));
        const over = (roomWing: string) => ({ at: { x: 10.14, y: 2.7 }, edges: { GE1: 'gable', GPE: 'gable', GE2: 'gable', GRN: 'gable', GW: 'gable' }, roomWing, maxCeilingHeight: 2.1, kneeWallHeight: 0.6, roomWalls: 'set-in', roomWidth: 4.2 }) as const;
        const refused = 'Room over names GE1, which does not close one wing of this roof now. Set Room over again.';
        expect(() => room(walls, over('GE1'))).toThrow(refused);
        // The fix: Room over the west end, which names the main part, 11.14 m long.
        const { all } = room(walls, over('GW'));
        expect(roofPartSpaces(all())[0]!.floorArea).toBeCloseTo(11.14 * 4.2, 1);
        // A saved model that names GE1 keeps its roof as it is and says so.
        const store = zonedRoom(walls, over('GW'));
        const anchor = Object.values(store.getState().elementsById).find((e) => roofParameters(e))!;
        const bundle = getHemieBundle(anchor)!;
        store.getState().updateElementsBulk({ [anchor.id]: { extra_json: JSON.parse(JSON.stringify(anchor.extra_json).replace('"roomWing":"GW"', '"roomWing":"GE1"')) } });
        const reopened = createGeometryStore();
        const { warnings } = reopened.getState().loadFromCSV(store.getState().generateCSV());
        expect(warnings.join('\n')).toContain(`so the roof keeps its saved planes. ${refused}`);
        expect(getHemieBundleMembers(Object.values(reopened.getState().elementsById), bundle.bundle_id)).toHaveLength(getHemieBundleMembers(Object.values(store.getState().elementsById), bundle.bundle_id).length);
      });

      it('a wing a few degrees off the main part: its slope over two eaves walls that bend keeps its outside knee wall and its floor', () => {
        const plan: Array<[number, number]> = [[-0.25, 9.03], [0, 5.47], [0, 0], [10, 0], [10, 5.6], [3.8, 5.6], [3.54, 9.29]];
        const { all, members } = room(plan.map((q, i) => wall(`W${i}`, q, plan[(i + 1) % plan.length]!)), { at: { x: 5, y: 2 }, pitchChoice: 30, roomWing: 'W6', maxCeilingHeight: 2.1, kneeWallHeight: 1, ceilingWidth: 1, roomWalls: 'common' });
        const area = (role: string) => num(members().find((m) => getHemieBundle(m)!.role === role)!, 'area');
        // W0 from its corner to the main part's rear wall line (y = 5.6): 3.44 m by the knee height of 1 m.
        expect(area('knee:W0')).toBeCloseTo(Math.hypot(0.25 * (9.03 - 5.6) / (9.03 - 5.47), 9.03 - 5.6), 1);
        // The wing's plan past that line, by its corners.
        const wing = [[-0.25, 9.03], [-0.009, 5.6], [3.8, 5.6], [3.54, 9.29]];
        const floor = Math.abs(wing.reduce((sum, [x, y], i) => sum + x! * wing[(i + 1) % 4]![1]! - wing[(i + 1) % 4]![0]! * y!, 0)) / 2;
        expect(roofPartSpaces(all())[0]!.floorArea).toBeCloseTo(floor, 1);
      });

      it('an outside edge at the knee height that is not eaves has a knee wall: a half-hip end as low as the room\'s knee walls', () => {
        const plan: Array<[number, number]> = [[0, 0], [7.43, 5.6], [4.54, 9.43], [1.26, 6.96], [0.72, 7.68], [-3.43, 4.55]];
        const { members } = room(plan.map((q, i) => wall(`W${i}`, q, plan[(i + 1) % plan.length]!)), { at: { x: 2, y: 4 }, edges: { W1: 'half-hip', W5: 'half-hip' }, halfHipHeight: 1.2, roomWing: 'W1', maxCeilingHeight: 2.1, kneeWallHeight: 1, roomWalls: 'set-in', roomWidth: 2.3 });
        // The room's width of 2.3 m by 1 m.
        const end = members().filter((m) => /^(knee|gable):W1$/.test(getHemieBundle(m)!.role));
        expect(end.map((m) => [getHemieBundle(m)!.role, m.type, num(m, 'area')])).toEqual([['knee:W1', 'BuildingElementOpaque', 2.3]]);
      });

      it('an eaves wall beside another wing keeps its eaves: the room has a knee wall on it', () => {
        const plan: Array<[number, number]> = [[-2.55, 6.01], [0, 0], [6.71, 2.85], [4.88, 7.16], [6.02, 7.84], [5.08, 9.43], [4.16, 8.88], [4.05, 10.9], [0.19, 10.69], [0.37, 7.25]];
        const { members } = room(plan.map((q, i) => wall(`W${i}`, q, plan[(i + 1) % plan.length]!)), { at: { x: 1, y: 4 }, roomWing: 'W0', maxCeilingHeight: 2.1, kneeWallHeight: 0.6, roomWalls: 'common' });
        const over = members().filter((m) => /^(knee|gable):W9$/.test(getHemieBundle(m)!.role));
        expect(over.map((m) => getHemieBundle(m)!.role)).toEqual(['knee:W9']);
        // The whole wall, 3.17 m, by the knee height.
        expect(num(over[0]!, 'width')).toBeCloseTo(Math.hypot(2.92, 1.24), 1);
        expect(num(over[0]!, 'area')).toBeCloseTo(0.6 * Math.hypot(2.92, 1.24), 1);
      });

      it('an eaves wall under another wing\'s higher roof has the wall up to that roof', () => {
        // The fit keeps a roof 3 to 4 cm over W7's eaves (under the 0.3 m it redraws): where the room's floor meets W7, the
        // wall runs up to that roof, so it is a gable (taller than the knee height), not a knee wall.
        const plan: Array<[number, number]> = [[2.9, 4.8], [1.59, 6.31], [2.57, 7.16], [0.6, 9.43], [-0.38, 8.57], [-3, 11.59], [-7.38, 7.79], [-4.69, 4.69], [-7.11, 2.59], [-5.07, 0.25], [-2.66, 2.35], [-1.48, 0.99]];
        const { members } = room(plan.map((q, i) => wall(`W${i}`, q, plan[(i + 1) % plan.length]!)), { at: { x: -5.3, y: 2.5 }, pitchChoice: 30, maxCeilingHeight: 2.1, kneeWallHeight: 0.6, roomWalls: 'common' });
        const over = members().filter((m) => /^(knee|gable):W7$/.test(getHemieBundle(m)!.role));
        expect(over.map((m) => getHemieBundle(m)!.role)).toEqual(['gable:W7']);
      });

      it('a saved slope over the loft in pieces keeps the insulation of each piece where it is when the open cuts it in another order, and says which it joined', () => {
        // A shorter room at the east gable of a house stepped out 0.91 m at its west end: loft at both ends.
        const plan: Array<[string, number, number]> = [['Front', -0.91, 0], ['GE', 7.02, 0], ['Rear', 7.02, 5.85], ['GW1', 0, 5.85], ['St', 0, 1.85], ['GW2', -0.91, 1.85]];
        const walls = plan.map(([name, x, y], i) => wall(name, [x, y], [plan[(i + 1) % plan.length]![1], plan[(i + 1) % plan.length]![2]]));
        const store = zonedRoom(walls, { at: { x: 6.02, y: 2.92 }, edges: { GE: 'gable', GW1: 'gable', GW2: 'gable' }, roomWing: 'GE', maxCeilingHeight: 2.1, kneeWallHeight: 0.6, roomWalls: 'set-in', roomWidth: 4.65, roomLength: 2.81 });
        const lofts = (s: typeof store) => Object.values(s.getState().elementsById).filter((m) => getHemieBundle(m)?.role.startsWith('loft'));
        // As releases up to 19 December 2026 saved it: the front slope's loft past the west end of the room in two
        // pieces, cut at the step's line, and its pieces numbered from the east end.
        const front = (s: typeof store) => lofts(s).filter((m) => getHemieBundle(m)!.role.startsWith('loft:Front'));
        const [east, west] = [...front(store)].sort((a, b) => b.coordinates[0]!.x - a.coordinates[0]!.x);
        const role = (m: Element, r: string) => ({ extra_json: { ...m.extra_json, hemie_bundle: { ...getHemieBundle(m)!, role: r } } });
        const at1 = (x: number, y: number) => ({ x, y, z: 1 });
        store.getState().updateElementsBulk({
          [east!.id]: role(east!, 'loft:Front'),
          [west!.id]: { ...role(west!, 'loft:Front:2'), coordinates: [at1(-0.91, 0), at1(0, 0), at1(0, 0.925), at1(-0.91, 0.925)] },
        });
        store.getState().addElements([{ ...west!, id: undefined, name: 'Roof 1 Front slope over the loft 3', ...role(west!, 'loft:Front:3'), coordinates: [at1(0, 0), at1(2.105, 0), at1(2.105, 2.925), at1(0, 2.925), at1(0, 0.925)] }] as never);
        const spots = lofts(store).map((m, i) => ({ at: pointInsidePolygon(m.coordinates), thickness: 50 + 10 * i }));
        store.getState().updateElementsBulk(Object.fromEntries(lofts(store).map((m, i) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: spots[i]!.thickness } }])));
        // The edits above stand for the saved file, not for an edit by hand: the roof is still the fit's.
        const anchor = Object.values(store.getState().elementsById).find((m) => roofParameters(m)?.drawn)!;
        const tag = getHemieBundle(anchor)!;
        store.getState().updateElementsBulk({ [anchor.id]: { extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...roofParameters(anchor)!, drawn: undefined } } } } });
        const reopened = createGeometryStore();
        const { notices } = reopened.getState().loadFromCSV(store.getState().generateCSV());
        expect(notices.join('\n')).toContain('drew Roof 1 again');
        for (const { at: spot, thickness } of spots) {
          const now = lofts(reopened).find((m) => isPointInPolygon2D(spot, m.coordinates))!;
          const joined = notices.join('\n').includes(`because it is part of ${now.name} now. Check the fabric of ${now.name}`);
          expect(now.extra_json?.insulation_thickness === thickness || joined, `${now.name} at ${spot.x.toFixed(1)}, ${spot.y.toFixed(1)}`).toBe(true);
        }
      });

      it('a saved roof that is today\'s roof cut into other pieces, or with a plane moved past 1 cm, is drawn again, with the notice', () => {
        const plan: Array<[string, number, number]> = [['Front', -0.91, 0], ['GE', 7.02, 0], ['Rear', 7.02, 5.85], ['GW1', 0, 5.85], ['St', 0, 1.85], ['GW2', -0.91, 1.85]];
        const walls = plan.map(([name, x, y], i) => wall(name, [x, y], [plan[(i + 1) % plan.length]![1], plan[(i + 1) % plan.length]![2]]));
        // The warnings of the last `saved`: of its open, of an open whose rules come late, and of a replace, rules late or not.
        let warned: string[] = [];
        const saved = (change: (store: ReturnType<typeof zonedRoom>, loft: Element) => void) => {
          const store = zonedRoom(walls, { at: { x: 6.02, y: 2.92 }, edges: { GE: 'gable', GW1: 'gable', GW2: 'gable' }, roomWing: 'GE', maxCeilingHeight: 2.1, kneeWallHeight: 0.6, roomWalls: 'set-in', roomWidth: 4.65, roomLength: 2.81 });
          const rear = Object.values(store.getState().elementsById).find((m) => getHemieBundle(m)?.role === 'loft:Rear')!;
          expect(rear.coordinates.map((q) => [q.x, q.y].map((v) => Math.round(v * 1000) / 1000))).toEqual([[7.02, 5.85], [4.915, 5.85], [4.915, 2.925], [7.02, 2.925]]);
          change(store, rear);
          // The edits stand for the saved file, not for an edit by hand: the roof is still the fit's.
          const anchor = Object.values(store.getState().elementsById).find((m) => roofParameters(m))!;
          store.getState().updateElementsBulk({ [anchor.id]: { extra_json: { ...anchor.extra_json, hemie_bundle: { ...getHemieBundle(anchor)!, parameters: { ...roofParameters(anchor)!, drawn: undefined } } } } });
          const csv = store.getState().generateCSV();
          const { notices, warnings } = createGeometryStore().getState().loadFromCSV(csv);
          const late = (open: (opened: ReturnType<typeof createGeometryStore>) => void) => {
            const opened = createGeometryStore();
            setFabricPresetRules(null);
            expectModelRules();
            try {
              open(opened);
            } finally {
              expectModelRules(false);
              registerFakeModelRules();
              setFabricPresetRules(fakeFabricPresetRules);
            }
            return opened.getState().lateLoadNotice ?? '';
          };
          const replaced = (rulesLate: boolean) => {
            const opened = createGeometryStore();
            opened.getState().loadFromCSV(csv);
            if (!rulesLate) opened.getState().replaceDocumentFromCsv(csv, { currentFloorId: null, floors: opened.getState().floors });
            else late(() => opened.getState().replaceDocumentFromCsv(csv, { currentFloorId: null, floors: opened.getState().floors }));
            return opened.getState().lateLoadNotice ?? '';
          };
          warned = [warnings.join('\n'), late((opened) => opened.getState().loadFromCSV(csv)), replaced(false), replaced(true)];
          return notices.join('\n');
        };
        const at1 = (x: number, y: number) => ({ x, y, z: 1 });
        const ring = (xs: [number, number]) => [at1(xs[1], 5.85), at1(xs[0], 5.85), at1(xs[0], 2.925), at1(xs[1], 2.925)];
        // The rear slope's loft in two pieces, cut at x = 6.
        const cut = saved((store, rear) => {
          store.getState().updateElementsBulk({ [rear.id]: { coordinates: ring([6, 7.02]), area: 3.66 } as Partial<Element> });
          store.getState().addElements([{ ...rear, id: undefined, name: 'Roof 1 Rear slope over the loft 3', coordinates: ring([4.915, 6]), area: 3.9, extra_json: { ...rear.extra_json, hemie_bundle: { ...getHemieBundle(rear)!, role: 'loft:Rear:3' } } }] as never);
        });
        // HEM takes each piece as a member: the open draws the roof again, in one piece there, and says so.
        expect(cut).toContain('Vulcan drew Roof 1 again');
        expect(cut).toContain('Its slopes are in');
        // The same piece 2 cm to the east: the same areas, over another plan.
        const moved = saved((store, rear) => store.getState().updateElementsBulk({ [rear.id]: { coordinates: ring([4.935, 7.04]) } as Partial<Element> }));
        expect(moved).toContain('Vulcan drew Roof 1 again');
        // The two pieces 2 cm to the east, so the open draws the roof again and joins them, one with a name the user typed:
        // the same fabric has its line and says the name goes; other fabric says the fabric goes, and what to check.
        const typed = (insulation?: number, name = 'Loft over bedroom') => saved((store, rear) => {
          store.getState().addElements([{ ...rear, id: undefined, name: 'Roof 1 Rear slope over the loft 3', coordinates: ring([4.935, 6.02]), area: 3.9, extra_json: { ...rear.extra_json, hemie_bundle: { ...getHemieBundle(rear)!, role: 'loft:Rear:3' } } }] as never);
          store.getState().updateElementsBulk({ [rear.id]: { name, coordinates: ring([6.02, 7.04]), area: 3.66, extra_json: { ...rear.extra_json, ...(insulation === undefined ? {} : { insulation_thickness: insulation }) } } as Partial<Element> });
        });
        const same = typed();
        expect(same).toContain('Loft over bedroom is part of Roof 1 Rear slope over the loft 3 now, and its name is not kept.');
        expect(same).not.toContain('The fabric of Loft over bedroom');
        const other = typed(250);
        expect(other).toContain('The fabric of Loft over bedroom');
        expect(other).toContain('is left out, because it is part of Roof 1 Rear slope over the loft 3 now. Check the fabric of Roof 1 Rear slope over the loft 3.');
        expect(other).not.toContain('its name is not kept');
        // A name Vulcan gives a piece of that slope, numbered, is not one the user typed: no line.
        expect(typed(undefined, 'Roof 1 Rear slope over the loft 4')).not.toContain('Roof 1 Rear slope over the loft 4');
        // A name the user typed that starts with the roof's is still theirs.
        expect(typed(undefined, 'Roof 1 bedroom loft')).toContain('Roof 1 bedroom loft is part of Roof 1 Rear slope over the loft 3 now, and its name is not kept.');
        // A wall to the loft the open takes out, with fabric no wall of its group left has: its line names the fabric.
        // One with the fabric of the walls left has none. The pieces 2 cm east make the open draw the roof again.
        const extraWall = (fabric: Record<string, unknown>) => saved((store, rear) => {
          store.getState().updateElementsBulk({ [rear.id]: { coordinates: ring([4.935, 7.04]) } as Partial<Element> });
          const wall = Object.values(store.getState().elementsById).find((m) => getHemieBundle(m)?.role.startsWith('gable:loft'))!;
          const at = wall.coordinates.map((q) => ({ ...q, x: q.x - 1 }));
          store.getState().addElements([{ ...wall, id: undefined, name: 'Wall by the tank', coordinates: at, extra_json: { ...wall.extra_json, ...fabric, hemie_bundle: { ...getHemieBundle(wall)!, role: 'gable:loft:tank' } } }] as never);
        });
        expect(extraWall({ u_value: 0.9 })).toContain('The fabric of Wall by the tank (U-value 0.9 W/m²K) is left out, because Roof 1 has no wall there now.');
        // That line names the wall, so the warning of what Save deletes does not list its row again, on any open.
        expect(warned.filter((w) => w.includes('Wall by the tank row'))).toEqual([]);
        expect(extraWall({})).not.toContain('Wall by the tank');
        // With no fabric line, the warning lists the row Save deletes, on every open.
        expect(warned.map((w) => w.includes('Wall by the tank row in Non-Exposed Elements is left out, because Vulcan drew its roof again without it'))).toEqual([true, true, true, true]);
        // A plane the open takes out with no plane drawn over it now, with fabric no plane of its kind left has: its line
        // names the fabric. One with the fabric of the planes left has none.
        const extraPlane = (fabric: Record<string, unknown>) => saved((store, rear) => {
          store.getState().updateElementsBulk({ [rear.id]: { coordinates: ring([4.935, 7.04]) } as Partial<Element> });
          store.getState().addElements([{ ...rear, id: undefined, name: 'Loft by the tank', coordinates: ring([20, 21]), area: 3.6, extra_json: { ...rear.extra_json, ...fabric, hemie_bundle: { ...getHemieBundle(rear)!, role: 'loft:Rear:9' } } }] as never);
        });
        expect(extraPlane({ insulation_thickness: 250 })).toContain('The fabric of Loft by the tank');
        expect(extraPlane({ insulation_thickness: 250 })).toContain('is left out, because Roof 1 has no plane there now.');
        expect(extraPlane({})).not.toContain('The fabric of Loft by the tank');
        // One Vulcan drew, with nothing the user set, has nothing to leave out, though every plane left has typed fabric.
        const derived = saved((store, rear) => {
          const lofts = Object.values(store.getState().elementsById).filter((m) => getHemieBundle(m)?.role.startsWith('loft:'));
          store.getState().updateElementsBulk(Object.fromEntries(lofts.map((m) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: 250 } } as Partial<Element>])));
          store.getState().updateElementsBulk({ [rear.id]: { coordinates: ring([4.935, 7.04]) } as Partial<Element> });
          store.getState().addElements([{ id: undefined, name: 'Loft sliver', type: rear.type, zoneId: rear.zoneId, pitch: (rear as { pitch?: number }).pitch, orientation360: (rear as { orientation360?: number }).orientation360,
            base_height: (rear as { base_height?: number }).base_height, coordinates: ring([20, 21]), area: 3.6, extra_json: { hemie_bundle: { ...getHemieBundle(rear)!, role: 'loft:Rear:9' } } }] as never);
        });
        expect(derived).not.toContain('Loft sliver');
        // A gable saved drawn the other way along its line faces the other way (HEM reads its orientation): the open draws
        // it again its own way, and the line says so.
        const flipped = saved((store) => {
          const gable = Object.values(store.getState().elementsById).find((m) => getHemieBundle(m)?.role.startsWith('gable:') && m.coordinates.length === 2)!;
          const o = (gable as { orientation360: number }).orientation360;
          store.getState().updateElementsBulk({ [gable.id]: { coordinates: [...gable.coordinates].reverse(), orientation360: (o + 180) % 360 } as Partial<Element> });
        });
        expect(flipped).toMatch(/orientation changed from .*, because an earlier version drew the wall the other way along its line\./);
        // One saved turned 0.12° about its middle, as an earlier fit drew both walls to the loft of a released model:
        // the open draws it on today's line, and the line says how far its way turned.
        const turned = saved((store) => {
          const wall = Object.values(store.getState().elementsById).find((m) => m.name.includes('wall to the loft'))!;
          const [a, b] = wall.coordinates as Array<{ x: number; y: number; z?: number }>;
          const [mx, my, t] = [(a!.x + b!.x) / 2, (a!.y + b!.y) / 2, (0.12 * Math.PI) / 180];
          const turn = (p: { x: number; y: number; z?: number }) => ({ ...p, x: mx + (p.x - mx) * Math.cos(t) - (p.y - my) * Math.sin(t), y: my + (p.x - mx) * Math.sin(t) + (p.y - my) * Math.cos(t) });
          const o = (wall as { orientation360: number }).orientation360;
          store.getState().updateElementsBulk({ [wall.id]: { coordinates: wall.coordinates.map(turn), orientation360: (o + 359.88) % 360 } as Partial<Element> });
        });
        expect(turned).toMatch(/orientation changed from .*, because an earlier version drew the wall facing 0\.12° another way\./);
      });

      it('a room saved square to one eaves of two 1.9° apart is drawn square to the ridge on open, and the notice gives its new floor', () => {
        // 8 m along the south eaves, the north eaves 1.9° off it, the east gable slanted; a set-in room 5 m long from the west
        // gable. The planes an earlier fit saved, square to the south eaves (19.29 m² of floor): each member's outline, by role.
        const plan: Array<[string, number, number]> = [['S', 0, 0], ['E', 8, 0], ['N', 9.2, 6.6], ['W', 0, 6.3]];
        const walls = plan.map(([name, x, y], i) => wall(name, [x, y], [plan[(i + 1) % 4]![1], plan[(i + 1) % 4]![2]]));
        const earlier: Record<string, Array<[number, number]>> = {
          'void:S': [[0, 0], [5.003, 0], [4.963, 1.22], [0, 1.22]], 'slope:S': [[0, 1.22], [4.963, 1.22], [4.897, 3.229], [0, 3.149]],
          'loft:S': [[5.003, 0], [8, 0], [8.598, 3.289], [4.897, 3.229]], 'void:N': [[4.792, 6.456], [0, 6.3], [0, 5.079], [4.832, 5.237]],
          'slope:N': [[4.832, 5.237], [0, 5.079], [0, 3.149], [4.897, 3.229]], 'loft:N': [[9.2, 6.6], [4.792, 6.456], [4.897, 3.229], [8.598, 3.289]],
          'knee:S:set-in': [[0, 1.22], [4.963, 1.22]], 'knee:N:set-in': [[4.832, 5.237], [0, 5.079]], 'gable:loft': [[4.963, 1.22], [4.832, 5.237]],
        };
        const store = zonedRoom(walls, { at: { x: 4, y: 3.2 }, pitchChoice: 40, edges: { S: 'eaves', E: 'gable', N: 'eaves', W: 'gable' }, roomWalls: 'set-in', roomWidth: 4, roomLength: 5, roomPosition: 'W' });
        const members = () => Object.values(store.getState().elementsById).filter((m) => getHemieBundle(m)?.kind === 'roof');
        expect(roofPartSpaces(Object.values(store.getState().elementsById))[0]!.floorArea).toBe(19.5);
        for (const m of members()) {
          const was = earlier[getHemieBundle(m)!.role];
          if (was) store.getState().updateElement(m.id, { coordinates: m.coordinates.map((q, i) => ({ ...q, x: was[i]![0], y: was[i]![1] })) } as Partial<Element>);
        }
        expect(roofPartSpaces(Object.values(store.getState().elementsById))[0]!.floorArea).toBe(19.29);
        const anchor = members().find((m) => roofParameters(m))!;
        store.getState().updateElementsBulk({ [anchor.id]: { extra_json: { ...anchor.extra_json, hemie_bundle: { ...getHemieBundle(anchor)!, parameters: { ...roofParameters(anchor)!, drawn: undefined } } } } });
        const opened = createGeometryStore();
        const { notices } = opened.getState().loadFromCSV(store.getState().generateCSV());
        expect(notices.join('\n')).toContain("The room's floor area changed from 19.29 m² to 19.5 m².");
        expect(roofPartSpaces(Object.values(opened.getState().elementsById))[0]!.floorArea).toBe(19.5);
      });

      it('a room\'s floor a few centimetres past the end of a storey wall, where a turned part joins, has that wall\'s gable to its corner', () => {
        const plan: Array<[string, number, number]> = [['P00', -0.63, 5.5], ['P01', -3.49, 6.66], ['P02', -4.07, 5.2], ['M3', -1.82, 4.29], ['M0', 0, 0], ['M1', 9.15, 3.88], ['M2', 7.08, 8.77]];
        const walls = plan.map(([name, x, y], i) => wall(name, [x, y], [plan[(i + 1) % plan.length]![1], plan[(i + 1) % plan.length]![2]]));
        const { members } = room(walls, { at: { x: -0.12, y: 2.83 }, edges: { P01: 'gable', M3: 'gable', M1: 'gable' }, roomWing: 'M1', maxCeilingHeight: 2.1, kneeWallHeight: 0.6, roomWalls: 'set-in', roomWidth: 4.11 });
        const role = (r: string) => members().find((m) => getHemieBundle(m)!.role === r)!;
        // The set-in knee wall by M2 ends 4.9 cm past M3's corner (-1.82, 4.29), on M3's line: the gable starts there. The
        // turned part's slopes run on over the main part, so M2's knee wall is in two pieces, the part's knee walls between.
        const end = members().filter((m) => getHemieBundle(m)!.role.startsWith('knee:M2:set-in')).map((m) => m.coordinates[1]!)
          .find((q) => Math.hypot(q.x + 1.839, q.y - 4.335) < 0.001)!;
        expect(end).toBeDefined();
        expect(role('gable:M3').coordinates[0]).toMatchObject({ x: end.x, y: end.y });
      });

      it('one roof is the same roof only where each piece keeps its plan, fabric and the values HEM reads', () => {
        const tag = (role: string) => ({ hemie_bundle: { kind: 'roof', bundle_id: 'r', role } });
        const plane = (role: string, [x0, x1]: [number, number], insulation: number) => ({
          id: role, name: role, type: 'BuildingElementOpaque', pitch: 35, area: (x1 - x0) * 3,
          coordinates: [{ x: x0, y: 0, z: 1 }, { x: x1, y: 0, z: 1 }, { x: x1, y: 3, z: 1 }, { x: x0, y: 3, z: 1 }], extra_json: { ...tag(role), insulation_thickness: insulation },
        }) as unknown as Element;
        const gable = (role: string, type: string, orientation360 = 270) => ({ id: role, name: role, type, area: 4, pitch: 90, orientation360, coordinates: [{ x: 0, y: 3, z: 1 }, { x: 0, y: 0, z: 1 }], extra_json: tag(role) }) as unknown as Element;
        const was = [plane('loft:Front', [0, 5], 100), plane('loft:Front:2', [5, 10], 300)];
        // The same two fabrics over the same plan, cut at another line: 3 m² of 100 mm is 300 mm now.
        expect(sameRoof(was, [plane('loft:Front', [0, 6], 100), plane('loft:Front:2', [6, 10], 300)])).toBe(false);
        // With one fabric the same cut is still two other members as HEM takes them; the same pieces are the same roof.
        expect(sameRoof([plane('loft:Front', [0, 5], 100), plane('loft:Front:2', [5, 10], 100)], [plane('loft:Front', [0, 6], 100), plane('loft:Front:2', [6, 10], 100)])).toBe(false);
        expect(sameRoof(was, [plane('loft:Front:2', [5, 10], 300), plane('loft:Front', [0, 5], 100)])).toBe(true);
        // A party gable and an outside gable on one line trade places.
        expect(sameRoof([...was, gable('gable:W', 'BuildingElementPartyWall')], [...was, gable('gable:W', 'BuildingElementOpaque')])).toBe(false);
        // A gable drawn the other way along its line, facing the same way, is the same gable; facing the other way (HEM reads
        // its orientation), it is not. A turn its ends' millimetre can make is none: 0.04° on this 3 m wall, 0.4° on one of
        // 8 cm; more is a turn.
        const turned = gable('gable:W', 'BuildingElementOpaque');
        const reversed = { ...turned, coordinates: [...turned.coordinates].reverse() } as Element;
        expect(sameRoof([...was, turned], [...was, reversed])).toBe(true);
        expect(sameRoof([...was, turned], [...was, { ...reversed, orientation360: 90 } as Element])).toBe(false);
        expect(sameRoof([...was, turned], [...was, { ...reversed, orientation360: 270.04 } as Element])).toBe(true);
        expect(sameRoof([...was, turned], [...was, { ...reversed, orientation360: 270.4 } as Element])).toBe(false);
        const short = { ...turned, coordinates: [{ x: 0, y: 0.08, z: 1 }, { x: 0, y: 0, z: 1 }] } as Element;
        expect(sameRoof([...was, short], [...was, { ...short, orientation360: 270.4 } as Element])).toBe(true);
      });

      it('the walls of a floor\'s edge: none on a stretch of 1 cm or less or of no length, and one of a few centimetres is part of the wall beside it', () => {
        const at3 = (x: number, y: number) => ({ x, y, z: 1 });
        const edge = (a: [number, number], b: [number, number]) => ({ a: at3(...a), b: at3(...b), edge: 0 });
        const ends = (stretches: ReturnType<typeof edge>[]) => wallRuns(stretches).map(({ a, b }) => [a, b]);
        expect(ends([edge([0, 0], [0, 0])])).toEqual([]);
        expect(ends([edge([0, 0], [0.009, 0])])).toEqual([]);
        expect(ends([edge([0, 0], [0.011, 0])])).toHaveLength(1);
        // 2 cm at a slant at the end of a 3 m wall, and 2 cm square to it.
        for (const tail of [[3.02, 0.005], [3, 0.02]] as Array<[number, number]>) {
          const joined = joinShort([edge([0, 0], [3, 0]), edge([3, 0], tail)]);
          expect(joined).toHaveLength(1);
          expect(joined[0]!.b.x).toBeCloseTo(tail[0], 3);
          expect(joined[0]!.b.y).toBe(0);
        }
        expect(joinShort([edge([0, 0], [3, 0]), edge([3, 0], [3, 0.06])])).toHaveLength(2);
      });

      it('a stretch of a floor\'s edge whose offset from a wall changes by over 1 cm along it is on no part of it: moved 0.5 mm, it is on the same', () => {
        // A room's corner past a part turned 5°: the floor's edge runs on along the main part's line, 16 cm, and ends
        // 1.6 cm in from the turned wall. As a ridge 0.5 mm off moves it, a share of it was on that wall, and the share
        // left over was a wall of its own or part of that wall by `JUNCTION_TOL_M`.
        const turned: [{ x: number; y: number }, { x: number; y: number }] = [{ x: 0, y: 0 }, { x: 2.49, y: 1.33 }];
        for (const dy of [0, 0.0005, -0.0005]) {
          const stretch = { a: { x: 0.001, y: 0.001 + dy, z: 0.6 }, b: { x: 0.152, y: 0.065 + dy, z: 0.6 }, edge: 0 };
          expect(partsOn(stretch, [turned], 0.01).map((s) => s.on)).toEqual([null]);
        }
        // On the wall from end to end it is on it, and past the wall's end it is not.
        const along = { a: { x: 0.5, y: 0.267, z: 0.6 }, b: { x: 3.5, y: 1.869, z: 0.6 }, edge: 0 };
        expect(partsOn(along, [turned], 0.01).map((s) => s.on)).toEqual([0, null]);
        // At the 1 cm: a 16 cm stretch from the wall whose offset grows by 0.9 cm is on it; by 1.1 cm, on no part of it.
        const wall: [{ x: number; y: number }, { x: number; y: number }] = [{ x: 0, y: 0 }, { x: 3, y: 0 }];
        const from = (rise: number) => ({ a: { x: 0.5, y: 0, z: 0.6 }, b: { x: 0.66, y: rise, z: 0.6 }, edge: 0 });
        expect(partsOn(from(0.009), [wall], 0.01).map((s) => s.on)).toEqual([0]);
        expect(partsOn(from(0.011), [wall], 0.01).map((s) => s.on)).toEqual([null]);
      });

      it('a thin wedge of a slope cut at a room\'s end line joins the room\'s floor: no open seam', () => {
        // Part A turned 10° at the main part's end: its slope runs 8 cm into the room, a wedge up to 7 mm wide between
        // the rear slope and Part A's other slope. Cut apart, its corners and theirs differ in the sixth decimal.
        const plan = { main: [8, 5] as [number, number], part: [4.5, 2] as [number, number], on: 'gable end' as const, at: 'end' as const, th: 10, deg: 0, roof: 'gabled' as const, walls: 'common' as const, length: 'full' as const };
        const { walls, edges } = storeyOf(plan);
        const store = createGeometryStore();
        store.getState().addElements(wallElements(walls) as never);
        expect('problem' in drawRoofPart(store.getState(), roomParameters(plan, edges))).toBe(false);
        const all = Object.values(store.getState().elementsById);
        const inWedge = { x: 7.99, y: 4.0095 };
        expect(all.filter((e) => /^slope/.test(getHemieBundle(e)?.role ?? '') && isPointInPolygon2D(inWedge, e.coordinates))).toHaveLength(1);
        expect(roofPartSpaces(all)[0]!.plan.some((r) => isPointInPolygon2D(inWedge, r))).toBe(true);
      });

      it('a stepped house saved by a release up to 19 December 2026 opens with no notice, and its roof window keeps its slope', () => {
        const { walls, at: where } = squareWalls(squarePlans[0]![1], 0);
        const store = asSavedBefore20December('stepped', zonedRoom(walls, { at: where, edges: { East: 'gable', West: 'gable' }, roomWing: 'West', maxCeilingHeight: 2.1, kneeWallHeight: 0.6, roomWalls: 'common' }));
        // On the slope by the ridge, at the junction.
        const at4 = [4.4, 4.6].flatMap((x) => [3.35, 3.5].map((y) => [x, y] as const));
        const host = Object.values(store.getState().elementsById).find((e) => /^(slope|over)/.test(getHemieBundle(e)?.role ?? '') && isPointInPolygon2D({ x: 4.5, y: 3.42 }, e.coordinates))!;
        store.getState().addElements([{ name: 'Roof window', type: 'BuildingElementTransparent', zoneId: host.zoneId, parent_element: host.name, pitch: 30, orientation360: 0, base_height: 3, width: 0.2, height: 0.2, area: 0.04,
          coordinates: [at4[0]!, at4[2]!, at4[3]!, at4[1]!].map(([x, y]) => ({ x, y, z: 1 })) }] as never);
        const saved = store.getState().generateCSV();
        const reopened = createGeometryStore();
        const { notices } = reopened.getState().loadFromCSV(saved);
        expect(notices.join('\n')).not.toContain('Roof 1 again');
        expect(Object.values(reopened.getState().elementsById).find((e) => e.name === 'Roof window')!.parent_element).toBe(host.name);
      });

      it('Room over names a wall no one wing has now: a problem, never another wing or the whole roof', () => {
        const outline = storeyOutline(l(), 0, at)!;
        const stale = { problem: 'Room over names Gone, which does not close one wing of this roof now. Set Room over again.' };
        expect(fitRoofPart(outline, { level: 0, at, use: 'room', ...measures, roomWing: 'Gone' })).toEqual(stale);
        // A roof with one wing has no wing to name.
        expect(fitRoofPart(storeyOutline(detached(), 0, at)!, { level: 0, at, use: 'room', edges: gables, ...measures, roomWing: 'Front' }))
          .toEqual({ problem: stale.problem.replace('Gone', 'Front') });
      });

      it('a room saved at a point goes over the one wing there; else over the wing that holds most of the room, else the largest; never the whole roof', () => {
        const outline = storeyOutline(l(), 0, at)!;
        const saved = { level: 0, at, use: 'room' as const, ...measures, edges: { 'Wing N': 'gable' as const } };
        const over = (roomAt: { x: number; y: number }, extra: Partial<RoofParameters> = {}, shape = outline) => {
          const { p, pick } = roomOverFromPoint(shape, { ...saved, ...extra, roomAt }, 0);
          return [p.roomWing, pick && [pick.chose, pick.skipped], 'roomAt' in p];
        };
        // In the wing: no choice. Past its end, the room along the main ridge there is under the wing only. Far off, under no wing.
        // The main part's east wall runs on along the wing, but only the main part ends on it.
        expect(over({ x: 6.5, y: 7 })).toEqual(['Wing N', undefined, false]);
        expect(over({ x: 6.5, y: 9 })).toEqual(['Wing N', ['most', false], false]);
        expect(over({ x: 50, y: 50 })).toEqual(['East', ['largest', false], false]);
        // A flat ceiling wider than Wing N (3 m): the room does not fit there, so it goes over the wing that holds most of
        // it where it fits, and the pick says it skipped one.
        expect(over({ x: 4.5, y: 6.6 })).toEqual(['Wing N', ['most', false], false]);
        expect(over({ x: 4.5, y: 6.6 }, { ceilingWidth: 3.5 })).toEqual(['East', ['most', true], false]);
        // In Wing N (3 m), set in 4 m wide under a 3.6 m flat ceiling: it stays over the wing, 1 m narrower, ceiling and all.
        // At 5.5 m, near the main part, the room along the main ridge there is mostly under the main part: the point still names the wing.
        for (const y of [5.5, 7]) {
          expect(roomOverFromPoint(outline, { ...saved, roomWalls: 'set-in', roomWidth: 4, ceilingWidth: 3.6, roomAt: { x: 6.5, y } }, 0))
            .toMatchObject({ p: { roomWing: 'Wing N', roomWidth: 3, ceilingWidth: 2.6 }, pick: { chose: 'point', cutWidth: 3 } });
        }
        // The largest wing 3 m wide and a wing 4 m wide: past both, a 3.5 m flat ceiling fits only the smaller one.
        const long = [wall('Front', [0, 0], [12, 0]), wall('East', [12, 0], [12, 7]), wall('Wing N', [12, 7], [8, 7]), wall('Wing W', [8, 7], [8, 3]), wall('Rear', [8, 3], [0, 3]), wall('West', [0, 3], [0, 0])];
        const shape = storeyOutline(long, 0, { x: 4, y: 1.5 })!;
        expect(over({ x: 50, y: 50 }, {}, shape)).toEqual(['West', ['largest', false], false]);
        expect(over({ x: 50, y: 50 }, { ceilingWidth: 3.5 }, shape)).toEqual(['Wing N', ['largest', true], false]);
        // The open's line says why: the wing that fits when it skipped one, and the width it cut.
        const line = (pick: RoomWingPick) => roomWingCheck('Roof 1', pick, 'Wall 1-3').line;
        expect(line({ chose: 'most', skipped: true, label: 'North wing' })).toBe('The estimate does not give the wing of Roof 1 the room is under. Vulcan put the room over the North wing. Of the wings where the room fits, it holds most of the room. To put the room over another wing, set Room over on the roof.');
        expect(line({ chose: 'largest', skipped: true, label: 'North wing', cutWidth: 2.5 })).toBe('The estimate does not give the wing of Roof 1 the room is under. Vulcan put the room over the North wing, the largest wing where the room fits. Vulcan made the room\'s Width 2.5 m, the width of that wing. To put the room over another wing, set Room over and Width on the roof.');
        expect(line({ chose: 'point', skipped: false, label: 'North wing', cutWidth: 3 })).toBe('The estimate gives a room wider than the North wing of Roof 1. Vulcan made the room\'s Width 3 m, the width of that wing. To put the room over another wing, set Room over and Width on the roof.');
        // Each draw takes the same wing as the open, so the roof editor shows the room the open draws.
        expect(fitRoofPart(outline, { ...saved, roomAt: { x: 50, y: 50 } })).toEqual(fitRoofPart(outline, { ...saved, roomWing: 'East' }));
        // The draw names the wing in place of the point.
        const { store, placed } = room(l(), { ...saved, roomAt: { x: 6.5, y: 7 } });
        const p = roofParameters(store.getState().elementsById[placed.anchorId])!;
        expect([p.roomWing, p.roomAt]).toEqual(['Wing N', undefined]);
      });

      it('a room stated by its floor area takes its length from it, at most its wing; a typed length stays', () => {
        // The main part is 8 m long; the room is 4 m wide.
        const length = (p: Partial<RoofParameters>) => {
          const { store, placed } = room(l(), { ...measures, roomWalls: 'set-in', roomWidth: 4, edges: { West: 'gable' }, roomWing: 'West', ...p });
          const drawn = roofParameters(store.getState().elementsById[placed.anchorId])!;
          expect(drawn.roomFloor).toBeUndefined();
          return drawn.roomLength;
        };
        expect(length({ roomFloor: 12 })).toBe(3);
        expect([19, 20.4, 60].map((roomFloor) => length({ roomFloor }))).toEqual([4.75, 5.1, undefined]);
        expect(length({ roomFloor: 12, roomLength: 2 })).toBe(2);
      });

      // The address estimate's carrier plan: a main part 5.4 m wide, its north end slanting `deg`, an extension the whole
      // width of it on the north with its sides in line with the main part's, and one 2 × 2 m on the south. The ridge runs
      // where the slopes from the slanted north wall and the south wall meet, `deg` / 2 off square to the party gable on
      // the east. 3.8° is the estimate's 0.36 m. The room is over the main part, 5.4 m long: at each slant the
      // floor needs a length that leaves under 0.3 m of loft at the end, so the room runs to it or leaves 0.3 m,
      // whichever floor is nearer. From 3.8° a wall to the loft there would cross the slanted wall, so the room runs to the end.
      // The open gives both floors where they differ by more than its tolerance (`roomFloorNear`).
      for (const deg of [0, 0.5, 1, 2, 3, 3.8, 5]) it(`a set-in room stated by its floor area against a party gable ${deg}° off square to the ridge draws that floor where its wing holds it`, () => {
        const [yw, ye] = [3.919, Math.round((3.919 + 5.4 * Math.tan((deg * Math.PI) / 180)) * 1000) / 1000];
        const walls = [
          wall('Wall 1-4', [-2.72, yw], [-2.72, -4.1]), wall('Wall 1-6', [-2.72, -4.1], [-1.72, -4.1]),
          wall('Ext 2 W', [-1.72, -4.1], [-1.72, -6.1]), wall('Ext 2 S', [-1.72, -6.1], [0.28, -6.1]), wall('Ext 2 E', [0.28, -6.1], [0.28, -4.1]),
          wall('Wall 1-5', [0.28, -4.1], [2.68, -4.1]), wall('Party Wall 1-7', [2.68, -4.1], [2.68, ye], 0, 'BuildingElementPartyWall'),
          wall('Ext 1 E', [2.68, ye], [2.68, ye + 2.222]), wall('Ext 1 N', [2.68, ye + 2.222], [-2.72, yw + 2.222]), wall('Ext 1 W', [-2.72, yw + 2.222], [-2.72, yw]),
        ];
        const edges = { 'Ext 1 N': 'eaves', 'Ext 1 W': 'gable', 'Ext 1 E': 'gable', 'Ext 2 S': 'gable', 'Ext 2 E': 'eaves', 'Ext 2 W': 'eaves', 'Party Wall 1-7': 'gable', 'Wall 1-4': 'gable', 'Wall 1-5': 'eaves', 'Wall 1-6': 'eaves' } as const;
        const measured = {
          at: { x: -0.02, y: 0.089 }, edges, pitchChoice: 40, roomWidth: 8.34, ceilingWidth: 4.3, kneeWallHeight: 0.92,
          maxCeilingHeight: 2.61, roomWalls: 'set-in', roomAt: { x: 1.48, y: 0.049 },
        } as const;
        const stated = deg > 0 && deg < 3.8 ? 43 : 44;
        const { all, store, placed } = room(walls, { ...measured, roomFloor: stated });
        const p = roofParameters(store.getState().elementsById[placed.anchorId])!;
        const floor = roofPartSpaces(all())[0]!.floorArea;
        if (deg === 0) {
          // Square: the room is the whole main part, 5.4 m by its width.
          expect([p.roomLength, floor]).toEqual([undefined, 45.04]);
          return;
        }
        // A room shorter than its wing stands against the party gable.
        if (p.roomLength !== undefined) expect(p.roomPosition).toBe('Party Wall 1-7');
        const picked = roofPartFit(all(), p, store.getState());
        if (!('fit' in picked)) throw new Error(picked.problem);
        const span = roomSpan(picked.outline, picked.fit, p) as { length: number };
        // At a limit: run to the end, or leave 0.3 m of loft there. The other limit's floor is further from the stated one.
        const longest = Math.floor((span.length - 0.3) * 100) / 100;
        expect(p.roomLength === undefined || p.roomLength === longest, `${p.roomLength} of ${span.length}`).toBe(true);
        // The whole part: its width by its length, less the wedge at the narrow end, where the slanted slope is below the
        // knee wall height. A room short of the end is less than that, by no more than 0.3 m of its width.
        const whole = 8.34 * 5.4 - (5.4 ** 2 * Math.tan((deg * Math.PI) / 180)) / 2;
        expect(p.roomLength === undefined).toBe(deg >= 3.8);
        if (p.roomLength === undefined) expect(floor).toBeCloseTo(whole, 1);
        else expect(floor > whole - 0.3 * 8.34 - 0.05 && floor < whole - 0.5, `${floor} of ${whole}`).toBe(true);
        const other = room(walls, { ...measured, ...(p.roomLength === undefined ? { roomLength: longest, roomPosition: 'Party Wall 1-7' } : {}) });
        expect(Math.abs(roofPartSpaces(other.all())[0]!.floorArea - stated)).toBeGreaterThan(Math.abs(floor - stated));
        if (deg !== 3.8) return;
        // Saved by its measurements and the EPC's floor, as the estimate writes it: the open draws that floor and says so.
        const zoned = zonedRoom(walls, { ...measured, roomFloor: 50 });
        const anchor = Object.values(zoned.getState().elementsById).find((m) => roofParameters(m))!;
        for (const m of Object.values(zoned.getState().elementsById)) if (getHemieBundle(m)?.kind === 'roof' && m.id !== anchor.id) zoned.getState().removeElement(m.id);
        zoned.getState().updateElement(anchor.id, { coordinates: [], extra_json: { ...anchor.extra_json, hemie_bundle: { ...getHemieBundle(anchor)!, parameters: { ...roofParameters(anchor)!, roomFloor: 50, roomLength: undefined } } } } as never);
        const { notices } = createGeometryStore().getState().loadFromCSV(zoned.getState().generateCSV());
        expect(notices.join('\n')).toContain(`Its room has a floor area of ${floor} m², and the EPC gives 50 m². Check the room's Room over, Width and Length against the survey.`);
      });

      describe('a room to a junction at a slant', () => {
        // The main part 8 m long and 6.6 m wide, its party wall on the west; a part 1 × 2 m on its east
        // end, beside the rear wall, under its own wing. The east wall leans `lean` over the main
        // part's width, and the junction runs on along its line, so the main wing's corners at the
        // junction are apart along the ridge: a room square to the ridge at the furthest stands on
        // the east part's roof.
        const turn = (deg: number) => ([x, y]: [number, number]): [number, number] => {
          const t = (deg * Math.PI) / 180;
          return [Math.round((x * Math.cos(t) - y * Math.sin(t)) * 1000) / 1000, Math.round((x * Math.sin(t) + y * Math.cos(t)) * 1000) / 1000];
        };
        const back = (deg: number) => (q: { x: number; y: number }) => {
          const t = (-deg * Math.PI) / 180;
          return { x: q.x * Math.cos(t) - q.y * Math.sin(t), y: q.x * Math.sin(t) + q.y * Math.cos(t) };
        };
        // Turned to a bearing and rounded to the millimetre, as a map draws it.
        const slanted = (lean: number, deg: number) => {
          const p = turn(deg);
          return [wall('Front', p([0, 0]), p([8 + lean, 0])), wall('East', p([8 + lean, 0]), p([8, 4.6])), wall('Ext S', p([8, 4.6]), p([9, 4.6])), wall('Ext E', p([9, 4.6]), p([9, 6.6])),
            wall('Rear', p([9, 6.6]), p([0, 6.6])), wall('Party', p([0, 6.6]), p([0, 0]), 0, 'BuildingElementPartyWall')];
        };
        /** How far a plan point (as drawn at `deg`) is past the junction, the east wall's line (m). */
        const pastJunction = (lean: number, deg: number) => (q: { x: number; y: number }) => {
          const { x, y } = back(deg)(q);
          return (x - (8 + (lean * (4.6 - y)) / 4.6)) / Math.hypot(1, lean / 4.6);
        };
        const slantedRoom = (deg: number) => {
          const [x, y] = turn(deg)([4, 3]);
          return { at: { x, y }, edges: { East: 'gable', 'Ext E': 'gable' }, roomWing: 'Party', maxCeilingHeight: 2.3, kneeWallHeight: 0.6, roomWalls: 'set-in', roomWidth: 6 } as const;
        };
        const roles = (members: Element[]) => members.map((m) => getHemieBundle(m)!.role).sort();
        const cases = [0.02, 0.1, 0.2].flatMap((lean) => [0, 23].flatMap((deg) => [{}, { roomFloor: 52 }].map((stated) => [lean, deg, stated] as const)));

        it.each(cases)('lean %s m, plan at %s°, %o: the room ends on the junction, with no heated slope or knee wall on the next wing\'s roof, and keeps its gable', (lean, deg, stated) => {
          // Measured, and stated by a floor area the wing's full length holds (`fitRoomToFloor`).
          const { members, of } = room(slanted(lean, deg), { ...slantedRoom(deg), ...stated });
          expect(roles(members()).filter((r) => r.includes('Ext S'))).toEqual(['loft:Ext S']);
          expect(of('gable').map((g) => g.name).sort()).toEqual(['Roof 1 East gable', 'Roof 1 Party gable', 'Roof 1 wall to the loft']);
          // Every member of the room is on the main part's side of the junction, and the wall to the loft stands on it.
          const past = pastJunction(lean, deg);
          const heated = members().filter((m) => !getHemieBundle(m)!.role.startsWith('loft'));
          expect(Math.max(...heated.flatMap((m) => m.coordinates.map(past)))).toBeLessThan(0.003);
          const loftWall = of('gable').find((g) => g.name === 'Roof 1 wall to the loft')!;
          expect(Math.max(...loftWall.coordinates.map((q) => Math.abs(past(q))))).toBeLessThan(0.003);
        });

        /**
         * The stretches of the room's floor edges with no wall of the room on them (a knee wall, a
         * gable, a wall to the loft), read every 5 mm along each edge: none, so its end is closed.
         */
        const openEdges = (all: Element[], members: Element[]) => {
          const walls = members.filter((m) => m.coordinates.length === 2);
          const near = (q: { x: number; y: number }, [a, b]: Element['coordinates']) => {
            const len2 = (b!.x - a!.x) ** 2 + (b!.y - a!.y) ** 2;
            const t = Math.max(0, Math.min(1, ((q.x - a!.x) * (b!.x - a!.x) + (q.y - a!.y) * (b!.y - a!.y)) / len2));
            return Math.hypot(q.x - (a!.x + t * (b!.x - a!.x)), q.y - (a!.y + t * (b!.y - a!.y)));
          };
          const plan = roofPartSpaces(all)[0]!.plan;
          const edges = (ring: Array<{ x: number; y: number }>) => ring.map((a, i) => [a, ring[(i + 1) % ring.length]!] as Element['coordinates']);
          return plan.flatMap((ring, k) => edges(ring).flatMap(([a, b]) => {
            const len = Math.hypot(b!.x - a!.x, b!.y - a!.y);
            const n = Math.ceil(len / 0.005);
            const open = Array.from({ length: n }, (_, i) => (i + 0.5) / n).filter((t) => {
              const q = { x: a!.x + t * (b!.x - a!.x), y: a!.y + t * (b!.y - a!.y) };
              // A stretch between two pieces of the floor (at the ridge) is inside it.
              if (plan.some((other, j) => j !== k && edges(other).some((e) => near(q, e) < 0.001))) return false;
              // So is one on a slit under 2.5 cm wide: a piece of a slope under 0.01 m² is not drawn.
              if (plan.some((other) => edges(other).some((e) => (e[1]!.x - e[0]!.x) * (b!.x - a!.x) + (e[1]!.y - e[0]!.y) * (b!.y - a!.y) < -0.9 * len * Math.hypot(e[1]!.x - e[0]!.x, e[1]!.y - e[0]!.y) && near(q, e) < 0.025))) return false;
              // An outside wall stands on its storey wall, at most 1 cm off the floor it closes (`ROOM_WALL_M`).
              return !walls.some((w) => near(q, w.coordinates) < 0.01);
            });
            return open.length * (len / n) > 0.005 ? [[a, b, roundToTwoDecimals(open.length * (len / n))]] : [];
          }));
        };
        // A room against the party wall that ends past the junction, typed, and stated by the floor that
        // length draws (`fitRoomToFloor` reads the same cut). A stated floor whose length would cross the
        // slanted east wall runs to the ends (`fitRoomToFloor`), so those lengths stop short of it.
        // At 8 m on the 1.5 m lean the square end only touches the east gable's top: no gable of the room there.
        const shorter = [[0.3, 7.98, true], [0.5, 8.18, true], [1.5, 8, true], [1.5, 8.48, true], [0.3, 7.98, false], [0.5, 7.9, false], [1.5, 7.7, false]]
          .flatMap(([lean, length, typed]) => [0, 23].map((deg) => [lean as number, length as number, deg, typed as boolean] as const));
        it.each(shorter)('lean %s m, a room %s m long, plan at %s°, typed %s: ends on its own wing and the junction, closed, with no heated member on the next wing', (lean, length, deg, typed) => {
          const p = { ...slantedRoom(deg), roomPosition: 'Party' };
          const typedRoom = room(slanted(lean, deg), { ...p, roomLength: length });
          const floor = roofPartSpaces(typedRoom.all())[0]!.floorArea;
          const { members, of, all, store, placed } = typed ? typedRoom : room(slanted(lean, deg), { ...p, roomFloor: floor });
          const drawn = roofParameters(store.getState().elementsById[placed.anchorId])!;
          if (!typed) {
            expect(drawn.roomLength).toBeLessThan(8 + lean - 0.3 + 1e-9);
            expect(Math.abs(roofPartSpaces(all())[0]!.floorArea - floor)).toBeLessThan(0.05);
          }
          const past = pastJunction(lean, deg);
          const heated = members().filter((m) => !getHemieBundle(m)!.role.startsWith('loft'));
          expect(Math.max(...heated.flatMap((m) => m.coordinates.map(past)))).toBeLessThan(0.003);
          expect(openEdges(all(), members())).toEqual([]);
          // The east gable is the room's where the room's square end crosses it; the parts' walls never are.
          const crosses = drawn.roomLength! > 8.01;
          expect(of('gable').map((g) => g.name).sort()).toEqual([...(crosses ? ['Roof 1 East gable'] : []), 'Roof 1 Party gable', 'Roof 1 wall to the loft', 'Roof 1 wall to the loft 2']);
        });

        it.each([[0, 0], [0.1, 0], [0, 23], [0.1, 23]])('lean %s m, plan at %s°, a part on each side of the east gable: a wall to the loft on each junction, none on the gable between', (lean, deg) => {
          // Parts 1 m deep on the east end, 1.5 m wide at the front corner and 2 m wide at the rear, the east gable between.
          const x = (y: number) => 8 + (lean * (6.6 - y)) / 6.6;
          const t = turn(deg);
          const walls = [wall('Front', t([0, 0]), t([9, 0])), wall('Ext A E', t([9, 0]), t([9, 1.5])), wall('Ext A N', t([9, 1.5]), t([x(1.5), 1.5])), wall('East', t([x(1.5), 1.5]), t([x(4.6), 4.6])),
            wall('Ext B S', t([x(4.6), 4.6]), t([9, 4.6])), wall('Ext B E', t([9, 4.6]), t([9, 6.6])), wall('Rear', t([9, 6.6]), t([0, 6.6])), wall('Party', t([0, 6.6]), t([0, 0]), 0, 'BuildingElementPartyWall')];
          const { members, of, all } = room(walls, { ...slantedRoom(deg), edges: { East: 'gable', 'Ext A E': 'gable', 'Ext B E': 'gable' } });
          expect(roles(members()).filter((r) => r.includes('Ext ')).filter((r) => !r.startsWith('loft'))).toEqual([]);
          const loftWalls = of('gable').filter((g) => g.name.startsWith('Roof 1 wall to the loft')).map((g) => g.coordinates.map((q) => back(deg)(q).y).sort((a, b) => a - b));
          expect(loftWalls.length).toBe(2);
          // Each within one part's width.
          for (const [y0, y1] of loftWalls) expect((y1! <= 1.5 + 0.003) || (y0! >= 4.6 - 0.003)).toBe(true);
          expect(of('gable').map((g) => g.name)).toContain('Roof 1 East gable');
          expect(openEdges(all(), members())).toEqual([]);
        });

        it.each([[0, 0], [0.5, 0], [0.5, 23]])('lean %s m, plan at %s°, a part on each end of the main wing: the room ends on both junctions, closed', (lean, deg) => {
          // Parts 1 × 2 m on the west and east ends, beside the rear wall; the main wing's end walls lean.
          const t = turn(deg);
          const walls = [wall('Front', t([-lean, 0]), t([8 + lean, 0])), wall('East', t([8 + lean, 0]), t([8, 4.6])), wall('Ext S', t([8, 4.6]), t([9, 4.6])), wall('Ext E', t([9, 4.6]), t([9, 6.6])),
            wall('Rear', t([9, 6.6]), t([-1, 6.6])), wall('Wx W', t([-1, 6.6]), t([-1, 4.6])), wall('Wx S', t([-1, 4.6]), t([0, 4.6])), wall('West', t([0, 4.6]), t([-lean, 0]))];
          const [x, y] = t([4, 3]);
          const p = { at: { x, y }, edges: { East: 'gable', 'Ext E': 'gable', West: 'gable', 'Wx W': 'gable' }, roomWing: 'Front', maxCeilingHeight: 2.3, kneeWallHeight: 0.6, roomWalls: 'set-in', roomWidth: 6 } as const;
          // To the ends, and a room in the middle as long as Vulcan takes: at a 0.5 m lean it crosses both junctions.
          for (const roomLength of [undefined, roundToTwoDecimals(8 + 2 * lean - 0.7)]) {
            const { members, of, all } = room(walls, { ...p, ...(roomLength ? { roomLength } : {}) });
            expect(roles(members()).filter((r) => /Ext |Wx /.test(r)).filter((r) => !r.startsWith('loft'))).toEqual([]);
            // Nothing heated past either junction: x from the west wall's line to the east wall's.
            const inMain = (q: { x: number; y: number }) => {
              const b = back(deg)(q);
              return Math.max((b.x - (8 + (lean * (4.6 - b.y)) / 4.6)) / Math.hypot(1, lean / 4.6), (-(lean * (4.6 - b.y)) / 4.6 - b.x) / Math.hypot(1, lean / 4.6));
            };
            const heated = members().filter((m) => !getHemieBundle(m)!.role.startsWith('loft'));
            expect(Math.max(...heated.flatMap((m) => m.coordinates.map(inMain)))).toBeLessThan(0.003);
            expect(of('gable').filter((g) => g.name.startsWith('Roof 1 wall to the loft')).length).toBeGreaterThanOrEqual(2);
            expect(openEdges(all(), members())).toEqual([]);
          }
        });

        it('a model saved with one wall to the loft at a part on each side of the east gable opens with a wall on each, and the notice names walls to the loft', () => {
          // As releases up to 19 December 2026 drew it: the room's end square, one wall to the loft, on the longer junction.
          const [lean, deg] = [0.1, 23];
          const x = (y: number) => 8 + (lean * (6.6 - y)) / 6.6;
          const t = turn(deg);
          const walls = [wall('Front', t([0, 0]), t([9, 0])), wall('Ext A E', t([9, 0]), t([9, 1.5])), wall('Ext A N', t([9, 1.5]), t([x(1.5), 1.5])), wall('East', t([x(1.5), 1.5]), t([x(4.6), 4.6])),
            wall('Ext B S', t([x(4.6), 4.6]), t([9, 4.6])), wall('Ext B E', t([9, 4.6]), t([9, 6.6])), wall('Rear', t([9, 6.6]), t([0, 6.6])), wall('Party', t([0, 6.6]), t([0, 0]), 0, 'BuildingElementPartyWall')];
          const store = asSavedBefore20December('slantLoftWalls', zonedRoom(walls, { ...slantedRoom(deg), edges: { East: 'gable', 'Ext A E': 'gable', 'Ext B E': 'gable' } }));
          const roofOf = (s: typeof store) => Object.values(s.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof');
          const loftWalls = (s: typeof store) => roofOf(s).filter((m) => getHemieBundle(m)!.role.startsWith('gable:loft'));
          expect(loftWalls(store).length).toBe(1);
          // The user set the wall to the loft's insulation, and gables that differ: the new wall takes the wall's, not a gable's.
          const gables = roofOf(store).filter((m) => /^gable:(?!loft)/.test(getHemieBundle(m)!.role));
          store.getState().updateElementsBulk(Object.fromEntries([
            ...loftWalls(store).map((m) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: 50 } }]),
            ...gables.map((m, i) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: 100 + i } }]),
          ]));
          const reopened = createGeometryStore();
          const { notices } = reopened.getState().loadFromCSV(store.getState().generateCSV());
          expect(loftWalls(reopened).length).toBe(2);
          expect(loftWalls(reopened).map((m) => m.extra_json?.insulation_thickness)).toEqual([50, 50]);
          expect(notices.join('\n')).toContain('Roof 1: the new wall to the loft takes the fabric of the other wall to the loft.');
          expect(notices.join('\n')).not.toMatch(/new gables?/);
        });

        it('a model saved with the room square to the ridge past the junction opens drawn again, and the notice gives the floor area', () => {
          // As releases up to 19 December 2026 drew it: the room's end square to the ridge at the main wing's furthest corner.
          const [lean, deg] = [0.2, 23];
          const store = asSavedBefore20December('slantPastJunction', zonedRoom(slanted(lean, deg), slantedRoom(deg)));
          const members = (s: typeof store) => Object.values(s.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof');
          expect(roles(members(store)).filter((r) => r.includes('Ext S'))).toEqual(['knee:Ext S:set-in', 'loft:Ext S', 'slope:Ext S', 'void:Ext S']);
          const floor = (s: typeof store) => roofPartSpaces(Object.values(s.getState().elementsById))[0]!.floorArea;
          const reopened = createGeometryStore();
          const { notices } = reopened.getState().loadFromCSV(store.getState().generateCSV());
          const [before, after] = [floor(store), floor(reopened)];
          expect(before - after).toBeGreaterThan(0.05);
          expect(notices.join('\n')).toMatch(/Vulcan drew Roof 1 again[^:]*: an earlier version fitted it another way/);
          expect(notices.join('\n')).toContain(`The room's floor area changed from ${roundToTwoDecimals(before)} m² to ${roundToTwoDecimals(after)} m².`);
          expect(roles(members(reopened)).filter((r) => r.includes('Ext S'))).toEqual(['loft:Ext S']);
          expect(Math.max(...members(reopened).filter((m) => !getHemieBundle(m)!.role.startsWith('loft')).flatMap((m) => m.coordinates.map(pastJunction(lean, deg))))).toBeLessThan(0.003);
        });

        // A front wall that bends a few centimetres is fitted as a strip of its own along the front, and
        // the front slope stands on it: the slope is still the main part's, and the room's.
        it.each([
          ['3 cm off line at its middle', [[6, 0.03]]], ['3 cm out at its middle', [[6, -0.03]]],
          ['5 cm off line at its middle', [[6, 0.05]]], ['5 cm out at its middle', [[6, -0.05]]],
          ['in three pieces, 3 and 5 cm out', [[4, -0.03], [8, -0.05]]],
        ] as const)('over the main part of an L whose front wall is %s: the room has the floor it has with the wall straight', (_name, bend) => {
          const floorWith = (front: ReadonlyArray<readonly [number, number]>, walls: 'set-in' | 'common', deg: number) => {
            const t = turn(deg);
            const corners: Array<[string, readonly [number, number]]> = [['Front', [0, 0]], ...front.map((q, i): [string, readonly [number, number]] => [`Front ${i + 2}`, q]), ['East', [12, 0]], ['Arm E', [12, 5]], ['Arm N', [12, 8]], ['Arm W', [9, 8]], ['Rear', [9, 5]], ['West', [0, 5]]];
            const { members, all } = room(corners.map(([name, q], i) => wall(name, t([...q]), t([...corners[(i + 1) % corners.length]![1]]))), { at: { x: t([2, 2])[0], y: t([2, 2])[1] }, edges: {}, roomWing: 'West', maxCeilingHeight: 2, kneeWallHeight: 0.5, ...(walls === 'set-in' ? { roomWalls: 'set-in', roomWidth: 4 } : { roomWalls: 'common' }) });
            expect(openEdges(all(), members())).toEqual([]);
            return roofPartSpaces(all())[0]!.floorArea;
          };
          for (const walls of ['set-in', 'common'] as const) for (const deg of [0, 23]) {
            expect(Math.abs(floorWith(bend, walls, deg) / floorWith([], walls, deg) - 1), `${walls}, ${deg}°`).toBeLessThan(0.02);
          }
        });

        describe('a room beside a part turned from the main part', () => {
          // The main part 8 × 6.6, its party wall on the west; a part turned `th` from it on its east
          // end, its inner corner on the east wall, so it runs in over the main part's plan. Its roof
          // runs on over the main part's to the valley, and the fit cuts it where it crosses the east
          // wall's line. Turned to a bearing and rounded to the centimetre, as a map draws it.
          const about = (th: number, [ox, oy]: [number, number]) => ([x, y]: [number, number]): [number, number] => {
            const t = (th * Math.PI) / 180;
            return [ox + x * Math.cos(t) - y * Math.sin(t), oy + x * Math.sin(t) + y * Math.cos(t)];
          };
          const toCm = (deg: number) => ([x, y]: [number, number]): [number, number] => {
            const t = (deg * Math.PI) / 180;
            return [Math.round((x * Math.cos(t) - y * Math.sin(t)) * 100) / 100, Math.round((x * Math.sin(t) + y * Math.cos(t)) * 100) / 100];
          };
          /** Where p→q crosses the line `k` (0: x, 1: y) = v. */
          const crossing = (p: [number, number], q: [number, number], k: 0 | 1, v: number): [number, number] => {
            const t = (v - p[k]) / (q[k] - p[k]);
            return [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])];
          };
          // Each plan's walls from their first corners, in order.
          const plans: Record<string, (th: number) => Array<[string, [number, number]]>> = {
            // 1 × 2 m at the rear corner; the rear wall runs to its corner inside the main part.
            'at the rear corner, the rear wall to its corner': (th) => {
              const r = about(th, [8, 4.6]);
              return [['Front', [0, 0]], ['East', [8, 0]], ['Ext S', [8, 4.6]], ['Ext E', r([1, 0])], ['Ext N', r([1, 2])], ['Rear', r([0, 2])], ['Party', [0, 6.6]]];
            },
            // 1.5 × 2 m at the rear corner; the plan is the two parts' plans joined.
            'at the rear corner, the two plans joined': (th) => {
              const r = about(th, [8, 4.6]);
              return [['Front', [0, 0]], ['East', [8, 0]], ['Ext S', [8, 4.6]], ['Ext E', r([1.5, 0])], ['Ext N', r([1.5, 2])], ['Rear', crossing(r([1.5, 2]), r([0, 2]), 1, 6.6)], ['Party', [0, 6.6]]];
            },
            // 1 × 2 m in the middle of the east wall, its ridge well under the main part's.
            'small, in the middle of the east wall': (th) => {
              const r = about(th, [8, 3.4]);
              return [['Front', [0, 0]], ['East A', [8, 0]], ['Ext S', [8, 3.4]], ['Ext E', r([1, 0])], ['Ext N', r([1, 2])], ['East B', crossing(r([1, 2]), r([0, 2]), 0, 8)], ['Rear', [8, 6.6]], ['Party', [0, 6.6]]];
            },
            // 2.5 × 2 m in the middle of the east wall.
            'in the middle of the east wall': (th) => {
              const r = about(th, [8, 2]);
              return [['Front', [0, 0]], ['East A', [8, 0]], ['Ext S', [8, 2]], ['Ext E', r([2.5, 0])], ['Ext N', r([2.5, 2])], ['East B', crossing(r([2.5, 2]), r([0, 2]), 0, 8)], ['Rear', [8, 6.6]], ['Party', [0, 6.6]]];
            },
            // 2.5 × 2 m in the middle of the east wall; the east wall runs on from its corner inside the main part.
            'in the middle of the east wall, the east wall from its corner': (th) => {
              const r = about(th, [8, 2]);
              return [['Front', [0, 0]], ['East A', [8, 0]], ['Ext S', [8, 2]], ['Ext E', r([2.5, 0])], ['Ext N', r([2.5, 2])], ['East B', r([0, 2])], ['Rear', [8, 6.6]], ['Party', [0, 6.6]]];
            },
          };
          const turnedPlan = (name: string, th: number, deg: number) => {
            const t = toCm(deg);
            const corners = plans[name]!(th);
            return corners.map(([wallName, q], i) => wall(wallName, t(q), t(corners[(i + 1) % corners.length]![1]), 0, wallName === 'Party' ? 'BuildingElementPartyWall' : 'BuildingElementOpaque'));
          };
          const turnedRoom = (name: string, deg: number) => {
            const [x, y] = toCm(deg)([4, 3]);
            const edges = Object.fromEntries(plans[name]!(10).map(([w]) => w).filter((w) => /^East|^Ext E/.test(w)).map((w) => [w, 'gable' as const]));
            return { at: { x, y }, edges, roomWing: 'Party', maxCeilingHeight: 2.3, kneeWallHeight: 0.6, roomWalls: 'set-in', roomWidth: 6 } as const;
          };
          // Parts turned less and other ways, on the eaves wall too: `roofRoomSweep.test.ts`.
          // In the middle of the east wall at 45° and 23°, the fit cuts the main part along the turned
          // part's north wall: the roof itself, not the room's end. A smaller part there (2 × 1.5 m) is cut so at 0° too.
          // The plans joined at 30° and 0°: the fit carries the turned part's roof through to the main part's far
          // corner, where it takes a 3 × 10 cm corner off the front slope. Set-in walls stand clear of it.
          // The small part has a north wall only at 10°: at 20° it is under 0.3 m and the roof outline leaves it
          // out (`storeyOutline`), from 30° its east wall reaches the main part.
          const turnedCases = Object.keys(plans).flatMap((name) => [10, 20, 30, 45].flatMap((th) => [0, 23].flatMap((deg) => [undefined, 7.5]
            .filter(() => !(name.startsWith('in the middle') && th === 45 && deg === 23) && !(name.startsWith('small') && th > 10))
            .flatMap((roomLength) => (['set-in', 'common'] as const).filter((walls) => !(name.endsWith('joined') && th === 30 && deg === 0 && walls === 'common')).map((walls) => [name, th, deg, roomLength, walls] as const)))));
          it.each(turnedCases)('%s, turned %s°, plan at %s°, length %s, %s walls: the room is over the main part\'s plan only, runs to its own end and is closed', (name, th, deg, roomLength, walls) => {
            const storey = turnedPlan(name, th, deg);
            const { members, all } = room(storey, { ...turnedRoom(name, deg), ...(walls === 'common' ? { roomWalls: walls, roomWidth: undefined } : {}), ...(roomLength ? { roomLength, roomPosition: 'Party' } : {}) });
            const heated = members().filter((m) => !getHemieBundle(m)!.role.startsWith('loft'));
            // No room past the east wall's line, over the turned part.
            expect(Math.max(...heated.flatMap((m) => m.coordinates.map((q) => back(deg)(q).x)))).toBeLessThan(8 + 0.05);
            // With common walls the room has the main part's floor: the storey's plan west of that line, worked out from the walls,
            // less what is past a turned wall that the fit ends the main part on.
            if (!roomLength && walls === 'common') {
              const plan = storey.map((w) => back(deg)(w.coordinates[0]!));
              const west = plan.flatMap((q, i) => {
                const r = plan[(i + 1) % plan.length]!;
                const t = (8 - q.x) / (r.x - q.x);
                return [...(q.x <= 8 ? [q] : []), ...((q.x - 8) * (r.x - 8) < 0 ? [{ x: 8, y: q.y + t * (r.y - q.y) }] : [])];
              });
              const area = Math.abs(west.reduce((sum, q, i) => sum + q.x * west[(i + 1) % west.length]!.y - west[(i + 1) % west.length]!.x * q.y, 0)) / 2;
              const { floorArea } = roofPartSpaces(all())[0]!;
              expect(floorArea).toBeLessThan(area + 0.1);
              expect(floorArea).toBeGreaterThan(0.8 * area);
            }
            // Every edge of the room's floor under a wall of the room, read along its whole length.
            expect(openEdges(all(), members())).toEqual([]);
            // A room to the end runs to the east wall: a piece of the turned part beside the rear wall cuts no strip off it.
            // (A typed length runs along the main part's ridge, which a rear wall off line turns.)
            if (!roomLength) expect(Math.max(...heated.flatMap((m) => m.coordinates.map((q) => back(deg)(q).x)))).toBeGreaterThan(8 - 0.01);
          });

          it('a model saved with the room short of its end beside the turned part opens drawn again, and the notice gives the floor area', () => {
            // As releases up to 19 December 2026 drew it: the turned part's strip by the rear wall cut 1.4 m off the room's end.
            const name = 'at the rear corner, the rear wall to its corner';
            const store = asSavedBefore20December('turned45', zonedRoom(turnedPlan(name, 45, 23), turnedRoom(name, 23)));
            const roofOf = (s: typeof store) => Object.values(s.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof');
            const floor = (s: typeof store) => roofPartSpaces(Object.values(s.getState().elementsById))[0]!.floorArea;
            const reopened = createGeometryStore();
            const { notices } = reopened.getState().loadFromCSV(store.getState().generateCSV());
            const [before, after] = [floor(store), floor(reopened)];
            // Its own length and width, 8 × 6 m, less under 3 m² past the rear wall, which slants in to the turned part.
            expect(after > 8 * 6 - 3 && after < 8 * 6, `${after}`).toBe(true);
            expect(after - before).toBeGreaterThan(7);
            expect(notices.join('\n')).toMatch(/Vulcan drew Roof 1 again[^:]*: an earlier version fitted it another way/);
            expect(notices.join('\n')).toContain(`The room's floor area changed from ${roundToTwoDecimals(before)} m² to ${roundToTwoDecimals(after)} m².`);
            expect(openEdges(Object.values(reopened.getState().elementsById), roofOf(reopened))).toEqual([]);
          });

          it('a roof window that the roof drawn again on open puts on another plane has a line in the notice', () => {
            const name = 'at the rear corner, the rear wall to its corner';
            const store = asSavedBefore20December('turned45', zonedRoom(turnedPlan(name, 45, 23), turnedRoom(name, 23)));
            // Over the end the saved room stops short of: loft there, the room's slope now.
            const spot = ([[7.4, 2.3], [7.6, 2.3], [7.6, 2.5], [7.4, 2.5]] as Array<[number, number]>).map(toCm(23)).map(([x, y]) => ({ x, y, z: 1 }));
            const host = Object.values(store.getState().elementsById).find((e) => /^(slope|over|loft|void)/.test(getHemieBundle(e)?.role ?? '') && num(e, 'pitch') !== 180 && spot.every((q) => isPointInPolygon2D(q, e.coordinates)))!;
            store.getState().addElements([{ name: 'Roof window', type: 'BuildingElementTransparent', zoneId: host.zoneId, parent_element: host.name, pitch: num(host, 'pitch'), orientation360: 0, base_height: 3, width: 0.2, height: 0.2, area: 0.04, coordinates: spot }] as never);
            const reopened = createGeometryStore();
            const { notices } = reopened.getState().loadFromCSV(store.getState().generateCSV());
            const now = Object.values(reopened.getState().elementsById).find((e) => e.name === 'Roof window')!.parent_element;
            expect(now).not.toBe(host.name);
            expect(notices.join('\n')).toContain(`The plane of Roof window changed from ${host.name} to ${now}, because that is the plane of Roof 1 under it now`);
          });

          it('a saved roof drawn again on open keeps the fabric the user set on each slope, gable, knee wall and wall to the loft', () => {
            const name = 'at the rear corner, the rear wall to its corner';
            const store = asSavedBefore20December('turned10', zonedRoom(turnedPlan(name, 10, 23), turnedRoom(name, 23)));
            const roofOf = (s: typeof store) => Object.values(s.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof');
            const roleOf = (m: Element) => getHemieBundle(m)!.role;
            // Each member its own thickness, but one for all walls to the loft and one for all knee walls.
            const set = new Map(roofOf(store).map((m, i) => [roleOf(m), /^gable:loft/.test(roleOf(m)) ? 40 : /^knee/.test(roleOf(m)) ? 60 : 100 + i]));
            store.getState().updateElementsBulk(Object.fromEntries(roofOf(store).map((m) => [m.id, { extra_json: { ...m.extra_json, insulation_thickness: set.get(roleOf(m)) } }])));
            const reopened = createGeometryStore();
            const { notices } = reopened.getState().loadFromCSV(store.getState().generateCSV());
        expect(notices.join('\n')).toContain('drew Roof 1 again');
            const now = roofOf(reopened);
            const kept = now.filter((m) => set.has(roleOf(m)));
            expect(new Set(kept.map((m) => roleOf(m).split(':')[0]))).toEqual(new Set(['slope', 'void', 'loft', 'knee', 'gable', ...(set.has('over:Front') ? ['over'] : [])]));
            // A plane keeps the fabric of the saved plane in its place, whatever its number now; a wall that of its role.
            const saved = roofOf(store);
            const inPlace = (m: Element) => (m.coordinates.length >= 3 ? saved.find((e) => e.coordinates.length >= 3 && roleOf(e).split(':')[0] === roleOf(m).split(':')[0] && isPointInPolygon2D(pointInsidePolygon(m.coordinates), e.coordinates)) : undefined);
            expect(kept.map((m) => [roleOf(m), m.extra_json?.insulation_thickness])).toEqual(kept.map((m) => [roleOf(m), set.get(roleOf(inPlace(m) ?? m))]));
            expect(now.filter((m) => roleOf(m).startsWith('gable:loft')).map((m) => m.extra_json?.insulation_thickness).every((t) => t === 40)).toBe(true);
            expect(now.some((m) => roleOf(m).startsWith('gable:loft'))).toBe(true);
          });
        });
      });

      it('a room stated by its floor area runs the full length where an end wall at a slant would cut its wall to the loft', () => {
        // 8 m of ridge, its east end wall leaning 1.5 m over the width: a room 0.5 m short of that end crosses it.
        const leaning = (lean: number) => [wall('Front', [0, 0], [8 - lean, 0]), wall('East', [8 - lean, 0], [8, 5]), wall('Rear', [8, 5], [0, 5]), wall('West', [0, 5], [0, 0])];
        const length = (lean: number, roomFloor: number) => {
          const { store, placed } = room(leaning(lean), { ...measures, roomWalls: 'set-in', roomWidth: 4, edges: { East: 'gable', West: 'gable' }, roomFloor });
          return roofParameters(store.getState().elementsById[placed.anchorId])!.roomLength;
        };
        expect(length(0, 28)).toBe(7);
        expect(length(1.5, 28)).toBeUndefined();
        // Short enough to end before the slant.
        expect(length(1.5, 12)).toBe(3);
      });

      it('a room stated by its floor area that needs a length with under 0.3 m of loft at an end takes the nearest of the last length it drew, the longest that leaves 0.3 m of loft and the run to the ends', () => {
        // 11.813 m of ridge, a room 4.5 m wide stated at 53.16 m²: the fit tries half the ridge
        // (26.6 m²), and the next length, 11.81 m, leaves 1.5 mm of loft, which the draw refuses.
        // The run to the ends holds 53.16 m², nearer than 26.6 m². (The estimate's stepped plans
        // with a room 7 m long keep the last length: `estimateRoofOpen.test.ts`.)
        const long = [wall('Front', [0, 0], [11.813, 0]), wall('East', [11.813, 0], [11.813, 6.5]), wall('Rear', [11.813, 6.5], [0, 6.5]), wall('West', [0, 6.5], [0, 0])];
        const { store, placed, all } = room(long, { ...measures, roomWalls: 'set-in', roomWidth: 4.5, edges: { East: 'gable', West: 'gable' }, roomFloor: 53.16 });
        expect(roofParameters(store.getState().elementsById[placed.anchorId])!.roomLength).toBeUndefined();
        expect(roofPartSpaces(all())[0]!.floorArea).toBeCloseTo(53.16, 1);
        // 8 m of ridge, 4 m wide, stated at 30.5 m²: 7.63 m leaves 0.19 m of loft at each end. The
        // longest length that leaves 0.3 m, 7.4 m (29.6 m²), is nearer than the run to the ends (32 m²).
        const short = [wall('Front', [0, 0], [8, 0]), wall('East', [8, 0], [8, 5]), wall('Rear', [8, 5], [0, 5]), wall('West', [0, 5], [0, 0])];
        const nearer = room(short, { ...measures, roomWalls: 'set-in', roomWidth: 4, edges: { East: 'gable', West: 'gable' }, roomFloor: 30.5 });
        expect(roofParameters(nearer.store.getState().elementsById[nearer.placed.anchorId])!.roomLength).toBe(7.4);
      });

      it.each([0, 23])('a room stated by its floor area on a splayed plan draws that floor area (plan at %s°)', (deg) => {
        // 8 m of ridge, the rear wall splayed from 6 m deep at the east gable to 4 m at the west: a
        // room against the east gable is wider than the roof's mean, so its pieces are not the area
        // over its width. The length is fitted to the pieces.
        const t = (deg * Math.PI) / 180;
        const turn = ([x, y]: [number, number]): [number, number] => [Math.round((x * Math.cos(t) - y * Math.sin(t)) * 1000) / 1000, Math.round((x * Math.sin(t) + y * Math.cos(t)) * 1000) / 1000];
        const splayed = [wall('Front', turn([0, 0]), turn([8, 0])), wall('East', turn([8, 0]), turn([8, 6])), wall('Rear', turn([8, 6]), turn([0, 4])), wall('West', turn([0, 4]), turn([0, 0]))];
        const [x, y] = turn([4, 2]);
        const drawn = (roomFloor: number) => {
          const { all } = room(splayed, { ...measures, edges: { East: 'gable', West: 'gable' }, at: { x, y }, roomPosition: 'East', roomFloor });
          return roofPartSpaces(all())[0]!.floorArea;
        };
        for (const roomFloor of [12, 20]) expect(Math.abs(drawn(roomFloor) - roomFloor)).toBeLessThan(0.05);
      });

      it.each([0, 90])('a typed room length on a splayed plan draws its room (plan at %s°)', (deg) => {
        // 8 m of ridge, the rear wall splayed from 6 m deep at the east gable to 4 m at the west.
        // The room's footprint runs along that wall: clipping the floors to it threw at some lengths.
        const t = (deg * Math.PI) / 180;
        const turn = ([x, y]: [number, number]): [number, number] => [Math.round((x * Math.cos(t) - y * Math.sin(t)) * 1000) / 1000, Math.round((x * Math.sin(t) + y * Math.cos(t)) * 1000) / 1000];
        const splayed = [wall('Front', turn([0, 0]), turn([8, 0])), wall('East', turn([8, 0]), turn([8, 6])), wall('Rear', turn([8, 6]), turn([0, 4])), wall('West', turn([0, 4]), turn([0, 0]))];
        const [x, y] = turn([4, 2]);
        for (const p of [{ roomLength: 3.65 }, { roomLength: 4.7, roomPosition: 'East' }, { roomLength: 6, roomPosition: 'West' }]) {
          const { of } = room(splayed, { ...measures, edges: { East: 'gable', West: 'gable' }, at: { x, y }, ...p });
          expect(of('knee').length).toBeGreaterThan(0);
        }
      });

      it('a room with no knee walls, shorter than the roof: each gable and wall to the loft starts and ends where the roof leaves the floor, never on a flat run at 0', () => {
        // 8 m of ridge, the rear wall splayed from 6 m deep at the east gable to 4 m at the west: the
        // line across the ridge at the room's end runs past the roof's faces, where the roof is at the floor.
        const bad: string[] = [];
        for (const deg of [0, 23, 90]) for (const p of [{ roomFloor: 12 }, { roomLength: 3.65 }, { roomLength: 4.7, roomPosition: 'East' }, { roomLength: 5, roomPosition: 'West' }]) {
          const t = (deg * Math.PI) / 180;
          const turn = ([x, y]: [number, number]): [number, number] => [Math.round((x * Math.cos(t) - y * Math.sin(t)) * 1000) / 1000, Math.round((x * Math.sin(t) + y * Math.cos(t)) * 1000) / 1000];
          const splayed = [wall('Front', turn([0, 0]), turn([8, 0])), wall('East', turn([8, 0]), turn([8, 6]), 0, 'BuildingElementPartyWall'), wall('Rear', turn([8, 6]), turn([0, 4])), wall('West', turn([0, 4]), turn([0, 0]))];
          const [x, y] = turn([4, 2]);
          const { of } = room(splayed, { maxCeilingHeight: 2.4, kneeWallHeight: 0, edges: { East: 'gable', West: 'gable' }, at: { x, y }, ...p });
          for (const g of of('gable')) {
            const face = g.extra_json?.geometry_face as { top_profile: Array<{ t: number; h: number }>; bottom_profile: Array<{ t: number; h: number }> };
            const problem = wallFaceProblem(face.top_profile, face.bottom_profile, num(g, 'width'));
            if (problem) bad.push(`${deg} ${JSON.stringify(p)} ${g.name}: ${problem} ${JSON.stringify(face.top_profile)}`);
          }
        }
        expect(bad).toEqual([]);
      });

      it('a gable top starts and ends where the roof rises off the floor as drawn, to the centimetre', () => {
        const room = { shift: 0, hw: 0, hv: Infinity } as never;
        // Past the roof's faces the line keeps the roof's foot: a run at 0, and one a hair above it that draws as 0.
        expect(roomGable([{ t: 0, h: 0 }, { t: 0.5, h: 3.5 }, { t: 0.996, h: 0.0028 }, { t: 1, h: 0 }], room))
          .toEqual({ t0: 0, t1: 0.996, top: [{ t: 0, h: 0 }, { t: 0.50201, h: 3.5 }, { t: 1, h: 0 }] });
        expect(roomGable([{ t: 0, h: 0.0001 }, { t: 0.003, h: 0.0002 }, { t: 0.5, h: 0 }, { t: 0.75, h: 1.9 }, { t: 1, h: 0 }], room))
          .toEqual({ t0: 0.5, t1: 1, top: [{ t: 0, h: 0 }, { t: 0.5, h: 1.9 }, { t: 1, h: 0 }] });
        // A knee wall: the top starts and ends at its height.
        expect(roomGable([{ t: 0, h: 0 }, { t: 0.5, h: 2 }, { t: 1, h: 0 }], { shift: 0, hw: 1, hv: Infinity } as never))
          .toEqual({ t0: 0.25, t1: 0.75, top: [{ t: 0, h: 1 }, { t: 0.5, h: 2 }, { t: 1, h: 1 }] });
      });

      it('each wing has a wall that names it: its closed end, else a side no other wing has', () => {
        const outline = storeyOutline(l(), 0, at)!;
        const fit = fitRoofPart(outline, { level: 0, at, use: 'loft' });
        if ('problem' in fit) throw new Error(fit.problem);
        const wings = roofWings(fit);
        expect(wings.map((w) => wingWall(outline, wings, w)).sort()).toEqual(['East', 'Wing N']);
        // A side wall names its wing too.
        expect(roomSpan(outline, fit, { roomWing: 'Wing W' })).toEqual(roomSpan(outline, fit, { roomWing: 'Wing N' }));
        expect(roomSpan(outline, fit, { roomWing: 'Front' })).toEqual(roomSpan(outline, fit, { roomWing: 'West' }));
      });

      it('any wall of a wing names it: a jog or a short end piece in the main wing names the main wing', () => {
        // The main part's west end steps 0.3 m in halfway: the jog and the short end piece are
        // neither the wing's closed end nor a side, but lie in the main wing.
        const stepped = l().filter((w) => w.name !== 'West').concat([wall('West a', [0, 5], [0, 2.5]), wall('Jog', [0, 2.5], [0.3, 2.5]), wall('West b', [0.3, 2.5], [0.3, 0])])
          .map((w) => (w.name === 'Front' ? wall('Front', [0.3, 0], [8, 0]) : w));
        const outline = storeyOutline(stepped, 0, at)!;
        const fit = fitRoofPart(outline, { level: 0, at, use: 'loft' });
        if ('problem' in fit) throw new Error(fit.problem);
        const main = roomSpan(outline, fit, { roomWing: 'Rear' });
        expect('problem' in main).toBe(false);
        expect(roomSpan(outline, fit, { roomWing: 'Jog' })).toEqual(main);
        expect(roomSpan(outline, fit, { roomWing: 'West b' })).toEqual(main);
        // Drawn from that name (as the address estimate writes it): the room is under the main wing.
        const { of } = room(stepped, { ...measures, roomWing: 'Jog' });
        expect(of('knee').length).toBeGreaterThan(0);
      });

      it('a wall in line with a longer one names its edge: Room over and Room position by either piece', () => {
        // The main part's west wall split where a lower part meets it: one outline edge, named by
        // the longer piece. The shorter piece names that edge too (as the address estimate writes it).
        const split = l().filter((w) => w.name !== 'West').concat([wall('West a', [0, 5], [0, 1.5]), wall('West b', [0, 1.5], [0, 0])]);
        const outline = storeyOutline(split, 0, at)!;
        expect(outline.edges.find((e) => e.wall === 'West a')?.inLine).toEqual(['West b']);
        expect(outlineWallName(outline, 'West b')).toBe('West a');
        const fit = fitRoofPart(outline, { level: 0, at, use: 'loft' });
        if ('problem' in fit) throw new Error(fit.problem);
        expect(roomSpan(outline, fit, { roomWing: 'West b' })).toEqual(roomSpan(outline, fit, { roomWing: 'West a' }));
        // Drawn from those names: the room under the main wing, against its west gable.
        const { of } = room(split, { ...measures, edges: { 'West a': 'gable' }, roomWing: 'West b', roomLength: 3, roomPosition: 'West b' });
        expect(of('gable').map((g) => g.name).sort()).toEqual(['Roof 1 West a gable', 'Roof 1 wall to the loft']);
      });

      it('the room stays under its wing when the wing is longer, and when the plan is copied, mirrored or turned', () => {
        // The rear wing 2 m longer.
        const longer = l().map((w) => (w.name === 'East' ? wall('East', [8, 0], [8, 10]) : w.name === 'Wing N' ? wall('Wing N', [8, 10], [5, 10]) : w.name === 'Wing W' ? wall('Wing W', [5, 10], [5, 5]) : w));
        const { of } = room(longer, { ...measures, edges: { 'Wing N': 'gable' }, roomWing: 'Wing N' });
        expect(of('knee').map((k) => num(k, 'width'))).toEqual([5, 5]);
        const roomed = () => zonedRoom(l(), { edges: { 'Wing N': 'gable' }, roomWing: 'Wing N' });
        type Store = ReturnType<typeof roomed>;
        const anchors = (s: Store) => Object.values(s.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof' && roofParameters(e));
        const wingOf = (s: Store, anchor: Element) => {
          const p = roofParameters(anchor)!;
          const outline = storeyOutline(Object.values(s.getState().elementsById), p.level, p.at)!;
          const fit = fitRoofPart(outline, p);
          if ('problem' in fit) throw new Error(fit.problem);
          const span = roomSpan(outline, fit, p);
          if ('problem' in span) throw new Error(span.problem);
          return { roomWing: p.roomWing, w: span.w, length: span.length };
        };
        for (const move of [
          (s: Store) => s.getState().mirrorSelectedElements(Object.keys(s.getState().elementsById), 'left-right'),
          (s: Store) => s.getState().mirrorSelectedElements(Object.keys(s.getState().elementsById), 'top-bottom'),
          (s: Store) => s.getState().rotateSelectedElements(Object.keys(s.getState().elementsById), 90),
        ]) {
          const store = roomed();
          move(store);
          expect(anchors(store).map((a) => wingOf(store, a))).toEqual([{ roomWing: 'Wing N', w: 3, length: 3 }]);
        }
        // A roof part is not copied on its own (`partDuplicateRefusal`; a bay's roof goes with its bay, `partCopy`): the room stays.
        const store = roomed();
        store.getState().duplicateElements(Object.keys(store.getState().elementsById));
        expect(anchors(store).map((a) => wingOf(store, a))).toEqual([{ roomWing: 'Wing N', w: 3, length: 3 }]);
      });

      it('a T: the room under the stem, or under the cross part', () => {
        // The cross part 10 × 4; the stem 4 × 4 behind its middle.
        const t = () => [wall('Front', [0, 0], [10, 0]), wall('East', [10, 0], [10, 4]), wall('Rear E', [10, 4], [7, 4]), wall('Stem E', [7, 4], [7, 8]), wall('Stem N', [7, 8], [3, 8]), wall('Stem W', [3, 8], [3, 4]), wall('Rear W', [3, 4], [0, 4]), wall('West', [0, 4], [0, 0])];
        const stem = room(t(), { ...measures, edges: { 'Stem N': 'gable' }, roomWing: 'Stem N' });
        expect(stem.of('knee').map((k) => [k.name, num(k, 'width')]).sort()).toEqual([['Roof 1 Stem E knee wall', 4], ['Roof 1 Stem W knee wall', 4]]);
        expect(stem.of('gable').map((g) => g.name).sort()).toEqual(['Roof 1 Stem N gable', 'Roof 1 wall to the loft']);
        const arm = room(t(), { ...measures, edges: { East: 'gable' }, roomWing: 'East' });
        // The cross part is one part, 10 m long: hipped at the west, the stem's 4 m of its rear side to the stem's loft.
        expect(arm.of('knee').map((k) => [k.name, num(k, 'width')])).toEqual([['Roof 1 Front knee wall', 10], ['Roof 1 Rear E knee wall', 3], ['Roof 1 Rear W knee wall', 3], ['Roof 1 West knee wall', 4], ['Roof 1 Rear E knee wall 2', 4]]);
        expect(arm.of('gable').map((g) => g.name).sort()).toEqual(['Roof 1 East gable']);
      });

      it('a room over the end of a stepped plan has the two blocks\' roof, not the strip\'s: it draws its room', () => {
        // A house 20 m long, with a strip 8 × 1.6 along its rear at the west end; and two blocks 4 m
        // deep, 1.6 m out of line (the plan of an estimated home whose room once drew as loft only).
        const strip = (deep: number): Array<[string, [number, number]]> => [['Front', [0, 0]], ['East', [20, 0]], ['Rear', [20, deep]], ['Strip E', [8, deep]], ['Strip N', [8, deep + 1.6]], ['West', [0, deep + 1.6]]];
        const blocks: Array<[string, [number, number]]> = [['Front W', [0, 0]], ['Step F', [11.2, 0]], ['Front E', [11.2, -1.66]], ['East', [22.4, -1.66]], ['Rear E', [22.4, 2.3]], ['Step R', [7.6, 2.3]], ['Rear W', [7.6, 3.9]], ['West', [0, 3.9]]];
        for (const ring of [strip(2.4), blocks]) {
          for (const deg of [0, 23]) {
            const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
            const turn = ([x, y]: [number, number]): [number, number] => [Math.round((x * c - y * s) * 1000) / 1000, Math.round((x * s + y * c) * 1000) / 1000];
            const walls = ring.map(([name, a], i) => wall(name, turn(a), turn(ring[(i + 1) % ring.length]![1])));
            const [x, y] = turn([1, 1]);
            const drawn = room(walls, { level: 0, at: { x, y }, use: 'room', roomWalls: 'set-in', roomWidth: 3.6, kneeWallHeight: 0.3, maxCeilingHeight: 2.1, edges: { West: 'gable' }, roomWing: 'West' } as RoofParameters);
            const heated = drawn.of('slope').filter((m) => (m as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof === false);
            // Two long slopes, at the pitch the measurements give; the wing is the block, 4 m deep.
            expect(heated.length).toBeGreaterThanOrEqual(2);
            expect(heated.every((m) => Math.abs(num(m, 'pitch') - 45) < 0.5)).toBe(true);
            expect(Math.max(...drawn.of('knee').map((k) => num(k, 'width')))).toBeGreaterThan(7);
          }
        }
      });

      it('a room under a wing whose roof stays below the knee wall height is refused with a named fix, not drawn empty', () => {
        // A rear part 5 wide and 2.4 deep, 1.6 m from a hipped end of the main wing: over that end, at the pitch a room
        // 1.6 wide gives, the hip stays below the room's knee walls (it rises to them 1.85 m in).
        const wide = () => [wall('Front', [0, 0], [12, 0]), wall('East', [12, 0], [12, 5.3]), wall('Rear E', [12, 5.3], [10.4, 5.3]), wall('Wing E', [10.4, 5.3], [10.4, 7.7]), wall('Wing N', [10.4, 7.7], [5.3, 7.7]), wall('Wing W', [5.3, 7.7], [5.3, 5.3]), wall('Rear W', [5.3, 5.3], [0, 5.3]), wall('West', [0, 5.3], [0, 0])];
        const shape = { level: 0, at, use: 'room', roomWalls: 'set-in', kneeWallHeight: 1, maxCeilingHeight: 2.1, edges: { West: 'gable' } } as RoofParameters;
        const outlined = storeyOutline(wide(), 0, at)!;
        const whole = fitRoofPart(outlined, { ...shape, roomWidth: 1.6 });
        if ('problem' in whole) throw new Error(whole.problem);
        const end = roomOverChoices(outlined, whole, 0).find((c) => c.label === 'Main wing, east end')!.set;
        const p = { ...shape, roomWidth: 1.6, ...end } as RoofParameters;
        const store = createGeometryStore();
        store.getState().addElements(wide().map((e) => ({ ...e, id: undefined })) as never);
        const refused = drawRoofPart(store.getState(), p);
        // Nothing drawn: no void or loft slope at a kinked pitch.
        expect(Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof')).toEqual([]);
        // Room over names each choice that draws a floor by its label.
        const said = 'problem' in refused ? refused.problem : '';
        expect(said).toBe(`The roof over this wing is too low for the room: the room has no floor. Set ${ROOM_FIELD_LABELS.roomWing} to ${WHOLE_ROOF_LABEL} or Main wing or North wing, or draw the roof planes.`);
        // Each choice it names draws a room: heated slopes, knee walls and a pitch from the measurements.
        const named = said.match(/to (.*), or draw/)![1]!.split(' or ');
        const outline = storeyOutline(wide(), 0, at)!;
        const fit = fitRoofPart(outline, { ...p, roomWing: undefined, roomArm: undefined });
        if ('problem' in fit) throw new Error(fit.problem);
        const wings = roofWings(fit);
        const labels = roofWingLabels(wings, 0);
        expect(named).toEqual([WHOLE_ROOF_LABEL, 'Main wing', 'North wing']);
        for (const label of named) {
          const roomWing = label === WHOLE_ROOF_LABEL ? undefined : wingWall(outline, wings, wings[labels.indexOf(label)]!)!;
          const fixed = room(wide(), { ...p, roomArm: undefined, roomWing });
          expect(fixed.of('knee').length).toBeGreaterThan(0);
          const pitches = fixed.of('slope').filter((m) => (m as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof === false).map((m) => num(m, 'pitch'));
          expect(pitches.length).toBeGreaterThan(0);
          expect(pitches.every((x) => Math.abs(x - (Math.atan((2 * (2.1 - 1)) / 1.6) * 180) / Math.PI) < 0.5)).toBe(true);
        }
        // A roof an earlier version saved so (its room empty) opens as saved, and the open says why.
        const older = createGeometryStore();
        older.getState().addZone({ name: 'Zone 1', floorArea: 75, height: 2.5, volume: 188 });
        older.getState().addElements(wide().map((e) => ({ ...e, id: undefined, zoneId: older.getState().zones[0].id })) as never);
        const placed = drawRoofPart(older.getState(), { ...p, roomWing: undefined, roomArm: undefined });
        if ('problem' in placed) throw new Error(placed.problem);
        const anchor = older.getState().elementsById[placed.anchorId]!;
        const tag = getHemieBundle(anchor)!;
        older.getState().writeAs('derived', () => older.setState((state) => ({ elementsById: { ...state.elementsById, [anchor.id]: { ...anchor, extra_json: { ...anchor.extra_json, hemie_bundle: { ...tag, parameters: { ...tag.parameters, ...end } } } } } })));
        const { warnings } = createGeometryStore().getState().loadFromCSV(older.getState().generateCSV());
        expect(warnings).toContain(`Vulcan could not draw ${tag.bundle_name} again, so the roof keeps its saved planes. ${said}`);
        // The rear part's own roof rises above the knee walls of a room 2.3 wide: 1 m of floor before its hip.
        const rear = createGeometryStore();
        rear.getState().addElements(wide().map((e) => ({ ...e, id: undefined })) as never);
        expect(drawRoofPart(rear.getState(), { ...shape, roomWidth: 2.3, edges: { East: 'gable', West: 'gable' }, roomWing: 'Wing N' })).not.toHaveProperty('problem');
        expect(roofPartSpaces(Object.values(rear.getState().elementsById))[0]!.floorArea).toBeCloseTo(2.3, 1);
        // The control L (a rear wing 3 × 3) still draws its room.
        expect(room(l(), { ...measures, roomWalls: 'set-in', roomWidth: 2.4, kneeWallHeight: 0.3, edges: { 'Wing N': 'gable' }, roomWing: 'Wing N' }).of('knee').length).toBeGreaterThan(0);
      });

      it('a room over more than one ridge that takes under half of the floor area the file states is refused with a fix that works', () => {
        const p = { ...measures, roomWalls: 'set-in' as const, roomWidth: 4, edges: { 'Wing N': 'gable' as const, West: 'gable' as const } };
        const whole = room(l(), p);
        const floor = roofPartSpaces(whole.all())[0]!.floorArea;
        // Over half of the stated area: drawn. Under half: refused, and no Room over choice holds half either.
        expect(room(l(), { ...p, roomFloor: floor * 1.9 }).of('slope').length).toBeGreaterThan(0);
        const stated = Math.round(floor * 210) / 100;
        const store = createGeometryStore();
        store.getState().addZone({ name: 'Zone 1', floorArea: 49, height: 2.5, volume: 122 });
        const zoneId = store.getState().zones[0].id;
        store.getState().addElements(l().map((e) => ({ ...e, id: undefined, zoneId })) as never);
        const placed = drawRoofPart(store.getState(), { level: 0, at, use: 'room', ...p });
        if ('problem' in placed) throw new Error(placed.problem);
        const anchor = store.getState().elementsById[placed.anchorId]!;
        for (const m of Object.values(store.getState().elementsById)) if (getHemieBundle(m)?.kind === 'roof' && m.id !== anchor.id) store.getState().removeElement(m.id);
        store.getState().updateElement(anchor.id, { coordinates: [], extra_json: { ...anchor.extra_json, hemie_bundle: { ...getHemieBundle(anchor)!, parameters: { level: 0, at, use: 'room', ...p, roomFloor: stated } } } } as never);
        const opened = createGeometryStore();
        const { warnings } = opened.getState().loadFromCSV(store.getState().generateCSV());
        const said = `Vulcan could not draw Roof 1. The roof is too low for the room: the room has a floor area of ${floor} m², and the saved model gives ${stated} m². Draw the roof planes.`;
        expect(warnings).toContain(said);
        // The roof editor (`roofPartFit`) and the converter's refusal give the same reason as the open.
        const left = Object.values(opened.getState().elementsById).find((e) => getHemieBundle(e)?.kind === 'roof')!;
        const reason = said.replace('Vulcan could not draw Roof 1. ', '');
        const view = roofPartFit(Object.values(opened.getState().elementsById), roofParameters(left)!, opened.getState());
        expect('problem' in view ? view.problem : null).toBe(reason);
        const refused = { code: 'E_ROOF_PART_NOT_DRAWN', path: `/Zone/Zone 1/BuildingElement/${left.name}`,
          message: "Vulcan could not draw roof part 'Roof 1' from its measurements. Its roof editor says why: change the measurements there, or delete the roof part and draw the roof." };
        const state = opened.getState();
        expect(withRoofPartReasons([refused], { zones: state.zones, elements: Object.values(state.elementsById), basis: state })[0]!.message)
          .toBe(`Vulcan could not draw roof part 'Roof 1' from its measurements. ${reason} Or delete the roof part and draw the roof.`);
        // The fix: the roof part goes, and a heated plane drawn by hand takes its place.
        opened.getState().removeElement(left.id);
        opened.getState().addElements([{ name: 'Pitched Roof', type: 'BuildingElementOpaque', zoneId: opened.getState().zones[0].id, pitch: 40, orientation360: 180, base_height: 2.5, is_unheated_pitched_roof: false,
          coordinates: [{ x: 0, y: 0, z: 1 }, { x: 8, y: 0, z: 1 }, { x: 8, y: 5, z: 1 }, { x: 0, y: 5, z: 1 }] }] as never);
        const again = createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV());
        expect(again.warnings.join('\n')).not.toContain('could not draw');
      });

      it('a narrow wing with only gables off a wing\'s corner is refused, and the problem names the wall that, set to eaves, draws a sound roof', () => {
        // The L of the next case, its narrow wing's walls all gables: the East slope carried along the
        // narrow wing ran on past the ridge to 13.15 m.
        const ring: Array<[string, [number, number], Element['type']?]> = [['West wing S', [-14.823, -2.958]], ['West', [-3.763, 0.59]], ['Party S', [-2.531, -2.893], 'BuildingElementPartyWall'],
          ['East', [4.6, -0.627]], ['Rear', [3.45, 2.999]], ['West wing W', [-12.869, -2.183]]];
        const walls = ring.map(([name, a, type], i) => wall(name, a, ring[(i + 1) % ring.length][1], 0, type));
        const store = createGeometryStore();
        store.getState().addElements(walls.map((e) => ({ ...e, id: undefined })) as never);
        const p = { level: 0, at: { x: 0.416, y: 0.021 }, edges: { West: 'eaves', East: 'eaves', Rear: 'gable', 'West wing S': 'gable', 'West wing W': 'gable' }, pitchChoice: 34.38 } as RoofParameters;
        const refused = drawRoofPart(store.getState(), p);
        expect('problem' in refused && refused.problem).toBe('The slope from East rises past the ridge. Set West wing S to eaves, or draw the roof planes.');
        // Rear, which an earlier refusal named, set to eaves draws a roof with a fault: its slope drops to its eaves on the
        // West wing W gable.
        const rear = drawRoofPart(store.getState(), { ...p, edges: { ...p.edges, Rear: 'eaves' } });
        if ('problem' in rear) throw new Error(rear.problem);
        expect(roofFaultIssue(store.getState().elementsById[rear.anchorId]!, Object.values(store.getState().elementsById), store.getState())).toMatch(/drops to its eaves on a gable wall/);
        // As the assessor does it: West wing S set to eaves, and the roof drawn with no fault.
        const drawn = drawRoofPart(store.getState(), { ...p, edges: { ...p.edges, 'West wing S': 'eaves' } }, store.getState().elementsById[rear.anchorId]);
        if ('problem' in drawn) throw new Error(drawn.problem);
        expect(roofFaultIssue(store.getState().elementsById[drawn.anchorId]!, Object.values(store.getState().elementsById), store.getState())).toBeNull();
      });

      it('an arm whose walls are all party walls, with no wall to set to eaves: the problem names the slope and says to draw the roof planes', () => {
        const ring: Array<[string, [number, number], Element['type']?]> = [['FrontW', [0, 0]], ['ArmW', [3, 0], 'BuildingElementPartyWall'], ['ArmS', [3, -3], 'BuildingElementPartyWall'],
          ['ArmE', [6, -3], 'BuildingElementPartyWall'], ['FrontE', [6, 0]], ['East', [10, 0]], ['Rear', [10, 6]], ['West', [0, 6]]];
        const store = createGeometryStore();
        store.getState().addElements(ring.map(([name, a, type], i) => ({ ...wall(name, a, ring[(i + 1) % ring.length][1], 0, type), id: undefined })) as never);
        const refused = drawRoofPart(store.getState(), { level: 0, at: { x: 5, y: 3 }, edges: { FrontW: 'eaves', FrontE: 'eaves', East: 'gable', Rear: 'eaves', West: 'gable' } } as RoofParameters);
        expect('problem' in refused && refused.problem).toBe('The slope from Rear rises past the ridge. Draw the roof planes.');
      });

      it.each<[string, Array<[number, number]>, string, string[], number]>([
        // The plan, its edges, the walls the problems name one after another, and the run to the top of the roof (m).
        ['a Z with steps 1 m deep', [[0, 0], [8, 0], [8, 1], [12, 1], [12, 7], [7, 7], [7, 6], [0, 6]], 'eegegeeg', [], 3],
        // Drawn as the parts give it, each slope stopped by its own wing's walls: no wall to set.
        ['a Z with steps 2 m deep', [[0, 0], [8, 0], [8, 2], [12, 2], [12, 8], [6, 8], [6, 6], [0, 6]], 'eeggeegg', [], 6],
        ['two steps in the front', [[0, 0], [4, 0], [4, -1.5], [5.5, -1.5], [5.5, -3], [12, -3], [12, 6], [0, 6]], 'gggeeeeg', [], 7.5],
        ['a Z with one gable front', [[0, 0], [8, 0], [8, 1], [12, 1], [12, 7], [7, 7], [7, 6], [0, 6]], 'geeeeegg', [], 8],
      ])('each wall the problem names is one that puts the roof right, or leads to one: %s', (_, plan, types, names, top) => {
        const store = createGeometryStore();
        store.getState().addElements(plan.map((a, i) => ({ ...wall(`Wall ${i}`, a, plan[(i + 1) % plan.length]!, 0), id: undefined })) as never);
        const edges = Object.fromEntries([...types].map((c, i) => [`Wall ${i}`, c === 'e' ? 'eaves' : 'gable'])) as NonNullable<RoofParameters['edges']>;
        const p = { level: 0, at: { x: 2, y: 3 }, edges, pitchChoice: 35 } as RoofParameters;
        const named: string[] = [];
        let result = drawRoofPart(store.getState(), p);
        // As the assessor does it: the wall the problem names set to eaves, and the roof drawn again.
        while ('problem' in result) {
          const wallNamed = /^The slope from Wall \d rises past the ridge\. Set (Wall \d) to eaves, or draw the roof planes\.$/.exec(result.problem)?.[1];
          if (!wallNamed) break;
          named.push(wallNamed);
          edges[wallNamed] = 'eaves';
          result = drawRoofPart(store.getState(), { ...p, edges });
        }
        expect(named).toEqual(names);
        if ('problem' in result) throw new Error(result.problem);
        const of = roofPartFit(Object.values(store.getState().elementsById), { ...p, edges }, store.getState());
        if ('problem' in of) throw new Error(of.problem);
        const { fit } = of;
        expect(Math.max(...fit.faces.flatMap((f) => f.ring.map((c) => c.z)))).toBeCloseTo(top * Math.tan((35 * Math.PI) / 180), 1);
      });

      it('a part whose walls are not parallel: each wall of its room lies on the storey\'s plan', () => {
        // An L as the address estimate writes it (to the millimetre): the main wing's west wall 2° off
        // its east wall, its rear wall square to the east wall, and a narrow wing off its rear corner.
        // The room's end at the rear is square to the ridge, so at its east end it once ran 0.12 m past the
        // rear wall, which the conversion refuses.
        const ring: Array<[string, [number, number], Element['type']?]> = [['West wing S', [-14.823, -2.958]], ['West', [-3.763, 0.59]], ['Party S', [-2.531, -2.893], 'BuildingElementPartyWall'],
          ['East', [4.6, -0.627]], ['Rear', [3.45, 2.999]], ['West wing W', [-12.869, -2.183]]];
        const walls = ring.map(([name, a, type], i) => wall(name, a, ring[(i + 1) % ring.length][1], 0, type));
        // The narrow wing's long wall is eaves, so the narrow wing has a slope of its own.
        const p = { at: { x: 0.416, y: 0.021 }, edges: { West: 'eaves', East: 'eaves', Rear: 'gable', 'West wing S': 'eaves', 'West wing W': 'gable' }, kneeWallHeight: 1.78, maxCeilingHeight: 4.07,
          pitchChoice: 34.38, roomWalls: 'set-in', roomWidth: 6.72, roomAt: { x: 0.43, y: 0.044 } } as Partial<RoofParameters>;
        const { of } = room(walls, p);
        const plan = ring.map(([, [x, y]]) => ({ x, y }));
        const outside = (q: { x: number; y: number }) => (isPointInPolygon2D(q, plan) ? 0 : distToRing(q, plan));
        // The room runs to the rear gable: the narrow part is beside it, not past its end.
        expect(of('gable').map((g) => g.name).sort()).toEqual(['Roof 1 Party S gable', 'Roof 1 Rear gable']);
        // Every wall the room draws stands on the plan.
        expect([...of('knee'), ...of('gable')].filter((e) => e.coordinates.some((q) => outside(q) > 0.005)).map((e) => e.name)).toEqual([]);

        // A model saved by the earlier fit, its rear end past the rear wall: the open draws the roof again, with the notice.
        const store = zonedRoom(walls, p);
        const old = Object.values(store.getState().elementsById).find((e) => e.name === 'Roof 1 Rear gable')!;
        store.getState().writeAs('derived', () => store.getState().updateElement(old.id, { coordinates: [{ x: 2.989, y: 2.978, z: 1 }, { x: -3.763, y: 0.59, z: 1 }] } as never));
        const opened = createGeometryStore();
        const { notices } = opened.getState().loadFromCSV(store.getState().generateCSV());
        expect(notices.join('\n')).toContain('Vulcan drew Roof 1 again');
        const reopened = Object.values(opened.getState().elementsById).find((e) => e.name === 'Roof 1 Rear gable')!;
        expect(Math.max(...reopened.coordinates.map(outside))).toBeLessThan(0.005);
      });

      it('a room open at an end that is partly a gable: the wall to the loft stands only where the end is open, the gable on the rest', () => {
        // A main wing with a wing off each end (an address estimate), the east wing off part of the
        // main's east end, the rest of that end a gable. The room's east end runs along both.
        const ring: Array<[string, [number, number]]> = [['Ext 1 West', [-4.832, 2.868]], ['Ext 1 South', [-3.681, -3.781]], ['West S', [-1.95, -3.481]], ['South', [-1.6, -5.504]],
          ['Ext 2 South', [3.358, -4.646]], ['Ext 2 East', [7.458, -3.935]], ['Ext 2 North', [6.748, 0.165]], ['East', [2.648, -0.545]], ['North', [1.6, 5.505]], ['West N', [-3.358, 4.645]], ['Ext 1 North', [-3.102, 3.167]]];
        const walls = ring.map(([name, a], i) => wall(name, a, ring[(i + 1) % ring.length][1]));
        const p = { at: { x: 0, y: 0 }, edges: { 'Ext 1 West': 'gable', 'Ext 1 South': 'eaves', 'Ext 1 North': 'eaves', 'Ext 2 South': 'eaves', 'Ext 2 East': 'gable', 'Ext 2 North': 'eaves', North: 'eaves', 'West S': 'gable', 'West N': 'gable', South: 'eaves', East: 'gable' },
          kneeWallHeight: 2.61, maxCeilingHeight: 4.05, pitchChoice: 38.2, roomWalls: 'set-in', roomWidth: 3.67, roomWing: 'North' } as Partial<RoofParameters>;
        const { of } = room(walls, p);
        const gable = of('gable').find((g) => g.name === 'Roof 1 East gable')!;
        expect(gable).toBeDefined();
        // No wall to the loft lies along the gable: two walls in one place count its area twice.
        const [a, b] = gable.coordinates;
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        const off = (q: { x: number; y: number }) => Math.abs((b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x)) / len;
        const t = (q: { x: number; y: number }) => ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / len;
        const along = of('gable').filter((g) => g.name.startsWith('Roof 1 wall to the loft') && g.coordinates.every((q) => off(q) < 0.01))
          .filter((g) => Math.min(len, Math.max(...g.coordinates.map(t))) - Math.max(0, Math.min(...g.coordinates.map(t))) > 0.01);
        expect(along.map((g) => g.name)).toEqual([]);
      });

      it('a room over the long wing, its side on the line where the wing joins, draws no plane that crosses itself', () => {
        // The main wing 3.4 × 19.4; a wing 4 × 4 beside its south end, flush with that end. The room's
        // side line is the junction line: the cut there once left a repeated corner, or a ring that
        // ran along the junction and back.
        const ring: Array<[string, [number, number]]> = [['Main S', [-4, 0]], ['Main E', [3.4, 0]], ['Main N', [3.4, 19.4]], ['Main W', [0, 19.4]], ['Wing N', [0, 4]], ['Wing W', [-4, 4]]];
        for (const [deg, over] of [[0, 'Main N'], [37, 'Wing W']] as const) {
          const turn = ([x, y]: [number, number]): [number, number] => {
            const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
            return [Math.round((x * c - y * s) * 1000) / 1000, Math.round((x * s + y * c) * 1000) / 1000];
          };
          const [x, y] = turn([1.7, 10]);
          const store = createGeometryStore();
          store.getState().addElements(ring.map(([name, a], i) => ({ ...wall(name, turn(a), turn(ring[(i + 1) % ring.length][1])), id: undefined })) as never);
          const placed = drawRoofPart(store.getState(), { level: 0, at: { x, y }, use: 'room', kneeWallHeight: 1.56, maxCeilingHeight: 2.38, pitchChoice: 37.4, edges: { 'Main N': 'gable', 'Wing W': 'gable' }, roomWing: over } as RoofParameters);
          if ('problem' in placed) throw new Error(placed.problem);
          const planes = Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof' && e.coordinates.length >= 3);
          expect(planes.filter((e) => hasSelfIntersectingPolygonEdges(e.coordinates)).map((e) => e.name)).toEqual([]);
          expect(planes.filter((e) => e.coordinates.some((q, i) => { const r = e.coordinates[(i + 1) % e.coordinates.length]; return q.x === r.x && q.y === r.y; })).map((e) => e.name)).toEqual([]);
        }
      });

      describe('a plan at a bearing, its corners to the centimetre (walls not quite square)', () => {
        // Turned 23° and rounded to 1 cm, as a plan from a map or the address estimate is.
        const turn = ([x, y]: [number, number]): [number, number] => {
          const [c, s] = [Math.cos((23 * Math.PI) / 180), Math.sin((23 * Math.PI) / 180)];
          return [Math.round((x * c - y * s) * 100) / 100, Math.round((x * s + y * c) * 100) / 100];
        };
        const turned = (ring: Array<[string, [number, number]]>) => ring.map(([name, a], i) => wall(name, turn(a), turn(ring[(i + 1) % ring.length][1])));
        const atTurned = (q: [number, number]) => { const [x, y] = turn(q); return { x, y }; };
        // An L whose arms meet at a corner square: the main arm 10 × 4, the wing 4 × 6 off its west end.
        const cornerL = () => turned([['Front', [0, 0]], ['East', [10, 0]], ['Rear', [10, 4]], ['Wing E', [4, 4]], ['Wing N', [4, 10]], ['West', [0, 10]]]);
        // A T: the cross part 10 × 4; the stem 4 × 4 behind its middle.
        const t = () => turned([['Front', [0, 0]], ['East', [10, 0]], ['Rear E', [10, 4]], ['Stem E', [7, 4]], ['Stem N', [7, 8]], ['Stem W', [3, 8]], ['Rear W', [3, 4]], ['West', [0, 4]]]);
        it('a wall in line with a longer one names its edge on the turned L too', () => {
          // The wing's west wall split where a lower part would meet it, at 23°.
          const split = turned([['Front', [0, 0]], ['East', [10, 0]], ['Rear', [10, 4]], ['Wing E', [4, 4]], ['Wing N', [4, 10]], ['West a', [0, 10]], ['West b', [0, 3]]]);
          const outline = storeyOutline(split, 0, atTurned([2, 2]))!;
          expect(outlineWallName(outline, 'West b')).toBe('West a');
          const fit = fitRoofPart(outline, { level: 0, at: atTurned([2, 2]), use: 'loft' });
          if ('problem' in fit) throw new Error(fit.problem);
          const span = roomSpan(outline, fit, { roomWing: 'West b' });
          expect('problem' in span).toBe(false);
          expect(span).toEqual(roomSpan(outline, fit, { roomWing: 'West a' }));
        });

        const named = (walls: Element[], q: [number, number], junction?: number) => {
          const outline = storeyOutline(walls, 0, atTurned(q))!;
          const fit = fitRoofPart(outline, { level: 0, at: atTurned(q), use: 'loft', junction });
          if ('problem' in fit) throw new Error(fit.problem);
          const wings = roofWings(fit);
          return wings.map((w) => wingWall(outline, wings, w)).sort();
        };

        it('every part of the L and the T is a wing Room over can name', () => {
          expect(named(cornerL(), [6, 2])).toEqual(['East', 'Wing N']);
          expect(named(t(), [5, 2])).toEqual(['Stem N', 'West']);
          // The stem runs through (Junction 2), 8 m to the front: the arms are wings off its sides.
          expect(named(t(), [5, 2], 1)).toEqual(['East', 'Front', 'West']);
          // A Z is two parts, whichever way its junction runs.
          const z = () => turned([['A', [0, 0]], ['B', [6, 0]], ['C', [6, 4]], ['D', [10, 4]], ['E', [10, 8]], ['F', [4, 8]], ['G', [4, 4]], ['H', [0, 4]]]);
          expect(named(z(), [2, 2])).toEqual(['D', 'H']);
          expect(named(z(), [2, 2], 1)).toEqual(['D', 'H']);
          expect(named(z(), [2, 2], 2)).toEqual(['D', 'H']);
        });

        it('a room under the whole of a wide L with a gable on the main wing takes the main wing\'s width', () => {
          // The main wing 12 × 5, its west end a gable; a wing 6 wide and 3 deep at its east end, so its roof stands higher.
          const wide = () => turned([['Front', [0, 0]], ['East', [12, 0]], ['Wing N', [12, 8]], ['Wing W', [6, 8]], ['Rear', [6, 5]], ['West', [0, 5]]]);
          const p = { level: 0, at: atTurned([3, 2]), use: 'room', ...measures, edges: { West: 'gable' } } as RoofParameters;
          const outline = storeyOutline(wide(), 0, p.at)!;
          const fit = fitRoofPart(outline, p);
          if ('problem' in fit) throw new Error(fit.problem);
          const measured = roofRoom(outline, p, fit);
          if (!measured || 'problem' in measured) throw new Error(String(measured && measured.problem));
          expect([measured.w, measured.length].map((v) => Math.round(v * 10) / 10)).toEqual([5, 12]);
          // Its pitch comes from that width; the knee walls stand along every eaves wall.
          expect(Math.round(measured.pitch)).toBe(Math.round((Math.atan((2 * (2.1 - 1.1)) / 5) * 180) / Math.PI));
          const { of } = room(wide(), p);
          expect(of('knee').map((k) => Math.round(num(k, 'width'))).sort((a, b) => a - b)).toEqual([3, 6, 6, 8, 12]);
        });

        it('a room over the main part of the L runs its whole length: the corner square is the room\'s', () => {
          const { of, all } = room(cornerL(), { ...measures, at: atTurned([6, 2]), edges: { East: 'gable' }, roomWing: 'East' });
          // To the centimetre the plan is rounded to.
          expect(of('knee').map((k) => Math.round(num(k, 'width'))).sort((x, y) => x - y)).toEqual([4, 4, 6, 10]);
          expect(of('gable').map((g) => g.name)).toEqual(['Roof 1 East gable']);
          expect(roofPartSpaces(all())[0]!.floorArea).toBeCloseTo(40, 0);
          expect(of('loft').length).toBeGreaterThan(0);
        });

        it('a room over the wing of the L, and over each part of the T', () => {
          const wing = room(cornerL(), { ...measures, at: atTurned([6, 2]), edges: { 'Wing N': 'gable' }, roomWing: 'Wing N' });
          expect(wing.of('knee').map((k) => Math.round(num(k, 'width')))).toEqual([6, 6]);
          const stem = room(t(), { ...measures, at: atTurned([5, 2]), edges: { 'Stem N': 'gable' }, roomWing: 'Stem N' });
          expect(stem.of('knee').map((k) => Math.round(num(k, 'width')))).toEqual([4, 4]);
          expect(stem.of('gable').map((g) => g.name).sort()).toEqual(['Roof 1 Stem N gable', 'Roof 1 wall to the loft']);
          // The west and east ends name the same part.
          for (const name of ['West', 'East'] as const) {
            const cross = room(t(), { ...measures, at: atTurned([5, 2]), edges: { [name]: 'gable' }, roomWing: name });
            expect(cross.of('knee').map((k) => Math.round(num(k, 'width'))).sort((x, y) => x - y)).toEqual([3, 3, 4, 4, 10]);
            expect(cross.of('gable').map((g) => g.name)).toEqual([`Roof 1 ${name} gable`]);
          }
        });
      });

      it('a hipped L: the room under the wing stops short of the hip with walls to the loft', () => {
        const { of } = room(l(), { ...measures, roomWing: 'Wing N', roomLength: 2 });
        expect(of('knee').map((k) => num(k, 'width'))).toEqual([2, 2]);
        expect(of('gable').map((g) => g.name)).toEqual(['Roof 1 wall to the loft', 'Roof 1 wall to the loft 2']);
      });

      it('raises the storey walls under the room only: a wall under the room and the loft steps up under the room; the whole roof sits one floor zone up', () => {
        const expected = {
          walls: { Front: 2.5, East: [2.59, 'floor-zone', step(2.5, 0.625, 2.75)], 'Wing N': 2.75, 'Wing W': 2.75, Rear: 2.5, West: 2.5 },
          eaves: 2.75,
          knees: [2.75, 2.75],
        };
        // No floor drawn, one floor, and a floor under each part: the main part's is beside the room.
        for (const floors of [[], [ground('Floor', [[0, 0], [8, 0], [8, 8], [5, 8], [5, 5], [0, 5]])],
          [ground('Main floor', [[0, 0], [8, 0], [8, 5], [0, 5]]), ground('Wing floor', [[5, 5], [8, 5], [8, 8], [5, 8]])]]) {
          const store = zonedRoom([...l(), ...floors], { edges: { 'Wing N': 'gable' }, roomWing: 'Wing N' });
          expect(floorZoneShapes(store, ['Front', 'East', 'Wing N', 'Wing W', 'Rear', 'West'])).toEqual(expected);
        }
      });

      it('saves and opens with Room over', () => {
        const store = zonedRoom(l(), { edges: { 'Wing N': 'gable' }, roomWing: 'Wing N' });
        // The fixture's walls take their bearings on the first open; the second is the round trip.
        const first = createGeometryStore();
        first.getState().loadFromCSV(store.getState().generateCSV());
        const csv = first.getState().generateCSV();
        expect(csv).toContain('""roomWing"":""Wing N""');
        const opened = createGeometryStore();
        expect(opened.getState().loadFromCSV(csv).notices).toEqual([]);
        expect(opened.getState().generateCSV()).toBe(csv);
      });
    });

    it('a party and an external gable in one row do not differ', () => {
      const { members } = room(semi(), { edges: { East: 'gable' }, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 });
      const gableRow = hemieBundleParts(members()).find((part) => part.label === '2 gables')!;
      expect(gableRow.mixed).toBe(0);
    });

    it('measurements that do not fit are a problem, and draw nothing', () => {
      const outline = storeyOutline(detached(), 0, at)!;
      // No knee wall, and the slope reaches the floor short of the storey walls: the void would be flat.
      const p: RoofParameters = { level: 0, at, edges: gables, use: 'room', roomWalls: 'set-in', roomWidth: 2.8, maxCeilingHeight: 2.1, kneeWallHeight: 0 };
      const short = { problem: 'The slope from these measurements meets the floor between the room and the storey walls. Give a knee wall height above 0, or check the width.' };
      expect(fitRoofPart(outline, p)).toEqual(short);
      // Any knee wall above 0 slopes the void from the eaves to it: HEMIE takes any knee wall height.
      expect('problem' in fitRoofPart(outline, { ...p, kneeWallHeight: 0.05 })).toBe(false);
      expect('problem' in fitRoofPart(outline, { ...p, kneeWallHeight: 0.2 })).toBe(false);
      expect(fitRoofPart(outline, { ...p, kneeWallHeight: 2.5 })).toEqual({ problem: 'Make the max ceiling height more than the knee wall height.' });
    });
  });

  it('placing a roof selects it and leaves the active storey where the user was', () => {
    const store = createGeometryStore();
    store.getState().addElements([...semi(0), ...semi(1).map((e) => ({ ...e, name: `${e.name} F2` }) as Element)].map((e) => ({ ...e, id: undefined })) as never);
    store.getState().setCurrentFloorZ(1);
    const placed = drawRoofPart(store.getState(), { level: 1, at });
    if ('problem' in placed) throw new Error(placed.problem);
    const members = Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof').map((e) => e.id);
    // The roof sits on the storey above (z 2): selecting it the plain way makes that storey active.
    expect(store.getState().elementsById[placed.anchorId].coordinates[0].z).toBe(2);
    selectPlacedRoof(store, placed.anchorId);
    expect(store.getState().currentFloorZ).toBe(1);
    expect([...store.getState().selectedElementIds].sort()).toEqual([...members].sort());
  });

  describe('lowestStoreyPoint (where To add puts plant)', () => {
    const upper = semi(1);
    it('is on the lowest storey with walls, at the view centre when that is inside it', () => {
      expect(lowestStoreyPoint([...semi(0), ...upper], { x: 2, y: 2 })).toEqual({ x: 2, y: 2, z: 0 });
    });
    it('moves inside the outline when the view centre is outside the dwelling', () => {
      const p = lowestStoreyPoint(upper, { x: 30, y: -10 })!;
      expect(p.z).toBe(1);
      expect(p.x > 0 && p.x < 8 && p.y > 0 && p.y < 5).toBe(true);
    });
    it('skips a basement when a storey above ground has walls', () => {
      const basement = semi(-1).map((e) => ({ ...e, name: `${e.name} B` }) as Element);
      expect(lowestStoreyPoint([...basement, ...semi(0)], { x: 2, y: 2 })?.z).toBe(0);
      expect(lowestStoreyPoint(basement, { x: 2, y: 2 })?.z).toBe(-1);
    });
    it('has no point before any walls are drawn', () => {
      expect(lowestStoreyPoint([], { x: 0, y: 0 })).toBeNull();
    });
    it('is on the storey being viewed when it has walls, and on the lowest one when that storey is empty', () => {
      const p = lowestStoreyPoint([...semi(0), ...upper], { x: 30, y: -10 }, 1)!;
      expect(p.z).toBe(1);
      expect(p.x > 0 && p.x < 8 && p.y > 0 && p.y < 5).toBe(true);
      expect(lowestStoreyPoint([...semi(0), ...upper], { x: 2, y: 2 }, 2)).toEqual({ x: 2, y: 2, z: 0 });
    });
  });
});

describe('a wall under a fitted roof made a party wall', () => {
  type Turn = (p: { x: number; y: number }) => { x: number; y: number };
  const square: Turn = (p) => p;
  /** A plan turned to 33° and rounded to the centimetre, as a map or the address estimate draws it. */
  const bearing: Turn = ({ x, y }) => {
    const [c, s] = [Math.cos((33 * Math.PI) / 180), Math.sin((33 * Math.PI) / 180)];
    return { x: Math.round((x * c - y * s) * 100) / 100, y: Math.round((x * s + y * c) * 100) / 100 };
  };
  for (const [label, turn] of [['square', square], ['a plan at a bearing', bearing]] as const) {
    it(`fits the roof again in the shape picked, with the party end, a notice and one undo step (${label})`, () => {
      dismissUndoToast();
      const s = createGeometryStore();
      s.getState().addZone({ name: 'Zone 1', floorArea: 50, height: 2.5, volume: 125 });
      const zoneId = s.getState().zones[0]!.id;
      const line = (name: string, a: [number, number], b: [number, number]) => {
        const [p, q] = [turn({ x: a[0], y: a[1] }), turn({ x: b[0], y: b[1] })];
        return { ...wall(name, [p.x, p.y], [q.x, q.y]), id: undefined, zoneId };
      };
      // 5 × 10: the 5 m walls are the gable ends.
      s.getState().addElements([line('Wall (S)', [0, 0], [5, 0]), line('Wall (E)', [5, 0], [5, 10]), line('Wall (N)', [5, 10], [0, 10]), line('Wall (W)', [0, 10], [0, 0])] as never);
      const inside = turn({ x: 2.5, y: 5 });
      const elements = () => Object.values(s.getState().elementsById);
      const placed = drawRoofPart(s.getState(), { level: 0, at: inside } as RoofParameters);
      if ('problem' in placed) throw new Error(placed.problem);
      const anchor = () => elements().find((e) => roofParameters(e))!;
      // Shape: Gable ends, as the roof editor writes it.
      const picked = roofPartFit(elements(), roofParameters(anchor())!, s.getState());
      if (!('fit' in picked)) throw new Error(picked.problem);
      const gabled = drawRoofPart(s.getState(), { ...roofParameters(anchor())!, edges: shapeEdges(picked.outline, picked.fit, 'gable') }, anchor());
      if ('problem' in gabled) throw new Error(gabled.problem);
      expect(roofShape(picked.outline, roofParameters(anchor())!)).toBe('gable');
      const gableEdges = roofParameters(anchor())!.edges;
      s.getState().saveToHistory();
      dismissUndoToast();

      const east = elements().find((e) => e.name === 'Wall (E)')!;
      s.getState().updateElement(east.id, { type: 'BuildingElementPartyWall' } as never);
      const now = roofPartFit(elements(), roofParameters(anchor())!, s.getState());
      if (!('fit' in now)) throw new Error(now.problem);
      // Gable ends with the party end, not mono: the ridge runs off the party wall to the west wall.
      expect(roofShape(now.outline, roofParameters(anchor())!)).toBe('gable');
      expect(roofParameters(anchor())!.edges).toEqual(shapeEdges(now.outline, now.fit, 'gable'));
      expect(roofParameters(anchor())!.edges).toEqual({ 'Wall (S)': 'eaves', 'Wall (N)': 'eaves', 'Wall (W)': 'gable' });
      expect(roofRefitOffered(anchor(), elements())).toBe(false);
      expect(currentUndoToast()?.message).toBe('Wall (E) is now a party wall, so Vulcan fitted Roof 1 again: Gable ends, party gable.');
      // One undo takes both back.
      s.getState().undo();
      expect(elements().find((e) => e.name === 'Wall (E)')!.type).toBe('BuildingElementOpaque');
      expect(roofParameters(anchor())!.edges).toEqual(gableEdges);
    });

    it(`opens a model an earlier version saved with the gable edges from before the party wall: fitted again, with one notice line; saved again, no notice (${label})`, () => {
      const s = createGeometryStore();
      s.getState().addZone({ name: 'Zone 1', floorArea: 50, height: 2.5, volume: 125 });
      const zoneId = s.getState().zones[0]!.id;
      const line = (name: string, a: [number, number], b: [number, number]) => {
        const [p, q] = [turn({ x: a[0], y: a[1] }), turn({ x: b[0], y: b[1] })];
        return { ...wall(name, [p.x, p.y], [q.x, q.y]), id: undefined, zoneId };
      };
      s.getState().addElements([line('Wall (S)', [0, 0], [5, 0]), line('Wall (E)', [5, 0], [5, 10]), line('Wall (N)', [5, 10], [0, 10]), line('Wall (W)', [0, 10], [0, 0])] as never);
      const elements = (store = s) => Object.values(store.getState().elementsById);
      const anchor = (store = s) => elements(store).find((e) => roofParameters(e))!;
      const placed = drawRoofPart(s.getState(), { level: 0, at: turn({ x: 2.5, y: 5 }) } as RoofParameters);
      if ('problem' in placed) throw new Error(placed.problem);
      const picked = roofPartFit(elements(), roofParameters(anchor())!, s.getState());
      if (!('fit' in picked)) throw new Error(picked.problem);
      const gabled = drawRoofPart(s.getState(), { ...roofParameters(anchor())!, edges: shapeEdges(picked.outline, picked.fit, 'gable') }, anchor());
      if ('problem' in gabled) throw new Error(gabled.problem);
      // The earlier version made the wall a party wall and kept the roof's edges and planes as they were.
      const east = elements().find((e) => e.name === 'Wall (E)')!;
      s.getState().writeAs('derived', () => s.getState().updateElement(east.id, { type: 'BuildingElementPartyWall' } as never));
      expect(roofParameters(anchor())!.edges).toHaveProperty('Wall (E)');
      expect(roofRefitOffered(anchor(), elements())).toBe(true);

      const opened = createGeometryStore();
      const { notices, upgraded } = opened.getState().loadFromCSV(asOlderWriter(s.getState().generateCSV()));
      // The refit leaves the model unsaved, and the text the editor reads as saved or not is the model's.
      expect(upgraded).toBe(true);
      expect(opened.getState().getDocumentCsv()).toBe(opened.getState().generateCSV({ allowUnresolvedMigration: true }));
      const now = roofPartFit(elements(opened), roofParameters(anchor(opened))!, opened.getState());
      if (!('fit' in now)) throw new Error(now.problem);
      expect(roofParameters(anchor(opened))!.edges).toEqual({ 'Wall (S)': 'eaves', 'Wall (N)': 'eaves', 'Wall (W)': 'gable' });
      expect(roofShape(now.outline, roofParameters(anchor(opened))!)).toBe('gable');
      expect(roofRefitOffered(anchor(opened), elements(opened))).toBe(false);
      // One line for the roof (the test's walls, saved with no orientation, take theirs too).
      const text = notices.join('\n');
      expect(text.match(/Roof 1/g)).toHaveLength(1);
      expect(text).toContain('Vulcan fitted Roof 1 again: Gable ends, party gable. An earlier version did not fit it again when Wall (E) became a party wall.');
      // Saved now and opened again: no notice.
      expect(createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV()).notices).toEqual([]);
    });
  }

  it('a roof saved with edges from before its wall was made a party wall that the open cannot fit again keeps its planes, and the notice says why', () => {
    const s = createGeometryStore();
    s.getState().addZone({ name: 'Zone 1', floorArea: 50, height: 2.5, volume: 125 });
    const zoneId = s.getState().zones[0]!.id;
    s.getState().addElements([wall('Wall (S)', [0, 0], [5, 0]), wall('Wall (E)', [5, 0], [5, 10]), wall('Wall (N)', [5, 10], [0, 10]), wall('Wall (W)', [0, 10], [0, 0])].map((e) => ({ ...e, id: undefined, zoneId })) as never);
    const elements = () => Object.values(s.getState().elementsById);
    const anchor = () => elements().find((e) => roofParameters(e))!;
    const placed = drawRoofPart(s.getState(), { level: 0, at: { x: 2.5, y: 5 } } as RoofParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    const picked = roofPartFit(elements(), roofParameters(anchor())!, s.getState());
    if (!('fit' in picked)) throw new Error(picked.problem);
    const gabled = drawRoofPart(s.getState(), { ...roofParameters(anchor())!, edges: shapeEdges(picked.outline, picked.fit, 'gable') }, anchor());
    if ('problem' in gabled) throw new Error(gabled.problem);
    s.getState().writeAs('derived', () => s.getState().updateElement(elements().find((e) => e.name === 'Wall (E)')!.id, { type: 'BuildingElementPartyWall' } as never));
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = { ...s.getState(), updateElementsBulk: () => { throw new TypeError('boom'); } };
    const out = redrawOnly(broken as never, 'staleRoofEdgeKindsOnOpen');
    quiet.mockRestore();
    expect(out.problems).toEqual(['Vulcan could not fit Roof 1 again after Wall (E) became a party wall. The roof keeps its saved planes. An error in Vulcan stopped the draw. Select the part, then change one of its measurements to draw it again.']);
  });

  it('a roof saved with edges from before its wall was made a party wall offers Refit, and Refit keeps its shape', () => {
    const walls = [wall('S', [0, 0], [5, 0]), wall('E', [5, 0], [5, 10], 0, 'BuildingElementPartyWall'), wall('N', [5, 10], [0, 10]), wall('W', [0, 10], [0, 0])];
    const outline = storeyOutline(walls, 0, { x: 2.5, y: 5 })!;
    // Written as Gable ends while the east wall was free: its 10 m edge named as eaves.
    const p = { level: 0, at: { x: 2.5, y: 5 }, outline: outline.edges.map((e) => e.a), eaves: outline.eaves, edges: { S: 'gable', E: 'eaves', N: 'gable', W: 'eaves' } } as RoofParameters;
    const anchor = { id: 'r', name: 'Roof 1', type: 'BuildingElementOpaque', coordinates: [], extra_json: { hemie_bundle: { bundle_id: 'b', kind: 'roof', role: 'roof', bundle_name: 'Roof 1', parameters: p } } } as unknown as Element;
    expect(roofRefitOffered(anchor, walls)).toBe(true);
    expect(edgesAfterKindChange(outline, p, null)).toEqual({ S: 'eaves', N: 'eaves', W: 'gable' });
  });

  // A redraw after a wall's kind changes keeps the shape as drawn: the same eaves, so the same high side.
  const drawnWith = (walls: Array<[string, [number, number], [number, number]]>, edges: NonNullable<RoofParameters['edges']>) => {
    dismissUndoToast();
    const s = createGeometryStore();
    s.getState().addZone({ name: 'Zone 1', floorArea: 50, height: 2.5, volume: 125 });
    const zoneId = s.getState().zones[0]!.id;
    s.getState().addElements(walls.map(([name, a, b]) => ({ ...wall(name, a, b), id: undefined, zoneId })) as never);
    const elements = () => Object.values(s.getState().elementsById);
    const placed = drawRoofPart(s.getState(), { level: 0, at: { x: 1, y: 1 } } as RoofParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    const anchor = () => elements().find((e) => roofParameters(e))!;
    const drawn = drawRoofPart(s.getState(), { ...roofParameters(anchor())!, edges }, anchor());
    if ('problem' in drawn) throw new Error(drawn.problem);
    const planes = () => elements().filter((e) => getHemieBundle(e)?.role.startsWith('slope:')).map((e) => `${(e as BuildingElementOpaque).orientation360} ${(e as BuildingElementOpaque).pitch}`).sort();
    const party = (name: string) => s.getState().updateElement(elements().find((e) => e.name === name)!.id, { type: 'BuildingElementPartyWall' } as never);
    const ordinary = (name: string) => s.getState().updateElement(elements().find((e) => e.name === name)!.id, { type: 'BuildingElementOpaque' } as never);
    return { anchor, planes, party, ordinary };
  };

  it.each(['N', 'S'])('a lean-to low on %s keeps its high side when an end wall is made a party wall', (low) => {
    const box: Array<[string, [number, number], [number, number]]> = [['S', [0, 0], [4, 0]], ['E', [4, 0], [4, 3]], ['N', [4, 3], [0, 3]], ['W', [0, 3], [0, 0]]];
    const { anchor, planes, party } = drawnWith(box, { N: low === 'N' ? 'eaves' : 'gable', S: low === 'S' ? 'eaves' : 'gable', E: 'gable', W: 'gable' });
    const was = planes();
    party('E');
    expect(roofParameters(anchor())!.edges?.[low]).toBe('eaves');
    expect(planes()).toEqual(was);
    expect(currentUndoToast()?.message).toBe('E is now a party wall, so Vulcan fitted Roof 1 again: Mono, party gable.');
  });

  it('a lean-to with a step in its eaves stays one slope at its pitch when an end wall is made a party wall', () => {
    const stepped: Array<[string, [number, number], [number, number]]> = [['S', [0, 0], [4, 0]], ['E', [4, 0], [4, 3]], ['N1', [4, 3], [2.8, 3]], ['St', [2.8, 3], [2.8, 3.34]], ['N2', [2.8, 3.34], [0, 3.34]], ['W', [0, 3.34], [0, 0]]];
    const { anchor, planes, party } = drawnWith(stepped, { S: 'gable', E: 'gable', N1: 'eaves', St: 'gable', N2: 'eaves', W: 'gable' });
    const was = planes();
    party('W');
    expect(roofParameters(anchor())!.edges).toMatchObject({ S: 'gable', E: 'gable', N1: 'eaves', St: 'gable', N2: 'eaves' });
    expect(planes()).toEqual(was);
    expect(currentUndoToast()?.message).toBe('W is now a party wall, so Vulcan fitted Roof 1 again: Mono, party gable.');
  });

  it.each([
    ['hipped', { N: 'eaves', S: 'eaves', E: 'eaves', W: 'eaves' }],
    ['gable ends', { N: 'eaves', S: 'eaves', E: 'gable', W: 'gable' }],
    ['half-hips', { N: 'eaves', S: 'eaves', E: 'half-hip', W: 'half-hip' }],
  ] as const)('a %s roof keeps its other edges when an end wall is made a party wall', (_, edges) => {
    const box: Array<[string, [number, number], [number, number]]> = [['S', [0, 0], [6, 0]], ['E', [6, 0], [6, 4]], ['N', [6, 4], [0, 4]], ['W', [0, 4], [0, 0]]];
    const { anchor, party } = drawnWith(box, { ...edges });
    party('E');
    const { E: _e, ...rest } = edges;
    expect(roofParameters(anchor())!.edges).toMatchObject(rest);
  });

  it('a lean-to whose eaves wall is made a party wall, then an ordinary wall again, is fitted as it was drawn', () => {
    const box: Array<[string, [number, number], [number, number]]> = [['S', [0, 0], [4, 0]], ['E', [4, 0], [4, 3]], ['N', [4, 3], [0, 3]], ['W', [0, 3], [0, 0]]];
    const { anchor, planes, party, ordinary } = drawnWith(box, { N: 'eaves', S: 'gable', E: 'gable', W: 'gable' });
    const was = planes();
    party('N');
    ordinary('N');
    expect(currentUndoToast()?.message).toBe('N is not a party wall now, so Vulcan fitted Roof 1 again: Mono.');
    expect(roofParameters(anchor())!.edges).toMatchObject({ N: 'eaves', S: 'gable', E: 'gable', W: 'gable' });
    expect(planes()).toEqual(was);
  });

  it.each([['N', { N: 'eaves', S: 'gable', E: 'gable', W: 'gable' }], ['E', { N: 'eaves', S: 'gable', E: 'gable', W: 'gable' }], ['N', { N: 'eaves', S: 'eaves', E: 'gable', W: 'gable' }]] as const)('a roof whose %s wall is made a party wall, then an ordinary wall again, is fitted as it was drawn: %j', (wall, edges) => {
    const box: Array<[string, [number, number], [number, number]]> = [['S', [0, 0], [6, 0]], ['E', [6, 0], [6, 4]], ['N', [6, 4], [0, 4]], ['W', [0, 4], [0, 0]]];
    const { anchor, planes, party, ordinary } = drawnWith(box, { ...edges });
    const was = planes();
    party(wall);
    ordinary(wall);
    expect(roofParameters(anchor())!.edges).toMatchObject(edges);
    expect(planes()).toEqual(was);
  });

  it('a wall\'s new name or U-value changes no edge kind; a new type, a move or a delete does', () => {
    const before = { e: { ...wall('E', [5, 0], [5, 10], 1), id: 'e' } as Element };
    const after = (patch: Partial<Element>) => ({ e: { ...before.e, ...patch } as Element });
    expect([...wallStoreysChanged(before, after({ name: 'East' }))]).toEqual([]);
    expect([...wallStoreysChanged(before, after({ u_value: 0.2 } as never))]).toEqual([]);
    expect([...wallStoreysChanged(before, after({ type: 'BuildingElementPartyWall' }))]).toEqual([1, 0]);
    expect([...wallStoreysChanged(before, after({ coordinates: [{ x: 6, y: 0, z: 1 }, { x: 6, y: 10, z: 1 }] }))]).toEqual([1, 0]);
    expect([...wallStoreysChanged(before, {})]).toEqual([1, 0]);
    // A wall tilted out of the vertical leaves the storey outline.
    expect([...wallStoreysChanged(before, after({ pitch: 45 } as never))]).toEqual([1, 0]);
  });
});

describe('a room in the roof over an extension open to the house', () => {
  it('names the knee wall on the open edge by its place, as its slope is named', () => {
    // A bungalow 8 × 5 m, walls 2.5 m, open on its rear east to an extension 4 × 3 m, walls 2 m.
    let k = 0;
    const at = (name: string, a: [number, number], b: [number, number], height: number, type = 'BuildingElementOpaque') => ({
      id: `b${(k += 1)}`, name, type, zoneId: 'z', parent_element: null, pitch: 90, width: Math.hypot(b[0] - a[0], b[1] - a[1]), height, area: 1, base_height: 0,
      coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
    }) as unknown as Element;
    const floor = (name: string, ring: number[][]) => ({
      id: `b${(k += 1)}`, name, type: 'BuildingElementGround', zoneId: 'z', floor_type: 'Slab_no_edge_insulation', pitch: 180, area: 1, perimeter: 1,
      coordinates: ring.map(([x, y]) => ({ x, y, z: 0 })),
    }) as unknown as Element;
    const store = createGeometryStore();
    store.getState().addZone({ name: 'Z', floorArea: 52, height: 2.5, volume: 1 } as never);
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([
      at('Front', [0, 0], [8, 0], 2.5), at('East', [8, 0], [8, 5], 2.5), at('Rear west', [4, 5], [0, 5], 2.5), at('Party', [0, 5], [0, 0], 2.5, 'BuildingElementPartyWall'),
      at('Ext east', [8, 5], [8, 8], 2), at('Ext rear', [8, 8], [4, 8], 2), at('Ext west', [4, 8], [4, 5], 2),
      floor('House floor', [[0, 0], [8, 0], [8, 5], [0, 5]]), floor('Ext floor', [[4, 5], [8, 5], [8, 8], [4, 8]]),
    ].map((e) => ({ ...e, id: undefined, zoneId })) as never);
    const drawn = drawRoofPart(store.getState(), { level: 0, at: { x: 6, y: 6.5 }, use: 'room', maxCeilingHeight: 2.1, kneeWallHeight: 1 } as RoofParameters);
    if ('problem' in drawn) throw new Error(drawn.problem);
    const knees = Object.values(store.getState().elementsById).filter((e) => getHemieBundle(e)?.role.startsWith('knee')).map((e) => e.name).sort();
    expect(knees).toEqual(['Roof 1 Ext east knee wall', 'Roof 1 Ext rear knee wall', 'Roof 1 Ext west knee wall', 'Roof 1 edge 1 knee wall']);
  });
});

describe('a wall under 0.3 m in a storey outline', () => {
  type XY = [number, number];
  /** An 8 × 6.6 house with a part 3 m wide turned `deg` on its rear: the part's west wall, Part B, is 0.269 m long. */
  const turnedPart = (deg: number): Array<[string, XY]> => {
    const r = (deg * Math.PI) / 180;
    const q: XY = [2.04, 6.6];
    const p1: XY = [q[0] - 0.269 * Math.sin(r), q[1] + 0.269 * Math.cos(r)];
    const p2: XY = [p1[0] + 3 * Math.cos(r), p1[1] + 3 * Math.sin(r)];
    const p3: XY = [p2[0] + (p2[1] - 6.6) * Math.tan(r), 6.6];
    return [['Front', [0, 0]], ['East', [8, 0]], ['Rear', [8, 6.6]], ['Part A', p3], ['End', p2], ['Part B', p1], ['Rear W', q], ['West', [0, 6.6]]];
  };
  const wallsOf = (plan: Array<[string, XY]>) => plan.map(([name, a], i) => wall(name, a, plan[(i + 1) % plan.length]![1]));
  const AT = { x: 4, y: 3 };
  const roofed = (walls: Element[], edges?: RoofParameters['edges']) => {
    const store = createGeometryStore();
    store.getState().addZone({ name: 'Zone 1', floorArea: 60, height: 2.5, volume: 150 });
    const zoneId = store.getState().zones[0].id;
    store.getState().addElements(walls.map((e) => ({ ...e, id: undefined, zoneId })) as never);
    const placed = drawRoofPart(store.getState(), { level: 0, at: AT, ...(edges ? { edges } : {}) } as RoofParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    return store;
  };
  /** The roof's height above its eaves (2.5 m) at `q`, on the slope over it, as the 3D view draws it. */
  const heightAt = (store: ReturnType<typeof createGeometryStore>, q: { x: number; y: number }) => {
    const slope = Object.values(store.getState().elementsById).find((e) => getHemieBundle(e)?.kind === 'roof' && e.coordinates.length >= 3
      && (e as { pitch?: number }).pitch! > 0 && (e as { pitch?: number }).pitch! < 90 && isPointInPolygon2D(q, e.coordinates))!;
    return roofTopElevationAtPlanM(slope as BuildingElementOpaque, q.x, q.y, undefined, 0)! - 2.5;
  };
  const edgeWalls = (walls: Element[]) => storeyOutline(walls, 0, AT)!.edges.map((e) => e.wall);

  it('keeps a short wall whose neighbours meet 0.3 m or more off it: the roof stays on the walls, at each bearing of the part, a gable end too', () => {
    for (const deg of [10, 30, 45]) for (const edges of [undefined, { End: 'gable' } as const]) {
      const walls = wallsOf(turnedPart(deg));
      expect([deg, edges, edgeWalls(walls)]).toEqual([deg, edges, ['Front', 'East', 'Rear', 'Part A', 'End', 'Part B', 'Rear W', 'West']]);
      // 0.15 m in from the rear wall, under the house's rear slope at 45°.
      expect([deg, edges, heightAt(roofed(walls, edges), { x: 2.2, y: 6.45 })]).toEqual([deg, edges, expect.closeTo(0.15, 2)]);
    }
  });

  /** The rows that say a roof reaches past its walls, on every element, as the editor shows them. */
  const pastWalls = (store: ReturnType<typeof createGeometryStore>) => Object.values(store.getState().elementsById)
    .flatMap((e) => (({ issues, warnings }) => [...issues, ...warnings])(store.getState().validateElement(e)).map((i) => i.message))
    .filter((m) => /extends past the walls/.test(m));
  // A bay of five walls 0.25 m long, each turned 30° from the one before, on the front of an 8 × 6 house.
  const facets: XY[] = [[3, 0], [3.125, -0.2165], [3.3415, -0.3415], [3.5915, -0.3415], [3.808, -0.2165], [3.933, 0]];
  const outsideCorners: Array<[string, Array<[string, XY]>]> = [
    // The house's corner is 0.141 m outside the splay: the walls beside it meet past the walls.
    ['a splay 0.2 m each way', [['Front', [0, 0]], ['East', [8, 0]], ['Rear', [8, 6]], ['Splay', [0.2, 6]], ['West', [0, 5.8]]]],
    ['a chamfer 0.18 m each way', [['Front', [0, 0]], ['East', [8, 0]], ['Rear', [8, 6]], ['Chamfer', [0.18, 6]], ['West', [0, 5.82]]]],
    ['a faceted bay', [['Front', [0, 0]], ...facets.map((q, i): [string, XY] => [`Bay ${i + 1}`, q]).slice(0, 5), ['Front 2', facets[5]!], ['East', [8, 0]], ['Rear', [8, 6]], ['West', [0, 6]]]],
  ];
  for (const [name, plan] of outsideCorners) {
    it(`${name}: the outline keeps to the walls, and a fresh fit has no row that the roof reaches past them`, () => {
      const walls = wallsOf(plan);
      const outline = storeyOutline(walls, 0, AT)!;
      const ring = plan.map(([, q]) => ({ x: q[0], y: q[1] }));
      expect(outline.edges.every((e) => isPointInPolygon2D(e.a, ring) || distToRing(e.a, ring) <= 0.05)).toBe(true);
      expect(pastWalls(roofed(walls))).toEqual([]);
    });
  }

  it('a V notch 0.2 m wide and deep in the front wall: its corners are on the walls, but an edge across its mouth is not, so both its walls stay', () => {
    // Merged, T1 would go into the corner (3.2, 0), on the walls; the new edge (3, 0)→(3.2, 0) runs 0.089 m off T1 at (3.1, 0).
    const plan: Array<[string, XY]> = [['Front', [0, 0]], ['T1', [3, 0]], ['T2', [3.1, 0.2]], ['Front 2', [3.2, 0]], ['East', [8, 0]], ['Rear', [8, 6]], ['West', [0, 6]]];
    expect(edgeWalls(wallsOf(plan))).toEqual(['Front', 'T1', 'T2', 'Front 2', 'East', 'Rear', 'West']);
  });

  it('a short wall between walls a few degrees apart: a step stays where either wall\'s line runs past the walls; at 12° the corner they meet at, on the walls, takes it', () => {
    // 5°: under the 5.7° at which two edges meet, a step between parallel walls. On Front's line the East corner is 0.35 m
    // past the walls, on Front 2's the West corner 0.35 m, so the step stays.
    const five: Array<[string, XY]> = [['Front', [0, 0]], ['Jog', [5, 0]], ['Front 2', [5.1, 0.1]], ['East', [8, 0.1 + 2.9 * Math.tan((5 * Math.PI) / 180)]], ['Rear', [8, 6]], ['West', [0, 6]]];
    expect(edgeWalls(wallsOf(five))).toContain('Jog');
    expect(pastWalls(roofed(wallsOf(five)))).toEqual([]);
    // 12°: Front 2 from (5.03, 0.05) meets Front's line at x = 5.03 - 0.05 / tan 12° = 4.795, on Front, 0.205 m and 0.24 m from the step's ends.
    const twelve: Array<[string, XY]> = [['Front', [0, 0]], ['Jog', [5, 0]], ['Front 2', [5.03, 0.05]], ['East', [8, 0.05 + 2.97 * Math.tan((12 * Math.PI) / 180)]], ['Rear', [8, 6]], ['West', [0, 6]]];
    const outline = storeyOutline(wallsOf(twelve), 0, AT)!;
    expect(outline.edges.map((e) => e.wall)).not.toContain('Jog');
    expect(outline.edges.find((e) => e.wall === 'Front 2')!.a.x).toBeCloseTo(4.795, 2);
  });

  it('a roof an earlier version drew across that wall opens fitted again on the walls, with a notice; the edge types stay', () => {
    const walls = wallsOf(turnedPart(30));
    const store = createGeometryStore();
    store.getState().addZone({ name: 'Zone 1', floorArea: 60, height: 2.5, volume: 150 });
    const zoneId = store.getState().zones[0].id;
    store.getState().addElements(walls.map((e) => ({ ...e, id: undefined, zoneId })) as never);
    const drawn = __drawByRuleForTests({ corner: true }, () => store.getState().writeAs('derived', () => drawRoofPart(store.getState(), { level: 0, at: AT, edges: { West: 'gable' } } as RoofParameters)));
    if ('problem' in drawn) throw new Error(drawn.problem);
    expect(heightAt(store, { x: 2.2, y: 6.45 })).toBeGreaterThan(0.3);
    const saved = withWriterRow(store.getState().generateCSV(), OPEN_FIXES.shortWallCornerRoofsOnOpen.fixedInWriter - 1);
    const reopened = createGeometryStore();
    const { notices } = reopened.getState().loadFromCSV(saved);
    expect(notices.join('\n')).toContain('Vulcan fitted Roof 1 again: an earlier version drew the roof across a wall shorter than 0.3 m and moved a corner of the roof away from the walls. The area of its slopes changed from 56.28 m² to 56.21 m².');
    expect(heightAt(reopened, { x: 2.2, y: 6.45 })).toBeCloseTo(0.15, 2);
    const anchor = Object.values(reopened.getState().elementsById).find((e) => roofParameters(e))!;
    expect(roofParameters(anchor)!.edges).toEqual({ West: 'gable' });
    // Saved now, it opens with no notice.
    expect(createGeometryStore().getState().loadFromCSV(reopened.getState().generateCSV()).notices.join('\n')).not.toContain('Roof 1');
  });

  // A step under 0.3 m between parallel walls goes onto one wall's line (`simplify`): never one outside the other wall,
  // where the roof would reach past it, a 0.3 m step kept whatever the rounding of its corners.
  /** An 8 × 6 house whose front steps `step` m in at x = 3 (`at` 'front', Front b the longer), or whose east wall steps from x = 6.6 to 6.3 at y = 4 (East a the longer). */
  const stepIn = (step: number, at: 'front' | 'east'): Array<[string, XY]> => (at === 'front'
    ? [['Front a', [0, 0]], ['Step', [3, 0]], ['Front b', [3, -step]], ['East', [8, -step]], ['Rear', [8, 6]], ['West', [0, 6]]]
    : [['Front', [0, 0]], ['East a', [6.6, 0]], ['Step', [6.6, 4]], ['East b', [6.6 - step, 4]], ['Rear', [6.6 - step, 6]], ['West', [0, 6]]]);

  it('a step under 0.3 m whose longer wall is outside the shorter: the roof keeps to the walls', () => {
    for (const [step, at] of [[0.25, 'front'], [0.25, 'east'], [0.1, 'east']] as const) {
      const walls = wallsOf(stepIn(step, at));
      // Front b's line, 5 m of the 8, is 0.25 m out from Front a; East a's, 4 m of the 6, 0.25 m out from East b.
      expect([step, at, edgeWalls(walls).includes('Step'), pastWalls(roofed(walls))]).toEqual([step, at, false, []]);
    }
  });

  it('a step of 0.3 m is kept, though its corners give 0.29999 m', () => {
    // 6.6 - 6.3 is 0.2999999999999998 in floating point.
    const walls = wallsOf(stepIn(0.3, 'east'));
    expect([edgeWalls(walls).includes('Step'), pastWalls(roofed(walls))]).toEqual([true, []]);
  });

  it('a roof an earlier version drew past the walls at a step opens fitted again on the walls, with a notice; the edge types stay', () => {
    const walls = wallsOf(stepIn(0.25, 'east'));
    const store = createGeometryStore();
    store.getState().addZone({ name: 'Zone 1', floorArea: 60, height: 2.5, volume: 150 });
    const zoneId = store.getState().zones[0].id;
    store.getState().addElements(walls.map((e) => ({ ...e, id: undefined, zoneId })) as never);
    const drawn = __drawByRuleForTests({ jog: true }, () => store.getState().writeAs('derived', () => drawRoofPart(store.getState(), { level: 0, at: AT, edges: { West: 'gable' } } as RoofParameters)));
    if ('problem' in drawn) throw new Error(drawn.problem);
    // Its east slope and rear slope reach 0.25 m past East b (the row is the roof's Refit row: its outline moved).
    const elementsById = store.getState().elementsById;
    expect(Object.values(elementsById).filter((e) => getHemieBundle(e)?.kind === 'roof' && roofExtendsPastWalls(e, elementsById)).map((e) => e.name)).toEqual(['Roof 1 East a slope', 'Roof 1 Rear slope']);
    const saved = withWriterRow(store.getState().generateCSV(), OPEN_FIXES.jogPastWallsRoofsOnOpen.fixedInWriter - 1);
    const reopened = createGeometryStore();
    const { notices } = reopened.getState().loadFromCSV(saved);
    expect(notices.join('\n')).toContain('Vulcan fitted Roof 1 again: an earlier version drew the roof past a wall at a step under 0.3 m, or across a wall 0.3 m long.');
    expect(pastWalls(reopened)).toEqual([]);
    const anchor = Object.values(reopened.getState().elementsById).find((e) => roofParameters(e))!;
    expect(roofParameters(anchor)!.edges).toEqual({ West: 'gable' });
    // Saved now, it opens with no notice.
    expect(createGeometryStore().getState().loadFromCSV(reopened.getState().generateCSV()).notices.join('\n')).not.toContain('Roof 1');
  });
});
