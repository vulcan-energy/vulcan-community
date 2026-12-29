// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCsvToGeometry } from '../../geometry/io/parseCsvToGeometry';
import type { Element } from '../../geometry/types';
import { linkFaultLevel, linkFaultsByElement } from '../buildErrorDisplay';
import { createGeometryStore } from '../../stores/geometryStore';
import { elementLinks, linkView, litElementIds, type ElementLinkKind } from '../elementLinks';
import { deriveContextShadingCached } from '../contextShadingDerivedCache';
import { linkLines, type LinkLineModel } from '../linkLines';
import { linkedPvShading } from '../pvCloseShading';
import { withPvShadingOff } from '../../components/elementForms/onSiteGeneration';
import { registerFakeFabricPresets } from './fakeFabricPresets';

// A wall that leaves the floor over it needs the floor zone.
registerFakeFabricPresets();

// The converter's fixture house: a window on the south wall with an overhang, a tree to the south-east drawn as
// Context Shading, a heat pump feeding a heating circuit of radiators and a cylinder, and two PV arrays.
const fixturePath = '../../../../../crates/vulcan-model-transform/tests/fixtures/epc_full_input/new_build/cooling_pv_diverter_shading.csv';
const csv = readFileSync(join(import.meta.dirname, fixturePath), 'utf8');
const drawing = parseCsvToGeometry(csv);
// The storeys the editor makes for the drawing on open.
const opened = createGeometryStore();
opened.getState().loadFromCSV(csv);

type Turn = (p: { x: number; y: number }) => { x: number; y: number };
const square: Turn = (p) => p;
// Turned 37° about the origin and rounded to the centimetre, as a map or the address estimate draws a plan.
const bearing: Turn = ({ x, y }) => {
  const a = (37 * Math.PI) / 180;
  const round = (v: number) => Math.round(v * 100) / 100;
  return { x: round(x * Math.cos(a) - y * Math.sin(a)), y: round(x * Math.sin(a) + y * Math.cos(a)) };
};
const modelAt = (turn: Turn) => {
  const elements = (drawing.elements as Element[]).map((element) => ({
    ...element,
    ...(element.coordinates ? { coordinates: element.coordinates.map((c) => ({ ...c, ...turn(c) })) } : {}),
  }) as Element);
  return { elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), floors: opened.getState().floors, offsetDeg: 0 };
};

