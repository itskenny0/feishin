import { openContextModal } from '@mantine/modals';
import { CSSProperties, memo, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import styles from './library-command-item.module.css';

import { ItemImage } from '/@/renderer/components/item-image/item-image';
import { usePlayer } from '/@/renderer/features/player/context/player-context';
import { HighlightedText } from '/@/renderer/features/shared/components/highlighted-text';
import {
    LONG_PRESS_PLAY_BEHAVIOR,
    PlayTooltip,
} from '/@/renderer/features/shared/components/play-button-group';
import { usePlayButtonClick } from '/@/renderer/features/shared/hooks/use-play-button-click';
import { useIsTouch } from '/@/renderer/hooks/use-breakpoint';
import { useCurrentServer } from '/@/renderer/store';
import { ActionIcon, ActionIconGroup } from '/@/shared/components/action-icon/action-icon';
import { Flex } from '/@/shared/components/flex/flex';
import { Text } from '/@/shared/components/text/text';
import { toast } from '/@/shared/components/toast/toast';
import { Tooltip } from '/@/shared/components/tooltip/tooltip';
import { ExplicitStatus, LibraryItem, Song } from '/@/shared/types/domain-types';
import { Play } from '/@/shared/types/types';

const createPlayKeyDownHandler = (
    playType: Play,
    disabled: boolean,
    onPlay: (type: Play) => void,
) => {
    return (e: React.KeyboardEvent) => {
        if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            if (!disabled) {
                onPlay(playType);
            }
        } else if (e.key === 'Tab') {
            e.stopPropagation();
        }
    };
};

interface LibraryCommandItemProps {
    disabled?: boolean;
    explicitStatus?: ExplicitStatus | null;
    /** Search term to highlight inside `title` and `subtitle`. Optional. */
    highlightQuery?: string;
    id: string;
    imageId: null | string;
    imageUrl: null | string;
    isHighlighted?: boolean;
    itemType: LibraryItem;
    song?: Song;
    subtitle?: string;
    title?: string;
}

