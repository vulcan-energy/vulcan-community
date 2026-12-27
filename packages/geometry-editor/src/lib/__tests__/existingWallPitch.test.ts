// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, renderHook } from '@testing-library/react';
import type { ChangeEvent, FocusEvent } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { useNumericDraftInput } from '../../components/numericDraftInput';
import type { Element } from '../../geometry/types';
import { takesExistingWallPitch, wallPitchFieldRefusal } from '../existingWallPitch';
import { registerFakeFabricPresets } from './fakeFabricPresets';

registerFakeFabricPresets();

const line = (name: string, type: string, extra_json?: Record<string, unknown>) => ({
  id: name, name, type, zoneId: 'z', height: 2.8, pitch: 90,
  coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
  ...(extra_json ? { extra_json } : {}),
}) as unknown as Element;

const wall = line('W', 'BuildingElementOpaque');
const REFUSED = 'HEM:EPC takes a wall pitch over 60° and under 180°. To make a flat surface, type 0 (facing up) or 180 (facing down). For a sloped surface, draw a roof.';
const typed = (value: string) => ({ target: { value } }) as ChangeEvent<HTMLInputElement>;
const left = (value: string) => ({ currentTarget: { value } }) as FocusEvent<HTMLInputElement>;

describe('the single-wall Pitch field on an existing building', () => {
  it('refuses a wall pitch outside the converter range, and takes one inside it', () => {
    expect(wallPitchFieldRefusal(35, true, wall, [wall])).toBe(REFUSED);
    expect(wallPitchFieldRefusal(60, true, wall, [wall])).toBe(REFUSED);
    expect(wallPitchFieldRefusal(181, true, wall, [wall])).toBe(REFUSED);
    expect(wallPitchFieldRefusal(60.5, true, wall, [wall])).toBeUndefined();
    expect(wallPitchFieldRefusal(130, true, wall, [wall])).toBeUndefined();
    expect(wallPitchFieldRefusal(179.5, true, wall, [wall])).toBeUndefined();
  });

  it('refuses a party wall pitch outside 60° to 120°, as the converter does', () => {
    const party = line('P', 'BuildingElementPartyWall');
    expect(wallPitchFieldRefusal(130, true, party, [party])).toBe('HEM:EPC takes a party wall pitch from 60° to 120°. To make a flat surface, type 0 (facing up) or 180 (facing down). For a sloped surface, draw a roof.');
    expect(wallPitchFieldRefusal(120, true, party, [party])).toBeUndefined();
    expect(wallPitchFieldRefusal(60, true, party, [party])).toBeUndefined();
    expect(wallPitchFieldRefusal(59.5, true, party, [party])).toBeDefined();
    const sheltered = line('S', 'BuildingElementAdjacentUnconditionedSpace_Simple');
    expect(wallPitchFieldRefusal(130, true, sheltered, [sheltered])).toBeUndefined();
  });

  it('takes 0 and 180, which make the line a flat surface', () => {
    expect(wallPitchFieldRefusal(0, true, wall, [wall])).toBeUndefined();
    expect(wallPitchFieldRefusal(180, true, wall, [wall])).toBeUndefined();
  });

  it('takes any pitch on a new build, and on an element the converter does not hold to the range', () => {
    expect(wallPitchFieldRefusal(35, false, wall, [wall])).toBeUndefined();
    const window = line('Win', 'BuildingElementTransparent');
    expect(wallPitchFieldRefusal(35, true, window, [window])).toBeUndefined();
    const internal = line('I', 'BuildingElementAdjacentConditionedSpace');
    expect(wallPitchFieldRefusal(35, true, internal, [internal])).toBeUndefined();
  });

  it('keeps the typed text and commits nothing for a refused pitch; commits 0', () => {
    const onCommit = vi.fn();
    const refuse = (value: number) => wallPitchFieldRefusal(value, true, wall, [wall]);
    const { result } = renderHook(() => useNumericDraftInput(90, onCommit, { commitOnChange: true, refuse }));
    act(() => result.current.handleInputChange(typed('35')));
    act(() => result.current.handleBlur(left('35')));
    expect(onCommit).not.toHaveBeenCalled();
    expect(result.current.refusal).toBe(REFUSED);
    act(() => result.current.handleInputChange(typed('0')));
    expect(onCommit).toHaveBeenLastCalledWith(0, 'change');
  });
});

// The conversion's answers (`hemie_bundles.rs` `the_wall_pitch_rule_table_is_the_conversions`), with
// each drawn element as the rule reads it.
type RuleElement = { name: string; type: string; points: number; is_external_door: boolean;
  parent_element: string | null; linked_wall: string | null; extra_json: Record<string, unknown> | null };
const RULE_TABLE = JSON.parse(readFileSync(
  resolve(__dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/wall_pitch_rule.json'), 'utf8',
)) as { case: string; element: string; held: boolean; elements: RuleElement[] }[];

const asElement = (e: RuleElement) => ({
  id: e.name, name: e.name, type: e.type, zoneId: 'Z', pitch: 90,
  coordinates: Array.from({ length: e.points }, (_, i) => ({ x: i, y: 0, z: 0 })),
  is_external_door: e.is_external_door,
  ...(e.parent_element ? { parent_element: e.parent_element } : {}),
  ...(e.linked_wall ? { linked_wall: e.linked_wall } : {}),
  ...(e.extra_json ? { extra_json: e.extra_json } : {}),
}) as unknown as Element;

describe('takesExistingWallPitch', () => {
  it.each(RULE_TABLE.map((row) => [row.case, row] as const))('gives the conversion\'s answer: %s', (_case, row) => {
    const elements = row.elements.map(asElement);
    const element = elements.find((e) => e.name === row.element);
    expect(element, row.element).toBeDefined();
    expect(takesExistingWallPitch(element!, elements)).toBe(row.held);
  });
});
