import clsx from 'clsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import styles from './visualizer.module.css';

import { useIdleControls } from '/@/renderer/features/player/hooks/use-idle-controls';
import { useWebAudio } from '/@/renderer/features/player/hooks/use-webaudio';
import { getVisualizerAudioNodes } from '/@/renderer/features/player/utils/get-visualizer-audio-nodes';
import { openVisualizerSettingsModal } from '/@/renderer/features/player/utils/open-visualizer-settings-modal';
import { ComponentErrorBoundary } from '/@/renderer/features/shared/components/component-error-boundary';
import { useIsMobileShell } from '/@/renderer/hooks/use-breakpoint';
import {
    subscribeButterchurnPreset,
    useButterchurnSettings,
    usePlaybackType,
    useSettingsStore,
    useSettingsStoreActions,
} from '/@/renderer/store';
import {
    useFullScreenPlayerStore,
    useFullScreenPlayerStoreActions,
} from '/@/renderer/store/full-screen-player.store';
import { usePlayerStatus } from '/@/renderer/store/player.store';
import { isWindowHidden, onWindowVisibilityChange } from '/@/renderer/utils/window-visibility';
import { ActionIcon } from '/@/shared/components/action-icon/action-icon';
import { Group } from '/@/shared/components/group/group';
import { Text } from '/@/shared/components/text/text';
import { PlayerStatus, PlayerType } from '/@/shared/types/types';

// Ignore presets that are erroring out
const IGNORED_PRESETS = ['Flexi + Martin - astral projection'];

type ButterchurnVisualizer = {
    connectAudio: (audioNode: AudioNode) => void;
    disconnectAudio: (audioNode: AudioNode) => void;
    loadPreset: (preset: any, blendTime: number) => void;
    render: () => void;
    setRendererSize: (width: number, height: number) => void;
};

export function getButterchurnPresetOptions(presets: Record<string, string>) {
    if (!presets) return [];
    return Object.fromEntries(
        Object.entries(presets).filter(([preset]) => !IGNORED_PRESETS.includes(preset)),
    );
}

// Merges every non-image preset bundle shipped in butterchurn-presets (base, extra,
// md1). Skips image.js/imageData.js on purpose since those presets
// depend on separate texture data and are more likely to break/require extra wiring.
let mergedPresetsCache: null | Record<string, any> = null;

export async function loadAllButterchurnPresets(): Promise<Record<string, any>> {
    if (mergedPresetsCache) return mergedPresetsCache;

    const [base, extra, md1] = await Promise.all([
        import('butterchurn-presets/dist/base.js'),
        import('butterchurn-presets/dist/extra.js'),
        import('butterchurn-presets/dist/md1.js'),
    ]);

    const presets = {
        ...base.default,
        ...extra.default,
        ...md1.default,
    };

    mergedPresetsCache = presets;

    return presets;
}

