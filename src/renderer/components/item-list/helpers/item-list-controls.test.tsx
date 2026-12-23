import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const player = vi.hoisted(() => ({ addToQueueByData: vi.fn(), addToQueueByFetch: vi.fn() }));

vi.mock('/@/renderer/features/player/context/player-context', () => ({ usePlayer: () => player }));
vi.mock('/@/renderer/features/context-menu/context-menu-controller', () => ({
    ContextMenuController: { call: vi.fn() },
}));
vi.mock('/@/renderer/features/shared/hooks/use-set-favorite', () => ({ useSetFavorite: vi.fn() }));
vi.mock('/@/renderer/features/shared/hooks/use-set-rating', () => ({ useSetRating: vi.fn() }));
vi.mock('/@/renderer/store', () => ({ useAppStore: vi.fn() }));
vi.mock('react-router', () => ({ generatePath: vi.fn(), useNavigate: vi.fn() }));

import { useDefaultItemListControls } from '/@/renderer/components/item-list/helpers/item-list-controls';
import { LibraryItem } from '/@/shared/types/domain-types';
import { Play } from '/@/shared/types/types';

describe('useDefaultItemListControls onPlaySelected', () => {
    beforeEach(() => vi.clearAllMocks());

    const play = (itemType: LibraryItem) => {
        // The same track twice: a playlist may hold duplicates.
        const selected = [
            { _serverId: 'srv', id: 'a' },
            { _serverId: 'srv', id: 'a' },
        ];
        const { result } = renderHook(() => useDefaultItemListControls());
        result.current.onPlaySelected?.({
            event: null,
            internalState: { getSelected: () => selected } as never,
            item: undefined,
            itemType,
            playType: Play.NOW,
        });
        return selected;
    };

    it.each([LibraryItem.PLAYLIST_SONG, LibraryItem.QUEUE_SONG, LibraryItem.SONG])(
        'plays the selected rows themselves for %s lists',
        (itemType) => {
            const selected = play(itemType);
            expect(player.addToQueueByData).toHaveBeenCalledWith(selected, Play.NOW);
            expect(player.addToQueueByFetch).not.toHaveBeenCalled();
        },
    );

    it('fetches the songs for album lists', () => {
        play(LibraryItem.ALBUM);
        expect(player.addToQueueByFetch).toHaveBeenCalledWith(
            'srv',
            ['a'],
            LibraryItem.ALBUM,
            Play.NOW,
        );
    });
});
