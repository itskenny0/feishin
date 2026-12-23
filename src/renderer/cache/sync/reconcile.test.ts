// A pass over a server list drops cached rows the server no longer has. A wrong
// prune is worse than a stale row, because a newest-first delta never brings the
// row back, so every condition that makes a pass incomplete has its own case.

import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { EntityType, SyncMetaRow } from '../types';

import { LibraryCacheDb } from '../db';
import { useCacheStore } from '../store';
import { runSweep, setSweepRetryBaseMsForTests } from './sweep';

import { eventEmitter } from '/@/renderer/events/event-emitter';
import { queryClient } from '/@/renderer/lib/react-query';
import { LibraryItem } from '/@/shared/types/domain-types';

const DB_NAME = 'feishin-cache:reconcile:user';
const PAGE = 2;

type Item = { created?: number; Id: string };

let db: LibraryCacheDb;

beforeEach(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    setSweepRetryBaseMsForTests(0);
    db = new LibraryCacheDb(DB_NAME);
    await db.open();
});

afterEach(async () => {
    db.close();
    await Dexie.delete(DB_NAME);
    vi.restoreAllMocks();
    useCacheStore.setState((s) => ({ ...s, sweep: undefined }) as never);
});

const seed = (entity: EntityType, ids: string[], cachedAt = 1) =>
    db.table(entity).bulkPut(ids.map((Id) => ({ __cachedAt: cachedAt, Id })));

const ids = async (entity: EntityType) => (await db.table(entity).toCollection().keys()).sort();

/** Sweep `entity` against a server that lists `server`, two rows per page. */
const sweep = (
    entity: EntityType,
    server: string[],
    options: {
        deltaCutoffMs?: number;
        onFetch?: (startIndex: number, limit: number) => Promise<unknown> | void;
        signal?: AbortSignal;
        total?: (startIndex: number) => number;
    } = {},
) =>
    runSweep<Item>({
        ctx: { db, entity, signal: options.signal ?? new AbortController().signal },
        deltaCutoffMs: options.deltaCutoffMs,
        fetchPage: async (startIndex, limit) => {
            await options.onFetch?.(startIndex, limit);
            return {
                items: server.slice(startIndex, startIndex + limit).map((Id) => ({ Id })),
                total: options.total?.(startIndex) ?? server.length,
            };
        },
        itemDateMs: () => 0,
        pageSize: PAGE,
        reconcile: { id: (item) => item.Id },
        writePage: async (_db, items) => {
            await db.table(entity).bulkPut(items.map((i) => ({ ...i, __cachedAt: Date.now() })));
        },
    });

const meta = (overrides: Partial<SyncMetaRow>): SyncMetaRow => ({
    EntityType: 'albums',
    hydrationState: 'full',
    lastFullSyncAt: 1,
    lastSweepAt: 1,
    nextStartIndex: 0,
    pausedUntil: undefined,
    totalCount: 3,
    ...overrides,
});

describe('prune after a complete pass', () => {
    it('drops rows the server no longer lists', async () => {
        await seed('albums', ['a', 'b', 'c', 'gone']);

        expect(await sweep('albums', ['a', 'b', 'c'])).toBe(true);

        expect(await ids('albums')).toEqual(['a', 'b', 'c']);
        expect(useCacheStore.getState().entityCounts.albums).toBe(3);
    });

    it('drops the songs of a removed playlist with it', async () => {
        await seed('playlists', ['p1', 'gone']);
        await db.playlistSongs.bulkPut([
            { ListOrder: 0, PlaylistId: 'p1' },
            { ListOrder: 0, PlaylistId: 'gone' },
            { ListOrder: 1, PlaylistId: 'gone' },
        ] as never);

        await sweep('playlists', ['p1']);

        expect(await ids('playlists')).toEqual(['p1']);
        expect((await db.playlistSongs.toArray()).map((r) => r.PlaylistId)).toEqual(['p1']);
    });

    it('keeps a downloaded song', async () => {
        await seed('songs', ['a', 'downloaded', 'gone']);
        await db.mediaBlobs.put({ Key: 'k', SongId: 'downloaded' } as never);

        await sweep('songs', ['a']);

        expect(await ids('songs')).toEqual(['a', 'downloaded']);
    });

    it('keeps a row that was cached while the pass ran', async () => {
        await sweep('albums', ['a', 'b', 'c'], {
            onFetch: async () => {
                await seed('albums', ['opened'], Date.now() + 1);
            },
        });

        expect(await ids('albums')).toContain('opened');
    });

    it('accepts a server that reports the total with page 1 only', async () => {
        await seed('albums', ['a', 'gone']);

        await sweep('albums', ['a', 'b', 'c'], { total: (start) => (start === 0 ? 3 : 0) });

        expect(await ids('albums')).toEqual(['a', 'b', 'c']);
    });
});

