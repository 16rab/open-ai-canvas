import { useId, useRef, useState, type ReactNode } from "react";
import { Alert, Button, Checkbox, Dropdown, Input, Select, Tag } from "antd";
import { AlertCircle, ArrowUpRight, Images, Link2, Lock, Maximize2, MoreHorizontal, Plus, RefreshCw, Sparkles } from "lucide-react";
import { AssetLibraryPickerModal } from "@/components/assets/asset-library-picker-modal";
import { CachedResourceImage } from "@/components/cached-resource-image";
import { CanvasImagePreview } from "@/components/canvas/canvas-image-preview";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { AppModal } from "@/components/ui/product/app-modal";
import { EmptyState } from "@/components/ui/product/empty-state";
import { imagePPTError, imagePPTPending, type ImagePPTAsset, type ImagePPTAssetApplyInput, type ImagePPTAssetImpact, type ImagePPTAssetNeed, type ImagePPTPageDraft } from "@/services/api/image-ppt";
import { resourceStorageKey } from "@/services/api/resources";
import { bindImagePPTAssetNeed, imagePPTAssetImpactCounts, imagePPTAssetInputKey, imagePPTAssetVersionLabel, imagePPTProjectAssetRefs, imagePPTReferenceIds } from "@/services/image-ppt-assets";
import type { ImagePPTEditor } from "./use-image-ppt-editor";
import { ReferenceEditor } from "./editor-panels";
import "@/components/ui/product/asset-studio.css";

type PendingElement = ImagePPTAssetNeed & { pages: string[]; elementKey: string; selectionKey: string; draftId?: string; description?: string };
type Target = { assetId: string; versionId: string; mode: "bind" | "switch" };
type Selection = { key: string; versionId?: string };
type ElementFields = { title: string; note: string; prompt: string };
type AssetView = "library" | "pages";
type AssetFilter = "all" | "busy" | "failed" | "used";

const assetKey = (id: string) => "asset:" + id;
const needKey = ({ title, prompt }: ImagePPTAssetNeed) => JSON.stringify([title, prompt]);
const assetFilters: Array<[AssetFilter, string]> = [
    ["all", "全部"],
    ["failed", "失败"],
    ["busy", "生成中"],
    ["used", "已引用"],
];

function checkedSettings(fields: ElementFields, inferred = false) {
    const title = fields.title.trim();
    const note = fields.note.trim();
    const prompt = fields.prompt.trim();
    const encoder = new TextEncoder();
    if (!title || encoder.encode(title).length > 240 || encoder.encode(note).length > 2000 || encoder.encode(prompt).length > 6000) {
        throw new Error("名称须为 1–240 字节，外观描述最多 2000 字节，提示词最多 6000 字节。");
    }
    if (inferred && !prompt) throw new Error("请填写该元素的参考图生成提示词。");
    return { title, note, prompt };
}

function ElementSettingFields({ value, disabled, showAppearance = true, onChange, promptActions }: { value: ElementFields; disabled: boolean; showAppearance?: boolean; onChange: (value: ElementFields) => void; promptActions?: ReactNode }) {
    const promptId = useId();
    return (
        <>
            <label className="ppt-field">
                名称
                <Input aria-label="名称" value={value.title} maxLength={80} disabled={disabled} onChange={(event) => onChange({ ...value, title: event.target.value })} />
            </label>
            {showAppearance && (
                <label className="ppt-field">
                    外观描述
                    <Input.TextArea aria-label="外观描述" value={value.note} autoSize={{ minRows: 4, maxRows: 8 }} maxLength={2000} disabled={disabled} onChange={(event) => onChange({ ...value, note: event.target.value })} />
                </label>
            )}
            <div className="ppt-field">
                <div className="ppt-asset-field-label">
                    <label htmlFor={promptId}>参考图生成提示词</label>
                    {promptActions}
                </div>
                <Input.TextArea id={promptId} aria-label="参考图生成提示词" value={value.prompt} autoSize={{ minRows: 3, maxRows: 8 }} maxLength={6000} disabled={disabled} onChange={(event) => onChange({ ...value, prompt: event.target.value })} />
            </div>
        </>
    );
}

function AssetThumb({ id, alt = "" }: { id: string; alt?: string }) {
    return <CachedResourceImage storageKey={resourceStorageKey(id)} alt={alt} variant="thumbnail" loading="lazy" loadingFallback={null} fallback={<span className="ppt-asset-placeholder">图片加载失败</span>} />;
}

