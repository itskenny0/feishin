import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useLongPress } from '/@/renderer/hooks/use-long-press';

// Haptics are a side effect we don't want firing in jsdom; assert it's
// invoked on long-press instead.
const triggerHaptic = vi.fn();
vi.mock('/@/renderer/hooks/use-haptic', () => ({
    triggerHaptic: (...args: unknown[]) => triggerHaptic(...args),
}));

type PointerInit = Partial<{
    clientX: number;
    clientY: number;
    pointerId: number;
    pointerType: string;
}>;

// Minimal React.PointerEvent stand-in carrying the fields the hook reads.
const pointerEvent = (init: PointerInit = {}) =>
    ({
        clientX: init.clientX ?? 0,
        clientY: init.clientY ?? 0,
        pointerId: init.pointerId ?? 1,
        pointerType: init.pointerType ?? 'touch',
    }) as unknown as React.PointerEvent<HTMLElement>;

// A real click on an element, so it takes the same path as a browser's: true
// when it reached the element.
const clickArrives = () => {
    const element = document.createElement('button');
    const onClick = vi.fn();
    element.addEventListener('click', onClick);
    document.body.appendChild(element);
    element.click();
    element.remove();
    return onClick.mock.calls.length === 1;
};

describe('useLongPress', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        triggerHaptic.mockClear();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('fires onPress (not onLongPress) on a short touch tap', () => {
        const onLongPress = vi.fn();
        const onPress = vi.fn();
        const { result } = renderHook(() => useLongPress({ onLongPress, onPress }));

        act(() => {
            result.current.onPointerDown(pointerEvent({ pointerId: 7 }));
        });
        act(() => {
            vi.advanceTimersByTime(200);
            result.current.onPointerUp(pointerEvent({ pointerId: 7 }));
        });

        expect(onPress).toHaveBeenCalledTimes(1);
        expect(onLongPress).not.toHaveBeenCalled();
        expect(triggerHaptic).not.toHaveBeenCalled();
    });

    it('fires onLongPress + haptic after the hold threshold, and suppresses the trailing click', () => {
        const onLongPress = vi.fn();
        const onPress = vi.fn();
        const { result } = renderHook(() => useLongPress({ onLongPress, onPress }));

        act(() => {
            result.current.onPointerDown(pointerEvent({ pointerId: 3 }));
        });
        act(() => {
            vi.advanceTimersByTime(500);
        });

        expect(onLongPress).toHaveBeenCalledTimes(1);
        expect(triggerHaptic).toHaveBeenCalledWith('impact');

        // pointerup after a long-press must NOT also fire onPress.
        act(() => {
            result.current.onPointerUp(pointerEvent({ pointerId: 3 }));
        });
        expect(onPress).not.toHaveBeenCalled();

        // The browser-synthesised click that follows is swallowed once.
        expect(clickArrives()).toBe(false);

        // A later, unrelated click is allowed through.
        expect(clickArrives()).toBe(true);
    });

    it('swallows the release click when it lands on a menu that opened under the finger', () => {
        const onMenuClick = vi.fn();
        const menuItem = document.createElement('button');
        menuItem.addEventListener('click', onMenuClick);
        document.body.appendChild(menuItem);
        const { result } = renderHook(() => useLongPress({ onLongPress: vi.fn() }));
        const hold = () =>
            act(() => {
                result.current.onPointerDown(pointerEvent());
                vi.advanceTimersByTime(500);
            });

        hold();
        window.dispatchEvent(new Event('pointerup'));
        menuItem.click();
        expect(onMenuClick).not.toHaveBeenCalled();
        menuItem.click();
        expect(onMenuClick).toHaveBeenCalledTimes(1);

        // No release click followed: a later one is not swallowed.
        hold();
        window.dispatchEvent(new Event('pointerup'));
        vi.advanceTimersByTime(400);
        menuItem.click();
        expect(onMenuClick).toHaveBeenCalledTimes(2);

        // Neither is the next tap.
        hold();
        window.dispatchEvent(new Event('pointerdown'));
        menuItem.click();
        expect(onMenuClick).toHaveBeenCalledTimes(3);

        menuItem.remove();
    });

    it("does not swallow the next gesture's click when a long-press had no trailing click", () => {
        const onLongPress = vi.fn();
        const { result } = renderHook(() => useLongPress({ onLongPress }));

        // Long-press whose release produces no click (e.g. the WebView turned
        // the hold into a context-menu gesture).
        act(() => {
            result.current.onPointerDown(pointerEvent({ pointerId: 1 }));
            vi.advanceTimersByTime(500);
            result.current.onPointerUp(pointerEvent({ pointerId: 1 }));
        });
        expect(onLongPress).toHaveBeenCalledTimes(1);

        // A later, ordinary tap must keep its click.
        act(() => {
            window.dispatchEvent(new Event('pointerdown'));
            result.current.onPointerDown(pointerEvent({ pointerId: 2 }));
            result.current.onPointerUp(pointerEvent({ pointerId: 2 }));
        });
        expect(clickArrives()).toBe(true);
    });

    it('leaves a later click on the element alone when no release click followed', () => {
        const onClick = vi.fn();
        const { result } = renderHook(() => useLongPress({ onLongPress: vi.fn() }));
        const view = render(<button {...result.current} onClick={onClick} />);

        act(() => {
            result.current.onPointerDown(pointerEvent());
            vi.advanceTimersByTime(500);
            window.dispatchEvent(new Event('pointerup'));
            vi.advanceTimersByTime(400);
        });
        // Enter on a focused row or link sends a click with no press before it.
        fireEvent.click(view.getByRole('button'));

        expect(onClick).toHaveBeenCalledTimes(1);
        cleanup();
    });

    it('cancels the long-press when the finger drifts past tolerance', () => {
        const onLongPress = vi.fn();
        const onPress = vi.fn();
        const { result } = renderHook(() => useLongPress({ onLongPress, onPress }));

        act(() => {
            result.current.onPointerDown(pointerEvent({ clientX: 0, clientY: 0, pointerId: 1 }));
            result.current.onPointerMove(pointerEvent({ clientX: 40, clientY: 0, pointerId: 1 }));
            vi.advanceTimersByTime(500);
        });

        expect(onLongPress).not.toHaveBeenCalled();

        // Timer was cleared by the drift, so a subsequent pointerup is a no-op
        // for onPress too (the gesture became a scroll, not a tap).
        act(() => {
            result.current.onPointerUp(pointerEvent({ pointerId: 1 }));
        });
        expect(onPress).not.toHaveBeenCalled();
    });

    it('ignores mouse pointers so desktop keeps its native click/right-click path', () => {
        const onLongPress = vi.fn();
        const onPress = vi.fn();
        const { result } = renderHook(() => useLongPress({ onLongPress, onPress }));

        act(() => {
            result.current.onPointerDown(pointerEvent({ pointerType: 'mouse' }));
            vi.advanceTimersByTime(500);
            result.current.onPointerUp(pointerEvent({ pointerType: 'mouse' }));
        });

        expect(onLongPress).not.toHaveBeenCalled();
        expect(onPress).not.toHaveBeenCalled();
    });

    it('disarms when a second finger lands (pinch / two-finger tap)', () => {
        const onLongPress = vi.fn();
        const { result } = renderHook(() => useLongPress({ onLongPress }));

        act(() => {
            result.current.onPointerDown(pointerEvent({ pointerId: 1 }));
            result.current.onPointerDown(pointerEvent({ pointerId: 2 }));
            vi.advanceTimersByTime(500);
        });

        expect(onLongPress).not.toHaveBeenCalled();
    });
});
