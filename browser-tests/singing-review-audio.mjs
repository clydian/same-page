// Observe the actual Web Audio output without replacing the render or playback clock.
export function observeSingingReview() {
  const start = AudioBufferSourceNode.prototype.start;
  const connect = AudioBufferSourceNode.prototype.connect;
  const outputs = new WeakMap();
  window.reviewSources = [];
  AudioBufferSourceNode.prototype.connect = function (destination, ...args) {
    outputs.set(this, destination);
    return connect.call(this, destination, ...args);
  };
  AudioBufferSourceNode.prototype.start = function (when, offset, duration) {
    if (duration !== undefined && this.context instanceof AudioContext) {
      window.reviewSources.push({ node: this, gain: outputs.get(this), when, offset, duration });
    }
    return start.apply(this, arguments);
  };
  const render = OfflineAudioContext.prototype.startRendering;
  const create = OfflineAudioContext.prototype.createBuffer;
  const inputs = new WeakMap();
  OfflineAudioContext.prototype.createBuffer = function (...args) {
    const voice = create.apply(this, args);
    inputs.set(this, voice);
    return voice;
  };
  OfflineAudioContext.prototype.startRendering = async function () {
    const piano = await render.call(this);
    if (inputs.has(this)) window.reviewStems = { voice: inputs.get(this), piano };
    return piano;
  };
}
