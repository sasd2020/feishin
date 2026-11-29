import { useEffect, useRef, useState } from 'react';

import styles from './japandi-pond-backdrop.module.css';

import japandiKoiKohakuImg from '/@/renderer/assets/japandi-koi-kohaku.webp';
import japandiKoiSumiImg from '/@/renderer/assets/japandi-koi-sumi.webp';
import japandiPavilionImg from '/@/renderer/assets/japandi-pavilion.webp';
import japandiPondMaskImg from '/@/renderer/assets/japandi-pond-mask.webp';
import { createFramePacer } from '/@/renderer/lib/frame-pacer';
import { useFullScreenPlayerStore } from '/@/renderer/store';

type JapandiMode = 'dark' | 'light' | null;

interface KoiConfig {
    baseY: number;
    cycleSec: number;
    driftY: number;
    length: number;
    maxX: number;
    minX: number;
    phase: number;
    spriteKey: 'kohaku' | 'sumi';
}

interface KoiState {
    dir: -1 | 1;
    fade: number;
    pitch: number;
    x: number;
    y: number;
}

interface RippleSlot {
    age: number;
    strength: number;
    x: number;
    y: number;
}

interface StageBox {
    height: number;
    left: number;
    top: number;
    width: number;
}

const POND_VS_SRC = `
attribute vec2 aPos;
attribute vec2 aUv;
varying vec2 vUv;
void main() {
    vUv = aUv;
    gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

// Positive sumi-e tonemapping + sparkling specular WebGL pond water + subtle HD-2D light shaft.
const POND_FS_SRC = `
precision highp float;

varying vec2 vUv;

uniform sampler2D uImage;
uniform sampler2D uMask;
uniform float uTime;
uniform float uIsDark;
uniform vec3 uKoi1;
uniform vec3 uKoi2;
uniform vec4 uRipple0;
uniform vec4 uRipple1;
uniform vec4 uRipple2;
uniform vec4 uRipple3;

float waterHeight(vec2 uv, float t) {
    vec2 p = vec2(uv.x * 16.0, uv.y * 68.0);
    float h = 0.0;
    h += sin(p.y * 1.15 - t * 1.35 + sin(p.x * 0.65 + t * 0.45) * 1.6) * 0.44;
    h += cos(p.y * 1.95 + p.x * 1.35 + t * 0.95) * 0.28;
    h += sin(p.y * 3.15 - p.x * 2.15 + t * 1.55) * 0.17;
    h += cos(p.y * 4.85 + p.x * 0.85 - t * 1.85) * 0.11;
    return h;
}

vec3 ringWaveAndCrest(vec2 uv, vec4 rip) {
    if (rip.w <= 0.001 || rip.z > 4.6) return vec3(0.0);
    float progress = rip.z / 4.6;
    vec2 diff = (uv - rip.xy) * vec2(1.0, 2.8);
    float dist = length(diff);
    float radius = 0.014 + (1.0 - pow(1.0 - progress, 2.1)) * 0.22;
    float band = exp(-pow((dist - radius) * 38.0, 2.0));
    float env = sin(progress * 3.14159) * (1.0 - progress * 0.42) * rip.w;
    float wave = sin((dist - radius) * 135.0) * band * env;
    float crest = smoothstep(0.15, 0.95, wave) * env;
    vec2 dir = dist > 0.0001 ? diff / dist : vec2(0.0);
    return vec3(dir * wave * 0.0042, crest);
}

vec3 koiWake(vec2 uv, vec3 koi, float t) {
    if (koi.z <= 0.01) return vec3(0.0);
    vec2 diff = (uv - koi.xy) * vec2(1.0, 2.65);
    float dist = length(diff);
    float ring = sin(dist * 92.0 - t * 3.1) * exp(-dist * 17.5) * koi.z;
    float crest = smoothstep(0.22, 0.9, ring) * exp(-dist * 14.0) * koi.z;
    vec2 dir = dist > 0.0001 ? diff / dist : vec2(0.0);
    return vec3(dir * ring * 0.0026, crest * 0.65);
}

float paperGrain(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453) - 0.5;
}

