import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('/@/renderer/hooks/use-breakpoint', () => ({ useIsMobileShell: () => false }));

import { useTableColumnModel } from '/@/renderer/components/item-list/item-table-list/hooks/use-table-column-model';
import { TableColumn } from '/@/shared/types/types';

const col = (id: TableColumn, width: number) => ({
    align: 'start' as const,
    autoSize: false,
    id,
    isEnabled: true,
    pinned: null,
    width,
});

const widthsAt = (columns: ReturnType<typeof col>[], totalContainerWidth: number) =>
    renderHook(() =>
        useTableColumnModel({
            autoFitColumns: true,
            centerContainerWidth: totalContainerWidth,
            columns,
            totalContainerWidth,
        }),
    ).result.current.calculatedColumnWidths;

const sum = (widths: number[]) => widths.reduce((total, width) => total + width, 0);

describe('useTableColumnModel shrinking', () => {
    it('keeps a readable title and still fills the container exactly', () => {
        const widths = widthsAt(
            [
                col(TableColumn.ROW_INDEX, 60),
                col(TableColumn.TITLE_COMBINED, 300),
                col(TableColumn.ALBUM, 300),
                col(TableColumn.GENRE, 300),
                col(TableColumn.DURATION, 100),
            ],
            644,
        );

        expect(widths[1]).toBeGreaterThanOrEqual(219);
        expect(widths[2]).toBe(widths[3]);
        expect(sum(widths)).toBe(644);
    });

    it('does not widen a title the user made narrower than the minimum', () => {
        const widths = widthsAt([col(TableColumn.TITLE, 100), col(TableColumn.ALBUM, 1000)], 700);

        expect(widths[0]).toBeGreaterThanOrEqual(99);
        expect(widths[0]).toBeLessThanOrEqual(101);
        expect(sum(widths)).toBe(700);
    });

    it('scales every column equally when the title is wide enough', () => {
        expect(widthsAt([col(TableColumn.TITLE, 600), col(TableColumn.ALBUM, 600)], 800)).toEqual([
            400, 400,
        ]);
    });
});
