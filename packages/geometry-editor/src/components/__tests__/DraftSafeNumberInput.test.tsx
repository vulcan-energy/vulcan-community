// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { useRef, useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DraftSafeNumberInput } from '../DraftSafeNumberInput';

describe('DraftSafeNumberInput', () => {
  it('preserves decimal-zero drafts when the parent normalizes to a number', () => {
    const NumericHarness = () => {
      const [value, setValue] = useState(1);
      return (
        <DraftSafeNumberInput
          aria-label="Numeric value"
          value={value}
          onChange={(event) => setValue(Number(event.currentTarget.value))}
        />
      );
    };

    render(<NumericHarness />);

    const input = screen.getByLabelText('Numeric value') as HTMLInputElement;
    expect(input).toHaveAttribute('type', 'text');
    expect(input).toHaveAttribute('inputmode', 'decimal');

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '1.0' } });

    expect(input.value).toBe('1.0');
  });

  it('forwards refs to the rendered input', () => {
    const RefHarness = () => {
      const inputRef = useRef<HTMLInputElement | null>(null);
      return (
        <>
          <DraftSafeNumberInput ref={inputRef} aria-label="Value" defaultValue="1" />
          <button type="button" onClick={() => inputRef.current?.focus()}>
            Focus
          </button>
        </>
      );
    };

    render(<RefHarness />);

    fireEvent.click(screen.getByRole('button', { name: 'Focus' }));

    expect(screen.getByLabelText('Value')).toHaveFocus();
  });

  it('passes through change and blur events', () => {
    const onChange = vi.fn();
    const onBlur = vi.fn();

    render(
      <DraftSafeNumberInput
        aria-label="Numeric value"
        value="1"
        onChange={onChange}
        onBlur={onBlur}
      />
    );

    const input = screen.getByLabelText('Numeric value');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '1.05' } });
    fireEvent.blur(input);

    expect(onChange).toHaveBeenCalled();
    expect(onBlur).toHaveBeenCalled();
  });

  it('keeps text that is not a number, marks it invalid and passes on nothing', async () => {
    const onChange = vi.fn();
    const onBlur = vi.fn();
    render(<DraftSafeNumberInput aria-label="Thickness" hint="Layer thickness" value={100} onChange={onChange} onBlur={onBlur} />);
    const input = screen.getByLabelText('Thickness') as HTMLInputElement;
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '100mm' } });
    fireEvent.blur(input);
    expect(input.value).toBe('100mm');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    // The message and the hint both describe it: a description React rewrites keeps the hint.
    await waitFor(() => expect(input).toHaveAccessibleDescription('Enter a number. Layer thickness'));
    expect(onChange).not.toHaveBeenCalled();
    expect(onBlur).not.toHaveBeenCalled();
  });

  it('typed "1", "1," one keystroke at a time passes on 1, then the start text; Enter on it reaches no caller', () => {
    const changes: string[] = [];
    const onKeyDown = vi.fn();
    const Harness = () => {
      const [value, setValue] = useState('4');
      return <DraftSafeNumberInput aria-label="Page" value={value} onKeyDown={onKeyDown}
        onChange={(event) => { changes.push(event.target.value); setValue(event.target.value); }} />;
    };
    render(<Harness />);
    const input = screen.getByLabelText('Page') as HTMLInputElement;
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '1' } });
    fireEvent.change(input, { target: { value: '1,' } });
    expect(changes).toEqual(['1', '4']);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(input).toHaveAttribute('aria-invalid', 'true');
  });

  it('shows the message under the input with messageBelow', () => {
    render(<DraftSafeNumberInput aria-label="Wind" messageBelow value="3" onChange={() => {}} />);
    const input = screen.getByLabelText('Wind');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '3 m/s' } });
    fireEvent.blur(input);
    expect(screen.getByText('Enter a number.')).toHaveClass('standard-input-error-text');
  });

  it('tells the caller when the text stops and starts reading as a number', () => {
    const onUnreadableChange = vi.fn();
    render(<DraftSafeNumberInput aria-label="Length" value="2" onChange={() => {}} onUnreadableChange={onUnreadableChange} />);
    const input = screen.getByLabelText('Length');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '2,' } });
    expect(onUnreadableChange).toHaveBeenLastCalledWith(true);
    fireEvent.change(input, { target: { value: '2.5' } });
    expect(onUnreadableChange).toHaveBeenLastCalledWith(false);
  });
});
