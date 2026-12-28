// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { RefusedPlantParts } from '../RefusedPlantParts';
import type { UnsupportedChoice } from '../../lib/unsupportedChoices';

// The converter's own list (`unsupported_choices.json`, held to Rust by its parity test).
const table = JSON.parse(readFileSync(
  resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/unsupported_choices.json'),
  'utf8',
)) as Record<'new_build' | 'existing', UnsupportedChoice[]>;

afterEach(cleanup);

const heatPump = { type: 'HeatPump', source_type: 'OutsideAir' };

/** The form's System row, fed back its own patches as the host does. */
function Harness({ choices, initial, absent }: { choices: UnsupportedChoice[]; initial: Record<string, unknown>; absent: { plant: string; part: string }[] }) {
  const [extraJson, setExtraJson] = React.useState(initial);
  return (
    <>
      <RefusedPlantParts choices={choices} subcategory="HeatSourceWet" extraJson={extraJson} absentParts={absent} onPatchExtraJson={(fn) => setExtraJson(fn(extraJson))} />
      <output data-testid="data">{JSON.stringify(extraJson)}</output>
    </>
  );
}

describe('an existing building heat pump boiler', () => {
  it('is not offered: the form says why where it would add one', () => {
    render(<Harness choices={table.existing} initial={{ HeatSourceWet: { hp: heatPump } }} absent={[{ plant: 'hp', part: 'boiler' }]} />);
    expect(screen.getByText(/^Vulcan does not offer a boiler here\. This HEM:EPC version cannot run a hybrid heat pump on an existing building/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('on a saved model can be removed, and the key goes', () => {
    const hybrid = { HeatSourceWet: { hp: { ...heatPump, boiler: { boiler_type: 'condensing' } }, other: { type: 'Boiler' } } };
    render(<Harness choices={table.existing} initial={hybrid} absent={[]} />);
    // The reason shows beside the button.
    expect(screen.getByText(/cannot run a hybrid heat pump on an existing building/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove boiler from hp' }));
    expect(JSON.parse(screen.getByTestId('data').textContent!)).toEqual({ HeatSourceWet: { hp: heatPump, other: { type: 'Boiler' } } });
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('is offered on a new build', () => {
    const { container } = render(<Harness choices={table.new_build} initial={{ HeatSourceWet: { hp: { ...heatPump, boiler: {} } } }} absent={[{ plant: 'hp', part: 'boiler' }]} />);
    expect(container.querySelector('[data-refused-plant-parts]')).toBeNull();
  });
});
