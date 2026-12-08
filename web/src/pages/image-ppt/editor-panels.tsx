import { Link } from "react-router";
import { useRef, useState, type ReactNode } from "react";
import { Alert, Button, Checkbox, Dropdown, Input, Select, Tag } from "antd";
import { ArrowDown, ArrowUp, FolderOpen, ImagePlus, Layers, Plus, RefreshCw, Trash2, Upload, X } from "lucide-react";
import { AssetLibraryPickerModal, type AssetLibraryPickerItem } from "@/components/assets/asset-library-picker-modal";
import { EmptyState } from "@/components/ui/product/empty-state";
import { imagePPTCandidateCurrent, imagePPTError, type ImagePPTDocument, type ImagePPTPage, type ImagePPTPageDraft } from "@/services/api/image-ppt";
import { resolveResourceUrl, resourceIdFromStorageKey, resourceStorageKey, uploadResourceFile } from "@/services/api/resources";
import { assertCurrentUserSession, captureUserSession } from "@/lib/user-scope";
import { ASSET_CATEGORY_LABELS } from "@/lib/asset-category";
import { getImageBlob, uploadImage } from "@/services/image-storage";
import { imagePPTReviewCandidate } from "@/services/image-ppt-workflow";
import { VisualStyleFields } from "./visual-style-fields";

async function referenceAssetResource(item: AssetLibraryPickerItem) {
    const asset = item.asset;
    if (asset?.kind !== "image") throw new Error(`“${item.title}”不可用作参考图。`);
    const direct = resourceIdFromStorageKey(asset.data.storageKey);
    if (direct) return direct;
    const blob = asset.data.storageKey ? await getImageBlob(asset.data.storageKey) : null;
    const source = blob || asset.data.dataUrl || asset.coverUrl;
    if (!source) throw new Error(`找不到“${item.title}”的图片文件。`);
    const uploaded = await uploadImage(source);
    const id = resourceIdFromStorageKey(uploaded.storageKey);
    if (uploaded.pendingRemoteUpload || !id) throw new Error(`“${item.title}”尚未上传到服务器，请稍后重试。`);
    return id;
}

export const pptImageURL = (id: string) => resolveResourceUrl(resourceStorageKey(id));

