// Mantine modal that surfaces the in-memory console ring buffer to the
// user. Linked from the Library sync dashboard so mobile users (who
// can't open devtools) have somewhere to read cache logs / warnings /
// errors from.

import type { ConsoleEntry } from '/@/renderer/utils/console-capture';

import { Button, Group, Modal, ScrollArea, Stack, Text } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import throttle from 'lodash/throttle';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
    clearConsoleBuffer,
    formatConsoleBuffer,
    getConsoleBuffer,
    subscribeToConsoleBuffer,
} from '/@/renderer/utils/console-capture';
import { copyText } from '/@/renderer/utils/save-text-file';
import { toast } from '/@/shared/components/toast/toast';

const levelColor: Record<ConsoleEntry['level'], string> = {
    debug: 'dimmed',
    error: 'red',
    info: 'blue',
    log: 'gray',
    warn: 'yellow',
};

const formatTime = (timestamp: number): string => {
    const d = new Date(timestamp);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    const ms = String(d.getMilliseconds()).padStart(3, '0');
    return `${hh}:${mm}:${ss}.${ms}`;
};

export const ConsoleLogViewer = () => {
    const { t } = useTranslation();
    const [opened, { close, open }] = useDisclosure(false);
    // A snapshot, because the ring buffer is mutated in place.
    const [entries, setEntries] = useState<ConsoleEntry[]>([]);

    // Subscribe to buffer changes only while the modal is open so we don't
    // re-render the rest of the app every time console.info fires, and at most
    // a few times a second when logging is chatty.
    useEffect(() => {
        if (!opened) return undefined;
        const sync = throttle(() => setEntries([...getConsoleBuffer()]), 250);
        const unsubscribe = subscribeToConsoleBuffer(sync);
        return () => {
            unsubscribe();
            sync.cancel();
        };
    }, [opened]);

    const handleOpen = () => {
        setEntries([...getConsoleBuffer()]);
        open();
    };

    // Newest entries are at the bottom: start there, once per opening.
    const scrollToBottom = useCallback((viewport: HTMLDivElement | null) => {
        if (viewport) viewport.scrollTop = viewport.scrollHeight;
    }, []);

    const handleCopy = async () => {
        try {
            await copyText(formatConsoleBuffer());
            toast.success({
                message: t('page.setting.consoleLogViewer.copySuccess', {
                    count: entries.length,
                }),
            });
        } catch {
            toast.error({ message: t('common.copyFailed') });
        }
    };

    return (
        <>
            <Button onClick={handleOpen} size="xs" variant="default">
                {t('page.setting.consoleLogViewer.openButton', { defaultValue: 'Show logs' })}
            </Button>
            <Modal
                onClose={close}
                opened={opened}
                size="xl"
                styles={{ body: { padding: 0 }, content: { maxHeight: '90vh' } }}
                title={t('page.setting.consoleLogViewer.title', { count: entries.length })}
            >
                <Stack gap={0}>
                    <Group justify="flex-end" p="sm">
                        <Button onClick={handleCopy} size="xs" variant="default">
                            {t('page.setting.consoleLogViewer.copy', {
                                defaultValue: 'Copy all',
                            })}
                        </Button>
                        <Button
                            color="red"
                            onClick={() => clearConsoleBuffer()}
                            size="xs"
                            variant="default"
                        >
                            {t('page.setting.consoleLogViewer.clear', {
                                defaultValue: 'Clear',
                            })}
                        </Button>
                    </Group>
                    <ScrollArea h="70vh" type="auto" viewportRef={scrollToBottom}>
                        <Stack gap={2} p="sm">
                            {entries.length === 0 ? (
                                <Text c="dimmed" size="sm" ta="center">
                                    {t('page.setting.consoleLogViewer.empty', {
                                        defaultValue: 'No log entries yet.',
                                    })}
                                </Text>
                            ) : (
                                entries.map((entry) => (
                                    <Text
                                        c={levelColor[entry.level]}
                                        ff="monospace"
                                        key={entry.id}
                                        size="xs"
                                        style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
                                    >
                                        [{formatTime(entry.timestamp)}] [{entry.level.toUpperCase()}
                                        ] {entry.args}
                                    </Text>
                                ))
                            )}
                        </Stack>
                    </ScrollArea>
                </Stack>
            </Modal>
        </>
    );
};
