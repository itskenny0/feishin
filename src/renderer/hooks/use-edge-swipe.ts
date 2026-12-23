import { useEffect } from 'react';

import { useBottomSheetStore } from '/@/renderer/features/jellyfin-remote-target/components/bottom-sheet/bottom-sheet-store';
import { isDomOverlayOpen } from '/@/renderer/hooks/use-android-native';
import { triggerHaptic } from '/@/renderer/hooks/use-haptic';

/**
 * Detects an edge-swipe gesture and fires a callback.
 *
 * Used to make a drawer feel "native": when the user lays a finger near
 * the left edge of the screen (within `edgePx` of x=0) and then drags
 * inward past `triggerPx`, the callback fires once. Gesture is cancelled
 * if the move is mostly vertical (probably a scroll) or if the pointer
 * is lifted before the threshold is met.
 *
 * Touch events only, so desktop users aren't surprised by drawer pops while
 * reaching for the sidebar. Not pointer events: the browser claims the drag as
 * a pan after a few px and cancels the pointer long before `triggerPx`, while
 * touchmove keeps arriving.
 */
interface UseEdgeSwipeOptions {
    /** Disable the hook (e.g. on desktop shell or when drawer already open). */
    disabled?: boolean;
    /** How close to the left edge the gesture must start (CSS px). */
    edgePx?: number;
    /** Fired once when the swipe crosses the trigger threshold. */
    onSwipeOpen: () => void;
    /** Inward distance required before firing (CSS px). */
    triggerPx?: number;
}

// Dragging a scrolled carousel back starts the same way as an edge swipe.
const isInScrolledRow = (target: Element | null) => {
    for (let el = target; el; el = el.parentElement) {
        if (el.scrollLeft > 0) return true;
    }
    return false;
};

export const useEdgeSwipe = ({
    disabled,
    edgePx = 24,
    onSwipeOpen,
    triggerPx = 60,
}: UseEdgeSwipeOptions) => {
    useEffect(() => {
        if (disabled) return;

        let start: null | { x: number; y: number } = null;

        const reset = () => {
            start = null;
        };

        const handleStart = (event: TouchEvent) => {
            reset();
            // A second finger means pinch / two-finger scroll, not a swipe.
            if (event.touches.length > 1) return;
            const { clientX, clientY } = event.touches[0];
            if (clientX > edgePx) return;
            // If a child element (slider thumb, custom drag target)
            // already consumed the touch, don't conflict with it.
            if (event.defaultPrevented) return;
            // Also bail if the touch began on an interactive element
            // near the edge: input, button, [role=slider], etc.
            const target = event.target as Element | null;
            if (target?.closest?.('input, button, [role="slider"], [role="button"]')) return;
            if (isInScrolledRow(target)) return;
            // The drawer would open unseen underneath a modal, menu or sheet.
            if (isDomOverlayOpen() || useBottomSheetStore.getState().dismissStack.length > 0) {
                return;
            }
            start = { x: clientX, y: clientY };
        };

        const handleMove = (event: TouchEvent) => {
            if (!start) return;
            const dx = event.touches[0].clientX - start.x;
            const dy = Math.abs(event.touches[0].clientY - start.y);
            // Reject if the gesture is mostly vertical - that's a scroll,
            // not an edge-swipe. The 1.4x slack keeps small finger drift
            // from killing the gesture early.
            if (dy > Math.abs(dx) * 1.4) {
                reset();
                return;
            }
            if (dx >= triggerPx) {
                reset();
                triggerHaptic('selection');
                onSwipeOpen();
            }
        };

        window.addEventListener('touchstart', handleStart, { passive: true });
        window.addEventListener('touchmove', handleMove, { passive: true });
        window.addEventListener('touchend', reset, { passive: true });
        window.addEventListener('touchcancel', reset, { passive: true });

        return () => {
            window.removeEventListener('touchstart', handleStart);
            window.removeEventListener('touchmove', handleMove);
            window.removeEventListener('touchend', reset);
            window.removeEventListener('touchcancel', reset);
        };
    }, [disabled, edgePx, onSwipeOpen, triggerPx]);
};
