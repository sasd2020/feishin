import { useEffect, useRef, useState } from 'react';

import { GlassBands } from './glass-bands';
import styles from './visualizer.module.css';

import {
    extractAlbumPalette,
    Palette5,
} from '/@/renderer/components/diffuse-fluid/diffuse-fluid-canvas';
import { useItemImageUrl } from '/@/renderer/components/item-image/item-image';
import { convertToLogVolume } from '/@/renderer/features/player/audio-player/utils/player-utils';
import { useWebAudio } from '/@/renderer/features/player/hooks/use-webaudio';
import { getVisualizerAudioNodes } from '/@/renderer/features/player/utils/get-visualizer-audio-nodes';
import { openVisualizerSettingsModal } from '/@/renderer/features/player/utils/open-visualizer-settings-modal';
import {
    useIsRadioActive,
    useRadioPlayer,
} from '/@/renderer/features/radio/hooks/use-radio-player';
import { ComponentErrorBoundary } from '/@/renderer/features/shared/components/component-error-boundary';
import { usePlaybackType, usePlayerSong, useSettingsStore } from '/@/renderer/store';
import {
    useFullScreenPlayerStore,
    useFullScreenPlayerStoreActions,
} from '/@/renderer/store/full-screen-player.store';
import { usePlayerMuted, usePlayerStatus, usePlayerVolume } from '/@/renderer/store/player.store';
import { ActionIcon } from '/@/shared/components/action-icon/action-icon';
import { Group } from '/@/shared/components/group/group';
import { LibraryItem } from '/@/shared/types/domain-types';
import { PlayerStatus, PlayerType } from '/@/shared/types/types';

const DEFAULT_DARK_PALETTE: Palette5 = [
    [0.09, 0.085, 0.08],
    [0.36, 0.27, 0.19],
    [0.44, 0.34, 0.24],
    [0.64, 0.49, 0.34],
    [0.84, 0.72, 0.56],
];

const DEFAULT_LIGHT_PALETTE: Palette5 = [
    [0.86, 0.83, 0.78],
    [0.72, 0.62, 0.51],
    [0.58, 0.48, 0.38],
    [0.46, 0.36, 0.26],
    [0.34, 0.26, 0.18],
];

const isLightThemeActive = (): boolean =>
    document.documentElement.getAttribute('data-mantine-color-scheme') === 'light';

// Extracts the exact same dominant album theme palette used by DiffuseFluidCanvas (shared cache)
export const useAlbumPalette = (): Palette5 => {
    const currentSong = usePlayerSong();
    const isRadioActive = useIsRadioActive();
    const { currentStationArt } = useRadioPlayer();

    const imageId = isRadioActive ? currentStationArt?.imageId : currentSong?.imageId;
    const currentImageUrl = isRadioActive ? currentStationArt?.imageUrl : currentSong?.imageUrl;

    const imageUrl = useItemImageUrl({
        id: imageId || undefined,
        imageUrl: currentImageUrl,
        itemType: LibraryItem.SONG,
        serverId: currentSong?._serverId,
        type: 'itemCard',
    });

    const [palette, setPalette] = useState<Palette5>(() =>
        isLightThemeActive() ? DEFAULT_LIGHT_PALETTE : DEFAULT_DARK_PALETTE,
    );

    useEffect(() => {
        let cancelled = false;

        const update = () => {
            const isLight = isLightThemeActive();
            if (!imageUrl) {
                setPalette(isLight ? DEFAULT_LIGHT_PALETTE : DEFAULT_DARK_PALETTE);
                return;
            }
            void extractAlbumPalette(imageUrl, isLight).then((extracted) => {
                if (!cancelled) {
                    setPalette(extracted);
                }
            });
        };

        update();

        const themeObserver = new MutationObserver(update);
        themeObserver.observe(document.documentElement, {
            attributeFilter: ['data-mantine-color-scheme', 'data-theme'],
            attributes: true,
        });

        return () => {
            cancelled = true;
            themeObserver.disconnect();
        };
    }, [imageUrl]);

    return palette;
};

