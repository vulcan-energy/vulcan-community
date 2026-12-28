// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { validateSpaceLabels } from '../validateSpaceLabels';
import { modelChecks } from '../validateElement';
import { unavailableGeometrySchemaPort } from '../../../../../geometry-editor-host/src/schemaPort';
import type { SpaceLabel, Zone } from '../../types';

describe('validateSpaceLabels', () => {
  const zones: Zone[] = [
    {
      id: 'z1',
      name: 'Main',
      floorArea: 50,
      height: 2.4,
      volume: 120,
      simplifiedThermalBridging: false,
    },
  ];

  // The zone area goes to HEM on every target, so the check does not depend on the target.
  it('stops a zone treated floor area the space labels do not give, on every target', () => {
    const living: SpaceLabel = {
      id: 's1',
      name: 'Living',
      zoneId: 'z1',
      storey: 0,
      room_type: 'living_room',
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 10, y: 0, z: 0 },
        { x: 10, y: 10, z: 0 },
        { x: 0, y: 10, z: 0 },
      ],
    };
    const r = validateSpaceLabels({ s1: living }, ['s1'], { zones });
    expect(r.issues.map((issue) => issue.message)).toContain(
      `The zone's treated floor area is 50.0 m², but the space labels give 100.0 m². Select "Use the space labels" to use their area.`,
    );
  });

  describe('on a HEM:EPC target, the model check', () => {
    const living: SpaceLabel = {
      id: 's1', name: 'Living', zoneId: 'z1', storey: 0, room_type: 'living_room',
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 10, y: 10, z: 0 }, { x: 0, y: 10, z: 0 }],
    };
    // A typed area the labels do not give, as the label sync keeps it (`applySpaceLabelsToZonesAndCompliance`).
    const checks = (floorArea: number, mode: 'core' | 'fhs' = 'core', source = 'Space labels') => {
      const zone: Zone = { ...zones[0]!, floorArea, _floorAreaUserOverride: true, _derivedFloorArea: 100, _areaSource: source };
      const result = modelChecks(
        { zones: [zone], elementsById: {}, elementIds: [], floors: [], globalOrientationOffset: 0, spaceLabelsById: { s1: living }, spaceLabelIds: ['s1'], complianceSettings: {} },
        { schemaPort: { ...unavailableGeometrySchemaPort, targetSchemaMode: () => mode } },
      );
      return { issues: result.issues.map((issue) => issue.message), warnings: result.warnings.map((warning) => warning.message) };
    };

    it('shows a material difference from the labels as the treated floor area error only', () => {
      const { issues, warnings } = checks(95);
      expect(issues).toContain(`The zone's treated floor area is 95.0 m², but the space labels give 100.0 m². Select "Use the space labels" to use their area.`);
      expect(warnings.filter((message) => message.includes('differs from the drawing'))).toEqual([]);
    });

    it('shows a smaller difference as the zone warning only', () => {
      const { issues, warnings } = checks(99.5);
      expect(issues.filter((message) => message.includes('space labels give'))).toEqual([]);
      expect(warnings).toContain('The floor area, 99.5 m², differs from the drawing, 100 m². Use the floor area the drawing gives, 100 m².');
    });

    it('names an area typed over the drawing on every target, and on HEM:FHS leaves the labels\' to their own error', () => {
      const typed = 'The floor area, 20 m², differs from the drawing, 100 m². Use the floor area the drawing gives, 100 m².';
      expect(checks(20, 'core', 'Floor (100 m²)').warnings).toContain(typed);
      expect(checks(20, 'fhs', 'Floor (100 m²)').warnings).toContain(typed);
      expect(checks(20, 'fhs').warnings).not.toContain(typed);
    });
  });

  it('warns when room_type is empty', () => {
    const sl: SpaceLabel = {
      id: 's1',
      name: 'Unassigned',
      zoneId: 'z1',
      storey: 0,
      room_type: '',
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 1, y: 0, z: 0 },
        { x: 1, y: 1, z: 0 },
      ],
    };
    const r = validateSpaceLabels({ s1: sl }, ['s1'], { zones });
    expect(r.hasWarnings).toBe(true);
    expect(r.warnings.some((w) => w.message.includes('room type'))).toBe(true);
  });

  it('warns on unknown room_type slug', () => {
    const sl: SpaceLabel = {
      id: 's1',
      name: 'Odd',
      zoneId: 'z1',
      storey: 0,
      room_type: 'custom_xyz_unknown',
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 2, y: 0, z: 0 },
        { x: 2, y: 2, z: 0 },
      ],
    };
    const r = validateSpaceLabels({ s1: sl }, ['s1'], { zones });
    expect(r.warnings.some((w) => w.message.includes('has a room type Vulcan does not know'))).toBe(true);
  });

  it('warns when an open-to-living space does not touch a living room', () => {
    const living: SpaceLabel = {
      id: 'living',
      name: 'Living',
      zoneId: 'z1',
      storey: 0,
      room_type: 'living_room',
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 4, y: 0, z: 0 },
        { x: 4, y: 4, z: 0 },
        { x: 0, y: 4, z: 0 },
      ],
    };
    const kitchen: SpaceLabel = {
      id: 'kitchen',
      name: 'Kitchen',
      zoneId: 'z1',
      storey: 0,
      room_type: 'kitchen',
      coordinates: [
        { x: 8, y: 0, z: 0 },
        { x: 12, y: 0, z: 0 },
        { x: 12, y: 4, z: 0 },
        { x: 8, y: 4, z: 0 },
      ],
      extra_json: { open_to_living_room: true },
    };

    const r = validateSpaceLabels({ living, kitchen }, ['living', 'kitchen'], { zones });
    const warning = r.warnings.find((w) => w.message.includes('does not touch a living room'));

    expect(warning).toBeDefined();
    expect(warning?.spaceLabelId).toBe('kitchen');
  });

  it('warns when an open-to-living space shares an edge with a living room on another storey', () => {
    const living: SpaceLabel = {
      id: 'living',
      name: 'Living',
      zoneId: 'z1',
      storey: 0,
      room_type: 'living_room',
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 4, y: 0, z: 0 },
        { x: 4, y: 4, z: 0 },
        { x: 0, y: 4, z: 0 },
      ],
    };
    const kitchen: SpaceLabel = {
      id: 'kitchen',
      name: 'Kitchen',
      zoneId: 'z1',
      storey: 1,
      room_type: 'kitchen',
      coordinates: [
        { x: 0, y: 0, z: 1 },
        { x: 4, y: 0, z: 1 },
        { x: 4, y: 4, z: 1 },
        { x: 0, y: 4, z: 1 },
      ],
      extra_json: { open_to_living_room: true },
    };

    const r = validateSpaceLabels({ living, kitchen }, ['living', 'kitchen'], { zones });

    expect(r.warnings.some((w) => w.message.includes('does not touch a living room'))).toBe(true);
  });

  it('does not warn when an open-to-living space shares an edge with a living room', () => {
    const living: SpaceLabel = {
      id: 'living',
      name: 'Living',
      zoneId: 'z1',
      storey: 0,
      room_type: 'living_room',
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 4, y: 0, z: 0 },
        { x: 4, y: 4, z: 0 },
        { x: 0, y: 4, z: 0 },
      ],
    };
    const kitchen: SpaceLabel = {
      id: 'kitchen',
      name: 'Kitchen',
      zoneId: 'z1',
      storey: 0,
      room_type: 'kitchen',
      coordinates: [
        { x: 4, y: 0, z: 0 },
        { x: 8, y: 0, z: 0 },
        { x: 8, y: 4, z: 0 },
        { x: 4, y: 4, z: 0 },
      ],
      extra_json: { open_to_living_room: true },
    };

    const r = validateSpaceLabels({ living, kitchen }, ['living', 'kitchen'], { zones });

    expect(r.warnings.some((w) => w.message.includes('does not touch a living room'))).toBe(false);
  });

  it('adds host issues as errors on their label', () => {
    const sl: SpaceLabel = {
      id: 's1', name: 'Bedroom 1', zoneId: 'z1', storey: 0, room_type: 'bedroom',
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }, { x: 3, y: 3, z: 0 }],
    };
    const r = validateSpaceLabels({ s1: sl }, ['s1'], {
      zones,
      hostFindings: { spaceLabels: { s1: [{ message: 'Bedroom 1: ceiling fan speed is not valid', fieldKey: 'fan', source: 'geometry' }] } },
    });
    expect(r.issues).toContainEqual(expect.objectContaining({ spaceLabelId: 's1', fieldKey: 'fan' }));
  });
});
