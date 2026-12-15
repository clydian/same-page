import { Environment } from '@coderline/alphatab/Environment';
import { ByteBuffer } from '@coderline/alphatab/io/ByteBuffer';
import { Logger } from '@coderline/alphatab/Logger';
import type { Settings } from '@coderline/alphatab/Settings';
import { AlphaSynthWebAudioOutputBase } from '@coderline/alphatab/platform/javascript/AlphaSynthWebAudioOutputBase';
import { BrowserUiFacade } from '@coderline/alphatab/platform/javascript/BrowserUiFacade';
import type {
    IAlphaSynthWorkerMessage,
    IAlphaTabWorker
} from '@coderline/alphatab/platform/worker/AlphaTabWorkerProtocol';
import { SynthConstants } from '@coderline/alphatab/synth/SynthConstants';
import { CircularSampleBuffer } from '@coderline/alphatab/synth/ds/CircularSampleBuffer';
import { Hydra } from '@coderline/alphatab/synth/soundfont/Hydra';
import { TinySoundFont } from '@coderline/alphatab/synth/synthesis/TinySoundFont';

/**
 * @target web
 * @internal
 */
type AudioWorkletProcessorMessagePort<T> = Omit<IAlphaTabWorker<T>, 'terminate'> & Pick<MessagePort, 'start'>;

/**
 * @target web
 * @internal
 */
interface AudioWorkletProcessor<T> {
    readonly port: AudioWorkletProcessorMessagePort<T>;
    process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean;
}

/**
 * @target web
 * @internal
 */
declare let AudioWorkletProcessor: {
    new <T = IAlphaSynthWorkerMessage>(options?: AudioWorkletNodeOptions): AudioWorkletProcessor<T>;
};

/**
 * @target web
 * @internal
 */
interface AudioWorkletNode<T> extends AudioNode {
    readonly port: AudioWorkletProcessorMessagePort<T> & MessagePort;
}

// Bug 646: Safari 14.1 is buggy regarding audio worklets
// globalThis cannot be used to access registerProcessor or samplerate
// we need to really use them as globals
/**
 * @target web
 * @internal
 */
declare let registerProcessor: any;
/**
 * @target web
 * @internal
 */
declare let sampleRate: number;

/** @target web @internal */
declare let currentFrame: number;

type LivePianoMessage = { type: 'on' | 'off'; key: number } | { type: 'silence' } | { type: 'program'; program: number };
const livePianoProcessor = 'alphatab-live-piano';

/**
 * This class implements a HTML5 Web Audio API based audio output device
 * for alphaSynth using the modern Audio Worklets.
 * @target web
 * @internal
 */
