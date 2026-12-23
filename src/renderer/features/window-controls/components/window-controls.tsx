import clsx from 'clsx';
import isElectron from 'is-electron';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
    RiCheckboxBlankLine,
    RiCheckboxMultipleBlankLine,
    RiCloseLine,
    RiSubtractLine,
} from 'react-icons/ri';

import styles from './window-controls.module.css';

const browser = isElectron() ? window.api.browser : null;

export const WindowControls = () => {
    const { t } = useTranslation();
    const [max, setMax] = useState(() => browser?.isMaximized() ?? false);

    useEffect(() => browser?.onMaximizedChange(setMax), []);

    const handleMinimize = useCallback(() => {
        browser?.minimize();
    }, []);

    const handleMaximize = useCallback(() => {
        browser?.maximize();
    }, []);

    const handleClose = useCallback(() => {
        browser?.exit();
    }, []);

    if (!isElectron()) {
        return null;
    }

    return (
        <div className={styles.windowsButtonGroup}>
            <button
                aria-label={t('common.minimize')}
                className={styles.windowsButton}
                onClick={handleMinimize}
                tabIndex={-1}
                type="button"
            >
                <RiSubtractLine size={18} />
            </button>
            <button
                aria-label={max ? t('common.restore') : t('common.maximize')}
                className={styles.windowsButton}
                onClick={handleMaximize}
                tabIndex={-1}
                type="button"
            >
                {max ? (
                    <RiCheckboxMultipleBlankLine size={12} />
                ) : (
                    <RiCheckboxBlankLine size={13} />
                )}
            </button>
            <button
                aria-label={t('common.close')}
                className={clsx(styles.windowsButton, styles.exitButton)}
                onClick={handleClose}
                tabIndex={-1}
                type="button"
            >
                <RiCloseLine size={18} />
            </button>
        </div>
    );
};
