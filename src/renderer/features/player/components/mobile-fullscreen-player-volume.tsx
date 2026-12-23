import { memo, useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import styles from './mobile-fullscreen-player.module.css';

import {
    useActivePlayerSource,
    useTransportEnabled,
} from '/@/renderer/features/jellyfin-remote-target/hooks/use-active-player-source';
import { CustomPlayerbarSlider } from '/@/renderer/features/player/components/playerbar-slider';
import { usePlayer } from '/@/renderer/features/player/context/player-context';
import { useIsAndroidNative } from '/@/renderer/hooks/use-breakpoint';
import { ActionIcon } from '/@/shared/components/action-icon/action-icon';

/**
 * Volume control for the mobile full-screen player.
 *
 * Mirrors the desktop right-controls VolumeButton + slider pair, but laid
 * out as a single horizontal row that fits between the seek bar and the
 * transport controls. Tap the icon to mute/unmute, drag the slider to set
 * volume. Only a drag sends setVolume: volume changes that arrive from the
 * player or a Connect target update the slider and are never sent back.
 */
export const MobileFullscreenPlayerVolume = memo(() => {
    const { t } = useTranslation();
    const source = useActivePlayerSource();
    const canSetVolume = useTransportEnabled('SetVolume');
    const volume = source.volume;
    const isAndroidNative = useIsAndroidNative();
    const muted = source.isMuted;
    const { mediaToggleMute, setVolume } = usePlayer();

    const [sliderValue, setSliderValue] = useState(volume);

    useEffect(() => {
        setSliderValue(volume);
    }, [volume]);

    const handleSliderChange = useCallback(
        (value: number) => {
            setSliderValue(value);
            setVolume(value);
        },
        [setVolume],
    );

    const handleMute = useCallback(() => {
        mediaToggleMute();
    }, [mediaToggleMute]);

    // On Android the OS volume rocker is the single source of truth for
    // playback volume — the in-app slider just adds confusion (it would
    // attenuate the audio a second time on top of the system volume).
    // Hide the entire row. The bootstrap in `useAndroidForceFullVolume`
    // (app.tsx) sets the internal volume to 100% on startup so the
    // engine doesn't attenuate anything.
    if (isAndroidNative) {
        return null;
    }

    return (
        <div className={styles.volumeRow}>
            <div className={styles.volumeIconSlot}>
                <ActionIcon
                    aria-label={
                        muted || volume === 0
                            ? t('player.muted', { defaultValue: 'Unmute' })
                            : t('player.volume', { defaultValue: 'Mute' })
                    }
                    icon={
                        muted || volume === 0
                            ? 'volumeMute'
                            : volume > 50
                              ? 'volumeMax'
                              : 'volumeNormal'
                    }
                    iconProps={{
                        color: muted ? 'muted' : undefined,
                        size: 'lg',
                    }}
                    onClick={handleMute}
                    size="md"
                    variant="subtle"
                />
            </div>
            <CustomPlayerbarSlider
                aria-label={t('player.volume')}
                className={styles.volumeSlider}
                disabled={!canSetVolume}
                max={100}
                min={0}
                onChange={handleSliderChange}
                size={6}
                style={{ flex: 1, opacity: canSetVolume ? undefined : 0.4 }}
                value={sliderValue}
            />
            <div aria-hidden="true" className={styles.volumeRowSpacer} />
        </div>
    );
});

MobileFullscreenPlayerVolume.displayName = 'MobileFullscreenPlayerVolume';
