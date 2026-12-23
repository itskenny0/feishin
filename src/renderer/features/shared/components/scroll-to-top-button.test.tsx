import { MantineProvider } from '@mantine/core';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { Link, MemoryRouter, useSearchParams } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import { ScrollToTopButton } from './scroll-to-top-button';

const Page = () => {
    const ref = useRef<HTMLDivElement>(null);
    const [params] = useSearchParams();
    return (
        <>
            <div ref={ref}>
                <div data-testid="list" key={params.get('type')} />
                <div data-testid="carousel" />
            </div>
            <ScrollToTopButton targetRef={ref} />
            <Link to="/other">other</Link>
            <Link to="?type=artist">artists</Link>
        </>
    );
};

const scroll = (testId: string, scrollTop: number) => {
    const element = screen.getByTestId(testId);
    element.scrollTop = scrollTop;
    fireEvent.scroll(element);
};

const button = () => screen.queryByRole('button', { name: /scroll/i });

// jsdom has no layout, so the resize of a removed element is delivered by hand.
let resize = () => {};
vi.stubGlobal(
    'ResizeObserver',
    class {
        disconnect = vi.fn();
        observe = vi.fn();
        constructor(callback: () => void) {
            resize = callback;
        }
    },
);

describe('ScrollToTopButton', () => {
    it('follows the scrolled list, ignores carousels and resets on navigation', () => {
        render(
            <MantineProvider>
                <MemoryRouter>
                    <Page />
                </MemoryRouter>
            </MantineProvider>,
        );

        scroll('list', 500);
        expect(button()).toBeTruthy();

        scroll('carousel', 0);
        expect(button()).toBeTruthy();

        scroll('list', 100);
        expect(button()).toBeNull();

        scroll('list', 500);
        fireEvent.click(screen.getByText('artists'));
        act(() => resize());
        expect(button()).toBeNull();

        scroll('list', 500);
        fireEvent.click(screen.getByText('other'));
        expect(button()).toBeNull();
    });
});
