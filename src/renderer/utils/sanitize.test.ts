import { beforeAll, describe, expect, it, vi } from 'vitest';

import { sanitizeCss } from './sanitize';

const clean = (css: string) => sanitizeCss(`<style>${css}`);

beforeAll(() => {
    // jsdom only parses styles in the live document, not in the detached one DOMPurify builds.
    const sheet = Object.getOwnPropertyDescriptor(HTMLStyleElement.prototype, 'sheet')!;
    Object.defineProperty(HTMLStyleElement.prototype, 'sheet', {
        configurable: true,
        get(this: HTMLStyleElement) {
            const live = document.createElement('style');
            live.textContent = this.textContent;
            document.head.append(live);
            const parsed = sheet.get!.call(live);
            live.remove();
            return parsed;
        },
    });
    // jsdom also lacks CSS.escape (this stand-in only covers the characters used below) and
    // innerText, which equals textContent for the unrendered document that sanitizeCss reads.
    vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^\w-]/g, '\\$&') });
    Object.defineProperty(HTMLElement.prototype, 'innerText', {
        configurable: true,
        get(this: HTMLElement) {
            return this.textContent;
        },
    });
});

describe('sanitizeCss', () => {
    it('keeps rules in source order', () => {
        const output = clean('.a { color: red; } .a { color: blue; }');
        expect(output.indexOf('red')).toBeGreaterThan(-1);
        expect(output.indexOf('red')).toBeLessThan(output.indexOf('blue'));
    });

    it('keeps shorthands that use var()', () => {
        expect(clean('.a { margin: var(--space); }')).toContain('margin: var(--space)');
    });

    it('removes remote urls', () => {
        const output = clean(
            '.a { color: red; background-image: url("https://evil.test/a.png"); }',
        );
        expect(output).toContain('red');
        expect(output).not.toContain('evil.test');
    });

    it('forces custom properties to !important outside keyframes only', () => {
        expect(clean('.a { --x: 1; }')).toContain('--x: 1 !important');
        const frames = clean('@keyframes fade { from { --x: 1; } }');
        expect(frames).toContain('@keyframes fade{');
        expect(frames).toContain('--x: 1');
        expect(frames).not.toContain('!important');
    });

    it('escapes keyframe names so they cannot open new rules', () => {
        const output = clean('@keyframes "x{} body" { from { opacity: 0; } }');
        expect(output).not.toContain('x{}');
        expect(output).toContain('x\\{\\}\\ body');
    });
});
