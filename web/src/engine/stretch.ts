import type { StretchJob, StretchPcm } from "./samples.ts";

// The score worker removes WebAssembly from its global scope after startup.
const WasmInstance = WebAssembly.Instance;

interface StretchExports {
  memory: WebAssembly.Memory;
  stretch_input(count: number): number;
  stretch_sample(
    sr: number,
    channels: number,
    begin: number,
    end: number,
    ratio: number,
    rate: number,
  ): number;
  stretch_bundled(begin: number, end: number, ratio: number, rate: number): number;
  stretch_output(): number;
}

/** The returned PCM view stays valid until the next call to the renderer. */
export function createStretchRenderer(module: WebAssembly.Module) {
  const wasm = new WasmInstance(module).exports as unknown as StretchExports;
  return (job: StretchJob, rate = job.sr): StretchPcm | null => {
    const { begin, end, ratio } = job;
    let count: number;
    if (job.bundled) {
      count = wasm.stretch_bundled(begin, end, ratio, rate);
    } else {
      const pcm = job.pcm;
      if (!pcm) return null;
      const ptr = wasm.stretch_input(pcm.length);
      if (!ptr) return null;
      new Float32Array(wasm.memory.buffer, ptr, pcm.length).set(pcm);
      count = wasm.stretch_sample(job.sr, job.ch, begin, end, ratio, rate);
    }
    if (!count) return null;
    const pcm = new Float32Array(wasm.memory.buffer, wasm.stretch_output(), count);
    return { pcm, sr: rate, ch: job.bundled ? 1 : job.ch };
  };
}
