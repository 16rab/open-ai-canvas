import { http } from "./request";
import type { CreateTaskInput } from "./task-center";
import type { ImagePPTAspectRatio } from "../image-ppt-aspect-ratio";

export type ImagePPTPurpose = "image" | "outline" | "description" | "assets" | "review" | "rewrite" | "insert" | "element_prompt" | "element_image" | "region_image";
export type ImagePPTAssetRef = { assetId: string; versionId: string; usage?: "background" };
export type ImagePPTAssetNeed = { title: string; prompt: string };
export type ImagePPTPlan = { objective?: string; coreMessage?: string };
export type ImagePPTOutlineAsset = ImagePPTAssetNeed & { assetId?: string; usage?: "appearance" | "background" | "original" };
export type ImagePPTElementDraft = ImagePPTAssetNeed & { id: string; description?: string };
export type ImagePPTSourceLocation = { number: number; offset: number };
export type ImagePPTCitation = { documentId: string; location: number };
export type ImagePPTSourceDocument = {
    id: string;
    title: string;
    fileName: string;
    mimeType: string;
    text: string;
    resourceId: string;
    excludeFromPlanning?: boolean;
    pageLocations?: ImagePPTSourceLocation[];
};
export type ImagePPTAssetCategory = "logo" | "product" | "character" | "background" | "style" | "other";
export type ImagePPTAssetVersion = { id: string; version: number; resourceId: string; url: string; width: number; height: number; note: string; createdAt: string };
export type ImagePPTAsset = {
    prompt?: string;
    id: string;
    title: string;
    kind: "image";
    category: ImagePPTAssetCategory;
    note: string;
    latestVersionId: string;
    versions: ImagePPTAssetVersion[];
    usages: Array<{ pageId: string; pageNumber: number; versionId: string }>;
    createdAt: string;
    updatedAt: string;
};
export type ImagePPTAssetCatalog = { projectId: string; revision: number; catalogRevision: string; assets: ImagePPTAsset[] };
export type ImagePPTAssetInput = { expectedCatalogRevision: string; title: string; kind: "image"; category: ImagePPTAssetCategory; note: string; prompt?: string; resourceId: string };
export type ImagePPTAssetApplyInput = { expectedRevision: number; versionId: string; pageIds: string[]; mode: "bind" | "switch" };
export type ImagePPTAssetImpact = {
    projectId: string;
    revision: number;
    assetId: string;
    versionId: string;
    mode: "bind" | "switch";
    pageIds: string[];
    changedPageIds: string[];
    pages: Array<{ pageId: string; pageNumber: number; currentVersionId: string; targetVersionId: string; status: "changed" | "alreadyTarget" | "unselected" | "skipped"; willBeStale: boolean }>;
};
export type ImagePPTPageDraft = {
    id: string;
    title: string;
    content: string;
    conclusion?: string;
    storyLink?: string;
    notes: string;
    description: string;
    style: string;
    referenceResourceIds: string[];
    assetRefs?: ImagePPTAssetRef[];
    assetNeeds?: ImagePPTAssetNeed[];
    originalAssetId?: string;
    evidence?: string;
    sourceCitations?: ImagePPTCitation[];
};
export type ImagePPTDocument = {
    title: string;
    aspectRatio: ImagePPTAspectRatio;
    outline: string;
    style: string;
    referenceResourceIds: string[];
    pages: ImagePPTPageDraft[];
    projectAssets?: ImagePPTAssetRef[];
    elementDrafts?: ImagePPTElementDraft[];
    terminology?: string;
    plan?: ImagePPTPlan;
    sourceDocuments?: ImagePPTSourceDocument[];
};
export type ImagePPTVersion = {
    canvasSource?: { canvasId: string; nodeId: string };
    id: string;
    pageId: string;
    generationId: string;
    taskId: string;
    resourceId: string;
    url: string;
    width: number;
    height: number;
    inputHash: string;
    stale: boolean;
    adopted: boolean;
    createdAt: string;
};
export type ImagePPTGeneration = {
    elementKey?: string;
    resourceId?: string;
    id: string;
    taskId: string;
    pageId: string;
    purpose: ImagePPTPurpose;
    status: string;
    progress: number;
    stage: string;
    error: string;
    revision: number;
    inputHash: string;
    versionIds: string[];
    proposal: string;
    createdAt: string;
    updatedAt: string;
};
export type ImagePPTPage = ImagePPTPageDraft & {
    revision: number;
    inputHash: string;
    adoptedVersionId: string;
    stale: boolean;
    versions: ImagePPTVersion[];
};
export type ImagePPTProject = Omit<ImagePPTDocument, "pages"> & {
    id: string;
    revision: number;
    createdAt: string;
    updatedAt: string;
    pages: ImagePPTPage[];
    generations: ImagePPTGeneration[];
};
export type ImagePPTSummary = {
    id: string;
    title: string;
    revision: number;
    aspectRatio: ImagePPTAspectRatio;
    pageCount: number;
    currentAdopted?: number;
    coverResourceId: string;
    createdAt: string;
    updatedAt: string;
};
export type ImagePPTQuote = {
    id: string;
    projectId: string;
    pageId?: string;
    purpose: ImagePPTPurpose;
    revision: number;
    inputHash: string;
    model: string;
    billingMode: string;
    quantity: number;
    amountMicrocredits: number;
    maxChargeMicrocredits: number;
    estimated: boolean;
    expiresAt: string;
    options: Record<string, string | number | boolean | null>;
};
export type ImagePPTExportManifest = {
    id: string;
    projectId: string;
    revision: number;
    title: string;
    aspectRatio: ImagePPTAspectRatio;
    createdAt: string;
    pages: Array<{ pageId: string; versionId: string; resourceId: string; title: string; notes: string; order: number; width: number; height: number; url: string }>;
};

