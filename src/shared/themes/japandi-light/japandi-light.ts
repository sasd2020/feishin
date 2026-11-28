import japandiOverridesCss from '../japandi-dark/japandi_overrides.css?inline';
import paperLightAltUrl from './japandi-paper-light-alt.webp';
import paperLightUrl from './japandi-paper-light.webp';
import japandiLightTokensCss from './japandi_light_tokens.css?inline';

import { AppThemeConfiguration } from '/@/shared/themes/app-theme-types';

const japandiLightPaperCss = `:root { --japandi-paper-tile: url("${paperLightUrl}"); --japandi-paper-tile-alt: url("${paperLightAltUrl}"); }`;

// Warm unbleached washi paper, sumi ink and smoked oak: a quiet light theme with serif titles.
export const japandiLight: AppThemeConfiguration = {
    app: {
        'overlay-header':
            'linear-gradient(transparent 0%, rgb(245 242 236 / 88%) 100%), var(--theme-background-noise)',
        'overlay-subheader':
            'linear-gradient(180deg, rgb(245 242 236 / 10%) 0%, var(--theme-colors-background) 100%), var(--theme-background-noise)',
        'scrollbar-handle-background': 'rgba(150, 108, 66, 22%)',
        'scrollbar-handle-hover-background': 'rgba(150, 108, 66, 40%)',
    },
    colors: {
        background: 'rgb(245, 242, 236)',
        'background-alternate': 'rgb(238, 234, 226)',
        black: 'rgb(36, 33, 29)',
        foreground: 'rgb(36, 33, 29)',
        'foreground-muted': 'rgb(112, 105, 95)',
        primary: 'rgb(150, 108, 66)',
        'state-error': 'rgb(172, 74, 60)',
        'state-info': 'rgb(84, 113, 128)',
        'state-success': 'rgb(92, 114, 78)',
        'state-warning': 'rgb(168, 124, 46)',
        surface: 'rgb(250, 248, 244)',
        'surface-foreground': 'rgb(36, 33, 29)',
        white: 'rgb(255, 255, 255)',
    },
    mode: 'light',
    stylesheets: [japandiLightPaperCss, japandiLightTokensCss, japandiOverridesCss],
};
