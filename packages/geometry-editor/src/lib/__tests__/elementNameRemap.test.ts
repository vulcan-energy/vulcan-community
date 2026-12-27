// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { Element } from '../../geometry/types';
import {
  applyElementNameMapToElementsById,
  applyElementRenamePlanToElementsById,
  buildUnambiguousElementNameMap,
  remapElementNameReferences,
} from '../elementNameRemap';

const makeElement = (overrides: Partial<Element> & { id: string; name: string }): Element => ({
  type: 'BuildingElementOpaque',
  coordinates: [],
  parent_element: null,
  width: 1,
  height: 1,
  area: 1,
  ...overrides,
} as Element);

describe('elementNameRemap', () => {
  it('remaps direct parent_element references', () => {
    const child = makeElement({
      id: 'child',
      name: 'Window',
      type: 'BuildingElementTransparent',
      parent_element: 'Wall (S)',
      width: 1,
      height: 1,
      area: 1,
    });

    const result = remapElementNameReferences(child, new Map([['Wall (S)', 'Wall (E)']]));

    expect(result).not.toBe(child);
    expect(result.parent_element).toBe('Wall (E)');
    expect(result._v).toBe(1);
  });

  it('remaps MVHR duct parent references', () => {
    const duct = makeElement({
      id: 'duct',
      name: 'Supply duct',
      type: 'MechanicalVentilationDuctwork',
      duct_type: 'supply',
      length: 1,
      parent_element: 'MVHR 1',
      coordinates: [{ x: 0, y: 0, z: 2.4 }, { x: 1, y: 0, z: 2.4 }],
    } as Partial<Element> & { id: string; name: string });

    const result = remapElementNameReferences(duct, new Map([['MVHR 1', 'Ground floor MVHR']]));

    expect(result).not.toBe(duct);
    expect(result.parent_element).toBe('Ground floor MVHR');
    expect(result._v).toBe(1);
  });

  it('remaps known dormer bundle name references', () => {
    const anchor = makeElement({
      id: 'anchor',
      name: 'Main Roof Dormer Front Wall',
      extra_json: {
        dormer_bundle: {
          host_element_name: 'Main Roof',
          anchor_name: 'Main Roof Dormer Front Wall',
          roof_name: 'Main Roof Dormer Roof Left',
          roof_names: ['Main Roof Dormer Roof Left', 'Main Roof Dormer Roof Right'],
          window_name: 'Main Roof Dormer Window',
          cheek_wall_names: ['Main Roof Dormer Left Cheek', 'Main Roof Dormer Right Cheek'],
          bundle_id: 'bundle-1',
        },
      },
    });

    const result = remapElementNameReferences(anchor, new Map([
      ['Main Roof', 'Roof (S)'],
      ['Main Roof Dormer Front Wall', 'Dormer Wall'],
      ['Main Roof Dormer Roof Left', 'Dormer Roof L'],
      ['Main Roof Dormer Roof Right', 'Dormer Roof R'],
      ['Main Roof Dormer Window', 'Dormer Window'],
      ['Main Roof Dormer Left Cheek', 'Dormer Left Cheek'],
      ['Main Roof Dormer Right Cheek', 'Dormer Right Cheek'],
    ]));

    const bundle = result.extra_json?.dormer_bundle as Record<string, unknown>;
    expect(bundle.host_element_name).toBe('Roof (S)');
    expect(bundle.anchor_name).toBe('Dormer Wall');
    expect(bundle.roof_name).toBe('Dormer Roof L');
    expect(bundle.roof_names).toEqual(['Dormer Roof L', 'Dormer Roof R']);
    expect(bundle.window_name).toBe('Dormer Window');
    expect(bundle.cheek_wall_names).toEqual(['Dormer Left Cheek', 'Dormer Right Cheek']);
    expect(bundle.bundle_id).toBe('bundle-1');
  });

  it('remaps the host wall of a bay or conservatory bundle member', () => {
    const side = makeElement({
      id: 'side',
      name: 'Bay 1 left side',
      extra_json: { hemie_bundle: { kind: 'bay', bundle_id: 'bay-1', role: 'left-wall', host_wall: 'Wall (S)' } },
    });

    const result = remapElementNameReferences(side, new Map([['Wall (S)', 'Front wall']]));

    expect(result.extra_json?.hemie_bundle).toEqual({ kind: 'bay', bundle_id: 'bay-1', role: 'left-wall', host_wall: 'Front wall' });
  });

  it('a wall rename moves a roof part’s edge types, slope pitches, Room position, Room over and the wall in every member’s role', () => {
    const wall = makeElement({ id: 'wall', name: 'Wall (S)' });
    const tag = (role: string, extra = {}) => ({ extra_json: { hemie_bundle: { kind: 'roof', bundle_id: 'roof-0', role, ...extra } } });
    const anchor = makeElement({ id: 'a', name: 'Roof 1 Wall (S) slope', ...tag('slope:Wall (S)', { parameters: { level: 0, at: { x: 1, y: 1 }, edges: { 'Wall (S)': 'gable', 'Wall (N)': 'eaves' }, edgePitch: { 'Wall (S)': 30 }, roomPosition: 'Wall (S)', roomWing: 'Wall (S)' } }) });
    const upper = makeElement({ id: 'b', name: 'Roof 1 Wall (S) upper slope 2', ...tag('slope:Wall (S):upper:2') });
    const other = makeElement({ id: 'c', name: 'Roof 1 Wall (N) slope', ...tag('slope:Wall (N)') });
    const over = makeElement({ id: 'd', name: 'Roof 1 Wall (S) slope over ceiling', ...tag('over:Wall (S)') });
    const voidSlope = makeElement({ id: 'e', name: 'Roof 1 Wall (S) void slope', ...tag('void:Wall (S)') });
    const knee = makeElement({ id: 'f', name: 'Wall (S) knee wall', ...tag('knee:Wall (S):set-in') });
    const elementsById = { wall: { ...wall, name: 'Front wall' }, a: anchor, b: upper, c: other, d: over, e: voidSlope, f: knee };

    const result = applyElementRenamePlanToElementsById(elementsById, ['a', 'b', 'c', 'd', 'e', 'f'], [{ elementId: 'wall', from: 'Wall (S)', to: 'Front wall' }]);

    const bundle = (id: string) => result.elementsById[id].extra_json?.hemie_bundle as { role: string; parameters?: { edges: Record<string, string> } };
    expect(bundle('a').role).toBe('slope:Front wall');
    expect(bundle('a').parameters?.edges).toEqual({ 'Front wall': 'gable', 'Wall (N)': 'eaves' });
    expect(bundle('a').parameters).toMatchObject({ edgePitch: { 'Front wall': 30 }, roomPosition: 'Front wall', roomWing: 'Front wall' });
    expect(bundle('b').role).toBe('slope:Front wall:upper:2');
    expect(['d', 'e', 'f'].map((id) => bundle(id).role)).toEqual(['over:Front wall', 'void:Front wall', 'knee:Front wall:set-in']);
    expect(result.elementsById.c).toBe(other);
  });

  it('a wall rename moves the wall in a roof part’s glazing, loft and cheek roles, and in the roof a covered bay keeps', () => {
    const roof = (role: string) => makeElement({ id: role, name: role, extra_json: { hemie_bundle: { kind: 'roof', bundle_id: 'roof-0', role } } });
    const map = new Map([['Bay 1 front', 'Porch']]);
    const role = (from: string) => (remapElementNameReferences(roof(from), map).extra_json?.hemie_bundle as { role: string }).role;
    expect(['glazing:Bay 1 front:upper:2', 'loft:Bay 1 front', 'cheek:Bay 1 front', 'slope:Bay 1 front:plane 2'].map(role))
      .toEqual(['glazing:Porch:upper:2', 'loft:Porch', 'cheek:Porch', 'slope:Porch:plane 2']);

    const coveredRoof = { level: 0, at: { x: 1, y: 1 }, edges: { 'Bay 1 front': 'gable' }, edgePitch: { 'Bay 1 front': 30 } };
    const bay = makeElement({ id: 'b', name: 'Bay 1 front', extra_json: { hemie_bundle: { kind: 'bay', bundle_id: 'bay-1', role: 'front-wall', host_wall: 'Wall (S)', parameters: { centre: 3, coveredRoof } } } });
    expect((remapElementNameReferences(bay, map).extra_json?.hemie_bundle as { parameters: unknown }).parameters)
      .toEqual({ centre: 3, coveredRoof: { level: 0, at: { x: 1, y: 1 }, edges: { Porch: 'gable' }, edgePitch: { Porch: 30 } } });
  });

  it('remaps wet emitter distribution system references', () => {
    const emitter = makeElement({
      id: 'emitter',
      name: 'Radiator',
      type: 'WetEmitter',
      subcategory: 'radiator',
      unit_number: 1,
      space_heat_system: 'Living circuit',
    } as Partial<Element> & { id: string; name: string });

    const result = remapElementNameReferences(emitter, new Map([['Living circuit', 'F1 Living circuit']]));

    expect(result).not.toBe(emitter);
    expect((result as { space_heat_system?: string }).space_heat_system).toBe('F1 Living circuit');
    expect(result._v).toBe(1);
  });

  it('remaps MVHR terminal unit and mounted host references', () => {
    const terminal = makeElement({
      id: 'terminal',
      name: 'Intake terminal',
      type: 'MechanicalVentilationTerminal',
      terminal_type: 'intake',
      parent_element: 'MVHR 1',
      host_element: 'North wall',
      coordinates: [{ x: 0, y: 0, z: 2.4 }],
    } as Partial<Element> & { id: string; name: string });

    const result = remapElementNameReferences(terminal, new Map([
      ['MVHR 1', 'Ground floor MVHR'],
      ['North wall', 'F1 North wall'],
    ]));

    expect(result).not.toBe(terminal);
    expect(result.parent_element).toBe('Ground floor MVHR');
    expect((result as { host_element?: string }).host_element).toBe('F1 North wall');
    expect(result._v).toBe(1);
  });

  it.each([
    {
      label: 'wall only',
      plan: [{ elementId: 'wall', from: 'Shared', to: 'Wall A', zoneId: 'zone-1', type: 'BuildingElementOpaque' }],
      parent: 'Shared',
      host: 'Wall A',
    },
    {
      label: 'MVHR only',
      plan: [{ elementId: 'mvhr', from: 'Shared', to: 'MVHR A', type: 'MechanicalVentilation' }],
      parent: 'MVHR A',
      host: 'Shared',
    },
    {
      label: 'both elements',
      plan: [
        { elementId: 'wall', from: 'Shared', to: 'Wall A', zoneId: 'zone-1', type: 'BuildingElementOpaque' },
        { elementId: 'mvhr', from: 'Shared', to: 'MVHR A', type: 'MechanicalVentilation' },
      ],
      parent: 'MVHR A',
      host: 'Wall A',
    },
  ])('keeps terminal parent and host remaps relation-specific when names collide ($label)', ({ plan, parent, host }) => {
    const renamedWall = plan.some((entry) => entry.elementId === 'wall');
    const renamedMvhr = plan.some((entry) => entry.elementId === 'mvhr');
    const result = applyElementRenamePlanToElementsById(
      {
        wall: makeElement({ id: 'wall', name: renamedWall ? 'Wall A' : 'Shared', zoneId: 'zone-1' }),
        mvhr: makeElement({ id: 'mvhr', name: renamedMvhr ? 'MVHR A' : 'Shared', type: 'MechanicalVentilation' }),
        terminal: makeElement({
          id: 'terminal',
          name: 'Terminal',
          type: 'MechanicalVentilationTerminal',
          zoneId: 'zone-1',
          parent_element: 'Shared',
          host_element: 'Shared',
        }),
      },
      ['wall', 'mvhr', 'terminal'],
      plan,
    );

    expect(result.elementsById.terminal.parent_element).toBe(parent);
    expect((result.elementsById.terminal as Element & { host_element?: string }).host_element).toBe(host);
  });

  it('returns the same element when no references match', () => {
    const element = makeElement({
      id: 'wall',
      name: 'Wall',
      parent_element: null,
      extra_json: { dormer_bundle: { host_element_name: 'Other Roof' } },
    });

    expect(remapElementNameReferences(element, new Map([['Wall', 'Wall 2']]))).toBe(element);
  });

  it('applies remaps across an elementsById collection', () => {
    const host = makeElement({ id: 'host', name: 'Wall (S)' });
    const child = makeElement({
      id: 'child',
      name: 'Window',
      type: 'BuildingElementTransparent',
      parent_element: 'Wall (S)',
      width: 1,
      height: 1,
      area: 1,
    });
    const elementsById = { host, child };

    const result = applyElementNameMapToElementsById(
      elementsById,
      ['host', 'child'],
      new Map([['Wall (S)', 'Wall (E)']]),
    );

    expect(result.changed).toBe(true);
    expect(result.elementsById.host).toBe(host);
    expect(result.elementsById.child.parent_element).toBe('Wall (E)');
    expect(result.elementsById).not.toBe(elementsById);
  });

  it('remaps duplicate old parent names by source zone when the target element is known', () => {
    const groundHost = makeElement({ id: 'ground-host', name: 'Wall (S)', zoneId: 'ground-zone' });
    const firstHost = makeElement({ id: 'first-host', name: 'Wall (S)', zoneId: 'first-zone' });
    const groundWindow = makeElement({
      id: 'ground-window',
      name: 'Window',
      zoneId: 'ground-zone',
      type: 'BuildingElementTransparent',
      parent_element: 'Wall (S)',
    });
    const firstWindow = makeElement({
      id: 'first-window',
      name: 'Window',
      zoneId: 'first-zone',
      type: 'BuildingElementTransparent',
      parent_element: 'Wall (S)',
    });
    const elementsById = {
      'ground-host': { ...groundHost, name: 'F1 Wall (S)' },
      'first-host': { ...firstHost, name: 'F2 Wall (S)' },
      'ground-window': groundWindow,
      'first-window': firstWindow,
    };

    const result = applyElementRenamePlanToElementsById(
      elementsById,
      ['ground-host', 'first-host', 'ground-window', 'first-window'],
      [
        { elementId: 'ground-host', from: 'Wall (S)', to: 'F1 Wall (S)', zoneId: 'ground-zone', type: 'BuildingElementOpaque' },
        { elementId: 'first-host', from: 'Wall (S)', to: 'F2 Wall (S)', zoneId: 'first-zone', type: 'BuildingElementOpaque' },
      ],
    );

    expect(result.changed).toBe(true);
    expect(result.warnings).toHaveLength(0);
    expect(result.elementsById['ground-window'].parent_element).toBe('F1 Wall (S)');
    expect(result.elementsById['first-window'].parent_element).toBe('F2 Wall (S)');
  });

  it('leaves ambiguous duplicate references unchanged when no source scope resolves them', () => {
    const orphan = makeElement({
      id: 'orphan',
      name: 'Window',
      type: 'BuildingElementTransparent',
      parent_element: 'Wall (S)',
    });
    const elementsById = { orphan };

    const result = applyElementRenamePlanToElementsById(
      elementsById,
      ['orphan'],
      [
        { elementId: 'ground-host', from: 'Wall (S)', to: 'F1 Wall (S)', zoneId: 'ground-zone', type: 'BuildingElementOpaque' },
        { elementId: 'first-host', from: 'Wall (S)', to: 'F2 Wall (S)', zoneId: 'first-zone', type: 'BuildingElementOpaque' },
      ],
    );

    expect(result.changed).toBe(false);
    expect(result.warnings).toHaveLength(1);
    expect(result.elementsById.orphan.parent_element).toBe('Wall (S)');
  });

  it('only builds name-only maps for unambiguous external links', () => {
    const elementsById = {
      a: makeElement({ id: 'a', name: 'F1 Wall (S)' }),
      b: makeElement({ id: 'b', name: 'F2 Wall (S)' }),
      c: makeElement({ id: 'c', name: 'Door' }),
    };

    const result = buildUnambiguousElementNameMap(
      [
        { elementId: 'a', from: 'Wall (S)', to: 'F1 Wall (S)', zoneId: 'z0', type: 'BuildingElementOpaque' },
        { elementId: 'b', from: 'Wall (S)', to: 'F2 Wall (S)', zoneId: 'z1', type: 'BuildingElementOpaque' },
        { elementId: 'c', from: 'Old Door', to: 'Door', zoneId: 'z0', type: 'BuildingElementTransparent' },
      ],
      elementsById,
      ['a', 'b', 'c'],
    );

    expect(result.nameMap.get('Wall (S)')).toBeUndefined();
    expect(result.nameMap.get('Old Door')).toBe('Door');
    expect(result.skippedAmbiguousNameCount).toBe(1);
  });

  it('does not retarget an unrenamed same-name parent in another zone', () => {
    const renamedHost = makeElement({ id: 'renamed-host', name: 'Zone A Wall', zoneId: 'zone-a' });
    const unchangedHost = makeElement({ id: 'unchanged-host', name: 'Wall', zoneId: 'zone-b' });
    const zoneAWindow = makeElement({
      id: 'zone-a-window',
      name: 'Zone A Window',
      zoneId: 'zone-a',
      type: 'BuildingElementTransparent',
      parent_element: 'Wall',
    });
    const zoneBWindow = makeElement({
      id: 'zone-b-window',
      name: 'Zone B Window',
      zoneId: 'zone-b',
      type: 'BuildingElementTransparent',
      parent_element: 'Wall',
    });

    const result = applyElementRenamePlanToElementsById(
      {
        'renamed-host': renamedHost,
        'unchanged-host': unchangedHost,
        'zone-a-window': zoneAWindow,
        'zone-b-window': zoneBWindow,
      },
      ['renamed-host', 'unchanged-host', 'zone-a-window', 'zone-b-window'],
      [{ elementId: 'renamed-host', from: 'Wall', to: 'Zone A Wall', zoneId: 'zone-a' }],
    );

    expect(result.elementsById['zone-a-window'].parent_element).toBe('Zone A Wall');
    expect(result.elementsById['zone-b-window'].parent_element).toBe('Wall');
  });

  it('does not expose a global map while an old name remains in the document', () => {
    const result = buildUnambiguousElementNameMap(
      [{ elementId: 'a', from: 'Wall', to: 'Zone A Wall', zoneId: 'z0' }],
      {
        a: makeElement({ id: 'a', name: 'Zone A Wall', zoneId: 'z0' }),
        b: makeElement({ id: 'b', name: 'Wall', zoneId: 'z1' }),
      },
      ['a', 'b'],
    );

    expect(result.nameMap.has('Wall')).toBe(false);
    expect(result.skippedAmbiguousNameCount).toBe(1);
  });

  it('does not treat a renamed chained target as an identity owner', () => {
    const result = applyElementRenamePlanToElementsById(
      {
        first: makeElement({ id: 'first', name: 'F1 Wall', zoneId: 'zone-1' }),
        second: makeElement({ id: 'second', name: 'F2 Wall', zoneId: 'zone-1' }),
        window: makeElement({
          id: 'window',
          name: 'Window',
          zoneId: 'zone-1',
          type: 'BuildingElementTransparent',
          parent_element: 'F1 Wall',
        }),
      },
      ['first', 'second', 'window'],
      [
        { elementId: 'first', from: 'F0 Wall', to: 'F1 Wall', zoneId: 'zone-1' },
        { elementId: 'second', from: 'F1 Wall', to: 'F2 Wall', zoneId: 'zone-1' },
      ],
    );

    expect(result.elementsById.window.parent_element).toBe('F2 Wall');
  });

  it('remaps a hosted child when its parent is renamed and moved zones together', () => {
    const result = applyElementRenamePlanToElementsById(
      {
        wall: makeElement({
          id: 'wall',
          name: 'Destination Wall',
          zoneId: 'destination-zone',
        }),
        destinationWall: makeElement({
          id: 'destination-wall',
          name: 'Shared Wall',
          zoneId: 'destination-zone',
        }),
        window: makeElement({
          id: 'window',
          name: 'Window',
          type: 'BuildingElementTransparent',
          zoneId: 'source-zone',
          parent_element: 'Shared Wall',
        }),
      },
      ['wall', 'destinationWall', 'window'],
      [{
        elementId: 'wall',
        from: 'Shared Wall',
        to: 'Destination Wall',
        zoneId: 'source-zone',
        type: 'BuildingElementOpaque',
      }],
    );

    expect(result.elementsById.window.parent_element).toBe('Destination Wall');
  });
});
