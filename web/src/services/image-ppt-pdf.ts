type JPEG = { data: Uint8Array; width: number; height: number };

export function buildImagePPTPDF(images: readonly JPEG[], aspectRatio: ImagePPTAspectRatio = DEFAULT_IMAGE_PPT_ASPECT_RATIO): Blob {
    if (!images.length || images.some(({ data, width, height }) => !Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1 || data[0] !== 255 || data[1] !== 216 || data[2] !== 255)) {
        throw new Error("PDF 缺少有效页面图像。");
    }
    const encoder = new TextEncoder();
    const chunks: BlobPart[] = [];
    const offsets = [0];
    let length = 0;
    const write = (value: string | Uint8Array) => {
        if (typeof value === "string") {
            length += encoder.encode(value).byteLength;
            chunks.push(value);
        } else {
            length += value.byteLength;
            chunks.push(new Uint8Array(value).buffer);
        }
    };
    const object = (body: string, stream?: Uint8Array) => {
        const id = offsets.length;
        offsets.push(length);
        write(`${id} 0 obj\n${body}`);
        if (stream) {
            write("\nstream\n");
            write(stream);
            write("\nendstream");
        }
        write("\nendobj\n");
    };
    write("%PDF-1.4\n");
    object("<< /Type /Catalog /Pages 2 0 R >>");
    object(`<< /Type /Pages /Count ${images.length} /Kids [${images.map((_, index) => `${3 + index * 3} 0 R`).join(" ")}] >>`);
    const frame = imagePPTFrame(aspectRatio);
    const unit = 540 / Math.min(frame.width, frame.height);
    const width = frame.width * unit;
    const height = frame.height * unit;
    for (const image of images) {
        const id = offsets.length;
        const fitted = fitImagePPTSlide(width, height, image.width, image.height);
        object(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Im ${id + 1} 0 R >> >> /Contents ${id + 2} 0 R >>`);
        object(`<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.data.byteLength} >>`, image.data);
        const commands = encoder.encode(`q ${fitted.width} 0 0 ${fitted.height} ${fitted.x} ${height - fitted.height - fitted.y} cm /Im Do Q`);
        object(`<< /Length ${commands.length} >>`, commands);
    }
    const xref = length;
    write(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
    offsets.slice(1).forEach((offset) => write(`${String(offset).padStart(10, "0")} 00000 n \n`));
    write(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return new Blob(chunks, { type: "application/pdf" });
}
import { DEFAULT_IMAGE_PPT_ASPECT_RATIO, fitImagePPTSlide, imagePPTFrame, type ImagePPTAspectRatio } from "./image-ppt-aspect-ratio";
