// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, FocusEvent, InputHTMLAttributes, KeyboardEvent } from 'react';

export type NumericDraftValue = number | '';

/** What committed the value: a keystroke (`commitOnChange`), or the finished edit (blur or Enter). */
export type NumericDraftCommitTrigger = 'change' | 'commit';

type NumericDraftExternalValue = number | string | '' | null | undefined;

type NumericDraftBlurFormat = 'fixed2' | 'preserve' | 'number';

type NumericDraftOptions = {
  commitOnChange?: boolean;
  formatOnBlur?: NumericDraftBlurFormat;
  integer?: boolean;
  syncExternal?: boolean;
  /**
   * Why the field cannot take a number that reads, or undefined when it can (a method's range). A
   * refused number is held as unreadable text is: the text stays, the stored value does not change, and
   * the field shows the reason.
   */
  refuse?: (value: number) => string | undefined;
};

type ParseOptions = {
  integer?: boolean;
};

export type NumericInputAttributes = {
  inputMode: NonNullable<InputHTMLAttributes<HTMLInputElement>['inputMode']>;
  min?: string;
  max?: string;
  step: string;
  pattern?: string;
  'data-exclusive-minimum'?: string;
  'data-exclusive-maximum'?: string;
};

const DECIMAL_COMPLETE_PATTERN = /^[+-]?(?:(?:\d+(?:\.\d*)?)|(?:\.\d+))(?:[eE][+-]?\d+)?$/;
const INTEGER_COMPLETE_PATTERN = /^[+-]?\d+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function numberToInputString(value: number): string {
  return Object.is(value, -0) ? '0' : String(value);
}

/**
 * The number a field's text gives: '' for blank, null for text that is not a number ("1,5", "8 l/min",
 * or a fraction in a whole-number field). The one parse every numeric input uses.
 */
export function readNumberText(rawValue: string, options?: ParseOptions): NumericDraftValue | null {
  const trimmed = rawValue.trim();
  if (trimmed === '') return '';

  const pattern = options?.integer ? INTEGER_COMPLETE_PATTERN : DECIMAL_COMPLETE_PATTERN;
  if (!pattern.test(trimmed)) return null;

  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  if (options?.integer && !Number.isInteger(parsed)) return null;
  return parsed;
}

/** A field's text as a number; NaN for a blank or text that is not a number. For a caller that checks the text itself. */
export function typedNumber(rawValue: string): number {
  const read = readNumberText(rawValue);
  return typeof read === 'number' ? read : NaN;
}

/** Words for a unit symbol, where the symbol alone does not read in a sentence. */
const UNIT_WORDS: Record<string, string> = { '°': 'degrees', '%': 'per cent' };

/**
 * The field error for text that is not a number. It says what to type: Vulcan does not read a decimal
 * comma or a unit in the field. `fraction` is a share, not a unit, so it is not named.
 */
export function unreadableNumberMessage(unit?: string, integer?: boolean): string {
  if (integer) return 'Enter a whole number.';
  const named = unit && unit !== 'fraction' ? (UNIT_WORDS[unit] ?? unit) : undefined;
  return named ? `Enter a number in ${named}.` : 'Enter a number.';
}

function externalValueToState(value: NumericDraftExternalValue, options?: ParseOptions): NumericDraftValue {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = readNumberText(value, options);
    return parsed ?? '';
  }
  return '';
}

function externalValueToInputString(value: NumericDraftExternalValue): string {
  if (typeof value === 'number' && Number.isFinite(value)) return numberToInputString(value);
  if (typeof value === 'string') return value;
  return '';
}

function formatBlurredInput(rawValue: string, parsed: NumericDraftValue, format: NumericDraftBlurFormat): string {
  if (parsed === '') return '';
  if (format === 'fixed2') return parsed.toFixed(2);
  if (format === 'number') return numberToInputString(parsed);
  return rawValue.trim();
}

