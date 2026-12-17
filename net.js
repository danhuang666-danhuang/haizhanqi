/* =============================================================
 * net.js —— 海战棋的联机通信层（不依赖 DOM）
 *
 * 设计目标和「兵棋战术桌」一样：网页是纯静态文件，不租服务器。
 * 消息走公共 MQTT 中继（EMQX / HiveMQ / Mosquitto），
 * 房间码派生 AES-GCM 密钥，中继只能看到哈希后的主题名和密文。
 *
 * 房间主题（<room> = 房间码的 SHA-256 前缀）：
 *   haizhan/v1/<room>/host          房主在场状态（retained）
 *   haizhan/v1/<room>/p/<id>        客人在场状态（retained）
 *   haizhan/v1/<room>/state         对局快照（retained，仅房主发布）
 *   haizhan/v1/<room>/shot/<id>     开火指令（不保留，发给目标）
 *   haizhan/v1/<room>/res/<id>      命中结算（不保留，发给射手）
 *
 * 这个文件在浏览器和 Node 下都能用，方便单独跑协议测试。
 * ============================================================= */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SeaNet = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const PROTO = 1;
  const PREFIX = 'haizhan/v1/';
  const CODE_ALPHABET = '0123456789';
  const CODE_LEN = 4;
  const KDF_ITERATIONS = 150000;
  const KDF_SALT = 'haizhan-online-v1';
  const HEARTBEAT_MS = 25000;
  const CONNECT_TIMEOUT_MS = 12000;
  // 免费 STUN：只用于发现公网地址/穿透 NAT，不转发游戏数据。
  const RTC_ICE_SERVERS = [
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    // 免费公共 TURN 兜底：直连失败时由它转发 WebRTC 数据
    { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turns:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' },
  ];
  const RTC_MAX_MESSAGE = 60000;

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  /* ---------------- 房间码 ---------------- */

  function normalizeCode(raw) {
    let s = String(raw == null ? '' : raw);
    s = s.replace(/[Oo]/g, '0').replace(/[ILl]/g, '1');
    return s.replace(/\D/g, '').slice(0, CODE_LEN);
  }

  function isValidCode(code) {
    return /^\d{4}$/.test(code);
  }

  function formatCode(code) {
    const c = normalizeCode(code);
    return c.length === CODE_LEN ? c.slice(0, 2) + ' ' + c.slice(2) : c;
  }

  function randomCode() {
    const bytes = new Uint8Array(CODE_LEN * 3);
    const cryptoObj = globalCrypto();
    cryptoObj.getRandomValues(bytes);
    let out = '';
    let i = 0;
    while (out.length < CODE_LEN) {
      const v = bytes[i++ % bytes.length];
      const limit = 256 - (256 % CODE_ALPHABET.length);
      if (v >= limit) continue;
      out += CODE_ALPHABET[v % CODE_ALPHABET.length];
    }
    return out;
  }

  function hashRoom(code) {
    const data = encoder.encode('haizhan-room-v1:' + normalizeCode(code));
    return globalCrypto().subtle.digest('SHA-256', data).then(function (buf) {
      return bytesToHex(new Uint8Array(buf)).slice(0, 24);
    });
  }

  function deriveKey(code) {
    const cryptoObj = globalCrypto();
    const material = encoder.encode(normalizeCode(code) + ':haizhan-key-v1');
    return cryptoObj.subtle.importKey('raw', material, 'PBKDF2', false, ['deriveKey'])
      .then(function (base) {
        return cryptoObj.subtle.deriveKey(
          {
            name: 'PBKDF2',
            salt: encoder.encode(KDF_SALT),
            iterations: KDF_ITERATIONS,
            hash: 'SHA-256',
          },
          base,
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt']
        );
      });
  }

  /* ---------------- 字节 / 文本 ---------------- */

  function globalCrypto() {
    if (typeof crypto !== 'undefined' && crypto.subtle) return crypto;
    if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.subtle) {
      return globalThis.crypto;
    }
    throw new Error('当前环境不支持 Web Crypto（需要 HTTPS / localhost / file://）');
  }

  function bytesToHex(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += ('0' + bytes[i].toString(16)).slice(-2);
    return s;
  }

  function bytesToB64(bytes) {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function b64ToBytes(str) {
    const bin = atob(str);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function encryptJSON(key, value, aad) {
    const iv = new Uint8Array(12);
    globalCrypto().getRandomValues(iv);
    const plain = encoder.encode(JSON.stringify(value));
    const params = { name: 'AES-GCM', iv: iv };
    if (aad) params.additionalData = encoder.encode(aad);
    return globalCrypto().subtle.encrypt(params, key, plain).then(function (buf) {
      return JSON.stringify({ v: PROTO, n: bytesToB64(iv), d: bytesToB64(new Uint8Array(buf)) });
    });
  }

  function decryptJSON(key, text, aad) {
    let env;
    try { env = JSON.parse(text); } catch (e) { return Promise.resolve(null); }
    if (!env || env.v !== PROTO || !env.n || !env.d) return Promise.resolve(null);
    const params = { name: 'AES-GCM', iv: b64ToBytes(env.n) };
    if (aad) params.additionalData = encoder.encode(aad);
    return globalCrypto().subtle.decrypt(params, key, b64ToBytes(env.d))
      .then(function (buf) { return JSON.parse(decoder.decode(new Uint8Array(buf))); })
      .catch(function () { return null; });
  }

  /* ---------------- 通信 ---------------- */

  function makeClientId(role, selfId) {
    const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
    return 'hz' + (role === 'host' ? 'h' : 'g') + selfId.slice(0, 8) + rand;
  }

  /**
   * 创建一个房间连接。返回 Promise<net>，之后调用 net.connect()。
   *
   * opts:
   *   brokerUrl  MQTT WebSocket 地址（wss://...）
   *   roomCode   4 位数字房间码
   *   role       'host' | 'guest'
   *   name       昵称
   *   selfId     本端 id（建议 16 位十六进制，存在 localStorage 里保持稳定）
   *   mqttLib    可选，Node 下传入测试替身；浏览器默认 window.mqtt
   *   onStatus   ({state, message})
   *   onHost     (presence)
   *   onGuest    (presence)
   *   onGuestRemoved (id)
   *   onState    (snapshot)
   *   onShot     (shot)
   *   onResult   (result)
   *   onLog      (msg)  仅调试用
   */
  function createNet(opts) {
    const o = opts || {};
    const role = o.role === 'host' ? 'host' : 'guest';
    const code = normalizeCode(o.roomCode);
    if (!isValidCode(code)) return Promise.reject(new Error('房间码格式不对（需要 4 位数字）'));
    if (!o.brokerUrl) return Promise.reject(new Error('缺少中继服务器地址'));
    if (!o.selfId) return Promise.reject(new Error('缺少本端 id'));

    const mqttLib = o.mqttLib || (typeof window !== 'undefined' ? window.mqtt : null);
    if (!mqttLib || typeof mqttLib.connect !== 'function') {
      return Promise.reject(new Error('MQTT 组件没有加载（lib/mqtt.min.js）'));
    }

    const selfId = String(o.selfId);
    const name = String(o.name || '指挥官').slice(0, 16);
    const status = typeof o.onStatus === 'function' ? o.onStatus : function () {};
    const onHost = typeof o.onHost === 'function' ? o.onHost : function () {};
    const onGuest = typeof o.onGuest === 'function' ? o.onGuest : function () {};
    const onGuestRemoved = typeof o.onGuestRemoved === 'function' ? o.onGuestRemoved : function () {};
    const onState = typeof o.onState === 'function' ? o.onState : function () {};
    const onShot = typeof o.onShot === 'function' ? o.onShot : function () {};
    const onResult = typeof o.onResult === 'function' ? o.onResult : function () {};
    const onLog = typeof o.onLog === 'function' ? o.onLog : function () {};

    let client = null;
    let key = null;
    let roomHash = '';
    let root = '';
    let hostTopic = '';
    let stateTopic = '';
    let aad = '';
    let connected = false;
    let closed = false;
    let heartbeatTimer = 0;
    let connectResolve = null;
    let connectReject = null;
    let connectTimer = 0;
    let ended = false;
    let connectPromise = null;

    let hostState = null;
    let guestState = null;
    let lastState = null;
    let disconnectPromise = null;
    let disconnectResolve = null;

    let rtcPc = null;
    let rtcDc = null;
    let rtcPeerId = '';
    let rtcRemoteSet = false;
    let rtcPendingCandidates = [];
    let rtcRetryTimer = 0;

    function setStatus(state, message) {
      status({ state: state, message: message || '' });
    }

    function baseState(online) {
      const now = Date.now();
      if (role === 'host') {
        return {
          v: PROTO, role: 'host', id: selfId, name: name, online: online,
          phase: 'lobby', guestId: null, ready: false, ts: now,
        };
      }
      return {
        v: PROTO, role: 'guest', id: selfId, name: name, online: online,
        ready: false, boardHash: '', ts: now,
      };
    }

    function mergeState(prev, partial, online) {
      const next = Object.assign({}, prev || baseState(online), partial || {});
      next.v = PROTO;
      next.role = role;
      next.id = selfId;
      next.name = name;
      next.online = online;
      next.ts = Date.now();
      return next;
    }

    function presenceTopic() {
      return role === 'host' ? hostTopic : root + '/p/' + selfId;
    }

    function publishRaw(topic, payload, retain) {
      if (!client || !connected) return Promise.resolve(false);
      return new Promise(function (resolve) {
        client.publish(topic, payload, { qos: 1, retain: !!retain }, function (err) {
          if (err) onLog('publish failed: ' + topic + ' ' + err.message);
          resolve(!err);
        });
      });
    }

    function publishPresence() {
      if (!connected) return Promise.resolve(false);
      const st = role === 'host' ? hostState : guestState;
      if (!st) return Promise.resolve(false);
      return encryptJSON(key, st, aad).then(function (payload) {
        return publishRaw(presenceTopic(), payload, true);
      });
    }

    function startHeartbeat() {
      stopHeartbeat();
      heartbeatTimer = setInterval(function () {
        publishPresence();
      }, HEARTBEAT_MS);
      if (heartbeatTimer.unref) heartbeatTimer.unref();
    }

    function stopHeartbeat() {
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      heartbeatTimer = 0;
    }

    function rtcSupported() {
      return typeof RTCPeerConnection === 'function';
    }

    function publishRtcSignal(payload) {
      if (!client || !connected || !payload) return Promise.resolve(false);
      const msg = Object.assign({}, payload, {
        v: PROTO, kind: 'rtc', from: selfId, ts: Date.now(),
      });
      return encryptJSON(key, msg, aad).then(function (out) {
        return publishRaw(root + '/rtc', out, false);
      });
    }

    function sendRtc(msg) {
      if (!rtcDc || rtcDc.readyState !== 'open') return false;
      try {
        const text = JSON.stringify(msg);
        if (text.length > RTC_MAX_MESSAGE) return false;
        rtcDc.send(text);
        return true;
      } catch (e) {
        return false;
      }
    }

    function closeRtc() {
      if (rtcRetryTimer) clearTimeout(rtcRetryTimer);
      rtcRetryTimer = 0;
      const dc = rtcDc;
      const pc = rtcPc;
      rtcDc = null;
      rtcPc = null;
      rtcRemoteSet = false;
      rtcPendingCandidates = [];
      rtcPeerId = '';
      try { if (dc) dc.close(); } catch (e) { /* ignore */ }
      try { if (pc) pc.close(); } catch (e) { /* ignore */ }
    }

    function flushRtcCandidates() {
      if (!rtcPc || !rtcRemoteSet) return;
      const list = rtcPendingCandidates.slice();
      rtcPendingCandidates = [];
      list.forEach(function (candidate) {
        try { if (candidate) rtcPc.addIceCandidate(candidate).catch(function () {}); } catch (e) { /* ignore */ }
      });
    }

    function bindRtcDataChannel(channel) {
      if (!channel) return;
      rtcDc = channel;
      channel.onopen = function () {
        if (rtcRetryTimer) clearTimeout(rtcRetryTimer);
        rtcRetryTimer = 0;
        onLog('WebRTC P2P 已连接，优先使用直连传输');
      };
      channel.onclose = function () {
        if (rtcDc === channel) rtcDc = null;
      };
      channel.onerror = function () {};
      channel.onmessage = function (event) {
        let msg;
        try { msg = JSON.parse(event.data); } catch (e) { return; }
        if (!msg || msg.from === selfId) return;
        if (msg.kind === 'state') onState(msg);
        else if (msg.kind === 'shot') onShot(msg);
        else if (msg.kind === 'res') onResult(msg);
      };
    }

    function makeRtcPeer(isHost, peerId) {
      const pc = new RTCPeerConnection({ iceServers: RTC_ICE_SERVERS });
      rtcPc = pc;
      rtcPeerId = String(peerId || '');
      rtcRemoteSet = false;
      rtcPendingCandidates = [];
      pc.onicecandidate = function (event) {
        if (!event.candidate || rtcPc !== pc) return;
        const cand = event.candidate.toJSON ? event.candidate.toJSON() : event.candidate;
        // 不刷屏，只记录候选类型，方便判断是直连还是 TURN
        const typ = cand.candidate && cand.candidate.indexOf('typ relay') >= 0 ? 'relay(TURN)' :
          (cand.candidate && cand.candidate.indexOf('typ srflx') >= 0 ? 'srflx(STUN)' : 'host');
        onLog('WebRTC ICE candidate: ' + typ);
        publishRtcSignal({ rtcKind: 'candidate', to: rtcPeerId, candidate: cand });
      };
      pc.oniceconnectionstatechange = function () {
        if (rtcPc === pc) onLog('WebRTC ICE 状态: ' + pc.iceConnectionState);
      };
      pc.onconnectionstatechange = function () {
        if (rtcPc !== pc) return;
        onLog('WebRTC 连接状态: ' + pc.connectionState);
        if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected' ||
          pc.connectionState === 'closed') {
          onLog('WebRTC P2P 断开，回退 MQTT 中继');
          closeRtc();
        }
      };
      pc.ondatachannel = function (event) {
        if (rtcPc === pc) bindRtcDataChannel(event.channel);
      };
      if (isHost) bindRtcDataChannel(pc.createDataChannel('haizhan', { ordered: true }));
      return pc;
    }

    function ensureRtcOffer(peerId) {
      if (!rtcSupported() || role !== 'host' || closed || !peerId) return;
      if (rtcPc && rtcPeerId === String(peerId)) return;
      if (rtcPc) closeRtc();
      const pc = makeRtcPeer(true, peerId);
      pc.createOffer().then(function (offer) {
        return pc.setLocalDescription(offer);
      }).then(function () {
        if (rtcPc !== pc) return;
        onLog('WebRTC offer 已发送，等待应答');
        return publishRtcSignal({ rtcKind: 'offer', to: rtcPeerId, sdp: pc.localDescription });
      }).catch(function (err) {
        onLog('WebRTC 发起失败：' + (err && err.message ? err.message : 'unknown'));
        if (rtcPc === pc) closeRtc();
      });
      rtcRetryTimer = setTimeout(function () {
        if (rtcPc === pc && (!rtcDc || rtcDc.readyState !== 'open')) closeRtc();
      }, 10000);
      if (rtcRetryTimer.unref) rtcRetryTimer.unref();
    }

    function handleRtcSignal(msg) {
      if (!rtcSupported() || closed || !msg || msg.from === selfId) return;
      if (msg.to && String(msg.to) !== selfId) return;
      const kind = msg.rtcKind;
      if (kind === 'offer') {
        if (role !== 'guest') return;
        onLog('WebRTC 收到 offer，准备应答');
        if (rtcPc && rtcPeerId === String(msg.from) && rtcRemoteSet) return;
        const queuedCandidates = rtcPendingCandidates.slice();
        if (rtcPc) closeRtc();
        const pc = makeRtcPeer(false, msg.from);
        rtcPendingCandidates = queuedCandidates;
        pc.setRemoteDescription(msg.sdp).then(function () {
          if (rtcPc !== pc) return;
          rtcRemoteSet = true;
          flushRtcCandidates();
          return pc.createAnswer();
        }).then(function (answer) {
          if (rtcPc !== pc || !answer) return;
          return pc.setLocalDescription(answer).then(function () {
            onLog('WebRTC answer 已发送');
            return publishRtcSignal({ rtcKind: 'answer', to: rtcPeerId, sdp: pc.localDescription });
          });
        }).catch(function (err) {
          onLog('WebRTC 应答失败：' + (err && err.message ? err.message : 'unknown'));
          if (rtcPc === pc) closeRtc();
        });
        return;
      }
      if (kind === 'answer') {
        if (role !== 'host' || !rtcPc || rtcPeerId !== String(msg.from)) return;
        rtcPc.setRemoteDescription(msg.sdp).then(function () {
          rtcRemoteSet = true;
          flushRtcCandidates();
        }).catch(function () { if (rtcPc) closeRtc(); });
        return;
      }
      if (kind === 'candidate' && msg.candidate) {
        if (!rtcPc) {
          rtcPendingCandidates.push(msg.candidate);
          return;
        }
        if (!rtcRemoteSet) {
          rtcPendingCandidates.push(msg.candidate);
          return;
        }
        try { rtcPc.addIceCandidate(msg.candidate).catch(function () {}); } catch (e) { /* ignore */ }
      }
    }

    function onMessage(topic, payload) {
      if (!topic || topic.indexOf(root + '/') !== 0) return;

      // 清空 retained（玩家主动离开）时没有密文
      if (!payload || !payload.length) {
        if (topic.indexOf(root + '/p/') === 0) {
          const id = topic.slice((root + '/p/').length);
          if (id && id !== selfId) onGuestRemoved(id);
        }
        return;
      }

      let text;
      try {
        text = typeof payload === 'string' ? payload : decoder.decode(payload);
      } catch (e) { return; }

      decryptJSON(key, text, aad).then(function (msg) {
        if (!msg) return;

        if (topic === root + '/rtc') {
          if (msg.kind === 'rtc') handleRtcSignal(msg);
          return;
        }

        if (topic === hostTopic) {
          if (role === 'host') return;              // 自己的回声
          if (msg.role !== 'host') return;
          onHost(msg);
          return;
        }

        if (topic === stateTopic) {
          if (msg.kind !== 'state') return;
          onState(msg);
          return;
        }

        if (topic.indexOf(root + '/p/') === 0) {
          const id = topic.slice((root + '/p/').length);
          if (role !== 'host' || !id || id === selfId) return;
          if (msg.role !== 'guest' || (msg.id && msg.id !== id)) return;
          if (msg.online && msg.id) ensureRtcOffer(msg.id);
          onGuest(msg);
          return;
        }

        if (topic.indexOf(root + '/shot/') === 0) {
          if (topic.slice((root + '/shot/').length) !== selfId) return;
          if (msg.kind !== 'shot') return;
          onShot(msg);
          return;
        }

        if (topic.indexOf(root + '/res/') === 0) {
          if (topic.slice((root + '/res/').length) !== selfId) return;
          if (msg.kind !== 'res') return;
          onResult(msg);
        }
      });
    }

    function subscribe() {
      if (!client || !connected) return;
      client.subscribe(root + '/#', { qos: 1 }, function (err) {
        if (err) {
          onLog('subscribe failed: ' + err.message);
          setStatus('error', '订阅房间失败：' + err.message);
          return;
        }
        // 订阅完成后再发布本端状态，避免自己收不到 retained
        if (role === 'host') {
          if (!hostState) hostState = baseState(true);
          publishPresence();
          if (lastState) {
            encryptJSON(key, lastState, aad).then(function (payload) {
              publishRaw(stateTopic, payload, true);
            });
          }
        } else {
          if (!guestState) guestState = baseState(true);
          publishPresence();
        }
      });
    }

    function bindClient() {
      client.on('connect', function () {
        connected = true;
        setStatus('connected');
        subscribe();
        startHeartbeat();
        if (connectTimer) clearTimeout(connectTimer);
        connectTimer = 0;
        if (connectResolve) {
          const resolve = connectResolve;
          connectResolve = null;
          connectReject = null;
          resolve(controller);
        }
      });

      client.on('reconnect', function () {
        connected = false;
        setStatus('reconnecting');
      });

      client.on('close', function () {
        connected = false;
        if (!closed) setStatus('closed');
      });

      client.on('offline', function () {
        connected = false;
        if (!closed) setStatus('offline');
      });

      client.on('error', function (err) {
        if (closed) return;
        setStatus('error', err && err.message ? err.message : '中继连接出错');
        if (connectReject) {
          if (connectTimer) clearTimeout(connectTimer);
          connectTimer = 0;
          const reject = connectReject;
          connectResolve = null;
          connectReject = null;
          reject(new Error(err && err.message ? err.message : '中继连接出错'));
        }
      });

      client.on('message', onMessage);
    }

    function connect() {
      if (closed) return Promise.reject(new Error('连接已关闭'));
      if (connected) return Promise.resolve(controller);
      if (connectPromise) return connectPromise;

      setStatus('connecting');
      connectPromise = deriveKey(code)
        .then(function (derived) {
          key = derived;
          return hashRoom(code);
        })
        .then(function (hash) {
          roomHash = hash;
          root = PREFIX + roomHash;
          hostTopic = root + '/host';
          stateTopic = root + '/state';
          aad = PREFIX + roomHash;

          return encryptJSON(key, baseState(false), aad);
        })
        .then(function (willPayload) {
          return new Promise(function (resolve, reject) {
            connectResolve = resolve;
            connectReject = reject;
            const url = String(o.brokerUrl);
            try {
              client = mqttLib.connect(url, {
                clientId: makeClientId(role, selfId),
                clean: true,
                protocolVersion: 4,
                keepalive: 30,
                reconnectPeriod: 2500,
                connectTimeout: 9000,
                will: {
                  topic: presenceTopic(),
                  payload: willPayload,
                  qos: 1,
                  retain: true,
                },
              });
            } catch (err) {
              connectResolve = null;
              connectReject = null;
              reject(err);
              return;
            }
            bindClient();
            connectTimer = setTimeout(function () {
              if (connected) return;
              connectTimer = 0;
              connectResolve = null;
              connectReject = null;
              try { if (client) client.end(true); } catch (e) { /* ignore */ }
              connectPromise = null;
              reject(new Error('连接中继超时，请检查网络或换一个中继'));
            }, CONNECT_TIMEOUT_MS);
            if (connectTimer.unref) connectTimer.unref();
          });
        });

      return connectPromise;
    }

    function setHostState(partial) {
      if (role !== 'host') return Promise.resolve(false);
      hostState = mergeState(hostState, partial, true);
      return publishPresence();
    }

    function setGuestState(partial) {
      if (role !== 'guest') return Promise.resolve(false);
      guestState = mergeState(guestState, partial, true);
      return publishPresence();
    }

    function publishState(state) {
      if (role !== 'host') return Promise.resolve(false);
      const msg = Object.assign({}, state || {}, {
        v: PROTO,
        kind: 'state',
        from: selfId,
        hostId: selfId,
        ts: (state && state.ts) || Date.now(),
      });
      lastState = msg;
      // 快照同时走 P2P 和 retained MQTT，保证客机快速收到且断线/刷新可恢复。
      const viaRtc = sendRtc(msg);
      if (!connected) return Promise.resolve(viaRtc);
      return encryptJSON(key, msg, aad).then(function (payload) {
        return publishRaw(stateTopic, payload, true);
      });
    }

    function publishShot(targetId, shot) {
      if (!targetId) return Promise.resolve(false);
      const msg = Object.assign({}, shot || {}, {
        v: PROTO,
        kind: 'shot',
        from: selfId,
        to: String(targetId),
        ts: Date.now(),
      });
      if (sendRtc(msg)) return Promise.resolve(true);
      if (!connected) return Promise.resolve(false);
      return encryptJSON(key, msg, aad).then(function (payload) {
        return publishRaw(root + '/shot/' + targetId, payload, false);
      });
    }

    function publishResult(shooterId, result) {
      if (!shooterId) return Promise.resolve(false);
      const msg = Object.assign({}, result || {}, {
        v: PROTO,
        kind: 'res',
        from: selfId,
        to: String(shooterId),
        ts: Date.now(),
      });
      if (sendRtc(msg)) return Promise.resolve(true);
      if (!connected) return Promise.resolve(false);
      return encryptJSON(key, msg, aad).then(function (payload) {
        return publishRaw(root + '/res/' + shooterId, payload, false);
      });
    }

    function finishDisconnect() {
      if (ended) return;
      ended = true;
      closeRtc();
      try { if (client) client.end(false); } catch (e) { /* ignore */ }
      connected = false;
      setStatus('closed');
      if (disconnectResolve) {
        const resolve = disconnectResolve;
        disconnectResolve = null;
        disconnectPromise = null;
        resolve();
      }
    }

    function disconnect() {
      if (disconnectPromise) return disconnectPromise;
      closed = true;
      stopHeartbeat();

      disconnectPromise = new Promise(function (resolve) {
        disconnectResolve = resolve;
        let payloadPromise;
        if (!client || !connected) {
          setTimeout(function () {
            finishDisconnect();
            resolve();
          }, 0);
          return;
        }
        if (role === 'host') {
          const offline = mergeState(hostState, { online: false }, false);
          payloadPromise = encryptJSON(key, offline, aad);
        } else {
          payloadPromise = Promise.resolve('');
        }

        payloadPromise.then(function (payload) {
          const topic = presenceTopic();
          const done = function () { setTimeout(finishDisconnect, 100); };
          try {
            client.publish(topic, payload, { qos: 1, retain: true }, done);
          } catch (e) {
            finishDisconnect();
            return;
          }
          setTimeout(finishDisconnect, 900); // 中继不回 PUBACK 时也别卡住
        }).catch(function () {
          finishDisconnect();
        });
      });

      return disconnectPromise;
    }

    const controller = {
      role: role,
      code: code,
      formattedCode: formatCode(code),
      roomHash: function () { return roomHash; },
      topics: function () {
        return { root: root, host: hostTopic, state: stateTopic, presence: presenceTopic() };
      },
      connect: connect,
      setHostState: setHostState,
      setGuestState: setGuestState,
      publishState: publishState,
      publishShot: publishShot,
      publishResult: publishResult,
      publishPresence: publishPresence,
      disconnect: disconnect,
      isConnected: function () { return connected; },
      rtcConnected: function () { return !!(rtcDc && rtcDc.readyState === 'open'); },
      rtcInfo: function () {
        return {
          supported: rtcSupported(),
          peer: rtcPeerId,
          pc: !!rtcPc,
          connectionState: rtcPc ? rtcPc.connectionState : '',
          iceConnectionState: rtcPc ? rtcPc.iceConnectionState : '',
          iceGatheringState: rtcPc ? rtcPc.iceGatheringState : '',
          signalingState: rtcPc ? rtcPc.signalingState : '',
          dataChannelState: rtcDc ? rtcDc.readyState : '',
        };
      },
      _onMessage: onMessage,
      _client: function () { return client; },
    };

    return Promise.resolve(controller);
  }

  return {
    PROTO: PROTO,
    PREFIX: PREFIX,
    CODE_ALPHABET: CODE_ALPHABET,
    CODE_LEN: CODE_LEN,
    normalizeCode: normalizeCode,
    isValidCode: isValidCode,
    formatCode: formatCode,
    randomCode: randomCode,
    hashRoom: hashRoom,
    deriveKey: deriveKey,
    encryptJSON: encryptJSON,
    decryptJSON: decryptJSON,
    createNet: createNet,
  };
});
