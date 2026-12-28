// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { GeometryDocumentHostPort } from '../../../../geometry-document/src';
import type { ReactNode } from 'react';
import { FilenameBar, type FilenameBarActionContext } from '../FilenameBar';
import { defineFilenameActionContributions } from '../../../../geometry-editor-host/src';
import {
  createGeometryStore,
  GeometryStoreProvider,
} from '../../stores/geometryStore';

function documentHostHarness(persistedRevision: number | null = 0, isDirty = false): GeometryDocumentHostPort {
  const completed = async () => Object.freeze({ status: 'completed' as const });
  const document = Object.freeze({
    fileName: 'Model.csv',
    text: '',
    derivedResources: Object.freeze([]),
    sourceFiles: Object.freeze([]),
    revision: 0,
    persistedRevision,
    isDirty,
  });
  const snapshot = Object.freeze({
    document,
    activeDocument: null,
    operation: null,
  });
  return Object.freeze({
    getSnapshot: () => snapshot,
    subscribe: () => () => undefined,
    updateFileName: vi.fn(),
    isDirty: () => isDirty,
    save: vi.fn(completed),
    newDocument: vi.fn(completed),
    open: vi.fn(completed),
    delete: vi.fn(completed),
    duplicate: vi.fn(completed),
    dispose: vi.fn(),
  });
}

function renderFilenameBar(scenariosBaseModelEnabled?: boolean, withLiveBuildError = false) {
  const store = createGeometryStore();
  store.getState().setComplianceSettings({ scenariosBaseModelEnabled });

  return render(
    <GeometryStoreProvider store={store}>
      <FilenameBar
        documentHost={documentHostHarness()}
        saveStatus="idle"
        saveError={null}
        buildError={withLiveBuildError ? 'Schema validation failed' : null}
        buildErrorItems={withLiveBuildError ? [{
          source: 'schema',
          message: '"NumberOfBedrooms" is a required property',
          path: '/',
          keyword: 'required',
        }] : []}
      />
    </GeometryStoreProvider>,
  );
}

