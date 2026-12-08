import { describe, expect, test } from "bun:test";
import { blankImagePPTPage, imagePPTCandidateCurrent, type ImagePPTExportManifest, type ImagePPTExportPreflight, type ImagePPTGeneration, type ImagePPTPage, type ImagePPTProject, type ImagePPTVersion } from "../src/services/api/image-ppt";
import {
    assertImagePPTExportIdentity,
    changeImagePPTPages,
    imagePPTPageStates,
    imagePPTDraftInputChanged,
    imagePPTPreflightKey,
    withImagePPTClientResourceIssues,
    selectImagePPTVisible,
    imagePPTAdoptedResource,
    completeImagePPTResourceRetry,
    type ImagePPTEditorState,
} from "../src/services/image-ppt-editor";

function state(ids = ["a", "b", "c", "d"]): ImagePPTEditorState {
    return {
        document: { title: "草稿", aspectRatio: "16:9", outline: "", style: "", referenceResourceIds: [], pages: ids.map((id) => ({ ...blankImagePPTPage(), id, title: id, referenceResourceIds: ["ref"] })) },
        activeId: ids[1] || ids[0] || "",
        selectedIds: ids.slice(0, 2),
    };
}
const pageIds = (value: ImagePPTEditorState) => value.document.pages.map((page) => page.id);

