// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { useId } from 'react';
import './StandardDropdown.css';
import './FieldSource.css';
import {
  StandardControlShell,
  type StandardControlSize,
  type StandardControlVariant,
} from './StandardControlShell';

interface StandardDropdownOption {
  value: string;
  label: string;
  disabled?: boolean;
  /** Tooltip: why a disabled option cannot be chosen. */
  title?: string;
  /** Heading of the `<optgroup>` this option sits in; adjacent options with the same group share one. */
  group?: string;
}

interface StandardDropdownProps {
  value: string;
  onChange: (value: string) => void;
  options: readonly StandardDropdownOption[];
  /** The list's visible name: a <label> tied to the list, so a click on it reaches the list. */
  label?: React.ReactNode;
  /** The label sits beside the list in the surrounding text's style (a filter or toolbar row), not above it. */
  inlineLabel?: boolean;
  placeholder?: string;
  disabled?: boolean;
  /** Native `required`: a form submit stops while the value is blank. */
  required?: boolean;
  error?: string;
  /** Marks the list invalid when its message is shown elsewhere (a sibling diagnostic). */
  invalid?: boolean;
  /** An amber message: the run goes, but the choice probably gives a result the user does not expect. */
  warning?: string;
  helperText?: React.ReactNode;
  className?: string;
  size?: StandardControlSize;
  variant?: StandardControlVariant;
  onBlur?: () => void;
  /** Attached to the native select control for focus/scroll helpers. */
  selectRef?: React.Ref<HTMLSelectElement>;
  /** Display-only trailing unit. It is never included in the selected value or events. */
  unit?: string;
  /** Where the value comes from (`FieldSource.tsx`), shown at the right of the label row. */
  labelExtra?: React.ReactNode;
  id?: string;
  name?: string;
  /** Tooltip on the list itself. */
  title?: string;
  /**
   * A quiet list (the element editor's header): its text alone, the width of the text, with no
   * border at rest and a box on hover and keyboard focus. The native list stays the control.
   */
  quiet?: boolean;
  /** A quiet list's closed text in place of the chosen option's label: the floor code "F1" of "F1: Ground". */
  valueLabel?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
}

