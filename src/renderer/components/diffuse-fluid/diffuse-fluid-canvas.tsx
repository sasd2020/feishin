import clsx from 'clsx';
import { memo, useEffect, useRef } from 'react';

import styles from './diffuse-fluid-canvas.module.css';

import { createFramePacer } from '/@/renderer/lib/frame-pacer';
import { useFullScreenPlayerStore } from '/@/renderer/store';

export type Palette5 = [RGB, RGB, RGB, RGB, RGB];

interface DiffuseFluidCanvasProps {
    className?: string;
    imageUrl?: null | string;
    variant: 'banner' | 'glass' | 'vessel';
}

type RGB = [number, number, number];

const DEFAULT_DARK_PALETTE: Palette5 = [
    [0.09, 0.085, 0.08],
    [0.36, 0.27, 0.19],
    [0.24, 0.31, 0.25],
    [0.45, 0.34, 0.23],
    [0.56, 0.48, 0.38],
];

const DEFAULT_LIGHT_PALETTE: Palette5 = [
    [0.86, 0.83, 0.78],
    [0.72, 0.62, 0.51],
    [0.64, 0.7, 0.62],
    [0.79, 0.71, 0.61],
    [0.9, 0.86, 0.8],
];

const paletteCache = new Map<string, Palette5>();

let fullscreenDiffuseCanvas: HTMLCanvasElement | null = null;

export const getFullscreenDiffuseCanvas = (): HTMLCanvasElement | null => fullscreenDiffuseCanvas;

// The full-screen player and the player bar draw two windows onto one shared field,
// so they share a clock and a palette and stay seamless when the full-screen player opens or closes.
const playerField = {
    lastFrame: -1,
    palette: DEFAULT_DARK_PALETTE.map((c) => [...c]) as Palette5,
    time: 9.0,
};

// The fluid drifts slowly, so 30fps looks the same as 60. Player canvases share one pacer so they
// render on the same frames and stay seamless.
const DIFFUSE_FPS = 30;
const playerPacer = createFramePacer(DIFFUSE_FPS);

const rgbToHsl = (r: number, g: number, b: number): [number, number, number] => {
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h = 0;
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
    return [h, s, l];
};

const hslToRgb = (h: number, s: number, l: number): RGB => {
    if (s === 0) return [l, l, l];
    const hue2rgb = (p: number, q: number, tIn: number) => {
        let t = tIn;
        if (t < 0) t += 1;
        if (t > 1) t -= 1;
        if (t < 1 / 6) return p + (q - p) * 6 * t;
        if (t < 1 / 2) return q;
        if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
        return p;
    };
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    return [hue2rgb(p, q, h + 1 / 3), hue2rgb(p, q, h), hue2rgb(p, q, h - 1 / 3)];
};

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

const colorDistSq = (a: RGB, b: RGB) => {
    const dr = a[0] - b[0];
    const dg = a[1] - b[1];
    const db = a[2] - b[2];
    return dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11;
};

// Wabi-Sabi / Japanese mineral pigment (iwa-enogu) tuning: preserve authentic album hue while preventing off-white tint amplification
const tuneColor = (
    rgb: RGB,
    satScale: number,
    maxSat: number,
    minL: number,
    maxL: number,
    isLight: boolean,
): RGB => {
    const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
    // True perceptual chroma prevents near-white/near-black pixels (e.g. off-white walls) from turning into garish yellow/olive
    const chroma = Math.max(rgb[0], rgb[1], rgb[2]) - Math.min(rgb[0], rgb[1], rgb[2]);
    const effectiveS = Math.min(s, chroma * 2.0);
    const nextS = Math.min(maxSat, clamp01(effectiveS * satScale));
    const nextL = Math.max(minL, Math.min(maxL, l * 0.72 + (minL + maxL) * 0.14));
    const tuned = hslToRgb(h, nextS, nextL);
    const neutral: RGB = isLight ? [0.92, 0.9, 0.87] : [0.09, 0.085, 0.08];
    const mixAmt = isLight ? 0.16 : 0.14;
    return [
        tuned[0] * (1 - mixAmt) + neutral[0] * mixAmt,
        tuned[1] * (1 - mixAmt) + neutral[1] * mixAmt,
        tuned[2] * (1 - mixAmt) + neutral[2] * mixAmt,
    ];
};

