import { useState } from "react";
import { Button, Checkbox, Input } from "antd";
import { UploadCloud } from "lucide-react";
import { assertCurrentUserSession, captureUserSession } from "@/lib/user-scope";
import { imagePPTError, type ImagePPTSourceDocument } from "@/services/api/image-ppt";
import { resourceStorageKey } from "@/services/api/resources";
import { resolveBrowserMediaDownloadHref, startBrowserDownload } from "@/services/browser-download";
import { IMAGE_PPT_SOURCE_ACCEPT, IMAGE_PPT_SOURCE_LIMIT, imagePPTSourceTextBytes, MAX_IMAGE_PPT_SOURCE_TEXT_BYTES, type ParsedImagePPTSource } from "@/services/image-ppt-project-documents";

type Source = ParsedImagePPTSource & Partial<Pick<ImagePPTSourceDocument, "resourceId">>;

export function ProjectSourceDocuments({
    documents,
    disabled,
    importing,
    onImport,
    onRemove,
    onParticipation,
    onError,
    prominent = false,
    fileLimitLabel = "单个文件最多 20 MB",
}: {
    documents: readonly Source[];
    disabled: boolean;
    importing: boolean;
    onImport: (file: File) => Promise<void>;
    onRemove: (id: string) => void;
    onParticipation: (id: string, included: boolean) => void;
    onError: (message: string) => void;
    prominent?: boolean;
    fileLimitLabel?: string;
}) {
    const usedBytes = imagePPTSourceTextBytes(documents);
    const uploadDisabled = disabled || documents.length >= IMAGE_PPT_SOURCE_LIMIT || usedBytes >= MAX_IMAGE_PPT_SOURCE_TEXT_BYTES;
    const [dragging, setDragging] = useState(false);
    const upload = (files: FileList | null) => {
        if (uploadDisabled || !files?.length) return;
        if (files.length > 1) {
            onError("请每次添加一份资料。");
            return;
        }
        void onImport(files[0]);
    };
    const download = async (source: Source) => {
        if (!source.resourceId) return;
        const session = captureUserSession();
        try {
            const href = await resolveBrowserMediaDownloadHref({ storageKey: resourceStorageKey(source.resourceId), fileName: source.fileName });
            assertCurrentUserSession(session);
            startBrowserDownload(href, source.fileName);
        } catch (cause) {
            if (!session.signal.aborted) onError(imagePPTError(cause));
        }
    };
    return (
        <div className="ppt-field ppt-source-list">
            <label
                className={prominent ? "ppt-source-drop" : "ppt-field"}
                data-dragging={dragging || undefined}
                data-disabled={uploadDisabled || undefined}
                onDragOver={
                    prominent
                        ? (event) => {
                              if (!event.dataTransfer.types.includes("Files")) return;
                              event.preventDefault();
                              event.dataTransfer.dropEffect = uploadDisabled ? "none" : "copy";
                              setDragging(!uploadDisabled);
                          }
                        : undefined
                }
                onDragLeave={prominent ? () => setDragging(false) : undefined}
                onDrop={
                    prominent
                        ? (event) => {
                              if (!event.dataTransfer.types.includes("Files")) return;
                              event.preventDefault();
                              setDragging(false);
                              upload(event.dataTransfer.files);
                          }
                        : undefined
                }
            >
                {prominent ? (
                    <>
                        <UploadCloud size={26} aria-hidden />
                        <strong>{importing ? "正在解析资料…" : documents.length ? "拖入或选择更多资料" : "拖入 Markdown 或 TXT，或点击选择文件"}</strong>
                        <span>{fileLimitLabel} · 解析文字合计最多 60 KB</span>
                    </>
                ) : (
                    "项目资料"
                )}
                <input
                    type="file"
                    aria-label="选择项目资料"
                    accept={IMAGE_PPT_SOURCE_ACCEPT}
                    disabled={uploadDisabled}
                    onChange={(event) => {
                        upload(event.currentTarget.files);
                        event.currentTarget.value = "";
                    }}
                />
            </label>
            {!prominent && (
                <span className="ppt-muted" role="status">
                    {importing ? "正在解析项目资料…" : `支持 Markdown 和 TXT，${fileLimitLabel}。`}
                </span>
            )}
            {documents.length > 0 && (
                <span className="ppt-muted" role="status">
                    {documents.length} / {IMAGE_PPT_SOURCE_LIMIT} 份 · 解析文字 {(usedBytes / 1000).toFixed(1)} / 60 KB
                </span>
            )}
            {documents.map((source) => (
                <div className="ppt-field ppt-source-item" key={source.id}>
                    <details>
                        <summary>
                            <strong>{source.fileName}</strong>
                            <span className="ppt-muted">已解析 · 预览文字</span>
                        </summary>
                        <Input.TextArea aria-label={`${source.fileName} 解析文字`} rows={5} readOnly value={source.text} />
                    </details>
                    <div className="ppt-deck-controls">
                        <Checkbox checked={!source.excludeFromPlanning} disabled={disabled} onChange={(event) => onParticipation(source.id, event.target.checked)}>
                            参与大纲规划
                        </Checkbox>
                        {source.resourceId && (
                            <Button disabled={disabled} onClick={() => void download(source)}>
                                下载原件
                            </Button>
                        )}
                        <Button disabled={disabled} onClick={() => onRemove(source.id)}>
                            移除
                        </Button>
                    </div>
                </div>
            ))}
        </div>
    );
}
