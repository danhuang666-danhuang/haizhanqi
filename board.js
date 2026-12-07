/* =============================================================
 * board.js —— 海战棋的纯规则层（不依赖 DOM）
 *
 * 20×20 海域，5 艘舰艇：
 *   航空母舰 5 · 战列舰 4 · 巡洋舰 3 · 潜艇 2 · 驱逐舰 3
 *
 * 坐标约定：r = 行（0..19，显示为 1..20），c = 列（0..19，显示为 A..T）。
 * 舰艇用 { key, name, len, hp, r, c, dir } 表示，dir 为 'h' 横放 / 'v' 竖放。
 * 采用血条制：每次命中（即使打在同一格）扣 1 HP，HP 归零即沉没。
 * ============================================================= */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SeaBoard = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SIZE = 20;
  const FLEET = [
    { key: 'carrier', name: '航空母舰', len: 5, hp: 5 },
    { key: 'battleship', name: '战列舰', len: 4, hp: 4 },
    { key: 'cruiser', name: '巡洋舰', len: 3, hp: 3 },
    { key: 'submarine', name: '潜艇', len: 2, hp: 2 },
    { key: 'destroyer', name: '驱逐舰', len: 3, hp: 3 },
  ];
  const LETTERS = 'ABCDEFGHIJKLMNOPQRST';

  function fleetDef(key) {
    for (let i = 0; i < FLEET.length; i++) if (FLEET[i].key === key) return FLEET[i];
    return null;
  }

  function inBounds(r, c) {
    return r >= 0 && r < SIZE && c >= 0 && c < SIZE;
  }

  function cellKey(r, c) {
    return r + ',' + c;
  }

  /** 舰艇占据的所有格子，返回 [[r,c], ...] */
  function cellsOfShip(ship) {
    const out = [];
    for (let i = 0; i < ship.len; i++) {
      out.push(ship.dir === 'v' ? [ship.r + i, ship.c] : [ship.r, ship.c + i]);
    }
    return out;
  }

  function shipAt(ships, r, c) {
    for (let i = 0; i < ships.length; i++) {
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
    if (!len) return false;
    const endR = ship.dir === 'v' ? ship.r + len - 1 : ship.r;
    const endC = ship.dir === 'h' ? ship.c + len - 1 : ship.c;
    if (ship.r < 0 || ship.c < 0 || endR >= SIZE || endC >= SIZE) return false;

    const used = new Set();
    for (let i = 0; i < (ships || []).length; i++) {
      if (i === ignoreIndex) continue;
      const cells = cellsOfShip(ships[i]);
      for (let j = 0; j < cells.length; j++) used.add(cellKey(cells[j][0], cells[j][1]));
    }
    const cells = cellsOfShip(Object.assign({}, ship, { len: len }));
    for (let j = 0; j < cells.length; j++) {
      if (used.has(cellKey(cells[j][0], cells[j][1]))) return false;
    }
    return true;
  }

  /**
   * 校验整支舰队：必须恰好 5 艘、型号齐全、位置合法、互不重叠。
   * 返回 null 表示合法，否则返回一句中文错误。
   */
  function validateFleet(ships) {
    if (!Array.isArray(ships) || ships.length !== FLEET.length) {
      return '需要放置全部 ' + FLEET.length + ' 艘舰艇';
    }
    const seen = {};
    for (let i = 0; i < ships.length; i++) {
      const s = ships[i];
      const def = fleetDef(s.key);
      if (!def) return '存在未知舰艇型号：' + s.key;
      if (seen[s.key]) return '舰艇重复：' + def.name;
      seen[s.key] = true;
      const normalized = Object.assign({}, s, { len: def.len });
      if (!canPlace(ships, normalized, i)) return def.name + ' 的位置不合法';
    }
    return null;
  }

  /** 随机摆一整支舰队；多次重试直到成功 */
  function randomFleet() {
    for (let attempt = 0; attempt < 500; attempt++) {
      const ships = [];
      let ok = true;
      for (let i = 0; i < FLEET.length; i++) {
        const def = FLEET[i];
        let placed = false;
        for (let k = 0; k < 400; k++) {
          const dir = Math.random() < 0.5 ? 'h' : 'v';
          const maxR = dir === 'v' ? SIZE - def.len : SIZE - 1;
          const maxC = dir === 'h' ? SIZE - def.len : SIZE - 1;
          const cand = {
            key: def.key, name: def.name, len: def.len, hp: def.hp,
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
    return FLEET.map(function (def, i) {
      return { key: def.key, name: def.name, len: def.len, hp: def.hp, r: i, c: 0, dir: 'h' };
    });
  }

  /**
   * 统计每艘船被命中的次数。
   * 关键：按「炮弹出膛」计数，而不是按格子去重——
   * 所以连续打同一个格子也会持续扣血。
   */
  function damageByShip(ships, priorShots) {
    const dmg = {};
    (ships || []).forEach(function (s) { dmg[s.key] = 0; });
    (priorShots || []).forEach(function (s) {
      if (!s || !s.hit) return;
      const r = Number(s.r);
      const c = Number(s.c);
      if (!Number.isInteger(r) || !Number.isInteger(c)) return;
      const idx = shipAt(ships, r, c);
      if (idx >= 0) dmg[ships[idx].key] = (dmg[ships[idx].key] || 0) + 1;
    });
    return dmg;
  }

  function hpOf(ship) {
    const def = ship && (fleetDef(ship.key) || ship);
    return Math.max(1, Number(ship && ship.hp) || Number(def && def.hp) || Number(ship && ship.len) || 1);
  }

  /**
   * 结算一发炮弹。
   * priorShots 是「同一名射手」此前打在该棋盘上的所有炮弹（含 hit 字段）。
   * 返回：{ hit, sunk, ship, shipName, cells, allSunk, damage, hp, maxHp }
   *   damage = 该船累计被命中次数；hp = 剩余血量；cells 仅在击沉时给出整艘船格子。
   */
  function resolveShot(ships, r, c, priorShots) {
    const idx = shipAt(ships, r, c);
    if (idx < 0) {
      return {
        hit: false, sunk: false, ship: null, shipName: '', cells: null,
        allSunk: false, damage: 0, hp: 0, maxHp: 0,
      };
    }
    const ship = ships[idx];
    const maxHp = hpOf(ship);
    const dmg = damageByShip(ships, priorShots);
    dmg[ship.key] = (dmg[ship.key] || 0) + 1;
    const damage = dmg[ship.key];
    const sunk = damage >= maxHp;

    let allSunk = true;
    for (let i = 0; i < ships.length; i++) {
      const s = ships[i];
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
    };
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
      return { key: s.key, r: s.r, c: s.c, dir: s.dir };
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
        key: def.key, name: def.name, len: def.len, hp: def.hp,
        r: Number(data[i].r), c: Number(data[i].c),
        dir: data[i].dir === 'v' ? 'v' : 'h',
      });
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
    LETTERS: LETTERS,
    fleetDef: fleetDef,
    inBounds: inBounds,
    cellsOfShip: cellsOfShip,
    shipAt: shipAt,
    canPlace: canPlace,
    validateFleet: validateFleet,
    randomFleet: randomFleet,
    resolveShot: resolveShot,
    damageByShip: damageByShip,
    hpOf: hpOf,
    sunkKeys: sunkKeys,
    serialize: serialize,
    deserialize: deserialize,
    hash: hash,
    coord: coord,
  };
});
