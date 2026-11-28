import { useEffect } from 'react';

import { useItemImageUrl } from '/@/renderer/components/item-image/item-image';
import {
    useIsRadioActive,
    useRadioPlayer,
} from '/@/renderer/features/radio/hooks/use-radio-player';
import { useFastAverageColor } from '/@/renderer/hooks';
import { usePlayerSong } from '/@/renderer/store';
import { LibraryItem } from '/@/shared/types/domain-types';

const RGB_PATTERN = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i;

// Soften extreme cover colors so the ambient wash stays calm and never neon.
function softenAmbientRgb(raw: string | undefined): [number, number, number] | null {
    if (!raw) return null;
    const match = RGB_PATTERN.exec(raw.trim());
    if (!match) return null;

    let r = Number(match[1]);
    let g = Number(match[2]);
    let b = Number(match[3]);

    // Pull saturation gently toward luminance so vivid covers whisper instead of shout.
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    const satMix = 0.72;
    r = luma + (r - luma) * satMix;
    g = luma + (g - luma) * satMix;
    b = luma + (b - luma) * satMix;

    // Lift near-black covers slightly so they still breathe a subtle glow on dark ink.
    const floor = 52;
    const maxChannel = Math.max(r, g, b);
    if (maxChannel > 0 && maxChannel < floor) {
        const scale = floor / maxChannel;
        r = Math.min(255, r * scale);
        g = Math.min(255, g * scale);
        b = Math.min(255, b * scale);
    }

    return [Math.round(r), Math.round(g), Math.round(b)];
}

export const AmbientCoverGlow = () => {
    const currentSong = usePlayerSong();
    const isRadioActive = useIsRadioActive();
    const { currentStationArt } = useRadioPlayer();

    const imageId = isRadioActive ? currentStationArt?.imageId : currentSong?.imageId;
    const currentImageUrl = isRadioActive ? currentStationArt?.imageUrl : currentSong?.imageUrl;

    const imageUrl = useItemImageUrl({
        id: imageId || undefined,
        imageUrl: currentImageUrl,
        itemType: LibraryItem.SONG,
        type: 'itemCard',
    });

    const { background } = useFastAverageColor({
        algorithm: 'dominant',
        src: imageUrl,
        srcLoaded: Boolean(imageUrl),
    });

    useEffect(() => {
        const root = document.documentElement;
        const rgb = imageUrl ? softenAmbientRgb(background) : null;

        if (rgb) {
            const [r, g, b] = rgb;
            root.style.setProperty('--japandi-ambient-rgb', `${r} ${g} ${b}`);
            root.style.setProperty('--japandi-ambient-color', `rgb(${r} ${g} ${b})`);
            root.setAttribute('data-has-ambient', 'true');
        } else {
            root.style.removeProperty('--japandi-ambient-rgb');
            root.style.removeProperty('--japandi-ambient-color');
            root.removeAttribute('data-has-ambient');
        }

        return () => {
            root.style.removeProperty('--japandi-ambient-rgb');
            root.style.removeProperty('--japandi-ambient-color');
            root.removeAttribute('data-has-ambient');
        };
    }, [background, imageUrl]);

    return null;
};