export function AssetWorkspace({
    editor,
    onBreakdown,
    onWritePrompt,
    onGenerateReference,
    onOpenPage,
    canBreakdown,
    canGenerate,
}: {
    editor: ImagePPTEditor;
    onBreakdown: () => void;
    onWritePrompt: (elementKey: string, pageId?: string) => void;
    onGenerateReference: (elementKey: string, pageId?: string) => void;
    onOpenPage: (id: string) => void;
    canBreakdown: boolean;
    canGenerate: boolean;
}) {
    const [selection, setSelection] = useState<Selection>();
    const [view, setView] = useState<AssetView>("library");
    const [filter, setFilter] = useState<AssetFilter>("all");
    const [creating, setCreating] = useState(false);
    const [importing, setImporting] = useState(false);
    const [target, setTarget] = useState<Target | null>(null);
    const [notice, setNotice] = useState("");
    const detail = useRef<HTMLElement>(null);
    const catalog = editor.assets;
    const draft = editor.draft;
    const refs = draft ? imagePPTProjectAssetRefs(draft) : [];
    const projectVersions = new Map(refs.map((ref) => [ref.assetId, ref.versionId]));
    const currentAssets = catalog?.assets.filter((asset) => projectVersions.has(asset.id)) || [];
    const accountAssets = catalog?.assets.filter((asset) => !projectVersions.has(asset.id)) || [];
    const needs = new Map<string, PendingElement>();
    for (const element of draft?.elementDrafts || []) {
        const key = "draft:" + element.id;
        needs.set(key, { ...element, pages: [], draftId: element.id, elementKey: key, selectionKey: key });
    }
    for (const page of draft?.pages || []) {
        for (const [index, need] of (page.assetNeeds || []).entries()) {
            const key = needKey(need);
            const entry = needs.get(key) || { ...need, pages: [], elementKey: "need:" + index, selectionKey: JSON.stringify([page.id, index]) };
            if (!entry.pages.includes(page.id)) entry.pages.push(page.id);
            needs.set(key, entry);
        }
    }
    const jobs = (editor.server?.generations || []).slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const latestBreakdown = jobs.find(({ purpose }) => purpose === "assets");
    const latestImage = (key: string, pageId = "") => jobs.find((job) => job.purpose === "element_image" && job.elementKey === key && job.pageId === pageId && (!pageId || job.revision === editor.server?.revision || imagePPTPending(job)));
    const assetPages = new Map<string, number>();
    for (const page of draft?.pages || []) {
        for (const { assetId } of page.assetRefs || []) assetPages.set(assetId, (assetPages.get(assetId) || 0) + 1);
    }
    const items = [
        ...currentAssets.map((asset) => {
            const key = assetKey(asset.id);
            const pageCount = assetPages.get(asset.id) || 0;
            const job = latestImage(key);
            return {
                key,
                title: asset.title,
                image: asset.versions.find(({ id }) => id === projectVersions.get(asset.id))?.resourceId,
                job,
                pageCount,
                need: undefined,
                status: job && imagePPTPending(job) ? "生成中" : job?.status === "failed" ? "生成失败" : pageCount ? pageCount + " 页引用" : "待引用",
            };
        }),
        ...Array.from(needs.values(), (need) => {
            const job = latestImage(need.elementKey, need.pages[0]);
            const image = job?.status === "succeeded" ? job.resourceId : undefined;
            return { key: need.selectionKey, title: need.title, image, job, pageCount: 0, need, status: job && imagePPTPending(job) ? "生成中" : job?.status === "failed" ? "生成失败" : image ? "待采用" : "未生成" };
        }),
    ];
    const matchesFilter = (item: (typeof items)[number], value: AssetFilter) =>
        value === "all" || (value === "busy" && item.job && imagePPTPending(item.job)) || (value === "failed" && item.job?.status === "failed") || (value === "used" && item.pageCount > 0);
    const shown = items.filter((item) => matchesFilter(item, filter));
    const selected = shown.find((item) => item.key === selection?.key) ?? shown[0];
    const active = currentAssets.find((asset) => assetKey(asset.id) === selected?.key);
    const need = selected?.need;
    const versionId = (selection?.key === selected?.key ? selection?.versionId : undefined) || (active && projectVersions.get(active.id));
    const version = active?.versions.find((item) => item.id === versionId) ?? active?.versions.find((item) => item.id === active.latestVersionId);
    const elementKey = active ? assetKey(active.id) : need?.elementKey || "";
    const elementPageId = need?.pages[0] || "";
    const promptJob = jobs.find((job) => job.purpose === "element_prompt" && job.elementKey === elementKey && job.pageId === elementPageId && (job.revision === editor.server?.revision || imagePPTPending(job)));
    const imageJob = selected?.job;
    const candidate = imageJob?.status === "succeeded" && !active?.versions.some(({ resourceId }) => resourceId === imageJob.resourceId) ? imageJob.resourceId : undefined;
    const locked = Boolean(editor.busy) || editor.assetsLoading;
    const unavailable = locked || !catalog || Boolean(editor.assetError) || editor.catalogConflict;
    const focusedPages = (draft?.pages || []).flatMap((page, index) => ((active && page.assetRefs?.some((ref) => ref.assetId === active.id && ref.versionId === version?.id)) || need?.pages.includes(page.id) ? [{ id: page.id, number: index + 1 }] : []));
    const choose = (key: string, versionId?: string, fromAudit = false) => {
        if (fromAudit) {
            setView("library");
            setFilter("all");
        }
        setSelection({ key, versionId });
        if (window.matchMedia("(max-width: 720px)").matches) {
            requestAnimationFrame(() => {
                detail.current?.scrollIntoView({ block: "start" });
                detail.current?.focus({ preventScroll: true });
            });
        }
    };
    const attach = (assetId: string) => {
        const asset = accountAssets.find((item) => item.id === assetId);
        if (!asset?.latestVersionId) throw new Error("素材目录已变化，请刷新后重新选择。");
        if ((draft?.projectAssets?.length ?? 0) >= 256) throw new Error("项目素材不能超过 256 项。");
        editor.update((current) => ({ ...current, projectAssets: [...(current.projectAssets || []), { assetId, versionId: asset.latestVersionId }] }));
        choose(assetKey(assetId), asset.latestVersionId, true);
        setImporting(false);
    };
    const createSetting = (fields: ElementFields) => {
        if ((draft?.elementDrafts?.length || 0) >= 256) throw new Error("项目最多可保存 256 个无图元素设定。");
        const id = crypto.randomUUID();
        editor.update((current) => ({ ...current, elementDrafts: [...(current.elementDrafts || []), { id, title: fields.title, description: fields.note, prompt: fields.prompt }] }));
        choose("draft:" + id, undefined, true);
        setCreating(false);
    };
    const saveSetting = async ({ title, note, prompt }: ElementFields) => {
        if (active) return Boolean(await editor.updateAsset(active.id, { title, note, prompt }));
        if (!need) return false;
        editor.update((current) =>
            need.draftId
                ? { ...current, elementDrafts: current.elementDrafts?.map((item) => (item.id === need.draftId ? { ...item, title, description: note, prompt } : item)) }
                : {
                      ...current,
                      pages: current.pages.map((page) => (need.pages.includes(page.id) ? { ...page, assetNeeds: page.assetNeeds?.map((item) => (needKey(item) === needKey(need) ? { title, prompt } : item)) } : page)),
                  },
        );
        return true;
    };
    const acceptImage = async (resourceId: string, fields: ElementFields) => {
        if (active) {
            const duplicate = active.versions.find((item) => item.resourceId === resourceId);
            const result = duplicate || (await editor.addAssetVersion(active.id, resourceId))?.assets.find(({ id }) => id === active.id)?.versions.find((item) => item.resourceId === resourceId);
            if (!result) return false;
            choose(assetKey(active.id), result.id);
            setNotice(duplicate ? "已定位使用此图的版本。" : "已保存新版本，可选择要换图的页面。");
            return true;
        }
        if (!need) return false;
        const created = await editor.createAsset({ ...fields, kind: "image", category: "other", resourceId }, need.pages, need.draftId ? undefined : need, need.draftId);
        if (!created) return false;
        choose(assetKey(created.id), created.latestVersionId, true);
        setNotice("参考图已加入项目。");
        return true;
    };
    const bindExisting = (assetId: string) => {
        const ref = refs.find((item) => item.assetId === assetId);
        if (!draft || !catalog || !ref || !need) return;
        try {
            const pages = draft.pages.map((page) => (need.pages.includes(page.id) ? bindImagePPTAssetNeed(page, ref, need) : page));
            const next = { ...draft, pages };
            for (const page of pages) imagePPTReferenceIds(next, page, catalog);
            editor.update(() => next);
            choose(assetKey(ref.assetId), ref.versionId, true);
            setNotice("已绑定对应页。");
        } catch (error) {
            editor.setError(imagePPTError(error));
        }
    };
    const baseline = { title: selected?.title || "", note: active?.note || need?.description || "", prompt: active?.prompt || need?.prompt || "" };
    const imagePending = Boolean(imageJob && imagePPTPending(imageJob));
    const setAssetView = (value: AssetView) => {
        setView(value);
        setNotice("");
    };
    return (
        <section className="ppt-assets" aria-label="页面参考元素">
            <header className="ppt-assets-head">
                <SegmentedControl<AssetView>
                    ariaLabel="项目资产视图"
                    value={view}
                    onChange={setAssetView}
                    options={[
                        { label: "资产库", value: "library" },
                        { label: "按页核查", value: "pages" },
                    ]}
                />
            </header>
            {view === "library" ? (
                <div className="asset-studio-layout ppt-assets-workspace">
                    <div className="asset-studio-main">
                        <div className="asset-studio-toolbar">
                            <div className="ppt-asset-filters" role="group" aria-label="筛选元素状态">
                                {assetFilters.map(([value, label]) => (
                                    <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>
                                        {label} <b>{items.filter((item) => matchesFilter(item, value)).length}</b>
                                    </button>
                                ))}
                            </div>
                            <div className="ppt-asset-toolbar-actions">
                                <Button icon={<Link2 size={16} />} disabled={unavailable} onClick={() => setImporting(true)}>
                                    关联已有素材
                                </Button>
                                <Button icon={<Plus size={16} />} disabled={unavailable} onClick={() => setCreating(true)}>
                                    新增设定
                                </Button>
                                <Dropdown
                                    menu={{
                                        items: [
                                            {
                                                key: "breakdown",
                                                icon: <Sparkles size={15} />,
                                                label: "AI 识别参考元素（先报价）",
                                                disabled: unavailable || editor.preparationBlocked || !canBreakdown || !draft?.pages.length || Boolean(latestBreakdown && imagePPTPending(latestBreakdown)),
                                                onClick: onBreakdown,
                                            },
                                            { key: "refresh", icon: <RefreshCw size={15} />, label: "刷新素材", disabled: locked, onClick: () => void editor.refreshAssets() },
                                        ],
                                    }}
                                >
                                    <Button icon={<MoreHorizontal size={16} />} aria-label="更多素材操作" />
                                </Dropdown>
                            </div>
                        </div>
                        <div className="asset-studio-gallery thin-scrollbar">
                            {editor.assetError && (
                                <Alert
                                    type="error"
                                    showIcon
                                    message={editor.assetError}
                                    action={
                                        <Button onClick={() => void editor.refreshAssets()} disabled={locked}>
                                            重试
                                        </Button>
                                    }
                                />
                            )}
                            {editor.catalogConflict && (
                                <Alert
                                    type="warning"
                                    showIcon
                                    message="素材目录已在其他窗口变化"
                                    action={
                                        <Button disabled={locked || Boolean(editor.assetError)} onClick={editor.reviewCatalogConflict}>
                                            已核对，继续编辑
                                        </Button>
                                    }
                                />
                            )}
                            {notice && <Alert role="status" type="success" showIcon message={notice} closable onClose={() => setNotice("")} />}
                            {latestBreakdown && imagePPTPending(latestBreakdown) && (
                                <p className="ppt-muted" role="status">
                                    正在识别页面参考元素…
                                </p>
                            )}
                            {latestBreakdown?.proposal && latestBreakdown.revision === editor.server?.revision && (
                                <Button disabled={editor.blocked} onClick={() => editor.showProposal(latestBreakdown)}>
                                    审阅元素提案
                                </Button>
                            )}
                            {!!shown.length && (
                                <div className="asset-studio-grid is-square" role="group" aria-label="选择参考元素">
                                    {shown.map((item) => (
                                        <button type="button" key={item.key} className="asset-studio-card ppt-assets-list-item" aria-pressed={item.key === selected?.key} onClick={() => choose(item.key)}>
                                            <span className="asset-studio-card-media">
                                                {item.image ? <AssetThumb id={item.image} /> : <span className="ppt-asset-placeholder">{item.job?.status === "failed" ? <AlertCircle size={21} /> : <Images size={21} />}</span>}
                                                {item.pageCount > 0 && (
                                                    <span className="ppt-asset-lock" title="已固定到页面">
                                                        <Lock size={12} />
                                                    </span>
                                                )}
                                            </span>
                                            <span className="asset-studio-card-body">
                                                <strong>{item.title}</strong>
                                                <span>{item.status}</span>
                                            </span>
                                        </button>
                                    ))}
                                </div>
                            )}
                            {!shown.length && !editor.assetError && (
                                <EmptyState
                                    icon={Images}
                                    title={editor.assetsLoading ? "正在读取项目资产…" : filter === "all" ? "项目还没有参考元素" : "没有符合筛选的设定"}
                                    description={filter === "all" && !editor.assetsLoading ? "新增设定，或关联已有素材。" : undefined}
                                />
                            )}
                        </div>
                    </div>
                    <aside className="asset-studio-side ppt-assets-detail thin-scrollbar" tabIndex={-1} aria-label="参考元素设定" ref={detail}>
                        {selected ? (
                            <AssetInspector
                                key={JSON.stringify([selected.key, baseline])}
                                baseline={baseline}
                                asset={active}
                                versionId={version?.id}
                                hero={version?.resourceId || candidate}
                                candidate={candidate}
                                imagePending={imagePending}
                                imageFailed={imageJob?.status === "failed"}
                                inferred={Boolean(need?.pages.length)}
                                disabled={unavailable}
                                onSave={saveSetting}
                                onImage={acceptImage}
                                onPickVersion={(id) => setSelection({ key: selected.key, versionId: id })}
                                onGenerate={() => onGenerateReference(elementKey, elementPageId || undefined)}
                                preventGenerate={!canGenerate || editor.preparationBlocked}
                                renderPromptActions={(dirty) => (
                                    <div className="ppt-asset-inline-actions">
                                        <Button
                                            type="text"
                                            size="small"
                                            icon={<Sparkles size={14} />}
                                            disabled={dirty || unavailable || editor.preparationBlocked || !canBreakdown || Boolean(promptJob && imagePPTPending(promptJob))}
                                            onClick={() => onWritePrompt(elementKey, elementPageId || undefined)}
                                        >
                                            AI 编写
                                        </Button>
                                        {promptJob && imagePPTPending(promptJob) && <span role="status">正在编写提示词…</span>}
                                        {promptJob?.proposal && (
                                            <Button type="link" size="small" disabled={dirty || editor.blocked} onClick={() => editor.showProposal(promptJob)}>
                                                审阅提示词
                                            </Button>
                                        )}
                                        {promptJob?.status === "failed" && (
                                            <span className="ppt-muted" role="status">
                                                编写失败
                                            </span>
                                        )}
                                    </div>
                                )}
                                usage={
                                    <div className="ppt-asset-usage">
                                        <div className="ppt-asset-usage-title">
                                            <strong>{active ? "页面引用" : "关联页面"}</strong>
                                            {focusedPages.length > 0 && <Lock size={13} aria-hidden />}
                                        </div>
                                        {focusedPages.length ? (
                                            <div className="ppt-asset-inline-actions">
                                                {focusedPages.map((page) => (
                                                    <Button key={page.id} size="small" onClick={() => onOpenPage(page.id)}>
                                                        第 {page.number} 页
                                                    </Button>
                                                ))}
                                            </div>
                                        ) : (
                                            <span className="ppt-muted">{active ? "此版本尚未引用" : "尚未关联页面"}</span>
                                        )}
                                        {active && version && (
                                            <div className="ppt-asset-inline-actions">
                                                <Button disabled={unavailable || editor.blocked || !draft?.pages.length} onClick={() => setTarget({ assetId: active.id, versionId: version.id, mode: "bind" })}>
                                                    固定到页面
                                                </Button>
                                                {!!assetPages.get(active.id) && (
                                                    <Button disabled={unavailable || editor.blocked} onClick={() => setTarget({ assetId: active.id, versionId: version.id, mode: "switch" })}>
                                                        更新引用版本
                                                    </Button>
                                                )}
                                            </div>
                                        )}
                                        {!!need?.pages.length && (
                                            <Select
                                                aria-label="绑定已有元素"
                                                placeholder="绑定已有元素"
                                                disabled={unavailable || !currentAssets.length}
                                                options={currentAssets.map((asset) => ({ value: asset.id, label: asset.title }))}
                                                onChange={bindExisting}
                                            />
                                        )}
                                    </div>
                                }
                            />
                        ) : (
                            <EmptyState icon={Images} size="compact" title="选择一个设定查看详情" />
                        )}
                    </aside>
                </div>
            ) : (
                <div className="ppt-asset-audit thin-scrollbar" aria-label="按页核查参考元素">
                    {draft?.pages.length ? (
                        <ol>
                            {draft.pages.map((page, index) => (
                                <li key={page.id}>
                                    <header>
                                        <h3>
                                            第 {index + 1} 页 · {page.title || "未命名页面"}
                                        </h3>
                                        <Button type="text" icon={<ArrowUpRight size={15} />} onClick={() => onOpenPage(page.id)}>
                                            打开文稿
                                        </Button>
                                    </header>
                                    <div className="ppt-asset-inline-actions">
                                        {page.assetRefs?.map((ref) => (
                                            <Button
                                                key={ref.assetId}
                                                icon={<Lock size={13} />}
                                                onClick={() => choose(assetKey(ref.assetId), ref.versionId, true)}
                                                disabled={!projectVersions.has(ref.assetId) || !currentAssets.some((item) => item.id === ref.assetId)}
                                            >
                                                {currentAssets.find((item) => item.id === ref.assetId)?.title || "素材暂不可用"} · {imagePPTAssetVersionLabel(catalog, ref.assetId, ref.versionId)}
                                            </Button>
                                        ))}
                                        {Array.from(new Set((page.assetNeeds || []).map(needKey))).map((key) => {
                                            const entry = needs.get(key);
                                            if (!entry) return null;
                                            const status = items.find((item) => item.key === entry.selectionKey)?.status;
                                            return (
                                                <Button key={key} icon={<Images size={15} />} onClick={() => choose(entry.selectionKey, undefined, true)}>
                                                    {entry.title} · {status}
                                                </Button>
                                            );
                                        })}
                                        {!page.assetRefs?.length && !page.assetNeeds?.length && <span className="ppt-muted">未引用参考元素</span>}
                                    </div>
                                </li>
                            ))}
                        </ol>
                    ) : (
                        <EmptyState icon={Images} title="项目还没有文稿页" />
                    )}
                </div>
            )}
            {creating && <CreateAssetSetting onClose={() => setCreating(false)} onCreate={createSetting} />}
            {importing && (
                <AssetLibraryPickerModal
                    open
                    title="关联已有素材"
                    mediaKinds={["image"]}
                    multiple={false}
                    categoryLabels={{ all: "全部" }}
                    items={accountAssets.map((asset) => {
                        const image = asset.versions.find(({ id }) => id === asset.latestVersionId);
                        return { id: asset.id, title: asset.title, category: "all", kindLabel: "参考图", mediaKind: "image", imageStorageKey: image && resourceStorageKey(image.resourceId), imageFit: "contain", description: asset.note };
                    })}
                    emptyTitle="暂无可关联的 PPT 素材"
                    confirmLabel={() => "关联到项目"}
                    onClose={() => setImporting(false)}
                    onConfirm={async ([id]) => {
                        if (id && !unavailable) attach(id);
                    }}
                />
            )}
            {target && <AssetImpactDialog editor={editor} target={target} onAfterClose={() => setTarget(null)} onDone={(count) => setNotice("已更新 " + count + " 页的引用。")} />}
        </section>
    );
}

