// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import {
  buildThermalBridgeInventoryRows,
  classifyThermalBridgeForInventory,
  impliedPlanSpanMForLinearTbHost,
} from '../thermalBridgeInventory';
import { proposeAutoThermalBridges } from '../autoThermalBridgePipeline';
import { findLinearThermalBridgeIssues } from '../findLinearThermalBridgeIssues';
import { annotateProposalsWithDedupe } from '../proposeFacadeOpenings';
import type {
  BuildingElementGround,
  BuildingElementOpaque,
  BuildingElementTransparent,
  Element,
  Floor,
  ThermalBridgeLinear,
} from '../../types';

describe('classifyThermalBridgeForInventory', () => {
  it('marks unnamed placeholder as problematic', () => {
    const tb = {
      id: 'tb1',
      type: 'ThermalBridgeLinear',
      length: 1,
      linear_thermal_transmittance: 0.1,
      name: '',
      zoneId: 'z',
      parent_element: 'Wall',
      isPlaceholder: true,
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 1, y: 0, z: 0 },
      ],
      extra_json: { junction_type: 'E5' },
    } as ThermalBridgeLinear;
    const elementsById: Record<string, Element> = {};
    const zones = [{ id: 'z', name: 'Zone 1' }];
    const row = classifyThermalBridgeForInventory(tb, elementsById, zones, new Map(), undefined);
    expect(row.bucket).toBe('problematic');
    expect(row.notes.some((n) => n.includes('Placeholder'))).toBe(true);
    expect(row.notes.some((n) => n.includes('Unnamed'))).toBe(true);
  });

  it('a corner linked to walls the model lacks gets one note, in plain words', () => {
    const tb = {
      id: 'tbc', type: 'ThermalBridgeLinear', name: 'Corner', zoneId: 'z', parent_element: '',
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 2.4 }],
      extra_json: { junction_type: 'E16', thermal_bridge_source: { host_wall_id: 'gone-a', host_wall_b_id: 'gone-b' } },
    } as unknown as ThermalBridgeLinear;
    const issues = new Map([[tb.id, findLinearThermalBridgeIssues([tb], [])]]);
    const row = classifyThermalBridgeForInventory(tb, {}, [{ id: 'z', name: 'Zone 1' }], issues, undefined);
    expect(row.notes).toEqual(['This corner thermal bridge is linked to two walls or roofs, which are not in the model.']);
  });

  it('an eaves line whose roof slope was deleted does not say that a wall is missing', () => {
    const tb = {
      id: 'tbe', type: 'ThermalBridgeLinear', name: 'Eaves', zoneId: 'z', parent_element: null,
      coordinates: [{ x: 0, y: 0, z: 5 }, { x: 4, y: 0, z: 5 }],
      extra_json: { junction_type: 'E10', thermal_bridge_source: { host_wall_id: 'deleted-slope' } },
    } as unknown as ThermalBridgeLinear;
    expect(findLinearThermalBridgeIssues([tb], []).map((issue) => issue.message))
      .toEqual(['This thermal bridge is linked to a wall or roof, which is not in the model. Delete it, or draw what it joins again.']);
  });

  it('a line keeps its missing-wall note beside its other faults, and names the wall as the file saved it', () => {
    const tb = {
      id: 'tbs', type: 'ThermalBridgeLinear', name: 'Sill', zoneId: 'z', parent_element: 'Gone',
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }],
      extra_json: { junction_type: 'E3', thermal_bridge_source: { host_wall_name: 'Wall (S)' } },
    } as unknown as ThermalBridgeLinear;
    const issues = new Map([[tb.id, findLinearThermalBridgeIssues([tb], [])]]);
    expect(issues.get(tb.id)).toHaveLength(1);
    const row = classifyThermalBridgeForInventory(tb, {}, [{ id: 'z', name: 'Zone 1' }], issues, undefined);
    expect(row.notes).toContain('This line is linked to "Wall (S)", which is not in the model.');
    expect(row.notes).toHaveLength(2);
  });

  it('validated when junction auto-suggested and no issues', () => {
    const tb = {
      id: 'tb2',
      type: 'ThermalBridgeLinear',
      linear_thermal_transmittance: 0.1,
      name: 'TB',
      zoneId: 'z',
      parent_element: 'Wall',
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 8, y: 0, z: 0 },
      ],
      extra_json: { junction_type: 'E10' },
      length: 8,
    } as ThermalBridgeLinear;
    const wall = {
      id: 'w1',
      type: 'BuildingElementOpaque',
      name: 'Wall',
      zoneId: 'z',
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 8, y: 0, z: 0 },
      ],
    } as Element;
    const elementsById: Record<string, Element> = { w1: wall };
    const zones = [{ id: 'z', name: 'Z1' }];
    const row = classifyThermalBridgeForInventory(tb, elementsById, zones, new Map(), undefined);
    expect(row.bucket).toBe('validated');
    expect(row.notes.length).toBe(0);
  });

  it('BuildingElementGround polygon: implied span uses nearest edge', () => {
    const ground = {
      id: 'g1',
      type: 'BuildingElementGround' as const,
      name: 'Basement slab',
      zoneId: 'z',
      parent_element: null,
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 6, y: 0, z: 0 },
        { x: 6, y: 4, z: 0 },
        { x: 0, y: 4, z: 0 },
      ],
      floor_type: 'Heated_basement' as const,
      width: 6,
      height: 0,
      area: 24,
      total_area: 24,
      perimeter: 20,
      isPlaceholder: false,
    };
    const tb = {
      id: 'tb-e22',
      type: 'ThermalBridgeLinear',
      linear_thermal_transmittance: 0.1,
      name: 'E22',
      zoneId: 'z',
      parent_element: 'Basement slab',
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 6, y: 0, z: 0 },
      ],
      length: 6,
      extra_json: { junction_type: 'E22' },
      isPlaceholder: false,
    } as ThermalBridgeLinear;
    const elementsById: Record<string, Element> = { g1: ground };
    const zones = [{ id: 'z', name: 'Z1' }];
    const row = classifyThermalBridgeForInventory(tb, elementsById, zones, new Map(), undefined);
    expect(row.expectedLengthM).toBeCloseTo(6, 5);
  });

  it('does not flag vertical E4 jamb (plan length ~0) against horizontal window edge span', () => {
    const windowEl = {
      type: 'BuildingElementTransparent',
      id: 'win1',
      name: 'Window',
      zoneId: 'z',
      parent_element: null,
      coordinates: [
        { x: 0, y: 0, z: 0.8 },
        { x: 1.84, y: 0, z: 0.8 },
      ],
      width: 1.84,
      height: 1.2,
      area: 2,
      pitch: 90,
      isPlaceholder: false,
    } as Element;
    const tb = {
      id: 'tb-e4-j',
      type: 'ThermalBridgeLinear',
      linear_thermal_transmittance: 0.1,
      name: 'TB E4',
      zoneId: 'z',
      parent_element: 'Window',
      coordinates: [
        { x: 0, y: 0, z: 0.8 },
        { x: 0, y: 0, z: 2 },
      ],
      length: 1.2,
      extra_json: { junction_type: 'E4' },
      isPlaceholder: false,
    } as ThermalBridgeLinear;
    const elementsById: Record<string, Element> = { win1: windowEl };
    const zones = [{ id: 'z', name: 'Zone 1' }];
    const row = classifyThermalBridgeForInventory(tb, elementsById, zones, new Map(), undefined);
    expect(row.notes.some((n) => n.includes('Change the line to the length'))).toBe(false);
    expect(row.bucket).toBe('validated');
  });

  it('polygon roof host: implied span uses nearest edge (e.g. 8 m bottom edge)', () => {
    const roof: BuildingElementOpaque = {
      type: 'BuildingElementOpaque',
      id: 'r1',
      name: 'Pitched Roof (S)',
      zoneId: 'z',
      parent_element: null,
      coordinates: [
        { x: 0, y: 0, z: 2 },
        { x: 8, y: 0, z: 2 },
        { x: 8, y: 6, z: 2 },
        { x: 0, y: 6, z: 2 },
      ],
      pitch: 45,
      isPlaceholder: false,
    } as BuildingElementOpaque;
    const tb = {
      id: 'tb3',
      type: 'ThermalBridgeLinear',
      linear_thermal_transmittance: 0.1,
      name: 'TB E10',
      zoneId: 'z',
      parent_element: 'Pitched Roof (S)',
      coordinates: [
        { x: 0, y: 0, z: 2 },
        { x: 8, y: 0, z: 2 },
      ],
      length: 8,
      extra_json: { junction_type: 'E10' },
      isPlaceholder: false,
    } as ThermalBridgeLinear;
    expect(impliedPlanSpanMForLinearTbHost(tb, roof)).toBeCloseTo(8, 5);
    const elementsById: Record<string, Element> = { r1: roof };
    const zones = [{ id: 'z', name: 'Z1' }];
    const row = classifyThermalBridgeForInventory(tb, elementsById, zones, new Map(), undefined);
    expect(row.expectedLengthM).toBeCloseTo(8, 5);
    expect(row.bucket).toBe('validated');
  });

  it('R8 with roof-adjacent thermal_bridge_source: no length vs roof-edge span inventory note (interior ψ-line)', () => {
    const roof: BuildingElementOpaque = {
      type: 'BuildingElementOpaque',
      id: 'r1',
      name: 'Pitched Roof (S)',
      zoneId: 'z',
      parent_element: null,
      coordinates: [
        { x: 0, y: 0, z: 2 },
        { x: 8, y: 0, z: 2 },
        { x: 8, y: 6, z: 2 },
        { x: 0, y: 6, z: 2 },
      ],
      pitch: 45,
      isPlaceholder: false,
    } as BuildingElementOpaque;
    const cheek: BuildingElementOpaque = {
      type: 'BuildingElementOpaque',
      id: 'w-d',
      name: 'Dormer cheek',
      zoneId: 'z',
      parent_element: null,
      coordinates: [
        { x: 4, y: 3, z: 2 },
        { x: 4, y: 6, z: 2 },
      ],
      width: 3,
      height: 2,
      area: 6,
      pitch: 90,
      isPlaceholder: false,
    } as BuildingElementOpaque;
    const tb = {
      id: 'tb-r8',
      type: 'ThermalBridgeLinear',
      linear_thermal_transmittance: 0.1,
      name: 'TB R8',
      zoneId: 'z',
      parent_element: 'Pitched Roof (S)',
      coordinates: [
        { x: 4, y: 3, z: 2 },
        { x: 5.386, y: 3, z: 2 },
      ],
      length: 1.6,
      extra_json: {
        junction_type: 'R8',
        thermal_bridge_source: { host_wall_id: 'r1', host_wall_b_id: 'w-d' },
      },
      isPlaceholder: false,
    } as ThermalBridgeLinear;
    const elementsById: Record<string, Element> = { r1: roof, 'w-d': cheek, 'tb-r8': tb };
    const zones = [{ id: 'z', name: 'Zone 1' }];
    const row = classifyThermalBridgeForInventory(tb, elementsById, zones, new Map(), undefined);
    expect(row.notes.some((n) => n.includes('Change the line to the length'))).toBe(false);
    expect(row.bucket).toBe('validated');
    expect(row.expectedLengthM).toBeCloseTo(8, 5);
  });

  it('R10 with roof-to-roof thermal_bridge_source: no length vs roof-edge span inventory note (interior ψ-line)', () => {
    const roof: BuildingElementOpaque = {
      type: 'BuildingElementOpaque',
      id: 'r1',
      name: 'Pitched Roof (S)',
      zoneId: 'z',
      parent_element: null,
      coordinates: [
        { x: 0, y: 0, z: 2 },
        { x: 8, y: 0, z: 2 },
        { x: 8, y: 6, z: 2 },
        { x: 0, y: 6, z: 2 },
      ],
      pitch: 45,
      isPlaceholder: false,
    } as BuildingElementOpaque;
    const dormerRoof: BuildingElementOpaque = {
      type: 'BuildingElementOpaque',
      id: 'dormer-roof',
      name: 'Dormer roof',
      zoneId: 'z',
      parent_element: null,
      coordinates: [
        { x: 3, y: 2, z: 2 },
        { x: 5, y: 2, z: 2 },
        { x: 5, y: 4, z: 2 },
        { x: 3, y: 4, z: 2 },
      ],
      width: 2,
      height: 2,
      area: 4,
      pitch: 35,
      isPlaceholder: false,
    } as BuildingElementOpaque;
    const tb = {
      id: 'tb-r10',
      type: 'ThermalBridgeLinear',
      linear_thermal_transmittance: 0.1,
      name: 'TB R10',
      zoneId: 'z',
      parent_element: 'Pitched Roof (S)',
      coordinates: [
        { x: 3.5, y: 3, z: 2 },
        { x: 4.5, y: 3, z: 2 },
      ],
      length: 1,
      extra_json: {
        junction_type: 'R10',
        thermal_bridge_source: { host_wall_id: 'r1', host_wall_b_id: 'dormer-roof' },
      },
      isPlaceholder: false,
    } as ThermalBridgeLinear;
    const elementsById: Record<string, Element> = { r1: roof, 'dormer-roof': dormerRoof, 'tb-r10': tb };
    const zones = [{ id: 'z', name: 'Zone 1' }];
    const row = classifyThermalBridgeForInventory(tb, elementsById, zones, new Map(), undefined);
    expect(row.notes.some((n) => n.includes('Change the line to the length'))).toBe(false);
    expect(row.bucket).toBe('validated');
  });
});

