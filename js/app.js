import {
  LAYER_MODES,
  CONTRACTION_META,
  MUSCLE_ENCYCLOPEDIA,
  BONE_ENCYCLOPEDIA,
  ORGAN_ENCYCLOPEDIA,
  DEMO_PRESETS,
  CHALLENGE_TASKS,
} from './anatomyData.js';
import { SkeletonRenderer } from './skeletonRenderer.js';
import { BiomechanicsEngine, convertMediaPipeWorldToJoints } from './biomechanics.js';
import { generateDemoPose } from './demoPoses.js';
import { VisionController } from './visionController.js';
import { SoundFX } from './soundFx.js';
import { CLINIC_CASES } from './clinicCases.js';

class AnatomyMotionApp {
  constructor() {
    this.mode = 'demo'; // 'demo' | 'camera'
    this.activePresetId = 'front_flip';
    this.layerIndex = 0;
    this.isFrozen = false;
    this.voiceEnabled = false;
    this.speedIndex = 1;
    this.speeds = [0.45, 1.0, 1.45];
    this.demoTime = 0;
    this.lastFrameMs = performance.now();
    this.lastUiUpdateMs = 0;
    this.lastSpokenPattern = '';
    this.lastSpeakTime = 0;
    this._ttsWs = null;
    this._ttsWsPromise = null;
    this._ttsReqSeq = 0;
    this._ttsAudio = null;
    this._ttsPending = null;
    this._ttsAudioCache = new Map();
    this.toastTimer = null;

    this.latestCameraJoints = null;
    this.cameraDetectedAction = 'standing_neutral';
    this.cameraActionCandidate = 'standing_neutral';
    this.cameraActionHoldSec = 0;
    this.currentBioState = null;
    this.selectedAnatomy = null;
    this.tuckEnabled = true;
    this.dumbbellKg = 5;
    this.gravityG = 1.0;
    this.explodeFactor = 0;
    this.clinicActive = false;
    this.clinicIdx = 0;
    this.clinicScore = 0;
    this.clinicSolved = false;
    this.cameraRepCount = 0;
    this.cameraPrevPhase = 'hold';
    this.lastOverloadMs = 0;
    this.challengeActive = false;
    this.challengeIdx = 0;
    this.challengeHoldSec = 0;
    this.challengeSolved = false;
    this.soundFx = new SoundFX();

    this._bindDom();
    this._initUI();

    this.bioEngine = new BiomechanicsEngine();
    this.renderer = new SkeletonRenderer(this.dom.threeContainer, {
      onSelectAnatomy: (item) => this.selectAnatomy(item),
    });

    this.vision = new VisionController({
      videoEl: this.dom.webcamVideo,
      overlayCanvas: this.dom.overlayCanvas,
      onStatus: (state, msg) => this._handleVisionStatus(state, msg),
      onPose: (poseData) => {
        if (!poseData) {
          this.latestCameraJoints = null;
          return;
        }
        const canvas = this.dom.overlayCanvas;
        const aspect = canvas && canvas.height ? canvas.width / canvas.height : 4 / 3;
        const converted = convertMediaPipeWorldToJoints(
          poseData.worldLandmarks,
          poseData.landmarks2D,
          { mirror: true, handOrientations: poseData.handOrientations, aspect }
        );
        if (converted) {
          this.latestCameraJoints = converted;
          this.latestPoseData = poseData;
        }
      },
      onGestureTrigger: (type, meta) => this._handleGesture(type, meta),
      onPinchDrag: (dx, dy) => {
        this.renderer.applyGestureOrbit(dx, dy);
      },
    });

    // 默认选中“心脏”并渲染器官快捷按钮
    this._renderOrganQuickBar();
    this.selectAnatomy({ kind: 'muscle', id: 'quadriceps', label: '股四头肌' }, false);

    // 启动渲染主循环
    requestAnimationFrame((now) => this._tick(now));
  }

  _bindDom() {
    const q = (id) => document.getElementById(id);
    this.dom = {
      threeContainer: q('threeContainer'),
      layerTabs: q('layerTabs'),
      btnCamera: q('btnCamera'),
      btnCameraText: q('btnCameraText'),
      btnFreeze: q('btnFreeze'),
      btnVoice: q('btnVoice'),
      btnResetView: q('btnResetView'),
      modeBadge: q('modeBadge'),
      modeBadgeText: q('modeBadgeText'),
      gestureToast: q('gestureToast'),
      cameraPip: q('cameraPip'),
      pipStatus: q('pipStatus'),
      btnPipSize: q('btnPipSize'),
      webcamVideo: q('webcamVideo'),
      overlayCanvas: q('overlayCanvas'),
      demoControls: q('demoControls'),
      presetList: q('presetList'),
      btnSpeed: q('btnSpeed'),
      gestureBar: q('gestureBar'),
      phaseBadge: q('phaseBadge'),
      patternTitle: q('patternTitle'),
      leverTag: q('leverTag'),
      phaseTip: q('phaseTip'),
      patternExplanation: q('patternExplanation'),
      compTip: q('compTip'),
      muscleList: q('muscleList'),
      angleGrid: q('angleGrid'),
      detailRegion: q('detailRegion'),
      detailContent: q('detailContent'),
      heartRatePill: q('heartRatePill'),
      organQuickBar: q('organQuickBar'),
      btnChallenge: q('btnChallenge'),
      btnClinic: q('btnClinic'),
      gravityPills: q('gravityPills'),
      explodeRange: q('explodeRange'),
      btnHeartbeat: q('btnHeartbeat'),
      btnSnap: q('btnSnap'),
      btnFullscreen: q('btnFullscreen'),
      btnGuide: q('btnGuide'),
      guideModal: q('guideModal'),
      btnCloseGuide: q('btnCloseGuide'),
      btnStartExplore: q('btnStartExplore'),
      labCard: q('labCard'),
      labClinic: q('labClinic'),
      clinicTitle: q('clinicTitle'),
      clinicScore: q('clinicScore'),
      clinicBadge: q('clinicBadge'),
      clinicDesc: q('clinicDesc'),
      clinicHint: q('clinicHint'),
      clinicResultBox: q('clinicResultBox'),
      btnNextClinic: q('btnNextClinic'),
      btnCloseClinic: q('btnCloseClinic'),
      labFlip: q('labFlip'),
      btnTuckOn: q('btnTuckOn'),
      btnTuckOff: q('btnTuckOff'),
      valInertia: q('valInertia'),
      valOmega: q('valOmega'),
      flipHint: q('flipHint'),
      labLever: q('labLever'),
      dumbbellRange: q('dumbbellRange'),
      valDumbbell: q('valDumbbell'),
      valBicepForce: q('valBicepForce'),
      labChallenge: q('labChallenge'),
      challengeTitle: q('challengeTitle'),
      challengeDesc: q('challengeDesc'),
      challengeBar: q('challengeBar'),
      challengeTarget: q('challengeTarget'),
      btnNextChallenge: q('btnNextChallenge'),
      btnCloseChallenge: q('btnCloseChallenge'),
      challengeSuccessBox: q('challengeSuccessBox'),
    };
  }