export function ReferenceEditor({
    ids,
    onChange,
    onUploadingChange,
    disabled,
    projectOptions,
    maxCount = 32,
    showActions = false,
}: {
    ids: string[];
    onChange: (ids: string[]) => void;
    onUploadingChange?: (uploading: boolean) => void;
    disabled?: boolean;
    projectOptions?: { label: string; value: string }[];
    maxCount?: number;
    showActions?: boolean;
}) {
    const [uploading, setUploading] = useState(false);
    const [libraryOpen, setLibraryOpen] = useState(false);
    const [error, setError] = useState("");
    const uploadLock = useRef(false);
    const input = useRef<HTMLInputElement>(null);
    const full = ids.length >= maxCount;
    const upload = async (files: FileList | null) => {
        if (!files?.length || disabled || uploadLock.current) return;
        const session = captureUserSession();
        uploadLock.current = true;
        setUploading(true);
        onUploadingChange?.(true);
        setError("");
        try {
            const next = [...ids];
            if (ids.length + files.length > maxCount) throw new Error(`最多可添加 ${maxCount} 张图片。`);
            if (Array.from(files).some((file) => !file.type.startsWith("image/"))) throw new Error("请选择图片文件。");
            for (const file of Array.from(files)) {
                const resource = await uploadResourceFile(file, "image", { fileName: file.name });
                assertCurrentUserSession(session);
                next.push(resource.id);
            }
            assertCurrentUserSession(session);
            onChange([...new Set(next)]);
        } catch (cause) {
            if (!session.signal.aborted) setError(imagePPTError(cause));
        } finally {
            uploadLock.current = false;
            onUploadingChange?.(false);
            if (!session.signal.aborted) setUploading(false);
        }
    };
    return (
        <div
            className="ppt-references"
            tabIndex={0}
            aria-label="参考图，可粘贴图片"
            onPaste={(event) => {
                const { files, types } = event.clipboardData;
                if (!files.length || types.includes("text/plain") || Array.from(files).some((file) => !file.type.startsWith("image/"))) return;
                event.preventDefault();
                void upload(files);
            }}
        >
            <div className="ppt-reference-list">
                {ids.map((id, index) => (
                    <div className="ppt-reference" key={id}>
                        <img src={pptImageURL(id)} alt={`参考图 ${index + 1}`} />
                        <Button type="text" size="small" aria-label={`移除参考图 ${index + 1}`} icon={<X size={14} />} disabled={disabled || uploading} onClick={() => onChange(ids.filter((value) => value !== id))} />
                    </div>
                ))}
            </div>
            {showActions ? (
                <div className="asset-studio-actions">
                    <Button disabled={disabled || uploading || full} loading={uploading} icon={<Upload size={15} />} onClick={() => input.current?.click()}>
                        上传参考图
                    </Button>
                    <Button disabled={disabled || uploading || full} icon={<FolderOpen size={15} />} onClick={() => setLibraryOpen(true)}>
                        从素材库选择
                    </Button>
                </div>
            ) : (
                <Dropdown
                    trigger={["click"]}
                    menu={{
                        items: [
                            { key: "upload", label: "上传本地图片", icon: <Upload size={14} />, onClick: () => input.current?.click() },
                            { key: "library", label: projectOptions ? "从项目素材库选择" : "从影策素材库选择", icon: <FolderOpen size={14} />, onClick: () => setLibraryOpen(true) },
                        ],
                    }}
                >
                    <Button disabled={disabled || uploading || full} loading={uploading} icon={<Plus size={14} />}>
                        {maxCount === 1 ? "选择素材图片" : `添加参考图（${ids.length}/${maxCount}）`}
                    </Button>
                </Dropdown>
            )}
            <input
                ref={input}
                type="file"
                accept="image/*"
                multiple={maxCount > 1}
                hidden
                disabled={disabled || uploading || full}
                onChange={(event) => {
                    void upload(event.target.files);
                    event.target.value = "";
                }}
            />
            {libraryOpen && projectOptions && (
                <div className="ppt-field">
                    <Select
                        aria-label="选择项目参考图"
                        placeholder="选择项目参考图"
                        showSearch={{ optionFilterProp: "label" }}
                        disabled={disabled || uploading || full}
                        options={projectOptions.filter((item) => !ids.includes(item.value))}
                        notFoundContent="没有可选图，请先在素材阶段添加项目素材。"
                        onChange={(value) => {
                            onChange([...ids, value]);
                            setLibraryOpen(false);
                        }}
                    />
                    <Button onClick={() => setLibraryOpen(false)}>取消选图</Button>
                </div>
            )}
            {libraryOpen && !projectOptions && (
                <AssetLibraryPickerModal
                    open
                    remoteLibrary
                    acceptRemoteItems
                    mediaKinds={["image"]}
                    remoteKind="image"
                    multiple={maxCount > 1}
                    remoteItemDisabledReason={(asset) => {
                        if (asset.kind !== "image") return "只能选择图片";
                        const id = resourceIdFromStorageKey(asset.data.storageKey);
                        return id && ids.includes(id) ? "已在参考图中" : undefined;
                    }}
                    items={[]}
                    categoryLabels={{ all: "全部图片", ...ASSET_CATEGORY_LABELS }}
                    title="从影策素材库选择参考图"
                    footerNote={`还可添加 ${Math.max(0, maxCount - ids.length)} 张。移除参考图不会删除原素材。`}
                    confirmLabel={(count) => (count ? `添加 ${count} 张参考图` : "添加参考图")}
                    onClose={() => setLibraryOpen(false)}
                    onConfirm={async (selected, items) => {
                        if (disabled || uploadLock.current) throw new Error("请等待当前操作完成。");
                        if (selected.length > maxCount - ids.length) throw new Error(`最多还能添加 ${maxCount - ids.length} 张参考图。`);
                        const session = captureUserSession();
                        const byId = new Map(items?.map((item) => [item.id, item]));
                        const next = new Set(ids);
                        uploadLock.current = true;
                        try {
                            for (const id of selected) {
                                const item = byId.get(id);
                                if (!item || item.archived) throw new Error("所选素材不可用，请刷新素材库后重试。");
                                next.add(await referenceAssetResource(item));
                                assertCurrentUserSession(session);
                            }
                            assertCurrentUserSession(session);
                            onChange([...next]);
                            setLibraryOpen(false);
                        } finally {
                            uploadLock.current = false;
                        }
                    }}
                />
            )}
            {error && <Alert type="error" message={error} />}
        </div>
    );
}

