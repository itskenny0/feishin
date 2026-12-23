import { t } from 'i18next';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useLocation } from 'react-router';

import styles from './popover-play-queue.module.css';

import { ItemListHandle } from '/@/renderer/components/item-list/types';
import { PlayQueue } from '/@/renderer/features/now-playing/components/play-queue';
import { PlayQueueListControls } from '/@/renderer/features/now-playing/components/play-queue-list-controls';
import { ActionIcon } from '/@/shared/components/action-icon/action-icon';
import { Popover } from '/@/shared/components/popover/popover';
import { Stack } from '/@/shared/components/stack/stack';
import { useDisclosure } from '/@/shared/hooks/use-disclosure';
import { ItemListKey } from '/@/shared/types/types';

interface PopoverPlayQueueProps {
    onClose?: () => void;
    onToggle?: (e: React.MouseEvent<HTMLButtonElement>) => void;
    opened?: boolean;
    /**
     * Total queue length. When > 0 a small numeric badge is rendered
     * in the top-right corner of the queue toggle button. Values
     * over 99 collapse to "99+" to keep the badge size constant.
     */
    queueLength?: number;
}

export const PopoverPlayQueue = ({
    onClose,
    onToggle,
    opened: controlledOpened,
    queueLength = 0,
}: PopoverPlayQueueProps = {}) => {
    const queueRef = useRef<ItemListHandle | null>(null);
    const [search, setSearch] = useState<string | undefined>(undefined);

    const [internalOpened, internalHandlers] = useDisclosure(false);

    const opened = controlledOpened !== undefined ? controlledOpened : internalOpened;
    const handleClose = onClose ? onClose : internalHandlers.close;
    const handleToggle = onToggle ? onToggle : internalHandlers.toggle;

    // Mantine's outside-click and Escape handling also fire for the queue's menus
    // and modals (portalled, but React children), so both are done here by DOM
    // position instead.
    const targetRef = useRef<HTMLDivElement>(null);
    const dropdownRef = useRef<HTMLDivElement>(null);
    const dismiss = useEffectEvent((event: Event) => {
        const node = event.target as Node;
        const isFromApp = node === document.body || document.getElementById('root')?.contains(node);
        if (event instanceof KeyboardEvent) {
            if (event.key !== 'Escape') return;
            if (!isFromApp && !dropdownRef.current?.contains(node)) return;
        } else if (!isFromApp || targetRef.current?.contains(node)) {
            // The toggle button handles its own presses.
            return;
        }
        handleClose();
    });

    useEffect(() => {
        if (!opened) return undefined;
        const listener = (event: Event) => dismiss(event);
        document.addEventListener('pointerdown', listener);
        // Capture: an open tooltip swallows Escape before it bubbles this far.
        document.addEventListener('keydown', listener, true);
        return () => {
            document.removeEventListener('pointerdown', listener);
            document.removeEventListener('keydown', listener, true);
        };
    }, [opened]);

    // Following a link (or going back) must not leave the queue over the new page.
    const { pathname } = useLocation();
    const closeOnNavigate = useEffectEvent(() => handleClose());
    useEffect(() => closeOnNavigate(), [pathname]);

    return (
        <Popover
            arrowSize={24}
            closeOnClickOutside={false}
            closeOnEscape={false}
            offset={12}
            opened={opened}
            position="top"
            transitionProps={{
                transition: 'fade',
            }}
            withArrow
            // Level with modals and the fullscreen player (200), so DOM order
            // decides: above the player, below the queue's own dialogs.
            zIndex={200}
        >
            <Popover.Target>
                <div className={styles.queueButtonWrapper} ref={targetRef}>
                    <ActionIcon
                        icon="arrowUpToLine"
                        iconProps={{
                            size: 'lg',
                        }}
                        onClick={handleToggle}
                        size="sm"
                        tooltip={{
                            label: t('player.viewQueue'),
                            openDelay: 400,
                        }}
                        variant="subtle"
                    />
                    {queueLength > 0 && (
                        <span aria-hidden className={styles.queueBadge}>
                            {queueLength > 99 ? '99+' : queueLength}
                        </span>
                    )}
                </div>
            </Popover.Target>
            <Popover.Dropdown
                h="600px"
                mah="80dvh"
                opacity={0.95}
                p="xs"
                ref={dropdownRef}
                w="560px"
            >
                <Stack gap={0} h="100%" w="100%">
                    <PlayQueueListControls
                        handleSearch={setSearch}
                        searchTerm={search}
                        tableRef={queueRef}
                        type={ItemListKey.SIDE_QUEUE}
                    />
                    <PlayQueue
                        listKey={ItemListKey.SIDE_QUEUE}
                        ref={queueRef}
                        searchTerm={search}
                    />
                </Stack>
            </Popover.Dropdown>
        </Popover>
    );
};
