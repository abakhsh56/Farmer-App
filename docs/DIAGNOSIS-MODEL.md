# Crop-scan diagnosis: which model, and when it may recommend a treatment

This note records the decision behind the scan pipeline so the next change does
not have to rediscover it.

## What was wrong

The gateway asked a general vision model (Gemini) to pick a class from the
approved list. Measured on real photographs against staging:

| Photo sent as | Result | Correct? |
|---|---|---|
| Rice leaf, bacterial blight | Rice bacterial leaf blight, 60% | yes |
| Maize leaf, common rust | Corn common rust, 60% | yes |
| Tomato leaf as wheat | refused (`not_covered`) | yes |
| **Rice leaf as cotton** | **Cotton pink bollworm, 88% + stockist** | **no** |
| **Cotton leaf, bacterial blight** | **Cotton leaf curl virus, 60%** | **no** |
| **Maize leaf as rice** | **Rice bacterial leaf blight, 60%** | **no** |

A general model is a good describer and a weak closed-set classifier. Restricting
the list to the farmer's crop made it pick a wrong member of a short list; opening
the whole list made it name another crop. Confidence was also uncalibrated: a
crop-scoped guess scored higher than a correct broad one.

A second, separate defect: the treatment text was returned even when confidence
was below the threshold. The screen printed "not confident enough to name a
treatment" directly above a paragraph naming fungicides.

## What was changed

**1. A hard gate, server-side (`supabase/functions/ai/_shared/diagnosis.ts`).**

`decideDiagnosis` is the only place a reading becomes a diagnosis:

- `confirmed` (≥ 70, no disagreement, no ambiguity) — the only tier that carries
  a treatment or a product.
- `likely` (55–69) — names the problem, its symptoms and its cause so the farmer
  can check it, and **no treatment**.
- `uncertain` / `refused` — no diagnosis or no treatment at all.

The gate also refuses a crop mismatch, a specialist class outside the approved
table, and two independent readings that name different entries. A match with no
published knowledge row behind it is capped at 60 and can never treat.

Because the gate runs on the server, an older installed build cannot render a
spray that this build withheld: the `treatment` field is absent from the JSON.

**2. A second opinion from a specialist classifier
(`supabase/functions/ai/_shared/specialist.ts`).**

Optional and configuration-only. Set a function secret and the gateway asks a
leaf classifier for its own class and probability in parallel with the crop
check:

```
PLANT_MODEL_URL = https://<host>/predict     # or a Hugging Face endpoint, or Plant.id behind an adapter
PLANT_MODEL_KEY = <bearer token>             # optional
```

Contract: `POST /predict` with `{"image": "<data URL>", "crop": "corn"}` →
`{"predictions": [{"class_name": "Corn___Common_rust", "confidence": 0.93}]}`.
`class`/`label` and `probability`/`score` are also accepted, on a 0–1 or 0–100
scale. With no URL set, behaviour is unchanged and the gate still applies to the
vision model alone.

**3. "None of these" is a real class.** `No_confident_match` is appended to the
candidate list, so a photo that fits nothing has an answer that is not a wrong
disease. It resolves to `not_covered`, with no treatment.

**4. The app's own classifier, on the phone (`src/scan/leafModel.ts`).**

The app now ships a trained model and runs it itself, so a scan has a second
opinion with no server, no vendor key and no account:

- `public/models/plantvillage-mobilenetv2.onnx` — ONNX conversion of
  `linkanjarad/mobilenet_v2_1.0_224-plant-disease-identification`, fine-tuned on
  PlantVillage. Apache-2.0, 38 classes, 224×224, 9.2 MB,
  sha256 `c209f96f0a87a265b0ff6765c2e84d48038a7d8b8692d7629445b4513c344eb7`.
  The model card reports 95.41% on its own evaluation set.
- Runtime: onnxruntime-web in WebAssembly, loaded by dynamic import only when a
  scan needs it. The wasm is 14.8 MB on disk, 3.8 MB gzipped, emitted as a build
  asset.
- `node scripts/fetch-model.mjs` re-downloads the weights; `--verify` prints the
  hash.

The reading travels with the diagnosis request as `context.specialist`. The
gateway does not believe it: `readingFromClient` in `specialist.ts` accepts only a
class the knowledge table publishes, only for the crop the farmer chose, with a
confidence in 0–1. A configured `PLANT_MODEL_URL` still wins, because a service
is easier to update than an installed app.

Measured on this project's own photos with the model exactly as shipped
(`node model-server/predict.mjs tmp/photos/*.jpg`, 20–130 ms per photo, first
call included session start):

