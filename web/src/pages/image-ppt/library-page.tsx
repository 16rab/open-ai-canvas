import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Alert, Button, Input, Select, Spin } from "antd";
import { ArrowUpRight, Copy, Pencil, Plus, Presentation, RefreshCw, Search, Trash2 } from "lucide-react";
import { WorkspacePage, PageHeader, CollectionGrid } from "@/components/layout/workspace-page";
import { CollectionToolbar } from "@/components/layout/collection-toolbar";
import { AppModal } from "@/components/ui/product/app-modal";
import { EmptyState } from "@/components/ui/product/empty-state";
import { useUserStore } from "@/stores/use-user-store";
import { assertCurrentUserSession, captureUserSession } from "@/lib/user-scope";
import { imagePPTApi, imagePPTDocument, imagePPTError, type ImagePPTSummary } from "@/services/api/image-ppt";
import { resolveResourceUrl, resourceStorageKey } from "@/services/api/resources";
import { ApiError } from "@/services/api/request";
import { imagePPTCreateDraftApi, type ImagePPTCreateDraftSummary } from "@/services/image-ppt-create-draft";
import "./image-ppt.css";

export default function ImagePPTLibraryPage() {
    const userId = useUserStore((state) => state.user?.id);
    return <ImagePPTLibrary key={userId || "guest"} />;
}

type LibraryItem = (ImagePPTSummary & { kind: "project" }) | (ImagePPTCreateDraftSummary & { kind: "draft" });

