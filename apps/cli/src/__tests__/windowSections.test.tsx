// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A window's glazing sections, checked by the real converter and read where the assessor sees them: each message and
 * outline is on the section that has the fault, in the window's form and in Edit multiple, and what it says clears it.
 * One section is the whole window: it states no width.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../packages/geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../packages/geometry-editor-host/src/workspaceResourcePort';
import { ElementCreator } from '../../../../packages/geometry-editor/src/components/ElementCreator';
import { MultiSelectPanel } from '../../../../packages/geometry-editor/src/components/MultiSelectPanel';
import type { Element } from '../../../../packages/geometry-editor/src/geometry/types';
import { fieldRowNode } from '../../../../packages/geometry-editor/src/lib/fieldKey';
import { canonicalGeometrySchemaPort } from '../../../../packages/geometry-editor/src/lib/geometrySchemaPort';
import { runBlockerRows } from '../../../../packages/geometry-editor/src/lib/buildErrorDisplay';
import { resolveIssueTarget } from '../../../../packages/geometry-editor/src/lib/issueTarget';
import { registerModelRules } from '../../../../packages/geometry-editor/src/lib/modelRules';
import { createGeometryStore, GeometryStoreProvider } from '../../../../packages/geometry-editor/src/stores/geometryStore';
import { savedCsvOnOpen } from '../../../../packages/geometry-editor/src/lib/savedCsvOnOpen';
import { EPC_TARGET_BUNDLE_ID, savedCsvRulesForProfile } from '../profiles';
import type { loadModelWasm } from '../wasm';

const here = (path: string) => join(import.meta.dirname, path);
const BUNGALOW = readFileSync(here('fixtures/epc_existing_building.csv'), 'utf8').replace(/^(Metadata.*\n)/, `$1TargetBundleId,${EPC_TARGET_BUNDLE_ID}\n`);
const EPC_DEFAULTS = readFileSync(here('../../../../data/defaults/defaults_template_epc.json'), 'utf8');
const schemaPort = { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands: true, liveTargetCheck: true }) } as typeof canonicalGeometrySchemaPort;

// By file path: `loadModelWasm` gives Node's `fs` a URL, which is jsdom's own class here.
const WASM = here('../../../geometry-editor/src/generated/model-wasm/vulcan_model_wasm_bg.wasm');
// Loaded when the tests run: Vite resolves each import of a browser test as it loads the file, also in the lane that
// skips these tests for want of the generated model WASM (`../convert` imports it too).
const GLUE = here('../../../geometry-editor/src/generated/model-wasm/vulcan_model_wasm.js');
let convertOpenedCsv: typeof import('../convert').convertOpenedCsv;
let epcSchemaText: typeof import('../convert').epcSchemaText;
let wasm: Awaited<ReturnType<typeof loadModelWasm>>;
type Section = Readonly<{ window_type?: string; width_fraction?: number }>;

afterEach(cleanup);

