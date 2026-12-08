import { describe, expect, test } from "bun:test";
import { strFromU8, unzipSync } from "fflate";
import {
    assertKnownImagePPTQuote,
    blankImagePPTPage,
    imagePPTCandidateCurrent,
    imagePPTDocument,
    imagePPTDocumentEqual,
    imagePPTIndependentDraft,
    imagePPTGenerationHasCandidate,
    type ImagePPTGeneration,
    type ImagePPTProject,
    literalOutlinePages,
    parseOutlineProposal,
    type ImagePPTExportManifest,
    type ImagePPTPage,
    type ImagePPTQuote,
    type ImagePPTVersion,
} from "../src/services/api/image-ppt";
import { buildImagePPTX, validateImagePPTManifest } from "../src/services/image-ppt-export";
import { appendImagePPTOutlineSources, imagePPTCreationPages, imagePPTFixedPageCount, imagePPTReportOutline } from "../src/services/image-ppt-creation";
import { buildImagePPTPDF } from "../src/services/image-ppt-pdf";
import { imagePPTHasPlanningInput, imagePPTSourceDocumentPrompt, readImagePPTSourceDocument, resolveImagePPTCitation } from "../src/services/image-ppt-project-documents";

const page = { ...blankImagePPTPage(), title: "精确标题", content: "第一行\n第二行", notes: "演讲备注", description: "图形布局" };
const document = { title: "测试项目", aspectRatio: "16:9" as const, outline: "主题", style: "克制", referenceResourceIds: ["reference"], pages: [page] };
const quote: ImagePPTQuote = {
    id: "quote",
    projectId: "project",
    pageId: page.id,
    purpose: "image",
    revision: 1,
    inputHash: "hash",
    model: "declared-model",
    billingMode: "per_image",
    quantity: 1,
    amountMicrocredits: 0,
    maxChargeMicrocredits: 0,
    estimated: false,
    expiresAt: "2099-01-01T00:00:00Z",
    options: { imageResolution: "1k", count: 1 },
};
const manifest: ImagePPTExportManifest = {
    id: "manifest",
    projectId: "project",
    revision: 2,
    title: "测试项目",
    aspectRatio: "16:9",
    createdAt: "2026-11-30T00:00:00Z",
    pages: [0, 1].map((index) => ({
        pageId: `page-${index}`,
        versionId: `version-${index}`,
        resourceId: `resource-${index}`,
        title: index ? "第二页" : '标题 <&> "\u0001',
        notes: "备注不进入幻灯片文字",
        order: index,
        width: 1,
        height: 1,
        url: "/unused",
    })),
};
const png = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5YQAAAAASUVORK5CYII=", "base64"));
const raster = { data: png, extension: "png" as const, width: 16, height: 9 };

