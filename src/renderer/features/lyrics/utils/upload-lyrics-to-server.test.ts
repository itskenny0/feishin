import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('/@/renderer/api/jellyfin/jellyfin-api', () => ({ createAuthHeader: () => 'auth' }));
vi.mock('/@/renderer/utils/normalize-server-url', () => ({
    getServerUrl: () => 'http://server',
}));

import { uploadLyricsToServer } from '/@/renderer/features/lyrics/utils/upload-lyrics-to-server';

describe('uploadLyricsToServer', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('writes LRC lines for lyrics cached in the old tuple format', async () => {
        const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => ({ ok: true }));
        vi.stubGlobal('fetch', fetchMock);

        await uploadLyricsToServer({
            itemId: 'song-1',
            lyrics: {
                artist: 'a',
                lyrics: [
                    [61_500, 'second'],
                    [1_000, 'first'],
                ] as never,
                name: 'n',
                remote: false,
                source: 's',
            },
            server: { credential: 'token' } as never,
        });

        expect(fetchMock.mock.calls[0][1].body).toBe('[00:01.00]first\n[01:01.50]second');
    });
});
