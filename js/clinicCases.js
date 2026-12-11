/**
 * 科学馆“解剖急诊室”互动病例库
 * 玩家通过旋转/透视/拆解 3D 模型并直接点击对应的骨骼、肌肉或器官作答
 */
export const CLINIC_CASES = [
  {
    id: 'low_back_strain',
    title: '病例 1 · 搬重物闪了腰',
    symptom: '患者弯腰搬起 25kg 快递箱时突然腰部剧痛、无法直立。请点击最可能受伤或承受巨大代偿拉力的核心肌群或中轴骨骼！',
    hint: '提示：观察背部沿脊柱两侧分布的竖直肌群，或腰部脊柱',
    targets: ['erector', 'erector_spinae', 'spine', 'pelvis'],
    recommendedLayer: 'both',
    explain: '弯腰搬重物时腰椎成为阻力臂极长的支点，竖脊肌需产生体重 4~6 倍的拉力来平衡力矩，极易造成腰肌劳损或椎间盘突出。',
  },
  {
    id: 'runner_knee',
    title: '病例 2 · 爬山后大腿前侧酸痛',
    symptom: '患者下山 3 小时后大腿前侧发抖酸痛，上下楼梯膝盖前侧无力。请点出负责“离心制动”的核心肌群或大腿骨！',
    hint: '提示：看大腿前侧体积最大的四头肌群，或股骨',
    targets: ['quadriceps', 'femur'],
    recommendedLayer: 'both',
    explain: '下山或深蹲下放阶段，股四头肌进行离心收缩吸收重力冲击，产生大量微细肌纤维撕裂，是“延迟性肌肉酸痛”的主要来源。',
  },
  {
    id: 'bicep_tendon',
    title: '病例 3 · 哑铃弯举手臂酸胀',
    symptom: '患者连续用大重量单臂弯举后，上臂前侧明显肿胀、屈肘无力。请点出承担第三类费力杠杆的主动发力肌或前臂受力骨！',
    hint: '提示：上臂前侧隆起的红色肌肉，或上臂骨',
    targets: ['biceps', 'humerus', 'forearm', 'forearm_flexors'],
    recommendedLayer: 'both',
    explain: '屈肘弯举时肱二头肌止点紧贴肘关节，动力臂只有阻力臂的约 1/7，因此 10kg 哑铃就需要肱二头肌爆发出约 70kg 拉力。',
  },
  {
    id: 'calf_cramp',
    title: '病例 4 · 冲刺跑后小腿抽筋',
    symptom: '短跑冲刺或频繁高抬腿落地后，小腿后侧肌肉突然剧烈痉挛紧绷。请点出提供蹬地推进力的肌群或小腿骨！',
    hint: '提示：转动模型到背面，看看小腿后侧凸起的肌群',
    targets: ['calves', 'gastrocnemius', 'tibia_fibula'],
    recommendedLayer: 'both',
    explain: '小腿三头肌（腓肠肌+比目鱼肌）通过跟腱牵拉跟骨，以第一/二类杠杆在脚尖离地瞬间爆发推进力。',
  },
  {
    id: 'cardio_pump',
    title: '病例 5 · 剧烈运动胸口剧烈泵血',
    symptom: '高强度深蹲和冲刺时，全身肌肉耗氧量飙升，需要一个“高压血泵”加速把含氧血送往四肢。请透视点出这个器官！',
    hint: '提示：已自动切换为「骨骼 + 器官」透视层，点击胸腔中偏左正在跳动的器官',
    targets: ['heart'],
    recommendedLayer: 'organs',
    explain: '剧烈运动时心率可从 72 BPM 跃升至 150+ BPM，心肌收缩力增强，每分钟泵血量翻倍以满足骨骼肌的有氧代谢需求。',
  },
  {
    id: 'lung_exchange',
    title: '病例 6 · 运动后喘气加速换气',
    symptom: '运动时血液需要大量氧气并排出二氧化碳，胸腔内负责扩张吸气、进行肺泡气体交换的一对器官是哪里？',
    hint: '提示：看胸腔内包裹在心脏两侧、随呼吸起伏的粉红色海绵状器官',
    targets: ['lungs'],
    recommendedLayer: 'organs',
    explain: '肺部本身没有肌肉，依靠膈肌与肋间肌收缩扩大胸腔产生负压，吸入新鲜空气完成氧气与二氧化碳交换。',
  },
];
