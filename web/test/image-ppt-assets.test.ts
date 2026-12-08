import { describe, expect, test } from "bun:test";
import {
    blankImagePPTPage,
    imagePPTCandidateCurrent,
    imagePPTDocument,
    imagePPTDocumentEqual,
    imagePPTIndependentDraft,
    type ImagePPTAssetCatalog,
    type ImagePPTAssetImpact,
    type ImagePPTProject,
    type ImagePPTVersion,
} from "../src/services/api/image-ppt";
import {
    applyImagePPTAssetBreakdown,
    assertImagePPTAssetImpact,
    imagePPTAssetBreakdownPrompt,
    imagePPTAssetImpactCounts,
    imagePPTAssetInputKey,
    imagePPTAssetVersionLabel,
    imagePPTElementPrompt,
    imagePPTElementPromptTarget,
    imagePPTProjectReferenceOptions,
    imagePPTReferenceIds,
} from "../src/services/image-ppt-assets";
import { changeImagePPTPages, imagePPTDraftInputChanged } from "../src/services/image-ppt-editor";

function fixture() {
    const pair = { assetId: "asset", versionId: "v1" };
    const project = {
        id: "deck",
        title: "Deck",
        revision: 4,
        aspectRatio: "16:9",
        outline: "",
        style: "",
        referenceResourceIds: ["raw"],
        pages: ["a", "b", "c", "d"].map((id) => ({
            ...blankImagePPTPage(),
            id,
            title: id,
            assetRefs: id === "d" ? [] : [{ ...pair }],
            revision: 1,
            inputHash: "hash-" + id,
            stale: false,
            adoptedVersionId: "candidate-" + id,
            versions: [{ id: "candidate-" + id, resourceId: "out-" + id, inputHash: "hash-" + id, stale: false } as ImagePPTVersion],
        })),
        generations: [],
        createdAt: "",
        updatedAt: "",
    } as ImagePPTProject;
    const catalog: ImagePPTAssetCatalog = {
        projectId: "deck",
        revision: 4,
        catalogRevision: "opaque-a",
        assets: [
            {
                id: "asset",
                title: "Logo",
                category: "logo",
                kind: "image",
                note: "management",
                latestVersionId: "v1",
                versions: [{ id: "v1", version: 1, resourceId: "resource-v1", url: "", width: 640, height: 360, note: "", createdAt: "" }],
                usages: [],
                createdAt: "",
                updatedAt: "",
            },
        ],
    };
    return { project, catalog };
}
describe("pinned image PPT assets", () => {
    test("writes an independent element prompt using only the matching pages", () => {
        const { project, catalog } = fixture();
        const subject = { title: "演示机器人", prompt: "白色金属外壳" };
        project.pages[0].assetNeeds = [subject];
        project.pages[1].assetNeeds = [subject];
        project.pages[2].assetNeeds = [{ ...subject, prompt: "样机外壳" }];
        project.pages[2].content = "unrelated-visual";
        const target = imagePPTElementPromptTarget(project, catalog, "need:0", "a")!;
        expect(target.pages.map(({ id }) => id)).toEqual(["a", "b"]);
        const prompt = imagePPTElementPrompt(project, target);
        expect(prompt).toContain("白色金属外壳");
        expect(prompt).not.toContain("unrelated-visual");
        expect(imagePPTElementPromptTarget(project, catalog, "need:2", "a")).toBeUndefined();
        expect(imagePPTElementPromptTarget(project, catalog, "asset:asset")?.title).toBe("Logo");
        const setting = { id: "thermos", title: "保温杯", description: "墨绿陶瓷外壳", prompt: "" };
        const document = imagePPTDocument({ ...project, elementDrafts: [setting] });
        const standalone = imagePPTElementPromptTarget(document, catalog, "draft:thermos")!;
        expect(document.elementDrafts).toEqual([setting]);
        expect(standalone.pages).toEqual([]);
        expect(imagePPTElementPrompt(document, standalone)).toContain("墨绿陶瓷外壳");
        expect(imagePPTElementPromptTarget(document, catalog, "draft:thermos", "a")).toBeUndefined();
    });
    test("asset breakdown pins a matched project asset only to targeted pages and preserves unmatched prompts", () => {
        const { project, catalog } = fixture();
        catalog.assets.push({ ...catalog.assets[0], id: "other-project", title: "Outside asset" });
        const input = [
            { title: "Logo", prompt: "正面品牌标识", assetId: "asset", pageIds: ["d"] },
            { title: "场景", prompt: "开阔场地", pageIds: ["b", "d"] },
        ];
        const draft = applyImagePPTAssetBreakdown(JSON.stringify(input), project, catalog);
        expect(draft.pages[3].assetRefs).toEqual([{ assetId: "asset", versionId: "v1" }]);
        expect(draft.pages[3].assetNeeds).toEqual([{ title: "场景", prompt: "开阔场地" }]);
        expect(draft.pages[0].assetRefs).toEqual(project.pages[0].assetRefs);
        expect(draft.pages[1].assetNeeds).toHaveLength(1);
        expect(imagePPTDocument(draft).pages[3].assetNeeds).toEqual(draft.pages[3].assetNeeds);
        expect(imagePPTProjectReferenceOptions(draft, catalog).map((item) => item.value)).toEqual(["resource-v1"]);
        expect(imagePPTAssetBreakdownPrompt(project, catalog)).not.toContain("Outside asset");
        expect(() => applyImagePPTAssetBreakdown(JSON.stringify([{ ...input[0], assetId: "other-project" }]), project, catalog)).toThrow("非当前项目");
        expect(() => applyImagePPTAssetBreakdown(JSON.stringify([{ ...input[0], pageIds: ["deleted"] }]), project, catalog)).toThrow("未知页面");
        expect(project.pages[3].assetRefs).toEqual([]);
    });
    test("appending v2 and changing catalog metadata never changes saved input or v1 resolution", () => {
        const { project, catalog } = fixture();
        const before = imagePPTDocument(project);
        const candidate = project.pages[0].versions[0];
        catalog.assets[0].versions.push({ ...catalog.assets[0].versions[0], id: "v2", version: 2, resourceId: "resource-v2" });
        Object.assign(catalog.assets[0], { title: "Renamed", note: "New note", category: "other", latestVersionId: "v2" });
        catalog.catalogRevision = "opaque-b";
        expect(imagePPTReferenceIds(project, project.pages[0], catalog)).toEqual(["raw", "resource-v1"]);
        expect(imagePPTDocumentEqual(before, project)).toBe(true);
        expect(imagePPTDraftInputChanged(before.pages[0], project, before)).toBe(false);
        expect(project.revision).toBe(4);
        expect(imagePPTCandidateCurrent(project.pages[0], candidate)).toBe(true);
        expect(imagePPTAssetVersionLabel(catalog, "asset", "v1")).toBe("v1");
    });
    test("round trips exact pairs, omits catalog/output data, and copies refs independently", () => {
        const { project } = fixture();
        const saved = imagePPTDocument(project);
        expect(saved.pages[0].assetRefs).toEqual([{ assetId: "asset", versionId: "v1" }]);
        expect(saved.pages[3].assetRefs).toBeUndefined();
        expect(JSON.stringify(saved)).not.toMatch(/candidate-|hash-|catalogRevision|latestVersionId|resource-v/);
        const copy = changeImagePPTPages({ document: saved, activeId: "a", selectedIds: ["b"] }, { type: "copy", pageId: "a" });
        expect(copy.document.pages[1].assetRefs).toEqual(saved.pages[0].assetRefs);
        copy.document.pages[1].assetRefs![0].versionId = "v2";
        expect(saved.pages[0].assetRefs![0].versionId).toBe("v1");
        expect(copy.selectedIds).toEqual(["b"]);
        expect(imagePPTIndependentDraft(project).pages[0].assetRefs).toEqual(saved.pages[0].assetRefs);
    });
    test("only explicit A/C pair changes alter input comparison; notes and unselected B/D stay unchanged", () => {
        const { project } = fixture();
        const draft = imagePPTDocument(project);
        for (const page of draft.pages) {
            page.notes = "speaker only";
            if (["a", "c"].includes(page.id)) page.assetRefs = [{ assetId: "asset", versionId: "v2" }];
        }
        expect(draft.pages.map((page) => imagePPTDraftInputChanged(page, project, draft))).toEqual([true, false, true, false]);
        const legacy = imagePPTDocument(project);
        legacy.pages[3].assetRefs = [];
        expect(imagePPTDraftInputChanged(legacy.pages[3], project, legacy)).toBe(false);
    });
    test("deduplicates direct and fixed resources at 32 and rejects 33 without truncation", () => {
        const { project, catalog } = fixture();
        project.referenceResourceIds = Array.from({ length: 31 }, (_, i) => "r" + i);
        project.pages[0].referenceResourceIds = ["resource-v1"];
        expect(imagePPTReferenceIds(project, project.pages[0], catalog)).toHaveLength(32);
        project.pages[0].referenceResourceIds.push("r0");
        expect(imagePPTReferenceIds(project, project.pages[0], catalog)).toHaveLength(32);
        project.pages[0].referenceResourceIds.push("r32");
        expect(() => imagePPTReferenceIds(project, project.pages[0], catalog)).toThrow("32");
        expect(project.pages[0].referenceResourceIds).toEqual(["resource-v1", "r0", "r32"]);
    });
    test("missing/duplicate pinned pairs fail closed even when another latest version exists", () => {
        const { project, catalog } = fixture();
        catalog.assets[0].latestVersionId = "v2";
        project.pages[0].assetRefs = [{ assetId: "asset", versionId: "missing" }];
        expect(() => imagePPTReferenceIds(project, project.pages[0], catalog)).toThrow("固定素材版本不可用");
        project.pages[0].assetRefs = [
            { assetId: "asset", versionId: "v1" },
            { assetId: "asset", versionId: "v1" },
        ];
        expect(() => imagePPTReferenceIds(project, project.pages[0], catalog)).toThrow("重复");
    });
    test("validates exact bind/switch impact states and rejects mutated server DTOs", () => {
        const { project } = fixture();
        project.pages[2].assetRefs = [{ assetId: "asset", versionId: "v2" }];
        const input = { expectedRevision: 4, versionId: "v2", mode: "switch" as const, pageIds: ["a", "c", "d"] };
        const impact: ImagePPTAssetImpact = {
            projectId: "deck",
            revision: 4,
            assetId: "asset",
            versionId: "v2",
            mode: "switch",
            pageIds: ["a", "c", "d"],
            changedPageIds: ["a"],
            pages: project.pages.map((page, index) => ({
                pageId: page.id,
                pageNumber: index + 1,
                currentVersionId: page.assetRefs?.find((ref) => ref.assetId === "asset")?.versionId || "",
                targetVersionId: "v2",
                status: page.id === "a" ? "changed" : page.id === "b" ? "unselected" : page.id === "c" ? "alreadyTarget" : "skipped",
                willBeStale: page.id === "a",
            })),
        };
        expect(() => assertImagePPTAssetImpact(project, "asset", input, impact)).not.toThrow();
        expect(imagePPTAssetImpactCounts(impact)).toEqual({ changed: 1, unselected: 1, skipped: 1, alreadyTarget: 1 });
        expect(imagePPTAssetVersionLabel(null, "asset", "")).toBe("未绑定");
        expect(imagePPTAssetInputKey("deck", "asset", input)).not.toBe(imagePPTAssetInputKey("deck", "asset", { ...input, pageIds: [] }));
        const bindInput = { ...input, mode: "bind" as const, pageIds: ["a", "c", "d"] };
        const bindImpact: ImagePPTAssetImpact = {
            ...impact,
            mode: "bind",
            pageIds: bindInput.pageIds,
            changedPageIds: ["a", "d"],
            pages: impact.pages.map((row) => ({ ...row, status: row.pageId === "b" ? "unselected" : row.pageId === "c" ? "alreadyTarget" : "changed" })),
        };
        expect(() => assertImagePPTAssetImpact(project, "asset", bindInput, bindImpact)).not.toThrow();
        expect(imagePPTAssetImpactCounts(bindImpact).changed).toBe(2);
        expect(() => assertImagePPTAssetImpact(project, "asset", { ...input, expectedRevision: 5 }, impact)).toThrow();
        expect(() => assertImagePPTAssetImpact(project, "asset", { ...input, pageIds: [] }, impact)).toThrow();
        expect(() => assertImagePPTAssetImpact(project, "asset", { ...input, pageIds: ["a", "a"] }, impact)).toThrow();
        expect(() => assertImagePPTAssetImpact(project, "asset", { ...input, pageIds: ["foreign"] }, impact)).toThrow();
        expect(() => assertImagePPTAssetImpact(project, "asset", input, { ...impact, projectId: "other" })).toThrow();
        expect(() => assertImagePPTAssetImpact(project, "asset", input, { ...impact, assetId: "other" })).toThrow();
        expect(() => assertImagePPTAssetImpact(project, "asset", input, { ...impact, changedPageIds: ["a", "b", "c"] })).toThrow();
        expect(() => assertImagePPTAssetImpact(project, "asset", input, { ...impact, pages: impact.pages.map((row) => (row.pageId === "a" ? { ...row, targetVersionId: "v3" } : row)) })).toThrow();
        expect(() => assertImagePPTAssetImpact(project, "asset", input, { ...impact, pages: impact.pages.map((row) => (row.pageId === "c" ? { ...row, status: "changed" } : row)) })).toThrow();
        expect(() => assertImagePPTAssetImpact(project, "asset", input, { ...impact, pages: impact.pages.map((row) => (row.pageId === "a" ? { ...row, willBeStale: "false" } : row)) } as unknown as ImagePPTAssetImpact)).toThrow();
        expect(() => assertImagePPTAssetImpact(project, "asset", input, { ...impact, pages: impact.pages.map((row) => (row.pageId === "c" ? { ...row, willBeStale: true } : row)) })).toThrow();
        expect(() => assertImagePPTAssetImpact(project, "asset", { ...input, mode: "other" } as typeof input, impact)).toThrow();
    });
});
