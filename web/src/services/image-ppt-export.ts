import { strToU8, zipSync } from "fflate";
import { assertCurrentUserSession, captureUserSession } from "@/lib/user-scope";
import { getResourceBlob, resourceStorageKey } from "@/services/api/resources";
import type { ImagePPTExportManifest } from "@/services/api/image-ppt";
import { startBrowserDownload } from "@/services/browser-download";
import { buildImagePPTPDF } from "./image-ppt-pdf";
import { fitImagePPTSlide, imagePPTFrame, isImagePPTAspectRatio, type ImagePPTAspectRatio } from "./image-ppt-aspect-ratio";

export type ImagePPTExportFormat = "pptx" | "pdf" | "zip";

type Raster = { data: Uint8Array; extension: "png" | "jpeg"; width: number; height: number };
const xml = (text: string) => text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "").replace(/[<>&"']/g, (char) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[char]!);
const header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const ns = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const relationships = (items: Array<[string, string, string]>) =>
    `${header}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="${rel}${type}" Target="${xml(target)}"/>`).join("")}</Relationships>`;
const group = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

export function validateImagePPTManifest(manifest: ImagePPTExportManifest) {
    if (!manifest.id || !manifest.projectId || !Number.isInteger(manifest.revision) || manifest.revision < 1 || !manifest.pages?.length || manifest.pages.length > 80) throw new Error("导出清单无效或没有页面。");
    if (!isImagePPTAspectRatio(manifest.aspectRatio)) throw new Error("导出清单中的画幅无效。");
    const ids = new Set<string>();
    for (const [index, page] of manifest.pages.entries()) {
        if (!page.pageId || !page.versionId || !page.resourceId || ids.has(page.pageId) || page.order !== index) throw new Error(`导出清单第 ${index + 1} 页资源缺失、重复或顺序无效，已停止导出。`);
        ids.add(page.pageId);
    }
}

async function decodeRaster(blob: Blob): Promise<Raster> {
    if (!blob.size) throw new Error("图片文件为空。");
    const url = URL.createObjectURL(blob);
    try {
        const image = new Image();
        image.src = url;
        await image.decode();
        if (!image.naturalWidth || !image.naturalHeight) throw new Error("图片尺寸无效。");
        const data = new Uint8Array(await blob.arrayBuffer());
        const png = data.length > 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => data[index] === value);
        const jpeg = data.length > 3 && data[0] === 255 && data[1] === 216 && data[2] === 255;
        if (png || jpeg) return { data, extension: png ? "png" : "jpeg", width: image.naturalWidth, height: image.naturalHeight };
        // Browser-decodable formats (e.g. WebP) are rasterized, never embedded as unsupported media.
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("浏览器无法转换图片格式。");
        context.drawImage(image, 0, 0);
        const converted = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => (value ? resolve(value) : reject(new Error("图片转换失败。"))), "image/png"));
        return { data: new Uint8Array(await converted.arrayBuffer()), extension: "png", width: image.naturalWidth, height: image.naturalHeight };
    } finally {
        URL.revokeObjectURL(url);
    }
}

export async function readImagePPTResource(resourceId: string): Promise<Raster & { blob: Blob }> {
    const session = captureUserSession();
    const blob = await getResourceBlob(resourceStorageKey(resourceId));
    assertCurrentUserSession(session);
    if (!blob) throw new Error("资源不存在。");
    const raster = await decodeRaster(blob);
    assertCurrentUserSession(session);
    return { ...raster, blob };
}

// Each slide has exactly one picture; there are no editable text shapes or external image links.
export function buildImagePPTX(manifest: ImagePPTExportManifest, images: Raster[]): Uint8Array {
    validateImagePPTManifest(manifest);
    if (images.length !== manifest.pages.length || images.some((image) => !image.data.length || !Number.isInteger(image.width) || image.width < 1 || !Number.isInteger(image.height) || image.height < 1 || !["png", "jpeg"].includes(image.extension)))
        throw new Error("图片数量或内容与固定清单不符。");
    const files: Record<string, Uint8Array> = {};
    const put = (path: string, value: string) => {
        files[path] = strToU8(value);
    };
    const frame = imagePPTFrame(manifest.aspectRatio);
    const unit = (540 * 12700) / Math.min(frame.width, frame.height);
    const cx = unit * frame.width;
    const cy = unit * frame.height;
    const overrides: Array<[string, string]> = [
        ["/ppt/presentation.xml", "presentationml.presentation.main"],
        ["/ppt/slideMasters/slideMaster1.xml", "presentationml.slideMaster"],
        ["/ppt/slideLayouts/slideLayout1.xml", "presentationml.slideLayout"],
        ["/ppt/theme/theme1.xml", "theme"],
    ];
    manifest.pages.forEach((_, index) => overrides.push([`/ppt/slides/slide${index + 1}.xml`, "presentationml.slide"]));
    put(
        "[Content_Types].xml",
        `${header}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/>${overrides.map(([name, type]) => `<Override PartName="${name}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`).join("")}</Types>`,
    );
    put("_rels/.rels", relationships([["rId1", "officeDocument", "ppt/presentation.xml"]]));
    put(
        "ppt/presentation.xml",
        `${header}<p:presentation ${ns}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${images.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 2}"/>`).join("")}</p:sldIdLst><p:sldSz cx="${cx}" cy="${cy}" type="${frame.pptxType}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
    );
    put("ppt/_rels/presentation.xml.rels", relationships([["rId1", "slideMaster", "slideMasters/slideMaster1.xml"], ...images.map((_, index): [string, string, string] => [`rId${index + 2}`, "slide", `slides/slide${index + 1}.xml`])]));
    put(
        "ppt/slideMasters/slideMaster1.xml",
        `${header}<p:sldMaster ${ns}><p:cSld><p:spTree>${group}</p:spTree></p:cSld><p:clrMap accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" bg1="lt1" bg2="lt2" folHlink="folHlink" hlink="hlink" tx1="dk1" tx2="dk2"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles/></p:sldMaster>`,
    );
    put(
        "ppt/slideMasters/_rels/slideMaster1.xml.rels",
        relationships([
            ["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"],
            ["rId2", "theme", "../theme/theme1.xml"],
        ]),
    );
    put("ppt/slideLayouts/slideLayout1.xml", `${header}<p:sldLayout ${ns} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${group}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`);
    put("ppt/slideLayouts/_rels/slideLayout1.xml.rels", relationships([["rId1", "slideMaster", "../slideMasters/slideMaster1.xml"]]));
    const colors: Array<[string, string]> = [
        ["dk1", "000000"],
        ["lt1", "FFFFFF"],
        ["dk2", "222222"],
        ["lt2", "EEEEEE"],
        ["accent1", "4472C4"],
        ["accent2", "ED7D31"],
        ["accent3", "A5A5A5"],
        ["accent4", "FFC000"],
        ["accent5", "5B9BD5"],
        ["accent6", "70AD47"],
        ["hlink", "0563C1"],
        ["folHlink", "954F72"],
    ];
    put(
        "ppt/theme/theme1.xml",
        `${header}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Image presentation"><a:themeElements><a:clrScheme name="Default">${colors.map(([name, value]) => `<a:${name}><a:srgbClr val="${value}"/></a:${name}>`).join("")}</a:clrScheme><a:fontScheme name="Default"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Default"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst>${[1, 2, 3].map(() => '<a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>').join("")}</a:lnStyleLst><a:effectStyleLst>${[1, 2, 3].map(() => "<a:effectStyle><a:effectLst/></a:effectStyle>").join("")}</a:effectStyleLst><a:bgFillStyleLst>${[1, 2, 3].map(() => '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>').join("")}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`,
    );
    images.forEach((image, index) => {
        const n = index + 1;
        const page = manifest.pages[index];
        const fitted = fitImagePPTSlide(cx, cy, image.width, image.height);
        files[`ppt/media/image${n}.${image.extension}`] = image.data;
        put(
            `ppt/slides/slide${n}.xml`,
            `${header}<p:sld ${ns}><p:cSld name="${xml(page.title)}"><p:spTree>${group}<p:pic><p:nvPicPr><p:cNvPr id="2" name="Slide image ${n}" descr="${xml(page.title)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${fitted.x}" y="${fitted.y}"/><a:ext cx="${fitted.width}" cy="${fitted.height}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`,
        );
        put(
            `ppt/slides/_rels/slide${n}.xml.rels`,
            relationships([
                ["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"],
                ["rId2", "image", `../media/image${n}.${image.extension}`],
            ]),
        );
    });
    return zipSync(files, { level: 0 });
}

