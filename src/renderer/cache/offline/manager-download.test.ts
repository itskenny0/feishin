import 'fake-indexeddb/auto';
import type { Mock } from 'vitest';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { closeCacheDb, LibraryCacheDb, openCacheDb } from '../db';
import { LocalMediaStore } from '../media-store';
import { setEnumerateRetryBaseMsForTests } from './enumerate';
import { OfflineDownloadManager } from './manager';

import { api } from '/@/renderer/api';

vi.mock('/@/renderer/api', () => ({
    api: {
        controller: {
            getAlbumDetail: vi.fn(),
            getStreamUrl: vi.fn(async () => 'http://x/audio'),
        },
    },
}));
// Mutable so a test can set a byte cap; 0 = unlimited.
const settings = vi.hoisted(() => ({ downloadOriginal: true, maxBytes: 0 }));
vi.mock('/@/renderer/store', () => ({
    useSettingsStore: {
        getState: () => ({ localCache: { offlineMedia: settings } }),
    },
}));

const getAlbumDetail = api.controller.getAlbumDetail as unknown as Mock;

const song = (id: string, over: Record<string, unknown> = {}) => ({
    container: 'flac',
    id,
    size: 10,
    updatedAt: '2026-01-01',
    ...over,
});

let seq = 0;
const makeStore = async () => {
    const db = new LibraryCacheDb(`dl-${(seq += 1)}`);
    await db.open();
    return new LocalMediaStore(() => db);
};