describe.each([['square', square], ['a plan at a bearing', bearing]] as const)('element links (%s)', (_label, turn) => {
  const model = modelAt(turn);
  const id = (name: string) => Object.values(model.elementsById).find((element) => element.name === name)!.id;
  const kindOf = (from: string, to: string): ElementLinkKind | undefined =>
    elementLinks(id(from), model).find((link) => link.id === id(to))?.kind;

  it.each([
    // [from, to, kind one way, kind the other way]
    ['Window', 'Wall (S)', 'host', 'hosted'],
    ['Radiator GF A', 'Heating circuit', 'names', 'named-by'],
    ['Heating circuit', 'Heat Pump', 'heat-source', 'heated'],
    ['Storage Tank', 'Heat Pump', 'heat-source', 'heated'],
    ['Window', 'Tree', 'shaded-by', 'shades'],
  ] as const)('%s → %s is %s, and back %s', (from, to, there, back) => {
    expect(kindOf(from, to)).toBe(there);
    expect(kindOf(to, from)).toBe(back);
  });

  it('links a window to the Context Shading in front of it only: the north window is not shaded by the tree to the south', () => {
    expect(kindOf('Window 1', 'Tree')).toBeUndefined();
    expect(kindOf('Tree', 'Window 1')).toBeUndefined();
  });
  it('links no window to an object left out of the run', () => {
    const tree = model.elementsById[id('Tree')]!;
    const leftOut = { ...model, elementsById: { ...model.elementsById, [tree.id]: { ...tree, extra_json: { _shading_kind: 'tree', _in_run: false } } as Element } };
    expect(elementLinks(id('Window'), leftOut).find((link) => link.id === tree.id)).toBeUndefined();
    expect(elementLinks(tree.id, leftOut).find((link) => link.id === id('Window'))).toBeUndefined();
  });
  const lines = (name: string, more: Partial<LinkLineModel> = {}) => linkLines(id(name), elementLinks(id(name), model), { ...model, ...more });
  const contextLines = (more: Partial<LinkLineModel> = {}) => lines('Window', more).filter((line) => line.key.startsWith('context-'));

  it('draws the window to the tree part and the part\'s measured line, the same length on a turned plan', () => {
    const [toPart, measured] = contextLines();
    expect(contextLines()).toHaveLength(2);
    expect(toPart!.distance).toBeUndefined();
    expect(measured!.key).toMatch(/-measured$/);
    expect(measured!.ends).toEqual([id('Tree'), id('Tree')]);
    const squareModel = modelAt(square);
    const squareWindow = Object.values(squareModel.elementsById).find((element) => element.name === 'Window')!.id;
    const squareLine = linkLines(squareWindow, elementLinks(squareWindow, squareModel), squareModel).find((line) => line.key.endsWith('-measured'))!;
    const length = (line: { from: { x: number; y: number }; to: { x: number; y: number } }) => Math.hypot(line.to.x - line.from.x, line.to.y - line.from.y);
    expect(length(measured!)).toBeGreaterThan(0);
    expect(length(measured!)).toBeCloseTo(length(squareLine), 1);
  });

  // The tree's one part as the editor measures it on this plan.
  const treePart = () => {
    const derived = deriveContextShadingCached(model.elementsById[id('Tree')] as Extract<Element, { type: 'ContextShading' }>, model.elementsById, model.floors, 0)!.derived;
    if ('issue' in derived) throw new Error(derived.issue);
    return derived.parts[0]!;
  };

  it('gives a one-part object no pill: its own label shows its arc and distance', () => {
    const [from, to] = [Math.round(treePart().start_angle), Math.round(treePart().end_angle)];
    for (const contextShading of [undefined, [], [{ name: 'Tree', from, to, distance: 8.5 }]]) {
      expect(contextLines({ contextShading })[1]).not.toHaveProperty('text');
    }
  });

  it('on an object of two parts, shows each part as the conversion sends it, and no pill before or without it', () => {
    // The tree drawn as an L: two faces the dwelling sees, so two parts.
    const tree = model.elementsById[id('Tree')]!;
    const [a, b] = tree.coordinates!;
    const corner = { ...a!, x: a!.x + (a!.y - b!.y), y: a!.y + (b!.x - a!.x) };
    const twoFaces = { ...model, elementsById: { ...model.elementsById, [tree.id]: { ...tree, coordinates: [corner, a!, b!] } as Element } };
    const derived = deriveContextShadingCached(twoFaces.elementsById[tree.id] as Extract<Element, { type: 'ContextShading' }>, twoFaces.elementsById, model.floors, 0)!.derived;
    if ('issue' in derived) throw new Error(derived.issue);
    expect(derived.parts).toHaveLength(2);
    const measured = (more: Partial<LinkLineModel>) => linkLines(id('Window'), elementLinks(id('Window'), twoFaces), { ...twoFaces, ...more })
      .filter((line) => line.key.endsWith('-measured'));
    const sent = derived.parts.map((part, index) => ({ name: 'Tree', from: Math.round(part.start_angle), to: Math.round(part.end_angle), distance: 5 + index }));
    const pills = measured({ contextShading: sent }).map((line) => line.text);
    expect(pills.length).toBeGreaterThan(0);
    for (const text of pills) expect(sent.map((part) => `${part.distance.toFixed(2)}m · ${part.from}°–${part.to}°`)).toContain(text);
    // Not converted yet, or converted with nothing sent for it: no pill, not the drawn distance.
    for (const contextShading of [undefined, [], [{ ...sent[0]!, name: 'Other' }]]) {
      expect(measured({ contextShading }).every((line) => line.text === undefined && line.distance === undefined)).toBe(true);
    }
  });

  it('on an existing building, shows the quadrant and its level as sent, and draws nothing for an object the run does not use', () => {
    const centre = (treePart().start_angle + treePart().end_angle) / 2;
    const quadrant = (name: string, at: number, level: string, words: string) => ({
      key: name, name, centre: at, shading_fraction: level, level_label: words, source: 'drawn' as const, roof_shading: false, roof_source: 'none' as const,
    });
    // The pill shows the converter's words for the level.
    const distantShading = { reference_orientation: 0, quadrants: [quadrant('Back', centre + 30, 'Moderate', 'Average'), quadrant('Left', centre + 120, 'Heavy', 'Heavy')] };
    const measured = contextLines({ distantShading })[1]!;
    expect(measured.text).toBe('Back · Average');
    expect(measured.distance).toBeUndefined();
    expect(contextLines({ distantShading: { ...distantShading, unused_objects: ['Tree'] } })).toEqual([]);
  });

  it('draws a line from the heat pump to each radiator of the circuit, without pills', () => {
    const lines = linkLines(id('Heating circuit'), elementLinks(id('Heating circuit'), model), model);
    const radiators = Object.values(model.elementsById).filter((e) => e.type === 'WetEmitter' && (e as { space_heat_system?: string }).space_heat_system === 'Heating circuit');
    expect(lines).toHaveLength(radiators.length);
    const pump = model.elementsById[id('Heat Pump')]!.coordinates![0]!;
    for (const line of lines) {
      expect(line.from).toEqual({ x: pump.x, y: pump.y });
      expect(line.distance).toBeUndefined();
    }
  });
});

