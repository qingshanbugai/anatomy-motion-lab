import {
  FilesetResolver,
  PoseLandmarker,
  HandLandmarker,
} from '@mediapipe/tasks-vision';

// MediaPipe 姿态骨架连线索引
const POSE_CONNECTIONS = [
  [11, 12], [11, 23], [12, 24], [23, 24],
  [11, 13], [13, 15], [15, 19],
  [12, 14], [14, 16], [16, 20],
  [23, 25], [25, 27], [27, 31],
  [24, 26], [26, 28], [28, 32],
];

// MediaPipe 手部 21 点连线索引
const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

export const GESTURE_LABELS = {
  open_palm: { icon: '✋', name: '张开手掌', action: '切换解剖图层' },
  victory: { icon: '✌️', name: '比耶定格', action: '定格 / 恢复姿势' },
  fist: { icon: '✊', name: '握拳重置', action: '重置 3D 视角' },
  thumbs_up: { icon: '👍', name: '竖大拇指', action: '播报 / 切换解说' },
  pinch: { icon: '🤏', name: '捏合拖拽', action: '隔空旋转模型' },
};

function dist2D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * 从 MediaPipe HandLandmarker 提取掌心法向与手指朝向（转换到 3D 镜像场景坐标系）
 * 结合 2D 镜像叉乘直接判定面对镜头的是掌心还是手背，彻底消除左右手性误判
 */
function extractHandOrientation(worldHandLm, handLm2D, sideKey, mirror = true) {
  if (!worldHandLm || worldHandLm.length < 21 || !handLm2D || handLm2D.length < 21) return null;
  const p0 = worldHandLm[0];
  const p5 = worldHandLm[5];
  const p9 = worldHandLm[9];
  const p17 = worldHandLm[17];

  // 手指指向（镜像转换到 3D 场景）
  const dx = p9.x - p0.x;
  const dy = p9.y - p0.y;
  const dz = p9.z - p0.z;
  const dLen = Math.hypot(dx, dy, dz) || 1;
  const handDir = {
    x: (mirror ? -dx : dx) / dLen,
    y: -dy / dLen,
    z: -dz / dLen,
  };

  // 计算 3D 手掌平面法向量（先不算正负方向）
  const vIdx = { x: p5.x - p0.x, y: p5.y - p0.y, z: p5.z - p0.z };
  const vPnk = { x: p17.x - p0.x, y: p17.y - p0.y, z: p17.z - p0.z };
  let nx = vIdx.y * vPnk.z - vIdx.z * vPnk.y;
  let ny = vIdx.z * vPnk.x - vIdx.x * vPnk.z;
  let nz = vIdx.x * vPnk.y - vIdx.y * vPnk.x;
  const nLen = Math.hypot(nx, ny, nz) || 1;
  nx = (mirror ? -nx : nx) / nLen;
  ny = -ny / nLen;
  nz = -nz / nLen;

  // 在屏幕 2D 坐标中用食指(5)与小指(17)相对腕(0)的顺逆时针关系，零误差锁定掌心朝前(+Z)还是手背朝前(-Z)
  // 镜像画面中：3D 左侧(sideKey='R')的左手，掌心朝向镜头且指尖朝上时，食指在右侧、小指在左侧
  // (x17-x0)*(y5-y0) - (y17-y0)*(x5-x0) 的符号唯一确定正反面
  const m0x = 1 - handLm2D[0].x;
  const m0y = handLm2D[0].y;
  const m5x = 1 - handLm2D[5].x;
  const m5y = handLm2D[5].y;
  const m17x = 1 - handLm2D[17].x;
  const m17y = handLm2D[17].y;
  const cross2D = (m5x - m0x) * (m17y - m0y) - (m5y - m0y) * (m17x - m0x);
  // 镜像屏幕 Y 向下：对于屏幕左侧(R)手，掌心对镜头时 cross2D > 0；右侧(L)手，掌心对镜头时 cross2D < 0
  const isPalmFacingCamera = sideKey === 'R' ? cross2D > 0 : cross2D < 0;

  // 仅当手掌有一定正/背面朝向分量时才用 2D 叉乘校验正反面，避免侧手时 nz≈0 发生 180° 瞬跳
  if (Math.abs(nz) > 0.18 && ((isPalmFacingCamera && nz < 0) || (!isPalmFacingCamera && nz > 0))) {
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }

  return {
    palmNormal: { x: nx, y: ny, z: nz },
    handDir,
  };
}

