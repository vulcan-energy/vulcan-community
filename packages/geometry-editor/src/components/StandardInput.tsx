// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { useId } from 'react';
import { Pencil } from 'lucide';
import { LucideSvgIcon } from './LucideSvgIcon';
import './StandardInput.css';
import './FieldSource.css';
import {
  StandardControlShell,
  type StandardControlSize,
  type StandardControlVariant,
} from './StandardControlShell';
import { unreadableNumberMessage, useNumericTextInput } from './numericDraftInput';
import { Tooltip } from './Tooltip';
import { SET_ALL } from '../lib/bulkValues';

// No `title`: a native pop-up reaches no keyboard or screen-reader user. The input's note is `hint`.
interface StandardInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size' | 'title'> {
  /** The input's note on hover and focus (`Tooltip tier="hint"`). */
  hint?: string;
  label?: React.ReactNode;
  error?: string;
  helperText?: React.ReactNode;
  variant?: StandardControlVariant;
  size?: StandardControlSize;
  /** Display-only trailing unit. It is never included in the input value or events. */
  unit?: string;
  /** Where the value comes from (`FieldSource.tsx`), shown at the right of the label row. */
  labelExtra?: React.ReactNode;
  /** One row, changed in place: the label left, the value right with a pencil, the source under it (`StandardDropdown`'s `line`). */
  line?: boolean;
  /** On a line whose elements differ: the button that opens their list, in place of the value (`StandardDropdown`'s `values`). */
  values?: React.ReactNode;
  /**
   * The text is not a number (`useNumericDraftInput`'s `unreadable`): the field asks for one
   * (`unreadableNumberMessage`), in place of `error`. A `type="number"` field works this out itself.
   */
  unreadable?: boolean;
  /** A whole-number field: `type="number"` reads only whole numbers, and unreadable text asks for one. */
  integer?: boolean;
  /** `type="number"`: the text stops or starts reading as a number (`useNumericTextInput`). */
  onUnreadableChange?: (unreadable: boolean) => void;
}

export const StandardInput: React.FC<StandardInputProps> = ({
  label,
  error: givenError,
  helperText,
  variant = 'default',
  size = 'md',
  unit,
  labelExtra,
  line = false,
  values,
  unreadable: givenUnreadable,
  integer = false,
  onUnreadableChange,
  className = '',
  id,
  type,
  inputMode,
  value,
  onFocus,
  onChange,
  onKeyDown,
  onBlur,
  disabled,
  readOnly,
  'aria-invalid': ariaInvalid,
  'aria-describedby': ariaDescribedBy,
  hint,
  ...props
}) => {
  const generatedId = useId();
  const inputId = id || generatedId;
  // `type="number"`: the field keeps what is typed and its caller sees only text that reads as a number or
  // blank (`useNumericTextInput`), so a caller's own parse never sees "1,5" or "8 l/min".
  const usesDraftSafeNumericInput = type === 'number';

  const plainKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(e);

    if (!e.defaultPrevented && e.key === 'Enter' && onBlur) {
      e.currentTarget.blur();
    }
  };
  const numberText = useNumericTextInput(value, { onFocus, onChange, onBlur, onKeyDown: plainKeyDown, onUnreadableChange }, { integer });

  const handleFocus = (e: React.FocusEvent<HTMLInputElement>) => {
    // Auto-select all text when input is focused
    e.target.select();

    if (usesDraftSafeNumericInput) numberText.onFocus(e);
    else onFocus?.(e);
  };
  const handleChange = usesDraftSafeNumericInput ? numberText.onChange : onChange;
  const handleBlur = usesDraftSafeNumericInput ? numberText.onBlur : onBlur;
  const handleKeyDown = usesDraftSafeNumericInput ? numberText.onKeyDown : plainKeyDown;

  const renderedType = usesDraftSafeNumericInput ? 'text' : type;
  const renderedInputMode = usesDraftSafeNumericInput ? (inputMode ?? (integer ? 'numeric' : 'decimal')) : inputMode;
  const renderedValue = usesDraftSafeNumericInput ? numberText.value : value;
  const unreadable = usesDraftSafeNumericInput ? numberText.unreadable : givenUnreadable;
  const error = unreadable ? unreadableNumberMessage(unit, integer) : givenError;
  const errorId = error ? `${inputId}-error` : undefined;
  const helperTextId = helperText && !error ? `${inputId}-helper` : undefined;
  const sourceId = line && labelExtra ? `${inputId}-source` : undefined;
  const describedBy = [ariaDescribedBy, sourceId, errorId, helperTextId].filter(Boolean).join(' ') || undefined;
  const isInvalid = Boolean(error) || ariaInvalid === true || ariaInvalid === 'true';

  const renderInput = (controlDescribedBy: string | undefined) => (
    <Tooltip tier="hint" text={values ? SET_ALL : hint ?? null}>
    <input
      id={inputId}
      className={`standard-input standard-input-${size} ${variant === 'ghost' ? 'standard-input-ghost' : ''} ${
        isInvalid ? 'standard-input-error' : ''
      }`}
      type={renderedType}
      inputMode={renderedInputMode}
      value={renderedValue}
      onFocus={handleFocus}
      onChange={handleChange}
      onKeyDown={handleKeyDown}
      onBlur={handleBlur}
      disabled={disabled}
      readOnly={readOnly}
      aria-describedby={controlDescribedBy}
      aria-invalid={isInvalid || undefined}
      {...props}
      {...(values ? { placeholder: SET_ALL, title: undefined } : {})}
    />
    </Tooltip>
  );

  const control = (
    <StandardControlShell
      unit={unit}
      size={size}
      variant={variant}
      disabled={disabled}
      readOnly={readOnly}
      error={isInvalid}
      describedBy={describedBy}
    >
      {renderInput}
    </StandardControlShell>
  );

  return (
    <div className={`standard-input-container ${line ? 'field-line' : ''} ${className}`}>
      {label && (labelExtra ? (
        <div className="field-label-row">
          <label htmlFor={inputId} className="standard-input-label">
            {label}
          </label>
          <span className="field-label-row__source" id={sourceId}>{labelExtra}</span>
        </div>
      ) : (
        <label htmlFor={inputId} className="standard-input-label">
          {label}
        </label>
      ))}
      {values}
      {line ? <span className={`field-line__value${values ? ' field-line__value--all' : ''}`}>{control}<LucideSvgIcon node={Pencil} size={12} className="field-line__pencil" /></span> : control}
      {error && (
        <div id={errorId} className="standard-input-error-text">
          {error}
        </div>
      )}
      {helperText && !error && (
        <div id={helperTextId} className="standard-input-helper-text">
          {helperText}
        </div>
      )}
    </div>
  );
};
