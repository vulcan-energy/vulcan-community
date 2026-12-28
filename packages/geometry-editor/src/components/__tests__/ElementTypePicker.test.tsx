// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import type { ElementType } from '../../geometry/types';
import { ElementTypePicker } from '../ElementTypePicker';

const options: ElementType[] = ['BuildingElementOpaque', 'BuildingElementTransparent', 'System'];
const addElement = () => <ElementTypePicker value={null} options={options} valueLabel="+ Element" ariaLabel="+ Element" onChange={vi.fn()} />;

afterEach(() => {
  vi.restoreAllMocks();
});

it('lists every group at once under a plain heading that is not a control', async () => {
  const user = userEvent.setup();
  render(
    <ElementTypePicker
      value="BuildingElementOpaque"
      options={options}
      onChange={vi.fn()}
      extraOptions={[{ key: 'bay', label: 'Bay window', subtitle: 'Opening on a wall', after: 'BuildingElementOpaque', selected: false, onSelect: vi.fn() }]}
    />,
  );
  await user.click(screen.getByRole('button', { name: 'Element type' }));

  const menu = screen.getByRole('listbox', { name: 'Element type' });
  expect(within(menu).queryAllByRole('button')).toHaveLength(0);
  const fabric = within(menu).getByRole('group', { name: 'Building Fabric' });
  const heating = within(menu).getByRole('group', { name: 'Heating & Hot Water' });
  expect(within(fabric).getAllByRole('option').map((option) => option.textContent)).toEqual([
    expect.stringMatching(/^External surface/),
    expect.stringMatching(/^Bay window/),
    expect.stringMatching(/^Window/),
  ]);
  expect(within(heating).getByRole('option', { name: /Plant system/ })).toBeInTheDocument();
});

it('opens "+ Element" at the group last picked from', async () => {
  const user = userEvent.setup();
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
    return this.dataset.sectionId === 'heating-hot-water' ? 240 : 0;
  });
  const first = render(addElement());
  await user.click(screen.getByRole('button', { name: '+ Element' }));
  expect(screen.getByRole('listbox', { name: '+ Element' }).scrollTop).toBe(0);
  await user.click(screen.getByRole('option', { name: /Plant system/ }));
  first.unmount();

  render(addElement());
  await user.click(screen.getByRole('button', { name: '+ Element' }));
  expect(screen.getByRole('listbox', { name: '+ Element' }).scrollTop).toBe(240);
});

it('opens at the picked type\'s group and brings the picked option into view', async () => {
  const user = userEvent.setup();
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
    return this.dataset.sectionId === 'heating-hot-water' ? 240 : 0;
  });
  const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');
  render(<ElementTypePicker value="System" options={options} onChange={vi.fn()} />);
  await user.click(screen.getByRole('button', { name: 'Element type' }));

  const menu = screen.getByRole('listbox', { name: 'Element type' });
  expect(menu.scrollTop).toBe(240);
  expect(scrollIntoView).toHaveBeenCalledTimes(1);
  expect(scrollIntoView.mock.contexts[0]).toBe(within(menu).getByRole('option', { selected: true }));
  expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
});

it('waits while the target is checked, and after a failed check opening it asks again instead of listing types', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<ElementTypePicker value={null} options={options} valueLabel="+ Element" ariaLabel="+ Element" onChange={vi.fn()} waiting={{ reason: 'Checking which choices this HEM version can run.' }} />);
  const trigger = screen.getByRole('button', { name: '+ Element' });
  expect(trigger).toHaveAttribute('aria-disabled', 'true');
  expect(trigger).toHaveAccessibleDescription('Checking which choices this HEM version can run.');
  const retry = vi.fn();
  rerender(<ElementTypePicker value={null} options={options} valueLabel="+ Element" ariaLabel="+ Element" onChange={vi.fn()} waiting={{ reason: 'Vulcan could not check.', retry }} />);
  await user.click(screen.getByRole('button', { name: '+ Element' }));
  expect(retry).toHaveBeenCalledOnce();
  expect(screen.queryByRole('listbox')).toBeNull();
});

it('opens above a trigger low in the window with its bottom on the trigger, sized to the room above', async () => {
  const user = userEvent.setup();
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(720);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 100, right: 300, top: 600, bottom: 630, width: 200, height: 30, x: 100, y: 600, toJSON: () => ({}) });
  render(addElement());
  await user.click(screen.getByRole('button', { name: '+ Element' }));
  const menu = screen.getByRole('listbox', { name: '+ Element' }).closest<HTMLElement>('[style]')!;
  // The old placement sized it to the larger side and clamped its top to 8 px, over the trigger and the top bar.
  expect(menu.style.top).toBe('');
  expect(menu.style.bottom).toBe('124px');
  expect(menu.style.maxHeight).toBe('520px');
});

it('lists a type the target does not take in its group, with the reason in place of its subtitle, and does not pick it', async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  const reason = 'HEM:EPC works out the lighting of an existing building: enter no lamps.';
  render(<ElementTypePicker value={null} options={options} refused={{ Lighting: { reason } }} ariaLabel="+ Element" onChange={onChange} />);
  await user.click(screen.getByRole('button', { name: '+ Element' }));
  const lighting = within(screen.getByRole('group', { name: 'Lighting & Appliances' })).getByRole('option');
  expect(lighting.textContent).toBe(`Lighting${reason}`);
  expect(lighting).toHaveAttribute('aria-disabled', 'true');
  await user.click(lighting);
  expect(onChange).not.toHaveBeenCalled();
  expect(screen.getByRole('listbox')).toBeInTheDocument();
});
