/**
 * GhostRig — Race Your Ghost.
 * A see-through spectral runner that replays your personal best (or the target Pacer).
 * Purely visual: no collision, no gameplay effect.
 */
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { framePoint, sampleFrame, type TrackData } from "../track";
import { headingAngles } from "./frame";

export class GhostRig {
  readonly group = new THREE.Group();
  private body = new THREE.Group();
  private ring: THREE.Mesh;
  private shellMat: THREE.MeshBasicMaterial;
  private coreMat: THREE.MeshBasicMaterial;
  private ringMat: THREE.MeshBasicMaterial;
  private yaw = 0;
  private pitch = 0;

  constructor() {
    this.shellMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color().setRGB(0.22, 1.05, 1.5),
      transparent: true,
      opacity: 0.15,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.coreMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color().setRGB(0.55, 1.7, 2.2),
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.ringMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color().setRGB(0.3, 1.2, 1.7),
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      this.body.add(m);
      return m;
    };
    // Simplified spectral silhouette of the Block Runner.
    add(new RoundedBoxGeometry(0.42, 0.52, 0.3, 2, 0.07), this.shellMat, 0, 1.28, 0);
    add(new RoundedBoxGeometry(0.3, 0.3, 0.28, 2, 0.08), this.shellMat, 0, 1.68, 0);
    add(new THREE.BoxGeometry(0.24, 0.055, 0.04), this.coreMat, 0, 1.7, -0.145); // visor
    add(new RoundedBoxGeometry(0.3, 0.34, 0.16, 2, 0.05), this.shellMat, 0, 1.34, 0.2); // backpack
    add(new THREE.CylinderGeometry(0.06, 0.06, 0.04, 12), this.coreMat, 0, 1.4, 0.3).rotation.x = Math.PI / 2;
    // Arms
    add(new THREE.CapsuleGeometry(0.07, 0.4, 3, 8), this.shellMat, -0.31, 1.28, 0).rotation.z = 0.2;
    add(new THREE.CapsuleGeometry(0.07, 0.4, 3, 8), this.shellMat, 0.31, 1.28, 0).rotation.z = -0.2;
    // Legs in a mid-stride
    add(new THREE.CapsuleGeometry(0.08, 0.5, 3, 8), this.shellMat, -0.14, 0.52, -0.12).rotation.x = 0.35;
    add(new THREE.CapsuleGeometry(0.08, 0.5, 3, 8), this.shellMat, 0.14, 0.52, 0.12).rotation.x = -0.35;
    // Companion marker ring on the ground
    this.ring = new THREE.Mesh(new THREE.TorusGeometry(0.72, 0.035, 6, 42), this.ringMat);
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = 0.07;
    this.group.add(this.ring);
    this.body.traverse((o) => {
      (o as THREE.Mesh).frustumCulled = false;
      o.renderOrder = 2;
    });
    this.group.add(this.body);
    this.group.visible = false;
  }

  update(
    elapsed: number,
    track: TrackData,
    active: boolean,
    s: number,
    x: number,
    y: number,
    isPacer: boolean,
  ): void {
    this.group.visible = active;
    if (!active) return;
    const f = sampleFrame(track.path, s);
    const p = framePoint(track.path, s, x, y, f);
    this.group.position.set(p.x, p.y, p.z);
    const ang = headingAngles(f);
    this.yaw = ang.yaw;
    this.pitch = ang.pitch;
    this.group.rotation.set(0, this.yaw, 0);
    // Gentle spectral bob + breathing opacity.
    this.body.position.y = Math.sin(elapsed * 5.5) * 0.04;
    this.body.rotation.x = -0.08;
    const pulse = 0.86 + 0.14 * Math.sin(elapsed * 4.2);
    if (isPacer) {
      this.shellMat.color.setRGB(0.85, 0.58, 0.22);
      this.coreMat.color.setRGB(1.4, 1.0, 0.4);
      this.ringMat.color.setRGB(1.0, 0.68, 0.25);
    } else {
      this.shellMat.color.setRGB(0.22, 1.05, 1.5);
      this.coreMat.color.setRGB(0.55, 1.7, 2.2);
      this.ringMat.color.setRGB(0.3, 1.2, 1.7);
    }
    this.shellMat.opacity = 0.14 * pulse;
    this.coreMat.opacity = 0.4 * pulse;
    this.ringMat.opacity = 0.44 * pulse;
    this.ring.rotation.z = elapsed * 0.8;
    const ringScale = 1 + 0.08 * Math.sin(elapsed * 3.6);
    this.ring.scale.set(ringScale, ringScale, 1);
    void this.pitch;
  }

  dispose(): void {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose();
    });
  }
}
