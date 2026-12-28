// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { HeatedFloorArea, HeatedFloorAreaField } from '../HeatedFloorAreaField';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { unusedInputsKey } from '../../lib/keptValues';
import type { Element } from '../../geometry/types';
import type { FieldId } from '../elementForms/types';
import type { TargetSystemDefaults } from '../../types/buildErrors';

afterEach(cleanup);

// The converter's defaults for a boiler's radiators and a gas fire (`hemie_systems.rs`, its test
// `a_secondary_heater_shares_the_living_room_with_the_main_system_by_default`).
const derived: TargetSystemDefaults['derived'] = [
  { path: '/SpaceHeatSystem/Radiators', field: 'heated_floor_area', value: 71.06, from: 'dwelling' },
  { path: '/SpaceHeatSystem/Gas fire', field: 'heated_floor_area', value: 12.79, from: 'living room' },
];

const fire = (extra: Record<string, unknown> = {}): Element => ({
  id: 'fire', name: 'Gas fire', type: 'System', subcategory: 'SpaceHeatSystem',
  extra_json: { SpaceHeatSystem: { 'Gas fire': { type: 'CombustionRoomHeater', product_id: 820609 } }, ...extra },
} as unknown as Element);

/** The field on its row, fed back its own patches as the system form does. */
function Harness({ initial, defaults, hidden = false, unused = false, asked = false }: { initial: Element; defaults: TargetSystemDefaults['derived'] | undefined; hidden?: boolean; unused?: boolean; asked?: boolean }) {
  const [row, setRow] = React.useState(initial);
  return (
    <>
      <HeatedFloorAreaField
        row={row}
        hidden={hidden}
        unused={unused}
        asked={asked}
        derived={defaults}
        fieldId={'heated' as FieldId}
        fieldRef={() => undefined}
        renderLabel={(id, label, source) => <label htmlFor={id}>{label}{source}</label>}
        commit={(area) => {
          const extra = { ...(row.extra_json as Record<string, unknown>) };
          if (area === undefined) delete extra.heated_floor_area;
          else extra.heated_floor_area = area;
          setRow({ ...row, extra_json: extra } as Element);
        }}
      />
      <output data-testid="data">{JSON.stringify(row.extra_json)}</output>
    </>
  );
}

