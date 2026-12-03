// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { forwardRef, useId } from 'react';
import './StandardInput.css';
import { unreadableNumberMessage, useNumericTextInput } from './numericDraftInput';

type DraftSafeNumberInputProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  /** Show the message under the input; without it the message is read out only (a compact row). */
  messageBelow?: boolean;
  /** Reads only whole numbers; unreadable text asks for one. */
  integer?: boolean;
  /** The text stops or starts reading as a number (`useNumericTextInput`). */
  onUnreadableChange?: (unreadable: boolean) => void;
};

/**
 * A plain number input for compact rows and panels. It keeps what is typed and its caller sees only text
 * that reads as a number or blank (`useNumericTextInput`). Text that does not read stays, outlined in the
 * error colour, with its message linked by `aria-describedby`: under the input with `messageBelow`, else
 * read out only.
 */
export const DraftSafeNumberInput = forwardRef<HTMLInputElement, DraftSafeNumberInputProps>(
  ({ inputMode, value, onFocus, onChange, onBlur, onKeyDown, messageBelow = false, integer = false, onUnreadableChange,
    'aria-invalid': ariaInvalid, 'aria-describedby': ariaDescribedBy, ...props }, forwardedRef) => {
    const messageId = useId();
    const numberText = useNumericTextInput(value, { onFocus, onChange, onBlur, onKeyDown, onUnreadableChange }, { integer });
    const describedBy = [ariaDescribedBy, numberText.unreadable ? messageId : undefined].filter(Boolean).join(' ') || undefined;

    return (
      <>
        <input
          ref={forwardedRef}
          type="text"
          inputMode={inputMode ?? (integer ? 'numeric' : 'decimal')}
          value={numberText.value}
          onFocus={numberText.onFocus}
          onChange={numberText.onChange}
          onBlur={numberText.onBlur}
          onKeyDown={numberText.onKeyDown}
          aria-invalid={numberText.unreadable || ariaInvalid}
          aria-describedby={describedBy}
          {...props}
        />
        {numberText.unreadable && (
          <span id={messageId} className={messageBelow ? 'standard-input-error-text' : 'number-input-message-hidden'}
            style={messageBelow ? { display: 'block' } : undefined}>
            {unreadableNumberMessage(undefined, integer)}
          </span>
        )}
      </>
    );
  },
);

DraftSafeNumberInput.displayName = 'DraftSafeNumberInput';
