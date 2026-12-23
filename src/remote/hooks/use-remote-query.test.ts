import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const send = vi.hoisted(() => vi.fn());
vi.mock('/@/remote/store', () => ({ useSend: () => send }));

import { useRemoteQuery } from './use-remote-query';

type Props = { event: 'albums-request' | 'tracks-request' };

const empty = { items: [] as string[], requestId: null as null | string };

afterEach(() => {
    vi.useRealTimers();
    send.mockReset();
});

describe('useRemoteQuery', () => {
    it('never hands one view the rows of another', () => {
        const seen: string[] = [];
        const { rerender, result } = renderHook(
            ({ event, response }: Props & { response: typeof empty }) => {
                const query = useRemoteQuery<string>({ event, response });
                seen.push(`${event}:${query.items.join()}:${query.isLoading}`);
                return query;
            },
            { initialProps: { event: 'albums-request', response: empty } as never },
        );

        expect(seen[0]).toBe('albums-request::true');
        const { requestId } = send.mock.calls[0][0];
        rerender({ event: 'albums-request', response: { items: ['a'], requestId } } as never);
        expect(result.current.items).toEqual(['a']);

        seen.length = 0;
        rerender({ event: 'tracks-request', response: empty } as never);
        expect(new Set(seen)).toEqual(new Set(['tracks-request::true']));
    });

    it('stops loading when a request is never answered', () => {
        vi.useFakeTimers();
        const { result } = renderHook(() =>
            useRemoteQuery<string>({ event: 'tracks-request', response: empty }),
        );
        expect(result.current.isLoading).toBe(true);

        act(() => vi.advanceTimersByTime(16000));
        expect(result.current.isLoading).toBe(false);

        act(() => result.current.loadMore());
        expect(send).toHaveBeenCalledTimes(2);
    });
});
