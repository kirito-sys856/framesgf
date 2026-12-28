import type { AspectRatio, MoodVector } from "../schemas/common";

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.max(0, Math.min(1, value));
}

export function normalizeMoodVector(mood: MoodVector): MoodVector {
  return {
    energy: Number(clamp01(mood.energy).toFixed(3)),
    valence: Number(clamp01(mood.valence).toFixed(3)),
    tension: Number(clamp01(mood.tension).toFixed(3)),
    warmth: Number(clamp01(mood.warmth).toFixed(3)),
    polish: Number(clamp01(mood.polish).toFixed(3)),
  };
}

export function deriveMoodTags(mood: MoodVector): string[] {
  const tags: string[] = [];

  if (mood.energy >= 0.7) tags.push("high-energy");
  else if (mood.energy <= 0.35) tags.push("calm");
  else tags.push("balanced-pace");

  if (mood.valence >= 0.65) tags.push("bright");
  else if (mood.valence <= 0.35) tags.push("moody");

  if (mood.tension >= 0.65) tags.push("dramatic");
  else if (mood.tension <= 0.3 && mood.energy < 0.7) tags.push("relaxed");

  if (mood.warmth >= 0.65) tags.push("warm");
  else if (mood.warmth <= 0.35) tags.push("cool");

  if (mood.polish >= 0.7) tags.push("editorial");
  else if (mood.polish <= 0.35) tags.push("raw");

  return tags;
}

export function averageMoodVectors(vectors: MoodVector[]): MoodVector {
  if (vectors.length === 0) {
    return { energy: 0.5, valence: 0.5, tension: 0.35, warmth: 0.5, polish: 0.6 };
  }
  const sum = vectors.reduce(
    (acc, v) => ({
      energy: acc.energy + clamp01(v.energy),
      valence: acc.valence + clamp01(v.valence),
      tension: acc.tension + clamp01(v.tension),
      warmth: acc.warmth + clamp01(v.warmth),
      polish: acc.polish + clamp01(v.polish),
    }),
    { energy: 0, valence: 0, tension: 0, warmth: 0, polish: 0 }
  );
  const n = vectors.length;
  return normalizeMoodVector({
    energy: sum.energy / n,
    valence: sum.valence / n,
    tension: sum.tension / n,
    warmth: sum.warmth / n,
    polish: sum.polish / n,
  });
}

export function moodDistance(a: MoodVector, b: MoodVector): number {
  const dEnergy = clamp01(a.energy) - clamp01(b.energy);
  const dValence = clamp01(a.valence) - clamp01(b.valence);
  const dTension = clamp01(a.tension) - clamp01(b.tension);
  const dWarmth = clamp01(a.warmth) - clamp01(b.warmth);
  const dPolish = clamp01(a.polish) - clamp01(b.polish);
  // Normalized Euclidean distance in 0..1 across 5 dimensions (max = sqrt(5))
  const raw = Math.sqrt(
    dEnergy * dEnergy +
      dValence * dValence +
      dTension * dTension +
      dWarmth * dWarmth +
      dPolish * dPolish
  );
  return Math.min(1, raw / Math.sqrt(5));
}

export function detectAspectRatio(width: number, height: number): AspectRatio {
  if (!width || !height) return "16:9";
  const ratio = width / height;
  const targets: Array<{ label: AspectRatio; value: number }> = [
    { label: "9:16", value: 9 / 16 },
    { label: "4:5", value: 4 / 5 },
    { label: "1:1", value: 1 },
    { label: "16:9", value: 16 / 9 },
  ];
  let best = targets[3];
  let minDiff = Math.abs(ratio - best.value);
  for (const t of targets) {
    const diff = Math.abs(ratio - t.value);
    if (diff < minDiff) {
      minDiff = diff;
      best = t;
    }
  }
  return best.label;
}
