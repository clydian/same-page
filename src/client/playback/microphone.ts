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
export async function requestMicrophone() {
  try {
    return await navigator.mediaDevices.getUserMedia(microphoneConstraints);
  } catch (reason) {
    throw new MicrophoneFailure(await microphoneError(reason));
  }
}
