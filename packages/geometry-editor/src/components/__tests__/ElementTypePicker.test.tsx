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
  expect(trigger).toBeDisabled();
  expect(trigger).toHaveAttribute('title', 'Checking which choices this HEM version can run.');
  const retry = vi.fn();
  rerender(<ElementTypePicker value={null} options={options} valueLabel="+ Element" ariaLabel="+ Element" onChange={vi.fn()} waiting={{ reason: 'Vulcan could not check.', retry }} />);
  await user.click(screen.getByRole('button', { name: '+ Element' }));
  expect(retry).toHaveBeenCalledOnce();
  expect(screen.queryByRole('listbox')).toBeNull();
});
