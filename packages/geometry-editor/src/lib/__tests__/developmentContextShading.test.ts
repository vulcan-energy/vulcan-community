// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { CONTEXT_SHADING_DEFAULT_CENTRE } from '../contextShadingGeometry';
import type { ContextShading, Element, Zone } from '../../geometry/types';
import {
  DEVELOPMENT_CONTEXT_SHADING_META_KEY,
  isContextGeneratedElement,
  resolveDevelopmentModelVerticalContext,
  syncDevelopmentContextShadingElements,
} from '../developmentContextShading';
import { deriveFloorsFromElements } from '../floorDerivation';

const zone: Zone = {
  id: 'zone',
  name: 'Living',
  floorArea: 16,
  height: 2.4,
  volume: 38.4,
};


function ground(id: string, name: string, x0: number, y0: number, x1: number, y1: number, z = 0): Element {
  return {
    id,
    name,
    type: 'BuildingElementGround',
    zoneId: zone.id,
    width: Math.abs(x1 - x0),
    height: Math.abs(y1 - y0),
    area: Math.abs((x1 - x0) * (y1 - y0)),
    total_area: Math.abs((x1 - x0) * (y1 - y0)),
    perimeter: 2 * (Math.abs(x1 - x0) + Math.abs(y1 - y0)),
    floor_type: 'Slab_no_edge_insulation',
    parent_element: null,
    coordinates: [
      { x: x0, y: y0, z },
      { x: x1, y: y0, z },
      { x: x1, y: y1, z },
      { x: x0, y: y1, z },
    ],
  } as Element;
}

function wall(id: string, name: string, x0: number, y0: number, x1: number, y1: number, height = 2.4, baseHeight = 0): Element {
  return {
    id,
    name,
    type: 'BuildingElementOpaque',
    zoneId: zone.id,
    area: Math.hypot(x1 - x0, y1 - y0) * height,
    pitch: 90,
    width: Math.hypot(x1 - x0, y1 - y0),
    height,
    orientation360: 0,
    base_height: baseHeight,
    is_unheated_pitched_roof: false,
    is_external_door: false,
    parent_element: null,
    coordinates: [
      { x: x0, y: y0, z: 0 },
      { x: x1, y: y1, z: 0 },
    ],
  } as Element;
}

function contextShading(
  id: string,
  name: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  height = 4,
  shadingType: 'obstacle' | 'overhang' = 'obstacle',
): Element {
  return {
    id,
    name,
    type: 'ContextShading',
    shading_type: shadingType,
    start_angle: 0,
    end_angle: 0,
    distance: 0,
    height,
    parent_element: 'Source Ground',
    coordinates: [
      { x: x0, y: y0, z: 0 },
      { x: x1, y: y0, z: 0 },
      { x: x1, y: y1, z: 0 },
      { x: x0, y: y1, z: 0 },
    ],
  } as Element;
}

function contextModel(stem: string, elements: Element[]) {
  return {
    stem,
    elements,
    zones: [zone],
    floors: deriveFloorsFromElements(elements),
  };
}

const isContextShading = (element: Element): element is ContextShading => element.type === 'ContextShading';

/** The element as a Context Shading object; throws for anything else, as the property reads it replaces did for a missing one. */
function contextShadingOf(element: Element | undefined): ContextShading {
  if (element?.type !== 'ContextShading') throw new Error('Expected a Context Shading object');
  return element;
}

// The record the Development sync stores on an object it wrote.
const syncRecord = (element: Element) =>
  element.extra_json?.[DEVELOPMENT_CONTEXT_SHADING_META_KEY] as Record<string, unknown> | undefined;

