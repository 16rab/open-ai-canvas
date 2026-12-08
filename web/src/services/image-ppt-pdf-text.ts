import { getDocument, GlobalWorkerOptions, PasswordException } from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import type { ImagePPTSourceLocation } from "./api/image-ppt";

const binaryAssets = import.meta.glob<string>(["/node_modules/pdfjs-dist/cmaps/*.bcmap", "/node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}"], { query: "?url&no-inline", import: "default", eager: true });

class PDFTextBinaryData {
    constructor(private readonly signal: AbortSignal) {}

    async fetch({ kind, filename }: { kind: string; filename: string }) {
        const folder = kind === "cMapUrl" ? "cmaps" : "standard_fonts";
        const url = binaryAssets[`/node_modules/pdfjs-dist/${folder}/${filename}`];
        if (!url) throw new Error("缺少 PDF 字符映射或字体。");
        const response = await fetch(url, { signal: this.signal, credentials: "same-origin" });
        if (!response.ok) throw new Error("读取 PDF 字符映射或字体失败。");
        return new Uint8Array(await response.arrayBuffer());
    }
}

export async function readPDFText(buffer: ArrayBuffer, maxBytes: number, signal: AbortSignal) {
    signal.throwIfAborted();
    GlobalWorkerOptions.workerSrc = workerUrl;
    const task = getDocument({ data: new Uint8Array(buffer), useWasm: false, useWorkerFetch: false, BinaryDataFactory: PDFTextBinaryData.bind(null, signal) });
    let closed: Promise<void> | undefined;
    const close = () => (closed ??= task.destroy().catch(() => {}));
    const abort = () => void close();
    signal.addEventListener("abort", abort, { once: true });
    try {
        const document = await task.promise;
        const pages: string[] = [];
        const pageLocations: ImagePPTSourceLocation[] = [];
        const encoder = new TextEncoder();
        let bytes = 0;
        let offset = 0;
        for (let index = 1; index <= document.numPages; index++) {
            signal.throwIfAborted();
            const page = await document.getPage(index);
            const { items } = await page.getTextContent();
            const text = items
                .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : ""))
                .join("")
                .trim();
            page.cleanup();
            if (!text) continue;
            if (pages.length >= 2000) throw new Error("PDF 的文字页超过 2,000 页，请拆分后导入。");
            bytes += encoder.encode(text).length + (pages.length ? 2 : 0);
            if (bytes > maxBytes) throw new Error("项目资料的解析文字合计不能超过 60 KB，请缩短资料后重试。");
            pageLocations.push({ number: index, offset });
            offset += text.length + 2;
            pages.push(text);
        }
        return { text: pages.join("\n\n"), pageLocations };
    } catch (error) {
        signal.throwIfAborted();
        if (error instanceof PasswordException) throw new Error("PDF 已加密，请解锁后重新导入。");
        if (error instanceof Error && error.name === "InvalidPDFException") throw new Error("无法读取 PDF，请确认文件可以正常打开。");
        throw error;
    } finally {
        signal.removeEventListener("abort", abort);
        await close();
    }
}
