import { MantineProvider } from '@mantine/core';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BottomSheet } from '/@/renderer/features/jellyfin-remote-target/components/bottom-sheet/bottom-sheet';

let now = 0;

beforeEach(() => {
    now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
});

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

/** Drag down from y=100 in equal steps of `ms`, then lift after `holdMs`. */
const pull = (distance: number, steps: number, ms: number, holdMs = 0) => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    render(
        <MantineProvider>
            <BottomSheet onClose={vi.fn()} opened title="Devices">
                content
            </BottomSheet>
        </MantineProvider>,
    );
    const sheet = screen.getByTestId('bottom-sheet');
    const touch = (y: number) => ({ touches: [{ clientX: 50, clientY: y }] });
    fireEvent.touchStart(sheet, touch(100));
    for (let i = 1; i <= steps; i += 1) {
        now += ms;
        fireEvent.touchMove(sheet, touch(100 + (distance * i) / steps));
    }
    now += holdMs;
    fireEvent.touchEnd(sheet, { touches: [] });
    return info.mock.calls.some(([message]) => message === '[bottom-sheet] dismiss via swipe');
};

describe('BottomSheet swipe to dismiss', () => {
    it('stays open after a short slow pull that lifts while still moving', () => {
        expect(pull(30, 30, 33)).toBe(false);
    });

    it('closes on a short flick', () => {
        expect(pull(60, 4, 16)).toBe(true);
    });

    it('stays open when a fast pull is held still before the lift', () => {
        expect(pull(60, 4, 16, 200)).toBe(false);
    });

    it('closes on a long pull', () => {
        expect(pull(240, 60, 33, 200)).toBe(true);
    });
});
