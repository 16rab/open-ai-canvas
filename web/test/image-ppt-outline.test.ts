import { expect, test } from "bun:test";
import { blankImagePPTPage, imagePPTDocument, readImagePPTOutlineProposal, type ImagePPTAssetCatalog, type ImagePPTDocument } from "../src/services/api/image-ppt";
import { imagePPTPageImageReferences, imagePPTPrompt } from "../src/services/image-ppt-generation";
import { applyImagePPTLayout, IMAGE_PPT_LAYOUTS } from "../src/services/image-ppt-layout";
import { applyImagePPTOutlineAssets, imagePPTOutlineCitations, imagePPTOutlinePlanningPrompt } from "../src/services/image-ppt-outline";
import { writeImagePPTVisualStyle } from "../src/services/image-ppt-visual";

const document: ImagePPTDocument = {
    title: "季度经营汇报",
    aspectRatio: "16:9",
    outline: "",
    style: writeImagePPTVisualStyle("", { 视角方案: "正面平视", 配色方案: "海军蓝与米白" }, "project"),
    plan: { objective: "解释业绩变化", coreMessage: "续费推动增长" },
    referenceResourceIds: ["global-image"],
    projectAssets: [{ assetId: "logo", versionId: "pinned" }],
    pages: [{ ...blankImagePPTPage(), id: "p1", title: "经营概况", content: "收入 100 万元。" }],
    sourceDocuments: [
        { id: "brief", resourceId: "brief-resource", title: "汇报", fileName: "brief.pdf", text: "收入 100 万元。", mimeType: "application/pdf", pageLocations: [{ number: 2, offset: 0 }] },
        { id: "excluded", resourceId: "excluded-resource", title: "历史", fileName: "excluded.txt", text: "不参与规划", mimeType: "text/plain", excludeFromPlanning: true },
    ],
};
const catalog: ImagePPTAssetCatalog = {
    projectId: "project",
    revision: 1,
    catalogRevision: "catalog",
    assets: [
        {
            id: "logo",
            title: "品牌标识",
            kind: "image",
            category: "logo",
            note: "",
            latestVersionId: "new",
            versions: [
                { id: "pinned", version: 1, resourceId: "pinned-image", url: "", width: 512, height: 512, note: "", createdAt: "" },
                { id: "new", version: 2, resourceId: "latest-image", url: "", width: 512, height: 512, note: "", createdAt: "" },
            ],
            usages: [],
            createdAt: "",
            updatedAt: "",
        },
    ],
};

test("outline proposal contains planning and provenance without binding an off-project asset", () => {
    const prompt = imagePPTOutlinePlanningPrompt(document, catalog, "按现有页序", "");
    expect(prompt).toContain('"pageId":"p1"');
    expect(prompt).toContain("收入 100 万元");
    expect(prompt).toContain("已确认的整稿目标和核心结论");
    const { plan, rows } = readImagePPTOutlineProposal(
        JSON.stringify({
            objective: "解释营收变化",
            coreMessage: "续费推动增长",
            pages: [
                {
                    pageId: "p1",
                    title: "",
                    content: "",
                    conclusion: "收入 100 万元",
                    evidence: "原件第 2 页",
                    layoutId: "evidence",
                    citations: [
                        { documentId: "brief", location: 2 },
                        { documentId: "excluded", location: 1 },
                        { documentId: "missing", location: 1 },
                    ],
                    assets: [
                        { assetId: "logo", title: "品牌标识", prompt: "沿用 Logo", usage: "background" },
                        { assetId: "foreign", title: "仓配照片", prompt: "仓库内景" },
                    ],
                },
            ],
        }),
        1,
    );
    expect(plan.objective).toBe("解释营收变化");
    expect(rows[0].targetId).toBe("p1");
    expect(rows[0].layoutId).toBe("evidence");
    expect(rows[0].page.conclusion).toBe("收入 100 万元");
    expect(imagePPTOutlineCitations(document, rows[0].page.sourceCitations)).toEqual([{ documentId: "brief", location: 2 }]);
    const page = applyImagePPTOutlineAssets(document, document.pages[0], rows[0].assets, catalog);
    expect(page.assetRefs).toEqual([{ assetId: "logo", versionId: "pinned", usage: "background" }]);
    expect(page.assetNeeds).toEqual([{ title: "仓配照片", prompt: "仓库内景" }]);
    expect(imagePPTDocument({ ...document, plan, pages: [page] }).pages[0].assetRefs).toEqual(page.assetRefs);
});

test("effective page settings and fixed reference use reach the same image prompt", () => {
    const page = {
        ...document.pages[0],
        description: applyImagePPTLayout("保持图表可读", IMAGE_PPT_LAYOUTS[1]),
        style: writeImagePPTVisualStyle("", { 视角方案: "顶视俯拍", 图文版式: "数据图表", 本页颜色: "背景白色" }, "page"),
        assetRefs: [{ assetId: "logo", versionId: "pinned", usage: "background" as const }],
    };
    const refs = imagePPTPageImageReferences(document, page, catalog);
    expect(refs.ids).toEqual(["global-image", "pinned-image"]);
    const prompt = imagePPTPrompt(document, page, refs.instructions);
    expect(prompt).toContain("从正上方俯拍");
    expect(prompt).not.toContain("正面平视");
    expect(prompt).toContain("只使用原文给出的数据");
    expect(prompt).not.toContain(IMAGE_PPT_LAYOUTS[1].direction);
    expect(prompt).toContain("背景白色");
    expect(prompt).not.toContain("深蓝主色");
    expect(prompt).toContain("Reference image 2: use as the visual background reference");
    expect(prompt).toContain("续费推动增长");
    expect(prompt).toContain("收入 100 万元。");
    const originalPage = { ...page, originalAssetId: "logo" };
    expect(imagePPTPageImageReferences(document, originalPage, catalog).ids).toEqual(["global-image"]);
    expect(imagePPTPrompt(document, originalPage)).toContain("reserve the rectangle");
});