describe("image PPT structural draft safety", () => {
    test("inserts before and after exact page without losing selection or mutating source", () => {
        const before = state();
        const front = changeImagePPTPages(before, { type: "insert", pageId: "b", position: "before" });
        const back = changeImagePPTPages(before, { type: "insert", pageId: "b", position: "after" });
        expect(pageIds(front)).toEqual(["a", front.activeId, "b", "c", "d"]);
        expect(pageIds(back)).toEqual(["a", "b", back.activeId, "c", "d"]);
        expect(front.selectedIds).toEqual(["a", "b"]);
        expect(pageIds(before)).toEqual(["a", "b", "c", "d"]);
    });
    test("copies only editable fields with a new ID and an independent reference array", () => {
        const source = state();
        Object.assign(source.document.pages[1], { versions: ["candidate"], adoptedVersionId: "adopted", taskId: "task", inputHash: "hash", revision: 4, quoteId: "quote" });
        const result = changeImagePPTPages(source, { type: "copy", pageId: "b" });
        const copy = result.document.pages[2];
        expect(result.activeId).toBe(copy.id);
        expect(copy.id).not.toBe("b");
        expect(Object.keys(copy).sort()).toEqual(["id", "title", "content", "notes", "description", "style", "referenceResourceIds"].sort());
        expect(copy.title).toBe("b");
        expect(JSON.stringify(copy)).not.toMatch(/candidate|adopted|taskId|inputHash|revision|quoteId/);
        copy.referenceResourceIds.push("new");
        expect(source.document.pages[1].referenceResourceIds).toEqual(["ref"]);
        expect(result.selectedIds).toEqual(source.selectedIds);
    });
    test("moves to final one-based position in either direction preserving identities", () => {
        const before = state();
        const back = changeImagePPTPages(before, { type: "move", pageId: "b", position: 4 });
        expect(pageIds(back)).toEqual(["a", "c", "d", "b"]);
        expect(back.activeId).toBe("b");
        expect(back.selectedIds).toEqual(["a", "b"]);
        expect(pageIds(changeImagePPTPages(back, { type: "move", pageId: "b", position: 1 }))).toEqual(["b", "a", "c", "d"]);
        for (const position of [0, 5, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => changeImagePPTPages(before, { type: "move", pageId: "b", position })).toThrow();
        expect(pageIds(before)).toEqual(["a", "b", "c", "d"]);
    });
    test("deletes active page to first surviving original successor, then predecessor", () => {
        const before = state();
        const next = changeImagePPTPages(before, { type: "delete", pageIds: ["b", "c"] });
        expect(pageIds(next)).toEqual(["a", "d"]);
        expect(next.activeId).toBe("d");
        expect(next.selectedIds).toEqual(["a"]);
        expect(changeImagePPTPages(before, { type: "delete", pageIds: ["b", "c", "d"] }).activeId).toBe("a");
        expect(changeImagePPTPages(before, { type: "delete", pageIds: ["a", "d"] }).activeId).toBe("b");
    });
    test("permits empty drafts and first insertion, rejects overflow without truncation", () => {
        const before = state();
        const empty = changeImagePPTPages(before, { type: "delete", pageIds: pageIds(before) });
        expect(empty.document.pages).toEqual([]);
        expect(empty.activeId).toBe("");
        expect(empty.selectedIds).toEqual([]);
        const first = changeImagePPTPages(empty, { type: "insert", position: "before" });
        expect(first.document.pages).toHaveLength(1);
        expect(first.activeId).toBe(first.document.pages[0].id);
        const full = state(Array.from({ length: 80 }, (_, index) => String(index)));
        for (const action of [
            { type: "insert", pageId: "0", position: "after" },
            { type: "copy", pageId: "0" },
        ] as const)
            expect(() => changeImagePPTPages(full, action)).toThrow("80");
        expect(full.document.pages).toHaveLength(80);
        const duplicate = state(["same", "same"]);
        expect(() => changeImagePPTPages(duplicate, { type: "delete", pageIds: ["same"] })).toThrow();
    });
    test("selecting and deselecting filtered results keeps hidden selections", () => {
        expect(selectImagePPTVisible(["hidden", "a"], ["a", "b"], true)).toEqual(["hidden", "a", "b"]);
        expect(selectImagePPTVisible(["hidden", "a", "b"], ["a", "b"], false)).toEqual(["hidden"]);
    });
});

function savedProject() {
    const draft = state(["a"]).document;
    const adopted = { id: "adopted", pageId: "a", inputHash: "current", resourceId: "image", stale: false } as ImagePPTVersion;
    const page: ImagePPTPage = { ...draft.pages[0], revision: 1, inputHash: "current", adoptedVersionId: adopted.id, stale: false, versions: [adopted] };
    const project = { ...draft, id: "project", revision: 2, pages: [page], generations: [] } as ImagePPTProject;
    return { draft, page, adopted, project };
}
describe("image PPT state evidence", () => {
    test("keeps old-only successful candidates discoverable without making them adoptable", () => {
        const { draft, page, adopted, project } = savedProject();
        page.adoptedVersionId = "";
        page.versions = [{ ...adopted, id: "old", inputHash: "previous" }];
        const states = imagePPTPageStates(draft.pages[0], project, draft);
        expect(states).toContain("candidate_not_adopted");
        expect(states).not.toContain("not_generated");
        expect(states).not.toContain("resource_unreadable");
        expect(imagePPTCandidateCurrent(page, page.versions[0])).toBe(false);
        page.versions.push({ ...adopted, id: "new" });
        expect(imagePPTPageStates(draft.pages[0], project, draft)).toContain("candidate_not_adopted");
        expect(imagePPTDraftInputChanged(draft.pages[0], project, draft)).toBe(false);
        draft.pages[0].notes = "notes do not change input";
        expect(imagePPTDraftInputChanged(draft.pages[0], project, draft)).toBe(false);
        draft.pages[0].content = "unsaved new input";
        expect(imagePPTDraftInputChanged(draft.pages[0], project, draft)).toBe(true);
        expect(imagePPTPageStates(draft.pages[0], project, draft)).toContain("candidate_not_adopted");
        page.versions = [];
        expect(imagePPTPageStates(draft.pages[0], project, draft)).toContain("not_generated");
        expect(imagePPTPageStates(draft.pages[0], project, draft)).not.toContain("candidate_not_adopted");
    });
    test("keeps current adoption exportable when successful old candidates remain", () => {
        const { draft, page, adopted, project } = savedProject();
        expect(imagePPTPageStates(draft.pages[0], project, draft)).not.toContain("candidate_not_adopted");
        page.versions.push({ ...adopted, id: "old", inputHash: "previous" });
        expect(imagePPTPageStates(draft.pages[0], project, draft)).toContain("candidate_not_adopted");
        expect(imagePPTPageStates(draft.pages[0], project, draft)).not.toContain("adopted_stale");
        const checked: ImagePPTExportPreflight = {
            projectId: project.id,
            revision: project.revision,
            pageIds: [page.id],
            allowStale: false,
            canExport: true,
            adoptedVersions: [{ pageId: page.id, versionId: adopted.id, resourceId: adopted.resourceId }],
            issues: [],
        };
        expect(withImagePPTClientResourceIssues(checked, project, []).canExport).toBe(true);
    });
    test("allows overlapping task and candidate states and requires resource-specific failure evidence", () => {
        const { draft, page, adopted, project } = savedProject();
        page.versions.push({ ...adopted, id: "candidate" });
        project.generations = [
            { pageId: "a", purpose: "image", status: "failed", createdAt: "2026-12-01T12:00:00Z" },
            { pageId: "a", purpose: "image", status: "running", createdAt: "2026-12-01T11:00:00Z" },
        ] as ImagePPTGeneration[];
        expect(imagePPTPageStates(draft.pages[0], project, draft)).toEqual(["generating", "failed", "candidate_not_adopted"]);
        expect(imagePPTPageStates(draft.pages[0], project, draft, [{ projectId: project.id, revision: project.revision, pageId: page.id, versionId: adopted.id, resourceId: "other" }])).not.toContain("resource_unreadable");
        expect(imagePPTPageStates(draft.pages[0], project, draft, [{ projectId: project.id, revision: project.revision, pageId: page.id, versionId: adopted.id, resourceId: "image" }])).toContain("resource_unreadable");
        draft.pages[0].notes = "notes only";
        expect(imagePPTPageStates(draft.pages[0], project, draft)).not.toContain("adopted_stale");
        draft.style = "changed global style";
        expect(imagePPTPageStates(draft.pages[0], project, draft)).toContain("adopted_stale");
    });
    test("ignores candidate, previous revision and previous adopted identity failures during preflight", () => {
        const { draft, page, adopted, project } = savedProject();
        page.versions.push({ ...adopted, id: "candidate", resourceId: "candidate-resource" });
        project.generations = [{ pageId: page.id, purpose: "image", status: "failed", createdAt: "2026-12-01" }] as ImagePPTGeneration[];
        const checked: ImagePPTExportPreflight = {
            projectId: project.id,
            revision: project.revision,
            pageIds: [page.id],
            allowStale: false,
            canExport: true,
            adoptedVersions: [{ pageId: page.id, versionId: adopted.id, resourceId: adopted.resourceId }],
            issues: [{ pageId: page.id, pageNumber: 1, issueCode: "image_ppt_export_generation_failed", blocking: false, message: "最近任务失败，有效采用图保留" }],
        };
        const failure = { projectId: project.id, revision: project.revision, pageId: page.id, versionId: adopted.id, resourceId: adopted.resourceId };
        for (const ignored of [
            { ...failure, versionId: "candidate", resourceId: "candidate-resource" },
            { ...failure, revision: project.revision - 1 },
            { ...failure, projectId: "other" },
            { ...failure, pageId: "new-copy" },
        ]) {
            expect(imagePPTPageStates(draft.pages[0], project, draft, [ignored])).not.toContain("resource_unreadable");
            expect(withImagePPTClientResourceIssues(checked, project, [ignored]).canExport).toBe(true);
        }
        const stopped = withImagePPTClientResourceIssues(checked, project, [failure]);
        expect(stopped.canExport).toBe(false);
        expect(stopped.issues.at(-1)).toMatchObject({ pageId: page.id, pageNumber: 1, issueCode: "image_ppt_export_resource_unreadable", blocking: true });
        expect(withImagePPTClientResourceIssues(checked, { ...project, revision: project.revision + 1 }, [failure]).canExport).toBe(true);
    });
});

describe("adopted image verified recovery", () => {
    test("clears only the current failed identity after the latest full decode succeeds", () => {
        const { draft, page, project } = savedProject();
        const identity = imagePPTAdoptedResource(project, page.id)!;
        const attempt = { ...identity, attemptId: "retry-2" };
        const other = { ...identity, resourceId: "other-resource" };
        const failures = [identity, other];
        expect(imagePPTPageStates(draft.pages[0], project, draft, failures)).toContain("resource_unreadable");
        const recovered = completeImagePPTResourceRetry(project, failures, attempt, attempt, true);
        expect(recovered).toEqual([other]);
        expect(failures).toEqual([identity, other]);
        expect(imagePPTPageStates(draft.pages[0], project, draft, recovered)).not.toContain("resource_unreadable");
        const checked: ImagePPTExportPreflight = {
            projectId: project.id,
            revision: project.revision,
            pageIds: [page.id],
            allowStale: false,
            canExport: true,
            adoptedVersions: [{ pageId: page.id, versionId: identity.versionId, resourceId: identity.resourceId }],
            issues: [],
        };
        expect(withImagePPTClientResourceIssues(checked, project, failures).canExport).toBe(false);
        expect(withImagePPTClientResourceIssues(checked, project, recovered).canExport).toBe(true);
    });
    test("keeps pending, failed or invalidated retries blocked", () => {
        const { draft, page, project } = savedProject();
        const identity = imagePPTAdoptedResource(project, page.id)!;
        const attempt = { ...identity, attemptId: "retry-2" };
        const failures = [identity];
        for (const after of [completeImagePPTResourceRetry(project, failures, attempt, attempt, false), completeImagePPTResourceRetry(project, failures, null, attempt, true)]) {
            expect(after).toBe(failures);
            expect(imagePPTPageStates(draft.pages[0], project, draft, after)).toContain("resource_unreadable");
        }
    });
    test("rejects late attempts, candidates and every changed adopted identity component", () => {
        const { page, adopted, project } = savedProject();
        page.versions.push({ ...adopted, id: "candidate", resourceId: "candidate-resource" });
        const identity = imagePPTAdoptedResource(project, page.id)!;
        const current = { ...identity, attemptId: "retry-2" };
        const failures = [identity];
        expect(completeImagePPTResourceRetry(project, failures, current, { ...current, attemptId: "retry-1" }, true)).toBe(failures);
        for (const changed of [{ projectId: "other" }, { revision: identity.revision - 1 }, { pageId: "copied-page" }, { versionId: "candidate", resourceId: "candidate-resource" }, { resourceId: "other-resource" }]) {
            const attempt = { ...current, ...changed };
            expect(completeImagePPTResourceRetry(project, failures, attempt, attempt, true)).toBe(failures);
        }
        expect(completeImagePPTResourceRetry({ ...project, revision: project.revision + 1 }, failures, current, current, true)).toBe(failures);
        expect(completeImagePPTResourceRetry({ ...project, pages: [{ ...page, adoptedVersionId: "candidate" }] }, failures, current, current, true)).toBe(failures);
        expect(completeImagePPTResourceRetry({ ...project, pages: [] }, failures, current, current, true)).toBe(failures);
        expect(completeImagePPTResourceRetry(project, failures, { ...current, resourceId: "other-resource" }, current, true)).toBe(failures);
    });
});

const manifest: ImagePPTExportManifest = {
    id: "manifest",
    projectId: "p",
    revision: 3,
    title: "稿",
    aspectRatio: "16:9",
    createdAt: "",
    pages: ["a", "b"].map((pageId, order) => ({ pageId, versionId: "v-" + pageId, resourceId: "r-" + pageId, order, title: pageId, notes: "", width: 1, height: 1, url: "" })),
};
const report: ImagePPTExportPreflight = {
    projectId: "p",
    revision: 3,
    pageIds: ["a", "b"],
    allowStale: false,
    canExport: true,
    adoptedVersions: manifest.pages.map(({ pageId, versionId, resourceId }) => ({ pageId, versionId, resourceId })),
    issues: [{ pageId: "a", pageNumber: 1, issueCode: "image_ppt_export_generation_in_progress", blocking: false, message: "已有可用采用图" }],
};
describe("image PPT frozen export identity", () => {
    test("binds project, revision, ordered scope and explicit old-image permission", () => {
        const key = imagePPTPreflightKey("p", 3, ["a", "b"], false);
        for (const other of [
            imagePPTPreflightKey("q", 3, ["a", "b"], false),
            imagePPTPreflightKey("p", 4, ["a", "b"], false),
            imagePPTPreflightKey("p", 3, ["b", "a"], false),
            imagePPTPreflightKey("p", 3, [], false),
            imagePPTPreflightKey("p", 3, ["a", "b"], true),
        ])
            expect(other).not.toBe(key);
    });
    test("permits warnings with valid adopted images and rejects changed scope/version/resource", () => {
        expect(() => assertImagePPTExportIdentity(manifest, report)).not.toThrow();
        for (const invalid of [
            { projectId: "other" },
            { revision: 4 },
            { pages: [manifest.pages[1], manifest.pages[0]] },
            { pages: [manifest.pages[0]] },
            { pages: [{ ...manifest.pages[0], versionId: "late" }, manifest.pages[1]] },
            { pages: [{ ...manifest.pages[0], resourceId: "wrong" }, manifest.pages[1]] },
        ])
            expect(() => assertImagePPTExportIdentity({ ...manifest, ...invalid }, report)).toThrow();
        expect(() => assertImagePPTExportIdentity(manifest, { ...report, canExport: false })).toThrow();
        expect(() => assertImagePPTExportIdentity(manifest, { ...report, pageIds: [] })).toThrow();
        expect(() => assertImagePPTExportIdentity(manifest, { ...report, issues: [{ ...report.issues[0], blocking: true }] })).toThrow();
        expect(() => assertImagePPTExportIdentity(manifest, { ...report, adoptedVersions: [report.adoptedVersions[0], report.adoptedVersions[0]] })).toThrow();
    });
});