describe('FilenameBar validation readiness', () => {
  it('shows the persisted failed-verdict chip and explanatory dropdown after reload', async () => {
    const user = userEvent.setup();
    renderFilenameBar(false);

    await user.click(screen.getByRole('button', { name: 'Not validated' }));

    expect(screen.getByText(
      'This saved model is hidden from Scenarios until it passes validation on re-save.',
    )).toBeInTheDocument();
    // The readiness dropdown has nothing to copy; the header must not offer the
    // "Copy error" control that build-error mode renders.
    expect(screen.queryByRole('button', { name: 'Copy error' })).not.toBeInTheDocument();
  });

  it('does not double-render the persisted chip while live build errors are present', () => {
    renderFilenameBar(false, true);

    expect(screen.getByRole('button', { name: 'Build Error (1)' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Not validated' })).not.toBeInTheDocument();
  });

  it('opens on a host surface\'s event with the host\'s rows, under their heading after the build errors', () => {
    const select = vi.fn();
    const store = createGeometryStore();
    const hostIssues = { heading: 'Overheating', rows: [{ key: 'w1', location: 'Window 1', message: 'Choose a room type.', select }] };
    const { rerender } = render(
      <GeometryStoreProvider store={store}>
        <FilenameBar documentHost={documentHostHarness()} saveStatus="idle" saveError={null} hostIssues={hostIssues} />
      </GeometryStoreProvider>,
    );
    // The host's rows alone do not raise the chip.
    expect(screen.queryByRole('button', { name: /Build Error/ })).not.toBeInTheDocument();
    act(() => { window.dispatchEvent(new CustomEvent('open-build-errors')); });
    expect(screen.getByText('Overheating')).toBeInTheDocument();
    expect(screen.getByText('1 error')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Choose a room type.' }));
    expect(select).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Overheating')).not.toBeInTheDocument();

    rerender(
      <GeometryStoreProvider store={store}>
        <FilenameBar documentHost={documentHostHarness()} saveStatus="idle" saveError={null} hostIssues={hostIssues}
          buildErrorItems={[{ source: 'schema', message: '"NumberOfBedrooms" is a required property', path: '/', keyword: 'required' }]} />
      </GeometryStoreProvider>,
    );
    act(() => { window.dispatchEvent(new CustomEvent('open-build-errors')); });
    expect(screen.getByText('HEM input build failed')).toBeInTheDocument();
    expect(screen.getByText('Overheating')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose a room type.' })).toBeInTheDocument();
  });

  it('does not show Not validated for a draft that was never saved', () => {
    const store = createGeometryStore();
    store.getState().setComplianceSettings({ scenariosBaseModelEnabled: false });
    render(
      <GeometryStoreProvider store={store}>
        <FilenameBar documentHost={documentHostHarness(null)} saveStatus="idle" saveError={null} />
      </GeometryStoreProvider>,
    );

    expect(screen.queryByRole('button', { name: 'Not validated' })).not.toBeInTheDocument();
  });

  it('keeps a data-loss load warning on the red chip without blocking Save', () => {
    render(
      <GeometryStoreProvider store={createGeometryStore()}>
        <FilenameBar documentHost={documentHostHarness()} saveStatus="idle" saveError={null}
          buildError="Loaded with 1 data warning(s)"
          buildErrorItems={[
            { source: 'build', severity: 'warning', message: 'Opening the model updated 1 value.' },
            { source: 'build', message: 'Wall 1: extra_json was malformed and its overrides were dropped.' },
          ]} />
      </GeometryStoreProvider>,
    );

    expect(screen.getByRole('button', { name: 'Build Error (1)' })).toBeInTheDocument();
    // Nothing changed since the file was saved, so there is nothing to save (the button said Save before).
    expect(screen.getByRole('button', { name: 'Saved' })).toBeEnabled();
  });

  it('shows no chip beside Save when there are only notices', () => {
    render(
      <GeometryStoreProvider store={createGeometryStore()}>
        <FilenameBar
          documentHost={documentHostHarness()}
          saveStatus="idle"
          saveError={null}
          buildError="Loading changed the file"
          buildErrorItems={[{ source: 'schema', severity: 'warning', path: '/', message: 'Opening the model updated 1 value.' }]}
        />
      </GeometryStoreProvider>,
    );

    expect(screen.queryByRole('button', { name: /Notice|Build Error/ })).not.toBeInTheDocument();
  });

  it('shows the live check\'s errors on open, before any save, beside a load notice', () => {
    const store = createGeometryStore();
    store.getState().setTargetValidation({ hemVersion: '0.13.2', items: [{ source: 'schema', path: '/OnSiteGeneration/PV/mounting_type', message: 'PV: mounting type is required.' }] });
    render(
      <GeometryStoreProvider store={store}>
        <FilenameBar documentHost={documentHostHarness()} saveStatus="idle" saveError={null}
          buildErrorItems={[{ source: 'build', severity: 'warning', message: 'Opening the model updated 1 value.' }]} />
      </GeometryStoreProvider>,
    );
    // The notice is not an error: it is listed under a Notices heading, after the errors.
    fireEvent.click(screen.getByRole('button', { name: 'Build Error (1)' }));
    expect(screen.getByText('1 error')).toBeInTheDocument();
    const heading = screen.getByText('Notices');
    expect(screen.getAllByText('PV: mounting type is required.')[0].compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(heading.compareDocumentPosition(screen.getAllByText('Opening the model updated 1 value.')[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a new model with nothing entered yet does not shout its live check\'s errors; the first entry shows them', () => {
    const store = createGeometryStore();
    store.getState().setTargetValidation({ hemVersion: '0.13.2', items: [{ source: 'schema', path: '/Postcode', message: 'Enter the postcode.' }] });
    const bar = (isDirty: boolean) => (
      <GeometryStoreProvider store={store}>
        <FilenameBar documentHost={documentHostHarness(null, isDirty)} saveStatus="idle" saveError={null} />
      </GeometryStoreProvider>
    );
    const view = render(bar(false));
    // As the FHS empty model: no Build Error chip before anything is drawn or entered.
    expect(screen.queryByRole('button', { name: /Build Error/ })).not.toBeInTheDocument();
    view.rerender(bar(true));
    expect(screen.getByRole('button', { name: 'Build Error (1)' })).toBeInTheDocument();
  });

  it('shows a long notice\'s first line, with the rest under Details', () => {
    const store = createGeometryStore();
    store.getState().setTargetValidation({ hemVersion: '0.13.2', items: [{ source: 'schema', path: '/OnSiteGeneration/PV/mounting_type', message: 'PV: mounting type is required.' }] });
    render(
      <GeometryStoreProvider store={store}>
        <FilenameBar documentHost={documentHostHarness()} saveStatus="idle" saveError={null}
          buildErrorItems={[{ source: 'build', severity: 'warning', message: 'Opening the model updated 2 values. Save to keep them.\nWall 1 area changed from 1 to 2; Wall 2 area 3 → 4.' }]} />
      </GeometryStoreProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Build Error (1)' }));
    expect(screen.getByText('Opening the model updated 2 values. Save to keep them.')).toBeInTheDocument();
    expect(screen.getByText(/Wall 1 area changed from 1 to 2/).closest('details')).not.toBeNull();
  });

  it.each([true, undefined])('renders no readiness chip for a %s verdict', (verdict) => {
    renderFilenameBar(verdict);

    expect(screen.queryByRole('button', { name: /Build Error|Not validated/ })).not.toBeInTheDocument();
  });
});


describe('FilenameBar Save button', () => {
  const bar = (documentHost: GeometryDocumentHostPort, props: Partial<Parameters<typeof FilenameBar>[0]> = {}) => (
    <GeometryStoreProvider store={createGeometryStore()}><FilenameBar documentHost={documentHost} saveStatus="idle" saveError={null} {...props} /></GeometryStoreProvider>
  );
  const save = () => document.querySelector('[data-geometry-save-action]') as HTMLButtonElement;

  it.each([
    ['Saved for a saved file with nothing changed', 0, false, 'idle', 'Saved'],
    ['Saved, quiet, straight after a save', 0, false, 'success', 'Saved'],
    ['Save for an edit', 0, true, 'idle', 'Save'],
    ['Save for an edit made while the last save was going on', 0, true, 'success', 'Save'],
    ['Save for a draft with no saved file', null, false, 'idle', 'Save'],
    ['Save after a save that failed, though nothing changed since', 0, false, 'error', 'Save'],
    ['Saving… while it saves', 0, true, 'saving', 'Saving…'],
  ] as const)('reads %s', (_name, revision, dirty, saveStatus, text) => {
    render(bar(documentHostHarness(revision, dirty), { saveStatus }));
    expect(save()).toHaveTextContent(new RegExp(`^${text}$`));
    expect(save().querySelector('path[d^="M20 6L9 17"]') !== null).toBe(text === 'Saved');
    expect(save()).toHaveAttribute('data-save-state', { 'Saved': 'saved', 'Save': 'save', 'Saving…': 'saving' }[text]);
    if (text === 'Saved') expect(save()).toHaveAccessibleDescription('Nothing changed since the last save. Click to save again.');
  });

  it('saves on every press, also on Saved: the file may be gone or changed outside Vulcan', () => {
    const clean = documentHostHarness(0, false);
    render(bar(clean));
    fireEvent.click(save());
    expect(clean.save).toHaveBeenCalledOnce();
  });

  it("takes the host's words where the host knows more", () => {
    const documentHost = documentHostHarness(0, false);
    render(bar(documentHost, { filenameActionContributions: defineFilenameActionContributions<FilenameBarActionContext, ReactNode>({ filenameActions: [
      { id: 'shared', placement: 'save', render: () => null, renderSaveButton: (_context, button) => button({ text: 'Not saved', kind: 'not_saved', hint: 'Offline.' }) },
    ] }) }));
    expect(save()).toHaveTextContent(/^Not saved$/);
    expect(save()).toHaveAccessibleDescription('Offline.');
    fireEvent.click(save());
    expect(documentHost.save).toHaveBeenCalledOnce();
  });
});

describe('FilenameBar migration review', () => {
  it('requires an explicit choice for selected affected elements and keeps others unresolved', async () => {
    const user = userEvent.setup();
    const store = createGeometryStore();
    const wall = (id: string) => ({ id, name: `Party ${id}`, type: 'BuildingElementPartyWall' as const, zoneId: 'z', width: 2, height: 3, area: 6, parent_element: null, coordinates: [], extra_json: { u_value: .25 } });
    store.setState({ sourceCsvVersion: 2, elementsById: { a: wall('a'), b: wall('b') }, elementIds: ['a', 'b'] });
    const documentHost = documentHostHarness();
    render(<GeometryStoreProvider store={store}><FilenameBar documentHost={documentHost} saveStatus="idle" saveError={null} /></GeometryStoreProvider>);
    expect(screen.queryByRole('combobox', { name: 'U-value meaning' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(documentHost.save).not.toHaveBeenCalled();
    expect(store.getState().elementsById.a.extra_json?.u_value_interpretation).toBeUndefined();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Upgrade CSV' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply and save' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: /Party a/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Party b/ })).toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: /Party b/ }));
    const apply = screen.getByRole('button', { name: 'Apply' });
    expect(apply).toBeDisabled();
    await user.selectOptions(screen.getByRole('combobox', { name: 'U-value meaning' }), 'whole_wall');
    await user.click(apply);
    expect(store.getState().getCsvMigrationIssues().map(issue => issue.elementName)).toEqual(['Party b']);
    expect(store.getState().elementsById.a.extra_json?.u_value_whole_wall).toBe(.25);
    expect(screen.getByRole('combobox', { name: 'U-value meaning' })).toHaveValue('');
    expect(documentHost.save).not.toHaveBeenCalled();
    expect(screen.getByRole('checkbox', { name: /Party b/ })).toBeChecked();
    await user.selectOptions(screen.getByRole('combobox', { name: 'U-value meaning' }), 'half_construction');
    await user.click(screen.getByRole('button', { name: 'Apply and save' }));
    expect(store.getState().getCsvMigrationIssues()).toEqual([]);
    expect(store.getState().elementsById.b.extra_json?.u_value_interpretation).toBe('half_construction');
    expect(documentHost.save).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog', { name: 'Check party-wall U-values' })).not.toBeInTheDocument();
  });
});

describe('FilenameBar build error rows', () => {
  it('collapses schema errors under the converter error on the same element and navigates to its input', async () => {
    const user = userEvent.setup();
    const store = createGeometryStore();
    const element = (id: string, name: string) => ({ id, name, type: 'BuildingElementTransparent' as const, zoneId: 'z1', coordinates: [{ x: 0, y: 0, z: 3 }] });
    store.setState({
      zones: [{ id: 'z1', name: 'Zone 1' }] as never,
      elementsById: { w1: element('w1', 'Window 1'), w10: element('w10', 'Window 10') } as never,
      elementIds: ['w1', 'w10'],
    });
    render(
      <GeometryStoreProvider store={store}>
        <FilenameBar
          documentHost={documentHostHarness()}
          saveStatus="idle"
          saveError={null}
          buildError="Schema validation failed"
          buildErrorItems={[
            { source: 'schema', code: 'E_TARGET_INPUT', path: '/Zone/Zone 1/BuildingElement/Window 1/mid_height', message: 'Whole-window and airflow-division mid-heights disagree.' },
            { source: 'schema', code: 'E026', keyword: 'required', path: '/Zone/Zone 1/BuildingElement/Window 1/window_part_list/0', message: '"mid_height" is a required property' },
            { source: 'schema', code: 'E026', keyword: 'required', path: '/Zone/Zone 1/BuildingElement/Window 10/window_part_list/0', message: '"free_area_height" is a required property' },
          ]}
        />
      </GeometryStoreProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Build Error (2)' }));
    expect(screen.getByText('2 errors')).toBeInTheDocument();
    expect(screen.getByText('Details (+1 related)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Whole-window and airflow-division mid-heights disagree.' }));
    expect(store.getState().selection).toEqual({ type: 'element', id: 'w1' });
    expect(store.getState().goToRequest).toMatchObject({ id: 'w1', fieldKey: 'mid_height' });
    expect(store.getState().currentFloorZ).toBe(3);
  });
});

describe('FilenameBar action placement', () => {
  it('renders save-placed actions beside Save and the rest with the leading actions', () => {
    const store = createGeometryStore();
    const contributions = defineFilenameActionContributions<FilenameBarActionContext, ReactNode>({
      filenameActions: [
        { id: 'lead', render: () => <button type="button">Lead</button> },
        { id: 'menu', placement: 'save', render: () => <button type="button">Save menu</button> },
      ],
    });
    const { container } = render(
      <GeometryStoreProvider store={store}>
        <FilenameBar
          documentHost={documentHostHarness()}
          saveStatus="idle"
          saveError={null}
          filenameActionContributions={contributions}
        />
      </GeometryStoreProvider>,
    );
    const saveStack = container.querySelector('.filename-bar-save-stack')!;
    expect(saveStack.contains(screen.getByRole('button', { name: 'Save menu' }))).toBe(true);
    expect(container.querySelector('.filename-bar-left')!.contains(screen.getByRole('button', { name: 'Lead' }))).toBe(true);
  });
});

describe('FilenameBar with no errors', () => {
  it('shows no chip for lodgement evidence or notices alone', () => {
    const store = createGeometryStore();
    store.getState().setTargetValidation({ hemVersion: '0.13.2', items: [
      { source: 'schema', severity: 'warning', code: 'W_TARGET_EVIDENCE', path: '/Zone/Zone 1/BuildingElement/Wall (N)/u_value', message: "'Wall (N)' states its U-value: 0.18. Enter this value only if documented: keep the document." },
      { source: 'schema', severity: 'warning', code: 'W_TARGET_INPUT', path: '/Zone', message: 'A note.' },
    ] });
    render(
      <GeometryStoreProvider store={store}>
        <FilenameBar documentHost={documentHostHarness()} saveStatus="idle" saveError={null} />
      </GeometryStoreProvider>,
    );
    expect(screen.queryByRole('button', { name: /^(Check|Build Error|Not validated)/ })).not.toBeInTheDocument();
  });
});

describe('FilenameBar rejected save', () => {
  it('keeps the Build Error chip for a save rejected with no items, beside the live notices', () => {
    const store = createGeometryStore();
    store.getState().setTargetValidation({ hemVersion: '0.13.2', items: [{ source: 'schema', severity: 'warning', code: 'W_TARGET_INPUT', path: '/Zone', message: 'A note.' }] });
    render(
      <GeometryStoreProvider store={store}>
        <FilenameBar documentHost={documentHostHarness()} saveStatus="error" saveError={null} buildError="Conversion failed" />
      </GeometryStoreProvider>,
    );
    expect(screen.getByRole('button', { name: /^Build Error/ })).toHaveClass('status-chip--error');
  });

  it('shows no Build Error chip beside a contribution that replaces it; the list opens under its anchor, titled and grouped by the host', () => {
    const store = createGeometryStore();
    store.getState().setTargetValidation({ hemVersion: '1.0.0a9', items: [{ source: 'schema', path: '/SpaceHeatSystem', message: 'Add a space heating system.' }] });
    store.getState().setComplianceSettings({ scenariosBaseModelEnabled: false });
    const contributions = defineFilenameActionContributions<FilenameBarActionContext, ReactNode>({
      filenameActions: [{ id: 'run', placement: 'save', replacesBuildErrorChip: true, render: () => <span data-testid="host-run">Run</span> }],
    });
    render(
      <GeometryStoreProvider store={store}>
        <FilenameBar documentHost={documentHostHarness()} saveStatus="idle" saveError={null} filenameActionContributions={contributions}
          hostIssues={{ title: 'Run blockers', errorsHeading: 'Energy', heading: 'Overheating',
            rows: [{ key: 'w', location: 'Window 2', message: 'Enter a measured equivalent area.' }] }} />
      </GeometryStoreProvider>,
    );
    expect(screen.getByTestId('host-run')).toBeInTheDocument();
    // Neither the error chip nor the saved file's Not validated chip: the host's control says it.
    expect(screen.queryByRole('button', { name: /Build Error|Not validated/ })).not.toBeInTheDocument();
    const anchor = screen.getByTestId('host-run');
    anchor.getBoundingClientRect = () => ({ left: 548, right: 806, bottom: 170 } as DOMRect);
    act(() => { window.dispatchEvent(new CustomEvent('open-build-errors', { detail: { anchor: { current: anchor } } })); });
    const list = document.querySelector('.save-error-dropdown') as HTMLElement;
    // It ends at the button's right edge (806 - 420), so it does not reach over the side panels right of the File bar.
    expect(list.style.left).toBe('386px');
    expect(list.querySelector('.files-dropdown-title')).toHaveTextContent(/^Run blockers2$/);
    expect([...list.querySelectorAll('.save-error-notices-heading')].map(heading => heading.textContent)).toEqual(['Energy', 'Overheating']);
  });

  it('counts a save rejected with no items as one in the host\'s title, as the host\'s control counts it', () => {
    const store = createGeometryStore();
    const contributions = defineFilenameActionContributions<FilenameBarActionContext, ReactNode>({
      filenameActions: [{ id: 'run', placement: 'save', replacesBuildErrorChip: true, render: () => <span>Run</span> }],
    });
    render(
      <GeometryStoreProvider store={store}>
        <FilenameBar documentHost={documentHostHarness()} saveStatus="idle" saveError={null} buildError="Conversion failed: the walls do not close."
          filenameActionContributions={contributions} hostIssues={{ title: 'Run blockers', errorsHeading: 'Energy', heading: 'Overheating', rows: [] }} />
      </GeometryStoreProvider>,
    );
    act(() => { window.dispatchEvent(new CustomEvent('open-build-errors')); });
    expect(document.querySelector('.save-error-dropdown .files-dropdown-title')).toHaveTextContent(/^Run blockers1$/);
  });

  it('titles the host\'s list "Notices" when it holds only notices: nothing blocks', () => {
    const store = createGeometryStore();
    store.getState().setTargetValidation({ hemVersion: '0.13.2', items: [{ source: 'schema', severity: 'warning', path: '/', message: 'The roof extends past the walls.' }] });
    const contributions = defineFilenameActionContributions<FilenameBarActionContext, ReactNode>({
      filenameActions: [{ id: 'run', placement: 'save', replacesBuildErrorChip: true, render: () => <span>Run</span> }],
    });
    render(
      <GeometryStoreProvider store={store}>
        <FilenameBar documentHost={documentHostHarness()} saveStatus="idle" saveError={null}
          filenameActionContributions={contributions} hostIssues={{ title: 'Run blockers', errorsHeading: 'Energy', heading: 'Overheating', rows: [] }} />
      </GeometryStoreProvider>,
    );
    act(() => { window.dispatchEvent(new CustomEvent('open-build-errors')); });
    expect(document.querySelector('.save-error-dropdown .files-dropdown-title')).toHaveTextContent(/^Notices$/);
    // The title says it once: no heading repeats it.
    expect(document.querySelector('.save-error-dropdown .save-error-notices-heading')).toBeNull();
    expect(screen.getByText('The roof extends past the walls.')).toBeInTheDocument();
  });

  it('keeps the chip and its own title for a host without a replacing contribution', () => {
    renderFilenameBar(undefined, true);
    fireEvent.click(screen.getByRole('button', { name: /^Build Error/ }));
    expect(screen.getByText('HEM input build failed')).toBeInTheDocument();
    expect(screen.queryByText('Energy')).not.toBeInTheDocument();
  });
});
