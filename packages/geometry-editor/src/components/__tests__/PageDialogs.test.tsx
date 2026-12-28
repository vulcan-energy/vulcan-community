// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import '@testing-library/jest-dom/vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { PageDialogs } from '../PageDialogs';
import { changeWithUndo, currentUndoToast, dismissPageNotice, dismissUndoToast, showNotice } from '../../lib/undoToast';
import { createGeometryStore } from '../../stores/geometryStore';
import { ask, askText, choose } from '../../lib/question';

// The app says and asks in the page, never in a browser dialog (the lint rule `no-alert`).
describe('PageDialogs', () => {
  afterEach(() => act(() => {
    dismissUndoToast();
    dismissPageNotice();
  }));

  it('shows a page notice until it is dismissed; a canvas notice is not its own, and its offer of Undo stays', () => {
    render(<PageDialogs />);
    act(() => showNotice('Vulcan copied the JSON.', { at: 'canvas' }));
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    const store = createGeometryStore({ defaultDefaultsPath: null });
    store.getState().seedHistory('load');
    act(() => { changeWithUndo(store, 'Added a zone', () => store.getState().addZone({ name: 'Dwelling', floorArea: 16, height: 2.8, volume: 44.8 })); });
    act(() => showNotice('The lodgement was not created.', { at: 'page', error: true }));
    expect(screen.getByRole('status')).toHaveTextContent('The lodgement was not created.');
    expect(screen.getByText('The lodgement was not created.')).toHaveClass('undo-toast-message--error');
    expect(currentUndoToast()).toMatchObject({ message: 'Added a zone' });
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(currentUndoToast()).toMatchObject({ message: 'Added a zone' });
  });

  it('asks in a dialog with focus on Cancel: the answer gives true, Cancel and Escape false', async () => {
    render(<PageDialogs />);
    let asked!: Promise<boolean>;
    act(() => { asked = ask({ title: 'Remove plot', message: 'Remove the plot?', answer: 'Remove', danger: true }); });
    expect(screen.getByRole('dialog', { name: 'Remove plot' })).toHaveTextContent('Remove the plot?');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await expect(asked).resolves.toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();

    act(() => { asked = ask({ title: 'Withdraw review request', message: 'Withdraw it?', answer: 'Withdraw' }); });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await expect(asked).resolves.toBe(false);

    act(() => { asked = ask({ title: 'Replace file', message: 'Replace it?', answer: 'Replace' }); });
    fireEvent.keyDown(document, { key: 'Escape' });
    await expect(asked).resolves.toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a choice question shows both actions, each one click: the second gives other, Cancel null', async () => {
    render(<PageDialogs />);
    let chosen!: Promise<'answer' | 'other' | null>;
    const question = { title: 'File changed', message: 'Replace or open?', answer: 'Replace', otherAnswer: 'Open', danger: true };
    act(() => { chosen = choose(question); });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    await expect(chosen).resolves.toBe('other');
    act(() => { chosen = choose(question); });
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }));
    await expect(chosen).resolves.toBe('answer');
    act(() => { chosen = choose(question); });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await expect(chosen).resolves.toBeNull();
  });

  it('a second question answers the first No and gets its own dialog, with focus on Cancel', async () => {
    render(<PageDialogs />);
    let first!: Promise<boolean>;
    act(() => { first = ask({ title: 'First', message: 'One?', answer: 'Yes' }); });
    screen.getByRole('button', { name: 'Yes' }).focus();
    act(() => { void ask({ title: 'Second', message: 'Two?', answer: 'Yes' }); });
    await expect(first).resolves.toBe(false);
    expect(screen.getByRole('dialog', { name: 'Second' })).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
  });

  it('a text question takes the typed line, with focus in its field; Cancel gives null', async () => {
    render(<PageDialogs />);
    let named!: Promise<string | null>;
    act(() => { named = askText({ title: 'Save fabric preset', message: 'Name the preset.', label: 'Name', initial: 'Brick', answer: 'Save' }); });
    const field = screen.getByRole('textbox', { name: 'Name' });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: 'Brick 2' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await expect(named).resolves.toBe('Brick 2');

    act(() => { named = askText({ title: 'Save fabric preset', message: 'Name the preset.', label: 'Name', answer: 'Save' }); });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await expect(named).resolves.toBeNull();
  });

  it('the host leaving answers an open question No; with no host, ask throws', async () => {
    const view = render(<PageDialogs />);
    let asked!: Promise<boolean>;
    act(() => { asked = ask({ title: 'Remove plot', message: 'Remove?', answer: 'Remove' }); });
    view.unmount();
    await expect(asked).resolves.toBe(false);
    await expect(ask({ title: 'Remove plot', message: 'Remove?', answer: 'Remove' })).rejects.toThrow('No PageDialogs host');
  });
});
