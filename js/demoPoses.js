import * as THREE from 'three';

const BONE_LEN = {
  upperArm: 0.30,
  forearm: 0.255,
  hand: 0.11,
  thigh: 0.43,
  shin: 0.41,
  foot: 0.145,
  torso: 0.49,
  neckHead: 0.22,
  shoulderHalf: 0.195,
  hipHalf: 0.105,
};

function smoothstep(edge0, edge1, x) {
  const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * 2D 平面双连杆逆向运动学（求解下肢膝盖位置，保证足底接地）
 */
function solveLegIK(hip, ankle, thighLen, shinLen) {
  const dx = ankle.z - hip.z;
  const dy = ankle.y - hip.y;
  const dist = THREE.MathUtils.clamp(Math.hypot(dx, dy), 0.15, thighLen + shinLen - 0.004);

  const cosAlpha = THREE.MathUtils.clamp(
    (thighLen * thighLen + dist * dist - shinLen * shinLen) / (2 * thighLen * dist),
    -1,
    1
  );
  const alpha = Math.acos(cosAlpha);
  const baseAngle = Math.atan2(dx, -dy);
  const thighAngle = baseAngle + alpha;

  const kneeY = hip.y - Math.cos(thighAngle) * thighLen;
  const kneeZ = hip.z + Math.sin(thighAngle) * thighLen;
  const kneeX = THREE.MathUtils.lerp(hip.x, ankle.x, 0.52);
  return new THREE.Vector3(kneeX, kneeY, kneeZ);
}

/**
 * 生成前空翻 / 后空翻的物理级抛物线 + 角动量守恒 360° 翻腾姿态
 * 支持 tuckEnabled=false 的“直体不抱膝”对比实验：转动惯量大 3 倍，空中只能转约 150° 无法完成翻腾！
 */
function generateFlipPose(isBackFlip, timeSec, { tuckEnabled = true, gravityG = 1.0 } = {}) {
  const T = 2.8;
  const p = (timeSec % T) / T; // 0..1 归一化周期

  const crouchLoad = smoothstep(0.0, 0.16, p) * (1 - smoothstep(0.17, 0.26, p));
  const landingBend = smoothstep(0.70, 0.78, p) * (1 - smoothstep(0.84, 0.96, p));
  const airborne = p >= 0.25 && p <= 0.72;

  let comYOffset = 0;
  if (airborne) {
    const u = (p - 0.25) / (0.72 - 0.25);
    const gravBoost = gravityG <= 0.25 ? 2.15 : gravityG <= 0.5 ? 1.52 : gravityG >= 1.5 ? 0.58 : 1.0;
    const maxLift = (tuckEnabled ? 0.66 : 0.56) * gravBoost;
    comYOffset = maxLift * 4 * u * (1 - u);
  }

  // 团身抱膝程度
  const tuck = airborne && tuckEnabled
    ? smoothstep(0.26, 0.36, p) * (1 - smoothstep(0.60, 0.71, p))
    : 0;

  // 转动惯量比例（直体=1.00，抱膝团身≈0.34）与连续角速度（度/秒）
  const inertiaRatio = THREE.MathUtils.lerp(1.0, 0.34, tuck);
  const baseOmegaDeg = 148;
  const spinFactor = airborne ? 1.0 : crouchLoad > 0.05 ? 0.35 : 0.15;
  const angularVelDeg = Math.round((baseOmegaDeg / inertiaRatio) * spinFactor);

  let pitch = 0;
  if (p < 0.25) {
    const pre = smoothstep(0.16, 0.25, p);
    pitch = (isBackFlip ? -0.18 : 0.24) * pre;
  } else if (airborne) {
    const u = (p - 0.25) / (0.72 - 0.25);
    const spinCurve = THREE.MathUtils.clamp(
      0.5 * u + 0.5 * (u * u * (3 - 2 * u)),
      0,
      1
    );
    const startPitch = isBackFlip ? -0.18 : 0.24;
    // 直体不抱膝时转动惯量过大，只能转到约半圈（175°），无法完成 360° 翻转
    const targetSpan = tuckEnabled ? Math.PI * 2 - 0.10 : 3.05;
    const endPitch = isBackFlip ? -targetSpan : targetSpan;
    pitch = THREE.MathUtils.lerp(startPitch, endPitch, spinCurve);
  } else {
    const settle = smoothstep(0.72, 0.90, p);
    if (!tuckEnabled) {
      // 直体未完成翻转：向前/后顺势继续转完缓冲或淡顺归零，不再反向倒转回弹
      const failStart = isBackFlip ? -3.05 : 3.05;
      const failContinue = isBackFlip ? -Math.PI * 2 : Math.PI * 2;
      pitch = THREE.MathUtils.lerp(failStart, failContinue, settle);
    } else {
      pitch = (isBackFlip ? 0.08 : -0.10) * (1 - settle) + 0.24 * landingBend;
    }
  }

  // 局部坐标下以骨盆中心 (0, standHipY, 0) 为锚点构造标准人体姿态，再绕质心做 360° 翻腾旋转
  const standHipY = 0.055 + BONE_LEN.thigh + BONE_LEN.shin - 0.02;
  const squatDrop = (crouchLoad * 0.24 + landingBend * 0.26);

  const pelvisLocal = new THREE.Vector3(0, standHipY - squatDrop, 0);
  const hipL = pelvisLocal.clone().add(new THREE.Vector3(BONE_LEN.hipHalf, 0, 0));
  const hipR = pelvisLocal.clone().add(new THREE.Vector3(-BONE_LEN.hipHalf, 0, 0));

  // 躯干前屈角度（团身时微卷腹，起跳前略俯身）
  const trunkFlex = tuck * 0.42 + crouchLoad * 0.35 + landingBend * 0.32;
  const torsoDir = new THREE.Vector3(0, Math.cos(trunkFlex), Math.sin(trunkFlex)).normalize();
  const shoulderC = pelvisLocal.clone().addScaledVector(torsoDir, BONE_LEN.torso);
  const shoulderL = shoulderC.clone().add(new THREE.Vector3(BONE_LEN.shoulderHalf, 0, 0));
  const shoulderR = shoulderC.clone().add(new THREE.Vector3(-BONE_LEN.shoulderHalf, 0, 0));

  const headFlex = trunkFlex * 0.8 + (isBackFlip && p > 0.18 && p < 0.32 ? -0.35 : tuck * 0.25);
  const headDir = new THREE.Vector3(0, Math.cos(headFlex), Math.sin(headFlex)).normalize();
  const head = shoulderC.clone().addScaledVector(headDir, BONE_LEN.neckHead);
  const nose = head.clone().add(new THREE.Vector3(0, -0.01, 0.11));

  // 局部下肢：地面站立/蓄力/缓冲用 IK，空中抱膝用正向屈髋屈膝
  let kneeL, kneeR, ankleL, ankleR, footL, footR;
  if (airborne && tuck > 0.05) {
    // 空中抱膝：大腿向前上方收至胸前，小腿向后下方紧折
    const hipFlexAng = THREE.MathUtils.lerp(0.25, 2.25, tuck);
    const kneeFlexAng = THREE.MathUtils.lerp(0.2, 2.05, tuck);
    const thighDirL = new THREE.Vector3(0.08, -Math.cos(hipFlexAng), Math.sin(hipFlexAng)).normalize();
    const thighDirR = new THREE.Vector3(-0.08, -Math.cos(hipFlexAng), Math.sin(hipFlexAng)).normalize();
    kneeL = hipL.clone().addScaledVector(thighDirL, BONE_LEN.thigh);
    kneeR = hipR.clone().addScaledVector(thighDirR, BONE_LEN.thigh);

    const shinPitch = hipFlexAng - kneeFlexAng;
    const shinDirL = new THREE.Vector3(0.02, -Math.cos(shinPitch), Math.sin(shinPitch)).normalize();
    const shinDirR = new THREE.Vector3(-0.02, -Math.cos(shinPitch), Math.sin(shinPitch)).normalize();
    ankleL = kneeL.clone().addScaledVector(shinDirL, BONE_LEN.shin);
    ankleR = kneeR.clone().addScaledVector(shinDirR, BONE_LEN.shin);
    footL = ankleL.clone().add(new THREE.Vector3(0.01, -0.04, BONE_LEN.foot));
    footR = ankleR.clone().add(new THREE.Vector3(-0.01, -0.04, BONE_LEN.foot));
  } else {
    const stanceHalf = 0.15;
    ankleL = new THREE.Vector3(stanceHalf, 0.055, 0);
    ankleR = new THREE.Vector3(-stanceHalf, 0.055, 0);
    footL = new THREE.Vector3(stanceHalf + 0.02, 0.032, BONE_LEN.foot);
    footR = new THREE.Vector3(-stanceHalf - 0.02, 0.032, BONE_LEN.foot);
    kneeL = solveLegIK(hipL, ankleL, BONE_LEN.thigh, BONE_LEN.shin);
    kneeR = solveLegIK(hipR, ankleR, BONE_LEN.thigh, BONE_LEN.shin);
  }

  // 上肢摆臂与自然屈肘抱膝动作（连续平滑插值，2-Bone IK 绝不穿模）
  const buildFlipArm = (sideSign, sh, kneeTarget) => {
    // 1. 常规起跳摆臂轨迹
    let armPitch = 0.12;
    if (p < 0.18) {
      armPitch = THREE.MathUtils.lerp(0.1, isBackFlip ? -0.95 : -0.75, crouchLoad);
    } else if (p < 0.30) {
      const swing = smoothstep(0.16, 0.28, p);
      armPitch = THREE.MathUtils.lerp(isBackFlip ? -0.95 : -0.75, 2.35, swing);
    } else {
      armPitch = THREE.MathUtils.lerp(0.85, 0.15, smoothstep(0.70, 0.92, p));
    }
    const swingUpperDir = new THREE.Vector3(sideSign * 0.16, -Math.cos(armPitch), Math.sin(armPitch)).normalize();
    const swingEl = sh.clone().addScaledVector(swingUpperDir, BONE_LEN.upperArm);
    const swingForeDir = new THREE.Vector3(sideSign * 0.08, -Math.cos(armPitch + 0.32), Math.sin(armPitch + 0.32)).normalize();
    const swingWr = swingEl.clone().addScaledVector(swingForeDir, BONE_LEN.forearm);

    // 2. 抱膝团身目标（2-Bone IK 屈肘外展扶住小腿外侧，不戳穿膝盖）
    const shinGrip = kneeTarget.clone().add(new THREE.Vector3(sideSign * 0.055, -0.07, 0.05));
    const shToGrip = shinGrip.clone().sub(sh);
    const a = BONE_LEN.upperArm;
    const b = BONE_LEN.forearm;
    const d = THREE.MathUtils.clamp(shToGrip.length(), 0.12, a + b - 0.01);
    const dir = shToGrip.clone().normalize();
    const proj = (a * a + d * d - b * b) / (2 * d);
    const h = Math.sqrt(Math.max(0.0001, a * a - proj * proj));
    const rawOut = new THREE.Vector3(sideSign * 0.9, -0.2, -0.3);
    const bendOrtho = rawOut.sub(dir.clone().multiplyScalar(rawOut.dot(dir))).normalize();
    const tuckEl = sh.clone().addScaledVector(dir, proj).addScaledVector(bendOrtho, h);
    const tuckWr = sh.clone().addScaledVector(dir, d);

    // 3. 根据 tuck (0..1) 平滑融合，并保持恒定骨长
    const blendElDir = swingEl.clone().sub(sh).lerp(tuckEl.clone().sub(sh), tuck).normalize();
    const elbow = sh.clone().addScaledVector(blendElDir, BONE_LEN.upperArm);
    const blendWrDir = swingWr.clone().sub(swingEl).lerp(tuckWr.clone().sub(tuckEl), tuck).normalize();
    const wrist = elbow.clone().addScaledVector(blendWrDir, BONE_LEN.forearm);
    // 抱膝时手掌略微向内扣贴小腿
    const handDir = blendWrDir.clone().lerp(new THREE.Vector3(-sideSign * 0.35, -0.2, 0.4), tuck * 0.5).normalize();
    const hand = wrist.clone().addScaledVector(handDir, BONE_LEN.hand);
    return { elbow, wrist, hand };
  };

  const armL = buildFlipArm(1, shoulderL, kneeL);
  const armR = buildFlipArm(-1, shoulderR, kneeR);

  // 绕质心（约骨盆上方 0.14m）施加整体 360° 翻腾旋转 + 抛物线腾空位移
  const pivot = new THREE.Vector3(0, standHipY + 0.14, 0);
  const flipQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), pitch);
  const liftOffset = new THREE.Vector3(0, comYOffset, 0);

  const xform = (v) => v.clone().sub(pivot).applyQuaternion(flipQuat).add(pivot).add(liftOffset);

  const torsoBasis = new THREE.Matrix4().makeBasis(
    new THREE.Vector3(1, 0, 0).applyQuaternion(flipQuat),
    torsoDir.clone().applyQuaternion(flipQuat),
    new THREE.Vector3(0, -torsoDir.z, torsoDir.y).normalize().applyQuaternion(flipQuat)
  );
  const bodyQuat = new THREE.Quaternion().setFromRotationMatrix(torsoBasis);

  return {
    head: xform(head),
    nose: xform(nose),
    earL: xform(head.clone().add(new THREE.Vector3(0.08, 0, -0.01))),
    earR: xform(head.clone().add(new THREE.Vector3(-0.08, 0, -0.01))),
    shoulderL: xform(shoulderL),
    shoulderR: xform(shoulderR),
    elbowL: xform(armL.elbow),
    elbowR: xform(armR.elbow),
    wristL: xform(armL.wrist),
    wristR: xform(armR.wrist),
    handL: xform(armL.hand),
    handR: xform(armR.hand),
    // 翻腾与摆臂时掌心始终自然朝向身体内侧，避免高速旋转时投影退化扭腕
    palmNormalL: new THREE.Vector3(-1, 0, 0),
    palmNormalR: new THREE.Vector3(1, 0, 0),
    hipL: xform(hipL),
    hipR: xform(hipR),
    kneeL: xform(kneeL),
    kneeR: xform(kneeR),
    ankleL: xform(ankleL),
    ankleR: xform(ankleR),
    footL: xform(footL),
    footR: xform(footR),
    // 显式传递翻腾时的连续正交基，防止 90°/180° 倒立时出现符号翻转
    torsoUpOverride: torsoDir.clone().applyQuaternion(flipQuat).normalize(),
    torsoRightOverride: new THREE.Vector3(1, 0, 0).applyQuaternion(flipQuat).normalize(),
    torsoForwardOverride: new THREE.Vector3(0, -torsoDir.z, torsoDir.y).normalize().applyQuaternion(flipQuat).normalize(),
    bodyQuat,
    isAirborne: airborne,
    flipPhysics: {
      inertiaRatio: +inertiaRatio.toFixed(2),
      angularVelDeg,
      tuckEnabled,
    },
  };
}

