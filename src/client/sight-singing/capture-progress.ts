// The worklet finishes by sample count. A delayed audio device or a busy UI
// can put performance.now() ahead of the audio clock without losing input.
export function watchCapture(initialDelayMs: number, onStall: () => void) {
  const grace = 5000;
  let lastInput = performance.now() + initialDelayMs;
  function check() {
    const remaining = lastInput + grace - performance.now();
    if (remaining > 0) timer = setTimeout(check, Math.ceil(remaining));
    else onStall();
  }
  let timer = setTimeout(check, initialDelayMs + grace);
  return {
    progress() { lastInput = performance.now(); },
    stop() { clearTimeout(timer); },
  };
}
