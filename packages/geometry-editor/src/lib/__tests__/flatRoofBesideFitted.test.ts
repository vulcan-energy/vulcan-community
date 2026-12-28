// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// A flat roof drawn over an extension as tall as the house stays: a fitted roof on the storey covers
// the rest (`storeyOutline`, `flatRoofsOver`), whichever is drawn first.
import { afterEach, describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import { getHemieBundle } from '../hemieBundles';
import { drawRoofPart, flatRoofsOver, handDrawnRoofOver, roofOutlineChanged, roofParameters, roofRefitOffered, roofToolBadge, roofToolHover, roofToolTarget, type RoofParameters, type RoofToolTarget } from '../roofPart';
import { storeyOutline } from './drawnOutline';
import { isPointInPolygon2D } from '../pointInPolygon';
import { createGeometryStore } from '../../stores/geometryStore';
import { currentUndoToast, dismissUndoToast } from '../undoToast';
import { asOlderWriter } from './olderWriter';
import { registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();
afterEach(() => dismissUndoToast());

type Turn = (p: { x: number; y: number }) => { x: number; y: number };
const square: Turn = (p) => p;
/** A plan turned to 33° and rounded to the centimetre, as a map or the address estimate draws it. */
const bearing: Turn = ({ x, y }) => {
  const [c, s] = [Math.cos((33 * Math.PI) / 180), Math.sin((33 * Math.PI) / 180)];
  return { x: Math.round((x * c - y * s) * 100) / 100, y: Math.round((x * s + y * c) * 100) / 100 };
};

let n = 0;
const wall = (turn: Turn, name: string, a: [number, number], b: [number, number], type = 'BuildingElementOpaque') => {
  const [p, q] = [turn({ x: a[0], y: a[1] }), turn({ x: b[0], y: b[1] })];
  return {
    id: `w${(n += 1)}`, name, type, zoneId: 'z', parent_element: null,
    coordinates: [{ ...p, z: 0 }, { ...q, z: 0 }],
    width: Math.hypot(q.x - p.x, q.y - p.y), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 0,
  } as unknown as Element;
};

/** A semi 8 × 5, its party wall on the west, and a one-storey extension 4 × 3 on its rear, open to it. */
const house = (turn: Turn = square): Element[] => [
  wall(turn, 'Front', [0, 0], [8, 0]),
  wall(turn, 'East', [8, 0], [8, 8]),
  wall(turn, 'Extension rear', [8, 8], [4, 8]),
  wall(turn, 'Extension side', [4, 8], [4, 5]),
  wall(turn, 'Rear', [4, 5], [0, 5]),
  wall(turn, 'Party', [0, 5], [0, 0], 'BuildingElementPartyWall'),
];
/** The extension's flat roof, drawn as a flat roof is: a plane on the roof level, pitch 0. */
const flatRoof = (turn: Turn = square) => ({
  id: 'flat', name: 'Extension Flat Roof', type: 'BuildingElementOpaque', zoneId: 'z', parent_element: null,
  pitch: 0, orientation360: 0, base_height: 2.5, width: 4, height: 3, area: 12,
  coordinates: [[4, 5], [8, 5], [8, 8], [4, 8]].map(([x, y]) => ({ ...turn({ x, y }), z: 1 })),
}) as unknown as Element;

const planArea = (ring: Array<{ x: number; y: number }>) => Math.abs(ring.reduce((s, p, i) => {
  const q = ring[(i + 1) % ring.length]!;
  return s + p.x * q.y - q.x * p.y;
}, 0)) / 2;
/** The plan area the fitted roof's slopes cover. */
const roofPlan = (elements: Element[]) => elements
  .filter((e) => getHemieBundle(e)?.kind === 'roof' && e.type === 'BuildingElementOpaque' && (e.coordinates?.length ?? 0) >= 3 && ((e as { pitch?: number }).pitch ?? 0) < 90)
  .reduce((s, e) => s + planArea(e.coordinates), 0);

const inMain = { x: 2, y: 2.5 };
const inExtension = { x: 6, y: 6.5 };

describe('a flat roof beside a fitted roof', () => {
  for (const [label, turn] of [['square', square], ['a plan at a bearing', bearing]] as const) {
    it(`the fit leaves out each flat roof, and the Roof tool offers to replace only the one under its click (${label})`, () => {
      const all = [...house(turn), flatRoof(turn)];
      const outline = storeyOutline(all, 0, turn(inMain))!;
      expect(planArea(outline.edges.map((e) => e.a))).toBeCloseTo(40, 0);
      expect(handDrawnRoofOver(all, outline, 0)).toEqual([]);
      expect(storeyOutline(all, 0, turn(inExtension))).toBeNull();
      // The Roof tool's click over the flat roof leaves that one in (`GeometryCanvas`): the whole
      // storey, and the offer replaces the flat roof, as before.
      const under = flatRoofsOver(all, 0).filter((f) => isPointInPolygon2D(turn(inExtension), f.coordinates));
      const over = storeyOutline(all.filter((e) => !under.includes(e)), 0, turn(inExtension))!;
      expect(planArea(over.edges.map((e) => e.a))).toBeCloseTo(52, 0);
      expect(handDrawnRoofOver(all, over, 0).map((e) => e.name)).toEqual(['Extension Flat Roof']);
    });
  }

  it('a flat roof over part of the extension cuts only what it covers', () => {
    const half = { ...flatRoof(), coordinates: [[4, 6.5], [8, 6.5], [8, 8], [4, 8]].map(([x, y]) => ({ x, y, z: 1 })) } as unknown as Element;
    const outline = storeyOutline([...house(), half], 0, inMain)!;
    expect(planArea(outline.edges.map((e) => e.a))).toBeCloseTo(46, 1);
  });

  it('an edge along the flat roof with no wall under it takes the flat roof\'s name, and its type can be set', () => {
    // The extension runs the whole rear, open to the house: no wall on the line between them.
    const t = square;
    const across = [
      wall(t, 'Front', [0, 0], [8, 0]),
      wall(t, 'East', [8, 0], [8, 8]),
      wall(t, 'Extension rear', [8, 8], [0, 8]),
      wall(t, 'Party', [0, 8], [0, 0], 'BuildingElementPartyWall'),
      { ...flatRoof(), coordinates: [[0, 5], [8, 5], [8, 8], [0, 8]].map(([x, y]) => ({ x, y, z: 1 })) } as unknown as Element,
    ];
    const outline = storeyOutline(across, 0, inMain)!;
    expect(outline.edges.map((e) => [e.wall, e.fixed])).toEqual([['Front', null], ['East', null], ['Extension Flat Roof', null], ['Party', 'party']]);
    const s = createGeometryStore();
    s.getState().addElements(across.map((e) => ({ ...e, id: undefined })) as never);
    // Eaves on the flat roof's side: a hipped roof of three slopes (the party wall is a gable);
    // a gable there: two slopes, the ridge running from the party wall to the flat roof.
    for (const [type, slopes] of [['eaves', 3], ['gable', 2]] as const) {
      const placed = drawRoofPart(s.getState(), { level: 0, at: inMain, edges: { 'Extension Flat Roof': type } } as RoofParameters,
        Object.values(s.getState().elementsById).find((e) => roofParameters(e)));
      if ('problem' in placed) throw new Error(placed.problem);
      const all = Object.values(s.getState().elementsById);
      expect(roofPlan(all)).toBeCloseTo(40, 0);
      expect(all.filter((e) => getHemieBundle(e)?.kind === 'roof' && ((e as { pitch?: number }).pitch ?? 0) > 0 && ((e as { pitch?: number }).pitch ?? 0) < 90)).toHaveLength(slopes);
    }
  });

  const store = () => {
    const s = createGeometryStore();
    s.getState().addZone({ name: 'Zone 1', floorArea: 52, height: 2.5, volume: 130 });
    const zoneId = s.getState().zones[0]!.id;
    s.getState().addElements(house().map((e) => ({ ...e, id: undefined, zoneId })) as never);
    return { s, zoneId };
  };
  const fit = (s: ReturnType<typeof createGeometryStore>) => {
    const placed = drawRoofPart(s.getState(), { level: 0, at: inMain } as RoofParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    return placed.anchorId;
  };
  const elements = (s: ReturnType<typeof createGeometryStore>) => Object.values(s.getState().elementsById);
  const flats = (s: ReturnType<typeof createGeometryStore>) => elements(s).filter((e) => e.name === 'Extension Flat Roof');

  it('flat roof first, then the fit: the fitted roof covers the rest of the storey', () => {
    const { s, zoneId } = store();
    s.getState().addElements([{ ...flatRoof(), id: undefined, zoneId }] as never);
    fit(s);
    expect(roofPlan(elements(s))).toBeCloseTo(40, 0);
    expect(flats(s)).toHaveLength(1);
  });

  it('fit first, then a flat roof: the roof is fitted again around it, with a notice, and one undo takes both back', () => {
    const { s, zoneId } = store();
    const anchor = fit(s);
    expect(roofPlan(elements(s))).toBeCloseTo(52, 0);
    s.getState().addElements([{ ...flatRoof(), id: undefined, zoneId }] as never);
    expect(roofPlan(elements(s))).toBeCloseTo(40, 0);
    expect(roofOutlineChanged(s.getState().elementsById[anchor]!, elements(s))).toBe(false);
    expect(currentUndoToast()?.message).toBe('A flat roof beside Roof 1 changed, so Vulcan fitted Roof 1 again.');
    s.getState().undo();
    expect(flats(s)).toHaveLength(0);
    expect(roofPlan(elements(s))).toBeCloseTo(52, 0);
    s.getState().redo();
    expect(roofPlan(elements(s))).toBeCloseTo(40, 0);
    // Deleted, the flat roof gives its area back to the fitted roof.
    s.getState().removeElement(flats(s)[0]!.id);
    expect(roofPlan(elements(s))).toBeCloseTo(52, 0);
  });

  it('a wall edit still offers Refit, and fits nothing by itself', () => {
    const { s } = store();
    const anchor = fit(s);
    const east = elements(s).find((e) => e.name === 'East')!;
    s.getState().updateElement(east.id, { coordinates: [{ x: 8.5, y: 0, z: 0 }, { x: 8.5, y: 8, z: 0 }] } as never);
    expect(roofOutlineChanged(s.getState().elementsById[anchor]!, elements(s))).toBe(true);
  });

  it('opens a model an earlier editor saved with its fitted roof over the flat roof: the roof is fitted again, and the notice says so', () => {
    const { s, zoneId } = store();
    fit(s);
    // The earlier editor fitted over the whole storey and kept the flat roof drawn later under it.
    s.getState().writeAs('derived', () => s.getState().addElements([{ ...flatRoof(), id: undefined, zoneId }] as never));
    expect(roofPlan(elements(s))).toBeCloseTo(52, 0);
    const opened = createGeometryStore();
    const { notices } = opened.getState().loadFromCSV(asOlderWriter(s.getState().generateCSV()));
    expect(roofPlan(elements(opened))).toBeCloseTo(40, 0);
    expect(notices.join('\n')).toMatch(/Vulcan fitted Roof 1 again around Extension Flat Roof/);
    // Saved now and opened again: no notice, nothing changes.
    const again = createGeometryStore();
    const second = again.getState().loadFromCSV(opened.getState().generateCSV());
    expect(second.notices.join('\n')).not.toMatch(/Roof 1/);
    expect(roofPlan(elements(again))).toBeCloseTo(40, 0);
  });

  it('opens a model an earlier editor saved with its fitted roof over the flat roof, on its tallest wall: fitted around the flat roof, on the walls most of it stands on', () => {
    const { s, zoneId } = store();
    const heights = (h: (e: Element) => number) => s.setState((st) => ({ elementsById: Object.fromEntries(Object.entries(st.elementsById)
      .map(([id, e]) => [id, e.coordinates?.length === 2 && !getHemieBundle(e) ? { ...e, height: h(e) } as Element : e])) }));
    // The earlier editor fitted over the whole storey with every wall at 3 m, then kept the flat roof drawn under it
    // and the walls, all but East, lowered to 2.5 m: its eaves stayed on the tallest wall.
    heights(() => 3);
    const anchor = fit(s);
    s.getState().writeAs('derived', () => s.getState().addElements([{ ...flatRoof(), id: undefined, zoneId }] as never));
    heights((e) => (e.name === 'East' ? 3 : 2.5));
    expect(roofParameters(s.getState().elementsById[anchor]!)!.eaves).toBe(3);
    const opened = createGeometryStore();
    const { notices } = opened.getState().loadFromCSV(asOlderWriter(s.getState().generateCSV()));
    const roof = elements(opened).find((e) => roofParameters(e))!;
    expect(roofPlan(elements(opened))).toBeCloseTo(40, 0);
    expect(roofParameters(roof)!.eaves).toBe(2.5);
    expect(roofRefitOffered(roof, elements(opened))).toBe(false);
    expect(notices.join('\n')).toContain('Vulcan fitted Roof 1 again around Extension Flat Roof, on the walls most of its outline stands on, at 2.5 m: an earlier version fitted the roof over the flat roof too, to its tallest wall, at 3 m.');
    expect(createGeometryStore().getState().loadFromCSV(opened.getState().generateCSV()).notices.join('\n')).not.toMatch(/Roof 1/);
  });

  it('opens a model saved with its fitted roof over the flat roof and the east wall made a party wall after the fit: fitted around the flat roof, Refit not offered', () => {
    const { s, zoneId } = store();
    // The east wall's edge type named, as a shape pick writes it.
    const placed = drawRoofPart(s.getState(), { level: 0, at: inMain, edges: { East: 'eaves' } } as RoofParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    const anchor = placed.anchorId;
    // The earlier editor kept the roof as drawn when the flat roof was drawn and the east wall made a party wall.
    s.getState().writeAs('derived', () => {
      s.getState().addElements([{ ...flatRoof(), id: undefined, zoneId }] as never);
      s.getState().updateElement(elements(s).find((e) => e.name === 'East')!.id, { type: 'BuildingElementPartyWall' } as never);
    });
    expect(roofParameters(s.getState().elementsById[anchor]!)!.edges).toHaveProperty('East');
    const opened = createGeometryStore();
    const { notices } = opened.getState().loadFromCSV(asOlderWriter(s.getState().generateCSV()));
    const roof = elements(opened).find((e) => roofParameters(e))!;
    expect(roofPlan(elements(opened))).toBeCloseTo(40, 0);
    expect(roofParameters(roof)!.edges).not.toHaveProperty('East');
    expect(roofRefitOffered(roof, elements(opened))).toBe(false);
    expect(notices.join('\n')).toMatch(/Vulcan fitted Roof 1 again around Extension Flat Roof/);
  });

  it('a roof placed over the flat roof keeps covering it: its own click point is not cut', () => {
    const { s, zoneId } = store();
    s.getState().addElements([{ ...flatRoof(), id: undefined, zoneId }] as never);
    const flat = flats(s);
    const placed = drawRoofPart(s.getState(), { level: 0, at: inExtension } as RoofParameters, undefined, flat);
    if ('problem' in placed) throw new Error(placed.problem);
    expect(flats(s)).toHaveLength(0);
    expect(roofParameters(s.getState().elementsById[placed.anchorId]!)?.at).toEqual(inExtension);
    expect(roofPlan(elements(s))).toBeCloseTo(52, 0);
  });
  it('fit at the extension, then a flat roof over it: the roof moves its point beside the flat roof and is fitted again', () => {
    const { s, zoneId } = store();
    const placed = drawRoofPart(s.getState(), { level: 0, at: inExtension } as RoofParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    expect(roofPlan(elements(s))).toBeCloseTo(52, 0);
    s.getState().addElements([{ ...flatRoof(), id: undefined, zoneId }] as never);
    expect(roofPlan(elements(s))).toBeCloseTo(40, 0);
    const anchor = s.getState().elementsById[placed.anchorId]!;
    expect(isPointInPolygon2D(roofParameters(anchor)!.at, flatRoof().coordinates)).toBe(false);
    expect(roofOutlineChanged(anchor, elements(s))).toBe(false);
    expect(currentUndoToast()?.message).toBe('A flat roof beside Roof 1 changed, so Vulcan fitted Roof 1 again.');
  });

  it('a flat link deleted between two fitted roofs: neither is fitted over the other, and the notice says what to do', () => {
    const s = createGeometryStore();
    s.getState().addZone({ name: 'Zone 1', floorArea: 60, height: 2.5, volume: 150 });
    const zoneId = s.getState().zones[0]!.id;
    const walls = [
      wall(square, 'Front', [0, 0], [12, 0]), wall(square, 'East', [12, 0], [12, 5]),
      wall(square, 'Rear', [12, 5], [0, 5]), wall(square, 'West', [0, 5], [0, 0]),
    ];
    const link = { ...flatRoof(), name: 'Link Flat Roof', coordinates: [[5, 0], [7, 0], [7, 5], [5, 5]].map(([x, y]) => ({ x, y, z: 1 })) } as unknown as Element;
    s.getState().addElements([...walls, link].map((e) => ({ ...e, id: undefined, zoneId })) as never);
    for (const at of [{ x: 2, y: 2.5 }, { x: 10, y: 2.5 }]) {
      const placed = drawRoofPart(s.getState(), { level: 0, at } as RoofParameters);
      if ('problem' in placed) throw new Error(placed.problem);
    }
    expect(roofPlan(elements(s))).toBeCloseTo(50, 0);
    s.getState().removeElement(elements(s).find((e) => e.name === 'Link Flat Roof')!.id);
    expect(roofPlan(elements(s))).toBeCloseTo(50, 0);
    expect(currentUndoToast()?.message).toBe('Roof 1 and Roof 2 now cover the same part of the storey, so Vulcan did not fit them again. Delete all but one. Refit the roof you keep.');
  });

  it('two edges along one flat roof take their own names, so each takes its own type; a gable over the flat roof is named as a wall over it', () => {
    // An L-shaped flat roof 2 m deep wraps the rear and east of an 8 × 8 storey, open to the house.
    const t = square;
    const ell = [
      wall(t, 'Front', [0, 0], [8, 0]),
      wall(t, 'East', [8, 0], [8, 8]),
      wall(t, 'Rear', [8, 8], [0, 8]),
      wall(t, 'Party', [0, 8], [0, 0], 'BuildingElementPartyWall'),
      { ...flatRoof(), coordinates: [[6, 0], [8, 0], [8, 8], [0, 8], [0, 6], [6, 6]].map(([x, y]) => ({ x, y, z: 1 })) } as unknown as Element,
    ];
    const outline = storeyOutline(ell, 0, inMain)!;
    expect(outline.edges.map((e) => e.wall)).toEqual(['Front', 'Extension Flat Roof side 1', 'Extension Flat Roof side 2', 'Party']);
    const s = createGeometryStore();
    s.getState().addElements(ell.map((e) => ({ ...e, id: undefined })) as never);
    const placed = drawRoofPart(s.getState(), { level: 0, at: inMain, use: 'vaulted', edges: { 'Extension Flat Roof side 1': 'gable', 'Extension Flat Roof side 2': 'eaves' } } as RoofParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    expect(roofPlan(elements(s))).toBeCloseTo(36, 0);
    expect(elements(s).map((e) => e.name)).toContain('Roof 1 wall over Extension Flat Roof side 1');
  });
  it('the Roof tool hint names the flat roof a click fits around or replaces, and none without one', () => {
    const all = [...house(), flatRoof()];
    const badge = (elements: Element[], at: { x: number; y: number }) => roofToolBadge(elements, roofToolTarget(elements, 0, at) as RoofToolTarget);
    expect(badge(all, inMain)).toBe('Fits around Extension Flat Roof');
    expect(badge(all, inExtension)).toBe('Replaces Extension Flat Roof');
    expect(badge(house(), inMain)).toBeNull();
    // The hover outline is the one a click fits: the storey less the flat roof beside it.
    const hover = roofToolHover(all, 0);
    expect(planArea(hover(inMain)!.ring)).toBeCloseTo(40, 0);
    expect(hover({ x: 1, y: 1 })).toBe(hover(inMain));
    expect(planArea(hover(inExtension)!.ring)).toBeCloseTo(52, 0);
    expect(hover({ x: 20, y: 20 })).toBeNull();
  });

  it('the Roof tool shows no outline over a storey that has a roof', () => {
    const { s } = store();
    fit(s);
    const hover = roofToolHover(elements(s), 0);
    expect(hover(inMain)).toBeNull();
    // A second point in the same outline takes the kept answer.
    expect(hover({ x: 1, y: 1 })).toBeNull();
  });
  it('a room in the roof that runs to the ridge (no flat ceiling) has no slope over a ceiling', () => {
    // The main part 8 × 5 beside a flat roof over the whole rear, its room set in with knee walls
    // and a max ceiling height at the ridge, rounded to the centimetre as the address estimate writes them.
    const t = square;
    const across = [
      wall(t, 'Front', [0, 0], [8, 0]),
      wall(t, 'East', [8, 0], [8, 8]),
      wall(t, 'Extension rear', [8, 8], [0, 8]),
      wall(t, 'Party', [0, 8], [0, 0], 'BuildingElementPartyWall'),
      { ...flatRoof(), coordinates: [[0, 5], [8, 5], [8, 8], [0, 8]].map(([x, y]) => ({ x, y, z: 1 })) } as unknown as Element,
    ];
    const s = createGeometryStore();
    s.getState().addElements(across.map((e) => ({ ...e, id: undefined })) as never);
    const placed = drawRoofPart(s.getState(), {
      level: 0, at: inMain, use: 'room', roomWalls: 'set-in', roomWidth: 3.7, kneeWallHeight: 0.51, maxCeilingHeight: 1.97,
      pitchChoice: 38.22, edges: { East: 'gable', 'Extension Flat Roof': 'eaves', Front: 'eaves' },
    } as RoofParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    const names = elements(s).filter((e) => getHemieBundle(e)?.kind === 'roof').map((e) => e.name);
    expect(names.some((name) => name.includes('slope'))).toBe(true);
    expect(names.filter((name) => name.includes('over ceiling'))).toEqual([]);
  });
});