/**
 * 物理级俯卧撑（双脚尖支点、手掌撑地固定、刚性躯干斜板俯卧）
 */
function generatePushUpPose(timeSec) {
  const omega = (Math.PI * 2) / 3.2;
  const raw = 0.5 - 0.5 * Math.cos(timeSec * omega);
  const cycle = raw * raw * (3 - 2 * raw); // 0=高位支撑, 1=低位胸近地

  // 以双脚尖踩地为支点 (z = -0.68)，踝关节在脚尖上方约 0.14m
  const footL = new THREE.Vector3(0.11, 0.035, -0.68);
  const footR = new THREE.Vector3(-0.11, 0.035, -0.68);
  const ankleL = new THREE.Vector3(0.11, 0.14, -0.66);
  const ankleR = new THREE.Vector3(-0.11, 0.14, -0.66);

  // 躯干仰角：高位 19° (0.33 rad) -> 低位 6° (0.10 rad)，确保手臂全程不超伸
  const bodyAngle = THREE.MathUtils.lerp(0.33, 0.10, cycle);
  const torsoUp = new THREE.Vector3(0, Math.sin(bodyAngle), Math.cos(bodyAngle)).normalize();
  const torsoRight = new THREE.Vector3(1, 0, 0);
  // 右手系 X × Y = Z：俯卧时胸前(torsoForward)必须朝向地面下方 (-Y)
  const torsoForward = new THREE.Vector3().crossVectors(torsoRight, torsoUp).normalize();

  const legLen = BONE_LEN.thigh + BONE_LEN.shin - 0.02;
  const ankleC = new THREE.Vector3(0, 0.14, -0.66);
  const pelvisC = ankleC.clone().addScaledVector(torsoUp, legLen);
  const hipL = pelvisC.clone().add(new THREE.Vector3(BONE_LEN.hipHalf, 0, 0));
  const hipR = pelvisC.clone().add(new THREE.Vector3(-BONE_LEN.hipHalf, 0, 0));
  const kneeL = ankleL.clone().lerp(hipL, BONE_LEN.shin / legLen).addScaledVector(torsoForward, -0.015);
  const kneeR = ankleR.clone().lerp(hipR, BONE_LEN.shin / legLen).addScaledVector(torsoForward, -0.015);

  const shoulderC = pelvisC.clone().addScaledVector(torsoUp, BONE_LEN.torso);
  const shoulderL = shoulderC.clone().add(new THREE.Vector3(BONE_LEN.shoulderHalf, 0, 0));
  const shoulderR = shoulderC.clone().add(new THREE.Vector3(-BONE_LEN.shoulderHalf, 0, 0));

  // 头部沿脊柱自然微抬约 15° 看向前方地面（不折颈）
  const headAxis = torsoUp.clone().multiplyScalar(0.96).addScaledVector(torsoForward, -0.25).normalize();
  const head = shoulderC.clone().addScaledVector(headAxis, BONE_LEN.neckHead);
  const nose = head.clone().addScaledVector(torsoForward, 0.09).addScaledVector(torsoUp, 0.05);

  // 双手撑在肩部正下方地面 y = 0.045, z ≈ 0.40（保证肩-腕距离始终在臂长 0.55m 内，腕关节严丝合缝）
  const wristL = new THREE.Vector3(0.24, 0.045, 0.40);
  const wristR = new THREE.Vector3(-0.24, 0.045, 0.40);
  const handL = wristL.clone().add(new THREE.Vector3(0, -0.005, 0.11));
  const handR = wristR.clone().add(new THREE.Vector3(0, -0.005, 0.11));

  // 三角求解肘部（撑地端 wrist 到肩 shoulder，用精确余弦定理保持上臂/前臂骨长恒定）
  const solvePushUpElbow = (sh, wr, sideSign) => {
    const a = BONE_LEN.upperArm;
    const b = BONE_LEN.forearm;
    const dir = wr.clone().sub(sh);
    const d = THREE.MathUtils.clamp(dir.length(), 0.12, a + b - 0.004);
    dir.normalize();
    const proj = (a * a + d * d - b * b) / (2 * d);
    const h = Math.sqrt(Math.max(0.0001, a * a - proj * proj));
    const rawOut = new THREE.Vector3(sideSign * 0.52, 0.72, -0.45);
    const orthoOut = rawOut.sub(dir.clone().multiplyScalar(rawOut.dot(dir))).normalize();
    return sh.clone().addScaledVector(dir, proj).addScaledVector(orthoOut, h);
  };

  const elbowL = solvePushUpElbow(shoulderL, wristL, 1);
  const elbowR = solvePushUpElbow(shoulderR, wristR, -1);

  return {
    head,
    nose,
    earL: head.clone().add(new THREE.Vector3(0.08, 0, 0)),
    earR: head.clone().add(new THREE.Vector3(-0.08, 0, 0)),
    shoulderL,
    shoulderR,
    elbowL,
    elbowR,
    wristL,
    wristR,
    handL,
    handR,
    hipL,
    hipR,
    kneeL,
    kneeR,
    ankleL,
    ankleR,
    footL,
    footR,
    torsoUpOverride: torsoUp,
    torsoRightOverride: torsoRight,
    torsoForwardOverride: torsoForward,
  };
}

