import { createCanvasNode } from "@/lib/canvas/canvas-project-domain";
import { imageNodeSizeFromRatio } from "@/lib/canvas/canvas-node-size";
import { assertCurrentUserSession, captureUserSession } from "@/lib/user-scope";
import { CanvasNodeType } from "@/types/canvas";
import { imagePPTCandidateCurrent, type ImagePPTProject } from "./api/image-ppt";
import { resolveResourceUrl, resourceStorageKey } from "./api/resources";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { ensureCanvasNodeAsset } from "./project-asset-sync";
import { ApiError } from "./api/request";
import { loadCanvasProjectForEditing, localSavedRemotePendingMessage, saveRemoteUserDataNow } from "./user-data-sync";

export const imagePPTRefineCanvasId = (projectId: string) => `ppt-${projectId}`;
export const imagePPTSourceNodeId = (versionId: string) => `ppt-source-${versionId}`;

export function imagePPTCanvasPageSource(page: ImagePPTProject["pages"][number]) {
    return page.versions.find((version) => version.id === page.adoptedVersionId && imagePPTCandidateCurrent(page, version));
}

export async function prepareImagePPTCanvasNode(projectId: string, page: ImagePPTProject["pages"][number], nodes: readonly ReturnType<typeof createCanvasNode>[], signal: AbortSignal) {
    const version = imagePPTCanvasPageSource(page);
    if (!version) throw new Error("请先在文稿中采用本页的有效图片。");
    const storageKey = resourceStorageKey(version.resourceId);
    const id = imagePPTSourceNodeId(version.id);
    const existing = nodes.find((node) => node.id === id);
    if (existing) {
        if (existing.metadata?.storageKey !== storageKey) throw new Error("原图节点已被替换，请删除该节点后重新投送。");
        return existing;
    }
    const x = nodes.reduce((right, node) => (node.parentId ? right : Math.max(right, node.position.x + node.width + 96)), 0);
    const source = {
        ...createCanvasNode(CanvasNodeType.Image, { x, y: 0 }, { storageKey, content: resolveResourceUrl(storageKey), status: "success", naturalWidth: version.width, naturalHeight: version.height }),
        ...imageNodeSizeFromRatio(`${version.width}x${version.height}`),
        id,
        title: page.title || "演示页面",
    };
    const { assetId } = await ensureCanvasNodeAsset({ canvasId: imagePPTRefineCanvasId(projectId), node: source, source: "canvas-manual", signal });
    signal.throwIfAborted();
    return { ...source, metadata: { ...source.metadata, assetId } };
}

export async function openImagePPTRefineCanvas(project: ImagePPTProject, pageId = "") {
    const session = captureUserSession();
    const id = imagePPTRefineCanvasId(project.id);
    try {
        await loadCanvasProjectForEditing(id);
    } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) throw error;
    }
    assertCurrentUserSession(session);
    const store = useCanvasStore.getState();
    const canvas = store.openProject(id);
    if (canvas?.projectId) throw new Error("无法打开对应的 PPT 精修画布。");
    if (!canvas) store.createDraftProject(`${project.title} · 精修画布`, id);
    const query = new URLSearchParams({ ppt: project.id });
    if (pageId) query.set("pptPage", pageId);
    return { path: `/canvas/${encodeURIComponent(id)}?${query}`, warning: "" };
}

export async function sendImagePPTPageToCanvas(project: ImagePPTProject, pageId: string) {
    const page = project.pages.find((item) => item.id === pageId);
    const version = page && imagePPTCanvasPageSource(page);
    const session = captureUserSession();
    const opened = await openImagePPTRefineCanvas(project, page?.id);
    if (!page || !version) return opened;
    assertCurrentUserSession(session);
    const id = imagePPTRefineCanvasId(project.id);
    const store = useCanvasStore.getState();
    const canvas = store.openProject(id);
    if (!canvas) throw new Error("无法打开对应的 PPT 精修画布。");
    const source = await prepareImagePPTCanvasNode(project.id, page, canvas.nodes, session.signal);
    assertCurrentUserSession(session);
    const nodeId = source.id;
    const latest = store.openProject(id);
    if (!latest) throw new Error("精修画布已关闭，请重新打开。");
    let warning = "";
    if (!latest.nodes.some((item) => item.id === nodeId)) {
        store.updateProject(id, { nodes: [...latest.nodes, source] });
        store.materializeDraft(id);
        try {
            await saveRemoteUserDataNow(id);
        } catch (error) {
            assertCurrentUserSession(session);
            warning = localSavedRemotePendingMessage("页面已投送到本机画布", error);
        }
    }
    assertCurrentUserSession(session);
    const query = new URLSearchParams({ ppt: project.id, pptPage: pageId, pptBase: version.id, pptFocus: nodeId });
    return { path: `/canvas/${encodeURIComponent(id)}?${query}`, warning };
}