describe('inventory length check and the proposer agree', () => {
  const floors: Floor[] = [{ id: 'f0', name: 'G', zIndex: 0, height: 2.5, isRoofSpace: false } as Floor];
  const ground = {
    type: 'BuildingElementGround', id: 'g', name: 'Floor', zoneId: 'z', parent_element: null,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 4, z: 0 }, { x: 0, y: 4, z: 0 }],
    width: 4, height: 0, area: 16, total_area: 16, perimeter: 16, floor_type: 'Slab_no_edge_insulation', isPlaceholder: false,
  } as BuildingElementGround;
  const wall = {
    type: 'BuildingElementOpaque', id: 'w', name: 'South wall', zoneId: 'z', parent_element: 'Floor',
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }], width: 4, height: 2.5, area: 10, pitch: 90, isPlaceholder: false,
  } as BuildingElementOpaque;
  const doorWindow = {
    type: 'BuildingElementTransparent', id: 'd', name: 'Patio door', zoneId: 'z', parent_element: 'South wall',
    coordinates: [{ x: 1, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }], width: 1, height: 2.1, area: 2.1, pitch: 90, isPlaceholder: false,
  } as BuildingElementTransparent;
  const e5 = (id: string, x0: number, x1: number): ThermalBridgeLinear => ({
    type: 'ThermalBridgeLinear', id, name: id, zoneId: 'z', parent_element: 'South wall', isPlaceholder: false, linear_thermal_transmittance: 0.1,
    coordinates: [{ x: x0, y: 0, z: 0 }, { x: x1, y: 0, z: 0 }], length: x1 - x0, extra_json: { junction_type: 'E5' },
  } as ThermalBridgeLinear);
  const rowFor = (fabric: Element[], tb: ThermalBridgeLinear) => {
    const elementsById = Object.fromEntries([...fabric, tb].map((e) => [e.id, e]));
    const proposals = proposeAutoThermalBridges(fabric, floors);
    return buildThermalBridgeInventoryRows(elementsById, [{ id: 'z', name: 'Z' }], [], proposals).find((r) => r.tb.id === tb.id)!;
  };

  it('the E5 run the proposer draws beside a door validates clean', () => {
    const row = rowFor([ground, wall, doorWindow], e5('run', 2, 4));
    expect(row.notes).toEqual([]);
    expect(row.bucket).toBe('validated');
    expect(row.expectedLengthM).toBeCloseTo(2, 5);
  });

  it('a partial E5 line on a wall with no opening is still flagged against the full-length run', () => {
    const row = rowFor([ground, wall], e5('part', 2, 4));
    expect(row.bucket).toBe('problematic');
    expect(row.notes).toEqual([
      'The lines cover 2.00 m of this 4.00 m junction. Change the lines to cover the whole junction.',
    ]);
  });

  it('two rows that together cover a proposer line validate, whatever host each names', () => {
    const first = e5('first', 0, 2);
    const second = { ...e5('second', 2, 4), parent_element: 'Floor' } as ThermalBridgeLinear;
    const elementsById = Object.fromEntries([ground, wall, first, second].map((e) => [e.id, e]));
    const rows = buildThermalBridgeInventoryRows(elementsById, [{ id: 'z', name: 'Z' }], [], proposeAutoThermalBridges([ground, wall], floors));
    for (const id of ['first', 'second']) {
      const row = rows.find((r) => r.tb.id === id)!;
      expect(row.notes).toEqual([]);
      expect(row.expectedLengthM).toBeCloseTo(2, 5);
    }
  });

  it('rows inside a proposer line that leave a gap get a note; overlap is left to the overlap check', () => {
    const rowsFor = (tbs: ThermalBridgeLinear[]) => buildThermalBridgeInventoryRows(
      Object.fromEntries([ground, wall, ...tbs].map((e) => [e.id, e])), [{ id: 'z', name: 'Z' }], [], proposeAutoThermalBridges([ground, wall], floors));
    const gap = rowsFor([e5('a', 0, 2), { ...e5('b', 2, 3), parent_element: 'Floor' } as ThermalBridgeLinear]);
    expect(gap.find((r) => r.tb.id === 'a')!.notes).toEqual([
      'The lines cover 3.00 m of this 4.00 m junction. Change the lines to cover the whole junction.',
    ]);
    // Rows that overlap count once, so an overlap cannot hide a gap: the 4 m run is still offered.
    const overlapGap = [e5('a', 0, 2), e5('b', 0.5, 2.5)];
    expect(rowsFor(overlapGap).find((r) => r.tb.id === 'a')!.notes).toEqual([
      'The lines cover 2.50 m of this 4.00 m junction. Change the lines to cover the whole junction.',
    ]);
    const offered = annotateProposalsWithDedupe(proposeAutoThermalBridges([ground, wall], floors), [ground, wall, ...overlapGap])
      .filter((p) => p.edgeRole === 'wall_ground_continuous');
    expect(offered.map((p) => p.status)).toEqual(['new']);
    // Lines that overlap are left to the overlap issue; the length check reports only a gap.
    const extra = rowsFor([e5('whole', 0, 4), e5('extra', 2, 4)]);
    expect(extra.find((r) => r.tb.id === 'extra')!.notes).toEqual([]);
  });

  it('a short line inside a longer proposer run is flagged against that run, not the wall edge', () => {
    const row = rowFor([ground, wall, doorWindow], e5('short', 2.75, 3.25));
    expect(row.bucket).toBe('problematic');
    expect(row.notes).toEqual([
      'The lines cover 0.50 m of this 2.00 m junction. Change the lines to cover the whole junction.',
    ]);
  });

  it('a copy of a proposer run at another height or junction family is checked against the wall edge', () => {
    const raised = { ...e5('raised', 2, 4), coordinates: [{ x: 2, y: 0, z: 2.5 }, { x: 4, y: 0, z: 2.5 }] } as ThermalBridgeLinear;
    expect(rowFor([ground, wall, doorWindow], raised).notes).toEqual([
      'The line is 2.00 m long, but the edge of South wall is 4.00 m. Change the line to the length of the edge, or link it to the correct element.',
    ]);
    const corner = { ...e5('corner', 2, 4), extra_json: { junction_type: 'E16' } } as ThermalBridgeLinear;
    expect(rowFor([ground, wall, doorWindow], corner).notes).toContain(
      'The line is 2.00 m long, but the edge of South wall is 4.00 m. Change the line to the length of the edge, or link it to the correct element.',
    );
  });

  it('a half-length jamb, and a proposer row whose saved length was changed, are flagged', () => {
    const proposals = proposeAutoThermalBridges([ground, wall, doorWindow], floors);
    const jamb = proposals.find((p) => p.edgeRole === 'jamb_first')!;
    const [a, b] = jamb.coordinates;
    const half = {
      type: 'ThermalBridgeLinear', id: 'half', name: 'half', zoneId: 'z', parent_element: 'Patio door', isPlaceholder: false, linear_thermal_transmittance: 0.1,
      coordinates: [a, { ...b, z: (a.z + b.z) / 2 }], length: (b.z - a.z) / 2, extra_json: { junction_type: jamb.junctionCode },
    } as ThermalBridgeLinear;
    expect(rowFor([ground, wall, doorWindow], half).notes).toEqual([
      'The lines cover 1.05 m of this 2.10 m junction. Change the lines to cover the whole junction.',
    ]);
    const edited = { ...e5('edited', 2, 4), length: 5 } as ThermalBridgeLinear;
    expect(rowFor([ground, wall, doorWindow], edited).notes).toEqual([
      'The line is 5.00 m long, but this junction on South wall is 2.00 m. Change the line to the length of the junction.',
    ]);
  });

  it('each lintel run and jamb of a shaped (apex) window validates clean', () => {
    const apex = {
      ...doorWindow, id: 'apex', name: 'Apex window',
      coordinates: [{ x: 1, y: 0, z: 1 }, { x: 2.2, y: 0, z: 1 }], width: 1.2, height: 1.4, area: 1.4,
      extra_json: { geometry_face: {
        kind: 'profiled-line-face',
        top_profile: [{ t: 0, h: 1 }, { t: 0.5, h: 1.4 }, { t: 1, h: 1 }],
        bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }],
      } },
    } as BuildingElementTransparent;
    const proposals = proposeAutoThermalBridges([ground, wall, apex], floors);
    const lintels = proposals.filter((p) => p.edgeRole === 'lintel');
    expect(lintels).toHaveLength(2);
    // Each sloped lintel run and each vertical jamb shows its own length as the expected one.
    const jambs = proposals.filter((p) => p.edgeRole === 'jamb_first' || p.edgeRole === 'jamb_second');
    expect(jambs).toHaveLength(2);
    for (const [k, p] of [...lintels, ...jambs].entries()) {
      const tb = {
        type: 'ThermalBridgeLinear', id: `lintel${k}`, name: `lintel${k}`, zoneId: 'z', parent_element: 'Apex window', isPlaceholder: false, linear_thermal_transmittance: 0.1,
        coordinates: p.coordinates, length: p.suggestedLengthM, extra_json: { junction_type: p.junctionCode },
      } as ThermalBridgeLinear;
      const row = rowFor([ground, wall, apex], tb);
      expect(row.notes).toEqual([]);
      expect(row.expectedLengthM).toBeCloseTo(row.tbLengthM!, 2);
      expect(row.expectedLengthM).toBeGreaterThan(0.5);
    }
  });

  it('a full-length line on a wall with a centred door still validates (it shares the door foot midpoint)', () => {
    const centredDoor = { ...doorWindow, coordinates: [{ x: 1.5, y: 0, z: 0 }, { x: 2.5, y: 0, z: 0 }] } as BuildingElementTransparent;
    const row = rowFor([ground, wall, centredDoor], e5('full', 0, 4));
    expect(row.notes).toEqual([]);
    expect(row.bucket).toBe('validated');
    expect(row.expectedLengthM).toBeCloseTo(4, 5);
  });
});