void main() {
    float mask = texture2D(uMask, vUv).r;

    float h0 = waterHeight(vUv, uTime);
    float hx = waterHeight(vUv + vec2(0.0032, 0.0), uTime);
    float hy = waterHeight(vUv + vec2(0.0, 0.0016), uTime);
    vec2 grad = vec2(h0 - hx, h0 - hy);

    vec3 r0 = ringWaveAndCrest(vUv, uRipple0);
    vec3 r1 = ringWaveAndCrest(vUv, uRipple1);
    vec3 r2 = ringWaveAndCrest(vUv, uRipple2);
    vec3 r3 = ringWaveAndCrest(vUv, uRipple3);
    vec3 k1 = koiWake(vUv, uKoi1, uTime);
    vec3 k2 = koiWake(vUv, uKoi2, uTime + 1.8);

    vec2 rippleDisp = r0.xy + r1.xy + r2.xy + r3.xy + k1.xy + k2.xy;
    float rippleCrest = clamp(r0.z + r1.z + r2.z + r3.z + k1.z + k2.z, 0.0, 1.0) * mask;
    vec2 totalDisp = (grad * 0.0055 + rippleDisp) * mask;

    vec2 sampleUv = clamp(vUv + totalDisp * 0.55, 0.002, 0.998);
    float baseInk = texture2D(uImage, sampleUv).r;

    float shoreY = 0.562;
    float belowShore = max(0.0, vUv.y - shoreY);
    float depthFade = clamp(1.0 - belowShore / 0.28, 0.0, 1.0);
    float mirrorY = clamp(shoreY - belowShore * 0.84 + totalDisp.y * 3.0, 0.01, shoreY);
    float mirrorX = clamp(vUv.x + totalDisp.x * 3.6, 0.01, 0.99);
    float reflInk = texture2D(uImage, vec2(mirrorX, mirrorY)).r;
    float sliceBreak = 0.55 + 0.45 * smoothstep(-0.3, 0.6, h0);

    float combined = mix(
        baseInk,
        baseInk * mix(1.0, reflInk, 0.28 * sliceBreak),
        mask * depthFade * 0.85
    );

    vec3 N = normalize(vec3(grad.x * 2.1 + rippleDisp.x * 160.0, grad.y * 2.4 + rippleDisp.y * 160.0, 1.0));
    vec3 moonLight = normalize(vec3(0.18, -0.58, 0.80));
    vec3 lanternLight = normalize(vec3(-0.14, -0.62, 0.77));

    float specBroad = pow(max(0.0, dot(N, moonLight)), 12.0) * mask;
    float specSparkle = pow(max(0.0, dot(N, moonLight)), 56.0) * mask;
    float warmSparkle = pow(max(0.0, dot(N, lanternLight)), 36.0) * mask;

    float doorDist = length((vUv - vec2(0.51, 0.42)) * vec2(1.4, 2.2));
    float doorGlow = exp(-doorDist * doorDist * 9.5);
    float pondCorridor = exp(-pow((vUv.x - 0.52) * 3.6, 2.0)) * depthFade * mask;

    float shaftAxis = vUv.x * 0.82 - vUv.y * 0.42;
    float shaft = exp(-pow((shaftAxis - 0.16) * 5.2, 2.0))
        * smoothstep(0.02, 0.28, vUv.y)
        * smoothstep(0.86, 0.45, vUv.y)
        * (0.85 + 0.15 * sin(uTime * 0.35 + vUv.x * 6.0));

    float fx = smoothstep(0.0, 0.16, vUv.x) * smoothstep(0.0, 0.14, 1.0 - vUv.x);
    float fy = smoothstep(0.0, 0.08, vUv.y) * smoothstep(0.0, 0.13, 1.0 - vUv.y);
    float edgeFade = fx * fy;
    float grain = paperGrain(gl_FragCoord.xy) * (1.0 / 255.0) * 5.0;

    if (uIsDark > 0.5) {
        vec3 sumiInk = vec3(6.0, 5.5, 5.5) / 255.0;
        vec3 moonPaper = vec3(46.0, 44.0, 40.0) / 255.0;
        vec3 oak = vec3(212.0, 174.0, 130.0) / 255.0;
        vec3 silverGlint = vec3(238.0, 232.0, 220.0) / 255.0;

        float waterClarity = combined + mask * 0.04;
        vec3 col = mix(sumiInk, moonPaper, clamp(waterClarity, 0.0, 1.0));
        col += oak * (doorGlow * 0.105 + pondCorridor * (0.04 + warmSparkle * 0.2));
        col += silverGlint * (specBroad * 0.058 + specSparkle * 0.26 + rippleCrest * 0.13 + shaft * 0.032);
        col += grain;

        float alpha = edgeFade * 0.92;
        gl_FragColor = vec4(col * alpha, alpha);
    } else {
        vec3 sumiInk = vec3(36.0, 33.0, 29.0) / 255.0;
        vec3 oak = vec3(150.0, 108.0, 66.0) / 255.0;
        float inkAmount = clamp(1.0 - combined, 0.0, 1.0);
        float glistening = (specSparkle * 0.22 + rippleCrest * 0.1) * mask;
        vec3 col = mix(sumiInk, oak, clamp(doorGlow * 0.35 + pondCorridor * 0.35, 0.0, 0.45));
        float alpha = max(0.0, inkAmount * 0.34 - glistening * 0.16) * edgeFade;
        gl_FragColor = vec4(col * alpha, alpha);
    }
}
`;

// Seamless continuous WebGL triangle-strip shader for 30-degree oblique painted koi.
// Canvas is sized to the exact pavilion stage rect, so clip coordinates map directly to stage UV.
const KOI_VS_SRC = `
attribute vec2 aPos;
attribute vec2 aUv;
varying vec2 vUv;
varying vec2 vStageUv;
void main() {
    vUv = aUv;
    vStageUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
    gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const KOI_FS_SRC = `
precision highp float;

varying vec2 vUv;
varying vec2 vStageUv;

uniform sampler2D uKoiTex;
uniform sampler2D uMask;
uniform float uIsDark;
uniform float uIsShadow;
uniform float uOpacity;

void main() {
    vec4 tex = texture2D(uKoiTex, vUv);
    if (tex.a < 0.02) discard;

    if (vStageUv.x < 0.0 || vStageUv.x > 1.0 || vStageUv.y < 0.0 || vStageUv.y > 1.0) discard;
    float pondMask = texture2D(uMask, vStageUv).r;
    if (pondMask < 0.02) discard;

    if (uIsShadow > 0.5) {
        float sa = tex.a * pondMask * uOpacity * (uIsDark > 0.5 ? 0.34 : 0.12);
        vec3 scol = uIsDark > 0.5 ? vec3(0.02, 0.02, 0.02) : vec3(0.14, 0.13, 0.11);
        gl_FragColor = vec4(scol * sa, sa);
        return;
    }

    vec3 col = tex.rgb;
    if (uIsDark > 0.5) {
        float luma = dot(col, vec3(0.299, 0.587, 0.114));
        col = mix(vec3(luma), col, 0.72);
        col = col * vec3(0.72, 0.68, 0.62) * 0.78;
    }

    float a = tex.a * pondMask * uOpacity;
    gl_FragColor = vec4(col * a, a);
}
`;

const KOI_SEGMENTS = 22;
const PAVILION_ASPECT = 644 / 1024;

// Full stage quad: 6 vertices * (x, y, u, v)
const STAGE_QUAD = new Float32Array([
    -1, -1, 0, 1, 1, -1, 1, 1, -1, 1, 0, 0, -1, 1, 0, 0, 1, -1, 1, 1, 1, 1, 1, 0,
]);

function buildObliqueKoiStrip(
    out: Float32Array,
    koi: KoiConfig,
    state: KoiState,
    spriteHeightOverWidth: number,
    t: number,
    stage: StageBox,
    scale: number,
    offsetX: number,
    offsetY: number,
) {
    const n = KOI_SEGMENTS;
    const bodyW = koi.length * scale;
    const bodyH = bodyW * spriteHeightOverWidth;
    const halfW = bodyW * 0.5;
    const halfH = bodyH * 0.5;

    const cx = state.x * stage.width + offsetX;
    const cy = state.y * stage.height + offsetY;
    const cosP = Math.cos(state.pitch);
    const sinP = Math.sin(state.pitch);

    let ptr = 0;
    for (let i = 0; i <= n; i++) {
        const u = i / n;
        const baseLx = (u - 0.5) * bodyW * state.dir;

        const tailZone = Math.max(0, (0.64 - u) / 0.64);
        const flex = tailZone * tailZone;
        const phase = t * 3.0 + koi.phase * 6.0 - (1.0 - u) * 4.4;
        const waveY = Math.sin(phase) * halfH * 0.2 * flex;
        const waveX = Math.cos(phase) * halfW * 0.035 * flex * state.dir;

        const lx = baseLx + waveX;
        const topLy = -halfH + waveY;
        const botLy = halfH + waveY;

        const topX = cx + lx * cosP - topLy * sinP;
        const topY = cy + lx * sinP + topLy * cosP;
        const botX = cx + lx * cosP - botLy * sinP;
        const botY = cy + lx * sinP + botLy * cosP;

        out[ptr++] = (topX / stage.width) * 2 - 1;
        out[ptr++] = 1 - (topY / stage.height) * 2;
        out[ptr++] = u;
        out[ptr++] = 0;

        out[ptr++] = (botX / stage.width) * 2 - 1;
        out[ptr++] = 1 - (botY / stage.height) * 2;
        out[ptr++] = u;
        out[ptr++] = 1;
    }
}

function compileShader(
    gl: WebGLRenderingContext,
    type: number,
    source: string,
): null | WebGLShader {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        gl.deleteShader(shader);
        return null;
    }
    return shader;
}

