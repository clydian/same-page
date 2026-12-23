export type MicrophoneError = 'microphoneUnavailable' | 'microphoneDenied' | 'microphoneBlocked' | 'microphoneUnreadable' | 'microphoneUnsupported' | 'audioFailure';

export class MicrophoneFailure extends Error {
  constructor(readonly reason: MicrophoneError) {
    super(reason);
  }
}

export function checkMicrophoneSupport() {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || typeof AudioContext === 'undefined' ||
    typeof AudioWorkletNode === 'undefined') {
    throw new MicrophoneFailure('microphoneUnsupported');
  }
  const page = document as Document & {
    permissionsPolicy?: { allowsFeature(feature: string): boolean };
    featurePolicy?: { allowsFeature(feature: string): boolean };
  };
  if ((page.permissionsPolicy ?? page.featurePolicy)?.allowsFeature('microphone') === false) {
    throw new MicrophoneFailure('microphoneBlocked');
  }
}

const microphoneConstraints: MediaStreamConstraints = {
  audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  video: false,
};

async function microphoneError(reason: unknown): Promise<MicrophoneError> {
  switch (reason instanceof DOMException ? reason.name : '') {
    case 'NotFoundError': return 'microphoneUnavailable';
    case 'NotSupportedError': return 'microphoneUnsupported';
    case 'AbortError':
    case 'NotReadableError': return 'microphoneUnreadable';
    case 'SecurityError': return 'microphoneBlocked';
    case 'NotAllowedError': {
      // Browsers can use this error for a dismissed prompt, site permissions,
      // browser policy or OS privacy settings. Query only after the request.
      try {
        const status = await navigator.permissions?.query({ name: 'microphone' as PermissionName });
        if (status?.state === 'denied') return 'microphoneBlocked';
      } catch { /* Some browsers don't expose a microphone permission status. */ }
      return 'microphoneDenied';
    }
    default: return 'audioFailure';
  }
}

// Keep the request in the initiating gesture. Errors from Web Audio and
// workers can have the same names, so only classify failures here.
async function openMicrophone() {
  try {
    return await navigator.mediaDevices.getUserMedia(microphoneConstraints);
  } catch (reason) {
    throw new MicrophoneFailure(await microphoneError(reason));
  }
}

// getUserMedia cannot be cancelled. A late grant belongs to the request
// that started it, even if another session is already listening.
export function requestMicrophone(onEnded?: () => void) {
  const lifetime = new AbortController();
  let current: MediaStream | undefined;
  function stop() {
    lifetime.abort();
    current?.getTracks().forEach(track => track.stop());
    current = undefined;
  }
  const stream = openMicrophone().then(opened => {
    current = opened;
    // Output and worklets may still be starting when the device disconnects.
    if (onEnded && !lifetime.signal.aborted) {
      for (const track of opened.getAudioTracks()) {
        if (track.readyState === 'ended') { onEnded(); break; }
        track.addEventListener('ended', onEnded, { once: true, signal: lifetime.signal });
      }
    }
    if (lifetime.signal.aborted) {
      stop();
      throw new DOMException('Microphone request cancelled', 'AbortError');
    }
    return opened;
  });
  return { stream, stop };
}

// Calibration and dictation both await worklet startup and then record until
// completion. An unplug during either phase must cancel that same operation.
export function requestRecordingMicrophone(parent: AbortSignal) {
  parent.throwIfAborted();
  const interrupted = new AbortController();
  const signal = AbortSignal.any([parent, interrupted.signal]);
  const microphone = requestMicrophone(() => interrupted.abort(new MicrophoneFailure('microphoneUnreadable')));
  return { ...microphone, signal };
}
