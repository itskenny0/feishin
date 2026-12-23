import { RefObject, useEffect } from 'react';

import { triggerHaptic } from '/@/renderer/hooks/use-haptic';

/**
 * Inverted edge-swipe: when a finger lands inside {@link targetRef} and
 * drags horizontally past {@link triggerPx} (in the configured direction),
 * fires {@link onClose}. Used by the mobile drawer to support
 * swipe-to-close so users have a gesture path alongside backdrop-tap.
 *
 * Touch events only (see use-edge-swipe.ts for why not pointer events). Gesture
 * is rejected if mostly vertical (it would be a scroll inside the drawer body).
 */
interface UseSwipeToCloseOptions {
    /** Direction to detect: 'left' means drag-to-the-left, 'right' means drag-to-the-right. */
    direction?: 'left' | 'right';
    /** Disable the hook entirely. */
    disabled?: boolean;
    /** Fired once when the gesture crosses the threshold. */
    onClose: () => void;
    /** Distance in CSS px required before firing. */
    triggerPx?: number;
}

export const useSwipeToClose = (
    targetRef: RefObject<HTMLElement | null>,
    { direction = 'left', disabled, onClose, triggerPx = 80 }: UseSwipeToCloseOptions,
) => {
    useEffect(() => {
        if (disabled) return;
        const el = targetRef.current;
        if (!el) return;

        let start: null | { x: number; y: number } = null;

        const reset = () => {
            start = null;
        };

        const handleStart = (event: TouchEvent) => {
            reset();
            // A second finger means pinch / two-finger scroll, not a swipe.
            if (event.touches.length > 1) return;
            // Skip if the touch started on a button / link / input / slider
            // - the user is interacting with that element, not closing the
            // drawer.
            const target = event.target as Element | null;
            if (
                target?.closest?.(
                    'input, button, [role="slider"], [role="button"], [role="combobox"], select, textarea',
                )
            ) {
                return;
            }
            start = { x: event.touches[0].clientX, y: event.touches[0].clientY };
        };

        const handleMove = (event: TouchEvent) => {
            if (!start) return;
            const dx = event.touches[0].clientX - start.x;
            const dy = Math.abs(event.touches[0].clientY - start.y);
            const signedDistance = direction === 'left' ? -dx : dx;
            // Reject mostly-vertical gestures (probably a scroll).
            if (dy > Math.abs(dx) * 1.4) {
                reset();
                return;
            }
            if (signedDistance >= triggerPx) {
                reset();
                triggerHaptic('selection');
                onClose();
            }
        };

        el.addEventListener('touchstart', handleStart, { passive: true });
        el.addEventListener('touchmove', handleMove, { passive: true });
        el.addEventListener('touchend', reset, { passive: true });
        el.addEventListener('touchcancel', reset, { passive: true });

        return () => {
            el.removeEventListener('touchstart', handleStart);
            el.removeEventListener('touchmove', handleMove);
            el.removeEventListener('touchend', reset);
            el.removeEventListener('touchcancel', reset);
        };
    }, [direction, disabled, onClose, targetRef, triggerPx]);
};
