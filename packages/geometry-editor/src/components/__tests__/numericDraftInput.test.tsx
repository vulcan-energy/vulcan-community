// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, renderHook } from '@testing-library/react';
import type { ChangeEvent, FocusEvent } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { useDecimalInput, useIntegerInput } from '../elementForms/formPrimitives';
import { numericInputAttributesFromSchema, numericInputProps, readNumberText, unreadableNumberMessage, useNumericDraftInput, useNumericTextInput } from '../numericDraftInput';

const typed = (value: string) => ({ target: { value } }) as ChangeEvent<HTMLInputElement>;
const left = (value: string) => ({ currentTarget: { value } }) as FocusEvent<HTMLInputElement>;

describe.each([
  ['useDecimalInput', useDecimalInput],
  ['useIntegerInput', useIntegerInput],
])('%s blur', (_name, useInput) => {
  it('writes nothing when the user did not edit the text', () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() => useInput('', onCommit));
    act(() => result.current.setValue(2));
    act(() => result.current.handleBlur());
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('commits an edit', () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() => useInput('', onCommit));
    act(() => result.current.setValue(2));
    act(() => result.current.handleInputChange(typed('3')));
    act(() => result.current.handleBlur(left('3')));
    expect(onCommit.mock.calls.at(-1)?.[0]).toBe(3);
  });
});

describe('useNumericDraftInput: a number the field refuses', () => {
  const refuse = (value: number) => (value > 60 && value <= 120 ? undefined : 'Out of range.');

  it('keeps the text, commits nothing and gives the reason, on each keystroke and on blur', () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() => useNumericDraftInput(90, onCommit, { commitOnChange: true, refuse }));
    act(() => result.current.handleInputChange(typed('3')));
    act(() => result.current.handleInputChange(typed('35')));
    act(() => result.current.handleBlur(left('35')));
    expect(onCommit).not.toHaveBeenCalled();
    expect(result.current.value).toBe(90);
    expect(result.current.inputValue).toBe('35');
    expect(result.current.unreadable).toBe(true);
    expect(result.current.refusal).toBe('Out of range.');
    expect(numericInputProps(result.current)).toMatchObject({ unreadable: false, error: 'Out of range.' });
  });

  it('clears the reason on the next keystroke and commits a number it takes', () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() => useNumericDraftInput(90, onCommit, { refuse }));
    act(() => result.current.handleInputChange(typed('35')));
    act(() => result.current.handleBlur(left('35')));
    act(() => result.current.handleInputChange(typed('95')));
    expect(result.current.refusal).toBeNull();
    act(() => result.current.handleBlur(left('95')));
    expect(onCommit).toHaveBeenLastCalledWith(95, 'commit');
    expect(numericInputProps(result.current)).not.toHaveProperty('error');
  });
});

describe('useNumericDraftInput: text that is not a number', () => {
  it.each(['1,5', '8 l/min', '-'])('keeps "%s" in the field after blur, commits nothing and flags it', (text) => {
    const onCommit = vi.fn();
    const { result } = renderHook(() => useNumericDraftInput(2, onCommit));
    act(() => result.current.handleInputChange(typed(text)));
    act(() => result.current.handleBlur(left(text)));
    expect(onCommit).not.toHaveBeenCalled();
    expect(result.current.inputValue).toBe(text);
    expect(result.current.value).toBe(2);
    expect(result.current.unreadable).toBe(true);
    expect(result.current.isEditing).toBe(true);
  });

  it('clears the flag on the next keystroke and commits once the text reads', () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() => useNumericDraftInput(2, onCommit));
    act(() => result.current.handleInputChange(typed('1,5')));
    act(() => result.current.handleBlur(left('1,5')));
    act(() => result.current.handleInputChange(typed('1.5')));
    expect(result.current.unreadable).toBe(false);
    act(() => result.current.handleBlur(left('1.5')));
    expect(onCommit).toHaveBeenLastCalledWith(1.5, 'commit');
    expect(result.current.isEditing).toBe(false);
  });

  it('commits a blank as blank', () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() => useNumericDraftInput(2, onCommit));
    act(() => result.current.handleInputChange(typed('')));
    act(() => result.current.handleBlur(left('')));
    expect(onCommit).toHaveBeenLastCalledWith('', 'commit');
    expect(result.current.unreadable).toBe(false);
    expect(result.current.inputValue).toBe('');
  });

  it('with commitOnChange, typed one keystroke at a time, puts the start value back when the text stops reading', () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() => useNumericDraftInput(2, onCommit, { commitOnChange: true }));
    act(() => result.current.handleInputChange(typed('1')));
    act(() => result.current.handleInputChange(typed('1,')));
    act(() => result.current.handleInputChange(typed('1,5')));
    act(() => result.current.handleBlur(left('1,5')));
    // "1" is a partial value: the "1," keystroke stores the start value again, and nothing after it.
    expect(onCommit.mock.calls).toEqual([[1, 'change'], [2, 'change']]);
    expect(result.current.value).toBe(2);
    expect(result.current.inputValue).toBe('1,5');
    expect(result.current.unreadable).toBe(true);
  });

  it('with syncExternal, keeps typing over a stored change, and a stored change replaces unreadable text', () => {
    const onCommit = vi.fn();
    const { result, rerender } = renderHook(
      ({ stored }) => useNumericDraftInput(stored, onCommit, { syncExternal: true, commitOnChange: true }),
      { initialProps: { stored: 2 as number } },
    );
    act(() => result.current.handleInputChange(typed('3.')));
    rerender({ stored: 3 });
    expect(result.current.inputValue).toBe('3.');

    act(() => result.current.handleInputChange(typed('3,5')));
    act(() => result.current.handleBlur(left('3,5')));
    rerender({ stored: 3 });
    expect(result.current.inputValue).toBe('3,5');
    expect(result.current.unreadable).toBe(true);

    rerender({ stored: 7 });
    expect(result.current.inputValue).toBe('7');
    expect(result.current.unreadable).toBe(false);
  });

  it('syncValue replaces unreadable text but not text being typed', () => {
    const { result } = renderHook(() => useNumericDraftInput(2));
    act(() => result.current.handleInputChange(typed('4')));
    act(() => result.current.syncValue(5));
    expect(result.current.inputValue).toBe('4');
    act(() => result.current.handleInputChange(typed('4,5')));
    act(() => result.current.handleBlur(left('4,5')));
    act(() => result.current.syncValue(5));
    expect(result.current.inputValue).toBe('5');
    expect(result.current.unreadable).toBe(false);
  });
});