export function PageRail({
    draft,
    pages,
    activeId,
    selectedIds,
    disabled,
    onActive,
    onSelect,
    onAdd,
    onMove,
    onDelete,
}: {
    draft: ImagePPTDocument;
    pages: ImagePPTPage[];
    activeId: string;
    selectedIds: string[];
    disabled: boolean;
    onActive: (id: string) => void;
    onSelect: (ids: string[]) => void;
    onAdd: () => void;
    onMove: (id: string, direction: number) => void;
    onDelete: (id: string) => void;
}) {
    return (
        <aside className="ppt-page-rail" aria-label="页面列表">
            <div className="ppt-panel-heading">
                <h2>
                    <Layers size={16} />
                    页面 <span>{draft.pages.length}</span>
                </h2>
                <Button size="small" icon={<Plus size={14} />} disabled={disabled || draft.pages.length >= 80} onClick={onAdd}>
                    添加
                </Button>
            </div>
            <div className="ppt-selection">
                <Checkbox
                    checked={draft.pages.length > 0 && selectedIds.length === draft.pages.length}
                    indeterminate={selectedIds.length > 0 && selectedIds.length < draft.pages.length}
                    onChange={(event) => onSelect(event.target.checked ? draft.pages.map((page) => page.id) : [])}
                >
                    选择全部
                </Checkbox>
                <span>{selectedIds.length} 已选</span>
            </div>
            <ol className="ppt-page-list">
                {draft.pages.map((page, index) => {
                    const saved = pages.find((item) => item.id === page.id);
                    const adopted = saved?.versions.find((version) => version.id === saved.adoptedVersionId);
                    return (
                        <li key={page.id} className={activeId === page.id ? "is-active" : ""}>
                            <div className="ppt-page-select">
                                <Checkbox
                                    aria-label={`选择第 ${index + 1} 页用于批量操作`}
                                    checked={selectedIds.includes(page.id)}
                                    onChange={(event) => onSelect(event.target.checked ? [...selectedIds, page.id] : selectedIds.filter((id) => id !== page.id))}
                                />
                                <span className="ppt-page-number">{String(index + 1).padStart(2, "0")}</span>
                                <span className={`ppt-page-state ${saved?.stale ? "is-stale" : adopted?.resourceId ? "is-ready" : ""}`}>{saved?.stale ? "需更新" : adopted?.resourceId ? "已采用" : "待采用"}</span>
                            </div>
                            <button type="button" className="ppt-page-thumbnail" aria-pressed={activeId === page.id} aria-label={`预览第 ${index + 1} 页 ${page.title}`} onClick={() => onActive(page.id)}>
                                <span className="ppt-thumbnail-image">{adopted?.resourceId ? <img src={pptImageURL(adopted.resourceId)} alt="" loading="lazy" /> : <ImagePlus aria-hidden size={24} />}</span>
                                <span className="ppt-thumbnail-title">{page.title || "未命名页面"}</span>
                            </button>
                            <div className="ppt-page-actions">
                                <Button type="text" size="small" aria-label={`第 ${index + 1} 页上移`} disabled={disabled || index === 0} icon={<ArrowUp size={14} />} onClick={() => onMove(page.id, -1)} />
                                <Button type="text" size="small" aria-label={`第 ${index + 1} 页下移`} disabled={disabled || index === draft.pages.length - 1} icon={<ArrowDown size={14} />} onClick={() => onMove(page.id, 1)} />
                                <Button type="text" danger size="small" aria-label={`删除第 ${index + 1} 页`} disabled={disabled} icon={<Trash2 size={14} />} onClick={() => onDelete(page.id)} />
                            </div>
                        </li>
                    );
                })}
            </ol>
        </aside>
    );
}

