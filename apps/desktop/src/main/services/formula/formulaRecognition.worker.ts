import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { parentPort, workerData } from 'node:worker_threads';
import { Tokenizer } from '@huggingface/tokenizers';
import { InferenceSession, Tensor } from 'onnxruntime-node';
import type { FormulaRecognitionResult } from '@easy-latex/shared-types';
import { FORMULA_IMAGE_SIZE } from '../../../formulaRecognition';

const revision = 'bea257edb2653f2ae413b084f2ac0e8299d08df0';
const modelUrl = `https://huggingface.co/breezedeus/pix2text-mfr/resolve/${revision}`;
const directory = path.join(String(workerData), `pix2text-mfr-${revision}`);
const files = {
  'encoder_model.onnx': [87496990, 'bd8d5c322792e9ec45793af5569e9748f82a3d728a9e00213dbfc56c1486f37d'],
  'decoder_model.onnx': [30114937, 'fd0f92d7a012f3dae41e1ac79421aea0ea888b5a66cb3f9a004e424f82f3daed'],
  'tokenizer.json': [39161, '3e2ab757277d22639bec28c9d7972e352d3d1dba223051fa674002dc5ab64df3'],
  'tokenizer_config.json': [1181, '7ffff31747c73b1a462b766abfc128e03f669e5b8452fe6e175b1430a078ac8d']
} as const;

interface Model {
  encoder: InferenceSession;
  decoder: InferenceSession;
  tokenizer: Tokenizer;
}

async function matchesHash(file: string, expected: string): Promise<boolean> {
  const hash = createHash('sha256');
  try {
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  return hash.digest('hex') === expected;
}

async function modelFile(name: keyof typeof files): Promise<string> {
  const [size, sha256] = files[name];
  const file = path.join(directory, name);
  if (await matchesHash(file, sha256)) return file;
  const temporary = `${file}.${randomUUID()}.download`;
  const response = await fetch(`${modelUrl}/${name}`, {signal: AbortSignal.timeout(180_000)});
  if (!response.ok || !response.body) throw new Error(`Model download failed (${response.status})`);

  let bytes = 0;
  const hash = createHash('sha256');
  const verify = new Transform({transform(chunk: Buffer, _encoding, done) {
    bytes += chunk.length;
    if (bytes > size) {done(new Error('Unexpected model size')); return;}
    hash.update(chunk);
    done(null, chunk);
  }});
  try {
    await pipeline(Readable.fromWeb(response.body as ReadableStream<Uint8Array>), verify, createWriteStream(temporary, {flags: 'wx'}));
    if (bytes !== size || hash.digest('hex') !== sha256) throw new Error('Model integrity check failed');
    await rename(temporary, file);
  } finally {
    await rm(temporary, {force: true});
  }
  return file;
}

async function loadModel(): Promise<Model> {
  await mkdir(directory, {recursive: true});
  const encoderFile = await modelFile('encoder_model.onnx');
  const decoderFile = await modelFile('decoder_model.onnx');
  const tokenizer = new Tokenizer(
    JSON.parse(await readFile(await modelFile('tokenizer.json'), 'utf8')) as object,
    JSON.parse(await readFile(await modelFile('tokenizer_config.json'), 'utf8')) as object
  );
  const options: InferenceSession.SessionOptions = {executionProviders: ['cpu'], intraOpNumThreads: 2};
  const encoder = await InferenceSession.create(encoderFile, options);
  try {
    const decoder = await InferenceSession.create(decoderFile, options);
    return {encoder, decoder, tokenizer};
  } catch (error) {
    await encoder.release();
    throw error;
  }
}

async function recognize(pixels: Uint8Array, {encoder, decoder, tokenizer}: Model): Promise<string> {
  const size = FORMULA_IMAGE_SIZE;
  const plane = size * size;
  const channels = new Float32Array(3 * plane);
  for (let index = 0; index < plane; index += 1) {
    channels[index] = pixels[index * 4]! / 127.5 - 1;
    channels[plane + index] = pixels[index * 4 + 1]! / 127.5 - 1;
    channels[2 * plane + index] = pixels[index * 4 + 2]! / 127.5 - 1;
  }

  const image = new Tensor('float32', channels, [1, 3, size, size]);
  const {last_hidden_state: hidden} = await encoder.run({pixel_values: image});
  if (!(hidden instanceof Tensor)) throw new Error('Missing encoded image');
  // Pix2Text uses token 2 for both decoder start and end of sequence.
  const tokens = [2];
  for (let step = 0; step < 256; step += 1) {
    const input = new Tensor('int64', BigInt64Array.from(tokens, BigInt), [1, tokens.length]);
    const {logits} = await decoder.run({input_ids: input, encoder_hidden_states: hidden});
    if (!(logits instanceof Tensor) || !(logits.data instanceof Float32Array)) throw new Error('Missing formula tokens');
    const vocabulary = logits.dims[2]!;
    const offset = logits.data.length - vocabulary;
    let best = 0;
    for (let token = 1; token < vocabulary; token += 1) {
      if (logits.data[offset + token]! > logits.data[offset + best]!) best = token;
    }
    if (best === 2) return tokenizer.decode(tokens.slice(1), {skip_special_tokens: true}).trim();
    tokens.push(best);
  }
  return '';
}

let model: Model | undefined;
async function recognizeImage(pixels: Uint8Array): Promise<FormulaRecognitionResult> {
  try {
    model ??= await loadModel();
    const latex = await recognize(pixels, model);
    return latex ? {latex} : {error: 'recognition'};
  } catch {
    return {error: model ? 'recognition' : 'model'};
  }
}

parentPort?.on('message', (pixels: Uint8Array) => {
  void recognizeImage(pixels).then(result => parentPort?.postMessage(result));
});