/**
 * 高抬腿冲刺跑（双侧交替高抬膝 + 对侧屈肘摆臂 + 弹性腾空起伏）
 */
function generateHighKneeRunPose(timeSec) {
  const omega = (Math.PI * 2) / 1.4;
  const phase = timeSec * omega;
  const bounce = Math.abs(Math.sin(phase)) * 0.055; // 每步腾空弹起

  const standHipY = 0.055 + BONE_LEN.thigh + BONE_LEN.shin - 0.04 + bounce;
  const trunkPitch = 0.12;
  const pelvisC = new THREE.Vector3(0, standHipY, 0);
  const hipL = new THREE.Vector3(BONE_LEN.hipHalf, standHipY, 0);
  const hipR = new THREE.Vector3(-BONE_LEN.hipHalf, standHipY, 0);

  const torsoDir = new THREE.Vector3(0, Math.cos(trunkPitch), Math.sin(trunkPitch)).normalize();
  const shoulderC = pelvisC.clone().addScaledVector(torsoDir, BONE_LEN.torso);
  const shoulderL = shoulderC.clone().add(new THREE.Vector3(BONE_LEN.shoulderHalf, 0, 0));
  const shoulderR = shoulderC.clone().add(new THREE.Vector3(-BONE_LEN.shoulderHalf, 0, 0));

  const head = shoulderC.clone().addScaledVector(new THREE.Vector3(0, 1, 0.05).normalize(), BONE_LEN.neckHead);
  const nose = head.clone().add(new THREE.Vector3(0, -0.01, 0.11));

  // 左右交替相位：左腿抬起时，右腿蹬地支撑，同时右臂前摆、左臂后摆
  const liftL = Math.max(0, Math.sin(phase));
  const liftR = Math.max(0, -Math.sin(phase));

  const buildRunLeg = (hip, lift) => {
    const hipFlex = THREE.MathUtils.lerp(-0.18, 1.52, lift); // 从后蹬到高抬至水平
    const kneeFlex = THREE.MathUtils.lerp(0.18, 1.72, lift);
    const thighDir = new THREE.Vector3(0, -Math.cos(hipFlex), Math.sin(hipFlex)).normalize();
    const knee = hip.clone().addScaledVector(thighDir, BONE_LEN.thigh);
    const shinAng = hipFlex - kneeFlex;
    const shinDir = new THREE.Vector3(0, -Math.cos(shinAng), Math.sin(shinAng)).normalize();
    const ankle = knee.clone().addScaledVector(shinDir, BONE_LEN.shin);
    const foot = ankle.clone().add(new THREE.Vector3(0, -0.04, BONE_LEN.foot));
    return { knee, ankle, foot };
  };

  const legL = buildRunLeg(hipL, liftL);
  const legR = buildRunLeg(hipR, liftR);

  const buildRunArm = (sh, sideSign, swing) => {
    // 屈肘约 88° 摆臂
    const armPitch = THREE.MathUtils.lerp(-0.65, 0.85, swing);
    const upperDir = new THREE.Vector3(sideSign * 0.12, -Math.cos(armPitch), Math.sin(armPitch)).normalize();
    const elbow = sh.clone().addScaledVector(upperDir, BONE_LEN.upperArm);
    const forePitch = armPitch + 1.45;
    const foreDir = new THREE.Vector3(-sideSign * 0.08, -Math.cos(forePitch), Math.sin(forePitch)).normalize();
    const wrist = elbow.clone().addScaledVector(foreDir, BONE_LEN.forearm);
    const hand = wrist.clone().addScaledVector(foreDir, BONE_LEN.hand);
    return { elbow, wrist, hand };
  };

  // 对侧摆臂：左腿抬起时，右臂前摆
  const armSwingL = 0.5 - 0.5 * Math.sin(phase);
  const armSwingR = 0.5 + 0.5 * Math.sin(phase);
  const armL = buildRunArm(shoulderL, 1, armSwingL);
  const armR = buildRunArm(shoulderR, -1, armSwingR);

  return {
    head,
    nose,
    earL: head.clone().add(new THREE.Vector3(0.08, 0, -0.01)),
    earR: head.clone().add(new THREE.Vector3(-0.08, 0, -0.01)),
    shoulderL,
    shoulderR,
    elbowL: armL.elbow,
    elbowR: armR.elbow,
    wristL: armL.wrist,
    wristR: armR.wrist,
    handL: armL.hand,
    handR: armR.hand,
    hipL,
    hipR,
    kneeL: legL.knee,
    kneeR: legR.knee,
    ankleL: legL.ankle,
    ankleR: legR.ankle,
    footL: legL.foot,
    footR: legR.foot,
  };
}