describe("image PPT creation and transfer", () => {
    test("keeps project documents through the draft and includes source text once in planning", async () => {
        const parsed = await readImagePPTSourceDocument(new File(["成交 12 单"], "季度简报.txt"), [], new AbortController().signal);
        const { file, ...source } = parsed;
        const draft = { ...document, outline: "", sourceDocuments: [{ ...source, resourceId: "private-source" }] };
        expect(imagePPTHasPlanningInput(draft)).toBe(true);
        expect(imagePPTDocument(draft).sourceDocuments).toEqual(draft.sourceDocuments);
        expect(imagePPTDocumentEqual(draft, { ...draft, sourceDocuments: [] })).toBe(false);
        expect(imagePPTSourceDocumentPrompt(draft.outline, draft.sourceDocuments)).toBe("参考资料：季度简报\n成交 12 单");
        const outline = appendImagePPTOutlineSources(draft.outline, [{ title: source.title, content: source.text }]);
        expect(imagePPTSourceDocumentPrompt(outline, draft.sourceDocuments)).toBe("");
        expect(file.name).toBe(source.fileName);
    });

    test("keeps PDF page citations, skips excluded project files, and resolves the shown excerpt", () => {
        const pdf = {
            id: "report",
            title: "报表",
            fileName: "报表.pdf",
            mimeType: "application/pdf",
            resourceId: "file",
            text: "开场\n\n收入 12 万",
            pageLocations: [
                { number: 2, offset: 0 },
                { number: 5, offset: 4 },
            ],
        };
        const hidden = { ...pdf, id: "hidden", excludeFromPlanning: true };
        expect(imagePPTHasPlanningInput({ outline: "", sourceDocuments: [hidden] })).toBe(false);
        const prompt = imagePPTSourceDocumentPrompt("", [pdf, hidden], true);
        expect(prompt).toContain("[location 5 · 第 5 页] 收入 12 万");
        expect(prompt).not.toContain("hidden");
        const [slide] = parseOutlineProposal('[{"title":"收入","content":"12 万","citations":[{"documentId":"report","location":5},{"documentId":"report","location":"无效"}]}]');
        expect(slide.sourceCitations).toEqual([{ documentId: "report", location: 5 }]);
        expect(resolveImagePPTCitation(slide.sourceCitations![0], [pdf])?.passage.text).toBe("收入 12 万");
        expect(imagePPTDocument({ ...document, pages: [slide], sourceDocuments: [pdf, hidden] }).sourceDocuments).toEqual([pdf, hidden]);
    });

    test("appends library source text without replacing the outline or its fixed page count", () => {
        const document = { title: "季度数据", content: "成交 12 单\n净收入 26 万" };
        const appended = appendImagePPTOutlineSources("原大纲\n\n规划页数：5 页（固定）", [document, document]);
        expect(appended).toBe("原大纲\n\n参考资料：季度数据\n成交 12 单\n净收入 26 万\n\n规划页数：5 页（固定）");
        expect(appendImagePPTOutlineSources(appended, [document])).toBe(appended);
        expect(imagePPTFixedPageCount(appended)).toBe(5);
        expect(() => appendImagePPTOutlineSources(appended, [{ title: "过长", content: "文".repeat(60000) }])).toThrow("6 万字符");
    });

    test("preserves imported page content and refuses overflow", () => {
        expect(imagePPTCreationPages("outline", "1. 开场\r\n- 结论").map((item) => item.title)).toEqual(["开场", "结论"]);
        expect(imagePPTCreationPages("document", "# 首页\n正文一\n\n第二段\n---\n# 尾页\n结束").map((item) => item.content)).toEqual(["正文一\n\n第二段", "结束"]);
        expect(imagePPTCreationPages("blank", "")).toHaveLength(1);
        expect(imagePPTCreationPages("topic", "主题")).toEqual([]);
        expect(() => imagePPTCreationPages("outline", Array(81).fill("页面").join("\n"))).toThrow("80");
        expect(imagePPTReportOutline({ purpose: "复盘", audience: "团队", pageCount: 5, points: "交付" })).toContain("目标页数：5");
    });

    test("writes PDF page order and byte-accurate cross-reference entries", async () => {
        const jpeg = new Uint8Array([255, 216, 255, 224, 128, 255, 217]);
        const blob = buildImagePPTPDF([
            { data: jpeg, width: 1, height: 1 },
            { data: jpeg, width: 2, height: 1 },
        ]);
        const result = Buffer.from(await blob.arrayBuffer()).toString("latin1");
        const offset = Number(result.match(/startxref\n(\d+)/)![1]);
        const entries = result.slice(offset).split("\n").slice(3, 11);
        expect(result).toContain("/Count 2 /Kids [3 0 R 6 0 R]");
        expect(result.slice(offset, offset + 4)).toBe("xref");
        entries.forEach((entry, i) => expect(result.slice(Number(entry.slice(0, 10))).startsWith(`${i + 1} 0 obj`)).toBe(true));
        expect(() => buildImagePPTPDF([{ data: png, width: 1, height: 1 }])).toThrow("图像");
    });
});

