import { describe, expect, it } from 'vitest';

import { dndUtils } from '/@/shared/types/drag-and-drop';

describe('dndUtils.reorderById', () => {
    const drop = (idFrom: string, edge: 'bottom' | 'top', idTo: string) =>
        dndUtils.reorderById({ edge, idFrom, idTo, list: ['a', 'b', 'c', 'd'] }).join('');

    it('places the item before the row when dropped on its top edge', () => {
        expect(drop('a', 'top', 'c')).toBe('bacd');
        expect(drop('d', 'top', 'b')).toBe('adbc');
    });

    it('places the item after the row when dropped on its bottom edge', () => {
        expect(drop('a', 'bottom', 'c')).toBe('bcad');
        expect(drop('d', 'bottom', 'b')).toBe('abdc');
    });

    it('changes nothing when dropped on the edge it already touches', () => {
        expect(drop('a', 'top', 'b')).toBe('abcd');
        expect(drop('b', 'bottom', 'a')).toBe('abcd');
    });
});
