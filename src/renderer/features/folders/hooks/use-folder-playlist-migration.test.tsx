import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    addToPlaylist: vi.fn(async () => null),
    createPlaylist: vi.fn(async () => ({ id: 'new' })),
    getFolderSongsRecursive: vi.fn(),
    refreshPlaylistLists: vi.fn(),
    toast: { error: vi.fn(), success: vi.fn(), warn: vi.fn() },
}));

vi.mock('/@/renderer/api', () => ({
    api: {
        controller: {
            addToPlaylist: mocks.addToPlaylist,
            createPlaylist: mocks.createPlaylist,
            getFolderSongsRecursive: mocks.getFolderSongsRecursive,
        },
    },
}));
vi.mock('/@/renderer/features/playlists/mutations/refresh-playlists', () => ({
    cachePlaylist: vi.fn(),
    refreshPlaylistLists: mocks.refreshPlaylistLists,
}));
vi.mock('/@/renderer/store', () => ({ useCurrentServer: () => ({ id: 'server-1' }) }));
vi.mock('/@/shared/components/toast/toast', () => ({ toast: mocks.toast }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { setPagedFetchRetryBaseMsForTests } from '/@/renderer/api/paged-fetch';
import { useFolderPlaylistMigration } from '/@/renderer/features/folders/hooks/use-folder-playlist-migration';

const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);

const input = (mode: 'combined' | 'per-folder') => ({
    branchRoots: [
        { id: 'a', name: 'A' },
        { id: 'b', name: 'B' },
    ],
    isPublic: false,
    mode,
    namePrefix: '',
    onDone: vi.fn(),
    playlistName: 'Mix',
});

beforeEach(() => vi.clearAllMocks());

describe('useFolderPlaylistMigration', () => {
    it('warns when a folder could not be read in combined mode', async () => {
        setPagedFetchRetryBaseMsForTests(0);
        mocks.getFolderSongsRecursive.mockImplementation(async ({ query }) => {
            if (query.folderId === 'b') throw new Error('timeout');
            return [{ id: 's1' }];
        });
        const { result } = renderHook(() => useFolderPlaylistMigration(), { wrapper });
        await act(() => result.current.start(input('combined')));
        expect(mocks.toast.warn).toHaveBeenCalledWith({
            message: 'folderPlaylistMigration.combinedPartialToast',
        });
        expect(mocks.toast.success).not.toHaveBeenCalled();
        expect(mocks.refreshPlaylistLists).toHaveBeenCalled();
    });

    it('creates nothing more once the modal is closed', async () => {
        let release = () => {};
        mocks.getFolderSongsRecursive.mockImplementation(async ({ query }) => {
            if (query.folderId === 'b') await new Promise<void>((resolve) => (release = resolve));
            return [{ id: `s-${query.folderId}` }];
        });
        const run = input('per-folder');
        const { result, unmount } = renderHook(() => useFolderPlaylistMigration(), { wrapper });
        let done: Promise<void> | undefined;
        await act(async () => {
            done = result.current.start(run);
            await vi.waitFor(() => expect(mocks.getFolderSongsRecursive).toHaveBeenCalledTimes(2));
        });
        unmount();
        release();
        await done;
        expect(mocks.createPlaylist).toHaveBeenCalledTimes(1);
        expect(mocks.refreshPlaylistLists).toHaveBeenCalledTimes(1);
        expect(mocks.toast.success).not.toHaveBeenCalled();
        expect(run.onDone).not.toHaveBeenCalled();
    });
});