/**
 * 辅助：由骨盆与躯干朝向构建标准全身基础关节（避免重复代码）
 */
function buildTorsoAndHead(pelvisC, torsoUp, yawRad = 0, leanForwardPitch = 0) {
  const baseRight = new THREE.Vector3(Math.cos(yawRad), 0, -Math.sin(yawRad)).normalize();
  const baseFwd = new THREE.Vector3().crossVectors(baseRight, torsoUp).normalize();
  const orthoRight = new THREE.Vector3().crossVectors(torsoUp, baseFwd).normalize();

  const shoulderC = pelvisC.clone().addScaledVector(torsoUp, BONE_LEN.torso);
  const shoulderL = shoulderC.clone().addScaledVector(orthoRight, BONE_LEN.shoulderHalf);
  const shoulderR = shoulderC.clone().addScaledVector(orthoRight, -BONE_LEN.shoulderHalf);
  const hipL = pelvisC.clone().addScaledVector(orthoRight, BONE_LEN.hipHalf);
  const hipR = pelvisC.clone().addScaledVector(orthoRight, -BONE_LEN.hipHalf);

  const headDir = torsoUp.clone().addScaledVector(baseFwd, -leanForwardPitch * 0.2).normalize();
  const head = shoulderC.clone().addScaledVector(headDir, BONE_LEN.neckHead);
  const nose = head.clone().addScaledVector(baseFwd, 0.11);
  const earL = head.clone().addScaledVector(orthoRight, 0.08);
  const earR = head.clone().addScaledVector(orthoRight, -0.08);

  return {
    shoulderC, shoulderL, shoulderR,
    hipL, hipR,
    head, nose, earL, earR,
    torsoUp, torsoRight: orthoRight, torsoForward: baseFwd,
  };
}