export const extractAlbumPalette = (url: string, isLight: boolean): Promise<Palette5> => {
    const cacheKey = `${isLight ? 'L' : 'D'}:${url}`;
    const cached = paletteCache.get(cacheKey);
    if (cached) return Promise.resolve(cached);

    return new Promise((resolve) => {
        const img = new Image();
        const isSameOrigin =
            url.startsWith('/') || url.startsWith('./') || url.startsWith(window.location.origin);
        if (!isSameOrigin) {
            img.crossOrigin = 'anonymous';
        }
        img.decoding = 'async';

        const fallback = () => resolve(isLight ? DEFAULT_LIGHT_PALETTE : DEFAULT_DARK_PALETTE);

        img.onload = () => {
            try {
                const size = 24;
                const canvas = document.createElement('canvas');
                canvas.width = size;
                canvas.height = size;
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                if (!ctx) {
                    fallback();
                    return;
                }

                ctx.drawImage(img, 0, 0, size, size);
                const data = ctx.getImageData(0, 0, size, size).data;

                // Quantize into 16x16x16 RGB buckets so only true dominant area colors are selected (never stray 1-pixel outliers)
                interface ColorBucket {
                    b: number;
                    chroma: number;
                    count: number;
                    g: number;
                    r: number;
                }
                const buckets = new Map<number, ColorBucket>();
                let sampleCount = 0;
                let totalChroma = 0;

                for (let i = 0; i < data.length; i += 4) {
                    if (data[i + 3] < 180) continue;
                    const r = data[i] / 255;
                    const g = data[i + 1] / 255;
                    const b = data[i + 2] / 255;
                    const maxC = Math.max(r, g, b);
                    const minC = Math.min(r, g, b);
                    const lum = (maxC + minC) * 0.5;
                    if (lum < 0.04 || lum > 0.96) continue;

                    const chroma = maxC - minC;
                    sampleCount++;
                    totalChroma += chroma;

                    const key =
                        ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
                    const existing = buckets.get(key);
                    if (existing) {
                        existing.r += r;
                        existing.g += g;
                        existing.b += b;
                        existing.chroma += chroma;
                        existing.count++;
                    } else {
                        buckets.set(key, { b, chroma, count: 1, g, r });
                    }
                }

                if (sampleCount < 8) {
                    fallback();
                    return;
                }

                const avgChroma = totalChroma / sampleCount;
                const minAreaCount = Math.max(3, Math.floor(sampleCount * 0.015));

                const clusters = Array.from(buckets.values()).map((bucket) => {
                    const rgb: RGB = [
                        bucket.r / bucket.count,
                        bucket.g / bucket.count,
                        bucket.b / bucket.count,
                    ];
                    const chroma = bucket.chroma / bucket.count;
                    return {
                        chroma,
                        count: bucket.count,
                        rgb,
                        // Weight by real area * perceptual chroma so dominant cover hues win over neutral walls & tiny specks
                        weight: bucket.count * (0.12 + chroma * 3.2),
                    };
                });

                const significant = clusters.filter((c) => c.count >= minAreaCount);
                const pool = significant.length >= 3 ? significant : clusters;
                // Pale tints (icy blue, misty green) still count as color; only true greys are dropped
                const chromaticPool = pool.filter((c) => c.chroma >= 0.05);
                const candidates = chromaticPool.length > 0 ? chromaticPool : pool;

                // Group by hue family (12 x 30deg) and weight families by covered area, so the hue
                // that fills most of the cover leads even when a smaller area is more saturated
                const hueFamily = (rgb: RGB) =>
                    Math.floor(rgbToHsl(rgb[0], rgb[1], rgb[2])[0] * 12) % 12;
                const familyWeight = new Array<number>(12).fill(0);
                for (const c of candidates) {
                    familyWeight[hueFamily(c.rgb)] += c.count * (0.3 + c.chroma * 2);
                }
                const ranked = [...candidates].sort(
                    (a, b) =>
                        familyWeight[hueFamily(b.rgb)] * b.weight -
                        familyWeight[hueFamily(a.rgb)] * a.weight,
                );

                // Main hue family (plus its neighbours) fills the palette; any other hue gets one accent slot
                const domFamily = familyWeight.indexOf(Math.max(...familyWeight));
                const isDominant = (rgb: RGB) => {
                    const d = Math.abs(hueFamily(rgb) - domFamily);
                    return Math.min(d, 12 - d) <= 1;
                };
                const luma = (c: RGB) => c[0] * 0.299 + c[1] * 0.587 + c[2] * 0.114;

                const picked: RGB[] = [];
                let accent: null | RGB = null;
                for (const candidate of ranked) {
                    if (picked.length >= 4 && accent) break;
                    const isDistinct = [...picked, ...(accent ? [accent] : [])].every(
                        (existing) => colorDistSq(candidate.rgb, existing) >= 0.014,
                    );
                    if (!isDistinct) continue;
                    if (isDominant(candidate.rgb)) {
                        if (picked.length < 4) picked.push(candidate.rgb);
                    } else if (!accent) {
                        accent = candidate.rgb;
                    }
                }

                // Fill remaining slots with tonal steps of the main hue rather than stray off-hue specks
                if (picked.length === 0) {
                    picked.push(ranked[0].rgb);
                }
                const baseCount = picked.length;
                const fillTo = accent ? 4 : 5;
                while (picked.length < fillTo) {
                    const src = picked[picked.length % baseCount];
                    const [h, s, l] = rgbToHsl(src[0], src[1], src[2]);
                    const shift = picked.length % 2 === 0 ? 0.12 : -0.14;
                    picked.push(hslToRgb(h, clamp01(s * 0.92), clamp01(l + shift)));
                }

                // Sort by luminance so slot 0 is the grounded anchor and slot 4 is the luminous mist;
                // the accent sits in the middle so it tints the flow without becoming the base
                picked.sort((a, b) => luma(a) - luma(b));
                if (accent) picked.splice(2, 0, accent);

                let palette: Palette5;

                if (avgChroma < 0.05) {
                    // Monochrome / B&W cover: quiet warm-oak & cool-ash sumi variance
                    palette = isLight
                        ? [
                              tuneColor(picked[0], 0.7, 0.16, 0.62, 0.74, true),
                              [0.76, 0.73, 0.68],
                              [0.69, 0.71, 0.72],
                              tuneColor(picked[3], 0.7, 0.16, 0.72, 0.82, true),
                              [0.86, 0.83, 0.78],
                          ]
                        : [
                              tuneColor(picked[0], 0.7, 0.16, 0.08, 0.14, false),
                              [0.24, 0.22, 0.19],
                              [0.19, 0.21, 0.22],
                              tuneColor(picked[3], 0.7, 0.16, 0.2, 0.3, false),
                              [0.36, 0.33, 0.29],
                          ];
                } else if (isLight) {
                    palette = [
                        tuneColor(picked[0], 0.74, 0.44, 0.5, 0.64, true),
                        tuneColor(picked[1], 0.82, 0.52, 0.57, 0.71, true),
                        tuneColor(picked[2], 0.86, 0.58, 0.63, 0.76, true),
                        tuneColor(picked[3], 0.8, 0.5, 0.7, 0.82, true),
                        tuneColor(picked[4], 0.72, 0.42, 0.77, 0.87, true),
                    ];
                } else {
                    palette = [
                        tuneColor(picked[0], 0.72, 0.42, 0.07, 0.14, false),
                        tuneColor(picked[1], 0.84, 0.56, 0.16, 0.27, false),
                        tuneColor(picked[2], 0.9, 0.66, 0.24, 0.38, false),
                        tuneColor(picked[3], 0.86, 0.62, 0.32, 0.47, false),
                        tuneColor(picked[4], 0.76, 0.52, 0.42, 0.56, false),
                    ];
                }

                if (paletteCache.size >= 80) {
                    const oldest = paletteCache.keys().next().value;
                    if (oldest) paletteCache.delete(oldest);
                }
                paletteCache.set(cacheKey, palette);
                resolve(palette);
            } catch {
                fallback();
            }
        };

        img.onerror = fallback;
        img.src = url;
    });
};