function AssetInspector({
    baseline,
    asset,
    versionId,
    hero,
    candidate,
    imagePending,
    imageFailed,
    inferred,
    disabled,
    preventGenerate,
    onSave,
    onImage,
    onPickVersion,
    onGenerate,
    renderPromptActions,
    usage,
}: {
    baseline: ElementFields;
    asset?: ImagePPTAsset;
    versionId?: string;
    hero?: string;
    candidate?: string;
    imagePending: boolean;
    imageFailed: boolean;
    inferred: boolean;
    disabled: boolean;
    preventGenerate: boolean;
    onSave: (value: ElementFields) => Promise<boolean>;
    onImage: (id: string, fields: ElementFields) => Promise<boolean>;
    onPickVersion: (id: string) => void;
    onGenerate: () => void;
    renderPromptActions: (dirty: boolean) => ReactNode;
    usage: ReactNode;
}) {
    const [fields, setFields] = useState(baseline);
    const [selectedImage, setSelectedImage] = useState("");
    const [uploading, setUploading] = useState(false);
    const [preview, setPreview] = useState("");
    const [working, setWorking] = useState(false);
    const [error, setError] = useState("");
    const dirty = fields.title !== baseline.title || fields.note !== baseline.note || fields.prompt !== baseline.prompt;
    const locked = disabled || working || uploading;
    const valid = Boolean(fields.title.trim() && (!inferred || fields.prompt.trim()));
    const apply = async (resourceId?: string) => {
        if (locked || !valid) return;
        setWorking(true);
        setError("");
        try {
            const setting = checkedSettings(fields, inferred);
            if (!resourceId) await onSave(setting);
            else {
                if (asset && dirty && !(await onSave(setting))) return;
                if (await onImage(resourceId, setting)) setSelectedImage("");
            }
        } catch (cause) {
            setError(imagePPTError(cause));
        } finally {
            setWorking(false);
        }
    };
    return (
        <div className="asset-studio-inspector">
            <div className="asset-studio-hero">
                {hero ? (
                    <>
                        <AssetThumb id={hero} alt={baseline.title} />
                        <button type="button" className="ppt-asset-zoom" aria-label={"放大查看" + baseline.title + "的参考图"} onClick={() => setPreview(hero)}>
                            <Maximize2 size={15} />
                        </button>
                    </>
                ) : (
                    <span className="ppt-asset-placeholder">{imagePending ? "参考图生成中…" : imageFailed ? "参考图生成失败" : "尚未生成参考图"}</span>
                )}
            </div>
            <div className="ppt-asset-inspector-title">
                <h3>元素设定</h3>
                {imagePending && hero && <span role="status">参考图生成中…</span>}
            </div>
            <ElementSettingFields value={fields} disabled={locked} showAppearance={!inferred} onChange={setFields} promptActions={renderPromptActions(dirty)} />
            {usage}
            <div className="asset-studio-actions">
                <Button disabled={locked || !dirty || !valid} onClick={() => void apply()}>
                    保存设定
                </Button>
                <Button type="primary" disabled={locked || dirty || preventGenerate || imagePending} icon={<RefreshCw size={15} />} title={dirty ? "请先保存设定" : undefined} onClick={onGenerate}>
                    {asset ? "重新生成参考图" : "生成参考图"}
                </Button>
                <div className="asset-studio-wide">
                    <ReferenceEditor ids={selectedImage ? [selectedImage] : []} onChange={(ids) => setSelectedImage(ids[0] || "")} onUploadingChange={setUploading} disabled={disabled || working} maxCount={1} showActions />
                </div>
                {selectedImage && (
                    <Button className="asset-studio-wide" disabled={locked || !valid} onClick={() => void apply(selectedImage)}>
                        {asset ? "将选中图片保存为新版本" : inferred ? "采用选中图片并绑定对应页" : "将选中图片用作参考图"}
                    </Button>
                )}
            </div>
            {candidate && (
                <div className="ppt-asset-candidate">
                    {hero !== candidate && (
                        <button type="button" aria-label="放大查看待采用参考图" onClick={() => setPreview(candidate)}>
                            <AssetThumb id={candidate} />
                        </button>
                    )}
                    <div>
                        <strong>待采用参考图</strong>
                        <Button disabled={locked || !valid} onClick={() => void apply(candidate)}>
                            {asset ? "保存为新版本" : inferred ? "采用参考图并绑定对应页" : "采用为参考图"}
                        </Button>
                    </div>
                </div>
            )}
            {asset && (
                <section className="ppt-asset-versions" aria-label="参考图版本记录">
                    <h4>版本记录</h4>
                    {[...asset.versions].reverse().map((version) => (
                        <button key={version.id} className="ppt-asset-version" type="button" aria-pressed={version.id === versionId} onClick={() => onPickVersion(version.id)}>
                            <span className="ppt-asset-version-thumb">
                                <AssetThumb id={version.resourceId} />
                            </span>
                            <span>
                                <strong>
                                    v{version.version}
                                    {version.id === asset.latestVersionId ? " · 最新" : ""}
                                </strong>
                                <small>{version.note || new Date(version.createdAt).toLocaleDateString()}</small>
                            </span>
                        </button>
                    ))}
                </section>
            )}
            {error && <Alert type="error" showIcon message={error} />}
            {preview && <CanvasImagePreview storageKey={resourceStorageKey(preview)} alt={baseline.title} onClose={() => setPreview("")} />}
        </div>
    );
}

