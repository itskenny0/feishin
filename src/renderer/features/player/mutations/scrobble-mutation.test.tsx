import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ enqueue: vi.fn(), scrobble: vi.fn() }));

vi.mock('/@/renderer/api', () => ({ api: { controller: { scrobble: mocks.scrobble } } }));
vi.mock('/@/renderer/cache', () => ({
    enqueueMutation: mocks.enqueue,
    useQueuedMutationNetworkMode: () => 'always',
}));
vi.mock('/@/renderer/features/home/utils/home-query-key', () => ({
    invalidatePlayedHomeShelves: vi.fn(),
}));
vi.mock('/@/renderer/store/player.store', () => ({ incrementQueuePlayCount: vi.fn() }));

import { useSendScrobble } from '/@/renderer/features/player/mutations/scrobble-mutation';
import { markServerReachable, markServerUnreachable } from '/@/renderer/lib/network-status';

const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);

const setup = () => {
    const { result } = renderHook(() => useSendScrobble(), { wrapper });
    const send = (query: { event?: 'start'; submission: boolean }) =>
        result.current.mutateAsync({
            apiClientProps: { serverId: 'server-1' },
            query: { id: 'song-1', mediaType: 'song', playbackRate: 1, ...query },
        } as Parameters<typeof result.current.mutateAsync>[0]);
    return {
        start: () => send({ event: 'start', submission: false }),
        submit: async () => {
            await send({ submission: true });
            return mocks.enqueue.mock.lastCall?.[1].query.offlinePlayedAt;
        },
    };
};

beforeEach(() => {
    vi.clearAllMocks();
    mocks.scrobble.mockResolvedValue(null);
    markServerReachable();
});

// Jellyfin counts the play on the start report.
describe('useSendScrobble offline plays', () => {
    it('does not count a play again when the connection drops after its start', async () => {
        const { start, submit } = setup();
        await start();
        markServerUnreachable();
        expect(await submit()).toBeUndefined();
    });

    it('records a play whose start never arrived, even when it ends online', async () => {
        const { start, submit } = setup();
        mocks.scrobble.mockResolvedValue(false);
        await start();
        expect(await submit()).toEqual(expect.any(String));
    });
});