async function convertSlideRaster(blob: Blob, extension: "jpeg" | "png", aspectRatio?: ImagePPTAspectRatio): Promise<Raster> {
    const image = await createImageBitmap(blob);
    try {
        const canvas = document.createElement("canvas");
        const frame = aspectRatio ? imagePPTFrame(aspectRatio) : undefined;
        const scale = frame ? Math.ceil(Math.max(image.width / frame.width, image.height / frame.height)) : 1;
        canvas.width = frame ? frame.width * scale : image.width;
        canvas.height = frame ? frame.height * scale : image.height;
        const ctx = canvas.getContext("2d", { alpha: false });
        if (!ctx) throw new Error("浏览器无法转换页面图像。");
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, Math.floor((canvas.width - image.width) / 2), Math.floor((canvas.height - image.height) / 2));
        const converted = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => (value ? resolve(value) : reject(new Error("页面图像转换失败。"))), `image/${extension}`, 0.95));
        return { data: new Uint8Array(await converted.arrayBuffer()), extension, width: canvas.width, height: canvas.height };
    } finally {
        image.close();
    }
}

export async function exportImagePPT(manifest: ImagePPTExportManifest, onProgress: (completed: number, total: number) => void, onResourceFailure?: (page: ImagePPTExportManifest["pages"][number]) => void, format: ImagePPTExportFormat = "pptx") {
    validateImagePPTManifest(manifest);
    const session = captureUserSession();
    const frame = imagePPTFrame(manifest.aspectRatio);
    const images: Raster[] = [];
    for (const [index, page] of manifest.pages.entries()) {
        assertCurrentUserSession(session);
        try {
            const raster = await readImagePPTResource(page.resourceId);
            assertCurrentUserSession(session);
            if (format === "pdf") images.push(await convertSlideRaster(raster.blob, "jpeg"));
            else if (format === "zip" && raster.width * frame.height !== raster.height * frame.width) images.push(await convertSlideRaster(raster.blob, "png", manifest.aspectRatio));
            else images.push(raster);
        } catch (error) {
            assertCurrentUserSession(session);
            onResourceFailure?.(page);
            throw new Error(`第 ${index + 1} 页「${page.title}」无法读取或解码，整个导出已停止：${error instanceof Error ? error.message : "图片不可用"}`);
        }
        onProgress(index + 1, manifest.pages.length);
    }
    assertCurrentUserSession(session);
    const bytes = format === "pdf" ? null : format === "zip" ? zipSync(Object.fromEntries(images.map((image, index) => [`page-${String(index + 1).padStart(3, "0")}.${image.extension}`, image.data])), { level: 0 }) : buildImagePPTX(manifest, images);
    const blob = bytes ? new Blob([new Uint8Array(bytes).buffer], { type: format === "zip" ? "application/zip" : "application/vnd.openxmlformats-officedocument.presentationml.presentation" }) : buildImagePPTPDF(images, manifest.aspectRatio);
    const url = URL.createObjectURL(blob);
    try {
        assertCurrentUserSession(session);
        const name = manifest.title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim() || "演示文稿";
        startBrowserDownload(url, `${name}.${format}`);
    } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
}
