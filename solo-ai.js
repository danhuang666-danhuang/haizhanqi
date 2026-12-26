// 单人对战策略只接收我方可用技能和可见情报，决策时不接触玩家棋盘或移动计划。
(function () {
  'use strict';

  function pick(list) {
    return list[Math.floor(Math.random() * list.length)];
  }

  // 只瞄准能确认的舰格。优先攻击侦察机还在跟踪的舰体中段，减少散布落空。
  function carrierFlights({size, carriers, targets, spotted, searched, empty, wrecks, signal, missile}) {
    if (!carriers.length) return [];
    const flights = [], searches = [];
    const tracked = new Set(spotted.flatMap(s=>s.cells || []).map(p=>p.join(',')));
    for (const carrier of carriers) {
      if (missile?.attacker===carrier.key) continue;
      const points = carrier.strikes.length ? targets.filter(([r,c])=>carrier.canAim(r,c)) : [];
      if (!points.length) {
        searches.push(...carrier.scans);
        continue;
      }
      // 同一航母每轮只派一批。交替机种可以利用独立冷却和混编机队加成。
      // 特攻会永久延长轰炸冷却，通常只用来填补常规机队的空档。
      const priority = w => w.kind==='kamikaze' ? (carrier.urgent?9:-1) :
        (w.order.free ? 10 : 0) + (w.kind===carrier.last ? 0 : 4) +
        (w.kind==='bomb' ? 3 : w.kind==='torpedo' ? 2 : 1);
      const wing = carrier.strikes.reduce((a,b)=>priority(b)>priority(a)?b:a);
      const cells = new Set(points.map(p=>p.join(',')));
      const score = ([r,c]) => (tracked.has(r+','+c) ? 10 : 0) +
        [[r-1,c],[r+1,c],[r,c-1],[r,c+1]].filter(p=>cells.has(p.join(','))).length;
      const [r,c] = points.reduce((a,b)=>score(b)>score(a)?b:a);
      flights.push({...wing.order,r,c});
    }
    if (!searches.length || flights.length) return flights;
    // 保留随机搜索，但比较整片覆盖范围，避免把侦察机派到刚扫过的空海域。
    const free = searches.filter(s=>s.order.free);
    const scan = (free.length ? free : searches).reduce((a,b)=>b.area>a.area ? b : a);
    const point=searchPoint(size,scan.width,searched,empty,wrecks,signal);
    if (point) flights.push({...scan.order,r:point[0],c:point[1]});
    return flights;
  }

  function searchPoint(size,width,searched,empty,wrecks,signal) {
    const visited = new Set(searched.flatMap(z=>z.cells || []).map(p=>p.join(',')));
    const offset = Math.floor((width-1)/2);
    let best = 0;
    const places = [];
    for (let y=0;y<=size-width;y++) for (let x=0;x<=size-width;x++) {
      let value = 0;
      for (let r=y;r<y+width;r++) for (let c=x;c<x+width;c++) {
        const key = r+','+c;
        if (visited.has(key) || empty.has(key) || wrecks.has(key)) continue;
        value++;
        if (signal && Math.max(Math.abs(r-signal.r),Math.abs(c-signal.c))<=signal.radius) value+=width;
      }
      if (value>best) { best=value; places.length=0; }
      if (value && value===best) places.push([y+offset,x+offset]);
    }
    if (places.length) return pick(places);
  }

  // 入水点可选在交界线任意一行。已知目标取最短直线，贴边时从相邻格入水。
  function surfaceTorpedo({size, weapons, targets, empty, wrecks, searched, signal, taunt, chase}) {
    if (!weapons.length) return;
    const edge=size-1, choices=[];
    let best=-Infinity;
    function offer(w,entryRow,r,c,score) {
      if (score>best) { best=score; choices.length=0; }
      if (score===best) choices.push({...w.order,entryRow,r,c});
    }
    if (targets.length) {
      for (const w of weapons) for (const [r,c] of targets) {
        const entryRow=c===edge ? (r>0 ? r-1 : 1) : r;
        const distance=Math.hypot(r-entryRow,c-edge);
        if (distance>w.max || !w.canAim(r,c)) continue;
        const risk=w.risk==null ? 0 : Math.max(0,distance-w.risk+1);
        const aim=w.aim(entryRow,r,c);
        if (!aim) continue;
        const bonus=w.order.skill==='focusedSalvo' ? 3 : w.order.skill==='fanSalvo' ? -2 : 0;
        offer(w,entryRow,...aim,bonus-distance-2*risk-w.angle/10);
      }
      // 刚命中过的舰仍可能移动，保留一部分邻格炮击追踪。
      if (choices.length && (!chase || Math.random()>=0.5)) return pick(choices);
      return;
    }
    if (taunt || (!signal && Math.random()>=0.35)) return;
    const covered=new Set(searched.flatMap(z=>z.cells || []).map(p=>p.join(',')));
    // 只按理想航迹比较可搜索的格数。进入自爆区后的格子权重降低，扇面重叠只算一次。
    for (const w of weapons) {
      if (w.left<=1 && !signal) continue;
      for (let entryRow=0;entryRow<size;entryRow++) for (const slope of [0,-1,1]) {
        const dr=slope*Math.floor(w.max/2), r=entryRow+dr;
        if (r<0 || r>=size) continue;
        const c=Math.max(0,edge-Math.floor(Math.sqrt(w.max*w.max-dr*dr)));
        let score=0;
        const seen=new Set();
        for (const path of w.paths(entryRow,r,c)) for (const [y,x] of path) {
          const key=y+','+x;
          if (seen.has(key) || covered.has(key) || empty.has(key) || wrecks.has(key)) continue;
          seen.add(key);
          const d=Math.hypot(y-entryRow,x-edge);
          const weight=w.risk==null || d<w.risk ? 1 : 1/(2+d-w.risk);
          const hint=signal && Math.max(Math.abs(signal.r-y),Math.abs(signal.c-x))<=signal.radius;
          score+=weight*(hint ? 6 : 1);
        }
        if (score>=3) offer(w,entryRow,r,c,score);
      }
    }
    if (choices.length) return pick(choices);
  }

  function easy({ size, roundTicks, now, shots, radar, spotted, zones, guns, scouts, missiles = [], torpedoes = [], taunt,
                  carriers = [], searched = zones, signal }) {
    const inside = (r,c) => r >= 0 && c >= 0 && r < size && c < size;
    const sunk = new Set(shots.filter(s => s.sunk && s.ship).map(s => s.ship));
    const wrecks = new Set();
    const empty = new Map();
    const known = new Map();
    let lastHit;
    for (const s of shots) {
      if (s.sunk) {
        wrecks.add(s.r + ',' + s.c);
        for (const cell of s.cells || []) wrecks.add(cell.join(','));
      }
      // 只记实际走过的航迹。命中格不是空水域，自爆格还没做碰撞判定。
      if (!s.expired && s.trail && now-s.at<=2*roundTicks) {
        const clear=s.hit || s.contact || s.sunk || s.exploded || s.dud ? s.trail.slice(0,-1) : s.trail;
        for (const [r,c] of clear) empty.set(r+','+c,s.at);
      }
      if (s.expired || s.sunk || s.ghost || sunk.has(s.ship)) continue;
      if (s.gun && s.hit) lastHit = s;
      if ((s.gun || s.scout || s.missileLost) && !s.contact && !s.hit && !s.gunMiss && !s.intercepted)
        empty.set(s.r + ',' + s.c, s.at);
    }
    const vacant = (r,c,at) => empty.get(r + ',' + c) > at;
    function contact(r,c,at) {
      const key = r + ',' + c;
      if (inside(r,c) && !wrecks.has(key) && !vacant(r,c,at)) known.set(key,[r,c]);
    }
    // 玩家可以在两次齐射之间移走。即使休闲模式永久保留标记，也只追最近两轮的炮击。
    const recent = s => now - s.at <= 2 * roundTicks;
    for (const s of shots) {
      if (s.expired || s.sunk || s.ghost || sunk.has(s.ship) || !recent(s)) continue;
      if (s.hit || s.contact || s.gunMiss) contact(s.r,s.c,s.at);
      if (s.scout && s.contact) for (const [r,c] of s.cells || []) contact(r,c,s.at);
    }
    for (const p of radar) {
      if (p.contact && !sunk.has(p.ship)) contact(p.r,p.c,p.at ?? now);
    }
    for (const x of spotted) {
      if (!sunk.has(x.ship)) for (const [r,c] of x.cells || []) contact(r,c,now);
    }
    const targets = [...known.values()];

    // 有持续制导时优先打覆盖区内的舰，其次选能追踪移动的锁定弹。搜索弹也要有接触才发射。
    let missile;
    if (missiles.length && targets.length) {
      const covered = new Set(zones.filter(z=>z.sensor!=='snapshot').flatMap(z=>z.cells || []).map(p=>p.join(',')));
      const choices = [];
      let best = -1;
      for (const [r,c] of targets) for (const w of missiles) {
        if (!w.reaches(r,c)) continue;
        const score = w.air ? 0 : (covered.has(r+','+c) ? 2 : 0) + Number(w.lock) + 1;
        if (score > best) { choices.length = 0; best = score; }
        if (score === best) choices.push({...w.order,r,c});
      }
      if (choices.length) missile = pick(choices);
    }

    function aim(points) {
      const choices = guns.map(gun => ({
        gun, cells:points.filter(([r,c]) => gun.reaches(r,c))
      })).filter(x => x.cells.length);
      if (!choices.length) return;
      const {gun,cells} = pick(choices);
      const [r,c] = pick(cells);
      return {...gun.order,r,c};
    }

    let opening;
    if (!taunt && lastHit && recent(lastHit) && !vacant(lastHit.r,lastHit.c,lastHit.at)) {
      const {r,c,at} = lastHit;
      const neighbors = [[r-1,c],[r+1,c],[r,c-1],[r,c+1]].filter(([y,x]) =>
        inside(y,x) && !wrecks.has(y + ',' + x) && !vacant(y,x,at));
      opening = aim(neighbors) || aim([[r,c]]);
    }
    if (!taunt && !opening && targets.length && Math.random() < 0.65) opening = aim(targets);

    function scout(orders = []) {
      const available = scouts.filter(s => !orders.some(o => o.attacker === s.attacker) &&
        !guns.some(g => g.order.free && g.order.attacker === s.attacker));
      if (!available.length) return;
      const covered = new Set(zones.flatMap(z => z.cells || []).map(p => p.join(',')));
      const places = [];
      for (let r=1; r<size-1; r++) for (let c=1; c<size-1; c++) {
        const key = r + ',' + c;
        if (!covered.has(key) && !empty.has(key) && !wrecks.has(key)) places.push([r,c]);
      }
      if (!places.length) return;
      const [r,c] = pick(places);
      return {...pick(available),r,c};
    }
    if (!taunt && !opening && !targets.length && scouts.length && Math.random() < 0.3) opening = scout();
    const flights = carrierFlights({size,carriers,targets,spotted,searched,empty,wrecks,signal,missile});
    const weapons=torpedoes.filter(w=>w.order.attacker!==missile?.attacker);
    const torpedo=surfaceTorpedo({size,weapons,targets,empty,wrecks,searched,signal,taunt,
      chase:!!(opening && lastHit && recent(lastHit))});
    // 单技能点时让近距离雷击也有出手机会，避免长期被航母轮换占满。
    const close = torpedo && targets.length && size-1-torpedo.c<=6;
    const missions = flights.slice();
    if (torpedo) {
      if (close && Math.random()<0.4) missions.unshift(torpedo);
      else missions.push(torpedo);
    }
    return { targets, missile, missions, opening, scout,
      search:width=>searchPoint(size,width,searched,empty,wrecks,signal) };
  }

  // 比较整艘船的新位置，避免只挪动舰首，舰尾还压在原来的命中格上。
  function escapeScore(unit, cells, danger) {
    let distance = Infinity, overlap = 0, exposed = 0;
    for (const [r,c] of cells) {
      if (unit.hull.has(r + ',' + c)) overlap++;
      if (danger.has(r + ',' + c)) exposed++;
      for (const hit of unit.hits)
        distance = Math.min(distance, Math.max(Math.abs(r-hit.r), Math.abs(c-hit.c)));
    }
    const cleared = 1 - overlap / cells.length;
    const safety = (distance > 0 ? 0.45 : 0) + 0.1 * Math.min(3,distance) + 0.25 * cleared;
    return unit.priority * safety / (1 + exposed);
  }

  // 按行动点比较整组撤离方案。每艘舰每种费用只保留最安全的落点。
  function chooseEscapes(units, budget, destinations, danger) {
    let plans = Array.from({length:budget+1}, () => ({score:0,moves:[]}));
    for (const unit of units) {
      const best = new Map();
      for (const {r,c,cost,cells} of destinations(unit)) {
        if (cost > budget) continue;
        const score = escapeScore(unit,cells,danger);
        const current = best.get(cost);
        if (score <= 0 || (current && score < current.score)) continue;
        if (!current || score > current.score) best.set(cost,{score,points:[[r,c]]});
        else current.points.push([r,c]);
      }
      if (!best.size) continue;
      const next = plans.slice();
      for (const [cost,option] of best) {
        // 同样安全时随机选方向，避免每次都向棋盘上方撤离。
        const [r,c] = pick(option.points);
        const move = {key:unit.key,r,c,cost,score:option.score};
        for (let ap=move.cost; ap<=budget; ap++) {
          const prev = plans[ap-move.cost], score = prev.score + move.score;
          if (score > next[ap].score) next[ap] = {score,moves:[...prev.moves,move]};
        }
      }
      plans = next;
    }
    return plans[budget].moves;
  }

  function evasions(threats, budget, destinations, reserve) {
    const value = {carrier:85, battleship:80, cruiser:50, destroyer:28, frigate:9};
    const danger = new Set();
    const units = threats.map(({def,hp,age,hits,cells}) => {
      for (const p of hits) danger.add(p.r + ',' + p.c);
      // 主力舰、稀有舰和残血舰优先。没钱撤离的舰下回合还能再争取，旧情报逐轮降权。
      const worth = (value[def.category] || 20) + 3 * (def.rarity || 1);
      const urgency = 1 + (hp <= 1 ? 0.3 : 0) + 0.1 * Math.min(2,hits.length-1);
      const priority = worth * urgency / (1 + 0.3 * age);
      return {key:def.key,hits,priority,hull:new Set(cells.map(p=>p.join(',')))};
    });
    const moves = [];
    while (budget > 0 && units.length) {
      const choices = chooseEscapes(units,budget,destinations,danger);
      if (!choices.length) break;
      // 先在棋盘副本上落下最重要的一步，再重新校验其余舰的航路、占格与费用。
      const [move] = choices.sort((a,b)=>b.score-a.score);
      reserve(move);
      moves.push(move);
      budget -= move.cost;
      units.splice(units.findIndex(u=>u.key===move.key),1);
    }
    return moves;
  }

  // 模糊声源和监听方位只能指引航向。发射解只从本艇确切接触点和舰队共享目标中选。
  function torpedoAttack(contacts, weapons, origin) {
    const choices = [];
    for (const weapon of weapons) {
      for (const p of contacts) {
        const distance = Math.hypot(p.r-origin[0],p.c-origin[1]);
        if (!distance || distance > weapon.max || !weapon.allows(p)) continue;
        const risky = weapon.risk != null && distance >= weapon.risk;
        const score = (p.local ? 24 : 0) + (p.carrier ? 3 : 0) - distance -
          (risky ? 5 : 0) - (weapon.skill==='torpedo' ? 1 : 0);
        choices.push({weapon,p,score});
      }
    }
    return choices.sort((a,b)=>b.score-a.score)[0];
  }

  // 只用方位、模糊声源和已搜索的格子选侦察中心，声源本身不能用于锁定。
  function subSearchPoint({size,bow,scope,sound,covered,matchesBearing}) {
    const [y,x]=bow, reach=scope?5:size;
    let high=-Infinity, best=[];
    for (let r=Math.max(1,y-reach);r<=Math.min(size-2,y+reach);r++) {
      for (let c=Math.max(1,x-reach);c<=Math.min(size-2,x+reach);c++) {
        const dy=r-y, dx=c-x, distance=Math.max(Math.abs(dy),Math.abs(dx));
        if (!scope && distance<=5) continue;
        let fresh=0;
        for (let i=r-1;i<=r+1;i++) for (let j=c-1;j<=c+1;j++)
          if (!covered.has(i+','+j)) fresh++;
        if (!fresh) continue;
        const gap=Math.min(...sound.map(p=>Math.max(Math.abs(p.r-r),Math.abs(p.c-c))));
        const score=fresh+(matchesBearing(r,c)?10:0)+Math.max(0,12-3*gap);
        if (score>high) { high=score; best=[]; }
        if (score===high) best.push([r,c]);
      }
    }
    return pick(best);
  }

  function subDecoyPoint({size,hull,contacts}) {
    const [y,x]=hull.at(-1), points=[];
    // 留一格余量，下一轮静默转移后仍能受诱饵保护。
    for (let r=Math.max(0,y-2);r<=Math.min(size-1,y+2);r++)
      for (let c=Math.max(0,x-2);c<=Math.min(size-1,x+2);c++) {
        if (Math.max(Math.abs(r-y),Math.abs(c-x))!==2 ||
            hull.some(([a,b])=>a===r && b===c) || contacts.some(p=>p.r===r && p.c===c)) continue;
        points.push([r,c]);
      }
    return pick(points);
  }

  function submarineCourse({size, routes, hull, contacts, sound, bearings, hydrophone, flee, visited}) {
    if (!routes.length) return;
    const bow = hull.at(-1);
    const gap = ([r,c],p) => Math.max(Math.abs(r-p.r),Math.abs(c-p.c));
    const closest = (cells,points) => Math.min(...cells.map(cell=>Math.min(...points.map(p=>gap(cell,p)))));
    const bearing = bearings[0];
    const dy = bearing?.includes('上') ? -1 : bearing?.includes('下') ? 1 : 0;
    const dx = bearing?.includes('左') ? -1 : bearing?.includes('右') ? 1 : 0;
    const nearest = points => points.slice().sort((a,b)=>gap(bow,a)-gap(bow,b))[0];
    const goal = nearest(contacts.filter(p=>p.local)) || nearest(contacts) || nearest(sound);
    const old = new Set(hull.map(p=>p.join(',')));
    const best = [];
    let high = -Infinity;
    for (const route of routes) {
      const {cells,speed,cost,sight} = route;
      const [r,c] = cells.at(-1);
      const clearance = closest(cells,contacts);
      const direction = (r-bow[0])*dy + (c-bow[1])*dx;
      let score;
      if (flee) {
        // 整艇脱离暴露格和贴身探测区，同时拉开与已知敌舰的距离。
        const separation = Math.min(...cells.flatMap(([y,x])=>hull.map(([a,b])=>Math.max(Math.abs(y-a),Math.abs(x-b)))));
        score = 7 * separation + speed - cells.filter(p=>old.has(p.join(','))).length * 4;
        if (contacts.length) score += 12 * Math.min(clearance,6);
        else if (goal) score += 5 * gap([r,c],goal);
        else score -= 4 * direction;
      } else {
        // 搜索时按艇艏实际视野计算新增覆盖，避免在已扫过的海域打转。
        let fresh = 0;
        for (let y=Math.max(0,r-sight); y<=Math.min(size-1,r+sight); y++)
          for (let x=Math.max(0,c-sight); x<=Math.min(size-1,c+sight); x++)
            if (!visited.has(y+','+x)) fresh++;
        score = fresh - 0.6 * cost;
        if (goal) {
          // 鱼雷冷却或技能点不足时，在接触点附近保持距离，不撞向舰体。
          const desired = contacts.length ? 3 : 2;
          score -= 13 * Math.abs(gap([r,c],goal)-desired);
        } else if (bearing) {
          // 水听器刚好能听到视野外一圈。向该方向探进一格即可，冲两格容易贴脸暴露。
          score += 9 * direction;
          if (hydrophone && Math.max(Math.abs(r-bow[0]),Math.abs(c-bow[1]))>1) score -= 40;
        }
      }
      if (clearance <= 1) score -= 100;
      if (score > high) { high = score; best.length = 0; }
      if (score === high) best.push(route);
    }
    return pick(best);
  }

  // 精确接触可以锁定，模糊接触只有搜索中心和误差范围，不携带艇号。
  function antiSubmarine({fixes, areas, stations, weapons}) {
    const distance = (hull,r,c) => Math.min(...hull.map(([y,x])=>Math.max(Math.abs(y-r),Math.abs(x-c))));
    let best, high = -Infinity;
    function offer(w,r,c,score,extra) {
      if (score <= high || !w.allows(r,c)) return;
      high = score;
      best = {asw:true,attacker:w.ship.key,skill:w.skill,r,c,...extra};
    }

    for (const w of weapons) {
      const {skill,sk} = w;
      if (sk.helicopter) {
        for (const target of fixes) for (const [r,c] of target.cells) offer(w,r,c,76);
        continue;
      }
      const lock = sk.lockOnly || sk.optionalLock || skill==='asroc';
      const lethal = skill==='hedgehog' || skill==='aswMortar';
      if (!lethal && !sk.homing && !w.hunter && !['depthCharge','aswRocket'].includes(skill)) continue;
      for (const target of fixes) for (const [r,c] of target.cells) {
        const score = lock ? 100 : lethal ? 90 : sk.homing ? 80 : w.hunter ? 60 : 70;
        offer(w,r,c,score,lock ? {lock:target.key} : undefined);
        // 边缘目标可用爆区覆盖。跟踪武器必须直接点选艇体才能锁定。
        if (sk.lockOnly || w.hunter) continue;
        const radius = sk.radius ?? 1;
        for (let dy=-radius;dy<=radius;dy++) for (let dx=-radius;dx<=radius;dx++) {
          if (!dy && !dx || (skill==='hedgehog' && Math.abs(dy)+Math.abs(dx)>1)) continue;
          offer(w,r+dy,c+dx, (lock?80:score)-5-Math.max(Math.abs(dy),Math.abs(dx)));
        }
      }
    }
    if (best) return best;
    // 近处优先主动声呐，够不到时让友舰协同、派反潜机或投放浮标。
    for (const {r,c,radius=2,patrol} of areas) for (const w of weapons) {
      const {skill,ship,sk} = w;
      if (skill==='activeSonar' || skill==='dualSonar') {
        const reach = sk.radius || 4;
        const cover = s => Math.min(radius,reach-distance(s.cells,r,c));
        const own = cover(ship);
        const origin = {r:ship.r,c:ship.c,dir:ship.dir};
        if (skill==='activeSonar') {
          if (own>=0) offer(w,ship.r,ship.c,80+own,{origin});
        } else {
          for (const p of stations) {
            if (p.key===ship.key) continue;
            const other = cover(p);
            if (Math.max(own,other)<0) continue;
            const partner = {key:p.key,r:p.r,c:p.c,dir:p.dir};
            offer(w,p.r,p.c,80+Math.max(own,other)+(other>=0?1:0),{origin:{...origin,partner}});
          }
        }
      } else if (sk.helicopter && skill!=='waspHunt') {
        offer(w,r,c,73);
      } else if (skill==='gannet' || skill==='aswBeacon') {
        offer(w,r,c,skill==='gannet'?72:65);
      } else if (skill==='passiveBuoy') {
        offer(w,r,c,55);
      } else if (patrol && skill==='depthCharge') {
        offer(w,r,c,35);
      } else if (!sk.lockOnly && (sk.locate || (sk.homing && sk.radius))) {
        // 能自行搜索的机组也可在吊放声呐后攻击。没有精确定位时始终按区域搜索。
        const scans = sk.locate;
        offer(w,r,c,(scans?72:45)+Math.min(radius,sk.radius));
      }
    }
    return best;
  }

  window.SeaSoloAI = { easy, evasions, torpedoAttack, subSearchPoint, subDecoyPoint, submarineCourse, antiSubmarine };
})();
