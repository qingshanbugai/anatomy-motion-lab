import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { CONTRACTION_META } from './anatomyData.js';

const UP_Y = new THREE.Vector3(0, 1, 0);
const TMP_V1 = new THREE.Vector3();
const TMP_V2 = new THREE.Vector3();
const TMP_MID = new THREE.Vector3();
const TMP_DIR = new THREE.Vector3();
const TMP_QUAT = new THREE.Quaternion();
const TMP_MAT = new THREE.Matrix4();

/**
 * GLB 模型统一缩放因子（原始模型高约 4.09，缩放到约 1.72m 标准人体）
 */
const GLB_SCALE = 0.42;

/**
 * 根据 BodyParts3D 英文节点名，判定其所属运动分段、解剖百科类别与中文名称
 */
function classifyBoneNode(name) {
  const n = name.toLowerCase();
  const isLeft = n.startsWith('left-');
  const isRight = n.startsWith('right-');
  const side = isLeft ? 'L' : isRight ? 'R' : 'C';
  const sideCn = isLeft ? '左' : isRight ? '右' : '';

  // 1. 颅骨（22块）
  if (
    /frontal|parietal|occipital|temporal|sphenoid|ethmoid|nasal|lacrimal|zygomatic|maxilla|palatine|vomer|mandible|hyoid/.test(n)
  ) {
    const labelMap = {
      'frontal-bone': '额骨',
      mandible: '下颌骨',
      'occipital-bone': '枕骨',
      'right-parietal-bone': '右顶骨',
      'left-parietal-bone': '左顶骨',
      'right-zygomatic-bone': '右颧骨',
      'left-zygomatic-bone': '左颧骨',
      'right-maxilla': '右上颌骨',
      'left-maxilla': '左上颌骨',
    };
    return { segment: 'skull', anatomyId: 'skull', label: labelMap[n] || `${sideCn}颅骨`, kindTag: 'bone' };
  }

  // 2. 颈椎 C1-C7
  if (/atlas-c1|axis-c2|cervical-vertebra|disc-c/.test(n)) {
    return {
      segment: 'cervical',
      anatomyId: 'spine',
      label: n.includes('disc') ? '颈椎间盘' : `颈椎 (${n.split('-').pop().toUpperCase()})`,
      kindTag: n.includes('disc') ? 'disc' : 'bone',
    };
  }

  // 3. 胸椎与胸廓（胸骨、肋骨、肋软骨、肩胛骨、锁骨）
  if (/thoracic-vertebra|disc-t|sternum|rib|costal-cartilage/.test(n)) {
    if (n.includes('sternum')) {
      return { segment: 'thorax', anatomyId: 'ribcage', label: n.includes('manubrium') ? '胸骨柄' : '胸骨体', kindTag: 'bone' };
    }
    if (n.includes('costal-cartilage')) {
      return { segment: 'thorax', anatomyId: 'ribcage', label: `${sideCn}肋软骨`, kindTag: 'cartilage' };
    }
    if (n.includes('rib')) {
      return { segment: 'thorax', anatomyId: 'ribcage', label: `${sideCn}肋骨`, kindTag: 'bone' };
    }
    return {
      segment: 'thorax',
      anatomyId: 'spine',
      label: n.includes('disc') ? '胸椎间盘' : `胸椎 (${n.split('-').pop().toUpperCase()})`,
      kindTag: n.includes('disc') ? 'disc' : 'bone',
    };
  }

  if (n.includes('clavicle')) {
    return { segment: `clavicle_${side}`, anatomyId: 'clavicle', label: `${sideCn}锁骨`, kindTag: 'bone' };
  }
  if (n.includes('scapula')) {
    return { segment: 'thorax', anatomyId: 'clavicle', label: `${sideCn}肩胛骨`, kindTag: 'bone' };
  }

  // 4. 腰椎、骶骨、髋骨（腰椎独立为可弯曲段）
  if (/lumbar-vertebra|disc-l/.test(n)) {
    return {
      segment: 'lumbar',
      anatomyId: 'spine',
      label: n.includes('disc') ? '腰椎间盘' : `腰椎 (${n.split('-').pop().toUpperCase()})`,
      kindTag: n.includes('disc') ? 'disc' : 'bone',
    };
  }
  if (n === 'sacrum') {
    return { segment: 'pelvis', anatomyId: 'pelvis', label: '骶骨', kindTag: 'bone' };
  }
  if (n.includes('hip-bone')) {
    return { segment: 'pelvis', anatomyId: 'pelvis', label: `${sideCn}髋骨（髂/坐/耻骨）`, kindTag: 'bone' };
  }

  // 5. 上肢
  if (n.includes('humerus')) {
    return { segment: `upperArm_${side}`, anatomyId: 'humerus', label: `${sideCn}肱骨`, kindTag: 'bone' };
  }
  if (n.includes('radius') || n.includes('ulna')) {
    const boneName = n.includes('radius') ? '桡骨' : '尺骨';
    return { segment: `forearm_${side}`, anatomyId: 'forearm_bone', label: `${sideCn}${boneName}`, kindTag: 'bone' };
  }
  if (/scaphoid|lunate|triquetral|pisiform|trapezium|trapezoid|capitate|hamate|metacarpal|finger|thumb/.test(n)) {
    return { segment: `hand_${side}`, anatomyId: 'forearm_bone', label: `${sideCn}手骨（腕/掌/指骨）`, kindTag: 'bone' };
  }

  // 6. 下肢
  if (n.includes('femur')) {
    return { segment: `thigh_${side}`, anatomyId: 'femur', label: `${sideCn}股骨`, kindTag: 'bone' };
  }
  if (n.includes('patella')) {
    return { segment: `patella_${side}`, anatomyId: 'tibia', label: `${sideCn}髌骨`, kindTag: 'bone' };
  }
  if (n.includes('tibia') || n.includes('fibula')) {
    const boneName = n.includes('tibia') ? '胫骨' : '腓骨';
    return { segment: `shin_${side}`, anatomyId: 'tibia', label: `${sideCn}${boneName}`, kindTag: 'bone' };
  }
  if (/talus|calcaneus|navicular|cuboid|cuneiform|metatarsal|toe|foot/.test(n)) {
    return { segment: `foot_${side}`, anatomyId: 'tibia', label: `${sideCn}足骨（跗/跖/趾骨）`, kindTag: 'bone' };
  }

  return { segment: 'thorax', anatomyId: 'spine', label: name, kindTag: 'bone' };
}

/**
 * 程序化生成真实骨骼肌横纹肌纤维纹理（带两端白色肌腱过渡 + 纵向肌束条纹）
 */
function createMuscleFiberTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');

  // 基础纵向渐变：两端偏浅（肌腱），中间饱满（肌腹）
  const vGrad = ctx.createLinearGradient(0, 0, 0, 256);
  vGrad.addColorStop(0.0, '#e2d8d5');
  vGrad.addColorStop(0.14, '#c48688');
  vGrad.addColorStop(0.5, '#b8686d');
  vGrad.addColorStop(0.86, '#c48688');
  vGrad.addColorStop(1.0, '#e2d8d5');
  ctx.fillStyle = vGrad;
  ctx.fillRect(0, 0, 256, 256);

  // 绘制纵向肌纤维束明暗条纹
  for (let x = 0; x < 256; x += 4) {
    const shade = Math.sin(x * 0.45) * 0.5 + 0.5;
    ctx.fillStyle = `rgba(255, 255, 255, ${0.04 + shade * 0.08})`;
    ctx.fillRect(x, 18, 2, 220);
    ctx.fillStyle = `rgba(40, 8, 12, ${0.05 + (1 - shade) * 0.09})`;
    ctx.fillRect(x + 2, 18, 2, 220);
  }

  // 轻微横向横纹质感
  for (let y = 24; y < 232; y += 6) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
    ctx.fillRect(0, y, 256, 1);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/**
 * 程序化生成医学骨骼标本微孔骨密质纹理
 */
function createBoneTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#efe7d6';
  ctx.fillRect(0, 0, 256, 256);

  for (let i = 0; i < 650; i++) {
    const x = (Math.sin(i * 12.9898) * 43758.5453 % 1 + 1) % 1 * 256;
    const y = (Math.sin(i * 78.233) * 43758.5453 % 1 + 1) % 1 * 256;
    const r = 1 + (i % 3);
    ctx.fillStyle = i % 2 === 0 ? 'rgba(180, 165, 140, 0.14)' : 'rgba(255, 252, 245, 0.16)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/**
 * 创建纺锤形肌腹几何体（两端渐细成肌腱，中间饱满）
 */
function createMuscleBellyGeometry(radialSegments = 14, heightSegments = 12) {
  const points = [];
  for (let i = 0; i <= heightSegments; i++) {
    const t = i / heightSegments;
    const y = t - 0.5;
    const belly = Math.pow(Math.sin(t * Math.PI), 0.72);
    const radius = 0.08 + 0.92 * belly;
    points.push(new THREE.Vector2(radius, y));
  }
  return new THREE.LatheGeometry(points, radialSegments);
}

/**
 * 创建可更新文字的 3D 浮动标签 Sprite
 */
function createAngleSprite() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 84;
  const ctx = canvas.getContext('2d');
  const texture = new THREE.CanvasTexture(canvas);
  texture.minFilter = THREE.LinearFilter;
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: false,
  });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(0.21, 0.072, 1);
  sprite.renderOrder = 999;
  return { sprite, canvas, ctx, texture, lastText: '' };
}

function updateAngleSprite(labelObj, text, accent = '#38bdf8') {
  if (labelObj.lastText === text) return;
  labelObj.lastText = text;
  const { ctx, canvas, texture } = labelObj;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const pad = 8;
  const r = 20;
  ctx.fillStyle = 'rgba(11, 18, 32, 0.86)';
  ctx.strokeStyle = accent;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(pad, pad, canvas.width - pad * 2, canvas.height - pad * 2, r);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#f1f5f9';
  ctx.font = 'bold 28px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 1);
  texture.needsUpdate = true;
}

export class SkeletonRenderer {
  constructor(container, { onSelectAnatomy } = {}) {
    this.container = container;
    this.onSelectAnatomy = onSelectAnatomy || (() => {});
    this.layerMode = 'both';
    this.selectedKey = null;
    this.clock = new THREE.Clock();
    this.isModelReady = false;
    this.pickables = [];
    this.allBoneMats = [];
    this.muscleTexture = createMuscleFiberTexture();
    this.boneTexture = createBoneTexture();
    this._lastHighlightedKey = null;
    this.explodeFactor = 0;
    this._currentExplode = 0;

    this._initScene();
    this._initEnvironment();
    this._initSegmentGroups();
    this._initOrganMeshes();
    this._initMuscleMeshes();
    this._initMechanicsOverlay();
    this._initOverloadMarker();
    this._initInteraction();
    this._loadRealSkeletonGLB();
    this._loadRealOrgansGLB();

    this._resizeObserver = new ResizeObserver(() => this.resize());
    this._resizeObserver.observe(container);
    this.resize();
  }