describe("image PPT saved content boundary", () => {
    test("whitelists editable fields and excludes model secrets and task/candidate metadata", () => {
        const input = { ...document, apiKey: "never-persist", model: "private-model", generations: ["task"], pages: [{ ...page, apiKey: "page-secret", versions: ["version"], adoptedVersionId: "version" }] };
        const saved = imagePPTDocument(input);
        expect(saved).toEqual(document);
        expect(JSON.stringify(saved)).not.toContain("never-persist");
        expect(JSON.stringify(saved)).not.toContain("page-secret");
        saved.referenceResourceIds.push("new");
        expect(input.referenceResourceIds).toEqual(["reference"]);
    });

    test("conflict copy creates an independent whitelisted draft with fresh page IDs", () => {
        const source = { ...document, title: "中文".repeat(40), apiKey: "secret", generations: ["task"], pages: [{ ...page, versions: ["candidate"], adoptedVersionId: "adopted" }] };
        const copied = imagePPTIndependentDraft(source);
        expect(copied.pages[0].id).not.toBe(page.id);
        expect(copied.pages[0].content).toBe(page.content);
        expect(copied.referenceResourceIds).toEqual(document.referenceResourceIds);
        expect(copied.title.endsWith(" 副本")).toBe(true);
        expect(new TextEncoder().encode(copied.title).length).toBeLessThanOrEqual(240);
        expect(JSON.stringify(copied)).not.toMatch(/secret|generations|candidate|adoptedVersionId/);
        expect(source.pages[0].id).toBe(page.id);
    });

    test("serial continuation requires a persisted valid candidate from this succeeded task", () => {
        const generation = { id: "generation", pageId: page.id, purpose: "image", status: "succeeded" } as ImagePPTGeneration;
        const candidate = { id: "version", pageId: page.id, generationId: generation.id, inputHash: "current", resourceId: "resource", stale: false } as ImagePPTVersion;
        const saved = { ...page, revision: 1, inputHash: "current", adoptedVersionId: "", stale: false, versions: [candidate] } satisfies ImagePPTPage;
        const project = { ...document, pages: [saved] } as ImagePPTProject;
        expect(imagePPTGenerationHasCandidate(project, generation)).toBe(true);
        expect(imagePPTGenerationHasCandidate({ ...project, pages: [{ ...saved, versions: [] }] }, generation)).toBe(false);
        expect(imagePPTGenerationHasCandidate(project, { ...generation, status: "failed" })).toBe(false);
        expect(imagePPTGenerationHasCandidate(project, { ...generation, purpose: "outline" })).toBe(false);
        expect(imagePPTGenerationHasCandidate(project, { ...generation, id: "other-task" })).toBe(false);
        expect(imagePPTGenerationHasCandidate({ ...project, pages: [{ ...saved, inputHash: "new" }] }, generation)).toBe(false);
    });

    test("preserves literal content and does not silently truncate pages", () => {
        const pages = literalOutlinePages("# 第一页\n保留原文\n第二行\n\n# 第二页\n另一个段落");
        expect(pages.map(({ title, content }) => ({ title, content }))).toEqual([
            { title: "第一页", content: "保留原文\n第二行" },
            { title: "第二页", content: "另一个段落" },
        ]);
        expect(literalOutlinePages(Array.from({ length: 81 }, (_, index) => `页 ${index}`).join("\n\n"))).toHaveLength(81);
    });

    test("validates an outline proposal before replacing pages", () => {
        expect(parseOutlineProposal('```json\n[{"title":"页","content":"正文","description":"布局","apiKey":"ignored"}]\n```')[0]).toMatchObject({ title: "页", content: "正文", description: "布局", notes: "" });
        expect(() => parseOutlineProposal('{"pages":[]}')).toThrow();
        expect(() => parseOutlineProposal('[{"title":"页","content":42}]')).toThrow();
        expect(() => parseOutlineProposal(JSON.stringify(Array.from({ length: 81 }, () => ({ title: "页", content: "正文" }))))).toThrow();
    });

    test("only a current fingerprint candidate is adoptable", () => {
        const saved = { ...page, revision: 1, inputHash: "current", adoptedVersionId: "", stale: false, versions: [] } satisfies ImagePPTPage;
        const candidate = { id: "version", pageId: page.id, inputHash: "current", resourceId: "resource", stale: false } as ImagePPTVersion;
        expect(imagePPTCandidateCurrent(saved, candidate)).toBe(true);
        expect(imagePPTCandidateCurrent(saved, { ...candidate, inputHash: "old" })).toBe(false);
        expect(imagePPTCandidateCurrent(saved, { ...candidate, stale: true })).toBe(false);
        expect(imagePPTCandidateCurrent(saved, { ...candidate, resourceId: "" })).toBe(false);
    });
});

