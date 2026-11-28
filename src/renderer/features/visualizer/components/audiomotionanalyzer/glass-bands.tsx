import { RefObject, useEffect, useRef } from 'react';

import styles from './visualizer.module.css';

import {
    getFullscreenDiffuseCanvas,
    Palette5,
} from '/@/renderer/components/diffuse-fluid/diffuse-fluid-canvas';
import {
    getFrontParticlesCanvas,
    getFullscreenParticlesCanvas,
} from '/@/renderer/layouts/default-layout/japandi-hd2d-particles';

interface GlassBandsProps {
    className?: string;
    eqIntensity?: number;
    foregroundRef?: RefObject<HTMLDivElement | null>;
    hasForeground?: boolean;
    isPlaying: boolean;
    motion: any;
    palette: Palette5;
    showEq?: boolean;
}

const NUM_BANDS = 64;
const TARGET_MAX_AMP = 0.8; // Lock peak amplitude at 80% of available curve height

const VERT_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
    vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
    gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

// Real optical architectural fluted / reeded frosted glass (長虹磨砂玻璃屏風):
// - Refracts BOTH the live Diffuse fluid backdrop AND the album-colored EQ curve (behind the glass)
// - Casts physical anisotropic cylindrical reflections from foreground UI (active lyrics / tracks / pointer)
//   onto the vertical glass flutes below it.
const FRAG_SRC = `
precision mediump float;
#define PART_GAIN 5.0
#define PART_ALPHA_GAIN 1.0
#define FG_GLOW_GAIN 1.6
#define FRONT_HALO_GAIN 7.0
#define FRONT_STREAK_GAIN 5.0

varying vec2 vUv;

uniform sampler2D uEqTex;
uniform sampler2D uDiffuseTex;
uniform sampler2D uParticlesTex;
uniform sampler2D uFrontTex;
uniform vec4 uFrontRect;  // panel rect inside the front particle canvas (left, top, width, height)
uniform float uHasFront;
uniform vec4 uDiffuseRect; // (left, top, width, height) in fullscreen backdrop normalized coords
uniform vec2 uResolution;
uniform float uRibCount;
uniform float uHasEq;
uniform float uEqOpacity;
uniform float uHasDiffuse;
uniform float uHasParticles;
uniform float uIsLight;
uniform vec3 uBaseTint;
uniform vec3 uAccentTint;
uniform vec4 uReflect; // (centerX, centerY, halfSpanY, strength) from foreground content
uniform vec3 uPointer; // (x, y, strength) subtle grazing reflection on glass flutes

float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

// Smooth value noise for etched sandblasted glass micro-roughness
float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// 9-tap heavy frosted glass diffusion kernel
vec4 sampleFrosted9(sampler2D tex, vec2 uv, vec2 stepUv) {
    vec4 s = texture2D(tex, clamp(uv, 0.002, 0.998)) * 0.22;
    s += texture2D(tex, clamp(uv + vec2(stepUv.x, 0.0), 0.002, 0.998)) * 0.12;
    s += texture2D(tex, clamp(uv - vec2(stepUv.x, 0.0), 0.002, 0.998)) * 0.12;
    s += texture2D(tex, clamp(uv + vec2(0.0, stepUv.y), 0.002, 0.998)) * 0.12;
    s += texture2D(tex, clamp(uv - vec2(0.0, stepUv.y), 0.002, 0.998)) * 0.12;
    s += texture2D(tex, clamp(uv + stepUv * 0.82, 0.002, 0.998)) * 0.075;
    s += texture2D(tex, clamp(uv - stepUv * 0.82, 0.002, 0.998)) * 0.075;
    s += texture2D(tex, clamp(uv + vec2(stepUv.x, -stepUv.y) * 0.82, 0.002, 0.998)) * 0.075;
    s += texture2D(tex, clamp(uv + vec2(-stepUv.x, stepUv.y) * 0.82, 0.002, 0.998)) * 0.075;
    return s;
}

void main() {
    float ribPos = vUv.x * uRibCount;
    float u = fract(ribPos);          // 0..1 across each vertical cylindrical flute
    float x = (u - 0.5) * 2.0;        // -1..1 from left edge to right edge of cylinder
    float ribWidthUv = 1.0 / max(1.0, uRibCount);

    // Semi-cylindrical lens surface normal (creates architectural stepped horizontal refraction)
    float nx = sin(x * 1.48);
    float cylDepth = sqrt(max(0.0, 1.0 - x * x * 0.82));
    float edgeThick = 1.0 + abs(nx) * 1.55;

    // Etched sandblasted frosted glass roughness (+50% tactile frosted micro-scatter)
    vec2 px = gl_FragCoord.xy;
    float fineSand = hash21(px) - 0.5;
    float medEtch = vnoise(px * 0.42) - 0.5;
    float coarseFrost = vnoise(px * 0.16 + vec2(17.3, 9.1)) - 0.5;
    float roughTex = fineSand * 0.48 + medEtch * 0.34 + coarseFrost * 0.18;

    // Micro-normal scatter caused by rough acid-etched glass surface
    vec2 frostScatter = vec2(
        (vnoise(px * 0.55) - 0.5) * 5.4,
        (vnoise(px * 0.55 + vec2(31.7, 13.4)) - 0.5) * 4.8
    ) / max(uResolution, vec2(1.0));

    // 1. Subtle refracted Diffuse ambient tint across each cylindrical flute
    vec3 diffCol = vec3(0.0);
    float diffVis = 0.0;
    if (uHasDiffuse > 0.5) {
        float diffRefractX = nx * ribWidthUv * 1.45;
        float diffRefractY = (cylDepth - 0.5) * 0.010;
        vec2 diffLocalUv = vec2(vUv.x + diffRefractX, vUv.y + diffRefractY) + frostScatter * 1.3;
        vec2 diffUv = uDiffuseRect.xy + diffLocalUv * uDiffuseRect.zw;

        vec2 diffBlur = vec2(0.016 * edgeThick, 0.015 * edgeThick) * uDiffuseRect.zw;
        vec4 dCenter = sampleFrosted9(uDiffuseTex, diffUv, diffBlur);
        float dA = clamp(dCenter.a, 0.0, 1.0);
        diffCol = dA > 0.02 ? dCenter.rgb / max(dA, 0.35) : vec3(0.0);
        diffVis = clamp(dA * (uIsLight > 0.5 ? 0.42 : 0.48), 0.0, 0.34);
    }

    // 2. Refract & frost the velvety album-themed EQ light wave BEHIND the fluted glass
    vec3 eqRgb = vec3(0.0);
    float eqAlpha = 0.0;
    if (uHasEq > 0.5 && uEqOpacity > 0.002) {
        float eqRefractX = nx * ribWidthUv * 0.78;
        float eqDispX = nx * ribWidthUv * 0.09;
        vec2 eqUv = vec2(vUv.x + eqRefractX, vUv.y + (cylDepth - 0.5) * 0.005) + frostScatter * 1.25;

        vec2 eqBlur = vec2(5.4 * edgeThick, 4.8 * edgeThick) / max(uResolution, vec2(1.0));
        vec4 eCenter = sampleFrosted9(uEqTex, eqUv, eqBlur);
        vec4 eRed = sampleFrosted9(uEqTex, eqUv + vec2(eqDispX, 0.0), eqBlur);
        vec4 eBlue = sampleFrosted9(uEqTex, eqUv - vec2(eqDispX, 0.0), eqBlur);

        vec2 haloStep = vec2(15.0, 13.0) / max(uResolution, vec2(1.0));
        vec4 eHalo = sampleFrosted9(uEqTex, eqUv, haloStep);

        eqRgb = (vec3(eRed.r, eCenter.g, eBlue.b) * 0.88 + eHalo.rgb * 0.36) * uEqOpacity;
        eqAlpha = clamp((eCenter.a * 0.92 + eHalo.a * 0.34) * uEqOpacity, 0.0, 0.92);
    }

    // 3. Delicate airy translucent frosted fluted glass optics (no harsh black bars)
    float leftLip = exp(-pow((u - 0.16) / 0.11, 2.0));
    float bodySheen = exp(-pow((u - 0.40) / 0.28, 2.0));
    float rightGroove = smoothstep(0.62, 0.93, u) * (1.0 - smoothstep(0.95, 1.0, u));
    float seamGlint = exp(-pow((u - 0.965) / 0.032, 2.0));

    // 3b. Pure optical fluted-glass light & shadow diffusion from particles & falling leaves BEHIND the screen.
    // Real-world thick acid-etched fluted glass hides the sharp source dot/leaf completely and reveals ONLY
    // its curved cylindrical light bloom, anisotropic vertical flute streak, and soft diffused silhouette.
    vec3 partCol = vec3(0.0);
    float partAlpha = 0.0;
    float partGlow = 0.0;
    if (uHasParticles > 0.5) {
        // Cylindrical lens bends behind-glass light horizontally across the flute
        float partRefractX = nx * ribWidthUv * 0.9;
        float partRefractY = (cylDepth - 0.5) * 0.015;
        float partDispX = nx * ribWidthUv * 0.22 * uDiffuseRect.z;
        vec2 partLocalUv = vec2(vUv.x + partRefractX, vUv.y + partRefractY) + frostScatter * 0.6;
        vec2 partUv = uDiffuseRect.xy + partLocalUv * uDiffuseRect.zw;

        // Each flute is a cylindrical lens: a point of light behind it smears into one continuous
        // vertical streak along the flute axis. The particle texture arrives pre-blurred and downscaled,
        // so these dense weighted taps blend into a smooth streak instead of separate copies.
        float streakLen = 0.045 * uDiffuseRect.w * (1.0 + abs(nx) * 0.6);
        vec4 pStreak = vec4(0.0);
        float streakW = 0.0;
        for (int i = -8; i <= 8; i++) {
            float fi = float(i) / 8.0;
            float w = exp(-fi * fi * 2.4);
            pStreak += texture2D(uParticlesTex, clamp(partUv + vec2(0.0, fi * streakLen), 0.002, 0.998)) * w;
            streakW += w;
        }
        pStreak /= streakW;
        // Faint chromatic fringe across the flute
        float pR = texture2D(uParticlesTex, clamp(partUv + vec2(partDispX, 0.0), 0.002, 0.998)).r;
        float pB = texture2D(uParticlesTex, clamp(partUv - vec2(partDispX, 0.0), 0.002, 0.998)).b;
        // Texture is premultiplied on upload: rgb is light energy, a is coverage
        vec3 pLight = vec3(mix(pStreak.r, pR, 0.1), pStreak.g, mix(pStreak.b, pB, 0.1));
        // Ignore near-empty texels so faint residue can never light up
        float live = smoothstep(0.004, 0.012, pStreak.a);
        vec3 straight = pStreak.rgb / max(pStreak.a, 0.001);

        float fluteCatch = 0.55 + leftLip * 0.95 + bodySheen * 0.45 + seamGlint * 0.65;
        // Only the bright motes emit light; leaves (dim, Lambert-shaded) just block it and read as dark shapes
        float emitW = smoothstep(0.6, 0.8, dot(straight, vec3(0.299, 0.587, 0.114)));
        // Fade toward each flute's edge so light slides out of a flute gradually instead of cutting off
        float ribEdgeFade = 1.0 - smoothstep(0.55, 1.0, abs(x));
        partCol = pLight * PART_GAIN * fluteCatch * emitW * ribEdgeFade * live;
        partAlpha = clamp(pStreak.a * PART_ALPHA_GAIN, 0.0, 0.6) * (1.0 - emitW) * ribEdgeFade * live;
        partGlow = clamp(dot(partCol, vec3(0.35, 0.50, 0.15)) * 1.5, 0.0, 1.0);
    }

    // 4. Physical front-surface optical reflection from foreground content (Lyrics / Queue / Related)
    // Light from bright foreground text/cards reflects anisotropically along vertical glass flutes:
    // tight diffused halo directly behind the element + vertical stretched specular streak along each cylinder!
    float fgReflectCore = 0.0;
    float fgReflectStreak = 0.0;
    if (uReflect.w > 0.005) {
        // Subtle cylindrical optical parallax offset for realistic glass depth
        vec2 refPos = vec2(vUv.x + nx * ribWidthUv * 0.45, vUv.y);
        float dx = (refPos.x - uReflect.x) / 0.46;
        float dyCore = (refPos.y - uReflect.y) / max(0.055, uReflect.z);
        float dyStreak = (refPos.y - (uReflect.y + 0.012)) / max(0.18, uReflect.z * 3.4);

        float horizEnv = exp(-dx * dx * 1.15);
        fgReflectCore = horizEnv * exp(-dyCore * dyCore * 1.45) * uReflect.w;
        fgReflectStreak = horizEnv * exp(-dyStreak * dyStreak * 1.15) * uReflect.w;
    }

    // Whisper-subtle pointer grazing reflection across vertical cylindrical ridges
    float ptrReflect = 0.0;
    if (uPointer.z > 0.005) {
        float pdx = (vUv.x - uPointer.x) / 0.22;
        float pdy = (vUv.y - uPointer.y) / 0.28;
        ptrReflect = exp(-(pdx * pdx + pdy * pdy) * 1.6) * uPointer.z;
    }

    float localLight = clamp(eqAlpha * 1.1 + diffVis * 0.5 + fgReflectCore * 0.85 + partGlow * 0.95, 0.0, 1.0);
    float hiBoost = mix(0.55, 1.22, localLight);

    vec3 glassHi = uIsLight > 0.5 ? vec3(1.0, 0.99, 0.97) : vec3(0.92, 0.89, 0.84);
    vec3 glassSh = uIsLight > 0.5 ? vec3(0.26, 0.24, 0.22) : vec3(0.04, 0.038, 0.035);
    vec3 reflectCol = mix(glassHi, uAccentTint, 0.36);

    float roughMod = 1.0 + roughTex * 0.45;
    float lightAmt = (leftLip * (uIsLight > 0.5 ? 0.16 : 0.075)
        + bodySheen * (uIsLight > 0.5 ? 0.08 : 0.032)
        + seamGlint * (uIsLight > 0.5 ? 0.10 : 0.048)) * roughMod * hiBoost;
    float shadowAmt = rightGroove * (uIsLight > 0.5 ? 0.10 : 0.20);

    // Anisotropic cylindrical reflection cast by foreground info onto the glass flutes below
    float fgSpecCatch = (leftLip * 0.65 + bodySheen * 0.45 + seamGlint * 0.42) * roughMod;
    float fgOpticalGlow = (fgReflectCore * 0.095 + fgReflectStreak * fgSpecCatch * 0.165)
        * (uIsLight > 0.5 ? 1.15 : 1.0);
    float ptrOpticalGlow = ptrReflect * (leftLip * 0.065 + bodySheen * 0.032) * roughMod;

    // Subtle recessed rabbet shadow near the left wooden shoji frame (vUv.x near 0)
    float frameShadow = 1.0 - smoothstep(0.0, 0.038, vUv.x);

    // Composite airy layers: refracted Diffuse shimmer + refracted particles/leaves + glowing EQ + frosted flutes
    vec3 col = mix(uBaseTint, diffCol, diffVis);
    // Leaves behind the glass only darken it
    col = mix(col, col * 0.55, partAlpha);
    col = mix(col, col * 0.45 + eqRgb, eqAlpha);
    col *= (1.0 - shadowAmt * 0.36) * (1.0 + leftLip * 0.14 * hiBoost);
    col += mix(glassHi, clamp((eqRgb + partCol) * 1.15 + glassHi * 0.4, 0.0, 1.0), clamp(eqAlpha * 0.55 + partGlow * 0.5, 0.0, 0.85)) * lightAmt;
    col += reflectCol * ptrOpticalGlow;
    col = mix(col, glassSh, shadowAmt * 0.38);

    // Soft ambient occlusion where the glass seats inside the left wooden frame
    col *= mix(1.0, uIsLight > 0.5 ? 0.86 : 0.64, frameShadow * 0.72);

    // Tactile etched frosted sandblast micro-grain (+50% roughness)
    col += roughTex * (uIsLight > 0.5 ? 0.036 : 0.040);

    // Calibrated calm Japandi luminance
    col *= (uIsLight > 0.5 ? 0.94 : 0.84);
    // Light from in front of the glass (bright lyric line, front motes) scatters on the frosted surface:
    // a soft halo right behind the source plus a streak along each flute. Emitted as light, so the
    // glass's own transparency doesn't dim it.
    vec3 emissive = reflectCol * fgOpticalGlow * FG_GLOW_GAIN + partCol;
    if (uHasFront > 0.5) {
        vec2 fUv = uFrontRect.xy + vUv * uFrontRect.zw;
        // Premultiplied on upload: rgb is light energy. Front leaves don't glow on the glass; only motes do.
        vec4 haloTex = texture2D(uFrontTex, clamp(fUv, 0.002, 0.998));
        vec3 haloStraight = haloTex.rgb / max(haloTex.a, 0.001);
        float frontEmit = smoothstep(0.6, 0.8, dot(haloStraight, vec3(0.299, 0.587, 0.114)))
            * smoothstep(0.004, 0.012, haloTex.a);
        vec3 halo = haloTex.rgb * frontEmit;
        vec3 fStreak = vec3(0.0);
        float fW = 0.0;
        for (int i = -6; i <= 6; i++) {
            float fi = float(i) / 6.0;
            float w = exp(-fi * fi * 2.0);
            vec2 o = vec2(nx * ribWidthUv * 0.35 * uFrontRect.z, fi * 0.06 * uFrontRect.w);
            vec4 st = texture2D(uFrontTex, clamp(fUv + o, 0.002, 0.998));
            float stEmit = smoothstep(0.6, 0.8, dot(st.rgb / max(st.a, 0.001), vec3(0.299, 0.587, 0.114)))
                * smoothstep(0.004, 0.012, st.a);
            fStreak += st.rgb * stEmit * w;
            fW += w;
        }
        fStreak /= fW;
        emissive += halo * FRONT_HALO_GAIN * roughMod + fStreak * fgSpecCatch * FRONT_STREAK_GAIN;
    }
    emissive *= uIsLight > 0.5 ? 0.45 : 1.0;
    col = clamp(col, 0.0, 1.0);

    // Truly translucent glass alpha: airy ~24% over empty glass so Liquid Glass breathes seamlessly
    float glassRibAlpha = (uIsLight > 0.5 ? 0.22 : 0.20)
        + lightAmt * 0.85
        + shadowAmt * 0.72
        + diffVis * 0.55
        + fgOpticalGlow * 0.9
        + frameShadow * 0.14;
    float outAlpha = clamp(max(glassRibAlpha, max(eqAlpha * 0.88, partAlpha * 0.95)), 0.0, 0.92);
    gl_FragColor = vec4(min(col * outAlpha + emissive, vec3(1.0)), outAlpha);
}
`;