export type ImagePPTExportInput = { expectedRevision: number; pageIds: string[]; allowStale: boolean };
export type ImagePPTExportPreflight = {
    projectId: string;
    revision: number;
    pageIds: string[];
    allowStale: boolean;
    canExport: boolean;
    adoptedVersions: Array<{ pageId: string; versionId: string; resourceId: string }>;
    issues: Array<{ pageId: string; pageNumber: number; issueCode: string; blocking: boolean; message: string }>;
};

const base = "/image-ppt/v1/projects";
const projectURL = (id: string) => `${base}/${encodeURIComponent(id)}`;
export const imagePPTApi = {
    list: (signal?: AbortSignal) => http.get<{ projects: ImagePPTSummary[] }>(base, { signal }),
    get: (id: string, signal?: AbortSignal) => http.get<ImagePPTProject>(projectURL(id), { signal }),
    create: (document: ImagePPTDocument) => http.post<ImagePPTProject>(base, document),
    save: (id: string, expectedRevision: number, document: ImagePPTDocument) => http.put<ImagePPTProject>(projectURL(id), { expectedRevision, ...document }),
    duplicate: (id: string, expectedRevision: number) => http.post<ImagePPTProject>(`${projectURL(id)}/duplicate`, { expectedRevision }),
    remove: (id: string, expectedRevision: number) => http.deleteWithBody<void>(projectURL(id), { expectedRevision }),
    quote: (id: string, input: { expectedRevision: number; pageId?: string; purpose: ImagePPTPurpose; task: CreateTaskInput }) => http.post<ImagePPTQuote>(`${projectURL(id)}/quotes`, input),
    generate: (id: string, input: { quoteId: string; idempotencyKey: string; task: CreateTaskInput }) => http.post<ImagePPTGeneration>(`${projectURL(id)}/generations`, input),
    adopt: (id: string, pageId: string, expectedRevision: number, versionId: string) => http.post<ImagePPTProject>(`${projectURL(id)}/pages/${encodeURIComponent(pageId)}/adopt`, { expectedRevision, versionId }),
    regionCandidate: (
        id: string,
        pageId: string,
        input: { expectedRevision: number; baseVersionId: string; editedResourceId: string } & ({ x: number; y: number; width: number; height: number } | { regions: Array<{ x: number; y: number; width: number; height: number }> }),
        signal?: AbortSignal,
    ) => http.post<ImagePPTProject>(`${projectURL(id)}/pages/${encodeURIComponent(pageId)}/region-candidate`, input, { signal }),
    canvasCandidate: (id: string, pageId: string, input: { expectedRevision: number; expectedInputHash: string; canvasId: string; nodeId: string; resourceId: string }, signal?: AbortSignal) =>
        http.post<{ project: ImagePPTProject; versionId: string }>(`${projectURL(id)}/pages/${encodeURIComponent(pageId)}/canvas-candidate`, input, { signal }),
    adoptCandidates: (id: string, expectedRevision: number, selections: Array<{ pageId: string; versionId: string }>) => http.post<ImagePPTProject>(`${projectURL(id)}/adopt-candidates`, { expectedRevision, selections }),
    assets: (id: string, signal?: AbortSignal) => http.get<ImagePPTAssetCatalog>(`${projectURL(id)}/assets`, { signal }),
    createAsset: (id: string, input: ImagePPTAssetInput) => http.post<ImagePPTAssetCatalog>(`${projectURL(id)}/assets`, input),
    updateAsset: (id: string, assetId: string, input: { expectedCatalogRevision: string; title?: string; category?: ImagePPTAssetCategory; note?: string; prompt?: string }) =>
        http.patch<ImagePPTAssetCatalog>(`${projectURL(id)}/assets/${encodeURIComponent(assetId)}`, input),
    addAssetVersion: (id: string, assetId: string, input: { expectedCatalogRevision: string; resourceId: string; note?: string }) => http.post<ImagePPTAssetCatalog>(`${projectURL(id)}/assets/${encodeURIComponent(assetId)}/versions`, input),
    assetImpact: (id: string, assetId: string, input: ImagePPTAssetApplyInput) => http.post<ImagePPTAssetImpact>(`${projectURL(id)}/assets/${encodeURIComponent(assetId)}/impact`, input),
    applyAsset: (id: string, assetId: string, input: ImagePPTAssetApplyInput) => http.post<{ project: ImagePPTProject; impact: ImagePPTAssetImpact }>(`${projectURL(id)}/assets/${encodeURIComponent(assetId)}/apply`, input),
    exportPreflight: (id: string, input: ImagePPTExportInput) => http.post<ImagePPTExportPreflight>(`${projectURL(id)}/export-preflight`, input),
    exportManifest: (id: string, input: ImagePPTExportInput & { adoptedVersions?: Array<{ pageId: string; versionId: string }> }) => http.post<ImagePPTExportManifest>(`${projectURL(id)}/export-manifest`, input),
};

