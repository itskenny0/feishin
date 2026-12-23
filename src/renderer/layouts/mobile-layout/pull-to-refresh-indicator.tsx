import { motion } from 'motion/react';
import { RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import styles from './mobile-layout.module.css';

import { usePullToRefresh } from '/@/renderer/hooks/use-pull-to-refresh';
import { Icon } from '/@/shared/components/icon/icon';

interface PullToRefreshIndicatorProps {
    disabled: boolean;
    onRefresh: () => Promise<void>;
    targetRef: RefObject<HTMLElement | null>;
}

// Owns the pull state so a finger move re-renders only the indicator, not the
// whole mobile shell.
export const PullToRefreshIndicator = ({
    disabled,
    onRefresh,
    targetRef,
}: PullToRefreshIndicatorProps) => {
    const { t } = useTranslation();
    const { distance, refreshing } = usePullToRefresh(targetRef, { disabled, onRefresh });

    if (distance === 0 && !refreshing) return null;

    return (
        <motion.div
            animate={{
                opacity: refreshing ? 1 : Math.min(1, distance / 80),
                y: refreshing ? 56 : distance,
            }}
            aria-label={t('common.refreshing', { defaultValue: 'Refreshing' })}
            className={styles.pullToRefresh}
            initial={false}
            transition={{ duration: 0 }}
        >
            <Icon
                className={refreshing ? styles.pullToRefreshSpinning : undefined}
                icon="refresh"
                size="lg"
            />
        </motion.div>
    );
};
