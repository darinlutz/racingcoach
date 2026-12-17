/* global AudioWorkletProcessor, sampleRate, registerProcessor */

class CoachPcm extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const { targetRate, chunk } = options.processorOptions;
    this.ratio = sampleRate / targetRate;
    this.pos = 0; this.sum = 0; this.count = 0;
    this.size = chunk; this.buf = new Int16Array(chunk); this.len = 0;
    this.port.onmessage = (e) => { if (e.data === 'flush') { this.done = true; this.post(true); } };
  }
  post(last) {
    const out = this.buf.slice(0, this.len);
    this.port.postMessage({ pcm: out.buffer, last }, [out.buffer]);
    this.len = 0;
  }
  process(inputs) {
    if (this.done) return false;
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.sum += ch[i]; this.count++; this.pos += 1;
      if (this.pos >= this.ratio) {
        this.pos -= this.ratio;
        const s = Math.max(-1, Math.min(1, this.sum / this.count));
        this.sum = 0; this.count = 0;
        this.buf[this.len++] = s < 0 ? s * 0x8000 : s * 0x7fff;
        if (this.len === this.size) this.post(false);
      }
    }
    return true;
  }
}
registerProcessor('coach-pcm', CoachPcm);
