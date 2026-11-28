import clsx from 'clsx';
import { lazy, MouseEvent, Suspense, useRef } from 'react';

import styles from './playerbar.module.css';

import { DiffuseFluidCanvas } from '/@/renderer/components/diffuse-fluid/diffuse-fluid-canvas';
import { useItemImageUrl } from '/@/renderer/components/item-image/item-image';
import { CenterControls } from '/@/renderer/features/player/components/center-controls';
import { LeftControls } from '/@/renderer/features/player/components/left-controls';
import { RightControls } from '/@/renderer/features/player/components/right-controls';
import {
    useIsRadioActive,
    useRadioPlayer,
} from '/@/renderer/features/radio/hooks/use-radio-player';
import { useIsMobile } from '/@/renderer/hooks/use-is-mobile';
import {
    useFullScreenPlayerStore,
    usePlayerbarOpenDrawer,
    usePlayerSong,
    useSetFullScreenPlayerStore,
} from '/@/renderer/store';
import { Spinner } from '/@/shared/components/spinner/spinner';
import { PlaybackSelectors } from '/@/shared/constants/playback-selectors';
import { LibraryItem } from '/@/shared/types/domain-types';

const MobilePlayerbar = lazy(() =>
    import('./mobile-playerbar').then((module) => ({
        default: module.MobilePlayerbar,
    })),
);

export const Playerbar = () => {
    const playerbarOpenDrawer = usePlayerbarOpenDrawer();
    const { expanded: isFullScreenPlayerExpanded } = useFullScreenPlayerStore();
    const setFullScreenPlayerStore = useSetFullScreenPlayerStore();
    const isMobile = useIsMobile();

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

    const mouseDownTarget = useRef<EventTarget | null>(null);

    const handleToggleFullScreenPlayer = (e?: KeyboardEvent | MouseEvent<HTMLDivElement>) => {
        e?.stopPropagation();
        if (e && e.target !== mouseDownTarget.current) return;
        setFullScreenPlayerStore({ expanded: !isFullScreenPlayerExpanded });
    };

    if (isMobile) {
        return (
            <Suspense fallback={<Spinner />}>
                <MobilePlayerbar />
            </Suspense>
        );
    }

    return (
        <div
            className={clsx(styles.container, PlaybackSelectors.mediaPlayer)}
            onClick={playerbarOpenDrawer ? handleToggleFullScreenPlayer : undefined}
            onMouseDownCapture={(e) => {
                mouseDownTarget.current = e.target;
            }}
        >
            <div aria-hidden="true" className={styles.vesselBackdrop}>
                <DiffuseFluidCanvas imageUrl={imageUrl} variant="vessel" />
            </div>
            <div className={styles.controlsGrid}>
                <div className={styles.leftGridItem}>
                    <LeftControls />
                </div>
                <div className={styles.centerGridItem}>
                    <CenterControls />
                </div>
                <div className={styles.rightGridItem}>
                    <RightControls />
                </div>
            </div>
        </div>
    );
};
