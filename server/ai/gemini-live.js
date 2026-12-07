'use strict';
// Minimal Gemini Live client over a raw WebSocket (Node 22+ has WebSocket built in).
// Audio in: 16 kHz 16-bit mono PCM. Audio out: 24 kHz 16-bit mono PCM.

const HOST = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

class GeminiLive {
  constructor({ apiKey, model, voice, system, tools, onAudio, onEvent, onToolCall, log }) {
    this.apiKey = apiKey;
    this.model = model;
    this.voice = voice;
    this.system = system;
    this.tools = tools;
    this.onAudio = onAudio || (() => {});
    this.onEvent = onEvent || (() => {});
    this.onToolCall = onToolCall || (() => {});
    this.log = log || ((...a) => console.log('[gemini]', ...a));
    this.ws = null;
    this.ready = false;
    this.closed = false;
    this.handle = null;
    this.queue = []; // text sent before setup finished
    this.failures = 0;
    this.usage = { in: 0, out: 0 };
  }

  connect() {
    if (this.closed) return;
    const ws = new WebSocket(`${HOST}?key=${encodeURIComponent(this.apiKey)}`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.ready = false;
    ws.onopen = () => {
      const setup = {
        model: `models/${this.model}`,
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: this.voice } } },
        },
        systemInstruction: { parts: [{ text: this.system }] },
        tools: [{ functionDeclarations: this.tools }],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        contextWindowCompression: { slidingWindow: {} },
        sessionResumption: this.handle ? { handle: this.handle } : {},
      };
      ws.send(JSON.stringify({ setup }));
    };
    ws.onmessage = (ev) => {
      let msg;
      try {
        const text = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8');
        msg = JSON.parse(text);
      } catch (e) { return; }
      this.handle_(msg);
    };
    ws.onerror = (e) => this.log('socket error', e && e.message);
    ws.onclose = (ev) => {
      this.ready = false;
      if (this.closed) return;
      this.log(`closed (${ev.code}) ${ev.reason || ''}`);
      this.failures += 1;
      if (this.failures > 4) { this.onEvent({ type: 'down', reason: ev.reason || `code ${ev.code}` }); return; }
      setTimeout(() => this.connect(), 400 * this.failures);
    };
  }

  handle_(msg) {
    if (msg.setupComplete) {
      this.ready = true;
      this.failures = 0;
      this.onEvent({ type: 'ready', resumed: !!this.handle });
      const q = this.queue; this.queue = [];
      for (const m of q) this.ws.send(m);
      return;
    }
    if (msg.serverContent) {
      const sc = msg.serverContent;
      if (sc.modelTurn && sc.modelTurn.parts) {
        for (const part of sc.modelTurn.parts) {
          if (part.inlineData && part.inlineData.data) this.onAudio(Buffer.from(part.inlineData.data, 'base64'));
        }
      }
      if (sc.interrupted) this.onEvent({ type: 'interrupted' });
      if (sc.inputTranscription && sc.inputTranscription.text) this.onEvent({ type: 'heard', text: sc.inputTranscription.text });
      if (sc.outputTranscription && sc.outputTranscription.text) this.onEvent({ type: 'said', text: sc.outputTranscription.text });
      if (sc.turnComplete) this.onEvent({ type: 'turn-complete' });
    }
    if (msg.toolCall && msg.toolCall.functionCalls) this.onToolCall(msg.toolCall.functionCalls);
    if (msg.toolCallCancellation) this.onEvent({ type: 'tool-cancel', ids: msg.toolCallCancellation.ids });
    if (msg.sessionResumptionUpdate) {
      const u = msg.sessionResumptionUpdate;
      if (u.resumable && u.newHandle) this.handle = u.newHandle;
    }
    if (msg.goAway) this.log('server will close soon', JSON.stringify(msg.goAway));
    if (msg.usageMetadata) {
      const u = msg.usageMetadata;
      this.usage.in = Math.max(this.usage.in, u.promptTokenCount || 0);
      this.usage.out += u.responseTokenCount || 0;
    }
    if (msg.error) this.log('error', JSON.stringify(msg.error));
  }

  sendRaw(obj) {
    const m = JSON.stringify(obj);
    if (this.ready && this.ws && this.ws.readyState === 1) this.ws.send(m);
    else this.queue.push(m);
  }

  sendAudio(buf) {
    if (!this.ready || !this.ws || this.ws.readyState !== 1) return; // audio is useless once stale
    this.ws.send(JSON.stringify({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: buf.toString('base64') } } }));
  }

  // respond=false only adds context; respond=true asks the model to take its turn now.
  sendText(text, respond) {
    this.sendRaw({ clientContent: { turns: [{ role: 'user', parts: [{ text }] }], turnComplete: !!respond } });
  }

  sendToolResponse(functionResponses) {
    this.sendRaw({ toolResponse: { functionResponses } });
  }

  close() {
    this.closed = true;
    try { if (this.ws) this.ws.close(); } catch (e) { /* already closed */ }
  }
}

module.exports = { GeminiLive };
