import { useMemo } from 'react';

import { parseTableColumns } from '/@/renderer/components/item-list/helpers/parse-table-columns';
import { ItemTableListColumnConfig } from '/@/renderer/components/item-list/types';
import { useIsMobileShell } from '/@/renderer/hooks/use-breakpoint';
import { TableColumn } from '/@/shared/types/types';

const TITLE_COLUMNS: ReadonlySet<TableColumn> = new Set([
    TableColumn.TITLE,
    TableColumn.TITLE_ARTIST,
    TableColumn.TITLE_COMBINED,
]);

export const useTableColumnModel = ({
    autoFitColumns,
    centerContainerWidth,
    columns,
    totalContainerWidth,
}: {
    autoFitColumns: boolean;
    centerContainerWidth: number;
    columns: ItemTableListColumnConfig[];
    totalContainerWidth: number;
}) => {
    // On the mobile shell drop deprioritised informational columns
    // (album, year, genre, size, etc.) so the essential title + duration
    // get the horizontal space - on a 360-480px viewport, having 6+
    // columns means everything is truncated past the point of legibility.
    // Narrow containers in the desktop shell (fullscreen queue panel, tablet
    // widths) have the same problem: autofit shrinks Title to the same share
    // as Genre or Year, so it truncates to a few letters.
    const isMobileShell = useIsMobileShell();
    const isNarrow = totalContainerWidth > 0 && totalContainerWidth < 600;
    const trimForMobile = isMobileShell || isNarrow;
    const parsedColumns = useMemo(
        () => parseTableColumns(columns, { trimForMobile }),
        [columns, trimForMobile],
    );

    const calculatedColumnWidths = useMemo(() => {
        const baseWidths = parsedColumns.map((c) => c.width);

        // When autoSizeColumns is enabled, treat unpinned widths as proportions and scale to fit container.
        // Pinned columns keep their base width so they don't get squeezed.
        if (autoFitColumns) {
            const pinnedWidth = parsedColumns.reduce(
                (sum, col, idx) => (col.pinned !== null ? sum + baseWidths[idx] : sum),
                0,
            );
            const unpinnedIndices: number[] = [];
            parsedColumns.forEach((col, idx) => {
                if (col.pinned === null) {
                    unpinnedIndices.push(idx);
                }
            });

            const unpinnedReferenceWidth = unpinnedIndices.reduce(
                (sum, idx) => sum + baseWidths[idx],
                0,
            );
            const availableForUnpinned = totalContainerWidth - pinnedWidth;

            if (unpinnedReferenceWidth === 0 || availableForUnpinned <= 0) {
                return baseWidths.map((width) => Math.round(width));
            }

            // Growing: give the spare room to the auto-size columns (Title)
            // instead of stretching every column ('#' was ~4x on ultrawide).
            const autoIdx = unpinnedIndices.filter((idx) => parsedColumns[idx].autoSize);
            if (availableForUnpinned > unpinnedReferenceWidth && autoIdx.length > 0) {
                const extraPer = (availableForUnpinned - unpinnedReferenceWidth) / autoIdx.length;
                const grown = baseWidths.map((width, idx) =>
                    Math.round(autoIdx.includes(idx) ? width + extraPer : width),
                );
                grown[autoIdx[0]] +=
                    totalContainerWidth - grown.reduce((sum, width) => sum + width, 0);
                return grown;
            }

            const scaleFactor = availableForUnpinned / unpinnedReferenceWidth;

            // Shrinking: a title column also holds the cover, so an equal share
            // leaves only a few letters. Keep a readable minimum for titles (up
            // to 40% of the space) and shrink the other columns further.
            const titleIdx = unpinnedIndices.filter((idx) =>
                TITLE_COLUMNS.has(parsedColumns[idx].id),
            );
            const titleShare = (0.4 * availableForUnpinned) / titleIdx.length;
            const titleFloors = new Map(
                titleIdx
                    .map((idx) => [idx, Math.min(baseWidths[idx], 220, titleShare)] as const)
                    .filter(([idx, floor]) => floor > baseWidths[idx] * scaleFactor),
            );
            let flooredWidth = 0;
            let flooredReferenceWidth = 0;
            titleFloors.forEach((floor, idx) => {
                flooredWidth += floor;
                flooredReferenceWidth += baseWidths[idx];
            });
            const restScaleFactor =
                (availableForUnpinned - flooredWidth) /
                (unpinnedReferenceWidth - flooredReferenceWidth);

            const scaledWidths = baseWidths.map((width, idx) => {
                if (parsedColumns[idx].pinned !== null) {
                    return Math.round(width);
                }
                return Math.round(titleFloors.get(idx) ?? width * restScaleFactor);
            });

            // Adjust for rounding errors on unpinned columns only
            const totalScaled = scaledWidths.reduce((sum, width) => sum + width, 0);
            const difference = totalContainerWidth - totalScaled;

            if (difference !== 0 && unpinnedIndices.length > 0) {
                const sortedIndices = unpinnedIndices
                    .map((idx) => ({ idx, width: scaledWidths[idx] }))
                    .sort((a, b) => b.width - a.width);

                const adjustmentPerColumn = Math.sign(difference);
                const adjustmentCount = Math.abs(difference);

                for (let i = 0; i < adjustmentCount && i < sortedIndices.length; i++) {
                    scaledWidths[sortedIndices[i].idx] += adjustmentPerColumn;
                }
            }

            return scaledWidths;
        }

        // Original behavior: distribute extra space to auto-size columns
        const distributed = baseWidths.slice();
        const unpinnedIndices: number[] = [];
        const autoUnpinnedIndices: number[] = [];

        parsedColumns.forEach((col, idx) => {
            if (col.pinned === null) {
                unpinnedIndices.push(idx);
                if (col.autoSize) {
                    autoUnpinnedIndices.push(idx);
                }
            }
        });

        if (unpinnedIndices.length === 0 || autoUnpinnedIndices.length === 0) {
            return distributed.map((width) => Math.round(width));
        }

        const unpinnedBaseTotal = unpinnedIndices.reduce((sum, idx) => sum + baseWidths[idx], 0);
        const extra = Math.max(0, centerContainerWidth - unpinnedBaseTotal);
        if (extra <= 0) {
            return distributed.map((width) => Math.round(width));
        }

        const extraPer = extra / autoUnpinnedIndices.length;
        autoUnpinnedIndices.forEach((idx) => {
            distributed[idx] = Math.round(baseWidths[idx] + extraPer);
        });

        return distributed.map((width) => Math.round(width));
    }, [autoFitColumns, centerContainerWidth, parsedColumns, totalContainerWidth]);

    const pinnedLeftColumnCount = useMemo(
        () => parsedColumns.filter((col) => col.pinned === 'left').length,
        [parsedColumns],
    );
    const pinnedRightColumnCount = useMemo(
        () => parsedColumns.filter((col) => col.pinned === 'right').length,
        [parsedColumns],
    );

    const columnCount = parsedColumns.length;
    const totalColumnCount = columnCount - pinnedLeftColumnCount - pinnedRightColumnCount;

    return useMemo(
        () => ({
            calculatedColumnWidths,
            columnCount,
            parsedColumns,
            pinnedLeftColumnCount,
            pinnedRightColumnCount,
            totalColumnCount,
        }),
        [
            calculatedColumnWidths,
            columnCount,
            parsedColumns,
            pinnedLeftColumnCount,
            pinnedRightColumnCount,
            totalColumnCount,
        ],
    );
};
