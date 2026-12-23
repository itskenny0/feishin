// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

type Handler = (...args: unknown[]) => unknown;

const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, Handler>() }));

vi.mock('electron', () => ({
    ipcMain: { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) },
}));
vi.mock('../settings', () => ({ store: { get: () => ['lrclib.net'] } }));
vi.mock('/@/main/logger', () => ({ default: { error: vi.fn() } }));
vi.mock('./lrclib', () => ({
    getLyricsBySongId: async (id: string) => `lyrics of ${id}`,
    getSearchResults: async () => [
        { artist: 'Zzz Karaoke', id: 'poor', isSync: true, name: 'Qqqqq', source: 'lrclib.net' },
        {
            artist: 'The Beatles',
            id: 'exact',
            isSync: false,
            name: 'Yellow Submarine',
            source: 'lrclib.net',
        },
    ],
}));

await import('./index');

describe('lyric-by-song', () => {
    it('uses an exact match that ranks behind a poorly matching synced one', async () => {
        const result = await handlers.get('lyric-by-song')?.(
            {},
            { artists: [{ name: 'The Beatles' }], duration: 0, id: '1', name: 'Yellow Submarine' },
        );
        expect(result).toMatchObject({ id: 'exact', lyrics: 'lyrics of exact' });
    });
});