export function PagePreview({
    page,
    saved,
    initialVersionId,
    disabled,
    onAdopt,
    onUnreadable,
    onRetry,
    retrying,
    retryDisabled,
    readURL,
}: {
    page: ImagePPTPageDraft | undefined;
    saved: ImagePPTPage | undefined;
    initialVersionId?: string;
    disabled: boolean;
    onAdopt: (versionId: string) => void;
    onUnreadable?: (resourceId: string, versionId: string) => void;
    onRetry?: () => void;
    retrying?: boolean;
    retryDisabled?: boolean;
    readURL?: string;
}) {
    const [viewed, setViewed] = useState(initialVersionId || "");
    const [failedId, setFailedId] = useState("");
    if (!page)
        return (
            <section className="ppt-preview ppt-preview-empty">
                <EmptyState icon={ImagePlus} title="添加页面，或先生成大纲" description="页面内容与图片候选分别保存。每张候选都需要明确采用。" />
            </section>
        );
    const versions = saved?.versions || [];
    const selected = versions.find((version) => version.id === viewed) || versions.find((version) => version.id === saved?.adoptedVersionId) || (saved && imagePPTReviewCandidate(saved));
    return (
        <section className="ppt-preview" aria-label="页面预览与候选历史">
            <div className="ppt-preview-bar">
                <div className="ppt-preview-heading">
                    <h2 title={page.title}>{page.title || "未命名页面"}</h2>
                </div>
                {saved?.stale && (
                    <Tag color="warning" title="已采用图片与当前内容不同">
                        旧采用图
                    </Tag>
                )}
                {!!versions.length && (
                    <div className="ppt-preview-versions">
                        <Select
                            className="ppt-candidate-select"
                            aria-label="选择画面版本"
                            placeholder={`候选 ${versions.length} 张`}
                            value={selected?.id}
                            onChange={setViewed}
                            options={versions.map((version, index) => ({
                                value: version.id,
                                label: `${index + 1} · ${version.adopted ? "已采用" : saved && imagePPTCandidateCurrent(saved, version) ? "候选" : "旧候选"}`,
                            }))}
                        />
                        {selected?.id && selected.id === saved?.adoptedVersionId && onRetry && (
                            <Button type="text" icon={<RefreshCw size={15} />} aria-label="重新读取图片" title="重新读取图片" disabled={retryDisabled} loading={retrying} onClick={onRetry} />
                        )}
                        {selected?.canvasSource && (
                            <Link to={"/canvas/" + encodeURIComponent(selected.canvasSource.canvasId) + "?" + new URLSearchParams({ pptPage: page.id, pptFocus: selected.canvasSource.nodeId, pptResource: selected.resourceId })}>定位来源</Link>
                        )}
                        {selected && !selected.adopted && (
                            <Button type="primary" disabled={disabled || !saved || !imagePPTCandidateCurrent(saved, selected)} onClick={() => onAdopt(selected.id)}>
                                {saved && !imagePPTCandidateCurrent(saved, selected) ? "旧候选不可采用" : page.originalAssetId && selected.generationId ? "合成原图并采用" : "采用此候选"}
                            </Button>
                        )}
                    </div>
                )}
            </div>
            <div className="ppt-slide-fit">
                <div className="ppt-slide-preview">
                    {selected?.resourceId && selected.id !== failedId ? (
                        <img
                            key={selected.id}
                            src={readURL && selected.id === saved?.adoptedVersionId ? readURL : pptImageURL(selected.resourceId)}
                            alt={`${page.title} ${selected.adopted ? "已采用图片" : "候选图片"}`}
                            onError={() => {
                                setFailedId(selected.id);
                                if (selected.id === saved?.adoptedVersionId) onUnreadable?.(selected.resourceId, selected.id);
                            }}
                        />
                    ) : (
                        <EmptyState size="compact" icon={ImagePlus} title={failedId && selected?.id === failedId ? "图片加载失败" : versions.length ? "选择候选图预览" : "画面待生成"} />
                    )}
                </div>
            </div>
        </section>
    );
}