/**
 * 武术 1：太极云手（虚步沉肩 + 脊柱螺旋 + 以腰带臂画圆）
 */
function generateTaijiWavePose(timeSec) {
  const T = 4.8;
  const theta = (timeSec / T) * Math.PI * 2;
  const standHipY = 0.055 + BONE_LEN.thigh + BONE_LEN.shin - 0.02;

  const swayX = Math.sin(theta) * 0.12;
  const yaw = Math.sin(theta) * 0.42;
  const pelvisC = new THREE.Vector3(swayX, standHipY - 0.13, 0);
  const torsoUp = new THREE.Vector3(swayX * 0.18, 1, 0.04).normalize();
  const frame = buildTorsoAndHead(pelvisC, torsoUp, yaw);

  const ankleL = new THREE.Vector3(0.22, 0.055, 0.02);
  const ankleR = new THREE.Vector3(-0.22, 0.055, -0.02);
  const kneeL = solveLegIK(frame.hipL, ankleL, BONE_LEN.thigh, BONE_LEN.shin);
  const kneeR = solveLegIK(frame.hipR, ankleR, BONE_LEN.thigh, BONE_LEN.shin);
  const footL = ankleL.clone().add(new THREE.Vector3(0.03, -0.02, BONE_LEN.foot));
  const footR = ankleR.clone().add(new THREE.Vector3(-0.03, -0.02, BONE_LEN.foot));

  const buildCloudArm = (sh, sideSign, phase) => {
    const cx = Math.sin(phase) * 0.20 + sideSign * 0.05;
    const cy = Math.cos(phase) * 0.22 - 0.10;
    const cz = 0.34 + Math.sin(phase) * 0.06;
    const targetWr = sh.clone()
      .addScaledVector(frame.torsoRight, cx)
      .addScaledVector(frame.torsoUp, cy)
      .addScaledVector(frame.torsoForward, cz);

    const elbow = sh.clone()
      .addScaledVector(frame.torsoRight, sideSign * 0.16 + Math.sin(phase) * 0.08)
      .addScaledVector(frame.torsoUp, -0.18 + Math.cos(phase) * 0.08)
      .addScaledVector(frame.torsoForward, 0.16);
    const uDir = elbow.clone().sub(sh).normalize();
    const realEl = sh.clone().addScaledVector(uDir, BONE_LEN.upperArm);
    const fDir = targetWr.clone().sub(realEl).normalize();
    const realWr = realEl.clone().addScaledVector(fDir, BONE_LEN.forearm);
    const hDir = fDir.clone().lerp(frame.torsoForward, 0.4).normalize();
    const hand = realWr.clone().addScaledVector(hDir, BONE_LEN.hand);
    return { elbow: realEl, wrist: realWr, hand };
  };

  const armL = buildCloudArm(frame.shoulderL, 1, theta);
  const armR = buildCloudArm(frame.shoulderR, -1, theta + Math.PI);

  return {
    head: frame.head, nose: frame.nose, earL: frame.earL, earR: frame.earR,
    shoulderL: frame.shoulderL, shoulderR: frame.shoulderR,
    elbowL: armL.elbow, elbowR: armR.elbow,
    wristL: armL.wrist, wristR: armR.wrist,
    handL: armL.hand, handR: armR.hand,
    hipL: frame.hipL, hipR: frame.hipR,
    kneeL, kneeR, ankleL, ankleR, footL, footR,
    torsoUpOverride: frame.torsoUp,
    torsoRightOverride: frame.torsoRight,
    torsoForwardOverride: frame.torsoForward,
  };
}

/**
 * 武术 2：咏春连环冲拳（二字钳羊马 + 中线直线爆发寸劲）
 */
