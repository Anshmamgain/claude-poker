/* Voice and video at the table: a WebRTC mesh. Whoever joins the call last dials everyone already in it.
   Every connection always carries one audio and one video slot, so turning the camera or mic on or off
   is just a track swap and never needs renegotiation. */
(() => {
  'use strict';

  const VIDEO = { width: { ideal: 480 }, height: { ideal: 360 }, frameRate: { ideal: 15, max: 20 }, facingMode: 'user' };
  const AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };

  const RTC = {
    socket: null,
    ice: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }],
    audioTrack: null,
    videoTrack: null,
    local: new MediaStream(),
    micOn: false,
    camOn: false,
    peers: new Map(), // pid -> { pc, initiator, queue, audioTx, videoTx }
    remote: new Map(), // pid -> MediaStream
    speaking: new Set(),
    needsGesture: false,
    selfId: null,
    onChange: () => {},
    chain: Promise.resolve(),
    audioCtx: null,
    meters: new Map(),
  };

  RTC.init = async function init(socket) {
    this.socket = socket;
    try {
      const r = await fetch(`${(window.BLUFF_CONFIG || {}).base || ''}/api/ice`);
      const j = await r.json();
      if (Array.isArray(j.iceServers) && j.iceServers.length) this.ice = j.iceServers;
    } catch (e) { /* STUN defaults are fine on most networks */ }
    socket.on('rtc-peers', (ids) => { for (const id of ids) this.queue(() => this.call(id)); });
    socket.on('rtc-signal', ({ from, data }) => this.queue(() => this.onSignal(from, data)));
    socket.on('rtc-peer-left', ({ id }) => this.drop(id));
    setInterval(() => this.measure(), 180);
  };

  RTC.queue = function queue(fn) {
    this.chain = this.chain.then(fn).catch((e) => console.warn('rtc', e));
    return this.chain;
  };

  RTC.supported = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.RTCPeerConnection);

  // Ask for camera + mic once. Falls back to mic only, then to listening only.
  RTC.startMedia = async function startMedia() {
    if (!this.supported()) return { error: 'This browser cannot do video calls. Open the link in Chrome or Safari.' };
    let stream = null; let error = null;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO, video: VIDEO }); } catch (e) {
      error = e;
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO }); } catch (e2) { error = e2; }
    }
    if (stream) {
      this.audioTrack = stream.getAudioTracks()[0] || null;
      this.videoTrack = stream.getVideoTracks()[0] || null;
    }
    this.micOn = !!this.audioTrack;
    this.camOn = !!this.videoTrack;
    this.rebuildLocal();
    this.onChange();
    if (!stream) return { error: describe(error) };
    if (!this.videoTrack) return { warning: 'Camera is off: your browser did not allow it. You can still talk.' };
    return {};
  };

  function describe(e) {
    if (!e) return 'Camera and mic are off.';
    if (e.name === 'NotAllowedError') return 'Camera and mic are blocked. Allow them in the address bar, then press the mic button.';
    if (e.name === 'NotFoundError') return 'No camera or mic found on this device.';
    if (!window.isSecureContext) return 'Video needs a secure https link.';
    return 'Camera and mic could not start.';
  }

  RTC.rebuildLocal = function rebuildLocal() {
    this.local = new MediaStream([this.audioTrack, this.camOn ? this.videoTrack : null].filter(Boolean));
  };

  RTC.ready = function ready() { if (this.socket) this.socket.emit('rtc-ready'); };

  RTC.signal = function signal(to, data) { this.socket.emit('rtc-signal', { to, data }); };

  RTC.newPeer = function newPeer(pid, initiator) {
    this.drop(pid, true);
    const pc = new RTCPeerConnection({ iceServers: this.ice });
    const peer = { pc, initiator, queue: [], pid };
    this.peers.set(pid, peer);
    pc.onicecandidate = (e) => { if (e.candidate) this.signal(pid, { candidate: e.candidate.toJSON() }); };
    pc.ontrack = (e) => {
      // A fresh stream object each time, so <video> and <audio> elements notice the new track.
      const old = this.remote.get(pid);
      const keep = old ? old.getTracks().filter((t) => t.kind !== e.track.kind) : [];
      const s = new MediaStream([...keep, e.track]);
      this.remote.set(pid, s);
      if (s.getAudioTracks().length) this.playAudio(pid, s);
      e.track.onunmute = () => this.onChange();
      this.onChange();
    };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === 'connected') this.capBitrate(peer);
      if ((st === 'failed' || st === 'disconnected') && initiator) {
        setTimeout(() => {
          if (this.peers.get(pid) === peer && ['failed', 'disconnected'].includes(pc.connectionState)) this.queue(() => this.call(pid));
        }, st === 'failed' ? 1000 : 5000);
      }
      this.onChange();
    };
    return peer;
  };

  RTC.call = async function call(pid) {
    const peer = this.newPeer(pid, true);
    const { pc } = peer;
    peer.audioTx = pc.addTransceiver('audio', { direction: 'sendrecv' });
    peer.videoTx = pc.addTransceiver('video', { direction: 'sendrecv' });
    await peer.audioTx.sender.replaceTrack(this.audioTrack || null);
    await peer.videoTx.sender.replaceTrack(this.camOn ? this.videoTrack : null);
    await pc.setLocalDescription(await pc.createOffer());
    this.signal(pid, { sdp: pc.localDescription.toJSON() });
  };

  RTC.onSignal = async function onSignal(from, data) {
    if (data.sdp && data.sdp.type === 'offer') {
      const mine = this.peers.get(from);
      // Both sides dialled at once: the higher id keeps its own call, the lower id answers.
      if (mine && mine.initiator && mine.pc.signalingState === 'have-local-offer' && this.selfId > from) return;
      const peer = this.newPeer(from, false);
      const { pc } = peer;
      await pc.setRemoteDescription(data.sdp);
      for (const t of pc.getTransceivers()) {
        const kind = t.receiver.track.kind;
        t.direction = 'sendrecv';
        if (kind === 'audio' && !peer.audioTx) { peer.audioTx = t; await t.sender.replaceTrack(this.audioTrack || null); }
        if (kind === 'video' && !peer.videoTx) { peer.videoTx = t; await t.sender.replaceTrack(this.camOn ? this.videoTrack : null); }
      }
      await pc.setLocalDescription(await pc.createAnswer());
      this.signal(from, { sdp: pc.localDescription.toJSON() });
      await this.flush(peer);
    } else if (data.sdp && data.sdp.type === 'answer') {
      const peer = this.peers.get(from);
      if (!peer || !peer.initiator || peer.pc.signalingState !== 'have-local-offer') return;
      await peer.pc.setRemoteDescription(data.sdp);
      await this.flush(peer);
    } else if (data.candidate) {
      const peer = this.peers.get(from);
      if (!peer) return;
      if (peer.pc.remoteDescription) { try { await peer.pc.addIceCandidate(data.candidate); } catch (e) { /* stale candidate */ } } else peer.queue.push(data.candidate);
    }
  };

  RTC.flush = async function flush(peer) {
    const q = peer.queue.splice(0);
    for (const c of q) { try { await peer.pc.addIceCandidate(c); } catch (e) { /* ignore */ } }
  };

  RTC.capBitrate = function capBitrate(peer) {
    const s = peer.videoTx && peer.videoTx.sender;
    if (!s || !s.getParameters) return;
    const p = s.getParameters();
    if (!p.encodings || !p.encodings.length) p.encodings = [{}];
    p.encodings[0].maxBitrate = 320000;
    s.setParameters(p).catch(() => {});
  };

  RTC.drop = function drop(pid, silent) {
    const peer = this.peers.get(pid);
    if (peer) { try { peer.pc.close(); } catch (e) { /* closed */ } this.peers.delete(pid); }
    this.remote.delete(pid);
    const el = document.getElementById(`audio-${pid}`);
    if (el) { el.srcObject = null; el.remove(); }
    this.meters.delete(pid);
    if (!silent) this.onChange();
  };

  RTC.dropAll = function dropAll() { for (const pid of [...this.peers.keys()]) this.drop(pid, true); this.onChange(); };

  RTC.playAudio = function playAudio(pid, stream) {
    let el = document.getElementById(`audio-${pid}`);
    if (!el) {
      el = document.createElement('audio');
      el.id = `audio-${pid}`;
      el.autoplay = true;
      document.getElementById('audioSink').appendChild(el);
    }
    if (el.srcObject !== stream) el.srcObject = stream;
    const p = el.play();
    if (p) p.catch(() => { this.needsGesture = true; this.onChange(); });
  };

  RTC.unlockAudio = function unlockAudio() {
    this.needsGesture = false;
    for (const el of document.querySelectorAll('#audioSink audio')) el.play().catch(() => {});
    if (this.audioCtx && this.audioCtx.state === 'suspended') this.audioCtx.resume();
    this.onChange();
  };

  async function eachSender(kind, track) {
    for (const peer of RTC.peers.values()) {
      const tx = kind === 'audio' ? peer.audioTx : peer.videoTx;
      if (tx) { try { await tx.sender.replaceTrack(track); } catch (e) { console.warn(e); } }
    }
  }

  RTC.toggleMic = async function toggleMic() {
    if (!this.audioTrack) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: AUDIO });
        this.audioTrack = s.getAudioTracks()[0];
        await eachSender('audio', this.audioTrack);
      } catch (e) { return describe(e); }
      this.micOn = true;
    } else {
      this.micOn = !this.micOn;
      this.audioTrack.enabled = this.micOn;
    }
    this.rebuildLocal();
    this.onChange();
    return null;
  };

  RTC.toggleCam = async function toggleCam() {
    if (this.camOn) {
      this.camOn = false;
      await eachSender('video', null);
      if (this.videoTrack) this.videoTrack.stop();
      this.videoTrack = null;
    } else {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: VIDEO });
        this.videoTrack = s.getVideoTracks()[0];
      } catch (e) { return describe(e); }
      this.camOn = true;
      await eachSender('video', this.videoTrack);
    }
    this.rebuildLocal();
    this.onChange();
    return null;
  };

  // Who is talking right now: a light RMS meter on every audio stream, ours included.
  RTC.measure = function measure() {
    const streams = new Map();
    if (this.audioTrack && this.micOn && this.selfId) streams.set(this.selfId, this.local);
    for (const [pid, s] of this.remote) if (s.getAudioTracks().length) streams.set(pid, s);
    if (!streams.size) { if (this.speaking.size) { this.speaking.clear(); this.onSpeaking && this.onSpeaking(); } return; }
    if (!this.audioCtx) {
      try { this.audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return; }
    }
    if (this.audioCtx.state === 'suspended') return;
    const now = new Set();
    for (const [pid, s] of streams) {
      let m = this.meters.get(pid);
      const track = s.getAudioTracks()[0];
      if (!m || m.track !== track) {
        try {
          const src = this.audioCtx.createMediaStreamSource(new MediaStream([track]));
          const an = this.audioCtx.createAnalyser();
          an.fftSize = 512;
          src.connect(an);
          m = { track, an, buf: new Uint8Array(an.fftSize) };
          this.meters.set(pid, m);
        } catch (e) { continue; }
      }
      m.an.getByteTimeDomainData(m.buf);
      let sum = 0;
      for (let i = 0; i < m.buf.length; i++) { const v = (m.buf[i] - 128) / 128; sum += v * v; }
      const rms = Math.sqrt(sum / m.buf.length);
      if (rms > 0.035) now.add(pid);
    }
    const changed = now.size !== this.speaking.size || [...now].some((x) => !this.speaking.has(x));
    this.speaking = now;
    if (changed && this.onSpeaking) this.onSpeaking();
  };

  window.RTC = RTC;
})();
