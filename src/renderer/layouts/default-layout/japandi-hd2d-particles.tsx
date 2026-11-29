import clsx from 'clsx';
import { memo, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';

import styles from './japandi-hd2d-particles.module.css';

import { createFramePacer } from '/@/renderer/lib/frame-pacer';
import { useFullScreenPlayerStore } from '/@/renderer/store';

interface JapandiHd2dParticlesProps {
    clipRightHalf?: boolean;
    plane: 'back' | 'front' | 'fullscreen';
}

type JapandiMode = 'dark' | 'light' | null;

interface LeafState {
    breezeAmp: number;
    breezeFreq: number;
    fallSpeed: number;
    phase: number;
    rotX: number;
    rotY: number;
    rotZ: number;
    scale: number;
    spinX: number;
    spinY: number;
    spinZ: number;
    x: number;
    y: number;
    z: number;
}

const GPU_PARTICLE_VERT = `
attribute vec4 aSeed;     // x: phase, y: driftSpeed, z: twinkleFreq, w: warmth
attribute float aSize;

uniform float uTime;
uniform float uPixelRatio;
uniform float uBoundsX;
uniform float uBoundsY;
uniform float uSpeedScale;
uniform float uTwinkle;   // twinkle depth: the layer behind the full-screen glass stays nearly steady

varying float vTwinkle;
varying float vWarmth;
varying float vEdgeFade;
varying float vPhase;

void main() {
    float phase = aSeed.x;
    float speed = aSeed.y * uSpeedScale;
    float twinkleFreq = aSeed.z;
    vWarmth = aSeed.w;
    vPhase = phase;

    // 100% GPU-driven 3D buoyancy & organic curl-like horizontal sway
    vec3 pos = position;
    float spanY = uBoundsY * 2.0;
    float yRaw = pos.y + uTime * speed;
    pos.y = mod(yRaw + uBoundsY, spanY) - uBoundsY;

    float sway = sin(uTime * (0.38 + speed * 0.45) + phase) * 0.36
               + cos(uTime * 0.24 + phase * 1.7 + pos.y * 0.5) * 0.22;
    pos.x += sway;
    pos.x = mod(pos.x + uBoundsX, uBoundsX * 2.0) - uBoundsX;
    pos.z += sin(uTime * 0.31 + phase * 2.3) * 0.28;

    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * mvPos;

    // Cohesive luminous motes (2.5x scale, narrow size variance, zero bloated bokeh)
    float perspective = 92.0 / max(5.2, -mvPos.z);
    gl_PointSize = clamp(aSize * perspective * uPixelRatio, 5.5, 16.0 * uPixelRatio);

    // Gentle organic breathing twinkle & top/bottom/side edge fades
    vTwinkle = (1.0 - uTwinkle) + uTwinkle * sin(uTime * twinkleFreq + phase);
    float fadeY = smoothstep(-uBoundsY, -uBoundsY + 0.75, pos.y)
                * smoothstep(uBoundsY, uBoundsY - 0.75, pos.y);
    float fadeX = smoothstep(-uBoundsX, -uBoundsX + 0.7, pos.x)
                * smoothstep(uBoundsX, uBoundsX - 0.7, pos.x);
    vEdgeFade = fadeY * fadeX;
}
`;

// Faint self-luminous miniature motes (no bloom halo, no star glint, clean soft anti-aliased speck)
const GPU_PARTICLE_FRAG = `
uniform float uTime;
uniform float uIsDark;
uniform float uIntensity;

varying float vTwinkle;
varying float vWarmth;
varying float vEdgeFade;
varying float vPhase;

void main() {
    vec2 p = gl_PointCoord - 0.5;
    float d = length(p);
    if (d > 0.5) discard;

    // Crisp miniature luminous core with clean anti-aliased edge (zero outer halo)
    float body = smoothstep(0.46, 0.14, d);
    float core = smoothstep(0.28, 0.0, d) * 0.35;
    float shape = clamp(body * 0.85 + core, 0.0, 1.0);

    float shimmer = 0.90 + 0.10 * sin(uTime * 2.8 + vPhase * 5.0);

    // Warm Wabi-Sabi self-luminous emitter palette (1.5x emission, crisp without outer bloom halo)
    vec3 colAmber = uIsDark > 0.5 ? vec3(1.18, 0.92, 0.58) : vec3(0.92, 0.68, 0.40);
    vec3 colIvory = uIsDark > 0.5 ? vec3(1.16, 1.10, 0.96) : vec3(0.88, 0.80, 0.66);
    vec3 colMoss  = uIsDark > 0.5 ? vec3(0.92, 1.08, 0.80) : vec3(0.68, 0.82, 0.58);

    vec3 baseCol = mix(colAmber, colIvory, smoothstep(0.18, 0.72, vWarmth));
    baseCol = mix(baseCol, colMoss, smoothstep(0.78, 1.0, vWarmth) * 0.48);

    float alpha = clamp(shape * vTwinkle * vEdgeFade * shimmer * uIntensity, 0.0, 0.96);
    if (alpha < 0.008) discard;
    gl_FragColor = vec4(clamp(baseCol, 0.0, 1.2) * alpha, alpha);
}
`;

let fullscreenParticlesCanvas: HTMLCanvasElement | null = null;

export const getFullscreenParticlesCanvas = (): HTMLCanvasElement | null =>
    fullscreenParticlesCanvas;

// Screen positions of the front motes (clientX, clientY, brightness) so the full-screen fluted glass
// can reflect them. Computed on the CPU with the same math as the vertex shader, no canvas readback.
export const FRONT_MOTE_MAX = 5;
const frontMotes = new Float32Array(FRONT_MOTE_MAX * 3);
let frontMoteCount = 0;
let frontMotesAt = 0;

export const getFrontMotes = (): null | { count: number; data: Float32Array } =>
    frontMoteCount > 0 && performance.now() - frontMotesAt < 250
        ? { count: frontMoteCount, data: frontMotes }
        : null;

const glslMod = (a: number, m: number) => a - m * Math.floor(a / m);

const readJapandiMode = (): JapandiMode => {
    const theme = document.documentElement.getAttribute('data-theme');
    if (theme === 'japandiDark') return 'dark';
    if (theme === 'japandiLight') return 'light';
    return null;
};

// Build a real curved 3D Japanese willow/autumn leaf geometry with smooth vertex normals
const createCurvedLeafGeometry = (): THREE.BufferGeometry => {
    const segU = 8;
    const segV = 4;
    const positions: number[] = [];
    const indices: number[] = [];

    for (let iu = 0; iu <= segU; iu++) {
        const u = iu / segU; // 0 (stem) -> 1 (tip)
        const x = (u - 0.5) * 0.28;
        // Slender tapered dry leaf silhouette (50% smaller, natural scale)
        const widthProfile = Math.sin(Math.pow(u, 0.82) * Math.PI) * 0.092;
        // Gentle longitudinal arch
        const archZ = Math.sin(u * Math.PI) * 0.026;

        for (let iv = 0; iv <= segV; iv++) {
            const v = iv / segV; // 0 -> 1 across width
            const vCentered = (v - 0.5) * 2.0; // -1 -> 1
            const y = vCentered * widthProfile;
            // Subtle cup curvature across the central midrib so 3D PointLights catch specular highlights
            const cupZ = (1.0 - vCentered * vCentered) * 0.018;
            positions.push(x, y, archZ + cupZ);
        }
    }

    const rowStride = segV + 1;
    for (let iu = 0; iu < segU; iu++) {
        for (let iv = 0; iv < segV; iv++) {
            const a = iu * rowStride + iv;
            const b = a + 1;
            const c = a + rowStride;
            const d = c + 1;
            indices.push(a, c, b, b, c, d);
        }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return geometry;
};

const resetLeaf = (
    leaf: LeafState,
    index: number,
    total: number,
    boundsX: number,
    boundsY: number,
    isFront: boolean,
    startY?: number,
) => {
    const lane = -boundsX * 0.82 + ((index + 0.2 + Math.random() * 0.6) / total) * (boundsX * 1.64);
    leaf.x = lane;
    leaf.y = startY ?? boundsY + 0.4 + Math.random() * 1.8;
    leaf.z = isFront ? 1.3 + Math.random() * 1.4 : -3.4 + Math.random() * 2.8;
    leaf.fallSpeed = isFront ? 0.34 + Math.random() * 0.16 : 0.24 + Math.random() * 0.14;
    leaf.breezeAmp = 0.24 + Math.random() * 0.26;
    leaf.breezeFreq = 0.65 + Math.random() * 0.55;
    leaf.phase = Math.random() * Math.PI * 2;
    leaf.rotX = Math.random() * Math.PI * 2;
    leaf.rotY = Math.random() * Math.PI * 2;
    leaf.rotZ = Math.random() * Math.PI * 2;
    leaf.spinX = (Math.random() - 0.5) * 1.45;
    leaf.spinY = (Math.random() - 0.5) * 1.65;
    leaf.spinZ = (Math.random() - 0.5) * 0.95;
    leaf.scale = isFront ? 0.88 + Math.random() * 0.28 : 0.72 + Math.random() * 0.32;
};

export const JapandiHd2dParticles = memo(({ clipRightHalf, plane }: JapandiHd2dParticlesProps) => {
    const [mode, setMode] = useState<JapandiMode>(() => readJapandiMode());
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const modeRef = useRef<JapandiMode>(mode);

    useEffect(() => {
        modeRef.current = mode;
    }, [mode]);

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
        const container = containerRef.current;
        const canvas = canvasRef.current;
        if (!container || !canvas) return;

        const isFront = plane === 'front';
        const isFullscreenLayer = plane === 'fullscreen';
        const moteCount = isFront ? 5 : 30;
        const leafCount = isFront ? 2 : 4;

        let renderer: THREE.WebGLRenderer;
        try {
            renderer = new THREE.WebGLRenderer({
                alpha: true,
                antialias: false,
                canvas,
                depth: true,
                powerPreference: 'high-performance',
                premultipliedAlpha: true,
                preserveDrawingBuffer: isFullscreenLayer,
                stencil: false,
            });
        } catch {
            return;
        }

        if (isFullscreenLayer) {
            fullscreenParticlesCanvas = canvas;
        }

        const maxPixelRatio = isFullscreenLayer ? 1.0 : isFront ? 1.25 : 1.5;
        const pixelRatio = Math.min(window.devicePixelRatio || 1, maxPixelRatio);
        renderer.setPixelRatio(pixelRatio);
        renderer.setClearColor(0x000000, 0);
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.0;

        const scene = new THREE.Scene();

        const initW = Math.max(1, container.clientWidth);
        const initH = Math.max(1, container.clientHeight);
        const camera = new THREE.PerspectiveCamera(42, initW / initH, 0.1, 30);
        camera.position.set(0, 0, 8.0);

        const computeWorldBounds = (w: number, h: number) => {
            const aspect = Math.max(0.5, w / Math.max(1, h));
            const halfH = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)) * camera.position.z;
            const halfW = halfH * aspect;
            return { boundsX: halfW * 1.15, boundsY: halfH * 1.12 };
        };

        let { boundsX, boundsY } = computeWorldBounds(initW, initH);

        // 1. Dynamic Pooled PointLights + subtle moonlight rim so 3D leaves catch warm light from HDR motes
        const ambientLight = new THREE.AmbientLight(0xd9cfc0, 0.55);
        scene.add(ambientLight);

        const moonDirLight = new THREE.DirectionalLight(0xeae2d4, 0.95);
        moonDirLight.position.set(4.5, 6.0, 5.0);
        scene.add(moonDirLight);

        const lanternLightA = new THREE.PointLight(0xffb86c, 4.2, 11, 1.8);
        lanternLightA.position.set(2.4, 0.6, 0.6);
        scene.add(lanternLightA);

        const lanternLightB = new THREE.PointLight(0xd8e2c4, 2.8, 10, 1.8);
        lanternLightB.position.set(-2.6, -0.4, 0.4);
        scene.add(lanternLightB);

        // 2. GPU Vertex Shader HDR Particles (THREE.Points + AdditiveBlending + toneMapped: false)
        const positions = new Float32Array(moteCount * 3);
        const seeds = new Float32Array(moteCount * 4);
        const sizes = new Float32Array(moteCount);

        const cols = isFront ? 5 : 6;
        const rows = Math.ceil(moteCount / cols);

        for (let i = 0; i < moteCount; i++) {
            const col = i % cols;
            const row = Math.floor(i / cols);
            const r1 = Math.abs(Math.sin(i * 12.9898 + (isFront ? 7.1 : 1.3)) * 43758.5453) % 1;
            const r2 = Math.abs(Math.sin(i * 78.233 + (isFront ? 3.7 : 4.9)) * 43758.5453) % 1;
            const r3 = Math.abs(Math.sin(i * 39.425 + (isFront ? 11.4 : 9.2)) * 43758.5453) % 1;

            const nx = (col + 0.16 + r1 * 0.68) / cols;
            const ny = (row + 0.16 + r2 * 0.68) / rows;
            const x = (nx * 2.0 - 1.0) * boundsX * 0.94;
            const y = (ny * 2.0 - 1.0) * boundsY * 0.94;
            // Real 3D Z-depth distribution relative to focal plane z = 0
            const z = isFront ? 1.2 + r3 * 1.7 : -4.4 + r3 * 4.1;

            positions[i * 3] = x;
            positions[i * 3 + 1] = y;
            positions[i * 3 + 2] = z;

            seeds[i * 4] = r3 * Math.PI * 2.0;
            seeds[i * 4 + 1] = 0.08 + r2 * 0.14;
            seeds[i * 4 + 2] = 0.65 + r1 * 1.1;
            seeds[i * 4 + 3] = r2;

            // Keep cohesive size variance at 2.5x diameter
            sizes[i] = 0.6 + r1 * 0.2;
        }

        const particleGeo = new THREE.BufferGeometry();
        particleGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        particleGeo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
        particleGeo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

        const particleUniforms = {
            uBoundsX: { value: boundsX },
            uBoundsY: { value: boundsY },
            uIntensity: { value: isFront ? 0.81 : 1.08 },
            uIsDark: { value: modeRef.current === 'light' ? 0.0 : 1.0 },
            uPixelRatio: { value: pixelRatio },
            uSpeedScale: { value: isFront ? 1.15 : 0.92 },
            uTime: { value: isFront ? 4.2 : 1.5 },
            uTwinkle: { value: isFullscreenLayer ? 0.12 : 0.44 },
        };

        const particleMat = new THREE.ShaderMaterial({
            blending: THREE.NormalBlending,
            depthWrite: false,
            fragmentShader: GPU_PARTICLE_FRAG,
            premultipliedAlpha: true,
            toneMapped: false,
            transparent: true,
            uniforms: particleUniforms,
            vertexShader: GPU_PARTICLE_VERT,
        });

        const points = new THREE.Points(particleGeo, particleMat);
        points.frustumCulled = false;
        scene.add(points);

        // 3. True 3D Solid Matte Dry Falling Leaves (opaque, zero plastic specular glare)
        const leafGeo = createCurvedLeafGeometry();
        const leafMat = new THREE.MeshLambertMaterial({
            emissive: new THREE.Color(0x1b120c),
            emissiveIntensity: 0.35,
            side: THREE.DoubleSide,
            transparent: false,
        });
        const leafMesh = new THREE.InstancedMesh(leafGeo, leafMat, leafCount);
        leafMesh.frustumCulled = false;

        const leafColorsDark = [
            new THREE.Color(0x9a5942),
            new THREE.Color(0xa68356),
            new THREE.Color(0x9f907d),
        ];
        const leafColorsLight = [
            new THREE.Color(0x884433),
            new THREE.Color(0x826138),
            new THREE.Color(0x6d5e50),
        ];

        const leaves: LeafState[] = [];
        for (let i = 0; i < leafCount; i++) {
            const leaf: LeafState = {
                breezeAmp: 0.3,
                breezeFreq: 0.8,
                fallSpeed: 0.28,
                phase: 0,
                rotX: 0,
                rotY: 0,
                rotZ: 0,
                scale: 1,
                spinX: 0.5,
                spinY: 0.5,
                spinZ: 0.4,
                x: 0,
                y: 0,
                z: 0,
            };
            const staggeredY = boundsY * (0.9 - (i / leafCount) * 1.8);
            resetLeaf(leaf, i, leafCount, boundsX, boundsY, isFront, staggeredY);
            leaves.push(leaf);
        }

        const applyLeafPalette = (isDark: boolean) => {
            const palette = isDark ? leafColorsDark : leafColorsLight;
            for (let i = 0; i < leafCount; i++) {
                leafMesh.setColorAt(i, palette[i % palette.length]);
            }
            if (leafMesh.instanceColor) {
                leafMesh.instanceColor.needsUpdate = true;
            }
        };
        applyLeafPalette(modeRef.current !== 'light');
        scene.add(leafMesh);

        const syncSize = () => {
            const w = Math.max(1, container.clientWidth);
            const h = Math.max(1, container.clientHeight);
            const pr = Math.min(window.devicePixelRatio || 1, maxPixelRatio);
            renderer.setPixelRatio(pr);
            renderer.setSize(w, h, false);
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
            const nextBounds = computeWorldBounds(w, h);
            boundsX = nextBounds.boundsX;
            boundsY = nextBounds.boundsY;
            particleUniforms.uBoundsX.value = boundsX;
            particleUniforms.uBoundsY.value = boundsY;
            particleUniforms.uPixelRatio.value = pr;
        };
        syncSize();

        let pendingResize = false;
        const resizeObserver = new ResizeObserver(() => {
            pendingResize = true;
        });
        resizeObserver.observe(container);

        const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        const dummy = new THREE.Object3D();
        const moteProj = new THREE.Vector3();

        let alive = true;
        let rafId = 0;
        let lastTime = 0;
        let simTime = isFront ? 4.2 : 1.5;
        let lastIsDark = modeRef.current !== 'light';

        const isMainBack = plane === 'back';
        const initialFs = useFullScreenPlayerStore.getState();
        let isFullScreen = initialFs.expanded;
        let isVisualizerOpen = initialFs.visualizerExpanded;

        const shouldRun = () =>
            alive && !document.hidden && !isVisualizerOpen && !(isMainBack && isFullScreen);
        // 60fps cap (high-refresh displays), 30fps while the user is scrolling or interacting
        const pace = createFramePacer(60, 30);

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

            const isDark = modeRef.current !== 'light';
            if (isDark !== lastIsDark) {
                lastIsDark = isDark;
                particleUniforms.uIsDark.value = isDark ? 1.0 : 0.0;
                ambientLight.intensity = isDark ? 0.55 : 0.88;
                applyLeafPalette(isDark);
            }

            const dt = lastTime ? Math.min((now - lastTime) / 1000, 0.08) : 0.016;
            lastTime = now;
            if (!reduceMotion) {
                simTime += dt;
            }

            particleUniforms.uTime.value = simTime;

            // Animate pooled dynamic PointLights gently drifting through the 3D garden
            lanternLightA.position.x = Math.cos(simTime * 0.28) * boundsX * 0.48;
            lanternLightA.position.y = Math.sin(simTime * 0.36) * boundsY * 0.36;
            lanternLightA.intensity =
                (isDark ? 1.8 : 1.2) * (0.82 + 0.18 * Math.sin(simTime * 1.4));

            lanternLightB.position.x = Math.sin(simTime * 0.23 + 2.1) * boundsX * 0.52;
            lanternLightB.position.y = Math.cos(simTime * 0.31 + 1.4) * boundsY * 0.4;
            lanternLightB.intensity = (isDark ? 1.3 : 0.9) * (0.8 + 0.2 * Math.cos(simTime * 1.1));

            // Update 3D tumbling curved leaves (tiny count: 2–4 instances -> <0.02ms)
            for (let i = 0; i < leaves.length; i++) {
                const leaf = leaves[i];
                if (!reduceMotion) {
                    leaf.y -= leaf.fallSpeed * dt;
                    leaf.x +=
                        (Math.sin(simTime * leaf.breezeFreq + leaf.phase) * leaf.breezeAmp - 0.05) *
                        dt;
                    leaf.rotX += leaf.spinX * dt;
                    leaf.rotY += leaf.spinY * dt;
                    leaf.rotZ += leaf.spinZ * dt;

                    if (
                        leaf.y < -boundsY - 0.5 ||
                        leaf.x < -boundsX - 0.8 ||
                        leaf.x > boundsX + 0.8
                    ) {
                        resetLeaf(leaf, i, leafCount, boundsX, boundsY, isFront);
                    }
                }

                // Softly scale to 0 at extreme top/bottom edges so leaves enter & exit seamlessly
                const topFade =
                    1 - THREE.MathUtils.smoothstep(leaf.y, boundsY - 0.6, boundsY + 0.25);
                const bottomFade = THREE.MathUtils.smoothstep(
                    leaf.y,
                    -boundsY - 0.25,
                    -boundsY + 0.65,
                );
                const s = leaf.scale * Math.min(topFade, bottomFade);

                dummy.position.set(leaf.x, leaf.y, leaf.z);
                dummy.rotation.set(leaf.rotX, leaf.rotY, leaf.rotZ);
                dummy.scale.setScalar(Math.max(0.001, s));
                dummy.updateMatrix();
                leafMesh.setMatrixAt(i, dummy.matrix);
            }
            leafMesh.instanceMatrix.needsUpdate = true;

            renderer.render(scene, camera);

            if (isFront) {
                const rect = canvas.getBoundingClientRect();
                const speedScale = particleUniforms.uSpeedScale.value;
                const twinkleDepth = particleUniforms.uTwinkle.value;
                const count = Math.min(moteCount, FRONT_MOTE_MAX);
                for (let i = 0; i < count; i++) {
                    const phase = seeds[i * 4];
                    const speed = seeds[i * 4 + 1] * speedScale;
                    const twinkleFreq = seeds[i * 4 + 2];
                    const y =
                        glslMod(positions[i * 3 + 1] + simTime * speed + boundsY, boundsY * 2) -
                        boundsY;
                    const sway =
                        Math.sin(simTime * (0.38 + speed * 0.45) + phase) * 0.36 +
                        Math.cos(simTime * 0.24 + phase * 1.7 + y * 0.5) * 0.22;
                    const x = glslMod(positions[i * 3] + sway + boundsX, boundsX * 2) - boundsX;
                    const z = positions[i * 3 + 2] + Math.sin(simTime * 0.31 + phase * 2.3) * 0.28;
                    moteProj.set(x, y, z).project(camera);
                    const twinkle =
                        1 - twinkleDepth + twinkleDepth * Math.sin(simTime * twinkleFreq + phase);
                    const fadeY =
                        THREE.MathUtils.smoothstep(y, -boundsY, -boundsY + 0.75) *
                        (1 - THREE.MathUtils.smoothstep(y, boundsY - 0.75, boundsY));
                    const fadeX =
                        THREE.MathUtils.smoothstep(x, -boundsX, -boundsX + 0.7) *
                        (1 - THREE.MathUtils.smoothstep(x, boundsX - 0.7, boundsX));
                    frontMotes[i * 3] = rect.left + (moteProj.x * 0.5 + 0.5) * rect.width;
                    frontMotes[i * 3 + 1] = rect.top + (0.5 - moteProj.y * 0.5) * rect.height;
                    frontMotes[i * 3 + 2] =
                        Math.max(0, twinkle) * fadeX * fadeY * particleUniforms.uIntensity.value;
                }
                frontMoteCount = count;
                frontMotesAt = performance.now();
            }

            if (!reduceMotion && shouldRun()) {
                rafId = requestAnimationFrame(render);
            }
        };

        const ensureRunning = () => {
            if (!shouldRun() || rafId) return;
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

        const unsubFs = useFullScreenPlayerStore.subscribe((state) => {
            isFullScreen = state.expanded;
            isVisualizerOpen = state.visualizerExpanded;
            if (shouldRun()) {
                ensureRunning();
            } else {
                stopLoop();
            }
        });

        ensureRunning();

        return () => {
            alive = false;
            if (isFullscreenLayer && fullscreenParticlesCanvas === canvas) {
                fullscreenParticlesCanvas = null;
            }
            if (isFront) {
                frontMoteCount = 0;
            }
            stopLoop();
            document.removeEventListener('visibilitychange', onVisibilityChange);
            unsubFs();
            resizeObserver.disconnect();
            particleGeo.dispose();
            particleMat.dispose();
            leafGeo.dispose();
            leafMat.dispose();
            renderer.dispose();
        };
    }, [mode, plane]);

    if (!mode) return null;

    return (
        <div
            aria-hidden="true"
            className={clsx(styles.layer, styles[plane], {
                [styles.clipRightHalf]: clipRightHalf,
            })}
            ref={containerRef}
        >
            <canvas className={styles.canvas} ref={canvasRef} />
        </div>
    );
});

JapandiHd2dParticles.displayName = 'JapandiHd2dParticles';
