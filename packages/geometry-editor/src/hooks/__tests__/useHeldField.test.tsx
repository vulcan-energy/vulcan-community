// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment jsdom
import { fireEvent, render } from '@testing-library/react';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import { holdField } from '../../lib/holdField';
import { useHeldField } from '../useHeldField';

/** A Settings form whose change takes a line from above its field. */
const Form = ({ moved }: Readonly<{ moved: () => void }>) => {
  const hold = useHeldField('.form');
  const [value, setValue] = useState('');
  return (
    <div className="form" style={{ overflowY: 'auto', padding: 0 }}>
      <input value={value} onChange={(event) => { hold(); moved(); setValue(event.target.value); }} />
    </div>
  );
};

it('takes away the space it held, and not the space that another panel holds', () => {
  // The element panel holds its own field: a line above it went.
  const panel = document.body.appendChild(document.createElement('div'));
  panel.style.padding = '0px';
  const row = panel.appendChild(document.createElement('div'));
  let top = 100;
  vi.spyOn(row, 'getBoundingClientRect').mockImplementation(() => ({ top: top + (parseFloat(panel.style.paddingTop) || 0) }) as DOMRect);
  const putBack = holdField(row, panel);
  top = 80;
  putBack();
  expect(panel.style.paddingTop).toBe('20px');

  let at = 100;
  const settings = render(<Form moved={() => { at = 70; }} />);
  const input = settings.container.querySelector('input')!;
  const form = input.parentElement!;
  vi.spyOn(input, 'getBoundingClientRect').mockImplementation(() => ({ top: at + (parseFloat(form.style.paddingTop) || 0) }) as DOMRect);
  input.focus();
  fireEvent.change(input, { target: { value: 'a' } });
  expect(form.style.paddingTop).toBe('30px');

  settings.unmount();
  expect(form.style.paddingTop).toBe('');
  expect(panel.style.paddingTop).toBe('20px');
  // Settings is closed: the panel's own space still goes once it is scrolled out of view, and not before.
  fireEvent(panel, new Event('scrollend'));
  expect(panel.style.paddingTop).toBe('20px');
  panel.scrollTop = 40;
  fireEvent(panel, new Event('scrollend'));
  expect(panel.style.paddingTop).toBe('');
  panel.remove();
});
