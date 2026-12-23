import { useLayoutEffect, useState } from 'react';

const ROW_STEP = 10;

/**
 * Detail pages grow the table to its full height inside the page scroll, so the
 * grid sees every row as visible and mounts them all. This tracks which rows are
 * within one viewport of the screen; the cells of all other rows stay empty.
 */
export const usePageRowWindow = ({
    containerRef,
    enabled,
    getRowHeight,
    rowCount,
}: {
    containerRef: React.RefObject<HTMLDivElement | null>;
    enabled: boolean;
    getRowHeight: (index: number) => number;
    rowCount: number;
}) => {
    const [store] = useState(createRowWindowStore);

    useLayoutEffect(() => {
        if (!enabled) return;

        let rafId: null | number = null;

        const update = () => {
            rafId = null;
            const container = containerRef.current;
            if (!container) return;

            const top = -container.getBoundingClientRect().top - window.innerHeight;
            const bottom = top + 3 * window.innerHeight;
            let start = 0;
            let offset = 0;
            while (start < rowCount && offset + getRowHeight(start) < top) {
                offset += getRowHeight(start++);
            }
            let stop = start;
            while (stop < rowCount && offset < bottom) offset += getRowHeight(stop++);

            // Move in steps, so that not every scrolled row notifies every cell.
            store.set(
                Math.floor(start / ROW_STEP) * ROW_STEP,
                Math.ceil(stop / ROW_STEP) * ROW_STEP,
            );
        };

        const scheduleUpdate = () => {
            rafId ??= requestAnimationFrame(update);
        };

        update();
        window.addEventListener('resize', scheduleUpdate, { passive: true });
        window.addEventListener('scroll', scheduleUpdate, { capture: true, passive: true });

        return () => {
            if (rafId !== null) cancelAnimationFrame(rafId);
            window.removeEventListener('resize', scheduleUpdate);
            window.removeEventListener('scroll', scheduleUpdate, true);
        };
    }, [containerRef, enabled, getRowHeight, rowCount, store]);

    return store;
};

export type RowWindowStore = ReturnType<typeof createRowWindowStore>;

const createRowWindowStore = () => {
    // Rows [start, stop) are mounted. Nothing is measured before the first layout.
    let start = 0;
    let stop = 0;
    const listeners = new Set<() => void>();

    return {
        // Row 0 is always mounted: the sticky header renders the same header cells.
        contains: (rowIndex: number) => rowIndex === 0 || (rowIndex >= start && rowIndex < stop),
        set: (nextStart: number, nextStop: number) => {
            if (nextStart === start && nextStop === stop) return;
            start = nextStart;
            stop = nextStop;
            listeners.forEach((listener) => listener());
        },
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
};
