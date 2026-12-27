// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectAdvancedFields } from '../DirectAdvancedFields';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { resolveIssueTarget } from '../../lib/issueTarget';

const store = createGeometryStore();
const Fields = (props: Partial<React.ComponentProps<typeof DirectAdvancedFields>>) => (
  <GeometryStoreProvider store={store}>
    <DirectAdvancedFields schema={schema} data={{}} config={config} onDataChange={() => {}} {...props} />
  </GeometryStoreProvider>
);

const schema = {
  type: 'object',
  properties: { shown: { type: 'number' }, tucked: { type: 'number' } },
};
const config = { elementType: 'BuildingElementOpaque', collapsedEngineFields: new Set(['tucked']) };
const tuckedField = (container: HTMLElement) => container.querySelector('[data-field-key="tucked"]');

describe('"More" opens for a field the user is sent to', () => {
  afterEach(cleanup);

  it('stays closed with nothing to show, and opens for a focus request naming a field inside it', () => {
    const view = render(<Fields />);
    expect(tuckedField(view.container)).toBeNull();

    view.rerender(<Fields focusFieldKey="tucked" focusFieldVersion={1} />);
    expect(tuckedField(view.container)).not.toBeNull();
  });

  it('stays open once the field it opened for is filled', () => {
    const view = render(<Fields focusFieldKey="tucked" focusFieldVersion={1} />);
    view.rerender(<Fields focusFieldKey="tucked" focusFieldVersion={1} data={{ tucked: 1 }} />);
    expect(tuckedField(view.container)).not.toBeNull();
  });
});

describe('a product the target chooses', () => {
  afterEach(cleanup);
  const productSchema = { type: 'object', properties: { product_id: { type: 'string' } }, required: ['product_id'] };

  it('is not "Required, no default" while the product rule decides it', () => {
    const missing = render(<Fields schema={productSchema} config={{ elementType: 'System' }} />);
    expect(missing.container.textContent).toContain('Required, no default');
    cleanup();
    const ruled = render(<Fields schema={productSchema} config={{ elementType: 'System', productRule: true }} />);
    expect(ruled.container.textContent).not.toContain('Required, no default');
  });
});

describe('a blank field the target check blocks for another reason', () => {
  afterEach(cleanup);
  const positionSchema = { type: 'object', properties: { heater_position: { type: 'number' } } };

  it('is not "Required, no default" while it takes a default (two heaters at the default position)', () => {
    const blocked = new Set(['/heater_position']);
    const defaulted = render(<Fields schema={positionSchema} config={{ elementType: 'System', targetBlocked: blocked, derivedDefaults: { '/heater_position': 0.2 } }} />);
    expect(defaulted.container.textContent).not.toContain('Required, no default');
    cleanup();
    const noDefault = render(<Fields schema={positionSchema} config={{ elementType: 'System', targetBlocked: blocked }} />);
    expect(noDefault.container.textContent).toContain('Required, no default');
  });
});

describe('a laid-out "More" (a cylinder\'s coil)', () => {
  afterEach(cleanup);
  const coilSchema = {
    type: 'object',
    properties: { coil: { type: 'object', required: ['flow', 'rate'], properties: { flow: { type: 'number' }, rate: { type: 'number' }, position: { type: 'number' } } } },
  };
  const scope = (key: string) => `#/properties/coil/properties/${key}`;
  const layout = { type: 'VerticalLayout' as const, elements: ['flow', 'rate', 'position'].map((key) => ({ type: 'Control' as const, scope: scope(key), label: `Coil · ${key}` })) };
  const coilConfig = { elementType: 'System', collapsedEngineFields: new Set(['flow', 'rate', 'position']), collapsedStatedRequired: true };
  const shown = (container: HTMLElement, key: string) => container.querySelector(`[data-field-key="${key}"]`) !== null;

  it('takes a required field the data states, stays closed for it, and names the part it belongs to', () => {
    const view = render(<Fields schema={coilSchema} layout={layout} config={coilConfig} data={{ coil: { flow: 10, rate: 300 } }} />);
    expect(shown(view.container, 'flow')).toBe(false);
    expect(shown(view.container, 'rate')).toBe(false);
    expect(view.container.textContent).toContain('coil');
    expect(view.container.textContent).not.toContain('flow, rate');
  });

  it('opens while a required field is empty, and keeps the field in place as it is filled', () => {
    const empty = render(<Fields schema={coilSchema} layout={layout} config={coilConfig} data={{ coil: { rate: 300 } }} />);
    const flow = empty.container.querySelector('[data-field-key="flow"]');
    expect(flow?.closest('details')).not.toBeNull();
    fireEvent.focus(flow!.querySelector('input')!);
    empty.rerender(<Fields schema={coilSchema} layout={layout} config={coilConfig} data={{ coil: { flow: 5, rate: 300 } }} />);
    expect(empty.container.querySelector('[data-field-key="flow"]')).toBe(flow);
    cleanup();
    const stated = render(<Fields schema={coilSchema} layout={layout} config={coilConfig} data={{ coil: { flow: 10, rate: 300, position: 0.2 } }} />);
    expect(shown(stated.container, 'position')).toBe(false);
  });
});

describe('Select on a cylinder heater\'s field error', () => {
  afterEach(cleanup);

  it('opens More at the heater\'s thermostat position', () => {
    const tank = { id: 'tank', name: 'Storage Tank', extra_json: { HotWaterSource: { 'hw cylinder': { type: 'StorageTank', HeatSource: { immersion: { type: 'ImmersionHeater' } } } } } };
    // What the Build Error row's Select sends: the field its path names.
    const { elementId, fieldKey } = resolveIssueTarget('/HotWaterSource/hw cylinder/HeatSource/immersion/thermostat_position', { zones: [], elements: [tank] });
    expect(elementId).toBe('tank');
    const heater = { type: 'object', properties: { power: { type: 'number' }, thermostat_position: { type: 'number' } } };
    const nested = (keys: string[], leaf: object): object => keys.reduceRight<object>((inner, key) => ({ type: 'object', properties: { [key]: inner } }), leaf);
    const heaterSchema = nested(['HotWaterSource', 'hw cylinder', 'HeatSource', 'immersion'], heater);
    const layout = { type: 'VerticalLayout' as const, elements: ['power', 'thermostat_position'].map((key) => ({
      type: 'Control' as const, scope: `#/properties/HotWaterSource/properties/hw cylinder/properties/HeatSource/properties/immersion/properties/${key}`, label: `Immersion heater · ${key}` })) };
    const heaterConfig = { elementType: 'System', collapsedEngineFields: new Set(['power', 'thermostat_position']), collapsedStatedRequired: true };
    const data = { HotWaterSource: { 'hw cylinder': { HeatSource: { immersion: { power: 3 } } } } };
    const view = render(<Fields schema={heaterSchema as Record<string, unknown>} layout={layout} config={heaterConfig} data={data} />);
    const thermostat = () => view.container.querySelector(`[data-field-key="${fieldKey}"]`);
    expect(thermostat()?.closest('details')?.open ?? false).toBe(false);
    view.rerender(<Fields schema={heaterSchema as Record<string, unknown>} layout={layout} config={heaterConfig} data={data} focusFieldKey={fieldKey} focusFieldVersion={1} />);
    expect(thermostat()?.closest('details')?.open).toBe(true);
  });
});
