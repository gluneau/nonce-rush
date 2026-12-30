import * as THREE from "three";
import { framePoint, sampleFrame, type PathParams, type TrackFrame } from "../track";

const _up = new THREE.Vector3(0, 1, 0);
const _r = new THREE.Vector3();
const _u = new THREE.Vector3();
const _b = new THREE.Vector3();
const _m = new THREE.Matrix4();

export function pathPos(path: PathParams, s: number, x = 0, y = 0, out = new THREE.Vector3()): THREE.Vector3 {
  const p = framePoint(path, s, x, y);
  return out.set(p.x, p.y, p.z);
}

/** Rotation whose local +X=right, +Y=up, -Z=forward. */
export function pathQuat(frame: TrackFrame, out = new THREE.Quaternion()): THREE.Quaternion {
  _r.set(frame.rx, frame.ry, frame.rz);
  _u.set(frame.ux, frame.uy, frame.uz);
  _b.set(-frame.tx, -frame.ty, -frame.tz);
  _m.makeBasis(_r, _u, _b);
  return out.setFromRotationMatrix(_m);
}

export function pathMatrix(path: PathParams, s: number, x = 0, y = 0, out = new THREE.Matrix4()): THREE.Matrix4 {
  const f = sampleFrame(path, s);
  const q = pathQuat(f);
  const p = pathPos(path, s, x, y, new THREE.Vector3());
  return out.compose(p, q, new THREE.Vector3(1, 1, 1));
}

/** Yaw / pitch for a runner heading along the track (roll is added by the caller). */
export function headingAngles(frame: TrackFrame): { yaw: number; pitch: number } {
  return {
    yaw: Math.atan2(-frame.tx, -frame.tz),
    pitch: Math.asin(THREE.MathUtils.clamp(frame.ty, -1, 1)),
  };
}

export { _up as WORLD_UP };
