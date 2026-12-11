import * as THREE from 'three';
import { MOTION_PATTERNS, MUSCLE_ENCYCLOPEDIA } from './anatomyData.js';

const RAD2DEG = 180 / Math.PI;

/**
 * 固定解剖学骨骼长度（米），防止摄像头 Z 轴深度噪声导致骨骼忽长忽短、全身乱跳
 */
const RIG_LEN = {
  torso: 0.49,
  shoulderHalf: 0.195,
  hipHalf: 0.105,
  upperArm: 0.30,
  forearm: 0.255,
  hand: 0.11,
  thigh: 0.43,
  shin: 0.41,
  foot: 0.145,
  neckHead: 0.22,
};

function angleAt(a, b, c) {
  const v1 = new THREE.Vector3().subVectors(a, b);
  const v2 = new THREE.Vector3().subVectors(c, b);
  const len = v1.length() * v2.length();
  if (len < 1e-6) return 180;
  const cos = THREE.MathUtils.clamp(v1.dot(v2) / len, -1, 1);
  return Math.acos(cos) * RAD2DEG;
}

function vecAngle(v1, v2) {
  const len = v1.length() * v2.length();
  if (len < 1e-6) return 0;
  const cos = THREE.MathUtils.clamp(v1.dot(v2) / len, -1, 1);
  return Math.acos(cos) * RAD2DEG;
}

function safeDir(from, to, fallback) {
  const d = new THREE.Vector3().subVectors(to, from);
  if (d.lengthSq() < 1e-5) return fallback.clone();
  return d.normalize();
}

/**
 * One-Euro 自适应低通滤波器（图形学/VR 动捕标准：静止稳、快速零延迟）
 */
class OneEuroFilter3D {
  constructor(minCutoff = 1.35, beta = 4.5, dCutoff = 1.0, deadband = 0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.deadband = deadband;
    this.xPrev = null;
    this.dxPrev = new THREE.Vector3();
  }

  _alpha(cutoff, dt) {
    const tau = 1.0 / (2 * Math.PI * cutoff);
    return 1.0 / (1.0 + tau / Math.max(0.004, dt));
  }

  filter(x, dt) {
    if (!this.xPrev) {
      this.xPrev = x.clone();
      this.dxPrev.set(0, 0, 0);
      return x.clone();
    }
    const safeDt = Math.max(0.004, Math.min(dt, 0.1));
    // 仅抑制极微小浮点噪声（不锁死真实慢速移动）
    const dist = x.distanceTo(this.xPrev);
    const dx = dist < this.deadband
      ? new THREE.Vector3(0, 0, 0)
      : x.clone().sub(this.xPrev).divideScalar(safeDt);
    const aD = this._alpha(this.dCutoff, safeDt);
    this.dxPrev.lerp(dx, aD);

    const speed = this.dxPrev.length();
    const cutoff = this.minCutoff + this.beta * speed;
    const aX = this._alpha(cutoff, safeDt);

    this.xPrev.lerp(x, aX);
    return this.xPrev.clone();
  }
}

/**
 * 解剖学关节自由度（ROM）限位 + 躯干胶囊防穿模 + 恒定骨长 FK 重建
 * - 肩关节：限制过度后伸穿背（z >= -0.46）
 * - 肘关节：强制限制夹角在 35°~178° 之间，绝不反折超伸
 * - 躯干防穿模：将误入胸廓/腹腔的肘和腕平滑推回体表外侧
 */
function applyAnatomicalConstraints(joints) {
  const shoulderC = new THREE.Vector3().addVectors(joints.shoulderL, joints.shoulderR).multiplyScalar(0.5);
  const pelvisC = new THREE.Vector3().addVectors(joints.hipL, joints.hipR).multiplyScalar(0.5);
  const seg = shoulderC.clone().sub(pelvisC);
  const segLenSq = Math.max(1e-5, seg.lengthSq());

  const pushOutTorso = (pt, minRadius) => {
    const t = THREE.MathUtils.clamp(pt.clone().sub(pelvisC).dot(seg) / segLenSq, 0.08, 0.96);
    const closest = pelvisC.clone().addScaledVector(seg, t);
    const diff = pt.clone().sub(closest);
    const dist = diff.length();
    if (dist < minRadius) {
      if (dist < 1e-4) diff.set(0, 0, 1);
      else diff.divideScalar(dist);
      pt.copy(closest).addScaledVector(diff, minRadius);
    }
  };

  const constrainArm = (sh, el, wr, hd, sideSign) => {
    // 1. 肩关节防后伸穿背
    const uDir = safeDir(sh, el, new THREE.Vector3(sideSign * 0.12, -0.98, 0.08));
    if (uDir.z < -0.46) {
      uDir.z = -0.46;
      uDir.normalize();
    }
    el.copy(sh).addScaledVector(uDir, RIG_LEN.upperArm);
    pushOutTorso(el, 0.18);
    const uDirFinal = safeDir(sh, el, uDir);
    if (uDirFinal.z < -0.46) {
      uDirFinal.z = -0.46;
      uDirFinal.normalize();
    }
    el.copy(sh).addScaledVector(uDirFinal, RIG_LEN.upperArm);

    // 2. 肘关节生理夹角限制（只允许 35° ~ 178° 弯曲，禁止过伸反折）
    const fDir = safeDir(el, wr, uDirFinal);
    // uDirFinal.dot(fDir) = cos(180° - elbowAngle)
    // 当肘夹角 = 35° 时，dot = cos(145°) ≈ -0.819；肘夹角 = 178° 时，dot = cos(2°) ≈ 0.999
    // 若 fDir 朝向过于折回（dot < -0.82）说明过度折叠穿模，将其钳位回 35° 圆锥表面
    const dot = uDirFinal.dot(fDir);
    if (dot < -0.82) {
      const perp = fDir.clone().addScaledVector(uDirFinal, -dot);
      if (perp.lengthSq() < 1e-4) perp.set(0, 0, 1);
      else perp.normalize();
      // cos(145°) = -0.82, sin(145°) = 0.572
      fDir.copy(uDirFinal).multiplyScalar(-0.82).addScaledVector(perp, 0.572).normalize();
    }
    wr.copy(el).addScaledVector(fDir, RIG_LEN.forearm);
    pushOutTorso(wr, 0.165);
    const fDirFinal = safeDir(el, wr, fDir);
    wr.copy(el).addScaledVector(fDirFinal, RIG_LEN.forearm);

    const hDir = safeDir(wr, hd, fDirFinal);
    hd.copy(wr).addScaledVector(hDir, RIG_LEN.hand);
  };

  constrainArm(joints.shoulderL, joints.elbowL, joints.wristL, joints.handL, 1);
  constrainArm(joints.shoulderR, joints.elbowR, joints.wristR, joints.handR, -1);
  return joints;
}

