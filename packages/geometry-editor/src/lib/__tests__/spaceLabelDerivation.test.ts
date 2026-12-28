// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import type { Element, SpaceLabel, Zone } from '../../geometry/types';
import { validateSpaceLabels } from '../../geometry/validation/validateSpaceLabels';
import { analyzeSpaceLabelGeometry, analyzeZoneSpaceLabels, getTreatedFloorBoundaryPolygonsForZone } from '../spaceLabelGeometry';
import { calculateDerivedFloorArea, getVolumeCalculationBreakdown, partyElementPitchKeepingSurface } from '../zoneDerivation';
import {
  aggregateSpaceLabelsForZone,
  applySpaceLabelsToZonesAndCompliance,
  isLabelsFloorArea,
  canSpaceLabelBeMarkedOpenToLivingRoom,
  dwellingCountMismatchWarning,
  fullDwellingCountsCompliancePatch,
  getDwellingCountSpaceLabelMismatchState,
  spaceLabelPlanAreaM2,
} from '../spaceLabelDerivation';

const rect = (
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  z = 0,
): Array<{ x: number; y: number; z: number }> => [
  { x: x0, y: y0, z },
  { x: x1, y: y0, z },
  { x: x1, y: y1, z },
  { x: x0, y: y1, z },
];

describe('spaceLabelDerivation', () => {
  const primaryZone: Zone = {
    id: 'zp',
    name: 'Dwelling',
    floorArea: 999,
    height: 2.5,
    volume: 1000,
    simplifiedThermalBridging: false,
  };

  it('computes plan area for horizontal polygon', () => {
    const sl: SpaceLabel = {
      id: '1',
      name: 'R',
      zoneId: 'zp',
      storey: 0,
      room_type: 'bedroom',
      coordinates: rect(0, 0, 3, 4),
    };
    expect(spaceLabelPlanAreaM2(sl)).toBe(12);
  });

  it('aggregates floor, living/rest split, and bedroom count', () => {
    const labels: SpaceLabel[] = [
      {
        id: 'a',
        name: 'Living',
        zoneId: 'zp',
        storey: 0,
        room_type: 'living_room',
        coordinates: rect(0, 0, 2, 3),
      },
      {
        id: 'b',
        name: 'Bed',
        zoneId: 'zp',
        storey: 0,
        room_type: 'bedroom',
        coordinates: rect(2, 0, 5, 4),
      },
    ];
    const agg = aggregateSpaceLabelsForZone(labels, 'zp');
    expect(agg.totalFloorAreaM2).toBe(18);
    expect(agg.livingAreaM2).toBe(6);
    expect(agg.restAreaM2).toBe(12);
    expect(agg.dwellingCounts.NumberOfBedrooms).toBe(1);
    expect(agg.dwellingCounts.NumberOfHabitableRooms).toBe(2);
  });

  it('hall, circulation and other are rest-of-dwelling and not counted as habitable rooms', () => {
    const labels: SpaceLabel[] = [
      { id: 'a', name: 'Hall', zoneId: 'zp', storey: 0, room_type: 'hall', coordinates: rect(0, 0, 2, 2) },
      { id: 'b', name: 'Land', zoneId: 'zp', storey: 0, room_type: 'circulation', coordinates: rect(2, 0, 4, 2) },
      { id: 'c', name: 'Misc', zoneId: 'zp', storey: 0, room_type: 'other', coordinates: rect(4, 0, 6, 2) },
      { id: 'd', name: 'Bed', zoneId: 'zp', storey: 0, room_type: 'bedroom', coordinates: rect(6, 0, 8, 2) },
    ];
    const agg = aggregateSpaceLabelsForZone(labels, 'zp');
    expect(agg.totalFloorAreaM2).toBe(16);
    expect(agg.livingAreaM2).toBe(0);
    expect(agg.restAreaM2).toBe(16);
    expect(agg.dwellingCounts.NumberOfHabitableRooms).toBe(1);
    expect(agg.dwellingCounts.NumberOfBedrooms).toBe(1);
  });

  it('kitchen contributes to rest of dwelling unless marked open to living room', () => {
    const labels: SpaceLabel[] = [
      { id: 'a', name: 'Kit', zoneId: 'zp', storey: 0, room_type: 'kitchen', coordinates: rect(0, 0, 3, 4) },
      { id: 'b', name: 'Bed', zoneId: 'zp', storey: 0, room_type: 'bedroom', coordinates: rect(3, 0, 6, 4) },
    ];
    const agg = aggregateSpaceLabelsForZone(labels, 'zp');
    expect(agg.totalFloorAreaM2).toBe(24);
    expect(agg.livingAreaM2).toBe(0);
    expect(agg.restAreaM2).toBe(24);
    expect(agg.dwellingCounts.NumberOfHabitableRooms).toBe(1);
    expect(agg.dwellingCounts.NumberOfWetRooms).toBe(1);
    expect(agg.dwellingCounts.NumberOfHotTappedRooms).toBe(1);
  });

  it('open-to-living spaces contribute to living area without changing room counts', () => {
    const labels: SpaceLabel[] = [
      {
        id: 'a',
        name: 'Kitchen',
        zoneId: 'zp',
        storey: 0,
        room_type: 'kitchen',
        coordinates: rect(0, 0, 3, 4),
        extra_json: { open_to_living_room: true },
      },
      { id: 'b', name: 'Bed', zoneId: 'zp', storey: 0, room_type: 'bedroom', coordinates: rect(3, 0, 6, 4) },
    ];
    const agg = aggregateSpaceLabelsForZone(labels, 'zp');
    expect(agg.totalFloorAreaM2).toBe(24);
    expect(agg.livingAreaM2).toBe(12);
    expect(agg.restAreaM2).toBe(12);
    expect(agg.dwellingCounts.NumberOfHabitableRooms).toBe(1);
    expect(agg.dwellingCounts.NumberOfWetRooms).toBe(1);
    expect(agg.dwellingCounts.NumberOfHotTappedRooms).toBe(1);
  });

  it('other_habitable increments NumberOfHabitableRooms but is rest-of-dwelling', () => {
    const labels: SpaceLabel[] = [
      { id: 'a', name: 'Study', zoneId: 'zp', storey: 0, room_type: 'other_habitable', coordinates: rect(0, 0, 3, 3) },
    ];
    const agg = aggregateSpaceLabelsForZone(labels, 'zp');
    expect(agg.totalFloorAreaM2).toBe(9);
    expect(agg.livingAreaM2).toBe(0);
    expect(agg.restAreaM2).toBe(9);
    expect(agg.dwellingCounts.NumberOfHabitableRooms).toBe(1);
  });

  it('counts the TM59 room types: a studio, a home office and a communal corridor', () => {
    const labels: SpaceLabel[] = [
      { id: 's', name: 'Studio', zoneId: 'zp', storey: 0, room_type: 'studio', coordinates: rect(0, 0, 5, 5) },
      { id: 'o', name: 'Home office', zoneId: 'zp', storey: 0, room_type: 'home_office', coordinates: rect(5, 0, 7, 2) },
      { id: 'c', name: 'Corridor', zoneId: 'zp', storey: 0, room_type: 'communal', coordinates: rect(0, 5, 7, 7) },
    ];
    const agg = aggregateSpaceLabelsForZone(labels, 'zp');
    expect(agg.totalFloorAreaM2).toBe(29);
    expect(agg.livingAreaM2).toBe(25);
    expect(agg.restAreaM2).toBe(4);
    expect(agg.dwellingCounts).toMatchObject({ NumberOfBedrooms: 1, NumberOfHabitableRooms: 2,
      NumberOfWetRooms: 1, NumberOfHotTappedRooms: 1 });
    expect(labels.map(canSpaceLabelBeMarkedOpenToLivingRoom)).toEqual([false, true, false]);
  });

  it('excludes overlapping space-label area from floor total and rest-of-dwelling', () => {
    const labels: SpaceLabel[] = [
      {
        id: 'a',
        name: 'Void',
        zoneId: 'zp',
        storey: 0,
        room_type: 'void',
        coordinates: rect(0, 0, 10, 10),
      },
      {
        id: 'b',
        name: 'Bed',
        zoneId: 'zp',
        storey: 0,
        room_type: 'bedroom',
        coordinates: rect(0, 0, 2, 2),
      },
    ];
    const agg = aggregateSpaceLabelsForZone(labels, 'zp');
    expect(agg.totalFloorAreaM2).toBe(96);
    expect(agg.livingAreaM2).toBe(0);
    expect(agg.restAreaM2).toBe(96);
    expect(agg.dwellingCounts.NumberOfBedrooms).toBe(1);
    expect(agg.dwellingCounts.NumberOfHabitableRooms).toBe(1);
    expect(agg.geometryAnalysis?.issues.some((issue) => issue.kind === 'overlap')).toBe(true);
  });

  it('counts a label with no room type as rest of the dwelling where no typed label covers it', () => {
    const labels: SpaceLabel[] = [
      {
        id: 'a',
        name: 'X',
        zoneId: 'zp',
        storey: 0,
        room_type: '',
        coordinates: rect(0, 0, 10, 10),
      },
      {
        id: 'b',
        name: 'Bed',
        zoneId: 'zp',
        storey: 0,
        room_type: 'bedroom',
        coordinates: rect(0, 0, 2, 2),
      },
    ];
    const agg = aggregateSpaceLabelsForZone(labels, 'zp');
    expect(agg.totalFloorAreaM2).toBe(100);
    expect(agg.livingAreaM2).toBe(0);
    expect(agg.restAreaM2).toBe(100);
    expect(agg.dwellingCounts.NumberOfBedrooms).toBe(1);
  });

  it('a typeless room on another storey stays in the floor area: living from the labels, the rest is the rest', () => {
    const labels: SpaceLabel[] = [
      { id: 'a', name: 'Living Room', zoneId: 'zp', storey: 0, room_type: 'living_room', coordinates: rect(0, 0, 5, 10) },
      { id: 'b', name: 'Space 1', zoneId: 'zp', storey: 1, room_type: '', coordinates: rect(0, 0, 5, 10, 1) },
    ];
    const agg = aggregateSpaceLabelsForZone(labels, 'zp');
    expect([agg.totalFloorAreaM2, agg.livingAreaM2, agg.restAreaM2]).toEqual([100, 50, 50]);
  });

  it('on open, corrects the area saved without several untyped labels whose areas round apart', () => {
    // Each untyped label is 1.004 m²: the labels count 1.00 each, while their unrounded sum is 2.008.
    const labels: SpaceLabel[] = [
      { id: 'a', name: 'Living Room', zoneId: 'zp', storey: 0, room_type: 'living_room', coordinates: rect(0, 0, 10, 1) },
      { id: 'b', name: 'Space 1', zoneId: 'zp', storey: 0, room_type: '', coordinates: rect(0, 2, 1, 3.004) },
      { id: 'c', name: 'Space 2', zoneId: 'zp', storey: 0, room_type: '', coordinates: rect(2, 2, 3, 3.004) },
    ];
    const agg = aggregateSpaceLabelsForZone(labels, 'zp');
    expect([agg.totalFloorAreaM2, agg.untypedAreaM2]).toEqual([12, 2]);
    // Saved before 2 Dec 2026: the typed label's area only, marked as the zone's own.
    expect(isLabelsFloorArea(10, labels, 'zp')).toBe(true);
    expect(isLabelsFloorArea(12, labels, 'zp')).toBe(true);
    expect(isLabelsFloorArea(11, labels, 'zp')).toBe(false);
  });

  it('gives no area while no label has a room type: the drawing gives it', () => {
    const labels: SpaceLabel[] = [
      { id: 'b', name: 'Space 1', zoneId: 'zp', storey: 0, room_type: '', coordinates: rect(0, 0, 5, 10) },
    ];
    expect(aggregateSpaceLabelsForZone(labels, 'zp').totalFloorAreaM2).toBe(0);
    expect(applySpaceLabelsToZonesAndCompliance([primaryZone], labels).zones[0]).toBe(primaryZone);
  });

  it('applySpaceLabelsToZonesAndCompliance updates primary zone and compliance patch', () => {
    const labels: SpaceLabel[] = [
      {
        id: 'a',
        name: 'Living',
        zoneId: 'zp',
        storey: 0,
        room_type: 'living_room',
        coordinates: rect(0, 0, 3, 4),
      },
    ];
    const { zones, compliancePatch } = applySpaceLabelsToZonesAndCompliance(
      [primaryZone],
      labels,
    );
    expect(zones[0].floorArea).toBe(12);
    // The volume is the zone's rule's (deriveZoneProperties), not the labels'.
    expect(zones[0].volume).toBe(primaryZone.volume);
    expect(zones[0].livingroom_area).toBe(12);
    expect(zones[0].restofdwelling_area).toBe(0);
    // The labels gave it: it is not typed.
    expect(zones[0]._floorAreaUserOverride).toBeUndefined();
    expect(zones[0]._areaSource).toBe('Space labels');
    expect(compliancePatch.NumberOfHabitableRooms).toBe(1);
    // Fields with no matching labels are written as 0 so strict-mode required-field
    // validation doesn't fire on dwelling-counts derived from space labels.
    expect(compliancePatch.NumberOfUtilityRooms).toBe(0);
    expect(compliancePatch.NumberOfBedrooms).toBe(0);
    expect(compliancePatch.NumberOfBathrooms).toBe(0);
  });

  it('fullDwellingCountsCompliancePatch includes zero-valued dwelling counts', () => {
    const agg = aggregateSpaceLabelsForZone([], 'zp');
    const patch = fullDwellingCountsCompliancePatch(agg.dwellingCounts);
    expect(patch.NumberOfBedrooms).toBe(0);
    expect(patch.NumberOfWetRooms).toBe(0);
  });

  it('getDwellingCountSpaceLabelMismatchState flags stored counts that differ from labels', () => {
    const labels: SpaceLabel[] = [
      {
        id: 'a',
        name: 'Bed',
        zoneId: 'zp',
        storey: 0,
        room_type: 'bedroom',
        coordinates: rect(0, 0, 2, 2),
      },
    ];
    const compliance = { NumberOfBedrooms: 3, NumberOfHabitableRooms: 1 };
    const st = getDwellingCountSpaceLabelMismatchState([primaryZone], ['a'], { a: labels[0] }, compliance);
    expect(st.hasLabelledFootprintsInPrimary).toBe(true);
    expect(st.mismatches.map((m) => m.field)).toContain('NumberOfBedrooms');
    const bed = st.mismatches.find((m) => m.field === 'NumberOfBedrooms');
    expect(bed?.stored).toBe(3);
    expect(bed?.derived).toBe(1);
  });

  it('getDwellingCountSpaceLabelMismatchState returns empty when no labelled footprints', () => {
    const labels: SpaceLabel[] = [
      {
        id: 'a',
        name: 'X',
        zoneId: 'zp',
        storey: 0,
        room_type: '',
        coordinates: rect(0, 0, 2, 2),
      },
    ];
    const st = getDwellingCountSpaceLabelMismatchState([primaryZone], ['a'], { a: labels[0] }, { NumberOfBedrooms: 9 });
    expect(st.hasLabelledFootprintsInPrimary).toBe(false);
    expect(st.mismatches).toEqual([]);
  });

  it('dwellingCountMismatchWarning produces user-facing strings', () => {
    const message = dwellingCountMismatchWarning({ field: 'NumberOfBedrooms', stored: 2, derived: 1 });
    expect(message).toContain('Bedrooms');
    expect(message).toContain('entered 2');
    expect(message).toContain('the space labels give 1');
    expect(message).toContain('Select "Use the space labels for every count"');
  });
});