| Photo | Top class | Confidence | Reading used? |
|---|---|---|---|
| Maize, common rust | `Corn___Common_rust` | 98.4% | yes — correct |
| Maize, common rust (2nd) | `Corn___Common_rust` | 100.0% | yes — correct |
| Rice, bacterial blight | `Corn___Northern_Leaf_Blight` | 60.5% | **no** — not a rice class |
| Cotton, bacterial blight | `Apple___Black_rot` | 99.6% | **no** — not a cotton class |
| Cotton, healthy | `Grape___Black_rot` | 47.1% | **no** — not a cotton class |
| Cotton, powdery | `Squash___Powdery_mildew` | 58.6% | **no** — not a cotton class |
| Noise, no leaf | `Corn___healthy` | 70.1% | yes, if the crop is maize — see below |

The four matches the model cannot back map to other crops and are dropped, which
is the desired outcome: this model covers **maize** among the app's four crops
(cotton, wheat, maize, rice are not PlantVillage crops) plus tomato, potato and
the other PlantVillage plants if they are ever offered.

### The studio number is not the field number

The table above uses this project's own photos, which are framed close-ups — the
kind of photo PlantVillage was built from. On real field photos the same file
scores very differently. PlantDoc (2,598 field photos, 13 species, downloaded
without a login) maize test split, 24 decodable images:

```
node model-server/eval.mjs --root <PlantDoc test folders>

folder                         n   top-1  abstain  mean p
Corn Gray leaf spot            3     67%      33%   55.8%
Corn leaf blight              11     18%       9%   79.2%
Corn rust leaf                10     40%       0%   80.1%

overall top-1 33.3%  ·  answered 22/24  ·  of those right 31.8%  ·  wrong but confident 15
```

One in three. And 15 of 22 answers were wrong while above the 0.4 confidence
floor, which is the number that matters: the gate is what stops those from
becoming a spray, not the confidence.

This is why the model is described as a **corroborator**, not a diagnostician. It
can agree with the vision model and make a correct match stronger. It cannot
carry a diagnosis on its own, and the measurement above is the reason.

### Coverage today, measured, crop by crop

| Crop | Open model available? | Measured on field photos? | Status |
|---|---|---|---|
| Maize | yes — PlantVillage MobileNetV2, Apache-2.0 | 33.3% top-1 (24 PlantDoc field photos) | ships, as a corroborator |
| Rice | yes — `Raiyan465/kom-bish-rice-leaf`, MIT, ONNX, 4 classes + `other` | **abstains on 46 of 48** rice field photos at its own thresholds (1 of 2 answers right) | not shipped |
| Cotton | no — only a Keras `.h5`, and there is no Python on this machine to convert it | — | not shipped |
| Wheat | no ready ONNX — `wambugu71/crop_leaf_diseases_vit` covers wheat but publishes safetensors only | — | not shipped |

Reproduce the rice numbers with `node model-server/rice-eval.mjs` (it downloads
the model and a sample of a public Vietnamese rice field dataset).

The rule this produced, and it is the rule for any future model: **a model ships
only after `eval.mjs` scores it on field photographs, and its numbers go in this
file.** A model card's validation split is a claim about its own dataset, not
about a farmer's phone.

Cotton and wheat therefore have no classifier, and rice has none that answers.
The scan still works for them: the vision model describes the leaf, the gate
limits the answer to the crop's approved entries, and anything short of a
confirmed match carries no treatment. That is the honest state — the app is not
silent on those crops, it is just not pretending a model backs them.

The noise row is the open risk: a leaf-less image scored `Corn___healthy` at 70%.
The gate's agreement rule is what stops it — the vision model reports
`off_domain` for a photo with no plant, the two readings disagree, and nothing is
confirmed. A dedicated leaf-presence check in front of the model is the next
improvement, not a substitute for that rule.

## Which model to serve behind `PLANT_MODEL_URL`

Measured options, in the order this project should try them:

1. **PlantVillage-trained MobileNetV2 / EfficientNet (open weights).**
   `neghani/plantvillage-mobilenetv2` (Apache-2.0, 38 classes, 14 crops, model
   card reports treating top-1 < 0.5 as "not sure");
   `animeshakr/plant-disease-efficientnetv2s` (99.57% test accuracy on
   PlantVillage, 38 classes, TFLite + Keras); `DrUkachi/ktt-crop-disease-classifier`
   (4.34 MB INT8 ONNX, MIT, five classes, +1.3 pp drop under blur/JPEG noise).
   The 38-class models line up with the entries in `diseases.ts`, which is why
   `className` is PlantVillage spelling. This is the one that can be owned: the
   weights are downloadable, Apache/MIT-licensed, and small enough for a CPU
   container. PlantVillage's limitation is real — studio-style single leaves —
   so train or fine-tune on field photos (cotton, wheat, rice, maize in Punjab)
   before trusting the probabilities as calibrated.
2. **Plant.id / Kindwise plant.health.** Strongest on real field photos and it
   returns ranked suggestions with probabilities. €0.01–0.05 per credit, one to
   two credits per identification. It is a vendor dependency and it does not use
   this app's 44 entry names, so it needs an adapter that maps its suggestions
   onto `DISEASES` — exactly what `resolvedKey` must supply.
