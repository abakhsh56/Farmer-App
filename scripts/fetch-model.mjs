/**
 * The leaf classifier's weights.
 *
 * The app runs a PlantVillage MobileNetV2 on the phone. The file lives in
 * `public/models/` so it is served with the app, and this script is how to get it
 * back — after a clone that dropped large files, or to check that the copy in the
 * tree is the one we measured.
 *
 *   node scripts/fetch-model.mjs           # download when missing
 *   node scripts/fetch-model.mjs --verify  # print the hash and compare
 *
 * Source: onnx-community/mobilenet_v2_1.0_224-plant-disease-identification-ONNX,
 * an ONNX conversion of linkanjarad/mobilenet_v2_1.0_224-plant-disease-
 * identification (fine-tuned on PlantVillage, 95.41% on its own evaluation set).
 * Apache-2.0. 38 classes, 224×224 input, 9.2 MB.
 *
 * No key and no account: the file is public. It is not fetched at runtime — a
 * farmer on 2G downloads it once, with the app, not on the first scan.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, 'public', 'models', 'plantvillage-mobilenetv2.onnx');
const url =
  'https://huggingface.co/onnx-community/mobilenet_v2_1.0_224-plant-disease-identification-ONNX/resolve/main/onnx/model.onnx';

/* The copy this repository measured. A different hash is a different model, and
   every accuracy number in docs/DIAGNOSIS-MODEL.md would stop applying. */
const sha256Expected =
  process.env.LEAF_MODEL_SHA256 ??
  'c209f96f0a87a265b0ff6765c2e84d48038a7d8b8692d7629445b4513c344eb7';

async function hash(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

if (process.argv.includes('--verify')) {
  if (!existsSync(target)) {
    console.error(`missing: ${target}`);
    process.exit(1);
  }
  const digest = await hash(target);
  console.log(digest);
  if (sha256Expected && digest !== sha256Expected) {
    console.error('the model in the tree is not the one this build expects');
    process.exit(1);
  }
  process.exit(0);
}

if (existsSync(target)) {
  console.log(`already present: ${target}`);
  console.log(await hash(target));
  process.exit(0);
}

mkdirSync(dirname(target), { recursive: true });
console.log(`downloading ${url}`);
const response = await fetch(url);
if (!response.ok) {
  console.error(`download failed (${response.status})`);
  process.exit(1);
}
const bytes = Buffer.from(await response.arrayBuffer());
if (bytes.subarray(0, 2).toString() !== 'PK') {
  // ONNX files are protobuf inside a zip container; anything else is an HTML
  // error page saved with the wrong name.
  console.error('the download is not an ONNX file');
  process.exit(1);
}
writeFileSync(target, bytes);
console.log(`wrote ${target} (${bytes.length} bytes)`);
console.log(await hash(target));
