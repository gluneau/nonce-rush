/**
 * Post-processing chain: RenderPass → half-res UnrealBloom → cinema grade
 * (chromatic aberration, radial dash blur, vignette, grain, impact flash) → OutputPass.
 */
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { FXAAPass } from "three/addons/postprocessing/FXAAPass.js";
import type { QualityProfile } from "../config";

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uResolution: { value: new THREE.Vector2(1, 1) },
    uTime: { value: 0 },
    uAberration: { value: 0.0012 },
    uBlur: { value: 0.0 },
    uVignette: { value: 0.8 },
    uGrain: { value: 0.013 },
    uFlash: { value: 0.0 },
    uHit: { value: 0.0 },
    uFlashColor: { value: new THREE.Color(1.0, 0.62, 0.25) },
    uHitColor: { value: new THREE.Color(0.95, 0.12, 0.1) },
    uCoolShift: { value: 0.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    precision highp float;
    uniform sampler2D tDiffuse;
    uniform vec2 uResolution;
    uniform float uTime;
    uniform float uAberration;
    uniform float uBlur;
    uniform float uVignette;
    uniform float uGrain;
    uniform float uFlash;
    uniform float uHit;
    uniform vec3 uFlashColor;
    uniform vec3 uHitColor;
    uniform float uCoolShift;
    varying vec2 vUv;

    float hash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    void main() {
      vec2 uv = vUv;
      vec2 d = uv - 0.5;
      float dist = length(d);
      float ca = uAberration * (0.22 + dist * dist * 2.6);

      vec3 col;
      if (uBlur > 0.002) {
        // Five-tap radial blur with chromatic fringe on R/B.
        vec3 acc = vec3(0.0);
        float wsum = 0.0;
        for (int i = 0; i < 5; i++) {
          float t = (float(i) - 2.0) * 0.5;
          float w = 1.0 - abs(t) * 0.5;
          vec2 off = d * t * uBlur * (0.35 + dist * 1.7);
          acc.r += texture2D(tDiffuse, uv + off + d * ca).r * w;
          acc.g += texture2D(tDiffuse, uv + off).g * w;
          acc.b += texture2D(tDiffuse, uv + off - d * ca).b * w;
          wsum += w;
        }
        col = acc / wsum;
      } else {
        col.r = texture2D(tDiffuse, uv + d * ca).r;
        col.g = texture2D(tDiffuse, uv).g;
        col.b = texture2D(tDiffuse, uv - d * ca).b;
      }

      // Cold shock tint during dash / sector transition.
      col += vec3(-0.012, 0.02, 0.035) * uCoolShift * (0.3 + dist);

      // Impact flash and damage vignette (pre-tonemap additive).
      col += uFlashColor * uFlash * (0.22 + 0.5 * smoothstep(0.62, 0.0, dist));
      float hitEdge = smoothstep(0.28, 0.72, dist);
      col += uHitColor * uHit * hitEdge * 0.85;
      col = mix(col, col * vec3(0.8, 0.28, 0.25), uHit * 0.32 * hitEdge);

      // Vignette.
      float vig = smoothstep(0.92, 0.24, dist);
      col *= mix(0.42, 1.0, vig * (0.82 + uVignette * 0.18));

      // Film grain, slightly stronger in shadows.
      float lum = dot(col, vec3(0.299, 0.587, 0.114));
      float grain = hash12(uv * uResolution + fract(uTime) * 173.3) - 0.5;
      col += grain * uGrain * (0.65 + 0.9 * (1.0 - clamp(lum, 0.0, 1.0)));

      // Faint 1px edge tint keeps the frame feeling like a cinematic plate.
      col += vec3(0.004, 0.006, 0.01) * (1.0 - vig);
      gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
    }
  `,
};

export interface PostState {
  aberration: number;
  blur: number;
  flash: number;
  hit: number;
  coolShift: number;
  vignette: number;
}

export class PostFX {
  readonly composer: EffectComposer;
  readonly renderPass: RenderPass;
  readonly bloomPass: UnrealBloomPass | null;
  readonly gradePass: ShaderPass;
  readonly outputPass: OutputPass;
  readonly fxaaPass: FXAAPass | null;
  private renderer: THREE.WebGLRenderer;
  private profile: QualityProfile;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, profile: QualityProfile) {
    this.renderer = renderer;
    this.profile = profile;
    const size = renderer.getSize(new THREE.Vector2());
    const pr = renderer.getPixelRatio();
    // HDR half-float targets power the bloom. Very old GPUs without float render targets
    // fall back to 8-bit so the game still renders (bloom simply has less headroom).
    const hdr =
      renderer.extensions.has("EXT_color_buffer_half_float") ||
      renderer.extensions.has("EXT_color_buffer_float") ||
      renderer.extensions.has("OES_texture_half_float");
    const target = new THREE.WebGLRenderTarget(Math.max(1, Math.floor(size.x * pr)), Math.max(1, Math.floor(size.y * pr)), {
      type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType,
      samples: profile.msaa,
    });
    this.composer = new EffectComposer(renderer, target);
    this.composer.setPixelRatio(pr);
    this.composer.setSize(size.x, size.y);
    this.renderPass = new RenderPass(scene, camera);
    this.bloomPass =
      profile.bloomStrength > 0.001
        ? new UnrealBloomPass(
            new THREE.Vector2(Math.max(1, size.x), Math.max(1, size.y)),
            profile.bloomStrength,
            profile.bloomRadius,
            profile.bloomThreshold,
          )
        : null;
    this.gradePass = new ShaderPass(GradeShader);
    this.outputPass = new OutputPass();
    this.fxaaPass = profile.fxaa && profile.msaa === 0 ? new FXAAPass() : null;
    this.composer.addPass(this.renderPass);
    if (this.bloomPass) this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.gradePass);
    this.composer.addPass(this.outputPass);
    if (this.fxaaPass) this.composer.addPass(this.fxaaPass);
    // The composer sized the bloom to full resolution; shrink its private mip chain so the
    // expensive blur passes run at a fraction of the canvas while the mix stays full-res.
    this.applyBloomScale(size.x, size.y, pr);
  }

  private applyBloomScale(width: number, height: number, pixelRatio: number): void {
    if (!this.bloomPass) return;
    const s = this.profile.bloomScale;
    this.bloomPass.setSize(
      Math.max(8, Math.round(width * pixelRatio * s)),
      Math.max(8, Math.round(height * pixelRatio * s)),
    );
  }

  setSize(width: number, height: number, pixelRatio: number): void {
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(width, height);
    this.applyBloomScale(width, height, pixelRatio);
    const u = this.gradePass.uniforms;
    u.uResolution.value.set(width * pixelRatio, height * pixelRatio);
  }

  setCamera(camera: THREE.Camera): void {
    this.renderPass.camera = camera;
  }

  applyState(time: number, state: PostState): void {
    const u = this.gradePass.uniforms;
    u.uTime.value = time;
    u.uAberration.value = state.aberration;
    u.uBlur.value = state.blur;
    u.uFlash.value = state.flash;
    u.uHit.value = state.hit;
    u.uCoolShift.value = state.coolShift;
    u.uVignette.value = state.vignette;
    if (this.bloomPass) this.bloomPass.strength = this.profile.bloomStrength + state.flash * 0.35 + state.coolShift * 0.12;
  }

  render(dt: number): void {
    this.composer.render(dt);
  }

  dispose(): void {
    this.composer.dispose();
    this.bloomPass?.dispose?.();
  }
}
