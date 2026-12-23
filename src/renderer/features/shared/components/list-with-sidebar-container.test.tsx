import { MantineProvider } from '@mantine/core';
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ListWithSidebarContainer } from './list-with-sidebar-container';

describe('ListWithSidebarContainer', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('mounts the sidebar content only while the column takes up space', async () => {
        let resize: (width: number) => void = () => {};
        vi.stubGlobal(
            'ResizeObserver',
            class {
                disconnect = vi.fn();
                observe = vi.fn();
                unobserve = vi.fn();
                constructor(callback: ResizeObserverCallback) {
                    resize = (width) =>
                        callback(
                            [
                                {
                                    borderBoxSize: [{ blockSize: 600, inlineSize: width }],
                                    contentRect: {},
                                } as unknown as ResizeObserverEntry,
                            ],
                            this as unknown as ResizeObserver,
                        );
                }
            },
        );
        const frame = () => act(() => new Promise((done) => requestAnimationFrame(done)));

        render(
            <MantineProvider>
                <ListWithSidebarContainer>
                    <ListWithSidebarContainer.SidebarPortal>
                        <div>filters</div>
                    </ListWithSidebarContainer.SidebarPortal>
                </ListWithSidebarContainer>
            </MantineProvider>,
        );

        expect(screen.queryByText('filters')).toBeNull();

        act(() => resize(300));
        await frame();
        expect(screen.getByText('filters')).toBeTruthy();

        act(() => resize(0));
        await frame();
        expect(screen.queryByText('filters')).toBeNull();
    });
});