function CreateAssetSetting({ onClose, onCreate }: { onClose: () => void; onCreate: (fields: ElementFields) => void }) {
    const [fields, setFields] = useState<ElementFields>({ title: "", note: "", prompt: "" });
    const [error, setError] = useState("");
    return (
        <AppModal
            className="image-ppt ppt-asset-modal"
            title="新增设定"
            open
            width={600}
            okText="保存设定"
            onCancel={onClose}
            okButtonProps={{ disabled: !fields.title.trim() }}
            onOk={() => {
                try {
                    onCreate(checkedSettings(fields));
                } catch (cause) {
                    setError(imagePPTError(cause));
                }
            }}
        >
            <div className="ppt-asset-form">
                <ElementSettingFields value={fields} onChange={setFields} disabled={false} />
                {error && <Alert type="error" showIcon message={error} />}
            </div>
        </AppModal>
    );
}

function AssetImpactDialog({ editor, target, onAfterClose, onDone }: { editor: ImagePPTEditor; target: Target; onAfterClose: () => void; onDone: (count: number) => void }) {
    const [open, setOpen] = useState(true);
    const [pageIds, setPageIds] = useState(() => editor.selectedIds.filter((id) => editor.server?.pages.some((page) => page.id === id)));
    const [mode, setMode] = useState(target.mode);
    const [preview, setPreview] = useState<ImagePPTAssetImpact | null>(null);
    const server = editor.server;
    const input: ImagePPTAssetApplyInput = { expectedRevision: server?.revision || 0, versionId: target.versionId, pageIds, mode };
    const key = imagePPTAssetInputKey(server?.id || "", target.assetId, input);
    const currentPreview = preview && key === imagePPTAssetInputKey(preview.projectId, preview.assetId, { expectedRevision: preview.revision, versionId: preview.versionId, mode: preview.mode, pageIds: preview.pageIds }) ? preview : null;
    const counts = currentPreview && imagePPTAssetImpactCounts(currentPreview);
    const locked = Boolean(editor.busy);
    const disabled = editor.blocked || editor.catalogConflict || editor.assetsLoading || Boolean(editor.assetError);
    const asset = editor.assets?.assets.find((item) => item.id === target.assetId);
    const updateSelection = (ids: string[]) => {
        setPageIds(ids);
        setPreview(null);
    };
    return (
        <AppModal
            className="image-ppt ppt-asset-modal"
            title="预览固定版本引用的影响"
            open={open}
            afterClose={onAfterClose}
            onCancel={() => !locked && setOpen(false)}
            closable={!locked}
            maskClosable={false}
            width={880}
            footer={
                <>
                    <Button disabled={locked} onClick={() => setOpen(false)}>
                        取消
                    </Button>
                    <Button
                        disabled={disabled || !pageIds.length}
                        loading={editor.busy === "预览素材影响"}
                        onClick={async () => {
                            setPreview(null);
                            setPreview(await editor.previewAsset(target.assetId, input));
                        }}
                    >
                        重新预览影响
                    </Button>
                    <Button
                        type="primary"
                        loading={editor.busy === "应用固定素材版本"}
                        disabled={disabled || !currentPreview?.changedPageIds.length}
                        onClick={async () => {
                            if (currentPreview) {
                                if (await editor.applyAsset(target.assetId, input, currentPreview)) {
                                    onDone(currentPreview.changedPageIds.length);
                                    setOpen(false);
                                } else setPreview(null);
                            }
                        }}
                    >
                        确认更新 {counts?.changed || 0} 页
                    </Button>
                </>
            }
        >
            <div className="ppt-asset-impact">
                <p>
                    <strong>
                        {asset?.title || "固定素材"} · {imagePPTAssetVersionLabel(editor.assets, target.assetId, target.versionId)}
                    </strong>
                </p>
                <p className="ppt-muted">仅处理当前 PPT 所选页。其他 PPT 不会被此次操作更新；整页候选历史与素材版本历史相互独立。</p>
                <label className="ppt-field">
                    应用方式
                    <Select
                        aria-label="应用方式"
                        value={mode}
                        disabled={locked}
                        onChange={(value) => {
                            setMode(value);
                            setPreview(null);
                        }}
                        options={[
                            { value: "bind", label: "引用 / 替换所选页的此素材版本" },
                            { value: "switch", label: "仅更新所选页中已绑定此素材的页面" },
                        ]}
                    />
                </label>
                <div className="ppt-deck-controls">
                    <Button disabled={locked} onClick={() => updateSelection(server?.pages.map((page) => page.id) || [])}>
                        明确选择全稿
                    </Button>
                    <Button disabled={locked || !editor.activeId} onClick={() => updateSelection([editor.activeId])}>
                        只选择当前页
                    </Button>
                    <Button disabled={locked} onClick={() => updateSelection([])}>
                        清空选择
                    </Button>
                    <span className="ppt-muted">已选 {pageIds.length} 页</span>
                </div>
                {!pageIds.length && <Alert type="info" message="请选择页面；未选择时不会默认应用到全稿。" />}
                {editor.dirty && <Alert type="warning" message="页面草稿未保存，请先保存后再预览与应用。" />}
                {editor.error && <Alert type="error" showIcon message={editor.error} description="此次请求未应用部分页面。修复问题后需重新预览。" />}
                {counts && (
                    <div className="ppt-asset-impact-counts" role="status">
                        <strong>实际变更 {counts.changed} 页</strong>
                        <span>已是目标版本 {counts.alreadyTarget} 页</span>
                        <span>未选保留 {counts.unselected} 页</span>
                        <span>跳过 {counts.skipped} 页（所选但未绑定）</span>
                    </div>
                )}
                {!currentPreview && <p className="ppt-muted">先核对页面选择，再预览影响；改变选择或项目修订后必须重新预览。参考图去重后最多 32 张，资源或数量校验失败会阻断整个请求。</p>}
                <ol className="ppt-asset-impact-pages">
                    {server?.pages.map((page, index) => {
                        const row = currentPreview?.pages.find((item) => item.pageId === page.id);
                        const current = page.assetRefs?.find((ref) => ref.assetId === target.assetId)?.versionId || "";
                        const before = imagePPTAssetVersionLabel(editor.assets, target.assetId, current);
                        const after = imagePPTAssetVersionLabel(editor.assets, target.assetId, target.versionId);
                        const status =
                            row?.status === "changed"
                                ? before + " → " + after + (row.willBeStale ? "；已采用图将需更新" : "；页面输入将变化")
                                : row?.status === "alreadyTarget"
                                  ? "已是 " + after + "，无变更"
                                  : row?.status === "skipped"
                                    ? "跳过：所选页未绑定此素材"
                                    : row?.status === "unselected"
                                      ? "未选保留：" + (current ? before : "未绑定")
                                      : "当前：" + before;
                        return (
                            <li key={page.id}>
                                <Checkbox
                                    checked={pageIds.includes(page.id)}
                                    disabled={locked}
                                    onChange={(event) => updateSelection(event.target.checked ? [...pageIds, page.id] : pageIds.filter((id) => id !== page.id))}
                                    aria-label={"选择第 " + (index + 1) + " 页 " + page.title}
                                />
                                <div>
                                    <strong>
                                        第 {index + 1} 页 · {page.title || "未命名页面"}
                                    </strong>
                                    <p>{status}</p>
                                </div>
                                {row?.status === "changed" && <Tag color="warning">将更新</Tag>}
                            </li>
                        );
                    })}
                </ol>
            </div>
        </AppModal>
    );
}

