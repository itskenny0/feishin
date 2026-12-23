import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useLongPress } from '/@/shared/hooks/use-long-press';

const onClick = vi.fn();
const onFinish = vi.fn();
const onLongPress = vi.fn();

const Button = () => (
    <button {...useLongPress({ onClick, onFinish, onLongPress })} type="button">
        play
    </button>
);

const at = (clientX: number, clientY: number) => ({ touches: [{ clientX, clientY }] });

const setup = () => {
    render(<Button />);
    return screen.getByRole('button');
};

describe('shared useLongPress touch handling', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
    });

    afterEach(() => {
        cleanup();
        vi.useRealTimers();
    });

    it('clicks once on a tap and suppresses the emulated mouse events', () => {
        const button = setup();
        fireEvent.touchStart(button, at(10, 10));
        // fireEvent returns false when the event was default-prevented.
        expect(fireEvent.touchEnd(button)).toBe(false);
        expect(onClick).toHaveBeenCalledTimes(1);
        expect(onFinish).toHaveBeenCalledTimes(1);
    });

    it('does nothing when the touch turns into a scroll', () => {
        const button = setup();
        fireEvent.touchStart(button, at(10, 100));
        fireEvent.touchMove(button, at(12, 80));
        act(() => vi.advanceTimersByTime(1000));
        fireEvent.touchEnd(button);
        expect(onClick).not.toHaveBeenCalled();
        expect(onLongPress).not.toHaveBeenCalled();
        expect(onFinish).toHaveBeenCalledTimes(1);
    });

    it('does not click when a long press is released', () => {
        const button = setup();
        fireEvent.touchStart(button, at(10, 10));
        fireEvent.touchMove(button, at(13, 12));
        act(() => vi.advanceTimersByTime(500));
        expect(fireEvent.touchEnd(button)).toBe(false);
        expect(onLongPress).toHaveBeenCalledTimes(1);
        expect(onClick).not.toHaveBeenCalled();
    });
});