function computeStageBox(fullW: number, fullH: number): StageBox {
    const stageH = fullH;
    const stageW = Math.min(fullW, stageH * PAVILION_ASPECT);
    const rightPad = Math.max(16, Math.min(96, fullW * 0.05));
    const left = Math.max(0, fullW - stageW - rightPad);
    return { height: stageH, left, top: 0, width: stageW };
}

function linkProgram(gl: WebGLRenderingContext, vsSrc: string, fsSrc: string): null | WebGLProgram {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
    const program = gl.createProgram();
    if (!vs || !fs || !program) {
        if (vs) gl.deleteShader(vs);
        if (fs) gl.deleteShader(fs);
        if (program) gl.deleteProgram(program);
        return null;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        gl.deleteProgram(program);
        return null;
    }
    return program;
}

function loadImage(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.decoding = 'async';
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = src;
    });
}

function readJapandiMode(): JapandiMode {
    const theme = document.documentElement.getAttribute('data-theme');
    if (theme === 'japandiDark') return 'dark';
    if (theme === 'japandiLight') return 'light';
    return null;
}

function sampleKoiCruise(koi: KoiConfig, t: number): KoiState {
    const halfCycle = koi.cycleSec * 0.5;
    const total = (((t + koi.phase * koi.cycleSec) % koi.cycleSec) + koi.cycleSec) % koi.cycleSec;
    const goingRight = total < halfCycle;
    const u = (goingRight ? total : total - halfCycle) / halfCycle;

    const posT = u * 0.8 + (0.5 - 0.5 * Math.cos(u * Math.PI)) * 0.2;
    const x = goingRight
        ? koi.minX + (koi.maxX - koi.minX) * posT
        : koi.maxX - (koi.maxX - koi.minX) * posT;

    const passShift = goingRight ? -koi.driftY * 0.35 : koi.driftY * 0.35;
    const yWave = Math.sin(u * Math.PI * 1.5 + koi.phase * 3.0) * koi.driftY;
    const y = koi.baseY + passShift + yWave;

    const dyDu = Math.cos(u * Math.PI * 1.5 + koi.phase * 3.0) * Math.PI * 1.5 * koi.driftY;
    const pitch = Math.max(-0.1, Math.min(0.1, dyDu * (goingRight ? 1.1 : -1.1)));

    const fade = smoothstep(0.0, 0.14, u) * smoothstep(0.0, 0.14, 1.0 - u);

    return {
        dir: goingRight ? 1 : -1,
        fade,
        pitch,
        x,
        y,
    };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
}

