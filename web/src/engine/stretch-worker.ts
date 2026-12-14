// Renders a whole-buffer time stretch in a Worker, away from the audio thread.
//
// The frame hands in decoded source PCM, or asks for the bundled `bd`. The
// worker loads the source into a private dsp.wasm instance, renders the region
// once, and returns the PCM for the ordinary sample installer.

interface DspExports {
  memory: WebAssembly.Memory;
  dsp_init(sampleRate: number, voiceCapacity: number): number;
  dsp_sample_begin(id: number, sampleRate: number, channels: number, totalSamples: number): number;
  dsp_sample_commit(id: number): number;
  dsp_sample_stretch(src: number, dst: number, begin: number, end: number, ratio: number): number;
  dsp_sample_clear(id: number): number;
  dsp_sample_frames(id: number): number;
  dsp_sample_channels(id: number): number;
  dsp_sample_rate(id: number): number;
  dsp_sample_pcm(id: number): number;
}

type ToStretch =
  | { type: "init"; module: WebAssembly.Module }
  | {
      type: "stretch";
      id: number;
      pcm?: Float32Array;
      ch: number;
      sr: number;
      begin: number;
      end: number;
      ratio: number;
      bundled?: boolean;
    };

type FromStretch =
  | { type: "ready" }
  | { type: "stretched"; id: number; ok: boolean; pcm?: Float32Array; ch: number; sr: number };

const scope = globalThis;
const post = scope.postMessage.bind(scope) as (message: unknown, transfer?: Transferable[]) => void;
const SOURCE = 1;
const DERIVED = 2;

let dspModule: WebAssembly.Module | undefined;
let dsp: DspExports | undefined;

function fail(id: number): FromStretch {
  return { type: "stretched", id, ok: false, ch: 1, sr: 0 };
}

function render(message: Extract<ToStretch, { type: "stretch" }>): FromStretch {
  if (dspModule === undefined) return fail(message.id);
  if (dsp === undefined) {
    dsp = new WebAssembly.Instance(dspModule, {}).exports as unknown as DspExports;
  }
  if (dsp.dsp_init(message.sr, 8) === 0) return fail(message.id);
  dsp.dsp_sample_clear(SOURCE);
  dsp.dsp_sample_clear(DERIVED);
  let source = 0;
  if (message.bundled !== true) {
    const pcm = message.pcm;
    if (pcm === undefined || message.ch < 1 || message.ch > 2 || pcm.length === 0) {
      return fail(message.id);
    }
    const ptr = dsp.dsp_sample_begin(SOURCE, message.sr, message.ch, pcm.length);
    if (ptr === 0) return fail(message.id);
    new Float32Array(dsp.memory.buffer, ptr, pcm.length).set(pcm);
    if (dsp.dsp_sample_commit(SOURCE) < 0) return fail(message.id);
    source = SOURCE;
  }
  const bytes = dsp.dsp_sample_stretch(source, DERIVED, message.begin, message.end, message.ratio);
  if (bytes <= 0) return fail(message.id);
  const frames = dsp.dsp_sample_frames(DERIVED);
  const ch = dsp.dsp_sample_channels(DERIVED);
  const sr = dsp.dsp_sample_rate(DERIVED);
  const ptr = dsp.dsp_sample_pcm(DERIVED);
  if (frames === 0 || ch === 0 || sr === 0 || ptr === 0) return fail(message.id);
  const pcm = new Float32Array(dsp.memory.buffer, ptr, frames * ch).slice();
  return { type: "stretched", id: message.id, ok: true, pcm, ch, sr };
}

scope.onmessage = (event: MessageEvent<ToStretch>) => {
  const message = event.data;
  if (message.type === "init") {
    dspModule = message.module;
    post({ type: "ready" } satisfies FromStretch);
    return;
  }
  const reply = render(message);
  post(reply, reply.type === "stretched" && reply.pcm !== undefined ? [reply.pcm.buffer] : []);
};
