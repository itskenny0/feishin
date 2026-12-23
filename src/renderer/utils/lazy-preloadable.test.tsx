// @vitest-environment jsdom

import { render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { describe, expect, it } from 'vitest';

import { lazyPreloadable } from './lazy-preloadable';

const Page = () => <p>page</p>;

describe('lazyPreloadable', () => {
    it('renders a preloaded component at once, without the fallback', async () => {
        const { Component, preload } = lazyPreloadable(async () => ({ default: Page }));
        await preload();
        render(
            <Suspense fallback="loading">
                <Component />
            </Suspense>,
        );
        expect(screen.queryByText('page')).not.toBeNull();
    });

    it('loads on demand when it was not preloaded', async () => {
        const { Component } = lazyPreloadable(async () => ({ default: Page }));
        render(
            <Suspense fallback="loading">
                <Component />
            </Suspense>,
        );
        expect(await screen.findByText('page')).toBeTruthy();
    });
});