function ImagePPTLibrary() {
    const navigate = useNavigate();
    const [projects, setProjects] = useState<ImagePPTSummary[]>([]);
    const [drafts, setDrafts] = useState<ImagePPTCreateDraftSummary[]>([]);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [query, setQuery] = useState("");
    const [sort, setSort] = useState("updated");
    const [action, setAction] = useState<{ kind: "rename" | "duplicate" | "delete"; project: LibraryItem } | null>(null);
    const [name, setName] = useState("");
    const [actionError, setActionError] = useState<{ message: string; conflict: boolean } | null>(null);
    const [refreshingAction, setRefreshingAction] = useState(false);
    const load = useCallback(async () => {
        const session = captureUserSession();
        setLoading(true);
        setError("");
        try {
            const [projectResult, draftResult] = await Promise.allSettled([imagePPTApi.list(session.signal), imagePPTCreateDraftApi.list(session.signal)]);
            assertCurrentUserSession(session);
            if (projectResult.status === "fulfilled") setProjects(projectResult.value.projects || []);
            if (draftResult.status === "fulfilled") setDrafts(draftResult.value.drafts || []);
            setError([projectResult.status === "rejected" && `项目加载失败：${imagePPTError(projectResult.reason)}`, draftResult.status === "rejected" && `草稿加载失败：${imagePPTError(draftResult.reason)}`].filter(Boolean).join("；"));
        } catch (cause) {
            if (!session.signal.aborted) setError(imagePPTError(cause));
        } finally {
            if (!session.signal.aborted) setLoading(false);
        }
    }, []);
    useEffect(() => {
        void load();
    }, [load]);
    const visible = useMemo(() => {
        const items: LibraryItem[] = [...projects.map((item) => ({ ...item, kind: "project" as const })), ...drafts.map((item) => ({ ...item, kind: "draft" as const }))];
        const timestamp = (item: LibraryItem) => Date.parse(sort === "created" && item.kind === "project" ? item.createdAt : item.updatedAt);
        const needle = query.trim().toLocaleLowerCase();
        return items.filter((item) => item.title.toLocaleLowerCase().includes(needle)).sort((a, b) => (sort === "title" ? a.title.localeCompare(b.title, "zh-CN") : timestamp(b) - timestamp(a)));
    }, [drafts, projects, query, sort]);
    const refreshAction = async () => {
        if (!action || busy || refreshingAction) return;
        const session = captureUserSession();
        setRefreshingAction(true);
        try {
            const kind = action.project.kind;
            let project: LibraryItem | undefined;
            if (kind === "draft") {
                const { drafts: latest } = await imagePPTCreateDraftApi.list(session.signal);
                assertCurrentUserSession(session);
                const item = latest.find((entry) => entry.id === action.project.id);
                setDrafts(latest);
                if (item) project = { ...item, kind };
            } else {
                const { projects: latest } = await imagePPTApi.list(session.signal);
                assertCurrentUserSession(session);
                const item = latest?.find((entry) => entry.id === action.project.id);
                setProjects(latest || []);
                if (item) project = { ...item, kind };
            }
            if (!project) throw new Error("该文稿已不存在或不可访问，请关闭弹窗后刷新列表。");
            setAction({ ...action, project });
            setActionError(null);
        } catch (cause) {
            if (!session.signal.aborted) setActionError({ message: imagePPTError(cause), conflict: true });
        } finally {
            if (!session.signal.aborted) setRefreshingAction(false);
        }
    };
    const confirm = async () => {
        if (!action || busy || refreshingAction || actionError?.conflict || (action.kind === "rename" && !name.trim())) return;
        const session = captureUserSession();
        setBusy(true);
        setActionError(null);
        try {
            const { project, kind } = action;
            if (project.kind === "draft") {
                if (kind !== "delete") return;
                await imagePPTCreateDraftApi.remove(project.id, project.revision, session.signal);
                assertCurrentUserSession(session);
                setDrafts((current) => current.filter((item) => item.id !== project.id));
            } else if (kind === "delete") await imagePPTApi.remove(project.id, project.revision);
            else if (kind === "duplicate") {
                const copy = await imagePPTApi.duplicate(project.id, project.revision);
                assertCurrentUserSession(session);
                setAction(null);
                navigate(`/image-ppt/${encodeURIComponent(copy.id)}`);
                return;
            } else {
                const current = await imagePPTApi.get(project.id, session.signal);
                assertCurrentUserSession(session);
                if (current.revision !== project.revision) throw new ApiError("项目已在其他位置更新，请刷新项目后再确认。", { reason: "image_ppt_revision_conflict" });
                await imagePPTApi.save(project.id, project.revision, { ...imagePPTDocument(current), title: name.trim() });
            }
            assertCurrentUserSession(session);
            setAction(null);
            await load();
        } catch (cause) {
            const conflict = cause instanceof ApiError && (cause.reason === "image_ppt_revision_conflict" || cause.reason === "image_ppt_draft_revision_conflict");
            if (!session.signal.aborted) setActionError({ message: conflict ? "文稿已在其他位置更新，请刷新后再确认。" : imagePPTError(cause), conflict });
        } finally {
            if (!session.signal.aborted) setBusy(false);
        }
    };
    const titles = { rename: "重命名项目", duplicate: "复制项目", delete: "删除项目" };
    return (
        <WorkspacePage className="image-ppt ppt-library-page studio-collection-page">
            <div className="ppt-page-band">
                <PageHeader
                    title="图片 PPT"
                    description="每页一张完整图片，先比较候选，再明确采用并导出。"
                    meta={<span className="ppt-chip">{projects.length + drafts.length} 份文稿</span>}
                    actions={
                        <>
                            <Button icon={<RefreshCw size={16} />} onClick={() => void load()} disabled={busy || loading}>
                                刷新
                            </Button>
                            <Link to="/image-ppt/new">
                                <Button type="primary" icon={<Plus size={16} />}>
                                    新建演示
                                </Button>
                            </Link>
                        </>
                    }
                />
                {error && <Alert className="mt-3" type="error" showIcon message={error} />}
                <CollectionToolbar
                    label="图片 PPT 浏览工具"
                    active={Boolean(query) || sort !== "updated"}
                    onReset={() => {
                        setQuery("");
                        setSort("updated");
                    }}
                    trailing={<span className="ppt-muted">{query ? `${visible.length} 个匹配项目` : "你的演示文稿工作区"}</span>}
                >
                    <div className="ppt-library-toolbar">
                        <Input aria-label="搜索演示文稿" placeholder="搜索演示文稿" prefix={<Search size={16} />} value={query} onChange={(event) => setQuery(event.target.value)} allowClear />
                        <Select
                            aria-label="排序方式"
                            value={sort}
                            onChange={setSort}
                            options={[
                                { value: "updated", label: "最近更新" },
                                { value: "created", label: drafts.length ? "最近创建（草稿按更新）" : "最近创建" },
                                { value: "title", label: "项目名称" },
                            ]}
                        />
                    </div>
                </CollectionToolbar>
            </div>
            {loading ? (
                <div className="ppt-loading">
                    <Spin tip="加载项目" />
                </div>
            ) : visible.length ? (
                <CollectionGrid className="ppt-library-grid">
                    {visible.map((project) => {
                        const isDraft = project.kind === "draft";
                        const cover = isDraft ? undefined : project.coverResourceId;
                        const id = encodeURIComponent(project.id);
                        return (
                            <article className="ppt-project-card" key={`${project.kind}:${project.id}`}>
                                <Link className="ppt-project-open" to={isDraft ? `/image-ppt/new?draft=${id}` : `/image-ppt/${id}`} aria-label={`${isDraft ? "继续编辑草稿" : "打开"} ${project.title}`}>
                                    <div className={`ppt-project-cover ${cover ? "" : "is-empty"}`}>
                                        {cover ? (
                                            <img src={resolveResourceUrl(resourceStorageKey(cover))} alt="已采用的封面" loading="lazy" />
                                        ) : (
                                            <>
                                                <span className="ppt-project-glyph">{project.title.slice(0, 1)}</span>
                                                <Presentation aria-hidden size={24} />
                                            </>
                                        )}
                                        <span className="ppt-cover-badge">
                                            {isDraft ? (
                                                "草稿"
                                            ) : (
                                                <>
                                                    {project.pageCount} 页 · {project.aspectRatio}
                                                    {project.currentAdopted !== undefined && ` · ${project.currentAdopted} 页已采用`}
                                                </>
                                            )}
                                        </span>
                                    </div>
                                    <div className="ppt-project-body">
                                        <h2>{project.title}</h2>
                                        <p>
                                            更新于 <time dateTime={project.updatedAt}>{new Date(project.updatedAt).toLocaleString()}</time>
                                        </p>
                                        <span className="ppt-project-entry">
                                            {isDraft ? "继续编辑" : "进入工作台"} <ArrowUpRight size={14} />
                                        </span>
                                    </div>
                                </Link>
                                <div className="ppt-card-actions">
                                    {(
                                        [
                                            ["rename", Pencil, "重命名"],
                                            ["duplicate", Copy, "复制"],
                                            ["delete", Trash2, "删除"],
                                        ] as const
                                    )
                                        .filter(([kind]) => !isDraft || kind === "delete")
                                        .map(([kind, Icon, label]) => (
                                            <Button
                                                key={kind}
                                                size="small"
                                                danger={kind === "delete"}
                                                icon={<Icon size={14} />}
                                                onClick={() => {
                                                    setAction({ kind, project });
                                                    setName(project.title);
                                                    setActionError(null);
                                                }}
                                                disabled={busy}
                                            >
                                                {label}
                                            </Button>
                                        ))}
                                </div>
                            </article>
                        );
                    })}
                </CollectionGrid>
            ) : (
                <EmptyState
                    icon={Presentation}
                    title={query ? "没有匹配的演示文稿" : error ? "项目加载失败" : "创建第一份图片 PPT"}
                    description={query ? "试试其他关键词。" : error ? "请刷新重试，项目内容不会被替换为示例数据。" : "从主题或已有大纲开始，也可以逐页手动编辑。"}
                    action={
                        !query && !error ? (
                            <Link to="/image-ppt/new">
                                <Button type="primary">新建演示</Button>
                            </Link>
                        ) : undefined
                    }
                />
            )}
            <AppModal
                open={Boolean(action)}
                title={action?.project.kind === "draft" ? "删除草稿" : action ? titles[action.kind] : "项目操作"}
                onCancel={() => !busy && !refreshingAction && setAction(null)}
                confirmLoading={busy}
                okText={action?.kind === "delete" ? "确认删除" : "确认"}
                okButtonProps={{ danger: action?.kind === "delete", disabled: refreshingAction || actionError?.conflict || (action?.kind === "rename" && !name.trim()) }}
                onOk={() => void confirm()}
            >
                {actionError && (
                    <Alert
                        type="error"
                        showIcon
                        message={actionError.message}
                        action={
                            actionError.conflict && (
                                <Button size="small" loading={refreshingAction} onClick={() => void refreshAction()}>
                                    刷新
                                </Button>
                            )
                        }
                    />
                )}
                {action?.kind === "rename" ? (
                    <label className="ppt-field">
                        项目名称
                        <Input autoFocus maxLength={80} value={name} onChange={(event) => setName(event.target.value)} onPressEnter={() => name.trim() && void confirm()} />
                    </label>
                ) : (
                    <p>
                        {action?.kind === "delete"
                            ? `确认永久删除「${action.project.title}」？${action.project.kind === "draft" ? "草稿内容将无法恢复。" : "项目中的页面和候选记录将无法恢复。"}`
                            : `复制「${action?.project.title}」已保存的页面内容、参考图与已采用图片？不复制候选历史、运行任务或报价。新项目将独立打开，旧图片的需更新状态会保留。`}
                    </p>
                )}
            </AppModal>
        </WorkspacePage>
    );
}
