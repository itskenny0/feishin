// In-flight dedup in the thumbnail resolver:
//  - A display resolve served from the fs fast path (a file-backed cover, the
//    Android default) must release its dedup entry. It used to return before
//    the try/finally that deletes it, so the entry stuck for the session and
//    every later sweep / background regenerate for that cover joined the
//    settled display task instead of fetching - a stale fs cover never
//    refreshed.
//  - A fetching caller (the sweep) must never join a cache-only display task,
//    which skips the fetch and settles with zero bytes.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
    const store = new Map<string, any>();
    const keyOf = (key: unknown): string => JSON.stringify(key);
    const thumbnails = {
        bulkGet: vi.fn(async (keys: unknown[]) => keys.map((key) => store.get(keyOf(key)))),
        get: vi.fn(async (key: unknown) => store.get(keyOf(key))),
        put: vi.fn(async (row: any) => {
            store.set(keyOf([row.ItemId, row.Variant]), row);
        }),
        update: vi.fn(async () => 1),
        where: vi.fn((index: string) => ({
            equals: (value: unknown) => ({
                toArray: async () => [...store.values()].filter((row: any) => row[index] === value),
            }),
        })),
    };
    const db = {
        thumbnails,
        transaction: vi.fn(async (...args: unknown[]) =>
            (args[args.length - 1] as () => unknown)(),
        ),
    };
    const cfg = {
        format: 'webp' as const,
        mode: 'download' as const,
        quality: 82,
        variants: {
            fullScreen: { enabled: true, px: 1080 },
            header: { enabled: false, px: 300 },
            itemCard: { enabled: true, px: 300 },
            sidebar: { enabled: true, px: 400 },
            table: { enabled: true, px: 80 },
        },
    };
    return { cfg, db, store, storeRef: undefined as unknown };
});

vi.mock('/@/renderer/cache/db', () => ({
    awaitActiveCacheDb: async () => mocks.db,
    getActiveCacheDb: () => mocks.db,
}));
vi.mock('/@/renderer/cache/stats', () => ({ recordStat: vi.fn() }));
vi.mock('/@/renderer/cache/backends/active-backend', () => ({
    backendForRef: () => ({
        load: async () => new Blob([new Uint8Array(64)]),
        resolveUrl: (ref: { path: string }) => `file://${ref.path}`,
    }),
    getActiveBackend: () => ({
        id: 'idb',
        store: async (_ns: string, _key: string, blob: Blob) =>
            mocks.storeRef ?? { blob, kind: 'idb' },
    }),
}));
vi.mock('/@/shared/components/image/use-native-image', () => ({
    NO_ARTWORK_URL: 'feishin://no-artwork',
    PENDING_SYNC_URL: 'feishin://pending-sync',
    registerThumbnailDegradedProbe: vi.fn(),
    registerThumbnailUrlCache: vi.fn(),
}));
vi.mock('/@/renderer/store/settings.store', () => ({
    DEFAULT_IMAGE_VARIANTS: mocks.cfg,
    useSettingsStore: {
        getState: () => ({ localCache: { enabled: true, imageVariants: mocks.cfg } }),
    },
}));

import {
    clearThumbnailFileUrls,
    imageVariantsInternals,
    peekBestSharedThumbnailUrl,
    preloadThumbnailUrls,
    probeBestSharedThumbnailUrl,
    putThumbnail,
    resetThumbnailSession,
    resolveThumbnail,
    resolveThumbnailWithBytes,
    THUMBNAIL_UPGRADED_EVENT,
} from '/@/renderer/cache/images';

const RAW_URL = 'https://server.example/Items/abc/Images/Primary?width=80&height=80';

beforeEach(() => {
    vi.clearAllMocks();
    mocks.store.clear();
    globalThis.fetch = vi.fn(async () => ({
        blob: async () => new Blob([new Uint8Array(64)]),
        headers: { get: () => 'image/webp' },
        ok: true,
        status: 200,
    })) as unknown as typeof fetch;
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:mock/1');
});

const fsRow = (itemId: string, variant: string, extra?: Record<string, unknown>): void => {
    mocks.store.set(JSON.stringify([itemId, variant]), {
        Backend: 'capacitor-fs',
        ByteSize: 64,
        ItemId: itemId,
        LastUsed: Date.now(),
        Path: `/covers/${itemId}-${variant}`,
        Size: 80,
        Variant: variant,
        ...extra,
    });
};

