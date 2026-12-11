/**
 * Web Audio API 轻量科技音效与心跳声合成器（零外部音频依赖）
 */
export class SoundFX {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.heartbeatEnabled = false;
    this._lastBeatMs = 0;
  }

  _ensureCtx() {
    if (!this.enabled) return null;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  unlock() {
    this._ensureCtx();
  }

  _tone(freqStart, freqEnd, durationSec, type = 'sine', gainPeak = 0.08, delaySec = 0) {
    const ctx = this._ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime + delaySec;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, now);
    if (freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + durationSec);
    }
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + durationSec + 0.02);
  }

  playClick() {
    this._tone(620, 880, 0.06, 'sine', 0.045);
  }

  playGesture() {
    this._tone(523.25, 659.25, 0.09, 'triangle', 0.06, 0);
    this._tone(783.99, 1046.5, 0.14, 'sine', 0.06, 0.07);
  }

  playRep(count = 1) {
    const base = 440 + Math.min(count, 10) * 32;
    this._tone(base, base * 1.25, 0.11, 'triangle', 0.065);
  }

  playSuccess() {
    this._tone(523.25, 523.25, 0.12, 'triangle', 0.07, 0);
    this._tone(659.25, 659.25, 0.12, 'triangle', 0.07, 0.09);
    this._tone(783.99, 1046.5, 0.24, 'sine', 0.08, 0.18);
  }

  playError() {
    this._tone(240, 175, 0.16, 'sawtooth', 0.035);
  }

  playAlert() {
    this._tone(420, 310, 0.11, 'square', 0.03, 0);
    this._tone(420, 310, 0.11, 'square', 0.03, 0.14);
  }

  /**
   * 在器官透视/高心率时播放柔和“咚-咚”双搏心跳声
   */
  tickHeartbeat(bpm, nowMs) {
    if (!this.enabled || !this.heartbeatEnabled) return;
    const intervalMs = (60 / Math.max(55, Math.min(180, bpm))) * 1000;
    if (nowMs - this._lastBeatMs < intervalMs) return;
    this._lastBeatMs = nowMs;
    this._tone(72, 42, 0.08, 'sine', 0.045, 0);
    this._tone(64, 38, 0.09, 'sine', 0.032, 0.14);
  }
}