export class AlphaSynthWebWorklet {
    private static _isRegistered = false;
    public static init() {
        if (AlphaSynthWebWorklet._isRegistered) {
            return;
        }
        AlphaSynthWebWorklet._isRegistered = true;
        registerProcessor(
            'alphatab',
            class AlphaSynthWebWorkletProcessor extends AudioWorkletProcessor {
                public static readonly BufferSize: number = 4096;

                private _outputBuffer: Float32Array = new Float32Array(0);
                private _circularBuffer!: CircularSampleBuffer;
                private _bufferCount: number = 0;
                private _requestedBufferCount: number = 0;
                private _isStopped = false;

                constructor(options: AudioWorkletNodeOptions) {
                    super(options);

                    Logger.debug('WebAudio', 'creating processor');

                    this._bufferCount = Math.floor(
                        (options.processorOptions.bufferTimeInMilliseconds * sampleRate) /
                            1000 /
                            AlphaSynthWebWorkletProcessor.BufferSize
                    );
                    this._circularBuffer = new CircularSampleBuffer(
                        AlphaSynthWebWorkletProcessor.BufferSize * this._bufferCount
                    );

                    this.port.addEventListener('message', e => this._handleMessage(e));
                    this.port.start();
                }

                private _handleMessage(e: MessageEvent<IAlphaSynthWorkerMessage>) {
                    const data = e.data;
                    const cmd = data.cmd;
                    switch (cmd) {
                        case 'alphaSynth.output.addSamples':
                            const f: Float32Array = data.samples;
                            this._circularBuffer.write(f, 0, f.length);
                            this._requestedBufferCount--;
                            break;
                        case 'alphaSynth.output.resetSamples':
                            this._circularBuffer.clear();
                            break;
                        case 'alphaSynth.output.stop':
                            this._isStopped = true;
                            break;
                    }
                }

                public override process(
                    _inputs: Float32Array[][],
                    outputs: Float32Array[][],
                    _parameters: Record<string, Float32Array>
                ): boolean {
                    if (outputs.length !== 1 && outputs[0].length !== 2) {
                        return false;
                    }

                    const left: Float32Array = outputs[0][0];
                    const right: Float32Array = outputs[0][1];

                    if (!left || !right) {
                        return true;
                    }

                    const samples: number = left.length + right.length;
                    let buffer = this._outputBuffer;
                    if (buffer.length !== samples) {
                        buffer = new Float32Array(samples);
                        this._outputBuffer = buffer;
                    }
                    const samplesFromBuffer = this._circularBuffer.read(
                        buffer,
                        0,
                        Math.min(buffer.length, this._circularBuffer.count)
                    );
                    let s: number = 0;
                    const min = Math.min(left.length, samplesFromBuffer);
                    for (let i: number = 0; i < min; i++) {
                        left[i] = buffer[s++];
                        right[i] = buffer[s++];
                    }

                    if (samplesFromBuffer < left.length) {
                        for (let i = samplesFromBuffer; i < left.length; i++) {
                            left[i] = 0;
                            right[i] = 0;
                        }
                    }

                    this.port.postMessage({
                        cmd: 'alphaSynth.output.samplesPlayed',
                        samples: samplesFromBuffer / SynthConstants.AudioChannels
                    });
                    this._requestBuffers();

                    return this._circularBuffer.count > 0 || !this._isStopped;
                }

                private _requestBuffers(): void {
                    // if we fall under the half of buffers
                    // we request one half
                    const halfBufferCount = (this._bufferCount / 2) | 0;
                    const halfSamples: number = halfBufferCount * AlphaSynthWebWorkletProcessor.BufferSize;
                    // Issue #631: it can happen that requestBuffers is called multiple times
                    // before we already get samples via addSamples, therefore we need to
                    // remember how many buffers have been requested, and consider them as available.
                    const bufferedSamples =
                        this._circularBuffer.count +
                        this._requestedBufferCount * AlphaSynthWebWorkletProcessor.BufferSize;
                    if (bufferedSamples < halfSamples) {
                        for (let i: number = 0; i < halfBufferCount; i++) {
                            this.port.postMessage({
                                cmd: 'alphaSynth.output.sampleRequest'
                            });
                        }
                        this._requestedBufferCount += halfBufferCount;
                    }
                }
            }
        );
        registerProcessor(
            livePianoProcessor,
            class extends AudioWorkletProcessor<LivePianoMessage> {
                private readonly _synth = new TinySoundFont(sampleRate);
                private readonly _earliestRelease = new Map<number, number>();
                private readonly _pendingReleases = new Set<number>();
                private readonly _samples = new Float32Array(SynthConstants.MicroBufferSize * SynthConstants.AudioChannels);

                constructor(options: AudioWorkletNodeOptions) {
                    super(options);
                    const soundFont = new Hydra();
                    soundFont.load(ByteBuffer.fromBuffer(options.processorOptions.soundFont));
                    const programs = new Set<number>([0, ...options.processorOptions.programs]);
                    this._synth.loadPresets(soundFont, programs, new Set(), false);
                    for (const program of programs) {
                        if (!this._synth.channelSetPresetNumber(0, program)) {
                            throw new Error(`SoundFont has no General MIDI program ${program}`);
                        }
                    }
                    this._synth.channelSetPresetNumber(0, 0);
                    this._synth.masterVolume = 0.65;
                    this.port.addEventListener('message', (event: MessageEvent<LivePianoMessage>) => {
                        const message = event.data;
                        switch (message.type) {
                            case 'on':
                                this._pendingReleases.delete(message.key);
                                if (this._earliestRelease.has(message.key)) this._synth.channelNoteOff(0, message.key);
                                this._synth.channelNoteOn(0, message.key, 0.76);
                                // A tap delivered in one batch still renders an audible attack before damping.
                                this._earliestRelease.set(message.key, currentFrame + sampleRate * 0.018);
                                break;
                            case 'off':
                                this._pendingReleases.add(message.key);
                                break;
                            case 'silence':
                                this._pendingReleases.clear();
                                this._earliestRelease.clear();
                                this._synth.noteOffAll(true);
                                break;
                            case 'program':
                                if (programs.has(message.program)) this._synth.channelSetPresetNumber(0, message.program);
                                break;
                        }
                    });
                    this.port.start();
                }

                public override process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
                    const [left, right] = outputs[0] ?? [];
                    if (!left || !right) return true;
                    const block = SynthConstants.MicroBufferSize;
                    for (let offset = 0; offset < left.length; offset += block) {
                        for (const key of this._pendingReleases) {
                            if ((this._earliestRelease.get(key) ?? 0) > currentFrame + offset) continue;
                            this._synth.channelNoteOff(0, key);
                            this._pendingReleases.delete(key);
                            this._earliestRelease.delete(key);
                        }
                        if (this._synth.activeVoiceCount === 0) break;
                        const frames = Math.min(block, left.length - offset);
                        this._samples.fill(0);
                        this._synth.synthesize(this._samples, 0, frames);
                        for (let i = 0; i < frames; i++) {
                            left[offset + i] = this._samples[2 * i];
                            right[offset + i] = this._samples[2 * i + 1];
                        }
                    }
                    return true;
                }
            }
        );
    }

    public static async createLivePiano(context: AudioContext, settings: Settings, soundFont: Uint8Array,
        signal: AbortSignal, onError: () => void, programs: readonly number[]) {
        await BrowserUiFacade.createAlphaSynthAudioWorklet(context, settings);
        signal.throwIfAborted();
        const node = new AudioWorkletNode(context, livePianoProcessor, {
            numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { soundFont, programs }
        });
        const post = (message: LivePianoMessage) => node.port.postMessage(message);
        node.addEventListener('processorerror', onError, { signal });
        node.connect(context.destination);
        return {
            noteOn: (key: number) => post({ type: 'on', key }),
            noteOff: (key: number) => post({ type: 'off', key }),
            silence: () => post({ type: 'silence' }),
            setProgram: (program: number) => post({ type: 'program', program }),
            close: () => { node.disconnect(); node.port.close(); }
        };
    }
}

