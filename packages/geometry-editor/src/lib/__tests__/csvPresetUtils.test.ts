// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, it, expect } from 'vitest';
import { keptThroughAdvancedFields, parseCSVLine, upsertScenariosBaseModelEnabledLine } from '../csvPresetUtils';
import {
  LEGACY_SUPPORTED_PROVENANCE_MARKERS_VERSION,
  ELEMENT_NAME_AUTO_SYNC_DESCRIPTOR,
  GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR,
  OVERRIDE_PROVENANCE_REGISTRY,
  SPACE_LABEL_NAME_AUTO_SYNC_DESCRIPTOR,
  SLOPED_HEIGHT_OVERRIDE_DESCRIPTOR,
  SLOPED_WIDTH_OVERRIDE_DESCRIPTOR,
  WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR,
  overrideAuthorityVersion,
  isOverrideDescriptorAuthoritative,
  projectOverrideMarkersForExport,
  promoteOverrideMarkersOnImport,
} from '../overrideProvenance';

describe('override provenance helpers', () => {
  it('uses format authority from v3 while preserving independently versioned legacy semantics', () => {
    expect(overrideAuthorityVersion(1, undefined)).toBeUndefined();
    expect(overrideAuthorityVersion(2, undefined)).toBeUndefined();
    expect(overrideAuthorityVersion(1, 3)).toBe(3);
    expect(overrideAuthorityVersion(2, 1)).toBe(1);
    expect(overrideAuthorityVersion(3, undefined)).toBe(3);
    expect(overrideAuthorityVersion(3, 1)).toBe(3);
    expect(overrideAuthorityVersion(3, 99)).toBe(3);
    expect(overrideAuthorityVersion(1, 99)).toBe(3);
    const future = { flag: '_future', key: '_future', positiveSense: true, since: 4 };
    expect(isOverrideDescriptorAuthoritative(future, overrideAuthorityVersion(1, 99))).toBe(false);
    expect(isOverrideDescriptorAuthoritative(future, overrideAuthorityVersion(3, 99))).toBe(false);
    expect(isOverrideDescriptorAuthoritative(future, overrideAuthorityVersion(4, undefined))).toBe(true);
  });

  it('projects active markers copy-on-write and deletes stale automatic markers', () => {
    const original = {
      roof: {
        _widthUserOverride: true,
        _heightUserOverride: false,
        extra_json: {
          keep: 'advanced',
          [SLOPED_HEIGHT_OVERRIDE_DESCRIPTOR.key]: true,
        },
      },
    };

    const projected = projectOverrideMarkersForExport(
      original,
      [SLOPED_WIDTH_OVERRIDE_DESCRIPTOR, SLOPED_HEIGHT_OVERRIDE_DESCRIPTOR],
    );

    expect(projected).not.toBe(original);
    expect(projected.roof.extra_json).toEqual({
      keep: 'advanced',
      [SLOPED_WIDTH_OVERRIDE_DESCRIPTOR.key]: true,
    });
    expect(original.roof.extra_json).toEqual({
      keep: 'advanced',
      [SLOPED_HEIGHT_OVERRIDE_DESCRIPTOR.key]: true,
    });
    expect(projectOverrideMarkersForExport(
      projected,
      [SLOPED_WIDTH_OVERRIDE_DESCRIPTOR, SLOPED_HEIGHT_OVERRIDE_DESCRIPTOR],
    )).toBe(projected);
  });

  it('preserves the existing false-sense name marker wire value', () => {
    const records: Record<string, {
      _nameAutoSync: boolean;
      extra_json?: Record<string, unknown>;
    }> = { element: { _nameAutoSync: false } };
    const projected = projectOverrideMarkersForExport(
      records,
      [ELEMENT_NAME_AUTO_SYNC_DESCRIPTOR],
    );
    expect(projected.element.extra_json).toEqual({ _name_auto_sync: false });
  });

  it('treats authoritative absence as automatic except for heuristic-fallback descriptors', () => {
    const legacy: Record<string, unknown> = {};
    promoteOverrideMarkersOnImport(
      legacy,
      [SLOPED_WIDTH_OVERRIDE_DESCRIPTOR, ELEMENT_NAME_AUTO_SYNC_DESCRIPTOR],
      undefined,
    );
    expect(legacy).toEqual({});

    const current: Record<string, unknown> = {};
    promoteOverrideMarkersOnImport(
      current,
      [SLOPED_WIDTH_OVERRIDE_DESCRIPTOR, ELEMENT_NAME_AUTO_SYNC_DESCRIPTOR],
      1,
    );
    expect(current).toEqual({
      _widthUserOverride: false,
    });

    const absentNames: Record<string, unknown> = {};
    promoteOverrideMarkersOnImport(
      absentNames,
      [ELEMENT_NAME_AUTO_SYNC_DESCRIPTOR, SPACE_LABEL_NAME_AUTO_SYNC_DESCRIPTOR],
      1,
    );
    expect(absentNames).toEqual({});

    const marked: Record<string, unknown> = {
      extra_json: { [ELEMENT_NAME_AUTO_SYNC_DESCRIPTOR.key]: false },
    };
    promoteOverrideMarkersOnImport(
      marked,
      OVERRIDE_PROVENANCE_REGISTRY.element,
      1,
    );
    expect(marked._nameAutoSync).toBe(false);
  });

  it('round-trips the window security override marker and removes it after reset', () => {
    const authored = {
      window: {
        _windowSecurityRiskUserOverride: true,
        extra_json: { security_risk: false },
      },
    };
    const projected = projectOverrideMarkersForExport(authored, OVERRIDE_PROVENANCE_REGISTRY.element);
    const imported = { extra_json: projected.window.extra_json } as Record<string, unknown>;
    promoteOverrideMarkersOnImport(imported, [WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR], WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR.since);

    expect(imported._windowSecurityRiskUserOverride).toBe(true);

    const reset = projectOverrideMarkersForExport(
      {
        window: {
          _windowSecurityRiskUserOverride: false,
          extra_json: imported.extra_json as Record<string, unknown>,
        },
      },
      [WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR],
    );
    expect(reset.window.extra_json).toEqual({ security_risk: false });
  });

  it('pins the frozen legacy capabilities to an exact registry key/version snapshot', () => {
    // New markers use their introducing CSV format version; the old counter remains frozen.
    expect(LEGACY_SUPPORTED_PROVENANCE_MARKERS_VERSION).toBe(3);
    expect(Object.entries(OVERRIDE_PROVENANCE_REGISTRY).flatMap(([kind, descriptors]) =>
      descriptors.map(({ key, since }) => ({ kind, key, since })),
    )).toEqual([
      { kind: 'element', key: '_width_user_override', since: 1 },
      { kind: 'element', key: '_height_user_override', since: 1 },
      { kind: 'element', key: '_pv_base_height_user_override', since: 1 },
      { kind: 'element', key: '_pv_pitch_user_override', since: 1 },
      { kind: 'element', key: '_pv_orientation_user_override', since: 1 },
      { kind: 'element', key: '_name_auto_sync', since: 1 },
      {
        kind: 'element',
        key: GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR.key,
        since: GROUND_TOTAL_AREA_OVERRIDE_DESCRIPTOR.since,
      },
      {
        kind: 'element',
        key: WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR.key,
        since: WINDOW_SECURITY_RISK_OVERRIDE_DESCRIPTOR.since,
      },
      { kind: 'element', key: '_type_user_override', since: 6 },
      { kind: 'element', key: '_construction_user_override', since: 6 },
      { kind: 'zone', key: '_floor_area_user_override', since: 1 },
      { kind: 'zone', key: '_height_user_override', since: 1 },
      { kind: 'floor', key: 'FloorHeightOverride', since: 0 },
      { kind: 'floor', key: 'FloorBaseHeightOverride', since: 0 },
      { kind: 'spaceLabel', key: '_name_auto_sync', since: 1 },
    ]);
  });
});

