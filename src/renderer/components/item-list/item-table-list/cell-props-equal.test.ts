// The INNER ItemTableListColumn memo must compare dataVersion — the factory
// wrappers re-render on a bump, but if this comparator bails the bump never
// reaches the actual cell. Its prevItem/nextItem check reads the SAME live
// map twice and always agrees, so without dataVersion every cell that
// mounted before its page's data landed froze as a skeleton forever
// (playlists table, device 2026-06-10).

import { describe, expect, it } from 'vitest';

import { itemTableListColumnPropsEqual } from '/@/renderer/components/item-list/item-table-list/item-table-list-column';
import { TableColumn } from '/@/shared/types/types';

describe('itemTableListColumnPropsEqual', () => {
    it('ignores a rebuilt style object but reports any changed display setting', () => {
        const base = {
            ariaAttributes: { role: 'gridcell' },
            cellPadding: 'sm',
            columnIndex: 0,
            enableAlternateRowColors: false,
            rowIndex: 0,
            style: { height: 30, transform: 'translate(0px, 30px)' },
        };
        const equal = (overrides: object) =>
            itemTableListColumnPropsEqual(base as never, { ...base, ...overrides } as never);

        expect(equal({ ariaAttributes: { role: 'gridcell' }, style: { ...base.style } })).toBe(
            true,
        );
        expect(equal({ style: { ...base.style, transform: 'translate(0px, 60px)' } })).toBe(false);
        expect(equal({ enableAlternateRowColors: true })).toBe(false);
        expect(equal({ cellPadding: 'xl' })).toBe(false);
        expect(equal({ albumGroupImageSize: 96 })).toBe(false);
    });

    it('reports inequality when only dataVersion changed', () => {
        const backing = new Map<number, { name: string }>([[0, { name: 'x' }]]);
        const base = {
            columnIndex: 0,
            columns: [{ id: TableColumn.TITLE }],
            data: [null],
            dataVersion: 0,
            getRowItem: (rowIndex: number) => backing.get(rowIndex),
            rowIndex: 0,
            style: { height: 30 },
        } as never;
        expect(itemTableListColumnPropsEqual(base, { ...(base as object) } as never)).toBe(true);
        expect(
            itemTableListColumnPropsEqual(base, {
                ...(base as object),
                dataVersion: 1,
            } as never),
        ).toBe(false);
    });
});
