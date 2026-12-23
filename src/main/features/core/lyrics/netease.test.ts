// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

vi.mock('.', () => ({ LyricSource: {} }));
vi.mock('../settings', () => ({ store: { get: () => undefined } }));
vi.mock('/@/main/logger', () => ({ default: { error: vi.fn() } }));

import { hasUsableLyricContent } from './netease';

const CREDITS = '[00:00.000] 作词 : Adele Adkins\n[00:01.000] 作曲：Greg Kurstin\n';

describe('hasUsableLyricContent', () => {
    it('ignores Chinese credit lines above lyrics in another language', () => {
        const lyrics = "[00:06.0]Hello, it's me\n[00:11.0]I was wondering";
        expect(hasUsableLyricContent(CREDITS + lyrics)).toBe(true);
        expect(hasUsableLyricContent(lyrics)).toBe(true);
    });

    it.each([
        ['a placeholder', '[00:00.0]纯音乐，请欣赏'],
        ['a placeholder with credits', `${CREDITS}[00:05.0]纯音乐，请欣赏`],
        ['credits only', CREDITS],
        ['Chinese lyrics', `${CREDITS}[00:29.0]故事的小黄花\n[00:32.0]从出生那年就飘着`],
    ])('rejects %s', (_name, lrc) => {
        expect(hasUsableLyricContent(lrc)).toBe(false);
    });
});