describe('treated floor area from floors and space labels', () => {
  const zone: Zone = { id: 'z', name: 'Z', floorArea: 100, height: 2.5, volume: 250, simplifiedThermalBridging: false };
  const element = (id: string, type: string, coordinates: unknown, extra: Record<string, unknown> = {}) =>
    ({ id, name: id, type, zoneId: 'z', coordinates, ...extra }) as unknown as Element;
  const ground = element('ground', 'BuildingElementGround', rect(0, 0, 10, 10));
  const upperWall = element(
    'wall',
    'BuildingElementOpaque',
    [{ x: 0, y: 0, z: 1 }, { x: 10, y: 0, z: 1 }],
    { pitch: 90, height: 2.5, base_height: 2.5 },
  );
  const internal = (id: string, pitch: number, base_height: number) =>
    element(id, 'BuildingElementAdjacentConditionedSpace', rect(0, 0, 10, 10, 1), { pitch, base_height });
  const label = (id: string, storey: number, coordinates: SpaceLabel['coordinates']): SpaceLabel => ({
    id,
    name: id,
    zoneId: 'z',
    storey,
    room_type: 'bedroom',
    coordinates,
  });
  const validate = (labels: SpaceLabel[], elements: Element[], target = zone) =>
    validateSpaceLabels(Object.fromEntries(labels.map((l) => [l.id, l])), labels.map((l) => l.id), {
      zones: [target],
      elementsById: Object.fromEntries(elements.map((e) => [e.id, e])),
    });

  it('counts an internal floor at its storey base at either pitch', () => {
    for (const pitch of [0, 180]) {
      const elements = [ground, upperWall, internal('floor', pitch, 2.5)];
      expect(calculateDerivedFloorArea('z', elements).floorArea).toBe(200);
      expect(getTreatedFloorBoundaryPolygonsForZone('z', elements, 1)).toHaveLength(1);
    }
  });

  it('does not count a partition on the lowest storey, or a roof', () => {
    const ceiling = element('ceiling', 'BuildingElementAdjacentConditionedSpace', rect(0, 0, 10, 10), { pitch: 0 });
    const roof = element('roof', 'BuildingElementOpaque', rect(0, 0, 10, 10, 1), { pitch: 0, base_height: 5 });
    expect(calculateDerivedFloorArea('z', [ground, ceiling, upperWall, roof]).floorArea).toBe(100);
  });

  it('does not double-count pitch-0 and pitch-180 internal elements at the same level', () => {
    const elements = [ground, upperWall, internal('floor', 180, 2.5), internal('ceiling-face', 0, 2.5)];
    expect(calculateDerivedFloorArea('z', elements).floorArea).toBe(200);
  });

  it('finds a label\'s floors from its plan level, whatever its storey index', () => {
    const elements = [ground, upperWall, element('deck', 'BuildingElementOpaque', rect(0, 0, 5, 10, 1), { pitch: 180 })];
    const analysis = analyzeZoneSpaceLabels('z', [label('a', 3, rect(0, 0, 10, 10, 1))], elements);
    expect(analysis.effectiveAreasByLabelId.a).toBeCloseTo(50, 6);
  });

  it('does not let a small pitch-0 partition stand in for a storey floor', () => {
    const partition = element('ceiling', 'BuildingElementAdjacentConditionedSpace', rect(0, 0, 2, 2, 1), { pitch: 0 });
    const analysis = analyzeZoneSpaceLabels('z', [label('a', 1, rect(0, 0, 10, 10, 1))], [ground, upperWall, partition]);
    expect(analysis.effectiveAreasByLabelId.a).toBeCloseTo(100, 6);
  });

  it('keeps an element\'s surface when it becomes party', () => {
    const partition = (z: number, pitch: number) =>
      element('p', 'BuildingElementAdjacentConditionedSpace', rect(0, 0, 10, 10, z), { pitch });
    expect(partyElementPitchKeepingSurface(partition(0, 180), [partition(0, 180)])).toBe(180);
    expect(partyElementPitchKeepingSurface(partition(0, 0), [ground])).toBe(0);
    expect(partyElementPitchKeepingSurface(partition(1, 0), [ground])).toBe(180);
  });

  it('keeps room area when a thin bent strip runs around the label', () => {
    const labels = [label('room', 0, rect(0.02, 0, 9.98, 9.98))];
    const analysis = analyzeSpaceLabelGeometry(labels, new Map([[0, [rect(0, 0, 10, 10)]]]));
    expect(analysis.effectiveAreasByLabelId.room).toBeCloseTo(9.96 * 9.98, 3);
    expect(analysis.storeyCoverage.get(0)?.outsideM2 ?? 0).toBeCloseTo(0, 6);
  });

  it('accounts for all labelled area as counted, overlapping or outside', () => {
    const labels = [label('a', 0, rect(0, 0, 6, 10)), label('b', 0, rect(5, 0, 12, 10))];
    const analysis = analyzeSpaceLabelGeometry(labels, new Map([[0, [rect(0, 0, 10, 10)]]]));
    const counted = analysis.effectiveAreasByLabelId.a! + analysis.effectiveAreasByLabelId.b!;
    const coverage = analysis.storeyCoverage.get(0)!;
    expect(coverage.labelledM2).toBeCloseTo(120, 6);
    const overlap = analysis.issues.reduce((sum, issue) => sum + issue.areaM2, 0);
    expect(overlap).toBeCloseTo(10, 6);
    expect(counted + overlap + coverage.outsideM2).toBeCloseTo(coverage.labelledM2, 6);
    expect(coverage.outsideM2).toBeCloseTo(20, 6);
  });

  it('names overlapping labels and what to do, with no internal words', () => {
    const labels = [label('Kitchen', 0, rect(0, 0, 6, 10)), label('Hall', 0, rect(5, 0, 10, 10))];
    expect(validate(labels, [ground]).warnings.map((w) => w.message)).toContain(
      'Space labels "Kitchen" and "Hall" overlap by 10.00 m², so Vulcan leaves that area out of the room areas. Move the labels so they do not overlap.');
  });

  it('counts an overlap that is only drawing tolerance once, without a warning', () => {
    const labels = [label('a', 0, rect(0, 0, 5.005, 10)), label('b', 0, rect(5, 0, 10, 10))];
    expect(validate(labels, [ground]).warnings).toHaveLength(0);
    const analysis = analyzeSpaceLabelGeometry(labels, new Map([[0, [rect(0, 0, 10, 10)]]]));
    expect(analysis.effectiveAreasByLabelId.a! + analysis.effectiveAreasByLabelId.b!).toBeCloseTo(100, 6);
  });

  it('warns when a storey has materially more floor than labels', () => {
    const missingRoom = validate([label('a', 0, rect(0, 0, 10, 5))], [ground], { ...zone, floorArea: 50 });
    expect(missingRoom.issues).toHaveLength(0);
    expect(missingRoom.warnings[0]!.message).toContain('50.0 m² of the floor on F1 has no space label');
    expect(validate([label('a', 0, rect(0, 0, 10, 9.8))], [ground]).warnings).toHaveLength(0);
    const unlabelledCeiling = element('top', 'BuildingElementAdjacentConditionedSpace', rect(0, 0, 10, 10, 1), { pitch: 0 });
    expect(validate([label('a', 0, rect(0, 0, 10, 10))], [ground, unlabelledCeiling]).warnings).toHaveLength(0);
    const overlapping = element('dup', 'BuildingElementGround', rect(0, 0, 10, 10));
    expect(validate([label('a', 0, rect(0, 0, 10, 10))], [ground, overlapping]).warnings).toHaveLength(0);
    const forgottenStorey = validate([label('a', 0, rect(0, 0, 10, 10))], [ground, unlabelledCeiling, upperWall]);
    expect(forgottenStorey.warnings[0]!.message).toContain('100.0 m² of the floor on F2 has no space label');
  });

  it('a room with no type is labelled floor: it asks for the type, not for a label', () => {
    const elements = [ground, upperWall, internal('floor', 180, 2.5)];
    const untyped = { ...label('b', 1, rect(0, 0, 10, 10, 1)), name: 'Space 1', room_type: '' };
    const messages = validate([label('a', 0, rect(0, 0, 10, 10)), untyped], elements).warnings.map((w) => w.message);
    expect(messages).toEqual(['Space label "Space 1" has no room type, so Vulcan counts it as rest of the dwelling. Choose its room type.']);
  });

  it('says an untyped room counts as rest of the dwelling only when the labels count it', () => {
    // No label has a room type: the drawing gives the area, and the labels count nothing.
    const untyped = { ...label('b', 0, rect(0, 0, 10, 10)), name: 'Space 1', room_type: '' };
    expect(validate([untyped], [ground]).warnings.map((w) => w.message)).toContain('Space label "Space 1" has no room type. Choose its room type.');
  });

  it('raises one error per storey for a material area loss and none for rounding', () => {
    const lost = validate([label('a', 0, rect(0, 0, 10, 10)), label('b', 1, rect(0, 0, 10, 10, 1))], [ground, upperWall,
      element('deck', 'BuildingElementOpaque', rect(0, 0, 2, 2, 1), { pitch: 180 })]);
    const outside = lost.issues.filter((issue) => issue.message.includes('outside the treated floor'));
    expect(outside).toHaveLength(1);
    expect(outside[0]!.message).toBe('Space label "b" on F2 is 96.0 m² outside the treated floor, so that area is not in the treated floor area. Move it onto the floor, or draw the missing floor.');
    expect(validate([label('a', 0, rect(0, 0, 10.04, 10))], [ground]).issues).toHaveLength(0);
    expect(validate([label('a', 0, rect(0, 0, 10.04, 10))], [ground]).warnings).toHaveLength(0);
  });

  it('flags a stored area that differs materially from the space labels, on every target', () => {
    const stale = { ...zone, floorArea: 60 };
    const labels = [label('a', 0, rect(0, 0, 10, 10))];
    expect(validate(labels, [ground], stale).issues[0]!.message).toContain('60.0 m²');
    expect(validate(labels, [ground]).issues).toHaveLength(0);
  });

  it('shows the values the zone actually uses in the volume tooltip', () => {
    expect(getVolumeCalculationBreakdown({ ...zone, floorArea: 95.93, height: 2.46, volume: 235.99 }))
      .toBe('95.93 m² × 2.46 m = 235.99 m³');
  });
});