export function PageAssetReferences({ editor, pageId }: { editor: ImagePPTEditor; pageId: string }) {
    const headingRef = useRef<HTMLHeadingElement>(null);
    const page = editor.draft?.pages.find((item) => item.id === pageId);
    const updatePage = (change: (page: ImagePPTPageDraft) => ImagePPTPageDraft) => editor.update((draft) => ({ ...draft, pages: draft.pages.map((item) => (item.id === pageId ? change(item) : item)) }));
    let referenceCount: number | null = null;
    try {
        if (editor.draft && editor.assets) referenceCount = imagePPTReferenceIds(editor.draft, page, editor.assets).length;
    } catch {
        /* Invalid fixed pairs stay visible and generation remains blocked by its resolver. */
    }
    return (
        <section className="ppt-page-assets">
            <h3 ref={headingRef} tabIndex={-1} className="ppt-section-title">
                本页固定参考元素
            </h3>
            <p className="ppt-muted">素材输入版本；整页生成结果在“候选历史”中单独采用。</p>
            {Boolean(page?.assetRefs?.length) && (
                <label className="ppt-field">
                    原样合成到本页右侧
                    <Select
                        aria-label="原样合成素材"
                        allowClear
                        placeholder="选择一张需要原样保留的图片"
                        disabled={Boolean(editor.busy) || !editor.assets}
                        value={page?.originalAssetId}
                        options={page?.assetRefs?.map(({ assetId }) => ({ value: assetId, label: editor.assets?.assets.find((item) => item.id === assetId)?.title || assetId }))}
                        onChange={(originalAssetId) => updatePage((item) => ({ ...item, originalAssetId, assetRefs: item.assetRefs?.map((ref) => (ref.assetId === originalAssetId ? { ...ref, usage: undefined } : ref)) }))}
                    />
                    <span className="ppt-muted">生成时留出右侧图位，采用候选时将固定版本原图等比合成进整页。</span>
                </label>
            )}
            {page?.assetRefs?.length ? (
                <ul>
                    {page.assetRefs.map((ref) => {
                        const asset = editor.assets?.assets.find((item) => item.id === ref.assetId);
                        return (
                            <li key={ref.assetId}>
                                <strong>{asset?.title || "素材暂不可用"}</strong>
                                <span>{imagePPTAssetVersionLabel(editor.assets, ref.assetId, ref.versionId)}</span>
                                {page.originalAssetId === ref.assetId ? (
                                    <span>原样合成</span>
                                ) : (
                                    <Select<"appearance" | "background">
                                        aria-label={(asset?.title || "素材") + "的用途"}
                                        size="small"
                                        options={[
                                            { value: "appearance", label: "外观参考" },
                                            { value: "background", label: "用作背景" },
                                        ]}
                                        value={ref.usage || "appearance"}
                                        disabled={Boolean(editor.busy) || editor.conflict}
                                        onChange={(usage) => updatePage((item) => ({ ...item, assetRefs: item.assetRefs?.map((value) => (value.assetId === ref.assetId ? { ...value, usage: usage === "background" ? usage : undefined } : value)) }))}
                                    />
                                )}
                                <Button
                                    aria-label={"移除" + (asset?.title || "此") + "素材引用"}
                                    disabled={Boolean(editor.busy)}
                                    onClick={() => {
                                        updatePage((item) => ({ ...item, assetRefs: item.assetRefs?.filter((value) => value.assetId !== ref.assetId), originalAssetId: item.originalAssetId === ref.assetId ? undefined : item.originalAssetId }));
                                        requestAnimationFrame(() => headingRef.current?.focus());
                                    }}
                                >
                                    移除引用
                                </Button>
                            </li>
                        );
                    })}
                </ul>
            ) : (
                <p className="ppt-muted">本页未绑定元素。可在「参考元素」中选择图片版本并固定到本页。</p>
            )}
            <p className="ppt-muted">全局、本页及素材参考图去重合计：{referenceCount === null ? "待校验" : referenceCount + " / 32"}</p>
        </section>
    );
}
