// The browser claims a touch drag for scrolling after its first move (and
// fires pointercancel), so the pull has to cancel touchmove itself while it
// is in progress, or it never reaches the trigger distance.

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('/@/renderer/hooks/use-haptic', () => ({ triggerHaptic: vi.fn() }));

import { usePullToRefresh } from '/@/renderer/hooks/use-pull-to-refresh';

const pointer = (type: string, clientY: number, clientX = 100) => {
    const event = new Event(type, { bubbles: true });
    Object.assign(event, { clientX, clientY, pointerId: 1, pointerType: 'touch' });
    return event;
};

const touchMove = (clientY: number, clientX = 100) => {
    const event = new Event('touchmove', { bubbles: true, cancelable: true });
    Object.assign(event, { touches: [{ clientX, clientY }] });
    return event;
};

const setup = (scrollTop = 0) => {
    const el = document.createElement('div');
    el.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
    Object.defineProperty(el, 'scrollTop', { value: scrollTop });
    document.body.appendChild(el);
    renderHook(() => usePullToRefresh({ current: el }, { onRefresh: vi.fn() }));
    return el;
};

describe('usePullToRefresh touch handling', () => {
    it('keeps a downward pull from the top away from the browser scroller', () => {
        const el = setup();
        el.dispatchEvent(pointer('pointerdown', 40));
        const move = touchMove(90);
        el.dispatchEvent(move);
        expect(move.defaultPrevented).toBe(true);
    });

    it('leaves a sideways swipe with slight downward drift to the browser', () => {
        const el = setup();
        el.dispatchEvent(pointer('pointerdown', 40));
        el.dispatchEvent(pointer('pointermove', 44, 20));
        const move = touchMove(44, 20);
        el.dispatchEvent(move);
        expect(move.defaultPrevented).toBe(false);
    });

    it('keeps a pull that drifts sideways later', () => {
        const el = setup();
        el.dispatchEvent(pointer('pointerdown', 40));
        el.dispatchEvent(touchMove(50));
        const move = touchMove(60, 200);
        el.dispatchEvent(move);
        expect(move.defaultPrevented).toBe(true);
    });

    it('stops refreshing when the hook was disabled while the refresh ran', async () => {
        const el = document.createElement('div');
        el.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
        const ref = { current: el };
        let finish = () => {};
        const onRefresh = () => new Promise<void>((resolve) => (finish = resolve));
        const { rerender, result } = renderHook(
            ({ disabled }) => usePullToRefresh(ref, { disabled, onRefresh }),
            { initialProps: { disabled: false } },
        );

        act(() => {
            el.dispatchEvent(pointer('pointerdown', 40));
            el.dispatchEvent(pointer('pointermove', 240));
            el.dispatchEvent(pointer('pointerup', 240));
        });
        expect(result.current.refreshing).toBe(true);

        rerender({ disabled: true });
        await act(async () => finish());
        expect(result.current).toEqual({ distance: 0, refreshing: false });
    });

    it('lets an upward move scroll normally', () => {
        const el = setup();
        el.dispatchEvent(pointer('pointerdown', 40));
        const move = touchMove(10);
        el.dispatchEvent(move);
        expect(move.defaultPrevented).toBe(false);
    });

    it('never blocks scrolling when the content is not at the top', () => {
        const el = setup(120);
        el.dispatchEvent(pointer('pointerdown', 40));
        const move = touchMove(90);
        el.dispatchEvent(move);
        expect(move.defaultPrevented).toBe(false);
    });
});
