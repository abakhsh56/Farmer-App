/**
 * Measures the leaf classifier on a labelled folder of real photos.
 *
 *   node eval.mjs --model ../public/models/plantvillage-mobilenetv2.onnx \
 *                 --root ../tmp/plantdoc
 *
 * The folder layout is `<root>/<label>/<image>`, and the label directories are
 * mapped to app class names below. Every number it prints is a count of photos,
 * not a claim about the field: the point is to be able to run this on a large
 * set of labelled field photos and get the truth, instead of quoting a model
 * card's studio-leaf accuracy.
 *
 * It reports three things the app's gate cares about:
 *
 *  · top-1 accuracy over every photo — how often the model is right;
 *  · abstention — how often it declines (best probability under 0.4, the same
 *    floor the gateway uses), because a refusal costs a farmer one scan and a
 *    wrong answer costs a spray;
 *  · the wrong-but-confident count — right or wrong, these are the answers that
 *    reach the gate with enough confidence to matter.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ort from 'onnxruntime-node';
import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));

/** Folder name in the test set → the app class name it should produce. */
const EXPECTED = {
  'Corn rust leaf': 'Corn___Common_rust',
  'Corn leaf blight': 'Corn___Northern_Leaf_Blight',
  'Corn Gray leaf spot': 'Corn___Cercospora_leaf_spot',
  'Corn healthy': 'Corn___healthy',
  'Potato leaf early blight': 'Potato___Early_blight',
  'Potato leaf late blight': 'Potato___Late_blight',
  'Tomato Early blight leaf': 'Tomato___Early_blight',
  'Tomato leaf late blight': 'Tomato___Late_blight',
  'Tomato Septoria leaf spot': 'Tomato___Septoria_leaf_spot',
  'Tomato leaf bacterial spot': 'Tomato___Bacterial_spot',
  'Tomato leaf mosaic virus': 'Tomato___Tomato_mosaic_virus',
  'Tomato leaf yellow virus': 'Tomato___Yellow_Leaf_Curl_Virus',
  'Tomato mold leaf': 'Tomato___Leaf_Mold',
};

const SIZE = 224;
const ABSTAIN_BELOW = 0.4;
const CROP_PREFIX = { Corn: 'Corn___', Potato: 'Potato___', Tomato: 'Tomato___' };

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};

const modelPath = argOf('--model', join(here, '..', 'public', 'models', 'plantvillage-mobilenetv2.onnx'));
const root = argOf('--root', join(here, '..', 'tmp', 'plantdoc'));

async function input(blob) {
  const { data } = await sharp(blob)
    .resize(SIZE, SIZE, { fit: 'cover', position: 'centre' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pixels = SIZE * SIZE;
  const tensor = new Float32Array(3 * pixels);
  for (let i = 0; i < pixels; i += 1) {
    tensor[i] = data[i * 3] / 255 / 0.5 - 1;
    tensor[pixels + i] = data[i * 3 + 1] / 255 / 0.5 - 1;
    tensor[2 * pixels + i] = data[i * 3 + 2] / 255 / 0.5 - 1;
  }
  return new ort.Tensor('float32', tensor, [1, 3, SIZE, SIZE]);
}

function softmax(logits) {
  let max = -Infinity;
  for (const value of logits) if (value > max) max = value;
  const exps = Array.from(logits, (value) => Math.exp(value - max));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map((value) => value / sum);
}

const classes = JSON.parse(
  readFileSync(join(here, 'labels.json'), 'utf8'),
).classes;

const session = await ort.InferenceSession.create(modelPath);
const rows = [];
let skipped = 0;

for (const folder of readdirSync(root)) {
  const expected = EXPECTED[folder];
  if (!expected) continue;
  const dir = join(root, folder);
  if (!statSync(dir).isDirectory()) continue;
  const cropPrefix = CROP_PREFIX[expected.split('___')[0]];

  for (const file of readdirSync(dir)) {
    if (!/\.(jpe?g|png)$/i.test(file)) continue;
    let output;
    try {
      output = await session.run({
        [session.inputNames[0]]: await input(readFileSync(join(dir, file))),
      });
    } catch {
      /* A scraped file that is not really an image. Skip it and say how many,
         so a number in the report is never inflated by counting a failure. */
      skipped += 1;
      continue;
    }
    const probabilities = softmax(output[session.outputNames[0]].data);
    const ranked = probabilities
      .map((p, index) => ({ className: classes[index], p }))
      .filter((row) => row.className.startsWith(cropPrefix))
      .sort((a, b) => b.p - a.p);
    const best = ranked[0];
    rows.push({
      folder,
      file,
      expected,
      got: best.className,
      p: best.p,
      correct: best.className === expected,
      abstained: best.p < ABSTAIN_BELOW,
    });
  }
}

const byFolder = new Map();
for (const row of rows) {
  const bucket = byFolder.get(row.folder) ?? [];
  bucket.push(row);
  byFolder.set(row.folder, bucket);
}

console.log(`model: ${modelPath}`);
console.log(`photos: ${rows.length}${skipped ? ` (${skipped} undecodable, skipped)` : ''}\n`);
console.log('folder'.padEnd(28), 'n'.padStart(3), 'top-1'.padStart(7), 'abstain'.padStart(8), 'mean p'.padStart(7));

for (const [folder, bucket] of [...byFolder].sort()) {
  const correct = bucket.filter((row) => row.correct).length;
  const abstained = bucket.filter((row) => row.abstained).length;
  const mean = bucket.reduce((sum, row) => sum + row.p, 0) / bucket.length;
  console.log(
    folder.padEnd(28),
    String(bucket.length).padStart(3),
    `${((correct / bucket.length) * 100).toFixed(0)}%`.padStart(7),
    `${((abstained / bucket.length) * 100).toFixed(0)}%`.padStart(8),
    `${(mean * 100).toFixed(1)}%`.padStart(7),
  );
}

const answered = rows.filter((row) => !row.abstained);
const answeredRight = answered.filter((row) => row.correct).length;
console.log(
  `\noverall top-1 ${((rows.filter((r) => r.correct).length / rows.length) * 100).toFixed(1)}%` +
    `  ·  answered ${answered.length}/${rows.length}` +
    `  ·  of those right ${answered.length ? ((answeredRight / answered.length) * 100).toFixed(1) : '0'}%` +
    `  ·  wrong but confident ${answered.length - answeredRight}`,
);

const misses = rows.filter((row) => !row.correct && !row.abstained);
if (misses.length > 0) {
  console.log('\nwrong and above the 0.4 floor:');
  for (const row of misses) {
    console.log(`  ${row.got.padEnd(30)} ${(row.p * 100).toFixed(1).padStart(5)}%  ${row.folder}/${row.file}`);
  }
}
