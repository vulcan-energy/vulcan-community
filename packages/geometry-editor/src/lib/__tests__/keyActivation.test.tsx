// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import ReactDOM from 'react-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { clickOnActivationKey, closeOnBackdropClick, notePressOnBackdrop } from '../keyActivation';

afterEach(cleanup);

function Row({ onRow, onInner }: { onRow: () => void; onInner: () => void }) {
  return (
    <div role="tab" aria-selected={false} tabIndex={0} onClick={onRow} onKeyDown={clickOnActivationKey}>
      Row
      <button type="button" onClick={(event) => { event.stopPropagation(); onInner(); }}>Inner</button>
    </div>
  );
}

it('clicks a row on Enter and Space, as a button does, and leaves other keys alone', () => {
  const onRow = vi.fn();
  render(<Row onRow={onRow} onInner={vi.fn()} />);
  const row = screen.getByRole('tab', { name: /Row/ });
  fireEvent.keyDown(row, { key: 'Enter' });
  fireEvent.keyDown(row, { key: ' ' });
  fireEvent.keyDown(row, { key: 'a' });
  expect(onRow).toHaveBeenCalledTimes(2);
});

it('leaves a key pressed on a control inside the row to that control', () => {
  const onRow = vi.fn();
  render(<Row onRow={onRow} onInner={vi.fn()} />);
  fireEvent.keyDown(screen.getByRole('button', { name: 'Inner' }), { key: 'Enter' });
  expect(onRow).not.toHaveBeenCalled();
});

function ClickModal({ close, outside }: { close: () => void; outside: () => void }) {
  return (
    <div role="presentation" onClick={outside}>
      {ReactDOM.createPortal(
        <div role="presentation" data-testid="backdrop" onMouseDown={notePressOnBackdrop} onClick={(event) => closeOnBackdropClick(event, close)}>
          <p>Some text</p>
        </div>,
        document.body,
      )}
    </div>
  );
}

it('closes a click backdrop only on a click that starts and ends on it, and stops a click from inside the dialog', () => {
  const close = vi.fn();
  const outside = vi.fn();
  const documentPress = vi.fn();
  document.addEventListener('mousedown', documentPress);
  render(<ClickModal close={close} outside={outside} />);
  const backdrop = screen.getByTestId('backdrop');
  // A text selection dragged out of the dialog: the press starts inside, the click lands on the backdrop.
  fireEvent.mouseDown(screen.getByText('Some text'));
  fireEvent.click(backdrop);
  expect(close).not.toHaveBeenCalled();
  // A press inside the dialog still reaches a document listener (an outside-click closer).
  expect(documentPress).toHaveBeenCalledTimes(1);
  // A click on the backdrop itself goes on to the page, as before; one from inside the dialog does not.
  outside.mockClear();
  fireEvent.click(screen.getByText('Some text'));
  expect(outside).not.toHaveBeenCalled();
  fireEvent.mouseDown(backdrop);
  fireEvent.click(backdrop);
  expect(close).toHaveBeenCalledTimes(1);
  document.removeEventListener('mousedown', documentPress);
});