function dist3D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));
}

/**
 * 基于 3D 关节夹角 + 2D 比例鲁棒识别单手手势（抗倾斜/透视畸变）
 */
function classifyHandGesture(lm, worldLm = null) {
  if (!lm || lm.length < 21) return null;
  const pts = worldLm && worldLm.length >= 21 ? worldLm : lm;
  const d = worldLm && worldLm.length >= 21 ? dist3D : dist2D;
  const wrist = pts[0];
  const palmSize = Math.max(0.03, d(wrist, pts[9]));

  // 用掌指关节(MCP)到腕的距离作基准，结合关节伸展角，抗手部倾斜
  const fingerAngleDeg = (mcp, pip, tip) => {
    const a = pts[mcp], b = pts[pip], c = pts[tip];
    const v1x = a.x - b.x, v1y = a.y - b.y, v1z = (a.z || 0) - (b.z || 0);
    const v2x = c.x - b.x, v2y = c.y - b.y, v2z = (c.z || 0) - (b.z || 0);
    const l1 = Math.hypot(v1x, v1y, v1z);
    const l2 = Math.hypot(v2x, v2y, v2z);
    if (l1 < 1e-5 || l2 < 1e-5) return 180;
    const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y + v1z * v2z) / (l1 * l2)));
    return (Math.acos(cos) * 180) / Math.PI;
  };

  const isExtended = (mcp, pip, tip) => {
    const ratio = d(pts[tip], wrist) / Math.max(1e-4, d(pts[mcp], wrist));
    return ratio > 1.48 && fingerAngleDeg(mcp, pip, tip) > 135;
  };
  const isCurled = (mcp, pip, tip) => {
    const ratio = d(pts[tip], wrist) / Math.max(1e-4, d(pts[mcp], wrist));
    return ratio < 1.32 || fingerAngleDeg(mcp, pip, tip) < 118;
  };

  const indexExt = isExtended(5, 6, 8);
  const middleExt = isExtended(9, 10, 12);
  const ringExt = isExtended(13, 14, 16);
  const pinkyExt = isExtended(17, 18, 20);

  const indexCurled = isCurled(5, 6, 8);
  const middleCurled = isCurled(9, 10, 12);
  const ringCurled = isCurled(13, 14, 16);
  const pinkyCurled = isCurled(17, 18, 20);

  const thumbOut = d(pts[4], pts[17]) > palmSize * 0.85 && d(pts[4], pts[5]) > palmSize * 0.35;
  // 竖大拇指使用 2D 屏幕向上判断（允许斜向上），同时拇指伸展远离食指根部
  const lmPalm2D = Math.max(0.03, dist2D(lm[0], lm[9]));
  const thumbUp =
    lm[4].y < lm[3].y - lmPalm2D * 0.08 &&
    lm[4].y < lm[5].y - lmPalm2D * 0.06 &&
    d(pts[4], pts[9]) > palmSize * 0.62;
  const pinchDist = d(pts[4], pts[8]);

  // 1. 捏合手势（连续拖拽旋转 3D 视角）：拇指尖与食指尖贴近，且中指/无名指明显伸展（防与握拳混淆）
  if (pinchDist < palmSize * 0.42 && (middleExt || ringExt)) {
    return {
      type: 'pinch',
      anchor: { x: (lm[4].x + lm[8].x) * 0.5, y: (lm[4].y + lm[8].y) * 0.5 },
    };
  }

  // 2. 张开五指
  if (indexExt && middleExt && ringExt && pinkyExt && thumbOut) {
    return { type: 'open_palm', anchor: lm[9] };
  }

  // 3. 比耶 V 字
  if (indexExt && middleExt && ringCurled && pinkyCurled) {
    return { type: 'victory', anchor: lm[9] };
  }

  // 4. 竖大拇指
  if (thumbUp && indexCurled && middleCurled && ringCurled && pinkyCurled) {
    return { type: 'thumbs_up', anchor: lm[4] };
  }

  // 5. 握拳（四指卷曲且非竖大拇指、非捏合）
  if (indexCurled && middleCurled && ringCurled && pinkyCurled && !thumbUp) {
    return { type: 'fist', anchor: lm[9] };
  }

  return null;
}

