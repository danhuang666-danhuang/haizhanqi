/* =============================================================
 * board.js —— 海战棋的纯规则层（不依赖 DOM）
 *
 * 21×21 海域，普通随机对局 7 艘舰艇：
 *   航空母舰 5 · 战列舰 4 · 巡洋舰 3 · 潜艇 2 · 驱逐舰 3
 *
 * 坐标约定：r = 行（0..23，显示为 1..24），c = 列（0..23，显示为 A..X）。
 * 舰艇用 { key, name, len, hp, r, c, dir } 表示，dir 为 'h' 横放 / 'v' 竖放。
 * 采用血条制：每次命中（即使打在同一格）扣 1 HP，HP 归零即沉没。
 * ============================================================= */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SeaBoard = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SIZE = 21;
  const NATIONS = {
    us: { key: 'us', name: '美国', flag: 'assets/flags/us.svg' },
    jp: { key: 'jp', name: '日本', flag: 'assets/flags/jp.svg' },
    gb: { key: 'gb', name: '英国', flag: 'assets/flags/gb.svg' },
    de: { key: 'de', name: '德国', flag: 'assets/flags/de.svg' },
    it: { key: 'it', name: '意大利', flag: 'assets/flags/it.svg' },
    fr: { key: 'fr', name: '法国', flag: 'assets/flags/fr.svg' },
    // 德意志帝国（1871–1918）黑-白-红三色旗：用于一战时期的德国舰（如拿骚级）
    de_empire: { key: 'de_empire', name: '德意志帝国', flag: 'assets/flags/de-empire.svg' },
    // 以后若加德三旗（如俾斯麦级等）：为避免审核限制，不得使用万字旗 ——
    // 用「红底 + 白圆 + 黑色斜十字（X）」的替代图案。
    cn: { key: 'cn', name: '中国', flag: 'assets/flags/cn.svg' },
    su: { key: 'su', name: '苏联', flag: 'assets/flags/su.svg' },
  };
  let ATTACKER_CONTEXT = '';
  function setAttackContext(key) { ATTACKER_CONTEXT = key || ''; }

  // 档位射程为开局可覆盖的纵深。各模式从各自的缩距回合起，每轮接近一格。
  const GUN_TIER_RANGE = { 1: 6, 2: 9, 3: 12, 4: 15, 5: 18 };
  const CASUAL_GUN_RANGE = { 1: 7, 2: 10, 3: 14, 4: Infinity, 5: Infinity };
  const GUN_MAX_TIER = 5;
  const INITIAL_GAP = 15;
  const CLOSING_ROUND = 28;

  function closingRound(mode) {
    return mode === 'casual' ? 20 : CLOSING_ROUND;
  }

  function engagementGap(round, mode) {
    return Math.max(0, INITIAL_GAP - Math.max(0, round - closingRound(mode) + 1));
  }

  const GUN_FORWARD_TIER_BONUS = 1;
  const GUN_FORWARD_DEPTH = 7;

  /** 目标格离两军交界线的纵深：0 = 紧贴交界线。主机在左，客机在右。 */
  function gunSeamDepth(attackerSide, c) {
    return attackerSide === 'guest' ? (SIZE - 1 - c) : c;
  }

  /** 目标列是否在这门炮的射程内。 */
  function gunInReach(attackerSide, c, range) {
    if (range === Infinity) return true;
    const n = Number(range);
    if (!Number.isFinite(n)) return true;
    return gunSeamDepth(attackerSide, c) < n;
  }

  function gunTier(def, skillKey) {
    const tier = Number(def?.gunTier) || Number(SKILLS[skillKey]?.gunTier) || 4;
    return Math.max(1, Math.min(GUN_MAX_TIER, tier));
  }

  function gunEffectiveTier(def, skillKey, forward, calibrated = false, casual = false) {
    return Math.min(GUN_MAX_TIER, gunTier(def,skillKey) +
      (casual && forward ? GUN_FORWARD_TIER_BONUS : 0) + (calibrated ? 1 : 0));
  }

  // 以最靠近交界线的舰体格为准，贴边时后退距离为 0。沿交界线平移不改变距离。
  function gunSetback(side, ship) {
    if (!ship) return 0;
    return Math.min(...cellsOfShip(ship).map(([,c]) => side === 'guest' ? c : SIZE-1-c));
  }

  // 兼容 round 为 null 的休闲开局射程查询。固定射程不参与缩距。
  function gunRange(def, skillKey, forward, round = 1, calibrated = false, setback = 0, mode) {
    if (def?.gunRange > 0) return Number(def.gunRange);
    if (SKILLS[skillKey]?.gunRange > 0) return Number(SKILLS[skillKey].gunRange);
    const casual = mode === 'casual' || round === null;
    const tier = gunEffectiveTier(def,skillKey,forward,calibrated,casual);
    const bonus = INITIAL_GAP - engagementGap(round,mode);
    if (casual) {
      const base = CASUAL_GUN_RANGE[tier];
      return base === Infinity ? Infinity : Math.min(SIZE,base + bonus);
    }
    const reach = GUN_TIER_RANGE[tier] + bonus - Math.floor(setback / 2);
    return Math.max(1, Math.min(SIZE,reach));
  }



  // 型号：长度、血量、普通伤害、默认贴图。功勋号继承型号，可单独覆盖。
  const SHIP_CATEGORIES = [
    { key: 'carrier', name: '航空母舰' },
    { key: 'battleship', name: '战列舰' },
    { key: 'cruiser', name: '巡洋舰' },
    { key: 'submarine', name: '潜艇' },
    { key: 'destroyer', name: '驱逐舰' },
  ];

  const RADAR_INTERVAL = 2;
  const SHIP_CLASSES = {
    yorktown: { key: 'yorktown', name: '约克城级', hull: 'CV-5', nation: 'us', rarity: 3, category: 'carrier', move: 3, len: 5, width: 2, hp: 6, damage: 0, art: 'yorktown', skills: ['yorktownBomb', 'airScout', 'aswBeacon'] },
    essex: { key: 'essex', name: '埃塞克斯级', hull: 'CV-9', nation: 'us', rarity: 5, category: 'carrier', move: 3, len: 5, width: 2, hp: 8, damage: 0, art: 'essex', skills: ['essexBomb', 'essexTorpedoBomber', 'airScout', 'splitStrike'] },
    longisland: { key: 'longisland', name: '长岛级', hull: 'CVE-1', nation: 'us', rarity: 1, category: 'carrier', move: 2, len: 4, width: 1, hp: 5, damage: 0, art: 'longisland', skills: ['longislandBomb', 'airScout4'] },
    casablanca: { key: 'casablanca', name: '卡萨布兰卡级', hull: 'CVE-55', nation: 'us', rarity: 1, category: 'carrier', move: 2, len: 4, width: 1, hp: 5, damage: 0, art: 'casablanca', skills: ['escortBomb', 'airScout5', 'aswPatrol'] },
    taiyo: { key: 'taiyo', name: '大鹰级', hull: 'CVE', nation: 'jp', rarity: 1, category: 'carrier', move: 2, len: 4, width: 1, hp: 4, damage: 0, art: 'taiyo', skills: ['taiyoBomb', 'airScout3cd3', 'reserveForce', 'subVulnerable', 'slowTarget'] },
    illustrious: { key: 'illustrious', name: '光辉级', hull: '87', nation: 'gb', rarity: 5, category: 'carrier', move: 3, len: 5, width: 2, hp: 8, damage: 0, art: 'illustrious', skills: ['illustriousBomb', 'illustriousTorpedoBomber', 'airScout', 'armoredHangar'] },
    arkroyal: { key: 'arkroyal', name: '皇家方舟级', hull: '91', nation: 'gb', rarity: 4, category: 'carrier', move: 3, len: 5, width: 2, hp: 7, damage: 0, art: 'arkroyal', skills: ['shokakuBomb', 'arkroyalTorpedoBomber', 'airScout', 'wakeWatch'] },
    shokaku: { key: 'shokaku', name: '翔鹤级', hull: '翔鹤', nation: 'jp', rarity: 4, category: 'carrier', move: 4, len: 5, width: 2, hp: 6, damage: 0, art: 'shokaku', kamikazeUses: 4, skills: ['shokakuBomb', 'shokakuTorpedoBomber', 'airScout', 'kamikaze', 'mixedWing'] },
    shoho: { key: 'shoho', name: '祥凤级', hull: '祥凤', nation: 'jp', rarity: 2, category: 'carrier', move: 3, len: 4, width: 1, hp: 4, damage: 0, art: 'shoho', kamikazeUses: 2, skills: ['shohoBomb', 'airScout5cd3', 'kamikaze', 'escortFlight'] },
    ryuho: { key: 'ryuho', name: '龙凤级', hull: '龙凤', nation: 'jp', rarity: 2, category: 'carrier', move: 3, len: 4, width: 1, hp: 5, damage: 0, art: 'ryuho', kamikazeUses: 2, skills: ['ryuhoBomb', 'airScout5cd3', 'kamikaze', 'deckRepair'] },
    sable: { key: 'sable', name: '塞班级', hull: 'IX-81', nation: 'us', rarity: 2, category: 'carrier', move: 3, len: 4, width: 2, hp: 5, damage: 0, art: 'sable', skills: ['sableBomb', 'airScout4', 'reservePlane'] },
    soryu: { key: 'soryu', name: '苍龙级', hull: '苍龙', nation: 'jp', rarity: 3, category: 'carrier', move: 4, len: 5, width: 1, hp: 5, damage: 0, art: 'soryu', kamikazeUses: 3, skills: ['soryuBomb', 'airScout', 'weakHull', 'kamikaze', 'openingStrike'] },
    hiryu: { key: 'hiryu', name: '飞龙级', hull: '飞龙', nation: 'jp', rarity: 3, category: 'carrier', move: 4, len: 5, width: 1, hp: 5, damage: 0, art: 'hiryu', kamikazeUses: 3, skills: ['hiryuBomb', 'airScout', 'kamikaze', 'counterLaunch'] },
    independence: { key: 'independence', name: '独立级', hull: 'CVL-22', nation: 'us', rarity: 2, category: 'carrier', move: 3, len: 5, width: 1, hp: 5, damage: 0, art: 'independence', skills: ['independenceBomb', 'airScout6cd2', 'fragileHull'] },
    colorado: { key: 'colorado', name: '科罗拉多级', hull: 'BB-45', nation: 'us', rarity: 2, category: 'battleship', move: 2, len: 4, width: 2, hp: 6, damage: null, art: 'colorado', secondaryShells: 3, skills: ['coloradoGun', 'airScout3', 'calibratedRadar', 'secondaryBattery', 'steadySalvo'] },
    iowa: { key: 'iowa', name: '衣阿华级', hull: 'BB-61', nation: 'us', rarity: 5, category: 'battleship', move: 4, len: 5, width: 2, hp: 8, damage: null, art: 'iowa', secondaryShells: 5, radarCells: 15, radarEvery: RADAR_INTERVAL, skills: ['iowaGun', 'airScout6', 'heavyArmor', 'calibratedRadar', 'surfaceRadar', 'secondaryBattery', 'denseAA', 'fastManeuver', 'fireDirector'] },
    yamato: { key: 'yamato', name: '大和级', hull: '大和', nation: 'jp', rarity: 5, category: 'battleship', move: 3, len: 5, width: 2, hp: 9, damage: null, art: 'yamato', secondaryShells: 7, skills: ['yamatoGun', 'airScout4', 'armorPlate', 'secondaryBattery', 'sanshikiAA', 'deterrence', 'lastStand', 'yamatoFocus'] },
    northcarolina: { key: 'northcarolina', name: '北卡罗来纳级', hull: 'BB-55', nation: 'us', rarity: 4, category: 'battleship', move: 3, len: 5, width: 2, hp: 7, damage: null, art: 'northcarolina', secondaryShells: 4, radarCells: 10, radarEvery: RADAR_INTERVAL, skills: ['northcarolinaGun', 'airScout4', 'surfaceRadar', 'secondaryBattery', 'denseBarrage', 'radarGuide', 'radarLink', 'areaBarrage'] },
    kinggeorgev: {key: 'kinggeorgev', name: '乔治五世级', hull: '乔治五世', nation: 'gb', rarity: 3, category: 'battleship', move: 3, moveCost: 3, len: 5, width: 1, hp: 7, damage: null, art: 'kinggeorgev', secondaryShells: 4, radarCells: 8, radarEvery: RADAR_INTERVAL, skills: ['kinggeorgevGun', 'secondaryBattery', 'calibratedRadar', 'surfaceRadar', 'airScout2cd3']},
    bismarck: {key: 'bismarck', name: '俾斯麦级', hull: '俾斯麦', nation: 'de', rarity: 3, category: 'battleship', move: 3, moveCost: 3, len: 5, width: 2, hp: 8, damage: null, art: 'bismarck', secondaryShells: 6, radarCells: 0, radarEvery: 0, skills: ['bismarckGun', 'secondaryBattery', 'airScout4', 'turtleback', 'closeQuarters', 'aaBarrage']},
    veneto: {key: 'veneto', name: '维内托级', hull: '维内托', nation: 'it', rarity: 3, category: 'battleship', move: 3, moveCost: 3, len: 5, width: 1, hp: 6, damage: null, art: 'veneto', secondaryShells: 5, radarCells: 0, radarEvery: 0, skills: ['venetoGun', 'secondaryBattery', 'airScout3cd2', 'highVelocityAP', 'aaBarrage']},
    richelieu: {key: 'richelieu', name: '黎塞留级', hull: '黎塞留', nation: 'fr', rarity: 4, category: 'battleship', move: 4, moveCost: 3, len: 5, width: 2, hp: 8, damage: null, art: 'richelieu', secondaryShells: 4, radarCells: 8, radarEvery: RADAR_INTERVAL, skills: ['richelieuGun', 'secondaryBattery', 'forwardBattery', 'denseAA', 'surfaceRadar', 'airScout2cd3']},
    vanguard: {key: 'vanguard', name: '前卫级', hull: '前卫', nation: 'gb', rarity: 4, category: 'battleship', move: 3, moveCost: 3, len: 5, width: 2, hp: 8, damage: null, art: 'vanguard', secondaryShells: 5, radarCells: 15, radarEvery: RADAR_INTERVAL, skills: ['vanguardGun', 'secondaryBattery', 'calibratedRadar', 'surfaceRadar', 'denseAA', 'radarLink', 'radarSweep']},
    dreadnought: { key: 'dreadnought', name: '无畏级', hull: '无畏', nation: 'gb', rarity: 1, category: 'battleship', move: 2, moveCost: 2, len: 3, width: 1, hp: 5, damage: null, art: 'dreadnought', secondaryShells: 4, torpedoRange: 15, torpedoSelfDestructAt: 10, skills: ['dreadnoughtGun', 'airScout2cd3', 'dreadnoughtTorpedo', 'secondaryBattery'] },
    suffren: { key: 'suffren', name: '叙弗朗级', hull: '叙弗朗', nation: 'fr', rarity: 1, category: 'battleship', move: 2, moveCost: 2, len: 3, width: 1, hp: 5, damage: null, art: 'suffren', secondaryShells: 5, torpedoRange: 15, torpedoSelfDestructAt: 10, skills: ['suffrenGun', 'suffrenTorpedo', 'secondaryBattery'] },
    nassau: { key: 'nassau', name: '拿骚级', hull: '拿骚', nation: 'de_empire', rarity: 1, category: 'battleship', move: 2, moveCost: 2, len: 3, width: 1, hp: 5, damage: null, art: 'nassau', secondaryShells: 5, torpedoRange: 15, torpedoSelfDestructAt: 10, skills: ['nassauGun', 'nassauTorpedo', 'secondaryBattery', 'lightBelt'] },
    nelson: { key: 'nelson', name: '纳尔逊级', hull: '纳尔逊', nation: 'gb', rarity: 2, category: 'battleship', move: 2, moveCost: 3, len: 4, width: 2, hp: 6, damage: null, art: 'nelson', secondaryShells: 4, skills: ['nelsonGun', 'nelsonTorpedo', 'secondaryBattery', 'calibratedRadar', 'closeAA', 'bowArmor'] },
    nagato: { key: 'nagato', name: '长门级', hull: '长门', nation: 'jp', rarity: 2, category: 'battleship', move: 3, moveCost: 3, len: 4, width: 2, hp: 6, damage: null, art: 'nagato', secondaryShells: 4, skills: ['nagatoGun', 'airScout3cd2', 'secondaryBattery', 'floatSpot'] },
    uclass: { key: 'uclass', name: 'U级', hull: 'U级', nation: 'gb', rarity: 1, category: 'submarine', move: 2, len: 1, hp: 1, damage: 1, art: 'uclass', skills: ['singleTorpedo'] },
    viia: { key: 'viia', name: 'VII型早期', hull: 'VII型早期', nation: 'de', rarity: 1, category: 'submarine', move: 2, len: 1, hp: 1, damage: 1, art: 'viia', skills: ['singleTorpedo', 'torpedo', 'deckGun'] },
    serie600: { key: 'serie600', name: '600型', hull: '600型', nation: 'it', rarity: 1, category: 'submarine', move: 2, len: 1, hp: 1, damage: 1, art: 'serie600', skills: ['singleTorpedo', 'torpedo', 'ambush'] },
    ixc: { key: 'ixc', name: 'IX型', hull: 'IX型', nation: 'de', rarity: 2, category: 'submarine', move: 2, len: 2, hp: 1, damage: 1, art: 'ixc', skills: ['singleTorpedo', 'subMine'] },
    i15: { key: 'i15', name: '伊-15型', hull: '伊-15型', nation: 'jp', rarity: 2, category: 'submarine', move: 2, len: 2, hp: 1, damage: 1, art: 'i15', skills: ['singleTorpedo', 'airScoutSub'] },
    i400: { key: 'i400', name: '伊-400型', hull: '伊-400型', nation: 'jp', rarity: 2, category: 'submarine', move: 2, len: 3, hp: 1, damage: 1, art: 'i400', skills: ['singleTorpedo', 'subBomb'] },
    viic41: { key: 'viic41', name: 'VII型后期', hull: 'VII型后期', nation: 'de', rarity: 3, category: 'submarine', move: 2, len: 1, hp: 1, damage: 1, art: 'viic41', skills: ['singleTorpedo', 'bubbleDecoy', 'silentRun'] },
    tclass: { key: 'tclass', name: 'T级', hull: 'T级', nation: 'gb', rarity: 3, category: 'submarine', move: 2, len: 2, hp: 1, damage: 1, art: 'tclass', skills: ['singleTorpedo', 'torpedo', 'periscope', 'subMine'] },
    xxi: { key: 'xxi', name: 'XXI型', hull: 'XXI型', nation: 'de', rarity: 4, category: 'submarine', move: 2, len: 2, hp: 1, damage: 1, art: 'xxi', skills: ['singleTorpedo', 'subSprint', 'silentRun', 'listening'] },
    gato: { key: 'gato', name: '小鲨级', hull: 'SS-244', nation: 'us', rarity: 3, category: 'submarine', move: 2, len: 2, hp: 1, damage: 1, art: 'shark', skills: ['singleTorpedo', 'torpedo', 'hydrophone'] },
    balao: { key: 'balao', name: '白鱼级', hull: 'SS-311', nation: 'us', rarity: 4, category: 'submarine', move: 2, len: 2, hp: 1, damage: 1, art: 'whitefish', skills: ['singleTorpedo', 'dive', 'hiddenAim'] },
    omaha: {key: 'omaha', name: '奥马哈级', hull: 'CL-4', nation: 'us', rarity: 1, category: 'cruiser', move: 4, len: 4, width: 1, hp: 4, damage: null, art: 'omaha', torpedoSelfDestructAt: 8, torpedoRange: 17, skills: ['omahaGun', 'omahaTorpedo', 'airScout3']},
    konigsberg: {key: 'konigsberg', name: '柯尼斯堡级', hull: '柯尼斯堡', nation: 'de', rarity: 1, category: 'cruiser', move: 4, len: 3, width: 1, hp: 3, damage: null, art: 'konigsberg', torpedoSelfDestructAt: 6, torpedoRange: 15, skills: ['konigsbergGun', 'konigsbergTorpedo', 'airScout3', 'sternFire']},
    dido: {key: 'dido', name: '狄多级', hull: '狄多', nation: 'gb', rarity: 1, category: 'cruiser', move: 4, len: 3, width: 1, hp: 3, damage: null, art: 'dido', torpedoSelfDestructAt: 7, torpedoRange: 16, skills: ['didoGun', 'didoTorpedo', 'dualPurpose', 'denseBarrage']},
    brooklyn: {key: 'brooklyn', name: '布鲁克林级', hull: 'CL-40', nation: 'us', rarity: 2, category: 'cruiser', move: 4, len: 4, width: 1, hp: 5, damage: null, art: 'brooklyn', skills: ['brooklynGun', 'airScout3', 'calibratedRadar', 'concentratedFire']},
    mogami: {key: 'mogami', name: '最上级', hull: '最上', nation: 'jp', rarity: 2, category: 'cruiser', move: 4, len: 4, width: 1, hp: 5, damage: null, art: 'mogami', torpedoSelfDestructAt: 8, torpedoRange: 18, skills: ['mogamiGun', 'mogamiRefit', 'longLance', 'airScout3cd2', 'aaBarrage']},
    neworleans: {key: 'neworleans', name: '新奥尔良级', hull: 'CA-32', nation: 'us', rarity: 2, category: 'cruiser', move: 4, len: 4, width: 1, hp: 5, damage: null, art: 'neworleans', torpedoSelfDestructAt: 8, torpedoRange: 18, skills: ['neworleansGun', 'airScout3', 'calibratedRadar', 'denseBarrage', 'citadelGuard']},
    cleveland: {key: 'cleveland', name: '克利夫兰级', hull: 'CL-55', nation: 'us', rarity: 3, category: 'cruiser', move: 4, len: 4, width: 1, hp: 5, damage: null, art: 'cleveland', radarCells: 8, radarEvery: RADAR_INTERVAL, skills: ['clevelandGun', 'surfaceRadar', 'calibratedRadar', 'vtAntiAir', 'airScout2cd3']},
    zara: {key: 'zara', name: '扎拉级', hull: '扎拉', nation: 'it', rarity: 3, category: 'cruiser', move: 4, len: 4, width: 1, hp: 5, damage: null, art: 'zara', torpedoSelfDestructAt: 6, torpedoRange: 15, skills: ['zaraGun', 'zaraTorpedo', 'airScout3', 'heavyArmor', 'aaBarrage']},
    takao: {key: 'takao', name: '高雄级', hull: '高雄', nation: 'jp', rarity: 3, category: 'cruiser', move: 4, len: 4, width: 1, hp: 5, damage: null, art: 'takao', torpedoSelfDestructAt: 8, torpedoRange: 18, skills: ['takaoGun', 'longLance', 'aaBarrage', 'flagship', 'airScout3cd3']},
    baltimore: {key: 'baltimore', name: '巴尔的摩级', hull: 'CA-68', nation: 'us', rarity: 4, category: 'cruiser', move: 4, len: 4, width: 1, hp: 5, damage: null, art: 'baltimore', skills: ['baltimoreGun', 'calibratedRadar', 'denseAA', 'airScout3cd3']},
    tone: {key: 'tone', name: '利根级', hull: '利根', nation: 'jp', rarity: 4, category: 'cruiser', move: 4, len: 4, width: 1, hp: 5, damage: null, art: 'tone', torpedoSelfDestructAt: 8, torpedoRange: 18, skills: ['toneGun', 'forwardBattery', 'toneTorpedo', 'airScoutTone', 'spotting', 'aaBarrage']},
    desmoines: {key: 'desmoines', name: '德梅因级', hull: 'CA-134', nation: 'us', rarity: 5, category: 'cruiser', move: 4, len: 4, width: 1, hp: 6, damage: null, art: 'desmoines', radarCells: 8, radarEvery: RADAR_INTERVAL, skills: ['desmoinesGun', 'surfaceRadar', 'calibratedRadar', 'vtAntiAir']},
    wickes: {key: 'wickes', name: '威克斯级', hull: 'DD-75', nation: 'us', rarity: 1, category: 'destroyer', move: 4, len: 3, width: 1, hp: 2, damage: 1, art: 'wickes', torpedoSelfDestructAt: 8, torpedoRange: 17, skills: ['wickesGun', 'wickesTorpedo']},
    z1934: {key: 'z1934', name: 'Z级', hull: '1934型', nation: 'de', rarity: 1, category: 'destroyer', move: 4, len: 3, width: 1, hp: 2, damage: 1, art: 'z1934', moveCost: 2, torpedoSelfDestructAt: 6, torpedoRange: 15, skills: ['z1934Gun', 'z1934Torpedo']},
    navigatori: {key: 'navigatori', name: '航海家级', hull: '航海家', nation: 'it', rarity: 1, category: 'destroyer', move: 5, len: 3, width: 1, hp: 2, damage: 1, art: 'navigatori', torpedoSelfDestructAt: 6, torpedoRange: 15, skills: ['navigatoriGun', 'navigatoriTorpedo', 'visualSearch']},
    fletcher: {key: 'fletcher', name: '弗莱彻级', hull: 'DD-445', nation: 'us', rarity: 2, category: 'destroyer', move: 4, len: 3, width: 1, hp: 3, damage: 2, art: 'fletcher', torpedoSelfDestructAt: 8, torpedoRange: 18, skills: ['fletcherGun', 'fletcherTorpedo', 'depthCharge', 'damageControl']},
    kagero: {key: 'kagero', name: '阳炎级', hull: '阳炎', nation: 'jp', rarity: 2, category: 'destroyer', move: 4, len: 3, width: 1, hp: 3, damage: 1, art: 'kagero', torpedoSelfDestructAt: 8, torpedoRange: 20, skills: ['kageroGun', 'kageroLance', 'specialType']},
    tribal: {key: 'tribal', name: '部族级', hull: '部族', nation: 'gb', rarity: 2, category: 'destroyer', move: 4, len: 3, width: 1, hp: 3, damage: 1, art: 'tribal', torpedoSelfDestructAt: 7, torpedoRange: 16, skills: ['tribalGun', 'tribalTorpedo', 'concentratedFire']},
    benson: {key: 'benson', name: '本森级', hull: 'DD-421', nation: 'us', rarity: 3, category: 'destroyer', move: 4, len: 3, width: 1, hp: 3, damage: 1, art: 'benson', torpedoSelfDestructAt: 8, torpedoRange: 18, radarCells: 6, radarEvery: RADAR_INTERVAL, skills: ['bensonGun', 'fletcherTorpedo', 'depthCharge', 'surfaceRadar', 'engineProtection']},
    fubuki: {key: 'fubuki', name: '吹雪级', hull: '吹雪', nation: 'jp', rarity: 3, category: 'destroyer', move: 4, len: 3, width: 1, hp: 3, damage: 1, art: 'fubuki', torpedoSelfDestructAt: 8, torpedoRange: 18, skills: ['fubukiGun', 'focusedSalvo', 'fanSalvo']},
    mogador: {key: 'mogador', name: '莫加多尔级', hull: '莫加多尔', nation: 'fr', rarity: 3, category: 'destroyer', move: 4, len: 3, width: 1, hp: 4, damage: 1, art: 'mogador', torpedoSelfDestructAt: 8, torpedoRange: 16, skills: ['mogadorGun', 'mogadorTorpedo', 'fastManeuver']},
    sumner: {key: 'sumner', name: '艾伦萨姆那级', hull: 'DD-692', nation: 'us', rarity: 4, category: 'destroyer', move: 4, len: 3, width: 1, hp: 3, damage: 1, art: 'sumner', torpedoSelfDestructAt: 8, torpedoRange: 18, radarCells: 8, radarEvery: RADAR_INTERVAL, skills: ['sumnerGun', 'fletcherTorpedo', 'depthCharge', 'denseBarrage', 'surfaceRadar', 'radarLink']},
    akizuki: {key: 'akizuki', name: '秋月级', hull: '秋月', nation: 'jp', rarity: 4, category: 'destroyer', move: 4, len: 3, width: 1, hp: 4, damage: 1, art: 'akizuki', torpedoSelfDestructAt: 8, torpedoRange: 18, skills: ['akizukiGun', 'akizukiTorpedo', 'depthCharge', 'aaNet', 'areaBarrage']},
    gearing: {key: 'gearing', name: '基林级', hull: 'DD-710', nation: 'us', rarity: 5, category: 'destroyer', move: 4, len: 3, width: 1, hp: 4, damage: 1, art: 'gearing', torpedoSelfDestructAt: 8, torpedoRange: 18, radarCells: 8, radarEvery: RADAR_INTERVAL, skills: ['gearingGun', 'fletcherTorpedo', 'depthCharge', 'surfaceRadar', 'hunterKiller', 'radarLink', 'closeAA']},
    battle: {key: 'battle', name: '战斗级', hull: '战斗', nation: 'gb', rarity: 5, category: 'destroyer', move: 4, len: 3, width: 1, hp: 4, damage: 1, art: 'battle', torpedoSelfDestructAt: 7, torpedoRange: 16, skills: ['battleGun', 'battleTorpedo', 'depthCharge', 'denseAA', 'escortCommand']},
  };

  // 冷战前期沿用二战基础型的数值与技能，独立编目和贴图。
  SHIP_CLASSES.casablancaCold = {
    ...SHIP_CLASSES.casablanca, key: 'casablancaCold', era: 'cold', art: 'casablanca-cold', moveCost: 2,
    skills: SHIP_CLASSES.casablanca.skills.slice()
  };

  SHIP_CLASSES.commencementBay = {
    key: 'commencementBay', name: '科芒斯曼特湾级', hull: 'CVE-105', era: 'cold', nation: 'us',
    category: 'carrier', rarity: 1, move: 2, moveCost: 2, len: 4, width: 1, hp: 5, damage: 0,
    art: 'commencement-bay', skills: ['escortBomb', 'airScout3cd3', 'aswPatrol', 'aswBeacon']
  };
  SHIP_CLASSES.colossus = {
    key: 'colossus', name: '巨像级', hull: 'R15', era: 'cold', nation: 'gb',
    category: 'carrier', rarity: 2, move: 3, moveCost: 2, len: 4, width: 1, hp: 5, damage: 0,
    art: 'colossus', skills: ['ryuhoBomb', 'airScoutPhoto', 'aerialPhoto']
  };
  SHIP_CLASSES.independenceCold = {
    ...SHIP_CLASSES.independence, key: 'independenceCold', era: 'cold', moveCost: 2,
    art: 'independence-cold', skills: ['independenceBomb', 'airScout5cd3', 'fragileHull']
  };

  SHIP_CLASSES.saipanCold = {
    key: 'saipanCold', name: '塞班级', hull: 'CVL-48', era: 'cold', nation: 'us',
    category: 'carrier', rarity: 2, move: 4, moveCost: 2, len: 4, width: 1, hp: 5, damage: 0,
    art: 'saipan-cold', skills: ['yorktownBomb', 'airScout', 'jetPatrol']
  };
  SHIP_CLASSES.majestic = {
    key: 'majestic', name: '尊严级', hull: 'R77', era: 'cold', nation: 'gb',
    category: 'carrier', rarity: 3, move: 3, moveCost: 2, len: 4, width: 1, hp: 5, damage: 0,
    art: 'majestic', skills: ['ryuhoBomb', 'airScoutRadar', 'gannet', 'hunterCoordination']
  };
  SHIP_CLASSES.centaur = {
    key: 'centaur', name: '半人马级', hull: 'R06', era: 'cold', nation: 'gb',
    category: 'carrier', rarity: 3, move: 3, moveCost: 3, len: 4, width: 2, hp: 6, damage: 0,
    art: 'centaur', skills: ['hiryuBomb', 'airScoutCentaur', 'airGuidance']
  };

  SHIP_CLASSES.implacable = {
    key: 'implacable', name: '怨仇级', hull: 'R86', era: 'cold', nation: 'gb',
    category: 'carrier', rarity: 3, move: 4, moveCost: 3, len: 5, width: 2, hp: 8, damage: 0,
    art: 'implacable', skills: ['hiryuBomb', 'airScout', 'aerialPhoto', 'reinforcedDeck', 'denseAA']
  };
  SHIP_CLASSES.essex27 = {
    key: 'essex27', name: '埃塞克斯级（SCB-27改装型）', hull: 'CV-9', era: 'cold', nation: 'us',
    category: 'carrier', rarity: 4, move: 3, moveCost: 3, len: 5, width: 2, hp: 8, damage: 0,
    art: 'essex27', skills: ['essexJetBomb', 'airScoutRadar', 'airRockets', 'airReadiness']
  };
  SHIP_CLASSES.audacious = {
    key: 'audacious', name: '大胆级', hull: 'R05', era: 'cold', nation: 'gb',
    category: 'carrier', rarity: 4, move: 3, moveCost: 3, len: 5, width: 2, hp: 8, damage: 0,
    art: 'audacious', skills: ['britishJetBomb', 'airScoutWarning', 'fleetPatrol', 'earlyWarning', 'armoredDeck']
  };

  SHIP_CLASSES.midway = {
    key: 'midway', name: '中途岛级', hull: 'CV-41', era: 'cold', nation: 'us',
    category: 'carrier', rarity: 4, move: 3, moveCost: 3, len: 6, width: 2, hp: 10, damage: 0,
    art: 'midway', skills: ['midwayBomb', 'airScoutJet', 'aerialPhoto', 'heavyAirBomb', 'armoredDeck']
  };

  SHIP_CLASSES.essex125 = {
    key: 'essex125', name: '埃塞克斯级（SCB-125斜角甲板型）', hull: 'CV-9', era: 'cold', nation: 'us',
    category: 'carrier', rarity: 5, move: 3, moveCost: 3, len: 5, width: 2, hp: 8, damage: 0,
    art: 'essex125', skills: ['essexJetBomb', 'airScoutJet', 'airRockets', 'angledDeck', 'deckScheduling']
  };
  SHIP_CLASSES.forrestal = {
    key: 'forrestal', name: '福莱斯特级', hull: 'CV-59', era: 'cold', nation: 'us',
    category: 'carrier', rarity: 5, move: 4, moveCost: 3, len: 7, width: 2, hp: 11, damage: 0,
    art: 'forrestal', skills: ['forrestalBomb', 'airScoutJet', 'airScoutWarning', 'steamCatapults', 'waveStrike', 'fleetFighters']
  };

  SHIP_CLASSES.newYork = {
    key: 'newYork', name: '纽约级', hull: 'BB-34', era: 'cold', nation: 'us',
    category: 'battleship', rarity: 3, move: 2, moveCost: 2, len: 4, width: 1, hp: 6, damage: null,
    art: 'new-york', secondaryShells: 3,
    skills: ['newYorkGun', 'airScout2cd3', 'secondaryBattery', 'stationarySpotting']
  };
  SHIP_CLASSES.pennsylvania = {
    key: 'pennsylvania', name: '宾夕法尼亚级', hull: 'BB-38', era: 'cold', nation: 'us',
    category: 'battleship', rarity: 3, move: 2, moveCost: 2, len: 4, width: 1, hp: 7, damage: null,
    art: 'pennsylvania', secondaryShells: 4,
    skills: ['pennsylvaniaGun', 'airScout2cd3', 'secondaryBattery', 'damageRepair', 'shortRangeBarrage']
  };
  SHIP_CLASSES.kinggeorgevCold = {
    key: 'kinggeorgevCold', name: '英王乔治五世级', hull: '英王乔治五世', era: 'cold', nation: 'gb',
    category: 'battleship', rarity: 4, move: 3, moveCost: 3, len: 5, width: 1, hp: 7, damage: null,
    art: 'kinggeorgev-cold', secondaryShells: 4, radarCells: 8, radarEvery: RADAR_INTERVAL,
    skills: ['kinggeorgevGun', 'secondaryBattery', 'surfaceRadar', 'calibratedRadar', 'underwaterCompartments']
  };
  SHIP_CLASSES.didoCold = {
    key:'didoCold', name:'迪多级', hull:'迪多', era:'cold', nation:'gb', category:'cruiser',
    rarity:1, move:4, moveCost:2, len:3, width:1, hp:3, damage:null, art:'dido-cold',
    skills:['didoColdGun','localBarrage']
  };
  SHIP_CLASSES.arethusa = {
    key:'arethusa', name:'林仙级', hull:'林仙', era:'cold', nation:'gb', category:'cruiser',
    rarity:1, move:4, moveCost:2, len:3, width:1, hp:3, damage:null, art:'arethusa',
    skills:['arethusaGun','visualSearch']
  };
  SHIP_CLASSES.laGalissonniere = {
    key:'laGalissonniere', name:'拉加利索尼埃级', hull:'拉加利索尼埃', era:'cold', nation:'fr', category:'cruiser',
    rarity:1, move:3, moveCost:2, len:3, width:1, hp:4, damage:null, art:'la-galissonniere',
    torpedoSelfDestructAt:7, torpedoRange:14, skills:['laGalissonniereGun','lightCruiserTorpedo']
  };
  SHIP_CLASSES.atlanta = {
    key:'atlanta', name:'亚特兰大级', hull:'CL-51', era:'cold', nation:'us', category:'cruiser',
    rarity:2, move:4, moveCost:2, len:4, width:1, hp:4, damage:null, art:'atlanta',
    torpedoSelfDestructAt:7, torpedoRange:14, skills:['atlantaGun','lightCruiserTorpedo','localBarrage','shortRangeBarrage']
  };
  SHIP_CLASSES.fiji = {
    key:'fiji', name:'斐济级', hull:'斐济', era:'cold', nation:'gb', category:'cruiser',
    rarity:2, move:4, moveCost:2, len:4, width:1, hp:4, damage:null, art:'fiji',
    torpedoSelfDestructAt:8, torpedoRange:18, skills:['fijiGun','didoTorpedo','smokeCover']
  };

  SHIP_CLASSES.town = {
    key:'town', name:'城级', hull:'南安普敦', era:'cold', nation:'gb', category:'cruiser',
    rarity:2, move:4, moveCost:2, len:4, width:1, hp:5, damage:null, art:'town',
    skills:['townGun','airScout2cd3','pursuitFire']
  };
  SHIP_CLASSES.kirov = {
    key:'kirov', name:'基洛夫级（26型）', hull:'基洛夫', era:'cold', nation:'su', category:'cruiser',
    rarity:2, move:4, moveCost:2, len:4, width:1, hp:4, damage:null, art:'kirov',
    torpedoSelfDestructAt:8, torpedoRange:18, skills:['kirovGun','kirovTorpedo','shortMoveFire']
  };
  SHIP_CLASSES.leander = {
    key:'leander', name:'利安得级', hull:'利安得', era:'cold', nation:'gb', category:'cruiser',
    rarity:2, move:4, moveCost:2, len:4, width:1, hp:4, damage:null, art:'leander',
    skills:['leanderGun','airScout1cd3','smokeEscape']
  };
  SHIP_CLASSES.clevelandCold = {
    key:'clevelandCold', name:'克利夫兰级', hull:'CL-55', era:'cold', nation:'us', category:'cruiser',
    rarity:3, move:4, moveCost:2, len:4, width:1, hp:5, damage:null, art:'cleveland-cold',
    radarCells:8, radarEvery:RADAR_INTERVAL, skills:['clevelandGun','surfaceRadar','calibratedRadar','vtAntiAir']
  };
  SHIP_CLASSES.oregonCity = {
    key:'oregonCity', name:'俄勒冈城级', hull:'CA-122', era:'cold', nation:'us', category:'cruiser',
    rarity:3, move:4, moveCost:2, len:4, width:1, hp:5, damage:null, art:'oregon-city',
    skills:['oregonCityGun','directionalSearch','salvoGuide','shortRangeBarrage']
  };

  SHIP_CLASSES.juneau = {
    key:'juneau', name:'朱诺级', hull:'CL-119', era:'cold', nation:'us', category:'cruiser',
    rarity:3, move:4, moveCost:2, len:4, width:1, hp:4, damage:null, art:'atlanta',
    skills:['juneauGun','assignedEscort','denseAA']
  };
  SHIP_CLASSES.chapayev = {
    key:'chapayev', name:'恰巴耶夫级', hull:'恰巴耶夫', era:'cold', nation:'su', category:'cruiser',
    rarity:3, move:4, moveCost:2, len:4, width:1, hp:5, damage:null, art:'chapayev',
    torpedoSelfDestructAt:8, torpedoRange:16,
    skills:['chapayevGun','directionalSearch','pursuitFire','chapayevTorpedo']
  };
  SHIP_CLASSES.stLouis = {
    key:'stLouis', name:'圣路易斯级', hull:'CL-49', era:'cold', nation:'us', category:'cruiser',
    rarity:3, move:4, moveCost:2, len:4, width:1, hp:5, damage:null, art:'brooklyn',
    skills:['stLouisGun','shortRangeBarrage','splitSalvo']
  };
  SHIP_CLASSES.kyndaEarly = {
    key:'kyndaEarly',name:'58型肯达级',hull:'格罗兹尼',nation:'su',era:'cold',category:'cruiser',
    rarity:5, width:1,len:4,hp:5,move:4,moveCost:2,damage:null,art:'kynda-early',
    radarCells:10,radarEvery:RADAR_INTERVAL,
    skills:['p35Salvo','kyndaGun','surfaceRadar','m1Volna','operatorGuidance']
  };
  SHIP_CLASSES.deGrasse = {
    key:'deGrasse', name:'德格拉斯级', hull:'德格拉斯', era:'cold', nation:'fr', category:'cruiser',
    rarity:3, move:4, moveCost:2, len:4, width:1, hp:5, damage:null, art:'de-grasse',
    radarCells:8, radarEvery:RADAR_INTERVAL,
    skills:['deGrasseGun','surfaceRadar','vtAntiAir','sustainedBarrage']
  };
  SHIP_CLASSES.southDakotaCold = {
    key: 'southDakotaCold', name: '南达科他级', hull: 'BB-57', era: 'cold', nation: 'us',
    category: 'battleship', rarity: 4, move: 3, moveCost: 3, len: 5, width: 2, hp: 8, damage: null,
    art: 'northcarolina-cold', secondaryShells: 4,
    skills: ['northcarolinaGun', 'secondaryBattery', 'heavyArmor', 'parallelCover']
  };
  SHIP_CLASSES.richelieuCold = {
    ...SHIP_CLASSES.richelieu, key: 'richelieuCold', era: 'cold', art: 'richelieu-cold',
    skills: ['richelieuGun', 'secondaryBattery', 'surfaceRadar', 'forwardBattery', 'denseAA']
  };
  SHIP_CLASSES.vanguardCold = {
    ...SHIP_CLASSES.vanguard, key: 'vanguardCold', era: 'cold', art: 'vanguard-cold', rarity: 5,
    skills: ['vanguardGun', 'secondaryBattery', 'surfaceRadar', 'firstSalvoGuide', 'continuousSweep', 'denseAA']
  };
  SHIP_CLASSES.iowaCold = {
    ...SHIP_CLASSES.iowa, key: 'iowaCold', era: 'cold', art: 'iowa-cold', moveCost: 3,
    skills: ['iowaGun', 'secondaryBattery', 'surfaceRadar', 'heavyArmor', 'shortMoveFire', 'fireDirector', 'denseAA']
  };
  SHIP_CLASSES.northcarolinaCold = {
    ...SHIP_CLASSES.northcarolina, key: 'northcarolinaCold', era: 'cold', art: 'northcarolina-cold', moveCost: 3,
    skills: ['northcarolinaGun', 'secondaryBattery', 'surfaceRadar', 'firstSalvoGuide', 'localBarrage']
  };

  // 功勋号：引用一个型号，名字和技能是它自己的。
  // 想给某艘船单独改 hp / damage / 贴图，直接在这条上写 hp / damage / art。
  const SHIPS = {
    cavalla: {
      key: 'cavalla', name: 'SS-244 卡瓦拉号', classKey: 'gato', rarity: 1, skills: ['torpedo', 'carrierHunter'],
      branches: {
        normal: '普通齐射：从潜艇位置向目标点扇形发射 3 枚鱼雷，射程 7–10 格；每枚 3 伤。',
        advanced: '进阶齐射：从潜艇位置向目标点扇形发射 3 枚鱼雷，射程 7–10 格；每枚 3 伤。',
      },
    },
    harder: {
      key: 'harder', name: 'SS-257 哈德号', classKey: 'gato', rarity: 2, skills: ['torpedo', 'destroyerHunter'],
      branches: {
        normal: '普通齐射：从潜艇位置向目标点扇形发射 3 枚鱼雷，射程 7–10 格；每枚 3 伤。',
        advanced: '哈德号进阶齐射：从潜艇位置向目标点扇形发射 3 枚鱼雷，射程 7–10 格；每枚 3 伤。',
      },
    },
    archerfish: { key: 'archerfish', name: 'SS-311 射水鱼号', classKey: 'balao', rarity: 4, skills: ['singleTorpedo', 'dive', 'trueAim'] },
    fletcher: { key: 'fletcher', name: 'DD-445 弗莱彻号', classKey: 'fletcher', rarity: 3, honored: true, skills: ['evadeGun'] },
    johnston: { key: 'johnston', name: 'DD-557 约翰斯顿号', classKey: 'fletcher', rarity: 4, skills: ['johnston'] },
    yorktown: { key: 'yorktown', name: 'CV-5 约克城号', classKey: 'yorktown', rarity: 3, honored: true, skills: ['rapidRepair'] },
    enterprise: { key: 'enterprise', name: 'CV-6 企业号', classKey: 'yorktown', rarity: 5, honored: true, art: 'yorktown', skills: ['veteranDamageControl', 'luckyE', 'grayGhost'] },
    hornet: { key: 'hornet', name: 'CV-8 大黄蜂号', classKey: 'yorktown', rarity: 4, honored: true, art: 'yorktown', skills: ['doolittleRaid', 'refuseToSink'] },
    essex: { key: 'essex', name: 'CV-9 埃塞克斯号', classKey: 'essex', rarity: 5, honored: true, skills: ['essexBomb', 'essexTorpedoBomber', 'airScout', 'battleStar'] },
    hornet12: { key: 'hornet12', name: 'CV-12 大黄蜂号', classKey: 'essex', rarity: 4, honored: true, art: 'essex', skills: ['airPatrol'] },
    baltimore: { key: 'baltimore', name: 'CA-68 巴尔的摩号', classKey: 'baltimore', rarity: 3, honored: true, skills: ['steadySupport'] },
    boston: { key: 'boston', name: 'CA-69 波士顿号', classKey: 'baltimore', rarity: 5, honored: true, skills: ['homeBombard'] },
    omaha: { key: 'omaha', name: 'CL-4 奥马哈号', classKey: 'omaha', rarity: 1, honored: true, skills: ['supplyBlockade'] },
    cleveland: { key: 'cleveland', name: 'CL-55 克利夫兰号', classKey: 'cleveland', rarity: 4, honored: true, skills: ['clevelandGun', 'vtAntiAir', 'radarCounter'] },
    columbia: { key: 'columbia', name: 'CL-56 哥伦比亚号', classKey: 'cleveland', rarity: 5, honored: true, skills: ['clevelandGun', 'columbiaTorpedo', 'vtAntiAir', 'woundedCharge'] },
    colorado: { key: 'colorado', name: 'BB-45 科罗拉多号', classKey: 'colorado', rarity: 4, honored: true, skills: ['fixedBattery'] },
    maryland: { key: 'maryland', name: 'BB-46 马里兰号', classKey: 'colorado', rarity: 4, honored: true, art: 'colorado', skills: ['fightMary'] },
    iowa: { key: 'iowa', name: 'BB-61 衣阿华号', classKey: 'iowa', rarity: 4, honored: true, skills: ['iowaGun', 'airScout6', 'heavyArmor', 'calibratedRadar', 'surfaceRadar', 'cooperative', 'debut'] },
    missouri: { key: 'missouri', name: 'BB-63 密苏里号', classKey: 'iowa', rarity: 5, honored: true, art: 'iowa', skills: ['iowaGun', 'airScout6', 'heavyArmor', 'calibratedRadar', 'surfaceRadar', 'surrender', 'finalDeclaration'] },
    longisland: { key: 'longisland', name: 'CVE-1 长岛号', classKey: 'longisland', rarity: 1, honored: true, art: 'longisland' },
    casablanca: { key: 'casablanca', name: 'CVE-55 卡萨布兰卡号', classKey: 'casablanca', rarity: 1, honored: true, art: 'casablanca' },
    taiyo: { key: 'taiyo', name: '大鹰号', classKey: 'taiyo', rarity: 2, honored: true, art: 'taiyo', skills: ['scoutRefill'] },
    shokaku: { key: 'shokaku', name: '翔鹤号', classKey: 'shokaku', rarity: 4, honored: true, skills: ['lexingtonFire'] },
    zuikaku: { key: 'zuikaku', name: '瑞鹤号', classKey: 'shokaku', rarity: 4, honored: true, skills: ['luckyShip', 'lastCrane'] },
    chuyo: { key: 'chuyo', name: '冲鹰号', classKey: 'taiyo', rarity: 2, honored: true, art: 'taiyo', skills: ['firstBlood'] },
    illustrious: { key: 'illustrious', name: '光辉号', classKey: 'illustrious', rarity: 4, honored: true, skills: ['taranto', 'unsinkable', 'swordfish'] },
    victorious: { key: 'victorious', name: '胜利号', classKey: 'illustrious', rarity: 3, honored: true, skills: ['bismarckThunder'] },
    formidable: { key: 'formidable', name: '可畏号', classKey: 'illustrious', rarity: 4, honored: true, skills: ['fullRepair', 'fearlessImpact'] },
    indomitable: { key: 'indomitable', name: '不倦号', classKey: 'illustrious', rarity: 3, honored: true, skills: ['convoyEscort'] },
    arkroyal: { key: 'arkroyal', name: '皇家方舟号', classKey: 'arkroyal', rarity: 4, honored: true, skills: ['rudderHit', 'anchorageHunter'] },
    soryu: { key: 'soryu', name: '苍龙号', classKey: 'soryu', rarity: 4, honored: true, skills: ['pearlHarbor', 'carrierLegend'] },
    sable: { key: 'sable', name: '塞班号', classKey: 'sable', rarity: 2, honored: true, skills: ['lateArrival'] },
    ryuho: { key: 'ryuho', name: '龙凤号', classKey: 'ryuho', rarity: 3, honored: true, skills: ['survival'] },
    shoho: { key: 'shoho', name: '祥凤号', classKey: 'shoho', rarity: 3, honored: true, skills: ['tigerEnd'] },
    zuiho: { key: 'zuiho', name: '瑞凤号', classKey: 'shoho', rarity: 1, honored: true, skills: ['decoy'] },
    northcarolina: { key: 'northcarolina', name: 'BB-55 北卡罗来纳号', classKey: 'northcarolina', rarity: 5, honored: true, skills: ['aaNet', 'fakeDamage'] },
    washington: { key: 'washington', name: 'BB-56 华盛顿号', classKey: 'northcarolina', rarity: 4, honored: true, skills: ['behead'] },
    belleauwood: { key: 'belleauwood', name: 'CVL-24 贝劳伍德号', classKey: 'independence', rarity: 3, honored: true, skills: ['independenceBomb', 'fragileHull', 'weakPointStrike'] },
    cabot: { key: 'cabot', name: 'CVL-28 卡伯特号', classKey: 'independence', rarity: 5, honored: true, skills: ['independenceBomb', 'fragileHull', 'cabotPatrol'] },
  };

  const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.slice(0,SIZE);
  const DRAFT_SIZE = 7;

  /* ---------------- 肉鸽对战（临时独立模式）配置 ----------------
   * 肉鸽对战暂时和「对战模式」并存，用来单独测流程；数值/节奏类参数都集中放这里，
   * 以后想调开局编成、星级上限、抽卡节奏，只改这个对象，不用动流程代码。
   * weights 按 1–5 星排列，lowCopies 为每份一星卡的张数，shipStages 限定补船和换船的星级。
   */
  const ROGUE = {
    // 配置版本：改动开局配置时 +1，方便排查/以后做联机时的版本校验
    rev: 'rogue-7',
    // 开局舰队：按 slots 顺序逐个类别抽。这里 = 两驱一巡。
    startFleet: {
      slots: ['destroyer', 'destroyer', 'cruiser'],
      maxRarity: 3, // 星级上限（含）；按 SHIP_CLASSES 的型号星级过滤
      // 只从 SHIP_CLASSES（基础型号）里抽，功勋号 SHIPS 不在池内 —— 即「不抽功勋舰」。
    },
    // 局内抽卡节奏：到「自己的第 ownTurn 回合」开始时发一次抽卡，options 选 picks。
    // 按回合升序排列。某星级的可选卡耗尽后，按剩余权重重新分配。
    shipStages: [
      { from: 1, min: 1, max: 3 },
      { from: 6, min: 1, max: 4 },
      { from: 11, min: 2, max: 5 },
      { from: 16, min: 3, max: 5 },
    ],
    draft: {
      fleetCategories: ['舰船升级', '补船'],
      rarityCaps: { 4: 2, 5: 1 }, // 每轮候选上限，普通与专场共用
      rounds: [
        { ownTurn: 4, fleetOnly: true, weights: [55, 30, 14, 1, 0], options: 5, picks: 2 },
        { ownTurn: 7, weights: [68, 25, 5, 2, 0], lowCopies: 1, options: 5, picks: 2 },
        { ownTurn: 10, weights: [48, 30, 17, 5, 0], lowCopies: 1, options: 5, picks: 2 },
        { ownTurn: 13, fleetOnly: true, weights: [38, 30, 21, 9, 2], options: 5, picks: 2 },
        { ownTurn: 16, weights: [26, 24, 21, 17, 12], lowCopies: 2, options: 5, picks: 2 },
        { ownTurn: 19, weights: [26, 24, 21, 17, 12], lowCopies: 2, options: 5, picks: 2 },
        { ownTurn: 22, fleetOnly: true, weights: [24, 23, 25, 21, 7], options: 5, picks: 2 },
        { ownTurn: 25, weights: [22, 21, 20, 19, 18], lowCopies: 3, options: 5, picks: 2 },
      ],
    },
    // 卡牌定义（名称/说明/参数）。对象 key 就是卡牌类型 id。
    cards: {
      damageControl: { rarity: 1, category: '一次性支援卡', name: '应急损管', icon: '✚', heal: 2, desc: '选择己方未沉舰船，恢复 2 HP。' },
      speed: { rarity: 1, category: '一次性支援卡', name: '全速前进', icon: '»', instant: true, desc: '本回合额外获得 2 行动点，可超过 6，优先消耗。' },
      recon: { rarity: 1, category: '一次性支援卡', name: '抵近侦察', icon: '◎', desc: '选择敌方一格，侦察周围 3×3，至下个己方回合结束。' },
      airWarning: { rarity: 5, category: '一次性支援卡', name: '空中预警支援', icon: '◎', sensor:'support', size:7, rounds:3,
        desc:'指定敌方 7×7 海域，连续 3 回合显示区内水面舰的完整舰体和型号，不显示血量。每张使用一次。' },
      barrage: { rarity: 1, category: '增益卡', name: '弹幕覆盖', icon: '✹', instant: true, desc: '本回合下一次舰炮齐射额外发射 2 发。' },
      sonar: { rarity: 1, category: '一次性支援卡', name: '声呐脉冲', icon: '◉', instant: true, desc: '随机侦察敌方 6 格，至下个己方回合结束。' },
      calibration: { rarity: 2, category: '增益卡', name: '炮术校正', icon: '⊕', instant: true, desc: '本回合和下个己方回合内，下一次舰炮射程 +1 档，散布 −1，最低 0。' },
      repair: { rarity: 2, category: '一次性支援卡', name: '快速维修', icon: '✚', heal: 4, desc: '选择己方未沉舰船，恢复 4 HP。' },
      privilege: { rarity: 4, category: '一次性支援卡', name: '舰长特权', icon: '⚑', instant: true, desc: '补 1 技能点，用过技能的舰船可再次使用可用技能。保留移动限制、冷却和剩余次数。' },
      capital: { rarity: 4, category: '补船', name: '主力舰增援', icon: '⚓', pool: ['battleship', 'carrier'], desc: '随机获得一艘战列舰或航母（星级随回合变化），放到己方海域。' },
      refresh: { rarity: 1, category: '舰船升级', name: '舰船刷新', icon: '↻', refresh: true,
        desc: '按当前回合的星级范围重抽同类舰船，可出功勋舰，也可能降星。' },
      refresh2: { rarity: 4, category: '舰船升级', name: '舰船刷新2', icon: '↻', refresh: true, uniform: true, range: [1, 5],
        desc: '重抽同类舰船，1–5 星等概率，不受回合限制，可出功勋舰。' },
      upgrade2: { rarity: 4, category: '舰船升级', name: '舰船升级2', icon: '▲', strict: true,
        desc: '在当前星级范围内，先抽取同舰种且星级更高的基础型号，再按正常概率抽取该型号的功勋舰，功勋星级不限。' },
      upgrade3: { rarity: 5, category: '舰船升级', name: '舰船升级3', icon: '▲', range: [5, 5], guaranteedHonor: true,
        desc: '抽取同舰种的 5 星基础型号，必出该型号的功勋舰，功勋星级不限。若该型号无可用功勋舰，则获得基础舰。' },
      reinforce2: { rarity: 3, category: '补船', name: '舰船支援2', icon: '＋', pool: ['cruiser'],
        desc: '随机获得一艘巡洋舰，星级随回合变化，放到己方海域。' },
      reinforce3: { rarity: 4, category: '补船', name: '舰船支援3', icon: '＋', pool: SHIP_CATEGORIES.map(c => c.key),
        desc: '随机获得一艘舰船，星级随回合变化。潜艇自动部署到敌方海域。' },
      reinforce4: { rarity: 5, category: '补船', name: '舰船支援4', icon: '＋', pool: SHIP_CATEGORIES.map(c => c.key), choose: true, once: true,
        desc: '自选舰种，星级随回合变化。潜艇自动部署到敌方海域。每局限抽一次。' },
      capital2: { rarity: 5, category: '补船', name: '主力舰增援2', icon: '⚓', pool: ['battleship', 'carrier'], choose: true, once: true,
        desc: '自选战列舰或航母，星级随回合变化，放到己方海域。每局限抽一次。' },
      capital3: { rarity: 5, category: '补船', name: '主力舰增援3', icon: '⚓', pool: ['battleship', 'carrier'], choose: true, once: true, range: [4, 5], from: 20,
        desc: '第 20 回合起可用。自选战列舰或航母，按概率抽取 4 或 5 星，放到己方海域。每局限抽一次。' },
      assault: { once: true, rarity: 5, category: '一次性支援卡', name: '全舰突击', icon: '⚡', instant: true, desc: '全舰清除已行动标记，行动点补至 6，补 1 技能点并清除已用技能标记。每局限一张。' },
      landAir: {
        rarity: 3, category: '一次性支援卡', name: '路基飞机支援', icon: '✈',
        desc: '场外起飞 3 架飞机轰炸一个格子（可打未侦察海域）；每枚 2–3 伤，散布 0–1 格。',
      },
      upgrade: {
        rarity: 3, category: '舰船升级', name: '舰船升级', icon: '▲',
        desc: '选择己方一艘在场舰船：按正常概率抽一艘同类型、型号星级不低于它的舰船替换它（功勋星级不限）。',
      },
      reinforce: {
        rarity: 2, category: '补船', name: '舰船支援', icon: '＋',
        desc: '随机获得一艘巡洋舰或驱逐舰，星级随回合变化，放到己方海域。',
        pool: ['cruiser', 'destroyer'], // 增援卡可抽的类别
      },
    },
    // 普通抽船概率（卡牌与常规抽船共用）：1–5 星百分比；单槽出功勋号的概率
    gacha: { rarity: [30, 25, 20, 15, 10], honoredChance: 0.4 },
  };
  let rogueUnitSeq = 0;

  /** 肉鸽开局候选：某类别、星级不超过上限的「基础型号」classKey 列表（不含功勋号）。 */
  function rogueStartPool(category, cfg) {
    const conf = cfg || ROGUE.startFleet;
    const maxRarity = Math.max(1, Number(conf.maxRarity) || 5);
    const out = [];
    Object.keys(SHIP_CLASSES).forEach(function (classKey) {
      const cls = SHIP_CLASSES[classKey];
      if (!cls || cls.category !== category || (cls.era || 'ww2') !== 'ww2') return;
      if ((Number(cls.rarity) || 1) > maxRarity) return;
      out.push(classKey);
    });
    return out;
  }

  /** 按 ROGUE.startFleet 抽一支肉鸽初始舰队（基础型号；同型号允许重复，但实例 key 唯一）。 */
  function drawRogueStartFleet() {
    const conf = ROGUE.startFleet;
    const out = [];
    (conf.slots || []).forEach(function (category) {
      const pool = rogueStartPool(category, conf);
      if (!pool.length) return;
      const classKey = pool[Math.floor(Math.random() * pool.length)];
      rogueUnitSeq++;
      out.push(baseFleetDef(classKey, rogueUnitSeq));
    });
    return out;
  }

  /* ---------------- 肉鸽卡牌：按普通概率抽船 ---------------- */

  /** 普通抽船的星级（1–5）：概率取自 ROGUE.gacha.rarity（百分比）。 */
  function rollGachaRarity() {
    const w = (ROGUE.gacha && ROGUE.gacha.rarity) || [30, 25, 20, 15, 10];
    let roll = Math.random() * 100;
    for (let i = 0; i < w.length; i++) {
      roll -= Math.max(0, Number(w[i]) || 0);
      if (roll < 0) return i + 1;
    }
    return w.length;
  }

  /** 按星级抽一个（与普通抽船原逻辑一致：先取同星，没有就取最近的星级）。 */
  function pickGachaRarity(items, tier) {
    const list = items || [];
    const exact = list.filter(function (d) { return d.rarity === tier; });
    if (exact.length) return exact[Math.floor(Math.random() * exact.length)];
    const sorted = list.slice().sort(function (a, b) {
      return Math.abs(a.rarity - tier) - Math.abs(b.rarity - tier);
    });
    const nearest = sorted.length ? Math.abs(sorted[0].rarity - tier) : 99;
    const pool = sorted.filter(function (d) { return Math.abs(d.rarity - tier) === nearest; });
    return pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
  }

  function gachaHonoredChance() {
    const c = Number(ROGUE.gacha && ROGUE.gacha.honoredChance);
    return Number.isFinite(c) ? Math.max(0, Math.min(1, c)) : 0.4;
  }

  /** 某类别、星级 ≥ minRarity 的功勋号定义（去掉 excludeKeys 里的重复 key）。 */
  function rogueNamedPool(category, minRarity, excludeKeys, tagFilter) {
    const out = [];
    const skip = excludeKeys || [];
    Object.keys(SHIPS).forEach(function (key) {
      const d = fleetDef(key);
      if (!d || d.category !== category) return;
      if (d.rarity < minRarity) return;
      if (skip.indexOf(d.key) >= 0) return;
      if (!matchesShipTags(d, tagFilter)) return;
      out.push(d);
    });
    return out;
  }

  /** 某类别、星级 ≥ minRarity 的基础型号候选（rarity 取型号星级）。 */
  function rogueBasePool(category, minRarity, tagFilter) {
    const out = [];
    Object.keys(SHIP_CLASSES).forEach(function (classKey) {
      const cls = SHIP_CLASSES[classKey];
      if (!cls || cls.category !== category || (cls.era || 'ww2') !== 'ww2') return;
      if ((Number(cls.rarity) || 1) < minRarity) return;
      if (!matchesShipTags(cls, tagFilter)) return;
      out.push(baseFleetDef(classKey, 0));
    });
    return out;
  }

  /** 基础型号落成新的唯一实例；功勋号直接复制一份定义。 */
  function rogueInstantiate(picked, skip = []) {
    if (!picked) return null;
    if (picked.base) {
      // 重连后序号可能重新开始，不能复用有历史伤害的舰船标识。
      let ship;
      do { ship = baseFleetDef(picked.classKey, ++rogueUnitSeq); } while (skip.includes(ship.key));
      return ship;
    }
    return picked;
  }

  function rogueShipRange(type, stage, current) {
    const rule = ROGUE.cards[type];
    let min = rule.range?.[0] || stage?.min || 1;
    const max = rule.range?.[1] || stage?.max || 5;
    if (current && !rule.refresh) {
      const rarity = SHIP_CLASSES[current.classKey].rarity;
      min = Math.max(min, rarity + (rule.strict ? 1 : 0));
    }
    return { min, max };
  }

  // 所有肉鸽抽船都先抽基础型号，再独立抽该型号的功勋舰。
  function drawRogueShip(category, excludeKeys, stage, type, current) {
    const rule = ROGUE.cards[type];
    const { min, max } = rogueShipRange(type, stage, current);
    const skip = (excludeKeys || []).concat(current ? [current.key] : []);
    const bases = rogueBasePool(category, min).filter(d => d.rarity <= max &&
      (rule.refresh || !current?.base || d.classKey !== current.classKey));
    const tiers = ROGUE.gacha.rarity.map((weight, i) => ({
      weight: rule.uniform ? 1 : weight,
      bases: bases.filter(d => d.rarity === i + 1)
    })).filter(t => t.weight && t.bases.length);
    if (!tiers.length) return null;
    let roll = Math.random() * tiers.reduce((n, t) => n + t.weight, 0);
    const tier = tiers.find(t => (roll -= t.weight) < 0) || tiers[tiers.length - 1];
    const model = tier.bases[Math.floor(Math.random() * tier.bases.length)];
    if (rule.guaranteedHonor || Math.random() < gachaHonoredChance()) {
      const honors = rogueNamedPool(category, 1, skip).filter(d => d.classKey === model.classKey);
      if (honors.length) return rogueInstantiate(pickGachaRarity(honors, rollGachaRarity()));
    }
    return rogueInstantiate(model, skip);
  }

  function drawRogueUpgrade(current, excludeKeys, stage, type = 'upgrade') {
    if (!current || ROGUE.cards[type]?.category !== '舰船升级') return null;
    return drawRogueShip(current.category, excludeKeys, stage, type, current);
  }

  function drawRogueReinforce(excludeKeys, type = 'reinforce', stage, choice) {
    const rule = ROGUE.cards[type];
    const pool = rule?.pool;
    if (!pool?.length || (rule.choose && !pool.includes(choice))) return null;
    const category = rule.choose ? choice : pool[Math.floor(Math.random() * pool.length)];
    return drawRogueShip(category, excludeKeys, stage, type);
  }

  const SUBMARINE_CLASS_KEYS = Object.fromEntries(['submarine', ...Object.keys(SHIP_CLASSES).filter(k => SHIP_CLASSES[k].category === 'submarine')].map(k => [k, true]));

  function baseFleetDef(classKey, index) {
    const cls = SHIP_CLASSES[classKey];
    if (!cls) return null;
    const key = 'base:' + classKey + ':' + Math.max(0, Number(index) || 0);
    return {
      key: key,
      name: cls.name,
      classKey: cls.key,
      tags: cls.tags,
      className: cls.name,
      category: cls.category,
      // 移动力：一回合最多能走的曼哈顿格数（与潜艇移动同一套规则）
      move: Math.max(0, Number(cls.move) || 0),
      // 移动消耗的行动点：型号可单独设定（null = 按类别默认：驱逐/潜艇 1、巡洋 2、战列/航母 3）
      moveCost: Number.isFinite(Number(cls.moveCost)) ? Number(cls.moveCost) : null,
      nation: cls.nation || 'us',
      era: cls.era || 'ww2',
      modes: Array.isArray(cls.modes) ? cls.modes.slice() : ['casual', 'battle'],
      len: cls.len,
      width: Math.max(1, Number(cls.width) || 1),
      hp: cls.hp,
      damage: cls.damage,
      art: cls.art,
      // 鱼雷射程：型号可单独设定，功勋号可再覆盖；null 表示用默认值。
      torpedoRange: Number.isFinite(Number(cls.torpedoRange)) ? Number(cls.torpedoRange) : null,
      // 鱼雷从第几格起有自爆风险（与描述“射程 a–b”的 a 对应；null = 默认 7）
      torpedoSelfDestructAt: Number.isFinite(Number(cls.torpedoSelfDestructAt)) ? Number(cls.torpedoSelfDestructAt) : null,
      // 舰炮档位（1–4）/ 自定义格数：同上，null 表示用技能默认值。
      gunTier: Number.isFinite(Number(cls.gunTier)) ? Number(cls.gunTier) : null,
      gunRange: Number.isFinite(Number(cls.gunRange)) ? Number(cls.gunRange) : null,
      // 副炮每轮追加的发数；0 表示没有副炮。
      secondaryShells: Math.max(0, Number(cls.secondaryShells) || 0),
      // 对海搜索雷达开局点亮的格数；null 表示用默认值（15）。
      radarCells: Number.isFinite(Number(cls.radarCells)) ? Number(cls.radarCells) : null,
      // 对战模式：对海搜索雷达每隔几回合自动触发一次（0 = 只在开局触发一次）
      radarEvery: Number.isFinite(Number(cls.radarEvery)) ? Number(cls.radarEvery) : 0,
      // 神风特攻可用次数（按舰型）
      kamikazeUses: Math.max(0, Number(cls.kamikazeUses) || 0),
      rarity: Math.max(1, Math.min(5, Number(cls.rarity) || 1)),
      skill: (cls.skills && cls.skills[0]) || cls.key,
      skills: (cls.skills || []).slice(),
      branches: null,
      base: true,
    };
  }

  function fleetDef(key) {
    if (typeof key === 'string' && key.indexOf('base:') === 0) {
      const parts = key.split(':');
      return baseFleetDef(parts[1], parts[2]);
    }
    const meta = SHIPS[key];
    if (!meta) return null;
    const cls = SHIP_CLASSES[meta.classKey];
    if (!cls) return null;
    const num = function (v, fallback) {
      return Number.isFinite(Number(v)) ? Number(v) : fallback;
    };
    const classSkills = Array.isArray(cls.skills) ? cls.skills : [];
    const namedSkills = Array.isArray(meta.skills) ? meta.skills : [];
    const skills = [];
    classSkills.concat(namedSkills).forEach(function (k) {
      if (k === 'hiddenAim' && namedSkills.includes('trueAim')) return;
      if (skills.indexOf(k) < 0) skills.push(k);
    });
    if (skills.includes('aaNet') && skills.includes('denseBarrage')) skills.splice(skills.indexOf('denseBarrage'), 1);
    if (!skills.length) skills.push(meta.skill || key);
    return {
      key: key,
      name: meta.name || cls.name,
      classKey: cls.key,
      tags: meta.tags || buildShipTags(cls.key, skills),
      className: cls.name,
      category: cls.category,
      move: Math.max(0, num(meta.move, Number(cls.move) || 0)),
      moveCost: num(meta.moveCost, Number.isFinite(Number(cls.moveCost)) ? Number(cls.moveCost) : null),
      nation: meta.nation || cls.nation || 'us',
      era: meta.era || cls.era || 'ww2',
      modes: Array.isArray(meta.modes) ? meta.modes.slice() :
        (Array.isArray(cls.modes) ? cls.modes.slice() : ['casual', 'battle']),
      len: num(meta.len, cls.len),
      width: Math.max(1, num(meta.width, num(cls.width, 1))),
      hp: num(meta.hp, cls.hp),
      damage: num(meta.damage, cls.damage),
      art: meta.art || cls.art,
      // 功勋号优先用自己的鱼雷射程，其次型号，最后 null 走默认值。
      torpedoRange: num(meta.torpedoRange,
        Number.isFinite(Number(cls.torpedoRange)) ? Number(cls.torpedoRange) : null),
      torpedoSelfDestructAt: num(meta.torpedoSelfDestructAt,
        Number.isFinite(Number(cls.torpedoSelfDestructAt)) ? Number(cls.torpedoSelfDestructAt) : null),
      // 舰炮档位 / 自定义格数，覆盖顺序同上。
      gunTier: num(meta.gunTier,
        Number.isFinite(Number(cls.gunTier)) ? Number(cls.gunTier) : null),
      gunRange: num(meta.gunRange,
        Number.isFinite(Number(cls.gunRange)) ? Number(cls.gunRange) : null),
      // 副炮发数：功勋号可覆盖型号。
      secondaryShells: Math.max(0, num(meta.secondaryShells, Number(cls.secondaryShells) || 0)),
      // 对海搜索雷达格数：功勋号可覆盖型号。
      radarCells: num(meta.radarCells,
        Number.isFinite(Number(cls.radarCells)) ? Number(cls.radarCells) : null),
      radarEvery: Math.max(0, num(meta.radarEvery, Number(cls.radarEvery) || 0)),
      kamikazeUses: Math.max(0, num(meta.kamikazeUses, Number(cls.kamikazeUses) || 0)),
      skill: skills[0],
      skills: skills,
      rarity: Math.max(1, Math.min(5, Number(meta.rarity || cls.rarity) || 1)),
      honored: !!meta.honored,
      branches: meta.branches || null,
    };
  }

  // 技能：每艘功勋号一个，resolve 返回这一发要追加的伤害/侦察信息。
  function navalGun(shells, damageMin, damageMax, spread, gunTier, cooldown, caliber) {
    const damage = damageMin === damageMax ? damageMin : damageMin + '–' + damageMax;
    return {
      name: caliber ? caliber + '舰炮齐射' : '主炮齐射', uses: Infinity, gun: true,
      shells, damageMin, damageMax, spread, gunTier, cooldown,
      desc: shells + ' 发炮弹，每发 ' + damage + ' 伤，散布 0–' + spread + ' 格' +
        (cooldown > 0 ? '，冷却 ' + cooldown + ' 个自己的回合。' : '。'),
      resolve: function () { return { damage: damageMin === damageMax ? damageMin : damageMin + Math.floor(Math.random() * 2) }; }
    };
  }

  // 203mm 主炮共用基础伤害与档位，各舰保留自己的齐射规模、散布和装填速度。
  function gun356(shells, spread) {
    const gun = navalGun(shells, 2, 3, spread, 3, 2, '356mm');
    const rollDamage = () => Math.random() < 0.8 ? 2 : 3;
    return { ...gun, rollDamage, resolve: () => ({damage: rollDamage()}) };
  }

  function gun203(shells, spread, cooldown, twoDamagePercent = 50) {
    const gun = navalGun(shells, 1, 2, spread, 3, cooldown, '203mm');
    const oneDamageChance = (100 - twoDamagePercent) / 100;
    const rollDamage = () => Math.random() < oneDamageChance ? 1 : 2;
    return { ...gun, rollDamage, resolve: () => ({damage: rollDamage()}) };
  }

  function surfaceTorpedo(uses, angleError, oxygen = false, dudDenominator = oxygen ? 10 : 4, cooldown = 1) {
    return {
      name: oxygen ? '九三式氧气鱼雷' : '鱼雷', uses, angleError, torpedo: true, cooldown,
      dudChance: 1 / dudDenominator,
      desc: '先选交界边格，再选目标。命中首舰造成 3 伤，偏差 ±' + angleError + '°，哑弹率 ' + ('1/' + dudDenominator) + '，冷却 ' + cooldown + ' 个自己的回合。',
      resolve: function () { return { damage: 3 }; }
    };
  }

  function passiveSkill(name, desc) {
    return { name, desc, passive: true, resolve: function () { return {}; } };
  }

  function jetBomb(damage, planes = 3) {
    return {
      name: '喷气式舰载机轰炸', carrierBomb: true, jet: true, air: true, uses: Infinity,
      cooldown: 2, shells: planes, spread: 1, damageMin: damage, damageMax: damage,
      desc: '瞄准已发现目标。' + planes + ' 架各投 1 枚，散布 0–1 格，每枚 ' + damage + ' 伤。免疫传统防空炮的散布干扰，其击落率降至原来的 1/5。冷却 2 个己方回合。',
      resolve: () => ({damage})
    };
  }

  const SKILLS = {
    midwayBomb: {
      name: '舰载机轰炸', carrierBomb: true, air: true, uses: Infinity, cooldown: 3,
      shells: 4, spread: 1, damageMin: 3, damageMax: 3, resolve: () => ({damage: 3}),
      desc: '瞄准已发现目标。4 架各投 1 枚，散布 0–1 格，每枚 3 伤，冷却 3 个己方回合。'
    },
    heavyAirBomb: {
      name: '重型航空炸弹', carrierBomb: true, air: true, uses: Infinity, cooldown: 3,
      shells: 2, spread: 1, damageMin: 3, damageMax: 3, ignoreArmor: 1, resolve: () => ({damage: 3}),
      desc: '瞄准已发现目标。2 架各投 1 枚，散布 0–1 格，每枚 3 伤，忽略 1 点装甲减伤，冷却 3 个己方回合。'
    },
    angledDeck: passiveSkill('斜角飞行甲板', '侦察结算后至少 1 架存活时，本舰轰炸和火箭弹的剩余冷却各减少 1 个己方回合。'),
    deckScheduling: passiveSkill('甲板调度', '每局本舰前 2 次侦察不耗技能点，仍占用本舰本回合行动。即使全灭也消耗次数。'),
    steamCatapults: passiveSkill('四部蒸汽弹射器', '己方回合结束时，若本舰轰炸可用且本回合未轰炸，储备 1 架，最多 2 架。下次轰炸自动全部出动，冷却期间不储备。'),
    waveStrike: passiveSkill('多波次空袭', '出动至少 5 架时，可分攻两处已发现目标。首处 3 架，其余攻击第二处，也可集中攻击。'),
    fleetFighters: {
      name: '舰队战斗机', fighterType:'jet', uses: 2, cooldown: 0, reaction: true, interceptRate: 0.3,
      desc: '巡逻机自动拦截攻击机的击落率提高至 45%。另可主动拦截覆盖友舰的侦察机，每架击落率 30%，限 2 次。',
      resolve: () => ({})
    },
    forrestalBomb: jetBomb(3, 4),
    essexJetBomb: jetBomb(3),
    britishJetBomb: jetBomb(2),
    airScoutJet: {
      name:'喷气式侦察机', uses:Infinity, cooldown:2, planes:2, scout:true, jet:true, sensor:'snapshot', size:3, rounds:1,
      desc:'2 架各侦察 3×3，首架指定位置，另 1 架随机选点。仅拍摄一次，不跟踪移动，不提供持续制导。活塞机无法拦截，传统防空炮击落率降至 1/5。冷却 2 回合。',
      resolve: () => ({})
    },
    airScoutRadar: {
      name:'机载对海搜索雷达', uses:Infinity, cooldown:2, planes:1, scout:true, sensor:'radar', size:4, rounds:1, standoffDistance:3,
      desc:'在海域外 3 格搜索 4×4 区域，点击中央四格的左上格。每艘水面舰仅显示 1 个可瞄准的接触点，不识别舰种和型号。持续 1 回合，冷却 2 回合。',
      resolve: () => ({})
    },
    airScoutWarning: {
      name:'舰载预警机', uses:Infinity, cooldown:4, planes:1, scout:true, sensor:'warning', size:5, rounds:2, standoffDistance:3,
      desc:'在海域外 3 格持续搜索指定的 5×5 区域。显示水面舰位置和舰种，不识别型号和血量。持续 2 回合，冷却 4 回合。',
      resolve: () => ({})
    },
    airRockets: {
      name: '攻击机火箭弹', air: true, rockets: 3, shells: 2, spread: 1, damageMin: 1, damageMax: 1,
      uses: Infinity, cooldown: 2, resolve: () => ({damage: 1}),
      desc: '瞄准已发现目标。2 架各发射 3 枚，独立散布 0–1 格，每枚 1 伤。按架拦截，击落一架取消该架全部火箭。冷却 2 个己方回合。'
    },
    airReadiness: passiveSkill('航空整备', '单次轰炸或火箭弹攻击损失至少 2 架时，本次技能冷却减少 1 个己方回合。每次出击至多触发一次。'),
    reinforcedDeck: passiveSkill('加厚飞行甲板', '每枚命中的航空炸弹减伤 1，最低为 0。对火箭弹、鱼雷和炮弹无效。'),
    armoredDeck: passiveSkill('装甲飞行甲板', '每枚命中的航空炸弹减伤 0–1。对火箭弹、鱼雷和炮弹无效。'),
    earlyWarning: passiveSkill('空中预警', '选择防空时显示敌机覆盖的友舰名称。提前确认的侦察只提示来袭，不显示舰名或侦察位置。'),
    fleetPatrol: {
      name: '舰队制空', fighterType:'jet', uses: 4, cooldown: 0, reaction: true, interceptRate: 0.4,
      desc: '巡逻机自动拦截攻击机的击落率提高至 45%。另可主动拦截覆盖友舰的侦察机，每架击落率 40%，限 4 次。',
      resolve: () => ({})
    },
    carrier: {
      name: '空袭', desc: '命中 2 伤；打空侦察 3×3',
      resolve: function (ctx) {
        if (!ctx.hit) return { scan: scan3x3(ctx.ships, ctx.r, ctx.c) };
        return { damage: 2 };
      },
    },
    battleship: {
      name: '重炮', desc: '命中 3 伤',
      resolve: function (ctx) { return ctx.hit ? { damage: 3 } : {}; },
    },
    cruiser: {
      name: '雷达', desc: '命中 1 伤；报告行/列舰影',
      resolve: function (ctx) {
        const out = { radar: radarRowCol(ctx.ships, ctx.r, ctx.c) };
        if (ctx.hit) out.damage = 1;
        return out;
      },
    },
    submarine: {
      name: '伏击', desc: '满血目标 3 伤，否则 1',
      resolve: function (ctx) { return ctx.hit ? { damage: ctx.prior === 0 ? 3 : 1 } : {}; },
    },
    destroyer: {
      name: '深弹', desc: '受伤目标 3 伤，否则 1',
      resolve: function (ctx) { return ctx.hit ? { damage: ctx.prior > 0 ? 3 : 1 } : {}; },
    },
    cavalla: {
      name: '猎航母', desc: '对航母 3 伤，其他 1 伤',
      resolve: function (ctx) {
        if (!ctx.hit) return {};
        return { damage: ctx.target.classKey === 'carrier' ? 3 : 1 };
      },
    },
    harder: {
      name: '爆发', desc: '命中 3 伤',
      resolve: function (ctx) { return ctx.hit ? { damage: 3 } : {}; },
    },
    whitefish: {
      name: '重型鱼雷', desc: '命中 3 伤',
      resolve: function (ctx) { return ctx.hit ? { damage: 3 } : {}; },
    },
    fletcher: {
      name: '反潜', desc: '命中 2 伤；对潜艇 3 伤',
      resolve: function (ctx) {
        if (!ctx.hit) return {};
        return { damage: SUBMARINE_CLASS_KEYS[ctx.target.classKey] ? 3 : 2 };
      },
    },
    secondaryBattery: {
      name: '副炮射击',
      desc: '被动：主炮射击的目标若在副炮射程内，主炮齐射后额外追加数发炮弹，散布 0–3 格，每发 0–1 伤；次数无限',
      passive: true, gun: true, gunTier: 1, spread: 3, damageMin: 0, damageMax: 1,
      resolve: function () { return { damage: Math.random() < 0.5 ? 0 : 1 }; },
    },
    /* 武器误差统一口径（两类）：
     * 1) 单格打击：炮击/舰载机轰炸/杜立特空袭/副炮 —— 用“散布 0–N 格”，
     *    落点相对瞄准点最大偏移 N 格（切比雪夫距离，0 = 瞄准格本身）。
     * 2) 鱼雷线杀伤：弗莱彻鱼雷/潜艇单发/精准/齐射/鱼雷轰炸机 —— 用“落点误差/横向误差 ±N 格”描述航路落点偏移，
     *    自爆、哑弹单独说明。
     * 修饰统一写“散布/落点误差 ±N 格”并标注作用对象；稳定支援只作用于单格打击，不影响鱼雷线杀伤。 */
    wickesGun: navalGun(3, 0, 1, 3, 1, 0, '102mm'),
    z1934Gun: navalGun(4, 0, 1, 3, 1, 0, '128mm'),
    navigatoriGun: navalGun(4, 0, 1, 2, 1, 0, '120mm'),
    kageroGun: navalGun(4, 0, 1, 3, 1, 0, '127mm'),
    tribalGun: navalGun(5, 0, 1, 3, 1, 0, '120mm'),
    bensonGun: navalGun(4, 0, 1, 2, 1, 0, '127mm'),
    fubukiGun: navalGun(5, 0, 1, 3, 1, 0, '127mm'),
    mogadorGun: navalGun(6, 0, 1, 3, 1, 0, '138.6mm'),
    sumnerGun: navalGun(5, 0, 1, 2, 1, 0, '127mm'),
    akizukiGun: navalGun(4, 0, 1, 2, 1, 0, '100mm'),
    battleGun: navalGun(5, 0, 1, 2, 1, 0, '114mm'),
    wickesTorpedo: surfaceTorpedo(4, 12.5, false, 3),
    z1934Torpedo: surfaceTorpedo(4, 20, false, 5),
    navigatoriTorpedo: surfaceTorpedo(2, 15),
    tribalTorpedo: surfaceTorpedo(2, 17.5, false, 3),
    mogadorTorpedo: surfaceTorpedo(4, 12.5),
    akizukiTorpedo: surfaceTorpedo(2, 15, false),
    battleTorpedo: surfaceTorpedo(2, 17.5, false, 3),
    visualSearch: { name: '目视搜索', instantSearch:true, scout: true, uses: 2, cooldown: 2, desc: '查看指定位置周围 3×3 海域一次，不受防空影响。限 2 次，冷却 2 个自己的回合。', resolve: () => ({}) },
    damageControl: passiveSkill('战损控制', '满血时首次受到单次致命打击，保留 1 血。同轮后续命中仍可击沉本舰。'),
    engineProtection: passiveSkill('分舱动力', '首枚有效鱼雷减伤 1，免疫鱼雷造成的舵机瘫痪。'),
    kageroLance: surfaceTorpedo(4, 7.5, true),
    specialType: passiveSkill('快速再装填', '鱼雷基础冷却减少 1 个自己的回合，可连续回合发射。'),
    focusedSalvo: { ...surfaceTorpedo(2, 5, true), name: '集中雷击', cooldown: 3,
      desc: '向同一目标发射 3 枚鱼雷，各偏差 ±5°，每枚 3 伤，哑弹率 1/10。两种齐射共用 2 次，冷却 3 个自己的回合。' },
    fanSalvo: { ...surfaceTorpedo(2, 3, true), name: '扇形雷击', cooldown: 3,
      desc: '沿目标方向及左右各 15° 发射共 3 枚鱼雷，各偏差 ±3°，每枚 3 伤，哑弹率 1/10。两种齐射共用 2 次，冷却 3 个自己的回合。' },
    areaBarrage: passiveSkill('区域弹幕', '保护本舰 3 格内的其他友舰。来袭轰炸散布增加 1 格，机载鱼雷偏差增加 5°。同类效果不叠加。'),
    localBarrage: passiveSkill('区域弹幕', '敌机瞄准其他友舰且目标格距本舰不超过 3 格时，轰炸散布增加 1 格，机载鱼雷偏差增加 5°，同类不叠加。'),
    firstSalvoGuide: passiveSkill('雷达引导', '本舰雷达发现敌舰后，至下个己方回合结束，其他友舰对该舰的首次主炮齐射散布 −1 格，不与其他雷达加成叠加。'),
    hunterKiller: passiveSkill('猎潜专精', '敌方潜艇进入本舰 4 格内即被发现；深水炸弹使用次数由 5 次增至 7 次。'),

    escortCommand: passiveSkill('护航指挥', '其他友舰遭空袭或侦察时，每架敌机有 15% 概率被击落，轰炸散布增加 1 格，机载鱼雷偏差增加 5°。在技能表指定一艘友舰后，对其拦截率提升至 40%，每回合可指定一次。'),
    fletcherGun: {
      name: '127mm舰炮齐射', desc: '4 发炮弹，每发 0–1 伤，散布 0–3 格。',
      uses: Infinity, cooldown: 0, shells: 4, spread: 3, damageMin: 0, damageMax: 1, gun: true, gunTier: 1,
      resolve: function () { return { damage: Math.floor(Math.random() * 2) }; },
    },
    omahaGun: navalGun(5, 0, 1, 3, 2, 0, '152mm'),
    konigsbergGun: navalGun(4, 0, 1, 2, 2, 0, '150mm'),
    didoColdGun: navalGun(5, 0, 1, 2, 1, 0),
    arethusaGun: navalGun(3, 0, 1, 3, 2, 0),
    laGalissonniereGun: navalGun(4, 0, 1, 3, 2, 0),
    atlantaGun: navalGun(7, 0, 1, 3, 1, 0),
    fijiGun: navalGun(5, 0, 1, 3, 2, 0),
    townGun: navalGun(6, 0, 1, 3, 2, 0),
    pursuitFire: passiveSkill('追射','本舰上回合主炮对某舰造成伤害后，本回合瞄准该舰已发现的格子时，前 2 发散布上限降低 1 格。'),
    kirovGun: navalGun(4, 1, 2, 3, 3, 1, '180mm'),
    kirovTorpedo: surfaceTorpedo(2, 12, false, 4, 2),
    leanderGun: navalGun(4, 0, 1, 2, 2, 0),
    airScout1cd3: {
      name:'侦察机侦察', uses:1, cooldown:3, scout:true, planes:1,
      desc:'出动 1 架侦察机，侦察指定位置周围 3×3 区域，持续 2 个己方回合。限 1 次，冷却 3 个己方回合。',
      descByMode:{casual:'出动 1 架侦察机，侦察指定位置周围 3×3 区域。限 1 次，冷却 3 个己方回合。'},
      resolve: () => ({})
    },
    smokeEscape: {
      name:'烟幕脱离', uses:2, cooldown:3,
      desc:'清除本舰已有的普通位置标记。至下回合结束，瞄准本舰的舰炮散布增加 1 格。持续侦察仍可发现本舰。限 2 次，冷却 3 个己方回合。',
      resolve: () => ({})
    },
    p35Salvo: {
      name:'P-35 反舰导弹', missile:'search', searchRadius:1, accuracy:0.85, trackedAccuracy:1,
      shells:1, damageMin:3, damageMax:6, uses:8, cooldown:3,
      desc:'先射后导。向敌方任意一格发射 1 枚导弹，移动结算后搜索周围 3×3 海域，命中一艘敌舰造成 3–6 伤。未找到目标仍消耗次数，冷却 3 个自己的回合。',
      resolve:()=>({damage:3+Math.floor(Math.random()*4)})
    },
    kyndaGun: navalGun(4,0,1,2,1,0,'76mm'),
    operatorGuidance: passiveSkill('人在回路','搜索到多艘敌舰时，由你指定其中一艘。导弹命中率 85%，目标处于持续侦察区内时提高至 100%。'),
    m1Volna: {...passiveSkill('M-1 防空导弹','每架来袭敌机有 20% 概率被击落，可拦截在海域外 5 格内发动攻击的飞机。侦察机仅在侦察区覆盖我方舰船时受拦截。'),
      aaType:'missile', aircraftInterceptRate:0.20, airReach:5},
    deGrasseGun: navalGun(8, 0, 1, 2, 1, 0),
    sustainedBarrage: passiveSkill('持续弹幕','每批来袭机群从第 3 架起，攻击我方舰船时，轰炸散布额外增加 1 格，机载鱼雷偏差额外增加 5°。'),
    juneauGun: navalGun(7, 0, 1, 2, 1, 0),
    assignedEscort: passiveSkill('指定护航','每回合可免费指定一艘其他友舰。攻击该舰或侦察范围覆盖该舰的敌机，每架有 20% 概率被击落。改选后旧目标失效。'),
    chapayevGun: navalGun(6, 0, 1, 2, 2, 0),
    chapayevTorpedo: surfaceTorpedo(2, 12, false, 5, 2),
    stLouisGun: navalGun(7, 0, 1, 3, 2, 0),
    splitSalvo: passiveSkill('分区压制','主炮可分攻射程内两个不同的已发现目标。首处 4 发，次处 3 发，分别计算散布。'),
    oregonCityGun: gun203(5, 3, 1),
    directionalSearch: {
      name:'定向搜索', scout:true, instantSearch:true, uses:Infinity, cooldown:2,
      desc:'从指定位置周围 5×5 区域随机搜索 8 格，只标记接触敌舰的格子。冷却 2 个己方回合。',
      resolve: () => ({})
    },
    salvoGuide: passiveSkill('火力指引','主炮接触的首艘敌舰成为指引目标。至下回合结束，其他友舰首次用主炮瞄准该舰时，散布上限降低 1 格。'),
    lightCruiserTorpedo: surfaceTorpedo(2, 15, false, 4, 2),
    smokeCover: {
      name:'烟幕掩护', uses:2, cooldown:2,
      desc:'选择本舰或 3 格内一艘友舰。接下来 2 个敌方回合，瞄准该舰的舰炮和轰炸散布增加 1 格，机载鱼雷偏差增加 5°。限 2 次，冷却 2 个自己的回合。',
      resolve: () => ({})
    },
    didoGun: navalGun(4, 0, 1, 3, 1, 0, '133mm'),
    brooklynGun: navalGun(6, 0, 1, 1, 2, 1, '152mm'),
    mogamiGun: navalGun(6, 0, 1, 3, 2, 1, '155mm'),
    mogamiHeavyGun: gun203(6, 2, 1),
    neworleansGun: gun203(4, 3, 1, 30),
    clevelandGun: navalGun(6, 0, 1, 3, 2, 0, '152mm'),
    zaraGun: gun203(4, 3, 1),
    takaoGun: gun203(4, 2, 1),
    baltimoreGun: gun203(5, 2, 1, 70),
    toneGun: gun203(4, 3, 1),
    desmoinesGun: gun203(6, 2, 0, 70),
    omahaTorpedo: surfaceTorpedo(3, 12.5),
    konigsbergTorpedo: surfaceTorpedo(4, 12.5),
    didoTorpedo: surfaceTorpedo(2, 12.5),
    neworleansTorpedo: surfaceTorpedo(3, 12.5),
    zaraTorpedo: surfaceTorpedo(3, 15),
    longLance: surfaceTorpedo(4, 10, true),
    toneTorpedo: surfaceTorpedo(5, 10, true),
    mogamiRefit: {
      name: '主炮换装', uses: 1, cooldown: 0,
      desc: '永久换装 203mm 主炮，射程 3 档。齐射 6 发，每发 1–2 伤，散布 0–2 格，冷却 1 个自己的回合。换装后的下个回合，全队不恢复技能点，只能移动。',
      resolve: function () { return {}; }
    },
    smallSub: passiveSkill('小型艇体', '敌方声呐对本艇的探测距离减少 1 格。'),
    silentRun: passiveSkill('静默航行', '本回合移动不超过 1 格且未攻击时，敌方声呐探测距离减少 1 格。直接接触仍会暴露。'),
    ambush: passiveSkill('伏击', '上个己方回合未移动、未开火，且当前未暴露位置时，鱼雷齐射扇面减半。移动或开火后需重新等待一回合。'),
    hiddenAim: passiveSkill('隐蔽瞄准', '未暴露精确或大致位置时，单发鱼雷角度误差由 ±3° 降至 ±1.5°。'),
    hydrophone: passiveSkill('水听器', '监听艇艏视野外一圈（第 3 格），只报告敌舰方位，不点亮目标。'),
    carrierHunter: passiveSkill('航母猎手', '艇艏声呐对航母的探测距离增加 2 格，并能识别航母。'),
    destroyerHunter: passiveSkill('驱逐舰猎手', '瞄准驱逐舰时，单发鱼雷的角度偏差由 ±3° 降至 ±1.5°，齐射角度改为 −7.5° / 0° / +7.5°。击沉驱逐舰后立即重新隐藏。'),
    subSprint: passiveSkill('水下高速', '连续 2 个自己的回合未攻击，下次移动距离增加 2 格，移动超过 2 格才消耗高速机会并暂停监听。'),
    listening: passiveSkill('被动监听', '敌舰在艇艏 5 格内结束移动时，报告接触方位，持续至下个己方回合结束。高速转场或开火后暂停监听至下个己方回合开始。'),
    deckGun: { name: '甲板炮', gun: true, gunTier: 1, gunRange: 5, shells: 3, spread: 1, damageMin: 0, damageMax: 1,
      desc: '艇艏 5 格内发射 3 枚炮弹，散布 0–1 格，每枚 0–1 伤。开火后暴露 1 个敌方回合，冷却 2 个自己的回合。',
      uses: Infinity, cooldown: 2, resolve: () => ({ damage: Math.floor(Math.random()*2) }) },
    subBomb: { name: '舰载攻击机', air: true, carrierBomb: true, shells: 3, spread: 1, damageMin: 2, damageMax: 2,
      desc: '出动 3 架攻击机，各投放 1 枚炸弹，每枚 2 伤，散布 0–1 格。受防空影响。起飞后本艇暴露 1 个回合，本回合敌舰对本艇的探测距离 +2 格。限 5 次，冷却 5 个自己的回合。',
      uses: 5, cooldown: 5, resolve: () => ({damage: 2}) },
    airScoutSub: { name: '水上侦察机', uses: 4, cooldown: 4, planes: 1, scout: true,
      desc: '出动 1 架侦察机，侦察指定 3×3 区域，仅覆盖敌舰时受防空影响，起飞后向敌方提示本艇大致位置 1 个敌方回合，限 4 次，冷却 4 个自己的回合。', resolve: () => ({}) },
    subMine: { name: '潜艇布雷', subTool: true, uses: 3, cooldown: 3,
      desc: '在艇身相邻空格布置水雷，保留 10 个自己的回合。敌舰压中时引爆造成 2 伤。限 3 次，冷却 3 个自己的回合。休闲模式改为潜望镜侦察。', resolve: () => ({}) },
    bubbleDecoy: { name: '气泡诱饵', subTool: true, uses: 3, cooldown: 4,
      desc: '在艇艏 3 格内制造假潜艇信号，能被敌方声呐探测，受攻击消失，不触发深水炸弹。诱饵存在时静默移动 1 格并脱离探测可重新隐藏。持续 3 个自己的回合，限 3 次，冷却 4 个自己的回合。', resolve: () => ({}) },
    periscope: { name: '潜望镜侦察', subTool: true, uses: Infinity, cooldown: 3,
      desc: '侦察艇艏 5 格内指定位置周围 3×3 区域，持续 2 个自己的回合。不限次数，冷却 3 个自己的回合。', resolve: () => ({}) },
    aerialPhoto: passiveSkill('航空摄影', '本舰侦察机发现敌舰时，在舰名下显示剩余血量和最大血量。仅在侦察有效时显示，不延长视野。'),
    airScoutCentaur: {
      name: '侦察机侦察', uses: Infinity, cooldown: 3, planes: 3, scout: true,
      desc: '出动 3 架侦察机，首架指定位置，另 2 架各随机选点，每架侦察 3×3 区域。不限次数，冷却 3 个己方回合。',
      resolve: () => ({})
    },
    airScoutPhoto: {
      name: '侦察机侦察', uses: Infinity, cooldown: 2, planes: 2, scout: true,
      desc: '2 架分别侦察指定和随机的 3×3 区域，不限次数，冷却 2 个己方回合。',
      resolve: () => ({})
    },
    airScoutTone: {
      name: '侦察机侦察', uses: 4, cooldown: 2, planes: 2, scout: true,
      desc: '共 4 次，每次出动 2 架，分别侦察指定和随机的两个不重叠 3×3 区域，冷却 2 个自己的回合。',
      resolve: function () { return {}; }
    },
    aviationCruiser: passiveSkill('航空巡洋舰', '每次出动 2 架侦察机，首架侦察指定区域，另一架随机侦察。'),
    sternFire: passiveSkill('舰尾反击', '向己方后场撤退后，本回合仍可使用一次主炮，照常消耗技能点。横移或前进不触发。'),
    citadelGuard: passiveSkill('核心舱防护', '每局首次在同一轮炮击中被命中至少两发时，最后一发减伤 1，最低为 0。'),
    spotting: passiveSkill('弹着观测', '本舰或友舰主炮瞄准本舰侦察机覆盖的区域时，散布减少 1 格。多个观测区不叠加。'),
    flagship: passiveSkill('旗舰设施', '本舰存活时，其他友舰每轮炮击有 50% 概率使主副炮散布均减少 1 格，同类效果不叠加。'),
    pugliese: passiveSkill('普列塞水下防护', '受到水面、潜艇或机载鱼雷攻击时，每枚有效鱼雷减伤 1，最低为 0。'),
    underwaterCompartments: passiveSkill('水下分舱', '每回合首次受到有效鱼雷伤害时减伤 1，哑弹不触发。'),
    newYorkGun: gun356(5, 3),
    pennsylvaniaGun: gun356(6, 3),
    damageRepair: {
      name: '损管抢修', uses: 2, cooldown: 3,
      desc: '本舰受损时恢复 1 血，不超过血量上限。不耗技能点，仍占用本舰当回合行动。限 2 次，冷却 3 个己方回合。',
      resolve: () => ({})
    },
    shortRangeBarrage: passiveSkill('近程防空', '攻击本舰的飞机轰炸散布增加 1 格，机载鱼雷角度偏差增加 5°。'),
    stationarySpotting: passiveSkill('驻停校射', '上一己方回合已在场且未移动时，本回合主炮前 2 发的散布上限各降低 1 格。'),
    coloradoGun: {
      name: '406mm舰炮齐射', desc: '4 发炮弹，每发 2–3 伤，散布 0–3 格，冷却 2 个自己的回合。',
      uses: Infinity, cooldown: 2, shells: 4, spread: 3, damageMin: 2, damageMax: 3, gun: true, gunTier: 4,
      resolve: function () { return { damage: 2 + Math.floor(Math.random() * 2) }; },
    },
    iowaGun: {
      name: '406mm舰炮齐射', desc: '5 发炮弹，每发 2–3 伤，散布 0–2 格，冷却 1 个自己的回合。',
      uses: Infinity, cooldown: 1, shells: 5, spread: 2, damageMin: 2, damageMax: 3, gun: true, gunTier: 4,
      resolve: function () { return { damage: 2 + Math.floor(Math.random() * 2) }; },
    },
    northcarolinaGun: {
      name: '406mm舰炮齐射', desc: '4 发炮弹，每发 2–3 伤，散布 0–2 格，冷却 1 个自己的回合。',
      uses: Infinity, cooldown: 1, shells: 4, spread: 2, damageMin: 2, damageMax: 3, gun: true, gunTier: 4,
      resolve: function () { return { damage: 2 + Math.floor(Math.random() * 2) }; },
    },
    kinggeorgevGun: gun356(5, 2),
    bismarckGun: {
      name: '380mm舰炮齐射', desc: '4 发炮弹，每发 2 伤，散布 0–2 格，冷却 1 个自己的回合。',
      gun: true, gunTier: 4, shells: 4, spread: 2, damageMin: 2, damageMax: 2, uses: Infinity, cooldown: 1,
      resolve: function () { return { damage: 2 }; },
    },
    venetoGun: {
      name: '381mm舰炮齐射', desc: '5 发炮弹，每发 2–3 伤，散布 0–4 格，冷却 2 个自己的回合。',
      gun: true, gunTier: 4, shells: 5, spread: 4, damageMin: 2, damageMax: 3, uses: Infinity, cooldown: 2,
      resolve: function () { return { damage: 2 + Math.floor(Math.random() * 2) }; },
    },
    richelieuGun: {
      name: '380mm舰炮齐射', desc: '4 发炮弹，每发 2–3 伤，散布 0–3 格，冷却 1 个自己的回合。',
      gun: true, gunTier: 4, shells: 4, spread: 3, damageMin: 2, damageMax: 3, uses: Infinity, cooldown: 1,
      resolve: function () { return { damage: 2 + Math.floor(Math.random() * 2) }; },
    },
    vanguardGun: {
      name: '381mm舰炮齐射', desc: '4 发炮弹，每发 2 伤，散布 0–2 格，冷却 1 个自己的回合。',
      gun: true, gunTier: 4, shells: 4, spread: 2, damageMin: 2, damageMax: 2, uses: Infinity, cooldown: 1,
      resolve: function () { return { damage: 2 }; },
    },
    concentratedFire: { name: '集中齐射', passive: true, desc: '主炮齐射的前 2 发均命中同一艘敌舰时，本次齐射剩余炮弹的散布减少 1 格。可与火控雷达叠加。', resolve: function () { return {}; } },
    lightBelt: passiveSkill('轻炮防护', '每局首次被单发伤害上限为 1 的舰炮命中时减伤 1，最低为 0。'),
    steadySalvo: passiveSkill('停船校炮', '上个己方回合至今未移动且未开主炮时，本轮首枚命中且基础伤害为 2 的主炮弹重新判定一次伤害。'),
    bowArmor: passiveSkill('舰艏装甲', '上个己方回合未移动时，每轮炮击抵消首次落在舰艏一排的炮弹伤害。鱼雷与空袭不受影响。'),
    floatSpot: passiveSkill('水上机校射', '本舰侦察机发现的敌舰在侦察区内时，本舰对其主炮散布减少 1 格。休闲模式仅对侦察命中的格子生效。'),
    plotLock: passiveSkill('坐标锁定', '搜索雷达锁定首次发现的一个敌舰格。至下个己方回合结束，下一轮主炮瞄准该格时散布额外减少 1 格，转火或开炮后失效。'),
    continuousSweep: passiveSkill('连续扫海', '记录本轮雷达首次发现敌舰的格子。下次搜索优先从其周围 3×3 区域随机抽取 5 格，其余照常搜索。'),
    shortMoveFire: passiveSkill('短移射击', '移动 1–2 格后仍可使用主炮，照常消耗行动点和技能点。'),
    parallelCover: { name: '并列掩护', reaction: true, uses: 2, cooldown: 0,
      desc: '距本舰 2 格内的其他友舰将受到主炮伤害时，可代为承受首发有效炮击，按本舰装甲结算，不能再次转移。每场 2 次。',
      resolve: () => ({}) },
    radarSweep: passiveSkill('航迹复查', '从第二次雷达搜索起，优先复查上次首个接触点周围 3×3 海域，剩余格数随机搜索。'),
    fireDirector: passiveSkill('火控分配', '移动 1–2 格后，本回合本舰主炮散布减少 1 格。可将加成转给一艘友舰，转交后本舰失去加成。同类效果不叠加。'),
    yamatoFocus: { ...navalGun(4, 3, 3, 1, 5, 2), name: '决战齐射', uses: 1,
      desc: '460mm 主炮集中发射 4 发炮弹，每发 3 伤，散布 0–1 格。每局限 1 次，与常规齐射共用冷却，冷却 2 个自己的回合。' },
    turtleback: passiveSkill('穹甲防护', '本舰受击格距交界线不超过 7 格时，原始档位 1–2 的舰炮每发有 50% 概率减伤 1。远距离炮击和空袭不触发。'),
    closeQuarters: passiveSkill('近距离交战', '副炮散布缩至 0–2 格，瞄准驱逐舰或巡洋舰时进一步缩至 0–1 格。'),
    highVelocityAP: passiveSkill('高速穿甲弹', '主炮对重甲或装甲板有 35% 概率无视防护，对穹甲和装甲机库为 25%。不额外增加伤害。'),
    forwardBattery: { name: '全前置主炮', passive: true, desc: '舰体进入己方靠近交界线的前 7 格时，主炮散布减少 1 格。', resolve: function () { return {}; } },
    radarGuide: { name: '雷达引导', passive: true, desc: '本舰搜索雷达发现敌舰后，至下个己方回合结束，本舰主炮攻击该舰时散布 −1。', resolve: function () { return {}; } },
    radarLink: { name: '雷达协同', passive: true, desc: '本舰搜索雷达发现敌舰后，至下个己方回合结束，其他友舰主炮攻击该舰时散布 −1，不与火控雷达或雷达引导叠加。', resolve: function () { return {}; } },
    fastManeuver: { name: '高速机动', passive: true, desc: '每回合移动 1–2 格只消耗 2 点行动力，移动后仍可使用主炮。移动 3–4 格按普通规则结算。', resolve: function () { return {}; } },
    closeAA: { name: '近程防空', passive: true, desc: '攻击或侦察本舰的飞机，每架有 10% 概率被击落。', resolve: function () { return {}; } },
    denseAA: { name: '密集防空', passive: true, desc: '攻击或侦察本舰的飞机，每架有 15% 概率被击落。', resolve: function () { return {}; } },
    aaBarrage: { name: '防空弹幕', passive: true, desc: '攻击本舰的每架飞机有 50% 概率受到干扰，轰炸散布 +1 格或鱼雷角度误差 +5°。', resolve: function () { return {}; } },
    denseBarrage: { name: '密集防空弹幕', passive: true, desc: '攻击本舰的飞机轰炸散布 +1 格或鱼雷角度误差 +5°。', resolve: function () { return {}; } },
    dualPurpose: { name: '高平两用炮', passive: true, desc: '攻击其他友舰的每架飞机有 30% 概率受到干扰，轰炸散布 +1 格或鱼雷角度误差 +5°。', resolve: function () { return {}; } },
    heavyArmor: {
      name: '重甲', desc: '每发命中本舰的炮弹有 50% 概率减伤 1，最低为 0。',
      passive: true,
      resolve: function () { return {}; },
    },
    weakHull: {
      name: '舰体脆弱',
      desc: '每次受到伤害时，有 50% 概率额外受到 1 点伤害。',
      passive: true,
      resolve: function () { return {}; },
    },
    fragileHull: {
      name: '舰体脆弱', desc: '每次受到炸弹伤害时，有 50% 概率额外受到 1 点伤害。',
      passive: true,
      resolve: function () { return {}; },
    },
    weakPointStrike: {
      name: '弱点打击', desc: '命中血量未满的敌舰时，伤害 +1。',
      passive: true,
      resolve: function () { return {}; },
    },
    cabotPatrol: {
      name: '空中巡逻', fighterType:'piston', desc: '出动 3 架活塞式战斗机巡逻，持续 3 回合（含本回合）。拦截敌方空袭和侦察区覆盖友舰的侦察机，无法拦截喷气机。限 1 次。',
      uses: 1, cooldown: 0, patrol: true,
      resolve: function () { return {}; },
    },
    calibratedRadar: {
      name: '火控雷达', desc: '舰炮瞄准已发现的敌舰所在格时，散布减少 1 格。',
      passive: true,
      resolve: function () { return {}; },
    },
    vtAntiAir: {
      name: 'VT防空',
      desc: '保护其他友舰。来袭轰炸散布增加 1 格，机载鱼雷偏差增加 5°。攻击其他友舰或侦察区覆盖其他友舰的敌机，每架有 10% 概率被击落。',
      passive: true,
      resolve: function () { return {}; },
    },
    aaNet: {
      name: '防空网',
      desc: '攻击本舰的敌机轰炸散布增加 1 格，机载鱼雷角度偏差增加 5°。每架敌机有 20% 概率被击落，侦察区覆盖本舰的侦察机也会受到拦截。',
      passive: true,
      resolve: function () { return {}; },
    },
    fakeDamage: {
      name: '虚假战损',
      desc: '本舰受伤后若仍存活且剩余血量不超过 3 点，有 25% 概率在敌方视角中显示为已沉没。',
      passive: true,
      resolve: function () { return {}; },
    },
    behead: {
      name: '斩首',
      desc: '瞄准占据至少 8 格的敌舰时，本次炮击散布减少 1 格，冷却缩短 1 回合。',
      passive: true,
      resolve: function () { return {}; },
    },
    lexingtonFire: {
      name: '列克星敦之火',
      desc: '仅可轰炸已发现格。投下 3 枚炸弹，散布 0–1 格，每枚 2 伤。每枚命中附加 1 层燃烧，可叠加。接下来 2 回合开始时，每层造成 1 伤。限 2 次。',
      uses: 2, cooldown: 0, shells: 3, spread: 1, damageMin: 2, damageMax: 2, air: true, fire: true,
      resolve: function () { return { damage: 2 }; },
    },
    luckyShip: {
      name: '幸运之舰',
      desc: '使敌方下一轮单格炮击或轰炸全部落空，包括杜立特空袭。对鱼雷无效。限 2 次，冷却 2 个自己的回合。',
      uses: 2, cooldown: 2,
      resolve: function () { return {}; },
    },
    lastCrane: {
      name: '最后之鹤',
      desc: '从下回合起，本舰首次行动不消耗行动机会。若没有其他存活的友方水面舰，则无法发动，也不消耗次数。限 1 次。',
      uses: 1, cooldown: 0,
      resolve: function () { return {}; },
    },
    scoutRefill: {
      name: '侦察机补充',
      desc: '本舰沉没后，随机使 1 艘存活友舰的侦察机侦察次数增加 2 次。仅对拥有该技能的友舰生效。',
      passive: true,
      resolve: function () { return {}; },
    },
    firstBlood: {
      name: '首沉之誓',
      desc: '本舰沉没后，从下回合起，每艘存活友舰的首次命中伤害 +1。每舰限 1 次，未命中不消耗。',
      passive: true,
      resolve: function () { return {}; },
    },
    lateArrival: {
      name: '生不逢时',
      desc: '前 5 回合，本舰无法移动或使用技能。第 6 回合起解除限制，每次舰载机轰炸额外出动 1 架飞机。',
      passive: true,
      resolve: function () { return {}; },
    },
    survival: {
      name: '幸存',
      desc: '持续 3 回合（含本回合）。若本舰受到致命伤害，撤销本回合已受的全部伤害，并免疫本回合后续伤害。限 2 次，冷却 5 个自己的回合。',
      uses: 2, cooldown: 5,
      resolve: function () { return {}; },
    },
    tigerEnd: {
      name: '猛虎末路',
      desc: '本回合和下回合，本舰每次受到的伤害 +2。从下回合起，所有友方日本单位的伤害 +2，持续 2 回合。限 1 次。',
      uses: 1, cooldown: 0,
      resolve: function () { return {}; },
    },
    decoy: {
      name: '诱饵',
      desc: '向敌方暴露本舰占据的全部格子。限 1 次。',
      uses: 1, cooldown: 0,
      resolve: function () { return {}; },
    },
    trueAim: {
      name: '精准射击',
      desc: '向已发现的目标格发射单发鱼雷时，角度偏差降至 0°。',
      passive: true,
      resolve: function () { return {}; },
    },
    evadeGun: {
      name: '高速规避',
      desc: '每次被 1 级舰炮命中时，有 75% 概率免受该发伤害。舰炮等级按位置加成前计算。',
      passive: true,
      resolve: function () { return {}; },
    },
    steadySupport: {
      name: '稳定支援',
      desc: '本舰周围 3 格内的其他友舰进行单格炮击或轰炸时，散布减少 1 格。对鱼雷的角度偏差无影响。',
      passive: true,
      resolve: function () { return {}; },
    },
    homeBombard: {
      name: '本土轰炸',
      desc: '随机压制 1 艘存活的敌方水面舰。目标从下回合起连续 3 回合无法移动或使用主动技能。限 5 次。',
      uses: 5, cooldown: 0, bombard: true,
      resolve: function () { return {}; },
    },
    // 补给船机制尚未实现：先只落描述，后续在补给船结算处判断 supplyBlockade 是否生效。
    supplyBlockade: {
      name: '补给封锁',
      desc: '本舰存活时，敌方补给船的效果无法触发。补给船机制尚未开放。',
      passive: true,
      resolve: function () { return {}; },
    },
    radarCounter: {
      name: '雷达反击',
      desc: '本舰被命中时，随机炮击 1 艘已发现且存活的敌舰。若无此类目标，则在随机一艘存活敌舰周围 0–8 格内标出 1 个黄色警示格，随后本技能永久失效。',
      passive: true,
      resolve: function () { return {}; },
    },
    woundedCharge: {
      name: '负伤冲锋',
      desc: '受伤后可突入敌方海域。炮击基础散布降至 0 格，鱼雷角度偏差由 ±12.5° 降至 ±3°。仅可攻击已发现或本舰视野内的目标。血量降至 0 后仍可生存 2 回合，随后沉没。限 1 次。',
      uses: 1, cooldown: 0, charge: true,
      resolve: function () { return {}; },
    },
    surfaceRadar: {
      name: '对海搜索雷达',
      desc: '自动搜索敌方海域，不消耗技能点。休闲模式开局一次，对战模式每 ' + RADAR_INTERVAL + ' 个己方回合一次。',
      descByMode: {
        casual: '开局自动使用一次，不占用技能机会，随机点亮对方海域的若干格子（北卡罗来纳 10 格 / 衣阿华 15 格）',
        battle: '每 ' + RADAR_INTERVAL + ' 个己方回合自动搜索一次敌方海域，不消耗技能点。',
      },
      auto: true,
      resolve: function () { return {}; },
    },
    rapidRepair: {
      name: '快速抢修',
      desc: '恢复本舰全部血量，其他主动技能进入 1 回合冷却。限 1 次。',
      uses: 1, cooldown: 0,
      resolve: function () { return {}; },
    },
    doolittleRaid: {
      name: '杜立特空袭',
      desc: '出动 3 架轰炸机，散布 0–2 格，每架 3 伤。无论是否命中，敌方下回合都无法移动或使用技能。限 1 次。',
      uses: 1, cooldown: 0, shells: 3, spread: 2, damageMin: 3, damageMax: 3, air: true,
      resolve: function () { return { damage: 3 }; },
    },
    refuseToSink: {
      name: '拒绝沉没',
      desc: '本舰首次受到致命伤害时免于沉没，下回合开始时恢复 1 点血量。',
      passive: true,
      resolve: function () { return {}; },
    },
    veteranDamageControl: {
      name: '老兵损管',
      desc: '每回合开始时恢复 1 点血量，不超过血量上限。',
      passive: true,
      resolve: function () { return {}; },
    },
    luckyE: {
      name: '幸运E',
      desc: '敌方瞄准本舰进行单格炮击或轰炸时，散布增加 1 格。',
      passive: true,
      resolve: function () { return {}; },
    },
    grayGhost: {
      name: '灰色幽灵',
      desc: '本舰首次受到致命伤害时撤离战场。8 回合后，可在己方海域重新选择位置部署。',
      passive: true,
      resolve: function () { return {}; },
    },
    battleStar: {
      name: '战斗之星',
      desc: '本舰首次轰炸出动 3 架舰载机，第二次出动 4 架，第三次起每次出动 5 架。',
      passive: true,
      resolve: function () { return {}; },
    },
    jetPatrol: {
      name: '喷气式战斗机', fighterType:'jet', interceptRate: 0.3, uses: 3, cooldown: 0, reaction: true,
      desc: '巡逻机自动拦截攻击机的击落率提高至 45%。另可主动拦截覆盖友舰的侦察机，每架击落率 30%，限 3 次。',
      resolve: () => ({})
    },
    gannet: {
      name: '塘鹅反潜机', uses: Infinity, cooldown: 2, asw: true,
      desc: '立即搜索己方指定 7×7 区域，标记敌艇至己方下回合结束。不限次数，冷却 2 个己方回合。',
      resolve: () => ({})
    },
    hunterCoordination: passiveSkill('猎潜协同', '塘鹅反潜机发现敌艇时立即投弹一次，50% 概率击沉。未击沉仍保留标记。'),
    airGuidance: passiveSkill('航空引导', '轰炸本舰有效侦察区内的已发现目标时，首架基础散布为 0，仍受防空干扰。'),
    airPatrol: {
      name: '制空权', fighterType:'piston',
      desc: '巡逻机自动拦截攻击机的击落率提高至 45%。另可主动拦截覆盖友舰的活塞式侦察机，每架击落率 50%，限 3 次。',
      uses: 3, cooldown: 0, reaction: true,
      resolve: function () { return {}; },
    },
    fixedBattery: {
      name: '固定炮台',
      desc: '本舰被击毁后留在原地，仍可使用舰炮。',
      passive: true,
      resolve: function () { return {}; },
    },
    fightMary: {
      name: '好斗玛丽',
      desc: '本舰受到伤害后，下回合炮击不消耗技能点，仍受冷却限制。',
      passive: true,
      resolve: function () { return {}; },
    },
    cooperative: {
      name: '协同作战',
      desc: '命中时，若目标剩余血量不超过上限的 50%，伤害 +1。若不超过 25%，改为伤害 +2。',
      passive: true,
      resolve: function () { return {}; },
    },
    debut: {
      name: '首秀',
      desc: '本舰首次炮击直接击沉该轮命中的敌舰。若全部落空，效果仍会消耗。',
      passive: true,
      resolve: function () { return {}; },
    },
    surrender: {
      name: '受降',
      desc: '敌方仅剩 1 艘舰船存活时，己方获胜。本舰沉没后仍可触发。',
      passive: true,
      resolve: function () { return {}; },
    },
    finalDeclaration: {
      name: '终战宣告',
      desc: '随机选取 1 艘存活敌舰的 1 个主动技能，从下回合起永久禁用。限 1 次。',
      uses: 1, cooldown: 0,
      resolve: function () { return {}; },
    },
    yorktownBomb: {
      name: '舰载机轰炸', carrierBomb: true, desc: '瞄准已发现目标。2 架轰炸机各投放 1 枚炸弹，每枚 3 伤，散布 0–1 格。冷却 2 个自己的回合。',
      uses: Infinity, cooldown: 2, shells: 2, spread: 1, damageMin: 3, damageMax: 3,
      resolve: function () { return { damage: 3 }; },
    },
    // 肉鸽卡牌「路基飞机支援」的轰炸结算：不占舰船技能、无冷却；3 架飞机各 1 枚，2–3 伤，散布 0–1
    rogueLandAir: {
      name: '路基飞机支援', air: true, cardOnly: true,
      desc: '场外起飞 3 架飞机轰炸一个格子（可打未侦察海域）；每枚 2–3 伤，散布 0–1 格。',
      uses: Infinity, cooldown: 0, shells: 3, spread: 1, damageMin: 2, damageMax: 3,
      resolve: function () { return { damage: 2 + Math.floor(Math.random() * 2) }; },
    },
    essexBomb: {
      name: '舰载机轰炸', carrierBomb: true, desc: '瞄准已发现目标。3 架轰炸机各投放 1 枚炸弹，每枚 3 伤，散布 0–1 格。冷却 2 个自己的回合。',
      uses: Infinity, cooldown: 2, shells: 3, spread: 1, damageMin: 3, damageMax: 3,
      resolve: function () { return { damage: 3 }; },
    },
    essexTorpedoBomber: {
      name: '鱼雷轰炸机', desc: '瞄准已发现目标。2 架鱼雷机各投放 1 枚鱼雷，偏差 ±12.5°，命中航路上的首艘敌舰造成 3 伤。哑弹率 1/3，哑弹标记命中但不造成伤害。冷却 3 个自己的回合。',
      uses: Infinity, cooldown: 3, shells: 2, spread: 1, damageMin: 3, damageMax: 3, air: true, angleError: 12.5,
      torpedoBomber: true, dudChance: 1 / 3,
      resolve: function () { return { damage: 3 }; },
    },
    escortBomb: {
      name: '舰载机轰炸', carrierBomb: true, desc: '瞄准已发现目标。1 架轰炸机投放 1 枚炸弹，每枚 3 伤，散布 0–1 格。冷却 2 个自己的回合。',
      uses: Infinity, cooldown: 2, shells: 1, spread: 1, damageMin: 3, damageMax: 3, air: true,
      resolve: function () { return { damage: 3 }; },
    },
    longislandBomb: {
      name: '舰载机轰炸', carrierBomb: true, desc: '瞄准已发现目标。1 架轰炸机投放 1 枚炸弹，每枚 3 伤，散布 0–1 格。冷却 3 个自己的回合。',
      uses: Infinity, cooldown: 3, shells: 1, spread: 1, damageMin: 3, damageMax: 3, air: true,
      resolve: function () { return { damage: 3 }; },
    },
    aswPatrol: {name:'反潜巡逻', uses:Infinity, cooldown:2, desc:'选择一艘友舰，搜索其舰体周围 3 格内的敌方潜艇。仅报告方位，不标记潜艇。冷却 2 个自己的回合。',resolve:()=>({})},
    escortFlight: {name:'战斗机护航', uses:Infinity, cooldown:2, desc:'选择另一艘友方航母，其下次轰炸或雷击的首架飞机免受防空散布干扰，仍可能被击落。护航消耗本舰本回合出击机会，冷却 2 个自己的回合。',resolve:()=>({})},
    deckRepair: {name:'甲板抢修', uses:Infinity, cooldown:3, desc:'本回合停飞并恢复 1 点耐久。满血时不可用，冷却 3 个自己的回合。',resolve:()=>({})},
    reservePlane: passiveSkill('预备机', '轰炸时可留下一架，下轮轰炸自动多出动一架。最多储备一架，本舰移动后清空。'),
    openingStrike: passiveSkill('先手突袭', '每局首次用常规轰炸瞄准满血敌舰时，整批飞机基础散布减少 1 格。仍受防空影响。'),
    counterLaunch: passiveSkill('反击整备', '首次受伤时，若常规轰炸正在冷却，缩短 1 个自己的回合。'),
    mixedWing: passiveSkill('交替出击', '轰炸与机载雷击交替出动时，首架飞机免受防空散布干扰，仍可能被击落。'),
    wakeWatch: passiveSkill('航迹警戒', '鱼雷机可攻击未发现目标的海域。投雷后的 2 个回合内，敌方水面舰移动经过鱼雷实际航迹上的任一格都会暴露位置。警戒区不造成伤害。'),
    splitStrike: passiveSkill('分队轰炸', '本舰一次侦察发现至少两艘敌舰后，下次轰炸可分投两处已发现的目标。首处获得多出的一架，总架数不变。'),
    independenceBomb: {
      name: '舰载机轰炸', carrierBomb: true, desc: '瞄准已发现目标。2 架轰炸机各投放 1 枚炸弹，每枚 3 伤，散布 0–1 格。冷却 1 个自己的回合。',
      uses: Infinity, cooldown: 1, shells: 2, spread: 1, damageMin: 3, damageMax: 3, air: true,
      resolve: function () { return { damage: 3 }; },
    },
    carrierLegend: {
      name: '舰载机传奇', passive: true,
      desc: '本舰所有舰载机每次命中时都有 50% 概率伤害 +1，每次独立判定。',
      resolve: function () { return {}; },
    },
    pearlHarbor: {
      name: '偷袭珍珠港',
      desc: '仅可轰炸已发现格。出动 5 架舰载机，散布 0–1 格，每架 2 伤。从下回合起，敌方舰载机轰炸和鱼雷轰炸机每架伤害先降低 1 点，持续 3 回合，随后增加 1 点，持续 4 回合。再次发动时覆盖原效果。限 2 次，冷却 5 个自己的回合。',
      uses: 2, cooldown: 5, shells: 5, spread: 1, damageMin: 2, damageMax: 2, air: true,
      resolve: function () { return { damage: 2 }; },
    },
    soryuBomb: {
      name: '舰载机轰炸', carrierBomb: true, desc: '瞄准已发现目标。3 架轰炸机各投放 1 枚炸弹，每枚 2 伤，散布 0–1 格。冷却 2 个自己的回合。',
      uses: Infinity, cooldown: 2, shells: 3, spread: 1, damageMin: 2, damageMax: 2, air: true,
      resolve: function () { return { damage: 2 }; },
    },
    hiryuBomb: {
      name: '舰载机轰炸', carrierBomb: true, desc: '瞄准已发现目标。3 架轰炸机各投放 1 枚炸弹，每枚 2 伤，散布 0–1 格。冷却 2 个自己的回合。',
      uses: Infinity, cooldown: 2, shells: 3, spread: 1, damageMin: 2, damageMax: 2, air: true,
      resolve: function () { return { damage: 2 }; },
    },
    ryuhoBomb: {
      name: '舰载机轰炸', carrierBomb: true, desc: '瞄准已发现目标。2 架轰炸机各投放 1 枚炸弹，每枚 2 伤，散布 0–1 格。冷却 2 个自己的回合。',
      uses: Infinity, cooldown: 2, shells: 2, spread: 1, damageMin: 2, damageMax: 2, air: true,
      resolve: function () { return { damage: 2 }; },
    },
    sableBomb: {
      name: '舰载机轰炸', carrierBomb: true, desc: '瞄准已发现目标。2 架轰炸机各投放 1 枚炸弹，每枚 3 伤，散布 0–1 格。冷却 2 个自己的回合。',
      uses: Infinity, cooldown: 2, shells: 2, spread: 1, damageMin: 3, damageMax: 3, air: true,
      resolve: function () { return { damage: 3 }; },
    },
    kamikaze: {
      name: '神风特攻',
      desc: '出动 3 架特攻机攻击已发现目标，每架 2–3 伤，散布 0–1 格。每次使用后，本舰常规轰炸的冷却永久增加 1 个回合。',
      uses: 2, cooldown: 0, shells: 3, spread: 1, damageMin: 2, damageMax: 3, air: true, kamikaze: true,
      resolve: function () { return { damage: Math.random() < 0.5 ? 2 : 3 }; },
    },
    shohoBomb: {
      name: '舰载机轰炸', carrierBomb: true, desc: '瞄准已发现目标。2 架轰炸机各投放 1 枚炸弹，每枚 2 伤，散布 0–1 格。冷却 3 个自己的回合。',
      uses: Infinity, cooldown: 3, shells: 2, spread: 1, damageMin: 2, damageMax: 2, air: true,
      resolve: function () { return { damage: 2 }; },
    },
    taranto: {
      name: '塔兰托之夜', uses: 1, cooldown: 0, air: true, torpedoBomber: true,
      shells: 2, angleError: 12.5, dudChance: 0.25, damageMin: 3, damageMax: 3,
      desc: '可攻击未侦察格。出动 2 架鱼雷机，各投放 1 枚鱼雷，角度偏差 ±12.5°。每枚命中航路上的首艘敌舰造成 3 伤，哑弹率 1/4。限 1 次。每次击沉敌舰后，下回合可重新选格免费追击 1 次。',
      resolve: function () { return { damage: 3 }; },
    },
    unsinkable: {
      name: '不沉之舰', uses: 1, cooldown: 0, desc: '本舰下次受伤时，最多受到 1 点伤害。限 1 次。',
      resolve: function () { return {}; },
    },
    swordfish: {
      name: '剑鱼之刃', passive: true, desc: '本舰首次使用舰载机轰炸时，整轮轰炸无视目标减伤。',
      resolve: function () { return {}; },
    },
    bismarckThunder: {
      name: '俾斯麦之雷', passive: true, desc: '本舰每次命中敌方航母或战列舰时，伤害 +1。',
      resolve: function () { return {}; },
    },
    fullRepair: {
      name: '完全修复', uses: 2, cooldown: 5, desc: '恢复本舰全部血量。限 2 次，冷却 5 个自己的回合。',
      resolve: function () { return {}; },
    },
    fearlessImpact: {
      name: '无惧撞击', passive: true, desc: '本舰首次被命中时，无视该轮攻击的所有增伤。',
      resolve: function () { return {}; },
    },
    convoyEscort: {
      name: '船团护航', passive: true, desc: '本舰存活时，敌方每轮攻击其他友舰，转移其中 1 点伤害给本舰。本舰累计损失 5 点血量后永久失效，直接受伤也计入。',
      resolve: function () { return {}; },
    },
    illustriousBomb: {
      name: '舰载机轰炸', carrierBomb: true, desc: '瞄准已发现目标。4 架轰炸机各投放 1 枚炸弹，每枚 2 伤，散布 0–1 格。冷却 3 个自己的回合。',
      uses: Infinity, cooldown: 3, shells: 4, spread: 1, damageMin: 2, damageMax: 2, air: true,
      resolve: function () { return { damage: 2 }; },
    },
    illustriousTorpedoBomber: {
      name: '鱼雷轰炸机', desc: '瞄准已发现目标。2 架鱼雷机各投放 1 枚鱼雷，偏差 ±12.5°，命中航路上的首艘敌舰造成 3 伤。哑弹率 1/4，哑弹标记命中但不造成伤害。冷却 3 个自己的回合。',
      uses: Infinity, cooldown: 3, shells: 2, spread: 1, damageMin: 3, damageMax: 3, air: true,
      angleError: 12.5, torpedoBomber: true, dudChance: 0.25,
      resolve: function () { return { damage: 3 }; },
    },
    armoredHangar: {
      name: '装甲机库', passive: true, uses: Infinity, desc: '每次受到任意来源的伤害时，独立判定，有 50% 概率减少 1 点伤害，最低降至 0 点。',
      resolve: function () { return {}; },
    },
    shokakuBomb: {
      name: '舰载机轰炸', carrierBomb: true, desc: '瞄准已发现目标。3 架轰炸机各投放 1 枚炸弹，每枚 2 伤，散布 0–1 格。冷却 2 个自己的回合。',
      uses: Infinity, cooldown: 2, shells: 3, spread: 1, damageMin: 2, damageMax: 2, air: true,
      resolve: function () { return { damage: 2 }; },
    },
    rudderHit: {
      name: '命中舵机', passive: true,
      desc: '本舰鱼雷轰炸机命中的敌舰下回合无法移动。哑弹不触发。',
      resolve: function () { return {}; },
    },
    anchorageHunter: {
      name: '锚地猎手', passive: true,
      desc: '敌舰连续 3 回合未移动后，本舰每次命中该舰时伤害 +1，直到该舰移动。',
      resolve: function () { return {}; },
    },
    arkroyalTorpedoBomber: {
      name: '鱼雷轰炸机', desc: '可瞄准未发现目标的海域。1 架鱼雷机投放 1 枚鱼雷，偏差 ±12.5°，命中航路上的首艘敌舰造成 3 伤。哑弹率 1/4，哑弹标记命中但不造成伤害。冷却 2 个自己的回合。',
      uses: Infinity, cooldown: 2, shells: 1, spread: 1, damageMin: 3, damageMax: 3, air: true,
      angleError: 12.5, torpedoBomber: true, dudChance: 0.25,
      resolve: function () { return { damage: 3 }; },
    },
    shokakuTorpedoBomber: {
      name: '鱼雷轰炸机', desc: '瞄准已发现目标。2 架鱼雷机各投放 1 枚鱼雷，偏差 ±12.5°，命中航路上的首艘敌舰造成 3 伤。哑弹率 1/4，哑弹标记命中但不造成伤害。冷却 5 个自己的回合。',
      uses: Infinity, cooldown: 5, shells: 2, spread: 1, damageMin: 3, damageMax: 3, air: true,
      angleError: 12.5, torpedoBomber: true, dudChance: 0.25,
      resolve: function () { return { damage: 3 }; },
    },
    taiyoBomb: {
      name: '舰载机轰炸', carrierBomb: true, desc: '瞄准已发现目标。1 架轰炸机投放 1 枚炸弹，每枚 2 伤，散布 0–2 格。冷却 4 个自己的回合。',
      uses: Infinity, cooldown: 4, shells: 1, spread: 2, damageMin: 2, damageMax: 2, air: true,
      resolve: function () { return { damage: 2 }; },
    },
    yamatoGun: {
      name: '460mm舰炮齐射', desc: '5 发炮弹，每发 3 伤，散布 0–2 格，冷却 2 个自己的回合。',
      uses: Infinity, cooldown: 2, shells: 5, spread: 2, damageMin: 3, damageMax: 3, gun: true, gunTier: 5,
      resolve: function () { return { damage: 3 }; },
    },
    armorPlate: {
      name: '重甲', desc: '每发命中本舰的炮弹减伤 1，最低为 0。',
      passive: true,
      resolve: function () { return {}; },
    },
    sanshikiAA: {
      name: '三式防空弹',
      desc: '主动反应：装填后，仅拦截瞄准本舰的敌机和覆盖本舰的侦察机。每架拦截率 20%，来袭轰炸散布 +2，本舰主炮散布 +1。持续至沉没。',
      reaction: true, uses: 1, cooldown: 0,
      resolve: function () { return {}; },
    },
    slowTarget: {
      name: '缓慢',
      desc: '敌方舰炮或舰载机轰炸瞄准本舰时，散布减少 1 格。',
      passive: true,
      resolve: function () { return {}; },
    },
    subVulnerable: {
      name: '致命潜艇',
      desc: '被动：受到来自潜艇的伤害 +2',
      passive: true,
      resolve: function () { return {}; },
    },
    lastStand: {
      name: '决战底牌',
      desc: '被动：本舰沉没时，友方所有舰船的各项技能冷却 +1',
      passive: true,
      resolve: function () { return {}; },
    },
    deterrence: {
      name: '震慑',
      desc: '被动：敌方每艘舰首次被本舰击中时，被压制 3 个敌方回合（期间无法使用技能，被动不受影响）；被本舰攻击过的舰船，各项技能冷却永久 +1',
      passive: true,
      resolve: function () { return {}; },
    },
    reserveForce: {
      name: '预备役',
      desc: '本舰轰炸散布增加 1 格。本舰首次击沉敌舰后，该效果永久消失。',
      passive: true,
      resolve: function () { return {}; },
    },
    aswBeacon: {
      name: '反潜机', desc: '在己方海域指定位置投放反潜信标，持续 6 个回合（含投放回合）。标记以信标为中心的 5×5 区域内的敌方潜艇。限 3 次。',
      uses: 3, cooldown: 0, asw: true,
      resolve: function () { return {}; },
    },
    airScout: {
      name: '侦察机侦察', desc: '以指定位置为中心，展开 3×3 的持续侦察区，持续 2 个自己的回合（期间敌舰进入该区会被立刻发现）；不造成伤害；冷却 2 个自己的回合',
      descByMode: { casual: '以指定位置为中心，侦察 3×3 范围；不造成伤害；冷却 2 个自己的回合', battle: '以指定位置为中心，展开 3×3 的持续侦察区，持续 2 个自己的回合（期间敌舰进入该区会被立刻发现）；不造成伤害；冷却 2 个自己的回合' },
      uses: Infinity, cooldown: 2, scout: true,
      resolve: function () { return {}; },
    },
    airScout3: {
      name: '侦察机侦察', desc: '以指定位置为中心，展开 3×3 的持续侦察区，持续 2 个自己的回合（期间敌舰进入该区会被立刻发现）；不造成伤害；冷却 2 个自己的回合',
      descByMode: { casual: '以指定位置为中心，侦察 3×3 范围；不造成伤害；冷却 2 个自己的回合', battle: '以指定位置为中心，展开 3×3 的持续侦察区，持续 2 个自己的回合（期间敌舰进入该区会被立刻发现）；不造成伤害；冷却 2 个自己的回合' },
      uses: 2, cooldown: 2, scout: true,
      resolve: function () { return {}; },
    },
    airScout5cd3: {
      name: '侦察机侦察', desc: '以指定位置为中心，展开 3×3 的持续侦察区，持续 2 个自己的回合（期间敌舰进入该区会被立刻发现）；不造成伤害；5 次；冷却 3 个自己的回合',
      descByMode: { casual: '以指定位置为中心，侦察 3×3 范围；不造成伤害；5 次；冷却 3 个自己的回合', battle: '以指定位置为中心，展开 3×3 的持续侦察区，持续 2 个自己的回合（期间敌舰进入该区会被立刻发现）；不造成伤害；5 次；冷却 3 个自己的回合' },
      uses: 5, cooldown: 3, scout: true,
      resolve: function () { return {}; },
    },
    airScout6cd2: {
      name: '侦察机侦察', desc: '以指定位置为中心，展开 3×3 的持续侦察区，持续 2 个自己的回合（期间敌舰进入该区会被立刻发现）；不造成伤害；6 次；冷却 2 个自己的回合',
      descByMode: { casual: '以指定位置为中心，侦察 3×3 范围；不造成伤害；6 次；冷却 2 个自己的回合', battle: '以指定位置为中心，展开 3×3 的持续侦察区，持续 2 个自己的回合（期间敌舰进入该区会被立刻发现）；不造成伤害；6 次；冷却 2 个自己的回合' },
      uses: 6, cooldown: 2, scout: true,
      resolve: function () { return {}; },
    },
    airScout3cd3: {
      name: '侦察机侦察', desc: '以指定位置为中心，展开 3×3 的持续侦察区，持续 2 个自己的回合（期间敌舰进入该区会被立刻发现）；不造成伤害；3 次；冷却 3 个自己的回合',
      descByMode: { casual: '以指定位置为中心，侦察 3×3 范围；不造成伤害；3 次；冷却 3 个自己的回合', battle: '以指定位置为中心，展开 3×3 的持续侦察区，持续 2 个自己的回合（期间敌舰进入该区会被立刻发现）；不造成伤害；3 次；冷却 3 个自己的回合' },
      uses: 3, cooldown: 3, scout: true,
      resolve: function () { return {}; },
    },
    airScout6: {
      name: '侦察机侦察', desc: '以指定位置为中心，展开 3×3 的持续侦察区，持续 2 个自己的回合（期间敌舰进入该区会被立刻发现）；不造成伤害；冷却 2 个自己的回合',
      descByMode: { casual: '以指定位置为中心，侦察 3×3 范围；不造成伤害；冷却 2 个自己的回合', battle: '以指定位置为中心，展开 3×3 的持续侦察区，持续 2 个自己的回合（期间敌舰进入该区会被立刻发现）；不造成伤害；冷却 2 个自己的回合' },
      uses: 4, cooldown: 2, scout: true,
      resolve: function () { return {}; },
    },
    airScout4: {
      name: '侦察机侦察', desc: '以指定位置为中心，展开 3×3 的持续侦察区，持续 2 个自己的回合（期间敌舰进入该区会被立刻发现）；不造成伤害；冷却 2 个自己的回合',
      descByMode: { casual: '以指定位置为中心，侦察 3×3 范围；不造成伤害；冷却 2 个自己的回合', battle: '以指定位置为中心，展开 3×3 的持续侦察区，持续 2 个自己的回合（期间敌舰进入该区会被立刻发现）；不造成伤害；冷却 2 个自己的回合' },
      uses: 4, cooldown: 2, scout: true,
      resolve: function () { return {}; },
    },
    airScout5: {
      name: '侦察机侦察', desc: '以指定位置为中心，展开 3×3 的持续侦察区，持续 2 个自己的回合（期间敌舰进入该区会被立刻发现）；不造成伤害；冷却 2 个自己的回合',
      descByMode: { casual: '以指定位置为中心，侦察 3×3 范围；不造成伤害；冷却 2 个自己的回合', battle: '以指定位置为中心，展开 3×3 的持续侦察区，持续 2 个自己的回合（期间敌舰进入该区会被立刻发现）；不造成伤害；冷却 2 个自己的回合' },
      uses: 5, cooldown: 2, scout: true,
      resolve: function () { return {}; },
    },
    // 新战列舰的侦察机：每次只放 1 架（planes: 1），次数/冷却按舰设定
    airScout2cd3: {
      name: '侦察机侦察', desc: '以指定位置为中心，展开 3×3 的持续侦察区，持续 2 个自己的回合（期间敌舰进入该区会被立刻发现）；不造成伤害；2 次；冷却 3 个自己的回合',
      descByMode: { casual: '以指定位置为中心，侦察 3×3 范围；不造成伤害；2 次；冷却 3 个自己的回合', battle: '以指定位置为中心，展开 3×3 的持续侦察区，持续 2 个自己的回合（期间敌舰进入该区会被立刻发现）；不造成伤害；2 次；冷却 3 个自己的回合' },
      uses: 2, cooldown: 3, scout: true, planes: 1,
      resolve: function () { return {}; },
    },
    airScout3cd2: {
      name: '侦察机侦察', desc: '以指定位置为中心，展开 3×3 的持续侦察区，持续 2 个自己的回合（期间敌舰进入该区会被立刻发现）；不造成伤害；3 次；冷却 2 个自己的回合',
      descByMode: { casual: '以指定位置为中心，侦察 3×3 范围；不造成伤害；3 次；冷却 2 个自己的回合', battle: '以指定位置为中心，展开 3×3 的持续侦察区，持续 2 个自己的回合（期间敌舰进入该区会被立刻发现）；不造成伤害；3 次；冷却 2 个自己的回合' },
      uses: 3, cooldown: 2, scout: true, planes: 1,
      resolve: function () { return {}; },
    },
    fletcherTorpedo: surfaceTorpedo(3, 12.5),
    columbiaTorpedo: {
      name: '鱼雷', desc: '先选交界边格，再选目标。发射 1 枚鱼雷，角度偏差 ±12.5°，命中航路上的首艘敌舰造成 3 伤。限 3 次，冷却 1 个自己的回合。',
      uses: 3, cooldown: 1, torpedo: true, angleError: 12.5,
      resolve: function () { return { damage: 3 }; },
    },
    dreadnoughtGun: {
      name: '305mm舰炮齐射', desc: '4 发炮弹，每发 2 伤，散布 0–4 格，冷却 3 个自己的回合。',
      uses: Infinity, cooldown: 3, shells: 4, spread: 4, damageMin: 2, damageMax: 2, gun: true, gunTier: 3,
      resolve: function () { return { damage: 2 }; },
    },
    nelsonGun: {
      name: '406mm舰炮齐射', desc: '4 发炮弹，每发 2–3 伤，散布 0–3 格，冷却 2 个自己的回合。',
      uses: Infinity, cooldown: 2, shells: 4, spread: 3, damageMin: 2, damageMax: 3, gun: true, gunTier: 4,
      resolve: function () { return { damage: 2 + Math.floor(Math.random() * 2) }; },
    },
    nelsonTorpedo: {
      name: '鱼雷', desc: '先点敌方海域靠近己方的边格作为起点，再点目标格。发射 1 枚鱼雷，沿航路命中第一艘敌舰，造成 3 伤，角度误差 ±15°；冷却 2 个自己的回合；4 次使用',
      uses: 4, cooldown: 2, torpedo: true, angleError: 15,
      resolve: function () { return { damage: 3 }; },
    },
    nagatoGun: {
      name: '410mm舰炮齐射', desc: '4 发炮弹，每发 2–3 伤，散布 0–2 格，冷却 2 个自己的回合。',
      uses: Infinity, cooldown: 2, shells: 4, spread: 2, damageMin: 2, damageMax: 3, gun: true, gunTier: 4,
      resolve: function () { return { damage: 2 + Math.floor(Math.random() * 2) }; },
    },
    nassauGun: {
      name: '283mm舰炮齐射', desc: '5 发炮弹，每发 1–2 伤，散布 0–4 格，冷却 3 个自己的回合。',
      uses: Infinity, cooldown: 3, shells: 5, spread: 4, damageMin: 1, damageMax: 2, gun: true, gunTier: 3,
      resolve: function () { return { damage: 1 + Math.floor(Math.random() * 2) }; },
    },
    nassauTorpedo: {
      name: '鱼雷', desc: '先点敌方海域靠近己方的边格作为起点，再点目标格。发射 1 枚鱼雷，沿航路命中第一艘敌舰，造成 3 伤，角度误差 ±20°；命中后有 1/2 概率为哑弹，不造成伤害；5 次使用，冷却 2 个自己的回合',
      uses: 5, cooldown: 2, torpedo: true, angleError: 20, dudChance: 0.5,
      resolve: function () { return { damage: 3 }; },
    },
    suffrenGun: {
      name: '305mm舰炮齐射', desc: '2 发炮弹，每发 2 伤，散布 0–4 格，冷却 3 个自己的回合。',
      uses: Infinity, cooldown: 3, shells: 2, spread: 4, damageMin: 2, damageMax: 2, gun: true, gunTier: 3,
      resolve: function () { return { damage: 2 }; },
    },
    suffrenTorpedo: {
      name: '鱼雷', desc: '先点敌方海域靠近己方的边格作为起点，再点目标格。发射 1 枚鱼雷，沿航路命中第一艘敌舰，造成 3 伤，角度误差 ±25°；命中后有 1/2 概率为哑弹，不造成伤害；4 次使用，冷却 2 个自己的回合',
      uses: 4, cooldown: 2, torpedo: true, angleError: 25, dudChance: 0.5,
      resolve: function () { return { damage: 3 }; },
    },
    dreadnoughtTorpedo: {
      name: '鱼雷', desc: '先点敌方海域靠近己方的边格作为起点，再点目标格。发射 1 枚鱼雷，沿航路命中第一艘敌舰，造成 3 伤，角度误差 ±25°；命中后有 1/2 概率为哑弹，不造成伤害；4 次使用，冷却 2 个自己的回合',
      uses: 4, cooldown: 2, torpedo: true, angleError: 25, dudChance: 0.5,
      resolve: function () { return { damage: 3 }; },
    },
    gearingGun: {
      name: '127mm舰炮齐射', desc: '6 发炮弹，每发 0–1 伤，散布 0–2 格。',
      uses: Infinity, cooldown: 0, shells: 6, spread: 2, damageMin: 0, damageMax: 1, gun: true, gunTier: 1,
      resolve: function () { return { damage: Math.random() < 0.5 ? 0 : 1 }; },
    },
    depthCharge: {
      name: '深水炸弹', desc: '5 次，在自身 4 格内投放，保留 10 个己方回合。敌方潜艇进入以炸弹为中心的 3×3 区域即沉没。友舰移动时舰体直接压中炸弹才受伤，每枚 2 伤。引爆后移除。',
      uses: 5, cooldown: 0, depth: true,
      resolve: function () { return {}; },
    },
    gearingSonar: {
      name: '探测声呐', desc: '被动：敌方潜艇进入本舰 3 格内即被发现',
      passive: true,
      resolve: function () { return {}; },
    },
    singleTorpedo: {
      name: '单发鱼雷', desc: '潜艇发射 1 枚鱼雷（线杀伤），航程 7–10 格，沿点击方向前进，命中航路第一艘敌舰，角度误差 ±3°；7 格起每格 18% 概率自爆；命中即爆炸，3 伤；冷却 1 个自己的回合',
      uses: 3, cooldown: 1, torpedo: true, angleError: 3,
      resolve: function () { return { damage: 3 }; },
    },
    torpedo: {
      name: '鱼雷齐射',
      desc: '潜艇沿点击方向成扇形发射 3 枚鱼雷（线杀伤），三枚角度为 -15°/0°/+15°；每枚 3 伤；暴露大致位置，但可再次移动隐藏',
      uses: 1, cooldown: 0, torpedo: true, selfExpose: true, spread: 1, fan: true, angleError: 15,
      resolve: function () { return { damage: 3 }; },
    },

    dive: {
      name: '下潜', desc: '主动：仅在潜艇暴露后可用，重新隐藏并立即转移到 2 格内的安全位置；一次性',
      uses: 1, cooldown: 0, dive: true,
      resolve: function () { return {}; },
    },
    johnston: {
      name: '死战', desc: '暴露本舰位置，使敌方单体攻击和分配攻击优先瞄准本舰。持续 3 回合（含本回合），期间本舰不会沉没，结束时一次结算累计伤害。限 1 次。',
      uses: 1, cooldown: 0, guard: true,
      resolve: function () { return {}; },
    },
  };

  function skillDef(key) {
    return SKILLS[key] || null;
  }

  // 主定位在前，副定位可选。与战舰列表一致，低星通用舰可只标普通型。
  const CLASS_ROLES = {
    // 二战航母
    casablanca: ['辅助型'], taiyo: ['普通型'], longisland: ['普通型'],
    independence: ['攻击型'], shoho: ['辅助型', '攻击型'], ryuho: ['生存型'],
    sable: ['攻击型'], yorktown: ['信息型', '辅助型'], soryu: ['攻击型', '信息型'],
    hiryu: ['攻击型', '生存型'], shokaku: ['攻击型', '信息型'], arkroyal: ['攻击型', '信息型'],
    essex: ['信息型', '攻击型'], illustrious: ['生存型', '攻击型'],
    // 战列舰
    dreadnought: ['普通型'], suffren: ['普通型'], nassau: ['生存型'],
    colorado: ['攻击型'], nelson: ['生存型', '攻击型'], nagato: ['攻击型', '信息型'],
    kinggeorgev: ['信息型', '攻击型'], bismarck: ['生存型', '攻击型'], veneto: ['攻击型'],
    northcarolina: ['辅助型', '信息型'], richelieu: ['攻击型', '生存型'],
    vanguard: ['信息型', '辅助型'], iowa: ['攻击型', '辅助型'], yamato: ['攻击型', '生存型'],
    // 巡洋舰
    omaha: ['普通型'], konigsberg: ['伏击型'], dido: ['辅助型'], brooklyn: ['攻击型'],
    mogami: ['攻击型'], neworleans: ['生存型'], cleveland: ['辅助型', '信息型'],
    zara: ['生存型'], takao: ['辅助型', '攻击型'], baltimore: ['攻击型', '生存型'],
    tone: ['信息型', '辅助型'], desmoines: ['攻击型', '信息型'],
    // 驱逐舰
    wickes: ['普通型'], z1934: ['普通型'], navigatori: ['信息型'], fletcher: ['生存型'],
    kagero: ['攻击型'], tribal: ['攻击型'], benson: ['生存型', '信息型'], fubuki: ['攻击型'],
    mogador: ['攻击型', '生存型'], sumner: ['辅助型', '攻击型'], akizuki: ['辅助型', '生存型'],
    gearing: ['信息型', '辅助型'], battle: ['辅助型', '生存型'],
    // 潜艇
    uclass: ['普通型'], viia: ['攻击型'], serie600: ['伏击型'], ixc: ['封锁型'],
    i15: ['信息型'], i400: ['攻击型', '伏击型'], gato: ['信息型', '攻击型'],
    viic41: ['生存型', '伏击型'], tclass: ['封锁型', '信息型'],
    balao: ['伏击型', '生存型'], xxi: ['信息型', '生存型'],
    // 冷战早期
    casablancaCold: ['辅助型', '信息型'], commencementBay: ['辅助型', '信息型'],
    colossus: ['信息型'], independenceCold: ['攻击型'], saipanCold: ['辅助型'],
    majestic: ['辅助型', '信息型'], centaur: ['攻击型', '信息型'],
    implacable: ['生存型', '攻击型'], essex27: ['攻击型'], audacious: ['辅助型', '信息型'],
    midway: ['攻击型', '生存型'], essex125: ['攻击型'], forrestal: ['攻击型', '辅助型'],
    newYork: ['攻击型'], pennsylvania: ['攻击型', '生存型'], kinggeorgevCold: ['信息型', '攻击型'],
    northcarolinaCold: ['辅助型', '信息型'], southDakotaCold: ['生存型', '辅助型'],
    richelieuCold: ['攻击型'], vanguardCold: ['信息型', '辅助型'], iowaCold: ['攻击型', '辅助型'],
    didoCold: ['辅助型'], arethusa: ['信息型'], laGalissonniere: ['攻击型'],
    atlanta: ['辅助型', '生存型'], fiji: ['辅助型'],
    town:['攻击型','信息型'], kirov:['攻击型'], leander:['生存型'],
    clevelandCold:['辅助型','信息型'], oregonCity:['辅助型','攻击型'],
    kyndaEarly:['攻击型'],
    juneau:['辅助型','生存型'], chapayev:['信息型','攻击型'], stLouis:['攻击型'], deGrasse:['辅助型','信息型']
  };

  // 舰级与功勋舰按实际技能归类。防空包括三种手段，编队防空也涵盖舰队战斗机。
  const TAG_SKILLS = {
    '自身防空': ['aaNet', 'denseBarrage', 'shortRangeBarrage', 'aaBarrage', 'denseAA', 'closeAA', 'sanshikiAA'],
    '编队防空': ['dualPurpose', 'areaBarrage', 'localBarrage', 'vtAntiAir', 'escortCommand', 'assignedEscort','sustainedBarrage'],
    '制空': ['airPatrol', 'cabotPatrol'], // 其余战斗机按 interceptRate 自动识别
    '反潜': ['depthCharge', 'aswBeacon', 'aswPatrol', 'gannet', 'hunterKiller', 'hunterCoordination', 'gearingSonar'],
    '对海雷达': ['surfaceRadar'],
    '火控支援': ['salvoGuide', 'fireDirector', 'firstSalvoGuide', 'radarLink', 'spotting', 'steadySupport', 'flagship'],
    '掩护': ['smokeCover', 'parallelCover', 'convoyEscort', 'escortFlight'],
    '装甲': ['heavyArmor', 'armorPlate', 'lightBelt', 'bowArmor', 'turtleback', 'citadelGuard',
      'armoredHangar', 'armoredDeck', 'reinforcedDeck'],
    '机动': ['fastManeuver', 'shortMoveFire', 'sternFire', 'subSprint', 'woundedCharge', 'forwardBattery'],
    '布雷': ['subMine']
  };
  const SHIP_ROLES = ['攻击型', '信息型', '生存型', '辅助型', '伏击型', '封锁型', '普通型'];
  const SHIP_CAPABILITIES = ['防空', ...Object.keys(TAG_SKILLS), '航空侦察', '雷击','反舰导弹'];

  function buildShipTags(classKey, skills) {
    const capabilities = new Set();
    if (SHIP_CLASSES[classKey]?.category==='carrier') capabilities.add('制空');
    if (skills.some(k => SKILLS[k]?.missile)) capabilities.add('反舰导弹');
    for (const [tag, keys] of Object.entries(TAG_SKILLS)) {
      if (keys.some(k => skills.includes(k))) capabilities.add(tag);
    }
    if (skills.some(k => SKILLS[k]?.aircraftInterceptRate > 0)) capabilities.add('编队防空');
    if (skills.some(k => SKILLS[k]?.interceptRate > 0)) capabilities.add('制空');
    if (capabilities.has('制空')) capabilities.add('编队防空');
    if (capabilities.has('自身防空') || capabilities.has('编队防空')) capabilities.add('防空');
    if (skills.some(k => SKILLS[k]?.scout && !SKILLS[k].instantSearch)) capabilities.add('航空侦察');
    if (skills.some(k => SKILLS[k]?.torpedo || SKILLS[k]?.torpedoBomber)) capabilities.add('雷击');
    return Object.freeze([...(CLASS_ROLES[classKey] || ['普通型']), ...SHIP_CAPABILITIES.filter(t => capabilities.has(t))]);
  }

  // 图鉴、实战与标签使用相同的模式技能列表。
  const CASUAL_HIDDEN_SKILLS = new Set(['fastManeuver', 'shortMoveFire', 'fireDirector',
    'radarSweep', 'continuousSweep', 'sternFire', 'forwardBattery', 'woundedCharge', 'rudderHit']);
  function skillKeysForMode(def, mode) {
    const keys = def.skills?.length ? def.skills : [def.skill || def.key];
    if (mode !== 'casual') return keys;
    return [...new Set(keys.map(k => k === 'subMine' ? 'periscope' : k).filter(k => !CASUAL_HIDDEN_SKILLS.has(k)))];
  }

  function shipTagsForMode(def, mode) {
    if (mode !== 'casual') return def.tags;
    // SHIPS 的原始条目只列出专属技能，先补全继承的舰级技能。
    if (def === SHIPS[def.key]) def = fleetDef(def.key);
    return buildShipTags(def.classKey || def.key, skillKeysForMode(def, mode));
  }

  // 抽船条件示例：{all:['反潜'], any:['编队防空','火控支援'], exclude:['普通型']}。
  function matchesShipTags(def, filter, mode) {
    if (!filter) return true;
    const tags = shipTagsForMode(def, mode);
    const has = tag => tags.includes(tag);
    if (typeof filter === 'string') return has(filter);
    if (Array.isArray(filter)) return filter.every(has);
    const {all = [], any = [], exclude = []} = filter;
    return all.every(has) && (!any.length || any.some(has)) && !exclude.some(has);
  }

  for (const cls of Object.values(SHIP_CLASSES)) cls.tags = buildShipTags(cls.key, cls.skills);
  // 技能表就绪后再建船池，功勋舰只计算一次合并技能后的标签。
  const FLEET = Object.keys(SHIPS).map(key => {
    const def = fleetDef(key);
    SHIPS[key].tags = def.tags;
    return def;
  });

  // 舰级和功勋舰共用侦察配置，不能直接改写其他舰种也在使用的 SKILLS。
  // 以该时期实际放飞并执行侦察的能力为准。可航空侦察的舰型保留独立侦察技能，
  // 通过次数、冷却平衡。仅有搭载或设计预留不算，反潜或雷达也不能替代。
  const BATTLE_SCOUTS = {
    centaur: { planes: 3, cooldown: 3 },
    colossus: { planes: 2, cooldown: 2 },
    independenceCold: { planes: 1, cooldown: 3 },
    soryu: { planes: 2, cooldown: 3 },
    hiryu: { planes: 2, cooldown: 3 },
    shokaku: { planes: 2, cooldown: 2 },
    illustrious: { planes: 2, cooldown: 2 },
    arkroyal: { planes: 2, cooldown: 2 },
    essex: { planes: 3, cooldown: 2 },
  };

  // 实艇携雷量约按 3:1 折算，T 级向上取整以支持两次完整齐射。
  // 单发和齐射共用本艇库存，独立装填。齐射的可用次数由剩余枚数决定。
  const subLoadouts = {
    uclass:   { ammo:3, single:2 },
    viia:     { ammo:4, single:2, salvo:3 },
    serie600: { ammo:4, single:2, salvo:3 },
    ixc:      { ammo:7, single:1 },
    i15:      { ammo:6, single:1 },
    i400:     { ammo:7, single:1 },
    viic41:   { ammo:5, single:1 },
    tclass:   { ammo:6, single:1, salvo:2 },
    xxi:      { ammo:8, single:0 },
    gato:     { ammo:8, single:1, salvo:3 },
    balao:    { ammo:8, single:1 },
  };

  function torpedoBonus(round = 1, mode) {
    return Math.floor((INITIAL_GAP - engagementGap(round,mode)) / 5);
  }

  function surfaceTorpedoRange(def, round = 1, mode) {
    const bonus = torpedoBonus(round,mode);
    return {
      risk: (Number(def?.torpedoSelfDestructAt) || 7) + bonus,
      max: (Number(def?.torpedoRange) || 20) + bonus
    };
  }

  function skillForMode(def, sk, mode, round = 1) {
    if (sk === SKILLS.operatorGuidance && mode === 'casual') {
      return {...sk,desc:'搜索到多艘敌舰时，由你指定其中一艘。导弹命中率 85%，目标在航空侦察中被发现时提高至 100%。'};
    }
    if (sk === SKILLS.wakeWatch && mode === 'casual') {
      return {...sk, desc:'鱼雷机可攻击未发现目标的海域。普通轰炸仍需瞄准已发现目标。'};
    }
    const skills = def && def.skills || [];
    const model = def && (def.classKey || def.key);
    if (model === 'saipanCold' && sk === SKILLS.yorktownBomb) {
      return {...sk, cooldown: 3, desc: '2 架飞机各投 1 枚炸弹，散布 0–1 格，每枚 3 伤。只能轰炸已发现目标，冷却 3 个己方回合。'};
    }
    if (model === 'commencementBay' && sk === SKILLS.aswBeacon) {
      return {...sk, uses: 2, cooldown: 3, buoyRounds: 3,
        desc: '在己方海域投放反潜信标，持续 3 个回合（含投放当轮）。持续标记 5×5 范围内的敌艇。限 2 次，冷却 3 个己方回合。'};
    }
    const load = subLoadouts[model];
    if (load && (sk === SKILLS.singleTorpedo || sk === SKILLS.torpedo)) {
      const salvo = sk === SKILLS.torpedo;
      const cost = salvo ? 3 : 1;
      const uses = salvo && !load.salvo ? 0 : Math.floor(load.ammo / cost);
      const cooldown = (salvo ? load.salvo : load.single) || 0;
      const pattern = salvo ? '扇形发射 3 枚（−15° / 0° / +15°）' : '发射 1 枚，角度误差 ±3°';
      const shared = load.salvo ? '单发与齐射共用 ' + load.ammo + ' 枚鱼雷，分别装填。' : '';
      const cd = cooldown && uses > 1 ? '冷却 ' + cooldown + ' 个自己的回合。' : '';
      return {...sk, uses, cooldown:uses > 1 ? cooldown : 0, cost, ammo:load.ammo,
        desc:pattern + '，每枚 3 伤，最远 10 格，第 7 格起每格有 18% 概率自爆。发射后暴露大致位置。' + shared + cd};
    }
    if (model === 'iowa' && sk === SKILLS.heavyArmor) {
      return { ...sk, desc: '每发来袭炮弹有 35% 概率减伤 1，最低为 0。' };
    }
    if (model === 'dido' && sk === SKILLS.dualPurpose) {
      return { ...sk, desc: '掩护与本舰相邻的其他友舰（含斜角），使来袭轰炸散布增加 1 格，机载鱼雷偏差增加 5°。仅干扰，同类不叠加。' };
    }
    if (model === 'zara' && sk === SKILLS.heavyArmor) {
      return { ...sk, desc: '单发基础伤害上限为 1 的舰炮有 75% 概率减伤 1，其他舰炮有 25% 概率减伤 1，最低为 0。' };
    }
    if (model === 'clevelandCold' && sk === SKILLS.vtAntiAir) {
      return {...sk, name:'优先 VT 防空', desc:'保护其他友舰。每批攻击或侦察友舰的首架敌机有 20% 概率被击落，其余各 10%。轰炸散布增加 1 格，机载鱼雷偏差增加 5°。'};
    }
    if (model === 'cleveland' && sk === SKILLS.vtAntiAir) {
      return { ...sk, desc: '保护其他友舰，来袭轰炸散布增加 1 格，机载鱼雷角度偏差增加 5°。每架敌机有 20% 概率被击落。多区侦察只拦截首个覆盖友舰的区域。' };
    }
    if (skills.includes('hunterKiller')) {
      if (sk === SKILLS.depthCharge) return { ...sk, uses: 7, desc: sk.desc.replace('5 次', '7 次') };
    }



    if (def && sk?.torpedo && ['destroyer','cruiser','battleship'].includes(def.category)) {
      if (skills.includes('specialType')) {
        sk = { ...sk, cooldown: Math.max(0, sk.cooldown - 1), desc: sk.desc.replace('，冷却 1 个自己的回合', '') };
      }
      const {risk,max} = surfaceTorpedoRange(def,round,mode);
      const text = sk.desc.replace(/。?$/, '。');
      return {...sk, desc:text + '按直线距离计算，第 ' + risk + ' 格起有自爆风险，最远 ' + max + ' 格。'};
    }
    if (def && sk === SKILLS.surfaceRadar) {
      const when = mode === 'casual' ? '开局一次' : '每 ' + def.radarEvery + ' 个自己的回合';
      const bonus = mode === 'battle'
        ? '敌舰连续 3、5、8 个敌方回合未移动时，其舰体各格被选中的概率分别升至原来的 1.25、1.5、2 倍。实际移动后重新计时，原地转向不重置。' : '';
      return Object.assign({}, sk, { descByMode: null, desc: when + '，自动搜索敌方海域 ' + def.radarCells + ' 格，不消耗技能点。' + bonus });
    }
    if (mode !== 'battle' || !sk || !sk.scout || sk.sensor || !def || def.category !== 'carrier') return sk;
    const config = BATTLE_SCOUTS[def.classKey || def.key];
    const planes = config ? config.planes : 1;
    const cooldown = config ? config.cooldown : sk.cooldown;
    const targets = planes === 1 ? '侦察指定位置' :
      '首架侦察指定位置，另 ' + (planes - 1) + ' 架各侦察一个随机位置';
    const desc = '出动 ' + planes + ' 架侦察机。' + targets +
      '。每架覆盖 3×3 区域，持续 2 个自己的回合，敌舰进入时立即被发现。不限次数，冷却 ' + cooldown + ' 个自己的回合。';
    return Object.assign({}, sk, { uses: Infinity, planes: planes, cooldown: cooldown,
      desc: desc, descByMode: Object.assign({}, sk.descByMode, { battle: desc }) });
  }

  // 一批飞机共用防空配置，每架独立判定。同名技能只算一次。
  // 以防守方海域边界为 0 格。没有标注距离的出击会入图，常规炮火只覆盖图内。
  function canReachAircraft(defense, attack, jet = isJetFlight(attack)) {
    const weapon = typeof defense === 'string' ? SKILLS[defense] : defense;
    const flight = typeof attack === 'string' ? SKILLS[attack] : attack;
    if (jet && (weapon?.fighterType || weapon?.interceptRate) && weapon.fighterType !== 'jet') return false;
    return (weapon?.airReach || 0) >= (flight?.standoffDistance || 0);
  }

  // 常驻巡逻数、每批护航数、全损后停飞回合、机种与海域外拦截距离。
  // 数值是游戏编队规模，不等同于历史搭载架数。功勋舰继承舰级。
  const FIGHTER_WINGS = {
    longisland:[1,1,4], casablanca:[1,1,3], taiyo:[1,1,4],
    shoho:[1,1,3], ryuho:[2,1,3], sable:[1,1,4], independence:[2,1,2],
    soryu:[2,2,3], hiryu:[2,2,3], yorktown:[3,2,2], arkroyal:[3,2,3],
    illustrious:[2,2,2], shokaku:[3,3,3], essex:[4,3,2],
    casablancaCold:[1,1,3], commencementBay:[2,1,3], colossus:[2,1,3],
    independenceCold:[2,1,2], majestic:[2,2,3], implacable:[3,2,2],
    saipanCold:[2,1,2,'jet',1], centaur:[2,2,2,'jet',1],
    essex27:[3,2,2,'jet',1], audacious:[3,2,2,'jet',2],
    midway:[4,3,2,'jet',2], essex125:[4,3,2,'jet',2], forrestal:[5,3,1,'jet',3]
  };

  function fighterWing(ship) {
    if (typeof ship==='string') ship=fleetDef(ship);
    if (ship?.category!=='carrier') return null;
    const [size,escort,delay,fighterType='piston',airReach=0]=FIGHTER_WINGS[ship.classKey||ship.key]||[1,1,3];
    const specialist=ship.skills.some(k=>k==='airPatrol'||SKILLS[k]?.interceptRate);
    return {size,escort,delay,fighterType,airReach,rate:specialist?0.45:0.35};
  }

  // 战报中每批仅首条记载巡逻损失。按舰号回放，重复同步或重连不会重复扣机。
  function fighterStatus(key, side, shots, tick) {
    const wing=fighterWing(key);
    if (!wing) return null;
    let left=wing.size, ready=0;
    for (const s of shots) {
      if (!s.airBattle || s.by===side || s.at>tick) continue;
      const losses=s.airBattle.losses.filter(k=>k===key).length;
      if (!losses || s.at<ready) continue;
      if (!left) left=wing.size;
      left=Math.max(0,left-losses);
      if (!left) ready=s.at+2*(wing.delay+1);
    }
    if (!left && tick>=ready) left=wing.size;
    const cooldown=left?0:Math.ceil((ready-tick)/2);
    // 同轮的护航编队在双方攻击前就已起飞，不受本轮后结算的巡逻损失影响。
    const escorts=cooldown && cooldown<=wing.delay?0:wing.escort;
    return {...wing,left,cooldown,escorts};
  }

  function fighterBattle(board, prior, history, side, attacker, attack, planes, tick, random=Math.random) {
    const offense=fighterStatus(attacker,side==='host'?'guest':'host',history,tick);
    const escorts=offense?.escorts||0, losses=[], stops=[];
    const sunk=sunkKeys(board,prior);
    const patrol=[];
    for (const ship of board) {
      if (ship.ghost || sunk.has(ship.key)) continue;
      const wing=fighterStatus(ship.key,side,prior,tick);
      if (!wing?.left || !canReachAircraft(wing,attack)) continue;
      for (let n=0;n<wing.left;n++) patrol.push({key:ship.key,wing});
    }
    // 洗牌避免列表靠前的航母总是先受损。每架护航机至多挑战一架巡逻机。
    for (let i=patrol.length-1;i>0;i--) {
      const j=Math.min(i,Math.floor(random()*(i+1)));
      [patrol[i],patrol[j]]=[patrol[j],patrol[i]];
    }
    const survivors=[], encounters=[];
    let available=escorts;
    for (const fighter of patrol) {
      const jet=fighter.wing.fighterType==='jet';
      if (available && (!jet || offense.fighterType==='jet')) {
        available--;
        fighter.encounter={key:fighter.key,down:false,pick:-1};
        encounters.push(fighter.encounter);
        if (random()<(offense.fighterType==='jet'&&!jet?0.6:0.4)) {
          fighter.encounter.down=true;
          losses.push(fighter.key);
          continue;
        }
      }
      survivors.push(fighter);
    }
    // 每架巡逻机只出手一次。同批优先分配不同目标，单机最多遭遇两次拦截。
    if (planes && survivors.length) {
      const start=Math.min(planes-1,Math.floor(random()*planes));
      for (let i=0;i<Math.min(survivors.length,planes*2);i++) {
        const index=(start+i)%planes, {key,wing}=survivors[i];
        if (!stops[index] && random()<wing.rate) {
          stops[index]=key;
          if (survivors[i].encounter) survivors[i].encounter.pick=index;
        }
      }
    }
    return {escorts,losses,stops,encounters};
  }

  // 只在防守端调用。先锁定按移动前的格子找舰号，先射后导按移动后的舰体找接触格。
  function missileTargets(weapon, aim, board, prior, beforeMove = board) {
    const [r,c] = aim;
    if (!inBounds(r,c) || !['lock','search'].includes(weapon.missile)) return [];
    const locked = weapon.missile === 'lock';
    const lockKey = locked && beforeMove[shipAt(beforeMove,r,c)]?.key;
    const sunk = sunkKeys(board,prior);
    const targets = [];
    for (const ship of board) {
      if (ship.ghost || sunk.has(ship.key) || (locked && ship.key !== lockKey)) continue;
      let nearest = null;
      for (const [y,x] of cellsOfShip(ship)) {
        if (!locked && Math.max(Math.abs(y-r),Math.abs(x-c)) > (weapon.searchRadius ?? 1)) continue;
        const distance = (y-r)**2 + (x-c)**2;
        if (!nearest || distance < nearest.distance) nearest = {key:ship.key,r:y,c:x,distance};
      }
      if (nearest) targets.push(nearest);
    }
    return targets.sort((a,b) => a.distance-b.distance || a.r-b.r || a.c-b.c);
  }

  // 反舰导弹发射后按弹体单独判定。防御距离从舰体量到来袭弹所在格，不沿用对飞机的概率。
  function interceptMissile(board, prior, r, c) {
    const sunk = sunkKeys(board, prior || []);
    for (const ship of board) {
      if (ship.ghost || sunk.has(ship.key)) continue;
      for (const key of (fleetDef(ship.key) || ship).skills || []) {
        const sk = SKILLS[key];
        if (!(sk?.missileInterceptRate > 0)) continue;
        if (cellsOfShip(ship).some(([y,x]) => Math.max(Math.abs(y-r), Math.abs(x-c)) <= (sk.missileReach || 0)) &&
            Math.random() < sk.missileInterceptRate) return key;
      }
    }
    return '';
  }

  function airDefense(board, prior, r, c, attack) {
    const sunk = sunkKeys(board, prior || []);
    const idx = shipAt(board, r, c);
    const target = idx < 0 ? null : board[idx];
    const aircraftWeapons = new Set();
    let assigned = false, focused = false, area = false, adjacent = false, dual = false, priorityVT = false, openingVT = false;
    const self = new Set(), allies = new Set();
    for (const ship of board) {
      if (ship.ghost || sunk.has(ship.key)) continue;
      const def = fleetDef(ship.key) || ship;
      const skills = (def.skills || []).filter(k => canReachAircraft(k,attack));
      for (const k of skills) if (SKILLS[k]?.aircraftInterceptRate > 0) aircraftWeapons.add(k);
      if (target && target !== ship) {
        if (def.classKey === 'cleveland' && skills.includes('vtAntiAir')) priorityVT = true;
        if (def.classKey === 'clevelandCold' && skills.includes('vtAntiAir')) openingVT = true;
        if (skills.includes('dualPurpose')) {
          if (def.classKey === 'dido') {
            adjacent ||= cellsOfShip(ship).some(([y,x]) => cellsOfShip(target).some(([a,b]) => Math.max(Math.abs(y-a),Math.abs(x-b)) <= 1));
          } else dual = true;
        }
        if (ship.escortTarget === target.key && skills.includes('escortCommand')) focused = true;
        if (ship.escortTarget === target.key && skills.includes('assignedEscort')) assigned = true;
        if (skills.includes('areaBarrage')) {
          area ||= cellsOfShip(ship).some(([y,x]) => cellsOfShip(target).some(([a,b]) => Math.max(Math.abs(y-a),Math.abs(x-b)) <= 3));
        }
        if (skills.includes('localBarrage')) {
          area ||= cellsOfShip(ship).some(([y,x]) => Math.max(Math.abs(y-r),Math.abs(x-c)) <= 3);
        }
      }
      const set = ship === target ? self : allies;
      for (const k of skills) set.add(k);
    }
    const net = self.has('aaNet');
    const liveTarget = !!target && !target.ghost && !sunk.has(target.key);
    return {
      attack, aircraftWeapons, vt: liveTarget && allies.has('vtAntiAir'), priorityVT, openingVT, net: net,
      sustained: liveTarget && (self.has('sustainedBarrage') || allies.has('sustainedBarrage')),
      sanshiki: liveTarget && self.has('sanshikiAA'),
      assigned: liveTarget && assigned, focused, area: liveTarget && area, escort: liveTarget && allies.has('escortCommand'),
      close: self.has('closeAA'), dense: self.has('denseAA'),
      fixed: net || self.has('denseBarrage') || self.has('shortRangeBarrage'), barrage: self.has('aaBarrage'),
      adjacent: liveTarget && adjacent, dual: liveTarget && dual
    };
  }

  // 按本次出击的机型判定。二战及未标注的舰载机默认按活塞机处理。
  function isJetFlight(attack) {
    return (typeof attack === 'string' ? SKILLS[attack] : attack)?.jet === true;
  }

  function airInterference(aa, torpedo, planeIndex = 0, sanshiki = false) {
    // 此处只结算传统炮火，烟幕及后续电子干扰独立计算。
    if (!canReachAircraft(null,aa.attack) || isJetFlight(aa.attack)) return 0;
    return (sanshiki ? 2 : 0) + Number(!!aa.fixed) + Number(!!aa.vt) + (aa.sustained && planeIndex >= 2 ? 1 : 0) + (aa.escort ? 1 : 0) + (aa.area ? 1 : 0) +
      Number(!!aa.barrage && Math.random() < 0.5) + Number(!!aa.adjacent || (!!aa.dual && Math.random() < 0.3));
  }

  // 大黄蜂沿用布尔值，其他制空技能携带出动舰的编号以便逐舰扣次。
  function patrolSkill(source) {
    if (typeof source !== 'string') return 'airPatrol';
    return fleetDef(source)?.skills.find(k => SKILLS[k]?.interceptRate) || 'airPatrol';
  }

  function patrolIntercepts(patrol, attack, jet) {
    return patrol && canReachAircraft(patrolSkill(patrol),attack,jet) &&
      Math.random() < (SKILLS[patrolSkill(patrol)].interceptRate ?? 0.5);
  }

  // 各类防空武器的对喷气机倍率。新武器可按型号独立设置绝对击落率。
  const JET_AA_FACTOR = { conventional: 0.2, radarGun: 0.6, ciws: 1, missile: 1 };
  function aircraftKillRoll(rate, jet, type = 'conventional', jetRate) {
    const chance = jet ? (jetRate ?? rate * (JET_AA_FACTOR[type] ?? 1)) : rate;
    return Math.random() < chance;
  }

  function aircraftWeaponHit(weapons, jet) {
    for (const key of weapons || []) {
      const w = SKILLS[key];
      if (aircraftKillRoll(w.aircraftInterceptRate, jet, w.aaType ?? 'missile', w.jetInterceptRate)) return key;
    }
    return '';
  }

  function airIntercept(aa, patrol, sanshiki, jet = isJetFlight(aa.attack), batch = aa) {
    if (patrolIntercepts(patrol,aa.attack,jet)) return patrolSkill(patrol);
    const weapon = aircraftWeaponHit(aa.aircraftWeapons, jet);
    if (weapon) return weapon;
    if (!canReachAircraft(null,aa.attack)) return '';
    const roll = rate => aircraftKillRoll(rate, jet);
    if (aa.vt) {
      const first = aa.openingVT && !batch.openingVTUsed;
      if (first) batch.openingVTUsed = true;
      if (roll(aa.priorityVT || first ? 0.2 : 0.1)) return 'vt';
    }
    if (aa.assigned && roll(0.2)) return 'assignedEscort';
    if (aa.escort && roll(aa.focused ? 0.4 : 0.15)) return 'escortCommand';
    if (aa.net && roll(0.2)) return 'aaNet';
    if (aa.close && roll(0.1)) return 'closeAA';
    if (aa.dense && roll(0.15)) return 'denseAA';
    if (sanshiki && roll(0.2)) return 'sanshiki';
    return '';
  }

  function scoutCoverage(board, prior, zones) {
    const sunk = sunkKeys(board, prior);
    const ships = board.filter(s => !s.ghost && !sunk.has(s.key)).map(s => ({
      key: s.key, escortTarget: s.escortTarget, skills: (fleetDef(s.key) || s).skills || [], cells: cellsOfShip(s)
    }));
    const targets = zones.map(zone => ships.filter(s => s.cells.some(p =>
      zone.cells.some(q => p[0] === q[0] && p[1] === q[1]))));
    return { ships, targets };
  }

  // 每架只检查自己的侦察区，空海域不触发任何拦截。
  function scoutAirDefense(board, prior, zones, defense, coverage = scoutCoverage(board, prior, zones)) {
    const { ships, targets } = coverage;
    const attack = defense.attack;
    const jet = isJetFlight(attack);
    const weapons = new Set(ships.flatMap(ship => ship.skills.filter(k =>
      SKILLS[k]?.aircraftInterceptRate > 0 && canReachAircraft(k,attack))));
    const vt = ships.filter(s => s.skills.includes('vtAntiAir'));
    const priority = vt.filter(s => fleetDef(s.key)?.classKey === 'cleveland');
    const opening = vt.filter(s => fleetDef(s.key)?.classKey === 'clevelandCold');
    const regular = vt.filter(s => !priority.includes(s));
    let priorityUsed = false, openingUsed = false;
    const assigned = ships.filter(s => s.skills.includes('assignedEscort'));
    const escorts = ships.filter(s => s.skills.includes('escortCommand'));
    return zones.filter((zone, i) => {
      const covered = targets[i];
      if (!covered.length) return true;
      if (defense.cabot && canReachAircraft('cabotPatrol',attack)) return false;
      if (patrolIntercepts(defense.patrol,attack)) return false;
      if (aircraftWeaponHit(weapons, jet)) return false;
      if (!canReachAircraft(null,attack)) return true;
      if (defense.sanshiki && covered.some(s => s.skills.includes('sanshikiAA')) && aircraftKillRoll(0.2,jet)) return false;
      if (airIntercept({
        attack,
        net: covered.some(s => s.skills.includes('aaNet')),
        assigned: assigned.some(e => covered.some(s => s.key !== e.key && s.key === e.escortTarget)),
        focused: escorts.some(e => covered.some(s => s.key === e.escortTarget)),
        escort: escorts.some(e => covered.some(s => s.key !== e.key)),
        close: covered.some(s => s.skills.includes('closeAA')),
        dense: covered.some(s => s.skills.includes('denseAA'))
      })) return false;
      const protects = v => covered.some(s => s.key !== v.key);
      const first = !openingUsed && opening.some(protects);
      if (first) openingUsed = true;
      if (first || (!priorityUsed && priority.some(protects))) {
        if (priority.some(protects)) priorityUsed = true;
        if (aircraftKillRoll(0.2,jet)) return false;
      } else if (regular.some(protects) && aircraftKillRoll(0.1,jet)) return false;
      return true;
    });
  }

  function scoutZonesFor(r, c, planes, size = 3) {
    if (!inBounds(r, c)) return [];
    if (size > 3) {
      const start = n => Math.max(0,Math.min(SIZE-size,n-Math.floor((size-1)/2)));
      const top = start(r), left = start(c);
      const cells = Array.from({length:size*size},(_,i)=>[top+Math.floor(i/size),left+i%size]);
      return [{r,c,cells}];
    }
    const centers = [[r, c]];
    // 从内圈抽取，保证附加区域完整，且同批的侦察区不重叠。
    while (centers.length < planes) {
      const options = [];
      for (let i = 1; i < SIZE - 1; i++) {
        for (let j = 1; j < SIZE - 1; j++) {
          if (centers.every(p => Math.abs(i - p[0]) > 2 || Math.abs(j - p[1]) > 2)) options.push([i, j]);
        }
      }
      if (!options.length) break;
      centers.push(options[Math.floor(Math.random() * options.length)]);
    }
    return centers.map(function (center) {
      const cells = [];
      for (let i = center[0] - 1; i <= center[0] + 1; i++) {
        for (let j = center[1] - 1; j <= center[1] + 1; j++) {
          if (inBounds(i, j)) cells.push([i, j]);
        }
      }
      return { r: center[0], c: center[1], cells: cells };
    });
  }

  function skillUses(key) {
    const sk = SKILLS[key];
    if (!sk) return 0;
    if (sk.uses === Infinity) return Infinity;
    return sk.uses == null ? 3 : Math.max(0, Number(sk.uses) || 0);
  }

  // 从船池里抽 count 艘（自己这边不重复）。
  function drawFleet(count, pool) {
    const src = (pool || FLEET).slice();
    const n = Math.min(Math.max(0, Number(count) || DRAFT_SIZE), src.length);
    for (let i = src.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = src[i];
      src[i] = src[j];
      src[j] = t;
    }
    return src.slice(0, n).map(function (d) {
      return Object.assign({}, d);
    });
  }

  // 固定编成：1 航母、1 战列舰、1 潜艇、2 巡洋舰、2 驱逐舰。
  function fixedFleet(pool) {
    const src = (pool || FLEET).slice();
    const take = function (category, count) {
      const list = src.filter(function (d) { return d.category === category; });
      for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const t = list[i];
        list[i] = list[j];
        list[j] = t;
      }
      return list.slice(0, count);
    };
    return []
      .concat(take('carrier', 1), take('battleship', 1), take('submarine', 1),
        take('cruiser', 2), take('destroyer', 2))
      .map(function (d) { return Object.assign({}, d); });
  }

  function inBounds(r, c) {
    return r >= 0 && r < SIZE && c >= 0 && c < SIZE;
  }

  function linePath(r0, c0, r1, c1) {
    const out = [];
    let r = r0;
    let c = c0;
    const dr = Math.abs(r1 - r0);
    const dc = Math.abs(c1 - c0);
    const sr = r0 < r1 ? 1 : -1;
    const sc = c0 < c1 ? 1 : -1;
    let err = dr - dc;
    for (let guard = 0; guard < SIZE * 3; guard++) {
      if (inBounds(r, c)) out.push([r, c]);
      if (r === r1 && c === c1) break;
      const e2 = 2 * err;
      if (e2 > -dc) { err -= dc; r += sr; }
      if (e2 < dr) { err += dr; c += sc; }
    }
    return out;
  }

  function cellKey(r, c) {
    return r + ',' + c;
  }

  /** 舰艇占据的所有格子，返回 [[r,c], ...] */
  function cellsOfShip(ship) {
    const out = [];
    // 突入舰等独立于棋盘保存的单位只有标识、坐标和方向。
    const def = ship.len == null ? fleetDef(ship.key) : null;
    const w = Math.max(1, Number(ship.width ?? def?.width) || 1);
    const len = ship.len ?? def?.len;
    for (let i = 0; i < len; i++) {
      for (let k = 0; k < w; k++) {
        out.push(ship.dir === 'v' ? [ship.r + i, ship.c + k] :
      (ship.dir === 'u' ? [ship.r - i, ship.c + k] :
        (ship.dir === 'l' ? [ship.r + k, ship.c - i] : [ship.r + k, ship.c + i])));
      }
    }
    return out;
  }

  function shipAt(ships, r, c) {
    for (let i = 0; i < ships.length; i++) {
      if (ships[i].ghost || ships[i].fixed) continue;
      const cells = cellsOfShip(ships[i]);
      for (let j = 0; j < cells.length; j++) {
        if (cells[j][0] === r && cells[j][1] === c) return i;
      }
    }
    return -1;
  }

  /**
   * 能否把 ship 放到当前布局里。
   * ignoreIndex 用于「拿起已放置的舰艇再移动」。
   */
  function canPlace(ships, ship, ignoreIndex) {
    if (!ship || (ship.dir !== 'h' && ship.dir !== 'v')) return false;
    if (!Number.isInteger(ship.r) || !Number.isInteger(ship.c)) return false;
    const len = ship.len || (fleetDef(ship.key) || {}).len;
    const width = Math.max(1, Number(ship.width) || (fleetDef(ship.key) || {}).width || 1);
    if (!len) return false;
    const endR = ship.dir === 'v' ? ship.r + len - 1 : ship.r + width - 1;
    const endC = ship.dir === 'h' ? ship.c + len - 1 : ship.c + width - 1;
    if (ship.r < 0 || ship.c < 0 || endR >= SIZE || endC >= SIZE) return false;

    const used = new Set();
    for (let i = 0; i < (ships || []).length; i++) {
      if (i === ignoreIndex) continue;
      const cells = cellsOfShip(ships[i]);
      for (let j = 0; j < cells.length; j++) used.add(cellKey(cells[j][0], cells[j][1]));
    }
    const cells = cellsOfShip(Object.assign({}, ship, { len: len, width: width }));
    for (let j = 0; j < cells.length; j++) {
      if (used.has(cellKey(cells[j][0], cells[j][1]))) return false;
    }
    return true;
  }

  /**
   * 校验整支舰队：数量与船池一致、型号齐全、位置合法、互不重叠。
   * fleet 是本局编成的船（不传则用默认 7 艘）。
   */
  function validateFleet(ships, fleet) {
    const expected = fleet || FLEET;
    if (!Array.isArray(ships) || ships.length !== expected.length) {
      return '需要放置全部 ' + expected.length + ' 艘舰艇';
    }
    const seen = {};
    const allowed = {};
    expected.forEach(function (d) { allowed[d.key] = true; });
    for (let i = 0; i < ships.length; i++) {
      const s = ships[i];
      const def = fleetDef(s.key);
      if (!def) return '存在未知舰艇型号：' + s.key;
      if (!allowed[s.key]) return '本局舰队里没有：' + def.name;
      if (seen[s.key]) return '舰艇重复：' + def.name;
      seen[s.key] = true;
      const normalized = Object.assign({}, s, { len: def.len, width: def.width });
      if (!canPlace(ships, normalized, i)) return def.name + ' 的位置不合法';
    }
    return null;
  }

  /** 随机摆一整支舰队；不传 fleet 时用默认 7 艘 */
  function randomFleet(fleet) {
    const defs = fleet || FLEET;
    for (let attempt = 0; attempt < 500; attempt++) {
      const ships = [];
      let ok = true;
      for (let i = 0; i < defs.length; i++) {
        const def = defs[i];
        let placed = false;
        for (let k = 0; k < 400; k++) {
          const dir = Math.random() < 0.5 ? 'h' : 'v';
          const w = Math.max(1, def.width || 1);
          const maxR = dir === 'v' ? SIZE - def.len : SIZE - w;
          const maxC = dir === 'h' ? SIZE - def.len : SIZE - w;
          const cand = {
            key: def.key, name: def.name, len: def.len, width: w, hp: def.hp,
            classKey: def.classKey, className: def.className,
            damage: def.damage, art: def.art, skill: def.skill,
            r: Math.floor(Math.random() * (maxR + 1)),
            c: Math.floor(Math.random() * (maxC + 1)),
            dir: dir,
          };
          if (canPlace(ships, cand)) {
            ships.push(cand);
            placed = true;
            break;
          }
        }
        if (!placed) { ok = false; break; }
      }
      if (ok) return ships;
    }
    // 理论上到不了这里；兜底：每艘船各占一行，一定合法
    return defs.map(function (def, i) {
      return {
        key: def.key, name: def.name, len: def.len, width: Math.max(1, def.width || 1), hp: def.hp,
        classKey: def.classKey, className: def.className,
        damage: def.damage, art: def.art, skill: def.skill,
        r: i * 2, c: 0, dir: 'h',
      };
    });
  }

  function applySurvival(game, incoming) {
    const side = game.turn === 'host' ? 'guest' : 'host';
    const state = game.survival && game.survival[side];
    const now = Number(game.turnCount) || 0;
    // 同步规划时防御技能先于本轮攻击生效，覆盖本轮及后两轮。
    if (!state || !(game.sim ? now >= state.castAt && now < state.castAt + 6 :
        now > state.castAt && now <= state.castAt + 6)) return;
    const hits = incoming.filter(s => s.by === game.turn && s.hit && s.ship === 'ryuho');
    if (!hits.length) return;
    hits.forEach(s => { s.at = now; });
    if (state.triggeredAt !== now && !hits.some(s => s.sunk || s.damage >= fleetDef('ryuho').hp)) return;
    state.triggeredAt = now;
    const hp = fleetDef('ryuho').hp;
    let previous = 0;
    game.shots.forEach(function (s) {
      if (s.by !== game.turn || !s.hit || s.ship !== 'ryuho') return;
      if (s.at !== now) previous += Math.max(0, Number(s.dmg) || 0);
      else {
        s.dmg = 0;
        s.damage = previous;
        s.hp = hp - previous;
        s.sunk = s.allSunk = false;
        s.cells = null;
        s.survived = true;
      }
    });
    incoming.forEach(s => { s.allSunk = false; });
  }

  // 以整轮开火前的记录判定首次，避免第二架飞机提前消耗被动。
  function ignoresBonus(prior, key) {
    return key === 'formidable' && !(prior || []).some(s =>
      s.ship === key && s.hit && !s.dud && !s.intercepted && s.skill !== 'burn' && !s.friendlyFire);
  }

  function swordfishActive(prior, attacker, skill) {
    return attacker === 'illustrious' && skill === 'illustriousBomb' &&
      !(prior || []).some(s => s.attacker === attacker && s.skill === skill);
  }

  function tarantoReady(game, side) {
    if (!game || game.turn !== side || game.phase !== 'battle') return false;
    const waves = game.shots.filter(s => s.by === side && s.skill === 'taranto');
    let start = waves.length - 1;
    while (start >= 0 && waves[start].primary === false) start--;
    // 同时开火后才能知道击沉结果，免费追击留给紧接着的一轮规划。
    if (start < 0 || waves[start].at !== game.turnCount - (game.sim ? 2 : 0)) return false;
    const first = game.shots.indexOf(waves[start]);
    return waves.slice(start).some(s => s.ship && s.sunk && !s.dud && !s.intercepted &&
      !game.shots.slice(0, first).some(old => old.by === side && old.ship === s.ship && old.sunk));
  }

  // 分摊记在原命中记录上，不额外生成一发炮弹，也不泄露护航舰坐标。
  function carrierDefenses(board, prior, shots, shield) {
    const escort = board.some(s => s.key === 'indomitable' && !s.ghost);
    if (!escort && !shield) return;
    const totals = damageByShip(board, prior);
    let lost = prior.some(s => s.escortEnded) ? 5 : (totals.indomitable || 0);
    let transferred = false;
    let shieldReady = shield && !prior.some(s => s.shieldUsed);
    const changed = new Set();
    for (const s of shots) {
      if (!s.hit || !s.ship || s.dud || s.intercepted || s.guardBlocked || s.ghost) continue;
      const key = s.ship;
      const target = board.find(t => t.key === key);
      if (!target || totals[key] >= hpOf(target)) continue;
      const activeBefore = escort && lost < 5;
      if (s.dmg > 0 && key === 'illustrious' && shieldReady) {
        shieldReady = false;
        s.shieldUsed = true;
        s.dmg = Math.min(1, s.dmg);
        changed.add(key);
      }
      if (escort && !transferred && lost < 5 && key !== 'indomitable' &&
          s.dmg > 0 && !s.friendlyFire && !s.selfFire && s.skill !== 'burn') {
        s.dmg--;
        s.escorted = true;
        transferred = true;
        lost++;
        totals.indomitable++;
        changed.add(key);
        changed.add('indomitable');
      }
      if (key === 'indomitable') lost += Number(s.dmg) || 0;
      if (activeBefore && lost >= 5) s.escortEnded = true;
      totals[key] += Number(s.dmg) || 0;
      if (!changed.has(key)) continue;
      s.damage = totals[key];
      s.hp = Math.max(0, hpOf(target) - s.damage);
      s.sunk = s.hp === 0;
      s.cells = s.sunk ? cellsOfShip(target) : null;
    }
    if (changed.size) {
      const over = board.length > 0 && board.every(t => !t.ghost && totals[t.key] >= hpOf(t));
      shots.forEach(s => { s.allSunk = over; });
    }
  }

  // 伤害按命中时的舰船归属累加，护航代受伤害不改变原目标的命中位置。
  function damageByShip(ships, priorShots) {
    const dmg = {};
    const byKey = {};
    (ships || []).forEach(function (s) { dmg[s.key] = 0; byKey[s.key] = s; });
    (priorShots || []).forEach(function (s) {
      if (!s || !s.hit) return;
      if (s.escorted && byKey.indomitable) dmg.indomitable++;
      const dealt = s.dmg == null ? 1 : Number(s.dmg);
      if (!Number.isFinite(dealt) || dealt <= 0) return;
      // 优先按炮弹记录里的 ship（命中时记下的舰船 key）归属 —— 舰船移动换格之后旧伤害仍算在它头上。
      // 旧记录 / 没带 ship 的按落点坐标归属（向后兼容）。
      let key = '';
      if (s.ship) {
        // 被替换的舰船已离场，旧伤不能按坐标转给新舰。
        if (!byKey[s.ship]) return;
        key = s.ship;
      } else {
        const r = Number(s.r);
        const c = Number(s.c);
        if (!Number.isInteger(r) || !Number.isInteger(c)) return;
        const idx = shipAt(ships, r, c);
        // 无舰船标识的旧版记录只适用于开局舰船。
        if (idx >= 0 && ships[idx].joinedAt == null) key = ships[idx].key;
      }
      if (key) dmg[key] = (dmg[key] || 0) + dealt;
    });
    // 投降不产生炮弹记录，也不改变命中率。
    for (const ship of ships || []) if (ship.scuttled) dmg[ship.key] = hpOf(ship);
    return dmg;
  }

  /** 移动消耗的行动点：驱逐 1 / 巡洋 2 / 战列 3 / 航母 3 / 潜艇 1（与距离无关）。
   *  型号可用 moveCost 单独覆盖（例：无畏级 2）。 */
  function moveCostOf(def) {
    if (def && def.moveCost !== null && def.moveCost !== undefined && Number.isFinite(Number(def.moveCost))) {
      return Math.max(0, Number(def.moveCost));
    }
    const c = def && def.category;
    if (c === 'destroyer' || c === 'submarine') return 1;
    if (c === 'cruiser') return 2;
    if (c === 'battleship' || c === 'carrier') return 3;
    return 3;
  }

  function hpOf(ship) {
    const def = ship && (fleetDef(ship.key) || ship);
    return Math.max(1, Number(ship && ship.hp) || Number(def && def.hp) || Number(ship && ship.len) || 1);
  }

  /** 3×3 范围内有多少个舰体格子（用于空袭侦察） */
  function scan3x3(ships, r, c) {
    let count = 0;
    (ships || []).forEach(function (ship) {
      cellsOfShip(ship).forEach(function (p) {
        if (Math.abs(p[0] - r) <= 1 && Math.abs(p[1] - c) <= 1) count++;
      });
    });
    return count;
  }

  /** 目标所在行 / 列各有几艘不同的船（用于雷达） */
  function radarRowCol(ships, r, c) {
    const row = new Set();
    const col = new Set();
    (ships || []).forEach(function (ship) {
      cellsOfShip(ship).forEach(function (p) {
        if (p[0] === r) row.add(ship.key);
        if (p[1] === c) col.add(ship.key);
      });
    });
    return { row: row.size, col: col.size };
  }

  /**
   * 侦察一格：只返回是否有敌舰，不造成伤害。
   */
  // turnCount 是已经结束的双方回合总数，移动当回合不计入静止时间。
  function radarMultiplier(ship, targetSide, turnCount) {
    const finished = Math.floor((turnCount + (targetSide === 'host' ? 1 : 0)) / 2);
    const last = Number.isInteger(ship.lastMovedAt) ? Math.floor(ship.lastMovedAt / 2) + 1 : 0;
    const idle = finished - last;
    return idle >= 8 ? 2 : idle >= 5 ? 1.5 : idle >= 3 ? 1.25 : 1;
  }

  function pickRadarCells(count, board, targetSide, turnCount, sunk = new Set()) {
    const total = SIZE * SIZE;
    count = Math.min(total, Math.max(0, Math.floor(count)));
    if (!count) return [];
    const cells = Array.from({length: total}, (_, i) => [Math.floor(i / SIZE), i % SIZE]);
    const weights = new Map();
    let extra = 0;
    for (const ship of board || []) {
      const boost = ship.ghost || ship.fixed || sunk.has(ship.key) ? 1 : radarMultiplier(ship, targetSide, turnCount);
      for (const [r,c] of cellsOfShip(ship)) {
        const id = r * SIZE + c;
        if (!inBounds(r,c) || weights.has(id)) continue;
        weights.set(id, boost);
        extra += boost - 1;
      }
    }
    for (let i = cells.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [cells[i], cells[j]] = [cells[j], cells[i]];
    }
    const water = total - weights.size;
    if (!extra || water < extra || count * 2 > total) return cells.slice(0, count);

    // 随机起点等距抽样。每格的入选概率恰为 count / total × 倍率。
    // 增量由空海格均摊，乘以 4 × 空格数后区间均为整数，单次扫描绝不重复。
    const step = total * 4 * water;
    let next = Math.floor(Math.random() * step);
    let end = 0;
    const picked = [];
    for (const cell of cells) {
      const weight = weights.get(cell[0] * SIZE + cell[1]);
      end += count * 4 * (weight ? water * weight : water - extra);
      if (next < end) {
        picked.push(cell);
        next += step;
      }
    }
    return picked;
  }

  function resolveRecon(ships, r, c) {
    const idx = shipAt(ships, r, c);
    if (idx < 0) {
      return {
        hit: false, contact: false, sunk: false, ship: '', shipName: '', cells: null,
        allSunk: false, damage: 0, hp: 0, maxHp: 0, dmg: 0, skill: '',
        scan: null, radar: null,
      };
    }
    const ship = ships[idx];
    return {
      hit: false, contact: true, sunk: false, ship: ship.key, shipName: ship.name, cells: null,
      allSunk: false, damage: 0, hp: 0, maxHp: 0, dmg: 0, skill: '',
      scan: null, radar: null,
    };
  }

  // 同步模式按过去三个完整回合计算，旧对局按最近三次敌方行动计算。
  function anchorageBonus(attacker, target, turnCount, sim) {
    if (attacker !== 'arkroyal' || !target || !(turnCount >= 5)) return 0;
    if (sim) return turnCount >= 6 && (target.joinedAt == null || target.joinedAt <= turnCount - 6) &&
      (target.lastMovedAt == null || target.lastMovedAt < turnCount - 6) ? 1 : 0;
    return target.lastMovedAt == null || target.lastMovedAt < turnCount - 5 ? 1 : 0;
  }

  function rudderHit(shot) {
    if (shot.ship && fleetDef(shot.ship)?.skills.includes('engineProtection')) return false;
    return shot.attacker === 'arkroyal' && shot.skill === 'arkroyalTorpedoBomber' &&
      !!shot.hit && !!shot.ship && !shot.dud && !shot.intercepted && !shot.selfFire;
  }

  function rudderLocked(game, side, key) {
    if (!game || game.turn !== side || !(game.turnCount > 0)) return false;
    return game.shots.some(s => s.by !== side && s.at === game.turnCount - (game.sim ? 2 : 1) &&
      s.ship === key && rudderHit(s));
  }

  function carrierLegendBonus(attacker, key) {
    const sk = SKILLS[key];
    if (!sk || !(sk.air || sk.carrierBomb || sk.torpedoBomber)) return 0;
    const def = SHIPS[attacker];
    return def && (def.skills || []).includes('carrierLegend') && Math.random() < 0.5 ? 1 : 0;
  }

  // 普通命中和独立结算的燃烧伤害共用。只在产生伤害时判定，回放和统计不重掷。
  function applyArmoredHangar(def, damage) {
    if (damage > 0 && def && (def.skills || []).includes('armoredHangar') && Math.random() < 0.5) {
      return Math.max(0, damage - 1);
    }
    return damage;
  }

  /**
   * 结算一发炮弹。
   * priorShots 是「同一名射手」此前打在该棋盘上的所有炮弹。
   * skill 可选：功勋号的技能 key；baseDamage 是开火舰的普通伤害。
   * 返回：{ hit, sunk, ship, shipName, cells, allSunk, damage, hp, maxHp,
   *         skill, dmg, scan, radar }
   *   damage = 该船累计伤害；hp = 剩余血量；dmg = 这一发实际伤害。
   *   scan / radar 只在对应技能侦察时出现。
   */
  function resolveShot(ships, r, c, priorShots, skill, baseDamage, airModifier, turnCount, beforeVolley, volley) {
    const skillKey = skill && SKILLS[skill] ? skill : '';
    const base = Math.max(1, Math.min(5, Number(baseDamage) || 1));
    const idx = shipAt(ships, r, c);

    if (idx < 0) {
      const effect = skillKey
        ? SKILLS[skillKey].resolve({ hit: false, ships: ships, r: r, c: c, target: null, prior: 0, base: base })
        : {};
      return {
        hit: false, sunk: false, ship: null, shipName: '', cells: null,
        allSunk: false, damage: 0, hp: 0, maxHp: 0,
        skill: skillKey, dmg: 0,
        scan: effect.scan == null ? null : effect.scan,
        radar: effect.radar || null,
      };
    }

    const ship = ships[idx];
    const maxHp = hpOf(ship);
    const dmg = damageByShip(ships, priorShots);
    const prior = dmg[ship.key] || 0;
    const effect = volley?.redirectRoll != null ? { damage: volley.redirectRoll } : skillKey
      ? SKILLS[skillKey].resolve({
        hit: true, ships: ships, r: r, c: c, target: ship, prior: prior, base: base,
      })
      : {};
    let dealt = effect.damage == null ? base : Number(effect.damage);
    if (!Number.isFinite(dealt) || dealt < 0) dealt = base;
    const history = beforeVolley || priorShots;
    const targetClass = fleetDef(ship.key);
    const thick = targetClass?.skills.some(k => k === 'heavyArmor' || k === 'armorPlate');
    if (volley?.steady && skillKey === 'coloradoGun' && dealt === 2) {
      dealt = SKILLS.coloradoGun.resolve().damage;
      volley.steady = false;
    }
    if (volley) volley.shellRoll = dealt;
    const ignoreBonus = ignoresBonus(history, ship.key);
    const pierce = swordfishActive(history, ATTACKER_CONTEXT, skillKey) ||
      (skillKey === 'venetoGun' && Math.random() < (thick ? 0.35 : 0.25));
    const normal = dealt;
    if (dealt > 0 && volley?.tigerBonus) dealt += volley.tigerBonus;
    if (ATTACKER_CONTEXT === 'victorious' && targetClass && skillKey &&
        (SKILLS[skillKey].carrierBomb || SKILLS[skillKey].torpedoBomber) &&
        ['carrier', 'battleship'].includes(targetClass.category)) dealt++;
    dealt += carrierLegendBonus(ATTACKER_CONTEXT, skillKey);
    if (skillKey && (SKILLS[skillKey].carrierBomb || SKILLS[skillKey].torpedoBomber)) {
      dealt += anchorageBonus(ATTACKER_CONTEXT, ship, turnCount, volley?.sim);
    }
    if (airModifier && skillKey && (SKILLS[skillKey].carrierBomb || SKILLS[skillKey].torpedoBomber)) {
      dealt = Math.max(0, dealt + airModifier);
    }
    const beforeArmor = dealt;
    if (!pierce && skillKey && SKILLS[skillKey].gun) {
      const targetDef = targetClass;
      if (targetDef?.skills.includes('lightBelt') && SKILLS[skillKey].damageMax <= 1 &&
          !(priorShots || []).some(s => s.ship === ship.key && s.hit && SKILLS[s.skill]?.gun && SKILLS[s.skill].damageMax <= 1)) {
        dealt = Math.max(0, dealt - 1);
      }
      if (targetDef?.skills.includes('bowArmor') && (ship.lastMovedAt == null || ship.lastMovedAt < turnCount - (volley?.sim ? 2 : 1)) &&
          !volley?.protectedBows.has(ship.key) && cellsOfShip(ship).slice(-(ship.width || 1)).some(([y,x]) => y === r && x === c)) {
        dealt = 0;
        if (volley) volley.protectedBows.add(ship.key);
      }
      if (targetDef && targetDef.skills.includes('turtleback') && SKILLS[skillKey].gunTier <= 2 &&
          gunInReach(volley?.side || 'host', c, 7) && Math.random() < 0.5) {
        dealt = Math.max(0, dealt - 1);
      }
      if (targetDef && targetDef.skills.indexOf('armorPlate') >= 0) dealt = Math.max(0, dealt - 1);
      if (targetDef && targetDef.skills.indexOf('heavyArmor') >= 0) {
        const chance = targetDef.classKey === 'zara' ? (SKILLS[skillKey].damageMax <= 1 ? 0.75 : 0.25) :
          targetDef.classKey === 'iowa' ? 0.35 : 0.5;
        if (Math.random() < chance) dealt = Math.max(0, dealt - 1);
      }
    }
    const aerialBomb = SKILLS[skillKey]?.carrierBomb || ['pearlHarbor','doolittleRaid','rogueLandAir','lexingtonFire'].includes(skillKey);
    // 每枚重弹只抵消一次减伤，未触发装甲时不增加伤害。
    let ignoreArmor = SKILLS[skillKey]?.ignoreArmor || 0;
    if (!pierce && aerialBomb && dealt > 0 && (targetClass?.skills.includes('reinforcedDeck') ||
        (targetClass?.skills.includes('armoredDeck') && Math.random() < 0.5))) {
      if (ignoreArmor > 0) ignoreArmor--;
      else dealt--;
    }
    const bombSkills = ['taranto', 'illustriousBomb', 'illustriousTorpedoBomber', 'pearlHarbor', 'yorktownBomb', 'essexBomb', 'essexTorpedoBomber', 'escortBomb', 'longislandBomb', 'independenceBomb', 'doolittleRaid'];
    if (skillKey && (bombSkills.includes(skillKey) || (SKILLS[skillKey]?.carrierBomb && fleetDef(ship.key)?.classKey === 'independenceCold'))) {
      const targetDef = fleetDef(ship.key);
      if (targetDef && targetDef.skills.indexOf('fragileHull') >= 0) {
        if (Math.random() < 0.5) dealt += 1;
      }
    }
    if (ATTACKER_CONTEXT) {
      const atkDef = fleetDef(ATTACKER_CONTEXT);
      if (atkDef && atkDef.skills.indexOf('weakPointStrike') >= 0 && prior > 0) {
        dealt += 1;
      }
      // 致命潜艇（大鹰级）：被潜艇打时伤害 +2
      if (atkDef && atkDef.category === 'submarine') {
        const tDef = fleetDef(ship.key);
        if (tDef && tDef.skills.indexOf('subVulnerable') >= 0) dealt += 2;
      }
    }

    // 舰体脆弱（苍龙级）：任何来源的伤害都有 50% 概率 +1
    if (ship.key) {
      const weakDef = fleetDef(ship.key);
      if (weakDef && (weakDef.skills || []).indexOf('weakHull') >= 0 && Math.random() < 0.5) dealt += 1;
      if (ignoreBonus) dealt = Math.max(0, normal + Math.min(0, airModifier || 0));
      if (!pierce && !ignoreArmor) dealt = applyArmoredHangar(weakDef, dealt);
    }
    if (targetClass && targetClass.skills.includes('pugliese') && skillKey &&
        (SKILLS[skillKey].torpedo || SKILLS[skillKey].torpedoBomber)) dealt = Math.max(0, dealt - 1);
    if (targetClass?.skills.includes('underwaterCompartments') && dealt > 0 &&
        (SKILLS[skillKey]?.torpedo || SKILLS[skillKey]?.torpedoBomber) && !(priorShots || []).some(s =>
          s.at === turnCount && s.ship === ship.key && s.hit && !s.dud && !s.intercepted &&
          (s.dmg > 0 || s.armorBlocked) && (SKILLS[s.skill]?.torpedo || SKILLS[s.skill]?.torpedoBomber))) {
      dealt = Math.max(0, dealt - 1);
    }
    if (targetClass?.skills.includes('engineProtection') && dealt > 0 &&
        (SKILLS[skillKey]?.torpedo || SKILLS[skillKey]?.torpedoBomber) && !(priorShots || []).some(s =>
          s.ship === ship.key && s.hit && !s.dud && (SKILLS[s.skill]?.torpedo || SKILLS[s.skill]?.torpedoBomber))) {
      dealt = Math.max(0, dealt - 1);
    }
    const armorBlocked = beforeArmor > 0 && dealt === 0;
    // 首沉之誓只加在首个有效命中上，必须在计算剩余血量和击沉之前处理。
    const bonusUsed = !!volley?.firstBlood && dealt > 0 && !ignoreBonus &&
      !(priorShots || []).some(s => s.bonusUsed && s.attacker === volley.firstBlood && s.at === turnCount);
    if (bonusUsed) dealt++;
    if (targetClass?.skills.includes('damageControl') && prior === 0 && dealt >= maxHp &&
        !(priorShots || []).some(s => s.ship === ship.key && s.hit && s.dmg > 0)) dealt = maxHp - 1;
    dmg[ship.key] = prior + dealt;
    const damage = dmg[ship.key];
    const sunk = damage >= maxHp;

    let allSunk = true;
    for (let i = 0; i < ships.length; i++) {
      const s = ships[i];
      if (s.ghost) {
        allSunk = false;
        break;
      }
      if ((dmg[s.key] || 0) < hpOf(s)) {
        allSunk = false;
        break;
      }
    }

    return {
      hit: true,
      sunk: sunk,
      ship: ship.key,
      shipName: ship.name,
      cells: sunk ? cellsOfShip(ship).map(function (p) { return [p[0], p[1]]; }) : null,
      allSunk: allSunk,
      damage: damage,
      hp: Math.max(0, maxHp - damage),
      maxHp: maxHp,
      skill: skillKey,
      armorBlocked, bonusUsed,
      dmg: dealt,
      scan: effect.scan == null ? null : effect.scan,
      radar: effect.radar || null,
    };
  }

  /**
   * 己方当前处于冷却的功勋号集合。
   * 从对局炮弹推导：每发带 skill 的炮弹消耗开火舰；
   * 本局抽到的舰艇全部进冷却后一起清空刷新。
   */
  function usedSkills(shots, side, fleet, aliveFleet) {
    const usable = Array.isArray(aliveFleet) ? aliveFleet : (fleet || FLEET);
    const keys = new Set(usable.map(function (d) { return d.key; }));
    const size = keys.size;
    const used = new Set();
    if (!size) return used;
    (shots || []).forEach(function (s) {
      if (!s || s.by !== side || !s.skill || !SKILLS[s.skill]) return;
      const key = s.attacker || s.skill;
      if (!keys.has(key)) return;
      used.add(key);
      if (used.size >= size) used.clear();
    });
    return used;
  }

  /** 已经被打沉的舰艇型号集合 */
  function sunkKeys(ships, priorShots) {
    const dmg = damageByShip(ships, priorShots);
    const out = new Set();
    (ships || []).forEach(function (ship) {
      if ((dmg[ship.key] || 0) >= hpOf(ship)) out.add(ship.key);
    });
    return out;
  }

  /** 序列化成短小的纯数据（存 localStorage / 放进消息里） */
  function serialize(ships) {
    return (ships || []).map(function (s) {
      const data = { key: s.key, r: s.r, c: s.c, dir: s.dir };
      if (Number.isInteger(s.lastMovedAt)) data.lastMovedAt = s.lastMovedAt;
      if (Number.isInteger(s.joinedAt)) data.joinedAt = s.joinedAt;
      if (Number.isInteger(s.smokeUntil)) data.smokeUntil = s.smokeUntil;
      if (Number.isInteger(s.escapeUntil)) data.escapeUntil = s.escapeUntil;
      if (s.salvoGuide) data.salvoGuide = {...s.salvoGuide};
      if (s.escortTarget) {
        data.escortTarget = s.escortTarget;
        data.escortTurn = s.escortTurn;
      }
      return data;
    });
  }

  /** 反序列化，补回 name / len */
  function deserialize(data) {
    if (!Array.isArray(data)) return null;
    const out = [];
    for (let i = 0; i < data.length; i++) {
      const def = fleetDef(data[i] && data[i].key);
      if (!def) return null;
      out.push({
        key: def.key, name: def.name, len: def.len, width: def.width, hp: def.hp,
        classKey: def.classKey, className: def.className,
        damage: def.damage, art: def.art, skill: def.skill,
        r: Number(data[i].r), c: Number(data[i].c),
        dir: data[i].dir === 'v' ? 'v' : 'h',
      });
      if (Number.isInteger(data[i].lastMovedAt)) out[i].lastMovedAt = data[i].lastMovedAt;
      if (Number.isInteger(data[i].smokeUntil)) out[i].smokeUntil = data[i].smokeUntil;
      if (Number.isInteger(data[i].escapeUntil)) out[i].escapeUntil = data[i].escapeUntil;
      const guide = data[i].salvoGuide;
      if (Number.isInteger(guide?.until) && fleetDef(guide.source)?.skills.includes('salvoGuide'))
        out[i].salvoGuide = {...guide};
      if (Number.isInteger(data[i].joinedAt)) out[i].joinedAt = data[i].joinedAt;
      if ((def.skills.includes('escortCommand') || def.skills.includes('assignedEscort')) && typeof data[i].escortTarget === 'string') {
        out[i].escortTarget = data[i].escortTarget;
        out[i].escortTurn = data[i].escortTurn;
      }
    }
    return out;
  }

  /** 快速指纹（只用于显示/防止误配，不做密码学承诺） */
  function hash(ships) {
    const text = serialize(ships).map(function (s) {
      return s.key + ':' + s.r + ':' + s.c + ':' + s.dir;
    }).join('|');
    let h = 5381;
    for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
    return ('00000000' + h.toString(16)).slice(-8);
  }

  function coord(r, c) {
    return LETTERS[c] + (r + 1);
  }

  return {
    SIZE: SIZE,
    FLEET: FLEET,
    NATIONS: NATIONS,
    GUN_TIER_RANGE, GUN_MAX_TIER, engagementGap, INITIAL_GAP, CLOSING_ROUND, closingRound, torpedoBonus, surfaceTorpedoRange,
    GUN_FORWARD_TIER_BONUS: GUN_FORWARD_TIER_BONUS,
    GUN_FORWARD_DEPTH: GUN_FORWARD_DEPTH,
    gunSeamDepth: gunSeamDepth,
    gunInReach: gunInReach,
    gunTier: gunTier,
    gunEffectiveTier: gunEffectiveTier,
    gunSetback,
    gunRange: gunRange,
    SHIP_CLASSES: SHIP_CLASSES,
    SHIP_ROLES, SHIP_CAPABILITIES, skillKeysForMode, shipTagsForMode, matchesShipTags,
    rogueBasePool, rogueNamedPool,
    SHIP_CATEGORIES: SHIP_CATEGORIES,
    SHIPS: SHIPS,
    DRAFT_SIZE: DRAFT_SIZE,
    ROGUE: ROGUE,
    rogueStartPool: rogueStartPool,
    drawRogueStartFleet: drawRogueStartFleet,
    rollGachaRarity: rollGachaRarity,
    pickGachaRarity: pickGachaRarity,
    gachaHonoredChance: gachaHonoredChance,
    rogueShipRange,
    drawRogueUpgrade: drawRogueUpgrade,
    drawRogueReinforce: drawRogueReinforce,
    drawFleet: drawFleet,
    fixedFleet: fixedFleet,
    LETTERS: LETTERS,
    SKILLS: SKILLS,
    fleetDef: fleetDef,
    baseFleetDef: baseFleetDef,
    skillDef: skillDef,
    radarMultiplier, pickRadarCells,
    airDefense, airIntercept, airInterference, canReachAircraft, interceptMissile, missileTargets,
    scoutCoverage, scoutAirDefense, fighterWing, fighterStatus, fighterBattle,
    skillForMode: skillForMode,
    scoutZonesFor: scoutZonesFor,
    skillUses: skillUses,
    inBounds: inBounds,
    linePath: linePath,
    cellsOfShip: cellsOfShip,
    shipAt: shipAt,
    canPlace: canPlace,
    validateFleet: validateFleet,
    randomFleet: randomFleet,
    applyArmoredHangar: applyArmoredHangar,
    resolveShot: resolveShot,
    setAttackContext: setAttackContext,
    carrierLegendBonus: carrierLegendBonus,
    anchorageBonus: anchorageBonus,
    rudderHit: rudderHit,
    rudderLocked: rudderLocked,
    resolveRecon: resolveRecon,
    // 同步模式前五轮共十个计时单位。
    lateArrivalLocked: function (key, turnCount) {
      return key === 'sable' && (Number(turnCount) || 0) < 10;
    },
    bombCount: function (key, skill, turnCount) {
      const bonus = key === 'sable' && skill === 'sableBomb' && turnCount >= 10;
      return SKILLS[skill].shells + (bonus ? 1 : 0);
    },
    // 只看对手最近一次出击的首架记录，未命中或被拦截也算发动。
    pearlHarborModifier: function (game, side, key) {
      const sk = typeof key === 'string' ? SKILLS[key] : key;
      if (!sk || !(sk.carrierBomb || sk.torpedoBomber)) return 0;
      for (let i = game.shots.length - 1; i >= 0; i--) {
        const s = game.shots[i];
        if (s.by === side || s.skill !== 'pearlHarbor' || s.primary === false) continue;
        const elapsed = game.turnCount - s.at;
        if (game.sim) {
          // 本轮新发动的袭击不改变对方已经提交的出击，旧效果本轮仍有效。
          if (elapsed <= 0) continue;
          return elapsed <= 6 ? -1 : elapsed <= 14 ? 1 : 0;
        }
        if (elapsed <= 0 || elapsed > 13) return 0;
        return elapsed <= 5 ? -1 : 1;
      }
      return 0;
    },
    carrierDefenses: carrierDefenses,
    ignoresBonus: ignoresBonus,
    tarantoReady: tarantoReady,
    applySurvival: applySurvival,
    damageByShip: damageByShip,
    moveCostOf: moveCostOf,
    hpOf: hpOf,
    usedSkills: usedSkills,
    sunkKeys: sunkKeys,
    serialize: serialize,
    deserialize: deserialize,
    hash: hash,
    coord: coord,
  };
});