describe('file-backed covers in memory', () => {
    beforeEach(() => clearThumbnailFileUrls());

    it('paint synchronously after a page preload, until the files are cleared', async () => {
        fsRow('a', 'table');
        fsRow('b', 'table', { __cfgHash: 'stale-config' });
        await preloadThumbnailUrls(['a', 'b'], 'table');

        expect(probeBestSharedThumbnailUrl('a', 'table')?.url).toBe('file:///covers/a-table');
        // A stale row must take the async path, which regenerates it.
        expect(probeBestSharedThumbnailUrl('b', 'table')).toBeUndefined();

        clearThumbnailFileUrls();
        expect(probeBestSharedThumbnailUrl('a', 'table')).toBeUndefined();
    });

    it('are never served for another size, so a header does not get the list cover', async () => {
        fsRow('c', 'table');
        fsRow('c', 'itemCard', { Size: 300 });
        await resolveThumbnail('c', 'table', RAW_URL);
        expect(probeBestSharedThumbnailUrl('c', 'table')?.variant).toBe('table');

        // `header` is fallback-only: nothing would ever upgrade a small cover.
        expect(probeBestSharedThumbnailUrl('c', 'header')).toBeUndefined();
        expect(peekBestSharedThumbnailUrl('c', 'header', RAW_URL)).toBeUndefined();
        expect(await resolveThumbnail('c', 'header', RAW_URL)).toBe('file:///covers/c-itemCard');
        // The substitute is not remembered under the requested size either.
        expect(probeBestSharedThumbnailUrl('c', 'header')).toBeUndefined();
    });

    it('get a new URL when the file is rewritten, or the WebView keeps the old picture', async () => {
        fsRow('d', 'table');
        expect(await resolveThumbnail('d', 'table', RAW_URL)).toBe('file:///covers/d-table');

        mocks.storeRef = { kind: 'fs', path: '/covers/d-table', volumeId: 'V' };
        const row = mocks.store.get(JSON.stringify(['d', 'table']));
        await putThumbnail(mocks.db as never, row, new Blob(['new']));
        mocks.storeRef = undefined;

        expect(await resolveThumbnail('d', 'table', RAW_URL)).toBe('file:///covers/d-table?v=1');
        expect(probeBestSharedThumbnailUrl('d', 'table')?.url).toBe('file:///covers/d-table?v=1');
    });
});

describe('background generate', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        resetThumbnailSession();
    });
    afterEach(() => vi.useRealTimers());

    it('runs at most three fetches at once and drops the queue on a server switch', async () => {
        const pending: (() => void)[] = [];
        globalThis.fetch = vi.fn(
            () => new Promise((_, reject) => pending.push(() => reject(new Error('down')))),
        ) as unknown as typeof fetch;
        for (let i = 0; i < 10; i += 1) {
            imageVariantsInternals.scheduleVariantGenerate(`g${i}`, 'table', RAW_URL);
        }
        await vi.advanceTimersByTimeAsync(1_000);
        expect(globalThis.fetch).toHaveBeenCalledTimes(3);

        pending.shift()!();
        await vi.advanceTimersByTimeAsync(0);
        expect(globalThis.fetch).toHaveBeenCalledTimes(4);

        resetThumbnailSession();
        while (pending.length > 0) {
            pending.shift()!();
            await vi.advanceTimersByTimeAsync(0);
        }
        expect(globalThis.fetch).toHaveBeenCalledTimes(4);
    });

    it('hands over an exact cover that was cached all along without fetching', async () => {
        const Blob = new globalThis.Blob([new Uint8Array(64)]);
        fsRow('d', 'table', { Backend: 'idb', Blob, Path: undefined });
        await preloadThumbnailUrls(['d'], 'table');
        fsRow('d', 'itemCard', { Backend: 'idb', Blob, Path: undefined, Size: 300 });
        const upgraded = vi.fn();
        window.addEventListener(THUMBNAIL_UPGRADED_EVENT, upgraded);

        // Only the small sibling is in memory, so it is served first.
        expect(peekBestSharedThumbnailUrl('d', 'itemCard', RAW_URL)?.variant).toBe('table');
        await vi.advanceTimersByTimeAsync(1_000);

        window.removeEventListener(THUMBNAIL_UPGRADED_EVENT, upgraded);
        expect(upgraded).toHaveBeenCalledTimes(1);
        expect(globalThis.fetch).not.toHaveBeenCalled();
    });
});

describe('resolveThumbnail in-flight dedup', () => {
    it('releases the in-flight entry so the stale-cover regenerate still fetches', async () => {
        const regenerate = vi
            .spyOn(imageVariantsInternals, 'scheduleVariantGenerate')
            .mockImplementation(() => undefined);
        // A cover written under an older variant config (stale hash).
        mocks.store.set(JSON.stringify(['abc', 'table']), {
            __cachedAt: 0,
            __cfgHash: 'stale-config',
            Backend: 'capacitor-fs',
            ByteSize: 64,
            ItemId: 'abc',
            LastUsed: Date.now(),
            Path: '/covers/abc-table',
            Size: 80,
            Variant: 'table',
        });

        // Display: paints the stale file now and schedules the regenerate.
        expect(await resolveThumbnail('abc', 'table', RAW_URL)).toBe('file:///covers/abc-table');
        expect(regenerate).toHaveBeenCalledTimes(1);

        // The scheduled regenerate re-enters with `_skipBlobUrl` and must fetch.
        await resolveThumbnail('abc', 'table', RAW_URL, { _skipBlobUrl: true });
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });

    it('a sweep fetch never joins a display resolve that skips the fetch', async () => {
        // Nothing cached: the display resolve is cache-only (placeholder, no
        // fetch). A sweep for the same cover landing while it is in flight must
        // still fetch instead of inheriting its zero-byte result.
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        mocks.db.thumbnails.get.mockImplementationOnce(async (key: unknown) => {
            await gate;
            return mocks.store.get(JSON.stringify(key));
        });
        const display = resolveThumbnail('new', 'table', RAW_URL);
        await vi.waitFor(() => expect(mocks.db.thumbnails.get).toHaveBeenCalled());
        const sweep = resolveThumbnailWithBytes('new', 'table', RAW_URL, { targetPx: 80 });
        release();
        const swept = await sweep;
        await display;
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        expect(swept.bytes).toBeGreaterThan(0);
    });
});