function generateWingChunPose(timeSec) {
  const T = 1.05;
  const theta = (timeSec / T) * Math.PI * 2;
  const punchL = Math.pow(0.5 + 0.5 * Math.sin(theta), 2.0);
  const punchR = Math.pow(0.5 - 0.5 * Math.sin(theta), 2.0);

  const standHipY = 0.055 + BONE_LEN.thigh + BONE_LEN.shin - 0.02;
  const pelvisC = new THREE.Vector3(0, standHipY - 0.16, 0);
  const yaw = (punchR - punchL) * 0.16;
  const torsoUp = new THREE.Vector3(0, 1, 0.04).normalize();
  const frame = buildTorsoAndHead(pelvisC, torsoUp, yaw);

  const ankleL = new THREE.Vector3(0.18, 0.055, 0);
  const ankleR = new THREE.Vector3(-0.18, 0.055, 0);
  const kneeL = solveLegIK(frame.hipL, ankleL, BONE_LEN.thigh, BONE_LEN.shin);
  const kneeR = solveLegIK(frame.hipR, ankleR, BONE_LEN.thigh, BONE_LEN.shin);
  // 咏春钳羊马标志性微内夹膝
  kneeL.x -= 0.035;
  kneeR.x += 0.035;
  const footL = ankleL.clone().add(new THREE.Vector3(-0.02, -0.02, BONE_LEN.foot));
  const footR = ankleR.clone().add(new THREE.Vector3(0.02, -0.02, BONE_LEN.foot));

  const buildPunchArm = (sh, sideSign, ext) => {
    // 准备位手收于肋侧护中线；出拳沿中线向前直推
    const wrTarget = sh.clone()
      .addScaledVector(frame.torsoRight, -sideSign * THREE.MathUtils.lerp(0.04, 0.12, ext))
      .addScaledVector(frame.torsoUp, THREE.MathUtils.lerp(-0.14, -0.03, ext))
      .addScaledVector(frame.torsoForward, THREE.MathUtils.lerp(0.18, 0.53, ext));
    const elTarget = sh.clone()
      .addScaledVector(frame.torsoRight, sideSign * THREE.MathUtils.lerp(0.06, 0.02, ext))
      .addScaledVector(frame.torsoUp, THREE.MathUtils.lerp(-0.24, -0.04, ext))
      .addScaledVector(frame.torsoForward, THREE.MathUtils.lerp(-0.08, 0.28, ext));

    const uDir = elTarget.clone().sub(sh).normalize();
    const elbow = sh.clone().addScaledVector(uDir, BONE_LEN.upperArm);
    const fDir = wrTarget.clone().sub(elbow).normalize();
    const wrist = elbow.clone().addScaledVector(fDir, BONE_LEN.forearm);
    const hand = wrist.clone().addScaledVector(fDir, BONE_LEN.hand);
    return { elbow, wrist, hand };
  };

  const armL = buildPunchArm(frame.shoulderL, 1, punchL);
  const armR = buildPunchArm(frame.shoulderR, -1, punchR);

  return {
    head: frame.head, nose: frame.nose, earL: frame.earL, earR: frame.earR,
    shoulderL: frame.shoulderL, shoulderR: frame.shoulderR,
    elbowL: armL.elbow, elbowR: armR.elbow,
    wristL: armL.wrist, wristR: armR.wrist,
    handL: armL.hand, handR: armR.hand,
    // 咏春标志性“日字立拳”：双拳掌心朝内相对，指骨握拳收拢
    palmNormalL: frame.torsoRight.clone().negate(),
    palmNormalR: frame.torsoRight.clone(),
    fistL: true,
    fistR: true,
    hipL: frame.hipL, hipR: frame.hipR,
    kneeL, kneeR, ankleL, ankleR, footL, footR,
    torsoUpOverride: frame.torsoUp,
    torsoRightOverride: frame.torsoRight,
    torsoForwardOverride: frame.torsoForward,
  };
}

/**
 * 舞蹈 1：芭蕾阿拉贝斯克（单足稳立 + 后腿高抬延展 + 天鹅展翼）
 */
function generateBalletArabesquePose(timeSec) {
  const T = 4.4;
  const ext = 0.5 - 0.5 * Math.cos((timeSec / T) * Math.PI * 2);
  const standHipY = 0.055 + BONE_LEN.thigh + BONE_LEN.shin - 0.01;

  const pitch = ext * 0.34;
  const pelvisC = new THREE.Vector3(0.02, standHipY, 0);
  const torsoUp = new THREE.Vector3(0, Math.cos(pitch), Math.sin(pitch)).normalize();
  const frame = buildTorsoAndHead(pelvisC, torsoUp, 0, pitch);

  // 左腿稳稳落地支撑
  const ankleL = new THREE.Vector3(0.06, 0.055, 0);
  const kneeL = solveLegIK(frame.hipL, ankleL, BONE_LEN.thigh, BONE_LEN.shin);
  const footL = ankleL.clone().add(new THREE.Vector3(0, -0.02, BONE_LEN.foot));

  // 右腿向后上方优美抬升（Arabesque 弧线）
  const legLiftRad = THREE.MathUtils.lerp(0.05, 1.32, ext);
  const thighDirR = new THREE.Vector3(-0.04, -Math.cos(legLiftRad), -Math.sin(legLiftRad)).normalize();
  const kneeR = frame.hipR.clone().addScaledVector(thighDirR, BONE_LEN.thigh);
  const shinDirR = new THREE.Vector3(-0.02, -Math.cos(legLiftRad + 0.14), -Math.sin(legLiftRad + 0.14)).normalize();
  const ankleR = kneeR.clone().addScaledVector(shinDirR, BONE_LEN.shin);
  const footR = ankleR.clone().addScaledVector(shinDirR, BONE_LEN.foot);

  // 左臂前上方引伸，右臂侧后方展翼
  const uDirL = new THREE.Vector3(0.18, THREE.MathUtils.lerp(-0.92, 0.32, ext), THREE.MathUtils.lerp(0.18, 0.92, ext)).normalize();
  const elbowL = frame.shoulderL.clone().addScaledVector(uDirL, BONE_LEN.upperArm);
  const fDirL = uDirL.clone().add(new THREE.Vector3(-0.1, 0.15, 0.1)).normalize();
  const wristL = elbowL.clone().addScaledVector(fDirL, BONE_LEN.forearm);
  const handL = wristL.clone().addScaledVector(fDirL, BONE_LEN.hand);

  const uDirR = new THREE.Vector3(THREE.MathUtils.lerp(-0.18, -0.82, ext), THREE.MathUtils.lerp(-0.92, 0.12, ext), -0.45 * ext).normalize();
  const elbowR = frame.shoulderR.clone().addScaledVector(uDirR, BONE_LEN.upperArm);
  const fDirR = uDirR.clone().add(new THREE.Vector3(-0.15, 0.08, -0.1)).normalize();
  const wristR = elbowR.clone().addScaledVector(fDirR, BONE_LEN.forearm);
  const handR = wristR.clone().addScaledVector(fDirR, BONE_LEN.hand);

  return {
    head: frame.head, nose: frame.nose, earL: frame.earL, earR: frame.earR,
    shoulderL: frame.shoulderL, shoulderR: frame.shoulderR,
    elbowL, elbowR, wristL, wristR, handL, handR,
    hipL: frame.hipL, hipR: frame.hipR,
    kneeL, kneeR, ankleL, ankleR, footL, footR,
    torsoUpOverride: frame.torsoUp,
    torsoRightOverride: frame.torsoRight,
    torsoForwardOverride: frame.torsoForward,
  };
}

