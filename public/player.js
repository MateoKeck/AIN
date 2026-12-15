// Narration playback shared by Listen, Watch and Scroll.
//
// Voice  - speaks ONE segment. Uses the server's AI voice when there is one, falls back to the
//          device's built-in voice, and falls back again to silent captions-only timing.
// Player - plays a whole rundown (the podcast episode / the broadcast) segment by segment.

// The browser has ONE speech queue, shared by every Voice (the episode player and Scroll's clips).
// Whoever spoke last owns it; a voice only cancels speech that is its own, and one that had the
// queue taken from it stops cleanly and speaks again from where it was when resumed.
let speechOwner = null;

export class Voice {
  constructor(cb = {}) {
    this.cb = cb;
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.mode = 'idle'; // idle | audio | speech | silent
    this.token = 0;
    this.seg = null;
    this.fraction = 0;
    this.paused = false;
    this.muted = false;
    this.elapsed = 0;
    this.rate = 1;
    this.timer = null;
    this.audio.addEventListener('timeupdate', () => { if (this.mode === 'audio' && this.audio.duration) this.#set(this.audio.currentTime / this.audio.duration); });
    this.audio.addEventListener('ended', () => { if (this.mode === 'audio') this.#done(); });
    this.audio.addEventListener('error', () => { if (this.mode === 'audio' && this.seg) this.#fallback(this.token); });
    this.audio.addEventListener('waiting', () => { if (this.mode === 'audio') this.cb.onWaiting?.(true); });
    this.audio.addEventListener('playing', () => this.cb.onWaiting?.(false));
  }

  get active() { return this.mode !== 'idle'; }

  start(seg, { muted = this.muted } = {}) {
    this.stop();
    Object.assign(this, { seg, muted, paused: false, fraction: 0, elapsed: 0, heard: 0 });
    const token = this.token;
    if (seg.audioUrl) {
      this.mode = 'audio';
      this.audio.muted = muted;
      this.audio.src = seg.audioUrl;
      this.audio.defaultPlaybackRate = this.rate; // survives the load that follows
      this.audio.playbackRate = this.rate;
      this.cb.onWaiting?.(true);
      this.audio.play().catch((e) => { if (token === this.token && e.name !== 'AbortError') this.#fallback(token); });
    } else this.#fallback(token);
  }

  // No server audio (no key, over budget, offline): device voice, or captions-only if muted/unavailable.
  #fallback(token) {
    if (token !== this.token || this.mode === 'speech' || this.mode === 'silent') return;
    this.audio.pause();
    if (!this.muted && this.#speak(0)) this.mode = 'speech'; else this.mode = 'silent';
    this.cb.onWaiting?.(false);
    clearInterval(this.timer);
    this.timer = setInterval(() => {
      if (token !== this.token) return clearInterval(this.timer);
      if (this.paused) return;
      this.elapsed += 0.2 * this.rate;
      const est = this.elapsed / this.seg.seconds;
      if (this.mode === 'silent') { if (est >= 1) this.#done(); else this.#set(est); }
      else if (this.mode === 'speech') this.#set(Math.max(this.fraction, Math.min(0.97, est)));
    }, 200);
  }

  /** Speak the segment with the device voice from character `from`. False if there is no device voice. */
  #speak(from) {
    const synth = window.speechSynthesis;
    if (!synth || !window.SpeechSynthesisUtterance || !this.seg) return false;
    const token = this.token;
    const text = this.seg.text;
    const u = new SpeechSynthesisUtterance(text.slice(from));
    u.rate = this.rate;
    u.onboundary = (e) => {
      if (token !== this.token || this.utterance !== u) return;
      this.heard = Math.max(this.heard, from + e.charIndex);
      this.#set(Math.max(this.fraction, (from + e.charIndex) / text.length));
    };
    u.onend = () => { if (token === this.token && this.utterance === u && this.mode === 'speech') this.#done(); };
    u.onerror = (e) => { if (token === this.token && this.utterance === u && this.mode === 'speech' && e.error !== 'interrupted' && e.error !== 'canceled') this.mode = 'silent'; };
    if (speechOwner && speechOwner !== this) speechOwner.#interrupted();
    synth.cancel();
    // cancel() and speak() both leave the queue paused if another voice paused it, and the new
    // utterance would then sit there unspoken while this voice reports that it is playing.
    synth.resume();
    speechOwner = this;
    this.utterance = u;
    this.cut = false;
    this.heard = Math.max(this.heard, from);
    synth.speak(u);
    return true;
  }

  /** Another voice took the speech queue: stop where we are, and tell the owner so it can show "paused". */
  #interrupted() {
    if (this.mode !== 'speech') return;
    this.utterance = null; // its end/error events no longer count
    this.cut = true;
    if (!this.paused) { this.paused = true; this.cb.onInterrupted?.(); }
  }

  /**
   * Where to pick speech up again: the start of the sentence the listener was in.
   * `spoken` asks for the last position the device's voice confirmed, so nothing unheard is
   * skipped when it speaks more slowly than the estimate. A voice that never reports where it is
   * has confirmed nothing past the start of its last utterance, so that is where it resumes:
   * repeating is better than skipping. The time estimate is only for captions that ran without sound.
   */
  #resumeChar({ spoken = false } = {}) {
    const text = this.seg?.text || '';
    const at = spoken ? Math.min(this.heard, text.length) : Math.floor(this.fraction * text.length);
    const before = text.slice(0, at);
    const cut = Math.max(before.lastIndexOf('. '), before.lastIndexOf('? '), before.lastIndexOf('! '));
    return cut < 0 ? 0 : cut + 2;
  }

  pause() {
    if (!this.active || this.paused) return;
    this.paused = true;
    if (this.mode === 'audio') this.audio.pause();
    if (this.mode === 'speech' && speechOwner === this) window.speechSynthesis.pause();
  }

  resume() {
    if (!this.active || !this.paused) return;
    this.paused = false;
    if (this.mode === 'audio') this.audio.play().catch(() => {});
    if (this.mode === 'speech') {
      const synth = window.speechSynthesis;
      // Still ours and merely paused: carry on. Otherwise the queue was taken or emptied: speak again.
      if (speechOwner === this && !this.cut && synth.speaking) synth.resume();
      else if (!this.#speak(this.#resumeChar({ spoken: true }))) this.mode = 'silent';
    }
  }

  /** Playback speed. Applies at once to an audio file; a device voice picks it up on the next segment. */
  setRate(rate) {
    this.rate = Math.max(0.5, Math.min(2, Number(rate) || 1));
    this.audio.defaultPlaybackRate = this.rate;
    this.audio.playbackRate = this.rate;
  }

  setMuted(muted) {
    this.muted = muted;
    this.audio.muted = muted;
    if (muted && this.mode === 'speech') { // keep captions running
      if (speechOwner === this) { window.speechSynthesis.cancel(); speechOwner = null; }
      this.utterance = null;
      this.mode = 'silent';
    } else if (!muted && this.mode === 'silent' && this.seg && !this.paused) {
      // Unmuting a clip that has only a device voice: start speaking from the current sentence.
      const from = this.#resumeChar();
      this.elapsed = (from / Math.max(1, this.seg.text.length)) * this.seg.seconds;
      if (this.#speak(from)) this.mode = 'speech';
    }
  }

  stop() {
    this.token++;
    clearInterval(this.timer);
    this.audio.pause();
    if (this.mode === 'speech' && speechOwner === this) { window.speechSynthesis?.cancel(); speechOwner = null; }
    this.utterance = null;
    this.mode = 'idle';
    this.seg = null;
  }

  #set(f) { this.fraction = Math.max(0, Math.min(1, f)); this.cb.onProgress?.(this.fraction); }
  #done() { const seg = this.seg; this.stop(); this.fraction = 1; this.cb.onEnd?.(seg); }
}

export class Player extends EventTarget {
  constructor() {
    super();
    Object.assign(this, { rundown: null, index: 0, playing: false, started: false, ended: false, waiting: false, fraction: 0 });
    this.voice = new Voice({
      onProgress: (f) => { this.fraction = f; this.#emit('progress'); },
      onWaiting: (w) => { this.waiting = w; this.#emit('state'); },
      onInterrupted: () => { this.playing = false; this.#emit('state'); }, // a Scroll clip took the device voice
      onEnd: (seg) => { if (seg?.storyId) this.#emit('storydone', { storyId: seg.storyId }); this.#advance(); },
    });
  }

  #emit(name, detail) { this.dispatchEvent(new CustomEvent(name, { detail })); }
  get segments() { return this.rundown?.segments || []; }
  get segment() { return this.segments[this.index] || null; }
  get totalSeconds() { return this.segments.reduce((s, x) => s + x.seconds, 0); }
  get elapsedSeconds() { return this.segments.slice(0, this.index).reduce((s, x) => s + x.seconds, 0) + this.fraction * (this.segment?.seconds || 0); }

  load(rundown) {
    this.voice.stop();
    Object.assign(this, { rundown, index: 0, playing: false, started: false, ended: false, waiting: false, fraction: 0 });
    this.#emit('segment');
    this.#emit('state');
  }

  play() {
    if (!this.segment) return;
    if (this.ended) Object.assign(this, { index: 0, ended: false, started: false, fraction: 0 }), this.#emit('segment');
    this.playing = true;
    if (this.started) this.voice.resume(); else this.#start();
    this.#emit('state');
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    this.voice.pause();
    this.#emit('state');
  }

  toggle() { if (this.playing) this.pause(); else this.play(); }

  /** Stop and go back to the start (the mini player's close button). */
  stop() {
    this.voice.stop();
    Object.assign(this, { index: 0, playing: false, started: false, ended: false, waiting: false, fraction: 0 });
    this.#emit('segment');
    this.#emit('state');
  }

  setRate(rate) { this.voice.setRate(rate); this.#emit('state'); }
  get rate() { return this.voice.rate; }

  seek(i, { play = this.playing } = {}) {
    if (!this.segments.length) return;
    this.voice.stop();
    Object.assign(this, { index: Math.max(0, Math.min(this.segments.length - 1, i)), fraction: 0, started: false, ended: false, waiting: false, playing: play });
    this.#emit('segment');
    if (play) this.#start();
    this.#emit('state');
  }

  /** Jump to a story's chapter. Returns false if that story is not in this episode. */
  seekStory(storyId, opts) {
    const i = this.segments.findIndex((s) => s.storyId === storyId);
    if (i < 0) return false;
    this.seek(i, opts);
    return true;
  }

  next() { if (this.index < this.segments.length - 1) this.seek(this.index + 1); }
  prev() { this.seek(this.fraction > 0.15 || this.index === 0 ? this.index : this.index - 1); }

  #start() {
    this.started = true;
    this.voice.start(this.segment);
    const upcoming = this.segments[this.index + 1];
    if (upcoming?.audioUrl) fetch(upcoming.audioUrl).catch(() => {}); // warm the next segment so there is no gap
  }

  #advance() {
    if (this.index < this.segments.length - 1) {
      this.index++;
      this.fraction = 0;
      this.#emit('segment');
      this.#start();
    } else {
      Object.assign(this, { playing: false, started: false, ended: true, fraction: 1 });
      this.#emit('state'); // the episode ends here; nothing else starts playing
    }
  }
}
