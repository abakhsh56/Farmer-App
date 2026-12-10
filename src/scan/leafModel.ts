/**
 * The on-device leaf classifier.
 *
 * The gateway's vision model is a good describer and a poor class-name producer:
 * measured on this project's own photos it named a rice leaf "Cotton pink
 * bollworm" at 88% and a maize leaf "Rice bacterial blight". A model trained only
 * on leaf photographs, with a closed 38-class head, is far better at that one job
 * — and it needs no server, no vendor key and no network at all.
 *
 * So the app carries one. `public/models/plantvillage-mobilenetv2.onnx` is the
 * PlantVillage MobileNetV2 (95.4% on its own held-out set, 9.2 MB, Apache-2.0),
 * run here with onnxruntime-web in WebAssembly. Measured on this machine: ~20 ms
 * per photo after the first call, which pays for the session start.
 *
 * Nothing here runs unless a scan needs it: the runtime and the weights are both
 * dynamic imports, so a farmer who never scans a supported crop never downloads
 * either. The packaged app serves its assets from Capacitor's own local server
 * rather than a `file://` page, so the model resolves there too; if a build ever
 * is opened as a bare file, the fetch fails and the scan continues without a
 * reading, exactly as it did before the model existed.
 *
 * What this is NOT: a second opinion the app trusts on its own. The reading is
 * sent with the diagnosis request and the gateway decides — `decideDiagnosis`
 * still requires agreement, a clear margin and a published knowledge row before
 * any treatment is named. A phone that lies about a reading can therefore make a
 * diagnosis *less* confident, never invent a spray.
 *
 * Every failure is silent.
 */

/** Input the model was trained on, and the normalisation it expects. */
const SIZE = 224;
const MODEL_URL = `${import.meta.env.BASE_URL}models/plantvillage-mobilenetv2.onnx`;

type Ort = typeof import('onnxruntime-web/wasm');
type Session = Awaited<ReturnType<Ort['InferenceSession']['create']>>;

/**
 * The 38 outputs, in order, as the app's own class names.
 *
 * Copied from the model's `config.json` (`id2label`) and renamed to the
 * PlantVillage spelling the knowledge table uses. The order is the model's, so
 * do not sort this array: index 8 must stay `Corn___Common_rust`.
 */
export const LEAF_CLASSES = [
  'Apple___Apple_scab',
  'Apple___Black_rot',
  'Apple___Cedar_apple_rust',
  'Apple___healthy',
  'Blueberry___healthy',
  'Cherry___Powdery_mildew',
  'Cherry___healthy',
  'Corn___Cercospora_leaf_spot',
  'Corn___Common_rust',
  'Corn___Northern_Leaf_Blight',
  'Corn___healthy',
  'Grape___Black_rot',
  'Grape___Esca',
  'Grape___Leaf_blight',
  'Grape___healthy',
  'Orange___Citrus_greening',
  'Peach___Bacterial_spot',
  'Peach___healthy',
  'Pepper___Bacterial_spot',
  'Pepper___healthy',
  'Potato___Early_blight',
  'Potato___Late_blight',
  'Potato___healthy',
  'Raspberry___healthy',
  'Soybean___healthy',
  'Squash___Powdery_mildew',
  'Strawberry___Leaf_scorch',
  'Strawberry___healthy',
  'Tomato___Bacterial_spot',
  'Tomato___Early_blight',
  'Tomato___Late_blight',
  'Tomato___Leaf_Mold',
  'Tomato___Septoria_leaf_spot',
  'Tomato___Spider_mites',
  'Tomato___Target_Spot',
  'Tomato___Yellow_Leaf_Curl_Virus',
  'Tomato___Tomato_mosaic_virus',
  'Tomato___healthy',
] as const;

/**
 * The app's crop code → the class prefix that crop owns in this model.
 *
 * Only these crops exist in PlantVillage. `wheat`, `cotton` and `rice` are not in
 * it at all, so for them the honest answer is "no reading" rather than the
 * nearest tomato disease — and that is what `readLeaf` returns.
 */