describe('after a prune', () => {
    const pruned = vi.fn();
    beforeEach(() => {
        pruned.mockClear();
        eventEmitter.on('LIST_ROWS_PRUNED', pruned);
        useCacheStore.setState({ activeServer: { serverId: 'srv', userId: 'user' } });
    });
    afterEach(() => {
        eventEmitter.off('LIST_ROWS_PRUNED', pruned);
        useCacheStore.setState({ activeServer: undefined });
        queryClient.clear();
    });

    it('has lists and counts read again, but not an open detail page', async () => {
        const isStale = (kind: string) =>
            queryClient.getQueryState(['srv', 'albums', kind])?.isInvalidated;
        for (const kind of ['count', 'detail', 'list']) {
            queryClient.setQueryData(['srv', 'albums', kind], 1);
        }
        const random = ['srv', 'albums', 'list', { sortBy: 'random' }];
        queryClient.setQueryData(random, 1);
        await seed('albums', ['a', 'gone']);

        await sweep('albums', ['a']);

        expect(pruned).toHaveBeenCalledWith({ itemTypes: [LibraryItem.ALBUM], serverId: 'srv' });
        expect(isStale('count')).toBe(true);
        expect(isStale('list')).toBe(true);
        expect(isStale('detail')).toBe(false);
        // Would come back in another order.
        expect(queryClient.getQueryState(random)?.isInvalidated).toBe(false);
    });

    it('stays quiet when nothing was removed', async () => {
        await seed('albums', ['a']);
        await sweep('albums', ['a', 'b']);
        expect(pruned).not.toHaveBeenCalled();
    });
});

describe('no prune when the pass proves nothing', () => {
    beforeEach(() => seed('albums', ['a', 'b', 'c', 'kept']));

    const expectKept = async () => expect(await ids('albums')).toContain('kept');

    it('resumed pass', async () => {
        await db.syncMeta.put(meta({ hydrationState: 'partial', nextStartIndex: 2 }));
        expect(await sweep('albums', ['a', 'b', 'c'])).toBe(true);
        await expectKept();
    });

    it('failed page', async () => {
        const done = await sweep('albums', ['a', 'b', 'c'], {
            onFetch: (start) => {
                if (start > 0) throw new Error('502');
            },
        });
        expect(done).toBe(false);
        await expectKept();
    });

    it('aborted pass', async () => {
        const controller = new AbortController();
        const done = await sweep('albums', ['a', 'b', 'c'], {
            onFetch: (start) => {
                if (start > 0) controller.abort();
            },
            signal: controller.signal,
        });
        expect(done).toBe(false);
        await expectKept();
    });

    it('empty server list, also when an earlier sync knew a total', async () => {
        await db.syncMeta.put(meta({ hydrationState: 'partial' }));
        await sweep('albums', []);
        await expectKept();
    });

    it('total that changed between pages', async () => {
        await sweep('albums', ['a', 'b', 'c'], { total: (start) => (start === 0 ? 3 : 4) });
        await expectKept();
    });

    it('total that changed by the time the pass ended', async () => {
        let firstPage = true;
        await sweep('albums', ['a', 'b', 'c'], {
            total: (start) => {
                if (start > 0) return 0;
                const total = firstPage ? 3 : 2;
                firstPage = false;
                return total;
            },
        });
        await expectKept();
    });

    it('fewer distinct rows than the server claims', async () => {
        // A shifted page repeats a row and so hides another.
        await sweep('albums', ['a', 'b', 'b'], { total: () => 3 });
        await expectKept();
    });

    it('row pushed past a page boundary by a delete plus an add', async () => {
        // `c` moves up to index 1, onto the page that was already read.
        const server = ['a', 'b', 'c', 'd'];
        const live = ['b', 'c', 'd', 'z'];

        await sweep('albums', server, {
            onFetch: (start) => {
                if (start > 0) server.splice(0, server.length, ...live);
            },
        });

        // Nothing live is lost, and another full pass follows to clean up.
        expect(await ids('albums')).toEqual(expect.arrayContaining(live));
        await expectKept();
        expect((await db.syncMeta.get('albums'))?.hydrationState).toBe('partial');

        await sweep('albums', server);
        expect(await ids('albums')).toEqual(live);
    });

    it('delta pass', async () => {
        await db.syncMeta.put(meta({}));
        await sweep('albums', ['a', 'b', 'c'], { deltaCutoffMs: 1_000 });
        await expectKept();
    });
});

