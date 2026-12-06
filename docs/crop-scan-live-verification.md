# Crop Scan — live verification of the vision model (2026-12-07)

## What was tested

Seven real public photos were sent, one call each, to `qwen/qwen3.8-27b`
through the existing Groq key (the same key and OpenAI-compatible endpoint
the app already uses). The prompt asked for structured JSON only —
crop, problem, category, symptoms, confidence 0–100, is_agriculture,
severity — with the rule: if unsure, say so with confidence below 50
instead of guessing a disease name.

- 5 diseased leaves: PlantVillage dataset
  (`spMohanty/PlantVillage-Dataset`, raw/color), 256×256 JPEGs.
- 1 healthy leaf: PlantVillage `Tomato___healthy`.
- 1 non-crop control: office building photo (Wikimedia Commons).
- Cost per scan: ~1,500–2,000 tokens (prompt + reply).

## Results — the honest numbers

| # | Photo (known label) | Model answer | Verdict |
|---|---|---|---|
| 1 | Tomato, Early blight | crop "Solanaceae (e.g. Potato, Tomato, Pepper)", problem "Leaf spot (likely Septoria)", confidence **78** | Disease **wrong**, confidently wrong |
| 2 | Tomato, healthy | `is_agriculture: false`, problem null, confidence 10 | **Wrong** — a healthy leaf was not recognised as a plant at all |
| 3 | Potato, Late blight | crop null, problem null, confidence 20, `is_agriculture: true` | No disease named (honest), crop missed |
| 4 | Corn, Common rust | crop "bean", problem null, confidence 20 | Crop **wrong**, no disease named (honest) |
| 5 | Grape, Black rot | crop "grape", problem "grape leaf spot or anthracnose", confidence **85** | Crop right, disease **wrong**, confidently wrong |
| 6 | Pepper, Bacterial spot | crop null, problem "Necrotic leaf spots", confidence 45 | Vague symptom, not a disease name; correctly below threshold |
| 7 | Office building (not a plant) | `is_agriculture: false`, confidence 5 | **Correct** refusal |

## Score

- **Exact disease named correctly: 0 of 5 diseased leaves (0%).**
- Crop named correctly: 1 of 6 plant photos (grape only).
- Healthy leaf recognised as a healthy plant: 0 of 1.
- Non-crop photo correctly refused: 1 of 1.
- **Confidently wrong (confidence ≥ 70 with a wrong disease): 2 of 5**
  (tomato early blight at 78, grape black rot at 85). These are the
  dangerous cases: the app's 70% threshold would have let both through
  as treatment recommendations.
- Honest "don't know" (problem null, confidence < 50): 3 of 6 plant photos.

## What this means for the build

- Vision genuinely works end to end on this key (the model sees the
  image and returns structured JSON), but **the general vision model is
  not a plant pathologist**. On lab photos with known labels it named
  the right disease zero times out of five.
- The 70% threshold does **not** protect the farmer on its own: two
  wrong diagnoses scored 78 and 85. A second check is required before
  any treatment is shown — the server's existing two-stage design
  (vision describes → knowledge base matches → treatment only from a
  matched, verified entry) is the thing that must carry the safety, and
  a wrong disease name that matches no knowledge entry must end in
  `not_covered` + escalate, never in a treatment.
- The healthy-leaf miss (case 2) shows the model can also fail the
  other way: a healthy plant read as "not a plant". The UI must handle
  a healthy result and an `is_agriculture: false` answer as different
  outcomes.
- **Do not ship accuracy claims.** No number above supports telling a
  farmer "the app diagnoses disease with X% accuracy". Re-test with a
  larger labelled set (PlantDoc field photos, not lab photos) before
  any accuracy claim, and keep the "ask a verified expert" path for
  every low-confidence or unmatched result.

## Rate limits observed (same key, shared org)

- First batch: 4 of 7 calls returned HTTP 429 — the org's input-token
  limit (7,000/min) was already partly used by other agents testing
  the same key at the same time. Each image call costs ~2,200 input
  tokens, so at most ~3 scans/minute fit when the org is otherwise
  idle.
- One call failed with an empty response and was retried successfully
  after a 45-second wait.
- Practical ceiling at the free tier: roughly 100–130 scans/day
  org-wide (200,000 tokens/day ÷ ~1,550 tokens per scan), shared
  across all farmers — far below "20 scans per farmer per day" once
  more than a handful of farmers scan.

## Reproducing

Images: PlantVillage `raw/color/<Class>/<file>.JPG` on GitHub, plus the
Wikimedia Commons office-building thumbnail. Prompt and call shape are
the ones in the parent task's verification script; the model was
`qwen/qwen3.8-27b`, `response_format: json_object`, `max_tokens: 600`.
Raw responses are not checked into the repo (they are large); the table
above is the complete record.
