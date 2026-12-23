import { isValidElement } from 'react';
import { describe, expect, it } from 'vitest';

import { replaceURLWithHTMLLinks } from './linkify';

const links = (text: string) =>
    replaceURLWithHTMLLinks(text).flatMap((part) =>
        isValidElement<{ href: string }>(part) ? [part.props.href] : [],
    );

describe('replaceURLWithHTMLLinks', () => {
    it('keeps the whole URL, including extensions, ports and balanced brackets', () => {
        expect(links('See https://example.com/a/page.html.')).toEqual([
            'https://example.com/a/page.html',
        ]);
        expect(links('(http://x.org/File:Foo_(band).jpg)')).toEqual([
            'http://x.org/File:Foo_(band).jpg',
        ]);
        expect(links('http://a.b.co:8080/x, then more')).toEqual(['http://a.b.co:8080/x']);
        expect(links('(see example.com/q?a=1)')).toEqual(['https://example.com/q?a=1']);
    });

    it('matches regardless of case', () => {
        expect(links('HTTPS://Example.COM and Bandcamp.COM')).toEqual([
            'HTTPS://Example.COM',
            'https://Bandcamp.COM',
        ]);
    });

    it('leaves abbreviations and decimals as text', () => {
        expect(links('Vol.2 was great, e.g. track 3.14')).toEqual([]);
    });

    it('keeps the surrounding text', () => {
        const parts = replaceURLWithHTMLLinks('a bandcamp.com. b');
        expect(parts.filter((part) => typeof part === 'string')).toEqual(['a ', '. b']);
    });
});
