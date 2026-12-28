// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useRef } from 'react';
import ReactDOM from 'react-dom';
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useDocumentSaveShortcut } from '../useDocumentSaveShortcut';
import type { GeometryDocumentHostPort } from '../../../../geometry-document/src/index';

function documentHostHarness(): GeometryDocumentHostPort {
  const completed = async () => Object.freeze({ status: 'completed' as const });
  const document = Object.freeze({
    fileName: 'Model.csv',
    text: '',
    derivedResources: Object.freeze([]),
    sourceFiles: Object.freeze([]),
    revision: 0,
    persistedRevision: 0,
    isDirty: false,
  });
  return Object.freeze({
    getSnapshot: () => Object.freeze({
      document,
      activeDocument: null,
      operation: null,
    }),
    subscribe: () => () => undefined,
    updateFileName: vi.fn(),
    isDirty: () => false,
    save: vi.fn(completed),
    newDocument: vi.fn(completed),
    open: vi.fn(completed),
    delete: vi.fn(completed),
    duplicate: vi.fn(completed),
    dispose: vi.fn(),
  });
}

function ShortcutOwner({
  documentHost,
  label,
  portalled = false,
  saveAction,
  saveDisabled = false,
}: Readonly<{
  documentHost: GeometryDocumentHostPort;
  label: string;
  portalled?: boolean;
  saveAction?: () => void;
  saveDisabled?: boolean;
}>) {
  const ownerRootRef = useRef<HTMLDivElement>(null);
  useDocumentSaveShortcut({ documentHost, ownerRootRef });
  const owner = (
    <div ref={ownerRootRef} data-testid={`${label}-root`}>
      <input aria-label={`${label} input`} />
      {saveAction && <button data-geometry-save-action disabled={saveDisabled} onClick={saveAction}>Save {label}</button>}
    </div>
  );
  return portalled ? ReactDOM.createPortal(owner, document.body) : owner;
}

function DisabledShortcutOwner() {
  const ownerRootRef = useRef<HTMLDivElement>(null);
  useDocumentSaveShortcut({ documentHost: null, ownerRootRef });
  return <div ref={ownerRootRef}>Disabled editor</div>;
}

function dispatchSaveShortcut(modifier: 'meta' | 'control'): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: 's',
    bubbles: true,
    cancelable: true,
    metaKey: modifier === 'meta',
    ctrlKey: modifier === 'control',
  });
  act(() => {
    document.dispatchEvent(event);
  });
  return event;
}

describe('useDocumentSaveShortcut', () => {
  it('ends the edit of the field in use before it saves, and leaves the field in use', () => {
    const order: string[] = [];
    render(<ShortcutOwner documentHost={documentHostHarness()} label="First" saveAction={() => order.push('save')} />);
    const field = screen.getByLabelText('First input');
    field.addEventListener('blur', () => order.push('field'));
    field.focus();
    dispatchSaveShortcut('meta');
    expect(order).toEqual(['field', 'save']);
    expect(document.activeElement).toBe(field);
  });

  it('routes keyboard Save through the focused editor action so review is shared', () => {
    const firstHost = documentHostHarness();
    const secondHost = documentHostHarness();
    const firstAction = vi.fn();
    const secondAction = vi.fn();
    render(<><ShortcutOwner documentHost={firstHost} label="First" saveAction={firstAction} />
      <ShortcutOwner documentHost={secondHost} label="Second" saveAction={secondAction} /></>);
    screen.getByRole('textbox', { name: 'Second input' }).focus();
    expect(dispatchSaveShortcut('meta').defaultPrevented).toBe(true);
    expect(secondAction).toHaveBeenCalledOnce();
    expect(firstAction).not.toHaveBeenCalled();
    expect(firstHost.save).not.toHaveBeenCalled();
    expect(secondHost.save).not.toHaveBeenCalled();
  });
  it('does not bypass a disabled Save action', () => {
    const host = documentHostHarness();
    const action = vi.fn();
    render(<ShortcutOwner documentHost={host} label="Only" saveAction={action} saveDisabled />);
    expect(dispatchSaveShortcut('control').defaultPrevented).toBe(true);
    expect(action).not.toHaveBeenCalled();
    expect(host.save).not.toHaveBeenCalled();
  });

  it.each(['meta', 'control'] as const)(
    'owns %s+S for the only mounted editor and prevents browser Save Page',
    (modifier) => {
      const documentHost = documentHostHarness();
      render(<ShortcutOwner documentHost={documentHost} label="Only" portalled />);

      const event = dispatchSaveShortcut(modifier);

      expect(event.defaultPrevented).toBe(true);
      expect(documentHost.save).toHaveBeenCalledOnce();
    },
  );

  it('routes Save exactly once to the editor containing the focused control', () => {
    const firstHost = documentHostHarness();
    const secondHost = documentHostHarness();
    render(
      <>
        <ShortcutOwner documentHost={firstHost} label="First" portalled />
        <ShortcutOwner documentHost={secondHost} label="Second" portalled />
      </>,
    );
    screen.getByRole('textbox', { name: 'Second input' }).focus();

    const event = dispatchSaveShortcut('meta');

    expect(event.defaultPrevented).toBe(true);
    expect(firstHost.save).not.toHaveBeenCalled();
    expect(secondHost.save).toHaveBeenCalledOnce();
  });

  it('does not claim an ambiguous shortcut when multiple editors have no focused owner', () => {
    const firstHost = documentHostHarness();
    const secondHost = documentHostHarness();
    render(
      <>
        <ShortcutOwner documentHost={firstHost} label="First" portalled />
        <ShortcutOwner documentHost={secondHost} label="Second" portalled />
      </>,
    );
    (document.activeElement as HTMLElement | null)?.blur();

    const event = dispatchSaveShortcut('control');

    expect(event.defaultPrevented).toBe(false);
    expect(firstHost.save).not.toHaveBeenCalled();
    expect(secondHost.save).not.toHaveBeenCalled();
  });

  it('preserves native Save behavior for an editable control outside the only editor', () => {
    const documentHost = documentHostHarness();
    render(
      <>
        <input aria-label="Outside input" />
        <ShortcutOwner documentHost={documentHost} label="Only" portalled />
      </>,
    );
    screen.getByRole('textbox', { name: 'Outside input' }).focus();

    const event = dispatchSaveShortcut('meta');

    expect(event.defaultPrevented).toBe(false);
    expect(documentHost.save).not.toHaveBeenCalled();
  });

  it('releases shortcut ownership when its editor unmounts', () => {
    const documentHost = documentHostHarness();
    const view = render(
      <ShortcutOwner documentHost={documentHost} label="Only" portalled />,
    );
    view.unmount();

    const event = dispatchSaveShortcut('control');

    expect(event.defaultPrevented).toBe(false);
    expect(documentHost.save).not.toHaveBeenCalled();
  });

  it('does not register an editor without document controls', () => {
    render(<DisabledShortcutOwner />);

    const event = dispatchSaveShortcut('meta');

    expect(event.defaultPrevented).toBe(false);
  });
});
