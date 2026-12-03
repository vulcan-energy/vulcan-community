// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { StandardInput } from '../StandardInput';

describe('StandardInput', () => {
  it('should auto-select text when focused', () => {
    const mockSelect = vi.fn();
    
    // Mock the select method on HTMLInputElement
    Object.defineProperty(HTMLInputElement.prototype, 'select', {
      value: mockSelect,
      writable: true,
    });
    
    render(
      <StandardInput
        value="test value"
        onChange={() => {}}
      />
    );
    
    const input = screen.getByDisplayValue('test value');
    
    // Focus the input
    fireEvent.focus(input);
    
    // Verify that select was called
    expect(mockSelect).toHaveBeenCalled();
  });

  it('should call original onFocus handler if provided', () => {
    const mockSelect = vi.fn();
    const mockOnFocus = vi.fn();
    
    // Mock the select method on HTMLInputElement
    Object.defineProperty(HTMLInputElement.prototype, 'select', {
      value: mockSelect,
      writable: true,
    });
    
    render(
      <StandardInput
        value="test value"
        onChange={() => {}}
        onFocus={mockOnFocus}
      />
    );
    
    const input = screen.getByDisplayValue('test value');
    
    // Focus the input
    fireEvent.focus(input);
    
    // Verify that both select and the original onFocus were called
    expect(mockSelect).toHaveBeenCalled();
    expect(mockOnFocus).toHaveBeenCalled();
  });

  it('should render with label', () => {
    render(
      <StandardInput
        label="Test Label"
        value="test value"
        onChange={() => {}}
      />
    );
    
    expect(screen.getByText('Test Label')).toBeInTheDocument();
    expect(screen.getByDisplayValue('test value')).toBeInTheDocument();
  });

  it('should render with error message', () => {
    render(
      <StandardInput
        value="test value"
        onChange={() => {}}
        error="Test error"
      />
    );
    
    expect(screen.getByText('Test error')).toBeInTheDocument();
  });

  it('should render with helper text', () => {
    render(
      <StandardInput
        value="test value"
        onChange={() => {}}
        helperText="Test helper text"
      />
    );
    
    expect(screen.getByText('Test helper text')).toBeInTheDocument();
  });

  it('keeps decimal-zero drafts visible for numeric callers that normalize values', () => {
    const NumericHarness = () => {
      const [value, setValue] = useState(1);
      return (
        <StandardInput
          label="Height"
          type="number"
          value={value}
          onChange={(event) => setValue(Number(event.target.value))}
        />
      );
    };

    render(<NumericHarness />);

    const input = screen.getByLabelText('Height') as HTMLInputElement;
    expect(input).toHaveAttribute('type', 'text');
    expect(input).toHaveAttribute('inputmode', 'decimal');

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '1.0' } });

    expect(input.value).toBe('1.0');
  });

  it('type="number" keeps text that is not a number, asks for a number in the unit, and passes on only readable text', () => {
    const changes: string[] = [];
    const blurs: string[] = [];
    const NumericHarness = () => {
      const [value, setValue] = useState(2);
      return (
        <StandardInput
          label="Flow"
          type="number"
          unit="l/min"
          value={value}
          onChange={(event) => { changes.push(event.target.value); setValue(Number(event.target.value)); }}
          onBlur={(event) => blurs.push(event.target.value)}
        />
      );
    };

    render(<NumericHarness />);
    const input = screen.getByLabelText('Flow') as HTMLInputElement;
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '8' } });
    fireEvent.change(input, { target: { value: '8 l/min' } });
    fireEvent.blur(input);

    expect(input.value).toBe('8 l/min');
    expect(screen.getByText('Enter a number in l/min.')).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    // The caller never holds the partial 8: the keystroke that stops reading passes on the start text.
    expect(changes).toEqual(['8', '2']);
    expect(blurs).toEqual([]);

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '9' } });
    fireEvent.blur(input);
    expect(input.value).toBe('9');
    expect(screen.queryByText('Enter a number in l/min.')).not.toBeInTheDocument();
    expect(blurs).toEqual(['9']);
  });

  it('type="number" integer asks for a whole number', () => {
    render(<StandardInput label="Count" type="number" integer value={2} onChange={() => {}} />);
    const input = screen.getByLabelText('Count') as HTMLInputElement;
    expect(input).toHaveAttribute('inputmode', 'numeric');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '2.5' } });
    fireEvent.blur(input);
    expect(screen.getByText('Enter a whole number.')).toBeInTheDocument();
  });

  it('shows the unreadable message a draft hook reports in place of the given error', () => {
    render(<StandardInput label="Pitch" type="text" unit="°" unreadable error="Other" value="4,5" onChange={() => {}} />);
    expect(screen.getByText('Enter a number in degrees.')).toBeInTheDocument();
    expect(screen.queryByText('Other')).not.toBeInTheDocument();
  });

  it('type="number" typed "1", "1,", "1,5" one keystroke at a time passes on 1 then the start text; Enter on it does nothing', () => {
    const changes: string[] = [];
    const onKeyDown = vi.fn();
    const onBlur = vi.fn();
    const Harness = () => {
      const [value, setValue] = useState('2');
      return (
        <StandardInput label="Width" type="number" unit="m" value={value}
          onChange={(event) => { changes.push(event.target.value); setValue(event.target.value); }}
          onKeyDown={onKeyDown} onBlur={onBlur} />
      );
    };
    render(<Harness />);
    const input = screen.getByLabelText('Width') as HTMLInputElement;
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '1' } });
    fireEvent.change(input, { target: { value: '1,' } });
    fireEvent.change(input, { target: { value: '1,5' } });
    expect(changes).toEqual(['1', '2']);
    expect(input.value).toBe('1,5');

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(onBlur).not.toHaveBeenCalled();
    expect(screen.getByText('Enter a number in m.')).toBeInTheDocument();
  });
});