describe('parseCSVLine', () => {
  it('should split simple comma-separated values', () => {
    expect(parseCSVLine('a,b,c')).toEqual(['a', 'b', 'c']);
  });

  it('should handle quoted fields', () => {
    expect(parseCSVLine('"hello, world",b,c')).toEqual(['hello, world', 'b', 'c']);
  });

  it('should handle escaped quotes inside quoted fields', () => {
    expect(parseCSVLine('"say ""hi""",b')).toEqual(['say "hi"', 'b']);
  });

  it('should handle empty cells', () => {
    expect(parseCSVLine('a,,c,')).toEqual(['a', '', 'c', '']);
  });
});

describe('upsertScenariosBaseModelEnabledLine', () => {
  it('inserts after ComplianceValidationEnabled when key missing', () => {
    const csv = `Metadata,,,,,,,,,,,,,
ComplianceValidationEnabled,TRUE,,,,,,,,,,,,,
,,,,,,,,,,,,
Zone,,,,,,,,,,,,
Name,Type,volume,floor_area,height,simplified thermal bridging
x,Zone,1,1,1,FALSE
`;
    const out = upsertScenariosBaseModelEnabledLine(csv, false);
    const lines = out.split('\n');
    const i = lines.findIndex((l) => l.trimStart().startsWith('ScenariosBaseModelEnabled,'));
    expect(i).toBeGreaterThan(-1);
    expect(lines[i]!.split(',')[1]?.trim().toUpperCase()).toBe('FALSE');
    expect(i).toBe(
      lines.findIndex((l) => l.trimStart().startsWith('ComplianceValidationEnabled,')) + 1
    );
  });

  it('replaces existing line', () => {
    const csv = `Metadata,,,,,,,,,,,,,
ScenariosBaseModelEnabled,FALSE,,,,,,,,,,,,,
`;
    const out = upsertScenariosBaseModelEnabledLine(csv, true);
    expect(out).toMatch(/ScenariosBaseModelEnabled,TRUE,/);
    expect((out.match(/ScenariosBaseModelEnabled/g) || []).length).toBe(1);
  });
});

describe('keptThroughAdvancedFields', () => {
  it('keeps the editor keys and the preset an element follows through an Advanced Fields edit', () => {
    expect(keptThroughAdvancedFields('preset_id')).toBe(true);
    expect(keptThroughAdvancedFields('product_id')).toBe(true);
    expect(keptThroughAdvancedFields('_element_preset')).toBe(true);
    expect(keptThroughAdvancedFields('vulcan_assembly_v1')).toBe(true);
    expect(keptThroughAdvancedFields('u_value')).toBe(false);
  });
});
