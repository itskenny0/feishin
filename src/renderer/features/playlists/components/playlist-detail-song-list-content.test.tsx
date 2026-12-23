import { act, render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-router', () => ({ useParams: () => ({ playlistId: 'p1' }) }));
vi.mock('/@/renderer/store', () => ({
    useCurrentServer: () => ({ id: 'server-1' }),
    useListSettings: () => ({ display: 'table', table: { columns: [] } }),
}));
vi.mock('/@/renderer/context/list-context', () => ({ useListContext: () => ({}) }));
vi.mock('/@/renderer/components/item-list/item-list-pagination/use-item-list-pagination', () => ({
    useItemListPagination: vi.fn(),
}));
vi.mock('/@/renderer/features/playlists/components/playlist-detail-album-view', () => ({}));
vi.mock('/@/renderer/features/playlists/hooks/use-playlist-track-list', () => ({}));
vi.mock('/@/renderer/features/playlists/queries/playlists-queries', () => ({}));
vi.mock('/@/renderer/features/playlists/components/playlist-detail-song-list-table', () => ({
    PlaylistDetailSongListEditTable: ({ data }: { data: { items: { id: string }[] } }) => (
        <div data-testid="items">{data.items.map((item) => item.id).join()}</div>
    ),
}));

import { eventEmitter } from '/@/renderer/events/event-emitter';
import { PlaylistDetailSongListEdit } from '/@/renderer/features/playlists/components/playlist-detail-song-list-content';
import { PlaylistSongListResponse } from '/@/shared/types/domain-types';

const list = (...ids: string[]) =>
    ({
        items: ids.map((id) => ({ id, playlistItemId: id })),
    }) as unknown as PlaylistSongListResponse;

const view = (data: PlaylistSongListResponse) => (
    <Suspense>
        <PlaylistDetailSongListEdit data={data} />
    </Suspense>
);

describe('PlaylistDetailSongListEdit', () => {
    it('keeps the unsaved order through a refetch that returned nothing', async () => {
        const { rerender } = render(view(list('a', 'b', 'c')));
        await screen.findByTestId('items');

        act(() => {
            eventEmitter.emit('PLAYLIST_REORDER', {
                edge: 'top',
                playlistId: 'p1',
                sourceIds: ['c'],
                targetId: 'a',
            });
        });
        rerender(view(null as unknown as PlaylistSongListResponse));
        expect(screen.getByTestId('items').textContent).toBe('c,a,b');

        // The late response arrives without the removed song.
        rerender(view(list('a', 'c')));
        expect(screen.getByTestId('items').textContent).toBe('c,a');
    });
});