/** The bungalow with two windows of these sections, saved and opened again; `count` of the windows are in the form. */
function open(sections: readonly Section[], count = 1) {
  const draft = createGeometryStore({ defaultDefaultsPath: null, schemaPort });
  draft.getState().loadFromCSV(BUNGALOW);
  const windows = (store: typeof draft) => (Object.values(store.getState().elementsById) as Element[])
    .filter((element) => element.type === 'BuildingElementTransparent').slice(0, count);
  expect(windows(draft)).toHaveLength(count);
  for (const window of windows(draft)) draft.getState().updateElement(window.id, { extra_json: { ...window.extra_json, window_sections: sections } } as never);
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort });
  const saved = draft.getState().generateCSV();
  const { notices } = store.getState().loadFromCSV(saved);
  const ids = windows(store).map((window) => window.id);
  /** The live check: the converter's answer for the model as it is now. */
  const check = () => act(() => {
    const response = convertOpenedCsv(wasm, store.getState().generateCSV(), 'epc', epcSchemaText, EPC_DEFAULTS);
    const items = (response.validation?.errors ?? []).filter((item) => item.path.includes('window_sections'));
    store.setState({ targetValidation: { hemVersion: 'epc', items } } as never);
  });
  check();
  store.getState().setSelectedElementIds(ids);
  if (count === 1) store.getState().setSelection({ type: 'element', id: ids[0]! });
  const { container } = render(
    <GeometryEditorServicePortsProvider schemaPort={schemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        {count === 1 ? <ElementCreator selection={{ type: 'element', id: ids[0]! }} setSelection={() => {}} useCard={false} />
          : <MultiSelectPanel selectedElementIds={ids} onDelete={() => {}} />}
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  const row = (section: number, field: string) => fieldRowNode(container, `window_sections.${section - 1}.${field}`)!;
  const control = (section: number, field: string) => row(section, field).querySelector<HTMLInputElement | HTMLSelectElement>('input, select')!;
  const stored = () => windows(store).map((window) => window.extra_json?.window_sections);
  return {
    store, saved, notices, stored,
    /** The Run blockers list's rows: the window each names, the field its link goes to, and its sentence. */
    blockers: () => {
      const { elementsById, targetValidation, zones } = store.getState();
      return runBlockerRows([], targetValidation!.items, (path) => resolveIssueTarget(path, { zones, elements: Object.values(elementsById) })).map((row) => {
        const target = resolveIssueTarget(row.item.path, { zones, elements: Object.values(elementsById) });
        return [target.elementName, target.fieldKey, row.userMessage];
      });
    },
    check,
    /** Each message, with the section and field it stands under; that field, and no other, is outlined. */
    shown: () => {
      const rows = sections.flatMap((_, i) => ['window_type', 'width_fraction'].map((field) => ({ i, field, node: fieldRowNode(container, `window_sections.${i}.${field}`) })));
      const said = rows.flatMap(({ i, field, node }) => [...node?.querySelectorAll('.field-issue-message') ?? []].map((message) => [i + 1, field, message.textContent!.replace(/^Error: /, '')]));
      const outlined = rows.filter(({ node }) => node?.querySelector('[aria-invalid="true"]')).map(({ i, field }) => [i + 1, field]);
      expect(outlined).toEqual(said.map(([i, field]) => [i, field]));
      return said;
    },
    messages: () => [...container.querySelectorAll('.field-issue-message')].filter((node) => /section|opening type/i.test(node.textContent!)).length,
    enter: (section: number, field: string, value: string) => {
      const input = control(section, field);
      fireEvent.change(input, { target: { value } });
      fireEvent.blur(input);
      check();
    },
  };
}

const closed = (width_fraction?: number): Section => ({ window_type: 'closed', width_fraction });

describe.skipIf(!existsSync(WASM))('the glazing sections of a window', () => {
  beforeAll(async () => {
    wasm = await import(/* @vite-ignore */ GLUE);
    ({ convertOpenedCsv, epcSchemaText } = await import('../convert'));
    wasm.initSync({ module: readFileSync(WASM) });
    registerModelRules(wasm as unknown as Record<string, unknown>, 'run scripts/build-model-wasm.sh.');
  });

  it.each([
    ['section 2', [closed(), {}], [2]],
    ['section 1', [{}, closed()], [1]],
    ['both sections', [{}, {}], [1, 2]],
  ] as const)('a blank opening type of %s: the message and the outline are on it, and a choice clears them', (_, sections, blank) => {
    const form = open(sections);
    expect(form.shown()).toEqual(blank.map((n) => [n, 'window_type', `Choose the opening type of section ${n}.`]));
    expect(form.messages()).toBe(blank.length);
    expect(form.blockers()).toEqual(blank.map((n) => ['Window', `window_sections.${n - 1}.window_type`, `Choose the opening type of section ${n}.`]));
    for (const n of blank) form.enter(n, 'window_type', 'closed');
    expect(form.messages()).toBe(0);
  });

  it.each([
    ['over 100%', [closed(0.7), closed(0.7)], [2, 'The section widths add up to 140%. Change the widths to add up to 100%.'], [2, '30']],
    ['under 100%', [closed(0.3), closed(0.3)], [2, 'The section widths add up to 60%. Change the widths to add up to 100%.'], [2, '70']],
    ['100% beside a blank one', [closed(1), closed()], [1, 'The section widths add up to 100%, so section 2 has no width. Change the widths to add up to less than 100%.'], [1, '60']],
    ['one over 100%', [closed(), closed(1.5)], [2, 'The width of section 2 is 150%. Enter a width above 0% and no more than 100%.'], [2, '50']],
  ] as const)('widths, %s: the message is under Width, and what it says clears it', (_, sections, [n, message], [at, width]) => {
    const form = open(sections);
    expect(form.shown()).toEqual([[n, 'width_fraction', message]]);
    expect(form.blockers()).toEqual([['Window', `window_sections.${n - 1}.width_fraction`, message]]);
    form.enter(at, 'width_fraction', width);
    expect(form.messages()).toBe(0);
  });

  it('Edit multiple says it once for both windows, on the same field, and one entry clears it', () => {
    const form = open([closed(0.7), { width_fraction: 0.7 }], 2);
    expect(form.shown()).toEqual([
      [2, 'window_type', 'All 2: Choose the opening type of section 2.'],
      [2, 'width_fraction', 'All 2: The section widths add up to 140%. Change the widths to add up to 100%.'],
    ]);
    form.enter(2, 'window_type', 'closed');
    form.enter(2, 'width_fraction', '30');
    expect(form.messages()).toBe(0);
  });

  it('Remove leaves one section with no width and nothing to undo by hand; Undo brings both widths back', () => {
    const both = [closed(0.5), closed(0.5)];
    const form = open(both);
    act(() => form.store.getState().seedHistory('load'));
    fireEvent.click(screen.getByRole('button', { name: 'Remove glazing section 2' }));
    form.check();
    expect(form.stored()).toEqual([[{ window_type: 'closed' }]]);
    expect(form.messages()).toBe(0);
    expect(screen.queryByText('Width', { selector: '.standard-input-label' })).toBeNull();
    act(() => form.store.getState().undo());
    expect(form.stored()).toEqual([both]);
  });

  it('a saved width on the one section goes when the model opens or runs, with a line in the notice, and once', () => {
    const line = 'The section width of Window (40%) is left out, because its one glazing section is the whole window';
    const form = open([closed(0.4)]);
    expect(form.saved).toContain('width_fraction');
    expect(form.stored()).toEqual([[{ window_type: 'closed' }]]);
    expect(form.notices.join('\n')).toContain(line);
    expect(form.blockers()).toEqual([]);
    const again = createGeometryStore({ defaultDefaultsPath: null, schemaPort });
    expect(again.getState().loadFromCSV(form.store.getState().generateCSV()).notices.join('\n')).not.toContain('section width');
    // A run, the command line and Scenarios read the file without opening it.
    const run = savedCsvOnOpen(form.saved, savedCsvRulesForProfile('epc'));
    expect(run.lines).toEqual([line]);
    expect(run.csv).toBe(form.saved.replace(',""width_fraction"":0.4', ''));
    expect(savedCsvOnOpen(run.csv, savedCsvRulesForProfile('epc')).lines).toEqual([]);
  });

  it('good sections say nothing', () => {
    expect(open([closed(0.4), closed()]).messages()).toBe(0);
  });
});
