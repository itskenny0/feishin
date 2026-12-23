import { openContextModal } from '@mantine/modals';
import { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import styles from './list-config-menu.module.css';

import i18n from '/@/i18n/i18n';
import { SettingsButton } from '/@/renderer/features/shared/components/settings-button';
import { useIsMobileShell } from '/@/renderer/hooks/use-breakpoint';
import { ActionIconProps } from '/@/shared/components/action-icon/action-icon';
import { Divider } from '/@/shared/components/divider/divider';
import { Group } from '/@/shared/components/group/group';
import { Icon } from '/@/shared/components/icon/icon';
import { Stack } from '/@/shared/components/stack/stack';
import { Switch } from '/@/shared/components/switch/switch';
import { Table } from '/@/shared/components/table/table';
import { Text } from '/@/shared/components/text/text';
import { ItemListKey, ListDisplayType } from '/@/shared/types/types';

export const SONG_DISPLAY_TYPES: ListConfigMenuDisplayTypeConfig[] = [
    { hidden: true, value: ListDisplayType.DETAIL },
];

// Translated at render: this module loads before the user's language does.
const DisplayTypeLabel = ({
    icon,
    labelKey,
}: {
    icon: 'layoutDetail' | 'layoutGrid' | 'layoutTable';
    labelKey: string;
}) => {
    const { t } = useTranslation();

    return (
        <Group align="center" gap="sm" justify="center" p="sm" wrap="nowrap">
            <Icon icon={icon} size="lg" />
            {t(labelKey) as string}
        </Group>
    );
};

export const DISPLAY_TYPES = [
    {
        label: <DisplayTypeLabel icon="layoutTable" labelKey="table.config.view.table" />,
        value: ListDisplayType.TABLE,
    },
    {
        label: <DisplayTypeLabel icon="layoutGrid" labelKey="table.config.view.grid" />,
        value: ListDisplayType.GRID,
    },
    {
        label: <DisplayTypeLabel icon="layoutDetail" labelKey="table.config.view.detail" />,
        value: ListDisplayType.DETAIL,
    },
    // {
    //     disabled: true,
    //     label: (
    //         <Stack align="center" p="sm">
    //             <Icon icon="layoutList" size="lg" />
    //             {i18n.t('table.config.view.list') as string}
    //         </Stack>
    //     ),
    //     value: ListDisplayType.LIST,
    // },
];

export const ListConfigBooleanControl = ({
    onChange,
    value,
}: {
    onChange: (value: boolean) => void;
    value: boolean;
}) => {
    return (
        <Group justify="flex-end" w="100%">
            <Switch checked={value} onChange={(e) => onChange(e.currentTarget.checked)} />
        </Group>
    );
};

export interface ListConfigMenuDetailConfig {
    optionsConfig?: ListConfigMenuOptionsConfig['detail'];
    tableColumnsData: { label: string; value: string }[];
    tableKey: 'detail';
}

export interface ListConfigMenuDisplayTypeConfig {
    disabled?: boolean;
    hidden?: boolean;
    value: ListDisplayType;
}

export interface ListConfigMenuFormProps {
    detailConfig?: ListConfigMenuDetailConfig;
    displayTypes?: ListConfigMenuDisplayTypeConfig[];
    listKey: ItemListKey;
    optionsConfig?: ListConfigMenuOptionsConfig;
    tableColumnsData: { label: string; value: string }[];
}

export interface ListConfigMenuOptionConfig {
    disabled?: boolean;
    hidden?: boolean;
}

export interface ListConfigMenuOptionsConfig {
    detail?: {
        [key: string]: ListConfigMenuOptionConfig;
    };
    grid?: {
        [key: string]: ListConfigMenuOptionConfig;
    };
    table?: {
        [key: string]: ListConfigMenuOptionConfig;
    };
}

export interface ListConfigMenuProps extends ListConfigMenuFormProps {
    buttonProps?: ActionIconProps;
}

export const ListConfigMenu = ({ buttonProps, ...formProps }: ListConfigMenuProps) => {
    // On the mobile shell the config modal goes full-screen so the
    // SegmentedControl (Table / Grid / Detail) and the dense column-toggle
    // table are bounded by the viewport instead of the desktop `xl` width,
    // which on a phone overflowed past the screen edges.
    const isMobileShell = useIsMobileShell();
    return (
        <SettingsButton
            {...buttonProps}
            onClick={() => {
                openContextModal({
                    fullScreen: isMobileShell,
                    innerProps: formProps,
                    modal: 'listConfigSettings',
                    size: 'xl',
                    styles: isMobileShell
                        ? {
                              body: {
                                  overflowY: 'auto',
                                  paddingBottom:
                                      'calc(var(--theme-spacing-md) + max(env(safe-area-inset-bottom, 0px), var(--android-safe-bottom, 0px)))',
                              },
                              content: {
                                  height: '100dvh',
                                  maxHeight: '100dvh',
                                  maxWidth: '100vw',
                                  width: '100vw',
                              },
                              header: {
                                  paddingTop:
                                      'calc(var(--theme-spacing-md) + max(env(safe-area-inset-top, 0px), var(--android-safe-top, 0px)))',
                              },
                          }
                        : undefined,
                    // Mobile full-screen sheet has no overlay to tap, so keep a
                    // titled header with a close X there.
                    title: isMobileShell ? i18n.t('common.configure') : undefined,
                    withCloseButton: isMobileShell,
                });
            }}
        />
    );
};

export const ListConfigTable = ({
    options,
}: {
    options: {
        component: ReactNode;
        description?: ReactNode | string;
        id: string;
        isDivider?: boolean;
        isHidden?: boolean;
        label?: ReactNode | string;
    }[];
}) => {
    return (
        <Table
            className={styles.table}
            classNames={{
                td: styles.td,
                th: styles.th,
            }}
            onClick={(e) => e.stopPropagation()}
            variant="vertical"
            withColumnBorders={false}
            withRowBorders={false}
            withTableBorder={false}
        >
            <Table.Tbody>
                {options.map((option) => {
                    if (option.isHidden) {
                        return null;
                    }

                    if (option.isDivider) {
                        return (
                            <Table.Tr key={option.id}>
                                <Table.Td className={styles.dividerCell} colSpan={2}>
                                    <Divider />
                                </Table.Td>
                            </Table.Tr>
                        );
                    }

                    return (
                        <Table.Tr key={option.id}>
                            {(option.label !== undefined || option.description !== undefined) && (
                                <Table.Th>
                                    {option.description !== undefined ? (
                                        <Stack gap="xs">
                                            <Text isNoSelect size="sm">
                                                {option.label}
                                            </Text>
                                            <Text isMuted isNoSelect size="xs">
                                                {option.description}
                                            </Text>
                                        </Stack>
                                    ) : (
                                        option.label
                                    )}
                                </Table.Th>
                            )}
                            <Table.Td>
                                <div className={styles.control}>{option.component}</div>
                            </Table.Td>
                        </Table.Tr>
                    );
                })}
            </Table.Tbody>
        </Table>
    );
};
