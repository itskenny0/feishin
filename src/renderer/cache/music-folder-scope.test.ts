import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    musicFolderId: undefined as string[] | undefined,
    online: true,
}));

vi.mock('/@/renderer/lib/network-status', () => ({ getIsOnline: () => mocks.online }));
vi.mock('/@/renderer/store/auth.store', () => ({
    useAuthStore: {
        getState: () => ({ currentServer: { id: 'srv', musicFolderId: mocks.musicFolderId } }),
    },
}));

import { isMusicFolderScopeActive, isMusicFolderScopedKey } from './music-folder-scope';

beforeEach(() => {
    mocks.musicFolderId = ['folder'];
    mocks.online = true;
});

describe('music folder scope', () => {
    it('sends lists and counts to the server, not details or playlists', () => {
        expect(isMusicFolderScopedKey(['srv', 'albums', 'list', {}])).toBe(true);
        expect(isMusicFolderScopedKey(['srv', 'songs', 'count', {}])).toBe(true);
        expect(isMusicFolderScopedKey(['srv', 'albums', 'detail', {}])).toBe(false);
        expect(isMusicFolderScopedKey(['srv', 'playlists', 'list', {}])).toBe(false);
    });

    it('is inactive without a selection and offline', () => {
        mocks.online = false;
        expect(isMusicFolderScopeActive()).toBe(false);
        mocks.online = true;
        mocks.musicFolderId = [];
        expect(isMusicFolderScopeActive()).toBe(false);
    });
});