/**
 * 判断关键点是否真实处于摄像头画面内且置信度可靠（主要用在下肢判断）
 */
function isPointInFrame(lm2D, worldLm, idx, minVis = 0.55) {
  if (!lm2D || !lm2D[idx] || !worldLm || !worldLm[idx]) return false;
  const p2 = lm2D[idx];
  const pw = worldLm[idx];
  const vis = p2.visibility ?? pw.visibility ?? 1;
  return vis >= minVis && p2.x > 0.01 && p2.x < 0.99 && p2.y > 0.01 && p2.y < 0.96;
}

function getVis(lm2D, worldLm, idx) {
  const p2v = lm2D && lm2D[idx] ? lm2D[idx].visibility : undefined;
  const pwv = worldLm && worldLm[idx] ? worldLm[idx].visibility : undefined;
  return p2v ?? pwv ?? 1;
}

let _smoothedMeterPerUnit = null;

/**
 * 混合重建（Hybrid 2D-XY + World-Z）：
 * - X/Y 直接取高精度 landmarks2D（乘以画面宽高比），保证 3D 骨骼的举手高度、屈肘角度与摄像头画面 100% 一致
 * - Z 深度差取 worldLandmarks 的米制相对深度，既能真实反映向前伸手，又彻底消除 2D 深度畸变
 * - 带标尺平滑、桌面遮挡与防穿模保护，坐姿半身追踪稳固优雅
 */
