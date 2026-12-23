// @vitest-environment node
import MpvAPI from 'node-mpv';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (...args: unknown[]) => unknown;

const { handlers, mpv, propertySets, send } = vi.hoisted(() => {
    // Plain functions, not vi.fn: a spy attaches its own .then() to returned
    // promises, which would mark a floating rejection as handled.
    const propertySets: { calls: number; reject: Error | null } = { calls: 0, reject: null };
    return {
        handlers: new Map<string, Handler>(),
        mpv: {
            isRunning: () => true,
            mpvPlayer: { exitCode: null as null | number, kill: vi.fn() },
            on: () => {},
            quit: vi.fn(),
            setMultipleProperties: () => {
                propertySets.calls += 1;
                const error = propertySets.reject;
                propertySets.reject = null;
                return error ? Promise.reject(error) : Promise.resolve();
            },
            start: async () => {},
            stop: async () => {},
            volume: vi.fn(),
        },
        propertySets,
        send: vi.fn(),
    };
});

vi.mock('electron', () => ({
    app: { on: () => {} },
    ipcMain: {
        handle: (channel: string, fn: Handler) => handlers.set(channel, fn),
        on: (channel: string, fn: Handler) => handlers.set(channel, fn),
    },
    powerMonitor: { on: () => {} },
}));
vi.mock('node-mpv', () => ({ default: vi.fn(() => mpv) }));
vi.mock('../../../index', () => ({
    getMainWindow: () => ({ webContents: { send } }),
    sendToastToRenderer: vi.fn(),
}));
vi.mock('../../../logger', () => ({
    default: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));
vi.mock('../settings', () => ({ store: { get: () => undefined } }));
vi.mock('/@/main/env', () => ({ isMacOS: () => false, isWindows: () => false }));

// Plain emitter view: process.listeners() has no overload for a union of event names.
const proc: NodeJS.EventEmitter = process;
const CRASH_EVENTS = ['uncaughtException', 'unhandledRejection'];
const listenersBefore = new Map(CRASH_EVENTS.map((event) => [event, proc.listeners(event)]));
const addedListeners = (event: string) =>
    proc.listeners(event).filter((listener) => !listenersBefore.get(event)!.includes(listener));

await import('./index');

afterAll(() => {
    for (const event of CRASH_EVENTS) {
        for (const listener of addedListeners(event)) proc.removeListener(event, listener as never);
    }
});

describe('main mpv player', () => {
    it('does not register process-wide crash handlers that tear down mpv', () => {
        // The main process survives these (index.ts logs them), so a handler
        // that quits mpv would silently kill playback on any unrelated error.
        for (const event of CRASH_EVENTS) expect(addedListeners(event)).toHaveLength(0);
    });

    it('handles a rejected property set without leaving the promise unhandled', async () => {
        await handlers.get('player-initialize')?.({}, {});
        propertySets.calls = 0;
        propertySets.reject = Object.assign(new Error('invalid parameter'), { errcode: 3 });

        const unhandled = vi.fn();
        process.on('unhandledRejection', unhandled);
        try {
            await handlers.get('player-set-properties')?.({}, { 'audio-format': undefined });
            await new Promise((resolve) => setTimeout(resolve, 10));
        } finally {
            process.removeListener('unhandledRejection', unhandled);
        }

        expect(propertySets.calls).toBe(1);
        expect(unhandled).not.toHaveBeenCalled();
        expect(mpv.quit).not.toHaveBeenCalled();
    });

    describe('when mpv never reports back during startup', () => {
        const start = mpv.start;
        const initialize = () => {
            // node-mpv rejects property sets while mpv is not running.
            propertySets.reject = Object.assign(new Error('not running'), { errcode: 8 });
            return handlers.get('player-initialize')?.({}, {});
        };

        beforeEach(() => {
            vi.useFakeTimers();
            send.mockReset();
            mpv.mpvPlayer.kill.mockReset();
            mpv.start = () => new Promise(() => {});
        });
        afterEach(() => {
            vi.useRealTimers();
            mpv.mpvPlayer.exitCode = null;
            mpv.start = start;
        });

        it('falls back as soon as the process exits with an error', async () => {
            const initialized = initialize();
            await vi.dynamicImportSettled();
            mpv.mpvPlayer.exitCode = 1;
            await vi.advanceTimersByTimeAsync(300);
            await initialized;
            expect(send.mock.calls).toEqual([['renderer-player-fallback', true]]);
        });

        it('kills the process and falls back when the socket never opens', async () => {
            const initialized = initialize();
            await vi.dynamicImportSettled();
            await vi.advanceTimersByTimeAsync(15000);
            await initialized;
            expect(mpv.mpvPlayer.kill).toHaveBeenCalled();
            expect(send.mock.calls).toEqual([['renderer-player-fallback', true]]);
        });

        it('does not fall back for a start that a newer one replaced', async () => {
            const replaced = initialize();
            await vi.dynamicImportSettled();
            await vi.advanceTimersByTimeAsync(5000);
            propertySets.reject = null;
            mpv.start = start;
            await handlers.get('player-initialize')?.({}, {});
            propertySets.reject = Object.assign(new Error('not running'), { errcode: 8 });
            await vi.advanceTimersByTimeAsync(15000);
            await replaced;
            expect(send.mock.calls).toEqual([['renderer-player-fallback', false]]);
        });

        it('keeps waiting for the newer start when a replaced one fails', async () => {
            await handlers.get('player-quit')?.({});
            const replaced = initialize();
            await vi.dynamicImportSettled();
            await vi.advanceTimersByTimeAsync(10000);
            let finishStart = () => {};
            mpv.start = () => new Promise<void>((resolve) => (finishStart = resolve));
            const newer = handlers.get('player-initialize')?.({}, {});
            await vi.dynamicImportSettled();
            await vi.advanceTimersByTimeAsync(6000);
            await replaced;

            vi.mocked(MpvAPI).mockClear();
            const devices = handlers.get('player-get-audio-devices')?.({});
            await vi.dynamicImportSettled();
            propertySets.reject = null;
            finishStart();
            await Promise.all([newer, devices]);
            // A second mpv would fight the starting one over the socket.
            expect(MpvAPI).not.toHaveBeenCalled();
        });
    });

    it('sends a volume of 0 to mpv', async () => {
        await handlers.get('player-initialize')?.({}, {});
        await handlers.get('player-volume')?.({}, 0);
        expect(mpv.volume).toHaveBeenLastCalledWith(0);
    });

    it('waits for a wedged mpv to be killed before starting the next one', async () => {
        const start = vi.fn(async () => {});
        const kill = vi.fn();
        const wedged = {
            ...mpv,
            mpvPlayer: { kill },
            quit: () => new Promise(() => {}),
            stop: () => new Promise(() => {}),
        };
        vi.mocked(MpvAPI).mockImplementationOnce(() => wedged as never);
        await handlers.get('player-initialize')?.({}, {});

        vi.useFakeTimers();
        try {
            vi.mocked(MpvAPI).mockImplementationOnce(() => ({ ...mpv, start }) as never);
            handlers.get('player-quit')?.({});
            const initialized = handlers.get('player-initialize')?.({}, {});
            await vi.advanceTimersByTimeAsync(2500);
            expect(start).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1000);
            await initialized;
        } finally {
            vi.useRealTimers();
        }

        expect(kill).toHaveBeenCalled();
        expect(start).toHaveBeenCalled();
        expect(await handlers.get('player-is-running')?.({})).toBe(true);
    });

    it('quits an instance only once when a reload sends player-quit twice', async () => {
        // The reply to the first quit closes the socket, so a second one would never settle.
        const quit = vi
            .fn(() => new Promise<void>(() => {}))
            .mockImplementationOnce(() => new Promise((resolve) => setTimeout(resolve, 50)));
        const start = vi.fn(async () => {});
        vi.mocked(MpvAPI).mockImplementationOnce(() => ({ ...mpv, quit }) as never);
        await handlers.get('player-initialize')?.({}, {});

        vi.useFakeTimers();
        try {
            vi.mocked(MpvAPI).mockImplementationOnce(() => ({ ...mpv, start }) as never);
            handlers.get('player-quit')?.({});
            handlers.get('player-quit')?.({});
            const initialized = handlers.get('player-initialize')?.({}, {});
            expect(start).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(100);
            await initialized;
        } finally {
            vi.useRealTimers();
        }

        expect(quit).toHaveBeenCalledTimes(1);
        expect(start).toHaveBeenCalled();
        expect(await handlers.get('player-is-running')?.({})).toBe(true);
    });
});
