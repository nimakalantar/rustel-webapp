// Off-audio-thread renderer for live sample requests.
import type { StretchJob, StretchPcm } from "./samples.ts";
import { createStretchRenderer } from "./stretch.ts";

export type ToStretch =
  | { type: "init"; module: WebAssembly.Module }
  | ({ type: "stretch"; id: number } & StretchJob);

export interface StretchReply {
  id: number;
  body: StretchPcm | null;
}

const scope = globalThis;
const post = scope.postMessage.bind(scope) as (
  reply: StretchReply,
  transfer?: Transferable[],
) => void;
let render: ReturnType<typeof createStretchRenderer> | undefined;

scope.onmessage = (event: MessageEvent<ToStretch>) => {
  const message = event.data;
  if (message.type === "init") {
    render = createStretchRenderer(message.module);
    return;
  }
  const result = render?.(message);
  if (result) {
    // Transfer an owned buffer. The module keeps its output memory.
    const pcm = result.pcm.slice();
    post({ id: message.id, body: { ...result, pcm } }, [pcm.buffer]);
  } else {
    post({ id: message.id, body: null });
  }
};
