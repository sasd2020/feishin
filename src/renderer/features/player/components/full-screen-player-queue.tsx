import clsx from 'clsx';
import { AnimatePresence, motion, Variants } from 'motion/react';
import { lazy, Suspense, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import styles from './full-screen-player-queue.module.css';

import { Lyrics } from '/@/renderer/features/lyrics/lyrics';
import { PlayQueue } from '/@/renderer/features/now-playing/components/play-queue';
import { FullScreenSimilarSongs } from '/@/renderer/features/player/components/full-screen-similar-songs';
import { GlassBands } from '/@/renderer/features/visualizer/components/audiomotionanalyzer/glass-bands';
import {
    useAlbumPalette,
    useVolumeIndependentMotion,
    VisualizerControls,
} from '/@/renderer/features/visualizer/components/audiomotionanalyzer/visualizer';
import { useListSettings, usePlaybackSettings, useSettingsStore } from '/@/renderer/store';
import {
    useFullScreenPlayerStore,
    useFullScreenPlayerStoreActions,
} from '/@/renderer/store/full-screen-player.store';
import { usePlayerStatus } from '/@/renderer/store/player.store';
import { ActionIcon } from '/@/shared/components/action-icon/action-icon';
import { Group } from '/@/shared/components/group/group';
import { AppIcon } from '/@/shared/components/icon/icon';
import { ItemListKey, PlayerStatus } from '/@/shared/types/types';

const ButterchurnVisualizer = lazy(() =>
    import('../../visualizer/components/butternchurn/visualizer').then((module) => ({
        default: module.Visualizer,
    })),
);

const panelMistVariants: Variants = {
    closed: {
        filter: 'blur(22px)',
        opacity: 0,
        scale: 1.024,
        transition: {
            duration: 0.36,
            ease: [0.25, 0.1, 0.25, 1],
        },
    },
    open: {
        filter: 'blur(0px)',
        opacity: 1,
        scale: 1,
        transition: {
            delay: 0.04,
            duration: 0.52,
            ease: [0.22, 1, 0.36, 1],
        },
        transitionEnd: {
            filter: 'none',
            transform: 'none',
        },
    },
};

// Silky Japandi mist cross-dissolve when switching between Up Next / Related / Lyrics / Visualizer
const moduleContentVariants: Variants = {
    animate: {
        filter: 'blur(0px)',
        opacity: 1,
        scale: 1,
        transition: {
            duration: 0.44,
            ease: [0.22, 1, 0.36, 1],
        },
        transitionEnd: {
            filter: 'none',
            transform: 'none',
        },
        y: 0,
    },
    exit: {
        filter: 'blur(10px)',
        opacity: 0,
        scale: 0.994,
        transition: {
            duration: 0.24,
            ease: [0.25, 0.1, 0.25, 1],
        },
        y: -8,
    },
    initial: {
        filter: 'blur(12px)',
        opacity: 0,
        scale: 0.992,
        y: 10,
    },
};

interface ControlItem {
    active: boolean;
    icon: keyof typeof AppIcon;
    label: string;
    onClick: () => void;
}

const Controls = () => {
    const { t } = useTranslation();
    const { activeTab, showEqCurve } = useFullScreenPlayerStore();
    const { setStore } = useFullScreenPlayerStoreActions();
    const { webAudio } = usePlaybackSettings();
    const visualizerType = useSettingsStore((store) => store.visualizer.type);
    const isButterchurn = visualizerType === 'butterchurn';

    const toggleTab = (tab: string) => {
        setStore({ activeTab: activeTab === tab ? '' : tab });
    };

    const toggleEqCurve = () => {
        if (isButterchurn) {
            toggleTab('visualizer');
            return;
        }
        const currentlyOn = showEqCurve || activeTab === 'visualizer';
        setStore({
            ...(activeTab === 'visualizer' ? { activeTab: '' } : {}),
            showEqCurve: !currentlyOn,
        });
    };

    const foregroundItems = useMemo(() => {
        const items: ControlItem[] = [
            {
                active: activeTab === 'queue',
                icon: 'queue',
                label: t('page.fullscreenPlayer.upNext'),
                onClick: () => toggleTab('queue'),
            },
            {
                active: activeTab === 'related',
                icon: 'related',
                label: t('page.fullscreenPlayer.related'),
                onClick: () => toggleTab('related'),
            },
            {
                active: activeTab === 'lyrics',
                icon: 'microphone',
                label: t('page.fullscreenPlayer.lyrics'),
                onClick: () => toggleTab('lyrics'),
            },
        ];

        return items;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeTab, setStore, t]);

    const isEqActive = isButterchurn
        ? activeTab === 'visualizer'
        : showEqCurve || activeTab === 'visualizer';

    return (
        <Group
            className={clsx(styles.controlsContainer, 'full-screen-player-controls-container')}
            gap="xs"
            p="0.5rem"
            pos="absolute"
        >
            {foregroundItems.map((item) => (
                <div key={`tab-${item.label}`}>
                    <ActionIcon
                        icon={item.icon}
                        iconProps={{
                            color: item.active ? 'primary' : undefined,
                            size: 'lg',
                        }}
                        onClick={item.onClick}
                        tooltip={{ label: item.label }}
                        variant="subtle"
                    ></ActionIcon>
                </div>
            ))}
            {webAudio ? (
                <>
                    <span aria-hidden className={styles.controlsDivider} />
                    <div key="toggle-eq-curve">
                        <ActionIcon
                            icon="audioLines"
                            iconProps={{
                                color: isEqActive ? 'primary' : undefined,
                                size: 'lg',
                            }}
                            onClick={toggleEqCurve}
                            tooltip={{ label: t('page.fullscreenPlayer.visualizer') }}
                            variant="subtle"
                        ></ActionIcon>
                    </div>
                </>
            ) : null}
        </Group>
    );
};

export const FullScreenPlayerControls = Controls;

export const FullScreenPlayerQueue = () => {
    const { activeTab, showEqCurve } = useFullScreenPlayerStore();
    const { webAudio } = usePlaybackSettings();
    const visualizerType = useSettingsStore((store) => store.visualizer.type);
    const { table } = useListSettings(ItemListKey.FULL_SCREEN) || {};
    const playerStatus = usePlayerStatus();
    const isPlaying = playerStatus === PlayerStatus.PLAYING;
    const albumPalette = useAlbumPalette();
    const foregroundRef = useRef<HTMLDivElement | null>(null);

    const queueContainerClassName = clsx(styles.queueContainer, {
        [styles.queueContainerFadeTopBottom]: !table?.enableHeader,
    });
    const isButterchurn = visualizerType === 'butterchurn';
    const hasForegroundTab =
        activeTab === 'queue' || activeTab === 'related' || activeTab === 'lyrics';
    const isEqBackdropEnabled =
        webAudio && !isButterchurn && (showEqCurve || activeTab === 'visualizer');
    const isButterchurnOpen = activeTab === 'visualizer' && webAudio && isButterchurn;
    const isPanelOpen = hasForegroundTab || isEqBackdropEnabled || isButterchurnOpen;
    const isCollapsed = !isPanelOpen;

    // Only keep analyzer active when behind-glass EQ curve is toggled on (saves CPU when toggled off)
    const audioMotion = useVolumeIndependentMotion(isEqBackdropEnabled);

    return (
        <div
            className={clsx(styles.gridContainer, 'full-screen-player-queue-container', {
                [styles.gridContainerCollapsed]: isCollapsed,
            })}
        >
            {/* Architectural Japandi smoked-oak left vertical shoji stile */}
            <div aria-hidden className={styles.shojiFrame} />

            {/* Floor-to-ceiling persistent fluted frosted glass pane (EQ glows BEHIND it; all info floats IN FRONT) */}
            <div className={styles.shojiGlassPane}>
                <GlassBands
                    className={styles.shojiGlassCanvas}
                    eqIntensity={hasForegroundTab ? 0.68 : 1.0}
                    foregroundRef={foregroundRef}
                    hasForeground={hasForegroundTab}
                    isPlaying={isPlaying}
                    motion={audioMotion}
                    palette={albumPalette}
                    showEq={isEqBackdropEnabled}
                />

                <motion.div
                    className={styles.mistContent}
                    ref={foregroundRef}
                    variants={panelMistVariants}
                >
                    <AnimatePresence initial={false} mode="wait">
                        {activeTab === 'queue' ? (
                            <motion.div
                                animate="animate"
                                className={queueContainerClassName}
                                exit="exit"
                                initial="initial"
                                key="queue"
                                variants={moduleContentVariants}
                            >
                                <PlayQueue
                                    enableScrollShadow={false}
                                    listKey={ItemListKey.FULL_SCREEN}
                                    searchTerm={undefined}
                                />
                            </motion.div>
                        ) : activeTab === 'related' ? (
                            <motion.div
                                animate="animate"
                                className={queueContainerClassName}
                                exit="exit"
                                initial="initial"
                                key="related"
                                variants={moduleContentVariants}
                            >
                                <FullScreenSimilarSongs />
                            </motion.div>
                        ) : activeTab === 'lyrics' ? (
                            <motion.div
                                animate="animate"
                                className={styles.moduleContent}
                                exit="exit"
                                initial="initial"
                                key="lyrics"
                                variants={moduleContentVariants}
                            >
                                <Lyrics fadeOutNoLyricsMessage={false} />
                            </motion.div>
                        ) : isButterchurnOpen ? (
                            <motion.div
                                animate="animate"
                                className={styles.visualizerForeground}
                                exit="exit"
                                initial="initial"
                                key="butterchurn"
                                variants={moduleContentVariants}
                            >
                                <Suspense fallback={<></>}>
                                    <ButterchurnVisualizer />
                                </Suspense>
                            </motion.div>
                        ) : isEqBackdropEnabled ? (
                            <motion.div
                                animate="animate"
                                className={styles.visualizerForeground}
                                exit="exit"
                                initial="initial"
                                key="eq-controls"
                                variants={moduleContentVariants}
                            >
                                <VisualizerControls />
                            </motion.div>
                        ) : null}
                    </AnimatePresence>
                </motion.div>
            </div>
        </div>
    );
};