it('a window shading object\'s line has a pill only when the object states a distance', () => {
  const model = modelAt(square);
  const window = Object.values(model.elementsById).find((element) => element.name === 'Window')!;
  const overhang = Object.values(model.elementsById).find((element) => element.name === 'Overhang')!;
  const [a, b] = window.coordinates!;
  const at = (distance?: number) => {
    const object = { ...overhang, shading_type: 'object', distance, coordinates: [{ x: (a!.x + b!.x) / 2, y: a!.y - 1, z: 0 }] } as Element;
    const byId = { ...model.elementsById, [overhang.id]: object };
    const withObject = { ...model, elementsById: byId };
    return linkLines(window.id, elementLinks(window.id, withObject), withObject).find((line) => line.key === `shading-${overhang.id}`);
  };
  expect(at(0.6)).toMatchObject({ distance: 0.6, labelOf: overhang.id });
  // No distance: the line goes to where the object stands, with no pill.
  expect(at(undefined)).toBeDefined();
  expect(at(undefined)!.distance).toBeUndefined();
  expect(at(0)!.distance).toBeUndefined();
});

it('keeps the selected element\'s links lit, and adds the hovered element and its links', () => {
  const model = modelAt(square);
  const id = (name: string) => Object.values(model.elementsById).find((element) => element.name === name)!.id;
  const lit = litElementIds({
    hoveredElementIds: [], hoverWithLinks: false, selection: { type: 'element', id: id('Window') }, selectedElementIds: [id('Window')],
    elementsById: model.elementsById, floors: model.floors, globalOrientationOffset: 0,
  });
  expect(lit.has(id('Wall (S)'))).toBe(true);
  expect(lit.has(id('Tree'))).toBe(true);
  expect(lit.has(id('Window'))).toBe(false);
});

it('puts the missing-link ring on an emitter with no space heating: the editor\'s own issue, or the converter\'s E059', () => {
  const store = createGeometryStore();
  store.getState().loadFromCSV(csv);
  const named = (name: string) => Object.values(store.getState().elementsById).find((element) => element.name === name)!;
  store.getState().updateElement(named('Radiator GF A').id, { space_heat_system: '' } as Partial<Element>);
  const radiator = named('Radiator GF A');
  // The editor refuses it first (validateElement), as the Elements list shows it.
  expect(linkFaultLevel(store.getState().validateElement(radiator), undefined)).toBe('error');
  // The converter's own E059 item for it (`builder.rs`), as the live check returns it.
  const item = {
    source: 'build' as const, code: 'E059', path: '/Wet Emitters/Radiator GF A/space_heat_system',
    message: "Wet emitter 'Radiator GF A' has no space heating, so nothing heats it. Choose its space heating.",
  };
  const converter = linkFaultsByElement({ hemVersion: 'epc', items: [item] }, { zones: store.getState().zones, elements: Object.values(store.getState().elementsById) });
  expect([...converter]).toEqual([[radiator.id, 'error']]);
  // A linked radiator has no ring.
  const linked = named('Radiator GF B');
  expect(linkFaultLevel(store.getState().validateElement(linked), converter.get(linked.id))).toBeUndefined();
});

