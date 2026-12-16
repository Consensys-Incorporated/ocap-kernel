import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';

import { Select } from './Select.tsx';

describe('Select', () => {
  afterEach(() => {
    cleanup();
  });

  it('passes its props and options through to a select', () => {
    render(
      <Select data-testid="select" value="b" onChange={vi.fn()}>
        <option value="a">A</option>
        <option value="b">B</option>
      </Select>,
    );
    const select = screen.getByTestId('select');
    expect(select).toHaveValue('b');
    expect(select).toHaveClass(
      'h-9',
      'rounded',
      'border-border-default',
      'cursor-pointer',
      'focus:ring-primary-default',
    );
  });

  it('reports a change', () => {
    const onChange = vi.fn();
    render(
      <Select data-testid="select" onChange={onChange}>
        <option value="a">A</option>
        <option value="b">B</option>
      </Select>,
    );
    fireEvent.change(screen.getByTestId('select'), { target: { value: 'b' } });
    expect(onChange).toHaveBeenCalledOnce();
  });
});
