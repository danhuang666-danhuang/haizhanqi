/* 首页首屏。加载图避开本次首页动画，进入菜单才开始播放视频。 */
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
  const template = page.cloneNode(true);
  const boot = window.HarborBoot = { waiting: true, textures, start, returnHome };
  let seen = false;
  try { seen = sessionStorage.getItem('hz.arrival') === '1'; } catch (_) {}

  const gallery = [
    ['yamato', '大和号 · 破浪', 57],
    ['iowa', '衣阿华号 · 齐射', 65],
    ['enterprise', '企业号 · 远航', 74],
    ['midway', '中途岛 · 俯冲赤城', 65],
    ['ford', '福特级 · 双机掠海', 77],
    ['type055', '南昌舰 · 冷发射', 71],
  ];
  for (let i = gallery.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [gallery[i], gallery[j]] = [gallery[j], gallery[i]];
  }
  // 从洗好的图集中留一幕给首页，慢网下轮播到最后也不会重复。
  boot.firstScene = gallery[gallery.length - 1][0];

  function galleryUrl(id) {
    const revision = { enterprise: 6, type055: 4, midway: 2 }[id];
    return 'assets/icons/harbor/gallery/' + id + '.webp' + (revision ? '?v=' + revision : '');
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
      if (id === boot.firstScene) continue;
      const im = await loadImage(galleryUrl(id), previous ? 'low' : 'high');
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
      for (const key of ['carrier', 'battleship', 'cruiser', 'submarine', 'destroyer', 'aircraft',
        'aircraft-hellcat', 'aircraft-sbd', 'aircraft-avenger',
        'aircraft-a3d', 'aircraft-a4d', 'aircraft-f9f', 'aircraft-f4u', 'aircraft-e1', 'aircraft-ad',
        'aircraft-f4', 'aircraft-a6', 'aircraft-a4', 'aircraft-e2',
        'aircraft-f14', 'aircraft-f14-open', 'aircraft-f14-sweep', 'aircraft-fa18', 'aircraft-e2c', 'aircraft-s3',
        'aircraft-seaharrier', 'aircraft-yak38', 'aircraft-yak38-bomb', 'aircraft-yak38-rocket', 'aircraft-yak38-kh23m',
        ...['seaking-aew','ka31','ka27','ka25b'].map(key => 'aircraft-' + key + (reduce ? '' : '-rotor')),
        'aircraft-seavixen', 'aircraft-buccaneer', 'aircraft-scimitar',
        'aircraft-skua', 'aircraft-seafire', 'aircraft-swordfish',
        'aircraft-attacker', 'aircraft-seahawk', 'aircraft-seavenom',
        'aircraft-seafury', 'aircraft-gannet', 'aircraft-firefly',
        'aircraft-d3a', 'aircraft-a6m', 'aircraft-b6n', 'asw-buoy']) {
        urls.add(shipArtPath(key));
      }
    }
    for (const model of ['aim9b','firestreak','aim7e','kh23m']) {
      const key='missile-'+model+(window.devicePixelRatio>1?'':'-mini');
      urls.add(textures[key] || shipArtPath(key));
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

  // 返回时另选一张静帧，不让图片下载阻塞影片播放。
  async function returnHome(video, poster, title, play) {
    const overlay = template.cloneNode(true);
    document.querySelector('#arrival.is-leaving')?.remove();
    document.body.prepend(overlay);
    const image = new Image();
    image.alt = '';
    image.className = 'visible';
    const choices = gallery.filter(([id]) => id !== document.getElementById('harborScene').dataset.ship);
    const [id, label, focus] = choices[Math.floor(Math.random() * choices.length)];
    image.style.setProperty('--center', focus + '%');
    image.onerror = () => {
      image.onerror = null;
      image.src = poster;
      overlay.querySelector('.arrival-caption').textContent = title;
    };
    image.src = galleryUrl(id);
    overlay.querySelector('.arrival-pictures').appendChild(image);
    overlay.querySelector('.arrival-caption').textContent = label;
    overlay.querySelector('.arrival-status').textContent = '正在准备首页';
    const bar = overlay.querySelector('.arrival-line span');
    const button = overlay.querySelector('.arrival-skip');
    const menu = document.querySelectorAll('.topbar, main');
    menu.forEach(el => { el.inert = true; });
    boot.waiting = true;
    const begin = performance.now();
    let skipped = false;
    await new Promise(resolve => {
      const events = ['progress', 'canplay', 'canplaythrough', 'loadeddata', 'error', 'emptied'];
      const timeout = setTimeout(finish, 5000);
      const offer = setTimeout(() => { button.hidden = false; }, 1100);
      function finish() {
        clearTimeout(timeout);
        clearTimeout(offer);
        events.forEach(name => video.removeEventListener(name, check));
        resolve();
      }
      function check() {
        if (!video.isConnected || video.error) return finish();
        const ahead = bufferedSeconds(video);
        bar.style.transform = 'scaleX(' + Math.min(.95, .12 + .83 * ahead / (video.dataset.compact ? 4 : 1.8)) + ')';
        if (readyToPlay(video, ahead, 1.8)) finish();
      }
      button.onclick = () => { skipped = true; finish(); };
      events.forEach(name => video.addEventListener(name, check));
      check();
    });
    bar.style.transform = 'scaleX(1)';
    if (!skipped) await wait(Math.max(0, 650 - (performance.now() - begin)));
    boot.waiting = false;
    menu.forEach(el => { el.inert = false; });
    overlay.classList.add('is-leaving');
    setTimeout(() => overlay.remove(), 360);
    play();
  }

  function bufferedSeconds(video) {
    const ranges = video.buffered;
    return ranges.length && ranges.start(0) < .1 ? ranges.end(0) : 0;
  }

  function readyToPlay(video, ahead, desktopTarget) {
    if (video.readyState < 3) return false;
    if (!video.dataset.compact) return video.readyState >= 4 || ahead >= desktopTarget;
    // 有些手机只预载首帧，浏览器停止下载时交给 play() 继续。
    return ahead >= 4 || video.networkState === HTMLMediaElement.NETWORK_IDLE;
  }

  function buffered(video) {
    if (!video || video.dataset.manual || video.error) return Promise.resolve();
    return new Promise(resolve => {
      const events = ['canplay', 'progress', 'canplaythrough', 'suspend', 'error', 'emptied'];
      const timer = setTimeout(finish, 6000);
      function finish() {
        clearTimeout(timer);
        events.forEach(name => video.removeEventListener(name, check));
        resolve();
      }
      function check() {
        if (!video.isConnected || video.error || readyToPlay(video, bufferedSeconds(video), 0)) finish();
      }
      events.forEach(name => video.addEventListener(name, check));
      check();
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
