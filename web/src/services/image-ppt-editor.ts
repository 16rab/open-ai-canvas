import { blankImagePPTPage, imagePPTCandidateCurrent, imagePPTPageDocument, imagePPTPending, type ImagePPTDocument, type ImagePPTPageDraft, type ImagePPTProject, type ImagePPTExportManifest, type ImagePPTExportPreflight } from "./api/image-ppt";

export const IMAGE_PPT_PAGE_LIMIT = 80;
export type ImagePPTResourceFailure = { projectId: string; revision: number; pageId: string; versionId: string; resourceId: string };
export type ImagePPTResourceRetry = ImagePPTResourceFailure & { attemptId: string };
export const imagePPTResourceKey = (identity: ImagePPTResourceFailure) => JSON.stringify([identity.projectId, identity.revision, identity.pageId, identity.versionId, identity.resourceId]);
export function imagePPTAdoptedResource(project: ImagePPTProject, pageId: string): ImagePPTResourceFailure | null {
    const page = project.pages.find((item) => item.id === pageId);
    const adopted = page?.versions.find((version) => version.id === page.adoptedVersionId);
    return adopted?.resourceId ? { projectId: project.id, revision: project.revision, pageId, versionId: adopted.id, resourceId: adopted.resourceId } : null;
}
export function completeImagePPTResourceRetry(project: ImagePPTProject, failures: ImagePPTResourceFailure[], latest: ImagePPTResourceRetry | null, attempt: ImagePPTResourceRetry, decoded: boolean): ImagePPTResourceFailure[] {
    const current = imagePPTAdoptedResource(project, attempt.pageId);
    if (!decoded || !latest || latest.attemptId !== attempt.attemptId || imagePPTResourceKey(latest) !== imagePPTResourceKey(attempt) || !current || imagePPTResourceKey(current) !== imagePPTResourceKey(attempt)) return failures;
    return failures.filter((failure) => imagePPTResourceKey(failure) !== imagePPTResourceKey(attempt));
}
export function imagePPTAdoptedUnreadable(pageId: string, project: ImagePPTProject, failures: readonly ImagePPTResourceFailure[]): boolean {
    const page = project.pages.find((item) => item.id === pageId);
    const adopted = page?.versions.find((version) => version.id === page.adoptedVersionId);
    return Boolean(adopted?.resourceId && failures.some((failure) => failure.projectId === project.id && failure.revision === project.revision && failure.pageId === pageId && failure.versionId === adopted.id && failure.resourceId === adopted.resourceId));
}
export type ImagePPTEditorState = { document: ImagePPTDocument; activeId: string; selectedIds: string[] };
export type ImagePPTPageAction = { type: "insert"; pageId?: string; position: "before" | "after" } | { type: "copy"; pageId: string } | { type: "move"; pageId: string; position: number } | { type: "delete"; pageIds: string[] };

export function changeImagePPTPages(state: ImagePPTEditorState, action: ImagePPTPageAction): ImagePPTEditorState {
    const original = state.document.pages;
    if (new Set(original.map((page) => page.id)).size !== original.length || original.some((page) => !page.id)) throw new Error("页面 ID 无效或重复，已保留草稿，请先解决冲突。");
    let pages = [...original];
    let activeId = state.activeId;
    if (action.type === "insert" || action.type === "copy") {
        if (pages.length >= IMAGE_PPT_PAGE_LIMIT) throw new Error("每稿最多 80 页；现有页面已保留，请先删除页面再添加或复制。");
        const index = action.pageId ? pages.findIndex((page) => page.id === action.pageId) : pages.length - 1;
        if (action.pageId && index < 0) throw new Error("目标页面已变化，请重新选择。");
        const source = pages[index];
        const page: ImagePPTPageDraft = action.type === "copy" ? { ...imagePPTPageDocument(source), id: crypto.randomUUID() } : blankImagePPTPage();
        if (pages.some((item) => item.id === page.id)) throw new Error("新页面 ID 重复，已保留草稿，请重试。");
        pages.splice(action.type === "insert" && action.position === "before" ? Math.max(0, index) : index + 1, 0, page);
        activeId = page.id;
    } else if (action.type === "move") {
        const index = pages.findIndex((page) => page.id === action.pageId);
        if (index < 0 || !Number.isInteger(action.position) || action.position < 1 || action.position > pages.length) throw new Error("请输入有效的最终页位。");
        const [page] = pages.splice(index, 1);
        pages.splice(action.position - 1, 0, page);
    } else {
        const removed = new Set(action.pageIds);
        const activeIndex = original.findIndex((page) => page.id === activeId);
        pages = pages.filter((page) => !removed.has(page.id));
        if (removed.has(activeId))
            activeId =
                original.slice(activeIndex + 1).find((page) => !removed.has(page.id))?.id ||
                original
                    .slice(0, activeIndex)
                    .reverse()
                    .find((page) => !removed.has(page.id))?.id ||
                "";
    }
    if (!pages.some((page) => page.id === activeId)) activeId = pages[0]?.id || "";
    return { document: { ...state.document, pages }, activeId, selectedIds: [...new Set(state.selectedIds)].filter((id) => pages.some((page) => page.id === id)) };
}