/**
 * 舞蹈 2：街舞电流波浪（肘/腕/肩顺次相位延迟传递 + 膝盖节拍 Bounce）
 */
function generateHiphopWavePose(timeSec) {
  const T = 2.6;
  const theta = (timeSec / T) * Math.PI * 2;
  const bounce = 0.5 - 0.5 * Math.cos(theta * 2);
  const standHipY = 0.055 + BONE_LEN.thigh + BONE_LEN.shin - 0.02;

  const pelvisC = new THREE.Vector3(Math.sin(theta) * 0.04, standHipY - 0.04 - bounce * 0.09, 0);
  const chestWave = Math.sin(theta - 1.5) * 0.12;
  const torsoUp = new THREE.Vector3(chestWave * 0.8, 1, Math.cos(theta - 1.5) * 0.08).normalize();
  const frame = buildTorsoAndHead(pelvisC, torsoUp, Math.sin(theta) * 0.10);

  const ankleL = new THREE.Vector3(0.15, 0.055, 0);
  const ankleR = new THREE.Vector3(-0.15, 0.055, 0);
  const kneeL = solveLegIK(frame.hipL, ankleL, BONE_LEN.thigh, BONE_LEN.shin);
  const kneeR = solveLegIK(frame.hipR, ankleR, BONE_LEN.thigh, BONE_LEN.shin);
  const footL = ankleL.clone().add(new THREE.Vector3(0.02, -0.02, BONE_LEN.foot));
  const footR = ankleR.clone().add(new THREE.Vector3(-0.02, -0.02, BONE_LEN.foot));

  // 电流波浪：左腕(φ=0) -> 左肘(φ=0.7) -> 左肩(φ=1.4) -> 右肩(φ=2.1) -> 右肘(φ=2.8) -> 右腕(φ=3.5)
  const buildWaveArm = (sh, sideSign, basePhi) => {
    const shWave = Math.sin(theta - basePhi) * 0.42;
    const elWave = Math.sin(theta - (basePhi + (sideSign > 0 ? -0.7 : 0.7))) * 0.58;
    const wrWave = Math.sin(theta - (basePhi + (sideSign > 0 ? -1.4 : 1.4))) * 0.65;

    const uDir = new THREE.Vector3(sideSign * 0.92, shWave, 0.14).normalize();
    const elbow = sh.clone().addScaledVector(uDir, BONE_LEN.upperArm);
    const fDir = new THREE.Vector3(sideSign * 0.90, elWave, 0.20).normalize();
    const wrist = elbow.clone().addScaledVector(fDir, BONE_LEN.forearm);
    const hDir = new THREE.Vector3(sideSign * 0.85, wrWave, 0.22).normalize();
    const hand = wrist.clone().addScaledVector(hDir, BONE_LEN.hand);
    return { elbow, wrist, hand };
  };

  const armL = buildWaveArm(frame.shoulderL, 1, 1.4);
  const armR = buildWaveArm(frame.shoulderR, -1, 2.1);

  return {
    head: frame.head, nose: frame.nose, earL: frame.earL, earR: frame.earR,
    shoulderL: frame.shoulderL, shoulderR: frame.shoulderR,
    elbowL: armL.elbow, elbowR: armR.elbow,
    wristL: armL.wrist, wristR: armR.wrist,
    handL: armL.hand, handR: armR.hand,
    hipL: frame.hipL, hipR: frame.hipR,
    kneeL, kneeR, ankleL, ankleR, footL, footR,
    torsoUpOverride: frame.torsoUp,
    torsoRightOverride: frame.torsoRight,
    torsoForwardOverride: frame.torsoForward,
  };
}

/**
 * 根据时间相位生成完整人体 3D 关键点
 */
