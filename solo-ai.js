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
  function surfaceTorpedo({size, weapons, targets, empty, wrecks, searched, signal, taunt, chase, searchValue}) {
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
    if (taunt || (!searchValue && !signal && Math.random()>=0.35)) return;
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
          score+=weight*(searchValue ? searchValue(y,x) : hint ? 6 : 1);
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

  // 按战报发生时刻计算记忆，反复规划不能刷新旧情报。
  function analyzeSea({memory={},epoch,size,now,roundTicks,shots,radar,spotted,zones,signal,forced,shortMemory=false}) {
    if (!memory.cells || memory.epoch!==epoch || memory.size!==size || now<memory.now) {
      memory.cells=new Map();
      memory.damage=new Map();
      memory.epoch=epoch;
      memory.size=size;
    }
    memory.now=now;
    // 普通档只用最近一轮的战报重估损伤，保留仍在生效的航拍读数。
    if (shortMemory) memory.damage.clear();
    const retention=shortMemory?1:6;
    const cells=memory.cells, current=new Set(), wrecks=new Set(), empty=new Map();
    const sunk=new Set(shots.filter(s=>s.sunk && s.ship).map(s=>s.ship));
    const visible=new Map(), covered=new Set();
    const inside=(r,c)=>r>=0 && c>=0 && r<size && c<size;
    const age=at=>(now-at)/roundTicks;
    function observe(r,c,at,source,ship) {
      if (!inside(r,c) || age(at)>retention || (ship && sunk.has(ship))) return;
      const key=r+','+c;
      const p=cells.get(key) || {r,c,seen:-Infinity,clear:-Infinity};
      cells.set(key,p);
      if (!source) {
        p.clear=Math.max(p.clear,at);
        return;
      }
      if (at<p.seen) return;
      const strength={track:100,radar:90,hit:84,contact:75}[source];
      if (at===p.seen && current.has(key) && p.strength>strength) return;
      Object.assign(p,{seen:at,ship,strength,source});
      current.add(key);
    }
    for (const s of shots) {
      if (s.sunk) {
        wrecks.add(s.r+','+s.c);
        for (const p of s.cells||[]) wrecks.add(p.join(','));
        continue;
      }
      if (s.expired || s.ghost || s.intercepted || !Number.isFinite(s.at)) continue;
      if (s.trail) {
        const clear=s.hit || s.contact || s.exploded || s.dud ? s.trail.slice(0,-1) : s.trail;
        for (const [r,c] of clear) observe(r,c,s.at);
      }
      if (s.hit || s.contact || s.gunMiss) {
        observe(s.r,s.c,s.at,s.hit?'hit':'contact',s.ship);
        if (s.scout) for (const [r,c] of s.cells||[]) observe(r,c,s.at,'contact',s.ship);
      } else if (s.gun || s.scout || s.missileLost) observe(s.r,s.c,s.at);
    }
    for (const p of radar) observe(p.r,p.c,p.updated??p.at??now,p.contact?'radar':null);
    for (const z of zones) for (const [r,c] of z.cells||[]) {
      covered.add(r+','+c);
      observe(r,c,z.sensor==='snapshot' ? z.at??now : now);
    }
    for (const x of spotted) for (const [r,c] of x.cells||[]) {
      if (x.ship) {
        if (!visible.has(x.ship)) visible.set(x.ship,new Set());
        visible.get(x.ship).add(r+','+c);
      }
      observe(r,c,now,'track',x.ship);
    }
    for (const [r,c] of forced||[]) {
      const p=cells.get(r+','+c);
      if (p?.source!=='track' || p.seen!==now) observe(r,c,now,'track');
    }
    // 只有本轮仍可见的情报能变成射击接触。失联点仅提高周围搜索价值。
    const confidence=new Map(), interest=new Float32Array(size*size);
    function hint(y,x,radius,weight) {
      for (let r=Math.max(0,y-radius);r<=Math.min(size-1,y+radius);r++)
        for (let c=Math.max(0,x-radius);c<=Math.min(size-1,x+radius);c++) {
          const d=Math.max(Math.abs(y-r),Math.abs(x-c));
          const i=r*size+c;
          interest[i]=Math.max(interest[i],weight*(radius+1-d)/(radius+1));
        }
    }
    for (const [key,p] of cells) {
      if (wrecks.has(key) || sunk.has(p.ship) || age(Math.max(p.seen,p.clear))>retention) {
        cells.delete(key);
        continue;
      }
      if (visible.has(p.ship) && !visible.get(p.ship).has(key)) p.clear=now;
      const cleared=p.clear>p.seen || (p.clear===p.seen && p.source!=='track' && covered.has(key));
      if (cleared && age(p.clear)<=2) empty.set(key,p.clear);
      if (!Number.isFinite(p.seen) || age(p.seen)>Math.min(4,retention)) continue;
      const elapsed=age(p.seen);
      if (current.has(key) && !cleared && elapsed<=2 &&
          (!forced || forced.some(([r,c])=>r===p.r && c===p.c))) {
        confidence.set(key,p.strength-15*elapsed);
      } else if (!visible.has(p.ship) && !(shortMemory && cleared)) {
        hint(p.r,p.c,Math.min(3,1+Math.ceil(elapsed)),Math.max(1,6-elapsed));
      }
    }
    if (signal) hint(signal.r,signal.c,signal.radius||2,4);
    const targets=[...confidence.keys()].sort((a,b)=>confidence.get(b)-confidence.get(a))
      .map(k=>k.split(',').map(Number));
    function value(r,c) {
      const key=r+','+c;
      if (!inside(r,c) || wrecks.has(key) || empty.has(key) || covered.has(key) || confidence.has(key)) return 0;
      const recent=age(cells.get(key)?.clear);
      return (recent<5 ? 0.4 : 1)+interest[r*size+c];
    }
    return {targets,confidence,empty,wrecks,value,cells,damage:memory.damage};
  }

  // 目标以舰为单位。型号仅来自侦察，普通命中的内部舰号不能用来查询图鉴。
  function surfaceTargets(input,sea) {
    const {models=new Map(),fleetRole={},spotted,shots,taunt}=input;
    const groups=[], owner=new Map(), identified=new Map();
    function track(points,model={},id) {
      const t={points:[],id,model,aims:[],axis:null};
      for (const p of points) {
        const key=p.join(',');
        if (!sea.confidence.has(key) || owner.has(key)) continue;
        owner.set(key,t);
        t.points.push(p);
      }
      if (t.points.length) groups.push(t);
    }
    // 多个传感器可能同时报告同一艘舰，保留信息更完整的一份。
    for (const x of spotted) {
      if (!models.has(x.ship) || x.sensor==='radar' || x.sensor==='warning') continue;
      if (!identified.has(x.ship)) identified.set(x.ship,[]);
      identified.get(x.ship).push(...(x.cells||[]));
    }
    for (const s of shots) if (s.scout && !s.expired && !s.ghost && models.has(s.ship) && !identified.has(s.ship))
      identified.set(s.ship,s.cells||[]);
    for (const [id,points] of identified) track(points,models.get(id),id);
    for (const x of spotted) {
      if (x.sensor==='warning') track(x.cells||[],{category:x.category});
      if (x.sensor==='exposed') track(x.cells||[]);
    }
    // 匿名弹着只作几何推断。两发同轮命中可跨一个未知格，不能跨过探空格或其它目标。
    const pending=new Map(sea.targets.filter(p=>!owner.has(p.join(','))).map(p=>[p.join(','),p]));
    for (const [key,point] of pending) {
      const line=[point];
      pending.delete(key);
      for (let i=0;i<line.length;i++) {
        const [r,c]=line[i];
        for (const [dr,dc] of [[1,0],[-1,0],[0,1],[0,-1]]) {
          const next=(r+dr)+','+(c+dc);
          let key=next;
          if (!pending.has(next)) {
            const far=(r+2*dr)+','+(c+2*dc);
            const a=sea.cells.get(r+','+c), b=sea.cells.get(far);
            if (!pending.has(far) || a.source!=='hit' || b.source!=='hit' ||
                a.seen!==b.seen || !sea.value(r+dr,c+dc)) continue;
            key=far;
          }
          line.push(pending.get(key));
          pending.delete(key);
        }
      }
      track(line);
    }
    // 同轮同格的多发伤害合计一次。只认当时可归属的落点，重新规划或换舰占格不会重复记账。
    const impacts=new Map(), totals=new Map();
    for (const s of shots) {
      if (!s.damage || s.expired || s.ghost) continue;
      const key=s.r+','+s.c, id=owner.get(key)?.id;
      if (!id || s.at<sea.cells.get(key).clear) continue;
      const event=s.at+'/'+key;
      const amount=(impacts.get(event)||0)+s.damage;
      impacts.set(event,amount);
      if (!sea.damage.has(event) || sea.damage.get(event).id===id) sea.damage.set(event,{id,amount});
    }
    for (const {id,amount} of sea.damage.values()) totals.set(id,(totals.get(id)||0)+amount);
    for (const t of groups) {
      const {model:m,points}=t, tags=m.tags||[];
      const rows=points.map(p=>p[0]), cols=points.map(p=>p[1]);
      const top=Math.min(...rows), bottom=Math.max(...rows), left=Math.min(...cols), right=Math.max(...cols);
      const h=bottom-top+1, w=right-left+1;
      const width=m.width||1, length=m.len||5;
      if (w>width && h<=width && w<=length) t.axis='h';
      if (h>width && w<=width && h<=length) t.axis='v';
      // 航拍读数优先。其余为战报估算，无法确认的修理可能造成误差。
      t.hp=m.photo??(m.hp ? Math.max(1,m.hp-(totals.get(t.id)||0)) : undefined);
      const threat=(fleetRole.subs && tags.includes('反潜')?12:0)+
        (fleetRole.air && tags.includes('编队防空')?10:0)+
        (fleetRole.missiles && tags.includes('导弹拦截')?11:0);
      t.priority=({carrier:10,battleship:7,cruiser:4,destroyer:2,frigate:1}[m.category]||0)+
        Math.min(16,threat)+(tags.includes('反舰导弹')?4:0)+(t.hp===1?24:t.hp===2?11:0);
      for (const [r,c] of points) {
        const neighbors=points.filter(([y,x])=>Math.max(Math.abs(y-r),Math.abs(x-c))===1).length;
        const confidence=sea.confidence.get(r+','+c);
        const offCenter=Math.abs(r-(top+bottom)/2)+Math.abs(c-(left+right)/2);
        t.aims.push({r,c,confidence,coverage:Math.min(5,neighbors*1.5)-0.5*offCenter});
      }
      t.aims.sort((a,b)=>b.confidence+b.coverage-a.confidence-a.coverage);
      t.rank=t.priority+0.55*t.aims[0].confidence+t.aims[0].coverage;
      if (!t.axis || taunt || !points.some(p=>sea.cells.get(p.join(',')).source==='hit')) continue;
      const horizontal=t.axis==='h', start=horizontal?left:top, end=horizontal?right:bottom;
      // 中间缺口优于两端。全长已知时不继续延伸，双格宽舰需超过舰宽才判定方向。
      const guesses=[];
      for (let cross=horizontal?top:left;cross<=(horizontal?bottom:right);cross++) {
        for (let i=start-1;i<=end+1;i++) {
          const [r,c]=horizontal?[cross,i]:[i,cross];
          const gap=i>=start && i<=end;
          if (owner.get(r+','+c)===t) continue;
          if (!sea.value(r,c)) {
            if (gap) t.axis=null;
            continue;
          }
          if (!gap && end-start+1>=length) continue;
          guesses.push({r,c,confidence:Math.min(...t.aims.map(a=>a.confidence)),coverage:gap?9:4,inferred:true});
        }
      }
      if (t.axis) t.aims.push(...guesses);
    }
    groups.sort((a,b)=>b.rank-a.rank);
    return {groups,owner};
  }

  // 只估算已识别舰艇的防空圈。没有识别的接触不会暴露护航舰或拦截开关。
  function defenseRisk(input,groups,r,c,sk,missile,flight) {
    let risk=0, interference=0;
    const rate=input.interceptionRate || (base=>base);
    const profile=missile && input.missileProfile?.(sk);
    const standoff=sk.guideDistance??sk.standoffDistance??0;
    for (const t of groups) {
      const d=Math.min(...t.points.map(([y,x])=>Math.hypot(y-r,x-c)));
      if (!missile) {
        const wing=t.model.fighters;
        if (wing && input.canReachAircraft?.(wing,sk,!!sk.jet))
          risk+=16*rate(sk.jet?wing.jetRate:wing.rate,wing,sk.ecm)*Math.min(2,wing.size);
        if (!sk.jet && !standoff) {
          if (d===0 && t.model.tags?.includes('自身防空')) interference+=4;
          if (d>0 && d<=3 && t.model.tags?.includes('编队防空') && !t.model.defenses?.length) interference+=5;
        }
      }
      for (const aa of t.model.defenses||[]) {
        const factor=aa.radar && aa.aaType==='missile' && t.jammed?0.5:1;
        if (missile && aa.missileInterceptRate && profile &&
            t.points.some(([y,x])=>input.coversRoute(y,x,aa,r,c,profile))) {
          risk+=36*aa.missileInterceptRate*(aa.interceptBurst||1)*profile.pathFactor*profile.speedFactor*factor;
        } else if (!missile && aa.aircraftInterceptRate && d+standoff<=aa.airReach) {
          risk+=32*rate(aa.aircraftInterceptRate,aa,sk.ecm)*factor;
        } else continue;
        if (flight && aa.radar && aa.aaType==='missile' && !t.jammed) (flight.threats??=new Set()).add(t);
      }
    }
    // 首机护航只免除传统防空散布，不能抵消击落概率。
    if (flight?.protectedLead) interference*=1-1/(sk.shells||1);
    else if (flight && interference && (sk.carrierBomb || sk.torpedoBomber)) flight.escort=true;
    return Math.min(30,risk+interference);
  }

  // 鱼雷先撞上的舰才是这条航线的目标。穿过多格只提高容错，不重复计算伤害。
  function torpedoLine(w,t,{r,c},size,owner,taunt) {
    const edge=size-1;
    let best;
    for (let row=0;row<size;row++) {
      const distance=Math.hypot(row-r,edge-c);
      if (!distance || distance>w.max) continue;
      const aim=w.aim(row,r,c);
      // 双联鱼雷瞄准两条航迹之间，实际要撞击的舰格已在外层验证。
      if (!aim || (taunt && !w.canAim(...aim))) continue;
      let lanes=0, span=0, first=Infinity;
      for (const path of w.paths(row,...aim)) {
        let count=0;
        for (const p of path) {
          const hit=owner.get(p.join(','));
          if (hit && hit!==t) break;
          if (hit===t) {
            first=Math.min(first,Math.hypot(row-p[0],edge-p[1]));
            count++;
          }
        }
        if (count) lanes++;
        span=Math.max(span,count);
      }
      if (!lanes) continue;
      const risk=w.risk==null?0:Math.max(0,first-w.risk+1);
      const score=2*(span-1)+4*(lanes-1)-distance*0.35-first*w.angle/12-4*risk;
      if (!best || score>best.score) best={score,entryRow:row,r:aim[0],c:aim[1]};
    }
    return best;
  }

  function weaponScore(sk,kind,t,a) {
    const gun=kind==='gun', torpedo=kind==='torpedo' || sk.torpedoBomber;
    const armor=gun?t.model.armor:torpedo?t.model.belt:0;
    const max=sk.damageMax??(torpedo?3:2), mean=((sk.damageMin??max)+max)/2;
    if (max<=(armor||0)) return -Infinity;
    const spread=gun || kind==='strike' ? sk.spread||0 : 0;
    const accuracy=(t.tracked?sk.trackedAccuracy:undefined)??sk.accuracy??1;
    const shells=sk.shells||1, hit=accuracy*(1-(sk.dudChance||0));
    const power=Math.max(0.25,mean-(armor||0))*hit*Math.sqrt(shells)/(1+spread*0.32);
    const damage=Math.min(t.hp??5,power);
    const waste=t.hp ? Math.max(0,power-t.hp) : 0;
    const reserve=(sk.cooldown||0)*1.5+(Number.isFinite(sk.left)?sk.left===1?7:2:0);
    const finish=t.hp && power>=t.hp ? 5 : 0;
    const economy=t.hp===1 && gun && max<=2 ? 8 : 0;
    return 30+0.5*a.confidence+t.priority+a.coverage+damage*6+finish+economy-
      Math.min(12,waste*3)-reserve;
  }

  // 按功能估算舰队缺口。只比较候选卡公开的可选范围，选牌不预抽舰船。
  function rogueShipValue(d,s) {
    const has=tag=>d.tags?.includes(tag);
    let value=2*(d.rarity||1)+Math.min(10,d.hp||0)+(d.honored?3:0);
    if (!s.categories[d.category]) value+=5;
    if (!s.scouts && (has('航空侦察') || has('对海雷达'))) value+=12;
    if (!s.asw && has('反潜')) value+=s.subThreat?22:5;
    if (!s.aa && has('编队防空')) value+=s.airThreat?16:4;
    if (!s.air && has('航空打击')) value+=8;
    if (!s.missiles && has('反舰导弹')) value+=6;
    return value;
  }

  function rogueDraft(cards,picks,s) {
    const rated=cards.map(({type,kind,meta,possible,fit,index})=>{
      let score=meta.rarity*4,group=kind;
      if (kind==='reinforce') {
        score+=(s.size<=3?39:19)+fit+(meta.pair?16:0);
        group=meta.tags==='反潜'?'asw':meta.tags==='编队防空'?'aa':'reinforce';
      } else if (kind==='replace') {
        score+=Math.min(48,12+fit);
      } else if (kind==='heal' || kind==='groupHeal') {
        const usable=s.wounds.filter(w=>!meta.critical || w.hp<=2);
        const amount=usable.slice(0,meta.limit||1).reduce((n,w)=>n+Math.min(w.lost,meta.heal||meta.groupHeal),0);
        score+=amount*9+(usable.some(w=>w.hp<=2)?28:0)+(amount?10:3);
        group='repair';
      } else if (kind==='intel') {
        score+=(s.targets?8:32)+(s.scouts?0:15)+(type==='airWarning'?12:0);
      } else if (kind==='resources') {
        const extra=type==='privilege' || type==='assault';
        score+=extra?(s.size>1 && s.targets?38:16):(s.danger && s.ap<3?38:6);
        group=extra?'extra':'mobility';
      } else if (kind==='attack') {
        score+=type==='landAir'?(s.targets?38:20):s.guns?(s.targets?27:12):-35;
        group=type==='landAir'?'air':'gun';
      } else if (kind==='buff') {
        if (type==='repairCrew') { score+=s.wounds.length?27:5; group='repair'; }
        else if (type==='aaCurtain') score+=s.airThreat?30:1;
        else if (type==='smokeScreen' || type==='coldAnchor') score+=s.danger?31:8;
        else if (type==='fuelTrain') score+=s.ap<4?28:10;
        else score+=s.targets?28:14;
      } else if (kind==='tactical') {
        if (['coldLine','coldPatrol','coldBuoy','coldQuiet'].includes(type)) {
          group='asw';
          score+=s.subThreat?40:5;
        } else if (type==='coldRelief') score+=s.losses?36:5;
        else score+=s.targets?22:11;
      }
      if (!kind || !possible) score-=110;
      if (s.round<meta.from) score-=Math.min(30,(meta.from-s.round)*3);
      score-=s.hand.filter(k=>k===type).length*18;
      return {index,type,group,score};
    });
    // 同一批次一起比较，避免两张牌争用唯一的残血舰或重复解决同一个缺口。
    let best=-Infinity,choice=[];
    function visit(from,selected,total) {
      if (selected.length===picks) {
        if (total>best) { best=total; choice=selected; }
        return;
      }
      for (let i=from;i<=rated.length-(picks-selected.length);i++) {
        const card=rated[i];
        const duplicate=selected.some(x=>x.group===card.group);
        const penalty=duplicate?(card.group==='reinforce'?6:card.group==='repair'?(s.wounds.length>1?9:55):24):0;
        visit(i+1,selected.concat(card),total+card.score-penalty);
      }
    }
    visit(0,[],0);
    return choice.map(x=>x.index);
  }

  // 特权允许同舰再用另一种就绪武器。先形成不花卡的合法计划，再与另一艘舰出击比较。
  function rogueFollowUp(base,candidates) {
    const attack=x=>['gun','strike','torpedo','missile'].includes(x.kind) && !x.inferred && !x.order.free;
    const spent=new Set(base.flatMap(x=>[x.finish,x.secondary]).filter(Boolean));
    const extra=candidates.filter(x=>{
      if (!attack(x) || x.prepare || x.order.branch || spent.has(x.target) ||
          (x.rangeCard && base.some(a=>a.rangeCard))) return false;
      const previous=base.find(a=>a.order.attacker===x.order.attacker);
      if (!previous || !attack(previous) || previous.order.skill===x.order.skill) return false;
      if (x.order.skill==='pearlHarbor' && base.some(a=>a.order.skill==='pearlHarbor')) return false;
      return previous.target!==x.target || (x.hp>=5 && !previous.secondaryTarget);
    }).sort((a,b)=>b.score-a.score)[0];
    return extra?base.concat(extra):base;
  }

  // 按技能机制分派，同一技能可以由多艘功勋舰复用。图鉴覆盖测试会报告尚未分类的主动技能。
  const honorRoles=Object.freeze({
    doolittleRaid:'strike',pearlHarbor:'strike',lexingtonFire:'strike',taranto:'strike',
    columbiaTorpedo:'torpedo',airPatrol:'reaction',cabotPatrol:'patrol',fireFirst:'salvo',
    rapidRepair:'repair',fullRepair:'repair',luckyShip:'shield',unsinkable:'shield',survival:'shield',
    lastCrane:'reserve',tigerEnd:'boost',decoy:'bait',homeBombard:'disable',finalDeclaration:'disable',
    modernize:'refit',beachShip:'withdraw',narrowEscape:'withdraw',floatingAA:'flak',sacrifice:'revive',
    malta:'truce',nightRam:'ram',woundedCharge:'charge'
  });

  function honorScore(skill,s) {
    const {hp,loss,danger,targets,others}=s;
    switch (honorRoles[skill]) {
      case 'repair':
        if (!loss || (loss<2 && !danger)) return 0;
        return hp<=2?146:loss>=3?122:danger?103:65;
      case 'shield':
        if (skill==='luckyShip') return s.lucky?0:s.fleetDanger?120:targets?45:73;
        if (skill==='survival' && s.protected) return 0;
        return danger || hp<=2 ? (hp<=2?132:100) : skill==='unsinkable'?69:0;
      case 'reserve': return others && !s.fleetDanger && !targets?81:0;
      case 'boost': return s.japanese && !danger && targets?94+Math.min(24,12*s.japanese):0;
      case 'bait': return !danger && hp>=3 && s.criticalAlly && !targets?83:0;
      case 'disable':
        if (skill==='homeBombard') return s.activeFoes? (s.activeFoes===1?118:84):0;
        return s.foes? (targets?75:90):0;
      case 'refit': return !targets && (s.round<=3 || loss>=3) && (others || s.round<=3)?77:0;
      case 'withdraw': return s.backup && hp<=2?146:0;
      case 'flak': return hp<=3 && s.airThreat && (danger || s.fleetDanger)?105:0;
      case 'revive': return s.wreck?119+Math.min(20,s.wreck.hp*2):0;
      case 'truce': return s.foes>1 && others && s.outmatched && !targets?86:0;
      case 'charge': return loss && s.canCharge && (danger || hp<=2 || targets)?(hp<=2?134:91):0;
      default: return 0;
    }
  }

  // 逐舰比较行动组合。免费技能也占用舰船，反潜和区域搜索每轮各保留一个任务。
  function selectActions(candidates,budget,existing=[]) {
    // 一轮只能发起一次联合齐射。分别固定各组参战舰，再用剩余舰船和技能点比较整轮收益。
    const salvos=candidates.filter(x=>x.followers);
    if (salvos.length) {
      const singles=candidates.filter(x=>!x.followers);
      let best=selectActions(singles,budget,existing);
      const total=list=>list.reduce((sum,x)=>sum+x.score,0);
      if (budget<1 || existing.some(o=>o.linked)) return best;
      for (const salvo of salvos) {
        const team=[salvo.order,...salvo.followers];
        if (team.some(a=>existing.some(o=>o.attacker===a.attacker))) continue;
        // 齐射预计已足够时让其余火力转向，仍有少量剩余耐久时降低追加重武器的收益。
        const remaining=salvo.hp-salvo.power;
        const rest=[];
        for (const x of singles) {
          if (x.target!==salvo.target && x.secondaryTarget!==salvo.target && x.finish!==salvo.target) rest.push(x);
          else if (remaining>0) rest.push({...x,score:x.score-Math.round(Math.max(0,3-remaining)*12)});
        }
        const plan=[salvo,...selectActions(rest,budget-1,existing.concat(team))];
        if (total(plan)>total(best)) best=plan;
      }
      return best;
    }
    const groups=new Map();
    for (const option of candidates) {
      const key=option.order.attacker;
      if (key && existing.some(o=>o.attacker===key)) continue;
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(option);
    }
    let states=new Map([['0/',{score:0,cost:0,flags:0,choices:[],reserved:[]}]]);
    for (const options of groups.values()) {
      const next=new Map(states);
      for (const state of states.values()) for (const option of options) {
        const cost=state.cost+(option.order.free?0:1);
        const flag=option.kind==='scan'?1:option.order.asw?2:option.kind==='sweepAir'?4:option.kind==='jam'?8:
          option.order.skill==='pearlHarbor'?16:honorRoles[option.order.skill]==='withdraw'?32:option.rangeCard?64:0;
        if (cost>budget || (state.flags&flag)) continue;
        // 同一艘舰无需重复补刀、放烟或派遣护航机。
        const {skill,target,attacker}=option.order;
        const task=option.finish || (skill==='smokeCover' || skill==='smokeEscape' ? 'smoke/'+(target||attacker) :
          skill==='escortFlight' ? 'escort/'+target : null);
        const tasks=[task,option.secondary].filter(Boolean);
        if (tasks.some(id=>state.reserved.includes(id))) continue;
        const reserved=tasks.length?state.reserved.concat(tasks).sort():state.reserved;
        const flags=state.flags|flag, key=cost+'/'+flags+'/'+reserved.join('|'), score=state.score+option.score;
        if (score<=(next.get(key)?.score??0)) continue;
        next.set(key,{cost,flags,score,choices:state.choices.concat(option),reserved});
      }
      states=next;
    }
    return [...states.values()].reduce((best,s)=>s.score>best.score?s:best).choices;
  }

  // 同一数据链、同一合法落点才可齐射。按预计穿透伤害逐舰追加，保留较小的组合参与比较。
  function salvoOptions(lines,candidates) {
    const best=new Map();
    for (const line of lines.values()) {
      if (line.length<2) continue;
      line.sort((a,b)=>b.score-a.score);
      const lead=line[0], followers=[];
      let power=lead.power, score=lead.score;
      for (const extra of line.slice(1,lead.limit)) {
        const gain=Math.min(lead.hp-power,extra.power);
        if (gain<1.2) break;
        power+=gain;
        score+=gain*6-Math.max(2,lead.score-extra.score)*0.4;
        followers.push({...extra.order,linked:true,free:true});
        const id=lead.target+'/'+[lead.order,...followers].map(o=>o.attacker).sort().join('/');
        if (Math.round(score)<=(best.get(id)?.score??lead.score)) continue;
        best.set(id,{order:{...lead.order,linked:true,free:false},kind:'salvo',score:Math.round(score),
          followers:followers.slice(),hp:lead.hp,risk:lead.risk,power,target:lead.target});
      }
    }
    candidates.push(...best.values());
  }

  function normal(input) {
    const {now,roundTicks,epoch,memory={}}=input;
    // 同一回合移动预判与最终排令使用同一选择。普通档偶尔用炮火试探未知海域。
    if (memory.probe?.epoch!==epoch || memory.probe?.at!==now)
      memory.probe={epoch,at:now,preferGun:Math.random()>=0.65};
    // 淘汰旧战报，避免从全局历史重新识别舰型、恢复战损。已沉舰仍是公开信息。
    const shots=input.shots.filter(s=>s.sunk || now-s.at<=roundTicks);
    return planSurface({...input,memory,shots,shortMemory:true,preferGun:memory.probe.preferGun});
  }

  function hard(input) {
    return planSurface(input);
  }

  function planSurface(input) {
    const {size,guns,scouts,carriers=[],missiles=[],torpedoes=[],taunt}=input;
    const sea=analyzeSea(input), {empty,wrecks,value}=sea;
    const {groups,owner}=surfaceTargets(input,sea);
    // 普通档只同时筹划攻击两个目标，其他可见舰仍会挡住鱼雷并提供防空。
    const focus=input.shortMemory?groups.slice(0,2):groups;
    const targets=focus.flatMap(t=>t.aims.filter(a=>!a.inferred).map(a=>[a.r,a.c]));
    const candidates=[], lines=new Map(), nets=new Map();
    for (const t of groups) {
      t.tracked=t.points.some(([r,c])=>input.coverage?.has(r*size+c));
      t.jammed=t.points.some(([r,c])=>input.jammed?.(r,c));
    }
    const offer=(order,kind,score)=>candidates.push({order,kind,score:Math.round(score)});
    // 每种就绪武器对每艘舰只提交一个最佳落点，给多行动点分配保留次选目标。
    function attack(w,kind,carrier) {
      const sk=input.weaponInfo?.(w.order)||{};
      const strikes=[];
      let offered=false;
      for (const t of focus) {
        let best;
        for (const a of t.aims) {
          const {r,c}=a;
          if (a.inferred && kind!=='gun') continue;
          const legal=carrier?.canAim||w.reaches||w.canAim;
          const reachable=legal(r,c);
          const rangeCard=!reachable && !a.inferred && w.extend?.(r,c);
          if (!reachable && !rangeCard) continue;
          let score=weaponScore(sk,kind,t,a), risk=0, power=0;
          if (rangeCard) score-=4;
          const order={...w.order,r,c}, flight={protectedLead:w.protectedLead};
          if (kind==='torpedo') {
            const line=torpedoLine(w,t,a,size,owner,taunt);
            if (!line) continue;
            Object.assign(order,{entryRow:line.entryRow,r:line.r,c:line.c});
            score+=line.score+(w.order.skill==='focusedSalvo'?4:0);
          } else if (kind==='strike') {
            risk=defenseRisk(input,groups,r,c,sk,false,flight);
            score-=risk;
            // 压制从下一轮生效。珍珠港的减伤会转成增伤，避免在减伤期重复覆盖。
            switch (w.order.skill) {
              case 'doolittleRaid': score+=32; break;
              case 'pearlHarbor': score+=input.pearlActive?-45:input.airThreat?17:6; break;
              case 'lexingtonFire': score+=t.hp<=2?-10:18; break;
              case 'taranto': score+=w.order.free?25:t.axis?9:-5; break;
            }
            if (w.kind==='kamikaze') score+=carrier.urgent?9:-25;
            if (carrier.last && w.kind!==carrier.last) score+=4;
            if (w.kind==='torpedo' && t.axis) {
              const dy=Math.abs(Math.floor(size/2)-r), dx=size-1-c;
              const alignment=(t.axis==='h'?dx:dy)/Math.max(1,Math.hypot(dx,dy));
              score+=Math.min(15,3*t.points.length)*alignment**4;
            }
          } else if (kind==='missile') {
            risk=defenseRisk(input,groups,r,c,sk,true,flight);
            if (w.air) risk+=defenseRisk(input,groups,r,c,sk,false,flight);
            score+=(w.lock?4:2)-risk;
            const accuracy=(t.tracked?sk.trackedAccuracy:null)??sk.accuracy??1;
            power=((sk.damageMin||1)+(sk.damageMax||1))/2*accuracy*(sk.shells||1)*Math.max(0.25,1-risk/45);
            if (w.network && t.hp>=4 && !taunt && a.confidence>=70) {
              if (!nets.has(w.network)) nets.set(w.network,nets.size);
              const id=nets.get(w.network)+'/'+r+','+c;
              if (!lines.has(id)) lines.set(id,[]);
              lines.get(id).push({order,score,power,risk,limit:w.network.max,hp:t.hp,target:t.points[0].join(',')});
            }
          }
          if (score>0 && (!best || score>best.score)) best={order,kind,score,risk,power,rangeCard,escort:flight.escort,
            threats:flight.threats,inferred:!!a.inferred};
        }
        if (!best) continue;
        const target=t.points[0].join(',');
        const option={...best,score:Math.round(best.score),axis:t.axis,hp:t.hp,category:t.model.category,target,
          finish:t.hp===1 || best.power>=t.hp || (kind==='strike' && t.hp<=2)?target:undefined};
        candidates.push(option);
        if (w.split && t.id) strikes.push(option);
        offered=true;
      }
      // 分投只能使用已确认是不同舰艇的落点，重目标仍优先集中轰炸。
      if (strikes.length>1 && !taunt) {
        strikes.sort((a,b)=>b.score-a.score);
        const [first,second]=strikes;
        const bonus=first.hp<=3?13:second.hp<=3?8:sk.shells>=5?5:0;
        if (bonus && second.score>=first.score-30) candidates.push({...first,
          order:{...first.order,branch:'split:'+second.order.r+','+second.order.c},
          score:first.score+bonus,secondary:second.finish,secondaryTarget:second.target});
      }
      return offered;
    }
    // 搜索按覆盖到的未知格与失联线索计分，同尺寸的侦察只计算一次。
    const scans=new Map();
    function area(width) {
      if (scans.has(width)) return scans.get(width);
      const offset=Math.floor(width/2);
      let high=0, best=[];
      for (let y=0;y<=size-width;y++) for (let x=0;x<=size-width;x++) {
        let gain=0;
        for (let r=y;r<y+width;r++) for (let c=x;c<x+width;c++) gain+=value(r,c);
        if (gain>high) { high=gain; best=[]; }
        if (gain===high && gain) best.push([y+offset,x+offset]);
      }
      const result={point:pick(best),gain:high};
      scans.set(width,result);
      return result;
    }
    // 不预支本轮侦察结果。优先为处在延伸射程内、尚无制导的已知目标补持续侦察。
    const guide=!taunt && focus.find(t=>!t.tracked &&
      t.points.some(([r,c])=>missiles.some(w=>w.needsGuide?.(r,c))) &&
      !t.points.some(([r,c])=>missiles.some(w=>!w.air && w.reaches(r,c))));
    function scan(order,width) {
      if (taunt) return;
      const sk=input.weaponInfo?.(order)||{};
      const extra=Math.min(10,5*((sk.planes||1)-1))+(sk.photo?2:0);
      if (guide && sk.sensor!=='snapshot' && !sk.instantSearch) {
        const {r,c}=guide.aims.find(a=>!a.inferred && missiles.some(w=>w.needsGuide?.(a.r,a.c)));
        const center=x=>Math.max(Math.floor(width/2),Math.min(size-Math.ceil(width/2),x));
        const risk=defenseRisk(input,groups,r,c,sk,false);
        offer({...order,r:center(r),c:center(c)},'scan',78+Math.min(14,guide.priority)+extra+width-risk);
        return;
      }
      const {point,gain}=area(width);
      if (!point) return;
      const [r,c]=point;
      offer({...order,r,c},'scan',Math.min(67,26+gain*1.4)+extra-(targets.length?14:0));
    }
    for (const order of scouts) scan(order,input.scanWidth?.(order.skill)||3);
    for (const carrier of carriers) for (const s of carrier.scans) scan(s.order,s.width);
    for (const gun of guns) {
      if (!attack(gun,'gun') && !taunt) {
        let high=0,best=[];
        for (let r=0;r<size;r++) for (let c=0;c<size;c++) {
          const score=value(r,c);
          if (!score || !gun.reaches(r,c)) continue;
          if (score>high) { high=score; best=[]; }
          if (score===high) best.push([r,c]);
        }
        if (best.length) {
          const [r,c]=pick(best);
          offer({...gun.order,r,c},'probe',input.preferGun && !targets.length ? 72 : 12+high*4);
        }
      }
    }
    for (const w of missiles) attack(w,'missile');
    salvoOptions(lines,candidates);
    for (const carrier of carriers) for (const wing of carrier.strikes) attack(wing,'strike',carrier);
    // 塔兰托追击只有一轮窗口，失去锁定时沿最近的搜索线索盲投。
    for (const carrier of carriers) for (const w of carrier.strikes) {
      if (taunt || w.order.skill!=='taranto' || !w.order.free || candidates.some(x=>x.order.skill==='taranto')) continue;
      const point=area(3).point;
      if (point) offer({...w.order,r:point[0],c:point[1]},'strike',72);
    }
    // 扫荡只使用直升机报告。辐射源能引导反辐射攻击，但不会变成普通导弹的锁定点。
    for (const order of input.electronic||[]) {
      if (taunt) continue;
      if (order.skill==='fighterSweep') {
        const contact=input.rotors.slice().sort((a,b)=>a.radius-b.radius)[0];
        if (contact) offer({...order,r:contact.r,c:contact.c},'sweepAir',contact.radius?73:96);
        continue;
      }
      const sk=input.weaponInfo(order), radius=sk.searchRadius;
      const batteries=groups.filter(t=>!t.jammed && t.model.defenses?.some(d=>d.radar && d.aaType==='missile'));
      const nearby=(t,r,c)=>t.points.some(([y,x])=>Math.max(Math.abs(r-y),Math.abs(c-x))<=radius);
      const aims=input.signals.slice();
      if (order.skill==='linkJam') {
        // 仅用已知接触和截获信号估计干扰收益，不读取对手网络。
        for (const t of groups) aims.push(t.aims[0]);
        let best;
        for (const {r,c} of aims) {
          if (input.jammed(r,c,true)) continue;
          const count=groups.filter(t=>nearby(t,r,c)).length;
          const score=45+Math.min(50,20*count);
          if (!best || score>best.score) best={r,c,score};
        }
        if (best) offer({...order,r:best.r,c:best.c},'jam',best.score);
        continue;
      }
      if (sk.airJammer) for (const t of batteries) aims.push(t.aims[0]);
      const partners=candidates.filter(x=>x.order.attacker!==order.attacker && x.threats?.size);
      let best;
      for (const {r,c} of aims) {
        if (sk.airJammer && input.jammed(r,c)) continue;
        const covered=batteries.filter(t=>nearby(t,r,c));
        const partner=input.sp>=2 && partners.some(x=>covered.some(t=>x.threats.has(t)));
        const score=sk.airJammer ? (partner?107:61)+Math.min(16,covered.length*8) : 78+Math.min(25,covered.length*14);
        if (!best || score>best.score) best={r,c,score};
      }
      if (best) offer({...order,r:best.r,c:best.c},sk.airJammer?'jam':'antiRadar',best.score);
    }
    for (const weapon of torpedoes) {
      if (targets.length) { attack(weapon,'torpedo'); continue; }
      const order=surfaceTorpedo({...input,searched:input.searched||input.zones,weapons:[weapon],
        targets,empty,wrecks,searchValue:value});
      if (order) offer(order,'sweep',32);
    }
    const scout=(orders=[])=>candidates.find(x=>x.kind==='scan' && !orders.some(o=>o.attacker===x.order.attacker))?.order;
    return {targets,candidates,scout,search:width=>area(width).point,value,owner,
      missile:candidates.find(x=>x.kind==='missile')?.order};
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
  function chooseEscapes(units, budget, destinations, evaluate) {
    let plans = Array.from({length:budget+1}, () => ({score:0,moves:[]}));
    for (const unit of units) {
      const best = new Map();
      for (const move of destinations(unit)) {
        const {cost}=move;
        if (cost > budget) continue;
        const score = evaluate(unit,move);
        const current = best.get(cost);
        if (score <= 0 || (current && score < current.score)) continue;
        if (!current || score > current.score) best.set(cost,{score,points:[move]});
        else current.points.push(move);
      }
      if (!best.size) continue;
      const next = plans.slice();
      for (const [cost,option] of best) {
        // 同样安全时随机选方向，避免每次都向棋盘上方撤离。
        const {r,c,fast} = pick(option.points);
        const move = {key:unit.key,r,c,cost,score:option.score};
        if (fast) move.fast=true;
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
      const choices = chooseEscapes(units,budget,destinations,(unit,m)=>escapeScore(unit,m.cells,danger));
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

  // 水面舰占据矩形，取两个矩形最近的舰格距离，不用逐格两两比较。
  function bounds(cells) {
    const rows=cells.map(p=>p[0]), cols=cells.map(p=>p[1]);
    return {top:Math.min(...rows),bottom:Math.max(...rows),left:Math.min(...cols),right:Math.max(...cols)};
  }

  function hullDistance(a,b) {
    const dy=Math.max(0,a.top-b.bottom,b.top-a.bottom), dx=Math.max(0,a.left-b.right,b.left-a.right);
    return Math.sqrt(dy*dy+dx*dx);
  }

  // 用全队的掩护变化给一次位移计分，同类护航只计算最有效的一艘，避免全队挤在一起。
  function formation(units,contacts,actor,position) {
    let score=0;
    for (const u of units) {
      const hull=u===actor?position:u.bounds;
      let aa=0,asw=0,linked=false;
      for (const v of units) {
        if (u===v) continue;
        const d=hullDistance(hull,v===actor?position:v.bounds);
        if (d<2) score-=2;
        if (u.link && v.link && d<=u.link+v.link) linked=true;
        if (!u.capital) continue;
        if (v.aa) aa=Math.max(aa,Math.max(0,16-4*Math.ceil(Math.max(0,d-v.aa))));
        if (v.asw) asw=Math.max(asw,Math.max(0,(contacts.length?19:11)-3*Math.max(0,d-3)));
      }
      score+=aa+asw+(linked?7:0);
      let danger=0,screen=0;
      for (const p of contacts) {
        const d=hullDistance(hull,p);
        if (u.capital) danger=Math.max(danger,6+p.radius-d);
        else if (u.asw) screen=Math.max(screen,7-Math.abs(d-3));
      }
      score+=screen*3-danger*5;
    }
    return score;
  }

  // 比较撤离前后的全队可用火力。另一艘能接手时，只扣除两种方案的分差。
  function actionLoss(options,sp) {
    const best=selectActions(options,sp), losses=new Map();
    const total=choices=>choices.reduce((sum,x)=>sum+x.score,0);
    for (const x of best) for (const order of [x.order,...(x.followers||[])]) {
      const key=order.attacker;
      if (!key) continue;
      const rest=selectActions(options,sp,[{attacker:key}]);
      const hold=x.kind==='honor' && ['repair','withdraw','charge','shield','revive','ram','flak'].includes(honorRoles[order.skill]);
      losses.set(key,{skill:order.skill,value:total(best)-total(rest),hold});
    }
    return losses;
  }

  function maneuvers({units,budget,available,sp,options,contacts,danger,destinations,reserve}) {
    const moves=[], pending=units.filter(u=>u.mobile);
    const warnings=contacts.map(p=>({...bounds([[p.r,p.c]]),radius:p.radius||0}));
    const worth={carrier:95,battleship:86,cruiser:57,destroyer:40,frigate:30};
    for (const u of units) {
      u.bounds=bounds(u.cells);
      u.hull=new Set(u.cells.map(p=>p.join(',')));
      u.priority=((worth[u.category]||30)+(u.hp<=2?21:0)+Math.min(12,4*u.hits.length))*
        (u.tracked?1.2:1)/(1+0.3*u.age);
    }
    // 先分配救急行动点。主动调整队形保留一次撤离费用，不为日常走位消耗加速卡。
    const saved=units.some(u=>u.capital && u.mobile)?3:1;
    for (const urgent of [true,false]) {
      if (!urgent) budget=Math.min(budget,Math.max(0,available-saved));
      while (budget>0) {
        const eligible=pending.filter(u=>!!u.hits.length===urgent);
        if (!eligible.length) break;
        const losses=actionLoss(options,sp), before=formation(units,warnings);
        const choices=chooseEscapes(eligible,budget,destinations,(u,m)=>{
          const loss=losses.get(u.key);
          if (loss?.hold) return 0;
          const retained=m.fast && loss && loss.skill===u.primary && m.keepsTarget;
          const sacrifice=loss && !retained ? loss.value : 0;
          const exposed=m.cells.some(p=>danger.has(p.join(',')));
          if (!urgent && exposed) return 0;
          const coordination=formation(units,warnings,u,bounds(m.cells))-before;
          const safety=urgent?escapeScore(u,m.cells,danger):0;
          const gain=safety+coordination+m.reachGain-sacrifice*(urgent?0.48:0.85);
          return gain-(urgent?2:4)*m.cost-(urgent?0:2);
        });
        if (!choices.length) break;
        // 在副本落位后重算航路、掩护和可接替的火力，不能两艘舰都假定对方会留守。
        const [move]=choices.sort((a,b)=>b.score-a.score);
        const u=pending.splice(pending.findIndex(x=>x.key===move.key),1)[0];
        u.bounds=bounds(reserve(move));
        options=options.filter(x=>x.order.target!==move.key && !x.followers?.some(o=>o.attacker===move.key) &&
          (x.order.attacker!==move.key || (move.fast && x.order.skill===u.primary)));
        moves.push(move);
        available-=move.cost;
        budget-=move.cost;
      }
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
        const score = (p.local ? 24 : 0) + (p.carrier ? 3 : 0) + (p.priority||0) - distance -
          (risky ? 5 : 0) - (weapon.skill==='torpedo' ? p.hp===1?8:1 : 0);
        choices.push({weapon,p,score});
      }
    }
    return choices.sort((a,b)=>b.score-a.score)[0];
  }

  // 只在已知接触上推演理想航迹。齐射的每条航迹只计第一艘，未知海域仍可能截断鱼雷。
  function normalTorpedo(contacts,weapons,origin,paths,ambush) {
    const known=new Map(contacts.map(p=>[p.r+','+p.c,p]));
    let best;
    for (const w of weapons) for (const p of contacts) {
      const distance=Math.hypot(p.r-origin[0],p.c-origin[1]);
      if (!distance || distance>w.max || !w.allows(p)) continue;
      const salvo=w.skill==='torpedo';
      const angle=w.angle*(ambush?0.5:1);
      const lanes=paths(origin,p,w.max,salvo?[-angle,0,angle]:[0]);
      const strikes=lanes.map(line=>line.slice(1).map(cell=>known.get(cell.join(','))).find(Boolean));
      const first=strikes[salvo?1:0];
      if (!first || (first!==p && (!p.group || p.group!==first.group))) continue;
      const risk=w.risk==null?0:Math.max(0,distance-w.risk+1);
      const extra=strikes.filter(Boolean).length-1;
      const value=(p.local?100:78)+(p.priority||0)+(p.carrier?9:0);
      // 已确认残血尽量单发，密集舰体、伏击扇面与高耐久目标允许消耗齐射弹药。
      let score=value-distance*0.8-risk*7+(w.guided?6:0);
      if (salvo) score+=extra*12+(extra && ambush?5:0)-13-(w.left===1?4:0)-(p.hp<=3?22:0);
      if (w.skill==='precise') score+=distance>4?5:-2;
      if (!best || score>best.score) best={weapon:w,p,score:Math.round(score)};
    }
    return best;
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

  function submarineCourse({size, routes, hull, contacts, sound, bearings, hydrophone, flee, visited,tactics}) {
    if (!routes.length) return;
    const bow = hull.at(-1);
    const gap = ([r,c],p) => Math.max(Math.abs(r-p.r),Math.abs(c-p.c));
    const closest = (cells,points) => Math.min(...cells.map(cell=>Math.min(...points.map(p=>gap(cell,p)))));
    const bearing = bearings[0];
    const dy = bearing?.includes('上') ? -1 : bearing?.includes('下') ? 1 : 0;
    const dx = bearing?.includes('左') ? -1 : bearing?.includes('右') ? 1 : 0;
    const nearest = points => points.slice().sort((a,b)=>gap(bow,a)-gap(bow,b))[0];
    const goal = tactics?.goal || nearest(contacts.filter(p=>p.local)) || nearest(contacts) || nearest(sound);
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
          const desired = contacts.length ? tactics?.standOff||3 : 2;
          score -= 13 * Math.abs(gap([r,c],goal)-desired);
        } else if (bearing) {
          // 水听器刚好能听到视野外一圈。向该方向探进一格即可，冲两格容易贴脸暴露。
          score += 9 * direction;
          if (hydrophone && Math.max(Math.abs(r-bow[0]),Math.abs(c-bow[1]))>1) score -= 40;
        }
      }
      if (clearance <= 1) score -= 100;
      if (tactics) {
        const {power,sectors,decoy}=tactics;
        // 航速过高缩小视野并增加噪声。正常巡航保留下一次转移的电量。
        if (Number.isFinite(power)) {
          score-=cost*(flee?0.8:1.6);
          if (power-cost<1) score-=flee?9:45;
        }
        if (speed>=3 && !flee) score-=9;
        if (decoy && gap([r,c],decoy)>3) score-=18;
        for (const p of contacts) if (p.asw) score-=8*Math.max(0,5-closest(cells,[p]));
        // 分配不同搜索扇区，已获得本艇接触时仍允许合围。
        for (const p of sectors) score-=Math.max(0,5-gap([r,c],p))*(goal?.local?2:8);
        if (!flee && !goal && !bearing) score-=0.3*Math.hypot(r-size/2,c-size/2);
      }
      if (score > high) { high = score; best.length = 0; }
      if (score === high) best.push(route);
    }
    if (tactics && !flee && (high<=-50 || tactics.hold)) return;
    return pick(best);
  }

  // 精确接触可以锁定，模糊接触只有搜索中心和误差范围，不携带艇号。
  function antiSubmarine({fixes, areas, stations, weapons,tactics}) {
    const distance = (hull,r,c) => Math.min(...hull.map(([y,x])=>Math.max(Math.abs(y-r),Math.abs(x-c))));
    let best, high = -Infinity;
    // 双站搜索的增援也要提前瞄准。只能按警告区选点，不能等声呐返回后再改变攻击命令。
    function jointFire(w,covered) {
      if (!w.joint) return [];
      const shots=[];
      for (const a of weapons) {
        if (a.ship.key===w.ship.key || !a.sk.depth || a.sk.lockOnly || a.sk.helicopter ||
            !['hedgehog','aswMortar','depthCharge','aswRocket'].includes(a.skill) && !a.sk.homing) continue;
        for (const {r,c,weight=1} of covered) {
          if (!a.allows(r,c)) continue;
          const score=({aswMortar:10,hedgehog:7,aswRocket:9,depthCharge:4}[a.skill]||8)*weight;
          shots.push({attacker:a.ship.key,skill:a.skill,r,c,joint:w.ship.key,score});
        }
      }
      return shots.sort((a,b)=>b.score-a.score);
    }
    function offer(w,r,c,score,extra) {
      if (!w.allows(r,c)) return;
      if (tactics) {
        const {skill,sk,ship}=w;
        const sonar=skill==='dualSonar'||skill==='activeSonar';
        if (sonar) {
          const partner=extra.origin.partner;
          const second=partner && stations.find(s=>s.key===partner.key);
          const range=sk.radius||4;
          const covered=areas.filter(p=>distance(ship.cells,p.r,p.c)<=range ||
            (second && distance(second.cells,p.r,p.c)<=range));
          const follow=jointFire(w,covered);
          score+=Math.min(20,covered.reduce((n,p)=>n+6*(p.weight??1),0));
          if (follow.length) { score+=14; extra={...extra,follow}; }
          if (w.relay) score+=4;
        } else if (fixes.length) {
          const hits=fixes.filter(t=>skill==='hedgehog' ?
            t.cells.some(([y,x])=>Math.abs(y-r)+Math.abs(x-c)<=1) :
            distance(t.cells,r,c)<=(sk.radius??1));
          const lethal=skill==='hedgehog'||skill==='aswMortar';
          if (lethal) score+=7;
          if (!extra?.lock && !sk.helicopter) {
            const count=sk.homing?Math.min(sk.targets||1,hits.length):hits.length;
            score+=22*Math.max(0,count-1);
          }
          if (sk.homing && tactics.decoys.some(p=>Math.max(Math.abs(p.r-r),Math.abs(p.c-c))<=3)) score-=32;
          if (skill==='depthCharge' && tactics.charges.some(p=>p.r===r && p.c===c)) return;
          score+=Math.max(0,6-Math.min(...stations.map(s=>distance(s.cells,r,c))));
        } else {
          const area=areas.find(p=>p.r===r && p.c===c);
          score+=6*(area?.weight??1);
          if (tactics.searches.some(p=>Math.max(Math.abs(p.r-r),Math.abs(p.c-c))<=1)) score-=16;
        }
        score-=w.left===1?3:0;
        score-=tactics.fireCost.get(ship.key)||0;
      }
      if (score <= high) return;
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
    if (best) {
      if (tactics) best.priority=Math.min(138,Math.round(22+high));
      return best;
    }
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
    if (best && tactics) best.priority=Math.min(105,Math.round(high));
    return best;
  }

  window.SeaSoloAI = { easy, normal, hard, rogueDraft, rogueShipValue, rogueFollowUp, honorRoles, honorScore, analyzeSea, selectActions, evasions, maneuvers, torpedoAttack, normalTorpedo, subSearchPoint, subDecoyPoint, submarineCourse, antiSubmarine };
})();