const isLightThemeActive = (): boolean =>
    document.documentElement.getAttribute('data-mantine-color-scheme') === 'light';

const boostRgbString = (
    rgb: [number, number, number],
    satBoost: number,
    liftAmt: number,
    alpha: number,
    isLight: boolean,
): string => {
    const r0 = rgb[0] * 255;
    const g0 = rgb[1] * 255;
    const b0 = rgb[2] * 255;
    const luma = 0.299 * r0 + 0.587 * g0 + 0.114 * b0;
    const r1 = Math.max(0, Math.min(255, luma + (r0 - luma) * satBoost));
    const g1 = Math.max(0, Math.min(255, luma + (g0 - luma) * satBoost));
    const b1 = Math.max(0, Math.min(255, luma + (b0 - luma) * satBoost));
    const lift = (c: number) =>
        isLight
            ? Math.round(Math.max(0, c * (1 - liftAmt * 0.42)))
            : Math.round(Math.min(255, c + (255 - c) * liftAmt));
    return `rgba(${lift(r1)}, ${lift(g1)}, ${lift(b1)}, ${alpha.toFixed(3)})`;
};

const drawEqCurve = (
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    values: Float32Array,
    palette: Palette5,
    isLight: boolean,
    maxVal: number,
) => {
    ctx.clearRect(0, 0, w, h);
    if (maxVal < 0.0005) return;

    // Smoothly dissolve all stroke & fill opacity to 0 before the curve flattens,
    // eliminating any lingering horizontal line or abrupt disappearance pop.
    const tFade = Math.min(1, maxVal / 0.16);
    const visAlpha = tFade * tFade * (3 - 2 * tFade);
    if (visAlpha < 0.002) return;

    const baselineY = h * 0.72;
    const maxRise = baselineY; // values are already capped at TARGET_MAX_AMP (0.80) -> peaks at 80% of rise!
    const reflectScale = 0.34;
    const n = values.length;
    const stepX = w / (n - 1);

    const buildCurvePath = (sign: -1 | 1, scale: number) => {
        ctx.beginPath();
        ctx.moveTo(0, baselineY);
        const y0 = baselineY - sign * values[0] * maxRise * scale;
        ctx.lineTo(0, y0);
        for (let i = 0; i < n - 1; i++) {
            const x0 = i * stepX;
            const yCurr = baselineY - sign * values[i] * maxRise * scale;
            const x1 = (i + 1) * stepX;
            const yNext = baselineY - sign * values[i + 1] * maxRise * scale;
            const midX = (x0 + x1) * 0.5;
            const midY = (yCurr + yNext) * 0.5;
            ctx.quadraticCurveTo(x0, yCurr, midX, midY);
        }
        const lastY = baselineY - sign * values[n - 1] * maxRise * scale;
        ctx.lineTo(w, lastY);
        ctx.lineTo(w, baselineY);
        ctx.closePath();
    };

    const buildStrokePath = (sign: -1 | 1, scale: number) => {
        ctx.beginPath();
        const y0 = baselineY - sign * values[0] * maxRise * scale;
        ctx.moveTo(0, y0);
        for (let i = 0; i < n - 1; i++) {
            const x0 = i * stepX;
            const yCurr = baselineY - sign * values[i] * maxRise * scale;
            const x1 = (i + 1) * stepX;
            const yNext = baselineY - sign * values[i + 1] * maxRise * scale;
            const midX = (x0 + x1) * 0.5;
            const midY = (yCurr + yNext) * 0.5;
            ctx.quadraticCurveTo(x0, yCurr, midX, midY);
        }
        ctx.lineTo(w, baselineY - sign * values[n - 1] * maxRise * scale);
    };

    // Soft, velvety album-themed light wave (no harsh jagged outline stroke behind fluted glass)
    ctx.save();
    ctx.filter = 'blur(5px)';
    const upGrad = ctx.createLinearGradient(0, baselineY - maxRise * TARGET_MAX_AMP, 0, baselineY);
    upGrad.addColorStop(0, boostRgbString(palette[4], 1.32, 0.22, 0.88 * visAlpha, isLight));
    upGrad.addColorStop(0.5, boostRgbString(palette[3], 1.38, 0.1, 0.64 * visAlpha, isLight));
    upGrad.addColorStop(1, boostRgbString(palette[2], 1.22, 0.0, 0.14 * visAlpha, isLight));

    buildCurvePath(1, 1);
    ctx.fillStyle = upGrad;
    ctx.fill();

    // Soft glowing inner crest ribbon (blurred, never sharp sawtooth spikes)
    buildStrokePath(1, 0.985);
    ctx.lineWidth = 3.0 + 4.0 * visAlpha;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = boostRgbString(palette[4], 1.36, 0.28, 0.52 * visAlpha, isLight);
    ctx.stroke();

    // Soft mirrored reflection below baseline
    const refGrad = ctx.createLinearGradient(
        0,
        baselineY,
        0,
        baselineY + maxRise * TARGET_MAX_AMP * reflectScale,
    );
    refGrad.addColorStop(0, boostRgbString(palette[3], 1.28, 0.06, 0.34 * visAlpha, isLight));
    refGrad.addColorStop(1, boostRgbString(palette[1], 1.12, 0.0, 0.0, isLight));

    buildCurvePath(-1, reflectScale);
    ctx.fillStyle = refGrad;
    ctx.fill();
    ctx.restore();
};

