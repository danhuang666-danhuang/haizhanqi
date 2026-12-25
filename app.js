/* =============================================================
 * app.js —— 海战棋的界面与对局流程
 *
 * 三个屏幕：首页 → 布阵 → 对战。
 * 联机模型：双方各自保存舰队，房主是回合裁判，只广播
 * { phase, turn, shots[] } 快照；舰位从不发给对手。
 * ============================================================= */
(function () {
  'use strict';

  const B = window.SeaBoard;
  const N = window.SeaNet;

  const BROKERS = [
    { id: 'emqx', name: 'EMQX · broker.emqx.io', short: 'EMQX', url: 'wss://broker.emqx.io:8084/mqtt' },
    { id: 'hivemq', name: 'HiveMQ · broker.hivemq.com', short: 'HiveMQ', url: 'wss://broker.hivemq.com:8884/mqtt' },
    { id: 'mosquitto', name: 'Mosquitto · test.mosquitto.org', short: 'Mosquitto', url: 'wss://test.mosquitto.org:8081/mqtt' },
  ];

  const LS = {
    selfId: 'hz.selfId',
    name: 'hz.name',
    broker: 'hz.broker',
    board: 'hz.board.',
    game: 'hz.game.',
    fleet: 'hz.fleet.',
  };

  const $ = function (sel, root) { return (root || document).querySelector(sel); };
  const $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  // 对战模式取值：casual 休闲 / battle 对战（技能测试）/ rogue 肉鸽对战（临时，用来单独测流程）
  const BATTLE_MODES = ['casual', 'battle', 'rogue'];
  const battleEra = value => value === 'cold' ? 'cold' : 'ww2';
  const DEFAULT_CODEX_MODE = 'battle';

  /* ---------------- 状态 ---------------- */

  function blankGame(epoch) {
    return {
      phase: 'lobby', epoch: epoch || 1, turn: 'host', seq: 0, shots: [], winner: null,
    drafting: false,
      hostReady: false, guestReady: false, hostId: '', guestId: '', ts: 0,
      actions: { host: { recon: false, skill: false }, guest: { recon: false, skill: false } },
      cooldowns: { host: [], guest: [] },
      skillCooldowns: { host: {}, guest: {} },
      dive: { host: null, guest: null },
      diveUses: { host: [], guest: [] },
      guard: { host: null, guest: null },
      guardUses: { host: [], guest: [] },
      exposed: { host: [], guest: [] },
    radarWarning: { host: null, guest: null },
    depthCharges: { host: [], guest: [] },
      stun: { host: false, guest: false },
      refused: { host: false, guest: false },
      refusedHealed: { host: false, guest: false },
      subs: { host: null, guest: null },
    subSunk: { host: false, guest: false },
    cabotPatrol: { host: 0, guest: 0 },
    raiders: { host: null, guest: null },
    buoys: { host: [], guest: [] },
    staleRecon: { host: [], guest: [] },
      airPatrolUses: { host: 0, guest: 0 },
      ghost: { host: null, guest: null },
    ghostUsed: { host: false, guest: false },
      fightMary: { host: false, guest: false },
      fakeSunk: { host: [], guest: [] },
      tiger: { host: null, guest: null },
      tigerUses: { host: 0, guest: 0 },
      decoyUses: { host: 0, guest: 0 },
      burns: { host: [], guest: [] },
      luckyShip: { host: 0, guest: 0 },
      luckyUses: { host: 0, guest: 0 },
      lastCrane: { host: null, guest: null },
      lastCraneUses: { host: 0, guest: 0 },
      scoutBonus: { host: {}, guest: {} },
      attackBonus: { host: {}, guest: {} },
      sinkPassives: { host: {}, guest: {} },
      shipStun: { host: {}, guest: {} },
      sanshiki: { host: false, guest: false },
      bombardUses: { host: 0, guest: 0 },
      disabled: { host: {}, guest: {} },
      finalDeclarationUsed: { host: false, guest: false },
      turnCount: 0,
      // 行动点：开局各 6；apGrant = 已经把“每回合 +1”发放到第几个自己的回合（由 turnCount 推导）
      ap: { host: 6, guest: 6 },
      apGrant: { host: 0, guest: 0 },
      // 技能点：每个自己的回合补满；使用技能消耗 1 点（好斗玛丽等特殊技能不消耗）
      sp: { host: 1, guest: 1 },
      spGrant: { host: 0, guest: 0 },
      // 对战模式：'casual' 休闲（只有潜艇能移动）/ 'battle' 对战（全舰可移动）
      battleMode: 'battle', battleEra: 'ww2',
      // 侦察机「持续侦察区」：{ host: [{r,c,cells,at}] ... }；at = 释放时的 turnCount
      scoutZones: { host: [], guest: [] },
      // 被活跃侦察区抓到的舰船（对该区主人可见）；until = 失效的 turnCount
      scoutSpotted: { host: [], guest: [] },
      // 肉鸽对战：手牌 / 已发过的抽卡回合 / 当前待选的抽卡
      rogue: blankRogue(),
    };
  }

  /** 肉鸽对战的跨端共享状态（手牌、抽卡进度）。只在模式 rogue 下使用。 */
  function blankRogue() {
    return {
      effects: { host: { used: {} }, guest: { used: {} } },
      cardSeq: 0,
      hand: { host: [], guest: [] },       // [{ id, type }]
      drafted: { host: [], guest: [] },     // 已经发过抽卡的「自己的回合数」
      draft: { host: null, guest: null },   // { ownTurn, options:[type...], picks } 待选
    };
  }

  function cleanRogueCards(list) {
    const out = [];
    (Array.isArray(list) ? list : []).forEach(function (c) {
      if (!c || typeof c.type !== 'string') return;
      if (!(B.ROGUE && B.ROGUE.cards && B.ROGUE.cards[c.type])) return;
      const id = c.id != null ? String(c.id) : '';
      if (!id || out.some(function (x) { return x.id === id; })) return;
      out.push({ id: id, type: c.type });
    });
    return out;
  }

  function cleanRogueDraft(d) {
    if (!d || !Array.isArray(d.options)) return null;
    const options = d.options.filter(function (t) {
      return typeof t === 'string' && B.ROGUE && B.ROGUE.cards && B.ROGUE.cards[t];
    });
    if (!options.length) return null;
    return {
      ownTurn: Math.max(0, Number(d.ownTurn) || 0),
      options: options,
      picks: Math.max(1, Math.min(options.length, Number(d.picks) || 1)),
    };
  }

  /** 清洗肉鸽共享状态（老快照没有 rogue 字段时自动补成空状态）。 */
  function cleanRogue(r) {
    const src = r && typeof r === 'object' ? r : {};
    const drafted = { host: [], guest: [] };
    ['host', 'guest'].forEach(function (side) {
      const list = Array.isArray(src.drafted && src.drafted[side]) ? src.drafted[side] : [];
      list.forEach(function (n) {
        n = Number(n);
        if (Number.isFinite(n) && n > 0 && drafted[side].indexOf(n) < 0) drafted[side].push(n);
      });
    });
    return {
      effects: { host: cleanCardEffects(src.effects?.host), guest: cleanCardEffects(src.effects?.guest) },
      cardSeq: Math.max(0, Number(src.cardSeq) || 0),
      hand: {
        host: cleanRogueCards(src.hand && src.hand.host),
        guest: cleanRogueCards(src.hand && src.hand.guest),
      },
      drafted: drafted,
      draft: {
        host: cleanRogueDraft(src.draft && src.draft.host),
        guest: cleanRogueDraft(src.draft && src.draft.guest),
      },
    };
  }

  /** 取（必要时补齐）对局里的肉鸽状态。 */
  function ensureRogueState(g) {
    const gg = g || S.game;
    if (!gg) return blankRogue();
    const cur = gg.rogue;
    // 只在缺失/字段不全时才重建，避免每次调用都换新对象、让调用方拿着旧引用改丢数据
    if (!cur || !cur.effects || typeof cur !== 'object' || !cur.hand || !cur.hand.host || !cur.hand.guest ||
      !cur.drafted || !cur.draft || !Array.isArray(cur.drafted.host) || !Array.isArray(cur.drafted.guest)) {
      gg.rogue = cleanRogue(cur);
    }
    return gg.rogue;
  }

  const S = {
    screen: 'home',
    mode: null,          // null | solo | online
    role: null,          // host | guest
    // 对战模式：'casual' = 休闲模式（旧玩法，只有潜艇能移动）；'battle' = 对战模式（全舰可移动 + 行动点）
    battleMode: 'battle', battleEra: 'ww2',
    gachaPending: false,
    code: '',
    brokerId: 'emqx',
    selfId: '',
    name: '',
    net: null,
    status: 'idle',
    joined: false,
    hostPresence: null,
    guestPresence: null,
    joinTimer: 0,
    game: blankGame(),
    board: null,
    fleet: [],
    enemyFleet: [],
    fleetEpoch: 0,
    aiBoard: null,
    aiQueue: [],
    aiTimer: 0,
    stateTimer: 0,
    selKey: 'carrier',
    dir: 'h',
    hover: null,
    ready: false,
    lobbyReady: false,
    drafted: false,
    guestLobbyReadyAck: false,
    armedSkill: null,
    armedSkillId: '',
    skillBranch: '',
    torpedoEntryRow: null,
    activeShip: null,
    codexMode: DEFAULT_CODEX_MODE,
    codexEra: 'ww2',
    codexTag: '',
    codexCategory: 'submarine',
    codexDepth: 3, // 左栏展开层数，0 表示全部折叠，独立于右侧详情
    codexTier: 3,
    codexClass: 'gato',
    codexShip: '',
    pending: null,
    actionPending: false,
    lastShot: null,
    log: [],
    loggedSeq: 0,
    results: {},
    overShown: false,
    toastTimer: 0,
    stunTimer: 0,
    lastHealTurn: -1,
    lastHealKey: '',
    autoRadar: { host: [], guest: [] },
    autoRadarSent: { host: false, guest: false },
    autoRadarFired: { host: {}, guest: {} },
    autoRadarEpoch: -1,
    rejections: [],
    subs: { host: null, guest: null },
    subSunk: { host: false, guest: false },
    cabotPatrol: { host: 0, guest: 0 },
    raiders: { host: null, guest: null },
    buoys: { host: [], guest: [] },
    staleRecon: { host: [], guest: [] },
    pingTimer: 0,
    subMoveMode: false,
    subMoveKey: '',
    shipMoveMode: false,
    shipMoveKey: '',
    diveMovePending: false,
    torpedoMovePending: false,
    depthMode: false,
    depthShip: '',
    depthSkill: '',
    columbiaMoveMode: false,
    subsPlaced: false,
    redeployShip: '',
    // 肉鸽卡牌（本机 UI 状态，不进共享快照）
    rogueCardArmed: '',      // 已点击选中的卡牌 id（抽出一半并高亮，等待点地图使用）
    rogueDraftSel: [],       // 多选抽卡时已勾选的选项下标
    rogueDraftKey: '',       // 当前已渲染的抽卡（变化时重建弹窗）
    rogueDraftSending: false,// 客机已上报选择，等待房主快照
    rogueDir: 'h',           // 增援卡放置朝向
    rogueDrawn: null,        // 增援卡抽到的舰船（等待放置）
    rogueDrawnCardId: '',
    rogueDrawCache: {},      // cardId -> 已抽到的增援舰船（防止来回点同一张卡重抽）
  };

  function surfaceFleet(fleet) {
    return (fleet || S.fleet || []).filter(function (d) { return d.category !== 'submarine'; });
  }

  function subShip(fleet) {
    return (fleet || S.fleet || []).find(function (d) { return d.category === 'submarine'; }) || null;
  }

  // 保留旧存档的首艇字段，其余艇和沉没记录按阵营分开，所有操作按实例 key 寻址。
  function subList(side, state = S.subs) {
    const first = state?.[side];
    return first ? [first, ...(Array.isArray(state.extra?.[side]) ? state.extra[side] : [])] : [];
  }

  function subByKey(side, key) {
    return subList(side).find(sub => sub.key === key) || null;
  }

  function ownSubLabel(key) {
    const fleet = S.fleet.filter(d => d.category === 'submarine');
    const i = fleet.findIndex(d => d.key === key);
    return fleet.length > 1 && i >= 0 ? '潜艇 ' + (i+1) : '潜艇';
  }

  function selectedSub() {
    const side = mySide();
    return subByKey(side, S.subMoveMode ? S.subMoveKey : S.armedSkill) ||
      subByKey(side, S.activeShip) || S.subs[side];
  }

  function subAt(side, r, c) {
    return subList(side).find(sub => subShapeCells(sub).some(([y,x]) => r === y && c === x));
  }

  function subLost(side, key) {
    if (S.game?.subSunk?.[side] || S.subs?.lost?.[side]?.includes(key) ||
        S.game?.subs?.lost?.[side]?.includes(key)) return true;
    // 单机部署完成后，单位牌和操作判定以同一份在场潜艇列表为准。
    return S.mode === 'solo' && S.subsPlaced && !subByKey(side,key);
  }

  function setSubList(state, side, boats) {
    state[side] = boats[0] || null;
    if (boats.length > 1 || state.extra) (state.extra ||= {})[side] = boats.slice(1);
  }

  function putSub(side, sub) {
    const boats = subList(side);
    const index = boats.findIndex(b => b.key === sub.key);
    if (index < 0) boats.push(sub);
    else boats[index] = sub;
    setSubList(S.subs, side, boats);
    S.game.subs = S.subs;
    (S.game.subSunk ||= { host:false, guest:false })[side] = false;
    return sub;
  }

  function removeSub(side, key, sunk = true) {
    const sub = subByKey(side,key);
    const boats = subList(side).filter(b => b.key !== key);
    setSubList(S.subs, side, boats);
    if (sunk) {
      const lost = ((S.subs.lost ||= {})[side] ||= []);
      if (!lost.includes(key)) {
        lost.push(key);
        if (sub) ((S.subs.wrecks ||= {})[side] ||= []).push(subWreck(sub));
      }
    }
    S.game.subs = S.subs;
    (S.game.subSunk ||= { host:false, guest:false })[side] = sunk && !boats.length;
  }

  let gachaTimers = [];
  let gachaActive = false;

  /* ---------------- 小工具 ---------------- */

  function randomHex(bytes) {
    const a = new Uint8Array(bytes);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(a);
    else for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256);
    let s = '';
    for (let i = 0; i < a.length; i++) s += ('0' + a[i].toString(16)).slice(-2);
    return s;
  }

  function ensureSelfId() {
    // 用 sessionStorage：同一个浏览器开两个标签页（房主 + 客人）时 id 不会撞。
    // 刷新仍保留本标签页 id；新标签页会得到新 id，房主按“新对手”处理。
    let store = null;
    try {
      sessionStorage.setItem('hz.__probe', '1');
      sessionStorage.removeItem('hz.__probe');
      store = sessionStorage;
    } catch (e) {
      store = null;
    }
    let id = '';
    try {
      id = store ? (store.getItem(LS.selfId) || '') : (localStorage.getItem(LS.selfId) || '');
    } catch (e) { /* ignore */ }
    if (!/^[0-9a-f]{16}$/.test(id)) {
      id = randomHex(8);
      try {
        if (store) store.setItem(LS.selfId, id);
        else localStorage.setItem(LS.selfId, id);
      } catch (e) { /* ignore */ }
    }
    return id;
  }

  function loadName() {
    try { return localStorage.getItem(LS.name) || ''; } catch (e) { return ''; }
  }

  function saveName(name) {
    try { localStorage.setItem(LS.name, name); } catch (e) { /* ignore */ }
  }

  function loadBrokerId() {
    let id = '';
    try { id = localStorage.getItem(LS.broker) || ''; } catch (e) { /* ignore */ }
    return brokerById(id).id;
  }

  function saveBrokerId(id) {
    try { localStorage.setItem(LS.broker, id); } catch (e) { /* ignore */ }
  }

  function brokerById(id) {
    for (let i = 0; i < BROKERS.length; i++) if (BROKERS[i].id === id) return BROKERS[i];
    return BROKERS[0];
  }

  function broker() { return brokerById(S.brokerId); }

  function mySide() {
    if (S.mode === 'solo') return 'host';
    return S.role === 'guest' ? 'guest' : 'host';
  }

  function otherSide() {
    return mySide() === 'host' ? 'guest' : 'host';
  }

  const OFFENSIVE_NAME_RE = /(狗|傻|笨|蠢|猪|屎|粪|垃圾|废物|白痴|智障|脑残|弱智|神经病|混蛋|王八|畜生|杂种|婊|贱|去死|死妈|你妈|妈的|傻逼|煞笔|沙比|尼玛|爷|爺|爸|父|爹|妈|媽|奶|姥|祖|stupid|idiot|dumb|fool|moron|retard|bitch|fuck|shit|asshole|bastard)/i;

  function cleanName(raw) {
    return String(raw == null ? '' : raw).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 12) || '指挥官';
  }

  function displayName(raw) {
    const full = String(raw == null ? '' : raw).replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (OFFENSIVE_NAME_RE.test(full)) return '苟';
    return cleanName(raw);
  }

  function setUrl(params) {
    try {
      const url = new URL(location.href);
      url.search = '';
      if (params) {
        Object.keys(params).forEach(function (k) {
          if (params[k] != null && params[k] !== '') url.searchParams.set(k, params[k]);
        });
      }
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    } catch (e) { /* file:// 下个别浏览器不允许，忽略 */ }
  }

  function inviteLink() {
    if (location.protocol !== 'http:' && location.protocol !== 'https:') return '';
    return location.origin + location.pathname + '?room=' + S.code + '&broker=' + S.brokerId;
  }

  function setPing(ms) {
    const badge = $('#pingBadge');
    const val = $('#pingValue');
    if (!badge || !val) return;
    if (!Number.isFinite(ms) || ms < 0) {
      val.textContent = '--';
      badge.classList.remove('is-bad', 'is-mid');
      return;
    }
    val.textContent = String(Math.round(ms));
    badge.classList.toggle('is-bad', ms > 220);
    badge.classList.toggle('is-mid', ms > 100 && ms <= 220);
  }

  function stopPingMonitor() {
    if (S.pingTimer) clearInterval(S.pingTimer);
    S.pingTimer = 0;
  }

  function sendPing() {
    if (S.mode !== 'online' || !S.net || !targetId()) return;
    S.net.publishShot(targetId(), { action: 'ping', t: Date.now(), by: mySide() });
  }

  function startPingMonitor() {
    stopPingMonitor();
    const badge = $('#pingBadge');
    if (!badge) return;
    if (S.mode !== 'online' || S.screen !== 'battle') {
      badge.hidden = true;
      return;
    }
    badge.hidden = false;
    setPing(NaN);
    sendPing();
    S.pingTimer = setInterval(sendPing, 2000);
  }

  // 首页每次进入独立抽取一幕。每幕使用同名的循环视频和首帧，布局按镜头选取。
  const HOME_SCENES = [
    { id: 'yamato', title: '大和号 · 破浪', layout: 'broadside' },
    { id: 'iowa', title: '衣阿华号 · 齐射', layout: 'bow' },
    { id: 'enterprise', title: '企业号 · 远航', layout: 'bow' },
    { id: 'midway', title: '中途岛 · 俯冲赤城', layout: 'bow' },
    { id: 'ford', title: '福特级 · 双机掠海', layout: 'bow' },
    { id: 'type055', title: '055 型南昌舰 · 冷发射', layout: 'bow' },
  ];

  function syncHomeVideo() {
    const video = $('#harborFilm video');
    if (!video || video.dataset.manual) return;
    if (document.hidden || window.HarborBoot?.waiting) video.pause();
    else if (video.paused) {
      video.muted = true;
      video.play().catch(() => {
        if (video.isConnected && video.paused && !document.hidden && !video.error) {
          $('#btnPlayHarbor').hidden = false;
        }
      });
    }
  }

  function resumeHarbor() {
    const video = $('#harborFilm video');
    if (video?.paused && !video.error) syncHomeVideo();
  }

  // 手动切换时看完一轮再重新抽取，换片不触发返回首页的整屏加载。
  let remainingScenes = [];
  let upcomingScene, posterTimer;
  function planNextScene(id) {
    if (!remainingScenes.length) remainingScenes = HOME_SCENES.slice();
    const choices = remainingScenes.filter(item => item.id !== id);
    upcomingScene = choices[Math.floor(Math.random() * choices.length)];
    clearTimeout(posterTimer);
    if (!upcomingScene || navigator.connection?.saveData || !window.HarborBoot?.posterUrl) return;
    // 留出首曲和当前视频的带宽，只预取下一张封面，不拉取下一段视频。
    posterTimer = setTimeout(() => {
      if (document.hidden || document.body.dataset.menu !== 'home') return;
      const cover = new Image();
      cover.fetchPriority = 'low';
      cover.src = window.HarborBoot.posterUrl(upcomingScene.id);
    }, 650);
  }
  function switchHomeAnimation() {
    if (document.body.dataset.menu !== 'home' || window.HarborBoot?.waiting) return;
    const scene = $('#harborScene');
    const next = upcomingScene;
    if (!next) return;
    remainingScenes.splice(remainingScenes.indexOf(next), 1);
    showHomeScene(scene, next);
  }

  function showHomeScene(scene, next) {
    const film = $('#harborFilm');
    const previous = next && film.dataset.poster;
    if (film.querySelector('video')) stopHomeScene();
    const first = window.HarborBoot?.waiting && HOME_SCENES.find(s => s.id === window.HarborBoot.firstScene);
    const { id, title, layout } = next || first || HOME_SCENES[Math.floor(Math.random() * HOME_SCENES.length)];
    const revision = window.HarborBoot?.loopRevision?.(id);
    if (!next) remainingScenes = HOME_SCENES.filter(item => item.id !== id);
    planNextScene(id);
    const base = 'assets/icons/harbor/loops/' + id;
    const version = revision ? '?v=' + revision : '';
    document.body.dataset.homeLayout = layout;
    scene.dataset.ship = id;
    $('#harborName').textContent = title;
    film.dataset.poster = window.HarborBoot?.posterUrl?.(id) || base + '.webp';
    const cover = 'url("' + film.dataset.poster + '")';
    film.style.backgroundImage = previous ? cover + ', url("' + previous + '")' : cover;
    const manual = !next && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const mobile = window.matchMedia('(pointer: coarse), (max-width: 920px)').matches;
    const playButton = $('#btnPlayHarbor');
    playButton.hidden = !manual;

    const video = document.createElement('video');
    video.defaultMuted = true;
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.setAttribute('webkit-playsinline', '');
    video.setAttribute('x5-playsinline', '');
    video.poster = film.dataset.poster;
    video.disablePictureInPicture = true;
    // 加载页只缓冲本次抽到的视频，退出加载页时从头播放。
    video.preload = manual ? 'none' : 'auto';
    if (manual) video.dataset.manual = '1';
    video.onplaying = () => {
      if (!video.isConnected) return;
      film.style.backgroundImage = cover;
      playButton.hidden = true;
      video.classList.add('playing');
    };
    video.onpause = () => {
      if (video.isConnected && video.paused && !document.hidden && !window.HarborBoot?.waiting) {
        playButton.hidden = false;
      }
    };
    const full = base + '.mp4' + version;
    const compact = 'assets/icons/harbor/loops/mobile/' + id + '.mp4?v=lite2-' + (revision || 1);
    if (mobile) video.dataset.compact = '1';
    video.onerror = () => {
      if (!video.isConnected) return;
      video.classList.remove('playing');
      if (!video.dataset.retried) {
        video.dataset.retried = '1';
        video.src = mobile ? full : compact;
        syncHomeVideo();
      } else playButton.hidden = false;
    };
    video.src = mobile ? compact : full;
    film.appendChild(video);
    if (manual) return;
    if (!next && window.HarborBoot && !window.HarborBoot.waiting) {
      window.HarborBoot.returnHome(video, film.dataset.poster, title, syncHomeVideo);
      return;
    }
    syncHomeVideo();
  }

  function stopHomeScene() {
    clearTimeout(posterTimer);
    $('#btnPlayHarbor').hidden = true;
    const film = $('#harborFilm');
    const video = film.querySelector('video');
    if (video) {
      video.pause();
      video.removeAttribute('src');
      video.load();
      video.remove();
    }
    film.style.backgroundImage = '';
    delete document.body.dataset.homeLayout;
  }

  // 等候室使用整幅静态像素画，舰体、水线和航迹共用一个取景框。
  const LOBBY_SCENES = [
    ['yamato', '大和号'],
    ['enterprise', '企业号 · CV-6'],
    ['nanchang', '南昌舰 · 055型'],
    ['iowa', '衣阿华号'],
  ];
  let nextLobbyScene, lastLobbyId;
  let lobbyDeck = [];
  function pickLobbyScene() {
    if (!lastLobbyId) {
      try { lastLobbyId = sessionStorage.getItem('hz.harbor.last'); } catch (_) {}
    }
    if (!lobbyDeck.length) lobbyDeck = LOBBY_SCENES.slice();
    const pool = lobbyDeck.filter(([id]) => id !== lastLobbyId);
    const entry = pool[Math.floor(Math.random() * pool.length)];
    lobbyDeck.splice(lobbyDeck.indexOf(entry), 1);
    const [id, title] = entry;
    return { id, title, image: 'assets/icons/harbor/lobby/' + id + '.webp' };
  }

  function showHarbor(menu) {
    if (document.body.dataset.menu === menu) return;
    document.body.dataset.menu = menu;
    const scene = $('#harborScene');
    if (!scene) return;
    if (menu === 'home') return showHomeScene(scene);

    const { id, title, image } = nextLobbyScene || pickLobbyScene();
    nextLobbyScene = null;
    lastLobbyId = id;
    try { sessionStorage.setItem('hz.harbor.last', id); } catch (_) {}
    scene.style.setProperty('--lobby-image', 'url("' + image + '")');
    scene.dataset.ship = id;
    $('#harborName').textContent = title;
  }

  function setScreen(name) {
    const current = document.querySelector('.screen.active');
    const same = current && current.id === 'screen-' + name;
    if (name !== 'battle') clearScoutFlights();
    S.screen = name;
    if (name !== 'home' && document.body.dataset.homeLayout) stopHomeScene();
    if (name === 'home') showHarbor('home');
    else if (name !== 'place' || !same) delete document.body.dataset.menu;
    ['home', 'place', 'battle'].forEach(function (key) {
      const el = $('#screen-' + key);
      if (el) el.classList.toggle('active', key === name);
    });
    const homeBtn = $('#btnHome');
    if (homeBtn) homeBtn.hidden = name === 'home';
    const badge = $('#connBadge');
    if (badge) badge.hidden = name === 'home';
    if (!same) {
      try { window.scrollTo(0, 0); } catch (e) { /* ignore */ }
    }
    if (name === 'battle' && S.mode === 'online') {
      const pb = $('#pingBadge');
      if (pb) pb.hidden = false;
      if (!S.pingTimer) startPingMonitor();
    } else {
      stopPingMonitor();
      const pb = $('#pingBadge');
      if (pb) pb.hidden = true;
    }
  }

  const STATUS_TEXT = {
    idle: '未连接',
    solo: '单机',
    connecting: '连接中',
    connected: '已连接',
    reconnecting: '重连中',
    closed: '已断开',
    offline: '已断开',
    error: '连接异常',
  };

  function setConn(state, message) {
    S.status = state;
    const badge = $('#connBadge');
    if (!badge) return;
    badge.className = 'badge badge-' + state;
    const label = badge.querySelector('span');
    if (label) label.textContent = STATUS_TEXT[state] || state;
    if (message) badge.title = message;
    else badge.removeAttribute('title');
  }

  // 连接徽章：WebRTC DataChannel 真正打开后显示 P2P 直连
  setInterval(function () {
    if (S.mode !== 'online' || !S.net || S.status !== 'connected') return;
    const badge = $('#connBadge');
    if (!badge) return;
    const label = badge.querySelector('span');
    if (!label) return;
    const p2p = typeof S.net.rtcConnected === 'function' && S.net.rtcConnected();
    if (p2p) {
      label.textContent = 'P2P 直连';
      badge.classList.add('badge-p2p');
      badge.title = 'WebRTC DataChannel 已直连';
    } else {
      const info = typeof S.net.rtcInfo === 'function' ? S.net.rtcInfo() : null;
      if (info && info.pc && info.connectionState !== 'failed' && info.connectionState !== 'closed') {
        label.textContent = 'P2P 连接中';
        badge.classList.remove('badge-p2p');
        badge.title = 'ICE ' + (info.iceConnectionState || info.connectionState) +
          ' / 候选 ' + (info.iceGatheringState || '-') + ' / 通道 ' + (info.dataChannelState || '-');
      } else if (label.textContent === 'P2P 直连' || label.textContent === 'P2P 连接中') {
        label.textContent = STATUS_TEXT.connected;
        badge.classList.remove('badge-p2p');
        badge.removeAttribute('title');
      }
    }
  }, 800);

  function toast(text, isError) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = text;
    el.className = 'toast show' + (isError ? ' is-error' : '');
    if (S.toastTimer) clearTimeout(S.toastTimer);
    S.toastTimer = setTimeout(function () {
      S.toastTimer = 0;
      el.className = 'toast' + (isError ? ' is-error' : '');
    }, isError ? 4200 : 2600);
  }

  function openDialog(id) {
    if (id === 'skillDialog') {
      openSkillPopover();
      return;
    }
    const d = $('#' + id);
    if (d && !d.open) {
      try { d.showModal(); } catch (e) { d.setAttribute('open', ''); }
    }
  }

  function closeDialog(id) {
    if (id === 'skillDialog') {
      closeSkillPopover();
      return;
    }
    const d = $('#' + id);
    if (d && d.open) {
      try { d.close(); } catch (e) { d.removeAttribute('open'); }
    }
  }

  let skillPopoverPoint = { x: 0, y: 0 };

  function openSkillPopover(x, y) {
    const el = $('#skillDialog');
    if (!el) return;
    if (Number.isFinite(x) && Number.isFinite(y)) skillPopoverPoint = { x: x, y: y };
    el.hidden = false;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = skillPopoverPoint.x + 16;
    let top = skillPopoverPoint.y + 16;
    if (left + w > window.innerWidth - 12) left = skillPopoverPoint.x - w - 16;
    if (top + h > window.innerHeight - 12) top = skillPopoverPoint.y - h - 16;
    left = Math.max(12, Math.min(left, window.innerWidth - w - 12));
    top = Math.max(12, Math.min(top, window.innerHeight - h - 12));
    el.style.left = left + 'px';
    el.style.top = top + 'px';
  }

  function closeSkillPopover() {
    const el = $('#skillDialog');
    if (el) {
      el.hidden = true;
      delete el.dataset.intelViewer;
      syncIntelViewer();
    }
  }

  function isTyping(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  async function copyText(text, okMsg) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      toast(okMsg || '已复制');
    } catch (e) {
      toast('复制失败，请手动选中复制', true);
    }
  }

  /* ---------------- 日志 ---------------- */

  function addLog(text, cls) {
    S.log.push({ text: String(text), cls: cls || '', ts: Date.now() });
    if (S.log.length > 100) S.log.shift();
    renderLog();
  }

  function renderLog() {
    const box = $('#log');
    if (!box) return;
    const frag = document.createDocumentFragment();
    S.log.slice(-60).forEach(function (entry) {
      const d = document.createElement('div');
      d.className = 'log-entry ' + entry.cls;
      d.textContent = entry.text;
      frag.appendChild(d);
    });
    box.innerHTML = '';
    box.appendChild(frag);
    box.scrollTop = box.scrollHeight;
  }

  function isClevelandKey(key) {
    return key === 'cleveland';
  }

  function maybeRadarCounter(defenderSide) {
    if (!S.game || S.game.phase !== 'battle') return;
    if (defenderSide !== mySide()) return;
    const defBoard = S.board;
    const cle = (defBoard || []).find(function (s) { return isClevelandKey(s.key) && !s.ghost; });
    if (!cle) return;
    if (isSkillDisabled(defenderSide, cle.key, 'radarCounter')) return;
    const attackerSide = defenderSide === 'host' ? 'guest' : 'host';
    const attackerFleet = attackerSide === 'host' ? S.fleet : S.enemyFleet;
    const shotsByDef = (S.game.shots || []).filter(function (s) { return s.by === defenderSide; });
    const defSunk = B.sunkKeys(defBoard || [], shotsByDef);
    if (defSunk.has(cle.key)) return;

    const discovered = [];
    const seen = {};
    (S.game.shots || []).forEach(function (s) {
      if (s.by !== defenderSide || !s.ship || s.radarCounter) return;
      if (!(s.hit || s.contact || s.scout)) return;
      if (seen[s.ship]) return;
      seen[s.ship] = true;
      discovered.push(s.ship);
    });
    ((S.game.exposed && S.game.exposed[attackerSide]) || []).forEach(function (x) {
      if (x.ship && !seen[x.ship]) { seen[x.ship] = true; discovered.push(x.ship); }
    });
    const enemySunk = new Set();
    shotsByDef.forEach(function (s) {
      if (s && s.sunk && s.ship) enemySunk.add(s.ship);
    });
    const alive = discovered.filter(function (key) { return !enemySunk.has(key); });
    if (alive.length) {
      const key = alive[Math.floor(Math.random() * alive.length)];
      const targetShots = shotsByDef.filter(function (s) {
        return s && (s.hit || s.contact) && s.ship === key && B.inBounds(Number(s.r), Number(s.c));
      });
      if (!targetShots.length) return;
      const cellShot = targetShots[targetShots.length - 1];
      const cell = [Number(cellShot.r), Number(cellShot.c)];
      const targetDef = B.fleetDef(key);
      const fakeBoard = [{
        key: key, r: cell[0], c: cell[1], dir: 'h',
        len: targetDef ? targetDef.len : 2, width: targetDef ? (targetDef.width || 1) : 1,
        hp: targetDef ? targetDef.hp : 1,
      }];
      const prior = (S.game.shots || []).filter(function (s) { return s.by === defenderSide; });
      const shots = buildFletcherGunShots(fakeBoard, cell, prior, cle.key,
        '克利夫兰号', 'clevelandGun', defenderSide);
      if (!shots.length) return;
      shots.forEach(function (s) {
        // 雷达反击是“防守方”打的齐射：必须标上 by，否则 by 为空会被当成对手的炮弹，
        // 渲染到自己海域，出现“自己海域对应坐标冒出黄色命中”的现象。
        s.by = defenderSide;
        s.radarCounter = true;
        s.skill = 'radarCounter';
        s.attacker = cle.key;
        s.attackerName = '克利夫兰号';
        S.game.shots.push(s);
      });
      S.game.seq = S.game.shots.length;
      S.game.ts = Date.now();
      shots.forEach(logShot);
      addLog('克利夫兰号·雷达反击：向已发现敌舰 ' +
        (targetDef ? targetDef.name : key) + ' 立即齐射', 'is-hit');
      if (S.mode === 'online' && S.role === 'host') {
        saveHostGame();
        if (S.net) publishBattleState(S.game);
      } else if (S.mode === 'online' && S.role === 'guest' && S.net) {
        S.net.publishShot(targetId(), {
          action: 'guestLocal', local: 'radarCounter', by: 'guest',
          shots: shots, ship: cle.key, skill: 'radarCounter',
        });
      }
      return;
    }

    // 没有已发现敌舰：给出一次黄色警示格，然后永久失去雷达反击。
    // 敌方布阵只有单机演习里本机才知道（S.aiBoard）；联机时双方都看不到对方布阵，
    // 拿不到坐标就跳过警示格，绝不能抛异常——否则会中断整条快照同步流程。
    const attackerBoard = S.aiBoard || [];
    const enemyShips = (attackerFleet || []).filter(function (def) {
      return !enemySunk.has(def.key);
    });
    const cells = [];
    enemyShips.forEach(function (def) {
      const ship = (attackerBoard || []).find(function (s) { return s.key === def.key && !s.ghost; });
      if (!ship) return;
      B.cellsOfShip(ship).forEach(function (p) { cells.push(p); });
    });
    if (!cells.length) return;
    const candidates = [];
    for (let r = 0; r < B.SIZE; r++) {
      for (let c = 0; c < B.SIZE; c++) {
        if (cells.some(function (p) { return Math.abs(p[0] - r) + Math.abs(p[1] - c) <= 8; })) {
          candidates.push([r, c]);
        }
      }
    }
    if (!candidates.length) return;
    const warn = candidates[Math.floor(Math.random() * candidates.length)];
    if (!S.game.radarWarning) S.game.radarWarning = { host: null, guest: null };
    S.game.radarWarning[defenderSide] = { r: warn[0], c: warn[1] };
    if (!S.game.disabled) S.game.disabled = { host: {}, guest: {} };
    const list = S.game.disabled[defenderSide]['cleveland'] || [];
    if (list.indexOf('radarCounter') < 0) list.push('radarCounter');
    S.game.disabled[defenderSide]['cleveland'] = list;
    S.game.ts = Date.now();
    addLog('克利夫兰号·雷达反击：未发现敌舰，在 ' + B.coord(warn[0], warn[1]) +
      ' 标出黄色警示格；雷达反击永久失效', 'is-alert');
    if (S.mode === 'online' && S.role === 'host') {
      saveHostGame();
      if (S.net) publishBattleState(S.game);
    }
    renderBattle();
  }

  function logShot(shot) {
    if (shot?.skill==='strategicStrike') {
      if (shot.owner===mySide()) addLog((B.fleetDef(shot.ship)?.name||'我方舰艇')+' 遭战略打击，'+(shot.sunk?'已沉没':'受到 '+shot.dmg+' 伤害'),'is-system');
      return;
    }
    if (B.SKILLS[shot?.skill]?.depth && !shot.hit) {
      if (shot.aswResult && shot.by===mySide()) addLog(B.SKILLS[shot.skill].name+' · '+shot.aswResult,'is-system');
      return;
    }
    if (shot && shot.at == null) shot.at = Number(S.game && S.game.turnCount) || 0;
    shot=visibleBattleShot(shot);
    // 水雷、误触深弹和燃烧没有弹道动画，随本次战报显示结算。
    if (shot?.hit && ['subMine','depthCharge','burn'].includes(shot.skill) &&
        (!shot.privateSelf || shot.owner === mySide()) && !shotMarkExpired(shot)) {
      const grid = $(shot.by === mySide() ? '#enemyGrid' : '#ownGrid');
      if (grid) showImpact(cellCenter(grid,shot.r,shot.c),shot);
    }
    if (shot?.skill === 'subMine') {
      addLog(shot.shipName + ' 触雷，受到 ' + shot.dmg + ' 点伤害' + (shot.sunk ? '，已沉没' : ''), 'is-hit');
      return;
    }
    if (shot?.skill === 'aswMortar') return;
    if (shot && shot.skill === 'depthCharge') {
      if (shot.hit && shot.owner === mySide()) {
        addLog(shot.shipName + ' 压中己方深水炸弹，受到 ' + shot.dmg + ' 点伤害' +
          (shot.sunk ? '，舰船沉没' : ''), shot.sunk ? 'is-sunk' : 'is-alert');
      }
      return;
    }
    if (shot && shot.hit && isClevelandKey(shot.ship) && !shot.radarCounter && !shot.radarTriggered) {
      shot.radarTriggered = true;
      if (shot.attacker!=='rodney' || underTruce(shot.by,'rodney')) {
        maybeRadarCounter(shot.by === 'host' ? 'guest' : 'host');
      }
    }
    const mine = shot.by === mySide();
    const place = B.coord(shot.r, shot.c);
    const def = B.fleetDef(shot.ship);
    const name = shot.shipName || (def ? def.name : '舰艇');
    const skill = shot.skill && B.SKILLS[shot.skill];
    const tag = (mine && skill) ? '【' + skill.name + '】' : '';
    if (shot.airBattle?.losses.length) {
      const lost=shot.airBattle.losses.length;
      addLog((mine?'我方护航机击落敌方巡逻机 ':'我方巡逻机被敌方护航机击落 ')+lost+' 架','is-system');
    }
    const dealt = shot.dmg == null ? (shot.hit ? 1 : 0) : Number(shot.dmg) || 0;
    const hpText = (!mine && typeof shot.hp === 'number' && typeof shot.maxHp === 'number' && shot.maxHp > 0)
      ? ' · HP ' + shot.hp + '/' + shot.maxHp
      : '';
    const dmgText = (!mine && dealt > 1) ? ' · -' + dealt + ' HP' : '';
    const who = mine ? (battleShipNameByKey(shot.attacker, shot.attackerName) ? battleShipNameByKey(shot.attacker, shot.attackerName) + ' · ' : '') : '';
    const contactDef = shot.ship ? B.fleetDef(shot.ship) : null;
    const contactText = shot.contact
      ? ('发现 ' + (contactDef && (contactDef.className || contactDef.name) ? (contactDef.className || contactDef.name) : '敌舰'))
      : '无舰';

    if (shot.action === 'recon') {
      addLog(who + (mine ? '你' : '对方') + ' 侦察 ' + place + '：' + contactText, mine ? 'is-you' : 'is-system');
      return;
    }

    if (shot.scout) {
      if (mine) addLog(tag + who + (B.SKILLS[shot.skill]?.instantSearch ? '你 ' + B.SKILLS[shot.skill].name + ' ' : '你 侦察机 ') + place + '：' + contactText, 'is-you');
      return;
    }

    if (shot.exploded) {
      addLog(tag + who + (mine ? '你' : '对方') + ' 的鱼雷在 ' + place + ' 自爆', 'is-system');
      return;
    }

    if (shot.missileLost) {
      addLog(tag + who + place + (B.SKILLS[shot.skill]?.missile === 'lock' ? ' 导弹丢锁' : ' 导弹未发现目标'), 'is-system');
      return;
    }
    if (shot.intercepted && B.SKILLS[shot.skill]?.missile) {
      addLog(tag + who + '反舰导弹被拦截', 'is-system');
      return;
    }
    if (shot.intercepted) {
      addLog(tag + who + (mine ? '你' : '对方') + ' 的舰载机在 ' + place +
        ' 被' + ({ vt: 'VT 防空', sanshiki: '三式防空弹', combatPatrol:'巡逻战斗机' }[shot.interceptBy] ||
          (B.SKILLS[shot.interceptBy] || {}).name || '防空火力') + '拦截', 'is-system');
      return;
    }
    if (shot.skill === 'taranto' && shot.sunk && mine) addLog(S.game.sim ? '塔兰托之夜击沉敌舰，下回合可免费追击' : '塔兰托之夜击沉敌舰，可重新选择目标', 'is-system');
    if (shot.shieldUsed) addLog('光辉号触发不沉之舰，本次伤害上限为 1', 'is-system');
    if (shot.escorted) addLog('不倦号发动船团护航，为' + name + '承担 1 点伤害', 'is-system');
    if (shot.escortEnded) addLog('不倦号累计失去 5 点血量，船团护航永久失效', 'is-system');
    if (B.rudderHit(shot) && !shot.sunk) {
      addLog('皇家方舟号·命中舵机：' + name + ' 下一个回合无法移动', 'is-system');
    }
    if (shot.gunMiss) {
      addLog(tag + who + place + (B.SKILLS[shot.skill]?.missile ? ' 导弹未命中' : ' 炮弹未命中') +
        (mine ? '，已发现目标位置' : ''), mine ? 'is-you' : 'is-system');
      return;
    }
    if (shot.exploded || shot.selfDestruct) {
      addLog(tag + who + '鱼雷在 ' + place + ' 提前自爆', 'is-system');
      return;
    }
    if (shot.parallelCover) addLog(shot.shipName + ' 发动并列掩护，代友舰承受一发主炮攻击。', 'is-system');
    if (shot.dud) {
      addLog(tag + who + (mine ? '你' : '对方') + ' 的鱼雷命中 ' + place +
        ' 后是哑弹，未造成伤害', 'is-system');
      return;
    }
    if (shot.hit && shot.dmg === 0 && !shot.refused && !shot.ghost && !shot.evaded && !shot.escorted) {
      addLog(tag + who + place + ' · ' + impactFeedback(shot)[0], 'is-system');
      return;
    }
    if (shot.skill==='deficientControl') {
      addLog((shot.by===mySide()?'敌方':'我方')+'信浓号因损管缺陷失去 1 点血量'+(shot.sunk?'，沉没':''),shot.sunk?'is-sunk':'is-hit');
      return;
    }
    if (shot.skill === 'burn') {
      addLog('列克星敦之火：' + (shot.ship && B.fleetDef(shot.ship) ? B.fleetDef(shot.ship).name : '目标') +
        ' 燃烧受到 ' + dealt + ' 点伤害' + (shot.sunk ? '，沉没' : ''), shot.sunk ? 'is-sunk' : 'is-hit');
      return;
    }

    if (shot.selfFire) {
      addLog(shot.hit
        ? '己方海域炮击命中 ' + (shot.shipName || '友军') + '，自伤 ' + dealt + ' 点'
        : '己方海域炮击落空', shot.hit ? 'is-alert' : 'is-system');
      return;
    }

    if (shot.friendlyFire) {
      addLog('反潜火力过近：友军 ' + (shot.shipName || '舰艇') + ' 被误伤', 'is-alert');
      return;
    }

    if (!shot.hit) {
      if (shot.contact) {
        addLog(tag + who + (mine ? '你' : '对方') +
          (shot.guardBlocked ? ' 命中死战目标 ' : ' 命中下潜目标 ') + place +
          (shot.guardBlocked ? '，伤害被吸收' : '，未造成伤害'), 'is-system');
      } else {
        addLog(tag + who + (mine ? '你' : '对方') + ' 打空了 ' + place, mine ? 'is-you' : 'is-system');
      }
    } else if (shot.evaded) {
      addLog(tag + who + (mine ? '你 命中 敌方 ' : '对方 命中 你的 ') + (shot.shipName || 'DD-445 弗莱彻号') +
        '，但被高速规避，未造成伤害（' + place + '）', 'is-system');
    } else if (shot.ghost) {
      addLog((mine ? '你 命中 敌方 CV-6 企业号，触发灰色幽灵撤回' : '对方 命中 你的 CV-6 企业号，触发灰色幽灵撤回') +
        '（' + place + '）', 'is-hit');
    } else if (shot.survived) {
      addLog('龙凤号·幸存：本回合伤害已免除（' + place + '）', 'is-hit');
    } else if (shot.refused) {
      addLog(tag + who + (mine ? '你 命中 敌方大黄蜂号，触发拒绝沉没' : '对方 命中 你的 大黄蜂号，触发拒绝沉没') +
        '（' + place + '）', 'is-hit');
    } else if (shot.sunk) {
      const sunkModel = mine && shot.ship && B.fleetDef(shot.ship)
        ? '（' + (B.fleetDef(shot.ship).className || B.fleetDef(shot.ship).name) + '）'
        : '';
      addLog(tag + who + (mine ? '你 击沉了 对方一艘敌舰' : '对方 击沉了 你的 ' + name) +
        sunkModel + '（' + place + '）', 'is-sunk');
    } else {
      addLog(tag + who + (mine ? '你 命中 对方一艘敌舰' : '对方 命中 你的 ' + name) +
        '（' + place + '）' + dmgText + hpText, 'is-hit');
    }

    if (shot.scan != null) {
      addLog(who + (mine ? '你' : '对方') + ' 的空袭侦察：3×3 内 ' +
        (shot.scan > 0 ? '发现 ' + shot.scan + ' 个舰体格子' : '没有发现舰影'), 'is-system');
    }
    if (shot.radar) {
      addLog(who + (mine ? '你' : '对方') + ' 的雷达：第 ' + (shot.r + 1) + ' 行 ' +
        shot.radar.row + ' 艘 / ' + B.LETTERS[shot.c] + ' 列 ' + shot.radar.col + ' 艘', 'is-system');
    }
    if (shot.selfExpose) {
      addLog(who + (mine ? '你' : '对方') + ' 发射鱼雷，位置已暴露', 'is-system');
    }
    checkMissouriSurrender();
  }

  // 房主刷新后从本机快照恢复：补一小段最近的战报
  function seedLogFromGame() {
    const shots = S.game.shots;
    if (!shots.length) return;
    const start = Math.max(0, shots.length - 6);
    addLog('已回到战场 · 最近 ' + (shots.length - start) + ' 发', 'is-system');
    for (let i = start; i < shots.length; i++) logShot(shots[i]);
    S.loggedSeq = shots.length;
    S.lastShot = shots[shots.length - 1];
  }

  /* ---------------- 棋盘渲染 ---------------- */

  function syncBattleEra(value) {
    S.battleEra = battleEra(value);
    if (B.SIZE === B.boardSize(S.battleEra)) return S.battleEra;
    B.setBoardEra(S.battleEra);
    for (const id of ['placeGrid', 'ownGrid', 'enemyGrid']) {
      const grid = $('#' + id);
      if (grid) makeGrid(grid);
    }
    return S.battleEra;
  }

  function makeGrid(container, onCell) {
    container.style.setProperty('--grid-count', B.SIZE + 1);
    container.innerHTML = '';
    const frag = document.createDocumentFragment();

    function coordCell(text) {
      const d = document.createElement('div');
      d.className = 'cell coord';
      d.textContent = text;
      return d;
    }

    frag.appendChild(coordCell(''));
    for (let c = 0; c < B.SIZE; c++) frag.appendChild(coordCell(B.LETTERS[c]));
    for (let r = 0; r < B.SIZE; r++) {
      frag.appendChild(coordCell(String(r + 1)));
      for (let c = 0; c < B.SIZE; c++) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'cell';
        b.dataset.r = String(r);
        b.dataset.c = String(c);
        if (container.id === 'ownGrid' || container.id === 'enemyGrid') {
          // 水纹按棋盘坐标拼接，缩放时由 CSS 重新计算偏移量。
          b.style.setProperty('--sea-offset', 'calc(-' + c + ' * var(--cell)) calc(-' + r + ' * var(--cell))');
        }
        b.setAttribute('aria-label', B.coord(r, c));
        frag.appendChild(b);
      }
    }
    container.appendChild(frag);
  }

  function eachCell(container, fn) {
    const cells = container.querySelectorAll('.cell[data-r]');
    for (let i = 0; i < cells.length; i++) {
      fn(cells[i], Number(cells[i].dataset.r), Number(cells[i].dataset.c));
    }
  }

  function cellAt(container, r, c) {
    return container.querySelector('.cell[data-r="' + r + '"][data-c="' + c + '"]');
  }

  /**
   * 把点击事件换成棋盘坐标 (r,c)。优先用 .cell[data-r]；
   * 点到的若是盖在格子上的舰船贴图（.ship-sprite 不在 .cell 里面），则按格子间距换算。
   */
  function rogueCellFromEvent(grid, e) {
    if (!grid || !e) return null;
    const hit = e.target && e.target.closest ? e.target.closest('.cell[data-r]') : null;
    if (hit) return { r: Number(hit.dataset.r), c: Number(hit.dataset.c) };
    const cells = grid.querySelectorAll('.cell[data-r]');
    if (cells.length < 2) return null;
    const a = cells[0].getBoundingClientRect();
    const b = cells[1].getBoundingClientRect();       // (0,1) → 横向步长
    const d = cells[Math.min(B.SIZE, cells.length - 1)].getBoundingClientRect(); // (1,0) → 纵向步长
    const dx = b.left - a.left;
    const dy = d.top - a.top;
    if (!(dx > 0) || !(dy > 0)) return null;
    const c = Math.floor((e.clientX - a.left) / dx);
    const r = Math.floor((e.clientY - a.top) / dy);
    if (r < 0 || r >= B.SIZE || c < 0 || c >= B.SIZE) return null;
    return { r: r, c: c };
  }

  /* ---------------- 像素舰船贴图 ---------------- */

  function makeShipSprite(ship, sunk) {
    const def = B.fleetDef(ship.key);
    if (!def) return null;
    const cellPct = 100 / (B.SIZE + 1); // 额外一列为坐标栏
    const w = Math.max(1, Number(ship.width) || def.width || 1);
    const el = document.createElement('div');
    const dir = ship.dir === 'v' || ship.dir === 'u' || ship.dir === 'l' ? ship.dir : 'h';
    el.className = 'ship-sprite dir-' + dir + (sunk ? ' is-sunk' : '');
    // 潜艇按舰级读取实际长度，避免旧快照把新贴图压缩为两格。
    const subArt = ship.model === '潜艇';
    const shipLen = subArt ? (def.category === 'submarine' ? def.len : 2) : ship.len;
    el.dataset.ship = subArt
      ? (def.category === 'submarine' ? def.art : 'submarine')
      : (def.art || ship.key);
    // 锚点本身已占一格，反向只回退 len - 1 格。首行首列为坐标栏。
    const left = ship.c - (dir === 'l' ? shipLen - 1 : 0);
    const top = ship.r - (dir === 'u' ? shipLen - 1 : 0);
    el.style.left = ((left + 1) * cellPct) + '%';
    el.style.top = ((top + 1) * cellPct) + '%';
    if (dir === 'v' || dir === 'u') {
      el.style.width = (w * cellPct) + '%';
      el.style.height = (shipLen * cellPct) + '%';
      el.style.setProperty('--art-w', (shipLen * 100 / w) + '%');
      el.style.setProperty('--art-h', (w * 100 / shipLen) + '%');
    } else {
      el.style.width = (shipLen * cellPct) + '%';
      el.style.height = (w * cellPct) + '%';
    }
    const art = document.createElement('span');
    art.className = 'ship-art';
    el.appendChild(art);
    if (ship.model) {
      const tag = document.createElement('span');
      tag.className = 'ship-model-tag';
      tag.textContent = ship.model;
      if (ship.photoHp && !sunk) {
        const hp = document.createElement('strong');
        hp.className = 'scout-photo-hp';
        hp.textContent = 'HP ' + ship.photoHp;
        tag.appendChild(hp);
        tag.classList.add('has-photo');
      }
      el.appendChild(tag);
    }
    return el;
  }

  // 残骸只保存最后的舰位，不参与占格、侦察或伤害判定。
  function subWreck({key,r,c,dir}) {
    return {key,r,c,dir};
  }

  function renderSubWrecks(grid, side) {
    for (const wreck of S.subs.wrecks?.[side] || []) {
      const def = B.fleetDef(wreck.key);
      if (def?.category !== 'submarine') continue;
      const model = side === mySide() ? ownSubLabel(wreck.key) : '潜艇';
      const el = makeShipSprite({...wreck,len:def.len,model},true);
      if (!el) continue;
      el.classList.add('sub-wreck');
      el.style.pointerEvents = 'none';
      grid.insertBefore(el,grid.querySelector('.ship-sprite'));
    }
  }

  function renderShipSprites(grid, ships, sunkSet) {
    if (!grid) return;
    Array.prototype.forEach.call(grid.querySelectorAll('.ship-sprite'), function (n) { n.remove(); });
    (ships || []).forEach(function (ship) {
      if (!ship || ship.ghost) return;
      const el = makeShipSprite(ship, !!(sunkSet && sunkSet.has(ship.key)));
      if (el && grid.id==='ownGrid' && S.game?.phase==='battle' && !sunkSet?.has(ship.key)) {
        const wing=B.fighterStatus(ship.key,mySide(),S.game.shots,S.game.turnCount);
        if (wing) el.dataset.carrier=ship.key;
        const regular=wing?.left||0;
        const aces=ship.key==='cabot' && cabotPatrolActive(mySide()) ? B.SKILLS.cabotPatrol.planes : 0;
        for (let i=0;i<regular+aces;i++) {
          const fighter=document.createElement('img');
          const ace=i>=regular, slot=ace?i-regular:i, count=ace?aces:regular;
          const period=ace?5700:7200;
          fighter.className=ace?'cap-fighter cabot-ace':'cap-fighter';
          if (ace) {
            fighter.style.offsetPath=['v','u'].includes(ship.dir)?'ellipse(118% 66% at 50% 50%)':'ellipse(66% 118% at 50% 50%)';
            fighter.style.animationDuration=period+'ms';
            fighter.style.filter='drop-shadow(0 0 3px #ffd980) drop-shadow(0 2px 1px #01101f)';
          }
          fighter.alt='';
          const patrolArt=aircraftArt(ship.key,'combatPatrol');
          if (patrolArt==='aircraft-f14') fighter.classList.add('is-tomcat');
          fighter.src=shipArtPath(patrolArt==='aircraft-f14'?'aircraft-f14-open':patrolArt);
          fighter.style.animationDelay=-(performance.now()%period+slot*period/count)+'ms';
          fighter.style.offsetDistance=(100*slot/count)+'%';
          el.appendChild(fighter);
        }
        // 防区外搜索只在己方母舰旁显示，单独绕行，不计入战斗机数量。
        const radar=wing && activeScoutZones(mySide()).find(z =>
          z.attacker===ship.key && (z.sensor==='warning' || z.sensor==='radar'));
        if (radar) {
          const radarArt=carrierAirGroup(B.fleetDef(ship.key))?.radar;
          if (radarArt) {
            const plane=document.createElement('img');
            plane.className='cap-radar';
            plane.alt='';
            setFlightImage(plane, 'aircraft-'+radarArt);
            plane.style.animationDelay=-(performance.now()%11000)+'ms';
            el.appendChild(plane);
          }
        }
      }
      if (el) grid.appendChild(el);
    });
  }

  /** 敌方命中按 result.ship 计数；同一格重复命中也会累加 */
  function damageByShipKey(shots, fleet) {
    const list = fleet || [];
    const dmg = {};
    list.forEach(function (def) { dmg[def.key] = 0; });
    (shots || []).forEach(function (s) {
      if (!s || !s.hit || !s.ship) return;
      if (dmg[s.ship] === undefined) return;
      const dealt = s.dmg == null ? 1 : Number(s.dmg);
      if (Number.isFinite(dealt) && dealt > 0) dmg[s.ship] += dealt;
    });
    return dmg;
  }

  function latestImpactCells(shots) {
    const list = (shots || []).filter(function (s) {
      return s && !s.scout && s.action !== 'recon';
    });
    if (!list.length) return {};
    const last = list[list.length - 1];
    const group = last.actionId
      ? list.filter(function (s) { return s.actionId === last.actionId; })
      : [last];
    const out = {};
    group.forEach(function (s) {
      if (typeof s.r === 'number' && typeof s.c === 'number') out[s.r + ',' + s.c] = true;
      (s.path || []).forEach(function (p) {
        if (Array.isArray(p)) out[p[0] + ',' + p[1]] = true;
      });
    });
    return out;
  }

  // 飞行轨迹和延迟命中都保存在棋盘坐标系中，滚动、双指缩放由共同的父层处理。
  function battlePoint(x, y) {
    const layout = $('#screen-battle .battle-layout');
    const bounds = layout.getBoundingClientRect();
    const scale = bounds.width ? layout.offsetWidth / bounds.width : 1;
    return { x: (x - bounds.left) * scale, y: (y - bounds.top) * scale };
  }

  function cellCenter(grid, r, c) {
    if (!grid) return null;
    const cell = grid.querySelector('.cell[data-r="' + r + '"][data-c="' + c + '"]');
    if (!cell) return null;
    const rect = cell.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return battlePoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  }

  // 用可玩格的中心，排除棋盘左侧和顶部的坐标栏。敌方动画不读取发射舰位置。
  function seaCenter(grid) {
    const first = cellCenter(grid, 0, 0);
    const last = cellCenter(grid, B.SIZE - 1, B.SIZE - 1);
    if (first && last) return { x:(first.x + last.x) / 2, y:(first.y + last.y) / 2 };
    const rect = grid.getBoundingClientRect();
    return battlePoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  }

  function shipCenter(grid, ship) {
    if (!ship) return null;
    const cells = B.cellsOfShip(ship);
    let x = 0;
    let y = 0;
    let n = 0;
    cells.forEach(function (p) {
      const pt = cellCenter(grid, p[0], p[1]);
      if (pt) { x += pt.x; y += pt.y; n++; }
    });
    return n ? { x: x / n, y: y / n } : null;
  }

  // 侦察区跨回合存在。只在区域新增、失效时切换动画，刷新棋盘不会重播起飞。
  const scoutFlights = new Map();
  const briefScans = new Set();
  let lastCasualScout = '';

  function clearScoutFlights() {
    briefScans.clear();
    scoutFlights.forEach(f => f.el.remove());
    scoutFlights.clear();
    lastCasualScout = '';
  }

  function scoutHome(grid, attacker) {
    const sub = subByKey(mySide(),attacker);
    if (sub) {
      const [r,c] = subBow(sub);
      const rect = cellAt(grid,r,c)?.getBoundingClientRect();
      if (rect) return battlePoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    }
    const ship = (S.board || []).find(d => d.key === attacker);
    const home = shipCenter($('#ownGrid'), ship);
    if (home) return home;
    const rect = grid.getBoundingClientRect();
    return battlePoint(S.role === 'guest' ? rect.right : rect.left, rect.top + rect.height / 2);
  }

  function recallScout(grid, flight) {
    if (flight.returning || !flight.el.isConnected) return;
    flight.returning = true;
    const el = flight.el;
    const rect = el.getBoundingClientRect();
    const home = scoutHome(grid, flight.attacker);
    const { x, y } = battlePoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    const dx = home.x - x, dy = home.y - y;
    const angle = Math.atan2(dy, dx) * 180 / Math.PI + 90;
    const origin = cellCenter(grid, flight.r, flight.c) || home;
    const pose = (px, py, scale) => 'translate(' + (px - origin.x) + 'px,' +
      (py - origin.y) + 'px) rotate(' + angle + 'deg) scale(' + scale + ')';
    el.getAnimations().forEach(a => a.cancel());
    const back = el.animate([
      { transform: pose(x, y, 1), opacity: 1 },
      { transform: pose(home.x, home.y, 0.5), opacity: 0.1 }
    ], { duration: 1450, easing: 'ease-in-out', fill: 'both' });
    back.onfinish = function () {
      el.remove();
      scoutFlights.delete(flight.id);
    };
  }

  const carrierArtByEra = {
    cold: {
      us: {jet:'f9f', piston:'f4u', radar:'e1', rockets:'a4d', jetBomb:'a3d', bomb:'ad'},
      gb: {jet:'attacker', piston:'seafury', radar:'gannet', rockets:'seavenom', jetBomb:'seahawk', bomb:'firefly'}
    },
    coldMid: {
      us: {jet:'f4', radar:'e2', rockets:'a4', jetBomb:'a6'},
      su: {jet:'yak38', radar:'ka25b', rockets:'yak38-rocket', jetBomb:'yak38-bomb', airMissile:'kh23m'},
      gb: {jet:'seavixen', radar:'gannet', rockets:'scimitar', jetBomb:'buccaneer'}
    },
    coldLate: {
      us: {jet:'f14', jetBomb:'a6', multirole:'fa18', rockets:'fa18', radar:'e2c', asw:'s3'},
      gb: {jet:'seaharrier', multirole:'seaharrier', rockets:'seaharrier', jetBomb:'buccaneer', radar:'seaking-aew'},
      su: {jet:'yak38', rockets:'yak38-rocket', jetBomb:'yak38-bomb', airMissile:'kh23m', radar:'ka31', asw:'ka27'}
    }
  };
  function carrierAirGroup(ship) {
    return ship?.category==='carrier' ? carrierArtByEra[ship.era]?.[ship.nation] : null;
  }
  function isAirMissileStrike(shot) {
    return shot.skill==='kh23m' && carrierAirGroup(B.fleetDef(shot.attacker))?.airMissile===shot.skill;
  }
  // 共用的轰炸、侦察技能按出动舰区分。其他年代和舰种继续用原图。
  function aircraftArt(attacker, skill) {
    const ship = B.fleetDef(attacker);
    const art = carrierAirGroup(ship);
    if (art) {
      const mission=B.SKILLS[skill];
      if (art.airMissile && skill===art.airMissile) return 'aircraft-'+art.jet+'-'+art.airMissile;
      if (skill==='combatPatrol' || mission?.fighterType) {
        const type=mission?.fighterType || B.fighterWing(ship)?.fighterType;
        return 'aircraft-'+(type==='jet' || !art.piston ? art.jet : art.piston);
      }
      if (mission?.sensor==='warning' || mission?.sensor==='radar' || skill==='gannet') return 'aircraft-'+art.radar;
      if (art.asw && (mission?.asw || skill==='aswPatrol')) return 'aircraft-'+art.asw;
      if (art.multirole && (mission?.multirole || mission?.scout)) return 'aircraft-'+art.multirole;
      if (mission?.rockets) return 'aircraft-'+art.rockets;
      if (mission?.scout && (mission.jet || !art.piston)) return 'aircraft-'+art.jet;
      return 'aircraft-'+(mission?.jet || !art.bomb ? art.jetBomb : art.bomb);
    }
    if (ship?.category !== 'carrier' || ship.era !== 'ww2') return 'aircraft';
    if (skill==='combatPatrol') return {us:'aircraft-hellcat',jp:'aircraft-a6m',gb:'aircraft-seafire'}[ship.nation]||'aircraft';
    if (ship.nation === 'gb') {
      const mission = B.SKILLS[skill];
      if (mission?.scout || mission?.fighterType === 'piston') return 'aircraft-seafire';
      return mission?.torpedoBomber ? 'aircraft-swordfish' : 'aircraft-skua';
    }
    if (ship.nation === 'jp') {
      if (B.SKILLS[skill]?.kamikaze) return 'aircraft-a6m';
      return B.SKILLS[skill]?.torpedoBomber ? 'aircraft-b6n' : 'aircraft-d3a';
    }
    if (ship.nation === 'us') {
      return B.SKILLS[skill]?.torpedoBomber ? 'aircraft-avenger' : 'aircraft-sbd';
    }
    return 'aircraft';
  }

  const rotorArt = new Set(['aircraft-seaking-aew', 'aircraft-ka31', 'aircraft-ka27', 'aircraft-ka25b']);
  function setFlightImage(img, art) {
    const spin = rotorArt.has(art) && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (spin) img.classList.add('has-rotor');
    img.src = shipArtPath(spin ? art + '-rotor' : art);
  }

  function launchScout(grid, z, id, index, brief) {
    const center = cellCenter(grid, z.r, z.c);
    if (!center) return;
    const home = scoutHome(grid, z.attacker);
    const el = document.createElement('img');
    el.className = 'scout-plane';
    const art = aircraftArt(z.attacker, z.sensor==='snapshot' ? 'airScoutJet' : 'airScout');
    if (art !== 'aircraft') el.classList.add('is-detailed');
    setFlightImage(el, art);
    el.alt = '';
    el.draggable = false;
    el.style.left = 'calc(var(--cell) * ' + (z.c + 1.5) + ')';
    el.style.top = 'calc(var(--cell) * ' + (z.r + 1.5) + ')';
    grid.appendChild(el);
    const flight = { el: el, id: id, attacker: z.attacker, r: z.r, c: z.c, brief: brief };
    scoutFlights.set(id, flight);
    const dx = home.x - center.x, dy = home.y - center.y;
    const heading = Math.atan2(-dy, -dx) * 180 / Math.PI;
    // 以航向为圆的切线，机头始终沿飞行方向。盘旋半径随棋格缩放。
    const orbit = a => 'rotate(' + a + 'deg) translateY(calc(-1 * var(--cell))) rotate(90deg)';
    const outbound = el.animate([
      { transform: 'translate(' + dx + 'px,' + dy + 'px) ' + orbit(heading) + ' scale(0.45)', opacity: 0 },
      { opacity: 1, offset: 0.18 },
      { transform: 'translate(0px,0px) ' + orbit(heading) + ' scale(1)', opacity: 1 }
    ], { delay: index * 170, duration: 1350, easing: 'ease-out', fill: 'both' });
    outbound.onfinish = function () {
      if (flight.returning || !el.isConnected) return;
      const patrol = el.animate([{ transform: orbit(heading) }, { transform: orbit(heading + 360) }],
        { duration: brief ? 2100 : 4600, iterations: brief ? 1 : Infinity, fill: 'forwards' });
      if (brief) patrol.onfinish = () => recallScout(grid, flight);
    };
  }

  function syncScoutFlights(grid, side) {
    const g = S.game;
    if (g.phase !== 'battle' || S.screen !== 'battle' || !grid.animate ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      clearScoutFlights();
      return;
    }
    const prefix = [g.epoch, side].join(':') + ':';
    const snapshots = new Set();
    for (const z of activeScoutZones(side)) {
      if (z.sensor!=='snapshot') continue;
      const id=prefix+[z.at,z.r,z.c,z.attacker,'jet'].join(':');
      snapshots.add(id);
      if (!briefScans.has(id)) {
        briefScans.add(id);
        launchScout(grid,z,id,0,true);
      }
    }
    for (const id of briefScans) if (!snapshots.has(id)) briefScans.delete(id);
    if (!battleMoveEnabled()) {
      // 休闲模式的侦察只结算一次，绕行一圈便返航。
      const shots = g.shots;
      const last = shots[shots.length - 1];
      if (!last || !last.scout || last.by !== side || B.SKILLS[last.skill]?.instantSearch) return;
      const id = prefix + shots.length;
      if (lastCasualScout === id) return;
      lastCasualScout = id;
      let i = shots.length - 1;
      while (i > 0 && shots[i].primary === false) i--;
      const first = shots[i];
      if (first.scoutCenters && first.scoutCenters.length) {
        first.scoutCenters.forEach(([r,c], n) => launchScout(grid, {r, c, attacker: last.attacker}, id + ':' + n, n, true));
        return;
      }
      const mid = (a, b) => b - a === 1 ? (a === 0 ? a : b) : (a + b) / 2;
      launchScout(grid, { r: mid(first.r, last.r), c: mid(first.c, last.c), attacker: last.attacker }, id, 0, true);
      return;
    }
    const live = new Set();
    activeScoutZones(side).forEach(function (z, i) {
      if (z.sensor) return;
      const id = prefix + [z.at, z.r, z.c, z.attacker].join(':');
      live.add(id);
      if (!scoutFlights.has(id)) launchScout(grid, z, id, i, false);
    });
    scoutFlights.forEach(function (flight, id) {
      if (!flight.brief && !live.has(id)) recallScout(grid, flight);
    });
  }

  function airLayer() {
    let layer = $('#airLayer');
    if (!layer) {
      layer = document.createElement('div');
      layer.id = 'airLayer';
      layer.className = 'air-layer';
      $('#screen-battle .battle-layout').appendChild(layer);
    }
    return layer;
  }

  function removeLater(el, ms) {
    if (!el) return;
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, ms);
  }

  function flightHeading(start, end) {
    return Math.atan2(end.y - start.y, end.x - start.x) * 180 / Math.PI + 90;
  }

  function airPlane(layer, start, art, heading, scale = 1, flightMs = 0, returns = false) {
    const plane = document.createElement('div');
    plane.className = 'air-plane';
    if (art !== 'aircraft') plane.classList.add('is-detailed');
    if (art === 'aircraft-f14') plane.classList.add('is-tomcat');
    plane.style.left = start.x + 'px';
    plane.style.top = start.y + 'px';
    plane.style.transform = 'translate(-50%, -50%) rotate(' + heading + 'deg) scale(' + scale + ')';
    const img = document.createElement('img');
    // F-14 的 25 帧等宽，外层控制航向，内层按同一时间线收放主翼。
    if (art==='aircraft-f14' && flightMs && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      const count=25, sweep='steps('+(count-1)+',end)';
      const open='translateX(0)', closed='translateX(-'+(100-100/count)+'%)';
      plane.style.overflow='hidden';
      img.style.width=count*100+'%';
      img.src=shipArtPath('aircraft-f14-sweep');
      img.animate([
        {offset:0,transform:open},
        {offset:.09,transform:open,easing:sweep},
        {offset:returns ? .39 : .68,transform:closed},
        {offset:.70,transform:closed,easing:sweep},
        {offset:.95,transform:returns?open:closed},
        {offset:1,transform:returns?open:closed}
      ],{duration:flightMs,fill:'both'});
    } else {
      setFlightImage(img, art);
    }
    img.alt = '';
    plane.appendChild(img);
    layer.appendChild(plane);
    return plane;
  }

  function airBomb(layer, point) {
    const b = document.createElement('span');
    b.className = 'air-bomb';
    b.style.left = point.x + 'px';
    b.style.top = point.y + 'px';
    layer.appendChild(b);
    b.animate([
      { transform: 'translate(-50%, -50%) scale(0.7)', opacity: 1 },
      { transform: 'translate(-50%, 8px) scale(1)', opacity: 0.2 },
    ], { duration: 420, fill: 'forwards' });
    removeLater(b, 500);
  }

  function airTorpedo(layer, from, to, shot) {
    const t = document.createElement('span');
    t.className = 'air-torpedo';
    t.style.left = from.x + 'px';
    t.style.top = from.y + 'px';
    layer.appendChild(t);
    t.animate([
      { left: from.x + 'px', top: from.y + 'px', opacity: 0.2 },
      { left: to.x + 'px', top: to.y + 'px', opacity: 1 },
    ], { duration: 700, easing: 'ease-in', fill: 'forwards' });
    setTimeout(function () {
      if (!shot.dud) airBurst(layer, to);
      showImpact(to,shot);
    }, 700);
    removeLater(t, 820);
  }

  function airBurst(layer, point) {
    const b = document.createElement('span');
    b.className = 'air-burst';
    b.style.left = point.x + 'px';
    b.style.top = point.y + 'px';
    layer.appendChild(b);
    b.animate([
      { transform: 'translate(-50%, -50%) scale(0.25)', opacity: 1 },
      { transform: 'translate(-50%, -50%) scale(1.8)', opacity: 0 },
    ], { duration: 420, fill: 'forwards' });
    removeLater(b, 500);
  }

  function airBullet(layer, from, to, delay, kind) {
    const b = document.createElement('span');
    b.className = 'air-bullet' + (kind === 'vt' ? ' is-vt' : '');
    b.style.left = from.x + 'px';
    b.style.top = from.y + 'px';
    layer.appendChild(b);
    const angle = Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI;
    b.animate([
      { transform: 'translate(-50%, -50%) rotate(' + angle + 'deg) translateX(0)', opacity: 1 },
      { transform: 'translate(-50%, -50%) rotate(' + angle + 'deg) translateX(' +
        Math.hypot(to.x - from.x, to.y - from.y) + 'px)', opacity: 0.9 },
    ], { duration: 360, delay: delay || 0, fill: 'forwards' });
    removeLater(b, 500 + (delay || 0));
  }

  function isFighterInterception(key) {
    return key === 'combatPatrol' || key === 'airPatrol' || key === 'cabotPatrol' || B.SKILLS[key]?.interceptRate > 0;
  }

  function airInterceptorOrigin(grid, key, fallback) {
    const sunk = sunkShipKeys(mySide());
    const ship = (S.board || []).find(function (s) {
      const def = B.fleetDef(s.key);
      return !s.ghost && !sunk[s.key] && (s.key === key || (def && def.skills.includes(key)));
    });
    return shipCenter(grid, ship) || fallback;
  }

  // 航迹按同一条毫秒时间线播放。先护航交火，再由幸存巡逻机截击攻击机。
  function flightPath(layer,art,points,scale) {
    const start=points[0][1], [duration,end]=points.at(-1);
    const returns=end.x===start.x && end.y===start.y;
    const plane=airPlane(layer,start,art,0,scale,duration,returns);
    flyTrack(plane,points,scale);
    removeLater(plane,duration+850);
    return plane;
  }

  function flyTrack(plane,points,scale) {
    const duration=points.at(-1)[0];
    let angle=points[0][2];
    const frames=points.map(([time,p,heading,opacity=1])=>{
      angle+=((heading-angle)%360+540)%360-180;
      return {offset:time/duration,left:p.x+'px',top:p.y+'px',opacity,
        transform:'translate(-50%,-50%) rotate('+angle+'deg) scale('+scale+')'};
    });
    plane.animate(frames,{duration,fill:'both'});
  }

  function fighterBurst(layer,from,to,impact,slow=false) {
    for (let n=0;n<5;n++) {
      const tracer=document.createElement('i');
      tracer.className='air-bullet fighter-tracer';
      layer.appendChild(tracer);
      const dx=to.x-from.x,dy=to.y-from.y+(n%2?3:-3);
      const angle=Math.atan2(dy,dx)*180/Math.PI;
      const duration=slow?285:165;
      const delay=impact-duration-(4-n)*(slow?100:53);
      const frame=f=>({left:from.x+dx*f+'px',top:from.y+dy*f+'px',
        transform:'translate(-50%,-50%) rotate('+angle+'deg)',opacity:f===1?0:1});
      tracer.animate([frame(.12),frame(.84),frame(1)],{duration,delay,fill:'forwards'});
      removeLater(tracer,delay+duration+35);
    }
  }

  function downPlane(layer,plane,point,heading,time,shot) {
    setTimeout(()=>{
      if (!plane.isConnected) return;
      airBurst(layer,point);
      if (shot) showImpact(point,shot);
      const dir=Math.sin(heading*Math.PI/180)>=0?1:-1;
      const crash=t=>({left:point.x+dir*39*t+'px',top:point.y+48*t*t+'px'});
      plane.animate([0,.26,.62,1].map(t=>({...crash(t),offset:t,opacity:1-t*t,
        transform:'translate(-50%,-50%) rotate('+(heading+dir*115*t)+'deg) scale('+(1-.85*t)+')',
        filter:'brightness('+(t===0?3:.62)+')'})),{duration:690,fill:'forwards'});
      for (let n=0;n<7;n++) {
        const smoke=document.createElement('i');
        smoke.className='fighter-smoke';
        Object.assign(smoke.style,crash(n/8));
        layer.appendChild(smoke);
        smoke.animate([{transform:'scale(.4)',opacity:.85},{transform:'translateY(-16px) scale(1.8)',opacity:0}],
          {delay:n*82,duration:460,fill:'forwards'});
        removeLater(smoke,500+n*82);
      }
      removeLater(plane,730);
    },time);
  }

  function fighterFire(layer,key,from,to,impact,slow=false) {
    const wing=B.fighterWing(key);
    if (!wing || wing.kind==='gun') return fighterBurst(layer,from,to,impact,slow);
    airMissileFlight(layer,wing.weapon,from,to,impact,slow?(wing.kind==='bvr'?750:640):(wing.kind==='bvr'?560:430));
  }

  function airMissileFlight(layer,weapon,from,to,impact,duration) {
    const missile=document.createElement('span'),img=document.createElement('img');
    missile.className='fighter-missile';
    img.alt='';
    img.src=shipArtPath('missile-'+weapon+(window.devicePixelRatio>1?'':'-mini'));
    missile.appendChild(img);
    layer.appendChild(missile);
    const dx=to.x-from.x,dy=to.y-from.y,dist=Math.max(1,Math.hypot(dx,dy));
    const arc=Math.min(26,dist*.14)*(dx<0?-1:1);
    const frames=[];
    for(let i=0;i<=16;i++) {
      const t=i/16,f=.64*t+.36*t*t,bend=4*arc*f*(1-f);
      const slope=4*arc*(1-2*f);
      const angle=Math.atan2(dy+dx/dist*slope,dx-dy/dist*slope)*180/Math.PI+90;
      frames.push({offset:t,left:from.x+dx*f-dy/dist*bend+'px',top:from.y+dy*f+dx/dist*bend+'px',
        transform:'translate(-50%,-50%) rotate('+angle+'deg)',opacity:i===16?0:1});
    }
    missile.animate(frames,{duration,delay:impact-duration,fill:'forwards'});
    removeLater(missile,impact+80);
  }

  function escortCountText(wing) {
    return wing.escortMax>wing.escort ? '随机 '+wing.escort+'–'+wing.escortMax : String(wing.escort);
  }

  // 以防守海域的入界点为编队基准，整批飞机共享时钟和迎击点。
  function airApproach(grid,start,target) {
    const center=seaCenter(grid),corner=cellCenter(grid,0,0);
    if (!corner) return null;
    const vertical=Math.abs(start.y-center.y)>Math.abs(start.x-center.x) &&
      Math.abs(start.x-center.x)<Math.abs(center.x-corner.x);
    const sign=(vertical?center.y-start.y:center.x-start.x)>0?1:-1;
    const width=Math.max(1,Math.abs(vertical?center.y-corner.y:center.x-corner.x)*2);
    const cross=vertical?'x':'y';
    const lane=Math.max(-.18*width,Math.min(.18*width,(target[cross]-center[cross])*.65));
    const at=(depth,offset=0)=>{
      const a=sign*(depth-.5)*width,b=lane+offset;
      return {x:center.x+(vertical?b:a),y:center.y+(vertical?a:b)};
    };
    const edge=at(0);
    const enter=Math.round(Math.max(1150,Math.min(2250,Math.hypot(edge.x-start.x,edge.y-start.y)*4)));
    return {at,enter,width,heading:flightHeading(edge,center)};
  }

  function animateEscort(layer,role,start,enemyOrigin,ownGrid,grid,shot,flights) {
    const battle=shot.airBattle;
    if (!battle) return;
    const target=cellCenter(grid,shot.r,shot.c);
    const route=target && airApproach(grid,start,target);
    if (!route) return;
    const {at,enter,width,heading}=route;
    const encounters=battle.encounters||[],attempts=battle.attempts||[];
    const combat=encounters.length || attempts.some(Boolean) || flights.some(([s])=>s.fighter);
    const split=enter+650;
    const exchange=split+1550;
    const intercept=(encounters.length?exchange+1750+(encounters.length-1)*220:enter+2220);
    const spacing=Math.min(32,width*.075);
    const lane=i=>(i%2?1:-1)*(1+Math.floor(i/2))*spacing;
    const flank=i=>(i%2?1:-1)*Math.min(width*.29,(2.55+Math.floor(i/2))*spacing);
    const reach=key=>({gun:.19,wvr:.30,bvr:.42})[B.fighterWing(key)?.kind]||.19;
    const engaged=new Set();
    const launched=new Map();
    function patrol(key,pick,contactIndex) {
      const contact=encounters[contactIndex];
      const slot=contact?contactIndex:encounters.length+pick;
      const side=slot%2?1:-1, offset=flank(slot);
      const origin=role==='defender'?airInterceptorOrigin(ownGrid,key,seaCenter(ownGrid)):enemyOrigin;
      const departure=enter+100+slot*95;
      const pass=at(.45,offset),aim=flightHeading(origin,pass);
      const path=[[0,origin,aim,0],[departure,origin,aim,0],
        [departure+260,{x:origin.x+(pass.x-origin.x)*.2,y:origin.y+(pass.y-origin.y)*.2},aim]];
      const art=aircraftArt(key,'combatPatrol');
      if (contact) {
        const time=exchange+contactIndex*220;
        path.push([time-680,at(.54,offset),heading+180],[time,pass,heading+180]);
        if (contact.down) {
          downPlane(layer,flightPath(layer,art,path,.82),pass,heading+180,time);
          return;
        }
      }
      const victim=flights[pick]?.[0],hit=victim?.fighter===key;
      if (victim && (hit || attempts[pick]===key)) {
        engaged.add(pick);
        const time=intercept+pick*210, y=lane(pick)*.75;
        const end=at(.29,y),gun=at(.29+reach(key),y+side*spacing*.75);
        const angle=flightHeading(gun,end);
        path.push([time-760,gun,angle],[time,gun,angle],
          [time+680,at(.36,side*width*.23),angle+side*65,.9]);
        fighterFire(layer,key,gun,hit?end:at(.29,y+side*spacing*1.3),time,true);
      } else {
        path.push([path.at(-1)[0]+780,at(.33,offset*1.35),heading+side*100]);
      }
      const [time,turn]=path.at(-1);
      path.push([time+1350,origin,flightHeading(turn,origin),0]);
      flightPath(layer,art,path,.82);
      if (role==='defender') {
        const orbitIndex=launched.get(key)||0;
        launched.set(key,orbitIndex+1);
        const home=Array.from(ownGrid.querySelectorAll('.ship-sprite')).find(el=>el.dataset.carrier===key);
        if (home) {
          home.querySelectorAll('.cap-fighter:not(.cabot-ace)')[orbitIndex]?.animate([{opacity:0},{opacity:0,offset:.94},{opacity:1}],
            {delay:departure,duration:time+1350-departure});
        }
      }
    }
    for (let i=0;i<battle.escorts;i++) {
      const contact=encounters[i],side=i%2?1:-1,offset=flank(i);
      const art=aircraftArt(shot.attacker,'combatPatrol');
      if (!combat) {
        const near={x:start.x+(target.x-start.x)*.79,y:start.y+(target.y-start.y)*.79+lane(i)};
        const aim=flightHeading(start,near);
        flightPath(layer,art,[[0,start,aim,0],[650,{x:start.x+(near.x-start.x)*.24,y:start.y+(near.y-start.y)*.24},aim],
          [2350,near,aim],[2900,{x:near.x,y:near.y+lane(i)*.6},aim+side*100],[4550,start,aim+side*180,0]],.8);
        continue;
      }
      const time=exchange+i*220,wing=lane(i)*1.15;
      const pass=at(.45,offset),gun=at(.45-reach(shot.attacker),offset*.94);
      const aim=flightHeading(gun,pass),turn=at(.32,offset*1.12);
      const entry=at(-.075,wing),breakaway=at(.01,wing);
      flightPath(layer,art,[
        [0,start,flightHeading(start,entry),0],[enter,entry,heading],
        [split,breakaway,heading],[split+360,at(.09,(wing+offset)*.5),flightHeading(breakaway,gun)],
        [time-760,gun,aim],[time,gun,aim],
        [time+780,turn,heading+side*90],[time+1400,at(.13,offset*1.1),heading+side*170],
        [time+3000,start,flightHeading(turn,start),0]],.82);
      if (!contact) continue;
      fighterFire(layer,shot.attacker,gun,contact.down?pass:at(.45,offset+side*spacing),time,true);
      patrol(contact.key,contact.pick,i);
    }
    flights.forEach(([s],i)=>{
      const key=attempts[i]||s.fighter;
      if (key && !engaged.has(i)) patrol(key,i,-1);
    });
    if (!combat) return;
    return function approach(plane,i,end,stopped) {
      const y=lane(i)*.75,meet=at(.29,y),time=intercept+i*210;
      const arrive=stopped?time:time+Math.max(1000,Math.hypot(end.x-meet.x,end.y-meet.y)*4);
      const points=[[0,start,flightHeading(start,at(0,y)),0],[enter,at(0,y),heading],
        [split,at(.06,y),heading],[time,meet,heading]];
      if (!stopped) points.push([arrive,end,flightHeading(meet,end)]);
      flyTrack(plane,points,1);
      return {arrive,end:stopped?meet:end,rot:points.at(-1)[2]};
    };
  }

  function animateAirStrike(shots, role) {
    if (!shots || !shots.length) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const batches=new Map(), mine=role==='attacker';
    S.animatedAirActions ||= {};
    for (const s of shots) {
      if (!s || (s.by===mySide())!==mine) continue;
      if (!isBombSkillKey(s.skill) && !isAirMissileStrike(s)) continue;
      if (s.at!=null && s.at<S.game.turnCount-ROUND_TICKS) continue;
      const id=[S.game.epoch,s.by,s.at,s.actionId||s.attacker,s.skill].join('/');
      if (S.animatedAirActions[id]) continue;
      if (!batches.has(id)) batches.set(id,[]);
      batches.get(id).push(s);
    }
    // 双方同时出击时也使用同一条播放队列，避免两批交火重叠。
    if (!batches.size) return;
    const now=performance.now();
    if (!S.airSchedule || S.airSchedule.epoch!==S.game.epoch) S.airSchedule={epoch:S.game.epoch,next:now};
    for (const [id,group] of batches) {
      const delay=Math.max(0,S.airSchedule.next-now);
      S.animatedAirActions[id]=true;
      const epoch=S.game.epoch;
      const play=()=>{
        if (S.game?.epoch===epoch && S.screen==='battle') animateAirBatch(group,role);
      };
      if (delay) setTimeout(play,delay); else play();
      const battle=group[0].airBattle;
      const duel=battle?.encounters?.length || battle?.attempts?.some(Boolean) ||
        group.some(s=>s.fighter || s.interceptBy==='cabotPatrol');
      S.airSchedule.next=now+delay+(duel?4900:1500);
    }
  }

  // 只播放已经判定击落的编队。交火位置固定在防守海域内，不暴露航母或侦察格坐标。
  function animateCabotAces(grid,start,defending,targets) {
    if (!targets.length || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const layer=airLayer(), center=seaCenter(grid);
    const origin=defending?airInterceptorOrigin(grid,'cabot',center):center;
    const edge=cellCenter(grid,0,0);
    if (!edge) return;
    const {at,enter,width}=airApproach(grid,start,center);
    const n=B.SKILLS.cabotPatrol.planes;
    const paths=Array.from({length:n},()=>[]);
    const orbit=defending?Array.from(grid.querySelectorAll('.cabot-ace')):[];
    targets.forEach((target,i)=>{
      const slot=i%n, wave=Math.floor(i/n), lane=(slot+1)/(n+1)*2-1;
      const impact=enter+2180+slot*290+wave*1660;
      const hit=at(.24+.07*(wave%3),width*(lane*.5+(wave%2?-.04:.04)));
      const approach=at(0,width*lane*.38);
      const heading=flightHeading(approach,hit);
      const plane=flightPath(layer,target.art,[
        [0,start,flightHeading(start,approach),0],[enter+wave*920,approach,heading],[impact,hit,heading]
      ],target.scale||1);
      downPlane(layer,plane,hit,heading,impact,target.shot);
      const gun=at(.46+.07*(wave%3),width*(lane*.5+(slot%2?.08:-.08)));
      const aim=flightHeading(gun,hit), path=paths[slot];
      if (!path.length) path.push([0,origin,flightHeading(origin,gun),0],
        [enter+100,origin,flightHeading(origin,gun),0],
        [enter+720,{x:(origin.x+gun.x)/2,y:(origin.y+gun.y)/2},flightHeading(origin,gun)]);
      path.push([impact-730,gun,aim],[impact,gun,aim]);
      fighterBurst(layer,gun,hit,impact,true);
    });
    paths.forEach((path,slot)=>{
      if (!path.length) return;
      const [time,gun,aim]=path.at(-1);
      const turn=at(.33,width*((slot+1)/(n+1)-.5));
      path.push([time+550,turn,aim+60],[time+920,turn,flightHeading(turn,origin)],
        [time+2100,origin,flightHeading(turn,origin),0]);
      flightPath(layer,aircraftArt('cabot','combatPatrol'),path,.84);
      orbit[slot]?.animate([{opacity:0},{opacity:0,offset:.9},{opacity:1}],{delay:enter+100,duration:time+2000-enter});
    });
  }

  function animateAirBatch(group,role) {
    const last=group.at(-1);
    const ownGrid = $('#ownGrid');
    const enemyGrid = $('#enemyGrid');
    if (!ownGrid || !enemyGrid) return;
    const ownRect = ownGrid.getBoundingClientRect();
    const enemyRect = enemyGrid.getBoundingClientRect();
    const boundary = battlePoint(
      (ownRect.right + enemyRect.left) / 2,
      (Math.max(ownRect.top, enemyRect.top) + Math.min(ownRect.bottom, enemyRect.bottom)) / 2
    );
    const enemyOrigin = seaCenter(enemyGrid);
    let start = enemyOrigin;
    const targetGrid = role === 'attacker' ? enemyGrid : ownGrid;
    if (role === 'attacker') {
      const carrier = (S.board || []).find(function (s) { return s.key === last.attacker; });
      start = shipCenter(ownGrid, carrier) || boundary;
      if (last.skill === 'subBomb') {
        const sub = subByKey(last.by,last.attacker);
        if (sub && subVisible(sub)) start = cellCenter(targetGrid,...subBow(sub)) || boundary;
      }
    }
    const layer = airLayer();
    if (group.every(s=>s.intercepted && s.interceptBy==='cabotPatrol')) {
      const targets=[];
      const wing=B.fighterStatus(last.attacker,last.by,S.game.shots,last.at??S.game.turnCount);
      if (wing?.fighterType==='piston') {
        const escorts=group[0].airBattle?.escorts ?? wing.escorts;
        for (let i=0;i<escorts;i++) targets.push({art:aircraftArt(last.attacker,'combatPatrol'),scale:.78});
      }
      for (const shot of group) targets.push({art:aircraftArt(shot.attacker,shot.skill),shot});
      animateCabotAces(targetGrid,start,role==='defender',targets);
      return;
    }
    const flights = [];
    for (let n = 0; n < group.length;) {
      const count = group[n].intercepted ? 1 : B.SKILLS[group[n].skill]?.rockets || 1;
      flights.push(group.slice(n, n + count));
      n += count;
    }
    const approach=animateEscort(layer,role,start,enemyOrigin,ownGrid,targetGrid,group[0],flights);
    flights.forEach(function (payload, i) {
      const shot = payload[0];
      const target = cellCenter(targetGrid, shot.r, shot.c);
      if (!target) return;
      const art = aircraftArt(shot.attacker, shot.skill);
      if (shot.torpedoBomber && !shot.intercepted && shot.release) {
        // 只改变飞机的动画起点，投雷点和水下航迹仍取实际结算位置。
        const ps = start;
        const pe = cellCenter(targetGrid, shot.release.r, shot.release.c);
        if (!ps || !pe) return;
        let rot = flightHeading(ps, pe);
        const plane = airPlane(layer, ps, art, rot);
        let arrive = 2500 + i * 170;
        if (approach) ({arrive,rot}=approach(plane,i,pe,false));
        else plane.animate([
          { left: ps.x + 'px', top: ps.y + 'px', opacity: 0.2 },
          { left: pe.x + 'px', top: pe.y + 'px', opacity: 1 },
        ], { duration: 2500, delay: i * 170, easing: 'ease-in-out', fill: 'both' });
        // 投雷与返航均从实际抵达投雷点时计时。
        setTimeout(function () {
          airTorpedo(layer, pe, target, shot);
          plane.animate([
            { left: pe.x + 'px', top: pe.y + 'px', transform: 'translate(-50%, -50%) rotate(' + rot + 'deg)', opacity: 1 },
            { transform: 'translate(-50%, -50%) rotate(' + (rot + 180) + 'deg)', offset: 0.23 },
            { left: ps.x + 'px', top: ps.y + 'px', transform: 'translate(-50%, -50%) rotate(' + (rot + 180) + 'deg)', opacity: 0.2 },
          ], { duration: 1100, fill: 'forwards' });
          removeLater(plane, 1200);
        }, arrive + 500);
        return;
      }
      const intercepted = !!shot.intercepted;
      const launch = isAirMissileStrike(shot);
      let end = intercepted || launch
        ? { x: start.x + (target.x - start.x) * 0.58, y: start.y + (target.y - start.y) * 0.58 }
        : target;
      let rot = flightHeading(start, end);
      const plane = airPlane(layer, start, art, rot);
      const planeMs = shot.fighter ? 2050 : 2750;
      const planeDelay = i * 170;
      let arrive=planeMs+planeDelay;
      if (approach) ({arrive,end,rot}=approach(plane,i,intercepted && !shot.fighter?target:end,!!shot.fighter));
      else plane.animate([
        { left: start.x + 'px', top: start.y + 'px', opacity: 0.2 },
        { left: ((start.x + end.x) / 2) + 'px', top: ((start.y + end.y) / 2) + 'px', opacity: 1, offset: 0.65 },
        { left: end.x + 'px', top: end.y + 'px', opacity: 1 },
      ], { duration: planeMs, delay: planeDelay, easing: 'ease-in-out', fill: 'both' });
      if (shot.fighter && group[0].airBattle) {
        downPlane(layer,plane,end,rot,arrive,shot);
        return;
      }
      if (intercepted) {
        setTimeout(function () {
          const origin = role === 'defender'
            ? (isFighterInterception(shot.interceptBy)
              ? airInterceptorOrigin(ownGrid, shot.fighter || (shot.interceptBy === 'airPatrol' ? 'hornet12' : shot.interceptBy), boundary)
              : (shot.interceptBy === 'aaNet'
                ? target
                : (shot.interceptBy === 'vt' ? airInterceptorOrigin(ownGrid, 'vtAntiAir', target) :
                  ['escortCommand','assignedEscort'].includes(shot.interceptBy) ? airInterceptorOrigin(ownGrid, shot.interceptBy, target) : target)))
            : enemyOrigin;
          if (isFighterInterception(shot.interceptBy)) {
            const fighterArt = shot.fighter ? aircraftArt(shot.fighter,'combatPatrol') :
              ['airPatrol', 'cabotPatrol'].includes(shot.interceptBy) ? 'aircraft-hellcat' : 'aircraft';
            const fighter = airPlane(layer, origin, fighterArt, flightHeading(origin, end), 0.75, 1050);
            fighter.animate([
              { left: origin.x + 'px', top: origin.y + 'px', opacity: 0.4 },
              { left: end.x + 'px', top: end.y + 'px', opacity: 1 },
            ], { duration: 1050, fill: 'forwards' });
            removeLater(fighter, 1200);
          }
          for (let b = 0; b < 3; b++) {
            airBullet(layer, origin, end, 100 + b * 55,
              (shot.interceptBy === 'vt' || ['escortCommand','assignedEscort','aaNet'].includes(shot.interceptBy)) ? 'vt' : '');
          }
          airBurst(layer, end);
          showImpact(end,shot);
          plane.animate([
            { transform: 'translate(-50%, -50%) rotate(' + rot + 'deg) scale(1)', opacity: 1 },
            { transform: 'translate(-50%, -50%) rotate(' + (rot + 70) + 'deg) translateY(24px) scale(0.15)', opacity: 0.1 },
          ], { duration: 620, fill: 'forwards' });
          removeLater(plane, 700);
        }, arrive);
      } else {
        const kami = !!(window.SeaBoard.SKILLS[shot.skill] || {}).kamikaze;
        setTimeout(function () {
          if (kami) {
            // 神风特攻：撞到目标上方直接自爆，不返航
            airBurst(layer, target);
            showImpact(target,shot);
            plane.animate([
              { left: end.x + 'px', top: end.y + 'px', transform: 'translate(-50%, -50%) rotate(' + rot + 'deg) scale(1)', opacity: 1 },
              { left: end.x + 'px', top: end.y + 'px', transform: 'translate(-50%, -50%) rotate(' + (rot + 40) + 'deg) scale(0.1)', opacity: 0.1 },
            ], { duration: 420, fill: 'forwards' });
            removeLater(plane, 520);
            return;
          }
          if (launch) {
            plane.querySelector('img').src=shipArtPath(aircraftArt(shot.attacker,'combatPatrol'));
            airMissileFlight(layer,shot.skill,end,target,560,560);
            setTimeout(() => showImpact(target,shot),560);
          } else if ((window.SeaBoard.SKILLS[shot.skill] || {}).torpedoBomber) {
            airTorpedo(layer, {
              x: start.x + (target.x - start.x) * 0.55,
              y: start.y + (target.y - start.y) * 0.55,
            }, target, shot);
          } else {
            payload.forEach((round, n) => {
              const pos = cellCenter(targetGrid, round.r, round.c);
              if (!pos) return;
              if (B.SKILLS[round.skill]?.rockets) {
                const rocket = document.createElement('span');
                rocket.className = 'air-bomb';
                rocket.style.left = target.x + 'px';
                rocket.style.top = (target.y - 22) + 'px';
                layer.appendChild(rocket);
                rocket.animate([{transform:'translate(-50%,-50%)'}, {
                  transform: 'translate(' + (pos.x-target.x) + 'px,' + (pos.y-target.y+22) + 'px)'
                }], {duration: 300, delay: n*60, fill:'both'});
                removeLater(rocket, 300+n*60);
                setTimeout(() => showImpact(pos,round), 300+n*60);
              } else {
                airBomb(layer, pos);
                setTimeout(() => showImpact(pos,round), 420);
              }
            });
          }
          setTimeout(function () {
            plane.animate([
              { left: end.x + 'px', top: end.y + 'px', transform: 'translate(-50%, -50%) rotate(' + rot + 'deg)', opacity: 1 },
              { left: start.x + 'px', top: start.y + 'px', transform: 'translate(-50%, -50%) rotate(' + (rot + 180) + 'deg)', opacity: 0.25 },
            ], { duration: 1750, fill: 'forwards' });
            removeLater(plane, 1900);
          }, launch ? 180 : 500);
        }, arrive);
      }
    });
  }

  function impactFeedback(shot) {
    if (shot.missileLost) return [B.SKILLS[shot.skill]?.missile === 'lock' ? '丢锁' : '未发现目标','zero'];
    if (shot.intercepted && B.SKILLS[shot.skill]?.missile) return ['被拦截','down'];
    if (shot.intercepted) return ['击落','down'];
    if (shot.gunMiss) return ['未命中','miss'];
    if (shot.exploded || shot.selfDestruct) return ['自爆','zero'];
    if (shot.dud) return ['哑弹','dud'];
    if (!shot.hit) return null;
    if (shot.dmg > 0) return ['-' + shot.dmg,'damage'];
    return shot.armorBlocked ? ['未击穿','armor'] : ['无伤害','zero'];
  }

  // 仅解释已有结算结果，不把低口径炮本身的零伤害算作装甲拦截。
  function gunImpactResult(shot) {
    if (!B.SKILLS[shot.skill]?.gun) return '';
    if (shot.gunMiss) return '未命中';
    if (!shot.hit) return '';
    if (shot.armorBlocked) return '命中 · 未击穿';
    if (!shot.dmg) return '命中 · 无伤害';
    return B.fleetDef(shot.ship)?.tags?.includes('装甲') ? '命中 · 击穿' : '命中';
  }

  function showImpact(point,shot) {
    const feedback = impactFeedback(shot);
    if (!point || !feedback || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const label = document.createElement('span');
    label.className = 'impact-label impact-' + feedback[1];
    const result = gunImpactResult(shot);
    if (result) {
      label.classList.add('gun-impact');
      label.textContent = shot.dmg > 0 ? feedback[0] : '0';
      const detail = document.createElement('small');
      detail.textContent = result;
      label.appendChild(detail);
    } else label.textContent = feedback[0];
    const layer = airLayer();
    const slot = Math.round(point.x) + ',' + Math.round(point.y);
    const busy = new Set(Array.from(layer.querySelectorAll('[data-impact="' + slot + '"]'),el=>Number(el.dataset.lane)));
    let lane = 0;
    while (busy.has(lane)) lane++;
    label.dataset.impact = slot;
    label.dataset.lane = lane;
    const gap = result ? 74 : 32;
    label.style.left = point.x + [0,-gap,gap][lane % 3] + 'px';
    label.style.top = point.y - (result ? 38 : 22) * Math.floor(lane/3) - (lane % 3 ? 15 : 0) + 'px';
    layer.appendChild(label);
    label.animate([
      {transform:'translate(-50%,-50%)', opacity:1},
      {transform:'translate(-50%,-125%)', opacity:1, offset:0.65},
      {transform:'translate(-50%,-180%)', opacity:0}
    ], {duration:1000, fill:'forwards'});
    removeLater(label, 1050);
  }

  function showTrailImpacts(grid, shots, id) {
    shots.forEach(s => {
      if (s.actionId !== id || !isTorpedoSkillKey(s.skill) || !impactFeedback(s)) return;
      const delay = Math.max(0,(s.path?.length || 1)-1) * 110;
      setTimeout(() => showImpact(cellCenter(grid,s.r,s.c),s),delay);
    });
  }

  function animateIncomingGun(shots) {
    if (!shots || !shots.length) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const incoming = shots.filter(function (s) {
      return s && !s.selfFire && s.by !== mySide() && (B.SKILLS[s.skill]?.gun || B.SKILLS[s.skill]?.missile);
    });
    if (!incoming.length) return;
    if (!S.animatedIncoming) S.animatedIncoming = {};
    const last = incoming[incoming.length - 1];
    const aid = last.actionId || ('incoming-' + incoming.length + '-' + last.r + '-' + last.c);
    if (S.animatedIncoming[aid]) return;
    S.animatedIncoming[aid] = true;
    const group = last.actionId ? incoming.filter(function (s) { return s.actionId === last.actionId; }) : [last];
    const grid = $('#ownGrid');
    const enemyGrid = $('#enemyGrid');
    if (!grid || !enemyGrid) return;
    const start = seaCenter(enemyGrid);
    const layer = airLayer();
    group.forEach(function (shot, i) {
      const end = cellCenter(grid, shot.r, shot.c);
      if (!end) return;
      const token = document.createElement('span');
      token.className = 'shell-token';
      if (B.SKILLS[shot.skill]?.missile) token.classList.add('missile-token');
      else token.style.background = '#ffb36b';
      token.style.boxShadow = '0 0 8px rgba(255, 150, 90, 0.8)';
      layer.appendChild(token);
      const angle = Math.atan2(end.y - start.y, end.x - start.x) * 180 / Math.PI;
      token.animate([
        { transform: 'translate(' + start.x + 'px,' + start.y + 'px) rotate(' + (angle + 90) + 'deg) scale(0.7)', opacity: 0 },
        { transform: 'translate(' + ((start.x + end.x) / 2) + 'px,' + ((start.y + end.y) / 2) + 'px) rotate(' + (angle + 90) + 'deg) scale(1.25)', opacity: 1, offset: 0.55 },
        { transform: 'translate(' + end.x + 'px,' + end.y + 'px) rotate(' + (angle + 90) + 'deg) scale(0.8)', opacity: 0.9 },
      ], { duration: 720, delay: i * 90, fill: 'forwards' });
      setTimeout(function () {
        if (!shot.gunMiss && !shot.missileLost && !shot.intercepted) airBurst(layer, end);
        showImpact(end,shot);
      }, 720 + i * 90);
      removeLater(token, 900 + i * 90);
    });
  }

  function animateGunVolley(shots) {
    if (!shots || !shots.length) return;
    const own = shots.filter(function (s) { return s && (s.by === mySide() || s.selfFire); });
    if (!own.length) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const last = own[own.length - 1];
    if (!B.SKILLS[last.skill]?.gun && !B.SKILLS[last.skill]?.missile) return;
    const aid = last.actionId || ('legacy-' + own.length + '-' + last.r + '-' + last.c);
    if (S.animatedActions && S.animatedActions[aid]) return;
    if (!S.animatedActions) S.animatedActions = {};
    S.animatedActions[aid] = true;
    const group = last.actionId
      ? own.filter(function (s) { return s.actionId === last.actionId; })
      : [last];
    const ship = (S.board || []).find(function (s) { return s.key === last.attacker; });
    const ownGrid = $('#ownGrid');
    const enemyGrid = $('#enemyGrid');
    const targetGrid = last.selfFire ? ownGrid : enemyGrid;
    let start = ship ? shipCenter(ownGrid, ship) : null;
    if (last.skill === 'deckGun' && subByKey(mySide(),last.attacker)) {
      start = cellCenter(enemyGrid,...subBow(subByKey(mySide(),last.attacker)));
    }
    if (!start) {
      // 负伤冲锋后的哥伦比亚号是“突入舰”，不在 S.board 里，炮击动画要从它在敌方海域的位置起飞。
      const raider = S.game && S.game.raiders && S.game.raiders[mySide()];
      if (raider && raider.key === last.attacker) start = cellCenter(enemyGrid, raider.r, raider.c);
    }
    if (!start || !targetGrid) return;

    const layer = airLayer();
    group.forEach(function (shot, i) {
      const end = cellCenter(targetGrid, shot.r, shot.c);
      if (!end) return;
      const token = document.createElement('span');
      token.className = B.SKILLS[shot.skill]?.missile ? 'shell-token missile-token' : 'shell-token';
      layer.appendChild(token);
      const angle = Math.atan2(end.y - start.y, end.x - start.x) * 180 / Math.PI;
      const rot = angle + 90;
      const midX = (start.x + end.x) / 2;
      const midY = (start.y + end.y) / 2;
      const anim = token.animate([
        {
          transform: 'translate(' + start.x + 'px,' + start.y + 'px) rotate(' + rot + 'deg) scale(0.7)',
          opacity: 0.55,
        },
        {
          transform: 'translate(' + midX + 'px,' + midY + 'px) rotate(' + rot + 'deg) scale(1.55)',
          opacity: 1,
          offset: 0.5,
        },
        {
          transform: 'translate(' + end.x + 'px,' + end.y + 'px) rotate(' + rot + 'deg) scale(0.85)',
          opacity: 0.95,
        },
      ], {
        duration: 1200,
        delay: i * 120,
        easing: 'linear',
        fill: 'forwards',
      });
      anim.onfinish = function () {
        token.remove();
        showImpact(end,shot);
      };
    });
  }

  function battleShipName(def) {
    if (!def) return '';
    const cat = (B.SHIP_CATEGORIES || []).find(function (c) { return c.key === def.category; });
    return def.name + (cat ? '·' + cat.name : '');
  }

  function battleShipNameByKey(key, fallback) {
    const def = key ? B.fleetDef(key) : null;
    return def ? battleShipName(def) : (fallback || '');
  }

  /* 灰色幽灵的卡片：企业号被击沉后，原位置改成复活倒计时，倒计时结束变成可点击的“可重新放置”。 */
  function ghostFleetBar(def, ghost) {
    const remain = Math.max(0, Math.ceil((Number(ghost.readyAt) - Number(S.game.turnCount || 0)) / 2));
    const ready = remain <= 0;
    const bar = document.createElement('div');
    bar.className = 'fleet-bar is-ghost' + (ready ? ' is-ghost-ready' : '');
    bar.dataset.ship = def.key;
    bar.title = 'CV-6 企业号 · 灰色幽灵' + (ready
      ? '：已就绪，点击卡片后在我方海域选位置'
      : '：还需 ' + remain + ' 个自己的回合');

    const klass = document.createElement('div');
    klass.className = 'fleet-bar-class';
    klass.textContent = 'CV-6 企业号';
    bar.appendChild(klass);

    const top = document.createElement('div');
    top.className = 'fleet-bar-top';
    const name = document.createElement('span');
    name.className = 'fleet-bar-name';
    name.textContent = ready ? '可重新放置' : '复活倒计时';
    const hp = document.createElement('span');
    hp.className = 'fleet-bar-hp';
    hp.textContent = ready ? '就绪' : remain + ' 回合';
    top.appendChild(name);
    top.appendChild(hp);
    bar.appendChild(top);

    const track = document.createElement('div');
    track.className = 'fleet-bar-track';
    const fill = document.createElement('i');
    fill.className = 'fleet-bar-fill is-ghost' + (ready ? ' is-ready' : '');
    fill.style.width = (ready ? 100 : Math.max(0,
      Math.round((GHOST_REVIVE_TURNS - remain) / GHOST_REVIVE_TURNS * 100))) + '%';
    track.appendChild(fill);
    bar.appendChild(track);
    return bar;
  }

  function renderFleetBars(el, fleet, damage, activeKey, selectable, coolSet) {
    if (!el) return;
    const dmg = damage || {};
    el.innerHTML = '';
    const ghost = S.game && S.game.ghost && S.game.ghost[mySide()];
    const myRaider = S.game && S.game.raiders && S.game.raiders[mySide()];
    (fleet || []).forEach(function (def) {
      // 灰色幽灵：企业号被击沉后，原位换成复活倒计时卡片，而不是整张卡片消失。
      if (ghost && ghost.ship === def.key) {
        el.appendChild(ghostFleetBar(def, ghost));
        return;
      }
      let maxHp = def.hp || def.len;
      let taken = Math.min(maxHp, Math.max(0, Number(dmg[def.key]) || 0));
      if (S.game.conceded === mySide() || (def.category === 'submarine' && subLost(mySide(),def.key))) taken = maxHp;
      if (def.category==='submarine' && subByKey(mySide(),def.key)) taken=maxHp-subByKey(mySide(),def.key).hp;
      let remain = maxHp - taken;
      if (myRaider && myRaider.key === def.key) {
        maxHp = Math.max(1, Number(myRaider.maxHp) || maxHp);
        remain = Math.max(0, Math.min(maxHp, Number(myRaider.hp) || 0));
        taken = maxHp - remain;
      }
      const ratio = maxHp ? remain / maxHp : 0;

      const bar = document.createElement('div');
      const isActive = activeKey === def.key;
      const isCooling = !!(coolSet && coolSet.has(def.key));
      const isFixed = (S.board || []).some(function (s) { return s.key === def.key && s.fixed; });
      const isStunned = shipStunned(mySide(), def.key);
      const actNow = (S.game && S.game.phase === 'battle' && S.game.turn === mySide() && S.screen === 'battle')
        ? actionableShipKeys(mySide()) : [];
      const isActionable = actNow.length === 1 && actNow[0] === def.key;
      bar.className = 'fleet-bar' + (remain <= 0 ? ' is-sunk' : '') +
        (isActive ? ' is-active' : '') +
        (isCooling ? ' is-cooling' : '') +
        (isStunned ? ' is-stunned' : '') +
        (isActionable ? ' is-actionable' : '') +
        ((selectable && remain > 0) || isFixed ? ' is-selectable' : '');
      bar.dataset.ship = def.key;
      const auxiliary=!B.countsForVictory(def);
      bar.title = battleShipName(def) + '（' + def.className + '） HP ' + remain + '/' + maxHp +
        (auxiliary?' · 不计入胜负判定':'') +
        (isCooling ? ' · 冷却中' : '') +
        (isStunned ? ' · 被压制' : '') +
        ((selectable && remain > 0) || isFixed ? ' · 点击查看技能' : '');

      const klass = document.createElement('div');
      klass.className = 'fleet-bar-class';
      const boatLabel = def.category === 'submarine' && ownSubLabel(def.key);
      klass.textContent = boatLabel && boatLabel !== '潜艇' ? boatLabel : def.className;
      if (auxiliary) {
        const mark=document.createElement('span');
        mark.className='fleet-aux-mark';
        mark.textContent='◇';
        mark.title='非主力舰 · 不计入胜负判定';
        klass.prepend(mark);
      }
      if (auxiliary && remain <= 0) klass.append(' · 已沉没');
      bar.appendChild(klass);

      const top = document.createElement('div');
      top.className = 'fleet-bar-top';
      const name = document.createElement('span');
      name.className = 'fleet-bar-name';
      name.textContent = battleShipName(def);
      const hp = document.createElement('span');
      hp.className = 'fleet-bar-hp';
      hp.textContent = remain + '/' + maxHp;
      top.appendChild(name);
      top.appendChild(hp);

      const track = document.createElement('div');
      track.className = 'fleet-bar-track';
      const fill = document.createElement('i');
      fill.className = 'fleet-bar-fill' +
        (ratio <= 0.25 ? ' is-low' : ratio <= 0.5 ? ' is-mid' : '');
      fill.style.width = Math.round(ratio * 100) + '%';
      track.appendChild(fill);

      bar.appendChild(top);
      bar.appendChild(track);
      el.appendChild(bar);
    });
  }

  function shipCanUseSkills(shipKey, skillKey) {
    const def = B.fleetDef(shipKey);
    if (!def) return false;
    if (shipStunned(mySide(), shipKey)) return false;
    if (def.category === 'submarine' && !subByKey(mySide(),def.key)) return false;
    if (S.game && S.game.raiders && S.game.raiders[mySide()] &&
      S.game.raiders[mySide()].key === shipKey) return true;
    const foeShots = (S.game.shots || []).filter(function (s) { return s.by !== mySide(); });
    const sunk = B.sunkKeys(S.board || [], foeShots);
    if (!sunk.has(shipKey)) return true;
    // 科罗拉多号固定炮台：被击毁后仍可发动主炮。
    return !!((def.skills || []).indexOf('fixedBattery') >= 0 && skillKey === 'coloradoGun');
  }

  /** 现在潜艇有没有可走的格子（移动力内、不出界、不压己方舰）。 */
  function subMoveAvailableNow() {
    const sub = selectedSub();
    if (!sub || !sub.canMove) return false;
    const map = S.mode === 'solo' ? subLegalMoves(subBoardFor(sub.owner), sub) : subMoveCandidates(sub);
    return Object.keys(map).length > 0;
  }

  function openShipSkills(def, x, y) {
    if (def?.key==='inazuma' && S.game?.battleships?.[mySide()]?.structureLost) def={...def,hp:3};
    if (!def) return;
    if (S.torpedoMovePending && subMoveAvailableNow()) {
      toast('鱼雷已发射！请先点击高亮格子移动潜艇（移动力范围内）', true);
      return;
    }
    if (stunnedNow()) {
      toast('被杜立特空袭压制，本回合空过', true);
      return;
    }
    if (shipStunned(mySide(), def.key)) {
      toast('该舰被压制，本回合无法使用技能', true);
      return;
    }
    if (S.game && S.game.phase === 'battle' && S.game.turn === mySide() && actedShips(mySide())[def.key]) {
      toast('该舰本回合已经行动过', true);
      return;
    }
    if (!shipCanUseSkills(def.key, 'coloradoGun')) {
      toast('该舰已沉没，无法发动技能', true);
      return;
    }
    if (Number.isFinite(x) && Number.isFinite(y)) skillPopoverPoint = { x: x, y: y };
    const list = $('#skillDialogList');
    const title = $('#skillDialogTitle');
    if (!list || !title) return;

    const me = mySide();
    const foeShots = S.game.shots.filter(function (s) { return s.by !== me; });
    const taken = Math.min(def.hp || def.len, (B.damageByShip(S.board || [], foeShots)[def.key] || 0));
    const hp = subByKey(me,def.key)?.hp ?? ((def.hp || def.len) - taken);
    const cooling = cooldownSet(me).has(def.key);
    const diving = isDiving(me, def.key);
    const guarding = !!(guardState(me) && guardState(me).ship === def.key);
    const skillDone = actionUsed(me, 'skill');
    const refitting = refitLocked(me);
    const diveLocked = !subByKey(me,def.key)?.exposed;
    const canAct = S.game.phase === 'battle' && S.game.turn === me &&
      !S.pending && !S.actionPending && !opponentOffline();

    title.textContent = def.category === 'submarine' ? def.name + '·' + ownSubLabel(def.key) : battleShipName(def);
    $('#skillCodex').onclick = function () { openShipCodex(def); };
    list.innerHTML = '';

    const info = document.createElement('div');
    info.className = 'skill-dialog-ship';
    info.textContent = 'HP ' + hp + ' / ' + (def.hp || def.len) +
      (refitting ? ' · 最上级换装，本回合只能移动' : '') +
      (B.rudderLocked(S.game, me, def.key) ? ' · 命中舵机：本回合无法移动' : '') +
      (def.key === 'illustrious' && S.game.carrierUses && S.game.carrierUses[me].unsinkable &&
        !foeShots.some(s => s.shieldUsed) ? ' · 不沉之舰已生效' : '') +
      (def.key === 'indomitable' ? (taken >= 5 || foeShots.some(s => s.escortEnded) ? ' · 船团护航已失效' : ' · 船团护航生效中') : '') +
      (lateArrivalLocked(def.key) ? ' · 生不逢时：第 6 个己方回合解锁技能和移动' : '') +
      (S.game.battleships?.[me]?.['pacific:'+def.key] ? ' · 太平洋第一枪 · 下次攻击伤害 +1' : '') +
      (guarding ? ' · 死战中' : '') +
      (diving ? ' · 下潜中' : '') +
      (cooling ? ' · 技能冷却中' : '') + (skillDone ? ' · 本回合技能已用' : '') +
      (def.key === 'maryland' && S.game.fightMary && S.game.fightMary[me]
        ? ' · 好斗玛丽已触发' : '');
    const boat = subByKey(me,def.key);
    const directionsHeard=passiveContacts(me).bearings.get(def.key);
    if (def.skills.includes('jointHunt')) info.textContent+=' · 联合猎潜剩余 '+Math.max(0,2-(S.game.scoutUses?.[me+'/'+def.key+'/jointHunt']||0))+' 次';
    if (directionsHeard) info.textContent+=' · 水听方位 '+[...directionsHeard].join('、');
    if (boat?.key === def.key) {
      info.textContent+=surfaced(boat)?' · 水面航行':' · 水下航行';
      if (def.batteryPack) info.textContent+=' · 电量 '+boatPower(boat)+' / '+def.batteryPack.capacity;
      if (def.underwater) {
        if (def.underwater.nuclear) info.textContent+=' · 核动力';
        info.textContent+=' · '+noiseNames[boatNoise(boat,S.game.turnCount-(S.game.sim?ROUND_TICKS:0))];
      }
      const load = matchSkill(def, B.SKILLS.singleTorpedo);
      if (load.ammo) info.textContent += ' · 鱼雷 ' + subAmmoLeft(me, def, load.ammo) + ' / ' + load.ammo;
      const directions = subBearings(boat);
      if (directions.length) info.textContent += ' · 监听方位：' + directions.join('、');
      if (subHas(boat,'listening') && listeningPaused(boat)) info.textContent += ' · 监听暂停';
      if (subConcealed(boat)) {
        if (ambushReady(boat)) info.textContent += ' · 伏击就绪';
        if (subHas(boat,'hiddenAim')) info.textContent += ' · 隐蔽瞄准生效';
      } else info.textContent += subVisible(boat) ? ' · 位置暴露' : ' · 大致位置暴露';
    }
    const ownShip = S.board?.find(s => s.key === def.key);
    if (ownShip?.escapeUntil >= S.game.turnCount) info.textContent += ' · 烟幕脱离生效中';
    const smokeUntil = ownShip?.smokeUntil;
    if (smokeUntil >= S.game.turnCount) {
      info.textContent += ' · 烟幕掩护剩余 ' + (1 + Math.floor((smokeUntil-S.game.turnCount)/2)) + ' 个敌方回合';
    }
    list.appendChild(info);

    if (underTruce(me,def.key)) info.textContent+=' · 马耳他停战生效中，仅可移动';
    if (def.key==='princeOfWales' && battleMoveEnabled()) info.textContent+=' · 平移消耗 4 点行动点';
    if (grounded(me,def.key)) info.textContent+=' · 已搁浅，仅保留常规主炮';
    if (def.key==='richelieu' && modernizing(me)) info.textContent+=' · 改装中，剩余 '+(battleships(me).refit+6-bigRound())+' 回合（含本回合）';
    if (def.key==='richelieu' && modernized(me)) info.textContent+=' · 改装完成，主炮 5 发，密集防空 25%';
    if (def.key==='shinano') info.textContent+=' · 损管缺陷 '+(battleships(me).defects||0)+' 层';
    if (def.key==='honolulu') info.textContent+=' · 已恢复 '+(battleships(me).minorHeals||0)+'/3';
    if (def.key==='takao' && battleships(me).floatingAA) info.textContent+=' · 防空浮炮台已启用';
    if (def.key==='vanguard') info.textContent+=' · 一炮未发，主炮每发增伤 '+(battleships(me).unfired||0);
    if (def.key==='nassau' && S.game.nightRaid?.[me]) info.textContent+=' · 已突入敌方海域，撞中敌舰前只能移动';
    const skills = battleSkills(me, def);
    if (skills.includes('parallelCover')) {
      info.textContent += ' · 并列掩护剩余 ' + skillLeft(me, def, 'parallelCover') + ' 次';
    }
    const airState = carrierState(S.game, me, def.key);
    const wing=B.fighterStatus(def.key,me,S.game.shots,S.game.turnCount);
    if (wing) info.textContent+=' · '+wing.weaponName+' · 巡逻 '+wing.left+'/'+wing.size+' 架'+
      (wing.cooldown?' · '+wing.cooldown+' 回合后补齐':' · 护航 '+escortCountText(wing)+' 架');
    if (def.key==='cabot' && cabotPatrolActive(me)) {
      const rounds=Math.floor((S.game.cabotPatrol[me]-S.game.turnCount)/ROUND_TICKS)+1;
      info.textContent+=' · 空战王牌 +'+B.SKILLS.cabotPatrol.planes+' 架（剩 '+rounds+' 回合）';
    }
    if (airState.escort || airState.reserve || airState.split || airState.readyPlanes) {
      const status = document.createElement('div');
      status.textContent = [airState.escort && '护航机待命', airState.reserve && '下次轰炸 +1 架',
        airState.readyPlanes && ('已储备 ' + airState.readyPlanes + ' 架，下次出动 ' + (4 + airState.readyPlanes) + ' 架，可分攻'),
        airState.split && '下次轰炸可分投'].filter(Boolean).join(' · ');
      list.appendChild(status);
    }
    if (skills.includes('fireDirector') && movedShort(me, def.key)) {
      const source = S.board.find(s => s.key === def.key);
      const label = document.createElement('label');
      label.textContent = '本回合火控分配 · 主炮散布 −1';
      const select = document.createElement('select');
      select.className = 'skill-dialog-btn';
      select.add(new Option('本舰精射', def.key));
      const sunk = B.sunkKeys(S.board, foeShots);
      for (const ally of S.board) {
        const other = B.fleetDef(ally.key);
        if (ally === source || ally.ghost || sunk.has(ally.key) || actedShips(me)[ally.key] ||
            !other?.skills.some(k => B.SKILLS[k]?.gun && !B.SKILLS[k].passive)) continue;
        select.add(new Option(battleShipName(other) + ' · ' + B.coord(ally.r, ally.c), ally.key));
      }
      select.disabled = !source || !canAct || skillDone || refitting || source.directorTurn === S.game.turnCount;
      if (source?.directorTurn === S.game.turnCount) select.value = source.directorTarget;
      select.onchange = function () {
        if (select.disabled || S.game.turn !== me) return;
        source.directorTurn = S.game.turnCount;
        source.directorTarget = select.value;
        select.disabled = true;
      };
      label.appendChild(select);
      list.appendChild(label);
    }
    if (skills.includes('escortCommand') || skills.includes('assignedEscort') || skills.includes('escortSonar')) {
      const escort = S.board.find(s => s.key === def.key);
      const sunk = B.sunkKeys(S.board, foeShots);
      const targets = S.board.filter(s => s !== escort && !s.ghost && !sunk.has(s.key));
      if (escort && targets.length) {
        const label = document.createElement('label');
        label.textContent = skills.includes('escortSonar')?'伴随声呐 · 下回合报告方位':skills.includes('assignedEscort') ? '指定护航（拦截率 20%）' : '重点护航（拦截率 40%）';
        const select = document.createElement('select');
        select.className = 'skill-dialog-btn';
        select.add(new Option('选择友舰 · 不消耗技能点', ''));
        for (const target of targets) {
          const name = battleShipName(B.fleetDef(target.key));
          select.add(new Option(name + ' · ' + (target.r + 1) + ',' + (target.c + 1), target.key));
        }
        select.value = targets.some(t => t.key === escort.escortTarget) ? escort.escortTarget : '';
        select.disabled = !canAct || refitting || escort.escortTurn === S.game.turnCount;
        select.onchange = function () {
          if (!select.value || S.game.turn !== me || escort.escortTurn === S.game.turnCount) return;
          escort.previousEscort=escort.escortTarget;
          escort.escortTarget = select.value;
          escort.escortTurn = S.game.turnCount;
          select.disabled = true;
          saveBoard();
        };
        label.appendChild(select);
        list.appendChild(label);
      }
    }
    skills.forEach(function (skillKey) {
      const sk = B.SKILLS[skillKey];
      if (!sk || sk.passive || sk.auto || sk.reaction) return;
      const left = skillLeft(me, def, skillKey);
      const cdLeft = skillCooldownLeft(me, def.key, skillKey);
      const freeScout = freeDeckScout(me,def.key,skillKey);
      const joint=jointOrder(def.key,skillKey);
      const freeFight = !!joint || freeHonorSkill(me,def.key,skillKey);
      const disabled = isSkillDisabled(me, def.key, skillKey);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'skill-dialog-btn';
      const tbd = false;
      let sortieTarget, option;
      if (skillKey==='sacrifice') {
        sortieTarget=document.createElement('select');
        sortieTarget.className='skill-dialog-btn';
        sortieTarget.setAttribute('aria-label','复活目标');
        for (const ally of wreckTargets(me)) sortieTarget.add(new Option(ally.name+' · 恢复 '+Math.ceil(ally.hp/3)+' 点',ally.key));
        if (!sortieTarget.length) sortieTarget.add(new Option('暂无已沉没的友舰',''));
        list.appendChild(sortieTarget);
      }
      if (skillKey === 'escortFlight' || skillKey === 'aswPatrol') {
        sortieTarget = document.createElement('select');
        sortieTarget.className = 'skill-dialog-btn';
        sortieTarget.setAttribute('aria-label', sk.name + '目标');
        const sunk = B.sunkKeys(S.board, foeShots);
        for (const ship of S.board) {
          const ally = B.fleetDef(ship.key);
          if (!ally || ship.ghost || sunk.has(ship.key) || ship.key === def.key) continue;
          if (skillKey === 'escortFlight' && (ally.category !== 'carrier' || carrierState(S.game, me, ship.key).escort)) continue;
          sortieTarget.add(new Option(battleShipName(ally) + ' · ' + B.coord(ship.r, ship.c), ship.key));
        }
        if (!sortieTarget.length) sortieTarget.add(new Option('暂无可选友舰', ''));
        list.appendChild(sortieTarget);
      }
      const store = skillKey === 'sableBomb' && !airState.reserve;
      if (store || canSplitStrike(skillKey,airState)) {
        const label = document.createElement('label');
        option = document.createElement('input');
        option.type = 'checkbox';
        label.append(option, store ? ' 本轮少派 1 架，留给下轮轰炸' :
          skillKey === 'stLouisGun' ? ' 分区压制 · 依次选择两个已发现目标（4 发＋3 发）' :
          skillKey === 'forrestalBomb' ? ' 多波次空袭 · 首处 3 架，第二处 ' + (1 + airState.readyPlanes) + ' 架' :
          ' 分队轰炸 · 依次点击两个已发现目标');
        list.appendChild(label);
      }
      btn.disabled = refitting || !canAct || cdLeft > 0 || diving || guarding ||
        (sortieTarget && !sortieTarget.value) || (['deckRepair','damageRepair'].includes(skillKey) && !taken) ||
        (skillDone && !freeFight && !freeScout && skillKey !== 'damageRepair') || left <= 0 || disabled ||
        (skillKey === 'dive' && diveLocked);
      btn.innerHTML = '<span><b>' + matchSkill(def,sk).name + (freeScout ? ' · 免技能点（剩 ' + (2 - (airState.scheduled || 0)) + ' 次）' : '') + '</b><small>' + currentGunReachText(def, skillKey) + battleSkillDesc(def, sk) + '</small></span>' +
        '<small>' + (disabled ? (lateArrivalLocked(def.key) ? '第 6 回合解锁' : '已禁用') : (skillKey === 'dive' && diveLocked ? '未暴露' :
          (tbd ? '机制待定' : (cdLeft > 0 ? '冷却 ' + cdLeft : '剩 ' + (left === Infinity ? '∞' : left))))) + '</small>';
      if (left===0 && skillKey==='subPing') btn.lastElementChild.textContent='电量不足';
      if (skillKey==='dive' && boat && !subMoveRangeOf(boat)) {
        btn.disabled=true;
        btn.lastElementChild.textContent='电量不足';
      }
      if (joint) btn.querySelector('b').textContent+=' · 联合猎潜（搜索成功时免费）';
      if (relaySource(me,def,skillKey) && depthRange(def,skillKey)>matchSkill(def,sk).range)
        btn.querySelector('b').textContent+=' · 声呐接力 '+depthRange(def,skillKey)+' 格';
      btn.addEventListener('click', function () {
        if (skillKey === 'smokeEscape') {
          closeDialog('skillDialog');
          useSmokeEscape(def.key);
          return;
        }
        if (skillKey === 'damageRepair') {
          closeDialog('skillDialog');
          useDamageRepair(me, def.key);
          return;
        }
        if (skillKey==='sacrifice') {
          closeDialog('skillDialog');
          return recordOrder({own:true,attacker:def.key,skill:skillKey,target:sortieTarget.value});
        }
        if (sortieTarget || skillKey === 'deckRepair') {
          closeDialog('skillDialog');
          useCarrierSupport(def.key, skillKey, sortieTarget?.value);
          return;
        }
        if (skillKey === 'mogamiRefit') {
          closeDialog('skillDialog');
          useMogamiRefit(def.key);
          return;
        }
        if (skillKey === 'cabotPatrol') {
          closeDialog('skillDialog');
          useCabotPatrol(def.key);
          return;
        }
        if (skillKey === 'homeBombard') {
          closeDialog('skillDialog');
          useHomeBombard(def.key);
          return;
        }
        if (skillKey === 'luckyShip') {
          closeDialog('skillDialog');
          useLuckyShip(def.key);
          return;
        }
        if (skillKey === 'lastCrane') {
          closeDialog('skillDialog');
          useLastCrane(def.key);
          return;
        }
        if (skillKey === 'unsinkable' || skillKey === 'fullRepair') {
          closeDialog('skillDialog');
          useCarrierSupport(def.key, skillKey);
          return;
        }
        if (skillKey === 'survival') {
          closeDialog('skillDialog');
          useSurvival(def.key);
          return;
        }
        if (skillKey === 'tigerEnd') {
          closeDialog('skillDialog');
          useTigerEnd(def.key);
          return;
        }
        if (skillKey === 'decoy') {
          closeDialog('skillDialog');
          useDecoy(def.key);
          return;
        }
        if (skillKey==='nightRam') return aimNightRam();
        if (skillKey==='fireFirst') {
          closeDialog('skillDialog');
          return recordOrder({own:true,attacker:def.key,skill:skillKey,free:true,released:true});
        }
        if (['modernize','beachShip','floatingAA','narrowEscape'].includes(skillKey)) {
          closeDialog('skillDialog');
          return recordOrder({own:true,attacker:def.key,skill:skillKey});
        }
        if (skillKey==='malta') {
          closeDialog('skillDialog');
          return recordOrder({own:true,attacker:def.key,skill:skillKey});
        }
        if (skillKey === 'finalDeclaration') {
          closeDialog('skillDialog');
          activateFinalDeclaration();
          return;
        }
        S.activeShip = def.key;
        S.armedSkill = def.key;
        S.armedSkillId = skillKey;
        S.torpedoEntryRow = null;
        S.skillBranch = option?.checked ? (store ? 'reserve' : 'split') : '';
        if (def.key==='mogami' && skillKey==='airScout3cd2') S.skillBranch='split';
        if (def.key==='desmoines' && skillKey==='desmoinesGun' && fireFirstReady(me)) S.skillBranch='split';
        S.subMoveMode = false;
        S.shipMoveMode = false; S.shipMoveKey = '';
        S.depthMode = false;
        S.depthShip = '';
        if (skillKey === 'dive') {
          closeDialog('skillDialog');
          useDive(def.key);
          return;
        }
        if (skillKey === 'woundedCharge') {
          closeDialog('skillDialog');
          useWoundedCharge(def.key);
          return;
        }
        if (sk.depth) {
          closeDialog('skillDialog');
          enterDepthCharge(def.key,skillKey);
          return;
        }
        if (skillKey === 'rapidRepair') {
          closeDialog('skillDialog');
          useRapidRepair(def.key);
          return;
        }
        if (skillKey === 'johnston') {
          closeDialog('skillDialog');
          useGuard(def.key);
          return;
        }
        closeDialog('skillDialog');
        renderBattle();
      });
      if (skillKey===def.batteryPack?.charge) {
        // 复用行动限制和确认流程，入口并入电量栏，不占一张技能卡。
        if (!boat) return;
        const gain=Math.min(sk.recharge??Infinity,def.batteryPack.capacity-boatPower(boat));
        btn.className='btn btn-mini btn-secondary';
        btn.disabled ||= !!actedShips(me)[def.key];
        btn.textContent=gain>0?sk.name+' +'+gain+' · 1 技能点':'电量已满';
        btn.title=sk.desc;
        info.append(' ',btn);
      } else list.appendChild(btn);
    });

    // 移动：放在技能列表最下面（点击进入移动模式）；休闲模式（旧玩法）没有这个入口
    if (battleMoveEnabled() && !grounded(me,def.key)) (function () {
      const fast = def.skills.includes('fastManeuver');
      const mvCost = Math.min(fastMoveCost(def, 1), B.moveCostOf(def));
      const mvActed = !!actedShips(me)[def.key] || movedShort(me, def.key);
      const mvBtn = document.createElement('button');
      mvBtn.type = 'button';
      mvBtn.className = 'skill-dialog-btn skill-dialog-move';
      if (def.category === 'submarine') {
        // 潜艇走自己原来的移动流程（S.subs，不占行动点）
        mvBtn.disabled = !canAct || mvActed;
        mvBtn.innerHTML = '<span><b>移动</b><small>点击高亮格子，把潜艇移动到移动力范围内（不消耗行动点，也不消耗技能点）</small></span>' +
          '<small>耗 0 点</small>';
        if (def.batteryPack && boat?.key===def.key) {
          const range=subMoveRangeOf(boat);
          mvBtn.disabled ||= !range;
          mvBtn.querySelector('small').textContent=range?'按实际移动距离耗电，不消耗行动点或技能点。':
            '电量耗尽，请使用'+B.SKILLS[def.batteryPack.charge].name+(skills.includes('surfaceWatch')?'或上浮观察':'')+'。';
          mvBtn.lastElementChild.textContent=range?'最远 '+range+' 格':'电量不足';
        }
        mvBtn.addEventListener('click', function () { closeDialog('skillDialog'); enterSubMove(def.key); });
      } else {
        const mvPts = shipMovePowerOf(def);
        const mvAp = apOf(me);
        mvBtn.disabled = !canAct || !mvPts || mvActed || mvAp < mvCost;
        mvBtn.innerHTML = '<span><b>移动</b><small>把「' + def.name + '」移动到 ' + mvPts +
          ' 格内的位置（消耗 ' + mvCost + ' 点行动点；移动后本回合不能再行动）</small></span>' +
          '<small>' + (!mvPts ? '无法移动' : mvActed ? '本回合已行动' :
            mvAp < mvCost ? '行动点不足' : '耗 ' + mvCost + ' 点') + '</small>';
        if (def.skills.includes('sternFire')) {
          mvBtn.querySelector('small').textContent = '移动最多 ' + mvPts + ' 格，消耗 ' + mvCost + ' 点。向己方后场撤退后仍可开一次主炮。';
        } else if (def.skills.includes('shortMoveFire')) {
          mvBtn.querySelector('small').textContent = '移动最多 ' + mvPts + ' 格，消耗 ' + mvCost + ' 点。短移 1–2 格后仍可开主炮。';
        } else if (fast) {
          mvBtn.innerHTML = '<span><b>高速机动</b><small>移动 1–2 格消耗 2 点，仍可开主炮。移动 3–4 格消耗 ' + B.moveCostOf(def) + ' 点并结束本舰行动。</small></span>' +
            '<small>' + (mvActed ? '已移动' : mvAp < mvCost ? '行动点不足' : '按距离消耗') + '</small>';
        }
        if (def.key==='nassau' && S.game.nightRaid?.[me]) {
          mvBtn.innerHTML='<b>黑夜撞击 · 继续移动</b><small>在敌方海域移动，消耗 '+mvCost+' 点行动点。</small>';
          mvBtn.addEventListener('click',aimNightRam);
        } else mvBtn.addEventListener('click', function () { enterShipMove(def.key); });
      }
      list.appendChild(mvBtn);
    })();

    $('#skillDialog').dataset.intelViewer = def.key;
    openDialog('skillDialog');
    syncIntelViewer();
  }

  function renderSkillBar() {
    const el = $('#skillBar');
    const hint = $('#skillHint');
    if (!el) return;

    const aliveDefs = myAliveShips();
    const alive = new Set(aliveDefs.map(function (d) { return d.key; }));
    const active = (S.armedSkill && B.fleetDef(S.armedSkill)) || ensureActiveShip();
    const skillDone = actionUsed(mySide(), 'skill');
    const canUse = S.mode && S.game.phase === 'battle' &&
      S.game.turn === mySide() && !S.pending && !S.actionPending &&
      !opponentOffline() && !stunnedNow();

    if (S.armedSkill) {
      const armedDef = B.fleetDef(S.armedSkill);
      const armedSkill = S.armedSkillId || (armedDef && armedDef.skill);
      if (!armedDef || !alive.has(armedDef.key) ||
        (armedSkill && isSkillCooling(mySide(), armedDef.key, armedSkill)) ||
        (skillDone && !freeDeckScout(mySide(),armedDef.key,armedSkill) && !freeHonorSkill(mySide(),armedDef.key,armedSkill)) ||
        !armedSkill || skillLeft(mySide(), armedDef, armedSkill) <= 0) {
        S.armedSkill = null;
        S.armedSkillId = '';
        S.skillBranch = '';
      }
    }
    if (S.armedSkill && S.armedSkill !== S.activeShip) S.activeShip = S.armedSkill;

    el.innerHTML = '';
    const actedMap = actedShips(mySide());
    S.fleet.forEach(function (def) {
      const skillKey = def.skill || def.key;
      const sk = B.SKILLS[skillKey];
      if (!sk) return;
      const shipActedNow = !!actedMap[def.key];
      const cooling = isSkillCooling(mySide(), def.key, skillKey);
      const cdLeft = skillCooldownLeft(mySide(), def.key, skillKey);
      const sunk = !alive.has(def.key);
      const left = skillLeft(mySide(), def, skillKey);
      const armed = S.armedSkill === def.key;
      const isActive = active && active.key === def.key;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'skill-card' +
        (cooling ? ' is-cooling' : '') +
        (sunk ? ' is-sunk' : '') +
        (armed ? ' is-armed' : '') +
        (isActive ? ' is-active' : '');
      btn.dataset.skill = skillKey;
      btn.dataset.ship = def.key;
      btn.disabled = !canUse || lateArrivalLocked(def.key) || cooling || sunk || left <= 0 || (skillDone && !freeHonorSkill(mySide(),def.key,skillKey) && !freeDeckScout(mySide(),def.key,skillKey)) || shipActedNow;
      btn.title = def.name + ' · ' + matchSkill(def,sk).name + '：' + battleSkillDesc(def, sk) +
        ' · 剩余 ' + (left === Infinity ? '∞' : left) +
        (cooling ? '（冷却 ' + cdLeft + ' 回合）' : '') + (sunk ? '（已沉没）' : '');

      const ship = document.createElement('span');
      ship.className = 'skill-ship';
      ship.textContent = def.name;
      ship.title = def.className;
      const name = document.createElement('span');
      name.className = 'skill-name';
      name.textContent = matchSkill(def,sk).name;
      const desc = document.createElement('span');
      desc.className = 'skill-desc';
      desc.textContent = battleSkillDesc(def, sk);
      const state = document.createElement('span');
      state.className = 'skill-state';
      state.textContent = sunk ? '已沉没' : lateArrivalLocked(def.key) ? '第 6 回合解锁' : shipActedNow ? '本回合已行动' : cooling ? '冷却 ' + cdLeft : left <= 0 ? '次数用尽' :
        armed ? '已选择' : isActive ? '开火舰 · 剩' + (left === Infinity ? '∞' : left) :
          canUse ? '就绪 · 剩' + (left === Infinity ? '∞' : left) : '待命';

      btn.appendChild(ship);
      btn.appendChild(name);
      btn.appendChild(desc);
      btn.appendChild(state);
      el.appendChild(btn);
    });

    const apCardBox = $('#apCard');
    if (apCardBox) apCardBox.hidden = !battleMoveEnabled();
    const apNow = apOf(mySide());
    const apEl = $('#apStatus');
    if (apEl) apEl.textContent = String(apNow);
    // 对手剩余行动力不显示（信息保密）
    const apCardEl = $('#apCard');
    if (apCardEl) apCardEl.classList.toggle('is-low', apNow <= 0);
    // 技能点：每回合补满
    const spCardBox = $('#spCard');
    if (spCardBox) spCardBox.hidden = !(S.game && S.game.phase === 'battle');
    const spNow = spOf(mySide());
    const spEl = $('#spStatus');
    if (spEl) spEl.textContent = String(spNow);
    const spMax = $('#spMax');
    if (spMax) spMax.textContent = '/' + spLimit(mySide());
    const spCardEl = $('#spCard');
    if (spCardEl) spCardEl.classList.toggle('is-low', spNow <= 0);
    const endBtn = $('#btnEndTurn');
    if (endBtn) {
      endBtn.disabled = !canUse;
    }
    const rotateBtn = $('#btnRotateMove');
    if (rotateBtn) {
      const rogueReinforceArmed = !!(S.rogueCardArmed &&
        isReinforcement(rogueFindCard(mySide(), S.rogueCardArmed)));
      rotateBtn.hidden = !(S.shipMoveMode || S.subMoveMode || S.columbiaMoveMode || rogueReinforceArmed);
      rotateBtn.disabled = rotateBtn.hidden;
    }
    const subBtn = $('#btnSubMove');
    if (subBtn) {
      const mySub = selectedSub();
      subBtn.hidden = true;
      subBtn.disabled = !canUse || !mySub || !mySub.canMove || S.subMoveMode || !!(mySub && actedShips(mySide())[mySub.key]);
      subBtn.textContent = S.subMoveMode ? '选择终点…' : '移动潜艇';
    }
    const ghostBtn = $('#btnGhostRedeploy');
    if (ghostBtn) {
      const ghost = S.game && S.game.ghost && S.game.ghost[mySide()];
      const hasGhost = !!(ghost && ghost.ship === 'enterprise');
      // 就绪后按钮要一直可用：checkGhostReady 会预先置好 S.redeployShip，
      // 以前这里加了 !S.redeployShip，导致按钮永远停在“整备中 0 回合”且点不动。
      const ghostReady = !!(hasGhost &&
        Number(S.game.turnCount) >= Number(ghost.readyAt) &&
        S.game.turn === mySide());
      ghostBtn.hidden = !hasGhost;
      ghostBtn.disabled = !ghostReady;
      if (hasGhost) {
        const leftTurns = Math.max(0, Math.ceil((Number(ghost.readyAt) - Number(S.game.turnCount || 0)) / 2));
        ghostBtn.textContent = ghostReady ? '复活企业号' : '企业号整备中 ' + leftTurns + ' 回合';
      }
    }

    const aimingTorpedo = S.armedSkill && isSurfaceTorpedoSkill(S.armedSkillId) && canUse;
    if (!aimingTorpedo) S.torpedoEntryRow = null;
    const grid = $('#enemyGrid');
    grid.classList.toggle('aiming-torpedo', !!aimingTorpedo);
    const reach = aimingTorpedo && torpedoRangeOf(S.armedSkill,S.armedSkillId);
    if (aimingTorpedo) {
      const edge = torpedoEntryColumn(mySide());
      const entry = [S.torpedoEntryRow,edge];
      eachCell(grid, function (cell, r, c) {
        if (S.torpedoEntryRow !== null && torpedoDistance(entry,r,c) > reach) cell.classList.add('out-of-reach');
        if (c !== edge) return;
        if (S.torpedoEntryRow === null) cell.classList.add('torpedo-entry');
        else if (r === S.torpedoEntryRow) cell.classList.add('torpedo-origin');
      });
    }
    if (hint) {
      hint.classList.toggle('torpedo-hint', !!aimingTorpedo);
      if (['snorkel','surfaceCharge'].includes(S.armedSkillId) && S.armedSkill && canUse) {
        const charge=B.SKILLS[S.armedSkillId];
        hint.textContent=charge.name+' · '+charge.desc+'Esc 取消';
      } else if (S.armedSkillId==='nightRam') {
        hint.textContent='黑夜撞击 · 选择敌方海域的高亮格作为舰体左上角，路径上撞到首艘敌舰即返回。Esc 取消';
      } else if (S.depthMode && canUse) {
        hint.textContent=B.SKILLS[S.depthSkill].name+' · '+(S.depthSkill==='dualSonar'?'点击另一艘友舰，与本舰同时搜索':S.depthSkill==='activeSonar'?'点击本舰确认，8 格内敌艇可反向定位':'点击己方海域选点')+'。Esc 取消';
      } else if (S.armedSkillId === 'smokeCover' && S.armedSkill && canUse) {
        hint.textContent = '烟幕掩护 · 点击本舰或 3 格内的高亮友舰，持续 2 个敌方回合。Esc 取消';
      } else if (aimingTorpedo) {
        const risk=torpedoSelfDestructOf(S.armedSkill,S.armedSkillId);
        hint.textContent = S.torpedoEntryRow === null
          ? '鱼雷 1/2 · 点击敌方海域靠近己方的高亮边格，选择出发点。Esc 取消'
          : '鱼雷 2/2 · 从 ' + B.coord(S.torpedoEntryRow, torpedoEntryColumn(mySide())) +
            ' 出发，点击目标发射（±' + torpedoAngleOf(S.armedSkill,S.armedSkillId) + '°）。直线最远 ' + reach +
            ' 格'+(risk==null?'':'，第 '+risk+' 格起可能自爆')+'。再点起点可重选';
      } else if (S.redeployShip) {
        hint.textContent = 'CV-6 企业号·灰色幽灵已就绪：点击己方海域重新放置';
      } else if (S.game.phase === 'over') {
        hint.textContent = '';
      } else if (S.rogueCardArmed) {
        const rc = rogueFindCard(mySide(), S.rogueCardArmed);
        if (rc && rc.type === 'landAir') {
          hint.textContent = '【A · 路基飞机支援】点击敌方海域任意格子（不需要已侦察）：3 架飞机轰炸，每枚 2–3 伤，散布 0–1。按 Esc 取消';
        } else if (isReplacement(rc)) {
          const meta = rogueCardDef(rc.type);
          hint.textContent = '【' + meta.name + '】' + meta.desc + ' 点击己方舰船' +
            (S.subs[mySide()] ? '或敌方海域内的己方潜艇' : '') + '，按 Esc 取消';
        } else if (isReinforcement(rc)) {
          const d = S.rogueDrawn;
          hint.textContent = d
            ? '【' + rogueCardDef(rc.type).name + '】抽到 ' + d.name + '（★' + d.rarity + '）：点击己方海域放置，按 R 旋转朝向（当前' +
              (S.rogueDir === 'v' ? '竖向' : '横向') + '）。按 Esc 取消'
            : '【C · 舰船支援】点击己方海域放置增援舰';
        } else {
          hint.textContent = (rc ? rogueCardDef(rc.type).desc : '') + ' 按 Esc 取消';
        }
      } else if (S.armedSkill && B.SKILLS[S.armedSkillId || (B.fleetDef(S.armedSkill) || {}).skill]) {
        const def = B.fleetDef(S.armedSkill);
        const skKey = S.armedSkillId || def.skill || def.key;
        const sk = B.SKILLS[skKey];
        const reachText = currentGunReachText(def, skKey);
        hint.textContent = B.tarantoReady(S.game, mySide()) ? '塔兰托之夜击沉敌舰，请重新选择敌方格子继续攻击' : '已选择 ' + (def ? def.name : '') + '·' + matchSkill(def,sk).name +
          (skKey === 'gannet' ? '，点击己方海域搜索敌艇。' : sk.asw ? '，点击己方海域投放信标。' : '，点击敌方海域释放。') + reachText + battleSkillDesc(def, sk);
        if (skKey==='desmoinesGun' && S.skillBranch)
          hint.textContent=S.skillBranch.startsWith('first:')?'火力至上 · 请选择第二格（5 发）':'火力至上 · 请选择射程内第一格（5 发）';
        if (skKey === 'stLouisGun' && S.skillBranch) {
          hint.textContent = S.skillBranch.startsWith('first:') ? '分区压制 · 首处已选，请选择第二个已发现目标（3 发）' :
            '分区压制 · 请选择射程内第一个已发现目标（4 发）';
        }
      } else if (S.pending || S.actionPending) {
        hint.textContent = '等待对手回执…';
      } else if (S.game.turn !== mySide()) {
        hint.textContent = '指令已锁定。双方确认后先移动，再按新舰位判定攻击。';
      } else if (opponentOffline()) {
        hint.textContent = '对手离线，等待重连。';
      } else if (S.shipMoveMode) {
        const mvDef = B.fleetDef(S.shipMoveKey);
        hint.textContent = '请点击高亮格子，移动「' + (mvDef ? mvDef.name : '舰船') + '」（最多 ' +
          (mvDef ? shipMovePowerOf(mvDef) : 0) + ' 格，R 旋转朝向，Esc 取消；移动消耗 ' +
          (mvDef ? B.moveCostOf(mvDef) : 0) + ' 点行动点）';
        if (mvDef && mvDef.skills.includes('fastManeuver')) hint.textContent = '高速机动 · 1–2 格耗 2 点，可继续开主炮。3–4 格耗 ' + B.moveCostOf(mvDef) + ' 点，结束本舰行动。Esc 取消';
        if (mvDef?.skills.includes('shortMoveFire')) hint.textContent = '短移射击 · 移动消耗 ' + B.moveCostOf(mvDef) + ' 点，移动 1–2 格后仍可开主炮。Esc 取消';
        if (S.previewTurn) hint.textContent = '点击金色虚影确认移动和转向，点击转向后的起点可只转向。R 恢复朝向，Esc 取消';
      } else if (S.subMoveMode) {
        hint.textContent = S.torpedoMovePending
          ? '鱼雷已发射！请点击高亮的格子，把潜艇移动到移动力范围内的位置'
          : '请点击高亮的格子，把潜艇移动到移动力范围内的位置（点潜艇可取消移动）';
      } else if (skillDone) {
        const freeCarrier = aliveDefs.find(d => d.skills?.includes('deckScheduling') &&
          freeDeckScout(mySide(),d.key,'airScoutJet') && !actedMap[d.key] &&
          !shipStunned(mySide(),d.key) && !isSkillDisabled(mySide(),d.key,'airScoutJet') &&
          !isSkillCooling(mySide(),d.key,'airScoutJet'));
        const repairable = aliveDefs.find(d => d.skills?.includes('damageRepair') && !actedMap[d.key] &&
          !shipStunned(mySide(),d.key) && !isSkillDisabled(mySide(),d.key,'damageRepair') &&
          !isSkillCooling(mySide(),d.key,'damageRepair') && skillLeft(mySide(),d,'damageRepair') > 0 &&
          damageShotsAgainst(mySide(),d.key).length);
        const freeShip = aliveDefs.find(d => !actedMap[d.key] && !shipStunned(mySide(),d.key) &&
          battleSkills(mySide(),d).some(k => freeHonorSkill(mySide(),d.key,k) && !B.SKILLS[k]?.passive &&
            !isSkillCooling(mySide(),d.key,k) && !isSkillDisabled(mySide(),d.key,k) && skillLeft(mySide(),d,k)>0));
        const remaining = [freeShip && freeShip.name + '可免费发动技能', freeCarrier && freeCarrier.name + '可免费侦察',
          repairable && repairable.name + '可免费抢修'].filter(Boolean);
        hint.textContent = remaining.length ? '技能点已用完，' + remaining.join('，') + '。' :
          '本回合技能点已用完，点击「结束回合」确认指令。';
      } else if (active) {
        const canSub = subList(mySide()).some(s => s.canMove);
        hint.textContent = '点己方舰船选择技能，再点敌方格子安排攻击。当前舰船：' + active.name +
          (canSub ? '；点击你的潜艇可移动。' : '');
      } else {
        hint.textContent = '舰队已全部沉没。';
      }
    }
  }

  /** 从已击沉的结果里恢复敌方沉船的贴图位置 */
  function revealedEnemyShips() {
    const out = [];
    const seen = {};
    const ghost = S.game && S.game.ghost && S.game.ghost[otherSide()];
    (S.game.shots || []).forEach(function (shot) {
      if (shot.by !== mySide() || seen[shot.ship] || !shot.ship) return;
      if (hiddenNagato(shot)) return;
      if (ghost && ghost.ship === 'enterprise' && shot.ship === 'enterprise') return;
      if (!(shot.sunk || shot.scout) || !Array.isArray(shot.cells) || !shot.cells.length) return;
      if (!shot.sunk && shotMarkExpired(shot)) return;
      seen[shot.ship] = true;
      let r0 = 99, r1 = -1, c0 = 99, c1 = -1;
      shot.cells.forEach(function (p) {
        const r = Number(p[0]);
        const c = Number(p[1]);
        if (!B.inBounds(r, c)) return;
        if (r < r0) r0 = r;
        if (r > r1) r1 = r;
        if (c < c0) c0 = c;
        if (c > c1) c1 = c;
      });
      const def = B.fleetDef(shot.ship);
      if (!def || r1 < 0) return;
      const dir = (r1 - r0) >= (c1 - c0) ? 'v' : 'h';
      out.push({
        key: shot.ship,
        name: def.name,
        model: def.className || def.name,
        len: def.len,
        width: def.width || 1,
        r: r0,
        c: c0,
        dir: dir,
      });
    });
    // 活跃侦察区里抓到的敌舰：同样显示贴图（直到侦察区失效）
    liveScoutSpotted(mySide()).forEach(function (sp) {
      if (!sp || !sp.ship || seen[sp.ship]) return;
      const cs = Array.isArray(sp.cells) ? sp.cells : [];
      if (!cs.length) return;
      let r0 = 99, r1 = -1, c0 = 99, c1 = -1;
      cs.forEach(function (p) {
        const r = Number(p[0]), c = Number(p[1]);
        if (!B.inBounds(r, c)) return;
        if (r < r0) r0 = r;
        if (r > r1) r1 = r;
        if (c < c0) c0 = c;
        if (c > c1) c1 = c;
      });
      const def = B.fleetDef(sp.ship);
      if (!def || r1 < 0) return;
      seen[sp.ship] = true;
      out.push({
        key: sp.ship,
        name: def.name,
        model: def.className || def.name,
        len: def.len,
        width: def.width || 1,
        r: r0,
        c: c0,
        dir: (r1 - r0) >= (c1 - c0) ? 'v' : 'h',
      });
    });
    // 仅用己方已取得的侦察情报和战损记录生成血量标签，不向共享快照添加标记。
    const side = mySide();
    const hasCamera = key => B.fleetDef(key)?.skills.includes('aerialPhoto');
    const photographed = new Set();
    for (const z of activeScoutZones(side)) {
      if (z.sensor==='snapshot' && hasCamera(z.attacker)) for (const contact of z.contacts) photographed.add(contact.ship);
    }
    if (battleMoveEnabled()) {
      const zones = activeScoutZones(side).filter(z => !z.sensor && hasCamera(z.attacker));
      for (const sp of liveScoutSpotted(side)) {
        if (zones.some(z => z.cells.some(([r,c]) => sp.cells.some(([x,y]) => x === r && y === c)))) {
          photographed.add(sp.ship);
        }
      }
    } else {
      for (const s of (S.game.shots || []).concat(privateScans(side).flatMap(x=>x.shots||[]))) {
        if (s.by === side && s.scout && s.contact && s.ship && hasCamera(s.attacker)) photographed.add(s.ship);
      }
    }
    if (photographed.size) {
      const shots = S.game.shots.filter(s => s.by === side && (s.ship || s.escorted));
      const damage = B.damageByShip(out, shots.filter(s => seen[s.ship] || s.escorted));
      for (const ship of out) {
        if (!photographed.has(ship.key)) continue;
        const max = B.fleetDef(ship.key).hp;
        const hp = max - (damage[ship.key] || 0);
        if (hp > 0) ship.photoHp = hp + '/' + max;
      }
    }
    return out;
  }

  function fleetSummary(fleet) {
    return (fleet || []).map(function (d) {
      return {
        key: d.key, name: d.name, classKey: d.classKey, className: d.className,
        len: d.len, hp: d.hp, damage: d.damage, art: d.art, skill: d.skill,
        drawCategory: d.drawCategory,
      };
    });
  }

  function fleetFromSummary(list) {
    if (!Array.isArray(list) || !list.length) return null;
    const out = [];
    const seen = {};
    list.forEach(function (item) {
      const def = B.fleetDef(item && item.key);
      if (!def || seen[def.key]) return;
      if (def.key==='shinano' && item.drawCategory==='battleship') def.drawCategory=item.drawCategory;
      seen[def.key] = true;
      out.push(def);
    });
    return out.length ? out : null;
  }

  function modelRarity(def) {
    const cls = def && B.SHIP_CLASSES[def.classKey];
    return Math.max(1, Math.min(5, Number(cls && cls.rarity) || 1));
  }

  function gachaStarRow(label, rarity) {
    const row = document.createElement('span');
    row.className = 'gacha-star-row';
    if (label) {
      const tag = document.createElement('span');
      tag.className = 'gacha-star-label';
      tag.textContent = label;
      row.appendChild(tag);
    }
    row.appendChild(rarityStars(rarity));
    return row;
  }

  function gachaStarBox(def) {
    const box = document.createElement('span');
    box.className = 'gacha-stars';
    if (def && !def.base) {
      box.appendChild(gachaStarRow('型号', modelRarity(def)));
      box.appendChild(gachaStarRow('功勋', def.rarity));
    } else {
      box.appendChild(gachaStarRow('型号', def && def.rarity));
    }
    return box;
  }

  function rarityStars(rarity, extraClass) {
    const n = Math.max(1, Math.min(5, Number(rarity) || 1));
    const el = document.createElement('span');
    el.className = 'rarity-stars rarity-' + n + (extraClass ? ' ' + extraClass : '');
    el.textContent = '★'.repeat(n);
    el.title = ['', '白星 1 星', '绿星 2 星', '蓝星 3 星', '橙星 4 星', '红星 5 星'][n];
    return el;
  }

  function nationMeta(def) {
    const key = (def && def.nation) || 'us';
    return (B.NATIONS && (B.NATIONS[key] || B.NATIONS.us)) || null;
  }

  function nationFlag(def, extraClass) {
    const meta = nationMeta(def);
    if (!meta) return null;
    const img = document.createElement('img');
    img.className = 'codex-flag' + (extraClass ? ' ' + extraClass : '');
    img.src = meta.flag;
    img.alt = meta.name;
    img.title = meta.name;
    img.loading = 'lazy';
    return img;
  }

  const GACHA_SLOTS = ['carrier', 'battleship', 'cruiser', 'cruiser', 'destroyer', 'destroyer', 'submarine'];
  let baseUnitSeq = 0;

  function rollRarity() {
    // 与肉鸽卡牌抽船共用同一套“正常概率”（board.js ROGUE.gacha）
    return B.rollGachaRarity();
  }

  function pickRarity(items, tier) {
    return B.pickGachaRarity(items, tier);
  }

  function gachaCandidates(category) {
    const bases = [];
    const named = [];
    Object.keys(B.SHIP_CLASSES).forEach(function (classKey) {
      const cls = B.SHIP_CLASSES[classKey];
      if (cls.category === category && (cls.era || 'ww2') === S.battleEra) bases.push(classKey);
    });
    Object.keys(B.SHIPS).forEach(function (shipKey) {
      const def = B.fleetDef(shipKey);
      if (def?.era === S.battleEra && B.inShipPool(def, category) && (shipKey !== def.classKey || def.honored)) named.push(shipKey);
    });
    return { bases: bases, named: named };
  }

  function gachaFleet() {
    // 肉鸽对战（临时独立模式）：不抽整支舰队，只抽 2 驱 1 巡的低星基础型号（见 B.ROGUE.startFleet）
    if (isRogueMode()) return B.drawRogueStartFleet(S.battleEra);
    const usedNamed = {};
    const out = [];
    GACHA_SLOTS.forEach(function (category) {
      const pool = gachaCandidates(category);
      const availableNamed = pool.named.filter(function (k) { return !usedNamed[k]; });
      const wantNamed = availableNamed.length > 0 && Math.random() < B.gachaHonoredChance();
      const tier = rollRarity();
      if (wantNamed) {
        const namedDefs = availableNamed.map(function (k) { return B.fleetDef(k); }).filter(Boolean);
        const picked = pickRarity(namedDefs, tier);
        if (picked) {
          usedNamed[picked.key] = true;
          if (picked.key==='shinano') picked.drawCategory=category;
          out.push(picked);
          return;
        }
      }
      const baseDefs = pool.bases.map(function (k) { return B.baseFleetDef(k, 0); }).filter(Boolean);
      if (category==='carrier' && S.battleEra==='ww2' && !usedNamed.shinano) baseDefs.push(shinanoModel());
      const pickedBase = pickRarity(baseDefs, tier) ||
        (baseDefs.length ? baseDefs[Math.floor(Math.random() * baseDefs.length)] : null);
      if (pickedBase) {
        baseUnitSeq++;
        if (pickedBase.key==='shinano') {
          usedNamed.shinano=true;
          out.push(B.fleetDef('shinano'));
        } else out.push(B.baseFleetDef(pickedBase.classKey, baseUnitSeq));
      }
    });
    return out;
  }

  function drawNewFleet() {
    return gachaFleet();
  }

  function newPlayerFleet() {
    stopGacha();
    S.subs = { host: null, guest: null };
    S.subsPlaced = false;
    S.redeployShip = '';
    S.gachaPending = true;
    return drawNewFleet();
  }

  function defaultFleet() {
    if (isRogueMode() || S.battleEra === 'cold') return gachaFleet();
    return B.fixedFleet();
  }

  function ensureFleet() {
    if (!S.fleet || !S.fleet.length) S.fleet = newPlayerFleet();
    return S.fleet;
  }

  function saveFleet() {
    if (S.mode !== 'online' || !S.code || !S.fleet || !S.fleet.length) return;
    try {
      localStorage.setItem(LS.fleet + S.code + '.' + S.role,
        JSON.stringify(fleetSummary(S.fleet)));
    } catch (e) { /* ignore */ }
  }

  function loadFleet(code, role) {
    try {
      const raw = localStorage.getItem(LS.fleet + code + '.' + role);
      if (!raw) return null;
      return fleetFromSummary(JSON.parse(raw));
    } catch (e) {
      return null;
    }
  }

  function fleetReady() {
    return B.validateFleet(S.board, surfaceFleet(S.fleet)) === null;
  }

  function firstUnplaced() {
    const placed = {};
    (S.board || []).forEach(function (s) { placed[s.key] = true; });
    const fleet = surfaceFleet(S.fleet);
    for (let i = 0; i < fleet.length; i++) {
      if (!placed[fleet[i].key]) return fleet[i].key;
    }
    return null;
  }

  function myAliveShips() {
    const foeShots = ((S.game && S.game.shots) || []).filter(function (s) {
      return s.by !== mySide();
    });
    const sunk = B.sunkKeys(S.board || [], foeShots);
    const ghost = {};
    (S.board || []).forEach(function (s) { if (s.ghost && !s.beached) ghost[s.key] = true; });
    return (S.fleet || []).filter(function (d) {
      return !sunk.has(d.key) && !ghost[d.key] &&
        !(d.category === 'submarine' && subLost(mySide(),d.key));
    });
  }

  function ensureActiveShip() {
    const alive = myAliveShips();
    const fixed = (S.board || []).filter(function (s) { return s.fixed; });
    if (!alive.length && !fixed.length) {
      S.activeShip = null;
      return null;
    }
    const fixedKey = fixed.some(function (s) { return s.key === S.activeShip; });
    if (!S.activeShip || (!alive.some(function (d) { return d.key === S.activeShip; }) && !fixedKey)) {
      S.activeShip = alive.length ? alive[0].key : fixed[0].key;
    }
    return B.fleetDef(S.activeShip);
  }

  function skillUsedCount(side, shipKey, skillKey) {
    return (S.game.shots || []).filter(function (s) {
      return s.by === side && s.action !== 'recon' && s.primary !== false &&
        s.attacker === shipKey && s.skill === skillKey;
    }).length;
  }

  function ensureDiveState() {
    if (!S.game.dive) S.game.dive = { host: null, guest: null };
    if (!S.game.diveUses) S.game.diveUses = { host: [], guest: [] };
    if (!Number.isFinite(Number(S.game.turnCount))) S.game.turnCount = 0;
  }

  function isDiving(side, shipKey) {
    ensureDiveState();
    const d = S.game.dive[side];
    return !!(d && d.ship === shipKey && Number(d.until) > Number(S.game.turnCount));
  }

  /* 约翰斯顿号·死战：持续 3 个自己的回合内不会沉没。
   * 同步结算每轮推进 2 点，持续 3 回合共 6 点。 */
  const GUARD_OWN_TURNS = 3;
  const GUARD_SPAN = GUARD_OWN_TURNS * 2;

  function ensureGuardState() {
    if (!S.game.guard) S.game.guard = { host: null, guest: null };
    if (!S.game.guardUses) S.game.guardUses = { host: [], guest: [] };
    if (!Number.isFinite(Number(S.game.turnCount))) S.game.turnCount = 0;
  }

  function guardState(side) {
    ensureGuardState();
    const g = S.game.guard[side];
    if (!g || !(Number(g.until) > Number(S.game.turnCount))) return null;
    return g;
  }

  function guardBlocksTarget(side, r, c) {
    const g = guardState(side);
    if (!g || !g.cells || !g.cells.length) return false;
    return !g.cells.some(function (p) { return p[0] === r && p[1] === c; });
  }

  function guardCell(side) {
    const g = guardState(side);
    if (!g) return null;
    const ship = (side === mySide() ? (S.board || []) : (S.board || []))
      .find(function (s) { return s.key === g.ship; });
    if (!ship) return null;
    const cells = B.cellsOfShip(ship);
    return cells.length ? cells[Math.floor(Math.random() * cells.length)] : null;
  }

  function matchSkill(def, sk) {
    return B.skillForMode(def, sk, battleMoveEnabled() ? 'battle' : 'casual',bigRound());
  }

  function subAmmoLeft(side, def, ammo) {
    return Math.max(0, ammo - skillUsedCount(side,def.key,'singleTorpedo') -
      3 * skillUsedCount(side,def.key,'torpedo'));
  }

  function canFireSub(side, def, skill) {
    return def?.category === 'submarine' && def.skills.includes(skill) &&
      skillLeft(side,def,skill) > 0 && !isSkillCooling(side,def.key,skill);
  }

  function skillLeft(side, def, skillKey) {
    if (skillKey==='fireFirst') return fireFirstReady(side)?0:Math.max(0,2-(S.game.battleships?.[side]?.fireUses||0));
    if (B.SKILLS[skillKey]?.unavailable) return 0;
    if (skillKey==='sacrifice' || skillKey==='supplyRaid') return S.game.battleships?.[side]?.[skillKey]?0:1;
    if (def?.key==='shinano' && B.SKILLS[skillKey]?.passive) return 0;
    if (skillKey==='modernize') return S.game?.battleships?.[side]?.refit?0:1;
    if (skillKey==='beachShip') return grounded(side,def.key)?0:1;
    if (skillKey==='narrowEscape') return S.game?.battleships?.[side]?.returnRound?0:1;
    if (skillKey==='floatingAA') return S.game?.battleships?.[side]?.floatingAA?0:1;
    if (skillKey==='malta' || skillKey==='nightRam')
      return Math.max(0,B.SKILLS[skillKey].uses-(S.game.scoutUses?.[side+'/'+def.key+'/'+skillKey]||0));
    if (skillKey === 'parallelCover') {
      return Math.max(0, B.SKILLS.parallelCover.uses - S.game.shots.filter(s =>
        s.parallelCover && s.by !== side && s.ship === def.key).length);
    }
    if (B.SKILLS[skillKey]?.reaction && B.SKILLS[skillKey]?.aaType==='missile' || skillKey === 'smokeCover' || skillKey === 'smokeEscape' || skillKey === 'damageRepair' || B.SKILLS[skillKey]?.interceptRate || (skillKey === 'aswBeacon' && def?.classKey === 'commencementBay')) {
      const used = S.game.scoutUses?.[[side,def.key,skillKey].join('/')] || 0;
      return Math.max(0,matchSkill(def,B.SKILLS[skillKey]).uses - used);
    }
    if (skillKey === 'singleTorpedo' || skillKey === 'torpedo') {
      if (!def?.skills?.includes(skillKey)) return 0;
      const load = matchSkill(def, B.SKILLS[skillKey]);
      if (load.ammo) return Math.floor(subAmmoLeft(side,def,load.ammo) / load.cost);
    }
    if (B.SKILLS[skillKey]?.subTool) {
      const boat=subByKey(side,def.key);
      if (boat && !boatToolReady(boat,skillKey)) return 0;
      return Math.max(0,matchSkill(def,B.SKILLS[skillKey]).uses - (boat?.toolUses?.[skillKey] || 0));
    }
    if (skillKey === 'mogamiRefit') return refitTurn(side, def.key) ? 0 : 1;
    if (skillKey === 'taranto' && B.tarantoReady(S.game, side)) return 1;
    if (skillKey === 'unsinkable' || skillKey === 'fullRepair') {
      const uses = S.game.carrierUses && S.game.carrierUses[side];
      return Math.max(0, B.skillUses(skillKey) - (uses && uses[skillKey] || 0));
    }
    const sk = B.SKILLS[skillKey];
    if (sk && sk.scout && matchSkill(def, sk).uses === Infinity) return Infinity;
    if (skillKey === 'survival') {
      const state = S.game && S.game.survival && S.game.survival[side];
      return Math.max(0, B.skillUses(skillKey) - (state ? state.used : 0));
    }
    if (skillKey === 'finalDeclaration') {
      return S.game && S.game.finalDeclarationUsed && S.game.finalDeclarationUsed[side] ? 0 : 1;
    }
    if (skillKey === 'cabotPatrol') {
      return Math.max(0,B.SKILLS.cabotPatrol.uses - cabotUses(side));
    }
    if (skillKey === 'homeBombard') {
      // 本土轰炸同样不发射炮弹，用 bombardUses 计次。
      const used = Math.max(0, Number(S.game && S.game.bombardUses && S.game.bombardUses[side]) || 0);
      return Math.max(0, B.skillUses(skillKey) - used);
    }
    if (skillKey === 'luckyShip') {
      const used = Math.max(0, Number(S.game && S.game.luckyUses && S.game.luckyUses[side]) || 0);
      return Math.max(0, B.skillUses(skillKey) - used);
    }
    if (skillKey === 'lastCrane') {
      const used = Math.max(0, Number(S.game && S.game.lastCraneUses && S.game.lastCraneUses[side]) || 0);
      return Math.max(0, B.skillUses(skillKey) - used);
    }
    if (skillKey === 'tigerEnd') {
      const used = Math.max(0, Number(S.game && S.game.tigerUses && S.game.tigerUses[side]) || 0);
      return Math.max(0, B.skillUses(skillKey) - used);
    }
    if (skillKey === 'decoy') {
      const used = Math.max(0, Number(S.game && S.game.decoyUses && S.game.decoyUses[side]) || 0);
      return Math.max(0, B.skillUses(skillKey) - used);
    }
    if (skillKey === 'kamikaze') {
      const total = Math.max(0, Number(def.kamikazeUses) || 0);
      return Math.max(0, total - skillUsedCount(side, def.key, skillKey));
    }
    if (skillKey === 'dive') {
      ensureDiveState();
      const used = (S.game.diveUses[side] || []).filter(function (k) { return k === def.key; }).length;
      return Math.max(0, B.skillUses(skillKey) - used);
    }
    if (skillKey === 'johnston') {
      ensureGuardState();
      const used = (S.game.guardUses[side] || []).filter(function (k) { return k === def.key; }).length;
      return Math.max(0, B.skillUses(skillKey) - used);
    }
    const uses = sk && (sk.depth || skillKey==='tribalTorpedo') ? matchSkill(def, sk).uses : B.skillUses(skillKey);
    let left = Math.max(0, uses - skillUsedCount(side, def.key, skillKey));
    if (skillKey === 'focusedSalvo' || skillKey === 'fanSalvo') {
      const other = skillKey === 'focusedSalvo' ? 'fanSalvo' : 'focusedSalvo';
      return Math.max(0, left - skillUsedCount(side, def.key, other));
    }
    // 大鹰号·侦察机补充：被击沉后给指定友舰的侦察技能 +2 次。
    if (/^airScout/.test(skillKey)) {
      left -= Number((S.game.scoutUses || {})[[side, def.key, skillKey].join('/')]) || 0;
      left += Number((S.game.scoutBonus && S.game.scoutBonus[side] && S.game.scoutBonus[side][def.key]) || 0);
    }
    return Math.max(0, left);
  }

  /** 这艘船的舰载机轰炸技能（带 air、不是鱼雷机、不是神风）。 */
  function mainBombSkillOf(def) {
    const skills = (def && def.skills) || [];
    return skills.find(function (k) {
      const sk = B.SKILLS[k] || {};
      return sk.air && !sk.torpedoBomber && !sk.kamikaze;
    }) || '';
  }

  /** 神风特攻已用次数：每用一次，本舰舰载机轰炸冷却永久 +1。 */
  function kamikazeUseCount(side, shipKey) {
    return (S.game.shots || []).filter(function (s) {
      return s && s.by === side && s.attacker === shipKey &&
        s.skill === 'kamikaze' && s.primary !== false;
    }).length;
  }

  function ensureSkillCooldowns() {
    if (!S.game.skillCooldowns || typeof S.game.skillCooldowns !== 'object') {
      S.game.skillCooldowns = { host: {}, guest: {} };
    }
    if (!S.game.skillCooldowns.host) S.game.skillCooldowns.host = {};
    if (!S.game.skillCooldowns.guest) S.game.skillCooldowns.guest = {};
    return S.game.skillCooldowns;
  }

  function skillCooldownKey(shipKey, skillKey) {
    if (skillKey === 'yamatoFocus') skillKey = 'yamatoGun';
    if (skillKey === 'fanSalvo') skillKey = 'focusedSalvo';
    return String(shipKey) + ':' + String(skillKey);
  }

  function skillCooldownRaw(side, shipKey, skillKey) {
    const all = ensureSkillCooldowns();
    const until = Number((all[side] || {})[skillCooldownKey(shipKey, skillKey)]);
    if (!Number.isFinite(until)) return 0;
    const raw = Math.max(0, until - Number(S.game.turnCount || 0));
    if (skillKey !== 'hiryuBomb' || !raw || !B.fleetDef(shipKey)?.skills.includes('counterLaunch')) return raw;
    const shots = S.game.shots || [];
    const wound = shots.findIndex(s => s.by !== side && s.hit && s.ship === shipKey && s.dmg > 0);
    const launch = shots.findLastIndex(s => s.by === side && s.attacker === shipKey && s.skill === skillKey);
    const counter = launch >= 0 && wound >= 0 && (S.game.sim
      ? shots[wound].at >= shots[launch].at : wound > launch);
    return counter ? Math.max(0, raw - 2) : raw;
  }

  function nightPenalty(side,shipKey,sk) {
    return shipKey==='nassau' && S.game.nightReturn?.[side] && (sk.gun || sk.torpedo) ? 1 : 0;
  }

  function skillCooldownLeft(side, shipKey, skillKey) {
    const raw = skillCooldownRaw(side, shipKey, skillKey);
    if (S.game.battleships?.[side]?.['cut:'+skillCooldownKey(shipKey,skillKey)]) return Math.ceil(raw/ROUND_TICKS);
    if (raw <= 0) return 0;
    const sk = B.SKILLS[skillKey] || {};
    if (S.game.battleships?.[side]?.['copenhagen:'+skillCooldownKey(shipKey,skillKey)]>S.game.turnCount)
      return Math.ceil(raw/ROUND_TICKS);
    // 震慑会让冷却 +1，显示的上限也要跟着放宽，否则会少显示一回合
    const bombDef = B.fleetDef(shipKey);
    const bombPenalty = bombDef && mainBombSkillOf(bombDef) === skillKey
      ? kamikazeUseCount(side, shipKey) : 0;
    const turns = Math.max(1, Number(matchSkill(bombDef, sk).cooldown) || 1) +
      (isDeterred(side, shipKey) ? 1 : 0) + (lastStandPenalty(side) ? 1 : 0) + bombPenalty + nightPenalty(side,shipKey,sk);
    return Math.min(turns, Math.ceil(raw / 2));
  }

  function isSkillCooling(side, shipKey, skillKey) {
    return skillCooldownRaw(side, shipKey, skillKey) > 0;
  }

  function cooldownSet(side) {
    const out = new Set();
    const fleet = side === mySide() ? S.fleet : S.enemyFleet;
    (fleet || []).forEach(function (def) {
      const skills = battleSkills(side, def);
      const allCooling = skills.every(function (k) { return isSkillCooling(side, def.key, k); });
      if (allCooling) out.add(def.key);
    });
    return out;
  }

  function aliveKeysForSide(side) {
    if (side === mySide()) return myAliveShips().map(function (d) { return d.key; });
    const sunk = new Set();
    (S.game.shots || []).forEach(function (s) {
      if (s.by === mySide() && s.sunk && s.ship) sunk.add(s.ship);
    });
    return (S.enemyFleet || []).filter(function (d) { return !sunk.has(d.key); })
      .map(function (d) { return d.key; });
  }

  function refreshCooldowns(side) {
    const all = ensureSkillCooldowns();
    const map = all[side] || {};
    const now = Number(S.game.turnCount || 0);
    Object.keys(map).forEach(function (key) {
      if (Number(map[key]) <= now) delete map[key];
    });
  }

  /**
   * 该舰是否被大和级（震慑）攻击过：决定它的技能冷却是否永久 +1。
   * 直接从炮弹记录推导，刷新/重连都不会丢状态。
   */
  function isDeterred(side, shipKey) {
    if (!shipKey || !S.game || !Array.isArray(S.game.shots)) return false;
    return S.game.shots.some(function (s) {
      if (!s || !s.hit || s.ship !== shipKey || s.by === side) return false;
      if (S.game.sim && s.at === S.game.turnCount) return false;
      const def = B.fleetDef(s.attacker);
      if (s.attacker==='yamato' && S.game.battleships?.[s.by]?.beached<=Math.floor(s.at/ROUND_TICKS)+1) return false;
      return !!(def && (def.skills || []).indexOf('deterrence') >= 0);
    });
  }

  /**
   * 决战底牌（大和级）：本方大和沉没后，本方所有舰船技能冷却 +1。
   * 沉没事件从炮弹记录的 sunk 标记推导，联机两边都能算出来。
   */
  function lastStandPenalty(side) {
    if (!S.game || !Array.isArray(S.game.shots)) return false;
    const fleet = side === mySide() ? S.fleet : S.enemyFleet;
    return (fleet||[]).some(d=>d.skills?.includes('lastStand') && !grounded(side,d.key) &&
      S.game.shots.some(s=>s?.sunk && s.ship===d.key && s.by!==side && (!S.game.sim || s.at!==S.game.turnCount)));
  }

  function addCooldown(side, shipKey, skillKey, forceTurns) {
    if (skillKey === 'airScoutSub' && subByKey(side,shipKey)) {
      const sub=subByKey(side,shipKey);
      sub.launchUntil=sub.surfaceUntil=afterAttackRounds(1);
    }
    if (skillKey === 'taranto') return;
    if (!shipKey || !skillKey) return;
    const all = ensureSkillCooldowns();
    const sk = B.SKILLS[skillKey] || {};
    const cdDef = B.fleetDef(shipKey);
    const incomplete=cdDef?.skills.includes('incompleteArmament') && !isSkillDisabled(side,shipKey,'incompleteArmament');
    if (incomplete) {
      const until=Number(S.game.turnCount||0)+ROUND_TICKS+1;
      for (const key of battleSkills(side,cdDef)) {
        const active=B.SKILLS[key];
        if (!active || active.passive || active.auto) continue;
        const id=skillCooldownKey(shipKey,key);
        all[side][id]=Math.max(all[side][id]||0,until);
      }
    }
    let turns = forceTurns === undefined || forceTurns === null
      ? Number(matchSkill(cdDef, sk).cooldown)
      : Number(forceTurns);
    if (!Number.isFinite(turns)) turns = 1;
    const ownCooldown=turns;
    // 震慑（大和级）：被其攻击过的舰船，所有技能冷却永久 +1
    // “是否被大和打过”直接从炮弹记录推导，不再新增存档字段。
    if (isDeterred(side, shipKey)) turns += 1;
    turns+=nightPenalty(side,shipKey,sk);
    if (incomplete) turns=Math.max(1,turns);
    if (lastStandPenalty(side)) turns += 1;
    // 神风特攻：每用一次，这艘船的舰载机轰炸冷却永久 +1
    if (cdDef && mainBombSkillOf(cdDef) === skillKey) turns += kamikazeUseCount(side, shipKey);
    if (shipKey==='euryalus' && !isSkillDisabled(side,shipKey,'medVeteran'))
      turns=Math.min(ownCooldown,Number(matchSkill(cdDef,sk).cooldown)||0);
    if (shipKey!=='euryalus' || isSkillDisabled(side,shipKey,'medVeteran'))
      turns+=S.game.battleships?.[side]?.['cut:'+skillCooldownKey(shipKey,skillKey)]||0;
    const mapKey = skillCooldownKey(shipKey, skillKey);
    if (turns <= 0) {
      delete all[side][mapKey];
      refreshCooldowns(side);
      return;
    }
    // 冷却 N 轮：接下来 N 个规划阶段禁用，第 N+1 轮恢复。
    all[side][mapKey] = Number(S.game.turnCount || 0) + (turns * 2 + 1);
    if (!S.game.cooldowns) S.game.cooldowns = { host: [], guest: [] };
    refreshCooldowns(side);
  }

  function addGunCooldown(side, shipKey, skillKey, shots) {
    // 华盛顿号·斩首：打体积 ≥8 格的目标时，这次火炮齐射冷却 -1。
    const sk = B.SKILLS[skillKey] || {};
    const base = Number(sk.cooldown) || 0;
    const behead = (shots || []).some(function (s) { return s && s.behead; });
    const rapid = (sk.carrierBomb || sk.rockets) && B.fleetDef(shipKey)?.skills.includes('airReadiness') &&
      (shots || []).filter(s => s.intercepted).length >= 2;
    const reload = skillKey==='kotlinTorpedo' && B.fleetDef(shipKey)?.skills.includes('quickReload') &&
      (shots||[]).some(s=>s.dmg>0 && !s.dud && !s.selfFire) &&
      (S.game.scoutUses?.[side+'/'+shipKey+'/quickReload']||0)<2;
    if (reload) recordScoutUse(S.game,side,shipKey,'quickReload');
    addCooldown(side, shipKey, skillKey, behead || rapid || reload ? Math.max(0, base - 1) : undefined);
  }

  function damageShotsAgainst(side, shipKey) {
    return (S.game.shots || []).filter(function (s) {
      return s && s.by !== side && s.hit && s.ship === shipKey && Number(s.dmg) > 0;
    });
  }

  function repairShipDamage(side, shipKey, amount) {
    let left = Math.max(0, Number(amount) || 0);
    const list = damageShotsAgainst(side, shipKey).reverse();
    for (let i = 0; i < list.length && left > 0; i++) {
      const s = list[i];
      const d = s.dmg == null ? 1 : Number(s.dmg) || 0;
      const cut = Math.min(d, left);
      s.dmg = Math.max(0, d - cut);
      left -= cut;
    }
    return left;
  }

  function useRapidRepair(shipKey) {
    if (!S.game || S.game.phase !== 'battle' || S.game.turn !== mySide()) return;
    if (S.role === 'guest' && !targetId()) {
      toast('对手尚未连接', true);
      return;
    }
    const def = B.fleetDef(shipKey);
    if (!def || def.key !== 'yorktown') return;
    if (actionUsed(mySide(), 'skill') || isSkillCooling(mySide(), shipKey, 'rapidRepair') ||
      skillLeft(mySide(), def, 'rapidRepair') <= 0) return;
    const dmg = B.damageByShip(S.board || [], S.game.shots.filter(function (s) { return s.by !== mySide(); }))[shipKey] || 0;
    if (dmg <= 0) {
      toast('约克城号没有受损，不需要抢修', true);
      return;
    }
    repairShipDamage(mySide(), shipKey, dmg);
    markAction(mySide(), 'skill');
    (def.skills || []).forEach(function (k) {
      if (k === 'rapidRepair') return;
      const sk = B.SKILLS[k] || {};
      if (sk.passive || sk.auto) return;
      addCooldown(mySide(), shipKey, k, 1);
    });
    addLog('约克城号发动快速抢修：补满血量，其他技能冷却 1 回合', 'is-system');
    S.armedSkill = null;
    S.armedSkillId = '';
    S.activeShip = null;
    if (S.mode === 'solo') {
      saveFleet();
      renderAll();
    } else if (S.role === 'host') {
      saveHostGame();
      if (S.net) publishBattleState(S.game);
      renderAll();
    } else {
      const target = targetId();
      if (!target || !S.net) {
        toast('对手尚未连接', true);
        return;
      }
      S.net.publishShot(target, {
        action: 'repair', by: 'guest', ship: shipKey, amount: dmg,
      });
      renderAll();
    }
  }

  function scheduleDoolittleSkip(side) {
    if (S.game?.sim) return;
    setTimeout(function () {
      if (!S.game || S.game.phase !== 'battle') return;
      if (S.game.turn !== side || !S.game.stun || !S.game.stun[side]) return;
      if (S.mode === 'solo' || S.role === 'host') skipStunnedTurn();
      else renderBattle();
    }, 700);
  }

  function skipStunnedTurn() {
    if (S.game?.sim) return;
    S.stunTimer = 0;
    if (!S.game || S.game.phase !== 'battle') return;
    const side = S.game.turn;
    if (!S.game.stun || !S.game.stun[side]) return;
    S.game.stun[side] = false;
    addLog((side === mySide() ? '你' : '对方') + ' 被杜立特空袭压制，本回合无法使用技能，空过', 'is-system');
    S.game.turn = side === 'host' ? 'guest' : 'host';
    S.game.turnCount = (S.game.turnCount || 0) + 1;
    // 必须刷新 ts：客机用 (epoch, seq, ts, phase) 去重，空过回合只改了 turn/turnCount，
    // 不换 ts 的话这份快照会被客机当成重复消息丢掉，客机停留在“被压制”的回合，
    // 之后房主的开火指令会被客机以“不是我的回合”丢弃，双方卡在等回执。
    S.game.ts = Date.now();
    resetActions();
    if (S.mode === 'solo') {
      renderAll();
      if (S.game.turn === 'guest') S.aiTimer = setTimeout(soloAiTurn, 720);
    } else if (S.role === 'host') {
      saveHostGame();
      if (S.net) publishBattleState(S.game);
      renderAll();
    } else {
      renderAll();
    }
    rogueTurnTick();
  }

  function applyTurnHeals() {
    if (!S.game || S.game.sim || S.game.phase !== 'battle' || S.game.turn !== mySide()) return;
    const healKey = mySide() + ':' + S.game.turnCount;
    if (S.lastHealKey === healKey) return;
    S.lastHealKey = healKey;
    const enterprise = (S.fleet || []).find(function (d) { return d.key === 'enterprise'; });
    if (enterprise) {
      const dmg = B.damageByShip(S.board || [], S.game.shots.filter(function (s) { return s.by !== mySide(); }))[enterprise.key] || 0;
      if (dmg > 0) {
        repairShipDamage(mySide(), enterprise.key, 1);
        addLog('CV-6 企业号·老兵损管：恢复 1 点血量', 'is-system');
        if (S.mode === 'online' && S.role === 'guest') {
          const target = radarTargetId();
          if (target && S.net) {
            S.net.publishShot(target, { action: 'heal', by: 'guest', ship: enterprise.key, amount: 1 });
          }
        }
        renderBattle();
      }
    }
    if (S.game.refused[mySide()] && !S.game.refusedHealed[mySide()]) {
      const hornet = (S.fleet || []).find(function (d) { return d.key === 'hornet'; });
      if (hornet) {
        S.game.refusedHealed[mySide()] = true;
        repairShipDamage(mySide(), hornet.key, 1);
        addLog('大黄蜂号·拒绝沉没：恢复 1 点血量', 'is-system');
        if (S.mode === 'online' && S.role === 'guest') {
          const target = radarTargetId();
          if (target && S.net) {
            S.net.publishShot(target, {
              action: 'heal', by: 'guest', ship: hornet.key, amount: 1, refusedHealed: true,
            });
          }
        }
        renderBattle();
      }
    }
  }

  function disableDeclaredSkill(game,side,picked) {
    const list = game.disabled[side][picked.ship] ||= [];
    if (!list.includes(picked.skill)) list.push(picked.skill);
  }

  function scheduleDeclaration(side,picked) {
    if (S.game.sim) (roundPlan().declarations ||= []).push({side,picked});
    else disableDeclaredSkill(S.game,side,picked);
  }

  function activateFinalDeclaration() {
    if (planning() && !actionUsed(mySide(),'skill')) return recordOrder({own:true,attacker:'missouri',skill:'finalDeclaration'});
    if (!S.game || S.game.phase !== 'battle' || S.game.turn !== mySide()) return;
    if (actionUsed(mySide(), 'skill')) {
      toast('本回合已经使用过技能', true);
      return;
    }
    if (S.role !== 'host' && S.mode === 'online') {
      if (!S.net) return;
      if (S.game.finalDeclarationUsed && S.game.finalDeclarationUsed[mySide()]) return;
      // 客机这条分支以前既不看次数也不置“本回合已用”，技能框还不关，导致能连点多次。
      markAction(mySide(), 'skill');
      reportLocal({ action: 'finalDeclare', by: 'guest' });
      toast('终战宣告已发送');
      renderBattle();
      return;
    }
    const side = mySide();
    const foe = otherSide();
    const enemySunk = {};
    (S.game.shots || []).forEach(function (s) {
      if (s.by === side && s.sunk && s.ship) enemySunk[s.ship] = true;
    });
    const pool = [];
    (S.enemyFleet || []).forEach(function (def) {
      if (enemySunk[def.key]) return;
      const skills = (def.skills || []).filter(function (k) {
        const sk = B.SKILLS[k];
        return sk && !sk.passive && !sk.auto && !sk.reaction &&
          !isSkillDisabled(foe, def.key, k);
      });
      skills.forEach(function (k) { pool.push({ ship: def.key, skill: k }); });
    });
    let picked = pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
    if (!S.game.disabled) S.game.disabled = { host: {}, guest: {} };
    if (!S.game.finalDeclarationUsed) S.game.finalDeclarationUsed = { host: false, guest: false };
    if (picked) {
      scheduleDeclaration(foe,picked);
      const shipDef = B.fleetDef(picked.ship);
      const sk = B.SKILLS[picked.skill];
      addLog('密苏里号·终战宣告：永久禁用敌方 ' + (shipDef ? shipDef.name : '') +
        ' 的「' + (sk ? sk.name : picked.skill) + '」', 'is-system');
    } else {
      addLog('密苏里号·终战宣告：敌方没有可禁用的主动技能', 'is-system');
    }
    markAction(side, 'skill');
    addCooldown(side, 'missouri', 'finalDeclaration');
    if (!S.game.finalDeclarationUsed) S.game.finalDeclarationUsed = { host: false, guest: false };
    S.game.finalDeclarationUsed[side] = true;
    switchAfterSkill(side);
  }

  /* ---------------- 企业号·灰色幽灵 ----------------
   * 同步结算每轮推进 2 点，等待 8 回合共 16 点。 */
  const GHOST_REVIVE_TURNS = 8;
  const GHOST_REVIVE_SPAN = GHOST_REVIVE_TURNS * 2;

  function autoRedeployGhost() {
    const ship = (S.board || []).find(function (s) { return s.key === 'enterprise'; });
    if (!ship) return false;
    for (let r = 0; r < B.SIZE; r++) {
      for (let c = 0; c < B.SIZE; c++) {
        for (let di = 0; di < 2; di++) {
          const dir = di === 0 ? 'h' : 'v';
          const test = Object.assign({}, ship, { r: r, c: c, dir: dir, ghost: false });
          if (!B.canPlace(S.board, test, S.board.indexOf(ship))) continue;
          S.dir = dir;
          S.redeployShip = 'enterprise';
          redeployGhost(r, c);
          return true;
        }
      }
    }
    return false;
  }

  function checkGhostReady() {
    if (!S.game || S.game.phase !== 'battle' || !S.game.ghost) return;
    const side = mySide();
    const ghost = S.game.ghost[side];
    if (!ghost || ghost.ship !== 'enterprise' || S.redeployShip) return;
    if (S.game.turn !== side) return;
    if (Number(S.game.turnCount) < Number(ghost.readyAt)) return;
    S.redeployShip = 'enterprise';
    addLog('CV-6 企业号·灰色幽灵冷却完成：点击己方海域重新放置', 'is-system');
    toast('企业号灰色幽灵已就绪：点击己方海域重新放置');
  }

  /* 倒计时结束后点单位卡片 / “复活企业号”按钮都走这里：进入手动选位模式。 */
  function startGhostPlacement() {
    if (!S.game || S.game.phase !== 'battle' || S.game.turn !== mySide()) return false;
    const ghost = S.game.ghost && S.game.ghost[mySide()];
    if (!ghost || ghost.ship !== 'enterprise') return false;
    if (Number(S.game.turnCount) < Number(ghost.readyAt)) return false;
    S.redeployShip = 'enterprise';
    S.armedSkill = null;
    S.armedSkillId = '';
    S.skillBranch = '';
    S.subMoveMode = false;
    S.shipMoveMode = false; S.shipMoveKey = '';
    S.depthMode = false;
    toast('在我方海域点击一个空位放置 CV-6 企业号');
    renderBattle();
    return true;
  }

  function redeployGhost(r, c) {
    if (!S.redeployShip || S.game.turn !== mySide()) return;
    const ship = (S.board || []).find(function (s) { return s.key === 'enterprise'; });
    if (!ship) { S.redeployShip = ''; return; }
    const dir = S.dir === 'v' ? 'v' : 'h';
    const test = Object.assign({}, ship, { r: r, c: c, dir: dir, ghost: false });
    const idx = S.board.indexOf(ship);
    if (!B.canPlace(S.board, test, idx)) {
      toast('这里放不下 CV-6 企业号，换一个位置', true);
      return;
    }
    if (enemySubCellsOn(S.board).some(function (p) {
      return B.cellsOfShip(test).some(function (q) { return q[0] === p[0] && q[1] === p[1]; });
    })) {
      toast('这里放不下 CV-6 企业号，换一个位置', true);
      return;
    }
    ship.r = r;
    ship.c = c;
    ship.dir = dir;
    ship.ghost = false;
    recordShipMove(ship);
    repairShipDamage(mySide(), 'enterprise', 9999);
    S.game.ghost[mySide()] = null;
    S.redeployShip = '';
    addLog('CV-6 企业号重新出现在 ' + B.LETTERS[c] + (r + 1), 'is-system');
    if (S.mode === 'online' && S.role === 'host') {
      S.game.ts = Date.now();
      saveHostGame();
      if (S.net) publishBattleState(S.game);
    } else if (S.mode === 'online' && S.role === 'guest') {
      const target = radarTargetId();
      if (target && S.net) S.net.publishShot(target, { action: 'ghostRedeploy', by: 'guest' });
    }
    renderBattle();
  }

  // 每艘最上独立换装，记录需要停发技能点的己方回合序号。
  function refitTurn(side, key) {
    return Number((S.game && S.game.refits || {})[side + '/' + key]) || 0;
  }

  function refitLocked(side) {
    const due = turnsStartedFor(side);
    return !!(S.game && S.game.refits && Object.entries(S.game.refits).some(
      ([id, turn]) => id.startsWith(side + '/') && turn === due));
  }

  function battleSkills(side, def) {
    if (def.key==='inazuma' && S.game?.battleships?.[side]?.structureLost)
      return B.skillKeysForMode(def,battleMoveEnabled()?'battle':'casual').filter(k=>k!=='peakDesign');
    if (grounded(side,def.key)) return ['yamatoGun'];
    if (def.key==='gorizia' && awayForRepairs(side)) return [];
    const skills = B.skillKeysForMode(def, battleMoveEnabled() ? 'battle' : 'casual');
    // 电池艇的通用操作。只在战斗中加入，不写入型号技能或图鉴。
    if (def.batteryPack && !skills.includes(def.batteryPack.charge)) return [...skills,def.batteryPack.charge];
    if (!refitTurn(side, def.key)) return skills;
    return skills.filter(k => k !== 'mogamiRefit').map(k => k === 'mogamiGun' ? 'mogamiHeavyGun' : k);
  }

  function registerRefit(side, key) {
    const def = B.fleetDef(key);
    if (!def || !def.skills.includes('mogamiRefit') || refitTurn(side, key) ||
        S.game.phase !== 'battle' || S.game.turn !== side || actionUsed(side, 'skill') ||
        actedShips(side)[key] || shipStunned(side, key) || isSkillDisabled(side, key, 'mogamiRefit') ||
        !(side === mySide() ? S.fleet : S.enemyFleet).some(d => d.key === key) ||
        damageShotsAgainst(side, key).reduce((sum, hit) => sum + Number(hit.dmg), 0) >= def.hp) return false;
    if (!S.game.refits) S.game.refits = {};
    S.game.refits[side + '/' + key] = turnsStartedFor(side) + 1;
    return true;
  }

  function useMogamiRefit(key) {
    const side = mySide();
    if (S.pending || S.actionPending || !registerRefit(side, key)) return;
    S.activeShip = key;
    S.armedSkill = null; S.armedSkillId = ''; S.skillBranch = '';
    markAction(side, 'skill');
    addLog('最上级换装 203mm 主炮，下个己方回合全队只能移动。', 'is-system');
    if (S.mode === 'online' && S.role === 'host') return hostAfterAction(side, key);
    if (S.mode === 'online' && S.net) S.net.publishShot(targetId(), {
      action: 'guestLocal', local: 'mogamiRefit', by: side, ship: key, turnCount: S.game.turnCount
    });
    switchAfterSkill(side, key);
  }

  function actionUsed(side, type) {
    if (type === 'skill' && reserved(side,'sp') && !spOf(side)) return true;
    if (type === 'skill' && refitLocked(side)) return true;
    return !!(S.game.actions && S.game.actions[side] && S.game.actions[side][type]);
  }

  /** 本机是否正被杜立特空袭压制（空过回合里不允许任何操作） */
  function stunnedNow() {
    return !!(S.game && S.game.stun && S.game.stun[mySide()]);
  }

  function markAction(side, type) {
    if (!S.game.actions) {
      S.game.actions = { host: { recon: false, skill: false }, guest: { recon: false, skill: false } };
    }
    if (!S.game.actions[side]) S.game.actions[side] = { recon: false, skill: false };
    S.game.actions[side][type] = true;
    // 使用技能消耗 1 点技能点（免费技能走不调用 markAction 的路径）
    if (type === 'skill') {
      spendSp(side);
      S.game.actions[side].skill = S.game.sp[side] === 0;
    }
  }

  function actionsDone(side) {
    return actionUsed(side, 'skill');
  }

  /* 新回合模型：一次行动不再自动换手，同方可以继续用其他舰船行动，
   * 直到没有可行动单位或玩家手动结束回合。 */
  function actedShips(side) {
    if (!S.game.shipActed) S.game.shipActed = { host: {}, guest: {} };
    if (!S.game.shipActed[side]) S.game.shipActed[side] = {};
    if (side === mySide() && planning()) {
      const p = roundPlan();
      return new Proxy(S.game.shipActed[side], { get(map,key) {
        if (p.attacks.some(o => o.attacker === key && !o.released)) return ROGUE_SKILL_ACTED;
        if (p.moves.some(m => !m.rotate && (m.fast ? 'fast:' + m.attacker : m.attacker) === key)) return true;
        return map[key];
      }});
    }
    return S.game.shipActed[side];
  }

  function sunkShipKeys(side) {
    const out = {};
    if (S.game.conceded === side) {
      for (const ship of (side === mySide() ? S.fleet : S.enemyFleet) || []) out[ship.key] = true;
    }
    (S.game.shots || []).forEach(function (s) {
      if (s && s.sunk && s.ship && s.by !== side) out[s.ship] = true;
    });
    return out;
  }

  function actionableShipKeys(side) {
    const fleet = side === mySide() ? S.fleet : S.enemyFleet;
    const acted = actedShips(side);
    const sunk = sunkShipKeys(side);
    const out = [];
    (fleet || []).forEach(function (d) {
      if (!d || sunk[d.key] || acted[d.key]) return;
      if (d.category === 'submarine' && !subByKey(side,d.key)) return;
      if (shipStunned(side, d.key)) return;
      if (isSkillDisabled(side, d.key, d.skill || '')) return;
      out.push(d.key);
    });
    return out;
  }

  // 快照会把已行动值转为正数。肉鸽中区分技能与移动，便于舰长特权只解除技能锁。
  const ROGUE_SKILL_ACTED = 2;
  function markShipActed(side, key, moved) {
    if (!key) return;
    actedShips(side)[key] = S.game.battleMode === 'rogue' && !moved ? ROGUE_SKILL_ACTED : true;
  }

  function resetActions() {
    activeDepthCharges('host');
    activeDepthCharges('guest');
    S.game.actions = { host: { recon: false, skill: false }, guest: { recon: false, skill: false } };
    S.game.shipActed = { host: {}, guest: {} };
  }

  /* ---------------- 行动点（AP） ----------------
   * 双方开局各 6 点；每个自己的回合 +1，上限 6；移动舰船花行动点（与距离无关）。
   * 记录双方已发放到第几回合，重绘和重连不重复发放。
   */
  const AP_MAX = 6;
  const AP_START = 6;

  // 保留旧存档的半回合时间戳。同步模式只在双方结算完毕后前进一次。
  const ROUND_TICKS = 2;
  // 攻击阶段产生的效果从下一次规划开始计时，返回失效轮的起点（不含）。
  function afterAttackRounds(rounds) {
    return Number(S.game.turnCount || 0) + ROUND_TICKS * (rounds + (S.game.sim ? 1 : 0));
  }

  function turnsStartedFor(side) {
    if (S.game?.sim) return bigRound();
    const tc = Math.max(0, Number(S.game && S.game.turnCount) || 0);
    return side === 'host' ? Math.floor(tc / 2) + 1 : Math.floor((tc + 1) / 2);
  }

  /** 把“每个自己的回合 +1（上限 6）”补发到当前回合。 */
  function ensureAp() {
    if (!S.game) return;
    if (!S.game.ap || typeof S.game.ap !== 'object') S.game.ap = { host: AP_START, guest: AP_START };
    if (!S.game.apGrant || typeof S.game.apGrant !== 'object') S.game.apGrant = { host: 0, guest: 0 };
    ['host', 'guest'].forEach(function (side) {
      if (!Number.isFinite(Number(S.game.ap[side]))) S.game.ap[side] = AP_START;
      S.game.ap[side] = Math.max(0, Math.min(AP_MAX, Number(S.game.ap[side])));
      if (!Number.isFinite(Number(S.game.apGrant[side]))) S.game.apGrant[side] = 0;
      const started = turnsStartedFor(side);
      const granted = Number(S.game.apGrant[side]) || 0;
      if (started > granted) {
        S.game.ap[side] = Math.min(AP_MAX, S.game.ap[side] + (started - granted));
        S.game.apGrant[side] = started;
      }
    });
  }

  function apOf(side) {
    ensureAp();
    return Math.max(0, (Number(S.game.ap[side]) || 0) + rogueBonus(side) - reserved(side,'ap'));
  }

  function spendAp(side, n) {
    ensureAp();
    const cost = Math.max(0, Number(n) || 0);
    const extra = Math.min(cost, rogueBonus(side));
    if (extra) ensureRogueState().effects[side].bonus -= extra;
    S.game.ap[side] = Math.max(0, S.game.ap[side] - (cost - extra));
  }

  /* ---------------- 技能点（SP） ----------------
   * 缩距开始后上限按回合在 1、2 之间交替，每回合补满。使用技能消耗 1 点。
   * 好斗玛丽等“不消耗技能机会”的技能走免费路径，不扣技能点。
   */
  function spLimit(side) {
    const round = turnsStartedFor(side);
    const start = B.closingRound(S.game?.battleMode);
    return round >= start ? 1 + (round - start) % 2 : 1;
  }

  function ensureSp() {
    if (!S.game) return;
    if (!S.game.sp || typeof S.game.sp !== 'object') S.game.sp = { host: 1, guest: 1 };
    if (!S.game.spGrant || typeof S.game.spGrant !== 'object') S.game.spGrant = { host: 0, guest: 0 };
    ['host', 'guest'].forEach(function (side) {
      if (!Number.isFinite(Number(S.game.sp[side]))) S.game.sp[side] = spLimit(side);
      if (!Number.isFinite(Number(S.game.spGrant[side]))) S.game.spGrant[side] = 0;
      const started = turnsStartedFor(side);
      const granted = Number(S.game.spGrant[side]) || 0;
      if (started > granted) {
        S.game.sp[side] = spLimit(side);
        S.game.spGrant[side] = started;
      }
      S.game.sp[side] = refitLocked(side) ? 0 : Math.max(0, Math.min(spLimit(side), Number(S.game.sp[side]) || 0));
    });
  }

  function spOf(side) {
    ensureSp();
    const credit = S.game.sim?.credits?.[side] || 0;
    return Math.min(spLimit(side), Math.max(0, (Number(S.game.sp[side]) || 0) + credit - reserved(side,'sp')));
  }

  function spendSp(side) {
    ensureSp();
    if (S.game.sim?.credits?.[side] > 0) {
      S.game.sim.credits[side]--;
      return;
    }
    S.game.sp[side] = Math.max(0, S.game.sp[side] - 1);
  }

  function saveBoard() {
    if (S.mode !== 'online' || !S.code || !S.board) return;
    if (!fleetReady()) return;
    try {
      localStorage.setItem(LS.board + S.code + '.' + S.role, JSON.stringify(B.serialize(S.board)));
    } catch (e) { /* 隐私模式可能写不了，忽略 */ }
  }

  function loadBoard(code, role) {
    try {
      const raw = localStorage.getItem(LS.board + code + '.' + role);
      if (!raw) return null;
      const ships = B.deserialize(JSON.parse(raw));
      if (!ships || B.validateFleet(ships, surfaceFleet(S.fleet)) !== null) return null;
      return ships;
    } catch (e) {
      return null;
    }
  }

  function clearBoard(code, role) {
    try { localStorage.removeItem(LS.board + code + '.' + role); } catch (e) { /* ignore */ }
  }

  /* ---------------- 对局状态的本机备份 ----------------
   * 公共中继不一定支持 retained（EMQX 实测就不投递），
   * 所以房主每次变更都把快照写进 localStorage，刷新后自己恢复、
   * 再主动广播给客人；客人的快照则靠房主重发。
   */

  function saveHostGame() {
    if (S.settling) return;
    if (S.mode !== 'online' || S.role !== 'host' || !S.code) return;
    try {
      localStorage.setItem(LS.game + S.code, JSON.stringify(S.game));
    } catch (e) { /* ignore */ }
  }

  function loadHostGame(code) {
    try {
      const raw = localStorage.getItem(LS.game + code);
      if (!raw) return null;
      const g = normalizeGame(JSON.parse(raw));
      if (!g.hostId) return null;
      // 浏览器重启/新标签页会换一个 selfId；房间码和存档仍是同一局，
      // 把快照的 hostId 认领到当前标签页，避免刷新后“房间丢失”。
      g.hostId = S.selfId;
      return g;
    } catch (e) {
      return null;
    }
  }

  function clearHostGame(code) {
    try { localStorage.removeItem(LS.game + code); } catch (e) { /* ignore */ }
  }

  /* ---------------- 布阵 ---------------- */

  function hullCenter(ship) {
    const w = ship.width || 1;
    return {
      r: ship.r + ((ship.dir === 'v' ? ship.len : w) - 1) / 2,
      c: ship.c + ((ship.dir === 'h' ? ship.len : w) - 1) / 2
    };
  }

  // 半格中心有两个等距落点。只在越界时向内收，不为避障额外平移。
  function centeredPositions(ship, dir, center) {
    const w = ship.width || 1;
    function anchors(mid, size) {
      const start = Math.max(0, Math.min(B.SIZE - size, mid - (size - 1) / 2));
      return Number.isInteger(start) ? [start] : [Math.floor(start), Math.ceil(start)];
    }
    const rows = anchors(center.r, dir === 'v' ? ship.len : w);
    const cols = anchors(center.c, dir === 'h' ? ship.len : w);
    return rows.flatMap(r => cols.map(c => ({ r, c, dir })));
  }

  function placementAt(def, r, c) {
    const pivot = S.hover?.r === r && S.hover.c === c && S.hover.picked === def.key
      ? S.hover.center : { r, c };
    const hull = { key: def.key, name: def.name, len: def.len, width: def.width || 1, hp: def.hp };
    const options = centeredPositions(hull, S.dir, pivot).map(p => ({ ...hull, ...p }));
    const board = S.board || [];
    const idx = board.findIndex(s => s.key === def.key);
    return options.find(p => B.canPlace(board, p, idx)) || options[0];
  }

  function previewShip() {
    if (!S.selKey || !S.hover) return null;
    const def = B.fleetDef(S.selKey);
    if (!def) return null;
    const existing = (S.board || []).findIndex(function (s) { return s.key === S.selKey; });
    const cand = placementAt(def, S.hover.r, S.hover.c);
    const valid = B.canPlace(S.board || [], cand, existing);
    return { cells: B.cellsOfShip(cand), valid: valid, existing: existing, cand: cand };
  }

  function clearGachaTimers() {
    gachaTimers.forEach(function (t) { clearTimeout(t); });
    gachaTimers = [];
  }

  function stopGacha() {
    clearGachaTimers();
    gachaActive = false;
    const overlay = $('#gachaOverlay');
    if (overlay) overlay.hidden = true;
  }

  // 仅用于抽取和轮盘展示。入队时始终使用同一个功勋舰编号。
  function shinanoModel() {
    const ship=B.fleetDef('shinano');
    return {...ship, base:true, honored:false, rarity:modelRarity(ship), gachaLabel:'航母'};
  }

  function gachaCardDefs(category) {
    const pool = gachaCandidates(category);
    const defs = [];
    if (category==='carrier' && S.battleEra==='ww2') defs.push(shinanoModel());
    pool.bases.forEach(function (classKey) {
      const def = B.baseFleetDef(classKey, 0);
      if (def) {
        def.gachaLabel = '基础';
        defs.push(def);
      }
    });
    return defs;
  }

  /**
   * 抽船动画（轮盘）上可以陈列的候选：只放这一次抽船真正抽得到的基础型号。
   *   - 普通抽船：该类别全部基础型号（功勋号另有方式展示，不在轮盘里）；
   *   - stage：卡牌抽船的星级范围，过滤掉范围外的型号；
   *   - rogueStart：肉鸽开局抽船，只保留 B.ROGUE.startFleet 限定池里的型号（类别 + 星级上限 + 基础型号）。
   * 最终抽到的舰船必定补进候选，保证轮盘能停到它。轮盘两侧的高星「陪衬」也会从这份候选里取，
   * 所以肉鸽开局不会再闪出 4、5 星等抽不到的船。
   */
  function gachaDisplayDefs(category, finalDef, opts) {
    const o = opts || {};
    let defs = gachaCardDefs(category);
    if (o.stage) defs = defs.filter(function (d) { return d.rarity >= o.stage.min && d.rarity <= o.stage.max; });
    if (o.rogueStart) {
      const allow = B.rogueStartPool(category, B.ROGUE.startFleet, S.battleEra);
      defs = defs.filter(function (d) { return allow.indexOf(d.classKey) >= 0; });
    }
    if (finalDef && !defs.some(function (d) { return d.base && d.classKey === finalDef.classKey; })) {
      const finalModel = finalDef.base ? finalDef : B.baseFleetDef(finalDef.classKey, 0);
      if (finalModel) defs.push(finalModel);
    }
    return defs;
  }

  function autoScratchCard(card, finalDef, modelDef, callback, instant) {
    if (!card) return callback();
    const old = card.querySelector('.gacha-card-scratch, .gacha-honor-line');
    if (old) old.remove();
    const line = document.createElement('span');
    line.className = 'gacha-honor-line';
    if (finalDef && !finalDef.base) {
      const tag = document.createElement('span');
      tag.className = 'gacha-star-label';
      tag.textContent = '功勋';
      const name = document.createElement('span');
      name.className = 'honored-name';
      name.textContent = finalDef.name;
      line.appendChild(tag);
      line.appendChild(rarityStars(finalDef.rarity));
      line.appendChild(name);
    } else {
      const tag = document.createElement('span');
      tag.className = 'gacha-star-label';
      tag.textContent = '普通';
      const name = document.createElement('span');
      name.textContent = (modelDef && modelDef.name) || (finalDef && finalDef.name) || '';
      line.appendChild(tag);
      line.appendChild(rarityStars(modelDef && modelDef.rarity));
      line.appendChild(name);
    }
    card.appendChild(line);
    const convert=finalDef?.key==='shinano' && modelDef.art!==finalDef.art;
    const original=convert && card.querySelector('img');
    let revealed;
    if (original) {
      revealed=original.cloneNode(false);
      revealed.src=shipArtPath(finalDef.art);
      revealed.alt=finalDef.name;
      if (instant) original.replaceWith(revealed);
      else {
        const stack=document.createElement('span');
        stack.style.display='grid';
        original.replaceWith(stack);
        original.style.gridArea=revealed.style.gridArea='1 / 1';
        revealed.style.clipPath='inset(0 100% 0 0)';
        stack.append(original,revealed);
      }
    }
    if (instant) {
      setTimeout(callback, 750);
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.className = 'gacha-card-scratch';
    card.appendChild(canvas);
    const rect = card.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width - 12));
    const height = 25;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    function cover() {
      const grad = ctx.createLinearGradient(0, 0, width, height);
      grad.addColorStop(0, '#263b46');
      grad.addColorStop(0.5, '#101f2a');
      grad.addColorStop(1, '#314b58');
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = 'rgba(216, 178, 106, 0.8)';
      ctx.font = '10px "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('刮开功勋', width / 2, height / 2);
    }
    cover();
    const start = performance.now();
    const scratchMs = 260;
    function frame(now) {
      const t = Math.min(1, (now - start) / scratchMs);
      const edge = -18 + (width + 36) * t;
      if (revealed) {
        const cut=100*t;
        original.style.clipPath='inset(0 0 0 '+cut+'%)';
        revealed.style.clipPath='inset(0 '+(100-cut)+'% 0 0)';
        if (t===1) {
          revealed.style.clipPath='';
          original.parentNode.replaceWith(revealed);
        }
      }
      ctx.globalCompositeOperation = 'destination-out';
      // 自动刮开的锯齿笔触
      for (let i = 0; i < 7; i++) {
        const y = 2 + Math.random() * (height - 4);
        const x = edge - Math.random() * 26;
        ctx.beginPath();
        ctx.ellipse(x, y, 10 + Math.random() * 8, 4 + Math.random() * 4, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.clearRect(0, 0, Math.max(0, edge - 18), height);
      if (t < 1) {
        requestAnimationFrame(frame);
      } else {
        canvas.style.transition = 'opacity 120ms ease';
        canvas.style.opacity = '0';
        setTimeout(function () {
          canvas.remove();
          // 刮开后停一会，让玩家看清功勋舰，再进入下一轮。
          setTimeout(callback, 1800);
        }, 130);
      }
    }
    requestAnimationFrame(frame);
  }

  function startGacha(fleet, cardTitle, cardRange) {
    if (gachaActive || !fleet || !fleet.length) return;
    const overlay = $('#gachaOverlay');
    const track = $('#gachaTrack');
    const picked = $('#gachaPicked');
    const roundEl = $('#gachaRound');
    if (!overlay || !track || !picked || !roundEl) return;
    stopGacha();
    gachaActive = true;
    overlay.querySelector('h2').textContent = cardTitle || (S.battleEra === 'cold' ? '冷战早期' : '二战') + ' · 舰队抽选';
    overlay.querySelector('.gacha-sub').textContent = cardTitle
      ? (cardTitle.startsWith('舰船升级') || cardTitle.startsWith('舰船刷新') ? '抽取同类舰船，替换原舰' : fleet[0].category === 'submarine' ? '潜艇自动部署到敌方海域' : '抽选结束后，在己方海域放置新舰')
      : '传送带停下时选中的舰船会加入本局舰队';
    if (!cardTitle && S.mode === 'online' && !S.drafted) S.drafted = true;
    if (!cardTitle && S.mode === 'online') showLobby(false);
    overlay.hidden = false;
    picked.innerHTML = '';
    // 轮盘类别跟着实际舰队走（肉鸽开局 2 驱 1 巡、测试模式的自选舰队都不再套 GACHA_SLOTS 的顺序）
    const slots = fleet.map(function (d) { return d.drawCategory || d.category; });
    let index = 0;
    const pickedDefs = [];
    let skipCurrent = null;

    function showRound() {
      if (!gachaActive) return;
      if (index >= slots.length) {
        roundEl.textContent = cardTitle ? '抽选完成' : '舰队已确定';
        gachaTimers.push(setTimeout(stopGacha, 620));
        return;
      }
      const category = slots[index];
      const finalDef = fleet[index];
      const finalModel = finalDef.key==='shinano' && category==='carrier' ? shinanoModel() :
        finalDef.base ? finalDef : B.baseFleetDef(finalDef.classKey, 0);
      if (finalDef.art!==finalModel.art) new Image().src=shipArtPath(finalDef.art);
      const stage = cardRange || (cardTitle && rogueShipStage());
      // 肉鸽开局抽船（没有卡牌标题、不是测试模式）：轮盘只放 ROGUE.startFleet 能抽到的船
      const rogueStart = !cardTitle && !S.testMode && isRogueMode();
      const defs = gachaDisplayDefs(category, finalDef, { stage: stage, rogueStart: rogueStart });
      let selectedIndex = defs.findIndex(function (d) {
        return d.base && d.classKey === finalDef.classKey;
      });
      if (selectedIndex < 0) selectedIndex = 0;
      const cycles = 7;
      const reduceMotion = window.matchMedia &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const durationMs = reduceMotion ? 0 : (cardTitle ? 1850 : 8200);
      const settlePauseMs = reduceMotion ? 0 : 180;
      const snapMs = reduceMotion ? 0 : 320;
      function makeGachaCard(def, index) {
        const card = document.createElement('div');
        card.className = 'gacha-card rarity-frame-' + (def.rarity || 1);
        card.dataset.index = String(index);
        card.dataset.rarity = String(def.rarity || 1);
        const img = document.createElement('img');
        img.src = shipArtPath(def.art);
        img.alt = def.name;
        img.decoding = 'async';
        img.onerror = function () { this.style.display = 'none'; };
        const name = document.createElement('b');
        name.textContent = def.name;
        const meta = document.createElement('small');
        meta.textContent = (def.className || '') + ' · ' +
          (def.gachaLabel || (def.base ? '基础' : '功勋号'));
        card.appendChild(img);
        card.appendChild(name);
        card.appendChild(gachaStarBox(def));
        card.appendChild(meta);
        return card;
      }
      const cards = [];
      for (let c = 0; c < cycles; c++) {
        defs.forEach(function (def, i) {
          cards.push(makeGachaCard(def, c * defs.length + i));
        });
      }
      track.style.transition = 'none';
      track.style.transform = 'translateX(0)';
      track.innerHTML = '';
      cards.forEach(function (card) { track.appendChild(card); });
      const targetIndex = 5 * defs.length + selectedIndex;
      // 最基础的滚动动画；只在最终结果左右放高星卡，不制造假停顿。
      const rarePool = defs.filter(function (d) {
        return d.base && Number(d.rarity) >= 4 && d.classKey !== finalDef.classKey;
      });
      // 约四分之一的抽卡轮次让最终卡两侧都出现高星卡，其余轮次保持普通排列。
      if (rarePool.length && Math.random() < 0.25) {
        [-1, 1].forEach(function (side) {
          const idx = targetIndex + side;
          if (idx < 0 || idx >= track.children.length) return;
          const decoy = rarePool[Math.floor(Math.random() * rarePool.length)];
          track.replaceChild(makeGachaCard(decoy, idx), track.children[idx]);
        });
      }
      const target = track.children[targetIndex];
      const viewport = $('.gacha-viewport');
      const viewWidth = viewport ? viewport.clientWidth : 0;
      function cardOffset(card) {
        if (!card) return 0;
        return card.offsetLeft + card.offsetWidth / 2 - viewWidth / 2;
      }
      const targetOffset = cardOffset(target);
      const cardWidth = target ? target.offsetWidth : 166;
      const settleShift = (Math.random() < 0.5 ? -1 : 1) *
        cardWidth * (0.20 + Math.random() * 0.24);
      const settleOffset = targetOffset + settleShift;
      void track.offsetWidth;
      track.style.transition = 'transform ' + durationMs +
        'ms cubic-bezier(0.06, 0.68, 0.12, 1)';
      track.style.transform = 'translateX(' + (-settleOffset) + 'px)';
      roundEl.textContent = (index + 1) + ' / ' + slots.length +
        ' · ' + (B.SHIP_CATEGORIES.find(function (c) { return c.key === category; }) || {}).name;

      let finished = false;
      function finishRound(instant) {
        if (finished || !gachaActive) return;
        finished = true;
        clearGachaTimers();
        if (finalDef && !finalDef.base && target) {
          target.classList.add('is-honored-glow', 'honor-glow-' + finalDef.rarity);
        }
        autoScratchCard(target, finalDef, finalModel, function () {
          if (!gachaActive) return;
          pickedDefs.push(finalDef);
          const chip = document.createElement('span');
          chip.textContent = finalDef.name;
          if (cardTitle && !finalDef.base) chip.textContent += '（型号★' + modelRarity(finalDef) + '，功勋★' + finalDef.rarity + '）';
          else chip.appendChild(rarityStars(finalDef.rarity, 'gacha-picked-rarity'));
          picked.appendChild(chip);
          index++;
          showRound();
        }, !!instant);
      }
      skipCurrent = function () {
        if (finished || !gachaActive) return;
        clearGachaTimers();
        track.style.transition = 'transform 220ms cubic-bezier(0.2, 0.85, 0.2, 1)';
        track.style.transform = 'translateX(' + (-targetOffset) + 'px)';
        gachaTimers.push(setTimeout(function () {
          finishRound(true);
        }, 240));
      };
      gachaTimers.push(setTimeout(function () {
        if (!gachaActive) return;
        track.style.transition = 'transform ' + snapMs + 'ms cubic-bezier(0.2, 0.85, 0.2, 1)';
        track.style.transform = 'translateX(' + (-targetOffset) + 'px)';
        gachaTimers.push(setTimeout(finishRound, snapMs + 40));
      }, durationMs + settlePauseMs));
    }

    const skip = $('#btnSkipGacha');
    if (skip) {
      skip.onclick = function () {
        if (skipCurrent) skipCurrent();
      };
    }
    showRound();
  }

  function markLobbyReady() {
    if (S.mode !== 'online' || S.drafted || S.lobbyReady) return;
    if (!S.net) return;
    S.lobbyReady = true;
    renderEraSwitches();
    if (S.testMode) S.ready = true;
    if (S.role === 'host') {
      S.net.setHostState({ lobbyReady: S.lobbyReady,
        battleEra: S.battleEra,
        phase: S.game.phase,
        guestId: S.game.guestId || (S.guestPresence && S.guestPresence.id) || null,
        ready: S.ready,
        draft: false,
        fleet: fleetSummary(S.fleet),
      });
    } else {
      S.net.setGuestState({
        lobbyReady: S.lobbyReady,
        ready: S.ready,
        boardHash: S.board ? B.hash(S.board) : '',
        fleet: fleetSummary(S.fleet),
      });
      const target = targetId();
      if (target) S.net.publishShot(target, { action: 'lobbyReady', by: 'guest' });
    }
    renderAll();
    maybeStartDraft();
  }

  function maybeStartDraft() {
    if (S.mode !== 'online' || S.role !== 'host' || S.drafted || !S.lobbyReady) return;
    const opponent = S.guestPresence;
    if (!opponent || !opponent.lobbyReady) return;
    if (S.testMode) {
      hostStartBattle();
      return;
    }
    beginDraft(false);
  }

  function beginDraft(fromHost) {
    if (S.mode !== 'online' || S.drafted || !S.lobbyReady) return;
    if (S.role === 'guest' && !fromHost) return;
    if (!fromHost) {
      const opponent = S.guestPresence;
      if (!opponent || !opponent.lobbyReady) return;
    }
    S.drafted = true;
    S.ready = false;
    S.board = null;
    S.fleet = newPlayerFleet();
    // 大厅可切换时代，正式抽选后替换进房时缓存的临时舰队。
    saveFleet();
    S.gachaPending = false;
    S.selKey = firstUnplaced();
    setScreen('place');
    renderPlace();
    if (S.role === 'host' && S.net) {
      S.game.drafting = true;
      S.game.ts = Date.now();
      S.net.setHostState({
        phase: S.game.phase,
        battleEra: S.battleEra,
        guestId: S.game.guestId || (S.guestPresence && S.guestPresence.id) || null,
        ready: false,
        lobbyReady: true,
        draft: true,
        fleet: fleetSummary(S.fleet),
      });
      publishBattleState(S.game);
      const target = targetId();
      if (target) S.net.publishShot(target, { action: 'draft', by: 'host', battleMode: normBattleMode(S.battleMode), battleEra: S.battleEra });
    } else if (S.role === 'guest' && S.net) {
      S.net.setGuestState({
        lobbyReady: true,
        ready: false,
        boardHash: '',
        fleet: fleetSummary(S.fleet),
      });
    }
    startGacha(S.fleet);
  }

  function showLobby(visible) {
    $('#placeLobby').hidden = !visible;
    $('#placeLayout').hidden = visible;
    if (visible) showHarbor('lobby');
    else delete document.body.dataset.menu;
  }

  function renderLobby() {
    renderEraSwitches();
    const list = $('#lobbyPlayers');
    const btn = $('#btnLobbyReady');
    if (!list || !btn) return;
    const findingHost = S.role === 'guest' && !S.joined;
    const mode = $('#modeSwitch [data-mode="' + normBattleMode(S.battleMode) + '"]');
    $('#lobbyMode').textContent = S.testMode ? '测试模式' : (findingHost ? '正在加入' : mode.textContent);
    list.innerHTML = '';
    ['host', 'guest'].forEach(function (side) {
      const you = S.role === side;
      const host = side === 'host';
      const player = you ? S : (host ? S.hostPresence : S.guestPresence);
      const li = document.createElement('li');
      li.className = 'lobby-player';
      if (!player) {
        li.classList.add('is-empty');
        li.textContent = host ? '等待房主响应' : '等待好友加入';
      } else {
        const offline = !you && player.online === false;
        const role = document.createElement('span');
        role.className = 'lobby-role';
        role.textContent = host ? '房主' : '客人';
        const name = document.createElement('span');
        name.className = 'lobby-name';
        name.textContent = displayName(player.name) + (you ? '（你）' : '');
        const status = document.createElement('span');
        status.className = 'lobby-ready';
        status.textContent = offline ? '离线' : (player.lobbyReady ? '已准备' : '未准备');
        li.classList.toggle('is-ready', !offline && !!player.lobbyReady);
        li.append(role, name, status);
      }
      list.appendChild(li);
    });
    const waiting = !S.net || findingHost;
    btn.querySelector('span').textContent = S.lobbyReady ? '已准备' : (waiting ? '等待连接' : '准备');
    btn.classList.toggle('is-ready', !!S.lobbyReady);
    btn.disabled = S.lobbyReady || waiting;
  }

  function renderPlace() {
    const online = S.mode === 'online';
    const codeText = online ? N.formatCode(S.code) : 'SOLO';
    $('#placeCode').textContent = codeText;
    $('#placeBroker').textContent = online ? broker().short : '离线';
    renderPlayers($('#placePlayers'));

    $('#btnCopyCode').hidden = !online;
    $('#btnCopyLink').hidden = !online;

    const inLobby = online && !S.drafted;
    showLobby(inLobby);
    if (inLobby) {
      renderLobby();
      return;
    }
    if (S.mode === 'solo' && S.gachaPending) {
      S.gachaPending = false;
      startGacha(S.fleet);
    }

    // 提示
    let hint = '';
    if (S.selKey) {
      const def = B.fleetDef(S.selKey);
      hint = '放置 ' + def.name + '（' +
      ((def.width || 1) + '×' + def.len) +
      '，' + (S.dir === 'h' ? '横向' : '竖向') + '）';
    } else if (fleetReady()) {
      hint = '舰队已全部就位';
    } else {
      hint = '点击格子放置舰艇';
    }
    if (S.hover && S.selKey) {
      const pv = previewShip();
      if (pv && !pv.valid) hint = '这个位置放不下，按 R 旋转或换一格';
    }
    $('#placeHint').textContent = hint;
    $('#placeSub').textContent = online
      ? (S.ready ? '已准备，等待对手开始；本回合不能再修改布阵。' : '点选舰艇放到棋盘；点已放置的舰艇可重新摆放。布阵只保存在本机。')
      : '点选舰艇放到棋盘；点已放置的舰艇可重新摆放。';

    renderFleetList();
    renderPlaceGrid();

    const ready = fleetReady();
    const locked = online && S.ready;
    ['btnRotate', 'btnRandom', 'btnClear'].forEach(function (id) {
      const control = $('#' + id);
      if (control) control.disabled = locked;
    });
    const btn = $('#btnReady');
    btn.disabled = !ready || S.ready;
    if (S.ready) btn.textContent = '已准备';
    else if (S.mode === 'solo') btn.textContent = '开始战斗';
    else btn.textContent = '准备完成';

    const stateEl = $('#readyState');
    if (S.mode === 'solo') {
      stateEl.textContent = ready
        ? (subShip(S.fleet) ? '水面舰队就位，潜艇由系统部署' : '舰队已全部就位，可以开始战斗')
        : '还差 ' + (surfaceFleet(S.fleet).length - (S.board || []).length) + ' 艘水面舰';
    } else if (S.ready) {
      stateEl.textContent = '已准备，等待对手开始';
      if (S.role === 'guest' && S.hostPresence && S.hostPresence.ready) stateEl.textContent = '已准备，等待房主开始';
      if (S.role === 'host' && S.guestPresence && S.guestPresence.ready) stateEl.textContent = '双方都已准备，即将开战';
    } else if (S.role === 'host' && S.guestPresence && S.guestPresence.ready) {
      stateEl.textContent = '对手已准备，等你准备';
    } else {
      stateEl.textContent = '';
    }
  }

  function renderFleetList() {
    const list = $('#fleetList');
    if (!list) return;
    list.innerHTML = '';
    const placed = {};
    (S.board || []).forEach(function (s) { placed[s.key] = s; });
    const placementIsLocked = S.mode === 'online' && S.ready;

    S.fleet.forEach(function (def) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'fleet-item';
      if (placementIsLocked) btn.disabled = true;
      if (def.category === 'submarine') {
        btn.disabled = true;
        btn.classList.add('is-autodeploy');
      }
      if (S.selKey === def.key) btn.classList.add('is-selected');
      if (placed[def.key]) btn.classList.add('is-placed');
      btn.dataset.key = def.key;

      const icon = document.createElement('span');
      icon.className = 'fleet-icon';
      for (let i = 0; i < def.len; i++) icon.appendChild(document.createElement('i'));

      const name = document.createElement('span');
      name.className = 'fleet-name';
      name.textContent = def.name;

      const len = document.createElement('span');
      len.className = 'fleet-len';
      len.textContent = def.category === 'submarine'
        ? '系统部署' : ((def.width || 1) + '×' + def.len);
      len.title = '型号 ' + def.className + ' · HP ' + def.hp;

      btn.appendChild(icon);
      btn.appendChild(name);
      btn.appendChild(len);
      li.appendChild(btn);
      list.appendChild(li);
    });
  }

  function renderPlaceGrid() {
    const grid = $('#placeGrid');
    if (!grid) return;
    const pv = previewShip();
    const previewOk = {};
    const previewBad = {};
    if (pv) {
      pv.cells.forEach(function (p) {
        if (pv.valid) previewOk[p[0] + ',' + p[1]] = true;
        else previewBad[p[0] + ',' + p[1]] = true;
      });
    }
    const shipMap = {};
    (S.board || []).forEach(function (s) {
      B.cellsOfShip(s).forEach(function (p) { shipMap[p[0] + ',' + p[1]] = s; });
    });

    eachCell(grid, function (cell, r, c) {
      const key = r + ',' + c;
      let cls = 'cell playable';
      if (shipMap[key]) {
        cls += ' has-ship';
        if (S.selKey && shipMap[key].key === S.selKey) cls += ' is-selected';
      }
      if (previewOk[key]) cls += ' preview-ok';
      if (previewBad[key]) cls += ' preview-bad';
      cell.className = cls;
      cell.textContent = '';
    });

    renderShipSprites(grid, S.board, null);
  }

  function placementLocked() {
    return S.mode === 'online' && S.ready;
  }

  function onPlaceCell(r, c) {
    if (S.screen !== 'place') return;
    if (placementLocked()) {
      toast('已准备，不能再修改布阵', true);
      return;
    }
    const ships = S.board || [];
    const idx = B.shipAt(ships, r, c);

    if (idx >= 0) {
      // 拿起这艘船
      const ship = ships[idx];
      S.selKey = ship.key;
      S.dir = ship.dir;
      S.board = ships.filter(function (_, i) { return i !== idx; });
      S.hover = { r, c, picked: ship.key, center: hullCenter(ship) };
      renderPlace();
      return;
    }

    if (!S.selKey) {
      toast('先在右侧选一艘还没放置的舰艇');
      return;
    }
    const def = B.fleetDef(S.selKey);
    if (!def) return;
    const rest = ships.filter(function (s) { return s.key !== S.selKey; });
    const cand = placementAt(def, r, c);
    if (!B.canPlace(rest, cand)) {
      toast('这里放不下，按 R 旋转或换一格', true);
      return;
    }
    S.board = rest.concat([cand]);
    S.dir = cand.dir;
    saveBoard();
    const next = firstUnplaced();
    S.selKey = next;
    S.hover = next ? S.hover : null;
    renderPlace();
    if (!next) toast('舰队已就位，可以准备了');
  }

  function rotateShip() {
    if (S.screen !== 'place') return;
    if (placementLocked()) {
      toast('已准备，不能再修改布阵', true);
      return;
    }
    const preview = previewShip();
    if (preview && S.hover.picked !== S.selKey) {
      S.hover.picked = S.selKey;
      S.hover.center = hullCenter(preview.cand);
    }
    S.dir = S.dir === 'h' ? 'v' : 'h';
    renderPlace();
  }

  function randomizeBoard() {
    if (placementLocked()) {
      toast('已准备，不能再修改布阵', true);
      return;
    }
    S.board = B.randomFleet(surfaceFleet(S.fleet));
    S.selKey = null;
    S.hover = null;
    saveBoard();
    renderPlace();
    toast('已随机布阵');
  }

  function clearBoardPlacement() {
    if (placementLocked()) {
      toast('已准备，不能再修改布阵', true);
      return;
    }
    S.board = [];
    S.selKey = (surfaceFleet(S.fleet)[0] || {}).key || null;
    S.hover = null;
    renderPlace();
  }

  function selectFleet(key) {
    if (placementLocked()) {
      toast('已准备，不能再修改布阵', true);
      return;
    }
    const def = B.fleetDef(key);
    if (def && def.category === 'submarine') return;
    const ships = S.board || [];
    const idx = ships.findIndex(function (s) { return s.key === key; });
    if (idx >= 0) {
      const ship = ships[idx];
      S.dir = ship.dir;
      S.board = ships.filter(function (_, i) { return i !== idx; });
    }
    S.selKey = key;
    S.hover = null;
    renderPlace();
  }

  /* ---------------- 房间信息 ---------------- */

  function renderPlayers(el) {
    if (!el) return;
    el.innerHTML = '';
    if (S.mode === 'solo') {
      el.textContent = '单机演习 · 人机对战';
      return;
    }
    if (S.mode !== 'online') {
      el.textContent = '';
      return;
    }

    const list = [];
    if (S.role === 'host') {
      list.push({ name: displayName(S.name), you: true, host: true, online: true });
      if (S.guestPresence) {
        list.push({ name: displayName(S.guestPresence.name), online: S.guestPresence.online !== false });
      } else if (S.game.guestId) {
        list.push({ name: '对手', online: false });
      } else {
        list.push({ name: '等待加入…', online: false, waiting: true });
      }
    } else {
      if (S.hostPresence) list.push({ name: displayName(S.hostPresence.name), online: S.hostPresence.online !== false, host: true });
      else list.push({ name: '房主', online: false, host: true });
      list.push({ name: displayName(S.name), you: true, online: true });
    }

    list.forEach(function (p) {
      const span = document.createElement('span');
      span.className = 'player' +
        (p.you ? ' is-you' : '') +
        (p.host ? ' is-host' : '') +
        (p.online === false ? ' is-offline' : '');
      span.textContent = p.name;
      el.appendChild(span);
    });
  }

  const SVG_SHIP_ART = {
    carrier: true, battleship: true, cruiser: true, submarine: true, destroyer: true,
  };

  function shipArtPath(art) {
    return window.HarborBoot?.textures[art] ||
      'assets/ships/' + art + (SVG_SHIP_ART[art] ? '.svg' : '.png') + '?v=dd3grid';
  }

  function briefCodexDesc(key,desc,def) {
    if (key==='postDreadnought') return '本舰在场时，我方无畏级、叙弗朗级和拿骚级主副炮散布上限减少 1 格'+(desc.includes('移动上限')?'，移动上限增加 1 格':'')+'。';
    const drive=def.underwater;
    const summary={
      hydrophone:drive?'报告艇艏视野外第 3 格一圈中最近敌舰的方位，不点亮舰体。':def.base||!def.classKey?'监听艇艏视野外一圈，只报告方位，不点亮目标。':'艇艏视野外一圈可额外发现敌舰，仅供本艇使用。',
      listening:'报告艇艏附近移动敌舰的方位，保留至下回合结束。高速转场或开火后暂停监听。',
      hiddenAim:'未暴露精确或大致位置时，单发鱼雷偏差减半。',
      subSprint:'连续 2 回合未攻击，下次移动上限增加 2 格。移动超过 2 格才消耗加速机会并暂停监听。',
      periscope:'侦察艇艏附近指定的 3×3 区域，持续 2 回合。情报仅供本艇使用。冷却 3 回合。',
      boatSonar:(drive?.nuclear?'核动力，无需充电。':'高速航行更费电，通气管充电时噪音较大。')+
        '静止时'+noiseNames[drive?.noise??1]+'。艇艏近距精确观察，远处被动监听。高速或开火暂停监听，情报不共享。',
      surfaceWatch:'上浮至下回合结束，视野扩大，更易被发现，可被常规武器攻击。'+(drive?.capacity?'上浮时充满电量。':'')+'冷却 '+B.SKILLS.surfaceWatch.cooldown+' 回合。',
      bubbleDecoy:'在艇艏 3 格内制造假信号，持续 3 回合。可引开附近自导反潜鱼雷一次，对深弹和反潜火箭无效。'+
        (def.classKey==='viicCold'?'可借此移动 1 格脱离探测。限 1 次。':
          (def.skills?.includes('silentRun')?'可借此移动 1 格脱离探测。':'')+'冷却 '+B.SKILLS.bubbleDecoy.cooldown+' 回合。'),
      passiveSonar:'被动监听附近敌艇，静止艇可能漏检。噪音越大，定位越远越准。可联合定位，高速时暂停。',
      simpleHydrophone:'近距监听，只报告方位。静默目标可能漏检，高速时暂停。',
      passiveBuoy:'在己方海域监听 3 回合，可能漏检或误报。限 3 次，冷却 2 回合。',
      activeSonar:'精确定位附近敌艇至下回合结束。即使落空，远处敌艇也可能反向定位本舰。',
      dualSonar:'联合另一艘友舰搜索两舰附近敌艇，标记至下回合结束。敌艇可反向定位发声舰。',
      subPing:'精确定位艇艏附近水面舰，同时暴露本艇至下回合结束。'+(drive?.capacity?'消耗 1 点电量。':'')+'冷却 '+B.SKILLS.subPing.cooldown+' 回合。',
      silentRun:'低速且未攻击时更难被声呐发现。直接接触仍会暴露。',
      smallSub:'缩短敌方声呐探测本艇的距离。',
      operatorGuidance:'搜索到多艘敌舰时可指定目标。持续航空侦察覆盖下必定命中。',
      primeVoyage:'移动消耗 4 点行动点。移动后 2 格内有其他友方水面舰时，本舰和范围内的友舰技能冷却各缩短 1 回合，本舰只减 1 次。',
      rhineExercise:'瞄准驱逐舰或巡洋舰所在格时，本轮主炮、副炮每发增伤 1。按移动后的舰位判定。',
      northernQueen:'穹甲防护不再受距离限制，可抵御原始档位 1–4 的炮击和空袭，每次命中有 50% 概率减伤 1。',
      torpedoVeer:'水面、潜艇和机载鱼雷经过本舰上下左右相邻格时，每枚有 50% 概率转向避开本舰。',
      unfinished:'改装完成前，主炮和副炮每发伤害减半，出现小数时等概率向上或向下取整。',
      modernize:'从下回合起停火'+(desc.includes('或移动')?'并停航':'')+' 5 回合，每回合恢复 1 点血量。随后解除「半成品」，主炮增至 5 发，密集防空基础击落率升至 25%。',
      unfired:'每个未攻击回合结束时，有 50% 概率使下次主炮每发增伤 1，最多增伤 2。开火后清空。',
      secretLaunch:'入场时不增加敌方看到的舰队总数，仍可被侦察和击沉。',
      beachShip:'永久离开地图，只保留常规 460mm舰炮齐射，不再计入胜负。若无其他主力舰存活则判负。',
      fearlessTorpedo:'每枚鱼雷减伤 1–2，每枚舰载机炸弹减伤 0–1，最低为 0。',
      unsinkableHull:'最大血量增加 4 点，达到 13 点。',
      carrierConversion:'大和级功勋航母。可从战列舰池及航母池抽到，也参与航母普通型号抽取。不继承大和级技能。',
      incompleteArmament:'使用技能后，下回合全部主动技能不可用。较长冷却保留。',
      deficientControl:'每次受伤叠 1 层缺陷。回合开始时若有缺陷，失去 1 点血量并移除 2 层。该失血不叠层。',
      landingCover:'其他友方水面舰主炮瞄准本舰射程内的格子时，本舰支援射击 1–2 发，每发 0–1 伤，散布 0–2 格。',
      copenhagen:'主炮齐射后，随机 1 艘存活敌舰的航空主动技能冷却延长 1 回合。',
      medVeteran:'免疫延长冷却的效果。',
      pearlSurvivor:'受到增伤、技能卡或持续伤害时，额外伤害减少 1，最低为 0。',
      minorDamage:'回合结束时，若本回合只损失 1 点血量且仍存活，恢复 1 点。累计最多恢复 3 点。',
      aviationRefit:'侦察机侦察可选两个不同格子，各派 1 架。限 3 次，冷却 2 回合。',
      fuelLeak:'移动消耗增至 3 点行动点。',
      coconutBow:desc.includes('后退')?'首次致命伤害改为重置至 2 点血量并后退 5 格，受阻则提前停止。限 1 次。':desc,
      woundedFire:'本回合受伤至少 2 次时，下回合主炮每发命中增伤 1。',
      narrowEscape:'交战前离场，3 回合后原位满血返回。离场期间无其他主力舰存活则判负。限 1 次。',
      floatingAA:'公开舰位，最大血量降至 3 点。本舰对来袭飞机的拦截率增加 20 个百分点。限 1 次。',
      aaRefit:'主炮减至 3 发。本舰对来袭飞机的拦截率增加 20 个百分点。',
      ramSub:'移动时撞沉沿途的敌方潜艇，包括未发现的潜艇。原地转向不触发。',
      loneBattleship:'开始缩距后，若任一方剩余不超过 3 艘且本舰是我方最后一艘战列舰，沉没后向敌方隐藏击沉消息和残骸 2 回合。',
      malta:'回合结束时，双方各随机 1 艘存活舰船永久失去全部技能，可能选中本舰。一方只剩被停战的舰船时，该方恢复技能。',
      nightRam:'突入敌方海域，免费移动 1 次。敌方水面舰在 6 格内可见本舰。未撞中时留在敌方海域，只能移动。撞中首艘敌舰造成 3 伤，自损 1 点后返回，主炮和鱼雷冷却永久增加 1 回合。',
      woundedCharge:'受伤后突入敌方海域，敌方水面舰在 6 格内可见本舰。炮击基础散布降至 0 格，鱼雷角度偏差降至 ±3°。只能攻击已发现或本舰视野内的目标。血量归零后再存活 2 回合。限 1 次。',
      crossfire:'本回合或上回合被其他友舰打伤的敌舰，受到本舰每发炮弹、每枚引爆的鱼雷额外 2 伤。',
      normandy:'本舰的攻击不会触发敌舰反击。',
      pearlHarbor:'指定已发现的敌方格子，出动 5 架舰载机，每架 2 伤，散布 0–1 格。从下回合起，敌方舰载机轰炸和鱼雷轰炸机每架先减 1 伤，持续 3 回合，再加 1 伤，持续 4 回合。再次发动覆盖原效果。冷却 5 回合。',
      highVelocityAP:'主炮有机会无视重甲或装甲板，对穹甲和装甲机库效果较弱。不额外增加伤害。'
    };
    if (summary[key]) return summary[key];
    const degree=n=>n<20?'较低':n<45?'一般':n<70?'较高':'很高';
    if (def.category==='submarine') {
      desc=desc.replace(/第 (\d+) 格起每格有 \d+% 概率自爆/g,'第 $1 格起有自爆风险')
        .replace('本回合敌舰对本艇的探测距离 +2 格','本回合更易被敌舰发现')
        .replace('沿途监听 2 格内移动的敌舰','沿途监听附近移动的敌舰')
        .replace('在落点周围 2 格内追踪最近的敌舰','追踪落点附近最近的敌舰')
        .replace('末段主动搜索 2 格','末段主动搜索附近敌舰')
        .replace('驱逐舰、巡洋舰、大型舰尾流分别保留 1、2、3 回合。','大型舰尾流保留更久。')
        .replace('艇身相邻空格布置 1 枚隐蔽水雷，含斜角。','艇身相邻空格隐蔽布雷（含斜角）。')
        .replace(/限 \d+ 次。/g,'').replace(/个自己的回合/g,'回合');
    }
    return desc.replace(/（每发命中率 .*?）/g,'')
      .replace(/同类机交战，.*?%。/g,'')
      .replace(/敌舰连续 .*?原地转向不重置。/g,'敌舰停留越久越容易被发现，原地转向不重置。')
      .replace(/（第 3 格）/g,'')
      .replace(/哑弹率\s*1\/\d+/g,'有哑弹风险')
      .replace(/1\/2 概率/g,'一定概率')
      .replace(/(击落率|拦截率)为?\s*(\d+)%/g,(_,name,n)=>+n===100?'必定击落':name+degree(+n))
      .replace(/拦截率提升至 \d+%/g,'拦截率提高')
      .replace(/其余各 10%/g,'其余击落率较低')
      .replace(/独立判定 50%/g,'各有机会命中')
      .replace(/15% 的舰炮拦截/g,'舰炮拦截')
      .replace(/(\d+)%\s*概率/g,(_,n)=>n<20?'较低概率':n>=70?'较高概率':'一定概率')
      .replace(/基础监听 \d+ 格/g,'监听附近海域')
      .replace(/(本舰|终点|该舰|艇艏) \d+ 格内/g,(match,subject)=>
        ['bearingWatch','fastSweep','escortSonar','listening'].includes(key)?subject+'附近':match)
      .replace(/探测距离增加 \d+ 格/g,'探测距离增加')
      .replace(/有 (?=较低概率|一定概率|较高概率)/g,'有');
  }

  function showCodexStats(name,def,items,mode) {
    const body=$('#codexStatsBody');
    $('#codexStatsTitle').textContent=name+' · '+(mode==='battle'?'对战':'休闲')+' · 详细信息';
    body.replaceChildren();
    function section(title,text) {
      const box=document.createElement('section'), label=document.createElement('strong');
      label.textContent=title;
      box.append(label,text);
      body.append(box);
      return box;
    }
    const drive=def.underwater;
    if (def.category==='submarine') {
      section('艇艏视野与情报','从艇艏向外观察 2 格（5×5）。移动至少 3 格时缩至 1 格，上浮时扩大至 4 格。艇艏观察和潜望镜情报仅供本艇使用。'+
        (drive?'潜航时不受常规炮击伤害。':'潜航时仍可受到常规炮击伤害。'));
      if (!drive) {
        const maxSpeed=(def.move||2)+(def.skills.includes('subSprint')?2:0);
        const rows=Array.from({length:maxSpeed+2},(_,i)=>{
          const firing=i>maxSpeed;
          const {chance,reach,radius}=listeningNoise({key:def.key,travelAt:0,speed:i,fireAt:firing?0:null},0);
          return (firing?'开火或充电':i?'移动 '+i+' 格':'静止')+'　发现率 '+Math.round(chance*100)+'%　距离 '+reach+' 格　误差 '+radius+' 格';
        });
        section('航行噪声 · 被动监听','标准单站数据，静默航行等修正另计。\n'+rows.join('\n'));
      }
    }
    if (def.batteryPack) {
      const pack=def.batteryPack;
      const range=Math.min(def.move+(def.skills.includes('subSprint')?2:0),travelCosts.length-1);
      section('动力与续航','电量上限 '+pack.capacity+'。'+travelCosts.slice(1,range+1).map((n,i)=>'移动 '+(i+1)+' 格耗 '+n+' 点').join('，')+'。静止、转向、被动监听和发射鱼雷不耗电。'+
        '充电消耗 1 技能点，原地充电会产生较大噪音。'+(pack.charge==='snorkel'?
          '使用通气管保持潜航，恢复 '+B.SKILLS.snorkel.recharge+' 点电量，不超过上限。':
          '上浮充满电量，至下回合结束自动下潜。上浮期间普通敌舰 4 格、反潜舰 5 格内可目视发现本艇。'));
    }
    if (drive) {
      if (drive.nuclear) section('动力与续航','核动力，无电量限制。');
      section('本艇噪声','静止与移动 1 格均为 '+drive.noise+' 级。每多移 1 格增加 1 级，最高 5 级。发射鱼雷或充电至少 4 级。'+(def.skills.includes('reactorNoise')?'连续两回合发射鱼雷后，下回合基础噪声增加 1 级。':''));
    }
    if (drive || items.some(x=>['passiveBuoy','passiveSonar','simpleHydrophone'].includes(x.key))) {
      const box=section('被动监听 · 冷战潜艇','标准单站数据。简易听音器固定基础距离 4 格，仅报告方位。静默航行等修正另计。');
      const table=document.createElement('table');
      [['噪声','发现率','距离','误差半径'],...noiseLevels.map(([p,r,e],i)=>[i+' · '+noiseNames[i],Math.round(p*100)+'%',r+' 格',e+' 格'])].forEach((row,i)=>{
        const tr=table.insertRow();
        for (const value of row) {
          const cell=document.createElement(i?'td':'th');
          cell.textContent=value;
          tr.append(cell);
        }
      });
      box.append(table,'每多一站成功监听，误差半径缩小 1 格，最多缩小 2 格。误差为零时精确定位。');
    }
    if (items.some(x=>['vtAntiAir','aaNet','dualMainAA','closeAA','denseAA','aaBarrage','dualPurpose','sanshikiAA','assignedEscort','escortCommand','alertWatch'].includes(x.key))) {
      section('常规防空炮','对喷气机的击落率为基础值的 '+Math.round(B.JET_AA_FACTOR.conventional*100)+'%，不产生散布干扰。');
    }
    for (const {key,def:sk} of items) {
      let text=skillDescFor(sk,mode);
      if (sk.gun && Number.isFinite(sk.damageMin) && Number.isFinite(sk.damageMax)) {
        const count=sk.damageMax-sk.damageMin+1;
        const weights=Array.from({length:count},(_,i)=>{
          const percent=count===1 || sk.highDamagePercent==null?100/count:i?sk.highDamagePercent:100-sk.highDamagePercent;
          return (sk.damageMin+i)+' 伤 '+Number(percent.toFixed(2))+'%';
        });
        text+='\n命中后单发基础伤害　'+weights.join('　/　');
      }
      if (key==='boatSonar') text+='\n监听距离另按目标调整。护卫舰与驱逐舰 −2 格，巡洋舰 −1 格。目标每移动 1 格增加 1 格，最多增加 4 格。';
      section(sk.name,text);
    }
    openDialog('codexStats');
    body.scrollTop=0;
  }

  function codexCategoryOf(cls) {
    return cls?.underwater?.nuclear?'nuclearSub':cls?.category;
  }
  function codexGroups() {
    const order = ['carrier', 'battleship', 'cruiser', 'destroyer', 'frigate','submarine','nuclearSub'];
    const groups=B.SHIP_CATEGORIES.map(cat=>cat.key==='submarine'?{...cat,name:'常规潜艇'}:cat);
    groups.push({key:'nuclearSub',name:'核潜艇'});
    return groups.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)).map(function (cat) {
      const models = [];
      const ships = [];
      Object.keys(B.SHIP_CLASSES).forEach(function (classKey) {
        const cls = B.SHIP_CLASSES[classKey];
        if (codexCategoryOf(cls) !== cat.key) return;
        const classShips = [];
        Object.keys(B.SHIPS).forEach(function (shipKey) {
          if (B.SHIPS[shipKey].classKey !== classKey) return;
          const def = B.fleetDef(shipKey);
          if (def) { classShips.push(def); ships.push(def); }
        });
        classShips.sort(function (a, b) {
          return (Number(b.rarity) || 0) - (Number(a.rarity) || 0) ||
            String(a.name).localeCompare(String(b.name), 'zh-CN');
        });
        models.push({ cls: cls, ships: classShips });
      });
      models.sort(function (a, b) {
        return (Number(b.cls.rarity) || 0) - (Number(a.cls.rarity) || 0) ||
          String(a.cls.name).localeCompare(String(b.cls.name), 'zh-CN');
      });
      ships.sort(function (a, b) {
        return (Number(b.rarity) || 0) - (Number(a.rarity) || 0) ||
          String(a.name).localeCompare(String(b.name), 'zh-CN');
      });
      return { cat: cat, models: models, ships: ships };
    }).filter(function (c) { return c.models.length > 0; });
  }

  function codexFilteredGroups(tag = S.codexTag) {
    const mode = S.codexMode || DEFAULT_CODEX_MODE;
    const era = S.codexEra || 'ww2';
    return codexGroups().map(function (cg) {
      const models = cg.models.filter(function (m) {
        const cls = m.cls;
        const modes = Array.isArray(cls.modes) ? cls.modes : ['casual', 'battle'];
        return (cls.era || 'ww2') === era && modes.indexOf(mode) >= 0;
      }).map(function (m) {
        return {
          cls: m.cls,
          onlyHonors: !B.matchesShipTags(m.cls, tag, mode),
          ships: m.ships.filter(function (d) {
            const modes = Array.isArray(d.modes) ? d.modes : ['casual', 'battle'];
            return (d.era || 'ww2') === era && modes.indexOf(mode) >= 0 && B.matchesShipTags(d, tag, mode);
          }),
        };
      }).filter(m => !m.onlyHonors || m.ships.some(d => d.key !== m.cls.key || d.honored));
      const ships = [];
      models.forEach(function (m) { m.ships.forEach(function (s) { ships.push(s); }); });
      return { cat: cg.cat, models: models, ships: ships };
    }).filter(function (cg) { return cg.models.length > 0; });
  }

  function renderCodexTagFilter() {
    const select = $('#codexTag');
    if (!select) return;
    const scope = S.codexEra + '/' + S.codexMode;
    if (select.dataset.scope !== scope) {
      const available = new Set();
      for (const group of codexFilteredGroups('')) {
        for (const def of [...group.models.map(m => m.cls), ...group.ships]) {
          B.shipTagsForMode(def, S.codexMode).forEach(t => available.add(t));
        }
      }
      select.replaceChildren(select.options[0]);
      for (const [label,tags] of [['舰船定位',B.SHIP_ROLES],...Object.entries(B.ROLE_GROUPS),['通用特性',B.SHIP_TRAITS]]) {
        const group = document.createElement('optgroup');
        group.label = label;
        for (const tag of tags.filter(t => available.has(t))) {
          const option = document.createElement('option');
          option.value = option.textContent = tag;
          group.appendChild(option);
        }
        if (group.children.length) select.appendChild(group);
      }
      select.disabled = !available.size;
      select.dataset.scope = scope;
    }
    select.value = S.codexTag;
  }

  function renderCodex() {
    const classesEl = $('#codexClasses');
    const detail = $('#codexDetail');
    if (!classesEl || !detail) return;

    renderCodexTagFilter();
    const categories = codexFilteredGroups();
    document.querySelectorAll('.codex-mode-btn').forEach(function (b) {
      b.classList.toggle('is-active', b.dataset.codexMode === S.codexMode);
    });
    let eraLabel = '';
    document.querySelectorAll('.codex-era-btn').forEach(function (b) {
      const selected = b.dataset.codexEra === S.codexEra;
      b.classList.toggle('is-active', selected);
      b.setAttribute('aria-pressed', String(selected));
      if (selected) eraLabel = b.textContent + (b.title ? '（' + b.title + '）' : '');
    });
    if (!categories.length) {
      classesEl.innerHTML = '';
      const emptyList = document.createElement('div');
      emptyList.className = 'codex-ship-empty';
      emptyList.textContent = eraLabel;
      classesEl.appendChild(emptyList);
      detail.innerHTML = '';
      const emptyDetail = document.createElement('div');
      emptyDetail.className = 'codex-ship-empty';
      emptyDetail.textContent = S.codexTag ? '当前模式下没有符合该标签的舰船。' : '当前模式下暂无已实装舰船。';
      detail.appendChild(emptyDetail);
      return;
    }
    let catGroup = categories.find(function (c) { return c.cat.key === S.codexCategory; });
    if (!catGroup) {
      catGroup = categories.find(function (c) {
        return c.models.some(function (m) { return m.cls.key === S.codexClass; });
      }) || categories[0];
    }
    S.codexCategory = catGroup.cat.key;
    if (!catGroup.models.some(function (m) { return m.cls.key === S.codexClass; })) {
      S.codexClass = catGroup.models[0] ? catGroup.models[0].cls.key : '';
      S.codexShip = '';
    }
    const group = catGroup.models.find(function (m) { return m.cls.key === S.codexClass; }) || catGroup.models[0];
    if (!group) return;
    S.codexTier = group.cls.rarity;
    const selected = group.cls.key;
    S.codexClass = selected;
    // 只把具体功勋号列在型号下面；与型号同名的 1 号舰不当作功勋号。
    const visibleShips = group.ships.filter(function (d) { return d.key !== group.cls.key || d.honored; });
    let shipDef = null;
    if (S.codexShip) {
      shipDef = visibleShips.find(function (d) { return d.key === S.codexShip; }) || null;
      if (!shipDef) S.codexShip = '';
    }
    // 专属技能命中筛选时，直接展示对应功勋舰，避免把技能算给整个型号。
    if (!shipDef && group.onlyHonors) {
      shipDef = visibleShips[0];
      S.codexShip = shipDef.key;
    }

    classesEl.innerHTML = '';
    categories.forEach(function (cg) {
      const catWrap = document.createElement('div');
      catWrap.className = 'codex-category-group';
      const catBtn = document.createElement('button');
      catBtn.type = 'button';
      const catOpen = S.codexDepth >= 1 && cg.cat.key === S.codexCategory;
      catBtn.setAttribute('aria-expanded', String(catOpen));
      catBtn.className = 'codex-category-item' + (catOpen ? ' is-active' : '');
      catBtn.dataset.category = cg.cat.key;
      const catName = document.createElement('span');
      catName.className = 'codex-category-name';
      catName.textContent = cg.cat.name;
      const catMeta = document.createElement('span');
      catMeta.className = 'codex-class-meta';
      catMeta.textContent = (catOpen ? '▾ ' : '▸ ') + cg.models.length + ' 型';
      catBtn.appendChild(catName);
      catBtn.appendChild(catMeta);
      catWrap.appendChild(catBtn);

      if (catOpen) {
        const catTiers = [5, 4, 3, 2, 1].filter(function (tier) {
          return cg.models.some(function (m) { return m.cls.rarity === tier; });
        });
        catTiers.forEach(function (tier) {
          const tierModels = cg.models.filter(function (m) { return m.cls.rarity === tier; });
          const tierWrap = document.createElement('div');
          tierWrap.className = 'codex-tier-group';
          const tierBtn = document.createElement('button');
          tierBtn.type = 'button';
          const tierOpen = S.codexDepth >= 2 && tier === S.codexTier;
          tierBtn.setAttribute('aria-expanded', String(tierOpen));
          tierBtn.className = 'codex-tier-item' + (tierOpen ? ' is-active' : '');
          tierBtn.dataset.tier = String(tier);
          const tierName = document.createElement('span');
          tierName.className = 'codex-tier-name';
          tierName.appendChild(rarityStars(tier, 'codex-tier-stars'));
          const tierMeta = document.createElement('span');
          tierMeta.className = 'codex-class-meta';
          tierMeta.textContent = (tierOpen ? '▾ ' : '▸ ') + tierModels.length + ' 型';
          tierBtn.appendChild(tierName);
          tierBtn.appendChild(tierMeta);
          tierWrap.appendChild(tierBtn);

          if (tierOpen) {
            tierModels.forEach(function (g) {
          const cls = g.cls;
          const ships = g.ships.filter(function (d) { return d.key !== cls.key || d.honored; });
          const wrap = document.createElement('div');
          wrap.className = 'codex-class-group';
          const btn = document.createElement('button');
          btn.type = 'button';
          const classOpen = S.codexDepth >= 3 && cls.key === selected;
          btn.setAttribute('aria-expanded', String(classOpen));
          btn.className = 'codex-class-item' + (classOpen ? ' is-active' : '');
          btn.dataset.class = cls.key;
          const name = document.createElement('span');
          name.className = 'codex-class-name';
          name.textContent = cls.name;
          const clsFlag = nationFlag(cls);
          if (clsFlag) name.insertBefore(clsFlag, name.firstChild);
          name.appendChild(rarityStars(cls.rarity, 'codex-class-stars'));
          const meta = document.createElement('span');
          meta.className = 'codex-class-meta';
          meta.textContent = (classOpen ? '▾ ' : '▸ ') +
            (g.onlyHonors ? '仅功勋舰' : ships.length ? ships.length + ' 艘' : '型号');
          btn.appendChild(name);
          btn.appendChild(meta);
          wrap.appendChild(btn);

          if (classOpen) {
            const list = document.createElement('div');
            list.className = 'codex-ship-list';
            if (!ships.length) {
              const empty = document.createElement('div');
              empty.className = 'codex-ship-empty';
              empty.textContent = '型号总览';
              list.appendChild(empty);
            }
            ships.forEach(function (def) {
              const item = document.createElement('button');
              item.type = 'button';
              item.className = 'codex-ship-item' + (shipDef && shipDef.key === def.key ? ' is-active' : '');
              item.dataset.ship = def.key;
              const itemName = document.createElement('span');
              itemName.textContent = def.name;
              const itemFlag = nationFlag(def);
              if (itemFlag) itemName.insertBefore(itemFlag, itemName.firstChild);
              item.appendChild(itemName);
              item.appendChild(rarityStars(def.rarity, 'codex-ship-stars'));
              list.appendChild(item);
            });
            wrap.appendChild(list);
          }
          tierWrap.appendChild(wrap);
            });
          }
          catWrap.appendChild(tierWrap);
        });
      }
      classesEl.appendChild(catWrap);
    });

    const cls = group.cls;
    const model = shipDef || {
      key: cls.key, name: cls.name, className: cls.name,
      len: cls.len, width: cls.width || 1, hp: cls.hp, art: cls.art, skills: cls.skills || [], rarity: cls.rarity,
    };
    const implemented = !!B.baseFleetDef(cls.key, 0) || !!shipDef || group.ships.length > 0;
    const artKey = model.art || cls.art;
    const hpKnown = model.hp != null && model.hp !== '' && Number.isFinite(Number(model.hp));

    detail.innerHTML = '';

    const head = document.createElement('div');
    head.className = 'codex-class-head';

    const art = document.createElement('div');
    art.className = 'codex-art codex-model-art';
    const img = document.createElement('img');
    img.alt = model.name;
    const verticalCodexArt = ['uclass','viia','serie600','ixc','i15','i400','viic41','tclass','xxi', 'wickes', 'z1934', 'navigatori', 'fletcher', 'kagero', 'tribal', 'benson', 'fubuki', 'mogador', 'sumner', 'akizuki', 'gearing', 'battle', 'omaha', 'konigsberg', 'dido', 'brooklyn', 'mogami', 'neworleans', 'cleveland', 'zara', 'takao', 'baltimore', 'tone', 'desmoines', 'kinggeorgev', 'bismarck', 'veneto', 'richelieu', 'vanguard', 'illustrious', 'arkroyal', 'shoho', 'ryuho', 'shokaku', 'soryu', 'hiryu', 'sable'].indexOf(artKey) >= 0;
    if (verticalCodexArt) {
      img.src = shipArtPath(artKey + '-vertical');
      img.className = 'codex-art-vertical codex-art-' + artKey;
    } else {
      img.src = shipArtPath(artKey);
    }
    img.decoding = 'async';
    img.title = '在贴图上滚动滚轮缩放，移到文字区域滚动技能表';
    img.dataset.zoom = '1.25';
    img.style.scale = img.dataset.zoom;
    img.onerror = function () { this.style.display = 'none'; };
    art.appendChild(img);

    const title = document.createElement('div');
    title.className = 'codex-class-title';
    const h3 = document.createElement('h3');
    h3.textContent = model.name;
    const modelFlag = nationFlag(shipDef || cls);
    if (modelFlag) h3.insertBefore(modelFlag, h3.firstChild);
    h3.appendChild(rarityStars(model.rarity, 'codex-model-stars'));
    if (!shipDef) {
      const badge = document.createElement('span');
      badge.className = 'codex-badge' + (implemented ? '' : ' is-muted');
      badge.textContent = implemented ? '型号' : '未实装';
      h3.appendChild(badge);
    }
    title.appendChild(h3);

    const sub = document.createElement('div');
    sub.className = 'codex-model-sub';
    sub.textContent = shipDef ? shipDef.className : '型号总览';
    title.appendChild(sub);

    const tags = document.createElement('div');
    tags.className = 'codex-tags';
    B.shipTagsForMode(shipDef || cls, S.codexMode).forEach(function (tag, index) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'codex-tag' + (B.SHIP_ROLES.includes(tag) ? ' is-role' : '');
      chip.dataset.tag = tag;
      chip.textContent = tag;
      chip.setAttribute('aria-pressed', String(tag === S.codexTag));
      chip.title = (index === 0 ? '主定位' : B.SHIP_ROLES.includes(tag) ? '副定位' : '作战能力') +
        (tag === S.codexTag ? ' · 点击取消筛选' : ' · 点击筛选同类舰船');
      tags.appendChild(chip);
    });
    if (!B.countsForVictory(shipDef||cls)) {
      const mark=document.createElement('span');
      mark.className='fleet-aux-mark';
      mark.textContent='◇ 不计入胜负';
      tags.appendChild(mark);
    }
    title.appendChild(tags);

    const stats = document.createElement('div');
    stats.className = 'codex-stats';
    function addStat(text) {
      const s = document.createElement('span');
      s.className = 'codex-stat';
      s.textContent = text;
      stats.appendChild(s);
    }
    addStat((model.width || 1) + '×' + model.len);
    addStat(hpKnown ? 'HP ' + model.hp : 'HP 待定');
    // 移动信息只在对战模式图鉴显示；休闲模式没有移动力/行动点概念
    if (S.codexMode === 'battle') {
      const mvStatPts = shipDef ? (Number(shipDef.move) || 0) : (Number(cls.move) || 0);
      const mvStatCost = cls.category === 'submarine' ? 0 : B.moveCostOf(shipDef || cls);
      addStat('移动 ' + mvStatPts + ' 格');
      addStat('移动耗 ' + mvStatCost + ' 行动点');
    }
    if (cls.category === 'submarine') {
      addStat('艇艏近距观察 · 情报不共享');
      if (!cls.underwater) addStat('静止时噪音极小');
      if (cls.batteryPack) addStat('电量 '+cls.batteryPack.capacity+' · '+B.SKILLS[cls.batteryPack.charge].name);
      else if (cls.underwater?.nuclear) addStat('核动力');
    }
    title.appendChild(stats);

    const displayKeys = B.skillKeysForMode(shipDef || cls, S.codexMode);
    const skillDefs = displayKeys.map(function (k) {
      return { key: k, def: B.skillForMode(shipDef || cls, B.SKILLS[k], S.codexMode) };
    }).filter(function (x) { return !!x.def; });
    const passiveDefs = skillDefs.filter(function (x) {
      return x.def.passive || x.def.auto;
    });
    const wing=B.fighterWing(shipDef || cls);
    if (wing) passiveDefs.unshift({key:'combatPatrol',def:{name:'舰载战斗机巡逻',
      desc:(wing.fighterType==='jet'?'喷气式':'活塞式')+'战斗机巡逻 '+wing.size+' 架，每批出击护航 '+escortCountText(wing)+
        ' 架。'+({gun:'',wvr:'视距内导弹 · ',bvr:'超视距导弹 · '})[wing.kind]+wing.weaponName+
        '。同类机交战，护航击落率 '+Math.round(wing.escortRate*100)+'%，巡逻拦截率 '+
        Math.round((wing.fighterType==='jet'?wing.jetRate:wing.rate)*100)+'%。全损后停飞 '+wing.delay+
        ' 回合再补齐。'+(wing.airReach?'拦截范围延伸至海域外 '+wing.airReach+' 格。':
          wing.fighterType==='jet'?'仅拦截进入海域的飞机。':'仅拦截进入海域的活塞机。')}});
    const activeDefs = skillDefs.filter(function (x) {
      return !(x.def.passive || x.def.auto);
    });

    const more=document.createElement('button');
    more.type='button';
    more.className='codex-more';
    more.textContent='详细信息';
    more.setAttribute('aria-haspopup','dialog');
    more.onclick=()=>showCodexStats(model.name,shipDef||cls,[...passiveDefs,...activeDefs],S.codexMode);
    art.append(more);
    if (passiveDefs.length) {
      const passiveBox = document.createElement('div');
      passiveBox.className = 'codex-passive-box';
      const passiveTitle = document.createElement('div');
      passiveTitle.className = 'codex-passive-title';
      passiveTitle.textContent = '被动 / 自动触发';
      passiveBox.appendChild(passiveTitle);
      passiveDefs.forEach(function (item) {
        const row = document.createElement('div');
        row.className = 'codex-passive-row';
        const name = document.createElement('div');
        name.className = 'codex-passive-name';
        name.textContent = item.def.name;
        const text = document.createElement('div');
        text.className = 'codex-passive-desc';
        var psDesc = skillDescFor(item.def, S.codexMode);
        if (item.key === 'secondaryBattery') {
          // 图鉴里写明这艘船副炮的炮弹数（型号/功勋号均从 secondaryShells 取）
          var secN = Math.max(0, Number((shipDef || cls).secondaryShells) || 0);
          psDesc = psDesc.replace('数发', secN + ' 发');
        }
        text.textContent = codexGunRangeText(shipDef || cls, item.key) + briefCodexDesc(item.key,psDesc,shipDef||cls);
        row.appendChild(name);
        row.appendChild(text);
        passiveBox.appendChild(row);
      });
      title.appendChild(passiveBox);
    }

    const desc = document.createElement('p');
    desc.className = 'codex-class-desc';
    desc.textContent = shipDef
      ? '功勋舰具体数据；主动技能次数与效果见下方。'
      : '型号总览；具体数据与主动技能见下方。';
    title.appendChild(desc);

    head.appendChild(art);
    head.appendChild(title);
    detail.appendChild(head);

    const box = document.createElement('div');
    box.className = 'codex-skill-box';
    const h4 = document.createElement('h4');
    h4.textContent = shipDef ? '主动技能' : '型号主动技能';
    box.appendChild(h4);
    if (!activeDefs.length) {
      const p = document.createElement('p');
      p.className = 'codex-empty';
      p.textContent = shipDef ? '暂无主动技能。' : '该型号暂无主动技能。';
      box.appendChild(p);
    } else {
      activeDefs.forEach(function (item, i) {
        const sk = item.def;
        const row = document.createElement('div');
        row.className = 'codex-skill-row';
        const nameEl = document.createElement('div');
        nameEl.className = 'codex-skill-name';
        nameEl.textContent = (i + 1) + '. ' + sk.name +
          (sk.uses != null ? ' · ' + (sk.uses === Infinity ? '∞' : sk.uses) + ' 次' : '');
        const descEl = document.createElement('div');
        descEl.className = 'codex-skill-desc';
        descEl.textContent = codexGunRangeText(shipDef || cls, item.key) + briefCodexDesc(item.key,skillDescFor(sk,S.codexMode),shipDef||cls);
        row.appendChild(nameEl);
        row.appendChild(descEl);
        box.appendChild(row);
      });
    }
    detail.appendChild(box);
  }

  function openShipCodex(def) {
    const cls = B.SHIP_CLASSES[def.classKey];
    if (!cls) return;
    S.codexEra = cls.era || 'ww2';
    S.codexTag = '';
    S.codexCategory = codexCategoryOf(cls);
    S.codexClass = cls.key;
    S.codexShip = B.SHIPS[def.key] ? def.key : '';
    S.codexDepth = 3;
    openCodex(battleMoveEnabled() ? 'battle' : 'casual');
    $('#codexDetail').scrollTop = 0;
    const selected = $('#codexClasses .codex-ship-item.is-active') ||
      $('#codexClasses .codex-class-item.is-active');
    if (selected) selected.scrollIntoView({ block: 'nearest' });
  }

  function openCodex(mode = DEFAULT_CODEX_MODE) {
    if (S.codexMode !== mode) S.codexTag = '';
    S.codexMode = mode;
    openDialog('codexDialog');
    renderCodex();
  }

  function opponentOffline() {    if (S.mode !== 'online') return false;
    if (S.role === 'host') {
      if (S.game.phase === 'lobby') return false;
      return !S.guestPresence || S.guestPresence.online === false;
    }
    return !S.hostPresence || S.hostPresence.online === false;
  }

  /* ---------------- 对战渲染 ---------------- */

  /** 格子标记保留几个“回合”（turnCount）：超过之后，敌方海域的已探查/炮击标记恢复默认。 */
  const MARK_TTL_TURNS = 4;

  /** 这条炮弹标记是否已过期（击沉的船另算，永远显示）。 */
  function shotMarkExpired(shot) {
    if (shot?.obscured) return true;
    if (!battleMoveEnabled()) return false;
    const at = Number(shot && shot.at);
    if (!Number.isFinite(at)) return false;
    return ((Number(S.game && S.game.turnCount) || 0) - at) > MARK_TTL_TURNS * (S.game?.sim ? ROUND_TICKS : 1);
  }

  // 同轮同格保留最明确的战果。下一轮仍允许用新落点更新旧情报。
  function impactCellMap(shots) {
    const map = {};
    const rank = s => s.sunk ? 5 : s.hit ? (s.dmg > 0 ? 4 : 3) : s.gunMiss ? 2 : s.contact ? 1 : 0;
    for (const s of shots) {
      const key = s.r + ',' + s.c;
      const prev = map[key];
      if (prev && Number.isInteger(s.at) && prev.at === s.at && rank(prev) > rank(s)) continue;
      map[key] = s;
    }
    return map;
  }

  function impactHint(shot) {
    if (!shot || shot.scout || shot.action === 'recon' || shot.intercepted || shot.missileLost) return '';
    const old = battleMoveEnabled() && !visionFresh(shot);
    const prefix = old ? '历史落点 · ' : '';
    const result = gunImpactResult(shot);
    if (result) return prefix + '攻击时此格有敌舰 · ' + result + ' · ' + (shot.dmg || 0) + ' 点伤害';
    if (shot.gunMiss) return prefix + (B.SKILLS[shot.skill]?.missile ? '导弹' : '炮弹') +
      '未命中 · 攻击时此格有敌舰，未造成伤害';
    if (shot.hit) return prefix + (shot.dud ? '哑弹' : shot.armorBlocked ? '未击穿' :
      shot.dmg > 0 ? '命中 · 造成 ' + shot.dmg + ' 点伤害' : '命中 · 无伤害');
    return B.SKILLS[shot.skill]?.gun ? prefix + '炮弹落空 · 未发现舰体' : '';
  }

  // 单位独享的接触格与舰队共享的观察记录分开保存。相同坐标可能有多个独立来源。
  function unitIntel(side, key) {
    const boat = key && subByKey(side,key);
    return boat ? subIntel(boat) : [];
  }

  function unitIntelMap(side) {
    const map = new Map();
    for (const unit of subList(side)) {
      for (const p of unitIntel(side,unit.key)) {
        const key = p.r+','+p.c;
        if (!map.has(key)) map.set(key,{sources:new Set(),carrier:false});
        if (!p.contact) continue;
        const cell = map.get(key);
        cell.sources.add(unit.key);
        cell.carrier ||= !!p.carrier;
      }
    }
    return map;
  }

  function syncIntelViewer() {
    const viewer = $('#skillDialog')?.dataset?.intelViewer || (S.subMoveMode ? S.subMoveKey : S.armedSkill);
    for (const cell of $('#enemyGrid')?.querySelectorAll?.('[data-intel-sources]') || []) {
      const own = !!viewer && cell.dataset.intelSources.split(' ').includes(viewer);
      cell.classList.toggle('intel-owner',own);
    }
  }

  // 同一对传感器和目标只有在实际移动、开火或布设新浮标后才重新取样。重绘不重掷。
  function acousticRoll(parts) {
    let n=2166136261;
    for (const ch of [S.game.epoch,...parts].join('/')) n=Math.imul(n^ch.charCodeAt(0),16777619);
    n=Math.imul(n^(n>>>16),0x45d9f3b);
    return ((n^(n>>>16))>>>0)/4294967296;
  }
  function uncertainPoint(point,radius,seed) {
    const [r,c]=point.map((v,i)=>{
      const min=Math.max(0,v-radius), max=Math.min(B.SIZE-1,v+radius);
      return min+Math.floor(acousticRoll([...seed,i])*(max-min+1));
    });
    return {r,c,radius};
  }
  const noiseNames=['不产生航行噪音','噪音极小','轻微噪音','明显噪音','较大噪音','极大噪音'];
  const noiseLevels=[[.10,3,4],[.25,4,4],[.50,5,3],[.75,6,2],[1,8,1],[1,10,0]];
  const travelCosts=[0,1,2,4,7];
  function boatPower(sub) {
    const capacity=B.fleetDef(sub.key)?.batteryPack?.capacity;
    return capacity?sub.battery??capacity:Infinity;
  }
  function boatToolReady(sub,skill) {
    if (skill==='snorkel'||skill==='surfaceCharge') {
      const pack=B.fleetDef(sub.key)?.batteryPack;
      return pack?.charge===skill && boatPower(sub)<pack.capacity;
    }
    if (skill==='surfaceWatch') return subHas(sub,skill);
    return skill!=='subPing'||boatPower(sub)>=1;
  }
  function boatNoise(sub,tick) {
    const base=B.fleetDef(sub.key).underwater.noise+(sub.reactorAt===tick?1:0);
    const speed=sub.travelAt===tick?sub.speed:0;
    return Math.min(5,Math.max(base+Math.max(0,speed-1),sub.missileAt===tick?5:
      sub.fireAt===tick||sub.chargeAt===tick?4:0));
  }
  function listeningNoise(sub,tick) {
    if (B.fleetDef(sub.key)?.underwater) {
      const [chance,reach,radius]=noiseLevels[boatNoise(sub,tick)];
      return {chance,reach,radius};
    }
    if (sub.fireAt===tick || sub.chargeAt===tick) return {chance:1,radius:1,reach:sub.missileAt===tick?10:8};
    const speed=sub.travelAt===tick ? sub.speed : 0;
    const [chance,radius,reach]=[[.2,4,4],[.5,3,5],[.75,2,6],[.9,2,7],[1,1,8]][Math.min(4,speed||0)];
    return {chance,radius,reach};
  }
  function passiveBuoys(side) {
    return (S.game.passiveBuoys||[]).filter(b=>b.side===side && b.until>S.game.turnCount);
  }

  // 本方水听结果只在本机生成，不写入敌艇的暴露、隐蔽或技能状态。
  function passiveContacts(side) {
    const foe=side==='host'?'guest':'host', board=boardOfSide(side)||[];
    const sunk=subSunkSet(board,foe), now=S.game.turnCount;
    const tick=now-(S.game.sim?ROUND_TICKS:0);
    const exact=new Set(), areas=[], bearings=new Map(), sensors=[];
    for (const s of board) {
      const skills=B.fleetDef(s.key)?.skills||[], simple=skills.includes('simpleHydrophone');
      if (s.ghost || s.silenced || sunk.has(s.key) || (!simple && !skills.includes('passiveSonar'))) continue;
      const speed=s.lastMovedAt===tick?s.lastSpeed:0;
      if (speed>=3) continue;
      sensors.push({id:[s.key,s.lastMovedAt],key:s.key,cells:B.cellsOfShip(s),simple,loss:speed>=2?2:0});
    }
    for (const b of passiveBuoys(side)) {
      sensors.push({id:['b',b.r,b.c,b.at],cells:[[b.r,b.c]],loss:0});
      if (b.echo?.until>now) areas.push(b.echo);
    }
    for (const ship of board) {
      const cls=B.fleetDef(ship.key), skills=cls?.skills||[];
      if (ship.ghost || sunk.has(ship.key)) continue;
      const escortKey=ship.escortTurn===now?ship.previousEscort:ship.escortTarget;
      const center=skills.includes('escortSonar') ? board.find(s=>s.key===escortKey && !s.ghost && !sunk.has(s.key)) : ship;
      const range=B.SHIP_CLASSES[cls?.classKey]?.bearing ||
        (skills.includes('escortSonar')?3:skills.includes('fastSweep') && ship.lastMovedAt===tick && ship.lastSpeed>=3?4:0);
      if (!center || !range) continue;
      const hull=B.cellsOfShip(center);
      const nearest=subList(foe).map(s=>({s,d:hullGap(hull,subShapeCells(s))}))
        .filter(t=>t.d<=range).sort((a,b)=>a.d-b.d)[0];
      if (nearest) {
        const [y,x]=hull[0], [a,b]=nearestCellOf(subShapeCells(nearest.s),hull[0]);
        const direction=(a<y?'上':a>y?'下':'')+(b<x?'左':b>x?'右':'');
        bearings.set(ship.key,new Set([(center===ship?'':B.fleetDef(center.key).name+' ')+direction]));
      }
    }
    for (const sub of subList(foe)) {
      const {reach,chance,radius}=listeningNoise(sub,tick);
      const seed=[side,sub.key,sub.travelAt,sub.fireAt];
      if (sub.chargeAt!=null) seed.push(sub.chargeAt);
      let hits=0;
      for (const sensor of sensors) {
        const d=hullGap(subShapeCells(sub),sensor.cells);
        const quiet=subHas(sub,'silentRun') && sub.fireAt!==tick && sub.chargeAt!==tick && (sub.travelAt!==tick || sub.speed<=1);
        if (d>(sensor.simple?4:reach)-sensor.loss-Number(quiet) || acousticRoll([...seed,...sensor.id])>=chance) continue;
        if (sensor.simple) {
          const [y,x]=sensor.cells[0], [a,b]=subBow(sub);
          const direction=(a<y?'上':a>y?'下':'')+(b<x?'左':b>x?'右':'');
          const dirs=bearings.get(sensor.key)||new Set();
          bearings.set(sensor.key,dirs.add(direction||'附近'));
        } else hits++;
      }
      if (!hits || subVisible(sub)) continue;
      const error=Math.max(0,radius-Math.min(2,hits-1));
      if (!error) exact.add(sub.key);
      else areas.push(uncertainPoint(subBow(sub),error,seed));
    }
    return {exact,areas,bearings};
  }

  // 棋盘持有端只回传潜艇实际获得的情报。模糊接触没有目标舰号，不进入舰队锁定列表。
  function scanBoatWater(side,board,results=[]) {
    const owner=side==='host'?'guest':'host', now=S.game.turnCount;
    const sunk=subSunkSet(board,owner);
    return subList(owner).map(boat=>{
      const action=results.find(s=>s.attacker===boat.key && !s.invalid);
      const sub={...boat};
      if (action?.skill==='subBomb') sub.bombAt=turnsStartedFor(owner);
      if (requiresSurface(action?.skill)) sub.surfaceUntil=afterAttackRounds(1);
      else if (sub.surfaceUntil<=now+ROUND_TICKS) sub.surfaceUntil=0;
      const sonar=subSonarResults(board,sub);
      const visible=subAdjacentToShip(board,sub,owner);
      const sound=[];
      const speed=sub.travelAt===now ? sub.speed : 0;
      if (subHas(sub,'boatSonar') && speed<3 && sub.fireAt!==now && !isSubTorpedoSkill(action?.skill)) {
        const bow=subBow(sub);
        for (const s of board) {
          if (s.ghost || sunk.has(s.key)) continue;
          const size=({frigate:0,destroyer:0,cruiser:1,battleship:2,carrier:2})[B.fleetDef(s.key)?.category];
          if (size==null) continue;
          const motion=s.lastMovedAt===now ? s.lastSpeed||1 : 0;
          const reach=7+(!speed?2:speed===2?-2:0)+size+Math.min(4,motion)-2;
          const cells=B.cellsOfShip(s);
          if (hullGap([bow],cells)>reach || cells.some(([r,c])=>sonar.some(p=>p.r===r && p.c===c))) continue;
          const radius=motion>=3?1:motion?2:3;
          sound.push(uncertainPoint(nearestCellOf(cells,bow),radius,[owner,sub.key,sub.travelAt,s.key,s.lastMovedAt]));
        }
      }
      return {key:sub.key,visible,sonar,signals:sub.signals,sound,bearings:sub.bearings};
    });
  }

  function updateBoatWater(owner,reports) {
    const now=S.game.turnCount;
    for (const item of reports||[]) {
      const sub=subByKey(owner,item.key);
      if (!sub) continue;
      const clean=cleanSub({...sub,sonar:item.sonar,signals:item.signals,sound:item.sound,bearings:item.bearings});
      if (subHas(sub,'hydrophone')) sub.bearings=clean.bearings;
      sub.sonar=clean.sonar;
      sub.signals=clean.signals;
      sub.sound=clean.sound;
      sub.pingIntel=(sub.pingIntel||[]).filter(p=>p.until>now+ROUND_TICKS);
      const previous=sub.lastFix;
      sub.lastFix=null;
      if (item.visible || (sub.exposed && sub.fixAt==null)) {
        sub.fixAt=now;
        sub.exposed=true;
      } else {
        sub.exposed=false;
        sub.fixAt=null;
      }
      if (sub.exposed || sub.pingUntil>now+ROUND_TICKS || sub.hunterUntil>now+ROUND_TICKS || sub.gannetUntil>now+ROUND_TICKS)
        sub.lastFix={r:sub.r,c:sub.c,dir:sub.dir,until:afterAttackRounds(1)};
      else if (previous?.until>now) sub.lostFix={...previous,until:afterAttackRounds(1)};
      if (sub.approx && B.fleetDef(sub.key)?.underwater && sub.fireAt!==now) sub.approx=false;
    }
  }

  function addWarning(overlay,point) {
    const {r,c,radius}=point;
    for (let y=r-radius;y<=r+radius;y++) for (let x=c-radius;x<=c+radius;x++)
      if (B.inBounds(y,x)) overlay.cells.add(y+','+x);
    overlay.centers.set(r+','+c,[0,0]);
  }
  function drawWarning(cell,center) {
    if (!center) return;
    const badge=document.createElement('span');
    badge.className='sub-warning';
    badge.textContent='!';
    badge.style.left=(50+center[0]*100)+'%';
    badge.style.top=(50+center[1]*100)+'%';
    cell.appendChild(badge);
  }

  function subWarningArea(boats) {
    const cells=new Set(), centers=new Map();
    for (const boat of boats) {
      if (!subApproximate(boat) || subVisible(boat)) continue;
      const shape=subShapeCells(boat);
      const rows=shape.map(p=>p[0]), cols=shape.map(p=>p[1]);
      const top=Math.max(0,Math.min(...rows)-1), bottom=Math.min(B.SIZE-1,Math.max(...rows)+1);
      const left=Math.max(0,Math.min(...cols)-1), right=Math.min(B.SIZE-1,Math.max(...cols)+1);
      for (let r=top;r<=bottom;r++) for (let c=left;c<=right;c++) cells.add(r+','+c);
      const y=(top+bottom)/2, x=(left+right)/2;
      centers.set(Math.floor(y)+','+Math.floor(x),[x%1,y%1]);
    }
    return {cells,centers};
  }

  function renderBattle() {
    if (S.settling) return;
    const concede = $('#btnConcede');
    if (concede) {
      concede.hidden = S.game.phase !== 'battle';
      concede.disabled = !!S.concession;
      concede.textContent = S.concession ? '投降中…' : '投降';
    }
    if (S.game.sim && S.game.phase === 'battle') {
      const p = roundPlan();
      if (!p.skipped) p.skipped = {...S.game.stun};
      if (planning() && p.skipped[mySide()] && !p.skipTimer) {
        p.skipTimer = setTimeout(() => {
          if (p !== S.orders) return;
          p.skipTimer = null;
          if (planning() && !S.game.rogue?.draft?.[mySide()]) lockRound();
        },900);
      }
    }
    const online = S.mode === 'online';
    const g = S.game;
    const me = mySide();
    if (!S.pending && !stunnedNow() && !shipStunned(me,'illustrious') && !isSkillDisabled(me,'illustrious','taranto') && B.tarantoReady(g, me) && (!g.sim || (planning() && !S.armedSkill &&
        !actedShips(me).illustrious && !roundPlan().raidPrompted))) {
      if (g.sim) roundPlan().raidPrompted = true;
      S.activeShip = S.armedSkill = 'illustrious';
      S.armedSkillId = 'taranto';
    }
    // 老存档 / 漏记的炮弹补上当前回合戳记（4 回合后旧标记要淡出）
    (g.shots || []).forEach(function (s) { if (s && s.at == null) s.at = Number(g.turnCount) || 0; });
    checkGhostReady();
    if (g.phase === 'battle' && !g.sim) checkGuardExpiry();
    if (g.phase === 'battle' && !g.sim) checkRaiderGrace();
    if (g.phase === 'battle') setTimeout(maybeTriggerAutoRadar, 180);
    if (g.phase === 'battle' && S.mode === 'online') setTimeout(ensureOnlineSubPlacement, 220);
    if (g.phase === 'battle' && !g.sim && g.turn === me) setTimeout(applyTurnHeals, 120);
    // 肉鸽：每到自己回合开始时检查是否该发牌（单机 / 联机房主权威侧）
    if (g.phase === 'battle' && normBattleMode(g.battleMode) === 'rogue' &&
      (S.mode === 'solo' || S.role === 'host')) setTimeout(rogueTurnTick, 160);
    if (!g.sim && g.phase === 'battle' && g.stun && g.stun[g.turn] && !S.stunTimer &&
      (S.mode === 'solo' || S.role === 'host')) {
      S.stunTimer = setTimeout(skipStunnedTurn, 900);
    }
    const staleRecon = g.staleRecon && g.staleRecon[otherSide()] || [];
    const staleSet = {};
    staleRecon.forEach(function (p) { staleSet[p[0] + ',' + p[1]] = true; });
    const myShots = g.shots.map(visibleBattleShot).filter(function (s) {
      if (s.skill === 'directionalSearch' && !s.contact) return false;
      if (s.scout && s.contact && Array.isArray(s.cells) && s.cells.length &&
        s.cells.every(function (p) { return staleSet[p[0] + ',' + p[1]]; })) return false;
      return s.by === me && !s.selfFire && !B.SKILLS[s.skill]?.depth;
    });
    const foeShots = g.shots.filter(function (s) {
      if ((B.SKILLS[s.skill]?.depth && !s.hit) || s.scout || (s.privateSelf && s.owner !== me)) return false;
      return s.by !== me || (s.selfFire && s.owner === me);
    }).map(s=>guidedShot(s)?{...s,path:null}:s);
    // 情报过期：超过 4 个回合的探查 / 炮击标记恢复默认（击沉的船另算，永久显示）
    const myShotsFresh = myShots.filter(function (s) { return !shotMarkExpired(s); });
    const mySub = subMovePreview(selectedSub());
    const subOrigin = mySub && isSubTorpedoSkill(S.armedSkillId) && torpedoOrigin(mySub);
    const subRisk = subOrigin && torpedoSelfDestructOf(mySub.key,S.armedSkillId);
    const subReach = subOrigin && torpedoRangeOf(mySub.key,S.armedSkillId);
    refreshBuoys();
    const enemies = subList(otherSide());
    const listening=passiveContacts(me);
    const visibleSubs = enemies.filter(s=>subVisible(s)||listening.exact.has(s.key));
    const boatSound={cells:new Set(),centers:new Map()};
    for (const sub of subList(me)) for (const area of sub.sound||[]) addWarning(boatSound,area);
    const depthLauncher=S.depthMode && S.board?.find(s=>s.key===S.depthShip);
    const depthDef=depthLauncher && B.fleetDef(S.depthShip);
    const visibleCells = visibleSubs.flatMap(subShapeCells);
    const lastHeard = enemies.flatMap(sub => {
      const fix = listeningFix(sub) || (sub.lostFix?.until>g.turnCount && sub.lostFix);
      return fix && !fix.contact && !visibleSubs.includes(sub) ? subShapeCells({...sub,...fix}) : [];
    });
    const warningArea = subWarningArea(enemies.filter(s=>!listening.exact.has(s.key)));
    for (const area of listening.areas) addWarning(warningArea,area);
    const decoys = enemies.flatMap(sub => {
      const signal = liveDecoy(sub);
      return signal?.detected ? [{...sub,r:signal.r,c:signal.c,model:'潜艇'}] : [];
    });
    const subMoves = (S.subMoveMode && mySub && mySub.canMove)
      ? (S.mode === 'solo' ? subLegalMoves(subBoardFor(mySub.owner), mySub) : subMoveCandidates(mySub))
      : {};
    const shipMoves = {};
    if (S.shipMoveMode && S.board) {
      const mvShip = S.board.find(function (s) { return s.key === S.shipMoveKey && !s.ghost; });
      if (mvShip) {
        const mmap = surfacePreview(mvShip).cells;
        Object.keys(mmap).forEach(function (k) { shipMoves[k] = true; });
      }
    }
    const raiderMoveCells = (S.columbiaMoveMode && S.columbiaRaiderMode &&
      g.raiders && g.raiders[me]) ? raiderMoves(columbiaPreview(g.raiders[me])) : {};
    const myTrail = {};
    const myPath = {};
    const myTrailAction = myShotsFresh.length ? myShotsFresh[myShotsFresh.length - 1].actionId : '';
    const animateMine = myTrailAction && !(S.animatedTrails && S.animatedTrails[myTrailAction]);
    myShotsFresh.forEach(function (s) {
      (s.path || []).forEach(function (p,i) {
        const k = p[0] + ',' + p[1];
        myPath[k] = true;
        if (animateMine && s.actionId === myTrailAction) myTrail[k] = p[2] ?? i;
      });
    });
    if (myTrailAction) {
      if (!S.animatedTrails) S.animatedTrails = {};
      S.animatedTrails[myTrailAction] = true;
    }
    const foeTrail = {};
    const foePath = {};
    const foeTrailAction = foeShots.length ? foeShots[foeShots.length - 1].actionId : '';
    const animateFoe = foeTrailAction && !(S.animatedTrails && S.animatedTrails[foeTrailAction]);
    foeShots.forEach(function (s) {
      (s.path || []).forEach(function (p,i) {
        const k = p[0] + ',' + p[1];
        foePath[k] = true;
        if (animateFoe && s.actionId === foeTrailAction) foeTrail[k] = p[2] ?? i;
      });
    });
    if (foeTrailAction) {
      if (!S.animatedTrails) S.animatedTrails = {};
      S.animatedTrails[foeTrailAction] = true;
    }
    const myLatestImpact = latestImpactCells(myShotsFresh);
    const foeLatestImpact = latestImpactCells(foeShots);

    $('#battleCode').textContent = online ? N.formatCode(S.code) : 'SOLO';
    $('#btnCopyCode2').hidden = !online;

    const meta = $('#battleMeta');
    if (!online) {
      meta.textContent = '单机演习 · 人机对战';
    } else {
      renderPlayers(meta);
    }

    const battleScreen = $('#screen-battle');
    const guestView = online && S.role === 'guest';
    battleScreen.classList.toggle('guest-perspective', guestView);
    // 肉鸽模式：棋盘稍微收窄，给屏幕最左/最右列的卡牌腾位置
    battleScreen.classList.toggle('rogue-mode', normBattleMode(g.battleMode) === 'rogue');
    const ownTitle = $('#ownBoardTitle');
    const enemyTitle = $('#enemyBoardTitle');
    if (ownTitle && enemyTitle) {
      if (!online) {
        ownTitle.textContent = '我方海域';
        enemyTitle.textContent = '敌方海域';
      } else if (guestView) {
        ownTitle.textContent = '客机海域 · 我方';
        enemyTitle.textContent = '主机海域 · 敌方';
      } else {
        ownTitle.textContent = '主机海域 · 我方';
        enemyTitle.textContent = '客机海域 · 敌方';
      }
    }

    // 回合条
    const banner = $('#turnBanner');
    let btext = '';
    let bcls = 'turn-banner';
    if (g.phase === 'over') {
      const verdict = g.winner === 'draw' ? '平局' : g.winner === me ? '胜利' : '败北';
      const lost = g.winner === 'draw' ? '双方' : g.winner === me ? '对方' : '我方';
      btext = verdict + ' · ' + (g.conceded ? lost + '投降' : g.surrender ? '密苏里号·受降' : lost + '主力作战舰艇全灭');
      bcls += ' is-over';
    } else if (opponentOffline()) {
      btext = '对手已离线 · 等待重连';
      bcls += ' is-alert';
    } else if (g.sim && g.phase === 'battle') {
      const p = roundPlan();
      btext = g.sim.stage==='revenge' ? '正在结算沉没鱼雷' :
        g.sim.stage === 'fire' ? '正在结算攻击' : g.sim.stage === 'move' ? '双方舰船移动中'
        : g.stun?.[me] ? '受压制 · 本轮空过' : !planning() ? '已确认 · 等待对方'
        : (g.sim[otherSide()] ? '对方已确认' : '同时规划') + ' · 移动 ' + p.moves.length + ' · 攻击 ' + p.attacks.length;
      bcls += planning() ? ' is-you' : ' is-waiting';
    } else if (g.phase === 'battle' && g.stun && g.stun[g.turn]) {
      btext = g.turn === me ? '被杜立特空袭压制 · 本回合空过' : '对方被压制 · 本回合空过';
      bcls += ' is-alert';
    } else if (g.phase === 'battle' && g.turn === me) {
      btext = '你的回合 · 选择技能';
      bcls += ' is-you';
    } else if (S.mode === 'solo') {
      btext = '敌方行动中…';
      bcls += ' is-waiting';
    } else if (g.phase === 'battle') {
      btext = '对方回合 · 等待对方释放技能';
      bcls += ' is-waiting';
    } else {
      btext = '等待开局';
    }
    renderEngagementGap();
    if (g.phase === 'battle' && (g.sim || battleMoveEnabled())) {
      // 双方都确认且完成结算后才进入下一回合。
      btext = '第 ' + bigRound() + ' 回合  ·  ' + btext;
    }
    banner.className = bcls;
    banner.textContent = btext;

    // 战报状态
    $('#battleStatus').textContent = S.pending ? '等待回执…'
      : g.phase === 'over' ? '对局结束'
        : g.sim ? (planning() ? '规划中' : '已确认') : g.turn === me ? '轮到你' : '等待中';

    // 我方棋盘
    const ownGrid = $('#ownGrid');
    const enemyGrid = $('#enemyGrid');
    ownGrid.classList.toggle('aiming-asw',!!depthDef);
    const foeMap = impactCellMap(foeShots.filter(s=>!shotMarkExpired(s)));
    const foeSunk = S.board ? B.sunkKeys(S.board, foeShots) : new Set();
    const ownSunkCells = {};
    if (g.conceded === me) for (const ship of S.board || []) {
      for (const [r,c] of B.cellsOfShip(ship)) ownSunkCells[r + ',' + c] = true;
    }
    foeShots.forEach(function (s) {
      if (s.sunk && s.cells) s.cells.forEach(function (p) { ownSunkCells[p[0] + ',' + p[1]] = true; });
    });

    const ownExposedCells = {};
    ((S.game.exposed && S.game.exposed[me]) || []).forEach(function (x) {
      (x.cells || []).forEach(function (p) { ownExposedCells[p[0] + ',' + p[1]] = true; });
    });
    // 船主只知道哪些己方舰船已被发现，不显示对手的侦察中心、范围或航迹。
    const ownSpottedCells = {};
    const wakeCells = activeWakeCells(me);
    liveScoutSpotted(otherSide()).forEach(function (x) {
      const target=x.sensor==='radar' && S.board?.[B.shipAt(S.board,...x.cells[0])];
      (target ? B.cellsOfShip(target) : x.cells || []).forEach(function (p) { ownSpottedCells[p[0] + ',' + p[1]] = true; });
    });
    const depthMap = {};
    for (const ch of activeDepthCharges(me)) {
      const key = ch.r + ',' + ch.c;
      (depthMap[key] ||= []).push(Math.ceil((ch.until - (Number(g.turnCount) || 0)) / 2));
    }
    const colShip = (S.board || []).find(function (s) { return s.key === 'columbia'; });
    const colMoves = (S.columbiaMoveMode && !S.columbiaRaiderMode && colShip) ? columbiaMoves(columbiaPreview(colShip)) : {};
    const exposedEnemyCells = {};
    ((S.game.exposed && S.game.exposed[otherSide()]) || []).forEach(function (x) {
      (x.cells || []).forEach(function (p) { exposedEnemyCells[p[0] + ',' + p[1]] = true; });
    });

    const coverTargets = S.armedSkillId === 'smokeCover' && S.board && g.turn === me
      ? new Set(smokeTargets(S.armedSkill)) : null;
    eachCell(ownGrid, function (cell, r, c) {
      const key = r + ',' + c;
      const ship = S.board ? B.shipAt(S.board, r, c) : -1;
      const shot = foeMap[key];
      let cls = 'cell';
      if (ship >= 0) cls += ' has-ship';
      if (ship >= 0 && coverTargets?.has(S.board[ship])) cls += ' smoke-target';
      if (ship >= 0 && (S.board[ship].smokeUntil >= g.turnCount || S.board[ship].escapeUntil >= g.turnCount) && !foeSunk.has(S.board[ship].key)) cls += ' smoke-active';
      if (ownExposedCells[key]) cls += ' own-exposed';
      if (ownSpottedCells[key]) cls += ' own-spotted';
      if (wakeCells.has(key)) cls += ' wake-watch';
      if (foeTrail[key] !== undefined) cls += ' torpedo-trail';
      else if (foePath[key]) cls += ' scouted';
      if (foeLatestImpact[key]) cls += ' impact-latest';
      if (shot) {
        if (ownSunkCells[key] || shot.sunk) cls += ' sunk';
        else if (shot.hit || shot.gunMiss) cls += ' hit';
        else cls += shot.intercepted ? ' intercepted' : ' miss';
      } else if (ownSunkCells[key]) {
        cls += ' sunk-ship';
      }
      if (S.lastShot && !S.lastShot.scout && !B.SKILLS[S.lastShot.skill]?.depth && S.lastShot.by !== me && S.lastShot.r === r && S.lastShot.c === c) cls += ' last-shot';
      if (visibleCells.some(([y,x]) => y === r && x === c) ||
          decoys.some(sub => sub.r === r && sub.c === c)) cls += ' depth-target';
      const approx = warningArea.cells.has(key);
      if (approx) cls += ' sub-approx';
      if (depthDef && !depthInRange(depthLauncher,depthDef,S.depthSkill,r,c)) cls+=' out-of-reach';
      const heard = lastHeard.some(([y,x])=>y===r && x===c);
      if (heard) cls += ' sub-last-heard';
      if (depthMap[key]) cls += ' depth-charge';
      if (colMoves[key]) cls += ' columbia-move';
      if (shipMoves[key]) cls += ' sub-move';
      cell.className = cls;
      if (foeTrail[key] !== undefined) cell.style.setProperty('--trail-delay', (foeTrail[key] * 110) + 'ms');
      else cell.style.removeProperty('--trail-delay');
      cell.textContent = shipMoves[key] && !depthMap[key] ? '◎' : '';
      drawWarning(cell,warningArea.centers.get(key));
      if (depthMap[key]) {
        cell.title = '深水炸弹 ×' + depthMap[key].length + ' · 剩余 ' + depthMap[key].join(' / ') + ' 个己方回合';
        cell.dataset.depthTurns = depthMap[key].join(',');
      } else if (heard) {
        cell.title = '接触丢失 · 敌艇最后已知位置';
        cell.dataset.lastHeard = '1';
        delete cell.dataset.depthTurns;
      } else if (cell.dataset.depthTurns || cell.dataset.lastHeard || cell.dataset.subWarning) {
        delete cell.dataset.lastHeard;
        delete cell.dataset.depthTurns;
        cell.removeAttribute('title');
      }
      if (approx) {
        const other = (depthMap[key] || heard) ? cell.title+'\n' : '';
        cell.title = other+'潜艇模糊接触 · 橙色区域内可能有敌艇，感叹号仅表示区域中心';
        cell.dataset.subWarning='1';
      } else delete cell.dataset.subWarning;
    });
    renderShipSprites(ownGrid, S.board, foeSunk);
    renderSubWrecks(ownGrid,otherSide());
    appendBuoys(ownGrid,(g.buoys?.[me]||[]).concat(passiveBuoys(me)));
    for (const fakeSub of decoys) {
      const el = makeShipSprite(fakeSub,false);
      if (el) { el.classList.add('is-enemy-sub'); ownGrid.appendChild(el); }
    }
    for (const enemySub of visibleSubs) {
      const el = makeShipSprite(Object.assign({}, enemySub, { model: '潜艇' }), false);
      if (el) { el.classList.add('is-enemy-sub'); ownGrid.appendChild(el); }
    }

    const myMap = impactCellMap(myShotsFresh);
    const autoRadarMap = {};
    autoRadarList(me).forEach(function (x) {
      if (shotMarkExpired(x)) return;
      if (x && Number.isFinite(Number(x.r)) && Number.isFinite(Number(x.c))) {
        autoRadarMap[Number(x.r) + ',' + Number(x.c)] = x;
      }
    });
    const localIntel = unitIntelMap(me);
    const mineCells = new Set(activeMines(otherSide()).map(p => p.r+','+p.c));
    const baits = subList(me).map(liveDecoy).filter(Boolean);
    const enemySunkCells = {};
    const enemySunkKeys = new Set();
    if (g.conceded === otherSide()) for (const ship of surfaceFleet(S.enemyFleet)) enemySunkKeys.add(ship.key);
    myShots.forEach(function (s) {
      if (s.sunk) {
        if (s.ship) enemySunkKeys.add(s.ship);
        if (s.cells) s.cells.forEach(function (p) { enemySunkCells[p[0] + ',' + p[1]] = true; });
      }
    });
    // 虚假战损：这些船其实还活着，但对方视角里显示为已沉。
    const fakeEnemyKeys = new Set();
    visibleFakeWrecks(me).forEach(function (x) {
      if (!x || !x.ship) return;
      fakeEnemyKeys.add(x.ship);
      (x.cells || []).forEach(function (p) { enemySunkCells[p[0] + ',' + p[1]] = true; });
    });
    const revealedEnemyCells = {};
    myShotsFresh.forEach(function (s) {
      if (s.scout && Array.isArray(s.cells)) {
        s.cells.forEach(function (p) {
          if (Array.isArray(p) && !staleSet[p[0] + ',' + p[1]]) revealedEnemyCells[p[0] + ',' + p[1]] = true;
        });
      }
    });

    // 舰炮射程：装填的是舰炮时，把超出射程的列标出来（鱼雷/舰载机不受限）
    const armedDef = S.armedSkill ? B.fleetDef(S.armedSkill) : null;
    const armedSkillKey = S.armedSkillId || (armedDef && armedDef.skill) || '';
    const armedSkillDef = armedSkillKey ? B.SKILLS[armedSkillKey] : null;
    let gunReach = null;
    const missileReach=armedDef && missileEnvelope(me,armedDef.key,armedSkillKey);
    if (armedDef && armedSkillDef && armedSkillDef.gun && armedSkillKey !== 'deckGun') {
      gunReach = gunRangeOf(armedDef.key, armedSkillKey, gunForwardDeployed(me, armedDef.key));
    }

    // —— 侦察机·持续侦察区（只有自己看得到；对手看不到）——
    const scoutZoneLiveCells = {};
    const scoutZoneFadeCells = {};
    (function () {
      const _tc = Number(g.turnCount) || 0;
      scoutZoneList(me).forEach(function (z) {
        if (!z || !Array.isArray(z.cells)) return;
        if (scoutZoneGone(z, _tc)) return;
        const live = scoutZoneLive(z, _tc);
        z.cells.forEach(function (p) {
          const k = p[0] + ',' + p[1];
          if (live && z.sensor!=='snapshot') scoutZoneLiveCells[k] = z.sensor || 'optical';
          else if (!live) scoutZoneFadeCells[k] = true;
        });
      });
    })();
    const scoutSpottedCells = {};
    liveScoutSpotted(me).forEach(function (x) {
      (x.cells || []).forEach(function (p) {
        const k=p.join(',');
        const prev=scoutSpottedCells[k];
        if (!prev || x.ship || (!prev.ship && x.category)) scoutSpottedCells[k]=x;
      });
    });
    const nightOrigin=S.armedSkillId==='nightRam' && nightStart(me,S.board?.find(s=>s.key==='nassau'));
    eachCell(enemyGrid, function (cell, r, c) {
      const key = r + ',' + c;
      const recent = myMap[key];
      const shot = autoRadarMap[key]?.cardScan && autoRadarMap[key].at > recent?.at ? null : recent;
      const hullMark = shot && (shot.hit || shot.gunMiss);
      const local = localIntel.get(key);
      const exclusive = local?.sources.size && !enemySunkCells[key] && !shot?.sunk &&
        !isDiscoveredTargetCell(myShots,r,c,me);
      let cls = 'cell';
      let mark = '';
      if (gunReach !== null) {
        const guided = flagRangeMark(me,armedDef.key,r,c);
        if (guided) cls += ' flag-range';
        const reach = guided ? gunRangeOf(armedDef.key,armedSkillKey,gunForwardDeployed(me,armedDef.key),me,true) : gunReach;
        if (!gunDepthOk(me,c,reach)) cls += ' out-of-reach';
      }
      if (missileReach) {
        const band=missileReach.band(r,c);
        if (band==='outside') cls+=' out-of-reach';
        if (band==='unsupported') cls+=' needs-guidance';
        if (band==='guided') cls+=' guided-missile';
      }
      if (enemySunkCells[key] || (shot && shot.sunk)) {
        cls += (shot && shot.hit) ? ' sunk' : ' sunk-ship';
      } else if (exclusive) {
        cls += ' contact private-intel';
        mark = '◆';
      } else if (shot) {
        if (shot.intercepted) {
          cls += ' intercepted';
          mark = '×';
        } else if (shot.scout) {
          if (staleSet[key]) { cls += ' scouted'; mark = '·'; }
          else if (shot.contact) { cls += ' contact'; mark = '?'; }
          else { cls += ' scouted'; mark = '·'; }
        } else if (shot.action === 'recon') {
          if (staleSet[key]) { cls += ' scouted'; mark = '·'; }
          else if (shot.contact) { cls += ' contact'; mark = '?'; }
          else { cls += ' scouted'; mark = '·'; }
        } else if (!hullMark) {
          cls += ' miss scouted';
        } else {
          cls += ' hit';
          if (battleMoveEnabled() && !visionFresh(shot)) cls += ' hit-faded';
          if (g.phase === 'battle' && g.turn === me && !S.pending && !S.actionPending && !opponentOffline()) cls += ' playable';
        }
      } else if (autoRadarMap[key]) {
        const radar = autoRadarMap[key];
        // 对海搜索雷达搜到的“敌人格”（黄色 contact 标记）和命中变黄一样保留 4 个回合：
        // autoRadarMap 已按 shotMarkExpired 过滤，所以 4 回合后自动消失；只有空格的蓝/灰标记仍只亮落定那一回合。
        if (radar.contact) { cls += ' contact'; mark = '?'; }
        else if (battleMoveEnabled() && !visionFresh(radar)) { cls += ' scouted'; mark = '·'; }
        else { cls += ' radar-scouted'; mark = '·'; }
      } else if (subMoves[key]) {
        cls += ' sub-move';
        mark = '◎';
      } else if (raiderMoveCells[key]) {
        cls += ' sub-move';
        mark = '◎';
      } else if (local) {
        if (local.sources.size) { cls += ' contact'; mark = local.carrier ? '航' : '?'; }
        else { cls += ' radar-scouted'; mark = '·'; }
      } else if (S.pending && S.pending.r === r && S.pending.c === c) {
        cls += ' pending';
      } else if (g.phase === 'battle' && g.turn === me && !S.pending && !S.actionPending && !opponentOffline()) {
        cls += ' playable';
      }
      if (S.lastShot && !B.SKILLS[S.lastShot.skill]?.depth && !shotMarkExpired(S.lastShot) && !(S.lastShot.skill === 'directionalSearch' && !S.lastShot.contact) && S.lastShot.by === me && S.lastShot.r === r && S.lastShot.c === c) cls += ' last-shot';
      const radarWarn = g.radarWarning && g.radarWarning[me];
      if (radarWarn && radarWarn.r === r && radarWarn.c === c) {
        cls += ' radar-warning';
        mark = '!';
      }
      if (mineCells.has(key)) { cls += ' sub-range'; mark = '雷'; }
      if (baits.some(b => b.r === r && b.c === c)) { cls += ' sub-range'; mark = '诱'; }
      if (mySub && (armedSkillDef?.subTool || armedSkillKey === 'deckGun')) {
        if (!subTargetOk(mySub,armedSkillKey,r,c)) cls += ' out-of-reach';
        else if (armedSkillKey === 'subMine' || armedSkillKey === 'bubbleDecoy') cls += ' sub-range';
      }
      if (subOrigin && !shot) {
        const dist = torpedoDistance(subOrigin,r,c);
        if (subRisk!=null && dist >= subRisk && dist <= subReach) cls += ' sub-range';
        if (dist > subReach) cls += ' out-of-reach';
      }
      if (revealedEnemyCells[key] && !exclusive && !shot?.sunk && !hullMark) {
        if (cls.indexOf(' scouted') >= 0) cls = cls.replace(' scouted', '');
        cls += ' contact';
        if (!mark) mark = '?';
      }
      const contact=scoutSpottedCells[key];
      delete cell.dataset.sensorLabel;
      if (contact && !shot?.sunk && !hullMark) {
        if (cls.indexOf(' scouted') >= 0) cls = cls.replace(' scouted', '');
        cls += ' contact';
        if (contact.sensor==='radar') { cls+=' radar-blip'; mark='●'; }
        else if (contact.sensor==='warning') {
          cls+=' warning-contact';
          mark='';
          if (contact.cells[0].join(',')===key)
            cell.dataset.sensorLabel=B.SHIP_CATEGORIES.find(cat=>cat.key===contact.category)?.name||'水面舰';
        } else if (!mark) mark = '?';
      }
      if (exposedEnemyCells[key]) {
        cls += ' exposed';
        if (!mark) mark = '!';
      }
      if (myTrail[key] !== undefined) {
        cls += ' torpedo-trail';
        if (!shot && !mark) { cls += ' scouted'; mark = '·'; }
      } else if (myPath[key] && !shot && !mark) {
        cls += ' scouted';
        mark = '·';
      }
      if (scoutZoneLiveCells[key]) cls += ' scout-zone'+(scoutZoneLiveCells[key]==='optical'?'':' sensor-zone');
      else if (scoutZoneFadeCells[key] && !enemySunkCells[key] && !hullMark &&
          !cls.includes(' contact') && !exposedEnemyCells[key]) cls += ' scout-zone-fade';
      if (myLatestImpact[key]) cls += ' impact-latest';
      if (nightOrigin && nightPath(me,{origin:nightOrigin,r,c}).length) cls+=' sub-move';
      const heardShip=boatSound.cells.has(key) && !exclusive && !shot && !hullMark && !cls.includes(' contact');
      if (heardShip) cls+=' sub-approx';
      cell.className = cls;
      let hint = enemySunkCells[key] || shot?.sunk ? '沉舰残骸' : impactHint(shot);
      if (exclusive) {
        const sources=[...local.sources];
        cell.dataset.intelSources=sources.join(' ');
        const names=sources.map(k=>(B.fleetDef(k)?.name || '潜艇')+'（'+ownSubLabel(k)+'）');
        hint='◆ 独享情报'+(local.carrier?' · 航母':'')+'\n来源 · '+names.join('、')+
          '\n仅来源单位可用此情报锁定，其他单位仍可盲射';
      } else delete cell.dataset.intelSources;
      if (hint) cell.title = hint;
      else cell.removeAttribute('title');
      if (myTrail[key] !== undefined) cell.style.setProperty('--trail-delay', (myTrail[key] * 110) + 'ms');
      else cell.style.removeProperty('--trail-delay');
      cell.textContent = mark;
      if (heardShip) {
        drawWarning(cell,boatSound.centers.get(key));
        cell.title='本艇监听到疑似水面舰，橙色范围为可能位置，无法锁定';
      }
    });
    syncIntelViewer();
    enemyGrid.classList.toggle('firing', !!S.pending);
    renderShipSprites(enemyGrid, revealedEnemyShips(), enemySunkKeys);
    renderSubWrecks(enemyGrid,me);
    for (const boat of subList(me)) {
      const el = makeShipSprite({...boat,model:ownSubLabel(boat.key)},false);
      if (el) { el.dataset.subKey = boat.key; el.classList.add('is-own-sub'); enemyGrid.appendChild(el); }
    }
    function appendRaider(grid, raider) {
      if (!grid || !raider || raider.expired) return;
      const def = B.fleetDef(raider.key);
      const el = makeShipSprite(Object.assign({}, raider, {
        len: def ? def.len : 4, width: def ? (def.width || 1) : 1,
      }), false);
      if (el) {
        el.classList.add('is-raider');
        grid.appendChild(el);
      }
    }
    for (const raid of visibleSurfaceRaids(me)) appendRaider(enemyGrid,raid);
    for (const raid of visibleSurfaceRaids(otherSide())) appendRaider(ownGrid,raid);

    const activeShip = ensureActiveShip();
    const canPickShip = g.phase === 'battle' && g.turn === me && !S.pending && !opponentOffline();
    renderFleetBars($('#ownFleetBars'), S.fleet,
      B.damageByShip(S.board || [], foeShots), activeShip ? activeShip.key : null, canPickShip,
      cooldownSet(me));
    renderSkillBar();
    drawOrders();
    drawMoveGhosts(ownGrid,enemyGrid,shipMoves,subMoves,colMoves,raiderMoveCells);

    // 舰队状态
    if (S.board) {
      const subSunkMe = S.fleet.filter(d => d.category === 'submarine' && subLost(me,d.key)).length;
      const remain = g.conceded === me ? 0 : S.fleet.length - foeSunk.size - subSunkMe - Number(grounded(me,'yamato'));
      $('#ownFleetStatus').textContent = '剩余 ' + Math.max(0, remain) + ' / ' + S.fleet.length + ' 艘';
    } else {
      $('#ownFleetStatus').textContent = '布阵记录缺失';
    }
    const enemySubSunk = S.enemyFleet.filter(d => d.category === 'submarine' && subLost(otherSide(),d.key) && !enemySunkKeys.has(d.key)).length;
    let fakeEnemyCount = 0;
    fakeEnemyKeys.forEach(function (k) { if (!enemySunkKeys.has(k)) fakeEnemyCount++; });
    const publicCount=S.enemyFleet.filter(d=>d.key!=='yamato' || enemySunkKeys.has(d.key) || g.phase==='over').length;
    $('#enemyFleetStatus').textContent = '已击沉 ' +
      (g.conceded === otherSide() ? publicCount : enemySunkKeys.size + fakeEnemyCount + enemySubSunk) + ' / ' + publicCount + ' 艘';

    renderLog();
    const selfFireShots = g.shots.filter(function (s) { return s.selfFire && s.by !== me; });
    animateGunVolley(g.shots.filter(function (s) {
      return s.by === me || (s.selfFire && s.owner === me);
    }));
    animateIncomingGun(g.shots);
    if (animateMine) showTrailImpacts(enemyGrid,myShotsFresh,myTrailAction);
    if (animateFoe) showTrailImpacts(ownGrid,foeShots,foeTrailAction);
    syncScoutFlights(enemyGrid, me);
    animateAirStrike(myShots, 'attacker');
    animateAirStrike(foeShots, 'defender');
    renderRogueRail();
    renderRogueDraftState();
  }

  /* ---------------- 单人演习 ---------------- */

  // 测试模式只保留“还没手动验收”的功勋舰，方便集中测试；验收完把对应 key 删掉即可。
  const TEST_ONLY = {
    'base:casablancaCold:0': 1,
    'base:commencementBay:0': 1,
    'base:colossus:0': 1, 'base:independenceCold:0': 1,
    'base:saipanCold:0': 1, 'base:majestic:0': 1, 'base:centaur:0': 1,
    'base:implacable:0': 1, 'base:essex27:0': 1, 'base:audacious:0': 1, 'base:midway:0': 1,
    'base:essex125:0': 1, 'base:forrestal:0': 1,
    'base:newYork:0': 1, 'base:pennsylvania:0': 1, 'base:kinggeorgevCold:0': 1, 'base:northcarolinaCold:0': 1,
    'base:southDakotaCold:0': 1, 'base:richelieuCold:0': 1, 'base:vanguardCold:0': 1, 'base:iowaCold:0': 1,
    'base:oClassCold:0': 1, 'base:qClassCold:0': 1, 'base:rClassCold:0': 1,
    'base:gearingCold:0': 1, 'base:skory:0': 1, 'base:surcoufT47:0': 1, 'base:daringCold:0': 1,
    'base:kotlin:0': 1, 'base:sherman:0': 1, 'base:farragutCold:0': 1, 'base:charlesAdams:0': 1,
    'base:gnevny:0': 1, 'base:fletcherCold:0': 1, 'base:sumnerCold:0': 1,
    'base:tribalCold:0': 1, 'base:anshan:0': 1,
    'base:desmoinesCold:0': 1, 'base:alaska:0': 1, 'base:bostonCold:0': 1,
    'base:baltimoreCold:0': 1, 'base:worcester:0': 1, 'base:sverdlov:0': 1,
    'base:kyndaEarly:0': 1, 'base:deGrasse:0': 1, 'base:juneau:0': 1, 'base:chapayev:0': 1, 'base:stLouis:0': 1,
    'base:town:0': 1, 'base:kirov:0': 1, 'base:leander:0': 1, 'base:clevelandCold:0': 1, 'base:oregonCity:0': 1,
    'base:didoCold:0': 1, 'base:arethusa:0': 1, 'base:laGalissonniere:0': 1, 'base:atlanta:0': 1, 'base:fiji:0': 1,
    iowa: 1, missouri: 1,
    dreadnought:1, nassau:1, posen:1, nelson:1, rodney:1, nagato:1,
    princeOfWales:1, bismarck:1, tirpitz:1, veneto:1, richelieu:1, vanguard:1, yamato:1, musashi:1, shinano:1,
    karlsruhe:1, dido:1, euryalus:1, phoenix:1, honolulu:1, mogami:1, neworleans:1, sanfrancisco:1, gorizia:1, takao:1, maya:1,
    tone:1, chikuma:1, desmoines:1, ward:1, taylor:1, z1936a:1, tarigo:1, akigumo:1, cossack:1, laffey:1, inazuma:1,
    northcarolina: 1, washington: 1, baltimore: 1, boston: 1, omaha: 1,
    fletcher: 1, johnston: 1, columbia: 1, taiyo: 1, chuyo: 1,
    illustrious: 1, victorious: 1, formidable: 1, indomitable: 1,
    arkroyal: 1, 'base:arkroyal:0': 1, 'base:illustrious:0': 1, soryu: 1, sable: 1, ryuho: 1, shokaku: 1, zuikaku: 1, archerfish: 1,
    'base:wickes:0': 1, 'base:z1934:0': 1, 'base:navigatori:0': 1, 'base:fletcher:0': 1, 'base:kagero:0': 1, 'base:tribal:0': 1, 'base:benson:0': 1, 'base:fubuki:0': 1, 'base:mogador:0': 1, 'base:sumner:0': 1, 'base:akizuki:0': 1, 'base:gearing:0': 1, 'base:battle:0': 1,
    'base:omaha:0': 1, 'base:konigsberg:0': 1, 'base:dido:0': 1, 'base:brooklyn:0': 1, 'base:mogami:0': 1, 'base:neworleans:0': 1, 'base:cleveland:0': 1, 'base:zara:0': 1, 'base:takao:0': 1, 'base:baltimore:0': 1, 'base:tone:0': 1, 'base:desmoines:0': 1,
    'base:kinggeorgev:0': 1, 'base:bismarck:0': 1, 'base:veneto:0': 1, 'base:richelieu:0': 1, 'base:vanguard:0': 1,
    'base:dreadnought:0': 1, 'base:suffren:0': 1, 'base:nassau:0': 1, 'base:nelson:0': 1, 'base:nagato:0': 1,
  };

  function testSurfacePool() {
    return (B.FLEET || []).concat(
      Object.keys(B.SHIP_CLASSES).filter(k => ['cruiser', 'destroyer','frigate'].includes(B.SHIP_CLASSES[k].category)).map(k => B.baseFleetDef(k, 0)),
      B.baseFleetDef('arkroyal', 0), B.baseFleetDef('illustrious', 0), B.baseFleetDef('casablancaCold', 0),
      B.baseFleetDef('commencementBay', 0),
      B.baseFleetDef('colossus', 0), B.baseFleetDef('independenceCold', 0),
      B.baseFleetDef('saipanCold', 0), B.baseFleetDef('majestic', 0), B.baseFleetDef('centaur', 0),
      B.baseFleetDef('implacable', 0), B.baseFleetDef('essex27', 0), B.baseFleetDef('audacious', 0), B.baseFleetDef('midway', 0),
      B.baseFleetDef('essex125', 0), B.baseFleetDef('forrestal', 0),
      B.baseFleetDef('newYork', 0), B.baseFleetDef('pennsylvania', 0), B.baseFleetDef('kinggeorgevCold', 0), B.baseFleetDef('northcarolinaCold', 0),
      B.baseFleetDef('southDakotaCold', 0), B.baseFleetDef('richelieuCold', 0), B.baseFleetDef('vanguardCold', 0), B.baseFleetDef('iowaCold', 0),
      B.baseFleetDef('didoCold', 0), B.baseFleetDef('arethusa', 0), B.baseFleetDef('laGalissonniere', 0), B.baseFleetDef('atlanta', 0), B.baseFleetDef('fiji', 0),
      B.baseFleetDef('town', 0), B.baseFleetDef('kirov', 0), B.baseFleetDef('leander', 0), B.baseFleetDef('clevelandCold', 0), B.baseFleetDef('oregonCity', 0),
      B.baseFleetDef('juneau', 0), B.baseFleetDef('chapayev', 0), B.baseFleetDef('stLouis', 0), B.baseFleetDef('deGrasse', 0), B.baseFleetDef('kyndaEarly', 0),
      B.baseFleetDef('dreadnought', 0), B.baseFleetDef('suffren', 0), B.baseFleetDef('nassau', 0),
      B.baseFleetDef('nelson', 0), B.baseFleetDef('nagato', 0),
      B.baseFleetDef('kinggeorgev', 0), B.baseFleetDef('bismarck', 0), B.baseFleetDef('veneto', 0), B.baseFleetDef('richelieu', 0), B.baseFleetDef('vanguard', 0)
    ).filter(function (d) {
      return d.category==='frigate' || (d.category !== 'submarine' && !!TEST_ONLY[d.key]);
    });
  }

  function testSubPool() {
    return Object.values(B.SHIP_CLASSES).filter(d => d.category === 'submarine').map(d => B.baseFleetDef(d.key, 0))
      .concat(B.FLEET.filter(d => d.category === 'submarine'));
  }

  function fillTestSelect(select, pool, selectedKey) {
    select.innerHTML = '';
    pool.forEach(function (def) {
      const opt = document.createElement('option');
      opt.value = def.key;
      opt.textContent = def.era === 'cold' ? def.name + '（冷战前期）' : def.name;
      if (def.key === selectedKey) opt.selected = true;
      select.appendChild(opt);
    });
  }

  function populateTestSlots(randomize) {
    const wrap = $('#testSlots');
    if (!wrap) return;
    const surfaces = testSurfacePool();
    const subs = testSubPool();
    const used = {};
    wrap.innerHTML = '';
    for (let i = 0; i < 6; i++) {
      const slot = document.createElement('label');
      slot.className = 'test-slot';
      const caption = document.createElement('span');
      caption.textContent = i === 0 ? '主力舰 1' : '舰船 ' + (i + 1);
      const select = document.createElement('select');
      select.dataset.testSlot = 'surface';
      let pick;
      if (randomize) {
        const available = surfaces.filter(function (d) { return B.countsForVictory(d) && !used[d.key]; });
        pick = available.length ? available[Math.floor(Math.random() * available.length)] : surfaces[0];
      } else {
        pick = surfaces[i] || surfaces[0];
      }
      if (pick) used[pick.key] = true;
      fillTestSelect(select, i === 0 ? surfaces.filter(B.countsForVictory) : surfaces.concat(subs), pick && pick.key);
      slot.appendChild(caption);
      slot.appendChild(select);
      wrap.appendChild(slot);
    }
    const subSlot = document.createElement('label');
    subSlot.className = 'test-slot';
    const subCaption = document.createElement('span');
    subCaption.textContent = '潜艇 7';
    const subSelect = document.createElement('select');
    subSelect.dataset.testSlot = 'sub';
    const subPick = randomize && subs.length
      ? subs[Math.floor(Math.random() * subs.length)]
      : (subs[0] || null);
    fillTestSelect(subSelect, subs, subPick && subPick.key);
    subSlot.appendChild(subCaption);
    subSlot.appendChild(subSelect);
    wrap.appendChild(subSlot);
  }

  function openTestDialog() {
    populateTestSlots(false);
    openDialog('testDialog');
  }

  function testSelectedFleet() {
    const selects = Array.prototype.slice.call(document.querySelectorAll('#testSlots select'));
    const keys = selects.map(function (s) { return s.value; }).filter(Boolean);
    keys.forEach((key,i) => {
      const d = B.fleetDef(key);
      if (keys.indexOf(key) < i && d?.category === 'submarine' && key.startsWith('base:'))
        keys[i] = B.baseFleetDef(d.classKey,i+1).key;
    });
    if (keys.length !== 7 || new Set(keys).size !== 7) {
      toast('请选择 7 艘舰船，只有基础型号潜艇可以重复', true);
      return null;
    }
    const fleet = keys.map(function (k) { return B.fleetDef(k); }).filter(Boolean);
    if (fleet.filter(d=>d.classKey==='georgeWashington').length>1) {
      toast('乔治·华盛顿级每方限一艘',true);
      return null;
    }
    return fleet.length === 7 ? fleet : null;
  }

  async function startTestOnline(host) {
    const fleet = testSelectedFleet();
    if (!fleet) return;
    const name = S.name || '测试玩家';
    const brokerId = S.brokerId || 'emqx';
    const code = ($('#testJoinCode') && $('#testJoinCode').value) || '';
    closeDialog('testDialog');
    if (host) await createRoom(name, brokerId);
    else await joinRoom(code, name, brokerId);
    if (S.mode !== 'online' || !S.net) return;
    S.testMode = true;
    S.fleet = fleet;
    S.board = B.randomFleet(surfaceFleet(fleet));
    S.ready = false;
    S.lobbyReady = false;
    S.drafted = false;
    S.selKey = null;
    if (S.role === 'host') {
      S.net.setHostState({
        lobbyReady: false, phase: 'lobby',
        guestId: S.game.guestId || (S.guestPresence && S.guestPresence.id) || null,
        ready: false, draft: false, fleet: fleetSummary(S.fleet),
      });
    } else {
      S.net.setGuestState({
        lobbyReady: false, ready: false,
        boardHash: B.hash(S.board), fleet: fleetSummary(S.fleet),
      });
    }
    renderPlace();
  }

  function startTestMode() {
    const fleet = testSelectedFleet();
    if (!fleet) return;
    closeDialog('testDialog');
    startSolo(fleet);
  }

  function startSolo(customFleet) {
    S.mode = 'solo';
    S.role = 'host';
    S.code = '';
    S.board = null;
    if (customFleet && customFleet.length) {
      S.fleet = customFleet;
      S.subs = { host: null, guest: null };
      S.subsPlaced = false;
      S.redeployShip = '';
      S.gachaPending = false;
    } else {
      S.fleet = newPlayerFleet();
    }
    S.enemyFleet = drawNewFleet();
    S.testMode = !!(customFleet && customFleet.length);
    S.fleetEpoch = 1;
    S.aiBoard = null;
    S.aiQueue = [];
    S.selKey = firstUnplaced();
    S.dir = 'h';
    S.ready = false;
    S.lobbyReady = false;
    S.drafted = false;
    S.guestLobbyReadyAck = false;
    S.game = blankGame();
    S.game.battleEra = S.battleEra;
    S.log = [];
    S.loggedSeq = 0;
    S.results = {};
    S.scoutRequest = null;
    S.lastScoutReport = null;
    S.overShown = false;
    S.pending = null;
    S.actionPending = false;
    S.armedSkill = null;
    S.armedSkillId = '';
    S.skillBranch = '';
    S.activeShip = null;
    S.lastShot = null;
    clearTimers();
    setUrl(null);
    setConn('solo');
    setScreen('place');
    renderAll();
    if (!S.testMode && S.fleet && S.fleet.length) {
      setTimeout(function () {
        if (S.mode === 'solo' && S.screen === 'place' && !gachaActive) startGacha(S.fleet);
      }, 120);
    }
  }

  function subCellDistanceOk(board, r, c) {
    for (let i = 0; i < (board || []).length; i++) {
      const cells = B.cellsOfShip(board[i]);
      for (let j = 0; j < cells.length; j++) {
        if (Math.max(Math.abs(cells[j][0] - r), Math.abs(cells[j][1] - c)) <= 2) return false;
      }
    }
    return true;
  }

  function subShapeCells(sub) {
    if (!sub) return [];
    const len = Math.max(1, Number(sub.len) || 1);
    const width = Math.max(1, Number(sub.width) || 1);
    const dir = sub.dir === 'v' || sub.dir === 'u' || sub.dir === 'l' ? sub.dir : 'h';
    const out = [];
    for (let i = 0; i < len; i++) {
      for (let k = 0; k < width; k++) {
        if (dir === 'v') out.push([sub.r + i, sub.c + k]);
        else if (dir === 'u') out.push([sub.r - i, sub.c + k]);
        else if (dir === 'l') out.push([sub.r + k, sub.c - i]);
        else out.push([sub.r + k, sub.c + i]);
      }
    }
    return out;
  }

  function subCanOccupy(board, sub, r, c, dir) {
    const test = Object.assign({}, sub, { r: r, c: c, dir: dir || sub.dir || 'h' });
    const cells = subShapeCells(test);
    return cells.every(function (p) {
      return B.inBounds(p[0], p[1]) && B.shipAt(board || [], p[0], p[1]) < 0;
    });
  }

  function randomSubCell(board, def) {
    const len = Math.max(1, Number(def && def.len) || 2);
    const width = Math.max(1, Number(def && def.width) || 1);
    const free = [];
    const fallback = [];
    for (let r = 0; r < B.SIZE; r++) {
      for (let c = 0; c < B.SIZE; c++) {
        for (const dir of ['h', 'v']) {
          const test = { r: r, c: c, dir: dir, len: len, width: width };
          const cells = subShapeCells(test);
          if (!cells.every(function (p) { return B.inBounds(p[0], p[1]); })) continue;
          if (!cells.every(function (p) { return B.shipAt(board || [], p[0], p[1]) < 0; })) continue;
          fallback.push([r, c, dir]);
          if (cells.every(function (p) { return subCellDistanceOk(board, p[0], p[1]); })) {
            free.push([r, c, dir]);
          }
        }
      }
    }
    const pool = free.length ? free : fallback;
    return pool.length ? pool[Math.floor(Math.random() * pool.length)] : [0, 0, 'h'];
  }

  function makeSubState(def, owner, boardSide) {
    if (!def || def.category !== 'submarine') return null;
    return {
      key: def.key,
      name: def.name,
      className: def.className,
      art: def.art,
      len: Math.max(1, Number(def.len) || 2),
      width: Math.max(1, Number(def.width) || 1),
      hp: def.hp || 1,
      ...(def.batteryPack?{battery:def.batteryPack.capacity}:{}),
      owner: owner,
      boardSide: boardSide,
      r: 0, c: 0, dir: 'h',
      exposed: false,
      canMove: true,
      moved: false,
      approx: false,
      bombAt: 0,
      sonar: [],
    };
  }

  function deploySoloSubs() {
    S.subs = { host:null, guest:null };
    S.subsPlaced = true;
    for (const side of ['host','guest']) {
      const fleet = side === 'host' ? S.fleet : S.enemyFleet;
      for (const def of fleet.filter(d => d.category === 'submarine')) {
        const sub = makeSubState(def,side,side === 'host' ? 'guest' : 'host');
        [sub.r,sub.c,sub.dir] = randomSubCell(subBoardFor(side).concat(subList(side)),def);
        setSubList(S.subs,side,[...subList(side),sub]);
      }
    }
  }

  function subBoardFor(owner) {
    return owner === 'host' ? S.aiBoard : S.board;
  }

  function subSunkSet(board, side) {
    const shots = ((S.game && S.game.shots) || []).filter(function (s) { return s.by === side; });
    return B.sunkKeys(board || [], shots);
  }

  function subLiveShipAt(board, r, c, sunk) {
    const idx = B.shipAt(board || [], r, c);
    if (idx < 0) return -1;
    const ship = (board || [])[idx];
    if (ship && sunk && sunk.has(ship.key)) return -1;
    return idx;
  }

  // 伊-400 在本回合放飞过舰载攻击机：探测距离 +2（本回合结束前有效）
  function subSubBombNoisy(sub) {
    return !!sub && subHas(sub, 'subBomb') && sub.bombAt === turnsStartedFor(sub.owner);
  }

  function subAdjacentToShip(board, sub, side) {
    if (!sub) return false;
    const sunk = subSunkSet(board, side || sub.owner || mySide());
    const cells = subShapeCells(sub);
    const reach = (surfaced(sub)?4:1)+(subSubBombNoisy(sub)?2:0);
    for (let i = 0; i < cells.length; i++) {
      for (let dr = -reach; dr <= reach; dr++) {
        for (let dc = -reach; dc <= reach; dc++) {
          if (!dr && !dc) continue;
          const r = cells[i][0] + dr;
          const c = cells[i][1] + dc;
          if (B.inBounds(r, c) && subLiveShipAt(board, r, c, sunk) >= 0) return true;
        }
      }
    }
    if (surfaced(sub) && board.some(s=>!s.ghost && !sunk.has(s.key) &&
      B.fleetDef(s.key)?.skills.some(k=>B.SKILLS[k]?.depth || k==='passiveSonar' || k==='simpleHydrophone') &&
      hullGap(B.cellsOfShip(s),cells)<=reach+1)) return true;
    return sonarDetects(board, cells, sunk, sub);
  }

  function sonarDetects(board, cells, sunk, sub) {
    const silent = subHas(sub, 'smallSub') ||
      (subHas(sub, 'silentRun') && sub.noisyAt !== turnsStartedFor(sub.owner));
    const loud = subSubBombNoisy(sub) ? 2 : 0;
    // 按每艘存活声呐舰的范围独立检查，舰体任意格均可探测。
    return (board || []).some(function (ship) {
      const def = B.fleetDef(ship.key);
      const sonarSkills = def ? def.skills : [];
      if (!def || (!sonarSkills.includes('gearingSonar') && !sonarSkills.includes('hunterKiller')) || ship.ghost || sunk.has(ship.key)) return false;
      const range = (surfaced(sub)?5:(sonarSkills.includes('hunterKiller')?4:3)-Number(silent))+loud;
      return B.cellsOfShip(ship).some(p => cells.some(q =>
        Math.max(Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1])) <= range));
    });
  }

  // 贴图朝右，r/c 为艇尾。旋转后最后一个舰体格仍是艇艏。
  function subBow(sub) {
    const cells = subShapeCells(sub);
    return cells[cells.length - 1];
  }

  function subDistance(sub, r, c) {
    const [br, bc] = subBow(sub);
    return Math.max(Math.abs(r - br), Math.abs(c - bc));
  }

  function subHas(sub, skill) {
    return !!sub && !underTruce(sub.owner,sub.key) && !!B.fleetDef(sub.key)?.skills.includes(skill);
  }

  function subApproximate(sub) {
    return !!sub && (sub.approx || sub.launchUntil > S.game.turnCount);
  }

  function subConcealed(sub) {
    return !!sub && !subVisible(sub,false) && !subApproximate(sub);
  }

  function ambushReady(sub) {
    return subHas(sub,'ambush') && subConcealed(sub) &&
      turnsStartedFor(sub.owner) - Math.max(sub.movedAt || 0, sub.attackAt || 0) >= 2;
  }

  function bearingFromBow(sub, r, c) {
    const [y,x] = subBow(sub);
    const dy = r-y, dx = c-x;
    return (Math.abs(dy)*2 < Math.abs(dx) ? '' : dy < 0 ? '上' : '下') +
      (Math.abs(dx)*2 < Math.abs(dy) ? '' : dx < 0 ? '左' : '右');
  }

  function subBearings(sub) {
    return [...new Set((sub.bearings || []).filter(p => !p.until || p.until > S.game.turnCount).map(p => p.direction))];
  }

  function listeningPaused(sub) {
    const turn = turnsStartedFor(sub.owner);
    return turn > 0 && (sub.sprintAt === turn || sub.attackAt === turn);
  }

  function subSonarResults(board, sub) {
    const out = [];
    // 被动技能只报告额外接触点，不扩展基础视野或标出外围空格。
    sub.signals = [];
    const [br, bc] = subBow(sub);
    const directional = subHas(sub,'hydrophone') && B.fleetDef(sub.key).base;
    const nearestOnly=directional && !!B.fleetDef(sub.key).underwater;
    let closest=Infinity;
    if (directional) sub.bearings = [];
    const sight = surfaced(sub) ? 4 : sub.travelAt===S.game.turnCount && sub.speed>=3 ? 1 : 2;
    const radius = subHas(sub,'hydrophone') ? Math.max(3,sight) : sight;
    const carrierRange = subHas(sub, 'carrierHunter') ? radius + 2 : 0;
    const range = Math.max(radius, carrierRange);
    const sunk = subSunkSet(board, sub.owner);
    for (let r = br - range; r <= br + range; r++) {
      for (let c = bc - range; c <= bc + range; c++) {
        if (!B.inBounds(r,c)) continue;
        const d = Math.max(Math.abs(r-br), Math.abs(c-bc));
        const idx = subLiveShipAt(board, r, c, sunk);
        const ship = board?.[idx];
        const carrier = !!carrierRange && B.fleetDef(ship?.key)?.category === 'carrier';
        if (d > sight && !(ship && (d <= radius || carrier))) continue;
        if (d > sight && directional) {
          const direction = bearingFromBow(sub,r,c);
          if (nearestOnly) {
            const distance=(r-br)**2+(c-bc)**2;
            if (distance<closest) {
              closest=distance;
              sub.bearings=[{direction}];
            }
          } else if (!sub.bearings.some(p => p.direction === direction)) sub.bearings.push({direction});
          continue;
        }
        (d <= sight ? out : sub.signals).push({ r, c, contact: !!ship, carrier, at: S.game.turnCount });
      }
    }
    return out;
  }

  function listeningFix(sub) {
    const fix=sub?.listeningFix;
    return fix && fix.until>S.game.turnCount ? fix : null;
  }

  // 只在潜艇实际移动时比较边界。整段航程使用水面舰移动结算后的同一个位置。
  function listenForSubTravel(sub, travel) {
    const board=boardOfSide(sub.boardSide);
    sub.listeningFix=null;
    if (!board) return;
    const sunk=subSunkSet(board,sub.owner);
    const listeners=board.filter(ship=>!ship.ghost && !sunk.has(ship.key) &&
      B.fleetDef(ship.key)?.skills.includes('passiveListening'));
    if (!listeners.length) return;
    const path=[{r:sub.r,c:sub.c,dir:travel.oldDir||sub.dir}, ...(travel.path || [travel])];
    const footprints=path.map(p=>subShapeCells({...sub,r:p.r,c:p.c,dir:p.dir||sub.dir}));
    let lastStep=0;
    for (const ship of listeners) {
      const hull=B.cellsOfShip(ship);
      const inside=footprints.map(cells=>cells.some(([r,c])=>hull.some(([y,x])=>
        Math.max(Math.abs(y-r),Math.abs(x-c))<=2)));
      for (let i=1;i<path.length;i++) {
        if (inside[i]===inside[i-1] || i<lastStep) continue;
        const contact=inside[i];
        if (lastStep===i && !contact) continue;
        lastStep=i;
        const point=contact ? path[path.length-1] : path[i-1];
        sub.listeningFix={r:point.r,c:point.c,dir:point.dir||sub.dir,contact,until:afterAttackRounds(1)};
      }
    }
    const fix=sub.listeningFix;
    if (fix && sub.boardSide===mySide()) {
      addLog('被动听音 · 敌艇'+(fix.contact?'进入监听范围，位置 ':'离开监听范围，最后位置 ')+B.coord(fix.r,fix.c),'is-alert');
    }
  }

  function recordSubTravel(sub, travel) {
    const distance = Math.abs(sub.r-travel.r) + Math.abs(sub.c-travel.c);
    const now = turnsStartedFor(sub.owner);
    if (distance) {
      if (Number.isFinite(boatPower(sub))) sub.battery=Math.max(0,boatPower(sub)-(travelCosts[distance]??Infinity));
      sub.travelAt=S.game.turnCount;
      sub.speed=distance;
      listenForSubTravel(sub,travel);
      if (distance > 2 && subHas(sub,'subSprint')) sub.sprintAt = now;
      if (subHas(sub,'listening')) sub.bearings = [];
      // 仅解除旧标记，碰撞、贴身接触和声呐仍由落点检测重新判定。
      if (distance === 1 && !travel.collision && liveDecoy(sub) && (subHas(sub,'silentRun') || B.fleetDef(sub.key).classKey==='viicCold') && sub.noisyAt !== now) sub.exposed = false;
      sub.movedAt = now;
      if (distance > 1) sub.noisyAt = now;
    }
    if (!distance && travel.oldDir) sub.dir = travel.oldDir;
    sub.r = travel.r;
    sub.c = travel.c;
    sub.moved = true;
    sub.approx = false;
  }

  function subAttack(sub, skill, shots) {
    if (!sub) return;
    const now = turnsStartedFor(sub.owner);
    sub.attackAt = sub.noisyAt = now;
    if (subHas(sub,'listening')) sub.bearings = [];
    const board = boardOfSide(sub.boardSide);
    if (board && subHas(sub,'silentRun') && subAdjacentToShip(board,sub,sub.owner)) sub.exposed = true;
    if (requiresSurface(skill)) sub.surfaceUntil = afterAttackRounds(1);
    if (subHas(sub,'reactorNoise') && sub.fireAt===S.game.turnCount-ROUND_TICKS) sub.reactorAt=S.game.turnCount+ROUND_TICKS;
    sub.fireAt=S.game.turnCount;
    // 伊-400 放飞舰载攻击机的这一回合：所有敌舰对本艇的探测距离 +2（到本艇下次回合开始失效）
    if (skill === 'subBomb') sub.bombAt = turnsStartedFor(sub.owner);
    if (isSubTorpedoSkill(skill)) {
      sub.approx = !guidedShot({attacker:sub.key,skill});
      if (subHas(sub,'destroyerHunter') && shots.some(s => s.sunk && B.fleetDef(s.ship)?.category === 'destroyer')) {
        sub.approx = sub.exposed = false;
      }
    }
  }

  function requiresSurface(skill) { return ['deckGun','subBomb','airScoutSub','surfaceWatch','surfaceCharge'].includes(skill); }
  function surfaced(sub) { return sub?.surfaceUntil>S.game.turnCount; }
  function conventionalTarget(sub) { return !!sub && (!B.fleetDef(sub.key)?.underwater || surfaced(sub)); }
  function subVisible(sub,includeListening=true) {
    return !!sub && (sub.exposed || (includeListening!==false && sub.boardSide===mySide() && !!listeningFix(sub)?.contact) || sub.pingUntil>S.game.turnCount ||
      sub.hunterUntil > S.game.turnCount || sub.gannetUntil > S.game.turnCount || buoyContact(sub));
  }

  function buoyContact(sub) {
    if (!sub) return false;
    const owner = sub.owner || (sub === S.subs.host ? 'host' : 'guest');
    const list = S.game.buoys?.[owner === 'host' ? 'guest' : 'host'] || [];
    return list.some(b => b.temporary && buoyAlive(b) && subShapeCells(sub).some(([r,c]) =>
      Math.max(Math.abs(r-b.r),Math.abs(c-b.c)) <= 2));
  }

  function subTargetOk(sub, skill, r, c) {
    if (!sub || !B.inBounds(r,c)) return false;
    if (skill==='strategicRecon' || skill==='strategicStrike') return true;
    if (['snorkel','surfaceCharge','subPing','surfaceWatch'].includes(skill)) return boatToolReady(sub,skill);
    if (skill === 'subMine') {
      return Math.min(...subShapeCells(sub).map(p => Math.max(Math.abs(p[0]-r), Math.abs(p[1]-c)))) === 1 &&
        !activeMines(sub.boardSide).some(m => m.r === r && m.c === c);
    }
    const d = subDistance(sub,r,c);
    if (skill === 'bubbleDecoy') return d > 0 && d <= 3;
    return d <= 5;
  }

  function liveDecoy(sub) {
    return sub?.decoy?.until > S.game.turnCount ? sub.decoy : null;
  }

  function subIntel(sub) {
    if (!sub) return [];
    const exact = subHas(sub,'hydrophone') && B.fleetDef(sub.key).base ? [] : (sub.signals || []);
    // 方位监听本身不生成精确格，但不能盖掉奥伯龙级主动使用潜望镜取得的情报。
    const scope = subHas(sub,'listening') && !sub.scope ? [] : (sub.intel || []).filter(p => p.until > S.game.turnCount);
    return (sub.sonar || []).concat(exact,scope,(sub.pingIntel||[]).filter(p=>p.until>S.game.turnCount));
  }

  function strategicScan(board,side,r,c) {
    const pool=[], cells=[], ships=new Set(), sunk=subSunkSet(board,side);
    for (let y=r-3;y<=r+3;y++) for (let x=c-3;x<=c+3;x++)
      if (B.inBounds(y,x)) pool.push([y,x]);
    while (pool.length && cells.length<16) {
      const [[y,x]]=pool.splice(Math.floor(Math.random()*pool.length),1);
      const i=subLiveShipAt(board,y,x,sunk);
      if (i>=0) ships.add(i);
      cells.push({r:y,c:x,contact:i>=0});
    }
    return {r,c,cells,brief:ships.size>=2};
  }

  // 地图持有方仅回传侦察所得的格子，不传整艘舰的位置。
  function resolveSubTool(board, side, skill, r, c, key) {
    const sub = key ? subByKey(side,key) : S.subs[side];
    const def = sub && B.fleetDef(sub.key);
    if (!def || !battleSkills(side,def).includes(skill) || !B.SKILLS[skill]?.subTool ||
        !subTargetOk(sub,skill,r,c) || isSkillCooling(side,sub.key,skill) ||
        skillLeft(side,def,skill) <= 0 || actedShips(side)[sub.key]) return null;
    const sunk = subSunkSet(board,side);
    const data = { r,c };
    if (skill==='strategicRecon') return strategicScan(board,side,r,c);
    if (skill==='strategicStrike') {
      data.losses=[];
      for (const ship of board) {
        if (ship.ghost || sunk.has(ship.key) || B.fleetDef(ship.key)?.category==='submarine') continue;
        const ring=Math.min(...B.cellsOfShip(ship).map(([y,x])=>Math.max(Math.abs(y-r),Math.abs(x-c))));
        if (ring<=4) data.losses.push({ship:ship.key,dmg:[B.hpOf(ship),5,3,2,1][ring]});
      }
    }
    if (skill==='surfaceWatch'||skill==='surfaceCharge') data.sonar=subSonarResults(board,{...sub,surfaceUntil:afterAttackRounds(1)});
    if (skill==='subPing') {
      const [y,x]=subBow(sub);
      data.cells=[];
      for (let i=y-6;i<=y+6;i++) for (let j=x-6;j<=x+6;j++)
        if (B.inBounds(i,j) && subLiveShipAt(board,i,j,sunk)>=0) data.cells.push({r:i,c:j,contact:true});
    }
    if (skill === 'subMine' && subLiveShipAt(board,r,c,sunk) >= 0) return null;
    if (skill === 'bubbleDecoy') data.detected = sonarDetects(board,[[r,c]],sunk);
    if (skill === 'periscope') {
      data.cells = [];
      for (let y=r-1; y<=r+1; y++) for (let x=c-1; x<=c+1; x++) {
        if (B.inBounds(y,x)) data.cells.push({r:y,c:x,contact:subLiveShipAt(board,y,x,sunk)>=0});
      }
    }
    return data;
  }

  // 联机预结算也要登记本轮此前的伤害，保证同轮后续攻击与单机判定一致。
  function strategicDamage(side,data) {
    const fleet=(side===mySide()?S.enemyFleet:S.fleet)||[];
    const damage=B.damageByShip(fleet,S.game.shots.filter(s=>s.by===side));
    const hits=[],seen=new Set();
    for (const loss of data.losses||[]) {
      const target=fleet.find(d=>d.key===loss.ship);
      if (!target || seen.has(target.key) || target.category==='submarine') continue;
      seen.add(target.key);
      const left=B.hpOf(target)-(damage[target.key]||0);
      const dmg=Math.min(left,loss.dmg);
      if (!(dmg>0)) continue;
      // 只记指令中心和内部伤害，不生成舰体坐标、弹道或侦察点。
      hits.push({by:side,owner:side==='host'?'guest':'host',at:S.game.turnCount,r:data.r,c:data.c,
        skill:'strategicStrike',action:'skill',ship:target.key,dmg,hit:true,sunk:dmg===left,
        primary:false,selfFire:true,privateSelf:true,obscured:true});
    }
    return hits;
  }

  function commitSubTool(side, skill, data, key) {
    const sub = key ? subByKey(side,key) : S.subs[side];
    const {r,c} = data;
    const g=S.game;
    if (skill==='strategicRecon') {
      sub.pingUntil=afterAttackRounds(1);
      const intel=g.strategicIntel ||= {};
      intel[side]=(intel[side]||[]).filter(p=>!shotMarkExpired(p)).concat(data.cells.map(p=>({...p,at:g.turnCount,cardScan:true})));
      if (data.brief && subHas(sub,'fleetBriefing')) (g.briefingAt ||= {})[side]=g.turnCount+ROUND_TICKS;
    }
    if (skill==='strategicStrike') {
      if (sub.toolUses?.strategicStrike) return;
      g.shots.push(...strategicDamage(side,data));
      g.seq=g.shots.length;
      sub.missileAt=sub.fireAt=g.turnCount;
    }
    const capacity=B.fleetDef(sub.key)?.batteryPack?.capacity;
    if (capacity) {
      if (skill==='snorkel'||skill==='surfaceWatch'||skill==='surfaceCharge') {
        sub.battery=skill==='snorkel'?Math.min(capacity,boatPower(sub)+B.SKILLS.snorkel.recharge):capacity;
        sub.chargeAt=S.game.turnCount;
        sub.noisyAt=turnsStartedFor(side);
      }
      if (skill==='subPing') sub.battery=Math.max(0,boatPower(sub)-1);
    }
    if (skill==='surfaceWatch'||skill==='surfaceCharge') {
      sub.surfaceUntil=afterAttackRounds(1);
      sub.sonar=data.sonar;
    }
    if (skill==='subPing') {
      sub.pingUntil=afterAttackRounds(1);
      sub.pingIntel=(sub.pingIntel||[]).concat(data.cells.map(p=>({...p,until:sub.pingUntil})));
    }
    if (skill === 'subMine') activeMines(sub.boardSide).push({r,c,until:afterAttackRounds(B.SKILLS.subMine.duration)});
    if (skill === 'bubbleDecoy') sub.decoy = {r,c,until:afterAttackRounds(3),detected:!!data.detected};
    if (skill === 'periscope') {
      const until = afterAttackRounds(2);
      sub.intel = data.cells.map(p => ({...p,until}));
      sub.scope = {r,c,until};
    }
    sub.toolUses ||= {};
    sub.toolUses[skill] = (sub.toolUses[skill] || 0) + 1;
    putSub(side,sub);
    markAction(side,'skill');
    addCooldown(side,sub.key,skill);
    switchAfterSkill(side,sub.key);
  }

  function activeMines(side) {
    const mines = S.game.subMines ||= {host:[], guest:[]};
    const list = mines[side];
    for (let i=list.length-1;i>=0;i--) if (!(list[i].until > S.game.turnCount)) list.splice(i,1);
    return list;
  }

  function subFootprintInBounds(sub, r, c, dir) {
    const test = Object.assign({}, sub, { r: r, c: c, dir: dir || sub.dir || 'h' });
    return subShapeCells(test).every(function (p) { return B.inBounds(p[0], p[1]); });
  }

  /** 潜艇移动距离包含已蓄好的水下高速加成。 */
  function subMoveRangeOf(sub) {
    if (!sub) return 0;
    const def = B.fleetDef(sub.key) || B.baseFleetDef(sub.key, 0) || null;
    const charge = turnsStartedFor(sub.owner) - Math.max(sub.attackAt || 0, sub.sprintAt || 0);
    let range=Math.max(0, Number(def && def.move) || 0) + (subHas(sub,'subSprint') && charge >= 3 ? 2 : 0);
    const power=boatPower(sub);
    while (range && (travelCosts[range]??Infinity)>power) range--;
    return range;
  }

  function overlapsSub(sub, r, c) {
    if (!sub.owner) return false;
    return subShapeCells({...sub,r,c}).some(([y,x]) => {
      const boat = subAt(sub.owner,y,x);
      return boat && boat.key !== sub.key;
    });
  }

  function subLegalMoves(board, sub) {
    if (!sub) return {};
    const range = subMoveRangeOf(sub);
    const out = {};
    if (range <= 0) return out;
    for (let r = sub.r - range; r <= sub.r + range; r++) {
      for (let c = sub.c - range; c <= sub.c + range; c++) {
        if (!B.inBounds(r, c)) continue;
        if (Math.abs(r - sub.r) + Math.abs(c - sub.c) > range) continue;
        if (r === sub.r && c === sub.c) continue;
        if (!subFootprintInBounds(sub, r, c, sub.dir) || overlapsSub(sub,r,c)) continue;
        out[r + ',' + c] = true;
      }
    }
    return out;
  }

  function subTravelPath(board, sub, r, c, side) {
    const path=[];
    const steps = Math.max(Math.abs(r - sub.r), Math.abs(c - sub.c));
    const sunk = subSunkSet(board, side || sub.owner || mySide());
    const charges = activeDepthCharges((side || sub.owner) === 'host' ? 'guest' : 'host');
    let lastR = sub.r;
    let lastC = sub.c;
    let collision = false;
    for (let i = 1; i <= steps; i++) {
      const rr = Math.round(sub.r + (r - sub.r) * i / steps);
      const cc = Math.round(sub.c + (c - sub.c) * i / steps);
      const test = Object.assign({}, sub, { r: rr, c: cc, dir: sub.dir || 'h' });
      const hit = subShapeCells(test).some(function (p) {
        return subLiveShipAt(board, p[0], p[1], sunk) >= 0;
      });
      if (overlapsSub(test,rr,cc)) break;
      if (hit) { collision = true; break; }
      lastR = rr;
      lastC = cc;
      path.push({r:rr,c:cc});
      if (charges.some(ch => subInBlast(test, ch))) break;
    }
    return { r: lastR, c: lastC, collision: collision, path };
  }

  function subMoveCandidates(sub) {
    const out = {};
    if (!sub) return out;
    const board = subBoardFor(sub.owner);
    Object.keys(subLegalMoves(board, sub)).forEach(function (key) { out[key] = true; });
    return out;
  }

  /* ---------------- 水面舰移动 ----------------
   * 与潜艇移动同一套：曼哈顿距离 ≤ 移动力，整舰在界内，不能压到 / 穿过其他友舰；
   * 消耗行动点（驱逐 1 / 巡洋 2 / 战列·航母 3 / 潜艇 1，与走多远无关）。
   * 移动后该舰本回合不能再行动（不能释放技能），其他舰仍可行动。
   */

  function fastMoveCost(def, distance) {
    return def && def.skills.includes('fastManeuver') && distance <= 2 ? 2 : B.moveCostOf(def);
  }

  function canFireAfterMove(def, distance, retreat) {
    return ((def.skills.includes('fastManeuver') || def.skills.includes('shortMoveFire')) && [1, 2].includes(distance)) ||
      (def.skills.includes('sternFire') && retreat && distance >= 1 && distance <= def.move);
  }

  function retreats(side, fromCol, toCol) {
    return side === 'host' ? toCol < fromCol : toCol > fromCol;
  }

  function movedShort(side, key) {
    return !!actedShips(side)['fast:' + key];
  }

  function oldFleetBonus(side,def) {
    if (!['dreadnought','suffren','nassau'].includes(def?.classKey)) return 0;
    const fleet=side===mySide()?S.fleet:S.enemyFleet;
    return Number(!!fleet?.some(d=>d.key==='dreadnought') && !sunkShipKeys(side).dreadnought &&
      !isSkillDisabled(side,'dreadnought','postDreadnought'));
  }


  function shipMovePowerOf(ship, side = mySide()) {
    if (grounded(side,ship?.key) || (ship?.key==='richelieu' && modernizing(side))) return 0;
    if (ship?.key==='gorizia' && awayForRepairs(side)) return 0;
    if (ship && (movedShort(side, ship.key) || shipStunned(side, ship.key))) return 0;
    if (ship && (lateArrivalLocked(ship.key) || B.rudderLocked(S.game, side, ship.key))) return 0;
    const def = ship ? B.fleetDef(ship.key) : null;
    return Math.max(0, Number(def && def.move) || 0) + oldFleetBonus(side,def);
  }

  /** 敌方潜艇在我方海域占据的格子（水面舰不能停在上面 / 不能从上面开过）。 */
  function enemySubCellsOn(board) {
    if (board !== S.board) return [];
    return subList(otherSide()).flatMap(subShapeCells);
  }

  /** 自家海域里，这艘船一步能走到的格子（key = 'r,c'）。 */
  function shipMoveCells(board, ship, side = mySide()) {
    const out = {};
    if (!ship) return out;
    const power = shipMovePowerOf(ship,side);
    if (!power) return out;
    const moveDef = B.fleetDef(ship.key);
    const available = apOf(side);
    const blocked = {};
    movementBoard(board,ship).forEach(function (s) {
      if (s.key === ship.key || (s.ghost && s.key!=='gorizia')) return;
      B.cellsOfShip(s).forEach(function (p) { blocked[p[0] + ',' + p[1]] = true; });
    });
    // 敌方潜艇也在本方海域里：当成障碍，不能压上去，航路也不能从它身上穿过
    if (ship.key!=='dreadnought' || isSkillDisabled(side,ship.key,'ramSub')) {
      (side === mySide() ? enemySubCellsOn(board) : subList('host').flatMap(subShapeCells)).forEach(function (p) { blocked[p[0] + ',' + p[1]] = true; });
    }
    for (let r = ship.r - power; r <= ship.r + power; r++) {
      for (let c = ship.c - power; c <= ship.c + power; c++) {
        if (!B.inBounds(r, c)) continue;
        const d = Math.abs(r - ship.r) + Math.abs(c - ship.c);
        if (d < 1 || d > power || fastMoveCost(moveDef, d) > available) continue;
        const cells = B.cellsOfShip(Object.assign({}, ship, { r: r, c: c }));
        if (!cells.every(function (p) { return B.inBounds(p[0], p[1]); })) continue;
        if (cells.some(function (p) { return blocked[p[0] + ',' + p[1]]; })) continue;
        if (shipMovePathBlocked(ship, r, c, blocked)) continue;
        out[r + ',' + c] = true;
      }
    }
    return out;
  }

  /** 航路（直线插值）中间会不会压到其他友舰。 */
  function shipMovePathBlocked(ship, r, c, blocked) {
    const steps = Math.max(Math.abs(r - ship.r), Math.abs(c - ship.c));
    if (steps <= 1) return false;
    for (let i = 1; i < steps; i++) {
      const rr = Math.round(ship.r + (r - ship.r) * i / steps);
      const cc = Math.round(ship.c + (c - ship.c) * i / steps);
      const cells = B.cellsOfShip(Object.assign({}, ship, { r: rr, c: cc }));
      if (cells.some(function (p) { return blocked[p[0] + ',' + p[1]]; })) return true;
    }
    return false;
  }

  function enterShipMove(shipKey) {
    if (!S.game || S.game.phase !== 'battle' || S.game.turn !== mySide()) return;
    if (!battleMoveEnabled()) { toast('休闲模式：水面舰不能移动', true); return; }
    if (S.pending || S.actionPending) return;
    if (S.torpedoMovePending) { toast('鱼雷已发射！请先点击高亮格子移动潜艇（移动力范围内）', true); return; }
    const me = mySide();
    const def = B.fleetDef(shipKey);
    const ship = (S.board || []).find(function (s) { return s.key === shipKey && !s.ghost; });
    if (!def || !ship) return;
    if (!shipMovePowerOf(ship)) { toast('该舰无法移动', true); return; }
    if (actedShips(me)[shipKey]) { toast('该舰本回合已经行动过', true); return; }
    const cost = Math.min(fastMoveCost(def, 1), B.moveCostOf(def));
    if (apOf(me) < cost) {
      toast('行动点不足：「' + def.name + '」移动需要 ' + cost + ' 点，现有 ' + apOf(me) + ' 点', true);
      return;
    }
    if (!Object.keys(shipMoveCells(S.board, ship)).length && !rotationTarget(ship)) {
      toast('「' + def.name + '」现在没有可移动到的位置', true);
      return;
    }
    S.shipMoveMode = true;
    S.previewTurn = false;
    S.shipMoveKey = shipKey;
    S.subMoveMode = false;
    S.armedSkill = null;
    S.armedSkillId = '';
    S.skillBranch = '';
    S.depthMode = false;
    S.depthShip = '';
    closeDialog('skillDialog');
    toast(canFireAfterMove(def, 1, false) ? '短移 1–2 格后仍可开主炮' : '点击高亮格子，把「' + def.name + '」移动（最多 ' + def.move + ' 格，消耗 ' + cost + ' 点行动点）');
    renderBattle();
  }

  // 贴边修正和半格取整都不可逆，记住转向前的位置，避免来回转向造成漂移。
  const rotationHistory = new WeakMap();

  function movementBoard(board,ship) {
    if (board!==S.board || !planning()) return board || [];
    const moves=roundPlan().moves;
    return board.map(s=>{
      if (s.key===ship.key) return s;
      const m=moves.findLast(m=>m.attacker===s.key && !m.raider && !m.subMove);
      return m?{...s,r:m.r,c:m.c,dir:m.dir||s.dir}:s;
    });
  }

  function rotationTarget(ship) {
    const dir = ship.dir === 'h' ? 'v' : 'h';
    const last = rotationHistory.get(ship);
    const reverse = last && last.to.dir === ship.dir && last.to.r === ship.r && last.to.c === ship.c;
    const options = reverse ? [last.from] : centeredPositions(ship, dir, hullCenter(ship));
    const others = movementBoard(S.board,ship).filter(s => s.key!==ship.key && (!s.ghost || s.key==='gorizia'));
    const sub = enemySubCellsOn(S.board);
    return options.find(pos => {
      const candidate = { ...ship, ...pos };
      return B.canPlace(others, candidate) && !B.cellsOfShip(candidate).some(([r,c]) =>
        sub.some(([sr,sc]) => sr === r && sc === c));
    });
  }

  // 按原地转向后的舰位计算移动距离，预览不改变真实舰位或触发水雷。
  function surfacePreview(ship) {
    const turn = S.previewTurn && planning() ? rotationTarget(ship) : null;
    const origin = turn ? {...ship,...turn} : ship;
    const cells = shipMoveCells(S.board,origin);
    if (turn) cells[turn.r+','+turn.c] = true;
    return {turn,origin,cells};
  }

  function rotateShipMove(planned) {
    if (!S.shipMoveMode) return;
    const ship = (S.board || []).find(function (s) { return s.key === S.shipMoveKey && !s.ghost; });
    if (!ship) return;
    if (!planned && planning()) {
      if (!S.previewTurn && !rotationTarget(ship)) return toast('转向空间不足，请先移动舰船',true);
      S.previewTurn = !S.previewTurn;
      renderBattle();
      return;
    }
    const next = planned || rotationTarget(ship);
    if (!next) { toast('转向空间不足，请先移动舰船', true); return; }
    const side = mySide();
    const before = B.cellsOfShip(ship);
    rotationHistory.set(ship, { from: {r:ship.r, c:ship.c, dir:ship.dir}, to:next });
    Object.assign(ship, {r:next.r,c:next.c,dir:next.dir});
    saveBoard(); // 转向不刷新位移时间。
    // 转向只处理新扫到的格子，避免原地投弹后未移动就误伤。
    const cells = B.cellsOfShip(ship).filter(p => !before.some(q => p[0] === q[0] && p[1] === q[1]));
    const hits = depthContacts(side, cells);
    if (hits.length || S.subs[otherSide()]) {
      const lost = detonateFriendly(side, B.fleetDef(ship.key), hits);
      const subReport = refreshIncomingSubs(ship,false);
      if (lost) { S.shipMoveMode = false; S.shipMoveKey = ''; }
      if (S.mode === 'online' && S.role === 'guest') {
        if (S.net) reportLocal( {
          action: 'guestLocal', local: 'depthTurn', by: side, ship: ship.key,
          depthHits: hits, subReport, turnCount: S.game.turnCount
        });
      } else {
        if (lost && finishDepthLoss(side)) return;
        if (S.mode === 'online') {
          S.game.ts = Date.now();
          saveHostGame();
          if (S.net) publishBattleState(S.game);
        }
      }
    }
    renderBattle();
  }

  /* ---------------- 侦察机·持续侦察区 ----------------
   * 侦察机侦察出的 3×3 区域 = “持续侦察区”：从释放回合 tc0 起有效到 tc0+4（经过 2 个自己的回合），
   * tc0+5 起失效、变灰保留 4 回合后消失。有效期内任何敌舰进入该区 → 立刻被发现（直到该区失效）。
   * 只有侦察区的主人能看见这块区域（以及区里被抓到的船）；对手看不到。
   */
  const SCOUT_ZONE_TURNS = 4;   // 从 tc0 起算的有效跨度（tc0..tc0+4）
  const SCOUT_ZONE_FADE = 4;    // 失效后灰色保留 4 回合

  // 只检查这次成功取得的型号级情报。旧照片、接触点和仅识别舰种的预警不能揭穿新伪装。
  function exposesFakeWreck(wreck, intel) {
    const covers=(r,c)=>wreck.cells.some(([y,x])=>y===r && x===c);
    const identified=x=>x.ship===wreck.ship && x.cells?.length;
    if (intel.spotted?.some(identified)) return true;
    if (intel.zones?.some(z=>(!z.sensor || z.sensor==='snapshot' || z.sensor==='support') &&
        (z.contacts?.some(identified) || z.cells?.some(([r,c])=>covers(r,c))))) return true;
    return !!intel.shots?.some(s=>s.scout && !s.intercepted && !B.SKILLS[s.skill]?.instantSearch &&
      (identified(s) || covers(s.r,s.c)));
  }

  function visibleFakeWrecks(owner) {
    // 提前侦察在双方确认前只更新侦察方的画面，不能写入共享快照。
    const side=owner==='host'?'guest':'host';
    return (S.game.fakeSunk?.[side]||[]).filter(w=>!privateScans(owner).some(x=>exposesFakeWreck(w,x)));
  }

  function reportFakeWreck(wreck) {
    addLog('侦察识破「虚假战损」：'+(B.fleetDef(wreck.ship)?.name||'敌舰')+'此前并未沉没，已撤销沉船标记。','is-system');
  }

  function verifyFakeWrecks(game,owner,intel) {
    const side=owner==='host'?'guest':'host', list=game.fakeSunk?.[side];
    if (!list?.length) return;
    game.fakeSunk[side]=list.filter(w=>{
      if (intel.shots?.some(s=>s.sunk && s.ship===w.ship)) return false;
      if (!exposesFakeWreck(w,intel)) return true;
      if (game===S.game && owner===mySide()) reportFakeWreck(w);
      return false;
    });
  }

  function scoutZoneList(side) {
    const zones=S.game?.scoutZones?.[side] || [];
    const local=privateScans(side);
    return local.length ? zones.concat(local.flatMap(x=>x.zones)) : zones;
  }
  function scoutSpottedList(side) {
    return (S.game && S.game.scoutSpotted && S.game.scoutSpotted[side]) || [];
  }
  function zoneEnd(z) { return (Number(z.at)||0)+(z.sensor ? z.rounds*ROUND_TICKS : SCOUT_ZONE_TURNS); }
  function scoutZoneLive(z, tc) { return !!z && tc <= zoneEnd(z); }
  function scoutZoneGone(z, tc) {
    return !z || tc > zoneEnd(z) + SCOUT_ZONE_FADE * (S.game?.sim ? ROUND_TICKS : 1);
  }

  /** 该方此刻有效的侦察区。 */
  function activeScoutZones(side) {
    const tc = Number(S.game.turnCount) || 0;
    return scoutZoneList(side).filter(function (z) { return scoutZoneLive(z, tc); });
  }
  /** 该方此刻“被发现”的敌舰（来自活跃侦察区的抓取）。 */
  function liveScoutSpotted(side) {
    const tc = Number(S.game.turnCount) || 0;
    return scoutSpottedList(side).filter(x=>x && tc<=Number(x.until))
      .concat((S.game.wakeReports||[]).filter(x=>x.owner===side && tc<=x.until))
      .concat(privateScans(side).flatMap(x=>x.spotted))
      .concat(activeScoutZones(side).flatMap(z=>z.contacts||[]));
  }

  function cloneScoutZone(z) {
    const zone={r:z.r,c:z.c,attacker:z.attacker,at:z.at,cells:(z.cells||[]).map(p=>p.slice())};
    if (z.sensor) Object.assign(zone,{sensor:z.sensor,rounds:z.rounds,
      contacts:(z.contacts||[]).map(x=>({...x,cells:x.cells.map(p=>p.slice())}))});
    return zone;
  }

  // 在防守端裁剪情报。雷达不发送舰号和其余舰体，预警机不发送型号。
  function sensorContacts(board,prior,z) {
    const sunk=B.sunkKeys(board,prior), contacts=[];
    for (const ship of board) {
      if (ship.ghost || sunk.has(ship.key)) continue;
      const def=B.fleetDef(ship.key)||ship;
      if (def.category==='submarine') continue;
      const cells=B.cellsOfShip(ship), sensor=z.sensor;
      const inside=cells.find(([r,c])=>z.cells.some(([y,x])=>r===y && c===x));
      if (!inside) continue;
      if (sensor==='radar') contacts.push({sensor,cells:[inside]});
      else if (sensor==='warning') contacts.push({sensor,category:def.category,cells});
      else contacts.push({sensor,ship:ship.key,shipName:def.name,cells});
    }
    return contacts;
  }

  function scanZones(board,prior,zones,sk) {
    if (!sk.sensor) return zones;
    return zones.map(z=>{
      const zone={...z,sensor:sk.sensor,rounds:sk.rounds};
      return {...zone,contacts:sensorContacts(board,prior,zone)};
    });
  }

  function refreshSensors(owner,board) {
    const updates=[], prior=S.game.shots.filter(s=>s.by===owner);
    for (const z of activeScoutZones(owner)) {
      if (!z.sensor) continue;
      if (z.sensor==='snapshot') {
        z.contacts=z.contacts.filter(x=>board.some(sh=>sh.key===x.ship && !sh.ghost &&
          B.cellsOfShip(sh).every(([r,c])=>x.cells.some(([a,b])=>r===a && c===b))));
      } else {
        z.contacts=sensorContacts(board,prior,z);
        if (z.sensor==='support') verifyFakeWrecks(S.game,owner,{spotted:z.contacts});
      }
      updates.push({at:z.at,r:z.r,c:z.c,sensor:z.sensor,contacts:z.contacts});
    }
    return updates;
  }

  /** 攻击结果在下一轮规划首次可见，雷达在扫描当轮就能看到。 */
  function visionFresh(s) {
    const at = Number(s && s.at);
    if (!Number.isFinite(at)) return false;
    return (Number(S.game && S.game.turnCount) || 0) <= at + (S.game?.sim && s.by ? ROUND_TICKS : 0);
  }

  /** 释放侦察机：登记一块持续侦察区（3×3）。返回是否成功。 */
  function storeScoutZones(game, side, zones, attacker) {
    if (!game.scoutZones) game.scoutZones = { host: [], guest: [] };
    const tc = Number(game.turnCount) || 0;
    const list = (game.scoutZones[side] || []).filter(z => !scoutZoneGone(z, tc));
    zones.forEach(z=>list.push(cloneScoutZone({...z,at:tc,attacker:attacker||''})));
    game.scoutZones[side] = list;
    verifyFakeWrecks(game,side,{zones});
  }

  function addScoutZone(side, r, c, planes, attacker) {
    if (!S.game) return false;
    const zones = B.scoutZonesFor(r, c, planes || 1);
    if (!zones.length) return false;
    storeScoutZones(S.game, side, zones, attacker);
    return true;
  }

  /** 记录一艘被侦察区抓到的敌舰（对该区主人可见，直到 until）。 */
  function addScoutSpottedRaw(owner, shipKey, shipName, cells, until) {
    if (!shipKey) return;
    verifyFakeWrecks(S.game,owner,{spotted:[{ship:shipKey,cells}]});
    if (!S.game.scoutSpotted) S.game.scoutSpotted = { host: [], guest: [] };
    const list = S.game.scoutSpotted[owner] || (S.game.scoutSpotted[owner] = []);
    const prev = list.find(function (x) { return x && x.ship === shipKey; });
    if (prev) {
      prev.until = Math.max(Number(prev.until) || 0, until);
      if (cells) prev.cells = cells;
      if (shipName) prev.shipName = shipName;
    } else {
      list.push({ ship: shipKey, shipName: shipName || '', cells: cells || null, until: until });
    }
  }
  function addScoutSpotted(owner, ship, until) {
    if (!ship || !ship.key) return;
    addScoutSpottedRaw(owner, ship.key, ship.name || '', B.cellsOfShip(ship), until);
  }
  /** 这艘船离开了该主人的活跃侦察区 → 立刻移除“被发现”记录（对方马上失去视野）。 */
  function removeScoutSpotted(owner, shipKey) {
    if (!shipKey || !S.game || !S.game.scoutSpotted) return;
    const list = S.game.scoutSpotted[owner];
    if (!Array.isArray(list)) return;
    S.game.scoutSpotted[owner] = list.filter(function (x) { return !(x && x.ship === shipKey); });
  }

  /** 联机·我方的船移动后：它是否踩进了对方的活跃侦察区？返回 {cells, until} 或 null。 */
  function scoutZoneCatchForMove(side, ship) {
    if (!ship) return null;
    const owner = side === 'host' ? 'guest' : 'host';
    const zones = activeScoutZones(owner).filter(z=>!z.sensor);
    const cells = B.cellsOfShip(ship);
    let until = ship.wakeUntil >= S.game.turnCount ? ship.wakeUntil : 0;
    zones.forEach(function (z) {
      if ((z.cells || []).some(function (q) {
        return cells.some(function (p) { return p[0] === q[0] && p[1] === q[1]; });
      })) until = Math.max(until, (Number(z.at) || 0) + SCOUT_ZONE_TURNS);
    });
    return until > 0 ? { cells: cells, until: until } : null;
  }

  /** 单机：把双方活跃侦察区与在场舰船比对，进入范围的船立刻被记为“发现”。 */
  function detectScoutZonesSolo() {
    if (S.mode !== 'solo' || !S.game) return;
    ['host', 'guest'].forEach(function (owner) {
      const zones = activeScoutZones(owner).filter(z=>!z.sensor);
      const board = owner === 'host' ? S.aiBoard : S.board;
      if (board) refreshSensors(owner,board);
      (board || []).forEach(function (sh) {
        if (!sh || sh.ghost) return;
        const cells = B.cellsOfShip(sh);
        let until = sh.wakeUntil >= S.game.turnCount ? sh.wakeUntil : 0;
        zones.forEach(function (z) {
          if ((z.cells || []).some(function (q) {
            return cells.some(function (p) { return p[0] === q[0] && p[1] === q[1]; });
          })) until = Math.max(until, (Number(z.at) || 0) + SCOUT_ZONE_TURNS);
        });
        if (until > 0) addScoutSpotted(owner, sh, until);
        // 不在任何活跃侦察区里了（例如刚把船移出范围）→ 立刻失去它的视野
        else removeScoutSpotted(owner, sh.key);
      });
    });
  }

  /** 舰船移动后：对手此前用侦察机发现的这艘船的“已发现”信息作废 —— 对方界面上的贴图消失，重新变为未发现状态。 */
  function invalidateScoutReveal(side, shipKey) {
    if (!shipKey || !S.game || !Array.isArray(S.game.shots)) return;
    S.game.shots.forEach(function (s) {
      if (!s || !s.scout || s.by === side) return;
      if (s.ship !== shipKey) return;
      s.ship = '';
      s.shipName = '';
      s.contact = false;
      s.cells = null;
    });
  }

  // 舰位和移动时间随己方棋盘保存在本地，联机由防守方判定锚地猎手。
  function recordShipMove(ship) {
    rotationHistory.delete(ship);
    ship.lastMovedAt = Number(S.game.turnCount) || 0;
    if (B.fleetDef(ship.key)?.skills.includes('reservePlane')) carrierState(S.game,mySide(),ship.key).reserve = false;
    saveBoard();
  }

  function refreshSubIntel(sub, board, ship, moved) {
    if (!sub) return null;
    const now = S.game.turnCount;
    const sunk = subSunkSet(board,sub.owner);
    sub.sonar = subSonarResults(board,sub);
    const bait = liveDecoy(sub);
    if (bait && sonarDetects(board,[[bait.r,bait.c]],sunk)) bait.detected = true;
    sub.intel = (sub.intel || []).filter(p => p.until > now);
    if (sub.scope?.until > now) {
      for (const p of sub.intel) p.contact = subLiveShipAt(board,p.r,p.c,sunk) >= 0;
    }
    sub.bearings = (sub.bearings || []).filter(p => !p.until || p.until > now);
    if (moved && subHas(sub,'listening') && !listeningPaused(sub) && !sunk.has(ship.key)) {
      const near = B.cellsOfShip(ship).filter(p => subDistance(sub,...p) <= 5)
        .sort((a,b) => subDistance(sub,...a) - subDistance(sub,...b));
      if (near.length) {
        const [r,c] = near[0];
        sub.bearings.push({direction:bearingFromBow(sub,r,c),until:afterAttackRounds(1)});
      }
    }
    return {sonar:sub.sonar, signals:sub.signals, bearings:sub.bearings, intel:sub.intel, detected:!!bait?.detected};
  }

  function hunterSearch(ship, side) {
    if (!B.fleetDef(ship.key)?.skills.includes('hunterSearch') || sunkShipKeys(side)[ship.key]) return [];
    const hull=B.cellsOfShip(ship);
    const contacts=subList(side==='host'?'guest':'host').filter(sub=>subShapeCells(sub).some(([r,c])=>
      hull.some(([y,x])=>Math.max(Math.abs(r-y),Math.abs(c-x))<=2)));
    for (const sub of contacts) sub.hunterUntil=S.game.turnCount+ROUND_TICKS+1;
    if (contacts.length && side===mySide()) addLog('猎潜搜索发现 '+contacts.length+' 艘敌艇','is-alert');
    return contacts.map(sub=>sub.key);
  }

  function refreshIncomingSubs(ship,moved) {
    return subList(otherSide()).map(sub => ({key:sub.key, report:refreshSubIntel(sub,S.board,ship,moved)}));
  }

  function applySubReports(reports) {
    if (!Array.isArray(reports)) return applySubReport(S.subs.host,reports);
    for (const item of reports) applySubReport(subByKey('host',item.key),item.report);
  }

  function applySubReport(sub, report) {
    if (!sub || !report) return;
    const clean = cleanSubs({host:{...sub,sonar:report.sonar,signals:report.signals,bearings:report.bearings,intel:report.intel}}).host;
    if (!clean) return;
    sub.sonar = clean.sonar;
    sub.signals = clean.signals;
    sub.bearings = clean.bearings;
    sub.intel = clean.intel;
    if (liveDecoy(sub) && report.detected) sub.decoy.detected = true;
  }

  function moveShipTo(r, c) {
    if (!S.shipMoveMode) return;
    if (!battleMoveEnabled()) { S.shipMoveMode = false; S.shipMoveKey = ''; renderBattle(); return; }
    const me = mySide();
    if (!S.game || S.game.phase !== 'battle' || S.game.turn !== me) return;
    const ship = (S.board || []).find(function (s) { return s.key === S.shipMoveKey && !s.ghost; });
    if (!ship) { S.shipMoveMode = false; S.shipMoveKey = ''; renderBattle(); return; }
    const {cells:legal,origin,turn} = surfacePreview(ship);
    if (!legal[r + ',' + c]) { toast('只能移动到高亮的格子', true); return; }
    if (turn && r===origin.r && c===origin.c) {
      return recordOrder({...turn,rotate:true,attacker:ship.key},true);
    }
    const def = B.fleetDef(ship.key);
    const distance = Math.abs(origin.r - r) + Math.abs(origin.c - c);
    const retreat = def.skills.includes('sternFire') && retreats(me, origin.c, c);
    const fast = canFireAfterMove(def, distance, retreat);
    const cost = fastMoveCost(def, distance);
    ensureAp();
    if (apOf(me) < cost) {
      toast('行动点不足：「' + def.name + '」移动需要 ' + cost + ' 点，现有 ' + apOf(me) + ' 点', true);
      S.shipMoveMode = false;
      S.shipMoveKey = '';
      renderBattle();
      return;
    }
    if (planning()) return recordOrder({attacker:ship.key,r,c,fast,cost,dir:origin.dir,turn},true);
    const depthHits = moveThroughDepthCharges(me, ship, def, r, c);
    if (ship.key==='princeOfWales' && distance>0) ship.voyageAt=S.game.turnCount;
    const lost = !!sunkShipKeys(me)[ship.key];
    recordShipMove(ship);
    const subReport = refreshIncomingSubs(ship,true);
    const hasSonarSkill = def.skills.includes('gearingSonar') || def.skills.includes('hunterKiller');
    const sonarContact = !S.game.sim && !lost && distance>0 ? hunterSearch(ship,me) : [];
    if (!lost && hasSonarSkill) for (const enemySub of subList(otherSide())) {
      if (enemySub.exposed || !sonarDetects([ship], subShapeCells(enemySub), subSunkSet(S.board,otherSide()),enemySub)) continue;
      enemySub.exposed = true;
      sonarContact.push(enemySub.key);
      addLog(def.name + (def.skills.includes('hunterKiller') ? '猎潜专精' : '探测声呐') + '发现敌方潜艇', 'is-system');
    }
    spendAp(me, cost);
    // 被侦察机发现过的船一旦移动，对方对它的“已发现”信息作废（贴图位置刷新，重新变为未发现）
    invalidateScoutReveal(me, ship.key);
    detectScoutZonesSolo();   // 进入敌方活跃侦察区的船立刻被发现
    let caught = null;
    if (S.mode === 'online') {
      if (!lost) caught = scoutZoneCatchForMove(me, ship);
      if (ship.wakeContact) caught = {...caught,wakeContact:ship.wakeContact};
      const updates = refreshSensors(otherSide(),S.board);
      if (updates.length) caught = {...caught,updates};
      if (S.role === 'host') {
        if (caught?.until) addScoutSpottedRaw(otherSide(), ship.key, def.name, caught.cells, caught.until);
        else removeScoutSpotted(otherSide(), ship.key);   // 移出对方的活跃侦察区 → 对方立刻失去这艘船的视野
      }
    }
    addLog('「' + def.name + '」移动到 ' + B.coord(ship.r, ship.c) + '，消耗 ' + cost + ' 点行动点', 'is-you');
    S.shipMoveMode = false;
    S.shipMoveKey = '';
    if (lost && (S.mode === 'solo' || S.role === 'host') && finishDepthLoss(me)) return;
    if (fast && !lost) {
      // 随 shipActed 同步，每回合清空。短移后只能再开一次主炮。
      actedShips(me)['fast:' + ship.key] = true;
      S.game.ts = Date.now();
      if (S.mode === 'online' && S.role === 'guest' && S.net) {
        reportLocal( { action: 'guestLocal', local: 'shipMove', by: me,
          ship: ship.key, cost, distance, retreat, depthHits, subReport, sonarContact, caught: caught || null, turnCount: S.game.turnCount });
      } else if (S.mode === 'online' && S.role === 'host') {
        saveHostGame();
        if (S.net) publishBattleState(S.game);
      }
      renderBattle();
      return;
    }
    // 移动只消耗行动点，不消耗技能点（不调用 markAction(side,'skill')）
    if (S.mode === 'solo') {
      switchAfterSkill(me, ship.key, false, true);
      return;
    }
    if (S.role === 'host') {
      hostAfterAction('host', ship.key, false, true);
      return;
    }
    if (S.net) {
      reportLocal( {
        action: 'guestLocal', local: 'shipMove', by: 'guest', ship: ship.key, cost, distance, depthHits, subReport, sonarContact, turnCount: S.game.turnCount,
        caught: caught || null,
      });
      switchAfterSkill('guest', ship.key, false, true);
    }
  }

  function lastSideShotAttacker(side) {
    const shots = (S.game && S.game.shots) || [];
    for (let i = shots.length - 1; i >= 0; i--) {
      const s = shots[i];
      if (!s || s.by !== side) continue;
      return s.attacker || '';
    }
    return '';
  }

  /** 技能动作完成后把该舰记为“本回合已行动”（不能移动）。若正享受“最后之鹤”的免费首次行动：退回技能点、不记已行动。 */
  function markShipActedAfterSkill(side, shipKey) {
    if (!shipKey) return false;
    const lcNow = S.game.lastCrane && S.game.lastCrane[side];
    const lcApplies = !!(lcNow && lcNow.ship && !lcNow.used && lcNow.ship === shipKey &&
      (Number(S.game.turnCount) || 0) >= Number(lcNow.ready));
    if (lcApplies) {
      lcNow.used = true;
      if (S.game.sim) return false;
      ensureSp();
      S.game.sp[side] = Math.min(spLimit(side), (Number(S.game.sp[side]) || 0) + 1);
      if (S.game.actions && S.game.actions[side]) S.game.actions[side].skill = false;
      return false;
    }
    markShipActed(side, shipKey);
    return true;
  }

  function switchAfterSkill(side, actingKey, _skill, moved) {
    if (S.game.phase === 'over') return;
    // 手动结束回合模型：玩家行动（技能 / 移动）后不再自动换手，由玩家点「结束回合」交出回合。
    // 只有单机 AI（guest）行动后仍在这里结束它的回合。
    const actingNow = actingKey || (S.lastShot && S.lastShot.attacker) || S.activeShip || '';
    const lcNow = S.game.lastCrane && S.game.lastCrane[side];
    const lcApplies = !!(lcNow && lcNow.ship && !lcNow.used && lcNow.ship === actingNow && !(moved && S.game.sim) &&
      (Number(S.game.turnCount) || 0) >= Number(lcNow.ready));
    if (lcApplies) {
      lcNow.used = true;
      // 最后之鹤：这次行动不消耗技能点 —— 退回技能点并解除“本回合技能已用”标记
      ensureSp();
      S.game.sp[side] = Math.min(spLimit(side), (Number(S.game.sp[side]) || 0) + 1);
      if (S.game.actions && S.game.actions[side]) S.game.actions[side].skill = false;
    } else markShipActed(side, actingNow, moved);
    if (S.game.sim && S.game.sim.stage !== 'plan') return;
    if (S.mode === 'solo' && side === 'guest' && !S.game.sim) {
      if (continueAiSkills()) return;
      reserveCatapultPlanes('guest');
      S.game.turn = 'host';
      S.game.turnCount = (S.game.turnCount || 0) + 1;
      S.subMoveMode = false;
      S.shipMoveMode = false; S.shipMoveKey = '';
      S.diveMovePending = false;
      S.torpedoMovePending = false;
      refreshBuoys();
      checkGhostReady();
      S.game.ts = Date.now();
      if (!S.game.fightMary) S.game.fightMary = { host: false, guest: false };
      S.game.fightMary[side] = false;
      resetActions();
      renderAll();
      // AI 行动完把回合交还玩家：立刻检查是否到了发牌回合（不依赖渲染里的兜底定时器）
      rogueTurnTick();
      return;
    }
    S.game.ts = Date.now();
    if (S.mode === 'solo') { renderAll(); return; }
    if (S.role === 'host') { saveHostGame(); if (S.net) publishBattleState(S.game); renderAll(); return; }
    renderBattle();
  }

  function enterSubMove(key) {
    if (key && movedShort(mySide(),key)) return;
    if (!S.game || S.game.phase !== 'battle' || S.game.turn !== mySide()) return;
    const sub = key ? subByKey(mySide(),key) : selectedSub();
    if (!sub) return;
    if (actedShips(mySide())[sub.key]) {
      toast('潜艇本回合已经行动过', true);
      return;
    }
    if (!sub.canMove) {
      toast('潜艇已失去移动能力', true);
      return;
    }
    if (!subMoveRangeOf(sub)) return toast('电量不足，请先充电',true);
    S.activeShip = S.subMoveKey = sub.key;
    S.subPreviewDir = ''; S.subMoveMode = true;
    S.armedSkill = null;
    S.armedSkillId = '';
    toast('点击敌方海域选择终点（最远 ' + subMoveRangeOf(sub) + ' 格，R 旋转潜艇朝向）');
    renderBattle();
  }

  function depthWeapon(def) {
    return def?.skills.find(k=>B.SKILLS[k]?.depth);
  }

  function jointOrder(key,weapon) {
    if (!B.SKILLS[weapon]?.depth || ['passiveBuoy','activeSonar','dualSonar'].includes(weapon) || !planning()) return;
    const orders=roundPlan().attacks;
    return orders.find(a=>a.skill==='dualSonar' && a.attacker!==key &&
      !(orders.some(o=>o.joint===a.attacker)) && (S.game.scoutUses?.[mySide()+'/'+a.attacker+'/jointHunt']||0)<2);
  }

  function relaySource(side,def,weapon) {
    if (!['hedgehog','aswMortar'].includes(weapon)) return;
    const fleet=side===mySide()?S.fleet:S.enemyFleet;
    return fleet?.find(s=>s.key!==def.key && s.skills.includes('sonarRelay') &&
      S.game.scoutUses?.[side+'/'+s.key+'/relayUntil']>S.game.turnCount);
  }

  function depthRange(def,weapon=depthWeapon(def),side=mySide()) {
    const base=weapon==='aswMortar' ? (B.SHIP_CLASSES[def.classKey]?.mortar?.[0]||5) :
      B.SKILLS[weapon]?.range ?? def.depthRange ?? 4;
    const used=side===mySide() && planning() && roundPlan().attacks.some(a=>['hedgehog','aswMortar'].includes(a.skill));
    return base+(!used && relaySource(side,def,weapon)?2:0);
  }

  function enterDepthCharge(shipKey,weapon) {
    if (!S.game || S.game.phase !== 'battle' || S.game.turn !== mySide()) return;
    const def = B.fleetDef(shipKey);
    const ship = (S.board || []).find(function (s) { return s.key === shipKey && !s.ghost; });
    if (!def || !ship) return;
    weapon ||= depthWeapon(def);
    if (!def.skills.includes(weapon) || !B.SKILLS[weapon]?.depth || (actionUsed(mySide(),'skill') && !jointOrder(shipKey,weapon)) || isSkillCooling(mySide(),shipKey,weapon) || skillLeft(mySide(),def,weapon)<=0) return;
    S.depthSkill=weapon;
    S.depthMode = true;
    S.depthShip = shipKey;
    S.armedSkill = null;
    S.armedSkillId = '';
    S.skillBranch = '';
    toast(weapon==='dualSonar'?'点击另一艘友舰，联合搜索两舰周围 4 格':weapon==='activeSonar'?'点击本舰确认主动搜索，附近敌艇可反向定位本舰':
      weapon==='passiveBuoy'?'点击己方海域投放被动声呐浮标':'点击己方海域，在'+def.name+' '+depthRange(def,weapon)+' 格内使用'+B.SKILLS[weapon].name);
    renderBattle();
  }

  // 每两个换手为一个己方回合。投放当回合生效，第十次轮到投放方时移除。
  const DEPTH_LIFETIME = 10;
  const DEPTH_FRIENDLY_DAMAGE = 2;

  function activeDepthCharges(side) {
    const g = S.game;
    if (!g.depthCharges) g.depthCharges = { host: [], guest: [] };
    const now = Number(g.turnCount) || 0;
    const list = g.depthCharges[side] ||= [];
    for (let i = list.length - 1; i >= 0; i--) {
      if (!Number.isFinite(list[i].until)) list[i].until = now + DEPTH_LIFETIME * 2;
      if (now >= list[i].until) list.splice(i, 1);
    }
    return list;
  }

  function dropDepthCharge(side, r, c) {
    // 直接投在诱饵格可清除假信号，但不会引爆深弹。
    for (const sub of subList(side === 'host' ? 'guest' : 'host')) strikeDecoy(sub,[{r,c}]);
    activeDepthCharges(side).push({ r, c, until: (Number(S.game.turnCount) || 0) + DEPTH_LIFETIME * 2 });
  }

  function finishDepthLoss(side) {
    if (S.game.sim && S.game.sim.stage !== 'plan') return false;
    if (!sideFleetDefeated(side)) return false;
    S.game.phase = 'over';
    S.game.winner = side === 'host' ? 'guest' : 'host';
    S.game.ts = Date.now();
    if (S.mode === 'online' && S.role === 'host') {
      saveHostGame();
      if (S.net) publishBattleState(S.game);
    }
    renderAll();
    if (!S.overShown) showOver();
    return true;
  }

  // 客机只回传实际触发的炸弹格，房主按仍在场的炸弹重新结算，不需要客机舰位。
  function detonateFriendly(side, def, contacts) {
    if (!Array.isArray(contacts) || !contacts.length) return false;
    const prior = S.game.shots.filter(s => s.by !== side);
    const fleet = side === mySide() ? S.board : S.enemyFleet;
    let damage = B.damageByShip(fleet || [], prior)[def.key] || 0;
    for (const p of contacts) {
      if (!p || damage >= def.hp) break;
      const charges = p.mine ? activeMines(side) : activeDepthCharges(side);
      const idx = charges.findIndex(ch => ch.r === p.r && ch.c === p.c);
      if (idx < 0) continue;
      const ch = charges.splice(idx, 1)[0];
      const dmg=p.mine?B.SKILLS.subMine.damage:DEPTH_FRIENDLY_DAMAGE;
      damage += dmg;
      const shot = {
        by: side === 'host' ? 'guest' : 'host', owner: side, r: ch.r, c: ch.c,
        hit: true, contact: true, primary: false, action: 'skill', skill: p.mine ? 'subMine' : 'depthCharge',
        friendlyFire: !p.mine, selfFire: !p.mine, privateSelf: !p.mine, at: S.game.turnCount,
        ship: def.key, shipName: def.name, dmg, damage,
        hp: Math.max(0, def.hp - damage), maxHp: def.hp, sunk: damage >= def.hp
      };
      S.game.shots.push(shot);
      S.game.seq = S.game.shots.length;
      if (side === mySide()) {
        logShot(shot);
        S.loggedSeq = S.game.seq;
      }
    }
    return damage >= def.hp;
  }

  function depthContacts(side, cells) {
    const overlap = ch => cells.some(p => p[0] === ch.r && p[1] === ch.c);
    return activeDepthCharges(side).filter(overlap).map(ch => ({r:ch.r,c:ch.c}))
      .concat(activeMines(side).filter(overlap).map(ch => ({r:ch.r,c:ch.c,mine:true})));
  }

  function canBlindTorpedo(def, skill) {
    return skill === 'arkroyalTorpedoBomber' && !!def?.skills?.includes('wakeWatch');
  }

  function needsAirContact(def, skill) {
    return (B.SKILLS[skill]?.torpedoBomber && skill !== 'taranto' && !canBlindTorpedo(def,skill)) ||
      skill === 'pearlHarbor' || skill === 'lexingtonFire';
  }

  function activeWakeCells(side, kind) {
    const cells = new Set();
    if (!battleMoveEnabled() || !S.game) return cells;
    for (const s of S.game.shots || []) {
      if (s.by === side || s.intercepted || s.selfFire || !Number.isInteger(s.at)) continue;
      const tail = s.skill === 'anshanTorpedo';
      if (!tail && s.skill !== 'arkroyalTorpedoBomber') continue;
      if (kind && kind !== (tail ? 'tail' : 'full')) continue;
      const def = B.fleetDef(s.attacker);
      if (tail ? !def?.skills.includes('anshanWake') : !canBlindTorpedo(def,s.skill)) continue;
      // 投雷时本轮移动已经结束，从下一次移动阶段开始计时。
      const age = S.game.turnCount - s.at - (S.game.sim ? ROUND_TICKS : 1);
      if (age < 0 || age % ROUND_TICKS || age >= (tail ? 3 : 2)*ROUND_TICKS) continue;
      const path = s.path || [];
      for (const p of tail ? path.slice(-5) : path) cells.add(p.join(','));
    }
    return cells;
  }

  function reportWakeContact(side, point) {
    const g = S.game;
    const owner = side === 'host' ? 'guest' : 'host';
    g.wakeReports = (g.wakeReports||[]).filter(x=>x.until>=g.turnCount);
    g.wakeReports.push({owner, sensor:'radar', cells:[point.slice()], until:g.turnCount+ROUND_TICKS});
    if (owner===mySide()) addLog('鞍山级·航迹警戒发现敌舰经过 '+B.coord(...point),'is-system');
  }

  function moveThroughDepthCharges(side, ship, def, r, c) {
    const charges = activeDepthCharges(side);
    const watch = activeWakeCells(side,'full');
    const tail = activeWakeCells(side,'tail');
    ship.wakeContact = null;
    const contacts = [];
    const fromR = ship.r, fromC = ship.c;
    const steps = Math.max(Math.abs(r - fromR), Math.abs(c - fromC));
    const wake=new Set();
    for (let i = 1; i <= steps; i++) {
      for (const p of B.cellsOfShip(ship)) wake.add(p.join(','));
      ship.r = Math.round(fromR + (r - fromR) * i / steps);
      ship.c = Math.round(fromC + (c - fromC) * i / steps);
      if (ship.key==='dreadnought' && !isSkillDisabled(side,ship.key,'ramSub') && S.game.sim) {
        const paths=roundPlan().ramPaths ||= {};
        const path=paths[side] ||= new Set();
        for (const cell of B.cellsOfShip(ship)) path.add(cell.join(','));
      }
      if (watch.size && B.cellsOfShip(ship).some(p => watch.has(p.join(',')))) {
        ship.wakeUntil = S.game.turnCount + (S.game.sim ? ROUND_TICKS : 1);
      }
      if (tail.size && !ship.wakeContact) {
        ship.wakeContact = B.cellsOfShip(ship).find(p=>tail.has(p.join(','))) || null;
        if (ship.wakeContact) reportWakeContact(side,ship.wakeContact);
      }
      if (!charges.length && !activeMines(side).length) continue;
      const hits = depthContacts(side, B.cellsOfShip(ship));
      if (!hits.length) continue;
      contacts.push(...hits);
      if (detonateFriendly(side, def, hits)) break;
    }
    if (steps) {
      const now=S.game.turnCount;
      const until=now+ROUND_TICKS*({frigate:1,destroyer:1,cruiser:2}[def.category]||3);
      ship.lastSpeed=steps;
      ship.wakes=(ship.wakes||[]).filter(w=>w.until>now);
      for (const p of B.cellsOfShip(ship)) wake.delete(p.join(','));
      for (const key of wake) {
        const [r,c]=key.split(',').map(Number);
        ship.wakes.push({r,c,until});
      }
    }
    return contacts;
  }

  function subInBlast(sub, ch) {
    return subShapeCells(sub).some(p => Math.abs(p[0] - ch.r) <= 1 && Math.abs(p[1] - ch.c) <= 1);
  }

  function checkDepthCharges(side) {
    const foe = side === 'host' ? 'guest' : 'host';
    const charges = activeDepthCharges(side);
    let hit = false;
    // 同时结算时，同一枚炸弹的 3×3 爆区可覆盖多艘潜艇，炸弹只消耗一次。
    for (const ch of charges.slice()) {
      const targets = subList(foe).filter(sub => subInBlast(sub,ch));
      if (!targets.length) continue;
      charges.splice(charges.indexOf(ch),1);
      const grid = $(side === mySide() ? '#ownGrid' : '#enemyGrid');
      if (grid) showImpact(cellCenter(grid,ch.r,ch.c),{hit:true,dmg:1});
      const kills=targets.filter(sub=>damageBoat(sub,1)).length;
      hit = true;
      const team = side === mySide() ? '敌方' : '我方';
      addLog('深水炸弹命中'+team+targets.length+' 艘潜艇，击沉 '+kills+' 艘',kills?'is-sunk':'is-alert');
    }
    if (hit && !((S.mode === 'solo' || S.role === 'host') && finishDepthLoss(foe))) renderBattle();
    return hit;
  }

  function damageBoat(sub,damage) {
    sub.hp=Math.max(0,(sub.hp||1)-damage);
    if (!sub.hp) removeSub(sub.owner,sub.key);
    return !sub.hp;
  }

  function resolveJointHunt(side,source,order) {
    if (!order || order.joint!==source.key || order.attacker===source.key ||
        (S.game.scoutUses?.[side+'/'+source.key+'/jointHunt']||0)>=2) return;
    const {attacker,skill,r,c,lock}=order;
    const def=(side===mySide()?S.fleet:S.enemyFleet).find(d=>d.key===attacker);
    if (!def?.skills.includes(skill) || !B.SKILLS[skill]?.depth || !B.inBounds(r,c) ||
        ['activeSonar','dualSonar','passiveBuoy'].includes(skill) || skillLeft(side,def,skill)<=0 ||
        isSkillCooling(side,attacker,skill) || actedShips(side)[attacker] || shipStunned(side,attacker)) return;
    const g=S.game;
    recordScoutUse(g,side,source.key,'jointHunt');
    markShipActed(side,attacker);
    g.shots.push({by:side,r,c,attacker,attackerName:def.name,skill,action:'skill',primary:true,depth:true,hit:false,at:g.turnCount});
    g.seq=g.shots.length;
    if (skill==='depthCharge') {
      dropDepthCharge(side,r,c);
      checkDepthCharges(side);
    } else resolveASW(side,def,r,c,skill,lock);
  }

  function resolveASW(side,def,r,c,weapon,lock,origin) {
    const sk=matchSkill(def,B.SKILLS[weapon]), foe=side==='host'?'guest':'host';
    const now=S.game.turnCount, aim=[r,c], boats=subList(foe);
    addCooldown(side,def.key,weapon);
    const report=(message)=>{
      const shot=S.game.shots.find(s=>s.by===side && s.attacker===def.key && s.skill===weapon && s.at===now);
      if (shot) shot.aswResult=message;
      if (side===mySide()) addLog(sk.name+' · '+message,'is-system');
    };
    if (weapon==='passiveBuoy') {
      const buoy={side,r,c,at:now,until:now+3*ROUND_TICKS};
      if (Math.random()<0.1) buoy.echo={...uncertainPoint(aim,3,[now,side,r,c]),until:afterAttackRounds(Math.random()<0.5?1:2)};
      (S.game.passiveBuoys||=[]).push(buoy);
      return false;
    }
    if (weapon==='activeSonar' || weapon==='dualSonar') {
      const stations=[B.cellsOfShip({...def,...origin})], radius=sk.radius||4;
      if (weapon==='dualSonar' && origin.partner) {
        const partner=B.fleetDef(origin.partner.key);
        if (partner && partner.key!==def.key) stations.push(B.cellsOfShip({...partner,...origin.partner}));
      }
      let hits=0,decoys=0;
      for (const sub of boats) {
        const cells=subShapeCells(sub);
        const decoy=liveDecoy(sub);
        if (stations.some(hull=>hullGap(hull,cells)<=radius)) {
          sub.pingUntil=afterAttackRounds(1); hits++;
          if (def.skills.includes('sonarTrack')) sub.trackSource=def.key;
        }
        if (decoy && stations.some(hull=>hullGap(hull,[[decoy.r,decoy.c]])<=radius)) {
          decoy.detected=true; decoys++;
        }
        sub.pingIntel=(sub.pingIntel||[]).filter(p=>p.until>now);
        for (const hull of stations) if (hullGap(hull,cells)<=8)
          for (const [y,x] of hull) sub.pingIntel.push({r:y,c:x,contact:true,until:afterAttackRounds(1)});
      }
      if (hits && def.skills.includes('sonarRelay')) (S.game.scoutUses||={})[side+'/'+def.key+'/relayUntil']=afterAttackRounds(1);
      report(hits+decoys?'发现 '+(hits+decoys)+' 个水下接触':'未发现水下接触');
      return hits>0;
    }
    if (weapon==='hedgehog' || weapon==='aswMortar') {
      const relay=relaySource(side,def,weapon);
      if (relay) delete S.game.scoutUses[side+'/'+relay.key+'/relayUntil'];
      const victims=boats.filter(sub=>weapon==='aswMortar' ? subInBlast(sub,{r,c}) :
        subShapeCells(sub).some(([y,x])=>Math.abs(y-r)+Math.abs(x-c)<=1));
      for (const sub of victims) removeSub(foe,sub.key);
      report(victims.length?'击沉 '+victims.length+' 艘潜艇':'未命中潜艇');
      return !!victims.length;
    }
    const nearby=boats.map(sub=>({sub,d:hullGap([aim],subShapeCells(sub))}))
      .filter(t=>t.d<=sk.radius).sort((a,b)=>a.d-b.d);
    let targets=[];
    if (weapon==='aswRocket') {
      targets=nearby.filter(t=>t.d<=1 || Math.random()<0.5).map(t=>t.sub);
    } else if (sk.homing) {
      if (weapon==='aswHelicopter') for (const t of nearby) t.sub.pingUntil=afterAttackRounds(1);
      if (sk.lockOnly && !lock) return false;
      const target=lock ? boats.find(s=>s.key===lock) : nearby[0]?.sub;
      const bait=boats.find(s=>{
        const b=liveDecoy(s);
        return b && (target ? hullGap([[b.r,b.c]],subShapeCells(target))<=3 : cellGap([b.r,b.c],aim)<=sk.radius);
      });
      if (bait) {
        bait.decoy=null;
        report('鱼雷被气泡诱饵引开');
        return false;
      } else if (target) targets=[target];
    }
    if (sk.sinkRate!=null) {
      const target=targets[0];
      if (!target || Math.random()>=sk.sinkRate) { report('未击沉潜艇'); return false; }
      damageBoat(target,target.hp||1);
      report('击沉 1 艘潜艇');
      return true;
    }
    const damage=(sk.homing?2:1)+honorDamage(side,def.key);
    const kills=targets.filter(sub=>damageBoat(sub,damage)).length;
    report(targets.length?'命中 '+targets.length+' 艘潜艇，每艘 '+damage+' 伤，击沉 '+kills+' 艘':'未命中潜艇');
    return !!targets.length;
  }

  function depthInRange(ship,def,weapon,r,c,side=mySide()) {
    const reach=depthRange(def,weapon,side);
    return B.SKILLS[weapon]?.range!=null || def.category==='frigate' ? hullGap([[r,c]],B.cellsOfShip(ship))<=reach :
      Math.abs(r-ship.r)+Math.abs(c-ship.c)<=reach;
  }

  function resolveDepthWeapon(side, def, r, c, weapon=depthWeapon(def),lock,origin) {
    if (!def.skills.includes(weapon) || !B.SKILLS[weapon]?.depth) return false;
    if (B.SKILLS[weapon].range!=null || weapon==='aswMortar') {
      // 双方已提交的鱼雷先完成发射，潜艇同轮投放的诱饵也要参与本轮拦截。
      if (S.game.sim?.stage==='fire' && S.orders) {
        (S.orders.asw||=[]).push({side,def,r,c,weapon,lock,origin});
        return false;
      }
      return resolveASW(side,def,r,c,weapon,lock,origin);
    }
    dropDepthCharge(side,r,c);
    return checkDepthCharges(side);
  }

  function placeDepthCharge(r, c, lock, partnerKey) {
    if (!S.depthMode) return false;
    const side = mySide();
    const def = B.fleetDef(S.depthShip);
    const ship = (S.board || []).find(function (s) { return s.key === S.depthShip && !s.ghost; });
    if (!def || !ship) { S.depthMode = false; return true; }
    const weapon=S.depthSkill||depthWeapon(def);
    if (!def.skills.includes(weapon) || !B.SKILLS[weapon]?.depth || !B.inBounds(r,c)) return true;
    if (!depthInRange(ship,def,weapon,r,c)) {
      toast(B.SKILLS[weapon].name+'只能在本舰 '+depthRange(def,weapon)+' 格内使用', true);
      return true;
    }
    const joint=jointOrder(def.key,weapon);
    if ((!joint && actionUsed(side, 'skill')) || isSkillCooling(side,def.key,weapon) || skillLeft(side, def, weapon) <= 0) {
      S.depthMode = false;
      return true;
    }
    if (planning() && (B.SKILLS[weapon].lockOnly || weapon==='asroc')) {
      const target=subAt(otherSide(),r,c);
      if (target && (subVisible(target) || passiveContacts(side).exact.has(target.key))) lock=target.key;
      if (!lock && B.SKILLS[weapon].lockOnly) {
        toast(B.SKILLS[weapon].name+'需要精确定位的潜艇',true);
        return true;
      }
    }
    const origin=['activeSonar','dualSonar'].includes(weapon)?{r:ship.r,c:ship.c,dir:ship.dir}:undefined;
    if (weapon==='dualSonar') {
      const partner=partnerKey?S.board.find(s=>s.key===partnerKey):S.board[B.shipAt(S.board,r,c)];
      if (!partner || partner===ship || partner.ghost || sunkShipKeys(side)[partner.key]) {
        toast('请选择另一艘存活的友舰',true);
        return true;
      }
      partnerKey=partner.key;
      origin.partner={key:partner.key,r:partner.r,c:partner.c,dir:partner.dir};
    }
    if (planning()) return recordOrder({own:true,skill:weapon,attacker:def.key,r,c,lock,partnerKey,
      joint:joint?.attacker,free:!!joint});
    const chargeShot = {
      by: side, r: r, c: c, hit: false, contact: false,
      skill: weapon, action: 'skill', attacker: S.depthShip,
      attackerName: def.name, primary: true, depth: true, at:S.game.turnCount,
    };
    S.game.shots.push(chargeShot);
    S.game.seq = S.game.shots.length;
    S.depthMode = false;
    S.depthShip = '';
    markAction(side, 'skill');
    addLog(def.name + '在 ' + B.coord(r, c) + ' 使用'+B.SKILLS[weapon].name, 'is-system');
    if (side!=='guest' || weapon==='depthCharge') resolveDepthWeapon(side,def,r,c,weapon,lock,origin);
    if (S.game.phase === 'over') return true;
    if (S.mode === 'solo') {
      switchAfterSkill('host', def.key);
    } else if (S.role === 'host') {
      hostAfterAction('host', def.key);
    } else if (S.net) {
      reportLocal( {
        action: 'guestLocal', local: 'depthCharge', by: 'guest', ship: def.key,
        charge: {r,c,weapon,lock,origin}, shots: [chargeShot],
      });
      switchAfterSkill('guest', def.key);
    }
    return true;
  }

  function moveSubTo(r, c) {
    if (!S.subMoveMode) return;
    const preview = subMovePreview(selectedSub());
    if (!preview || !subLegalMoves([],preview)[r+','+c]) {
      toast('请选择高亮的目的地',true);
      return;
    }
    if (planning()) {
      const fast=subHas(preview,'nuclearCruise') && Math.abs(preview.r-r)+Math.abs(preview.c-c)<=2;
      return recordOrder({attacker:preview.key,subMove:true,r,c,dir:preview.dir,fast},true);
    }
    if (S.mode === 'online') {
      const target = radarTargetId();
      if (!target || !S.net) { toast('对手尚未连接', true); return; }
      // 走 pending 机制：回执丢了会自动重发，期间锁定其他操作，避免回合错位
      S.subMoveMode = false;
      S.shipMoveMode = false; S.shipMoveKey = '';
      S.pending = {
        seq: S.game.seq, r: r, c: c, action: 'subMove', skill: 'subMove',
        attacker: preview.key, attackerName: '', base: 0, attempts: 0, timer: 0, subMove: true, subDir: preview.dir,
        branch: '', expose: [], freeAction: false, forward: false, sub: null,
      };
      resendShot();
      armPendingTimer();
      toast('潜艇移动指令已下达，等待对方确认');
      renderBattle();
      return;
    }
    const side = mySide();
    const sub = subByKey(side,preview.key);
    if (!sub || !sub.canMove) { S.subMoveMode = false; S.shipMoveMode = false; S.shipMoveKey = ''; renderBattle(); return; }
    const board = subBoardFor(sub.owner);
    const oldDir = sub.dir;
    sub.dir = preview.dir;
    S.subMoveMode = false;
    S.shipMoveMode = false; S.shipMoveKey = '';
    S.diveMovePending = false;
    S.torpedoMovePending = false;
    const travel = subTravelPath(board, sub, r, c, side);
    recordSubTravel(sub, {...travel,oldDir});
    sub.sonar = subSonarResults(board, sub);
    if (checkDepthCharges(side === 'host' ? 'guest' : 'host')) {
      switchAfterSkill(side, sub.key, false, true);
      return;
    }
    if (travel.collision) {
      sub.exposed = true;
      addLog('潜艇在航路上撞上敌方舰船，被迫停在 ' + B.LETTERS[sub.c] +
        (sub.r + 1) + ' 并暴露位置', 'is-alert');
    } else if (subAdjacentToShip(board, sub, side)) {
      sub.exposed = true;
      addLog('潜艇进入敌舰探测范围，位置暴露但仍可移动', 'is-alert');
    } else {
      addLog('潜艇已移动至 ' + B.LETTERS[c] + (r + 1) + '，艇艏视野已更新', 'is-system');
    }
    switchAfterSkill(side, sub.key, false, true);
  }

  function columbiaMoves(ship) {
    const out = {};
    if (!ship) return out;
    const occupied = new Set();
    movementBoard(S.board,ship).forEach(function (s) {
      if (s.key===ship.key || s.ghost) return;
      B.cellsOfShip(s).forEach(function (p) { occupied.add(p[0] + ',' + p[1]); });
    });
    enemySubCellsOn(S.board).forEach(function (p) { occupied.add(p[0] + ',' + p[1]); });
    for (let r = ship.r - 4; r <= ship.r + 4; r++) {
      for (let c = ship.c - 4; c <= ship.c + 4; c++) {
        if (Math.abs(r - ship.r) + Math.abs(c - ship.c) > 4) continue;
        if (r === ship.r && c === ship.c) continue;
        const test = Object.assign({}, ship, { r: r, c: c });
        const ok = B.cellsOfShip(test).every(function (p) {
          return B.inBounds(p[0], p[1]) && !occupied.has(p[0] + ',' + p[1]);
        });
        if (ok) out[r + ',' + c] = true;
      }
    }
    return out;
  }

  function raiderMoves(raider) {
    const out = {};
    if (!raider) return out;
    for (let r = raider.r - 4; r <= raider.r + 4; r++) {
      for (let c = raider.c - 4; c <= raider.c + 4; c++) {
        if (Math.abs(r - raider.r) + Math.abs(c - raider.c) > 4) continue;
        if (r === raider.r && c === raider.c) continue;
        const ok = B.cellsOfShip({ key: raider.key, r: r, c: c, dir: raider.dir || 'v' })
          .every(function (p) { return B.inBounds(p[0], p[1]); });
        if (ok) out[r + ',' + c] = true;
      }
    }
    return out;
  }

  /* ---------------- 水面突入舰 ---------------- */
  // 突入舰在对方海域。只用本方当前舰位判定目视，不把移动预览或上轮接触当作视野。
  function visibleSurfaceRaids(owner) {
    const g=S.game;
    const raids=[g.raiders?.[owner],g.nightRaid?.[owner],g.battleships?.[owner]?.boarding?.raid].filter(s=>s && !s.expired);
    if (!raids.length || owner===mySide() || g.phase==='over') return raids;
    return raids.filter(raid=>raidInSight(owner,raid));
  }

  function raidInSight(owner,raid) {
    const defender=owner==='host'?'guest':'host',board=boardOfSide(defender);
    if (!raid || !board || raid.expired) return false;
    const sunk=subSunkSet(board,owner),lost=sunkShipKeys(defender),cells=B.cellsOfShip(raid);
    return board.some(s=>!s.ghost && !s.fixed && !sunk.has(s.key) && !lost[s.key] &&
      B.fleetDef(s.key)?.category!=='submarine' && hullGap(B.cellsOfShip(s),cells)<=6);
  }

  function raiderAtCell(defSide, r, c) {
    const raid = S.game.raiders && S.game.raiders[defSide];
    if (!raid || raid.expired) return null;
    const cells = B.cellsOfShip({ key: raid.key, r: raid.r, c: raid.c, dir: raid.dir || 'v' });
    return cells.some(function (p) { return p[0] === r && p[1] === c; }) ? raid : null;
  }

  function rollWeaponDamage(sk) {
    if (sk?.rollDamage) return sk.rollDamage();
    const min = Number(sk && sk.damageMin);
    const max = Number(sk && sk.damageMax);
    if (!Number.isFinite(min) || !Number.isFinite(max)) return 1;
    return Math.max(0, min + Math.floor(Math.random() * (max - min + 1)));
  }

  function resolveRaiderShot(defSide, r, c, skillKey, attacker) {
    const raid = raiderAtCell(defSide, r, c);
    if (!raid) return null;
    const dmg = Math.max(0, rollWeaponDamage(B.SKILLS[skillKey]) + honorDamage(defSide==='host'?'guest':'host',attacker) +
      B.anchorageBonus(attacker, raid, S.game.turnCount, S.game.sim) + B.carrierLegendBonus(attacker, skillKey) + B.pearlHarborModifier(S.game, S.game.turn, skillKey));
    const before = Math.max(0, Number(raid.hp) || 0);
    const after = Math.max(0, before - dmg);
    raid.hp = after;
    if (after <= 0 && !raid.dying) {
      raid.dying = true;
      raid.until = afterAttackRounds(2);
      addLog('哥伦比亚号突入舰血量见底，仍能支撑 2 个友方回合', 'is-alert');
    }
    return {
      hit: true, contact: true, sunk: false, ship: raid.key,
      shipName: 'DD-661 哥伦比亚号', cells: null, allSunk: false,
      damage: Math.max(0, (Number(raid.maxHp) || 5) - after),
      hp: after, maxHp: Number(raid.maxHp) || 5, dmg: dmg,
      skill: skillKey, scan: null, radar: null,
    };
  }

  /* 濒死突入舰存活 2 个友方回合后沉没。 */
  function checkRaiderGrace() {
    if (!S.game || !S.game.raiders) return;
    if (S.mode !== 'solo' && !(S.mode === 'online' && S.role === 'host')) return;
    let changed = false;
    ['host', 'guest'].forEach(function (side) {
      const raid = S.game.raiders[side];
      if (!raid || !raid.dying || raid.expired) return;
      if ((Number(S.game.turnCount) || 0) < Number(raid.until)) return;
      const cells = B.cellsOfShip({ key: raid.key, r: raid.r, c: raid.c, dir: raid.dir || 'v' });
      raid.expired = true;
      S.game.shots.push({
        by: side === 'host' ? 'guest' : 'host', r: raid.r, c: raid.c, at:S.game.turnCount,
        hit: true, contact: true, sunk: true, ship: raid.key,
        shipName: 'DD-661 哥伦比亚号', cells: cells, allSunk: false,
        damage: Number(raid.maxHp) || 5, hp: 0, maxHp: Number(raid.maxHp) || 5,
        dmg: 0, skill: '', action: 'skill', attacker: '', attackerName: '',
        base: 1, primary: true, actionId: 'raider-sunk-' + Date.now(),
      });
      S.game.seq = S.game.shots.length;
      addLog('哥伦比亚号突入舰撑过 2 个友方回合后沉没', 'is-sunk');
      changed = true;
    });
    if (changed && S.role === 'host' && S.net) {
      S.game.ts = Date.now();
      publishBattleState(S.game);
    }
    // 列克星敦之火：燃烧层在该舰所有者回合开始各跳 1 伤，2 个回合后清除。
    if (!S.game.burns) S.game.burns = { host: [], guest: [] };
    let burnChanged = false;
    ['host', 'guest'].forEach(function (side) {
      if (!S.game.sim && S.game.turn !== side) return;
      const list = S.game.burns[side] || [];
      const tc = Number(S.game.turnCount) || 0;
      list.forEach(function (b) {
        if (!b || b.tickedAt === tc) return;
        b.tickedAt = tc;
        if (tc >= Number(b.until) || sunkShipKeys(side)[b.ship]) { b.done = true; return; }
        // 约翰斯顿号死战期间不会沉没：燃烧伤害同样被吸收，不扣血。
        const guardNow = S.game.guard && S.game.guard[side];
        if (guardNow && guardNow.ship === b.ship && Number(guardNow.until) > tc) return;
        // 燃烧伤害必须落在该舰的真实格子上，否则 damageByShip 按格子归属会统计不到。
        const burnBoard = side === 'host' ? S.board : S.aiBoard;
        const burningShip = (burnBoard || []).find(function (s) { return s.key === b.ship; });
        const burnCells = burningShip ? B.cellsOfShip(burningShip) : [];
        const lastHit = damageShotsAgainst(side, b.ship).at(-1);
        const burnAt = burnCells[0] || (lastHit ? [lastHit.r,lastHit.c] : [0, 0]);
        const burnDef = B.fleetDef(b.ship);
        const burnMax = b.ship==='takao' && S.game.battleships?.[side]?.floatingAA ? 3 :
          burnDef ? Math.max(1, Number(burnDef.hp) || 1) : 1;
        // 房主没有客机棋盘，双方都按舰船标识累计实际伤害。
        const burnPrior = damageShotsAgainst(side, b.ship).reduce((n,s) => n + Number(s.dmg), 0);
        const burnDamage = b.ship==='phoenix' && !isSkillDisabled(side,b.ship,'pearlSurvivor') ? 0 : B.applyArmoredHangar(burnDef, 1);
        const burnSink = burnPrior + burnDamage >= burnMax;
        const burnShot = { by: side === 'host' ? 'guest' : 'host', r: burnAt[0], c: burnAt[1], hit: true, contact: true, ship: b.ship, shipName: burnDef ? burnDef.name : '', cells: burnSink ? burnCells : null, allSunk: false, damage: burnPrior + burnDamage, hp: Math.max(0, burnMax - burnPrior - burnDamage), maxHp: burnMax, dmg: burnDamage, sunk: burnSink, skill: 'burn', scan: null, radar: null, action: 'skill', attacker: '', attackerName: '列克星敦之火', base: 1, primary: true, actionId: 'burn-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6) };
        if (burnDamage > 0 && b.ship === 'illustrious' && S.game.carrierUses &&
            S.game.carrierUses[side].unsinkable && !S.game.shots.some(s => s.by !== side && s.shieldUsed)) {
          burnShot.shieldUsed = true;
        }
        burnShot.at = tc;
        S.game.shots.push(burnShot);
        B.applySurvival({...S.game, turn:burnShot.by}, [burnShot]);
        logShot(burnShot);
        burnChanged = true;
      });
      S.game.burns[side] = list.filter(function (b) { return b && !b.done; });
    });
    if (burnChanged) {
      S.game.seq = S.game.shots.length;
      if (S.role === 'host' && S.net) { S.game.ts = Date.now(); publishBattleState(S.game); }
    }
  }

  /* 大鹰号·侦察机补充 / 冲鹰号·首沉之誓：被击沉时触发。 */
  function triggerSinkPassives(defSide, shipKey) {
    if (underTruce(defSide,shipKey)) return;
    const def = B.fleetDef(shipKey);
    if (!def) return;
    const skills = def.skills || [];
    const hasScout = skills.indexOf('scoutRefill') >= 0;
    const hasBlood = skills.indexOf('firstBlood') >= 0;
    if (!hasScout && !hasBlood) return;
    if (!S.game.sinkPassives) S.game.sinkPassives = { host: {}, guest: {} };
    if (!S.game.sinkPassives[defSide]) S.game.sinkPassives[defSide] = {};
    if (S.game.sinkPassives[defSide][shipKey]) return;
    S.game.sinkPassives[defSide][shipKey] = true;
    const board = defSide === 'host' ? S.board : S.aiBoard;
    const fleet = defSide === 'host' ? S.fleet : S.enemyFleet;
    const attacker = defSide === 'host' ? 'guest' : 'host';
    const shots = (S.game.shots || []).filter(function (s) { return s.by === attacker; });
    const sunk = (board && board.length) ? B.sunkKeys(board, shots) : new Set();
    if (S.game.sim) for (const key of Object.keys(sunkShipKeys(defSide))) sunk.add(key);
    const alive = (fleet || []).filter(function (d) {
      return d && d.key !== shipKey && !sunk.has(d.key);
    });
    if (hasScout) {
      const scouts = alive.filter(function (d) {
        return (d.skills || []).some(function (k) { return /^airScout/.test(k); });
      });
      if (scouts.length) {
        const pick = scouts[Math.floor(Math.random() * scouts.length)];
        if (!S.game.scoutBonus) S.game.scoutBonus = { host: {}, guest: {} };
        S.game.scoutBonus[defSide][pick.key] = (Number(S.game.scoutBonus[defSide][pick.key]) || 0) + 2;
        addLog(def.name + ' 被击沉：侦察机补充，' + pick.name + ' 侦察次数 +2', 'is-system');
      } else {
        addLog(def.name + ' 被击沉：没有可补充的侦察机，技能作废', 'is-system');
      }
    }
    if (hasBlood) {
      if (!S.game.attackBonus) S.game.attackBonus = { host: {}, guest: {} };
      alive.forEach(function (d) { S.game.attackBonus[defSide][d.key] = 1; });
      addLog(def.name + ' 被击沉：首沉之誓，所有存活友舰各自下一次攻击 +1', 'is-system');
    }
  }

  /* 瑞鹤号·幸运之舰：下一次敌方点杀伤必定落空。 */
  function useLuckyShip(shipKey) {
    const me = mySide();
    const def = B.fleetDef(shipKey);
    if (!def || (def.skills || []).indexOf('luckyShip') < 0) return;
    if (!S.game || S.game.phase !== 'battle' || S.game.turn !== me) return;
    if (actionUsed(me, 'skill') || isSkillCooling(me, def.key, 'luckyShip') || skillLeft(me, def, 'luckyShip') <= 0) return;
    if (!S.game.luckyShip) S.game.luckyShip = { host: 0, guest: 0 };
    if (!S.game.luckyUses) S.game.luckyUses = { host: 0, guest: 0 };
    S.game.luckyShip[me] = (Number(S.game.luckyShip[me]) || 0) + 1;
    S.game.luckyUses[me] = (Number(S.game.luckyUses[me]) || 0) + 1;
    S.activeShip = def.key;
    S.armedSkill = null; S.armedSkillId = ''; S.skillBranch = '';
    markAction(me, 'skill');
    addCooldown(me, def.key, 'luckyShip');
    addLog('瑞鹤号发动幸运之舰：下一次敌方点杀伤攻击将落入空海域', 'is-system');
    if (S.mode === 'solo') { switchAfterSkill('host'); return; }
    if (S.role === 'host') { hostAfterAction('host'); return; }
    if (S.net) {
      S.net.publishShot(targetId(), { action: 'guestLocal', local: 'luckyShip', by: 'guest', ship: def.key });
      switchAfterSkill('guest');
    }
  }

  /* 瑞鹤号·最后之鹤：下个友方回合瑞鹤号自己首次行动不消耗行动机会。 */
  function useLastCrane(shipKey) {
    const me = mySide();
    const def = B.fleetDef(shipKey);
    if (!def || (def.skills || []).indexOf('lastCrane') < 0) return;
    if (!S.game || S.game.phase !== 'battle' || S.game.turn !== me) return;
    if (actionUsed(me, 'skill') || isSkillCooling(me, def.key, 'lastCrane') || skillLeft(me, def, 'lastCrane') <= 0) return;
    const others = myAliveShips().filter(function (d) { return d.key !== def.key && d.category !== 'submarine'; });
    if (!others.length) {
      toast('没有其他存活友军，最后之鹤不消耗使用次数', true);
      return;
    }
    if (!S.game.lastCrane) S.game.lastCrane = { host: null, guest: null };
    if (!S.game.lastCraneUses) S.game.lastCraneUses = { host: 0, guest: 0 };
    S.game.lastCrane[me] = { ship: def.key, ready: (Number(S.game.turnCount) || 0) + 2 };
    S.game.lastCraneUses[me] = (Number(S.game.lastCraneUses[me]) || 0) + 1;
    S.activeShip = def.key;
    S.armedSkill = null; S.armedSkillId = ''; S.skillBranch = '';
    markAction(me, 'skill');
    addCooldown(me, def.key, 'lastCrane');
    addLog('瑞鹤号发动最后之鹤：下个友方回合首次行动不消耗行动机会', 'is-system');
    if (S.mode === 'solo') { switchAfterSkill('host'); return; }
    if (S.role === 'host') { hostAfterAction('host'); return; }
    if (S.net) {
      S.net.publishShot(targetId(), { action: 'guestLocal', local: 'lastCrane', by: 'guest', ship: def.key });
      switchAfterSkill('guest');
    }
  }

  function copyCarrierUses(g) {
    const result = {};
    for (const side of ['host', 'guest']) {
      const u = g && g.carrierUses && g.carrierUses[side] || {};
      result[side] = { unsinkable: u.unsinkable ? 1 : 0, fullRepair: Math.max(0, Number(u.fullRepair) || 0) };
    }
    return result;
  }

  function carrierState(game, side, key) {
    const states = game.airOps || (game.airOps = {});
    const id = side + '/' + key;
    return states[id] || (states[id] = {});
  }

  function copyAirOps(game) {
    return Object.fromEntries(Object.entries(game?.airOps || {}).map(([id, value]) => [id, {...value}]));
  }

  function craneReady(side,key) {
    const lc = S.game.lastCrane?.[side];
    return !!(S.game.sim && key === 'zuikaku' && lc?.ship === key && !lc.used && S.game.turnCount >= lc.ready);
  }

  function freeHonorSkill(side,key,skill) {
    if (key==='desmoines' && skill==='fireFirst') return true;
    return (key === 'illustrious' && skill === 'taranto' && B.tarantoReady(S.game,side)) ||
      (key === 'maryland' && skill === 'coloradoGun' && !!S.game.fightMary?.[side]) ||
      (craneReady(side,key) && !(side === mySide() && planning() && roundPlan().attacks.some(a => a.crane)));
  }

  function freeDeckScout(side, key, skill) {
    if (skill !== 'airScoutJet' || !B.fleetDef(key)?.skills.includes('deckScheduling') || refitLocked(side)) return false;
    return (S.game.airOps?.[side + '/' + key]?.scheduled || 0) < 2;
  }

  // 对战的持续侦察、休闲的一次性侦察和全灭都在判定完防空后结算一次。
  function settleDeckScout(side, key, skill, survived) {
    const free = freeDeckScout(side,key,skill);
    if (free) {
      const air = carrierState(S.game,side,key);
      air.scheduled = (air.scheduled || 0) + 1;
    } else if (!craneReady(side,key)) markAction(side,'skill');
    if (survived && skill === 'airScoutJet' && B.fleetDef(key)?.skills.includes('angledDeck')) {
      const cds = ensureSkillCooldowns()[side];
      for (const attack of ['essexJetBomb','airRockets']) {
        const id = skillCooldownKey(key,attack);
        if (cds[id] > S.game.turnCount) cds[id] -= 2;
      }
    }
    if (free) markShipActed(side,key);
    else markShipActedAfterSkill(side,key);
  }

  function reserveCatapultPlanes(side) {
    const game = S.game;
    if (game.turn !== side || game.phase !== 'battle' || game.stun?.[side]) return;
    const fleet = side === mySide() ? S.fleet : S.enemyFleet;
    const sunk = sunkShipKeys(side);
    for (const def of fleet || []) {
      if (!def.skills?.includes('steamCatapults') || sunk[def.key] || shipStunned(side,def.key) ||
          isSkillDisabled(side,def.key,def.skill) || isSkillCooling(side,def.key,def.skill)) continue;
      const air = carrierState(game,side,def.key);
      if (air.bombedAt === game.turnCount || air.storedAt === game.turnCount) continue;
      air.storedAt = game.turnCount;
      air.readyPlanes = Math.min(2,(air.readyPlanes || 0) + 1);
    }
  }

  function splitPoint(branch) {
    return /^split:\d+,\d+$/.test(branch || '') ? branch.slice(6).split(',').map(Number) : null;
  }

  function fireFirstReady(side) {
    return !!S.game?.battleships?.[side]?.fireReady ||
      (side===mySide() && planning() && roundPlan().attacks.some(a=>a.skill==='fireFirst'));
  }

  function canSplitStrike(skill, air) {
    return skill === 'stLouisGun' || (skill === 'essexBomb' && air.split) || (skill === 'forrestalBomb' && air.readyPlanes > 0);
  }

  // 只用射手手头的情报判断两个已知目标，不能借第二次选点探测敌舰是否移动。
  function validSplitAim(side,def,point,other) {
    if (def.key==='desmoines') {
      const valid=([r,c])=>B.inBounds(r,c) && !guardBlocksTarget(otherSide(),r,c) &&
        gunDepthOk(side,c,gunRangeOf(def.key,def.skill,gunForwardDeployed(side,def.key),side,flagRangeMark(side,def.key,r,c)));
      if (valid(point) && (!other || valid(other))) return true;
      toast('火力至上需要选择射程内的两个格子',true);
      return false;
    }
    const [r,c] = point;
    const range = gunRangeOf(def.key,def.skill,gunForwardDeployed(side,def.key),side,flagRangeMark(side,def.key,r,c));
    const prior = S.game.shots.filter(s => s.by === side);
    if (!B.inBounds(r,c) || !gunDepthOk(side,c,range)) {
      toast('分区压制的两处目标都必须在主炮射程内',true);
      return false;
    }
    if (!isDiscoveredTargetCell(prior,r,c,side) || guardBlocksTarget(otherSide(),r,c)) {
      toast('分区压制需要选择可攻击的已发现目标',true);
      return false;
    }
    if (!other) return true;
    const knownShip = ([y,x]) => {
      const spotted = liveScoutSpotted(side).find(s => s.cells.some(([a,b]) => y === a && x === b));
      return spotted?.ship || autoRadarCell(side,y,x)?.ship ||
        prior.slice().reverse().find(s => !shotMarkExpired(s) && s.ship && !s.selfFire &&
          ((s.r === y && s.c === x) || s.cells?.some(([a,b]) => a === y && b === x)))?.ship;
    };
    const first = knownShip(point);
    if ((r === other[0] && c === other[1]) || (first && first === knownShip(other))) {
      toast('请为第二组炮弹另选一艘已发现的敌舰',true);
      return false;
    }
    return validSplitAim(side,def,other);
  }

  function recordMultiScout(game, side, attacker, contacts) {
    if (!B.fleetDef(attacker)?.skills.includes('splitStrike')) return;
    const seen = new Set(contacts.map(x => x.ship).filter(Boolean));
    if (seen.size >= 2) carrierState(game, side, attacker).split = true;
  }

  function finishSortie(game, side, shots) {
    const first = shots[0];
    if (!first?.attacker) return;
    if (first.scout) {
      recordMultiScout(game, side, first.attacker, shots);
      return;
    }
    const sk = B.SKILLS[first.skill];
    if (!sk?.carrierBomb && !sk?.rockets && !sk?.torpedoBomber && !sk?.kamikaze) return;
    const state = carrierState(game, side, first.attacker);
    state.escort = false;
    if (first.skill === 'sableBomb') state.reserve = !!first.savedPlane;
    if (first.skill === 'essexBomb') state.split = false;
    if (first.skill === 'forrestalBomb') {
      state.readyPlanes = 0;
      state.bombedAt = game.turnCount;
    }
    if (first.surprise) state.surprise = true;
    if (first.skill === 'arkroyalTorpedoBomber') {
      for (const shot of shots) shot.at = game.turnCount;
    }
  }

  function firstPlaneProtected(side, attacker, skill, prior) {
    if (carrierState(S.game,side,attacker).escort) return true;
    if (!B.fleetDef(attacker)?.skills.includes('mixedWing')) return false;
    const last = prior.findLast(s => s.attacker === attacker &&
      (s.skill === 'shokakuBomb' || s.skill === 'shokakuTorpedoBomber'));
    return !!last && last.skill !== skill && (skill === 'shokakuBomb' || skill === 'shokakuTorpedoBomber');
  }

  function patrolBearing(ship, sub) {
    if (!ship || !sub) return '巡逻范围内未发现潜艇';
    let distance = Infinity, direction = '';
    for (const [r,c] of B.cellsOfShip(ship)) for (const [y,x] of subShapeCells(sub)) {
      const d = Math.max(Math.abs(y-r), Math.abs(x-c));
      if (d >= distance) continue;
      distance = d;
      direction = (y === r ? '' : y < r ? '上' : '下') + (x === c ? '' : x < c ? '左' : '右');
    }
    return distance > 3 ? '巡逻范围内未发现潜艇' : '潜艇信号位于友舰' + (direction || '正下') + '方';
  }

  function useDamageRepair(side, key) {
    const g = S.game;
    const def = B.fleetDef(key);
    const own = side === mySide();
    const fleet = own ? S.fleet : S.enemyFleet;
    if (!def?.skills.includes('damageRepair') || !fleet?.some(d => d.key === key) ||
        g.phase !== 'battle' || g.turn !== side || g.stun?.[side] || actedShips(side)[key] ||
        (own && (S.pending || S.actionPending)) || shipStunned(side,key) || sunkShipKeys(side)[key] ||
        isSkillDisabled(side,key,'damageRepair') || isSkillCooling(side,key,'damageRepair') ||
        skillLeft(side,def,'damageRepair') <= 0) return false;
    const damage = damageShotsAgainst(side,key).reduce((n,s) => n + Number(s.dmg),0);
    if (damage <= 0 || damage >= def.hp) return false;
    repairShipDamage(side,key,1);
    recordScoutUse(g,side,key,'damageRepair');
    addCooldown(side,key,'damageRepair');
    markShipActed(side,key);
    if (own) {
      S.armedSkill = null; S.armedSkillId = ''; S.skillBranch = '';
    }
    addLog((own ? '我方' : '敌方') + def.name + '发动损管抢修，恢复 1 点耐久', 'is-system');
    g.ts = Date.now();
    if (S.mode === 'online' && S.role === 'host') {
      saveHostGame();
      if (S.net) publishBattleState(g);
    } else if (S.mode === 'online' && S.net) {
      S.net.publishShot(targetId(), {action:'guestLocal',local:'damageRepair',by:side,ship:key,turnCount:g.turnCount});
    }
    renderBattle();
    return true;
  }

  function registerCarrierSupport(side, key, skill, target) {
    const g = S.game;
    const def = B.fleetDef(key);
    if (!def || !def.skills.includes(skill) || !['unsinkable', 'fullRepair','deckRepair','escortFlight','aswPatrol'].includes(skill) ||
        g.phase !== 'battle' || g.turn !== side || actionUsed(side, 'skill') || actedShips(side)[key] ||
        isSkillCooling(side, key, skill) || isSkillDisabled(side, key, skill) || shipStunned(side, key) ||
        skillLeft(side, def, skill) <= 0) return false;
    const damage = damageShotsAgainst(side, key).reduce((n, s) => n + Number(s.dmg), 0);
    if (damage >= def.hp) return false;
    if (skill === 'deckRepair') {
      if (!damage) return false;
      repairShipDamage(side, key, 1);
    }
    if (skill === 'escortFlight' || skill === 'aswPatrol') {
      const ally = (side === mySide() ? S.fleet : S.enemyFleet).find(s => s.key === target);
      if (!ally || target === key || sunkShipKeys(side)[target]) return false;
      if (skill === 'escortFlight') {
        const state = carrierState(g,side,target);
        if (ally.category !== 'carrier' || state.escort) return false;
        state.escort = true;
      }
    }
    if (skill === 'fullRepair') {
      if (!damage) {
        if (side === mySide()) toast('可畏号血量已满，无需修复', true);
        return false;
      }
      repairShipDamage(side, key, damage);
    }
    if (!g.carrierUses) g.carrierUses = copyCarrierUses(g);
    if (skill === 'unsinkable' || skill === 'fullRepair') g.carrierUses[side][skill]++;
    addCooldown(side, key, skill);
    return true;
  }

  function useCarrierSupport(key, skill, target) {
    const side = mySide();
    if (S.pending || S.actionPending || !registerCarrierSupport(side, key, skill, target)) return;
    S.activeShip = key;
    S.armedSkill = null; S.armedSkillId = ''; S.skillBranch = '';
    markAction(side, 'skill');
    if (skill === 'aswPatrol') {
      const ship = S.board.find(s => s.key === target);
      const report = subList(otherSide()).map(sub => patrolBearing(ship,sub)).filter(s => s.startsWith('潜艇信号')).join('，') || '巡逻范围内未发现潜艇';
      addLog(report, 'is-you'); toast(report);
    } else if (skill === 'escortFlight') addLog('已为' + B.fleetDef(target).name + '的下一波空袭派出护航机', 'is-you');
    else if (skill === 'deckRepair') addLog('甲板抢修完成，恢复 1 点耐久', 'is-you');
    else addLog(skill === 'unsinkable' ? '光辉号发动不沉之舰，下次受伤至多损失 1 点血量' : '可畏号发动完全修复，血量已回满', 'is-system');
    if (S.mode === 'online' && S.role === 'host') return hostAfterAction(side, key);
    if (S.mode === 'online' && S.net) {
      S.net.publishShot(targetId(), { action: 'guestLocal', local: skill, by: side, ship: key, target, turnCount:S.game.turnCount });
    }
    switchAfterSkill(side, key);
  }

  function registerSurvival(side, key) {
    const g = S.game;
    const def = B.fleetDef(key);
    if (!def || !def.skills.includes('survival') || g.phase !== 'battle' || g.turn !== side ||
        actionUsed(side, 'skill') || isSkillCooling(side, key, 'survival') ||
        skillLeft(side, def, 'survival') <= 0) return false;
    if (!g.survival) g.survival = {};
    const old = g.survival[side];
    g.survival[side] = { used: (old ? old.used : 0) + 1, castAt: Number(g.turnCount) || 0 };
    addCooldown(side, key, 'survival');
    return true;
  }

  function useSurvival(key) {
    const me = mySide();
    if (S.pending || S.actionPending || !registerSurvival(me, key)) return;
    S.activeShip = key;
    S.armedSkill = null; S.armedSkillId = ''; S.skillBranch = '';
    markAction(me, 'skill');
    addLog('龙凤号发动幸存，接下来 3 个敌方回合内可免除致命伤害及同回合全部伤害', 'is-system');
    if (S.mode === 'online' && S.role === 'host') return hostAfterAction(me, key);
    if (S.mode === 'online' && S.net) {
      S.net.publishShot(targetId(), { action: 'guestLocal', local: 'survival', by: me, ship: key });
    }
    switchAfterSkill(me, key);
  }

  function copySurvival(g) {
    const copy = {};
    ['host', 'guest'].forEach(function (side) {
      const state = g && g.survival && g.survival[side];
      if (state) copy[side] = { used: Number(state.used) || 0, castAt: Number(state.castAt) || 0,
        triggeredAt: state.triggeredAt == null ? -1 : Number(state.triggeredAt) };
    });
    return copy;
  }

  /* 祥凤号·猛虎末路：1 次；友方日本单位伤害 +2（2 个自己的回合，不含当回合），自身受伤 +2（2 个敌方回合）。 */
  function useTigerEnd(shipKey) {
    const me = mySide();
    const def = B.fleetDef(shipKey);
    if (!def || (def.skills || []).indexOf('tigerEnd') < 0) return;
    if (!S.game || S.game.phase !== 'battle' || S.game.turn !== me) return;
    if (S.pending || S.actionPending || actionUsed(me, 'skill')) return;
    if (isSkillCooling(me, def.key, 'tigerEnd') || skillLeft(me, def, 'tigerEnd') <= 0) return;
    if (!S.game.tiger) S.game.tiger = { host: null, guest: null };
    if (!S.game.tigerUses) S.game.tigerUses = { host: 0, guest: 0 };
    S.game.tiger[me] = { ship: def.key, castAt: Number(S.game.turnCount) || 0 };
    S.game.tigerUses[me] = (Number(S.game.tigerUses[me]) || 0) + 1;
    S.activeShip = def.key;
    S.armedSkill = null; S.armedSkillId = ''; S.skillBranch = '';
    markAction(me, 'skill');
    addCooldown(me, def.key, 'tigerEnd');
    addLog('祥凤号·猛虎末路：友方日本单位伤害 +2，持续 2 个自己的回合；本舰受伤 +2，持续 2 个敌方回合', 'is-system');
    if (S.mode === 'solo') { switchAfterSkill('host'); return; }
    if (S.role === 'host') { hostAfterAction('host'); return; }
    if (S.net) {
      S.net.publishShot(targetId(), { action: 'guestLocal', local: 'tigerEnd', by: 'guest', ship: def.key, castAt: S.game.tiger[me].castAt });
      switchAfterSkill('guest');
    }
  }

  /* 瑞凤号·诱饵：主动暴露自身位置。 */
  function useDecoy(shipKey) {
    const me = mySide();
    const def = B.fleetDef(shipKey);
    if (!def || (def.skills || []).indexOf('decoy') < 0) return;
    if (!S.game || S.game.phase !== 'battle' || S.game.turn !== me) return;
    if (S.pending || S.actionPending || actionUsed(me, 'skill')) return;
    if (isSkillCooling(me, def.key, 'decoy') || skillLeft(me, def, 'decoy') <= 0) return;
    const ship = (S.board || []).find(function (s) { return s.key === def.key && !s.ghost; });
    if (!ship) return;
    if (!S.game.decoyUses) S.game.decoyUses = { host: 0, guest: 0 };
    S.game.decoyUses[me] = (Number(S.game.decoyUses[me]) || 0) + 1;
    const cells = B.cellsOfShip(ship);
    exposeShip(me, def.key, cells);
    S.activeShip = def.key;
    S.armedSkill = null; S.armedSkillId = ''; S.skillBranch = '';
    markAction(me, 'skill');
    addCooldown(me, def.key, 'decoy');
    addLog('瑞凤号·诱饵：主动暴露自身位置', 'is-system');
    if (S.mode === 'solo') { switchAfterSkill('host'); return; }
    if (S.role === 'host') { hostAfterAction('host'); return; }
    if (S.net) {
      S.net.publishShot(targetId(), { action: 'guestLocal', local: 'decoy', by: 'guest', ship: def.key, cells: cells });
      switchAfterSkill('guest');
    }
  }

  function enterColumbiaMove() {
    S.columbiaPreviewDir='';
    if (B.rudderLocked(S.game, mySide(), 'columbia')) { toast('命中舵机，本回合无法移动', true); return; }
    if (!S.game || S.game.phase !== 'battle' || S.game.turn !== mySide()) return;
    if (!S.game.columbiaActive || !S.game.columbiaActive[mySide()]) return;
    if (shipStunned(mySide(), 'columbia')) { toast('哥伦比亚号被压制，本回合无法使用技能', true); return; }
    if (S.columbiaMoveMode) {
      S.columbiaMoveMode = false;
      S.columbiaRaiderMode = false;
      renderBattle();
      toast('已取消哥伦比亚号移动');
      return;
    }
    const raider = S.game.raiders && S.game.raiders[mySide()];
    if (raider && !raider.expired) {
      if (actionUsed(mySide(), 'skill')) {
        toast('本回合已经使用过技能', true);
        return;
      }
      S.columbiaMoveMode = true;
      S.columbiaRaiderMode = true;
      S.subMoveMode = false;
      S.shipMoveMode = false; S.shipMoveKey = '';
      S.activeShip = raider.key;
      S.armedSkill = null;
      S.armedSkillId = '';
      S.skillBranch = '';
      toast('点击敌方海域，移动哥伦比亚号（最远 4 格）');
      renderBattle();
      return;
    }
    const ship = (S.board || []).find(function (s) { return s.key === 'columbia' && !s.ghost; });
    if (!ship) return;
    if (actionUsed(mySide(), 'skill')) {
      toast('本回合已经使用过技能', true);
      return;
    }
    S.columbiaMoveMode = true;
    S.activeShip = 'columbia';
    S.armedSkill = null;
    S.armedSkillId = '';
    S.skillBranch = '';
    toast('点击己方海域，移动哥伦比亚号（最远 4 格，R 旋转）');
    renderBattle();
  }

  function columbiaPreview(ship,dir) {
    const facing=dir || (planning() && S.columbiaPreviewDir);
    return facing ? {...ship,dir:facing} : ship;
  }

  function moveColumbiaRaider(r, c, dir) {
    if (B.rudderLocked(S.game, mySide(), 'columbia')) { toast('命中舵机，本回合无法移动', true); return; }
    if (!S.columbiaMoveMode || !S.columbiaRaiderMode) return;
    const side = mySide();
    const raider = S.game.raiders && S.game.raiders[side];
    if (!raider || raider.expired) {
      S.columbiaMoveMode = false;
      S.columbiaRaiderMode = false;
      return;
    }
    const preview=columbiaPreview(raider,dir);
    if (!raiderMoves(preview)[r + ',' + c]) {
      toast('哥伦比亚号只能移动到 4 格内可容纳舰体的位置', true);
      return;
    }
    if (planning()) return recordOrder({columbia:true,raider:true,attacker:'columbia',r,c,dir:preview.dir},true);
    raider.dir=preview.dir;
    raider.r = r;
    raider.c = c;
    raider.lastMovedAt = S.game.turnCount;
    S.columbiaMoveMode = false;
    S.columbiaRaiderMode = false;
    markAction(side, 'skill');
    addLog('哥伦比亚号移动到 ' + B.coord(r, c), 'is-system');
    if (S.mode === 'solo') {
      switchAfterSkill('host');
      return;
    }
    if (S.role === 'host') {
      switchAfterSkill('host');
      return;
    }
    if (S.net) {
      reportLocal({
        action: 'guestLocal', local: 'columbiaMove', by: 'guest', r: r, c: c, dir:raider.dir,
      });
    }
    switchAfterSkill('guest');
  }

  function moveColumbiaTo(r, c, dir) {
    if (B.rudderLocked(S.game, mySide(), 'columbia')) { toast('命中舵机，本回合无法移动', true); return; }
    if (!S.columbiaMoveMode) return;
    const ship = (S.board || []).find(function (s) { return s.key === 'columbia' && !s.ghost; });
    if (!ship) { S.columbiaMoveMode = false; return; }
    const preview=columbiaPreview(ship,dir);
    if (!columbiaMoves(preview)[r + ',' + c]) {
      toast('哥伦比亚号只能移动到 4 格内可容纳舰体的位置', true);
      return;
    }
    if (planning()) return recordOrder({columbia:true,attacker:'columbia',r,c,dir:preview.dir},true);
    ship.dir=preview.dir;
    ship.r = r;
    ship.c = c;
    recordShipMove(ship);
    S.columbiaMoveMode = false;
    markAction(mySide(), 'skill');
    addLog('哥伦比亚号移动到 ' + B.coord(r, c), 'is-system');
    if (S.mode === 'solo') switchAfterSkill('host');
    else hostAfterAction('host');
  }

  function rotateColumbia() {
    if (B.rudderLocked(S.game, mySide(), 'columbia')) { toast('命中舵机，本回合无法移动', true); return; }
    if (S.screen !== 'battle' || !S.game || S.game.phase !== 'battle') return;
    if (!S.game.columbiaActive || !S.game.columbiaActive[mySide()]) return;
    // 冲锋后的突入舰也能旋转：直接改突入舰方向并同步。
    const raid = S.game.raiders && S.game.raiders[mySide()];
    if (planning() && S.columbiaMoveMode) {
      const hull=S.columbiaRaiderMode?raid:S.board.find(s=>s.key==='columbia');
      if (!hull) return;
      const dirs=['h','v','l','u'];
      S.columbiaPreviewDir=dirs[(dirs.indexOf(columbiaPreview(hull).dir)+1)%4];
      renderBattle();
      return;
    }
    if (raid && !raid.expired) {
      const order = ['h', 'v', 'l', 'u'];
      const next = order[(Math.max(0, order.indexOf(raid.dir || 'v')) + 1) % 4];
      const cells = B.cellsOfShip({ key: raid.key, r: raid.r, c: raid.c, dir: next });
      if (!cells.every(function (p) { return B.inBounds(p[0], p[1]); })) {
        toast('这个方向放不下哥伦比亚号', true);
        return;
      }
      raid.dir = next;
      if (S.mode === 'solo') { renderBattle(); return; }
      if (S.role === 'host') {
        S.game.ts = Date.now();
        saveHostGame();
        if (S.net) publishBattleState(S.game);
        renderBattle();
        return;
      }
      if (S.net) {
        S.net.publishShot(targetId(), { action: 'guestLocal', local: 'columbiaRotate', by: 'guest', dir: next });
      }
      renderBattle();
      return;
    }
    const ship = (S.board || []).find(function (s) { return s.key === 'columbia' && !s.ghost; });
    if (!ship) return;
    const order = ['h', 'v', 'l', 'u'];
    const next = order[(Math.max(0, order.indexOf(ship.dir)) + 1) % 4];
    const test = Object.assign({}, ship, { dir: next });
    const cells = B.cellsOfShip(test);
    const occupied = new Set();
    (S.board || []).forEach(function (s) {
      if (s === ship || s.ghost) return;
      B.cellsOfShip(s).forEach(function (p) { occupied.add(p[0] + ',' + p[1]); });
    });
    if (!cells.every(function (p) {
      return B.inBounds(p[0], p[1]) && !occupied.has(p[0] + ',' + p[1]);
    })) {
      toast('这个方向放不下哥伦比亚号', true);
      return;
    }
    ship.dir = next;
    saveBoard(); // 原地转向只保存朝向，不刷新位移时间。
    renderBattle();
  }

  // 转向仅预览，确认终点后才改变艇身和视野。
  function subMovePreview(sub) {
    if (sub && planning() && subHas(sub,'nuclearCruise')) {
      const m=roundPlan().moves.find(m=>m.subMove && m.fast && m.attacker===sub.key);
      if (m) return {...sub,r:m.r,c:m.c,dir:m.dir};
    }
    return sub && S.subMoveMode && S.subPreviewDir ? {...sub,dir:S.subPreviewDir} : sub;
  }

  function rotateSubMove() {
    if (!S.subMoveMode) return;
    const sub = selectedSub();
    if (!sub) return;
    const order = ['h', 'v', 'l', 'u'];
    const idx = Math.max(0, order.indexOf(subMovePreview(sub).dir || 'h'));
    S.subPreviewDir = order[(idx + 1) % 4];
    renderBattle();
    toast('潜艇已旋转，继续点击目的地');
  }

  function sideFleetDefeated(defenderSide) {
    if (S.game.conceded === defenderSide) return true;
    // 护卫舰照常占格和受击，只有胜负判定排除护卫舰与潜艇。
    const fleet = defenderSide === mySide() ? S.fleet : S.enemyFleet;
    const board = boardOfSide(defenderSide);
    const reported = sunkShipKeys(defenderSide);
    const sunk = board && B.sunkKeys(board, S.game.shots.filter(s => s.by !== defenderSide));
    const raider = S.game.raiders?.[defenderSide];
    return B.mainFleetSunk(fleet,d => {
      if (grounded(defenderSide,d.key)) return true;
      if (d.key==='gorizia' && awayForRepairs(defenderSide)) return true;
      // 负伤冲锋后离开己方棋盘，濒死期间仍算存活。
      if (raider?.key === d.key) return !!raider.expired;
      return reported[d.key] || sunk?.has(d.key);
    });
  }

  function strikeDecoy(sub,shots) {
    const bait = liveDecoy(sub);
    if (!bait) return false;
    const hit = shots.some(s => (s.r === bait.r && s.c === bait.c) ||
      s.path?.some(p => p[0] === bait.r && p[1] === bait.c));
    if (hit) sub.decoy = null;
    return hit;
  }

  function applySubHitsToShots(shots, attackerSide, allowHidden) {
    const foeSide = attackerSide === 'host' ? 'guest' : 'host';
    let killed = false;
    for (const sub of subList(foeSide)) {
      if (applyHitsToSub(shots,attackerSide,foeSide,allowHidden,sub)) killed = true;
    }
    return killed;
  }

  function applyHitsToSub(shots,attackerSide,foeSide,allowHidden,sub) {
    if (strikeDecoy(sub,shots)) addLog('击中气泡诱饵，假信号已消失','is-system');
    if (!conventionalTarget(sub)) return false;
    // 常规攻击只能命中已经暴露的潜艇；向己方海域盲射允许蒙中隐藏潜艇。
    if (!subVisible(sub) && !allowHidden) return false;
    const cells = subShapeCells(sub);
    let killed = false;
    (shots || []).forEach(function (s) {
      if (!s || killed || (s.subHit && s.ship !== sub.key) || s.gunMiss || s.dud || s.exploded || s.selfDestruct) return;
      const hitCell = cells.some(function (p) { return p[0] === s.r && p[1] === s.c; })
        ? [s.r, s.c]
        : (s.path || []).find(function (p) {
          return cells.some(function (q) { return q[0] === p[0] && q[1] === p[1]; });
        });
      if (!hitCell) return;
      s.r = hitCell[0];
      s.c = hitCell[1];
      s.hit = true;
      s.contact = true;
      s.subHit = true;
      s.ship = sub.key;
      s.shipName = (B.fleetDef(sub.key) || {}).name || '潜艇';
      s.damage = s.attacker==='desmoines' && s.skill==='desmoinesGun' && S.game.turnCount>=10 ? 2 : Math.max(1, Number(s.base) || 1);
      if (s.attacker==='ward' && !isSkillDisabled(attackerSide,'ward','wardASW')) s.damage++;
      s.damage+=honorDamage(attackerSide,s.attacker);
      s.dmg = s.damage;
      sub.hp = (Number(sub.hp) || 1) - s.damage;
      if (sub.hp <= 0) {
        s.sunk = true;
        s.allSunk = false;
        killed = true;
        removeSub(foeSide,sub.key);
        addLog((foeSide === mySide() ? '我方' : '敌方') + '潜艇被击沉', 'is-sunk');
        if (!S.game.sim && sideFleetDefeated(foeSide)) {
          S.game.phase = 'over';
          S.game.winner = attackerSide;
        }
      }
    });
    return killed;
  }

  function attackSubmarine(side, r, c, weaponSkill) {
    const foeSide = side === 'host' ? 'guest' : 'host';
    const enemySub = subAt(foeSide,r,c);
    if (!conventionalTarget(enemySub) || !subVisible(enemySub) ||
      !subShapeCells(enemySub).some(function (p) { return p[0] === r && p[1] === c; })) return false;
    if (actionUsed(side, 'skill')) {
      if (side === mySide()) toast('本回合已经使用过技能', true);
      return true;
    }
    if (S.mode === 'online' && side === 'guest') {
      const target = radarTargetId();
      if (target && S.net) {
        S.net.publishShot(target, { action: 'subDepth', by: 'guest', target: 'host', key:enemySub.key });
        toast('反潜指令已下达');
      }
      return true;
    }
    B.setAttackContext(S.activeShip);
    const board = side === 'host' ? S.board : S.aiBoard;
    const ownFleet = side === 'host' ? S.fleet : S.enemyFleet;
    const active = S.activeShip ? B.fleetDef(S.activeShip) : null;
    if (weaponSkill && active) addCooldown(side, active.key, weaponSkill);
    markAction(side, 'skill');
    const cells = subShapeCells(enemySub);
    const hit = { r: cells[0][0], c: cells[0][1] };
    const ward=active?.key==='ward' && ownFleet.some(d=>d.key==='ward') && !isSkillDisabled(side,'ward','wardASW');
    enemySub.hp = Math.max(0, (Number(enemySub.hp) || 1) - (ward?2:1) - honorDamage(side,active?.key));
    if (enemySub.hp <= 0) {
      removeSub(foeSide,enemySub.key);
      addLog('反潜攻击命中：' + (foeSide === mySide() ? '我方' : '敌方') + '潜艇被击沉', 'is-sunk');
    } else {
      addLog('反潜攻击命中：敌方潜艇受损，位置仍暴露', 'is-hit');
    }
    // 直接按反潜武器的落点范围判断是否砸到己方舰船。
    const sk = B.SKILLS[weaponSkill] || {};
    const spread = weaponSkill ? Math.max(0, Number(sk.spread) || 0) : 1;
    const impact = [];
    for (let dr = -spread; dr <= spread; dr++) {
      for (let dc = -spread; dc <= spread; dc++) {
        if (Math.abs(dr) + Math.abs(dc) > spread) continue;
        const rr = r + dr;
        const cc = c + dc;
        if (B.inBounds(rr, cc)) impact.push([rr, cc]);
      }
    }
    const friendlyHits = [];
    (ownFleet || []).forEach(function (def) {
      const ship = (board || []).find(function (s) { return s.key === def.key && !s.ghost; });
      if (!ship) return;
      B.cellsOfShip(ship).forEach(function (sp) {
        if (impact.some(function (ip) { return ip[0] === sp[0] && ip[1] === sp[1]; })) {
          friendlyHits.push({ ship: ship, r: sp[0], c: sp[1] });
        }
      });
    });
    if (friendlyHits.length) {
      const f = friendlyHits[Math.floor(Math.random() * friendlyHits.length)];
      const def = B.fleetDef(f.ship.key);
      const prior = (S.game.shots || []).filter(function (s) { return s.by !== side; });
      const ffRes = weaponSkill
        ? B.resolveShot(board, f.r, f.c, prior, weaponSkill, 1, B.pearlHarborModifier(S.game, side, weaponSkill))
        : { damage: 1, dmg: 1, sunk: false, hp: 0, maxHp: 0, cells: [f.r, f.c] };
      const shot = {
        by: foeSide, r: f.r, c: f.c, hit: true, contact: true,
        friendlyFire: true, sunk: !!ffRes.sunk, ship: f.ship.key,
        shipName: def ? def.name : f.ship.key, cells: B.cellsOfShip(f.ship),
        allSunk: false, damage: ffRes.damage, dmg: ffRes.dmg,
        hp: Number(ffRes.hp) || 0, maxHp: Number(ffRes.maxHp) || (def && def.hp) || 1,
        action: 'skill', attacker: enemySub.key, attackerName: enemySub.name,
        primary: true, scan: null, radar: null,
      };
      S.game.shots.push(shot);
      S.game.seq = S.game.shots.length;
      logShot(shot);
      addLog('反潜火力落点覆盖友军：' + (def ? def.name : '舰艇') +
        ' 按正常伤害结算 -' + shot.dmg + ' HP', 'is-alert');
    }
    S.game.ts = Date.now();
    switchAfterSkill(side);
    return true;
  }

  function tryDepthCharge(r, c) {
    if (!S.game || S.game.phase !== 'battle' || S.game.turn !== mySide()) return false;
    const enemySub = subAt(otherSide(),r,c);
    if (!subVisible(enemySub) ||
      !subShapeCells(enemySub).some(function (p) { return p[0] === r && p[1] === c; })) return false;
    if (S.armedSkillId === 'taranto' || S.armedSkillId === 'pearlHarbor') return false;
    return attackSubmarine(mySide(), r, c, S.armedSkill ? S.armedSkillId : '');
  }

  function deployCardSub(owner, def, board) {
    const sub = makeSubState(def, owner, owner === 'host' ? 'guest' : 'host');
    [sub.r, sub.c, sub.dir] = randomSubCell(board.concat(subList(owner)), def);
    sub.sonar = subSonarResults(board, sub);
    sub.exposed = sonarDetects(board, subShapeCells(sub), subSunkSet(board, owner), sub);
    return putSub(owner,sub);
  }

  function addRogueSub(card, def, oldKey = '') {
    const side = mySide();
    if (isReplacement(card) && !subByKey(side,oldKey)) return false;
    if (oldKey) removeSub(side,oldKey,false);
    S.fleet = oldKey ? S.fleet.map(d => d.key === oldKey ? def : d) : S.fleet.concat(def);
    (S.game.subSunk ||= { host:false, guest:false })[side] = false;
    if (S.mode === 'online' && side === 'host') {
      const fx = ensureRogueState().effects.host;
      if (fx.subKey) (fx.subQueue ||= []).push(def.key);
      else fx.subKey = def.key;
    }
    if (S.mode === 'solo') deployCardSub(side, def, S.aiBoard);
    addLog('【' + rogueCardDef(card.type).name + '】' + def.name + ' 自动部署到敌方海域', 'is-system');
    completeRogueLocalCard(card, {oldKey, newKey:def.key});
    return true;
  }

  function ensureOnlineSubPlacement() {
    if (S.mode !== 'online' || S.game?.phase !== 'battle' || !S.board || !S.net) return;
    // 每艘潜艇由持有该海域棋盘的一方部署。重发时复用已选定的位置。
    const owner = otherSide();
    const pending = S.game.battleMode === 'rogue' && owner === 'host' && ensureRogueState().effects.host.subKey;
    // 肉鸽升级时舰队摘要可能滞后，只处理当前待部署的艇，防止旧艇被重新放回。
    if (!pending && S.game.battleMode === 'rogue' && !S.testMode) return;
    const defs = pending ? [B.fleetDef(pending)] : (S.enemyFleet || []).filter(d =>
      d.category === 'submarine' && !subByKey(owner,d.key) && !subLost(owner,d.key));
    let changed = false;
    for (const def of defs) {
      if (def?.category !== 'submarine') continue;
      const sub = subByKey(owner,def.key) || deployCardSub(owner,def,S.board);
      changed = true;
      if (S.role === 'guest') {
        const target = radarTargetId();
        if (target) S.net.publishShot(target,{action:'subPlace',by:'guest',sub,epoch:S.game.epoch});
      }
    }
    if (!changed) return;
    S.subsPlaced = true;
    if (S.role === 'host') {
      S.game.ts = Date.now();
      saveHostGame();
      publishBattleState(S.game);
    }
    if (!pending) renderBattle();
  }

  function startSoloBattle() {
    S.orders = null;
    ensureFleet();
    if (!fleetReady()) {
      toast('先把 ' + surfaceFleet(S.fleet).length + ' 艘水面舰放好', true);
      return;
    }
    if (!S.enemyFleet || !S.enemyFleet.length) S.enemyFleet = drawNewFleet();
    S.aiBoard = B.randomFleet(surfaceFleet(S.enemyFleet));
    deploySoloSubs();
    S.torpedoMovePending = false;
    S.diveMovePending = false;
    S.subPreviewDir = '';
    S.subMoveMode = false;
    S.shipMoveMode = false; S.shipMoveKey = '';
    S.aiQueue = [];
    S.ready = true;
    S.game = {
      phase: 'battle', sim:newRound(), epoch: S.game.epoch + 1, turn: 'host', seq: 0, shots: [],
      battleMode: normBattleMode(S.battleMode),
      battleEra: S.battleEra,
      rogue: blankRogue(),
      winner: null, hostReady: true, guestReady: true, hostId: 'you', guestId: 'ai', ts: Date.now(),
      actions: { host: { recon: false, skill: false }, guest: { recon: false, skill: false } },
      cooldowns: { host: [], guest: [] },
      skillCooldowns: { host: {}, guest: {} },
      dive: { host: null, guest: null },
      diveUses: { host: [], guest: [] },
      guard: { host: null, guest: null },
      guardUses: { host: [], guest: [] },
      exposed: { host: [], guest: [] },
    radarWarning: { host: null, guest: null },
    depthCharges: { host: [], guest: [] },
      stun: { host: false, guest: false },
      refused: { host: false, guest: false },
      refusedHealed: { host: false, guest: false },
      subs: { host: null, guest: null },
    subSunk: { host: false, guest: false },
    cabotPatrol: { host: 0, guest: 0 },
    raiders: { host: null, guest: null },
    buoys: { host: [], guest: [] },
    staleRecon: { host: [], guest: [] },
      airPatrolUses: { host: 0, guest: 0 },
      ghost: { host: null, guest: null },
    ghostUsed: { host: false, guest: false },
      fightMary: { host: false, guest: false },
      fakeSunk: { host: [], guest: [] },
      tiger: { host: null, guest: null },
      tigerUses: { host: 0, guest: 0 },
      decoyUses: { host: 0, guest: 0 },
      burns: { host: [], guest: [] },
      luckyShip: { host: 0, guest: 0 },
      luckyUses: { host: 0, guest: 0 },
      lastCrane: { host: null, guest: null },
      lastCraneUses: { host: 0, guest: 0 },
      scoutBonus: { host: {}, guest: {} },
      attackBonus: { host: {}, guest: {} },
      sinkPassives: { host: {}, guest: {} },
      shipStun: { host: {}, guest: {} },
      sanshiki: { host: false, guest: false },
      bombardUses: { host: 0, guest: 0 },
      disabled: { host: {}, guest: {} },
      finalDeclarationUsed: { host: false, guest: false },
      turnCount: 0,
      scoutZones: { host: [], guest: [] },
      scoutSpotted: { host: [], guest: [] },
    };
    S.log = [];
    S.loggedSeq = 0;
    S.results = {};
    S.scoutRequest = null;
    S.lastScoutReport = null;
    S.overShown = false;
    S.pending = null;
    S.armedSkill = null;
    S.lastShot = null;
    for (const owner of ['host', 'guest']) for (const sub of subList(owner)) {
      if (sub) sub.sonar = subSonarResults(subBoardFor(owner), sub);
      if (sub && sonarDetects(subBoardFor(owner), subShapeCells(sub), new Set(), sub)) sub.exposed = true;
    }
    S.game.subs = S.subs;
    // 从首页重开可能复用上局的 epoch，必须在绘制棋盘和判定目标前清掉旧情报。
    resetAutoRadarForEpoch(true);
    addLog('演习开始 · 双方同时规划，先移动后攻击', 'is-system');
    setScreen('battle');
    renderAll();
  }

  function autoRadarList(side) {
    const foe = side === 'host' ? 'guest' : 'host';
    return (S.autoRadar?.[side] || []).concat(rogueIntel(side),(S.game?.strategicIntel?.[side]||[]).filter(p=>!shotMarkExpired(p)),privateScans(side).flatMap(x=>x.points)).filter(x =>
      !(x.ship && S.game?.smokeCleared?.[foe+'/'+x.ship] >= (x.at || 0)));

  }

  function autoRadarCell(side, r, c) {
    return autoRadarList(side).slice().reverse().find(function (x) {
      return Number(x.r) === Number(r) && Number(x.c) === Number(c);
    }) || null;
  }

  function resetAutoRadarForEpoch(force = false) {
    const epoch = Number(S.game && S.game.epoch) || 0;
    if (!force && S.autoRadarEpoch === epoch) return;
    S.autoRadarEpoch = epoch;
    S.autoRadar = { host: [], guest: [] };
    S.flagRanges = {host:[],guest:[]};
    S.autoRadarSent = { host: false, guest: false };
    S.autoRadarFired = { host: {}, guest: {} };
    S.pendingRadar = new Map();
    S.lastHealTurn = -1;
    S.lastHealKey = '';
  }

  function radarTargetId() {
    if (S.role === 'host') {
      return (S.game && S.game.guestId) ||
        (S.guestPresence && S.guestPresence.id) || '';
    }
    return (S.hostPresence && S.hostPresence.id) || '';
  }

  function hasSweep(source) {
    return source?.skills?.includes('radarSweep') || source?.skills?.includes('continuousSweep');
  }

  function battleRadarCells(count, board, side, source) {
    const targetSide = side === 'host' ? 'guest' : 'host';
    const incoming = S.game.shots.filter(s => s.by === side);
    const random = B.pickRadarCells(count, board, targetSide, S.game.turnCount, B.sunkKeys(board, incoming));
    if (!hasSweep(source)) return random;
    const old = board.map(s => s.radarLocks?.[source.key]).find(m => m?.side === side && m.sweep);
    if (!old) return random;
    const area = [];
    for (let r = old.r - 1; r <= old.r + 1; r++) {
      for (let c = old.c - 1; c <= old.c + 1; c++) if (B.inBounds(r,c)) area.push([r,c]);
    }
    if (source.skills.includes('continuousSweep')) {
      const priority = [];
      while (area.length && priority.length < 5) priority.push(area.splice(Math.floor(Math.random()*area.length),1)[0]);
      return priority.concat(random.filter(([r,c]) => !priority.some(([y,x]) => r===y && c===x))).slice(0,count);
    }
    return area.concat(random.filter(([r,c]) => Math.abs(r-old.r)>1 || Math.abs(c-old.c)>1)).slice(0,count);
  }

  // 按雷达来源给命中的舰船记时，联机只在防守方结算，不发送额外舰位。
  function resolveRadarCells(board, cells, sources, side) {
    const radar = [];
    const marked = new Set();
    for (const source of sources || []) {
      if (hasSweep(source) || source.skills?.includes('plotLock')) {
        for (const ship of board) if (ship.radarLocks) delete ship.radarLocks[source.key];
      }
      for (let i = 0; i < radarCountOf(source); i++) radar.push(source);
    }
    const results = (cells || []).map(function (p, index) {
      const r = Number(p[0]);
      const c = Number(p[1]);
      if (!B.inBounds(r, c)) return null;
      const res = B.resolveRecon(board, r, c);
      const source = radar[index];
      const locked = !!(res.contact && res.ship && source?.skills?.includes('plotLock') && !marked.has(source.key));
      if (source && res.contact && res.ship) {
        const target = board.find(s => s.key === res.ship);
        if (target) {
          const locks = target.radarLocks || (target.radarLocks = {});
          if (!locks[source.key]?.plot && !locks[source.key]?.sweep) {
            locks[source.key] = { side, until: Math.max(1, turnsStartedFor(side)) + 1, r, c,
              plot: locked,
              sweep: !marked.has(source.key) && hasSweep(source) };
          }
          marked.add(source.key);
        }
      }
      return {
        r: r, c: c, locked,
        rangeSource: res.contact && source?.skills?.includes('flagRange') ? source.key : '',
        contact: !!res.contact,
        ship: res.ship || '',
        shipName: res.shipName || '',
        at: Number(S.game && S.game.turnCount) || 0,
      };
    }).filter(Boolean);
    storeFlagRanges(side,results);
    return results;
  }

  // 两端只用本次扫描实际回报的坐标。移动后的隐藏舰位不参与射界预览。
  function storeFlagRanges(side,results) {
    const marks = results.filter(x=>x.rangeSource && x.ship && x.contact);
    if (!marks.length) return;
    S.flagRanges ||= {host:[],guest:[]};
    const active = S.flagRanges[side].filter(m=>m.until>=bigRound());
    for (const mark of marks) {
      const round = Math.floor(mark.at/ROUND_TICKS)+1;
      if (!active.some(m=>m.round===round && m.source===mark.rangeSource && m.r===mark.r && m.c===mark.c))
        active.push({source:mark.rangeSource,ship:mark.ship,r:mark.r,c:mark.c,round,until:round+1});
    }
    S.flagRanges[side]=active;
  }

  function flagRangeMark(side,attacker,r,c) {
    const marks=S.flagRanges?.[side];
    if (!marks?.length) return false;
    const round=bigRound();
    const mark=marks.find(m=>m.until>=round && m.source!==attacker && m.r===r && m.c===c);
    if (!mark || S.game.smokeCleared?.[(side==='host'?'guest':'host')+'/'+mark.ship] >= (mark.round-1)*ROUND_TICKS) return false;
    const matches=(y,x,key)=>marks.some(m=>m.ship===mark.ship && m.round===mark.round &&
      m.source!==key && m.r===y && m.c===x);
    if (S.game.shots.some(s=>s.by===side && s.rangeAim && s.at>=(mark.round-1)*ROUND_TICKS &&
        matches(s.rangeAim[0],s.rangeAim[1],s.attacker))) return false;
    if (side===mySide() && planning() && roundPlan().attacks.some(a=>{
      if (a.own || !B.SKILLS[a.skill]?.gun) return false;
      const split=splitPoint(a.branch);
      return matches(a.r,a.c,a.attacker) || (split && matches(...split,a.attacker));
    })) return false;
    return true;
  }

  /** 某方舰队里带“对海搜索雷达”的那艘船（没有就返回 null）。 */
  function radarShipOf(side) {
    const fleet = side === mySide() ? S.fleet : S.enemyFleet;
    return (fleet || []).find(function (d) {
      return (d.skills || []).indexOf('surfaceRadar') >= 0;
    }) || null;
  }

  /** 一方所有带对海搜索雷达的舰船（可能多艘，格子数叠加）。 */
  function radarShipsOf(side) {
    const fleet = side === mySide() ? S.fleet : S.enemyFleet;
    // 已经被击沉的舰船不再拥有对海搜索雷达：阵亡后停止自动触发（对战模式每 N 回合的周期雷达）
    const sunk = sunkShipKeys(side);
    return (fleet || []).filter(function (d) {
      return (d.skills || []).indexOf('surfaceRadar') >= 0 && !sunk[d.key] && !underTruce(side,d.key);
    });
  }

  /** 这艘船的雷达开局点亮几格：按舰型配置，未配置默认 15。 */
  function radarCountOf(ship) {
    const n = Number(ship && ship.radarCells);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 15;
  }

  /** 对战模式：这艘带对海搜索雷达的舰每隔几回合自动触发一次（0 = 没有周期，只在开局一次）。 */
  function radarEveryOf(def) {
    const n = Number(def && def.radarEvery);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }

  /** 把新一次雷达结果并进该方的雷达图（同一格取最新）。 */
  function mergeAutoRadar(side, results) {
    storeFlagRanges(side,results || []);
    if (!S.autoRadar) S.autoRadar = { host: [], guest: [] };
    const map = {};
    (S.autoRadar[side] || []).forEach(function (x) { if (x) map[x.r + ',' + x.c] = x; });
    (results || []).forEach(function (x) {
      if (!x) return;
      map[x.r + ',' + x.c] = x;
      if (x.locked && side === mySide()) {
        addLog('乔治五世级锁定 ' + B.coord(x.r, x.c) + '，下次主炮瞄准此格时散布额外减少 1 格，至下个己方回合结束。', 'is-you');
      }
    });
    S.autoRadar[side] = Object.keys(map).map(function (k) { return map[k]; });
  }

  // 雷达加成跟随被发现的舰船，不会转给后来移入同一格的另一艘船。
  function radarAimBonus(target, attacker, side) {
    if (!target || !target.radarLocks) return false;
    let bonus = false;
    for (const [key, mark] of Object.entries(target.radarLocks)) {
      if (mark.side !== side || turnsStartedFor(side) > mark.until) continue;
      const def = B.fleetDef(key);
      if (def?.skills.includes(key === attacker ? 'radarGuide' : 'radarLink')) bonus = true;
      // 同一目标的多部雷达不叠加，首次友舰齐射一并消耗引导。
      if (key !== attacker && def?.skills.includes('firstSalvoGuide') && !mark.guideUsed) {
        mark.guideUsed = true;
        bonus = true;
      }
    }
    return bonus;
  }

  function fireShipRadar(side, shipDef) {
    const radarCount = radarCountOf(shipDef);
    if (S.mode === 'solo') {
      const board = side === 'guest' ? S.board : S.aiBoard;
      const cells = battleRadarCells(radarCount, board, side, shipDef);
      if (board) mergeAutoRadar(side, resolveRadarCells(board, cells, [shipDef], side));
      if (side === mySide()) {
        addLog('对海搜索雷达启动，搜索敌方 ' + radarCount + ' 个格子', 'is-system');
        renderBattle();
      }
      return true;
    }
    if (S.mode === 'online' && side === mySide() && S.net) {
      const target = radarTargetId();
      if (!target) return false;
      // 对战模式由防守方按本地舰位抽格，只回传本次扫描结果。
      const pending = S.pendingRadar || (S.pendingRadar = new Map());
      const key = shipDef.key;
      if (pending.get(key)?.turnCount === S.game.turnCount) return false;
      S.radarRequestId = Math.max(Date.now(), (S.radarRequestId || 0) + 1);
      const msg = { action: 'autoRadar', by: side, seq: -S.radarRequestId, source: key,
        count: radarCount, turnCount: S.game.turnCount, epoch: S.game.epoch };
      // 舰队摘要可能晚于雷达请求到达。沿用同一请求重试，由防守方复用扫描结果。
      pending.set(key, msg);
      function send(attempt) {
        if (S.pendingRadar !== pending || pending.get(key) !== msg) return;
        if (attempt >= 5 || !S.net || S.mode !== 'online' || S.game?.phase !== 'battle' ||
            S.game.epoch !== msg.epoch || S.game.turnCount !== msg.turnCount ||
            S.game.turn !== side || radarTargetId() !== target ||
            !radarShipsOf(side).some(d => d.key === key)) {
          pending.delete(key);
          return;
        }
        S.net.publishShot(target, msg).catch(() => {});
        setTimeout(() => send(attempt + 1), 600 * (attempt + 1));
      }
      send(0);
      return false; // 收到回执后再登记本回合已扫描
    }
    return false;
  }

  /** 自动对海搜索雷达的调度。
   * 休闲模式（旧玩法）：开局各触发一次，该方所有带雷达的舰格数相加成一次雷达。
   * 对战模式：每艘带雷达的舰按自己的周期触发 —— “每 N 回合”指该方自己的回合：第 N、2N… 个自己的回合开始时触发。
   *   按双方各自的回合数计时。 */
  function radarTick(side) {
    if (!S.game || S.game.phase !== 'battle' || S.screen !== 'battle') return;
    const ships = radarShipsOf(side);
    if (!S.autoRadarFired) S.autoRadarFired = { host: {}, guest: {} };
    if (!S.autoRadarFired[side]) S.autoRadarFired[side] = {};

    if (!battleMoveEnabled()) {
      // 休闲模式（旧玩法）：开局一次
      if (S.autoRadarSent[side]) return;
      S.autoRadarSent[side] = true;
      if (!ships.length) return;
      const radarCount = ships.reduce(function (n, d) { return n + radarCountOf(d); }, 0);
      const cells = B.pickRadarCells(radarCount);
      if (S.mode === 'solo') {
        const board = side === 'guest' ? S.board : S.aiBoard;
        if (board) mergeAutoRadar(side, resolveRadarCells(board, cells, ships, side));
        if (side === mySide()) {
          addLog('对海搜索雷达启动：随机点亮敌方 ' + radarCount + ' 个格子', 'is-system');
          renderBattle();
        }
        return;
      }
      if (S.mode === 'online' && side === mySide() && S.net) {
        const target = radarTargetId();
        if (!target) {
          S.autoRadarSent[side] = false;
          setTimeout(function () { maybeTriggerAutoRadar(); }, 700);
          return;
        }
        const msg = { action: 'autoRadar', by: side, cells: cells, seq: -Date.now(), count: radarCount };
        S.net.publishShot(target, msg).then(function (ok) {
          if (!ok) {
            S.autoRadarSent[side] = false;
            setTimeout(function () { maybeTriggerAutoRadar(); }, 900);
          }
        }).catch(function () {
          S.autoRadarSent[side] = false;
        });
      }
      return;
    }

    // 对战模式：按每艘舰的周期触发 —— “每 N 回合” = 该方自己的回合（第 N、2N… 个自己的回合开始时机）
    if (S.game.sim ? S.game.sim.stage !== 'plan' : S.game.turn !== side) return;
    const ownNow = turnsStartedFor(side);
    ships.forEach(function (d) {
      const every = radarEveryOf(d);
      const due = every > 0 ? (ownNow % every === 0) : (ownNow === 1 && S.autoRadarFired[side][d.key] == null);
      if (!due) return;
      if (S.autoRadarFired[side][d.key] === ownNow) return;
      if (fireShipRadar(side, d)) S.autoRadarFired[side][d.key] = ownNow;
    });
  }

  function triggerAutoRadar(side) {
    radarTick(side);
  }

  function maybeTriggerAutoRadar() {
    if (!S.game || S.game.phase !== 'battle' || S.screen !== 'battle') return;
    if (S.game.sim && S.game.sim.stage !== 'plan') return;
    resetAutoRadarForEpoch();
    if (S.mode === 'solo') {
      radarTick('host');
      radarTick('guest');
    } else {
      radarTick(mySide());
    }
  }

  function isScoutedCell(prior, r, c, side) {
    const owner = side === undefined ? mySide() : side;
    if (rogueIntel(owner).some(x => x.r === r && x.c === c)) return true;
    if (!battleMoveEnabled()) {
      // 休闲模式：旧玩法 —— 雷达 / 侦察过 / 命中过 / 接触过的格子都算已侦察
      if (autoRadarCell(owner, r, c)) return true;
      return (prior || []).some(function (s) {
        if (s.path && s.path.some(function (p) { return p[0] === r && p[1] === c; })) return true;
        return !s.obscured && s.r === r && s.c === c && (s.action === 'recon' || s.scout || s.hit || s.contact);
      });
    }
    // 只有“活跃的持续侦察”才算侦察过：侦察区的格子，或区里抓到的船所在格。
    // 炮击 / 鱼雷 / 雷达 只提供落定瞬间的一次判定，之后不再算已侦察。
    if (activeScoutZones(owner).some(function (z) {
      if (z.sensor==='snapshot') return false;
      return (z.cells || []).some(function (p) { return p[0] === r && p[1] === c; });
    })) return true;
    return liveScoutSpotted(owner).some(function (x) {
      if (x.sensor==='snapshot') return false;
      return (x.cells || []).some(function (p) { return p[0] === r && p[1] === c; });
    });
  }

  function isDiscoveredTargetCell(prior, r, c, side, unitKey) {
    const attacker = side === undefined ? mySide() : side;
    if (!battleMoveEnabled() && liveScoutSpotted(attacker).some(x=>x.cells?.some(([y,b])=>r===y && c===b))) return true;
    if (unitKey && unitIntel(attacker,unitKey).some(p => p.contact && p.r === r && p.c === c)) return true;
    const defender = attacker === 'host' ? 'guest' : 'host';
    if (!battleMoveEnabled()) {
      // 休闲模式：旧玩法 —— 雷达接触与历史炮弹（命中/接触/沉没）都算已发现目标
      const radarOld = autoRadarCell(attacker, r, c);
      if (radarOld && radarOld.contact) return true;
      const exposedOld = (S.game && S.game.exposed && S.game.exposed[defender]) || [];
      if (exposedOld.some(function (x) {
        return Array.isArray(x.cells) && x.cells.some(function (p) {
          return Array.isArray(p) && p[0] === r && p[1] === c;
        });
      })) return true;
      return (prior || []).some(function (s) {
        if (!s || s.obscured) return false;
        if (Array.isArray(s.cells) && s.cells.some(function (p) {
          return Array.isArray(p) && p[0] === r && p[1] === c;
        })) return true;
        return s.r === r && s.c === c && !!(s.contact || s.hit || s.sunk);
      });
    }
    const exposed = (S.game && S.game.exposed && S.game.exposed[defender]) || [];
    if (exposed.some(function (x) {
      return Array.isArray(x.cells) && x.cells.some(function (p) {
        return Array.isArray(p) && p[0] === r && p[1] === c;
      });
    })) return true;
    // 对战模式·对海搜索雷达的黄色接触格（contact）：雷达屏幕上的敌人标记也算“已发现目标”
    // （舰载机轰炸等可以选它），与黄色标记同寿命：4 回合后 shotMarkExpired 过期即失效。
    const radarFound = autoRadarCell(attacker, r, c);
    if (radarFound && radarFound.contact && !shotMarkExpired(radarFound)) return true;
    // 对战模式·黄色命中格：炮击/鱼雷等命中过的格子会留黄色标记，在标记消失前都算“已发现”
    // （即使原来在那的敌舰已经移走）。黄色标记的寿命与渲染一致：击沉的永久，其余到 shotMarkExpired 为止。
    if ((prior || []).some(function (s) {
      if (!s || !(s.hit || s.gunMiss || (B.SKILLS[s.skill]?.instantSearch && s.contact)) || s.selfFire) return false;
      if (Number(s.r) !== Number(r) || Number(s.c) !== Number(c)) return false;
      if (s.by && s.by !== attacker) return false;
      if (s.sunk) return true;
      return !shotMarkExpired(s);
    })) return true;
    // 被侦察机发现 = 活跃侦察区里抓到的敌舰所在格（移动后按新位置更新）
    return liveScoutSpotted(attacker).some(function (x) {
      return Array.isArray(x.cells) && x.cells.some(function (p) { return p[0] === r && p[1] === c; });
    });
  }

  function columbiaVisionCovers(side, r, c) {
    const active = S.game && S.game.columbiaActive && S.game.columbiaActive[side];
    if (!active) return false;
    // 冲锋后哥伦比亚号是突入舰（不在 S.board 里），视野改为它周围的格子。
    const raider = S.game.raiders && S.game.raiders[side];
    if (raider && raider.key === 'columbia') {
      return Math.abs(r - Number(raider.r)) <= 2 && Math.abs(c - Number(raider.c)) <= 2;
    }
    const board = side === 'host' ? S.board : S.aiBoard;
    const ship = (board || []).find(function (s) { return s.key === 'columbia' && !s.ghost; });
    if (!ship) return false;
    if (Math.abs(r - ship.r) > 2) return false;
    // 哥伦比亚号在己方靠交界一侧，视野覆盖敌方棋盘最靠近交界的 3 列。
    return side === 'host' ? c <= 2 : c >= B.SIZE - 3;
  }

  /* 巴尔的摩号·稳定支援：本舰 3 格内有一艘带 steadySupport 的友方舰（通常就是巴尔的摩号）时，
   * 火炮齐射散布 -1。只对“开火舰”生效，巴尔的摩号自己开火不吃自己的光环。 */
  function steadySupportFor(shipKey) {
    const ships = S.board || [];
    const self = ships.find(function (s) { return s.key === shipKey; });
    if (!self || self.ghost) return false;
    const foeShots = ((S.game && S.game.shots) || []).filter(function (s) { return s.by !== mySide(); });
    const sunk = B.sunkKeys(ships, foeShots);
    const selfCells = B.cellsOfShip(self);
    return ships.some(function (h) {
      if (h === self || h.ghost || h.silenced || sunk.has(h.key)) return false;
      const hd = B.fleetDef(h.key);
      if (!hd || (hd.skills || []).indexOf('steadySupport') < 0) return false;
      const hc = B.cellsOfShip(h);
      return selfCells.some(function (a) {
        return hc.some(function (b) {
          return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) <= 3;
        });
      });
    });
  }

  function torpedoEntryColumn(side) {
    return side === 'guest' ? B.SIZE - 1 : 0;
  }

  function selectTorpedoEntry(r, c) {
    const edge = torpedoEntryColumn(mySide());
    if (S.torpedoEntryRow === null) {
      if (c !== edge) {
        toast('请先点击敌方海域的高亮边格，选择鱼雷出发点');
        return false;
      }
      S.torpedoEntryRow = r;
    } else if (r === S.torpedoEntryRow && c === edge) {
      S.torpedoEntryRow = null;
    } else {
      return true;
    }
    renderBattle();
    return false;
  }

  // 航迹用棋盘格做碰撞检测，射程和自爆用出发格到当前格中心的直线距离。
  function torpedoDistance(entry, r, c) {
    return Math.hypot(r-entry[0],c-entry[1]);
  }

  function spreadPoint(r, c, radius) {
    const max = Math.max(0, Math.floor(Number(radius) || 0));
    if (max <= 0) return [r, c];
    const distance = Math.floor(Math.random() * (max + 1));
    const ring = [];
    for (let dr = -distance; dr <= distance; dr++) {
      for (let dc = -distance; dc <= distance; dc++) {
        if (Math.max(Math.abs(dr), Math.abs(dc)) !== distance) continue;
        const nr = r + dr;
        const nc = c + dc;
        if (B.inBounds(nr, nc)) ring.push([nr, nc]);
      }
    }
    if (ring.length) return ring[Math.floor(Math.random() * ring.length)];
    return [r, c];
  }

  function torpedoErrorPoint(r, c, radius) {
    return spreadPoint(r, c, radius);
  }

  /* ---------------- 鱼雷线杀伤：角度误差 ----------------
   * 每枚鱼雷的航向 = 瞄准方向 ± 技能的角度误差（度，均匀分布）。
   * 弗莱彻 12.5°、哥伦比亚突入 3°、射水鱼 3°、小鲨齐射 -15/0/+15、鱼雷机 12.5°。 */
  function torpedoAngleOf(attackerKey, skillKey) {
    if (attackerKey === 'columbia' && S.game.columbiaActive &&
      (S.game.columbiaActive.host || S.game.columbiaActive.guest)) return 3;
    const sk = B.SKILLS[skillKey] || {};
    const a = Number(sk.angleError);
    return Number.isFinite(a) && a > 0 ? a : 0;
  }

  function randTorpedoAngle(maxDeg) {
    const m = Math.max(0, Number(maxDeg) || 0);
    return m ? (Math.random() * 2 - 1) * m : 0;
  }

  function torpedoDir(from, toward, angleDeg) {
    const dr = toward[0] - from[0];
    const dc = toward[1] - from[1];
    const len = Math.max(1e-6, Math.sqrt(dr * dr + dc * dc));
    const a = (Number(angleDeg) || 0) * Math.PI / 180;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    return { r: (dr / len) * ca - (dc / len) * sa, c: (dr / len) * sa + (dc / len) * ca };
  }

  // 沿航向逐行或逐列取最近格子，先检查实际距离再做碰撞判定。
  // 不把终点先钳到棋盘边缘，避免在靠边发射时改变航向。
  // 每枚鱼雷只在第一次贴近维内托号时判定。改变剩余航路，后续碰撞、哑弹及自爆仍按原流程。
  function veerTorpedo(board,sunk,path) {
    const ship=board.find(s=>s.key==='veneto' && !s.ghost && !s.silenced && !sunk.has(s.key));
    if (!ship || path.length<2) return path;
    const hull=B.cellsOfShip(ship);
    for (let i=0;i<path.length-1;i++) {
      const [r,c]=path[i],idx=B.shipAt(board,r,c);
      if (idx>=0 && !sunk.has(board[idx].key)) break;
      const adj=hull.filter(([y,x])=>Math.abs(r-y)+Math.abs(c-x)===1);
      if (!adj.length) continue;
      if (Math.random()>=0.5) break;
      const [y,x]=adj[0],dr=r-y,dc=c-x;
      const [nr,nc]=path[i+1];
      const route=path.slice(0,i+1);
      // 切向分量保留，正对舰体时沿舰体侧面绕开。
      const dy=dr ? (nc===c?0:dr) : (nr-r||1);
      const dx=dc ? (nr===r?0:dc) : (nc-c||1);
      for (let n=1;n<path.length-i;n++) {
        const next=[r+dy*n,c+dx*n];
        if (!B.inBounds(...next)) break;
        route.push(next);
      }
      return route;
    }
    return path;
  }

  function torpedoPath(from, dir, range) {
    const path = [from];
    const step = Math.max(Math.abs(dir.r),Math.abs(dir.c));
    if (!step) return path;
    for (let i = 1; i < B.SIZE; i++) {
      const r = from[0] + Math.sign(dir.r) * Math.round(i * Math.abs(dir.r) / step);
      const c = from[1] + Math.sign(dir.c) * Math.round(i * Math.abs(dir.c) / step);
      if (!B.inBounds(r,c) || torpedoDistance(from,r,c) > range) break;
      path.push([r,c]);
    }
    return path;
  }

  // 斜向一步可能跨过两条整数距离线，每条只掷一次，和直射保持相同的风险。
  function torpedoRiskCheck(selfAt, submarine) {
    if (selfAt==null) return () => false;
    let nextRisk = selfAt;
    return function (distance) {
      while (nextRisk <= distance) {
        const chance = submarine ? 0.18 : 0.10 + (nextRisk - selfAt) * 0.05;
        nextRisk++;
        if (Math.random() < chance) return true;
      }
      return false;
    };
  }

  function exposedEnemyShipKeys(board, prior) {
    const keys = new Set();
    (prior || []).forEach(function (s) {
      if (!s.contact && !s.hit) return;
      const idx = B.shipAt(board, s.r, s.c);
      if (idx >= 0) keys.add(board[idx].key);
    });
    const sunk = B.sunkKeys(board, prior || []);
    return Array.from(keys).filter(function (k) { return !sunk.has(k); });
  }

  function extendToEdge(entry, point) {
    const dr = Math.sign(point[0] - entry[0]);
    const dc = Math.sign(point[1] - entry[1]);
    if (!dr && !dc) return point;
    let r = point[0];
    let c = point[1];
    while (B.inBounds(r + dr, c + dc)) {
      r += dr;
      c += dc;
    }
    return [r, c];
  }

  /** 从 from 朝 toward 方向前进 dist 格（用于己方海域的鱼雷：从舰船出发）。 */
  function advancePoint(from, toward, dist) {
    const dr = toward[0] - from[0];
    const dc = toward[1] - from[1];
    const len = Math.max(1, Math.sqrt(dr * dr + dc * dc));
    const reach = Math.max(1, Math.floor(Number(dist) || 1));
    const r = Math.round(from[0] + (dr / len) * reach);
    const c = Math.round(from[1] + (dc / len) * reach);
    return [Math.max(0, Math.min(B.SIZE - 1, r)), Math.max(0, Math.min(B.SIZE - 1, c))];
  }

  /** 一组格子里离 point 最近的那一格（鱼雷从本舰朝目标最近的舷侧出膛）。 */
  function nearestCellOf(cells, point) {
    if (!cells || !cells.length) return null;
    let best = null;
    let bestD = Infinity;
    cells.forEach(function (p) {
      const d = Math.abs(p[0] - point[0]) + Math.abs(p[1] - point[1]);
      if (d < bestD) { bestD = d; best = p; }
    });
    return best;
  }

  function isSubTorpedoSkill(key) {
    return key === 'torpedo' || key === 'singleTorpedo' || key === 'precise';
  }

  /** 任意鱼雷技能（包括已废弃的 precise 兼容）。 */
  function isTorpedoSkillKey(key) {
    return !!(key && (B.SKILLS[key] || {}).torpedo);
  }

  /** 水面舰鱼雷（从内侧边入水，需要选出发点）：fletcherTorpedo / dreadnoughtTorpedo 等。 */
  function isSurfaceTorpedoSkill(key) {
    return isTorpedoSkillKey(key) && !isSubTorpedoSkill(key);
  }

  /**
   * 这艘舰这一发鱼雷的射程。
   * 优先用型号/功勋号上的 torpedoRange，没配就按默认：潜艇 10 格、水面舰 20 格。
   */
  function torpedoProfileOf(attackerKey,skillKey) {
    const def=B.fleetDef(attackerKey);
    const sk=B.SKILLS[skillKey || (def?.category==='submarine'?'singleTorpedo':null)];
    return B.torpedoProfile(def,sk,bigRound(),S.game.battleMode);
  }

  function torpedoRangeOf(attackerKey, skillKey) {
    return torpedoProfileOf(attackerKey,skillKey).max;
  }

  function torpedoSelfDestructOf(attackerKey,skillKey) {
    return torpedoProfileOf(attackerKey,skillKey).risk;
  }

  /* ---------------- 舰炮射程 ----------------
   * 只作用于舰炮（skill.gun === true）；鱼雷和舰载机不受这个限制。
   * 射程单位是“格”，从两军交界线往敌方纵深数，与地图大小无关。
   */

  /** 目标格离两军交界线的纵深：0 = 紧贴交界线。 */
  function gunSeamDepth(attackerSide, c) {
    return B.gunSeamDepth(attackerSide, c);
  }

  /** 某方自己的布阵。对手的布阵本地并不存在，返回 null。 */
  function boardOfSide(side) {
    if (S.mode === 'solo') return side === 'host' ? S.board : S.aiBoard;
    return side === mySide() ? S.board : null;
  }

  function gunPosition(side, shipKey) {
    if (grounded(side,shipKey)) return null;
    const board = boardOfSide(side);
    if (!board) return null;
    let ship = board.find(function (s) { return s.key === shipKey; });
    if (!ship) return null;
    // 短移后仍能开炮的舰按计划终点预览射程，结算时再读取实际舰位。
    if (side === mySide() && planning()) {
      for (const m of roundPlan().moves) {
        if (m.attacker === shipKey) ship = {...ship,r:m.r,c:m.c,dir:m.dir || ship.dir};
      }
    }
    return ship;
  }

  // 前 7 格只用于全前置主炮等专属效果，以及保留原规则的休闲模式。
  function gunForwardDeployed(side, shipKey) {
    const ship = gunPosition(side,shipKey);
    return !!ship && B.gunSetback(side,ship) < B.GUN_FORWARD_DEPTH;
  }

  /** 这门舰炮的档位（规则层算，见 board.js）。 */
  function gunTierOf(attackerKey, skillKey) {
    return B.gunTier(B.fleetDef(attackerKey), skillKey);
  }

  function renderEngagementGap() {
    const panel = $('#engagementGap');
    if (!panel) return;
    panel.hidden = false;
    const mode = S.game.battleMode;
    const start = B.closingRound(mode);
    const round = bigRound();
    const gap = B.engagementGap(round,mode);
    const bonus = B.INITIAL_GAP - gap;
    $('#gapValue').textContent = gap + ' 格';
    $('#gapNote').textContent = bonus ? '舰炮 +' + bonus : (start - round) + ' 轮后接近';
    panel.title = '第 ' + start + ' 回合起，每轮距离减少 1 格，各档舰炮射程增加 1 格。每缩短 5 格，水面鱼雷自爆起点和最远射程各增加 1 格。当前鱼雷加成 +' + B.torpedoBonus(round,mode) + ' 格。';
  }

  function currentGunReachText(def, key) {
    const range=missileEnvelope(mySide(),def?.key,key);
    if (range) return '【当前纵深 · 独立 '+range.independent+' 格 / 支援 '+range.maximum+' 格】';
    if (!B.SKILLS[key]?.gun || key === 'deckGun') return '';
    const forward = gunForwardDeployed(mySide(), def.key);
    return '【射程 ' + gunRangeText(gunRangeOf(def.key,key,forward)) + '】';
  }

  function codexGunRangeText(def, key) {
    if (!B.SKILLS[key]?.gun || key === 'deckGun') return '';
    return '【' + B.gunTier(def,key) + ' 档 · 基础射程 ' +
      gunRangeText(B.gunRange(def,key,false,1,false,0,S.codexMode)) + '】';
  }

  function gunRangeOf(attackerKey, skillKey, forward, side = mySide(), flagRange=false) {
    const def = B.fleetDef(attackerKey);
    return B.gunRange(def,skillKey,!!forward,bigRound(),
      skillKey !== 'secondaryBattery' && (flagRange || rogueGunBuff(side,'calibration')),
      B.gunSetback(side,gunPosition(side,attackerKey)),S.game.battleMode);
  }

  /** 目标列是否在这门炮的射程内。 */
  function gunDepthOk(attackerSide, c, range) {
    return B.gunInReach(attackerSide, c, range);
  }

  /** 越界时把目标列夹回射程内（联机房主侧的兜底，正常客户端不会走到）。 */
  function clampGunColumn(attackerSide, c, range) {
    if (range === Infinity) return c;
    if (gunSeamDepth(attackerSide, c) < range) return c;
    const maxDepth = Math.max(0, Math.floor(range) - 1);
    return attackerSide === 'guest' ? (B.SIZE - 1 - maxDepth) : maxDepth;
  }

  /** 覆盖整个敌方海域后，直接显示全图。 */
  function gunRangeText(range) {
    if (range === Infinity || range >= B.SIZE) return '全图';
    return range + ' 格';
  }

  function torpedoContact(board, idx, r, c, prior, key, attacker, side, sub) {
    const empty = {hit:false, contact:true, sunk:false, allSunk:false, ship:'', shipName:'',
      cells:null, damage:0, hp:0, maxHp:0, dmg:0, scan:null, radar:null};
    const ship = sub || board[idx];
    const dud = B.SKILLS[key]?.dudChance || 0;
    if (dud && Math.random() < dud) {
      const damage = B.damageByShip(board,prior)[ship.key] || 0;
      const maxHp = B.hpOf(ship);
      return {...empty, hit:true, dud:true, ship:ship.key, shipName:ship.name, damage, maxHp,
        hp:Math.max(0,maxHp-damage)};
    }
    // 己方海域的潜艇伤害由 applySubHitsToShots 统一结算。
    if (sub) return empty;
    let res = B.resolveShot(board,r,c,prior,key,isSubTorpedoSkill(key) ? 1 : 3,0,S.game.turnCount,prior,
      attackBonuses(attacker,side));
    if (!isSubTorpedoSkill(key)) res = applyIowaPassives(res,attacker);
    return applyGrayGhost(res,board,side === 'host' ? 'guest' : 'host');
  }

  function torpedoOrigin(sub) {
    return B.fleetDef(sub.key)?.underwater ? subBow(sub) : [sub.r,sub.c];
  }

  function guidedShot(shot) {
    const mode=B.SKILLS[shot.skill]?.guidance ||
      (shot.skill==='singleTorpedo' && B.fleetDef(shot.attacker)?.underwater?.guidance);
    return !!mode && mode!=='straight';
  }

  function cellGap(a,b) { return Math.max(Math.abs(a[0]-b[0]),Math.abs(a[1]-b[1])); }
  function hullGap(a,b) { return Math.min(...a.flatMap(p=>b.map(q=>cellGap(p,q)))); }

  // 锁定取移动前的舰号。制导转向后只使用剩余航程。
  function guidedRoute(board,sunk,from,aim,reach,mode,lock,angle) {
    const path=torpedoPath(from,torpedoDir(from,aim,angle),reach);
    const direct={path,distance:p=>torpedoDistance(from,...p)};
    if (!mode || mode==='straight') return direct;
    const ships=board.filter(s=>!s.ghost && !sunk.has(s.key));
    const now=S.game.turnCount;
    function chase(i,ship) {
      const turn=path[i], spent=direct.distance(turn);
      const goal=nearestCellOf(B.cellsOfShip(ship),turn);
      if (cellGap(turn,goal)===0) return direct;
      const leg=torpedoPath(turn,torpedoDir(turn,goal,0),reach-spent);
      return {path:path.slice(0,i).concat(leg), distance:(p,j)=>j<=i ? direct.distance(p) : spent+torpedoDistance(turn,...p)};
    }
    if (lock && (mode==='wire'||mode==='combined')) {
      const plan=roundPlan();
      const old=(board===S.aiBoard ? plan?.aiBeforeMove : plan?.beforeMove) || board;
      const key=old[B.shipAt(old,...aim)]?.key;
      const ship=ships.find(s=>s.key===key);
      if (ship) return chase(0,ship);
    }
    for (let i=1;i<path.length;i++) {
      const point=path[i];
      if (mode==='wake') {
        const owner=ships.find(s=>s.wakes?.some(w=>w.until>now && w.r===point[0] && w.c===point[1]));
        if (owner) return chase(i,owner);
      }
      const active=(mode==='active'||mode==='combined') && !cellGap(point,aim);
      if (!active && mode!=='passive' && mode!=='combined') continue;
      const candidates=ships.filter(s=>active || s.lastMovedAt===now)
        .map(s=>({s,d:hullGap([point],B.cellsOfShip(s))})).filter(x=>x.d<=2)
        .sort((a,b)=>(active?0:(b.s.lastSpeed||0)-(a.s.lastSpeed||0)) || a.d-b.d);
      if (candidates.length) return chase(i,candidates[0].s);
      if (active) break;
    }
    return direct;
  }

  function buildSubTorpedoShots(board, skillKey, branch, target, prior, attacker, attackerName, attackerSide) {
    B.setAttackContext(attacker);
    const sub = subByKey(attackerSide,attacker) || subList(attackerSide,S.game.subs).find(b=>b.key===attacker);
    if (!sub || sub.key !== attacker) return { invalid: true, tbd: true, shots: [] };
    if (!S.game.subs) S.game.subs = { host: null, guest: null };
    const tr = Number(target[0]);
    const tc = Number(target[1]);
    const from = torpedoOrigin(sub);
    const mode=skillKey==='singleTorpedo' && B.fleetDef(attacker)?.underwater?.guidance;
    const lock=branch==='wireLock' || ((mode==='wire'||mode==='combined') &&
      isDiscoveredTargetCell(prior||[],tr,tc,attackerSide,attacker));
    if (mode==='wire' && !lock) return {invalid:true,shots:[]};
    const dist = torpedoDistance(from,tr,tc);
    // 射程按开火舰配置（型号/功勋号可单独设定），潜艇默认 10 格。
    const range = torpedoRangeOf(attacker, skillKey);
    const selfAt = torpedoSelfDestructOf(attacker,skillKey);
    if (!B.inBounds(tr, tc) || dist < 1) {
      return { invalid: true, range: true, shots: [] };
    }
    if (skillKey === 'precise' && dist > range) {
      return { invalid: true, range: true, shots: [] };
    }
    if (skillKey === 'precise' && !isScoutedCell(prior, tr, tc, attackerSide)) {
      return { invalid: true, range: false, shots: [] };
    }
    const isSalvo = skillKey === 'torpedo';
    // 鱼雷是线杀伤：偏移用角度而不是格子。齐射三枚 -θ/0/+θ，单发/精准在 ±θ 内取一个角度。
    // 射水鱼号·精准射击（被动）：单发鱼雷攻击已发现的目标时角度误差为 0°。
    const atkDef = B.fleetDef(attacker);
    const trueAim = !!(atkDef && (atkDef.skills || []).indexOf('trueAim') >= 0) &&
      skillKey === 'singleTorpedo' && isDiscoveredTargetCell(prior || [], tr, tc, attackerSide,attacker);
    const targetShip = board[B.shipAt(board,tr,tc)];
    const ambush = ambushReady(sub) || (skillKey === 'singleTorpedo' && subHas(sub,'hiddenAim') && subConcealed(sub));
    const hunt = subHas(sub,'destroyerHunter') && B.fleetDef(targetShip?.key)?.category === 'destroyer';
    const baseAngle = mode ? (mode==='straight'?(ambush?1.5:3):0) : trueAim ? 0 : torpedoAngleOf(attacker, skillKey) * (ambush || hunt ? 0.5 : 1);
    const angles = isSalvo ? [-baseAngle, 0, baseAngle] : [randTorpedoAngle(baseAngle)];
    const actionId = 's' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    const shots = [];
    const sunkNow = B.sunkKeys(board, prior || []);
    angles.forEach(function (ang) {
      const reach = skillKey === 'precise' ? Math.min(dist, range) : range;
      const route=guidedRoute(board,sunkNow,from,[tr,tc],reach,mode,lock,ang);
      const path=veerTorpedo(board,sunkNow,route.path);
      const explodes = torpedoRiskCheck(selfAt,true);
      let hitShot = null;
      for (let j = 1; j < path.length; j++) {
        const r = path[j][0];
        const c = path[j][1];
        const trail = path.slice(0,j+1);
        const common = {by:'', r, c, at:S.game.turnCount, skill:skillKey, action:'skill', attacker, attackerName,
          base:1, primary:!isSalvo || ang === 0, actionId, path:trail};
        if (explodes(route.distance(path[j],j))) {
          hitShot = {...common, hit:false, contact:false, selfDestruct:true, sunk:false,
            ship:'', shipName:'', cells:null, allSunk:false, damage:0, hp:0, maxHp:0, dmg:0, scan:null, radar:null};
          break;
        }
        const idx = B.shipAt(board,r,c);
        if (idx < 0 || sunkNow.has(board[idx].key)) continue;
        const res = torpedoContact(board,idx,r,c,(prior || []).concat(shots),skillKey,attacker,attackerSide);
        hitShot = {...common,...res,contact:!!res.hit};
        break;
      }
      if (!hitShot) {
        const [r,c] = path[path.length - 1];
        hitShot = {
          by: '', r: r, c: c, hit: false, contact: false,
          sunk: false, ship: '', shipName: '', cells: null,
          allSunk: false, damage: 0, hp: 0, maxHp: 0,
          skill: skillKey, dmg: 0, scan: null, radar: null,
          action: 'skill', attacker: attacker, attackerName: attackerName, base: 1,
          primary: !isSalvo || ang === 0, actionId: actionId, path,
        };
      }
      shots.push(hitShot);
    });
    putSub(attackerSide,sub);
    capRefusedVolleyShots(shots, board, prior, attackerSide === 'host' ? 'guest' : 'host');
    applyCarrierDefenses(shots, board, prior, attackerSide === 'host' ? 'guest' : 'host');
    subAttack(sub, skillKey, shots);
    return { invalid: false, shots: shots };
  }

  function buildTorpedoShots(board, skillKey, branch, target, prior, attacker, attackerName, attackerSide, entryRow) {
    B.setAttackContext(attacker);
    // 舰船鱼雷保留内侧边入水；潜艇鱼雷从潜艇格发射。
    if (!isSurfaceTorpedoSkill(skillKey)) {
      return buildSubTorpedoShots(board, skillKey, branch, target, prior, attacker, attackerName, attackerSide);
    }
    const actionId = 'v' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    const shots = [];
    const targets = [];
    const isPrecise = skillKey === 'precise';
    const isBase = skillKey === 'torpedo';
    const isFletcher = isSurfaceTorpedoSkill(skillKey);
    const isSingle = skillKey === 'singleTorpedo';
    if (!isBase && !isPrecise && !isFletcher && !isSingle) return shots;

    // 射程按开火舰配置（型号/功勋号可单独设定），水面舰默认 20 格。
    const range = torpedoRangeOf(attacker, skillKey);
    const selfAt = torpedoSelfDestructOf(attacker,skillKey);
    // 朝自己海域开火：鱼雷从本舰出发（与潜艇一致），不再从两图交界线入水。
    const boardOwner = board === S.board ? mySide() : (board === S.aiBoard ? 'guest' : '');
    const ownSea = !!boardOwner && boardOwner === attackerSide;
    let ownCells = [];
    const ownCellSet = {};
    const subSide = attackerSide === 'host' ? 'guest' : 'host';
    const subCells = ownSea ? subList(subSide).filter(conventionalTarget).flatMap(subShapeCells) : [];
    if (ownSea) {
      const self = (board || []).find(function (s) { return s.key === attacker; });
      if (!self) return { invalid: true, shots: [] };
      ownCells = B.cellsOfShip(self);
      ownCells.forEach(function (p) { ownCellSet[p[0] + ',' + p[1]] = true; });
    }

    const taunt = guardTauntPoint(mySide());
    if ((isPrecise || isFletcher || isSingle) && taunt) target = [taunt[0], taunt[1]];
    if (branch === 'advanced' && attacker === 'cavalla' && taunt) target = [taunt[0], taunt[1]];

    if (isPrecise) {
      if (!target || !isScoutedCell(prior, target[0], target[1], attackerSide)) {
        return { invalid: true, shots: [] };
      }
      targets.push([target[0], target[1], 2]);
    } else if (isFletcher) {
      if (!target) return { invalid: true, shots: [] };
      const col = attacker === 'columbia' && S.game.columbiaActive &&
        (S.game.columbiaActive.host || S.game.columbiaActive.guest);
      const count = skillKey === 'twinFanTorpedo' ? 2 : skillKey === 'focusedSalvo' || skillKey === 'fanSalvo' ? 3 : 1;
      for (let i = 0; i < count; i++) targets.push([target[0], target[1], col ? 1 : 3]);
    } else if (isSingle) {
      if (!target) return { invalid: true, shots: [] };
      targets.push([target[0], target[1], 3]);
    } else if (branch === 'advanced' && attacker === 'harder') {
      const guard = guardState(mySide());
      if (guard && guard.cells && guard.cells.length) {
        for (let i = 0; i < 2 && targets.length < 3; i++) {
          const p = guard.cells[Math.floor(Math.random() * guard.cells.length)];
          targets.push([p[0], p[1], 4]);
        }
      }
      const exposed = exposedEnemyShipKeys(board, prior);
      exposed.forEach(function (key) {
        if (targets.length >= 3) return;
        if (guard && key === guard.ship) return;
        const ship = board.find(function (s) { return s.key === key; });
        if (!ship) return;
        const cells = B.cellsOfShip(ship);
        for (let i = 0; i < 2 && targets.length < 3; i++) {
          const p = cells[Math.floor(Math.random() * cells.length)];
          targets.push([p[0], p[1], 4]);
        }
      });
      while (targets.length < 3) {
        targets.push([Math.floor(Math.random() * B.SIZE), Math.floor(Math.random() * B.SIZE), 4, true]);
      }
    } else if (branch === 'advanced' && attacker === 'cavalla' && target) {
      for (let i = 0; i < 3; i++) targets.push([target[0], target[1], 3]);
    } else {
      for (let i = 0; i < 3; i++) {
        targets.push([Math.floor(Math.random() * B.SIZE), Math.floor(Math.random() * B.SIZE), 0, true]);
      }
    }

    // 敌方海域：鱼雷从两张地图相接的内侧边进入（主机打客机用客机棋盘左边缘，
    // 客机打主机用主机棋盘右边缘）。己方海域：从本舰出发，朝点击方向推进射程距离。
    const edge = torpedoEntryColumn(attackerSide);
    if (!ownSea && (!Number.isInteger(entryRow) || !B.inBounds(entryRow, edge) ||
        (entryRow === target[0] && edge === target[1]))) return { invalid: true, shots: [] };
    const baseAngle = torpedoAngleOf(attacker, skillKey);
    for (let i = 0; i < targets.length; i++) {
      // 鱼雷线杀伤：从入水点看向目标的航向 ± 角度误差
      const ang = skillKey==='twinFanTorpedo' ? (i ? baseAngle : -baseAngle) :
        randTorpedoAngle(baseAngle) + (skillKey === 'fanSalvo' ? (i - 1) * 15 : 0);
      const aim = [targets[i][0], targets[i][1]];
      const entry = ownSea ? nearestCellOf(ownCells,aim) : [entryRow,edge];
      if (!entry) return {invalid:true, shots:[]};
      let path = torpedoPath(entry,torpedoDir(entry,aim,ang),range);
      const allPrior = (prior || []).concat(shots);
      const sunkBefore = B.sunkKeys(board,skillKey==='twinFanTorpedo' ? allPrior : prior || []);
      path=veerTorpedo(board,sunkBefore,path);
      const endpoint = path[path.length-1];
      let hr = endpoint[0];
      let hc = endpoint[1];
      let exploded = false;
      let stopAt = path.length - 1;
      let hitIdx = -1;
      let targetIdx = -1;
      let subContact = false;
      const explodes = torpedoRiskCheck(selfAt,false);
      for (let p = 0; p < path.length; p++) {
        if (ownCellSet[path[p][0] + ',' + path[p][1]]) continue;
        if (explodes(torpedoDistance(entry,...path[p]))) {
          exploded = true;
          stopAt = p;
          [hr,hc] = path[p];
          break;
        }
        const idx = B.shipAt(board, path[p][0], path[p][1]);
        subContact = subCells.some(([y,x]) => y === path[p][0] && x === path[p][1]);
        if (subContact || (idx >= 0 && !sunkBefore.has(board[idx].key))) {
          targetIdx = idx;
          hitIdx = p;
          [hr,hc] = path[p];
          break;
        }
      }
      let res = {
        hit: false, contact: false, sunk: false, ship: '', shipName: '', cells: null,
        allSunk: false, damage: 0, hp: 0, maxHp: 0, dmg: 0, scan: null, radar: null,
      };
      if (hitIdx >= 0) {
        path = path.slice(0, hitIdx + 1);
        res = torpedoContact(board,targetIdx,hr,hc,allPrior,skillKey,attacker,attackerSide,subContact && subAt(subSide,hr,hc));
      } else {
        path = path.slice(0, stopAt + 1);
      }
      shots.push({
        by: '', r: hr, c: hc, at: S.game.turnCount, hit: res.hit, contact: !!res.hit,
        armorBlocked: !!res.armorBlocked, bonusUsed: !!res.bonusUsed,
        sunk: res.sunk, refused: !!res.refused, ghost: !!res.ghost, dud: !!res.dud,
        fightMary: res.hit && res.ship === 'maryland',
        ship: res.ship, shipName: res.shipName, cells: res.cells,
        allSunk: res.allSunk, damage: res.damage, hp: res.hp, maxHp: res.maxHp,
        skill: skillKey, dmg: res.dmg, scan: res.scan, radar: res.radar,
        action: 'skill', attacker: attacker, attackerName: attackerName, base: 0,
        primary: i === 0, torpedo: true, exploded: !!exploded,
        selfExpose: i === 0 && !!((B.SKILLS[skillKey] || {}).selfExpose), path: path,
        actionId: actionId,
      });
    }
    if (attacker === 'iowa') {
      const sunkSet = B.sunkKeys(board, (prior || []).concat(shots));
      const allSunk = B.mainFleetSunk(board,s=>sunkSet.has(s.key));
      shots.forEach(function (s) { s.allSunk = allSunk; });
    }
    if (skillKey === 'iowaGun' && attacker === 'iowa') {
      const firstAttack = !(prior || []).some(function (s) {
        return s && s.attacker === 'iowa' && s.skill === 'iowaGun' && s.primary !== false;
      });
      if (firstAttack) {
        const hitShips = [];
        shots.forEach(function (s) {
          if (s.hit && s.ship && !s.ghost && !B.ignoresBonus(prior, s.ship) && hitShips.indexOf(s.ship) < 0) hitShips.push(s.ship);
        });
        hitShips.forEach(function (shipKey) {
          const def = B.fleetDef(shipKey);
          const fullHp = Math.max(1, Number(def && def.hp) || 1);
          const shot = shots.find(function (s) { return s.ship === shipKey; });
          if (shot) {
            const targetShip = (board || []).find(function (s) { return s.key === shipKey; });
            shot.cells = targetShip ? B.cellsOfShip(targetShip) : shot.cells;
            shot.damage = (Number(shot.damage) || 0) + fullHp;
            shot.dmg = (Number(shot.dmg) || 0) + fullHp;
            shot.hp = 0;
            shot.sunk = true;
            shot.debutSink = true;
          }
        });
        const sunkSet = B.sunkKeys(board, (prior || []).concat(shots));
        const allSunk = B.mainFleetSunk(board,s=>sunkSet.has(s.key));
        shots.forEach(function (s) { s.allSunk = allSunk; });
      }
    }
    capRefusedVolleyShots(shots, board, prior, attackerSide === 'host' ? 'guest' : 'host');
    applyCarrierDefenses(shots, board, prior, attackerSide === 'host' ? 'guest' : 'host');
    return { invalid: false, shots: shots };
  }

  function airPatrolShip(side, attack) {
    const fleet = side === mySide() ? S.fleet : S.enemyFleet;
    if (!S.game) return null;
    const board = side === mySide() ? S.board : S.mode === 'solo' ? S.aiBoard : null;
    const sunk = sunkShipKeys(side);
    if (board) B.sunkKeys(board, S.game.shots.filter(s => s.by !== side)).forEach(key => { sunk[key] = true; });
    const live = (fleet || []).filter(d => !sunk[d.key] && !underTruce(side,d.key));
    const hornet = live.find(d => d.key === 'hornet12');
    if (hornet && B.canReachAircraft('airPatrol',attack) && S.game.airPatrolUses[side] < 3) return hornet;
    // 延续现有制空技能的优先顺序，新增战斗机按舰队顺序候选。
    const patrols = new Set(['fleetPatrol','jetPatrol','fleetFighters']);
    for (const ship of live) {
      for (const key of ship.skills) if (B.SKILLS[key]?.interceptRate > 0) patrols.add(key);
    }
    for (const skill of patrols) {
      if (!B.canReachAircraft(skill,attack)) continue;
      const source = live.find(d => d.skills.includes(skill) && skillLeft(side,d,skill) > 0);
      if (source) return source;
    }
    return null;
  }

  function cabotUses(side) {
    // 旧存档只有截止时间，曾经发动过即算一次。沿用已有的非炮弹技能计数表。
    return Number(S.game.scoutUses?.[side+'/cabot/cabotPatrol']) || (S.game.cabotPatrol?.[side] > 0 ? 1 : 0);
  }

  function activateCabotAces(side) {
    const tick=Number(S.game.turnCount)||0, until=tick+3*ROUND_TICKS-1;
    const used=cabotUses(side);
    if (used>=B.SKILLS.cabotPatrol.uses || S.game.cabotPatrol?.[side]===until) return false;
    (S.game.scoutUses ||= {})[side+'/cabot/cabotPatrol']=used+1;
    (S.game.cabotPatrol ||= {host:0,guest:0})[side]=until;
    return true;
  }

  function cabotPatrolActive(side, attack) {
    if (underTruce(side,'cabot')) return false;
    if (!B.canReachAircraft('cabotPatrol',attack)) return false;
    if (!S.game || !S.game.cabotPatrol) return false;
    const until = Number(S.game.cabotPatrol[side]) || 0;
    // 0 是“从未使用”的初始值；不先排除 0 的话，turnCount=0 时 0>=0 会让巡逻在开局就生效。
    return until > 0 && until >= (Number(S.game.turnCount) || 0);
  }

  function ensureShipStun() {
    if (!S.game.shipStun || typeof S.game.shipStun !== 'object') S.game.shipStun = { host: {}, guest: {} };
    if (!S.game.shipStun.host) S.game.shipStun.host = {};
    if (!S.game.shipStun.guest) S.game.shipStun.guest = {};
    if (!S.game.bombardUses || typeof S.game.bombardUses !== 'object') S.game.bombardUses = { host: 0, guest: 0 };
    return S.game.shipStun;
  }

  /* 按舰压制（波士顿号本土轰炸、大和级震慑共用）：until（turnCount）之前该舰无法使用技能。 */
  function shipStunned(side, shipKey) {
    const map = S.game && S.game.shipStun && S.game.shipStun[side];
    const until = map && Number(map[shipKey]);
    return Number.isFinite(until) && until > 0 && (Number(S.game.turnCount) || 0) < until;
  }

  function isBostonKey(shipKey) {
    const d = B.fleetDef(shipKey);
    return !!(d && (d.skills || []).indexOf('homeBombard') >= 0);
  }

  /* ---------------- 大和级：三式防空弹 ---------------- */

  // 移动前快照只驻留在防守端的本轮计划里。锁定目标不会因新舰占据原格而改变。
  function missileCoverage(side) {
    const covered=new Set();
    for (const z of activeScoutZones(side)) {
      if (z.sensor==='snapshot') continue;
      for (const [r,c] of z.cells) covered.add(r*B.SIZE+c);
    }
    return covered;
  }

  function missileEnvelope(side,key,skill) {
    const weapon=B.SKILLS[skill];
    if (!weapon?.missile || !weapon.maxRange) return null;
    const ship=gunPosition(side,key);
    const range=B.missileRange(weapon,bigRound(),B.gunSetback(side,ship),S.game.battleMode);
    const covered=missileCoverage(side);
    function band(r,c) {
      const depth=gunSeamDepth(side,c)+1;
      if (depth>range.maximum) return 'outside';
      if (depth<=range.independent) return 'independent';
      return covered.has(r*B.SIZE+c)?'guided':'unsupported';
    }
    function allows(r,c) {
      const zone=band(r,c);
      return zone==='independent'||zone==='guided';
    }
    const hasTargetArea=range.independent>0 || [...covered].some(i=>allows(Math.floor(i/B.SIZE),i%B.SIZE));
    return {...range,band,allows,hasTargetArea};
  }

  function missileAimOk(side,key,skill,r,c) {
    const zone=missileEnvelope(side,key,skill)?.band(r,c);
    if (zone==='unsupported') toast('超出独立制导距离，需要持续侦察覆盖该格',true);
    if (zone==='outside') toast('目标超出导弹最大航程',true);
    return zone!=='unsupported' && zone!=='outside';
  }

  // 联机仅发送搜索窗口内可达格的位图，不传发射舰坐标、纵深或完整射界。
  function missileWindow(side,key,skill,r,c) {
    const env=missileEnvelope(side,key,skill);
    if (!env || B.SKILLS[skill].missile!=='search') return;
    const radius=B.SKILLS[skill].searchRadius??1;
    let mask=0;
    for (let y=r-radius;y<=r+radius;y++) for (let x=c-radius;x<=c+radius;x++) {
      if (B.inBounds(y,x) && env.allows(y,x)) mask|=1<<((y-r+radius)*(2*radius+1)+x-c+radius);
    }
    return mask;
  }

  function missileFilter(side,key,skill,aim,mask) {
    const env=missileEnvelope(side,key,skill);
    if (!env) return;
    if (boardOfSide(side) || B.SKILLS[skill].missile!=='search') return env.allows;
    const radius=B.SKILLS[skill].searchRadius??1;
    return (r,c)=>Number.isInteger(mask) && env.allows(r,c) &&
      !!(mask & (1<<((r-aim[0]+radius)*(2*radius+1)+c-aim[1]+radius)));
  }

  function missileContacts(board, prior, side, skill, aim, attacker, mask) {
    const p = roundPlan();
    const before = board === S.aiBoard ? p?.aiBeforeMove : p?.beforeMove;
    const guard = guardState(side);
    const allowed=missileFilter(side==='host'?'guest':'host',attacker,skill,aim,mask);
    if (allowed && !allowed(...aim)) return [];
    return B.missileTargets(B.SKILLS[skill],aim,board,prior,before,allowed)
      .filter(t => !guard || guard.ship === t.key);
  }

  function chooseMissileContact(options, skill, plan) {
    if (!document.createElement) return Promise.resolve(0);
    return new Promise(resolve => {
      const dialog = document.createElement('dialog');
      dialog.className = 'missile-picker';
      const title = document.createElement('h3'), note = document.createElement('p');
      title.textContent = B.SKILLS[skill].name + ' · 人在回路';
      dialog.append(title,note);
      const end = Date.now() + 20000;
      let done = false;
      function finish(index) {
        if (done) return;
        done = true;
        clearInterval(timer);
        dialog.remove();
        resolve(index);
      }
      function tick() {
        const left = Math.ceil((end-Date.now())/1000);
        if (left <= 0 || S.orders !== plan || S.game.phase !== 'battle') return finish(0);
        note.textContent = '请选择一艘敌舰作为导弹目标。' + left + ' 秒后自动选择首项。';
      }
      const timer = setInterval(tick,250);
      options.forEach((t,i) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = B.coord(t.r,t.c) + '　' + t.name;
        btn.onclick = () => finish(i);
        dialog.appendChild(btn);
      });
      dialog.oncancel = e => { e.preventDefault(); finish(0); };
      document.body.appendChild(dialog);
      dialog.showModal();
      tick();
    });
  }

  // 防守端只发送搜索区内每舰的一个接触格和名称，选择结果仅为候选序号。
  function requestMissileChoice(plan, order, options) {
    const {epoch,turnCount} = S.game;
    const id = ++plan.serial;
    const packet = {action:'missileAsk',id,epoch,turnCount,by:mySide(),skill:order.skill,
      attacker:order.attacker,r:order.r,c:order.c,options};
    return new Promise(resolve => {
      const deadline = Date.now()+25000;
      function finish(index) {
        clearInterval(retry);
        delete plan.waitMissile;
        resolve(index);
      }
      function send() {
        if (S.orders !== plan || !S.net || S.game.phase !== 'battle' || Date.now() >= deadline) return finish(0);
        S.net.publishShot(targetId(),packet);
      }
      plan.waitMissile = {id,count:options.length,finish};
      const retry = setInterval(send,1500);
      send();
    });
  }

  async function receiveMissileChoice(msg) {
    const g = S.game, p = roundPlan();
    if (!p || g.sim.stage !== 'fire' || msg.epoch !== g.epoch || msg.turnCount !== g.turnCount ||
        msg.by !== otherSide() || (msg.from && msg.from !== targetId()) || !Number.isInteger(msg.id)) return;
    if (msg.action === 'missileReply') {
      const wait = p.waitMissile;
      if (wait?.id === msg.id && Number.isInteger(msg.index) && msg.index >= 0 && msg.index < wait.count)
        wait.finish(msg.index);
      return;
    }
    const weapon = B.SKILLS[msg.skill];
    if (weapon?.missile !== 'search' || !B.fleetDef(msg.attacker)?.skills.includes('operatorGuidance') ||
        !p.attacks.some(a => a.skill === msg.skill && a.attacker === msg.attacker && a.r === msg.r && a.c === msg.c) ||
        !Array.isArray(msg.options) || msg.options.length < 2 || msg.options.length > (2*weapon.searchRadius+1)**2 ||
        !msg.options.every(t => t && typeof t.name === 'string' && t.name.length <= 80 &&
          B.inBounds(t.r,t.c) && Math.max(Math.abs(t.r-msg.r),Math.abs(t.c-msg.c)) <= weapon.searchRadius)) return;
    const replies = p.missileReplies ||= new Map();
    if (!replies.has(msg.id)) replies.set(msg.id,chooseMissileContact(msg.options,msg.skill,p));
    const index = await replies.get(msg.id);
    if (p === S.orders && S.net) S.net.publishShot(targetId(),{action:'missileReply',by:mySide(),
      id:msg.id,epoch:g.epoch,turnCount:g.turnCount,index});
  }

  async function selectMissileTarget(board, prior, side, order) {
    const targets = missileContacts(board,prior,side,order.skill,[order.r,order.c],order.attacker,order.missileWindow);
    const plan = roundPlan();
    if (targets.length < 2 || !plan || !B.fleetDef(order.attacker)?.skills.includes('operatorGuidance') ||
        (S.mode === 'solo' && side === 'host')) return targets[0]?.key;
    const options = targets.map(({key,r,c}) => ({r,c,name:B.fleetDef(key)?.name || '水面舰'}));
    const index = S.mode === 'online' ? await requestMissileChoice(plan,order,options)
      : await chooseMissileContact(options,order.skill,plan);
    return targets[index]?.key;
  }

  function missileVolley(board,aim,prior,attacker,attackerName,skill,side,chosen,mask) {
    const weapon = B.SKILLS[skill], shooter = side === 'host' ? 'guest' : 'host';
    const targets = missileContacts(board,prior,side,skill,aim,attacker,mask);
    const target = chosen ? targets.find(t => t.key === chosen) : targets[0];
    const common = {action:'skill',skill,attacker,attackerName,at:S.game.turnCount,by:shooter,
      actionId:'m'+Date.now()+'-'+Math.random().toString(36).slice(2),base:1,
      hit:false,contact:false,ship:'',shipName:'',cells:null,sunk:false,allSunk:false,dmg:0,damage:0,hp:0,maxHp:0};
    if (!target) return [{...common,r:aim[0],c:aim[1],primary:true,missileLost:true}];
    const {r,c} = target;
    const cells = B.cellsOfShip(board[B.shipAt(board,r,c)]);
    const covered=missileCoverage(shooter);
    const tracked=cells.some(([y,x])=>covered.has(y*B.SIZE+x));
    const accuracy = tracked ? weapon.trackedAccuracy ?? weapon.accuracy : weapon.accuracy;
    const shots = [], bonuses = attackBonuses(attacker,shooter);
    B.setAttackContext(attacker);
    for (let i=0; i<weapon.shells; i++) {
      const shot = {...common,r,c,primary:i===0};
      const stop = B.interceptMissile(board,prior,r,c);
      if (stop) {
        shots.push({...shot,r:aim[0],c:aim[1],intercepted:true,interceptBy:stop});
      } else if (accuracy < 1 && Math.random() >= accuracy) {
        shots.push({...shot,gunMiss:true,contact:true});
      } else {
        const hit = B.resolveShot(board,r,c,prior.concat(shots),skill,1,0,S.game.turnCount,prior,bonuses);
        const result = applyGrayGhost(applyIowaPassives(hit,attacker),board,side);
        shots.push({...shot,...result,contact:!!result.hit});
      }
    }
    capRefusedVolleyShots(shots,board,prior,side);
    applyCarrierDefenses(shots,board,prior,side);
    return shots;
  }

  function isVolleySkill(key) {
    const sk = B.SKILLS[key];
    return !!(sk && sk.gun && !sk.passive) || !!sk?.missile || isBombSkillKey(key);
  }

  function isBombSkillKey(key) {
    const sk = B.SKILLS[key];
    return !!(sk?.carrierBomb || sk?.torpedoBomber || sk?.rockets || sk?.kamikaze ||
      ['pearlHarbor','lexingtonFire','doolittleRaid','rogueLandAir'].includes(key));
  }

  /** 某方舰队里带三式防空弹的舰（大和级）。 */
  function sanshikiShip(side) {
    const fleet = side === mySide() ? S.fleet : S.enemyFleet;
    return (fleet || []).find(function (d) { return !grounded(side,d.key) && (d.skills || []).indexOf('sanshikiAA') >= 0; }) || null;
  }

  function sanshikiActive(side) {
    if (underTruce(side,sanshikiShip(side)?.key)) return false;
    if (!S.game || !S.game.sanshiki || !S.game.sanshiki[side]) return false;
    // 本舰沉没后效果结束
    if (side === mySide() && S.board) {
      const ship = sanshikiShip(side);
      if (ship) {
        const sunk = B.sunkKeys(S.board, (S.game.shots || []).filter(function (s) { return s.by !== side; }));
        if (sunk.has(ship.key)) return false;
      }
    }
    return true;
  }

  /** 还能不能问：有大和级、未启用、且本舰没沉。 */
  function sanshikiAvailable(side) {
    const ship = sanshikiShip(side);
    if (underTruce(side,ship?.key)) return false;
    if (!ship || sanshikiActive(side)) return false;
    const board = side === mySide() ? S.board : null;
    if (board) {
      const sunk = B.sunkKeys(board, (S.game.shots || []).filter(function (s) { return s.by !== side; }));
      if (sunk.has(ship.key)) return false;
    }
    return true;
  }

  function activateSanshiki(side) {
    if (!S.game.sanshiki) S.game.sanshiki = { host: false, guest: false };
    S.game.sanshiki[side] = true;
    S.game.ts = Date.now();
    addLog('三式防空弹已装填。仅保护大和级，拦截率 20%，来袭轰炸散布 +2，本舰主炮散布 +1。', 'is-system');
    if (S.mode === 'solo' || S.role === 'host') {
      saveHostGame();
      if (S.net) publishBattleState(S.game);
    }
    renderBattle();
  }

  /** 敌方舰载机来袭时询问是否装填三式防空弹；返回是否处于生效状态。 */
  function askSanshikiAsync(side, skill, targets) {
    if (!B.canReachAircraft('sanshikiAA',skill)) return Promise.resolve(false);
    if (!isBombSkillKey(skill) && !(B.SKILLS[skill] || {}).scout) return Promise.resolve(false);
    if (sanshikiActive(side)) return Promise.resolve(true);
    if (!sanshikiAvailable(side)) return Promise.resolve(false);
    if (S.mode === 'solo' && side !== mySide()) return Promise.resolve(false);
    const dlg = $('#airPatrolDialog');
    const yes = $('#airPatrolYes');
    const no = $('#airPatrolNo');
    if (!dlg || !yes || !no) return Promise.resolve(false);
    const title = dlg.querySelector('h2');
    const note = dlg.querySelector('.dialog-note');
    const oldTitle = title ? title.textContent : '';
    const oldNote = note ? note.textContent : '';
    const oldYes = yes.textContent;
    const oldNo = no.textContent;
    if (title) title.textContent = (B.SKILLS[skill]?.scout?'敌方侦察机来袭':'敌方舰载机来袭')+' · 三式防空弹';
    if (note) note.textContent = earlyWarningText(side,skill,targets) +
      '是否装填三式防空弹？仅保护大和级，本次拦截率 ' + (B.SKILLS[skill]?.jet ? '10%' : '20%') +
      '，来袭轰炸散布 +2，本舰主炮散布 +1，直到本舰沉没。';
    yes.textContent = '装填三式弹';
    no.textContent = '不装填';
    return new Promise(function (resolve) {
      let done = false;
      function finish(use) {
        if (done) return;
        done = true;
        dlg.oncancel = null;
        closeDialog('airPatrolDialog');
        if (title) title.textContent = oldTitle;
        if (note) note.textContent = oldNote;
        yes.textContent = oldYes;
        no.textContent = oldNo;
        if (use) activateSanshiki(side);
        resolve(!!use);
      }
      yes.onclick = function () { finish(true); };
      no.onclick = function () { finish(false); };
      dlg.oncancel = function (e) { if (e) e.preventDefault(); finish(false); };
      openDialog('airPatrolDialog');
    });
  }

  function spendAirPatrol(side, source) {
    if (!source) return false;
    const skill = source.skills.find(k => B.SKILLS[k]?.interceptRate);
    if (skill) recordScoutUse(S.game,side,source.key,skill);
    else S.game.airPatrolUses[side]++;
    addLog((side === mySide() ? '我方' : '敌方') + source.name + '起飞' + (B.SKILLS[skill]?.fighterType === 'jet' ? '喷气式' : '活塞式') + '战斗机拦截', 'is-system');
    return skill ? source.key : true;
  }

  function aiAirPatrol(attack) {
    const source = airPatrolShip('guest',attack);
    return source && Math.random() < 0.55 ? spendAirPatrol('guest', source) : false;
  }

  // 仅在本地防空确认框列出舰名，不暴露侦察区、顺序或架数。
  function earlyWarningText(side, skill, targets) {
    if (side !== mySide() || !targets) return '';
    const sunk = B.sunkKeys(S.board, S.game.shots.filter(s => s.by !== side));
    const live = S.board.filter(d => !d.ghost && !sunk.has(d.key));
    if (!live.some(d => B.fleetDef(d.key)?.skills.includes('earlyWarning'))) return '';
    const names = live.filter(d => targets.has(d.key)).map(d => B.fleetDef(d.key)?.name || d.name);
    const kind = B.SKILLS[skill]?.scout ? '侦察覆盖' : '空袭瞄准';
    return '空中预警 · ' + (names.length ? kind + ' ' + names.join('、') : '未覆盖我方舰船') + '。';
  }

  function strikeTargets(skill, point, branch, board=S.board) {
    if (!isBombSkillKey(skill) || !point) return null;
    const points = [point];
    if ((skill === 'essexBomb' || skill === 'forrestalBomb') && /^split:\d+,\d+$/.test(branch || '')) {
      points.push(branch.slice(6).split(',').map(Number));
    }
    return new Set(points.map(p => board[B.shipAt(board,...p)]?.key).filter(Boolean));
  }

  function missileEscorts(side,attack,targets) {
    if (!targets?.size || cabotPatrolActive(side,attack)) return [];
    const sunk=sunkShipKeys(side);
    if (!boardOfSide(side)?.some(s=>targets.has(s.key) && !s.ghost && !sunk[s.key])) return [];
    return (side===mySide()?S.fleet:S.enemyFleet).filter(d=>{
      const key=B.reactionMissile(d);
      return key && !sunk[d.key] && !underTruce(side,d.key) && B.canReachAircraft(key,attack) &&
        skillLeft(side,d,key)>0 && !isSkillCooling(side,d.key,key) &&
        !S.game.disabled?.[side]?.[d.key]?.includes(key);
    });
  }

  function terrierSource(side,attack,targets) {
    return missileEscorts(side,attack,targets)[0];
  }

  function terrierBatch(source) {
    return source ? {source:source.key,attempts:0,kills:0} : null;
  }

  function commitTerrier(side,batch) {
    if (!batch || !batch.attempts) return;
    const source=(side===mySide()?S.fleet:S.enemyFleet).find(d=>d.key===batch.source);
    const key=B.reactionMissile(source);
    if (!key || isSkillCooling(side,source.key,key) || skillLeft(side,source,key)<=0) return;
    const refund=source.skills.includes('reserveLauncher') && !batch.kills &&
      !S.game.scoutUses?.[side+'/'+source.key+'/reserveLauncher'];
    recordScoutUse(S.game,side,source.key,refund?'reserveLauncher':key);
    addCooldown(side,source.key,key);
    if (side===mySide()) addLog(source.name+'发动'+matchSkill(source,B.SKILLS[key]).name+'，击落 '+batch.kills+' 架。'+
      (refund?'备用发射架返还 1 次，冷却照常。':''),'is-system');
  }

  async function askTerrier(side,skill,targets,privateScan=false) {
    const sources=missileEscorts(side,skill,targets);
    let source=sources[0];
    if (!source) return null;
    if (S.mode==='solo' && side!==mySide()) return terrierBatch(source);
    const dialog=$('#airPatrolDialog'), yes=$('#airPatrolYes'), no=$('#airPatrolNo');
    if (!dialog || !yes || !no) return null;
    const title=dialog.querySelector('h2'), note=dialog.querySelector('.dialog-note');
    const saved=[title.textContent,note.textContent,yes.textContent,no.textContent];
    function describeLauncher() {
      const key=B.reactionMissile(source);
      const launcher=matchSkill(source,B.SKILLS[key]);
      title.textContent=source.name+' · '+launcher.name;
      note.textContent=(privateScan?'':earlyWarningText(side,skill,targets))+
        (B.SKILLS[skill]?.scout?'敌方侦察机来袭。':'敌方空袭来袭。')+
        '最多拦截 '+launcher.limit+' 架，每架击落率 '+Math.round(launcher.killRate*100)+
        '%。射程至海域外 '+launcher.airReach+' 格，剩余 '+skillLeft(side,source,key)+' 次，冷却 '+launcher.cooldown+' 回合。';
    }
    describeLauncher();
    let select;
    if (sources.length>1) {
      select=document.createElement('select');
      select.className='skill-dialog-btn';
      select.setAttribute('aria-label','选择防空导弹发射舰');
      for (const d of sources) select.add(new Option(battleShipName(d)+' · '+matchSkill(d,B.SKILLS[B.reactionMissile(d)]).name,d.key));
      select.onchange=()=>{source=sources[select.selectedIndex];describeLauncher();};
      note.after(select);
    }
    yes.textContent='发射导弹'; no.textContent='保留弹药';
    const game=S.game;
    return new Promise(resolve=>{
      function finish(use) {
        dialog.oncancel=null;
        closeDialog('airPatrolDialog');
        select?.remove();
        [title.textContent,note.textContent,yes.textContent,no.textContent]=saved;
        resolve(use && S.game===game ? terrierBatch(source) : null);
      }
      yes.onclick=()=>finish(true);
      no.onclick=()=>finish(false);
      dialog.oncancel=e=>{e.preventDefault();finish(false);};
      openDialog('airPatrolDialog');
    });
  }

  function askAirPatrolAsync(side, skill, targets) {
    if (!isBombSkillKey(skill) && !(B.SKILLS[skill] || {}).scout) return Promise.resolve(false);
    const source = airPatrolShip(side,skill);
    if (!source) return Promise.resolve(false);
    if (S.mode === 'solo' && side !== mySide()) return Promise.resolve(false);
    const dlg = $('#airPatrolDialog');
    const yes = $('#airPatrolYes');
    const no = $('#airPatrolNo');
    if (!dlg || !yes || !no) return Promise.resolve(false);
    const note = dlg.querySelector('.dialog-note');
    const patrol = source.skills.find(k => B.SKILLS[k]?.interceptRate);
    const left = patrol ? skillLeft(side,source,patrol) : 3 - S.game.airPatrolUses[side];
    const rate = Math.round((B.SKILLS[patrol]?.interceptRate || 0.5) * 100);
    if (note) note.textContent = (B.SKILLS[skill]?.scout?'敌方侦察机来袭。':'') + earlyWarningText(side,skill,targets) + source.name + '是否起飞' +
      (B.SKILLS[patrol]?.fighterType === 'jet' ? '喷气式' : '活塞式') + '战斗机拦截？每架击落率 ' + rate + '%，剩余 ' + left + ' 次。';
    return new Promise(function (resolve) {
      let done = false;
      function finish(use) {
        if (done) return;
        done = true;
        dlg.oncancel = null;
        closeDialog('airPatrolDialog');
        resolve(use ? spendAirPatrol(side, source) : false);
      }
      yes.onclick = function () { finish(true); };
      no.onclick = function () { finish(false); };
      dlg.oncancel = function (e) { if (e) e.preventDefault(); finish(false); };
      openDialog('airPatrolDialog');
    });
  }

  function lateArrivalLocked(key) {
    return B.lateArrivalLocked(key, S.game && S.game.turnCount);
  }

  function isSkillDisabled(side, shipKey, skillKey) {
    if (B.SKILLS[skillKey]?.unavailable) return true;
    if (boardingLock(side,shipKey)) return true;
    if (grounded(side,shipKey) && skillKey!=='yamatoGun') return true;
    if (shipKey==='gorizia' && awayForRepairs(side)) return true;
    if (shipKey==='richelieu' && modernizing(side) && B.SKILLS[skillKey]?.gun) return true;
    if (underTruce(side,shipKey) || (shipKey==='nassau' && S.game?.nightRaid?.[side] && skillKey!=='nightRam')) return true;
    if (refitLocked(side)) return true;
    if (skillKey === 'mogamiHeavyGun' && !refitTurn(side, shipKey)) return true;
    if (skillKey === 'mogamiGun' && refitTurn(side, shipKey)) return true;
    if (lateArrivalLocked(shipKey)) return true;
    if (skillKey && movedShort(side, shipKey) && skillKey !== (B.fleetDef(shipKey) || {}).skill) return true;
    const map = S.game && S.game.disabled && S.game.disabled[side];
    return !!(map && (map[shipKey] || []).indexOf(skillKey) >= 0);
  }

  function checkMissouriSurrender() {
    if (S.settling) return false;
    if (!S.game || S.game.phase !== 'battle') return false;
    const sides = ['host', 'guest'];
    const winners = [];
    for (let i = 0; i < sides.length; i++) {
      const side = sides[i];
      const fleet = side === 'host' ? S.fleet : S.enemyFleet;
      if (!(fleet || []).some(function (d) { return d.key === 'missouri'; })) continue;
      const sunk = {};
      (S.game.shots || []).forEach(function (s) {
        if (s.by === side && s.sunk && s.ship) sunk[s.ship] = true;
      });
      if (Object.keys(sunk).length >= 5) {
        winners.push(side);
        S.game.surrender = true;
        addLog((side === mySide() ? '密苏里号·受降：敌方仅剩 1 艘，判定你获胜' :
          '敌方密苏里号·受降：你方仅剩 1 艘，判定败北'), 'is-system');
      }
    }
    if (!winners.length) return false;
    S.game.phase = 'over';
    S.game.winner = winners.length === 2 ? 'draw' : winners[0];
    return true;
  }

  function applyIowaPassives(res, attacker) {
    if (!res || !res.hit || attacker !== 'iowa' || !res.maxHp) return res;
    if (B.ignoresBonus(S.game.shots.filter(s => s.by === S.game.turn), res.ship)) return res;
    // res.damage 是累计伤害、res.dmg 是这一发的伤害，所以命中前的剩余血量 =
    // maxHp - (damage - dmg)。（不能直接用 hp + damage，那样恒等于 maxHp。）
    const maxHp = Math.max(1, Number(res.maxHp) || 1);
    const prior = Math.max(0, (Number(res.damage) || 0) - (Number(res.dmg) || 0));
    const hpBefore = Math.max(0, maxHp - prior);
    const ratio = hpBefore / maxHp;
    const bonus = Math.max(0,(ratio <= 0.25 ? 2 : (ratio <= 0.5 ? 1 : 0)) - Number(res.ship==='phoenix' && !underTruce(S.game.turn==='host'?'guest':'host','phoenix')));
    if (bonus > 0) {
      res.damage = (Number(res.damage) || 0) + bonus;
      res.dmg = (Number(res.dmg) || 0) + bonus;
      res.hp = Math.max(0, (Number(res.hp) || 0) - bonus);
      res.cooperativeBonus = bonus;
      if (res.hp <= 0) res.sunk = true;
    }
    return res;
  }

  function applyFixedBattery(res, board, defSide) {
    if (!res || !res.sunk || !res.ship) return res;
    const def = B.fleetDef(res.ship);
    // 固定炮台是“BB-45 科罗拉多号”的功勋舰技能；普通科罗拉多级型号舰没有这个技能，
    // 之前只判断 def.key === 'colorado'，会把普通型号舰也标成固定炮台。
    if (!def || def.key !== 'colorado' || (def.skills || []).indexOf('fixedBattery') < 0) return res;
    const ship = (board || []).find(function (s) { return s.key === 'colorado'; });
    if (ship) ship.fixed = true;
    res.fixed = true;
    return res;
  }

  /* 猛虎末路：前方日本单位伤害 +2 的窗口判定。 */
  function honorDamage(side,key) {
    if (!key || !side) return 0;
    const state=S.game.battleships?.[side];
    let n=Number(!!state?.['pacific:'+key]);
    if (key==='z1936a' && !isSkillDisabled(side,key,'topHeavy')) n++;
    if (key==='inazuma' && !state?.structureLost && !isSkillDisabled(side,key,'peakDesign')) n++;
    return n;
  }

  function attackBonuses(attacker,side) {
    const crossfire=attacker==='posen' && !isSkillDisabled(side,attacker,'crossfire')
      ? new Set(S.game.shots.filter(s=>s.by===side && s.hit && s.dmg>0 && !s.selfFire && s.attacker &&
          s.attacker!==attacker && s.at>=S.game.turnCount-ROUND_TICKS && s.at<=S.game.turnCount).map(s=>s.ship))
      : null;
    return {sim:!!S.game.sim, crossfire, tigerBonus:tigerFriendlyBonus(attacker,side),
      honorDamage:honorDamage(side,attacker),
      firstBlood:S.game.attackBonus?.[side]?.[attacker] ? attacker : ''};
  }

  function tigerFriendlyBonus(attackerKey, side) {
    if (!side) return 0;
    const t = S.game.tiger && S.game.tiger[side];
    if (!t) return 0;
    const tc = Number(S.game.turnCount) || 0;
    const cast = Number(t.castAt) || 0;
    if (tc < cast + 2 || tc >= cast + 6) return 0;
    const d = B.fleetDef(attackerKey);
    return d && d.nation === 'jp' ? 2 : 0;
  }

  function applyGrayGhost(res, board, defSide) {
    if (res?.ship && underTruce(defSide,res.ship)) return res;
    if (!S.game.sim && res && res.hit && res.ship === 'maryland') {
      if (!S.game.fightMary) S.game.fightMary = { host: false, guest: false };
      S.game.fightMary[defSide] = true;
    }
    res = applyFixedBattery(res, board, defSide);
    // 猛虎末路：祥凤号自身受到的伤害 +2，持续 2 个敌方回合。
    const tigerSelf = S.game.tiger && S.game.tiger[defSide];
    if (res && res.hit && tigerSelf && res.ship === tigerSelf.ship) {
      const ttc = Number(S.game.turnCount) || 0;
      const tcast = Number(tigerSelf.castAt) || 0;
      if (S.game.sim ? ttc >= tcast && ttc < tcast + 2 * ROUND_TICKS : ttc > tcast && ttc < tcast + 5) {
        res.dmg = Number(res.dmg) + 2;
        res.damage = Number(res.damage) + 2;
        res.hp = Math.max(0, (Number(res.maxHp) || 1) - res.damage);
        if (res.hp <= 0) { res.sunk = true; const tbs = (board || []).find(function (s) { return s.key === res.ship; }); res.cells = tbs ? B.cellsOfShip(tbs) : null; }
      }
    }
    // 弗莱彻号·高速规避：被 1 级舰炮（不含位置加成）击中时，75% 概率不受伤害。
    // 判定放在拒绝沉没之前：闪避掉了就既不扣血也不触发别的保命被动。
    if (res && res.hit && res.ship) {
      const evDef = B.fleetDef(res.ship);
      const evTier = Number((B.SKILLS[res.skill] || {}).gunTier) || 0;
      if (evDef && (evDef.skills || []).indexOf('evadeGun') >= 0 && evTier === 1 &&
        Math.random() < 0.75) {
        const origDmg = Math.max(0, Number(res.dmg) || 0);
        const priorTotal = Math.max(0, (Number(res.damage) || 0) - origDmg);
        res.damage = priorTotal;
        res.dmg = 0;
        res.hp = Math.max(1, (Number(res.maxHp) || 1) - priorTotal);
        res.sunk = false;
        res.cells = null;
        res.allSunk = false;
        res.evaded = true;
      }
    }
    // 拒绝沉没：炮击/炸弹/鱼雷/鱼雷机/潜艇鱼雷都从这里过，单发命中就截断到 1 血。
    // 同一轮多发齐射的“后续炮弹”由 capRefusedVolleyShots 再兜一次。
    if (res && res.sunk && res.ship && !S.game.refused[defSide]) {
      const rd = B.fleetDef(res.ship);
      if (rd && (rd.skills || []).indexOf('refuseToSink') >= 0) {
        const maxHp = Math.max(1, Number(rd.hp) || 1);
        const total = Number(res.damage) || 0;
        const over = Math.max(0, total - (maxHp - 1));
        res.damage = Math.max(0, total - over);
        res.dmg = Math.max(0, (Number(res.dmg) || 0) - over);
        res.hp = 1;
        res.sunk = false;
        res.allSunk = false;
        res.refused = true;
        S.game.refused[defSide] = true;
      }
    }
    // 虚假战损：血量 ≤3 且这一发打伤没打死时，25% 让本舰在对方视角里显示为被击沉。
    if (res && res.hit && !res.sunk && res.ship && Number(res.dmg) > 0 &&
      Number(res.maxHp) > 0 && Number(res.hp) <= 3 && Number(res.hp) < Number(res.maxHp)) {
      const fd = B.fleetDef(res.ship);
      if (fd && (fd.skills || []).indexOf('fakeDamage') >= 0) {
        if (!S.game.fakeSunk) S.game.fakeSunk = { host: [], guest: [] };
        const flist = S.game.fakeSunk[defSide] ||
          (S.game.fakeSunk[defSide] = []);
        if (!flist.some(function (x) { return x.ship === res.ship; }) && Math.random() < 0.25) {
          const fship = (board || []).find(function (s) { return s.key === res.ship; });
          const fcells = fship ? B.cellsOfShip(fship) : [];
          flist.push({
            ship: res.ship,
            triggeredAt:S.game.turnCount,
            cells: fcells.map(function (p) { return [p[0], p[1]]; }),
          });
          res.fakeSunk = true;
        }
      }
    }
    if (!S.game.sim && res && res.sunk && res.ship && !res.refused && !res.ghost) triggerSinkPassives(defSide, res.ship);
    if (!res || !res.sunk || !res.ship) return res;
    const def = B.fleetDef(res.ship);
    if (!def || def.key !== 'enterprise') return res;
    if (!S.game.ghost) S.game.ghost = { host: null, guest: null };
    if (!S.game.ghostUsed) S.game.ghostUsed = { host: false, guest: false };
    if (!S.game.fightMary) S.game.fightMary = { host: false, guest: false };
    if (!S.game.disabled) S.game.disabled = { host: {}, guest: {} };
    if (!S.game.finalDeclarationUsed) S.game.finalDeclarationUsed = { host: false, guest: false };
    if (S.game.ghost[defSide] || S.game.ghostUsed[defSide]) return res;
    const ship = (board || []).find(function (s) { return s.key === 'enterprise'; });
    if (!ship) return res;
    ship.ghost = true;
    res.sunk = false;
    res.allSunk = false;
    res.ghost = true;
    res.damage = 0;
    res.dmg = 0;
    res.hp = 0;
    S.game.ghost[defSide] = {
      ship: 'enterprise',
      readyAt: (Number(S.game.turnCount) || 0) + GHOST_REVIVE_SPAN,
      used: true,
    };
    S.game.ghostUsed[defSide] = true;
    return res;
  }

  /* 同一轮多发齐射里，第一发触发“拒绝沉没”后，把整轮对该舰的累计伤害压到 maxHp-1。
   * 也兜住“首秀”这种在循环后才追加致命伤害、绕过单发判定的情况。 */
  function applyCarrierDefenses(shots, board, prior, side) {
    // 己方海域盲射完成友伤标记后再处理，避免触发护航。
    if (side === S.game.turn && side === mySide()) return;
    const state = S.game.carrierUses && S.game.carrierUses[side];
    const guard = guardState(side);
    if (guard && shots.some(s => s.ship === guard.ship && s.hit)) {
      // 死战吸收的伤害不再交给护航舰。
      shots = shots.filter(s => s.ship !== guard.ship);
    }
    B.carrierDefenses(board || [], prior || [], shots, !!(state && state.unsinkable));
  }

  function capRefusedVolleyShots(shots, board, prior, defSide) {
    if (!Array.isArray(shots) || !shots.length || !S.game || !S.game.refused) return;
    const side = defSide || mySide();
    const candidates = {};
    shots.forEach(function (s) {
      if (s && s.hit && s.ship && !s.ghost) candidates[s.ship] = true;
    });
    Object.keys(candidates).forEach(function (shipKey) {
      const def = B.fleetDef(shipKey);
      if (!def || (def.skills || []).indexOf('refuseToSink') < 0) return;
      const usedBefore = !!S.game.refused[side];
      const usedThisVolley = shots.some(function (s) { return s && s.ship === shipKey && s.refused; });
      // 上一轮已经用过“拒绝沉没”的船，这一轮可以被正常打死。
      if (usedBefore && !usedThisVolley) return;
      const maxHp = Math.max(1, Number(def.hp) || 1);
      let acc = Math.max(0, B.damageByShip(board || [], prior || [])[shipKey] || 0);
      let total = acc;
      shots.forEach(function (s) {
        if (s && s.ship === shipKey && s.hit) total += Math.max(0, Number(s.dmg) || 0);
      });
      if (total < maxHp) return;
      shots.forEach(function (s) {
        if (!s || s.ship !== shipKey || !s.hit) return;
        const d = Math.max(0, Number(s.dmg) || 0);
        const take = Math.min(d, Math.max(0, maxHp - 1 - acc));
        if (take < d) {
          s.dmg = take;
          s.refused = true;
          s.sunk = false;
          s.debutSink = false;
          s.hp = Math.max(1, Number(s.hp) || 1);
          if (Number(s.damage) > maxHp - 1) s.damage = maxHp - 1;
        }
        acc += take;
      });
      // 船没沉，整轮就不可能“全灭”。
      shots.forEach(function (s) { s.allSunk = false; });
      S.game.refused[side] = true;
    });
  }

  function buildTorpedoBomberShots(board, center, prior, attacker, attackerName, skillKey, defenderSide, supportSpread, patrol, friendly=false, terrier=null) {
    B.setAttackContext(attacker);
    const airModifier = B.pearlHarborModifier(S.game, S.game.turn, skillKey);
    const torpedoVolley = attackBonuses(attacker, defenderSide === 'host' ? 'guest' : 'host');
    const blockedByPatrol = !friendly && cabotPatrolActive(defenderSide,skillKey);
    const actionId = 'tb' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    const boundaryC = defenderSide === 'guest' ? 0 : B.SIZE - 1;
    const boundaryR = Math.floor(B.SIZE / 2);
    const tr = Number(center[0]);
    const tc = Number(center[1]);
    if (!B.inBounds(tr, tc)) return [];
    const vr = tr - boundaryR;
    const vc = tc - boundaryC;
    const len = Math.max(1, Math.sqrt(vr * vr + vc * vc));
    const ur = vr / len;
    const uc = vc / len;
    const pr = -uc;
    const pc = ur;
    const shots = [];
    const sunkNow = B.sunkKeys(board, prior || []);
    const aa = B.airDefense(board, prior, tr, tc, skillKey, previousGunners(defenderSide));
    const smoke = smokePenalty(board,tr,tc,defenderSide);
    const planes = B.bombCount(attacker, skillKey, S.game.turnCount);
    const duel=patrol || friendly ? null :
      B.fighterBattle(blockedByPatrol?[]:board,prior,S.game.shots,defenderSide,attacker,skillKey,planes,S.game.turnCount);
    const protectedLead = firstPlaneProtected(defenderSide === 'guest' ? 'host' : 'guest',attacker,skillKey,prior);
    for (let i = 0; i < planes; i++) {
      const releaseDist = 3 + Math.floor(Math.random() * 3);
      const runDist = 4 + Math.floor(Math.random() * 3);
      // 鱼雷机是线杀伤：航向 ± 角度误差（12.5°），稳定支援不影响鱼雷。
      const releaseR = Math.max(0, Math.min(B.SIZE - 1, Math.round(tr - ur * releaseDist)));
      const releaseC = Math.max(0, Math.min(B.SIZE - 1, Math.round(tc - uc * releaseDist)));
      const fighter=duel?.stops[i];
      const stopped = blockedByPatrol ? 'cabotPatrol' : fighter ? 'combatPatrol' :
        aa.liveTarget && B.terrierHit(terrier) ? B.reactionMissile(B.fleetDef(terrier.source)) :
        B.airIntercept(aa, patrol, aa.sanshiki && sanshikiActive(defenderSide), undefined, aa, i);
      const penalty = !i && protectedLead ? 0 : B.airInterference(aa, true, i);
      const planeAngle = randTorpedoAngle(torpedoAngleOf(attacker, skillKey) + 5 * (penalty + smoke));
      const release = [releaseR,releaseC];
      const straight = torpedoPath(release,torpedoDir(release,[tr,tc],planeAngle),runDist);
      const path = stopped?straight:veerTorpedo(board,sunkNow,straight);
      const [endR,endC] = path[path.length - 1];
      let hitR = endR;
      let hitC = endC;
      let hitPath = path;
      if (stopped) {
        shots.push({ by: '', r: tr, c: tc, hit: false, contact: false, sunk: false, ship: '', shipName: '',
          cells: null, allSunk: false, damage: 0, hp: 0, maxHp: 0, dmg: 0, intercepted: true, interceptBy: stopped, fighter,
          skill: skillKey, action: 'skill', attacker, attackerName, base: 3, primary: i === 0, actionId,
          torpedoBomber: true, release: { r: releaseR, c: releaseC }, boundary: { r: boundaryR, c: boundaryC }, path: [] });
        continue;
      }
      let res = null;
      for (let p = 0; p < path.length; p++) {
        const rr = path[p][0];
        const cc = path[p][1];
        const shipIdx = B.shipAt(board, rr, cc);
        if (shipIdx >= 0 && (sunkNow.has(board[shipIdx].key) || board[shipIdx].ghost)) continue;
        const r = applyGrayGhost(
          B.resolveShot(board, rr, cc, (prior || []).concat(shots), skillKey, 3, airModifier, S.game.turnCount, prior, torpedoVolley),
          board, defenderSide);
        if (r.hit) {
          res = r;
          hitR = rr;
          hitC = cc;
          hitPath = path.slice(0, p + 1);
          break;
        }
      }
      if (!res) {
        res = applyGrayGhost(
          B.resolveShot(board, hitR, hitC, (prior || []).concat(shots), skillKey, 3, airModifier, S.game.turnCount, prior, torpedoVolley),
          board, defenderSide);
      }
      const dudCfg = Number((B.SKILLS[skillKey] || {}).dudChance);
      const dudRate = Number.isFinite(dudCfg) && dudCfg > 0 ? dudCfg : 1 / 3;
      const dud = !!res.hit && Math.random() < dudRate;
      shots.push({
        by: '', r: hitR, c: hitC, hit: !!res.hit,
        contact: !!res.contact,
        ghost: !!res.ghost, refused: !!res.refused,
        at: S.game.turnCount, dud: dud, bonusUsed: !dud && !!res.bonusUsed, armorBlocked: !!res.armorBlocked,
        sunk: dud ? false : !!res.sunk,
        ship: (res.ship || ''),
        shipName: (res.shipName || ''),
        cells: dud ? null : (res.cells || null),
        allSunk: dud ? false : res.allSunk,
        damage: dud ? 0 : res.damage, hp: res.hp, maxHp: res.maxHp,
        intercepted: false,
        interceptBy: '',
        skill: skillKey, dmg: dud ? 0 : res.dmg, scan: null, radar: null,
        action: 'skill', attacker: attacker, attackerName: attackerName, base: 3,
        primary: i === 0, actionId: actionId, torpedoBomber: true,
        release: { r: releaseR, c: releaseC }, boundary: { r: boundaryR, c: boundaryC },
        path: hitPath,
      });
    }
    capRefusedVolleyShots(shots, board, prior, defenderSide);
    applyCarrierDefenses(shots, board, prior, defenderSide);
    if (duel && shots.length) shots[0].airBattle={escorts:duel.escorts,losses:duel.losses,encounters:duel.encounters,attempts:duel.attempts};
    return shots;
  }

  // 同一次主炮及其副炮共用 actionId。按历史命中判断，重连后仍只触发一次。
  function applyCitadelGuard(board, prior, shots) {
    for (const ship of board) {
      if (ship.ghost || !B.fleetDef(ship.key)?.skills.includes('citadelGuard')) continue;
      const cannonHit = s => s.hit && s.ship === ship.key && B.SKILLS[s.skill]?.gun;
      const hits = shots.filter(cannonHit);
      if (hits.length < 2) continue;
      const seen = new Set();
      const spent = (prior || []).some(s => {
        if (!s.actionId || !cannonHit(s)) return false;
        if (seen.has(s.actionId)) return true;
        seen.add(s.actionId);
        return false;
      });
      const last = hits[hits.length - 1];
      if (spent || last.dmg <= 0 || hits.some(s => s.debutSink)) continue;
      last.dmg--;
      if (!last.dmg) last.armorBlocked = true;
      last.damage--;
      last.hp = Math.max(0, last.maxHp - last.damage);
      if (last.sunk && last.hp > 0) {
        last.sunk = false;
        last.cells = null;
        for (const s of shots) s.allSunk = false;
      }
    }
  }

  // 舰位只在己方保存，联机仅传递停船状态及提供火控的舰船编号。
  function previousGunners(side) {
    return new Set(S.game.shots.filter(s => s.by===side && s.at===S.game.turnCount-ROUND_TICKS &&
      B.SKILLS[s.skill]?.gun && !s.secondary).map(s => s.attacker));
  }

  function gunOrders(side, attacker, targetColumn) {
    const ships = boardOfSide(side) || [];
    const self = ships.find(s => s.key === attacker);
    const tc = S.game.turnCount;
    const steady = !!self && turnsStartedFor(side) > 1 && (self.joinedAt == null || self.joinedAt <= tc - 2) &&
      (self.lastMovedAt == null || self.lastMovedAt < tc - 2);
    const director = ships.find(s => {
      if (s.ghost || !movedShort(side, s.key) || !B.fleetDef(s.key)?.skills.includes('fireDirector')) return false;
      return (s.directorTurn === tc ? s.directorTarget : s.key) === attacker;
    });
    const order = { steady, director: director?.key || '' };
    if (attacker!=='karlsruhe' && Number.isInteger(targetColumn) && ships.some(s=>s.key==='karlsruhe' && !s.ghost))
      order.landing=gunDepthOk(side,targetColumn,gunRangeOf('karlsruhe','konigsbergGun',gunForwardDeployed(side,'karlsruhe'),side));
    // 不向对手传递后退距离或实际射程。只告知该目标能否触发副炮。
    if (self && Number.isInteger(targetColumn) && B.fleetDef(attacker)?.skills.includes('secondaryBattery')) {
      order.secondary = gunDepthOk(side,targetColumn,
        gunRangeOf(attacker,'secondaryBattery',gunForwardDeployed(side,attacker),side));
    }
    return order;
  }

  const GUN_ACCURACY = 0.70;

  // 散布落在舰体上才掷一次。未命中只公开落点，不进入伤害、护甲和命中被动结算。
  function gunMissAt(board, side, r, c, key, subCells) {
    if (!B.SKILLS[key]?.gun) return null;
    if (B.shipAt(board,r,c) < 0 && !raiderAtCell(side,r,c) &&
        !subCells?.some(([y,x]) => y === r && x === c)) return null;
    if (Math.random() < GUN_ACCURACY) return null;
    return {gunMiss:true, contact:true, hit:false, sunk:false, allSunk:false, ship:'', shipName:'',
      cells:null, dmg:0, damage:0, hp:0, maxHp:0, scan:null, radar:null};
  }

  function parallelCoverChoice(board, history, side, res) {
    const target = board.find(s => s.key === res.ship);
    if (!target || target.ghost || guardState(side)?.ship === target.key) return null;
    const damage = B.damageByShip(board, history);
    if (damage[target.key] >= B.hpOf(target)) return null;
    const cells = B.cellsOfShip(target);
    for (const ship of board) {
      if (ship === target || ship.ghost || !B.fleetDef(ship.key)?.skills.includes('parallelCover')) continue;
      const hp = B.hpOf(ship) - (damage[ship.key] || 0);
      const left = skillLeft(side,ship,'parallelCover');
      if (!left || hp <= 0 || shipStunned(side,ship.key) || isSkillDisabled(side,ship.key,'parallelCover')) continue;
      if (B.cellsOfShip(ship).some(([y,x]) => cells.some(([r,c]) => Math.max(Math.abs(y-r),Math.abs(x-c)) <= 2))) {
        return {ship, hp, left, target:res.shipName, damage:res.dmg};
      }
    }
    return null;
  }

  function askParallelCover({ship,hp,left,target,damage}) {
    const dlg = $('#parallelCoverDialog');
    if (!dlg) return false;
    dlg.querySelector('.dialog-note').textContent = target + ' 将受到 ' + damage + ' 点主炮伤害。是否由' +
      B.fleetDef(ship.key).name + '（剩余 ' + hp + ' 血）代为承受？按掩护舰装甲重新结算，剩余 ' + left + ' 次。';
    return new Promise(resolve => {
      function finish(use) {
        dlg.oncancel = null;
        closeDialog('parallelCoverDialog');
        resolve(use);
      }
      $('#parallelCoverYes').onclick = () => finish(true);
      $('#parallelCoverNo').onclick = () => finish(false);
      dlg.oncancel = e => { e.preventDefault(); finish(false); };
      openDialog('parallelCoverDialog');
    });
  }

  // 只在首发有效炮击处暂停，保留本轮已抽出的落点和伤害。
  function buildFletcherGunShots(...args) {
    const volley = resolveVolley(...args);
    const step = volley.next();
    if (step.done) return step.value;
    return volley.next(S.mode === 'solo' && args[0] === S.aiBoard).value;
  }

  async function defendVolley(...args) {
    const volley = resolveVolley(...args);
    const step = volley.next();
    if (step.done) return step.value;
    const use = await askParallelCover(step.value);
    B.setAttackContext(args[3]);
    return volley.next(use).value;
  }

  function guidedFire(side,prior,point,attacker) {
    const fleet=side===mySide()?S.fleet:S.enemyFleet;
    return !!fleet?.some(d=>d.key==='chikuma') && !sunkShipKeys(side).chikuma &&
      !isSkillDisabled(side,'chikuma','guidedFire') && isDiscoveredTargetCell(prior,...point,side,attacker);
  }

  function spottingAt(side,prior,[r,c]) {
    const spotter = key => !underTruce(side,key) && B.fleetDef(key)?.skills.includes('spotting');
    return battleMoveEnabled()
      ? activeScoutZones(side).some(z => spotter(z.attacker) && z.cells.some(([y,x]) => y === r && x === c))
      : prior.some(s => s.scout && s.r === r && s.c === c && spotter(s.attacker));
  }

  function takeSalvoGuide(board,target,shooter,attacker) {
    const guide = target?.salvoGuide;
    if (!guide || guide.side !== shooter || guide.source === attacker || guide.until < S.game.turnCount) return false;
    delete target.salvoGuide;
    if (board === S.board) saveBoard();
    return true;
  }

  function* resolveVolley(board, center, prior, attacker, attackerName, skillKey, defenderSide, airPatrol, forward, supportSpread, orders, branch, subCells, terrier) {
    let coverAvailable = B.SKILLS[skillKey]?.gun && !B.SKILLS[skillKey].passive &&
      board.some(s => B.fleetDef(s.key)?.skills.includes('parallelCover'));
    B.setAttackContext(attacker);
    const autoDefend=S.mode==='solo' && defenderSide==='guest' && board===S.aiBoard && isBombSkillKey(skillKey);
    if (autoDefend) {
      const targets=strikeTargets(skillKey,center,branch,board);
      terrier=terrierBatch(terrierSource(defenderSide,skillKey,targets));
    }
    if ((B.SKILLS[skillKey] || {}).torpedoBomber) {
      const torpedoes=buildTorpedoBomberShots(board, center, prior, attacker, attackerName, skillKey, defenderSide, supportSpread, airPatrol, !!subCells,terrier);
      if (autoDefend) commitTerrier(defenderSide,terrier);
      return torpedoes;
    }
    const actionId = 'v' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    const key = skillKey || 'fletcherGun';
    const sk = B.SKILLS[key] || {};
    const airModifier = B.pearlHarborModifier(S.game, S.game.turn, key);
    let shells = sk.air ? B.bombCount(attacker, key, S.game.turnCount) : Math.max(1, Number(sk.shells) || 5);
    if (key === 'essexBomb' && attacker === 'essex') {
      const used = (prior || []).filter(function (s) {
        return s && s.attacker === 'essex' && s.skill === 'essexBomb' && s.primary !== false;
      }).length;
      shells = Math.min(5, 3 + used);
    }
    const atkDef = B.fleetDef(attacker);
    const hasCalibratedRadar = !!(atkDef && (atkDef.skills || []).indexOf('calibratedRadar') >= 0);
    const defSide = defenderSide || (board === S.board ? mySide() : (board === S.aiBoard ? 'guest' : ''));
    const calibrated = !!sk.gun && hasCalibratedRadar &&
      isDiscoveredTargetCell(prior, center[0], center[1],
        defSide === 'host' ? 'guest' : (defSide === 'guest' ? 'host' : mySide()),attacker);
    const isBomb = isBombSkillKey(key);
    const cabotBlock = isBomb && !subCells && cabotPatrolActive(defSide,key);
    const targetIdx = B.shipAt(board, center[0], center[1]);
    const targetKey = targetIdx >= 0 ? board[targetIdx].key : '';
    const targetDef = targetKey ? B.fleetDef(targetKey) : null;
    const shooter = defSide === 'host' ? 'guest' : 'host';
    if (attacker==='richelieu' && key==='richelieuGun' && modernized(shooter)) shells++;
    if (attacker==='maya' && key==='takaoGun') shells--;
    if (key==='tribalColdGun' && !subCells && atkDef?.skills.includes('closeSuppression') &&
        B.gunInReach(shooter,center[1],3)) shells++;
    const hunting=atkDef?.skills.includes('cruiserHunter') && key==='alaskaGun' &&
      ['cruiser','destroyer'].includes(targetDef?.category) && isDiscoveredTargetCell(prior,...center,shooter);
    const air = isBomb ? carrierState(S.game, shooter, attacker) : null;
    const heavySalvo=attacker==='desmoines' && key==='desmoinesGun' && fireFirstReady(shooter);
    if (heavySalvo) shells=10;
    const split = (heavySalvo || canSplitStrike(key,air)) ? splitPoint(branch) : null;
    if (split && (!B.inBounds(...split) || (split[0] === center[0] && split[1] === center[1]))) return [];
    const splitGun = (key === 'stLouisGun' || heavySalvo) && !!split;
    if (splitGun) {
      const inRange = ([r,c])=>gunDepthOk(shooter,c,gunRangeOf(attacker,key,forward,shooter,flagRangeMark(shooter,attacker,r,c)));
      if (subCells || !inRange(center) || !inRange(split)) return [];
    }
    const luckyE = !splitGun && targetDef?.key === 'enterprise';
    const gunners = isBomb ? previousGunners(defSide) : null;
    const aa = isBomb ? B.airDefense(board, prior, center[0], center[1], key, gunners) : null;
    // 瑞鹤号·幸运之舰：防守方还有“必落空”时，本次点杀伤全部落入空海域并消耗一次。
    const skx = B.SKILLS[key] || {};
    const pointStrike = !!skx.gun || (!!skx.air && key !== 'essexTorpedoBomber');
    const luckyLeft = Number((S.game && S.game.luckyShip && S.game.luckyShip[defSide]) || 0);
    const luckNull = !!(pointStrike && luckyLeft > 0);
    S.luckyUsedInShot = false;
    if (luckNull) { S.game.luckyShip[defSide] = luckyLeft - 1; S.luckyUsedInShot = true; }
    // 华盛顿号·斩首：攻击体积 ≥8 格（len×width）的敌舰时，火炮散布 -1、该次齐射冷却 -1。
    const behead = !!sk.gun && !!(atkDef && (atkDef.skills || []).indexOf('behead') >= 0) &&
      !!(targetDef && (Number(targetDef.len) || 1) * Math.max(1, Number(targetDef.width) || 1) >= 8);
    const topHeavy=attacker==='z1936a' && !isSkillDisabled(shooter,attacker,'topHeavy');
    let spread = Math.max(0, (Number(sk.spread) || 1) + Number(topHeavy) - (calibrated ? 1 : 0));
    if (attacker === 'columbia' && S.game.columbiaActive &&
      (S.game.columbiaActive.host || S.game.columbiaActive.guest)) spread = 0;
    if (sk.gun && !splitGun && radarAimBonus(board[targetIdx], attacker, defSide === 'host' ? 'guest' : 'host') && !calibrated) {
      spread = Math.max(0, spread - 1);
    }
    if (sk.gun && forward && atkDef && atkDef.skills.includes('forwardBattery')) spread = Math.max(0, spread - 1);
    // 预备役（大鹰级）：本舰舰载机散布 +1，直到用本舰击沉过一艘敌舰。
    // “是否已经击杀”直接从炮弹记录推导，不额外存状态。
    if (isBomb && atkDef && (atkDef.skills || []).indexOf('reserveForce') >= 0 &&
      !(prior || []).some(function (s) { return s && s.attacker === attacker && s.sunk; })) {
      spread += 1;
    }
    if (luckyE) spread += 1;
    // 三式防空弹生效期间：敌方舰载机轰炸散布 +2，本舰主炮散布 +1
    const localSanshiki = isBomb && aa.sanshiki && sanshikiActive(defSide);
    if (!isBomb && atkDef && (atkDef.skills || []).indexOf('sanshikiAA') >= 0 &&
      sanshikiActive(defSide === 'host' ? 'guest' : (defSide === 'guest' ? 'host' : mySide()))) spread += 1;
    // 缓慢（大鹰级）：被点杀伤（炮击/轰炸）攻击时，对方散布 -1
    if (!splitGun && targetDef && (targetDef.skills || []).indexOf('slowTarget') >= 0) {
      spread = Math.max(0, spread - 1);
    }
    let flagshipBonus = 0;
    if (sk.gun && atkDef) {
      const side = S.game.turn;
      const fleet = side === mySide() ? S.fleet : S.enemyFleet;
      const supported = (fleet || []).some(d => d.key !== attacker && d.skills && d.skills.includes('flagship') &&
        damageShotsAgainst(side, d.key).reduce((sum, hit) => sum + Number(hit.dmg), 0) < d.hp);
      flagshipBonus = supported && Math.random() < 0.5 ? 1 : 0;
      spread = Math.max(0, spread - flagshipBonus);
      if (!splitGun && spottingAt(side,prior,center)) spread = Math.max(0,spread-1);
    }
    if (behead) spread = Math.max(0, spread - 1);
    if (supportSpread) spread = Math.max(0, spread - 1);
    const protectedLead = isBomb && firstPlaneProtected(shooter,attacker,key,prior);
    const surprise = key === 'soryuBomb' && !air.surprise && targetKey &&
      !B.damageByShip(board,prior)[targetKey];
    if (surprise) spread = Math.max(0, spread - 1);
    const savedPlane = key === 'sableBomb' && !air.reserve && branch === 'reserve';
    if (key === 'sableBomb') shells += air.reserve ? 1 : savedPlane ? -1 : 0;
    if (key === 'forrestalBomb') shells += Math.min(2,air.readyPlanes || 0);
    const primarySmoke = smokePenalty(board,center[0],center[1],defSide,sk.gun);
    const mainGun = sk.gun && !sk.passive && atkDef?.category !== 'submarine' && !subCells;
    const target = board[targetIdx];
    const pursuit = mainGun && target && atkDef.skills.includes('pursuitFire') &&
      prior.some(s => s.attacker === attacker && s.skill === key && s.at === S.game.turnCount - ROUND_TICKS &&
        s.ship === targetKey && s.dmg > 0 && !s.selfFire && (!s.by || s.by === shooter)) &&
      isDiscoveredTargetCell(prior,...center,shooter);
    if (mainGun && !splitGun && takeSalvoGuide(board,target,shooter,attacker)) spread = Math.max(0,spread-1);
    const canGuide = mainGun && atkDef.skills.includes('salvoGuide');
    const sunkBefore = canGuide && B.sunkKeys(board,prior);
    let guidePlaced = false;
    const splitSmoke = split ? smokePenalty(board,...split,defSide,sk.gun) : 0;
    const splitAA = split && isBomb && B.airDefense(board, prior, ...split, key, gunners);
    const order = orders || gunOrders(shooter, attacker, center[1]);
    if (sk.gun) spread=Math.max(0,spread-oldFleetBonus(shooter,atkDef));
    const stationarySpotting = sk.gun && atkDef?.skills.includes('stationarySpotting') &&
      order.steady && turnsStartedFor(shooter) > 1;
    const firedLastRound = key === 'coloradoGun' && S.game.sim && S.game.shots.some(s =>
      s.by === shooter && s.attacker === attacker && s.skill === key && s.at >= S.game.turnCount - ROUND_TICKS);
    const volley = { side: shooter, ...attackBonuses(attacker,shooter), protectedBows: new Set(),
      rhine:attacker==='bismarck' && ['cruiser','destroyer'].includes(targetDef?.category) && !B.sunkKeys(board,prior).has(targetKey),
      unfinished:attacker==='richelieu' && !modernized(shooter),
      woundedFire:attacker==='sanfrancisco' && !isSkillDisabled(shooter,attacker,'woundedFire') &&
        damageShotsAgainst(shooter,attacker).filter(s=>s.at===S.game.turnCount-ROUND_TICKS).length>=2,
      unfired:attacker==='vanguard' ? (battleships(shooter).unfired||0) : 0,
      firstHitAP: mainGun && atkDef.skills.includes('firstHitAP'),
      steady: key === 'coloradoGun' && !firedLastRound && !!order.steady && turnsStartedFor(shooter) > 1 };
    if (sk.gun && order.director && movedShort(shooter, order.director) &&
        B.fleetDef(order.director)?.skills.includes('fireDirector')) {
      spread = Math.max(0, spread - 1);
    }
    if (sk.gun && atkDef?.skills.includes('plotLock')) {
      for (const target of board) {
        const mark = target.radarLocks?.[attacker];
        if (!mark?.plot || mark.side !== shooter) continue;
        if (mark.until >= turnsStartedFor(shooter) && mark.r === center[0] && mark.c === center[1]) {
          spread = Math.max(0, spread - 1);
        }
        mark.plot = false;
      }
    }
    let guided = false;
    if (targetKey && ((sk.gun && atkDef?.skills.includes('floatSpot')) ||
        (isBomb && atkDef?.skills.includes('airGuidance')))) {
      const observed = battleMoveEnabled()
        ? activeScoutZones(shooter).some(z => z.attacker === attacker && z.cells.some(([r,c]) => r === center[0] && c === center[1]))
        : prior.some(s => s.scout && s.contact && s.attacker === attacker && s.r === center[0] && s.c === center[1]);
      if (isBomb) guided = observed;
      else if (observed) spread = Math.max(0, spread - 1);
    }
    if (sk.gun && !heavySalvo && rogueGunBuff(shooter, 'barrage')) shells += 2;
    if (order.support && attacker==='karlsruhe') shells=Math.random()<0.5?1:2;
    if (sk.gun && rogueGunBuff(shooter, 'calibration')) spread = Math.max(0, spread - 1);
    const shots = [];
    // 每架只判定一次防空。被击落只记一条损失，存活则逐枚计算落点。
    const payload = sk.rockets || 1;
    // 同一轮齐射共用全舰队增益，每组炮弹独立结算目标的烟幕、校射和火力指引。
    const guidance=[center,split].map(point=>Number(!!point && !subCells && guidedFire(shooter,prior,point,attacker)));
    const sectorSpread = splitGun && [center,split].map(point => {
      const ship = board[B.shipAt(board,...point)];
      const def = ship && B.fleetDef(ship.key);
      return Math.max(0, spread + Number(def?.key === 'enterprise')
        - Number(!!def?.skills.includes('slowTarget')) - Number(spottingAt(shooter,prior,point))
        - Number(radarAimBonus(ship,attacker,shooter)) - Number(takeSalvoGuide(board,ship,shooter,attacker)));
    });
    const airBatch = {};
    const duel=isBomb && !subCells && !airPatrol ?
      B.fighterBattle(cabotBlock?[]:board,prior,S.game.shots,defSide,attacker,key,shells,S.game.turnCount) : null;
    let planeInterference = 0;
    for (let i = 0; i < shells * payload; i++) {
      const launch = i % payload === 0;
      const focus = i >= 2 && atkDef && atkDef.skills.includes('concentratedFire') &&
        shots[0].hit && shots[1].hit && shots[0].ship && shots[0].ship === shots[1].ship;
      const second = split && i >= Math.ceil(shells / 2);
      const aim = second ? split : center;
      const defense = second ? splitAA : aa;
      const sanshiki = second ? splitAA?.sanshiki && sanshikiActive(defSide) : localSanshiki;
      if (launch) planeInterference = isBomb && !(i === 0 && protectedLead) ? B.airInterference(defense, false, Math.floor(i / payload), sanshiki) : 0;
      const correction = focus || (hunting && i<3) || ((stationarySpotting || pursuit) && i < 2);
      const aimSpread = (sectorSpread ? sectorSpread[second ? 1 : 0] : spread)-guidance[second?1:0];
      const radius = (guided && i === 0 ? 0 : Math.max(0, aimSpread - (correction ? 1 : 0))) + planeInterference + (second ? splitSmoke : primarySmoke);
      const point = spreadPoint(aim[0], aim[1], radius);
      const r = point[0];
      const c = point[1];
      const fighter=launch && duel?.stops[i/payload];
      const stopped = launch && (cabotBlock ? 'cabotPatrol' : fighter ? 'combatPatrol' :
        defense?.liveTarget && B.terrierHit(terrier) ? B.reactionMissile(B.fleetDef(terrier.source)) :
        (isBomb ? B.airIntercept(defense, airPatrol, sanshiki, sk.jet, airBatch, i/payload) : ''));
      if (stopped) {
        shots.push({
          by: '', r: r, c: c, hit: false, contact: false,
          intercepted: true, interceptBy: stopped, fighter,
          sunk: false, ship: '', shipName: '', cells: null,
          allSunk: false, damage: 0, hp: 0, maxHp: 0,
          skill: key, dmg: 0, scan: null, radar: null,
          action: 'skill', attacker: attacker, attackerName: attackerName, base: 0,
          primary: i === 0, actionId: actionId, behead: behead,
        });
        i += payload - 1;
        continue;
      }
      if (luckNull) {
        // 幸运之舰：落点挪到空海域，但位移不超过该武器原本的散布（散布 0 时至少挪 1 格，避免仍落在船格）。
        const luckRadius = Math.max(1, Math.floor(Number(spread) || 0));
        const luckEmpties = [];
        for (let dr = -luckRadius; dr <= luckRadius; dr++) {
          for (let dc = -luckRadius; dc <= luckRadius; dc++) {
            if (dr === 0 && dc === 0) continue;
            const rr = r + dr;
            const cc = c + dc;
            if (!B.inBounds(rr, cc)) continue;
            if (B.shipAt(board, rr, cc) >= 0) continue;
            luckEmpties.push([rr, cc]);
          }
        }
        let nr = r;
        let nc = c;
        if (luckEmpties.length) {
          const luckPick = luckEmpties[Math.floor(Math.random() * luckEmpties.length)];
          nr = luckPick[0];
          nc = luckPick[1];
        } else {
          for (let rad = luckRadius + 1; rad <= luckRadius + 6; rad++) {
            const ring = [];
            for (let dr = -rad; dr <= rad; dr++) {
              for (let dc = -rad; dc <= rad; dc++) {
                const rr = r + dr;
                const cc = c + dc;
                if (!B.inBounds(rr, cc)) continue;
                if (B.shipAt(board, rr, cc) >= 0) continue;
                ring.push([rr, cc]);
              }
            }
            if (ring.length) {
              const luckPick = ring[Math.floor(Math.random() * ring.length)];
              nr = luckPick[0];
              nc = luckPick[1];
              break;
            }
          }
        }
        shots.push({ by: '', r: nr, c: nc, hit: false, contact: false, sunk: false, ship: '', shipName: '', cells: null, allSunk: false, damage: 0, hp: 0, maxHp: 0, skill: key, dmg: 0, scan: null, radar: null, action: 'skill', attacker: attacker, attackerName: attackerName, base: 0, primary: i === 0, actionId: actionId });
        continue;
      }
      // 接触先于命中判定。指引只留在防守方棋盘，未命中也不传回敌舰编号。
      if (canGuide && !guidePlaced) {
        const contact = board[B.shipAt(board,r,c)];
        if (contact && !sunkBefore.has(contact.key)) {
          guidePlaced = true;
          contact.salvoGuide = {source:attacker, side:shooter, until:S.game.turnCount + ROUND_TICKS};
          if (board === S.board) saveBoard();
        }
      }
      let res = gunMissAt(board,defSide,r,c,key,subCells) || resolveRaiderShot(defSide, r, c, key, attacker);
      if (!res) {
        const firstHitAP = volley.firstHitAP;
        res = B.resolveShot(board, r, c, (prior || []).concat(shots), key, 1, airModifier, S.game.turnCount, prior, volley);
        res = applyIowaPassives(res, attacker);
        res = applyGrayGhost(res, board, defSide);
        res = applyDiveToResult(res, board, defSide, r, c);
        if (coverAvailable && res.hit && res.dmg > 0) {
          const history = (prior || []).concat(shots);
          const choice = parallelCoverChoice(board,history,defSide,res);
          if (choice) {
            coverAvailable = false;
            if (yield choice) {
              const [y,x] = B.cellsOfShip(choice.ship)[0];
              res = B.resolveShot(board,y,x,history,key,1,airModifier,S.game.turnCount,prior,
                {...volley,firstHitAP,steady:false,redirectRoll:volley.shellRoll});
              res = applyIowaPassives(res,attacker);
              res.parallelCover = true;
            }
          }
        }
      }
      shots.push({
        by: '', at:S.game.turnCount, r: r, c: c, hit: res.hit, contact: !!(res.hit || res.gunMiss), gunMiss: !!res.gunMiss, armorBlocked: !!res.armorBlocked,
        sunk: res.sunk, refused: !!res.refused, ghost: !!res.ghost,
        fightMary: res.hit && res.ship === 'maryland',
        ship: res.ship, shipName: res.shipName, cells: res.cells,
        allSunk: res.allSunk, damage: res.damage, hp: res.hp, maxHp: res.maxHp,
        skill: key, dmg: res.dmg, scan: res.scan, radar: res.radar,
        action: 'skill', attacker: attacker, attackerName: attackerName, base: 1,
        primary: i === 0, actionId: actionId, behead: behead,
        bonusUsed: !!res.bonusUsed, parallelCover: !!res.parallelCover,
      });
      if (!S.game.sim && key === 'lexingtonFire' && res.hit && res.ship) {
        if (!S.game.burns) S.game.burns = { host: [], guest: [] };
        S.game.burns[defSide].push({ ship: res.ship, until: (Number(S.game.turnCount) || 0) + 4 });
      }
    }
    // 副炮射击（被动）：主炮打的目标落在副炮（1 档炮）射程内时，同一轮追加几发 0–1 伤的炮弹。
    // 朝自己海域开火（误伤）时不触发。
    const secShells = Math.max(0, Number(atkDef && atkDef.secondaryShells) || 0);
    const hasSecondary = atkDef && !grounded(shooter,attacker) && atkDef.category === 'battleship' && atkDef.skills.includes('secondaryBattery');
    const mainIsGun = !!(B.SKILLS[key] || {}).gun;
    const attackerSide = defSide === 'host' ? 'guest' : (defSide === 'guest' ? 'host' : '');
    const boardOwner = board === S.board ? mySide() : (board === S.aiBoard ? 'guest' : '');
    if (secShells > 0 && hasSecondary && mainIsGun && attackerSide && boardOwner !== attackerSide) {
      const secRange = gunRangeOf(attacker, 'secondaryBattery', !!forward,attackerSide);
      if (order.secondary !== false && B.gunInReach(attackerSide, center[1], secRange)) {
        const secSkill = 'secondaryBattery';
        // 副炮也是单格打击：稳定支援同样 -1 格
        const light = ['destroyer', 'cruiser'].includes(targetDef?.category);
        const secBase = atkDef.skills.includes('closeQuarters') ? (light ? 1 : 2) : 3;
        const secSpread = Math.max(0, secBase - guidance[0] - oldFleetBonus(shooter,atkDef) - flagshipBonus - (supportSpread ? 1 : 0)) + primarySmoke;
        for (let i = 0; i < secShells; i++) {
          const point = spreadPoint(center[0], center[1], secSpread);
          const r = point[0];
          const c = point[1];
          let res = gunMissAt(board,defSide,r,c,secSkill) || resolveRaiderShot(defSide, r, c, secSkill);
          if (!res) {
            res = B.resolveShot(board, r, c, (prior || []).concat(shots), secSkill, 1, 0, S.game.turnCount, prior, volley);
            res = applyIowaPassives(res, attacker);
            res = applyGrayGhost(res, board, defSide);
            res = applyDiveToResult(res, board, defSide, r, c);
          }
          shots.push({
            by: '', at:S.game.turnCount, bonusUsed: !!res.bonusUsed, r: r, c: c, hit: res.hit, contact: !!(res.hit || res.gunMiss), gunMiss: !!res.gunMiss, armorBlocked: !!res.armorBlocked,
            sunk: res.sunk, refused: !!res.refused, ghost: !!res.ghost,
            fightMary: res.hit && res.ship === 'maryland',
            ship: res.ship, shipName: res.shipName, cells: res.cells,
            allSunk: res.allSunk, damage: res.damage, hp: res.hp, maxHp: res.maxHp,
            skill: secSkill, dmg: res.dmg, scan: res.scan, radar: res.radar,
            action: 'skill', attacker: attacker, attackerName: attackerName, base: 1,
            primary: false, secondary: true, actionId: actionId,
          });
        }
      }
    }
    if (mainGun && shots.length) {
      if (flagRangeMark(shooter,attacker,...center)) shots[0].rangeAim = center;
      if (splitGun && flagRangeMark(shooter,attacker,...split)) shots[Math.ceil(shells/2)].rangeAim = split;
    }
    // 同一轮里被“拒绝沉没”救下的船，剩余炮弹的累计伤害压到 maxHp-1，保证这轮打不沉。
    if (key === 'iowaGun' && attacker === 'iowa') {
      const firstAttack = !(prior || []).some(function (s) {
        return s && s.attacker === 'iowa' && s.skill === 'iowaGun' && s.primary !== false;
      });
      if (firstAttack) {
        const hitShips = [];
        shots.forEach(function (s) {
          if (s.hit && s.ship && !s.ghost && !B.ignoresBonus(prior, s.ship) && hitShips.indexOf(s.ship) < 0) hitShips.push(s.ship);
        });
        hitShips.forEach(function (shipKey) {
          const def = B.fleetDef(shipKey);
          const fullHp = Math.max(1, Number(def && def.hp) || 1);
          const shot = shots.find(function (s) { return s.ship === shipKey; });
          if (shot) {
            const targetShip = (board || []).find(function (s) { return s.key === shipKey; });
            shot.cells = targetShip ? B.cellsOfShip(targetShip) : shot.cells;
            shot.damage = (Number(shot.damage) || 0) + fullHp;
            shot.dmg = (Number(shot.dmg) || 0) + fullHp;
            shot.hp = 0;
            shot.sunk = true;
            shot.debutSink = true;
          }
        });
        const sunkSet = B.sunkKeys(board, (prior || []).concat(shots));
        const allSunk = B.mainFleetSunk(board,s=>sunkSet.has(s.key));
        shots.forEach(function (s) { s.allSunk = allSunk; });
      }
    }
    if (savedPlane && shots.length) shots[0].savedPlane = true;
    if (surprise && shots.length) shots[0].surprise = true;
    if (sk.gun) applyCitadelGuard(board, prior, shots);
    // 拒绝沉没：整轮齐射（含多枚炮弹、首秀追加伤害）都结算完后再统一封顶。
    // 震慑（大和级）：敌方每艘舰首次被本舰击中 → 压制 3 个敌方回合（turnCount 每行动 +1，3 个敌方回合 = +6）
    if (!S.game.sim && atkDef && (atkDef.skills || []).indexOf('deterrence') >= 0) {
      // 被压制的舰船属于“被攻击方”，所以压制记在 defSide 名下
      const foe = defSide === 'host' ? 'host' : (defSide === 'guest' ? 'guest' : '');
      if (foe) {
        ensureShipStun();
        shots.forEach(function (s) {
          if (!s.hit || !s.ship) return;
          const first = !(prior || []).some(function (p) {
            return p && p.attacker === attacker && p.hit && p.ship === s.ship;
          });
          if (!first) return;
          const until = (S.game.turnCount || 0) + 6;
          const cur = Number(S.game.shipStun[foe][s.ship]) || 0;
          if (until > cur) S.game.shipStun[foe][s.ship] = until;
        });
      }
    }
    capRefusedVolleyShots(shots, board, prior, defSide);
    applyCarrierDefenses(shots, board, prior, defSide);
    if (autoDefend) commitTerrier(defSide,terrier);
    if (mainGun && attacker!=='karlsruhe' && order.landing && !isSkillDisabled(shooter,'karlsruhe','landingCover') &&
        livingUnits(shooter).some(d=>d.key==='karlsruhe')) {
      const support=yield* resolveVolley(board,center,prior.concat(shots),'karlsruhe','卡尔斯鲁厄号','konigsbergGun',
        defSide,null,false,false,{support:true});
      for (const shot of support) { shot.primary=false; shots.push(shot); }
      B.setAttackContext(attacker);
    }
    if (duel && shots.length) shots[0].airBattle={escorts:duel.escorts,losses:duel.losses,encounters:duel.encounters,attempts:duel.attempts};
    return shots;
  }

  // 没有炮弹记录的侦察单独计次，避免全部被击落时产生虚假视野。
  function regularCarrierScan(def,skill) {
    const sk=B.SKILLS[skill];
    return def?.category==='carrier' && sk?.scout && !sk.instantSearch && (!sk.sensor || sk.sensor==='snapshot');
  }

  function recordScoutUse(game, side, ship, skill) {
    if (game.briefingAt?.[side]===game.turnCount && regularCarrierScan(B.fleetDef(ship),skill))
      delete game.briefingAt[side];
    if (!game.scoutUses) game.scoutUses = {};
    const id = [side, ship, skill].join('/');
    game.scoutUses[id] = (Number(game.scoutUses[id]) || 0) + 1;
  }

  // 定向搜索是瞬时搜索，边缘按实际海域截取，格子无放回抽样。
  function directionalCells(r,c) {
    const pool = [];
    for (let y=r-2; y<=r+2; y++) for (let x=c-2; x<=c+2; x++) {
      if (B.inBounds(y,x)) pool.push([y,x]);
    }
    const cells = [];
    while (pool.length && cells.length < 8) cells.push(pool.splice(Math.floor(Math.random()*pool.length),1)[0]);
    return cells;
  }

  function prepareScoutFlight(board, prior, def, skill, r, c, side, branch, earlier=[]) {
    const sk=matchSkill(def,B.SKILLS[skill]);
    const owner=side==='host'?'guest':'host';
    const extra=regularCarrierScan(def,skill) && S.game.briefingAt?.[owner]===S.game.turnCount &&
      !earlier.some(x=>regularCarrierScan(B.fleetDef(x.attacker),x.skill));
    const planes=(sk.planes||1)+(extra?1:0);
    const second=def.key==='mogami' && skill==='airScout3cd2' && splitPoint(branch);
    const zones=second && B.inBounds(...second) && (second[0]!==r || second[1]!==c)
      ? [...B.scoutZonesFor(r,c,1),...B.scoutZonesFor(...second,1)]
      : B.scoutZonesFor(r,c,planes,sk.size);
    // 询问拦截和实际结算共用同一批随机侦察区，不向防守方显示坐标。
    const coverage = B.scoutCoverage(board, prior, zones);
    const exposed = !B.SKILLS[skill].instantSearch && coverage.targets.some(list => list.length);
    const cabot = exposed && cabotPatrolActive(side,skill);
    return {
      targets: new Set(coverage.targets.flat().map(d => d.key)),
      canReact: exposed && !cabot,
      resolve(patrol,terrier) {
        if (!exposed) return { zones:scanZones(board,prior,zones,sk), lost: 0 };
        const response=typeof patrol==='string' && B.fighterWing(patrol)?.kind!=='gun' ?
          {key:patrol,hit:false} : null;
        const survivors = B.scoutAirDefense(board, prior, zones, {
          cabot, patrol, terrier, attack:skill, sanshiki: sanshikiActive(side),
          onPatrolKill(){ if (response) response.hit=true; }
        }, coverage);
        commitTerrier(side,terrier);
        return { zones:scanZones(board,prior,survivors,sk), lost: planes - survivors.length, terrier,
          attacker:def?.key, skill, cabot, response };
      }
    };
  }

  // 整批侦察只演示一次拦截。仅用两片海域的中心定位，不读取舰位或侦察格。
  function animateScoutIntercept(mine,response,scoutArt) {
    if (!response || !B.fighterWing(response.key) || S.screen!=='battle' ||
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const own=$('#ownGrid'),enemy=$('#enemyGrid');
    if (!own?.animate || !enemy) return;
    const layer=airLayer(),base=seaCenter(mine?enemy:own),from=seaCenter(mine?own:enemy);
    const at=f=>({x:base.x+(from.x-base.x)*f,y:base.y+(from.y-base.y)*f});
    const meet=at(.52),launch=at(B.fighterWing(response.key).kind==='bvr' ? .12 : .30);
    const heading=flightHeading(base,from), impact=1350;
    flightPath(layer,aircraftArt(response.key,'combatPatrol'),[[0,base,heading,0],[720,launch,heading],[impact,launch,heading],
      [1760,at(.35),heading+90],[2320,base,heading+180,0]],.78);
    const path=[[0,from,heading+180,0],[600,at(.8),heading+180],[impact,meet,heading+180]];
    if (!response.hit) path.push([2000,at(.38),heading+180,0]);
    const plane=flightPath(layer,scoutArt,path,.9);
    fighterFire(layer,response.key,launch,response.hit?meet:{x:meet.x,y:meet.y-35},impact);
    if (response.hit) downPlane(layer,plane,meet,heading+180,impact,{intercepted:true});
  }

  function logScoutLoss(lost, mine, {cabot,response,attacker,skill}) {
    const scoutArt=aircraftArt(attacker,skill);
    animateScoutIntercept(mine,response,scoutArt);
    // 侦察机位置保密，双方只在对应海域中央看见击落提示。
    if (lost && typeof document !== 'undefined') {
      const grid = $(mine ? '#enemyGrid' : '#ownGrid');
      const from = cabot && $(mine ? '#ownGrid' : '#enemyGrid');
      if (grid && from) {
        const targets=Array.from({length:Math.min(lost,12)},()=>({art:scoutArt,shot:{intercepted:true}}));
        animateCabotAces(grid,seaCenter(from),!mine,targets);
      } else if (grid && !response?.hit) showImpact(seaCenter(grid),{intercepted:true});
    }
    if (lost) addLog(mine ? '我方侦察机被击落 ' + lost + ' 架，未能完成对应区域的侦察' :
      '我方防空击落 ' + lost + ' 架敌方侦察机', 'is-system');
  }

  function casualScoutShots(board, zones, prior, attacker, name, key) {
    const shots = zones.flatMap(z => buildAirScoutShots(board, [z.r, z.c], prior, attacker, name, key));
    shots.forEach((s, i) => { s.primary = i === 0; });
    if (shots.length && zones.length > 1) shots[0].scoutCenters = zones.map(z => [z.r, z.c]);
    return shots;
  }

  function buildAirScoutShots(board, center, prior, attacker, attackerName, skillKey) {
    const shots = [];
    const seenShips = {};
    const directional = skillKey === 'directionalSearch';
    const sunk = directional ? B.sunkKeys(board,prior) : null;
    const cells = directional ? directionalCells(...center) : B.scoutZonesFor(...center,1)[0].cells;
    for (const [r,c] of cells) {
      const res = B.resolveRecon(board, r, c);
      const contact = !!res.contact && !sunk?.has(res.ship);
      let revealCells = null;
      if (contact && !B.SKILLS[skillKey]?.instantSearch && !seenShips[res.ship]) {
        seenShips[res.ship] = true;
        const ship = board.find(function (s) { return s.key === res.ship; });
        revealCells = ship ? B.cellsOfShip(ship) : null;
      }
      shots.push({
        by: '', at:S.game.turnCount, r: r, c: c, hit: false, contact: contact,
        scout: true, sunk: false,
        ship: contact ? (res.ship || '') : '',
        shipName: contact ? (res.shipName || '') : '',
        cells: revealCells,
        allSunk: false, damage: 0, hp: 0, maxHp: 0, dmg: 0,
        skill: skillKey, scan: null, radar: null,
        action: 'skill', attacker: attacker, attackerName: attackerName, base: 0,
        primary: shots.length === 0,
      });
    }
    return shots;
  }

  function useCabotPatrol(shipKey) {
    const me = mySide();
    const def = B.fleetDef(shipKey);
    if (!def || def.key !== 'cabot') return;
    if (!S.game || S.game.phase !== 'battle' || S.game.turn !== me) return;
    if (actionUsed(me, 'skill') || isSkillCooling(me, def.key, 'cabotPatrol') ||
      skillLeft(me, def, 'cabotPatrol') <= 0) return;
    if (!activateCabotAces(me)) return;
    S.activeShip = def.key;
    S.armedSkill = null;
    S.armedSkillId = '';
    markAction(me, 'skill');
    addCooldown(me, def.key, 'cabotPatrol');
    addLog('卡伯特号·' + B.SKILLS.cabotPatrol.name + '：' + B.SKILLS.cabotPatrol.desc, 'is-system');
    if (S.mode === 'solo') switchAfterSkill('host');
    else if (S.role === 'host') hostAfterAction('host');
    else if (S.net) {
      S.net.publishShot(targetId(), {
        action: 'guestLocal', local: 'cabotPatrol', by: 'guest',
        ship: def.key, skill: 'cabotPatrol', turnCount:S.game.turnCount,
      });
      switchAfterSkill('guest');
    }
  }

  function scheduleBombardStun(side, key, until) {
    // 本轮已提交的攻击照常结算，压制从下一轮开始。
    if (S.game.sim) (roundPlan().bombardStuns ||= []).push({side,key,until});
    else ensureShipStun()[side][key] = until;
  }

  /* 波士顿号·本土轰炸：向地图外开炮，随机让敌方一艘幸存战舰 3 个敌方回合无法行动。 */
  function useHomeBombard(shipKey) {
    const me = mySide();
    const def = B.fleetDef(shipKey);
    if (!def || !isBostonKey(shipKey)) return;
    if (!S.game || S.game.phase !== 'battle' || S.game.turn !== me) return;
    if (S.pending || S.actionPending || actionUsed(me, 'skill')) return;
    if (isSkillCooling(me, def.key, 'homeBombard') || skillLeft(me, def, 'homeBombard') <= 0) return;
    if (planning()) return recordOrder({own:true,attacker:shipKey,skill:'homeBombard'});
    const foe = otherSide();
    ensureShipStun();
    // 用本机已知的击沉记录筛掉已沉敌舰（对手棋盘不可见，只能这样判断幸存）。
    const sunk = {};
    (S.game.shots || []).forEach(function (s) {
      if (s && s.by === me && s.sunk && s.ship) sunk[s.ship] = true;
    });
    const pool = (S.enemyFleet || []).filter(function (d) {
      return d && d.category !== 'submarine' && !sunk[d.key];
    });
    if (!pool.length) {
      toast('对方已经没有可压制的战舰', true);
      return;
    }
    const target = pool[Math.floor(Math.random() * pool.length)];
    const until = afterAttackRounds(3);
    scheduleBombardStun(foe, target.key, until);
    S.game.bombardUses[me] = (Number(S.game.bombardUses[me]) || 0) + 1;
    S.activeShip = def.key;
    S.armedSkill = null;
    S.armedSkillId = '';
    S.skillBranch = '';
    markAction(me, 'skill');
    addCooldown(me, def.key, 'homeBombard');
    addLog('波士顿号·本土轰炸：向地图外开炮，对方 ' + target.name + ' 接下来 3 个回合无法行动', 'is-hit');
    if (S.mode === 'solo') {
      switchAfterSkill('host');
      return;
    }
    if (S.role === 'host') {
      hostAfterAction('host');
      return;
    }
    if (S.net) {
      reportLocal({
        action: 'guestLocal', local: 'homeBombard', by: 'guest',
        target: target.key, ship: def.key, until: until,
      });
      switchAfterSkill('guest');
    }
  }

  /* ---------------- 主动声呐浮标 ----------------
   * 寿命：6 个自己的回合（投放当回合算第 1 个）。
   * 一轮共同结算推进 2 点；
   * 记成绝对时刻 until，到期条件统一用 turnCount < until（until 那一刻起失效）。 */
  const BUOY_OWN_TURNS = 6;
  const BUOY_LIFETIME = BUOY_OWN_TURNS * 2;

  function placeBeacon(side, def, r, c) {
    const rounds = matchSkill(def, B.SKILLS.aswBeacon).buoyRounds;
    // until 为失效的首个半回合。双方在同一回合投放时到期边界相同。
    const until = rounds ? (bigRound() - 1 + rounds) * 2 : (S.game.turnCount || 0) + BUOY_LIFETIME;
    const contacts = subList(side === 'host' ? 'guest' : 'host').filter(sub =>
      subShapeCells(sub).some(([x,y]) => Math.max(Math.abs(x-r),Math.abs(y-c)) <= 2));
    const detected = contacts.length > 0;
    if (!rounds) for (const sub of contacts) sub.exposed = true;
    const buoy = {r,c,until,detected,temporary:!!rounds};
    if (!S.game.buoys) S.game.buoys = {host:[],guest:[]};
    S.game.buoys[side].push(buoy);
    if (rounds) recordScoutUse(S.game,side,def.key,'aswBeacon');
    return buoy;
  }

  function buoyAlive(b) {
    if (!b) return false;
    const until = Number(b.until);
    if (!Number.isFinite(until)) return false;
    return (Number(S.game && S.game.turnCount) || 0) < until;
  }

  function refreshBuoys() {
    if (!S.game || S.game.phase !== 'battle') return;
    if (!S.game.buoys) S.game.buoys = { host: [], guest: [] };
    ['host', 'guest'].forEach(function (side) {
      const list = S.game.buoys[side] || [];
      const kept = list.filter(buoyAlive);
      if (kept.length !== list.length) {
        // 只提示自己的浮标到期，避免把对手的浮标位置/寿命当情报播出来。
        if (side === mySide()) addLog('主动声呐浮标到期失效，已从海域消失', 'is-system');
        S.game.buoys[side] = kept;
      }
      const foe = side === 'host' ? 'guest' : 'host';
      for (const sub of subList(foe)) {
        const cells = subShapeCells(sub);
        kept.forEach(function (b) {
          const hit = cells.some(function (p) {
            return Math.max(Math.abs(p[0] - b.r), Math.abs(p[1] - b.c)) <= 2;
          });
          if (hit) {
            if (!b.temporary) sub.exposed = true;
            if (!b.detected) {
              b.detected = true;
              if (side === mySide()) {
                addLog('反潜浮标在 ' + B.coord(b.r, b.c) + ' 范围内发现敌方潜艇', 'is-alert');
              }
            }
          }
        });
      }
    });
  }

  function appendBuoys(grid, list) {
    if (!grid) return;
    Array.prototype.forEach.call(document.querySelectorAll('.asw-buoy'), function (n) { n.remove(); });
    (list || []).forEach(function (b) {
      const el = document.createElement('span');
      el.className = 'asw-buoy';
      el.style.left = ((b.c + 1.5) / (B.SIZE + 1) * 100) + '%';
      el.style.top = ((b.r + 1.5) / (B.SIZE + 1) * 100) + '%';
      grid.appendChild(el);
    });
  }

  function resolveGannet(side, def, r, c) {
    const foe = side === 'host' ? 'guest' : 'host';
    const contacts = subList(foe).filter(sub => subShapeCells(sub).some(([x,y]) => Math.max(Math.abs(x-r), Math.abs(y-c)) <= 3));
    for (const sub of contacts) sub.gannetUntil = S.game.turnCount + 3;
    const found = contacts.length > 0;
    const who = side === mySide() ? '我方' : '对方';
    if (!found) {
      addLog(who + '塘鹅反潜机未发现潜艇', 'is-system');
    } else if (def.skills.includes('hunterCoordination') && Math.random() < 0.5) {
      removeSub(foe,contacts[0].key);
      addLog(who + '塘鹅反潜机触发猎潜协同，击沉潜艇', 'is-sunk');
      return finishDepthLoss(foe);
    } else {
      addLog(who + '塘鹅反潜机发现并标记潜艇，投弹未击沉', 'is-alert');
    }
    return false;
  }

  function useGannet(r, c) {
    const side = mySide();
    const def = B.fleetDef(S.armedSkill);
    if (!def?.skills.includes('gannet') || S.game.turn !== side || actionUsed(side,'skill') ||
        isSkillCooling(side,def.key,'gannet') || !B.inBounds(r,c)) return false;
    S.armedSkill = null;
    S.armedSkillId = '';
    markAction(side,'skill');
    addCooldown(side,def.key,'gannet');
    if (side === 'guest') {
      // 联机只由房主掷一次击沉判定。
      S.net.publishShot(targetId(), {action:'guestLocal', local:'gannet', by:side,
        ship:def.key, skill:'gannet', r, c, turnCount:S.game.turnCount});
    } else if (resolveGannet(side,def,r,c)) return true;
    if (S.mode === 'online' && side === 'host') hostAfterAction(side,def.key);
    else switchAfterSkill(side,def.key);
    return true;
  }

  // 烟幕随舰移动，舰位和掩护对象只保存在防守方棋盘。
  function smokePenalty(board,r,c,defenderSide,gun = false) {
    if (defenderSide === S.game.turn) return 0;
    const ship = board[B.shipAt(board,r,c)];
    return ship && (ship.smokeUntil >= S.game.turnCount || (gun && ship.escapeUntil >= S.game.turnCount)) ? 1 : 0;
  }

  function smokeTargets(sourceKey) {
    const sunk = B.sunkKeys(S.board,S.game.shots.filter(s => s.by !== mySide()));
    const source = S.board.find(s => s.key === sourceKey);
    if (!source || sunk.has(sourceKey)) return [];
    const cells = B.cellsOfShip(source);
    return S.board.filter(ship => !ship.ghost && !sunk.has(ship.key) &&
      B.cellsOfShip(ship).some(([r,c]) => cells.some(([y,x]) => Math.max(Math.abs(y-r),Math.abs(x-c)) <= 3)));
  }

  // 只清除已有标记，保留伤害、弹药记录和正在生效的侦察区。
  function clearSmokeMarks(side,key,misses) {
    const g = S.game;
    (g.smokeCleared ||= {})[side+'/'+key] = g.turnCount;
    if (g.exposed?.[side]) g.exposed[side] = g.exposed[side].filter(x => x.ship !== key);
    g.shots.forEach((s,i) => {
      if (s.by === side || s.selfFire || s.sunk) return;
      if (s.ship === key || (s.gunMiss && misses.includes(i))) s.obscured = true;
    });
  }

  function useSmokeEscape(key) {
    const side = mySide(), ship = S.board?.find(s => s.key === key && !s.ghost);
    if (S.pending || S.actionPending || !ship || !shipCanUseSkills(key,'smokeEscape') ||
        !registerSmoke(side,key,'smokeEscape')) return false;
    const cells = B.cellsOfShip(ship);
    const misses = [];
    S.game.shots.forEach((s,i) => {
      if (s.gunMiss && s.by !== side && !shotMarkExpired(s) && cells.some(([r,c]) => r === s.r && c === s.c)) misses.push(i);
    });
    clearSmokeMarks(side,key,misses);
    ship.escapeUntil = S.game.turnCount + ROUND_TICKS;
    saveBoard();
    markAction(side,'skill');
    S.armedSkill = null; S.armedSkillId = ''; S.skillBranch = '';
    addLog('利安得级施放烟幕，至下回合结束，来袭舰炮散布增加 1 格','is-you');
    if (S.mode === 'online' && S.role === 'host') hostAfterAction(side,key);
    else {
      if (S.mode === 'online') S.net.publishShot(targetId(),{action:'guestLocal',local:'smokeEscape',
        by:side,ship:key,turnCount:S.game.turnCount,misses});
      switchAfterSkill(side,key);
    }
    return true;
  }

  function registerSmoke(side,key,skill = 'smokeCover') {
    const def = B.fleetDef(key);
    if (!def?.skills.includes(skill) || S.game.phase !== 'battle' || S.game.turn !== side ||
        actionUsed(side,'skill') || actedShips(side)[key] || shipStunned(side,key) ||
        isSkillDisabled(side,key,skill) || isSkillCooling(side,key,skill) ||
        skillLeft(side,def,skill) <= 0) return false;
    recordScoutUse(S.game,side,key,skill);
    addCooldown(side,key,skill);
    return true;
  }

  function useSmokeCover(r,c) {
    const side = mySide(), key = S.armedSkill;
    if (S.pending || S.actionPending || S.armedSkillId !== 'smokeCover') return false;
    const targets = smokeTargets(key);
    const target = targets[B.shipAt(targets,r,c)];
    if (!target) {
      toast('请选择本舰或距本舰 3 格内的存活友舰',true);
      return false;
    }
    if (!registerSmoke(side,key)) return false;
    // 双方交替行动，施放后的第 1、3 个行动回合属于对方。
    target.smokeUntil = S.game.turnCount + 3;
    saveBoard();
    markAction(side,'skill');
    S.armedSkill = null; S.armedSkillId = ''; S.skillBranch = '';
    addLog(target.name + ' 获得烟幕掩护，持续 2 个敌方回合','is-you');
    if (S.mode === 'solo') switchAfterSkill(side,key);
    else if (S.role === 'host') hostAfterAction(side,key);
    else {
      S.net.publishShot(targetId(),{action:'guestLocal',local:'smokeCover',by:side,ship:key,turnCount:S.game.turnCount});
      switchAfterSkill(side,key);
    }
    return true;
  }

  function useAswBeacon(r, c) {
    const me = mySide();
    const active = B.fleetDef(S.armedSkill);
    if (!active?.skills.includes('aswBeacon') || S.armedSkillId !== 'aswBeacon') return false;
    if (actionUsed(me, 'skill') || isSkillCooling(me, active.key, 'aswBeacon') ||
      skillLeft(me, active, 'aswBeacon') <= 0) return false;
    const buoy = placeBeacon(me,active,r,c);
    const marked = buoy.detected;
    markAction(me, 'skill');
    addCooldown(me, active.key, 'aswBeacon');
    S.armedSkill = null;
    S.armedSkillId = '';
    addLog('反潜机在 ' + B.coord(r, c) + ' 投放信标' + (marked ? '，发现敌方潜艇' : '，未发现潜艇'), marked ? 'is-alert' : 'is-system');
    if (S.mode === 'solo') switchAfterSkill('host',active.key);
    else if (S.role === 'host') hostAfterAction('host',active.key);
    else if (S.net) {
      S.net.publishShot(targetId(), {
        action: 'guestLocal', local: 'aswBeacon', by: 'guest',
        mark: { r, c, marked }, buoy, turnCount: S.game.turnCount,
        ship: active.key, skill: 'aswBeacon',
      });
      switchAfterSkill('guest',active.key);
    }
    return true;
  }

  function aimAtOwnCell(r, c, x, y) {
    // 只用己方受损记录判断沉没。残骸保留在棋盘上，但不挡住同格的潜艇。
    const me = mySide();
    const received = S.game.shots.filter(s => s.by !== me);
    const sunk = B.sunkKeys(S.board, received);
    const live = sunk.size ? S.board.filter(ship => !sunk.has(ship.key)) : S.board;
    const ship = live[B.shipAt(live, r, c)];
    if (ship) {
      S.armedSkill = null;
      S.armedSkillId = '';
      S.skillBranch = '';
      S.torpedoMovePending = false;
      const def = B.fleetDef(ship.key);
      if (def) openShipSkills(def, x, y);
      renderBattle();
      return;
    }
    if (isSurfaceTorpedoSkill(S.armedSkillId) && S.torpedoEntryRow !== null) {
      toast('已选出发点，请点击敌方海域的目标格');
      return;
    }
    selfFire(r, c, live, received);
  }

  function selfFire(r, c, live, received) {
    if (B.fleetDef(S.armedSkill)?.category === 'submarine') { toast('潜艇位于敌方海域，请在敌方海域选择目标',true); return true; }
    if (S.armedSkillId === 'stLouisGun' && S.skillBranch) { toast('分区压制只能选择敌方海域的两个已发现目标',true); return true; }
    if (S.armedSkillId === 'taranto') { toast('塔兰托之夜请选择敌方海域', true); return true; }
    if (S.armedSkillId === 'pearlHarbor') {
      toast('偷袭珍珠港只能选择已发现的敌方格子', true);
      return true;
    }
    if (!S.game || S.game.phase !== 'battle' || S.game.turn !== mySide()) return false;
    const me = mySide();
    const active = S.armedSkill ? B.fleetDef(S.armedSkill) : null;
    if (!active) {
      toast('先选择一艘己方舰船的技能', true);
      return true;
    }
    const skillKey = S.armedSkillId || active.skill || active.key;
    if (isSkillDisabled(me, active.key, skillKey)) {
      toast('该技能已被终战宣告永久禁用', true);
      return true;
    }
    if (!shipCanUseSkills(active.key, skillKey)) {
      toast('该舰已沉没，无法发动技能', true);
      return true;
    }
    if (actionUsed(me, 'skill')) {
      toast('本回合技能已经用过', true);
      return true;
    }
    if (cooldownSet(me).has(active.key) || isSkillCooling(me, active.key, skillKey)) {
      toast('这个技能还在冷却', true);
      return true;
    }
    if (skillLeft(me, active, skillKey) <= 0) {
      toast('这个技能次数已经用完', true);
      return true;
    }
    // 敌方哥伦比亚号的突入舰停在我方海域：点它的格子可以正常打它（它不算己方舰船）。
    if (B.SKILLS[skillKey]?.missile) { toast('反舰导弹只能攻击敌方海域',true); return true; }
    if (planning()) return recordOrder({own:true,attacker:active.key,skill:skillKey,r,c,branch:S.skillBranch});
    const foeRaid = S.game.raiders && S.game.raiders[otherSide()];
    if (foeRaid && !foeRaid.expired) {
      const foeCells = B.cellsOfShip({ key: foeRaid.key, r: foeRaid.r, c: foeRaid.c, dir: foeRaid.dir || 'v' });
      if (foeCells.some(function (p) { return p[0] === r && p[1] === c; })) {
        const raidRes = resolveRaiderShot(otherSide(), r, c, skillKey, active.key);
        if (raidRes) {
          const raidShot = Object.assign({}, raidRes, {
            by: me, r: r, c: c, skill: skillKey, action: 'skill',
            attacker: active.key, attackerName: active.name, base: 1, primary: true,
            actionId: 'self-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
          });
          S.game.shots.push(raidShot);
          S.game.seq = S.game.shots.length;
          S.lastShot = raidShot;
          S.armedSkill = null;
          S.armedSkillId = '';
          S.skillBranch = '';
          markAction(me, 'skill');
          addCooldown(me, active.key, skillKey);
          addLog(active.name + ' 命中哥伦比亚号突入舰，造成 ' + raidRes.dmg + ' 伤害', 'is-hit');
          if (S.mode === 'solo') { switchAfterSkill(me, active.key, true); return true; }
          if (S.role === 'host') { hostAfterAction('host', active.key, true); return true; }
          if (S.net) {
            reportLocal( {
              action: 'guestLocal', local: 'columbiaHit', by: 'guest',
              ship: active.key, skill: skillKey, r: r, c: c, hp: raidRes.hp, dmg: raidRes.dmg,
            });
            switchAfterSkill('guest');
          }
          return true;
        }
      }
    }
    let shots = [];
    if (isVolleySkill(skillKey)) {
      shots = buildFletcherGunShots(live, [r, c], received, active.key, active.name, skillKey, me,
        false, false, false, null, '', subList(otherSide()).filter(conventionalTarget).flatMap(subShapeCells));
    } else if (isTorpedoSkillKey(skillKey)) {
      // 鱼雷用原棋盘确定本舰发射位置，沿途按受损记录跳过沉船。
      const built = buildTorpedoShots(S.board, skillKey, S.skillBranch || '', [r, c], received,
        active.key, active.name, me);
      if (built && built.invalid) {
        toast('当前海域无法按该技能结算', true);
        return true;
      }
      shots = (built && built.shots) || [];
    }
    if (!shots.length) {
      toast('该技能不能对己方海域使用', true);
      return true;
    }
    const enemySide = me === 'host' ? 'guest' : 'host';
    applySubHitsToShots(shots, me, true);
    shots.forEach(function (s) {
      // 开炮舰自身永远不会被自己的炮火误伤。
      if (s.hit && s.ship === active.key) {
        s.hit = false;
        s.contact = false;
        s.sunk = false;
        s.allSunk = false;
        s.ship = '';
        s.shipName = '';
        s.cells = null;
        s.damage = 0;
        s.dmg = 0;
        s.hp = 0;
        s.maxHp = 0;
        s.selfImmune = true;
      }
      s.by = enemySide;
      s.selfFire = true;
      s.privateSelf = true;
      s.owner = me;
      s.friendlyFire = !!s.hit;
    });
    B.carrierDefenses(S.board, received, shots, !!(S.game.carrierUses && S.game.carrierUses[me].unsinkable));
    S.game.shots.push.apply(S.game.shots, shots);
    S.game.seq = S.game.shots.length;
    S.lastShot = shots[shots.length - 1];
    S.armedSkill = null;
    S.armedSkillId = '';
    S.skillBranch = '';
    markAction(me, 'skill');
    addGunCooldown(me, active.key, skillKey, shots);
    shots.forEach(logShot);
    if (!S.game.sim && sideFleetDefeated(me)) {
      S.game.phase = 'over';
      S.game.winner = enemySide;
    }
    if (S.mode === 'solo') {
      // 向自己海域开炮（含盲射击沉敌方潜艇）也属于一次攻击 → 和普通炮击一样换手
      if (S.game.phase !== 'over') switchAfterSkill('host', active.key, true);
      else renderAll();
    } else if (S.role === 'host') {
      if (S.game.phase !== 'over') hostAfterAction('host', active.key, true);
    } else if (S.net) {
      reportLocal( {
        action: 'guestLocal', local: 'selfFire', by: 'guest',
        shots: shots, ship: active.key, skill: skillKey,
      });
      if (S.game.phase !== 'over') switchAfterSkill('guest', active.key, true);
    }
    return true;
  }

  function appendSoloStrike(shots) {
    for (const s of shots) {
      s.by = 'host';
      if (S.game.sim) s.at = S.game.turnCount;
      S.game.shots.push(s);
    }
    B.applySurvival(S.game, shots);
  }

  function soloFire(r, c, action, missileChoice) {
    if (planning()) return planFire(r,c,action);
    if (S.game.phase !== 'battle' || S.game.turn !== 'host') return;
    const active = (S.armedSkill && B.fleetDef(S.armedSkill)) || ensureActiveShip();
    if (!active) return;
    const skillKey = S.armedSkillId || active.skill || active.key;
    const tarantoRepeatNow = skillKey === 'taranto' && B.tarantoReady(S.game, 'host');
    if (actedShips('host')[active.key] && !tarantoRepeatNow && !craneReady('host',active.key)) { toast('该舰本回合已经行动过', true); return; }
    const branch = S.skillBranch || '';
    if (isSkillDisabled('host', active.key, skillKey)) {
      toast('该技能已被终战宣告永久禁用', true);
      return;
    }
    if (shipStunned('host', active.key)) {
      toast('该舰被压制，本回合无法使用技能', true);
      return;
    }
    if (!shipCanUseSkills(active.key, skillKey)) {
      toast('该舰已沉没，无法发动技能', true);
      return;
    }
    if (action === 'skill' && guardBlocksTarget('guest', r, c)) {
      toast('约翰斯顿号正在死战，必须攻击它', true);
      return;
    }
    const colCharge = active.key === 'columbia' && S.game.columbiaActive && S.game.columbiaActive.host;
    if (colCharge && action === 'skill' &&
      !isDiscoveredTargetCell(S.game.shots.filter(function (s) { return s.by === 'host'; }), r, c, 'host') &&
      !columbiaVisionCovers('host', r, c)) {
      toast('负伤冲锋后只能攻击已发现的目标', true);
      return;
    }
    const repeatRaid = skillKey === 'taranto' && B.tarantoReady(S.game, 'host');
    const freeFight = active.key === 'maryland' && skillKey === 'coloradoGun' &&
      S.game.fightMary && S.game.fightMary.host;
    if (actionUsed('host', action) && !freeFight && !repeatRaid && !craneReady('host',active.key) && !freeDeckScout('host',active.key,skillKey)) return;
    if (action === 'skill' && B.SKILLS[skillKey]?.subTool) {
      const data = resolveSubTool(S.aiBoard,'host',skillKey,r,c,active.key);
      if (!data) { toast('目标不合法，请选择范围内可用的格子',true); return; }
      S.armedSkill = null;
      S.armedSkillId = '';
      commitSubTool('host',skillKey,data,active.key);
      return;
    }
    let shot = null;
    let res = null;

    if (action === 'skill' && isTorpedoSkillKey(skillKey)) {
      if (isSkillCooling('host', active.key, skillKey) || skillLeft('host', active, skillKey) <= 0) return;
      const prior = S.game.shots.filter(function (s) { return s.by === 'host'; });
      const built = buildTorpedoShots(S.aiBoard, skillKey, branch, [r, c], prior, active.key, active.name, 'host', S.torpedoEntryRow);
      if (built.invalid) {
        toast(built.range ? ('目标超出鱼雷射程（' + torpedoRangeOf(active.key, skillKey) + ' 格）') :
          (built.tbd ? '找不到潜艇或鱼雷不可用' : '精准射击只能打已经侦察过的格子'), true);
        return;
      }
      if (!built.shots.length) return;
      S.armedSkill = null;
      S.armedSkillId = '';
      S.skillBranch = '';
      if ((B.SKILLS[skillKey] || {}).selfExpose && active.category !== 'submarine') {
        exposeShip('host', active.key, ownShipCells(active.key));
      }
      markAction('host', 'skill');
      markShipActedAfterSkill('host', active.key);
      addCooldown('host', active.key, skillKey);
      // 常规攻击发生在敌方半场；敌方潜艇不在那里，潜艇命中只由己方海域盲射处理。
      appendSoloStrike(built.shots);
      S.game.seq = S.game.shots.length;
      S.game.ts = Date.now();
      refreshCooldowns('host');
      refreshCooldowns('guest');
      S.lastShot = built.shots[built.shots.length - 1];
      const sunkAny = built.shots.some(function (s) { return s.sunk; });
      if (!S.game.sim && sideFleetDefeated('guest')) {
        S.game.phase = 'over';
        S.game.winner = 'host';
      } else if (!S.game.sim && skillKey === 'singleTorpedo') {
        S.torpedoMovePending = true;
        S.subPreviewDir = ''; S.subMoveMode = true;
        for (const sub of subList('host')) sub.canMove = true;
        addLog(active.name + '发射鱼雷后立即选择移动力范围内的位置移动', 'is-system');
        toast('鱼雷已发射！请点击高亮格子，把潜艇移动到移动力范围内', true);
      }
      built.shots.forEach(logShot);
      S.loggedSeq = S.game.shots.length;
      renderBattle();
      if (S.game.phase === 'over') {
        showOver();
        return;
      }
      if (S.game.turn === 'guest') S.aiTimer = setTimeout(soloAiTurn, 720);
      return;
    }

    if (action === 'skill' && isVolleySkill(skillKey)) {
      if (isSkillCooling('host', active.key, skillKey) || skillLeft('host', active, skillKey) <= 0) return;
      // 舰炮射程：只限舰炮，鱼雷/舰载机不受影响
      if (skillKey === 'deckGun') {
        if (!subTargetOk(subByKey('host',active.key),skillKey,r,c)) { toast('甲板炮射程为艇艏周围 5 格',true); return; }
      } else if ((B.SKILLS[skillKey] || {}).gun) {
        const forward = gunForwardDeployed('host', active.key);
        const range = gunRangeOf(active.key, skillKey, forward,'host',flagRangeMark('host',active.key,r,c));
        if (!gunDepthOk('host', c, range)) {
          toast('当前射程仅覆盖敌方前 ' + gunRangeText(range), true);
          return;
        }
      }
      const prior = S.game.shots.filter(function (s) { return s.by === 'host'; });
      if (B.SKILLS[skillKey]?.missile && !missileAimOk('host',active.key,skillKey,r,c)) return;
      if (needsAirContact(active,skillKey) && !isDiscoveredTargetCell(prior, r, c, 'host')) {
        toast('空袭只能攻击已发现的目标', true);
        return;
      }
      const shots = B.SKILLS[skillKey]?.missile
        ? missileVolley(S.aiBoard,[r,c],prior,active.key,active.name,skillKey,'guest',missileChoice)
        : buildFletcherGunShots(S.aiBoard, [r, c], prior, active.key, active.name, skillKey, 'guest',
        undefined, gunForwardDeployed('host', active.key), steadySupportFor(active.key), undefined, branch);
      if (!shots.length) return;
      if (active.category === 'submarine') subAttack(subByKey('host',active.key), skillKey, shots);
      S.armedSkill = null;
      S.armedSkillId = '';
      S.skillBranch = '';
      if (freeFight) {
        S.game.fightMary.host = false;
      } else if (!repeatRaid && !craneReady('host',active.key)) {
        markAction('host', 'skill');
      }
      // 使用技能后该舰本回合不能再移动（塔兰托连击仍在进行时除外）
      if (!repeatRaid) markShipActedAfterSkill('host', active.key);
      addGunCooldown('host', active.key, skillKey, shots);
      finishSortie(S.game, 'host', shots);
      if (skillKey === 'pearlHarbor') shots[0].at = S.game.turnCount;
      if (!S.game.sim && skillKey === 'doolittleRaid') {
        S.game.stun.guest = true;
        scheduleDoolittleSkip('guest');
      }
      // 常规攻击不判定敌方半场的潜艇。
      appendSoloStrike(shots);
      S.game.seq = S.game.shots.length;
      S.game.ts = Date.now();
      refreshCooldowns('host');
      refreshCooldowns('guest');
      S.lastShot = shots[shots.length - 1];
      if (!S.game.sim && sideFleetDefeated('guest')) {
        S.game.phase = 'over';
        S.game.winner = 'host';
      }
      shots.forEach(logShot);
      S.loggedSeq = S.game.shots.length;
      renderBattle();
      if (S.game.phase === 'over') {
        showOver();
        return;
      }
      if (S.game.turn === 'guest') S.aiTimer = setTimeout(soloAiTurn, 720);
      return;
    }

    if (action === 'skill' && (B.SKILLS[skillKey] || {}).scout) {
      if (isSkillCooling('host', active.key, skillKey) || skillLeft('host', active, skillKey) <= 0) return;
      const incoming = S.game.shots.filter(s => s.by === 'host');
      const sunk = B.sunkKeys(S.aiBoard, incoming);
      const sortie = prepareScoutFlight(S.aiBoard, incoming, active, skillKey, r, c, 'guest',S.skillBranch);
      const canReact = sortie.canReact;
      const patrol = canReact && aiAirPatrol(skillKey);
      const aa = sanshikiShip('guest');
      if (aa && sunk.has(aa.key)) S.game.sanshiki.guest = false;
      else if (canReact && B.canReachAircraft('sanshikiAA',skillKey) && aa && !sanshikiActive('guest') && Math.random() < 0.55) S.game.sanshiki.guest = true;
      const flight = sortie.resolve(patrol,canReact && terrierBatch(terrierSource('guest',skillKey,sortie.targets)));
      logScoutLoss(flight.lost,true,flight);
      if (B.SKILLS[skillKey].sensor || (battleMoveEnabled() && !B.SKILLS[skillKey].instantSearch) || !flight.zones.length) {
        recordScoutUse(S.game, 'host', active.key, skillKey);
        if (flight.zones.length) {
          storeScoutZones(S.game, 'host', flight.zones, active.key);
          const contacts = S.aiBoard.filter(sh => !sh.ghost && !sunk.has(sh.key) &&
            B.cellsOfShip(sh).some(([r,c]) => flight.zones.some(z => z.cells.some(([y,x]) => r===y && c===x))));
          recordMultiScout(S.game,'host',active.key,contacts.map(sh => ({ship:sh.key})));
          detectScoutZonesSolo();
        }
        S.armedSkill = null;
        S.armedSkillId = '';
        S.skillBranch = '';
        settleDeckScout('host',active.key,skillKey,flight.zones.length > 0);
        addCooldown('host', active.key, skillKey);
        S.game.ts = Date.now();
        refreshCooldowns('host');
        refreshCooldowns('guest');
        if (flight.zones.length) {
          const sk=B.SKILLS[skillKey];
          addLog('「'+active.name+'」'+sk.name+'，'+flight.zones.length+' 架，'+
            (sk.sensor==='snapshot'?'仅侦察一次':'持续 '+(sk.rounds||2)+' 回合'),'is-system');
        }
        renderBattle();
        if (S.game.turn === 'guest') S.aiTimer = setTimeout(soloAiTurn, 720);
        return;
      }
      // 瞬时搜索和休闲模式侦察只记录当次结果，不生成持续侦察区。
      const prior = S.game.shots.filter(function (s) { return s.by === 'host'; });
      const shots = casualScoutShots(S.aiBoard, flight.zones, prior, active.key, active.name, skillKey);
      if (!shots.length) return;
      verifyFakeWrecks(S.game,'host',{shots});
      finishSortie(S.game, 'host', shots);
      S.armedSkill = null;
      S.armedSkillId = '';
      S.skillBranch = '';
      settleDeckScout('host',active.key,skillKey,flight.zones.length > 0);
      addCooldown('host', active.key, skillKey);
      shots.forEach(function (s) { s.by = 'host'; S.game.shots.push(s); });
      S.game.seq = S.game.shots.length;
      S.game.ts = Date.now();
      refreshCooldowns('host');
      refreshCooldowns('guest');
      S.lastShot = shots[shots.length - 1];
      shots.forEach(logShot);
      S.loggedSeq = S.game.shots.length;
      renderBattle();
      if (S.game.turn === 'guest') S.aiTimer = setTimeout(soloAiTurn, 720);
      return;
    }

    if (action === 'recon') {
      res = B.resolveRecon(S.aiBoard, r, c);
      shot = {
        by: 'host', r: r, c: c, hit: false, contact: !!res.contact,
        sunk: false, ship: res.ship || '', shipName: res.shipName || '', cells: null,
        allSunk: false, damage: 0, hp: 0, maxHp: 0, dmg: 0, skill: '',
        scan: null, radar: null, action: 'recon',
        attacker: active.key, attackerName: active.name, base: 0,
      };
      markAction('host', 'recon');
    } else {
      const skill = S.armedSkill === active.key ? (S.armedSkillId || active.skill || active.key) : '';
      if (!skill || isSkillCooling('host', active.key, skill) || skillLeft('host', active, skill) <= 0) return;
      B.setAttackContext(active.key);
      const base = active.damage || 1;
      const prior = S.game.shots.filter(function (s) { return s.by === 'host'; });
      res = applyGrayGhost(B.resolveShot(S.aiBoard, r, c, prior, skill, base), S.aiBoard, 'guest');
      shot = {
        by: 'host', r: r, c: c, hit: res.hit, contact: !!res.hit,
        ghost: !!res.ghost, refused: !!res.refused,
        sunk: res.sunk, ship: res.ship, shipName: res.shipName,
        cells: res.cells, allSunk: res.allSunk,
        damage: res.damage, hp: res.hp, maxHp: res.maxHp,
        skill: res.skill, dmg: res.dmg, scan: res.scan, radar: res.radar,
        action: 'skill', attacker: active.key, attackerName: active.name, base: base,
      };
      applyCarrierDefenses([shot], S.aiBoard, prior, 'guest');
      if (!craneReady('host',active.key)) markAction('host', 'skill');
      markShipActedAfterSkill('host', active.key);
      addCooldown('host', active.key, skill);
    }

    S.armedSkill = null;
    S.armedSkillId = '';
    S.skillBranch = '';
    appendSoloStrike([shot]);
    S.game.seq = S.game.shots.length;
    S.game.ts = Date.now();
    refreshCooldowns('host');
    refreshCooldowns('guest');
    S.lastShot = shot;
    if (!S.game.sim && sideFleetDefeated('guest')) {
      S.game.phase = 'over';
      S.game.winner = 'host';
    }
    logShot(shot);
    S.loggedSeq = S.game.shots.length;
    renderBattle();
    if (S.game.phase === 'over') {
      showOver();
      return;
    }
    if (!S.game.sim && S.game.turn === 'guest') S.aiTimer = setTimeout(soloAiTurn, 720);
  }

  function hostAfterAction(side, actingKey, _skill, moved) {
    if (S.mode !== 'online' || S.role !== 'host') return;
    if (S.game.phase !== 'battle') return;
    // 手动结束回合模型：行动后不再自动换手（由玩家点「结束回合」）。
    const actingNow = actingKey || (S.lastShot && S.lastShot.attacker) || S.activeShip || '';
    const lcFree = S.game.lastCrane && S.game.lastCrane[side];
    const lcApplies = !!(lcFree && lcFree.ship && !lcFree.used && lcFree.ship === actingNow && !(moved && S.game.sim) &&
      (Number(S.game.turnCount) || 0) >= Number(lcFree.ready));
    if (lcApplies) {
      lcFree.used = true;
      // 最后之鹤：这次行动不消耗技能点
      ensureSp();
      S.game.sp[side] = Math.min(spLimit(side), (Number(S.game.sp[side]) || 0) + 1);
      if (S.game.actions && S.game.actions[side]) S.game.actions[side].skill = false;
    } else markShipActed(side, actingNow, moved);
    if (S.game.sim && S.game.sim.stage !== 'plan') return;
    refreshBuoys();
    S.game.ts = Date.now();
    saveHostGame();
    if (S.net) {
      publishBattleState(S.game);
      S.net.setHostState({ lobbyReady: S.lobbyReady, phase: S.game.phase, guestId: S.game.guestId || null, ready: true });
    }
    renderAll();
  }

  function applyDiveToResult(res, board, side, r, c) {
    if (!res || !res.hit) return res;
    const idx = B.shipAt(board, r, c);
    if (idx < 0) return res;
    const ship = board[idx];
    if (!isDiving(side, ship.key)) return res;
    return {
      hit: false, contact: true, sunk: false, ship: ship.key, shipName: ship.name,
      cells: null, allSunk: false, damage: 0, hp: 0, maxHp: 0, dmg: 0,
      scan: res.scan, radar: res.radar,
    };
  }

  function reconContactFor(side, board, r, c, contact) {
    if (!contact) return false;
    const idx = B.shipAt(board, r, c);
    if (idx < 0) return false;
    return !isDiving(side, board[idx].key);
  }

  function guardTauntPoint(side) {
    const g = guardState(side);
    if (!g) return null;
    if (g.cells && g.cells.length) {
      return g.cells[Math.floor(Math.random() * g.cells.length)];
    }
    return guardCell(side);
  }

  function applyGuardToResult(res, side, r, c) {
    const g = guardState(side);
    if (!g || !res || !res.hit) return res;
    const idx = B.shipAt(S.board || [], r, c);
    if (idx < 0 || (S.board || [])[idx].key !== g.ship) return res;
    const raw = Number(res.dmg) || Number(res.damage) || 0;
    return {
      hit: false, contact: true, sunk: false, ship: g.ship,
      shipName: (B.fleetDef(g.ship) || {}).name || '', cells: null, allSunk: false,
      damage: 0, hp: 0, maxHp: 0, dmg: 0, scan: res.scan, radar: res.radar,
      guardDamage: raw, guardBlocked: true,
    };
  }

  function addGuardDamage(side, amount) {
    ensureGuardState();
    const g = S.game.guard[side];
    if (!g || !(Number(g.until) > Number(S.game.turnCount))) return;
    g.damage = (Number(g.damage) || 0) + Math.max(0, Number(amount) || 0);
  }

  function checkGuardExpiry() {
    if (S.mode !== 'solo' && !(S.mode === 'online' && S.role === 'host')) return false;
    ensureGuardState();
    let changed = false;
    ['host', 'guest'].forEach(function (side) {
      const g = S.game.guard[side];
      if (!g || Number(S.game.turnCount) < Number(g.until)) return;
      const raw = Math.max(0, Number(g.damage) || 0);
      const def = B.fleetDef(g.ship);
      const hp = def ? def.hp : 1;
      const sunk = raw >= hp;
      if (raw > 0) {
        const cells = (g.cells && g.cells.length) ? g.cells : [[0, 0]];
        const shot = {
          by: side === 'host' ? 'guest' : 'host', at:S.game.turnCount,
          r: cells[0][0], c: cells[0][1], hit: true, contact: true,
          sunk: sunk, ship: g.ship, shipName: def ? def.name : g.ship,
          cells: sunk ? cells : null, allSunk: false,
          damage: sunk ? 0 : hp - raw, hp: Math.max(0, hp - raw), maxHp: hp,
          dmg: raw, skill: '', scan: null, radar: null, action: 'skill',
          attacker: '', attackerName: '死战', base: 0,
        };
        S.game.shots.push(shot);
        S.game.seq = S.game.shots.length;
        addLog((def ? def.name : g.ship) + ' 死战结束，累计承受 ' + raw + ' 伤害' +
          (sunk ? '，沉没' : '，剩 ' + (hp - raw) + ' HP'), sunk ? 'is-sunk' : 'is-hit');
        S.loggedSeq = S.game.seq;
      }
      S.game.guard[side] = null;
      changed = true;
      if (sunk && !S.game.sim && sideFleetDefeated(side)) {
        S.game.phase = 'over';
        S.game.winner = side === 'host' ? 'guest' : 'host';
      }
    });
    if (changed) {
      S.game.ts = Date.now();
      if (S.mode === 'online' && S.role === 'host') {
        saveHostGame();
        if (S.net) publishBattleState(S.game);
      }
    }
    return changed;
  }

  function escapeSubDive(side,key) {
    const sub = key ? subByKey(side,key) : subList(side).find(s => s.exposed);
    if (!sub || !sub.exposed) return false;
    const board = subBoardFor(sub.owner);
    const cells = Object.keys(subLegalMoves(board, sub));
    const safe = [];
    cells.forEach(function (key) {
      const p = key.split(',').map(Number);
      const test = Object.assign({}, sub, { r: p[0], c: p[1] });
      if (!subCanOccupy(board, test, p[0], p[1], test.dir)) return;
      if (subAdjacentToShip(board, test, side)) return;
      if (subTravelPath(board, sub, p[0], p[1], side).collision) return;
      safe.push(p);
    });
    if (!safe.length) return false;
    const dest = safe[Math.floor(Math.random() * safe.length)];
    sub.surfaceUntil=0;
    recordSubTravel(sub,subTravelPath(board,sub,dest[0],dest[1],side));
    sub.exposed = false;
    sub.canMove = true;
    sub.moved = true;
    sub.approx = false;
    sub.sonar = subSonarResults(board, sub);
    addLog('潜艇紧急下潜，重新隐藏并转移至 ' + B.LETTERS[sub.c] + (sub.r + 1), 'is-system');
    return true;
  }

  function useWoundedCharge(shipKey) {
    if (B.rudderLocked(S.game, mySide(), 'columbia')) { toast('命中舵机，本回合无法移动', true); return; }
    if (!S.game || S.game.phase !== 'battle' || S.game.turn !== mySide()) return;
    const side = mySide();
    const def = B.fleetDef(shipKey);
    const ship = (S.board || []).find(function (s) { return s.key === shipKey && !s.ghost; });
    if (!def || !ship) return;
    if (def.key !== 'columbia') return;
    if (actionUsed(side, 'skill') || isSkillCooling(side, shipKey, 'woundedCharge') ||
      skillLeft(side, def, 'woundedCharge') <= 0) return;
    const dmg = B.damageByShip(S.board || [], S.game.shots.filter(function (s) {
      return s.by !== side;
    }))[shipKey] || 0;
    if (dmg <= 0) {
      toast('哥伦比亚号必须先受伤才能冲锋', true);
      return;
    }
    const edgeC = side === 'host' ? 0 : B.SIZE - 1;
    const oldCells = B.cellsOfShip(ship);
    if (!S.game.staleRecon) S.game.staleRecon = { host: [], guest: [] };
    oldCells.forEach(function (p) {
      if (!S.game.staleRecon[side].some(function (q) { return q[0] === p[0] && q[1] === p[1]; })) {
        S.game.staleRecon[side].push([p[0], p[1]]);
      }
    });
    const idx = S.board.indexOf(ship);
    if (idx >= 0) S.board.splice(idx, 1);
    if (!S.game.raiders) S.game.raiders = { host: null, guest: null };
    const priorDmg = B.damageByShip(S.board, S.game.shots.filter(function (s) { return s.by !== side; }))[shipKey] || 0;
    const raiderHp = Math.max(1, (Number(def.hp) || 1) - priorDmg);
    S.game.raiders[side] = {
      key: ship.key, r: 8, c: edgeC, dir: 'v',
      lastMovedAt: S.game.turnCount, hp: raiderHp, maxHp: Number(def.hp) || 1,
    };
    // 交界中点若有敌方舰体（本地可见的敌方棋盘或已侦察到的格子），向上/下挪开避免重叠。
    (function avoidRaiderOverlap() {
      const known = {};
      const foeBoard = S.mode === 'solo' ? S.aiBoard : null;
      (foeBoard || []).forEach(function (s) {
        if (!s || s.ghost) return;
        B.cellsOfShip(s).forEach(function (p) { known[p[0] + ',' + p[1]] = true; });
      });
      (S.game.shots || []).forEach(function (s) {
        if (!s || s.by !== side) return;
        if (Array.isArray(s.cells)) s.cells.forEach(function (p) { known[p[0] + ',' + p[1]] = true; });
        if (s.hit || s.contact) known[Number(s.r) + ',' + Number(s.c)] = true;
      });
      const raid = S.game.raiders[side];
      const cellsOf = function (rr) { return B.cellsOfShip({ key: raid.key, r: rr, c: raid.c, dir: raid.dir }); };
      if (!cellsOf(raid.r).some(function (p) { return known[p[0] + ',' + p[1]]; })) return;
      for (let dr = 1; dr <= 12; dr++) {
        for (let k = 0; k < 2; k++) {
          const nr = raid.r + (k === 0 ? -dr : dr);
          if (nr < 0 || nr > B.SIZE - 1) continue;
          const cells = cellsOf(nr);
          if (cells.every(function (p) { return B.inBounds(p[0], p[1]) && !known[p[0] + ',' + p[1]]; })) {
            raid.r = nr;
            return;
          }
        }
      }
    })();
    if (!S.game.columbiaActive) S.game.columbiaActive = { host: false, guest: false };
    S.game.columbiaActive[side] = true;
    S.activeShip = shipKey;
    S.armedSkill = null;
    S.armedSkillId = '';
    S.skillBranch = '';
    markAction(side, 'skill');
    addCooldown(side, shipKey, 'woundedCharge');
    addLog('哥伦比亚号负伤冲锋，突入敌方海域（点击突入的舰体可移动，最远 4 格）', 'is-system');
    if (S.mode === 'solo') {
      switchAfterSkill('host');
    } else if (S.role === 'host') {
      hostAfterAction('host');
    } else if (S.net) {
      S.net.publishShot(targetId(), {
        action: 'guestLocal', local: 'woundedCharge', by: 'guest',
        raider: S.game.raiders[side], shipKey: shipKey,
      });
      switchAfterSkill('guest');
    }
  }

  function useDive(shipKey) {
    if (!S.game || S.game.phase !== 'battle' || S.game.turn !== mySide()) return;
    if (S.pending || S.actionPending || actionUsed(mySide(), 'skill')) return;
    ensureDiveState();
    const def = B.fleetDef(shipKey);
    if (!def) return;
    if (isSkillCooling(mySide(), def.key, 'dive') || isDiving(mySide(), def.key)) return;
    if (skillLeft(mySide(), def, 'dive') <= 0) return;
    const sub = subByKey(mySide(),shipKey);
    if (!sub || !sub.exposed) {
      toast('只有潜艇被发现后才能下潜脱身', true);
      return;
    }
    if (!subMoveRangeOf(sub)) return toast('电量不足，无法下潜转移，请先充电',true);
    S.subMoveKey = S.activeShip = def.key;
    S.armedSkill = null;
    S.armedSkillId = '';
    S.skillBranch = '';
    if (S.mode === 'online' && S.role !== 'host') {
      S.actionPending = true;
      S.net.publishShot(targetId(), {
        seq: S.game.seq, by: 'guest', action: 'dive', attacker: def.key,
      });
      const guestSub = sub;
      if (guestSub) {
        guestSub.surfaceUntil = 0;
        guestSub.exposed = false;
        guestSub.canMove = true;
        S.diveMovePending = true;
        S.subPreviewDir = ''; S.subMoveMode = true;
      }
      renderBattle();
      return;
    }
    const subNow = sub;
    if (!subNow) return;
    subNow.surfaceUntil = 0;
    subNow.exposed = false;
    subNow.canMove = true;
    subNow.moved = true;
    subNow.approx = false;
    subNow.sonar = subSonarResults(subBoardFor(subNow.owner), subNow);
    S.game.diveUses[mySide()].push(def.key);
    S.diveMovePending = true;
    S.subPreviewDir = ''; S.subMoveMode = true;
    markAction(mySide(), 'skill');
    addCooldown(mySide(), def.key, 'dive');
    addLog('潜艇紧急下潜，立即选择移动力范围内的位置移动', 'is-system');
    if (S.mode === 'solo') {
      renderBattle();
      return;
    }
    S.game.ts = Date.now();
    saveHostGame();
    if (S.net) publishBattleState(S.game);
    renderBattle();
  }

  function useGuard(shipKey) {
    if (!S.game || S.game.phase !== 'battle' || S.game.turn !== mySide()) return;
    if (S.pending || S.actionPending || actionUsed(mySide(), 'skill')) return;
    ensureGuardState();
    const def = B.fleetDef(shipKey);
    if (!def) return;
    if (isSkillCooling(mySide(), def.key, 'johnston') || guardState(mySide())) return;
    if (skillLeft(mySide(), def, 'johnston') <= 0) return;
    S.activeShip = def.key;
    S.armedSkill = null;
    S.armedSkillId = '';
    S.skillBranch = '';
    const cells = ownShipCells(def.key);
    if (S.mode === 'solo') {
      markAction('host', 'skill');
      S.game.guardUses.host.push(def.key);
      S.game.guard.host = { ship: def.key, until: (S.game.turnCount || 0) + GUARD_SPAN, damage: 0, cells: cells };
      exposeShip('host', def.key, cells);
      addCooldown('host', def.key, 'johnston');
      addLog(def.name + ' 发动死战，位置暴露', 'is-system');
      S.game.ts = Date.now();
      renderBattle();
      return;
    }
    if (S.role === 'host') {
      markAction('host', 'skill');
      S.game.guardUses.host.push(def.key);
      S.game.guard.host = { ship: def.key, until: (S.game.turnCount || 0) + GUARD_SPAN, damage: 0, cells: cells };
      exposeShip('host', def.key, cells);
      addCooldown('host', def.key, 'johnston');
      addLog(def.name + ' 发动死战，位置暴露', 'is-system');
      hostAfterAction('host');
      return;
    }
    S.actionPending = true;
    S.net.publishShot(targetId(), {
      seq: S.game.seq, by: 'guest', action: 'guard', attacker: def.key,
      expose: [{ ship: def.key, cells: cells }],
    });
    renderBattle();
  }

  /* ================= 肉鸽对战：局内抽卡与卡牌结算 =================
   * 卡牌 / 抽卡节奏全部来自 B.ROGUE（board.js）的配置。
   * 规则：卡牌不消耗技能点、不占「本回合已行动」，同一回合可以用多张；
   *      但必须是自己回合、且没有等待对手回执时才能用。
   * 结算归属：单机/房主本地直接改 S.game；客人把结果上报房主，由房主并入共享快照。
   */

  function cleanCardEffects(src) {
    const used = {};
    for (const type of Object.keys(B.ROGUE.cards)) {
      if (Number.isInteger(src?.used?.[type])) used[type] = src.used[type];
    }
    return {
      used,
      subKey: typeof src?.subKey === 'string' ? src.subKey : '',
      subQueue: Array.isArray(src?.subQueue) ? src.subQueue.filter(k => typeof k === 'string') : [],
      bonus: Math.max(0, Math.min(2, Number(src?.bonus) || 0)),
      barrage: Number(src?.barrage) || 0,
      calibration: Number(src?.calibration) || 0,
      intel: Array.isArray(src?.intel) ? src.intel.filter(x => x && B.inBounds(x.r, x.c)).slice(-30).map(x => ({ ...x })) : []
    };
  }

  function isReinforcement(card) {
    return !!card && rogueCardDef(card.type)?.category === '补船';
  }

  function isReplacement(card) {
    return !!card && rogueCardDef(card.type)?.category === '舰船升级';
  }

  function rogueUsed(side, type) {
    const turn = ensureRogueState().effects[side].used[type];
    return turn != null && (rogueCardDef(type)?.once || turn === turnsStartedFor(side));
  }

  function canPlayRogue(side, card) {
    const g = S.game;
    return g?.battleMode === 'rogue' && g.phase === 'battle' && g.turn === side &&
      !g.stun?.[side] && card && bigRound() >= (rogueCardDef(card.type)?.from || 1) && rogueFindCard(side, card.id)?.type === card.type && !rogueUsed(side, card.type);
  }

  function rogueBonus(side) {
    if (S.game?.battleMode !== 'rogue' || S.game.turn !== side || !rogueUsed(side, 'speed')) return 0;
    return ensureRogueState().effects[side].bonus || 0;
  }

  function rogueIntel(side) {
    if (S.game?.battleMode !== 'rogue') return [];
    return (ensureRogueState().effects[side].intel || []).filter(x => S.game.turnCount - x.at < 4);
  }

  // 从出牌时的战报位置开始检查，预览、取消瞄准和网络重试都不消耗加成。
  function rogueGunBuff(side, type) {
    if (S.game?.battleMode !== 'rogue' || side !== S.game.turn) return false;
    const fx = ensureRogueState().effects[side];
    if (!fx || fx.used[type] == null || turnsStartedFor(side) - fx.used[type] > (type === 'calibration' ? 1 : 0)) return false;
    return !S.game.shots.slice(fx[type]).some(s => s.by === side && B.SKILLS[s.skill]?.gun);
  }

  function isIntelCard(card) { return ['recon','sonar','airWarning'].includes(card.type); }

  function rogueScan(board, card, r, c) {
    if (card.type==='airWarning') {
      const sk=rogueCardDef(card.type);
      const owner=board===S.aiBoard?'host':otherSide();
      return scanZones(board,S.game.shots.filter(s=>s.by===owner),B.scoutZonesFor(r,c,1,sk.size),sk);
    }
    const cells = [];
    if (card.type === 'recon') {
      if (!Number.isInteger(r) || !Number.isInteger(c) || !B.inBounds(r, c)) return [];
      for (let i = r - 1; i <= r + 1; i++) for (let j = c - 1; j <= c + 1; j++) {
        if (B.inBounds(i, j)) cells.push([i, j]);
      }
    } else {
      const pool = Array.from({ length: B.SIZE ** 2 }, (_, i) => [Math.floor(i / B.SIZE), i % B.SIZE]);
      while (cells.length < 6) cells.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    }
    return resolveRadarCells(board, cells, []);
  }

  function validRogueEffect(side, card, ship, queued = false) {
    if (!canPlayRogue(side, card)) return false;
    const def = rogueCardDef(card.type);
    if (def.heal) {
      const fleet = side === mySide() ? S.fleet : S.enemyFleet;
      const target = fleet.find(d => d.key === ship);
      const damage = damageShotsAgainst(side, ship).reduce((sum, s) => sum + Number(s.dmg), 0);
      return !!target && damage > 0 && damage < target.hp && !sunkShipKeys(side)[ship];
    }
    if (card.type === 'privilege') return !refitLocked(side) && (actionUsed(side, 'skill') || spOf(side) < spLimit(side) || (queued && !!S.game.sim));
    if (card.type === 'calibration' && rogueGunBuff(side, 'calibration')) return false;
    return def.instant || isIntelCard(card);
  }

  function commitRogueEffect(side, card, ship, intel, queued = false) {
    if (!validRogueEffect(side, card, ship, queued)) return;
    const g = S.game, fx = ensureRogueState().effects[side], def = rogueCardDef(card.type);
    if (def.heal) repairShipDamage(side, ship, def.heal);
    else if (card.type === 'speed') fx.bonus = 2;
    else if (card.type === 'barrage' || card.type === 'calibration') fx[card.type] = g.shots.length;
    else if (card.type === 'privilege' || card.type === 'assault') {
      ensureSp();
      g.actions[side].skill = false;
      if (g.sim && (queued || reserved(side,'sp')) && g.sp[side] === spLimit(side)) {
        g.sim.credits ||= {host:0,guest:0};
        g.sim.credits[side]++;
      } else g.sp[side] = Math.min(spLimit(side), g.sp[side] + 1);
      if (side === mySide() && planning()) roundPlan().attacks.forEach(a => {a.released = true;});
      if (card.type === 'privilege') {
        const acted = actedShips(side);
        for (const key of Object.keys(acted)) {
          if (acted[key] === ROGUE_SKILL_ACTED) delete acted[key];
        }
      } else {
        ensureAp();
        g.ap[side] = AP_MAX;
        actedShips(side);
        g.shipActed[side] = {};
      }
    } else {
      if (card.type==='airWarning') {
        if (intel?.length!==1 || intel[0]?.sensor!=='support' || intel[0].cells?.length!==49) return;
        storeScoutZones(g,side,intel,'');
      } else {
        if (!Array.isArray(intel) || !intel.length || intel.length > 9) return;
        fx.intel = rogueIntel(side).concat(intel.map(x => ({ r: x.r, c: x.c, contact: !!x.contact,
          ship: x.ship || '', shipName: x.shipName || '', cardScan: true, at: g.turnCount + (g.sim?.stage === 'fire' ? 2 : 0) })));
      }
    }
    removeRogueCard(side, card.id);
    addLog((side === mySide() ? '你' : '对方') + '使用了「' + def.name + '」', 'is-system');
    g.ts = Math.max(Date.now(), g.ts + 1);
    if (S.mode === 'online') {
      saveHostGame();
      publishBattleState(g);
    }
    renderAll();
    return true;
  }

  function playRogueEffect(card, r, c, ship) {
    const side = mySide();
    if (!validRogueEffect(side, card, ship)) {
      toast(rogueCardDef(card.type).heal ? '请选择未沉且受损的己方舰船' :
        card.type === 'privilege' ? '请先使用舰船技能，换装锁定期间无法恢复技能点' : '炮术校正仍在生效', true);
      return false;
    }
    const scan = isIntelCard(card);
    if (scan && planning()) return recordOrder({action:'intel',cardId:card.id,cardType:card.type,r:r ?? 0,c:c ?? 0});
    disarmRogueCard(true);
    if (S.mode === 'online' && (scan || side === 'guest')) {
      if (!S.net || !targetId()) return toast('等待对手重新连接', true);
      S.pending = { action: 'rogueEffect', seq: S.game.seq, cardId: card.id, attacker: ship,
        queued: !!reserved(side,'sp'), release: card.type === 'privilege' || card.type === 'assault',
        r, c, attempts: 0, timer: 0 };
      resendShot();
      armPendingTimer();
      renderBattle();
      return true;
    }
    return commitRogueEffect(side, card, ship, scan ? rogueScan(S.aiBoard, card, r, c) : null);
  }

  function receiveRogueEffect(msg) {
    const card = rogueFindCard(msg.by, msg.cardId);
    if (!card || msg.turnCount !== S.game.turnCount || msg.seq !== S.game.seq ||
        !validRogueEffect(msg.by, card, msg.attacker,msg.queued)) {
      if (S.role === 'host') publishBattleState(S.game);
      return;
    }
    const scan = isIntelCard(card);
    const intel = scan ? rogueScan(S.board, card, msg.r, msg.c) : null;
    if (S.role === 'host') commitRogueEffect(msg.by, card, msg.attacker, intel,msg.queued);
    else if (scan) S.net.publishResult(msg.from, { action: 'rogueEffect', by: msg.by, cardId: card.id, intel, seq: msg.seq });
  }

  function rogueCardDef(type) {
    return (B.ROGUE && B.ROGUE.cards && B.ROGUE.cards[type]) || null;
  }

  function rogueHandOf(side) {
    const r = ensureRogueState();
    if (!r.hand[side]) r.hand[side] = [];
    return r.hand[side];
  }

  function rogueFindCard(side, cardId) {
    if (!cardId) return null;
    return rogueHandOf(side).find(function (c) { return c.id === cardId; }) || null;
  }

  /** 本局已经用过的功勋号 key（当前舰队 + 战报里出现的船/开火舰），抽卡时排除，避免抽出重复实例。 */
  function rogueExcludeKeys(side) {
    const out = [];
    const fleet = side === mySide() ? S.fleet : S.enemyFleet;
    (fleet || []).forEach(function (d) { if (d && d.key) out.push(d.key); });
    if (side === mySide()) Object.values(S.rogueDrawCache).forEach(d => { if (d?.key) out.push(d.key); });
    ((S.game && S.game.shots) || []).forEach(function (s) {
      if (s && s.ship) out.push(s.ship);
      if (s && s.attacker) out.push(s.attacker);
    });
    return out;
  }

  /* ---------------- 抽卡（发牌） ---------------- */

  function rogueDraftRoundDue(side) {
    const rounds = (B.ROGUE && B.ROGUE.draft && B.ROGUE.draft.rounds) || [];
    if (!rounds.length) return null;
    const r = ensureRogueState();
    const own = bigRound();
    for (let i = 0; i < rounds.length; i++) {
      const rd = rounds[i];
      if (!rd || Number(rd.ownTurn) !== own) continue;
      if (r.drafted[side].indexOf(own) >= 0) continue;
      return rd;
    }
    return null;
  }

  function bigRound() {
    return Math.floor((Number(S.game?.turnCount) || 0) / ROUND_TICKS) + 1;
  }

  function rogueShipStage() {
    const stage = B.ROGUE.shipStages.filter(stage => stage.from <= bigRound()).pop();
    return {...stage, era:S.battleEra};
  }

  function rogueStage(turn) {
    return B.ROGUE.draft.rounds.filter(rd => rd.ownTurn <= turn).pop() || B.ROGUE.draft.rounds[0] || {};
  }

  function rogueCopies(type, turn) {
    return rogueCardDef(type).rarity === 1 ? rogueStage(turn).lowCopies || 1 : 1;
  }

  function rogueDraftOptions(round, side, random = Math.random) {
    const { cards, draft } = B.ROGUE;
    const weights = round.weights || [1, 1, 1, 1, 1];
    const bag = Object.keys(cards).filter(type => {
      const card = cards[type];
      if (round.fleetOnly && !draft.fleetCategories.includes(card.category)) return false;
      if (card.pool && !B.reinforceCategories(type,rogueShipStage()).length) return false;
      return !card.once || (!rogueHandOf(side).some(c => c.type === type) && !rogueUsed(side, type));
    });
    // 每次先抽星级，再从该星级不放回抽取卡名。达到上限或抽空的星级不再参与。
    const tiers = weights.map((weight, i) => ({
      weight, remaining: draft.rarityCaps[i + 1] ?? Infinity,
      types: bag.filter(type => cards[type].rarity === i + 1)
    }));
    const out = [];
    while (out.length < round.options) {
      const available = tiers.filter(t => t.weight > 0 && t.remaining > 0 && t.types.length);
      if (!available.length) break;
      let roll = random() * available.reduce((sum, t) => sum + t.weight, 0);
      const tier = available.find(t => (roll -= t.weight) < 0) || available[available.length - 1];
      const index = Math.floor(random() * tier.types.length);
      out.push(tier.types.splice(index, 1)[0]);
      tier.remaining--;
    }
    return out;
  }

  /** 某方的「自己回合开始」检查：到配置里的回合就发牌。单机/联机房主（权威侧）调用，幂等。 */
  function rogueTurnTick() {
    const g = S.game;
    if (!g || g.phase !== 'battle') return;
    if (normBattleMode(g.battleMode) !== 'rogue') return;
    if (S.mode !== 'solo' && !(S.mode === 'online' && S.role === 'host')) return;
    if (S.screen !== 'battle') return;
    if (g.sim && g.sim.stage !== 'plan') return;
    for (const side of g.sim ? ['host','guest'] : [g.turn]) draftForSide(g,side);
  }

  function draftForSide(g,side) {
    const r = ensureRogueState(g);
    if (r.draft[side]) return; // 正在等这一方选牌
    const round = rogueDraftRoundDue(side);
    if (!round) return;
    const own = bigRound();
    r.drafted[side].push(own);
    r.draft[side] = {
      ownTurn: own,
      options: rogueDraftOptions(round, side),
      picks: Math.max(1, Math.min(round.options || 3, Number(round.picks) || 1)),
    };
    g.ts = Date.now();
    if (S.mode === 'solo' && side === 'guest') {
      // AI 不会主动用卡：自动随机选，然后继续它的回合
      const n = r.draft[side].options.length;
      const pool = [];
      for (let i = 0; i < n; i++) pool.push(i);
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const t = pool[i]; pool[i] = pool[j]; pool[j] = t;
      }
      resolveRogueDraftPick('guest', pool.slice(0, r.draft[side].picks));
      renderAll();
      return;
    }
    addLog(side === mySide()
      ? '抽卡时间：从 ' + r.draft[side].options.length + ' 张卡里选 ' + r.draft[side].picks + ' 张'
      : '对方开始抽卡', 'is-system');
    if (S.mode === 'online' && S.role === 'host') {
      saveHostGame();
      if (S.net) publishBattleState(g);
    }
    renderAll();
  }

  /** 权威侧把某方抽卡的选项下标落成手牌（客人选牌经房主校验后也走这里）。 */
  function resolveRogueDraftPick(side, indices) {
    const g = S.game;
    if (!g || g.battleMode !== 'rogue' || g.phase !== 'battle' || (!g.sim && g.turn !== side)) return false;
    const r = ensureRogueState(g);
    const draft = r.draft[side];
    if (!draft) return false;
    const picks = Math.max(1, Number(draft.picks) || 1);
    if (!Array.isArray(indices) || indices.length !== picks) return false;
    const seen = {};
    const types = [];
    for (let i = 0; i < indices.length; i++) {
      const idx = Number(indices[i]);
      if (!Number.isInteger(idx) || idx < 0 || idx >= draft.options.length || seen[idx]) return false;
      seen[idx] = true;
      types.push(draft.options[idx]);
    }
    for (let i = 0; i < types.length; i++) {
      const type = types[i];
      if (!rogueCardDef(type)) return false;
      if (rogueCardDef(type).once && (types.indexOf(type) !== i || rogueUsed(side, type) ||
          r.hand[side].some(c => c.type === type))) return false;
    }
    types.forEach(function (t) {
      const count = rogueCopies(t, draft.ownTurn);
      for (let i = 0; i < count; i++) {
        r.cardSeq++;
        r.hand[side].push({ id: 'c' + r.cardSeq + '-' + side, type: t });
      }
      addLog((side === mySide() ? '你' : '对方') + ' 抽到了卡牌「' + rogueCardDef(t).name + '」×' + count, 'is-system');
    });
    r.draft[side] = null;
    g.ts = Date.now();
    if (S.mode === 'online' && S.role === 'host') {
      saveHostGame();
      if (S.net) publishBattleState(g);
    }
    return true;
  }

  function rogueDraftChoose(index) {
    const g = S.game;
    if (!g || g.phase !== 'battle') return;
    const r = g.rogue || ensureRogueState(g);
    const draft = r.draft[mySide()];
    if (!draft || S.rogueDraftSending) return;
    const picks = Math.max(1, Number(draft.picks) || 1);
    if (picks <= 1) { rogueDraftSubmit([index]); return; }
    const pos = S.rogueDraftSel.indexOf(index);
    if (pos >= 0) S.rogueDraftSel.splice(pos, 1);
    else if (S.rogueDraftSel.length < picks) S.rogueDraftSel.push(index);
    renderRogueDraftState();
  }

  function rogueDraftSubmit(indices) {
    const r = S.game && S.game.rogue;
    const draft = r && r.draft && r.draft[mySide()];
    if (!draft || S.rogueDraftSending) return;
    const picks = Math.max(1, Number(draft.picks) || 1);
    if (!Array.isArray(indices) || indices.length !== picks) return;
    if (S.mode === 'solo' || S.role === 'host') {
      if (!resolveRogueDraftPick(mySide(), indices)) { toast('抽卡选择无效', true); return; }
      S.rogueDraftSel = [];
      S.rogueDraftKey = '';
      renderAll();
      return;
    }
    if (S.net) {
      S.rogueDraftSending = true;
      S.net.publishShot(targetId(), {
        action: 'rogueDraftPick', by: 'guest', seq: S.game.seq,
        turnCount: S.game.turnCount, indices: indices,
      });
      renderBattle();
    }
  }

  /* ---------------- 抽卡 / 手牌 的界面 ---------------- */

  function renderRogueDraftState() {
    const dlg = $('#rogueDraftDialog');
    if (!dlg) return;
    const g = S.game;
    const draft = g && g.rogue && g.rogue.draft && g.rogue.draft[mySide()];
    if (!draft) {
      if (dlg.open) closeDialog('rogueDraftDialog');
      S.rogueDraftKey = '';
      S.rogueDraftSel = [];
      S.rogueDraftSending = false;
      return;
    }
    const key = [g.epoch, g.turnCount, draft.ownTurn, draft.options.join(','), draft.picks].join('|');
    const box = $('#rogueDraftOptions');
    const note = $('#rogueDraftNote');
    const title = $('#rogueDraftTitle');
    const confirm = $('#rogueDraftConfirm');
    if (S.rogueDraftKey !== key) {
      S.rogueDraftKey = key;
      S.rogueDraftSel = [];
      S.rogueDraftSending = false;
      const fleetOnly = rogueStage(draft.ownTurn).fleetOnly;
      const stage = rogueShipStage();
      if (title) title.textContent = '第 ' + draft.ownTurn + ' 回合 · ' + (fleetOnly ? '舰船升级与补船' : '普通抽卡');
      if (note) note.textContent = '从 ' + draft.options.length + ' 张卡里选 ' + draft.picks +
        ' 张 · 当前抽船 ' + stage.min + '–' + stage.max + ' 星 · 同名牌每回合限用一次';
      if (box) {
        box.innerHTML = '';
        draft.options.forEach(function (type, idx) {
          const meta = rogueCardDef(type) || { name: type, desc: '', tag: '', icon: '★' };
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'rogue-draft-option';
          b.dataset.type = type;
          b.dataset.rarity = meta.rarity;
          b.dataset.index = String(idx);
          const head = document.createElement('span'); head.className = 'rogue-card-head';
          const tag = document.createElement('span'); tag.className = 'rogue-card-tag'; tag.textContent = meta.rarity + '★';
          const icon = document.createElement('span'); icon.className = 'rogue-draft-icon'; icon.textContent = meta.icon || '★';
          const category = document.createElement('small');
          category.textContent = meta.category;
          head.append(tag, category, icon);
          const name = document.createElement('b'); name.className = 'rogue-draft-name'; name.textContent = meta.name + (rogueCopies(type, draft.ownTurn) > 1 ? ' ×' + rogueCopies(type, draft.ownTurn) : '');
          const desc = document.createElement('span'); desc.className = 'rogue-draft-desc'; desc.textContent = meta.desc || '';
          b.appendChild(head); b.appendChild(name); b.appendChild(desc);
          b.addEventListener('click', function () { rogueDraftChoose(idx); });
          box.appendChild(b);
        });
      }
    }
    if (box) {
      Array.prototype.forEach.call(box.children, function (el) {
        const idx = Number(el.dataset.index);
        el.classList.toggle('is-selected', S.rogueDraftSel.indexOf(idx) >= 0);
        el.disabled = !!S.rogueDraftSending;
      });
    }
    if (confirm) {
      confirm.hidden = !(draft.picks > 1);
      confirm.disabled = !!S.rogueDraftSending || S.rogueDraftSel.length !== draft.picks;
      confirm.textContent = S.rogueDraftSending ? '等待房主确认…' : '确认选择（' + S.rogueDraftSel.length + '/' + draft.picks + '）';
    }
    if (!dlg.open) openDialog('rogueDraftDialog');
  }

  function renderRogueRail() {
    const rail = $('#rogueRail');
    const handEl = $('#rogueHand');
    const noteEl = $('#rogueRailHint');
    if (!rail || !handEl) return;
    const g = S.game;
    const rogue = !!(g && normBattleMode(g.battleMode) === 'rogue' && g.phase !== 'lobby');
    rail.hidden = !rogue;
    const preview = $('#roguePreview');
    if (preview && !preview.hidden && (!rogue || g.phase !== 'battle' ||
        !rogueFindCard(mySide(), preview.dataset.cardId))) S.closeCardPreview?.();
    if (!rogue) return;
    rail.classList.toggle('is-guest', mySide() === 'guest');
    const hand = rogueHandOf(mySide());
    rail.classList.toggle('is-empty', !hand.length);
    handEl.innerHTML = '';
    const counts = new Map();
    hand.forEach(c => counts.set(c.type, (counts.get(c.type) || 0) + 1));
    handEl.classList.toggle('compact', counts.size > 6);
    hand.filter((c, i) => hand.findIndex(x => x.type === c.type) === i).forEach(function (card) {
      const meta = rogueCardDef(card.type) || {};
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'rogue-card' + (S.rogueCardArmed === card.id ? ' is-armed' : '');
      btn.dataset.cardId = card.id;
      btn.dataset.rarity = meta.rarity;
      btn.dataset.type = card.type;
      btn.title = meta.category + ' · ' + meta.name + ' · ' + (meta.instant ? '拖入战斗区使用' : '拖入战斗区后选择目标') + ' · ' + meta.desc;
      const head = document.createElement('span'); head.className = 'rogue-card-head';
      const tag = document.createElement('span'); tag.className = 'rogue-card-tag'; tag.textContent = meta.rarity + '★';
      const icon = document.createElement('span'); icon.className = 'rogue-card-icon'; icon.textContent = meta.icon || '★';
      head.appendChild(tag); head.appendChild(icon);
      const name = document.createElement('b'); name.className = 'rogue-card-name'; name.textContent = meta.name + (counts.get(card.type) > 1 ? ' ×' + counts.get(card.type) : '');
      btn.classList.toggle('is-used', rogueUsed(mySide(), card.type));
      if (btn.classList.contains('is-used')) name.textContent += ' · 已用';
      else if (bigRound() < meta.from) name.textContent += ' · 第' + meta.from + '回合解锁';
      const desc = document.createElement('span'); desc.className = 'rogue-card-desc'; desc.textContent = (meta.instant ? '拖入战斗区使用。' : '') + meta.desc;
      btn.appendChild(head); btn.appendChild(name); btn.appendChild(desc);
      handEl.appendChild(btn);
    });
    if (noteEl) {
      const buffs = ['barrage', 'calibration'].filter(t => rogueGunBuff(mySide(), t)).map(t => rogueCardDef(t).name);
      noteEl.textContent = buffs.join(' · ') || (!hand.length ? '' : S.rogueCardArmed ? '已选中 · 点地图使用' : '点击查看 · 拖入海域使用');
    }
  }

  /* ---------------- 手牌选中 / 点地图使用 ---------------- */

  function disarmRogueCard(silent) {
    S.rogueCardArmed = '';
    S.rogueDrawn = null;
    S.rogueDrawnCardId = '';
    if (!silent) renderBattle();
  }

  /** 离开 / 重开一局时清掉卡牌相关的本机 UI 状态。 */
  function resetRogueUi() {
    closeDialog('rogueShipDialog');
    S.closeCardPreview?.();
    S.rogueCardArmed = '';
    S.rogueDraftSel = [];
    S.rogueDraftKey = '';
    S.rogueDraftSending = false;
    S.rogueDrawn = null;
    S.rogueDrawnCardId = '';
    S.rogueDir = 'h';
    S.rogueDrawCache = {};
    closeDialog('rogueDraftDialog');
  }

  // 手牌和大图共用拖放入口。捕获指针的节点在战斗重绘时不会被重建。
  function bindRogueCards() {
    const rail = $('#rogueRail');
    const preview = $('#roguePreview');
    const zone = $('#screen-battle .battle-layout');
    if (!rail || !preview || !zone) return;
    let drag = null;
    function close() {
      drag = null;
      preview.hidden = true;
      preview.classList.remove('dragging', 'ready');
      zone.classList.remove('card-drop', 'card-ready');
    }
    function show(id) {
      const card = rogueFindCard(mySide(), id);
      if (!card) return close();
      const def = rogueCardDef(card.type);
      preview.dataset.cardId = id;
      preview.dataset.rarity = def.rarity;
      preview.querySelector('small').textContent = def.category + '  ·  ' + def.rarity + ' ★  ·  ' +
        rogueHandOf(mySide()).filter(c => c.type === card.type).length + ' 张';
      preview.querySelector('strong').textContent = def.icon + '  ' + def.name;
      preview.querySelector('span').textContent = def.desc;
      preview.querySelector('em').textContent = bigRound() < def.from ? '第 ' + def.from + ' 回合起可用' : rogueUsed(mySide(), card.type) ? '本回合已使用' :
        S.game.turn !== mySide() ? '等待你的回合' : def.instant ? '拖到战斗区松开使用' : '拖到战斗区松开，再点地图选目标';
      preview.hidden = false;
      preview.style.left = mySide() === 'guest' ? 'auto' : rail.getBoundingClientRect().right + 12 + 'px';
      preview.style.right = mySide() === 'guest' ? innerWidth - rail.getBoundingClientRect().left + 12 + 'px' : 'auto';
      preview.style.top = '50%';
    }
    function inside(e) {
      const a = $('#ownGrid').getBoundingClientRect(), b = $('#enemyGrid').getBoundingClientRect();
      return e.clientX >= Math.min(a.left, b.left) && e.clientX <= Math.max(a.right, b.right) &&
        e.clientY >= Math.min(a.top, b.top) && e.clientY <= Math.max(a.bottom, b.bottom);
    }
    function start(e) {
      const btn = e.target.closest('.rogue-card, #roguePreview');
      if (!btn || drag || !e.isPrimary || e.button !== 0) return;
      e.preventDefault();
      const id = btn.dataset.cardId;
      drag = { id, pointer: e.pointerId, x: e.clientX, y: e.clientY, moving: false,
        toggle: !preview.hidden && preview.dataset.cardId === id };
      rail.setPointerCapture(e.pointerId);
    }
    rail.addEventListener('pointerdown', start);
    preview.addEventListener('pointerdown', start);
    rail.addEventListener('pointermove', e => {
      if (!drag || drag.pointer !== e.pointerId) return;
      if (!drag.moving) {
        if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 12) return;
        if (!canPlayRogue(mySide(), rogueFindCard(mySide(), drag.id)) || S.pending || S.actionPending) return;
        drag.moving = true;
        show(drag.id);
        if (!drag) return;
        preview.classList.add('dragging');
        zone.classList.add('card-drop');
      }
      preview.style.left = e.clientX + 'px';
      preview.style.right = 'auto';
      preview.style.top = e.clientY + 'px';
      const ready = inside(e);
      zone.classList.toggle('card-ready', ready);
      preview.classList.toggle('ready', ready);
      preview.querySelector('em').textContent = ready ? '松开使用' : '拖入海域使用 · 区外松开取消';
    });
    rail.addEventListener('pointerup', e => {
      if (!drag || drag.pointer !== e.pointerId) return;
      const { id, moving, toggle } = drag;
      close();
      if (moving) {
        if (inside(e)) onRogueCardClick(id);
      } else if (!toggle) show(id);
    });
    rail.addEventListener('lostpointercapture', () => { if (drag) close(); });
    rail.addEventListener('pointercancel', close);
    rail.addEventListener('click', e => {
      const btn = e.target.closest('.rogue-card');
      if (btn && e.detail === 0) show(btn.dataset.cardId);
    });
    document.addEventListener('pointerdown', e => {
      if (!drag && !preview.hidden && !e.target.closest('.rogue-card, #roguePreview')) close();
    }, true);
    document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
    window.addEventListener('blur', close);
    S.closeCardPreview = close;
  }

  function chooseRogueShip(card) {
    const meta = rogueCardDef(card.type);
    const box = $('#rogueShipOptions');
    box.replaceChildren();
    $('#rogueShipTitle').textContent = meta.name + ' · 选择舰种';
    for (const key of B.reinforceCategories(card.type,rogueShipStage())) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-primary';
      btn.textContent = B.SHIP_CATEGORIES.find(c => c.key === key).name;
      btn.onclick = () => {
        closeDialog('rogueShipDialog');
        onRogueCardClick(card.id, key);
      };
      box.appendChild(btn);
    }
    openDialog('rogueShipDialog');
  }

  function onRogueCardClick(cardId, choice) {
    const g = S.game;
    if (!g || g.phase !== 'battle' || g.turn !== mySide() || normBattleMode(g.battleMode) !== 'rogue') return;
    if (gachaActive || S.pending || S.actionPending || opponentOffline() || stunnedNow()) return;
    if (S.torpedoMovePending) { toast('鱼雷已发射！请先点击高亮格子移动潜艇', true); return; }
    const card = rogueFindCard(mySide(), cardId);
    if (!card) return;
    if (rogueUsed(mySide(), card.type)) return;
    const meta = rogueCardDef(card.type);
    if (bigRound() < meta.from) return toast('第 ' + meta.from + ' 回合起才能使用', true);
    if (meta.choose && !choice && !S.rogueDrawCache[cardId]) {
      disarmRogueCard(true);
      return chooseRogueShip(card);
    }
    if (S.rogueCardArmed === cardId) { disarmRogueCard(); return; }
    // 进入卡牌瞄准：清掉技能 / 移动 / 布防等其它瞄准状态
    S.armedSkill = null; S.armedSkillId = ''; S.skillBranch = ''; S.torpedoEntryRow = null;
    S.subMoveMode = false; S.shipMoveMode = false; S.shipMoveKey = '';
    S.depthMode = false; S.columbiaMoveMode = false; S.columbiaRaiderMode = false; S.redeployShip = '';
    if (rogueCardDef(card.type).instant) {
      disarmRogueCard(true);
      return playRogueEffect(card);
    }
    S.rogueCardArmed = cardId;
    S.rogueDrawn = null; S.rogueDrawnCardId = '';
    S.rogueDir = 'h';
    if (isReinforcement(card)) {
      // 点卡时就把增援舰抽出来（同一张卡反复点选不会重抽）
      let def = S.rogueDrawCache[cardId];
      const stage = B.rogueShipRange(card.type, rogueShipStage());
      if (!def || modelRarity(def) < stage.min || modelRarity(def) > stage.max) {
        def = B.drawRogueReinforce(rogueExcludeKeys(mySide()), card.type, rogueShipStage(), choice || def?.category);
        if (def) startGacha([def], meta.name, stage);
        S.rogueDrawCache[cardId] = def;
      }
      if (!def) { S.rogueCardArmed = ''; toast('没有可用的增援舰船', true); return; }
      if (def.category === 'submarine') return addRogueSub(card, def);
      S.rogueDrawn = def;
      S.rogueDrawnCardId = cardId;
    }
    renderBattle();
  }

  function onRogueOwnGridClick(r, c) {
    const card = rogueFindCard(mySide(), S.rogueCardArmed);
    if (!card) { disarmRogueCard(); return; }
    if (rogueCardDef(card.type).heal) {
      const ship = S.board[B.shipAt(S.board, r, c)];
      if (!ship) return toast('请选择己方受损舰船', true);
      return playRogueEffect(card, r, c, ship.key);
    }
    if (isReplacement(card)) { playRogueUpgrade(card, r, c); return; }
    if (isReinforcement(card)) { placeRogueReinforce(card, r, c); return; }
    toast('【' + (rogueCardDef(card.type) || {}).name + '】要点击敌方海域的格子使用', true);
  }

  function onRogueEnemyGridClick(r, c) {
    const card = rogueFindCard(mySide(), S.rogueCardArmed);
    if (!card) { disarmRogueCard(); return; }
    if (isReplacement(card) && subAt(mySide(),r,c))
      return playRogueUpgrade(card, r, c, true);
    if (isIntelCard(card)) return playRogueEffect(card, r, c);
    if (card.type === 'landAir') { playRogueLandAir(card, r, c); return; }
    toast(rogueCardDef(card.type).desc, true);
  }

  /* ---------------- 卡牌结算 ---------------- */

  function rogueBoardShip(def, r, c, dir) {
    return {
      joinedAt: S.game.turnCount,
      key: def.key, name: def.name, len: def.len, width: Math.max(1, Number(def.width) || 1),
      hp: def.hp, r: r, c: c, dir: dir,
    };
  }

  /** 在场地上找一个能放下 def 的位置（随机顺序扫描，返回棋盘舰船对象或 null）。 */
  function rogueFindPlacement(board, def) {
    const starts = [];
    for (let r = 0; r < B.SIZE; r++) for (let c = 0; c < B.SIZE; c++) starts.push([r, c]);
    for (let i = starts.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = starts[i]; starts[i] = starts[j]; starts[j] = t;
    }
    for (let i = 0; i < starts.length; i++) {
      const dirs = ['h', 'v'];
      for (let k = 0; k < dirs.length; k++) {
        const cand = rogueBoardShip(def, starts[i][0], starts[i][1], dirs[k]);
        if (B.canPlace(board, cand)) return cand;
      }
    }
    return null;
  }

  function removeRogueCard(side, cardId) {
    const r = ensureRogueState();
    const card = rogueFindCard(side, cardId);
    if (card) r.effects[side].used[card.type] = turnsStartedFor(side);
    r.hand[side] = (r.hand[side] || []).filter(function (c) { return c.id !== cardId; });
    delete S.rogueDrawCache[cardId];
  }

  /** 本地卡牌效果已生效：扣牌 + 同步（客人上报房主，房主/单机直接改权威状态）。 */
  function completeRogueLocalCard(card, info) {
    saveFleet();
    saveBoard();
    const me = mySide();
    S.rogueCardArmed = '';
    S.rogueDrawn = null;
    S.rogueDrawnCardId = '';
    if (S.mode === 'online' && S.role === 'guest') {
      removeRogueCard('guest', card.id);
      // 不刷新 S.game.ts：让房主随后发来的权威快照（ts 更晚）能通过 applyGame 的时间校验
      if (S.net) {
        S.net.publishShot(targetId(), Object.assign({
          action: 'guestLocal', local: 'rogueCard', by: 'guest',
          cardId: card.id, cardType: card.type, fleet: fleetSummary(S.fleet),
        }, info || {}));
        S.net.setGuestState({ fleet: fleetSummary(S.fleet), boardHash: S.board ? B.hash(S.board) : '' });
      }
      renderAll();
      return;
    }
    removeRogueCard(me, card.id);
    S.game.ts = Date.now();
    if (S.mode === 'online' && S.role === 'host') {
      saveHostGame();
      if (S.net) {
        publishBattleState(S.game);
        S.net.setHostState({
          lobbyReady: S.lobbyReady, phase: S.game.phase, guestId: S.game.guestId || null, ready: true,
          fleet: fleetSummary(S.fleet), battleMode: normBattleMode(S.battleMode),
        });
      }
    }
    renderAll();
  }

  /** A · 路基飞机支援：3 架飞机轰炸一个格子（未侦察海域也可打），每枚 2–3 伤，散布 0–1。 */
  function playRogueLandAir(card, r, c) {
    if (!canPlayRogue(mySide(), card)) return false;
    const g = S.game; const me = mySide();
    if (!g || g.phase !== 'battle' || g.turn !== me) return false;
    if (!B.inBounds(r, c)) return false;
    if (S.pending || S.actionPending) return false;
    if (planning()) return recordOrder({action:'rogueAir',cardId:card.id,r,c});
    if (S.mode === 'online') {
      if (!S.net || !targetId()) { toast('对手还没进入房间', true); return false; }
      S.pending = { seq: g.seq, r: r, c: c, action: 'rogueAir', cardId: card.id, attempts: 0, timer: 0 };
      S.rogueCardArmed = ''; S.rogueDrawn = null; S.rogueDrawnCardId = '';
      S.lastShot = null;
      resendShot();
      armPendingTimer();
      renderBattle();
      return true;
    }
    // 单机：对 AI 棋盘直接结算
    const prior = g.shots.filter(function (s) { return s.by === me; });
    const shots = buildFletcherGunShots(S.aiBoard, [r, c], prior, '', '路基航空队', 'rogueLandAir', 'guest');
    if (!shots.length) return false;
    shots.forEach(function (s) { s.by = me; s.at = g.turnCount; });
    removeRogueCard(me, card.id);
    shots.forEach(function (s) { g.shots.push(s); });
    g.seq = g.shots.length;
    g.ts = Date.now();
    S.lastShot = shots[shots.length - 1];
    S.rogueCardArmed = ''; S.rogueDrawn = null; S.rogueDrawnCardId = '';
    shots.forEach(logShot);
    S.loggedSeq = g.shots.length;
    if (!g.sim && sideFleetDefeated(otherSide())) { g.phase = 'over'; g.winner = me; }
    renderBattle();
    if (g.phase === 'over') showOver();
    return true;
  }

  /** B · 舰船升级：点己方在场舰船 → 按正常概率抽同类型且星级不低的船 → 原位替换。 */
  function playRogueUpgrade(card, r, c, submarine = false) {
    if (!canPlayRogue(mySide(), card)) return false;
    const g = S.game; const me = mySide();
    if (!g || g.phase !== 'battle' || g.turn !== me || !S.board) return false;
    const oldShip = submarine ? subAt(me,r,c) : S.board[B.shipAt(S.board, r, c)];
    if (!oldShip) { toast('请选择在场的己方舰船', true); return false; }
    const meta = rogueCardDef(card.type);
    const oldDef = B.fleetDef(oldShip.key);
    if (!oldDef) return false;
    if (planning() && [...roundPlan().moves,...roundPlan().attacks].some(o => o.attacker === oldShip.key)) {
      toast('请先撤销该舰的行动计划',true); return false;
    }
    const sunk = B.sunkKeys(S.board, g.shots.filter(function (s) { return s.by !== me; }));
    if (sunk.has(oldShip.key)) { toast('已沉没的舰船不能升级', true); return false; }
    const range = B.rogueShipRange(card.type, rogueShipStage(), oldDef);
    const drawn = B.drawRogueUpgrade(oldDef, rogueExcludeKeys(me), range, card.type);
    if (!drawn) { toast('当前星级范围内没有可替换的同类舰船', true); return false; }
    if (submarine) {
      startGacha([drawn], meta.name + ' · ' + oldDef.name, range);
      return addRogueSub(card, drawn, oldShip.key);
    }
    // 先试原位/原朝向 → 原位转朝向 → 自动找合法位置（新船更长时）
    const rest = S.board.filter(function (s) { return s.key !== oldShip.key; });
    let placed = rogueBoardShip(drawn, oldShip.r, oldShip.c, oldShip.dir === 'v' ? 'v' : 'h');
    let moved = false;
    if (!B.canPlace(rest, placed)) {
      placed = rogueBoardShip(drawn, oldShip.r, oldShip.c, oldShip.dir === 'v' ? 'h' : 'v');
      if (!B.canPlace(rest, placed)) {
        placed = rogueFindPlacement(rest, drawn);
        moved = true;
      }
    }
    if (!placed) { toast('找不到放得下的位置，升级未执行', true); return false; }
    S.board = rest.concat([placed]);
    S.fleet = (S.fleet || []).map(function (d) { return d.key === oldDef.key ? drawn : d; });
    const stars = drawn.base ? '★' + drawn.rarity : '型号★' + modelRarity(drawn) + '，功勋★' + drawn.rarity;
    addLog('【' + meta.name + '】' + oldDef.name + ' → ' + drawn.name + '（' + stars + '）' +
      (moved ? '，新舰体型不同已自动安放' : ''), 'is-system');
    startGacha([drawn], meta.name + ' · ' + oldDef.name, range);
    completeRogueLocalCard(card, { kind: 'upgrade', oldKey: oldDef.key, newKey: drawn.key });
    return true;
  }

  /** C · 舰船支援：把抽到的增援舰放到己方海域的点击格（左上角为锚点，朝向 S.rogueDir）。 */
  function placeRogueReinforce(card, r, c) {
    if (!canPlayRogue(mySide(), card)) return false;
    const me = mySide();
    const def = S.rogueDrawn;
    if (!def || S.rogueDrawnCardId !== card.id) { toast('请重新点击增援卡抽取', true); return false; }
    const cand = rogueBoardShip(def, r, c, S.rogueDir === 'v' ? 'v' : 'h');
    if (!B.canPlace(S.board || [], cand)) {
      toast('这里放不下「' + def.name + '」，换个位置或按 R 旋转朝向', true);
      return false;
    }
    S.board = (S.board || []).concat([cand]);
    S.fleet = (S.fleet || []).concat([def]);
    addLog('【' + rogueCardDef(card.type).name + '】获得 ' + def.name + '（型号★' + modelRarity(def) + (def.base ? '' : '，功勋★' + def.rarity) + '），放到 ' + B.coord(r, c), 'is-system');
    toast('增援到位：' + def.name);
    completeRogueLocalCard(card, { kind: 'reinforce', newKey: def.key, r: r, c: c, dir: cand.dir });
    return true;
  }

  /** 联机防守方：收到对方的「路基飞机支援」请求 → 按自己棋盘结算 → 回执（房主同时入账）。 */
  async function handleRogueAirRequest(msg,collect = false) {
    if ((!collect && S.mode !== 'online') || !S.board) return;
    if (msg.by !== otherSide()) return;
    if (S.game.phase !== 'battle' || S.game.turn !== msg.by) return;
    if (S.game.battleMode !== 'rogue') return;
    const rr = Number(msg.r), cc = Number(msg.c);
    if (!B.inBounds(rr, cc)) return;
    if (msg.seq !== S.game.seq) {
      if (msg.seq < S.game.seq) {
        const cachedOld = S.results[msg.seq];
        if (cachedOld && cachedOld.action === 'rogueAir' && cachedOld.cardId === msg.cardId && S.net) {
          S.net.publishResult(msg.from, cachedOld);
        }
      }
      return;
    }
    if (!canPlayRogue(msg.by, { id: msg.cardId, type: 'landAir' })) return;
    const cached = S.results[msg.seq];
    if (cached && cached.action === 'rogueAir' && cached.cardId === msg.cardId) {
      if (S.net) S.net.publishResult(msg.from, cached);
      return;
    }
    const patrol = false;
    const terrier=await askTerrier(mySide(),'rogueLandAir',strikeTargets('rogueLandAir',[rr,cc]));
    await askSanshikiAsync(mySide(), 'rogueLandAir');
    if (S.game.phase !== 'battle' || S.game.turn !== msg.by || S.game.seq !== msg.seq) return;
    const prior = S.game.shots.filter(function (s) { return s.by === msg.by; });
    const shots = buildFletcherGunShots(S.board, [rr, cc], prior, '', '路基航空队', 'rogueLandAir', mySide(), patrol,
      false,false,null,null,null,terrier);
    commitTerrier(mySide(),terrier);
    shots.forEach(function (s) {
      s.by = msg.by;
      const filtered = applyDiveToResult(s, S.board, mySide(), s.r, s.c);
      Object.keys(filtered).forEach(function (k) { s[k] = filtered[k]; });
      const guarded = applyGuardToResult(s, mySide(), s.r, s.c);
      Object.keys(guarded).forEach(function (k) { s[k] = guarded[k]; });
    });
    const result = {
      seq: msg.seq, by: msg.by, action: 'rogueAir', cardId: msg.cardId, r: rr, c: cc,
      terrier,
      shots: shots, allSunk: shots.some(function (s) { return s.allSunk; }),
      airPatrolUsed: patrol,
    };
    if (collect) return result;
    S.results[msg.seq] = result;
    if (S.net) S.net.publishResult(msg.from, result);
    if (S.role === 'host') hostCommitResult(result);
  }

  /** 房主把「路基飞机支援」的回执并入共享快照：扣牌、记炮弹、不扣技能点、不记舰船已行动。 */
  function rogueCommitAirResult(res) {
    const g = S.game;
    if (res.seq !== g.seq) {
      if (res.seq < g.seq && S.net) publishBattleState(g);
      return;
    }
    if (!canPlayRogue(res.by, { id: res.cardId, type: 'landAir' })) return;
    const shots = (res.shots || []).map(cleanShot).filter(Boolean);
    if (!shots.length) return;
    shots.forEach(function (s) { s.by = res.by; if (s.at == null) s.at = Number(g.turnCount) || 0; });
    const next = cloneGame(g);
    shots.forEach(function (s) { next.shots.push(s); });
    next.seq = next.shots.length;
    next.rogue.effects[res.by].used.landAir = turnsStartedFor(res.by);
    next.rogue.hand[res.by] = next.rogue.hand[res.by].filter(function (c) { return c.id !== res.cardId; });
    B.applySurvival(next, shots);
    applyGame(next);
    if (!S.game.sim && sideFleetDefeated(res.by === 'host' ? 'guest' : 'host')) {
      S.game.phase = 'over';
      S.game.winner = res.by;
    }
    refreshCooldowns('host');
    refreshCooldowns('guest');
    refreshBuoys();
    S.game.ts = Date.now();
    saveHostGame();
    if (!S.settling && S.net) {
      publishBattleState(S.game);
      S.net.setHostState({
        lobbyReady: S.lobbyReady, phase: S.game.phase, guestId: S.game.guestId || null, ready: true,
      });
    }
    renderAll();
  }

  // 同步回合。共享快照只在双方提交后携带攻击命令，舰位和待选目标留在各自客户端。
  function newRound() {
    return { stage: 'plan', host: false, guest: false };
  }

  function roundPlan() {
    const g = S.game;
    if (!g?.sim || g.phase !== 'battle') return null;
    const id = [g.epoch, Number(g.turnCount) || 0, mySide()].join('/');
    if (S.orders?.id !== id) {
      S.orders = { id, moves: [], attacks: [], serial:0, locked: false, reports: [], scans:{host:[],guest:[]} };
    }
    return S.orders;
  }

  function planning() {
    return S.game?.sim?.stage === 'plan' && S.game.phase === 'battle' &&
      !roundPlan().locked && !S.game.sim[mySide()] && S.game.turn === mySide();
  }

  function reserved(side, field) {
    if (side !== mySide() || !planning()) return 0;
    const p = roundPlan();
    return field === 'ap' ? p.moves.concat(p.attacks.filter(a=>a.skill==='nightRam')).reduce((n,m) => n + (m.cost || 0), 0)
      : p.attacks.filter(a => !a.free && !a.cardId).length + p.moves.filter(m=>m.columbia).length;
  }

  // 双点回合的提前侦察只留在本轮本机计划中，不写入可广播的 game。
  function privateScans(side) {
    if (side!==mySide() || S.game?.sim?.stage!=='plan') return [];
    return S.orders?.scans?.[side] || [];
  }

  function quickScout(a) {
    return a.action==='intel' || (a.action==='skill' && (B.SKILLS[a.skill]?.scout || a.skill==='periscope' || a.skill==='strategicRecon'));
  }

  async function resolveQuickScout(a,by,board,previous) {
    const g=S.game, {r,c,skill,attacker}=a, foe=by==='host'?'guest':'host';
    if (spLimit(by)!==2 || g.stun?.[by] || !quickScout(a) ||
        !Number.isInteger(r) || !Number.isInteger(c) || !B.inBounds(r,c)) return null;
    const result={index:a.index,attacker,skill,zones:[],spotted:[],points:[],lost:0};
    const point=x=>({...x,at:g.turnCount,cardScan:true});
    if (a.action==='intel') {
      const card=rogueFindCard(by,a.cardId);
      if (!card || !isIntelCard(card) || previous.some(x=>x.cardType===card.type) ||
          rogueUsed(by,card.type) || bigRound()<(rogueCardDef(card.type).from||1)) return null;
      result.cardId=card.id;
      result.cardType=card.type;
      const intel=rogueScan(board,card,r,c);
      if (card.type==='airWarning') result.zones=intel;
      else result.points=intel.map(point);
    } else {
      const def=(by===mySide()?S.fleet:S.enemyFleet)?.find(d=>d.key===attacker);
      if (!def || !battleSkills(by,def).includes(skill) || shipStunned(by,attacker) ||
          isSkillDisabled(by,attacker,skill) || isSkillCooling(by,attacker,skill) ||
          skillLeft(by,def,skill)<=0 || previous.some(x=>x.attacker===attacker) ||
          g.shipActed?.[by]?.[attacker] || sunkShipKeys(by)[attacker]) return null;
      ensureSp();
      result.free=freeDeckScout(by,attacker,skill)||craneReady(by,attacker)||freeHonorSkill(by,attacker,skill);
      if (!result.free && previous.filter(x=>!x.cardId&&!x.free).length>=g.sp[by]+(g.sim.credits?.[by]||0)) return null;
      if (skill==='strategicRecon') {
        result.scope=strategicScan(board,by,r,c);
        result.points=result.scope.cells.map(point);
      } else if (skill==='periscope') {
        const sub=subByKey(by,attacker);
        if (!sub || !subTargetOk(sub,skill,r,c)) return null;
        const sunk=subSunkSet(board,by);
        const cells=B.scoutZonesFor(r,c,1)[0].cells.map(([y,x])=>({r:y,c:x,contact:subLiveShipAt(board,y,x,sunk)>=0}));
        result.scope={r,c,cells};
        result.points=cells.map(point);
      } else {
        const prior=g.shots.filter(s=>s.by===by);
        // 不传 targets，避免空中预警在对手仍可下令时显示被覆盖的舰名。
        const sortie=prepareScoutFlight(board,prior,def,skill,r,c,foe,a.branch,previous);
        if (sortie.canReact) {
          result.patrol=S.mode==='solo'?aiAirPatrol(skill):await askAirPatrolAsync(foe,skill);
          result.sanshiki=await askSanshikiAsync(foe,skill);
        }
        result.terrier=sortie.canReact && await askTerrier(foe,skill,sortie.targets,true);
        const flight=sortie.resolve(result.patrol,result.terrier);
        result.lost=flight.lost;
        result.cabot=!!flight.cabot;
        result.response=flight.response;
        const sk=B.SKILLS[skill];
        if (!sk.sensor && (!battleMoveEnabled() || sk.instantSearch) && flight.zones.length) {
          result.shots=casualScoutShots(board,flight.zones,prior,attacker,def.name,skill);
          for (const s of result.shots) {
            s.by=by;
            if (!reconContactFor(foe,board,s.r,s.c,s.contact)) Object.assign(s,{contact:false,ship:'',shipName:'',cells:null});
            if (s.cells) result.spotted.push({ship:s.ship,shipName:s.shipName,cells:s.cells});
          }
          result.points=result.shots.map(point);
        } else {
          result.zones=flight.zones;
          if (!sk.sensor) {
            const area=new Set(flight.zones.flatMap(z=>z.cells.map(p=>p.join(','))));
            const sunk=B.sunkKeys(board,prior);
            for (const sh of board) {
              if (sh.ghost || sunk.has(sh.key)) continue;
              const cells=B.cellsOfShip(sh);
              if (cells.some(p=>area.has(p.join(',')))) result.spotted.push({ship:sh.key,shipName:sh.name,cells});
            }
          }
        }
      }
    }
    result.zones=result.zones.map(z=>({...z,at:g.turnCount,attacker:attacker||''}));
    return result;
  }

  function acceptQuickScout(p,a,result) {
    if (!a?.scanning || p!==S.orders) return;
    clearTimeout(p.scanRetry);
    a.scanning=false;
    if (result) {
      if (S.mode==='online' && S.role==='host') {
        if (result.sanshiki) S.game.sanshiki.guest=true;
        commitTerrier('guest',result.terrier);
        if (result.patrol===true) S.game.airPatrolUses.guest++;
        else if (result.patrol) {
          const source=S.enemyFleet.find(d=>d.key===result.patrol);
          const skill=source?.skills.find(k=>B.SKILLS[k]?.interceptRate);
          if (skill && skillLeft('guest',source,skill)>0) recordScoutUse(S.game,'guest',source.key,skill);
        }
      }
      p.scans[mySide()].push(result);
      a.confirmed=true;
      const found=result.spotted.length || result.points.some(x=>x.contact) || result.zones.some(z=>z.contacts?.length);
      if (S.game.fakeSunk?.[otherSide()]?.some(w=>exposesFakeWreck(w,result))) toast('侦察识破虚假战损，北卡罗来纳号此前并未沉没');
      else if (result.lost && !result.zones.length && !result.shots?.length) toast('侦察机全部被击落，未获得情报');
      else toast((found?'侦察完成，已标出目标':'侦察完成，未发现目标')+(result.lost?' · 损失 '+result.lost+' 架':''));
    } else toast('侦察未能确认，请重新选择',true);
    renderBattle();
  }

  async function confirmQuickScout(index) {
    if (!planning() || S.pending || S.actionPending || spLimit(mySide())!==2) return;
    const p=roundPlan(), a=p.attacks.find(o=>o.index===index);
    if (!a || !quickScout(a) || a.confirmed || p.attacks.some(o=>o.scanning)) return;
    a.scanning=true;
    if (S.mode==='solo') return acceptQuickScout(p,a,await resolveQuickScout(a,'host',S.aiBoard,p.scans.host));
    const packet={action:'quickScan',epoch:S.game.epoch,turnCount:S.game.turnCount,by:mySide(),order:{...a}};
    function send(){
      if (p!==S.orders || !a.scanning || !planning() || S.mode!=='online') return;
      p.scanRetry=setTimeout(send,1800);
      S.net?.publishShot(targetId(),packet);
    }
    send();
    renderBattle();
  }

  async function receiveQuickScout(msg) {
    const g=S.game,p=roundPlan();
    if (!p || g.sim.stage!=='plan' || msg.by!==otherSide() || msg.epoch!==g.epoch ||
        msg.turnCount!==g.turnCount || (msg.from && msg.from!==targetId())) return;
    if (msg.action==='quickReply') {
      const a=p.attacks.find(o=>o.index===msg.index && o.scanning);
      if (a && (!msg.result || (msg.result.index===a.index && msg.result.attacker===a.attacker &&
          msg.result.skill===a.skill && msg.result.cardId===a.cardId))) acceptQuickScout(p,a,msg.result);
      return;
    }
    const a=msg.order, list=p.scans[msg.by];
    if (!a || !Number.isInteger(a.index) || g.sim[msg.by]) return;
    let result=list.find(x=>x.index===a.index);
    if (!result) {
      if (p.scanBusy) return;
      p.scanBusy=true;
      try { result=await resolveQuickScout(a,msg.by,S.board,list); }
      finally { p.scanBusy=false; }
      if (p!==S.orders || S.game?.sim?.stage!=='plan') return;
      if (result) list.push(result);
    }
    S.net.publishShot(targetId(),{action:'quickReply',epoch:g.epoch,turnCount:g.turnCount,by:mySide(),index:a.index,result});
  }

  function recordOrder(order, move = false) {
    if (!planning() || stunnedNow()) return false;
    const p = roundPlan();
    if (order.attacker && !order.rotate && actedShips(mySide())[order.attacker]) return false;
    order.index = ++p.serial;
    if (order.cardId && p.attacks.some(a => a.cardId && a.cardType === order.cardType)) {
      toast('本回合已安排同名卡牌', true);
      return false;
    }
    if (move && p.moves.some(m => m.attacker === order.attacker && (!m.rotate || order.rotate))) {
      toast('该舰已安排移动', true);
      return false;
    }
    if (move && order.subMove) {
      const dest = m => subShapeCells({...subByKey(mySide(),m.attacker), r:m.r, c:m.c, dir:m.dir});
      const cells = new Set(p.moves.filter(m => m.subMove).flatMap(dest).map(p => p.join(',')));
      if (dest(order).some(p => cells.has(p.join(',')))) {
        toast('移动目的地与另一艘潜艇冲突', true);
        return false;
      }
    }
    if (move && !order.subMove && !order.raider) {
      const preview = S.board.map(s => ({...s}));
      for (const m of p.moves.concat(order)) {
        const ship = preview.find(s => s.key === m.attacker);
        if (!ship) continue;
        const others = preview.filter(x => x !== ship);
        Object.assign(ship, {r:m.r, c:m.c, dir:m.dir || ship.dir});
        // 哥伦比亚号可反向航行，转换为左上角坐标再检查占格。
        const hull=ship.dir==='l'?{...ship,c:ship.c-ship.len+1,dir:'h'}:
          ship.dir==='u'?{...ship,r:ship.r-ship.len+1,dir:'v'}:ship;
        if ((m.turn && !B.canPlace(others,{...ship,...m.turn})) || !B.canPlace(others,hull)) {
          toast('移动目的地与其他舰船冲突', true);
          return false;
        }
      }
    }
    (move ? p.moves : p.attacks).push(order);
    S.armedSkill = null;
    S.armedSkillId = S.skillBranch = S.shipMoveKey = S.rogueCardArmed = '';
    S.columbiaMoveMode = S.columbiaRaiderMode = false;
    S.torpedoEntryRow = null;
    S.subMoveMode = S.shipMoveMode = S.depthMode = false;
    S.diveMovePending = S.torpedoMovePending = false;
    renderBattle();
    return true;
  }

  function planFire(r,c,action) {
    const def = B.fleetDef(S.armedSkill) || ensureActiveShip();
    if (!def || !B.inBounds(r,c) || stunnedNow()) return;
    const side = mySide(), skill = S.armedSkillId || def.skill;
    if (skill==='supplyRaid') {
      if (isSkillDisabled(side,def.key,skill)) return toast('攻击补给船暂未开放',true);
      if (!isDiscoveredTargetCell(S.game.shots.filter(s=>s.by===side),r,c,side,def.key))
        return toast('请选择已探查的敌方水面舰',true);
      return recordOrder({own:true,attacker:def.key,skill,r,c});
    }
    const sk = B.SKILLS[skill];
    if (skill==='singleTorpedo' && def.underwater) {
      const from=torpedoOrigin(subMovePreview(subByKey(side,def.key)));
      const distance=torpedoDistance(from,r,c);
      if (!distance || distance>torpedoRangeOf(def.key,skill)) return toast('目标超出鱼雷航程或位于发射格',true);
      if (['wire','combined'].includes(def.underwater.guidance)) {
        const locked=isDiscoveredTargetCell(S.game.shots.filter(s=>s.by===side),r,c,side,def.key);
        if (!locked && def.underwater.guidance==='wire') return toast('线导鱼雷需要本艇或舰队已发现的目标',true);
        S.skillBranch=locked?'wireLock':'';
      }
    }
    if (sk?.missile && !missileAimOk(side,def.key,skill,r,c)) return;
    if (sk?.missile === 'lock' && !isDiscoveredTargetCell(S.game.shots.filter(s=>s.by===side),r,c,side,def.key))
      return toast('锁定发射需要已发现的敌舰',true);
    const crane = craneReady(side,def.key) && !roundPlan().attacks.some(a => a.crane);
    const free = freeDeckScout(side,def.key,skill) || freeHonorSkill(side,def.key,skill);
    if ((skill === 'stLouisGun' || skill==='desmoinesGun') && S.skillBranch) {
      const second = splitPoint(S.skillBranch);
      if (!second || !validSplitAim(side,def,[r,c],second)) return;
    }
    if (def.key === 'zuikaku' && roundPlan().attacks.some(a => a.crane && a.skill === skill)) return;
    if (!sk || actedShips(side)[def.key] || (!free && actionUsed(side,action)) ||
        !shipCanUseSkills(def.key,skill) || shipStunned(side,def.key) || isSkillDisabled(side,def.key,skill) ||
        isSkillCooling(side,def.key,skill) || skillLeft(side,def,skill) <= 0) return;
    if (guardBlocksTarget(otherSide(), r, c)) return toast('必须瞄准正在死战的舰船',true);
    if ((sk.subTool || skill === 'deckGun') && !subTargetOk(subByKey(side,def.key),skill,r,c))
      return toast('请选择高亮范围内的目标',true);
    const forward = gunForwardDeployed(side, def.key);
    if (sk.gun && skill !== 'deckGun' && !gunDepthOk(side,c,gunRangeOf(def.key,skill,forward,side,flagRangeMark(side,def.key,r,c))))
      return toast('目标超出舰炮射程',true);
    recordOrder({action, r,c, attacker:def.key, skill, branch:S.skillBranch || '',
      entryRow:S.torpedoEntryRow, crane, released:crane, free:!!free, freeAction:!!(free && skill === 'coloradoGun')});
  }

  // 预览只读取己方已知条件。隐藏舰种、烟幕、随机加成和逐发校正留给结算。
  function gunPreviewRadius(def,key,r,c,own) {
    const side=mySide(), skills=def.skills;
    const prior=S.game.shots.filter(s=>s.by===side);
    let radius=Number(B.SKILLS[key].spread)||1;
    if (def.key==='z1936a' && !isSkillDisabled(side,def.key,'topHeavy')) radius++;
    if (!own && skills.includes('calibratedRadar') && isDiscoveredTargetCell(prior,r,c,side,def.key)) radius--;
    if (def.key==='columbia' && S.game.columbiaActive?.[side]) radius=0;
    radius-=oldFleetBonus(side,def);
    if (skills.includes('forwardBattery') && gunForwardDeployed(side,def.key)) radius--;
    radius=Math.max(0,radius);
    if (skills.includes('sanshikiAA') && sanshikiActive(side)) radius++;
    if (!own && spottingAt(side,prior,[r,c])) radius--;
    if (!own && guidedFire(side,prior,[r,c],def.key)) radius--;
    if (steadySupportFor(def.key)) radius--;
    if (gunOrders(side,def.key).director) radius--;
    if (!own && skills.includes('floatSpot') && liveScoutSpotted(side).some(x=>x.cells.some(([y,b])=>y===r && b===c)) &&
        activeScoutZones(side).some(z=>z.attacker===def.key && z.cells.some(([y,b])=>y===r && b===c))) radius--;
    if (rogueGunBuff(side,'calibration')) radius--;
    return Math.max(0,radius);
  }

  function clearAimPreview() {
    document.querySelectorAll('.aim-overlay').forEach(el=>el.remove());
    document.querySelectorAll('.grid .missile-preview,.grid .scan-preview,.grid .aim-center').forEach(el=>
      el.classList.remove('missile-preview','scan-preview','aim-center'));
  }

  function showGunAim(grid,r,c,def,key,own) {
    const cell=cellAt(grid,r,c);
    if (!cell || (!own && cell.classList.contains('out-of-reach'))) return;
    if (own && S.board.some(sh=>!sh.ghost && !sunkShipKeys(mySide())[sh.key] &&
      B.cellsOfShip(sh).some(([y,x])=>y===r && x===c))) return;
    const radius=gunPreviewRadius(def,key,r,c,own);
    cell.classList.add('aim-center');
    const overlay=document.createElement('div');
    overlay.className='aim-overlay'+(c+radius>=B.SIZE?' reverse':'');
    overlay.style.left=((c+1.5)*100/(B.SIZE+1))+'%';
    overlay.style.top=((r+1.5)*100/(B.SIZE+1))+'%';
    const label=document.createElement('span');
    label.textContent=B.coord(r,c)+'  预计散布 '+(radius?'0–'+radius:'0')+' 格';
    if (cell.classList.contains('flag-range')) label.textContent+=' · 旗舰测距';
    label.style.top=r<2?'calc(var(--cell) * .7)':'auto';
    label.style.bottom=r<2?'auto':'calc(var(--cell) * .7)';
    if (c<5) label.style.left='calc(var(--cell) * -.5)';
    else if (c>=B.SIZE-5) label.style.right='calc(var(--cell) * -.5)';
    else label.style.transform='translateX(-50%)';
    overlay.appendChild(label);
    for(let i=1;i<=radius;i++){
      const tick=document.createElement('i');
      tick.textContent=i;
      overlay.appendChild(tick);
    }
    grid.appendChild(overlay);
  }

  function aimPreview(grid,own,event) {
    clearAimPreview();
    if (!planning() || S.pending) return;
    const card=rogueFindCard(mySide(),S.rogueCardArmed);
    const key=S.depthMode?S.depthSkill:card?.type || S.armedSkillId || (S.armedSkill && B.fleetDef(S.armedSkill)?.skill), sk=B.SKILLS[key];
    if (!key) return;
    const pos=rogueCellFromEvent(grid,event);
    if (!pos) return;
    const {r,c}=pos;
    if (own && S.depthMode) {
      const ship=S.board.find(s=>s.key===S.depthShip);
      if (!ship || !depthInRange(ship,B.fleetDef(ship.key),key,r,c)) return;
      if (key==='activeSonar' || key==='dualSonar') {
        const partner=key==='dualSonar' && S.board[B.shipAt(S.board,r,c)];
        const radius=matchSkill(B.fleetDef(ship.key),sk).radius||4;
        for (const station of partner?[ship,partner]:[ship])
          for (const [y,x] of B.cellsOfShip(station)) markScanArea(grid,y,x,radius,'scan-preview');
      } else if (key==='hedgehog') {
        for (const [y,x] of [[r,c],[r-1,c],[r+1,c],[r,c-1],[r,c+1]])
          if (B.inBounds(y,x)) cellAt(grid,y,x)?.classList.add('scan-preview');
      }
      else markScanArea(grid,r,c,key==='passiveBuoy'?6:(sk?.radius??1),'scan-preview');
    } else if (!own && (key==='strategicRecon'||key==='strategicStrike')) {
      markScanArea(grid,r,c,key==='strategicRecon'?3:4,'scan-preview');
    } else if (!own && ['subPing','surfaceWatch','surfaceCharge'].includes(key)) {
      const sub=subByKey(mySide(),S.armedSkill);
      if (sub) markScanArea(grid,...subBow(sub),key==='subPing'?6:4,'scan-preview');
    } else if (sk?.gun && S.armedSkill) {
      const def=B.fleetDef(S.armedSkill);
      if (def) showGunAim(grid,r,c,def,key,own);
    } else if (own && (key==='aswBeacon' || key==='gannet')) {
      markScanArea(grid,r,c,key==='gannet'?3:2,'scan-preview');
    } else if (!own) markMissileArea(key,r,c,'missile-preview');
  }

  function markScanArea(grid,r,c,radius,style) {
    for(let y=r-radius;y<=r+radius;y++) for(let x=c-radius;x<=c+radius;x++)
      if (B.inBounds(y,x)) cellAt(grid,y,x)?.classList.add(style);
  }

  function markMissileArea(skill,r,c,style,attacker=S.armedSkill) {
    const scan=skill==='airWarning'?B.ROGUE.cards.airWarning:B.SKILLS[skill];
    const scanStyle=style==='missile-plan'?'scan-plan':'scan-preview';
    if (!scan?.sensor && (scan?.scout || skill==='recon' || skill==='periscope')) {
      markScanArea($('#enemyGrid'),r,c,skill==='directionalSearch'?2:1,scanStyle);
      return;
    }
    if (scan?.sensor) {
      for (const [y,x] of B.scoutZonesFor(r,c,1,scan.size)[0]?.cells||[])
        cellAt($('#enemyGrid'),y,x)?.classList.add(scanStyle);
      return;
    }
    const weapon = B.SKILLS[skill];
    if (weapon?.missile !== 'search') return;
    const grid = $('#enemyGrid'), radius = weapon.searchRadius ?? 1;
    const env=missileEnvelope(mySide(),attacker,skill);
    if (env && style==='missile-preview') {
      const overlay=document.createElement('div'),label=document.createElement('span');
      overlay.className='aim-overlay';
      overlay.style.left=((c+1.5)*100/(B.SIZE+1))+'%';
      overlay.style.top=((r+1.5)*100/(B.SIZE+1))+'%';
      label.textContent=B.coord(r,c)+' · '+({independent:'独立制导',guided:'持续侦察引导',
        unsupported:'需要持续侦察',outside:'超出最大航程'})[env.band(r,c)];
      label.style[r<3?'top':'bottom']='calc(var(--cell) * 1.65)';
      if (c<5) label.style.left='calc(var(--cell) * -.5)';
      else if (c>=B.SIZE-5) label.style.right='calc(var(--cell) * -.5)';
      else label.style.transform='translateX(-50%)';
      overlay.appendChild(label);
      grid.appendChild(overlay);
    }
    if (env && !env.allows(r,c)) return;
    for (let y=r-radius;y<=r+radius;y++) for (let x=c-radius;x<=c+radius;x++) {
      if (B.inBounds(y,x) && (!env || env.allows(y,x))) cellAt(grid,y,x)?.classList.add(style);
    }
  }

  function cancelTargeting() {
    if (!planning() || S.pending || S.actionPending) return;
    S.depthMode=false;
    S.depthShip=S.depthSkill='';
    clearAimPreview();
    S.armedSkill=null;
    S.armedSkillId=S.skillBranch=S.rogueCardArmed=S.rogueDrawnCardId='';
    S.rogueDrawn=null;
    S.torpedoEntryRow=null;
    renderBattle();
  }

  function cancelAttack(index) {
    if (!planning() || S.pending || S.actionPending) return;
    const p=roundPlan(), i=p.attacks.findIndex(a=>a.index===index);
    if (i<0 || p.attacks[i].confirmed || p.attacks[i].scanning) return;
    const [removed]=p.attacks.splice(i,1);
    if (removed.skill==='dualSonar') p.attacks=p.attacks.filter(a=>a.joint!==removed.attacker);
    renderBattle();
  }

  function canEditMove() {
    return planning() && !S.pending && !S.actionPending && !S.armedSkill && !S.armedSkillId &&
      !S.depthMode && !S.rogueCardArmed && !S.redeployShip && !S.diveMovePending && !S.torpedoMovePending;
  }

  // 撤回后原舰位重新占格。检查其他舰的转向、航路和终点，避免结算时吞掉后续移动。
  function moveDependingOn(key,moves) {
    const original=S.board.find(s=>s.key===key);
    if (!original) return;
    const blocked=Object.fromEntries(B.cellsOfShip(original).map(p=>[p.join(','),true]));
    const overlaps=hull=>B.cellsOfShip(hull).some(p=>blocked[p.join(',')]);
    const positions=new Map(S.board.map(s=>[s.key,s]));
    for (const m of moves) {
      if (m.attacker===key || m.subMove || m.raider) continue;
      const ship=positions.get(m.attacker);
      if (!ship) continue;
      const start=m.turn ? {...ship,...m.turn} : ship;
      const end={...ship,r:m.r,c:m.c,dir:m.dir||ship.dir};
      if (overlaps(end) || (m.turn && overlaps(start)) ||
          (!m.rotate && !m.columbia && shipMovePathBlocked(start,m.r,m.c,blocked))) return m;
      positions.set(m.attacker,end);
    }
  }

  function replanMove(order) {
    if (!canEditMove()) return;
    const p=roundPlan(), key=order.attacker;
    if (!p.moves.includes(order)) return;
    if (p.attacks.some(a=>a.attacker===key && !a.released)) {
      return toast('请先取消该舰已安排的技能，再重新规划移动',true);
    }
    const dependent=!order.subMove && !order.raider && moveDependingOn(key,p.moves);
    if (dependent) {
      return toast('「'+B.fleetDef(dependent.attacker).name+'」需要经过或停在原舰位，请先调整该舰移动',true);
    }
    // 同一舰先原地转向、再移动时只显示一个虚影，一起撤回。
    p.moves=p.moves.filter(m=>m.attacker!==key);
    S.shipMoveMode=S.subMoveMode=S.columbiaMoveMode=S.columbiaRaiderMode=false;
    S.shipMoveKey=S.subMoveKey='';
    S.activeShip=key;
    closeDialog('skillDialog');
    if (order.subMove) enterSubMove(key);
    else if (order.columbia) enterColumbiaMove();
    else enterShipMove(key);
    if (!S.shipMoveMode && !S.subMoveMode && !S.columbiaMoveMode) renderBattle();
  }

  // 虚影只从本地指令生成，不进入棋盘占位、视野或联机数据。
  let moveCursor = null;
  function addMoveGhost(grid,ship,state) {
    const def=B.fleetDef(ship.key);
    if (!def) return;
    const el=makeShipSprite({...ship,len:def.len,width:def.width||1,model:''},false);
    el.classList.add('move-ghost',state);
    el.setAttribute('aria-hidden','true');
    grid.appendChild(el);
    return el;
  }

  function showMoveCursor(pos) {
    const cur=moveCursor;
    if (!cur) return;
    cur.el?.remove();
    cur.pos=pos;
    if (!pos) return;
    const hull={...cur.ship,...pos};
    const valid=cur.cells[pos.r+','+pos.c];
    cur.el=addMoveGhost(cur.grid,hull,valid?'is-preview':'is-blocked');
    // 锚点靠边时仍显示朝向，把越界部分裁掉，避免盖住相邻海域。
    if (!valid && cur.el) {
      const cells=B.cellsOfShip(hull), rows=cells.map(p=>p[0]), cols=cells.map(p=>p[1]);
      const clip=(axis,reverse=false)=>{
        const min=Math.min(...axis),max=Math.max(...axis);
        return 100*Math.max(0,reverse?max+1-B.SIZE:-min)/(max-min+1)+'%';
      };
      cur.el.style.clipPath='inset('+[clip(rows),clip(cols,true),clip(rows,true),clip(cols)].join(' ')+')';
    }
  }

  function drawMoveGhosts(own,enemy,ships,subs,col,raids) {
    const previous=moveCursor;
    moveCursor=null;
    own.classList.remove('moving-hull');
    enemy.classList.remove('moving-hull');
    if (S.game.phase!=='battle' || S.game.sim?.stage!=='plan') return;
    const me=mySide(), raid=S.game.raiders?.[me];
    const home=key=>S.board?.find(s=>s.key===key && !s.ghost);
    const moves=roundPlan().moves;
    for (const m of moves) {
      const ship=m.subMove?subByKey(me,m.attacker):m.raider?raid:home(m.attacker);
      if (!ship || (m.rotate && moves.some(n=>n.attacker===m.attacker && !n.rotate))) continue;
      const el=addMoveGhost(m.subMove||m.raider?enemy:own,
        {...ship,r:m.r,c:m.c,dir:m.dir||ship.dir},'is-planned');
      if (el && canEditMove()) {
        el.dataset.editMove=m.index;
        el.title='点击取消「'+B.fleetDef(m.attacker).name+'」的移动并重新规划';
        el.onclick=e=>{
          e.stopPropagation();
          replanMove(m);
        };
      }
    }
    if (!planning()) return;
    let ship,grid=own,cells=ships;
    if (S.shipMoveMode) {
      ship=home(S.shipMoveKey);
      if (ship && S.previewTurn) ship={...ship,...rotationTarget(ship)};
    } else if (S.subMoveMode) {
      ship=subMovePreview(selectedSub());
      grid=enemy;
      cells=subs;
      for (const m of moves.filter(m=>m.subMove)) {
        const occupied=new Set(subShapeCells({...subByKey(me,m.attacker),...m}).map(p=>p.join(',')));
        for (const k of Object.keys(cells)) {
          const [r,c]=k.split(',').map(Number);
          if (subShapeCells({...ship,r,c}).some(p=>occupied.has(p.join(',')))) delete cells[k];
        }
      }
    } else if (S.columbiaMoveMode) {
      ship=S.columbiaRaiderMode?raid:home('columbia');
      if (ship) ship=columbiaPreview(ship);
      cells=S.columbiaRaiderMode?raids:col;
      if (S.columbiaRaiderMode) grid=enemy;
    }
    if (!ship) return;
    grid.classList.add('moving-hull');
    moveCursor={grid,ship:{...ship,len:B.fleetDef(ship.key).len},cells};
    const last=previous?.grid===grid && previous.ship.key===ship.key && previous.pos;
    showMoveCursor(last || (S.shipMoveMode && S.previewTurn ? {r:ship.r,c:ship.c} : null));
  }

  function drawOrders() {
    clearAimPreview();
    const p = roundPlan(), undo = $('#undoOrder');
    const cancel=$('#cancelTarget'), list=$('#attackOrders');
    if (cancel) cancel.hidden=!(p && planning() && (S.armedSkill || S.depthMode || S.rogueCardArmed));
    if (list) {
      list.replaceChildren();
      if (p && planning()) for (const a of p.attacks) {
        const btn=document.createElement('button');
        btn.type='button';
        btn.className='btn btn-mini cancel-attack';
        const skill=B.SKILLS[a.skill]||(a.cardId && rogueCardDef(a.cardType||'landAir'));
        const name=a.attacker ? B.fleetDef(a.attacker)?.name||'' : '';
        const coord=B.inBounds(a.r,a.c) && a.cardType!=='sonar'?' '+B.coord(a.r,a.c):'';
        if (a.confirmed || a.scanning) {
          btn.textContent=(a.confirmed?'✓ 已结算':'侦察中…')+coord;
          btn.disabled=true;
          list.appendChild(btn);
          continue;
        }
        if (quickScout(a) && spLimit(mySide())===2) {
          const confirm=document.createElement('button');
          confirm.type='button';
          confirm.className='btn btn-mini btn-primary';
          confirm.textContent='确认侦察'+coord;
          confirm.title=name+' · 立即查看情报，确认后不可撤销';
          confirm.disabled=!!S.pending || S.actionPending || p.attacks.some(o=>o.scanning);
          confirm.onclick=()=>confirmQuickScout(a.index);
          list.appendChild(confirm);
        }
        const label=a.skill==='singleTorpedo'?matchSkill(B.fleetDef(a.attacker),skill).name:skill?.name;
        btn.textContent='× 取消'+(label||'技能')+coord;
        btn.title=name+' '+btn.textContent;
        btn.disabled=!!S.pending||S.actionPending;
        btn.onclick=()=>cancelAttack(a.index);
        list.appendChild(btn);
      }
    }
    if (undo) {
      undo.hidden = !p || !planning() || !(p.moves.length || p.attacks.some(a=>!a.confirmed && !a.scanning));
      undo.disabled = !!S.pending || S.actionPending;
    }
    if (!p) return;
    const end = $('#btnEndTurn');
    end.textContent = p.locked || S.game.sim[mySide()] ? '已确认' : '结束回合';
    end.disabled ||= !planning() || p.attacks.some(a=>a.scanning);
    for (const m of p.moves.concat(p.attacks)) {
      if (m.confirmed) continue;
      if (m.cardType === 'sonar') continue;
      const own = m.own || (p.moves.includes(m) && !m.subMove && !m.raider);
      const el = $( (own ? '#ownGrid' : '#enemyGrid') + ' [data-r="' + m.r + '"][data-c="' + m.c + '"]');
      if (el) el.classList.add(p.moves.includes(m) ? 'plan-move' : 'plan-fire');
      if (!own) markMissileArea(m.skill||m.cardType,m.r,m.c,'missile-plan',m.attacker);
      if (el && B.SKILLS[m.skill]?.gun) el.classList.add('gun-target');
      const second = splitPoint(m.branch);
      if (second) {
        const cell=cellAt($('#enemyGrid'),...second);
        cell?.classList.add('plan-fire');
        if (B.SKILLS[m.skill]?.gun) cell?.classList.add('gun-target');
      }
    }
  }

  function planAiMove(orders) {
    if (!battleMoveEnabled() || S.game.stun?.guest) return;
    const damage = B.damageByShip(S.aiBoard,S.game.shots.filter(s=>s.by==='host'));
    const choices = S.aiBoard.filter(s => !s.fixed && !s.ghost && damage[s.key] < (s.hp || B.fleetDef(s.key).hp) &&
      !shipStunned('guest',s.key) && !orders.some(a=>a.attacker===s.key));
    choices.sort((a,b) => damage[b.key]-damage[a.key]);
    for (const ship of choices) {
      if (!damage[ship.key] && Math.random() > 0.3) continue;
      const cells = Object.keys(shipMoveCells(S.aiBoard,ship,'guest'));
      if (cells.length) {
        const [r,c] = cells[Math.floor(Math.random()*cells.length)].split(',').map(Number);
        return {ship,r,c};
      }
    }
  }

  function applyAiMove({ship,r,c}) {
    const def = B.fleetDef(ship.key);
    const cost = fastMoveCost(def, Math.abs(ship.r-r)+Math.abs(ship.c-c));
    moveThroughDepthCharges('guest', ship, def, r, c);
    if (ship.key==='princeOfWales') ship.voyageAt=S.game.turnCount;
    spendAp('guest',cost);
    ship.lastMovedAt = S.game.turnCount;
    if (def.skills.includes('reservePlane')) carrierState(S.game,'guest',ship.key).reserve = false;
    markShipActed('guest',ship.key,true);
    invalidateScoutReveal('guest',ship.key);
    for (const sub of subList('host')) refreshSubIntel(sub,S.aiBoard,ship,true);
    detectScoutZonesSolo();
  }

  function planAiHonors(orders) {
    if (S.game.stun?.guest) return;
    const replace=(attacker,order)=>{
      const i=orders.findIndex(a=>a.attacker===attacker);
      if (i>=0) orders.splice(i,1,order);
      else if (order.free || orders.length<spOf('guest')) orders.push(order);
    };
    const fleet=livingUnits('guest');
    const available=(key,skill)=>fleet.some(d=>d.key===key) && !shipStunned('guest',key) &&
      !isSkillDisabled('guest',key,skill) && skillLeft('guest',B.fleetDef(key),skill)>0;
    if (available('taylor','sacrifice')) {
      const ally=wreckTargets('guest').sort((a,b)=>b.hp-a.hp)[0];
      if (ally) replace('taylor',{action:'support',attacker:'taylor',skill:'sacrifice',target:ally.key});
    }
    if (available('cossack','supplyRaid')) {
      const prior=S.game.shots.filter(s=>s.by==='guest');
      const known=[...autoRadarList('guest'),...prior.slice().reverse()].find(p=>
        (p.contact || p.hit) && !p.sunk && isDiscoveredTargetCell(prior,p.r,p.c,'guest','cossack'));
      if (known) replace('cossack',{action:'support',attacker:'cossack',skill:'supplyRaid',r:known.r,c:known.c});
    }
    const gun=orders.find(a=>a.attacker==='desmoines' && a.skill==='desmoinesGun');
    if (gun) {
      if (available('desmoines','fireFirst') && !isSkillCooling('guest','desmoines','fireFirst'))
        orders.push({action:'support',attacker:'desmoines',skill:'fireFirst',free:true});
      if (fireFirstReady('guest') || orders.some(a=>a.skill==='fireFirst'))
        gun.branch='split:'+(gun.r===B.SIZE-1?gun.r-1:gun.r+1)+','+gun.c;
    }
    if (available('gorizia','narrowEscape') && fleet.some(d=>d.key!=='gorizia' && B.countsForVictory(d)) &&
        damageShotsAgainst('guest','gorizia').reduce((n,s)=>n+s.dmg,0)>=3)
      replace('gorizia',{action:'support',attacker:'gorizia',skill:'narrowEscape'});
    if (available('takao','floatingAA') && damageShotsAgainst('guest','takao').reduce((n,s)=>n+s.dmg,0)>=2 &&
        livingUnits('host').some(d=>d.category==='carrier'))
      replace('takao',{action:'support',attacker:'takao',skill:'floatingAA'});
    if (available('richelieu','modernize') && (bigRound()<=3 || damageShotsAgainst('guest','richelieu').length))
      replace('richelieu',{action:'support',attacker:'richelieu',skill:'modernize'});
    if (available('yamato','beachShip') && fleet.some(d=>d.key!=='yamato' && B.countsForVictory(d)) &&
        damageShotsAgainst('guest','yamato').reduce((n,s)=>n+s.dmg,0)>=7)
      replace('yamato',{action:'support',attacker:'yamato',skill:'beachShip'});
    const nelson=fleet.find(d=>d.key==='nelson');
    if (nelson && fleet.length>1 && livingUnits('host').length>1 && !shipStunned('guest','nelson') &&
        !isSkillDisabled('guest','nelson','malta') && skillLeft('guest',nelson,'malta') && Math.random()<0.25)
      replace('nelson',{action:'malta',attacker:'nelson'});
    const origin=nightStart('guest',S.aiBoard?.find(s=>s.key==='nassau'));
    const free=!!S.game.nightRaid?.guest;
    if (!origin || !battleMoveEnabled() || (!free && Math.random()>=0.25)) return;
    const options=[];
    for(let dr=-3;dr<=3;dr++) for(let dc=-3;dc<=3;dc++) {
      const order={action:'nightRam',skill:'nightRam',attacker:'nassau',origin,r:origin.r+dr,c:origin.c+dc,free};
      if (nightPath('guest',order).length) options.push(order);
    }
    if (options.length) replace('nassau',options[Math.floor(Math.random()*options.length)]);
  }

  function planAi() {
    if (S.game.stun?.guest) return [];
    const prior = S.game.shots.filter(s => s.by === 'guest');
    const aiSubs = subList('guest');
    const sunk = B.sunkKeys(S.aiBoard, S.game.shots.filter(s => s.by === 'host'));
    const aiAlive = S.enemyFleet.filter(d => !sunk.has(d.key) && !underTruce('guest',d.key) && (d.category !== 'submarine' || subByKey('guest',d.key)));
    const orders = [];
    const heard=passiveContacts('guest');
    const visible = subList('host').find(b=>subVisible(b) || heard.exact.has(b.key) || listeningFix(b)?.contact);
    const contact=visible || heard.areas[0];
    if (spOf('guest') && contact && Math.random() < 0.8) {
      const {r,c}=contact;
      for (const def of aiAlive) {
        const ship=S.aiBoard.find(s=>s.key===def.key);
        if (!ship || shipStunned('guest',def.key)) continue;
        const skill=def.skills.find(k=>B.SKILLS[k]?.depth && !['passiveBuoy','activeSonar','dualSonar'].includes(k) &&
          (visible || !B.SKILLS[k].lockOnly) && depthInRange(ship,def,k,r,c,'guest') &&
          skillLeft('guest',def,k)>0 && !isSkillCooling('guest',def.key,k) && !isSkillDisabled('guest',def.key,k));
        if (!skill) continue;
        orders.push({asw:true,r,c,attacker:def.key,skill,lock:(skill==='asroc'||B.SKILLS[skill].lockOnly)?visible?.key:null});
        break;
      }
      if (!orders.length && conventionalTarget(visible)) orders.push({asw:true,r,c});
    }
    for (const aiSub of aiSubs) {
      if (orders.length >= spOf('guest')) break;
      if (underTruce('guest',aiSub.key)) continue;
      if (boatPower(aiSub)<=1) {
        orders.push({attacker:aiSub.key,skill:B.fleetDef(aiSub.key).batteryPack.charge,action:'skill',r:aiSub.r,c:aiSub.c});
        continue;
      }
      if (!ambushReady(aiSub) && Math.random() >= 0.3 && aiAlive.length !== 1) continue;
      const def = B.fleetDef(aiSub.key);
      const skill = def?.skills.find(k => isSubTorpedoSkill(k) && canFireSub('guest',def,k));
      if (def?.skills.includes('strategicStrike')) {
        const known=autoRadarList('guest').concat(subIntel(aiSub)).find(p=>p.contact);
        const tool=known?'strategicStrike':'strategicRecon';
        if (skillLeft('guest',def,tool)>0 && !isSkillCooling('guest',def.key,tool) && !isSkillDisabled('guest',def.key,tool)) {
          const target=known?[known.r,known.c]:aiPick();
          if (target) {
            orders.push({attacker:def.key,skill:tool,action:'skill',r:target[0],c:target[1]});
            continue;
          }
        }
      }
      if (battleSkills('guest',def).includes('subMine') && skillLeft('guest',def,'subMine')>0 &&
          !isSkillCooling('guest',def.key,'subMine') && (!skill || Math.random()<.25)) {
        // 只按本艇情报选择敌舰旁的空格。
        const intel=subIntel(aiSub);
        const candidates=intel.filter(p=>!p.contact && subTargetOk(aiSub,'subMine',p.r,p.c) &&
          intel.some(q=>q.contact && Math.max(Math.abs(q.r-p.r),Math.abs(q.c-p.c))===1));
        if (candidates.length) {
          const {r,c}=candidates[Math.floor(Math.random()*candidates.length)];
          orders.push({attacker:def.key,skill:'subMine',action:'skill',r,c});
          continue;
        }
      }
      if (skill) {
        const from=torpedoOrigin(aiSub);
        const known=(r,c)=>isDiscoveredTargetCell(prior,r,c,'guest',def.key);
        const range=torpedoRangeOf(def.key,skill);
        const close=def.underwater && subIntel(aiSub).find(p=>p.contact && torpedoDistance(from,p.r,p.c)<=range);
        const pick = close?[close.r,close.c]:aiPick((r,c) => {
          if (def.underwater) return torpedoDistance(from,r,c)>0 && torpedoDistance(from,r,c)<=range &&
            (def.underwater.guidance!=='wire'||known(r,c));
          const distance = Math.abs(r-aiSub.r)+Math.abs(c-aiSub.c);
          return distance >= 7 && distance <= 10 &&
            (skill !== 'precise' || isScoutedCell(prior,r,c,'guest'));
        });
        if (pick) orders.push({attacker:def.key,skill,action:'skill',r:pick[0],c:pick[1],
          branch:def.underwater && known(...pick)?'wireLock':''});
      }
    }
    // 和玩家一样，免费追击、免费炮击先锁定，不占用其它舰的技能点。
    const paid = orders.length;
    for (const def of aiAlive) {
      if (!def.skills.some(k => freeHonorSkill('guest',def.key,k))) continue;
      const extra = chooseAiFire([def],prior);
      if (extra && freeHonorSkill('guest',def.key,extra.skill)) orders.push(extra);
    }
    // 只根据已知情报选坐标，在执行玩家移动前锁定。
    for (let i = paid; i < spOf('guest'); i++) {
      const available = aiAlive.filter(d => !orders.some(o => o.attacker === d.key));
      const next = chooseAiFire(available, prior);
      if (!next) break;
      orders.push(next);
    }
    return orders;
  }

  function aiMissileWeapon(d) {
    const env=missileEnvelope('guest',d.key,d.skill);
    if (env?.hasTargetArea!==false && !isSkillCooling('guest',d.key,d.skill) &&
        skillLeft('guest',d,d.skill)>0 && !isSkillDisabled('guest',d.key,d.skill)) return d;
    const gun=d.skills.find(k=>B.SKILLS[k]?.gun && !B.SKILLS[k].passive);
    return gun ? {...d,skill:gun} : d;
  }

  function aiUnitTargets(def,shared) {
    if (def.category!=='submarine') return shared;
    return shared.concat(unitIntel('guest',def.key).filter(p=>p.contact).map(p=>[p.r,p.c]));
  }

  function chooseAiFire(aiAlive, prior) {
    const discovered = [];
    for (const p of autoRadarList('guest')) {
      if (p.contact && !shotMarkExpired(p)) discovered.push([p.r,p.c]);
    }
    prior.forEach(function (s) {
      if (shotMarkExpired(s)) return;
      if (s.contact || s.hit) discovered.push([s.r, s.c]);
      if (Array.isArray(s.cells)) s.cells.forEach(function (p) { discovered.push([p[0], p[1]]); });
    });
    const isBombSkill = isBombSkillKey;
    // 两种机队独立冷却，光辉级优先轰炸，轰炸冷却时改用鱼雷机。
    const usable = aiAlive.map(function (d) {
      if (B.SKILLS[d.skill]?.missile) return aiMissileWeapon(d);
      if (d.category === 'submarine') {
        const skill = d.skills.find(k => k === 'deckGun' || k === 'subBomb');
        return {...d,skill};
      }
      if (d.key==='nagato' && discovered.length && !isSkillCooling('guest',d.key,'pearlHarbor') &&
          skillLeft('guest',d,'pearlHarbor')>0 && !isSkillDisabled('guest',d.key,'pearlHarbor')) return {...d,skill:'pearlHarbor'};
      if (d.key === 'illustrious' && skillLeft('guest', d, 'taranto') > 0 &&
          !isSkillDisabled('guest', d.key, 'taranto')) return Object.assign({}, d, { skill: 'taranto' });
      if (d.classKey === 'illustrious' && discovered.length &&
          (isSkillCooling('guest', d.key, d.skill) || isSkillDisabled('guest', d.key, d.skill))) {
        return Object.assign({}, d, { skill: 'illustriousTorpedoBomber' });
      }
      if (!canBlindTorpedo(d,'arkroyalTorpedoBomber') ||
          isSkillCooling('guest', d.key, 'arkroyalTorpedoBomber') ||
          isSkillDisabled('guest', d.key, 'arkroyalTorpedoBomber')) return d;
      return Object.assign({}, d, { skill: 'arkroyalTorpedoBomber' });
    }).filter(function (d) {
      if (d.category === 'submarine') {
        const sub = subByKey('guest',d.key);
        if (!sub || !d.skill || !aiUnitTargets(d,discovered).some(p => d.skill === 'subBomb' || subTargetOk(sub,d.skill,...p))) return false;
      }
      return !shipStunned('guest', d.key) &&
        !isSkillCooling('guest', d.key, d.skill) && skillLeft('guest', d, d.skill) > 0 &&
        !isSkillDisabled('guest', d.key, d.skill) &&
        (d.skill === 'taranto' || canBlindTorpedo(d,d.skill) || !isBombSkill(d.skill) || aiUnitTargets(d,discovered).length > 0);
    });
    if (usable.length) {
      const ship = usable[Math.floor(Math.random() * usable.length)];
      const targets=aiUnitTargets(ship,discovered);
      if (B.SKILLS[ship.skill]?.missile === 'lock' && !targets.length) return;
      let pick = (isBombSkill(ship.skill) || B.SKILLS[ship.skill]?.missile) && targets.length
        ? targets[Math.floor(Math.random() * targets.length)]
        : (guardTauntPoint('host') || aiPick());
      // 舰炮射程：电脑也只能打射程内的列，越界就换一个射程内的格子
      const env=missileEnvelope('guest',ship.key,ship.skill);
      if (env && (!pick || !env.allows(...pick))) {
        pick=discovered.find(p=>env.allows(...p)) || aiPick(env.allows);
      } else if (ship.skill === 'deckGun') {
        pick = targets.find(p => subTargetOk(subByKey('guest',ship.key),ship.skill,...p));
      } else if ((B.SKILLS[ship.skill] || {}).gun) {
        const forward=gunForwardDeployed('guest',ship.key);
        const aiRange=gunRangeOf(ship.key,ship.skill,forward,'guest');
        const extended=gunRangeOf(ship.key,ship.skill,forward,'guest',true);
        const marked=discovered.find(([r,c])=>flagRangeMark('guest',ship.key,r,c) && gunDepthOk('guest',c,extended));
        if (marked) pick=marked;
        else if (!gunDepthOk('guest',pick[1],aiRange)) pick=aiPick((r,c)=>gunDepthOk('guest',c,aiRange));
      }
      if (pick) return { action:'skill', skill:ship.skill, attacker:ship.key, r:pick[0], c:pick[1],
        forward:gunForwardDeployed('guest',ship.key) };
    }
  }

  function attackerSunk(side,key) {
    return B.fleetDef(key)?.category === 'submarine' ? !subByKey(side,key) : !!sunkShipKeys(side)[key];
  }

  function attackOrders(p) {
    return p.attacks.filter(a => !a.own && !a.confirmed && !boardingLock(mySide(),a.attacker) && !attackerSunk(mySide(),a.attacker)).map(a => {
      const def = B.fleetDef(a.attacker);
      if (!def) return a;
      const gun = B.SKILLS[a.skill]?.gun;
      return {...a, attackerName:def.name, base:def.damage, forward:gun && gunForwardDeployed(mySide(),a.attacker),
        missileWindow:missileWindow(mySide(),a.attacker,a.skill,a.r,a.c),
        gunOrders:gun ? gunOrders(mySide(),a.attacker,a.c) : undefined, supportSpread:steadySupportFor(a.attacker),
        expose:B.SKILLS[a.skill]?.selfExpose ? [{ship:def.key,cells:ownShipCells(def.key)}] : []};
    });
  }

  // 跨海域只交换突入的航路。由防守方在所有常规移动完成后检查碰撞。
  function nightStart(side,ship) {
    const active=S.game.nightRaid?.[side];
    if (active) return active;
    if (!ship) return null;
    return {key:'nassau',r:ship.r,c:side==='host'?0:B.SIZE-(ship.dir==='h'?3:1),dir:ship.dir};
  }

  function nightPath(side,order) {
    if (!order || !battleMoveEnabled() || B.rudderLocked(S.game,side,'nassau') ||
        shipStunned(side,'nassau') || attackerSunk(side,'nassau')) return [];
    const def=B.fleetDef('nassau'), active=S.game.nightRaid?.[side];
    if (!active && (!skillLeft(side,def,'nightRam') || isSkillDisabled(side,'nassau','nightRam'))) return [];
    const origin=active || order.origin;
    if (origin?.key!=='nassau' || !B.canPlace([],origin) || (!active && origin.c!==nightStart(side,origin).c)) return [];
    const {r,c}=order;
    if (!Number.isInteger(r)||!Number.isInteger(c)) return [];
    const dr=r-origin.r, dc=c-origin.c, dist=Math.abs(dr)+Math.abs(dc);
    if (dist>shipMovePowerOf(def,side) || (active && !dist)) return [];
    const path=active?[]:[origin], steps=Math.max(Math.abs(dr),Math.abs(dc));
    for (let i=1;i<=steps;i++) {
      const at={key:'nassau',dir:origin.dir,r:Math.round(origin.r+dr*i/steps),c:Math.round(origin.c+dc*i/steps)};
      if (!B.canPlace([],at)) return [];
      path.push(at);
    }
    return path;
  }

  function aimNightRam() {
    const side=mySide();
    if (!planning() || actedShips(side).nassau || B.rudderLocked(S.game,side,'nassau')) return;
    closeDialog('skillDialog');
    S.armedSkill='nassau';
    S.armedSkillId='nightRam';
    S.shipMoveMode=S.subMoveMode=false;
    renderBattle();
    toast('黑夜撞击 · 点击敌方海域高亮格，选择舰体左上角的落点');
  }

  function planNightRam(r,c) {
    const side=mySide(),active=S.game.nightRaid?.[side];
    const origin=nightStart(side,S.board.find(s=>s.key==='nassau'));
    const order={attacker:'nassau',own:true,skill:'nightRam',origin,r,c,free:!!active,cost:active?B.moveCostOf(B.fleetDef('nassau')):0};
    if (!planning() || !nightPath(side,order).length) return toast('请选择高亮格',true);
    if (active ? apOf(side)<order.cost : actionUsed(side,'skill')) return toast('剩余行动点或技能点不足',true);
    return recordOrder(order);
  }

  function nightContact(board,side,order) {
    const path=nightPath(side,order);
    const sunk=B.sunkKeys(board,S.game.shots.filter(s=>s.by===side));
    for (const at of path) for (const [r,c] of B.cellsOfShip(at)) {
      const ship=board[B.shipAt(board,r,c)];
      if (ship && !sunk.has(ship.key)) return {key:ship.key,r,c,at,cells:B.cellsOfShip(ship)};
    }
    return null;
  }

  function syncNightBoard(side) {
    const board=boardOfSide(side), ship=board?.find(s=>s.key==='nassau');
    if (!ship) return;
    if (S.game.nightRaid?.[side]) { ship.ghost=true; return; }
    const back=S.game.nightReturn?.[side];
    if (!back || (!ship.ghost && ship.lastMovedAt!=null && ship.lastMovedAt>=back.at)) return;
    delete ship.ghost;
    const rest=board.filter(s=>s!==ship);
    const edge=side==='host'?B.SIZE-(ship.dir==='h'?3:1):0;
    const options=[];
    for (let r=0;r<B.SIZE;r++) for (let c=0;c<B.SIZE;c++) {
      if (B.canPlace(rest,{...ship,r,c})) options.push({r,c,score:Math.abs(r-back.r)+Math.abs(c-edge)});
    }
    const dest=options.sort((a,b)=>a.score-b.score)[0];
    if (dest) { ship.r=dest.r; ship.c=dest.c; }
    ship.lastMovedAt=back.at;
    if (side===mySide()) saveBoard();
  }

  function settleNight(side,order,contact,seen) {
    if (!order || !livingUnits(side).some(d=>d.key==='nassau')) return;
    const g=S.game,path=nightPath(side,order),foe=side==='host'?'guest':'host';
    if (!path.length) return;
    const raids=g.nightRaid ||= {};
    if (raids[side]) {
      const cost=B.moveCostOf(B.fleetDef('nassau'));
      if (apOf(side)<cost) return;
      spendAp(side,cost);
    } else {
      recordScoutUse(g,side,'nassau','nightRam');
      invalidateScoutReveal(side,'nassau');
    }
    if (!raids[side]) delete battleships(side)['strafed:nassau'];
    raids[side]=path.at(-1);
    strafeEntry(side,raids[side],seen ?? path.some(at=>raidInSight(side,at)));
    if (sunkShipKeys(side).nassau) { delete raids[side]; return; }
    const victim=contact && livingUnits(foe).find(d=>d.key===contact.key && d.category!=='submarine');
    const hit=victim && path.find(at=>B.cellsOfShip(at).some(([r,c])=>r===contact.r && c===contact.c));
    if (hit) {
      delete raids[side];
      (g.nightReturn ||= {})[side]={r:hit.r,at:g.turnCount};
      syncNightBoard(side);
      const add=(by,def,dmg,r,c,cells,selfFire)=>{
        const damage=(B.damageByShip([def],g.shots.filter(s=>s.by===by))[def.key]||0)+dmg;
        const hp=Math.max(0,def.hp-damage);
        const shot={by,attacker:'nassau',attackerName:'拿骚号',ship:def.key,shipName:def.name,skill:'nightRam',
          at:g.turnCount,r,c,dmg,damage,hp,maxHp:def.hp,hit:true,sunk:!hp,cells:hp?null:cells,
          primary:false,action:'skill',selfFire,owner:side};
        g.shots.push(shot);
        logShot(shot);
      };
      add(side,victim,3,contact.r,contact.c,contact.cells,false);
      const own=boardOfSide(side)?.find(s=>s.key==='nassau');
      const back=own || {key:'nassau',r:hit.r,c:side==='host'?B.SIZE-(hit.dir==='h'?3:1):0,dir:hit.dir};
      add(foe,B.fleetDef('nassau'),1,back.r,back.c,B.cellsOfShip(back),true);
      g.seq=g.shots.length;
    } else syncNightBoard(side);
  }

  function applyMoves(p) {
    p.beforeMove = S.board.map(s=>({...s}));
    if (S.mode === 'solo') p.aiBeforeMove = S.aiBoard.map(s=>({...s}));
    for (const m of p.moves) {
      if (m.subMove) continue;
      if (m.columbia) {
        S.columbiaMoveMode = true;
        S.columbiaRaiderMode = !!m.raider;
        if (m.raider) moveColumbiaRaider(m.r,m.c,m.dir);
        else moveColumbiaTo(m.r,m.c,m.dir);
        continue;
      }
      S.shipMoveKey = m.attacker;
      S.shipMoveMode = true;
      if (m.rotate || m.turn) rotateShipMove(m.turn || m);
      if (!m.rotate && S.shipMoveMode) moveShipTo(m.r,m.c);
    }
    S.shipMoveMode = false;
    S.shipMoveKey = '';
    saveBoard();
  }

  function moveIncomingSubs(moves,side,board) {
    const moved = new Map();
    for (const m of moves || []) {
      if (!m?.subMove || moved.has(m.attacker)) continue;
      const sub = moveIncomingSub(m,side,board);
      if (sub) moved.set(sub.key,sub);
    }
    // 水面舰先走，等敌艇也移到终点后再搜索，避免用起点锁住已经离开的潜艇。
    const path=S.orders?.ramPaths?.[side==='host'?'guest':'host'];
    if (path) for (const boat of subList(side).slice()) {
      if (!subShapeCells(boat).some(cell=>path.has(cell.join(',')))) continue;
      removeSub(side,boat.key);
      moved.delete(boat.key);
      (S.orders.rammedSubs ||= []).push(boat.key);
      addLog('无畏号撞沉了敌方潜艇','is-sunk');
    }
    const defender=side==='host'?'guest':'host';
    for (const ship of board || []) {
      if (ship.ghost || ship.lastMovedAt!==S.game.turnCount || !B.fleetDef(ship.key)?.skills.includes('hunterSearch')) continue;
      const contacts=hunterSearch(ship,defender);
      const report=S.orders?.reports?.find(x=>x.local==='shipMove' && x.ship===ship.key);
      if (report) report.sonarContact=contacts;
    }
    return [...moved.values()];
  }

  function moveIncomingSub(m, side, board) {
    const sub = subByKey(side,m?.attacker);
    if (!m || !sub?.canMove || sub.key !== m.attacker) return sub;
    const dir = ['h','v','l','u'].includes(m.dir) ? m.dir : sub.dir;
    if (!subLegalMoves([], {...sub,dir})[m.r + ',' + m.c]) return sub;
    const oldDir = sub.dir;
    sub.dir = dir;
    const travel = subTravelPath(board,sub,m.r,m.c,side);
    recordSubTravel(sub,{...travel,oldDir});
    if (subHas(sub,'nuclearCruise') && sub.speed>0 && sub.speed<=2) actedShips(side)['fast:'+sub.key]=true;
    if (sub.trackSource && sub.travelAt===S.game.turnCount) {
      const tracker=board.find(s=>s.key===sub.trackSource && !s.ghost);
      if (sub.pingUntil>S.game.turnCount && tracker && !subSunkSet(board,side).has(tracker.key) &&
          hullGap(B.cellsOfShip(tracker),subShapeCells(sub))<=6) sub.pingUntil=afterAttackRounds(1);
      sub.trackSource=null;
    }
    sub.sonar = subSonarResults(board,sub);
    if (travel.collision || subAdjacentToShip(board, sub, side)) sub.exposed = true;
    return putSub(side,sub);
  }

  function applyLocalFire(p) {
    for (const a of p.attacks.filter(x => x.own && !x.joint)) {
      if (boardingLock(mySide(),a.attacker)) continue;
      if (['malta','nightRam','modernize','beachShip','floatingAA','narrowEscape','fireFirst','supplyRaid','sacrifice'].includes(a.skill)) continue;
      S.armedSkill = a.attacker;
      S.armedSkillId = a.skill;
      S.skillBranch = a.branch || '';
      if (a.skill === 'finalDeclaration') activateFinalDeclaration();
      else if (a.skill === 'homeBombard') useHomeBombard(a.attacker);
      else if (B.SKILLS[a.skill]?.depth) {
        S.depthMode = true;
        S.depthShip = a.attacker;
        S.depthSkill=a.skill;
        placeDepthCharge(a.r,a.c,a.lock,a.partnerKey);
      } else {
        const received = S.game.shots.filter(s => s.by !== mySide());
        const sunk = B.sunkKeys(S.board,received);
        selfFire(a.r,a.c,S.board.filter(s => !sunk.has(s.key)),received);
      }
    }
  }

  // 防守方只用本机棋盘判定。暂存同一侧的前几次命中，整批完成后统一入账。
  async function defendOrders(orders, by) {
    const g = S.game, prior = g.shots, results = [];
    if (g.stun?.[by]) return results;
    const fleet = S.enemyFleet || [];
    const credits = g.sim?.credits?.[by] || 0;
    let budget = spOf(by) + credits;
    const seen = new Set();
    let usedAir = false, craneSkill = '';
    const before = g.turn;
    g.turn = by;
    g.shots = prior.slice();
    try {
      for (const order of orders) {
        if (g !== S.game || !order || !B.inBounds(order.r,order.c)) continue;
        if (order.action === 'intel') {
          const card = rogueFindCard(by,order.cardId);
          if (card && isIntelCard(card) && canPlayRogue(by,card)) {
            results.push({action:'intel',cardId:card.id,intel:rogueScan(S.board,card,order.r,order.c)});
          }
          continue;
        }
        if (!['skill','recon','rogueAir'].includes(order.action)) continue;
        if (order.action === 'rogueAir') {
          if (usedAir) continue;
          usedAir = true;
        } else {
          const def = fleet.find(d => d.key === order.attacker);
          if (!def || (def.category === 'submarine' && !subByKey(by,def.key)) || shipStunned(by,def.key) || isSkillDisabled(by,def.key,order.skill) ||
              !battleSkills(by,def).includes(order.skill) || isSkillCooling(by,def.key,order.skill) ||
              skillLeft(by,def,order.skill) <= 0 || (seen.has(def.key) && !credits)) continue;
          const crane = craneReady(by,def.key);
          if (crane && craneSkill === order.skill) continue;
          const free = freeDeckScout(by,def.key,order.skill) || (crane ? !craneSkill : freeHonorSkill(by,def.key,order.skill));
          if (!free && budget-- <= 0) continue;
          if (crane && !craneSkill) craneSkill = order.skill;
          else seen.add(def.key);
        }
        const msg = {...order, by, seq:g.seq, sub:subByKey(by,order.attacker), turnCount:g.turnCount,
          freeAction:order.attacker === 'maryland' && freeHonorSkill(by,order.attacker,order.skill)};
        const result = msg.action === 'rogueAir' ? await handleRogueAirRequest(msg,true) : await receiveShot(msg,true,results);
        if (!result || result.invalid) continue;
        results.push(result);
        const shots = result.skill==='strategicStrike' ? strategicDamage(by,result.data) :
          result.shots || (result.hit != null ? [result] : []);
        for (const shot of shots) {
          shot.by = by;
          shot.at = g.turnCount;
        }
        g.shots.push(...shots);
      }
    } finally {
      g.shots = prior;
      g.turn = before;
    }
    return results;
  }

  // 规划中双方可能同毫秒提交抽卡或辅助技能，按房主版本号合并，不依赖客户端时钟。
  function guestView(g) {
    if (!g?.shots) return g;
    return {...g,passiveBuoys:(g.passiveBuoys||[]).filter(b=>b.side==='guest'),
      shots:g.shots.map(s=>{
        if (s.by!=='host') return s;
        if (guidedShot(s)) return {...s,path:null};
        if (B.SKILLS[s.skill]?.depth && !s.hit) return {...s,r:0,c:0,aswResult:undefined};
        return s;
      })};
  }

  function publishBattleState(g) {
    if (S.settling || (g.sim && g.sim.stage !== 'plan' && g.phase === 'battle')) return;
    if (g.sim) g.sim.revision = (g.sim.revision || 0) + 1;
    return S.net.publishState(guestView(g));
  }

  function roundPublish() {
    const g = S.game;
    g.ts = Math.max(Date.now(), (g.ts || 0) + 1);
    if (S.mode === 'online' && S.role === 'host') {
      if (g.sim) g.sim.revision = (g.sim.revision || 0) + 1;
      saveHostGame();
      if (g.sim?.stage && g.sim.stage !== 'plan') roundPlan().snapshot = JSON.parse(JSON.stringify(g));
      S.net.publishState(guestView(g));
      S.net.setHostState({lobbyReady:S.lobbyReady,phase:g.phase,guestId:g.guestId,ready:true});
    }
    renderAll();
  }

  function sendRound(action,data = {}) {
    const p = roundPlan();
    if (!p || !S.net) return;
    const packet = {action, ...data, epoch:S.game.epoch, turnCount:S.game.turnCount, by:'guest'};
    clearTimeout(p.retry);
    function send() {
      if (p !== S.orders || S.mode !== 'online' || !S.net || S.game.phase !== 'battle' ||
          S.game.epoch !== packet.epoch || S.game.turnCount !== packet.turnCount) return;
      S.net.publishShot(targetId(),packet);
      p.retry = setTimeout(send,1800);
    }
    send();
  }

  // 双方锁定后、移动前登记同一份结果，持续侦察才能正常响应本轮移动。
  function commitQuickScans() {
    const g=S.game,p=roundPlan(), before=g.turn;
    for (const side of ['host','guest']) for (const x of p.scans[side]) {
      g.turn=side;
      const {attacker,skill,zones,spotted,points}=x;
      if (x.cardId) {
        const card=rogueFindCard(side,x.cardId);
        if (!card) continue;
        if (zones.length) storeScoutZones(g,side,zones,'');
        else ensureRogueState().effects[side].intel=rogueIntel(side).concat(points);
        removeRogueCard(side,card.id);
      } else if (x.scope) {
        commitSubTool(side,skill,x.scope,attacker);
      } else {
        if (x.shots?.length) {
          verifyFakeWrecks(g,side,x);
          g.shots.push(...x.shots);
          g.seq=g.shots.length;
        } else {
          recordScoutUse(g,side,attacker,skill);
          recordMultiScout(g,side,attacker,spotted);
          storeScoutZones(g,side,zones,attacker);
          for (const s of spotted) addScoutSpottedRaw(side,s.ship,s.shipName,s.cells,g.turnCount+SCOUT_ZONE_TURNS);
        }
        settleDeckScout(side,attacker,skill,!!(zones.length || x.shots?.length));
        addGunCooldown(side,attacker,skill,[]);
        if (x.lost || x.response) logScoutLoss(x.lost,side===mySide(),x);
      }
    }
    g.turn=before;
  }

  function changeStage(stage) {
    S.game.sim.stage = stage;
    if (stage==='move') commitQuickScans();
    S.game.turn = mySide();
  }

  async function lockRound() {
    if (!planning()) return;
    if (roundPlan().attacks.some(a=>a.scanning)) return toast('正在等待侦察结果');
    // 快速确认也不能跳过本轮开局的周期雷达。
    maybeTriggerAutoRadar();
    const p = roundPlan(), g = S.game;
    if (g.rogue?.draft?.[mySide()] || (isRogueMode() && rogueDraftRoundDue(mySide()))) {
      toast('请先完成抽卡',true);
      return;
    }
    p.skipped ||= {...g.stun};
    p.locked = true;
    S.armedSkill = null;
    S.armedSkillId = S.skillBranch = S.rogueCardArmed = '';
    S.shipMoveMode = S.subMoveMode = S.depthMode = S.columbiaMoveMode = false;
    g.turn = 'waiting';
    if (S.mode === 'online') {
      if (S.role === 'guest') {
        sendRound('roundReady');
        renderBattle();
      } else {
        g.sim.host = true;
        startMoves();
      }
      return;
    }
    g.turn = 'guest';
    const ai = planAi();
    planAiHonors(ai);
    const surfaceMove = planAiMove(ai);
    const aiMoves = [];
    for (const sub of subList('guest')) {
      if (!sub.canMove || g.stun?.guest || ai.some(a => a.attacker === sub.key)) continue;
      const choices = Object.keys(subLegalMoves([],sub));
      if (choices.length) {
        const [r,c] = choices[Math.floor(Math.random()*choices.length)].split(',').map(Number);
        aiMoves.push({attacker:sub.key,subMove:true,r,c,dir:sub.dir});
      }
    }
    changeStage('move');
    applyMoves(p);
    if (surfaceMove) applyAiMove(surfaceMove);
    moveIncomingSubs(p.moves,'host',S.aiBoard);
    moveIncomingSubs(aiMoves,'guest',S.board);
    const ram=p.attacks.find(a=>a.skill==='nightRam');
    if (ram) settleNight('host',ram,nightContact(S.aiBoard,'host',ram));
    startBoarding('host',p.attacks);
    startBoarding('guest',ai);
    settleShipOrders('host',p.attacks,voyageTargets('host'));
    settleShipOrders('guest',ai,voyageTargets('guest'));
    if ((awayForRepairs('host') || awayForRepairs('guest')) && roundWinners(new Set())) return;
    p.enemyOrders=ai.filter(a=>a.action==='malta');
    const raid=ai.find(a=>a.skill==='nightRam');
    if (raid) settleNight('guest',raid,nightContact(S.board,'guest',raid));
    checkDepthCharges('host');
    checkDepthCharges('guest');
    if (S.game.phase !== 'battle') return;
    changeStage('fire');
    const asw = ai.find(a=>a.asw && !boardingLock('guest',a.attacker));
    if (asw) {
      g.turn = 'guest';
      if (asw.skill) {
        const {attacker,skill,r,c,lock}=asw;
        const def=B.fleetDef(attacker);
        g.shots.push({by:'guest',r,c,attacker,attackerName:def.name,skill,action:'skill',primary:true,depth:true,hit:false,at:g.turnCount});
        g.seq=g.shots.length;
        resolveDepthWeapon('guest',def,r,c,skill,lock);
        markAction('guest','skill');
        markShipActed('guest',attacker);
      } else if (!attackSubmarine('guest',asw.r,asw.c,'')) markAction('guest','skill');
      g.turn = 'host';
    }
    applyLocalFire(p);
    g.turn = 'waiting';
    renderBattle();
    const incoming = await defendOrders(ai.filter(a=>!a.asw),'guest');
    if (S.game !== g || p !== S.orders || S.mode !== 'solo') return;
    g.turn = 'host';
    const outgoing = attackOrders(p);
    for (const order of outgoing) {
      if (!B.SKILLS[order.skill]?.missile) continue;
      order.missileChoice = await selectMissileTarget(S.aiBoard,g.shots.filter(s=>s.by==='host'),'guest',order);
      if (S.game !== g || p !== S.orders || g.phase !== 'battle') return;
    }
    finishRound(outgoing,incoming,true);
  }

  function startMoves() {
    const g = S.game, p = roundPlan();
    if (g.sim.host && g.sim.guest && g.sim.stage === 'plan') {
      changeStage('move');
      g.sim.subMoves = p.moves.filter(m => m.subMove);
      g.sim.ram=p.attacks.find(a=>a.skill==='nightRam');
      g.sim.supply=p.attacks.find(a=>a.skill==='supplyRaid' && !B.SKILLS.supplyRaid.unavailable);
      applyMoves(p);
    }
    g.turn = g.sim.host ? 'waiting' : 'host';
    roundPublish();
  }

  async function guestStage() {
    const p = roundPlan(), g = S.game, sim = g.sim;
    if (!p || !sim || S.role !== 'guest') return;
    if (sim.guest) {
      p.locked = true;
      if (sim.stage === 'plan') clearTimeout(p.retry);
    }
    if (p.stage === sim.stage) return;
    p.stage = sim.stage;
    if (sim.stage==='revenge') {
      sendRound('roundRevenge',{shots:deathTorpedoes('host',S.board)});
      return;
    }
    if (sim.stage === 'plan') return;
    clearTimeout(p.retry);
    g.turn = 'guest';
    if (sim.stage === 'move') {
      for (const side of ['host','guest']) for (const x of p.scans[side]) {
        if ((x.lost && x.cabot) || x.response) logScoutLoss(x.lost,side===mySide(),x);
      }
      applyMoves(p);
      const movedSubs = moveIncomingSubs(sim.subMoves,'host',S.board);
      const orders = attackOrders(p);
      g.turn = 'waiting';
      if (p.attacks.some(a=>a.skill==='malta')) orders.push({action:'malta',attacker:'nelson'});
      for (const a of p.attacks) if (['beachShip','modernize','narrowEscape','floatingAA','fireFirst','sacrifice','supplyRaid'].includes(a.skill))
        orders.push({action:'support',attacker:a.attacker,skill:a.skill,target:a.target,r:a.r,c:a.c,
          cells:a.skill==='floatingAA'?ownShipCells('takao'):a.skill==='sacrifice'?ownShipCells(a.attacker):undefined});
      const ram=p.attacks.find(a=>a.skill==='nightRam');
      const contact=sim.ram?nightContact(S.board,'host',sim.ram):null;
      const supply=supplyContact(S.board,sim.supply);
      // 客机只回报是否进入视距，不向房主发送观察舰坐标。
      const sight={charge:raidInSight('host',g.raiders?.host),
        night:sim.ram?nightPath('host',sim.ram).some(at=>raidInSight('host',at)):raidInSight('host',g.nightRaid?.host)};
      sendRound('roundMoved',{orders,reports:p.reports.slice(),subMoves:p.moves.filter(m => m.subMove),movedSubs,rammed:p.rammedSubs,ram,contact,sight,supply,near:voyageTargets('guest')});
    } else if (sim.stage === 'fire') {
      p.reports = [];
      applyLocalFire(p);
      g.turn = 'waiting';
      const results = await defendOrders(sim.orders || [],'host');
      if (S.game !== g || S.orders !== p) return;
      sendRound('roundFired',{results,reports:p.reports,joint:p.attacks.find(a=>a.joint),sound:scanBoatWater('guest',S.board,results)});
    }
  }

  async function receiveRound(msg) {
    const g = S.game, sim = g.sim, p = roundPlan();
    if (!sim || !p || S.role !== 'host' || msg.by !== 'guest' ||
        msg.epoch !== g.epoch || msg.turnCount !== g.turnCount || p.busy) return;
    if (sim.stage==='revenge' && msg.action==='roundRevenge' && p.afterVolley) {
      const {orders,wins}=p.afterVolley;
      delete p.afterVolley;
      appendDeathTorpedoes('host',msg.shots);
      return settleAfterVolley(orders,wins,false);
    }
    if (msg.action === 'roundReady' && sim.stage === 'plan' && !sim.guest) {
      if (g.rogue?.draft?.guest) return;
      sim.guest = true;
      startMoves();
      return;
    }
    const moving = sim.stage === 'move' && msg.action === 'roundMoved';
    if (!moving && !(sim.stage === 'fire' && msg.action === 'roundFired')) return;
    p.busy = true;
    try {
      g.turn = 'guest';
      for (const report of msg.reports || []) {
        if (!moving && report.action === 'finalDeclare') await receiveShot({action:'finalDeclare',by:'guest'});
        if (report.action === 'guestLocal' && ['shipMove','depthTurn','depthCharge','selfFire','columbiaHit','columbiaMove','homeBombard'].includes(report.local))
          await receiveShot({...report,by:'guest'});
      }
      if (moving) {
        for (const raw of msg.movedSubs || []) {
          const sub = cleanSub(raw);
          if (!sub || !subByKey('host',sub.key) || !sim.subMoves?.some(m => m.attacker === sub.key)) continue;
          putSub('host',{...sub,owner:'host',boardSide:'guest'});
        }
        moveIncomingSubs(msg.subMoves,'guest',S.board);
        if (msg.reports?.some(r=>r.local==='shipMove' && r.ship==='dreadnought') &&
            S.enemyFleet.some(d=>d.key==='dreadnought') && !isSkillDisabled('guest','dreadnought','ramSub')) {
          for (const key of msg.rammed||[]) if (subByKey('host',key)) removeSub('host',key);
        }
        checkDepthCharges('host');
        checkDepthCharges('guest');
        if (sim.ram) settleNight('host',sim.ram,msg.contact,msg.sight?.night);
        if (msg.ram) settleNight('guest',msg.ram,nightContact(S.board,'guest',msg.ram));
        p.enemyOrders = (msg.orders || []).filter(a => !attackerSunk('guest',a.attacker));
        startBoarding('host',p.attacks,msg.supply);
        startBoarding('guest',p.enemyOrders);
        settleShipOrders('host',p.attacks,voyageTargets('host'),msg.sight);
        settleShipOrders('guest',p.enemyOrders,msg.reports?.some(x=>x.local==='shipMove' && x.ship==='princeOfWales' && x.distance>0)?msg.near:[]);
        if ((awayForRepairs('host') || awayForRepairs('guest')) && roundWinners(new Set())) return;
        changeStage('fire');
        applyLocalFire(p);
        sim.orders = attackOrders(p);
        g.turn = 'waiting';
        roundPublish();
      } else {
        const incoming = await defendOrders(p.enemyOrders || [],'guest');
        if (S.game !== g || S.orders !== p) return;
        p.sound=msg.sound;
        p.guestJoint=msg.joint;
        finishRound(msg.results || [], incoming, false);
      }
    } finally { p.busy = false; }
  }

  // 由单机或房主统一处理。结算双方的攻击后再挂上跨轮效果，避免结算顺序影响本轮行动。
  function registerRoundHits(g) {
    for (const side of ['host','guest']) {
      if (!g.shots.some(s=>s.at===g.turnCount && (s.selfFire?s.owner:s.by)===side &&
          s.attacker==='dido' && s.skill==='didoGun') || isSkillDisabled(side,'dido','copenhagen')) continue;
      const foe=side==='host'?'guest':'host', pool=livingUnits(foe);
      const target=pool[Math.floor(Math.random()*pool.length)];
      if (!target || (target.key==='euryalus' && !isSkillDisabled(foe,target.key,'medVeteran'))) continue;
      const map=ensureSkillCooldowns()[foe];
      for (const key of battleSkills(foe,target)) {
        const sk=B.SKILLS[key];
        if (!sk || sk.passive || sk.auto || !(sk.air || sk.carrierBomb || sk.torpedoBomber ||
            (sk.scout && !sk.sensor && !sk.instantSearch) || sk.interceptRate || key==='cabotPatrol')) continue;
        const id=skillCooldownKey(target.key,key);
        map[id]=Math.max(map[id]||0,g.turnCount+1)+ROUND_TICKS;
        battleships(foe)['copenhagen:'+id]=map[id];
      }
    }
    // 双端只按最终入账的命中消耗首沉之誓，随后再发放本轮沉没奖励。
    for (const shot of g.shots) {
      if (shot.at === g.turnCount && shot.bonusUsed && g.attackBonus?.[shot.by]) delete g.attackBonus[shot.by][shot.attacker];
    }
    const stuns = ensureShipStun();
    const seen = new Set();
    for (const shot of g.shots) {
      if (!shot.hit || !shot.ship || shot.selfFire) continue;
      const side = shot.by === 'host' ? 'guest' : 'host';
      // 双方伤害入账后再发放沉没奖励，不能给同轮已经提交的攻击加伤。
      if (shot.at === g.turnCount && shot.sunk && !shot.ghost && !shot.refused) triggerSinkPassives(side, shot.ship);
      if (shot.at === g.turnCount && shot.skill === 'lexingtonFire') {
        g.burns[side].push({ship:shot.ship, until:afterAttackRounds(2)});
      }
      const pair = [side,shot.attacker,shot.ship].join('/');
      if (seen.has(pair)) continue;
      seen.add(pair);
      if (shot.at !== g.turnCount || !B.fleetDef(shot.attacker)?.skills.includes('deterrence')) continue;
      stuns[side][shot.ship] = Math.max(stuns[side][shot.ship] || 0, afterAttackRounds(3));
    }
  }

  // 回合状态只由房主或单机结算，客机只读同步快照。记录回合序号，不混用半回合时间戳。
  function copyBattleships(g) {
    return {host:{...g?.battleships?.host},guest:{...g?.battleships?.guest}};
  }

  function battleships(side) {
    return (S.game.battleships ||= copyBattleships())[side];
  }

  function modernizing(side) {
    const start=S.game?.battleships?.[side]?.refit;
    return !!start && bigRound()>start && bigRound()<=start+5;
  }

  function modernized(side) {
    const start=S.game?.battleships?.[side]?.refit;
    return !!start && bigRound()>start+5;
  }

  function awayForRepairs(side) {
    return !!S.game && (S.game.battleships?.[side]?.returnRound||0)>bigRound();
  }

  function grounded(side,key) {
    return key==='yamato' && !!S.game?.battleships?.[side]?.beached;
  }

  // 房主只同步触发记录。各端在自己的棋盘执行一次后退，不公开舰位。
  function retreatBow(side,ship) {
    ship.bowRetreated=true;
    const board=boardOfSide(side);
    const subs=side===mySide()?enemySubCellsOn(board):subList('host').flatMap(subShapeCells);
    const blocked=new Set(subs.map(c=>c.join(',')));
    for (let i=0;i<5 && battleMoveEnabled();i++) {
      const next={...ship,c:ship.c+(side==='host'?-1:1)};
      if (B.cellsOfShip(next).some(c=>!B.inBounds(...c) || blocked.has(c.join(',')))) break;
      const occupied=board.some(s=>s!==ship && (!s.ghost || s.key==='gorizia') &&
        B.cellsOfShip(s).some(([r,c])=>B.cellsOfShip(next).some(([y,x])=>r===y && c===x)));
      if (occupied) break;
      ship.c=next.c;
      ship.lastMovedAt=S.game.turnCount;
    }
    if (side===mySide()) saveBoard();
  }

  function rescueOrleans(g,side) {
    if (g.battleships?.[side]?.bow || !sunkShipKeys(side).neworleans ||
        isSkillDisabled(side,'neworleans','coconutBow')) return false;
    const hits=damageShotsAgainst(side,'neworleans');
    const lethal=hits.findIndex(s=>s.sunk && s.at===g.turnCount);
    if (lethal<0) return false;
    battleships(side).bow=true;
    const max=B.fleetDef('neworleans').hp;
    let prior=hits.slice(0,lethal).reduce((n,s)=>n+Number(s.dmg),0);
    for (let i=lethal-1;i>=0 && prior>max-2;i--) {
      const cut=Math.min(hits[i].dmg,prior-(max-2));
      hits[i].dmg-=cut;
      prior-=cut;
    }
    // 血量重置为 2，后续独立命中仍可再次击沉。
    hits[lethal].dmg=max-2-prior;
    for (const shot of hits.slice(lethal)) {
      prior+=Number(shot.dmg);
      shot.damage=prior;
      shot.hp=Math.max(0,max-prior);
      shot.sunk=prior>=max;
      shot.allSunk=false;
      if (!shot.sunk) shot.cells=null;
    }
    invalidateScoutReveal(side,'neworleans');
    syncBattleships();
    addLog('新奥尔良号触发「椰木舰艏」，血量重置为 2 点。','is-system');
    return true;
  }

  function syncBattleships() {
    for (const side of ['host','guest']) {
      syncRevival(side);
      const def=(side===mySide()?S.fleet:S.enemyFleet)?.find(d=>d.key==='takao');
      const electric=(side===mySide()?S.fleet:S.enemyFleet)?.find(d=>d.key==='inazuma');
      if (electric) electric.hp=S.game.battleships?.[side]?.structureLost?3:6;
      if (def) def.hp=S.game.battleships?.[side]?.floatingAA?3:B.fleetDef('takao').hp;
    }
    for (const side of ['host','guest']) for (const ship of boardOfSide(side)||[]) {
      if (ship.key==='richelieu') ship.modernized=modernized(side);
      if (ship.key==='inazuma') ship.hp=S.game.battleships?.[side]?.structureLost?3:6;
      if (ship.key==='cossack') ship.ghost=!!S.game.battleships?.[side]?.boarding;
      if (boardingLock(side,ship.key) || underTruce(side,ship.key)) ship.silenced=true;
      else delete ship.silenced;
      if (ship.key==='gorizia') ship.ghost=awayForRepairs(side);
      if (ship.key==='takao') {
        ship.floatingAA=!!S.game.battleships?.[side]?.floatingAA;
        ship.hp=ship.floatingAA?3:B.fleetDef(ship.key).hp;
      }
      if (ship.key==='neworleans' && S.game.battleships?.[side]?.bow && !ship.bowRetreated)
        retreatBow(side,ship);
      if (ship.key==='yamato' && ship.beached && !grounded(side,ship.key)) {
        delete ship.beached;
        delete ship.ghost;
      }
      if (grounded(side,ship.key)) {
        ship.ghost=true;
        ship.beached=true;
      }
    }
  }

  function voyageTargets(side) {
    const board=boardOfSide(side)||[], prince=board.find(s=>s.key==='princeOfWales');
    if (!prince || prince.voyageAt!==S.game.turnCount || prince.ghost || !battleMoveEnabled()) return [];
    const hull=B.cellsOfShip(prince);
    return board.filter(s=>s!==prince && !s.ghost && !s.fixed && hullGap(hull,B.cellsOfShip(s))<=2).map(s=>s.key);
  }

  function wreckTargets(side) {
    const sunk=sunkShipKeys(side);
    return ((side===mySide()?S.fleet:S.enemyFleet)||[]).filter(d=>d.key!=='taylor' &&
      (d.category==='submarine'?subLost(side,d.key):sunk[d.key]));
  }

  function remainingHull(side,def) {
    const shots=S.game.shots.filter(s=>s.by!==side);
    return Math.max(0,def.hp-(B.damageByShip([def],shots)[def.key]||0));
  }

  function specialHit(side,def,cells,dmg,attacker,skill,selfFire=false) {
    const g=S.game,by=side==='guest'?'host':'guest';
    const hp=Math.max(0,remainingHull(side,def)-dmg);
    const [r,c]=cells[0];
    const shot={by,attacker,attackerName:B.fleetDef(attacker).name,skill,ship:def.key,shipName:def.name,
      at:g.turnCount,r,c,hit:true,dmg,hp,maxHp:def.hp,damage:def.hp-hp,sunk:!hp,cells:hp?null:cells,
      primary:false,action:'skill',selfFire,owner:selfFire?side:by};
    g.shots.push(shot);
    g.seq=g.shots.length;
    logShot(shot);
    return shot;
  }

  // 水面舰由持有私有棋盘的一端选位，复活位置不随战报公开。
  function revivalSpot(cells,hull,legal) {
    let best=null,score=Infinity;
    for (const dir of [hull.dir==='v'?'v':'h',hull.dir==='v'?'h':'v']) {
      for (let r=0;r<B.SIZE;r++) for (let c=0;c<B.SIZE;c++) {
        const test={...hull,r,c,dir};
        if (!legal(test)) continue;
        const shape=hull.owner?subShapeCells(test):B.cellsOfShip(test);
        const dist=hullGap(cells,shape)*B.SIZE*2+cellGap(cells[0],[r,c]);
        if (dist<score) { best={r,c,dir}; score=dist; }
      }
    }
    return best;
  }

  function syncRevival(side) {
    const key=S.game.battleships?.[side]?.sacrifice,board=boardOfSide(side);
    if (!key || !board || B.fleetDef(key)?.category==='submarine') return;
    const taylor=board.find(s=>s.key==='taylor');
    let hull=board.find(s=>s.key===key);
    if (!taylor || hull?.revived) return;
    if (!hull) hull={...B.fleetDef(key),dir:taylor.dir};
    const rest=board.filter(s=>s!==hull);
    const spot=revivalSpot(B.cellsOfShip(taylor),hull,test=>B.canPlace(rest,test,-1));
    if (!spot) return;
    if (!board.includes(hull)) board.push(hull);
    Object.assign(hull,spot,{revived:true,ghost:false});
    invalidateScoutReveal(side,key);
    removeScoutSpotted(side==='host'?'guest':'host',key);
  }

  function reviveAlly(side,order) {
    const g=S.game,foe=side==='host'?'guest':'host',state=battleships(side);
    const ally=wreckTargets(side).find(d=>d.key===order.target);
    const ship=boardOfSide(side)?.find(s=>s.key==='taylor');
    const cells=ship?B.cellsOfShip(ship):order.cells;
    if (!ally || !cells?.length || state.sacrifice) return;
    const hp=Math.ceil(ally.hp/3);
    if (ally.category==='submarine') {
      const wreck=S.subs.wrecks?.[side]?.find(w=>w.key===ally.key);
      if (!wreck) return;
      const boat={...makeSubState(ally,side,foe),...wreck,hp};
      const spot=revivalSpot(cells,boat,b=>subFootprintInBounds(b,b.r,b.c,b.dir) && !overlapsSub(b,b.r,b.c));
      if (!spot) return;
      S.subs.lost[side]=S.subs.lost[side].filter(k=>k!==ally.key);
      S.subs.wrecks[side]=S.subs.wrecks[side].filter(w=>w!==wreck);
      putSub(side,{...boat,...spot});
      (g.subSunk||={})[side]=false;
    }
    for (const s of g.shots) if (s.by===foe && s.ship===ally.key && s.sunk) {
      s.sunk=false;
      s.cells=null;
      s.allSunk=false;
    }
    if (ally.category!=='submarine') {
      const raid=g.raiders?.[side];
      if (raid?.key===ally.key && raid.expired) g.raiders[side]=null;
      const damage=B.damageByShip([ally],g.shots.filter(s=>s.by===foe))[ally.key];
      repairShipDamage(side,ally.key,damage-ally.hp+hp);
    }
    state.sacrifice=ally.key;
    syncRevival(side);
    const def=B.fleetDef('taylor');
    specialHit(side,def,cells,remainingHull(side,def),'taylor','sacrifice',true);
    addLog('泰勒号牺牲，'+ally.name+'复活，恢复 '+hp+' 点血量。','is-system');
  }

  function supplyContact(board,order) {
    if (!order || !board || !B.inBounds(order.r,order.c)) return null;
    const before=(board===S.board?S.orders?.beforeMove:S.orders?.aiBeforeMove)||board;
    const target=before[B.shipAt(before,order.r,order.c)];
    const ship=target && board.find(d=>d.key===target.key);
    if (!ship || ship.ghost || ship.fixed) return null;
    const cells=B.cellsOfShip(ship);
    for (let gap=1;gap<=B.SIZE;gap++) for (const [y,x] of cells)
      for (const [r,c,dir] of [[y,x-gap,'v'],[y,x+gap,'v'],[y-gap,x,'h'],[y+gap,x,'h'],
          [y-2,x-gap,'v'],[y-2,x+gap,'v'],[y-gap,x-2,'h'],[y+gap,x-2,'h']]) {
        const raid={key:'cossack',r,c,dir};
        if (B.canPlace(board,raid,-1)) return {target:ship.key,cells,raid};
      }
    return null;
  }

  function boardingLock(side,key) {
    const states=S.game?.battleships;
    return !!key && !!((key==='cossack' && states?.[side]?.boarding) ||
      states?.[side==='host'?'guest':'host']?.boarding?.target===key);
  }

  function finishBoarding() {
    for (const side of ['host','guest']) {
      const state=battleships(side),b=state.boarding;
      if (!b) continue;
      const foe=side==='host'?'guest':'host';
      const ship=livingUnits(side).find(d=>d.key==='cossack');
      const enemy=livingUnits(foe).find(d=>d.key===b.target);
      if (ship && enemy) {
        const a=remainingHull(side,ship),z=remainingHull(foe,enemy);
        if (a && z) {
          specialHit(foe,enemy,b.cells,a,'cossack','supplyRaid');
          specialHit(side,ship,B.cellsOfShip(b.raid),z,'cossack','supplyRaid',true);
        }
      }
      delete state.boarding;
      syncBattleships();
    }
  }

  function strafeEntry(owner,raid,seen=raidInSight(owner,raid)) {
    if (!seen || !raid || raid.expired) return;
    const side=owner==='host'?'guest':'host',g=S.game;
    const state=battleships(owner),flag='strafed:'+raid.key;
    if (state[flag]) return;
    state[flag]=true;
    if (!livingUnits(side).some(d=>d.key==='laffey') || isSkillDisabled(side,'laffey','closeStrafe')) return;
    const def=livingUnits(owner).find(d=>d.key===raid.key);
    if (!def) return;
    const cells=B.cellsOfShip(raid),center=cells[Math.floor(cells.length/2)],sk=B.SKILLS.bensonGun;
    const bonus=honorDamage(side,'laffey');
    addLog('拉菲号触发「近距离扫射」，向'+def.name+'齐射。','is-system');
    for (let i=0;i<sk.shells;i++) {
      const [r,c]=spreadPoint(...center,sk.spread);
      const hit=cells.some(([y,x])=>r===y && c===x) && Math.random()<GUN_ACCURACY;
      const base={r,c,by:side,attacker:'laffey',attackerName:'拉菲号',skill:'bensonGun',
        at:g.turnCount,primary:false,action:'skill',hit:false};
      if (hit && raid===g.raiders?.[owner]) {
        g.shots.push({...base,...resolveRaiderShot(owner,r,c,'bensonGun','laffey')});
      } else if (hit && !sunkShipKeys(owner)[raid.key]) {
        specialHit(owner,def,[[r,c],...cells.filter(([y,x])=>y!==r||x!==c)],rollWeaponDamage(sk)+bonus,'laffey','bensonGun');
      } else g.shots.push(base);
    }
    g.seq=g.shots.length;
  }

  function cutSupply(foe) {
    const options=livingUnits(foe).filter(d=>d.key!=='euryalus' || isSkillDisabled(foe,d.key,'medVeteran')).map(d=>({
      d,skills:battleSkills(foe,d).filter(k=>!B.SKILLS[k]?.passive && !B.SKILLS[k]?.auto && !isSkillDisabled(foe,d.key,k))
    })).filter(a=>a.skills.length);
    if (!options.length) return;
    const {d,skills}=options[Math.floor(Math.random()*options.length)];
    const skill=skills[Math.floor(Math.random()*skills.length)],state=battleships(foe);
    const key='cut:'+skillCooldownKey(d.key,skill);
    state[key]=(state[key]||0)+1;
    addLog('「切断补给」使'+d.name+'的「'+B.SKILLS[skill].name+'」冷却永久增加 1 回合。','is-system');
  }

  function finishFleetHonors() {
    const g=S.game,shots=g.shots.filter(s=>s.at===g.turnCount);
    for (const side of ['host','guest']) {
      const state=battleships(side);
      if (!state.structureLost && damageShotsAgainst(side,'inazuma').reduce((n,s)=>n+s.dmg,0)>=3) {
        state.structureLost=true;
        repairShipDamage(side,'inazuma',3);
        syncBattleships();
        addLog('电号触发「结构强度不足」，永久失去「设计巅峰」。','is-system');
      }
    }
    for (const side of ['host','guest']) {
      const foe=side==='host'?'guest':'host',state=battleships(side);
      for (const s of shots) {
        if ((s.selfFire?s.owner:s.by)!==side) continue;
        const sk=B.SKILLS[s.skill];
        if (sk?.gun || sk?.air || sk?.torpedo || sk?.depth || sk?.missile)
          delete state['pacific:'+s.attacker];
        if (s.attacker==='desmoines' && s.skill==='desmoinesGun') delete state.fireReady;
      }
      const kills=shots.filter(s=>s.by===side && s.sunk && !s.ghost && !s.refused && !s.selfFire);
      for (const kill of kills) if (kill.attacker==='cossack' && !isSkillDisabled(side,'cossack','cutSupply')) cutSupply(foe);
      if (state.firstKillDone || (!kills.length && !S.subs?.lost?.[foe]?.length)) continue;
      state.firstKillDone=true;
      const live=livingUnits(side);
      if (!live.some(d=>d.key==='ward') || isSkillDisabled(side,'ward','pacificFirst')) continue;
      for (const d of live) {
        state['pacific:'+d.key]=true;
        const sub=subByKey(side,d.key);
        const raid=g.raiders?.[side];
        if (sub) sub.hp=Math.min(d.hp,sub.hp+1);
        else if (raid?.key===d.key && !raid.dying) raid.hp=Math.min(raid.maxHp,raid.hp+1);
        else repairShipDamage(side,d.key,1);
      }
      addLog('沃德号触发「太平洋第一枪」，全队恢复 1 点血量，下次攻击伤害增加 1。','is-system');
    }
  }

  // 先锁定移动前探查到的船，再按移动后的舰体确定登临位置。双方封锁都先于普通技能。
  function startBoarding(side,orders,contact) {
    const state=battleships(side);
    const raid=orders.find(a=>a.attacker==='cossack' && a.skill==='supplyRaid');
    if (!raid || state.supplyRaid || !livingUnits(side).some(d=>d.key==='cossack') ||
        isSkillDisabled(side,'cossack','supplyRaid') || shipStunned(side,'cossack') ||
        S.game.stun?.[side] || isSkillCooling(side,'cossack','supplyRaid')) return;
    const foe=side==='host'?'guest':'host';
    const b=contact || supplyContact(boardOfSide(foe),raid);
    if (b?.raid?.key!=='cossack' || !b.cells?.length || !B.canPlace([],b.raid) ||
        !livingUnits(foe).some(d=>d.key===b.target && d.supplyShip===true)) return;
    state.supplyRaid=true;
    state.boarding=b;
    invalidateScoutReveal(side,'cossack');
    syncBattleships();
    strafeEntry(side,b.raid);
  }

  function settleShipOrders(side,orders,near,sight) {
    const g=S.game, live=livingUnits(side), state=battleships(side);
    const allowed=(key,skill)=>live.some(d=>d.key===key) && !isSkillDisabled(side,key,skill) &&
      !shipStunned(side,key) && !g.stun?.[side] && !isSkillCooling(side,key,skill);
    const sacrifice=orders.find(a=>a.attacker==='taylor' && a.skill==='sacrifice');
    if (sacrifice && allowed('taylor','sacrifice')) reviveAlly(side,sacrifice);
    strafeEntry(side,g.raiders?.[side],sight?.charge);
    strafeEntry(side,g.nightRaid?.[side],sight?.night);
    if (orders.some(a=>a.attacker==='desmoines' && a.skill==='fireFirst') &&
        !state.fireReady && (state.fireUses||0)<2 && allowed('desmoines','fireFirst')) {
      state.fireReady=true;
      state.fireUses=(state.fireUses||0)+1;
      addCooldown(side,'desmoines','fireFirst');
    }
    if (orders.some(a=>a.attacker==='gorizia' && a.skill==='narrowEscape') &&
        !state.returnRound && allowed('gorizia','narrowEscape')) {
      state.returnRound=bigRound()+3;
      invalidateScoutReveal(side,'gorizia');
      const foe=side==='host'?'guest':'host';
      removeScoutSpotted(foe,'gorizia');
      if (g.burns?.[side]) g.burns[side]=g.burns[side].filter(b=>b.ship!=='gorizia');
      if (g.exposed?.[side]) g.exposed[side]=g.exposed[side].filter(x=>x.ship!=='gorizia');
      syncBattleships();
    }
    const aa=orders.find(a=>a.attacker==='takao' && a.skill==='floatingAA');
    if (aa && !state.floatingAA && allowed('takao','floatingAA')) {
      const hull=boardOfSide(side)?.find(s=>s.key==='takao');
      const cells=hull?B.cellsOfShip(hull):aa.cells;
      if (Array.isArray(cells) && cells.length===4 && cells.every(p=>Array.isArray(p)&&B.inBounds(p[0],p[1]))) {
        state.floatingAA=true;
        const loss=damageShotsAgainst(side,'takao').reduce((n,s)=>n+Number(s.dmg),0);
        repairShipDamage(side,'takao',Math.min(2,loss));
        (g.exposed||={host:[],guest:[]})[side].push({ship:'takao',cells});
        syncBattleships();
      }
    }
    if (orders.some(a=>a.attacker==='richelieu' && a.skill==='modernize') &&
        !state.refit && allowed('richelieu','modernize')) state.refit=bigRound();
    if (orders.some(a=>a.attacker==='yamato' && a.skill==='beachShip') &&
        !state.beached && allowed('yamato','beachShip')) {
      state.beached=bigRound();
      invalidateScoutReveal(side,'yamato');
      const foe=side==='host'?'guest':'host';
      if (g.scoutSpotted?.[foe]) g.scoutSpotted[foe]=g.scoutSpotted[foe].filter(x=>x.ship!=='yamato');
      if (g.sanshiki) g.sanshiki[side]=false;
      syncBattleships();
      if (side===mySide()) addLog('大和号已搁浅，仅可使用常规主炮，不再计入胜负。','is-system');
      if (side===mySide()) saveBoard();
    }
    if (!Array.isArray(near) || !near.length || !battleMoveEnabled() || underTruce(side,'princeOfWales') ||
        !live.some(d=>d.key==='princeOfWales') || state.voyage===bigRound()) return;
    const targets=live.filter(d=>d.category!=='submarine' && d.key!=='princeOfWales' && !grounded(side,d.key) && near.includes(d.key));
    if (!targets.length) return;
    state.voyage=bigRound();
    const map=ensureSkillCooldowns()[side];
    for (const key of ['princeOfWales',...targets.map(d=>d.key)]) {
      for (const id of Object.keys(map)) if (id.startsWith(key+':')) {
        map[id]-=ROUND_TICKS;
        if (map[id]<=g.turnCount) delete map[id];
      }
    }
    refreshCooldowns(side);
  }

  function tickBattleships(g) {
    syncBattleships();
    for (const side of ['host','guest']) {
      const state=battleships(side),round=bigRound();
      if (state.opened===round) continue;
      state.opened=round;
      const live=livingUnits(side);
      if (modernizing(side) && live.some(d=>d.key==='richelieu')) repairShipDamage(side,'richelieu',1);
      if (state.returnRound===round) repairShipDamage(side,'gorizia',Infinity);
      if (live.some(d=>d.key==='honolulu') && (state.minorHeals||0)<3 &&
          !isSkillDisabled(side,'honolulu','minorDamage') &&
          damageShotsAgainst(side,'honolulu').filter(s=>s.at===g.turnCount-ROUND_TICKS)
            .reduce((n,s)=>n+Number(s.dmg),0)===1) {
        repairShipDamage(side,'honolulu',1);
        state.minorHeals=(state.minorHeals||0)+1;
      }
      if (!live.some(d=>d.key==='vanguard') || underTruce(side,'vanguard')) continue;
      const fired=g.shots.some(s=>s.attacker==='vanguard' && (s.selfFire?s.owner===side:s.by===side) &&
        s.at===g.turnCount-ROUND_TICKS && s.skill==='vanguardGun');
      if (fired) state.unfired=0;
      else if ((state.unfired||0)<2 && Math.random()<0.5) state.unfired=(state.unfired||0)+1;
    }
  }

  function livingUnits(side) {
    const sunk=sunkShipKeys(side);
    return ((side===mySide()?S.fleet:S.enemyFleet)||[]).filter(d=>!sunk[d.key] && !grounded(side,d.key) &&
      !(d.key==='gorizia' && awayForRepairs(side)) &&
      (d.category!=='submarine' || !subLost(side,d.key)) && S.game.ghost?.[side]?.ship!==d.key);
  }

  function underTruce(side,key) {
    return !!S.game?.disabled?.[side]?.[key]?.includes('@malta');
  }

  function syncTruce() {
    for (const side of ['host','guest']) {
      const map=S.game.disabled?.[side];
      if (!map) continue;
      const live=livingUnits(side);
      if (S.role!=='guest' && live.length && live.every(d=>underTruce(side,d.key))) {
        for (const d of live) {
          map[d.key]=map[d.key].filter(k=>k!=='@malta');
          if (!map[d.key].length) delete map[d.key];
        }
        addLog((side===mySide()?'我方':'敌方')+'仅剩停战舰，技能恢复','is-system');
      }
      for (const ship of boardOfSide(side)||[]) {
        if (underTruce(side,ship.key) || boardingLock(side,ship.key)) ship.silenced=true;
        else delete ship.silenced;
      }
    }
  }

  function resolveMalta(side) {
    const def=B.fleetDef('nelson');
    if (!livingUnits(side).some(d=>d.key===def.key) || !skillLeft(side,def,'malta') ||
        isSkillCooling(side,def.key,'malta') || shipStunned(side,def.key)) return;
    const picks=['host','guest'].map(team=>{
      const pool=livingUnits(team);
      return pool[Math.floor(Math.random()*pool.length)];
    });
    if (!picks.every(Boolean)) return;
    recordScoutUse(S.game,side,'nelson','malta');
    addCooldown(side,'nelson','malta');
    for (const [i,d] of picks.entries()) {
      const team=i?'guest':'host';
      disableDeclaredSkill(S.game,team,{ship:d.key,skill:'@malta'});
      addLog('马耳他停战 · '+(team===mySide()?'我方':'敌方')+d.name+'失去全部技能','is-alert');
    }
  }

  function hiddenNagato(shot) {
    if (!shot?.sunk || shot.ship!=='nagato' || shot.by!==mySide() || S.game.phase==='over') return false;
    const side=otherSide(), g=S.game;
    if (underTruce(side,'nagato') || g.disabled?.[side]?.nagato?.includes('loneBattleship')) return false;
    const death=g.shots.find(s=>s.by===shot.by && s.ship==='nagato' && s.sunk)||shot;
    if (Math.floor(death.at/ROUND_TICKS)+1<B.closingRound(g.battleMode) || g.turnCount-death.at>2*ROUND_TICKS) return false;
    const before=g.shots.slice(0,g.shots.includes(death)?g.shots.indexOf(death):g.shots.length);
    const live=(fleet,team)=>(fleet||[]).filter(d=>!before.some(s=>s.sunk && s.by!==team && s.ship===d.key) &&
      (d.category!=='submarine'||!subLost(team,d.key)));
    const enemy=live(S.enemyFleet,side);
    return !enemy.some(d=>d.category==='battleship' && d.key!=='nagato') &&
      Math.min(enemy.length,live(S.fleet,mySide()).length)<=3;
  }

  function visibleBattleShot(shot) {
    return hiddenNagato(shot)?{...shot,sunk:false,cells:null,hp:null,maxHp:null}:shot;
  }

  // 按实际入账的伤害次数计层。房主不持有客机棋盘，按舰船编号结算。
  function tickShinano(g,side) {
    const ship=livingUnits(side).find(d=>d.key==='shinano');
    if (!ship) return;
    const state=battleships(side);
    if (state.defectTick===g.turnCount) return;
    state.defectTick=g.turnCount;
    if (isSkillDisabled(side,ship.key,'deficientControl')) return;
    const hits=damageShotsAgainst(side,ship.key);
    const gained=hits.filter(s=>s.at===g.turnCount-ROUND_TICKS && s.skill!=='deficientControl').length;
    const layers=(state.defects||0)+gained;
    if (!layers) return;
    state.defects=Math.max(0,layers-2);
    const damage=hits.reduce((n,s)=>n+Number(s.dmg),0)+1;
    const hull=boardOfSide(side)?.find(d=>d.key===ship.key);
    const cells=hull?B.cellsOfShip(hull):[];
    const [r,c]=cells[0]||[hits.at(-1)?.r||0,hits.at(-1)?.c||0];
    const sunk=damage>=ship.hp;
    const shot={by:side==='host'?'guest':'host',at:g.turnCount,r,c,hit:true,contact:true,
      ship:ship.key,shipName:ship.name,damage,hp:Math.max(0,ship.hp-damage),maxHp:ship.hp,
      dmg:1,sunk,cells:sunk?cells:null,skill:'deficientControl',action:'skill',attacker:'',
      attackerName:'不完善损管',primary:true,actionId:'defect-'+side+'-'+g.turnCount};
    g.shots.push(shot);
    g.seq=g.shots.length;
    logShot(shot);
  }

  function roundOpeningEffects(g) {
    syncTruce();
    tickBattleships(g);
    // 不依赖界面重绘或客机回执。烧伤、延迟沉没和损管各结算一次，之后再判胜负。
    checkGuardExpiry();
    checkRaiderGrace();
    for (const side of ['host','guest']) {
      tickShinano(g,side);
      rescueOrleans(g,side);
      const fleet = side === 'host' ? S.fleet : S.enemyFleet;
      const sunk = sunkShipKeys(side);
      for (const def of fleet || []) {
        if (sunk[def.key] || g.ghost?.[side]?.ship === def.key || underTruce(side,def.key)) continue;
        const veteran = def.key === 'enterprise';
        const refused = def.key === 'hornet' && g.refused[side] && !g.refusedHealed[side];
        const repair = def.skills?.includes('repairParty') && !g.scoutUses?.[side+'/'+def.key+'/repairParty'];
        if (!veteran && !refused && !repair) continue;
        if (refused) g.refusedHealed[side] = true;
        if (repairShipDamage(side, def.key, 1) === 0) {
          if (repair) recordScoutUse(g,side,def.key,'repairParty');
          if (side === mySide()) addLog(def.name + (repair ? '·损管小组' : veteran ? '·老兵损管' : '·拒绝沉没') + '：恢复 1 点血量', 'is-system');
        }
      }
    }
  }

  function roundWinners(wins) {
    for (const side of ['host','guest']) {
      if (sideFleetDefeated(side)) wins.add(side === 'host' ? 'guest' : 'host');
    }
    if (!wins.size) return false;
    const g = S.game;
    g.phase = 'over';
    g.winner = wins.size > 1 ? 'draw' : [...wins][0];
    delete g.sim;
    roundPublish();
    showOver();
    return true;
  }

  function finishRound(outgoing,incoming,solo) {
    const p = roundPlan();
    if (!p) return;
    const wins = new Set();
    S.settling = true;
    try {
      for (const by of ['host','guest']) {
        S.game.turn = by;
        for (const item of (by === 'host' ? outgoing : incoming)) {
          if (item.action === 'intel') {
            const card = rogueFindCard(by,item.cardId);
            if (card && isIntelCard(card)) {
              const intel = solo ? rogueScan(S.aiBoard,card,item.r,item.c) : item.intel;
              commitRogueEffect(by,card,'',intel);
            }
            continue;
          }
          if (solo && by === 'host') {
            S.armedSkill = item.attacker;
            S.armedSkillId = item.skill;
            S.skillBranch = item.branch;
            S.torpedoEntryRow = item.entryRow;
            if (item.cardId) playRogueLandAir(rogueFindCard('host',item.cardId),item.r,item.c);
            else soloFire(item.r,item.c,item.action,item.missileChoice);
          } else {
            const result = {...item,by,seq:S.game.seq};
            if (result.shots) result.shots.forEach(s => { s.by = by; });
            if (by === 'host') onResultMessage(result);
            else hostCommitResult(result);
            // 拒绝沉没、幸存等被动可能撤销致命伤，最终按双方已入账的舰队状态判定。
          }
          if (S.game.phase === 'over') {
            wins.add(S.game.winner);
            S.game.phase = 'battle';
            S.game.winner = null;
          }
        }
      }
      for (const a of p.asw||[]) {
        const detected=resolveASW(a.side,a.def,a.r,a.c,a.weapon,a.lock,a.origin);
        if (detected && a.weapon==='dualSonar') resolveJointHunt(a.side,a.def,a.side==='host'?p.attacks.find(o=>o.joint===a.def.key):p.guestJoint);
      }
    } finally { S.settling = false; }
    const g = S.game;
    S.armedSkill = null;
    S.armedSkillId = S.skillBranch = '';
    S.subMoveMode = S.shipMoveMode = S.diveMovePending = S.torpedoMovePending = false;
    S.orders = null;
    // 同步结算时两个客户端的攻击结果可能分批到达，最终以本轮有效侦察和真实击沉为准。
    for (const side of ['host','guest']) {
      const owner=side==='host'?'guest':'host';
      if (!g.fakeSunk?.[side]?.length) continue;
      verifyFakeWrecks(g,owner,{
        zones:(g.scoutZones?.[owner]||[]).filter(z=>z.at===g.turnCount),
        spotted:(g.scoutSpotted?.[owner]||[]).filter(x=>x.until===g.turnCount+SCOUT_ZONE_TURNS),
        shots:g.shots.filter(s=>s.by===owner && s.at===g.turnCount)
      });
    }
    for (const side of ['host','guest']) if (rescueOrleans(g,side) && !sideFleetDefeated(side))
      wins.delete(side==='host'?'guest':'host');
    finishBoarding();
    settleAfterVolley(p,wins,solo);
  }

  // 沉没鱼雷由防守端在自己的棋盘上跑正常鱼雷航迹，不传整张棋盘。
  function deathTorpedoes(side,board) {
    const prior=S.game.shots.filter(s=>s.by===side), shots=[];
    const rand=()=>Math.floor(Math.random()*B.SIZE);
    for (let i=0;i<2;i++) {
      const entry=rand(),aim=[rand(),rand()];
      if (aim[1]===torpedoEntryColumn(side) && aim[0]===entry) aim[0]=(entry+1)%B.SIZE;
      const result=buildTorpedoShots(board,'navigatoriTorpedo','',aim,prior.concat(shots),
        'tarigo',B.fleetDef('tarigo').name,side,entry);
      if (result.shots?.length) shots.push({...result.shots[0],primary:false,by:side});
    }
    return shots;
  }

  function appendDeathTorpedoes(side,shots) {
    if (!Array.isArray(shots)) return;
    for (const raw of shots.slice(0,2)) {
      if (raw?.attacker!=='tarigo'||raw.skill!=='navigatoriTorpedo') continue;
      const shot=cleanShot({...raw,primary:false,by:side,at:S.game.turnCount});
      if (shot) S.game.shots.push(shot);
    }
    S.game.seq=S.game.shots.length;
    addLog('卢卡·塔里戈号触发「沉没鱼雷」，随机发射 2 枚鱼雷。','is-system');
  }

  function settleAfterVolley(p,wins,solo) {
    const g=S.game;
    // 单机房主的反击也可能击沉客方同名舰，再检查一次。联机收到反击包后会重入这里。
    for (const side of (solo?['guest','host','guest']:['guest','host'])) {
      const state=battleships(side);
      const death=g.shots.findLastIndex(s=>s.by!==side && s.ship==='tarigo' && s.sunk);
      if (death<0 || (state.lastSalvo||0)>=death+1) continue;
      state.lastSalvo=death+1;
      if (isSkillDisabled(side,'tarigo','deathTorpedoes')) continue;
      if (side==='host' && !solo) {
        g.sim.stage='revenge';
        g.turn='waiting';
        roundPlan().afterVolley={orders:p,wins};
        roundPublish();
        return;
      }
      appendDeathTorpedoes(side,deathTorpedoes(side,boardOfSide(side==='host'?'guest':'host')));
    }
    S.orders=null;
    for (const side of ['host','guest']) if (rescueOrleans(g,side) && !sideFleetDefeated(side))
      wins.delete(side==='host'?'guest':'host');
    finishFleetHonors();
    const truces=[];
    if (p.attacks.some(a=>a.skill==='malta')) truces.push('host');
    if (p.enemyOrders?.some(a=>a.action==='malta')) truces.push('guest');
    // 两份已提交的停战命令独立生效，不能由先结算的一方封掉另一方。
    for (const team of truces.filter(side=>!isSkillDisabled(side,'nelson','malta'))) resolveMalta(team);
    syncTruce();
    for (const {side,picked} of p.declarations || []) disableDeclaredSkill(g,side,picked);
    for (const {side,key,until} of p.bombardStuns || []) {
      const map = ensureShipStun()[side];
      map[key] = Math.max(map[key] || 0, until);
    }
    if (checkMissouriSurrender()) wins.add(g.winner);
    if (roundWinners(wins)) return;
    for (const side of ['host','guest']) {
      g.turn = side;
      reserveCatapultPlanes(side);
      if (g.fightMary) g.fightMary[side] = g.shots.some(s => s.by !== side && s.hit && s.dmg > 0 && s.ship === 'maryland' && s.at === g.turnCount);
      g.stun[side] = g.shots.some(s => s.by !== side && s.at === g.turnCount && s.skill === 'doolittleRaid' && !s.selfFire);
    }
    registerRoundHits(g);
    updateBoatWater('guest',scanBoatWater('host',S.board));
    updateBoatWater('host',solo ? scanBoatWater('guest',S.aiBoard) : p.sound);
    g.passiveBuoys=(g.passiveBuoys||[]).filter(b=>b.until>g.turnCount+ROUND_TICKS);
    // 旧冷却、持续效果以半回合计时。一次共同结算经过两个半回合。
    g.turnCount = (g.turnCount || 0) + ROUND_TICKS;
    g.turn = 'host';
    g.sim = newRound();
    resetActions();
    S.settling = true;
    try { roundOpeningEffects(g); }
    finally { S.settling = false; }
    if (roundWinners(wins)) return;
    ensureAp(); ensureSp();
    refreshCooldowns('host'); refreshCooldowns('guest');
    refreshBuoys();
    rogueTurnTick();
    roundPublish();
  }

  function reportLocal(msg) {
    if (S.game.sim && S.game.sim.stage !== 'plan') roundPlan()?.reports.push(msg);
    else S.net.publishShot(targetId(),msg);
  }

  function doEndTurn() {
    if (!S.game || S.game.phase !== 'battle' || S.game.turn !== mySide()) return;
    if (S.pending || S.actionPending || gachaActive) return;
    if (S.game.rogue && S.game.rogue.draft && S.game.rogue.draft[mySide()]) {
      toast('请先完成抽卡', true);
      return;
    }
    if (S.game.sim) return lockRound();
    // 结束回合时取消尚未使用的卡牌瞄准（不会消耗卡）
    S.rogueCardArmed = '';
    S.rogueDrawn = null;
    S.rogueDrawnCardId = '';
    // 鱼雷发射后必须先移动潜艇；否则把移动模式带进下一回合，点敌方格子会被当成移动，看起来像卡死。
    if (S.torpedoMovePending) {
      const subNow = selectedSub();
      const canMoveNow = !!(subNow && subNow.canMove &&
        Object.keys(S.mode === 'solo'
          ? subLegalMoves(subBoardFor(subNow.owner), subNow)
          : subMoveCandidates(subNow)).length);
      if (canMoveNow) { toast('鱼雷已发射！请先点击高亮格子移动潜艇（移动力范围内）', true); return; }
      S.torpedoMovePending = false;
      S.subMoveMode = false;
      S.shipMoveMode = false; S.shipMoveKey = '';
    }
    if (stunnedNow()) {
      toast('被杜立特空袭压制，本回合空过', true);
      return;
    }
    if (!S.game.fightMary) S.game.fightMary = { host: false, guest: false };
    if (!S.game.disabled) S.game.disabled = { host: {}, guest: {} };
    if (!S.game.finalDeclarationUsed) S.game.finalDeclarationUsed = { host: false, guest: false };
    S.game.fightMary[mySide()] = false;
    if (S.mode === 'solo' || S.role === 'host') reserveCatapultPlanes(mySide());
    if (S.mode === 'solo') {
      S.game.turn = 'guest';
      S.game.turnCount = (S.game.turnCount || 0) + 1;
      refreshCooldowns('host');
      refreshCooldowns('guest');
      resetActions();
      S.subMoveMode = false;
      S.shipMoveMode = false; S.shipMoveKey = '';
      S.diveMovePending = false;
      S.game.ts = Date.now();
      renderBattle();
      S.aiTimer = setTimeout(soloAiTurn, 720);
      rogueTurnTick();
      return;
    }
    if (S.role === 'host') {
      S.game.turn = 'guest';
      S.game.turnCount = (S.game.turnCount || 0) + 1;
      refreshCooldowns('host');
      refreshCooldowns('guest');
      resetActions();
      S.subMoveMode = false;
      S.shipMoveMode = false; S.shipMoveKey = '';
      S.diveMovePending = false;
      refreshBuoys();
      S.game.ts = Date.now();
      saveHostGame();
      if (S.net) {
        publishBattleState(S.game);
        S.net.setHostState({ lobbyReady: S.lobbyReady, phase: S.game.phase, guestId: S.game.guestId || null, ready: true });
      }
      renderAll();
      rogueTurnTick();
      return;
    }
    S.actionPending = true;
    S.subMoveMode = false;
    S.shipMoveMode = false; S.shipMoveKey = '';
    S.diveMovePending = false;
    S.net.publishShot(targetId(), { seq: S.game.seq, by: 'guest', action: 'end' });
    renderBattle();
  }

  function aiPick(accept) {
    const ok = typeof accept === 'function' ? accept : null;
    const shots = S.game.shots.filter(function (s) { return s.by === 'guest'; });
    const tried = new Set(shots.map(function (s) { return s.r + ',' + s.c; }));
    while (S.aiQueue.length) {
      const p = S.aiQueue.shift();
      if (B.inBounds(p[0], p[1]) && !tried.has(p[0] + ',' + p[1]) &&
        (!ok || ok(p[0], p[1]))) return p;
    }
    const free = [];
    for (let r = 0; r < B.SIZE; r++) {
      for (let c = 0; c < B.SIZE; c++) {
        if (tried.has(r + ',' + c)) continue;
        if (ok && !ok(r, c)) continue;
        free.push([r, c]);
      }
    }
    if (!free.length) return ok ? null : [0, 0];
    return free[Math.floor(Math.random() * free.length)];
  }

  /** AI 潜艇的一次随机移动。和玩家潜艇一样走航路碰撞校验：不会叠在水面舰上。返回是否执行了移动。 */
  function aiTrySubMove(aiSub) {
    if (!aiSub || !aiSub.canMove) return false;
    // 航路上会撞上我方舰船的目的地直接排除（玩家潜艇会停在碰撞前，AI 则换一个不撞的落点）
    const legal = Object.keys(subLegalMoves(S.board, aiSub)).filter(function (k) {
      const q = k.split(',');
      return !subTravelPath(S.board, aiSub, Number(q[0]), Number(q[1]), 'guest').collision;
    });
    if (!legal.length) return false;
    const p = legal[Math.floor(Math.random() * legal.length)].split(',').map(Number);
    const travel = subTravelPath(S.board, aiSub, p[0], p[1], 'guest');
    recordSubTravel(aiSub, travel);
    if (checkDepthCharges('host')) {
      switchAfterSkill('guest', aiSub.key);
      return true;
    }
    aiSub.sonar = subSonarResults(S.board, aiSub);
    if (travel.collision) {
      aiSub.exposed = true;
      addLog('对方潜艇航路撞上我方舰船，被迫停在 ' + B.LETTERS[aiSub.c] + (aiSub.r + 1) + ' 并暴露位置', 'is-alert');
    } else if (subAdjacentToShip(S.board, aiSub, 'guest')) {
      aiSub.exposed = true;
      addLog('反潜警报：对方潜艇在我方海域暴露，但仍可移动', 'is-alert');
    } else {
      addLog('对方潜艇在我方海域移动', 'is-system');
    }
    markAction('guest', 'skill');
    switchAfterSkill('guest', aiSub.key);
    return true;
  }

  async function aiSubSupport(sub,prior) {
    const def = B.fleetDef(sub.key);
    const skills = battleSkills('guest',def).filter(k =>
      (B.SKILLS[k].subTool || k === 'airScoutSub') && !isSkillCooling('guest',def.key,k) &&
      !isSkillDisabled('guest',def.key,k) && skillLeft('guest',def,k) > 0);
    if (!skills.length) return false;
    const skill = skills[Math.floor(Math.random()*skills.length)];
    const [r,c] = subBow(sub);
    if (skill === 'airScoutSub') {
      const target = aiPick();
      if (!target) return false;
      const sortie = prepareScoutFlight(S.board,prior,def,skill,target[0],target[1],'host');
      const patrol = sortie.canReact && await askAirPatrolAsync('host',skill, sortie.targets);
      if (sortie.canReact) await askSanshikiAsync('host',skill, sortie.targets);
      const flight = sortie.resolve(patrol,sortie.canReact && await askTerrier('host',skill,sortie.targets));
      logScoutLoss(flight.lost,false,flight);
      recordScoutUse(S.game,'guest',def.key,skill);
      if (battleMoveEnabled()) {
        storeScoutZones(S.game,'guest',flight.zones,def.key);
        detectScoutZonesSolo();
      } else {
        const shots = casualScoutShots(S.board,flight.zones,prior,def.key,def.name,skill);
        verifyFakeWrecks(S.game,'guest',{shots});
        shots.forEach(s => { s.by = 'guest'; S.game.shots.push(s); });
        S.game.seq = S.game.shots.length;
      }
      markAction('guest','skill');
      addCooldown('guest',def.key,skill);
      switchAfterSkill('guest',def.key);
      return true;
    }
    const targets = [];
    for (let y=r-5;y<=r+5;y++) for (let x=c-5;x<=c+5;x++) {
      if (subTargetOk(sub,skill,y,x)) targets.push([y,x]);
    }
    if (!targets.length) return false;
    const target = targets[Math.floor(Math.random()*targets.length)];
    const data = resolveSubTool(S.board,'guest',skill,...target,sub.key);
    if (!data) return false;
    commitSubTool('guest',skill,data,sub.key);
    return true;
  }

  function continueAiSkills() {
    const g = S.game;
    if (g.phase !== 'battle' || g.turn !== 'guest' || spLimit('guest') !== 2 ||
        spOf('guest') !== 1 || g.actions.guest.followUp) return false;
    g.actions.guest.followUp = true;
    renderBattle();
    S.aiTimer = setTimeout(soloAiTurn, 720);
    return true;
  }

  async function soloAiTurn() {
    S.aiTimer = 0;
    if (S.game?.sim) return;
    if (S.screen !== 'battle' || S.mode !== 'solo') return;
    if (S.game.phase !== 'battle' || S.game.turn !== 'guest' || !S.board) return;
    const prior = S.game.shots.filter(function (s) { return s.by === 'guest'; });
    if (S.game.stun && S.game.stun.guest) {
      skipStunnedTurn();
      return;
    }

    const bait = subList('host').find(s => liveDecoy(s)?.detected);
    if (bait && Math.random() < 0.8) {
      bait.decoy = null;
      addLog('对方攻击了气泡诱饵，假信号消失','is-system');
      markAction('guest','skill');
      switchAfterSkill('guest');
      return;
    }
    const visible = subList('host').find(subVisible);
    if (visible && Math.random() < 0.8) {
      const cells = subShapeCells(visible);
      if (cells.length) {
        const p = cells[Math.floor(Math.random() * cells.length)];
        attackSubmarine('guest', p[0], p[1], '');
        return;
      }
    }
    const used = actedShips('guest');
    const aiSub = subList('guest').find(s => !used[s.key]);
    if (aiSub && aiSub.canMove && Math.random() < 0.30) {
      const subDef = B.fleetDef(aiSub.key);
      const available = subDef?.skills.filter(k => isSubTorpedoSkill(k) && canFireSub('guest',subDef,k)) || [];
      const subSkill = available.includes('torpedo') && (ambushReady(aiSub) || Math.random() < 0.5)
        ? 'torpedo' : available[0];
      if (subSkill) {
        const candidates = [];
        const origin = torpedoOrigin(aiSub);
        const risk = torpedoSelfDestructOf(aiSub.key,subSkill);
        const reach = torpedoRangeOf(aiSub.key,subSkill);
        for (let r = 0; r < B.SIZE; r++) {
          for (let c = 0; c < B.SIZE; c++) {
            const d = torpedoDistance(origin,r,c);
            if (d < (risk ?? 1) || d > reach) continue;
            if (subSkill === 'precise' && !isScoutedCell(prior, r, c, 'guest')) continue;
            candidates.push([r, c]);
          }
        }
        if (candidates.length) {
          const target = candidates[Math.floor(Math.random() * candidates.length)];
          const built = buildSubTorpedoShots(S.board, subSkill, '', target, prior,
            aiSub.key, subDef.name, 'guest');
          if (!built.invalid && built.shots.length) {
            built.shots.forEach(function (s) { s.by = 'guest'; S.game.shots.push(s); });
            B.applySurvival(S.game, built.shots);
            S.game.seq = S.game.shots.length;
            markAction('guest', 'skill');
            addCooldown('guest', aiSub.key, subSkill);
            built.shots.forEach(logShot);
            S.game.ts = Date.now();
            switchAfterSkill('guest', aiSub.key);
            return;
          }
        }
      }
    }
    if (aiSub && Math.random() < 0.3 && await aiSubSupport(aiSub,prior)) return;
    if (aiSub && aiSub.canMove && Math.random() < 0.35 && aiTrySubMove(aiSub)) return;

    const playerShots = S.game.shots.filter(function (s) { return s.by === 'host'; });
    const aiSunk = B.sunkKeys(S.aiBoard || [], playerShots);
    const damage = B.damageByShip(S.aiBoard || [], playerShots);
    for (const d of S.enemyFleet || []) {
      if (d.skills.includes('damageRepair') && damage[d.key] >= 2) useDamageRepair('guest',d.key);
    }
    const aiAlive = (S.enemyFleet || []).filter(function (d) { return !aiSunk.has(d.key) && !used[d.key]; });
    for (const d of aiAlive) {
      const support = d.key === 'formidable' && damage[d.key] >= 4 ? 'fullRepair' :
        (d.key === 'illustrious' && damage[d.key] >= 2 ? 'unsinkable' : '');
      if (!support || !registerCarrierSupport('guest', d.key, support)) continue;
      markAction('guest', 'skill');
      addLog('敌方' + d.name + '发动' + B.SKILLS[support].name, 'is-system');
      switchAfterSkill('guest', d.key);
      return;
    }

    // AI 选择一艘仍有深弹可用的驱逐舰。
    const aiDepthShip = (S.aiBoard || []).find(function (s) {
      const d = B.fleetDef(s.key);
      const weapon=depthWeapon(d);
      return weapon && !used[s.key] && !s.ghost && !aiSunk.has(s.key) &&
        !shipStunned('guest',s.key) && !isSkillCooling('guest',s.key,weapon) && skillLeft('guest',d,weapon)>0;
    });
    if (aiDepthShip && !shipStunned('guest', aiDepthShip.key) && S.subs.host && Math.random() < 0.35) {
      const gDef = B.fleetDef(aiDepthShip.key);
      const weapon=depthWeapon(gDef), radius=depthRange(gDef);
      if (gDef && skillLeft('guest', gDef, weapon) > 0) {
        const cells = [];
        for (let r = aiDepthShip.r - radius; r <= aiDepthShip.r + radius; r++) {
          for (let c = aiDepthShip.c - radius; c <= aiDepthShip.c + radius; c++) {
            if (!B.inBounds(r, c)) continue;
            if (Math.abs(r - aiDepthShip.r) + Math.abs(c - aiDepthShip.c) > radius) continue;
            cells.push([r, c]);
          }
        }
        if (cells.length) {
          let target = cells[Math.floor(Math.random() * cells.length)];
          const approx = subList('host').find(s => subApproximate(s) && s.sonar?.length);
          if (approx) {
            const s = approx.sonar[Math.floor(Math.random() * approx.sonar.length)];
            if (Math.abs(s.r - aiDepthShip.r) + Math.abs(s.c - aiDepthShip.c) <= radius) target = [s.r, s.c];
          }
          S.game.shots.push({
            by: 'guest', r: target[0], c: target[1], hit: false, contact: false,
            skill: weapon, action: 'skill', attacker: aiDepthShip.key,
            attackerName: gDef.name, primary: true, depth: true,
          });
          S.game.seq = S.game.shots.length;
          markAction('guest', 'skill');
          addLog('对方'+gDef.name+'在 '+B.coord(...target)+' 使用'+B.SKILLS[weapon].name,'is-alert');
          resolveDepthWeapon('guest',gDef,...target);
          switchAfterSkill('guest');
          return;
        }
      }
    }

    if (!aiAlive.length) { switchAfterSkill('guest'); return; }

    // 电脑只使用舰船技能；没有可用技能就结束回合
    const discovered = [];
    prior.forEach(function (s) {
      if (s.contact || s.hit) discovered.push([s.r, s.c]);
      if (Array.isArray(s.cells)) s.cells.forEach(function (p) { discovered.push([p[0], p[1]]); });
    });
    const isBombSkill = isBombSkillKey;
    // 两种机队独立冷却，光辉级优先轰炸，轰炸冷却时改用鱼雷机。
    const usable = aiAlive.map(function (d) {
      if (B.SKILLS[d.skill]?.missile) return aiMissileWeapon(d);
      if (d.category === 'submarine') {
        const skill = d.skills.find(k => k === 'deckGun' || k === 'subBomb');
        return {...d,skill};
      }
      if (d.key === 'illustrious' && skillLeft('guest', d, 'taranto') > 0 &&
          !isSkillDisabled('guest', d.key, 'taranto')) return Object.assign({}, d, { skill: 'taranto' });
      if (d.classKey === 'illustrious' && discovered.length &&
          (isSkillCooling('guest', d.key, d.skill) || isSkillDisabled('guest', d.key, d.skill))) {
        return Object.assign({}, d, { skill: 'illustriousTorpedoBomber' });
      }
      if (!canBlindTorpedo(d,'arkroyalTorpedoBomber') ||
          isSkillCooling('guest', d.key, 'arkroyalTorpedoBomber') ||
          isSkillDisabled('guest', d.key, 'arkroyalTorpedoBomber')) return d;
      return Object.assign({}, d, { skill: 'arkroyalTorpedoBomber' });
    }).filter(function (d) {
      if (d.category === 'submarine') {
        const sub = subByKey('guest',d.key);
        if (!sub || !d.skill || !aiUnitTargets(d,discovered).some(p => d.skill === 'subBomb' || subTargetOk(sub,d.skill,...p))) return false;
      }
      return !shipStunned('guest', d.key) &&
        !isSkillCooling('guest', d.key, d.skill) && skillLeft('guest', d, d.skill) > 0 &&
        !isSkillDisabled('guest', d.key, d.skill) &&
        (d.skill === 'taranto' || canBlindTorpedo(d,d.skill) || !isBombSkill(d.skill) || aiUnitTargets(d,discovered).length > 0);
    });
    let acted = false;
    let skillResult = null;
    if (usable.length) {
      const ship = usable[Math.floor(Math.random() * usable.length)];
      const known=aiUnitTargets(ship,discovered);
      let pick = isBombSkill(ship.skill) && known.length
        ? known[Math.floor(Math.random() * known.length)]
        : (guardTauntPoint('host') || aiPick());
      // 舰炮射程：电脑也只能打射程内的列，越界就换一个射程内的格子
      const env=missileEnvelope('guest',ship.key,ship.skill);
      if (env && (!pick || !env.allows(...pick))) {
        pick=discovered.find(p=>env.allows(...p)) || aiPick(env.allows);
      } else if (ship.skill === 'deckGun') {
        pick = known.find(p => subTargetOk(subByKey('guest',ship.key),ship.skill,...p));
      } else if ((B.SKILLS[ship.skill] || {}).gun) {
        const aiRange = gunRangeOf(ship.key, ship.skill, gunForwardDeployed('guest', ship.key),'guest');
        if (!gunDepthOk('guest', pick[1], aiRange)) {
          const alt = aiPick(function (rr, cc) { return gunDepthOk('guest', cc, aiRange); });
          if (alt) pick = alt;
        }
      }
      if (!pick) { switchAfterSkill('guest'); return; }
      const targets = strikeTargets(ship.skill, pick);
      const patrol = false;
      const terrier=targets && await askTerrier('host',ship.skill,targets);
      await askSanshikiAsync('host', ship.skill, targets);
      B.setAttackContext(ship.key);
      if (isBombSkillKey(ship.skill) || B.SKILLS[ship.skill]?.gun || B.SKILLS[ship.skill]?.missile) {
        let volley;
        do {
          volley = B.SKILLS[ship.skill]?.missile
            ? missileVolley(S.board,pick,prior,ship.key,ship.name,ship.skill,'host')
            : await defendVolley(S.board, pick, prior, ship.key, ship.name, ship.skill, 'host', patrol, gunForwardDeployed('guest', ship.key),
              false,null,null,null,terrier);
          commitTerrier('host',terrier);
          if (!volley.length) break;
          volley.forEach(function (s) {
            s.by = 'guest';
            Object.assign(s, applyDiveToResult(s, S.board, 'host', s.r, s.c));
            Object.assign(s, applyGuardToResult(s, 'host', s.r, s.c));
            if (s.guardDamage) addGuardDamage('host', s.guardDamage);
            S.game.shots.push(s);
          });
          B.applySurvival(S.game, volley);
          prior.push(...volley);
          S.game.seq = S.game.shots.length;
          finishSortie(S.game, 'guest', volley);
          volley.forEach(logShot);
          if (ship.skill !== 'taranto' || volley.some(s => s.allSunk) || !B.tarantoReady(S.game, 'guest')) break;
          pick = guardTauntPoint('host') || aiPick();
        } while (pick);
        markAction('guest', 'skill');
        addGunCooldown('guest', ship.key, ship.skill, volley);
        if (ship.category === 'submarine') subAttack(subByKey('guest',ship.key),ship.skill,volley);
        if (sideFleetDefeated('host')) {
          S.game.phase = 'over';
          S.game.winner = 'guest';
          renderBattle();
          showOver();
        } else switchAfterSkill('guest', ship.key);
        return;
      }
      {
        // 瑞鹤号·幸运之舰（玩家方）：AI 的下一次点杀伤同样被挪到空海域。
        const aiSk = B.SKILLS[ship.skill] || {};
        const aiPoint = !!aiSk.gun || (!!aiSk.air && ship.skill !== 'essexTorpedoBomber');
        const aiLucky = aiPoint ? (Number(S.game.luckyShip && S.game.luckyShip.host) || 0) : 0;
        if (aiLucky > 0) {
          S.game.luckyShip.host = aiLucky - 1;
          let lr = pick[0];
          let lc2 = pick[1];
          const aiRadius = Math.max(1, Math.floor(Number((B.SKILLS[ship.skill] || {}).spread) || 0));
          const aiEmpties = [];
          for (let dr = -aiRadius; dr <= aiRadius; dr++) {
            for (let dc = -aiRadius; dc <= aiRadius; dc++) {
              if (dr === 0 && dc === 0) continue;
              const rr = pick[0] + dr;
              const cc2 = pick[1] + dc;
              if (!B.inBounds(rr, cc2)) continue;
              if (B.shipAt(S.board, rr, cc2) >= 0) continue;
              aiEmpties.push([rr, cc2]);
            }
          }
          if (aiEmpties.length) {
            const aiPick = aiEmpties[Math.floor(Math.random() * aiEmpties.length)];
            lr = aiPick[0];
            lc2 = aiPick[1];
          }
          pick[0] = lr;
          pick[1] = lc2;
          skillResult = { hit: false, contact: false, sunk: false, ship: '', shipName: '', cells: null, allSunk: false, damage: 0, hp: 0, maxHp: 0, dmg: 0, skill: ship.skill, scan: null, radar: null };
        } else {
          skillResult = resolveRaiderShot('host', pick[0], pick[1], ship.skill, ship.key);
        }
        if (!skillResult) {
          skillResult = applyGrayGhost(
            B.resolveShot(S.board, pick[0], pick[1], prior, ship.skill, ship.damage || 1, B.pearlHarborModifier(S.game, 'guest', ship.skill)),
            S.board, 'host');
          skillResult = applyDiveToResult(skillResult, S.board, 'host', pick[0], pick[1]);
          skillResult = applyGuardToResult(skillResult, 'host', pick[0], pick[1]);
        }
      }
      const shot = {
        by: 'guest', r: pick[0], c: pick[1], hit: skillResult.hit, contact: !!skillResult.contact,
        intercepted: !!skillResult.intercepted, interceptBy: skillResult.interceptBy || '',
        guardBlocked: !!skillResult.guardBlocked,
        sunk: skillResult.sunk, ship: skillResult.ship, shipName: skillResult.shipName,
        cells: skillResult.cells, allSunk: skillResult.allSunk,
        damage: skillResult.damage, hp: skillResult.hp, maxHp: skillResult.maxHp,
        skill: skillResult.skill, dmg: skillResult.dmg, scan: skillResult.scan, radar: skillResult.radar,
        action: 'skill', attacker: ship.key, attackerName: ship.name, base: ship.damage || 1,
      };
      applyCarrierDefenses([shot], S.board, prior, 'host');
      S.game.shots.push(shot);
      B.applySurvival(S.game, [shot]);
      S.game.seq = S.game.shots.length;
      markAction('guest', 'skill');
      addCooldown('guest', ship.key, ship.skill);
      markShipActed('guest', ship.key);
      if (skillResult.guardDamage) addGuardDamage('host', skillResult.guardDamage);
      logShot(shot);
      acted = true;
      if (sideFleetDefeated('host')) {
        S.game.phase = 'over';
        S.game.winner = 'guest';
      }
    }

    S.game.ts = Date.now();
    refreshCooldowns('host');
    refreshCooldowns('guest');
    S.lastShot = S.game.shots[S.game.shots.length - 1];
    if (acted && continueAiSkills()) return;
    if (S.game.phase !== 'over' && (actionsDone('guest') || !acted)) {
      reserveCatapultPlanes('guest');
      S.game.turn = 'host';
      S.game.turnCount = (S.game.turnCount || 0) + 1;
      resetActions();
    }
    S.loggedSeq = S.game.shots.length;
    renderBattle();
    if (S.game.phase === 'over') showOver();
    rogueTurnTick();
  }

  /* ---------------- 对局数据 ---------------- */

  function cleanShot(s) {
    if (!s || !B.inBounds(Number(s.r), Number(s.c))) return null;
    const cells = [];
    if ((s.sunk || s.scout) && Array.isArray(s.cells)) {
      s.cells.forEach(function (p) {
        const r = Number(p && p[0]);
        const c = Number(p && p[1]);
        if (B.inBounds(r, c)) cells.push([r, c]);
      });
    }
    const radar = (s.radar && Number.isFinite(Number(s.radar.row)) && Number.isFinite(Number(s.radar.col)))
      ? { row: Number(s.radar.row), col: Number(s.radar.col) }
      : null;
    return {
      by: s.by === 'guest' ? 'guest' : 'host',
      r: Number(s.r), c: Number(s.c),
      // 这条记录产生时的 turnCount：用于“格子标记保留 4 个回合”的过期判断
      at: Number.isFinite(Number(s.at)) ? Number(s.at) : null,
      hit: !!s.hit, sunk: !!s.sunk,
      bonusUsed: !!s.bonusUsed, escorted: !!s.escorted, escortEnded: !!s.escortEnded, shieldUsed: !!s.shieldUsed,
      survived: !!s.survived, refused: !!s.refused, ghost: !!s.ghost, fightMary: !!s.fightMary,
      behead: !!s.behead, evaded: !!s.evaded,
      friendlyFire: !!s.friendlyFire,
      selfFire: !!s.selfFire,
      dud: !!s.dud, gunMiss: !!s.gunMiss, missileLost: !!s.missileLost, obscured: !!s.obscured,
      selfDestruct: !!s.selfDestruct, armorBlocked: !!s.armorBlocked,
      torpedoBomber: !!s.torpedoBomber,
      release: s.release && B.inBounds(s.release.r,s.release.c) ? {r:s.release.r,c:s.release.c} : null,
      privateSelf: !!s.privateSelf,
      owner: s.owner === 'guest' ? 'guest' : 'host',
      ship: typeof s.ship === 'string' ? s.ship : '',
      shipName: typeof s.shipName === 'string' ? s.shipName : '',
      cells: cells.length ? cells : null,
      allSunk: !!s.allSunk,
      damage: Number.isFinite(Number(s.damage)) ? Number(s.damage) : 0,
      hp: Number.isFinite(Number(s.hp)) ? Number(s.hp) : 0,
      maxHp: Number.isFinite(Number(s.maxHp)) ? Number(s.maxHp) : 0,
      skill: typeof s.skill === 'string' && (B.SKILLS[s.skill] || s.skill === 'burn') ? s.skill : '',
      aswResult:typeof s.aswResult==='string'?s.aswResult.slice(0,80):undefined,
      dmg: s.dmg == null ? null : (Number.isFinite(Number(s.dmg)) ? Number(s.dmg) : null),
      scan: s.scan == null ? null : (Number.isFinite(Number(s.scan)) ? Number(s.scan) : null),
      radar: radar,
      attacker: typeof s.attacker === 'string' ? s.attacker : '',
      attackerName: typeof s.attackerName === 'string' ? s.attackerName : '',
      base: Number.isFinite(Number(s.base)) ? Number(s.base) : 1,
      action: s.action === 'recon' ? 'recon' : 'skill',
      contact: !!s.contact,
      primary: s.primary !== false,
      torpedo: !!s.torpedo,
      exploded: !!s.exploded,
      intercepted: !!s.intercepted,
      fighter: typeof s.fighter==='string' && B.fighterWing(s.fighter) ? s.fighter : undefined,
      airBattle: Array.isArray(s.airBattle?.losses) ? {
        escorts:Math.min(12,Math.max(0,Number(s.airBattle.escorts)||0)),
        attempts:Array.isArray(s.airBattle.attempts)?s.airBattle.attempts.slice(0,24).map(k=>typeof k==='string' && B.fighterWing(k)?k:null):[],
        encounters:Array.isArray(s.airBattle.encounters)?s.airBattle.encounters.slice(0,12)
          .filter(x=>typeof x?.key==='string' && B.fighterWing(x.key))
          .map(x=>({key:x.key,down:!!x.down,pick:Number.isInteger(x.pick)?x.pick:-1})):[],
        losses:s.airBattle.losses.filter(k=>typeof k==='string' && B.fighterWing(k)).slice(0,12)
      } : undefined,
      interceptBy: isFighterInterception(s.interceptBy) || B.SKILLS[s.interceptBy]?.aircraftInterceptRate > 0 || B.SKILLS[s.interceptBy]?.missileInterceptRate > 0 ||
        ['vt','aaNet','sanshiki','cabotPatrol','closeAA','denseAA','escortCommand','assignedEscort','terrier','tartar','dualMainAA','alertWatch'].includes(s.interceptBy) ? s.interceptBy : '',
      selfExpose: !!s.selfExpose,
      guardBlocked: !!s.guardBlocked,
      parallelCover: !!s.parallelCover,
      scout: !!s.scout,
      scoutCenters: Array.isArray(s.scoutCenters) ? s.scoutCenters.slice(0, 3).filter(p =>
        Array.isArray(p) && B.inBounds(p[0], p[1])) : undefined,
      actionId: typeof s.actionId === 'string' ? s.actionId : '',
      surprise: !!s.surprise, savedPlane: !!s.savedPlane,
      path: Array.isArray(s.path) ? s.path.filter(function (p) {
        return Array.isArray(p) && B.inBounds(Number(p[0]), Number(p[1]));
      }).map(function (p) { return [Number(p[0]), Number(p[1])]; }) : null,
    };
  }

  function cleanDisabled(obj) {
    const out = {};
    if (!obj || typeof obj !== 'object') return out;
    Object.keys(obj).forEach(function (shipKey) {
      if (!Array.isArray(obj[shipKey])) return;
      const list = obj[shipKey].filter(function (k) { return typeof k === 'string' && k; });
      if (list.length) out[shipKey] = Array.from(new Set(list));
    });
    return out;
  }

  function cleanGhost(g) {
    if (!g || typeof g.ship !== 'string' || !g.ship) return null;
    return {
      ship: g.ship,
      readyAt: Math.max(0, Number(g.readyAt) || 0),
      used: !!g.used,
    };
  }

  function cleanBuoys(list) {
    return (Array.isArray(list) ? list : []).filter(function (b) {
      return b && B.inBounds(Number(b.r), Number(b.c));
    }).map(function (b) {
      return { r: Number(b.r), c: Number(b.c), until: Math.max(0, Number(b.until) || 0), detected: !!b.detected, temporary: !!b.temporary };
    });
  }

  function cleanRaider(r) {
    if (!r || typeof r.key !== 'string') return null;
    const rr = Number(r.r);
    const cc = Number(r.c);
    if (!B.inBounds(rr, cc)) return null;
    return {
      key: r.key, r: rr, c: cc, dir: ['v','h','u','l'].includes(r.dir) ? r.dir : 'h',
      lastMovedAt: Number.isInteger(r.lastMovedAt) ? r.lastMovedAt : null,
      dying: !!r.dying, expired: !!r.expired, until: Math.max(0, Number(r.until) || 0),
      hp: r.dying || r.expired ? 0 : Math.max(1, Number(r.hp) || 1),
      maxHp: Math.max(1, Number(r.maxHp) || Number(r.hp) || 1),
    };
  }

  function cleanSubPoint(p) {
    if (!p || !B.inBounds(p.r,p.c) || !Number.isFinite(p.until)) return null;
    return {r:p.r,c:p.c,until:p.until,detected:!!p.detected,contact:!!p.contact};
  }

  function cleanSub(s) {
    if (!s || typeof s.key !== 'string' || !B.inBounds(Number(s.r), Number(s.c))) return;
    const def = B.fleetDef(s.key);
    // 仅采纳潜艇型号的贴图和长度。
    const subDef = def && def.category === 'submarine' ? def : null;
    const subArt = subDef?.art || 'submarine';
    const heard = cleanSubPoint(s.listeningFix);
    return {
      key: s.key,
      name: typeof s.name === 'string' ? s.name : '',
      className: typeof s.className === 'string' ? s.className : '',
      art: subArt,
      len: subDef ? Math.max(1, Number(subDef.len) || 2) : Math.max(1, Math.min(2, Number(s.len) || 2)),
      width: subDef ? Math.max(1, Number(subDef.width) || 1) : 1,
      hp: Math.max(1,Math.min(subDef?.hp||1,Number(s.hp)||1)),
      ...(subDef?.batteryPack?{
        battery:Math.max(0,Math.min(subDef.batteryPack.capacity,Number.isInteger(s.battery)?s.battery:subDef.batteryPack.capacity)),
        chargeAt:Number.isInteger(s.chargeAt)?s.chargeAt:null}:{}),
      travelAt:Number.isInteger(s.travelAt)?s.travelAt:null, speed:Number(s.speed)||0,
      missileAt:Number.isInteger(s.missileAt)?s.missileAt:null,
      reactorAt:Number.isInteger(s.reactorAt)?s.reactorAt:null,
      fireAt:Number.isInteger(s.fireAt)?s.fireAt:null, fixAt:Number.isInteger(s.fixAt)?s.fixAt:null,
      lastFix:s.lastFix, lostFix:s.lostFix, pingUntil:Number(s.pingUntil)||0,
      pingIntel:Array.isArray(s.pingIntel)?s.pingIntel.map(cleanSubPoint).filter(Boolean):[],
      sound:Array.isArray(s.sound)?s.sound.filter(p=>p && B.inBounds(p.r,p.c) && [1,2,3].includes(p.radius)):[],
      owner: s.owner === 'guest' ? 'guest' : 'host',
      boardSide: s.boardSide === 'guest' ? 'guest' : 'host',
      r: Number(s.r), c: Number(s.c), dir: ['v','l','u'].includes(s.dir) ? s.dir : 'h',
      exposed: !!s.exposed,
      canMove: !!s.canMove,
      moved: !!s.moved,
      listeningFix: heard && {...heard,
        dir:['v','l','u'].includes(s.listeningFix.dir) ? s.listeningFix.dir : 'h'},
      approx: !!s.approx, launchUntil: Number(s.launchUntil)||0,
      bearings: Array.isArray(s.bearings) ? s.bearings.filter(p => /^[上下][左右]?$|^[左右]$/.test(p?.direction))
        .map(p => ({direction:p.direction, until:Number(p.until)||0})) : [],
      movedAt: Number(s.movedAt)||0, noisyAt: Number(s.noisyAt)||0,
      attackAt: Number(s.attackAt)||0, sprintAt: Number(s.sprintAt)||0,
      hunterUntil: Number(s.hunterUntil)||0,trackSource:s.trackSource||null,
      gannetUntil: Number(s.gannetUntil)||0, surfaceUntil: Number(s.surfaceUntil)||0, bombAt: Number(s.bombAt)||0,
      toolUses: Object.fromEntries(['subMine','bubbleDecoy','strategicRecon','strategicStrike'].map(k=>[k,Number(s.toolUses?.[k])||0])),
      decoy: cleanSubPoint(s.decoy), scope: cleanSubPoint(s.scope),
      intel: Array.isArray(s.intel) ? s.intel.map(cleanSubPoint).filter(Boolean) : [],
      signals: Array.isArray(s.signals) ? s.signals.filter(p => p && p.contact && B.inBounds(p.r,p.c))
        .map(p => ({r:p.r,c:p.c,contact:true,carrier:!!p.carrier})) : [],
      sonar: Array.isArray(s.sonar) ? s.sonar.filter(function (x) {
        return x && B.inBounds(Number(x.r), Number(x.c));
      }).map(function (x) {
        return { r: Number(x.r), c: Number(x.c), contact: !!x.contact, carrier: !!x.carrier, at: Number(x.at)||0 };
      }) : [],
    };
  }

  function cleanSubs(subs) {
    const out = {host:null, guest:null};
    for (const side of ['host','guest']) {
      const lost = Array.isArray(subs?.lost?.[side]) ? subs.lost[side].filter(k => typeof k === 'string') : [];
      if (lost.length) (out.lost ||= {})[side] = [...new Set(lost)];
      const wrecks = new Map();
      for (const raw of Array.isArray(subs?.wrecks?.[side]) ? subs.wrecks[side] : []) {
        const sub = cleanSub(raw);
        if (sub && lost.includes(sub.key) && B.fleetDef(sub.key)?.category === 'submarine' &&
            subShapeCells(sub).every(([r,c]) => B.inBounds(r,c))) wrecks.set(sub.key,subWreck(sub));
      }
      if (wrecks.size) (out.wrecks ||= {})[side] = [...wrecks.values()];
      const boats = new Map();
      for (const raw of subList(side,subs || {})) {
        const sub = cleanSub(raw);
        if (sub && !lost.includes(sub.key)) boats.set(sub.key,sub);
      }
      setSubList(out,side,[...boats.values()]);
    }
    return out;
  }

  function cleanFakeSunk(list) {
    const out = [];
    (Array.isArray(list) ? list : []).forEach(function (x) {
      if (!x || typeof x.ship !== 'string') return;
      if (out.some(function (y) { return y.ship === x.ship; })) return;
      const cells = Array.isArray(x.cells) ? x.cells.filter(function (p) {
        return Array.isArray(p) && B.inBounds(Number(p[0]), Number(p[1]));
      }).map(function (p) { return [Number(p[0]), Number(p[1])]; }) : [];
      out.push({ ship: x.ship, cells: cells });
    });
    return out;
  }

  function cleanShipStun(obj) {
    const out = {};
    Object.keys(obj || {}).forEach(function (k) {
      const v = Number(obj[k]);
      if (typeof k === 'string' && Number.isFinite(v) && v > 0) out[k] = v;
    });
    return out;
  }

  function cleanBurnList(list) {
    const out = [];
    (Array.isArray(list) ? list : []).forEach(function (b) {
      if (!b || typeof b.ship !== 'string') return;
      const until = Number(b.until);
      if (!Number.isFinite(until) || until <= 0) return;
      out.push({ ship: b.ship, until: until, tickedAt: Number(b.tickedAt) || 0 });
    });
    return out;
  }

  function normalizeGame(g) {
    // 重连时快照可能先于房主信息到达。按快照尺寸校验坐标，未接受的快照不能改变当前棋盘。
    const era = battleEra(g?.battleEra);
    if (B.SIZE === B.boardSize(era)) return normalizeGameFields(g);
    B.setBoardEra(era);
    try { return normalizeGameFields(g); }
    finally { B.setBoardEra(S.battleEra); }
  }

  function normalizeGameFields(g) {
    const shots = [];
    if (g && Array.isArray(g.shots)) {
      g.shots.forEach(function (s) {
        const shot = cleanShot(s);
        if (shot) shots.push(shot);
      });
    }
    return {
      phase: g && (g.phase === 'battle' || g.phase === 'over') ? g.phase : 'lobby',
    drafting: !!(g && g.drafting),
      epoch: Math.max(1, Number(g && g.epoch) || 1),
      turn: g && g.turn === 'guest' ? 'guest' : 'host',
      sim: g?.sim && ['plan','move','fire','revenge'].includes(g.sim.stage) ? {...g.sim} : undefined,
      seq: shots.length,
      shots: shots,
      winner: g && (g.winner === 'host' || g.winner === 'guest' || g.winner === 'draw') ? g.winner : null,
      surrender: !!g?.surrender,
      conceded: g?.phase === 'over' && ['host','guest'].includes(g.conceded) ? g.conceded : null,
      hostReady: !!(g && g.hostReady),
      guestReady: !!(g && g.guestReady),
      hostId: g && typeof g.hostId === 'string' ? g.hostId : '',
      guestId: g && typeof g.guestId === 'string' ? g.guestId : '',
      ts: Math.max(0, Number(g && g.ts) || 0),
      actions: cleanActions(g && g.actions),
      cooldowns: cleanCooldowns(g && g.cooldowns),
      skillCooldowns: cleanSkillCooldowns(g && g.skillCooldowns),
      dive: cleanDive(g && g.dive),
      diveUses: cleanDiveUses(g && g.diveUses),
      guard: cleanGuard(g && g.guard),
      guardUses: cleanDiveUses(g && g.guardUses),
      exposed: cleanExposed(g && g.exposed),
      radarWarning: {
        host: cleanRadarWarning(g && g.radarWarning && g.radarWarning.host),
        guest: cleanRadarWarning(g && g.radarWarning && g.radarWarning.guest),
      },
      depthCharges: cleanDepthCharges(g && g.depthCharges),
      subMines: cleanDepthCharges(g && g.subMines),
      stun: { host: !!(g && g.stun && g.stun.host), guest: !!(g && g.stun && g.stun.guest) },
      refused: { host: !!(g && g.refused && g.refused.host), guest: !!(g && g.refused && g.refused.guest) },
      refusedHealed: { host: !!(g && g.refusedHealed && g.refusedHealed.host), guest: !!(g && g.refusedHealed && g.refusedHealed.guest) },
      subs: cleanSubs(g && g.subs),
      subSunk: {
        host: !!(g && g.subSunk && g.subSunk.host),
        guest: !!(g && g.subSunk && g.subSunk.guest),
      },
      cabotPatrol: {
        host: Math.max(0, Number(g && g.cabotPatrol && g.cabotPatrol.host) || 0),
        guest: Math.max(0, Number(g && g.cabotPatrol && g.cabotPatrol.guest) || 0),
      },
      raiders: {
        host: cleanRaider(g && g.raiders && g.raiders.host),
        guest: cleanRaider(g && g.raiders && g.raiders.guest),
      },
      // 哥伦比亚号负伤冲锋后的突入状态：客人触发、房主记录，必须随快照同步。
      columbiaActive: {
        host: !!(g && g.columbiaActive && g.columbiaActive.host),
        guest: !!(g && g.columbiaActive && g.columbiaActive.guest),
      },
      buoys: {
        host: cleanBuoys(g && g.buoys && g.buoys.host),
        guest: cleanBuoys(g && g.buoys && g.buoys.guest),
      },
      staleRecon: {
        host: Array.isArray(g && g.staleRecon && g.staleRecon.host) ? g.staleRecon.host : [],
        guest: Array.isArray(g && g.staleRecon && g.staleRecon.guest) ? g.staleRecon.guest : [],
      },
      airPatrolUses: {
        host: Math.max(0, Number(g && g.airPatrolUses && g.airPatrolUses.host) || 0),
        guest: Math.max(0, Number(g && g.airPatrolUses && g.airPatrolUses.guest) || 0),
      },
      ghost: {
        host: cleanGhost(g && g.ghost && g.ghost.host),
        guest: cleanGhost(g && g.ghost && g.ghost.guest),
      },
      ghostUsed: {
        host: !!(g && g.ghostUsed && g.ghostUsed.host),
        guest: !!(g && g.ghostUsed && g.ghostUsed.guest),
      },
      fightMary: {
        host: !!(g && g.fightMary && g.fightMary.host),
        guest: !!(g && g.fightMary && g.fightMary.guest),
      },
      fakeSunk: {
        host: cleanFakeSunk(g && g.fakeSunk && g.fakeSunk.host),
        guest: cleanFakeSunk(g && g.fakeSunk && g.fakeSunk.guest),
      },
      shipStun: {
        host: cleanShipStun(g && g.shipStun && g.shipStun.host),
        guest: cleanShipStun(g && g.shipStun && g.shipStun.guest),
      },
      refits: Object.assign({}, g && g.refits),
      smokeCleared: Object.assign({},g?.smokeCleared),
      strategicIntel:{...g?.strategicIntel}, briefingAt:{...g?.briefingAt},
      scoutUses: Object.assign({}, g && g.scoutUses),
      nightRaid:{...g?.nightRaid}, nightReturn:{...g?.nightReturn},
      battleships:copyBattleships(g),
      scoutBonus: {
        host: cleanShipStun(g && g.scoutBonus && g.scoutBonus.host),
        guest: cleanShipStun(g && g.scoutBonus && g.scoutBonus.guest),
      },
      attackBonus: {
        host: cleanShipStun(g && g.attackBonus && g.attackBonus.host),
        guest: cleanShipStun(g && g.attackBonus && g.attackBonus.guest),
      },
      sinkPassives: {
        host: cleanShipStun(g && g.sinkPassives && g.sinkPassives.host),
        guest: cleanShipStun(g && g.sinkPassives && g.sinkPassives.guest),
      },
      shipActed: {
        host: cleanShipStun(g && g.shipActed && g.shipActed.host),
        guest: cleanShipStun(g && g.shipActed && g.shipActed.guest),
      },
      ap: {
        host: Math.max(0, Math.min(6, Number.isFinite(Number(g && g.ap && g.ap.host)) ? Number(g.ap.host) : 6)),
        guest: Math.max(0, Math.min(6, Number.isFinite(Number(g && g.ap && g.ap.guest)) ? Number(g.ap.guest) : 6)),
      },
      apGrant: {
        host: Math.max(0, Number(g && g.apGrant && g.apGrant.host) || 0),
        guest: Math.max(0, Number(g && g.apGrant && g.apGrant.guest) || 0),
      },
      sp: {
        host: Math.max(0, Math.min(2, Number.isFinite(Number(g && g.sp && g.sp.host)) ? Number(g.sp.host) : 1)),
        guest: Math.max(0, Math.min(2, Number.isFinite(Number(g && g.sp && g.sp.guest)) ? Number(g.sp.guest) : 1)),
      },
      spGrant: {
        host: Math.max(0, Number(g && g.spGrant && g.spGrant.host) || 0),
        guest: Math.max(0, Number(g && g.spGrant && g.spGrant.guest) || 0),
      },
      battleMode: normBattleMode(g && g.battleMode),
      battleEra: battleEra(g?.battleEra),
      scoutZones: {
        host: Array.isArray(g && g.scoutZones && g.scoutZones.host) ? g.scoutZones.host : [],
        guest: Array.isArray(g && g.scoutZones && g.scoutZones.guest) ? g.scoutZones.guest : [],
      },
      passiveBuoys: Array.isArray(g?.passiveBuoys)?g.passiveBuoys.filter(b=>b && B.inBounds(b.r,b.c) && b.until>g.turnCount):[],
      wakeReports: Array.isArray(g?.wakeReports) ? g.wakeReports : [],
      scoutSpotted: {
        host: Array.isArray(g && g.scoutSpotted && g.scoutSpotted.host) ? g.scoutSpotted.host : [],
        guest: Array.isArray(g && g.scoutSpotted && g.scoutSpotted.guest) ? g.scoutSpotted.guest : [],
      },
      carrierUses: copyCarrierUses(g),
      airOps: copyAirOps(g),
      survival: copySurvival(g),
      tiger: { host: (g && g.tiger && g.tiger.host) || null, guest: (g && g.tiger && g.tiger.guest) || null },
      tigerUses: { host: Math.max(0, Number(g && g.tigerUses && g.tigerUses.host) || 0), guest: Math.max(0, Number(g && g.tigerUses && g.tigerUses.guest) || 0) },
      decoyUses: { host: Math.max(0, Number(g && g.decoyUses && g.decoyUses.host) || 0), guest: Math.max(0, Number(g && g.decoyUses && g.decoyUses.guest) || 0) },
      burns: {
        host: cleanBurnList(g && g.burns && g.burns.host),
        guest: cleanBurnList(g && g.burns && g.burns.guest),
      },
      luckyShip: {
        host: Math.max(0, Number(g && g.luckyShip && g.luckyShip.host) || 0),
        guest: Math.max(0, Number(g && g.luckyShip && g.luckyShip.guest) || 0),
      },
      luckyUses: {
        host: Math.max(0, Number(g && g.luckyUses && g.luckyUses.host) || 0),
        guest: Math.max(0, Number(g && g.luckyUses && g.luckyUses.guest) || 0),
      },
      lastCrane: {
        host: (g && g.lastCrane && g.lastCrane.host) || null,
        guest: (g && g.lastCrane && g.lastCrane.guest) || null,
      },
      lastCraneUses: {
        host: Math.max(0, Number(g && g.lastCraneUses && g.lastCraneUses.host) || 0),
        guest: Math.max(0, Number(g && g.lastCraneUses && g.lastCraneUses.guest) || 0),
      },
      sanshiki: {
        host: !!(g && g.sanshiki && g.sanshiki.host),
        guest: !!(g && g.sanshiki && g.sanshiki.guest),
      },
      bombardUses: {
        host: Math.max(0, Number(g && g.bombardUses && g.bombardUses.host) || 0),
        guest: Math.max(0, Number(g && g.bombardUses && g.bombardUses.guest) || 0),
      },
      disabled: {
        host: cleanDisabled(g && g.disabled && g.disabled.host),
        guest: cleanDisabled(g && g.disabled && g.disabled.guest),
      },
      finalDeclarationUsed: {
        host: !!(g && g.finalDeclarationUsed && g.finalDeclarationUsed.host),
        guest: !!(g && g.finalDeclarationUsed && g.finalDeclarationUsed.guest),
      },
      turnCount: Math.max(0, Number(g && g.turnCount) || 0),
      rogue: cleanRogue(g && g.rogue),
    };
  }

  function cleanDive(d) {
    const out = { host: null, guest: null };
    ['host', 'guest'].forEach(function (side) {
      if (d && d[side] && typeof d[side].ship === 'string') {
        out[side] = { ship: d[side].ship, until: Math.max(0, Number(d[side].until) || 0) };
      }
    });
    return out;
  }

  function cleanGuard(d) {
    const out = { host: null, guest: null };
    ['host', 'guest'].forEach(function (side) {
      if (d && d[side] && typeof d[side].ship === 'string') {
        out[side] = {
          ship: d[side].ship,
          until: Math.max(0, Number(d[side].until) || 0),
          damage: Math.max(0, Number(d[side].damage) || 0),
          cells: Array.isArray(d[side].cells) ? d[side].cells.filter(function (p) {
            return Array.isArray(p) && B.inBounds(Number(p[0]), Number(p[1]));
          }).map(function (p) { return [Number(p[0]), Number(p[1])]; }) : [],
        };
      }
    });
    return out;
  }

  function cleanDiveUses(u) {
    const out = { host: [], guest: [] };
    ['host', 'guest'].forEach(function (side) {
      if (u && Array.isArray(u[side])) {
        out[side] = u[side].filter(function (k) { return typeof k === 'string'; });
      }
    });
    return out;
  }

  function cleanExposed(e) {
    const out = { host: [], guest: [] };
    ['host', 'guest'].forEach(function (side) {
      if (!e || !Array.isArray(e[side])) return;
      e[side].forEach(function (item) {
        if (!item || !Array.isArray(item.cells)) return;
        const cells = item.cells.filter(function (p) {
          return Array.isArray(p) && B.inBounds(Number(p[0]), Number(p[1]));
        }).map(function (p) { return [Number(p[0]), Number(p[1])]; });
        if (cells.length) out[side].push({ ship: String(item.ship || ''), cells: cells });
      });
    });
    return out;
  }

  function cleanRadarWarning(w) {
    if (!w) return null;
    const r = Number(w.r);
    const c = Number(w.c);
    if (!Number.isInteger(r) || !Number.isInteger(c) || !B.inBounds(r, c)) return null;
    return { r: r, c: c };
  }

  function cleanDepthCharges(d) {
    const out = { host: [], guest: [] };
    ['host', 'guest'].forEach(function (side) {
      const list = d && Array.isArray(d[side]) ? d[side] : [];
      list.forEach(function (ch) {
        const r = Number(ch && ch.r);
        const c = Number(ch && ch.c);
        if (Number.isInteger(r) && Number.isInteger(c) && B.inBounds(r, c)) {
          out[side].push({ r, c, until: Number.isFinite(ch.until) ? ch.until : undefined });
        }
      });
    });
    return out;
  }

  function cleanActions(a) {
    const out = { host: { recon: false, skill: false }, guest: { recon: false, skill: false } };
    ['host', 'guest'].forEach(function (side) {
      if (a && a[side]) {
        out[side].recon = !!a[side].recon;
        out[side].skill = !!a[side].skill;
      }
    });
    return out;
  }

  function cleanCooldowns(c) {
    const out = { host: [], guest: [] };
    ['host', 'guest'].forEach(function (side) {
      if (c && Array.isArray(c[side])) {
        out[side] = c[side].filter(function (k) {
          return typeof k === 'string' && !!B.fleetDef(k);
        });
      }
    });
    return out;
  }

  function cleanSkillCooldowns(c) {
    const out = { host: {}, guest: {} };
    ['host', 'guest'].forEach(function (side) {
      const src = c && c[side];
      if (!src || typeof src !== 'object') return;
      Object.keys(src).forEach(function (key) {
        const until = Number(src[key]);
        if (typeof key === 'string' && Number.isFinite(until) && until > 0) {
          out[side][key] = until;
        }
      });
    });
    return out;
  }

  /* 复制一份用于结算/广播的对局状态。
   * 注意：这里是一份手写字段清单，必须跟 normalizeGame 的字段保持一致；
   * 之前漏了 buoys / cabotPatrol / raiders / staleRecon 等，房主每次结算
   * （hostCommitResult → cloneGame → applyGame）都会把它们无声抹掉，
   * 浮标贴图因此会提前消失或残留。新增状态字段时记得两边一起加。 */
  function cloneGame(g) {
    return {
      phase: g.phase, epoch: g.epoch, turn: g.turn, seq: g.seq,
      sim: g.sim && {...g.sim},
      shots: g.shots.map(function (s) {
        return {
          by: s.by, r: s.r, c: s.c, hit: s.hit, sunk: s.sunk,
          ship: s.ship, shipName: s.shipName,
          cells: s.cells ? s.cells.map(function (p) { return [p[0], p[1]]; }) : null,
          allSunk: s.allSunk, damage: s.damage, hp: s.hp, maxHp: s.maxHp,
          skill: s.skill, dmg: s.dmg, scan: s.scan, aswResult:s.aswResult,
          radar: s.radar ? { row: s.radar.row, col: s.radar.col } : null,
          attacker: s.attacker, attackerName: s.attackerName, base: s.base,
          action: s.action, contact: s.contact,
          primary: s.primary, torpedo: s.torpedo, exploded: s.exploded, selfExpose: s.selfExpose,
          intercepted: s.intercepted, refused: s.refused, ghost: s.ghost, fightMary: s.fightMary,
          friendlyFire: s.friendlyFire, selfFire: s.selfFire, owner: s.owner, privateSelf: !!s.privateSelf,
          behead: !!s.behead, evaded: !!s.evaded,
          interceptBy: s.interceptBy || '',
          fighter:s.fighter, airBattle:s.airBattle && {...s.airBattle,losses:s.airBattle.losses.slice(),
            attempts:(s.airBattle.attempts||[]).slice(),encounters:(s.airBattle.encounters||[]).map(x=>({...x}))},
          guardBlocked: s.guardBlocked,
          parallelCover: !!s.parallelCover,
          scout: s.scout, scoutCenters: s.scoutCenters,
          actionId: s.actionId,
          surprise: !!s.surprise, savedPlane: !!s.savedPlane,
          path: s.path ? s.path.map(function (p) { return [p[0], p[1]]; }) : null,
          bonusUsed: !!s.bonusUsed, escorted: !!s.escorted, escortEnded: !!s.escortEnded, shieldUsed: !!s.shieldUsed,
          at: s.at, dud: !!s.dud, gunMiss: !!s.gunMiss, missileLost: !!s.missileLost, obscured: !!s.obscured, survived: !!s.survived,
          selfDestruct: !!s.selfDestruct, armorBlocked: !!s.armorBlocked,
          torpedoBomber: !!s.torpedoBomber, release: s.release ? {...s.release} : null,
        };
      }),
      winner: g.winner, surrender: !!g.surrender, conceded: g.conceded, hostReady: g.hostReady, guestReady: g.guestReady,
      hostId: g.hostId, guestId: g.guestId, ts: g.ts,
      actions: cleanActions(g.actions), cooldowns: cleanCooldowns(g.cooldowns),
    skillCooldowns: cleanSkillCooldowns(g.skillCooldowns),
      dive: cleanDive(g.dive), diveUses: cleanDiveUses(g.diveUses),
      guard: cleanGuard(g.guard), guardUses: cleanDiveUses(g.guardUses),
      exposed: cleanExposed(g.exposed),
    radarWarning: {
      host: cleanRadarWarning(g.radarWarning && g.radarWarning.host),
      guest: cleanRadarWarning(g.radarWarning && g.radarWarning.guest),
    },
    depthCharges: cleanDepthCharges(g.depthCharges),
      subMines: cleanDepthCharges(g.subMines),
      turnCount: g.turnCount || 0,
      // —— 以下是以前漏掉的字段，和 normalizeGame 对齐 ——
      stun: { host: !!(g.stun && g.stun.host), guest: !!(g.stun && g.stun.guest) },
      refused: { host: !!(g.refused && g.refused.host), guest: !!(g.refused && g.refused.guest) },
      refusedHealed: {
        host: !!(g.refusedHealed && g.refusedHealed.host),
        guest: !!(g.refusedHealed && g.refusedHealed.guest),
      },
      subs: cleanSubs(g.subs),
      subSunk: {
        host: !!(g.subSunk && g.subSunk.host),
        guest: !!(g.subSunk && g.subSunk.guest),
      },
      cabotPatrol: {
        host: Math.max(0, Number(g.cabotPatrol && g.cabotPatrol.host) || 0),
        guest: Math.max(0, Number(g.cabotPatrol && g.cabotPatrol.guest) || 0),
      },
      raiders: {
        host: cleanRaider(g.raiders && g.raiders.host),
        guest: cleanRaider(g.raiders && g.raiders.guest),
      },
      columbiaActive: {
        host: !!(g.columbiaActive && g.columbiaActive.host),
        guest: !!(g.columbiaActive && g.columbiaActive.guest),
      },
      buoys: {
        host: cleanBuoys(g.buoys && g.buoys.host),
        guest: cleanBuoys(g.buoys && g.buoys.guest),
      },
      staleRecon: {
        host: Array.isArray(g.staleRecon && g.staleRecon.host) ? g.staleRecon.host : [],
        guest: Array.isArray(g.staleRecon && g.staleRecon.guest) ? g.staleRecon.guest : [],
      },
      airPatrolUses: {
        host: Math.max(0, Number(g.airPatrolUses && g.airPatrolUses.host) || 0),
        guest: Math.max(0, Number(g.airPatrolUses && g.airPatrolUses.guest) || 0),
      },
      ghost: {
        host: cleanGhost(g.ghost && g.ghost.host),
        guest: cleanGhost(g.ghost && g.ghost.guest),
      },
      ghostUsed: {
        host: !!(g.ghostUsed && g.ghostUsed.host),
        guest: !!(g.ghostUsed && g.ghostUsed.guest),
      },
      fightMary: {
        host: !!(g.fightMary && g.fightMary.host),
        guest: !!(g.fightMary && g.fightMary.guest),
      },
      fakeSunk: {
        host: (g.fakeSunk && g.fakeSunk.host || []).map(function (x) {
          return { ship: x.ship, cells: (x.cells || []).map(function (p) { return [p[0], p[1]]; }) };
        }),
        guest: (g.fakeSunk && g.fakeSunk.guest || []).map(function (x) {
          return { ship: x.ship, cells: (x.cells || []).map(function (p) { return [p[0], p[1]]; }) };
        }),
      },
      shipStun: {
        host: cleanShipStun(g.shipStun && g.shipStun.host),
        guest: cleanShipStun(g.shipStun && g.shipStun.guest),
      },
      refits: Object.assign({}, g && g.refits),
      smokeCleared: Object.assign({},g?.smokeCleared),
      strategicIntel:{...g?.strategicIntel}, briefingAt:{...g?.briefingAt},
      scoutUses: Object.assign({}, g && g.scoutUses),
      nightRaid:{...g?.nightRaid}, nightReturn:{...g?.nightReturn},
      battleships:copyBattleships(g),
      scoutBonus: {
        host: cleanShipStun(g.scoutBonus && g.scoutBonus.host),
        guest: cleanShipStun(g.scoutBonus && g.scoutBonus.guest),
      },
      attackBonus: {
        host: cleanShipStun(g.attackBonus && g.attackBonus.host),
        guest: cleanShipStun(g.attackBonus && g.attackBonus.guest),
      },
      sinkPassives: {
        host: cleanShipStun(g.sinkPassives && g.sinkPassives.host),
        guest: cleanShipStun(g.sinkPassives && g.sinkPassives.guest),
      },
      shipActed: {
        host: cleanShipStun(g.shipActed && g.shipActed.host),
        guest: cleanShipStun(g.shipActed && g.shipActed.guest),
      },
      ap: {
        host: (g.ap && Number.isFinite(Number(g.ap.host))) ? Number(g.ap.host) : 6,
        guest: (g.ap && Number.isFinite(Number(g.ap.guest))) ? Number(g.ap.guest) : 6,
      },
      apGrant: {
        host: Math.max(0, Number(g.apGrant && g.apGrant.host) || 0),
        guest: Math.max(0, Number(g.apGrant && g.apGrant.guest) || 0),
      },
      sp: {
        host: (g.sp && Number.isFinite(Number(g.sp.host))) ? Number(g.sp.host) : 1,
        guest: (g.sp && Number.isFinite(Number(g.sp.guest))) ? Number(g.sp.guest) : 1,
      },
      spGrant: {
        host: Math.max(0, Number(g.spGrant && g.spGrant.host) || 0),
        guest: Math.max(0, Number(g.spGrant && g.spGrant.guest) || 0),
      },
      battleMode: normBattleMode(g && g.battleMode),
      battleEra: battleEra(g?.battleEra),
      scoutZones: {
        host: ((g.scoutZones && g.scoutZones.host) || []).map(function (z) { return cloneScoutZone(z); }),
        guest: ((g.scoutZones && g.scoutZones.guest) || []).map(function (z) { return cloneScoutZone(z); }),
      },
      passiveBuoys:(g.passiveBuoys||[]).map(b=>({...b})),
      wakeReports: (g.wakeReports||[]).map(x=>({...x,cells:x.cells.map(p=>p.slice())})),
      scoutSpotted: {
        host: ((g.scoutSpotted && g.scoutSpotted.host) || []).map(function (x) { return { ship: x.ship, shipName: x.shipName, cells: (x.cells || []).map(function (p) { return [p[0], p[1]]; }), until: x.until }; }),
        guest: ((g.scoutSpotted && g.scoutSpotted.guest) || []).map(function (x) { return { ship: x.ship, shipName: x.shipName, cells: (x.cells || []).map(function (p) { return [p[0], p[1]]; }), until: x.until }; }),
      },
      carrierUses: copyCarrierUses(g),
      airOps: copyAirOps(g),
      survival: copySurvival(g),
      tiger: { host: (g.tiger && g.tiger.host) || null, guest: (g.tiger && g.tiger.guest) || null },
      tigerUses: { host: Math.max(0, Number(g.tigerUses && g.tigerUses.host) || 0), guest: Math.max(0, Number(g.tigerUses && g.tigerUses.guest) || 0) },
      decoyUses: { host: Math.max(0, Number(g.decoyUses && g.decoyUses.host) || 0), guest: Math.max(0, Number(g.decoyUses && g.decoyUses.guest) || 0) },
      burns: {
        host: cleanBurnList(g.burns && g.burns.host),
        guest: cleanBurnList(g.burns && g.burns.guest),
      },
      luckyShip: {
        host: Math.max(0, Number(g.luckyShip && g.luckyShip.host) || 0),
        guest: Math.max(0, Number(g.luckyShip && g.luckyShip.guest) || 0),
      },
      luckyUses: {
        host: Math.max(0, Number(g.luckyUses && g.luckyUses.host) || 0),
        guest: Math.max(0, Number(g.luckyUses && g.luckyUses.guest) || 0),
      },
      lastCrane: {
        host: (g.lastCrane && g.lastCrane.host) || null,
        guest: (g.lastCrane && g.lastCrane.guest) || null,
      },
      lastCraneUses: {
        host: Math.max(0, Number(g.lastCraneUses && g.lastCraneUses.host) || 0),
        guest: Math.max(0, Number(g.lastCraneUses && g.lastCraneUses.guest) || 0),
      },
      sanshiki: {
        host: !!(g.sanshiki && g.sanshiki.host),
        guest: !!(g.sanshiki && g.sanshiki.guest),
      },
      bombardUses: {
        host: Math.max(0, Number(g.bombardUses && g.bombardUses.host) || 0),
        guest: Math.max(0, Number(g.bombardUses && g.bombardUses.guest) || 0),
      },
      disabled: {
        host: cleanDisabled(g.disabled && g.disabled.host),
        guest: cleanDisabled(g.disabled && g.disabled.guest),
      },
      finalDeclarationUsed: {
        host: !!(g.finalDeclarationUsed && g.finalDeclarationUsed.host),
        guest: !!(g.finalDeclarationUsed && g.finalDeclarationUsed.guest),
      },
      rogue: cleanRogue(g.rogue),
    };
  }

  function applyGame(next) {
    const prev = S.game;
    if (prev.conceded && next.epoch === prev.epoch && next.phase !== 'over') return;
    if (next && prev && !prev.sim && next.epoch === prev.epoch &&
      Number(next.ts || 0) < Number(prev.ts || 0)) return;
    const epochChanged = next.epoch !== prev.epoch;
    if (epochChanged || next.phase !== 'battle') cancelConcession();
    if (epochChanged || next.phase !== 'battle' || (prev.turnCount || 0) !== (next.turnCount || 0)) {
      clearTimeout(S.orders?.retry);
      S.orders = null;
    }
    if (next.sim && !S.settling) next.turn = next.sim.stage === 'plan' && !next.sim[mySide()] &&
      !S.orders?.locked ? mySide() : 'waiting';
    if (epochChanged) {
      S.log = [];
      S.loggedSeq = 0;
      S.results = {};
      S.scoutRequest = null;
      S.lastScoutReport = null;
      S.overShown = false;
      S.lastShot = null;
      clearPending();
      closeDialog('overDialog');
      S.rogueCardArmed = '';
      S.rogueDraftSel = [];
      S.rogueDraftKey = '';
      S.rogueDraftSending = false;
      S.rogueDrawn = null;
      S.rogueDrawnCardId = '';
      S.rogueDrawCache = {};
    }

    const wasBattle = prev.phase === 'battle' && !epochChanged;
    const prevLen = prev.shots.length;
    const prevSubs = S.subs;
    S.game = next;
    if (next.phase==='battle') syncBattleships();
    if (wasBattle && !next.conceded) {
      syncNightBoard(mySide());
      syncTruce();
      const side=otherSide();
      for (const w of prev.fakeSunk?.[side]||[]) {
        if (!next.fakeSunk?.[side]?.some(x=>x.ship===w.ship) &&
            !next.shots.some(s=>s.by===mySide() && s.sunk && s.ship===w.ship)) reportFakeWreck(w);
      }
    }
    if (next.conceded && !prev.conceded) endConcession(next.conceded);
    if (!S.game.battleMode) S.game.battleMode = normBattleMode(S.battleMode);
    if (!S.game.scoutZones) S.game.scoutZones = { host: [], guest: [] };
    if (!S.game.scoutSpotted) S.game.scoutSpotted = { host: [], guest: [] };
    if (!S.game.sp) S.game.sp = { host: 1, guest: 1 };
    if (!S.game.spGrant) S.game.spGrant = { host: 0, guest: 0 };
    S.battleMode = S.game.battleMode;
    syncBattleEra(S.game.battleEra);
    if (!S.game.stun) S.game.stun = { host: false, guest: false };
    if (!S.game.refused) S.game.refused = { host: false, guest: false };
    if (!S.game.refusedHealed) S.game.refusedHealed = { host: false, guest: false };
    if (!S.game.subs) S.game.subs = { host: null, guest: null };
    if (!S.game.airPatrolUses) S.game.airPatrolUses = { host: 0, guest: 0 };
    if (!S.game.ghost) S.game.ghost = { host: null, guest: null };
    if (!S.game.fightMary) S.game.fightMary = { host: false, guest: false };
    if (!S.game.disabled) S.game.disabled = { host: {}, guest: {} };
    if (!S.game.finalDeclarationUsed) S.game.finalDeclarationUsed = { host: false, guest: false };
    ensureRogueState(S.game);
    // 同一局部署回执到达前保留本地初始位置，沉没、替换或新局时不恢复旧艇。
    for (const side of ['host','guest']) {
      if (!epochChanged && !S.game.subs[side] && !S.game.subSunk?.[side] && !S.game.subs.lost?.[side] &&
          S.game.battleMode !== 'rogue' && !S.game.conceded) {
        setSubList(S.game.subs,side,subList(side,prevSubs));
      }
    }
    S.subs = S.game.subs;
    if (S.actionPending) S.actionPending = false;
    if (S.armedSkill && (next.phase !== 'battle' || next.turn !== mySide())) {
      S.armedSkill = null;
    }
    if (S.rogueCardArmed) {
      const myHand = (S.game.rogue.hand[mySide()]) || [];
      if (next.phase !== 'battle' || next.turn !== mySide() ||
        !myHand.some(function (c) { return c.id === S.rogueCardArmed; })) {
        S.rogueCardArmed = '';
        S.rogueDrawn = null;
        S.rogueDrawnCardId = '';
      }
    }

    if (next.phase === 'battle' && !wasBattle) {
      if (next.shots.length === 0) {
        addLog(next.sim ? '战斗开始 · 双方同时规划，先移动后攻击' : '战斗开始 · ' + (next.turn === mySide() ? '你先手' : '对方先手'), 'is-system');
      } else {
        S.loggedSeq = Math.max(0, next.shots.length - 6);
        addLog('已同步战场 · 最近 ' + (next.shots.length - S.loggedSeq) + ' 发', 'is-system');
      }
    }

    for (let i = S.loggedSeq; i < next.shots.length; i++) {
      const logItem = next.shots[i];
      if (S.role === 'host' && logItem && logItem.skill === 'burn') continue;
      logShot(logItem);
    }
    S.loggedSeq = next.shots.length;

    if (next.shots.length > prevLen) S.lastShot = next.shots[next.shots.length - 1];

    // 快照已经换边，说明上一发已经结算；清掉可能残留的等待回执，
    // 否则技能按钮会一直因为 pending 被禁用。
    if (S.pending?.action === 'rogueEffect') {
      if (!rogueFindCard(mySide(), S.pending.cardId) || next.turn !== mySide()) {
        if (S.pending.release && planning()) roundPlan().attacks.forEach(a => {a.released = true;});
        clearPending();
      }
    } else if (S.pending && (next.seq > S.pending.seq ||
      (next.turn === mySide() && next.seq >= S.pending.seq))) clearPending();

    if (next.phase === 'over' && !S.overShown) {
      checkGhostReady();
      renderAll();
      showOver();
      return;
    }
    checkGhostReady();
    renderAll();
  }

  function clearPending() {
    if (S.pending && S.pending.timer) clearTimeout(S.pending.timer);
    S.pending = null;
  }

  function clearTimers() {
    cancelConcession();
    clearTimeout(S.orders?.retry);
    clearTimeout(S.orders?.skipTimer);
    S.orders = null;
    clearPending();
    if (S.aiTimer) { clearTimeout(S.aiTimer); S.aiTimer = 0; }
    if (S.joinTimer) { clearTimeout(S.joinTimer); S.joinTimer = 0; }
    // 离开时收起普通反馈，房间已满等错误保留到自动消失。
    const notice = $('#toast');
    if (S.toastTimer && notice && !notice.classList.contains('is-error')) {
      clearTimeout(S.toastTimer);
      S.toastTimer = 0;
      notice.classList.remove('show');
    }
    stopStateHeartbeat();
  }

  /* 公共中继偶尔会丢一条 QoS1 消息（实测过），房主在对局中
   * 每 5 秒补发一次快照。客人按 seq 去重，补发不会改变局面。 */
  function startStateHeartbeat() {
    stopStateHeartbeat();
    S.stateTimer = setInterval(function () {
      if (S.mode !== 'online' || S.role !== 'host' || !S.net || !S.net.isConnected()) return;
      if (S.game.phase !== 'battle' && S.game.phase !== 'over') return;
      S.net.publishState(guestView(S.orders?.snapshot || S.game));
    }, 15000);
  }

  function stopStateHeartbeat() {
    if (S.stateTimer) {
      clearInterval(S.stateTimer);
      S.stateTimer = 0;
    }
  }

  /* ---------------- 结算 ---------------- */

  function cancelConcession() {
    clearTimeout(S.concession?.timer);
    S.concession = null;
  }

  function concedeBattle() {
    if (S.game.phase !== 'battle' || S.concession) return;
    if (S.mode === 'solo' || S.role === 'host') return settleConcession('host');
    if (!S.net || !targetId()) return toast('等待房主重新连接', true);
    // 投降属于整局，不依赖当前回合或双方是否已锁定行动。
    const request = S.concession = {epoch:S.game.epoch};
    function send() {
      if (request !== S.concession || S.game.epoch !== request.epoch || S.game.phase !== 'battle') return;
      S.net?.publishShot(targetId(), {action:'concede', by:'guest', epoch:request.epoch});
      request.timer = setTimeout(send,1500);
    }
    S.game.turn = 'waiting';
    send();
    renderBattle();
  }

  function settleConcession(side) {
    const g = S.game;
    if (g.phase !== 'battle') return;
    const fleet = side === mySide() ? S.fleet : S.enemyFleet;
    const hasSub = !!(S.subs[side] || g.subs?.[side] || subShip(fleet));
    const next = {...g, phase:'over', winner:side === 'host' ? 'guest' : 'host',
      conceded:side, surrender:false, sim:undefined, ts:Math.max(Date.now(),(g.ts || 0)+1),
      subs:{...g.subs,[side]:null}, subSunk:{...g.subSunk,[side]:hasSub || !!g.subSunk?.[side]},
      ghost:{...g.ghost,[side]:null}, raiders:{...g.raiders,[side]:null},
      fakeSunk:{...g.fakeSunk,[side]:[]}};
    next.subs = cleanSubs(next.subs);
    if (g.rogue) next.rogue = {...g.rogue,draft:{host:null,guest:null}};
    applyGame(next);
    if (S.mode === 'online') roundPublish();
  }

  function endConcession(side) {
    clearPending();
    clearTimeout(S.aiTimer);
    S.aiTimer = 0;
    S.armedSkill = S.redeployShip = null;
    S.armedSkillId = S.rogueCardArmed = S.shipMoveKey = '';
    S.shipMoveMode = S.subMoveMode = S.depthMode = S.columbiaMoveMode = false;
    S.torpedoMovePending = S.diveMovePending = false;
    stopGacha();
    for (const dialog of $$('dialog[open]')) if (dialog.id !== 'overDialog') closeDialog(dialog.id);
    if (side === mySide() && S.board) S.board = S.board.map(ship => ({...ship,scuttled:true}));
    addLog((side === mySide() ? '我方' : '对方') + '投降，全舰沉没。', 'is-system');
  }

  function showOver() {
    if (S.settling) return;
    if (S.overShown) return;
    S.overShown = true;

    const g = S.game;
    const me = mySide();
    const win = g.winner === me;
    const dialog = $('#overDialog');
    dialog.classList.toggle('is-win', win);
    dialog.classList.toggle('is-lose', !win);
    $('#overEmblem').textContent = win ? '⚓' : '✕';
    $('#overTitle').textContent = win ? '胜利' : '败北';
    $('#overText').textContent = win ? '对方主力作战舰艇已全部沉没。' : '我方水面舰已全部沉没。';

    const myShots = g.shots.filter(function (s) { return s.by === me; });
    const hits = myShots.filter(function (s) { return s.hit; }).length;
    const rate = myShots.length ? Math.round(hits / myShots.length * 100) : 0;
    if (g.winner === 'draw') {
      dialog.classList.remove('is-lose');
      $('#overEmblem').textContent = '⚓';
      $('#overTitle').textContent = '平局';
      $('#overText').textContent = '双方主力作战舰艇在同一回合全部沉没。';
    }
    if (g.surrender) $('#overText').textContent = '本回合触发了密苏里号的「受降」。';
    if (g.conceded) $('#overText').textContent = win ? '对方投降，敌方舰队全部沉没。' : '你已投降，己方舰队全部沉没。';
    const stats = $('#overStats');
    stats.innerHTML = '';
    [
      ['回合', String(bigRound())],
      ['命中', String(hits)],
      ['命中率', rate + '%'],
    ].forEach(function (pair) {
      const d = document.createElement('div');
      d.className = 'over-stat';
      const strong = document.createElement('strong');
      strong.textContent = pair[1];
      const span = document.createElement('span');
      span.textContent = pair[0];
      d.appendChild(strong);
      d.appendChild(span);
      stats.appendChild(d);
    });

    const again = $('#btnAgain');
    if (S.mode === 'online' && S.role === 'guest') {
      again.textContent = '等待房主重开';
      again.disabled = true;
    } else {
      again.textContent = '再来一局';
      again.disabled = false;
    }
    openDialog('overDialog');
    toast(win ? '胜利！' : '败北', !win);
  }

  function resetForNextGame() {
    if (S.mode === 'solo') {
      closeDialog('overDialog');
      S.game = blankGame(S.game.epoch + 1);
      S.game.battleEra = S.battleEra;
      S.game.battleMode = normBattleMode(S.battleMode);
      S.fleet = newPlayerFleet();
      S.enemyFleet = drawNewFleet();
      S.fleetEpoch = S.game.epoch;
      S.board = null;
      S.activeShip = null;
      S.aiBoard = null;
      S.aiQueue = [];
      S.ready = false;
    S.lobbyReady = false;
    S.drafted = false;
    S.guestLobbyReadyAck = false;
      S.overShown = false;
      S.lastShot = null;
      S.log = [];
      S.loggedSeq = 0;
      S.results = {};
      S.scoutRequest = null;
      S.lastScoutReport = null;
      resetRogueUi();
      S.selKey = firstUnplaced();
      setScreen('place');
      renderAll();
      return;
    }
    if (S.mode === 'online' && S.role === 'host') {
      hostReset();
      return;
    }
    toast('等房主重开一局');
  }

  function hostReset() {
    if (S.mode !== 'online' || S.role !== 'host' || !S.net) return;
    stopStateHeartbeat();
    S.armedSkill = null;
    S.activeShip = null;
    resetRogueUi();
    const guestId = S.game.guestId || (S.guestPresence && S.guestPresence.id) || null;
    S.ready = false;
    S.lobbyReady = false;
    S.drafted = false;
    S.guestLobbyReadyAck = false;
    if (S.guestPresence) S.guestPresence = Object.assign({}, S.guestPresence, { ready: false });
    const next = {
      phase: 'lobby', epoch: S.game.epoch + 1, turn: 'host', seq: 0, shots: [], winner: null,
      battleMode: normBattleMode(S.battleMode),
      battleEra: S.battleEra,
      hostReady: false, guestReady: false, hostId: S.selfId, guestId: guestId || '', ts: Date.now(),
      actions: { host: { recon: false, skill: false }, guest: { recon: false, skill: false } },
      cooldowns: { host: [], guest: [] },
    };
    S.fleet = newPlayerFleet();
    S.fleetEpoch = next.epoch;
    S.board = null;
    S.selKey = firstUnplaced();
    clearBoard(S.code, 'host');
    saveFleet();
    applyGame(next);
    saveHostGame();
    S.net.publishState(guestView(next));
    S.net.setHostState({ lobbyReady: S.lobbyReady,
      phase: 'lobby', guestId: guestId, ready: false, draft: false, fleet: fleetSummary(S.fleet),
    });
    closeDialog('overDialog');
    setScreen('place');
    renderAll();
  }

  /* ---------------- 联机：建房 / 加入 ---------------- */

  function buildNet(role) {
    return N.createNet({
      brokerUrl: broker().url,
      roomCode: S.code,
      role: role,
      name: S.name,
      selfId: S.selfId,
      onStatus: function (s) { onNetStatus(s); },
      onHost: function (p) { onHostPresence(p); },
      onGuest: function (p) { onGuestPresence(p); },
      onGuestRemoved: function (id) { onGuestRemoved(id); },
      onState: function (msg) { onStateMessage(msg); },
      onShot: function (msg) { onShotMessage(msg); },
      onResult: function (msg) { onResultMessage(msg); },
      onLog: function (msg) { if (window.console) console.info('[net]', msg); },
    });
  }

  function onNetStatus(s) {
    if (S.mode !== 'online') return;
    if (s.state === 'connected') {
      setConn('connected');
      maybeResendPending();
    } else if (s.state === 'connecting') {
      setConn('connecting');
    } else if (s.state === 'reconnecting') {
      setConn('reconnecting');
    } else if (s.state === 'closed') {
      setConn('closed');
    } else if (s.state === 'offline') {
      setConn('offline');
    } else if (s.state === 'error') {
      setConn('error', s.message);
      if (s.message) addLog('中继：' + s.message, 'is-system');
    }
  }

  async function createRoom(name, brokerId) {
    closeDialog('createDialog');
    S.mode = 'online';
    S.role = 'host';
    S.name = name;
    S.brokerId = brokerId;
    S.code = N.randomCode();
    S.hostPresence = null;
    S.guestPresence = null;
    S.joined = true;
    S.ready = false;
    S.lobbyReady = false;
    S.drafted = false;
    S.guestLobbyReadyAck = false;
    S.game = blankGame();
    S.game.battleMode = normBattleMode(S.battleMode);
    S.game.battleEra = S.battleEra;
    S.game.hostId = S.selfId;
    S.log = [];
    S.loggedSeq = 0;
    S.results = {};
    S.scoutRequest = null;
    S.lastScoutReport = null;
    S.overShown = false;
    S.pending = null;
    S.armedSkill = null;
    S.activeShip = null;
    S.fleet = loadFleet(S.code, 'host') || newPlayerFleet();
    S.fleetEpoch = 1;
    S.enemyFleet = defaultFleet();
    saveFleet();
    S.board = loadBoard(S.code, 'host');
    S.selKey = firstUnplaced();
    S.dir = 'h';
    saveName(name);
    saveBrokerId(brokerId);
    setUrl({ room: S.code, host: '1', broker: brokerId });
    setConn('connecting');
    setScreen('place');
    renderAll();

    try {
      S.net = await buildNet('host');
      await S.net.connect();
      setConn('connected');
      await S.net.setHostState({ lobbyReady: S.lobbyReady,
        phase: 'lobby', guestId: null, ready: false, draft: false, fleet: fleetSummary(S.fleet),
        battleMode: normBattleMode(S.battleMode),
        battleEra: S.battleEra,
      });
      addLog('房间已创建 · ' + N.formatCode(S.code), 'is-system');
      renderAll();
    } catch (err) {
      handleConnectError(err);
    }
  }

  async function joinRoom(code, name, brokerId) {
    const normalized = N.normalizeCode(code);
    if (!N.isValidCode(normalized)) {
      toast('房间码需要 4 位数字', true);
      return;
    }
    closeDialog('joinDialog');
    S.mode = 'online';
    S.role = 'guest';
    S.name = name;
    S.brokerId = brokerId;
    S.code = normalized;
    S.hostPresence = null;
    S.guestPresence = null;
    S.joined = false;
    S.ready = false;
    S.lobbyReady = false;
    S.drafted = false;
    S.guestLobbyReadyAck = false;
    S.game = blankGame();
    S.log = [];
    S.loggedSeq = 0;
    S.results = {};
    S.scoutRequest = null;
    S.lastScoutReport = null;
    S.overShown = false;
    S.pending = null;
    S.armedSkill = null;
    S.activeShip = null;
    const savedFleet = loadFleet(S.code, 'guest');
    // 先恢复地图大小，再校验客机缓存的布阵，避免误删 V–X 列的舰船。
    if (savedFleet) syncBattleEra(savedFleet.every(d => d.era === 'cold') ? 'cold' : 'ww2');
    S.fleet = savedFleet || newPlayerFleet();
    S.fleetEpoch = 1;
    S.enemyFleet = defaultFleet();
    saveFleet();
    S.board = loadBoard(S.code, 'guest');
    S.selKey = firstUnplaced();
    S.dir = 'h';
    saveName(name);
    saveBrokerId(brokerId);
    setUrl({ room: S.code, broker: brokerId });
    setConn('connecting');
    setScreen('place');
    renderAll();

    try {
      S.net = await buildNet('guest');
      await S.net.connect();
      setConn('connected');
      await S.net.setGuestState({ lobbyReady: S.lobbyReady,
        ready: false,
        boardHash: S.board ? B.hash(S.board) : '',
        fleet: fleetSummary(S.fleet),
      });
      startJoinTimer();
      addLog('已连接中继，正在寻找房间…', 'is-system');
      renderAll();
    } catch (err) {
      handleConnectError(err);
    }
  }

  async function resumeHost(code, brokerId) {
    const normalized = N.normalizeCode(code);
    if (!N.isValidCode(normalized)) { goHome(true); return; }
    S.mode = 'online';
    S.role = 'host';
    S.name = cleanName(loadName());
    S.brokerId = brokerById(brokerId).id;
    S.code = normalized;
    S.hostPresence = null;
    S.guestPresence = null;
    S.joined = true;
    S.ready = false;
    S.lobbyReady = false;
    S.drafted = false;
    S.guestLobbyReadyAck = false;
    S.game = loadHostGame(normalized) || blankGame();
    if (!S.game.hostId) S.game.hostId = S.selfId;
    // 刷新页面恢复对局时，把对局记录里的模式同步回首页/选船用的 S.battleMode（否则肉鸽会退回对战）
    S.battleMode = normBattleMode(S.game.battleMode);
    syncBattleEra(S.game.battleEra);
    // 大厅重连时不锁死旧客人：旧客人回来会重新报到，新客人也能加入
    if (S.game.phase === 'lobby') S.game.guestId = '';
    if (S.game.phase === 'battle' || S.game.phase === 'over') S.ready = true;
    S.log = [];
    S.loggedSeq = 0;
    S.results = {};
    S.scoutRequest = null;
    S.lastScoutReport = null;
    S.overShown = false;
    S.pending = null;
    S.armedSkill = null;
    S.activeShip = null;
    S.fleet = loadFleet(S.code, 'host') || newPlayerFleet();
    S.fleetEpoch = S.game.epoch;
    S.enemyFleet = defaultFleet();
    saveFleet();
    S.board = loadBoard(S.code, 'host');
    if (S.game.conceded === 'host' && S.board) S.board.forEach(ship => { ship.scuttled = true; });
    if (S.game.phase==='battle') syncBattleships();
    S.selKey = firstUnplaced();
    S.dir = 'h';
    setConn('connecting');
    setScreen(S.game.phase === 'lobby' ? 'place' : 'battle');
    if (S.game.phase !== 'lobby') seedLogFromGame();
    renderAll();

    try {
      S.net = await buildNet('host');
      await S.net.connect();
      setConn('connected');
      await S.net.setHostState({ lobbyReady: S.lobbyReady,
        phase: S.game.phase,
        guestId: S.game.guestId || null,
        ready: S.ready,
        fleet: fleetSummary(S.fleet),
        battleMode: normBattleMode(S.game.battleMode),
        battleEra: S.battleEra,
      });
      if (S.game.phase !== 'lobby') {
        S.game.ts = Date.now();
        await publishBattleState(S.game);
        startStateHeartbeat();
      }
      if (S.game.phase === 'over') showOver();
      addLog('已回到房间 · ' + N.formatCode(S.code), 'is-system');
      renderAll();
    } catch (err) {
      handleConnectError(err);
    }
  }

  function handleConnectError(err) {
    const msg = err && err.message ? err.message : '连接失败';
    setConn('error', msg);
    toast('连接中继失败：' + msg, true);
    if (S.net) {
      const net = S.net;
      S.net = null;
      net.disconnect().catch(function () {});
    }
    setUrl(null);
    S.mode = null;
    S.role = null;
    S.code = '';
    setScreen('home');
    renderAll();
  }

  function startJoinTimer() {
    if (S.joinTimer) clearTimeout(S.joinTimer);
    S.joinTimer = setTimeout(function () {
      S.joinTimer = 0;
      if (S.mode !== 'online' || S.role !== 'guest' || S.joined) return;
      toast('没有找到这个房间：确认房间码和中继是否与房主一致', true);
      addLog('没有找到房间，可能是房间码或中继不一致', 'is-system');
    }, 12000);
  }

  /* ---------------- 联机：在场状态 ---------------- */

  function onHostPresence(p) {
    if (!p || typeof p !== 'object') return;
    if (S.mode !== 'online' || S.role !== 'guest') return;
    S.hostPresence = p;
    if (!S.drafted && S.game.phase === 'lobby' && p.online) {
      S.game.battleEra = syncBattleEra(p.battleEra);
    }
    // 房主选的对战模式：休闲 = 旧玩法（只有潜艇能移动），对战 = 全舰可移动
    if (BATTLE_MODES.indexOf(p.battleMode) >= 0) {
      S.battleMode = p.battleMode;
      if (S.game) S.game.battleMode = p.battleMode;
      if (S.screen === 'home' || S.screen === 'place' || S.screen === 'battle') renderModeSwitch();
    }
    const enemyFleet = fleetFromSummary(p.fleet);
    if (enemyFleet) S.enemyFleet = enemyFleet;

    if (!p.online) {
      if (S.joined) {
        setConn('offline');
        renderAll();
      } else {
        toast('房主当前不在线，仍在等待…', true);
      }
      return;
    }
    setConn('connected');

    if (p.guestId && p.guestId !== S.selfId) {
      toast('房间已满：房主正在和另一位玩家对局', true);
      goHome(true);
      return;
    }

    // 房主刷新后如果暂时不知道客人是谁，客人主动报一次到
    if (S.joined && S.net && p.guestId !== S.selfId) {
      S.net.publishPresence();
    }

    if (!S.joined) {
      S.joined = true;
      if (S.joinTimer) { clearTimeout(S.joinTimer); S.joinTimer = 0; }
      addLog('已进入房间 · 房主 ' + p.name, 'is-system');
      if (S.board) {
        S.net.setGuestState({ lobbyReady: S.lobbyReady, ready: S.ready, boardHash: B.hash(S.board) });
      }
      if (p.phase === 'battle' || p.phase === 'over') {
        S.ready = true;
        if (S.net) S.net.setGuestState({ lobbyReady: S.lobbyReady, ready: true, boardHash: S.board ? B.hash(S.board) : '' });
        if (!S.board) toast('对局已开始，但本机没有你的布阵记录，无法继续', true);
        setScreen('battle');
      } else {
        setScreen('place');
      }
    } else {
      maybeResendPending();
      if ((p.phase === 'battle' || p.phase === 'over') && S.game.phase === 'lobby') {
        S.ready = true;
        if (S.net) S.net.setGuestState({ lobbyReady: S.lobbyReady, ready: true, boardHash: S.board ? B.hash(S.board) : '' });
        setScreen('battle');
      }
    }
    renderAll();
    if (p.draft) beginDraft(true);
  }

  function onGuestPresence(p) {
    if (!p || typeof p !== 'object') return;
    if (S.mode !== 'online' || S.role !== 'host') return;

    if (S.game.guestId && p.id !== S.game.guestId) {
      // 旧客人已经离开/离线时，允许新客人接手这个座位
      const stale = !S.guestPresence || S.guestPresence.online === false;
      if (!stale) return;
      S.game = Object.assign({}, S.game, { guestId: p.id });
      saveHostGame();
      if (S.net) {
        S.net.setHostState({ lobbyReady: S.lobbyReady,
          phase: S.game.phase,
          guestId: p.id,
          ready: S.ready || S.game.phase === 'battle' || S.game.phase === 'over',
        });
      }
      addLog('对手已重新加入 · ' + p.name, 'is-system');
    } else if (!S.game.guestId) {
      S.game = Object.assign({}, S.game, { guestId: p.id });
      saveHostGame();
      if (S.net) {
        S.net.setHostState({ lobbyReady: S.lobbyReady,
          phase: S.game.phase,
          guestId: p.id,
          ready: S.ready,
        });
      }
      addLog('对手已加入 · ' + p.name, 'is-system');
    }

    const guestChanged = !S.guestPresence || S.guestPresence.id !== p.id;
    S.guestPresence = p;
    if (guestChanged) S.guestLobbyReadyAck = false;
    const enemyFleet = fleetFromSummary(p.fleet);
    if (enemyFleet) S.enemyFleet = enemyFleet;
    if (p.online === false) {
      renderAll();
      return;
    }

    // 公共中继的 retained 不可靠：客人每次上线/重连，房主都主动补一份快照
    if (S.net) {
      S.net.setHostState({ lobbyReady: S.lobbyReady,
        phase: S.game.phase,
        guestId: S.game.guestId || p.id,
        ready: S.ready || S.game.phase === 'battle' || S.game.phase === 'over',
      });
      if (S.game.phase !== 'lobby') publishBattleState(S.game);
    }
    saveHostGame();
    maybeResendPending();
    renderAll();
    maybeStartDraft();

    if (p.ready && S.ready && S.game.phase === 'lobby') {
      hostStartBattle();
    }
  }

  function onGuestRemoved(id) {
    if (S.mode !== 'online' || S.role !== 'host') return;
    if (S.game.guestId && id !== S.game.guestId) return;

    S.guestPresence = null;
    S.guestLobbyReadyAck = false;
    addLog('对手离开了房间', 'is-system');

    if (S.game.phase === 'lobby' || S.game.phase === 'over') {
      S.game = Object.assign({}, S.game, { guestId: '' });
      saveHostGame();
      if (S.net) S.net.setHostState({ lobbyReady: S.lobbyReady, phase: S.game.phase, guestId: null, ready: S.ready });
    }
    renderAll();
  }

  /* ---------------- 联机：开局 / 开火 / 结算 ---------------- */

  function hostReady() {
    if (S.mode !== 'online' || S.role !== 'host' || !S.net) return;
    if (S.ready) return;
    if (!fleetReady()) {
      toast('先把舰队放好', true);
      return;
    }
    S.ready = true;
    S.lobbyReady = true;
    saveBoard();
    saveHostGame();
    S.net.setHostState({ lobbyReady: true,
      phase: S.game.phase,
      guestId: S.game.guestId || (S.guestPresence && S.guestPresence.id) || null,
      ready: true,
    });
    addLog('你已准备', 'is-system');
    if (S.guestPresence && S.guestPresence.ready) hostStartBattle();
    else renderPlace();
  }

  function guestReady() {
    if (S.mode !== 'online' || S.role !== 'guest' || !S.net) return;
    if (S.ready) return;
    if (!fleetReady()) {
      toast('先把舰队放好', true);
      return;
    }
    S.ready = true;
    S.lobbyReady = true;
    saveBoard();
    S.net.setGuestState({ lobbyReady: true, ready: true, boardHash: B.hash(S.board) });
    addLog('你已准备，等待房主开始', 'is-system');
    renderPlace();
    maybeStartDraft();
  }

  function hostStartBattle() {
    S.orders = null;
    if (S.mode !== 'online' || S.role !== 'host' || !S.net) return;
    if (S.game.phase !== 'lobby') return;
    if (!S.ready || !fleetReady()) {
      toast('先把舰队放好并准备', true);
      return;
    }
    const guestId = S.game.guestId || (S.guestPresence && S.guestPresence.id);
    if (!guestId) {
      toast('还没有对手加入', true);
      return;
    }
    if (!S.guestPresence || !S.guestPresence.ready || !S.guestPresence.boardHash) {
      toast('等待对手完成布阵', true);
      return;
    }
    S.ready = true;
    const next = {
      phase: 'battle', sim:newRound(), turnCount:0, epoch: S.game.epoch, turn: 'host', seq: 0, shots: [], winner: null,
      battleMode: normBattleMode(S.battleMode),
      battleEra: S.battleEra,
      hostReady: true, guestReady: true,
      hostId: S.selfId, guestId: guestId, ts: Date.now(),
      actions: { host: { recon: false, skill: false }, guest: { recon: false, skill: false } },
      cooldowns: { host: [], guest: [] },
    };
    applyGame(next);
    saveHostGame();
    S.net.publishState(guestView(next));
    S.net.setHostState({ lobbyReady: S.lobbyReady, phase: 'battle', guestId: guestId, ready: true });
    startStateHeartbeat();
    setScreen('battle');
    renderAll();
  }

  function targetId() {
    if (S.role === 'host') return S.game.guestId || (S.guestPresence && S.guestPresence.id) || '';
    return (S.hostPresence && S.hostPresence.id) || S.game.hostId || '';
  }

  function ownShipCells(shipKey) {
    if (!S.board) return [];
    const ship = S.board.find(function (s) { return s.key === shipKey; });
    return ship ? B.cellsOfShip(ship).map(function (p) { return [p[0], p[1]]; }) : [];
  }

  function exposeShip(side, shipKey, cells) {
    if (!S.game.exposed) S.game.exposed = { host: [], guest: [] };
    if (!S.game.exposed[side]) S.game.exposed[side] = [];
    const sub = subByKey(side,shipKey);
    if (sub) {
      // 潜艇在敌方海域，坐标属于对方棋盘；exposed[side] 存的是“本方棋盘上的暴露格”，
      // 不能把潜艇塞进去（否则会点亮自己海域的对应坐标）。对手靠 sub.exposed 看到潜艇本体。
      sub.exposed = true;
      S.game.exposed[side] = S.game.exposed[side].filter(function (x) { return x.ship !== shipKey; });
      return;
    }
    S.game.exposed[side] = S.game.exposed[side].filter(function (x) { return x.ship !== shipKey; });
    if (cells && cells.length) S.game.exposed[side].push({ ship: shipKey, cells: cells });
  }

  function fireOnline(r, c, action) {
    if (planning()) return planFire(r,c,action);
    if (S.mode !== 'online' || !S.net) return;
    if (S.game.phase !== 'battle' || S.game.turn !== mySide()) return;
    if (stunnedNow()) {
      toast('被杜立特空袭压制，本回合空过', true);
      return;
    }
    if (S.pending || S.actionPending) {
      toast('上一发还在等对手回执');
      return;
    }

    const id = targetId();
    if (!id) {
      toast('对手还没进入房间', true);
      return;
    }
    const active = (S.armedSkill && B.fleetDef(S.armedSkill)) || ensureActiveShip();
    if (!active) return;
    const skill = action === 'skill' && S.armedSkill === active.key
      ? (S.armedSkillId || active.skill || active.key) : '';
    if (skill === 'taranto' && skillLeft(mySide(), active, skill) <= 0) return;
    if (action === 'skill' && !skill) {
      toast('技能状态异常，请重新点击己方舰船选择技能', true);
      return;
    }
    if (skill && actedShips(mySide())[active.key] && !(skill === 'taranto' && B.tarantoReady(S.game, mySide()))) { toast('该舰本回合已经行动过', true); return; }
    if (skill && isSkillDisabled(mySide(), active.key, skill)) {
      toast('该技能已被终战宣告永久禁用', true);
      return;
    }
    if (shipStunned(mySide(), active.key)) {
      toast('该舰被压制，本回合无法使用技能', true);
      return;
    }
    if (skill && !shipCanUseSkills(active.key, skill)) {
      toast('该舰已沉没，无法发动技能', true);
      return;
    }
    if (action === 'skill' && guardBlocksTarget(otherSide(), r, c)) {
      toast('约翰斯顿号正在死战，必须攻击它', true);
      return;
    }
    if (action === 'skill' && needsAirContact(active,skill) &&
      !isDiscoveredTargetCell(S.game.shots.filter(function (s) { return s.by === mySide(); }),
        r, c, mySide())) {
      toast('空袭只能攻击已发现的目标', true);
      return;
    }
    if (active.key === 'columbia' && S.game.columbiaActive && S.game.columbiaActive[mySide()] &&
      action === 'skill' &&
      !isDiscoveredTargetCell(S.game.shots.filter(function (s) { return s.by === mySide(); }), r, c, mySide()) &&
      !columbiaVisionCovers(mySide(), r, c)) {
      toast('负伤冲锋后只能攻击已发现的目标', true);
      return;
    }
    const freeFight = skill === 'coloradoGun' && active.key === 'maryland' &&
      S.game.fightMary && S.game.fightMary[mySide()];
    if (actionUsed(mySide(), action) && !freeFight && !freeDeckScout(mySide(),active.key,skill) && !freeHonorSkill(mySide(),active.key,skill)) return;
    // 舰炮射程：只限舰炮，鱼雷/舰载机不受影响
    const skillData = B.SKILLS[skill] || {};
    if (skillData.missile && !missileAimOk(mySide(),active.key,skill,r,c)) return;
    let forwardBonus = false;
    if ((skillData.subTool || skill === 'deckGun') && !subTargetOk(subByKey(mySide(),active.key),skill,r,c)) {
      toast('请在高亮范围内选择有效目标',true); return;
    }
    if (action === 'skill' && skillData.gun && skill !== 'deckGun') {
      forwardBonus = gunForwardDeployed(mySide(), active.key);
      const range = gunRangeOf(active.key, skill, forwardBonus,mySide(),flagRangeMark(mySide(),active.key,r,c));
      if (!gunDepthOk(mySide(), c, range)) {
        toast('当前射程仅覆盖敌方前 ' + gunRangeText(range), true);
        return;
      }
    }
    S.columbiaMoveMode = false;
    S.columbiaRaiderMode = false;
    const expose = skillData.selfExpose && active.category !== 'submarine'
      ? [{ ship: active.key, cells: ownShipCells(active.key) }]
      : [];
    S.pending = {
      seq: S.game.seq, r: r, c: c, skill: skill, action: action, expose: expose,
      branch: S.skillBranch || '', attacker: active.key, attackerName: active.name,
      entryRow: isSurfaceTorpedoSkill(skill) ? S.torpedoEntryRow : undefined,
      base: active.damage || 1, attempts: 0, timer: 0, freeAction: freeFight,
      supportSpread: steadySupportFor(active.key),
      missileWindow:missileWindow(mySide(),active.key,skill,r,c),
      gunOrders: skillData.gun ? gunOrders(mySide(), active.key,c) : undefined,
      sub: subByKey(mySide(),active.key), forward: forwardBonus,
    };
    S.armedSkill = null;
    S.armedSkillId = '';
    S.skillBranch = '';
    S.lastShot = null;
    resendShot();
    armPendingTimer();
    renderBattle();
  }

  function resendShot() {
    if (!S.pending || !S.net) return;
    const id = targetId();
    if (!id) return;
    S.pending.attempts++;
    S.net.publishShot(id, {
      seq: S.pending.seq,
      by: mySide(),
      r: S.pending.r,
      c: S.pending.c,
      action: S.pending.action || 'skill',
      skill: S.pending.skill || '',
      branch: S.pending.branch || '',
      entryRow: S.pending.entryRow,
      expose: S.pending.expose || [],
      attacker: S.pending.attacker || '',
      attackerName: S.pending.attackerName || '',
      base: S.pending.base || 1,
      freeAction: !!S.pending.freeAction,
      forward: !!S.pending.forward,
      supportSpread: !!S.pending.supportSpread,
      missileWindow:S.pending.missileWindow,
      gunOrders: S.pending.gunOrders,
      sub: S.pending.sub || null, subDir: S.pending.subDir,
      cardId: S.pending.cardId || '', queued:!!S.pending.queued, turnCount: S.game.turnCount,
    });
  }

  function armPendingTimer() {
    if (!S.pending) return;
    if (S.pending.timer) clearTimeout(S.pending.timer);
    S.pending.timer = setTimeout(function () {
      if (!S.pending) return;
      if (!S.net || !S.net.isConnected()) {
        S.pending.timer = 0;
        return;
      }
      if (S.pending.attempts < 4) {
        resendShot();
        armPendingTimer();
      } else {
        toast('还没收到对手回执，保持等待；对方重连后会自动重发', true);
        armPendingTimerLong();
      }
    }, 3000);
  }

  function armPendingTimerLong() {
    if (!S.pending) return;
    if (S.pending.timer) clearTimeout(S.pending.timer);
    S.pending.timer = setTimeout(function () {
      if (!S.pending) return;
      if (S.net && S.net.isConnected()) resendShot();
      armPendingTimerLong();
    }, 7000);
  }

  function maybeResendPending() {
    if (!S.pending || !S.net || !S.net.isConnected()) return;
    // 对手刚重连/中继刚恢复时，不管之前重试过几次都再发一次
    S.pending.attempts = 0;
    resendShot();
    armPendingTimer();
  }

  function onResultMessage(msg) {
    if (S.game?.conceded) return;
    if (S.mode !== 'online') return;
    if (msg.by !== mySide()) return;
    if (S.game.sim && !S.settling && !['rogueEffect','autoRadar','subResult'].includes(msg.action)) return;
    if (msg.action === 'rogueEffect') {
      if (S.role !== 'host' || S.pending?.action !== 'rogueEffect' || S.pending.cardId !== msg.cardId ||
          msg.seq !== S.game.seq) return;
      const card = rogueFindCard(mySide(), msg.cardId);
      clearPending();
      return commitRogueEffect(mySide(), card, '', msg.intel);
    }
    if (msg.invalid && isSurfaceTorpedoSkill(msg.skill)) {
      if (S.pending && msg.seq === S.pending.seq) clearPending();
      toast('鱼雷起点无效，请重新选择起点和目标', true);
      renderBattle();
      return;
    }
    if (msg.subTool && msg.invalid) {
      clearPending();
      toast('目标不合法，请重新选择空格',true);
      renderBattle();
      return;
    }
    if (msg.action === 'subResult') {
      const wasSubMove = !!(S.pending && S.pending.subMove);
      if (wasSubMove) clearPending();
      if (msg.invalid) {
        const why = msg.reason === 'cell' ? '目标位置不合法'
          : msg.reason === 'turn' ? '回合已切换'
            : msg.reason === 'sub' ? '潜艇已不可移动' : '指令被拒绝';
        toast('潜艇移动未执行：' + why, true);
        renderBattle();
        return;
      }
      if (S.role !== 'host' || !msg.sub || S.game.subSunk?.host) return;
      // 重发机制会产生重复回执：已经换过手就忽略，避免多翻一次回合
      if (!wasSubMove && S.game.turn !== 'host') return;
      if (!subByKey('host',msg.sub.key)) return;
      putSub('host',msg.sub);
      checkDepthCharges('guest');
      switchAfterSkill('host', msg.sub.key, false, true);
      return;
    }
    if (msg.action === 'autoRadar') {
      if (!Array.isArray(msg.radarResults)) return;
      let source;
      if (battleMoveEnabled()) {
        source = S.pendingRadar && Array.from(S.pendingRadar.values()).find(m => m.seq === msg.seq);
        if (!source || source.epoch !== S.game.epoch || source.by !== mySide() || source.turnCount !== S.game.turnCount) return;
        S.pendingRadar.delete(source.source);
        S.autoRadarFired[source.by][source.source] = Math.floor(source.turnCount / 2) + 1;
      }
      const fresh = msg.radarResults.filter(function (x) {
        return x && B.inBounds(Number(x.r), Number(x.c));
      });
      mergeAutoRadar(mySide(), fresh);
      const name = source && B.fleetDef(source.source)?.name;
      addLog((name ? name + ' ' : '') + '对海搜索雷达启动，搜索敌方 ' + fresh.length + ' 个格子', 'is-system');
      renderBattle();
      return;
    }
    if (!S.game.sim && msg.stun) S.game.stun[otherSide()] = true;
    if (msg.scoutFlight) {
      // 客机可能先收到房主快照，防空次数以快照为准，回执仅补充战报。
      if (S.lastScoutReport === msg.scoutId) return;
      if (!S.settling && S.role === 'host' && (!S.pending || S.pending.seq !== msg.seq || S.pending.skill !== msg.skill)) return;
      S.lastScoutReport = msg.scoutId;
      logScoutLoss(msg.scoutLost,true,msg);
      if (S.role === 'host' && msg.scoutSanshiki) S.game.sanshiki[otherSide()] = true;
    }
    if (S.role==='host' && msg.seq===S.game.seq) commitTerrier(otherSide(),msg.terrier);
    if (msg.airPatrolUsed && (!msg.scoutFlight || S.role === 'host')) {
      if (typeof msg.airPatrolUsed === 'string') {
        const source = S.enemyFleet.find(d => d.key === msg.airPatrolUsed);
        const patrol = source?.skills.find(k => B.SKILLS[k]?.interceptRate);
        if (patrol && skillLeft(otherSide(),source,patrol) > 0) recordScoutUse(S.game,otherSide(),source.key,patrol);
      } else S.game.airPatrolUses[otherSide()]++;
    }
    if (msg.subApprox && !guidedShot(msg)) {
      const sub = subByKey(msg.by,msg.attacker);
      if (sub) sub.approx = true;
    }
    if (msg.refused) {
      S.game.refused[otherSide()] = true;
    }
    if (!S.game.sim && msg.fightMary) {
      S.game.fightMary[otherSide()] = true;
    }
    if (msg.ghost && msg.ghostState) {
      if (!S.game.ghost) S.game.ghost = { host: null, guest: null };
      S.game.ghost[otherSide()] = msg.ghostState;
    }
    // 灰色幽灵整局只能用一次；客人打出来的标记要在这里并进房主快照。
    if (msg.ghostUsed) {
      if (!S.game.ghostUsed) S.game.ghostUsed = { host: false, guest: false };
      S.game.ghostUsed[otherSide()] = true;
    }
    // 虚假战损：防守方（对方）打出的“我方视角已沉”列表，房主并进快照。
    if (Array.isArray(msg.fakeSunk)) {
      if (!S.game.fakeSunk) S.game.fakeSunk = { host: [], guest: [] };
      // 同批攻击的回执可能还带着侦察前的旧假沉船。只合并这次新触发的战损。
      const list=S.game.fakeSunk[otherSide()];
      for (const w of msg.fakeSunk) {
        if (w && (!S.game.sim || w.triggeredAt===S.game.turnCount) && !list.some(x=>x.ship===w.ship))
          list.push(...cleanFakeSunk([w]));
      }
    }
    if (msg.luckyUsed) {
      if (!S.game.luckyShip) S.game.luckyShip = { host: 0, guest: 0 };
      const luckyDef = otherSide();
      S.game.luckyShip[luckyDef] = Math.max(0, (Number(S.game.luckyShip[luckyDef]) || 0) - 1);
    }
    if (S.pending && msg.seq === S.pending.seq) clearPending();
    if (S.role === 'host') hostCommitResult(msg);
    else renderBattle();
  }

  async function onShotMessage(msg) {
    if (S.mode !== 'online') return;
    const g = S.game;
    if (msg.action === 'concede') {
      if (S.role !== 'host' || msg.by !== 'guest' || msg.epoch !== g.epoch ||
          !g.guestId || msg.from !== g.guestId) return;
      if (g.phase === 'battle') settleConcession('guest');
      else if (g.phase === 'over') S.net?.publishState(guestView(g));
      return;
    }
    if (g.conceded && !['ping','pong'].includes(msg.action)) return;
    if (msg.action === 'missileAsk' || msg.action === 'missileReply') return receiveMissileChoice(msg);
    if (!g.sim) return receiveShot(msg);
    if (msg.action==='quickScan' || msg.action==='quickReply') return receiveQuickScout(msg);
    if (['roundReady','roundMoved','roundFired','roundRevenge'].includes(msg.action)) return receiveRound(msg);
    if (['end','skill','recon','rogueAir','subMove'].includes(msg.action)) return;
    if (['ping','pong','subPlace'].includes(msg.action)) return receiveShot(msg);
    if (g.sim.stage !== 'plan' || g.sim[msg.by] || msg.by !== otherSide()) return;
    if (msg.turnCount != null && msg.turnCount !== g.turnCount) return;
    const before = g.turn;
    g.turn = msg.by;
    try { return await receiveShot(msg); }
    finally {
      if (g === S.game && g.sim.stage === 'plan') {
        g.turn = before;
        renderBattle();
      }
    }
  }

  async function receiveShot(msg, collect = false, earlier=[]) {
    if (msg.action === 'ping') {
      if (S.net && msg.from) {
        S.net.publishShot(msg.from, { action: 'pong', t: msg.t, by: mySide() });
      }
      return;
    }
    if (msg.action === 'pong') {
      setPing(Date.now() - Number(msg.t));
      return;
    }
    if (msg.action === 'guestLocal') {
      if (S.role !== 'host') return;
      // 注意：传输层会把 kind 固定写成 'shot'（net.js publishShot），
      // 所以业务类型必须放在 local 字段里，不能用 kind。
      const local = msg.local || '';
      if (local === 'damageRepair') {
        if (msg.by === 'guest' && msg.turnCount === S.game.turnCount) useDamageRepair('guest', msg.ship);
        return;
      }
      if (local === 'rogueCard') {
        // 客人用掉了升级/增援卡：扣掉客人手牌、并入对方新舰队摘要（舰位是客人私有，房主只记编成）
        if (S.game.phase !== 'battle' || msg.by !== 'guest') return;
        const rr = ensureRogueState();
        const hand = rr.hand.guest || [];
        const ci = hand.findIndex(function (c) { return c.id === msg.cardId; });
        if (ci < 0) return; // 已经处理过/无效
        if (!canPlayRogue('guest', hand[ci]) || hand[ci].type !== msg.cardType ||
            !(isReinforcement(hand[ci]) || isReplacement(hand[ci]))) return;
        const nf = fleetFromSummary(msg.fleet);
        if (!nf) return;
        const card = hand[ci], prior = S.enemyFleet || [];
        const added = nf.find(d => d.key === msg.newKey) || nf.find(d => !prior.some(x => x.key === d.key));
        if (!added) return;
        const old = msg.oldKey && B.fleetDef(msg.oldKey);
        const meta = rogueCardDef(card.type);
        if (isReplacement(card) && (!old || !B.inShipPool(added,old.category))) return;
        if (isReinforcement(card) && !B.reinforceCategories(card.type,rogueShipStage()).includes(added.drawCategory || added.category)) return;
        if (added.era!==(rogueShipStage()?.era||'ww2') || !B.matchesShipTags(added,meta.tags)) return;
        const range = B.rogueShipRange(card.type, rogueShipStage(), old);
        const tier = modelRarity(added);
        if (tier < range.min || tier > range.max) return;
        // 客机在线状态可能先于出牌消息送达，此时舰队摘要已包含新舰。
        const expected = prior.filter(d => d.key !== msg.oldKey && d.key !== added.key);
        if (nf.length !== expected.length + 1 || expected.some(d => !nf.some(x => x.key === d.key))) return;
        if (added.category === 'submarine') {
          if (isReplacement(card)) {
            if (!subByKey('guest',msg.oldKey)) return;
            removeSub('guest',msg.oldKey,false);
          } else if (msg.oldKey) return;
          deployCardSub('guest', added, S.board);
        }
        removeRogueCard('guest', msg.cardId);
        S.enemyFleet = nf;
        if (added.key!=='yamato') addLog('对方使用了「' + meta.name + '」', 'is-system');
        S.game.ts = Date.now();
        saveHostGame();
        if (S.net) publishBattleState(S.game);
        renderAll();
        return;
      }
      if (local === 'depthTurn') {
        const def = B.fleetDef(msg.ship);
        if (!def || S.game.phase !== 'battle' || S.game.turn !== 'guest' ||
            msg.turnCount !== S.game.turnCount || !Array.isArray(msg.depthHits) ||
            !S.enemyFleet.some(d => d.key === msg.ship)) return;
        if (detonateFriendly('guest', def, msg.depthHits) && finishDepthLoss('guest')) return;
        applySubReports(msg.subReport);
        S.game.ts = Date.now();
        saveHostGame();
        if (S.net) publishBattleState(S.game);
        renderBattle();
        return;
      }
      if (refitLocked('guest') && !['shipMove', 'columbiaMove', 'columbiaRotate'].includes(local)) return;
      if (lateArrivalLocked(msg.ship)) return;
      if (local === 'shipMove' && B.rudderLocked(S.game, 'guest', msg.ship)) return;
      if (['woundedCharge', 'columbiaMove', 'columbiaRotate'].includes(local) &&
          B.rudderLocked(S.game, 'guest', 'columbia')) return;
      const shots = (msg.shots || []).map(cleanShot).filter(Boolean);
      shots.forEach(function (s) { S.game.shots.push(s); });
      B.applySurvival(S.game, shots);
      if (local === 'selfFire') {
        for (const sub of subList('host')) {
          strikeDecoy(sub,shots);
          if (shots.some(s => s.sunk && s.ship === sub.key)) removeSub('host',sub.key);
          else for (const hit of shots.filter(s=>s.hit && s.ship===sub.key && s.dmg>0)) damageBoat(sub,hit.dmg);
        }
      }
      if (local === 'depthCharge' && msg.charge) {
        S.game.seq = S.game.shots.length;
        const launcher=B.fleetDef(msg.ship);
        if (!depthWeapon(launcher) || !B.inBounds(msg.charge.r,msg.charge.c)) return;
        const {weapon,lock,origin}=msg.charge;
        if (resolveDepthWeapon('guest',launcher,msg.charge.r,msg.charge.c,weapon,lock,origin) && S.game.phase === 'over') return;
      }
      if (local === 'mogamiRefit') {
        if (msg.turnCount !== S.game.turnCount || !registerRefit('guest', msg.ship)) return;
      } else if (local === 'woundedCharge') {
        if (!S.game.columbiaActive) S.game.columbiaActive = { host: false, guest: false };
        S.game.columbiaActive.guest = true;
        if (msg.raider) {
          if (!S.game.raiders) S.game.raiders = { host: null, guest: null };
          S.game.raiders.guest = cleanRaider(msg.raider);
        }
        addCooldown('guest', msg.shipKey, 'woundedCharge');
      } else if (local === 'columbiaMove') {
        // 客机的哥伦比亚号在房主海域移动：房主更新 raider 坐标并同步。
        if (!S.game.raiders) S.game.raiders = { host: null, guest: null };
        const rd = S.game.raiders.guest;
        if (rd) {
          const nr = Math.max(0, Math.min(B.SIZE - 1, Number(msg.r)));
          const nc = Math.max(0, Math.min(B.SIZE - 1, Number(msg.c)));
          rd.r = nr;
          rd.c = nc;
          if (['h','v','u','l'].includes(msg.dir) && B.cellsOfShip({...rd,dir:msg.dir}).every(([r,c])=>B.inBounds(r,c))) rd.dir=msg.dir;
          rd.lastMovedAt = S.game.turnCount;
        }
        markAction('guest', 'skill');
        if (rd && visibleSurfaceRaids('guest').includes(rd))
          addLog('哥伦比亚号移动到 ' + B.coord(rd.r, rd.c), 'is-system');
        S.game.ts = Date.now();
        saveHostGame();
        if (S.net) publishBattleState(S.game);
        switchAfterSkill('guest');
        renderBattle();
        return;
      } else if (local === 'cabotPatrol') {
        if (msg.by!=='guest' || msg.ship!=='cabot' || actionUsed('guest','skill') ||
            !S.enemyFleet?.some(d=>d.key==='cabot') || !activateCabotAces('guest')) return;
        addCooldown('guest', msg.ship, 'cabotPatrol');
      } else if (local === 'luckyShip') {
        if (!S.game.luckyShip) S.game.luckyShip = { host: 0, guest: 0 };
        if (!S.game.luckyUses) S.game.luckyUses = { host: 0, guest: 0 };
        S.game.luckyShip.guest = (Number(S.game.luckyShip.guest) || 0) + 1;
        S.activeShip = msg.ship;
        S.game.luckyUses.guest = (Number(S.game.luckyUses.guest) || 0) + 1;
        addCooldown('guest', msg.ship, 'luckyShip');
      } else if (local === 'lastCrane') {
        if (!S.game.lastCrane) S.game.lastCrane = { host: null, guest: null };
        if (!S.game.lastCraneUses) S.game.lastCraneUses = { host: 0, guest: 0 };
        S.game.lastCrane.guest = { ship: msg.ship, ready: (Number(S.game.turnCount) || 0) + 2 };
        S.activeShip = msg.ship;
        S.game.lastCraneUses.guest = (Number(S.game.lastCraneUses.guest) || 0) + 1;
        addCooldown('guest', msg.ship, 'lastCrane');
      } else if (local === 'columbiaRotate') {
        if (!S.game.raiders) S.game.raiders = { host: null, guest: null };
        const rotRaid = S.game.raiders.guest;
        if (rotRaid && !rotRaid.expired && ['h', 'v', 'l', 'u'].indexOf(String(msg.dir)) >= 0) { rotRaid.dir = String(msg.dir); }
      } else if (local === 'columbiaHit') {
        if (!S.game.raiders) S.game.raiders = { host: null, guest: null };
        const hitRaid = S.game.raiders.host;
        if (hitRaid && !hitRaid.expired) {
          hitRaid.hp = Math.max(0, Number(msg.hp) || 0);
          if (hitRaid.hp <= 0 && !hitRaid.dying) {
            hitRaid.dying = true;
            hitRaid.until = afterAttackRounds(2);
            addLog('哥伦比亚号突入舰血量见底，仍能支撑 2 个友方回合', 'is-alert');
          }
          S.game.shots.push({ by: 'guest', r: Number(msg.r) || 0, c: Number(msg.c) || 0, hit: true, contact: true, sunk: false, ship: hitRaid.key, shipName: 'DD-661 哥伦比亚号', cells: null, allSunk: false, damage: (Number(hitRaid.maxHp) || 5) - hitRaid.hp, hp: hitRaid.hp, maxHp: Number(hitRaid.maxHp) || 5, dmg: Math.max(0, Number(msg.dmg) || 0), skill: msg.skill || '', action: 'skill', attacker: msg.ship || '', attackerName: '', base: 1, primary: true, actionId: 'raid-' + Date.now() });
          S.game.seq = S.game.shots.length;
        }
        addCooldown('guest', msg.ship, msg.skill || '');
      } else if (['unsinkable','fullRepair','deckRepair','escortFlight','aswPatrol'].includes(local)) {
        if (msg.turnCount != null && msg.turnCount !== S.game.turnCount) return;
        if (!registerCarrierSupport('guest', msg.ship, local, msg.target)) return;
        S.activeShip = msg.ship;
      } else if (local === 'survival') {
        if (!registerSurvival('guest', msg.ship)) return;
        S.activeShip = msg.ship;
      } else if (local === 'tigerEnd') {
        if (!S.game.tiger) S.game.tiger = { host: null, guest: null };
        if (!S.game.tigerUses) S.game.tigerUses = { host: 0, guest: 0 };
        S.game.tiger.guest = { ship: msg.ship, castAt: Number(msg.castAt) || 0 };
        S.game.tigerUses.guest = (Number(S.game.tigerUses.guest) || 0) + 1;
        S.activeShip = msg.ship;
        addCooldown('guest', msg.ship, 'tigerEnd');
      } else if (local === 'decoy') {
        if (!S.game.decoyUses) S.game.decoyUses = { host: 0, guest: 0 };
        S.game.decoyUses.guest = (Number(S.game.decoyUses.guest) || 0) + 1;
        const decoyCells = Array.isArray(msg.cells) ? msg.cells : [];
        if (decoyCells.length) exposeShip('guest', msg.ship, decoyCells);
        addCooldown('guest', msg.ship, 'decoy');
      } else if (local === 'homeBombard') {
        ensureShipStun();
        const targetKey = String(msg.target || '');
        const targetDef = (S.fleet || []).find(function (d) { return d.key === targetKey; });
        if (targetDef) {
          scheduleBombardStun('host',targetKey,S.game.sim ? afterAttackRounds(3) : Number(msg.until) || afterAttackRounds(3));
          S.game.bombardUses.guest = (Number(S.game.bombardUses.guest) || 0) + 1;
          addLog('波士顿号·本土轰炸：向地图外开炮，我方 ' + targetDef.name + ' 接下来 3 个回合无法行动', 'is-hit');
        }
        addCooldown('guest', msg.ship, 'homeBombard');
      } else if (local === 'gannet') {
        const def = B.fleetDef(msg.ship);
        if (!def?.skills.includes('gannet') || !Number.isInteger(msg.r) || !Number.isInteger(msg.c) ||
            !B.inBounds(msg.r,msg.c) || S.game.turn !== 'guest' || msg.turnCount !== S.game.turnCount ||
            !S.enemyFleet.some(d=>d.key===def.key) || sunkShipKeys('guest')[def.key] ||
            actionUsed('guest','skill') || isSkillCooling('guest',def.key,'gannet')) return;
        addCooldown('guest',def.key,'gannet');
        if (resolveGannet('guest',def,msg.r,msg.c)) return;
      } else if (local === 'smokeCover' || local === 'smokeEscape') {
        if (msg.by !== 'guest' || msg.turnCount !== S.game.turnCount ||
            !S.enemyFleet.some(d => d.key === msg.ship) || sunkShipKeys('guest')[msg.ship] ||
            !registerSmoke('guest',msg.ship,local)) return;
        if (local === 'smokeEscape') clearSmokeMarks('guest',msg.ship,Array.isArray(msg.misses) ? msg.misses : []);
      } else if (local === 'aswBeacon') {
        const def = B.fleetDef(msg.ship);
        const b = msg.buoy;
        if (!def?.skills.includes('aswBeacon') || !b || !B.inBounds(b.r,b.c) ||
            S.game.turn !== 'guest' || (msg.turnCount != null && msg.turnCount !== S.game.turnCount) ||
            !S.enemyFleet.some(d=>d.key===def.key) || actionUsed('guest','skill') ||
            isSkillCooling('guest',def.key,'aswBeacon') || skillLeft('guest',def,'aswBeacon') <= 0) return;
        placeBeacon('guest',def,b.r,b.c);
        addCooldown('guest', msg.ship, 'aswBeacon');
      } else if (local === 'shipMove') {
        // 客机的舰船在自家海域移动：舰位是客机私有的，房主只记消耗的行动点和“该舰已行动”
        const moveDef = B.fleetDef(msg.ship);
        if (!moveDef || movedShort('guest', msg.ship) || actedShips('guest')[msg.ship]) return;
        const fast = canFireAfterMove(moveDef, msg.distance, msg.retreat === true);
        if ((fast || msg.depthHits?.length) && msg.turnCount !== S.game.turnCount) return;
        const cost = fastMoveCost(moveDef, msg.distance);
        if (apOf('guest') < cost) return;
        if (moveDef.skills.includes('reservePlane')) carrierState(S.game,'guest',msg.ship).reserve = false;
        spendAp('guest', cost);
        const lost = detonateFriendly('guest', moveDef, msg.depthHits);
        applySubReports(msg.subReport);
        if (lost && finishDepthLoss('guest')) return;
        if (fast && !lost) actedShips('guest')['fast:' + msg.ship] = true;
        if (!lost && Array.isArray(msg.sonarContact) && moveDef.skills.includes('hunterSearch')) {
          for (const sub of subList('host')) if (msg.sonarContact.includes(sub.key)) sub.hunterUntil=S.game.turnCount+ROUND_TICKS+1;
        }
        if (Array.isArray(msg.sonarContact) && (moveDef.skills.includes('gearingSonar') || moveDef.skills.includes('hunterKiller'))) {
          for (const sub of subList('host')) if (msg.sonarContact.includes(sub.key)) sub.exposed = true;
        }
        // 对手（房主）此前用侦察机发现的这艘船，移动后作废（贴图消失，重新变为未发现）
        invalidateScoutReveal('guest', msg.ship);
        // 客人的船踩进房主的活跃侦察区 → 房主立刻发现这艘船（持续到该区失效）
        const wake = msg.caught?.wakeContact;
        if (Array.isArray(wake) && wake.length===2 && activeWakeCells('guest','tail').has(wake.join(','))) {
          reportWakeContact('guest',wake);
        }
        for (const update of msg.caught?.updates || []) {
          const z=activeScoutZones('host').find(z=>z.sensor && z.sensor===update.sensor &&
            z.r===update.r && z.c===update.c && z.at===update.at);
          if (z && Array.isArray(update.contacts)) {
            z.contacts=update.contacts;
            if (z.sensor==='support') verifyFakeWrecks(S.game,'host',{spotted:z.contacts});
          }
        }
        if (msg.caught && Array.isArray(msg.caught.cells) && Number(msg.caught.until) > 0) {
          const guestDef = B.fleetDef(msg.ship);
          addScoutSpottedRaw('host', msg.ship, guestDef ? guestDef.name : '', msg.caught.cells, Number(msg.caught.until));
        } else {
          removeScoutSpotted('host', msg.ship);   // 移出房主活跃侦察区 → 房主立刻失去这艘船的视野
        }
        addLog('对方移动了一艘舰船', 'is-system');
      } else if (msg.ship && msg.skill) {
        addCooldown('guest', msg.ship, msg.skill);
      }
      S.game.seq = S.game.shots.length;
      S.game.ts = Date.now();
      if (local !== 'shipMove') markAction('guest', 'skill');
      if (local !== 'shipMove' || !movedShort('guest', msg.ship)) switchAfterSkill('guest', ['shipMove', 'cabotPatrol', 'unsinkable', 'fullRepair', 'deckRepair', 'escortFlight', 'aswPatrol', 'aswBeacon', 'smokeCover', 'smokeEscape', 'gannet', 'mogamiRefit', 'depthCharge'].includes(local) ? msg.ship : (local === 'selfFire' ? (msg.ship || '') : undefined), false, local === 'shipMove');
      saveHostGame();
      if (S.net) publishBattleState(S.game);
      renderAll();
      return;
    }
    if (msg.action === 'diveReady') {
      if (S.role === 'guest') {
        S.actionPending = false;
        S.diveMovePending = true;
        S.subPreviewDir = ''; S.subMoveMode = true;
        const boat = selectedSub();
        if (boat?.exposed) {
          boat.exposed = false;
          boat.canMove = true;
        }
        renderBattle();
      }
      return;
    }
    if (msg.action === 'lobbyReady') {
      if (S.role === 'host') {
        S.guestLobbyReadyAck = true;
        if (S.guestPresence) S.guestPresence.lobbyReady = true;
        maybeStartDraft();
      }
      return;
    }
    if (msg.action === 'draft') {
      if (S.role === 'guest' && !S.drafted && S.game.phase === 'lobby') {
        S.game.battleEra = syncBattleEra(msg.battleEra);
        if (BATTLE_MODES.indexOf(msg.battleMode) >= 0) {
          S.battleMode = msg.battleMode;
          if (S.game) S.game.battleMode = msg.battleMode;
        }
        // 房主只有在双方都准备后才会发送 draft；收到即视为已确认准备。
        S.lobbyReady = true;
        beginDraft(true);
      }
      return;
    }
    if (msg.by !== otherSide()) return;
    if (S.game.phase !== 'battle') return;
    if (msg.action === 'rogueEffect') return receiveRogueEffect(msg);
    if (msg.action === 'rogueAir') { await handleRogueAirRequest(msg); return; }
    if (msg.action === 'rogueDraftPick') {
      if (S.role !== 'host' || S.game.turn !== 'guest') return;
      if (msg.turnCount != null && Number(msg.turnCount) !== Number(S.game.turnCount)) return;
      const rr = ensureRogueState();
      if (!rr.draft.guest) return;
      if (resolveRogueDraftPick('guest', msg.indices)) renderAll();
      return;
    }
    if (msg.action === 'finalDeclare') {
      if (S.role !== 'host' || S.game.turn !== 'guest') return;
      // 防重复：同一条终战宣告即使被重发/连点，也只结算一次。
      if (S.game.finalDeclarationUsed && S.game.finalDeclarationUsed.guest) return;
      const side = 'guest';
      const foe = 'host';
      const enemySunk = {};
      (S.game.shots || []).forEach(function (s) {
        if (s.by === side && s.sunk && s.ship) enemySunk[s.ship] = true;
      });
      const pool = [];
      (S.fleet || []).forEach(function (def) {
        if (enemySunk[def.key]) return;
        const skills = (def.skills || []).filter(function (k) {
          const sk = B.SKILLS[k];
          return sk && !sk.passive && !sk.auto && !sk.reaction &&
            !isSkillDisabled(foe, def.key, k);
        });
        skills.forEach(function (k) { pool.push({ ship: def.key, skill: k }); });
      });
      if (!S.game.disabled) S.game.disabled = { host: {}, guest: {} };
    if (!S.game.finalDeclarationUsed) S.game.finalDeclarationUsed = { host: false, guest: false };
      if (pool.length) {
        const picked = pool[Math.floor(Math.random() * pool.length)];
        scheduleDeclaration(foe,picked);
        const shipDef = B.fleetDef(picked.ship);
        const sk = B.SKILLS[picked.skill];
        addLog('密苏里号·终战宣告：永久禁用敌方 ' + (shipDef ? shipDef.name : '') +
          ' 的「' + (sk ? sk.name : picked.skill) + '」', 'is-system');
      }
      markAction(side, 'skill');
      addCooldown(side, 'missouri', 'finalDeclaration');
      if (!S.game.finalDeclarationUsed) S.game.finalDeclarationUsed = { host: false, guest: false };
      S.game.finalDeclarationUsed[side] = true;
      S.game.ts = Date.now();
      saveHostGame();
      if (S.net) publishBattleState(S.game);
      switchAfterSkill(side);
      renderBattle();
      return;
    }
    if (msg.action === 'heal') {
      if (S.game.sim || S.role !== 'host' || msg.by !== 'guest') return;
      repairShipDamage(msg.by, msg.ship, Math.max(0, Number(msg.amount) || 0));
      if (msg.refusedHealed) S.game.refusedHealed[msg.by] = true;
      S.game.ts = Date.now();
      saveHostGame();
      if (S.net) publishBattleState(S.game);
      renderBattle();
      return;
    }
    if (msg.action === 'repair') {
      if (S.role !== 'host' || S.game.turn !== msg.by) return;
      const def = B.fleetDef(msg.ship);
      if (!def) return;
      repairShipDamage(msg.by, msg.ship, Math.max(0, Number(msg.amount) || 0));
      markAction(msg.by, 'skill');
      (def.skills || []).forEach(function (k) {
        if (k === 'rapidRepair') return;
        const sk = B.SKILLS[k] || {};
        if (sk.passive || sk.auto) return;
        addCooldown(msg.by, msg.ship, k, 1);
      });
      addLog('约克城号发动快速抢修：补满血量，其他技能冷却 1 回合', 'is-system');
      switchAfterSkill(msg.by);
      return;
    }
    if (msg.action === 'ghostRedeploy') {
      if (S.role !== 'host') return;
      S.game.ghost[msg.by] = null;
      S.game.ts = Date.now();
      saveHostGame();
      if (S.net) publishBattleState(S.game);
      renderBattle();
      return;
    }
    if (msg.action === 'subPlace') {
      if (S.role !== 'host' || !msg.sub || (msg.epoch != null && msg.epoch !== S.game.epoch)) return;
      const sub = cleanSub(msg.sub);
      if (!sub || !S.fleet.some(d => d.category === 'submarine' && d.key === sub.key) ||
          subByKey('host',sub.key) || subLost('host',sub.key)) return;
      if (S.game.battleMode === 'rogue') {
        const fx = ensureRogueState().effects.host;
        if (fx.subKey && sub.key !== fx.subKey) return;
        fx.subKey = fx.subQueue?.shift() || '';
      }
      putSub('host',{...sub,owner:'host',boardSide:'guest'});
      S.game.ts = Date.now();
      saveHostGame();
      if (S.net) publishBattleState(S.game);
      renderBattle();
      return;
    }
    if (msg.action === 'subMove') {
      // 无论能不能执行都要回执，否则发起方会一直卡在“等待对方确认”
      const replySub = function (extra) {
        if (!S.net || !msg.from) return;
        S.net.publishResult(msg.from, Object.assign({ action: 'subResult', by: msg.by }, extra));
      };
      if (S.game.turn !== msg.by) { replySub({ invalid: true, reason: 'turn' }); return; }
      const sub = !msg.attacker && subList(msg.by).length === 1 ? S.subs[msg.by] : subByKey(msg.by,msg.attacker);
      if (!sub || !sub.canMove) { replySub({ invalid: true, reason: 'sub' }); return; }
      const r = Number(msg.r);
      const c = Number(msg.c);
      const dir = ['h','v','l','u'].includes(msg.subDir) ? msg.subDir : sub.dir;
      const legal = subLegalMoves(S.board, { ...sub, dir });
      if (!legal[r + ',' + c]) {
        replySub({ invalid: true, reason: 'cell', sub: sub });
        return;
      }
        const oldDir = sub.dir;
        sub.dir = dir;
        const travel = subTravelPath(S.board, sub, r, c, msg.by);
        recordSubTravel(sub, {...travel,oldDir});
        sub.sonar = subSonarResults(S.board, sub);
        if (travel.collision) {
          sub.exposed = true;
          addLog('反潜警报：对方潜艇航路撞上我方舰船，被迫暴露', 'is-alert');
        } else if (subAdjacentToShip(S.board, sub, msg.by)) {
          sub.exposed = true;
          addLog('反潜警报：对方潜艇在我方海域暴露，但仍可移动', 'is-alert');
        }
      if (S.role === 'host') {
        putSub(msg.by,sub);
        checkDepthCharges('host');
        // 潜艇移动不消耗技能点（只算“该舰本回合已行动”）
        switchAfterSkill(msg.by, sub.key, false, true);
      } else {
        putSub(msg.by,sub);
        replySub({ sub: sub });
        renderBattle();
      }
      return;
    }
    if (msg.action === 'subDepth') {
      if (S.role !== 'host' || S.game.turn !== msg.by) return;
      const targetSide = msg.target === 'guest' ? 'guest' : 'host';
      const sub = subByKey(targetSide,msg.key);
      if (!conventionalTarget(sub) || !subVisible(sub)) return;
      removeSub(targetSide,sub.key);
      markAction(msg.by, 'skill');
      addLog('反潜成功：击沉暴露的敌方潜艇', 'is-sunk');
      switchAfterSkill(msg.by);
      return;
    }
    if (msg.action === 'autoRadar') {
      if (!S.board || msg.by !== otherSide() || S.game.phase !== 'battle') return;
      const battle = battleMoveEnabled();
      const sources = radarShipsOf(msg.by).filter(d => !battle || d.key === msg.source);
      const cap = sources.reduce((total, d) => total + radarCountOf(d), 0);
      if (!cap) return;
      let radarResults;
      if (battle) {
        if (S.game.turn !== msg.by || (msg.turnCount != null && msg.turnCount !== S.game.turnCount) ||
            (msg.epoch != null && msg.epoch !== S.game.epoch)) return;
        const every = radarEveryOf(sources[0]);
        const turn = turnsStartedFor(msg.by);
        if (every ? turn % every !== 0 : turn !== 1) return;
        // 重发请求复用同一回合、同一部雷达的扫描结果。
        if (S.radarScanGame !== S.game.epoch || S.radarScanTurn !== S.game.turnCount || !S.radarScans) {
          S.radarScanGame = S.game.epoch;
          S.radarScanTurn = S.game.turnCount;
          S.radarScans = new Map();
        }
        if (!S.radarScans.has(msg.source)) {
          const cells = battleRadarCells(cap, S.board, msg.by, sources[0]);
          S.radarScans.set(msg.source, resolveRadarCells(S.board, cells, sources, msg.by));
        }
        radarResults = S.radarScans.get(msg.source);
      } else {
        if (!Array.isArray(msg.cells)) return;
        const cells = msg.cells.filter(p => Array.isArray(p) && B.inBounds(Number(p[0]), Number(p[1]))).slice(0, cap);
        radarResults = resolveRadarCells(S.board, cells, sources, msg.by);
      }
      if (S.net) S.net.publishResult(msg.from, {
        seq: Number(msg.seq) || 0, by: msg.by, action: 'autoRadar', radarResults
      });
      return;
    }
    if (S.game.turn !== msg.by) return;

    if (msg.action === 'end' || msg.action === 'dive' || msg.action === 'guard') {
      if (S.role !== 'host') return;
      if (msg.action === 'end') {
        reserveCatapultPlanes(msg.by);
        S.game.turn = msg.by === 'host' ? 'guest' : 'host';
        S.game.turnCount = (S.game.turnCount || 0) + 1;
        resetActions();
        refreshBuoys();
      } else if (msg.action === 'guard') {
        if (actionUsed(msg.by, 'skill')) return;
        ensureGuardState();
        const def = B.fleetDef(msg.attacker);
        if (!def || guardState(msg.by)) return;
        markAction(msg.by, 'skill');
        S.game.guardUses[msg.by].push(def.key);
        const cells = (msg.expose && msg.expose[0] && msg.expose[0].cells) || [];
        S.game.guard[msg.by] = {
          ship: def.key, until: (S.game.turnCount || 0) + GUARD_SPAN, damage: 0, cells: cells,
        };
        exposeShip(msg.by, def.key, cells);
        addCooldown(msg.by, def.key, 'johnston');
        addLog((msg.by === mySide() ? def.name : '对方') + ' 发动死战，位置暴露', 'is-system');
      } else if (msg.action === 'dive') {
        if (actionUsed(msg.by, 'skill')) return;
        ensureDiveState();
        const def = B.fleetDef(msg.attacker);
        const sub = subByKey(msg.by,msg.attacker);
        if (!def || !sub || sub.key !== def.key || !def.skills.includes('dive') || !sub.exposed ||
            !subMoveRangeOf(sub) || isDiving(msg.by, def.key) || skillLeft(msg.by,def,'dive') <= 0) return;
        sub.surfaceUntil = 0;
        sub.exposed = false;
        sub.canMove = true;
        sub.moved = true;
        sub.approx = false;
        markAction(msg.by, 'skill');
        addCooldown(msg.by, def.key, 'dive');
        S.game.diveUses[msg.by].push(def.key);
        if (S.net) S.net.publishShot(msg.from, { action: 'diveReady', by: msg.by });
        // 不切换回合，等客机完成下潜后的那一次移动。
      }
      refreshBuoys();
      S.game.ts = Date.now();
      saveHostGame();
      if (S.net) {
        publishBattleState(S.game);
        S.net.setHostState({ lobbyReady: S.lobbyReady, phase: S.game.phase, guestId: S.game.guestId || null, ready: true });
      }
      renderAll();
      // 客人结束回合 → 房主翻到自己的回合（或客人的第 6 回合）：立刻检查发牌
      rogueTurnTick();
      return;
    }

    if (!S.board) return;
    if (!B.inBounds(Number(msg.r), Number(msg.c))) return;
    if (msg.skill === 'airScoutJet' && (actedShips(msg.by)[msg.attacker] ||
        isSkillCooling(msg.by,msg.attacker,msg.skill) || !B.fleetDef(msg.attacker)?.skills.includes(msg.skill))) return;
    if (actionUsed(msg.by, msg.action === 'recon' ? 'recon' : 'skill') &&
        !(msg.action === 'skill' && freeDeckScout(msg.by,msg.attacker,msg.skill)) &&
        !freeHonorSkill(msg.by,msg.attacker,msg.skill)) return;

    // 重复指令：把上次的结算再发一遍，避免对方卡住
    if (msg.seq < S.game.seq) {
      const cached = S.results[msg.seq];
      if (cached && S.net) S.net.publishResult(msg.from, cached);
      return;
    }
    if (msg.seq !== S.game.seq) return;

    const r = Number(msg.r);
    let c = Number(msg.c);
    const action = msg.action === 'recon' ? 'recon' : 'skill';
    if (action === 'recon') {
      const res = B.resolveRecon(S.board, r, c);
      const contact = reconContactFor(mySide(), S.board, r, c, res.contact);
      const result = {
        seq: msg.seq, by: msg.by, r: r, c: c, action: 'recon',
        hit: false, contact: contact, sunk: false,
        ship: contact ? (res.ship || '') : '', shipName: contact ? (res.shipName || '') : '', cells: null,
        allSunk: false, damage: 0, hp: 0, maxHp: 0, dmg: 0, skill: '',
        scan: null, radar: null,
        attacker: msg.attacker || '', attackerName: msg.attackerName || '', base: 0,
      };
      if (collect) return result;
      S.results[msg.seq] = result;
      if (S.net) S.net.publishResult(msg.from, result);
      if (S.role === 'host') hostCommitResult(result);
      return;
    }

    const prior = S.game.shots.filter(function (s) { return s.by === msg.by; });
    if (lateArrivalLocked(msg.attacker)) return;
    const atkDef = B.fleetDef(msg.attacker) ||
      (S.enemyFleet || []).find(function (d) { return d.key === msg.attacker; }) ||
      (msg.skill && B.SKILLS[msg.skill]
        ? { key: msg.attacker, name: msg.attackerName || '舰艇', skills: [msg.skill], damage: Number(msg.base) || 1 }
        : null);
    if (refitLocked(msg.by)) return;
    if (movedShort(msg.by, msg.attacker) && (!atkDef || msg.skill !== atkDef.skill)) return;
    const known = atkDef ? battleSkills(msg.by, atkDef) : [];
    let skill = msg.skill && B.SKILLS[msg.skill] ? msg.skill : '';
    if (!skill && atkDef) {
      skill = known[0] || '';
    }
    if ((skill === 'mogamiHeavyGun' || skill === 'mogamiGun') && !known.includes(skill)) return;
    if (skill === 'taranto' && (!known.includes(skill) || skillLeft(msg.by, atkDef, skill) <= 0)) return;
    const base = atkDef ? atkDef.damage : (Number(msg.base) || 1);

    if (B.SKILLS[skill]?.subTool) {
      if (!subByKey(msg.by,msg.attacker)) return;
      const data = resolveSubTool(S.board,msg.by,skill,r,c,msg.attacker);
      const result = {seq:msg.seq,by:msg.by,attacker:msg.attacker,skill,subTool:true,data,invalid:!data,at:S.game.turnCount};
      if (collect) return result;
      if (S.net) S.net.publishResult(msg.from,result);
      if (S.role === 'host') hostCommitResult(result);
      return;
    }
    if (isVolleySkill(skill)) {
      if (B.SKILLS[skill].missile && !known.includes(skill)) return;
      if (B.SKILLS[skill].missile && missileFilter(msg.by,msg.attacker,skill,[r,c],msg.missileWindow)?.(r,c)===false) return;
      // 舰炮射程兜底：客人已经本地校验过，这里只防越界（越界就把目标列夹回射程内）
      if (!collect && S.results[msg.seq]?.by === msg.by) {
        if (S.net) S.net.publishResult(msg.from,S.results[msg.seq]);
        return;
      }
      if (S.coverPending?.seq === msg.seq && S.coverPending.epoch === S.game.epoch) return;
      if (skill === 'deckGun') {
        if (!known.includes(skill) || !subTargetOk(subByKey(msg.by,msg.attacker),skill,r,c)) return;
      } else if ((B.SKILLS[skill] || {}).gun) {
        const range = gunRangeOf(msg.attacker || '', skill, !!msg.forward,msg.by,flagRangeMark(msg.by,msg.attacker,r,c));
        if ((skill === 'stLouisGun' || skill==='desmoinesGun') && msg.branch) {
          if (skill==='desmoinesGun' && (msg.attacker!=='desmoines' || !fireFirstReady(msg.by))) return;
          const second = splitPoint(msg.branch);
          if (!known.includes(skill) || !second || !B.inBounds(...second) ||
              !gunDepthOk(msg.by,c,range) || !gunDepthOk(msg.by,second[1],gunRangeOf(msg.attacker,skill,!!msg.forward,msg.by,flagRangeMark(msg.by,msg.attacker,...second)))) return;
        }
        c = clampGunColumn(msg.by, c, range);
      }
      const pending = {seq:msg.seq,epoch:S.game.epoch};
      S.coverPending = pending;
      let shots, patrol, terrier;
      try {
        if (B.SKILLS[skill].missile) {
          const selected = await selectMissileTarget(S.board,prior,mySide(),msg);
          if (S.game.phase !== 'battle' || S.game.epoch !== pending.epoch || S.game.seq !== msg.seq) return;
          shots = missileVolley(S.board,[r,c],prior,msg.attacker,atkDef.name,skill,mySide(),selected,msg.missileWindow);
        } else {
          const targets = strikeTargets(skill, [r,c],msg.branch);
          if (targets) terrier=await askTerrier(mySide(),skill,targets);
          await askSanshikiAsync(mySide(), skill, targets);
          shots = await defendVolley(S.board, [r, c], prior,
            msg.attacker || '', (atkDef && atkDef.name) || msg.attackerName || '', skill, mySide(), patrol,
            !!msg.forward, !!msg.supportSpread, msg.gunOrders, msg.branch, null, terrier);
        }
      } finally {
        if (S.coverPending === pending) S.coverPending = null;
      }
      if (S.game.epoch !== pending.epoch || S.game.seq !== msg.seq) return;
      commitTerrier(mySide(),terrier);
      shots.forEach(function (s) {
        s.by = msg.by;
        const filtered = applyDiveToResult(s, S.board, mySide(), s.r, s.c);
        Object.keys(filtered).forEach(function (k) { s[k] = filtered[k]; });
        const guarded = applyGuardToResult(s, mySide(), s.r, s.c);
        Object.keys(guarded).forEach(function (k) { s[k] = guarded[k]; });
      });
      const result = {
        seq: msg.seq, by: msg.by, action: 'skill', skill: skill,
        shots: shots, allSunk: shots.some(function (s) { return s.allSunk; }),
        guardDamage: shots.reduce(function (a, s) { return a + (Number(s.guardDamage) || 0); }, 0),
        attacker: msg.attacker || '', attackerName: (atkDef && atkDef.name) || '',
        stun: skill === 'doolittleRaid',
        airPatrolUsed: patrol, terrier,
        subApprox: isSubTorpedoSkill(skill) && !guidedShot({skill,attacker:msg.attacker}),
        refused: shots.some(function (s) { return s.refused; }),
        ghost: shots.some(function (s) { return s.ghost; }),
        fightMary: shots.some(function (s) { return s.fightMary; }),
        ghostState: S.game.ghost ? S.game.ghost[mySide()] : null,
        // 灰色幽灵只能用一次：这个标记必须跟结果一起回给房主，否则房主的快照会把客机的
        // ghostUsed 重置成 false，企业号第二次被击沉时又会触发复活。
        ghostUsed: !!(S.game.ghostUsed && S.game.ghostUsed[mySide()]),
        fakeSunk: (S.game.fakeSunk && S.game.fakeSunk[mySide()]) || [],
        luckyUsed: !!S.luckyUsedInShot,
        freeAction: !!msg.freeAction,
      };
      if (result.stun && !collect) {
      S.game.stun[mySide()] = true;
      scheduleDoolittleSkip(mySide());
    }
      if (collect) return result;
      S.results[msg.seq] = result;
      if (S.net) S.net.publishResult(msg.from, result);
      if (S.role === 'host') hostCommitResult(result);
      return;
    }

    if ((B.SKILLS[skill] || {}).scout) {
      // 反应弹窗期间可能重发指令，一次出击只询问、结算一次。
      const id = [S.game.epoch, S.game.turnCount, msg.by, msg.seq, msg.attacker, skill, r, c].join('/');
      if (S.scoutRequest === id) {
        const cached = S.results[msg.seq];
        if (cached && cached.scoutId === id && S.net) S.net.publishResult(msg.from, cached);
        return;
      }
      S.scoutRequest = id;
      const side = mySide();
      const sortie = prepareScoutFlight(S.board, prior, atkDef, skill, r, c, side,msg.branch,earlier);
      const patrol = sortie.canReact && await askAirPatrolAsync(side, skill, sortie.targets);
      if (sortie.canReact) await askSanshikiAsync(side, skill, sortie.targets);
      if (S.game.phase !== 'battle' || S.game.turn !== msg.by || S.game.seq !== msg.seq) return;
      const flight = sortie.resolve(patrol,sortie.canReact && await askTerrier(side,skill,sortie.targets));
      const zones = flight.zones;
      logScoutLoss(flight.lost,false,flight);
      const report = { scoutFlight: true, scoutId: id, scoutLost: flight.lost, cabot:flight.cabot,response:flight.response,
        airPatrolUsed: patrol, terrier:flight.terrier, scoutSanshiki: sanshikiActive(side) };
      if (!B.SKILLS[skill].sensor && (!battleMoveEnabled() || B.SKILLS[skill].instantSearch) && zones.length) {
        // 瞬时搜索和休闲模式侦察只记录当次结果。
        const shots = casualScoutShots(S.board, zones, prior,
          msg.attacker || '', (atkDef && atkDef.name) || msg.attackerName || '', skill);
        shots.forEach(function (s2) {
          s2.by = msg.by;
          s2.contact = reconContactFor(mySide(), S.board, s2.r, s2.c, s2.contact);
          if (!s2.contact) { s2.ship = ''; s2.shipName = ''; s2.cells = null; }
        });
        const result = {
          seq: msg.seq, by: msg.by, action: 'skill', skill: skill,
          ...report, shots: shots, allSunk: false, guardDamage: 0,
          attacker: msg.attacker || '', attackerName: (atkDef && atkDef.name) || '',
        };
        if (collect) return result;
      S.results[msg.seq] = result;
        if (S.net) S.net.publishResult(msg.from, result);
        if (S.role === 'host') hostCommitResult(result);
        return;
      }
      const zset = {};
      zones.filter(z=>!z.sensor).forEach(z => z.cells.forEach(p => { zset[p[0] + ',' + p[1]] = true; }));
      const spotted = [];
      (S.board || []).forEach(function (sh) {
        if (!sh || sh.ghost) return;
        const cs = B.cellsOfShip(sh);
        if (cs.some(function (p) { return zset[p[0] + ',' + p[1]]; })) {
          spotted.push({ ship: sh.key, shipName: sh.name || '', cells: cs });
        }
      });
      const result = {
        seq: msg.seq, by: msg.by, action: 'skill', skill: skill,
        ...report, shots: [], scoutZone: zones[0], scoutZones: zones, scoutSpotted: spotted,
        allSunk: false, guardDamage: 0,
        attacker: msg.attacker || '', attackerName: (atkDef && atkDef.name) || '',
      };
      if (collect) return result;
      S.results[msg.seq] = result;
      if (S.net) S.net.publishResult(msg.from, result);
      if (S.role === 'host') hostCommitResult(result);
      return;
    }

    if (isTorpedoSkillKey(skill) || skill === 'precise') {
      if (isSubTorpedoSkill(skill) && !canFireSub(msg.by,atkDef,skill)) return;
      if (isSubTorpedoSkill(skill) && !subByKey(msg.by,msg.attacker)) return;
      const built = buildTorpedoShots(S.board, skill, msg.branch || '', [r, c], prior,
        msg.attacker || '', (atkDef && atkDef.name) || msg.attackerName || '', msg.by, msg.entryRow);
      if (built.invalid) {
        const invalid = {
          seq: msg.seq, by: msg.by, r: r, c: c, action: 'skill', skill: skill,
          invalid: true, shots: [], allSunk: false,
          attacker: msg.attacker || '', attackerName: (atkDef && atkDef.name) || '',
        };
        if (collect) return invalid;
        if (S.net) S.net.publishResult(msg.from, invalid);
        if (S.role === 'host') hostCommitResult(invalid);
        return;
      }
      built.shots.forEach(function (s) {
        s.by = msg.by;
        const filtered = applyDiveToResult(s, S.board, mySide(), s.r, s.c);
        Object.keys(filtered).forEach(function (k) { s[k] = filtered[k]; });
        const guarded = applyGuardToResult(s, mySide(), s.r, s.c);
        Object.keys(guarded).forEach(function (k) { s[k] = guarded[k]; });
      });
      const result = {
        seq: msg.seq, by: msg.by, action: 'skill', skill: skill,
        subDetected: !!subByKey(msg.by,msg.attacker)?.exposed && isSubTorpedoSkill(skill),
        shots: built.shots, allSunk: built.shots.some(function (s) { return s.allSunk; }),
        guardDamage: built.shots.reduce(function (a, s) { return a + (Number(s.guardDamage) || 0); }, 0),
        expose: msg.expose || [],
        attacker: msg.attacker || '', attackerName: (atkDef && atkDef.name) || '',
        refused: built.shots.some(function (s) { return s.refused; }),
        ghost: built.shots.some(function (s) { return s.ghost; }),
        fightMary: built.shots.some(function (s) { return s.fightMary; }),
        ghostState: S.game.ghost ? S.game.ghost[mySide()] : null,
        ghostUsed: !!(S.game.ghostUsed && S.game.ghostUsed[mySide()]),
        fakeSunk: (S.game.fakeSunk && S.game.fakeSunk[mySide()]) || [],
        luckyUsed: !!S.luckyUsedInShot,
        freeAction: !!msg.freeAction,
      };
      if (collect) return result;
      S.results[msg.seq] = result;
      if (S.net) S.net.publishResult(msg.from, result);
      if (S.role === 'host') hostCommitResult(result);
      return;
    }

    const taunt = guardTauntPoint(mySide());
    const tr = taunt ? taunt[0] : r;
    const tc = taunt ? taunt[1] : c;
    B.setAttackContext(msg.attacker);
    let res = applyGrayGhost(
      B.resolveShot(S.board, tr, tc, prior, skill, base), S.board, mySide());
    let filtered = applyDiveToResult(res, S.board, mySide(), tr, tc);
    filtered = applyGuardToResult(filtered, mySide(), tr, tc);
    const result = {
      seq: msg.seq, by: msg.by, r: tr, c: tc, action: 'skill',
      hit: filtered.hit, contact: !!filtered.contact, sunk: filtered.sunk,
      refused: !!filtered.refused, ghost: !!filtered.ghost,
      ship: filtered.ship, shipName: filtered.shipName,
      cells: filtered.cells, allSunk: filtered.allSunk,
      damage: filtered.damage, hp: filtered.hp, maxHp: filtered.maxHp,
      skill: res.skill, dmg: filtered.dmg, scan: filtered.scan, radar: filtered.radar,
      guardDamage: filtered.guardDamage || 0,
      guardBlocked: !!filtered.guardBlocked,
      attacker: msg.attacker || '', attackerName: (atkDef && atkDef.name) || msg.attackerName || '',
      ghostState: S.game.ghost ? S.game.ghost[mySide()] : null,
      ghostUsed: !!(S.game.ghostUsed && S.game.ghostUsed[mySide()]),
      base: base,
    };
    applyCarrierDefenses([result], S.board, prior, mySide());
    if (collect) return result;
      S.results[msg.seq] = result;
    // 注意：用 msg.from（射手的设备 id）回信；msg.by 只是 'host'/'guest' 阵营标签
    if (S.net) S.net.publishResult(msg.from, result);

    if (S.role === 'host') hostCommitResult(result);
  }

  function hostCommitResult(res) {
    if (!S.settling && (S.mode !== 'online' || S.role !== 'host')) return;
    if (S.game.phase !== 'battle') return;
    if (res.by !== S.game.turn) return;
    if (res.action === 'rogueAir') { rogueCommitAirResult(res); return; }
    if (res.subTool) {
      const sub = subByKey(res.by,res.attacker);
      const def = sub && B.fleetDef(sub.key);
      if (!def || res.invalid || res.at !== S.game.turnCount || actionUsed(res.by,'skill') ||
          !B.SKILLS[res.skill]?.subTool || sub.key !== res.attacker || !res.data ||
          !battleSkills(res.by,def).includes(res.skill) || skillLeft(res.by,def,res.skill) <= 0 ||
          isSkillCooling(res.by,def.key,res.skill) || !subTargetOk(sub,res.skill,res.data.r,res.data.c)) return;
      commitSubTool(res.by,res.skill,res.data,res.attacker);
      return;
    }
    if (res.invalid && isTorpedoSkillKey(res.skill)) return;
    if (isSubTorpedoSkill(res.skill) && !canFireSub(res.by,B.fleetDef(res.attacker),res.skill)) return;

    // 侦察机：结果没有炮弹记录，只登记“持续侦察区”与此刻抓到的舰船
    if (res.skill === 'airScoutJet' && (actedShips(res.by)[res.attacker] ||
        isSkillCooling(res.by,res.attacker,res.skill))) return;
    if (res.scoutZone || Array.isArray(res.scoutZones)) {
      if (actionUsed(res.by, 'skill') && !freeDeckScout(res.by,res.attacker,res.skill) && !craneReady(res.by,res.attacker)) return;
      const next = cloneGame(S.game);
      if (!next.scoutSpotted) next.scoutSpotted = { host: [], guest: [] };
      if (!next.scoutSpotted[res.by]) next.scoutSpotted[res.by] = [];
      const tc = Number(next.turnCount) || 0;
      recordScoutUse(next, res.by, res.attacker, res.skill);
      recordMultiScout(next,res.by,res.attacker,res.scoutSpotted || []);
      storeScoutZones(next, res.by, res.scoutZones || [res.scoutZone], res.attacker);
      verifyFakeWrecks(next,res.by,{spotted:res.scoutSpotted});
      (res.scoutSpotted || []).forEach(function (x) {
        if (!x || !x.ship) return;
        const list = next.scoutSpotted[res.by];
        const prev = list.find(function (y) { return y && y.ship === x.ship; });
        const until = tc + SCOUT_ZONE_TURNS;
        if (prev) {
          prev.until = Math.max(Number(prev.until) || 0, until);
          prev.cells = x.cells;
          prev.shipName = x.shipName || prev.shipName || '';
        } else {
          list.push({ ship: x.ship, shipName: x.shipName || '', cells: x.cells, until: until });
        }
      });
      // 注意：不要再改 seq —— 全协议里 seq 恒等于 shots.length（normalizeGame 也会强制 seq = shots.length），
      // 侦察区结果不产生炮弹，seq 保持原样；否则客人的 seq 会与房主对不上，下一发炮击会被静默丢弃。
      next.ts = Date.now();
      applyGame(next);
      settleDeckScout(res.by,res.attacker,res.skill,!!(res.scoutZones?.length || res.scoutZone));
      addGunCooldown(res.by, res.attacker || '', res.skill || '', []);
      refreshCooldowns('host');
      refreshCooldowns('guest');
      refreshBuoys();
      S.game.ts = Date.now();
      saveHostGame();
      if (!S.settling && S.net) {
        publishBattleState(S.game);
        S.net.setHostState({ lobbyReady: S.lobbyReady, phase: S.game.phase, guestId: S.game.guestId || null, ready: true });
      }
      renderAll();
      return;
    }

    const resultShots = (res.shots && res.shots.length) ? res.shots : [res];
    const lastLocal = S.game.shots[S.game.shots.length - 1];
    const alreadyApplied = res.seq === S.game.seq - 1 && !!lastLocal &&
      lastLocal.by === res.by &&
      ((resultShots.length && lastLocal.actionId &&
        resultShots.some(function (s) { return s.actionId === lastLocal.actionId; })) ||
        (!resultShots.length && lastLocal.action === 'recon' &&
          lastLocal.r === res.r && lastLocal.c === res.c));
    if (res.seq !== S.game.seq && !alreadyApplied) {
      if (res.seq < S.game.seq && S.net) publishBattleState(S.game);
      return;
    }

    const list = resultShots;
    const shots = list.map(cleanShot).filter(Boolean);
    shots.forEach(function (s) { if (S.game.sim || B.rudderHit(s)) s.at = S.game.turnCount; });
    if (shots[0] && shots[0].skill === 'taranto') shots.forEach(s => { s.at = S.game.turnCount; });
    if (shots.length && shots[0].skill === 'pearlHarbor') shots[0].at = S.game.turnCount;
    if (!shots.length) return;
    const repeatRaid = shots[0].skill === 'taranto' && B.tarantoReady(S.game, res.by);
    if (shots[0].skill === 'taranto' && (shots[0].attacker !== 'illustrious' ||
        (!repeatRaid && skillUsedCount(res.by, 'illustrious', 'taranto')))) return;
    const deckScout = shots[0].scout && shots[0].skill === 'airScoutJet';
    if (actionUsed(res.by, shots[0].action) && !res.freeAction && !repeatRaid && !craneReady(res.by,shots[0].attacker) &&
        !(deckScout && freeDeckScout(res.by,shots[0].attacker,shots[0].skill))) return;
    const next = cloneGame(S.game);
    if (!alreadyApplied) {
      shots.forEach(function (s) { next.shots.push(s); });
    } else {
      shots.forEach(function (s) {
        const idx = next.shots.findIndex(function (x) {
          return x.actionId && s.actionId && x.actionId === s.actionId;
        });
        if (idx >= 0) next.shots[idx] = s;
      });
    }
    finishSortie(next, res.by, shots);
    verifyFakeWrecks(next,res.by,{shots});
    B.applySurvival(next, shots);
    next.seq = next.shots.length;
    if (!next.subs) next.subs = { host: null, guest: null };
    if (!next.sim && res.stun) {
      if (!next.stun) next.stun = { host: false, guest: false };
      next.stun[res.by === 'host' ? 'guest' : 'host'] = true;
    }
    applyGame(next);
    if (!S.game.sim && sideFleetDefeated(res.by === 'host' ? 'guest' : 'host')) {
      S.game.phase = 'over';
      S.game.winner = res.by;
    }
    if (deckScout) {
      settleDeckScout(res.by,shots[0].attacker,shots[0].skill,true);
    } else if (res.freeAction) {
      S.game.fightMary[res.by] = false;
    } else if (!repeatRaid && !craneReady(res.by,shots[0].attacker)) {
      markAction(res.by, shots[0].action);
    }
    // 使用技能后该舰本回合不能再移动（塔兰托连击仍在进行时除外）
    if (shots[0].action === 'skill' && !repeatRaid && !deckScout) {
      const atkKey = shots[0].attacker || res.attacker;
      if (atkKey) markShipActedAfterSkill(res.by, atkKey);
    }
    if (shots[0].action === 'skill' && shots[0].attacker) addGunCooldown(res.by, shots[0].attacker, shots[0].skill, shots);
    const firingSub = subByKey(res.by,res.attacker);
    if (firingSub && (isSubTorpedoSkill(res.skill) || isVolleySkill(res.skill))) {
      if (res.subDetected) firingSub.exposed = true;
      subAttack(firingSub, res.skill, shots);
    }
    const surrendered = checkMissouriSurrender();
    if (res.guardDamage) addGuardDamage(res.by === 'host' ? 'guest' : 'host', res.guardDamage);
    if (res.expose && res.expose.length) {
      res.expose.forEach(function (x) { exposeShip(res.by, x.ship, x.cells); });
    }
    refreshCooldowns('host');
    refreshCooldowns('guest');
    refreshBuoys(); // 房主结算完再广播：保证快照里不会留下已到期的浮标
    S.game.ts = Date.now();
    saveHostGame();
    if (!S.settling && S.net) {
      publishBattleState(S.game);
      S.net.setHostState({ lobbyReady: S.lobbyReady,
        phase: S.game.phase,
        guestId: S.game.guestId || null,
        ready: true,
      });
    }
    // 结算里可能已经换手（turn/turnCount 变了），必须重绘：
    // 否则房主的回合条、结束回合按钮和浮标贴图都会停在上一手。
    renderAll();
  }

  /* ---------------- 联机：快照同步 ---------------- */

  function onStateMessage(msg) {
    if (S.mode !== 'online') return;
    const next = normalizeGame(msg);
    if (next.epoch === S.game.epoch && (S.game.conceded || (S.concession && next.phase === 'battle'))) return;
    if (S.game.sim && next.epoch === S.game.epoch && next.phase === 'battle') {
      if (S.role === 'host' || next.turnCount < (S.game.turnCount || 0)) return;
      if (next.turnCount === S.game.turnCount) {
        if ((next.sim?.revision || 0) < (S.game.sim.revision || 0)) return;
        if (S.game.sim.stage==='revenge' || (S.game.sim.stage==='fire' && next.sim?.stage!=='revenge') ||
            (S.game.sim.stage==='move' && next.sim?.stage!=='fire')) return;
        if (S.game.sim.guest && !next.sim?.guest) return;
      }
    }
    if (!next.hostId) return;
    if (S.role === 'guest' && next.drafting && !S.drafted) {
      if (next.epoch < S.game.epoch || (S.hostPresence && next.hostId !== S.hostPresence.id)) return;
      S.game.battleEra = syncBattleEra(next.battleEra);
      S.lobbyReady = true;
      // 先采用房主快照里的模式再抽船：避免客人首页选的是另一种模式、按错误编成抽卡
      S.battleMode = next.battleMode;
      if (S.game) S.game.battleMode = next.battleMode;
      beginDraft(true);
      return;
    }
    // 去重必须把“回合/回合数”也算进来：像杜立特空袭跳过一个回合这种只有
    // turn/turnCount 变化的快照，不能因为 ts 相同就被当成重复消息丢掉。
    if (next.epoch === S.game.epoch && next.seq === S.game.seq &&
      next.ts === S.game.ts && next.phase === S.game.phase && next.sim?.revision === S.game.sim?.revision &&
      next.turn === S.game.turn && next.turnCount === S.game.turnCount) return;

    if (S.role === 'host') {
      if (next.hostId !== S.selfId) return;
      if (next.ts < S.game.ts) return;
      if (next.epoch < S.game.epoch) return;
      if (next.epoch === S.game.epoch && next.seq < S.game.seq) return;

      applyGame(next);
      saveHostGame();
      if (next.phase === 'battle' || next.phase === 'over') {
        S.ready = true;
        startStateHeartbeat();
      } else {
        stopStateHeartbeat();
      }
      if (next.phase !== 'lobby' && !S.board) {
        toast('本机没有这个房间的布阵记录，无法继续（可重开一局）', true);
      }
      if (S.net) {
        S.net.setHostState({ lobbyReady: S.lobbyReady,
          phase: next.phase,
          guestId: next.guestId || null,
          ready: next.phase === 'battle' || next.phase === 'over' ? true : S.ready,
        });
      }
      if (next.phase === 'lobby') setScreen('place');
      else setScreen('battle');
      renderAll();
      return;
    }

    // 客人：以房主快照为准
    if (S.hostPresence && next.hostId !== S.hostPresence.id) return;
    if (next.epoch < S.game.epoch) return;
    if (next.epoch === S.game.epoch && !next.conceded) {
      if (next.seq < S.game.seq) return;
      if (next.ts < S.game.ts && !(S.game.sim && (next.turnCount > S.game.turnCount ||
          next.sim?.stage !== S.game.sim.stage || next.sim?.revision > (S.game.sim.revision || 0) || next.phase === 'over'))) return;
    }

    applyGame(next);
    if (next.sim && S.game === next) guestStage();

    if (next.phase === 'lobby') {
      if (next.drafting) {
        // 抽卡阶段中的快照（房主 beginDraft 时广播的）：不能把客人本地已经开始的抽卡状态冲掉，
        // 否则抽完卡会被打回“准备”界面、又要再准备一次。
        setScreen('place');
        renderAll();
        return;
      }
      // 房主重开一局 → 客人也重新抽一支舰队
      if (next.epoch > S.fleetEpoch || !S.fleet || !S.fleet.length) {
        S.fleet = newPlayerFleet();
        S.fleetEpoch = next.epoch;
        S.board = null;
        S.activeShip = null;
        S.selKey = firstUnplaced();
        clearBoard(S.code, 'guest');
        saveFleet();
      }
      S.ready = false;
    S.lobbyReady = false;
    S.drafted = false;
    S.guestLobbyReadyAck = false;
      if (S.net) {
        S.net.setGuestState({ lobbyReady: S.lobbyReady,
          ready: false,
          boardHash: S.board ? B.hash(S.board) : '',
          fleet: fleetSummary(S.fleet),
        });
      }
      setScreen('place');
    } else {
      S.ready = true;
      if (!S.board) toast('本机没有你的布阵记录，对局无法继续', true);
      setScreen('battle');
    }
    renderAll();
  }

  /* ---------------- 离开 ---------------- */

  function goHome(force) {
    if (!force && S.screen === 'battle' && S.game.phase === 'battle') {
      if (!window.confirm('对局还没结束，确定离开吗？')) return;
    }
    clearTimers();
    stopGacha();
    if (S.role === 'host' && S.code) clearHostGame(S.code);
    if (S.net) {
      const net = S.net;
      S.net = null;
      net.disconnect().catch(function () {});
    }
    S.mode = null;
    S.role = null;
    S.code = '';
    S.game = blankGame();
    S.testMode = false;
    S.board = null;
    S.fleet = [];
    S.enemyFleet = [];
    S.fleetEpoch = 0;
    S.aiBoard = null;
    S.aiQueue = [];
    S.hostPresence = null;
    S.guestPresence = null;
    S.joined = false;
    S.ready = false;
    S.lobbyReady = false;
    S.drafted = false;
    S.guestLobbyReadyAck = false;
    S.selKey = 'carrier';
    S.dir = 'h';
    S.hover = null;
    S.pending = null;
    S.armedSkill = null;
    S.activeShip = null;
    S.lastShot = null;
    S.log = [];
    S.loggedSeq = 0;
    S.results = {};
    S.scoutRequest = null;
    S.lastScoutReport = null;
    resetRogueUi();
    S.overShown = false;
    ['createDialog', 'joinDialog', 'rulesDialog', 'overDialog'].forEach(closeDialog);
    setUrl(null);
    setConn('idle');
    setScreen('home');
    renderAll();
  }

  /* ---------------- 渲染入口 ---------------- */

  function formatBuildTime(raw) {
    const s = String(raw || '');
    if (/^\d{12,14}$/.test(s)) {
      return s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8) +
        ' ' + s.slice(8, 10) + ':' + s.slice(10, 12);
    }
    return s ? s.slice(0, 12) : '';
  }

  /** 当前对局是不是“对战模式”（全舰可移动、有行动点）。休闲模式 = 旧玩法，只有潜艇能移动。 */
  function battleMoveEnabled() {
    return !(S.game && S.game.battleMode === 'casual');
  }

  /** 把任意输入归一成合法的对战模式；缺省/未知 → battle（保持旧行为）。 */
  function normBattleMode(v) {
    return v === 'casual' ? 'casual' : v === 'rogue' ? 'rogue' : 'battle';
  }

  /** 当前选中的是不是肉鸽对战（临时独立模式；移动/行动点等暂与对战模式一致）。 */
  function isRogueMode() {
    return normBattleMode(S.battleMode) === 'rogue';
  }

  /** 肉鸽开局编成的说明文字（跟着 B.ROGUE.startFleet 自动变，不写死数字）。 */
  function rogueStartText() {
    const cfg = (B.ROGUE && B.ROGUE.startFleet) || null;
    if (!cfg) return '';
    const counts = {};
    (cfg.slots || []).forEach(function (c) { counts[c] = (counts[c] || 0) + 1; });
    return Object.keys(counts).map(function (c) {
      const meta = (B.SHIP_CATEGORIES || []).find(function (x) { return x.key === c; }) || {};
      return counts[c] + ' 艘' + (meta.name || c);
    }).join(' + ');
  }

  /** 技能描述：有模式区分的技能（descByMode）按当前模式（或指定模式）取对应文案。 */
  function battleSkillDesc(def, sk) {
    if (def?.key==='desmoines' && sk===B.SKILLS.desmoinesGun && fireFirstReady(mySide()))
      return '火力至上已就绪，选择两个不同格子，各发射 5 发炮弹。'+skillDescFor(matchSkill(def,sk)).replace('6 发炮弹，','');
    if (def?.key==='richelieu' && sk===B.SKILLS.richelieuGun) {
      if (modernized(mySide())) return skillDescFor(sk).replace('4 发炮弹','5 发炮弹');
      return skillDescFor(sk).replace('每发 2–3 伤','每发 1–2 伤（半成品）');
    }
    if (def?.key==='vanguard' && sk===B.SKILLS.vanguardGun) return skillDescFor(sk).replace('每发 2 伤','每发 '+(2+(battleships(mySide()).unfired||0))+' 伤');
    if (sk===B.SKILLS.nightRam) return '选择敌方交界线附近的高亮格，移动阶段先突入，再免费移动。敌方水面舰在 6 格内可见本舰。未撞中时以后每回合可消耗行动点继续移动。撞中首艘敌舰造成 3 伤，自损 1 点后返回，攻击技能冷却永久增加 1 回合。';
    const change = B.pearlHarborModifier(S.game, mySide(), sk);
    let desc = skillDescFor(matchSkill(def, sk)) + (change ? '（偷袭珍珠港：每架伤害 ' + (change > 0 ? '+1' : '−1') + '）' : '');
    if (sk.gun && oldFleetBonus(mySide(),def)) desc=desc.replace(/散布 0–(\d+) 格/,(_,n)=>'散布 0–'+Math.max(0,n-1)+' 格（后无畏舰时代）');
    if (def?.key==='nassau' && nightPenalty(mySide(),def.key,sk))
      return desc.replace(/冷却\s*\d+\s*(?:个自己的)?回合/,'冷却 '+(sk.cooldown+1)+' 回合（黑夜撞击）');
    if (def?.category==='submarine') {
      const key=def.skills.find(k=>B.SKILLS[k]===sk);
      if (sk===B.SKILLS.subPing) return '点击敌方海域确认。'+briefCodexDesc(key,desc,def);
      if (sk===B.SKILLS.periscope) return desc.replace(/个自己的回合/g,'回合')+'情报仅供本艇使用。';
      if (sk===B.SKILLS.surfaceWatch) return '点击敌方海域确认。'+briefCodexDesc(key,desc,def);
      return briefCodexDesc(key,desc,def);
    }
    if (def?.key === 'columbia' && S.game.columbiaActive?.[mySide()]) {
      if (sk === B.SKILLS.columbiaTorpedo) {
        const angle = torpedoAngleOf(def.key, 'columbiaTorpedo');
        return desc.replace('±' + sk.angleError + '°', '±' + angle + '°（负伤冲锋）');
      }
      if (sk === B.SKILLS.clevelandGun) return desc.replace('散布 0–' + sk.spread + ' 格', '基础散布 0 格（负伤冲锋）');
    }
    if (def?.key === 'essex' && sk === B.SKILLS.essexBomb) {
      const planes = Math.min(5, 3 + skillUsedCount(mySide(), def.key, 'essexBomb'));
      return desc.replace('3 枚炸弹', planes + ' 枚炸弹（战斗之星）');
    }
    if (def && def.key === 'sable' && sk === B.SKILLS.sableBomb && !lateArrivalLocked(def.key)) {
      return desc.replace('2 枚炸弹', '3 枚炸弹（生不逢时 +1）');
    }
    return desc;
  }

  function skillDescFor(sk, mode) {
    if (!sk) return '';
    const accuracy = sk.gun ? '（每发命中率 ' + Math.round(GUN_ACCURACY * 100) + '%，未命中仍标记舰体格）' : '';
    if (sk.descByMode) {
      const want = (mode === 'battle' || mode === 'casual') ? mode
        : (battleMoveEnabled() ? 'battle' : 'casual');
      if (sk.descByMode[want]) return sk.descByMode[want] + accuracy;
    }
    return (sk.desc || '') + accuracy;
  }

  /** 首页仅展示当前模式的关键区别。 */
  function canChooseRoomEra() {
    return S.mode === 'online' && S.role === 'host' && S.game.phase === 'lobby' &&
      !S.testMode && !S.lobbyReady && !S.drafted;
  }

  function renderEraSwitches() {
    for (const id of ['homeEra','lobbyEra']) {
      const group = $('#' + id);
      if (!group) continue;
      const room = id === 'lobbyEra';
      group.hidden = room && (S.testMode || (S.role === 'guest' && !S.joined));
      if (room) group.querySelector('span').textContent = S.role === 'guest' ? '房主选择' : '时代';
      for (const button of group.querySelectorAll('[data-era]')) {
        button.disabled = room && !canChooseRoomEra();
        button.setAttribute('aria-pressed', String(button.dataset.era === S.battleEra));
      }
    }
  }

  function selectBattleEra(value, room) {
    if (room ? !canChooseRoomEra() : S.screen !== 'home') return;
    syncBattleEra(value);
    if (room) {
      S.game.battleEra = S.battleEra;
      S.game.ts = Date.now();
      saveHostGame();
      S.net?.setHostState({battleEra:S.battleEra});
    }
    renderEraSwitches();
  }

  function renderModeSwitch() {
    renderEraSwitches();
    const wrap = $('#modeSwitch');
    if (!wrap) return;
    const cur = normBattleMode(S.battleMode);
    Array.prototype.forEach.call(wrap.querySelectorAll('.mode-btn'), function (b) {
      const selected = b.dataset.mode === cur;
      b.classList.toggle('is-active', selected);
      b.setAttribute('aria-pressed', String(selected));
    });
    const note = $('#modeNote');
    if (note) {
      note.textContent = cur === 'casual'
        ? '仅潜艇可移动，无需行动点'
        : cur === 'rogue'
          ? rogueStartText() + '开局，抽卡扩充舰队'
          : '水面舰可消耗行动点移动';
    }
  }

  function renderAll() {
    if (S.settling) return;
    const build = window.__BUILD__;
    renderModeSwitch();
    const tag = $('#buildTag');
    if (tag) {
      const label = formatBuildTime(build);
      tag.textContent = label ? '版本 ' + label : '本地版';
      tag.title = build ? '构建时间 ' + label : '本地预览';
    }

    if (S.screen === 'place') renderPlace();
    else if (S.screen === 'battle') renderBattle();
    if (S.screen !== 'battle') {
      const rr = $('#rogueRail');
      if (rr) rr.hidden = true;
    }
  }

  /* ---------------- 弹窗 ---------------- */

  function fillBrokerSelect(select, current) {
    if (!select) return;
    select.innerHTML = '';
    BROKERS.forEach(function (b) {
      const opt = document.createElement('option');
      opt.value = b.id;
      opt.textContent = b.name;
      select.appendChild(opt);
    });
    select.value = brokerById(current).id;
  }

  function openCreateDialog() {
    $('#createName').value = S.name;
    fillBrokerSelect($('#createBroker'), loadBrokerId());
    openDialog('createDialog');
  }

  function openJoinDialog(code, brokerId) {
    if (code) $('#joinCode').value = N.normalizeCode(code);
    $('#joinName').value = S.name;
    fillBrokerSelect($('#joinBroker'), brokerId || loadBrokerId());
    openDialog('joinDialog');
    setTimeout(function () { $('#joinCode').focus(); }, 40);
  }

  /* ---------------- 事件绑定 ---------------- */

  function bindEvents() {
    document.addEventListener('visibilitychange', syncHomeVideo);
    window.addEventListener('pageshow', resumeHarbor);
    document.addEventListener('touchend', resumeHarbor, { passive: true, capture: true });
    document.addEventListener('click', resumeHarbor, true);
    $('#btnSwitchHarbor').addEventListener('click', switchHomeAnimation);
    $('#btnPlayHarbor').addEventListener('click', () => {
      const video = $('#harborFilm video');
      if (!video) return;
      delete video.dataset.manual;
      if (video.error) video.load();
      syncHomeVideo();
    });
    document.addEventListener('pointerdown', function (e) {
      const pop = $('#skillDialog');
      if (!pop || pop.hidden || $('#codexDialog').open) return;
      if (pop.contains(e.target)) return;
      if (e.target.closest && e.target.closest('#ownFleetBars')) return;
      closeSkillPopover();
    }, true);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !$('#codexDialog').open) closeSkillPopover();
    });
    $('#btnCreate').addEventListener('click', openCreateDialog);
    $('#btnJoin').addEventListener('click', function () { openJoinDialog('', ''); });
    $('#btnSolo').addEventListener('click', startSolo);
    for (const id of ['homeEra','lobbyEra']) {
      $('#' + id).addEventListener('click', e => {
        const button = e.target.closest('[data-era]');
        if (button) selectBattleEra(button.dataset.era, id === 'lobbyEra');
      });
    }
    $('#modeSwitch').addEventListener('click', function (e) {
      const b = e.target.closest('.mode-btn');
      if (!b) return;
      if (BATTLE_MODES.indexOf(b.dataset.mode) < 0) return;
      S.battleMode = b.dataset.mode;
      renderModeSwitch();
    });
    $('#btnTestMode').addEventListener('click', openTestDialog);
    $('#btnTestRandom').addEventListener('click', function () { populateTestSlots(true); });
    $('#btnTestStart').addEventListener('click', startTestMode);
  $('#btnTestHost').addEventListener('click', function () { startTestOnline(true); });
  $('#btnTestJoin').addEventListener('click', function () { startTestOnline(false); });
    $('#btnTestCancel').addEventListener('click', function () { closeDialog('testDialog'); });
    async function enterLandscapeMode() {
    try {
      const root = document.documentElement;
      if (!document.fullscreenElement && root.requestFullscreen) {
        await root.requestFullscreen({ navigationUI: 'hide' });
      }
      if (screen.orientation && screen.orientation.lock) {
        await screen.orientation.lock('landscape');
        toast('已切换到横屏模式');
      } else {
        toast('当前浏览器不支持自动横屏，请手动旋转设备', true);
      }
    } catch (err) {
      toast('无法自动横屏，请手动旋转设备', true);
    }
    renderAll();
  }

  function installPinchZoom(el) {
    if (!el || el.dataset.pinchZoom === '1') return;
    el.dataset.pinchZoom = '1';
    el.classList.add('pinch-zoom-surface');
    let scale = 1;
    let tx = 0;
    let ty = 0;
    let startScale = 1;
    let startDist = 0;
    let startMid = null;
    let startTx = 0;
    let startTy = 0;

    function distance(touches) {
      const dx = touches[0].clientX - touches[1].clientX;
      const dy = touches[0].clientY - touches[1].clientY;
      return Math.sqrt(dx * dx + dy * dy);
    }
    function midpoint(touches) {
      return {
        x: (touches[0].clientX + touches[1].clientX) / 2,
        y: (touches[0].clientY + touches[1].clientY) / 2,
      };
    }
    function apply() {
      if (Math.abs(scale - 1) < 0.01 && Math.abs(tx) < 1 && Math.abs(ty) < 1) {
        el.style.transform = '';
        el.style.transformOrigin = '';
      } else {
        el.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + scale + ')';
      }
    }
    function reset() {
      scale = 1; tx = 0; ty = 0; apply();
    }

    el.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 2) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const mid = midpoint(e.touches);
      startScale = scale;
      startDist = Math.max(1, distance(e.touches));
      startMid = mid;
      startTx = tx;
      startTy = ty;
      el.style.transformOrigin = (mid.x - rect.left + tx) + 'px ' + (mid.y - rect.top + ty) + 'px';
    }, { passive: false });

    el.addEventListener('touchmove', function (e) {
      if (e.touches.length !== 2 || !startDist || !startMid) return;
      e.preventDefault();
      const mid = midpoint(e.touches);
      scale = Math.max(0.65, Math.min(2.5, startScale * distance(e.touches) / startDist));
      tx = startTx + (mid.x - startMid.x);
      ty = startTy + (mid.y - startMid.y);
      apply();
    }, { passive: false });

    function endPinch(e) {
      if (e.touches && e.touches.length >= 2) return;
      startDist = 0;
      startMid = null;
      if (scale < 0.95) reset();
      else apply();
    }
    el.addEventListener('touchend', endPinch);
    el.addEventListener('touchcancel', endPinch);
  }

  installPinchZoom(document.querySelector('.battle-layout'));
  const codexLayoutCleanup = document.querySelector('.codex-layout');
  if (codexLayoutCleanup) {
    codexLayoutCleanup.classList.remove('pinch-zoom-surface');
    codexLayoutCleanup.style.transform = '';
    codexLayoutCleanup.style.transformOrigin = '';
  }

  $('#btnCodex').addEventListener('click', function () { openCodex(); });
  $('#btnLandscape').addEventListener('click', enterLandscapeMode);
    $('#btnHome').addEventListener('click', function () { goHome(false); });

  function applyCodexImageZoom(img, nextZoom) {
    if (!img) return;
    const art = img.closest('.codex-model-art');
    if (!art) return;
    const oldZoom = Number(img.dataset.zoom) || 1;
    const zoom = Math.max(0.65, Math.min(2.4, nextZoom));
    if (Math.abs(zoom - oldZoom) < 0.001) return;
    // 图鉴朝向由 CSS 决定，滚轮只改变缩放比例。
    img.dataset.zoom = String(zoom);
    img.style.scale = String(zoom);
    img.style.transformOrigin = 'center';
    img.style.transition = 'scale 80ms ease-out';
    // 只放大图片本身，不扩大点击覆盖范围，避免挡住侧栏和图鉴操作
    img.style.position = 'relative';
    img.style.zIndex = '';
    art.classList.toggle('is-zoomed', zoom > 1);
    art.style.overflow = 'hidden';
  }

  const codexDetailEl = $('#codexDetail');
  if (codexDetailEl) {
    codexDetailEl.addEventListener('wheel', function (e) {
      if (e.ctrlKey || !e.deltaY) return;
      const img = e.target.closest('.codex-model-art img');
      if (!img) return;
      const art = img.parentElement;
      e.preventDefault();
      const oldZoom = Number(img.dataset.zoom) || 1;
      const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? art.clientHeight : 1;
      applyCodexImageZoom(img, oldZoom - e.deltaY * unit * 0.0012);
    }, { passive: false });
  }

    function filterCodexByTag(tag) {
      S.codexTag = tag;
      S.codexDepth = 3;
      $('#codexClasses').scrollTop = 0;
      $('#codexDetail').scrollTop = 0;
      renderCodex();
    }
    $('#codexTag')?.addEventListener('change', e => filterCodexByTag(e.target.value));
    $('#codexDetail').addEventListener('click', e => {
      const chip = e.target.closest('.codex-tag');
      if (chip) filterCodexByTag(chip.dataset.tag === S.codexTag ? '' : chip.dataset.tag);
    });
    const codexModeBar = $('#codexModeBar');
    if (codexModeBar) {
      codexModeBar.addEventListener('click', function (e) {
        const modeBtn = e.target.closest('.codex-mode-btn');
        const eraBtn = e.target.closest('.codex-era-btn');
        if (modeBtn && modeBtn.dataset.codexMode) S.codexMode = modeBtn.dataset.codexMode;
        else if (eraBtn && eraBtn.dataset.codexEra) S.codexEra = eraBtn.dataset.codexEra;
        else return;
        S.codexTag = '';
        // renderCodex 会在原型号不属于新筛选时回退到可用型号。
        $('#codexClasses').scrollTop = 0;
        $('#codexDetail').scrollTop = 0;
        renderCodex();
      });
    }

    $('#codexClasses').addEventListener('click', function (e) {
      const catBtn = e.target.closest('.codex-category-item');
      if (catBtn && catBtn.dataset.category) {
        if (S.codexCategory === catBtn.dataset.category) {
          S.codexDepth = S.codexDepth >= 1 ? 0 : 1;
          renderCodex();
          return;
        }
        S.codexDepth = 1;
        S.codexCategory = catBtn.dataset.category;
        const cat = codexFilteredGroups().find(function (c) { return c.cat.key === S.codexCategory; });
        S.codexClass = cat && cat.models[0] ? cat.models[0].cls.key : '';
        S.codexTier = cat && cat.models[0] ? cat.models[0].cls.rarity : 0;
        S.codexShip = '';
        renderCodex();
        return;
      }
      const tierBtn = e.target.closest('.codex-tier-item');
      if (tierBtn && tierBtn.dataset.tier) {
        if (String(S.codexTier) === tierBtn.dataset.tier) {
          S.codexDepth = S.codexDepth >= 2 ? 1 : 2;
          renderCodex();
          return;
        }
        S.codexDepth = 2;
        const tier = Number(tierBtn.dataset.tier);
        const cat = codexFilteredGroups().find(function (c) { return c.cat.key === S.codexCategory; });
        const model = cat && cat.models.find(function (m) { return m.cls.rarity === tier; });
        S.codexTier = tier;
        S.codexClass = model ? model.cls.key : '';
        S.codexShip = '';
        renderCodex();
        return;
      }
      const shipBtn = e.target.closest('.codex-ship-item');
      if (shipBtn && shipBtn.dataset.ship) {
        S.codexShip = shipBtn.dataset.ship;
        const def = B.fleetDef(S.codexShip);
        if (def) {
          S.codexClass = def.classKey;
          S.codexTier = def.rarity;
        S.codexCategory = codexCategoryOf(B.SHIP_CLASSES[def.classKey]) || S.codexCategory;
        }
        renderCodex();
        return;
      }
      const classBtn = e.target.closest('.codex-class-item');
      if (classBtn && classBtn.dataset.class) {
        if (S.codexClass === classBtn.dataset.class) {
          S.codexShip = '';
          S.codexDepth = S.codexDepth >= 3 ? 2 : 3;
          renderCodex();
          return;
        }
        S.codexDepth = 3;
        S.codexClass = classBtn.dataset.class;
        const cls = B.SHIP_CLASSES[S.codexClass];
        if (cls && cls.category) S.codexCategory = codexCategoryOf(cls);
        if (cls) S.codexTier = cls.rarity;
        S.codexShip = '';
        renderCodex();
        return;
      }
    });
    $('#btnBrand').addEventListener('click', function () { goHome(false); });

    $('#createForm').addEventListener('submit', function (e) {
      e.preventDefault();
      const name = cleanName($('#createName').value);
      const brokerId = $('#createBroker').value;
      createRoom(name, brokerId);
    });

    $('#joinForm').addEventListener('submit', function (e) {
      e.preventDefault();
      const name = cleanName($('#joinName').value);
      const brokerId = $('#joinBroker').value;
      const code = N.normalizeCode($('#joinCode').value);
      if (!N.isValidCode(code)) {
        toast('房间码需要 4 位数字', true);
        $('#joinCode').focus();
        return;
      }
      joinRoom(code, name, brokerId);
    });

    $('#joinCode').addEventListener('input', function (e) {
      const pos = e.target.selectionStart;
      const before = e.target.value;
      const after = N.normalizeCode(before);
      if (before !== after) {
        e.target.value = after;
        try { e.target.setSelectionRange(pos, pos); } catch (err) { /* ignore */ }
      }
    });

    $$('[data-close]').forEach(function (btn) {
      btn.addEventListener('click', function () { closeDialog(btn.dataset.close); });
    });

    // 布阵
    const placeGrid = $('#placeGrid');
    placeGrid.addEventListener('click', function (e) {
      const cell = e.target.closest('.cell[data-r]');
      if (!cell) return;
      onPlaceCell(Number(cell.dataset.r), Number(cell.dataset.c));
    });
    placeGrid.addEventListener('pointermove', function (e) {
      const cell = e.target.closest('.cell[data-r]');
      if (!cell) return;
      const r = Number(cell.dataset.r);
      const c = Number(cell.dataset.c);
      if (!S.hover || S.hover.r !== r || S.hover.c !== c) {
        S.hover = { r: r, c: c };
        if (S.selKey) renderPlace();
      }
    });
    placeGrid.addEventListener('pointerleave', function () {
      if (S.hover) {
        S.hover = null;
        renderPlace();
      }
    });

    $('#fleetList').addEventListener('click', function (e) {
      const item = e.target.closest('.fleet-item');
      if (!item) return;
      selectFleet(item.dataset.key);
    });

    $('#btnRotate').addEventListener('click', rotateShip);
    $('#btnRandom').addEventListener('click', randomizeBoard);
    $('#btnClear').addEventListener('click', clearBoardPlacement);

    $('#btnLobbyReady').addEventListener('click', markLobbyReady);

    $('#btnReady').addEventListener('click', function () {
      if (S.mode === 'solo') {
        startSoloBattle();
      } else if (S.mode === 'online' && S.role === 'host') {
        hostReady();
      } else if (S.mode === 'online' && S.role === 'guest') {
        guestReady();
      }
    });

    // 复制
    $('#btnCopyCode').addEventListener('click', function () { copyText(S.code, '房间码已复制'); });
    $('#btnCopyCode2').addEventListener('click', function () { copyText(S.code, '房间码已复制'); });
    $('#btnCopyLink').addEventListener('click', function () {
      const link = inviteLink();
      if (!link) {
        toast('本地 file:// 打开时请直接发房间码；邀请链接需要 https 托管', true);
        return;
      }
      copyText(link, '邀请链接已复制');
    });

    // 对战
    $('#skillBar').addEventListener('click', function (e) {
      const card = e.target.closest('.skill-card');
      if (!card || card.disabled) return;
      if (S.torpedoMovePending && subMoveAvailableNow()) {
        toast('鱼雷已发射！请先点击高亮格子移动潜艇（移动力范围内）', true);
        return;
      }
      const shipKey = card.dataset.ship;
      const def = B.fleetDef(shipKey);
      if (!def) return;
      // 选了技能/舰船 → 取消肉鸽卡牌的瞄准
      S.rogueCardArmed = '';
      S.rogueDrawn = null;
      S.rogueDrawnCardId = '';
      S.activeShip = shipKey;
      S.armedSkill = S.armedSkill === shipKey ? null : shipKey;
      S.armedSkillId = '';
      S.torpedoEntryRow = null;
      renderBattle();
    });

    $('#ownFleetBars').addEventListener('click', function (e) {
      const bar = e.target.closest('.fleet-bar');
      if (!bar || !bar.dataset.ship) return;
      // 灰色幽灵倒计时结束：点卡片进入“选位置”模式（自动放置仍可用右上角按钮）。
      if (bar.classList.contains('is-ghost-ready')) {
        if (!startGhostPlacement()) {
          if (S.game && S.game.turn !== mySide()) toast('等你的回合再放置企业号');
        }
        return;
      }
      if (!bar.classList.contains('is-selectable')) return;
      if (S.shipMoveMode) return;
      if (!S.game || S.game.phase !== 'battle' || S.game.turn !== mySide()) return;
      if (S.pending || S.actionPending || opponentOffline()) return;
      const def = B.fleetDef(bar.dataset.ship);
      if (!def) return;
      S.rogueCardArmed = '';
      S.rogueDrawn = null;
      S.rogueDrawnCardId = '';
      openShipSkills(def, e.clientX, e.clientY);
    });

    $('#ownGrid').addEventListener('click', function (e) {
      if (S.screen !== 'battle' || S.mode !== 'solo' && S.mode !== 'online') return;
      if (!S.game || S.game.phase !== 'battle' || S.game.turn !== mySide()) return;
      if (S.pending || S.actionPending || opponentOffline()) return;
      // 肉鸽卡牌瞄准中：点己方海域 = 对这张卡使用（升级选船 / 增援放置）
      if (S.rogueCardArmed) {
        const roguePos = rogueCellFromEvent(e.currentTarget, e);
        if (roguePos) onRogueOwnGridClick(roguePos.r, roguePos.c);
        return;
      }
      // 舰船移动模式：点自家海域的格子选终点
      if (S.shipMoveMode) {
        const pos = rogueCellFromEvent(e.currentTarget,e);
        if (pos) moveShipTo(pos.r,pos.c);
        return;
      }
      // 点舰船贴图也能弹技能框（贴图覆盖在格子上，之前 only 单位牌可点）
      const sprite = e.target.closest('.ship-sprite[data-ship]');
      if (sprite && S.depthMode) {
        const ship=S.board.find(s=>s.key===sprite.dataset.ship);
        if (ship) placeDepthCharge(ship.r,ship.c);
        return;
      }
      if (sprite && sprite.dataset.ship && !S.armedSkill && !S.columbiaMoveMode) {
        const sdef = B.fleetDef(sprite.dataset.ship);
        if (sdef) { openShipSkills(sdef, e.clientX, e.clientY); return; }
      }
      const cell = e.target.closest('.cell[data-r]');
      if (!cell || !S.board) return;
      const r = Number(cell.dataset.r);
      const c = Number(cell.dataset.c);
      if (S.depthMode) {
        placeDepthCharge(r, c);
        return;
      }
      if (S.columbiaMoveMode) {
        moveColumbiaTo(r, c);
        return;
      }
      if (S.redeployShip) {
        redeployGhost(r, c);
        return;
      }
      if (S.armedSkillId === 'smokeCover') { useSmokeCover(r,c); return; }
      if (S.armedSkillId === 'gannet') { useGannet(r,c); return; }
      if (S.armedSkillId === 'aswBeacon') {
        useAswBeacon(r, c);
        return;
      }
      if (S.armedSkill) {
        aimAtOwnCell(r, c, e.clientX, e.clientY);
        return;
      }
      const idx = B.shipAt(S.board, r, c);
      if (idx < 0) return;
      const def = B.fleetDef(S.board[idx].key);
      const clicked = S.board[idx];
      if (clicked && clicked.key === 'columbia' && S.game.columbiaActive &&
        S.game.columbiaActive[me] && !S.armedSkill) {
        enterColumbiaMove();
        return;
      }
      if (def) openShipSkills(def, e.clientX, e.clientY);
    });

    $('#btnSubMove').addEventListener('click', () => enterSubMove());
    $('#btnRotateMove').addEventListener('click', function () {
      if (S.shipMoveMode) rotateShipMove();
      else if (S.subMoveMode) rotateSubMove();
      else if (S.columbiaMoveMode) rotateColumbia();
      else if (S.rogueCardArmed && isReinforcement(rogueFindCard(mySide(), S.rogueCardArmed))) {
        S.rogueDir = S.rogueDir === 'h' ? 'v' : 'h';
        renderBattle();
      }
    });
  $('#btnGhostRedeploy').addEventListener('click', function () {
    if (!autoRedeployGhost()) toast('当前没有合法位置可放置企业号', true);
  });
    $('#btnEndTurn').addEventListener('click', doEndTurn);
    $('#btnConcede').addEventListener('click', concedeBattle);
    $('#undoOrder')?.addEventListener('click', () => {
      if (!planning()) return;
      const p = roundPlan();
      const lastMove = p.moves.at(-1)?.index || 0;
      const lastAttack = p.attacks.filter(a=>!a.confirmed && !a.scanning).at(-1);
      if (lastAttack && lastAttack.index>lastMove) return cancelAttack(lastAttack.index);
      p.moves.pop();
      renderBattle();
    });

    $('#cancelTarget').addEventListener('click',cancelTargeting);
    for (const grid of [$('#ownGrid'),$('#enemyGrid')]) {
      grid.addEventListener('pointermove',e=>{
        if (moveCursor?.grid!==grid) return;
        const pos=rogueCellFromEvent(grid,e), last=moveCursor.pos;
        if (last?.r!==pos?.r || last?.c!==pos?.c) showMoveCursor(pos);
      });
      grid.addEventListener('pointerover',e=>aimPreview(grid,grid.id==='ownGrid',e));
      grid.addEventListener('pointerleave',clearAimPreview);
    }
    $('#enemyGrid').addEventListener('click', function (e) {
      if (S.armedSkillId==='nightRam') {
        const pos=rogueCellFromEvent(e.currentTarget,e);
        if (pos) planNightRam(pos.r,pos.c);
        return;
      }
      if (e.target.closest('.is-raider[data-ship="nassau"]') && S.game?.nightRaid?.[mySide()] && !S.armedSkill)
        return openShipSkills(B.fleetDef('nassau'),e.clientX,e.clientY);
      if (S.armedSkillId === 'smokeCover') { toast('请在己方海域选择烟幕掩护目标'); return; }
      if (S.armedSkillId === 'gannet') { toast('请点击己方海域搜索敌艇'); return; }
      if (S.armedSkillId === 'aswBeacon') {
        toast('请点击己方海域投放反潜信标');
        return;
      }
      const raiderSprite = e.target.closest('.ship-sprite.is-raider');
      if (raiderSprite) {
        if (S.game && S.game.phase === 'battle' && S.game.turn === mySide() &&
          S.game.raiders && S.game.raiders[mySide()] &&
          S.game.raiders[mySide()].key === 'columbia') {
          enterColumbiaMove();
        }
        return;
      }
      const subSprite = e.target.closest('.ship-sprite.is-own-sub');
      if (subSprite) {
        if (S.game && S.game.phase === 'battle' && S.game.turn === mySide()) {
          const mySub = subByKey(mySide(),subSprite.dataset.subKey);
          if (!mySub) return;
          if (S.rogueCardArmed) return onRogueEnemyGridClick(mySub.r,mySub.c);
          if (S.armedSkill === mySub.key) {
            toast('潜艇技能已就绪，请点击敌方海域选择目标');
            return;
          }
          if (S.subMoveMode) {
            if (S.torpedoMovePending || S.diveMovePending) {
              toast('请点击高亮格完成潜艇移动');
              return;
            }
            if (mySub.key !== S.subMoveKey) return enterSubMove(mySub.key);
            // 高亮的目标格可能正好被潜艇贴图盖住（潜艇另一节）：这时应当移动，而不是取消
            const cell = e.target.closest('.cell[data-r]');
            if (cell && mySub) {
              const tr = Number(cell.dataset.r);
              const tc = Number(cell.dataset.c);
              const legalMap = S.mode === 'solo'
                ? subLegalMoves(subBoardFor(mySub.owner), mySub)
                : subMoveCandidates(mySub);
              if (legalMap[tr + ',' + tc]) { moveSubTo(tr, tc); return; }
            }
            S.subMoveMode = false;
            S.shipMoveMode = false; S.shipMoveKey = '';
            renderBattle();
            toast('已取消潜艇移动');
          } else {
            enterSubMove(mySub.key);
          }
        }
        return;
      }
      const cell = e.target.closest('.cell[data-r]');
      if (!cell) return;
      if (S.mode !== 'online' && S.mode !== 'solo') return;
      if (S.game.phase !== 'battle') return;
      if (S.game.turn !== mySide()) {
        toast('还没轮到你');
        return;
      }
      if (S.pending || S.actionPending) return;

      // 肉鸽卡牌瞄准中：点敌方海域任意格子 = 对这张卡使用（路基飞机支援选目标；点在船贴图上也算）
      if (S.rogueCardArmed) {
        const roguePos = rogueCellFromEvent(e.currentTarget, e);
        if (roguePos) onRogueEnemyGridClick(roguePos.r, roguePos.c);
        return;
      }
      const targetR = Number(cell.dataset.r);
      const targetC = Number(cell.dataset.c);
      if (S.columbiaMoveMode && S.columbiaRaiderMode) {
        const rd = S.game.raiders && S.game.raiders[mySide()];
        if (rd && raiderMoves(columbiaPreview(rd))[targetR + ',' + targetC]) {
          moveColumbiaRaider(targetR, targetC);
          return;
        }
        // 点到不可移动的格子就退出移动模式，继续走正常开火/点击流程
        S.columbiaMoveMode = false;
        S.columbiaRaiderMode = false;
        renderBattle();
      }
      if (S.subMoveMode) {
        moveSubTo(targetR, targetC);
        return;
      }

      const me = mySide();
      if (!S.armedSkill) {
        toast('先点己方舰船选择技能');
        return;
      }
      const def = B.fleetDef(S.armedSkill);
      if (!def || (actionUsed(me, 'skill') && !freeDeckScout(me,def.key,S.armedSkillId) && !freeHonorSkill(me,def.key,S.armedSkillId))) {
        toast('本回合技能已用过，请结束回合');
        return;
      }
      if (cooldownSet(me).has(def.key)) {
        toast('这艘船正在冷却');
        return;
      }
      const skillKey = S.armedSkillId || def.skill;
      if (isSkillCooling(me, def.key, skillKey)) {
        toast('这个技能还在冷却');
        return;
      }
      if (skillLeft(me, def, skillKey) <= 0) {
        toast('这个技能次数已经用完');
        S.armedSkill = null;
        S.armedSkillId = '';
        renderBattle();
        return;
      }
      if (isSurfaceTorpedoSkill(skillKey) && !selectTorpedoEntry(targetR, targetC)) return;
      if (((B.SKILLS[skillKey]?.carrierBomb && skillKey !== 'subBomb') ||
          skillKey === 'airRockets' || needsAirContact(def,skillKey) || skillKey === 'kamikaze') &&
        !isDiscoveredTargetCell(
          S.game.shots.filter(function (s) { return s.by === me; }),
          Number(cell.dataset.r), Number(cell.dataset.c),me,def.key)) {
        toast(cell.dataset.intelSources ? '该位置为独享情报，舰载机需要舰队共享的目标' : '舰载机攻击只能选择已发现的目标', true);
        return;
      }
      if (skillKey === 'precise' && !isScoutedCell(
        S.game.shots.filter(function (s) { return s.by === me; }),
        Number(cell.dataset.r), Number(cell.dataset.c))) {
        toast('精准射击只能打已经侦察过的格子', true);
        return;
      }

      let r = Number(cell.dataset.r);
      let c = Number(cell.dataset.c);
      const splitGun = (skillKey === 'stLouisGun' || skillKey==='desmoinesGun') && !!S.skillBranch;
      const dualScout=def.key==='mogami' && skillKey==='airScout3cd2';
      const splitting = dualScout || splitGun || skillKey === 'essexBomb' || skillKey === 'forrestalBomb';
      if (splitGun && S.skillBranch === 'split' && !validSplitAim(me,def,[r,c])) return;
      if (splitting && S.skillBranch === 'split') {
        S.skillBranch = 'first:' + r + ',' + c;
        if (splitGun) renderBattle();
        toast(dualScout?'已选择第一处侦察区，请点击另一格':skillKey==='desmoinesGun'?'请再选择一个射程内的目标格':'首个目标已选定，请点击另一个已发现的目标');
        return;
      }
      if (splitting && S.skillBranch?.startsWith('first:')) {
        const first = S.skillBranch.slice(6).split(',').map(Number);
        if (first[0] === r && first[1] === c) { toast('请另选一个目标格'); return; }
        if (splitGun && !validSplitAim(me,def,first,[r,c])) return;
        S.skillBranch = 'split:' + r + ',' + c;
        [r,c] = first;
      }
      if (S.mode === 'solo') soloFire(r, c, 'skill');
      else fireOnline(r, c, 'skill');
    });

    $('#btnLeave').addEventListener('click', function () { goHome(false); });
    bindRogueCards();
    $('#rogueShipCancel').onclick = () => closeDialog('rogueShipDialog');
    const rogueDraftConfirmBtn = $('#rogueDraftConfirm');
    if (rogueDraftConfirmBtn) rogueDraftConfirmBtn.addEventListener('click', function () {
      rogueDraftSubmit(S.rogueDraftSel.slice());
    });
    const rogueDraftDialogEl = $('#rogueDraftDialog');
    if (rogueDraftDialogEl) rogueDraftDialogEl.addEventListener('cancel', function (e) { e.preventDefault(); });
    $('#turnBanner').addEventListener('click', function () {
      if (S.game.phase === 'over') {
        S.overShown = false;
        showOver();
      }
    });

    // 结算
    $('#btnAgain').addEventListener('click', resetForNextGame);
    $('#btnReview').addEventListener('click', function () { closeDialog('overDialog'); });
    $('#btnOverHome').addEventListener('click', function () {
      closeDialog('overDialog');
      goHome(true);
    });

    // 键盘
    document.addEventListener('keydown', function (e) {
      if (isTyping(e.target)) return;
      if ((e.key === 'r' || e.key === 'R') && S.screen === 'battle' && S.rogueCardArmed &&
        isReinforcement(rogueFindCard(mySide(), S.rogueCardArmed))) {
        e.preventDefault();
        S.rogueDir = S.rogueDir === 'h' ? 'v' : 'h';
        renderBattle();
      } else if (e.key==='Escape' && S.screen==='battle' && planning() &&
          (S.armedSkill || S.depthMode || S.rogueCardArmed) && !document.querySelector('dialog[open]')) {
        cancelTargeting();
      } else if (e.key === 'Escape' && S.screen === 'battle' && S.rogueCardArmed) {
        S.rogueCardArmed = '';
        S.rogueDrawn = null;
        S.rogueDrawnCardId = '';
        renderBattle();
      } else if ((e.key === 'r' || e.key === 'R') && S.screen === 'place') {
        e.preventDefault();
        rotateShip();
      } else if ((e.key === 'r' || e.key === 'R') && S.screen === 'battle' && S.redeployShip) {
        e.preventDefault();
        S.dir = S.dir === 'h' ? 'v' : 'h';
        renderBattle();
      } else if ((e.key === 'r' || e.key === 'R') && S.screen === 'battle' && S.subMoveMode) {
        e.preventDefault();
        rotateSubMove();
      } else if ((e.key === 'r' || e.key === 'R') && S.screen === 'battle' && S.shipMoveMode) {
        e.preventDefault();
        rotateShipMove();
      } else if (e.key === 'Escape' && S.screen === 'battle' && isSurfaceTorpedoSkill(S.armedSkillId)) {
        S.torpedoEntryRow = null;
        S.armedSkill = null;
        S.armedSkillId = '';
        renderBattle();
      } else if (e.key === 'Escape' && S.screen === 'battle' && S.shipMoveMode) {
        S.shipMoveMode = false;
        S.shipMoveKey = '';
        renderBattle();
      } else if ((e.key === 'r' || e.key === 'R') && S.screen === 'battle' &&
        S.activeShip === 'columbia' && S.game && S.game.columbiaActive &&
        S.game.columbiaActive[mySide()]) {
        e.preventDefault();
        rotateColumbia();
      }
    });
  }

  /* ---------------- 启动 ---------------- */

  // 开发排查用：控制台可查看内部状态（不参与游戏逻辑）
  window.__SEA__ = {
    state: S,
    board: B,
    net: function () { return S.net; },
    fire: fireOnline,
    shotMessage: onShotMessage,
    resultMessage: onResultMessage,
    debug: {
      sonarDetects: sonarDetects,
      subAdjacentToShip: subAdjacentToShip,
      subAttack: subAttack,
      renderBattle: renderBattle,
      shipMoveCells: shipMoveCells,
      enterShipMove: enterShipMove,
      moveShipTo: moveShipTo,
      apOf: apOf,
      spendAp: spendAp,
      battleShipName: battleShipName,
      applyGrayGhost: applyGrayGhost,
      buildSubTorpedoShots: buildSubTorpedoShots,
      buildTorpedoShots: buildTorpedoShots,
      buildTorpedoBomberShots: buildTorpedoBomberShots,
      buildFletcherGunShots: buildFletcherGunShots,
      buildAirScoutShots: buildAirScoutShots,
      askSanshikiAsync: askSanshikiAsync,
      isDeterred: isDeterred,
      lastStandPenalty: lastStandPenalty,
      skillCooldownLeft: skillCooldownLeft,
      addCooldown: addCooldown,
      sanshikiActive: sanshikiActive,
      advancePoint: advancePoint,
      nearestCellOf: nearestCellOf,
      checkGhostReady: checkGhostReady,
      redeployGhost: redeployGhost,
      aiTrySubMove: aiTrySubMove,
      subShapeCells: subShapeCells,
      subLegalMoves: subLegalMoves,
      subTravelPath: subTravelPath,
      enemySubCellsOn: enemySubCellsOn,
      invalidateScoutReveal: invalidateScoutReveal,
      revealedEnemyShips: revealedEnemyShips,
      isDiscoveredTargetCell: isDiscoveredTargetCell,
      detectScoutZonesSolo: detectScoutZonesSolo,
      addScoutZone: addScoutZone,
      activeScoutZones: activeScoutZones,
      liveScoutSpotted: liveScoutSpotted,
      visionFresh: visionFresh,
      scoutZoneCatchForMove: scoutZoneCatchForMove,
      // 肉鸽卡牌（调试/自检用）
      rogueTurnTick: rogueTurnTick,
      rogueDraftPick: resolveRogueDraftPick,
      rogueCardClick: onRogueCardClick,
      rogueLandAir: playRogueLandAir,
      rogueUpgrade: playRogueUpgrade,
      rogueReinforce: placeRogueReinforce,
      rogueState: ensureRogueState,
    },
  };

  /* 未捕获的 Promise 异常留档：控制台打出完整栈，最近 20 条也存进 S.rejections，
   * 下次冒烟再遇到就能直接看到出错行，不用猜。 */
  function installRejectionLog() {
    if (typeof window === 'undefined' || window.__SEA_REJECTION_LOG__) return;
    window.__SEA_REJECTION_LOG__ = true;
    window.addEventListener('unhandledrejection', function (ev) {
      try {
        const r = ev && ev.reason;
        const rec = {
          msg: String((r && r.message) || r || ''),
          stack: String((r && r.stack) || ''),
          at: Date.now(),
        };
        S.rejections.push(rec);
        if (S.rejections.length > 20) S.rejections.shift();
        if (window.console && console.warn) {
          console.warn('[未捕获的 Promise 异常]', rec.msg, '\n' + rec.stack);
        }
      } catch (e) {
        /* 记录本身不能再抛错 */
      }
    });
  }

  function init() {
    installRejectionLog();
    S.selfId = ensureSelfId();
    S.name = cleanName(loadName());
    S.brokerId = loadBrokerId();

    $('#createName').value = S.name;
    $('#joinName').value = S.name;
    fillBrokerSelect($('#createBroker'), S.brokerId);
    fillBrokerSelect($('#joinBroker'), S.brokerId);

    bindEvents();
    makeGrid($('#placeGrid'));
    makeGrid($('#ownGrid'));
    makeGrid($('#enemyGrid'));
    setConn('idle');
    setScreen('home');
    renderAll();
    // 肉鸽发牌兜底：无论哪条回合切换路径，只要到了该发牌的自己的回合，0.6 秒内一定补上（幂等）
    setInterval(function () {
      try { rogueTurnTick(); } catch (e) {
        if (window.console && console.warn) console.warn('[rogueTurnTick]', e);
      }
    }, 600);

    const params = new URLSearchParams(location.search);
    const room = N.normalizeCode(params.get('room') || '');
    const brokerParam = params.get('broker') || '';
    if (window.HarborBoot) {
      const film = $('#harborFilm');
      const video = film.querySelector('video');
      nextLobbyScene = pickLobbyScene();
      window.HarborBoot.start({
        video, poster: film.dataset.poster, play: syncHomeVideo,
        lobby: [nextLobbyScene.image],
        room: Boolean(room && N.isValidCode(room)), shipArtPath,
      });
    } else {
      $('#arrival')?.remove();
    }
    if (room && N.isValidCode(room)) {
      if (params.get('host') === '1') {
        resumeHost(room, brokerParam);
      } else {
        // 先恢复本局抽到的舰队，再用它校验已保存的布阵
        const savedFleet = loadFleet(room, 'guest');
        S.fleet = savedFleet || defaultFleet();
        S.enemyFleet = defaultFleet();
        const saved = loadBoard(room, 'guest');
        if (saved || savedFleet) {
          joinRoom(room, S.name, brokerParam || S.brokerId);
        } else {
          openJoinDialog(room, brokerParam || S.brokerId);
        }
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
