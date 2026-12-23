import { type ComponentType, lazy } from 'react';

/**
 * lazy() with a preload(). When the chunk has arrived before the component first
 * renders, it renders in that same pass instead of showing the Suspense fallback
 * first and re-rendering at low priority.
 */
export const lazyPreloadable = <T extends ComponentType<any>>(
    load: () => Promise<{ default: T }>,
) => {
    let loaded: undefined | { default: T };

    const preload = async () => {
        loaded ??= await load();
        return loaded;
    };

    const Component = lazy(() =>
        // React reads a thenable that resolves synchronously without suspending
        loaded ? ({ then: (resolve) => resolve?.(loaded!) } as Promise<{ default: T }>) : preload(),
    );

    return { Component, preload };
};
