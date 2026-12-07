'use strict';
// Voice chat with an AI player. The mic goes to the server as 16 kHz PCM, the AI's voice comes back as 24 kHz PCM.
// The AI's cards and thinking stay on the server.
(function () {
  const CAPTURE = `
    class Cap extends AudioWorkletProcessor {
      constructor() { super(); this.ratio = sampleRate / 16000; this.pos = 0; this.sum = 0; this.n = 0; this.out = new Int16Array(640); this.i = 0; }
      process(inputs) {
        const x = inputs[0] && inputs[0][0];
        if (!x) return true;
        for (let k = 0; k < x.length; k++) {
          this.sum += x[k]; this.n++; this.pos += 1;
          if (this.pos >= this.ratio) {
            this.pos -= this.ratio;
            const v = Math.max(-1, Math.min(1, this.sum / this.n));
            this.sum = 0; this.n = 0;
            this.out[this.i++] = v < 0 ? v * 0x8000 : v * 0x7fff;
            if (this.i === this.out.length) { this.port.postMessage(this.out.buffer, [this.out.buffer]); this.out = new Int16Array(640); this.i = 0; }
          }
        }
        return true;
      }
    }
    registerProcessor('poker-cap', Cap);`;

  const AIV = {
    on: false,
    connecting: false,
    pid: null,
    speaking: false,
    caption: '',
    onChange: () => {},
    socket: null,
    ctx: null,
    mic: null,
    node: null,
    sources: [],
    nextT: 0,

    init(socket) {
      this.socket = socket;
      socket.on('ai-audio', (buf) => this.play(buf));
      socket.on('ai-voice-event', (e) => { if (e.type === 'interrupted') this.flush(); });
      socket.on('ai-caption', (c) => { this.caption = c.text; this.onChange(); });
      socket.on('ai-voice-state', (st) => {
        if (st.pid) this.pid = st.pid;
        if (!st.on) { this.stopLocal(); if (st.reason) this.onError(st.reason); }
        else { this.on = true; this.connecting = !!st.connecting; }
        this.onChange();
      });
    },
    onError: () => {},

    async start(aiPid) {
      if (this.on) return null;
      try {
        this.ctx = this.ctx || new AudioContext();
        if (this.ctx.state === 'suspended') await this.ctx.resume();
        this.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        const url = URL.createObjectURL(new Blob([CAPTURE], { type: 'application/javascript' }));
        await this.ctx.audioWorklet.addModule(url);
        const src = this.ctx.createMediaStreamSource(this.mic);
        this.node = new AudioWorkletNode(this.ctx, 'poker-cap');
        this.node.port.onmessage = (e) => { if (this.on && !this.connecting) this.socket.emit('ai-mic', e.data); };
        const mute = this.ctx.createGain(); mute.gain.value = 0;
        src.connect(this.node).connect(mute).connect(this.ctx.destination);
      } catch (e) {
        this.stopLocal();
        return 'Could not open your microphone for voice chat.';
      }
      this.on = true; this.connecting = true; this.pid = aiPid;
      this.onChange();
      const r = await new Promise((res) => this.socket.emit('ai-voice', { on: true, pid: aiPid }, res));
      if (r && r.error) { this.stopLocal(); this.onChange(); return r.error; }
      return null;
    },

    stop() {
      if (this.socket) this.socket.emit('ai-voice', { on: false, pid: this.pid });
      this.stopLocal();
      this.onChange();
    },

    stopLocal() {
      this.on = false; this.connecting = false; this.caption = '';
      this.flush();
      if (this.node) { try { this.node.disconnect(); } catch (e) { /* gone */ } this.node = null; }
      if (this.mic) { for (const t of this.mic.getTracks()) t.stop(); this.mic = null; }
    },

    play(buf) {
      if (!this.on || !this.ctx) return;
      const pcm = new Int16Array(buf instanceof ArrayBuffer ? buf : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
      if (!pcm.length) return;
      const b = this.ctx.createBuffer(1, pcm.length, 24000);
      const ch = b.getChannelData(0);
      for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000;
      const s = this.ctx.createBufferSource();
      s.buffer = b;
      s.connect(this.ctx.destination);
      const now = this.ctx.currentTime;
      if (this.nextT < now + 0.02) this.nextT = now + 0.06; // small cushion against network jitter
      s.start(this.nextT);
      this.nextT += b.duration;
      this.sources.push(s);
      s.onended = () => {
        this.sources = this.sources.filter((x) => x !== s);
        if (!this.sources.length && this.speaking) { this.speaking = false; this.onChange(); }
      };
      if (!this.speaking) { this.speaking = true; this.onChange(); }
    },

    // The person talked over the AI: stop its voice right away.
    flush() {
      for (const s of this.sources) { try { s.stop(); } catch (e) { /* not started */ } }
      this.sources = [];
      this.nextT = 0;
      if (this.speaking) { this.speaking = false; this.onChange(); }
    },
  };

  window.AIV = AIV;
}());
