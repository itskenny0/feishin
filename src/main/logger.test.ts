// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ ipcMain: { handle: () => {}, on: () => {} } }));
vi.mock('electron-log/main', () => ({
    default: { initialize: () => {}, transports: { console: {}, file: {} } },
}));
vi.mock('/@/main/utils/zip', () => ({ createZipBuffer: vi.fn() }));

import { redactUrlCredentials } from './logger';

describe('redactUrlCredentials', () => {
    it('redacts Jellyfin and Subsonic credentials and keeps the rest of the URL', () => {
        expect(
            redactUrlCredentials(
                'URL: http://nas:8096/audio/1/stream.mp3?static=true&apiKey=abc123&playSessionId=9, MimeType: audio/mpeg',
            ),
        ).toBe(
            'URL: http://nas:8096/audio/1/stream.mp3?static=true&apiKey=[Redacted]&playSessionId=9, MimeType: audio/mpeg',
        );
        expect(
            redactUrlCredentials('"http://nas/rest/stream.view?u=me&amp;s=salt&amp;t=hash&id=5"'),
        ).toBe('"http://nas/rest/stream.view?u=me&amp;s=[Redacted]&amp;t=[Redacted]&id=5"');
    });
});
