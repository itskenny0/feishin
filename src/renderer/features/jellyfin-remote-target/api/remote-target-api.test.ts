import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({ getSongList: vi.fn(), postPlaying: vi.fn() }));

vi.mock('/@/renderer/api/jellyfin/jellyfin-api', () => ({ jfApiClient: () => client }));
vi.mock('/@/renderer/api/jellyfin/jellyfin-controller', () => ({ JF_FIELDS: { SONG: 'x' } }));
vi.mock('/@/shared/api/jellyfin/jellyfin-normalize', () => ({
    jfNormalize: { song: (item: { Id: string }) => ({ id: item.Id }) },
}));

import {
    cancelPendingAppend,
    remoteTargetApi,
} from '/@/renderer/features/jellyfin-remote-target/api/remote-target-api';

const server = { userId: 'u1' } as never;
const ids = (n: number) => Array.from({ length: n }, (_, i) => `id-${i}`);
const sent = () =>
    client.postPlaying.mock.calls.map(([{ query }]) => ({
        command: query.PlayCommand,
        ids: query.ItemIds.split(',') as string[],
        startIndex: query.StartIndex,
        ticks: query.StartPositionTicks,
    }));

beforeEach(() => {
    vi.useFakeTimers();
    client.postPlaying.mockReset().mockResolvedValue({ body: null, status: 204 });
    client.getSongList.mockReset().mockImplementation(async ({ query }) => ({
        body: { Items: query.Ids.split(',').map((Id: string) => ({ Id })) },
        status: 200,
    }));
});

afterEach(() => vi.useRealTimers());

describe('remoteTargetApi.hydrateSongs', () => {
    it('requests a long id list in batches and keeps the requested order', async () => {
        const itemIds = ids(450);
        const songs = await remoteTargetApi.hydrateSongs({ itemIds, server });
        expect(client.getSongList.mock.calls.map(([{ query }]) => query.Limit)).toEqual([
            200, 200, 50,
        ]);
        expect(songs.map((s) => s.id)).toEqual(itemIds);
    });

    it('rejects on an HTTP error instead of returning an empty list', async () => {
        client.getSongList.mockResolvedValue({ body: '', status: 503 });
        await expect(remoteTargetApi.hydrateSongs({ itemIds: ['a'], server })).rejects.toThrow(
            'HTTP 503',
        );
    });
});

describe('remoteTargetApi.play', () => {
    const play = (args: Partial<Parameters<typeof remoteTargetApi.play>[0]>) =>
        remoteTargetApi.play({
            itemIds: [],
            playCommand: 'PlayNow',
            server,
            sessionId: 's1',
            ...args,
        });

    it('sends a short list as one request', async () => {
        await play({ itemIds: ids(200), startIndex: 7, startPositionTicks: 9 });
        await vi.runAllTimersAsync();
        expect(sent()).toEqual([{ command: 'PlayNow', ids: ids(200), startIndex: 7, ticks: 9 }]);
    });

    it('starts a long PlayNow with one batch and appends the rest in order', async () => {
        await play({ itemIds: ids(450), startIndex: 7, startPositionTicks: 9 });
        expect(sent()).toHaveLength(1);
        await vi.runAllTimersAsync();
        const calls = sent();
        expect(calls.map((c) => c.command)).toEqual(['PlayNow', 'PlayLast', 'PlayLast']);
        expect(calls.flatMap((c) => c.ids)).toEqual(ids(450));
        expect(calls[0]).toMatchObject({ startIndex: 7, ticks: 9 });
        expect(calls[1]).toMatchObject({ startIndex: undefined, ticks: undefined });
    });

    it('starts on the requested track when it lies beyond the first batch', async () => {
        await play({ itemIds: ids(450), startIndex: 300 });
        await vi.runAllTimersAsync();
        const [first] = sent();
        expect(first.ids[first.startIndex]).toBe('id-300');
        expect(sent().flatMap((c) => c.ids)).toEqual(ids(450).slice(250));
    });

    it('sends a full batch when the start track is near the end', async () => {
        await play({ itemIds: ids(220), startIndex: 210 });
        await vi.runAllTimersAsync();
        expect(sent()).toHaveLength(1);
        const [first] = sent();
        expect(first.ids).toEqual(ids(220).slice(20));
        expect(first.ids[first.startIndex]).toBe('id-210');
    });

    it('cancelPendingAppend stops the background append', async () => {
        await play({ itemIds: ids(450) });
        cancelPendingAppend();
        await vi.runAllTimersAsync();
        expect(sent()).toHaveLength(1);
    });

    it('a newer PlayNow stops an older one from appending to its queue', async () => {
        await play({ itemIds: ids(450) });
        await play({ itemIds: ['new'] });
        await vi.runAllTimersAsync();
        expect(sent().map((c) => c.command)).toEqual(['PlayNow', 'PlayNow']);
    });

    it('sends PlayNext batches last-first so they end up in order', async () => {
        await play({ itemIds: ids(250), playCommand: 'PlayNext' });
        await play({ itemIds: ids(250), playCommand: 'PlayLast' });
        expect(sent().map((c) => [c.command, c.ids[0]])).toEqual([
            ['PlayNext', 'id-200'],
            ['PlayNext', 'id-0'],
            ['PlayLast', 'id-0'],
            ['PlayLast', 'id-200'],
        ]);
    });
});