// Deliberate whitelist: task config, credentials and candidate metadata never enter a saved document.
export function imagePPTDocument(project: ImagePPTDocument): ImagePPTDocument {
    const { objective, coreMessage } = project.plan || {};
    return {
        title: project.title,
        aspectRatio: project.aspectRatio,
        outline: project.outline,
        style: project.style,
        referenceResourceIds: [...(project.referenceResourceIds || [])],
        pages: project.pages.map(imagePPTPageDocument),
        ...(project.terminology ? { terminology: project.terminology } : {}),
        ...(objective?.trim() || coreMessage?.trim() ? { plan: { objective: objective?.trim() || undefined, coreMessage: coreMessage?.trim() || undefined } } : {}),
        ...(project.sourceDocuments?.length
            ? {
                  sourceDocuments: project.sourceDocuments.map(({ id, title, fileName, mimeType, text, resourceId, excludeFromPlanning, pageLocations }) => ({
                      id,
                      title,
                      fileName,
                      mimeType,
                      text,
                      resourceId,
                      ...(excludeFromPlanning ? { excludeFromPlanning } : {}),
                      ...(pageLocations?.length ? { pageLocations: pageLocations.map(({ number, offset }) => ({ number, offset })) } : {}),
                  })),
              }
            : {}),
        ...(project.projectAssets?.length ? { projectAssets: project.projectAssets.map(({ assetId, versionId }) => ({ assetId, versionId })) } : {}),
        ...(project.elementDrafts?.length ? { elementDrafts: project.elementDrafts.map(({ id, title, description, prompt }) => ({ id, title, prompt, ...(description ? { description } : {}) })) } : {}),
    };
}

