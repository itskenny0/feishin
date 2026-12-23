import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearConsoleBuffer, formatConsoleBuffer, installConsoleCapture } from './console-capture';
import { logger } from './logger';

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    clearConsoleBuffer();
});

describe('logger', () => {
    it('prints errors in meta with their message, at their own level', () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});

        logger.error('Failed', { error: new Error('boom') });
        vi.advanceTimersByTime(200);

        expect(error.mock.calls[0][1]).toMatchObject({ error: { message: 'boom' } });
    });

    it('flushes a fast-repeating message and then leaves no timer running', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

        for (let i = 0; i < 4; i++) {
            logger.warn('retrying');
            vi.advanceTimersByTime(60);
        }

        expect(warn.mock.calls[0][0]).toContain('retrying (x4)');
        expect(vi.getTimerCount()).toBe(0);
    });

    it('does not throw on circular meta', () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const circular: Record<string, unknown> = {};
        circular.self = circular;

        expect(() => logger.warn('loop', circular)).not.toThrow();
        vi.advanceTimersByTime(200);
    });
});

describe('console capture', () => {
    it('strips colour codes and keeps credentials of a nested request error out', () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        installConsoleCapture();
        const error = Object.assign(new Error('401'), {
            toJSON: () => ({ headers: { Authorization: 'Token="SECRET1"' } }),
        });

        console.error('\x1B[38;2;255;100;100mERROR\x1B[0m', { error });
        console.error(JSON.stringify({ Authorization: 'MediaBrowser Token="SECRET2"' }));

        const copied = formatConsoleBuffer();
        expect(copied).toContain('ERROR');
        expect(copied).not.toContain('\x1B');
        expect(copied).not.toContain('SECRET');
        expect(copied).toContain('"message": "401"');
    });
});
