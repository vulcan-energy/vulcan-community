// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { lightingFormModule, type LightingFormState } from '../elementForms/lighting';
import type { ElementFormRenderCtx } from '../elementForms/types';

const input = { inputValue: '', handleInputChange: () => undefined, handleBlur: () => undefined, setValue: () => undefined } as never;

// An issue with fieldKey 'efficacy' is focused through the node registered under that key.
describe('Lighting form focus target for the efficacy issue', () => {
  const panel = (lightingEntryMode: 'guided' | 'detailed') => {
    const registered = new Map<string, HTMLElement>();
    const state = {
      lightingEntryMode, lightingGrade: 'unknown', lightingLampType: 'LED',
      setLightingEntryMode: () => undefined, setLightingGrade: () => undefined, setLightingLampType: () => undefined,
      efficacyInput: input, countInput: input, powerInput: input,
    } as unknown as LightingFormState;
    const ctx = {
      elementType: 'Lighting',
      fieldUnit: () => '',
      fieldId: (key: string) => key,
      renderFieldLabel: (target: string, label: string) => <label htmlFor={target}>{label}</label>,
      registerBaseFieldRefs: (keys: string | string[]) => (node: HTMLElement | null) => {
        for (const key of Array.isArray(keys) ? keys : [keys]) if (node) registered.set(key, node);
      },
    } as unknown as ElementFormRenderCtx;
    render(<>{lightingFormModule.renderPanel(state, ctx)}</>);
    return registered;
  };

  it('focuses the grade dropdown in guided entry', () => {
    expect(panel('guided').get('efficacy')?.querySelector('select')).toBeInstanceOf(HTMLSelectElement);
  });

  it('focuses the efficacy input in detailed entry', () => {
    expect(panel('detailed').get('efficacy')?.querySelector('input')).toBeInstanceOf(HTMLInputElement);
  });
});
