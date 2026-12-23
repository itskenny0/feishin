import { Collapse, UnstyledButton } from '@mantine/core';
import { closeAllModals } from '@mantine/modals';
import isElectron from 'is-electron';
import { nanoid } from 'nanoid/non-secure';
import { FocusEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import styles from './server-form.module.css';

import { api } from '/@/renderer/api';
import {
    isLegacyAuth,
    isServerLock,
} from '/@/renderer/features/action-required/utils/window-properties';
import JellyfinIcon from '/@/renderer/features/servers/assets/jellyfin.png';
import NavidromeIcon from '/@/renderer/features/servers/assets/navidrome.png';
import SubsonicIcon from '/@/renderer/features/servers/assets/opensubsonic.png';
import { IgnoreCorsSslSwitches } from '/@/renderer/features/servers/components/ignore-cors-ssl-switches';
import { JellyfinQuickConnectButton } from '/@/renderer/features/servers/components/jellyfin-quick-connect-button';
import {
    JellyfinSignInMethod,
    JellyfinSignInMethodPicker,
} from '/@/renderer/features/servers/components/jellyfin-sign-in-method-picker';
import { useJellyfinQuickConnect } from '/@/renderer/features/servers/hooks/use-jellyfin-quick-connect';
import { useIsMobileShell } from '/@/renderer/hooks/use-breakpoint';
import { useAuthStoreActions, useServerList } from '/@/renderer/store';
import { normalizeInputUrl, normalizeServerUrl } from '/@/renderer/utils/normalize-server-url';
import { ActionIcon } from '/@/shared/components/action-icon/action-icon';
import { Box } from '/@/shared/components/box/box';
import { Button } from '/@/shared/components/button/button';
import { Checkbox } from '/@/shared/components/checkbox/checkbox';
import { Divider } from '/@/shared/components/divider/divider';
import { Group } from '/@/shared/components/group/group';
import { Icon } from '/@/shared/components/icon/icon';
import { ModalButton } from '/@/shared/components/modal/model-shared';
import { PasswordInput } from '/@/shared/components/password-input/password-input';
import { Stack } from '/@/shared/components/stack/stack';
import { TextInput } from '/@/shared/components/text-input/text-input';
import { Text } from '/@/shared/components/text/text';
import { toast } from '/@/shared/components/toast/toast';
import { useDisclosure } from '/@/shared/hooks/use-disclosure';
import { useFocusTrap } from '/@/shared/hooks/use-focus-trap';
import { useForm } from '/@/shared/hooks/use-form';
import { AuthenticationResponse, ServerListItemWithCredential } from '/@/shared/types/domain-types';
import { DiscoveredServerItem, ServerType, toServerType } from '/@/shared/types/types';

const autodiscover = isElectron() ? window.api.autodiscover : null;
const localSettings = isElectron() ? window.api.localSettings : null;

interface AddServerFormProps {
    onCancel: (() => void) | null;
}

interface ServerDetails {
    icon: string;
    name: string;
}

function useAutodiscovery() {
    const [isDone, setDone] = useState(false);
    const [servers, setServers] = useState<DiscoveredServerItem[]>([]);

    useEffect(() => {
        setServers([]);

        autodiscover
            ?.discover((newServer) => {
                setServers((tail) => [...tail, newServer]);
            })
            .then(() => {
                setDone(true);
            });
    }, []);

    return { isDone, servers };
}

const SERVER_TYPES: Record<ServerType, ServerDetails> = {
    [ServerType.JELLYFIN]: {
        icon: JellyfinIcon,
        name: 'Jellyfin',
    },
    [ServerType.NAVIDROME]: {
        icon: NavidromeIcon,
        name: 'Navidrome',
    },
    [ServerType.SUBSONIC]: {
        icon: SubsonicIcon,
        name: 'OpenSubsonic',
    },
};

function JellyfinFirstTypePicker({
    disabled,
    onChange,
    onPendingChange,
    pendingType,
    value,
}: {
    disabled?: boolean;
    onChange: (type: ServerType) => void;
    onPendingChange: (type: null | ServerType) => void;
    pendingType: null | ServerType;
    value: ServerType;
}) {
    const { t } = useTranslation();
    const [otherOpen, { toggle: toggleOther }] = useDisclosure(value !== ServerType.JELLYFIN);

    const handleSelect = (newType: ServerType) => {
        if (newType !== ServerType.JELLYFIN && value === ServerType.JELLYFIN) {
            onPendingChange(newType);
        } else {
            onPendingChange(null);
            onChange(newType);
        }
    };

    return (
        <Stack gap="sm">
            <ServerTypeCard
                disabled={disabled}
                icon={JellyfinIcon}
                isSelected={value === ServerType.JELLYFIN}
                label="Jellyfin"
                onClick={() => handleSelect(ServerType.JELLYFIN)}
            />
            <Button
                disabled={disabled}
                onClick={toggleOther}
                rightSection={<Icon icon={otherOpen ? 'arrowUpS' : 'arrowDownS'} size="sm" />}
                size="xs"
                variant="subtle"
            >
                {t('form.addServer.otherServerTypes')}
            </Button>
            <Collapse expanded={otherOpen}>
                <Group gap="sm" grow>
                    <ServerTypeCard
                        disabled={disabled}
                        icon={NavidromeIcon}
                        isSelected={value === ServerType.NAVIDROME}
                        label="Navidrome"
                        onClick={() => handleSelect(ServerType.NAVIDROME)}
                    />
                    <ServerTypeCard
                        disabled={disabled}
                        icon={SubsonicIcon}
                        isSelected={value === ServerType.SUBSONIC}
                        label="OpenSubsonic"
                        onClick={() => handleSelect(ServerType.SUBSONIC)}
                    />
                </Group>
            </Collapse>
            {/* Inline: a modal would replace, and unmount, the modal hosting this form */}
            {pendingType && value === ServerType.JELLYFIN && (
                <NonJellyfinWarning
                    onConfirm={() => {
                        onPendingChange(null);
                        onChange(pendingType);
                    }}
                    onRevert={() => onPendingChange(null)}
                    typeName={SERVER_TYPES[pendingType].name}
                />
            )}
        </Stack>
    );
}

function NonJellyfinWarning({
    onConfirm,
    onRevert,
    typeName,
}: {
    onConfirm: () => void;
    onRevert: () => void;
    typeName: string;
}) {
    const { t } = useTranslation();
    return (
        <Stack gap="md" role="alert">
            <Text fw={600}>{t('form.addServer.jellyfinWarning_title')}</Text>
            <Text>{t('form.addServer.jellyfinWarning_body')}</Text>
            <Group gap="sm" justify="flex-end">
                <Button onClick={onRevert} variant="default">
                    {t('form.addServer.jellyfinWarning_useJellyfin')}
                </Button>
                <Button onClick={onConfirm} variant="filled">
                    {t('form.addServer.jellyfinWarning_continue', { type: typeName })}
                </Button>
            </Group>
        </Stack>
    );
}

function ServerTypeCard({
    disabled,
    icon,
    isSelected,
    label,
    onClick,
}: {
    disabled?: boolean;
    icon: string;
    isSelected: boolean;
    label: string;
    onClick: () => void;
}) {
    return (
        <UnstyledButton
            aria-checked={isSelected}
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
            role="radio"
            style={{
                border: isSelected
                    ? '2px solid var(--mantine-color-primary-6)'
                    : '2px solid transparent',
                borderRadius: 'var(--mantine-radius-md)',
                cursor: disabled ? 'default' : 'pointer',
                opacity: disabled ? 0.6 : 1,
                padding: 'var(--mantine-spacing-md)',
                textAlign: 'center' as const,
                width: '100%',
            }}
        >
            <Stack align="center" gap="xs">
                <img alt={label} height={40} src={icon} width={40} />
                <Text fw={isSelected ? 700 : 400} size="sm">
                    {label}
                </Text>
            </Stack>
        </UnstyledButton>
    );
}

const URL_PLACEHOLDERS: Record<ServerType, string> = {
    [ServerType.JELLYFIN]: 'http://jellyfin.yourdomain.com',
    [ServerType.NAVIDROME]: 'http://navidrome.yourdomain.com',
    [ServerType.SUBSONIC]: 'http://your-subsonic-server.com',
};

const DEFAULT_NAMES: Record<ServerType, string> = {
    [ServerType.JELLYFIN]: 'My Jellyfin',
    [ServerType.NAVIDROME]: 'My Navidrome',
    [ServerType.SUBSONIC]: 'My OpenSubsonic',
};

function StepProgress({ current, total }: { current: number; total: number }) {
    const { t } = useTranslation();
    return (
        <Stack align="center" gap="xs">
            <Text c="dimmed" size="xs">
                {t('form.addServer.stepProgress', { current, total })}
            </Text>
            <Group gap="xs">
                {Array.from({ length: total }).map((_, i) => (
                    <Box
                        key={i}
                        style={{
                            background:
                                i < current
                                    ? 'var(--mantine-color-primary-6)'
                                    : 'var(--mantine-color-default-border)',
                            borderRadius: '50%',
                            height: 8,
                            width: 8,
                        }}
                    />
                ))}
            </Group>
        </Stack>
    );
}

export const AddServerForm = ({ onCancel }: AddServerFormProps) => {
    const { t } = useTranslation();
    const focusTrapRef = useFocusTrap(true);
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [isLoading, setIsLoading] = useState(false);
    const { addServer, setCurrentServer } = useAuthStoreActions();
    const serverList = useServerList();
    const { isDone, servers: discovered } = useAutodiscovery();
    const isMobileShell = useIsMobileShell();
    const [step, setStep] = useState(0);
    const [advancedOpen, { toggle: toggleAdvanced }] = useDisclosure(false);

    const serverLock = isServerLock();
    const isWizard = isMobileShell && onCancel === null;

    // Must be a STABLE callback. An inline ref function gets a new identity
    // every render, so React detaches + re-attaches it on each keystroke;
    // Mantine's focus trap then re-runs focusNode() and yanks focus back to
    // the [data-autofocus] field, so typing in any later field jumps to the
    // first one. Memoizing keeps the trap attached once.
    const setStackRef = useCallback(
        (node: HTMLDivElement | null) => {
            containerRef.current = node;
            focusTrapRef(node);
        },
        [focusTrapRef],
    );

    useEffect(() => {
        if (!isWizard) return;
        const timer = setTimeout(() => {
            const el = containerRef.current?.querySelector<HTMLElement>(
                '[data-autofocus]:not([disabled])',
            );
            el?.focus();
        }, 50);
        return () => clearTimeout(timer);
    }, [step, isWizard]);

    const form = useForm({
        initialValues: {
            enableAudiobooks: undefined,
            legacyAuth: isLegacyAuth(),
            name:
                (localSettings ? localSettings.env.SERVER_NAME : window.SERVER_NAME) ||
                (DEFAULT_NAMES[
                    ((localSettings
                        ? localSettings.env.SERVER_TYPE
                        : toServerType(window.SERVER_TYPE)) ?? ServerType.JELLYFIN) as ServerType
                ] ??
                    'My Server'),
            password: '',
            preferInstantMix: undefined,
            preferRemoteUrl: false,
            remoteUrl: '',
            savePassword: undefined,
            type:
                (localSettings
                    ? localSettings.env.SERVER_TYPE
                    : toServerType(window.SERVER_TYPE)) ?? ServerType.JELLYFIN,
            url: (localSettings ? localSettings.env.SERVER_URL : window.SERVER_URL) ?? 'http://',
            username: '',
        },
    });

    const mobileInputProps = isMobileShell
        ? {
              onFocus: (e: FocusEvent<HTMLInputElement>) =>
                  e.currentTarget.scrollIntoView({ behavior: 'smooth', block: 'center' }),
          }
        : {};

    const [signInMethod, setSignInMethod] = useState<JellyfinSignInMethod>('password');
    const showQuickConnect =
        form.values.type === ServerType.JELLYFIN && signInMethod === 'quickConnect';

    const {
        code: quickConnectCode,
        isLoading: isQuickConnectLoading,
        start: startQuickConnect,
        stop: stopQuickConnect,
    } = useJellyfinQuickConnect({
        onAuthenticated: (data) => {
            const url = form.values.url;
            const serverItem: ServerListItemWithCredential = {
                credential: data.credential,
                id: nanoid(),
                isAdmin: data.isAdmin,
                name: form.values.name,
                type: ServerType.JELLYFIN,
                url: normalizeServerUrl(url),
                userId: data.userId,
                username: data.username,
            };

            if (form.values.remoteUrl?.trim()) {
                serverItem.remoteUrl = normalizeInputUrl(form.values.remoteUrl);
            }

            if (form.values.preferRemoteUrl !== undefined) {
                serverItem.preferRemoteUrl = form.values.preferRemoteUrl;
            }

            if (form.values.preferInstantMix !== undefined) {
                serverItem.preferInstantMix = form.values.preferInstantMix;
            }

            if (form.values.enableAudiobooks !== undefined) {
                serverItem.enableAudiobooks = form.values.enableAudiobooks;
            }

            addServer(serverItem);
            setCurrentServer(serverItem);
            closeAllModals();
            toast.success({ message: t('form.addServer.success') });
        },
    });

    useEffect(() => {
        if (!showQuickConnect) stopQuickConnect();
    }, [showQuickConnect, stopQuickConnect]);

    const handleUrlBlur = (e: FocusEvent<HTMLInputElement>) => {
        const normalized = normalizeInputUrl(e.currentTarget.value);
        form.setFieldValue('url', normalized);
        form.getInputProps('url').onBlur?.(e);

        if (!normalized) return;

        const defaultName = DEFAULT_NAMES[form.values.type as ServerType] ?? 'My Server';
        const isStillDefault =
            !form.values.name || Object.values(DEFAULT_NAMES).includes(form.values.name);
        if (!isStillDefault) return;

        try {
            const url = new URL(normalized);
            const hostname = url.hostname.replace(/^www\./, '');
            const isRawAddress =
                /^\d+(\.\d+){3}$/.test(hostname) || // IPv4
                hostname.startsWith('[') || // IPv6
                hostname === 'localhost';
            if (isRawAddress) {
                form.setFieldValue('name', defaultName);
            } else {
                const firstSegment = hostname.split('.')[0];
                form.setFieldValue('name', firstSegment || defaultName);
            }
        } catch {
            // invalid URL — leave name as-is
        }
    };

    const urlHasHostname = (() => {
        try {
            return new URL(form.values.url).hostname.length > 0;
        } catch {
            return false;
        }
    })();

    const [pendingType, setPendingType] = useState<null | ServerType>(null);
    // An unanswered type warning blocks moving on, or the wrong type would be used
    const isTypePending = pendingType !== null && form.values.type === ServerType.JELLYFIN;

    const isSubmitDisabled =
        isTypePending ||
        !form.values.name ||
        !form.values.url ||
        (!showQuickConnect && !form.values.username);

    const handleSubmit = form.onSubmit(async (values) => {
        if (serverLock && Object.keys(serverList).length >= 1) {
            toast.error({
                message: t('error.serverLockSingleServer'),
            });
            return;
        }

        const authFunction = api.controller.authenticate;

        if (!authFunction) {
            return toast.error({
                message: t('error.invalidServer'),
            });
        }

        try {
            setIsLoading(true);
            const data: AuthenticationResponse | undefined = await authFunction(
                values.url,
                {
                    legacy: values.legacyAuth,
                    password: values.password,
                    username: values.username,
                },
                values.type as ServerType,
            );

            if (!data) {
                return toast.error({
                    message: t('error.authenticationFailed'),
                });
            }

            const serverItem: ServerListItemWithCredential = {
                credential: data.credential,
                id: nanoid(),
                isAdmin: data.isAdmin,
                name: values.name,
                type: values.type as ServerType,
                url: normalizeServerUrl(values.url),
                userId: data.userId,
                username: data.username,
            };

            if (values.preferInstantMix !== undefined) {
                serverItem.preferInstantMix = values.preferInstantMix;
            }

            if (values.enableAudiobooks !== undefined) {
                serverItem.enableAudiobooks = values.enableAudiobooks;
            }

            if (values.savePassword !== undefined) {
                serverItem.savePassword = values.savePassword;
            }

            if (values.remoteUrl?.trim()) {
                serverItem.remoteUrl = normalizeInputUrl(values.remoteUrl);
            }

            if (values.preferRemoteUrl !== undefined) {
                serverItem.preferRemoteUrl = values.preferRemoteUrl;
            }

            if (data.ndCredential !== undefined) {
                serverItem.ndCredential = data.ndCredential;
            }

            addServer(serverItem);
            setCurrentServer(serverItem);
            closeAllModals();

            toast.success({
                message: t('form.addServer.success'),
            });

            if (localSettings && values.savePassword) {
                const saved = await localSettings.passwordSet(values.password, serverItem.id);
                if (!saved) {
                    toast.error({
                        message: t('form.addServer.error', {
                            context: 'savePassword',
                        }),
                    });
                }
            }
        } catch (err: any) {
            setIsLoading(false);
            return toast.error({ message: err?.message });
        }

        return setIsLoading(false);
    });

    return (
        <form className={styles.form} onSubmit={handleSubmit}>
            <Stack gap="md" ref={setStackRef}>
                {isWizard ? (
                    <>
                        {/* Wizard header */}
                        <Group align="center" justify="space-between">
                            {step > 0 ? (
                                <ActionIcon
                                    aria-label={t('common.back')}
                                    icon="arrowLeft"
                                    onClick={() => setStep((s) => s - 1)}
                                    variant="subtle"
                                />
                            ) : (
                                <Box style={{ width: 28 }} />
                            )}
                            <StepProgress current={step + 1} total={3} />
                            <Box style={{ width: 28 }} />
                        </Group>

                        {/* Step 0: Server type */}
                        {step === 0 && (
                            <Stack gap="md">
                                <JellyfinFirstTypePicker
                                    disabled={serverLock}
                                    onChange={(type) => form.setFieldValue('type', type)}
                                    onPendingChange={setPendingType}
                                    pendingType={pendingType}
                                    value={form.values.type as ServerType}
                                />
                                <Button
                                    disabled={isTypePending}
                                    fullWidth
                                    onClick={() => setStep(1)}
                                >
                                    {t('common.continue')}
                                </Button>
                            </Stack>
                        )}

                        {/* Step 1: Server details */}
                        {step === 1 && (
                            <Stack gap="md">
                                {/* Autodiscovery chips — Electron only */}
                                {isElectron() && (
                                    <Stack gap="xs">
                                        {!isDone && discovered.length === 0 && (
                                            <Text c="dimmed" size="xs">
                                                {t('form.addServer.scanning')}
                                            </Text>
                                        )}
                                        {discovered.map((server) => (
                                            <Button
                                                key={server.url}
                                                leftSection={
                                                    <img
                                                        alt={SERVER_TYPES[server.type].name}
                                                        height={16}
                                                        src={SERVER_TYPES[server.type].icon}
                                                        width={16}
                                                    />
                                                }
                                                onClick={() =>
                                                    form.setValues({
                                                        name: server.name,
                                                        type: server.type,
                                                        url: server.url,
                                                    })
                                                }
                                                size="xs"
                                                variant="light"
                                            >
                                                {server.name} ({new URL(server.url).hostname})
                                            </Button>
                                        ))}
                                    </Stack>
                                )}
                                <TextInput
                                    autoCapitalize="none"
                                    autoComplete="url"
                                    autoCorrect="off"
                                    data-autofocus
                                    disabled={serverLock}
                                    enterKeyHint="next"
                                    error={
                                        form.values.url.length > 'http://'.length && !urlHasHostname
                                            ? t('form.addServer.urlInvalid')
                                            : undefined
                                    }
                                    inputMode="url"
                                    label={t('form.addServer.input', { context: 'url' })}
                                    placeholder={URL_PLACEHOLDERS[form.values.type as ServerType]}
                                    required
                                    spellCheck={false}
                                    {...form.getInputProps('url')}
                                    {...mobileInputProps}
                                    onBlur={handleUrlBlur}
                                />
                                <TextInput
                                    disabled={serverLock}
                                    enterKeyHint="next"
                                    label={t('form.addServer.input', { context: 'name' })}
                                    required
                                    {...form.getInputProps('name')}
                                    {...mobileInputProps}
                                />
                                <TextInput
                                    autoCapitalize="none"
                                    autoComplete="url"
                                    autoCorrect="off"
                                    description={t('form.addServer.input', {
                                        context: 'remoteUrlDescription',
                                    })}
                                    disabled={serverLock}
                                    inputMode="url"
                                    label={t('form.addServer.input', { context: 'remoteUrl' })}
                                    placeholder={t('form.addServer.input', {
                                        context: 'remoteUrlPlaceholder',
                                    })}
                                    spellCheck={false}
                                    {...form.getInputProps('remoteUrl')}
                                    {...mobileInputProps}
                                />
                                {form.values.remoteUrl && (
                                    <Checkbox
                                        label={t('form.addServer.input', {
                                            context: 'preferRemoteUrl',
                                        })}
                                        {...form.getInputProps('preferRemoteUrl', {
                                            type: 'checkbox',
                                        })}
                                    />
                                )}
                                <Button
                                    disabled={
                                        !form.values.url || !form.values.name || !urlHasHostname
                                    }
                                    fullWidth
                                    onClick={() => setStep(2)}
                                >
                                    {t('common.continue')}
                                </Button>
                            </Stack>
                        )}

                        {/* Step 2: Credentials */}
                        {step === 2 && (
                            <Stack gap="md">
                                {form.values.type === ServerType.JELLYFIN && (
                                    <JellyfinSignInMethodPicker
                                        onChange={setSignInMethod}
                                        value={signInMethod}
                                    />
                                )}
                                {!showQuickConnect && (
                                    <>
                                        <TextInput
                                            autoCapitalize="none"
                                            autoComplete="username"
                                            autoCorrect="off"
                                            data-autofocus
                                            enterKeyHint="next"
                                            label={t('form.addServer.input', {
                                                context: 'username',
                                            })}
                                            required
                                            spellCheck={false}
                                            {...form.getInputProps('username')}
                                            {...mobileInputProps}
                                        />
                                        <PasswordInput
                                            autoComplete="current-password"
                                            description={
                                                form.values.type === ServerType.NAVIDROME &&
                                                t('form.addServer.input', {
                                                    context: 'passwordNoSSO',
                                                })
                                            }
                                            enterKeyHint="go"
                                            label={t('form.addServer.input', {
                                                context: 'password',
                                            })}
                                            {...form.getInputProps('password')}
                                            {...mobileInputProps}
                                        />
                                    </>
                                )}
                                {localSettings && form.values.type === ServerType.NAVIDROME && (
                                    <Checkbox
                                        label={t('form.addServer.input', {
                                            context: 'savePassword',
                                        })}
                                        {...form.getInputProps('savePassword', {
                                            type: 'checkbox',
                                        })}
                                    />
                                )}
                                {form.values.type === ServerType.SUBSONIC && (
                                    <Checkbox
                                        disabled={serverLock}
                                        label={t('form.addServer.input', {
                                            context: 'legacyAuthentication',
                                        })}
                                        {...form.getInputProps('legacyAuth', {
                                            type: 'checkbox',
                                        })}
                                    />
                                )}
                                {form.values.type === ServerType.JELLYFIN && (
                                    <>
                                        <Checkbox
                                            description={t('form.addServer.input', {
                                                context: 'preferInstantMixDescription',
                                            })}
                                            label={t('form.addServer.input', {
                                                context: 'preferInstantMix',
                                            })}
                                            {...form.getInputProps('preferInstantMix', {
                                                type: 'checkbox',
                                            })}
                                        />
                                        <Checkbox
                                            description={t('form.addServer.input', {
                                                context: 'enableAudiobooksDescription',
                                            })}
                                            label={t('form.addServer.input', {
                                                context: 'enableAudiobooks',
                                            })}
                                            {...form.getInputProps('enableAudiobooks', {
                                                type: 'checkbox',
                                            })}
                                        />
                                    </>
                                )}
                                {isElectron() && (
                                    <>
                                        <Divider />
                                        <Button
                                            onClick={toggleAdvanced}
                                            rightSection={
                                                <Icon
                                                    icon={advancedOpen ? 'arrowUpS' : 'arrowDownS'}
                                                    size="sm"
                                                />
                                            }
                                            size="xs"
                                            variant="subtle"
                                        >
                                            {t('form.addServer.advanced')}
                                        </Button>
                                        <Collapse expanded={advancedOpen}>
                                            <IgnoreCorsSslSwitches />
                                        </Collapse>
                                        <Divider />
                                    </>
                                )}
                                {showQuickConnect && (
                                    <JellyfinQuickConnectButton
                                        code={quickConnectCode}
                                        disabled={!form.values.name || !form.values.url}
                                        isLoading={isQuickConnectLoading}
                                        onStart={() => startQuickConnect(form.values.url)}
                                        onStop={stopQuickConnect}
                                        url={form.values.url}
                                    />
                                )}
                                {!showQuickConnect && (
                                    <Group grow justify="flex-end">
                                        <ModalButton
                                            disabled={isSubmitDisabled}
                                            loading={isLoading}
                                            type="submit"
                                            variant="filled"
                                        >
                                            {t('common.connect')}
                                        </ModalButton>
                                    </Group>
                                )}
                            </Stack>
                        )}
                    </>
                ) : (
                    /* ── Single-page layout (tablet+, desktop, modal context) ── */
                    <>
                        <JellyfinFirstTypePicker
                            disabled={serverLock}
                            onChange={(type) => form.setFieldValue('type', type)}
                            onPendingChange={setPendingType}
                            pendingType={pendingType}
                            value={form.values.type as ServerType}
                        />
                        {isMobileShell ? (
                            <Stack gap="md">
                                <TextInput
                                    data-autofocus
                                    disabled={serverLock}
                                    enterKeyHint="next"
                                    label={t('form.addServer.input', { context: 'name' })}
                                    required
                                    {...form.getInputProps('name')}
                                    {...mobileInputProps}
                                />
                                <TextInput
                                    autoCapitalize="none"
                                    autoComplete="url"
                                    autoCorrect="off"
                                    disabled={serverLock}
                                    enterKeyHint="next"
                                    inputMode="url"
                                    label={t('form.addServer.input', { context: 'url' })}
                                    placeholder={URL_PLACEHOLDERS[form.values.type as ServerType]}
                                    required
                                    spellCheck={false}
                                    {...form.getInputProps('url')}
                                    {...mobileInputProps}
                                    onBlur={handleUrlBlur}
                                />
                            </Stack>
                        ) : (
                            <Group grow>
                                <TextInput
                                    data-autofocus
                                    disabled={serverLock}
                                    label={t('form.addServer.input', { context: 'name' })}
                                    required
                                    {...form.getInputProps('name')}
                                />
                                <TextInput
                                    autoCapitalize="none"
                                    autoComplete="url"
                                    autoCorrect="off"
                                    disabled={serverLock}
                                    inputMode="url"
                                    label={t('form.addServer.input', { context: 'url' })}
                                    placeholder={URL_PLACEHOLDERS[form.values.type as ServerType]}
                                    required
                                    spellCheck={false}
                                    {...form.getInputProps('url')}
                                    onBlur={handleUrlBlur}
                                />
                            </Group>
                        )}
                        {/* Autodiscovery chips — Electron only */}
                        {isElectron() && (
                            <Stack gap="xs">
                                {!isDone && discovered.length === 0 && (
                                    <Text c="dimmed" size="xs">
                                        {t('form.addServer.scanning')}
                                    </Text>
                                )}
                                {discovered.map((server) => (
                                    <Button
                                        key={server.url}
                                        leftSection={
                                            <img
                                                alt={SERVER_TYPES[server.type].name}
                                                height={16}
                                                src={SERVER_TYPES[server.type].icon}
                                                width={16}
                                            />
                                        }
                                        onClick={() =>
                                            form.setValues({
                                                name: server.name,
                                                type: server.type,
                                                url: server.url,
                                            })
                                        }
                                        size="xs"
                                        variant="light"
                                    >
                                        {server.name} ({new URL(server.url).hostname})
                                    </Button>
                                ))}
                            </Stack>
                        )}
                        <TextInput
                            autoCapitalize="none"
                            autoComplete="url"
                            autoCorrect="off"
                            description={t('form.addServer.input', {
                                context: 'remoteUrlDescription',
                            })}
                            disabled={serverLock}
                            inputMode="url"
                            label={t('form.addServer.input', { context: 'remoteUrl' })}
                            placeholder={t('form.addServer.input', {
                                context: 'remoteUrlPlaceholder',
                            })}
                            spellCheck={false}
                            {...form.getInputProps('remoteUrl')}
                        />
                        {form.values.remoteUrl && (
                            <Checkbox
                                label={t('form.addServer.input', { context: 'preferRemoteUrl' })}
                                {...form.getInputProps('preferRemoteUrl', { type: 'checkbox' })}
                            />
                        )}
                        {form.values.type === ServerType.JELLYFIN && (
                            <JellyfinSignInMethodPicker
                                onChange={setSignInMethod}
                                value={signInMethod}
                            />
                        )}
                        {!showQuickConnect && (
                            <>
                                <TextInput
                                    autoCapitalize="none"
                                    autoComplete="username"
                                    autoCorrect="off"
                                    enterKeyHint="next"
                                    label={t('form.addServer.input', { context: 'username' })}
                                    required
                                    spellCheck={false}
                                    {...form.getInputProps('username')}
                                    {...mobileInputProps}
                                />
                                <PasswordInput
                                    autoComplete="current-password"
                                    description={
                                        form.values.type === ServerType.NAVIDROME &&
                                        t('form.addServer.input', { context: 'passwordNoSSO' })
                                    }
                                    enterKeyHint="go"
                                    label={t('form.addServer.input', { context: 'password' })}
                                    {...form.getInputProps('password')}
                                    {...mobileInputProps}
                                />
                            </>
                        )}
                        {localSettings && form.values.type === ServerType.NAVIDROME && (
                            <Checkbox
                                label={t('form.addServer.input', { context: 'savePassword' })}
                                {...form.getInputProps('savePassword', { type: 'checkbox' })}
                            />
                        )}
                        {form.values.type === ServerType.SUBSONIC && (
                            <Checkbox
                                disabled={serverLock}
                                label={t('form.addServer.input', {
                                    context: 'legacyAuthentication',
                                })}
                                {...form.getInputProps('legacyAuth', { type: 'checkbox' })}
                            />
                        )}
                        {form.values.type === ServerType.JELLYFIN && (
                            <>
                                <Checkbox
                                    description={t('form.addServer.input', {
                                        context: 'preferInstantMixDescription',
                                    })}
                                    label={t('form.addServer.input', {
                                        context: 'preferInstantMix',
                                    })}
                                    {...form.getInputProps('preferInstantMix', {
                                        type: 'checkbox',
                                    })}
                                />
                                <Checkbox
                                    description={t('form.addServer.input', {
                                        context: 'enableAudiobooksDescription',
                                    })}
                                    label={t('form.addServer.input', {
                                        context: 'enableAudiobooks',
                                    })}
                                    {...form.getInputProps('enableAudiobooks', {
                                        type: 'checkbox',
                                    })}
                                />
                            </>
                        )}
                        {isElectron() && (
                            <>
                                <Divider />
                                <IgnoreCorsSslSwitches />
                                <Divider />
                            </>
                        )}
                        {showQuickConnect && (
                            <JellyfinQuickConnectButton
                                code={quickConnectCode}
                                disabled={!form.values.name || !form.values.url}
                                isLoading={isQuickConnectLoading}
                                onStart={() => startQuickConnect(form.values.url)}
                                onStop={stopQuickConnect}
                                url={form.values.url}
                            />
                        )}
                        <Group grow justify="flex-end">
                            {onCancel && (
                                <ModalButton onClick={onCancel}>{t('common.cancel')}</ModalButton>
                            )}
                            {!showQuickConnect && (
                                <ModalButton
                                    disabled={isSubmitDisabled}
                                    loading={isLoading}
                                    type="submit"
                                    variant="filled"
                                >
                                    {t('common.add')}
                                </ModalButton>
                            )}
                        </Group>
                    </>
                )}
            </Stack>
        </form>
    );
};
