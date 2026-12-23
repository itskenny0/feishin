import { useCallback, useRef } from 'react';

const MOVE_TOLERANCE_PX = 10;

interface UseLongPressOptions<T extends HTMLElement = HTMLElement> {
    delay?: number;
    onClick?: (event: React.MouseEvent<T> | React.TouchEvent<T>) => void;
    onFinish?: (event: null | React.MouseEvent<T> | React.TouchEvent<T>) => void;
    onLongPress?: (event: React.MouseEvent<T> | React.TouchEvent<T>) => void;
    onStart?: (event: React.MouseEvent<T> | React.TouchEvent<T>) => void;
}

interface UseLongPressReturn {
    onClick: (event: React.MouseEvent) => void;
    onMouseDown: (event: React.MouseEvent) => void;
    onMouseLeave: (event: React.MouseEvent) => void;
    onMouseUp: (event: React.MouseEvent) => void;
    onTouchCancel: (event: React.TouchEvent) => void;
    onTouchEnd: (event: React.TouchEvent) => void;
    onTouchMove: (event: React.TouchEvent) => void;
    onTouchStart: (event: React.TouchEvent) => void;
}

export const useLongPress = <T extends HTMLElement = HTMLElement>({
    delay = 500,
    onClick,
    onFinish,
    onLongPress,
    onStart,
}: UseLongPressOptions<T>): UseLongPressReturn => {
    const timeoutRef = useRef<NodeJS.Timeout | null>(null);
    const targetRef = useRef<EventTarget | null>(null);
    const longPressTriggeredRef = useRef(false);
    const eventRef = useRef<null | React.MouseEvent<T> | React.TouchEvent<T>>(null);
    const touchStartRef = useRef({ x: 0, y: 0 });

    const start = useCallback(
        (event: React.MouseEvent<T> | React.TouchEvent<T>) => {
            longPressTriggeredRef.current = false;
            targetRef.current = event.target;
            eventRef.current = event;

            onStart?.(event);

            timeoutRef.current = setTimeout(() => {
                longPressTriggeredRef.current = true;
                if (eventRef.current) {
                    onLongPress?.(eventRef.current);
                }
            }, delay);
        },
        [onLongPress, onStart, delay],
    );

    const clear = useCallback(() => {
        if (timeoutRef.current) {
            clearTimeout(timeoutRef.current);
            timeoutRef.current = null;
        }
    }, []);

    const handleMouseDown = useCallback(
        (event: React.MouseEvent) => {
            if (event.button !== 0) {
                return;
            }
            event.preventDefault();
            start(event as React.MouseEvent<T>);
        },
        [start],
    );

    const handleMouseUp = useCallback(() => {
        const event = eventRef.current;
        clear();
        if (!longPressTriggeredRef.current && onClick && event) {
            onClick(event);
        }
        onFinish?.(event || null);
        longPressTriggeredRef.current = false;
        eventRef.current = null;
    }, [clear, onClick, onFinish]);

    const handleMouseLeave = useCallback(() => {
        const event = eventRef.current;
        clear();
        onFinish?.(event || null);
        longPressTriggeredRef.current = false;
        eventRef.current = null;
    }, [clear, onFinish]);

    const handleTouchStart = useCallback(
        (event: React.TouchEvent) => {
            const { clientX, clientY } = event.touches[0];
            touchStartRef.current = { x: clientX, y: clientY };
            start(event as React.TouchEvent<T>);
        },
        [start],
    );

    const handleTouchEnd = useCallback(
        (touchEvent: React.TouchEvent) => {
            // Suppress the mousedown/mouseup/click the browser emulates for this
            // touch: they would run onClick a second time.
            if (touchEvent.cancelable) touchEvent.preventDefault();

            const event = eventRef.current;
            // Already cancelled by a scroll.
            if (!event) return;
            clear();
            if (!longPressTriggeredRef.current) {
                onClick?.(event);
            }
            onFinish?.(event);
            longPressTriggeredRef.current = false;
            eventRef.current = null;
        },
        [clear, onClick, onFinish],
    );

    // Keyboard and assistive-tech activation only dispatch a click (detail 0),
    // never mousedown/mouseup or touch events, so it would otherwise do nothing.
    // Pointer clicks (detail >= 1) already fired through mouseup/touchend.
    const handleClick = useCallback(
        (event: React.MouseEvent) => {
            if (event.detail === 0) {
                onClick?.(event as React.MouseEvent<T>);
            }
        },
        [onClick],
    );

    const handleTouchCancel = useCallback(() => {
        const event = eventRef.current;
        clear();
        onFinish?.(event || null);
        longPressTriggeredRef.current = false;
        eventRef.current = null;
    }, [clear, onFinish]);

    // A scroll that starts on the button still ends with a touchend.
    const handleTouchMove = useCallback(
        (event: React.TouchEvent) => {
            if (!eventRef.current) return;
            const { clientX, clientY } = event.touches[0];
            if (
                Math.abs(clientX - touchStartRef.current.x) > MOVE_TOLERANCE_PX ||
                Math.abs(clientY - touchStartRef.current.y) > MOVE_TOLERANCE_PX
            ) {
                handleTouchCancel();
            }
        },
        [handleTouchCancel],
    );

    return {
        onClick: handleClick,
        onMouseDown: handleMouseDown,
        onMouseLeave: handleMouseLeave,
        onMouseUp: handleMouseUp,
        onTouchCancel: handleTouchCancel,
        onTouchEnd: handleTouchEnd,
        onTouchMove: handleTouchMove,
        onTouchStart: handleTouchStart,
    };
};