function uploadTexture(
    gl: WebGLRenderingContext,
    img: HTMLImageElement,
    unit: number,
): null | WebGLTexture {
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    return tex;
}

export const JapandiPondBackdrop = () => {
    const [mode, setMode] = useState<JapandiMode>(() => readJapandiMode());
    const [webglFailed, setWebglFailed] = useState(false);
    const backdropRef = useRef<HTMLDivElement>(null);
    const glCanvasRef = useRef<HTMLCanvasElement>(null);

    useEffect(() => {
        const update = () => setMode(readJapandiMode());
        update();

        const observer = new MutationObserver(update);
        observer.observe(document.documentElement, {
            attributeFilter: ['data-theme'],
            attributes: true,
        });
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        if (!mode) return;
        const backdropEl = backdropRef.current;
        const glCanvas = glCanvasRef.current;
        if (!backdropEl || !glCanvas) return;

        const isDark = mode === 'dark';
        const reduceMotion =
            window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

        const gl = glCanvas.getContext('webgl', {
            alpha: true,
            antialias: true,
            depth: false,
            premultipliedAlpha: true,
            stencil: false,
        });
        if (!gl) {
            setWebglFailed(true);
            return;
        }
        setWebglFailed(false);

        const pondProgram = linkProgram(gl, POND_VS_SRC, POND_FS_SRC);
        const koiProgram = linkProgram(gl, KOI_VS_SRC, KOI_FS_SRC);
        if (!pondProgram || !koiProgram) {
            setWebglFailed(true);
            return;
        }

        const quadBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
        gl.bufferData(gl.ARRAY_BUFFER, STAGE_QUAD, gl.STATIC_DRAW);

        const koiVertCount = (KOI_SEGMENTS + 1) * 2;
        const koiVerts = new Float32Array(koiVertCount * 4);
        const koiBuf = gl.createBuffer();

        // Pond uniforms & attributes
        const pondPosLoc = gl.getAttribLocation(pondProgram, 'aPos');
        const pondUvLoc = gl.getAttribLocation(pondProgram, 'aUv');
        const uImage = gl.getUniformLocation(pondProgram, 'uImage');
        const uMask = gl.getUniformLocation(pondProgram, 'uMask');
        const uTime = gl.getUniformLocation(pondProgram, 'uTime');
        const uIsDark = gl.getUniformLocation(pondProgram, 'uIsDark');
        const uKoi1 = gl.getUniformLocation(pondProgram, 'uKoi1');
        const uKoi2 = gl.getUniformLocation(pondProgram, 'uKoi2');
        const uRipples = [
            gl.getUniformLocation(pondProgram, 'uRipple0'),
            gl.getUniformLocation(pondProgram, 'uRipple1'),
            gl.getUniformLocation(pondProgram, 'uRipple2'),
            gl.getUniformLocation(pondProgram, 'uRipple3'),
        ];

        // Koi uniforms & attributes
        const koiPosLoc = gl.getAttribLocation(koiProgram, 'aPos');
        const koiUvLoc = gl.getAttribLocation(koiProgram, 'aUv');
        const uKoiTex = gl.getUniformLocation(koiProgram, 'uKoiTex');
        const uKoiMask = gl.getUniformLocation(koiProgram, 'uMask');
        const uKoiIsDark = gl.getUniformLocation(koiProgram, 'uIsDark');
        const uKoiIsShadow = gl.getUniformLocation(koiProgram, 'uIsShadow');
        const uKoiOpacity = gl.getUniformLocation(koiProgram, 'uOpacity');

        const kois: KoiConfig[] = [
            {
                baseY: 0.71,
                cycleSec: 36,
                driftY: 0.028,
                length: 88,
                maxX: 0.88,
                minX: 0.46,
                phase: 0.18,
                spriteKey: 'kohaku',
            },
            {
                baseY: 0.625,
                cycleSec: 44,
                driftY: 0.018,
                length: 62,
                maxX: 0.86,
                minX: 0.16,
                phase: 0.62,
                spriteKey: 'sumi',
            },
        ];

        const rippleSlots: RippleSlot[] = [
            { age: 0.9, strength: 0.85, x: 0.44, y: 0.63 },
            { age: 2.6, strength: 0.75, x: 0.74, y: 0.74 },
            { age: 9.0, strength: 0, x: 0.5, y: 0.65 },
            { age: 9.0, strength: 0, x: 0.5, y: 0.65 },
        ];
        let rippleCursor = 2;

        const spawnRipple = (x: number, y: number, strength: number) => {
            rippleSlots[rippleCursor] = { age: 0, strength, x, y };
            rippleCursor = (rippleCursor + 1) % rippleSlots.length;
        };

        let fullW = backdropEl.clientWidth || 1200;
        let fullH = backdropEl.clientHeight || 880;
        let stage = computeStageBox(fullW, fullH);

        let lastPointerAt = 0;
        const onPointerMove = (e: PointerEvent) => {
            if (reduceMotion) return;
            const now = performance.now();
            if (now - lastPointerAt < 420) return;
            const rect = backdropEl.getBoundingClientRect();
            const px = e.clientX - rect.left;
            const py = e.clientY - rect.top;
            const sx = (px - stage.left) / stage.width;
            const sy = (py - stage.top) / stage.height;
            if (sx >= 0.06 && sx <= 0.96 && sy >= 0.56 && sy <= 0.86) {
                lastPointerAt = now;
                spawnRipple(sx, sy, 0.74);
            }
        };
        window.addEventListener('pointermove', onPointerMove, { passive: true });

        let pendingResize = false;
        const resize = () => {
            fullW = backdropEl.clientWidth || 1200;
            fullH = backdropEl.clientHeight || 880;
            stage = computeStageBox(fullW, fullH);
            // Size WebGL canvas strictly to the pavilion stage rect (~60% less GPU fillrate & VRAM)
            glCanvas.style.left = `${stage.left}px`;
            glCanvas.style.top = `${stage.top}px`;
            glCanvas.style.width = `${stage.width}px`;
            glCanvas.style.height = `${stage.height}px`;
            const glScale = Math.min(window.devicePixelRatio || 1, fullW > 1800 ? 1.5 : 1.75);
            glCanvas.width = Math.max(1, Math.round(stage.width * glScale));
            glCanvas.height = Math.max(1, Math.round(stage.height * glScale));
            gl.viewport(0, 0, glCanvas.width, glCanvas.height);
        };
        resize();
        const resizeObserver = new ResizeObserver(() => {
            pendingResize = true;
        });
        resizeObserver.observe(backdropEl);

        let alive = true;
        let rafId = 0;
        let onVisibilityChange: (() => void) | null = null;
        let unsubFs: (() => void) | null = null;
        const textures: Array<null | WebGLTexture> = [];

        Promise.all([
            loadImage(japandiPavilionImg),
            loadImage(japandiPondMaskImg),
            loadImage(japandiKoiKohakuImg),
            loadImage(japandiKoiSumiImg),
        ])
            .then(([pavilion, mask, kohakuSprite, sumiSprite]) => {
                if (!alive) return;

                const texPavilion = uploadTexture(gl, pavilion, 0);
                const texMask = uploadTexture(gl, mask, 1);
                const texKohaku = uploadTexture(gl, kohakuSprite, 2);
                const texSumi = uploadTexture(gl, sumiSprite, 3);
                textures.push(texPavilion, texMask, texKohaku, texSumi);

                const spriteMeta = {
                    kohaku: {
                        heightOverWidth:
                            kohakuSprite.naturalHeight / Math.max(1, kohakuSprite.naturalWidth),
                        unit: 2,
                    },
                    sumi: {
                        heightOverWidth:
                            sumiSprite.naturalHeight / Math.max(1, sumiSprite.naturalWidth),
                        unit: 3,
                    },
                };

                gl.enable(gl.BLEND);
                gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

                let lastFrameTime = 0;
                const pondPace = createFramePacer(60, 30);
                const pondCovered = createFramePacer(30);
                let simTime = 4.0;
                let nextDropAt = 6.8;
                let hasDrawnFirstFrame = false;

                const initFs = useFullScreenPlayerStore.getState();
                let isFullScreen = initFs.expanded;
                let isVisualizerOpen = initFs.visualizerExpanded;

                const disableExtraAttribs = () => {
                    if (koiUvLoc >= 0) gl.disableVertexAttribArray(koiUvLoc);
                    if (pondUvLoc >= 0) gl.disableVertexAttribArray(pondUvLoc);
                };

                const drawKoiPass = (
                    koi: KoiConfig,
                    state: KoiState,
                    isShadow: boolean,
                    scale: number,
                    baseOpacity: number,
                    offsetX: number,
                    offsetY: number,
                ) => {
                    if (state.fade <= 0.01) return;
                    const meta = spriteMeta[koi.spriteKey];
                    buildObliqueKoiStrip(
                        koiVerts,
                        koi,
                        state,
                        meta.heightOverWidth,
                        simTime,
                        stage,
                        scale,
                        offsetX,
                        offsetY,
                    );
                    gl.bindBuffer(gl.ARRAY_BUFFER, koiBuf);
                    gl.bufferData(gl.ARRAY_BUFFER, koiVerts, gl.DYNAMIC_DRAW);
                    gl.enableVertexAttribArray(koiPosLoc);
                    gl.vertexAttribPointer(koiPosLoc, 2, gl.FLOAT, false, 16, 0);
                    gl.enableVertexAttribArray(koiUvLoc);
                    gl.vertexAttribPointer(koiUvLoc, 2, gl.FLOAT, false, 16, 8);
                    gl.uniform1i(uKoiTex, meta.unit);
                    gl.uniform1i(uKoiMask, 1);
                    gl.uniform1f(uKoiIsShadow, isShadow ? 1.0 : 0.0);
                    gl.uniform1f(uKoiOpacity, baseOpacity * state.fade);
                    gl.drawArrays(gl.TRIANGLE_STRIP, 0, koiVertCount);
                };

                const stopLoop = () => {
                    if (rafId) {
                        cancelAnimationFrame(rafId);
                        rafId = 0;
                    }
                    lastFrameTime = 0;
                };

                const render = (now: number) => {
                    rafId = 0;
                    if (!alive || document.hidden || isVisualizerOpen) {
                        lastFrameTime = 0;
                        return;
                    }

                    // 30fps behind the full-screen player's blur, otherwise a 60fps cap that drops to
                    // 30 while the user is scrolling or interacting
                    if (!(isFullScreen ? pondCovered : pondPace)(now)) {
                        rafId = requestAnimationFrame(render);
                        return;
                    }

                    if (pendingResize) {
                        pendingResize = false;
                        resize();
                    }

                    const elapsedMs = lastFrameTime ? now - lastFrameTime : 16;
                    const dt = Math.min(elapsedMs / 1000, 0.08);
                    lastFrameTime = now;
                    hasDrawnFirstFrame = true;

                    if (!reduceMotion) {
                        simTime += dt;
                        for (const slot of rippleSlots) {
                            if (slot.strength > 0) slot.age += dt;
                        }

                        if (simTime >= nextDropAt) {
                            const lower = Math.random() > 0.5;
                            spawnRipple(
                                lower ? 0.54 + Math.random() * 0.34 : 0.2 + Math.random() * 0.64,
                                lower ? 0.68 + Math.random() * 0.13 : 0.59 + Math.random() * 0.08,
                                0.78,
                            );
                            nextDropAt = simTime + 3.4 + Math.random() * 3.2;
                        }
                    }

                    const st1 = sampleKoiCruise(kois[0], simTime);
                    const st2 = sampleKoiCruise(kois[1], simTime);

                    gl.clearColor(0, 0, 0, 0);
                    gl.clear(gl.COLOR_BUFFER_BIT);

                    // Pass 1: Tea pavilion + sparkling WebGL water
                    disableExtraAttribs();
                    gl.useProgram(pondProgram);
                    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
                    gl.enableVertexAttribArray(pondPosLoc);
                    gl.vertexAttribPointer(pondPosLoc, 2, gl.FLOAT, false, 16, 0);
                    gl.enableVertexAttribArray(pondUvLoc);
                    gl.vertexAttribPointer(pondUvLoc, 2, gl.FLOAT, false, 16, 8);
                    gl.uniform1i(uImage, 0);
                    gl.uniform1i(uMask, 1);
                    gl.uniform1f(uIsDark, isDark ? 1.0 : 0.0);
                    gl.uniform1f(uTime, simTime);
                    gl.uniform3f(uKoi1, st1.x, st1.y, st1.fade);
                    gl.uniform3f(uKoi2, st2.x, st2.y, st2.fade);
                    for (let i = 0; i < 4; i++) {
                        const r = rippleSlots[i];
                        gl.uniform4f(uRipples[i], r.x, r.y, r.age, r.strength);
                    }
                    gl.drawArrays(gl.TRIANGLES, 0, 6);

                    // Pass 2 & 3: Seamless continuous WebGL 30-degree oblique koi inside the pond
                    const scale = Math.max(0.75, Math.min(1.25, stage.height / 900));
                    const baseOpacity = isDark ? 0.64 : 0.76;
                    disableExtraAttribs();
                    gl.useProgram(koiProgram);
                    gl.uniform1f(uKoiIsDark, isDark ? 1.0 : 0.0);

                    drawKoiPass(kois[1], st2, true, scale, baseOpacity, 2 * scale, 5 * scale);
                    drawKoiPass(kois[1], st2, false, scale, baseOpacity * 0.9, 0, 0);

                    drawKoiPass(kois[0], st1, true, scale, baseOpacity, 3 * scale, 7 * scale);
                    drawKoiPass(kois[0], st1, false, scale, baseOpacity, 0, 0);

                    if (
                        !reduceMotion &&
                        hasDrawnFirstFrame &&
                        !document.hidden &&
                        !isVisualizerOpen
                    ) {
                        rafId = requestAnimationFrame(render);
                    }
                };

                const ensureRunning = () => {
                    if (!alive || document.hidden || isVisualizerOpen || rafId) return;
                    lastFrameTime = 0;
                    rafId = requestAnimationFrame(render);
                };

                onVisibilityChange = () => {
                    if (document.hidden) {
                        stopLoop();
                    } else {
                        ensureRunning();
                    }
                };
                document.addEventListener('visibilitychange', onVisibilityChange);

                unsubFs = useFullScreenPlayerStore.subscribe((state) => {
                    isFullScreen = state.expanded;
                    const nextVisualizer = state.visualizerExpanded;
                    if (nextVisualizer !== isVisualizerOpen) {
                        isVisualizerOpen = nextVisualizer;
                        if (isVisualizerOpen) {
                            stopLoop();
                        } else {
                            ensureRunning();
                        }
                    }
                });

                ensureRunning();
            })
            .catch(() => {
                if (alive) setWebglFailed(true);
            });

        return () => {
            alive = false;
            if (rafId) cancelAnimationFrame(rafId);
            if (onVisibilityChange) {
                document.removeEventListener('visibilitychange', onVisibilityChange);
            }
            unsubFs?.();
            resizeObserver.disconnect();
            window.removeEventListener('pointermove', onPointerMove);
            for (const tex of textures) {
                if (tex) gl.deleteTexture(tex);
            }
            gl.deleteBuffer(quadBuf);
            gl.deleteBuffer(koiBuf);
            gl.deleteProgram(pondProgram);
            gl.deleteProgram(koiProgram);
        };
    }, [mode]);

    if (!mode) return null;

    return (
        <div aria-hidden="true" className={styles.backdrop} ref={backdropRef}>
            {webglFailed ? (
                <img alt="" className={styles.fallbackImg} src={japandiPavilionImg} />
            ) : (
                <canvas className={styles.webglCanvas} ref={glCanvasRef} />
            )}
        </div>
    );
};
