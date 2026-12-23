import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    drop: vi.fn(),
    prepare: vi.fn(),
    resolve: vi.fn(),
    rows: [
        { ItemId: 'ar', Size: 300, Variant: 'header' },
        { ItemId: 'ar', Size: 80, Variant: 'table' },
    ],
}));

vi.mock('/@/renderer/api', () => ({
    api: {
        controller: {
            getImageRequest: ({ query }: { query: { size: number } }) => ({
                cacheKey: 'k',
                url: `http://server/Items/ar/Images/Primary?size=${query.size}`,
            }),
        },
    },
}));
vi.mock('/@/renderer/cache', () => ({ prepareExplicitRefresh: mocks.prepare }));
vi.mock('/@/renderer/cache/db', () => ({
    getActiveCacheDb: () => ({
        thumbnails: {
            where: () => ({ equals: () => ({ toArray: async () => mocks.rows }) }),
        },
    }),
}));
vi.mock('/@/renderer/cache/images', () => ({
    dropThumbnail: mocks.drop,
    resolveThumbnailWithBytes: mocks.resolve,
}));
vi.mock('/@/renderer/store/auth.store', () => ({
    useAuthStore: { getState: () => ({ currentServer: { id: 'server-1' } }) },
}));

import { refreshArtistImage } from '/@/renderer/features/artists/mutations/refresh-artist-image';
import {
    registerThumbnailUrlCache,
    useNativeImage,
} from '/@/shared/components/image/use-native-image';

describe('refreshArtistImage', () => {
    it('repaints a cover that is already on screen', async () => {
        let picture = 'blob:old';
        registerThumbnailUrlCache(async () => picture, vi.fn());
        const request = {
            cacheItemId: 'ar',
            cacheKey: 'k',
            cacheSize: 300,
            url: 'u',
            variant: 'header',
        };
        const { result } = renderHook(() => useNativeImage({ enabled: true, request }));
        await waitFor(() => expect(result.current.displaySrc).toBe('blob:old'));

        mocks.resolve.mockImplementation(async () => {
            picture = 'blob:new';
            return { bytes: 1 };
        });
        refreshArtistImage('server-1', 'ar');

        await waitFor(() => expect(result.current.displaySrc).toBe('blob:new'));
    });

    it('drops the cached covers and refetches each size past the HTTP cache', async () => {
        mocks.drop.mockClear();
        mocks.resolve.mockReset().mockImplementation(async () => {
            // Sizes that are still cached would stand in for the one being fetched.
            expect(mocks.drop.mock.calls.map(([, row]) => row)).toEqual(mocks.rows);
            return { bytes: 0 };
        });
        refreshArtistImage('server-1', 'ar');

        await vi.waitFor(() => expect(mocks.resolve).toHaveBeenCalledTimes(2));
        expect(mocks.prepare).toHaveBeenCalledWith('albumArtists');
        const [, variant, request, options] = mocks.resolve.mock.calls[0];
        expect(variant).toBe('header');
        expect(request.url).toMatch(/size=300&_=\d+$/);
        expect(options).toEqual({ targetPx: 300 });
    });
});
