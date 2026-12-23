import { describe, expect, it } from 'vitest';

import { mergeArtwork } from './utils';

const art = { data: 'aaaa', mimeType: 'image/png' };

describe('mergeArtwork', () => {
    it('reports none, common and mixed, counting files without art', () => {
        expect(mergeArtwork(['a', 'b'], {}).kind).toBe('none');
        expect(mergeArtwork(['a', 'b'], { a: art, b: { ...art } })).toEqual({
            artwork: art,
            kind: 'common',
        });
        expect(mergeArtwork(['a', 'b'], { b: art }).kind).toBe('mixed');
        expect(mergeArtwork(['a', 'b'], { a: art }).kind).toBe('mixed');
        expect(mergeArtwork(['a', 'b'], { a: art, b: { ...art, data: 'bbbb' } }).kind).toBe(
            'mixed',
        );
    });
});