export function convertMediaPipeWorldToJoints(
  worldLandmarks,
  landmarks2D = null,
  { mirror = true, handOrientations = null, aspect = 4 / 3 } = {}
) {
  if (!worldLandmarks || worldLandmarks.length < 33) return null;

  const shoulderReady =
    !landmarks2D || (getVis(landmarks2D, worldLandmarks, 11) >= 0.35 && getVis(landmarks2D, worldLandmarks, 12) >= 0.35);
  if (!shoulderReady) return null;

  let meterPerUnit = _smoothedMeterPerUnit || 1.0;
  if (landmarks2D && landmarks2D.length >= 33) {
    const dx2 = (landmarks2D[11].x - landmarks2D[12].x) * aspect;
    const dy2 = landmarks2D[11].y - landmarks2D[12].y;
    const span2D = Math.hypot(dx2, dy2);
    if (span2D > 0.08) {
      const targetScale = THREE.MathUtils.clamp(0.39 / span2D, 0.5, 2.6);
      _smoothedMeterPerUnit = _smoothedMeterPerUnit
        ? THREE.MathUtils.lerp(_smoothedMeterPerUnit, targetScale, 0.12)
        : targetScale;
      meterPerUnit = _smoothedMeterPerUnit;
    }
  }

  const getRelVec = (fromIdx, toIdx, zScale = 0.85) => {
    const wf = worldLandmarks[fromIdx];
    const wt = worldLandmarks[toIdx];
    const dz = -(wt.z - wf.z) * zScale;

    if (landmarks2D && landmarks2D.length >= 33) {
      const df = landmarks2D[fromIdx];
      const dt = landmarks2D[toIdx];
      const dx = (dt.x - df.x) * aspect * meterPerUnit;
      const dy = -(dt.y - df.y) * meterPerUnit;
      return new THREE.Vector3(mirror ? -dx : dx, dy, dz);
    }
    return new THREE.Vector3(mirror ? -(wt.x - wf.x) : (wt.x - wf.x), -(wt.y - wf.y), dz);
  };

  const L = mirror
    ? { sh: 12, el: 14, wr: 16, hd: 20, hp: 24, kn: 26, an: 28, ft: 32, ear: 8 }
    : { sh: 11, el: 13, wr: 15, hd: 19, hp: 23, kn: 25, an: 27, ft: 31, ear: 7 };
  const R = mirror
    ? { sh: 11, el: 13, wr: 15, hd: 19, hp: 23, kn: 25, an: 27, ft: 31, ear: 7 }
    : { sh: 12, el: 14, wr: 16, hd: 20, hp: 24, kn: 26, an: 28, ft: 32, ear: 8 };

  const hasFullLowerBody =
    isPointInFrame(landmarks2D, worldLandmarks, 23, 0.62) &&
    isPointInFrame(landmarks2D, worldLandmarks, 24, 0.62) &&
    isPointInFrame(landmarks2D, worldLandmarks, 25, 0.58) &&
    isPointInFrame(landmarks2D, worldLandmarks, 26, 0.58);

  const standHipY = 0.055 + RIG_LEN.thigh + RIG_LEN.shin - 0.02;

  let pelvisC;
  let hipL;
  let hipR;
  let kneeL;
  let kneeR;
  let ankleL;
  let ankleR;
  let footL;
  let footR;
  let torsoUp;
  let torsoRight;

  const shVec = getRelVec(R.sh, L.sh, 0.55);
  torsoRight = shVec.lengthSq() > 1e-4 ? shVec.normalize() : new THREE.Vector3(1, 0, 0);
  if (!hasFullLowerBody) {
    torsoRight.y = THREE.MathUtils.clamp(torsoRight.y, -0.32, 0.32);
    torsoRight.z = THREE.MathUtils.clamp(torsoRight.z, -0.45, 0.45);
    torsoRight.normalize();
  }

  if (hasFullLowerBody) {
    const rawHipMidToShMid = getRelVec(L.hp, L.sh, 0.6).add(getRelVec(R.hp, R.sh, 0.6)).multiplyScalar(0.5);
    torsoUp = rawHipMidToShMid.lengthSq() > 1e-4 ? rawHipMidToShMid.normalize() : new THREE.Vector3(0, 1, 0);

    const thighDirL = getRelVec(L.hp, L.kn, 0.65).normalize();
    const shinDirL = getRelVec(L.kn, L.an, 0.65).normalize();
    const thighDirR = getRelVec(R.hp, R.kn, 0.65).normalize();
    const shinDirR = getRelVec(R.kn, R.an, 0.65).normalize();

    const tmpHipL = torsoRight.clone().multiplyScalar(RIG_LEN.hipHalf);
    const tmpHipR = torsoRight.clone().multiplyScalar(-RIG_LEN.hipHalf);
    const tmpKneeL = tmpHipL.clone().addScaledVector(thighDirL, RIG_LEN.thigh);
    const tmpKneeR = tmpHipR.clone().addScaledVector(thighDirR, RIG_LEN.thigh);
    const tmpAnkL = tmpKneeL.clone().addScaledVector(shinDirL, RIG_LEN.shin);
    const tmpAnkR = tmpKneeR.clone().addScaledVector(shinDirR, RIG_LEN.shin);

    const lowestAnkleY = Math.min(tmpAnkL.y, tmpAnkR.y);
    pelvisC = new THREE.Vector3(0, 0.055 - lowestAnkleY, 0);
    hipL = pelvisC.clone().add(tmpHipL);
    hipR = pelvisC.clone().add(tmpHipR);
    kneeL = pelvisC.clone().add(tmpKneeL);
    kneeR = pelvisC.clone().add(tmpKneeR);
    ankleL = pelvisC.clone().add(tmpAnkL);
    ankleR = pelvisC.clone().add(tmpAnkR);

    const footDirL = getRelVec(L.an, L.ft, 0.65);
    footDirL.y = Math.min(-0.1, footDirL.y);
    footDirL.normalize();
    const footDirR = getRelVec(R.an, R.ft, 0.65);
    footDirR.y = Math.min(-0.1, footDirR.y);
    footDirR.normalize();
    footL = ankleL.clone().addScaledVector(footDirL, RIG_LEN.foot);
    footR = ankleR.clone().addScaledVector(footDirR, RIG_LEN.foot);
  } else {
    const leanX = THREE.MathUtils.clamp(-torsoRight.y * 0.55, -0.25, 0.25);
    torsoUp = new THREE.Vector3(leanX, 1, 0).normalize();

    pelvisC = new THREE.Vector3(0, standHipY, 0);
    hipL = new THREE.Vector3(RIG_LEN.hipHalf, standHipY, 0);
    hipR = new THREE.Vector3(-RIG_LEN.hipHalf, standHipY, 0);
    kneeL = new THREE.Vector3(RIG_LEN.hipHalf + 0.02, 0.055 + RIG_LEN.shin, 0.02);
    kneeR = new THREE.Vector3(-RIG_LEN.hipHalf - 0.02, 0.055 + RIG_LEN.shin, 0.02);
    ankleL = new THREE.Vector3(RIG_LEN.hipHalf + 0.03, 0.055, 0);
    ankleR = new THREE.Vector3(-RIG_LEN.hipHalf - 0.03, 0.055, 0);
    footL = new THREE.Vector3(RIG_LEN.hipHalf + 0.04, 0.032, RIG_LEN.foot);
    footR = new THREE.Vector3(-RIG_LEN.hipHalf - 0.04, 0.032, RIG_LEN.foot);
  }

  const shoulderC = pelvisC.clone().addScaledVector(torsoUp, RIG_LEN.torso);
  const shoulderL = shoulderC.clone().addScaledVector(torsoRight, RIG_LEN.shoulderHalf);
  const shoulderR = shoulderC.clone().addScaledVector(torsoRight, -RIG_LEN.shoulderHalf);

  // 头部朝向（混合鼻尖与双耳相对肩中点方向，并限制极端歪头角避免单耳遮挡抖动）
  const shToHead = getRelVec(L.sh, 0, 0.45).add(getRelVec(R.sh, 0, 0.45)).multiplyScalar(0.5);
  const headDir = shToHead.lengthSq() > 1e-4 ? shToHead.normalize() : torsoUp.clone();
  headDir.x = THREE.MathUtils.clamp(headDir.x, -0.52, 0.52);
  headDir.y = Math.max(0.45, headDir.y);
  headDir.normalize();
  const head = shoulderC.clone().addScaledVector(headDir, RIG_LEN.neckHead);
  const earToNose = getRelVec(L.ear, 0, 0.6).add(getRelVec(R.ear, 0, 0.6)).multiplyScalar(0.5);
  const noseDir = earToNose.lengthSq() > 1e-4 ? earToNose.normalize() : new THREE.Vector3(0, 0, 1);
  noseDir.z = Math.max(0.25, noseDir.z);
  noseDir.normalize();
  const nose = head.clone().addScaledVector(noseDir, 0.11);

  const buildArm = (shIdx, elIdx, wrIdx, hdIdx, shPos, sideSign, handOrient) => {
    const elVis = getVis(landmarks2D, worldLandmarks, elIdx);
    const wrVis = getVis(landmarks2D, worldLandmarks, wrIdx);
    // 坐姿时肘部常靠近画面底边，仅在置信度极低时回退 2-Bone IK，避免边界来回跳变
    const elInView = !landmarks2D || elVis >= 0.12;
    const wrInView = !landmarks2D || wrVis >= 0.15;

    let elbow;
    let wrist;
    let foreDir;

    if (!elInView && wrInView) {
      // 肘部彻底丢失且手腕可见时：用 2-Bone IK 从手腕位置反推自然肘部
      const shToWr = getRelVec(shIdx, wrIdx, 0.62);
      shToWr.z = Math.max(shToWr.z, 0.2);
      const a = RIG_LEN.upperArm;
      const b = RIG_LEN.forearm;
      const d = THREE.MathUtils.clamp(shToWr.length(), 0.14, a + b - 0.004);
      const dir = shToWr.clone().normalize();
      const proj = (a * a + d * d - b * b) / (2 * d);
      const h = Math.sqrt(Math.max(0.0001, a * a - proj * proj));
      const rawBend = new THREE.Vector3(sideSign * 0.42, -0.88, -0.18);
      const bendOrtho = rawBend.sub(dir.clone().multiplyScalar(rawBend.dot(dir)));
      if (bendOrtho.lengthSq() < 1e-4) bendOrtho.set(sideSign, -1, 0);
      bendOrtho.normalize();

      elbow = shPos.clone().addScaledVector(dir, proj).addScaledVector(bendOrtho, h);
      wrist = shPos.clone().addScaledVector(dir, d);
      foreDir = wrist.clone().sub(elbow).normalize();
    } else {
      const upperVec = getRelVec(shIdx, elIdx, 0.55);
      const upperDir = elInView && upperVec.lengthSq() > 1e-4
        ? upperVec.normalize()
        : new THREE.Vector3(sideSign * 0.14, -0.98, 0.06).normalize();
      elbow = shPos.clone().addScaledVector(upperDir, RIG_LEN.upperArm);

      const foreVec = getRelVec(elIdx, wrIdx, 0.58);
      foreDir = wrInView && foreVec.lengthSq() > 1e-4
        ? foreVec.normalize()
        : new THREE.Vector3(sideSign * 0.06, -0.98, 0.12).normalize();
      wrist = elbow.clone().addScaledVector(foreDir, RIG_LEN.forearm);
    }

    const handVec = getRelVec(wrIdx, hdIdx, 0.55);
    const handDir = handOrient && handOrient.handDir
      ? new THREE.Vector3(handOrient.handDir.x, handOrient.handDir.y, handOrient.handDir.z).normalize()
      : (wrInView && handVec.lengthSq() > 1e-4 ? handVec.normalize() : foreDir);
    const hand = wrist.clone().addScaledVector(handDir, RIG_LEN.hand);
    const palmNormal = handOrient && handOrient.palmNormal
      ? new THREE.Vector3(handOrient.palmNormal.x, handOrient.palmNormal.y, handOrient.palmNormal.z).normalize()
      : null;
    return { elbow, wrist, hand, palmNormal };
  };

  const armL = buildArm(L.sh, L.el, L.wr, L.hd, shoulderL, 1, handOrientations && handOrientations.L);
  const armR = buildArm(R.sh, R.el, R.wr, R.hd, shoulderR, -1, handOrientations && handOrientations.R);

  return {
    head,
    nose,
    earL: head.clone().addScaledVector(torsoRight, 0.08),
    earR: head.clone().addScaledVector(torsoRight, -0.08),
    shoulderL,
    shoulderR,
    elbowL: armL.elbow,
    elbowR: armR.elbow,
    wristL: armL.wrist,
    wristR: armR.wrist,
    handL: armL.hand,
    handR: armR.hand,
    palmNormalL: armL.palmNormal,
    palmNormalR: armR.palmNormal,
    hipL,
    hipR,
    kneeL,
    kneeR,
    ankleL,
    ankleR,
    footL,
    footR,
  };
}