describe('Floor area it heats', () => {
  it('is absent where the target does not read it, or the check gives it no default or reports it unused', () => {
    const view = render(<Harness initial={fire({ heated_floor_area: 30 })} defaults={derived} hidden />);
    expect(screen.queryByText('Floor area it heats:')).toBeNull();
    view.unmount();
    // One heating system: no default for a blank row, and a stated value is in the kept-values line.
    const blank = render(<Harness initial={fire()} defaults={[]} />);
    expect(screen.queryByText('Floor area it heats:')).toBeNull();
    blank.unmount();
    render(<Harness initial={fire({ heated_floor_area: 30 })} defaults={[]} unused />);
    expect(screen.queryByText('Floor area it heats:')).toBeNull();
  });

  it('shows a blank row with no default when the check asks for its area', () => {
    // Two other heating systems: neither takes the living room, and each is asked for its floor
    // (`hemie_systems.rs` `two_other_heating_systems_each_state_the_floor_they_heat`).
    const mainOnly = derived.filter((item) => item.path === '/SpaceHeatSystem/Radiators');
    render(<Harness initial={fire()} defaults={mainOnly} asked />);
    const input = screen.getByLabelText(/Floor area it heats/);
    expect(input).toHaveAttribute('placeholder', '—');
    expect(screen.queryByText(/from the/)).toBeNull();
    fireEvent.change(input, { target: { value: '12' } });
    fireEvent.blur(input);
    expect(JSON.parse(screen.getByTestId('data').textContent ?? '{}').heated_floor_area).toBe(12);
  });

  it('takes the ask from the last check\'s errors on its own row\'s field', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    const checked = (path: string, severity?: 'warning') => store.setState({ targetValidation: { hemVersion: '0.13.2',
      items: [{ source: 'build', code: 'E_EPC_HEMIE_HEATED_AREA', path, message: 'm', ...(severity && { severity }) }] } } as never);
    const field = () => render(
      <GeometryStoreProvider store={store}>
        <HeatedFloorArea row={fire()} hidden={false} derived={[]} fieldId={'heated' as FieldId}
          fieldRef={() => undefined} renderLabel={(id, label) => <label htmlFor={id}>{label}</label>} commit={() => undefined} />
      </GeometryStoreProvider>,
    );
    checked('/SpaceHeatSystem/Other/heated_floor_area');
    const other = field();
    expect(screen.queryByText('Floor area it heats:')).toBeNull();
    other.unmount();
    checked('/SpaceHeatSystem/Gas fire/heated_floor_area', 'warning');
    const warned = field();
    expect(screen.queryByText('Floor area it heats:')).toBeNull();
    warned.unmount();
    checked('/SpaceHeatSystem/Gas fire/heated_floor_area');
    field();
    expect(screen.getByLabelText(/Floor area it heats/)).toHaveValue('');
  });

  it('shows a stated value as it is, never the default in its place', () => {
    render(<Harness initial={fire({ heated_floor_area: true })} defaults={derived} />);
    expect(screen.getByRole('textbox')).toHaveValue('true');
  });

  it('shows the default with its source while blank, and saves nothing', () => {
    render(<Harness initial={fire()} defaults={derived} />);
    const input = screen.getByLabelText(/Floor area it heats/);
    expect(input).toHaveAttribute('placeholder', '12.79');
    expect(screen.getByText('from the living room')).toBeInTheDocument();
    expect(document.querySelector('[data-field-key="heated_floor_area"]')).not.toBeNull();
    expect(screen.getByTestId('data').textContent).not.toContain('heated_floor_area');
  });

  it('keeps a typed area, and its reset chip goes back to the default', () => {
    // After the check, the converter still gives a stated row its default, for this chip.
    const stated = derived.map((item) => item.path === '/SpaceHeatSystem/Gas fire' ? { ...item, stated: true } : item);
    render(<Harness initial={fire()} defaults={stated} />);
    const input = () => screen.getByRole('textbox');
    fireEvent.change(input(), { target: { value: '20' } });
    fireEvent.blur(input());
    expect(JSON.parse(screen.getByTestId('data').textContent ?? '{}').heated_floor_area).toBe(20);
    fireEvent.click(screen.getByRole('button', { name: /use the living room, 12\.79 m²/i }));
    expect(screen.getByTestId('data').textContent).not.toContain('heated_floor_area');
  });

  it('keeps text that is not a number, so that the check names it', () => {
    render(<Harness initial={fire()} defaults={derived} />);
    const input = screen.getByLabelText(/Floor area it heats/);
    fireEvent.change(input, { target: { value: 'ten' } });
    fireEvent.blur(input);
    expect(JSON.parse(screen.getByTestId('data').textContent ?? '{}').heated_floor_area).toBe('ten');
  });

  it('reads the check\'s unused inputs for its own row, by the converter\'s path for a name with / or ~', () => {
    const row = { ...fire({ heated_floor_area: 30 }), extra_json: { SpaceHeatSystem: { 'Fire a/b~c': {} }, heated_floor_area: 30 } } as unknown as Element;
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    const checked = (path: string) => store.setState({ targetValidation: { unusedInputs: {
      checkedFor: unusedInputsKey(store.getState().targetBundleId, store.getState().complianceSettings.IsExistingBuilding),
      inputs: [{ path, message: 'm' }] } } } as never);
    const field = () => render(
      <GeometryStoreProvider store={store}>
        <HeatedFloorArea row={row} hidden={false} derived={derived} fieldId={'heated' as FieldId} fieldRef={() => undefined}
          renderLabel={(id, label) => <label htmlFor={id}>{label}</label>} commit={() => undefined} />
      </GeometryStoreProvider>,
    );
    checked('/SpaceHeatSystem/Other/heated_floor_area');
    const shown = field();
    expect(screen.getByLabelText(/Floor area it heats/)).toHaveValue('30');
    shown.unmount();
    checked('/SpaceHeatSystem/Fire a~1b~0c/heated_floor_area');
    field();
    expect(screen.queryByText('Floor area it heats:')).toBeNull();
  });
});