it('a hover ends when its element is deleted, and an undo does not bring it back', () => {
  const store = createGeometryStore();
  store.getState().loadFromCSV(csv);
  const window = Object.values(store.getState().elementsById).find((element) => element.name === 'Window')!.id;
  store.getState().hoverElement(window);
  expect(linkView(store.getState()).lit.size).toBeGreaterThan(1);
  store.getState().removeElement(window);
  expect(store.getState().hoveredElementIds).toEqual([]);
  store.getState().undo();
  expect(store.getState().elementsById[window]).toBeDefined();
  expect(store.getState().hoveredElementIds).toEqual([]);
  expect(linkView(store.getState()).lit.size).toBe(0);
});

it('a hover ends on a change of storey', () => {
  const store = createGeometryStore();
  store.getState().loadFromCSV(csv);
  const window = Object.values(store.getState().elementsById).find((element) => element.name === 'Window')!.id;
  store.getState().hoverElement(window);
  const other = store.getState().floors.find((floor) => floor.zIndex !== store.getState().currentFloorZ)!;
  store.getState().setCurrentFloorZ(other.zIndex);
  expect(store.getState().hoveredElementIds).toEqual([]);
});

describe('a solar panel\'s close shading (`targetValidation.pvShading`)', () => {
  // The house opened and checked, with the panel selected: the converter sends the south wall's distance for it.
  const checked = () => {
    const store = createGeometryStore();
    store.getState().loadFromCSV(csv);
    const named = (name: string) => Object.values(store.getState().elementsById).find((element) => element.name === name)!;
    const check = () => store.getState().setTargetValidation({
      hemVersion: '1.0.0a9', items: [], elementsById: store.getState().elementsById,
      pvShading: { 'PV South': [{ source: 'Wall (S)', shading: { type: 'obstacle', height: 6, distance: 2.35 }, shaded: 0.12 }] },
    });
    const panel = named('PV South').id;
    const wall = named('Wall (S)').id;
    store.setState({ selection: { type: 'element', id: panel }, selectedElementIds: [panel] });
    const shown = () => {
      const state = store.getState();
      const { lit, links } = linkView(state);
      return {
        lit: lit.has(wall),
        lines: linkLines(panel, links, {
          elementsById: state.elementsById, floors: state.floors, offsetDeg: 0, pvShading: linkedPvShading(state.targetValidation, state.elementsById),
        }).map(({ ends, distance }) => ({ ends, distance })),
      };
    };
    return { store, named, check, panel, wall, shown };
  };
  const none = { lit: false, lines: [] };

  it('links the panel to the wall that shades it, with the distance sent, once checked and until the drawing changes', () => {
    const { store, named, check, panel, wall, shown } = checked();
    const linked = { lit: true, lines: [{ ends: [panel, wall], distance: 2.35 }] };
    expect(shown()).toEqual(none);
    check();
    expect(shown()).toEqual(linked);
    const other = named('Wall (N)');
    store.getState().updateElement(other.id, { coordinates: other.coordinates!.map((c) => ({ ...c, y: c.y + 1 })) } as Partial<Element>);
    expect(shown()).toEqual(none);
    check();
    expect(shown()).toEqual(linked);
  });

  it('shows no link to a wall turned off: the run does not use it', () => {
    const { store, named, check, panel, shown } = checked();
    const extra = named('PV South').extra_json as Record<string, unknown>;
    store.getState().updateElement(panel, { extra_json: withPvShadingOff(extra, ['Wall (S)'], true) } as Partial<Element>);
    check();
    expect(shown()).toEqual(none);
    store.getState().updateElement(panel, { extra_json: withPvShadingOff(extra, ['Wall (S)'], false) } as Partial<Element>);
    check();
    expect(shown().lit).toBe(true);
  });
});
