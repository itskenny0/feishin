import { renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useNativeScrollPersist } from './use-native-scroll-persist';

import { useScrollStore } from '/@/renderer/store/scroll.store';

// Content that is shorter than the saved offset: 400px of possible scroll.
const makeScrollArea = () => {
    const root = document.createElement('div');
    const viewport = document.createElement('div');
    let top = 0;
    Object.defineProperties(viewport, {
        clientHeight: { value: 100 },
        scrollHeight: { value: 500 },
        scrollTop: { get: () => top, set: (v: number) => (top = Math.min(v, 400)) },
    });
    root.appendChild(viewport);
    return { root, viewport };
};

const render = (root: HTMLDivElement) =>
    renderHook(() => useNativeScrollPersist({ enabled: true, scrollRef: { current: root } }), {
        wrapper: MemoryRouter,
    });

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal(
        'ResizeObserver',
        class {
            disconnect = vi.fn();
            observe = vi.fn();
        },
    );
    // The first entry of a MemoryRouter is a POP with the key "default".
    useScrollStore.getState().setOffset('default', 1000);
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

const changeContent = async (root: HTMLElement) => {
    root.appendChild(document.createElement('span'));
    await Promise.resolve(); // MutationObserver delivery
};

describe('useNativeScrollPersist', () => {
    it('gives up on an unreachable offset instead of jumping on later changes', async () => {
        const { root, viewport } = makeScrollArea();
        render(root);
        vi.advanceTimersByTime(5000);

        viewport.scrollTop = 50;
        await changeContent(root);

        expect(viewport.scrollTop).toBe(50);
    });

    it('stops restoring as soon as the user scrolls', async () => {
        const { root, viewport } = makeScrollArea();
        render(root);

        root.dispatchEvent(new Event('wheel'));
        viewport.scrollTop = 50;
        await changeContent(root);
        vi.advanceTimersByTime(5000);

        expect(viewport.scrollTop).toBe(50);
    });
});
