const frames = {
    "16:9": { width: 16, height: 9, label: "16:9 宽屏", pptxType: "screen16x9" },
    "4:3": { width: 4, height: 3, label: "4:3 标准", pptxType: "screen4x3" },
    "9:16": { width: 9, height: 16, label: "9:16 竖屏", pptxType: "custom" },
} as const;

export type ImagePPTAspectRatio = keyof typeof frames;
export const DEFAULT_IMAGE_PPT_ASPECT_RATIO: ImagePPTAspectRatio = "16:9";
export const IMAGE_PPT_ASPECT_OPTIONS = (Object.keys(frames) as ImagePPTAspectRatio[]).map((value) => ({ value, label: frames[value].label }));

export function isImagePPTAspectRatio(value: unknown): value is ImagePPTAspectRatio {
    return typeof value === "string" && Object.hasOwn(frames, value);
}

export function imagePPTFrame(value: ImagePPTAspectRatio) {
    return frames[value];
}

export function fitImagePPTSlide(frameWidth: number, frameHeight: number, imageWidth: number, imageHeight: number) {
    const scale = Math.min(frameWidth / imageWidth, frameHeight / imageHeight);
    const width = Math.max(1, Math.min(frameWidth, Math.round(imageWidth * scale)));
    const height = Math.max(1, Math.min(frameHeight, Math.round(imageHeight * scale)));
    return { x: Math.round((frameWidth - width) / 2), y: Math.round((frameHeight - height) / 2), width, height };
}
