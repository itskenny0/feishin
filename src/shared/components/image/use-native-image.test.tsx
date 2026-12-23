// Regression test: covers already held in the shared URL memory cache must
// render WITHOUT entering the loading (skeleton) state — a synchronous peek
// adopts the live blob: URL before any async resolve is started.

import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    PENDING_SYNC_URL,
    registerThumbnailDegradedProbe,
    registerThumbnailUrlCache,
    THUMBNAIL_UPGRADED_EVENT,
    useNativeImage,
} from '/@/shared/components/image/use-native-image';

const request = {
    cacheItemId: 'abc',
    cacheKey: 'k',
    cacheSize: 300,
    url: 'https://server.example/Items/abc/Images/Primary?width=300',
    variant: 'itemCard',
};

afterEach(() => {
    registerThumbnailUrlCache(null, null, null);
    registerThumbnailDegradedProbe(null);
    vi.clearAllMocks();
});

describe('useNativeImage — synchronous peek fast path', () => {
    it('adopts a memory-cached shared URL without a loading state or async resolve', async () => {
        const acquire = vi.fn(() => new Promise<string>(() => {})); // never resolves
        const release = vi.fn();
        const peek = vi.fn(() => ({ url: 'blob:shared/abc-itemCard', variant: 'itemCard' }));
        registerThumbnailUrlCache(acquire, release, peek);

        const { result, unmount } = renderHook(() => useNativeImage({ enabled: true, request }));

        // The peek is synchronous: after mount effects the image is LOADED
        // with the shared URL; the async acquire path was never entered.
        expect(result.current.displaySrc).toBe('blob:shared/abc-itemCard');
        expect(result.current.isLoaded).toBe(true);
        expect(result.current.isLoading).toBe(false);
        expect(peek).toHaveBeenCalledWith('abc', 'itemCard', request);
        expect(acquire).not.toHaveBeenCalled();

        // The peeked reference is owned by the hook — unmount releases it
        // (carrying the held URL so a displaced/orphaned entry settles
        // against the right blob).
        await act(async () => {
            unmount();
        });
        expect(release).toHaveBeenCalledWith('abc', 'itemCard', 'blob:shared/abc-itemCard');
    });

    it('falls through to the async acquire when nothing is held in memory', async () => {
        const acquire = vi.fn(async () => 'blob:resolved/abc-itemCard');
        const release = vi.fn();
        const peek = vi.fn(() => undefined);
        registerThumbnailUrlCache(acquire, release, peek);

        const { result } = renderHook(() => useNativeImage({ enabled: true, request }));

        await act(async () => {
            await Promise.resolve();
        });

        expect(peek).toHaveBeenCalled();
        expect(acquire).toHaveBeenCalled();
        expect(result.current.displaySrc).toBe('blob:resolved/abc-itemCard');
    });

    it('releases a CROSS-VARIANT peek by the SERVED sibling variant, not the requested one', async () => {
        // The fullScreen cover is never bulk-swept → exact miss; the peek
        // serves the album's in-memory itemCard sibling. The hook must release
        // by the SERVED variant (itemCard), or it would decrement the wrong
        // shared entry's refcount.
        const acquire = vi.fn(() => new Promise<string>(() => {}));
        const release = vi.fn();
        const peek = vi.fn(() => ({ url: 'blob:shared/abc-itemCard', variant: 'itemCard' }));
        registerThumbnailUrlCache(acquire, release, peek);
        const fsRequest = { ...request, variant: 'fullScreen' };

        const { result, unmount } = renderHook(() =>
            useNativeImage({ enabled: true, request: fsRequest }),
        );

        expect(result.current.displaySrc).toBe('blob:shared/abc-itemCard');
        expect(result.current.isLoaded).toBe(true);
        expect(peek).toHaveBeenCalledWith('abc', 'fullScreen', fsRequest);
        expect(acquire).not.toHaveBeenCalled();

        await act(async () => {
            unmount();
        });
        expect(release).toHaveBeenCalledWith('abc', 'itemCard', 'blob:shared/abc-itemCard');
    });

    it('paints synchronously from the non-acquiring init-probe (no async resolve)', () => {
        // The init-probe seeds displaySrc during render so the <img> mounts
        // already pointing at the cover — no skeleton frame on the first paint.
        const acquire = vi.fn(() => new Promise<string>(() => {}));
        const release = vi.fn();
        const peek = vi.fn(() => ({ url: 'blob:seed/abc-itemCard', variant: 'itemCard' }));
        const initProbe = vi.fn(() => ({ url: 'blob:seed/abc-itemCard', variant: 'itemCard' }));
        registerThumbnailUrlCache(acquire, release, peek, null, initProbe);

        const { result } = renderHook(() => useNativeImage({ enabled: true, request }));

        expect(initProbe).toHaveBeenCalledWith('abc', 'itemCard');
        expect(result.current.displaySrc).toBe('blob:seed/abc-itemCard');
        expect(result.current.isLoaded).toBe(true);
        expect(acquire).not.toHaveBeenCalled();
    });
});

