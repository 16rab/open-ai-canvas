import type { ImagePPTPurpose } from "./api/image-ppt";
import { getSkill, getSkillFile } from "./api/skills";
import type { DramaSkillRef } from "./api/drama";

export const IMAGE_PPT_SKILL_STEPS = [
    { purpose: "outline", label: "AI 大纲" },
    { purpose: "assets", label: "素材拆分" },
    { purpose: "description", label: "AI 视觉描述" },
    { purpose: "image", label: "页面出图" },
] as const;

export const IMAGE_PPT_SKILL_LIMIT_BYTES = 24_000;
export type ImagePPTSkillPreferences = Partial<Record<ImagePPTPurpose, DramaSkillRef>>;

export function readImagePPTSkillPreferences(value: unknown): ImagePPTSkillPreferences {
    if (!value || typeof value !== "object") return {};
    const entries = value as Record<string, unknown>;
    return Object.fromEntries(
        IMAGE_PPT_SKILL_STEPS.flatMap(({ purpose }) => {
            const entry = entries[purpose];
            if (typeof entry === "string" && entry) return [[purpose, { skillId: entry, skillName: "", path: "SKILL.md" }]];
            if (!entry || typeof entry !== "object") return [];
            const { skillId, skillName, path } = entry as Partial<DramaSkillRef>;
            return typeof skillId === "string" && skillId && typeof path === "string" && path ? [[purpose, { skillId, skillName: typeof skillName === "string" ? skillName : "", path }]] : [];
        }),
    );
}

export async function loadImagePPTSkill(ref: DramaSkillRef) {
    const [{ skill }, { file }] = await Promise.all([getSkill(ref.skillId), getSkillFile(ref.skillId, ref.path)]);
    const instructions = file.content?.trim();
    if (!instructions) throw new Error("技能文件没有可用的文字说明，请在项目设置更换 Skill。");
    if (new TextEncoder().encode(instructions).length > IMAGE_PPT_SKILL_LIMIT_BYTES) throw new Error("技能说明超过 24 KB，请在项目设置选择较短的技能文件。");
    return { name: skill.skillName, instructions };
}

export function imagePPTPromptWithSkill(prompt: string, skill?: Awaited<ReturnType<typeof loadImagePPTSkill>>) {
    if (!skill) return prompt;
    return [
        prompt,
        "The following Skill is supplemental guidance for this step. The task, output format, facts, visible copy, page order, canvas, placement rules, and assigned reference images above are fixed. Use the Skill only for choices left open by those requirements and the resolved page and presentation styles.",
        skill.instructions,
        "Use the confirmed requirements in the task above for every decision already specified.",
    ].join("\n\n");
}
