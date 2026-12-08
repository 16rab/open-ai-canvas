import { useEffect, useRef, useState, type SetStateAction } from "react";
import { Link, useBlocker, useNavigate, useSearchParams } from "react-router";
import { Alert, App, Button, Descriptions, Input, InputNumber, Radio, Steps } from "antd";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { AppModal } from "@/components/ui/product/app-modal";
import { useImagePPTCreateDraft } from "./use-image-ppt-create-draft";
import { IMAGE_PPT_CLOUD_DRAFT_FILE_BUDGET, type ImagePPTCreateDraft } from "@/services/image-ppt-create-draft";
import { WorkspacePage, PageHeader } from "@/components/layout/workspace-page";
import { useUserStore } from "@/stores/use-user-store";
import { assertCurrentUserSession, captureUserSession } from "@/lib/user-scope";
import { imagePPTApi, imagePPTError } from "@/services/api/image-ppt";
import { IMAGE_PPT_CREATION_MODES, IMAGE_PPT_OUTLINE_PRESETS, imagePPTCreationPages, imagePPTOutlineWithPageCount, imagePPTReportOutline } from "@/services/image-ppt-creation";
import { useEffectiveConfig } from "@/stores/use-config-store";
import "./image-ppt.css";
import { VisualStyleFields } from "./visual-style-fields";
import { ProjectModelSettings, saveProjectModels, saveProjectSkills } from "./project-model-settings";
import { ProjectSkillSettings } from "./project-skill-settings";
import { IMAGE_PPT_SOURCE_ACCEPT, imagePPTHasPlanningInput, persistImagePPTSource, readImagePPTSourceDocument } from "@/services/image-ppt-project-documents";
import { OutlineLibraryButton } from "./outline-library-button";
import { ProjectSourceDocuments } from "./project-source-documents";
import { AspectRatioField } from "./aspect-ratio-field";

const CREATE_STEPS = ["演示内容", "制作设置"];