export class BiomechanicsEngine {
  constructor() {
    this.smoothedJoints = null;
    this.oneEuroFilters = {};
    this.prevAngles = null;
    this.smoothedVel = {};
    this.activePatternId = 'standing_neutral';
    this.patternHoldTimer = 0;
  }

  reset() {
    this.smoothedJoints = null;
    this.oneEuroFilters = {};
    this.prevAngles = null;
    this.smoothedVel = {};
  }

  /**
   * 摄像头模式使用 One-Euro 滤波 + 躯干防穿模碰撞约束；演示模式直通高响应平滑
   */
  smoothJoints(rawJoints, alpha = 0.24, isCamera = false, dt = 1 / 60) {
    if (!rawJoints) return this.smoothedJoints;
    if (!this.smoothedJoints) {
      this.smoothedJoints = {};
      Object.entries(rawJoints).forEach(([k, v]) => {
        if (v) this.smoothedJoints[k] = v.clone ? v.clone() : v;
      });
      return this.smoothedJoints;
    }

    Object.entries(rawJoints).forEach(([k, v]) => {
      if (!v) return;
      if (k.endsWith('Override') || k === 'bodyQuat' || k === 'isAirborne' || k === 'flipPhysics') {
        this.smoothedJoints[k] = v.clone ? v.clone() : v;
        return;
      }
      if (!this.smoothedJoints[k]) {
        this.smoothedJoints[k] = v.clone();
        return;
      }

      if (isCamera && v.isVector3) {
        // 腕/肘/手由下方单重 FK 方向滤波器负责，这里只过滤躯干/头部/手掌法向，避免二重滤波滞后
        if (k.startsWith('elbow') || k.startsWith('wrist') || k.startsWith('hand')) {
          return;
        }
        if (!this.oneEuroFilters[k]) {
          const isNormal = k.startsWith('palm');
          this.oneEuroFilters[k] = new OneEuroFilter3D(isNormal ? 1.5 : 1.35, isNormal ? 4.2 : 4.5, 1.0, 0);
        }
        const filtered = this.oneEuroFilters[k].filter(v, dt);
        if (k.startsWith('palm')) filtered.normalize();
        this.smoothedJoints[k].copy(filtered);
      } else {
        const cur = this.smoothedJoints[k];
        const delta = cur.distanceTo(v);
        const adaptiveAlpha = THREE.MathUtils.clamp(alpha + delta * 1.4, alpha, 0.9);
        cur.lerp(v, adaptiveAlpha);
      }
    });

    if (isCamera) {
      // FK 方向向量过滤重建：直接用过滤后的方向 + 恒定骨长重建肘腕手，彻底消除挥臂拉扯感
      const fkFilterDir = (key, vec, fallback) => {
        const dir = vec.lengthSq() > 1e-5 ? vec.clone().normalize() : fallback.clone();
        if (!this.oneEuroFilters[key]) {
          this.oneEuroFilters[key] = new OneEuroFilter3D(1.6, 5.5, 1.0, 0);
        }
        return this.oneEuroFilters[key].filter(dir, dt).normalize();
      };

      const j = this.smoothedJoints;
      const uDirL = fkFilterDir('fk_uL', rawJoints.elbowL.clone().sub(rawJoints.shoulderL), new THREE.Vector3(0.1, -1, 0));
      const fDirL = fkFilterDir('fk_fL', rawJoints.wristL.clone().sub(rawJoints.elbowL), uDirL);
      const hDirL = fkFilterDir('fk_hL', rawJoints.handL.clone().sub(rawJoints.wristL), fDirL);
      j.elbowL.copy(j.shoulderL).addScaledVector(uDirL, RIG_LEN.upperArm);
      j.wristL.copy(j.elbowL).addScaledVector(fDirL, RIG_LEN.forearm);
      j.handL.copy(j.wristL).addScaledVector(hDirL, RIG_LEN.hand);

      const uDirR = fkFilterDir('fk_uR', rawJoints.elbowR.clone().sub(rawJoints.shoulderR), new THREE.Vector3(-0.1, -1, 0));
      const fDirR = fkFilterDir('fk_fR', rawJoints.wristR.clone().sub(rawJoints.elbowR), uDirR);
      const hDirR = fkFilterDir('fk_hR', rawJoints.handR.clone().sub(rawJoints.wristR), fDirR);
      j.elbowR.copy(j.shoulderR).addScaledVector(uDirR, RIG_LEN.upperArm);
      j.wristR.copy(j.elbowR).addScaledVector(fDirR, RIG_LEN.forearm);
      j.handR.copy(j.wristR).addScaledVector(hDirR, RIG_LEN.hand);

      applyAnatomicalConstraints(j);
    }
    return this.smoothedJoints;
  }