export function generateDemoPose(presetId, timeSec, options = {}) {
  if (presetId === 'front_flip') {
    return generateFlipPose(false, timeSec, options);
  }
  if (presetId === 'back_flip') {
    return generateFlipPose(true, timeSec, options);
  }
  if (presetId === 'push_up') {
    return generatePushUpPose(timeSec);
  }
  if (presetId === 'high_knee_run') {
    return generateHighKneeRunPose(timeSec);
  }
  if (presetId === 'taiji_wave') {
    return generateTaijiWavePose(timeSec);
  }
  if (presetId === 'wing_chun') {
    return generateWingChunPose(timeSec);
  }
  if (presetId === 'ballet_arabesque') {
    return generateBalletArabesquePose(timeSec);
  }
  if (presetId === 'hiphop_wave') {
    return generateHiphopWavePose(timeSec);
  }

  const omega =
    presetId === 'squat' ? (Math.PI * 2) / 4.0 :
    presetId === 'bicep_curl' ? (Math.PI * 2) / 3.2 :
    (Math.PI * 2) / 3.6;

  const rawWave = 0.5 - 0.5 * Math.cos(timeSec * omega);
  const cycle = rawWave * rawWave * (3 - 2 * rawWave);

  let hipDrop = 0;
  let hipBack = 0;
  let trunkPitch = 0.04;
  let stanceHalf = 0.135;

  if (presetId === 'squat') {
    hipDrop = cycle * 0.34;
    hipBack = -cycle * 0.16;
    trunkPitch = 0.06 + cycle * 0.44;
    stanceHalf = 0.175;
  } else if (presetId === 'bent_row') {
    hipDrop = 0.08;
    hipBack = -0.10;
    trunkPitch = 0.68;
    stanceHalf = 0.15;
  } else if (presetId === 'bicep_curl') {
    trunkPitch = 0.04;
  } else if (presetId === 'overhead_press') {
    trunkPitch = 0.03 - cycle * 0.03;
  }

  const ankleL = new THREE.Vector3(stanceHalf, 0.055, 0.0);
  const ankleR = new THREE.Vector3(-stanceHalf, 0.055, 0.0);
  const footL = new THREE.Vector3(stanceHalf + 0.02, 0.032, BONE_LEN.foot);
  const footR = new THREE.Vector3(-stanceHalf - 0.02, 0.032, BONE_LEN.foot);

  const standHipY = 0.055 + BONE_LEN.thigh + BONE_LEN.shin - 0.02;
  const hipY = standHipY - hipDrop;
  const hipL = new THREE.Vector3(BONE_LEN.hipHalf, hipY, hipBack);
  const hipR = new THREE.Vector3(-BONE_LEN.hipHalf, hipY, hipBack);

  const kneeL = solveLegIK(hipL, ankleL, BONE_LEN.thigh, BONE_LEN.shin);
  const kneeR = solveLegIK(hipR, ankleR, BONE_LEN.thigh, BONE_LEN.shin);
  if (presetId === 'squat') {
    kneeL.x += cycle * 0.045;
    kneeR.x -= cycle * 0.045;
  }

  const pelvisC = new THREE.Vector3().addVectors(hipL, hipR).multiplyScalar(0.5);
  const torsoDir = new THREE.Vector3(0, Math.cos(trunkPitch), Math.sin(trunkPitch)).normalize();
  const shoulderC = pelvisC.clone().addScaledVector(torsoDir, BONE_LEN.torso);
  const shoulderL = shoulderC.clone().add(new THREE.Vector3(BONE_LEN.shoulderHalf, 0, 0));
  const shoulderR = shoulderC.clone().add(new THREE.Vector3(-BONE_LEN.shoulderHalf, 0, 0));

  const headDir = new THREE.Vector3(0, Math.cos(trunkPitch * 0.45), Math.sin(trunkPitch * 0.45)).normalize();
  const head = shoulderC.clone().addScaledVector(headDir, BONE_LEN.neckHead);
  const nose = head.clone().add(new THREE.Vector3(0, -0.01, 0.11));
  const earL = head.clone().add(new THREE.Vector3(0.08, 0, -0.01));
  const earR = head.clone().add(new THREE.Vector3(-0.08, 0, -0.01));

  const computeArm = (sideSign, shoulder) => {
    let upperDir = new THREE.Vector3(sideSign * 0.08, -1, 0.04).normalize();
    let foreDir = new THREE.Vector3(sideSign * 0.04, -1, 0.12).normalize();

    if (presetId === 'bicep_curl') {
      upperDir.set(sideSign * 0.1, -0.98, 0.12).normalize();
      const flexAngle = THREE.MathUtils.lerp(0.18, 2.38, cycle);
      foreDir.set(sideSign * 0.04, -Math.cos(flexAngle), Math.sin(flexAngle)).normalize();
    } else if (presetId === 'lateral_raise') {
      const abd = THREE.MathUtils.lerp(0.14, 1.66, cycle);
      upperDir.set(sideSign * Math.sin(abd), -Math.cos(abd), 0.12 * cycle).normalize();
      const foreAbd = abd + 0.16;
      foreDir.set(sideSign * Math.sin(foreAbd), -Math.cos(foreAbd), 0.24 * cycle + 0.08).normalize();
    } else if (presetId === 'overhead_press') {
      const armElev = THREE.MathUtils.lerp(1.22, 2.94, cycle);
      upperDir.set(sideSign * Math.sin(armElev), -Math.cos(armElev), 0.14 * (1 - cycle)).normalize();
      const foreElev = THREE.MathUtils.lerp(2.75, 3.06, cycle);
      foreDir.set(sideSign * Math.sin(foreElev) * 0.35, -Math.cos(foreElev), 0.08 * (1 - cycle)).normalize();
    } else if (presetId === 'squat') {
      const raise = cycle * 1.38;
      upperDir.set(sideSign * 0.12, -Math.cos(raise), Math.sin(raise)).normalize();
      foreDir.set(sideSign * 0.05, -Math.cos(raise + 0.2), Math.sin(raise + 0.2)).normalize();
    } else if (presetId === 'bent_row') {
      const pull = cycle;
      upperDir.set(
        sideSign * (0.14 + pull * 0.22),
        THREE.MathUtils.lerp(-0.98, 0.18, pull),
        THREE.MathUtils.lerp(0.12, -0.92, pull)
      ).normalize();
      foreDir.set(
        sideSign * 0.08,
        THREE.MathUtils.lerp(-0.98, -0.92, pull),
        THREE.MathUtils.lerp(0.08, 0.32, pull)
      ).normalize();
    }

    const elbow = shoulder.clone().addScaledVector(upperDir, BONE_LEN.upperArm);
    const wrist = elbow.clone().addScaledVector(foreDir, BONE_LEN.forearm);
    const hand = wrist.clone().addScaledVector(foreDir, BONE_LEN.hand);
    return { elbow, wrist, hand };
  };

  const armL = computeArm(1, shoulderL);
  const armR = computeArm(-1, shoulderR);

  return {
    head,
    nose,
    earL,
    earR,
    shoulderL,
    shoulderR,
    elbowL: armL.elbow,
    elbowR: armR.elbow,
    wristL: armL.wrist,
    wristR: armR.wrist,
    handL: armL.hand,
    handR: armR.hand,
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
