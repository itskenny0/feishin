import { describe, expect, it } from 'vitest';

import {
    mergeGradients,
    uniqueGradientName,
} from '/@/renderer/features/visualizer/components/audiomotionanalyzer/gradients';

describe('custom gradient names', () => {
    it('never repeats a name when a pasted or preset list holds an existing gradient', () => {
        const merged = mergeGradients(
            [
                { dir: 'v', name: 'Mine' },
                { dir: 'v', name: 'Other' },
            ],
            [{ dir: 'h', name: 'Mine' }],
        );

        expect(merged).toEqual([
            { dir: 'h', name: 'Mine' },
            { dir: 'v', name: 'Other' },
        ]);
    });

    it('numbers a name that a built-in or custom gradient already has', () => {
        expect(uniqueGradientName('classic', [])).toBe('classic (1)');
        expect(uniqueGradientName('Mine', ['Mine', 'Mine (1)'])).toBe('Mine (2)');
        expect(uniqueGradientName('Mine (2)', ['Mine (2)'])).toBe('Mine (1)');
        expect(uniqueGradientName('Fresh', ['Mine'])).toBe('Fresh');
    });
});
