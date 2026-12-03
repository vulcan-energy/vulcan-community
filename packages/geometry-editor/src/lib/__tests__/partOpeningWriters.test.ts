// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// Every path that writes a window's or door's host checks the part wall it lands on
// (`partOpeningRefusal`), so an opening the existing-building EPC refuses cannot be entered.
const SRC = join(import.meta.dirname, '../..');

/** Each writer: the call that sets the host, and the part check in the same file. */
const WRITERS = [
  { writer: 'Window and Door tools', file: 'components/GeometryCanvas.tsx', writes: /const openingParentPatch = doorParent \?\? windowParent/, checks: /partOpeningRefusalOn\(\(doorParent \?\? windowParent\)\?\.parentId\)/ },
  { writer: 'drag onto a wall', file: 'components/GeometryCanvas.tsx', writes: /parent_element: parentPatch\.parentName/, checks: /acceptsOpening\(wallOpeningKind\(dragEl\)/ },
  { writer: 'quick-add chips and keys', file: 'lib/wallQuickAdd.ts', writes: /parent_element: wall\.name/, checks: /partOpeningRefusal\(wall, kind/ },
  { writer: 'Linked wall picker', file: 'components/ElementCreator.tsx', writes: /buildHostedLinearParentPatch\(/, checks: /accepts=\{\(wall\) => !partOpeningRefusal\(wall, 'window'/ },
  { writer: 'door wall picker', file: 'components/elementForms/buildingElementOpaque.tsx', writes: /<WindowWallLink/, checks: /partOpeningRefusal\(wall, 'door'/ },
  { writer: 'Duplicate (one element)', file: 'components/ElementCreator.tsx', writes: /duplicateElement\(selection\.id\)/, checks: /partDuplicateRefusal\(\[selection\.id\]/ },
  { writer: 'Duplicate (a selection)', file: 'components/MultiSelectPanel.tsx', writes: /duplicateElements\(selectedElementIds\)/, checks: /partDuplicateRefusal\(selectedElementIds/ },
  { writer: 'Copy storey', file: 'stores/geometryStore.ts', writes: /get\(\)\.duplicateElements\(sourceIds/, checks: /wallOpeningKind\(el\) && isPartDrawnWall\(resolveHost\(el\)\)/ },
] as const;

/** The calls that set an opening's host. A new file that makes one must join `WRITERS`. */
const HOST_WRITES = /ResolveOpeningSegmentParentFromCache\(|resolveOpeningSegmentParentFromCache\(|quickAddOpening\(|duplicateElements?\(|buildHostedLinearParentPatch\(/;
/** Where those calls are defined or only passed through. */
const NOT_WRITERS = new Set(['lib/snapUtils.ts', 'lib/parentOrientation.ts', 'hooks/useWallQuickAdd.ts']);

/** A literal host write: `parent_element:` or `linked_wall:` with a value (not a type, not a clear to null). */
const LITERAL_HOST_WRITE = /\b(parent_element|linked_wall):\s*(?!string\b|null\b|undefined\b)\S/;
/** Files that write a host literally for something that is not a window or door in a wall, each with why. */
const NOT_OPENING_HOSTS: Record<string, string> = {
  'components/AdvancedFieldsEditor.tsx': 'window shading, hosted by its window',
  'components/DormerBundleEditor.tsx': 'a dormer\'s own members, on its roof',
  'components/elementForms/mechanicalVentilation.tsx': 'a fan\'s host',
  'components/elementForms/mechanicalVentilationDuctwork.tsx': 'a duct\'s MVHR unit',
  'components/elementForms/mechanicalVentilationTerminal.tsx': 'a terminal\'s MVHR unit',
  'components/elementForms/vents.tsx': 'a vent\'s host',
  'components/elementForms/windowShading.tsx': 'window shading, hosted by its window',
  'components/MvhrDuctTerminalManager.tsx': 'ducts and terminals of an MVHR unit',
  'geometry/io/ingestGeometryTabularSections.ts': 'a CSV import: the converter refuses what a part wall cannot take, and the part panel offers the fix',
  'geometry/thermalBridge/autoThermalBridgeCandidates.ts': 'a thermal bridge',
  'geometry/validation/partF/placement.ts': 'a vent on a window',
  'lib/developmentContextShading.ts': 'context shading',
  'lib/groundExposedPerimeter.ts': 'reads a host, writes none',
  'lib/hemieBundles.ts': 'a part\'s own members, drawn by the part',
  'lib/mvhrDuctwork.ts': 'ducts of an MVHR unit',
  'lib/roofPart.ts': 'rooflights on a roof part\'s slopes',
};

const sources = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  if (statSync(path).isDirectory()) return name === '__tests__' || name === '__fixtures__' ? [] : sources(path);
  return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
});

describe('writers of an opening\'s host', () => {
  it.each(WRITERS)('$writer checks the part wall', ({ file, writes, checks }) => {
    const text = readFileSync(join(SRC, file), 'utf8');
    expect(text).toMatch(writes);
    expect(text).toMatch(checks);
  });

  it('lists every file that sets an opening\'s host', () => {
    const listed = new Set<string>(WRITERS.map((w) => w.file));
    const unlisted = sources(SRC)
      .map((path) => relative(SRC, path))
      .filter((file) => !NOT_WRITERS.has(file) && !listed.has(file) && HOST_WRITES.test(readFileSync(join(SRC, file), 'utf8')));
    expect(unlisted).toEqual([]);
  });

  it('lists every file that writes a host literally, as a checked writer or with why it hosts no opening', () => {
    const listed = new Set<string>([...WRITERS.map((w) => w.file), ...NOT_WRITERS, ...Object.keys(NOT_OPENING_HOSTS)]);
    const unlisted = sources(SRC)
      .map((path) => relative(SRC, path))
      .filter((file) => !listed.has(file) && LITERAL_HOST_WRITE.test(readFileSync(join(SRC, file), 'utf8')));
    expect(unlisted).toEqual([]);
  });
});
