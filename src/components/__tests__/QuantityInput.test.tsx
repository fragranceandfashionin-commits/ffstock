// @vitest-environment jsdom
import { createRef, useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { QuantityInput } from '@/components/ui';

describe('QuantityInput', () => {
  it('renders as text input with numeric keyboard hints and no number spinner type', () => {
    render(<QuantityInput aria-label="Quantity Received" value="500" onValueChange={() => {}} />);
    const input = screen.getByLabelText('Quantity Received') as HTMLInputElement;

    expect(input.type).toBe('text');
    expect(input.getAttribute('inputmode')).toBe('numeric');
    expect(input.getAttribute('pattern')).toBe('[0-9]*');
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
  });

  it('does not change value, cancel wheel scrolling, or blur on mouse wheel while focused', () => {
    const onBlur = vi.fn();

    function ControlledHarness() {
      const [val, setVal] = useState('500');
      return (
        <QuantityInput
          aria-label="Quantity Received"
          value={val}
          onValueChange={setVal}
          onBlur={onBlur}
        />
      );
    }

    render(<ControlledHarness />);
    const input = screen.getByLabelText('Quantity Received') as HTMLInputElement;
    input.focus();
    expect(document.activeElement).toBe(input);

    const wheelUp = new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true });
    const wheelDown = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true });

    const upNotPrevented = input.dispatchEvent(wheelUp);
    const downNotPrevented = input.dispatchEvent(wheelDown);

    expect(upNotPrevented).toBe(true);
    expect(downNotPrevented).toBe(true);
    expect(input.value).toBe('500');
    expect(document.activeElement).toBe(input);
    expect(onBlur).not.toHaveBeenCalled();
  });

  it('strips non-digit characters via both onValueChange and onChange and supports ref forwarding', () => {
    const onValueChange = vi.fn();
    let observedChangeTargetValue = '';
    const onChange = vi.fn((e: React.ChangeEvent<HTMLInputElement>) => {
      observedChangeTargetValue = e.target.value;
    });
    const ref = createRef<HTMLInputElement>();

    function ControlledOnChangeHarness() {
      const [val, setVal] = useState('');
      return (
        <QuantityInput
          ref={ref}
          aria-label="Allocation Qty"
          value={val}
          onValueChange={(next) => {
            onValueChange(next);
            setVal(next);
          }}
          onChange={onChange}
        />
      );
    }

    render(<ControlledOnChangeHarness />);

    const input = screen.getByLabelText('Allocation Qty') as HTMLInputElement;
    expect(ref.current).toBe(input);

    fireEvent.change(input, { target: { value: '1,250e-.' } });
    expect(onValueChange).toHaveBeenCalledWith('1250');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(observedChangeTargetValue).toBe('1250');
    expect(input.value).toBe('1250');
  });
});
