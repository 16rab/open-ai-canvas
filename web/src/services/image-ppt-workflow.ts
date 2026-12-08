import { imagePPTCandidateCurrent, imagePPTPending, type ImagePPTDocument, type ImagePPTProject } from "./api/image-ppt";
import { imagePPTAdoptedUnreadable, imagePPTDraftInputChanged, type ImagePPTResourceFailure } from "./image-ppt-editor";
import { imagePPTHasPlanningInput } from "./image-ppt-project-documents";

export const IMAGE_PPT_STAGES = [
    { id: "input", label: "输入", description: "填写主题、导入资料并设置全局视觉风格。修改会自动保存。" },
    { id: "outline", label: "大纲", description: "检查逐页内容，或对主题要求获取文本提案；比较并确认后才写入草稿。" },
    { id: "assets", label: "参考元素", description: "把 Logo、产品、人物等元素的图片版本固定到指定页面。" },
    { id: "pages", label: "文稿", description: "逐页编辑、生成和采用画面，准备好后可直接导出。" },
] as const;
export type ImagePPTStage = (typeof IMAGE_PPT_STAGES)[number]["id"];

export function imagePPTNextAction(draft: ImagePPTDocument, project: ImagePPTProject, activeId: string, readyPageIds: readonly string[], dirty: boolean, failures: readonly ImagePPTResourceFailure[] = []) {
    if (dirty) return { kind: "save" } as const;
    if (!draft.pages.length) {
        const outline = project.generations.findLast((job) => job.purpose === "outline");
        if (outline && imagePPTPending(outline)) return { kind: "tasks", task: outline } as const;
        if (outline?.status === "succeeded" && outline.proposal) return { kind: "proposal", task: outline } as const;
        return imagePPTHasPlanningInput(draft) ? ({ kind: "plan" } as const) : ({ kind: "add" } as const);
    }
    const unfinished = draft.pages.filter((page) => !readyPageIds.includes(page.id));
    const page = unfinished.find((item) => item.id === activeId) || unfinished[0];
    if (!page) return { kind: "export" } as const;
    const saved = project.pages.find((item) => item.id === page.id);
    const pageTarget = { pageId: page.id, pageNumber: draft.pages.indexOf(page) + 1 };
    if (saved && !imagePPTDraftInputChanged(page, project, draft)) {
        const candidate = imagePPTReviewCandidate(saved);
        if (candidate) return { kind: "compare", ...pageTarget, versionId: candidate.id } as const;
        if (imagePPTAdoptedUnreadable(page.id, project, failures)) return { kind: "recover", ...pageTarget } as const;
    }
    const imageJobs = project.generations.filter((job) => job.pageId === page.id && job.purpose === "image" && job.inputHash === saved?.inputHash);
    const pending = imageJobs.findLast((job) => imagePPTPending(job) || job.status === "unknown");
    if (pending) return { kind: "tasks", task: pending, ...pageTarget } as const;
    if (imageJobs.at(-1)?.status === "failed") return { kind: "retry", ...pageTarget } as const;
    const title = page.title.trim();
    if (!((title && title !== "新页面") || page.content.trim() || page.description.trim() || page.conclusion?.trim())) return { kind: "edit", ...pageTarget } as const;
    return { kind: "generate", ...pageTarget, sample: !project.pages.some((item) => item.adoptedVersionId) } as const;
}

export function imagePPTReviewCandidate(page: ImagePPTProject["pages"][number]) {
    return page.versions.findLast((version) => version.id !== page.adoptedVersionId && version.resourceId && imagePPTCandidateCurrent(page, version));
}

export function summarizeImagePPTWorkflow(document: ImagePPTDocument, project: ImagePPTProject, failures: readonly ImagePPTResourceFailure[] = []) {
    const summary = {
        pages: document.pages.length,
        contentPages: document.pages.filter((page) => page.content.trim()).length,
        assetBoundPages: document.pages.filter((page) => page.assetRefs?.length).length,
        adoptedPages: 0,
        stalePages: 0,
        unreadablePages: 0,
        currentCandidates: 0,
        oldCandidates: 0,
        readyPageIds: [] as string[],
        pendingTasks: project.generations.filter(imagePPTPending).length,
        failedTasks: project.generations.filter((task) => task.status === "failed").length,
        proposals: project.generations.filter((task) => task.proposal && !imagePPTPending(task)).length,
    };
    for (const page of document.pages) {
        const saved = project.pages.find((item) => item.id === page.id);
        const changed = imagePPTDraftInputChanged(page, project, document);
        const adopted = saved?.versions.find((version) => version.id === saved.adoptedVersionId);
        const unreadable = imagePPTAdoptedUnreadable(page.id, project, failures);
        if (unreadable) summary.unreadablePages += 1;
        if (saved && adopted?.resourceId) {
            summary.adoptedPages += 1;
            if (changed || saved.stale || !imagePPTCandidateCurrent(saved, adopted)) summary.stalePages += 1;
            else if (!unreadable) summary.readyPageIds.push(page.id);
        }
        for (const version of saved?.versions || []) {
            if (!version.resourceId || version.id === saved?.adoptedVersionId) continue;
            if (saved && !changed && imagePPTCandidateCurrent(saved, version)) summary.currentCandidates += 1;
            else summary.oldCandidates += 1;
        }
    }
    return summary;
}
