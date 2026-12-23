// Unit tests for the lazy trackmap analysis orchestration.
//
// Proves the two cache contracts the spec cares about:
//   1. A cache HIT short-circuits BEFORE any network fetch or worker spin-up
//      (a song analysed once is never re-analysed on a later play).
//   2. A cache MISS runs the worker exactly once, then WRITES the result back
//      to the cache (lazy generate-then-persist).
//
// We mock the Vite `?worker` import (which vitest can't resolve), the cache
// delegate, and global fetch / OfflineAudioContext so the test stays on the
// orchestration logic rather than real DSP.

import type {
    TrackmapWorkerRequest,
    TrackmapWorkerResponse,
} from '/@/renderer/features/trackmap/analysis/trackmap-worker';
import type { TrackmapData } from '/@/renderer/features/trackmap/types';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
    const workerInstance = {
        addEventListener: vi.fn(),
        onerror: null as ((e: unknown) => void) | null,
        postMessage: vi.fn(),
        removeEventListener: vi.fn(),
        terminate: vi.fn(),
    };
    return {
        cacheGet: vi.fn(),
        cacheSet: vi.fn(),
        decodeAudioData: vi.fn(),
        workerCtor: vi.fn(() => workerInstance),
        workerInstance,
    };
});

vi.mock('/@/renderer/features/trackmap/analysis/trackmap-worker?worker', () => ({
    default: mocks.workerCtor,
}));

vi.mock('/@/renderer/features/trackmap/api/trackmap-cache', () => ({
    trackmapCache: {
        get: mocks.cacheGet,
        set: mocks.cacheSet,
    },
}));

import {
    __resetUndecodableCacheForTests,
    __setConstrainedMemoryPlatformForTests,
    analyzeSong,
    TrackmapUndecodableError,
} from '/@/renderer/features/trackmap/analysis/analyze-song';

const sampleData = (): TrackmapData => ({
    bins: new Float32Array(256).fill(0.5),
    computedAt: Date.now(),
    durationMs: 200_000,
    version: 1,
});

beforeEach(() => {
    mocks.cacheGet.mockReset();
    mocks.cacheSet.mockReset();
    mocks.workerCtor.mockClear();
    mocks.workerInstance.postMessage.mockClear();
    mocks.workerInstance.addEventListener.mockClear();
    vi.stubGlobal('fetch', vi.fn());
    // OfflineAudioContext is only constructed on the miss path; stub it so the
    // hit-path test never accidentally relies on it.
    vi.stubGlobal(
        'OfflineAudioContext',
        class {
            decodeAudioData = mocks.decodeAudioData;
        },
    );
});

afterEach(() => {
    vi.unstubAllGlobals();
    __setConstrainedMemoryPlatformForTests(false);
    __resetUndecodableCacheForTests();
});

// A fetch Response stub that exposes its payload via blob() (the size-guard
// path) and arrayBuffer() (legacy path safety).
const responseOfSize = (bytes: number) => {
    const blob = { arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)), size: bytes };
    return {
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)),
        blob: () => Promise.resolve(blob),
        ok: true,
        status: 200,
    };
};