describe('full pass on request', () => {
    const delta = (total: number) =>
        sweep('albums', ['a', 'b', 'c'], { deltaCutoffMs: 1_000, total: () => total });

    beforeEach(async () => {
        await seed('albums', ['a', 'b', 'c', 'gone']);
        await db.syncMeta.put(meta({}));
    });

    it('is scheduled when a delta leaves the cache and the server out of step', async () => {
        await delta(3);

        const row = await db.syncMeta.get('albums');
        expect(row).toMatchObject({ hydrationState: 'partial', nextStartIndex: 0 });
        // The delta itself did complete, so the first-sync gate may release.
        expect(useCacheStore.getState().hydrationStates.albums).toBe('full');

        await sweep('albums', ['a', 'b', 'c']);
        expect(await ids('albums')).toEqual(['a', 'b', 'c']);
    });

    it('is scheduled at most once a week for rows too many', async () => {
        await delta(3);
        await sweep('albums', ['a', 'b', 'c'], { total: () => 5 });
        expect((await db.syncMeta.get('albums'))?.hydrationState).toBe('full');

        await delta(3);

        expect((await db.syncMeta.get('albums'))?.hydrationState).toBe('full');
    });

    it('is scheduled again after a day when rows are missing', async () => {
        const requestedDaysAgo = (days: number) =>
            db.syncMeta.put(meta({ lastFullPassRequestAt: Date.now() - days * 86_400_000 }));

        await requestedDaysAgo(0.5);
        await delta(5);
        expect((await db.syncMeta.get('albums'))?.hydrationState).toBe('full');

        await requestedDaysAgo(1.5);
        await delta(3);
        expect((await db.syncMeta.get('albums'))?.hydrationState).toBe('full');

        await delta(5);
        expect((await db.syncMeta.get('albums'))?.hydrationState).toBe('partial');
    });

    it('is not scheduled when the counts agree', async () => {
        await delta(4);
        expect((await db.syncMeta.get('albums'))?.hydrationState).toBe('full');
    });
});

it('counts items added while a full pass ran as new for the next delta', async () => {
    const before = Date.now();
    let secondPageAt = 0;
    await sweep('albums', ['a', 'b', 'c'], {
        onFetch: async (start) => {
            if (start === 0) return;
            await new Promise((resolve) => setTimeout(resolve, 20));
            secondPageAt = Date.now();
        },
    });
    const { lastFullSyncAt } = (await db.syncMeta.get('albums'))!;
    expect(lastFullSyncAt).toBeGreaterThanOrEqual(before);
    expect(lastFullSyncAt).toBeLessThan(secondPageAt);
});