describe('useNativeImage — degraded-cover upgrade', () => {
    it('re-resolves when the exact bucket lands for a DEGRADED adoption', async () => {
        // Adoption was degraded (the cache layer served a stale/undersized
        // substitute); the exact-bucket write later fires the upgrade event
        // and the hook must adopt the fresh blob.
        let degraded = true;
        let acquireResult = 'blob:degraded/abc-itemCard';
        const acquire = vi.fn(async () => acquireResult);
        const release = vi.fn();
        const peek = vi.fn(() => undefined);
        registerThumbnailUrlCache(acquire, release, peek);
        registerThumbnailDegradedProbe(() => degraded);

        const { result } = renderHook(() => useNativeImage({ enabled: true, request }));
        await act(async () => {
            await Promise.resolve();
        });
        expect(result.current.displaySrc).toBe('blob:degraded/abc-itemCard');

        // The exact bucket lands: the cache layer cleared the degraded flag,
        // invalidated the shared entry, and announced the upgrade.
        degraded = false;
        acquireResult = 'blob:fresh/abc-itemCard';
        await act(async () => {
            window.dispatchEvent(
                new CustomEvent(THUMBNAIL_UPGRADED_EVENT, {
                    detail: { itemId: 'abc', variant: 'itemCard' },
                }),
            );
            await Promise.resolve();
        });

        expect(result.current.displaySrc).toBe('blob:fresh/abc-itemCard');
        // The degraded reference was settled (release carried ITS url).
        expect(release).toHaveBeenCalledWith('abc', 'itemCard', 'blob:degraded/abc-itemCard');
    });

    it('re-resolves a waiting cover on an upgrade event without a detail (cache DB opened)', async () => {
        const acquire = vi.fn(async () => PENDING_SYNC_URL);
        registerThumbnailUrlCache(acquire, vi.fn(), () => undefined);

        const { result } = renderHook(() => useNativeImage({ enabled: true, request }));
        await act(async () => {
            await Promise.resolve();
        });
        expect(result.current.isNotCached).toBe(true);

        acquire.mockResolvedValue('blob:cached/abc-itemCard');
        await act(async () => {
            window.dispatchEvent(new Event(THUMBNAIL_UPGRADED_EVENT));
            await Promise.resolve();
        });
        expect(result.current.displaySrc).toBe('blob:cached/abc-itemCard');
    });

    it('ignores upgrade events for other items and for non-degraded adoptions', async () => {
        const acquire = vi.fn(async () => 'blob:resolved/abc-itemCard');
        const release = vi.fn();
        registerThumbnailUrlCache(acquire, release, () => undefined);
        registerThumbnailDegradedProbe(() => false); // adoption was NOT degraded

        const { result } = renderHook(() => useNativeImage({ enabled: true, request }));
        await act(async () => {
            await Promise.resolve();
        });
        expect(acquire).toHaveBeenCalledTimes(1);

        await act(async () => {
            window.dispatchEvent(
                new CustomEvent(THUMBNAIL_UPGRADED_EVENT, {
                    detail: { itemId: 'abc', variant: 'itemCard' },
                }),
            );
            window.dispatchEvent(
                new CustomEvent(THUMBNAIL_UPGRADED_EVENT, {
                    detail: { itemId: 'other', variant: 'itemCard' },
                }),
            );
            await Promise.resolve();
        });

        // No re-resolve: still exactly one acquire, same URL displayed.
        expect(acquire).toHaveBeenCalledTimes(1);
        expect(result.current.displaySrc).toBe('blob:resolved/abc-itemCard');
    });
});

describe('useNativeImage - original-size requests', () => {
    it('uses the cache when cacheSize is 0', async () => {
        const acquire = vi.fn(async () => 'blob:cached/abc-fullScreen');
        registerThumbnailUrlCache(acquire, vi.fn(), () => undefined);
        globalThis.fetch = vi.fn() as unknown as typeof fetch;

        const { result } = renderHook(() =>
            useNativeImage({
                enabled: true,
                request: { ...request, cacheSize: 0, variant: 'fullScreen' },
            }),
        );
        await act(async () => {
            await Promise.resolve();
        });

        expect(result.current.displaySrc).toBe('blob:cached/abc-fullScreen');
        expect(globalThis.fetch).not.toHaveBeenCalled();
    });
});

describe('useNativeImage — late shared-cache result adoption', () => {
    it('adopts a resolver result that arrives after the 5s cap when nothing else displayed', async () => {
        vi.useFakeTimers();
        let resolveAcquire: (v: string) => void = () => {};
        const acquire = vi.fn(() => new Promise<string>((r) => (resolveAcquire = r)));
        const release = vi.fn();
        registerThumbnailUrlCache(acquire, release, () => undefined);

        // The raw-URL fallback fetch hangs forever (slow server).
        globalThis.fetch = vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;

        const { result } = renderHook(() => useNativeImage({ enabled: true, request }));

        // 5s cap fires — hook falls through to the (hanging) raw fetch.
        await act(async () => {
            await vi.advanceTimersByTimeAsync(5_100);
        });
        expect(result.current.displaySrc).toBeUndefined();

        // The slow resolver result finally lands — it must be ADOPTED (the
        // old behavior released it, leaving the surface on the placeholder
        // forever while the raw fetch hung).
        await act(async () => {
            resolveAcquire('blob:late/abc-itemCard');
            await vi.advanceTimersByTimeAsync(0);
        });

        expect(result.current.displaySrc).toBe('blob:late/abc-itemCard');
        expect(release).not.toHaveBeenCalled();
        vi.useRealTimers();
    });

    it('adopts a late file-backed (non-blob) cover too', async () => {
        vi.useFakeTimers();
        let resolveAcquire: (v: string) => void = () => {};
        const acquire = vi.fn(() => new Promise<string>((r) => (resolveAcquire = r)));
        registerThumbnailUrlCache(acquire, vi.fn(), () => undefined);

        const { result } = renderHook(() => useNativeImage({ enabled: true, request }));
        await act(async () => {
            await vi.advanceTimersByTimeAsync(5_100);
        });
        expect(result.current.displaySrc).toBeUndefined();

        await act(async () => {
            resolveAcquire('http://localhost/_capacitor_file_/covers/abc-itemCard.webp');
            await vi.advanceTimersByTimeAsync(0);
        });

        expect(result.current.displaySrc).toBe(
            'http://localhost/_capacitor_file_/covers/abc-itemCard.webp',
        );
        vi.useRealTimers();
    });
});