  _initOverloadMarker() {
    const geo = new THREE.RingGeometry(0.065, 0.095, 32);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xff2e4c,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
    });
    this.overloadMarker = new THREE.Mesh(geo, mat);
    this.overloadMarker.visible = false;
    this.overloadMarker.renderOrder = 10;
    this.rootGroup.add(this.overloadMarker);
  }

  setExplodeFactor(val) {
    this.explodeFactor = THREE.MathUtils.clamp(Number(val) || 0, 0, 1);
  }

  captureSnapshot() {
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL('image/png');
  }

  _initScene() {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x090f1d);
    this.scene.fog = new THREE.FogExp2(0x090f1d, 0.11);

    this.camera = new THREE.PerspectiveCamera(42, 1, 0.05, 30);
    this.defaultCamPos = new THREE.Vector3(0.0, 1.06, 3.05);
    this.defaultTarget = new THREE.Vector3(0.0, 0.86, 0.0);
    this.camera.position.copy(this.defaultCamPos);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.18;
    this.container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.copy(this.defaultTarget);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 0.95;
    this.controls.maxDistance = 5.5;
    this.controls.maxPolarAngle = Math.PI * 0.56;
    this.controls.update();

    // 实验室医学标本布光
    const hemi = new THREE.HemisphereLight(0xe0f2fe, 0x1e293b, 0.95);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfffaf0, 1.75);
    keyLight.position.set(2.2, 3.8, 2.9);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 10;
    keyLight.shadow.camera.left = -1.6;
    keyLight.shadow.camera.right = 1.6;
    keyLight.shadow.camera.top = 2.4;
    keyLight.shadow.camera.bottom = -0.4;
    keyLight.shadow.bias = -0.0004;
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.78);
    rimLight.position.set(-2.6, 2.2, -2.4);
    this.scene.add(rimLight);

    const fillLight = new THREE.DirectionalLight(0xfef3c7, 0.45);
    fillLight.position.set(-1.8, 0.9, 2.2);
    this.scene.add(fillLight);

    this.rootGroup = new THREE.Group();
    this.scene.add(this.rootGroup);
  }

  _initEnvironment() {
    const floorGeo = new THREE.CircleGeometry(2.6, 48);
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x0e172a,
      roughness: 0.88,
      metalness: 0.15,
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);

    const grid = new THREE.PolarGridHelper(2.2, 12, 6, 48, 0x1e3a5f, 0x15253d);
    grid.position.y = 0.002;
    this.scene.add(grid);

    const ringGeo = new THREE.RingGeometry(0.54, 0.56, 64);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.28,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.004;
    this.scene.add(ring);
  }

  _initSegmentGroups() {
    this.boneGroup = new THREE.Group();
    this.rootGroup.add(this.boneGroup);

    const segNames = [
      'skull',
      'cervical',
      'thorax',
      'lumbar',
      'pelvis',
      'clavicle_L',
      'clavicle_R',
      'upperArm_L',
      'upperArm_R',
      'forearm_L',
      'forearm_R',
      'hand_L',
      'hand_R',
      'thigh_L',
      'thigh_R',
      'patella_L',
      'patella_R',
      'shin_L',
      'shin_R',
      'foot_L',
      'foot_R',
    ];

    this.segments = {};
    segNames.forEach((name) => {
      const grp = new THREE.Group();
      this.boneGroup.add(grp);
      this.segments[name] = grp;
    });

    // 记录每段在原 GLB 坐标系下的“近端锚点(pivot)”与“静止轴向量(restDir)”
    this.segmentMeta = {};
    this._initFistGroups();
  }

  /**
   * 构造咏春/握拳动作专用的 3D 解剖握拳骨骼（掌骨 + 90°卷曲指骨 + 横扣拇指）
   */
  _initFistGroups() {
    const fistMat = new THREE.MeshStandardMaterial({
      color: 0xece4d2,
      map: this.boneTexture,
      roughness: 0.50,
      metalness: 0.04,
      emissive: 0x16130f,
    });
    this.allBoneMats.push(fistMat);

    const buildFist = (sideSign) => {
      const fg = new THREE.Group();
      fg.userData.isFistGroup = true;
      fg.visible = false;

      // 腕骨基座
      const carpal = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.022, 0.056), fistMat);
      carpal.position.set(0, -0.012, 0);
      fg.add(carpal);

      // 四指掌骨 + 90°卷曲近节指骨 + 内扣中节指骨
      const zOffsets = [0.022, 0.007, -0.008, -0.023];
      zOffsets.forEach((zOff, idx) => {
        const metaLen = 0.048 - idx * 0.002;
        const meta = new THREE.Mesh(new THREE.CylinderGeometry(0.0052, 0.0062, metaLen, 8), fistMat);
        meta.position.set(0, -0.02 - metaLen * 0.5, zOff);
        fg.add(meta);

        // 拳峰指节球
        const knuckle = new THREE.Mesh(new THREE.SphereGeometry(0.0072, 8, 8), fistMat);
        knuckle.position.set(0, -0.02 - metaLen, zOff);
        fg.add(knuckle);

        // 近节指骨向掌心内侧（-sideSign * X）折弯 90°
        const prox = new THREE.Mesh(new THREE.CylinderGeometry(0.0052, 0.0058, 0.032, 8), fistMat);
        prox.rotation.z = Math.PI * 0.5;
        prox.position.set(-sideSign * 0.016, -0.02 - metaLen, zOff);
        fg.add(prox);

        // 中/远节指骨向腕部回折握紧
        const dist = new THREE.Mesh(new THREE.CylinderGeometry(0.0046, 0.0052, 0.028, 8), fistMat);
        dist.position.set(-sideSign * 0.030, -0.02 - metaLen + 0.014, zOff);
        fg.add(dist);
      });

      // 大拇指从前侧横扣压在食指/中指外侧
      const thumb1 = new THREE.Mesh(new THREE.CylinderGeometry(0.0055, 0.0065, 0.034, 8), fistMat);
      thumb1.rotation.x = Math.PI * 0.36;
      thumb1.rotation.z = -sideSign * 0.35;
      thumb1.position.set(-sideSign * 0.014, -0.038, 0.028);
      fg.add(thumb1);

      const thumb2 = new THREE.Mesh(new THREE.CylinderGeometry(0.0048, 0.0055, 0.026, 8), fistMat);
      thumb2.rotation.x = Math.PI * 0.5;
      thumb2.position.set(-sideSign * 0.032, -0.052, 0.014);
      fg.add(thumb2);

      return fg;
    };

    this.fistGroups = {
      L: buildFist(1),
      R: buildFist(-1),
    };
    this.segments.hand_L.add(this.fistGroups.L);
    this.segments.hand_R.add(this.fistGroups.R);
  }

  _registerPickable(mesh, kind, id, label) {
    mesh.userData = { kind, id, label };
    this.pickables.push(mesh);
    return mesh;
  }

  async _loadRealSkeletonGLB() {
    const loader = new GLTFLoader();
    try {
      const gltf = await loader.loadAsync('./models/skeleton.glb');
      const root = gltf.scene;
      root.updateMatrixWorld(true);

      // 收集所有带几何体的骨骼 Mesh 及其在 GLB 空间中的世界包围盒
      const boneItems = [];
      const segBoxes = {};

      root.traverse((obj) => {
        if (!obj.isMesh) return;
        const info = classifyBoneNode(obj.name || '');
        obj.geometry.computeBoundingBox();
        const worldBox = obj.geometry.boundingBox.clone().applyMatrix4(obj.matrixWorld);
        boneItems.push({ obj, info, worldBox });

        if (!segBoxes[info.segment]) {
          segBoxes[info.segment] = worldBox.clone();
        } else {
          segBoxes[info.segment].union(worldBox);
        }
      });

      // 基于实际骨骼包围盒精确提取人体解剖枢轴（单位：GLB 原始坐标）
      const getCenter = (name) => {
        const found = boneItems.find((b) => b.obj.name === name);
        return found ? found.worldBox.getCenter(new THREE.Vector3()) : null;
      };
      const getBox = (name) => {
        const found = boneItems.find((b) => b.obj.name === name);
        return found ? found.worldBox : null;
      };

      // 提取主要骨性标志点（全部先保留在 GLB 原空间，随后统一乘 GLB_SCALE）
      const boxHumL = getBox('left-humerus');
      const boxHumR = getBox('right-humerus');
      const boxRadL = getBox('left-radius');
      const boxRadR = getBox('right-radius');
      const boxFemL = getBox('left-femur');
      const boxFemR = getBox('right-femur');
      const boxTibL = getBox('left-tibia');
      const boxTibR = getBox('right-tibia');
      const boxPelvis = segBoxes.pelvis;
      const boxThorax = segBoxes.thorax;
      const boxSkull = segBoxes.skull;
      const boxFootL = segBoxes.foot_L;
      const boxFootR = segBoxes.foot_R;

      const boxC7 = getBox('seventh-cervical-vertebra-c7');
      const boxC1 = getBox('atlas-c1');
      const boxL5 = getBox('fifth-lumbar-vertebra-l5');
      const boxClavL = getBox('left-clavicle');
      const boxClavR = getBox('right-clavicle');

      // 计算各段静止枢轴与方向向量（GLB 空间中，然后乘 GLB_SCALE）
      const s = GLB_SCALE;
      const cervicalBase = new THREE.Vector3(0, boxC7.min.y + 0.02, (boxC7.min.z + boxC7.max.z) * 0.5).multiplyScalar(s);
      const skullBase = new THREE.Vector3(0, boxC1.max.y - 0.01, (boxC1.min.z + boxC1.max.z) * 0.5).multiplyScalar(s);
      const lumbarBase = new THREE.Vector3(0, boxL5.min.y, (boxL5.min.z + boxL5.max.z) * 0.5).multiplyScalar(s);
      const clavPivotL = new THREE.Vector3(boxClavL.min.x + 0.02, (boxClavL.min.y + boxClavL.max.y) * 0.5, boxClavL.max.z - 0.03).multiplyScalar(s);
      const clavPivotR = new THREE.Vector3(boxClavR.max.x - 0.02, (boxClavR.min.y + boxClavR.max.y) * 0.5, boxClavR.max.z - 0.03).multiplyScalar(s);

      const pivotOf = {
        skull: skullBase,
        cervical: cervicalBase,
        thorax: new THREE.Vector3(0, (boxThorax.min.y + boxThorax.max.y) * 0.5, (boxThorax.min.z + boxThorax.max.z) * 0.5).multiplyScalar(s),
        lumbar: lumbarBase,
        pelvis: new THREE.Vector3(0, (boxPelvis.min.y + boxPelvis.max.y) * 0.5, (boxPelvis.min.z + boxPelvis.max.z) * 0.5).multiplyScalar(s),
        clavicle_L: clavPivotL,
        clavicle_R: clavPivotR,

        // 肩关节枢纽：肱骨顶端偏内侧（肱骨头）
        upperArm_L: new THREE.Vector3(boxHumL.min.x + 0.07, boxHumL.max.y - 0.06, (boxHumL.min.z + boxHumL.max.z) * 0.5).multiplyScalar(s),
        upperArm_R: new THREE.Vector3(boxHumR.max.x - 0.07, boxHumR.max.y - 0.06, (boxHumR.min.z + boxHumR.max.z) * 0.5).multiplyScalar(s),

        // 肘关节枢纽：桡骨上端与肱骨下端交界
        forearm_L: new THREE.Vector3((boxRadL.min.x + boxRadL.max.x) * 0.5, boxRadL.max.y - 0.02, (boxRadL.min.z + boxRadL.max.z) * 0.5).multiplyScalar(s),
        forearm_R: new THREE.Vector3((boxRadR.min.x + boxRadR.max.x) * 0.5, boxRadR.max.y - 0.02, (boxRadR.min.z + boxRadR.max.z) * 0.5).multiplyScalar(s),

        // 腕关节枢纽：桡骨下端
        hand_L: new THREE.Vector3((boxRadL.min.x + boxRadL.max.x) * 0.5, boxRadL.min.y, (boxRadL.min.z + boxRadL.max.z) * 0.5).multiplyScalar(s),
        hand_R: new THREE.Vector3((boxRadR.min.x + boxRadR.max.x) * 0.5, boxRadR.min.y, (boxRadR.min.z + boxRadR.max.z) * 0.5).multiplyScalar(s),

        // 髋关节枢纽：股骨头上端内侧
        thigh_L: new THREE.Vector3(boxFemL.min.x + 0.06, boxFemL.max.y - 0.05, (boxFemL.min.z + boxFemL.max.z) * 0.5).multiplyScalar(s),
        thigh_R: new THREE.Vector3(boxFemR.max.x - 0.06, boxFemR.max.y - 0.05, (boxFemR.min.z + boxFemR.max.z) * 0.5).multiplyScalar(s),

        // 膝关节枢纽：胫骨平台上端
        shin_L: new THREE.Vector3((boxTibL.min.x + boxTibL.max.x) * 0.5, boxTibL.max.y - 0.02, (boxTibL.min.z + boxTibL.max.z) * 0.5).multiplyScalar(s),
        shin_R: new THREE.Vector3((boxTibR.min.x + boxTibR.max.x) * 0.5, boxTibR.max.y - 0.02, (boxTibR.min.z + boxTibR.max.z) * 0.5).multiplyScalar(s),

        // 髌骨自身中心
        patella_L: getCenter('left-patella').multiplyScalar(s),
        patella_R: getCenter('right-patella').multiplyScalar(s),

        // 踝关节枢纽：胫骨下端
        foot_L: new THREE.Vector3((boxTibL.min.x + boxTibL.max.x) * 0.5, boxTibL.min.y + 0.02, (boxTibL.min.z + boxTibL.max.z) * 0.5).multiplyScalar(s),
        foot_R: new THREE.Vector3((boxTibR.min.x + boxTibR.max.x) * 0.5, boxTibR.min.y + 0.02, (boxTibR.min.z + boxTibR.max.z) * 0.5).multiplyScalar(s),
      };

      const footTipL = new THREE.Vector3((boxFootL.min.x + boxFootL.max.x) * 0.5, boxFootL.min.y, boxFootL.max.z).multiplyScalar(s);
      const footTipR = new THREE.Vector3((boxFootR.min.x + boxFootR.max.x) * 0.5, boxFootR.min.y, boxFootR.max.z).multiplyScalar(s);

      // 记录四肢长骨的静止方向向量与长度（用于精确四元数旋转与微缩放）
      const makeLimbMeta = (start, end) => {
        const vec = end.clone().sub(start);
        return { restLen: Math.max(0.05, vec.length()), restDir: vec.clone().normalize() };
      };

      this.segmentMeta = {
        neckBaseLocal: cervicalBase.clone().sub(pivotOf.thorax),
        cervicalTopLocal: skullBase.clone().sub(cervicalBase),
        lumbarBaseLocal: lumbarBase.clone().sub(pivotOf.pelvis),
        clavLocalL: clavPivotL.clone().sub(pivotOf.thorax),
        clavLocalR: clavPivotR.clone().sub(pivotOf.thorax),
        // 上肢肩臼相对胸廓中心锚点（确保肩关节永不脱离锁骨/肩胛骨）
        shoulderInThoraxL: pivotOf.upperArm_L.clone().sub(pivotOf.thorax),
        shoulderInThoraxR: pivotOf.upperArm_R.clone().sub(pivotOf.thorax),
        // 下肢髋臼相对骨盆中心锚点
        hipInPelvisL: pivotOf.thigh_L.clone().sub(pivotOf.pelvis),
        hipInPelvisR: pivotOf.thigh_R.clone().sub(pivotOf.pelvis),
        upperArm_L: makeLimbMeta(pivotOf.upperArm_L, pivotOf.forearm_L),
        upperArm_R: makeLimbMeta(pivotOf.upperArm_R, pivotOf.forearm_R),
        forearm_L: makeLimbMeta(pivotOf.forearm_L, pivotOf.hand_L),
        forearm_R: makeLimbMeta(pivotOf.forearm_R, pivotOf.hand_R),
        hand_L: makeLimbMeta(pivotOf.hand_L, segBoxes.hand_L.getCenter(new THREE.Vector3()).multiplyScalar(s)),
        hand_R: makeLimbMeta(pivotOf.hand_R, segBoxes.hand_R.getCenter(new THREE.Vector3()).multiplyScalar(s)),
        thigh_L: makeLimbMeta(pivotOf.thigh_L, pivotOf.shin_L),
        thigh_R: makeLimbMeta(pivotOf.thigh_R, pivotOf.shin_R),
        shin_L: makeLimbMeta(pivotOf.shin_L, pivotOf.foot_L),
        shin_R: makeLimbMeta(pivotOf.shin_R, pivotOf.foot_R),
        foot_L: makeLimbMeta(pivotOf.foot_L, footTipL),
        foot_R: makeLimbMeta(pivotOf.foot_R, footTipR),
      };

      // 创建真实骨骼标本材质（象牙骨白、肋软骨微青灰、椎间盘灰蓝）
      const matPresets = {
        bone: { color: 0xece4d2, roughness: 0.50, metalness: 0.04, emissive: 0x16130f },
        cartilage: { color: 0xcbd5e1, roughness: 0.36, metalness: 0.05, emissive: 0x0f172a },
        disc: { color: 0x94a3b8, roughness: 0.44, metalness: 0.06, emissive: 0x0f172a },
      };

      // 把 242 块骨骼 Mesh 各自平移到所属分段枢轴的局部原点，并放入对应 Group
      boneItems.forEach(({ obj, info }) => {
        const segGroup = this.segments[info.segment];
        const pivot = pivotOf[info.segment];
        if (!segGroup || !pivot) return;

        const geom = obj.geometry.clone();
        geom.applyMatrix4(obj.matrixWorld);
        geom.scale(s, s, s);
        geom.translate(-pivot.x, -pivot.y, -pivot.z);
        geom.computeVertexNormals();

        const p = matPresets[info.kindTag] || matPresets.bone;
        const mat = new THREE.MeshStandardMaterial({
          color: p.color,
          map: info.kindTag === 'bone' ? this.boneTexture : null,
          roughness: p.roughness,
          metalness: p.metalness,
          emissive: p.emissive,
          emissiveIntensity: 0.35,
          transparent: true,
          opacity: 1.0,
        });

        const mesh = new THREE.Mesh(geom, mat);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.userData = {
          kind: 'bone',
          id: info.anatomyId,
          label: info.label,
          baseEmissive: p.emissive,
        };
        this.pickables.push(mesh);
        this.allBoneMats.push(mat);
        segGroup.add(mesh);
      });

      this.isModelReady = true;
      this.setLayerMode(this.layerMode);
    } catch (err) {
      console.error('加载真实骨骼 GLB 失败:', err);
    }
  }

  /**
   * 构建 6 大核心人体内脏器官（挂载于颅腔、胸廓与腰腹腔内部，随空翻/深蹲同步运动）
   */
  _initOrganMeshes() {
    this.organGroups = {
      skull: new THREE.Group(),
      thorax: new THREE.Group(),
      pelvis: new THREE.Group(),
    };
    this.segments.skull.add(this.organGroups.skull);
    this.segments.thorax.add(this.organGroups.thorax);
    this.segments.pelvis.add(this.organGroups.pelvis);

    this.organs = [];
    const makeOrganMat = (color, emissive, opacity = 0.94) =>
      new THREE.MeshStandardMaterial({
        color,
        emissive,
        emissiveIntensity: 0.25,
        roughness: 0.36,
        metalness: 0.05,
        transparent: true,
        opacity,
      });

    const addOrganMesh = (parent, mesh, id, label, baseEmissive) => {
      mesh.castShadow = true;
      mesh.userData = { kind: 'organ', id, label, baseEmissive };
      this.pickables.push(mesh);
      this.organs.push(mesh);
      parent.add(mesh);
      return mesh;
    };

      // 1. 大脑与小脑（位于颅腔内，相对 skull 枢轴：注意 skull 枢轴在枕骨底部 C1 衔接点，故脑组织位于上方 +0.095m）
    const brainMat = makeOrganMat(0xf4a8b8, 0x4a1925);
    const brainGeo = new THREE.SphereGeometry(0.058, 18, 16);
    [-0.022, 0.022].forEach((x) => {
      const hemi = new THREE.Mesh(brainGeo, brainMat.clone());
      hemi.scale.set(0.68, 0.88, 1.15);
      hemi.position.set(x, 0.115, 0.015);
      addOrganMesh(this.organGroups.skull, hemi, 'brain', '大脑半球', 0x4a1925);
    });
    const cerebellum = new THREE.Mesh(new THREE.SphereGeometry(0.032, 14, 12), brainMat.clone());
    cerebellum.scale.set(1.25, 0.65, 0.72);
    cerebellum.position.set(0, 0.062, -0.022);
    addOrganMesh(this.organGroups.skull, cerebellum, 'brain', '小脑（平衡中枢）', 0x4a1925);

    // 2. 心脏（位于胸腔中纵隔偏左，带实时搏动动画）
    this.heartGroup = new THREE.Group();
    this.heartGroup.position.set(0.024, -0.015, 0.032);
    this.organGroups.thorax.add(this.heartGroup);

    const heartMat = makeOrganMat(0xe11d48, 0x6b081f);
    const heartBody = new THREE.Mesh(new THREE.SphereGeometry(0.042, 18, 16), heartMat);
    heartBody.scale.set(0.92, 1.18, 0.85);
    heartBody.rotation.z = -0.28;
    addOrganMesh(this.heartGroup, heartBody, 'heart', '心脏', 0x6b081f);

    const aorta = new THREE.Mesh(new THREE.TorusGeometry(0.024, 0.0085, 10, 18, Math.PI * 1.1), heartMat.clone());
    aorta.position.set(-0.006, 0.042, -0.005);
    aorta.rotation.y = Math.PI * 0.5;
    addOrganMesh(this.heartGroup, aorta, 'heart', '主动脉弓', 0x6b081f);

    // 3. 肺与气管（占位，visceral.glb 加载完成后自动替换为真实肺叶+支气管树）
    this.lungsGroup = new THREE.Group();
    this.organGroups.thorax.add(this.lungsGroup);

    this.fallbackOrgans = [];
    const addFallback = (parent, mesh, id, label, baseEmissive) => {
      this.fallbackOrgans.push(mesh);
      return addOrganMesh(parent, mesh, id, label, baseEmissive);
    };

    const tracheaMat = makeOrganMat(0xe2e8f0, 0x1e293b);
    const trachea = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.12, 12), tracheaMat);
    trachea.position.set(0, 0.11, 0.01);
    addFallback(this.lungsGroup, trachea, 'lungs', '气管', 0x1e293b);

    const lungMat = makeOrganMat(0xfb7185, 0x4c1d2c, 0.78);
    const lungL = new THREE.Mesh(new THREE.SphereGeometry(0.068, 18, 16), lungMat.clone());
    lungL.scale.set(0.76, 1.48, 0.92);
    lungL.position.set(0.072, 0.015, 0.008);
    addFallback(this.lungsGroup, lungL, 'lungs', '左肺', 0x4c1d2c);

    const lungR = new THREE.Mesh(new THREE.SphereGeometry(0.072, 18, 16), lungMat.clone());
    lungR.scale.set(0.84, 1.48, 0.94);
    lungR.position.set(-0.072, 0.018, 0.008);
    addFallback(this.lungsGroup, lungR, 'lungs', '右肺', 0x4c1d2c);

    // 4. 肝脏（占位）
    const liverMat = makeOrganMat(0x9a3412, 0x3b1206);
    const liverRight = new THREE.Mesh(new THREE.SphereGeometry(0.056, 16, 14), liverMat);
    liverRight.scale.set(1.15, 0.72, 0.88);
    liverRight.position.set(-0.056, -0.105, 0.036);
    liverRight.rotation.z = 0.24;
    addFallback(this.organGroups.thorax, liverRight, 'liver', '肝脏（右叶）', 0x3b1206);

    const liverLeft = new THREE.Mesh(new THREE.SphereGeometry(0.036, 14, 12), liverMat.clone());
    liverLeft.scale.set(1.2, 0.55, 0.72);
    liverLeft.position.set(0.008, -0.095, 0.048);
    addFallback(this.organGroups.thorax, liverLeft, 'liver', '肝脏（左叶）', 0x3b1206);

    // 5. 胃（占位）
    const stomachMat = makeOrganMat(0xf59e0b, 0x5c3603);
    const stomach = new THREE.Mesh(new THREE.SphereGeometry(0.044, 16, 14), stomachMat);
    stomach.scale.set(0.82, 1.15, 0.76);
    stomach.position.set(0.055, -0.125, 0.038);
    stomach.rotation.z = -0.45;
    addFallback(this.organGroups.thorax, stomach, 'stomach', '胃', 0x5c3603);

    // 6. 双肾（占位）
    const kidneyMat = makeOrganMat(0x881337, 0x380816);
    const kidneyGeo = new THREE.SphereGeometry(0.025, 14, 12);
    const kidneyL = new THREE.Mesh(kidneyGeo, kidneyMat);
    kidneyL.scale.set(0.75, 1.32, 0.62);
    kidneyL.position.set(0.055, 0.135, -0.028);
    addFallback(this.organGroups.pelvis, kidneyL, 'kidneys', '左肾', 0x380816);

    const kidneyR = new THREE.Mesh(kidneyGeo, kidneyMat.clone());
    kidneyR.scale.set(0.75, 1.32, 0.62);
    kidneyR.position.set(-0.055, 0.12, -0.028);
    addFallback(this.organGroups.pelvis, kidneyR, 'kidneys', '右肾', 0x380816);

    Object.values(this.organGroups).forEach((g) => {
      g.visible = false;
    });

    // 心肺供氧流发光微粒（16 颗沿动脉流向发力肌群）
    this.oxygenFlowGroup = new THREE.Group();
    this.rootGroup.add(this.oxygenFlowGroup);
    const oxyGeo = new THREE.SphereGeometry(0.009, 8, 8);
    const oxyMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.9,
    });
    this.oxygenParticles = [];
    for (let i = 0; i < 16; i++) {
      const dot = new THREE.Mesh(oxyGeo, oxyMat);
      this.oxygenFlowGroup.add(dot);
      this.oxygenParticles.push(dot);
    }
    this.oxygenFlowGroup.visible = false;
  }

  /**
   * 加载 Z-Anatomy 真实医学内脏模型（visceral.glb：肺叶+支气管树、气管、分段肝脏、J形胃、双肾）
   */
  async _loadRealOrgansGLB() {
    const loader = new GLTFLoader();
    try {
      const gltf = await loader.loadAsync('./models/visceral.glb');
      const root = gltf.scene;
      root.updateMatrixWorld(true);

      // visceral.glb 世界坐标中，胸廓中心约在 (0, 1.31, 0.00)，骨盆/腰部参考在 (0, 0.96, 0.00)
      const thoraxOrigin = new THREE.Vector3(0, 1.31, 0.01);
      const pelvisOrigin = new THREE.Vector3(0, 0.96, -0.01);
      const organScale = 0.94;

      const organConfigs = [
        { match: /lobe of .* lung|bronchus|trachea/i, id: 'lungs', label: '肺与气管支气管树', parent: this.lungsGroup, origin: thoraxOrigin, color: 0xf47286, emissive: 0x4c1d2c, opacity: 0.84 },
        { match: /liver/i, id: 'liver', label: '肝脏', parent: this.organGroups.thorax, origin: thoraxOrigin, color: 0x9f3817, emissive: 0x3b1206, opacity: 0.94 },
        { match: /^stomach$/i, id: 'stomach', label: '胃', parent: this.organGroups.thorax, origin: thoraxOrigin, color: 0xf59e0b, emissive: 0x5c3603, opacity: 0.92 },
        { match: /^kidney\.(l|r)$/i, id: 'kidneys', label: '肾脏', parent: this.organGroups.pelvis, origin: pelvisOrigin, color: 0x881337, emissive: 0x380816, opacity: 0.94 },
      ];

      let loadedCount = 0;
      root.traverse((obj) => {
        if (!obj.isMesh) return;
        const name = obj.name || '';
        const cfg = organConfigs.find((c) => c.match.test(name));
        if (!cfg) return;

        const geom = obj.geometry.clone();
        geom.applyMatrix4(obj.matrixWorld);
        geom.translate(-cfg.origin.x, -cfg.origin.y, -cfg.origin.z);
        geom.scale(organScale, organScale, organScale);
        geom.computeVertexNormals();

        const isTrachea = /trachea|bronchus/i.test(name);
        const mat = new THREE.MeshStandardMaterial({
          color: isTrachea ? 0xe2e8f0 : cfg.color,
          emissive: isTrachea ? 0x1e293b : cfg.emissive,
          emissiveIntensity: 0.25,
          roughness: 0.38,
          metalness: 0.04,
          transparent: true,
          opacity: isTrachea ? 0.92 : cfg.opacity,
        });

        const mesh = new THREE.Mesh(geom, mat);
        mesh.castShadow = true;
        mesh.userData = {
          kind: 'organ',
          id: cfg.id,
          label: cfg.label,
          baseEmissive: isTrachea ? 0x1e293b : cfg.emissive,
        };
        this.pickables.push(mesh);
        this.organs.push(mesh);
        cfg.parent.add(mesh);
        loadedCount += 1;
      });

      // 真实器官加载成功后移除占位几何体
      if (loadedCount > 0 && this.fallbackOrgans) {
        this.fallbackOrgans.forEach((m) => {
          m.visible = false;
          if (m.parent) m.parent.remove(m);
        });
        this.pickables = this.pickables.filter((m) => !this.fallbackOrgans.includes(m));
      }
    } catch (err) {
      console.warn('真实内脏模型加载失败，保留程序化器官:', err);
    }
  }

  _initMuscleMeshes() {
    this.muscleGroup = new THREE.Group();
    this.rootGroup.add(this.muscleGroup);
    this.muscleGeo = createMuscleBellyGeometry(14, 12);

    this.muscles = [];
    const addMuscle = (key, muscleId, side, baseRadius, flatness = 1.0, label = '') => {
      const mat = new THREE.MeshStandardMaterial({
        color: CONTRACTION_META.rest.threeColor,
        map: this.muscleTexture,
        emissive: CONTRACTION_META.rest.emissive,
        emissiveIntensity: 0.42,
        roughness: 0.42,
        metalness: 0.04,
        transparent: true,
        opacity: 0.52,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.muscleGeo, mat);
      this._registerPickable(mesh, 'muscle', muscleId, label || muscleId);
      this.muscleGroup.add(mesh);
      this.muscles.push({
        key,
        muscleId,
        side,
        baseRadius,
        flatness,
        mesh,
        mat,
      });
    };

    ['L', 'R'].forEach((s) => {
      const cn = s === 'L' ? '左' : '右';
      addMuscle(`biceps_${s}`, 'biceps', s, 0.027, 0.88, `${cn}肱二头肌`);
      addMuscle(`triceps_${s}`, 'triceps', s, 0.029, 0.90, `${cn}肱三头肌`);
      // 三角肌前/中/后三束，包裹肩关节更真实
      addMuscle(`deltoid_ant_${s}`, 'deltoid', s, 0.026, 0.72, `${cn}三角肌前束`);
      addMuscle(`deltoid_lat_${s}`, 'deltoid', s, 0.030, 0.76, `${cn}三角肌中束`);
      addMuscle(`deltoid_post_${s}`, 'deltoid', s, 0.026, 0.72, `${cn}三角肌后束`);
      // 胸大肌锁骨部+胸肋部，扇形覆盖胸前
      addMuscle(`pectoralis_up_${s}`, 'pectoralis', s, 0.032, 0.42, `${cn}胸大肌上束`);
      addMuscle(`pectoralis_low_${s}`, 'pectoralis', s, 0.038, 0.44, `${cn}胸大肌胸肋部`);
      addMuscle(`trapezius_${s}`, 'trapezius', s, 0.034, 0.48, `${cn}斜方肌`);
      addMuscle(`latissimus_${s}`, 'latissimus', s, 0.042, 0.40, `${cn}背阔肌`);
      addMuscle(`forearm_${s}`, 'forearm', s, 0.022, 0.86, `${cn}前臂肌群`);
      addMuscle(`glutes_${s}`, 'glutes', s, 0.050, 0.54, `${cn}臀大肌`);
      // 股四头肌三头（股直肌+外侧肌+内侧肌）
      addMuscle(`quad_rectus_${s}`, 'quadriceps', s, 0.030, 0.84, `${cn}股直肌`);
      addMuscle(`quad_lat_${s}`, 'quadriceps', s, 0.032, 0.80, `${cn}股外侧肌`);
      addMuscle(`quad_med_${s}`, 'quadriceps', s, 0.028, 0.80, `${cn}股内侧肌`);
      addMuscle(`hamstrings_${s}`, 'hamstrings', s, 0.038, 0.86, `${cn}腘绳肌`);
      // 腓肠肌内外侧双头
      addMuscle(`calves_lat_${s}`, 'calves', s, 0.022, 0.86, `${cn}腓肠肌外侧头`);
      addMuscle(`calves_med_${s}`, 'calves', s, 0.023, 0.86, `${cn}腓肠肌内侧头`);
      addMuscle(`abs_${s}`, 'abs', s, 0.028, 0.42, `${cn}侧腹直肌`);
      addMuscle(`erector_${s}`, 'erector', s, 0.022, 0.65, `${cn}侧竖脊肌`);
    });
  }

  _initMechanicsOverlay() {
    this.mechanicsGroup = new THREE.Group();
    this.rootGroup.add(this.mechanicsGroup);

    const lineGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(0, 0, 0),
    ]);
    const lineMat = new THREE.LineDashedMaterial({
      color: 0xf59e0b,
      dashSize: 0.04,
      gapSize: 0.03,
      transparent: true,
      opacity: 0.85,
    });
    this.comLine = new THREE.Line(lineGeo, lineMat);
    this.comLine.computeLineDistances();
    this.mechanicsGroup.add(this.comLine);

    const comDotGeo = new THREE.RingGeometry(0.035, 0.058, 32);
    const comDotMat = new THREE.MeshBasicMaterial({
      color: 0xf59e0b,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.85,
    });
    this.comFloorRing = new THREE.Mesh(comDotGeo, comDotMat);
    this.comFloorRing.rotation.x = -Math.PI / 2;
    this.comFloorRing.position.y = 0.008;
    this.mechanicsGroup.add(this.comFloorRing);

    this.comSphere = new THREE.Mesh(
      new THREE.SphereGeometry(0.026, 12, 12),
      new THREE.MeshBasicMaterial({ color: 0xfbbf24 })
    );
    this.mechanicsGroup.add(this.comSphere);

    this.angleSprites = {
      elbowL: createAngleSprite(),
      elbowR: createAngleSprite(),
      shoulderL: createAngleSprite(),
      shoulderR: createAngleSprite(),
      kneeL: createAngleSprite(),
      kneeR: createAngleSprite(),
    };
    Object.values(this.angleSprites).forEach(({ sprite }) => {
      this.mechanicsGroup.add(sprite);
    });

    this.forceArrows = {
      left: new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(), 0.22, 0xff4d5a, 0.06, 0.04),
      right: new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(), 0.22, 0xff4d5a, 0.06, 0.04),
    };
    this.mechanicsGroup.add(this.forceArrows.left);
    this.mechanicsGroup.add(this.forceArrows.right);

    this.mechanicsGroup.visible = false;
  }

  _initInteraction() {
    this.raycaster = new THREE.Raycaster();
    this.pointerDownPos = new THREE.Vector2();

    const dom = this.renderer.domElement;
    dom.addEventListener('pointerdown', (e) => {
      this.pointerDownPos.set(e.clientX, e.clientY);
    });

    dom.addEventListener('pointerup', (e) => {
      const dist = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
      if (dist > 6) return;
      const rect = dom.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
      );
      this.raycaster.setFromCamera(ndc, this.camera);
      const visiblePickables = this.pickables.filter((m) => {
        if (!m.visible) return false;
        let cur = m.parent;
        while (cur) {
          if (!cur.visible) return false;
          cur = cur.parent;
        }
        return true;
      });
      const hits = this.raycaster.intersectObjects(visiblePickables, false);
      if (hits.length > 0) {
        // 在“骨骼 + 器官”透视模式下，若射线穿过外层半透明骨骼同时命中内部器官，优先选中器官
        let chosen = hits[0].object;
        if (this.layerMode === 'organs' || this.layerMode === 'all') {
          const organHit = hits.find((h) => h.object.userData.kind === 'organ');
          if (organHit) chosen = organHit.object;
        }
        const { kind, id, label } = chosen.userData;
        this.selectedKey = `${kind}:${id}`;
        this.onSelectAnatomy({ kind, id, label });
      }
    });
  }

  setLayerMode(mode) {
    this.layerMode = mode;
    const showMuscles = mode === 'both' || mode === 'all' || mode === 'mechanics';
    const showOrgans = mode === 'organs' || mode === 'all';

    this.muscleGroup.visible = showMuscles;
    this.mechanicsGroup.visible = mode === 'mechanics';
    if (this.organGroups) {
      Object.values(this.organGroups).forEach((g) => {
        g.visible = showOrgans;
      });
    }
    if (this.oxygenFlowGroup) {
      // 仅在“全身透视”（肌肉与器官同屏可见）时显示从心脏流向肌肉的供氧流，避免纯器官层飘在空气里
      this.oxygenFlowGroup.visible = mode === 'all';
    }

    const boneOpacity = mode === 'organs' ? 0.38 : mode === 'all' ? 0.45 : 1.0;
    this.allBoneMats.forEach((mat) => {
      mat.opacity = boneOpacity;
      mat.depthWrite = boneOpacity >= 0.99;
    });
  }

  setSelectedAnatomy(kind, id) {
    this.selectedKey = kind && id ? `${kind}:${id}` : null;
  }

  applyGestureOrbit(deltaAzimuth, deltaPolar = 0) {
    const offset = this.camera.position.clone().sub(this.controls.target);
    const spherical = new THREE.Spherical().setFromVector3(offset);
    spherical.theta -= deltaAzimuth;
    spherical.phi = THREE.MathUtils.clamp(spherical.phi - deltaPolar, 0.35, Math.PI * 0.56);
    offset.setFromSpherical(spherical);
    this.camera.position.copy(this.controls.target).add(offset);
    this.camera.lookAt(this.controls.target);
    this.controls.update();
  }

  resetCamera() {
    this.camera.position.copy(this.defaultCamPos);
    this.controls.target.copy(this.defaultTarget);
    this.controls.update();
  }

  /**
   * 对齐肌肉纺锤体
   */
  _alignMeshBetween(mesh, pA, pB, radiusX, radiusZ = radiusX) {
    TMP_MID.addVectors(pA, pB).multiplyScalar(0.5);
    TMP_DIR.subVectors(pB, pA);
    const len = Math.max(0.001, TMP_DIR.length());
    TMP_DIR.divideScalar(len);
    TMP_QUAT.setFromUnitVectors(UP_Y, TMP_DIR);

    mesh.position.copy(TMP_MID);
    mesh.quaternion.copy(TMP_QUAT);
    mesh.scale.set(radiusX, len, radiusZ);
  }

  _alignFootSegment(segName, startPos, endPos, upRef) {
    const grp = this.segments[segName];
    const meta = this.segmentMeta[segName];
    if (!grp || !meta) return;

    const dir = endPos.clone().sub(startPos);
    const len = Math.max(0.04, dir.length());
    dir.divideScalar(len);

    const q = new THREE.Quaternion().setFromUnitVectors(meta.restDir, dir);
    const curUp = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    const projCurUp = curUp.clone().addScaledVector(dir, -curUp.dot(dir));
    const projTargetUp = upRef.clone().addScaledVector(dir, -upRef.dot(dir));

    if (projCurUp.lengthSq() > 0.01 && projTargetUp.lengthSq() > 0.01) {
      projCurUp.normalize();
      projTargetUp.normalize();
      const dot = projCurUp.dot(projTargetUp);
      if (dot < -0.96) {
        q.premultiply(new THREE.Quaternion().setFromAxisAngle(dir, Math.PI));
      } else {
        q.premultiply(new THREE.Quaternion().setFromUnitVectors(projCurUp, projTargetUp));
      }
    }

    grp.position.copy(startPos);
    grp.quaternion.copy(q);
    grp.scale.setScalar(THREE.MathUtils.clamp(len / meta.restLen, 0.72, 1.32));
  }

  /**
   * 驱动真实 BodyParts3D 分段骨骼随关节关键点实时运动（支持自定义掌心朝向 forwardRef）
   */
  _alignLimbSegment(segName, startPos, endPos, torsoRight, torsoForward, forwardRef = null) {
    const grp = this.segments[segName];
    const meta = this.segmentMeta[segName];
    if (!grp || !meta) return;

    const dir = endPos.clone().sub(startPos);
    const len = Math.max(0.04, dir.length());
    dir.divideScalar(len);

    const q = new THREE.Quaternion().setFromUnitVectors(meta.restDir, dir);

    const targetFwd = forwardRef || torsoForward;
    const curFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    const projCurFwd = curFwd.clone().addScaledVector(dir, -curFwd.dot(dir));
    const projTargetFwd = targetFwd.clone().addScaledVector(dir, -targetFwd.dot(dir));

    if (projCurFwd.lengthSq() > 0.05 && projTargetFwd.lengthSq() > 0.05) {
      projCurFwd.normalize();
      projTargetFwd.normalize();
      const dot = projCurFwd.dot(projTargetFwd);
      if (dot < -0.96) {
        // 180° 反向（如翻手背对着摄像头）：绕当前骨骼轴旋转 180°
        const flipQ = new THREE.Quaternion().setFromAxisAngle(dir, Math.PI);
        q.premultiply(flipQ);
      } else {
        const twistQ = new THREE.Quaternion().setFromUnitVectors(projCurFwd, projTargetFwd);
        q.premultiply(twistQ);
      }
    } else {
      const curRight = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
      const projCurR = curRight.clone().addScaledVector(dir, -curRight.dot(dir));
      const projTargetR = torsoRight.clone().addScaledVector(dir, -torsoRight.dot(dir));
      if (projCurR.lengthSq() > 0.05 && projTargetR.lengthSq() > 0.05) {
        projCurR.normalize();
        projTargetR.normalize();
        const dotR = projCurR.dot(projTargetR);
        if (dotR < -0.96) {
          q.premultiply(new THREE.Quaternion().setFromAxisAngle(dir, Math.PI));
        } else {
          q.premultiply(new THREE.Quaternion().setFromUnitVectors(projCurR, projTargetR));
        }
      }
    }

    grp.position.copy(startPos);
    if (segName.startsWith('hand_')) {
      grp.quaternion.slerp(q, 0.86);
    } else {
      grp.quaternion.copy(q);
    }
    const ratio = THREE.MathUtils.clamp(len / meta.restLen, 0.72, 1.32);
    grp.scale.setScalar(ratio);
  }

  updatePose(joints, bioState) {
    if (!joints) return;
    const t = this.clock.getElapsedTime();

    const p = joints;
    const shoulderC = TMP_V1.addVectors(p.shoulderL, p.shoulderR).multiplyScalar(0.5).clone();
    const pelvisC = TMP_V2.addVectors(p.hipL, p.hipR).multiplyScalar(0.5).clone();

    const torsoUp = p.torsoUpOverride
      ? p.torsoUpOverride.clone()
      : shoulderC.clone().sub(pelvisC).normalize();
    let torsoRight = p.torsoRightOverride
      ? p.torsoRightOverride.clone()
      : p.shoulderL.clone().sub(p.shoulderR).normalize();
    // 右手系：X(torsoRight) × Y(torsoUp) = Z(torsoForward)，保证旋转矩阵 det = +1
    const torsoForward = p.torsoForwardOverride
      ? p.torsoForwardOverride.clone()
      : new THREE.Vector3().crossVectors(torsoRight, torsoUp).normalize();
    if (!p.torsoRightOverride) {
      torsoRight = new THREE.Vector3().crossVectors(torsoUp, torsoForward).normalize();
    }

    const torsoBasis = new THREE.Matrix4().makeBasis(torsoRight, torsoUp, torsoForward);
    const torsoQuat = new THREE.Quaternion().setFromRotationMatrix(torsoBasis);

    if (this.isModelReady) {
      const torsoLen = shoulderC.distanceTo(pelvisC);
      const torsoScale = THREE.MathUtils.clamp(torsoLen / 0.49, 0.82, 1.24);

      // 1. 骨盆（骶骨 + 髋骨）与腰椎（L1-L5 随膝髋屈曲或空翻抱膝独立弯曲）
      this.segments.pelvis.position.copy(pelvisC).addScaledVector(torsoUp, 0.03);
      this.segments.pelvis.quaternion.copy(torsoQuat);
      this.segments.pelvis.scale.setScalar(torsoScale);

      const lumbarWorldPos = this.segmentMeta.lumbarBaseLocal
        .clone()
        .multiplyScalar(torsoScale)
        .applyQuaternion(torsoQuat)
        .add(this.segments.pelvis.position);
      const avgKneeFlex = bioState && bioState.angles ? Math.max(0, 170 - (bioState.angles.kneeL + bioState.angles.kneeR) * 0.5) : 0;
      const lumbarBendRad = THREE.MathUtils.clamp((avgKneeFlex / 100) * 0.16, 0, 0.22);
      const lumbarBendQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), lumbarBendRad);
      this.segments.lumbar.position.copy(lumbarWorldPos);
      this.segments.lumbar.quaternion.copy(torsoQuat).multiply(lumbarBendQ);
      this.segments.lumbar.scale.setScalar(torsoScale);

      // 2. 胸廓（胸椎 + 12对肋骨 + 胸骨 + 肩胛骨）与锁骨（肩肱节律 2:1 上抬随动）
      const chestCenter = pelvisC.clone().lerp(shoulderC, 0.67);
      this.segments.thorax.position.copy(chestCenter).addScaledVector(torsoUp, 0.01);
      this.segments.thorax.quaternion.copy(torsoQuat);
      this.segments.thorax.scale.setScalar(torsoScale);

      const updateClavicle = (side, shAngleDeg) => {
        const clav = this.segments[`clavicle_${side}`];
        const localOff = this.segmentMeta[`clavLocal${side}`];
        if (!clav || !localOff) return;
        clav.position.copy(localOff).multiplyScalar(torsoScale).applyQuaternion(torsoQuat).add(this.segments.thorax.position);
        const elevFrac = Math.max(0, (shAngleDeg - 25) / 140);
        const sideSign = side === 'L' ? 1 : -1;
        const elevQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), sideSign * elevFrac * 0.34);
        clav.quaternion.copy(torsoQuat).multiply(elevQ);
        clav.scale.setScalar(torsoScale);
      };
      const shAngL = bioState && bioState.angles ? bioState.angles.shoulderL : 0;
      const shAngR = bioState && bioState.angles ? bioState.angles.shoulderR : 0;
      updateClavicle('L', shAngL);
      updateClavicle('R', shAngR);

      // 3. 颈椎与颅骨（逐节骨性连接：T1 -> C7 底端 -> C1 顶端 -> 枕骨大孔，永不分离）
      const headPos = p.head || shoulderC.clone().addScaledVector(torsoUp, 0.22);
      const neckBase = shoulderC.clone().addScaledVector(torsoUp, 0.05);
      const headUp = headPos.clone().sub(neckBase);
      if (headUp.lengthSq() < 1e-5) headUp.copy(torsoUp);
      else headUp.normalize();

      const headForward = p.nose ? p.nose.clone().sub(headPos) : torsoForward.clone();
      if (headForward.lengthSq() < 1e-5) headForward.copy(torsoForward);
      else headForward.normalize();

      // 右手系：Y(headUp) × Z(headForward) = X(headRight)，保证 det = +1 绝不出现 NaN 或消失
      const headRight = new THREE.Vector3().crossVectors(headUp, headForward);
      let headQuat = torsoQuat.clone();
      if (headRight.lengthSq() > 0.01) {
        headRight.normalize();
        const orthoFwd = new THREE.Vector3().crossVectors(headRight, headUp).normalize();
        TMP_MAT.makeBasis(headRight, headUp, orthoFwd);
        const q = new THREE.Quaternion().setFromRotationMatrix(TMP_MAT);
        if (Number.isFinite(q.x) && Number.isFinite(q.y) && Number.isFinite(q.z) && Number.isFinite(q.w)) {
          headQuat = q;
        }
      }

      const neckStartWorld = this.segmentMeta.neckBaseLocal
        .clone()
        .multiplyScalar(torsoScale)
        .applyQuaternion(torsoQuat)
        .add(this.segments.thorax.position);
      const cervicalQuat = torsoQuat.clone().slerp(headQuat, 0.55);
      this.segments.cervical.position.copy(neckStartWorld);
      this.segments.cervical.quaternion.copy(cervicalQuat);
      this.segments.cervical.scale.setScalar(torsoScale);

      const skullStartWorld = this.segmentMeta.cervicalTopLocal
        .clone()
        .multiplyScalar(torsoScale)
        .applyQuaternion(cervicalQuat)
        .add(neckStartWorld);
      this.segments.skull.position.copy(skullStartWorld);
      this.segments.skull.quaternion.copy(headQuat);
      this.segments.skull.scale.setScalar(torsoScale);

      // 4. 上肢层级逐节串联：肩臼(从胸廓得出) → 肱骨末端(肘) → 尺桡骨末端(腕) → 手骨
      // 保证在任何动作（包括摄像头追踪）下肩、肘、腕关节 0.000mm 误差严丝合缝
      const shAnchorL = this.segmentMeta.shoulderInThoraxL
        .clone()
        .multiplyScalar(torsoScale)
        .applyQuaternion(torsoQuat)
        .add(this.segments.thorax.position);
      const shAnchorR = this.segmentMeta.shoulderInThoraxR
        .clone()
        .multiplyScalar(torsoScale)
        .applyQuaternion(torsoQuat)
        .add(this.segments.thorax.position);

      const attachChain = (segName, startPos, rawEndPos, fwdRef) => {
        const dir = rawEndPos.clone().sub(startPos);
        const len = dir.length();
        const meta = this.segmentMeta[segName];
        if (!meta || len < 1e-4) return startPos.clone();
        dir.divideScalar(len);
        this._alignLimbSegment(segName, startPos, rawEndPos, torsoRight, torsoForward, fwdRef);
        const actualLen = meta.restLen * THREE.MathUtils.clamp(len / meta.restLen, 0.72, 1.32);
        return startPos.clone().addScaledVector(dir, actualLen);
      };

      // 计算真实屈肘平面参考轴，确保手臂前指时尺骨鹰嘴绝不翻到前面来
      const armPlaneFwd = (sh, el, wr) => {
        const u = el.clone().sub(sh).normalize();
        const f = wr.clone().sub(el).normalize();
        const proj = f.clone().addScaledVector(u, -f.dot(u));
        return proj.lengthSq() > 0.04 ? proj.normalize() : torsoForward;
      };
      const foreBendL = armPlaneFwd(shAnchorL, p.elbowL, p.wristL);
      const foreBendR = armPlaneFwd(shAnchorR, p.elbowR, p.wristR);

      const elbowAnchorL = attachChain('upperArm_L', shAnchorL, p.elbowL, foreBendL);
      const elbowAnchorR = attachChain('upperArm_R', shAnchorR, p.elbowR, foreBendR);
      const wristAnchorL = attachChain('forearm_L', elbowAnchorL, p.wristL, foreBendL);
      const wristAnchorR = attachChain('forearm_R', elbowAnchorR, p.wristR, foreBendR);

      this._alignLimbSegment('hand_L', wristAnchorL, wristAnchorL.clone().add(p.handL.clone().sub(p.wristL)), torsoRight, torsoForward, p.palmNormalL || torsoForward);
      this._alignLimbSegment('hand_R', wristAnchorR, wristAnchorR.clone().add(p.handR.clone().sub(p.wristR)), torsoRight, torsoForward, p.palmNormalR || torsoForward);

      const toggleFist = (segName, fistGrp, isFist) => {
        const grp = this.segments[segName];
        if (!grp || !fistGrp) return;
        grp.children.forEach((ch) => {
          if (ch !== fistGrp) ch.visible = !isFist;
        });
        fistGrp.visible = Boolean(isFist);
        if (isFist) grp.scale.setScalar(1.0);
      };
      if (this.fistGroups) {
        toggleFist('hand_L', this.fistGroups.L, Boolean(p.fistL));
        toggleFist('hand_R', this.fistGroups.R, Boolean(p.fistR));
      }

      // 5. 下肢层级逐节串联（髋臼 → 股骨髁 → 踝穴 → 足骨）
      const hipAnchorL = this.segmentMeta.hipInPelvisL
        .clone()
        .multiplyScalar(torsoScale)
        .applyQuaternion(torsoQuat)
        .add(this.segments.pelvis.position);
      const hipAnchorR = this.segmentMeta.hipInPelvisR
        .clone()
        .multiplyScalar(torsoScale)
        .applyQuaternion(torsoQuat)
        .add(this.segments.pelvis.position);

      const kneeAnchorL = attachChain('thigh_L', hipAnchorL, p.kneeL);
      const kneeAnchorR = attachChain('thigh_R', hipAnchorR, p.kneeR);
      const ankleAnchorL = attachChain('shin_L', kneeAnchorL, p.ankleL);
      const ankleAnchorR = attachChain('shin_R', kneeAnchorR, p.ankleR);
      const footUpRef = p.isAirborne ? torsoUp : UP_Y;
      this._alignFootSegment('foot_L', ankleAnchorL, ankleAnchorL.clone().add(p.footL.clone().sub(p.ankleL)), footUpRef);
      this._alignFootSegment('foot_R', ankleAnchorR, ankleAnchorR.clone().add(p.footR.clone().sub(p.ankleR)), footUpRef);

      this.segments.patella_L.position.copy(kneeAnchorL).addScaledVector(torsoForward, 0.042);
      this.segments.patella_L.quaternion.copy(torsoQuat);
      this.segments.patella_R.position.copy(kneeAnchorR).addScaledVector(torsoForward, 0.042);
      this.segments.patella_R.quaternion.copy(torsoQuat);
    }

    // 6. 更新动态肌肉（作为半透明生物力学发力层包裹真实骨骼）
    this._updateMuscles(p, { shoulderC, pelvisC, torsoUp, torsoRight, torsoForward }, bioState, t);

    // 7. 更新力学叠加层
    this._updateMechanicsOverlay(p, { shoulderC, pelvisC, torsoForward, torsoRight }, bioState);

    // 7.5 实时生理动画：心脏搏动（随运动强度提高 BPM）与肺叶呼吸起伏
    if (this.organGroups && this.organGroups.thorax.visible) {
      const bpm = bioState && bioState.heartRate ? bioState.heartRate : 72;
      const intensity = Math.max(0, (bpm - 72) / 90);
      const beatPhase = (t * (bpm / 60)) * Math.PI * 2;
      const beat = 1.0 + (0.08 + intensity * 0.09) * Math.pow(Math.max(0, Math.sin(beatPhase)), 3);
      if (this.heartGroup) {
        this.heartGroup.scale.setScalar(beat);
      }
      if (this.lungsGroup) {
        const respRate = bpm > 105 ? 0.48 : 0.26;
        const breath = 1.0 + (0.048 + intensity * 0.055) * Math.sin(t * respRate * Math.PI * 2);
        this.lungsGroup.scale.set(breath, 1.0 + (breath - 1.0) * 0.45, breath);
      }

      // 供氧微粒流：从心脏世界坐标流向当前主导发力肌群（上肢或下肢）
      if (this.oxygenParticles && this.heartGroup) {
        const heartWorld = new THREE.Vector3();
        this.heartGroup.getWorldPosition(heartWorld);
        const pat = bioState && bioState.patternId ? bioState.patternId : 'standing_neutral';
        const toLegs = pat === 'squat' || pat === 'high_knee_run' || pat === 'front_flip' || pat === 'back_flip';
        const targetL = toLegs ? p.hipL.clone().lerp(p.kneeL, 0.45) : p.shoulderL.clone().lerp(p.elbowL, 0.5);
        const targetR = toLegs ? p.hipR.clone().lerp(p.kneeR, 0.45) : p.shoulderR.clone().lerp(p.elbowR, 0.5);
        const speed = 0.65 + ((bpm - 70) / 80) * 1.1;

        this.oxygenParticles.forEach((pt, idx) => {
          const target = idx % 2 === 0 ? targetL : targetR;
          const phase = ((t * speed) + (idx / this.oxygenParticles.length)) % 1;
          pt.position.lerpVectors(heartWorld, target, phase);
          pt.scale.setScalar(0.6 + Math.sin(phase * Math.PI) * 0.7);
        });
      }
    }

    // 7.8 极限负荷红色警报光环（超重力或大重量弯举/深蹲代偿时闪烁预警）
    if (this.overloadMarker) {
      const ov = bioState && bioState.overload;
      if (ov && ov.jointPos) {
        this.overloadMarker.visible = true;
        this.overloadMarker.position.copy(ov.jointPos);
        this.overloadMarker.lookAt(this.camera.position);
        const pulse = 1.0 + 0.32 * Math.sin(t * 10);
        this.overloadMarker.scale.setScalar(pulse);
        this.overloadMarker.material.opacity = 0.55 + 0.4 * Math.abs(Math.sin(t * 7));
      } else {
        this.overloadMarker.visible = false;
      }
    }

    // 7.9 爆炸拆解视图（Exploded View）：按部位沿解剖外展向量平滑散开
    this._currentExplode = THREE.MathUtils.lerp(this._currentExplode, this.explodeFactor, 0.18);
    if (this._currentExplode > 0.002 && this.segments) {
      const e = this._currentExplode;
      const explodeOffsets = {
        skull: [0, 0.36, 0.04],
        cervical: [0, 0.19, 0.02],
        thorax: [0, 0.05, -0.05],
        lumbar: [0, -0.04, -0.04],
        pelvis: [0, -0.14, 0],
        clavicle_L: [0.16, 0.14, 0.08],
        clavicle_R: [-0.16, 0.14, 0.08],
        upperArm_L: [0.28, 0.06, 0.02],
        upperArm_R: [-0.28, 0.06, 0.02],
        forearm_L: [0.46, -0.04, 0.05],
        forearm_R: [-0.46, -0.04, 0.05],
        hand_L: [0.64, -0.10, 0.08],
        hand_R: [-0.64, -0.10, 0.08],
        thigh_L: [0.18, -0.18, 0.02],
        thigh_R: [-0.18, -0.18, 0.02],
        patella_L: [0.22, -0.24, 0.14],
        patella_R: [-0.22, -0.24, 0.14],
        shin_L: [0.22, -0.34, 0.02],
        shin_R: [-0.22, -0.34, 0.02],
        foot_L: [0.24, -0.46, 0.08],
        foot_R: [-0.24, -0.46, 0.08],
      };
      Object.entries(explodeOffsets).forEach(([seg, off]) => {
        const grp = this.segments[seg];
        if (grp) {
          grp.position.x += off[0] * e;
          grp.position.y += off[1] * e;
          grp.position.z += off[2] * e;
        }
      });
      // 肌肉随所附着骨骼段同步爆炸拆解，避免“骨肉分离”
      if (this.muscles) {
        this.muscles.forEach((m) => {
          const s = m.side || 'L';
          let segKey = 'thorax';
          if (m.muscleId === 'biceps' || m.muscleId === 'triceps' || m.muscleId === 'deltoid') segKey = `upperArm_${s}`;
          else if (m.muscleId === 'forearm') segKey = `forearm_${s}`;
          else if (m.muscleId === 'quadriceps' || m.muscleId === 'hamstrings' || m.muscleId === 'glutes') segKey = `thigh_${s}`;
          else if (m.muscleId === 'calves' || m.muscleId === 'gastrocnemius') segKey = `shin_${s}`;
          else if (m.muscleId === 'abs' || m.muscleId === 'erector' || m.muscleId === 'erector_spinae') segKey = 'lumbar';
          const off = explodeOffsets[segKey];
          if (off && m.mesh) {
            m.mesh.position.x += off[0] * e;
            m.mesh.position.y += off[1] * e;
            m.mesh.position.z += off[2] * e;
          }
        });
      }
      if (this.heartGroup) this.heartGroup.position.set(0.024 + 0.14 * e, -0.015 + 0.05 * e, 0.032 + 0.24 * e);
      if (this.lungsGroup) this.lungsGroup.position.set(0, 0.06 * e, 0.10 * e);
    } else {
      if (this.heartGroup) this.heartGroup.position.set(0.024, -0.015, 0.032);
      if (this.lungsGroup) this.lungsGroup.position.set(0, 0, 0);
    }

    // 8. 选中部位高亮脉冲
    this._updateSelectionHighlight(t);
  }

  _updateMuscles(p, frame, bioState, elapsed) {
    const { shoulderC, pelvisC, torsoUp, torsoRight, torsoForward } = frame;
    const muscleStates = (bioState && bioState.muscles) || {};

    const getArmFrontBack = (shoulder, elbow, wrist, sideSign) => {
      const upper = elbow.clone().sub(shoulder).normalize();
      const fore = wrist.clone().sub(elbow).normalize();
      let front = fore.clone().sub(upper.clone().multiplyScalar(fore.dot(upper)));
      if (front.lengthSq() < 0.02) {
        front = torsoForward.clone();
      } else {
        front.normalize();
      }
      if (front.dot(torsoForward) < -0.5) {
        front.negate();
      }
      const lateral = torsoRight.clone().multiplyScalar(sideSign);
      return { upper, front, back: front.clone().negate(), lateral };
    };

    const armL = getArmFrontBack(p.shoulderL, p.elbowL, p.wristL, 1);
    const armR = getArmFrontBack(p.shoulderR, p.elbowR, p.wristR, -1);

    const anchors = {};
    const addSideAnchors = (s, sideSign, arm) => {
      const sh = s === 'L' ? p.shoulderL : p.shoulderR;
      const el = s === 'L' ? p.elbowL : p.elbowR;
      const wr = s === 'L' ? p.wristL : p.wristR;
      const hp = s === 'L' ? p.hipL : p.hipR;
      const kn = s === 'L' ? p.kneeL : p.kneeR;
      const an = s === 'L' ? p.ankleL : p.ankleR;

      const upperLen = sh.distanceTo(el);
      const midUpper = sh.clone().lerp(el, 0.44);

      anchors[`biceps_${s}`] = [
        sh.clone().addScaledVector(arm.front, 0.026).addScaledVector(arm.upper, upperLen * 0.12),
        el.clone().addScaledVector(arm.front, 0.028).addScaledVector(wr.clone().sub(el).normalize(), 0.03),
      ];
      anchors[`triceps_${s}`] = [
        sh.clone().addScaledVector(arm.back, 0.028).addScaledVector(arm.upper, upperLen * 0.1),
        el.clone().addScaledVector(arm.back, 0.03),
      ];
      // 三角肌三束起止点
      anchors[`deltoid_ant_${s}`] = [
        sh.clone().addScaledVector(torsoUp, 0.035).addScaledVector(torsoForward, 0.028),
        midUpper.clone().addScaledVector(arm.lateral, 0.018).addScaledVector(torsoForward, 0.016),
      ];
      anchors[`deltoid_lat_${s}`] = [
        sh.clone().addScaledVector(torsoUp, 0.042).addScaledVector(torsoRight, sideSign * 0.014),
        midUpper.clone().addScaledVector(arm.lateral, 0.026),
      ];
      anchors[`deltoid_post_${s}`] = [
        sh.clone().addScaledVector(torsoUp, 0.034).addScaledVector(torsoForward, -0.028),
        midUpper.clone().addScaledVector(arm.lateral, 0.018).addScaledVector(torsoForward, -0.016),
      ];
      // 胸大肌扇形双束
      anchors[`pectoralis_up_${s}`] = [
        shoulderC.clone().addScaledVector(torsoUp, -0.03).addScaledVector(torsoForward, 0.088).addScaledVector(torsoRight, sideSign * 0.035),
        sh.clone().lerp(el, 0.24).addScaledVector(torsoForward, 0.028),
      ];
      anchors[`pectoralis_low_${s}`] = [
        shoulderC.clone().addScaledVector(torsoUp, -0.105).addScaledVector(torsoForward, 0.10).addScaledVector(torsoRight, sideSign * 0.025),
        sh.clone().lerp(el, 0.22).addScaledVector(torsoForward, 0.026),
      ];
      anchors[`trapezius_${s}`] = [
        shoulderC.clone().addScaledVector(torsoUp, 0.095).addScaledVector(torsoForward, -0.055),
        sh.clone().addScaledVector(torsoUp, 0.022).addScaledVector(torsoForward, -0.032),
      ];
      anchors[`latissimus_${s}`] = [
        pelvisC.clone().lerp(shoulderC, 0.32).addScaledVector(torsoForward, -0.075).addScaledVector(torsoRight, sideSign * 0.055),
        sh.clone().lerp(el, 0.22).addScaledVector(torsoForward, -0.032),
      ];
      anchors[`forearm_${s}`] = [
        el.clone().addScaledVector(arm.front, 0.015),
        el.clone().lerp(wr, 0.72).addScaledVector(arm.front, 0.008),
      ];
      anchors[`glutes_${s}`] = [
        pelvisC.clone().addScaledVector(torsoUp, 0.032).addScaledVector(torsoForward, -0.088).addScaledVector(torsoRight, sideSign * 0.062),
        hp.clone().lerp(kn, 0.24).addScaledVector(torsoForward, -0.074).addScaledVector(torsoRight, sideSign * 0.018),
      ];
      // 股四头肌三头贴合股骨前/外/内侧
      const femurUp = hp.clone().sub(kn).normalize();
      anchors[`quad_rectus_${s}`] = [
        hp.clone().addScaledVector(torsoUp, 0.03).addScaledVector(torsoForward, 0.048),
        kn.clone().addScaledVector(torsoForward, 0.048).addScaledVector(femurUp, 0.025),
      ];
      anchors[`quad_lat_${s}`] = [
        hp.clone().addScaledVector(torsoForward, 0.022).addScaledVector(torsoRight, sideSign * 0.035),
        kn.clone().addScaledVector(torsoForward, 0.032).addScaledVector(torsoRight, sideSign * 0.025).addScaledVector(femurUp, 0.035),
      ];
      anchors[`quad_med_${s}`] = [
        hp.clone().lerp(kn, 0.16).addScaledVector(torsoForward, 0.026).addScaledVector(torsoRight, -sideSign * 0.022),
        kn.clone().addScaledVector(torsoForward, 0.034).addScaledVector(torsoRight, -sideSign * 0.022).addScaledVector(femurUp, 0.02),
      ];
      anchors[`hamstrings_${s}`] = [
        hp.clone().addScaledVector(torsoForward, -0.052).addScaledVector(torsoUp, -0.02),
        kn.clone().addScaledVector(torsoForward, -0.042),
      ];
      // 小腿腓肠肌内外双头
      anchors[`calves_lat_${s}`] = [
        kn.clone().addScaledVector(torsoForward, -0.034).addScaledVector(torsoRight, sideSign * 0.016).addScaledVector(hp.clone().sub(kn).normalize(), 0.015),
        kn.clone().lerp(an, 0.66).addScaledVector(torsoForward, -0.032).addScaledVector(torsoRight, sideSign * 0.008),
      ];
      anchors[`calves_med_${s}`] = [
        kn.clone().addScaledVector(torsoForward, -0.034).addScaledVector(torsoRight, -sideSign * 0.016).addScaledVector(hp.clone().sub(kn).normalize(), 0.015),
        kn.clone().lerp(an, 0.66).addScaledVector(torsoForward, -0.032).addScaledVector(torsoRight, -sideSign * 0.008),
      ];
      anchors[`abs_${s}`] = [
        pelvisC.clone().lerp(shoulderC, 0.66).addScaledVector(torsoForward, 0.092).addScaledVector(torsoRight, sideSign * 0.042),
        pelvisC.clone().addScaledVector(torsoUp, -0.02).addScaledVector(torsoForward, 0.078).addScaledVector(torsoRight, sideSign * 0.034),
      ];
      anchors[`erector_${s}`] = [
        pelvisC.clone().lerp(shoulderC, 0.78).addScaledVector(torsoForward, -0.072).addScaledVector(torsoRight, sideSign * 0.038),
        pelvisC.clone().addScaledVector(torsoForward, -0.068).addScaledVector(torsoRight, sideSign * 0.034),
      ];
    };

    addSideAnchors('L', 1, armL);
    addSideAnchors('R', -1, armR);

    const pulse = 0.5 + 0.5 * Math.sin(elapsed * 5.2);

    this.muscles.forEach((m) => {
      const pair = anchors[m.key];
      if (!pair) return;
      const [start, end] = pair;
      const stateObj =
        muscleStates[m.key] ||
        muscleStates[`${m.muscleId}_${m.side}`] ||
        muscleStates[m.muscleId] ||
        { activation: 0, state: 'rest' };
      const activation = THREE.MathUtils.clamp(stateObj.activation || 0, 0, 1);
      const cState = stateObj.state || 'rest';
      const meta = CONTRACTION_META[cState] || CONTRACTION_META.rest;

      let bulge = 1.0;
      if (cState === 'concentric') {
        bulge = 1.0 + activation * 0.28;
      } else if (cState === 'eccentric') {
        bulge = 1.0 - activation * 0.10;
      } else if (cState === 'isometric') {
        bulge = 1.0 + activation * 0.12;
      }

      const rx = m.baseRadius * bulge;
      const rz = m.baseRadius * m.flatness * bulge;
      this._alignMeshBetween(m.mesh, start, end, rx, rz);

      const restColor = new THREE.Color(CONTRACTION_META.rest.threeColor);
      const activeColor = new THREE.Color(meta.threeColor);
      const blend = cState === 'rest' ? 0 : Math.min(1, 0.28 + activation * 0.72);
      m.mat.color.copy(restColor).lerp(activeColor, blend);

      const restEmissive = new THREE.Color(CONTRACTION_META.rest.emissive);
      const activeEmissive = new THREE.Color(meta.emissive);
      m.mat.emissive.copy(restEmissive).lerp(activeEmissive, blend);
      m.mat.emissiveIntensity =
        cState === 'rest'
          ? 0.18
          : 0.40 + activation * (0.70 + 0.25 * pulse);

      // 保持半透明透视感，让内部真实骨骼结构始终清晰可见
      if (this.layerMode === 'all') {
        m.mat.opacity = cState === 'rest' ? 0.14 : 0.60;
      } else if (this.layerMode === 'muscle') {
        m.mat.opacity = cState === 'rest' ? 0.24 : 0.84;
      } else {
        m.mat.opacity = cState === 'rest' ? 0.22 : 0.62;
      }
    });
  }

  _updateMechanicsOverlay(p, frame, bioState) {
    if (!this.mechanicsGroup.visible || !bioState) return;
    const { shoulderC, pelvisC, torsoForward, torsoRight } = frame;

    const com = pelvisC.clone().lerp(shoulderC, 0.28);
    this.comSphere.position.copy(com);
    this.comFloorRing.position.set(com.x, 0.008, com.z);

    const posAttr = this.comLine.geometry.attributes.position;
    posAttr.setXYZ(0, com.x, com.y, com.z);
    posAttr.setXYZ(1, com.x, 0.008, com.z);
    posAttr.needsUpdate = true;
    this.comLine.computeLineDistances();

    const a = bioState.angles || {};
    const placeLabel = (key, anchor, offset, text, color) => {
      const obj = this.angleSprites[key];
      obj.sprite.position.copy(anchor).add(offset);
      updateAngleSprite(obj, text, color);
    };

    const pattern = bioState.patternId || 'standing_neutral';
    const isPushUp = pattern === 'push_up';
    const isFlip = pattern === 'front_flip' || pattern === 'back_flip';

    placeLabel('elbowL', p.elbowL, torsoRight.clone().multiplyScalar(0.11).add(new THREE.Vector3(0, isPushUp ? 0.08 : 0, 0)), `左肘 ${Math.round(a.elbowL ?? 0)}°`, '#ff4d5a');
    placeLabel('elbowR', p.elbowR, torsoRight.clone().multiplyScalar(-0.11).add(new THREE.Vector3(0, isPushUp ? 0.08 : 0, 0)), `右肘 ${Math.round(a.elbowR ?? 0)}°`, '#ff4d5a');
    placeLabel('shoulderL', p.shoulderL, new THREE.Vector3(0.08, isPushUp ? 0.14 : 0.12, 0), `左肩 ${Math.round(a.shoulderL ?? 0)}°`, '#38bdf8');
    placeLabel('shoulderR', p.shoulderR, new THREE.Vector3(-0.08, isPushUp ? 0.14 : 0.12, 0), `右肩 ${Math.round(a.shoulderR ?? 0)}°`, '#38bdf8');
    placeLabel('kneeL', p.kneeL, torsoRight.clone().multiplyScalar(0.13).add(new THREE.Vector3(0, isPushUp ? 0.11 : 0, 0)), `左膝 ${Math.round(a.kneeL ?? 0)}°`, '#f59e0b');
    placeLabel('kneeR', p.kneeR, torsoRight.clone().multiplyScalar(-0.13).add(new THREE.Vector3(0, isPushUp ? 0.11 : 0, 0)), `右膝 ${Math.round(a.kneeR ?? 0)}°`, '#f59e0b');

    const showArrows = pattern !== 'standing_neutral';
    this.forceArrows.left.visible = showArrows;
    this.forceArrows.right.visible = showArrows;
    if (showArrows) {
      const isSquat = pattern === 'squat';
      let arrowDir = bioState.phase === 'down' ? new THREE.Vector3(0, -1, 0) : new THREE.Vector3(0, 1, 0);
      let color = bioState.phase === 'down' ? 0x38bdf8 : 0xff4d5a;

      if (isPushUp) {
        // 俯卧撑时地面反作用力始终向上托举手掌，不扎进地板
        arrowDir = new THREE.Vector3(0, 1, 0);
        color = bioState.phase === 'down' ? 0x38bdf8 : 0xff4d5a;
        this.forceArrows.left.position.copy(p.wristL).add(new THREE.Vector3(0, 0.04, 0));
        this.forceArrows.right.position.copy(p.wristR).add(new THREE.Vector3(0, 0.04, 0));
      } else if (isFlip) {
        // 空翻时显示质心处起跳升力/重力矢量，不挂在乱甩的手腕上
        this.forceArrows.right.visible = false;
        arrowDir = p.isAirborne ? new THREE.Vector3(0, -1, 0) : new THREE.Vector3(0, 1, 0);
        color = p.isAirborne ? 0xf59e0b : 0xff4d5a;
        this.forceArrows.left.position.copy(com);
      } else if (isSquat) {
        this.forceArrows.left.position.copy(p.kneeL).addScaledVector(torsoForward, 0.08);
        this.forceArrows.right.position.copy(p.kneeR).addScaledVector(torsoForward, 0.08);
      } else {
        this.forceArrows.left.position.copy(p.wristL);
        this.forceArrows.right.position.copy(p.wristR);
      }
      this.forceArrows.left.setColor(color);
      this.forceArrows.right.setColor(color);
      this.forceArrows.left.setDirection(arrowDir);
      this.forceArrows.right.setDirection(arrowDir);
    }
  }

  _updateSelectionHighlight(elapsed) {
    const glow = 0.5 + 0.5 * Math.sin(elapsed * 8);
    // 仅在选中目标切换时恢复旧高亮，避免每帧无谓遍历全部 242+ 骨骼 Mesh
    if (this._lastHighlightedKey !== this.selectedKey) {
      this.pickables.forEach((mesh) => {
        if (!mesh.material || !mesh.material.emissive) return;
        const key = `${mesh.userData.kind}:${mesh.userData.id}`;
        if (key !== this.selectedKey && mesh.userData.baseEmissive !== undefined) {
          mesh.material.emissive.setHex(mesh.userData.baseEmissive);
          mesh.material.emissiveIntensity = mesh.userData.kind === 'organ' ? 0.25 : 0.35;
        }
      });
      this._selectedMeshes = this.selectedKey
        ? this.pickables.filter((m) => `${m.userData.kind}:${m.userData.id}` === this.selectedKey)
        : [];
      this._lastHighlightedKey = this.selectedKey;
    }

    if (this._selectedMeshes && this._selectedMeshes.length > 0) {
      this._selectedMeshes.forEach((mesh) => {
        if (mesh.material && mesh.material.emissive) {
          mesh.material.emissive.setHex(0x22d3ee);
          mesh.material.emissiveIntensity = 0.55 + glow * 0.55;
        }
      });
    }
  }

  render() {
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  resize() {
    const w = this.container.clientWidth || 640;
    const h = this.container.clientHeight || 480;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  dispose() {
    this._resizeObserver.disconnect();
    this.renderer.dispose();
  }
}
