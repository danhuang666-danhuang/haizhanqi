// 首曲跟随镜头，之后只在同一氛围的曲目中轮播。
(() => {
  const cruising = [
    ['海天初晴', 'clear-skies.mp3'],
    ['白帆与海鸥', 'white-sails.mp3'],
    ['暮色锚地', 'anchorage.mp3'],
  ];
  const themes = {
    midway: ['穿云俯冲', 'midway.mp3'],
    yamato: ['重浪', 'yamato.mp3'],
    iowa: ['齐射时刻', 'iowa.mp3'],
    type055: ['破空', 'type055.mp3'],
  };
  const wartime = [themes.midway, themes.yamato, themes.iowa];
  const modern = [themes.type055, themes.iowa];
  const scene = document.getElementById('harborScene');
  const panel = document.getElementById('homeMusic');
  const player = panel.querySelector('audio');
  const toggle = document.getElementById('btnMusic');
  const next = document.getElementById('btnNextMusic');
  const header = document.querySelector('.topbar');
  const queue = [];
  let track, tracks, ship, fade, blocked = false, enabled = true, failures = 0;
  try { enabled = localStorage.getItem('hz.homeMusic') !== 'off'; } catch (_) {}

  function display() {
    const playing = !player.paused;
    panel.classList.toggle('playing', playing);
    const label = (playing ? '暂停' : '播放') + '《' + track[0] + '》';
    toggle.title = label;
    toggle.setAttribute('aria-label', label);
    toggle.querySelector('span').textContent = track[0];
  }

  function choose(preferred) {
    if (!queue.length) queue.push(...tracks);
    const options = queue.filter(item => item !== track);
    const previous = track;
    track = preferred || options[Math.floor(Math.random() * options.length)] || queue[0];
    queue.splice(queue.indexOf(track), 1);
    if (previous === track && !player.ended && !player.error) return sync();

    // 快速连点时只加载最后选中的曲目，不让两段音乐叠在一起。
    clearInterval(fade);
    function load() {
      clearInterval(fade);
      fade = null;
      player.src = 'assets/music/' + track[1];
      player.volume = 1;
      display();
      sync();
    }
    if (player.paused || player.ended || player.error) return load();
    const start = performance.now();
    const volume = player.volume;
    fade = setInterval(() => {
      const progress = (performance.now() - start) / 320;
      if (progress >= 1 || player.paused) return load();
      player.volume = volume * (1 - progress);
    }, 20);
  }

  function syncScene() {
    panel.hidden = document.body.dataset.menu !== 'home';
    if (!panel.hidden && scene.dataset.ship && scene.dataset.ship !== ship) {
      ship = scene.dataset.ship;
      const preferred = themes[ship];
      const list = ship === 'type055' ? modern : preferred ? wartime : cruising;
      // 两个远航镜头共用歌单，来回切换时保留播放进度。
      if (list !== tracks || preferred) {
        tracks = list;
        queue.length = 0;
        failures = 0;
        return choose(preferred);
      }
    }
    sync();
  }

  function sync() {
    if (panel.hidden || header.inert || document.hidden || !enabled) {
      player.pause();
      return;
    }
    if (!track || fade || !player.paused || failures >= tracks.length) return;
    blocked = false;
    player.play().catch(error => {
      if (error.name === 'NotAllowedError') blocked = true;
      display();
    });
  }

  function setEnabled(value) {
    enabled = value;
    try { localStorage.setItem('hz.homeMusic', value ? 'on' : 'off'); } catch (_) {}
  }
  toggle.addEventListener('click', () => {
    setEnabled(player.paused);
    if (player.error) {
      failures = 0;
      player.load();
    }
    sync();
  });
  next.addEventListener('click', () => {
    setEnabled(true);
    failures = 0;
    choose();
  });
  player.addEventListener('ended', () => { if (!fade) choose(); });
  player.addEventListener('playing', () => { failures = 0; display(); });
  player.addEventListener('pause', display);
  player.addEventListener('error', () => {
    if (++failures < tracks.length) choose();
    else display();
  });

  // 首次访问可能需要用户手势。主动暂停后，普通点击不得唤醒音乐。
  function unlock(event) {
    if (blocked && !panel.contains(event.target)) sync();
  }
  document.addEventListener('click', unlock);
  document.addEventListener('keydown', unlock);
  document.addEventListener('visibilitychange', sync);
  const observer = new MutationObserver(syncScene);
  observer.observe(document.body, { attributeFilter: ['data-menu'] });
  observer.observe(scene, { attributeFilter: ['data-ship'] });
  observer.observe(header, { attributeFilter: ['inert'] });
  syncScene();
})();
