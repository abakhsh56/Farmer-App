/**
 * Measures the rice classifier on real field photos.
 *
 * The photos come from a public rice disease dataset (minhhungg/rice-disease-
 * dataset, Vietnamese rice fields, 21 classes) through the Hugging Face datasets
 * server, so no login is needed. They are downloaded once into `tmp/rice/`, then
 * the model is scored the same way the app uses it: its own thresholds decide
 * whether it answers at all.
 *
 *   node rice-eval.mjs              # download a sample, then score
 *   node rice-eval.mjs --no-fetch   # score what is already downloaded
 *
 * Caveat, and it matters: the rice model this scores was trained partly on
 * Paddy Doctor, and this dataset is a different collection, so the number is
 * closer to a real field test than the model card's own validation split — but
 * it is not a Punjab field test either. Read the result as "does it work at all
 * on field photos", not as "this is what farmers will see".
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';

/* The weights are not in the repository: 17 MB of rice model that is not
   shipped. Fetch it before scoring. */
const MODEL_URL =
  'https://huggingface.co/Raiyan465/kom-bish-rice-leaf/resolve/main/model.onnx';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ort from 'onnxruntime-node';
import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', 'tmp', 'rice');
const modelPath = join(here, 'rice.onnx');

/** Dataset label fragment → the app's rice class name. */
const TARGETS = [
  ['Bacterial leaf blight', 'Rice___Bacterial_leaf_blight'],
  ['leaf and neck blast', 'Rice___Blast'],
  ['Brown spot', 'Rice___Brown_spot'],
  ['Healthy', 'Rice___healthy'],
];

/** The model's own classes, and the app class each one means. */
const MODEL_CLASSES = ['bacterial_leaf_blight', 'blast', 'healthy', 'other'];
const AS_APP = {
  bacterial_leaf_blight: 'Rice___Bacterial_leaf_blight',
  blast: 'Rice___Blast',
  healthy: 'Rice___healthy',
};

const labels = JSON.parse(readFileSync(join(here, 'rice-labels.json'), 'utf8'));

if (!existsSync(modelPath)) {
  console.log('downloading the rice model…');
  const weights = await fetch(MODEL_URL);
  writeFileSync(modelPath, Buffer.from(await weights.arrayBuffer()));
}

if (!process.argv.includes('--no-fetch')) {
  for (const [fragment, className] of TARGETS) {
    const dir = join(root, className);
    mkdirSync(dir, { recursive: true });
    const existing = readdirSync(dir).filter((f) => f.endsWith('.jpg')).length;
    if (existing >= 12) continue;

    let saved = existing;
    for (let offset = 0; offset < 400 && saved < 12; offset += 100) {
      const response = await fetch(
        `https://datasets-server.huggingface.co/rows?dataset=minhhungg%2Frice-disease-dataset&config=default&split=test&offset=${offset}&length=100`,
      );
      if (!response.ok) break;
      const body = await response.json();
      for (const entry of body.rows ?? []) {
        if (saved >= 12) break;
        const label = String(entry.row.label ?? '');
        if (!label.includes(fragment)) continue;
        const file = join(dir, `r${saved}.jpg`);
        if (existsSync(file)) {
          saved += 1;
          continue;
        }
        const image = await fetch(entry.row.image.src);
        if (!image.ok) continue;
        writeFileSync(file, Buffer.from(await image.arrayBuffer()));
        saved += 1;
      }
    }
    console.log(`${className}: ${saved} photos`);
  }
}

const SIZE = 224;

/** Shortest side to 256, centre crop 224, ImageNet mean/std, bicubic. */
async function input(blob) {
  const { data } = await sharp(blob)
    .resize(256, 256, { fit: 'cover', position: 'centre', kernel: 'cubic' })
    .resize(SIZE, SIZE, { fit: 'cover', position: 'centre', kernel: 'cubic' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pixels = SIZE * SIZE;
  const mean = [0.485, 0.456, 0.406];
  const std = [0.229, 0.224, 0.225];
  const tensor = new Float32Array(3 * pixels);
  for (let i = 0; i < pixels; i += 1) {
    for (let c = 0; c < 3; c += 1) {
      tensor[c * pixels + i] = (data[i * 3 + c] / 255 - mean[c]) / std[c];
    }
  }
  return new ort.Tensor('float32', tensor, [1, 3, SIZE, SIZE]);
}

function softmaxWithTemperature(logits, temperature) {
  let max = -Infinity;
  for (const value of logits) if (value / temperature > max) max = value / temperature;
  const exps = Array.from(logits, (value) => Math.exp(value / temperature - max));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map((value) => value / sum);
}

const session = await ort.InferenceSession.create(modelPath);
const rows = [];

for (const [, className] of TARGETS) {
  const dir = join(root, className);
  if (!existsSync(dir)) continue;
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.jpg'))) {
    let output;
    try {
      output = await session.run({
        [session.inputNames[0]]: await input(readFileSync(join(dir, file))),
      });
    } catch {
      continue;
    }
    const probabilities = softmaxWithTemperature(
      output[session.outputNames[0]].data,
      labels.temperature,
    );
    const ranked = probabilities
      .map((p, index) => ({ name: MODEL_CLASSES[index], p }))
      .sort((a, b) => b.p - a.p);
    const best = ranked[0];

    /* The model's own rules: it answers only above its thresholds, and "other"
       is a referral, not a diagnosis. Reproducing them is the point — a model
       graded with different thresholds is a different model. */
    let answered = best.p >= labels.threshold && (ranked[1] ? best.p - ranked[1].p >= labels.margin : true);
    if (best.name === 'blast' && best.p < labels.blast_threshold) answered = false;
    if (best.name === 'bacterial_leaf_blight' && best.p < labels.blb_threshold) answered = false;
    if (best.name === 'other') answered = false;

    rows.push({
      expected: className,
      got: AS_APP[best.name] ?? 'other',
      p: best.p,
      answered,
      correct: answered && AS_APP[best.name] === className,
    });
  }
}

const byClass = new Map();
for (const row of rows) {
  const bucket = byClass.get(row.expected) ?? [];
  bucket.push(row);
  byClass.set(row.expected, bucket);
}

console.log(`\nphotos scored: ${rows.length}`);
console.log('class'.padEnd(30), 'n'.padStart(3), 'answered'.padStart(9), 'right'.padStart(7));

for (const [className, bucket] of [...byClass].sort()) {
  const answered = bucket.filter((row) => row.answered).length;
  const right = bucket.filter((row) => row.correct).length;
  console.log(
    className.padEnd(30),
    String(bucket.length).padStart(3),
    `${((answered / bucket.length) * 100).toFixed(0)}%`.padStart(9),
    `${((right / bucket.length) * 100).toFixed(0)}%`.padStart(7),
  );
}

const answered = rows.filter((row) => row.answered);
const right = answered.filter((row) => row.correct).length;
console.log(
  `\nanswered ${answered.length}/${rows.length}` +
    `  ·  right among answered ${answered.length ? ((right / answered.length) * 100).toFixed(1) : '0'}%` +
    `  ·  wrong but answered ${answered.length - right}`,
);