const CROP_PREFIX: Record<string, string> = {
  maize: 'Corn___',
  corn: 'Corn___',
  tomato: 'Tomato___',
  potato: 'Potato___',
  apple: 'Apple___',
  grape: 'Grape___',
  peach: 'Peach___',
  pepper: 'Pepper___',
  cherry: 'Cherry___',
  strawberry: 'Strawberry___',
  squash: 'Squash___',
};

export type LeafReading = {
  /** An app class name from `LEAF_CLASSES`, limited to the farmer's crop. */
  className: string;
  /** 0–1 probability of that class. */
  confidence: number;
  /** 0–1 probability of the next class in the same crop, for the margin check. */
  runnerUp: number | null;
};

/** Some shipped model can answer for this crop, so a reading is possible. */
export function cropIsModelled(cropCode: string | null | undefined): boolean {
  return modelFor(cropCode) !== null;
}

/**
 * One entry per shipped classifier.
 *
 * Adding a crop is adding data, not code: a model file, its class list, and the
 * crop prefixes it can answer for. The rule for shipping one is the same as the
 * rule that stopped the rice model from shipping:
 *
 *   it must score on field photographs, not on the model card's studio leaves.
 *   `node model-server/eval.mjs --model <file> --root <labelled folder>` prints
 *   top-1, abstention and the wrong-but-confident count. A model that answers
 *   confidently and wrongly on field photos does not go in this list, because
 *   the gateway will happily pair its reading with the vision model's.
 *
 * Measured so far: PlantVillage MobileNetV2 scores 33% top-1 on 24 real field
 * maize photos (PlantDoc), against 98% on framed studio leaves. It stays because
 * the gate requires the vision model to agree, and because a correct maize match
 * at a clear margin is still worth more than a guess — not because it is
 * accurate. See docs/DIAGNOSIS-MODEL.md.
 */
export type LeafModel = {
  id: string;
  url: string;
  classes: readonly string[];
  /** Crop code → the class prefix that crop owns in this model. */
  crops: Record<string, string>;
};

export const MODELS: LeafModel[] = [
  {
    id: 'plantvillage-mobilenetv2',
    url: MODEL_URL,
    classes: LEAF_CLASSES,
    crops: CROP_PREFIX,
  },
];

/** The model that can answer for this crop, or null when none ships for it. */
export function modelFor(cropCode: string | null | undefined): LeafModel | null {
  if (!cropCode) return null;
  const code = cropCode.toLowerCase();
  return MODELS.find((model) => Boolean(model.crops[code])) ?? null;
}

const runtimes = new Map<string, Promise<{ ort: Ort; session: Promise<Session> }>>();
let warned = false;

/** The runtime and the session, started once per app run per model. */
function load(model: LeafModel): Promise<{ ort: Ort; session: Promise<Session> }> | null {
  if (!(typeof WebAssembly === 'object') || typeof document === 'undefined') return null;

  const started = runtimes.get(model.id);
  if (started) return started;

  const runtime = (async () => {
    const [ort, wasm] = await Promise.all([
      import('onnxruntime-web/wasm'),
      import('onnxruntime-web/ort-wasm-simd-threaded.wasm?url'),
    ]);
    /* One thread: a phone WebView is usually not cross-origin isolated, and
       asking for threads there fails the whole session instead of falling back.
       Single-threaded wasm is a few times slower — still well under a second for
       a 224×224 MobileNet. */
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmPaths = { wasm: wasm.default };
    const session = ort.InferenceSession.create(model.url, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });
    session.catch(() => {
      runtimes.delete(model.id);
    });
    return { ort, session };
  })().catch((error: unknown) => {
    runtimes.delete(model.id);
    throw error;
  });

  runtimes.set(model.id, runtime);
  return runtime;
}