export const StandardDropdown: React.FC<StandardDropdownProps> = ({
  value,
  onChange,
  options,
  label,
  inlineLabel = false,
  // A choice with no default asks for one (the UI conventions §7).
  placeholder = 'Choose',
  disabled = false,
  required,
  error,
  invalid = false,
  warning,
  helperText,
  className = '',
  size = 'md',
  variant = 'default',
  onBlur,
  selectRef,
  unit,
  labelExtra,
  id,
  name,
  title,
  quiet = false,
  valueLabel,
  'aria-label': ariaLabel,
  'aria-describedby': ariaDescribedBy,
}) => {
  const generatedId = useId();
  const dropdownId = id ?? generatedId;
  const errorId = error ? `${dropdownId}-error` : undefined;
  const warningId = warning && !error ? `${dropdownId}-warning` : undefined;
  const helperTextId = helperText && !error ? `${dropdownId}-helper` : undefined;
  const describedBy = [ariaDescribedBy, errorId, warningId, helperTextId].filter(Boolean).join(' ') || undefined;

  /**
   * A non-empty `value` that matches no option MUST still be what the select
   * displays. A native `<select>` whose value has no matching `<option>` silently
   * falls back to showing option index 0 -- so before this existed, a stored
   * out-of-enum value (e.g. `mass_distribution_class: "NOT_A_CLASS"` in a snippet)
   * rendered as the FIRST legitimate option, with nothing anywhere telling the user
   * the value on screen was not the value in their data. Any change event then
   * committed the misread. Rendering the stored value as its own entry makes the
   * control display the truth; `disabled` because it exists to REPRESENT current
   * state, not to be choosable -- picking any real option replaces it and the entry
   * disappears on the next render. (Whether an out-of-range value should also raise
   * a visible validation error is the host's job -- EnumControl's `errors` prop --
   * not this component's.)
   *
   * `Boolean(value)`, not `value !== ''`: the prop is typed `string`, but TypeScript
   * lies at runtime boundaries, and an `undefined`/`null` smuggled through would
   * disagree with the placeholder's own `!value` guard -- rendering BOTH the
   * placeholder and a malformed sentinel whose DOM value falls back to its text.
   * Truthiness keeps the two branches exclusive by construction for every runtime
   * value, string or not.
   */
  // The placeholder shows, grey, only when no option stands for the blank value.
  const showPlaceholder = Boolean(placeholder) && !value && !options.some((option) => option.value === '');
  const valueUnmatched = Boolean(value) && !options.some((option) => option.value === value);

  const renderedOptions = options.map((option, index) => (
    <option
      key={`${option.value}-${index}`}
      value={option.value}
      disabled={option.disabled}
      title={option.title}
    >
      {option.label}
    </option>
  ));
  // Adjacent options with the same `group` share one <optgroup>; ungrouped ones stay bare.
  const optionGroups: Array<{ group?: string; key: string; items: React.ReactElement[] }> = [];
  options.forEach((option, index) => {
    const last = optionGroups[optionGroups.length - 1];
    if (last && last.group === option.group) last.items.push(renderedOptions[index]);
    else optionGroups.push({ group: option.group, key: `${option.group}-${option.value}`, items: [renderedOptions[index]] });
  });

  const renderSelect = (controlDescribedBy: string | undefined) => (
    <select
      ref={selectRef}
      id={dropdownId}
      name={name}
      title={title}
      aria-label={ariaLabel}
      aria-describedby={controlDescribedBy}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onBlur={onBlur}
      disabled={disabled}
      required={required}
      aria-invalid={invalid || undefined}
      className={quiet
        ? 'standard-dropdown-quiet__select'
        : `standard-dropdown standard-dropdown-${size} ${variant === 'ghost' ? 'standard-dropdown-ghost' : ''} ${error || invalid ? 'standard-dropdown-error' : ''} ${warningId ? 'standard-dropdown-warning' : ''} ${showPlaceholder ? 'placeholder-shown' : ''}`}
    >
      {showPlaceholder && (
        <option value="" disabled>
          {placeholder}
        </option>
      )}
      {valueUnmatched && (
        <option value={value} disabled>
          {value} (not in list)
        </option>
      )}
      {optionGroups.map(({ group, key, items }) =>
        group === undefined ? items : <optgroup key={key} label={group}>{items}</optgroup>)}
    </select>
  );

  // A quiet list: the text it shows, under the native list, which is transparent and covers it: the
  // list keeps its name, keys and menu, and the box is as wide as the text.
  const renderQuiet = (controlDescribedBy: string | undefined) => {
    const select = renderSelect(controlDescribedBy);
    return (
      <span className={`standard-dropdown-quiet${error || invalid ? ' standard-dropdown-quiet--error' : ''}${disabled ? ' standard-dropdown-quiet--disabled' : ''}`}>
        <span className={`standard-dropdown-quiet__label${showPlaceholder ? ' placeholder-shown' : ''}`} aria-hidden="true">
          {valueLabel ?? options.find((option) => option.value === value)?.label ?? (value || placeholder)}
        </span>
        {select}
      </span>
    );
  };

  return (
    <div className={`standard-dropdown-container ${inlineLabel ? 'standard-dropdown-container--inline' : ''} ${className}`}>
      {label && (labelExtra ? (
        <div className="field-label-row">
          <label htmlFor={dropdownId} className="standard-dropdown-label">
            {label}
          </label>
          <span className="field-label-row__source">{labelExtra}</span>
        </div>
      ) : (
        <label htmlFor={dropdownId} className="standard-dropdown-label">
          {label}
        </label>
      ))}
      <StandardControlShell
        unit={unit}
        size={size}
        variant={variant}
        disabled={disabled}
        error={!!error}
        describedBy={describedBy}
      >
        {quiet ? renderQuiet : renderSelect}
      </StandardControlShell>
      {error && (
        <div id={errorId} className="standard-dropdown-error-text">
          {error}
        </div>
      )}
      {warningId && (
        <div id={warningId} className="standard-dropdown-warning-text">
          {warning}
        </div>
      )}
      {helperText && !error && (
        <div id={helperTextId} className="standard-dropdown-helper-text">
          {helperText}
        </div>
      )}
    </div>
  );
};
