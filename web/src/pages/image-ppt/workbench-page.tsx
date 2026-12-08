import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useBlocker, useLocation, useNavigate, useParams } from "react-router";
import { Alert, App, Button, Dropdown, Input, Select, Spin, Tag } from "antd";
import { ArrowLeft, Ban, Brush, CheckCircle2, ChevronLeft, ChevronRight, CircleHelp, CircleX, Clock3, Download, FileText, ImagePlus, Images, ListTodo, LoaderCircle, MoreHorizontal, Save, Settings2, type LucideIcon } from "lucide-react";
import { WorkspacePage, PageHeader } from "@/components/layout/workspace-page";
import { AppModal } from "@/components/ui/product/app-modal";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { EmptyState } from "@/components/ui/product/empty-state";
import { modelDisplayName, useEffectiveConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import { imagePPTImageConfig, imagePPTPrompt } from "@/services/image-ppt-generation";
import { IMAGE_PPT_LAYOUTS, applyImagePPTLayout, recommendImagePPTLayout } from "@/services/image-ppt-layout";
import { imagePPTPending } from "@/services/api/image-ppt";
import { imagePPTHasPlanningInput } from "@/services/image-ppt-project-documents";
import { imagePPTProjectReferenceOptions } from "@/services/image-ppt-assets";
import { imagePPTViewpoint } from "@/services/image-ppt-visual";
import { DEFAULT_IMAGE_PPT_ASPECT_RATIO } from "@/services/image-ppt-aspect-ratio";
import type { ImagePPTSkillPreferences } from "@/services/image-ppt-skill";
import { IMAGE_PPT_STAGES, imagePPTNextAction, imagePPTReviewCandidate, summarizeImagePPTWorkflow, type ImagePPTStage } from "@/services/image-ppt-workflow";
import { useImagePPTEditor } from "./use-image-ppt-editor";
import { PageInspector, PagePreview, pptImageURL } from "./editor-panels";
import { ConflictDialog, ProjectInputs, ProposalDialog, QuoteDialog } from "./editor-dialogs";
import { DeckWorkspace } from "./deck-workspace";
import { ExportDialog } from "./export-dialog";
import { AssetWorkspace, PageAssetReferences } from "./asset-workspace";
import { readImagePPTTrial, VisualRevisionDialog } from "./visual-revision-dialog";
import { RegionRefineDialog } from "./region-refine-dialog";
import { sendImagePPTPageToCanvas } from "@/services/image-ppt-canvas";
import { ProjectSkillSettings } from "./project-skill-settings";
import { ProjectModelSettings, readProjectModels, readProjectSkills, resolveProjectModels, saveProjectModels, saveProjectSkills, type ProjectModelPreferences } from "./project-model-settings";
import { ImagePPTRehearsal } from "./rehearsal";
import { PageSourceCitations } from "./outline-proposal";
import "./image-ppt.css";

type GenerationStatusPresentation = { label: string; color: "default" | "processing" | "success" | "error"; foreground: string; icon: LucideIcon };
const GENERATION_STATUS_PRESENTATIONS = new Map<string, GenerationStatusPresentation>([
    ["pending", { label: "等待中", color: "default", foreground: "var(--muted-foreground)", icon: Clock3 }],
    ["queued", { label: "排队中", color: "default", foreground: "var(--muted-foreground)", icon: Clock3 }],
    ["submitting", { label: "提交中", color: "processing", foreground: "var(--workspace-accent)", icon: LoaderCircle }],
    ["running", { label: "生成中", color: "processing", foreground: "var(--workspace-accent)", icon: LoaderCircle }],
    ["processing", { label: "生成中", color: "processing", foreground: "var(--workspace-accent)", icon: LoaderCircle }],
    ["succeeded", { label: "已完成", color: "success", foreground: "var(--status-success)", icon: CheckCircle2 }],
    ["failed", { label: "失败", color: "error", foreground: "var(--status-error)", icon: CircleX }],
    ["cancelled", { label: "已取消", color: "default", foreground: "var(--muted-foreground)", icon: Ban }],
]);
function GenerationStatusTag({ status, purpose }: { status: string; purpose: string }) {
    const { label, color, foreground, icon: Icon } = GENERATION_STATUS_PRESENTATIONS.get(status) ?? { label: "状态未知", color: "default", foreground: "var(--muted-foreground)", icon: CircleHelp };
    return (
        <Tag color={color} icon={<Icon size={12} aria-hidden />} styles={{ root: { color: foreground }, content: { color: "inherit" } }}>
            {purpose} · {label}
        </Tag>
    );
}

export default function ImagePPTWorkbenchPage() {
    const { id = "" } = useParams();
    const userId = useUserStore((state) => state.user?.id);
    return <ImagePPTWorkbench key={`${userId || "guest"}:${id}`} id={id} />;
}
function ImagePPTWorkbench({ id }: { id: string }) {
    const navigate = useNavigate();
    const location = useLocation();
    const { message } = App.useApp();
    const editor = useImagePPTEditor(id);
    const config = useEffectiveConfig();
    const [modelPreferences, setModelPreferences] = useState(() => readProjectModels(id));
    const [skillPreferences, setSkillPreferences] = useState(() => readProjectSkills(id));
    const { image: imageModel, text: textModel, resolution } = resolveProjectModels(config, modelPreferences);
    const [stage, setStage] = useState<ImagePPTStage>(location.state?.planOutline === true ? "outline" : "pages");
    const launchOutline = useRef(location.state?.planOutline === true);
    const [writing, setWriting] = useState<{ pageId: string; purpose: "rewrite" | "insert"; instruction: string } | null>(null);
    const [batchAdoption, setBatchAdoption] = useState<{ revision: number; choices: Array<{ pageId: string; versionId: string; resourceId: string; pageNumber: number; title: string }> }>();
    const [exportOpen, setExportOpen] = useState(false);
    const [exportRepair, setExportRepair] = useState(false);
    const [revision, setRevision] = useState<{ ids: string[]; serial: number }>();
    const [revisionOpen, setRevisionOpen] = useState(false);
    const [hasSavedTrial, setHasSavedTrial] = useState(false);
    const [rehearsalIndex, setRehearsalIndex] = useState<number | null>(null);
    const [canvasBusy, setCanvasBusy] = useState(false);
    const [region, setRegion] = useState<{ project: NonNullable<typeof editor.server>; base: NonNullable<typeof editor.server>["pages"][number]["versions"][number] }>();
    const canvasLock = useRef(false);
    const [tasksOpen, setTasksOpen] = useState(false);
    const [taskPageId, setTaskPageId] = useState("");
    const [imageControlsOpen, setImageControlsOpen] = useState(false);
    const [layoutPreview, setLayoutPreview] = useState<{ pageId: string; layoutId: string; reason: string }>();
    const stageHeading = useRef<HTMLHeadingElement>(null);
    const [locationRequest, setLocationRequest] = useState<{ id: string; serial: number; versionId?: string } | null>(null);
    const changeProjectModels = (next: ProjectModelPreferences) => {
        setModelPreferences(next);
        editor.setFrozen([]);
        try {
            saveProjectModels(id, next);
        } catch {
            void message.warning("本次模型设置已应用，浏览器暂时无法记住选择。");
        }
    };
    const changeProjectSkills = (next: ImagePPTSkillPreferences) => {
        setSkillPreferences(next);
        editor.setFrozen([]);
        try {
            saveProjectSkills(id, next);
        } catch {
            void message.warning("本次 Skill 设置已应用，浏览器暂时无法记住选择。");
        }
    };
    const aspectRatio = editor.draft?.aspectRatio ?? DEFAULT_IMAGE_PPT_ASPECT_RATIO;
    const imageIssue = useMemo(() => {
        try {
            imagePPTImageConfig(config, imageModel, resolution, aspectRatio);
            return "";
        } catch (cause) {
            return cause instanceof Error ? cause.message : "当前模型参数不受支持。";
        }
    }, [config, imageModel, resolution, aspectRatio]);
    const blocker = useBlocker(({ currentLocation, nextLocation }) => editor.dirty && currentLocation.pathname !== nextLocation.pathname);
    const { draft, server } = editor;
    useEffect(() => {
        if (!launchOutline.current || !server || editor.preparationBlocked) return;
        launchOutline.current = false;
        navigate(location.pathname, { replace: true, state: null });
        if (textModel) void editor.quote("outline", [], config, textModel, "", skillPreferences.outline);
    }, [server, editor.preparationBlocked, textModel, navigate, location.pathname, editor.quote, config, skillPreferences.outline]);
    useEffect(() => {
        if (!id) return;
        let current = true;
        void readImagePPTTrial(id)
            .then((trial) => {
                if (current) setHasSavedTrial(Boolean(trial));
            })
            .catch(() => {});
        return () => {
            current = false;
        };
    }, [id]);
    useEffect(() => {
        const pageId = location.state?.pageId;
        if (typeof pageId !== "string" || !server?.pages.some((page) => page.id === pageId)) return;
        const versionId = typeof location.state?.versionId === "string" ? location.state.versionId : undefined;
        setStage("pages");
        setLocationRequest((current) => ({ id: pageId, serial: (current?.serial || 0) + 1, versionId }));
    }, [location.key, location.state, server?.id]);
    const active = draft?.pages.find((page) => page.id === editor.activeId);
    const activeIndex = draft?.pages.findIndex((page) => page.id === editor.activeId) ?? -1;
    const suggestedLayout = active && layoutPreview?.pageId === active.id ? IMAGE_PPT_LAYOUTS.find((layout) => layout.id === layoutPreview.layoutId) : undefined;
    const savedActive = server?.pages.find((page) => page.id === editor.activeId);
    const regionBase = savedActive?.versions.find((version) => version.id === savedActive.adoptedVersionId && !version.stale && version.width > 0 && version.height > 0);
    const imageQuote = (ids: string[]) => void editor.quote("image", ids, config, imageModel, resolution, skillPreferences.image);
    const chosen = draft?.pages.filter((page) => editor.selectedIds.includes(page.id)).map((page) => page.id) || [];
    const busy = Boolean(editor.busy);
    const textModelSummary = textModel ? modelDisplayName(config, textModel) : "未选择文本模型";
    const imageModelSummary = (imageModel ? modelDisplayName(config, imageModel) : "未选择图片模型") + " · " + resolution.toUpperCase();
    if (editor.loading)
        return (
            <WorkspacePage className="image-ppt">
                <div className="ppt-loading">
                    <Spin tip="加载演示文稿" />
                </div>
            </WorkspacePage>
        );
    if (!draft || !server)
        return (
            <WorkspacePage className="image-ppt">
                <EmptyState
                    icon={ImagePlus}
                    title="无法打开演示文稿"
                    description={editor.recovery ? "本机草稿仍在。连接服务器后点「重试」恢复编辑。" : editor.error || "项目不存在或没有访问权限。"}
                    action={
                        <>
                            <Button onClick={() => void editor.refresh()}>重试</Button>
                            <Link to="/image-ppt">
                                <Button>返回项目库</Button>
                            </Link>
                        </>
                    }
                />
            </WorkspacePage>
        );
    const mutatePage = (pageId: string, patch: Partial<NonNullable<typeof active>>) => editor.update((current) => ({ ...current, pages: current.pages.map((page) => (page.id === pageId ? { ...page, ...patch } : page)) }));
    const workflow = summarizeImagePPTWorkflow(draft, server, editor.resourceFailures);
    const activeJobs = new Set(
        server.generations.filter((job) => job.purpose === "image" && (imagePPTPending(job) || (job.status === "unknown" && server.pages.some((page) => page.id === job.pageId && page.inputHash === job.inputHash)))).map((job) => job.pageId),
    );
    const batchIds = server.pages.filter((page) => !activeJobs.has(page.id) && !workflow.readyPageIds.includes(page.id) && !imagePPTReviewCandidate(page)).map((page) => page.id);
    const currentStage = IMAGE_PPT_STAGES.find((item) => item.id === stage)!;
    const goStage = (next: ImagePPTStage) => {
        setStage(next);
        requestAnimationFrame(() => {
            stageHeading.current?.focus({ preventScroll: true });
        });
    };
    const locatePage = (pageId: string, versionId?: string) => {
        setStage("pages");
        setLocationRequest((current) => ({ id: pageId, serial: (current?.serial || 0) + 1, versionId }));
    };
    const showTasks = (pageId = "") => {
        setTaskPageId(pageId);
        setTasksOpen(true);
    };
    const settingsPanel = stage === "input" || stage === "outline";
    const latestOutline = server.generations.findLast((generation) => generation.purpose === "outline");
    const currentViewpoint = active && imagePPTViewpoint(draft.style, active.style);
    const latestWriting = server.generations.findLast((generation) => generation.pageId === editor.activeId && (generation.purpose === "rewrite" || generation.purpose === "insert"));
    const batchChoices = server.pages.flatMap((page, index) => {
        const candidate = chosen.includes(page.id) && imagePPTReviewCandidate(page);
        return candidate ? [{ pageId: page.id, versionId: candidate.id, resourceId: candidate.resourceId, pageNumber: index + 1, title: page.title }] : [];
    });
    const next = imagePPTNextAction(draft, server, editor.activeId, workflow.readyPageIds, editor.dirty, editor.resourceFailures);
    const pageNumber = "pageNumber" in next ? next.pageNumber : 0;
    const nextLabel = {
        save: "保存草稿",
        plan: "规划大纲",
        add: "开始写文稿",
        proposal: "审阅大纲提案",
        tasks: pageNumber ? `跟进第 ${pageNumber} 页` : "跟进大纲任务",
        edit: `第 ${pageNumber} 页待填写`,
        generate: next.kind === "generate" && next.sample ? `试做第 ${pageNumber} 页` : `生成第 ${pageNumber} 页`,
        compare: `查看第 ${pageNumber} 页候选`,
        recover: `检查第 ${pageNumber} 页图片`,
        retry: `检查第 ${pageNumber} 页任务`,
        export: "导出",
    }[next.kind];
    const openExport = () => {
        setExportRepair(false);
        setExportOpen(true);
    };
    const continueWork = () => {
        switch (next.kind) {
            case "save":
                void editor.save();
                break;
            case "plan":
                goStage("outline");
                break;
            case "add": {
                const id = editor.changePages({ type: "insert", position: "after" });
                if (id) goStage("pages");
                break;
            }
            case "proposal":
                editor.showProposal(next.task);
                break;
            case "tasks":
                showTasks(next.task.pageId);
                break;
            case "generate":
                locatePage(next.pageId);
                setImageControlsOpen(true);
                break;
            case "compare":
                locatePage(next.pageId, next.versionId);
                break;
            case "recover":
                locatePage(next.pageId);
                void editor.retryAdoptedImage(next.pageId);
                break;
            case "retry":
                locatePage(next.pageId);
                showTasks(next.pageId);
                break;
        }
    };
    const openRevision = (ids: string[]) => {
        setRevision((current) => ({ ids, serial: (current?.serial || 0) + 1 }));
        setRevisionOpen(true);
    };
    const sendToCanvas = async () => {
        if (canvasLock.current || editor.blocked) return;
        canvasLock.current = true;
        setCanvasBusy(true);
        try {
            const result = await sendImagePPTPageToCanvas(server, editor.activeId);
            if (result.warning) void message.warning(result.warning);
            navigate(result.path);
        } catch (cause) {
            void message.error(cause instanceof Error ? cause.message : "无法打开精修画布。");
        } finally {
            canvasLock.current = false;
            setCanvasBusy(false);
        }
    };
    const shownTasks = taskPageId ? server.generations.filter((generation) => generation.pageId === taskPageId) : server.generations;
    const moveRehearsal = (offset: number) => setRehearsalIndex((index) => (index === null ? null : Math.max(0, Math.min(server.pages.length - 1, index + offset))));
    return (
        <WorkspacePage className="image-ppt ppt-workbench" fluid scroll={false}>
            <div className="ppt-workbench-header">
                <PageHeader
                    title={draft.title || "未命名演示"}
                    description={draft.pages.length + " 页 · " + draft.aspectRatio}
                    meta={
                        <span className={"ppt-chip " + (editor.dirty ? "is-draft" : "is-saved")}>
                            <span className="ppt-status-dot" />
                            {editor.busy === "保存草稿" ? "正在保存" : editor.dirty ? (editor.cached ? "已暂存本机" : "待保存") : "已保存"}
                        </span>
                    }
                    center={
                        <SegmentedControl<ImagePPTStage>
                            className="ppt-stage-nav"
                            ariaLabel="制作阶段"
                            value={stage}
                            onChange={setStage}
                            block
                            options={[
                                { value: "pages", label: "文稿", title: `${workflow.pages} 页 · ${workflow.currentCandidates} 个当前候选` },
                                { value: "assets", label: "参考元素" },
                            ]}
                        />
                    }
                    actions={
                        <>
                            <Link to="/image-ppt">
                                <Button icon={<ArrowLeft size={15} />} aria-label="返回项目库" />
                            </Link>
                            <Button icon={<Brush size={15} />} loading={canvasBusy} disabled={editor.blocked} onClick={() => void sendToCanvas()} aria-label="精修画布" title="打开精修画布">
                                精修
                            </Button>
                            <Button type={exportRepair || next.kind === "export" ? "primary" : "default"} icon={<Download size={15} />} onClick={openExport}>
                                {exportRepair ? "返回导出预检" : "导出"}
                            </Button>
                            <Dropdown
                                trigger={["click"]}
                                menu={{
                                    items: [
                                        { key: "tasks", icon: <ListTodo size={15} />, label: workflow.pendingTasks + workflow.failedTasks ? `任务与提案 · ${workflow.pendingTasks + workflow.failedTasks}` : "任务与提案", onClick: () => showTasks() },
                                        { key: "settings", icon: <Settings2 size={15} />, label: "项目设置", onClick: () => goStage("input") },
                                        {
                                            key: "rehearsal",
                                            label: "排练",
                                            disabled: !server.pages.length,
                                            onClick: () =>
                                                setRehearsalIndex(
                                                    Math.max(
                                                        0,
                                                        server.pages.findIndex((page) => page.id === editor.activeId),
                                                    ),
                                                ),
                                        },
                                        { key: "save", icon: <Save size={15} />, label: "立即保存草稿", disabled: !editor.dirty || editor.conflict || busy || !draft.title.trim(), onClick: () => void editor.save() },
                                    ],
                                }}
                            >
                                <Button icon={<MoreHorizontal size={16} />} aria-label="项目操作" title="项目操作" />
                            </Dropdown>
                        </>
                    }
                />
                {editor.error && <Alert type="error" message={editor.error} showIcon closable onClose={() => editor.setError("")} />}
                {editor.recovery && (
                    <Alert
                        type="warning"
                        showIcon
                        message={editor.recovery.revision === server.revision ? "发现上次未同步的本机草稿" : "服务器已有新版，仍可将本机草稿另存副本"}
                        action={
                            <div className="ppt-deck-controls">
                                {editor.recovery.revision === server.revision && (
                                    <Button disabled={busy} onClick={() => void editor.restoreLocalDraft("restore", () => {})}>
                                        恢复编辑
                                    </Button>
                                )}
                                <Button disabled={busy} onClick={() => void editor.restoreLocalDraft("copy", (copy) => navigate(`/image-ppt/${encodeURIComponent(copy)}`))}>
                                    另存副本
                                </Button>
                                <Button disabled={busy} onClick={() => void editor.restoreLocalDraft("discard", () => {})}>
                                    放弃本机草稿
                                </Button>
                            </div>
                        }
                    />
                )}
            </div>
            <div className={stage === "pages" || stage === "assets" ? "ppt-stage-heading ppt-stage-heading-compact" : "ppt-stage-heading"}>
                <h2 ref={stageHeading} tabIndex={-1}>
                    {stage === "pages" ? "文稿" : stage === "input" ? "项目设置" : currentStage.label}
                </h2>
            </div>
            <section className="ppt-stage-panel" id="ppt-stage-input" aria-label="项目设置" hidden={stage !== "input"}>
                <div className="ppt-deck-controls">
                    <Button onClick={() => goStage("pages")}>返回文稿</Button>
                    <Button type="primary" disabled={!editor.dirty || busy || editor.conflict || !draft.title.trim()} onClick={() => void editor.save()}>
                        保存项目草稿
                    </Button>
                </div>
                {stage === "input" && <ProjectModelSettings config={config} value={modelPreferences} onChange={changeProjectModels} disabled={busy} />}
                <ProjectSkillSettings visible={stage === "input"} value={skillPreferences} onChange={changeProjectSkills} disabled={busy} />
                <ProjectInputs editor={editor} onPlanOutline={() => goStage("outline")} />
            </section>
            <section className="ppt-stage-panel" id="ppt-stage-outline" aria-label="大纲与逐页内容" hidden={stage !== "outline"}>
                <section className="ppt-outline-toolbar" aria-label="大纲生成设置">
                    <div className="ppt-deck-controls">
                        <Button
                            type="primary"
                            disabled={editor.preparationBlocked || !textModel || !imagePPTHasPlanningInput(draft) || Boolean(latestOutline && imagePPTPending(latestOutline))}
                            onClick={() => void editor.quote("outline", [], config, textModel, "", skillPreferences.outline)}
                        >
                            AI 提出大纲（先报价）
                        </Button>
                        {latestOutline?.proposal && (
                            <Button disabled={editor.blocked} onClick={() => editor.showProposal(latestOutline)}>
                                查看逐页大纲
                            </Button>
                        )}
                        {latestOutline && imagePPTPending(latestOutline) && <Button onClick={() => showTasks()}>查看大纲进度</Button>}
                        {!textModel && <Button onClick={() => goStage("input")}>选择文本模型</Button>}
                    </div>
                    <p className="ppt-muted">AI 文本模型 · {textModelSummary}</p>
                </section>

                {settingsPanel && (
                    <div className="ppt-panel-heading">
                        <h3 className="ppt-section-title">
                            <FileText size={16} aria-hidden />
                            逐页内容 <span>{draft.pages.length} 页</span>
                        </h3>
                        <Button onClick={() => goStage("pages")}>返回文稿编辑大纲</Button>
                    </div>
                )}
            </section>
            <section className="ppt-stage-panel ppt-stage-assets" id="ppt-stage-assets" aria-label="项目素材与固定版本引用" hidden={stage !== "assets"}>
                <AssetWorkspace
                    editor={editor}
                    onBreakdown={() => void editor.quote("assets", [], config, textModel, "", skillPreferences.assets)}
                    onWritePrompt={(elementKey, pageId) => void editor.quote("element_prompt", pageId ? [pageId] : [], config, textModel, "", undefined, elementKey)}
                    onGenerateReference={(elementKey, pageId) => void editor.quote("element_image", pageId ? [pageId] : [], config, imageModel, resolution, undefined, elementKey)}
                    onOpenPage={locatePage}
                    canBreakdown={Boolean(textModel)}
                    canGenerate={Boolean(imageModel)}
                />
            </section>
            <div className="ppt-stage-panel ppt-stage-deck" id="ppt-stage-deck" data-ppt-aspect={draft.aspectRatio} hidden={stage !== "pages"}>
                <AppModal
                    className="image-ppt ppt-workflow-modal"
                    open={imageControlsOpen && stage === "pages"}
                    title={activeIndex < 0 ? "画面生成" : `生成第 ${activeIndex + 1} 页画面`}
                    onCancel={() => {
                        setImageControlsOpen(false);
                        setLayoutPreview(undefined);
                    }}
                    footer={null}
                >
                    <p className="ppt-muted">{imageModelSummary}</p>
                    {active && (
                        <p className="ppt-muted">
                            主视觉视角：{currentViewpoint ? `${currentViewpoint.label}（${currentViewpoint.scope === "page" ? "本页设定" : "继承整稿"}）` : "未指定视角预设"}。画幅：{draft.aspectRatio}。
                        </p>
                    )}
                    {imageIssue && (
                        <p className="ppt-model-issue" role="status">
                            {imageIssue}
                        </p>
                    )}
                    <div className="ppt-visual-style">
                        <div className="ppt-deck-controls">
                            <Button type="primary" disabled={editor.preparationBlocked || !active || activeJobs.has(active.id) || Boolean(imageIssue)} onClick={() => imageQuote([editor.activeId])}>
                                {workflow.readyPageIds.length ? "生成当前页（先报价）" : "用当前页试样张（先报价）"}
                            </Button>
                            <Button disabled={editor.preparationBlocked || !chosen.length || chosen.some((pageId) => activeJobs.has(pageId)) || Boolean(imageIssue)} onClick={() => imageQuote(chosen)}>
                                生成所选 {chosen.length} 页
                            </Button>
                            {workflow.readyPageIds.length > 0 && (
                                <Button disabled={editor.preparationBlocked || Boolean(imageIssue) || !batchIds.length} onClick={() => imageQuote(batchIds)}>
                                    生成待出图的 {batchIds.length} 页
                                </Button>
                            )}
                            <Button
                                onClick={() => {
                                    setImageControlsOpen(false);
                                    goStage("input");
                                }}
                            >
                                项目设置
                            </Button>
                        </div>
                        {active && (
                            <>
                                <div className="ppt-deck-controls">
                                    <Button
                                        disabled={busy || editor.conflict}
                                        onClick={() => {
                                            const recommendation = recommendImagePPTLayout(active, activeIndex);
                                            setLayoutPreview({ pageId: active.id, layoutId: recommendation.layout.id, reason: recommendation.reason });
                                        }}
                                    >
                                        推荐本页版式
                                    </Button>
                                </div>
                                {suggestedLayout && layoutPreview && (
                                    <div className="ppt-field">
                                        <Select
                                            aria-label="推荐版式"
                                            value={suggestedLayout.id}
                                            options={IMAGE_PPT_LAYOUTS.map(({ id, label }) => ({ value: id, label }))}
                                            onChange={(layoutId) => setLayoutPreview({ ...layoutPreview, layoutId, reason: "手动选择" })}
                                        />
                                        <p className="ppt-muted">{layoutPreview.reason}</p>
                                        <Button
                                            disabled={busy || editor.conflict}
                                            onClick={() => {
                                                editor.update((current) => ({ ...current, pages: current.pages.map((page) => (page.id === active.id ? { ...page, description: applyImagePPTLayout(page.description, suggestedLayout) } : page)) }));
                                                setLayoutPreview(undefined);
                                                setImageControlsOpen(false);
                                            }}
                                        >
                                            应用到本页草稿
                                        </Button>
                                    </div>
                                )}
                                <details>
                                    <summary>查看本页画面提示词</summary>
                                    <Input.TextArea aria-label="本页画面提示词" rows={7} readOnly value={imagePPTPrompt(draft, suggestedLayout ? { ...active, description: applyImagePPTLayout(active.description, suggestedLayout) } : active)} />
                                    <p className="ppt-muted">如果已选 Skill，报价后可查看包含 Skill 的完整提交提示词。</p>
                                </details>
                            </>
                        )}
                        <p className="ppt-muted">生成完成后仍需明确采用候选。</p>
                    </div>
                </AppModal>
                <DeckWorkspace
                    editor={editor}
                    actions={
                        <>
                            <span className="ppt-ready-count" role="status">
                                {workflow.readyPageIds.length} / {draft.pages.length} 页已就绪
                            </span>
                            {batchChoices.length > 0 && (
                                <Button disabled={editor.blocked} onClick={() => setBatchAdoption({ revision: server.revision, choices: batchChoices })}>
                                    采用所选 {batchChoices.length} 页
                                </Button>
                            )}
                        </>
                    }
                    locationRequest={locationRequest}
                    resourceFailures={editor.resourceFailures}
                    onUnreadable={editor.markUnreadable}
                >
                    <div className="ppt-center-column">
                        <PagePreview
                            key={editor.activeId + ":" + editor.resourceReadKey(editor.activeId) + ":" + (locationRequest?.id === editor.activeId ? locationRequest.serial : 0)}
                            initialVersionId={locationRequest?.id === editor.activeId ? locationRequest.versionId : undefined}
                            page={active}
                            saved={savedActive}
                            disabled={editor.blocked}
                            readURL={editor.resourceReadURL(editor.activeId)}
                            onRetry={() => void editor.retryAdoptedImage(editor.activeId)}
                            retrying={editor.resourceRetrying === editor.activeId}
                            retryDisabled={busy}
                            onUnreadable={(resourceId, versionId) => editor.markUnreadable(editor.activeId, versionId, resourceId, server.revision)}
                            onAdopt={(versionId) => void editor.adopt(editor.activeId, versionId)}
                        />
                        <footer className="ppt-preview-footer">
                            {active && (
                                <div className="ppt-preview-navigation" role="group" aria-label="页面导航">
                                    <Button type="text" title="上一页" icon={<ChevronLeft size={16} />} disabled={activeIndex <= 0} onClick={() => editor.setActiveId(draft.pages[activeIndex - 1].id)}>
                                        <span className="sr-only">上一页</span>
                                    </Button>
                                    <span aria-live="polite">
                                        {activeIndex + 1} / {draft.pages.length} 页
                                    </span>
                                    <Button type="text" title="下一页" icon={<ChevronRight size={16} />} disabled={activeIndex >= draft.pages.length - 1} onClick={() => editor.setActiveId(draft.pages[activeIndex + 1].id)}>
                                        <span className="sr-only">下一页</span>
                                    </Button>
                                </div>
                            )}
                            <div className="ppt-deck-controls ppt-page-commands">
                                {latestWriting?.proposal && latestWriting.revision === server.revision && (
                                    <Button type="text" disabled={editor.blocked} onClick={() => editor.showProposal(latestWriting)}>
                                        审阅改稿
                                    </Button>
                                )}
                                {latestWriting && imagePPTPending(latestWriting) && (
                                    <Button type="text" onClick={() => showTasks(latestWriting.pageId)}>
                                        查看改稿进度
                                    </Button>
                                )}
                                {active && (
                                    <>
                                        <Button size="small" disabled={!textModel || editor.preparationBlocked} onClick={() => setWriting({ pageId: active.id, purpose: "rewrite", instruction: "" })}>
                                            AI 改稿
                                        </Button>
                                        <Button size="small" disabled={editor.blocked || Boolean(imageIssue)} onClick={() => openRevision([active.id])}>
                                            改画面
                                        </Button>
                                        <Button size="small" icon={<Images size={15} />} type={next.kind === "generate" && next.pageId === active.id ? "primary" : "default"} disabled={editor.preparationBlocked} onClick={() => setImageControlsOpen(true)}>
                                            生成本页画面
                                        </Button>
                                        <Button size="small" disabled={editor.blocked || !regionBase || !workflow.readyPageIds.includes(active.id)} onClick={() => regionBase && setRegion({ project: server, base: regionBase })}>
                                            框选精修（先报价）
                                        </Button>
                                        <Button size="small" loading={canvasBusy} disabled={editor.blocked || !workflow.readyPageIds.includes(active.id)} onClick={() => void sendToCanvas()}>
                                            采用图送入精修画布
                                        </Button>
                                        <Button
                                            size="small"
                                            disabled={editor.blocked || !textModel || !workflow.readyPageIds.includes(active.id) || server.generations.some((job) => job.pageId === active.id && job.purpose === "review" && imagePPTPending(job))}
                                            onClick={() => void editor.quote("review", [active.id], config, textModel, "")}
                                        >
                                            AI 审阅（先报价）
                                        </Button>
                                    </>
                                )}
                                {chosen.length > 0 && (
                                    <Button size="small" disabled={editor.blocked || Boolean(imageIssue)} onClick={() => openRevision(chosen)}>
                                        精修所选 {chosen.length} 页
                                    </Button>
                                )}
                                {(revision || hasSavedTrial) && (
                                    <Button size="small" onClick={() => (revision ? setRevisionOpen(true) : openRevision([]))}>
                                        继续精修
                                    </Button>
                                )}
                                {next.kind === "edit" ? (
                                    <span className="ppt-muted" role="status">
                                        {nextLabel}
                                    </span>
                                ) : next.kind !== "export" && !(next.kind === "generate" && next.pageId === active?.id) ? (
                                    <Button type="primary" className="ppt-next-action" title="下一步" disabled={busy || editor.conflict || (next.kind === "save" && !draft.title.trim())} onClick={continueWork}>
                                        {nextLabel}
                                    </Button>
                                ) : null}
                            </div>
                        </footer>
                    </div>
                    {stage === "pages" && active && (
                        <PageInspector
                            key={active.id}
                            page={active}
                            pageNumber={activeIndex + 1}
                            projectStyle={draft.style}
                            disabled={busy}
                            describeDisabled={editor.preparationBlocked || !textModel}
                            onChange={(patch) => mutatePage(active.id, patch)}
                            onDescribe={() => void editor.quote("description", [active.id], config, textModel, "", skillPreferences.description)}
                            assetReferences={
                                <>
                                    <PageSourceCitations page={active} sources={draft.sourceDocuments} />
                                    <PageAssetReferences editor={editor} pageId={active.id} />
                                </>
                            }
                            projectOptions={imagePPTProjectReferenceOptions(draft, editor.assets)}
                        />
                    )}
                </DeckWorkspace>
            </div>
            <AppModal className="image-ppt ppt-workflow-modal" open={tasksOpen} title="后台任务与提案" onCancel={() => setTasksOpen(false)} footer={null}>
                <div className="ppt-task-history">
                    <p className="ppt-muted">
                        {workflow.pendingTasks} 进行中 · {workflow.failedTasks} 失败 · {workflow.proposals} 份提案
                    </p>
                    {taskPageId && (
                        <div className="ppt-deck-controls">
                            <span>{draft.pages.find((page) => page.id === taskPageId)?.title || "指定页面"}的任务</span>
                            <Button onClick={() => setTaskPageId("")}>查看全部任务</Button>
                        </div>
                    )}
                    {shownTasks.length ? (
                        <ul>
                            {shownTasks.map((generation) => (
                                <li key={generation.id}>
                                    <div>
                                        <strong>
                                            {generation.purpose === "outline"
                                                ? "大纲提案"
                                                : generation.purpose === "assets"
                                                  ? "素材拆分"
                                                  : generation.purpose === "element_prompt"
                                                    ? "参考元素提示词"
                                                    : generation.purpose === "element_image"
                                                      ? "参考元素候选图"
                                                      : draft.pages.find((page) => page.id === generation.pageId)?.title || "已删除页面"}
                                        </strong>
                                        <GenerationStatusTag
                                            status={generation.status}
                                            purpose={generation.purpose === "description" ? "视觉描述" : generation.purpose === "image" || generation.purpose === "element_image" ? "图片候选" : generation.purpose === "review" ? "图片审阅" : "文本"}
                                        />
                                        <span>
                                            {generation.stage}
                                            {imagePPTPending(generation) ? ` ${Math.round(generation.progress || 0)}%` : ""}
                                        </span>
                                    </div>
                                    {generation.error && <p role="alert">{generation.error}</p>}
                                    {generation.status === "unknown" && (
                                        <Button size="small" disabled={busy} onClick={() => void editor.refresh()}>
                                            刷新任务状态
                                        </Button>
                                    )}
                                    {generation.purpose === "image" && generation.status === "succeeded" && draft.pages.some((page) => page.id === generation.pageId) && (
                                        <Button
                                            size="small"
                                            onClick={() => {
                                                setTasksOpen(false);
                                                locatePage(generation.pageId);
                                            }}
                                        >
                                            定位候选
                                        </Button>
                                    )}
                                    {generation.purpose === "image" && generation.status === "failed" && draft.pages.some((page) => page.id === generation.pageId) && (
                                        <Button
                                            size="small"
                                            disabled={editor.blocked}
                                            onClick={() => {
                                                setTasksOpen(false);
                                                locatePage(generation.pageId);
                                                setImageControlsOpen(true);
                                            }}
                                        >
                                            重新报价
                                        </Button>
                                    )}
                                    {generation.purpose === "review" && generation.proposal && (
                                        <details>
                                            <summary>
                                                查看审阅报告 · 修订 {generation.revision}
                                                {generation.revision !== server.revision ? "（历史）" : ""}
                                            </summary>
                                            <Input.TextArea aria-label="图片审阅报告" readOnly value={generation.proposal} rows={6} />
                                        </details>
                                    )}
                                    {generation.purpose !== "review" && generation.proposal && !imagePPTPending(generation) && (
                                        <Button
                                            size="small"
                                            disabled={editor.blocked}
                                            onClick={() => {
                                                setTasksOpen(false);
                                                editor.showProposal(generation);
                                            }}
                                        >
                                            比较并确认提案
                                        </Button>
                                    )}
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p className="ppt-muted">还没有后台任务。不会自动提交任何模型请求。</p>
                    )}
                </div>
            </AppModal>
            {busy && editor.busy !== "保存草稿" && (
                <div className="ppt-operation-status" role="status" aria-live="polite">
                    <Spin size="small" />
                    {editor.busy}
                    {editor.exportProgress ? ` · 正在验证图片 ${editor.exportProgress}` : ""}
                </div>
            )}
            {region && (
                <RegionRefineDialog
                    project={region.project}
                    base={region.base}
                    config={{ ...config, model: imageModel, imageModel }}
                    resolution={resolution}
                    onClose={() => setRegion(undefined)}
                    onSaved={(versionId) => {
                        const pageId = region.base.pageId;
                        setRegion(undefined);
                        void editor.refresh(true).then(() => locatePage(pageId, versionId || undefined));
                        void message.success("精修候选已保存，原采用图未更改。");
                    }}
                />
            )}
            <QuoteDialog editor={editor} />
            {revision && <VisualRevisionDialog key={revision.serial} open={revisionOpen} editor={editor} pageIds={revision.ids} onClose={() => setRevisionOpen(false)} onQuote={imageQuote} onSaved={setHasSavedTrial} />}
            <AppModal className="image-ppt ppt-workflow-modal" open={rehearsalIndex !== null} title="排练" width={900} onCancel={() => setRehearsalIndex(null)} footer={null}>
                {rehearsalIndex !== null && <ImagePPTRehearsal editor={editor} index={rehearsalIndex} onMove={moveRehearsal} />}
            </AppModal>
            <ProposalDialog editor={editor} onOutlineApplied={() => goStage("pages")} />
            <ConflictDialog editor={editor} />
            {exportOpen && (
                <ExportDialog
                    open={exportOpen}
                    repairing={exportRepair}
                    editor={editor}
                    resourceFailures={editor.resourceFailures}
                    onClose={() => {
                        setExportOpen(false);
                        setExportRepair(false);
                    }}
                    onLocate={(pageId) => {
                        setExportRepair(true);
                        const page = server.pages.find((item) => item.id === pageId);
                        locatePage(pageId, page && !editor.dirty ? imagePPTReviewCandidate(page)?.id : undefined);
                    }}
                />
            )}
            <AppModal
                className="image-ppt ppt-workflow-modal"
                open={Boolean(writing)}
                title="用一句话修改文稿"
                okText="获取修改报价"
                okButtonProps={{ disabled: !writing?.instruction.trim() || editor.preparationBlocked || !textModel }}
                onCancel={() => setWriting(null)}
                onOk={() => {
                    if (!writing) return;
                    setWriting(null);
                    void editor.quote(writing.purpose, [writing.pageId], config, textModel, "", skillPreferences.outline, writing.instruction);
                }}
            >
                {writing && (
                    <>
                        <label className="ppt-field">
                            目标操作
                            <Select
                                value={writing.purpose}
                                onChange={(purpose) => setWriting({ ...writing, purpose })}
                                options={[
                                    { value: "rewrite", label: "改写本页" },
                                    { value: "insert", label: "在本页后插入一页", disabled: draft.pages.length >= 80 },
                                ]}
                            />
                        </label>
                        <label className="ppt-field">
                            修改要求
                            <Input.TextArea
                                value={writing.instruction}
                                maxLength={1000}
                                rows={4}
                                placeholder={writing.purpose === "rewrite" ? "例如把正文缩成三个行动要点" : "例如增加一页下季度行动计划"}
                                onChange={(event) => setWriting({ ...writing, instruction: event.target.value })}
                            />
                        </label>
                    </>
                )}
            </AppModal>
            <AppModal
                className="image-ppt ppt-workflow-modal"
                open={Boolean(batchAdoption)}
                title="采用所选页面的最新候选"
                okText={`采用 ${batchAdoption?.choices.length ?? 0} 页`}
                okButtonProps={{ disabled: editor.blocked || batchAdoption?.revision !== server.revision }}
                onCancel={() => setBatchAdoption(undefined)}
                onOk={() => {
                    if (batchAdoption && batchAdoption.revision === server.revision) {
                        void editor.adoptCandidates(batchAdoption.choices.map(({ pageId, versionId }) => ({ pageId, versionId })));
                        setBatchAdoption(undefined);
                    }
                }}
            >
                <div className="ppt-candidate-confirm-grid">
                    {batchAdoption?.choices.map(({ pageId, pageNumber, title, resourceId }) => (
                        <figure className="ppt-field" key={pageId}>
                            <div className="ppt-thumbnail-image" data-ppt-aspect={draft.aspectRatio}>
                                <img src={pptImageURL(resourceId)} alt="" loading="lazy" />
                            </div>
                            <figcaption>
                                第 {pageNumber} 页 · {title}
                            </figcaption>
                        </figure>
                    ))}
                </div>
            </AppModal>
            <AppModal
                className="image-ppt ppt-workflow-modal"
                open={blocker.state === "blocked"}
                title="草稿尚未保存"
                okText={editor.cached ? "离开，保留本机草稿" : "离开并放弃草稿"}
                okButtonProps={{ danger: true }}
                onOk={() => blocker.state === "blocked" && blocker.proceed()}
                onCancel={() => blocker.state === "blocked" && blocker.reset()}
            >
                <p>{editor.cached ? "这些修改已暂存本机，重新打开项目时可以恢复。" : "当前修改尚未保存，离开可能丢失修改。"}</p>
            </AppModal>
        </WorkspacePage>
    );
}