  _initUI() {
    // 1. 渲染 4 个解剖图层 Tab
    LAYER_MODES.forEach((m, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `layer-tab${idx === 0 ? ' active' : ''}`;
      btn.textContent = m.label;
      btn.title = m.desc;
      btn.dataset.mode = m.id;
      btn.addEventListener('click', () => this.setLayerByIndex(idx));
      this.dom.layerTabs.appendChild(btn);
    });

    // 2. 渲染 5 个预设动作按钮
    DEMO_PRESETS.forEach((preset) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `preset-btn${preset.id === this.activePresetId ? ' active' : ''}`;
      btn.textContent = preset.name;
      btn.title = preset.desc;
      btn.dataset.preset = preset.id;
      btn.addEventListener('click', () => {
        this.activePresetId = preset.id;
        this.demoTime = 0;
        this.bioEngine.reset();
        this._syncPresetButtons();
        this._syncLabCard();
        this._showToast(`已切换演示动作：${preset.name}（${preset.tag}）`);
      });
      this.dom.presetList.appendChild(btn);
    });

    // 3. 绑定顶部与控制条按钮
    this.dom.btnCamera.addEventListener('click', () => { this.soundFx.unlock(); this.toggleCamera(); });
    this.dom.btnFreeze.addEventListener('click', () => { this.soundFx.playClick(); this.toggleFreeze(); });
    this.dom.btnVoice.addEventListener('click', () => { this.soundFx.playClick(); this.toggleVoice(); });
    this.dom.btnResetView.addEventListener('click', () => {
      this.soundFx.playClick();
      this.renderer.resetCamera();
      this._showToast('已重置为正面标准解剖视角');
    });

    this.dom.btnSpeed.addEventListener('click', () => {
      this.speedIndex = (this.speedIndex + 1) % this.speeds.length;
      const spd = this.speeds[this.speedIndex];
      this.dom.btnSpeed.textContent = spd < 0.6 ? '0.45x 慢放' : `${spd.toFixed(1)}x`;
    });

    this.dom.btnPipSize.addEventListener('click', () => {
      this.dom.cameraPip.classList.toggle('expanded');
    });

    // 肌肉发力榜采用事件委托，避免刷新时丢失点击事件
    this.dom.muscleList.addEventListener('click', (e) => {
      const row = e.target.closest('.muscle-row');
      if (!row) return;
      const id = row.dataset.muscleId;
      if (id && MUSCLE_ENCYCLOPEDIA[id]) {
        this.selectAnatomy({ kind: 'muscle', id, label: MUSCLE_ENCYCLOPEDIA[id].name });
      }
    });

    // 科学馆互动实验控件
    this.dom.btnTuckOn.addEventListener('click', () => this._setTuck(true));
    this.dom.btnTuckOff.addEventListener('click', () => this._setTuck(false));
    this.dom.dumbbellRange.addEventListener('input', (e) => {
      this.dumbbellKg = Number(e.target.value) || 5;
      this.dom.valDumbbell.textContent = `${this.dumbbellKg} kg`;
      this.dom.valBicepForce.textContent = `${this.dumbbellKg * 7} kg`;
    });
    this.dom.btnChallenge.addEventListener('click', () => { this.soundFx.playClick(); this.toggleChallenge(); });
    this.dom.btnNextChallenge.addEventListener('click', () => { this.soundFx.playClick(); this._nextChallenge(); });
    this.dom.btnCloseChallenge.addEventListener('click', () => {
      this.soundFx.playClick();
      if (this.challengeActive) this.toggleChallenge();
    });

    // 解剖急诊室 + 星球重力 + 爆炸拆解 + 心跳声
    this.dom.btnClinic.addEventListener('click', () => { this.soundFx.playClick(); this.toggleClinic(); });
    this.dom.btnNextClinic.addEventListener('click', () => { this.soundFx.playClick(); this._nextClinicCase(); });
    this.dom.btnCloseClinic.addEventListener('click', () => {
      this.soundFx.playClick();
      if (this.clinicActive) this.toggleClinic();
    });

