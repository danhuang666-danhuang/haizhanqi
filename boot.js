/* 首页首屏。加载图和本次菜单动画独立抽取，进入菜单才开始播放视频。 */
(function () {
  'use strict';

  const page = document.getElementById('arrival');
  const slides = page.querySelector('.arrival-pictures');
  const caption = page.querySelector('.arrival-caption');
  const line = page.querySelector('.arrival-line span');
  const status = page.querySelector('.arrival-status');
  const skip = page.querySelector('.arrival-skip');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const started = performance.now();
  const textures = Object.create(null);
  const boot = window.HarborBoot = { waiting: true, textures, start };
  let seen = false;
  try { seen = sessionStorage.getItem('hz.arrival') === '1'; } catch (_) {}

  const gallery = [
    ['yamato', '大和号 · 破浪', 57],
    ['iowa', '衣阿华号 · 齐射', 65],
    ['enterprise', '企业号 · 离舰', 74],
    ['midway', '中途岛 · 俯冲赤城', 65],
    ['ford', '福特级 · 双机掠海', 77],
    ['type055', '南昌舰 · 冷发射', 71],
  ];
  for (let i = gallery.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [gallery[i], gallery[j]] = [gallery[j], gallery[i]];
  }

  async function loadImage(src, priority = 'auto') {
    const im = new Image();
    im.alt = '';
    im.decoding = 'async';
    im.fetchPriority = priority;
    im.src = src;
    try {
      await im.decode();
      return im;
    } catch (_) { return null; }
  }

  async function showPictures() {
    let previous;
    for (const [id, title, focus] of gallery) {
      if (!boot.waiting) break;
      const im = await loadImage('assets/icons/harbor/gallery/' + id + '.webp', previous ? 'low' : 'high');
      if (!im) continue;
      if (!boot.waiting) break;
      im.style.setProperty('--center', focus + '%');
      const old = previous;
      slides.appendChild(im);
      caption.textContent = title;
      if (old) {
        requestAnimationFrame(() => requestAnimationFrame(() => im.classList.add('visible')));
        setTimeout(() => old.remove(), 650);
      } else im.classList.add('visible');
      if (reduce || navigator.connection?.saveData) break;
      previous = im;
      await wait(1350);
    }
  }

  // 发布时合并微小贴图，棋盘的背景和图鉴的 <img> 共用同一份内容。
  // 直接打开根目录仍可替换单张 PNG，无需构建步骤。
  async function getTextures() {
    if (!window.__BUILD__ || location.protocol === 'file:') return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3200);
    try {
      const response = await fetch('assets/ships/textures.json?v=' + window.__BUILD__, { signal: controller.signal });
      if (!response.ok) return;
      const pack = await response.json();
      for (const [key, src] of Object.entries(pack)) {
        textures[key] = src;
        document.documentElement.style.setProperty('--ship-' + key, 'url("' + src + '")');
      }
    } catch (_) { /* 加载失败时，保留样式表里的单张贴图。 */ }
    finally { clearTimeout(timer); }
  }

  const bundle = getTextures();
  if (!new URLSearchParams(location.search).has('room')) showPictures();

  async function loadFleet(shipArtPath) {
    await bundle;
    const board = window.SeaBoard;
    const urls = new Set(Object.values(textures));
    if (!urls.size) {
      const single = new Set(['yorktown', 'essex', 'independence', 'colorado', 'iowa', 'shark']);
      for (const { art } of Object.values(board.SHIP_CLASSES)) {
        if (!art) continue;
        urls.add(shipArtPath(art));
        if (!single.has(art)) urls.add(shipArtPath(art + '-vertical'));
      }
      for (const key of ['carrier', 'battleship', 'cruiser', 'submarine', 'destroyer', 'aircraft', 'asw-buoy']) {
        urls.add(shipArtPath(key));
      }
    }
    for (const nation of Object.values(board.NATIONS)) urls.add(nation.flag);
    urls.add('assets/icons/depth-charge.png');
    const queue = Array.from(urls);
    let count = 0;
    async function worker() {
      while (queue.length) {
        await loadImage(queue.shift());
        count++;
        if (boot.waiting) line.style.transform = 'scaleX(' + (.1 + .7 * count / urls.size) + ')';
      }
    }
    await Promise.all(Array.from({ length: 8 }, worker));
    if (boot.waiting) status.textContent = '正在准备首页';
  }

  function buffered(video) {
    if (!video || video.error || video.readyState >= 3) return Promise.resolve();
    return new Promise(resolve => {
      function finish() {
        video.removeEventListener('canplay', finish);
        video.removeEventListener('error', finish);
        resolve();
      }
      video.addEventListener('canplay', finish);
      video.addEventListener('error', finish);
    });
  }

  async function start({ video, poster, play, room, shipArtPath, lobby }) {
    const menu = document.querySelectorAll('.topbar, main');
    function enter() {
      if (!boot.waiting) return;
      boot.waiting = false;
      menu.forEach(el => { el.inert = false; });
      page.classList.add('is-leaving');
      setTimeout(() => {
        slides.replaceChildren();
        page.remove();
      }, reduce || room ? 0 : 360);
      play();
    }
    if (room) enter();
    else menu.forEach(el => { el.inert = true; });
    status.textContent = '正在装载舰队';
    line.style.transform = 'scaleX(.1)';
    skip.addEventListener('click', enter);
    const offerSkip = setTimeout(() => { skip.hidden = false; }, 1600);
    const ready = Promise.all([
      loadFleet(shipArtPath), loadImage(poster, 'high'), buffered(video),
      ...lobby.map(src => loadImage(src, 'low')),
    ]);
    // 首次展示两张画。再次打开、低动态偏好和房间链接不额外等候。
    const intro = seen || reduce || room || navigator.connection?.saveData ? 0 : 2450;
    try {
      await Promise.race([ready, wait(6000)]);
      if (!boot.waiting) return;
      line.style.transform = 'scaleX(1)';
      status.textContent = '准备就绪';
      skip.hidden = false;
      try { sessionStorage.setItem('hz.arrival', '1'); } catch (_) {}
      await wait(Math.max(0, intro - (performance.now() - started)));
    } finally {
      clearTimeout(offerSkip);
      enter();
    }
  }
})();
