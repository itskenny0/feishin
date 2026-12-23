import {
    attachClosestEdge,
    type Edge,
    extractClosestEdge,
} from '@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge';
import { combine } from '@atlaskit/pragmatic-drag-and-drop/combine';
import {
    draggable,
    dropTargetForElements,
} from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { disableNativeDragPreview } from '@atlaskit/pragmatic-drag-and-drop/element/disable-native-drag-preview';
import { useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import throttle from 'lodash/throttle';
import { AnimatePresence } from 'motion/react';
import { useOverlayScrollbars } from 'overlayscrollbars-react';
import {
    createElement,
    Fragment,
    memo,
    type ReactElement,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { generatePath, Link } from 'react-router';
import { List, RowComponentProps, useDynamicRowHeight, useListRef } from 'react-window-v2';

import styles from './item-detail-list.module.css';

import { ItemCardControls } from '/@/renderer/components/item-card/item-card-controls';
import { ItemImage } from '/@/renderer/components/item-image/item-image';
import { getDraggedItems } from '/@/renderer/components/item-list/helpers/get-dragged-items';
import { isRowPlayControlColumn } from '/@/renderer/components/item-list/helpers/get-row-play-control-column';
import { useDefaultItemListControls } from '/@/renderer/components/item-list/helpers/item-list-controls';
import {
    ItemListStateActions,
    ItemListStateItemWithRequiredProperties,
    useItemDraggingState,
    useItemListState,
    useItemSelectionState,
} from '/@/renderer/components/item-list/helpers/item-list-state';
import { parseTableColumns } from '/@/renderer/components/item-list/helpers/parse-table-columns';
import { useListHotkeys } from '/@/renderer/components/item-list/helpers/use-list-hotkeys';
import { getDetailListCellComponent } from '/@/renderer/components/item-list/item-detail-list/columns';
import {
    getTrackColumnFixed,
    isNoHorizontalPaddingColumn,
    shouldShowHoverOnlyColumnContent,
} from '/@/renderer/components/item-list/item-detail-list/utils';
import {
    pickTableColumns,
    SONG_TABLE_COLUMNS,
} from '/@/renderer/components/item-list/item-table-list/default-columns';
import { useItemDragDropState } from '/@/renderer/components/item-list/item-table-list/hooks/use-item-drag-drop-state';
import { columnLabelMap } from '/@/renderer/components/item-list/item-table-list/item-table-list-column';
import { ItemControls, ItemTableListColumnConfig } from '/@/renderer/components/item-list/types';
import {
    JOINED_ARTISTS_MUTED_PROPS,
    JoinedArtists,
} from '/@/renderer/features/albums/components/joined-artists';
import { usePlayer } from '/@/renderer/features/player/context/player-context';
import { useSongListQuery } from '/@/renderer/features/songs/queries/songs-queries';
import { useDragDrop } from '/@/renderer/hooks/use-drag-drop';
import { useLongPress } from '/@/renderer/hooks/use-long-press';
import { AppRoute } from '/@/renderer/router/routes';
import { useSettingsStore, useShowFavorites, useShowRatings } from '/@/renderer/store';
import { useShowFilesystemNameForAlbums } from '/@/renderer/store/settings.store';
import { formatDurationString, formatPartialIsoDateUTC } from '/@/renderer/utils';
import { SEPARATOR_STRING } from '/@/shared/api/utils';
import { ExplicitIndicator } from '/@/shared/components/explicit-indicator/explicit-indicator';
import { Skeleton } from '/@/shared/components/skeleton/skeleton';
import { useDoubleClick } from '/@/shared/hooks/use-double-click';
import { useFocusWithin } from '/@/shared/hooks/use-focus-within';
import { useMergedRef } from '/@/shared/hooks/use-merged-ref';
import { Album, LibraryItem, Song, SongListSort, SortOrder } from '/@/shared/types/domain-types';
import { dndUtils, DragData, DragOperation, DragTarget } from '/@/shared/types/drag-and-drop';
import { ItemListKey, Play, TableColumn } from '/@/shared/types/types';
import { lastPathSegment } from '/@/shared/utils/album-folder-from-path';

const DEFAULT_ROW_HEIGHT = 300;

const SKELETON_TRACK_ROW_COUNT = 6;

// Columns whose rendered content actually depends on the row's hover state
// (hover-only reveal columns + interactive columns that toggle `readOnly` on
// hover). Only these cells receive the live `isRowHovered` prop; every other
// (static) cell is fed a constant so its `memo` survives row hover changes and
// the whole album table no longer re-renders on each mouse enter/leave.
const HOVER_DEPENDENT_COLUMNS = new Set<TableColumn>([
    TableColumn.ACTIONS,
    TableColumn.ALBUM_ARTIST,
    TableColumn.ARTIST,
    TableColumn.GENRE,
    TableColumn.USER_FAVORITE,
    TableColumn.USER_RATING,
]);

interface ItemDetailListProps {
    currentPage?: number;
    data?: unknown[];
    enableHeader?: boolean;
    getItem?: (index: number) => unknown;
    internalState?: ItemListStateActions;
    itemCount?: number;
    items?: unknown[];
    listKey?: ItemListKey;
    onColumnReordered?: (
        columnIdFrom: TableColumn,
        columnIdTo: TableColumn,
        edge: 'bottom' | 'left' | 'right' | 'top' | null,
    ) => void;
    onColumnResized?: (columnId: TableColumn, width: number) => void;
    onRangeChanged?: (range: { startIndex: number; stopIndex: number }) => Promise<void> | void;
    onScrollEnd?: (rowIndex: number) => void;
    onSongRowDoubleClick?: (params: {
        index: number;
        internalState: ItemListStateActions;
        item: Song;
    }) => void;
    overrideControls?: Partial<ItemControls>;
    rowHeight?: number;
    // Row index as reported by onScrollEnd, not pixels: row heights are dynamic.
    scrollOffset?: number;
    songsByAlbumId?: Record<string, Song[]>;
    tableId?: string;
}

interface RowData {
    columnWidthPercents: number[];
    controls?: ItemControls;
    data: unknown[];
    defaultRowHeight: number;
    enableAlternateRowColors: boolean;
    enableHorizontalBorders: boolean;
    enableRowHoverHighlight: boolean;
    enableVerticalBorders: boolean;
    getItem?: (index: number) => unknown;
    internalState: ItemListStateActions;
    onSongRowDoubleClick?: (params: {
        index: number;
        internalState: ItemListStateActions;
        item: Song;
    }) => void;
    registerSongs: (albumId: string, songs: Song[]) => void;
    songsByAlbumId?: Record<string, Song[]>;
    trackColumns: ItemTableListColumnConfig[];
    trackTableSize: 'compact' | 'default' | 'large';
}

interface TrackRowProps {
    albumSongs: Song[];
    columns: ItemTableListColumnConfig[];
    columnWidthPercents: number[];
    controls?: ItemControls;
    enableAlternateRowColors: boolean;
    enableHorizontalBorders: boolean;
    enableRowHoverHighlight: boolean;
    enableVerticalBorders: boolean;
    internalState: ItemListStateActions;
    isSongsLoading?: boolean;
    onSongRowDoubleClick?: (params: {
        index: number;
        internalState: ItemListStateActions;
        item: Song;
    }) => void;
    rowIndex: number;
    size: 'compact' | 'default' | 'large';
    song: Song;
}

const textAlignFromAlign = (align: ItemTableListColumnConfig['align']) =>
    align === 'start' ? 'left' : align === 'end' ? 'right' : 'center';

interface TrackCellProps {
    col: ItemTableListColumnConfig;
    colIndex: number;
    columns: ItemTableListColumnConfig[];
    columnsLength: number;
    columnWidthPercent: number;
    controls?: ItemControls;
    enableVerticalBorders: boolean;
    internalState: ItemListStateActions;
    isRowHovered: boolean;
    isSongsLoading?: boolean;
    rowIndex: number;
    size: 'compact' | 'default' | 'large';
    song: Song;
}

const TrackCell = memo(
    ({
        col,
        colIndex,
        columns,
        columnsLength,
        columnWidthPercent,
        controls,
        enableVerticalBorders,
        internalState,
        isRowHovered,
        isSongsLoading,
        rowIndex,
        size,
        song,
    }: TrackCellProps) => {
        const { fixedWidth, isFixedColumn } = getTrackColumnFixed(col.id);
        const style: React.CSSProperties = {
            flex: isFixedColumn ? `0 0 ${fixedWidth}px` : `${columnWidthPercent} 1 0`,
            minWidth: isFixedColumn ? fixedWidth : 0,
            textAlign: textAlignFromAlign(col.align),
        };
        const isTitleColumn = col.id === TableColumn.TITLE;
        const isImageColumn = col.id === TableColumn.IMAGE;
        const isIconActionColumn = isNoHorizontalPaddingColumn(col.id);
        const isPlayControlColumn = isRowPlayControlColumn(col.id, columns);
        const showHoverContent = shouldShowHoverOnlyColumnContent(col.id, isRowHovered, song);

        const content = isSongsLoading
            ? null
            : showHoverContent
              ? createElement(getDetailListCellComponent(col.id), {
                    columnId: col.id,
                    columns,
                    controls,
                    internalState,
                    isRowHovered,
                    rowIndex,
                    size,
                    song,
                })
              : ' ';

        const isLastColumn = colIndex === columnsLength - 1;

        return (
            <div
                className={clsx(styles.trackCell, {
                    [styles.trackCellImage]: isImageColumn,
                    [styles.trackCellMuted]: !isTitleColumn,
                    [styles.trackCellNoHPadding]: isIconActionColumn,
                    [styles.trackCellPlayControl]: isPlayControlColumn,
                    [styles.trackCellVerticalBorderVisible]: enableVerticalBorders && !isLastColumn,
                    [styles.trackCellWithVerticalBorder]: !isLastColumn,
                })}
                role="cell"
                style={style}
            >
                {content}
            </div>
        );
    },
);

TrackCell.displayName = 'TrackCell';

const TrackRow = memo(
    ({
        albumSongs,
        columns,
        columnWidthPercents,
        controls,
        enableAlternateRowColors,
        enableHorizontalBorders,
        enableRowHoverHighlight,
        enableVerticalBorders,
        internalState,
        isSongsLoading,
        onSongRowDoubleClick,
        rowIndex,
        size,
        song,
    }: TrackRowProps) => {
        const playerContext = usePlayer();
        const { dragRef, isDragging } = useItemDragDropState<HTMLDivElement>({
            enableDrag: true,
            internalState,
            isDataRow: true,
            item: song,
            itemType: LibraryItem.SONG,
            playerContext,
        });
        const [isRowHovered, setIsRowHovered] = useState(false);
        const isSelected = useItemSelectionState(internalState, song.id);

        const handleDoubleClick = useCallback(
            (e: React.MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                if (onSongRowDoubleClick) {
                    onSongRowDoubleClick({
                        index: internalState.findItemIndex(song.id),
                        internalState,
                        item: song,
                    });
                    return;
                }
                if (controls?.onDoubleClick) {
                    controls.onDoubleClick({
                        event: e,
                        index: internalState.findItemIndex(song.id),
                        internalState,
                        item: song,
                        itemType: LibraryItem.SONG,
                    });
                    return;
                }
                if (isSongsLoading || albumSongs.length === 0) return;
                internalState.setSelected([song]);
                playerContext.addToQueueByData(albumSongs, Play.NOW, song.id);
            },
            [
                albumSongs,
                controls,
                internalState,
                isSongsLoading,
                onSongRowDoubleClick,
                playerContext,
                song,
            ],
        );

        const handleRowClick = useCallback(
            (e: React.MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                if (e.ctrlKey || e.metaKey) {
                    internalState.toggleSelected(song);
                } else if (e.shiftKey) {
                    const selectedItems = internalState.getSelected();
                    const lastSelectedItem = selectedItems[selectedItems.length - 1];

                    if (
                        lastSelectedItem &&
                        typeof lastSelectedItem === 'object' &&
                        lastSelectedItem !== null
                    ) {
                        const data = internalState.getData();
                        const validData = data.filter((d) => d && typeof d === 'object');
                        const lastRowId = internalState.extractRowId(lastSelectedItem);
                        if (!lastRowId) {
                            internalState.setSelected([song]);
                            return;
                        }
                        const lastIndex = internalState.findItemIndex(lastRowId);
                        const currentIndex = internalState.findItemIndex(song.id);

                        if (lastIndex !== -1 && currentIndex !== -1) {
                            const startIndex = Math.min(lastIndex, currentIndex);
                            const stopIndex = Math.max(lastIndex, currentIndex);
                            const rangeItems: ItemListStateItemWithRequiredProperties[] = [];
                            for (let i = startIndex; i <= stopIndex; i++) {
                                const rangeItem = validData[i];
                                if (
                                    rangeItem &&
                                    typeof rangeItem === 'object' &&
                                    '_serverId' in rangeItem &&
                                    '_itemType' in rangeItem
                                ) {
                                    const rangeRowId = internalState.extractRowId(rangeItem);
                                    if (rangeRowId) {
                                        rangeItems.push(
                                            rangeItem as ItemListStateItemWithRequiredProperties,
                                        );
                                    }
                                }
                            }
                            const currentSelected = internalState.getSelected();
                            const newSelected = [
                                ...currentSelected.filter(
                                    (
                                        selectedItem,
                                    ): selectedItem is ItemListStateItemWithRequiredProperties =>
                                        typeof selectedItem === 'object' && selectedItem !== null,
                                ),
                            ];
                            rangeItems.forEach((rangeItem) => {
                                const rangeRowId = internalState.extractRowId(rangeItem);
                                if (
                                    rangeRowId &&
                                    !newSelected.some(
                                        (selected) =>
                                            internalState.extractRowId(selected) === rangeRowId,
                                    )
                                ) {
                                    newSelected.push(rangeItem);
                                }
                            });
                            internalState.setSelected(newSelected);
                        } else {
                            internalState.setSelected([song]);
                        }
                    } else {
                        internalState.setSelected([song]);
                    }
                } else {
                    const selected = internalState.getSelected();
                    const onlyThisSelected =
                        selected.length === 1 &&
                        internalState.extractRowId(selected[0]) === song.id;
                    internalState.setSelected(onlyThisSelected ? [] : [song]);
                }
            },
            [internalState, song],
        );

        const handleClick = useDoubleClick({
            onDoubleClick: handleDoubleClick,
            onSingleClick: handleRowClick,
        });

        const handleContextMenu = useCallback(
            (event: React.MouseEvent<HTMLDivElement>) => {
                if (isSongsLoading || !controls?.onMore) return;
                event.preventDefault();
                const index = internalState.findItemIndex(song.id);
                controls.onMore({
                    event,
                    index,
                    internalState,
                    item: song,
                    itemType: LibraryItem.SONG,
                });
            },
            [controls, internalState, isSongsLoading, song],
        );

        // 500ms long-press → contextmenu on touch. Native synth of the
        // contextmenu event from long-press isn't reliable inside the
        // Android Capacitor WebView for these table rows, so we wire it
        // explicitly. PointerEvent extends MouseEvent — pass-through cast
        // keeps the existing handler shape intact.
        const longPressHandlers = useLongPress({
            onLongPress: (event) =>
                handleContextMenu(event as unknown as React.MouseEvent<HTMLDivElement>),
        });

        return (
            <div
                {...longPressHandlers}
                className={clsx(styles.trackRow, {
                    [styles.trackRowAlternateEven]: enableAlternateRowColors && rowIndex % 2 === 0,
                    [styles.trackRowAlternateOdd]: enableAlternateRowColors && rowIndex % 2 === 1,
                    [styles.trackRowDragging]: isDragging,
                    [styles.trackRowHorizontalBorderVisible]:
                        enableHorizontalBorders && rowIndex > 0,
                    [styles.trackRowHoverHighlightEnabled]: enableRowHoverHighlight,
                    [styles.trackRowSelected]: isSelected,
                    [styles.trackRowSizeCompact]: size === 'compact',
                    [styles.trackRowSizeDefault]: size === 'default',
                    [styles.trackRowSizeLarge]: size === 'large',
                    [styles.trackRowWithHorizontalBorder]: rowIndex > 0,
                })}
                onClick={handleClick}
                onContextMenu={handleContextMenu}
                onMouseEnter={() => setIsRowHovered(true)}
                onMouseLeave={() => setIsRowHovered(false)}
                ref={dragRef ?? undefined}
                role="row"
            >
                {columns.map((col, colIndex) => (
                    <TrackCell
                        col={col}
                        colIndex={colIndex}
                        columns={columns}
                        columnsLength={columns.length}
                        columnWidthPercent={columnWidthPercents[colIndex] ?? 0}
                        controls={controls}
                        enableVerticalBorders={enableVerticalBorders}
                        internalState={internalState}
                        // Only hover-dependent columns receive the live hover
                        // state; static cells get a constant `false` so their
                        // `memo` survives row hover and the album table doesn't
                        // re-render on every mouse enter/leave.
                        isRowHovered={HOVER_DEPENDENT_COLUMNS.has(col.id) ? isRowHovered : false}
                        isSongsLoading={isSongsLoading}
                        key={col.id}
                        rowIndex={rowIndex}
                        size={size}
                        song={song}
                    />
                ))}
            </div>
        );
    },
);

TrackRow.displayName = 'TrackRow';

interface MetadataSectionProps {
    controls?: ItemControls;
    internalState: ItemListStateActions;
    item: Album;
}

const MetadataSection = memo(
    ({ controls, internalState, item }: MetadataSectionProps) => {
        const { t } = useTranslation();
        const showRatings = useShowRatings();
        const useFsForAlbums = useShowFilesystemNameForAlbums();
        const showFavorites = useShowFavorites();
        const [isImageHovered, setIsImageHovered] = useState(false);
        const [isMetadataHovered, setIsMetadataHovered] = useState(false);

        const displayName =
            (useFsForAlbums && item?._itemType === LibraryItem.ALBUM
                ? lastPathSegment(item?.path)
                : null) ||
            item?.name ||
            '';

        const getId = useCallback(() => {
            const draggedItems = getDraggedItems(item, internalState, false);
            return draggedItems.map((i) => i.id);
        }, [item, internalState]);

        const getItem = useCallback(() => {
            return getDraggedItems(item, internalState, false);
        }, [item, internalState]);

        const onDragStart = useCallback(() => {
            const draggedItems = getDraggedItems(item, internalState, false);
            internalState?.setDragging(draggedItems);
        }, [item, internalState]);

        const onDrop = useCallback(() => {
            internalState?.setDragging([]);
        }, [internalState]);

        const drag = useMemo(() => {
            const playlistSongs = (item as { _playlistSongs?: Song[] })._playlistSongs;
            if (playlistSongs && playlistSongs.length > 0) {
                return {
                    getId,
                    getItem: () => playlistSongs,
                    itemType: LibraryItem.SONG,
                    onDragStart,
                    onDrop,
                    operation: [DragOperation.ADD],
                    target: DragTarget.SONG,
                };
            }

            return {
                getId,
                getItem,
                itemType: item._itemType,
                onDragStart,
                onDrop,
                operation: [DragOperation.ADD],
                target: DragTarget.ALBUM,
            };
        }, [getId, getItem, item, onDragStart, onDrop]);

        const { isDragging: isDraggingLocal, ref: dragRef } = useDragDrop<HTMLDivElement>({
            drag,
            isEnabled: !!item,
        });
        const isDraggingState = useItemDraggingState(internalState, item.id);
        const isDragging = isDraggingState || isDraggingLocal;

        const handleLinkDragStart = useCallback((e: React.DragEvent<HTMLAnchorElement>) => {
            e.preventDefault();
            e.stopPropagation();
        }, []);

        const isFavorite = item.userFavorite ?? false;
        const userRating = item.userRating ?? null;
        const hasRating = showRatings && userRating !== null && userRating > 0;

        const metadataExtra = useMemo(() => {
            const parts: Array<{ content: React.ReactNode; key: string }> = [];
            let releaseStr = '';
            if (item.releaseDate) {
                if (item.originalDate && item.originalDate !== item.releaseDate) {
                    releaseStr = `${formatPartialIsoDateUTC(item.originalDate)}${SEPARATOR_STRING}${formatPartialIsoDateUTC(item.releaseDate)}`;
                } else {
                    releaseStr = formatPartialIsoDateUTC(item.releaseDate);
                }
            } else if (item.releaseYear != null) {
                releaseStr = String(item.releaseYear);
            }
            if (releaseStr) parts.push({ content: releaseStr, key: 'release' });
            const songCount = item.songCount ?? 0;
            const duration = item.duration ?? 0;
            const tracksAndDurationParts: string[] = [];
            if (songCount > 0) {
                tracksAndDurationParts.push(t('entity.trackWithCount', { count: songCount }));
            }
            if (duration > 0) {
                tracksAndDurationParts.push(formatDurationString(duration));
            }
            const tracksAndDuration = tracksAndDurationParts.join(SEPARATOR_STRING);
            if (tracksAndDuration) {
                parts.push({ content: tracksAndDuration, key: 'tracks' });
            }
            const genres = item.genres?.filter((g) => g.name) ?? [];
            if (genres.length > 0) {
                parts.push({
                    content: genres.map((genre, i) => (
                        <Fragment key={genre.id}>
                            {i > 0 && ', '}
                            <Link
                                className={styles.metadataLink}
                                to={generatePath(AppRoute.LIBRARY_GENRES_DETAIL, {
                                    genreId: genre.id,
                                })}
                            >
                                {genre.name}
                            </Link>
                        </Fragment>
                    )),
                    key: 'genres',
                });
            }
            return parts.length > 0 ? parts : null;
        }, [item, t]);

        const hasArtist =
            (item.albumArtistName?.trim()?.length ?? 0) > 0 || (item.albumArtists?.length ?? 0) > 0;

        return (
            <div
                className={styles.metadata}
                onMouseEnter={() => setIsMetadataHovered(true)}
                onMouseLeave={() => setIsMetadataHovered(false)}
            >
                <div
                    className={clsx(styles.imageWrapperOuter, {
                        [styles.imageWrapperDragging]: isDragging,
                    })}
                    ref={dragRef ?? undefined}
                >
                    <Link
                        className={styles.imageWrapper}
                        draggable={false}
                        onDragStart={handleLinkDragStart}
                        onMouseEnter={() => setIsImageHovered(true)}
                        onMouseLeave={() => setIsImageHovered(false)}
                        state={{ item }}
                        to={generatePath(AppRoute.LIBRARY_ALBUMS_DETAIL, {
                            albumId: item.id,
                        })}
                    >
                        <ItemImage
                            blurHash={item.blurHash}
                            className={styles.image}
                            dominantColor={item.dominantColor}
                            explicitStatus={item.explicitStatus}
                            id={item.imageId}
                            itemType={item._itemType}
                            serverId={item._serverId}
                            src={item.imageUrl}
                            thumbHash={item.thumbHash}
                            type="itemCard"
                        />
                        {showFavorites && isFavorite && <div className={styles.favoriteBadge} />}
                        {hasRating && <div className={styles.ratingBadge}>{userRating}</div>}
                        <AnimatePresence>
                            {controls && isImageHovered && (
                                <ItemCardControls
                                    controls={controls}
                                    enableExpansion={false}
                                    internalState={internalState}
                                    item={item}
                                    itemType={item._itemType}
                                    showFavorite={showFavorites}
                                    showRating={true}
                                    type="compact"
                                />
                            )}
                        </AnimatePresence>
                    </Link>
                </div>
                <Link
                    className={styles.title}
                    state={{ item }}
                    to={generatePath(AppRoute.LIBRARY_ALBUMS_DETAIL, {
                        albumId: item.id,
                    })}
                >
                    <ExplicitIndicator explicitStatus={item.explicitStatus} />
                    {displayName}
                </Link>
                <div className={styles.artist}>
                    {!hasArtist ? (
                        <>&nbsp;</>
                    ) : (
                        <JoinedArtists
                            artistName={item.albumArtistName ?? ''}
                            artists={item.albumArtists ?? []}
                            linkProps={JOINED_ARTISTS_MUTED_PROPS.linkProps}
                            readOnly={!isMetadataHovered}
                            rootTextProps={JOINED_ARTISTS_MUTED_PROPS.rootTextProps}
                        />
                    )}
                </div>
                {metadataExtra && metadataExtra.length > 0 && (
                    <div className={styles.metadataExtra}>
                        {metadataExtra.map((part) => (
                            <div
                                className={clsx(styles.metadataLine, {
                                    [styles.metadataLineClamp2]: part.key === 'genres',
                                })}
                                key={part.key}
                            >
                                {part.content}
                            </div>
                        ))}
                    </div>
                )}
            </div>
        );
    },
    (prev, next) => prev.item === next.item,
);

MetadataSection.displayName = 'MetadataSection';

interface ItemDetailSkeletonRowProps {
    defaultRowHeight: number;
    enableAlternateRowColors: boolean;
    enableHorizontalBorders: boolean;
    enableVerticalBorders: boolean;
    trackTableSize: 'compact' | 'default' | 'large';
}

const ItemDetailSkeletonRow = memo(
    ({
        defaultRowHeight,
        enableAlternateRowColors,
        enableHorizontalBorders,
        enableVerticalBorders,
        trackTableSize,
    }: ItemDetailSkeletonRowProps) => {
        const heightStyle = {
            height: defaultRowHeight,
            minHeight: defaultRowHeight,
            overflow: 'hidden' as const,
        };
        return (
            <>
                <div className={styles.skeletonColumnWrapper} style={heightStyle}>
                    <div className={styles.left}>
                        <div className={styles.metadata}>
                            <Skeleton
                                className={styles.skeletonImage}
                                containerClassName={styles.skeletonImageContainer}
                            />
                            <Skeleton
                                className={styles.skeletonTitle}
                                containerClassName={styles.skeletonTitleContainer}
                            />
                            <Skeleton
                                className={styles.skeletonArtist}
                                containerClassName={styles.skeletonArtistContainer}
                            />
                        </div>
                    </div>
                </div>
                <div className={styles.skeletonColumnWrapper} style={heightStyle}>
                    <div className={styles.right}>
                        <div className={styles.tracksTable} role="table">
                            {Array.from({ length: SKELETON_TRACK_ROW_COUNT }).map((_, i) => (
                                <div
                                    className={clsx(styles.trackRow, {
                                        [styles.trackRowAlternateEven]:
                                            enableAlternateRowColors && i % 2 === 0,
                                        [styles.trackRowAlternateOdd]:
                                            enableAlternateRowColors && i % 2 === 1,
                                        [styles.trackRowHorizontalBorderVisible]:
                                            enableHorizontalBorders && i > 0,
                                        [styles.trackRowSizeCompact]: trackTableSize === 'compact',
                                        [styles.trackRowSizeDefault]: trackTableSize === 'default',
                                        [styles.trackRowSizeLarge]: trackTableSize === 'large',
                                        [styles.trackRowWithHorizontalBorder]: i > 0,
                                    })}
                                    key={i}
                                    role="row"
                                >
                                    <div
                                        className={clsx(styles.trackCell, {
                                            [styles.trackCellVerticalBorderVisible]:
                                                enableVerticalBorders,
                                            [styles.trackCellWithVerticalBorder]: true,
                                        })}
                                        role="cell"
                                        style={{ flex: 1, minWidth: 0 }}
                                    />
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            </>
        );
    },
);

ItemDetailSkeletonRow.displayName = 'ItemDetailSkeletonRow';

interface TrackRowsSkeletonProps {
    columnWidthPercents: number[];
    enableAlternateRowColors: boolean;
    enableHorizontalBorders: boolean;
    rowCount: number;
    trackColumns: ItemTableListColumnConfig[];
    trackTableSize: 'compact' | 'default' | 'large';
}

// Lightweight, fully-static placeholder rows shown while an album's tracks are
// still loading. These are plain divs with no drag refs, selection
// subscriptions, store reads or per-cell wiring — unlike `TrackRow` — so the
// loading state is cheap even for large albums and there is nothing to tear
// down once the real rows arrive.
const TrackRowsSkeleton = memo(
    ({
        columnWidthPercents,
        enableAlternateRowColors,
        enableHorizontalBorders,
        rowCount,
        trackColumns,
        trackTableSize,
    }: TrackRowsSkeletonProps) => {
        return (
            <>
                {Array.from({ length: rowCount }).map((_, rowIndex) => (
                    <div
                        className={clsx(styles.trackRow, {
                            [styles.trackRowAlternateEven]:
                                enableAlternateRowColors && rowIndex % 2 === 0,
                            [styles.trackRowAlternateOdd]:
                                enableAlternateRowColors && rowIndex % 2 === 1,
                            [styles.trackRowHorizontalBorderVisible]:
                                enableHorizontalBorders && rowIndex > 0,
                            [styles.trackRowSizeCompact]: trackTableSize === 'compact',
                            [styles.trackRowSizeDefault]: trackTableSize === 'default',
                            [styles.trackRowSizeLarge]: trackTableSize === 'large',
                            [styles.trackRowWithHorizontalBorder]: rowIndex > 0,
                        })}
                        key={rowIndex}
                        role="row"
                    >
                        {trackColumns.map((col, colIndex) => {
                            const { fixedWidth, isFixedColumn } = getTrackColumnFixed(col.id);
                            const style: React.CSSProperties = {
                                flex: isFixedColumn
                                    ? `0 0 ${fixedWidth}px`
                                    : `${columnWidthPercents[colIndex] ?? 0} 1 0`,
                                minWidth: isFixedColumn ? fixedWidth : 0,
                            };
                            return (
                                <div
                                    className={styles.trackCell}
                                    key={col.id}
                                    role="cell"
                                    style={style}
                                >
                                    {col.id === TableColumn.TITLE && <Skeleton height="1rem" />}
                                </div>
                            );
                        })}
                    </div>
                ))}
            </>
        );
    },
);

TrackRowsSkeleton.displayName = 'TrackRowsSkeleton';

type RowContentProps = Omit<RowComponentProps<RowData>, 'style'>;

const RowContent = memo(
    ({
        columnWidthPercents,
        controls,
        data,
        defaultRowHeight,
        enableAlternateRowColors,
        enableHorizontalBorders,
        enableRowHoverHighlight,
        enableVerticalBorders,
        getItem,
        index,
        internalState,
        onSongRowDoubleClick,
        registerSongs,
        songsByAlbumId,
        trackColumns,
        trackTableSize,
    }: RowContentProps) => {
        const item = useMemo(() => {
            if (getItem) {
                return getItem(index) as Album | undefined;
            }

            return (data?.[index] as Album | undefined) || undefined;
        }, [data, getItem, index]);

        const useClientSideSongs = Boolean(songsByAlbumId);

        const songListQuery = useMemo(() => {
            if (useClientSideSongs || !item?.id || !item?._serverId) return null;
            return {
                query: {
                    albumIds: [item.id],
                    limit: -1,
                    sortBy: SongListSort.ALBUM,
                    sortOrder: SortOrder.ASC,
                    startIndex: 0,
                },
                serverId: item?._serverId || '',
            };
        }, [item, useClientSideSongs]);

        const { data: songListData, isLoading: isSongsQueryLoading } = useSongListQuery({
            options: { enabled: !!songListQuery },
            query: songListQuery?.query ?? {
                sortBy: SongListSort.ALBUM,
                sortOrder: SortOrder.ASC,
                startIndex: 0,
            },
            serverId: songListQuery?.serverId,
        });

        const songItemsFromQuery = songListData?.items;
        const songItemsFromClient = useMemo(() => {
            const rowSongs = (item as { _playlistSongs?: Song[] })?._playlistSongs;
            if (rowSongs?.length) return rowSongs;
            if (!songsByAlbumId || !item?.id) return undefined;
            return songsByAlbumId[item.id];
        }, [item, songsByAlbumId]);

        const songItems = useClientSideSongs ? songItemsFromClient : songItemsFromQuery;
        const isSongsLoading =
            !useClientSideSongs && !!item && isSongsQueryLoading && !songItemsFromQuery?.length;

        const songs = useMemo(() => {
            return (
                songItems ||
                Array.from({ length: item?.songCount || 0 }, (_, i) => ({
                    duration: 0,
                    id: `${item?.id}-${i}`,
                    name: '',
                    trackNumber: i + 1,
                }))
            );
        }, [songItems, item?.id, item?.songCount]);

        useEffect(() => {
            if (item?.id && songItems?.length) {
                registerSongs(item.id, songItems as Song[]);
            }
        }, [item?.id, registerSongs, songItems]);

        if (!item) {
            return (
                <ItemDetailSkeletonRow
                    defaultRowHeight={defaultRowHeight}
                    enableAlternateRowColors={enableAlternateRowColors}
                    enableHorizontalBorders={enableHorizontalBorders}
                    enableVerticalBorders={enableVerticalBorders}
                    trackTableSize={trackTableSize}
                />
            );
        }

        return (
            <>
                <div className={styles.left}>
                    <MetadataSection
                        controls={controls}
                        internalState={internalState}
                        item={item}
                    />
                </div>

                <div className={styles.right}>
                    <div className={styles.tracksTable} role="table">
                        {isSongsLoading ? (
                            <TrackRowsSkeleton
                                columnWidthPercents={columnWidthPercents}
                                enableAlternateRowColors={enableAlternateRowColors}
                                enableHorizontalBorders={enableHorizontalBorders}
                                rowCount={
                                    item.songCount && item.songCount > 0
                                        ? Math.min(item.songCount, SKELETON_TRACK_ROW_COUNT)
                                        : SKELETON_TRACK_ROW_COUNT
                                }
                                trackColumns={trackColumns}
                                trackTableSize={trackTableSize}
                            />
                        ) : (
                            songs.map((song, rowIndex) => (
                                <TrackRow
                                    albumSongs={songItems ? (songItems as Song[]) : []}
                                    columns={trackColumns}
                                    columnWidthPercents={columnWidthPercents}
                                    controls={controls}
                                    enableAlternateRowColors={enableAlternateRowColors}
                                    enableHorizontalBorders={enableHorizontalBorders}
                                    enableRowHoverHighlight={enableRowHoverHighlight}
                                    enableVerticalBorders={enableVerticalBorders}
                                    internalState={internalState}
                                    isSongsLoading={isSongsLoading}
                                    key={(song as Song).playlistItemId || song.id}
                                    onSongRowDoubleClick={onSongRowDoubleClick}
                                    rowIndex={rowIndex}
                                    size={trackTableSize}
                                    song={song as Song}
                                />
                            ))
                        )}
                    </div>
                </div>
            </>
        );
    },
    (prev, next) =>
        prev.index === next.index &&
        prev.data === next.data &&
        prev.columnWidthPercents === next.columnWidthPercents &&
        prev.defaultRowHeight === next.defaultRowHeight &&
        prev.enableAlternateRowColors === next.enableAlternateRowColors &&
        prev.enableHorizontalBorders === next.enableHorizontalBorders &&
        prev.enableRowHoverHighlight === next.enableRowHoverHighlight &&
        prev.enableVerticalBorders === next.enableVerticalBorders &&
        prev.getItem === next.getItem &&
        prev.internalState === next.internalState &&
        prev.controls === next.controls &&
        prev.registerSongs === next.registerSongs &&
        prev.songsByAlbumId === next.songsByAlbumId &&
        prev.trackColumns === next.trackColumns &&
        prev.trackTableSize === next.trackTableSize,
);

RowContent.displayName = 'RowContent';

const RowComponent = memo((props: RowComponentProps<RowData>): ReactElement => {
    const { style, ...rowContentProps } = props;
    return (
        <div className={styles.row} style={style}>
            <RowContent {...rowContentProps} />
        </div>
    );
});

RowComponent.displayName = 'ItemDetailRow';

interface DetailListHeaderCellProps {
    columnId: TableColumn;
    columnWidthPercents: number[];
    enableColumnResize?: boolean;
    enableVerticalBorders: boolean;
    isLastColumn: boolean;
    onColumnReordered?: (args: {
        columnIdFrom: TableColumn;
        columnIdTo: TableColumn;
        edge: Edge | null;
    }) => void;
    onColumnResized?: (columnId: TableColumn, width: number) => void;
    tableId: string;
    trackColumns: ItemTableListColumnConfig[];
}

const DetailListHeaderCell = memo(
    ({
        columnId,
        columnWidthPercents,
        enableColumnResize,
        onColumnReordered,
        onColumnResized,
        tableId,
        trackColumns,
    }: DetailListHeaderCellProps) => {
        // Subscribes the memoized header to language changes; columnLabelMap translates on read
        useTranslation();
        const containerRef = useRef<HTMLDivElement>(null);
        const [isDragging, setIsDragging] = useState(false);
        const [isDraggedOver, setIsDraggedOver] = useState<Edge | null>(null);
        const colIndex = trackColumns.findIndex((c) => c.id === columnId);
        const col = colIndex >= 0 ? trackColumns[colIndex] : null;
        const percent = col ? (columnWidthPercents[colIndex] ?? 0) : 0;
        const { fixedWidth, isFixedColumn } = getTrackColumnFixed(columnId);
        const currentWidth = col?.width ?? (fixedWidth || 100);
        const showResizeHandle = enableColumnResize && !isFixedColumn;

        useEffect(() => {
            if (!containerRef.current || !onColumnReordered) {
                return;
            }

            const handleReorder = (
                columnIdFrom: TableColumn,
                columnIdTo: TableColumn,
                edge: Edge | null,
            ) => {
                onColumnReordered({ columnIdFrom, columnIdTo, edge });
            };

            return combine(
                draggable({
                    element: containerRef.current,
                    getInitialData: () => {
                        const data = dndUtils.generateDragData(
                            {
                                id: [columnId],
                                operation: [DragOperation.REORDER],
                                type: DragTarget.TABLE_COLUMN,
                            },
                            { tableId },
                        );
                        return data;
                    },
                    onDragStart: () => setIsDragging(true),
                    onDrop: () => setIsDragging(false),
                    onGenerateDragPreview: (data) => {
                        disableNativeDragPreview({ nativeSetDragImage: data.nativeSetDragImage });
                    },
                }),
                dropTargetForElements({
                    canDrop: (args) => {
                        const data = args.source.data as unknown as DragData;
                        const sourceTableId = (data.metadata as { tableId?: string })?.tableId;
                        const isSelf = (args.source.data.id as string[])[0] === columnId;
                        const isSameTable = sourceTableId === tableId;
                        return (
                            dndUtils.isDropTarget(data.type, [DragTarget.TABLE_COLUMN]) &&
                            !isSelf &&
                            isSameTable
                        );
                    },
                    element: containerRef.current,
                    getData: ({ element, input }) => {
                        const data = dndUtils.generateDragData(
                            {
                                id: [columnId],
                                operation: [DragOperation.REORDER],
                                type: DragTarget.TABLE_COLUMN,
                            },
                            { tableId },
                        );
                        return attachClosestEdge(data, {
                            allowedEdges: ['left', 'right'],
                            element,
                            input,
                        });
                    },
                    onDrag: (args) => {
                        const closestEdgeOfTarget = extractClosestEdge(args.self.data);
                        setIsDraggedOver(closestEdgeOfTarget);
                    },
                    onDragLeave: () => setIsDraggedOver(null),
                    onDrop: (args) => {
                        const closestEdgeOfTarget = extractClosestEdge(args.self.data);
                        const from = args.source.data.id as string[];
                        const to = args.self.data.id as string[];

                        handleReorder(
                            from[0] as TableColumn,
                            to[0] as TableColumn,
                            closestEdgeOfTarget,
                        );
                        setIsDraggedOver(null);
                    },
                }),
            );
        }, [columnId, onColumnReordered, tableId]);

        const style: React.CSSProperties = {
            flex: isFixedColumn ? `0 0 ${fixedWidth}px` : `${percent} 1 0`,
            justifyContent: colTypeToJustifyContentMap[col?.align ?? 'start'],
            minWidth: isFixedColumn ? fixedWidth : 0,
            textAlign: colTypeToAlignMap[col?.align ?? 'start'] as 'center' | 'left' | 'right',
        };

        const handleResize = useCallback(
            (id: TableColumn, width: number) => {
                onColumnResized?.(id, width);
            },
            [onColumnResized],
        );

        return (
            <div
                className={clsx(styles.trackHeaderCell, {
                    [styles.trackHeaderCellDraggedOverLeft]: isDraggedOver === 'left',
                    [styles.trackHeaderCellDraggedOverRight]: isDraggedOver === 'right',
                    [styles.trackHeaderCellDragging]: isDragging,
                    [styles.trackHeaderCellNoHPadding]: isNoHorizontalPaddingColumn(columnId),
                })}
                ref={containerRef}
                role="columnheader"
                style={style}
            >
                {columnLabelMap[columnId] ?? ''}
                {showResizeHandle && (
                    <DetailListColumnResizeHandle
                        columnId={columnId}
                        disabled={!!col?.autoSize}
                        initialWidth={currentWidth}
                        onResize={handleResize}
                        side="right"
                    />
                )}
            </div>
        );
    },
);

DetailListHeaderCell.displayName = 'DetailListHeaderCell';

interface DetailListColumnResizeHandleProps {
    columnId: TableColumn;
    disabled?: boolean;
    initialWidth: number;
    onResize: (columnId: TableColumn, width: number) => void;
    side: 'left' | 'right';
}

const DetailListColumnResizeHandle = ({
    columnId,
    disabled = false,
    initialWidth,
    onResize,
    side,
}: DetailListColumnResizeHandleProps) => {
    const [isDragging, setIsDragging] = useState(false);
    const handleRef = useRef<HTMLDivElement>(null);
    const startWidthRef = useRef<number>(initialWidth);
    const startXRef = useRef<number>(0);
    const finalWidthRef = useRef<number>(initialWidth);

    useEffect(() => {
        if (!isDragging) {
            startWidthRef.current = initialWidth;
        }
    }, [initialWidth, isDragging]);

    useEffect(() => {
        if (!isDragging) return;

        // PointerEvents fire for mouse + touch + pen uniformly; the
        // previous mouse-only listeners never fired on Android Capacitor
        // WebView, so column-resize did nothing on touch.
        const handlePointerMove = (event: PointerEvent) => {
            const deltaX = event.clientX - startXRef.current;
            const newWidth = Math.min(Math.max(10, startWidthRef.current + deltaX), 1000);
            finalWidthRef.current = newWidth;
        };

        const handlePointerUp = () => {
            setIsDragging(false);
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
            document.removeEventListener('pointermove', handlePointerMove);
            document.removeEventListener('pointerup', handlePointerUp);
            document.removeEventListener('pointercancel', handlePointerUp);
            onResize(columnId, finalWidthRef.current);
        };

        document.addEventListener('pointermove', handlePointerMove);
        document.addEventListener('pointerup', handlePointerUp);
        document.addEventListener('pointercancel', handlePointerUp);

        return () => {
            document.removeEventListener('pointermove', handlePointerMove);
            document.removeEventListener('pointerup', handlePointerUp);
            document.removeEventListener('pointercancel', handlePointerUp);
        };
    }, [isDragging, columnId, onResize]);

    const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        if (disabled) {
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        setIsDragging(true);
        startWidthRef.current = initialWidth;
        startXRef.current = event.clientX;
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
    };

    return (
        <div
            className={clsx(styles.resizeHandle, {
                [styles.resizeHandleDisabled]: disabled,
                [styles.resizeHandleDragging]: isDragging,
                [styles.resizeHandleLeft]: side === 'left',
                [styles.resizeHandleRight]: side === 'right',
            })}
            onPointerDown={handlePointerDown}
            ref={handleRef}
        />
    );
};

interface DetailListHeaderProps {
    columnWidthPercents: number[];
    enableColumnReorder?: boolean;
    enableColumnResize?: boolean;
    enableVerticalBorders: boolean;
    headerLeftRef: React.RefObject<HTMLSpanElement | null>;
    onColumnReordered?: (args: {
        columnIdFrom: TableColumn;
        columnIdTo: TableColumn;
        edge: Edge | null;
    }) => void;
    onColumnResized?: (columnId: TableColumn, width: number) => void;
    tableId: string;
    trackColumns: ItemTableListColumnConfig[];
    trackTableSize: 'compact' | 'default' | 'large';
}

const colTypeToAlignMap = {
    center: 'center',
    end: 'right',
    start: 'left',
};

const colTypeToJustifyContentMap = {
    center: 'center',
    end: 'flex-end',
    start: 'flex-start',
};

const DetailListHeader = memo(
    ({
        columnWidthPercents,
        enableColumnReorder,
        enableColumnResize,
        enableVerticalBorders,
        headerLeftRef,
        onColumnReordered,
        onColumnResized,
        tableId,
        trackColumns,
        trackTableSize,
    }: DetailListHeaderProps) => {
        // The compiler would cache the columnLabelMap read below across a language change
        'use no memo';
        useTranslation();

        return (
            <header className={styles.detailListHeader} role="rowgroup">
                <div className={styles.headerLeft}>
                    <span
                        className={styles.headerLeftAlbumName}
                        data-title=""
                        ref={headerLeftRef}
                    />
                </div>
                <div className={styles.headerRight}>
                    <div
                        className={clsx(styles.tracksTableHeader, {
                            [styles.tracksTableHeaderSizeCompact]: trackTableSize === 'compact',
                            [styles.tracksTableHeaderSizeDefault]: trackTableSize === 'default',
                            [styles.tracksTableHeaderSizeLarge]: trackTableSize === 'large',
                        })}
                        role="row"
                    >
                        {trackColumns.map((col, colIndex) => {
                            const isLastColumn = colIndex === trackColumns.length - 1;

                            if (
                                (enableColumnResize && onColumnResized) ||
                                (enableColumnReorder && onColumnReordered)
                            ) {
                                return (
                                    <DetailListHeaderCell
                                        columnId={col.id}
                                        columnWidthPercents={columnWidthPercents}
                                        enableColumnResize={enableColumnResize}
                                        enableVerticalBorders={enableVerticalBorders}
                                        isLastColumn={isLastColumn}
                                        key={col.id}
                                        onColumnReordered={onColumnReordered}
                                        onColumnResized={onColumnResized}
                                        tableId={tableId}
                                        trackColumns={trackColumns}
                                    />
                                );
                            }

                            const percent = columnWidthPercents[colIndex] ?? 0;
                            const { fixedWidth, isFixedColumn } = getTrackColumnFixed(col.id);
                            const style: React.CSSProperties = {
                                flex: isFixedColumn ? `0 0 ${fixedWidth}px` : `${percent} 1 0`,
                                justifyContent: colTypeToJustifyContentMap[col.align],
                                minWidth: isFixedColumn ? fixedWidth : 0,
                                textAlign: colTypeToAlignMap[col.align] as
                                    'center' | 'left' | 'right',
                            };

                            return (
                                <div
                                    className={clsx(styles.trackHeaderCell, {
                                        [styles.trackHeaderCellNoHPadding]:
                                            isNoHorizontalPaddingColumn(col.id),
                                    })}
                                    key={col.id}
                                    role="columnheader"
                                    style={style}
                                >
                                    <span className={styles.trackHeaderCellContent}>
                                        {columnLabelMap[col.id] ?? ''}
                                    </span>
                                </div>
                            );
                        })}
                    </div>
                </div>
            </header>
        );
    },
);

DetailListHeader.displayName = 'DetailListHeader';

const SCROLL_END_DEBOUNCE_MS = 150;

const DEFAULT_DETAIL_TABLE_ID = 'album-detail';

export const ItemDetailList = ({
    currentPage,
    data,
    enableHeader = true,
    getItem,
    itemCount: externalItemCount,
    items,
    listKey = ItemListKey.ALBUM,
    onColumnReordered,
    onColumnResized,
    onRangeChanged,
    onScrollEnd,
    onSongRowDoubleClick,
    overrideControls,
    scrollOffset,
    songsByAlbumId,
    tableId = DEFAULT_DETAIL_TABLE_ID,
}: ItemDetailListProps) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const listRef = useListRef(null);
    const { focused, ref: focusRef } = useFocusWithin();
    const mergedContainerRef = useMergedRef(containerRef, focusRef);
    const lastVisibleStartIndexRef = useRef(0);
    const queryClient = useQueryClient();

    const controls = useDefaultItemListControls({
        onColumnReordered,
        onColumnResized,
        overrides: overrideControls,
    });
    const rowHeight = useDynamicRowHeight({
        defaultRowHeight: DEFAULT_ROW_HEIGHT,
    });

    const isInfinite = data !== undefined || getItem !== undefined;
    const isPaginated = items !== undefined || currentPage !== undefined;

    const dataSource = useMemo(() => {
        if (isInfinite && data) {
            return data;
        }
        if (isPaginated && items) {
            return items;
        }
        return [];
    }, [data, isInfinite, isPaginated, items]);

    const itemCount = useMemo(() => {
        if (externalItemCount !== undefined) {
            return externalItemCount;
        }
        return dataSource.length;
    }, [dataSource.length, externalItemCount]);

    // Accumulate songs from each row for selection/drag state (keyed by album id)
    const songsByAlbumRef = useRef<Map<string, Song[]>>(new Map());
    const registerSongs = useCallback((albumId: string, songs: Song[]) => {
        songsByAlbumRef.current.set(albumId, songs);
    }, []);

    // Flattened songs in album order for ItemListState (selection/drag are per-song)
    const getDataFn = useCallback(() => {
        const map = songsByAlbumRef.current;
        // Playlist rows carry their own songs: the same album can appear in several rows.
        return dataSource.flatMap(
            (album) =>
                (album as { _playlistSongs?: Song[] })._playlistSongs ??
                map.get((album as Album).id) ??
                [],
        );
    }, [dataSource]);

    const extractRowIdSong = useCallback((item: unknown) => (item as Song).id, []);

    const internalState = useItemListState(getDataFn, extractRowIdSong);

    const rawColumns = useSettingsStore((state) => state.lists[listKey]?.detail?.columns);
    const trackTableSize = useSettingsStore(
        (state) => state.lists[listKey]?.detail?.size ?? 'default',
    );
    const enableRowHoverHighlight = useSettingsStore(
        (state) => state.lists[listKey]?.detail?.enableRowHoverHighlight ?? true,
    );
    const enableAlternateRowColors = useSettingsStore(
        (state) => state.lists[listKey]?.detail?.enableAlternateRowColors ?? false,
    );
    const enableHorizontalBorders = useSettingsStore(
        (state) => state.lists[listKey]?.detail?.enableHorizontalBorders ?? false,
    );
    const enableVerticalBorders = useSettingsStore(
        (state) => state.lists[listKey]?.detail?.enableVerticalBorders ?? false,
    );

    const trackColumns = useMemo((): ItemTableListColumnConfig[] => {
        if (rawColumns && rawColumns.length > 0) {
            return parseTableColumns(rawColumns);
        }
        return pickTableColumns({
            columns: SONG_TABLE_COLUMNS,
            enabledColumns: [
                TableColumn.TRACK_NUMBER,
                TableColumn.TITLE,
                TableColumn.DURATION,
                TableColumn.USER_FAVORITE,
                TableColumn.USER_RATING,
            ],
        });
    }, [rawColumns]);

    const columnWidthPercents = useMemo(() => {
        const total = trackColumns.reduce((sum, c) => sum + c.width, 0);
        if (total <= 0) {
            return trackColumns.map(() => 100 / Math.max(1, trackColumns.length));
        }
        return trackColumns.map((c) => (c.width / total) * 100);
    }, [trackColumns]);

    const isScrollRestoredRef = useRef(false);
    useEffect(() => {
        if (isScrollRestoredRef.current || !scrollOffset || itemCount === 0) return;
        // The list only knows its own element one render after mounting.
        const frameId = requestAnimationFrame(() => {
            isScrollRestoredRef.current = true;
            listRef.current?.scrollToRow({
                align: 'start',
                index: Math.min(scrollOffset, itemCount - 1),
            });
        });
        return () => cancelAnimationFrame(frameId);
    }, [itemCount, listRef, scrollOffset]);

    const headerLeftRef = useRef<HTMLSpanElement>(null);
    const dataSourceRef = useRef(dataSource);
    dataSourceRef.current = dataSource;
    const lastHeaderNameRef = useRef('');

    const headerRafRef = useRef<null | number>(null);
    const pendingHeaderNameRef = useRef<null | string>(null);

    const useFilesystemNameForAlbums = useShowFilesystemNameForAlbums();
    const useFilesystemNameRef = useRef(useFilesystemNameForAlbums);
    useFilesystemNameRef.current = useFilesystemNameForAlbums;

    const handleRowsRendered = useCallback(
        (range: { startIndex: number; stopIndex: number }) => {
            lastVisibleStartIndexRef.current = range.startIndex;
            const album = (
                getItem ? getItem(range.startIndex) : dataSourceRef.current[range.startIndex]
            ) as Album | undefined;
            const fsName = useFilesystemNameRef.current ? lastPathSegment(album?.path) : null;
            const name = fsName || album?.name || '';
            const nameToShow = name || lastHeaderNameRef.current;
            if (name) {
                lastHeaderNameRef.current = name;
            }
            // Coalesce DOM writes onto the next paint frame: scroll events
            // can fire many times per frame and we only need the latest
            // header value to land before the browser paints.
            if (pendingHeaderNameRef.current !== nameToShow) {
                pendingHeaderNameRef.current = nameToShow;
                if (headerRafRef.current === null) {
                    headerRafRef.current = requestAnimationFrame(() => {
                        headerRafRef.current = null;
                        const el = headerLeftRef.current;
                        const nextName = pendingHeaderNameRef.current ?? '';
                        if (el) {
                            el.textContent = nextName;
                            el.setAttribute('data-title', nextName);
                            el.title = nextName;
                        }
                    });
                }
            }
            if (onRangeChanged) {
                onRangeChanged(range);
            }
        },
        [getItem, onRangeChanged],
    );

    const throttledHandleRowsRendered = useMemo(
        () =>
            throttle(handleRowsRendered, 150, {
                leading: true,
                trailing: true,
            }),
        [handleRowsRendered],
    );

    useEffect(() => {
        return () => {
            throttledHandleRowsRendered.cancel();
            if (headerRafRef.current !== null) {
                cancelAnimationFrame(headerRafRef.current);
                headerRafRef.current = null;
            }
        };
    }, [throttledHandleRowsRendered]);

    const rowProps = useMemo<RowData>(
        () => ({
            columnWidthPercents,
            controls,
            data: dataSource,
            defaultRowHeight: DEFAULT_ROW_HEIGHT,
            enableAlternateRowColors,
            enableHorizontalBorders,
            enableRowHoverHighlight,
            enableVerticalBorders,
            getItem,
            internalState,
            onSongRowDoubleClick,
            queryClient,
            registerSongs,
            songsByAlbumId,
            trackColumns,
            trackTableSize,
        }),
        [
            columnWidthPercents,
            controls,
            dataSource,
            enableAlternateRowColors,
            enableHorizontalBorders,
            enableRowHoverHighlight,
            enableVerticalBorders,
            getItem,
            internalState,
            onSongRowDoubleClick,
            queryClient,
            registerSongs,
            songsByAlbumId,
            trackColumns,
            trackTableSize,
        ],
    );

    const [initialize, osInstance] = useOverlayScrollbars({
        defer: false,
        events: {
            initialized(osInstance) {
                const { viewport } = osInstance.elements();
                viewport.style.overflowX = `var(--os-viewport-overflow-x)`;
            },
        },
        options: {
            overflow: { x: 'hidden', y: 'scroll' },
            paddingAbsolute: true,
            scrollbars: {
                autoHide: 'leave',
                autoHideDelay: 500,
                pointers: ['mouse', 'pen', 'touch'],
                theme: 'feishin-os-scrollbar',
                visibility: 'visible',
            },
        },
    });

    useListHotkeys({
        controls,
        focusContainerRef: containerRef,
        focused,
        internalState,
        itemType: LibraryItem.SONG,
    });

    useEffect(() => {
        const { current: container } = containerRef;

        if (!container || !container.firstElementChild) {
            return;
        }

        const viewport = container.firstElementChild as HTMLElement;

        initialize({
            elements: { viewport },
            target: container,
        });

        let scrollEndTimeoutId: null | ReturnType<typeof setTimeout> = null;
        const handleScroll = () => {
            if (scrollEndTimeoutId) clearTimeout(scrollEndTimeoutId);
            scrollEndTimeoutId = setTimeout(() => {
                scrollEndTimeoutId = null;
                onScrollEnd?.(lastVisibleStartIndexRef.current);
            }, SCROLL_END_DEBOUNCE_MS);
        };

        if (onScrollEnd) {
            viewport.addEventListener('scroll', handleScroll, { passive: true });
        }

        return () => {
            if (onScrollEnd) {
                viewport.removeEventListener('scroll', handleScroll);
                if (scrollEndTimeoutId) clearTimeout(scrollEndTimeoutId);
            }
            osInstance()?.destroy();
        };
    }, [initialize, onScrollEnd, osInstance]);

    return (
        <div className={styles.wrapper}>
            {enableHeader && (
                <DetailListHeader
                    columnWidthPercents={columnWidthPercents}
                    enableColumnReorder={!!onColumnReordered}
                    enableColumnResize={!!controls.onColumnResized}
                    enableVerticalBorders={enableVerticalBorders}
                    headerLeftRef={headerLeftRef}
                    onColumnReordered={controls.onColumnReordered}
                    onColumnResized={
                        controls.onColumnResized
                            ? (columnId, width) => controls.onColumnResized?.({ columnId, width })
                            : undefined
                    }
                    tableId={tableId}
                    trackColumns={trackColumns}
                    trackTableSize={trackTableSize}
                />
            )}
            <div className={styles.container} ref={mergedContainerRef}>
                <List
                    listRef={listRef}
                    onRowsRendered={throttledHandleRowsRendered}
                    rowComponent={
                        RowComponent as (props: RowComponentProps<RowData>) => ReactElement
                    }
                    rowCount={itemCount}
                    rowHeight={rowHeight}
                    rowProps={rowProps}
                />
            </div>
        </div>
    );
};