/**
 * The one owner of a typed number: the field shows what was typed, and commits only text that reads as a
 * number (or blank). Text that does not read ("1,5", "8 l/min") stays in the field after blur with
 * `unreadable` set, and the stored value stays as it was, until the text reads or is cleared; nothing
 * reverts behind the assessor's back. `numericInputProps` passes it to StandardInput, which shows the
 * field error (`unreadableNumberMessage`).
 */
export function useNumericDraftInput(
  externalValue: NumericDraftExternalValue = '',
  onCommit?: (value: NumericDraftValue, trigger: NumericDraftCommitTrigger) => void,
  options?: NumericDraftOptions,
) {
  const integer = options?.integer ?? false;
  const syncExternal = options?.syncExternal ?? false;
  const formatOnBlur = options?.formatOnBlur ?? 'preserve';
  const commitOnChange = options?.commitOnChange ?? false;
  const refuse = options?.refuse;
  const [value, setValueState] = useState<NumericDraftValue>(() => externalValueToState(externalValue, { integer }));
  const [inputValue, setInputValue] = useState<string>(() => externalValueToInputString(externalValue));
  const [isEditing, setIsEditing] = useState(false);
  // Set when an edit ends on text that is not a number; cleared by the next keystroke or a new value.
  const [unreadable, setUnreadable] = useState(false);
  // The reason the field refuses the number its text reads as; set only with `unreadable`.
  const [refusal, setRefusal] = useState<string | null>(null);
  const isEditingRef = useRef(isEditing);
  const unreadableRef = useRef(unreadable);

  const externalInputValue = useMemo(() => externalValueToInputString(externalValue), [externalValue]);
  const externalStateValue = useMemo(
    () => externalValueToState(externalValue, { integer }),
    [externalValue, integer],
  );

  useEffect(() => {
    isEditingRef.current = isEditing;
    unreadableRef.current = unreadable;
  }, [isEditing, unreadable]);

  // A stored value that changes while the field holds unreadable text (undo, another element) replaces it.
  const [seenExternalInput, setSeenExternalInput] = useState(externalInputValue);
  if (seenExternalInput !== externalInputValue) {
    setSeenExternalInput(externalInputValue);
    if (syncExternal && unreadable) {
      setIsEditing(false);
      setUnreadable(false);
      setRefusal(null);
    }
  }

  const currentValue = syncExternal && !isEditing ? externalStateValue : value;
  const currentInputValue = syncExternal && !isEditing ? externalInputValue : inputValue;

  const setValue = useCallback((nextValue: NumericDraftExternalValue) => {
    setIsEditing(false);
    isEditingRef.current = false;
    setUnreadable(false);
    setRefusal(null);
    setValueState(externalValueToState(nextValue, { integer }));
    setInputValue(externalValueToInputString(nextValue));
  }, [integer]);

  const syncValue = useCallback((nextValue: NumericDraftExternalValue) => {
    // Typing wins over a sync; unreadable text left in the field does not.
    if (isEditingRef.current && !unreadableRef.current) return;
    setIsEditing(false);
    isEditingRef.current = false;
    setUnreadable(false);
    setRefusal(null);
    setValueState(externalValueToState(nextValue, { integer }));
    setInputValue(externalValueToInputString(nextValue));
  }, [integer]);

  // The stored value when the edit began, and the last value a keystroke committed: a keystroke that
  // leaves text that is not a number ("1," on the way to "1,5") puts the start value back, so a partial
  // value ("1") is never left stored.
  const editStartRef = useRef<NumericDraftValue>(currentValue);
  const lastKeystrokeRef = useRef<NumericDraftValue>(currentValue);

  const handleInputChange = useCallback((e: ChangeEvent<HTMLInputElement>) => {
    const rawValue = e.target.value;
    if (!isEditingRef.current) {
      editStartRef.current = currentValue;
      lastKeystrokeRef.current = currentValue;
    }
    isEditingRef.current = true;
    setIsEditing(true);
    setUnreadable(false);
    setRefusal(null);
    setInputValue(rawValue);
    if (!commitOnChange) return;

    const read = readNumberText(rawValue, { integer });
    const parsed = typeof read === 'number' && refuse?.(read) ? null : read;
    const next = parsed ?? editStartRef.current;
    if (next === lastKeystrokeRef.current) return;
    lastKeystrokeRef.current = next;
    setValueState(next);
    onCommit?.(next, 'change');
  }, [commitOnChange, currentValue, integer, onCommit, refuse]);

  const commitRawValue = useCallback((rawValue: string) => {
    // Focus passing through writes nothing: the shown text may be a rounded view of the stored value.
    if (!isEditing && rawValue.trim() === currentInputValue.trim()) return;
    const parsed = readNumberText(rawValue, { integer });

    const refused = typeof parsed === 'number' ? refuse?.(parsed) : undefined;
    if (parsed === null || refused) {
      // Keep the text and the stored value; the field says what to type or why it refuses the number.
      setIsEditing(true);
      setInputValue(rawValue);
      setUnreadable(true);
      setRefusal(refused ?? null);
      return;
    }

    setIsEditing(false);
    isEditingRef.current = false;
    setUnreadable(false);
    setRefusal(null);
    setValueState(parsed);
    setInputValue(formatBlurredInput(rawValue, parsed, formatOnBlur));
    onCommit?.(parsed, 'commit');
  }, [currentInputValue, formatOnBlur, integer, isEditing, onCommit, refuse]);

  const handleBlur = useCallback((e?: FocusEvent<HTMLInputElement>) => {
    commitRawValue(e?.currentTarget.value ?? currentInputValue);
  }, [commitRawValue, currentInputValue]);

  return {
    value: currentValue,
    setValue,
    syncValue,
    inputValue: currentInputValue,
    handleInputChange,
    handleBlur,
    commitRawValue,
    isEditing,
    unreadable,
    refusal,
    integer,
  };
}

