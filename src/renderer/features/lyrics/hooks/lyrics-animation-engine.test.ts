import { describe, expect, it } from 'vitest';

import { buildLyricsDataFromDom } from '/@/renderer/features/lyrics/hooks/lyrics-animation-engine';

describe('buildLyricsDataFromDom', () => {
    it('takes the lines of its own view when another view renders the same ids', () => {
        document.body.innerHTML = `
            <div id="live"><div id="lyric-0"></div></div>
            <div id="preview"><div id="lyric-0"></div></div>`;
        const preview = document.getElementById('preview')!;

        const data = buildLyricsDataFromDom({
            container: preview,
            lineIdPrefix: 'lyric',
            lyrics: [{ startMs: 1000, text: 'line' }],
        });

        expect(data?.lines[0].element.parentElement).toBe(preview);
    });
});