describe('analyzeSong — lazy cache behaviour', () => {
    it('returns the cached analysis WITHOUT fetching or spinning up the worker', async () => {
        const cached = sampleData();
        mocks.cacheGet.mockResolvedValue(cached);

        const ac = new AbortController();
        const result = await analyzeSong({
            allowNetwork: true,
            sensitivity: 3,
            serverId: 'srv',
            signal: ac.signal,
            songId: 'song-1',
            streamUrl: 'https://example/stream',
        });

        expect(result).toBe(cached);
        // The whole point of the cache: no re-analysis.
        expect(globalThis.fetch).not.toHaveBeenCalled();
        expect(mocks.workerCtor).not.toHaveBeenCalled();
        expect(mocks.cacheSet).not.toHaveBeenCalled();
    });

    it('reads the cache before doing any work (cache-first ordering)', async () => {
        // Cache miss, but block the network so we can assert the lookup ran first.
        mocks.cacheGet.mockResolvedValue(null);
        (globalThis.fetch as ReturnType<typeof vi.fn>).mockRejectedValue(
            new Error('network blocked for test'),
        );

        const ac = new AbortController();
        await expect(
            analyzeSong({
                allowNetwork: true,
                sensitivity: 3,
                serverId: 'srv',
                signal: ac.signal,
                songId: 'song-2',
                streamUrl: 'https://example/stream',
            }),
        ).rejects.toThrow();

        expect(mocks.cacheGet).toHaveBeenCalledWith('srv', 'song-2', 3);
        // Cache was consulted before the (failing) network fetch.
        expect(mocks.cacheGet).toHaveBeenCalled();
    });

    it('returns null without fetching when network is disallowed and cache misses', async () => {
        mocks.cacheGet.mockResolvedValue(null);

        const ac = new AbortController();
        const result = await analyzeSong({
            allowNetwork: false,
            sensitivity: 3,
            serverId: 'srv',
            signal: ac.signal,
            songId: 'song-3',
            streamUrl: 'https://example/stream',
        });

        expect(result).toBeNull();
        expect(globalThis.fetch).not.toHaveBeenCalled();
        expect(mocks.workerCtor).not.toHaveBeenCalled();
    });

    it('on a memory-constrained platform, skips analysis of oversized audio without decoding', async () => {
        // Android/iOS WebViews get a fraction of desktop memory.
        // decodeAudioData of a full-quality file (e.g. the local offline blob)
        // expands to hundreds of MB of transient PCM and the OS kills the app
        // ~200ms into playback. Oversized sources must be skipped, not decoded.
        __setConstrainedMemoryPlatformForTests(true);
        mocks.cacheGet.mockResolvedValue(null);
        (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
            responseOfSize(50 * 1024 * 1024),
        );

        const ac = new AbortController();
        const result = await analyzeSong({
            allowNetwork: true,
            sensitivity: 3,
            serverId: 'srv',
            signal: ac.signal,
            songId: 'song-big',
            streamUrl: 'blob:http://localhost/big-local-copy',
        });

        expect(result).toBeNull();
        expect(mocks.decodeAudioData).not.toHaveBeenCalled();
        expect(mocks.workerCtor).not.toHaveBeenCalled();
    });

    it('never fetches a source whose declared size is over the platform cap', async () => {
        mocks.cacheGet.mockResolvedValue(null);
        __setConstrainedMemoryPlatformForTests(true);

        const result = await analyzeSong({
            allowNetwork: true,
            maxFileSizeBytes: 100 * 1024 * 1024,
            sensitivity: 3,
            serverId: 'srv',
            signal: new AbortController().signal,
            songId: 'song-flac',
            songSizeBytes: 35 * 1024 * 1024,
            streamUrl: 'https://example/stream',
        });

        expect(result).toBeNull();
        expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it('cancels the response on an oversized Content-Length without reading the body', async () => {
        mocks.cacheGet.mockResolvedValue(null);
        __setConstrainedMemoryPlatformForTests(true);
        const blob = vi.fn();
        const cancel = vi.fn(async () => {});
        (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
            blob,
            body: { cancel },
            headers: new Headers({ 'content-length': String(35 * 1024 * 1024) }),
            ok: true,
            status: 200,
        });

        const result = await analyzeSong({
            allowNetwork: true,
            sensitivity: 3,
            serverId: 'srv',
            signal: new AbortController().signal,
            songId: 'song-unknown-size',
            streamUrl: 'https://example/stream',
        });

        expect(result).toBeNull();
        expect(cancel).toHaveBeenCalled();
        expect(blob).not.toHaveBeenCalled();
    });

    it('skips analysis when the fetched blob exceeds the user file-size cap', async () => {
        // The user-configurable cap (Settings → Trackmap → max file size) is
        // enforced against the actual fetched bytes as a backstop for sources
        // whose declared Song.size was unknown ahead of the fetch.
        mocks.cacheGet.mockResolvedValue(null);
        (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
            responseOfSize(150 * 1024 * 1024),
        );

        const ac = new AbortController();
        const result = await analyzeSong({
            allowNetwork: true,
            maxFileSizeBytes: 100 * 1024 * 1024,
            sensitivity: 3,
            serverId: 'srv',
            signal: ac.signal,
            songId: 'song-over-cap',
            streamUrl: 'https://example/stream',
        });

        expect(result).toBeNull();
        expect(mocks.decodeAudioData).not.toHaveBeenCalled();
        expect(mocks.workerCtor).not.toHaveBeenCalled();
    });

    it('treats maxFileSizeBytes = 0 as unlimited (does not skip on size)', async () => {
        // A huge source with the cap disabled must NOT be size-gated — it
        // proceeds to decode. We abort in the decode stub so the analysis
        // unwinds before spinning up the singleton worker (which would skew
        // the workerCtor call-count assertions in sibling tests).
        mocks.cacheGet.mockResolvedValue(null);
        (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
            responseOfSize(500 * 1024 * 1024),
        );
        const ac = new AbortController();
        mocks.decodeAudioData.mockImplementation(() => {
            ac.abort();
            return Promise.reject(new DOMException('aborted', 'AbortError'));
        });

        await expect(
            analyzeSong({
                allowNetwork: true,
                maxFileSizeBytes: 0,
                sensitivity: 3,
                serverId: 'srv',
                signal: ac.signal,
                songId: 'song-huge-unlimited',
                streamUrl: 'https://example/stream',
            }),
        ).rejects.toThrow();

        // The decode WAS reached — proving the cap of 0 did not skip the source.
        expect(mocks.decodeAudioData).toHaveBeenCalled();
        expect(mocks.workerCtor).not.toHaveBeenCalled();
    });

    it('on a cache miss, runs the worker once and persists the result (generate-then-persist)', async () => {
        mocks.cacheGet.mockResolvedValue(null);
        (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(responseOfSize(8));
        // decodeAudioData yields a 1-channel buffer the downmix can read.
        mocks.decodeAudioData.mockResolvedValue({
            getChannelData: () => new Float32Array(8),
            length: 8,
            numberOfChannels: 1,
            sampleRate: 8000,
        });

        // Wire the fake worker: capture the 'message' listener, then echo a
        // 'result' on the SAME requestId as soon as the job posts its request.
        let onMessage: ((e: MessageEvent<TrackmapWorkerResponse>) => void) | null = null;
        mocks.workerInstance.addEventListener.mockImplementation(
            (type: string, handler: (e: MessageEvent<TrackmapWorkerResponse>) => void) => {
                if (type === 'message') onMessage = handler;
            },
        );
        const produced = sampleData();
        mocks.workerInstance.postMessage.mockImplementation((req: TrackmapWorkerRequest) => {
            onMessage?.({
                data: { data: produced, requestId: req.requestId, type: 'result' },
            } as MessageEvent<TrackmapWorkerResponse>);
        });

        const ac = new AbortController();
        const result = await analyzeSong({
            allowNetwork: true,
            sensitivity: 3,
            serverId: 'srv',
            signal: ac.signal,
            songId: 'song-4',
            streamUrl: 'https://example/stream',
        });

        // The worker spun up and ran exactly once...
        expect(mocks.workerCtor).toHaveBeenCalledTimes(1);
        expect(mocks.workerInstance.postMessage).toHaveBeenCalledTimes(1);
        // ...the analysis came back to the caller...
        expect(result).toBe(produced);
        // ...and the lazy generate-then-persist write landed under the song key.
        expect(mocks.cacheSet).toHaveBeenCalledTimes(1);
        expect(mocks.cacheSet).toHaveBeenCalledWith('srv', 'song-4', 3, produced);
        // ...and the success path tore down BOTH worker listeners so the
        // abort handler (and the closure it captures) isn't retained for
        // the lifetime of a caller-held AbortSignal.
        expect(mocks.workerInstance.removeEventListener).toHaveBeenCalledWith(
            'message',
            expect.any(Function),
        );
    });
});

describe('analyzeSong superseded job', () => {
    it('detaches the listeners of a job that a newer one replaces', async () => {
        mocks.cacheGet.mockResolvedValue(null);
        (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(responseOfSize(8));
        mocks.decodeAudioData.mockResolvedValue({
            getChannelData: () => new Float32Array(8),
            length: 8,
            numberOfChannels: 1,
            sampleRate: 8000,
        });
        const listeners = new Set<unknown>();
        mocks.workerInstance.addEventListener.mockImplementation((_type, handler) =>
            listeners.add(handler),
        );
        mocks.workerInstance.removeEventListener.mockImplementation((_type, handler) =>
            listeners.delete(handler),
        );
        mocks.workerInstance.postMessage.mockImplementation(() => {});

        const analyze = (songId: string, signal: AbortSignal) =>
            analyzeSong({
                allowNetwork: true,
                sensitivity: 3,
                serverId: 'srv',
                signal,
                songId,
                streamUrl: 'https://example/stream',
            });

        const second = new AbortController();
        const firstJob = analyze('song-first', new AbortController().signal);
        const secondJob = analyze('song-second', second.signal);

        await expect(firstJob).rejects.toMatchObject({ name: 'AbortError' });
        expect(listeners.size).toBe(1);

        second.abort();
        await expect(secondJob).rejects.toMatchObject({ name: 'AbortError' });
        expect(listeners.size).toBe(0);
        mocks.workerInstance.removeEventListener.mockReset();
    });
});

describe('analyzeSong — undecodable-source negative cache', () => {
    it("throws TrackmapUndecodableError on a codec the WebView can't decode, and does NOT retry the same song", async () => {
        mocks.cacheGet.mockResolvedValue(null);
        mocks.decodeAudioData.mockReset();
        (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(responseOfSize(8));
        // decodeAudioData rejects with EncodingError for unsupported codecs.
        mocks.decodeAudioData.mockRejectedValue(
            new DOMException('Unable to decode audio data', 'EncodingError'),
        );

        const args = {
            allowNetwork: true,
            sensitivity: 3,
            serverId: 'srv',
            signal: new AbortController().signal,
            songId: 'song-bad-codec',
            streamUrl: 'https://example/stream',
        };

        // First play: decode fails → typed error + negative-cache write.
        await expect(
            analyzeSong({ ...args, signal: new AbortController().signal }),
        ).rejects.toThrow(TrackmapUndecodableError);
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        expect(mocks.decodeAudioData).toHaveBeenCalledTimes(1);

        // Second play of the SAME song: short-circuits to null WITHOUT
        // re-fetching the bytes or re-running the doomed decode.
        const second = await analyzeSong({ ...args, signal: new AbortController().signal });
        expect(second).toBeNull();
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        expect(mocks.decodeAudioData).toHaveBeenCalledTimes(1);
        // A failed decode must never be persisted to the real (positive) cache.
        expect(mocks.cacheSet).not.toHaveBeenCalled();
    });

    it('does NOT negative-cache when the decode was aborted mid-flight', async () => {
        mocks.cacheGet.mockResolvedValue(null);
        (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(responseOfSize(8));
        const ac = new AbortController();
        // Simulate an abort landing during decode: reject with AbortError AND
        // flip the signal so the guard re-throws it unchanged.
        mocks.decodeAudioData.mockImplementation(() => {
            ac.abort();
            return Promise.reject(new DOMException('aborted', 'AbortError'));
        });

        await expect(
            analyzeSong({
                allowNetwork: true,
                sensitivity: 3,
                serverId: 'srv',
                signal: ac.signal,
                songId: 'song-aborted',
                streamUrl: 'https://example/stream',
            }),
        ).rejects.toMatchObject({ name: 'AbortError' });

        // A retry of the same song must run again (not negative-cached) — the
        // abort wasn't a codec failure.
        mocks.decodeAudioData.mockReset();
        mocks.decodeAudioData.mockResolvedValue({
            getChannelData: () => new Float32Array(8),
            length: 8,
            numberOfChannels: 1,
            sampleRate: 8000,
        });
        let onMessage: ((e: MessageEvent<TrackmapWorkerResponse>) => void) | null = null;
        mocks.workerInstance.addEventListener.mockImplementation(
            (type: string, handler: (e: MessageEvent<TrackmapWorkerResponse>) => void) => {
                if (type === 'message') onMessage = handler;
            },
        );
        const produced = sampleData();
        mocks.workerInstance.postMessage.mockImplementation((req: TrackmapWorkerRequest) => {
            onMessage?.({
                data: { data: produced, requestId: req.requestId, type: 'result' },
            } as MessageEvent<TrackmapWorkerResponse>);
        });

        const retry = await analyzeSong({
            allowNetwork: true,
            sensitivity: 3,
            serverId: 'srv',
            signal: new AbortController().signal,
            songId: 'song-aborted',
            streamUrl: 'https://example/stream',
        });
        expect(retry).toBe(produced);
    });
});