describe("image PPT frozen quote guard", () => {
    test("accepts an explicitly known free quote", () => {
        expect(() => assertKnownImagePPTQuote(quote)).not.toThrow();
    });
    test("blocks unknown, malformed, and multi-output prices", () => {
        for (const invalid of [
            { amountMicrocredits: Number.NaN },
            { amountMicrocredits: -1 },
            { amountMicrocredits: 1, maxChargeMicrocredits: 0 },
            { quantity: 2 },
            { quantity: 0 },
            { model: "" },
            { expiresAt: "unknown" },
            { revision: 0 },
            { maxChargeMicrocredits: Number.POSITIVE_INFINITY },
        ])
            expect(() => assertKnownImagePPTQuote({ ...quote, ...invalid })).toThrow();
    });
});

describe("image-only PPTX fixed export", () => {
    test("rejects invalid order, missing pages, duplicates, revision and ratio", () => {
        expect(() => validateImagePPTManifest(manifest)).not.toThrow();
        for (const invalid of [
            { revision: 0 },
            { pages: [] },
            { aspectRatio: "1:1" as ImagePPTExportManifest["aspectRatio"] },
            { pages: [manifest.pages[1], manifest.pages[0]] },
            { pages: [manifest.pages[0], { ...manifest.pages[0], order: 1 }] },
            { pages: [{ ...manifest.pages[0], resourceId: "" }] },
        ])
            expect(() => validateImagePPTManifest({ ...manifest, ...invalid })).toThrow();
    });

    test("never silently drops a missing or invalid raster", () => {
        expect(() => buildImagePPTX(manifest, [raster])).toThrow();
        expect(() => buildImagePPTX(manifest, [raster, { ...raster, data: new Uint8Array() }])).toThrow();
        expect(() => buildImagePPTX(manifest, [raster, { ...raster, width: 0 }])).toThrow();
    });

    test("writes portrait and standard pages without stretching the source image", async () => {
        const portrait = unzipSync(buildImagePPTX({ ...manifest, aspectRatio: "9:16" }, [raster, raster]));
        expect(strFromU8(portrait["ppt/presentation.xml"])).toContain('<p:sldSz cx="6858000" cy="12192000" type="custom"/>');
        expect(strFromU8(portrait["ppt/slides/slide1.xml"])).toContain('<a:off x="0" y="4167188"/><a:ext cx="6858000" cy="3857625"/>');
        const standard = unzipSync(buildImagePPTX({ ...manifest, aspectRatio: "4:3" }, [raster, raster]));
        expect(strFromU8(standard["ppt/presentation.xml"])).toContain('<p:sldSz cx="9144000" cy="6858000" type="screen4x3"/>');
        const jpeg = new Uint8Array([255, 216, 255, 224, 128, 255, 217]);
        const pdf = await buildImagePPTPDF([{ data: jpeg, width: 16, height: 9 }], "9:16").text();
        expect(pdf).toContain("/MediaBox [0 0 540 960]");
        expect(pdf).toContain("q 540 0 0 304 0 328 cm");
    });

    test("embeds exactly one full-slide raster per manifest page with complete relationships", () => {
        const archive = unzipSync(buildImagePPTX(manifest, [raster, raster]));
        const text = (name: string) => strFromU8(archive[name]);
        expect(Object.keys(archive).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))).toHaveLength(2);
        expect(Object.keys(archive).filter((name) => /^ppt\/media\//.test(name))).toHaveLength(2);
        expect(text("_rels/.rels")).toContain('Target="ppt/presentation.xml"');
        expect(text("ppt/presentation.xml")).toContain('<p:sldSz cx="12192000" cy="6858000" type="screen16x9"/>');
        for (const index of [1, 2]) {
            const slide = text(`ppt/slides/slide${index}.xml`);
            expect(slide.match(/<p:pic>/g)).toHaveLength(1);
            expect(slide).not.toMatch(/<p:sp[ >]|<a:t[ >]/);
            expect(slide).toContain('<a:off x="0" y="0"/><a:ext cx="12192000" cy="6858000"/>');
            expect(slide).not.toContain("备注不进入幻灯片文字");
            expect(text(`ppt/slides/_rels/slide${index}.xml.rels`)).toContain(`Target="../media/image${index}.png"`);
            expect(archive[`ppt/media/image${index}.png`]).toEqual(png);
        }
        expect(text("ppt/slides/slide1.xml")).toContain("标题 &lt;&amp;&gt; &quot;");
        expect(text("ppt/slides/slide1.xml")).not.toContain("\u0001");
        expect(Object.keys(archive).some((name) => name.includes("notesSlides"))).toBe(false);
    });
});