const VERT_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
    vUv = aPos * 0.5 + 0.5;
    gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

// Diffuse-inspired slow liquid domain-warped 5-color aurora shader
const FRAG_SRC = `
precision mediump float;
varying vec2 vUv;

uniform float uTime;
uniform float uAspect;
uniform float uLight;  // 0.0 = dark theme, 1.0 = light theme
uniform vec4 uView;    // canvas uv -> field uv: xy offset, zw scale (player canvases share one window-sized field)
uniform vec3 uC0;
uniform vec3 uC1;
uniform vec3 uC2;
uniform vec3 uC3;
uniform vec3 uC4;

float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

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

float fbm(vec2 p) {
    float v = 0.0;
    float amp = 0.52;
    mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
    for (int i = 0; i < 3; i++) {
        v += amp * vnoise(p);
        p = rot * p * 1.92 + vec2(1.7, 9.2);
        amp *= 0.5;
    }
    return v;
}

void main() {
    vec2 uv = uView.xy + vUv * uView.zw;
    vec2 p = (uv - 0.5) * vec2(uAspect, 1.0);

    // Serene, unhurried slow liquid flow (-20% calmer drift)
    float t = uTime * 0.19;

    // Gentle global rotation drift (suppressed inside the vertical waterfall cascade so flow stays downward)
    float rotA = sin(t * 0.22) * 0.28;
    float cs = cos(rotA);
    float sn = sin(rotA);
    vec2 pr = mat2(cs, -sn, sn, cs) * p;

    // Two-stage curl-like domain warp creates unmistakable oil-in-water billows
    vec2 q = vec2(
        fbm(pr * 1.45 + vec2(t * 0.52, -t * 0.38)),
        fbm(pr * 1.45 + vec2(-t * 0.41 + 3.4, t * 0.48 + 1.9))
    );

    vec2 r = vec2(
        fbm(pr * 1.85 + 2.15 * (q - 0.5) + vec2(1.7 + t * 0.44, 4.2 - t * 0.34)),
        fbm(pr * 1.85 + 2.15 * (q - 0.5) + vec2(6.3 - t * 0.36, 2.8 + t * 0.46))
    );

    // Rotational fluid swirl driven by domain warp field (+25% wave amplitude)
    float swirl = (r.x - r.y) * 3.0;
    float sc = cos(swirl);
    float ss = sin(swirl);
    vec2 wp = pr + mat2(sc, -ss, ss, sc) * (r - 0.5) * 1.12 + (q - 0.5) * 0.58;

    // 4 distinct orbiting chromatic ink clouds gliding across the viewport
    float spreadX = uAspect * 0.44;
    float spreadY = 0.38;
    vec2 o1 = vec2(cos(t * 0.62) * spreadX, sin(t * 0.48) * spreadY);
    vec2 o2 = vec2(sin(t * 0.51 + 2.1) * spreadX, cos(t * 0.58 + 1.3) * spreadY * 1.05);
    vec2 o3 = vec2(cos(t * 0.43 + 4.0) * spreadX, sin(t * 0.67 + 2.7) * spreadY * 0.95);
    vec2 o4 = vec2(sin(t * 0.56 + 5.2) * spreadX * 0.85, cos(t * 0.42 + 4.4) * spreadY * 1.1);

    float w1 = exp(-dot(wp - o1, wp - o1) * 2.25);
    float w2 = exp(-dot(wp - o2, wp - o2) * 2.45);
    float w3 = exp(-dot(wp - o3, wp - o3) * 2.05);
    float w4 = exp(-dot(wp - o4, wp - o4) * 2.65);

    // Expressive marbled chromatic silk waves moving diagonally through the warped liquid (+25% definition)
    float ribbon1 = 0.5 + 0.5 * sin(wp.x * 2.9 + wp.y * 2.0 + r.x * 6.4 - t * 0.98);
    float ribbon2 = 0.5 + 0.5 * cos(wp.x * 2.3 - wp.y * 2.6 + q.y * 5.8 + t * 0.82);
    float silk = smoothstep(0.18, 0.82, ribbon1 * 0.58 + ribbon2 * 0.42);

    vec3 col = uC0;
    col = mix(col, uC1, smoothstep(0.10, 0.82, w1 * 1.28 + ribbon1 * 0.44));
    col = mix(col, uC2, smoothstep(0.12, 0.80, w2 * 1.32 + ribbon2 * 0.46));
    col = mix(col, uC3, smoothstep(0.14, 0.82, w3 * 1.24 + silk * 0.52));
    col = mix(col, uC4, smoothstep(0.24, 0.88, w4 * 1.22 + silk * ribbon1 * 0.56) * 0.88);

    // Wave trough/crest sculpting so liquid billows read unmistakably across the glass
    col *= mix(0.82, 1.14, silk);
    float crest = smoothstep(0.56, 0.94, silk * (0.48 + w2 * 0.46 + w4 * 0.58));
    col += mix(uC4, vec3(0.95, 0.91, 0.86), 0.12) * crest * (uLight > 0.5 ? 0.12 : 0.16);

    float alpha;
    // Liquid glass, calmer on the right side
    float rightCalm = smoothstep(0.35, 0.85, uv.x);
    float streamEnergy = clamp((w1 + w2 + w3 + w4) * 0.42 + silk * 0.40 + crest * 0.34, 0.0, 1.0);
    vec3 luma = vec3(dot(col, vec3(0.299, 0.587, 0.114)));
    if (uLight < 0.5) {
        col = mix(luma, col, 1.08) * mix(1.06, 0.78, rightCalm);
        alpha = mix(0.12, 0.47, streamEnergy) * mix(1.0, 0.76, rightCalm);
    } else {
        col = mix(luma, col, 1.08);
        alpha = mix(0.10, 0.37, streamEnergy) * mix(1.0, 0.78, rightCalm);
    }

    // Subtle micro-dither eliminates 8-bit gradient banding
    col += (hash21(gl_FragCoord.xy + fract(uTime)) - 0.5) / 220.0;
    col = clamp(col, 0.0, 1.0);

    gl_FragColor = vec4(col * alpha, alpha);
}
`;