describe('developmentContextShading', () => {
  it('derives floors from context model coordinate z values', () => {
    const floors = deriveFloorsFromElements([
      ground('g0', 'Ground', 0, 0, 4, 4, 0),
      ground('g2', 'Second', 0, 0, 4, 4, 2),
    ]);
    expect(floors.map((floor) => floor.zIndex)).toEqual([0, 2]);
  });

  it('uses ventilation zone base height as vertical placement when local fabric starts at zero', () => {
    const elements = [
      ground('source-ground', 'Source Ground', 8, 0, 12, 4),
      wall('source-wall', 'Source Wall', 8, 0, 12, 0, 2.7),
    ];
    const vertical = resolveDevelopmentModelVerticalContext({
      elements,
      zones: [zone],
      floors: deriveFloorsFromElements(elements),
      complianceSettings: {
        Ventilation_ventilation_zone_base_height: 3.1,
      },
    });
    expect(vertical.baseM).toBe(3.1);
    expect(vertical.topM).toBe(5.8);
    expect(vertical.source).toBe('ventilation_zone_base_height');
  });

  it('creates an idempotent generated ContextShading object for a neighbouring model', () => {
    const activeGround = ground('active-ground', 'Active Ground', 0, 0, 4, 4);
    const sourceElements = [
      ground('source-ground', 'Source Ground', 8, 0, 12, 4),
      wall('source-wall', 'Source Wall', 8, 0, 12, 0, 2.7),
    ];
    const first = syncDevelopmentContextShadingElements({
      projectId: 'project',
      activeStem: 'plot-a',
      elementsById: { [activeGround.id]: activeGround },
      elementIds: [activeGround.id],
      zones: [zone],
      floors: deriveFloorsFromElements([activeGround]),
      contextModels: [contextModel('plot-b', sourceElements)],
    });

    expect(first.changed).toBe(true);
    expect(first.generatedCount).toBe(1);
    const generated = Object.values(first.elementsById).find(isContextShading)!;
    expect(generated).toBeDefined();
    expect(generated.parent_element).toBe(CONTEXT_SHADING_DEFAULT_CENTRE);
    expect(generated.distance).toBe(4);
    expect(generated.height).toBe(2.7);
    expect(syncRecord(generated)?.sourceStem).toBe('plot-b');

    const second = syncDevelopmentContextShadingElements({
      projectId: 'project',
      activeStem: 'plot-a',
      elementsById: first.elementsById,
      elementIds: first.elementIds,
      zones: [zone],
      floors: deriveFloorsFromElements([activeGround]),
      contextModels: [{
        stem: 'plot-b',
        elements: sourceElements,
        zones: [zone],
        floors: deriveFloorsFromElements(sourceElements),
      }],
    });
    expect(second.changed).toBe(false);
  });

  it('keeps a new model\'s copies when it is saved under a name: no value changes', () => {
    const activeGround = ground('active-ground', 'Active Ground', 0, 0, 4, 4);
    const sourceElements = [
      ground('source-ground', 'Source Ground', 8, 0, 12, 4),
      wall('source-wall', 'Source Wall', 8, 0, 12, 0, 2.7),
    ];
    const first = syncDevelopmentContextShadingElements({
      projectId: 'project',
      activeStem: 'draft_model',
      elementsById: { [activeGround.id]: activeGround },
      elementIds: [activeGround.id],
      zones: [zone],
      floors: deriveFloorsFromElements([activeGround]),
      contextModels: [contextModel('plot-b', sourceElements)],
    });
    const draftGenerated = Object.values(first.elementsById).find(isContextShading)!;
    expect(syncRecord(draftGenerated)?.activeStem).toBe('draft_model');

    const renamed = syncDevelopmentContextShadingElements({
      projectId: 'project',
      activeStem: 'plot-new',
      elementsById: first.elementsById,
      elementIds: first.elementIds,
      zones: [zone],
      floors: deriveFloorsFromElements([activeGround]),
      contextModels: [contextModel('plot-b', sourceElements)],
    });
    const generated = Object.values(renamed.elementsById)
      .filter(isContextShading);

    expect(generated).toHaveLength(1);
    expect(generated[0]).toBe(draftGenerated);
    expect(renamed.changed).toBe(false);
  });

  it('skips footprint shading when a sibling model has no explicit or derived height', () => {
    const activeGround = ground('active-ground', 'Active Ground', 0, 0, 4, 4);
    const sourceGround = ground('source-ground', 'Source Ground', 8, 0, 12, 4);

    const result = syncDevelopmentContextShadingElements({
      projectId: 'project',
      activeStem: 'plot-a',
      elementsById: { [activeGround.id]: activeGround },
      elementIds: [activeGround.id],
      zones: [zone],
      floors: deriveFloorsFromElements([activeGround]),
      contextModels: [{
        stem: 'plot-b',
        elements: [sourceGround],
        zones: [],
        floors: deriveFloorsFromElements([sourceGround]),
      }],
    });

    expect(result.changed).toBe(false);
    expect(result.generatedCount).toBe(0);
    expect(result.skippedUnknownHeightCount).toBe(1);
  });

  it('skips overlapping model footprints on the same or different storeys', () => {
    const activeGround = ground('active-ground', 'Active Ground', 0, 0, 4, 4);
    const overlappingSource = [
      ground('source-ground', 'Source Ground', 0, 0, 4, 4),
      wall('source-wall', 'Source Wall', 0, 0, 4, 0, 2.4),
    ];

    const sameFloor = syncDevelopmentContextShadingElements({
      projectId: 'project',
      activeStem: 'plot-a',
      elementsById: { [activeGround.id]: activeGround },
      elementIds: [activeGround.id],
      zones: [zone],
      floors: deriveFloorsFromElements([activeGround]),
      contextModels: [{
        stem: 'plot-b',
        elements: overlappingSource,
        zones: [zone],
        floors: deriveFloorsFromElements(overlappingSource),
      }],
    });
    expect(sameFloor.generatedCount).toBe(0);
    expect(sameFloor.skippedSameFloorOverlapCount).toBe(1);

    const stacked = syncDevelopmentContextShadingElements({
      projectId: 'project',
      activeStem: 'plot-a',
      elementsById: { [activeGround.id]: activeGround },
      elementIds: [activeGround.id],
      zones: [zone],
      floors: deriveFloorsFromElements([activeGround]),
      contextModels: [{
        stem: 'plot-b',
        elements: overlappingSource,
        zones: [zone],
        floors: deriveFloorsFromElements(overlappingSource),
        metadata: {
          globalOrientationOffset: 0,
          guideOverlay: null,
          guideOverlayByFloor: {},
          guideOverlaySourceByFloor: {},
          vulcanCsvVersion: 6, vulcanWriter: 0,
          designFactsStated: true,
          typedHeightIsCeiling: true,
          hostDocumentMetadata: {},
          floorHeightOverrides: [],
          floorBaseHeightOverrides: [],
          floorZones: [],
          droppedValues: [],
          removedRows: [],
          removedBridgeRows: [],
          namedRows: [],
          developmentLeftOutStems: [],
          complianceSettings: {
            Ventilation_ventilation_zone_base_height: 3,
          },
        },
      }],
    });
    const generated = Object.values(stacked.elementsById).find(isContextShading);
    expect(stacked.generatedCount).toBe(0);
    expect(generated).toBeUndefined();
  });

  it('regenerates an edited project footprint shading object on sync', () => {
    const activeGround = ground('active-ground', 'Active Ground', 0, 0, 4, 4);
    const sourceElements = [
      ground('source-ground', 'Source Ground', 8, 0, 12, 4),
      wall('source-wall', 'Source Wall', 8, 0, 12, 0, 2.4),
    ];
    const first = syncDevelopmentContextShadingElements({
      projectId: 'project',
      activeStem: 'plot-a',
      elementsById: { [activeGround.id]: activeGround },
      elementIds: [activeGround.id],
      zones: [zone],
      floors: deriveFloorsFromElements([activeGround]),
      contextModels: [{
        stem: 'plot-b',
        elements: sourceElements,
        zones: [zone],
        floors: deriveFloorsFromElements(sourceElements),
      }],
    });
    const generated = Object.values(first.elementsById).find((element) => element.type === 'ContextShading')!;
    const manuallyEdited = {
      ...generated,
      distance: 99,
    } as Element;
    const second = syncDevelopmentContextShadingElements({
      projectId: 'project',
      activeStem: 'plot-a',
      elementsById: {
        ...first.elementsById,
        [generated.id]: manuallyEdited,
      },
      elementIds: first.elementIds,
      zones: [zone],
      floors: deriveFloorsFromElements([activeGround]),
      contextModels: [{
        stem: 'plot-b',
        elements: sourceElements,
        zones: [zone],
        floors: deriveFloorsFromElements(sourceElements),
      }],
    });

    expect(second.changed).toBe(true);
    expect(contextShadingOf(second.elementsById[generated.id]).distance).toBe(contextShadingOf(generated).distance);
  });

  it('shares explicit sibling ContextShading by default and recomputes parent-relative geometry', () => {
    const activeGround = ground('active-ground', 'Active Ground', 0, 0, 4, 4);
    const sourceElements = [
      ground('source-ground', 'Source Ground', 8, 0, 12, 4),
      wall('source-wall', 'Source Wall', 8, 0, 12, 0, 2.4),
      contextShading('source-tree', 'Tree belt', 20, 0, 22, 4, 6.5, 'overhang'),
    ];

    const result = syncDevelopmentContextShadingElements({
      projectId: 'project',
      activeStem: 'plot-a',
      elementsById: { [activeGround.id]: activeGround },
      elementIds: [activeGround.id],
      zones: [zone],
      floors: deriveFloorsFromElements([activeGround]),
      contextModels: [{
        stem: 'plot-b',
        elements: sourceElements,
        zones: [zone],
        floors: deriveFloorsFromElements(sourceElements),
      }],
    });

    const generated = Object.values(result.elementsById)
      .filter(isContextShading);
    const sharedContext = generated.find((element) => syncRecord(element)?.sharedId)!;

    expect(result.generatedCount).toBe(2);
    expect(sharedContext).toBeDefined();
    expect(sharedContext.name).toBe('Project context - plot-b - Tree belt');
    expect(sharedContext.shading_type).toBe('overhang');
    expect(sharedContext.parent_element).toBe(CONTEXT_SHADING_DEFAULT_CENTRE);
    expect(sharedContext.height).toBe(6.5);
    expect(sharedContext.distance).toBe(16);
    expect(sharedContext.start_angle).not.toBe(0);
    // A copy is the drawing plot's: read-only here.
    expect(isContextGeneratedElement(sharedContext)).toBe(true);
    expect(syncRecord(sharedContext)?.sourceKind).toBeUndefined();
    expect(syncRecord(sharedContext)?.sharedId).toMatch(/^ctx-/);
    expect(syncRecord(sharedContext)?.sourceElementId).toBe('Tree belt');
    expect(syncRecord(sharedContext)?.sourceStem).toBe('plot-b');
  });

  it('copies no object its own plot leaves out of the run: included, it is copied; left out again, the copy goes', () => {
    const activeGround = ground('active-ground', 'Active Ground', 0, 0, 4, 4);
    const sync = (inRun: boolean, elementsById: Record<string, Element>) => {
      const tree = { ...contextShading('source-tree', 'Tree 1', 20, 0, 22, 4, 6.5), extra_json: { _shading_kind: 'tree', _in_run: inRun } };
      const sourceElements = [ground('source-ground', 'Source Ground', 8, 0, 12, 4), wall('source-wall', 'Source Wall', 8, 0, 12, 0, 2.4), tree];
      return syncDevelopmentContextShadingElements({
        projectId: 'project', activeStem: 'plot-a',
        elementsById, elementIds: Object.keys(elementsById), zones: [zone],
        floors: deriveFloorsFromElements([activeGround]),
        contextModels: [{ stem: 'plot-b', elements: sourceElements, zones: [zone], floors: deriveFloorsFromElements(sourceElements) }],
      }).elementsById;
    };
    const names = (byId: Record<string, Element>) => Object.values(byId).filter(isContextShading).map((element) => element.name);
    const start = { [activeGround.id]: activeGround };
    expect(names(sync(false, start))).not.toContain('Project context - plot-b - Tree 1');
    const included = sync(true, start);
    expect(names(included)).toContain('Project context - plot-b - Tree 1');
    expect(names(sync(false, included))).not.toContain('Project context - plot-b - Tree 1');
  });

  it('copies sibling ContextShading unless its outline overlaps the active dwelling footprint', () => {
    const at = (points: number[][]) => points.map(([x, y]) => ({ x, y, z: 0 }));
    const sync = (activePoints: number[][], contextPoints: number[][]) => {
      const active = { ...ground('active-ground', 'Active Ground', 0, 0, 1, 1), coordinates: at(activePoints) } as Element;
      const context = { ...contextShading('source-context', 'Neighbour', 0, 0, 1, 1), coordinates: at(contextPoints) } as Element;
      const result = syncDevelopmentContextShadingElements({
        projectId: 'project',
        activeStem: 'plot-a',
        elementsById: { [active.id]: active },
        elementIds: [active.id],
        zones: [zone],
        floors: deriveFloorsFromElements([active]),
        contextModels: [contextModel('plot-b', [ground('source-ground', 'Source Ground', 40, 0, 44, 4), context])],
      });
      const copied = Object.values(result.elementsById)
        .some((element) => syncRecord(element)?.sourceElementId === 'Neighbour');
      return { copied, skipped: result.skippedContextOverlapCount };
    };
    const lShape = [[0, 0], [6, 0], [6, 2], [2, 2], [2, 6], [0, 6]];
    const diamond = [[3, 0], [6, 3], [3, 6], [0, 3]];
    // In the notch of an L, by the corner of a dwelling rotated 45 degrees, and wrapped around it:
    // each bounding box overlaps the dwelling, but the outline does not.
    expect(sync(lShape, [[3, 3], [5, 3], [5, 5], [3, 5]])).toEqual({ copied: true, skipped: 0 });
    expect(sync(diamond, [[0, 0], [1, 0], [1, 1], [0, 1]])).toEqual({ copied: true, skipped: 0 });
    expect(sync([[2, 2], [4, 2], [4, 4], [2, 4]], [[0, 0], [6, 0], [6, 6], [5, 6], [5, 1], [1, 1], [1, 6], [0, 6]]))
      .toEqual({ copied: true, skipped: 0 });
    expect(sync(lShape, [[1, 1], [3, 1], [3, 3], [1, 3]])).toEqual({ copied: false, skipped: 1 });
  });

  it("leaves the model's own Context Shading as drawn: the sync marks nothing on it", () => {
    const activeGround = ground('active-ground', 'Active Ground', 0, 0, 4, 4);
    const activeContext = contextShading('active-tree', 'Tree belt', 20, 0, 22, 4, 6.5);

    const result = syncDevelopmentContextShadingElements({
      projectId: 'project',
      activeStem: 'plot-a',
      elementsById: {
        [activeGround.id]: activeGround,
        [activeContext.id]: activeContext,
      },
      elementIds: [activeGround.id, activeContext.id],
      zones: [zone],
      floors: deriveFloorsFromElements([activeGround, activeContext]),
      contextModels: [],
    });

    expect(result.changed).toBe(false);
    expect(result.elementsById[activeContext.id]).toBe(activeContext);
  });

  it('leaves out the plots the model names, with every object they give', () => {
    const activeGround = ground('active-ground', 'Active Ground', 0, 0, 4, 4);
    const plotB = [ground('source-ground', 'Source Ground', 8, 0, 12, 4), wall('source-wall', 'Source Wall', 8, 0, 12, 0, 2.4),
      contextShading('source-tree', 'Tree belt', 20, 0, 22, 4, 6.5)];
    const args = {
      projectId: 'project',
      activeStem: 'plot-a',
      zones: [zone],
      floors: deriveFloorsFromElements([activeGround]),
      contextModels: [contextModel('plot-b', plotB)],
    };
    const first = syncDevelopmentContextShadingElements({ ...args, elementsById: { [activeGround.id]: activeGround }, elementIds: [activeGround.id] });
    expect(first.generatedCount).toBe(2);
    const leftOut = syncDevelopmentContextShadingElements({ ...args, elementsById: first.elementsById, elementIds: first.elementIds, leftOutStems: ['plot-b'] });
    expect(leftOut.generatedCount).toBe(0);
    expect(leftOut.elementIds).toEqual([activeGround.id]);
  });

  it('deduplicates explicit sibling ContextShading and regenerates edited generated shading', () => {
    const activeGround = ground('active-ground', 'Active Ground', 0, 0, 4, 4);
    const sourceContext = contextShading('source-tree', 'Tree belt', 20, 0, 22, 4, 6.5);
    const sourceBElements = [ground('source-ground-b', 'Source Ground B', 8, 0, 12, 4), sourceContext];
    const sourceCElements = [
      ground('source-ground-c', 'Source Ground C', 13, 0, 17, 4),
      contextShading('source-tree-copy', 'Tree belt copy', 20, 0, 22, 4, 6.5),
    ];
    const first = syncDevelopmentContextShadingElements({
      projectId: 'project',
      activeStem: 'plot-a',
      elementsById: { [activeGround.id]: activeGround },
      elementIds: [activeGround.id],
      zones: [zone],
      floors: deriveFloorsFromElements([activeGround]),
      contextModels: [
        contextModel('plot-b', sourceBElements),
        contextModel('plot-c', sourceCElements),
      ],
    });
    const explicitGenerated = Object.values(first.elementsById).find((element) =>
      element.type === 'ContextShading' &&
      syncRecord(element)?.sharedId
    )!;
    const manuallyEdited = {
      ...explicitGenerated,
      distance: 123,
    } as Element;

    const second = syncDevelopmentContextShadingElements({
      projectId: 'project',
      activeStem: 'plot-a',
      elementsById: {
        ...first.elementsById,
        [explicitGenerated.id]: manuallyEdited,
      },
      elementIds: first.elementIds,
      zones: [zone],
      floors: deriveFloorsFromElements([activeGround]),
      contextModels: [
        contextModel('plot-b', sourceBElements),
        contextModel('plot-c', sourceCElements),
      ],
    });

    const explicitRows = Object.values(second.elementsById).filter((element) =>
      element.type === 'ContextShading' &&
      syncRecord(element)?.sharedId
    );

    expect(first.generatedCount).toBe(3);
    expect(explicitRows).toHaveLength(1);
    expect(contextShadingOf(second.elementsById[explicitGenerated.id]).distance).toBe(contextShadingOf(explicitGenerated).distance);
  });

  it('does not treat sibling generated ContextShading or PV as generated project shading sources', () => {
    const activeGround = ground('active-ground', 'Active Ground', 0, 0, 4, 4);
    const sourceGround = ground('source-ground', 'Source Ground', 8, 0, 12, 4);
    const generatedSourceContext = {
      ...contextShading('generated-source-context', 'Generated source context', 20, 0, 22, 4, 6.5),
      extra_json: {
        [DEVELOPMENT_CONTEXT_SHADING_META_KEY]: {
          version: 1,
          projectId: 'project',
          activeStem: 'plot-b',
          sourceStem: 'plot-a',
          sourceElementId: 'active-ground',
          sourceKey: 'legacy',
          sourceFingerprint: 'legacy',
          generatedSignature: 'legacy',
          verticalRelation: 'same',
        },
      },
    } as Element;
    const pv = {
      id: 'pv',
      name: 'PV canopy',
      type: 'OnSiteGeneration',
      parent_element: null,
      coordinates: [
        { x: 30, y: 0, z: 0 },
        { x: 34, y: 0, z: 0 },
        { x: 34, y: 4, z: 0 },
        { x: 30, y: 4, z: 0 },
      ],
    } as Element;

    const result = syncDevelopmentContextShadingElements({
      projectId: 'project',
      activeStem: 'plot-a',
      elementsById: { [activeGround.id]: activeGround },
      elementIds: [activeGround.id],
      zones: [zone],
      floors: deriveFloorsFromElements([activeGround]),
      contextModels: [contextModel('plot-b', [sourceGround, generatedSourceContext, pv])],
    });

    const generated = Object.values(result.elementsById)
      .filter(isContextShading);
    expect(result.generatedCount).toBe(1);
    expect(generated).toHaveLength(1);
    expect(syncRecord(generated[0])?.sourceKind).toBe('model_footprint');
  });

  it('leaves out the parts of a shared object that touch the dwelling and keeps the rest', () => {
    const activeGround = ground('active-ground', 'Active Ground', 0, 0, 4, 4);
    // An L: its east arm stands against the dwelling's east wall (0 m), its north arm 1 m off the north wall.
    const block = {
      ...contextShading('source-l', 'L block', 0, 0, 1, 1),
      coordinates: [[4, 0], [5, 0], [5, 6], [-2, 6], [-2, 5], [4, 5]].map(([x, y]) => ({ x, y, z: 0 })),
    } as Element;
    const sourceElements = [ground('source-ground', 'Source Ground', 20, 0, 24, 4), block];
    const result = syncDevelopmentContextShadingElements({
      projectId: 'project',
      activeStem: 'plot-a',
      elementsById: { [activeGround.id]: activeGround },
      elementIds: [activeGround.id],
      zones: [zone],
      floors: deriveFloorsFromElements([activeGround]),
      contextModels: [{ stem: 'plot-b', elements: sourceElements, zones: [zone], floors: deriveFloorsFromElements(sourceElements) }],
    });
    const shared = contextShadingOf(Object.values(result.elementsById).find((element) => element.name.endsWith('L block')));
    expect(shared).toMatchObject({ start_angle: 307, end_angle: 34, distance: 1 });
    expect(shared.parts).toBeUndefined();
  });

  it('gives a shared line that crosses the dwelling no distance above 0', () => {
    // A line has no area, so the footprint overlap check passes it; it runs from inside the house across the north wall.
    const activeGround = { ...ground('active-ground', 'Active Ground', 0, 0, 8, 6), thickness_walls: 0.3 } as Element;
    const line = {
      ...contextShading('source-line', 'Fence', 0, 0, 1, 1),
      coordinates: [[2, 5], [2, 9]].map(([x, y]) => ({ x, y, z: 0 })),
    } as Element;
    const sourceElements = [ground('source-ground', 'Source Ground', 20, 0, 24, 4), line];
    const result = syncDevelopmentContextShadingElements({
      projectId: 'project',
      activeStem: 'plot-a',
      elementsById: { [activeGround.id]: activeGround },
      elementIds: [activeGround.id],
      zones: [zone],
      floors: deriveFloorsFromElements([activeGround]),
      contextModels: [{ stem: 'plot-b', elements: sourceElements, zones: [zone], floors: deriveFloorsFromElements(sourceElements) }],
    });
    // Nothing above 0 is left, so the line is not copied.
    const shared = Object.values(result.elementsById).filter((element) => element.name.endsWith('Fence')) as ContextShading[];
    expect(shared.flatMap((element) => [element.distance, ...(element.parts ?? []).map((part) => part.distance)])
      .filter((distance) => distance > 0)).toEqual([]);
  });
});
