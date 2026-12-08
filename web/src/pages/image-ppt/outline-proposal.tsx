import { useRef, useState } from "react";
import { Alert, Button, Checkbox, Grid, Input, Select } from "antd";
import { ArrowDown, ArrowUp, ChevronDown, GripVertical, Plus, X } from "lucide-react";
import { AppModal } from "@/components/ui/product/app-modal";
import { blankImagePPTPage, imagePPTError, readImagePPTOutlineProposal, type ImagePPTDocument, type ImagePPTOutlineAsset, type ImagePPTPageDraft, type ImagePPTPlan } from "@/services/api/image-ppt";
import { imagePPTProjectAssetRefs } from "@/services/image-ppt-assets";
import { imagePPTFixedPageCount } from "@/services/image-ppt-creation";
import { applyImagePPTLayout, IMAGE_PPT_LAYOUTS, readImagePPTLayout } from "@/services/image-ppt-layout";
import { applyImagePPTOutlineAssets, imagePPTOutlineCitations } from "@/services/image-ppt-outline";
import { resolveImagePPTCitation } from "@/services/image-ppt-project-documents";
import type { ImagePPTEditor, ImagePPTProposal } from "./use-image-ppt-editor";

type OutlineRow = { page: ImagePPTPageDraft; targetId?: string; layoutId?: string; assets: ImagePPTOutlineAsset[]; selected: boolean };

export function ImagePPTPlanFields({ value, onChange, disabled }: { value?: ImagePPTPlan; onChange: (plan: Required<ImagePPTPlan>) => void; disabled?: boolean }) {
    const { objective = "", coreMessage = "" } = value || {};
    return (
        <div className="ppt-field">
            <label className="ppt-field">
                整稿目标
                <Input value={objective} maxLength={600} disabled={disabled} onChange={(event) => onChange({ objective: event.target.value, coreMessage })} />
            </label>
            <label className="ppt-field">
                核心结论
                <Input.TextArea rows={2} value={coreMessage} maxLength={600} disabled={disabled} onChange={(event) => onChange({ objective, coreMessage: event.target.value })} />
            </label>
        </div>
    );
}

export function PageSourceCitations({ page, sources }: { page: ImagePPTPageDraft; sources: ImagePPTDocument["sourceDocuments"] }) {
    const citations = (page.sourceCitations ?? []).flatMap((citation) => resolveImagePPTCitation(citation, sources) ?? []);
    if (!citations.length) return null;
    return (
        <div className="ppt-field" aria-label="本页资料出处">
            {citations.map(({ source, passage }) => (
                <details key={JSON.stringify([source.id, passage.number])}>
                    <summary>
                        {source.fileName} · {passage.label}
                    </summary>
                    <Input.TextArea aria-label={`${source.fileName} ${passage.label}`} rows={4} readOnly value={passage.text} />
                </details>
            ))}
        </div>
    );
}