const isLightThemeActive = (): boolean => {
    const scheme = document.documentElement.getAttribute('data-mantine-color-scheme');
    return scheme === 'light';
};

export const DiffuseFluidCanvas = memo(
    ({ className, imageUrl, variant }: DiffuseFluidCanvasProps) => {
        const canvasRef = useRef<HTMLCanvasElement | null>(null);
        const targetPaletteRef = useRef<Palette5>(
            isLightThemeActive() ? DEFAULT_LIGHT_PALETTE : DEFAULT_DARK_PALETTE,
        );
        const isLightRef = useRef<boolean>(isLightThemeActive());

        // Extract 5-color palette whenever album image or theme color-scheme changes
        useEffect(() => {
            let cancelled = false;

            const refreshPalette = () => {
                const light = isLightThemeActive();
                isLightRef.current = light;
                if (!imageUrl) {
                    targetPaletteRef.current = light ? DEFAULT_LIGHT_PALETTE : DEFAULT_DARK_PALETTE;
                    return;
                }
                void extractAlbumPalette(imageUrl, light).then((palette) => {
                    if (!cancelled) {
                        targetPaletteRef.current = palette;
                    }
                });
            };

            refreshPalette();

            const themeObserver = new MutationObserver(refreshPalette);
            themeObserver.observe(document.documentElement, {
                attributeFilter: ['data-mantine-color-scheme', 'data-theme'],
                attributes: true,
            });

            return () => {
                cancelled = true;
                themeObserver.disconnect();
            };
        }, [imageUrl]);

        useEffect(() => {
            const canvas = canvasRef.current;
            if (!canvas) return;

            const gl = canvas.getContext('webgl', {
                alpha: true,
                antialias: false,
                depth: false,
                powerPreference: 'low-power',
                premultipliedAlpha: true,
                preserveDrawingBuffer: variant === 'glass',
                stencil: false,
            });
            if (!gl) return;

            if (variant === 'glass') {
                fullscreenDiffuseCanvas = canvas;
            }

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
            if (!vs || !fs) return;

            const program = gl.createProgram();
            if (!program) return;
            gl.attachShader(program, vs);
            gl.attachShader(program, fs);
            gl.linkProgram(program);
            if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
                gl.deleteProgram(program);
                return;
            }
            gl.useProgram(program);

            const quadBuf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
            gl.bufferData(
                gl.ARRAY_BUFFER,
                new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
                gl.STATIC_DRAW,
            );
            const aPos = gl.getAttribLocation(program, 'aPos');
            gl.enableVertexAttribArray(aPos);
            gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

            const uTime = gl.getUniformLocation(program, 'uTime');
            const uAspect = gl.getUniformLocation(program, 'uAspect');
            const uLight = gl.getUniformLocation(program, 'uLight');
            const uView = gl.getUniformLocation(program, 'uView');
            const uColors = [
                gl.getUniformLocation(program, 'uC0'),
                gl.getUniformLocation(program, 'uC1'),
                gl.getUniformLocation(program, 'uC2'),
                gl.getUniformLocation(program, 'uC3'),
                gl.getUniformLocation(program, 'uC4'),
            ];

            // Soft fluid gradients need only a lightweight internal buffer (GPU bilinear upscales silk-smoothly)
            const isPlayer = variant !== 'banner';
            const pace = isPlayer ? playerPacer : createFramePacer(DIFFUSE_FPS);
            let aspect = isPlayer ? 1.6 : 3.2;
            const view = [0, 0, 1, 1];
            // Player canvases map their own box into a window-sized field
            const syncView = () => {
                if (!isPlayer) return;
                const rect = canvas.getBoundingClientRect();
                const winW = Math.max(1, window.innerWidth);
                const winH = Math.max(1, window.innerHeight);
                aspect = winW / winH;
                view[0] = rect.left / winW;
                view[1] = (winH - rect.bottom) / winH;
                view[2] = rect.width / winW;
                view[3] = rect.height / winH;
            };
            const syncSize = () => {
                const rect = canvas.getBoundingClientRect();
                const w = Math.max(1, rect.width);
                const h = Math.max(1, rect.height);
                const canvasAspect = Math.max(
                    0.5,
                    Math.min(variant === 'vessel' ? 24.0 : 5.0, w / h),
                );
                if (!isPlayer) aspect = canvasAspect;
                const targetW = variant === 'vessel' ? 384 : 320;
                const targetH =
                    variant === 'vessel' ? 48 : Math.max(144, Math.round(targetW / canvasAspect));
                if (canvas.width !== targetW || canvas.height !== targetH) {
                    canvas.width = targetW;
                    canvas.height = targetH;
                    gl.viewport(0, 0, targetW, targetH);
                }
            };
            syncSize();

            let pendingResize = false;
            const resizeObserver = new ResizeObserver(() => {
                pendingResize = true;
            });
            resizeObserver.observe(canvas);

            const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
            const currentPalette: Palette5 = isPlayer
                ? playerField.palette
                : (targetPaletteRef.current.map((c) => [...c]) as Palette5);

            let alive = true;
            let rafId = 0;
            let lastTime = 0;
            let simTime = variant === 'banner' ? 3.5 : 9.0;
            let isVisible = true;
            const initFs = useFullScreenPlayerStore.getState();
            let isCoveredByFullscreen =
                variant === 'banner' && (initFs.expanded || initFs.visualizerExpanded);

            const shouldRun = () =>
                alive && !document.hidden && isVisible && !isCoveredByFullscreen;

            const stopLoop = () => {
                if (rafId) {
                    cancelAnimationFrame(rafId);
                    rafId = 0;
                }
                lastTime = 0;
            };

            const render = (now: number) => {
                rafId = 0;
                if (!shouldRun()) {
                    lastTime = 0;
                    return;
                }
                if (!pace(now)) {
                    rafId = requestAnimationFrame(render);
                    return;
                }

                if (pendingResize) {
                    pendingResize = false;
                    syncSize();
                }

                // Shared player field advances once per frame on its own clock, no matter how many
                // canvases draw it
                const clockLast = isPlayer ? playerField.lastFrame : lastTime;
                const dt = clockLast > 0 ? Math.min((now - clockLast) / 1000, 0.06) : 0.016;
                lastTime = now;
                const advance = !isPlayer || playerField.lastFrame !== now;
                if (isPlayer) playerField.lastFrame = now;
                if (advance) {
                    if (!reduceMotion) {
                        if (isPlayer) playerField.time += dt;
                        else simTime += dt;
                    }

                    // Smooth ~1.2s organic color morph between album palettes
                    const lerpRate = 1 - Math.exp(-dt * 2.2);
                    const target = targetPaletteRef.current;
                    for (let i = 0; i < 5; i++) {
                        currentPalette[i][0] += (target[i][0] - currentPalette[i][0]) * lerpRate;
                        currentPalette[i][1] += (target[i][1] - currentPalette[i][1]) * lerpRate;
                        currentPalette[i][2] += (target[i][2] - currentPalette[i][2]) * lerpRate;
                    }
                }
                syncView();

                gl.clearColor(0, 0, 0, 0);
                gl.clear(gl.COLOR_BUFFER_BIT);
                gl.uniform1f(uTime, isPlayer ? playerField.time : simTime);
                gl.uniform1f(uAspect, aspect);
                gl.uniform1f(uLight, isLightRef.current ? 1.0 : 0.0);
                gl.uniform4f(uView, view[0], view[1], view[2], view[3]);
                for (let i = 0; i < 5; i++) {
                    gl.uniform3f(
                        uColors[i],
                        currentPalette[i][0],
                        currentPalette[i][1],
                        currentPalette[i][2],
                    );
                }
                gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

                if (!reduceMotion && shouldRun()) {
                    rafId = requestAnimationFrame(render);
                }
            };

            const ensureRunning = () => {
                if (!shouldRun() || rafId) return;
                lastTime = 0;
                rafId = requestAnimationFrame(render);
            };

            const intersectionObserver = new IntersectionObserver(
                (entries) => {
                    isVisible = entries[0]?.isIntersecting ?? true;
                    if (isVisible) {
                        ensureRunning();
                    } else {
                        stopLoop();
                    }
                },
                { threshold: 0.01 },
            );
            intersectionObserver.observe(canvas);

            const onVisibilityChange = () => {
                if (document.hidden) {
                    stopLoop();
                } else {
                    ensureRunning();
                }
            };
            document.addEventListener('visibilitychange', onVisibilityChange);

            const unsubFs =
                variant === 'banner'
                    ? useFullScreenPlayerStore.subscribe((state) => {
                          const covered = state.expanded || state.visualizerExpanded;
                          if (covered !== isCoveredByFullscreen) {
                              isCoveredByFullscreen = covered;
                              if (covered) {
                                  stopLoop();
                              } else {
                                  ensureRunning();
                              }
                          }
                      })
                    : null;

            ensureRunning();

            return () => {
                alive = false;
                if (variant === 'glass' && fullscreenDiffuseCanvas === canvas) {
                    fullscreenDiffuseCanvas = null;
                }
                stopLoop();
                document.removeEventListener('visibilitychange', onVisibilityChange);
                unsubFs?.();
                resizeObserver.disconnect();
                intersectionObserver.disconnect();
                gl.deleteBuffer(quadBuf);
                gl.deleteProgram(program);
                gl.deleteShader(vs);
                gl.deleteShader(fs);
            };
        }, [variant]);

        return (
            <canvas
                aria-hidden="true"
                className={clsx(styles.canvas, styles[variant], className)}
                ref={canvasRef}
            />
        );
    },
);

DiffuseFluidCanvas.displayName = 'DiffuseFluidCanvas';
