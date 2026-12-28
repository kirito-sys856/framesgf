import type { EditingSkillCard, HookFormula, ReelPack } from "../schemas/growth";

export function calculateOutlierMultiple(medianViews: number, reelViews: number): number | null {
  if (!Number.isFinite(medianViews) || !Number.isFinite(reelViews)) return null;
  if (medianViews <= 0 || reelViews < 0) return null;
  return Number((reelViews / medianViews).toFixed(1));
}

export function formatMs(ms: number): string {
  const safe = Math.max(0, ms);
  const sec = safe / 1000;
  return `${sec.toFixed(1)}s`;
}

export function formatPostPackMarkdown(
  pack: ReelPack,
  options?: { bundleName?: string; hookFormulas?: HookFormula[] }
): string {
  const lines: string[] = [];
  const lookup = new Map((options?.hookFormulas ?? []).map((f) => [f.id, f.name]));

  if (options?.bundleName) {
    lines.push(`# Post Pack · ${options.bundleName}`);
    lines.push("");
  }

  lines.push(`**Cover Text:** ${pack.coverTextIdea}`);
  lines.push("");
  lines.push("## Hook Options");
  pack.hooks.forEach((h, i) => {
    const label = lookup.get(h.formulaId) ?? h.formulaId;
    lines.push(`${i + 1}. [${h.score}/100 · ${label}] "${h.hookText}"`);
    lines.push(`   - ${h.whyItWorks}`);
  });

  lines.push("");
  lines.push("## Timed Beat Sheet");
  for (const beat of pack.timedBeatSheet) {
    lines.push(
      `- ${formatMs(beat.startMs)}–${formatMs(beat.endMs)} | Visual: ${beat.visualCue} | Text: ${beat.onScreenText}`
    );
  }

  lines.push("");
  lines.push("## Ready Caption");
  lines.push(pack.readyCaption.trim());

  const cleanTags = pack.hashtags
    .slice(0, 5)
    .map((t) => (t.startsWith("#") ? t : `#${t.replace(/\s+/g, "")}`));
  if (cleanTags.length > 0) {
    lines.push("");
    lines.push(cleanTags.join(" "));
  }

  return lines.join("\n");
}

export function formatSkillMarkdown(skill: EditingSkillCard): string {
  const safeSlug =
    skill.slug
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "editing-skill";
  const lines: string[] = [
    "---",
    `name: "${safeSlug}"`,
    `description: "${skill.description.replace(/"/g, "'")}"`,
    "---",
    "",
    `# ${skill.title}`,
    "",
    skill.description,
    "",
  ];

  if (skill.sourceTitle || skill.sourceUrl) {
    const ref = [skill.sourceTitle, skill.sourceUrl].filter(Boolean).join(" — ");
    lines.push(`> Source: ${ref}`);
    lines.push("");
  }

  if (skill.prerequisites.length > 0) {
    lines.push("## Prerequisites");
    for (const p of skill.prerequisites) lines.push(`- ${p}`);
    lines.push("");
  }

  lines.push("## Steps");
  skill.steps.forEach((step, idx) => {
    lines.push(`${idx + 1}. ${step}`);
  });
  lines.push("");

  lines.push("## FrameVault Tip");
  lines.push(skill.frameVaultTip);
  lines.push("");

  if (skill.troubleshooting.length > 0) {
    lines.push("## Troubleshooting");
    for (const item of skill.troubleshooting) lines.push(`- ${item}`);
    lines.push("");
  }

  return lines.join("\n");
}

export function makeGrowthId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID().slice(0, 10)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