type NumericTextHandlers = {
  onFocus?: (e: FocusEvent<HTMLInputElement>) => void;
  onChange?: (e: ChangeEvent<HTMLInputElement>) => void;
  onBlur?: (e: FocusEvent<HTMLInputElement>) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  /**
   * The field's text stops or starts reading as a number. A caller whose button or preview reads the
   * field (Add floor, Apply, Calculate) disables it while the text does not read: the caller only holds
   * the edit's start value then.
   */
  onUnreadableChange?: (unreadable: boolean) => void;
};

/** The change event a caller gets in place of one whose text is not a number: it carries the edit's start text. */
const changeWithText = (e: ChangeEvent<HTMLInputElement>, text: string): ChangeEvent<HTMLInputElement> => ({
  ...e,
  target: { ...e.target, value: text } as HTMLInputElement,
  currentTarget: { ...e.currentTarget, value: text } as HTMLInputElement,
});

/**
 * A number input whose caller reads the raw text from its events (StandardInput `type="number"`,
 * DraftSafeNumberInput). The caller only ever sees text that reads as a number or blank: a keystroke that
 * leaves text that is not a number ("1," on the way to "1,5", "2." in a whole-number field) passes on a
 * change carrying the edit's start text, so no caller holds a partial value; blur and Enter on such text
 * reach no caller, and the field shows the text with `unreadable` set. The typed text shows while the
 * field has focus or holds unreadable text; otherwise the caller's value shows.
 */
