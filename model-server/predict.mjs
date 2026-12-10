/**
 * Local check of the PlantVillage MobileNetV2 classifier.
 *
 * Reads a photo, prints the top five classes with their probabilities, so the
 * model can be measured against the app's own test photos before anything is
 * hosted.
 *
 *   node predict.mjs ../tmp/photos/rice_blb_001.jpg
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ort from 'onnxruntime-node';
import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));

/** The model's 38 outputs, in order, and the app's own class names. */
export const LABELS = [
  ['Apple Scab', 'Apple___Apple_scab'],
  ['Apple with Black Rot', 'Apple___Black_rot'],
  ['Cedar Apple Rust', 'Apple___Cedar_apple_rust'],
  ['Healthy Apple', 'Apple___healthy'],
  ['Healthy Blueberry Plant', 'Blueberry___healthy'],
  ['Cherry with Powdery Mildew', 'Cherry___Powdery_mildew'],
  ['Healthy Cherry Plant', 'Cherry___healthy'],
  ['Corn (Maize) with Cercospora and Gray Leaf Spot', 'Corn___Cercospora_leaf_spot'],
  ['Corn (Maize) with Common Rust', 'Corn___Common_rust'],
  ['Corn (Maize) with Northern Leaf Blight', 'Corn___Northern_Leaf_Blight'],
  ['Healthy Corn (Maize) Plant', 'Corn___healthy'],
  ['Grape with Black Rot', 'Grape___Black_rot'],
  ['Grape with Esca (Black Measles)', 'Grape___Esca'],
  ['Grape with Isariopsis Leaf Spot', 'Grape___Leaf_blight'],
  ['Healthy Grape Plant', 'Grape___healthy'],
  ['Orange with Citrus Greening', 'Orange___Citrus_greening'],
  ['Peach with Bacterial Spot', 'Peach___Bacterial_spot'],
  ['Healthy Peach Plant', 'Peach___healthy'],
  ['Bell Pepper with Bacterial Spot', 'Pepper___Bacterial_spot'],
  ['Healthy Bell Pepper Plant', 'Pepper___healthy'],
  ['Potato with Early Blight', 'Potato___Early_blight'],
  ['Potato with Late Blight', 'Potato___Late_blight'],
  ['Healthy Potato Plant', 'Potato___healthy'],
  ['Healthy Raspberry Plant', 'Raspberry___healthy'],
  ['Healthy Soybean Plant', 'Soybean___healthy'],
  ['Squash with Powdery Mildew', 'Squash___Powdery_mildew'],
  ['Strawberry with Leaf Scorch', 'Strawberry___Leaf_scorch'],
  ['Healthy Strawberry Plant', 'Strawberry___healthy'],
  ['Tomato with Bacterial Spot', 'Tomato___Bacterial_spot'],
  ['Tomato with Early Blight', 'Tomato___Early_blight'],
  ['Tomato with Late Blight', 'Tomato___Late_blight'],
  ['Tomato with Leaf Mold', 'Tomato___Leaf_Mold'],
  ['Tomato with Septoria Leaf Spot', 'Tomato___Septoria_leaf_spot'],
  ['Tomato with Spider Mites', 'Tomato___Spider_mites'],
  ['Tomato with Target Spot', 'Tomato___Target_Spot'],
  ['Tomato Yellow Leaf Curl Virus', 'Tomato___Yellow_Leaf_Curl_Virus'],
  ['Tomato Mosaic Virus', 'Tomato___Tomato_mosaic_virus'],
  ['Healthy Tomato Plant', 'Tomato___healthy'],
];

let session;

/** 224×224 NCHW float32, rescaled to 0–1 and normalised by 0.5/0.5. */
export async function toInput(bytes) {
  const { data } = await sharp(bytes)
    .resize(224, 224, { fit: 'cover', position: 'centre' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const pixels = 224 * 224;
  const tensor = new Float32Array(3 * pixels);
  for (let i = 0; i < pixels; i += 1) {
    tensor[i] = data[i * 3] / 255 / 0.5 - 1;
    tensor[pixels + i] = data[i * 3 + 1] / 255 / 0.5 - 1;
    tensor[2 * pixels + i] = data[i * 3 + 2] / 255 / 0.5 - 1;
  }
  return new ort.Tensor('float32', tensor, [1, 3, 224, 224]);
}

export async function classify(bytes) {
  session ??= await ort.InferenceSession.create(join(here, '..', 'public', 'models', 'plantvillage-mobilenetv2.onnx'));
  const feeds = { [session.inputNames[0]]: await toInput(bytes) };
  const out = await session.run(feeds);
  const logits = out[session.outputNames[0]].data;

  const max = Math.max(...logits);
  const exps = Array.from(logits, (value) => Math.exp(value - max));
  const sum = exps.reduce((a, b) => a + b, 0);

  return exps
    .map((value, index) => ({
      className: LABELS[index][1],
      label: LABELS[index][0],
      p: value / sum,
    }))
    .sort((a, b) => b.p - a.p);
}

import { pathToFileURL } from 'node:url';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const path of process.argv.slice(2)) {
    const started = Date.now();
    const ranked = await classify(readFileSync(path));
    const ms = Date.now() - started;
    console.log(`\n${path}  (${ms} ms)`);
    for (const row of ranked.slice(0, 5)) {
      console.log(`  ${(row.p * 100).toFixed(1).padStart(5)}%  ${row.className}`);
    }
  }
}
