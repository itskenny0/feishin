import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { usePageRowWindow } from '/@/renderer/components/item-list/item-table-list/hooks/use-page-row-window';

const getRowHeight = () => 50;

afterEach(() => vi.unstubAllGlobals());

describe('usePageRowWindow', () => {
    it('follows the page scroll with one viewport of overscan', async () => {
        vi.stubGlobal('innerHeight', 500);
        const container = document.createElement('div');
        let top = 200;
        container.getBoundingClientRect = () => ({ top }) as DOMRect;
        const containerRef = { current: container };

        const { result } = renderHook(() =>
            usePageRowWindow({ containerRef, enabled: true, getRowHeight, rowCount: 400 }),
        );
        const mounted = () =>
            Array.from({ length: 400 }, (_, i) => i).filter((i) => result.current.contains(i));

        // The table starts 200px down the page: rows 0-5 are on screen.
        expect(mounted()[0]).toBe(0);
        expect(mounted().length).toBeLessThanOrEqual(20);

        // Rows 200-209 on screen.
        top = -10_000;
        await act(async () => {
            window.dispatchEvent(new Event('scroll'));
            await new Promise((resolve) => requestAnimationFrame(resolve));
        });
        expect(result.current.contains(195)).toBe(true);
        expect(result.current.contains(215)).toBe(true);
        expect(result.current.contains(0)).toBe(true);
        expect(mounted().length).toBeLessThanOrEqual(51);
    });

    it('finds the rows on screen when some rows are taller than the rest', () => {
        vi.stubGlobal('innerHeight', 500);
        const container = document.createElement('div');
        // Pairs of 50px + 150px, like two-track discs with an album cover: 200px each.
        container.getBoundingClientRect = () => ({ top: -10_000 }) as DOMRect;

        const { result } = renderHook(() =>
            usePageRowWindow({
                containerRef: { current: container },
                enabled: true,
                getRowHeight: (index) => (index % 2 ? 150 : 50),
                rowCount: 400,
            }),
        );

        // 50 pairs above the screen: rows 100-104 are on it.
        expect(result.current.contains(100)).toBe(true);
        expect(result.current.contains(104)).toBe(true);
        expect(result.current.contains(200)).toBe(false);
    });
});
