import { describe, expect, test } from "bun:test";
import { blankImagePPTPage, imagePPTDocument, type ImagePPTGeneration, type ImagePPTPage, type ImagePPTProject, type ImagePPTVersion } from "../src/services/api/image-ppt";
import { IMAGE_PPT_STAGES, imagePPTNextAction, summarizeImagePPTWorkflow } from "../src/services/image-ppt-workflow";

const version = (id: string, hash = "h", adopted = false): ImagePPTVersion => ({
    id,
    pageId: "a",
    generationId: "g",
    taskId: "t",
    resourceId: "r-" + id,
    url: "",
    width: 1600,
    height: 900,
    inputHash: hash,
    stale: hash !== "h",
    adopted,
    createdAt: "2026-01-01",
});
const page = (id: string): ImagePPTPage => ({ ...blankImagePPTPage(), id, content: "正文", revision: 1, inputHash: "h", adoptedVersionId: "", stale: false, versions: [] });
const job = (id: string, status: string, proposal = ""): ImagePPTGeneration => ({
    id,
    status,
    proposal,
    taskId: id,
    pageId: "a",
    purpose: "image",
    progress: 0,
    stage: "",
    error: "",
    revision: 1,
    inputHash: "h",
    versionIds: [],
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
});
const project = (): ImagePPTProject => ({ id: "p", title: "演示", aspectRatio: "16:9", outline: "主题", style: "", referenceResourceIds: [], pages: [page("a"), page("b")], generations: [], revision: 1, createdAt: "", updatedAt: "" });

describe("image PPT workflow summaries", () => {
    test("guides a topic draft through planning and an explicit outline review", () => {
        const saved = { ...project(), pages: [] };
        const draft = imagePPTDocument(saved);
        const next = () => imagePPTNextAction(draft, saved, "", [], false);
        expect(next().kind).toBe("plan");
        saved.generations = [{ ...job("outline", "running"), pageId: "", purpose: "outline" }];
        expect(next().kind).toBe("tasks");
        saved.generations[0] = { ...saved.generations[0], status: "succeeded", proposal: "draft outline" };
        expect(next().kind).toBe("proposal");
        expect(imagePPTNextAction(draft, saved, "", [], true).kind).toBe("save");
    });
    test("opens a current candidate before older failure records and advances only after adoption", () => {
        const saved = project();
        const draft = imagePPTDocument(saved);
        const next = (ready: string[] = []) => imagePPTNextAction(draft, saved, "a", ready, false);
        expect(next()).toMatchObject({ kind: "generate", pageId: "a", sample: true });
        saved.generations = [job("failed", "failed"), job("running", "running")];
        expect(next().kind).toBe("tasks");
        saved.generations[1].status = "succeeded";
        saved.pages[0].versions = [version("old", "old"), version("current")];
        expect(next()).toMatchObject({ kind: "compare", pageId: "a", versionId: "current" });
        saved.pages[0].adoptedVersionId = "current";
        expect(next(["a"])).toMatchObject({ kind: "generate", pageId: "b", sample: false });
        expect(next(["a", "b"]).kind).toBe("export");
    });
    test("a blank starter page prompts for content", () => {
        const saved = project();
        saved.pages[0].content = "";
        expect(imagePPTNextAction(imagePPTDocument(saved), saved, "a", [], false)).toMatchObject({ kind: "edit", pageId: "a" });
    });
    test("exposes document and reference editing stages without an extra review or export page", () => {
        const saved = project();
        const draft = imagePPTDocument(saved);
        const before = JSON.stringify({ draft, saved, activeId: "b", selectedIds: ["a"] });
        expect(IMAGE_PPT_STAGES.map((stage) => stage.label)).toEqual(["输入", "大纲", "参考元素", "文稿"]);
        expect(summarizeImagePPTWorkflow(draft, saved).assetBoundPages).toBe(0);
        expect(JSON.stringify({ draft, saved, activeId: "b", selectedIds: ["a"] })).toBe(before);
    });
    test("valid adopted images remain locally ready with new candidates, pending tasks, and failed records", () => {
        const saved = project();
        saved.pages[0].versions = [version("adopted", "h", true), version("candidate"), version("old", "old")];
        saved.pages[0].adoptedVersionId = "adopted";
        saved.generations = [job("pending", "running"), job("failed", "failed"), job("proposal", "succeeded", "proposal")];
        const summary = summarizeImagePPTWorkflow(imagePPTDocument(saved), saved);
        expect(summary.readyPageIds).toEqual(["a"]);
        expect(summary.adoptedPages).toBe(1);
        expect(summary.currentCandidates).toBe(1);
        expect(summary.oldCandidates).toBe(1);
        expect([summary.pendingTasks, summary.failedTasks, summary.proposals]).toEqual([1, 1, 1]);
    });
    test("draft input changes and exact unreadable evidence affect readiness while notes do not", () => {
        const saved = project();
        saved.pages[0].versions = [version("adopted", "h", true), version("candidate")];
        saved.pages[0].adoptedVersionId = "adopted";
        const draft = imagePPTDocument(saved);
        draft.pages[0].notes = "只改备注";
        expect(summarizeImagePPTWorkflow(draft, saved).readyPageIds).toEqual(["a"]);
        const failure = { projectId: "p", revision: 1, pageId: "a", versionId: "adopted", resourceId: "r-adopted" };
        expect(summarizeImagePPTWorkflow(draft, saved, [failure]).readyPageIds).toEqual([]);
        expect(summarizeImagePPTWorkflow(draft, saved, [{ ...failure, revision: 0 }]).readyPageIds).toEqual(["a"]);
        draft.pages[0].assetRefs = [{ assetId: "asset", versionId: "v2" }];
        const summary = summarizeImagePPTWorkflow(draft, saved);
        expect(summary.readyPageIds).toEqual([]);
        expect([summary.stalePages, summary.currentCandidates, summary.oldCandidates, summary.assetBoundPages]).toEqual([1, 0, 1, 1]);
    });
});