describe('useNumericTextInput: a stored change while the text does not read', () => {
  const event = (value: string) => ({ target: { value }, currentTarget: { value, defaultValue: '' } }) as never;

  // Known limit: `onUnreadableChange` reports only from the input's own events. A stored change (undo)
  // replaces unreadable text in the field, but the caller hears that the text reads only on the next
  // focus or keystroke, so an action the caller disabled stays disabled until then.
  it('shows the stored value, but tells the caller nothing until the next focus', () => {
    const onUnreadableChange = vi.fn();
    const { result, rerender } = renderHook(
      ({ value }) => useNumericTextInput(value, { onUnreadableChange }),
      { initialProps: { value: '4' } },
    );
    act(() => result.current.onFocus(event('4')));
    act(() => result.current.onChange(event('abc')));
    act(() => result.current.onBlur(event('abc')));
    expect(onUnreadableChange).toHaveBeenLastCalledWith(true);

    rerender({ value: '5' });
    expect(result.current.value).toBe('5');
    expect(result.current.unreadable).toBe(false);
    expect(onUnreadableChange).toHaveBeenCalledTimes(1);

    act(() => result.current.onFocus(event('5')));
    expect(onUnreadableChange).toHaveBeenLastCalledWith(false);
  });
});

describe('useIntegerInput', () => {
  // A fraction is not a whole number: the field asks for one; the stored count stays.
  it('does not commit a typed fraction, and flags it on blur', () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() => useIntegerInput(2, onCommit, { commitOnChange: true }));
    act(() => result.current.handleInputChange(typed('2.5')));
    act(() => result.current.handleBlur(left('2.5')));
    expect(onCommit).not.toHaveBeenCalled();
    expect(result.current.inputValue).toBe('2.5');
    expect(result.current.value).toBe(2);
    expect(result.current.unreadable).toBe(true);
    expect(result.current.integer).toBe(true);
  });

  it('commits a whole number and a blank', () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() => useIntegerInput('', onCommit, { commitOnChange: true }));
    act(() => result.current.handleInputChange(typed('3')));
    act(() => result.current.handleInputChange(typed('')));
    expect(onCommit.mock.calls).toEqual([[3, 'change'], ['', 'change']]);
  });

  it('typed "2", "2.", "2.5" one keystroke at a time, leaves the start count stored', () => {
    const onCommit = vi.fn();
    const { result } = renderHook(() => useIntegerInput(3, onCommit, { commitOnChange: true }));
    act(() => result.current.handleInputChange(typed('2')));
    act(() => result.current.handleInputChange(typed('2.')));
    act(() => result.current.handleInputChange(typed('2.5')));
    act(() => result.current.handleBlur(left('2.5')));
    expect(onCommit.mock.calls).toEqual([[2, 'change'], [3, 'change']]);
    expect(result.current.value).toBe(3);
    expect(result.current.unreadable).toBe(true);
  });
});

describe('readNumberText', () => {
  it('reads a whole number only from digits', () => {
    expect(readNumberText('2', { integer: true })).toBe(2);
    expect(readNumberText('2.0', { integer: true })).toBeNull();
    expect(readNumberText('1e3', { integer: true })).toBeNull();
    expect(readNumberText('0x10')).toBeNull();
    expect(readNumberText('1e3')).toBe(1000);
    expect(readNumberText(' ')).toBe('');
  });
});

describe('unreadableNumberMessage', () => {
  it('names the unit in words where a symbol does not read', () => {
    expect(unreadableNumberMessage('l/min')).toBe('Enter a number in l/min.');
    expect(unreadableNumberMessage('°')).toBe('Enter a number in degrees.');
    expect(unreadableNumberMessage('fraction')).toBe('Enter a number.');
    expect(unreadableNumberMessage(undefined)).toBe('Enter a number.');
    expect(unreadableNumberMessage('m', true)).toBe('Enter a whole number.');
  });
});

describe('numericInputAttributesFromSchema: pattern', () => {
  // A browser compiles `pattern` with the v flag, where an unescaped `-` in a class is invalid and the check is dropped.
  it.each([false, true])('compiles under the v flag (integer %s) and reads a signed number', (integer) => {
    const { pattern } = numericInputAttributesFromSchema({}, { integer });
    const regex = new RegExp(`^(?:${pattern})$`, 'v');
    expect(regex.test('-12')).toBe(true);
    expect(regex.test('+3')).toBe(true);
    expect(regex.test('1-2')).toBe(false);
  });
});
