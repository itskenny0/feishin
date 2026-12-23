// When and how the thumbnails table is measured, and what clearing it reclaims.
// Measuring walks one index entry per cover, which on a large library held up
// every cover lookup for seconds when it ran after each write.

import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    isAndroid: false,
    remove: vi.fn(async (_ref: { path: string }) => undefined),
}));

vi.mock('is-electron', () => ({ default: () => false }));
vi.mock('/@/renderer/cache/backends/volumes', () => ({
    isAndroidNative: () => mocks.isAndroid,
    listVolumes: async () => [],
}));
vi.mock('/@/renderer/cache/backends/active-backend', () => ({
    backendForRef: () => ({ remove: mocks.remove }),
    getActiveBackend: () => ({
        store: async (_ns: string, key: string) => ({
            kind: 'fs',
            path: pathFor('/covers', 'image', key),
            volumeId: 'internal',
        }),
    }),
}));

import { pathFor } from '/@/renderer/cache/backends/capacitor-fs-backend';
import { imageStorageKey } from '/@/renderer/cache/backends/types';
import { closeCacheDb, type LibraryCacheDb, openCacheDb } from '/@/renderer/cache/db';
import {
    cachedBytes,
    clearThumbnails,
    estimateBytes,
    evictionInternals,
    reclaimDbFiles,
} from '/@/renderer/cache/eviction';
import { putThumbnail } from '/@/renderer/cache/images';
import { useAuthStore } from '/@/renderer/store/auth.store';
import { useSettingsStore } from '/@/renderer/store/settings.store';

const SERVER = 'schedule-server';
const USER = 'schedule-user';

let db: LibraryCacheDb;

const row = (id: string, bytes: number, extra?: Record<string, unknown>) => ({
    __cachedAt: 0,
    Blob: undefined,
    ByteSize: bytes,
    Etag: undefined,
    ItemId: id,
    LastUsed: 1,
    MissAt: undefined,
    Size: 80,
    Variant: 'table',
    ...extra,
});

const announceWrite = (bytes: number): void => {
    window.dispatchEvent(new CustomEvent('feishin:thumbnail-written', { detail: { bytes } }));
};

beforeEach(async () => {
    mocks.isAndroid = false;
    db = (await openCacheDb(SERVER, USER))!;
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    mocks.remove.mockClear();
    evictionInternals.scanChunk = 2_000;
    await closeCacheDb(SERVER, USER);
    await Dexie.delete(`feishin-cache:${SERVER}:${USER}`);
});

describe('measuring the thumbnails table', () => {
    it('sums every row across chunks, including runs of equal sizes', async () => {
        evictionInternals.scanChunk = 5;
        const rows = Array.from({ length: 23 }, (_, i) => row(`i${i}`, i > 4 && i < 17 ? 7 : i));
        await db.thumbnails.bulkPut([...rows, row('miss', 0, { MissAt: 1 })]);
        expect(await cachedBytes()).toBe(rows.reduce((sum, r) => sum + r.ByteSize, 0));
    });

    it('shares one walk between concurrent readers', async () => {
        await db.thumbnails.put(row('a', 10));
        const where = vi.spyOn(db.thumbnails, 'where');
        await Promise.all([cachedBytes(), estimateBytes()]);
        expect(where).toHaveBeenCalledTimes(1);
    });

    it('does not re-measure for a write that fits, and evicts for one that does not', async () => {
        useSettingsStore.getState().actions.setLocalCache({ capacityBytes: 1_000 });
        await db.thumbnails.put(row('old', 600));
        await cachedBytes();
        const where = vi.spyOn(db.thumbnails, 'where');

        const settle = async (): Promise<void> => {
            await vi.advanceTimersByTimeAsync(40_000);
            vi.useRealTimers();
            await new Promise((resolve) => setTimeout(resolve, 50));
        };

        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        announceWrite(100);
        await settle();
        expect(where).not.toHaveBeenCalled();

        await db.thumbnails.put(row('new', 700, { LastUsed: 2 }));
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        announceWrite(700);
        await settle();
        await vi.waitFor(async () =>
            expect(await db.thumbnails.toCollection().primaryKeys()).toEqual([['new', 'table']]),
        );
    });
});

describe('reclaiming cover files', () => {
    const paths = () => mocks.remove.mock.calls.map(([ref]) => ref.path).sort();

    beforeEach(async () => {
        await db.thumbnails.bulkPut([
            row('a', 10, { Backend: 'capacitor-fs', Path: '/covers/a' }),
            row('b', 20, { Backend: 'capacitor-fs', Path: '/covers/b' }),
            row('miss', 0, { MissAt: 1 }),
        ]);
    });

    it('unlinks the files behind the rows it clears on Android', async () => {
        mocks.isAndroid = true;
        await clearThumbnails();
        expect(await db.thumbnails.count()).toBe(0);
        expect(paths()).toEqual(['/covers/a', '/covers/b']);
    });

    describe('next to a second account on the device', () => {
        const ownPath = (id: string): string =>
            pathFor('/covers', 'image', imageStorageKey(db.name, id, 'table'));
        const cover = (id: string, path: string) =>
            row(id, 10, { Backend: 'capacitor-fs', Path: path });
        const setAccounts = (...userIds: string[]): void => {
            useAuthStore.setState({
                serverList: Object.fromEntries(
                    userIds.map((userId) => [userId, { id: SERVER, userId }]),
                ) as never,
            });
        };

        beforeEach(async () => {
            mocks.isAndroid = true;
            setAccounts(USER, 'other-user');
            await db.thumbnails.put(cover('own', ownPath('own')));
        });
        afterEach(() => setAccounts());

        it('keeps files with an old shared name when covers are cleared', async () => {
            await clearThumbnails();
            expect(await db.thumbnails.count()).toBe(0);
            expect(paths()).toEqual([ownPath('own')]);
        });

        it('keeps them when the account is removed, which has left the list by then', async () => {
            setAccounts('other-user');
            await reclaimDbFiles(db);
            expect(paths()).toEqual([ownPath('own')]);
        });

        it('keeps them when the cover is replaced', async () => {
            await putThumbnail(db, row('a', 0), new Blob(['new']));
            expect((await db.thumbnails.get(['a', 'table']))?.Path).toBe(ownPath('a'));
            expect(paths()).toEqual([]);
        });
    });

    it('unlinks a replaced file only after the new row is stored', async () => {
        const written = vi.fn();
        window.addEventListener('feishin:thumbnail-written', written);
        const put = vi.spyOn(db.thumbnails, 'put').mockRejectedValueOnce(new Error('quota'));
        await expect(putThumbnail(db, row('a', 0), new Blob(['new']))).rejects.toThrow('quota');
        expect(paths()).toEqual([]);
        expect(written).not.toHaveBeenCalled();

        put.mockRestore();
        await putThumbnail(db, row('a', 0), new Blob(['new']));
        window.removeEventListener('feishin:thumbnail-written', written);
        expect(paths()).toEqual(['/covers/a']);
        expect((written.mock.calls[0][0] as CustomEvent).detail).toEqual({ bytes: 3 });
    });

    it('unlinks covers and offline audio of a removed server', async () => {
        mocks.isAndroid = true;
        await db.mediaBlobs.put({
            Backend: 'capacitor-fs',
            ByteSize: 30,
            Key: 's:song',
            Path: '/audio/song',
        } as never);
        await reclaimDbFiles(db);
        expect(paths()).toEqual(['/audio/song', '/covers/a', '/covers/b']);
    });
});