/** The photo as the model's input tensor: 224×224 RGB, rescaled and normalised. */
async function toTensor(ort: Ort, blob: Blob): Promise<InstanceType<Ort['Tensor']> | null> {
  const source = await bitmapOf(blob);
  if (!source) return null;

  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return null;

  /* Cover, not stretch: a leaf squeezed into a square loses the lesion shape the
     classifier was trained on, so the shorter side is filled and the middle is
     kept — the same thing the model's own preprocessor does. */
  const width = source.width;
  const height = source.height;
  const scale = Math.max(SIZE / width, SIZE / height);
  const drawWidth = width * scale;
  const drawHeight = height * scale;
  context.drawImage(source, (SIZE - drawWidth) / 2, (SIZE - drawHeight) / 2, drawWidth, drawHeight);

  if ('close' in source && typeof source.close === 'function') source.close();

  const { data } = context.getImageData(0, 0, SIZE, SIZE);
  const pixels = SIZE * SIZE;
  const values = new Float32Array(3 * pixels);
  for (let i = 0; i < pixels; i += 1) {
    /* 0–1, then (x − 0.5) / 0.5: the mean and deviation in the model's
       preprocessor_config.json. */
    values[i] = data[i * 4]! / 255 / 0.5 - 1;
    values[pixels + i] = data[i * 4 + 1]! / 255 / 0.5 - 1;
    values[2 * pixels + i] = data[i * 4 + 2]! / 255 / 0.5 - 1;
  }
  return new ort.Tensor('float32', values, [1, 3, SIZE, SIZE]);
}

async function bitmapOf(blob: Blob): Promise<ImageBitmap | HTMLImageElement | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob);
    } catch {
      /* Fall through: some WebViews refuse a Blob here but decode the URL. */
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Softmax over the logits, as the probabilities the gate expects. */
export function probabilities(logits: ArrayLike<number>): number[] {
  let max = -Infinity;
  for (let i = 0; i < logits.length; i += 1) {
    const value = logits[i]!;
    if (value > max) max = value;
  }
  let sum = 0;
  const out: number[] = [];
  for (let i = 0; i < logits.length; i += 1) {
    const exp = Math.exp(logits[i]! - max);
    out.push(exp);
    sum += exp;
  }
  return out.map((value) => value / sum);
}

/**
 * Ranks the model's output for one crop.
 *
 * Split out from the browser work so the ordering, the crop filter and the
 * margin can be tested without a canvas: the two things that go wrong here are a
 * shifted class list and a reading from another crop, and neither needs a phone
 * to check.
 */
export function rankForCrop(
  scores: ArrayLike<number>,
  cropCode: string | null | undefined,
  classes: readonly string[] = LEAF_CLASSES,
  crops: Record<string, string> = CROP_PREFIX,
): LeafReading | null {
  const prefix = cropCode ? crops[cropCode.toLowerCase()] : undefined;
  if (!prefix) return null;
  if (scores.length !== classes.length) return null;

  const ranked = probabilities(scores)
    .map((probability, index) => ({ className: classes[index]!, probability }))
    .filter((row) => row.className.startsWith(prefix))
    .sort((a, b) => b.probability - a.probability);

  const best = ranked[0];
  if (!best) return null;
  return {
    className: best.className,
    confidence: Math.max(0, Math.min(1, best.probability)),
    runnerUp: ranked[1] ? ranked[1].probability : null,
  };
}

/**
 * Reads a leaf photo, limited to the farmer's crop. Null means "no opinion",
 * which the gateway treats as a missing second opinion — never as agreement.
 */
export async function readLeaf(
  blob: Blob,
  cropCode: string | null | undefined,
): Promise<LeafReading | null> {
  const model = modelFor(cropCode);
  if (!model) return null;

  try {
    const loaded = load(model);
    if (!loaded) return null;
    const { ort, session } = await loaded;
    const tensor = await toTensor(ort, blob);
    if (!tensor) return null;

    const running = await session;
    const output = await running.run({ [running.inputNames[0]!]: tensor });
    const logits = output[running.outputNames[0]!]?.data;
    if (!logits) return null;

    return rankForCrop(logits as ArrayLike<number>, cropCode, model.classes, model.crops);
  } catch (error) {
    /* One line, once. A missing model is not an error the farmer can act on,
       and it must not fill the console on every scan. */
    if (!warned) {
      warned = true;
      console.warn('leaf model unavailable', error instanceof Error ? error.name : 'unknown');
    }
    return null;
  }
}
