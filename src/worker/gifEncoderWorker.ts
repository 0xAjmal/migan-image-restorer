import { StreamingGifEncoder } from "../utils/gifEncoder";

export type GifWorkerRequest =
  | {
      type: "init";
      width: number;
      height: number;
      sampleFrames: ArrayBuffer[];
      loopCount?: number;
    }
  | {
      type: "frame";
      index: number;
      rgbaBuffer: ArrayBuffer;
      delayCs: number;
    }
  | {
      type: "finish";
    };

export type GifWorkerResponse =
  | { type: "ready" }
  | { type: "frameAck"; index: number }
  | { type: "done"; gifBuffer: ArrayBuffer }
  | { type: "error"; message: string };

let encoder: StreamingGifEncoder | null = null;

self.onmessage = (event: MessageEvent<GifWorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === "init") {
      const samples = msg.sampleFrames.map(buf => new Uint8Array(buf));
      encoder = new StreamingGifEncoder(msg.width, msg.height, samples, msg.loopCount ?? 0);
      const res: GifWorkerResponse = { type: "ready" };
      self.postMessage(res);
      return;
    }

    if (msg.type === "frame") {
      if (!encoder) {
        throw new Error("GIF encoder has not been initialized.");
      }
      encoder.addFrame(new Uint8Array(msg.rgbaBuffer), msg.delayCs);
      const res: GifWorkerResponse = { type: "frameAck", index: msg.index };
      self.postMessage(res);
      return;
    }

    if (msg.type === "finish") {
      if (!encoder) {
        throw new Error("GIF encoder has not been initialized.");
      }
      const bytes = encoder.finish();
      encoder = null;
      const gifBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const res: GifWorkerResponse = { type: "done", gifBuffer };
      (self as unknown as Worker).postMessage(res, [gifBuffer]);
    }
  } catch (err) {
    encoder = null;
    const res: GifWorkerResponse = {
      type: "error",
      message: err instanceof Error ? err.message : "GIF encoding failed."
    };
    self.postMessage(res);
  }
};