export function imagePPTPageDocument(page: ImagePPTPageDraft): ImagePPTPageDraft {
    return {
        id: page.id,
        title: page.title,
        content: page.content,
        notes: page.notes,
        description: page.description,
        style: page.style,
        ...(page.conclusion ? { conclusion: page.conclusion } : {}),
        ...(page.storyLink ? { storyLink: page.storyLink } : {}),
        ...(page.originalAssetId ? { originalAssetId: page.originalAssetId } : {}),
        ...(page.evidence ? { evidence: page.evidence } : {}),
        referenceResourceIds: [...(page.referenceResourceIds || [])],
        ...(page.assetRefs?.length ? { assetRefs: page.assetRefs.map(({ assetId, versionId, usage }) => ({ assetId, versionId, ...(usage && page.originalAssetId !== assetId ? { usage } : {}) })) } : {}),
        ...(page.assetNeeds?.length ? { assetNeeds: page.assetNeeds.map(({ title, prompt }) => ({ title, prompt })) } : {}),
        ...(page.sourceCitations?.length ? { sourceCitations: page.sourceCitations.map(({ documentId, location }) => ({ documentId, location })) } : {}),
    };
}

export function imagePPTIndependentDraft(source: ImagePPTDocument): ImagePPTDocument {
    const draft = imagePPTDocument(source);
    const letters = Array.from(draft.title.trim());
    const encoder = new TextEncoder();
    while (encoder.encode(`${letters.join("")} 副本`).length > 240) letters.pop();
    return { ...draft, title: `${letters.join("") || "演示"} 副本`, pages: draft.pages.map((page) => ({ ...page, id: crypto.randomUUID() })) };
}

export function imagePPTGenerationHasCandidate(project: ImagePPTProject, generation: ImagePPTGeneration): boolean {
    const page = project.pages.find((item) => item.id === generation.pageId);
    return generation.purpose === "image" && generation.status === "succeeded" && Boolean(page?.versions.some((version) => version.generationId === generation.id && imagePPTCandidateCurrent(page, version)));
}

export function blankImagePPTPage(): ImagePPTPageDraft {
    return { id: crypto.randomUUID(), title: "新页面", content: "", notes: "", description: "", style: "", referenceResourceIds: [] };
}

