import { http } from "./api/request";
import type { ImagePPTPageDraft } from "./api/image-ppt";
import { DEFAULT_IMAGE_PPT_ASPECT_RATIO, type ImagePPTAspectRatio } from "./image-ppt-aspect-ratio";
import type { ImagePPTCreationMode } from "./image-ppt-creation";
import type { PendingImagePPTSource } from "./image-ppt-project-documents";
import type { ImagePPTSkillPreferences } from "./image-ppt-skill";

export type ImagePPTCreateDraft = {
    title: string;
    mode: ImagePPTCreationMode;
    inputs: Partial<Record<ImagePPTCreationMode, string>>;
    report: { purpose: string; audience: string; points: string };
    lastOrganizedReport: string;
    sourceDocuments: PendingImagePPTSource[];
    models: { text?: string; image?: string; resolution?: string };
    skills: ImagePPTSkillPreferences;
    style: string;
    aspectRatio: ImagePPTAspectRatio;
    fixedCount: boolean;
    pageCount: number | null;
    preview: ImagePPTPageDraft[] | null;
    step: number;
};

export type ImagePPTCreateDraftSummary = { id: string; title: string; revision: number; updatedAt: string };
type StoredDraft = {
    version: 1;
    draft: Omit<ImagePPTCreateDraft, "sourceDocuments"> & {
        sourceDocuments: (Omit<PendingImagePPTSource, "file"> & { base64: string; fileType: string; lastModified: number })[];
    };
};
type Detail = ImagePPTCreateDraftSummary & { state: StoredDraft };
export const IMAGE_PPT_CLOUD_DRAFT_FILE_BUDGET = 1 << 20;
const MAX_STATE_BYTES = 2 << 20;
const base = "/image-ppt/drafts";
const url = (id: string) => `${base}/${encodeURIComponent(id)}`;

export function emptyImagePPTCreateDraft(): ImagePPTCreateDraft {
    return {
        title: "",
        mode: "topic",
        inputs: {},
        report: { purpose: "", audience: "", points: "" },
        lastOrganizedReport: "",
        sourceDocuments: [],
        models: {},
        skills: {},
        style: "",
        aspectRatio: DEFAULT_IMAGE_PPT_ASPECT_RATIO,
        fixedCount: false,
        pageCount: null,
        preview: null,
        step: 0,
    };
}

export async function encodeImagePPTCreateDraft(draft: ImagePPTCreateDraft): Promise<StoredDraft> {
    if (draft.sourceDocuments.reduce((size, source) => size + source.file.size, 0) > IMAGE_PPT_CLOUD_DRAFT_FILE_BUDGET) throw new Error("草稿资料原件合计不能超过 1 MiB。");
    const state: StoredDraft = {
        version: 1,
        draft: {
            ...draft,
            sourceDocuments: await Promise.all(
                draft.sourceDocuments.map(async ({ file, ...source }) => {
                    const bytes = new Uint8Array(await file.arrayBuffer());
                    let binary = "";
                    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
                    return { ...source, base64: btoa(binary), fileType: file.type, lastModified: file.lastModified };
                }),
            ),
        },
    };
    if (new TextEncoder().encode(JSON.stringify(state)).length > MAX_STATE_BYTES) throw new Error("草稿内容超过云端保存上限，请缩短内容或移除部分资料。");
    return state;
}

export function decodeImagePPTCreateDraft(state: StoredDraft): ImagePPTCreateDraft {
    if (state?.version !== 1 || !state.draft || !Array.isArray(state.draft.sourceDocuments)) throw new Error("无法读取此版本的草稿。");
    const { draft } = state;
    return {
        ...draft,
        sourceDocuments: draft.sourceDocuments.map(({ base64, fileType, lastModified, ...source }) => ({
            ...source,
            file: new File([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))], source.fileName, { type: fileType, lastModified }),
        })),
    };
}

export const imagePPTCreateDraftApi = {
    list: (signal?: AbortSignal) => http.get<{ drafts: ImagePPTCreateDraftSummary[] }>(base, { signal }),
    get: (id: string, signal?: AbortSignal) => http.get<Detail>(url(id), { signal }),
    create: (title: string, state: StoredDraft, signal?: AbortSignal) => http.post<Detail>(base, { title, state }, { signal }),
    save: (id: string, revision: number, title: string, state: StoredDraft, signal?: AbortSignal) => http.put<Detail>(url(id), { revision, title, state }, { signal }),
    remove: (id: string, revision: number, signal?: AbortSignal) => http.delete<void>(url(id), { params: { revision }, signal }),
};