export class VisionController {
  constructor({ videoEl, overlayCanvas, onStatus, onPose, onGestureTrigger, onPinchDrag }) {
    this.videoEl = videoEl;
    this.canvas = overlayCanvas;
    this.ctx = overlayCanvas.getContext('2d');
    this.onStatus = onStatus || (() => {});
    this.onPose = onPose || (() => {});
    this.onGestureTrigger = onGestureTrigger || (() => {});
    this.onPinchDrag = onPinchDrag || (() => {});

    this.poseLandmarker = null;
    this.handLandmarker = null;
    this.stream = null;
    this.isRunning = false;
    this.modelsLoaded = false;
    this.lastVideoTime = -1;

    // 手势驻留计时与防误触冷却状态
    this.holdGesture = null;
    this.holdStartMs = 0;
    this.holdLastSeenMs = 0;
    this.holdDurationMs = 520;
    this.cooldownUntilMs = 0;
    this.lastPinchPos = null;
    this.currentGestureHUD = null;
    this.frameCounter = 0;
    this.lastPoseRes = null;
    this.lastHandRes = null;
    this.handMemory = {
      L: { orient: null, seenAt: 0 },
      R: { orient: null, seenAt: 0 },
    };

    // 本地高精度 Python 后端 (RTMPose + MP Heavy) 状态
    this.useBackend = false;
    this.ws = null;
    this.wsInFlight = false;
    this.captureCanvas = document.createElement('canvas');
    this.captureCtx = this.captureCanvas.getContext('2d');
    this.latestBackendResult = null;
  }

  async ensureModelsLoaded() {
    if (this.modelsLoaded) return;
    this.onStatus('loading', '正在加载流畅高精度 AI 姿态与手势模型（约 9MB）...');

    const vision = await FilesetResolver.forVisionTasks('./vendor/mediapipe/wasm');

    const createWithFallback = async (creator, modelPath, extra = {}) => {
      try {
        return await creator.createFromOptions(vision, {
          baseOptions: { modelAssetPath: modelPath, delegate: 'GPU' },
          runningMode: 'VIDEO',
          ...extra,
        });
      } catch {
        return await creator.createFromOptions(vision, {
          baseOptions: { modelAssetPath: modelPath, delegate: 'CPU' },
          runningMode: 'VIDEO',
          ...extra,
        });
      }
    };

    const [pose, hand] = await Promise.all([
      createWithFallback(PoseLandmarker, './models/pose_landmarker_full.task', {
        numPoses: 1,
        minPoseDetectionConfidence: 0.52,
        minPosePresenceConfidence: 0.52,
        minTrackingConfidence: 0.55,
      }),
      createWithFallback(HandLandmarker, './models/hand_landmarker.task', {
        numHands: 2,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      }),
    ]);

    this.poseLandmarker = pose;
    this.handLandmarker = hand;
    this.modelsLoaded = true;
  }