export function literalOutlinePages(outline: string): ImagePPTPageDraft[] {
    return outline
        .trim()
        .split(/\n\s*\n|\n(?=#{1,3}\s)/)
        .filter(Boolean)
        .map((block) => {
            const [title, ...lines] = block.trim().split("\n");
            return { ...blankImagePPTPage(), title: title.replace(/^#{1,3}\s*/, ""), content: lines.join("\n") };
        });
}

export function readImagePPTOutlineProposal(raw: string, fixedPageCount?: number) {
    const value: unknown = JSON.parse(
        raw
            .trim()
            .replace(/^```(?:json)?\s*/i, "")
            .replace(/\s*```$/, ""),
    );
    const envelope = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
    const pages = envelope ? envelope.pages : value;
    if (!Array.isArray(pages) || !pages.length || pages.length > 80) throw new Error("大纲必须包含 1–80 页。");
    if (fixedPageCount !== undefined && pages.length !== fixedPageCount) throw new Error(`提案有 ${pages.length} 页，项目指定了 ${fixedPageCount} 页。请调整提案页数后再采用。`);
    const encoder = new TextEncoder();
    const plan = {
        objective: typeof envelope?.objective === "string" ? envelope.objective.trim().slice(0, 600) : "",
        coreMessage: typeof envelope?.coreMessage === "string" ? envelope.coreMessage.trim().slice(0, 600) : "",
    };
    const rows = pages.map((item) => {
        if (!item || typeof item !== "object" || typeof item.title !== "string" || typeof item.content !== "string") throw new Error("每页必须包含 title 和 content 文本。");
        const rawCitations: unknown[] = Array.isArray(item.citations) ? item.citations : [];
        const sourceCitations = rawCitations
            .flatMap((citation): ImagePPTCitation[] => {
                if (!citation || typeof citation !== "object") return [];
                const { documentId, location } = citation as Partial<ImagePPTCitation>;
                if (typeof documentId !== "string" || typeof location !== "number" || !Number.isSafeInteger(location) || location < 1) return [];
                return [{ documentId, location }];
            })
            .slice(0, 16);
        const assets = (Array.isArray(item.assets) ? item.assets : []).slice(0, 16).flatMap((asset: unknown): ImagePPTOutlineAsset[] => {
            if (!asset || typeof asset !== "object") return [];
            const { title, prompt, assetId, usage } = asset as Record<string, unknown>;
            if (typeof title !== "string" || !title.trim() || encoder.encode(title).length > 240 || typeof prompt !== "string" || !prompt.trim() || encoder.encode(prompt).length > 6000) return [];
            return [{ title: title.trim(), prompt: prompt.trim(), assetId: typeof assetId === "string" ? assetId : undefined, usage: usage === "background" || usage === "original" ? usage : "appearance" }];
        });
        const page: ImagePPTPageDraft = {
            ...blankImagePPTPage(),
            title: item.title,
            content: item.content,
            description: typeof item.description === "string" ? item.description : "",
            notes: typeof item.notes === "string" ? item.notes : "",
            ...(typeof item.conclusion === "string" && item.conclusion.trim() ? { conclusion: item.conclusion.trim().slice(0, 500) } : {}),
            ...(typeof item.evidence === "string" && item.evidence.trim() ? { evidence: item.evidence.trim().slice(0, 1600) } : {}),
            ...(sourceCitations.length ? { sourceCitations } : {}),
        };
        return { page, assets, targetId: typeof item.pageId === "string" ? item.pageId : undefined, layoutId: typeof item.layoutId === "string" ? item.layoutId : undefined };
    });
    return { plan, rows };
}

export function parseOutlineProposal(raw: string, fixedPageCount?: number): ImagePPTPageDraft[] {
    return readImagePPTOutlineProposal(raw, fixedPageCount).rows.map(({ page }) => page);
}

export const imagePPTPending = (generation: ImagePPTGeneration) => ["pending", "queued", "running", "processing", "submitting"].includes(generation.status);
export const imagePPTCredits = (amount: number) => new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 6 }).format(amount / 1_000_000);

export function assertKnownImagePPTQuote(quote: ImagePPTQuote) {
    if (
        !quote.id ||
        !quote.projectId ||
        !Number.isInteger(quote.revision) ||
        quote.revision < 1 ||
        !Number.isSafeInteger(quote.amountMicrocredits) ||
        quote.amountMicrocredits < 0 ||
        !Number.isSafeInteger(quote.maxChargeMicrocredits) ||
        quote.maxChargeMicrocredits < quote.amountMicrocredits ||
        !Number.isFinite(quote.quantity) ||
        quote.quantity <= 0 ||
        ((quote.purpose === "image" || quote.purpose === "element_image") && quote.quantity !== 1) ||
        !quote.model ||
        !Number.isFinite(Date.parse(quote.expiresAt))
    )
        throw new Error("后端未提供完整有效的报价，已阻止生成。");
}

export function imagePPTCandidateCurrent(page: ImagePPTPage, version: ImagePPTVersion) {
    return !version.stale && version.inputHash === page.inputHash && Boolean(version.resourceId);
}

export function imagePPTDocumentEqual(a: ImagePPTDocument, b: ImagePPTDocument) {
    return JSON.stringify(imagePPTDocument(a)) === JSON.stringify(imagePPTDocument(b));
}

export function imagePPTError(error: unknown) {
    return error instanceof Error ? error.message : "操作失败，请重试。";
}