describe('processTarget', () => {
    let store: LocalMediaStore;
    beforeEach(async () => {
        settings.maxBytes = 0;
        setEnumerateRetryBaseMsForTests(0); // no real retry backoff in tests
        store = await makeStore();
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => ({ blob: async () => new Blob([new Uint8Array(10)]), ok: true })),
        );
    });

    it('downloads all album songs and settles complete', async () => {
        getAlbumDetail.mockResolvedValue({ songs: [song('s1'), song('s2')] });
        const mgr = new OfflineDownloadManager(() => store);
        await mgr.enqueue({ entityId: 'a1', entityType: 'album', name: 'A', serverId: 's' });
        await mgr.whenIdle();
        const t = await store.getTarget('s:album:a1');
        expect(t?.Status).toBe('complete');
        expect(t?.DownloadedCount).toBe(2);
        expect(await store.has('s', 's1')).toBe(true);
    });

    it('reuses an up-to-date blob from another target (dedup, no re-download)', async () => {
        // s1 already downloaded under a DIFFERENT target, with a matching tag.
        await store.save({
            blob: new Blob([new Uint8Array(10)]),
            container: 'flac',
            entityKey: 's:playlist:other',
            serverId: 's',
            songId: 's1',
            sourceTag: { size: 10, updatedAt: '2026-01-01' },
        });
        const fetchSpy = fetch as unknown as Mock;
        fetchSpy.mockClear();
        getAlbumDetail.mockResolvedValue({ songs: [song('s1'), song('s2')] });
        const mgr = new OfflineDownloadManager(() => store);
        await mgr.enqueue({ entityId: 'a1', entityType: 'album', name: 'A', serverId: 's' });
        await mgr.whenIdle();
        // s1 dedup-skipped → only s2 fetched.
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        const t = await store.getTarget('s:album:a1');
        expect(t?.Status).toBe('complete');
        expect(t?.SharedCount).toBe(1);
        // s1's blob now references both targets.
        const blob = await store.get('s', 's1');
        expect(blob?.EntityKeys).toEqual(
            expect.arrayContaining(['s:playlist:other', 's:album:a1']),
        );
    });

    it('resume with pre-existing blobs settles with ground-truth counts (no overflow)', async () => {
        // s1 already downloaded for THIS target (a partial download resumed).
        await store.save({
            blob: new Blob([new Uint8Array(10)]),
            container: 'flac',
            entityKey: 's:album:a1',
            serverId: 's',
            songId: 's1',
            sourceTag: { size: 10, updatedAt: '2026-01-01' },
        });
        const fetchSpy = fetch as unknown as Mock;
        fetchSpy.mockClear();
        getAlbumDetail.mockResolvedValue({ songs: [song('s1'), song('s2')] });
        const mgr = new OfflineDownloadManager(() => store);
        await mgr.enqueue({ entityId: 'a1', entityType: 'album', name: 'A', serverId: 's' });
        await mgr.whenIdle();
        const t = await store.getTarget('s:album:a1');
        expect(fetchSpy).toHaveBeenCalledTimes(1); // only s2 (s1 up to date)
        expect(t?.Status).toBe('complete');
        expect(t?.SongCount).toBe(2);
        expect(t?.DownloadedCount).toBe(2); // NOT 2/1 overflow
    });

    it('re-downloads a stale blob (fingerprint clearly differs)', async () => {
        // s1 present but with an old fingerprint (different updatedAt).
        await store.save({
            blob: new Blob([new Uint8Array(10)]),
            container: 'flac',
            entityKey: 's:album:a1',
            serverId: 's',
            songId: 's1',
            sourceTag: { size: 10, updatedAt: '2020-01-01' },
        });
        const fetchSpy = fetch as unknown as Mock;
        fetchSpy.mockClear();
        // Live song has a newer updatedAt → stale → must re-download.
        getAlbumDetail.mockResolvedValue({ songs: [song('s1', { updatedAt: '2026-06-01' })] });
        const mgr = new OfflineDownloadManager(() => store);
        await mgr.enqueue({ entityId: 'a1', entityType: 'album', name: 'A', serverId: 's' });
        await mgr.whenIdle();
        expect(fetchSpy).toHaveBeenCalledTimes(1); // re-fetched the stale song
        const blob = await store.get('s', 's1');
        expect(blob?.SourceTag?.updatedAt).toBe('2026-06-01'); // fresh fingerprint
        expect((await store.getTarget('s:album:a1'))?.Status).toBe('complete');
    });

    it('a sustained enumeration failure settles error (not stuck looping)', async () => {
        // Every attempt 502s (server overloaded) → after retries, the target
        // must settle 'error' so the queue advances — NOT loop in 'enumerating'.
        getAlbumDetail.mockRejectedValue(new Error('HTTP 502 Bad Gateway'));
        const mgr = new OfflineDownloadManager(() => store);
        await mgr.enqueue({ entityId: 'a1', entityType: 'album', name: 'A', serverId: 's' });
        await mgr.whenIdle();
        const t = await store.getTarget('s:album:a1');
        expect(t?.Status).toBe('error');
        expect(t?.LastError).toContain('502');
    });

    it('pausing during enumeration leaves the target paused, not error', async () => {
        // getAlbumDetail hangs until its signal aborts, so the target is stuck
        // in the enumerating phase when we pause it.
        getAlbumDetail.mockImplementation(
            ({ apiClientProps }: { apiClientProps: { signal?: AbortSignal } }) =>
                new Promise((_resolve, reject) => {
                    apiClientProps.signal?.addEventListener('abort', () =>
                        reject(new DOMException('aborted', 'AbortError')),
                    );
                }),
        );
        const mgr = new OfflineDownloadManager(() => store);
        await mgr.enqueue({ entityId: 'a1', entityType: 'album', name: 'A', serverId: 's' });
        await vi.waitFor(async () =>
            expect((await store.getTarget('s:album:a1'))?.Status).toBe('enumerating'),
        );
        await mgr.pause('s:album:a1');
        await mgr.whenIdle();
        expect((await store.getTarget('s:album:a1'))?.Status).toBe('paused');
    });

    it('stops at the byte cap and marks the target partial', async () => {
        // Cap fits one 10-byte song but not two.
        settings.maxBytes = 15;
        getAlbumDetail.mockResolvedValue({ songs: [song('s1'), song('s2')] });
        const mgr = new OfflineDownloadManager(() => store);
        await mgr.enqueue({ entityId: 'a1', entityType: 'album', name: 'A', serverId: 's' });
        await mgr.whenIdle();
        const t = await store.getTarget('s:album:a1');
        expect(t?.Status).toBe('partial');
        expect(t?.DownloadedCount).toBe(1);
        expect(t?.LastError).toBe('Storage cap reached');
    });

    it('applies the byte cap across targets, not per target', async () => {
        settings.maxBytes = 15; // one 10-byte song fits, two do not
        getAlbumDetail.mockImplementation(async ({ query }: { query: { id: string } }) => ({
            songs: [song(`${query.id}-s1`)],
        }));
        const mgr = new OfflineDownloadManager(() => store);
        await mgr.enqueue({ entityId: 'a1', entityType: 'album', name: 'A', serverId: 's' });
        await mgr.enqueue({ entityId: 'a2', entityType: 'album', name: 'B', serverId: 's' });
        await mgr.whenIdle();
        expect((await store.getTarget('s:album:a1'))?.Status).toBe('complete');
        expect((await store.getTarget('s:album:a2'))?.LastError).toBe('Storage cap reached');
        expect(await store.totalBytes()).toBe(10);
    });

    it('keeps a stale copy when its replacement would not fit the cap', async () => {
        settings.maxBytes = 15;
        await store.save({
            blob: new Blob([new Uint8Array(10)]),
            container: 'flac',
            entityKey: 's:album:a1',
            serverId: 's',
            songId: 's1',
            sourceTag: { size: 10, updatedAt: '2020-01-01' },
        });
        getAlbumDetail.mockResolvedValue({ songs: [song('s1', { size: 20 })] });
        const mgr = new OfflineDownloadManager(() => store);
        await mgr.enqueue({ entityId: 'a1', entityType: 'album', name: 'A', serverId: 's' });
        await mgr.whenIdle();
        expect(await store.has('s', 's1')).toBe(true);
        expect((await store.getTarget('s:album:a1'))?.LastError).toBe('Storage cap reached');
    });

    it('finishes a running target into its own DB after a server switch', async () => {
        const dbA = (await openCacheDb('switch-a', 'u'))!;
        let release = () => {};
        getAlbumDetail.mockReset();
        getAlbumDetail.mockImplementation(
            () => new Promise((resolve) => (release = () => resolve({ songs: [song('s1')] }))),
        );
        const mgr = new OfflineDownloadManager();
        await mgr.enqueue({ entityId: 'a1', entityType: 'album', name: 'A', serverId: 's' });
        await vi.waitFor(() => expect(getAlbumDetail).toHaveBeenCalled());
        const dbB = (await openCacheDb('switch-b', 'u'))!;
        release();
        await mgr.whenIdle();
        expect(await dbA.mediaBlobs.count()).toBe(1);
        expect((await dbA.offlineTargets.get('s:album:a1'))?.Status).toBe('complete');
        expect(await dbB.mediaBlobs.count()).toBe(0);
    });

    it.each(['pauseAll', 'pauseActive'] as const)(
        '%s stops a running download left behind by a server switch',
        async (control) => {
            const dbA = (await openCacheDb(`${control}-a`, 'u'))!;
            let release = () => {};
            getAlbumDetail.mockReset();
            getAlbumDetail.mockImplementation(
                () => new Promise((resolve) => (release = () => resolve({ songs: [song('s1')] }))),
            );
            const mgr = new OfflineDownloadManager();
            await mgr.enqueue({ entityId: 'a1', entityType: 'album', name: 'A', serverId: 's' });
            await vi.waitFor(() => expect(getAlbumDetail).toHaveBeenCalled());
            await openCacheDb(`${control}-b`, 'u');
            await mgr[control]();
            release();
            await mgr.whenIdle();
            expect(fetch).not.toHaveBeenCalled();
            expect((await dbA.offlineTargets.get('s:album:a1'))?.Status).toBe('paused');
        },
    );

    it('drops a running target whose DB is closed and carries on with the queue', async () => {
        await openCacheDb('closed-a', 'u');
        getAlbumDetail.mockImplementation(async ({ query }: { query: { id: string } }) => ({
            songs: (query.id === 'a1' ? [1, 2, 3, 4, 5] : [1]).map((n) => song(`${query.id}-${n}`)),
        }));
        let respond = () => {};
        const gate = new Promise<void>((resolve) => (respond = resolve));
        const fetchSpy = vi.fn(async () => {
            await gate;
            return { blob: async () => new Blob([new Uint8Array(10)]), ok: true };
        });
        vi.stubGlobal('fetch', fetchSpy);
        const mgr = new OfflineDownloadManager();
        await mgr.enqueue({ entityId: 'a1', entityType: 'album', name: 'A', serverId: 's' });
        await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(3));
        const dbB = (await openCacheDb('closed-b', 'u'))!;
        await mgr.enqueue({ entityId: 'b1', entityType: 'album', name: 'B', serverId: 's' });
        await closeCacheDb('closed-a', 'u');
        respond();
        await mgr.whenIdle();
        expect((await dbB.offlineTargets.get('s:album:b1'))?.Status).toBe('complete');
        // The three already in flight plus B's one; the rest of A is not fetched.
        expect(fetchSpy).toHaveBeenCalledTimes(4);
    });

    it('counts space freed by removing another target while it runs', async () => {
        settings.maxBytes = 30;
        await store.save({
            blob: new Blob([new Uint8Array(20)]),
            container: 'flac',
            entityKey: 's:album:old',
            serverId: 's',
            songId: 'old',
        });
        let release = () => {};
        getAlbumDetail.mockReset();
        getAlbumDetail.mockImplementation(
            () =>
                new Promise(
                    (resolve) =>
                        (release = () => resolve({ songs: [song('s1'), song('s2'), song('s3')] })),
                ),
        );
        const mgr = new OfflineDownloadManager(() => store);
        await mgr.enqueue({ entityId: 'a1', entityType: 'album', name: 'A', serverId: 's' });
        await vi.waitFor(() => expect(getAlbumDetail).toHaveBeenCalled());
        await mgr.remove('s:album:old');
        release();
        await mgr.whenIdle();
        expect((await store.getTarget('s:album:a1'))?.Status).toBe('complete');
    });

    it('concurrent target patches never drop each other (pause vs progress)', async () => {
        await mgrSeed(store, 'downloading');
        // A worker's progress write racing the pause control's status write.
        await Promise.all([
            store.patchTarget('s:album:a1', { Bytes: 5, DownloadedCount: 1 }),
            store.patchTarget('s:album:a1', { Status: 'paused' }),
        ]);
        const t = await store.getTarget('s:album:a1');
        expect(t?.Status).toBe('paused');
        expect(t?.Bytes).toBe(5);
    });

    it('does not start a target that a control paused after it was dequeued', async () => {
        // The pump re-validated the target as queued, then a pause landed before
        // processTarget flipped it to enumerating.
        getAlbumDetail.mockReset();
        getAlbumDetail.mockResolvedValue({ songs: [song('s1')] });
        await mgrSeed(store, 'queued');
        const queued = (await store.getTarget('s:album:a1'))!;
        await store.patchTarget('s:album:a1', { Status: 'paused' });
        class Probe extends OfflineDownloadManager {
            run(t: typeof queued) {
                return this.processTarget(t);
            }
        }
        await new Probe(() => store).run(queued);
        expect(getAlbumDetail).not.toHaveBeenCalled();
        expect((await store.getTarget('s:album:a1'))?.Status).toBe('paused');
    });
});

const mgrSeed = (store: LocalMediaStore, status: 'downloading' | 'queued') =>
    store.putTarget({
        AddedAt: 0,
        Bytes: 0,
        DownloadedCount: 0,
        EntityId: 'a1',
        EntityType: 'album',
        Key: 's:album:a1',
        LastError: undefined,
        Name: 'A',
        ServerId: 's',
        SongCount: undefined,
        Status: status,
        UpdatedAt: 0,
    });