    this.dom.gravityPills.querySelectorAll('.grav-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.soundFx.playClick();
        this.gravityG = Number(btn.dataset.g) || 1.0;
        this.dom.gravityPills.querySelectorAll('.grav-pill').forEach((b) => b.classList.toggle('active', b === btn));
        const names = { '1': '地球标准重力 (1G)', '0.16': '月球低重力 (0.16G)', '0.38': '火星重力 (0.38G)', '2': '2倍超重环境 (2G)' };
        this._showToast(`🪐 已切换至 ${names[String(this.gravityG)] || `${this.gravityG}G`}`);
      });
    });

    this.dom.explodeRange.addEventListener('input', (e) => {
      this.explodeFactor = Number(e.target.value) || 0;
      this.renderer.setExplodeFactor(this.explodeFactor);
    });

    this.dom.btnHeartbeat.addEventListener('click', () => {
      this.soundFx.unlock();
      this.soundFx.heartbeatEnabled = !this.soundFx.heartbeatEnabled;
      this.dom.btnHeartbeat.classList.toggle('active', this.soundFx.heartbeatEnabled);
      this.soundFx.playClick();
      this._showToast(this.soundFx.heartbeatEnabled ? '💓 已开启实时心率心跳声' : '已关闭心跳声');
    });

    this.dom.btnSnap.addEventListener('click', () => {
      this.soundFx.playClick();
      this._exportSnapshot();
    });

    this.dom.btnFullscreen.addEventListener('click', () => {
      this.soundFx.playClick();
      this._toggleFullscreen();
    });
    document.addEventListener('fullscreenchange', () => {
      const isFs = Boolean(document.fullscreenElement);
      this.dom.btnFullscreen.classList.toggle('active', isFs);
      this.dom.btnFullscreen.textContent = isFs ? '✕ 退出大屏' : '⛶ 大屏';
    });

    const closeGuide = () => {
      this.soundFx.playClick();
      this.dom.guideModal.classList.add('hidden');
    };
    this.dom.btnGuide.addEventListener('click', () => {
      this.soundFx.playClick();
      this.dom.guideModal.classList.remove('hidden');
    });
    this.dom.btnCloseGuide.addEventListener('click', closeGuide);
    this.dom.btnStartExplore.addEventListener('click', closeGuide);
    this.dom.guideModal.addEventListener('click', (e) => {
      if (e.target === this.dom.guideModal) closeGuide();
    });
  }

  _setTuck(enabled) {
    this.tuckEnabled = enabled;
    this.dom.btnTuckOn.classList.toggle('active', enabled);
    this.dom.btnTuckOff.classList.toggle('active', !enabled);
    this.dom.flipHint.textContent = enabled
      ? '团身拉近质量半径，角速度飙升 3 倍完成 360°！'
      : '直体转动惯量太大，相同力气在空中转不过去！';
  }

  toggleChallenge() {
    this.challengeActive = !this.challengeActive;
    if (this.challengeActive && this.clinicActive) {
      this.clinicActive = false;
      this.dom.btnClinic.classList.remove('active');
    }
    this.dom.btnChallenge.classList.toggle('active', this.challengeActive);
    this.challengeHoldSec = 0;
    this.challengeSolved = false;
    this._syncLabCard();
    if (this.challengeActive) {
      this._renderChallengePrompt();
      this._showToast('🎯 科学馆体感挑战赛已开启！按题目摆出姿势试试');
    }
  }

  toggleClinic() {
    this.clinicActive = !this.clinicActive;
    if (this.clinicActive && this.challengeActive) {
      this.challengeActive = false;
      this.dom.btnChallenge.classList.remove('active');
    }
    this.dom.btnClinic.classList.toggle('active', this.clinicActive);
    this.clinicSolved = false;
    this._syncLabCard();
    if (this.clinicActive) {
      this._renderClinicPrompt();
      this._showToast('🩺 解剖急诊室开诊！请在 3D 人体模型上点击对应部位');
    }
  }

  _nextClinicCase() {
    this.clinicIdx = (this.clinicIdx + 1) % CLINIC_CASES.length;
    this.clinicSolved = false;
    this._renderClinicPrompt();
  }

  _renderClinicPrompt() {
    const c = CLINIC_CASES[this.clinicIdx];
    if (c.recommendedLayer) {
      const idx = LAYER_MODES.findIndex((m) => m.id === c.recommendedLayer);
      if (idx >= 0) this.setLayerByIndex(idx);
    }
    this.dom.clinicTitle.textContent = `🩺 ${c.title}`;
    this.dom.clinicScore.textContent = String(this.clinicScore);
    this.dom.clinicBadge.textContent = '请点击3D部位作答';
    this.dom.clinicBadge.style.color = '#7dd3fc';
    this.dom.clinicDesc.textContent = c.symptom;
    this.dom.clinicHint.textContent = c.hint;
    this.dom.clinicResultBox.classList.add('hidden');
    this.dom.clinicResultBox.textContent = '';
    this.dom.btnNextClinic.textContent = '跳过 / 下一病例 ↻';
    this.dom.btnNextClinic.classList.remove('highlight');
  }

  _nextChallenge() {
    this.challengeIdx = (this.challengeIdx + 1) % CHALLENGE_TASKS.length;
    this.challengeHoldSec = 0;
    this.challengeSolved = false;
    this._renderChallengePrompt();
  }

  _renderChallengePrompt() {
    const task = CHALLENGE_TASKS[this.challengeIdx];
    this.dom.challengeTitle.textContent = `🎯 ${task.title}`;
    this.dom.challengeDesc.textContent = task.instruction;
    this.dom.challengeTarget.textContent = task.targetText;
    this.dom.challengeBar.style.width = '0%';
    this.dom.challengeSuccessBox.classList.add('hidden');
    this.dom.challengeSuccessBox.textContent = '';
    this.dom.btnNextChallenge.textContent = '换一题 ↻';
    this.dom.btnNextChallenge.classList.remove('highlight');
  }

  _toggleFullscreen() {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {
        this._showToast('当前环境不支持自动全屏，可按 F11 切换大屏');
      });
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }

  _exportSnapshot() {
    try {
      const dataUrl = this.renderer.captureSnapshot();
      const img = new Image();
      img.onload = () => {
        const cvs = document.createElement('canvas');
        cvs.width = img.width;
        cvs.height = img.height;
        const ctx = cvs.getContext('2d');
        ctx.drawImage(img, 0, 0);

        const title = this.currentBioState?.patternInfo?.title || '标准解剖姿态';
        const bpm = this.currentBioState?.heartRate || 72;
        const label = `人体骨骼与肌肉运动实验室 · ${title} · ${bpm} BPM`;
        ctx.font = 'bold 20px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
        const padX = 16;
        const textW = ctx.measureText(label).width;
        ctx.fillStyle = 'rgba(10, 16, 30, 0.78)';
        ctx.fillRect(20, 20, textW + padX * 2, 40);
        ctx.fillStyle = '#e0f2fe';
        ctx.fillText(label, 20 + padX, 47);

        const a = document.createElement('a');
        a.download = `anatomy-lab-${Date.now()}.png`;
        a.href = cvs.toDataURL('image/png');
        a.click();
        this.soundFx.playSuccess();
        this._showToast('📸 已保存高清 3D 解剖截图（含生物力学标注）');
      };
      img.src = dataUrl;
    } catch {
      this._showToast('截图导出失败，请稍后重试');
    }
  }

  _syncLabCard() {
    const isDemo = this.mode === 'demo';
    const isFlip = isDemo && (this.activePresetId === 'front_flip' || this.activePresetId === 'back_flip');
    const isCurl = isDemo && this.activePresetId === 'bicep_curl';
    const showAny = this.clinicActive || this.challengeActive || isFlip || isCurl;

    this.dom.labCard.classList.toggle('hidden', !showAny);
    this.dom.labClinic.classList.toggle('hidden', !this.clinicActive);
    this.dom.labChallenge.classList.toggle('hidden', !this.challengeActive || this.clinicActive);
    this.dom.labFlip.classList.toggle('hidden', !isFlip || this.challengeActive || this.clinicActive);
    this.dom.labLever.classList.toggle('hidden', !isCurl || this.challengeActive || this.clinicActive);
  }

  _syncPresetButtons() {
    this.dom.presetList.querySelectorAll('.preset-btn').forEach((el) => {
      el.classList.toggle('active', el.dataset.preset === this.activePresetId);
    });
  }

  setLayerByIndex(idx) {
    this.layerIndex = (idx + LAYER_MODES.length) % LAYER_MODES.length;
    const mode = LAYER_MODES[this.layerIndex];
    this.renderer.setLayerMode(mode.id);
    this.dom.layerTabs.querySelectorAll('.layer-tab').forEach((el, i) => {
      el.classList.toggle('active', i === this.layerIndex);
    });
  }

  async toggleCamera() {
    if (this.mode === 'camera') {
      this.vision.stop();
      this.mode = 'demo';
      this.latestCameraJoints = null;
      this.latestPoseData = null;
      this.cameraDetectedAction = 'standing_neutral';
      this.cameraActionCandidate = 'standing_neutral';
      this.cameraActionHoldSec = 0;
      this.bioEngine.reset();
      this._syncModeUI();
      this._showToast('已关闭摄像头，切回内置解剖演示模式');
      return;
    }

    this.dom.btnCamera.disabled = true;
    this.dom.btnCameraText.textContent = '模型加载中...';
    this.dom.cameraPip.classList.remove('hidden');
    try {
      await this.vision.start();
      this.mode = 'camera';
      this.cameraDetectedAction = 'standing_neutral';
      this.cameraActionCandidate = 'standing_neutral';
      this.cameraActionHoldSec = 0;
      this.bioEngine.reset();
      this._syncModeUI();
      this._showToast('🎥 动作识别 + 隔空手势已就绪！试试弯举、侧平举、高举过头或比手势');
    } catch {
      this.mode = 'demo';
      this.dom.cameraPip.classList.add('hidden');
      this._syncModeUI();
    } finally {
      this.dom.btnCamera.disabled = false;
    }
  }

  toggleFreeze() {
    this.isFrozen = !this.isFrozen;
    this.dom.btnFreeze.classList.toggle('active', this.isFrozen);
    this.dom.btnFreeze.textContent = this.isFrozen ? '▶ 恢复' : '⏸ 定格';
    this._syncModeUI();
    this._showToast(this.isFrozen ? '✌️ 姿势已定格，可 360° 细看当前肌肉发力状态' : '▶ 已恢复实时运动追踪');
  }

  toggleVoice() {
    this.voiceEnabled = !this.voiceEnabled;
    this.dom.btnVoice.classList.toggle('active', this.voiceEnabled);
    this.dom.btnVoice.textContent = this.voiceEnabled ? '🔊 语音开' : '🔇 语音';
    if (!this.voiceEnabled) {
      this._stopCurrentSpeech();
    } else if (this.currentBioState) {
      this._speakText(
        `${this.currentBioState.patternInfo.title}。${this.currentBioState.phaseTip}`,
        true
      );
    }
  }

  _syncModeUI() {
    const isCam = this.mode === 'camera';
    this.dom.btnCamera.classList.toggle('camera-on', isCam);
    this.dom.btnCameraText.textContent = isCam ? '关闭摄像头' : '开启摄像头';
    this.dom.demoControls.classList.toggle('hidden', isCam);
    this.dom.gestureBar.classList.toggle('hidden', !isCam);
    this.dom.cameraPip.classList.toggle('hidden', !isCam);

    const ind = this.dom.modeBadge.querySelector('.status-indicator');
    ind.className = `status-indicator ${this.isFrozen ? 'frozen' : isCam ? 'live' : 'demo'}`;
    this._syncLabCard();
    if (this.isFrozen) {
      this.dom.modeBadgeText.textContent = '画面已定格 · 可拖拽观察背面肌群';
    } else if (isCam) {
      const actionNames = {
        standing_neutral: '自然直立',
        bicep_curl: '二头弯举',
        lateral_raise: '哑铃侧平举',
        overhead_press: '站姿推举',
        squat: '徒手深蹲',
        high_knees: '高抬腿',
      };
      const label = actionNames[this.cameraDetectedAction] || '自然直立';
      this.dom.modeBadgeText.textContent = `AI 动作识别中 · 当前演绎「${label}」`;
    } else {
      this.dom.modeBadgeText.textContent = '演示模式 · 点击右上角可开启摄像头';
    }
  }

  _handleVisionStatus(state, msg) {
    this.dom.pipStatus.textContent = msg;
    if (state === 'error') {
      this._showToast(`⚠️ ${msg}`, 4200);
    }
  }

  _handleGesture(type, meta) {
    this.soundFx.playGesture();
    if (type === 'open_palm') {
      this.setLayerByIndex(this.layerIndex + 1);
      const nextLayer = LAYER_MODES[this.layerIndex];
      this._showToast(`${meta.icon} 手势响应：切换至「${nextLayer.label}」`);
    } else if (type === 'victory') {
      this.toggleFreeze();
    } else if (type === 'fist') {
      this.renderer.resetCamera();
      this._showToast(`${meta.icon} 手势响应：已重置 3D 视角`);
    } else if (type === 'thumbs_up') {
      if (this.currentBioState) {
        const text = `${this.currentBioState.patternInfo.title}。${this.currentBioState.phaseTip}`;
        this._speakText(text, true);
        this._showToast(`${meta.icon} 手势响应：正在语音讲解当前发力原理`);
      }
    }
  }

  _stopCurrentSpeech() {
    this._ttsReqSeq += 1;
    if (this._ttsPending) {
      clearTimeout(this._ttsPending.timer);
      this._ttsPending = null;
    }
    if (this._ttsAudio) {
      try {
        this._ttsAudio.pause();
        this._ttsAudio.currentTime = 0;
      } catch {}
      this._ttsAudio = null;
    }
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  _playAudioBase64(b64, seqId) {
    if (seqId !== this._ttsReqSeq) return;
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    if (this._ttsAudio) {
      try {
        this._ttsAudio.pause();
      } catch {}
    }
    const audio = new Audio(`data:audio/mpeg;base64,${b64}`);
    this._ttsAudio = audio;
    audio.play().catch(() => {});
  }

  _speakViaWebSpeech(text) {
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'zh-CN';
    utter.rate = 1.02;
    utter.pitch = 1.0;
    const voices = window.speechSynthesis.getVoices() || [];
    const preferred = voices.find((v) =>
      /Xiaoxiao|Yunxi|Google 普通话|Tingting|Ting-Ting|Meijia|Sin-Ji/i.test(v.name)
    ) || voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('zh'));
    if (preferred) utter.voice = preferred;
    window.speechSynthesis.speak(utter);
  }

  _ensureTtsWs() {
    const isLocal = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
    if (!isLocal) return Promise.resolve(null);
    if (this._ttsWs && this._ttsWs.readyState === WebSocket.OPEN) {
      return Promise.resolve(this._ttsWs);
    }
    if (this._ttsWsPromise) return this._ttsWsPromise;

    this._ttsWsPromise = new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          this._ttsWsPromise = null;
          resolve(null);
        }
      }, 650);
      try {
        const ws = new WebSocket('ws://127.0.0.1:8766');
        ws.onopen = () => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            this._ttsWs = ws;
            this._ttsWsPromise = null;
            resolve(ws);
          }
        };
        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            if (!msg || msg.type !== 'tts') return;
            const pending = this._ttsPending;
            if (!pending || msg.reqId !== pending.seqId) return;
            clearTimeout(pending.timer);
            this._ttsPending = null;
            if (msg.reqId !== this._ttsReqSeq || pending.fellBack) return;
            if (msg.ok && msg.audioBase64) {
              if (this._ttsAudioCache.size >= 40) {
                const firstKey = this._ttsAudioCache.keys().next().value;
                this._ttsAudioCache.delete(firstKey);
              }
              this._ttsAudioCache.set(pending.text, msg.audioBase64);
              this._playAudioBase64(msg.audioBase64, pending.seqId);
            } else {
              this._speakViaWebSpeech(pending.text);
            }
          } catch {}
        };
        ws.onerror = () => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            this._ttsWsPromise = null;
            resolve(null);
          }
        };
        ws.onclose = () => {
          if (this._ttsWs === ws) this._ttsWs = null;
        };
      } catch {
        clearTimeout(timer);
        this._ttsWsPromise = null;
        resolve(null);
      }
    });
    return this._ttsWsPromise;
  }

  async _speakText(text, force = false) {
    const clean = (text || '').trim();
    if (!clean) return;
    const now = performance.now();
    if (!force && (!this.voiceEnabled || now - this.lastSpeakTime < 5500)) return;
    this.lastSpeakTime = now;

    this._stopCurrentSpeech();
    const seqId = this._ttsReqSeq;

    if (this._ttsAudioCache.has(clean)) {
      this._playAudioBase64(this._ttsAudioCache.get(clean), seqId);
      return;
    }

    const ws = await this._ensureTtsWs();
    if (seqId !== this._ttsReqSeq) return;
    if (ws && ws.readyState === WebSocket.OPEN) {
      // 超时 4000ms 才降级，避免长句合成尚未完成时抢跑导致双声叠加
      const pending = { seqId, text: clean, fellBack: false, timer: null };
      pending.timer = setTimeout(() => {
        if (this._ttsPending === pending && seqId === this._ttsReqSeq) {
          pending.fellBack = true;
          this._ttsPending = null;
          this._speakViaWebSpeech(clean);
        }
      }, 4000);
      this._ttsPending = pending;
      ws.send(JSON.stringify({ cmd: 'tts', text: clean, voice: 'zh-CN-XiaoxiaoNeural', rate: '+4%', reqId: seqId }));
      return;
    }

    this._speakViaWebSpeech(clean);
  }

  _showToast(msg, durationMs = 2400) {
    const el = this.dom.gestureToast;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      el.classList.add('hidden');
    }, durationMs);
  }

  _renderOrganQuickBar() {
    const icons = {
      brain: '🧠 大脑/小脑',
      heart: '❤️ 心脏',
      lungs: '🫁 肺/气管',
      liver: '🫀 肝脏',
      stomach: '🥣 胃',
      kidneys: '🫘 双肾',
    };
    this.dom.organQuickBar.innerHTML = Object.entries(icons)
      .map(([id, label]) => `<button type="button" class="organ-chip" data-organ-id="${id}">${label}</button>`)
      .join('');

    this.dom.organQuickBar.querySelectorAll('.organ-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.organId;
        const curMode = LAYER_MODES[this.layerIndex].id;
        // 如果当前图层没有显示器官，自动切到“骨骼 + 器官”层方便透视观察
        if (curMode !== 'organs' && curMode !== 'all') {
          const organIdx = LAYER_MODES.findIndex((m) => m.id === 'organs');
          if (organIdx >= 0) this.setLayerByIndex(organIdx);
        }
        this.selectAnatomy({ kind: 'organ', id, label: ORGAN_ENCYCLOPEDIA[id]?.name });
      });
    });
    this._syncLabCard();
  }

  selectAnatomy({ kind, id, label }, toast = true) {
    this.selectedAnatomy = { kind, id };
    this.renderer.setSelectedAnatomy(kind, id);

    // 若处于“解剖急诊室”找茬模式，校验用户点击部位是否为当前病例目标
    if (toast && this.clinicActive && !this.clinicSolved) {
      const c = CLINIC_CASES[this.clinicIdx];
      if (c && c.targets.includes(id)) {
        this.clinicSolved = true;
        this.clinicScore += 100;
        this.soundFx.playSuccess();
        this.dom.clinicScore.textContent = String(this.clinicScore);
        this.dom.clinicBadge.textContent = '✅ 诊断正确 +100分';
        this.dom.clinicBadge.style.color = '#86efac';
        this.dom.clinicResultBox.textContent = `🎉 找对了！${c.explain}`;
        this.dom.clinicResultBox.classList.remove('hidden');
        this.dom.btnNextClinic.textContent = '下一病例 →';
        this.dom.btnNextClinic.classList.add('highlight');
        this._speakText(`诊断正确！${c.explain}`, true);
      } else if (c) {
        this.soundFx.playError();
        this.dom.clinicBadge.textContent = `❌ 点到「${label || id}」，再找找看`;
        this.dom.clinicBadge.style.color = '#fda4af';
      }
    }
    if (this.dom.organQuickBar) {
      this.dom.organQuickBar.querySelectorAll('.organ-chip').forEach((el) => {
        el.classList.toggle('active', kind === 'organ' && el.dataset.organId === id);
      });
    }

    if (kind === 'organ' && ORGAN_ENCYCLOPEDIA[id]) {
      const o = ORGAN_ENCYCLOPEDIA[id];
      this.dom.detailRegion.textContent = `内脏器官 · ${o.system}`;
      this.dom.detailContent.innerHTML = `
        <div class="detail-title">${label || o.name}</div>
        <div class="detail-en">${o.en}</div>
        <div class="detail-kv"><strong>解剖位置：</strong>${o.location}</div>
        <div class="detail-kv"><strong>生理功能：</strong>${o.function}</div>
        <div class="detail-kv"><strong>运动协同：</strong>${o.exerciseLink}</div>
        ${o.funFact ? `<div class="fun-fact-box">💡 <strong>冷知识：</strong>${o.funFact}</div>` : ''}
        ${o.healthTip ? `<div class="health-tip-box">🛡️ <strong>护身贴士：</strong>${o.healthTip}</div>` : ''}
      `;
      if (toast) this._showToast(`已选中器官：${label || o.name}`);
    } else if (kind === 'muscle' && MUSCLE_ENCYCLOPEDIA[id]) {
      const m = MUSCLE_ENCYCLOPEDIA[id];
      this.dom.detailRegion.textContent = `肌肉 · ${m.region}`;
      this.dom.detailContent.innerHTML = `
        <div class="detail-title">${m.name}</div>
        <div class="detail-en">${m.en}</div>
        <div class="detail-kv"><strong>起点：</strong>${m.origin}</div>
        <div class="detail-kv"><strong>止点：</strong>${m.insertion}</div>
        <div class="detail-kv"><strong>支配关节：</strong>${m.joints.join('、')}</div>
        <div class="detail-kv"><strong>主要功能：</strong>${m.actions}</div>
        <div class="detail-kv"><strong>拮抗肌：</strong>${m.antagonist}</div>
        <div class="detail-kv"><strong>生物力学规律：</strong>${m.mechanics}</div>
      `;
      if (toast) this._showToast(`已选中肌肉：${label || m.name}`);
    } else if (kind === 'bone' && BONE_ENCYCLOPEDIA[id]) {
      const b = BONE_ENCYCLOPEDIA[id];
      this.dom.detailRegion.textContent = `骨骼 · ${b.region}`;
      this.dom.detailContent.innerHTML = `
        <div class="detail-title">${label ? `${label}（${b.name}）` : b.name}</div>
        <div class="detail-en">${b.en}</div>
        <div class="detail-kv"><strong>解剖结构：</strong>${b.structure}</div>
        <div class="detail-kv"><strong>力学作用：</strong>${b.mechanics}</div>
      `;
      if (toast) this._showToast(`已选中骨骼：${label || b.name}`);
    }
  }

  /**
   * 从视觉关键点识别用户当前动作类别（用于驱动标准生物力学演示，避免单目摄像头噪声直接引起骨骼乱动）
   */
  _classifyCameraAction(j, poseData) {
    if (!j) return 'standing_neutral';

    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    const angleDeg = (a, b, c) => {
      const v1x = a.x - b.x, v1y = a.y - b.y, v1z = a.z - b.z;
      const v2x = c.x - b.x, v2y = c.y - b.y, v2z = c.z - b.z;
      const l1 = Math.hypot(v1x, v1y, v1z);
      const l2 = Math.hypot(v2x, v2y, v2z);
      if (l1 < 1e-4 || l2 < 1e-4) return 180;
      const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y + v1z * v2z) / (l1 * l2)));
      return (Math.acos(cos) * 180) / Math.PI;
    };
    const shoulderAbdDeg = (sh, el) => {
      const dy = el.y - sh.y;
      const len = dist(sh, el);
      if (len < 1e-4) return 0;
      const cosDown = Math.max(-1, Math.min(1, -dy / len));
      return (Math.acos(cosDown) * 180) / Math.PI;
    };

    // 1. 双手高举过头 -> 站姿推举
    if (j.wristL.y > j.shoulderL.y + 0.14 && j.wristR.y > j.shoulderR.y + 0.14) {
      return 'overhead_press';
    }

    const elbowL = angleDeg(j.shoulderL, j.elbowL, j.wristL);
    const elbowR = angleDeg(j.shoulderR, j.elbowR, j.wristR);
    const abdL = shoulderAbdDeg(j.shoulderL, j.elbowL);
    const abdR = shoulderAbdDeg(j.shoulderR, j.elbowR);

    // 2. 侧平举：单侧或双侧外展 48°~125° 且手臂较直、向两侧展开
    const isLatL = abdL >= 48 && abdL <= 125 && elbowL >= 120 && Math.abs(j.wristL.x - j.shoulderL.x) > 0.28;
    const isLatR = abdR >= 48 && abdR <= 125 && elbowR >= 120 && Math.abs(j.wristR.x - j.shoulderR.x) > 0.28;
    if (isLatL || isLatR) {
      return 'lateral_raise';
    }

    // 3. 二头弯举 / 举手：任一侧屈肘 (<112°) 且手腕上抬高于肘部
    const isCurlL = elbowL < 112 && j.wristL.y > j.elbowL.y + 0.05;
    const isCurlR = elbowR < 112 && j.wristR.y > j.elbowR.y + 0.05;
    if (isCurlL || isCurlR) {
      return 'bicep_curl';
    }

    // 4. 下肢动作：仅当全身（髋/膝）明确在画面内时判定，防止坐姿误触发
    const lm = poseData && poseData.landmarks2D;
    const hasLower = lm && lm[23] && lm[24] && lm[25] && lm[26]
      && (lm[23].visibility ?? 1) >= 0.6 && (lm[24].visibility ?? 1) >= 0.6
      && (lm[25].visibility ?? 1) >= 0.6 && (lm[26].visibility ?? 1) >= 0.6
      && lm[25].y < 0.94 && lm[26].y < 0.94;
    if (hasLower) {
      const kneeL = angleDeg(j.hipL, j.kneeL, j.ankleL);
      const kneeR = angleDeg(j.hipR, j.kneeR, j.ankleR);
      if ((kneeL + kneeR) * 0.5 < 142) {
        return 'squat';
      }
      if (Math.abs(j.kneeL.y - j.kneeR.y) > 0.16) {
        return 'high_knees';
      }
    }

    return 'standing_neutral';
  }

  _tick(nowMs) {
    const dt = Math.min(0.05, Math.max(0.004, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;

    // 1. 摄像头模式下，持续运行视觉帧（即使姿势定格，手势依然可解冻或旋转模型！）
    if (this.mode === 'camera') {
      this.vision.processFrame(nowMs);
    }

    // 2. 更新骨架姿态与生物力学解算
    if (!this.isFrozen) {
      let rawJoints = null;
      let forcedPattern = null;

      if (this.mode === 'camera') {
        const targetAction = this._classifyCameraAction(this.latestCameraJoints, this.latestPoseData);
        if (targetAction !== this.cameraActionCandidate) {
          this.cameraActionCandidate = targetAction;
          this.cameraActionHoldSec = 0;
        } else {
          this.cameraActionHoldSec += dt;
          if (this.cameraActionHoldSec >= 0.26 && this.cameraDetectedAction !== targetAction) {
            this.cameraDetectedAction = targetAction;
            this.demoTime = 0;
            this._syncModeUI();
            const actionNames = {
              standing_neutral: '自然直立',
              bicep_curl: '二头弯举',
              lateral_raise: '哑铃侧平举',
              overhead_press: '站姿推举',
              squat: '徒手深蹲',
              high_knees: '高抬腿',
            };
            if (targetAction !== 'standing_neutral') {
              this._showToast(`🎯 识别到「${actionNames[targetAction]}」，已同步标准力学演绎`);
            }
          }
        }
        this.demoTime += dt * this.speeds[this.speedIndex];
        rawJoints = generateDemoPose(this.cameraDetectedAction, this.demoTime, {
          tuckEnabled: this.tuckEnabled,
          gravityG: this.gravityG,
        });
        forcedPattern = this.cameraDetectedAction;
      } else {
        this.demoTime += dt * this.speeds[this.speedIndex];
        rawJoints = generateDemoPose(this.activePresetId, this.demoTime, {
          tuckEnabled: this.tuckEnabled,
          gravityG: this.gravityG,
        });
        forcedPattern = this.activePresetId;
      }

      // 摄像头动作识别模式下使用平滑插值切换标准动作，演示模式直通解析物理曲线
      const finalJoints = this.mode === 'camera'
        ? this.bioEngine.smoothJoints(rawJoints, 0.22, false, dt)
        : rawJoints;
      this.currentBioState = this.bioEngine.analyze(finalJoints, dt, forcedPattern, {
        gravityG: this.gravityG,
        dumbbellKg: this.dumbbellKg,
      });
      this.renderer.updatePose(finalJoints, this.currentBioState);
      const smoothed = finalJoints;

      // 心跳声联动 & 极限负荷预警
      if (this.currentBioState) {
        this.soundFx.tickHeartbeat(this.currentBioState.heartRate, nowMs);
        if (this.currentBioState.overload && nowMs - this.lastOverloadMs > 4200) {
          this.lastOverloadMs = nowMs;
          this.soundFx.playAlert();
          this._showToast(this.currentBioState.overload.label, 3000);
        }
        // 摄像头模式下统计动作次数与连击反馈
        if (this.mode === 'camera' && this.cameraDetectedAction !== 'standing_neutral') {
          if (this.cameraPrevPhase === 'up' && this.currentBioState.phase === 'down') {
            this.cameraRepCount += 1;
            this.soundFx.playRep(this.cameraRepCount);
            if (this.cameraRepCount % 3 === 0) {
              this._showToast(`🔥 动作标准！已完成 ${this.cameraRepCount} 次，评分 S 级`, 2200);
            }
          }
          this.cameraPrevPhase = this.currentBioState.phase;
        }
      }

      // 更新前空翻物理实时指标 & 挑战赛判定
      if (smoothed.flipPhysics && this.dom.valInertia) {
        this.dom.valInertia.textContent = `${smoothed.flipPhysics.inertiaRatio.toFixed(2)} I₀`;
        this.dom.valOmega.textContent = `${smoothed.flipPhysics.angularVelDeg} °/s`;
      }
      if (this.challengeActive && this.currentBioState && !this.challengeSolved) {
        const task = CHALLENGE_TASKS[this.challengeIdx];
        const targetHoldSec = 1.0;
        if (task.check(this.currentBioState)) {
          this.challengeHoldSec += dt;
          const pct = Math.min(100, Math.round((this.challengeHoldSec / targetHoldSec) * 100));
          this.dom.challengeBar.style.width = `${pct}%`;
          if (pct >= 100) {
            this.challengeSolved = true;
            this.soundFx.playSuccess();
            this.dom.challengeSuccessBox.textContent = `🏆 挑战成功！获得称号：${task.badge}`;
            this.dom.challengeSuccessBox.classList.remove('hidden');
            this.dom.btnNextChallenge.textContent = '下一题 →';
            this.dom.btnNextChallenge.classList.add('highlight');
            this._showToast(`🏆 挑战成功！获得称号：${task.badge}`, 3600);
            this._speakText(`恭喜挑战成功！获得称号，${task.badge}`, true);
          }
        } else {
          this.challengeHoldSec = Math.max(0, this.challengeHoldSec - dt * 0.08);
          this.dom.challengeBar.style.width = `${Math.round((this.challengeHoldSec / targetHoldSec) * 100)}%`;
        }
      }
    } else if (this.bioEngine.smoothedJoints && this.currentBioState) {
      // 定格时持续刷新脉冲高亮与力学标注朝向
      this.renderer.updatePose(this.bioEngine.smoothedJoints, this.currentBioState);
    }

    // 3. 满帧渲染 Three.js 场景
    this.renderer.render();

    // 4. 节流刷新右侧生物力学面板（约 12Hz，清晰不抖眼）
    if (nowMs - this.lastUiUpdateMs > 85 && this.currentBioState) {
      this.lastUiUpdateMs = nowMs;
      this._renderInspector(this.currentBioState);
    }

    requestAnimationFrame((t) => this._tick(t));
  }

  _renderInspector(bio) {
    const { patternInfo, phase, phaseTip, activeMuscleList, angles } = bio;

    // 1. 动作规律与阶段卡片
    this.dom.patternTitle.textContent = patternInfo.title;
    this.dom.leverTag.textContent = `⚙️ ${patternInfo.leverType}`;
    this.dom.phaseTip.textContent = phaseTip;
    this.dom.patternExplanation.textContent = patternInfo.explanation;
    this.dom.compTip.textContent = patternInfo.compensationTip;

    const phaseLabel =
      phase === 'up' ? '向心发力期' : phase === 'down' ? '离心控制期' : '等长 / 平衡';
    this.dom.phaseBadge.textContent = phaseLabel;
    this.dom.phaseBadge.className = `phase-badge ${phase}`;

    // 若开启语音，动作模式变化时自动播报
    if (this.voiceEnabled && patternInfo.id !== this.lastSpokenPattern && patternInfo.id !== 'standing_neutral') {
      this.lastSpokenPattern = patternInfo.id;
      this._speakText(`检测到${patternInfo.title}。${patternInfo.explanation}`);
    }

    if (this.dom.heartRatePill && bio.heartRate) {
      this.dom.heartRatePill.textContent = `❤️ ${bio.heartRate} BPM`;
    }

    // 2. 肌肉发力实时榜（复用固定 DOM 槽位原地更新，保持点击与悬停稳定）
    if (this.dom.muscleList.children.length !== activeMuscleList.length) {
      this.dom.muscleList.innerHTML = activeMuscleList
        .map(
          () => `
          <div class="muscle-row">
            <div class="muscle-row-top">
              <span class="muscle-name"></span>
              <span class="muscle-meta">
                <span class="state-pill"></span>
                <span class="pct-text"></span>
              </span>
            </div>
            <div class="bar-track">
              <div class="bar-fill"></div>
            </div>
          </div>
        `
        )
        .join('');
    }

    activeMuscleList.forEach((m, idx) => {
      const row = this.dom.muscleList.children[idx];
      if (!row) return;
      const pct = Math.round(m.activation * 100);
      const meta = CONTRACTION_META[m.state] || CONTRACTION_META.rest;
      const isSel =
        this.selectedAnatomy &&
        this.selectedAnatomy.kind === 'muscle' &&
        this.selectedAnatomy.id === m.id;
      row.dataset.muscleId = m.id;
      row.classList.toggle('selected', Boolean(isSel));
      row.querySelector('.muscle-name').textContent = m.name;
      const pill = row.querySelector('.state-pill');
      pill.textContent = meta.short;
      pill.className = `state-pill ${m.state}`;
      row.querySelector('.pct-text').textContent = `${pct}%`;
      const fill = row.querySelector('.bar-fill');
      fill.style.width = `${pct}%`;
      fill.style.background = meta.colorHex;
    });

    // 3. 实时关节角度网格
    const angleItems = [
      ['左肘夹角', `${Math.round(angles.elbowL)}°`],
      ['右肘夹角', `${Math.round(angles.elbowR)}°`],
      ['左肩外展', `${Math.round(angles.shoulderL)}°`],
      ['右肩外展', `${Math.round(angles.shoulderR)}°`],
      ['左膝夹角', `${Math.round(angles.kneeL)}°`],
      ['右膝夹角', `${Math.round(angles.kneeR)}°`],
      ['躯干前倾', `${Math.round(angles.trunkLean)}°`],
      ['平均髋角', `${Math.round((angles.hipL + angles.hipR) * 0.5)}°`],
    ];
    this.dom.angleGrid.innerHTML = angleItems
      .map(
        ([label, val]) => `
        <div class="angle-cell">
          <span class="angle-label">${label}</span>
          <span class="angle-val">${val}</span>
        </div>
      `
      )
      .join('');
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__anatomyApp = new AnatomyMotionApp();
});
