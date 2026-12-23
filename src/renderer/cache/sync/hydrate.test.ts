import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
    const state = {
        db: {} as object | undefined,
        failing: '',
        firstSyncComplete: {} as Record<string, unknown>,
        order: [] as string[],
        sweep: (entity: string) => async () => {
            state.order.push(entity);
            const { useCacheStore } = await import('../store');
            const { setHydrationState, setSweep } = useCacheStore.getState().actions;
            // A sweep that gives up after a write error leaves its progress behind.
            if (entity === state.failing) setSweep({ entity, progress: {} } as never);
            else setHydrationState(entity as never, 'full');
        },
    };
    return state;
});

vi.mock('../db', () => ({ getActiveCacheDbFor: () => mocks.db }));
vi.mock('/@/renderer/store', () => ({
    useAuthStore: { getState: () => ({ currentServer: { id: 'srv' } }) },
    useSettingsStore: {
        getState: () => ({
            localCache: { enabled: true, firstSyncComplete: mocks.firstSyncComplete },
        }),
    },
}));
vi.mock('./heartbeat', () => ({ startSyncHeartbeat: vi.fn(), stopSyncHeartbeat: vi.fn() }));

vi.mock('./albums', () => ({ runAlbumsSweep: mocks.sweep('albums') }));
vi.mock('./artists', () => ({ runArtistsSweep: mocks.sweep('artists') }));
vi.mock('./favorites', () => ({ runFavoritesSweep: mocks.sweep('favorites') }));
vi.mock('./genres', () => ({ runGenresSweep: mocks.sweep('genres') }));
vi.mock('./lyrics', () => ({ runLyricsSweep: mocks.sweep('lyrics') }));
vi.mock('./playlists', () => ({
    runPlaylistSongsSweep: vi.fn(),
    runPlaylistsSweep: mocks.sweep('playlists'),
}));
vi.mock('./songs', () => ({ runSongsSweep: mocks.sweep('songs') }));
vi.mock('./thumbnails', () => ({ runThumbnailsSweep: mocks.sweep('thumbnails') }));

import { useCacheStore } from '../store';
import { cancelHydration, hydrate, isHydrationPausedByUser } from './hydrate';

const SERVER = { id: 'srv', type: 'jellyfin' } as never;

beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mocks.db = {};
    mocks.failing = '';
    mocks.firstSyncComplete = {};
    mocks.order = [];
    useCacheStore.setState((s) => ({ ...s, hydrationStates: {}, sweep: undefined }) as never);
});

describe('hydrate', () => {
    it('returns to the waiting first-sync gate before the covers when an entity failed', async () => {
        mocks.failing = 'songs';
        await hydrate(SERVER, 'full');
        expect(mocks.order).toContain('songs');
        expect(mocks.order).not.toContain('thumbnails');
    });

    it('syncs the covers once everything the gate waits for is there', async () => {
        await hydrate(SERVER, 'full');
        expect(mocks.order.at(-1)).toBe('thumbnails');
    });

    it('still syncs the covers after the gate was released', async () => {
        mocks.failing = 'songs';
        mocks.firstSyncComplete = { srv: { at: 1, partial: true } };
        await hydrate(SERVER, 'full');
        expect(mocks.order).toContain('thumbnails');
    });

    it('leaves no progress behind when a sweep gave up', async () => {
        mocks.failing = 'songs';
        await hydrate(SERVER, 'full');
        expect(useCacheStore.getState().sweep).toBeUndefined();
    });

    it('does nothing while the DB of the server is not open', async () => {
        mocks.db = undefined;
        await hydrate(SERVER, 'full');
        expect(mocks.order).toEqual([]);
    });

    it('a run for a server the user has left does not stop the current one', async () => {
        const running = hydrate(SERVER, 'full');
        await hydrate({ id: 'left', type: 'jellyfin' } as never, 'full');
        await running;
        expect(mocks.order.at(-1)).toBe('thumbnails');
    });

    it('remembers an explicit pause until the next run', async () => {
        cancelHydration('server switch');
        expect(isHydrationPausedByUser()).toBe(false);
        cancelHydration();
        expect(isHydrationPausedByUser()).toBe(true);
        await hydrate(SERVER, 'full');
        expect(isHydrationPausedByUser()).toBe(false);
    });
});
