import { ReactNode } from 'react';

// Inspired by https://github.com/navidrome/navidrome/blob/c530ccf13854e3a840ddf63eef5e2323fbe2827d/ui/src/common/AnchorMe.js
// A URL with a scheme, or a bare host ending in an alphabetic label of 2+ letters
// (so "e.g", "Vol.2" and "3.14" stay text), then an optional port and path.
const URL_REGEX =
    /(?:https?:\/\/[\w-]{1,63}(?:\.[\w-]{1,63})+|(?:[\w-]{1,63}\.)+[a-z]{2,24}(?![\w-]))(?::\d+)?(?:[/?#]\S*)?/gi;

// Sentence punctuation and closing brackets after a URL are not part of it,
// except a ")" that closes a "(" inside the URL.
const trimTrailingPunctuation = (match: string) => {
    let link = match.replace(/[.,;:!?'")\]]+$/, '');
    while (match[link.length] === ')' && link.split('(').length > link.split(')').length) {
        link += ')';
    }
    return link;
};

export const replaceURLWithHTMLLinks = (text: string) => {
    // matchAll works on a copy, so the shared regex keeps no lastIndex state.
    const matches = text.matchAll(URL_REGEX);
    const elements: (ReactNode | string)[] = [];
    let lastIndex = 0;

    for (const match of matches) {
        const position = match.index!;

        if (position > lastIndex) {
            elements.push(text.substring(lastIndex, position));
        }

        const link = trimTrailingPunctuation(match[0]);
        const prefix = /^https?:\/\//i.test(link) ? '' : 'https://';
        elements.push(
            <a href={prefix + link} key={lastIndex} rel="noopener noreferrer" target="_blank">
                {link}
            </a>,
        );

        lastIndex = position + link.length;
    }

    if (text.length > lastIndex) {
        elements.push(text.substring(lastIndex));
    }

    return elements;
};