export function PageInspector({
    page,
    pageNumber,
    projectStyle,
    disabled,
    describeDisabled,
    onChange,
    onDescribe,
    assetReferences,
    projectOptions,
}: {
    page: ImagePPTPageDraft;
    pageNumber: number;
    projectStyle: string;
    disabled: boolean;
    describeDisabled: boolean;
    onChange: (patch: Partial<ImagePPTPageDraft>) => void;
    onDescribe: () => void;
    assetReferences?: ReactNode;
    projectOptions?: { label: string; value: string }[];
}) {
    return (
        <aside className="ppt-inspector" id="ppt-page-inspector" aria-labelledby="ppt-page-inspector-heading">
            <header className="ppt-inspector-heading">
                <h2 id="ppt-page-inspector-heading">编辑第 {pageNumber} 页</h2>
            </header>
            <div className="ppt-inspector-body" data-canvas-wheel-scroll>
                <section className="ppt-inspector-section">
                    <h3 className="ppt-section-title">页面内容</h3>
                    <label className="ppt-field">
                        标题
                        <Input value={page.title} maxLength={80} disabled={disabled} onChange={(event) => onChange({ title: event.target.value })} />
                    </label>
                    <label className="ppt-field">
                        页面原文
                        <Input.TextArea rows={4} value={page.content} maxLength={20000} disabled={disabled} onChange={(event) => onChange({ content: event.target.value })} placeholder="需要出现在画面中的正文，按原文交给图片模型。" />
                    </label>
                </section>
                <section className="ppt-inspector-section">
                    <h3 className="ppt-section-title">视觉方向</h3>
                    <label className="ppt-field">
                        视觉描述 / 构图提示
                        <Input.TextArea rows={3} value={page.description} maxLength={12000} disabled={disabled} onChange={(event) => onChange({ description: event.target.value })} />
                    </label>
                    <Button size="small" onClick={onDescribe} disabled={describeDisabled}>
                        AI 提出视觉描述（先报价）
                    </Button>
                    <VisualStyleFields value={page.style} scope="page" projectStyle={projectStyle} disabled={disabled} onChange={(style) => onChange({ style })} />
                </section>
                <details className="ppt-inspector-section">
                    <summary>页面补充信息</summary>
                    <div className="ppt-inspector-fields">
                        <label className="ppt-field">
                            本页结论
                            <Input value={page.conclusion || ""} maxLength={500} disabled={disabled} onChange={(event) => onChange({ conclusion: event.target.value })} />
                        </label>
                        <label className="ppt-field">
                            衔接下一页
                            <Input.TextArea rows={2} value={page.storyLink || ""} maxLength={2000} disabled={disabled} onChange={(event) => onChange({ storyLink: event.target.value })} />
                        </label>
                        <label className="ppt-field">
                            结论依据
                            <Input.TextArea rows={2} value={page.evidence || ""} maxLength={1600} disabled={disabled} onChange={(event) => onChange({ evidence: event.target.value })} placeholder="记录数字、单位、统计期间与来源页码。" />
                        </label>
                    </div>
                </details>
                <details className="ppt-inspector-section">
                    <summary>参考资料与图片</summary>
                    <div className="ppt-inspector-fields">
                        <div className="ppt-field">
                            本页直接参考图
                            <ReferenceEditor ids={page.referenceResourceIds} disabled={disabled} projectOptions={projectOptions} onChange={(referenceResourceIds) => onChange({ referenceResourceIds })} />
                        </div>
                        {assetReferences}
                    </div>
                </details>
                <details className="ppt-inspector-section">
                    <summary>演讲备注</summary>
                    <label className="ppt-field ppt-inspector-fields">
                        <Input.TextArea aria-label="演讲备注" rows={4} value={page.notes} maxLength={20000} disabled={disabled} onChange={(event) => onChange({ notes: event.target.value })} />
                        <span className="ppt-muted">讲稿用于排练，不参与图片生成。</span>
                    </label>
                </details>
            </div>
        </aside>
    );
}