// Memoized: this is the heaviest row in the command palette (four
// usePlayButtonClick hooks, usePlayer, regex highlighting per text). cmdk
// re-renders its whole item tree on every keystroke / selection change, so
// without memo every visible row re-runs all of that even when its own data
// is unchanged. All props are primitives or stable references from the
// query cache (`song`), so shallow comparison is correct here.
const LibraryCommandItemComponent = ({
    disabled,
    explicitStatus,
    highlightQuery,
    id,
    imageId,
    imageUrl,
    isHighlighted,
    itemType,
    song,
    subtitle,
    title,
}: LibraryCommandItemProps) => {
    const { addToQueueByData, addToQueueByFetch } = usePlayer();
    const server = useCurrentServer();
    const { t } = useTranslation();

    const handlePlay = useCallback(
        (playType: Play) => {
            if (!server.id) return;

            // Use addToQueueByData for songs when we have the song data
            if (itemType === LibraryItem.SONG && song) {
                addToQueueByData([song], playType);

                // Confirm the enqueue. The enqueue actions — Play Next / Last
                // and their long-press shuffled variants (Next/Last Shuffle) —
                // add the track to the queue without the obvious "music
                // started" feedback that Play Now gives, and the command
                // palette closes on select — so without this toast the user has
                // no signal the track actually reached the queue. Play Now and
                // its long-press Shuffle start playback immediately and provide
                // their own feedback, so they stay silent. addToQueueByData is
                // synchronous, so by here the add has genuinely happened.
                if (
                    playType === Play.NEXT ||
                    playType === Play.LAST ||
                    playType === Play.NEXT_SHUFFLE ||
                    playType === Play.LAST_SHUFFLE
                ) {
                    toast.success({
                        message: t('player.addedToQueue', {
                            defaultValue: 'Added "{{item}}" to the queue',
                            item: song.name,
                        }),
                    });
                }
            } else {
                addToQueueByFetch(server.id, [id], itemType, playType);
            }
        },
        [addToQueueByData, addToQueueByFetch, id, itemType, server.id, song, t],
    );

    const handlePlayNext = usePlayButtonClick({
        onClick: () => {
            handlePlay(Play.NEXT);
        },
        onLongPress: () => {
            handlePlay(LONG_PRESS_PLAY_BEHAVIOR[Play.NEXT]);
        },
    });

    const handlePlayNow = usePlayButtonClick({
        onClick: () => {
            handlePlay(Play.NOW);
        },
        onLongPress: () => {
            handlePlay(LONG_PRESS_PLAY_BEHAVIOR[Play.NOW]);
        },
    });

    const handlePlayLast = usePlayButtonClick({
        onClick: () => {
            handlePlay(Play.LAST);
        },
        onLongPress: () => {
            handlePlay(LONG_PRESS_PLAY_BEHAVIOR[Play.LAST]);
        },
    });

    const handleOpenPlaylistModal = useCallback(() => {
        const modalProps: {
            albumId?: string[];
            artistId?: string[];
            songId?: string[];
        } = {};

        switch (itemType) {
            case LibraryItem.ALBUM:
                modalProps.albumId = [id];
                break;
            case LibraryItem.ALBUM_ARTIST:
            case LibraryItem.ARTIST:
                modalProps.artistId = [id];
                break;
            case LibraryItem.QUEUE_SONG:
            case LibraryItem.SONG:
                modalProps.songId = [id];
                break;
            default:
                return;
        }

        openContextModal({
            innerProps: {
                ...modalProps,
            },
            modal: 'addToPlaylist',
            size: 'lg',
            title: t('page.contextMenu.addToPlaylist'),
        });
    }, [id, itemType, t]);

    const [isHovered, setIsHovered] = useState(false);
    const isTouch = useIsTouch();

    /*
     * Touch model: hide the inline play/next/last/add-to-playlist buttons
     * entirely. On touch a row tap PLAYS the song (see SearchSongsSection)
     * and a long-press opens the existing context menu — duplicating
     * those affordances as tiny ActionIcons makes the row noisy and
     * encourages mis-taps. On desktop these still surface on hover or
     * keyboard highlight.
     */
    const showControls = !isTouch && (isHighlighted || isHovered);

    return (
        <Flex
            gap="xl"
            justify="space-between"
            onMouseEnter={() => setIsHovered(true)}
            onMouseLeave={() => setIsHovered(false)}
            style={{ height: '40px', width: '100%' }}
        >
            <div className={styles.itemGrid} style={{ '--item-height': '40px' } as CSSProperties}>
                <div className={styles.imageWrapper}>
                    <ItemImage
                        alt="cover"
                        blurHash={song?.blurHash}
                        className={styles.image}
                        explicitStatus={explicitStatus ?? song?.explicitStatus ?? null}
                        height={40}
                        id={imageId}
                        itemType={itemType}
                        src={imageUrl}
                        thumbHash={song?.thumbHash}
                        type="table"
                        width={40}
                    />
                </div>
                <div className={styles.metadataWrapper}>
                    <Text overflow="hidden">
                        <HighlightedText query={highlightQuery} text={title} />
                    </Text>
                    <Text isMuted overflow="hidden" size="sm">
                        <HighlightedText query={highlightQuery} text={subtitle} />
                    </Text>
                </div>
            </div>
            {showControls && (
                <ActionIconGroup className={styles.controls}>
                    <PlayTooltip disabled={disabled} type={Play.NOW}>
                        <ActionIcon
                            icon="mediaPlay"
                            size="xs"
                            variant="default"
                            {...handlePlayNow.handlers}
                            {...handlePlayNow.props}
                            onKeyDown={createPlayKeyDownHandler(
                                Play.NOW,
                                Boolean(disabled ?? handlePlayNow.props.disabled),
                                handlePlay,
                            )}
                        />
                    </PlayTooltip>
                    <PlayTooltip disabled={disabled} type={Play.NEXT}>
                        <ActionIcon
                            icon="mediaPlayNext"
                            size="xs"
                            variant="default"
                            {...handlePlayNext.handlers}
                            {...handlePlayNext.props}
                            onKeyDown={createPlayKeyDownHandler(
                                Play.NEXT,
                                Boolean(disabled ?? handlePlayNext.props.disabled),
                                handlePlay,
                            )}
                        />
                    </PlayTooltip>
                    <PlayTooltip disabled={disabled} type={Play.LAST}>
                        <ActionIcon
                            icon="mediaPlayLast"
                            size="xs"
                            variant="default"
                            {...handlePlayLast.handlers}
                            {...handlePlayLast.props}
                            onKeyDown={createPlayKeyDownHandler(
                                Play.LAST,
                                Boolean(disabled ?? handlePlayLast.props.disabled),
                                handlePlay,
                            )}
                        />
                    </PlayTooltip>
                    <Tooltip disabled={disabled} label={t('action.addToPlaylist')}>
                        <ActionIcon
                            aria-label={t('action.addToPlaylist')}
                            icon="playlistAdd"
                            onClick={(event) => {
                                event.stopPropagation();
                                event.preventDefault();
                                handleOpenPlaylistModal();
                            }}
                            onKeyDown={(e) => {
                                if (e.key === ' ' || e.key === 'Enter') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    if (!disabled) {
                                        handleOpenPlaylistModal();
                                    }
                                } else if (e.key === 'Tab') {
                                    e.stopPropagation();
                                }
                            }}
                            size="xs"
                            variant="default"
                        />
                    </Tooltip>
                </ActionIconGroup>
            )}
        </Flex>
    );
};

export const LibraryCommandItem = memo(LibraryCommandItemComponent);
LibraryCommandItem.displayName = 'LibraryCommandItem';