export function useNumericTextInput(
  value: InputHTMLAttributes<HTMLInputElement>['value'],
  handlers: NumericTextHandlers,
  options?: { integer?: boolean },
) {
  const integer = options?.integer ?? false;
  const controlled = value !== undefined;
  const draft = useNumericDraftInput(
    controlled && !Array.isArray(value) ? value as string | number : '',
    undefined,
    { syncExternal: true, integer },
  );
  const [focused, setFocused] = useState(false);
  const startTextRef = useRef('');
  const passedTextRef = useRef('');
  const reads = (text: string) => readNumberText(text, { integer }) !== null;

  // What the caller was last told about the text (`onUnreadableChange`); a field that goes away while its
  // text does not read tells the caller it reads again, so no action stays disabled.
  const reportedRef = useRef(false);
  const report = (unreadable: boolean) => {
    if (reportedRef.current === unreadable) return;
    reportedRef.current = unreadable;
    handlers.onUnreadableChange?.(unreadable);
  };
  const onUnreadableChangeRef = useRef(handlers.onUnreadableChange);
  useEffect(() => {
    onUnreadableChangeRef.current = handlers.onUnreadableChange;
  });
  useEffect(() => () => {
    if (reportedRef.current) onUnreadableChangeRef.current?.(false);
  }, []);

  const onFocus = (e: FocusEvent<HTMLInputElement>) => {
    setFocused(true);
    report(!reads(e.currentTarget.value));
    handlers.onFocus?.(e);
  };

  const onChange = (e: ChangeEvent<HTMLInputElement>) => {
    const text = e.currentTarget.value;
    if (!draft.isEditing) {
      startTextRef.current = controlled ? draft.inputValue : e.currentTarget.defaultValue;
      passedTextRef.current = startTextRef.current;
    }
    draft.handleInputChange(e);
    if (reads(text)) {
      passedTextRef.current = text;
      handlers.onChange?.(e);
    } else if (passedTextRef.current !== startTextRef.current) {
      passedTextRef.current = startTextRef.current;
      handlers.onChange?.(changeWithText(e, startTextRef.current));
    }
    report(!reads(text));
  };

  const onBlur = (e: FocusEvent<HTMLInputElement>) => {
    setFocused(false);
    draft.commitRawValue(e.currentTarget.value);
    if (reads(e.currentTarget.value)) handlers.onBlur?.(e);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !reads(e.currentTarget.value)) {
      // Enter on text that is not a number acts on nothing: the field says what to type.
      e.preventDefault();
      draft.commitRawValue(e.currentTarget.value);
      return;
    }
    handlers.onKeyDown?.(e);
  };

  return {
    value: controlled && (focused || draft.unreadable) ? draft.inputValue : value,
    onFocus,
    onChange,
    onBlur,
    onKeyDown,
    unreadable: draft.unreadable,
  };
}

export type NumericDraftInputBinding = ReturnType<typeof useNumericDraftInput>;

/** Binds a `useNumericDraftInput` to a StandardInput: the text, its events, and the field error for unreadable text or a refused number. */
export const numericInputProps = (input: NumericDraftInputBinding) => ({
  type: 'text' as const,
  inputMode: input.integer ? 'numeric' as const : 'decimal' as const,
  value: input.inputValue,
  onChange: input.handleInputChange,
  onBlur: input.handleBlur,
  // A refused number shows its reason as the field error, in place of the ask for a number.
  unreadable: input.unreadable && !input.refusal,
  ...(input.refusal ? { error: input.refusal } : {}),
  integer: input.integer,
});

export function numericInputAttributesFromSchema(
  schema: unknown,
  options?: { integer?: boolean },
): NumericInputAttributes {
  const s = isRecord(schema) ? schema : {};
  const minimum = finiteNumber(s.minimum);
  const maximum = finiteNumber(s.maximum);
  const exclusiveMinimum = finiteNumber(s.exclusiveMinimum);
  const exclusiveMaximum = finiteNumber(s.exclusiveMaximum);
  const multipleOf = finiteNumber(s.multipleOf);
  const integer = options?.integer ?? false;

  const attrs: NumericInputAttributes = {
    inputMode: integer ? 'numeric' : 'decimal',
    step: multipleOf && multipleOf > 0 ? numberToInputString(multipleOf) : 'any',
    pattern: integer ? '[+\\-]?\\d*' : '[+\\-]?(?:\\d+(?:\\.\\d*)?|\\.\\d*)?',
  };

  const min = minimum ?? exclusiveMinimum;
  const max = maximum ?? exclusiveMaximum;
  if (min !== undefined) attrs.min = numberToInputString(min);
  if (max !== undefined) attrs.max = numberToInputString(max);
  if (exclusiveMinimum !== undefined) attrs['data-exclusive-minimum'] = numberToInputString(exclusiveMinimum);
  if (exclusiveMaximum !== undefined) attrs['data-exclusive-maximum'] = numberToInputString(exclusiveMaximum);

  return attrs;
}
