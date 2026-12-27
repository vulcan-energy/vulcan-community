// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ModelRulesGate } from '../ModelRulesGate';
import { failModelRules } from '../../lib/modelRules';
import { expectModelRules, setWindowMidHeightRule, setWindowOldRuleRule, setWindowOpenAreaRule } from '../../lib/windowOpenArea';
import { fakeWindowMidHeight } from '../../lib/__tests__/fakeWindowMidHeight';
import { fakeWindowOldRule } from '../../lib/__tests__/fakeWindowOldRule';
import { fakeWindowOpenArea } from '../../lib/__tests__/fakeWindowOpenArea';

afterEach(() => {
  expectModelRules(false);
  setWindowOpenAreaRule(fakeWindowOpenArea);
  setWindowMidHeightRule(fakeWindowMidHeight);
  setWindowOldRuleRule(fakeWindowOldRule);
});

describe('the canvas before the converter rules arrive', () => {
  it('says Vulcan is loading, then shows the canvas when the rules arrive', () => {
    expectModelRules();
    setWindowOpenAreaRule(null);
    setWindowMidHeightRule(null);
    setWindowOldRuleRule(null);
    render(<ModelRulesGate><p>canvas</p></ModelRulesGate>);
    expect(screen.getByRole('status')).toHaveTextContent('Vulcan is still loading.');
    expect(screen.queryByText('canvas')).toBeNull();
    act(() => {
      setWindowOpenAreaRule(fakeWindowOpenArea);
      setWindowMidHeightRule(fakeWindowMidHeight);
      setWindowOldRuleRule(fakeWindowOldRule);
    });
    expect(screen.getByText('canvas')).toBeInTheDocument();
  });

  it('says why the rules could not load, with Reload, instead of waiting for ever', () => {
    expectModelRules();
    setWindowOpenAreaRule(null);
    setWindowMidHeightRule(null);
    setWindowOldRuleRule(null);
    render(<ModelRulesGate><p>canvas</p></ModelRulesGate>);
    act(() => failModelRules('The converter did not start.'));
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Vulcan could not load. Reload the page.');
    expect(alert).toHaveTextContent('The converter did not start.');
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(screen.queryByText('canvas')).toBeNull();
  });

  it("offers the host's action with the reason: the File bar and its Run control are not drawn", () => {
    expectModelRules();
    setWindowOpenAreaRule(null);
    setWindowMidHeightRule(null);
    setWindowOldRuleRule(null);
    render(<ModelRulesGate failureAction={<button type="button">Send this failure to Vulcan</button>}><p>canvas</p></ModelRulesGate>);
    expect(screen.queryByRole('button', { name: 'Send this failure to Vulcan' })).toBeNull();
    act(() => failModelRules('The converter did not start.'));
    const send = screen.getByRole('button', { name: 'Send this failure to Vulcan' });
    // Beside Reload, outside the alert: only the reason is read out.
    expect(screen.getByRole('button', { name: 'Reload' }).parentElement).toBe(send.parentElement);
    expect(screen.getByRole('alert')).not.toContainElement(send);
  });
});

/**
 * A review prompt, not a proof: the calls that throw `ModelRulesPending` while a host's rules are still loading, and
 * every file outside a test that makes one, with why it cannot run before the rules: it is drawn inside the gated
 * canvas, it handles pending, or it runs only once the rules are ready. A new caller fails here until someone checks
 * that path and lists it. A caller reached only through a listed one is not found; each host lists its own callers.
 */
const THROWING = /\b(windowMidHeight|isOldRuleOpenArea|calculateDerivedWindowMidHeight|openAreaIsOldRule|openAreaIsOldRuleOn|openAreasToCheck|deriveTransparentOpeningDerivedValues|buildOpeningChoicePatch|partWithOpeningStyle|getTransparentExportMidHeight|roomsInRoof|roomInRoofLevel)\s*\(/;
const REVIEWED: Record<string, string> = {
  'packages/geometry-editor/src/components/ElementCreator.tsx': 'inside the gated canvas',
  'packages/geometry-editor/src/components/elementForms/buildingElementTransparent.tsx': 'inside the gated canvas; shows pending',
  'packages/geometry-editor/src/components/elementForms/WindowOpeningParts.tsx': 'inside the gated canvas; shows pending',
  'packages/geometry-editor/src/components/MultiSelectPanel.tsx': 'inside the gated canvas; waits on useModelRulesReady',
  'packages/geometry-editor/src/geometry/validation/partF/placement.ts': 'its own windowMidHeight: uses derivedWindowMidHeightOrPending',
  'packages/geometry-editor/src/lib/elementArea.ts': 'getTransparentExportMidHeight: called only by wallShapePatch.ts',
  'packages/geometry-editor/src/lib/hemieFabric.ts': 'roomInRoofLevel: a wall\'s HEM:EPC construction, read in the gated canvas and the store',
  'packages/geometry-editor/src/lib/modelPresets.ts': 'preset choices: from the gated canvas and the store',
  'packages/geometry-editor/src/lib/openingMove.ts': 'a window put on another wall or roof: while pending, its mid height keeps its share of the way up it',
  'packages/geometry-editor/src/lib/wallShapePatch.ts': 'wallShapePatch: a Shape commit from the wall form, inside the gated canvas',
  'packages/geometry-editor/src/lib/roofWallEdgeRefit.ts': 'a window refitted on save or open: keeps its stored mid height while pending',
  'packages/geometry-editor/src/lib/roofPart.ts': 'drawing a roof window: inside the gated canvas',
  'packages/geometry-editor/src/lib/roomsInRoof.ts': 'the room in the roof rule itself',
  'packages/geometry-editor/src/lib/savedCsvOnOpen.ts': 'the command line: registers the rules before it reads a file',
  'packages/geometry-editor/src/lib/transparentOpeningDerivedFields.ts': 'its store callers handle pending',
  'packages/geometry-editor/src/lib/windowOpenArea.ts': 'the rules themselves',
  'packages/geometry-editor/src/lib/windowOpenings.ts': 'the window opening helpers: their callers are listed here',
  'packages/geometry-editor/src/lib/zoneDerivation.ts': 'calculateDerivedWindowMidHeight and its pending form; the storey heights read the rooms in the roof, so an open waits for the rules (modelRulesSettled)',
  'packages/geometry-editor/src/stores/geometryStoreCore.ts': 'store actions: an edit before the rules marks the window pending',
  'packages/geometry-editor/src/stores/geometryStore/slices/ioSlice.ts': 'model open: uses derivedWindowMidHeightOrPending',
};

const COMMUNITY = join(import.meta.dirname, '../../../../..');
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === 'node_modules' || name === '__tests__' || name === 'generated') return [];
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

it('lists every file that calls a window rule that throws while the rules load', () => {
  const callers = [...sources(join(COMMUNITY, 'packages')), ...sources(join(COMMUNITY, 'apps'))]
    .filter((path) => readFileSync(path, 'utf8').split('\n').some((line) => THROWING.test(line) && !/^\s*(\*|\/\/)/.test(line)))
    .map((path) => relative(COMMUNITY, path))
    .sort();
  expect(callers).toEqual(Object.keys(REVIEWED).sort());
});
