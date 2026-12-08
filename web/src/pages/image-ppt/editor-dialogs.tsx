import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { Alert, App, Button, Checkbox, Input } from "antd";
import { AppModal } from "@/components/ui/product/app-modal";
import { imagePPTCredits, imagePPTPageDocument, imagePPTPending, type ImagePPTDocument } from "@/services/api/image-ppt";
import { applyImagePPTAssetBreakdown, imagePPTElementPromptTarget, imagePPTProjectReferenceOptions, readImagePPTAssetBreakdown } from "@/services/image-ppt-assets";
import type { ImagePPTEditor } from "./use-image-ppt-editor";
import { ReferenceEditor } from "./editor-panels";
import { VisualStyleFields } from "./visual-style-fields";
import { OutlineLibraryButton } from "./outline-library-button";
import { imagePPTHasPlanningInput } from "@/services/image-ppt-project-documents";
import { ProjectSourceDocuments } from "./project-source-documents";
import { ImagePPTPlanFields, OutlineProposalDialog } from "./outline-proposal";
import { AspectRatioField } from "./aspect-ratio-field";
import { imagePPTFrame } from "@/services/image-ppt-aspect-ratio";

export function QuoteDialog({ editor }: { editor: ImagePPTEditor }) {
    const [confirmed, setConfirmed] = useState(false);
    const [clock, setClock] = useState(Date.now());
    useEffect(() => {
        setConfirmed(false);
    }, [editor.frozen]);
    useEffect(() => {
        if (!editor.frozen.length) return;
        const timer = window.setInterval(() => setClock(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [editor.frozen.length]);
    const expired = editor.frozen.some((item) => Date.parse(item.quote.expiresAt) <= clock);
    const maximum = editor.frozen.reduce((sum, item) => sum + item.quote.maxChargeMicrocredits, 0);
    return (
        <AppModal
            className="image-ppt ppt-workflow-modal"
            open={editor.frozen.length > 0}
            width={900}
            title="确认冻结报价"
            closable={!editor.busy}
            maskClosable={false}
            onCancel={() => !editor.busy && editor.setFrozen([])}
            footer={
                editor.busy ? (
                    <Button onClick={editor.stopSerial}>停止后续页面提交</Button>
                ) : (
                    <>
                        <Button onClick={() => editor.setFrozen([])}>取消</Button>
                        <Button type="primary" disabled={!confirmed || expired || editor.dirty || editor.conflict} onClick={() => void editor.runQuotes()}>
                            按此报价提交 {editor.frozen.length} 项
                        </Button>
                    </>
                )
            }
        >
            {editor.frozen.some(({ quote }) => quote.purpose === "image") && <p className="ppt-muted">图片生成后先存为候选。停止提交后续页时，已提交的任务继续运行。</p>}
            {editor.frozen.some(({ quote }) => quote.purpose === "element_image") && <p className="ppt-muted">生成完成后，可在对应元素中预览并采用参考图。</p>}
            <div className="ppt-quote-table">
                <table>
                    <thead>
                        <tr>
                            <th>页面 / 用途</th>
                            <th>模型</th>
                            <th>尺寸 / 数量</th>
                            <th>预估积分</th>
                            <th>最高扣费</th>
                        </tr>
                    </thead>
                    <tbody>
                        {editor.frozen.map(({ quote, pageTitle, skillName }) => (
                            <tr key={quote.id}>
                                <td>
                                    {pageTitle}
                                    <small>
                                        {quote.purpose === "image"
                                            ? "图片"
                                            : quote.purpose === "outline"
                                              ? "大纲提案"
                                              : quote.purpose === "assets"
                                                ? "素材拆分提案"
                                                : quote.purpose === "element_prompt"
                                                  ? "参考元素提示词"
                                                  : quote.purpose === "element_image"
                                                    ? "参考图"
                                                    : quote.purpose === "review"
                                                      ? "图片审阅报告"
                                                      : quote.purpose === "rewrite"
                                                        ? "改写本页"
                                                        : quote.purpose === "insert"
                                                          ? "新增页面"
                                                          : "视觉描述提案"}
                                    </small>
                                    {skillName && <small>Skill · {skillName}</small>}
                                </td>
                                <td>{quote.model}</td>
                                <td>
                                    {quote.purpose === "image" || quote.purpose === "element_image" ? (
                                        <>
                                            {String(quote.options.resolution || quote.options.imageResolution || "模型已确认档位")} · {quote.options.aspectRatio}
                                            <br />
                                            {quote.quantity} 张
                                        </>
                                    ) : (
                                        quote.billingMode
                                    )}
                                </td>
                                <td>
                                    {imagePPTCredits(quote.amountMicrocredits)}
                                    {quote.estimated ? "（估算）" : ""}
                                </td>
                                <td>{imagePPTCredits(quote.maxChargeMicrocredits)}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <details>
                <summary>查看实际提交的提示词</summary>
                {editor.frozen.map(({ quote, task, pageTitle }) => (
                    <label className="ppt-field" key={quote.id}>
                        {pageTitle}
                        <Input.TextArea rows={5} readOnly value={task.prompt} />
                    </label>
                ))}
            </details>
            <p>
                本批最高扣费：<strong>{imagePPTCredits(maximum)} 积分</strong>
            </p>
            <p className="ppt-muted">最早到期：{editor.frozen.length ? new Date(Math.min(...editor.frozen.map((item) => Date.parse(item.quote.expiresAt)))).toLocaleString() : ""}。后续页面报价若过期，将停止并要求重新报价。</p>
            {expired && <Alert type="warning" showIcon message="报价已过期，请取消后重新获取。" />}
            {editor.error && <Alert type="error" showIcon message={editor.error} />}
            <Checkbox checked={confirmed} disabled={Boolean(editor.busy)} onChange={(event) => setConfirmed(event.target.checked)}>
                我确认上述页面、模型、尺寸、数量与最高扣费，并同意提交。
            </Checkbox>
        </AppModal>
    );
}

export function ProposalDialog({ editor, onOutlineApplied }: { editor: ImagePPTEditor; onOutlineApplied: () => void }) {
    const proposal = editor.proposal;
    if (!proposal) return null;
    if (proposal.generation.purpose === "outline" || proposal.generation.purpose === "rewrite" || proposal.generation.purpose === "insert") {
        return <OutlineProposalDialog key={proposal.generation.id} editor={editor} proposal={proposal} onApplied={onOutlineApplied} />;
    }
    return <OtherProposalDialog editor={editor} />;
}

function OtherProposalDialog({ editor }: { editor: ImagePPTEditor }) {
    const proposal = editor.proposal;
    const [value, setValue] = useState("");
    const [error, setError] = useState("");
    useEffect(() => {
        setValue(proposal?.value || "");
        setError("");
    }, [proposal]);
    const isAssets = proposal?.generation.purpose === "assets";
    const isElementPrompt = proposal?.generation.purpose === "element_prompt";
    const element = isElementPrompt && editor.draft ? imagePPTElementPromptTarget(editor.draft, editor.assets, proposal.generation.elementKey || "", proposal.generation.pageId) : undefined;
    const promptTooLong = isElementPrompt && new TextEncoder().encode(value.trim()).length > 6000;
    let assetRows: ReturnType<typeof readImagePPTAssetBreakdown> | null = null;
    if (isAssets && value.trim()) {
        try {
            assetRows = readImagePPTAssetBreakdown(value);
        } catch {
            // Keep the raw response available for correction.
        }
    }
    const apply = async () => {
        if (!proposal || !editor.server || editor.dirty || editor.conflict || proposal.revision !== editor.server.revision) {
            setError("项目已变化，请关闭后重新比较提案。");
            return;
        }
        try {
            if (proposal.generation.purpose === "assets") {
                if (proposal.generation.revision !== editor.server.revision || !editor.assets || editor.assets.revision !== editor.server.revision) throw new Error("文稿或素材目录已变化，请基于当前文稿重新拆分。");
                const next = applyImagePPTAssetBreakdown(value, editor.draft!, editor.assets);
                editor.update(() => next);
            } else if (isElementPrompt) {
                if (proposal.generation.revision !== editor.server.revision || !element || element.prompt !== proposal.baseline) throw new Error("参考元素已变化，请重新获取提示词提案。");
                const prompt = value.trim();
                if (!prompt || promptTooLong) throw new Error("提示词须为 1–6000 字节。");
                if (element.asset) {
                    if (!(await editor.updateAsset(element.asset.id, { prompt }))) return;
                } else if (element.draftElement) {
                    const { id } = element.draftElement;
                    editor.update((current) => ({ ...current, elementDrafts: current.elementDrafts?.map((item) => (item.id === id ? { ...item, prompt } : item)) }));
                } else if (element.need) {
                    const { title, prompt: previous } = element.need;
                    editor.update((current) => ({
                        ...current,
                        pages: current.pages.map((page) => (element.pages.some(({ id }) => id === page.id) ? { ...page, assetNeeds: page.assetNeeds?.map((need) => (need.title === title && need.prompt === previous ? { ...need, prompt } : need)) } : page)),
                    }));
                }
            } else {
                if (!editor.draft?.pages.some((page) => page.id === proposal.generation.pageId)) throw new Error("目标页面已不存在。");
                editor.update((draft) => ({ ...draft, pages: draft.pages.map((page) => (page.id === proposal.generation.pageId ? { ...page, description: value } : page)) }));
            }
            editor.setProposal(null);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "提案格式无效。");
        }
    };
    return (
        <AppModal
            className="image-ppt ppt-workflow-modal"
            open={Boolean(proposal)}
            width={1080}
            title={isAssets ? "确认参考元素与引用页面" : isElementPrompt ? `审阅提示词${element ? " · " + element.title : ""}` : "比较并确认视觉描述"}
            okText={element?.asset ? "保存提示词" : "确认写入草稿"}
            onOk={() => void apply()}
            onCancel={() => editor.setProposal(null)}
            okButtonProps={{
                disabled:
                    !value.trim() ||
                    editor.dirty ||
                    editor.conflict ||
                    Boolean(editor.busy) ||
                    (isAssets && (!assetRows || proposal.generation.revision !== editor.server?.revision)) ||
                    (isElementPrompt && (!element || promptTooLong || proposal.generation.revision !== editor.server?.revision || element.prompt !== proposal.baseline)),
            }}
        >
            <Alert
                type="info"
                message={isAssets ? "确认后会按页写入元素需求，并固定匹配到的图片版本。缺少图片的元素可在「参考元素」中补图。" : isElementPrompt ? "可先修改提案，再保存为这个元素的生图提示词。" : "仅替换目标页面的视觉描述；确认后仍需保存草稿。"}
            />
            {promptTooLong && <Alert type="warning" message="提示词最多 6000 字节，请缩短后保存。" />}
            {proposal && (
                <p className="ppt-muted">
                    生成来源：修订 {proposal.generation.revision} · {new Date(proposal.generation.createdAt).toLocaleString()}；当前保存修订：{editor.server?.revision}。
                </p>
            )}
            {proposal && proposal.generation.revision !== editor.server?.revision && <Alert type="warning" showIcon message="这是较早修订输入产生的历史提案，可能不再适合当前内容。请逐项比较后再确认，确认只会写入本地草稿。" />}
            {isAssets ? (
                <>
                    {!assetRows && <Alert type="warning" showIcon message="无法读取素材提案，可展开原始内容检查格式。" />}
                    {assetRows?.length === 0 && <p>本次提案没有素材。确认后将清除上一次的提示词需求，已绑定的图片仍保留。</p>}
                    <div className="ppt-asset-grid" aria-label="素材提案预览">
                        {assetRows?.map((row, index) => (
                            <article className="ppt-asset-card ppt-asset-card-content" key={index}>
                                <h3>{row.title}</h3>
                                <p className="ppt-muted">
                                    {row.pageIds
                                        .map((id) => {
                                            const pageIndex = editor.draft?.pages.findIndex((page) => page.id === id) ?? -1;
                                            return pageIndex >= 0 ? `第 ${pageIndex + 1} 页 ${editor.draft?.pages[pageIndex].title}` : `未知页面 ${id}`;
                                        })
                                        .join("、")}
                                </p>
                                <p className="ppt-muted">{row.assetId ? `绑定素材：${editor.assets?.assets.find((asset) => asset.id === row.assetId)?.title || row.assetId}` : "待补图"}</p>
                                <Input.TextArea aria-label={`${row.title} 生图提示词`} rows={3} readOnly value={row.prompt} />
                            </article>
                        ))}
                    </div>
                    <details>
                        <summary>编辑原始提案</summary>
                        <Input.TextArea aria-label="原始素材提案" rows={8} value={value} onChange={(event) => setValue(event.target.value)} />
                    </details>
                </>
            ) : (
                <div className="ppt-compare">
                    <label className="ppt-field">
                        当前内容
                        <Input.TextArea rows={isElementPrompt ? 8 : 18} value={proposal?.baseline || ""} readOnly />
                    </label>
                    <label className="ppt-field">
                        提案（可编辑）
                        <Input.TextArea rows={isElementPrompt ? 8 : 18} value={value} onChange={(event) => setValue(event.target.value)} />
                    </label>
                </div>
            )}
            {error && <Alert type="error" showIcon message={error} />}
        </AppModal>
    );
}

export function ProjectInputs({ editor, onPlanOutline }: { editor: ImagePPTEditor; onPlanOutline: () => void }) {
    const { modal } = App.useApp();
    const draft = editor.draft;
    const patch = (value: Partial<ImagePPTDocument>) => editor.update((current) => ({ ...current, ...value }));
    if (!draft) return null;
    return (
        <div className="ppt-settings-form">
            <label className="ppt-field">
                项目名称
                <Input maxLength={80} value={draft.title} disabled={Boolean(editor.busy)} onChange={(event) => patch({ title: event.target.value })} />
            </label>
            <AspectRatioField
                value={draft.aspectRatio}
                disabled={Boolean(editor.busy) || editor.conflict || Boolean(editor.recovery)}
                onChange={(aspectRatio) => {
                    if (aspectRatio === draft.aspectRatio) return;
                    const change = () => patch({ aspectRatio });
                    if (!editor.server?.pages.some((page) => page.versions.length) && !editor.server?.generations.some((job) => job.purpose === "image" && imagePPTPending(job))) {
                        change();
                        return;
                    }
                    modal.confirm({
                        title: `换成 ${imagePPTFrame(aspectRatio).label}？`,
                        content: "原图和页面内容会保留。需要按新画幅生成并采用图片，才能导出这些页面。",
                        okText: "切换画幅",
                        cancelText: "保留当前画幅",
                        onOk: change,
                    });
                }}
            />
            <label className="ppt-field">
                主题 / 大纲要求
                <Input.TextArea rows={8} maxLength={60000} value={draft.outline} disabled={Boolean(editor.busy)} onChange={(event) => patch({ outline: event.target.value })} />
            </label>
            <div className="ppt-deck-controls">
                <OutlineLibraryButton outline={draft.outline} disabled={Boolean(editor.busy) || editor.conflict} onChange={(outline) => patch({ outline })} />
                {imagePPTHasPlanningInput(draft) && (
                    <Button disabled={editor.blocked} onClick={onPlanOutline}>
                        规划 AI 大纲
                    </Button>
                )}
            </div>
            <details>
                <summary>整稿目标与核心结论</summary>
                <ImagePPTPlanFields value={draft.plan} disabled={Boolean(editor.busy)} onChange={(plan) => patch({ plan })} />
            </details>
            <VisualStyleFields value={draft.style} scope="project" disabled={Boolean(editor.busy)} onChange={(style) => patch({ style })} />
            <label className="ppt-field">
                整稿共用术语与口径
                <Input.TextArea rows={3} maxLength={1600} value={draft.terminology || ""} disabled={Boolean(editor.busy)} onChange={(event) => patch({ terminology: event.target.value })} placeholder="例如产品官方名称、指标定义和全稿统一使用的术语。" />
            </label>
            <ProjectSourceDocuments
                documents={draft.sourceDocuments ?? []}
                disabled={Boolean(editor.busy) || editor.conflict}
                importing={editor.busy === "导入项目资料"}
                onImport={editor.importSourceDocument}
                onRemove={(id) =>
                    editor.update((current) => ({
                        ...current,
                        sourceDocuments: current.sourceDocuments?.filter((source) => source.id !== id),
                        pages: current.pages.map((page) => ({ ...page, sourceCitations: page.sourceCitations?.filter((citation) => citation.documentId !== id) })),
                    }))
                }
                onParticipation={(id, included) =>
                    editor.update((current) => ({
                        ...current,
                        sourceDocuments: current.sourceDocuments?.map((source) => (source.id === id ? { ...source, excludeFromPlanning: !included } : source)),
                    }))
                }
                onError={editor.setError}
            />
            <div className="ppt-field">
                全局参考图
                <ReferenceEditor ids={draft.referenceResourceIds} disabled={Boolean(editor.busy)} projectOptions={imagePPTProjectReferenceOptions(draft, editor.assets)} onChange={(referenceResourceIds) => patch({ referenceResourceIds })} />
            </div>
            <p className="ppt-muted">更改页面文字、视觉描述、风格或参考图后，旧的已采用图片会保留并标记为需更新。生成新候选后再明确采用。</p>
        </div>
    );
}

export function ConflictDialog({ editor }: { editor: ImagePPTEditor }) {
    const navigate = useNavigate();
    const [copiedId, setCopiedId] = useState("");
    useEffect(() => {
        if (copiedId && !editor.busy && !editor.dirty && !editor.conflict) navigate(`/image-ppt/${encodeURIComponent(copiedId)}`);
    }, [copiedId, editor.busy, editor.dirty, editor.conflict, navigate]);
    const summarize = (value: ImagePPTDocument | null) =>
        value
            ? JSON.stringify(
                  {
                      title: value.title,
                      aspectRatio: value.aspectRatio,
                      style: value.style,
                      outline: value.outline,
                      plan: value.plan,
                      referenceResourceIds: value.referenceResourceIds,
                      sourceDocuments: value.sourceDocuments?.map(({ fileName }) => fileName),
                      pages: value.pages.map(imagePPTPageDocument),
                  },
                  null,
                  2,
              )
            : "";
    return (
        <AppModal
            className="image-ppt ppt-workflow-modal"
            open={editor.conflict}
            width={1000}
            title="项目已在其他位置更新"
            closable={false}
            maskClosable={false}
            footer={
                <>
                    <Button loading={editor.busy === "保存独立草稿副本"} disabled={Boolean(editor.busy)} onClick={() => void editor.copyConflict(setCopiedId)}>
                        将本地草稿保存为独立副本并打开
                    </Button>
                    {!editor.remote && (
                        <Button disabled={Boolean(editor.busy)} onClick={() => void editor.refresh()}>
                            重试读取服务器版本
                        </Button>
                    )}
                    <Button disabled={!editor.remote || Boolean(editor.busy)} onClick={() => editor.resolveConflict(false)}>
                        确认放弃本地草稿，使用服务器版本
                    </Button>
                    <Button type="primary" disabled={!editor.remote || Boolean(editor.busy)} onClick={() => editor.resolveConflict(true)}>
                        保留本地草稿，以最新版本为基础
                    </Button>
                </>
            }
        >
            <Alert type="warning" showIcon message="草稿已保留。生成、采用与导出暂停；比较后选择处理方式。保留草稿不会自动覆盖服务器，仍需点击保存。" />
            {!editor.remote && <Alert type="error" showIcon message="服务器最新版本暂时无法读取，操作保持暂停。可重试读取，或将当前本地草稿保存为独立副本。" />}
            {editor.error && <Alert type="error" showIcon message={editor.error} />}
            <div className="ppt-compare">
                <label className="ppt-field">
                    本地草稿
                    <Input.TextArea readOnly rows={18} value={summarize(editor.draft)} />
                </label>
                <label className="ppt-field">
                    服务器版本（修订 {editor.remote?.revision}）<Input.TextArea readOnly rows={18} value={summarize(editor.remote)} />
                </label>
            </div>
        </AppModal>
    );
}