// GPU WebGL architectural fluted frosted glass (長虹毛玻璃屏風) shared across all fullscreen tabs:
// refracts BOTH the live Diffuse backdrop & behind-the-glass EQ curve, and reflects foreground UI light.
export const GlassBands = ({
    className,
    eqIntensity = 1,
    foregroundRef,
    hasForeground = false,
    isPlaying,
    motion,
    palette,
    showEq = true,
}: GlassBandsProps) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const isPlayingRef = useRef(isPlaying);
    isPlayingRef.current = isPlaying;

    const showEqRef = useRef(showEq);
    showEqRef.current = showEq;

    const eqIntensityRef = useRef(eqIntensity);
    eqIntensityRef.current = eqIntensity;

    const hasForegroundRef = useRef(hasForeground);
    hasForegroundRef.current = hasForeground;

    const motionRef = useRef(motion);
    motionRef.current = motion;

    const targetPaletteRef = useRef<Palette5>(palette);
    targetPaletteRef.current = palette;

    const fgRef = useRef(foregroundRef);
    fgRef.current = foregroundRef;

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return undefined;

        const gl = canvas.getContext('webgl', {
            alpha: true,
            antialias: false,
            depth: false,
            powerPreference: 'low-power',
            premultipliedAlpha: true,
            preserveDrawingBuffer: false,
            stencil: false,
        });
        if (!gl) return undefined;

        const compile = (type: number, src: string) => {
            const shader = gl.createShader(type);
            if (!shader) return null;
            gl.shaderSource(shader, src);
            gl.compileShader(shader);
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
                gl.deleteShader(shader);
                return null;
            }
            return shader;
        };

        const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
        const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
        if (!vs || !fs) return undefined;

        const program = gl.createProgram();
        if (!program) return undefined;
        gl.attachShader(program, vs);
        gl.attachShader(program, fs);
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            gl.deleteProgram(program);
            gl.deleteShader(vs);
            gl.deleteShader(fs);
            return undefined;
        }
        gl.useProgram(program);

        const quadBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
        gl.bufferData(
            gl.ARRAY_BUFFER,
            new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
            gl.STATIC_DRAW,
        );
        const posLoc = gl.getAttribLocation(program, 'aPos');
        gl.enableVertexAttribArray(posLoc);
        gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

        const createSeedTex = (unit: number) => {
            const tex = gl.createTexture();
            gl.activeTexture(unit);
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texImage2D(
                gl.TEXTURE_2D,
                0,
                gl.RGBA,
                1,
                1,
                0,
                gl.RGBA,
                gl.UNSIGNED_BYTE,
                new Uint8Array([0, 0, 0, 0]),
            );
            return tex;
        };

        const eqTex = createSeedTex(gl.TEXTURE0);
        const diffuseTex = createSeedTex(gl.TEXTURE1);
        const particlesTex = createSeedTex(gl.TEXTURE2);
        const frontTex = createSeedTex(gl.TEXTURE3);

        const uEqTex = gl.getUniformLocation(program, 'uEqTex');
        const uDiffuseTex = gl.getUniformLocation(program, 'uDiffuseTex');
        const uParticlesTex = gl.getUniformLocation(program, 'uParticlesTex');
        const uFrontTex = gl.getUniformLocation(program, 'uFrontTex');
        const uFrontRect = gl.getUniformLocation(program, 'uFrontRect');
        const uHasFront = gl.getUniformLocation(program, 'uHasFront');
        const uDiffuseRect = gl.getUniformLocation(program, 'uDiffuseRect');
        const uResolution = gl.getUniformLocation(program, 'uResolution');
        const uRibCount = gl.getUniformLocation(program, 'uRibCount');
        const uHasEq = gl.getUniformLocation(program, 'uHasEq');
        const uEqOpacity = gl.getUniformLocation(program, 'uEqOpacity');
        const uHasDiffuse = gl.getUniformLocation(program, 'uHasDiffuse');
        const uHasParticles = gl.getUniformLocation(program, 'uHasParticles');
        const uIsLight = gl.getUniformLocation(program, 'uIsLight');
        const uBaseTint = gl.getUniformLocation(program, 'uBaseTint');
        const uAccentTint = gl.getUniformLocation(program, 'uAccentTint');
        const uReflect = gl.getUniformLocation(program, 'uReflect');
        const uPointer = gl.getUniformLocation(program, 'uPointer');

        gl.uniform1i(uEqTex, 0);
        gl.uniform1i(uDiffuseTex, 1);
        gl.uniform1i(uParticlesTex, 2);
        gl.uniform1i(uFrontTex, 3);

        // Offscreen 2D canvas holding a downscaled, pre-blurred copy of the particles behind the glass
        const particlesSmall = document.createElement('canvas');
        const particlesSmallCtx = particlesSmall.getContext('2d');
        // Same for the front motes, blurred wider: their light lands on the glass surface as a halo
        const frontSmall = document.createElement('canvas');
        const frontSmallCtx = frontSmall.getContext('2d');
        let frontRect: [number, number, number, number] = [0, 0, 1, 1];

        // Downscale + blur a particle canvas into a small one. Cleared every frame: fading the previous
        // frame instead leaves 8-bit residue that never reaches zero and shows up as light trails.
        const blitSmoothed = (
            ctx: CanvasRenderingContext2D,
            src: HTMLCanvasElement,
            blurPx: number,
        ) => {
            const { height, width } = ctx.canvas;
            ctx.clearRect(0, 0, width, height);
            ctx.filter = `blur(${blurPx}px)`;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(src, 0, 0, width, height);
            ctx.filter = 'none';
        };

        // Offscreen 2D canvas for crisp spline EQ curve
        const eqCanvas = document.createElement('canvas');
        eqCanvas.width = 512;
        eqCanvas.height = 256;
        const eqCtx = eqCanvas.getContext('2d');

        // Smooth spectrum buffers (volume-independent AGC + damped pause residual ripples)
        const rawBands = new Float32Array(NUM_BANDS);
        const spatialBands = new Float32Array(NUM_BANDS);
        const smoothBands = new Float32Array(NUM_BANDS);
        const displayBands = new Float32Array(NUM_BANDS);

        const currentPalette: Palette5 = targetPaletteRef.current.map((c) => [...c]) as Palette5;

        let agcPeak = 0.25;
        let pauseElapsed = 0;
        let eqPresence = showEqRef.current ? eqIntensityRef.current : 0;
        let isLight = isLightThemeActive();
        let ribCount = 22;
        let pendingResize = false;
        let diffRect: [number, number, number, number] = [0.5, 0.0, 0.5, 1.0];
        let frameCount = 0;

        // Smoothed optical reflection state from foreground UI (active lyric line / playing row)
        let refX = 0.5;
        let refY = 0.5;
        let refSpan = 0.08;
        let refStrength = 0;
        let targetRefX = 0.5;
        let targetRefY = 0.5;
        let targetRefSpan = 0.08;
        let targetRefStrength = 0;

        // Subtle pointer grazing reflection across vertical glass cylinders
        let ptrX = 0.5;
        let ptrY = 0.5;
        let ptrStrength = 0;
        let targetPtrX = 0.5;
        let targetPtrY = 0.5;
        let targetPtrStrength = 0;

        const syncDiffuseRect = (diffCanvas: HTMLCanvasElement | null) => {
            if (!diffCanvas) return;
            const myRect = canvas.getBoundingClientRect();
            const dRect = diffCanvas.getBoundingClientRect();
            if (dRect.width < 1 || dRect.height < 1 || myRect.width < 1 || myRect.height < 1) {
                return;
            }
            diffRect = [
                (myRect.left - dRect.left) / dRect.width,
                (myRect.top - dRect.top) / dRect.height,
                myRect.width / dRect.width,
                myRect.height / dRect.height,
            ];
        };

        const syncForegroundReflectionTarget = () => {
            if (!hasForegroundRef.current) {
                targetRefStrength = 0;
                return;
            }
            const host = fgRef.current?.current;
            if (!host) {
                targetRefStrength = 0;
                return;
            }

            const panelRect = canvas.getBoundingClientRect();
            if (panelRect.width < 1 || panelRect.height < 1) return;

            // Find the brightest active foreground focal element (active lyric line or playing/hovered track)
            const focal = host.querySelector<HTMLElement>(
                '.lyrics-line-active, .lyrics-line-animating, .fs-lyric-line-module-lyric-line.active, [data-row-active="true"]',
            );

            if (focal) {
                const r = focal.getBoundingClientRect();
                const cy = (r.top + r.height * 0.5 - panelRect.top) / panelRect.height;
                const cx = (r.left + r.width * 0.5 - panelRect.left) / panelRect.width;
                if (cy >= -0.08 && cy <= 1.08 && r.height > 2) {
                    targetRefX = Math.max(0.18, Math.min(0.82, cx));
                    targetRefY = Math.max(0.05, Math.min(0.95, cy));
                    targetRefSpan = Math.max(
                        0.045,
                        Math.min(0.16, (r.height / panelRect.height) * 1.1),
                    );
                    targetRefStrength = 0.92;
                    return;
                }
            }

            // Fallback soft ambient foreground reflection when static content (unsynced lyrics / queue) is visible
            const hasContent = Boolean(
                host.querySelector(
                    '.fs-lyrics-module-scroll-container, .fs-full-screen-player-queue-module-queue-container',
                ),
            );
            if (hasContent) {
                targetRefX = 0.48;
                targetRefY = 0.46;
                targetRefSpan = 0.14;
                targetRefStrength = 0.42;
            } else {
                targetRefStrength = 0;
            }
        };

        const syncSize = () => {
            const cssW = Math.max(1, canvas.clientWidth);
            const cssH = Math.max(1, canvas.clientHeight);
            const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
            const w = Math.max(1, Math.round(cssW * dpr));
            const h = Math.max(1, Math.round(cssH * dpr));
            if (canvas.width !== w || canvas.height !== h) {
                canvas.width = w;
                canvas.height = h;
                gl.viewport(0, 0, w, h);
            }
            // -30% fewer flutes (~29px wide architectural cylinders, 14..34 ribs)
            ribCount = Math.max(14, Math.min(34, Math.round(cssW / 29)));
            syncDiffuseRect(getFullscreenDiffuseCanvas());
        };
        syncSize();

        const onPointerMove = (e: PointerEvent) => {
            const rect = canvas.getBoundingClientRect();
            if (
                e.clientX >= rect.left &&
                e.clientX <= rect.right &&
                e.clientY >= rect.top &&
                e.clientY <= rect.bottom &&
                rect.width > 1 &&
                rect.height > 1
            ) {
                targetPtrX = (e.clientX - rect.left) / rect.width;
                targetPtrY = (e.clientY - rect.top) / rect.height;
                targetPtrStrength = 1;
            } else {
                targetPtrStrength = 0;
            }
        };

        const onPointerLeaveWindow = () => {
            targetPtrStrength = 0;
        };

        window.addEventListener('pointermove', onPointerMove, { passive: true });
        document.addEventListener('pointerleave', onPointerLeaveWindow);

        const resizeObserver = new ResizeObserver(() => {
            pendingResize = true;
        });
        resizeObserver.observe(canvas);

        const themeObserver = new MutationObserver(() => {
            isLight = isLightThemeActive();
        });
        themeObserver.observe(document.documentElement, {
            attributeFilter: ['data-mantine-color-scheme', 'data-theme'],
            attributes: true,
        });

        let alive = true;
        let rafId = 0;
        let lastTime = 0;

        const stopLoop = () => {
            if (rafId) {
                cancelAnimationFrame(rafId);
                rafId = 0;
            }
            lastTime = 0;
        };

        const render = (now: number) => {
            rafId = 0;
            if (!alive || document.hidden) return;

            const dt = lastTime ? Math.min((now - lastTime) / 1000, 0.05) : 0.016;
            lastTime = now;

            if (pendingResize) {
                pendingResize = false;
                syncSize();
            }

            // Smooth ~0.9s palette morph on album changes
            const palLerp = 1 - Math.exp(-dt * 2.6);
            const targetPal = targetPaletteRef.current;
            for (let i = 0; i < 5; i++) {
                currentPalette[i][0] += (targetPal[i][0] - currentPalette[i][0]) * palLerp;
                currentPalette[i][1] += (targetPal[i][1] - currentPalette[i][1]) * palLerp;
                currentPalette[i][2] += (targetPal[i][2] - currentPalette[i][2]) * palLerp;
            }

            // Smooth cross-fade for behind-the-glass EQ presence & foreground readability dimming
            const eqTarget = showEqRef.current ? eqIntensityRef.current : 0;
            eqPresence += (eqTarget - eqPresence) * (1 - Math.exp(-dt * 4.8));
            if (Math.abs(eqTarget - eqPresence) < 0.002) eqPresence = eqTarget;

            // Update foreground optical reflection target every 5 frames (zero React state churn)
            if (frameCount % 5 === 0) {
                syncForegroundReflectionTarget();
            }
            const refLerp = 1 - Math.exp(-dt * 6.0);
            refX += (targetRefX - refX) * refLerp;
            refY += (targetRefY - refY) * refLerp;
            refSpan += (targetRefSpan - refSpan) * refLerp;
            refStrength += (targetRefStrength - refStrength) * (1 - Math.exp(-dt * 4.5));

            const ptrLerp = 1 - Math.exp(-dt * 7.5);
            ptrX += (targetPtrX - ptrX) * ptrLerp;
            ptrY += (targetPtrY - ptrY) * ptrLerp;
            ptrStrength += (targetPtrStrength - ptrStrength) * (1 - Math.exp(-dt * 4.2));

            // 1. Sample live FFT spectrum when EQ is visible or fading out
            let maxDisplay = 0;
            if (eqPresence > 0.002) {
                const activeMotion = motionRef.current;
                let framePeak = 0;
                if (
                    showEqRef.current &&
                    isPlayingRef.current &&
                    activeMotion &&
                    typeof activeMotion.getBars === 'function'
                ) {
                    const bars = activeMotion.getBars();
                    const barCount = bars?.length ?? 0;
                    if (barCount > 0) {
                        for (let i = 0; i < NUM_BANDS; i++) {
                            const pos = (i / (NUM_BANDS - 1)) * (barCount - 1);
                            const idx0 = Math.floor(pos);
                            const idx1 = Math.min(barCount - 1, idx0 + 1);
                            const frac = pos - idx0;
                            const v0 = Array.isArray(bars[idx0]?.value)
                                ? (bars[idx0].value[0] ?? 0)
                                : (bars[idx0]?.value ?? 0);
                            const v1 = Array.isArray(bars[idx1]?.value)
                                ? (bars[idx1].value[0] ?? 0)
                                : (bars[idx1]?.value ?? 0);
                            const v = Math.max(0, v0 + (v1 - v0) * frac);
                            rawBands[i] = v;
                            if (v > framePeak) framePeak = v;
                        }
                    }
                }

                // 2. Volume-independent 80% AGC normalization OR seamless residual ripple decay on pause
                const hasLiveSignal =
                    showEqRef.current && isPlayingRef.current && framePeak > 0.015;
                if (hasLiveSignal) {
                    pauseElapsed = 0;

                    const envRate = framePeak > agcPeak ? 8.5 : 1.15;
                    agcPeak += (framePeak - agcPeak) * (1 - Math.exp(-dt * envRate));
                    const denom = Math.max(agcPeak, 0.07);

                    for (let i = 0; i < NUM_BANDS; i++) {
                        const prev = rawBands[Math.max(0, i - 1)];
                        const curr = rawBands[i];
                        const next = rawBands[Math.min(NUM_BANDS - 1, i + 1)];
                        const smoothedRaw = prev * 0.18 + curr * 0.64 + next * 0.18;
                        const edgePos = i / (NUM_BANDS - 1);
                        const edgeTaper = Math.min(1, Math.min(edgePos, 1 - edgePos) * 14);
                        spatialBands[i] = Math.min(
                            TARGET_MAX_AMP,
                            (smoothedRaw / denom) * TARGET_MAX_AMP * (0.25 + 0.75 * edgeTaper),
                        );
                    }

                    const attack = 1 - Math.exp(-dt * 16.0);
                    const release = 1 - Math.exp(-dt * 6.2);
                    for (let i = 0; i < NUM_BANDS; i++) {
                        const target = spatialBands[i];
                        const rate = target > smoothBands[i] ? attack : release;
                        smoothBands[i] += (target - smoothBands[i]) * rate;
                        displayBands[i] = smoothBands[i];
                        if (displayBands[i] > maxDisplay) maxDisplay = displayBands[i];
                    }
                } else {
                    const prevPauseElapsed = pauseElapsed;
                    pauseElapsed += dt;
                    const decay = Math.exp(-dt * 1.9);
                    const rippleAmp =
                        0.08 *
                        (1 - Math.exp(-prevPauseElapsed * 4.0)) *
                        Math.exp(-pauseElapsed * 1.1);

                    for (let i = 0; i < NUM_BANDS; i++) {
                        const left = smoothBands[Math.max(0, i - 1)];
                        const mid = smoothBands[i];
                        const right = smoothBands[Math.min(NUM_BANDS - 1, i + 1)];
                        const diffused = (left * 0.1 + mid * 0.8 + right * 0.1) * decay;
                        spatialBands[i] = diffused < 0.0004 ? 0 : diffused;
                    }

                    for (let i = 0; i < NUM_BANDS; i++) {
                        smoothBands[i] = spatialBands[i];
                        const ripple = 1.0 + rippleAmp * Math.sin(pauseElapsed * 5.2 - i * 0.26);
                        const outVal = Math.max(0, smoothBands[i] * ripple);
                        displayBands[i] = outVal < 0.0004 ? 0 : outVal;
                        if (displayBands[i] > maxDisplay) maxDisplay = displayBands[i];
                    }
                    agcPeak += (0.25 - agcPeak) * (1 - Math.exp(-dt * 1.2));
                }
            }

            // 3. Draw EQ curve to offscreen canvas and upload as TEXTURE0
            const hasEq = Boolean(eqCtx && eqPresence > 0.002 && maxDisplay >= 0.0005);
            if (eqCtx && eqPresence > 0.002) {
                drawEqCurve(
                    eqCtx,
                    eqCanvas.width,
                    eqCanvas.height,
                    displayBands,
                    currentPalette,
                    isLight,
                    maxDisplay,
                );
                if (hasEq) {
                    gl.activeTexture(gl.TEXTURE0);
                    gl.bindTexture(gl.TEXTURE_2D, eqTex);
                    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, eqCanvas);
                }
            }

            // 4. Upload LIVE DiffuseFluidCanvas & fullscreen HD-2D particles/leaves behind the panel
            const diffuseCanvas = getFullscreenDiffuseCanvas();
            const hasDiffuse = Boolean(
                diffuseCanvas && diffuseCanvas.width > 0 && diffuseCanvas.height > 0,
            );
            const particlesCanvas = getFullscreenParticlesCanvas();
            const hasParticles = Boolean(
                particlesCanvas && particlesCanvas.width > 0 && particlesCanvas.height > 0,
            );
            if (frameCount % 20 === 0) {
                syncDiffuseRect(diffuseCanvas ?? particlesCanvas);
            }
            if (hasDiffuse && diffuseCanvas) {
                gl.activeTexture(gl.TEXTURE1);
                gl.bindTexture(gl.TEXTURE_2D, diffuseTex);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, diffuseCanvas);
            }
            if (hasParticles && particlesCanvas && particlesSmallCtx) {
                // Pre-blur at quarter size so the shader's flute streak blends smoothly (and uploads 16x less)
                const sw = Math.max(1, Math.round(particlesCanvas.width / 4));
                const sh = Math.max(1, Math.round(particlesCanvas.height / 4));
                if (particlesSmall.width !== sw || particlesSmall.height !== sh) {
                    particlesSmall.width = sw;
                    particlesSmall.height = sh;
                }
                blitSmoothed(particlesSmallCtx, particlesCanvas, 3);
                gl.activeTexture(gl.TEXTURE2);
                gl.bindTexture(gl.TEXTURE_2D, particlesTex);
                gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, particlesSmall);
                gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
            }
            const frontCanvas = getFrontParticlesCanvas();
            const hasFront = Boolean(
                frontCanvas && frontCanvas.width > 0 && frontCanvas.height > 0 && frontSmallCtx,
            );
            if (hasFront && frontCanvas && frontSmallCtx) {
                if (frameCount % 20 === 0) {
                    const myRect = canvas.getBoundingClientRect();
                    const fRect = frontCanvas.getBoundingClientRect();
                    if (fRect.width >= 1 && fRect.height >= 1) {
                        frontRect = [
                            (myRect.left - fRect.left) / fRect.width,
                            (myRect.top - fRect.top) / fRect.height,
                            myRect.width / fRect.width,
                            myRect.height / fRect.height,
                        ];
                    }
                }
                const fw = Math.max(1, Math.round(frontCanvas.width / 4));
                const fh = Math.max(1, Math.round(frontCanvas.height / 4));
                if (frontSmall.width !== fw || frontSmall.height !== fh) {
                    frontSmall.width = fw;
                    frontSmall.height = fh;
                }
                blitSmoothed(frontSmallCtx, frontCanvas, 6);
                gl.activeTexture(gl.TEXTURE3);
                gl.bindTexture(gl.TEXTURE_2D, frontTex);
                gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frontSmall);
                gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
            }
            frameCount++;

            // 5. Render architectural fluted frosted glass shader
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.uniform4f(uDiffuseRect, diffRect[0], diffRect[1], diffRect[2], diffRect[3]);
            gl.uniform2f(uResolution, canvas.width, canvas.height);
            gl.uniform1f(uRibCount, ribCount);
            gl.uniform1f(uHasEq, hasEq ? 1.0 : 0.0);
            gl.uniform1f(uEqOpacity, eqPresence);
            gl.uniform1f(uHasDiffuse, hasDiffuse ? 1.0 : 0.0);
            gl.uniform1f(uHasParticles, hasParticles ? 1.0 : 0.0);
            gl.uniform1f(uHasFront, hasFront ? 1.0 : 0.0);
            gl.uniform4f(uFrontRect, frontRect[0], frontRect[1], frontRect[2], frontRect[3]);
            gl.uniform1f(uIsLight, isLight ? 1.0 : 0.0);
            gl.uniform4f(uReflect, refX, refY, refSpan, refStrength);
            gl.uniform3f(uPointer, ptrX, ptrY, ptrStrength);
            gl.uniform3f(
                uAccentTint,
                currentPalette[4][0],
                currentPalette[4][1],
                currentPalette[4][2],
            );
            if (isLight) {
                gl.uniform3f(uBaseTint, 0.94, 0.92, 0.89);
            } else {
                gl.uniform3f(uBaseTint, 0.085, 0.08, 0.075);
            }
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

            if (alive && !document.hidden) {
                rafId = requestAnimationFrame(render);
            }
        };

        const ensureRunning = () => {
            if (!alive || document.hidden || rafId) return;
            lastTime = 0;
            rafId = requestAnimationFrame(render);
        };

        const onVisibilityChange = () => {
            if (document.hidden) {
                stopLoop();
            } else {
                ensureRunning();
            }
        };
        document.addEventListener('visibilitychange', onVisibilityChange);

        ensureRunning();

        return () => {
            alive = false;
            stopLoop();
            window.removeEventListener('pointermove', onPointerMove);
            document.removeEventListener('pointerleave', onPointerLeaveWindow);
            document.removeEventListener('visibilitychange', onVisibilityChange);
            resizeObserver.disconnect();
            themeObserver.disconnect();
            gl.deleteTexture(eqTex);
            gl.deleteTexture(diffuseTex);
            gl.deleteTexture(particlesTex);
            gl.deleteTexture(frontTex);
            gl.deleteBuffer(quadBuf);
            gl.deleteProgram(program);
            gl.deleteShader(vs);
            gl.deleteShader(fs);
        };
    }, []);

    return (
        <canvas
            aria-hidden
            className={className ? `${styles.glassBands} ${className}` : styles.glassBands}
            ref={canvasRef}
        />
    );
};
