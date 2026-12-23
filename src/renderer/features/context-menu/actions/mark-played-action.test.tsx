import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const { modify, prepareExplicitRefresh, rows } = vi.hoisted(() => {
    const rows = [{ Id: 'a', Payload: { playCount: 0 } }];
    return {
        modify: vi.fn(async (change: (row: (typeof rows)[number]) => void) => rows.forEach(change)),
        prepareExplicitRefresh: vi.fn(),
        rows,
    };
});

vi.mock('/@/renderer/cache', async () => ({
    ...(await vi.importActual('/@/renderer/cache/local-cache')),
    prepareExplicitRefresh,
}));
vi.mock('/@/renderer/cache/db', () => ({
    getActiveCacheDbFor: () => ({ songs: { where: () => ({ anyOf: () => ({ modify }) }) } }),
}));
vi.mock('/@/renderer/api/jellyfin/jellyfin-api', () => ({ createAuthHeader: () => 'x' }));
vi.mock('/@/renderer/utils/normalize-server-url', () => ({ getServerUrl: () => 'http://server' }));
vi.mock('/@/renderer/store/auth.store', () => {
    const server = { credential: 'token', id: 's', type: 'jellyfin', userId: 'u' };
    return { useCurrentServerWithCredential: () => server };
});
vi.mock('/@/shared/components/context-menu/context-menu', () => {
    const Pass = ({ children }: any) => <>{children}</>;
    const Item = ({ children, onSelect }: any) => <button onClick={onSelect}>{children}</button>;
    return {
        ContextMenu: { Item, Submenu: Pass, SubmenuContent: Pass, SubmenuTarget: Pass },
    };
});
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('/@/shared/components/toast/toast', () => ({ toast: { error: vi.fn(), info: vi.fn() } }));

import { MarkPlayedAction } from './mark-played-action';

import { lookupSorted, storeSorted } from '/@/renderer/cache/local-cache';
import { eventEmitter } from '/@/renderer/events/event-emitter';

describe('MarkPlayedAction', () => {
    it('updates the cached counts without dropping or reordering the lists', async () => {
        const onRefresh = vi.fn();
        const onPlayCount = vi.fn();
        eventEmitter.on('ITEM_LIST_REFRESH', onRefresh);
        eventEmitter.on('USER_PLAY_COUNT', onPlayCount);
        storeSorted('songs', 'random', [
            { id: 'b', playCount: 0 },
            { id: 'a', playCount: 0 },
        ]);
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => ({ json: async () => ({ PlayCount: 3 }), ok: true })),
        );
        render(
            <MantineProvider>
                <QueryClientProvider client={new QueryClient()}>
                    <MarkPlayedAction ids={['a']} />
                </QueryClientProvider>
            </MantineProvider>,
        );

        await act(async () => {
            fireEvent.click(screen.getByText('page.contextMenu.markPlayed'));
        });

        expect(rows[0].Payload.playCount).toBe(3);
        expect(lookupSorted('songs', 'random')).toEqual([
            { id: 'b', playCount: 0 },
            { id: 'a', playCount: 3 },
        ]);
        expect(onPlayCount).toHaveBeenCalledWith({
            playCounts: new Map([['a', 3]]),
            serverId: 's',
        });
        // Either of these would reshuffle a Random list.
        expect(prepareExplicitRefresh.mock.calls).toEqual([[]]);
        expect(onRefresh).not.toHaveBeenCalled();
        vi.unstubAllGlobals();
    });
});