/**
 * This class implements a HTML5 Web Audio API based audio output device
 * for alphaSynth. It can be controlled via a JS API.
 * @target web
 * @internal
 */
export class AlphaSynthAudioWorkletOutput extends AlphaSynthWebAudioOutputBase {
    private _worklet: AudioWorkletNode<IAlphaSynthWorkerMessage> | null = null;
    private _bufferTimeInMilliseconds: number = 0;
    private readonly _settings: Settings;
    private _boundHandleMessage: (e: MessageEvent<IAlphaSynthWorkerMessage>) => void;

    private _pendingEvents?: IAlphaSynthWorkerMessage[];
    private _directSamples = false;
    public connectSamplePort?: (playbackId: number, port: MessagePort) => void;

    public constructor(settings: Settings) {
        super();
        this._settings = settings;
        this._boundHandleMessage = e => this._handleMessage(e);
    }

    public override open(bufferTimeInMilliseconds: number) {
        super.open(bufferTimeInMilliseconds);
        this._bufferTimeInMilliseconds = bufferTimeInMilliseconds;
        this.onReady();
    }

    public override play(playbackId?: number): void {
        super.play();
        const ctx = this.context!;
        const source = this.source!;
        // Start the silent clock synchronously so pause() can always stop it,
        // including while the worklet module is still being initialized.
        source.start(0);

        // clear any pending events buffered from previous playback rounds
        // we just want the events which come in after the play call until the worklet is created
        if (this._pendingEvents) {
            this._pendingEvents = undefined;
        }

        // create a script processor node which will replace the silence with the generated audio
        BrowserUiFacade.createAlphaSynthAudioWorklet(ctx, this._settings).then(
            () => {
                // Pause/destroy or a newer play may have replaced this source.
                // A late initialization must not connect or consume its events.
                if (this.context !== ctx || this.source !== source) {
                    return;
                }
                this._worklet = new AudioWorkletNode(ctx!, 'alphatab', {
                    numberOfOutputs: 1,
                    outputChannelCount: [2],
                    processorOptions: {
                        bufferTimeInMilliseconds: this._bufferTimeInMilliseconds
                    }
                }) as AudioWorkletNode<IAlphaSynthWorkerMessage>;

                const pending = this._pendingEvents;
                if (pending) {
                    for (const e of pending) {
                        this._worklet.port.postMessage(e);
                    }
                    this._pendingEvents = undefined;
                }

                this._directSamples = false;
                if (playbackId !== undefined && this.connectSamplePort) {
                    try {
                        // Transfer the node's existing port. The processor keeps
                        // its other endpoint and can refill without page tasks.
                        this.connectSamplePort(playbackId, this._worklet.port);
                        this._directSamples = true;
                    } catch (reason) {
                        Logger.warning('WebAudio', `Direct sample port unavailable: ${reason}`);
                    }
                }
                if (!this._directSamples) {
                    this._worklet.port.addEventListener('message', this._boundHandleMessage);
                    this._worklet.port.start();
                }
                source.connect(this._worklet);
                this._worklet.connect(ctx!.destination);
            },
            (reason: any) => {
                Logger.error('WebAudio', `Audio Worklet creation failed: reason=${reason}`);
            }
        );
    }

    private _handleMessage(e: MessageEvent<IAlphaSynthWorkerMessage>) {
        const data = e.data;
        const cmd = data.cmd;
        switch (cmd) {
            case 'alphaSynth.output.samplesPlayed':
                this.onSamplesPlayed(data.samples);
                break;
            case 'alphaSynth.output.sampleRequest':
                this.onSampleRequest();
                break;
        }
    }

    public override pause(): void {
        super.pause();
        if (this._worklet) {
            if (!this._directSamples) {
                this._worklet.port.postMessage({ cmd: 'alphaSynth.output.stop' });
                this._worklet.port.removeEventListener('message', this._boundHandleMessage);
            }
            this._worklet.disconnect();
        }
        this._worklet = null;
        this._directSamples = false;
        this._pendingEvents = undefined;
    }

    private _postWorkerMessage(message: IAlphaSynthWorkerMessage) {
        const worklet = this._worklet;
        if (worklet && !this._directSamples) {
            worklet.port.postMessage(message);
        } else if (!worklet) {
            this._pendingEvents ??= [];
            this._pendingEvents.push(message);
        }
    }

    public addSamples(f: Float32Array): void {
        this._postWorkerMessage({
            cmd: 'alphaSynth.output.addSamples',
            samples: Environment.prepareForPostMessage(f)
        });
    }

    public resetSamples(): void {
        this._postWorkerMessage({
            cmd: 'alphaSynth.output.resetSamples'
        });
    }
}
