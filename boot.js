/* 首页首屏。加载图避开本次首页动画，进入菜单才开始播放视频。 */
(function () {
  'use strict';

  let page, slides, caption, line, status, skip, template;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const started = performance.now();
  const textures = Object.create(null);
  const boot = window.HarborBoot = { waiting: true, textures, start, returnHome, posterUrl, loopRevision };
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

  function loopRevision(id) {
    return { enterprise: 6, midway: 7, ford: 6, type055: 13, iowa: 2 }[id];
  }

  function posterUrl(id) {
    const revision = loopRevision(id);
    return 'assets/icons/harbor/loops/' + id + '.webp' + (revision ? '?v=' + revision : '');
  }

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

  async function showPictures(firstImage) {
    let previous;
    for (const [id, title, focus] of gallery) {
      if (!boot.waiting) break;
      if (id === boot.firstScene) continue;
      const im = await (id === gallery[0][0] ? firstImage : loadImage(galleryUrl(id), previous ? 'low' : 'high'));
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
      const response = await fetch('assets/ships/textures.json?v=' + window.__BUILD__, {
        signal: controller.signal, priority: 'low',
      });
      if (!response.ok) return;
      const pack = await response.json();
      for (const [key, src] of Object.entries(pack)) {
        textures[key] = src;
        document.documentElement.style.setProperty('--ship-' + key, 'url("' + src + '")');
      }
    } catch (_) { /* 加载失败时，保留样式表里的单张贴图。 */ }
    finally { clearTimeout(timer); }
  }

  // 与游戏脚本并行加载。首帧、背景和 video.poster 共用同一个 URL。
  const directRoom = new URLSearchParams(location.search).has('room');
  const firstImage = directRoom ? null : loadImage(galleryUrl(gallery[0][0]), 'high');
  const firstPoster = directRoom ? null : loadImage(posterUrl(boot.firstScene), 'high');
  function bindPage() {
    page = document.getElementById('arrival');
    slides = page.querySelector('.arrival-pictures');
    caption = page.querySelector('.arrival-caption');
    line = page.querySelector('.arrival-line span');
    status = page.querySelector('.arrival-status');
    skip = page.querySelector('.arrival-skip');
    template = page.cloneNode(true);
    if (firstImage) showPictures(firstImage);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('readystatechange', bindPage, { once: true });
  } else bindPage();

  async function loadFleet(shipArtPath) {
    await getTextures();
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
        'aircraft-f8e-fn', 'aircraft-etendard-ivm', 'aircraft-a4g', 'aircraft-f105', 'aircraft-f111',
        'aircraft-f4k', 'aircraft-a4-agm12b', 'aircraft-a4-agm12c', 'aircraft-buccaneer-martel',
        'torpedo-underwater', 'bomb-gp500', 'bomb-anm64', 'bomb-fab250', 'bomb-type99', 'bomb-mk82',
        'aircraft-f14', 'aircraft-f14-open', 'aircraft-f14-sweep', 'aircraft-fa18', 'aircraft-e2c', 'aircraft-s3',
        'aircraft-seaharrier', 'aircraft-yak38', 'aircraft-yak38-bomb', 'aircraft-yak38-rocket', 'aircraft-yak38-kh23m',
        'aircraft-seaharrier-frs51', 'aircraft-eav8b', 'aircraft-a4q', 'aircraft-s2e', 'aircraft-alize-in',
        ...['seaking-has5','ash3d','sh3d','sh3h-aew','lynx-mk88'].map(key => 'aircraft-' + key + (reduce ? '' : '-rotor')),
        ...['seaking-aew','wessex','ka31','ka27','ka25b'].map(key => 'aircraft-' + key + (reduce ? '' : '-rotor')),
        'aircraft-seavixen', 'aircraft-buccaneer', 'aircraft-scimitar',
        'aircraft-skua', 'aircraft-seafire', 'aircraft-swordfish',
        'aircraft-attacker', 'aircraft-seahawk', 'aircraft-seavenom',
        'aircraft-seafury', 'aircraft-gannet', 'aircraft-firefly',
        'aircraft-d3a', 'aircraft-a6m', 'aircraft-b6n', 'aircraft-s2', 'aircraft-alize',
        'aircraft-sh60b', ...(!reduce ? ['aircraft-sh60b-rotor'] : []),
        'buoy-active', 'buoy-passive', 'buoy-comm']) {
        urls.add(shipArtPath(key));
      }
    }
    for (const model of new Set(Object.values(board.MISSILE_ART))) {
      const key='missile-'+model+(window.devicePixelRatio>1?'':'-mini');
      urls.add(textures[key] || shipArtPath(key));
    }
    for (const nation of Object.values(board.NATIONS)) urls.add(nation.flag);
    urls.add('assets/icons/depth-charge.png');
    const queue = Array.from(urls);
    async function worker() {
      while (queue.length) {
        await loadImage(queue.shift(), 'low');
      }
    }
    await Promise.all(Array.from({ length: 4 }, worker));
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
    status.textContent = '正在准备首页';
    line.style.transform = 'scaleX(.4)';
    skip.addEventListener('click', enter);
    const offerSkip = setTimeout(() => { skip.hidden = false; }, 1600);
    // 首屏只等当前镜头。舰队、等候室在后台继续预热。
    const cover = firstPoster && poster === posterUrl(boot.firstScene)
      ? firstPoster : loadImage(poster, 'high');
    const ready = Promise.all([cover.then(() => {
      if (boot.waiting) line.style.transform = 'scaleX(.7)';
    }), buffered(video)]);
    const intro = seen || reduce || room || navigator.connection?.saveData ? 0 : 1200;
    const background = async () => {
      await loadFleet(shipArtPath);
      await Promise.all(lobby.map(src => loadImage(src, 'low')));
    };
    const warmup = room ? Promise.resolve() : Promise.race([ready, wait(1200)]);
    warmup.then(background).catch(() => { /* 游戏内仍可按需读取原始贴图。 */ });
    try {
      await Promise.race([ready, wait(2500)]);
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