  async _tryConnectBackend() {
    const isLocal = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
    if (!isLocal) return false;

    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { ws.close(); } catch {}
          resolve(false);
        }
      }, 700);

      const ws = new WebSocket('ws://127.0.0.1:8766');
      ws.onopen = () => {
        ws.send('ping');
      };
      ws.onmessage = (ev) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this.ws = ws;
          this.wsInFlight = false;
          this._bindWsEvents(ws);
          resolve(true);
        }
      };
      ws.onerror = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(false);
        }
      };
    });
  }

  _bindWsEvents(ws) {
    ws.onmessage = (ev) => {
      this.wsInFlight = false;
      try {
        const data = JSON.parse(ev.data);
        if (data && data.ok) {
          this.latestBackendResult = data;
          if (data.inferMs !== undefined) {
            this.onStatus('active', `⚡ 本地 MediaPipe Heavy C++ (${data.inferMs}ms)`);
          }
        }
      } catch {
        // 忽略单帧解析异常
      }
    };
    ws.onclose = () => {
      this.wsInFlight = false;
      if (this.useBackend && this.isRunning) {
        this.useBackend = false;
        this.onStatus('error', '本地 Python 后端已断开');
      }
    };
  }

  async start() {
    if (this.isRunning) return;
    try {
      this.onStatus('loading', '正在探测本地高精度 Python 后端...');
      this.useBackend = await this._tryConnectBackend();

      if (!this.useBackend) {
        await this.ensureModelsLoaded();
      }
      this.onStatus('loading', '正在请求摄像头权限...');

      this.stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 480 },
          height: { ideal: 360 },
          frameRate: { ideal: 30 },
          facingMode: 'user',
        },
        audio: false,
      });

      this.videoEl.srcObject = this.stream;
      await this.videoEl.play();

      this.canvas.width = this.videoEl.videoWidth || 480;
      this.canvas.height = this.videoEl.videoHeight || 360;
      this.captureCanvas.width = this.canvas.width;
      this.captureCanvas.height = this.canvas.height;

      this.isRunning = true;
      this.lastVideoTime = -1;
      this.latestBackendResult = null;
      this.wsInFlight = false;
      this.onStatus(
        'active',
        this.useBackend
          ? '⚡ 本地 MediaPipe Heavy C++ 已激活'
          : '摄像头实时动作与手势追踪已开启'
      );
    } catch (err) {
      this.stop();
      const msg =
        err && err.name === 'NotAllowedError'
          ? '摄像头权限被拒绝，请在浏览器地址栏允许访问后重试'
          : err && err.name === 'NotFoundError'
            ? '未检测到可用摄像头设备，可继续使用内置演示模式'
            : `摄像头启动失败：${err?.message || err}`;
      this.onStatus('error', msg);
      throw err;
    }
  }

  stop() {
    this.isRunning = false;
    this.holdGesture = null;
    this.lastPinchPos = null;
    this.currentGestureHUD = null;
    this.wsInFlight = false;
    this.latestBackendResult = null;
    if (this.ws) {
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
    this.useBackend = false;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
    }
    if (this.ctx && this.canvas) {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
    this.onStatus('idle', '摄像头已关闭');
  }

  /**
   * 在主循环中调用，对当前视频帧做姿态 + 手势联合推理并绘制 AR 叠加层
   */
  processFrame(nowMs) {
    if (!this.isRunning || !this.videoEl || this.videoEl.readyState < 2) return;
    if (this.videoEl.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = this.videoEl.currentTime;

    const w = this.canvas.width;
    const h = this.canvas.height;
    const ctx = this.ctx;

    // 镜像绘制视频画面
    ctx.save();
    ctx.scale(-1, 1);
    ctx.drawImage(this.videoEl, -w, 0, w, h);
    ctx.restore();

    // 半透明科技暗角遮罩，让骨骼线更清晰
    ctx.fillStyle = 'rgba(8, 14, 28, 0.22)';
    ctx.fillRect(0, 0, w, h);

    // 1. 若连接了本地 Python 双引擎，异步发送当前帧（带背压控制，不堆积延迟）并消费最新结果
    let pose2D = null;
    let poseWorld = null;
    let handsData = null;

    if (this.useBackend && this.ws && this.ws.readyState === WebSocket.OPEN) {
      if (!this.wsInFlight) {
        this.wsInFlight = true;
        this.captureCtx.drawImage(this.videoEl, 0, 0, this.captureCanvas.width, this.captureCanvas.height);
        this.captureCanvas.toBlob(
          (blob) => {
            if (blob && this.ws && this.ws.readyState === WebSocket.OPEN && this.isRunning) {
              this.ws.send(blob);
            } else {
              this.wsInFlight = false;
            }
          },
          'image/jpeg',
          0.68
        );
      }

      if (this.latestBackendResult) {
        pose2D = this.latestBackendResult.landmarks2D;
        poseWorld = this.latestBackendResult.worldLandmarks;
        handsData = this.latestBackendResult.hands;
      }
    } else {
      // 浏览器端 WASM 降级路径
      this.frameCounter += 1;
      const runPose = this.frameCounter % 2 === 1 || !this.lastPoseRes;
      const runHand = this.frameCounter % 2 === 0 || !this.lastHandRes;

      if (runPose) {
        this.lastPoseRes = this.poseLandmarker.detectForVideo(this.videoEl, nowMs);
      }
      if (runHand) {
        this.lastHandRes = this.handLandmarker.detectForVideo(this.videoEl, nowMs);
      }

      const poseRes = this.lastPoseRes;
      if (poseRes && poseRes.worldLandmarks && poseRes.worldLandmarks.length > 0) {
        pose2D = poseRes.landmarks[0];
        poseWorld = poseRes.worldLandmarks[0];
      }

      const handRes = this.lastHandRes;
      if (handRes && handRes.landmarks && handRes.landmarks.length > 0) {
        handsData = {
          landmarks: handRes.landmarks,
          worldLandmarks: handRes.worldLandmarks || [],
          handedness: (handRes.handedness || []).map((h) => (h && h[0] ? h[0].categoryName : 'Right')),
        };
      }
    }

    if (pose2D) {
      this._drawPose2D(pose2D, w, h);
    }

    let detectedGesture = null;
    const handOrientations = { L: null, R: null };

    if (handsData && handsData.landmarks && handsData.landmarks.length > 0) {
      for (let i = 0; i < handsData.landmarks.length; i++) {
        const handLm = handsData.landmarks[i];
        this._drawHand2D(handLm, w, h);

        const worldHand = handsData.worldLandmarks && handsData.worldLandmarks[i];
        const handedCategory = (handsData.handedness && handsData.handedness[i]) || 'Right';
        let sideKey = handedCategory === 'Left' ? 'L' : 'R';
        if (pose2D && pose2D[15] && pose2D[16]) {
          const dLeftWrist = dist2D(handLm[0], pose2D[16]);
          const dRightWrist = dist2D(handLm[0], pose2D[15]);
          sideKey = dLeftWrist <= dRightWrist ? 'L' : 'R';
        }
        if (worldHand) {
          const orient = extractHandOrientation(worldHand, handLm, sideKey, true);
          handOrientations[sideKey] = orient;
          this.handMemory[sideKey] = { orient, seenAt: nowMs };
        }

        const g = classifyHandGesture(handLm, worldHand);
        if (g && (!detectedGesture || g.type === 'pinch')) {
          detectedGesture = g;
        }
      }
    }

    ['L', 'R'].forEach((s) => {
      if (!handOrientations[s] && this.handMemory[s].orient && nowMs - this.handMemory[s].seenAt < 650) {
        handOrientations[s] = this.handMemory[s].orient;
      }
    });

    if (poseWorld && pose2D) {
      this.onPose({
        worldLandmarks: poseWorld,
        landmarks2D: pose2D,
        handOrientations,
      });
    } else {
      this.onPose(null);
    }

    this._handleGestureState(detectedGesture, nowMs, w, h);
  }

  _handleGestureState(gesture, nowMs, w, h) {
    if (!gesture) {
      // 220ms 短暂断触容错：单帧抖动丢失手势时不重置蓄力进度条
      if (this.holdGesture && nowMs - this.holdLastSeenMs < 220) {
        return;
      }
      this.holdGesture = null;
      this.lastPinchPos = null;
      this.currentGestureHUD = null;
      return;
    }

    // 捏合拖拽：立即连续控制 3D 旋转，无冷却阻塞
    if (gesture.type === 'pinch') {
      this.holdGesture = null;
      // 镜像后的屏幕坐标（0..1）
      const mx = 1 - gesture.anchor.x;
      const my = gesture.anchor.y;
      if (this.lastPinchPos) {
        const dx = mx - this.lastPinchPos.x;
        const dy = my - this.lastPinchPos.y;
        if (Math.hypot(dx, dy) < 0.25) {
          this.onPinchDrag(dx * 5.2, dy * 3.0);
        }
      }
      this.lastPinchPos = { x: mx, y: my };
      this.currentGestureHUD = { type: 'pinch', progress: 1 };
      this._drawGestureRing(mx * w, my * h, 1, '#38bdf8', '🤏 旋转中');
      return;
    }

    this.lastPinchPos = null;
    if (nowMs < this.cooldownUntilMs) {
      return;
    }

    if (this.holdGesture !== gesture.type) {
      // 若处于原手势 220ms 容错期内偶发切到别的候选，先忽略 1 帧毛刺，否则切换新候选
      if (this.holdGesture && nowMs - this.holdLastSeenMs < 90) {
        return;
      }
      this.holdGesture = gesture.type;
      this.holdStartMs = nowMs;
    }
    this.holdLastSeenMs = nowMs;

    const elapsed = nowMs - this.holdStartMs;
    const progress = Math.min(1, elapsed / this.holdDurationMs);
    const mx = (1 - gesture.anchor.x) * w;
    const my = gesture.anchor.y * h;
    const meta = GESTURE_LABELS[gesture.type];

    this.currentGestureHUD = { type: gesture.type, progress };
    this._drawGestureRing(mx, my, progress, '#fbbf24', `${meta.icon} ${meta.name}`);

    if (progress >= 1) {
      this.holdGesture = null;
      this.cooldownUntilMs = nowMs + 1250;
      this.onGestureTrigger(gesture.type, meta);
    }
  }

  _drawPose2D(lm, w, h) {
    const ctx = this.ctx;
    ctx.save();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
    POSE_CONNECTIONS.forEach(([a, b]) => {
      const p1 = lm[a];
      const p2 = lm[b];
      if (!p1 || !p2) return;
      if ((p1.visibility ?? 1) < 0.35 || (p2.visibility ?? 1) < 0.35) return;
      ctx.beginPath();
      ctx.moveTo((1 - p1.x) * w, p1.y * h);
      ctx.lineTo((1 - p2.x) * w, p2.y * h);
      ctx.stroke();
    });

    [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28].forEach((idx) => {
      const p = lm[idx];
      if (!p || (p.visibility ?? 1) < 0.35) return;
      ctx.fillStyle = '#f8fafc';
      ctx.beginPath();
      ctx.arc((1 - p.x) * w, p.y * h, 4, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.restore();
  }

  _drawHand2D(lm, w, h) {
    const ctx = this.ctx;
    ctx.save();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.9)';
    HAND_CONNECTIONS.forEach(([a, b]) => {
      ctx.beginPath();
      ctx.moveTo((1 - lm[a].x) * w, lm[a].y * h);
      ctx.lineTo((1 - lm[b].x) * w, lm[b].y * h);
      ctx.stroke();
    });
    ctx.fillStyle = '#fbbf24';
    lm.forEach((p, idx) => {
      const r = idx === 4 || idx === 8 ? 4 : 2.5;
      ctx.beginPath();
      ctx.arc((1 - p.x) * w, p.y * h, r, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.restore();
  }

  _drawGestureRing(x, y, progress, color, text) {
    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(x, y, 28, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = color;
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.arc(x, y, 28, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progress);
    ctx.stroke();

    ctx.font = 'bold 13px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#0b1220';
    ctx.fillRect(x - 46, y - 54, 92, 20);
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(text, x, y - 40);
    ctx.restore();
  }
}
