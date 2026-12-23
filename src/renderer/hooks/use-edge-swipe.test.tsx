import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('/@/renderer/hooks/use-haptic', () => ({ triggerHaptic: vi.fn() }));

import { useBottomSheetStore } from '/@/renderer/features/jellyfin-remote-target/components/bottom-sheet/bottom-sheet-store';
import { useEdgeSwipe } from '/@/renderer/hooks/use-edge-swipe';

const touch = (type: string, points: [number, number][], target: Element = document.body) => {
    const event = new Event(type, { bubbles: true });
    Object.assign(event, { touches: points.map(([clientX, clientY]) => ({ clientX, clientY })) });
    target.dispatchEvent(event);
};

const setup = () => {
    const onSwipeOpen = vi.fn();
    renderHook(() => useEdgeSwipe({ onSwipeOpen }));
    return onSwipeOpen;
};

describe('useEdgeSwipe', () => {
    it('opens once although the browser cancelled the pointer mid-drag', () => {
        const onSwipeOpen = setup();
        touch('touchstart', [[8, 300]]);
        window.dispatchEvent(new Event('pointercancel'));
        touch('touchmove', [[40, 302]]);
        touch('touchmove', [[80, 304]]);
        touch('touchmove', [[120, 304]]);
        expect(onSwipeOpen).toHaveBeenCalledTimes(1);
    });

    it('ignores vertical, two-finger and non-edge drags', () => {
        const onSwipeOpen = setup();
        touch('touchstart', [[8, 300]]);
        touch('touchmove', [[12, 340]]);
        touch('touchmove', [[90, 340]]);
        touch('touchstart', [
            [8, 300],
            [200, 300],
        ]);
        touch('touchmove', [
            [90, 300],
            [200, 300],
        ]);
        touch('touchstart', [[60, 300]]);
        touch('touchmove', [[160, 300]]);
        expect(onSwipeOpen).not.toHaveBeenCalled();
    });

    it('leaves a scrolled carousel alone', () => {
        const onSwipeOpen = setup();
        const row = document.createElement('div');
        document.body.appendChild(row);
        row.scrollLeft = 50;
        touch('touchstart', [[8, 300]], row);
        touch('touchmove', [[90, 300]], row);
        expect(onSwipeOpen).not.toHaveBeenCalled();
        row.remove();
    });

    it('does nothing while a modal or a bottom sheet is open', () => {
        const onSwipeOpen = setup();
        const swipe = () => {
            touch('touchstart', [[8, 300]]);
            touch('touchmove', [[90, 300]]);
        };
        const modal = document.createElement('div');
        modal.className = 'mantine-Modal-content';
        document.body.appendChild(modal);
        swipe();
        modal.remove();

        useBottomSheetStore.getState().push('sheet', vi.fn());
        swipe();
        useBottomSheetStore.getState().remove('sheet');
        expect(onSwipeOpen).not.toHaveBeenCalled();

        swipe();
        expect(onSwipeOpen).toHaveBeenCalledTimes(1);
    });
});