// Shared headless volume-independent AudioMotionAnalyzer hook (only attaches when enabled)
export const useVolumeIndependentMotion = (enabled: boolean) => {
    const { webAudio } = useWebAudio();
    const visualizer = useSettingsStore((store) => store.visualizer);
    const playbackType = usePlaybackType();
    const volume = usePlayerVolume();
    const isMuted = usePlayerMuted();

    const [motion, setMotion] = useState<any>();
    const [libraryLoaded, setLibraryLoaded] = useState(false);
    const AudioMotionAnalyzerRef = useRef<any>(null);
    const compGainRef = useRef<GainNode | null>(null);
    const volumeRef = useRef(volume);
    volumeRef.current = volume;
    const isMutedRef = useRef(isMuted);
    isMutedRef.current = isMuted;
    const visualizerRef = useRef(visualizer);
    visualizerRef.current = visualizer;

    useEffect(() => {
        if (!enabled) return undefined;
        let isMounted = true;

        const loadLibrary = async () => {
            try {
                const module = await import('audiomotion-analyzer');
                if (isMounted) {
                    AudioMotionAnalyzerRef.current = module.default;
                    setLibraryLoaded(true);
                }
            } catch (error) {
                console.error('Failed to load AudioMotionAnalyzer library:', error);
            }
        };

        loadLibrary();

        return () => {
            isMounted = false;
        };
    }, [enabled]);

    useEffect(() => {
        if (!enabled) return undefined;
        const { context } = webAudio || {};
        const inputNodes = getVisualizerAudioNodes(webAudio, playbackType);
        const canAttach =
            libraryLoaded &&
            Boolean(context) &&
            inputNodes.length > 0 &&
            (playbackType === PlayerType.WEB || playbackType === PlayerType.LOCAL);

        if (!canAttach || !context) return undefined;

        const AudioMotionAnalyzer = AudioMotionAnalyzerRef.current;
        if (!AudioMotionAnalyzer) return undefined;

        // Pre-analyzer inverse-volume gain node (never connected to speakers)
        const compGain = context.createGain();
        const htmlVol = isMutedRef.current
            ? 0
            : convertToLogVolume(Math.min(1, Math.max(0, volumeRef.current / 100)));
        compGain.gain.setValueAtTime(htmlVol > 0.0004 ? 1 / htmlVol : 1, context.currentTime);
        compGainRef.current = compGain;

        for (const node of inputNodes) {
            try {
                node.connect(compGain);
            } catch {
                // ignore already-connected or closed node
            }
        }

        const currentVis = visualizerRef.current;
        const ama =
            currentVis.type === 'audiomotionanalyzer' ? currentVis.audiomotionanalyzer : undefined;

        const audioMotion = new AudioMotionAnalyzer(undefined, {
            audioCtx: context,
            channelLayout: 'single',
            connectSpeakers: false,
            fftSize: ama?.fftSize ?? 8192,
            frequencyScale: ama?.frequencyScale ?? 'log',
            maxDecibels: -14,
            maxFreq: ama?.maxFreq ?? 16000,
            minDecibels: -88,
            minFreq: ama?.minFreq ?? 24,
            mode: 1,
            smoothing: 0.42,
            useCanvas: false,
            weightingFilter: (ama?.weightingFilter || 'A') as any,
        });

        audioMotion.connectInput(compGain);
        setMotion(audioMotion);

        return () => {
            try {
                audioMotion.destroy();
            } catch {
                // ignore
            }
            for (const node of inputNodes) {
                try {
                    node.disconnect(compGain);
                } catch {
                    // ignore
                }
            }
            try {
                compGain.disconnect();
            } catch {
                // ignore
            }
            if (compGainRef.current === compGain) {
                compGainRef.current = null;
            }
            setMotion(undefined);
        };
    }, [enabled, libraryLoaded, playbackType, visualizer.type, webAudio]);

    useEffect(() => {
        const compGain = compGainRef.current;
        const ctx = webAudio?.context;
        if (!compGain || !ctx) return;

        const htmlVol = isMuted ? 0 : convertToLogVolume(Math.min(1, Math.max(0, volume / 100)));
        const targetGain = htmlVol > 0.0004 ? 1 / htmlVol : 1;
        try {
            compGain.gain.setTargetAtTime(targetGain, ctx.currentTime, 0.015);
        } catch {
            // ignore if context closing
        }
    }, [isMuted, volume, webAudio]);

    return motion;
};

// Minimal hover-reveal visualizer controls (rendered IN FRONT OF the persistent shoji fluted glass)
export const VisualizerControls = () => {
    const { expanded, visualizerExpanded, visualizerReturnToPlayer } = useFullScreenPlayerStore();
    const { setStore } = useFullScreenPlayerStoreActions();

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

    return (
        <Group className={styles.iconGroup} gap={6} pos="absolute" right={20} top={20}>
            <ActionIcon
                icon={visualizerExpanded ? 'shrink' : 'expand'}
                iconProps={{ size: 'lg' }}
                onClick={handleToggleFullscreen}
                variant="subtle"
            />
            <ActionIcon
                icon="settings2"
                iconProps={{ size: 'lg' }}
                onClick={openVisualizerSettingsModal}
                variant="subtle"
            />
        </Group>
    );
};

// Standalone Visualizer (used in FullScreenVisualizer overlay when expanded to full viewport)
export const Visualizer = () => {
    const albumPalette = useAlbumPalette();
    const playerStatus = usePlayerStatus();
    const isPlaying = playerStatus === PlayerStatus.PLAYING;
    const motion = useVolumeIndependentMotion(true);

    return (
        <div className={styles.container}>
            <VisualizerControls />
            <ComponentErrorBoundary>
                <GlassBands isPlaying={isPlaying} motion={motion} palette={albumPalette} showEq />
            </ComponentErrorBoundary>
        </div>
    );
};
