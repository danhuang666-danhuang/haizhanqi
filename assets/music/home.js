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
    iowa: ['雷霆舰阵', 'iowa-salvo.mp3'],
    type055: ['破空', 'type055.mp3'],
  };
  const salvo = ['齐射时刻', 'iowa.mp3'];
  const wartime = [themes.midway, themes.yamato, salvo];
  const battleship = [themes.iowa, themes.midway, themes.yamato];
  const modern = [themes.type055, salvo];
  const preparation = [['起锚前', 'weigh-anchor.mp3']];
  const battleMusic = {
    ww2: [['钢铁与浪花', 'battle-ww2.mp3']],
    cold: [['余烬未熄', 'battle-early.mp3']],
    coldMid: [['雷达回波', 'battle-mid.mp3']],
    coldLate: [['红色警戒线', 'battle-late.mp3']],
    modern: [['超视距', 'battle-modern.mp3']],
  };
  const battlefield = document.getElementById('screen-battle');
  const placement = document.getElementById('screen-place');
  const scene = document.getElementById('harborScene');
  const panel = document.getElementById('homeMusic');
  const player = panel.querySelector('audio');
  let stream = !!player.canPlayType('audio/webm; codecs="opus"');
  function musicUrl(file) {
    const source = stream ? file.replace('.mp3', '.webm') : file;
    const version = { 'midway.mp3': 'dive144b', 'battle-early.mp3': 'embers2' }[file] || 'mono1';
    return 'assets/music/' + source + '?v=' + version;
  }
  const toggle = document.getElementById('btnMusic');
  const next = document.getElementById('btnNextMusic');
  const header = document.querySelector('.topbar');
  const queue = [];
  let alignPending = false;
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
      // 流式音频先取开头的小段，避免和首张加载图、游戏脚本争抢带宽。
      player.preload = !enabled || navigator.connection?.saveData ? 'none' : stream ? 'metadata' : 'auto';
      alignPending = track === themes.iowa;
      player.loop = tracks.length === 1;
      player.src = musicUrl(track[1]);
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
    // 等候室和布阵共用准备页，双方按下准备时保持同一段音乐。
    const preparing = placement.classList.contains('active');
    const fighting = battlefield.classList.contains('active');
    panel.hidden = !preparing && !fighting && document.body.dataset.menu !== 'home';
    next.hidden = preparing || fighting;
    // 首次进入时先缓冲已经抽中的一首，等菜单可用后再播放。
    const initial = !track && !new URLSearchParams(location.search).has('room')
      ? window.HarborBoot?.firstScene : null;
    const era = battlefield.dataset.era || 'ww2';
    const id = fighting ? 'battle-' + era : preparing ? 'preparation' : panel.hidden ? initial : scene.dataset.ship;
    if (id && id !== ship) {
      ship = id;
      const preferred = themes[ship];
      const list = fighting ? (battleMusic[era] || battleMusic.ww2) : preparing ? preparation
        : ship === 'type055' ? modern : ship === 'iowa' ? battleship : preferred ? wartime : cruising;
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
  // 仅在齐射首曲起播时校准一次，抵消切歌淡出和缓冲的时间差。
  function alignSalvo() {
    if (!alignPending || ship !== 'iowa' || fade || player.paused || player.readyState < 2) return;
    const video = scene.querySelector('video');
    if (!video || video.paused || video.readyState < 2 || video.seeking) return;
    alignPending = false;
    if (player.currentTime < 2 && Math.abs(video.currentTime - player.currentTime) > .09) {
      video.currentTime = player.currentTime;
    }
  }
  player.addEventListener('playing', alignSalvo);
  scene.addEventListener('playing', alignSalvo, true);
  player.addEventListener('playing', () => { failures = 0; display(); });
  player.addEventListener('pause', display);
  player.addEventListener('error', () => {
    if (stream) {
      stream = false;
      player.src = musicUrl(track[1]);
      return sync();
    }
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
  observer.observe(placement, { attributeFilter: ['class'] });
  observer.observe(battlefield, { attributeFilter: ['class', 'data-era'] });
  observer.observe(scene, { attributeFilter: ['data-ship'] });
  observer.observe(header, { attributeFilter: ['inert'] });
  syncScene();
})();