const VisualizerInner = ({ chromeless }: { chromeless?: boolean }) => {
    const { webAudio } = useWebAudio();
    // useRef, not createRef — the latter allocates a NEW ref object on every
    // render, which (for effects that depend on the ref identity) causes
    // teardown + re-attach of expensive resources like ResizeObserver on
    // every parent render.
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const containerRef = useRef<HTMLDivElement | null>(null);
    const visualizerRef = useRef<ButterchurnVisualizer | undefined>(undefined);
    // Audio nodes connectAudio() was called with — cleanup MUST disconnect
    // them, or the WebAudio graph keeps the whole butterchurn instance (and
    // its WebAssembly memory) alive: every pause-kill/re-open then leaked a
    // full Wasm instance until instantiate() failed with
    // "Cannot allocate Wasm memory for new instance" (device, 2026-06-10).
    const connectedNodesRef = useRef<AudioNode[]>([]);
    const isInitializedRef = useRef(false);
    const [isVisualizerReady, setIsVisualizerReady] = useState(false);
    const [librariesLoaded, setLibrariesLoaded] = useState(false);
    const butterchurnRef = useRef<any>(null);
    const butterchurnPresetsRef = useRef<any>(null);
    const animationFrameRef = useRef<number | undefined>(undefined);
    const resizeObserverRef = useRef<ResizeObserver | undefined>(undefined);
    const cycleTimerRef = useRef<NodeJS.Timeout | undefined>(undefined);
    const cycleStartTimeRef = useRef<number | undefined>(undefined);
    const pauseTimerRef = useRef<NodeJS.Timeout | undefined>(undefined);
    const initialPresetLoadedRef = useRef(false);
    const butterchurnSettings = useButterchurnSettings();
    const opacity = useSettingsStore((store) => store.visualizer.butterchurn.opacity);
    const playbackType = usePlaybackType();
    const { setSettings } = useSettingsStoreActions();
    const playerStatus = usePlayerStatus();
    const isPlaying = playerStatus === PlayerStatus.PLAYING;
    const [resumeInitGeneration, setResumeInitGeneration] = useState(0);
    const wasPlayingRef = useRef(false);
    const isFirstMountRef = useRef(true);
    const prevPlaybackTypeRef = useRef(playbackType);

    useEffect(() => {
        let isMounted = true;

        const loadLibraries = async () => {
            try {
                const [butterchurnModule, mergedPresets] = await Promise.all([
                    import('butterchurn'),
                    loadAllButterchurnPresets(),
                ]);

                if (isMounted) {
                    butterchurnRef.current = butterchurnModule.default;
                    butterchurnPresetsRef.current = getButterchurnPresetOptions(mergedPresets);

                    setLibrariesLoaded(true);
                }
            } catch (error) {
                console.error('Failed to load butterchurn libraries:', error);
            }
        };

        loadLibraries();

        return () => {
            isMounted = false;
        };
    }, []);

    useEffect(() => {
        const prevType = prevPlaybackTypeRef.current;

        if (isFirstMountRef.current) {
            isFirstMountRef.current = false;
            wasPlayingRef.current = isPlaying;
            prevPlaybackTypeRef.current = playbackType;
            return;
        }

        const wasPlaying = wasPlayingRef.current;
        wasPlayingRef.current = isPlaying;

        if (isPlaying && (!wasPlaying || prevType !== playbackType)) {
            setResumeInitGeneration((g) => g + 1);
        }

        prevPlaybackTypeRef.current = playbackType;
    }, [playbackType, isPlaying]);

    const cleanupVisualizer = () => {
        // Detach from the audio graph FIRST so the instance is collectable.
        if (visualizerRef.current) {
            for (const node of connectedNodesRef.current) {
                try {
                    visualizerRef.current.disconnectAudio(node);
                } catch {
                    // Node may already be gone (engine swap) — harmless.
                }
            }
        }
        connectedNodesRef.current = [];

        if (animationFrameRef.current) {
            cancelAnimationFrame(animationFrameRef.current);
            animationFrameRef.current = undefined;
        }

        if (cycleTimerRef.current) {
            clearInterval(cycleTimerRef.current);
            cycleTimerRef.current = undefined;
        }

        if (pauseTimerRef.current) {
            clearTimeout(pauseTimerRef.current);
            pauseTimerRef.current = undefined;
        }

        if (resizeObserverRef.current) {
            resizeObserverRef.current.disconnect();
            resizeObserverRef.current = undefined;
        }

        visualizerRef.current = undefined;
        isInitializedRef.current = false;
        initialPresetLoadedRef.current = false;
        setIsVisualizerReady(false);
    };

    // Initialize butterchurn instance
    useEffect(() => {
        const { context } = webAudio || {};
        const inputNodes = getVisualizerAudioNodes(webAudio, playbackType);
        const canvas = canvasRef.current;
        const container = containerRef.current;

        const shouldRunForWebPlayback = playbackType === PlayerType.WEB && isPlaying;
        const shouldRunForMpvLoopback =
            playbackType === PlayerType.LOCAL && isPlaying && inputNodes.length > 0;

        const needsInitialization =
            context &&
            inputNodes.length > 0 &&
            canvas &&
            container &&
            (shouldRunForWebPlayback || shouldRunForMpvLoopback) &&
            librariesLoaded &&
            (!isInitializedRef.current || !visualizerRef.current);

        if (!needsInitialization) {
            return;
        }

        const getDimensions = () => {
            const rect = container.getBoundingClientRect();
            return {
                height: rect.height || 600,
                width: rect.width || 800,
            };
        };

        let dimensions = getDimensions();

        // If dimensions are 0, wait for next frame
        if (dimensions.width === 0 || dimensions.height === 0) {
            requestAnimationFrame(() => {
                dimensions = getDimensions();
                if (dimensions.width > 0 && dimensions.height > 0) {
                    initializeVisualizer(dimensions.width, dimensions.height);
                }
            });
        } else {
            initializeVisualizer(dimensions.width, dimensions.height);
        }

        async function initializeVisualizer(width: number, height: number) {
            const nodes = getVisualizerAudioNodes(webAudio, playbackType);
            if (!nodes.length || !canvas || !context || !librariesLoaded) return;

            canvas.width = width;
            canvas.height = height;

            try {
                const butterchurn = butterchurnRef.current;
                if (!butterchurn) return;

                const butterchurnInstance = butterchurn.createVisualizer(context, canvas, {
                    height,
                    width,
                }) as ButterchurnVisualizer;

                for (const node of nodes) {
                    butterchurnInstance.connectAudio(node);
                }
                connectedNodesRef.current = nodes;

                visualizerRef.current = butterchurnInstance;
                isInitializedRef.current = true;
                setIsVisualizerReady(true);
            } catch (error) {
                console.error('Failed to create butterchurn visualizer:', error);
                isInitializedRef.current = false;
                visualizerRef.current = undefined;
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [webAudio, playbackType, librariesLoaded, resumeInitGeneration]);

    useEffect(() => {
        // Cleanup on unmount or when webAudio changes, but not on playback resume
        // (resumeInitGeneration). The unmount cleanup disconnects the audio nodes;
        // skipping it leaks a butterchurn Wasm instance per open/close. Cleanup
        // only: a body call would run after the init effect above and tear down
        // the instance it just created for the new webAudio.
        return () => {
            cleanupVisualizer();
        };
    }, [webAudio, playbackType]);

    // Kill visualizer after 5 seconds of pause
    useEffect(() => {
        if (isPlaying) {
            // Clear pause timer if player resumes
            if (pauseTimerRef.current) {
                clearTimeout(pauseTimerRef.current);
                pauseTimerRef.current = undefined;
            }
            return;
        }

        // Player is paused
        if (!visualizerRef.current) return;

        // Start 5-second timer
        pauseTimerRef.current = setTimeout(() => {
            cleanupVisualizer();
            pauseTimerRef.current = undefined;
        }, 5000);

        return () => {
            if (pauseTimerRef.current) {
                clearTimeout(pauseTimerRef.current);
                pauseTimerRef.current = undefined;
            }
        };
    }, [isPlaying, playbackType]);

    // Handle resize
    useEffect(() => {
        const container = containerRef.current;
        const visualizer = visualizerRef.current;
        if (!container || !visualizer) return;

        let resizeRaf: number | undefined;

        const handleResize = () => {
            const rect = container.getBoundingClientRect();
            const width = rect.width;
            const height = rect.height;

            if (canvasRef.current) {
                canvasRef.current.width = width;
                canvasRef.current.height = height;
            }

            visualizer.setRendererSize(width, height);
        };

        // Coalesce bursts of ResizeObserver callbacks (e.g. during a drag-
        // resize) into a single layout read + canvas resize per frame, instead
        // of reallocating the WebGL backbuffer on every observer fire. The
        // window 'resize' listener that previously lived here was redundant —
        // ResizeObserver already fires when the container's box changes.
        const onResize = () => {
            if (resizeRaf !== undefined) return;
            resizeRaf = requestAnimationFrame(() => {
                resizeRaf = undefined;
                handleResize();
            });
        };

        resizeObserverRef.current = new ResizeObserver(onResize);
        resizeObserverRef.current.observe(container);

        return () => {
            if (resizeRaf !== undefined) {
                cancelAnimationFrame(resizeRaf);
            }
            if (resizeObserverRef.current) {
                resizeObserverRef.current.disconnect();
                resizeObserverRef.current = undefined;
            }
        };
    }, [isVisualizerReady, canvasRef, containerRef]);

    // Load initial preset when visualizer is ready
    useEffect(() => {
        const visualizer = visualizerRef.current;
        if (!visualizer || !isVisualizerReady || initialPresetLoadedRef.current || !librariesLoaded)
            return;

        const presets = butterchurnPresetsRef.current;
        if (!presets) return;
        const presetNames = Object.keys(presets);

        if (presetNames.length > 0) {
            const currentPreset = useSettingsStore.getState().visualizer.butterchurn.currentPreset;
            const presetName =
                currentPreset && presets[currentPreset] ? currentPreset : presetNames[0];
            const preset = presets[presetName];

            if (preset) {
                visualizer.loadPreset(preset, butterchurnSettings.blendTime || 0.0);
                cycleStartTimeRef.current = Date.now();
                initialPresetLoadedRef.current = true;
            }
        }
    }, [isVisualizerReady, butterchurnSettings.blendTime, librariesLoaded]);

    const isCyclingRef = useRef(false);

    // Handle preset cycling
    useEffect(() => {
        const visualizer = visualizerRef.current;
        if (!visualizer || !butterchurnSettings.cyclePresets || !librariesLoaded) {
            if (cycleTimerRef.current) {
                clearInterval(cycleTimerRef.current);
                cycleTimerRef.current = undefined;
            }
            return;
        }

        const presets = butterchurnPresetsRef.current;

        if (!presets) return;
        const allPresetNames = Object.keys(presets);

        // Get the list of presets to cycle through
        let presetList = butterchurnSettings.includeAllPresets
            ? allPresetNames
            : butterchurnSettings.selectedPresets.length > 0
              ? butterchurnSettings.selectedPresets.filter((name) => presets[name])
              : allPresetNames;

        // Filter out ignored presets
        if (butterchurnSettings.ignoredPresets && butterchurnSettings.ignoredPresets.length > 0) {
            presetList = presetList.filter(
                (name) => !butterchurnSettings.ignoredPresets.includes(name),
            );
        }

        if (presetList.length === 0) return;

        // Reset cycle timer when settings change
        cycleStartTimeRef.current = Date.now();

        const cycleToNextPreset = () => {
            const currentVisualizer = visualizerRef.current;
            if (!currentVisualizer) return;

            // Don't compile a new WebGL preset (or write to the settings store)
            // while the window/tab is hidden — the render loop is already
            // suspended, so cycling presets the user can't see is pure waste.
            // Re-anchor the cycle clock so a fresh full interval elapses once
            // the window becomes visible again, instead of immediately firing.
            if (isWindowHidden()) {
                cycleStartTimeRef.current = Date.now();
                return;
            }

            const currentPresetName =
                useSettingsStore.getState().visualizer.butterchurn.currentPreset;
            let nextPresetName: string;

            if (butterchurnSettings.randomizeNextPreset) {
                // Randomly select a preset (excluding current if there are multiple)
                const availablePresets =
                    presetList.length > 1
                        ? presetList.filter((name) => name !== currentPresetName)
                        : presetList;
                const randomIndex = Math.floor(Math.random() * availablePresets.length);
                nextPresetName = availablePresets[randomIndex];
            } else {
                // Cycle to next preset in order
                const currentIndex = currentPresetName ? presetList.indexOf(currentPresetName) : -1;
                const nextIndex =
                    currentIndex >= 0 && currentIndex < presetList.length - 1
                        ? currentIndex + 1
                        : 0;
                nextPresetName = presetList[nextIndex];
            }

            const nextPreset = presets[nextPresetName];
            if (nextPreset) {
                const currentSettings = useSettingsStore.getState().visualizer.butterchurn;

                isCyclingRef.current = true;

                currentVisualizer.loadPreset(nextPreset, currentSettings.blendTime || 0.0);

                setSettings({
                    visualizer: {
                        butterchurn: {
                            currentPreset: nextPresetName,
                        },
                    },
                });

                cycleStartTimeRef.current = Date.now();
            }
        };

        cycleTimerRef.current = setInterval(() => {
            if (cycleStartTimeRef.current === undefined) {
                cycleStartTimeRef.current = Date.now();
                return;
            }
            const elapsed = (Date.now() - cycleStartTimeRef.current) / 1000; // Convert to seconds
            if (elapsed >= butterchurnSettings.cycleTime) {
                cycleToNextPreset();
            }
        }, 1000);

        return () => {
            if (cycleTimerRef.current) {
                clearInterval(cycleTimerRef.current);
                cycleTimerRef.current = undefined;
            }
        };
    }, [
        isVisualizerReady,
        butterchurnSettings.cyclePresets,
        butterchurnSettings.cycleTime,
        butterchurnSettings.includeAllPresets,
        butterchurnSettings.selectedPresets,
        butterchurnSettings.ignoredPresets,
        butterchurnSettings.randomizeNextPreset,
        setSettings,
        librariesLoaded,
    ]);

    useEffect(() => {
        const visualizer = visualizerRef.current;
        if (!visualizer || !isVisualizerReady) return;

        // Honor prefers-reduced-motion: don't run any animation. Users with
        // vestibular sensitivity get a static cover-art-only experience
        // when they've explicitly asked the OS to reduce motion.
        const reducedMotion =
            typeof window !== 'undefined' &&
            window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        if (reducedMotion) return;

        let lastFrameTime = 0;
        const userMaxFPS = butterchurnSettings.maxFPS;
        const minFrameInterval = userMaxFPS > 0 ? 1000 / userMaxFPS : 0;

        const render = (currentTime: number) => {
            const currentVisualizer = visualizerRef.current;
            if (!currentVisualizer) {
                if (animationFrameRef.current) {
                    cancelAnimationFrame(animationFrameRef.current);
                    animationFrameRef.current = undefined;
                }
                return;
            }

            if (minFrameInterval === 0 || currentTime - lastFrameTime >= minFrameInterval) {
                currentVisualizer.render();
                lastFrameTime = currentTime;
            }
            animationFrameRef.current = requestAnimationFrame(render);
        };

        const startLoop = () => {
            if (animationFrameRef.current === undefined) {
                animationFrameRef.current = requestAnimationFrame(render);
            }
        };

        const stopLoop = () => {
            if (animationFrameRef.current !== undefined) {
                cancelAnimationFrame(animationFrameRef.current);
                animationFrameRef.current = undefined;
            }
        };

        // Fully suspend the render loop while the window/tab is hidden — a
        // GPU-heavy WebGL preset should cost nothing when the user can't see
        // it. Electron windows merely behind another window still receive
        // full rAF, so the browser's own background throttling isn't enough.
        const handleVisibilityChange = () => {
            if (isWindowHidden()) {
                stopLoop();
            } else {
                startLoop();
            }
        };

        if (isWindowHidden()) {
            // Mounted while hidden — wait for the window to become visible.
        } else {
            startLoop();
        }

        const unsubscribe = onWindowVisibilityChange(handleVisibilityChange);

        return () => {
            unsubscribe();
            stopLoop();
        };
    }, [isVisualizerReady, butterchurnSettings.maxFPS]);

    // Handle preset changes via subscriber
    useEffect(() => {
        const unsubscribe = subscribeButterchurnPreset((presetName) => {
            const visualizer = visualizerRef.current;
            if (
                !visualizer ||
                !isVisualizerReady ||
                !librariesLoaded ||
                !presetName ||
                !initialPresetLoadedRef.current
            ) {
                return;
            }

            if (isCyclingRef.current) {
                isCyclingRef.current = false;
                return;
            }

            const presets = butterchurnPresetsRef.current;
            if (!presets) return;

            const preset = presets[presetName];
            if (preset && typeof preset === 'object') {
                visualizer.loadPreset(preset, butterchurnSettings.blendTime || 0.0);
                cycleStartTimeRef.current = Date.now();
            }
        });

        return () => {
            unsubscribe();
        };
    }, [isVisualizerReady, librariesLoaded, butterchurnSettings.blendTime]);

    const shouldRenderContainer = isPlaying || isVisualizerReady || !!webAudio;

    if (!shouldRenderContainer) {
        return null;
    }

    return (
        <div
            className={styles.container}
            ref={containerRef}
            style={{ opacity: isVisualizerReady ? opacity : 0 }}
        >
            <canvas className={styles.canvas} ref={canvasRef} />
            {isVisualizerReady && !chromeless && <CurrentPresetDisplay />}
        </div>
    );
};

const CurrentPresetDisplay = () => {
    const currentPreset = useSettingsStore((store) => store.visualizer.butterchurn.currentPreset);

    return (
        <Text className={styles['preset-overlay']} isNoSelect size="sm">
            {currentPreset}
        </Text>
    );
};

export interface VisualizerProps {
    // Background mode: the visualizer renders BEHIND other UI (e.g. as the
    // mobile fullscreen player's backdrop). Its controls and the preset
    // overlay would be visible but non-interactive back there — render none.
    chromeless?: boolean;
    // When rendered inside the dedicated full-screen visualizer overlay, the
    // overlay supplies its own close / configure controls. Hiding this
    // component's built-in top icon-group avoids a second, redundant control
    // cluster colliding with the overlay's close button. The bottom group
    // (preset cycling) stays — it never overlaps the overlay controls.
    hideTopControls?: boolean;
}

export const Visualizer = ({ chromeless, hideTopControls }: VisualizerProps = {}) => {
    const { t } = useTranslation();
    const { expanded, visualizerExpanded, visualizerReturnToPlayer } = useFullScreenPlayerStore();
    const { setStore } = useFullScreenPlayerStoreActions();
    const isMobile = useIsMobileShell();
    // Touch has no hover: reveal controls on touch, hide after an idle
    // delay. Desktop keeps the CSS :hover gating (see the module css).
    const { controlsVisible, revealControls } = useIdleControls();
    const { setSettings } = useSettingsStoreActions();
    const butterchurnSettings = useButterchurnSettings();
    const [presetsLoaded, setPresetsLoaded] = useState(false);
    const butterchurnPresetsRef = useRef<any>(null);

    useEffect(() => {
        let isMounted = true;

        const loadPresets = async () => {
            try {
                const mergedPresets = await loadAllButterchurnPresets();
                if (isMounted) {
                    butterchurnPresetsRef.current = getButterchurnPresetOptions(mergedPresets);
                    setPresetsLoaded(true);
                }
            } catch (error) {
                console.error('Failed to load butterchurn presets:', error);
            }
        };

        loadPresets();

        return () => {
            isMounted = false;
        };
    }, []);

    const getPresetList = useCallback(() => {
        const presets = butterchurnPresetsRef.current;
        if (!presets) return [];

        const allPresetNames = Object.keys(presets);

        let presetList = butterchurnSettings.includeAllPresets
            ? allPresetNames
            : butterchurnSettings.selectedPresets.length > 0
              ? butterchurnSettings.selectedPresets.filter((name) => presets[name])
              : allPresetNames;

        if (butterchurnSettings.ignoredPresets && butterchurnSettings.ignoredPresets.length > 0) {
            presetList = presetList.filter(
                (name) => !butterchurnSettings.ignoredPresets.includes(name),
            );
        }

        return presetList;
    }, [
        butterchurnSettings.includeAllPresets,
        butterchurnSettings.selectedPresets,
        butterchurnSettings.ignoredPresets,
    ]);

    const handleToggleFullscreen = () => {
        if (visualizerExpanded) {
            setStore({
                expanded: visualizerReturnToPlayer,
                visualizerExpanded: false,
                visualizerReturnToPlayer: false,
            });
        } else {
            setStore({
                expanded: false,
                visualizerExpanded: true,
                visualizerReturnToPlayer: expanded,
            });
        }
    };

    const pickRandomPreset = (presetList: string[], currentPresetName: string | undefined) => {
        const availablePresets =
            presetList.length > 1
                ? presetList.filter((name) => name !== currentPresetName)
                : presetList;
        const randomIndex = Math.floor(Math.random() * availablePresets.length);
        return availablePresets[randomIndex];
    };

    const handleNextPreset = () => {
        if (!presetsLoaded) return;

        const presetList = getPresetList();
        if (presetList.length === 0) return;

        const currentPresetName = useSettingsStore.getState().visualizer.butterchurn.currentPreset;

        let nextPresetName: string;
        if (butterchurnSettings.randomizeNextPreset) {
            nextPresetName = pickRandomPreset(presetList, currentPresetName);
        } else {
            const currentIndex = currentPresetName ? presetList.indexOf(currentPresetName) : -1;
            const nextIndex =
                currentIndex >= 0 && currentIndex < presetList.length - 1 ? currentIndex + 1 : 0;
            nextPresetName = presetList[nextIndex];
        }

        setSettings({
            visualizer: {
                butterchurn: {
                    currentPreset: nextPresetName,
                },
            },
        });
    };

    const handlePreviousPreset = () => {
        if (!presetsLoaded) return;

        const presetList = getPresetList();
        if (presetList.length === 0) return;

        const currentPresetName = useSettingsStore.getState().visualizer.butterchurn.currentPreset;

        let prevPresetName: string;
        if (butterchurnSettings.randomizeNextPreset) {
            prevPresetName = pickRandomPreset(presetList, currentPresetName);
        } else {
            const currentIndex = currentPresetName ? presetList.indexOf(currentPresetName) : -1;
            const prevIndex = currentIndex > 0 ? currentIndex - 1 : presetList.length - 1;
            prevPresetName = presetList[prevIndex];
        }

        setSettings({
            visualizer: {
                butterchurn: {
                    currentPreset: prevPresetName,
                },
            },
        });
    };

    const showTopControls = !chromeless && !hideTopControls && (!isMobile || controlsVisible);
    // The overlay hides these through `chromeless`; a touch on its lyrics layer
    // never reaches the container to restart the idle timer here.
    const showBottomControls = !chromeless && (hideTopControls || !isMobile || controlsVisible);

    return (
        <div
            className={clsx(styles.container, hideTopControls && styles.inOverlay)}
            onTouchStart={isMobile && !chromeless ? revealControls : undefined}
        >
            {showTopControls && (
                <Group className={`${styles.iconGroup} ${styles.iconGroupTop}`} gap="xs">
                    <ActionIcon
                        aria-label={t('player.toggleFullscreenPlayer')}
                        icon={visualizerExpanded ? 'shrink' : 'expand'}
                        iconProps={{ size: 'lg' }}
                        onClick={handleToggleFullscreen}
                        tooltip={{ label: t('player.toggleFullscreenPlayer'), openDelay: 400 }}
                        variant="subtle"
                    />
                    <ActionIcon
                        aria-label={t('common.settings')}
                        icon="settings2"
                        iconProps={{ size: 'lg' }}
                        onClick={openVisualizerSettingsModal}
                        tooltip={{ label: t('common.settings'), openDelay: 400 }}
                        variant="subtle"
                    />
                </Group>
            )}
            {showBottomControls && (
                <Group className={`${styles.iconGroup} ${styles.iconGroupBottom}`} gap="xs">
                    <ActionIcon
                        aria-label={t('common.previous', { defaultValue: 'Previous' })}
                        icon="arrowLeftS"
                        iconProps={{ size: 'lg' }}
                        onClick={handlePreviousPreset}
                        tooltip={{
                            label: t('common.previous', { defaultValue: 'Previous preset' }),
                            openDelay: 400,
                        }}
                        variant="subtle"
                    />
                    <ActionIcon
                        aria-label={t('common.next', { defaultValue: 'Next' })}
                        icon="arrowRightS"
                        iconProps={{ size: 'lg' }}
                        onClick={handleNextPreset}
                        tooltip={{
                            label: t('common.next', { defaultValue: 'Next preset' }),
                            openDelay: 400,
                        }}
                        variant="subtle"
                    />
                </Group>
            )}
            <ComponentErrorBoundary>
                <VisualizerInner chromeless={chromeless} />
            </ComponentErrorBoundary>
        </div>
    );
};
