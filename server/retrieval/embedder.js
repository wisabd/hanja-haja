// Runs the embedding model locally with transformers.js (ONNX on the CPU, no API, no cost).
// Only tools/embed.js and the eval use this; the web server never loads the model: every
// vector it needs is computed ahead of time and stored in Postgres (README 9h explains why).
//
// By default the model is downloaded once from Hugging Face (Xenova/multilingual-e5-small,
// int8, ~118 MB) into node_modules/@huggingface/transformers/.cache. To use a copy you
// already have, set EMBED_MODEL_DIR to the folder that holds it (folder/<name>/onnx/model_quantized.onnx).
import { EMBED_MODEL } from "./texts.js";

let extractor = null;
export async function loadEmbedder(name = EMBED_MODEL) {
  if (extractor) return extractor;
  let transformers;
  try { transformers = await import("@huggingface/transformers"); }
  catch { throw new Error("The embedding model needs the dev dependencies: run `npm install` (without --omit=dev)."); }
  const { pipeline, env } = transformers;
  let id = `Xenova/${name}`;
  if (process.env.EMBED_MODEL_DIR) {
    env.localModelPath = process.env.EMBED_MODEL_DIR.replace(/\/?$/, "/");
    env.allowRemoteModels = false;
    id = name;
  }
  const pipe = await pipeline("feature-extraction", id, { dtype: "q8" });
  extractor = async (texts, batch = 32) => {
    const out = [];
    for (let i = 0; i < texts.length; i += batch) {
      const t = await pipe(texts.slice(i, i + batch), { pooling: "mean", normalize: true });
      out.push(...t.tolist());
    }
    return out;
  };
  return extractor;
}

// int8 storage: one scale per vector, 384 bytes instead of 1,536. The eval runs on the
// de-quantized vectors, so the reported numbers are what the app actually serves.
export function packVector(v) {
  const scale = Math.max(...v.map(Math.abs)) / 127 || 1;
  return { s: +scale.toPrecision(6), b: Buffer.from(Int8Array.from(v, (x) => Math.round(x / scale)).buffer).toString("base64") };
}
export function unpackVector({ s, b }) {
  const buf = Buffer.from(b, "base64");
  const i8 = new Int8Array(buf.buffer, buf.byteOffset, buf.length);
  const v = Array.from(i8, (x) => x * s);
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}
export const toSql = (v) => `[${v.map((x) => +x.toFixed(6)).join(",")}]`;