export default function ImagePPTCreatePage() {
    const userId = useUserStore((state) => state.user?.id);
    const [params] = useSearchParams();
    return <ImagePPTCreate key={userId || "guest"} userId={userId ?? ""} draftId={params.get("draft") ?? ""} />;
}
function ImagePPTCreate({ userId, draftId }: { userId: string; draftId: string }) {
    const navigate = useNavigate();
    const { message, modal } = App.useApp();
    const config = useEffectiveConfig();
    const cloudDraft = useImagePPTCreateDraft(userId, draftId, (id) => {
        allowLeave.current = true;
        void navigate(`/image-ppt/new?draft=${encodeURIComponent(id)}`, { replace: true });
        allowLeave.current = false;
    });
    const { models, skills, title, inputs, style, aspectRatio, mode, report, sourceDocuments, lastOrganizedReport, pageCount, fixedCount, preview, step } = cloudDraft.draft;
    const setter =
        <K extends keyof ImagePPTCreateDraft>(key: K) =>
        (next: SetStateAction<ImagePPTCreateDraft[K]>) =>
            cloudDraft.update((current) => ({ ...current, [key]: typeof next === "function" ? (next as (value: ImagePPTCreateDraft[K]) => ImagePPTCreateDraft[K])(current[key]) : next }));
    const setModels = setter("models");
    const setSkills = setter("skills");
    const setTitle = setter("title");
    const setStyle = setter("style");
    const setAspectRatio = setter("aspectRatio");
    const setMode = setter("mode");
    const setReport = setter("report");
    const setSourceDocuments = setter("sourceDocuments");
    const setPageCount = setter("pageCount");
    const setFixedCount = setter("fixedCount");
    const setPreview = setter("preview");
    const [reading, setReading] = useState(false);
    const [busy, setBusy] = useState(false);
    const [discarding, setDiscarding] = useState(false);
    const [confirmDiscard, setConfirmDiscard] = useState(false);
    const [error, setError] = useState("");
    const allowLeave = useRef(false);
    const blocker = useBlocker(
        ({ currentLocation, nextLocation }) => !allowLeave.current && (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search) && (busy || reading || discarding || cloudDraft.shouldWarn()),
    );
    const shouldProtect = busy || reading || discarding || cloudDraft.changed;
    useEffect(() => {
        if (!shouldProtect) return;
        const beforeUnload = (event: BeforeUnloadEvent) => {
            if (allowLeave.current) return;
            event.preventDefault();
            event.returnValue = "";
        };
        window.addEventListener("beforeunload", beforeUnload);
        return () => window.removeEventListener("beforeunload", beforeUnload);
    }, [shouldProtect]);
    const scrollPanel = useRef<HTMLDivElement>(null);
    const stepTitle = useRef<HTMLHeadingElement>(null);
    const outline = inputs[mode] || "";
    const fromSources = mode === "sources";
    const suggestedTitle =
        mode === "topic"
            ? (outline
                  .trim()
                  .split(/[\n。！？!?]/u, 1)[0]
                  ?.trim()
                  .slice(0, 40) ?? "")
            : "";
    const hasTitle = Boolean(title.trim() || suggestedTitle);
    const selectedMode = IMAGE_PPT_CREATION_MODES.find((item) => item.value === mode);
    const needsPreview = mode === "outline" || mode === "document";
    const usesAIPlanning = fromSources || mode === "topic" || mode === "report";
    const pageCountValid = !usesAIPlanning || !fixedCount || (pageCount !== null && Number.isInteger(pageCount) && pageCount >= 1 && pageCount <= 80);
    const hasPlanningInput = imagePPTHasPlanningInput({ outline, sourceDocuments });
    const inputReady = pageCountValid && (mode === "blank" || (needsPreview ? Boolean(preview) : hasPlanningInput)) && (!fromSources || sourceDocuments.length > 0);
    useEffect(() => {
        if (scrollPanel.current) scrollPanel.current.scrollTop = 0;
    }, [step]);
    const goToStep = (next: number) => {
        setError("");
        cloudDraft.update((current) => ({ ...current, step: next }));
        requestAnimationFrame(() => stepTitle.current?.focus({ preventScroll: true }));
    };
    const updateInput = (value: string) => {
        cloudDraft.update((current) => ({ ...current, inputs: { ...current.inputs, [mode]: value }, preview: null }));
    };
    const importSourceDocument = async (file: File) => {
        const session = captureUserSession();
        setReading(true);
        setError("");
        try {
            if (file.size + sourceDocuments.reduce((size, source) => size + source.file.size, 0) > IMAGE_PPT_CLOUD_DRAFT_FILE_BUDGET) throw new Error("草稿资料原件合计不能超过 1 MiB。");
            const source = await readImagePPTSourceDocument(file, sourceDocuments, session.signal);
            assertCurrentUserSession(session);
            setSourceDocuments((current) => [...current, source]);
            if (fromSources) setTitle((current) => (current.trim() ? current : Array.from(source.title).slice(0, 60).join("")));
        } catch (cause) {
            if (!session.signal.aborted) setError(imagePPTError(cause));
        } finally {
            if (!session.signal.aborted) setReading(false);
        }
    };
    const organizeReport = () => {
        try {
            const organized = imagePPTReportOutline(report);
            const previous = lastOrganizedReport;
            const suffix = previous && outline.startsWith(previous + "\n\n") ? outline.slice(previous.length) : "";
            const apply = (value: string) => {
                if (value.length > 60000) {
                    setError("大纲要求和参考资料合计最多 6 万字符。");
                    return;
                }
                cloudDraft.update((current) => ({ ...current, lastOrganizedReport: organized, inputs: { ...current.inputs, report: value }, preview: null }));
                setError("");
            };
            if (!previous) apply(outline.trim() ? `${organized}\n\n${outline}` : organized);
            else if (!outline.trim() || outline === previous || suffix) apply(organized + suffix);
            else modal.confirm({ title: "替换手动编辑的大纲要求？", content: "更新会替换当前大纲要求及其中的资料，请先复制需要保留的内容。", okText: "替换并更新", cancelText: "保留当前内容", onOk: () => apply(organized) });
        } catch (cause) {
            setError(imagePPTError(cause));
        }
    };
    const create = async () => {
        if (busy || reading || discarding || cloudDraft.status === "loading" || !hasTitle || !inputReady) return;
        const session = captureUserSession();
        setBusy(true);
        cloudDraft.pause();
        setError("");
        try {
            const projectOutline = imagePPTOutlineWithPageCount(outline, usesAIPlanning && fixedCount ? (pageCount ?? undefined) : undefined);
            const persistedDocuments = [];
            for (const document of sourceDocuments) persistedDocuments.push(await persistImagePPTSource(document, session));
            const project = await imagePPTApi.create({
                title: title.trim() || suggestedTitle,
                aspectRatio,
                outline: projectOutline,
                style: style.trim(),
                referenceResourceIds: [],
                sourceDocuments: persistedDocuments,
                pages: preview ?? imagePPTCreationPages(mode, outline),
            });
            assertCurrentUserSession(session);
            try {
                if (Object.values(models).some(Boolean)) saveProjectModels(project.id, models);
                if (Object.values(skills).some(Boolean)) saveProjectSkills(project.id, skills);
            } catch {
                void message.warning("项目已创建，浏览器未能记住所有模型和技能选择。请在项目设置中核对。");
            }
            try {
                await cloudDraft.clear();
            } catch {
                if (!session.signal.aborted) void message.warning("项目已创建，但云端草稿未能删除。可在项目库检查并删除。");
            }
            assertCurrentUserSession(session);
            allowLeave.current = true;
            navigate(`/image-ppt/${encodeURIComponent(project.id)}`, { state: fromSources ? { planOutline: true } : undefined });
        } catch (cause) {
            if (!session.signal.aborted) {
                setError(imagePPTError(cause));
                cloudDraft.resume();
            }
        } finally {
            if (!session.signal.aborted) setBusy(false);
        }
    };
    const discard = async () => {
        setDiscarding(true);
        try {
            await cloudDraft.clear();
            setError("");
            setConfirmDiscard(false);
            allowLeave.current = true;
            void navigate("/image-ppt", { replace: true });
        } catch {
            cloudDraft.resume();
            void message.error("无法删除云端草稿，请在项目库刷新后重试。当前内容未清除。");
        } finally {
            setDiscarding(false);
        }
    };
    const draftStatus = {
        loading: "正在读取云端草稿…",
        empty: userId ? "修改后自动保存到云端" : "登录后才能保存云端草稿",
        saving: "正在保存云端草稿…",
        restored: "已恢复云端草稿",
        saved: "草稿已保存到云端",
        "read-error": "无法读取云端草稿。",
        "write-error": "无法保存最新修改。请重试，离开可能丢失未保存的内容。",
        conflict: "云端草稿已在其他位置更新或删除。可将当前内容另存草稿。",
    }[cloudDraft.status];
    const sourceFields = (
        <ProjectSourceDocuments
            prominent={fromSources}
            fileLimitLabel="草稿资料原件合计最多 1 MiB"
            documents={sourceDocuments}
            disabled={busy || reading}
            importing={reading}
            onImport={importSourceDocument}
            onRemove={(id) => setSourceDocuments((current) => current.filter((item) => item.id !== id))}
            onParticipation={(id, included) => setSourceDocuments((current) => current.map((source) => (source.id === id ? { ...source, excludeFromPlanning: !included } : source)))}
            onError={setError}
        />
    );
    const contentFields = (
        <>
            {mode === "outline" && !outline.trim() && (
                <div className="ppt-deck-controls" aria-label="文稿骨架">
                    {IMAGE_PPT_OUTLINE_PRESETS.map((preset) => (
                        <Button key={preset.id} disabled={busy} onClick={() => updateInput(preset.pages.join("\n"))}>
                            {preset.label}骨架
                        </Button>
                    ))}
                </div>
            )}
            {mode === "report" && (
                <div className="ppt-field">
                    <label className="ppt-field">
                        汇报目的
                        <Input value={report.purpose} disabled={busy} onChange={(event) => setReport({ ...report, purpose: event.target.value })} />
                    </label>
                    <label className="ppt-field">
                        目标受众
                        <Input value={report.audience} disabled={busy} onChange={(event) => setReport({ ...report, audience: event.target.value })} />
                    </label>
                    <label className="ppt-field">
                        内容要点
                        <Input.TextArea value={report.points} disabled={busy} onChange={(event) => setReport({ ...report, points: event.target.value })} />
                    </label>
                    <Button disabled={busy} onClick={organizeReport}>
                        {lastOrganizedReport ? "更新大纲要求" : "整理为大纲要求"}
                    </Button>
                </div>
            )}
            {usesAIPlanning && (
                <fieldset className="ppt-create-page-count">
                    <legend>页数要求</legend>
                    <Radio.Group aria-label="页数要求" value={fixedCount ? "fixed" : "auto"} disabled={busy} onChange={(event) => setFixedCount(event.target.value === "fixed")}>
                        <Radio value="auto">由 AI 按内容规划</Radio>
                        <Radio value="fixed">指定页数</Radio>
                    </Radio.Group>
                    {fixedCount && <InputNumber aria-label="指定页数" min={1} max={80} precision={0} value={pageCount} onChange={setPageCount} placeholder="1–80" disabled={busy} />}
                </fieldset>
            )}
            {mode !== "blank" && (
                <label className="ppt-field">
                    {needsPreview ? "分页内容" : "演示要求"}
                    <Input.TextArea
                        rows={step === 0 ? 6 : 10}
                        value={outline}
                        onChange={(event) => updateInput(event.target.value)}
                        maxLength={60000}
                        disabled={busy || reading}
                        placeholder={mode === "outline" ? "项目背景\n本期进展\n下一步安排" : mode === "document" ? "每页首行写标题，页之间用独占一行的 --- 分隔。" : "例如：给管理层做一份 8 页季度复盘，重点讲留存为何下降、下一季度怎么改。"}
                    />
                </label>
            )}
            {sourceFields}
            {mode === "document" && (
                <label className="ppt-field">
                    打开 Markdown 或 TXT
                    <input
                        type="file"
                        accept={IMAGE_PPT_SOURCE_ACCEPT}
                        disabled={busy || reading}
                        onChange={async (event) => {
                            const file = event.currentTarget.files?.[0];
                            event.currentTarget.value = "";
                            if (!file || busy || reading) return;
                            const session = captureUserSession();
                            setReading(true);
                            try {
                                if (!/\.(md|markdown|txt)$/i.test(file.name) || file.size > 240000) throw new Error("请选择 240KB 以内的 Markdown 或 TXT。");
                                const text = await file.text();
                                assertCurrentUserSession(session);
                                if (text.length > 60000) throw new Error("文件内容超过 6 万字符。");
                                updateInput(text);
                                setError("");
                            } catch (cause) {
                                if (!session.signal.aborted) setError(imagePPTError(cause));
                            } finally {
                                if (!session.signal.aborted) setReading(false);
                            }
                        }}
                    />
                </label>
            )}
            {usesAIPlanning && (
                <div className="ppt-deck-controls">
                    <OutlineLibraryButton
                        outline={outline}
                        disabled={busy || reading}
                        onChange={(value) => {
                            updateInput(value);
                            setError("");
                        }}
                    />
                </div>
            )}
            {needsPreview && (
                <Button
                    disabled={busy || reading || !outline.trim()}
                    onClick={() => {
                        try {
                            setPreview(imagePPTCreationPages(mode, outline));
                            setError("");
                        } catch (cause) {
                            setPreview(null);
                            setError(imagePPTError(cause));
                        }
                    }}
                >
                    预览分页
                </Button>
            )}
            {preview && (
                <ol className="ppt-create-page-preview" aria-label="分页预览">
                    {preview.map((page) => (
                        <li key={page.id}>
                            <strong>{page.title}</strong>
                            {page.content && <p>{page.content}</p>}
                        </li>
                    ))}
                </ol>
            )}
        </>
    );
    return (
        <WorkspacePage className="image-ppt ppt-create-page" scroll={false} fluid>
            <div className="ppt-page-band">
                <PageHeader
                    title="新建图片 PPT"
                    actions={
                        <Link to="/image-ppt">
                            <Button icon={<ArrowLeft size={16} />}>返回项目库</Button>
                        </Link>
                    }
                />
            </div>
            {cloudDraft.status === "loading" ? (
                <Alert type="info" showIcon message={draftStatus} />
            ) : cloudDraft.status === "read-error" ? (
                <Alert type="error" showIcon message={draftStatus} description={cloudDraft.error} action={<Button onClick={() => void cloudDraft.read()}>重新读取</Button>} />
            ) : (
                <>
                    {!fromSources && (
                        <div className="ppt-create-steps" role="group" aria-label="新建项目步骤">
                            <Steps current={step === 2 ? 1 : 0} size="small" responsive={false} items={CREATE_STEPS.map((label, index) => ({ title: <span aria-current={(step === 2 ? 1 : 0) === index ? "step" : undefined}>{label}</span> }))} />
                        </div>
                    )}
                    <form
                        className="ppt-create-form"
                        onSubmit={(event) => {
                            event.preventDefault();
                            if (busy || reading || discarding || !hasTitle || !inputReady) return;
                            if (fromSources) void create();
                            else if (step < 2 && inputReady) goToStep(2);
                            else if (step === 2 && inputReady) void create();
                        }}
                    >
                        <div className="ppt-create-main" ref={scrollPanel}>
                            <div className="ppt-deck-controls">
                                <span className="ppt-muted" role="status">
                                    {draftStatus}
                                </span>
                                {cloudDraft.status === "conflict" && (
                                    <Button size="small" disabled={busy || reading || discarding} onClick={() => void cloudDraft.save(true)}>
                                        另存草稿
                                    </Button>
                                )}
                                {cloudDraft.status === "write-error" && (
                                    <Button size="small" disabled={busy || reading || discarding} onClick={() => void cloudDraft.save()}>
                                        重试保存
                                    </Button>
                                )}
                                {(cloudDraft.hasDraft || cloudDraft.changed) && (
                                    <Button size="small" type="text" danger disabled={busy || reading || discarding} onClick={() => setConfirmDiscard(true)}>
                                        丢弃草稿
                                    </Button>
                                )}
                            </div>
                            {(error || cloudDraft.error) && <Alert type="error" showIcon message={error || cloudDraft.error} />}
                            {step < 2 && (
                                <section className="ppt-form-section" aria-labelledby="ppt-create-origin">
                                    <div className="ppt-create-origin">
                                        <h2 id="ppt-create-origin" ref={stepTitle} tabIndex={-1}>
                                            选择内容起点
                                        </h2>
                                        <Radio.Group
                                            className="ppt-create-modes"
                                            aria-labelledby="ppt-create-origin"
                                            aria-describedby="ppt-create-origin-detail"
                                            value={mode}
                                            onChange={(event) => {
                                                setMode(event.target.value);
                                                setPreview(null);
                                                setError("");
                                            }}
                                            disabled={busy || reading}
                                            optionType="button"
                                            options={IMAGE_PPT_CREATION_MODES.map(({ value, label }) => ({ value, label }))}
                                        />
                                        <p id="ppt-create-origin-detail" className="ppt-muted" aria-live="polite">
                                            {selectedMode?.detail}
                                        </p>
                                    </div>
                                    {fromSources ? sourceFields : mode !== "blank" && contentFields}
                                    <label className="ppt-field">
                                        项目名称
                                        <Input
                                            value={title}
                                            onChange={(event) => setTitle(event.target.value)}
                                            maxLength={80}
                                            placeholder={suggestedTitle || (fromSources ? "默认用首份资料命名" : "为这份演示命名")}
                                            required={!suggestedTitle}
                                            disabled={busy}
                                        />
                                    </label>
                                    {fromSources && (
                                        <details className="ppt-create-options">
                                            <summary>制作选项</summary>
                                            <div className="ppt-form-section">
                                                <AspectRatioField value={aspectRatio} onChange={setAspectRatio} disabled={busy || reading} />
                                                <label className="ppt-field">
                                                    大纲要求
                                                    <Input.TextArea rows={3} maxLength={60000} value={outline} disabled={busy} onChange={(event) => updateInput(event.target.value)} placeholder="可以指定读者、重点或演示目标" />
                                                </label>
                                                <ProjectModelSettings config={config} value={models} onChange={setModels} disabled={busy} />
                                                <VisualStyleFields value={style} scope="project" onChange={setStyle} disabled={busy} />
                                                <ProjectSkillSettings visible value={skills} onChange={setSkills} disabled={busy} />
                                            </div>
                                        </details>
                                    )}
                                </section>
                            )}
                            {step === 2 && (
                                <section className="ppt-form-section">
                                    <div className="ppt-form-heading">
                                        <div>
                                            <h2 ref={stepTitle} tabIndex={-1}>
                                                配置模型、技能与风格
                                            </h2>
                                        </div>
                                    </div>
                                    <AspectRatioField value={aspectRatio} onChange={setAspectRatio} disabled={busy || reading} />
                                    <Descriptions
                                        size="small"
                                        column={2}
                                        items={[
                                            { key: "source", label: "内容起点", children: selectedMode?.label },
                                            { key: "pages", label: "页面规划", children: preview ? `${preview.length} 页` : mode === "blank" ? "1 页" : fixedCount ? `${pageCount} 页` : "按内容规划" },
                                        ]}
                                    />
                                    <ProjectModelSettings config={config} value={models} onChange={setModels} disabled={busy} />
                                    <VisualStyleFields value={style} scope="project" onChange={setStyle} disabled={busy} />
                                    <ProjectSkillSettings visible value={skills} onChange={setSkills} disabled={busy} />
                                </section>
                            )}
                        </div>
                        <footer className="ppt-create-launch">
                            {step === 2 && (
                                <Button disabled={busy || reading} icon={<ArrowLeft size={16} />} onClick={() => goToStep(0)}>
                                    上一步
                                </Button>
                            )}
                            <Button type="primary" htmlType="submit" loading={busy} disabled={reading || discarding || !hasTitle || !inputReady} icon={<ArrowRight size={16} />}>
                                {fromSources ? "生成大纲（先确认费用）" : step === 2 ? "创建草稿" : "制作设置"}
                            </Button>
                        </footer>
                    </form>
                </>
            )}
            <AppModal open={confirmDiscard} title="丢弃新建草稿？" okText="丢弃草稿" cancelText="保留草稿" okButtonProps={{ danger: true }} confirmLoading={discarding} onOk={() => void discard()} onCancel={() => !discarding && setConfirmDiscard(false)}>
                此草稿的内容、设置及附加资料将被删除。
            </AppModal>
            <AppModal
                open={blocker.state === "blocked"}
                title={busy || reading || discarding ? "正在处理，请稍候" : "草稿修改尚未保存"}
                okText="仍要离开"
                cancelText="继续编辑"
                okButtonProps={{ danger: true }}
                onOk={() => blocker.state === "blocked" && blocker.proceed()}
                onCancel={() => blocker.state === "blocked" && blocker.reset()}
                footer={busy || reading || discarding ? (_, { CancelBtn }) => <CancelBtn /> : undefined}
            >
                {busy || reading || discarding ? "请等待当前操作结束后再离开。" : "离开可能丢失最新修改。已经保存的云端草稿会保留。"}
            </AppModal>
        </WorkspacePage>
    );
}
