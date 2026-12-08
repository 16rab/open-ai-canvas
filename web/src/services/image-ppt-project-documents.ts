import { assertCurrentUserSession, type UserSessionSnapshot } from "@/lib/user-scope";
import type { ImagePPTCitation, ImagePPTDocument, ImagePPTSourceDocument } from "@/services/api/image-ppt";
import { uploadResourceFile } from "@/services/api/resources";
import { imagePPTOutlineSourceText } from "./image-ppt-creation";

export type ParsedImagePPTSource = Omit<ImagePPTSourceDocument, "resourceId">;
export type PendingImagePPTSource = ParsedImagePPTSource & { file: File };

export const IMAGE_PPT_SOURCE_ACCEPT = ".md,.markdown,.txt";
export const IMAGE_PPT_SOURCE_LIMIT = 32;
const MAX_DOCUMENT_BYTES = 20 << 20;
export const MAX_IMAGE_PPT_SOURCE_TEXT_BYTES = 60000;
const encoder = new TextEncoder();
const mimeTypes: Record<string, string> = {
    md: "text/markdown",
    markdown: "text/markdown",
    txt: "text/plain",
};
export function imagePPTSourceTextBytes(documents: readonly ParsedImagePPTSource[]) {
    return documents.reduce((total, document) => total + encoder.encode(document.text).length, 0);
}

export async function readImagePPTSourceDocument(file: File, documents: readonly ParsedImagePPTSource[], signal: AbortSignal): Promise<PendingImagePPTSource> {
    signal.throwIfAborted();
    const fileName = file.name.trim();
    const extension = /\.([a-z]+)$/iu.exec(fileName)?.[1].toLowerCase() ?? "";
    if (!Object.hasOwn(mimeTypes, extension)) throw new Error("请选择 Markdown 或 TXT 文件。");
    if (documents.length >= IMAGE_PPT_SOURCE_LIMIT) throw new Error("每个项目最多导入 32 份资料。");
    if (file.size > MAX_DOCUMENT_BYTES) throw new Error("项目资料单个文件不能超过 20 MB。");
    if (encoder.encode(fileName).length > 512) throw new Error("文件名过长，请缩短后重试。");
    const bytesLeft = MAX_IMAGE_PPT_SOURCE_TEXT_BYTES - imagePPTSourceTextBytes(documents);
    if (bytesLeft <= 0) throw new Error("项目资料的解析文字合计不能超过 60 KB。");
    const text = (await file.text()).trim();
    signal.throwIfAborted();
    if (!text) throw new Error("没有从该文件中提取到可用文字。");
    if (encoder.encode(text).length > bytesLeft) throw new Error("项目资料的解析文字合计不能超过 60 KB，请缩短资料后重试。");
    return { id: crypto.randomUUID(), title: fileName.replace(/\.[^.]+$/u, "").trim() || fileName, fileName, mimeType: mimeTypes[extension], text, file };
}

export async function persistImagePPTSource({ file, ...source }: PendingImagePPTSource, session: UserSessionSnapshot): Promise<ImagePPTSourceDocument> {
    assertCurrentUserSession(session);
    const resource = await uploadResourceFile(file, "file", { fileName: source.fileName, idempotencyKey: source.id, expectedUserId: session.userId, signal: session.signal });
    assertCurrentUserSession(session);
    if (resource.kind !== "file") throw new Error("该文件无法作为项目资料保存。");
    return { ...source, resourceId: resource.id };
}

export function imagePPTHasPlanningInput(document: { outline: string; sourceDocuments?: readonly ParsedImagePPTSource[]; pages?: ImagePPTDocument["pages"]; plan?: ImagePPTDocument["plan"] }) {
    const requirements = imagePPTPlanningOutline(document.outline, document.sourceDocuments)
        .replace(/(?:^|\n)规划页数：\d+ 页（固定）$/u, "")
        .trim();
    return Boolean(
        requirements ||
        document.plan?.objective?.trim() ||
        document.plan?.coreMessage?.trim() ||
        document.sourceDocuments?.some((source) => !source.excludeFromPlanning) ||
        document.pages?.some((page) => page.content.trim() || page.description.trim() || (page.title.trim() && page.title !== "新页面")),
    );
}

export function imagePPTPlanningOutline(outline: string, documents: readonly ParsedImagePPTSource[] | undefined) {
    let body = `\n\n${outline.trim()}\n\n`;
    for (const source of documents ?? []) {
        body = body.replaceAll(`\n\n${imagePPTOutlineSourceText(source.title, source.text)}\n\n`, "\n\n");
    }
    return body.trim();
}

export function imagePPTSourcePassages(source: ParsedImagePPTSource) {
    const pages = source.pageLocations;
    if (pages?.length)
        return pages.map(({ number, offset }, index) => ({
            number,
            label: `第 ${number} 页`,
            text: source.text.slice(offset, pages[index + 1]?.offset).trim(),
        }));
    return source.text.split(/\r?\n[ \t]*\r?\n+/u).map((text, index) => ({ number: index + 1, label: `第 ${index + 1} 段`, text: text.trim() }));
}

export function resolveImagePPTCitation(citation: ImagePPTCitation, sources: ImagePPTDocument["sourceDocuments"]) {
    const source = sources?.find(({ id }) => id === citation.documentId);
    const passage = source && imagePPTSourcePassages(source).find(({ number }) => number === citation.location);
    return source && passage?.text ? { source, passage } : undefined;
}

export function imagePPTSourceDocumentPrompt(outline: string, documents: readonly ParsedImagePPTSource[] | undefined, includeLocations = false) {
    const body = `\n\n${outline.trim()}\n\n`;
    const sources = (documents ?? []).filter((source) => !source.excludeFromPlanning && !body.includes(`\n\n${imagePPTOutlineSourceText(source.title, source.text)}\n\n`));
    return [
        ...new Set(
            sources.map((source) =>
                includeLocations
                    ? `资料《${source.title}》（documentId: ${source.id}）\n${imagePPTSourcePassages(source)
                          .map(({ number, label, text }) => `[location ${number} · ${label}] ${text}`)
                          .join("\n")}`
                    : imagePPTOutlineSourceText(source.title, source.text),
            ),
        ),
    ].join("\n\n");
}