export function selectImagePPTVisible(selectedIds: string[], visibleIds: string[], checked: boolean): string[] {
    const visible = new Set(visibleIds);
    return checked ? [...new Set([...selectedIds, ...visibleIds])] : selectedIds.filter((id) => !visible.has(id));
}

export const IMAGE_PPT_FILTERS = ["not_generated", "generating", "failed", "candidate_not_adopted", "adopted_stale", "resource_unreadable"] as const;
export type ImagePPTFilter = (typeof IMAGE_PPT_FILTERS)[number];
export const IMAGE_PPT_STATUS_LABELS: Record<ImagePPTFilter, string> = { not_generated: "未生成", generating: "生成中", failed: "最近失败", candidate_not_adopted: "有候选待处理", adopted_stale: "需更新", resource_unreadable: "资源不可读" };

export function imagePPTDraftInputChanged(page: ImagePPTPageDraft, project: ImagePPTProject, document: ImagePPTDocument): boolean {
    const saved = project.pages.find((item) => item.id === page.id);
    return Boolean(
        saved &&
        JSON.stringify([
            page.title,
            page.content,
            page.conclusion || "",
            page.description,
            page.style,
            page.referenceResourceIds,
            page.assetRefs || [],
            page.originalAssetId || "",
            document.terminology || "",
            document.plan?.objective?.trim() || "",
            document.plan?.coreMessage?.trim() || "",
            document.style,
            document.referenceResourceIds,
            document.aspectRatio,
        ]) !==
            JSON.stringify([
                saved.title,
                saved.content,
                saved.conclusion || "",
                saved.description,
                saved.style,
                saved.referenceResourceIds,
                saved.assetRefs || [],
                saved.originalAssetId || "",
                project.terminology || "",
                project.plan?.objective?.trim() || "",
                project.plan?.coreMessage?.trim() || "",
                project.style,
                project.referenceResourceIds,
                project.aspectRatio,
            ]),
    );
}

export function imagePPTPageStates(page: ImagePPTPageDraft, project: ImagePPTProject, document: ImagePPTDocument, resourceFailures: readonly ImagePPTResourceFailure[] = []): ImagePPTFilter[] {
    const saved = project.pages.find((item) => item.id === page.id);
    const versions = saved?.versions || [];
    const adopted = versions.find((item) => item.id === saved?.adoptedVersionId);
    const jobs = project.generations.filter((item) => item.pageId === page.id && item.purpose === "image").sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const changed = imagePPTDraftInputChanged(page, project, document);
    return IMAGE_PPT_FILTERS.filter((status) => {
        if (status === "not_generated") return !versions.length;
        if (status === "generating") return jobs.some(imagePPTPending);
        if (status === "failed") return jobs[0]?.status === "failed";
        if (status === "candidate_not_adopted") return Boolean(saved && versions.some((version) => version.id !== saved.adoptedVersionId && version.resourceId));
        if (status === "adopted_stale") return Boolean(adopted && (changed || saved?.stale || !imagePPTCandidateCurrent(saved!, adopted)));
        return imagePPTAdoptedUnreadable(page.id, project, resourceFailures);
    });
}

export function imagePPTPreflightKey(projectId: string, revision: number, pageIds: string[], allowStale: boolean): string {
    return JSON.stringify([projectId, revision, pageIds, allowStale]);
}

export function withImagePPTClientResourceIssues(report: ImagePPTExportPreflight, project: ImagePPTProject, failures: readonly ImagePPTResourceFailure[]): ImagePPTExportPreflight {
    const issues = project.pages.flatMap((page, index) =>
        report.pageIds.includes(page.id) && imagePPTAdoptedUnreadable(page.id, project, failures)
            ? [{ pageId: page.id, pageNumber: index + 1, issueCode: "image_ppt_export_resource_unreadable", blocking: true, message: "客户端读取或完整解码此采用图片失败，请重新读取或更换采用图片。" }]
            : [],
    );
    return issues.length ? { ...report, canExport: false, issues: [...report.issues, ...issues].sort((a, b) => a.pageNumber - b.pageNumber) } : report;
}

export function assertImagePPTExportIdentity(manifest: ImagePPTExportManifest, report: ImagePPTExportPreflight): void {
    if (
        !report.canExport ||
        report.issues.some((issue) => issue.blocking) ||
        !report.pageIds.length ||
        new Set(report.pageIds).size !== report.pageIds.length ||
        report.adoptedVersions.length !== report.pageIds.length ||
        new Set(report.adoptedVersions.map((version) => version.pageId)).size !== report.pageIds.length ||
        manifest.projectId !== report.projectId ||
        manifest.revision !== report.revision ||
        manifest.pages.length !== report.pageIds.length ||
        manifest.pages.some((page, index) => page.pageId !== report.pageIds[index] || !report.adoptedVersions.some((version) => version.pageId === page.pageId && version.versionId === page.versionId && version.resourceId === page.resourceId))
    ) {
        throw new Error("导出清单与已确认页面或采用图片不一致，已停止下载。");
    }
}
