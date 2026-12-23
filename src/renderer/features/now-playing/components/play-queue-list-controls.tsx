import { useIsFetching } from '@tanstack/react-query';
import clsx from 'clsx';
import { MouseEvent, RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import styles from './play-queue-list-controls.module.css';

import { queryKeys } from '/@/renderer/api/query-keys';
import { SONG_TABLE_COLUMNS } from '/@/renderer/components/item-list/item-table-list/default-columns';
import { ItemListHandle } from '/@/renderer/components/item-list/types';
import { useRemoteTargetStore } from '/@/renderer/features/jellyfin-remote-target/store/remote-target-store';
import { usePlayer } from '/@/renderer/features/player/context/player-context';
import { useRestoreQueue, useSaveQueue } from '/@/renderer/features/player/hooks/use-queue-restore';
import { openCreatePrefilledPlaylistModal } from '/@/renderer/features/playlists/components/create-playlist-form';
import {
    ListConfigMenu,
    SONG_DISPLAY_TYPES,
} from '/@/renderer/features/shared/components/list-config-menu';
import { MoreButton } from '/@/renderer/features/shared/components/more-button';
import { SearchInput } from '/@/renderer/features/shared/components/search-input';
import {
    getVisibleCurrentIndex,
    useCurrentServer,
    usePlayerStoreBase,
    useQueueInPlaybackOrder,
} from '/@/renderer/store';
import { hasFeature } from '/@/shared/api/utils';
import { ActionIcon } from '/@/shared/components/action-icon/action-icon';
import { Box } from '/@/shared/components/box/box';
import { Divider } from '/@/shared/components/divider/divider';
import { DropdownMenu } from '/@/shared/components/dropdown-menu/dropdown-menu';
import { Group } from '/@/shared/components/group/group';
import { Icon } from '/@/shared/components/icon/icon';
import { closeAllModals, ConfirmModal, openModal } from '/@/shared/components/modal/modal';
import { Text } from '/@/shared/components/text/text';
import { ServerFeature } from '/@/shared/types/features-types';
import { ItemListKey, ListDisplayType } from '/@/shared/types/types';

const TIER_1_MAX = 480;
const TIER_2_MAX = 380;
const TIER_3_MAX = 300;

type OverflowTier = 0 | 1 | 2 | 3;

const getOverflowTier = (width: number): OverflowTier => {
    if (width <= TIER_3_MAX) return 3;
    if (width <= TIER_2_MAX) return 2;
    if (width <= TIER_1_MAX) return 1;
    return 0;
};

interface PlayQueueListOptionsProps {
    handleSearch: (value: string) => void;
    searchTerm?: string;
    tableRef: RefObject<ItemListHandle | null>;
    type: ItemListKey;
}

export const PlayQueueListControls = ({
    handleSearch,
    searchTerm,
    tableRef,
    type,
}: PlayQueueListOptionsProps) => {
    const { t } = useTranslation();
    const server = useCurrentServer();
    const player = usePlayer();
    const supportsQueue = hasFeature(server, ServerFeature.SERVER_PLAY_QUEUE);
    const toolbarRef = useRef<HTMLDivElement>(null);
    const [overflowTier, setOverflowTier] = useState<OverflowTier>(0);
    const queueInPlaybackOrder = useQueueInPlaybackOrder();
    const isQueueEmpty = usePlayerStoreBase((state) => state.queue.default.length === 0);
    // While controlling another device the panel lists its queue, but these
    // actions only work on the local one.
    const isRemote = useRemoteTargetStore((s) => s.targetDeviceId !== null);
    const isQueueActionDisabled = isRemote || isQueueEmpty;

    useEffect(() => {
        const element = toolbarRef.current;
        if (!element) return;

        const updateTier = (width: number) => {
            setOverflowTier(getOverflowTier(width));
        };

        const observer = new ResizeObserver((entries) => {
            const entry = entries[0];
            if (!entry) return;
            updateTier(entry.contentRect.width);
        });

        observer.observe(element);

        const style = getComputedStyle(element);
        const horizontalPadding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
        updateTier(element.getBoundingClientRect().width - horizontalPadding);

        return () => observer.disconnect();
    }, []);

    const isFetching = useIsFetching({ queryKey: queryKeys.player.fetch({ type: 'queue' }) });
    const { isPending: isSavingQueue, mutate: saveQueue } = useSaveQueue();
    const handleRestoreQueue = useRestoreQueue();

    const handleSaveQueue = useCallback(() => {
        // The success toast is emitted by the save mutation itself (suppressed
        // for silent autosaves); an explicit save passes no `silent` flag, so
        // it surfaces exactly once. Toasting here too would double it.
        saveQueue(undefined);
    }, [saveQueue]);

    const handleClearQueue = () => {
        // Wrap in a confirm modal — one accidental click on this 16px icon
        // otherwise wipes a hand-built queue with no undo.
        openModal({
            children: (
                <ConfirmModal
                    onConfirm={() => {
                        // ConfirmModal doesn't close itself, and this dialog
                        // is the confirmation: skip clearQueue's own prompt.
                        closeAllModals();
                        player.clearQueue(true);
                    }}
                >
                    <Text>
                        {t('action.clearQueue_confirm', {
                            defaultValue: 'Clear the current playback queue?',
                        })}
                    </Text>
                </ConfirmModal>
            ),
            title: t('action.clearQueue'),
        });
    };

    const handleJumpToCurrent = () => {
        // Use the VISIBLE row index, not the raw playback index. With shuffle on
        // and the queue displayed in default order, player.index is a shuffled
        // position and would scroll to the wrong row. getVisibleCurrentIndex
        // maps it to the row the table actually renders (and returns -1 when out
        // of range, e.g. empty queue).
        const index = getVisibleCurrentIndex(usePlayerStoreBase.getState(), queueInPlaybackOrder);
        if (index !== -1) {
            tableRef.current?.scrollToIndex(index);
        }
    };

    const handleShuffleQueue = () => {
        player.shuffleAll();
    };

    const handleCreatePlaylistFromQueue = (e?: MouseEvent<HTMLButtonElement>) => {
        const queueSongs = player.getQueue();
        openCreatePrefilledPlaylistModal(server, queueSongs, e);
    };

    const isRestoreBusy = isSavingQueue || Boolean(isFetching);
    const isSaveDisabled = isRemote || Boolean(isFetching);
    const showTier1Menu = supportsQueue && overflowTier >= 1;
    const showTier2Menu = overflowTier >= 2;
    const showTier3Menu = overflowTier >= 3;

    return (
        <Group
            align="center"
            className={clsx(styles.toolbar, {
                [styles.hasRestore]: supportsQueue,
            })}
            data-overflow-tier={overflowTier}
            gap="sm"
            justify="flex-start"
            px="md"
            py="xs"
            ref={toolbarRef}
            style={{ borderBottom: '1px solid var(--theme-colors-border)' }}
            w="100%"
            wrap="nowrap"
        >
            <Group gap="xs" style={{ flexShrink: 0 }} wrap="nowrap">
                {supportsQueue && (
                    <span className={styles.overflowTier1}>
                        <ActionIcon
                            disabled={isSaveDisabled}
                            icon="upload"
                            iconProps={{ size: 'lg' }}
                            loading={isSavingQueue}
                            onClick={() => handleSaveQueue()}
                            tooltip={{
                                label: t('player.saveQueueToServer'),
                                openDelay: 400,
                            }}
                            variant="subtle"
                        />
                        <ActionIcon
                            disabled={isRemote || isRestoreBusy}
                            icon="download"
                            iconProps={{ size: 'lg' }}
                            loading={Boolean(isFetching)}
                            onClick={handleRestoreQueue}
                            tooltip={{
                                label: t('player.restoreQueueFromServer'),
                                openDelay: 400,
                            }}
                            variant="subtle"
                        />
                    </span>
                )}
                <span className={styles.overflowTier3}>
                    <ActionIcon
                        disabled={isQueueActionDisabled}
                        icon="mediaShuffle"
                        iconProps={{ size: 'lg' }}
                        onClick={handleShuffleQueue}
                        tooltip={{ label: t('player.shuffle'), openDelay: 400 }}
                        variant="subtle"
                    />
                    <ActionIcon
                        disabled={isQueueActionDisabled}
                        icon="delete"
                        iconProps={{ size: 'lg' }}
                        onClick={handleClearQueue}
                        tooltip={{ label: t('action.clearQueue'), openDelay: 400 }}
                        variant="subtle"
                    />
                </span>
                <span className={styles.overflowTier2}>
                    <ActionIcon
                        disabled={isQueueActionDisabled}
                        icon="goToItem"
                        iconProps={{ size: 'lg' }}
                        onClick={handleJumpToCurrent}
                        tooltip={{ label: t('action.goToCurrent'), openDelay: 400 }}
                        variant="subtle"
                    />
                    <ActionIcon
                        disabled={isQueueActionDisabled}
                        icon="playlistAdd"
                        iconProps={{ size: 'lg' }}
                        onClick={handleCreatePlaylistFromQueue}
                        tooltip={{ label: t('action.createPlaylistFromQueue'), openDelay: 400 }}
                        variant="subtle"
                    />
                </span>
                <span className={styles.moreTrigger}>
                    <DropdownMenu position="bottom-start">
                        <DropdownMenu.Target>
                            <MoreButton />
                        </DropdownMenu.Target>
                        <DropdownMenu.Dropdown>
                            {showTier1Menu && (
                                <>
                                    <DropdownMenu.Item
                                        disabled={isSaveDisabled || isSavingQueue}
                                        leftSection={<Icon icon="upload" />}
                                        onClick={() => handleSaveQueue()}
                                    >
                                        {t('player.saveQueueToServer')}
                                    </DropdownMenu.Item>
                                    <DropdownMenu.Item
                                        disabled={isRemote || isRestoreBusy}
                                        leftSection={<Icon icon="download" />}
                                        onClick={handleRestoreQueue}
                                    >
                                        {t('player.restoreQueueFromServer')}
                                    </DropdownMenu.Item>
                                </>
                            )}
                            {showTier3Menu && (
                                <>
                                    <DropdownMenu.Item
                                        disabled={isQueueActionDisabled}
                                        leftSection={<Icon icon="mediaShuffle" />}
                                        onClick={handleShuffleQueue}
                                    >
                                        {t('player.shuffle')}
                                    </DropdownMenu.Item>
                                    <DropdownMenu.Item
                                        disabled={isQueueActionDisabled}
                                        leftSection={<Icon icon="delete" />}
                                        onClick={handleClearQueue}
                                    >
                                        {t('action.clearQueue')}
                                    </DropdownMenu.Item>
                                </>
                            )}
                            {showTier2Menu && (
                                <>
                                    <DropdownMenu.Item
                                        disabled={isQueueActionDisabled}
                                        leftSection={<Icon icon="goToItem" />}
                                        onClick={handleJumpToCurrent}
                                    >
                                        {t('action.goToCurrent')}
                                    </DropdownMenu.Item>
                                    <DropdownMenu.Item
                                        disabled={isQueueActionDisabled}
                                        leftSection={<Icon icon="playlistAdd" />}
                                        onClick={() => handleCreatePlaylistFromQueue()}
                                    >
                                        {t('action.createPlaylistFromQueue')}
                                    </DropdownMenu.Item>
                                </>
                            )}
                        </DropdownMenu.Dropdown>
                    </DropdownMenu>
                </span>
            </Group>
            <Divider h="60%" orientation="vertical" style={{ alignSelf: 'center' }} />
            <Box style={{ display: 'flex', flex: 1, minWidth: 0 }}>
                <SearchInput
                    enableHotkey={false}
                    fillContainer
                    onChange={(e) => handleSearch(e.target.value)}
                    value={searchTerm}
                />
            </Box>
            <Divider h="60%" orientation="vertical" style={{ alignSelf: 'center' }} />
            <Box style={{ flexShrink: 0 }}>
                <ListConfigMenu
                    displayTypes={[
                        { hidden: true, value: ListDisplayType.GRID },
                        ...SONG_DISPLAY_TYPES,
                    ]}
                    listKey={type}
                    optionsConfig={{
                        table: {
                            itemsPerPage: { hidden: true },
                            pagination: { hidden: true },
                        },
                    }}
                    tableColumnsData={SONG_TABLE_COLUMNS}
                />
            </Box>
        </Group>
    );
};
