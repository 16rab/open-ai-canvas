import type { ImagePPTPageDraft } from "./api/image-ppt";

export const IMAGE_PPT_LAYOUTS = [
    { id: "cover", label: "标题与主视觉", direction: "使用明确的标题区与单一主视觉，留足空白，不铺满卡片。" },
    { id: "comparison", label: "双栏对比", direction: "并排展示两个对象，按相同维度对齐内容，重点差异集中强调。" },
    { id: "process", label: "流程或时间线", direction: "沿阅读方向排列关键步骤，用编号与连线表达顺序和关系。" },
    { id: "evidence", label: "结论与证据", direction: "在上方突出结论，主体展示关键证据；只呈现文案已有的数据与单位。" },
    { id: "story", label: "图文叙述", direction: "为主图保留集中区域，文字分组并突出一个观点，避免均分为同质卡片。" },
] as const;

type Layout = (typeof IMAGE_PPT_LAYOUTS)[number];

export function recommendImagePPTLayout(page: ImagePPTPageDraft, index: number): { layout: Layout; reason: string } {
    const [cover, comparison, process, evidence, story] = IMAGE_PPT_LAYOUTS;
    const text = [page.title, page.conclusion, page.content].join("\n");
    if (page.content.trim().length > 340) return { layout: evidence, reason: "正文较长，可先突出核心结论，检查是否需要拆页。" };
    if (/对比|比较|竞品|差异|\bvs\b/iu.test(text)) return { layout: comparison, reason: "内容包含多个对比对象或差异。" };
    if (/流程|步骤|时间线|里程碑|阶段|路线图/u.test(page.title)) return { layout: process, reason: "标题包含顺序或阶段信息。" };
    if (/\d+(?:[.,]\d+)?\s?(?:%|亿元|万元|万人)|结果|增长|指标|KPI/iu.test(text)) return { layout: evidence, reason: "文案包含指标或结果，可集中展示证据。" };
    if (index === 0 && page.content.trim().length < 100) return { layout: cover, reason: "开场页内容较短，适合突出主题。" };
    return { layout: story, reason: "内容适合围绕一个观点组织画面。" };
}

export function readImagePPTLayout(description: string) {
    const separator = "\n\n版式指引：";
    const layout = IMAGE_PPT_LAYOUTS.find((item) => description.includes(separator + item.direction));
    const text = layout ? description.replace(separator + layout.direction, "") : description;
    return { text, layout };
}

export function applyImagePPTLayout(description: string, layout?: Layout): string {
    const { text } = readImagePPTLayout(description);
    return layout ? text + "\n\n版式指引：" + layout.direction : text;
}
