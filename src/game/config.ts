/** Shared visual identity + quality presets. */

export const PALETTE = {
  bg: 0x05070c,
  fog: 0x070a12,
  orange: 0xf7931a,
  orangeHot: 0xffa63d,
  orangeBright: 0xffb347,
  gold: 0xffd37a,
  amber: 0xffe2ad,
  cyan: 0x5fe6ff,
  cyanSoft: 0x9af1ff,
  danger: 0xff3348,
  dangerHot: 0xff5a3c,
  dangerDeep: 0x5a0d1c,
  road: 0x0a0e15,
  metal: 0x1a2232,
  metalHi: 0x2c3850,
  white: 0xf7f2e8,
  abyss: 0x020307,
};

export const FOG_NEAR = 70;
export const FOG_FAR = 345;

export type QualityLevel = "low" | "medium" | "high";

export interface QualityProfile {
  level: QualityLevel;
  label: string;
  dprCap: number;
  msaa: number;
  /** Cheap post AA used whenever MSAA is off. */
  fxaa: boolean;
  bloomStrength: number;
  bloomRadius: number;
  bloomThreshold: number;
  bloomScale: number;
  dustCount: number;
  blockCount: number;
  stars: number;
  speedLines: number;
  sprites: number;
  shadow: boolean;
  cullDistance: number;
}

export const QUALITY: Record<QualityLevel, QualityProfile> = {
  high: {
    level: "high",
    label: "HIGH",
    dprCap: 2,
    msaa: 0,
    fxaa: true,
    bloomStrength: 0.4,
    bloomRadius: 0.46,
    bloomThreshold: 0.92,
    bloomScale: 0.55,
    dustCount: 720,
    blockCount: 980,
    stars: 2,
    speedLines: 1,
    sprites: 48,
    shadow: true,
    cullDistance: 1300,
  },
  medium: {
    level: "medium",
    label: "MEDIUM",
    dprCap: 1.5,
    msaa: 0,
    fxaa: true,
    bloomStrength: 0.36,
    bloomRadius: 0.44,
    bloomThreshold: 0.93,
    bloomScale: 0.45,
    dustCount: 360,
    blockCount: 640,
    stars: 1,
    speedLines: 1,
    sprites: 28,
    shadow: false,
    cullDistance: 1050,
  },
  low: {
    level: "low",
    label: "LOW",
    dprCap: 1,
    msaa: 0,
    fxaa: false,
    bloomStrength: 0.32,
    bloomRadius: 0.4,
    bloomThreshold: 0.94,
    bloomScale: 0.38,
    dustCount: 160,
    blockCount: 330,
    stars: 1,
    speedLines: 0,
    sprites: 16,
    shadow: false,
    cullDistance: 850,
  },
};

export function detectDefaultQuality(): QualityLevel {
  if (typeof window === "undefined") return "high";
  const nav = navigator as Navigator & { deviceMemory?: number };
  const coarse = window.matchMedia?.("(pointer: coarse)").matches ?? false;
  const small = Math.min(window.screen?.width ?? 1920, window.screen?.height ?? 1080) < 900;
  const cores = nav.hardwareConcurrency ?? 8;
  const mem = nav.deviceMemory ?? 8;
  if (coarse || small) {
    if (cores <= 4 || mem <= 3) return "low";
    return "medium";
  }
  if (cores <= 4 || mem <= 4) return "medium";
  return "high";
}

export const HDR = {
  orange: [4.4, 1.65, 0.28] as const,
  orangeHot: [5.2, 2.2, 0.55] as const,
  gold: [4.6, 3.0, 1.0] as const,
  amber: [5.0, 3.8, 2.0] as const,
  cyan: [0.55, 2.6, 3.8] as const,
  danger: [4.8, 0.36, 0.42] as const,
  dangerHot: [5.2, 0.9, 0.35] as const,
  white: [3.2, 2.9, 2.4] as const,
};