export function OutlineProposalDialog({ editor, proposal, onApplied }: { editor: ImagePPTEditor; proposal: ImagePPTProposal; onApplied: () => void }) {
    const draft = editor.draft!;
    const { generation } = proposal;
    const revise = generation.purpose === "rewrite";
    const insert = generation.purpose === "insert";
    const singlePage = revise || insert;
    const preservePages = !singlePage && draft.pages.length > 0;
    const anchorIndex = draft.pages.findIndex(({ id }) => id === generation.pageId);
    const [error, setError] = useState("");
    const [{ rows: initialRows, plan: initialPlan, readError }] = useState(() => {
        try {
            const { rows, plan } = readImagePPTOutlineProposal(proposal.value, singlePage ? 1 : preservePages ? draft.pages.length : undefined);
            const hasTargets = rows.some(({ targetId }) => targetId);
            const plannedRows = preservePages && hasTargets ? draft.pages.map(({ id }) => rows.find(({ targetId }) => targetId === id)) : rows;
            if (plannedRows.some((row) => !row)) throw new Error("提案的页面和原稿不一致，请重新规划。");
            return {
                rows: plannedRows.map((row, index): OutlineRow => {
                    const { page, layoutId, assets } = row!;
                    const original = preservePages ? draft.pages[index] : undefined;
                    const layout = readImagePPTLayout(original?.description || "");
                    return {
                        page: original
                            ? {
                                  ...page,
                                  title: original.title,
                                  content: original.content,
                                  notes: original.notes || page.notes,
                                  conclusion: original.conclusion || page.conclusion,
                                  description: layout.text.trim() ? layout.text : page.description,
                              }
                            : page,
                        targetId: revise ? generation.pageId : original?.id,
                        layoutId: layout.layout?.id || layoutId,
                        assets,
                        selected: true,
                    };
                }),
                plan: { objective: draft.plan?.objective || plan.objective, coreMessage: draft.plan?.coreMessage || plan.coreMessage },
                readError: "",
            };
        } catch (cause) {
            return { rows: [], plan: { objective: "", coreMessage: "" }, readError: cause instanceof SyntaxError ? "模型返回的分页格式有误，请重新生成提案。" : imagePPTError(cause) };
        }
    });
    const [plan, setPlan] = useState(initialPlan);
    const [rows, setRows] = useState(initialRows);
    const [activeId, setActiveId] = useState(initialRows[0]?.page.id ?? "");
    const { md: wide } = Grid.useBreakpoint();
    const dragging = useRef("");
    const changeRow = (id: string, change: (row: OutlineRow) => OutlineRow) => setRows((current) => current.map((row) => (row.page.id === id ? change(row) : row)));
    const move = (id: string, index: number) =>
        setRows((current) => {
            const from = current.findIndex((row) => row.page.id === id);
            if (from < 0 || index < 0 || index >= current.length || index === from) return current;
            const ordered = [...current];
            ordered.splice(index, 0, ordered.splice(from, 1)[0]);
            return ordered;
        });
    const selected = rows.filter((row) => row.selected);
    const active = rows.find(({ page }) => page.id === activeId);
    const stale = proposal.revision !== editor.server?.revision || generation.revision !== editor.server?.revision || (singlePage && anchorIndex < 0);
    const projectRefs = imagePPTProjectAssetRefs(draft);
    const catalog = editor.assets?.projectId === editor.server?.id && editor.assets?.revision === editor.server?.revision ? editor.assets : null;
    const waitingForAssets = !singlePage && editor.assetsLoading && selected.some(({ assets }) => assets.some(({ assetId }) => projectRefs.some((ref) => ref.assetId === assetId)));
    const apply = () => {
        if (stale || editor.blocked || !selected.length || waitingForAssets) return;
        let accepted: ImagePPTPageDraft[];
        try {
            accepted = selected.map(({ page, targetId, layoutId, assets }) => {
                const original = draft.pages.find(({ id }) => id === targetId);
                const sourceCitations = imagePPTOutlineCitations(draft, page.sourceCitations, preservePages ? original?.sourceCitations : undefined);
                const row = {
                    ...original,
                    ...page,
                    id: original?.id ?? page.id,
                    style: original?.style ?? page.style,
                    referenceResourceIds: original?.referenceResourceIds ?? page.referenceResourceIds,
                    sourceCitations,
                    description: singlePage
                        ? page.description
                        : applyImagePPTLayout(
                              page.description,
                              IMAGE_PPT_LAYOUTS.find(({ id }) => id === layoutId),
                          ),
                };
                return singlePage ? row : applyImagePPTOutlineAssets(draft, row, assets, catalog);
            });
        } catch (cause) {
            setError(imagePPTError(cause));
            return;
        }
        if (!preservePages && accepted.some((page) => !page.title.trim())) {
            setError("请给每个选中的页面填写标题。");
            return;
        }
        let pages: ImagePPTPageDraft[];
        if (insert) {
            pages = [...draft.pages.slice(0, anchorIndex + 1), ...accepted, ...draft.pages.slice(anchorIndex + 1)];
        } else {
            const targets = new Set(selected.map((row) => row.targetId));
            let index = 0;
            pages = draft.pages.map((page) => (targets.has(page.id) ? accepted[index++] : page));
            pages.push(...accepted.slice(index));
        }
        const fixed = !draft.pages.length ? imagePPTFixedPageCount(draft.outline) : undefined;
        if (pages.length > 80 || (fixed !== undefined && pages.length !== fixed)) {
            setError(fixed === undefined ? "文稿最多 80 页。" : `项目指定了 ${fixed} 页，请调整选中的页数。`);
            return;
        }
        editor.update((current) => ({ ...current, pages, ...(singlePage ? {} : { plan }) }));
        editor.setActiveId(accepted[0].id);
        editor.setProposal(null);
        onApplied();
    };
    const edit = (row: OutlineRow) => {
        const { page, targetId } = row;
        const before = draft.pages.find(({ id }) => id === targetId);
        const index = rows.indexOf(row);
        const patchPage = (patch: Partial<ImagePPTPageDraft>) => changeRow(page.id, (current) => ({ ...current, page: { ...current.page, ...patch } }));
        const citations = imagePPTOutlineCitations(draft, page.sourceCitations, preservePages ? before?.sourceCitations : undefined);
        return (
            <section className="ppt-outline-proposal-page ppt-field" aria-label={`编辑第 ${index + 1} 项`}>
                {!singlePage && !preservePages && (
                    <div className="ppt-outline-editor-tools">
                        <strong>第 {index + 1} 页</strong>
                        <div className="ppt-deck-controls">
                            <Button type="text" icon={<ArrowUp size={16} />} aria-label="上移提案" title="上移" disabled={index === 0} onClick={() => move(page.id, index - 1)} />
                            <Button type="text" icon={<ArrowDown size={16} />} aria-label="下移提案" title="下移" disabled={index === rows.length - 1} onClick={() => move(page.id, index + 1)} />
                            <Button
                                type="text"
                                icon={<X size={16} />}
                                aria-label="移除提案"
                                title="移除"
                                onClick={() => {
                                    setActiveId((rows[index + 1] ?? rows[index - 1])?.page.id ?? "");
                                    setRows((current) => current.filter((item) => item.page.id !== page.id));
                                }}
                            />
                        </div>
                    </div>
                )}
                <div className={revise && before ? "ppt-outline-comparison" : "ppt-field"}>
                    {revise && before && (
                        <div className="ppt-outline-original ppt-field">
                            <strong>当前页面</strong>
                            <span>{before.title}</span>
                            <p>{before.content || "暂无正文"}</p>
                        </div>
                    )}
                    <div className="ppt-field">
                        {revise && <strong>修改提案</strong>}
                        <label className="ppt-field">
                            标题
                            <Input value={page.title} maxLength={80} readOnly={preservePages} onChange={(event) => patchPage({ title: event.target.value })} />
                        </label>
                        <label className="ppt-field">
                            正文
                            <Input.TextArea rows={revise ? 7 : 6} maxLength={20000} value={page.content} readOnly={preservePages} onChange={(event) => patchPage({ content: event.target.value })} />
                        </label>
                    </div>
                </div>
                {!singlePage && (
                    <>
                        <label className="ppt-field">
                            本页结论
                            {before?.conclusion && preservePages ? <Input value={page.conclusion || ""} readOnly /> : <Input value={page.conclusion || ""} maxLength={500} onChange={(event) => patchPage({ conclusion: event.target.value })} />}
                        </label>
                        <label className="ppt-field">
                            建议版式
                            <Select
                                aria-label="建议版式"
                                value={IMAGE_PPT_LAYOUTS.some(({ id }) => id === row.layoutId) ? row.layoutId : undefined}
                                allowClear
                                placeholder="自由版式"
                                onChange={(layoutId) => changeRow(page.id, (current) => ({ ...current, layoutId }))}
                                options={IMAGE_PPT_LAYOUTS.map(({ id, label }) => ({ value: id, label }))}
                            />
                        </label>
                    </>
                )}
                <details>
                    <summary>画面描述和演讲备注</summary>
                    <label className="ppt-field">
                        画面描述
                        <Input.TextArea rows={2} maxLength={12000} value={page.description} onChange={(event) => patchPage({ description: event.target.value })} />
                    </label>
                    <label className="ppt-field">
                        演讲备注
                        <Input.TextArea rows={2} maxLength={20000} value={page.notes} onChange={(event) => patchPage({ notes: event.target.value })} />
                    </label>
                </details>
                {!singlePage && (page.evidence || citations.length) ? (
                    <details>
                        <summary>{citations.length ? `资料出处 · ${citations.length} 处` : "资料出处待补"}</summary>
                        <label className="ppt-field">
                            证据摘要
                            <Input.TextArea rows={2} maxLength={1600} value={page.evidence || ""} onChange={(event) => patchPage({ evidence: event.target.value })} />
                        </label>
                        <PageSourceCitations page={{ ...page, sourceCitations: citations }} sources={draft.sourceDocuments} />
                    </details>
                ) : (
                    <PageSourceCitations page={{ ...page, sourceCitations: citations }} sources={draft.sourceDocuments} />
                )}
                {!singlePage && row.assets.length > 0 && (
                    <details>
                        <summary>参考元素 · {row.assets.length} 项</summary>
                        <ul className="ppt-page-assets">
                            {row.assets.map((asset, itemIndex) => {
                                const ref = before?.assetRefs?.find(({ assetId }) => assetId === asset.assetId);
                                const current = ref || projectRefs.find(({ assetId }) => assetId === asset.assetId);
                                const option = catalog?.assets.find(({ id }) => id === current?.assetId);
                                const version = option?.versions.find(({ id }) => id === current?.versionId);
                                const usage = ref ? (before?.originalAssetId === ref.assetId ? "original" : ref.usage) : asset.usage;
                                return (
                                    <li key={itemIndex}>
                                        <strong title={asset.prompt}>{option?.title || asset.title}</strong>
                                        <span>{version ? `v${version.version} · ${usage === "original" ? "原样合成" : usage === "background" ? "背景参考" : "外观参考"}` : "待补图"}</span>
                                        {!ref && (
                                            <Button
                                                size="small"
                                                type="text"
                                                icon={<X size={14} />}
                                                aria-label={`移除${asset.title}建议`}
                                                onClick={() => changeRow(page.id, (current) => ({ ...current, assets: current.assets.filter((_, index) => index !== itemIndex) }))}
                                            />
                                        )}
                                    </li>
                                );
                            })}
                        </ul>
                    </details>
                )}
            </section>
        );
    };
    return (
        <AppModal
            className="image-ppt ppt-workflow-modal"
            open
            width={900}
            title={revise ? "审阅本页改写" : insert ? "审阅新增页面" : "审阅逐页大纲"}
            okText={`采纳所选 ${selected.length} 页`}
            okButtonProps={{ disabled: !selected.length || stale || editor.blocked || waitingForAssets }}
            onCancel={() => editor.setProposal(null)}
            onOk={apply}
        >
            {stale && <Alert type="warning" showIcon message="原稿已更新，请基于最新文稿生成提案。" />}
            {readError && <Alert type="error" showIcon message={readError} />}
            {!singlePage && !readError && (
                <details className="ppt-outline-original" open>
                    <summary>整稿目标与核心结论</summary>
                    <ImagePPTPlanFields value={plan} onChange={setPlan} />
                </details>
            )}
            {preservePages && !readError && <p className="ppt-muted">沿用原稿页序和文案，可选择需要补充画面方案的页面。</p>}
            {singlePage && active && edit(active)}
            {!singlePage && !readError && (
                <div className={wide ? "ppt-outline-layout is-wide" : "ppt-outline-layout"}>
                    <nav className="ppt-outline-index" aria-label="提案页目录">
                        <ol>
                            {rows.map((row, index) => {
                                const { page } = row;
                                const current = page.id === activeId;
                                return (
                                    <li
                                        key={page.id}
                                        onDragOver={
                                            wide && !preservePages
                                                ? (event) => {
                                                      if (dragging.current) event.preventDefault();
                                                  }
                                                : undefined
                                        }
                                        onDrop={
                                            wide && !preservePages
                                                ? (event) => {
                                                      if (!dragging.current) return;
                                                      event.preventDefault();
                                                      move(dragging.current, index);
                                                      dragging.current = "";
                                                  }
                                                : undefined
                                        }
                                    >
                                        <div className="ppt-outline-index-row">
                                            <Checkbox aria-label={`采纳第 ${index + 1} 页`} checked={row.selected} onChange={(event) => changeRow(page.id, (item) => ({ ...item, selected: event.target.checked }))} />
                                            <button type="button" aria-current={wide && current ? "true" : undefined} aria-expanded={wide ? undefined : current} onClick={() => setActiveId(!wide && current ? "" : page.id)}>
                                                <span className="ppt-muted">{index + 1}</span>
                                                <span>{page.title || "未命名页面"}</span>
                                                {!wide && <ChevronDown size={15} aria-hidden />}
                                            </button>
                                            {wide && !preservePages && (
                                                <span
                                                    className="ppt-outline-grip"
                                                    draggable
                                                    title="拖动排序"
                                                    onDragStart={(event) => {
                                                        dragging.current = page.id;
                                                        event.dataTransfer.setData("text/plain", page.id);
                                                    }}
                                                    onDragEnd={() => {
                                                        dragging.current = "";
                                                    }}
                                                >
                                                    <GripVertical size={15} aria-hidden />
                                                </span>
                                            )}
                                        </div>
                                        {!wide && current && edit(row)}
                                    </li>
                                );
                            })}
                        </ol>
                        {!preservePages && (
                            <Button
                                type="text"
                                icon={<Plus size={16} />}
                                disabled={rows.length >= 80}
                                onClick={() => {
                                    const page = blankImagePPTPage();
                                    setRows((current) => [...current, { page, assets: [], selected: true }]);
                                    setActiveId(page.id);
                                }}
                            >
                                添加一页
                            </Button>
                        )}
                    </nav>
                    {wide && active && edit(active)}
                </div>
            )}
            {error && <Alert type="error" showIcon message={error} />}
        </AppModal>
    );
}
