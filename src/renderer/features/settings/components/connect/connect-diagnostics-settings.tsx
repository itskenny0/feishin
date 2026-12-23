/**
 * Connect -> Diagnostics. Read-only view of peer-sync's live state:
 *   - MQTT client connection status + last error
 *   - Embedded broker status (desktop only)
 *   - Known peers and presence freshness
 *   - Last command frames (in and out)
 *   - Last state frames
 *   - Recent transport lane flips
 *   - Latency samples (when available)
 */
import type { TFunction } from 'i18next';

import { Alert, Badge, Group, ScrollArea, Stack, Table } from '@mantine/core';
import { memo, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { laneLabel } from '/@/renderer/features/jellyfin-remote-target/components/transport-pill';
import {
    type BrokerConnectionStatus,
    useDiagnostics,
} from '/@/renderer/features/peer-sync/diagnostics/diagnostics-store';
import { resetDiagnostics } from '/@/renderer/features/peer-sync/diagnostics/diagnostics-store';
import { SettingsSection } from '/@/renderer/features/settings/components/settings-section';
import { useCurrentServer } from '/@/renderer/store/auth.store';
import { usePeerSyncSettings, useSettingsStoreActions } from '/@/renderer/store/settings.store';
import { ActionIcon } from '/@/shared/components/action-icon/action-icon';
import { Button } from '/@/shared/components/button/button';
import { CopyButton } from '/@/shared/components/copy-button/copy-button';
import { Icon } from '/@/shared/components/icon/icon';
import { Text } from '/@/shared/components/text/text';

const statusColor: Record<BrokerConnectionStatus, string> = {
    connected: 'teal',
    connecting: 'yellow',
    disconnected: 'gray',
    errored: 'red',
    idle: 'gray',
};

/**
 * Capitalized fallbacks for the MQTT-client status badge. Rendered through
 * `t('page.setting.diagBrokerStatus.<status>', { defaultValue })` so the
 * label is translatable and presented consistently with the other badges
 * rather than as a raw lowercase enum token.
 */
const brokerStatusLabel: Record<BrokerConnectionStatus, string> = {
    connected: 'Connected',
    connecting: 'Connecting',
    disconnected: 'Disconnected',
    errored: 'Errored',
    idle: 'Idle',
};

const formatRelative = (t: TFunction, ts: number | undefined, now: number): string => {
    if (!ts) return '—';
    const dt = Math.max(0, now - ts);
    if (dt < 1500) return t('page.setting.diagAgoNow', { defaultValue: 'just now' });
    if (dt < 60_000) {
        return t('page.setting.diagAgoSeconds', {
            defaultValue: '{{value}}s ago',
            value: Math.round(dt / 1000),
        });
    }
    if (dt < 3_600_000) {
        return t('page.setting.diagAgoMinutes', {
            defaultValue: '{{value}}m ago',
            value: Math.round(dt / 60_000),
        });
    }
    return t('page.setting.diagAgoHours', {
        defaultValue: '{{value}}h ago',
        value: Math.round(dt / 3_600_000),
    });
};

const peerLabel = (peerId: string): string => {
    if (!peerId) return '(unknown)';
    return peerId.length > 12 ? `${peerId.slice(0, 6)}…${peerId.slice(-4)}` : peerId;
};

/**
 * Tiny inline copy affordance for the diagnostics tables. Surfaces the full
 * value on click while keeping the rendered cell tight; without it the
 * truncated peer id is genuinely unrecoverable from the UI.
 */
const CopyValue = ({ label, value }: { label: string; value: string }): React.JSX.Element => (
    <CopyButton timeout={1500} value={value}>
        {({ copied, copy }) => (
            <ActionIcon aria-label={label} onClick={copy} size="sm" variant="subtle">
                <Icon icon={copied ? 'check' : 'clipboardCopy'} size="xs" />
            </ActionIcon>
        )}
    </CopyButton>
);

export const ConnectDiagnosticsSettings = memo(() => {
    const { t } = useTranslation();
    const settings = usePeerSyncSettings();
    const currentServer = useCurrentServer();
    const { setSettings } = useSettingsStoreActions();
    // The room key (== broker auth password) is the Jellyfin username, derived
    // at runtime rather than stored, so show that here instead of the (now
    // vestigial) persisted settings.roomKey.
    const roomKey = currentServer?.username ?? '';

    const broker = useDiagnostics((s) => s.broker);
    const embedded = useDiagnostics((s) => s.embeddedBroker);
    const presence = useDiagnostics((s) => s.presence);
    const commands = useDiagnostics((s) => s.commands);
    const states = useDiagnostics((s) => s.states);
    const flips = useDiagnostics((s) => s.flips);
    const latency = useDiagnostics((s) => s.latency);

    // 1Hz tick to refresh relative timestamps without re-rendering on every
    // store mutation. Subscribing to setState keeps the entries fresh; this
    // tick just keeps the "12s ago" strings honest. Seed at 0 so the initial
    // render is deterministic (Date.now() in the render path violates the
    // react-hooks/purity rule); the effect bumps it immediately on mount.
    const [now, setNow] = useState(0);
    useEffect(() => {
        setNow(Date.now());
        const id = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(id);
    }, []);

    const presenceList = useMemo(() => Object.values(presence), [presence]);

    if (!settings.onboarded) {
        return (
            <Stack gap="sm">
                <Alert color="primary" variant="light">
                    {t('page.setting.connectDiagnosticsOnboardingCta', {
                        defaultValue: 'Set up Sync & Connect to see live diagnostics.',
                    })}
                </Alert>
                <Group justify="flex-start">
                    <Button onClick={() => setSettings({ tabSubpage: 'wizard' })} variant="filled">
                        {t('page.setting.connectOpenWizard', {
                            defaultValue: 'Open setup wizard',
                        })}
                    </Button>
                </Group>
            </Stack>
        );
    }
    if (!settings.jellyfinRemoteEnabled) {
        return (
            <Alert color="gray" variant="light">
                {t('page.setting.connectDiagnosticsMasterOff', {
                    defaultValue:
                        'Jellyfin Remote is turned off. Re-enable it under Sync & Connect -> Jellyfin Connect (MQTT) to see live diagnostics here.',
                })}
            </Alert>
        );
    }
    if (!settings.enabled) {
        return (
            <Alert color="gray" variant="light">
                {t('page.setting.connectDiagnosticsDisabled', {
                    defaultValue:
                        'Peer sync is disabled. Turn it on under Sync & Connect -> Jellyfin Connect (MQTT) to see live diagnostics here.',
                })}
            </Alert>
        );
    }

    return (
        <Stack gap="lg">
            <SettingsSection
                options={[
                    {
                        control: (
                            <Group gap="xs">
                                <Badge
                                    color={statusColor[broker.clientStatus]}
                                    size="lg"
                                    variant="filled"
                                >
                                    {t(`page.setting.diagBrokerStatus.${broker.clientStatus}`, {
                                        defaultValue: brokerStatusLabel[broker.clientStatus],
                                    })}
                                </Badge>
                                <Text isMuted size="sm">
                                    {formatRelative(t, broker.lastTransitionAt, now)}
                                </Text>
                            </Group>
                        ),
                        description: (
                            <Stack gap={2}>
                                <Group gap={4} wrap="nowrap">
                                    <Text isMuted isNoSelect size="sm">
                                        {settings.brokerUrl ||
                                            t('page.setting.diagnosticsBrokerAutoDiscover', {
                                                defaultValue: 'Auto-discover via mDNS',
                                            })}
                                    </Text>
                                    {settings.brokerUrl && (
                                        <CopyValue
                                            label={t('common.copy', { defaultValue: 'Copy' })}
                                            value={settings.brokerUrl}
                                        />
                                    )}
                                </Group>
                                {broker.lastErrorMessage && (
                                    <Text c="red" size="sm">
                                        {broker.lastErrorMessage}
                                    </Text>
                                )}
                            </Stack>
                        ),
                        title: t('page.setting.diagnosticsBroker', {
                            defaultValue: 'MQTT client',
                        }),
                    },
                    {
                        control: (
                            <Badge
                                color={embedded.running ? 'teal' : 'gray'}
                                size="lg"
                                variant={embedded.running ? 'filled' : 'outline'}
                            >
                                {embedded.running
                                    ? t('page.setting.diagEmbeddedRunning', {
                                          defaultValue: 'Running',
                                      })
                                    : embedded.enabled
                                      ? t('page.setting.diagEmbeddedStopped', {
                                            defaultValue: 'Stopped',
                                        })
                                      : t('page.setting.diagEmbeddedOff', {
                                            defaultValue: 'Off',
                                        })}
                            </Badge>
                        ),
                        description: (
                            <Text isMuted isNoSelect size="sm">
                                {embedded.listenAddress ||
                                    t('page.setting.diagnosticsEmbeddedOff', {
                                        defaultValue: 'Embedded broker is off',
                                    })}
                            </Text>
                        ),
                        title: t('page.setting.diagnosticsEmbedded', {
                            defaultValue: 'Embedded broker',
                        }),
                    },
                ]}
            />

            {(settings.peerId || roomKey) && (
                <Stack gap="xs">
                    <Text fw={600}>
                        {t('page.setting.diagnosticsIdentity', { defaultValue: 'Identity' })}
                    </Text>
                    {settings.peerId && (
                        <Group gap={6} wrap="nowrap">
                            <Text isMuted size="sm">
                                {t('page.setting.diagnosticsPeerId', { defaultValue: 'Peer ID' })}
                            </Text>
                            <Text size="sm">{peerLabel(settings.peerId)}</Text>
                            <CopyValue
                                label={t('page.setting.diagnosticsCopyPeerId', {
                                    defaultValue: 'Copy peer ID',
                                })}
                                value={settings.peerId}
                            />
                        </Group>
                    )}
                    {roomKey && (
                        <Group gap={6} wrap="nowrap">
                            <Text isMuted size="sm">
                                {t('page.setting.diagnosticsRoomKey', {
                                    defaultValue: 'Room (account)',
                                })}
                            </Text>
                            <Text size="sm">{roomKey}</Text>
                        </Group>
                    )}
                </Stack>
            )}

            <Stack gap="xs">
                <Group justify="space-between">
                    <Text fw={600}>
                        {t('page.setting.diagnosticsPeers', { defaultValue: 'Peers' })}
                    </Text>
                    <Text isMuted size="sm">
                        {presenceList.length}
                    </Text>
                </Group>
                {presenceList.length === 0 ? (
                    <Text isMuted size="sm">
                        {t('page.setting.diagnosticsNoPeers', {
                            defaultValue:
                                'No peers seen yet. Other Feishins on the same broker + room key will appear here once they come online.',
                        })}
                    </Text>
                ) : (
                    <ScrollArea offsetScrollbars type="auto">
                        <Table miw={420} withTableBorder>
                            <Table.Thead>
                                <Table.Tr>
                                    <Table.Th>
                                        {t('common.peer', { defaultValue: 'Peer' })}
                                    </Table.Th>
                                    <Table.Th>
                                        {t('common.status', { defaultValue: 'Status' })}
                                    </Table.Th>
                                    <Table.Th>
                                        {t('common.lastSeen', { defaultValue: 'Last seen' })}
                                    </Table.Th>
                                    <Table.Th>{t('common.rtt', { defaultValue: 'RTT' })}</Table.Th>
                                </Table.Tr>
                            </Table.Thead>
                            <Table.Tbody>
                                {presenceList.map((p) => {
                                    const lat = latency[p.peerId];
                                    return (
                                        <Table.Tr key={p.peerId}>
                                            <Table.Td>
                                                <Group gap={4} wrap="nowrap">
                                                    <span>{peerLabel(p.peerId)}</span>
                                                    <CopyValue
                                                        label={t(
                                                            'page.setting.diagnosticsCopyPeerId',
                                                            {
                                                                defaultValue: 'Copy peer ID',
                                                            },
                                                        )}
                                                        value={p.peerId}
                                                    />
                                                </Group>
                                            </Table.Td>
                                            <Table.Td>
                                                <Badge
                                                    color={p.online ? 'teal' : 'gray'}
                                                    size="sm"
                                                    variant={p.online ? 'filled' : 'outline'}
                                                >
                                                    {p.online
                                                        ? t('common.online', {
                                                              defaultValue: 'online',
                                                          })
                                                        : t('common.offline', {
                                                              defaultValue: 'offline',
                                                          })}
                                                </Badge>
                                            </Table.Td>
                                            <Table.Td>
                                                {formatRelative(t, p.lastSeenAt, now)}
                                            </Table.Td>
                                            <Table.Td>
                                                {lat ? `${Math.round(lat.rttMs)} ms` : '—'}
                                            </Table.Td>
                                        </Table.Tr>
                                    );
                                })}
                            </Table.Tbody>
                        </Table>
                    </ScrollArea>
                )}
            </Stack>

            <Stack gap="xs">
                <Group justify="space-between">
                    <Text fw={600}>
                        {t('page.setting.diagnosticsCommands', {
                            defaultValue: 'Recent commands',
                        })}
                    </Text>
                    <Text isMuted size="sm">
                        {commands.length}
                    </Text>
                </Group>
                {commands.length === 0 ? (
                    <Text isMuted size="sm">
                        {t('page.setting.diagnosticsNoCommands', {
                            defaultValue: 'No commands yet.',
                        })}
                    </Text>
                ) : (
                    <ScrollArea h={180} offsetScrollbars type="auto">
                        <Table miw={360}>
                            <Table.Tbody>
                                {[...commands].reverse().map((c, i) => (
                                    <Table.Tr key={`${c.ts}-${i}`}>
                                        <Table.Td style={{ width: 60 }}>
                                            <Badge
                                                color={
                                                    c.direction === 'outbound' ? 'blue' : 'grape'
                                                }
                                                size="sm"
                                                variant="light"
                                            >
                                                {c.direction === 'outbound'
                                                    ? t('common.outbound', { defaultValue: 'OUT' })
                                                    : t('common.inbound', { defaultValue: 'IN' })}
                                            </Badge>
                                        </Table.Td>
                                        <Table.Td style={{ width: 100 }}>{c.k}</Table.Td>
                                        <Table.Td>{peerLabel(c.peerId)}</Table.Td>
                                        <Table.Td style={{ textAlign: 'right', width: 80 }}>
                                            {formatRelative(t, c.ts, now)}
                                        </Table.Td>
                                    </Table.Tr>
                                ))}
                            </Table.Tbody>
                        </Table>
                    </ScrollArea>
                )}
            </Stack>

            <Stack gap="xs">
                <Group justify="space-between">
                    <Text fw={600}>
                        {t('page.setting.diagnosticsStates', {
                            defaultValue: 'Recent state frames',
                        })}
                    </Text>
                    <Text isMuted size="sm">
                        {states.length}
                    </Text>
                </Group>
                {states.length === 0 ? (
                    <Text isMuted size="sm">
                        {t('page.setting.diagnosticsNoStates', {
                            defaultValue: 'No state frames yet.',
                        })}
                    </Text>
                ) : (
                    <ScrollArea h={180} offsetScrollbars type="auto">
                        <Table miw={420}>
                            <Table.Tbody>
                                {[...states].reverse().map((s, i) => (
                                    <Table.Tr key={`${s.ts}-${i}`}>
                                        <Table.Td style={{ width: 60 }}>
                                            <Badge
                                                color={
                                                    s.direction === 'outbound' ? 'blue' : 'grape'
                                                }
                                                size="sm"
                                                variant="light"
                                            >
                                                {s.direction === 'outbound'
                                                    ? t('common.outbound', { defaultValue: 'OUT' })
                                                    : t('common.inbound', { defaultValue: 'IN' })}
                                            </Badge>
                                        </Table.Td>
                                        <Table.Td>{peerLabel(s.peerId)}</Table.Td>
                                        <Table.Td
                                            aria-label={
                                                s.paused
                                                    ? t('player.paused', { defaultValue: 'Paused' })
                                                    : t('player.playing', {
                                                          defaultValue: 'Playing',
                                                      })
                                            }
                                        >
                                            {s.paused ? '⏸' : '▶'}
                                        </Table.Td>
                                        <Table.Td>
                                            {s.trackTitle ? (
                                                <Text isNoSelect size="sm">
                                                    {s.trackTitle}
                                                </Text>
                                            ) : (
                                                '—'
                                            )}
                                        </Table.Td>
                                        <Table.Td style={{ textAlign: 'right', width: 80 }}>
                                            {formatRelative(t, s.ts, now)}
                                        </Table.Td>
                                    </Table.Tr>
                                ))}
                            </Table.Tbody>
                        </Table>
                    </ScrollArea>
                )}
            </Stack>

            <Stack gap="xs">
                <Group justify="space-between">
                    <Text fw={600}>
                        {t('page.setting.diagnosticsFlips', {
                            defaultValue: 'Transport flips',
                        })}
                    </Text>
                    <Text isMuted size="sm">
                        {flips.length}
                    </Text>
                </Group>
                {flips.length === 0 ? (
                    <Text isMuted size="sm">
                        {t('page.setting.diagnosticsNoFlips', {
                            defaultValue: 'No lane changes yet.',
                        })}
                    </Text>
                ) : (
                    <ScrollArea h={140} offsetScrollbars type="auto">
                        <Table miw={360}>
                            <Table.Tbody>
                                {[...flips].reverse().map((f, i) => (
                                    <Table.Tr key={`${f.ts}-${i}`}>
                                        <Table.Td>{peerLabel(f.peerId)}</Table.Td>
                                        <Table.Td>
                                            <Text isMuted size="sm">
                                                {laneLabel(f.from, t)}
                                            </Text>
                                        </Table.Td>
                                        <Table.Td>→</Table.Td>
                                        <Table.Td>
                                            <Text size="sm">{laneLabel(f.to, t)}</Text>
                                        </Table.Td>
                                        <Table.Td style={{ textAlign: 'right', width: 80 }}>
                                            {formatRelative(t, f.ts, now)}
                                        </Table.Td>
                                    </Table.Tr>
                                ))}
                            </Table.Tbody>
                        </Table>
                    </ScrollArea>
                )}
            </Stack>

            <Group justify="flex-end">
                <Button
                    aria-label={t('page.setting.diagnosticsClearAriaLabel', {
                        defaultValue: 'Clear diagnostics history',
                    })}
                    onClick={() => resetDiagnostics()}
                    size="compact-sm"
                    variant="default"
                >
                    {t('page.setting.diagnosticsClear', {
                        defaultValue: 'Clear history',
                    })}
                </Button>
            </Group>
        </Stack>
    );
});

ConnectDiagnosticsSettings.displayName = 'ConnectDiagnosticsSettings';