  analyze(joints, dt = 1 / 60, forcedPatternId = null, options = {}) {
    if (!joints) return null;
    const { gravityG = 1.0, dumbbellKg = 5 } = options || {};
    const safeDt = Math.max(0.008, Math.min(dt, 0.1));

    const shoulderC = new THREE.Vector3().addVectors(joints.shoulderL, joints.shoulderR).multiplyScalar(0.5);
    const hipC = new THREE.Vector3().addVectors(joints.hipL, joints.hipR).multiplyScalar(0.5);
    const torsoUp = joints.torsoUpOverride
      ? joints.torsoUpOverride.clone().normalize()
      : shoulderC.clone().sub(hipC).normalize();
    const torsoDown = torsoUp.clone().negate();

    const elbowL = angleAt(joints.shoulderL, joints.elbowL, joints.wristL);
    const elbowR = angleAt(joints.shoulderR, joints.elbowR, joints.wristR);

    const upperArmL = joints.elbowL.clone().sub(joints.shoulderL);
    const upperArmR = joints.elbowR.clone().sub(joints.shoulderR);
    const shoulderL = vecAngle(torsoDown, upperArmL);
    const shoulderR = vecAngle(torsoDown, upperArmR);

    const kneeL = angleAt(joints.hipL, joints.kneeL, joints.ankleL);
    const kneeR = angleAt(joints.hipR, joints.kneeR, joints.ankleR);

    const hipL = angleAt(shoulderC, joints.hipL, joints.kneeL);
    const hipR = angleAt(shoulderC, joints.hipR, joints.kneeR);

    const trunkLean = vecAngle(new THREE.Vector3(0, 1, 0), torsoUp);

    const wristAboveShoulder =
      joints.wristL.y > joints.shoulderL.y + 0.08 || joints.wristR.y > joints.shoulderR.y + 0.08;
    const elbowBehindTorso =
      joints.elbowL.z - joints.shoulderL.z < -0.07 || joints.elbowR.z - joints.shoulderR.z < -0.07;

    const angles = {
      elbowL,
      elbowR,
      shoulderL,
      shoulderR,
      kneeL,
      kneeR,
      hipL,
      hipR,
      trunkLean,
    };

    const vel = {};
    if (!this.prevAngles) {
      Object.keys(angles).forEach((k) => {
        vel[k] = 0;
        this.smoothedVel[k] = 0;
      });
    } else {
      Object.keys(angles).forEach((k) => {
        const rawV = (angles[k] - this.prevAngles[k]) / safeDt;
        this.smoothedVel[k] = THREE.MathUtils.lerp(this.smoothedVel[k] || 0, rawV, 0.25);
        vel[k] = this.smoothedVel[k];
      });
    }
    this.prevAngles = { ...angles };

    const avgElbow = (elbowL + elbowR) * 0.5;
    const avgKnee = (kneeL + kneeR) * 0.5;
    const minElbow = Math.min(elbowL, elbowR);
    const maxShoulder = Math.max(shoulderL, shoulderR);

    let detected = forcedPatternId || 'standing_neutral';
    if (!forcedPatternId) {
      if (avgKnee < 146) {
        detected = 'squat';
      } else if (trunkLean > 24 && (minElbow < 138 || elbowBehindTorso)) {
        detected = 'bent_row';
      } else if (maxShoulder > 108 && wristAboveShoulder) {
        detected = 'overhead_press';
      } else if (maxShoulder > 38 && avgElbow > 125) {
        detected = 'lateral_raise';
      } else if (minElbow < 142 && maxShoulder < 65) {
        detected = 'bicep_curl';
      } else if (maxShoulder > 42) {
        detected = 'lateral_raise';
      } else {
        detected = 'standing_neutral';
      }

      if (detected !== this.activePatternId) {
        this.patternHoldTimer += safeDt;
        if (this.patternHoldTimer > 0.18) {
          this.activePatternId = detected;
          this.patternHoldTimer = 0;
        }
      } else {
        this.patternHoldTimer = 0;
      }
      detected = this.activePatternId;
    } else {
      this.activePatternId = forcedPatternId;
    }

    const muscles = {};
    const setMuscle = (key, activation, state) => {
      const clamped = THREE.MathUtils.clamp(activation, 0, 1);
      muscles[key] = {
        activation: clamped,
        state: clamped < 0.12 ? 'rest' : state,
      };
    };

    const solveSide = (s) => {
      const el = s === 'L' ? elbowL : elbowR;
      const elVel = s === 'L' ? vel.elbowL : vel.elbowR;
      const sh = s === 'L' ? shoulderL : shoulderR;
      const shVel = s === 'L' ? vel.shoulderL : vel.shoulderR;
      const kn = s === 'L' ? kneeL : kneeR;
      const knVel = s === 'L' ? vel.kneeL : vel.kneeR;
      const hp = s === 'L' ? hipL : hipR;
      const hpVel = s === 'L' ? vel.hipL : vel.hipR;

      const elbowFlex = THREE.MathUtils.clamp((168 - el) / 118, 0, 1);
      const shoulderLift = THREE.MathUtils.clamp((sh - 14) / 115, 0, 1);
      const kneeFlex = THREE.MathUtils.clamp((170 - kn) / 88, 0, 1);
      const hipFlex = THREE.MathUtils.clamp((170 - hp) / 85, 0, 1);
      const leanFactor = THREE.MathUtils.clamp((trunkLean - 10) / 42, 0, 1);

      // —— 俯卧撑与高抬腿跑专项生理发力解算（优先判定，避免通用屈肘误判为肱二头肌主导） ——
      if (detected === 'push_up') {
        const pushState = elVel > 8 ? 'concentric' : elVel < -8 ? 'eccentric' : 'isometric';
        const pushAct = THREE.MathUtils.clamp(0.36 + elbowFlex * 0.64, 0, 1);
        setMuscle(`pectoralis_${s}`, pushAct, pushState);
        setMuscle(`triceps_${s}`, pushAct * 0.94, pushState);
        setMuscle(`deltoid_${s}`, 0.35 + elbowFlex * 0.45, pushState);
        setMuscle(`biceps_${s}`, 0.14, 'rest');
        setMuscle(`forearm_${s}`, 0.35, 'isometric');
        setMuscle(`abs_${s}`, 0.86, 'isometric');
        setMuscle(`erector_${s}`, 0.72, 'isometric');
        setMuscle(`quadriceps_${s}`, 0.62, 'isometric');
        setMuscle(`glutes_${s}`, 0.58, 'isometric');
        setMuscle(`trapezius_${s}`, 0.25, 'isometric');
        setMuscle(`latissimus_${s}`, 0.16, 'rest');
        setMuscle(`hamstrings_${s}`, 0.22, 'isometric');
        setMuscle(`calves_${s}`, 0.35, 'isometric');
        return;
      }

      if (detected === 'high_knee_run') {
        const lift = kneeFlex;
        setMuscle(`quadriceps_${s}`, 0.32 + lift * 0.68, knVel < -8 ? 'concentric' : 'eccentric');
        setMuscle(`glutes_${s}`, 0.35 + (1 - lift) * 0.55, knVel > 8 ? 'concentric' : 'isometric');
        setMuscle(`calves_${s}`, 0.40 + (1 - lift) * 0.50, 'concentric');
        setMuscle(`hamstrings_${s}`, 0.32 + lift * 0.48, 'concentric');
        setMuscle(`abs_${s}`, 0.45 + lift * 0.42, 'concentric');
        setMuscle(`deltoid_${s}`, 0.35 + shoulderLift * 0.45, 'concentric');
        return;
      }

      if (detected === 'overhead_press' || (sh > 95 && elVel > 12)) {
        const triAct = THREE.MathUtils.clamp(0.32 + shoulderLift * 0.55 + Math.abs(elVel) * 0.004, 0, 1);
        const triState = elVel > 8 ? 'concentric' : elVel < -8 ? 'eccentric' : 'isometric';
        setMuscle(`triceps_${s}`, triAct, triState);
        setMuscle(`biceps_${s}`, 0.22 + elbowFlex * 0.2, elVel > 8 ? 'eccentric' : 'isometric');
      } else if (elbowFlex > 0.12 || Math.abs(elVel) > 15) {
        const biAct = THREE.MathUtils.clamp(0.24 + elbowFlex * 0.68 + Math.abs(elVel) * 0.0035, 0, 1);
        const biState = elVel < -8 ? 'concentric' : elVel > 8 ? 'eccentric' : 'isometric';
        setMuscle(`biceps_${s}`, biAct, biState);
        const triAct = THREE.MathUtils.clamp(0.18 + elbowFlex * 0.28, 0, 0.55);
        const triState = elVel < -8 ? 'eccentric' : elVel > 8 ? 'concentric' : 'rest';
        setMuscle(`triceps_${s}`, triAct, triState);
      } else {
        setMuscle(`biceps_${s}`, 0.05, 'rest');
        setMuscle(`triceps_${s}`, 0.05, 'rest');
      }

      const forearmAct = THREE.MathUtils.clamp(elbowFlex * 0.55 + shoulderLift * 0.22, 0, 0.82);
      setMuscle(`forearm_${s}`, forearmAct, forearmAct > 0.2 ? 'isometric' : 'rest');

      if (shoulderLift > 0.14 || Math.abs(shVel) > 15) {
        const torqueBoost = Math.sin(THREE.MathUtils.clamp((sh / 180) * Math.PI, 0, Math.PI));
        const deltAct = THREE.MathUtils.clamp(0.22 + shoulderLift * 0.58 + torqueBoost * 0.25, 0, 1);
        const deltState = shVel > 8 ? 'concentric' : shVel < -8 ? 'eccentric' : 'isometric';
        setMuscle(`deltoid_${s}`, deltAct, deltState);
      } else {
        setMuscle(`deltoid_${s}`, 0.06, 'rest');
      }

      if (detected === 'bent_row') {
        const trapAct = THREE.MathUtils.clamp(0.28 + elbowFlex * 0.65, 0, 1);
        const trapState = elVel < -6 ? 'concentric' : elVel > 6 ? 'eccentric' : 'isometric';
        setMuscle(`trapezius_${s}`, trapAct, trapState);
      } else if (sh > 55) {
        const trapAct = THREE.MathUtils.clamp(((sh - 50) / 100) * 0.85, 0, 0.92);
        const trapState = shVel > 8 ? 'concentric' : shVel < -8 ? 'eccentric' : 'isometric';
        setMuscle(`trapezius_${s}`, trapAct, trapState);
      } else {
        setMuscle(`trapezius_${s}`, 0.08, 'rest');
      }

      if (detected === 'bent_row') {
        const latAct = THREE.MathUtils.clamp(0.30 + elbowFlex * 0.68, 0, 1);
        const latState = elVel < -6 ? 'concentric' : elVel > 6 ? 'eccentric' : 'isometric';
        setMuscle(`latissimus_${s}`, latAct, latState);
        setMuscle(`pectoralis_${s}`, 0.18 + elbowFlex * 0.15, elVel < -6 ? 'eccentric' : 'rest');
      } else if (detected === 'overhead_press' || sh > 80) {
        setMuscle(`pectoralis_${s}`, 0.24 + shoulderLift * 0.28, shVel > 8 ? 'concentric' : 'eccentric');
        setMuscle(`latissimus_${s}`, 0.2 + shoulderLift * 0.22, shVel > 8 ? 'eccentric' : 'concentric');
      } else if (detected === 'wing_chun') {
        const extL = elVel > 12;
        setMuscle(`pectoralis_${s}`, 0.35 + (1 - elbowFlex) * 0.45, extL ? 'concentric' : 'isometric');
        setMuscle(`triceps_${s}`, 0.40 + (1 - elbowFlex) * 0.55, elVel > 10 ? 'concentric' : 'eccentric');
        setMuscle(`latissimus_${s}`, 0.18, 'isometric');
      } else if (detected === 'lateral_raise' || detected === 'hiphop_wave') {
        setMuscle(`latissimus_${s}`, 0.16 + shoulderLift * 0.25, shVel > 8 ? 'eccentric' : 'concentric');
        setMuscle(`pectoralis_${s}`, 0.1, 'rest');
      } else {
        setMuscle(`latissimus_${s}`, 0.06, 'rest');
        setMuscle(`pectoralis_${s}`, 0.06, 'rest');
      }

      if (kneeFlex > 0.15 || Math.abs(knVel) > 15) {
        const quadAct = THREE.MathUtils.clamp(0.28 + kneeFlex * 0.72, 0, 1);
        const legState = knVel > 8 ? 'concentric' : knVel < -8 ? 'eccentric' : 'isometric';
        setMuscle(`quadriceps_${s}`, quadAct, legState);

        const gluteAct = THREE.MathUtils.clamp(0.26 + Math.max(kneeFlex, hipFlex) * 0.7, 0, 1);
        const gluteState = hpVel > 8 || knVel > 8 ? 'concentric' : hpVel < -8 || knVel < -8 ? 'eccentric' : 'isometric';
        setMuscle(`glutes_${s}`, gluteAct, gluteState);

        const hamAct = THREE.MathUtils.clamp(0.2 + hipFlex * 0.55, 0, 0.85);
        setMuscle(`hamstrings_${s}`, hamAct, gluteState);

        setMuscle(`calves_${s}`, 0.22 + kneeFlex * 0.35, 'isometric');
      } else if (leanFactor > 0.28) {
        setMuscle(`hamstrings_${s}`, 0.35 + leanFactor * 0.45, 'isometric');
        setMuscle(`glutes_${s}`, 0.32 + leanFactor * 0.42, 'isometric');
        setMuscle(`quadriceps_${s}`, 0.16, 'isometric');
        setMuscle(`calves_${s}`, 0.18, 'isometric');
      } else {
        setMuscle(`quadriceps_${s}`, 0.08, 'rest');
        setMuscle(`glutes_${s}`, 0.07, 'rest');
        setMuscle(`hamstrings_${s}`, 0.06, 'rest');
        setMuscle(`calves_${s}`, 0.14, 'isometric');
      }

      // —— 核心（腹直肌 + 竖脊肌） ——
      if (detected === 'front_flip' || detected === 'back_flip') {
        const isAir = Boolean(joints.isAirborne);
        if (isAir) {
          setMuscle(`abs_${s}`, 0.92, 'concentric');
          setMuscle(`erector_${s}`, 0.45, 'eccentric');
          setMuscle(`hamstrings_${s}`, 0.78, 'concentric');
          setMuscle(`quadriceps_${s}`, 0.55, 'isometric');
        } else {
          const legLoad = THREE.MathUtils.clamp(0.35 + kneeFlex * 0.65, 0, 1);
          const legState = knVel > 10 ? 'concentric' : knVel < -10 ? 'eccentric' : 'isometric';
          setMuscle(`quadriceps_${s}`, legLoad, legState);
          setMuscle(`glutes_${s}`, legLoad * 0.95, legState);
          setMuscle(`calves_${s}`, 0.45 + legLoad * 0.45, legState);
          setMuscle(`abs_${s}`, 0.48, 'isometric');
          setMuscle(`erector_${s}`, detected === 'back_flip' ? 0.75 : 0.55, 'isometric');
        }
      } else {
        const coreDemand = THREE.MathUtils.clamp(
          leanFactor * 0.85 + kneeFlex * 0.55 + (detected === 'overhead_press' ? shoulderLift * 0.55 : 0) + 0.12,
          0.12,
          0.95
        );
        setMuscle(`erector_${s}`, coreDemand, coreDemand > 0.2 ? 'isometric' : 'rest');
        setMuscle(`abs_${s}`, Math.max(0.15, coreDemand * 0.82), coreDemand > 0.22 ? 'isometric' : 'rest');
      }
    };

    solveSide('L');
    solveSide('R');

    let phase = 'hold';
    if (detected === 'push_up') {
      const avgEv = (vel.elbowL + vel.elbowR) * 0.5;
      phase = avgEv > 8 ? 'up' : avgEv < -8 ? 'down' : 'hold';
    } else if (detected === 'high_knee_run') {
      phase = 'up';
    } else if (detected === 'front_flip' || detected === 'back_flip') {
      if (joints.isAirborne) {
        phase = 'up';
      } else if ((vel.kneeL + vel.kneeR) * 0.5 < -12) {
        phase = 'down';
      } else if ((vel.kneeL + vel.kneeR) * 0.5 > 12) {
        phase = 'up';
      } else {
        phase = 'hold';
      }
    } else if (detected === 'squat') {
      const avgKv = (vel.kneeL + vel.kneeR) * 0.5;
      phase = avgKv < -8 ? 'down' : avgKv > 8 ? 'up' : 'hold';
    } else if (detected === 'bicep_curl' || detected === 'bent_row') {
      const avgEv = (vel.elbowL + vel.elbowR) * 0.5;
      phase = avgEv < -8 ? 'up' : avgEv > 8 ? 'down' : 'hold';
    } else if (detected === 'lateral_raise' || detected === 'overhead_press' || detected === 'hiphop_wave') {
      const avgSv = (vel.shoulderL + vel.shoulderR) * 0.5;
      phase = avgSv > 8 ? 'up' : avgSv < -8 ? 'down' : 'hold';
    } else if (detected === 'wing_chun') {
      phase = Math.max(vel.elbowL, vel.elbowR) > 15 ? 'up' : 'down';
    } else if (detected === 'ballet_arabesque') {
      const hv = vel.hipR;
      phase = hv > 6 ? 'up' : hv < -6 ? 'down' : 'hold';
    } else if (detected === 'taiji_wave') {
      phase = Math.abs(vel.shoulderL) > 8 || Math.abs(vel.shoulderR) > 8 ? 'up' : 'hold';
    }

    const groupMap = {};
    const loadMult = THREE.MathUtils.clamp(
      gravityG * (detected === 'bicep_curl' ? 0.75 + dumbbellKg * 0.05 : 1.0),
      0.18,
      1.85
    );
    Object.entries(muscles).forEach(([key, val]) => {
      const scaledAct = THREE.MathUtils.clamp(val.activation * loadMult, 0.05, 1.0);
      val.activation = scaledAct;
      const baseId = key.replace(/_(L|R)$/, '');
      if (!groupMap[baseId] || scaledAct > groupMap[baseId].activation) {
        groupMap[baseId] = {
          id: baseId,
          ...MUSCLE_ENCYCLOPEDIA[baseId],
          activation: scaledAct,
          state: val.state,
        };
      }
    });

    const activeMuscleList = Object.values(groupMap)
      .sort((a, b) => b.activation - a.activation)
      .slice(0, 6);

    const patternInfo = MOTION_PATTERNS[detected] || MOTION_PATTERNS.standing_neutral;
    const avgAct =
      activeMuscleList.reduce((sum, m) => sum + m.activation, 0) /
      Math.max(1, activeMuscleList.length);
    const flipBonus =
      detected === 'front_flip' || detected === 'back_flip' ? 28 :
      detected === 'high_knee_run' ? 22 :
      detected === 'push_up' ? 14 : 0;
    const heartRate = Math.round(THREE.MathUtils.clamp(72 + avgAct * 62 + flipBonus, 70, 168));

    // 极限负荷警报判定（2G 超重或大重量弯举/深蹲高负荷）
    let overload = null;
    if (detected === 'bicep_curl' && dumbbellKg >= 15 && Math.min(angles.elbowL, angles.elbowR) < 110) {
      overload = {
        jointPos: joints.elbowL.clone(),
        label: `⚠️ 肘关节超载警告：${dumbbellKg}kg 哑铃使肱二头肌拉力达 ${dumbbellKg * 7}kg！`,
      };
    } else if (gravityG >= 1.8 && (detected === 'squat' || detected === 'front_flip' || detected === 'back_flip')) {
      overload = {
        jointPos: hipC.clone().lerp(shoulderC, 0.25),
        label: '⚠️ 2G 超重环境警告：腰椎与膝关节承受双倍冲击！',
      };
    }

    return {
      angles,
      velocities: vel,
      muscles,
      patternId: detected,
      patternInfo,
      phase,
      phaseTip: patternInfo.phaseTips[phase] || patternInfo.phaseTips.hold,
      activeMuscleList,
      heartRate,
      overload,
    };
  }
}
