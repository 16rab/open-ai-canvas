import { blankImagePPTPage, literalOutlinePages, type ImagePPTPageDraft } from "./api/image-ppt";

export const IMAGE_PPT_CREATION_MODES = [
    { value: "sources", label: "上传资料", detail: "用 Markdown 或 TXT 资料拟定大纲。预览解析文字，确认费用后提交生成。" },
    { value: "topic", label: "输入主题", detail: "只有一个想法时，从主题开始，让 AI 拟定大纲。" },
    { value: "report", label: "填写汇报简报", detail: "按目的、受众和内容要点填写，再让 AI 拟定大纲。" },
    { value: "outline", label: "粘贴逐页标题", detail: "已有每一页的标题时，每行建立一页，之后再填写正文。" },
    { value: "document", label: "导入已有文稿", detail: "已有逐页标题和正文时，从 Markdown 或 TXT 导入并预览分页。" },
    { value: "blank", label: "从空白开始", detail: "创建一页空白，进入工作台逐页编辑。" },
] as const;

export type ImagePPTCreationMode = (typeof IMAGE_PPT_CREATION_MODES)[number]["value"];
export type ImagePPTReport = { purpose: string; audience: string; pageCount?: number; points: string };

export const IMAGE_PPT_OUTLINE_PRESETS = [
    { id: "launch", label: "产品发布", pages: ["产品与发布主题", "用户遇到的问题", "产品如何解决", "核心能力演示", "使用案例或验证结果", "获取方式与下一步"] },
    { id: "review", label: "季度复盘", pages: ["本期结论", "原定目标与实际结果", "关键进展与证据", "偏差与原因", "下期重点与负责人"] },
    { id: "defense", label: "论文答辩", pages: ["研究主题", "研究问题与缺口", "方法与实验设计", "关键结果及原图", "局限性与讨论", "研究结论"] },
] as const;

export function imagePPTFixedPageCount(outline: string) {
    const match = /(?:^|\n)规划页数：([1-9]|[1-7][0-9]|80) 页（固定）$/u.exec(outline.trim());
    return match ? Number(match[1]) : undefined;
}

export function imagePPTOutlineSourceText(title: string, content: string) {
    return `参考资料：${title.trim().replace(/\s+/gu, " ") || "未命名资料"}\n${content.trim()}`;
}

export function appendImagePPTOutlineSources(outline: string, documents: readonly { title: string; content: string }[]) {
    const fixedCount = imagePPTFixedPageCount(outline);
    const body =
        fixedCount === undefined
            ? outline.trim()
            : outline
                  .trim()
                  .replace(/(?:^|\n)规划页数：\d+ 页（固定）$/u, "")
                  .trimEnd();
    const sources = [...new Set(documents.map(({ title, content }) => imagePPTOutlineSourceText(title, content)))];
    const appended = [body, ...sources.filter((source) => !`\n\n${body}\n\n`.includes(`\n\n${source}\n\n`))].filter(Boolean).join("\n\n");
    const result = imagePPTOutlineWithPageCount(appended, fixedCount);
    if (result.length > 60000) throw new Error("大纲要求和参考资料合计最多 6 万字符，请少选一些资料。");
    return result;
}

export function imagePPTOutlineWithPageCount(outline: string, pageCount?: number) {
    if (pageCount === undefined) return outline.trim();
    if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > 80) throw new Error("目标页数应为 1–80。");
    return outline.trim() + `\n\n规划页数：${pageCount} 页（固定）`;
}

export function imagePPTReportOutline(report: ImagePPTReport) {
    if (!report.purpose.trim() && !report.points.trim()) throw new Error("请填写汇报目的或要点。");
    if (report.pageCount !== undefined && (!Number.isInteger(report.pageCount) || report.pageCount < 1 || report.pageCount > 80)) throw new Error("目标页数应为 1–80。");
    return [report.purpose.trim() && "目的：" + report.purpose.trim(), report.audience.trim() && "受众：" + report.audience.trim(), report.pageCount && "目标页数：" + report.pageCount, report.points.trim() && "要点：\n" + report.points.trim()]
        .filter(Boolean)
        .join("\n");
}

export function imagePPTCreationPages(mode: ImagePPTCreationMode, raw: string): ImagePPTPageDraft[] {
    if (mode === "blank") return [blankImagePPTPage()];
    if (mode !== "outline" && mode !== "document") return [];
    const text = raw.replace(/\r\n?/g, "\n").trim();
    if (!text) throw new Error("请填写要分页的内容。");
    const pages =
        mode === "outline"
            ? text
                  .split("\n")
                  .map((line) => line.trim().replace(/^(?:#{1,6}\s+|[-*+]\s+|\d+[.)、]\s*)/, ""))
                  .filter(Boolean)
                  .map((title) => ({ ...blankImagePPTPage(), title }))
            : /^\s*---[ \t]*$/m.test(text)
              ? text
                    .split(/^[ \t]*---[ \t]*$/m)
                    .map((block) => block.trim())
                    .filter(Boolean)
                    .map((block) => {
                        const [title, ...lines] = block.split("\n");
                        return { ...blankImagePPTPage(), title: title.replace(/^#{1,6}\s+/, ""), content: lines.join("\n") };
                    })
              : literalOutlinePages(text);
    if (!pages.length || pages.length > 80) throw new Error("文稿须有 1–80 页，请调整分页。");
    return pages;
}