3. **Fine-tuning the general model** (prompt/class-list work only). Already done;
   it is what produced the table above, and it is not enough on its own.

Edge Functions cannot run a CNN themselves: there is no ONNX or TF runtime in the
Deno isolate and the model would exceed the bundle limit. The specialist is
therefore an HTTP service, and `PLANT_MODEL_URL` is the whole integration.

## How to check a change

- `npx vitest run src/intelligence/diagnosisGate.test.ts` — every gate rule,
  including "60% shows the problem and no treatment".
- `npm run typecheck && npm run lint:functions`.
- With the specialist configured, re-run the real-photo matrix (rice, maize,
  cotton, off-domain, wrong-crop) and record: class, confidence, tier, whether a
  treatment was present. A correct class at `likely` is a better outcome than a
  wrong class at `confirmed`; that is the point of the gate.

## Collecting local labels

Nothing in this repository could produce the number the project needs — accuracy
on Punjab fields — because no Punjab photos had labels. The app now collects them
at the moment a farmer already corrects a verdict.

**The loop.** The result screen offers "Was this diagnosis right?". When the
farmer presses **Not this**, the app sends the rating it always sent, and then
asks one more question: may this photo be kept? Only a yes uploads anything.

**What is stored** (migration `20261210000100_scan_sample_dataset.sql`):

| Column | Meaning |
|---|---|
| `party_id` | the farmer who agreed; deleted with his account |
| `request_id` | the gateway's opaque id for the verdict. It matches `ai_request_events.client_request_id`, so a sample joins its rating |
| `crop_code` | `cotton` / `wheat` / `maize` / `rice` |
| `verdict` | `not_this` or `helpful` |
| `predicted_key` | the approved entry he was shown, e.g. `Maize___Northern_Leaf_Blight` |
| `confidence` | what the app told him at the time, 0–100 |
| `photo_path`, `photo_mime`, `photo_bytes` | the object in the private `scan-dataset` bucket |
| `consent_version` | the wording he agreed to |
| `review_status` | `unreviewed` until an expert confirms or rejects it |

**What a label means.** `not_this` is a *negative* for `predicted_key`: the app
knows that diagnosis is wrong, and does not know what the plant has. It never
writes a guess into the label. `helpful` is a weak positive — the farmer's own
agreement, not a lab result — which is why a row is `unreviewed` until an expert
confirms it, and why a model may only train on `confirmed` rows.

**Consent is three gates.** The screen asks before the upload; the bucket only
accepts a path under the farmer's own auth id; `record_scan_sample` takes
`p_consent` and raises without it. A bug in the screen cannot turn silence into
consent.

**Reading the set for training or evaluation** (service role, never the app):

The rating is not in this table. It hangs off the gateway's own event, so the
join goes through `ai_request_events`: the sample's `request_id` is that table's
`client_request_id`, and `ai_answer_feedback.event_id` is the event's `id`. One
query returns the photo, the label and what the farmer said about the answer.

```sql
select s.id, s.crop_code, s.verdict, s.predicted_key, s.confidence,
       s.photo_path, s.created_at, f.helpful, f.reason
  from public.scan_samples s
  join public.ai_request_events r
    on r.client_request_id = s.request_id
   and r.party_id = s.party_id
  left join public.ai_answer_feedback f on f.event_id = r.id
 where s.review_status = 'confirmed'
 order by s.crop_code, s.created_at;
```

Checked on staging on 2026-12-10 with a real farmer account: one row, crop
`maize`, `verdict = not_this`, `predicted_key = corn_common_rust`, and the same
query returned `helpful = false, reason = incorrect` for it.

Download each `photo_path` from the `scan-dataset` bucket and score the candidate
model over the labelled subsets per crop. Use `model-server/eval.mjs` for the
same report the public sets produced — top-1, how many it abstained on, and how
many wrong answers were confident — so the numbers are comparable.

**The rule stays the same.** A model ships only when its field score on this set
is written down here. Until a crop has confirmed samples, it has no field score,
and the gate keeps it at corroboration only.

## Not done, and deliberately

- Nothing was trained here, and nothing is hosted. The model that ships is
  someone else's open weights, run as published; there is no GPU on this machine
  and no labelled Punjab field dataset in the repository yet — the loop above is
  how that dataset starts, from the first farmer who presses "Not this".
  `PLANT_MODEL_URL` is where a served, fine-tuned model plugs in when one exists.
- The model is PlantVillage-trained: single leaves on plain backgrounds. It is at
  its best on a framed, close-up leaf and will be worse on a field photo with
  soil and shadow behind it. The gate is what keeps that from becoming a wrong
  spray.
- The on-device path was measured in Node against the same `.onnx` file. The
  browser half — canvas framing, `createImageBitmap`, WebAssembly session — type
  checks and builds, and the model and wasm both resolve from the dev server, but
  it was **not** run on a phone or in a browser here.
- The knowledge base still holds only seven rows, so most rice and maize
  diagnoses carry no citation and no product. The gate does not invent them.
