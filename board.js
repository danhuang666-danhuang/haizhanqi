/* =============================================================
 * board.js —— 海战棋的纯规则层（不依赖 DOM）
 *
 * 二战 21×21、冷战早期 24×24 海域，普通随机对局 7 艘舰艇：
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

  const boardSize = era => ({cold:24,coldMid:27,coldLate:30,modern:36})[era] || 21;
  const columns = size => Array.from({length:size},(_,i)=>(i>=26?'A':'')+String.fromCharCode(65+i%26));
  let SIZE = boardSize('ww2');
  let LETTERS = columns(SIZE);

  function setBoardEra(era) {
    SIZE = boardSize(era);
    LETTERS = columns(SIZE);
  }
  const NATIONS = {
    ar: { key:'ar', name:'阿根廷', flag:'assets/flags/ar.svg' },
    nl: { key:'nl', name:'荷兰', flag:'assets/flags/nl.svg' },
    us: { key: 'us', name: '美国', flag: 'assets/flags/us.svg' },
    jp: { key: 'jp', name: '日本', flag: 'assets/flags/jp.svg' },
    gb: { key: 'gb', name: '英国', flag: 'assets/flags/gb.svg' },
    de: { key: 'de', name: '德国', flag: 'assets/flags/de.svg' },
    it: { key: 'it', name: '意大利', flag: 'assets/flags/it.svg' },
    fr: { key: 'fr', name: '法国', flag: 'assets/flags/fr.svg' },
    ca: { key: 'ca', name: '加拿大', flag: 'assets/flags/ca.svg' },
    in: { key: 'in', name: '印度', flag: 'assets/flags/in.svg' },
    es: { key: 'es', name: '西班牙', flag: 'assets/flags/es.svg' },
    // 德意志帝国（1871–1918）黑-白-红三色旗：用于一战时期的德国舰（如拿骚级）
    de_empire: { key: 'de_empire', name: '德意志帝国', flag: 'assets/flags/de-empire.svg' },
    de_ww2: { key: 'de_ww2', name: '德国（二战）', flag: 'assets/flags/de-ww2.svg' },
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
    { key: 'frigate', name: '护卫舰' },
  ];

  const RADAR_INTERVAL = 3;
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
    xxi: { key: 'xxi', name: 'XXI型', hull: 'XXI型', nation: 'de', rarity: 4, category: 'submarine', move: 2, len: 2, hp: 1, damage: 1, art: 'xxi', skills: ['singleTorpedo', 'subSprint', 'silentRun'] },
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
    tribal: {key: 'tribal', name: '部族级', hull: '部族', nation: 'gb', rarity: 2, category: 'destroyer', move: 4, len: 3, width: 1, hp: 5, damage: 1, art: 'tribal', torpedoSelfDestructAt: 7, torpedoRange: 16, skills: ['tribalGun', 'tribalTorpedo', 'concentratedFire', 'sacrificeTorpedo']},
    benson: {key: 'benson', name: '本森级', hull: 'DD-421', nation: 'us', rarity: 3, category: 'destroyer', move: 4, len: 3, width: 1, hp: 3, damage: 1, art: 'benson', torpedoSelfDestructAt: 8, torpedoRange: 18, radarCells: 6, radarEvery: RADAR_INTERVAL, skills: ['bensonGun', 'fletcherTorpedo', 'depthCharge', 'surfaceRadar', 'engineProtection']},
    fubuki: {key: 'fubuki', name: '吹雪级', hull: '吹雪', nation: 'jp', rarity: 3, category: 'destroyer', move: 4, len: 3, width: 1, hp: 3, damage: 1, art: 'fubuki', torpedoSelfDestructAt: 8, torpedoRange: 18, skills: ['fubukiGun', 'focusedSalvo', 'fanSalvo']},
    mogador: {key: 'mogador', name: '莫加多尔级', hull: '莫加多尔', nation: 'fr', rarity: 3, category: 'destroyer', move: 4, len: 3, width: 1, hp: 4, damage: 1, art: 'mogador', torpedoSelfDestructAt: 8, torpedoRange: 16, skills: ['mogadorGun', 'mogadorTorpedo', 'fastManeuver']},
    sumner: {key: 'sumner', name: '艾伦萨姆那级', hull: 'DD-692', nation: 'us', rarity: 4, category: 'destroyer', move: 4, len: 3, width: 1, hp: 3, damage: 1, art: 'sumner', torpedoSelfDestructAt: 8, torpedoRange: 18, radarCells: 8, radarEvery: RADAR_INTERVAL, skills: ['sumnerGun', 'fletcherTorpedo', 'depthCharge', 'denseBarrage', 'surfaceRadar', 'radarLink']},
    akizuki: {key: 'akizuki', name: '秋月级', hull: '秋月', nation: 'jp', rarity: 4, category: 'destroyer', move: 4, len: 3, width: 1, hp: 4, damage: 1, art: 'akizuki', torpedoSelfDestructAt: 8, torpedoRange: 18, skills: ['akizukiGun', 'akizukiTorpedo', 'depthCharge', 'aaNet', 'areaBarrage', 'lopsided']},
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
    art: 'kinggeorgev-cold', secondaryShells: 4, radarCells: 17, radarEvery: RADAR_INTERVAL,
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
    radarCells:16, radarEvery:RADAR_INTERVAL, skills:['clevelandGun','surfaceRadar','calibratedRadar','vtAntiAir']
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
    radarCells:28,radarEvery:RADAR_INTERVAL,
    skills:['p35Salvo','kyndaGun','surfaceRadar','m1Volna','operatorGuidance']
  };
  SHIP_CLASSES.deGrasse = {
    key:'deGrasse', name:'德格拉斯级', hull:'德格拉斯', era:'cold', nation:'fr', category:'cruiser',
    rarity:3, move:4, moveCost:2, len:4, width:1, hp:5, damage:null, art:'de-grasse',
    radarCells:22, radarEvery:RADAR_INTERVAL,
    skills:['deGrasseGun','surfaceRadar','vtAntiAir','sustainedBarrage']
  };
  SHIP_CLASSES.baltimoreCold = {
    key:'baltimoreCold', name:'巴尔的摩级', hull:'CA-68', era:'cold', nation:'us', category:'cruiser',
    rarity:4, move:4, moveCost:2, len:4, width:1, hp:5, damage:null, art:'baltimore-cold',
    skills:['baltimoreGun','calibratedRadar','denseAA','firstHitAP']
  };
  SHIP_CLASSES.worcester = {
    key:'worcester', name:'伍斯特级', hull:'CL-144', era:'cold', nation:'us', category:'cruiser',
    rarity:4, move:4, moveCost:2, len:4, width:1, hp:6, damage:null, art:'worcester',
    radarCells:21, radarEvery:RADAR_INTERVAL,
    skills:['worcesterGun','surfaceRadar','vtAntiAir','aaNet','dualMainAA']
  };
  SHIP_CLASSES.sverdlov = {
    key:'sverdlov', name:'斯维尔德洛夫级', hull:'斯维尔德洛夫', era:'cold', nation:'su', category:'cruiser',
    rarity:4, move:4, moveCost:2, len:4, width:1, hp:6, damage:null, art:'sverdlov',
    radarCells:20, radarEvery:RADAR_INTERVAL, torpedoSelfDestructAt:8, torpedoRange:18,
    skills:['sverdlovGun','surfaceRadar','sverdlovTorpedo','flagRange','shortMoveFire']
  };
  SHIP_CLASSES.desmoinesCold = {
    key:'desmoinesCold', name:'得梅因级', hull:'CA-134', era:'cold', nation:'us', category:'cruiser',
    rarity:5, move:4, moveCost:2, len:4, width:1, hp:6, damage:null, art:'desmoines-cold',
    radarCells:22, radarEvery:RADAR_INTERVAL,
    skills:['desmoinesGun','surfaceRadar','calibratedRadar','vtAntiAir']
  };
  SHIP_CLASSES.alaska = {
    key:'alaska', name:'阿拉斯加级', hull:'CB-1', era:'cold', nation:'us', category:'cruiser',
    rarity:5, move:4, moveCost:3, len:5, width:1, hp:7, damage:null, art:'alaska',
    radarCells:18, radarEvery:RADAR_INTERVAL,
    skills:['alaskaGun','surfaceRadar','denseAA','cruiserHunter','shortMoveFire']
  };
  SHIP_CLASSES.bostonCold = {
    key:'bostonCold', name:'波士顿级', hull:'CAG-1', era:'cold', nation:'us', category:'cruiser',
    rarity:5, move:4, moveCost:2, len:4, width:1, hp:6, damage:null, art:'boston-cold',
    radarCells:25, radarEvery:RADAR_INTERVAL,
    skills:['bostonGun','surfaceRadar','terrier','calibratedRadar','reserveLauncher']
  };
  SHIP_CLASSES.oClassCold = {
    key:'oClassCold', name:'O级', hull:'O', era:'cold', nation:'gb', category:'destroyer',
    rarity:1, move:4, moveCost:1, len:3, width:1, hp:2, damage:null, art:'o-class-cold',
    torpedoSelfDestructAt:7, torpedoRange:14, skills:['oClassGun','oClassTorpedo']
  };
  SHIP_CLASSES.qClassCold = {
    key:'qClassCold', name:'Q级', hull:'Q', era:'cold', nation:'gb', category:'destroyer',
    rarity:1, move:4, moveCost:1, len:3, width:1, hp:3, damage:null, art:'q-class-cold',
    torpedoSelfDestructAt:7, torpedoRange:14, skills:['oClassGun','depthCharge','qClassTorpedo']
  };
  SHIP_CLASSES.rClassCold = {
    key:'rClassCold', name:'R级', hull:'R', era:'cold', nation:'gb', category:'destroyer',
    rarity:1, move:4, moveCost:1, len:3, width:1, hp:3, damage:null, art:'r-class-cold',
    torpedoSelfDestructAt:7, torpedoRange:14, skills:['oClassGun','passiveListening','oClassTorpedo']
  };
  SHIP_CLASSES.gnevny = {
    key:'gnevny', name:'7型愤怒级', hull:'7型', era:'cold', nation:'su', category:'destroyer',
    rarity:1, move:4, moveCost:1, len:3, width:1, hp:2, damage:null, art:'gnevny',
    torpedoSelfDestructAt:7, torpedoRange:16,
    skills:['gnevnyGun','gnevnyTorpedo']
  };
  SHIP_CLASSES.fletcherCold = {
    key:'fletcherCold', name:'弗莱彻级', hull:'DD-445', era:'cold', nation:'us', category:'destroyer',
    rarity:2, move:4, moveCost:1, len:3, width:1, hp:3, damage:null, art:'fletcher-cold',
    torpedoSelfDestructAt:8, torpedoRange:18,
    skills:['fletcherGun','fletcherTorpedo','depthCharge','repairParty']
  };
  SHIP_CLASSES.sumnerCold = {
    key:'sumnerCold', name:'艾伦·萨姆纳级', hull:'DD-692', era:'cold', nation:'us', category:'destroyer',
    rarity:2, move:4, moveCost:1, len:3, width:1, hp:3, damage:null, art:'sumner-cold',
    torpedoSelfDestructAt:8, torpedoRange:18, radarCells:17, radarEvery:RADAR_INTERVAL,
    skills:['sumnerGun','fletcherTorpedo','depthCharge','surfaceRadar','localBarrage']
  };
  SHIP_CLASSES.tribalCold = {
    key:'tribalCold', name:'部族级', hull:'Tribal', era:'cold', nation:'gb', category:'destroyer',
    rarity:2, move:4, moveCost:1, len:3, width:1, hp:3, damage:null, art:'tribal-cold',
    torpedoSelfDestructAt:8, torpedoRange:18,
    skills:['tribalColdGun','tribalColdTorpedo','depthCharge','closeSuppression']
  };
  SHIP_CLASSES.anshan = {
    key:'anshan', name:'鞍山级（07型）', hull:'101', era:'cold', nation:'cn', category:'destroyer',
    rarity:2, move:4, moveCost:1, len:3, width:1, hp:3, damage:null, art:'anshan',
    torpedoSelfDestructAt:8, torpedoRange:16,
    skills:['gnevnyGun','anshanTorpedo','anshanWake']
  };
  SHIP_CLASSES.gearingCold = {
    key:'gearingCold', name:'基林级', hull:'DD-710', era:'cold', nation:'us', category:'destroyer',
    rarity:3, move:4, moveCost:1, len:3, width:1, hp:4, damage:null, art:'gearing-cold',
    torpedoSelfDestructAt:8, torpedoRange:18, radarCells:20, radarEvery:RADAR_INTERVAL,
    skills:['gearingGun','fletcherTorpedo','depthCharge','surfaceRadar','hunterSearch']
  };
  SHIP_CLASSES.skory = {
    key:'skory', name:'30bis型快速级', hull:'30bis', era:'cold', nation:'su', category:'destroyer',
    rarity:3, move:4, moveCost:1, len:3, width:1, hp:3, damage:null, art:'skory',
    torpedoSelfDestructAt:8, torpedoRange:18,
    skills:['skoryGun','twinFanTorpedo','depthCharge','shortRangeBarrage']
  };
  SHIP_CLASSES.surcoufT47 = {
    key:'surcoufT47', name:'骏马级（法国T47型）', hull:'T47', era:'cold', nation:'fr', category:'destroyer',
    rarity:3, move:4, moveCost:1, len:3, width:1, hp:4, damage:null, art:'surcouf-t47',
    torpedoSelfDestructAt:10, torpedoRange:20,
    skills:['sumnerGun','t47Torpedo','localBarrage','depthCharge']
  };
  SHIP_CLASSES.daringCold = {
    key:'daringCold', name:'达林级', hull:'Daring', era:'cold', nation:'gb', category:'destroyer',
    rarity:4, move:4, moveCost:1, len:3, width:1, hp:4, damage:null, art:'daring-cold',
    torpedoSelfDestructAt:9, torpedoRange:18,
    skills:['daringGun','shortMoveFire','vtAntiAir','daringTorpedo','depthCharge']
  };
  SHIP_CLASSES.kotlin = {
    key:'kotlin', name:'科特林级（56型）', hull:'56型', era:'cold', nation:'su', category:'destroyer',
    rarity:4, move:4, moveCost:1, len:3, width:1, hp:4, damage:null, art:'kotlin',
    torpedoSelfDestructAt:9, torpedoRange:19, radarCells:18, radarEvery:RADAR_INTERVAL,
    skills:['kotlinGun','kotlinTorpedo','quickReload','surfaceRadar','shortRangeBarrage']
  };
  SHIP_CLASSES.sherman = {
    key:'sherman', name:'福雷斯特·谢尔曼级', hull:'DD-931', era:'cold', nation:'us', category:'destroyer',
    rarity:4, move:4, moveCost:1, len:3, width:1, hp:4, damage:null, art:'sherman',
    radarCells:22, radarEvery:RADAR_INTERVAL, depthRange:5,
    skills:['shermanGun','surfaceRadar','calibratedRadar','depthCharge','alertWatch']
  };
  // 081–105 护卫舰代表舰。声呐 [半径,冷却]，迫击炮 [射程,次数,冷却]。
  const frigates=[
    ['flower','花级','gb',1,2,2,102,2,3,'depthCharge',{depthRange:3,charges:3}],
    ['castle','城堡级','gb',1,2,2,102,2,3,'aswMortar',{mortar:[3,2,2]}],
    ['river','河级','gb',1,2,2,102,2,3,'bearingWatch depthCharge',{bearing:3,depthRange:3,charges:3}],
    ['buckley','巴克利级','us',1,2,3,76,2,2,'buckleyTorpedo depthCharge',{charges:3,torpedoSelfDestructAt:6,torpedoRange:12}],
    ['cannon','坎农级','us',2,2,2,76,3,3,'bearingWatch hedgehog',{bearing:3}],
    ['butler','约翰·巴特勒级','us',2,3,3,127,3,2,'butlerTorpedo hedgehog',{torpedoSelfDestructAt:7,torpedoRange:14}],
    ['loch','洛赫级','gb',2,3,2,102,2,2,'activeSonar aswMortar',{sonar:[4,2],mortar:[4,3,2]}],
    ['type15','15型','gb',3,3,4,102,3,2,'aswMortar fastSweep depthCharge',{mortar:[5,4,2],charges:4}],
    ['blackwood','14型黑木级','gb',3,2,3,40,2,2,'activeSonar aswMortar bearingWatch',{sonar:[5,1],mortar:[5,4,1],bearing:4}],
    ['riga','50型里加级','su',3,3,3,100,4,2,'rigaTorpedo activeSonar depthCharge',{sonar:[3,2],charges:4,torpedoSelfDestructAt:7,torpedoRange:16}],
    ['chengdu','01型成都级','cn',3,3,3,100,4,2,'chengduTorpedo surfaceRadar depthCharge',{charges:4,radarCells:14,radarEvery:RADAR_INTERVAL,torpedoSelfDestructAt:8,torpedoRange:16}],
    ['whitby','12型惠特比级','gb',4,3,3,114,4,2,'activeSonar aswMortar sonarRelay shortRangeBarrage',{sonar:[5,1],mortar:[5,5,1]}],
    ['stLaurent','圣洛朗级','ca',4,4,3,76,4,2,'escortSonar aswMortar areaBarrage damageRepair',{mortar:[6,5,1]}],
    ['rothesay','12M型罗思西级','gb',5,4,3,114,4,1,'activeSonar aswMortar sonarTrack vtAntiAir',{sonar:[6,1],mortar:[6,5,1]}],
    ['restigouche','雷斯蒂古什级','ca',5,4,3,76,4,1,'dualSonar aswMortar jointHunt shortRangeBarrage',{mortar:[6,5,1]}],
  ];
  for (const [key,name,nation,rarity,hp,move,caliber,shells,spread,equipment,options] of frigates) {
    SHIP_CLASSES[key]={key,name,hull:name,nation,rarity,hp,move,moveCost:1,len:2,width:1,
      category:'frigate',era:'cold',art:'ff-'+key,damage:null,...options,
      skills:[key+'Gun',...equipment.split(' ')]};
  }

  SHIP_CLASSES.charlesAdams = {
    key:'charlesAdams', name:'查尔斯·亚当斯级', hull:'DDG-2', era:'cold', nation:'us', category:'destroyer',
    rarity:5, move:4, moveCost:1, len:3, width:1, hp:4, damage:null, art:'charles-adams',
    radarCells:24, radarEvery:RADAR_INTERVAL,
    skills:['adamsGun','surfaceRadar','tartar','adamsAsroc','shortMoveFire']
  };
  SHIP_CLASSES.farragutCold = {
    key:'farragutCold', name:'法拉格特级（1959型）', hull:'DLG-6', era:'cold', nation:'us', category:'destroyer',
    rarity:5, move:4, moveCost:1, len:3, width:1, hp:5, damage:null, art:'farragut-cold',
    radarCells:26, radarEvery:RADAR_INTERVAL, terrierLimit:4,
    skills:['farragutGun','surfaceRadar','terrier','firstSalvoGuide','aswMortar']
  };
  SHIP_CLASSES.southDakotaCold = {
    key: 'southDakotaCold', name: '南达科他级', hull: 'BB-57', era: 'cold', nation: 'us',
    category: 'battleship', rarity: 4, move: 3, moveCost: 3, len: 5, width: 2, hp: 8, damage: null,
    art: 'northcarolina-cold', secondaryShells: 4,
    skills: ['northcarolinaGun', 'secondaryBattery', 'heavyArmor', 'parallelCover']
  };
  SHIP_CLASSES.richelieuCold = {
    ...SHIP_CLASSES.richelieu, key: 'richelieuCold', era: 'cold', art: 'richelieu-cold', radarCells: 16,
    skills: ['richelieuGun', 'secondaryBattery', 'surfaceRadar', 'forwardBattery', 'denseAA']
  };
  SHIP_CLASSES.vanguardCold = {
    ...SHIP_CLASSES.vanguard, key: 'vanguardCold', era: 'cold', art: 'vanguard-cold', rarity: 4, radarCells: 24,
    skills: ['vanguardGun', 'secondaryBattery', 'surfaceRadar', 'firstSalvoGuide', 'continuousSweep', 'denseAA']
  };
  SHIP_CLASSES.iowaCold = {
    ...SHIP_CLASSES.iowa, key: 'iowaCold', era: 'cold', art: 'iowa-cold', moveCost: 3, radarCells: 23,
    skills: ['iowaGun', 'secondaryBattery', 'surfaceRadar', 'heavyArmor', 'shortMoveFire', 'fireDirector', 'denseAA']
  };
  // 以越战复役的新泽西号为代表，沿用导弹改装前的舰体贴图。
  SHIP_CLASSES.iowaMid = {
    ...SHIP_CLASSES.iowaCold, key: 'iowaMid', name: '衣阿华级（越战复役型）', hull: 'BB-62',
    era: 'coldMid', rarity: 4, radarCells: 14,
    skills: ['iowaMidGun', 'secondaryBattery', 'surfaceRadar', 'heavyArmor', 'pursuitFire', 'denseBarrage']
  };
  SHIP_CLASSES.northcarolinaCold = {
    ...SHIP_CLASSES.northcarolina, key: 'northcarolinaCold', era: 'cold', art: 'northcarolina-cold', moveCost: 3, radarCells: 17,
    skills: ['northcarolinaGun', 'secondaryBattery', 'surfaceRadar', 'firstSalvoGuide', 'localBarrage']
  };

  // 图鉴代表舰编号 173–207。各型均为 1×3，第一项是默认舰炮。
  // 冷战中期截止 1975 年，按首舰服役年份最多宽限两年。
  const MID_COLD_LAST_YEAR = 1975 + 2;
  const coldBoundaryYears = {losAngeles:1976,perry:1977,broadsword:1979,sovremenny:1980,udaloy:1980};
  const coldEraFor = key => coldBoundaryYears[key] > MID_COLD_LAST_YEAR ? 'coldLate' : 'coldMid';
  const coldDestroyers = [
    ['fletcherMid','弗莱彻级（战后改装型）','us','DD-445',1,3,4,4,'fletcherGun passiveSonar depthCharge'],
    ['sumnerFram','艾伦·萨姆纳级（FRAMⅡ型）','us','DD-692',1,3,4,6,'sumnerGun passiveSonar dashDrone'],
    ['anshanMid','鞍山级（导弹改装型）','cn','101',1,3,4,3,'gnevnyGun sy1'],
    ['gearingFram','基林级（FRAMⅠ型）','us','DD-710',2,3,4,7,'framGun passiveSonar activeSonar asroc'],
    ['kotlinSam','科特林级（导弹改装型）','su','56K',2,3,4,5,'kotlinBow m1Volna aswRocket'],
    ['hamburg','汉堡级','de','D181',2,4,4,6,'hamburgGun aswMortar passiveSonar shortMoveFire'],
    ['luda','051型旅大级','cn','105',3,4,4,9,'ludaGun hy1 aswRocket'],
    ['kashin','61型卡辛级','su','61',3,4,4,10,'kashinGun twinVolna activeSonar aswRocket'],
    ['county','郡级','gb','D02',3,5,3,12,'countyGun seaSlug'],
    ['adamsMid','查尔斯·亚当斯级','us','DDG-2',3,4,4,13,'adamsGun standardMR passiveSonar asroc'],
    ['sheffield','42型谢菲尔德级','gb','D80',4,4,3,16,'mk8Gun seaDart firstSalvoGuide'],
    ['haruna','榛名级','jp','DDH-141',4,5,3,17,'adamsGun seaKingGroup passiveSonar asroc'],
    ['spruance','斯普鲁恩斯级','us','DD-963',5,5,4,22,'mk45Gun harpoonEarly seaSparrow quietArray asroc'],
    ['sovremenny','956型现代级','su','956',4,5,4,28,'ak130Gun moskit uragan'],
    ['udaloy','1155型无畏级','su','1155',4,5,3,27,'ak100Gun polinom metel ka27Pair kinzhal'],
  ];
  for (const [key,name,nation,hull,rarity,hp,move,radarCells,loadout] of coldDestroyers) {
    SHIP_CLASSES[key]={key,name,nation,hull,rarity,hp,move,radarCells,radarEvery:RADAR_INTERVAL,
      era:coldEraFor(key),category:'destroyer',art:key,len:3,width:1,moveCost:1,damage:null,
      skills:[...loadout.split(' '),'surfaceRadar']};
  }

  // 纯反潜航空队不生成固定翼战斗机。
  const midCarriers = [
    ['colossusMid','巨像级（战后轻型改装型）','gb','R15',1,4,1,4,2,2,0,
      ['lightDeckBomb','airScout']],
    ['majesticMid','尊严级（现代化改装型）','gb','R21',2,4,1,5,2,2,0,
      ['compactJetBomb','airScoutRadar','deckCycle']],
    ['bonaventure','尊严级（加拿大博纳旺蒂尔号反潜型）','ca','CVL 22',2,4,1,5,2,2,8,
      ['patrolBomb','airScoutRadar','trackerPatrol','passiveBuoy']],
    ['centaurMid','半人马级（反潜改装型）','gb','R12',3,4,1,6,3,2,10,
      ['heloStrike','airScoutRadar','aswHelicopter','hunterRelay']],
    ['essexCvs','埃塞克斯级（反潜航母型）','us','CVS-9',3,5,2,7,3,3,12,
      ['lightDeckBomb','airScoutRadar','hunterPair','passiveBuoy']],
    ['moskva','莫斯科级（1123型）','su','1123',3,4,2,7,3,3,16,
      ['moskvaGun','airScoutRadar','ka25Sweep','aswRocket','m11Storm']],
    ['clemenceau','克莱蒙梭级','fr','R98',4,5,2,7,4,3,0,
      ['britishJetBomb','airScoutRadar','alizeSearch','navalSpotter']],
    ['midwayMid','中途岛级（SCB-101.66型）','us','CV-41',4,6,2,9,3,3,0,
      ['forrestalBomb','agm12b','airScoutJet','shrike','heavyStrike','armoredDeck']],
    ['kiev','基辅级（1143型）','su','1143',4,5,2,8,3,3,17,
      ['kh23m','airScoutRadar','p500','aswHelicopter','m11Storm']],
    ['kittyHawk','小鹰级','us','CV-63',5,7,2,9,4,3,0,
      ['forrestalBomb','agm12bWave','airScoutWarning','jetRocketWave','shrike','deckReserve']],
    ['arkRoyalMid','大胆级（皇家方舟号 R09 现代化改装型）','gb','R09',5,6,2,9,3,3,0,
      ['britishJetBomb','aj168','airScoutWarning']],
    ['enterprise65','企业级','us','CVN-65',5,7,2,10,4,3,0,
      ['forrestalBomb','agm12c','airScoutJet','airScoutWarning','prowler','nuclearSortie']],
    ['nimitz','尼米兹级','us','CVN-68',5,7,2,11,3,3,0,
      ['nimitzBomb','airScoutWarning','vikingHunt','prowler','strikeVector']]
  ];
  const aswOnly=new Set(['bonaventure','centaurMid','essexCvs','moskva']);
  for (const [key,name,nation,hull,rarity,len,width,hp,move,moveCost,radarCells,skills] of midCarriers) {
    SHIP_CLASSES[key]={key,name,nation,hull,rarity,len,width,hp,move,moveCost,art:key,
      era:coldEraFor(key),category:'carrier',damage:0,skills,
      ...(radarCells?{radarCells,radarEvery:RADAR_INTERVAL}: {})};
    if (radarCells) skills.push('surfaceRadar');
  }

  // 冷战试配。制导、库存及声学性能独立于贴图与国家，可按后续时代替换。
  const coldBoats = [
    ['uCold','U级（英国）','gb',1,3,7,10,'straight',[],1,2],
    ['viicCold','VIIC型','de',1,5,7,10,'straight',['bubbleDecoy'],1],
    ['ixcCold','IXC型','de',1,7,7,10,'straight',[]],
    ['gatoCold','猫鲨级','us',2,8,7,10,'straight',['torpedo','hydrophone']],
    ['balaoCold','巴劳级','us',2,8,7,10,'straight',['dive','hiddenAim']],
    ['xxiCold','XXI型','de',3,8,7,10,'straight',['subSprint','silentRun'],2,0,0],
    ['zulu','611型祖鲁级','su',3,8,9,13,'passive',['torpedo','hydrophone','ambush']],
    ['nautilus','鹦鹉螺级','us',5,9,9,13,'passive',['periscope','nuclearCruise','reactorNoise'],2,0,3,'攻击核潜艇'],
    ['georgeWashington','乔治·华盛顿级','us',5,6,8,12,'wire',['periscope','silentRun','strategicRecon','fleetBriefing','strategicStrike'],3,1,3,'战略核潜艇'],
    ['whiskey','613型威士忌级','su',2,6,7,10,'straight',['silentRun','periscope']],
    ['romeo','633型罗密欧级','su',3,7,7,10,'passive',['surfaceWatch','bubbleDecoy','silentRun']],
    ['tang','唐级','us',4,8,8,11,'wire',['surfaceWatch','dive']],
    ['foxtrot','641型狐步级','su',4,8,8,12,'wake',['bubbleDecoy','subPing']],
    ['oberon','奥伯龙级','gb',4,8,9,12,'active',['silentRun','periscope']],
    ['november','627型十一月级','su',5,8,8,12,'combined',['subSprint','subPing'],2,1,2,'攻击核潜艇'],
  ];
  // 613 采用装有通气管的后期批次。电量取游戏平衡值，核动力艇不使用电池上限。
  const coldBatteries = {uCold:10,viicCold:8,ixcCold:7,gatoCold:9,balaoCold:9,xxiCold:12,zulu:13,whiskey:11, romeo:11, tang:12, foxtrot:14, oberon:13};
  for (const [key,name,nation,rarity,ammo,torpedoSelfDestructAt,torpedoRange,guidance,extra,len=2,cooldown=key==='tang'?0:1,noise=key==='oberon'?0:1,mission=null] of coldBoats) {
    const nuclear=!!mission;
    SHIP_CLASSES[key]={key,name,hull:name,art:key,nation,rarity,era:'cold',category:'submarine',
      len,width:1,hp:key==='november'?2:1,move:nuclear?3:2,damage:1,torpedoRange,torpedoSelfDestructAt,
      underwater:{guidance,ammo,cooldown,nuclear,damage:5,
        capacity:nuclear?null:coldBatteries[key],noise,mission},
      skills:['singleTorpedo',...extra]};
  }
  // 中期代表舰。型号、国籍、稀有度、格长、耐久、航速、搜索量和装备。
  const midCruisers = [
    ['fijiMid','斐济级（战后型）','gb',1,4,5,4,6,'fijiGun smokeCover areaBarrage'],
    ['brooklynMid','布鲁克林级（南美服役型）','ar',1,4,5,4,5,'brooklynGun closeAA'],
    ['deRuyter','德鲁伊特级（导弹改装型）','nl',2,4,5,4,9,'dutch152 terrier'],
    ['chapayevMid','恰巴耶夫级','su',2,4,5,4,13,'chapayevGun radarLink'],
    ['deGrasseMid','德格拉斯级','fr',2,4,5,4,10,'deGrasseGun vtAntiAir sustainedBarrage'],
    ['colbert','科尔贝尔级','fr',2,4,5,4,11,'colbertGun dualMainAA firstSalvoGuide'],
    ['sverdlovMid','斯维尔德洛夫级','su',3,4,6,4,12,'sverdlovGun calibratedRadar shortMoveFire'],
    ['tigerHeli','老虎级（直升机改装型）','gb',3,4,5,3,17,'tiger152 wessexGroup passiveBuoy'],
    ['galveston','加尔维斯顿级','us',3,4,6,4,13,'galvestonGun talos'],
    ['kyndaMid','58型肯达级','su',3,3,5,4,15,'p35Salvo kyndaGun m1Volna operatorGuidance'],
    ['albany','奥尔巴尼级','us',4,4,6,4,17,'mk38Twin talos tartar asroc'],
    ['belknap','贝尔纳普级','us',4,3,5,4,19,'mk42Single terrier asroc'],
    ['kara','1134B型卡拉级','su',4,4,6,4,18,'kashinGun m11Storm metel passiveSonar aswRocket'],
    ['longBeach','长滩级','us',5,4,7,3,30,'mk38Twin talos terrier asroc fixedArray'],
    ['virginia','弗吉尼亚级（核动力巡洋舰）','us',5,4,7,4,22,'mk45Gun harpoonEarly standardER quickAsroc'],
  ];
  const coldFrigates = [
    ['rigaMid','50型里加级','su',1,2,2,3,3,'rigaGun activeSonar depthCharge',{sonar:[3,2],charges:3}],
    ['chengduMid','01型成都级','cn',1,2,2,3,3,'chengduGun rigaTorpedo depthCharge',{charges:3,torpedoSelfDestructAt:8,torpedoRange:16}],
    ['jiangdong','053K型江东级','cn',1,2,2,3,4,'twin100 hq61'],
    ['whitbyMid','12型惠特比级','gb',2,2,3,3,4,'whitbyGun activeSonar aswMortar sonarRelay',{sonar:[5,1],mortar:[5,5,1]}],
    ['rothesayMid','12M型罗思西级','gb',2,2,3,3,6,'rothesayGun activeSonar',{sonar:[6,2]}],
    ['petya','159型别佳级','su',2,2,3,4,5,'petyaGun passiveSonar aswRocket'],
    ['jianghu','053H型江湖Ⅰ级','cn',2,2,3,3,4,'twin100 sy1'],
    ['leanderMid','利安得级','gb',3,2,3,3,8,'whitbyGun waspHunt activeSonar sonarTrack',{sonar:[5,1]}],
    ['garcia','加西亚级','us',3,3,4,3,7,'adamsGun passiveSonar asroc'],
    ['knox','诺克斯级','us',3,3,4,3,10,'mk42Single towedArray asroc seaSparrow'],
    ['chikugo','筑后级','jp',3,2,3,3,6,'petyaGun activeSonar asroc passiveSonar',{sonar:[6,1]}],
    ['broadsword','22型大刀级Ⅰ批次','gb',3,3,4,3,25,'exocet seaWolf lynxFlight passiveSonar'],
    ['krivak','1135型克里瓦克Ⅰ级','su',4,3,4,4,10,'kashinGun metel towedArray osaM'],
    ['perry','奥利弗·哈泽德·佩里级','us',5,3,4,3,13,'oto76 harpoonEarly standardMR lampsPair'],
    ['tromp','特龙普级','nl',5,3,4,3,21,'dutch120 harpoonEarly standardMR seaSparrow continuousSweep'],
  ];
  for (const [category,models] of [['cruiser',midCruisers],['frigate',coldFrigates]]) {
    for (const [key,name,nation,rarity,len,hp,move,radarCells,kit,options] of models) {
      SHIP_CLASSES[key]={key,name,hull:name,art:key,nation,rarity,len,hp,move,width:1,damage:null,
        era:coldEraFor(key),category,moveCost:category==='frigate'?1:2,radarCells,radarEvery:RADAR_INTERVAL,
        skills:[...kit.split(' '),'surfaceRadar'],...options};
    }
  }

  // 潜艇的动力由电池容量决定，任务由装备决定。高尔夫级是常规动力战略艇。
  const midBoats = [
    ['juliett','651型朱丽叶级','su',3,3,2,2,14,2,'passive',6,11,1,'p6'],
    ['echoII','675型回声Ⅱ级','su',4,3,2,3,0,3,'passive',6,12,1,'p6 nuclearCruise'],
    ['charlieI','670型查理Ⅰ级','su',3,2,1,3,0,2,'active',6,11,1,'p70'],
    ['charlieII','670M型查理Ⅱ级','su',4,2,2,3,0,2,'active',6,12,1,'p120'],
    ['whiskeyMid','613型威士忌级','su',1,2,1,2,10,1,'passive',6,10,1,'hydrophone subMine'],
    ['type033','033型','cn',1,2,1,2,12,1,'passive',7,11,1,'subPing subMine'],
    ['romeoMid','633型罗密欧级','su',1,2,1,2,11,1,'passive',7,11,1,'bubbleDecoy subMine'],
    ['foxtrotMid','641型狐步级','su',2,2,1,2,14,1,'wake',9,13,1,'subPing subMine'],
    ['type205','205型','de',2,1,1,2,9,0,'wire',5,10,1,'silentRun'],
    ['ming','035型明级','cn',2,2,1,2,14,1,'active',7,12,1,'subMine'],
    ['oberonMid','奥伯龙级','gb',3,2,1,2,15,0,'active',8,13,1,'silentRun bubbleDecoy subMine'],
    ['type209','209/1100型','de',3,1,1,2,13,0,'wire',7,13,0,'silentRun periscope'],
    ['agosta','阿戈斯塔级','fr',3,2,1,2,16,1,'wire',8,14,1,'silentRun bubbleDecoy subMine'],
    ['tango','641B型探戈级','su',3,2,2,2,18,1,'wake',10,14,1,'acousticTiles subMine'],
    ['han','091型汉级','cn',4,2,2,3,0,3,'active',9,14,1,'nuclearCruise subPing'],
    ['victor','671型维克托Ⅰ级','su',4,2,2,3,0,2,'wake',10,15,0,'subSprint'],
    ['thresher','长尾鲨级','us',4,2,1,3,0,1,'wire',10,15,1,'bowArray silentRun'],
    ['losAngeles','洛杉矶级','us',5,2,2,3,0,1,'combined',12,16,0,'bowArray nuclearCruise'],
    ['alfa','705型阿尔法级','su',5,2,2,4,0,3,'active',10,14,0,'highSpeedScope bubbleDecoy'],
    ['golf','629型高尔夫级（常规动力）','su',3,2,1,2,11,2,'passive',5,10,1,'surfaceWatch strategicRecon strategicStrike'],
    ['washingtonMid','乔治·华盛顿级','us',4,3,1,3,0,3,'wire',6,12,1,'periscope fleetBriefing strategicRecon strategicStrike'],
    ['lafayette','拉斐特级','us',4,3,1,3,0,2,'wire',7,13,1,'bubbleDecoy strategicRecon strategicStrike'],
    ['yankee','667A型杨基级','su',4,3,2,3,0,3,'wake',7,13,1,'subPing strategicRecon strategicStrike'],
    ['resolution','决心级','gb',5,3,1,3,0,1,'wire',7,14,1,'silentRun fleetBriefing strategicRecon strategicStrike'],
    ['redoutable','可畏级（法国）','fr',5,3,2,3,0,2,'active',7,14,1,'bubbleDecoy silentRun strategicRecon strategicStrike'],
    ['delta3','667BDR型德尔塔Ⅲ级','su',5,3,2,3,0,2,'wake',8,15,1,'distantRecon strategicRecon strategicStrike'],
  ];
  for (const [key,name,nation,rarity,len,hp,move,battery,noise,guidance,ammo,torpedoRange,cooldown,kit] of midBoats) {
    const skills=['singleTorpedo',...kit.split(' ')];
    const nuclear=battery===0;
    const mission=skills.includes('strategicStrike')?(nuclear?'战略核潜艇':'常规战略潜艇'):
      nuclear?(skills.some(k=>['p6','p70','p120'].includes(k))?'巡航导弹核潜艇':'攻击核潜艇'):null;
    SHIP_CLASSES[key]={key,name,hull:name,art:key,nation,rarity,len,hp,move,width:1,damage:1,
      era:coldEraFor(key),category:'submarine',torpedoRange,skills,
      underwater:{guidance,ammo,cooldown,nuclear,damage:5,capacity:battery||null,noise,mission}};
  }

  // 冷战后期代表舰。舰体与星级对应美术索引 294–487，三艘已跨期归档的舰保留原键。
  // 型号、舰名、国家、类别、星级、长宽、耐久、航速、搜索格数、技能。
  const lateSurface=[
    ['colossusLate','巨像级（南美服役型）','ar','carrier',1,4,1,6,3,20,'compactJetBomb airScoutRadar trackerPatrol'],
    ['vikrant','尊严级（印度改装型）','in','carrier',2,4,1,6,3,22,'compactJetBomb airScoutRadar alizeSearch chaff'],
    ['hermesLate','半人马级（垂直起降改装型）','gb','carrier',2,5,2,7,3,26,'harrierBomb airScoutRadar seaKingGroup fighterSweep esm'],
    ['moskvaLate','莫斯科级','su','carrier',3,4,2,7,3,32,'moskvaGun airScoutRadar ka25Sweep m11Storm aswRocket areaEcm'],
    ['garibaldiLate','朱塞佩·加里波第级（反潜直升机航母型）','it','carrier',3,4,1,6,3,32,'seaKingGroup airScoutRadar otomat aspide passiveSonar chaff'],
    ['principe','阿斯图里亚斯亲王级','es','carrier',3,4,1,6,3,31,'harrierBomb airScoutWarning seaKingGroup esm selfEcm'],
    ['invincible','无敌级','gb','carrier',3,4,2,7,3,34,'seaEagle airScoutWarning seaDart lynxFlight fighterSweep phalanx'],
    ['kievLate','基辅级','su','carrier',4,5,2,8,3,35,'kh23m airScoutRadar p500 aswHelicopter m11Storm osaM ak630Defense selfEcm'],
    ['midwayLate','中途岛级（最终改装型）','us','carrier',4,6,2,9,3,30,'hornetStrike forrestalBomb airScoutWarning harm seaSparrow phalanx'],
    ['forrestalLate','福莱斯特级（延寿改装型）','us','carrier',4,7,2,10,4,32,'intruderStrike airScoutWarning vikingHunt fighterSweep seaSparrow phalanx esm'],
    ['enterpriseLate','企业级（现代化改装型）','us','carrier',5,7,2,10,4,35,'hornetStrike airScoutWarning harm prowler fighterSweep phalanx advancedEcm'],
    ['nimitzLate','尼米兹级','us','carrier',5,7,2,11,3,36,'carrierWave nimitzBomb airScoutWarning fighterSweep seaSparrow phalanx advancedChaff'],
    ['kuznetsov','1143.5型库兹涅佐夫级','su','carrier',5,6,2,10,3,38,'flankerBomb airScoutRadar granit kinzhal fighterSweep ak630Defense esmPlus'],
    ['iowaLate','衣阿华级（1980年代导弹改装型）','us','battleship',5,5,2,12,4,34,'iowaGun tomahawkAS harpoonLate calibratedRadar armorPlate phalanx chaff'],
    ['sverdlovLate','斯维尔德洛夫级（晚期型）','su','cruiser',1,4,1,6,4,23,'sverdlovGun radarLink'],
    ['brooklynLate','布鲁克林级（南美现代化型）','ar','cruiser',1,4,1,6,3,22,'brooklynGun closeAA'],
    ['colbertLate','科尔贝尔级（导弹改装型）','fr','cruiser',2,4,1,5,3,28,'twin100 exocet masurca chaff'],
    ['kyndaLate','58型肯达级','su','cruiser',2,3,1,5,4,32,'p35Salvo kyndaGun m1Volna esm'],
    ['doria','安德烈亚·多里亚级','it','cruiser',2,3,1,5,3,30,'oto76 standardER activeSonar aswMortar'],
    ['kresta','1134型克列斯塔Ⅰ级','su','cruiser',3,3,1,5,4,32,'p35Salvo twinVolna passiveSonar aswRocket selfEcm'],
    ['krestaII','1134A型克列斯塔Ⅱ级','su','cruiser',3,3,1,6,4,32,'metel m11Storm towedArray aswRocket ak630Defense'],
    ['belknapLate','贝尔纳普级','us','cruiser',3,3,1,6,4,35,'mk42Single harpoonLate sm2er asroc phalanx areaEcm'],
    ['venetoLate','维托里奥·维内托级','it','cruiser',3,4,1,6,3,34,'oto76 otomat standardER passiveSonar esmPlus chaff'],
    ['longBeachLate','长滩级（1980年代改装型）','us','cruiser',4,4,1,7,3,39,'mk38Twin tomahawkAS sm2er asroc fixedArray phalanx esmPlus'],
    ['californiaLate','加利福尼亚级','us','cruiser',4,4,1,7,3,36,'mk45Gun harpoonLate sm2mr asroc fleetEcm phalanx'],
    ['virginiaLate','弗吉尼亚级','us','cruiser',4,4,1,7,3,37,'mk45Gun tomahawkAS sm2mr quickAsroc phalanx advancedChaff'],
    ['slava','1164型光荣级','su','cruiser',5,4,1,8,4,38,'ak130Gun p500 fort osaM ak630Defense advancedEcm'],
    ['ticonderoga','提康德罗加级（垂直发射型）','us','cruiser',5,4,1,8,4,43,'mk45Gun tomahawkAS sm2vls quickAsroc phalanx esmPlus fleetEcm'],
    ['kirovLate','1144型基洛夫级','su','cruiser',5,5,1,10,4,41,'ak100Gun granit fort osaM metel ak630Defense areaEcm'],
    ['gearingLate','基林级（晚期改装型）','us','destroyer',1,3,1,3,4,20,'framGun passiveSonar asroc earlyChaff'],
    ['fletcherLate','弗莱彻级（晚期改装型）','us','destroyer',1,3,1,3,4,19,'fletcherGun activeSonar depthCharge'],
    ['anshanLate','鞍山级','cn','destroyer',1,3,1,3,4,19,'gnevnyGun sy1'],
    ['kotlinLate','科特林级','su','destroyer',1,3,1,3,4,21,'ludaGun aswRocket passiveSonar'],
    ['ludaLate','051型旅大Ⅰ级','cn','destroyer',2,3,1,4,4,25,'ludaGun hy1 aswRocket earlyChaff'],
    ['kashinLate','61型卡辛级','su','destroyer',2,3,1,4,4,26,'kashinGun twinVolna activeSonar aswRocket selfEcm'],
    ['countyLate','郡级','gb','destroyer',2,3,1,4,3,28,'countyGun exocet seaSlug esm'],
    ['sheffieldLate','42型Ⅰ批次','gb','destroyer',3,3,1,4,3,32,'mk8Gun seaDart firstSalvoGuide esmPlus chaff'],
    ['adamsLate','查尔斯·亚当斯级','us','destroyer',3,3,1,4,4,30,'adamsGun standardMR asroc passiveSonar advancedChaff'],
    ['hatsuyuki','初雪级','jp','destroyer',3,3,1,4,3,31,'oto76 harpoonLate seaSparrow asroc phalanx'],
    ['harunaLate','榛名级','jp','destroyer',3,3,1,5,4,33,'adamsGun seaKingGroup seaSparrow passiveSonar asroc phalanx esm'],
    ['kidd','基德级','us','destroyer',5,3,1,5,4,36,'mk45Gun harpoonLate sm2mr quickAsroc areaEcm phalanx'],
    ['burke','阿利·伯克级（FlightⅠ）','us','destroyer',5,3,1,6,4,40,'mk45Gun harpoonLate sm2vls asroc phalanx advancedChaff esmPlus'],
    ['jianghuLate','053H型江湖Ⅰ级','cn','frigate',1,2,1,2,3,17,'twin100 sy1'],
    ['rigaLate','50型里加级','su','frigate',1,2,1,2,3,16,'rigaGun activeSonar depthCharge'],
    ['rothesayLate','12M型罗思西级','gb','frigate',1,2,1,2,3,19,'rothesayGun passiveSonar aswMortar'],
    ['jianghu2','053H1型江湖Ⅱ级','cn','frigate',2,2,1,3,3,20,'twin100 sy1 aswRocket'],
    ['garciaLate','加西亚级','us','frigate',2,3,1,3,3,24,'adamsGun asroc passiveSonar earlyChaff'],
    ['leanderLate','利安得级','gb','frigate',2,2,1,3,3,23,'whitbyGun waspHunt activeSonar chaff'],
    ['jianghu3','053H2型江湖Ⅲ级','cn','frigate',3,2,1,3,3,24,'twin100 yj8 aswRocket chaff'],
    ['krivakLate','1135型克里瓦克Ⅰ级','su','frigate',3,3,1,4,4,28,'kashinGun metel towedArray osaM selfEcm'],
    ['knoxLate','诺克斯级','us','frigate',3,3,1,4,3,27,'mk42Single towedArray asroc phalanx chaff'],
    ['bremen','不来梅级','de','frigate',4,3,1,4,3,30,'oto76 harpoonLate seaSparrow lynxFlight chaff'],
    ['maestrale','西北风级（意大利）','it','frigate',4,3,1,4,4,31,'mk42Single otomat aspide passiveSonar areaEcm'],
    ['perryLate','奥利弗·哈泽德·佩里级','us','frigate',4,3,1,4,3,30,'oto76 harpoonLate standardMR lampsPair phalanx esm'],
    ['duke','23型公爵级','gb','frigate',5,3,1,4,3,34,'mk8Gun harpoonLate seaWolf lynxFlight towedArray esmPlus'],
    ['perryLong','佩里级（长舰体型）','us','frigate',5,3,1,5,3,33,'oto76 harpoonLate standardMR lampsPair phalanx advancedChaff passiveSonar'],
  ];
  for (const [key,name,nation,category,rarity,len,width,hp,move,radarCells,kit] of lateSurface) {
    SHIP_CLASSES[key]={key,name,nation,category,rarity,len,width,hp,move,radarCells,radarEvery:RADAR_INTERVAL,
      era:'coldLate',art:key,hull:name,damage:null,moveCost:category==='cruiser'?2:['destroyer','frigate'].includes(category)?1:3,
      skills:[...kit.split(' '),'surfaceRadar'],ciwsMounts:key==='kievLate'||key==='kirovLate'||key==='kuznetsov'?8:undefined};
  }
  SHIP_CLASSES.iowaLate.skills.splice(1,0,'secondaryBattery');
  SHIP_CLASSES.iowaLate.secondaryShells=3;
  Object.assign(SHIP_CLASSES.rigaLate,{charges:4,depthRange:4});
  aswOnly.add('moskvaLate');
  aswOnly.add('garibaldiLate');
  // 型号、舰名、国家、星级、长宽、耐久、航速、电量、噪声、制导、弹量、航程、装填、专属技能。
  const lateBoats=[
    ['type033Late','033型','cn',1,2,1,1,2,13,2,'passive',6,10,1,'subMine'],
    ['whiskeyLate','613型威士忌级','su',1,2,1,1,2,11,2,'passive',6,10,1,'hydrophone'],
    ['type205Late','205型','de',1,1,1,1,2,10,0,'wire',5,11,1,'periscope silentRun'],
    ['mingLate','035型明级','cn',2,2,1,1,2,15,1,'active',8,12,1,'boatSonar subMine'],
    ['foxtrotLate','641型狐步级','su',2,2,1,1,2,15,1,'wake',9,14,1,'subPing subMine'],
    ['oberonLate','奥伯龙级','gb',2,2,1,1,2,16,0,'active',8,14,1,'boatSonar silentRun radioBuoy'],
    ['type206','206型','de',2,1,1,1,2,12,0,'wire',6,12,1,'boatSonar periscope subMine'],
    ['tangoLate','641B型探戈级','su',3,2,1,2,2,19,1,'wake',10,15,1,'acousticTiles subMine boatSonar'],
    ['type209Late','209/1200型','de',3,1,1,1,2,14,0,'wire',8,14,0,'silentRun periscope bubbleDecoy'],
    ['agostaLate','阿戈斯塔70型','fr',3,2,1,2,2,17,1,'wire',9,15,1,'sm39 silentRun bubbleDecoy'],
    ['type206a','206A型','de',4,1,1,1,2,15,0,'wire',7,15,0,'boatSonar periscope subMine silentRun'],
    ['harushio','春潮级','jp',4,2,1,2,2,19,0,'wire',10,16,0,'subHarpoon bowArray boatSonar bubbleDecoy'],
    ['kilo','877型基洛级','su',4,2,1,2,2,18,0,'wake',10,16,1,'acousticTiles boatSonar subMine silentRun'],
    ['kiloEKM','877EKM型基洛级','su',5,2,1,2,2,20,0,'combined',11,16,0,'acousticTiles subMine bubbleDecoy boatSonar'],
    ['walrus','海象级','nl',5,2,1,2,2,21,0,'wire',12,17,0,'subHarpoon radioBuoy silentRun boatSonar'],
    ['novemberLate','627A型十一月级','su',1,2,1,1,3,0,3,'passive',7,12,2,'subSprint reactorNoise'],
    ['hanLate','091型汉级','cn',2,2,1,2,3,0,3,'active',8,13,1,'nuclearCruise subPing'],
    ['victorLate','671型维克托Ⅰ级','su',2,2,1,2,3,0,2,'wake',10,15,1,'boatSonar subSprint'],
    ['thresherLate','长尾鲨级','us',2,2,1,2,3,0,1,'wire',10,15,1,'bowArray silentRun radioBuoy boatSonar'],
    ['valiant','勇士级','gb',2,2,1,2,3,0,2,'wire',9,14,1,'bubbleDecoy subSprint periscope'],
    ['sturgeon','鲟鱼级','us',3,2,1,2,3,0,1,'wire',11,16,1,'subHarpoon boatSonar bowArray radioBuoy'],
    ['victorII','671RT型维克托Ⅱ级','su',3,2,1,2,3,0,2,'wake',11,16,0,'subSprint bubbleDecoy subPing'],
    ['charlieLate','670型查理Ⅰ级','su',3,2,1,2,3,0,2,'active',7,12,1,'p70 radioBuoy'],
    ['rubis','红宝石级','fr',3,2,1,2,3,0,1,'wire',9,15,1,'sm39 boatSonar silentRun'],
    ['alfaLate','705型阿尔法级','su',4,2,1,2,4,0,3,'active',9,15,0,'highSpeedScope bubbleDecoy subSprint'],
    ['laLate','洛杉矶级Ⅰ批次','us',4,2,1,2,3,0,1,'combined',12,17,0,'subHarpoon boatSonar bowArray radioBuoy'],
    ['trafalgar','特拉法尔加级','gb',4,2,1,2,3,0,1,'wire',12,17,0,'subHarpoon acousticTiles silentRun bubbleDecoy'],
    ['improvedLA','688I型改进洛杉矶级','us',5,2,1,3,3,0,0,'combined',12,18,0,'subTomahawk boatSonar radioBuoy bowArray'],
    ['akula','971型阿库拉级','su',5,2,1,3,4,0,1,'combined',12,18,0,'acousticTiles silentRun boatSonar subSprint'],
    ['oscarII','949A型奥斯卡Ⅱ级','su',5,3,1,3,3,0,2,'wake',10,16,1,'subGranit radioBuoy boatSonar bubbleDecoy'],
    ['yankeeLate','667A型杨基级','su',2,3,1,2,3,0,3,'wake',6,12,1,'subPing'],
    ['lafayetteLate','拉斐特级','us',2,3,1,2,2,0,2,'wire',6,13,1,'bubbleDecoy'],
    ['xia','092型夏级','cn',3,3,1,2,2,0,3,'active',6,13,1,'subSprint'],
    ['deltaI','667B型德尔塔Ⅰ级','su',3,3,1,2,3,0,2,'wake',7,13,1,'subPing bubbleDecoy'],
    ['franklin','本杰明·富兰克林级','us',3,3,1,2,2,0,2,'wire',7,13,1,'fleetBriefing'],
    ['resolutionLate','决心级','gb',3,3,1,2,2,0,1,'wire',7,14,1,'silentRun fleetBriefing'],
    ['deltaLate','667BDR型德尔塔Ⅲ级','su',4,3,1,3,3,0,2,'wake',8,14,1,'distantRecon'],
    ['redoutableLate','可畏级（法国）','fr',4,3,1,2,3,0,1,'wire',8,15,1,'bubbleDecoy silentRun'],
    ['inflexible','不屈号改进型（法国）','fr',4,3,1,3,3,0,1,'wire',8,15,1,'distantRecon bubbleDecoy'],
    ['deltaIV','667BDRM型德尔塔Ⅳ级','su',5,3,1,3,3,0,1,'combined',9,15,1,'distantRecon acousticTiles'],
    ['ohio','俄亥俄级','us',5,3,1,3,3,0,0,'wire',9,16,1,'silentRun fleetBriefing bubbleDecoy'],
    ['typhoon','941型台风级','su',5,3,1,4,3,0,2,'wake',10,16,1,'acousticTiles bubbleDecoy distantRecon'],
  ];
  for (const [key,name,nation,rarity,len,width,hp,move,battery,noise,guidance,ammo,torpedoRange,cooldown,kit] of lateBoats) {
    const skills=['singleTorpedo',...kit.split(' ')];
    const strategic=['yankeeLate','lafayetteLate','xia','deltaI','franklin','resolutionLate','deltaLate','redoutableLate','inflexible','deltaIV','ohio','typhoon'].includes(key);
    if (strategic) skills.push('strategicRecon','strategicStrike');
    const mission=battery?null:strategic?'战略核潜艇':['charlieLate','oscarII'].includes(key)?'巡航导弹核潜艇':'攻击核潜艇';
    SHIP_CLASSES[key]={key,name,hull:name,art:key,nation,rarity,len,width,hp,move,damage:1,
      era:'coldLate',category:'submarine',torpedoRange,skills,
      underwater:{guidance,ammo,cooldown,nuclear:!battery,damage:5,capacity:battery||null,noise,mission}};
  }

  // 远距听音按艇型与任务分配。近距视野独立，战略艇只保留原有战略侦察。
  const boatListenCd = {
    xxi:2, xxiCold:2, nautilus:2, tang:2, oberon:2, november:2,
    ming:3, oberonMid:2, type209:2, agosta:3, tango:3, charlieII:3,
    han:2, victor:1, thresher:1, losAngeles:1,
    mingLate:3, oberonLate:2, type206:2, tangoLate:2, type206a:1,
    harushio:1, kilo:2, kiloEKM:1, walrus:1, victorLate:1, thresherLate:1,
    sturgeon:1, rubis:2, laLate:1, improvedLA:1, akula:1, oscarII:2
  };
  for (const key of Object.keys(boatListenCd)) {
    const skills=SHIP_CLASSES[key].skills;
    if (!skills.includes('boatSonar')) skills.splice(1,0,'boatSonar');
  }
  // 通信能力按侦察与导弹协同定位选配，不随动力类型或星级自动继承。
  for (const key of ['nautilus','oberonMid','thresher','losAngeles','echoII','charlieII'])
    SHIP_CLASSES[key].skills.push('radioBuoy');

  // 电池与冷战制导、抗炮击规则分开。IX C、VII C/41、伊-400 采用战时通气管配置。
  const wartimeBatteries = {
    uclass:10, viia:9, serie600:7, ixc:7, i15:9, i400:6,
    viic41:8, tclass:8, xxi:12, gato:9, balao:9
  };
  for (const cls of Object.values(SHIP_CLASSES)) {
    if (cls.category!=='submarine') continue;
    const capacity=cls.underwater?.capacity ?? wartimeBatteries[cls.key];
    if (!capacity) continue;
    const snorkel=cls.underwater?.capacity>0 || ['ixc','viic41','xxi','i400'].includes(cls.key);
    cls.batteryPack={capacity,charge:snorkel?'snorkel':'surfaceCharge'};
  }
  // 每局布雷次数、冷却回合。系游戏配额，不等于历史最大载雷量。
  const mineLoadouts = {
    type033Late:[2,4],mingLate:[3,3],foxtrotLate:[4,2],type206:[3,3],tangoLate:[5,2],type206a:[4,2],kilo:[4,2],kiloEKM:[5,2],
    whiskeyMid:[2,4],type033:[3,3],romeoMid:[3,3],foxtrotMid:[4,2],ming:[3,3],
    oberonMid:[3,3],agosta:[3,2],tango:[5,2],
    viicCold:[1,0], ixcCold:[3,3], gatoCold:[2,4], balaoCold:[2,4], xxiCold:[2,3],
    viia:[1,0], ixc:[3,3], viic41:[2,4], tclass:[3,3], xxi:[2,3],
    gato:[2,4], balao:[2,4],
    whiskey:[2,4], romeo:[3,3], tang:[2,3], foxtrot:[4,2], oberon:[3,3], november:[2,4]
  };
  for (const key of Object.keys(mineLoadouts)) {
    const skills=SHIP_CLASSES[key].skills;
    if (!skills.includes('subMine')) skills.push('subMine');
  }
  const sonarEquipment = {
    qClassCold: ['passiveSonar'],
    fletcherCold: ['passiveSonar','activeSonar'],
    sumnerCold: ['passiveSonar','activeSonar'],
    tribalCold: ['passiveSonar'],
    gearingCold: ['passiveSonar','activeSonar','lightAswTorpedo'],
    skory: ['passiveSonar'],
    surcoufT47: ['passiveSonar','activeSonar'],
    daringCold: ['passiveSonar','activeSonar'],
    kotlin: ['passiveSonar','aswRocket'],
    sherman: ['passiveSonar','activeSonar','lightAswTorpedo'],
    farragutCold: ['passiveSonar','activeSonar','asroc'],
    charlesAdams: ['passiveSonar','activeSonar'],
    commencementBay: ['passiveBuoy'],
    casablancaCold: ['passiveBuoy'],
    centaur: ['aswHelicopter'],
    benson: ['simpleHydrophone'],
    fletcher: ['simpleHydrophone'],
    sumner: ['simpleHydrophone'],
    battle: ['simpleHydrophone'],
  };
  for (const [key,skills] of Object.entries(sonarEquipment)) {
    SHIP_CLASSES[key].skills=[...SHIP_CLASSES[key].skills,...skills];
  }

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
    dreadnought: { key: 'dreadnought', name: '无畏号', classKey: 'dreadnought', rarity: 3, honored: true, skills: ['ramSub','postDreadnought'] },
    nassau: { key: 'nassau', name: '拿骚号', classKey: 'nassau', rarity: 2, honored: true, skills: ['nightRam'] },
    posen: { key: 'posen', name: '波森号', classKey: 'nassau', rarity: 3, honored: true, skills: ['crossfire'] },
    nelson: { key: 'nelson', name: '纳尔逊号', classKey: 'nelson', rarity: 3, honored: true, skills: ['malta'] },
    rodney: { key: 'rodney', name: '罗德尼号', classKey: 'nelson', rarity: 2, honored: true, skills: ['normandy'] },
    nagato: { key: 'nagato', name: '长门号', classKey: 'nagato', rarity: 3, honored: true, skills: ['pearlHarbor','loneBattleship'] },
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
    princeOfWales: { key:'princeOfWales', name:'威尔士亲王号', classKey:'kinggeorgev', rarity:4, honored:true, moveCost:4, skills:['primeVoyage'] },
    bismarck: { key:'bismarck', name:'俾斯麦号', classKey:'bismarck', rarity:4, honored:true, skills:['rhineExercise'] },
    tirpitz: { key:'tirpitz', name:'提尔皮茨号', classKey:'bismarck', rarity:5, honored:true, skills:['northernQueen'] },
    veneto: { key:'veneto', name:'维内托号', classKey:'veneto', rarity:3, honored:true, skills:['torpedoVeer'] },
    richelieu: { key:'richelieu', name:'黎塞留号', classKey:'richelieu', rarity:3, honored:true, skills:['unfinished','modernize'] },
    vanguard: { key:'vanguard', name:'前卫号', classKey:'vanguard', rarity:4, honored:true, skills:['unfired'] },
    yamato: { key:'yamato', name:'大和号', classKey:'yamato', rarity:5, honored:true, skills:['secretLaunch','beachShip'] },
    musashi: { key:'musashi', name:'武藏号', classKey:'yamato', rarity:5, honored:true, hp:SHIP_CLASSES.yamato.hp+4, skills:['fearlessTorpedo','unsinkableHull'] },
    // 信浓仍挂在大和级下，普通技能由独立的 baseSkills 配置。
    shinano: { key:'shinano', name:'信浓号', classKey:'yamato', category:'carrier', art:'shinano',
      rarity:5, honored:true, secondaryShells:0, kamikazeUses:3,
      baseSkills:['shokakuBomb','shokakuTorpedoBomber','airScout','kamikaze'],
      skills:['carrierConversion','incompleteArmament','deficientControl'] },
    karlsruhe: { key:'karlsruhe', name:'卡尔斯鲁厄号', classKey:'konigsberg', rarity:3, honored:true, skills:['landingCover'] },
    dido: { key:'dido', name:'黛朵号', classKey:'dido', rarity:2, honored:true, skills:['copenhagen'] },
    euryalus: { key:'euryalus', name:'欧律阿勒斯号', classKey:'dido', rarity:1, honored:true, skills:['medVeteran'] },
    phoenix: { key:'phoenix', name:'菲尼克斯号', classKey:'brooklyn', rarity:3, honored:true, skills:['pearlSurvivor'] },
    honolulu: { key:'honolulu', name:'火奴鲁鲁号', classKey:'brooklyn', rarity:3, honored:true, skills:['minorDamage'] },
    mogami: { key:'mogami', name:'最上号', classKey:'mogami', rarity:3, honored:true, moveCost:3, skills:['aviationRefit','fuelLeak'] },
    neworleans: { key:'neworleans', name:'新奥尔良号', classKey:'neworleans', rarity:4, honored:true, skills:['coconutBow'] },
    sanfrancisco: { key:'sanfrancisco', name:'旧金山号', classKey:'neworleans', rarity:3, honored:true, skills:['woundedFire'] },
    gorizia: { key:'gorizia', name:'戈里齐亚号', classKey:'zara', rarity:4, honored:true, skills:['narrowEscape'] },
    takao: { key:'takao', name:'高雄号', classKey:'takao', rarity:4, honored:true, skills:['floatingAA'] },
    maya: { key:'maya', name:'摩耶号', classKey:'takao', rarity:4, honored:true, skills:['aaRefit'] },
    tone: { key:'tone', name:'利根号', classKey:'tone', rarity:4, honored:true, skills:['pearlHarbor','scoutBoost'] },
    chikuma: { key:'chikuma', name:'筑摩号', classKey:'tone', rarity:5, honored:true, skills:['pearlHarbor','guidedFire'] },
    desmoines: { key:'desmoines', name:'德梅因号', classKey:'desmoines', rarity:5, honored:true, skills:['lateArrival','fireFirst'] },
    ward: { key:'ward', name:'沃德号', classKey:'wickes', rarity:3, honored:true, skills:['pacificFirst','wardASW'] },
    taylor: { key:'taylor', name:'泰勒号', classKey:'wickes', rarity:3, honored:true, skills:['sacrifice'] },
    z1936a: { key:'z1936a', name:'Z型1936A型号', classKey:'z1934', rarity:2, honored:true, skills:['topHeavy'] },
    tarigo: { key:'tarigo', name:'卢卡·塔里戈号', classKey:'navigatori', rarity:2, honored:true, skills:['deathTorpedoes'] },
    akigumo: { key:'akigumo', name:'秋云号', classKey:'kagero', rarity:4, honored:true, move:5, skills:['pearlHarbor','swiftMove'] },
    cossack: { key:'cossack', name:'哥萨克号', classKey:'tribal', rarity:5, honored:true, hp:SHIP_CLASSES.tribal.hp+2, skills:['supplyRaid','cutSupply','fineArmor'] },
    laffey: { key:'laffey', name:'拉菲号', classKey:'benson', rarity:4, honored:true, skills:['closeStrafe'] },
    inazuma: { key:'inazuma', name:'电号', classKey:'fubuki', rarity:4, honored:true, hp:6, skills:['peakDesign','weakStructure'] },
    mogador: { key:'mogador', name:'莫加多尔号', classKey:'mogador', rarity:4, honored:true, skills:['fantasqueDesign','backstab'] },
    mannertAbele: { key:'mannertAbele', name:'曼纳特·L·艾伯尔号', classKey:'sumner', rarity:4, honored:true, skills:['radarPicket','missileExplosion'] },
    akizuki: { key:'akizuki', name:'秋月号', classKey:'akizuki', rarity:5, honored:true, skills:['denseAANet','aswCollapse'] },
    barfleur: { key:'barfleur', name:'巴夫勒尔号', classKey:'battle', rarity:5, honored:true, skills:['missedWar'] },
  };

  const DRAFT_SIZE = 7;

  /* ---------------- 对战模式配置 ----------------
   * 对战模式的开局舰队、抽卡和节奏参数集中放在这里，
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
      lineSweep: { era: 'ww2', rarity: 1, category: '一次性支援卡', name: '横向搜索', icon: '━', scan: 'line',
        desc: '选择敌方一格，向左右各搜索 4 格，含中心共至多 9 格。情报保留至下回合结束。' },
      gridSweep: { era: 'ww2', rarity: 2, category: '一次性支援卡', name: '撒网搜索', icon: '⠿', scan: 'grid',
        desc: '选择敌方一格，在周围 5×5 内隔行隔列搜索 9 格，情报保留至下回合结束。' },
      diamondSweep: { era: 'ww2', rarity: 3, category: '一次性支援卡', name: '扇区排查', icon: '◇', scan: 'diamond',
        desc: '搜索距指定格上下左右合计不超过 2 格的菱形区域，最多 13 格，情报保留至下回合结束。' },
      patchRun: { era: 'ww2', rarity: 2, category: '一次性支援卡', name: '抢修撤离', icon: '✚', heal: 1, ap: 2,
        desc: '选择受损水面舰，恢复 1 HP，并补充 2 行动点，最多补至 6。' },
      rescueTeam: { era: 'ww2', rarity: 4, category: '一次性支援卡', name: '危舰救援', icon: '✚', heal: 5, critical: true,
        desc: '选择只剩 1～2 HP 的水面舰，恢复 5 HP。不能复活沉舰。' },
      tender: { era: 'ww2', rarity: 3, category: '一次性支援卡', name: '随队补给', icon: '⚓', groupHeal: 1, limit: 3, instant: true,
        desc: '为损失血量最多的 3 艘未沉水面舰各恢复 1 HP。' },
      regroup: { era: 'ww2', rarity: 3, category: '一次性支援卡', name: '紧急转进', icon: '↝', ap: 6, instant: true,
        desc: '将基础行动点补满至 6。保留已安排的行动及其消耗，不重置已行动标记。' },
      dockFleet: { era: 'ww2', rarity: 5, category: '一次性支援卡', name: '浮动船坞', icon: '⚓', groupHeal: 2, limit: 4, instant: true, once: true,
        desc: '为损失血量最多的 4 艘未沉水面舰各恢复 2 HP。每局限抽一次。' },
      smokeScreen: { era: 'ww2', rarity: 1, category: '增益卡', name: '烟幕掩护', icon: '≋', duration: 2, unit: true,
        desc: '选择一艘水面舰，含本回合共 2 回合，敌舰炮瞄准该舰所在格时散布 +1。' },
      aaCurtain: { era: 'ww2', rarity: 2, category: '增益卡', name: '防空火幕', icon: '✧', duration: 3, unit: true,
        desc: '选择一艘水面舰，含本回合共 3 回合，瞄准该舰所在格的敌机轰炸散布 +1。' },
      repairCrew: { era: 'ww2', rarity: 2, category: '增益卡', name: '随舰工班', icon: '✚', duration: 3, unit: true, tick: true,
        desc: '选择一艘水面舰，接下来 3 个回合开始时各恢复 1 HP。沉没或换舰后失效。' },
      rangeFinder: { era: 'ww2', rarity: 3, category: '增益卡', name: '远距测距仪', icon: '⌖', duration: 4, unit: true, requires: '舰炮',
        desc: '选择一艘有舰炮的水面舰，含本回合共 4 回合，主炮射程 +1 档。与炮术校正的射程加成不叠加。' },
      bombSight: { era: 'ww2', rarity: 3, category: '增益卡', name: '俯冲瞄准具', icon: '✈', duration: 4, unit: true, requires: '航空打击',
        desc: '选择一艘具备航空打击能力的水面舰，含本回合共 4 回合，该舰航空轰炸基础散布 −1，最低 0。' },
      shellHoist: { era: 'ww2', rarity: 4, category: '增益卡', name: '快速扬弹机', icon: '▲', duration: 3, unit: true, requires: '舰炮',
        desc: '选择一艘有舰炮的水面舰，含本回合共 3 回合，该舰常规舰炮齐射多发射 1 枚炮弹。' },
      fuelTrain: { era: 'ww2', rarity: 4, category: '增益卡', name: '油船编队', icon: '↝', duration: 3, instant: true, tick: true,
        desc: '接下来 3 个回合开始时各额外补充 1 行动点，最多补至 6。' },
      linkedFire: { era: 'ww2', rarity: 5, category: '增益卡', name: '联合火控', icon: '◎', duration: 3, instant: true, once: true,
        desc: '含本回合共 3 回合，全舰队舰炮和舰载机轰炸瞄准已侦察格时散布 −1，最低 0。每局限抽一次。' },
      outpost: {name: '前哨轮换',rarity: 1,category: '舰船升级',era: 'ww2',icon: '▲',sources: ['destroyer','cruiser'],sameTier: true,baseOnly: true,retain: true,desc: '选择一艘驱逐舰或巡洋舰，随机换成同星、同舰种的另一种基础型号。不出功勋舰，保留当前血量比例和本轮行动状态。'},
      reserveDD: {name: '后备舰艇',rarity: 1,category: '补船',era: 'ww2',icon: '＋',pool: ['destroyer'],range: [1,1],baseOnly: true,desc: '随机获得一艘1星驱逐舰，不出功勋舰。'},
      destroyerAid: {name: '驱逐舰增援',rarity: 2,category: '补船',era: 'ww2',icon: '＋',targeted: true,pool: ['destroyer'],desc: '随机获得一艘驱逐舰，星级随回合变化。'},
      escortAid: {name: '护航增援',rarity: 2,category: '补船',era: 'ww2',icon: '＋',targeted: true,pool: ['destroyer','cruiser'],tags: {any: ['编队防空','反潜']},range: [1,3],desc: '随机获得一艘具有「编队防空」或「反潜」能力的1～3星驱逐舰或巡洋舰。'},
      torpedoGroup: {name: '鱼雷分队',rarity: 2,category: '补船',era: 'ww2',icon: '＋',targeted: true,pool: ['destroyer','cruiser'],tags: '雷击',desc: '随机获得一艘具有「雷击」能力的驱逐舰或巡洋舰，星级随回合变化。'},
      roleSwap: {name: '战术换型',rarity: 2,category: '舰船升级',era: 'ww2',icon: '▲',sources: ['destroyer','cruiser'],roleChoice: true,refresh: true,desc: '选择一艘驱逐舰或巡洋舰，指定攻击型、信息型或支援型，随机换成符合该定位的同舰种舰船。可降星。'},
      strikeGroup: {name: '突击分队',rarity: 3,category: '补船',era: 'ww2',icon: '＋',targeted: true,pool: ['destroyer','cruiser'],tags: '攻击型',minimum: 2,desc: '随机获得一艘具有「攻击型」定位的驱逐舰或巡洋舰，基础型号最低2星。'},
      scoutGroup: {name: '侦察分队',rarity: 3,category: '补船',era: 'ww2',icon: '＋',targeted: true,pool: ['destroyer','cruiser'],tags: '信息型',desc: '随机获得一艘具有「信息型」定位的驱逐舰或巡洋舰，星级随回合变化。'},
      supportGroup: {name: '支援分队',rarity: 3,category: '补船',era: 'ww2',icon: '＋',targeted: true,pool: ['destroyer','cruiser'],tags: '支援型',desc: '随机获得一艘具有「支援型」定位的驱逐舰或巡洋舰，星级随回合变化。'},
      aswGroup: {name: '反潜分队',rarity: 3,category: '补船',era: 'ww2',icon: '＋',targeted: true,pool: ['destroyer','cruiser'],tags: '反潜',desc: '随机获得一艘具有「反潜」能力的驱逐舰或巡洋舰，星级随回合变化。'},
      aaGroup: {name: '防空分队',rarity: 3,category: '补船',era: 'ww2',icon: '＋',targeted: true,pool: ['destroyer','cruiser'],tags: '编队防空',desc: '随机获得一艘具有「编队防空」能力的驱逐舰或巡洋舰，星级随回合变化。'},
      subAid: {name: '潜艇支援',rarity: 3,category: '补船',era: 'ww2',icon: '＋',targeted: true,pool: ['submarine'],desc: '随机获得一艘潜艇，星级随回合变化，自动部署至敌方海域。'},
      escortCarrier: {name: '护航航母',rarity: 3,category: '补船',era: 'ww2',icon: '＋',targeted: true,pool: ['carrier'],range: [1,2],desc: '随机获得一艘1～2星航空母舰，不受当前回合星级下限影响。'},
      oldBattleship: {name: '旧式战列舰',rarity: 3,category: '补船',era: 'ww2',icon: '＋',targeted: true,pool: ['battleship'],range: [1,2],desc: '随机获得一艘1～2星战列舰，不受当前回合星级下限影响。'},
      classSwap: {name: '舰种转换',rarity: 3,category: '舰船升级',era: 'ww2',icon: '▲',sources: ['destroyer','cruiser'],sameTier: true,convert: ['destroyer','cruiser'],desc: '选择一艘驱逐舰或巡洋舰。驱逐舰随机换成同星巡洋舰，巡洋舰随机换成同星驱逐舰。可出功勋舰。'},
      radarAid: {name: '雷达增援',rarity: 4,category: '补船',era: 'ww2',icon: '＋',targeted: true,pool: ['destroyer','cruiser','carrier','battleship'],tags: '对海雷达',desc: '随机获得一艘具有「对海雷达」能力的水面舰船，星级随回合变化，可获得战列舰。'},
      battleLineAid: {name:'战列舰增援',rarity:4,category:'补船',era:'ww2',icon:'＋',targeted:true,pool:['battleship'],minimum:2,
        desc:'随机获得一艘战列舰，基础型号至少2星，星级上限随回合变化。'},
      fireAid: {name: '火控增援',rarity: 4,category: '补船',era: 'ww2',icon: '＋',targeted: true,pool: ['destroyer','cruiser','carrier','battleship'],tags: '火控支援',desc: '随机获得一艘具有「火控支援」能力的水面舰船，星级随回合变化，可获得战列舰。'},
      mineSub: {name: '水下封锁',rarity: 4,category: '补船',era: 'ww2',icon: '＋',targeted: true,pool: ['submarine'],tags: '布雷',minimum: 2,desc: '随机获得一艘具有「布雷」能力的潜艇，基础型号最低2星，自动部署至敌方海域。'},
      airAid: {name: '航空增援',rarity: 4,category: '补船',era: 'ww2',icon: '＋',targeted: true,pool: ['destroyer','cruiser','carrier','battleship','submarine'],tags: {any: ['航空打击','航空侦察']},minimum: 3,desc: '随机获得一艘具有「航空打击」或「航空侦察」能力的3星及以上舰船，星级上限随回合变化。'},
      roleRefit: {name: '定向改装',rarity: 4,category: '舰船升级',era: 'ww2',icon: '▲',roleChoice: true,desc: '选择一艘己方舰船，再指定攻击型、信息型或支援型。抽取符合该定位、同舰种且基础型号星级不低于原舰的舰船替换。'},
      eliteSelection: {name: '精锐选拔',rarity: 4,category: '舰船升级',era: 'ww2',icon: '▲',selectThree: true,desc: '选择一艘己方舰船，抽取3艘符合普通舰船升级条件的候选舰，从中选一艘替换。候选不足3艘时全部展示。'},
      awardHonor: {name: '功勋授予',rarity: 4,category: '舰船升级',era: 'ww2',icon: '▲',sameTier: true,honorOnly: true,desc: '选择一艘基础型号舰船，随机升级为该型号下的一艘功勋舰，基础型号保持不变。没有可用功勋舰时无法使用。'},
      fleetCall: {name: '舰队征召',rarity: 5,category: '补船',era: 'ww2',icon: '＋',targeted: true,pool: ['destroyer','cruiser','carrier','battleship','submarine'],roleChoice: true,selectThree: true,once: true,desc: '指定攻击型、信息型或支援型，随机生成3艘符合该定位的舰船，从中选一艘加入舰队。每局限抽一次。'},
      twinAid: {name: '双舰增援',rarity: 5,category: '补船',era: 'ww2',icon: '＋',pool: ['destroyer','cruiser'],range: [2,3],baseOnly: true,pair: true,once: true,desc: '分别随机获得一艘驱逐舰和一艘巡洋舰，基础型号均为2～3星，不出功勋舰。每局限抽一次。'},
      capitalRefit: {name: '主力舰改建',rarity: 5,category: '舰船升级',era: 'ww2',icon: '▲',sources: ['cruiser'],convert: ['carrier','battleship'],sameTier: true,once: true,desc: '选择一艘巡洋舰，将其改建为同星级的随机战列舰或航空母舰。可出功勋舰。每局限抽一次。'},
      frigateAid: {era:'cold',rarity:2,category:'补船',icon:'＋',targeted:true,name:'护卫舰增援',pool:['frigate'],
        desc:'随机获得一艘护卫舰，星级随回合变化。'},
      coastalAid: {era:'coldMid',rarity:2,category:'补船',icon:'＋',name:'近海巡防',pool:['frigate','destroyer','submarine'],range:[1,3],
        desc:'随机获得一艘1～3星护卫舰、驱逐舰或潜艇。潜艇自动部署到敌方海域。'},
      carrierAid: {era:'cold',rarity:4,category:'补船',icon:'＋',targeted:true,name:'航母增援',pool:['carrier'],minimum:3,
        desc:'随机获得一艘航空母舰，基础型号至少3星，上限随回合变化。'},
      oceanAid: {era:'cold',rarity:4,category:'补船',icon:'＋',targeted:true,name:'远洋调遣',pool:['cruiser','submarine'],choose:true,
        desc:'自选巡洋舰或潜艇，随机获得该舰种的一艘舰船。星级随回合变化，潜艇自动部署到敌方海域。'},
      taskAid: {era:'cold',rarity:4,category:'补船',icon:'＋',targeted:true,name:'特遣增援',roleChoice:true,
        pool:['frigate','destroyer','cruiser','carrier','battleship','submarine'],
        desc:'自选攻击型、信息型或支援型，随机获得一艘符合该定位的舰船。不限舰种，星级随回合变化。'},
      coldLine: { era:'cold', tactical:true, field:'own', rarity:3, category:'一次性支援卡', name:'海上警戒线', icon:'≡',
        desc:'点击己方海域，选一行或一列及其两侧相邻线。监听2回合，首次有敌艇穿越时报告一次模糊方位。静止不报。' },
      coldPatrol: { era:'cold', tactical:true, field:'own', radius:2, rarity:4, category:'一次性支援卡', name:'岸基反潜巡逻', icon:'✈',
        desc:'移动后搜索己方指定5×5区域一次，精确标记区内敌艇至下回合结束，不投雷。' },
      coldTrack: { era:'cold', tactical:true, field:'enemy', radius:0, rarity:5, once:true, category:'一次性支援卡', name:'海空联合搜索', icon:'◎',
        desc:'选择敌方海域一个已共享的水面接触，连续2次移动结算后各更新1格舰位。起始格已空则失联，不提供精准制导。每局限一张。' },
      coldPush: { era:'cold', tactical:true, field:'enemy', instant:true, front:GUN_FORWARD_DEPTH, rarity:2, category:'一次性支援卡', name:'逼退令', icon:'»',
        desc:'移动后、开火前，舰体进入敌方靠近交界线前7列的所有水面舰后撤2格，受阻即停。无需侦察，不报告命中。' },
      coldCurrent: { era:'cold', tactical:true, field:'enemy', radius:2, rarity:1, category:'一次性支援卡', name:'横切洋流', icon:'↕',
        desc:'选择敌方5×5海域。移动和逼退后，区内每艘水面舰独立随机向上或向下漂移1～2格。撞舰即停，双方各受1～2点伤害。撞边不受伤。' },
      coldAnchor: { era:'cold', unit:true, duration:2, rarity:2, category:'增益卡', name:'抛锚固守', icon:'⚓',
        desc:'选己方一艘水面舰，2回合内免疫逼退与洋流位移，仍会受碰撞伤害。当回合未移动时瞄准该舰的敌方舰炮散布+1（与烟幕卡不叠加）。' },
      coldBuoy: { era:'cold', tactical:true, rarity:1, category:'一次性支援卡', name:'听音浮标', icon:'◉', radius:4,
        desc:'在己方海域投放浮标，监听本回合和下回合半径 4 格内的潜艇。结算后只报告可疑区域，可能漏报或误报。最多同时部署 2 枚。' },
      coldQuiet: { era:'cold', tactical:true, rarity:2, category:'增益卡', name:'低速护航', icon:'≋', unit:true,
        desc:'选择己方水面舰。本回合和下回合若只移动 1 格，敌方鱼雷不会靠航行噪声锁定该舰。直接碰撞、尾流和主动制导仍有效。' },
      coldWatch: { era:'cold', tactical:true, rarity:2, category:'增益卡', name:'雷达值更', icon:'◎', unit:true,
        desc:'选择已开机且预热完毕的对海搜索雷达舰，下次自动搜索提前 1 回合。最快下回合触发，关机失效。' },
      coldRelief: { era:'cold', tactical:true, rarity:3, category:'增益卡', name:'战斗机换班', icon:'✈', unit:true,
        desc:'选择巡逻机受损的航母，补充 1 架巡逻战斗机。若已全损，整备缩短 1 回合，最快下回合恢复。' },
      airWarning: { era:'cold', rarity: 5, category: '一次性支援卡', name: '空中预警支援', icon: '◎', sensor:'support', size:7, rounds:3,
        desc:'指定敌方 7×7 海域，连续 3 回合显示区内水面舰的完整舰体和型号，不显示血量。每张使用一次。' },
      barrage: { rarity: 1, category: '增益卡', name: '弹幕覆盖', icon: '✹', instant: true, desc: '本回合下一次舰炮齐射额外发射 2 发。' },
      sonar: { rarity: 1, category: '一次性支援卡', name: '海面搜索', icon: '◉', instant: true, desc: '随机侦察敌方 6 格，至下个己方回合结束。' },
      calibration: { rarity: 2, category: '增益卡', name: '炮术校正', icon: '⊕', instant: true, desc: '本回合和下个己方回合内，下一次舰炮射程 +1 档，散布 −1，最低 0。' },
      repair: { rarity: 2, category: '一次性支援卡', name: '快速维修', icon: '✚', heal: 4, desc: '选择己方未沉舰船，恢复 4 HP。' },
      privilege: { rarity: 4, category: '一次性支援卡', name: '舰长特权', icon: '⚑', instant: true, desc: '补 1 技能点，用过技能的舰船可再次使用可用技能。保留移动限制、冷却和剩余次数。' },
      capital: { rarity: 4, category: '补船', name: '随机主力增援', icon: '⚓', pool: ['battleship', 'carrier'], desc: '随机获得一艘战列舰或航母（星级随回合变化），放到己方海域。' },
      refresh: { rarity: 1, category: '舰船升级', name: '舰艇轮换', icon: '↻', refresh: true,
        desc: '按当前回合的星级范围重抽同类舰船，可出功勋舰，也可能降星。' },
      refresh2: { rarity: 4, category: '舰船升级', name: '特别调拨', icon: '↻', refresh: true, uniform: true, range: [1, 5],
        desc: '重抽同类舰船，1–5 星等概率，不受回合限制，可出功勋舰。' },
      upgrade2: { rarity: 4, category: '舰船升级', name: '升星换装', icon: '▲', strict: true,
        desc: '在当前星级范围内，先抽取同舰种且星级更高的基础型号，再按正常概率抽取该型号的功勋舰，功勋星级不限。' },
      upgrade3: { rarity: 5, category: '舰船升级', name: '五星功勋换装', icon: '▲', range: [5, 5], guaranteedHonor: true,
        desc: '抽取同舰种的 5 星基础型号，必出该型号的功勋舰，功勋星级不限。若该型号无可用功勋舰，则获得基础舰。' },
      reinforce2: { rarity: 3, category: '补船', name: '巡洋舰增援', icon: '＋', pool: ['cruiser'],
        desc: '随机获得一艘巡洋舰，星级随回合变化，放到己方海域。' },
      reinforce3: { rarity: 4, category: '补船', name: '随机增援', icon: '＋', pool: SHIP_CATEGORIES.map(c => c.key),
        desc: '随机获得一艘舰船，星级随回合变化。潜艇自动部署到敌方海域。' },
      reinforce4: { rarity: 5, category: '补船', name: '自选舰种增援', icon: '＋', pool: SHIP_CATEGORIES.map(c => c.key), choose: true, once: true,
        desc: '自选舰种，星级随回合变化。潜艇自动部署到敌方海域。每局限抽一次。' },
      capital2: { rarity: 5, category: '补船', name: '自选主力增援', icon: '⚓', pool: ['battleship', 'carrier'], choose: true, once: true,
        desc: '自选战列舰或航母，星级随回合变化，放到己方海域。每局限抽一次。' },
      capital3: { rarity: 5, category: '补船', name: '精锐主力增援', icon: '⚓', pool: ['battleship', 'carrier'], choose: true, once: true, range: [4, 5], from: 20,
        desc: '第 20 回合起可用。自选战列舰或航母，按概率抽取 4 或 5 星，放到己方海域。每局限抽一次。' },
      assault: { once: true, rarity: 5, category: '一次性支援卡', name: '全舰突击', icon: '⚡', instant: true, desc: '全舰清除已行动标记，行动点补至 6，补 1 技能点并清除已用技能标记。每局限一张。' },
      landAir: {
        rarity: 3, category: '一次性支援卡', name: '陆基飞机支援', icon: '✈', strikeSkill: 'rogueLandAir',
        desc: '场外起飞 3 架飞机轰炸一个格子（可打未侦察海域）；每枚 2–3 伤，散布 0–1 格。',
      },
      upgrade: {
        rarity: 3, category: '舰船升级', name: '常规换装', icon: '▲',
        desc: '选择己方一艘在场舰船：按正常概率抽一艘同类型、型号星级不低于它的舰船替换它（功勋星级不限）。',
      },
      reinforce: {
        rarity: 2, category: '补船', name: '驱巡增援', icon: '＋',
        desc: '随机获得一艘巡洋舰或驱逐舰，星级随回合变化，放到己方海域。',
        pool: ['cruiser', 'destroyer'], // 增援卡可抽的类别
      },
    },
    // 普通抽船概率（卡牌与常规抽船共用）：1–5 星百分比；单槽出功勋号的概率
    gacha: { rarity: [30, 25, 20, 15, 10], honoredChance: 0.4 },
  };
  // 冷战中期第 13 回合起单独配表。highFleet 是普通轮抽中四五星时优先出舰队牌的概率。
  const midDraftRounds=[
    ...ROGUE.draft.rounds.filter(rd=>rd.ownTurn<13),
    {ownTurn:13,fleetOnly:true,weights:[15,23,34,22,6]},
    {ownTurn:16,highFleet:.75,weights:[14,18,29,26,13],lowCopies:2},
    {ownTurn:19,highFleet:.75,weights:[14,18,29,26,13],lowCopies:2},
    {ownTurn:22,fleetOnly:true,weights:[8,14,27,34,17]},
    {ownTurn:25,highFleet:.85,weights:[8,14,27,34,17],lowCopies:3},
    {ownTurn:28,highFleet:.85,weights:[8,14,27,34,17],lowCopies:3},
    {ownTurn:30,fleetOnly:true,weights:[4,9,25,40,22]}
  ].map(rd=>({options:5,picks:2,...rd,
    fleetMinimum:rd.fleetOnly && rd.ownTurn>=13 ? {补船:2,舰船升级:1} : null}));
  function rogueDraftRounds(era) {
    return era==='coldMid'?midDraftRounds:ROGUE.draft.rounds;
  }

  const fullRarityStart = era => ['coldMid','coldLate','modern'].includes(era);

  function rogueShipStage(era, turn) {
    const stage = ROGUE.shipStages.filter(s => s.from <= turn).pop() || ROGUE.shipStages[0];
    return {...stage, max:fullRarityStart(era) ? 5 : stage.max, era};
  }

  let rogueUnitSeq = 0;

  /** 肉鸽开局候选：某类别、星级不超过上限的「基础型号」classKey 列表（不含功勋号）。 */
  function rogueStartPool(category, cfg, era = 'ww2') {
    if (category==='frigate') return [];
    const conf = cfg || ROGUE.startFleet;
    const maxRarity = fullRarityStart(era) && conf === ROGUE.startFleet
      ? 5 : Math.max(1, Number(conf.maxRarity) || 5);
    const out = [];
    Object.keys(SHIP_CLASSES).forEach(function (classKey) {
      const cls = SHIP_CLASSES[classKey];
      if (!cls || cls.category !== category || (cls.era || 'ww2') !== era) return;
      if ((Number(cls.rarity) || 1) > maxRarity) return;
      out.push(classKey);
    });
    return out;
  }

  /** 按 ROGUE.startFleet 抽一支肉鸽初始舰队（基础型号；同型号允许重复，但实例 key 唯一）。 */
  function drawRogueStartFleet(era = 'ww2') {
    const conf = ROGUE.startFleet;
    const out = [];
    (conf.slots || []).forEach(function (category) {
      const pool = rogueStartPool(category, conf, era);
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
  function inShipPool(def, category) {
    return def.category === category || (def.key === 'shinano' && category === 'battleship');
  }

  function rogueNamedPool(category, minRarity, excludeKeys, tagFilter) {
    const out = [];
    const skip = excludeKeys || [];
    Object.keys(SHIPS).forEach(function (key) {
      const d = fleetDef(key);
      if (!d || !inShipPool(d, category)) return;
      if (d.rarity < minRarity) return;
      if (skip.indexOf(d.key) >= 0) return;
      if (!matchesShipTags(d, tagFilter)) return;
      out.push(d);
    });
    return out;
  }

  /** 某类别、星级 ≥ minRarity 的基础型号候选（rarity 取型号星级）。 */
  function rogueBasePool(category, minRarity, tagFilter, era='ww2') {
    const out = [];
    Object.keys(SHIP_CLASSES).forEach(function (classKey) {
      const cls = SHIP_CLASSES[classKey];
      if (!cls || cls.skills.includes('strategicStrike') || cls.category !== category || (cls.era || 'ww2') !== era) return;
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

  // 只继承明确列入冷战早期的牌。共用出牌逻辑和手牌 ID，差异仅在该时代生效。
  const coldMain = ['carrier','cruiser','destroyer','battleship'];
  const coldScreen = ['frigate','destroyer','cruiser'];
  const coldSurface = [...coldMain,'frigate'];
  const coldRoles = {strikeGroup:'攻击型',scoutGroup:'信息型',supportGroup:'支援型',
    torpedoGroup:'雷击',aswGroup:'反潜',aaGroup:'编队防空'};
  const coldVariants = {
    capital: {pool:coldMain,minimum:3,desc:'随机获得一艘航母、巡洋舰、驱逐舰或战列舰。基础型号至少 3 星，上限随回合变化。'},
    capital2: {pool:coldMain,minimum:3,desc:'自选航母、巡洋舰、驱逐舰或战列舰。基础型号至少 3 星，上限随回合变化。每局限抽一次。'},
    capital3: {pool:coldMain,desc:'第 20 回合起可用。自选航母、巡洋舰、驱逐舰或战列舰，抽取 4～5 星基础型号。每局限抽一次。'},
    refresh: {desc:'按当前回合的星级范围重抽同舰种基础型号，可能降星。'},
    refresh2: {desc:'重抽同舰种基础型号，不受回合限制。可用星级等概率。'},
    upgrade: {desc:'选择己方一艘在场舰船，换成当前星级范围内同舰种、星级不低于原舰的另一型号。'},
    upgrade2: {desc:'选择己方一艘在场舰船，换成当前星级范围内同舰种、星级更高的型号。'},
    upgrade3: {name:'五星换装',desc:'选择己方一艘在场舰船，换成同舰种的另一款 5 星基础型号。'},
    escortAid: {pool:coldScreen,desc:'随机获得一艘具有「编队防空」或「反潜」能力的 1～3 星护卫舰、驱逐舰或巡洋舰。'},
    radarAid: {pool:coldSurface,desc:'随机获得一艘具备「对海雷达」的水面舰，星级随回合变化。'},
    fireAid: {pool:coldSurface,desc:'随机获得一艘具备「火控支援」的水面舰，星级随回合变化。'},
    airAid: {pool:coldSurface,desc:'随机获得一艘具备「航空打击」或「航空侦察」的水面舰。基础型号至少 3 星，上限随回合变化。'},
    fleetCall: {pool:[...coldSurface,'submarine']},
    roleSwap: {sources:coldScreen,desc:'选择一艘护卫舰、驱逐舰或巡洋舰，指定攻击型、信息型或支援型，重抽符合定位的同舰种型号。可降星。'}
  };
  for (const [type,tag] of Object.entries(coldRoles)) {
    const tier=type==='strikeGroup'?'基础型号至少 2 星，上限随回合变化':'星级随回合变化';
    const pool=type==='aswGroup' ? ['frigate','destroyer'] : coldScreen;
    const kinds=type==='aswGroup' ? '护卫舰或驱逐舰' : '护卫舰、驱逐舰或巡洋舰';
    coldVariants[type]={pool,desc:'随机获得一艘具备「'+tag+'」的'+kinds+'。'+tier+'。'};
  }
  const coldImports = [
    'lineSweep','gridSweep','patchRun','rescueTeam','tender','regroup',
    'smokeScreen','aaCurtain','repairCrew','rangeFinder','bombSight','fuelTrain',
    'destroyerAid','subAid','escortCarrier','roleRefit','eliteSelection'
  ];
  const coldCards=Object.fromEntries([...coldImports,...Object.keys(coldVariants)].map(type=>
    [type,{...ROGUE.cards[type],...coldVariants[type],era:'cold'}]));

  // 后续时代独立登记通用技能，避免冷战早期将来的专属牌自动进入其他卡包。
  // 补船、升级沿用通用选舰规则，舰池由本局时代决定。
  const sharedPostwar = [
    ...coldImports,...Object.keys(coldVariants),
    'frigateAid','coastalAid','carrierAid','oceanAid','taskAid',
    'coldLine','coldPatrol','coldTrack','coldPush','coldCurrent','coldAnchor',
    'coldBuoy','coldQuiet','coldWatch','coldRelief','airWarning'
  ];
  const eraCards={cold:coldCards};
  for (const era of ['coldMid','coldLate','modern']) {
    eraCards[era]=Object.fromEntries(sharedPostwar.map(type=>
      [type,{...(coldCards[type] || ROGUE.cards[type]),era}]));
  }

  // 退池只影响新抽卡和图鉴，已经发到手里的牌仍按原效果结算。
  for (const [era,cards] of Object.entries(eraCards)) {
    for (const type of ['escortAid','fireAid','radarAid','airAid']) cards[type].retired=true;
    if (era!=='cold') cards.torpedoGroup.retired=true;
  }

  // 主力巡洋舰的门槛按基础型号判定，不能用功勋星级补足。
  for (const [type,desc] of Object.entries({
    capital:'随机获得至少3星的航母、战列舰或5星巡洋舰。优先航母，基础型号星级上限随回合变化。',
    capital2:'自选至少3星的航母、战列舰或5星巡洋舰。基础型号星级上限随回合变化。每局限抽一次。',
    capital3:'第20回合起可用。自选4～5星航母、战列舰或5星巡洋舰。每局限抽一次。'
  })) Object.assign(eraCards.coldMid[type],{pool:['carrier','battleship','cruiser'],minByKind:{cruiser:5},desc});
  eraCards.coldMid.capital.kindWeights={carrier:55,battleship:25,cruiser:20};

  eraCards.ww2={fireAid:{...ROGUE.cards.fireAid,retired:true}};
  // 后期仅有一款战列舰。保留随机抽取，避免通过自选舰种锁定五星型号。
  for (const era of ['coldLate','modern']) {
    const cards=eraCards[era];
    const descriptions={
      reinforce4:'自选护卫舰、驱逐舰、巡洋舰、航母或潜艇，星级随回合变化。潜艇自动部署到敌方海域。每局限抽一次。',
      capital2:'自选航母、巡洋舰或驱逐舰。基础型号至少3星，星级上限随回合变化。每局限抽一次。',
      capital3:'第20回合起可用。自选航母、巡洋舰或驱逐舰，抽取4～5星基础型号。每局限抽一次。'
    };
    for (const [type,desc] of Object.entries(descriptions)) {
      const rule=cards[type] || ROGUE.cards[type];
      cards[type]={...rule,era,desc,pool:rule.pool.filter(k=>k!=='battleship')};
    }
  }

  // 冷战中期目前只有一星成都级具备水面雷击能力。留到后期的手牌仍可使用。
  const midTorpedo=eraCards.coldMid.torpedoGroup;
  midTorpedo.lowerIfEmpty=true;
  midTorpedo.desc+='若留到后期且当前星级无符合型号，可抽取较低星级的同类舰。';

  function rogueCardRule(type,era='ww2') {
    if (!Object.hasOwn(ROGUE.cards,type)) return null;
    return eraCards[era]?.[type] || ROGUE.cards[type];
  }

  function rogueCardAvailable(type,era='ww2') {
    return rogueCardPlayable(type,era) && !rogueCardRule(type,era).retired;
  }

  function rogueCardPlayable(type,era='ww2') {
    const card=rogueCardRule(type,era);
    return !!card && (!card.era || card.era===era);
  }

  function rogueShipRange(type, stage, current) {
    const rule = rogueCardRule(type,stage?.era);
    let min = rule.range?.[0] || stage?.min || 1;
    const max = rule.range?.[1] || stage?.max || 5;
    min=Math.max(min,rule.minimum || 1);
    if (rule.lowerIfEmpty && !stage?.drafting && min>1 && !eligibleKinds(rule,stage,min,max).length)
      min=rule.minimum || 1;
    if (current && rule.sameTier) {
      const tier=SHIP_CLASSES[current.classKey].rarity;
      return {min:tier,max:tier,era:stage?.era || 'ww2'};
    }
    if (current && !rule.refresh) {
      const rarity = SHIP_CLASSES[current.classKey].rarity;
      min = Math.max(min, rarity + (rule.strict ? 1 : 0));
    }
    return { min, max, era: stage?.era || 'ww2' };
  }

  // 所有肉鸽抽船都先抽基础型号，再独立抽该型号的功勋舰。
  function replacementKinds(rule,current) {
    if (!current || (rule.sources && !rule.sources.includes(current.category))) return [];
    return rule.convert ? rule.convert.filter(k=>k!==current.category) : [current.category];
  }

  function rogueModels(category, excludeKeys, stage, type, current, role) {
    const rule = rogueCardRule(type,stage?.era);
    const { min, max } = rogueShipRange(type, stage, current);
    const skip = (excludeKeys || []).concat(current ? [current.key] : []);
    if (!rogueCardPlayable(type,stage?.era) || (rule.roleChoice && role && !SHIP_ROLES.includes(role))) return [];
    if (current && (current.era!== (stage?.era || 'ww2') || !replacementKinds(rule,current).includes(category))) return [];
    if (rule.honorOnly) return current?.base ? rogueNamedPool(category,1,skip).filter(d=>
      d.honored && d.classKey===current.classKey && d.era===current.era) : [];
    const tags=rule.roleChoice ? role || {any:SHIP_ROLES} : rule.tags;
    const bases = rogueBasePool(category, Math.max(min,rule.minByKind?.[category]||1),tags,stage?.era).filter(d => d.rarity <= max &&
      (rule.refresh || (!current?.base && !rule.retain) || d.classKey !== current.classKey));
    // 航母池可直接抽中信浓，不生成可重复的普通信浓或额外的基础舰级。
    if (!rule.baseOnly && category==='carrier' && (stage?.era || 'ww2')==='ww2' && !skip.includes('shinano')) {
      const ship=fleetDef('shinano');
      const rarity=SHIP_CLASSES[ship.classKey].rarity;
      if (rarity>=min && rarity<=max && matchesShipTags(ship,tags)) bases.push({...ship,rarity});
    }
    return bases;
  }

  function drawRogueShip(category, excludeKeys, stage, type, current, role, models) {
    const rule=rogueCardRule(type,stage?.era);
    const skip=(excludeKeys || []).concat(current ? [current.key] : []);
    const bases=models || rogueModels(category,skip,stage,type,current,role);
    if (rule.honorOnly) return bases.length ? pickGachaRarity(bases,rollGachaRarity()) : null;
    const tiers = ROGUE.gacha.rarity.map((weight, i) => ({
      weight: rule.uniform ? 1 : weight,
      bases: bases.filter(d => d.rarity === i + 1)
    })).filter(t => t.weight && t.bases.length);
    if (!tiers.length) return null;
    let roll = Math.random() * tiers.reduce((n, t) => n + t.weight, 0);
    const tier = tiers.find(t => (roll -= t.weight) < 0) || tiers[tiers.length - 1];
    const model = tier.bases[Math.floor(Math.random() * tier.bases.length)];
    if (model.key==='shinano') return fleetDef(model.key);
    if (!rule.baseOnly && (rule.guaranteedHonor || Math.random() < gachaHonoredChance())) {
      const honors = rogueNamedPool(category, 1, skip,role || rule.tags).filter(d => d.classKey === model.classKey && d.era===model.era);
      if (honors.length) {
        const picked=rogueInstantiate(pickGachaRarity(honors, rollGachaRarity()));
        if (picked.key==='shinano') picked.drawCategory=category;
        return picked;
      }
    }
    return rogueInstantiate(model, skip);
  }

  function drawRogueUpgrade(current, excludeKeys, stage, type = 'upgrade') {
    if (!current || rogueCardRule(type,stage?.era)?.category !== '舰船升级') return null;
    return rogueOffers(type,stage,current,excludeKeys)[0] || null;
  }

  function rogueOptions(type,stage,current,skip,role) {
    const rule=rogueCardRule(type,stage?.era);
    const kinds=current ? replacementKinds(rule,current) : rule.pool || [];
    return kinds.map(kind=>({kind,models:rogueModels(kind,skip,stage,type,current,role)})).filter(o=>o.models.length);
  }

  function pickFleetKind(pool,rule) {
    const weight=kind=>rule.kindWeights?.[kind] ?? 1;
    let roll=Math.random()*pool.reduce((sum,kind)=>sum+weight(kind),0);
    return pool.find(kind=>(roll-=weight(kind))<0) || pool[pool.length-1];
  }

  function rogueOffers(type,stage,current,skip=[],role) {
    const rule=rogueCardRule(type,stage?.era);
    const options=rogueOptions(type,stage,current,skip,role);
    const results=[];
    for (let i=0;i<(rule.selectThree ? 3 : rule.pair ? 2 : 1);i++) {
      const available=options.filter(o=>o.models.length && (!rule.pair || o.kind===rule.pool[i]));
      if (!available.length) break;
      const selected=available.length===1 ? available[0].kind : pickFleetKind(available.map(o=>o.kind),rule);
      const {kind,models}=available.find(o=>o.kind===selected);
      const ship=drawRogueShip(kind,skip,stage,type,current,role,models);
      if (!ship) break;
      results.push(ship);
      for (const o of options) o.models=o.models.filter(d=>d.classKey!==ship.classKey);
    }
    return rule.pair && results.length!==2 ? [] : results;
  }

  function validRogueShip(type,stage,current,ship,role) {
    const rule=rogueCardRule(type,stage?.era);
    if (!ship || ship.era!==stage.era || (rule.baseOnly && !ship.base) || (!rule.roleChoice && role) ||
        (rule.roleChoice && !SHIP_ROLES.includes(role)) || !matchesShipTags(ship,role || rule.tags)) return false;
    return rogueOptions(type,stage,current,[],role).some(o=>inShipPool(ship,o.kind) &&
      o.models.some(d=>d.base ? d.classKey===ship.classKey : d.key===ship.key));
  }

  // 随机增援和自选增援共用可用舰种，不能抽到当前时代尚无型号的空池。
  function reinforceCategories(type,stage) {
    const rule=rogueCardRule(type,stage?.era);
    if (!rule?.pool || !rogueCardPlayable(type,stage?.era) || (stage?.drafting && rule.retired)) return [];
    const {min,max}=rogueShipRange(type,stage);
    return eligibleKinds(rule,stage,min,max);
  }

  function eligibleKinds(rule,stage,min,max) {
    return rule.pool.filter(category=>Object.values(SHIP_CLASSES).some(cls=>
      !cls.skills.includes('strategicStrike') && cls.category===category && (cls.era||'ww2')===(stage?.era||'ww2') &&
      cls.rarity>=Math.max(min,rule.minByKind?.[category]||1) && cls.rarity<=max && matchesShipTags(cls,rule.tags)));
  }

  function drawRogueReinforce(excludeKeys, type = 'reinforce', stage, choice) {
    const rule = rogueCardRule(type,stage?.era);
    const pool = reinforceCategories(type,stage);
    if (!pool?.length || (rule.choose && !pool.includes(choice))) return null;
    const category = rule.choose ? choice : pickFleetKind(pool,rule);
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
      underwater: cls.underwater,
      batteryPack: cls.batteryPack,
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
      depthRange: cls.depthRange, terrierLimit: cls.terrierLimit,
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
    const classSkills = meta.baseSkills ?? cls.skills ?? [];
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
      tags: meta.tags || buildShipTags(cls.key, skills, meta.category),
      className: cls.name,
      category: meta.category || cls.category,
      move: Math.max(0, num(meta.move, Number(cls.move) || 0)),
      moveCost: num(meta.moveCost, Number.isFinite(Number(cls.moveCost)) ? Number(cls.moveCost) : null),
      nation: meta.nation || cls.nation || 'us',
      era: meta.era || cls.era || 'ww2',
      batteryPack: cls.batteryPack,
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
    const highDamagePercent = 20;
    const rollDamage = () => Math.random() < (100-highDamagePercent)/100 ? 2 : 3;
    return { ...gun, highDamagePercent, rollDamage, resolve: () => ({damage: rollDamage()}) };
  }

  function gun203(shells, spread, cooldown, twoDamagePercent = 50) {
    const gun = navalGun(shells, 1, 2, spread, 3, cooldown, '203mm');
    const oneDamageChance = (100 - twoDamagePercent) / 100;
    const rollDamage = () => Math.random() < oneDamageChance ? 1 : 2;
    return { ...gun, highDamagePercent:twoDamagePercent, rollDamage, resolve: () => ({damage: rollDamage()}) };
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

  // 距离均从防守海域边界向外量。载机从发射线前出到引导线，逐架判定失导。
  function guidedAirStrike(name,model,planes,min,cooldown,standoffDistance,guideDistance) {
    const tv=model==='aj168', aircraft=tv?'buccaneer':'a4';
    const flightArt=tv?'aircraft-buccaneer-martel':'aircraft-a4-'+model;
    return {name,air:true,jet:true,airMissile:true,airGuidance:'command',seeker:tv?'optical':'command',
      aircraft,flightArt,standoffDistance,guideDistance,
      flightPath:'low',speedBand:tv?'subsonic':'supersonic',
      uses:Infinity,cooldown,shells:planes,missilesPerPlane:1,spread:0,damageMin:min,damageMax:min+1,
      resolve:()=>({damage:min+Math.floor(Math.random()*2)}),
      desc:planes+' 架'+(tv?'掠夺者 S.2D':'A-4E 天鹰')+'各发射 1 枚导弹，攻击已发现的指定格。每枚 '+
        min+'–'+(min+1)+' 伤，基础散布 0，不追踪移动目标。载机前出'+(tv?'电视':'无线电')+
        '引导，被击落时对应导弹失效。冷却 '+cooldown+' 回合。'};
  }

  const VOLNA_KILL_RATE = 0.20;
  const TERRIER_KILL_RATE = 0.30;
  const VOLNA_AIR_REACH = 4;
  const TERRIER_AIR_REACH = 6;
  function shipMissile(name,missile,maxRange,guidanceRange,accuracy,damageMin,damageMax,uses,cooldown,shells=2) {
    const aim=missile==='lock'?'锁定已发现敌舰，追踪其移动后的舰位':
      '先射后导，可盲射。移动后搜索落点周围 3×3 内最近的一艘可攻击敌舰，搜索无果仍消耗次数';
    const reach=guidanceRange<maxRange?'独立制导 '+guidanceRange+' 格，持续侦察可延伸至 '+maxRange+' 格':'射程 '+maxRange+' 格';
    const salvo=shells>1?'向同一目标齐射 '+shells+' 枚，逐枚判定拦截与命中。':'';
    return {name,missile,maxRange,guidanceRange,accuracy,trackedAccuracy:1,searchRadius:1,shells,
      damageMin,damageMax,uses,cooldown,
      desc:salvo+aim+'。'+reach+'。每枚 '+damageMin+'–'+damageMax+' 伤，持续侦察下突防后必定命中。限 '+uses+' 次。'+(cooldown?'冷却 '+cooldown+' 回合。':''),
      resolve:()=>({damage:damageMin+Math.floor(Math.random()*(damageMax-damageMin+1))})};
  }
  function boatMissile(name,range,accuracy,min,max,uses,cooldown,surface=false) {
    const sk=shipMissile(name,'search',range,range,accuracy,min,max,uses,cooldown);
    const launch=surface?'自动上浮发射，暴露准确位置并保持上浮至下回合结束。':
      '水下发射，产生极大噪音，敌方获得持续 1 回合的模糊警告。';
    return {...sk,subLaunch:true,surfaceLaunch:surface,seeker:'active',desc:launch+'从艇艏计算直线距离。'+sk.desc};
  }
  function fleetSam(name,airReach,aircraftInterceptRate) {
    return {...passiveSkill(name,''),aaType:'missile',airReach,aircraftInterceptRate};
  }

  const rotorTypes={
    hermesLate:['海王 HAS.5','seaking-has5',1,8,5,2,6],moskvaLate:['卡-25PL','ka25pl',2,8,6,3,6],
    garibaldiLate:['ASH-3D 海王','ash3d',2,8,5,3,6],
    principe:['SH-3D 海王','sh3d',1,8,5,3,5],invincible:['山猫','lynx',2,9,5,2,4],
    kievLate:['卡-27','ka27',1,8,6,2,7],harunaLate:['海王','hss2',2,8,6,2,6],
    leanderLate:['黄蜂','wasp',1,9,4,2,0],bremen:['山猫 Mk.88','lynx-mk88',1,9,5,2,4],
    duke:['山猫','lynx',1,9,6,2,5],perryLate:['SH-2F','sh2f',1,8,5,2,5],
    perryLong:['SH-60B','sh60b',2,9,6,2,6],
    centaur:['威塞克斯','wessex',1,8,5,3,5],centaurMid:['威塞克斯','wessex',2,8,5,2,5],
    tigerHeli:['威塞克斯','wessex',1,8,5,2,5],leanderMid:['黄蜂','wasp',1,9,4,2,0],
    broadsword:['山猫','lynx',1,9,4,2,3],perry:['SH-2F','sh2f',1,8,5,3,5],
    haruna:['海王','hss2',2,7,6,3,6],moskva:['卡-25PL','ka25pl',2,7,6,3,6],
    kiev:['卡-25PL','ka25pl',1,7,6,3,6]
  };
  const rotorOptions={
    leanderMid:{as12:{weapon:'as12',ammo:1,listen:0,label:'反舰 · AS.12'}},
    broadsword:{seaskua:{weapon:'seaskua',ammo:2,listen:0,label:'反舰 · 海上贼鸥'}},
    moskva:{guide:{name:'卡-25Ts',art:'ka25ts',guide:2,ammo:0,listen:0,label:'目标指示 · 卡-25Ts'}},
    kiev:{guide:{name:'卡-25Ts',art:'ka25ts',guide:2,ammo:0,listen:0,label:'目标指示 · 卡-25Ts'}}
  };
  for (const key of ['invincible','duke','bremen']) rotorOptions[key]=rotorOptions.broadsword;
  rotorOptions.leanderLate=rotorOptions.leanderMid;
  rotorOptions.kievLate=rotorOptions.kiev;
  rotorOptions.moskvaLate=rotorOptions.moskva;
  function heloProfile(def,loadout='asw') {
    const type=rotorTypes[def?.classKey||def?.key];
    if (!type) return null;
    const [name,art,slots,speed,fuel,service,listen]=type;
    const options=rotorOptions[def.classKey||def.key]||{};
    if (loadout!=='asw' && !Object.hasOwn(options,loadout)) return null;
    return {name,art,slots,speed,fuel,service,listen,ammo:speed===7?2:1,label:'反潜 · '+name,
      loadouts:['asw',...Object.keys(options)],loadout,...options[loadout]};
  }
  function heloHunt(name) {
    return {name,depth:true,helicopter:true,range:8,radius:0,uses:Infinity,cooldown:0,
      desc:'部署一架独立反潜直升机。可自由转场、悬停监听并自动投雷，燃料耗尽自动返航。'};
  }

  // 技能与弹体分开，多种发射架可以共用同一种导弹。
  const MISSILE_ART = Object.freeze({
    otomat:'otomat',granit:'granit',subGranit:'granit',tomahawkAS:'tomahawk',subTomahawk:'tomahawk',harpoonLate:'harpoon',
    sm39:'sm39',subHarpoon:'ugm84',yj8:'yj8',aspide:'aspide',masurca:'masurca',
    sm2mr:'sm2mr',sm2er:'sm2er',sm2vls:'sm2vls',fort:'fort',
    seaEagle:'seaeagle',hornetStrike:'agm84a',intruderStrike:'agm84a',carrierWave:'agm84a',harm:'agm88a',
    aim54a:'aim54a',aim7f:'aim7f',aim9l:'aim9l',r60:'r60',r27:'r27',
    as12:'as12',seaskua:'seaskua',
    p6:'p6',p70:'p70',p120:'p120',
    sy1:'sy1',hy1:'hy1',p35Salvo:'p35',p500:'p500',moskit:'moskit',harpoonEarly:'harpoon',exocet:'exocet',
    asroc:'asroc',adamsAsroc:'asroc',quickAsroc:'asroc',metel:'metel',
    talos:'talos',terrier:'terrier',tartar:'tartar',standardMR:'sm1mr',standardER:'sm1er',
    seaSparrow:'seasparrow',seaSlug:'seaslug',seaDart:'seadart',seaWolf:'seawolf',hq61:'hq61',
    m1Volna:'volna',twinVolna:'volna',m11Storm:'shtorm',osaM:'osam',uragan:'uragan',kinzhal:'kinzhal',
    aim9b:'aim9b',aim7e:'aim7e',firestreak:'firestreak',kh23m:'kh23m',shrike:'aim7e',
    agm12b:'agm12b',agm12bWave:'agm12b',agm12c:'agm12c',aj168:'aj168'
  });

  const SKILLS = {
    harrierBomb:jetBomb(2,3),
    flankerBomb:{...jetBomb(2,4),aircraft:'su33'},
    phalanx:{...passiveSkill('密集阵近防炮','自动拦截突破外层防御的导弹，保护本舰与近邻。雷达静默时停用。'),aaType:'ciws'},
    aspide:fleetSam('蝮蛇',4,.34),masurca:fleetSam('马舒尔卡',7,.32),
    sm2mr:fleetSam('标准-2 中程',9,.42),sm2er:fleetSam('标准-2 增程',13,.44),
    sm2vls:fleetSam('标准-2 垂直发射型',11,.44),fort:fleetSam('S-300F 堡垒',12,.43),
    otomat:shipMissile('奥托马特','lock',49,36,.89,3,5,8,1),
    granit:shipMissile('P-700 花岗岩','search',60,41,.90,5,7,8,2),
    tomahawkAS:shipMissile('BGM-109B 反舰战斧','search',59,38,.88,4,6,8,2),
    harpoonLate:shipMissile('RGM-84 鱼叉','lock',48,38,.92,3,5,8,1,3),
    yj8:shipMissile('鹰击-8','lock',36,31,.86,3,5,6,1),
    sm39:boatMissile('SM39 飞鱼',18,.88,3,5,4,2),
    subHarpoon:boatMissile('UGM-84 潜射鱼叉',23,.90,3,5,5,2),
    subGranit:boatMissile('P-700 潜射花岗岩',34,.90,5,7,8,2),
    subTomahawk:boatMissile('UGM-109B 反舰战斧',32,.88,4,6,6,2),
    dutch152:navalGun(4,0,1,1,2,0,'152mm'),
    colbertGun:navalGun(9,0,1,2,1,0,'127mm'),
    tiger152:navalGun(5,0,1,1,2,0,'152mm'),
    galvestonGun:navalGun(6,0,1,2,2,0,'152mm'),
    mk38Twin:navalGun(4,0,1,1,1,0,'127mm'),
    mk42Single:navalGun(3,0,1,1,1,0,'127mm'),
    twin100:navalGun(4,0,1,2,1,0,'100mm'),
    petyaGun:navalGun(4,0,1,2,1,0,'76mm'),
    oto76:navalGun(5,0,1,1,1,0,'76mm'),
    dutch120:navalGun(5,0,1,1,1,0,'120mm'),
    p6:boatMissile('P-6 反舰导弹',26,.80,4,7,4,2,true),
    p70:boatMissile('P-70 紫水晶',16,.85,3,5,6,2),
    p120:boatMissile('P-120 孔雀石',22,.85,4,6,6,2),
    as12:{...shipMissile('AS.12','lock',25,25,.75,1,2,1,0,1),rotorWeapon:true},
    seaskua:{...shipMissile('海上贼鸥','lock',31,31,.85,1,2,2,0,1),rotorWeapon:true},
    exocet:shipMissile('MM38 飞鱼','lock',37,37,.85,3,5,4,1),
    talos:fleetSam('黄铜骑士防空导弹',12,0.25),
    standardER:fleetSam('标准-1 远程防空导弹',11,0.35),
    hq61:fleetSam('红旗-61',3,0.2),
    seaWolf:fleetSam('海狼近程防空导弹',2,0.4),
    osaM:fleetSam('黄蜂-M 防空导弹',3,0.2),
    fixedArray:passiveSkill('分区扫海','对战中将敌方海域分为九区。雷达先在每个有候选格的分区选 1 格，再补足搜索量，减少重复扫同一片海域。'),
    quickAsroc:{name:'双臂快速装填',depth:true,range:10,radius:2,homing:true,optionalLock:true,uses:6,cooldown:1,
      desc:'发射阿斯洛克反潜导弹。10 格内追踪精确定位的敌艇，或搜索落点 5×5 内最近一艘敌艇，2 伤，可被诱饵引开。限 6 次，冷却 1 回合。'},
    wessexGroup:heloHunt('威塞克斯部署'),
    waspHunt:heloHunt('黄蜂部署'),
    lynxFlight:heloHunt('山猫部署'),
    lampsPair:heloHunt('LAMPS 部署'),
    towedArray:{...passiveSkill('拖曳声呐','静止时被动监听距离增加 4 格，移动 1 格时增加 2 格，移动 2 格及以上暂停。'),hydrophoneSpeed:1},
    acousticTiles:passiveSkill('消声瓦','未开火或充电时，停艇或仅移动 1 格可将本艇噪声降低一级。'),
    bowArray:passiveSkill('大型艇艏阵列','被动监听水面舰的距离增加 3 格，静止时方位误差缩小 1 格，最小 1 格。情报仅供本艇使用。'),
    highSpeedScope:passiveSkill('高速截击','高速移动时仍保留艇艏周围 2 格精确视野，被动监听照常暂停。'),
    distantRecon:passiveSkill('远程通信','战略侦察额外搜索 8 格，仍会暴露本艇。'),
    framGun:navalGun(4,0,1,2,1,0,'127mm'),
    kotlinBow:navalGun(3,0,1,2,1,0,'130mm'),
    hamburgGun:navalGun(6,0,1,1,1,0,'100mm'),
    ludaGun:navalGun(5,0,1,2,1,0,'130mm'),
    kashinGun:navalGun(6,0,1,2,1,0,'76mm'),
    countyGun:navalGun(5,0,1,2,1,0,'114mm'),
    mk8Gun:navalGun(4,0,1,1,1,0,'114mm'),
    mk45Gun:navalGun(6,0,1,1,1,0,'127mm'),
    ak130Gun:navalGun(8,0,1,1,1,0,'130mm'),
    ak100Gun:navalGun(6,0,1,1,1,0,'100mm'),
    ak630Defense:{...passiveSkill('AK-630 近防炮','自动以密集炮火拦截突破外层防御的导弹，保护本舰和附近友舰。雷达静默时停用。'),aaType:'ciws'},
    sy1:shipMissile('上游一号','lock',35,35,.80,3,5,4,2),
    hy1:shipMissile('海鹰一号','lock',43,35,.85,3,6,6,2),
    harpoonEarly:shipMissile('RGM-84 鱼叉','search',44,36,.85,3,5,8,1),
    moskit:shipMissile('3M80 白蛉','lock',50,40,.90,4,7,8,2),
    twinVolna:fleetSam('双联装 M-1 防空系统',4,0.3),
    seaSlug:fleetSam('海参防空导弹',7,0.2),
    standardMR:fleetSam('标准-1 中程防空导弹',6,0.3),
    seaDart:fleetSam('海标枪防空导弹',10,0.35),
    seaSparrow:fleetSam('海麻雀防空导弹',3,0.25),
    uragan:fleetSam('M-22 飓风',6,0.35),
    kinzhal:fleetSam('匕首近程防空导弹',3,0.3),
    dashDrone:{name:'DASH 无人反潜机',depth:true,range:10,radius:1,homing:true,uses:3,cooldown:2,
      desc:'10 格内投放自导鱼雷，在落点 3×3 内攻击最近一艘敌艇，2 伤，可被诱饵引开。限 3 次，冷却 2 回合。'},
    seaKingGroup:heloHunt('海王部署'),
    fighterSweep:{name:'战斗机扫荡',uses:Infinity,cooldown:2,jet:true,fighterType:'jet',
      desc:'派战斗机进入敌方海域，在指定 5×5 区域内近距攻击一架直升机，受巡逻机和舰队防空拦截。不提供水面情报。冷却 2 回合。'},
    quietArray:{...passiveSkill('低噪声航行','被动监听敌艇。移动 2 格仍保持完整监听距离，移动 3 格时缩短 2 格，移动 4 格暂停。'),hydrophoneSpeed:2},
    polinom:{...passiveSkill('多项式声呐','被动监听距离增加 3 格。静止时定位误差缩小 1 格。移动 2 格时距离缩短 2 格，3 格起暂停。'),hydrophoneSpeed:1},
    metel:{name:'暴风雪反潜导弹',depth:true,range:18,radius:2,homing:true,optionalLock:true,uses:8,cooldown:2,
      desc:'18 格内投放自导鱼雷。点选精确定位的敌艇可追踪，否则搜索落点 5×5。攻击一艘，2 伤，可被诱饵引开。限 8 次，冷却 2 回合。'},
    ka27Pair:{name:'卡-27 双机猎潜',depth:true,range:12,radius:2,locate:1,homing:true,targets:2,uses:Infinity,cooldown:3,
      desc:'12 格内搜索 5×5，标记敌艇至下回合结束。两机分别攻击一艘敌艇，各 2 伤，可被诱饵引开。冷却 3 回合。'},
    fireFirst: {name:'火力至上',uses:2,cooldown:4,desc:'不消耗技能点。下次主炮齐射可选择两个不同格子，各发射 5 发炮弹，共 10 发。限 2 次，冷却 4 回合。'},
    pacificFirst: passiveSkill('太平洋第一枪','本舰在场时，友方首次击沉敌方单位后，所有存活友军恢复 1 点血量，下次攻击每发命中增伤 1。每局触发 1 次。'),
    sacrifice: {name:'自我牺牲',uses:1,cooldown:0,desc:'牺牲本舰，在本舰附近复活 1 艘已沉没的友舰，恢复其最大血量的 1/3，向上取整。限 1 次。'},
    sacrificeTorpedo: passiveSkill('牺牲鱼雷','最大血量增加 2 点。鱼雷使用次数减少 1 次，冷却增加 1 回合。'),
    supplyRaid: {name:'攻击补给船',unavailable:true,uses:1,cooldown:0,desc:'暂未开放。选择已探查的敌方补给船，突入其附近，双方技能失效 1 回合。回合末若双方仍存活，各受到对方当前血量的伤害，随后本舰返回原位。限 1 次。'},
    closeStrafe: passiveSkill('近距离扫射','敌方水面舰突入己方海域后，首次被己方水面舰在 6 格内发现时，本舰自动对其齐射 1 次。每艘敌舰每次突入限触发 1 次。'),
    peakDesign: passiveSkill('设计巅峰','最大血量增加 3 点，每发攻击命中增伤 1。'),
    weakStructure: passiveSkill('结构强度不足','剩余血量降至 3 点及以下时，永久失去「设计巅峰」，最大血量恢复为 3 点，当前血量不额外扣减。'),
    scoutBoost: passiveSkill('侦察强化','侦察机侦察冷却减少 1 回合，降至 1 回合。'),
    guidedFire: passiveSkill('引导射击','本舰在场时，友方单位攻击已探查的敌舰，散布减少 1 格，最低为 0。'),
    topHeavy: passiveSkill('头重脚轻','本舰炮击散布增加 1 格，炮弹和鱼雷每发命中增伤 1。'),
    deathTorpedoes: passiveSkill('沉没鱼雷','本舰被击沉后，向敌方海域随机发射 2 枚鱼雷。各自判定航向、哑弹和自爆，不消耗剩余次数。'),
    swiftMove: passiveSkill('高速机动','移动距离增加 1 格，每次最多移动 5 格。'),
    wardASW: passiveSkill('反潜','本舰每次命中潜艇时增伤 1。'),
    cutSupply: passiveSkill('切断补给','本舰每击沉 1 个敌方单位，随机使 1 艘存活敌舰的 1 个主动技能冷却永久增加 1 回合。'),
    fineArmor: passiveSkill('优秀装甲','最大血量增加 2 点。'),
    fantasqueDesign: passiveSkill('空想设计','本舰攻击命中巡洋舰时，每发伤害增加 1 点。'),
    backstab: passiveSkill('背刺','本舰每次受到友方伤害时，额外受到 0–1 点伤害，两种结果各有 50% 概率。'),
    radarPicket: passiveSkill('雷达哨戒','本舰任一舰体格位于己方海域靠近交界线的前 6 列时，对海搜索雷达每次多搜索 5 格，共 13 格。'),
    missileExplosion: passiveSkill('导弹爆炸','本舰受到导弹命中时，每枚导弹伤害增加 2 点。'),
    lopsided: passiveSkill('偏科','本舰鱼雷冷却增加 1 回合，增至 2 回合。'),
    denseAANet: passiveSkill('密集防空网','己方另有能拦截或击落飞机的单位在场时，本舰防空网的基础击落概率由 20% 提高至 40%。'),
    aswCollapse: passiveSkill('反潜溃败','本舰在场时，友方航母每次受到潜艇伤害，额外受到 0–1 点伤害，两种结果各有 50% 概率。'),
    missedWar: passiveSkill('错过战争','每局触发 1 次。双方连续 2 回合未造成伤害时，本舰血量和上限各增加 1 点。此后每多 1 回合无伤再各增加 1 点。任一方造成伤害后停止增长，此后每过 2 回合上限降低 1 点，降至初始的 4 点后永久失效。'),
    landingCover: passiveSkill('掩护登陆','其他友方水面舰主炮齐射时，若瞄准格在本舰射程内，本舰向该格支援射击 1–2 发 150mm 炮弹，每发 0–1 伤，散布 0–2 格。不消耗技能点。'),
    coconutBow: passiveSkill('椰木舰艏','每局 1 次。首次受到致命伤害时取消该次伤害，血量变为 2 点，向己方后场后退 5 格。受阻时退至可到达的最远格。'),
    narrowEscape: {name:'逃过一劫',uses:1,cooldown:0,desc:'每局 1 次。交战前离场，期间不能行动或被攻击。3 回合后在原位满血返回。离场期间若无其他主力舰存活则判负。'},
    floatingAA: {name:'防空浮炮台',uses:1,cooldown:0,desc:'每局 1 次。公开本舰位置，最大血量降至 3 点，当前血量不超过新上限。此后攻击本舰的飞机额外有 20% 概率被击落。'},
    aaRefit: passiveSkill('防空改装','203mm舰炮齐射由 4 发减至 3 发。攻击本舰的飞机额外有 20% 概率被击落。'),
    copenhagen: passiveSkill('哥本哈根受降','133mm舰炮齐射后，随机选中 1 艘存活敌舰，其航空主动技能冷却延长 1 回合。未冷却的航空技能下回合也无法使用。'),
    medVeteran: passiveSkill('地中海老兵','本舰技能不受延长冷却的效果影响，正常计算技能自身冷却。'),
    pearlSurvivor: passiveSkill('珍珠港幸存','每次受到增伤、技能卡或持续伤害时，额外伤害减少 1 点，最低为 0。普通攻击的基础伤害不变。'),
    minorDamage: passiveSkill('轻微损伤','回合结束时，若本回合恰好损失 1 点血量且仍存活，恢复 1 点血量。累计恢复 3 点后失效。'),
    aviationRefit: passiveSkill('航空巡洋舰改装','侦察机侦察改为选择两个不同格子，各派 1 架侦察机。限 3 次，冷却 2 回合。'),
    fuelLeak: passiveSkill('油仓破裂','移动额外消耗 1 点行动点，共消耗 3 点。'),
    woundedFire: passiveSkill('负伤参战','本回合受到至少 2 次伤害时，下回合主炮每发命中增伤 1。'),
    carrierConversion: { name:'战列舰改装', passive:true, desc:'可从战列舰池和航母池抽取，也参与航母普通型号抽取。入场后视为航母，不继承大和级技能。' },
    incompleteArmament: { name:'武器不全', passive:true, desc:'使用任意技能后，本舰所有主动技能下回合无法使用。原有冷却更长时保留原冷却。' },
    deficientControl: { name:'不完善损管', passive:true, desc:'每次受到伤害叠加 1 层损管缺陷。回合开始时，若有缺陷则失去 1 点血量，随后移除 2 层。该失血不叠加缺陷。' },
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
      name: '舰队战斗机', fighterType:'jet', airReach:3, uses: 2, cooldown: 0, reaction: true, interceptRate: 0.3,
      desc: '可主动拦截覆盖友舰的侦察机，最远至海域外 3 格，每架击落率 30%，限 2 次。',
      resolve: () => ({})
    },
    lightDeckBomb:{name:'轻型舰载机轰炸',carrierBomb:true,air:true,uses:Infinity,cooldown:2,shells:2,spread:1,
      damageMin:2,damageMax:2,resolve:()=>({damage:2}),desc:'攻击已发现目标。2 架活塞式攻击机各投 1 枚炸弹，每枚 2 伤，散布 0–1 格。冷却 2 回合。'},
    compactJetBomb:jetBomb(2,2),
    patrolBomb:{name:'巡逻机对海轰炸',carrierBomb:true,air:true,uses:Infinity,cooldown:2,shells:2,spread:1,
      damageMin:1,damageMax:1,resolve:()=>({damage:1}),desc:'攻击已发现目标。2 架巡逻机各投 1 枚炸弹，每枚 1 伤，散布 0–1 格。冷却 2 回合。'},
    heloStrike:{name:'直升机对海突击',air:true,rockets:2,shells:2,spread:1,uses:Infinity,cooldown:3,
      damageMin:1,damageMax:1,resolve:()=>({damage:1}),desc:'攻击已发现目标。2 架直升机各发射 2 枚火箭弹，每枚 1 伤，独立散布 0–1 格。冷却 3 回合。'},
    moskvaGun:navalGun(4,0,1,1,1,0,'57mm'),
    deckCycle:passiveSkill('短甲板轮换','上回合使用机载对海搜索雷达，本回合舰载机轰炸额外出动 1 架。'),
    trackerPatrol:{name:'追踪者巡潜',depth:true,aircraft:'s2',range:Infinity,radius:3,locate:2,homing:true,uses:Infinity,cooldown:3,
      desc:'搜索己方海域指定的 7×7 区域，标记区域内所有敌艇至下两回合结束，向最近一艘投放 1 枚自导鱼雷，2 伤，可被诱饵引开。冷却 3 回合。'},
    hunterRelay:passiveSkill('接力吊放','直升机返航整备仅需 2 回合，主动声呐定位额外保留 1 回合。'),
    hunterPair:{name:'双机猎潜',depth:true,aircraft:'s2',range:15,radius:2,homing:true,locate:1,targets:2,uses:Infinity,cooldown:2,
      desc:'在 15 格内搜索 5×5 区域，标记敌艇至下回合结束。至多攻击两艘不同潜艇，每艘 2 伤，每枚鱼雷可单独被诱饵引开。冷却 2 回合。'},
    ka25Sweep:heloHunt('卡-25PL 部署'),
    m11Storm:fleetSam('M-11 风暴',6,.25),
    alizeSearch:{name:'信风反潜机',depth:true,aircraft:'alize',range:12,radius:2,locate:1,homing:true,uses:Infinity,cooldown:3,
      desc:'在 12 格内搜索 5×5 区域，标记敌艇至下回合结束。向最近一艘投放 1 枚自导鱼雷，2 伤，可被诱饵引开。冷却 3 回合。'},
    navalSpotter:passiveSkill('海空协同','轰炸本回合或上回合被友舰舰炮命中的敌舰时，前 2 架攻击机的基础散布降至 0。'),
    heavyStrike:{...jetBomb(4,2),name:'重载突击',uses:3,cooldown:3,spread:0,
      desc:'攻击已发现目标。2 架喷气式攻击机各投 1 枚重磅炸弹，每枚 4 伤，基础散布 0。限 3 次，冷却 3 回合。'},
    shrike:{name:'AGM-45 百舌鸟反辐射导弹',air:true,jet:true,airMissile:true,antiRadar:true,searchRadius:2,
      aircraft:'a4',flightArt:'aircraft-a4-shrike',missileArt:'agm45',standoffDistance:4,airGuidance:'passive',
      shells:1,spread:0,damageMin:2,damageMax:4,uses:Infinity,cooldown:2,resolve:()=>({damage:2+Math.floor(Math.random()*3)}),
      suppressRounds:2,
      desc:'派 1 架 A-4 发射 1 枚导弹，攻击指定 5×5 区域内距中心最近的开机雷达舰，造成 2–4 伤，命中后压制其雷达 2 回合。可盲射，无辐射源时失锁。冷却 2 回合。'},
    linkJam:{name:'通信干扰',linkJammer:true,searchRadius:2,duration:3,shells:1,uses:Infinity,cooldown:4,
      desc:'干扰敌方指定 5×5 海域，缩短中继距离、削减容量，并阻断受扰舰的雷达共享。仍可独立作战。持续 3 回合（含本回合），冷却 4 回合。'},
    prowler:{name:'EA-6B 电子压制',air:true,jet:true,airJammer:true,linkJammer:true,searchRadius:2,duration:3,
      aircraft:'a6',flightArt:'aircraft-ea6b',shells:1,spread:0,uses:Infinity,cooldown:4,resolve:()=>({damage:0}),
      desc:'派 1 架徘徊者压制指定 5×5 海域。突防后削弱区内舰船的对海搜索、雷达制导防空和数据链，持续 3 回合（含本回合）。先于普通攻击结算，同类不叠加。冷却 4 回合。'},
    agm12b:guidedAirStrike('AGM-12B 小斗犬','agm12b',3,1,2,3,1),
    agm12bWave:guidedAirStrike('AGM-12B 小斗犬','agm12b',4,1,2,3,1),
    agm12c:guidedAirStrike('AGM-12C 重型小斗犬','agm12c',3,2,3,4,2),
    aj168:guidedAirStrike('AJ.168 马特尔','aj168',3,2,3,7,4),
    kh23m:{name:'Kh-23M 空对舰导弹',air:true,jet:true,airMissile:true,standoffDistance:3,airGuidance:'command',guideDistance:1,
      uses:Infinity,cooldown:2,shells:2,missilesPerPlane:2,spread:0,damageMin:1,damageMax:2,resolve:()=>({damage:1+Math.floor(Math.random()*2)}),
      desc:'2 架雅克-38 各发射 2 枚导弹，随后前出引导。载机被击落时该机的导弹均失效。攻击已发现的指定格，每枚 1–2 伤，基础散布 0，不追踪移动目标。冷却 2 回合。'},
    p500:shipMissile('P-500 玄武岩','search',56,39,.85,3,5,6,2,3),
    jetRocketWave:{name:'低空火箭突击',air:true,jet:true,rockets:3,shells:3,spread:1,damageMin:1,damageMax:1,
      uses:Infinity,cooldown:2,resolve:()=>({damage:1}),
      desc:'攻击已发现目标。3 架喷气式攻击机各发射 3 枚火箭弹，每枚 1 伤，独立散布 0–1 格。按架拦截。冷却 2 回合。'},
    deckReserve:passiveSkill('甲板预备队','上回合本舰轰炸或火箭突击有飞机被击落时，本回合改用另一种攻击额外出动 1 架。'),
    nuclearSortie:passiveSkill('核动力突进','移动 1–2 格后仍可发动舰载机轰炸，照常消耗技能点。'),
    nimitzBomb:{...jetBomb(3,5),cooldown:3,desc:'攻击已发现目标。5 架喷气式轰炸机各投 1 枚炸弹，每枚 3 伤，散布 0–1 格。冷却 3 回合。'},
    vikingHunt:{name:'维京反潜机',depth:true,aircraft:'s3',range:Infinity,radius:2,locate:1,homing:true,uses:Infinity,cooldown:3,
      desc:'在己方海域任意位置搜索 5×5 区域，标记敌艇至下回合结束。向最近一艘投放 1 枚自导鱼雷，2 伤，可被诱饵引开。冷却 3 回合。'},
    strikeVector:passiveSkill('预警机引导','轰炸持续预警机覆盖的格子时，前 2 架轰炸机基础散布降至 0。'),
    forrestalBomb: jetBomb(3, 4),
    essexJetBomb: jetBomb(3),
    britishJetBomb: jetBomb(2),
    airScoutJet: {
      name:'喷气式侦察机', uses:Infinity, cooldown:2, planes:2, scout:true, jet:true, photo:true, size:3, rounds:2,
      desc:'2 架各侦察 3×3，首架指定位置，另 1 架随机选点。航空摄影可查看敌舰剩余血量。活塞机无法拦截，传统防空炮击落率降至 1/5。冷却 2 回合。',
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
      desc: '可主动拦截覆盖友舰的侦察机，每架击落率 40%，限 4 次。',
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
    tribalTorpedo: surfaceTorpedo(1, 17.5, false, 3, 2),
    mogadorTorpedo: surfaceTorpedo(4, 12.5),
    akizukiTorpedo: surfaceTorpedo(2, 15, false, 4, 2),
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

    escortCommand: passiveSkill('护航指挥', '其他友舰遭空袭或侦察时，每架敌机有 15% 概率被击落，轰炸散布增加 1 格，机载鱼雷偏差增加 5°。指定一艘友舰后，对其拦截率提升至 40%，每回合可指定一次。'),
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
    fijiGun: navalGun(5, 0, 1, 3, 2, 0,'152mm'),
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
    p35Salvo: shipMissile('P-35 反舰导弹','search',49,36,.85,3,6,8,2),
    kyndaGun: navalGun(4,0,1,2,1,0,'76mm'),
    operatorGuidance: passiveSkill('人在回路','搜索到多艘敌舰时，由你指定其中一艘。导弹命中率 85%，目标处于持续侦察区内时提高至 100%。'),
    m1Volna:fleetSam('M-1 防空导弹',VOLNA_AIR_REACH,VOLNA_KILL_RATE),
    oClassGun: navalGun(3,0,1,3,1,0,'120mm'),
    passiveListening: passiveSkill('被动听音','敌艇移动进入本舰周围 2 格时，显示其位置。移出时只标记离开前的最后位置。标记保留至下回合结束。本舰靠近静止敌艇不会触发。'),
    oClassTorpedo: surfaceTorpedo(2,15,false,4,2),
    qClassTorpedo: surfaceTorpedo(1,15,false,4,2),
    simpleHydrophone: passiveSkill('水下听音','基础监听 4 格，仅报告方位。静默目标可能漏检，高速航行时暂停。'),
    passiveSonar: passiveSkill('被动声呐','监听距离随目标噪声变化。静止艇可能漏检，噪声越大，探测距离越远、误差越小。多站联合定位。本舰移动 2 格时范围 −2，3 格起暂停。'),
    radioBuoy:{name:'实时通信浮标',uses:Infinity,cooldown:5,duration:3,radius:4,
      desc:'在艇艏投放固定浮标，立即共享本艇精确接触，离开通信范围后中断。敌方在结算后收到模糊信号。不耗技能点，持续 3 回合，冷却 5 回合。'},
    boatSonar:{name:'被动监听',subTool:true,uses:Infinity,cooldown:2,resolve:()=>({}),
      desc:'消耗 1 技能点，从艇艏监听附近水面舰，标出可疑区域。目标越快越易定位，远处可能漏听。不暴露本艇，情报不共享。'},
    nuclearCruise: passiveSkill('核动力巡航','移动 1–2 格后仍可发射单发鱼雷，照常消耗技能点。发射后不能再移动。'),
    reactorNoise: passiveSkill('反应堆噪声','连续两回合发射鱼雷后，下回合本艇噪音增大。'),
    strategicRecon: {name:'战略侦察',subTool:true,uses:2,cooldown:4,resolve:()=>({}),
      desc:'在指定的 7×7 区域随机搜索 16 格，向己方共享本次结果。本艇暴露至下回合结束。限 2 次，冷却 4 回合。'},
    fleetBriefing: passiveSkill('战情通报','战略侦察发现至少两艘不同水面舰时，下回合首艘进行常规侦察的友方航母额外放飞 1 架随机侦察机。预警机不受影响。'),
    strategicStrike: {name:'战略打击',subTool:true,uses:1,cooldown:0,resolve:()=>({}),
      desc:'指定敌方海域一格，中心水面舰直接击沉，向外第 1–4 圈分别造成 5、3、2、1 伤。每舰只取最高伤害，不提供情报。每局限 1 次。'},
    snorkel:{name:'通气管充电',subTool:true,uses:Infinity,cooldown:0,recharge:6,
      desc:'点击敌方海域确认。原地恢复 6 点电量，保持潜航，产生较大噪音。',resolve:()=>({})},
    surfaceCharge:{name:'上浮充电',subTool:true,uses:Infinity,cooldown:0,
      desc:'点击敌方海域确认。原地充满电量，产生较大噪音。上浮至下回合结束，更易被发现。',resolve:()=>({})},
    surfaceWatch:{name:'上浮观察',subTool:true,uses:Infinity,cooldown:1,
      desc:'点击敌方海域确认。上浮至下回合结束，艇艏视野扩大至 4 格，可被常规武器攻击。普通敌舰 4 格、反潜舰 5 格内可目视发现。随后自动下潜。',resolve:()=>({})},
    subPing:{name:'主动搜索',subTool:true,uses:Infinity,cooldown:3,
      desc:'点击敌方海域确认，从艇艏搜索周围 6 格，精确定位水面舰，同时暴露本艇至下回合结束。冷却 3 回合。',resolve:()=>({})},
    activeSonar:{name:'主动声呐',depth:true,range:0,uses:Infinity,cooldown:2,
      desc:'点击本舰确认，精确定位舰体周围 4 格内的敌艇至下回合结束。8 格内的敌艇能反向定位本舰，即使搜索落空。冷却 2 回合。'},
    passiveBuoy:{name:'被动声呐浮标',depth:true,range:Infinity,uses:3,cooldown:2,
      desc:'在己方海域投放浮标，持续 3 回合。基础监听 6 格，静止艇可能漏检。投放时有 10% 概率产生短暂假接触。限 3 次，冷却 2 回合。'},
    aswRocket:{name:'反潜火箭',depth:true,range:7,radius:2,uses:5,cooldown:2,
      desc:'7 格内覆盖 5×5。中心 3×3 必中，外圈每艘敌艇独立判定 50%，各 1 伤。不受诱饵影响。限 5 次，冷却 2 回合。'},
    lightAswTorpedo:{name:'轻型反潜鱼雷',depth:true,range:8,radius:0,lockOnly:true,homing:true,uses:4,cooldown:2,
      desc:'锁定 8 格内精确定位的敌艇，追击移动后的目标。2 伤，可被诱饵引开。限 4 次，冷却 2 回合。'},
    asroc:{name:'阿斯洛克反潜导弹',depth:true,range:10,radius:2,homing:true,uses:4,cooldown:3,
      desc:'10 格内投放自导鱼雷。直接点选精确定位的敌艇可追踪，否则搜索落点 5×5。攻击 1 艘，2 伤，可被诱饵引开。限 4 次，冷却 3 回合。'},
    aswHelicopter:heloHunt('部署反潜直升机'),
    hunterSearch: passiveSkill('猎潜搜索','本舰实际移动结束时，标记距舰体 2 格内的敌艇至本回合结束。原地转向不触发。'),
    skoryGun: navalGun(4,0,1,2,1,0,'130mm'),
    twinFanTorpedo: {...surfaceTorpedo(2,6,false,5,2),name:'双联鱼雷',
      desc:'从同一交界格发射 2 枚鱼雷，沿瞄准方向左右各偏转 6°。每枚独立判定，哑弹率 1/5，有效命中造成 3 伤。限 2 次，冷却 2 回合。'},
    t47Torpedo: surfaceTorpedo(4,9,false,6,1),
    daringGun: navalGun(6,0,1,1,1,0,'114mm'),
    daringTorpedo: surfaceTorpedo(3,10,false,5,1),
    kotlinGun: navalGun(5,0,1,2,1,0,'130mm'),
    kotlinTorpedo: surfaceTorpedo(4,9,false,6,1),
    quickReload: passiveSkill('快速再装填','本舰鱼雷造成伤害时，本次发射冷却减少 1 回合。每局前 2 次生效。'),
    shermanGun: navalGun(6,0,1,1,1,0,'127mm'),
    alertWatch: passiveSkill('预警值班','上回合未使用主炮时，攻击本舰 3 格内其他友舰的每批首架敌机有 25% 概率被击落。'),
    ...Object.fromEntries(frigates.map(([key,,,,,,caliber,shells,spread])=>
      [key+'Gun',navalGun(shells,0,1,spread,1,0,caliber+'mm')])),
    buckleyTorpedo:surfaceTorpedo(1,15,false,4,2),
    butlerTorpedo:surfaceTorpedo(2,12,false,4,2),
    rigaTorpedo:surfaceTorpedo(2,12,false,5,2),
    chengduTorpedo:surfaceTorpedo(2,10,false,5,2),
    bearingWatch:passiveSkill('被动听音','每回合报告本舰 3 格内最近敌艇的方位，不标记位置。'),
    fastSweep:passiveSkill('快速扫潜','实际移动至少 3 格后，报告终点 4 格内最近敌艇的方位。'),
    escortSonar:passiveSkill('伴随声呐','每回合可免费指定一艘其他友舰。下回合报告该舰 3 格内最近敌艇的方位。'),
    hedgehog:{name:'刺猬弹',depth:true,range:4,radius:1,uses:3,cooldown:1,
      desc:'向 4 格内指定中心发射，击沉中心和上下左右共 5 格内的敌艇。不残留，不伤友舰。限 3 次，冷却 1 回合。'},
    dualSonar:{name:'双站搜索',depth:true,range:Infinity,uses:Infinity,cooldown:2,
      desc:'点击另一艘友舰，同时搜索两舰周围各 4 格，标记敌艇至下回合结束。8 格内敌艇可反向定位发声舰。冷却 2 回合。'},
    sonarRelay:passiveSkill('声呐接力','主动声呐发现敌艇后，下一艘其他友舰的反潜迫击炮或刺猬弹射程增加 2 格。下回合结束失效。'),
    sonarTrack:passiveSkill('持续跟踪','标记的敌艇下次移动后若仍在本舰 6 格内，更新位置一次。脱离或标记到期则终止。'),
    jointHunt:passiveSkill('联合猎潜','安排双站搜索后可追加一艘友舰的免费反潜攻击。搜索成功才执行，仍消耗该舰行动、次数和冷却。每局 2 次。'),
    farragutGun: navalGun(4,0,1,1,1,0,'127mm'),
    adamsGun: navalGun(5,0,1,1,1,0,'127mm'),
    tartar: {...fleetSam('鞑靼人防空导弹',3,.5),cooldown:1},
    adamsAsroc: {
      name:'阿斯洛克反潜火箭', depth:true, range:8, radius:0, homing:true, lockOnly:true, sinkRate:0.75, uses:3, cooldown:2,
      desc:'锁定本舰 8 格内精确定位的敌艇，跨越屏护舰追击移动后的目标。75% 概率击沉，可被气泡诱饵引开。未击沉不延长标记。限 3 次，冷却 2 回合。'
    },
    aswMortar: {name:'反潜迫击炮',uses:3,cooldown:2,depth:true,
      desc:'选择本舰 5 格内的中心，击沉其周围 3×3 区域内的敌艇。不残留，不伤友舰。限 3 次，冷却 2 回合。',resolve:()=>({})},
    gnevnyGun: navalGun(4,0,1,3,1,0,'130mm'),
    gnevnyTorpedo: surfaceTorpedo(3,14,false,4,2),
    repairParty: passiveSkill('损管小组','首次受伤后若仍存活，下回合开始时恢复 1 点血量。每局限 1 次。'),
    tribalColdGun: navalGun(6,0,1,2,1,0,'120mm'),
    tribalColdTorpedo: surfaceTorpedo(2,12,false,4,2),
    closeSuppression: passiveSkill('近距压制','主炮瞄准敌方海域靠近交界线的前 3 列时，追加 1 发同散布炮弹。'),
    anshanTorpedo: surfaceTorpedo(3,12,false,5,1),
    anshanWake: passiveSkill('航迹警戒','本舰鱼雷实际航迹的末尾 5 格在接下来 3 回合内保持警戒。敌方水面舰经过时标记接触格，不造成额外伤害。'),
    alaskaGun: navalGun(5,2,2,2,4,1,'305mm'),
    cruiserHunter: passiveSkill('巡洋舰猎手','主炮瞄准已发现的巡洋舰或驱逐舰时，前 3 发炮弹的散布上限降低 1 格。'),
    bostonGun: gun203(4,2,1,70),
    terrier: {...fleetSam('小猎犬双联拦截',TERRIER_AIR_REACH,TERRIER_KILL_RATE),cooldown:2},
    reserveLauncher: passiveSkill('备用发射架','本舰小猎犬开火后，若本回合未拦下任何飞机或导弹，免去冷却。本回合已用的拦截额度不恢复。'),
    worcesterGun: navalGun(7,0,1,2,2,0,'152mm'),
    sverdlovGun: navalGun(7,0,1,2,2,0,'152mm'),
    sverdlovTorpedo: surfaceTorpedo(3,10,false,5,1),
    firstHitAP: passiveSkill('穿甲弹','每轮齐射中，首枚实际命中的主炮炮弹忽略 1 点装甲减伤。'),
    dualMainAA: passiveSkill('两用主炮','若上一回合未使用主炮，每批攻击其他友舰的前 2 架飞机各额外接受一次 15% 的舰炮拦截。'),
    flagRange: passiveSkill('旗舰测距','本舰雷达发现敌舰后，其他友舰首次用主炮瞄准该舰时，射程提高 1 档。有效至下个己方回合结束。'),
    deGrasseGun: navalGun(8, 0, 1, 2, 1, 0,'127mm'),
    sustainedBarrage: passiveSkill('持续弹幕','每批来袭机群从第 3 架起，攻击我方舰船时，轰炸散布额外增加 1 格，机载鱼雷偏差额外增加 5°。'),
    juneauGun: navalGun(7, 0, 1, 2, 1, 0),
    assignedEscort: passiveSkill('指定护航','每回合可免费指定一艘其他友舰。攻击该舰或侦察范围覆盖该舰的敌机，每架有 20% 概率被击落。改选后旧目标失效。'),
    chapayevGun: navalGun(6, 0, 1, 2, 2, 0,'152mm'),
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
    subSprint: passiveSkill('水下高速', '连续 2 个自己的回合未攻击，下次移动距离增加 2 格，移动超过 2 格才消耗高速机会。'),
    deckGun: { name: '甲板炮', gun: true, gunTier: 1, gunRange: 5, shells: 3, spread: 1, damageMin: 0, damageMax: 1,
      desc: '艇艏 5 格内发射 3 枚炮弹，散布 0–1 格，每枚 0–1 伤。开火后上浮至下回合结束，冷却 2 回合。',
      uses: Infinity, cooldown: 2, resolve: () => ({ damage: Math.floor(Math.random()*2) }) },
    subBomb: { name: '舰载攻击机', air: true, carrierBomb: true, shells: 3, spread: 1, damageMin: 2, damageMax: 2,
      desc: '出动 3 架攻击机，各投放 1 枚炸弹，每枚 2 伤，散布 0–1 格。受防空影响。起飞后上浮至下回合结束，本回合敌舰对本艇的探测距离 +2 格。限 5 次，冷却 5 回合。',
      uses: 5, cooldown: 5, resolve: () => ({damage: 2}) },
    airScoutSub: { name: '水上侦察机', uses: 4, cooldown: 4, planes: 1, scout: true,
      desc: '出动 1 架侦察机，侦察指定 3×3 区域，仅覆盖敌舰时受防空影响。起飞后上浮并提示本艇大致位置至下回合结束。限 4 次，冷却 4 回合。', resolve: () => ({}) },
    subMine: { name:'潜艇布雷', subTool:true, uses:3, cooldown:3, duration:10, damage:2,
      desc:'在艇身相邻空格布置 1 枚隐蔽水雷，含斜角。', resolve:()=>({}) },
    bubbleDecoy: { name: '气泡诱饵', subTool: true, uses: 3, cooldown: 4,
      desc: '在艇艏 3 格内制造假信号。可被声呐发现，可引开 3 格内的自导反潜鱼雷，使用后消失。无法干扰深弹和反潜火箭。静默航行艇可借此移动 1 格脱离探测。持续 3 回合，限 3 次，冷却 4 回合。', resolve: () => ({}) },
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
    iowaMidGun: navalGun(4, 2, 3, 2, 4, 0, '406mm'),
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
      name: '空战王牌', fighterType:'piston', airReach:0, planes:3,
      desc: '增派 3 架活塞式战斗机巡逻，持续 3 回合（含本回合）。对进入己方海域的敌方攻击机、护航机和侦察区覆盖友舰的侦察机，击落率为 100%。无法拦截喷气机或海域外的飞机。再次发动刷新持续时间。限 3 次。',
      uses: 3, cooldown: 0, patrol: true,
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
      desc: '本舰受伤后若仍存活且剩余血量不超过 3 点，有 25% 概率在敌方视角中显示为已沉没。敌方使用可识别舰船型号的侦察手段发现本舰或覆盖假沉船所在任一格时，伪装解除。',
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
      desc: '受伤后可突入敌方海域。突入期间，敌方水面舰距本舰 6 格内可见本舰，按舰体最近格计算，含斜角。炮击基础散布降至 0 格，鱼雷角度偏差由 ±12.5° 降至 ±3°。仅可攻击已发现或本舰视野内的目标。血量降至 0 后仍可生存 2 回合，随后沉没。限 1 次。',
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
      desc: '可主动拦截覆盖友舰的侦察机，每架击落率 30%，限 3 次。',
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
      desc: '可主动拦截覆盖友舰的活塞式侦察机，每架击落率 50%，限 3 次。',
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
    // 肉鸽卡牌「陆基飞机支援」的轰炸结算：不占舰船技能、无冷却；3 架飞机各 1 枚，2–3 伤，散布 0–1
    rogueLandAir: {
      name: '陆基飞机支援', air: true, cardOnly: true, landBased: true,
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
    ramSub: passiveSkill('撞沉潜艇', '移动结算时，本舰舰体沿途经过的敌方潜艇全部沉没，包括未发现的潜艇。按双方移动后的潜艇位置判定，原地转向不触发。'),
    postDreadnought: passiveSkill('后无畏舰时代', '本舰在场时，我方无畏级、叙弗朗级和拿骚级（含本舰及功勋舰）的主炮和副炮散布上限减少 1 格，最低为 0 格，移动上限增加 1 格。鱼雷角度偏差不变。'),
    crossfire: passiveSkill('集火夹击', '若目标在上回合或本回合已被其他友舰造成伤害，本舰每发命中的炮弹、每枚引爆的鱼雷在减伤前增加 2 伤。多艘友舰命中同一目标时不叠加。'),
    normandy: passiveSkill('辅助诺曼底', '敌舰受到本舰攻击时，无法因这次攻击发动反击。其他友舰的攻击仍可触发反击。'),
    loneBattleship: passiveSkill('终战孤舰', '开始缩距后，若任一方剩余不超过 3 艘舰船，且本舰是我方最后一艘战列舰，本舰沉没后的 2 回合内，敌方只看到命中，不显示击沉和残骸。本舰立即退出战斗，正常判定胜负。'),
    malta: {name:'马耳他停战',uses:1,cooldown:0,desc:'每局限 1 次。回合结束时，双方各随机选中 1 艘存活舰船，可能选中本舰。被选中的舰船永久失去全部主动和被动技能，仍可移动。若一方只剩被停战的舰船，该方立即恢复技能，不重置次数或冷却。'},
    nightRam: {name:'黑夜撞击',uses:1,cooldown:0,desc:'每局限 1 次。常规移动后，沿本舰所在行突入敌方交界线，可立即免费移动 1 次。突入期间，敌方水面舰距本舰 6 格内可见本舰，按舰体最近格计算，含斜角。未撞中则留在敌方海域，不能使用任何技能，之后每回合可消耗 2 点行动点移动 1 次。撞到首艘敌舰时对其造成 3 伤，本舰失去 1 点血量，退回己方交界线附近并恢复技能。此后主炮和鱼雷冷却永久增加 1 回合。'},
    primeVoyage: passiveSkill('首相之旅','每次平移消耗 4 点行动点。双方移动后，若本舰距其他存活友方水面舰的最近舰体格不超过 2 格（含斜角），本舰和范围内各友舰正在冷却的技能缩短 1 回合，最低为 0。多艘友舰在范围内时本舰只减 1 次，原地转向不触发。'),
    rhineExercise: passiveSkill('莱茵演习','移动后，若主炮瞄准格有存活的敌方驱逐舰或巡洋舰，本轮每发命中的主炮和副炮在减伤前增加 1 伤。按瞄准格判定，散布到其他舰船仍有加成。'),
    northernQueen: passiveSkill('北方孤独的皇后','强化穹甲防护。原始档位 1–4 的舰炮不论距离，每发独立有 50% 概率减伤 1。空袭每次命中也独立判定，最低为 0。与原穹甲防护不重复判定。'),
    torpedoVeer: passiveSkill('不易鱼雷','水面、潜艇或机载鱼雷首次经过本舰舰体格的上、下、左、右相邻格时，每枚独立有 50% 概率转向避开本舰。转向后仍可命中其他舰船，不重新计算航程。'),
    unfinished: passiveSkill('半成品','改装完成前，主炮和副炮每发基础伤害减半。奇数伤害每发独立以各 50% 的概率向上或向下取整，再计算增伤和减伤。'),
    modernize: {name:'现代化改装',uses:1,cooldown:0,desc:'每局限 1 次。从下回合起连续 5 回合不能攻击或移动，每回合开始时恢复 1 点血量，不超过上限。第 6 回合开始时移除「半成品」，380mm舰炮齐射由 4 发增至 5 发，密集防空对每架来袭飞机的基础击落率从 15% 提高至 25%。'},
    unfired: passiveSkill('一炮未发','本舰每个未攻击的回合结束时独立判定 1 次，有 50% 概率使下次主炮齐射每发增加 1 伤，最多累计增加 2 伤。整轮主炮共用加成，副炮不受影响。攻击后清空，全部落空也清空。'),
    secretLaunch: passiveSkill('秘密下水','本舰入场时不增加敌方界面显示的舰队总数。侦察、命中和击沉照常显示，击沉后计入敌方统计。'),
    beachShip: {name:'主动搁浅',uses:1,cooldown:0,desc:'每局限 1 次。移动结束后，本舰永久离开地图，无法被选为目标或移动，仅保留常规 460mm舰炮齐射，次数和冷却不重置。不再计入胜负判定，若无其他主力舰存活则判负。'},
    fearlessTorpedo: passiveSkill('无畏鱼雷','每枚命中的水面、潜艇或机载鱼雷减伤 1–2，每枚舰载机炸弹减伤 0–1。每次独立判定，两档各占 50%，最低为 0。机载鱼雷只计算鱼雷减伤。'),
    unsinkableHull: passiveSkill('不沉','本舰最大血量由 9 点提高至 13 点，满血入场。'),
    pearlHarbor: {
      name: '偷袭珍珠港',
      desc: '每局限 2 次。指定已发现的敌方格子，出动 5 架舰载机，每架基础伤害 2，散布 0–1 格。即使全被击落或未命中，从下回合起，敌方舰载机轰炸和鱼雷轰炸机每架伤害减少 1，持续 3 回合，随后增加 1，持续 4 回合。再次发动从下回合起覆盖原效果。冷却 5 回合。',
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
      name: '深水炸弹', desc: '5 次，在自身 4 格内投放，保留 10 个己方回合。敌方潜艇进入以炸弹为中心的 3×3 区域受到 1 伤。友舰移动时舰体直接压中炸弹才受伤，每枚 2 伤。引爆后移除。',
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
      desc: '潜艇沿点击方向成扇形发射 3 枚鱼雷（线杀伤），三枚角度为 -15°/0°/+15°；每枚 3 伤。敌方看不到航迹前 4 格，航程不足 4 格时全程可见。',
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

  // 防空参数为游戏平衡值。每艘舰的每套系统按一批来袭目标独立计数。
  for (const [key,name,aircraft,model,shells,standoffDistance,cooldown] of [
    ['seaEagle','海鹰反舰导弹','seaharrier','seaeagle',2,6,2],
    ['hornetStrike','大黄蜂 · AGM-84 鱼叉','fa18','agm84a',3,7,2],
    ['intruderStrike','入侵者 · AGM-84 鱼叉','a6','agm84a',3,8,2],
    ['carrierWave','鱼叉饱和攻击','fa18','agm84a',4,7,3]
  ]) SKILLS[key]={name,air:true,jet:true,airMissile:true,airGuidance:'active',seeker:'active',
    aircraft,flightArt:'aircraft-'+aircraft+'-'+model,standoffDistance,flightPath:'skim',speedBand:'subsonic',
    uses:Infinity,cooldown,shells,missilesPerPlane:1,spread:0,damageMin:2,damageMax:3,resolve:()=>({damage:2+Math.floor(Math.random()*2)}),
    desc:shells+' 架攻击机各发射 1 枚主动制导导弹，发射后脱离。攻击已发现的指定格，不追踪移动目标。每枚 2–3 伤，冷却 '+cooldown+' 回合。'};
  SKILLS.harm={...SKILLS.shrike,name:'AGM-88A 哈姆反辐射导弹',aircraft:'fa18',flightArt:'aircraft-fa18-agm88a',
    missileArt:'agm88a',standoffDistance:7,seeker:'passive',flightPath:'low',speedBand:'supersonic',
    desc:SKILLS.shrike.desc.replace('A-4','F/A-18')};
  for (const key of ['otomat','granit','tomahawkAS','harpoonLate','yj8','sm39','subHarpoon','subGranit','subTomahawk']) {
    const heavy=key==='granit'||key==='subGranit';
    Object.assign(SKILLS[key],{seeker:'active',flightPath:heavy?'dive':'skim',
      speedBand:heavy?'supersonic':'subsonic',terminalManeuver:heavy});
  }
  const flightPaths={
    high:['高空巡航',15,1.2], medium:['中空巡航',10,1], low:['低空巡航',6,.8],
    skim:['掠海飞行',3,.6], dive:['高空俯冲',12,.8]
  };
  const speedBands={slow:['低亚音速',1.1],subsonic:['亚音速',1],supersonic:['超音速',.7],hypersonic:['高超音速',.35]};
  for(const [key,path,speed] of [
    ['p6','high','supersonic'],['p70','low','subsonic'],['p120','low','subsonic'],
    ['sy1','medium','slow'],['hy1','low','subsonic'],['p35Salvo','high','supersonic'],
    ['p500','dive','supersonic'],['moskit','skim','supersonic'],['harpoonEarly','skim','subsonic'],
    ['as12','low','slow'],['seaskua','skim','subsonic'],
    ['exocet','skim','subsonic'],['kh23m','low','supersonic'],['shrike','low','supersonic']
  ]) Object.assign(SKILLS[key],{flightPath:path,speedBand:speed});
  // 充分预警距离、射程、单发基础反导率、每回合可交战目标数。补射不重复消耗额度。
  for(const [key,minimum,reach,rate,limit] of [
    ['m1Volna',2,4,.02,1],['twinVolna',2,4,.03,2],['m11Storm',2,6,.03,2],
    ['terrier',2,6,.03,3],['tartar',1,3,.04,2],['seaSlug',4,7,.02,1],
    ['talos',5,12,.03,2],['seaDart',3,10,.04,3],['standardMR',2,6,.05,3],
    ['standardER',4,11,.05,4],['seaSparrow',0,3,.05,2],['uragan',1,6,.05,4],
    ['kinzhal',0,3,.06,4],['seaWolf',0,2,.07,2],['osaM',1,3,.04,2],
    ['hq61',1,3,.02,1],['ak630Defense',0,2,.25,2],['phalanx',0,2,.30,2],
    ['aspide',0,4,.06,3],['masurca',3,7,.03,2],['sm2mr',2,9,.065,4],
    ['sm2er',3,13,.07,5],['sm2vls',1,11,.07,6],['fort',3,12,.065,5]
  ]) {
    const sk=SKILLS[key];
    Object.assign(sk,{missileMinimum:minimum,missileReach:reach,missileInterceptRate:rate,limit});
    if (sk.aaType==='missile') {
      sk.uses=Infinity;
      sk.interceptBurst=limit>=3?3:2;
      sk.samSequential=sk.airReach>=6;
      sk.desc='自动优先拦截射程内的敌机，再参与舰队反导。'+(sk.samSequential?'首发未拦下时逐发补射。':'近程集中齐射。')+'侦察机仅在覆盖我方舰船时受拦截。'+
        (sk.cooldown?'开火后冷却 '+sk.cooldown+' 回合。':'');
    }
  }
  // 仅按该时代实装的配置分配，避免按国籍或星级套用后期改装。
  for(const [key,mounts] of Object.entries({kara:4,kiev:8,sovremenny:4,udaloy:4})) {
    SHIP_CLASSES[key].skills.push('ak630Defense');
    SHIP_CLASSES[key].ciwsMounts=mounts;
  }
  SKILLS.moskit.terminalManeuver=true;
  for (const key of ['audacious','midway','forrestal','midwayMid','kittyHawk','arkRoyalMid','enterprise65','nimitz'])
    SHIP_CLASSES[key].skills.push('fighterSweep');

  // 电子装备按游戏定位配置。被动接收机可在雷达静默时工作。
  for (const [key,name,rate,radius,models] of [
    ['esm','电子侦察',.65,2,'bostonCold kyndaEarly forrestal kyndaMid county deRuyter moskva haruna perry tromp kiev enterprise65'],
    ['esmPlus','精密电子侦察',.85,1,'belknap longBeach virginia spruance sheffield udaloy nimitz'],
    ['earlyEcm','早期自卫干扰',.10,0,'charlesAdams essex125 midway'],
    ['selfEcm','自卫电子干扰',.20,0,'kotlinSam adamsMid kashin colbert midwayMid kiev clemenceau krivak albany'],
    ['advancedEcm','先进自卫干扰',.30,0,'sovremenny enterprise65 nimitz virginia'],
    ['areaEcm','区域电子干扰',.15,4,'moskva tromp haruna belknap kara'],
    ['fleetEcm','舰队电子干扰',.25,6,'spruance longBeach udaloy'],
    ['earlyChaff','早期箔条',.10,0,'farragutCold gearingFram sumnerFram anshanMid whitbyMid rothesayMid tigerHeli deGrasseMid'],
    ['chaff','箔条诱饵',.20,0,'sheffield county hamburg luda adamsMid leanderMid knox perry clemenceau kittyHawk kyndaMid galveston albany kara'],
    ['advancedChaff','改进箔条',.30,0,'broadsword sovremenny midwayMid']
  ]) {
    const ew=key.startsWith('esm')?'esm':key.toLowerCase().includes('chaff')?'chaff':'jam';
    const desc=ew==='esm'?'定期监听敌舰雷达与干扰信号，报告大致区域，不能直接锁定。雷达静默时仍可监听。':
      ew==='chaff'?'自动释放箔条，诱骗来袭雷达制导反舰导弹。':
      '自动干扰袭向'+(radius?'本舰和周围友舰':'本舰')+'的反舰导弹。干扰信号可能被敌方监听。';
    SKILLS[key]={...passiveSkill(name,desc),ew,rate,radius};
    for(const model of models.split(' ')) SHIP_CLASSES[model].skills.push(key);
  }
  for (const key of ['sy1','hy1','p35Salvo','p500','moskit','harpoonEarly','exocet']) SKILLS[key].seeker='active';
  SKILLS.kh23m.seeker='command';
  SKILLS.shrike.seeker='passive';
  const ewFactors={active:1,semiActive:.8,command:.5,infrared:0,optical:0,passive:0};

  function radarEquipment(key) {
    const sk=SKILLS[key];
    return ['surfaceRadar','calibratedRadar','plotLock','radarGuide','radarLink','firstSalvoGuide','radarCounter'].includes(key) ||
      (['missile','ciws','radarGun'].includes(sk?.aaType) && !['ir','infrared','optical'].includes(sk.guidanceType));
  }
  function radarSuppressed(ship,round) {
    return !!ship?.radarSuppressedUntil && ship.radarSuppressedUntil>=round;
  }
  function emitting(ship,round) {
    return !!ship && !ship.silenced && !ship.ghost && ship.radarStart!==-1 && !radarSuppressed(ship,round);
  }
  function radarSupport(ship,round) {
    return emitting(ship,round) && (!ship.radarStart || ship.radarStart<round);
  }
  // 数据链按连通分量计级，关机仍能转发。各级增益取本级数值，不累加。
  const LINK_LEVELS=[
    [0,1,0,3],[10,2,0,3],[20,2,1,3],[30,3,2,3],[30,3,3,2],[40,4,4,2]
  ].map(([bonus,ttl,slots,cycle],level)=>({level,bonus,ttl,slots,cycle}));
  const LINK_COOLDOWN=6;
  const LINK_BASE_CAPACITY=3;
  // 舰载干扰独立于反导自卫干扰，不让每艘带干扰器的船都能主动压制。
  for (const key of ['deGrasse','kyndaEarly','deRuyter','tromp','kara','spruance',
    'colbertLate','krestaII','belknapLate','udaloy','duke']) SHIP_CLASSES[key].skills.push('linkJam');
  const linkCommand=new Set(['bostonCold','desmoinesCold','longBeach','virginia','albany','kiev',
    'ticonderoga','burke','kirovLate','virginiaLate','invincible']);
  function linkCapacity(def,key) {
    if (['ticonderoga','longBeachLate','kirovLate'].includes(key)) return 3;
    if (linkCommand.has(key) || ['belknap','slava','belknapLate','californiaLate'].includes(key)) return 2;
    const stars=SHIP_CLASSES[key]?.rarity||def.rarity;
    switch (def.category) {
      case 'carrier':
      case 'battleship': return 1;
      case 'cruiser': return stars>=4?1:0;
      default: return 0;
    }
  }
  function salvoLimit(level,era) {
    return level<2?0:Math.min(level,era==='modern'?5:era==='coldLate'?4:3);
  }
  const linkRoles={
    ticonderoga:'guide aa',burke:'guide aa',kirovLate:'guide aa',slava:'guide',kuznetsov:'guide',
    longBeachLate:'guide aa',belknapLate:'aa',virginiaLate:'guide',californiaLate:'aa',kidd:'aa',
    invincible:'aa',kievLate:'guide',duke:'aa',perryLong:'aa',iowaLate:'gun',enterpriseLate:'guide',
    longBeach:'guide aa',virginia:'guide aa',belknap:'guide aa',albany:'aa',
    sheffield:'aa gun',tromp:'aa',spruance:'guide',kara:'guide',moskva:'guide',kiev:'guide',perry:'guide'
  };
  function linkDevice(def) {
    if (!def || def.category==='submarine' || !['cold','coldMid','coldLate','modern'].includes(def.era)) return null;
    const key=def.classKey||def.key, roles=(linkRoles[key]||'').split(' ').filter(Boolean);
    const base=['longBeach','virginia','kiev','longBeachLate','ticonderoga','burke','kirovLate','kievLate'].includes(key)?6:
      ['kuznetsov','slava','virginiaLate','enterpriseLate','belknapLate','californiaLate'].includes(key)?5:roles.length?4:
      def.category==='frigate'?2:def.era==='cold'?(def.category==='destroyer'?1:2):3;
    const radius=def.era==='modern'?Math.min(8,base+2):base;
    return {radius,roles,capacity:linkCapacity(def,key),hardened:linkCommand.has(key)};
  }
  function radarNetworks(board,round,sunk=new Set(),prior=[]) {
    const nodes=[],links=[],groups=[],byKey=new Map();
    const zones=jamZones(prior,round,'linkJammer');
    for (const ship of board||[]) {
      if (ship.ghost || ship.scuttled || ship.silenced || sunk.has(ship.key)) continue;
      const def=fleetDef(ship.key)||ship, device=linkDevice(def);
      if (!device) continue;
      const cells=cellsOfShip(ship);
      if (!cells.length) continue;
      const online=radarSupport(ship,round);
      nodes.push({...device,ship,cells,key:ship.key,online,active:online && !!def.skills?.includes('surfaceRadar'),
        baseRadius:device.radius,baseCapacity:device.capacity,jammed:inJamZone(ship,zones)});
    }
    // 保护只看指挥舰自身的原始半径，不沿网络扩散，避免断网和恢复反复影响彼此。
    const distanceOf=(a,b)=>Math.min(...a.cells.flatMap(([y,x])=>b.cells.map(([r,c])=>Math.hypot(y-r,x-c))));
    const guards=nodes.filter(n=>n.hardened);
    for (const n of nodes) {
      if (!n.jammed) continue;
      n.protected=guards.some(g=>distanceOf(g,n)<=g.baseRadius);
      const loss=n.protected?1:2;
      n.radius=Math.max(1,n.baseRadius-loss);
      n.capacity=Math.max(0,n.baseCapacity-loss);
      n.blocked=!n.protected;
      if (n.blocked) n.active=false;
    }
    const possible=[];
    for (let i=0;i<nodes.length;i++) for (const b of nodes.slice(i+1)) {
      const a=nodes[i], range=a.radius+b.radius;
      const distance=distanceOf(a,b);
      if (distance<=range) possible.push({a,b,distance});
    }
    // 所有可直连的舰对都显示。闭环边只补充路径，不重复统计成员和雷达。
    const parent=new Map(nodes.map(n=>[n,n]));
    const root=n=>parent.get(n)===n?n:root(parent.get(n));
    for (const edge of possible.sort((a,b)=>a.distance-b.distance)) {
      const a=root(edge.a), b=root(edge.b);
      if (a===b) edge.redundant=true;
      else parent.set(a,b);
      links.push(edge);
    }
    const components=new Map();
    for (const n of nodes) {
      const id=root(n);
      if (!components.has(id)) components.set(id,[]);
      components.get(id).push(n);
    }
    for (const members of components.values()) {
      const active=members.filter(n=>n.active);
      const capacity=members.reduce((sum,n)=>sum+n.capacity,LINK_BASE_CAPACITY);
      const overload=Math.max(0,members.length-capacity);
      const baseLevel=Math.min(5,Math.floor(active.length/2));
      const penalty=Math.min(2,Math.floor(overload/2),baseLevel);
      const group={...LINK_LEVELS[baseLevel-penalty],members,active,capacity,overload,baseLevel,penalty,
        blocked:new Set(members.filter(n=>n.blocked).map(n=>n.key)),
        roles:new Set(active.flatMap(n=>n.roles))};
      for (const n of members) byKey.set(n.key,group);
      groups.push(group);
    }
    return {nodes,links,groups,byKey};
  }
  function sharedAirDefense(board,round,sunk,prior) {
    const shared=new Set();
    if (!board.some(s=>s.radarStart===-1)) return shared;
    for (const group of radarNetworks(board,round,sunk,prior).groups) if (group.roles.has('aa'))
      for (const n of group.members) if (!n.blocked && n.ship.radarStart===-1) shared.add(n.key);
    return shared;
  }
  function weaponReady(ship,key,round,shared) {
    const use=ship.interceptUse?.[key];
    if (use && use.round===round) {
      if (use.count>=interceptLimit(ship.key,SKILLS[key])) return false;
    } else if (ship.samReady?.[key]>round) return false;
    return !radarEquipment(key) || radarSupport(ship,round) || !!(SKILLS[key]?.aaType==='missile' && shared?.has(ship.key));
  }

  function softDefense(board,sunk,r,c,attack) {
    const seeker=(typeof attack==='string'?SKILLS[attack]:attack)?.seeker;
    const factor=ewFactors[seeker]||0, best={};
    if (!factor) return best;
    for (const ship of board) {
      if (ship.ghost || ship.silenced || sunk.has(ship.key)) continue;
      for (const key of (fleetDef(ship.key)||ship).skills||[]) {
        const sk=SKILLS[key];
        if (!sk?.ew || sk.ew==='esm' || (sk.ew==='chaff' && !['active','semiActive'].includes(seeker))) continue;
        if (!cellsOfShip(ship).some(([y,x])=>Math.max(Math.abs(y-r),Math.abs(x-c))<=sk.radius)) continue;
        const rate=sk.rate*(sk.ew==='jam'?factor:1);
        if (rate>(best[sk.ew]?.rate||0)) best[sk.ew]={ship,key,rate};
      }
    }
    if (best.jam && best.chaff) (best.jam.rate>=best.chaff.rate?best.chaff:best.jam).rate*=.5;
    return best;
  }

  function skillDef(key) {
    return SKILLS[key] || null;
  }

  // 主定位在前，副定位可选。旧分类名在生成标签时转换，兼容早期卡牌条件。
  const CLASS_ROLES = {
    colossusLate:['攻击型'],vikrant:['信息型'],hermesLate:['支援型'],moskvaLate:['支援型'],garibaldiLate:['支援型'],
    principe:['信息型'],invincible:['支援型'],kievLate:['攻击型'],midwayLate:['攻击型'],forrestalLate:['支援型'],
    enterpriseLate:['信息型'],nimitzLate:['攻击型'],kuznetsov:['支援型'],iowaLate:['攻击型'],sverdlovLate:['攻击型'],
    brooklynLate:['攻击型'],colbertLate:['支援型'],kyndaLate:['攻击型'],doria:['支援型'],kresta:['攻击型'],
    krestaII:['支援型'],belknapLate:['支援型'],venetoLate:['信息型'],longBeachLate:['信息型'],californiaLate:['支援型'],
    virginiaLate:['攻击型'],slava:['攻击型'],ticonderoga:['支援型'],kirovLate:['攻击型'],gearingLate:['支援型'],
    fletcherLate:['攻击型'],anshanLate:['攻击型'],kotlinLate:['攻击型'],ludaLate:['攻击型'],kashinLate:['支援型'],
    countyLate:['信息型'],sheffieldLate:['支援型'],adamsLate:['支援型'],hatsuyuki:['攻击型'],harunaLate:['信息型'],
    kidd:['支援型'],burke:['支援型'],jianghuLate:['攻击型'],rigaLate:['支援型'],rothesayLate:['信息型'],
    jianghu2:['攻击型'],garciaLate:['支援型'],leanderLate:['信息型'],jianghu3:['攻击型'],krivakLate:['信息型'],
    knoxLate:['支援型'],bremen:['攻击型'],maestrale:['支援型'],perryLate:['支援型'],duke:['信息型'],
    perryLong:['支援型'],type033Late:['攻击型'],whiskeyLate:['攻击型'],type205Late:['信息型'],mingLate:['攻击型'],
    foxtrotLate:['攻击型'],oberonLate:['信息型'],type206:['信息型'],tangoLate:['攻击型'],type209Late:['攻击型'],
    agostaLate:['攻击型'],type206a:['信息型'],harushio:['信息型'],kilo:['攻击型'],kiloEKM:['攻击型'],
    walrus:['信息型'],novemberLate:['攻击型'],hanLate:['攻击型'],victorLate:['信息型'],thresherLate:['信息型'],
    valiant:['攻击型'],sturgeon:['信息型'],victorII:['攻击型'],charlieLate:['攻击型'],rubis:['攻击型'],
    alfaLate:['攻击型'],laLate:['信息型'],trafalgar:['攻击型'],improvedLA:['信息型'],akula:['攻击型'],
    oscarII:['攻击型'],yankeeLate:['攻击型'],lafayetteLate:['攻击型'],xia:['攻击型'],deltaI:['攻击型'],
    franklin:['信息型'],resolutionLate:['信息型'],deltaLate:['信息型'],redoutableLate:['攻击型'],inflexible:['信息型'],
    deltaIV:['信息型'],ohio:['信息型'],typhoon:['攻击型'],
    colossusMid:['攻击型'],majesticMid:['攻击型','信息型'],bonaventure:['信息型','辅助型'],
    centaurMid:['辅助型'],essexCvs:['辅助型'],moskva:['信息型','辅助型'],clemenceau:['攻击型','辅助型'],
    midwayMid:['攻击型','生存型'],kiev:['攻击型','辅助型'],kittyHawk:['攻击型'],
    arkRoyalMid:['攻击型','辅助型'],enterprise65:['攻击型','信息型'],nimitz:['攻击型','辅助型'],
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
    iowaMid: ['攻击型'],
    didoCold: ['辅助型'], arethusa: ['信息型'], laGalissonniere: ['攻击型'],
    atlanta: ['辅助型', '生存型'], fiji: ['辅助型'],
    town:['攻击型','信息型'], kirov:['攻击型'], leander:['生存型'],
    clevelandCold:['辅助型','信息型'], oregonCity:['辅助型','攻击型'],
    oClassCold:['普通型'], qClassCold:['封锁型'], rClassCold:['信息型'],
    gnevny:['攻击型'], fletcherCold:['生存型','辅助型'], sumnerCold:['辅助型','信息型'],
    whiskey:['伏击型'], romeo:['生存型'], tang:['攻击型'], foxtrot:['封锁型'], oberon:['信息型'], november:['攻击型'],
    uCold:['伏击型'], viicCold:['生存型'], ixcCold:['封锁型'], gatoCold:['攻击型'], balaoCold:['伏击型'],
    xxiCold:['信息型'], zulu:['攻击型'], nautilus:['攻击型'], georgeWashington:['信息型','攻击型'],
    gearingCold:['信息型','辅助型'], skory:['攻击型'], surcoufT47:['攻击型','辅助型'],
    daringCold:['辅助型','攻击型'], kotlin:['攻击型'], sherman:['信息型','攻击型'], farragutCold:['辅助型','信息型'],
    fletcherMid:['支援型'],
    sumnerFram:['信息型'],
    anshanMid:['攻击型'],
    gearingFram:['支援型'],
    kotlinSam:['支援型'],
    hamburg:['攻击型'],
    luda:['攻击型'],
    kashin:['支援型'],
    county:['支援型','信息型'],
    adamsMid:['支援型'],
    sheffield:['支援型','信息型'],
    haruna:['信息型','支援型'],
    spruance:['信息型','攻击型'],
    sovremenny:['攻击型','支援型'],
    udaloy:['支援型','信息型'],
    fijiMid:['支援型'],
    brooklynMid:['攻击型'],
    deRuyter:['支援型'],
    chapayevMid:['信息型'],
    deGrasseMid:['支援型'],
    colbert:['支援型'],
    sverdlovMid:['攻击型'],
    tigerHeli:['信息型','支援型'],
    galveston:['支援型'],
    kyndaMid:['攻击型','信息型'],
    albany:['支援型'],
    belknap:['支援型'],
    kara:['支援型','信息型'],
    longBeach:['信息型','支援型'],
    virginia:['攻击型','支援型'],
    rigaMid:['支援型'],
    chengduMid:['支援型'],
    jiangdong:['支援型'],
    whitbyMid:['支援型'],
    rothesayMid:['信息型'],
    petya:['支援型'],
    jianghu:['攻击型'],
    leanderMid:['信息型'],
    garcia:['支援型'],
    knox:['信息型','支援型'],
    chikugo:['支援型'],
    broadsword:['攻击型','支援型'],
    krivak:['支援型'],
    perry:['攻击型','支援型'],
    tromp:['信息型','支援型'],
    whiskeyMid:['封锁型'],
    type033:['信息型'],
    romeoMid:['生存型'],
    foxtrotMid:['封锁型'],
    type205:['生存型'],
    ming:['攻击型'],
    oberonMid:['信息型'],
    type209:['攻击型'],
    juliett:['攻击型'],echoII:['攻击型'],charlieI:['攻击型'],charlieII:['攻击型'],
    agosta:['生存型'],
    tango:['封锁型'],
    han:['攻击型'],
    victor:['攻击型'],
    thresher:['信息型'],
    losAngeles:['攻击型','信息型'],
    alfa:['攻击型'],
    golf:['攻击型'],
    washingtonMid:['信息型'],
    lafayette:['生存型'],
    yankee:['攻击型'],
    resolution:['信息型'],
    redoutable:['生存型'],
    delta3:['信息型'],
    charlesAdams:['支援型','信息型'],
    flower:['支援型'],castle:['支援型'],river:['信息型','支援型'],buckley:['攻击型','支援型'],
    cannon:['支援型','信息型'],butler:['攻击型','支援型'],loch:['支援型','信息型'],
    type15:['支援型','信息型'],blackwood:['信息型','支援型'],riga:['攻击型','支援型'],
    chengdu:['信息型','攻击型'],whitby:['支援型','信息型'],stLaurent:['支援型'],
    rothesay:['信息型','支援型'],restigouche:['支援型','信息型'],
    tribalCold:['攻击型'], anshan:['封锁型','信息型'],
    desmoinesCold:['攻击型','信息型'], alaska:['攻击型'], bostonCold:['辅助型','攻击型'],
    baltimoreCold:['攻击型'], worcester:['辅助型','生存型'], sverdlov:['辅助型','信息型'],
    kyndaEarly:['攻击型'],
    juneau:['辅助型','生存型'], chapayev:['信息型','攻击型'], stLouis:['攻击型'], deGrasse:['辅助型','信息型']
  };

  // 舰级与功勋舰按实际技能归类。防空包括三种手段，编队防空也涵盖舰队战斗机。
  const TAG_SKILLS = {
    '自身防空': ['aaNet', 'denseBarrage', 'shortRangeBarrage', 'aaBarrage', 'denseAA', 'closeAA', 'sanshikiAA'],
    '编队防空': ['dualPurpose', 'areaBarrage', 'localBarrage', 'vtAntiAir', 'escortCommand', 'assignedEscort','sustainedBarrage','alertWatch'],
    '制空': ['airPatrol', 'cabotPatrol'], // 其余战斗机按 interceptRate 自动识别
    '反潜': ['hedgehog','bearingWatch','fastSweep','escortSonar','dualSonar','depthCharge', 'aswBeacon', 'aswPatrol', 'gannet', 'hunterKiller', 'hunterCoordination', 'gearingSonar','passiveListening','hunterSearch','aswMortar','simpleHydrophone','passiveSonar','activeSonar','passiveBuoy','lightAswTorpedo','asroc','adamsAsroc','aswRocket','aswHelicopter'],
    '对海雷达': ['surfaceRadar'],
    '电子侦察':['esm','esmPlus'],
    '情报共享':['radioBuoy'],
    '电子干扰':['earlyEcm','selfEcm','advancedEcm','areaEcm','fleetEcm','prowler','linkJam'],
    '反辐射':['shrike','harm'],
    '箔条诱饵':['earlyChaff','chaff','advancedChaff'],
    '火控支援': ['salvoGuide', 'fireDirector', 'firstSalvoGuide', 'radarLink', 'spotting', 'steadySupport', 'flagship','flagRange'],
    '掩护': ['smokeCover', 'parallelCover', 'convoyEscort', 'escortFlight'],
    '装甲': ['heavyArmor', 'armorPlate', 'lightBelt', 'bowArmor', 'turtleback', 'citadelGuard',
      'armoredHangar', 'armoredDeck', 'reinforcedDeck'],
    '机动': ['fastManeuver', 'shortMoveFire', 'sternFire', 'subSprint', 'woundedCharge', 'forwardBattery'],
    '布雷': ['subMine']
  };
  // 主定位可跨类，能力只描述具体手段，不能因为有一门炮就进入攻击型卡池。
  const ROLE_GROUPS = {
    '攻击型':['舰炮','雷击','航空打击','反舰导弹','反辐射','伏击','布雷','封锁','攻击核潜艇','巡航导弹核潜艇','战略核潜艇','常规战略潜艇'],
    '信息型':['对海雷达','航空侦察','主动声呐','被动监听','水下侦察','电子侦察','情报共享'],
    '支援型':['防空','自身防空','编队防空','导弹拦截','制空','反潜','火控支援','掩护','电子干扰','箔条诱饵']
  };
  const SHIP_ROLES = Object.keys(ROLE_GROUPS);
  const SHIP_TRAITS = ['装甲','机动','生存','普通'];
  const SHIP_CAPABILITIES = [...Object.values(ROLE_GROUPS).flat(),...SHIP_TRAITS];
  const TAG_ALIASES = {'辅助型':'支援型','生存型':'生存','伏击型':'伏击','封锁型':'封锁','普通型':'普通',
    '攻击':'攻击型','信息':'信息型','支援':'支援型'};
  const normalizeTag = tag => TAG_ALIASES[tag] || tag;

  function buildShipTags(classKey, skills, category) {
    const capabilities = new Set();
    const mission=SHIP_CLASSES[classKey]?.underwater?.mission;
    if (mission) capabilities.add(mission);
    if ((category || SHIP_CLASSES[classKey]?.category)==='carrier' && !aswOnly.has(classKey)) capabilities.add('制空');
    if (skills.some(k=>SKILLS[k]?.locate)) {capabilities.add('反潜');capabilities.add('主动声呐');}
    if (skills.some(k=>SKILLS[k]?.homing && SKILLS[k]?.depth)) capabilities.add('反潜');
    if (skills.some(k=>SKILLS[k]?.hydrophoneSpeed)) {capabilities.add('反潜');capabilities.add('被动监听');}
    if (skills.some(k=>['nuclearSortie','nuclearCruise','highSpeedScope'].includes(k))) capabilities.add('机动');
    if (skills.includes('acousticTiles')) capabilities.add('生存');
    if (skills.some(k => SKILLS[k]?.missile || (SKILLS[k]?.airMissile && !SKILLS[k].antiRadar))) capabilities.add('反舰导弹');
    for (const [tag, keys] of Object.entries(TAG_SKILLS)) {
      if (keys.some(k => skills.includes(k))) capabilities.add(tag);
    }
    if (skills.some(k => SKILLS[k]?.aircraftInterceptRate > 0 || SKILLS[k]?.aaType==='missile')) capabilities.add('编队防空');
    if (skills.some(k => SKILLS[k]?.interceptRate > 0 || k==='fighterSweep')) capabilities.add('制空');
    if (skills.some(k=>SKILLS[k]?.helicopter)) {
      capabilities.add('反潜');
      if (heloProfile(SHIP_CLASSES[classKey])?.listen) {
        capabilities.add('被动监听');
        capabilities.add('主动声呐');
      }
    }
    if (capabilities.has('制空')) capabilities.add('编队防空');
    if (capabilities.has('自身防空') || capabilities.has('编队防空')) capabilities.add('防空');
    if (skills.some(k => SKILLS[k]?.scout && !SKILLS[k].instantSearch)) capabilities.add('航空侦察');
    if (skills.some(k => SKILLS[k]?.torpedo || SKILLS[k]?.torpedoBomber)) capabilities.add('雷击');
    if (skills.some(k=>SKILLS[k]?.gun)) capabilities.add('舰炮');
    if (skills.some(k=>SKILLS[k]?.carrierBomb || SKILLS[k]?.torpedoBomber || SKILLS[k]?.airMissile || SKILLS[k]?.rockets)) capabilities.add('航空打击');
    if (skills.some(k=>SKILLS[k]?.missileInterceptRate>0)) capabilities.add('导弹拦截');
    if (skills.some(k=>['dualSonar','activeSonar','subPing','aswHelicopter'].includes(k))) capabilities.add('主动声呐');
    if (skills.some(k=>['bearingWatch','fastSweep','escortSonar','passiveSonar','simpleHydrophone','passiveListening','passiveBuoy','boatSonar','hydrophone'].includes(k))) capabilities.add('被动监听');
    if (SHIP_CLASSES[classKey]?.category==='submarine') capabilities.add('水下侦察');
    const roles=[];
    for (const tag of (CLASS_ROLES[classKey] || []).map(normalizeTag)) {
      if (SHIP_ROLES.includes(tag)) roles.push(tag);
      else capabilities.add(tag);
    }
    if (!roles.length) {
      const support=SHIP_CLASSES[classKey]?.category==='frigate' || capabilities.has('反潜') || capabilities.has('掩护');
      roles.push(support?'支援型':'攻击型');
    }
    return Object.freeze([...roles,...SHIP_CAPABILITIES.filter(t => capabilities.has(t))]);
  }

  // 图鉴、实战与标签使用相同的模式技能列表。
  const CASUAL_HIDDEN_SKILLS = new Set(['swiftMove','fuelLeak','primeVoyage','ramSub','nightRam','fastSweep','hunterSearch','anshanWake', 'fastManeuver', 'shortMoveFire', 'fireDirector',
    'radarSweep', 'continuousSweep', 'fixedArray', 'sternFire', 'forwardBattery', 'woundedCharge', 'rudderHit','linkJam']);
  function skillKeysForMode(def, mode) {
    const keys = def.skills?.length ? def.skills : [def.skill || def.key];
    if (mode !== 'casual') return keys;
    // 休闲模式没有水面移动。只保留原有 IX 型、T 级的潜望镜替代规则。
    const substitute=['ixc','tclass'].includes(def.classKey || def.key);
    return [...new Set(keys.map(k=>k==='subMine' && substitute?'periscope':k)
      .filter(k=>k!=='subMine' && !CASUAL_HIDDEN_SKILLS.has(k)))];
  }

  function shipTagsForMode(def, mode) {
    if (mode !== 'casual') return def.tags;
    // SHIPS 的原始条目只列出专属技能，先补全继承的舰级技能。
    if (def === SHIPS[def.key]) def = fleetDef(def.key);
    return buildShipTags(def.classKey || def.key, skillKeysForMode(def, mode), def.category);
  }

  // 抽船条件示例：{all:['反潜'], any:['编队防空','火控支援'], exclude:['普通型']}。
  function matchesShipTags(def, filter, mode) {
    if (!filter) return true;
    const tags = shipTagsForMode(def, mode);
    const has = tag => tags.includes(normalizeTag(tag));
    if (typeof filter === 'string') return has(filter);
    if (Array.isArray(filter)) return filter.every(has);
    const {primary,all = [], any = [], exclude = []} = filter;
    if (primary && normalizeTag(primary)!==tags[0]) return false;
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
    shinano: { planes: 2, cooldown: 2 },
    illustrious: { planes: 2, cooldown: 2 },
    arkroyal: { planes: 2, cooldown: 2 },
    essex: { planes: 3, cooldown: 2 },
  };

  // 实艇携雷量约按 3:1 折算，T 级向上取整以支持两次完整齐射。
  // 单发和齐射共用本艇库存，独立装填。齐射的可用次数由剩余枚数决定。
  const subLoadouts = {
    gatoCold:{ammo:8,single:1,salvo:3}, zulu:{ammo:8,single:1,salvo:3},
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

  // 按本次发射的鱼雷判断。祖鲁级的单发有制导，齐射仍是直航。
  function torpedoProfile(def, sk, round = 1, mode) {
    const sub=def?.category==='submarine' || sk===SKILLS.singleTorpedo || sk===SKILLS.torpedo;
    const salvo=sub && sk===SKILLS.torpedo && def?.underwater;
    const guidance=sk?.guidance || (sk===SKILLS.singleTorpedo && def?.underwater?.guidance);
    const guided=!!guidance && guidance!=='straight';
    const cold=['cold','coldMid','coldLate','modern'].includes(def?.era);
    const bonus=(sub?0:torpedoBonus(round,mode)) + (cold && !guided ? 2 : 0);
    const baseRisk=salvo?7:Number(def?.torpedoSelfDestructAt)||7;
    const baseMax=salvo?10:Number(def?.torpedoRange)||(sub?10:20);
    return {
      risk: cold && guided ? null : baseRisk + bonus,
      max: baseMax + bonus
    };
  }

  function surfaceTorpedoRange(def,round=1,mode) {
    return torpedoProfile(def,null,round,mode);
  }

  function skillForMode(def, sk, mode, round = 1) {
    if (sk===SKILLS.boatSonar) {
      const cooldown=boatListenCd[def?.classKey||def?.key]??sk.cooldown;
      return {...sk,cooldown,desc:sk.desc+'冷却 '+cooldown+' 回合。'};
    }
    if (sk?.helicopter && heloProfile(def)) {
      const h=heloProfile(def);
      return {...sk,range:h.speed,desc:'每次部署 1 架'+h.name+'，最多同时 '+h.slots+' 架。独立行动 '+h.fuel+
        ' 回合，每回合最多 '+h.speed+' 格。'+(h.listen?'悬停监听，可主动搜索。':'依赖友军定位。')+
        '自动攻击附近已定位潜艇，返航整备 '+h.service+' 回合。'+
        (h.loadouts.length>1?'起飞时也可选择'+heloProfile(def,h.loadouts[1]).label+'，替代反潜挂载。':'')};
    }
    if (def?.honored && def.key==='desmoines' && sk===SKILLS.desmoinesGun) return {...sk,damageMin:2,highDamagePercent:100,rollDamage:()=>2,resolve:()=>({damage:2}),desc:sk.desc.replace('1–2 伤','2 伤')};
    if (def?.honored && def.key==='desmoines' && sk===SKILLS.lateArrival)
      return {...sk,desc:'前 5 回合不能移动或使用技能。第 6 回合起解除限制，每发主炮基础伤害固定为 2 点。'};
    if (def?.honored && def.key==='tone' && sk===SKILLS.airScoutTone) return {...sk,cooldown:1,desc:'每次出动 2 架侦察机，分别侦察指定和随机的两个不重叠 3×3 区域。限 4 次，冷却 1 回合。'};
    if (sk===SKILLS.kamikaze && def?.kamikazeUses) {
      return {...sk,uses:def.kamikazeUses};
    }
    if (mode==='casual' && sk===SKILLS.coconutBow) return {...sk,desc:'每局 1 次。首次受到致命伤害时取消该次伤害，血量变为 2 点。'};
    if (def?.key==='mogami' && sk===SKILLS.airScout3cd2) return {...sk,planes:2,descByMode:null,
      desc:'选择两个不同格子，各派 1 架侦察机侦察 3×3 区域。'+(mode==='casual'?'':'持续 2 回合。')+'限 3 次，冷却 2 回合。'};
    if (def?.key==='maya' && sk===SKILLS.takaoGun) return {...sk,shells:3,desc:sk.desc.replace('4 发','3 发')};
    if (def?.key==='tirpitz' && sk===SKILLS.turtleback) return {...sk,desc:'原始档位 1–4 的舰炮和空袭不受距离限制，每次命中有 50% 概率减伤 1，最低为 0。'};
    if (mode==='casual' && sk===SKILLS.modernize) return {...sk,desc:sk.desc.replace('不能攻击或移动','不能攻击')};
    if (sk===SKILLS.loneBattleship) return {...sk,desc:sk.desc.replace('开始缩距后','从第 '+closingRound(mode)+' 回合开始缩距时起')};
    if (sk===SKILLS.postDreadnought && mode==='casual') return {...sk,desc:sk.desc.replace('，移动上限增加 1 格','')};
    if (sk===SKILLS.strategicRecon && def?.skills.includes('distantRecon'))
      return {...sk,desc:sk.desc.replace('16 格','24 格（含远程通信加成）')};
    if (def?.underwater?.capacity) {
      if (sk===SKILLS.surfaceWatch) return {...sk,desc:sk.desc+'上浮时充满电量。'};
      if (sk===SKILLS.subPing) return {...sk,desc:sk.desc+'消耗 1 点电量。'};
    }
    if (sk === SKILLS.operatorGuidance && mode === 'casual') {
      return {...sk,desc:'搜索到多艘敌舰时，由你指定其中一艘。导弹命中率 85%，目标在航空侦察中被发现时提高至 100%。'};
    }
    if (sk === SKILLS.wakeWatch && mode === 'casual') {
      return {...sk, desc:'鱼雷机可攻击未发现目标的海域。普通轰炸仍需瞄准已发现目标。'};
    }
    const skills = def && def.skills || [];
    const model = def && (def.classKey || def.key);
    const cls=SHIP_CLASSES[model];
    if (sk===SKILLS.subMine && mineLoadouts[model]) {
      const [uses,cooldown]=mineLoadouts[model];
      return {...sk,uses,cooldown,desc:sk.desc+'保留 '+sk.duration+' 回合。敌方水面舰移动或转向压中时引爆，造成 '+
        sk.damage+' 伤。限 '+uses+' 次。'+(cooldown?'冷却 '+cooldown+' 回合。':'')};
    }
    if (cls?.category==='frigate') {
      if (sk===SKILLS.depthCharge && cls.charges!=null) return {...sk,uses:cls.charges,
        desc:sk.desc.replace('5 次',cls.charges+' 次').replace('4 格',(cls.depthRange||4)+' 格')};
      if (sk===SKILLS.aswMortar && cls.mortar) {
        const [range,uses,cooldown]=cls.mortar;
        return {...sk,range,uses,cooldown,desc:'向本舰 '+range+' 格内指定中心发射，击沉 3×3 内敌艇。不残留，不伤友舰。限 '+uses+' 次，冷却 '+cooldown+' 回合。'};
      }
      if (sk===SKILLS.activeSonar && cls.sonar) {
        const [radius,cooldown]=cls.sonar;
        return {...sk,radius,cooldown,desc:sk.desc.replace('4 格',radius+' 格').replace('冷却 2','冷却 '+cooldown)};
      }
      if (sk===SKILLS.hedgehog && model==='butler') return {...sk,uses:2,desc:sk.desc.replace('3 次','2 次')};
      if (sk===SKILLS.bearingWatch) return {...sk,desc:sk.desc.replace('3 格',cls.bearing+' 格')};
    }
    if (model === 'saipanCold' && sk === SKILLS.yorktownBomb) {
      return {...sk, cooldown: 3, desc: '2 架飞机各投 1 枚炸弹，散布 0–1 格，每枚 3 伤。只能轰炸已发现目标，冷却 3 个己方回合。'};
    }
    if (model === 'commencementBay' && sk === SKILLS.aswBeacon) {
      return {...sk, uses: 2, cooldown: 3, buoyRounds: 3,
        desc: '在己方海域投放反潜信标，持续 3 个回合（含投放当轮）。持续标记 5×5 范围内的敌艇。限 2 次，冷却 3 个己方回合。'};
    }
    if (model==='viicCold' && sk===SKILLS.bubbleDecoy) return {...sk,uses:1,
      desc:sk.desc.replace('静默航行艇','本艇').replace('限 3 次','限 1 次')};
    if (def?.underwater && sk===SKILLS.singleTorpedo) {
      const {guidance,ammo,cooldown,damage}=def.underwater;
      const {risk,max}=torpedoProfile(def,sk);
      const riskText=risk==null?'':'第 '+risk+' 格起每格有 18% 概率自爆，';
      const [name,detail]={
        straight:['重型直航鱼雷','沿瞄准方向直航，偏差 ±3°。'],
        passive:['被动声自导鱼雷','沿途监听 2 格内移动的敌舰，优先追踪噪声最大的目标。'],
        active:['主动声自导鱼雷','直抵瞄准区，在落点周围 2 格内追踪最近的敌舰。'],
        wire:['线导鱼雷','锁定已发现舰体格，追击该舰移动后的实际位置。'],
        wake:['尾流自导鱼雷','接触有效尾流后追踪对应舰船。驱逐舰、巡洋舰、大型舰尾流分别保留 1、2、3 回合。未捕获继续直航。'],
        combined:['复合制导鱼雷','优先追踪已发现的目标，未锁定时沿途听音，末段主动搜索 2 格。']
      }[guidance];
      return {...sk,name,uses:ammo,ammo,cost:1,cooldown,guidance,desc:detail+
        (guidance==='straight'?'敌方看不到航迹前 4 格，航程不足 4 格时全程可见。':'航迹保密。最后 4 格触发告警，敌舰有 2 回合规避，第 3 回合命中。')+'从艇艏发射 1 枚，命中 '+damage+' 伤。'+
        riskText+'最远 '+max+' 格。发射时产生较大噪音。限 '+ammo+' 次。'+(subLoadouts[model]?.salvo?'与齐射共用鱼雷，分别装填。':'')+(cooldown?'冷却 '+cooldown+' 回合。':'')};
    }
    const load = subLoadouts[model];
    if (load && (sk === SKILLS.singleTorpedo || sk === SKILLS.torpedo)) {
      const salvo = sk === SKILLS.torpedo;
      const {risk,max}=torpedoProfile(def,sk);
      const cost = salvo ? 3 : 1;
      const uses = salvo && !load.salvo ? 0 : Math.floor(load.ammo / cost);
      const cooldown = (salvo ? load.salvo : load.single) || 0;
      const pattern = salvo ? '扇形发射 3 枚（−15° / 0° / +15°）' : '发射 1 枚，角度误差 ±3°';
      const shared = load.salvo ? '单发与齐射共用 ' + load.ammo + ' 枚鱼雷，分别装填。' : '备弹 '+load.ammo+' 枚。';
      const cd = cooldown && uses > 1 ? '冷却 ' + cooldown + ' 回合。' : '';
      return {...sk, uses, cooldown:uses > 1 ? cooldown : 0, cost, ammo:load.ammo,
        desc:pattern + '，每枚 3 伤，最远 '+max+' 格，第 '+risk+' 格起每格有 18% 概率自爆。敌方看不到航迹前 4 格，航程不足 4 格时全程可见。' + shared + cd};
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
    if (sk === SKILLS.depthCharge) {
      if (def?.depthRange) return {...sk,desc:sk.desc.replace('4 格',def.depthRange+' 格')};
      const uses = {qClassCold:3, sumnerCold:4, tribalCold:3, skory:3, surcoufT47:3, daringCold:3}[model];
      if (uses) return {...sk,uses,desc:sk.desc.replace('5 次',uses+' 次')};
    }
    if (sk===SKILLS.terrier && def?.terrierLimit) return {...sk,name:'小猎犬区域防空',limit:def.terrierLimit};
    if (skills.includes('hunterKiller')) {
      if (sk === SKILLS.depthCharge) return { ...sk, uses: 7, desc: sk.desc.replace('5 次', '7 次') };
    }



    if (def && sk?.torpedo && ['destroyer','cruiser','battleship','frigate'].includes(def.category)) {
      if (skills.includes('specialType')) {
        sk = { ...sk, cooldown: Math.max(0, sk.cooldown - 1), desc: sk.desc.replace('，冷却 1 个自己的回合', '') };
      }
      const {risk,max} = torpedoProfile(def,sk,round,mode);
      const text = sk.desc.replace(/。?$/, '。');
      return {...sk, desc:text + '按直线距离计算，'+(risk==null?'':'第 ' + risk + ' 格起有自爆风险，')+'最远 ' + max + ' 格。'};
    }
    if (def && sk === SKILLS.surfaceRadar) {
      const when = mode === 'casual' ? '开局一次' : '每 ' + def.radarEvery + ' 个自己的回合';
      const bonus = mode === 'battle'
        ? '敌舰连续 3、5、8 个敌方回合未移动时，其舰体各格被选中的概率分别升至原来的 1.25、1.5、2 倍。实际移动后重新计时，原地转向不重置。' : '';
      const intel=mode==='casual'?'':'从入场回合起独立计时，发现位置默认仅本回合有效。'+
        (linkDevice(def)?'同网工作中的对海雷达越多，搜索范围与情报保留时间越长，高等级可跟踪目标并缩短复搜间隔。':'');
      return Object.assign({}, sk, { descByMode: null, desc: when + '，自动搜索敌方海域 ' + def.radarCells + ' 格，不消耗技能点。' + intel + bonus });
    }
    if (mode==='battle' && def?.category==='carrier' && (sk===SKILLS.airScoutRadar || sk===SKILLS.airScoutWarning)) {
      const search=carrierAirSearch[def.classKey||def.key];
      if (!search) return sk;
      const {model,variant,sectors,rounds}=search;
      const intel=sk.sensor==='radar' ? '每艘水面舰仅显示 1 个可瞄准的接触点。' : '显示水面舰位置和舰种，不识别型号和血量。';
      return {...sk,sectors,rounds,desc:'出动 1 架 '+(variant||aircraftData[model][0])+'，在海域外 '+sk.standoffDistance+' 格同时扫描 '+sectors+
        ' 个互不重叠的 '+sk.size+'×'+sk.size+' 区域，指定 1 处，其余随机。'+intel+
        '持续 '+rounds+' 回合，冷却 '+sk.cooldown+' 回合。'};
    }
    if (mode !== 'battle' || !sk || !sk.scout || sk.sensor || !def || def.category !== 'carrier') return sk;
    if (sk.photo) return {...sk, desc:sk.desc.replace('航空摄影','持续盘旋 2 回合，敌舰进入时立即被发现。航空摄影')};
    const config = BATTLE_SCOUTS[def.key] || BATTLE_SCOUTS[def.classKey];
    const planes = config ? config.planes : 1;
    const cooldown = config ? config.cooldown : sk.cooldown;
    const targets = planes === 1 ? '侦察指定位置' :
      '首架侦察指定位置，另 ' + (planes - 1) + ' 架各侦察一个随机位置';
    const desc = '出动 ' + planes + ' 架侦察机。' + targets +
      '。每架覆盖 3×3 区域，持续 2 个自己的回合，敌舰进入时立即被发现。不限次数，冷却 ' + cooldown + ' 个自己的回合。';
    return Object.assign({}, sk, { uses: Infinity, planes: planes, cooldown: cooldown,
      desc: desc, descByMode: Object.assign({}, sk.descByMode, { battle: desc }) });
  }

  // 同一批飞机共用防空配置。不同舰的同型防空导弹各自计数。
  // 以防守方海域边界为 0 格。没有标注距离的出击会入图，常规炮火只覆盖图内。
  function canReachAircraft(defense, attack, jet = isJetFlight(attack)) {
    const weapon = typeof defense === 'string' ? SKILLS[defense] : defense;
    const flight = typeof attack === 'string' ? SKILLS[attack] : attack;
    if (jet && (weapon?.fighterType || weapon?.interceptRate) && weapon.fighterType !== 'jet') return false;
    return (weapon?.airReach || 0) >= (flight?.standoffDistance || 0);
  }

  // 机型决定搜索方式，任务分工影响覆盖和持续时间。各级独立配置，不随稀有度变化。
  const carrierAirSearch = {
    // 同机体的改型共用贴图与干扰率，图鉴标明执行搜索的型号。
    majestic:      {model:'gannet',sectors:2,rounds:1,variant:'塘鹅反潜型'},
    essex27:       {model:'ad',    sectors:2,rounds:1,variant:'AD-4W 天袭者'},
    audacious:     {model:'gannet',sectors:2,rounds:2,variant:'塘鹅 AEW.3'},
    forrestal:     {model:'e1',    sectors:2,rounds:2},
    // 中期固定翼巡逻机在广域搜索与持续监视之间分工。
    majesticMid:   {model:'s2',    sectors:3,rounds:1,variant:'S-2E 追踪者'},
    bonaventure:   {model:'s2',    sectors:2,rounds:2,variant:'CS2F 追踪者'},
    centaurMid:    {model:'hss2',  sectors:2,rounds:1},
    essexCvs:      {model:'s2',    sectors:2,rounds:2},
    moskva:        {model:'ka25ts',sectors:2,rounds:2},
    clemenceau:    {model:'alize', sectors:2,rounds:2},
    kiev:          {model:'ka25ts',sectors:3,rounds:1},
    kittyHawk:     {model:'e2',    sectors:3,rounds:2},
    arkRoyalMid:   {model:'gannet',sectors:2,rounds:2,variant:'塘鹅 AEW.3'},
    enterprise65:  {model:'e2',    sectors:2,rounds:3},
    nimitz:        {model:'e2',    sectors:3,rounds:2},
    // 冷战后期
    colossusLate:  {model:'s2e',        sectors:3,rounds:1}, // 固定翼广域搜索，给攻击队报点
    vikrant:       {model:'alize-in',   sectors:2,rounds:2}, // 以仍可弹射信风的改装阶段为准
    hermesLate:    {model:'seaking-has5',sectors:2,rounds:1},
    moskvaLate:    {model:'ka25ts',     sectors:2,rounds:2},
    garibaldiLate: {model:'ash3d',      sectors:2,rounds:1},
    principe:      {model:'sh3h-aew',   sectors:2,rounds:3},
    invincible:    {model:'seaking-aew',sectors:2,rounds:2},
    kievLate:      {model:'ka25ts',     sectors:3,rounds:2}, // 为远程反舰导弹搜索目标
    midwayLate:    {model:'e2c',        sectors:3,rounds:2},
    forrestalLate: {model:'e2c',        sectors:3,rounds:2},
    enterpriseLate:{model:'e2c',        sectors:3,rounds:3},
    nimitzLate:    {model:'e2c',        sectors:3,rounds:2},
    kuznetsov:     {model:'ka27',       sectors:2,rounds:2}  // 不提前配备卡-31
  };
  const carrierArtByEra = {
    cold: {
      us: {jet:'f9f', piston:'f4u', radar:'e1', rockets:'a4d', jetBomb:'a4d-bomb', strategicBomb:'a3d', bomb:'ad'},
      gb: {jet:'attacker', piston:'seafury', radar:'gannet', rockets:'seavenom', jetBomb:'seahawk', bomb:'firefly'}
    },
    coldMid: {
      ca: {radar:'e1',bomb:'s2',asw:'s2'},
      fr: {jet:'f8e-fn',radar:'alize',jetBomb:'etendard-ivm',asw:'alize'},
      us: {jet:'f4', bomb:'ad', radar:'e2', rockets:'a4', jetBomb:'a6'},
      su: {jet:'yak38', radar:'ka25b', rockets:'yak38-rocket', jetBomb:'yak38-bomb', airMissile:'kh23m'},
      gb: {jet:'seavixen',piston:'seafury',bomb:'firefly', radar:'gannet', rockets:'scimitar', jetBomb:'buccaneer'}
    },
    coldLate: {
      us: {jet:'f14', jetBomb:'a6', multirole:'fa18', rockets:'fa18', radar:'e2c', asw:'s3'},
      gb: {jet:'seaharrier', multirole:'seaharrier', rockets:'seaharrier', jetBomb:'buccaneer', radar:'seaking-aew'},
      su: {jet:'yak38', rockets:'yak38-rocket', jetBomb:'yak38-bomb', airMissile:'kh23m', radar:'ka27', asw:'ka27'}
    }
  };
  function carrierAirGroup(ship) {
    if (ship?.category!=='carrier') return null;
    const key=ship.classKey||ship.key;
    const base=carrierArtByEra[ship.era]?.[ship.nation] || (ship.era==='coldLate' ? carrierArtByEra.coldLate.gb : null);
    if (!base) return null;
    const search=carrierAirSearch[key];
    const group=search ? {...base,radar:search.model} : base;
    if (ship.era==='coldLate') {
      if (key==='garibaldiLate') return {radar:group.radar,asw:group.radar};
      if (key==='kuznetsov') return {...group,jet:'su33',jetBomb:'su33'};
      if (key==='colossusLate') return {jet:'a4q',jetBomb:'a4q',radar:group.radar,asw:group.radar};
      if (key==='vikrant') return {jet:'seaharrier-frs51',jetBomb:'seaharrier-frs51',radar:group.radar,asw:group.radar};
      if (key==='principe') return {jet:'eav8b',jetBomb:'eav8b',radar:group.radar,asw:'sh3d'};
      if (key==='midwayLate') return {...group,jet:'fa18'};
      if (ship.nation==='su' || ship.nation==='us') return group;
      return {...group,jetBomb:'seaharrier'};
    }
    if (key==='arkRoyalMid') return {...group,jet:'f4k'};
    if (key==='majesticMid') return {...group,jet:'a4g',jetBomb:'a4g'};
    return group;
  }
  // 共用的轰炸、侦察技能按出动舰区分。其他年代和舰种继续用原图。
  function aircraftArt(attacker, skill) {
    const ship = typeof attacker==='string' ? fleetDef(attacker)||SHIP_CLASSES[attacker] : attacker;
    const art = carrierAirGroup(ship);
    if (art?.asw && (skill==='trackerPatrol' || skill==='alizeSearch')) return 'aircraft-'+art.asw;
    if (SKILLS[skill]?.aircraft) return 'aircraft-'+SKILLS[skill].aircraft;
    if (art) {
      const mission=SKILLS[skill];
      if (art.asw && !art.jet && !art.bomb) return 'aircraft-'+art.asw;
      if (skill==='heloStrike') return 'aircraft-'+(heloProfile(ship)?.art || 'wessex');
      if (art.airMissile && skill===art.airMissile) return 'aircraft-'+art.jet+'-'+art.airMissile;
      if (skill==='combatPatrol' || mission?.fighterType) {
        const type=mission?.fighterType || fighterWing(ship)?.fighterType;
        return 'aircraft-'+(type==='jet' || !art.piston ? art.jet : art.piston);
      }
      if (mission?.sensor==='warning' || mission?.sensor==='radar' || skill==='gannet') return 'aircraft-'+art.radar;
      if (art.asw && (mission?.asw || skill==='aswPatrol')) return 'aircraft-'+art.asw;
      if (art.multirole && (mission?.multirole || mission?.scout)) return 'aircraft-'+art.multirole;
      if (mission?.rockets) return 'aircraft-'+art.rockets;
      if (mission?.scout && (mission.jet || !art.piston)) return 'aircraft-'+(art.jet || art.asw || art.bomb || art.radar);
      return 'aircraft-'+(mission?.jet || !art.bomb ? art.jetBomb : art.bomb);
    }
    if (ship?.category !== 'carrier' || (ship.era && ship.era !== 'ww2')) return 'aircraft';
    if (skill==='combatPatrol' || SKILLS[skill]?.fighterType) return {us:'aircraft-hellcat',jp:'aircraft-a6m',gb:'aircraft-seafire'}[ship.nation]||'aircraft';
    if (ship.nation === 'gb') {
      const mission = SKILLS[skill];
      if (mission?.scout || mission?.fighterType === 'piston') return 'aircraft-seafire';
      return mission?.torpedoBomber ? 'aircraft-swordfish' : 'aircraft-skua';
    }
    if (ship.nation === 'jp') {
      if (SKILLS[skill]?.kamikaze) return 'aircraft-a6m';
      return SKILLS[skill]?.torpedoBomber ? 'aircraft-b6n' : 'aircraft-d3a';
    }
    if (ship.nation === 'us') {
      return SKILLS[skill]?.torpedoBomber ? 'aircraft-avenger' : 'aircraft-sbd';
    }
    return 'aircraft';
  }

  // 机型干扰率为游戏参数。同机型的不同挂载共享性能，贴图可以单独替换。
  const aircraftData = {
    f14:['F-14 雄猫',30],fa18:['F/A-18 大黄蜂',35],su33:['苏-33',30],
    seaharrier:['海鹞',25],e2c:['E-2C 鹰眼',25],ka27:['卡-27',10],
    a4q:['A-4Q 天鹰',15],s2e:['S-2E 追踪者',0],'alize-in':['印度型 Br.1050 信风',0],
    'seaharrier-frs51':['海鹞 FRS.51',25],eav8b:['EAV-8B 斗牛士Ⅱ',25],
    'seaking-has5':['海王 HAS.5',5],ash3d:['ASH-3D 海王',5],sh3d:['SH-3D 海王',5],
    'sh3h-aew':['SH-3H 海王预警型',5],'lynx-mk88':['山猫 Mk.88',5],
    ea6b:['EA-6B 徘徊者',40],
    s2:['S-2 追踪者',0],alize:['Br.1050 信风',0],
    f9f:['F9F 黑豹',0], f4u:['F4U 海盗',0], ad:['AD 天袭者',0],
    a3d:['A3D 空中勇士',10], a4d:['A4D 天鹰',5], e1:['E-1 追踪者',15],
    attacker:['攻击者',0], seafury:['海怒',0], seahawk:['海鹰',0], firefly:['萤火虫',0],
    seavenom:['海毒液',5], gannet:['塘鹅',10], seavixen:['海雌狐',15],
    buccaneer:['掠夺者',25], scimitar:['弯刀',10], 'seaking-aew':['海王预警直升机',5],
    hss2:['海王反潜直升机',5], ka25ts:['卡-25Ts',5],
    wessex:['威塞克斯',5], 'f8e-fn':['F-8E(FN) 十字军',15], 'etendard-ivm':['军旗 IVM',25],
    a4g:['A-4G 天鹰',15], f105:['F-105 雷公',15], f111:['F-111 土豚',25],
    f4:['F-4 幽灵Ⅱ',20], f4k:['F-4K 鬼怪 FG.1',20], a4:['A-4 天鹰',15], a6:['A-6 入侵者',25],
    e2:['E-2 鹰眼',15], s3:['S-3 北欧海盗',15], yak38:['雅克-38',10], ka25b:['卡-25',5],
    hellcat:['F6F 地狱猫',0],sbd:['SBD 无畏',0],avenger:['TBF 复仇者',0],
    a6m:['零式',0],b6n:['天山',0],d3a:['九九式舰爆',0],
    seafire:['海喷火',0],swordfish:['剑鱼',0],skua:['贼鸥',0]
  };
  // 战报保留实际出击机型，回放和防空结算共用同一个技能，不依赖当前图鉴时代。
  for (const [era,aircraft,strikeSkill] of [
    ['coldMid','f105','rogueLandAirMid'], ['coldLate','f111','rogueLandAirLate']
  ]) {
    const card=ROGUE.cards.landAir;
    const desc='出动 3 架 '+aircraftData[aircraft][0]+'喷气机轰炸指定格，可攻击未侦察海域。每枚炸弹造成 2–3 伤，散布 0–1 格。';
    eraCards[era].landAir={...card,era,strikeSkill,desc};
    SKILLS[strikeSkill]={...SKILLS.rogueLandAir,jet:true,aircraft,desc};
  }
  const loadoutModels={'a4d-bomb':'a4d','yak38-kh23m':'yak38','yak38-rocket':'yak38','yak38-bomb':'yak38'};
  function aircraftProfile(attacker,skill) {
    const art=aircraftArt(attacker,skill).replace(/^aircraft-/,'');
    const id=skill==='prowler'?'ea6b':loadoutModels[art]||art;
    const [name,percent]=aircraftData[id]||['通用飞机',0];
    if (skill==='airScoutRadar' || skill==='airScoutWarning') {
      const ship=typeof attacker==='string' ? fleetDef(attacker)||SHIP_CLASSES[attacker] : attacker;
      const variant=carrierAirSearch[ship?.classKey||ship?.key]?.variant;
      if (variant) return {id,name:variant,ecm:percent/100};
    }
    return {id,name,ecm:percent/100};
  }
  // 常规炮火不受干扰。防空导弹默认雷达制导，武器可单独声明红外制导。
  const ecmFactors={missile:1,bvr:1,radarGun:0.5,infrared:0.5,wvr:0.5};
  function interceptionRate(base,weapon,ecm=0) {
    const type=typeof weapon==='string'?weapon:weapon?.guidanceType||weapon?.kind||weapon?.aaType;
    return base*(1-ecm*(ecmFactors[type]||0));
  }

  // 常驻巡逻数、每批护航数（固定或区间）、全损后停飞回合、机种和武器。
  // 数值是游戏编队规模，不等同于历史搭载架数。功勋舰继承舰级。
  const FIGHTER_WINGS = {
    colossusLate:[1,1,4,'jet','aim9b'],vikrant:[2,1,3,'jet','aim9l'],hermesLate:[3,1,3,'jet','aim9l'],
    principe:[3,1,3,'jet','aim9l'],invincible:[4,2,2,'jet','aim9l'],
    kievLate:[3,1,3,'jet','r60'],midwayLate:[4,2,2,'jet','aim7f'],forrestalLate:[5,2,2,'jet','aim54a'],
    enterpriseLate:[5,3,1,'jet','aim54a'],nimitzLate:[6,3,1,'jet','aim54a'],kuznetsov:[5,2,2,'jet','r27'],
    colossusMid:[1,1,4],majesticMid:[2,1,3,'jet'],clemenceau:[3,2,2,'jet','aim9b'],
    midwayMid:[4,2,2,'jet','aim7e'],kiev:[2,1,3,'jet','aim9b'],arkRoyalMid:[5,2,2,'jet','aim7e'],
    kittyHawk:[5,3,2,'jet','aim7e'],enterprise65:[5,3,1,'jet','aim7e'],nimitz:[6,3,1,'jet','aim7e'],
    longisland:[1,1,4], casablanca:[1,1,3], taiyo:[1,1,4],
    shoho:[1,1,3], ryuho:[2,1,3], sable:[1,1,4], independence:[2,1,2],
    soryu:[2,2,3], hiryu:[2,2,3], yorktown:[3,2,2], arkroyal:[3,2,3],
    illustrious:[2,2,2], shokaku:[3,2,3], shinano:[3,1,3], essex:[4,[2,3],2],
    casablancaCold:[1,1,3], commencementBay:[2,1,3], colossus:[2,1,3],
    independenceCold:[2,1,2], majestic:[2,2,3], implacable:[3,2,2],
    saipanCold:[2,1,2,'jet'], centaur:[2,2,2,'jet','firestreak'],
    essex27:[3,2,2,'jet','aim9b'], audacious:[3,2,2,'jet','firestreak'],
    midway:[4,[2,3],2,'jet','aim9b'], essex125:[4,[2,3],2,'jet','aim9b'],
    forrestal:[5,3,1,'jet','aim7e']
  };
  const FIGHTER_WEAPONS = {
    aim9l:{kind:'wvr',name:'AIM-9L 响尾蛇',airReach:0},r60:{kind:'wvr',name:'R-60',airReach:0},
    aim7f:{kind:'bvr',name:'AIM-7F 麻雀',airReach:5},aim54a:{kind:'bvr',name:'AIM-54A 不死鸟',airReach:9},
    r27:{kind:'bvr',name:'R-27',airReach:6},
    gun:{kind:'gun',name:'机枪 / 机炮',airReach:0},
    aim9b:{kind:'wvr',name:'AIM-9B 响尾蛇',airReach:0},
    firestreak:{kind:'wvr',name:'火光',airReach:0},
    aim7e:{kind:'bvr',name:'AIM-7E 麻雀',airReach:3}
  };

  function fighterWing(ship) {
    if (typeof ship==='string') ship=fleetDef(ship);
    if (ship?.category!=='carrier' || aswOnly.has(ship.classKey||ship.key)) return null;
    const [size,count,delay,fighterType='piston',weapon='gun']=FIGHTER_WINGS[ship.key]||FIGHTER_WINGS[ship.classKey]||[1,1,3];
    const [escort,escortMax]=Array.isArray(count)?count:[count,count];
    const {kind,name,airReach}=FIGHTER_WEAPONS[weapon];
    return {size,escort,escortMax,delay,fighterType,weapon,kind,weaponName:(ship.classKey||ship.key)==='kiev'?'近距红外导弹':name,airReach,
      rate:0.25,jetRate:kind==='gun'?0.25:0.30,escortRate:kind==='gun'?0.40:0.45};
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
      // 换班登记在最近一次实际战损之后，重放时保留原始击落数和生效时刻。
      for (const event of s.airBattle.relief || []) {
        if (event.key!==key || event.at>tick || event.at<s.at) continue;
        if (left) left=Math.min(wing.size,left+1);
        else ready=Math.max(event.at+2,ready-2);
      }
    }
    if (!left && tick>=ready) left=wing.size;
    const cooldown=left?0:Math.ceil((ready-tick)/2);
    // 同轮的护航编队在双方攻击前就已起飞，不受本轮后结算的巡逻损失影响。
    const escorts=cooldown && cooldown<=wing.delay?0:wing.escort;
    return {...wing,left,cooldown,escorts};
  }

  function fighterBattle(board, prior, history, side, attacker, attack, planes, tick, random=Math.random) {
    const offense=fighterStatus(attacker,side==='host'?'guest':'host',history,tick);
    // 仅在结算出击时抽一次，战报与动画复用这批的实际架数。
    let escorts=offense?.escorts||0;
    if (escorts && offense.escortMax>escorts && random()<0.5) escorts=offense.escortMax;
    const losses=[], stops=[], attempts=[];
    const jetAttack=isJetFlight(attack);
    const attackEcm=aircraftProfile(attacker,attack).ecm;
    const distance=(typeof attack==='string'?SKILLS[attack]:attack)?.standoffDistance||0;
    const sunk=sunkKeys(board,prior);
    const patrol=[];
    for (const ship of board) {
      if (ship.ghost || ship.silenced || sunk.has(ship.key)) continue;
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
      // 区外发射时，短程护航机不能隔着发射距离反击远程巡逻机。
      if (available && offense.airReach>=distance && (!jet || offense.fighterType==='jet')) {
        available--;
        fighter.encounter={key:fighter.key,down:false,pick:-1};
        encounters.push(fighter.encounter);
        const patrolEcm=aircraftProfile(fighter.key,'combatPatrol').ecm;
        if (random()<interceptionRate(offense.fighterType==='jet'&&!jet?0.8:offense.escortRate,offense,patrolEcm)) {
          fighter.encounter.down=true;
          losses.push(fighter.key);
          continue;
        }
      }
      survivors.push(fighter);
    }
    // 全舰队一对一分配，即使拦截失败也不再给该目标分配第二架巡逻机。
    if (planes && survivors.length) {
      const start=Math.min(planes-1,Math.floor(random()*planes));
      for (let i=0;i<Math.min(survivors.length,planes);i++) {
        const index=(start+i)%planes, {key,wing}=survivors[i];
        attempts[index]=key;
        if (survivors[i].encounter) survivors[i].encounter.pick=index;
        if (random()<interceptionRate(jetAttack?wing.jetRate:wing.rate,wing,attackEcm)) stops[index]=key;
      }
    }
    return {escorts,losses,stops,encounters,attempts};
  }

  // 只在防守端调用。先锁定按移动前的格子找舰号，先射后导按移动后的舰体找接触格。
  // 与舰炮共用纵深坐标。敌方第一列占 1 格，后撤和海域间距按格全额扣除。
  function missileRange(weapon,round,setback,mode) {
    if (!weapon?.maxRange) return null;
    const offset=engagementGap(round,mode)+setback;
    const depth=range=>Math.min(SIZE,Math.max(0,range-offset));
    return {independent:depth(Math.min(weapon.maxRange,weapon.guidanceRange??weapon.maxRange)),
      maximum:depth(weapon.maxRange)};
  }

  function missileTargets(weapon, aim, board, prior, beforeMove = board, allowed) {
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
        if (allowed && !allowed(y,x)) continue;
        const distance = (y-r)**2 + (x-c)**2;
        if (!nearest || distance < nearest.distance) nearest = {key:ship.key,r:y,c:x,distance};
      }
      if (nearest) targets.push(nearest);
    }
    return targets.sort((a,b) => a.distance-b.distance || a.r-b.r || a.c-b.c);
  }

  function missileProfile(attack) {
    const sk=typeof attack==='string'?SKILLS[attack]:attack;
    const [path,detection,pathFactor]=flightPaths[sk?.flightPath]||flightPaths.medium;
    const [speed,speedFactor]=speedBands[sk?.speedBand]||speedBands.subsonic;
    const maneuverFactor=sk?.terminalManeuver ? .65 : 1;
    return {path,speed,detection,pathFactor,speedFactor,maneuverFactor,
      terminalFactor:pathFactor*speedFactor*maneuverFactor,airLaunch:!!sk?.airMissile,
      window:sk?.airMissile?Math.min(detection,sk.standoffDistance):detection};
  }
  function needsGuidance(sk) {
    return !!sk?.airMissile && ['command','semiActive'].includes(sk.airGuidance);
  }
  function interceptLimit(key,weapon) {
    if (weapon.aaType==='ciws') return ciwsLimit(fleetDef(key),weapon);
    return weapon===SKILLS.terrier?fleetDef(key)?.terrierLimit||weapon.limit:weapon.limit;
  }
  function ciwsLimit(def,weapon) {
    return SHIP_CLASSES[def?.classKey||def?.key]?.ciwsMounts>=8 ? weapon.limit+1 : weapon.limit;
  }
  function spendIntercept(batch,id,weapon) {
    if (!weapon.limit) return true;
    const used=batch.engaged ||= new Map();
    const n=used.get(id)||0;
    const limit=interceptLimit(id.split('/')[0],weapon);
    if (n>=limit) return false;
    used.set(id,n+1);
    return true;
  }
  // 在防守方坐标系中使用公开的海域中心来向，不读取敌方发射舰位置。
  // 时间为整条航线的比例。按舰体各格到预计交会点的直线距离计算飞行时间。
  function samRoute(r,c,profile,side,origin) {
    if (origin) {
      const dx=origin[1]-c,dy=origin[0]-r,length=Math.max(.01,Math.hypot(dx,dy));
      return {r,c,dx,dy,length,detected:Math.max(0,1-profile.window/length),subLaunch:true};
    }
    const mid=(SIZE-1)/2, dx=mid+(side==='guest'?-SIZE:SIZE)-c, dy=mid-r;
    const scale=profile.airLaunch ? .42 : 1;
    const length=Math.hypot(dx,dy)*scale;
    const seam=side==='guest'?c+.5:SIZE-.5-c;
    const detected=profile.airLaunch?0:Math.max(0,1-seam/Math.abs(dx)-profile.window/length);
    return {r,c,dx:dx*scale,dy:dy*scale,length,detected};
  }
  function nextSamShot(cells,sk,path,ready) {
    const {r,c,dx,dy,length,detected}=path;
    const lateral=Math.min(...cells.map(([y,x])=>Math.abs((y-r)*dx-(x-c)*dy)/length));
    if (lateral>sk.missileReach) return null;
    const earliest=Math.max(ready,detected+.008*lateral);
    const reaction=path.subLaunch?Math.max(.07,.9/length):.07;
    let best=null;
    for (let tick=Math.ceil((earliest+reaction)*200);tick<200;tick++) {
      const arrival=tick/200;
      const y=r+dy*(1-arrival),x=c+dx*(1-arrival);
      for (const cell of cells) {
        const distance=Math.hypot(cell[0]-y,cell[1]-x);
        if (distance>sk.missileReach) continue;
        const launch=arrival-reaction-distance/(length*2.6);
        if (launch<earliest || (best && launch>=best.launch)) continue;
        best={launch,arrival,cell};
      }
      if (best) break;
    }
    return best;
  }
  function missileInRange(ship,weapon,r,c,profile,side='host') {
    if (weapon.aaType==='missile')
      return !!nextSamShot(cellsOfShip(ship),weapon,samRoute(r,c,profile,side),0);
    return profile.window>=(weapon.missileMinimum??0) && cellsOfShip(ship).some(([y,x])=>
      Math.max(Math.abs(y-r),Math.abs(x-c))<=weapon.missileReach);
  }
  // 区域随回合推进，不跟随舰船。prior 只含攻击这一海域的记录。
  function jamZones(prior,round,effect='airJammer') {
    return (prior||[]).filter(s=>{
      if (!SKILLS[s.skill]?.[effect] || s.intercepted || s.selfFire || !Number.isInteger(s.at)) return false;
      const age=round-1-Math.floor(s.at/2);
      return age>=0 && age<SKILLS[s.skill].duration;
    });
  }
  function inJamZone(ship,zones) {
    return !!ship && zones.some(s=>cellsOfShip(ship).some(([r,c])=>
      Math.max(Math.abs(r-s.r),Math.abs(c-s.c))<=SKILLS[s.skill].searchRadius));
  }
  function radiationTarget(board,prior,aim,round) {
    const search={missile:'search',searchRadius:SKILLS.shrike.searchRadius};
    return missileTargets(search,aim,board.filter(ship=>emitting(ship,round) &&
      (fleetDef(ship.key)||ship).skills?.some(radarEquipment)),prior)[0];
  }

  function interceptMissile(board, prior, r, c, attack, batch={}) {
    const zones=jamZones(prior,batch.round);
    const profile=missileProfile(attack), candidates=[];
    const path=samRoute(r,c,profile,batch.side,batch.subOrigin);
    const launches=[], systems=[];
    (batch.salvos ||= []).push(launches);
    const sunk = sunkKeys(board, prior || []);
    const shared=sharedAirDefense(board,batch.round,sunk,prior);
    for (const ship of board) {
      if (ship.ghost || ship.silenced || sunk.has(ship.key)) continue;
      for (const key of (fleetDef(ship.key) || ship).skills || []) {
        const sk = SKILLS[key];
        if (!(sk?.missileInterceptRate > 0) || !weaponReady(ship,key,batch.round,shared)) continue;
        if (sk.aaType!=='missile') {
          if (missileInRange(ship,sk,r,c,profile)) candidates.push({ship,key,sk});
          continue;
        }
        const cells=cellsOfShip(ship);
        const warning=profile.window<sk.missileMinimum ? .5 : 1;
        const jam=radarEquipment(key) && inJamZone(ship,zones);
        const rate=sk.missileInterceptRate*profile.pathFactor*profile.speedFactor*warning*(shared.has(ship.key)&&radarEquipment(key)?.75:1)*(jam?.5:1);
        const next=nextSamShot(cells,sk,path,0);
        if (next) systems.push({id:ship.key+'/'+key,sk,ship,key,rate,cells,next,count:0});
      }
    }
    // 按开火时间处理。只为实际开火的系统记一次额度，已在途的弹保留动画。
    let winner=null;
    while (systems.length) {
      systems.sort((a,b)=>a.next.launch-b.next.launch || a.id.localeCompare(b.id));
      const system=systems.shift();
      const {id,sk,ship,key,rate,next}=system;
      if (winner && next.launch>=winner.arrival) break;
      if (!system.count && !spendIntercept(batch,id,sk)) continue;
      const shot={source:ship.key,weapon:key,...next,r,c};
      launches.push(shot);
      if ((!winner || next.arrival<winner.arrival) && Math.random()<rate) winner=shot;
      const ready=next.launch+.052;
      // 同舰多个发射架错开发射。中远程须等上一发抵达，近程连续发射。
      if (++system.count<sk.interceptBurst) {
        system.next=nextSamShot(system.cells,sk,path,sk.samSequential?next.arrival+.018:ready);
        if (system.next) systems.push(system);
      }
      for (let i=systems.length-1;i>=0;i--) {
        const other=systems[i];
        if (other.ship!==ship || other.next.launch>=ready) continue;
        other.next=nextSamShot(other.cells,other.sk,path,ready);
        if (!other.next) systems.splice(i,1);
      }
    }
    if (winner) {
      winner.direct=true;
      (batch.hits ||= new Set()).add(winner.source+'/'+winner.weapon);
      return winner.weapon;
    }
    const soft=softDefense(board,sunk,r,c,attack);
    for (const entry of [soft.jam,soft.chaff]) {
      if (!entry) continue;
      if (entry===soft.jam && batch.round) entry.ship.jamRound=batch.round;
      if (Math.random()<entry.rate) return entry.key;
    }
    for (const {ship,key,sk} of candidates) {
      const rate=Math.min(1,sk.missileInterceptRate*profile.terminalFactor);
      const id=ship.key+'/'+key;
      if (!spendIntercept(batch,id,sk)) continue;
      const direct=Math.random()<rate;
      if (sk.aaType==='ciws') {
        const distance=([y,x])=>Math.hypot(y-r,x-c);
        const cell=cellsOfShip(ship).sort((a,b)=>distance(a)-distance(b))[0];
        // 仅防守端动画读取，炮火不计入拦截弹数量。
        (launches.tracers ||= []).push({cell,r,c,direct});
      }
      if (direct) {
        (batch.hits ||= new Set()).add(id);
        return key;
      }
    }
    return '';
  }

  function akizukiExposed(ships,prior) {
    return ships.some(s=>s.key==='akizuki' && !s.ghost && !s.silenced) &&
      !sunkKeys(ships,prior).has('akizuki');
  }


  // 只干扰轰炸散布、不能击落飞机的技能不计入防空协同。
  function supportsAANet(ships, sunk) {
    return ships.some(ship=>{
      if (ship.key==='akizuki' || ship.ghost || ship.silenced || sunk?.has(ship.key)) return false;
      const def=fleetDef(ship.key)||ship;
      const skills=ship.skills||def.skills||[];
      return !!fighterWing(def) || skills.some(k=>SKILLS[k]?.aircraftInterceptRate>0 || SKILLS[k]?.interceptRate>0 ||
        ['vtAntiAir','aaNet','dualMainAA','alertWatch','assignedEscort','escortCommand','closeAA','aaRefit',
         'denseAA','sanshikiAA','airPatrol','cabotPatrol','terrier'].includes(k) || (k==='floatingAA' && ship.floatingAA));
    });
  }

  // 各阶段先遍历整批载机，防止第一枚弹提前占用其余载机的防空额度。
  function raidDefense(board,prior,aa,planes,duel,patrol,batch={},blocked=false) {
    const sk=SKILLS[aa.attack], results=Array.from({length:planes},()=>({}));
    function engage(defense,stage) {
      const launch=stage==='launch';
      for (let i=0;i<planes;i++) {
        const result=results[i];
        if (result.stop) continue;
        const fighter=launch && duel?.stops[i];
        const stop=blocked?'cabotPatrol':fighter?'combatPatrol':
          airIntercept(defense,launch && patrol,false,sk.jet,batch,i);
        if (stop) Object.assign(result,{stop,stage,fighter:fighter||undefined});
      }
    }
    engage(aa,'launch');
    if (needsGuidance(sk)) {
      const approach={...sk,standoffDistance:sk.guideDistance};
      const closer=airDefense(board,prior,aa.row,aa.col,approach,null,null,batch.round);
      closer.ecm=aa.ecm;
      closer.aircraftWeapons=closer.aircraftWeapons.filter(w=>!aa.aircraftWeapons.some(a=>a.id===w.id));
      engage(closer,'guidance');
    }
    return results;
  }

  function samCoversAircraft(key,cells,r,c,attack) {
    const sk=SKILLS[key];
    if (sk?.aaType!=='missile') return true;
    const flight=typeof attack==='string'?SKILLS[attack]:attack;
    const reach=sk.airReach-(flight?.standoffDistance||0);
    return cells.some(([y,x])=>Math.hypot(y-r,x-c)<=reach);
  }
  function airDefense(board, prior, r, c, attack, priorGunners, attacker, round) {
    const zones=jamZones(prior,round);
    const sunk = sunkKeys(board, prior || []);
    const shared=sharedAirDefense(board,round,sunk,prior);
    const idx = shipAt(board, r, c);
    const target = idx < 0 ? null : board[idx];
    const aircraftWeapons = [];
    let assigned = false, focused = false, area = false, adjacent = false, dual = false, priorityVT = false, openingVT = false;
    let dualMain = false, alertWatch = false;
    const self = new Set(), allies = new Set();
    for (const ship of board) {
      if (ship.ghost || ship.silenced || sunk.has(ship.key)) continue;
      const def = fleetDef(ship.key) || ship;
      const skills = (def.skills || []).filter(k => weaponReady(ship,k,round,shared) && canReachAircraft(k,attack));
      for (const k of skills) if (SKILLS[k]?.aircraftInterceptRate > 0 && samCoversAircraft(k,cellsOfShip(ship),r,c,attack))
        aircraftWeapons.push({key:k,id:ship.key+'/'+k,shared:shared.has(ship.key)&&radarEquipment(k),
          jammed:SKILLS[k].aaType==='missile' && radarEquipment(k) && inJamZone(ship,zones)});
      if (target && target !== ship) {
        if (skills.includes('dualMainAA') && !priorGunners?.has(ship.key)) dualMain = true;
        if (skills.includes('alertWatch') && !priorGunners?.has(ship.key)) {
          alertWatch ||= cellsOfShip(ship).some(([y,x])=>Math.max(Math.abs(y-r),Math.abs(x-c))<=3);
        }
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
      attack, row:r,col:c,ecm:aircraftProfile(attacker,attack).ecm, aircraftWeapons, vt: liveTarget && allies.has('vtAntiAir'), priorityVT, openingVT, net: net,
      denseNet: self.has('denseAANet') && supportsAANet(board,sunk),
      liveTarget,
      dualMain: liveTarget && dualMain,
      alertWatch: liveTarget && alertWatch,
      sustained: liveTarget && (self.has('sustainedBarrage') || allies.has('sustainedBarrage')),
      sanshiki: liveTarget && self.has('sanshikiAA'),
      assigned: liveTarget && assigned, focused, area: liveTarget && area, escort: liveTarget && allies.has('escortCommand'),
      close: self.has('closeAA'), dense: self.has('denseAA'), improvedDense: !!target?.modernized,
      refitAA:self.has('aaRefit') || (self.has('floatingAA') && !!target?.floatingAA),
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

  function patrolIntercepts(patrol, attack, jet, ecm) {
    return patrol && canReachAircraft(patrolSkill(patrol),attack,jet) &&
      Math.random() < interceptionRate(SKILLS[patrolSkill(patrol)].interceptRate ?? 0.5,
        typeof patrol==='string'?fighterWing(patrol):'gun',ecm);
  }

  // 各类防空武器的对喷气机倍率。新武器可按型号独立设置绝对击落率。
  const JET_AA_FACTOR = { conventional: 0.2, radarGun: 0.6, ciws: 1, missile: 1 };
  function aircraftKillRoll(rate, jet, type = 'conventional', jetRate, ecm, guidance=type) {
    const chance = jet ? (jetRate ?? rate * (JET_AA_FACTOR[type] ?? 1)) : rate;
    return Math.random() < interceptionRate(chance,guidance,ecm);
  }

  function aircraftWeaponHit(weapons, jet, ecm,batch={}) {
    for (const entry of weapons || []) {
      const key=entry.key||entry;
      const w = SKILLS[key];
      if (!spendIntercept(batch,entry.id||key,w)) continue;
      const factor=(entry.shared ? .75 : 1)*(entry.jammed ? .5 : 1);
      if (aircraftKillRoll(w.aircraftInterceptRate*factor, jet, w.aaType ?? 'missile', w.jetInterceptRate==null?undefined:w.jetInterceptRate*factor,ecm,w.guidanceType)) {
        (batch.hits ||= new Set()).add(entry.id||key);
        return key;
      }
    }
    return '';
  }

  function airIntercept(aa, patrol, sanshiki, jet = isJetFlight(aa.attack), batch = aa, planeIndex = 0) {
    if (patrolIntercepts(patrol,aa.attack,jet,aa.ecm)) return patrolSkill(patrol);
    const weapon = aircraftWeaponHit(aa.aircraftWeapons, jet,aa.ecm,batch);
    if (weapon) return weapon;
    if (!canReachAircraft(null,aa.attack)) return '';
    const roll = rate => aircraftKillRoll(rate, jet);
    if (aa.vt) {
      const first = aa.openingVT && !batch.openingVTUsed;
      if (first) batch.openingVTUsed = true;
      if (roll(aa.priorityVT || first ? 0.2 : 0.1)) return 'vt';
    }
    if (aa.dualMain && planeIndex < 2 && roll(0.15)) return 'dualMainAA';
    if (aa.alertWatch && planeIndex===0 && roll(0.25)) return 'alertWatch';
    if (aa.assigned && roll(0.2)) return 'assignedEscort';
    if (aa.escort && roll(aa.focused ? 0.4 : 0.15)) return 'escortCommand';
    if (aa.net && roll(aa.denseNet?0.4:0.2)) return 'aaNet';
    if (aa.close && roll(0.1)) return 'closeAA';
    if (aa.refitAA && roll(0.2)) return 'aaRefit';
    if (aa.dense && roll(aa.improvedDense ? 0.25 : 0.15)) return 'denseAA';
    if (sanshiki && roll(0.2)) return 'sanshiki';
    return '';
  }

  function scoutCoverage(board, prior, zones, round) {
    const fields=jamZones(prior,round);
    const sunk = sunkKeys(board, prior);
    const shared=sharedAirDefense(board,round,sunk,prior);
    const ships = board.filter(s => !s.ghost && !sunk.has(s.key)).map(s => ({
      jammed:inJamZone(s,fields),
      key: s.key, shared:shared.has(s.key), floatingAA:s.floatingAA, modernized:s.modernized, escortTarget: s.escortTarget, skills: s.silenced ? [] : ((fleetDef(s.key) || s).skills || []).filter(k=>weaponReady(s,k,round,shared)), cells: cellsOfShip(s)
    }));
    const targets = zones.map(zone => ships.filter(s => s.cells.some(p =>
      zone.cells.some(q => p[0] === q[0] && p[1] === q[1]))));
    return { ships, targets };
  }

  // 每架只检查自己的侦察区，空海域不触发任何拦截。
  function scoutAirDefense(board, prior, zones, defense, coverage = scoutCoverage(board, prior, zones)) {
    const { ships, targets } = coverage;
    const attack = defense.attack;
    const ecm=aircraftProfile(defense.attacker,attack).ecm;
    const jet = isJetFlight(attack);
    const batch=defense.batch||{};
    const weapons = ships.flatMap(ship => ship.skills.filter(k =>
      SKILLS[k]?.aircraftInterceptRate > 0 && canReachAircraft(k,attack)).map(key=>({key,id:ship.key+'/'+key,cells:ship.cells,shared:ship.shared&&radarEquipment(key),
        jammed:ship.jammed && SKILLS[key].aaType==='missile' && radarEquipment(key)})));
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
      if (patrolIntercepts(defense.patrol,attack,jet,ecm)) {
        defense.onPatrolKill?.();
        return false;
      }
      const inRange=weapons.filter(w=>zone.cells.some(([r,c])=>samCoversAircraft(w.key,w.cells,r,c,attack)));
      if (aircraftWeaponHit(inRange, jet,ecm,batch)) return false;
      if (!canReachAircraft(null,attack)) return true;
      if (defense.sanshiki && covered.some(s => s.skills.includes('sanshikiAA')) && aircraftKillRoll(0.2,jet)) return false;
      if (airIntercept({
        attack,
        net: covered.some(s => s.skills.includes('aaNet')),
        denseNet: covered.some(s=>s.skills.includes('denseAANet')) && supportsAANet(ships),
        assigned: assigned.some(e => covered.some(s => s.key !== e.key && s.key === e.escortTarget)),
        focused: escorts.some(e => covered.some(s => s.key === e.escortTarget)),
        escort: escorts.some(e => covered.some(s => s.key !== e.key)),
        close: covered.some(s => s.skills.includes('closeAA')),
        refitAA: covered.some(s=>s.skills.includes('aaRefit') || (s.floatingAA && s.skills.includes('floatingAA'))),
        dense: covered.some(s => s.skills.includes('denseAA')), improvedDense:covered.some(s=>s.modernized && s.skills.includes('denseAA'))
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

  function scoutZonesFor(r, c, planes, size = 3, sectors = 1) {
    if (!inBounds(r, c)) return [];
    if (size > 3) {
      const start = n => Math.max(0,Math.min(SIZE-size,n-Math.floor((size-1)/2)));
      // 一架雷达机的全部扫描区共用一次防空判定，每艘舰也只报告一次。
      const origins = [[start(r),start(c)]];
      while (origins.length < sectors) {
        const options = [];
        for (let y=0;y<=SIZE-size;y++) for (let x=0;x<=SIZE-size;x++) {
          if (origins.every(([a,b])=>Math.abs(y-a)>=size || Math.abs(x-b)>=size)) options.push([y,x]);
        }
        if (!options.length) break;
        origins.push(options[Math.floor(Math.random()*options.length)]);
      }
      const cells = origins.flatMap(([top,left])=>Array.from({length:size*size},(_,i)=>[top+Math.floor(i/size),left+i%size]));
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
    const src = (pool || FLEET).filter(d=>d.category!=='frigate');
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
    if (ship.beached && ship.key==='yamato') return [];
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
    const escort = board.some(s => s.key === 'indomitable' && !s.ghost && !s.silenced);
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
      const over = mainFleetSunk(board,t=>!t.ghost && totals[t.key]>=hpOf(t));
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
    if (skillKey==='desmoinesGun' && ATTACKER_CONTEXT==='desmoines' && turnCount>=10) dealt=2;
    if (skillKey==='singleTorpedo' && ATTACKER_CONTEXT) dealt=fleetDef(ATTACKER_CONTEXT)?.underwater?.damage ?? dealt;
    if (!Number.isFinite(dealt) || dealt < 0) dealt = base;
    const history = beforeVolley || priorShots;
    const targetClass = ship.silenced ? {...fleetDef(ship.key),skills:[]} : fleetDef(ship.key);
    const thick = targetClass?.skills.some(k => k === 'heavyArmor' || k === 'armorPlate');
    if (volley?.steady && skillKey === 'coloradoGun' && dealt === 2) {
      dealt = SKILLS.coloradoGun.resolve().damage;
      volley.steady = false;
    }
    if (volley) volley.shellRoll = dealt;
    const ignoreBonus = !ship.silenced && ignoresBonus(history, ship.key);
    const pierce = swordfishActive(history, ATTACKER_CONTEXT, skillKey) ||
      (skillKey === 'venetoGun' && Math.random() < (thick ? 0.35 : 0.25));
    if (volley?.unfinished && SKILLS[skillKey]?.gun)
      dealt=Math.floor(dealt/2)+(dealt%2 && Math.random()<0.5 ? 1 : 0);
    const normal = dealt;
    if (volley?.crossfire?.has(ship.key)) dealt += 2;
    if (volley?.rhine && SKILLS[skillKey]?.gun) dealt++;
    if (volley?.unfired && skillKey==='vanguardGun') dealt+=volley.unfired;
    if (volley?.woundedFire && skillKey==='neworleansGun') dealt++;
    if (volley?.honorDamage) dealt+=volley.honorDamage;
    if (ATTACKER_CONTEXT==='mogador' && !volley?.disableDesign && targetClass?.category==='cruiser') dealt++;
    if (targetClass?.skills.includes('missileExplosion') && SKILLS[skillKey]?.missile) dealt+=2;
    if (volley?.friendlyFire && dealt>0 && targetClass?.skills.includes('backstab') && Math.random()<0.5) dealt++;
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
      const queen=targetDef?.skills.includes('northernQueen');
      if (targetDef?.skills.includes('turtleback') && SKILLS[skillKey].gunTier <= (queen?4:2) &&
          (queen || gunInReach(volley?.side || 'host', c, 7)) && Math.random() < 0.5) {
        dealt = Math.max(0, dealt - 1);
      }
      if (targetDef && targetDef.skills.indexOf('armorPlate') >= 0) dealt = Math.max(0, dealt - 1);
      if (targetDef && targetDef.skills.indexOf('heavyArmor') >= 0) {
        const chance = targetDef.classKey === 'zara' ? (SKILLS[skillKey].damageMax <= 1 ? 0.75 : 0.25) :
          targetDef.classKey === 'iowa' ? 0.35 : 0.5;
        if (Math.random() < chance) dealt = Math.max(0, dealt - 1);
      }
    }
    if (volley?.firstHitAP && SKILLS[skillKey]?.gun && !ship.ghost && prior < maxHp) {
      dealt = Math.min(beforeArmor, dealt + 1);
      volley.firstHitAP = false;
    }
    const aerialBomb = SKILLS[skillKey]?.carrierBomb || SKILLS[skillKey]?.landBased || ['pearlHarbor','doolittleRaid','lexingtonFire'].includes(skillKey);
    // 每枚重弹只抵消一次减伤，未触发装甲时不增加伤害。
    let ignoreArmor = SKILLS[skillKey]?.ignoreArmor || 0;
    const torpedoHit=SKILLS[skillKey]?.torpedo || SKILLS[skillKey]?.torpedoBomber || skillKey==='precise';
    if (!pierce && dealt>0 && targetClass?.skills.includes('northernQueen') &&
        (aerialBomb || SKILLS[skillKey]?.air || SKILLS[skillKey]?.torpedoBomber) && Math.random()<0.5) dealt--;
    if (!pierce && dealt>0 && targetClass?.skills.includes('fearlessTorpedo') &&
        (torpedoHit || SKILLS[skillKey]?.carrierBomb || skillKey==='pearlHarbor')) {
      dealt=Math.max(0,dealt-(torpedoHit?1:0)-Math.floor(Math.random()*2));
    }
    if (!pierce && aerialBomb && dealt > 0 && (targetClass?.skills.includes('reinforcedDeck') ||
        (targetClass?.skills.includes('armoredDeck') && Math.random() < 0.5))) {
      if (ignoreArmor > 0) ignoreArmor--;
      else dealt--;
    }
    const bombSkills = ['taranto', 'illustriousBomb', 'illustriousTorpedoBomber', 'pearlHarbor', 'yorktownBomb', 'essexBomb', 'essexTorpedoBomber', 'escortBomb', 'longislandBomb', 'independenceBomb', 'doolittleRaid'];
    if (skillKey && (bombSkills.includes(skillKey) || (SKILLS[skillKey]?.carrierBomb && fleetDef(ship.key)?.classKey === 'independenceCold'))) {
      const targetDef = targetClass;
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
        const tDef = targetClass;
        if (tDef && tDef.skills.indexOf('subVulnerable') >= 0) dealt += 2;
        if (dealt>0 && tDef?.category==='carrier' && akizukiExposed(ships,priorShots) && Math.random()<0.5) dealt++;
      }
    }

    // 舰体脆弱（苍龙级）：任何来源的伤害都有 50% 概率 +1
    if (ship.key) {
      const weakDef = targetClass;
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
    if (targetClass?.skills.includes('pearlSurvivor') && (dealt>normal || SKILLS[skillKey]?.landBased))
      dealt=Math.max(0,dealt-1);
    if (targetClass?.skills.includes('damageControl') && prior === 0 && dealt >= maxHp &&
        !(priorShots || []).some(s => s.ship === ship.key && s.hit && s.dmg > 0)) dealt = maxHp - 1;
    dmg[ship.key] = prior + dealt;
    const damage = dmg[ship.key];
    const sunk = damage >= maxHp;

    const allSunk = mainFleetSunk(ships,s=>s.beached || (!s.ghost && (dmg[s.key]||0)>=hpOf(s)));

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
  // 棋盘存档可能只有舰船 key。非主力舰仍参与布阵、受击和沉没结算。
  function countsForVictory(ship) {
    const category=ship.category || fleetDef(ship.key)?.category;
    return category!=='submarine' && category!=='frigate';
  }

  function mainFleetSunk(ships,isSunk) {
    const main=(ships||[]).filter(countsForVictory);
    return main.length>0 && main.every(isSunk);
  }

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
      if (s.key==='yamato' && s.beached) data.beached=true;
      if (Number.isInteger(s.lastMovedAt)) data.lastMovedAt = s.lastMovedAt;
      if (s.key==='neworleans' && s.bowRetreated) data.bowRetreated=true;
      if (s.revived) data.revived=true;
      if (s.wakes) data.wakes=s.wakes;
      if (s.lastSpeed) data.lastSpeed=s.lastSpeed;
      if (Number.isInteger(s.joinedAt)) data.joinedAt = s.joinedAt;
      if (Number.isInteger(s.smokeUntil)) data.smokeUntil = s.smokeUntil;
      if (Number.isInteger(s.escapeUntil)) data.escapeUntil = s.escapeUntil;
      if (s.salvoGuide) data.salvoGuide = {...s.salvoGuide};
      if (s.radarStart) data.radarStart=s.radarStart;
      if (s.radarLast) data.radarLast=s.radarLast;
      if (s.radarSuppressedUntil) data.radarSuppressedUntil=s.radarSuppressedUntil;
      if (s.samReady) data.samReady={...s.samReady};
      if (s.interceptUse) data.interceptUse={...s.interceptUse};
      // 仅随防守端私有棋盘保存，不放进广播的舰队配置或战报。
      if (s.inbound?.length) data.inbound=s.inbound.map(t=>({...t}));
      if (s.escortTarget) {
        data.escortTarget = s.escortTarget;
        data.previousEscort=s.previousEscort;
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
      if (Array.isArray(data[i].inbound)) out[i].inbound=data[i].inbound.filter(t=>
        t && Number.isFinite(t.r) && Number.isFinite(t.c) && Number.isFinite(t.left) &&
        Number.isInteger(t.tick) && Number.isInteger(t.warn) && typeof t.attacker==='string' &&
        ['active','passive','wire','wake','combined'].includes(t.mode)).map(t=>({...t}));
      if (Number.isInteger(data[i].radarStart)) out[i].radarStart=data[i].radarStart;
      if (Number.isInteger(data[i].radarLast)) out[i].radarLast=data[i].radarLast;
      if (Number.isInteger(data[i].radarSuppressedUntil)) out[i].radarSuppressedUntil=data[i].radarSuppressedUntil;
      for(const key of def.skills) if(SKILLS[key]?.aaType==='missile' && Number.isInteger(data[i].samReady?.[key]))
        (out[i].samReady ||= {})[key]=data[i].samReady[key];
      for(const key of def.skills) {
        const use=data[i].interceptUse?.[key];
        if (SKILLS[key]?.limit && Number.isInteger(use?.round) && Number.isInteger(use.count) && use.count>0)
          (out[i].interceptUse ||= {})[key]={round:use.round,count:use.count,hit:!!use.hit};
      }
      if (def.key==='neworleans' && data[i].bowRetreated===true) out[i].bowRetreated=true;
      if (data[i].revived===true) out[i].revived=true;
      if (def.key==='yamato' && data[i].beached===true) out[i].ghost=out[i].beached=true;
      if (Array.isArray(data[i].wakes)) out[i].wakes=data[i].wakes.filter(w=>w && inBounds(w.r,w.c) && Number.isFinite(w.until));
      if (data[i].lastSpeed) out[i].lastSpeed=Number(data[i].lastSpeed)||0;
      if (Number.isInteger(data[i].smokeUntil)) out[i].smokeUntil = data[i].smokeUntil;
      if (Number.isInteger(data[i].escapeUntil)) out[i].escapeUntil = data[i].escapeUntil;
      const guide = data[i].salvoGuide;
      if (Number.isInteger(guide?.until) && fleetDef(guide.source)?.skills.includes('salvoGuide'))
        out[i].salvoGuide = {...guide};
      if (Number.isInteger(data[i].joinedAt)) out[i].joinedAt = data[i].joinedAt;
      if ((def.skills.includes('escortCommand') || def.skills.includes('assignedEscort') || def.skills.includes('escortSonar')) && typeof data[i].escortTarget === 'string') {
        out[i].previousEscort=data[i].previousEscort;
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
    get SIZE() { return SIZE; },
    boardSize, setBoardEra,
    FLEET: FLEET,
    NATIONS: NATIONS,
    GUN_TIER_RANGE, GUN_MAX_TIER, engagementGap, INITIAL_GAP, CLOSING_ROUND, closingRound, torpedoBonus, surfaceTorpedoRange, torpedoProfile,
    GUN_FORWARD_TIER_BONUS: GUN_FORWARD_TIER_BONUS,
    GUN_FORWARD_DEPTH: GUN_FORWARD_DEPTH,
    gunSeamDepth: gunSeamDepth,
    gunInReach: gunInReach,
    gunTier: gunTier,
    gunEffectiveTier: gunEffectiveTier,
    gunSetback,
    gunRange: gunRange,
    SHIP_CLASSES: SHIP_CLASSES,
    JET_AA_FACTOR, SHIP_ROLES, ROLE_GROUPS, SHIP_TRAITS, SHIP_CAPABILITIES, skillKeysForMode, shipTagsForMode, matchesShipTags,
    countsForVictory, mainFleetSunk,
    rogueBasePool, rogueNamedPool, reinforceCategories, inShipPool,
    SHIP_CATEGORIES: SHIP_CATEGORIES,
    SHIPS: SHIPS,
    DRAFT_SIZE: DRAFT_SIZE,
    ROGUE: ROGUE, rogueDraftRounds, rogueShipStage,
    rogueStartPool: rogueStartPool,
    drawRogueStartFleet: drawRogueStartFleet,
    rollGachaRarity: rollGachaRarity,
    pickGachaRarity: pickGachaRarity,
    gachaHonoredChance: gachaHonoredChance,
    rogueShipRange,
    rogueCardRule, rogueCardAvailable, rogueCardPlayable, rogueOffers, rogueOptions, validRogueShip,
    drawRogueUpgrade: drawRogueUpgrade,
    drawRogueReinforce: drawRogueReinforce,
    drawFleet: drawFleet,
    fixedFleet: fixedFleet,
    get LETTERS() { return LETTERS; },
    SKILLS: SKILLS,
    MISSILE_ART,
    fleetDef: fleetDef,
    baseFleetDef: baseFleetDef,
    skillDef: skillDef,
    radarMultiplier, pickRadarCells,
    airDefense, airIntercept, airInterference, canReachAircraft, interceptMissile, missileTargets, missileRange,
    jamZones, inJamZone, radiationTarget,
    missileProfile, missileInRange, needsGuidance, raidDefense, ciwsLimit,
    radarEquipment, emitting, radarSupport, radarSuppressed, weaponReady, softDefense, ewFactors, radarNetworks, linkDevice, LINK_LEVELS, LINK_COOLDOWN, salvoLimit, heloProfile,
    carrierAirGroup, aircraftArt, aircraftProfile, interceptionRate,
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
      return (key === 'sable' || key === 'desmoines') && (Number(turnCount) || 0) < 10;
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














