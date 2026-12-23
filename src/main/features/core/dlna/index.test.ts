// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (...args: unknown[]) => unknown;

const { calls, handlers, soap } = vi.hoisted(() => {
    const calls: [string, unknown][] = [];
    const record =
        (name: string, result?: unknown) =>
        async (_device: unknown, value?: unknown): Promise<unknown> => {
            calls.push([name, value]);
            return result;
        };
    return {
        calls,
        handlers: new Map<string, Handler>(),
        soap: {
            getPositionInfo: async () => ({ duration: 0, position: 0, trackUri: '' }),
            getTransportInfo: async () => 'PLAYING',
            getVolume: async () => 50,
            pause: record('pause'),
            play: record('play'),
            seek: record('seek'),
            setAVTransportURI: record('load'),
            setMute: record('mute'),
            stop: record('stop'),
        },
    };
});

vi.mock('electron', () => ({
    app: { getPath: () => '/nonexistent', on: () => {} },
    ipcMain: {
        handle: (channel: string, fn: Handler) => handlers.set(channel, fn),
        on: (channel: string, fn: Handler) => handlers.set(channel, fn),
    },
}));
vi.mock('./soap-client', async (importOriginal) => ({
    ...Object.fromEntries(
        Object.keys(await importOriginal<object>()).map((name) => [
            name,
            async () => {
                throw new Error('not available');
            },
        ]),
    ),
    ...soap,
}));
vi.mock('./ssdp-discovery', () => ({ discoverDevices: async () => [] }));
vi.mock('/@/main/index', () => ({ getMainWindow: () => null }));
vi.mock('../../../index', () => ({ getMainWindow: () => null }));
vi.mock('/@/main/logger', () => ({
    default: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

await import('./index');

// macOS does not subscribe to device events, so no event server is started.
Object.defineProperty(process, 'platform', { value: 'darwin' });

const play = (url: string, extra: object = {}) =>
    handlers.get('dlna-play-url')?.({}, { metadata: { title: url }, url, ...extra });

describe('dlna-play-url', () => {
    beforeEach(async () => {
        vi.useFakeTimers();
        const connected = handlers.get('dlna-connect')?.(
            {},
            { groupMembers: [], id: 'a', name: 'Speaker' },
        );
        await vi.advanceTimersByTimeAsync(5000);
        await connected;
        calls.length = 0;
    });
    afterEach(() => vi.useRealTimers());

    it('seeks to the start position and unmutes', async () => {
        const load = play('http://nas/1.mp3', { seekTo: 180 });
        await vi.advanceTimersByTimeAsync(10_000);
        await load;
        expect(calls).toEqual([
            ['mute', true],
            ['load', 'http://nas/1.mp3'],
            ['play', undefined],
            ['seek', 180],
            ['mute', false],
        ]);
    });

    it('does not seek or pause a track that replaced the one being loaded', async () => {
        const first = play('http://nas/2.mp3', {
            metadata: { autoPlay: false, title: 'first' },
            seekTo: 180,
        });
        await vi.advanceTimersByTimeAsync(1800);
        const second = play('http://nas/3.mp3');
        await vi.advanceTimersByTimeAsync(10_000);
        await Promise.all([first, second]);

        const names = calls.map(([name]) => name);
        expect(names).not.toContain('seek');
        expect(names).not.toContain('pause');
        expect(calls.filter(([name]) => name === 'load').at(-1)).toEqual([
            'load',
            'http://nas/3.mp3',
        ]);
        expect(calls.filter(([name]) => name === 'mute').at(-1)).toEqual(['mute', false]);
    });
});
