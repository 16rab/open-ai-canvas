import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, Button, Checkbox, Dropdown, InputNumber, Select } from "antd";
import { ImagePlus, ListFilter, MoreHorizontal, MoveHorizontal, Plus, Trash2 } from "lucide-react";
import { AppModal } from "@/components/ui/product/app-modal";
import { IMAGE_PPT_FILTERS, IMAGE_PPT_STATUS_LABELS, imagePPTPageStates, selectImagePPTVisible, imagePPTAdoptedUnreadable, type ImagePPTResourceFailure, type ImagePPTFilter, type ImagePPTPageAction } from "@/services/image-ppt-editor";
import { imagePPTPending } from "@/services/api/image-ppt";
import type { ImagePPTEditor } from "./use-image-ppt-editor";
import { pptImageURL } from "./editor-panels";
import { usePageRailDrag } from "./use-page-rail-drag";

export function focusImagePPTPage(id: string) {
    requestAnimationFrame(() => {
        const target = id ? document.querySelector<HTMLButtonElement>('.ppt-page-thumbnail[data-page-id="' + CSS.escape(id) + '"]') : document.querySelector<HTMLButtonElement>(".ppt-add-page");
        target?.focus();
        target?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
}

export function DeckWorkspace({
    editor,
    children,
    actions,
    resourceFailures,
    onUnreadable,
    locationRequest,
}: {
    editor: ImagePPTEditor;
    children: ReactNode;
    actions: ReactNode;
    resourceFailures: ImagePPTResourceFailure[];
    onUnreadable: ImagePPTEditor["markUnreadable"];
    locationRequest: { id: string; serial: number } | null;
}) {
    const [filters, setFilters] = useState<ImagePPTFilter[]>([]);
    const [deleting, setDeleting] = useState<string[]>([]);
    const [moving, setMoving] = useState("");
    const [position, setPosition] = useState<number | null>(1);
    const focusAfterClose = useRef<string | null>(null);
    const [filtersOpen, setFiltersOpen] = useState(false);
    useEffect(() => {
        if (locationRequest) {
            setFilters([]);
            editor.setActiveId(locationRequest.id);
            focusImagePPTPage(locationRequest.id);
        }
    }, [locationRequest, editor.setActiveId]);
    const draft = editor.draft!;
    const server = editor.server!;
    const evidence =
        editor.preflight?.projectId === server.id && editor.preflight.revision === server.revision
            ? editor.preflight.issues
                  .filter((issue) => issue.issueCode === "image_ppt_export_resource_unreadable")
                  .flatMap((issue) =>
                      server.pages
                          .filter((saved) => saved.id === issue.pageId)
                          .flatMap((saved) =>
                              saved.versions.filter((version) => version.id === saved.adoptedVersionId).map((version) => ({ projectId: server.id, revision: server.revision, pageId: saved.id, versionId: version.id, resourceId: version.resourceId })),
                          ),
                  )
            : [];
    const states = new Map(draft.pages.map((page) => [page.id, imagePPTPageStates(page, server, draft, [...resourceFailures, ...evidence])]));
    const visible = draft.pages.filter((page) => !filters.length || filters.some((filter) => states.get(page.id)!.includes(filter)));
    const visibleIds = visible.map((page) => page.id);
    const selected = editor.selectedIds.filter((id) => draft.pages.some((page) => page.id === id));
    const visibleSelected = selected.filter((id) => visibleIds.includes(id));
    const busy = Boolean(editor.busy);
    const apply = (action: ImagePPTPageAction, afterDialog = false) => {
        const id = editor.changePages(action);
        if (id === undefined) return;
        if (action.type !== "move") setFilters([]);
        const focusId = action.type === "move" ? action.pageId : id;
        if (afterDialog) focusAfterClose.current = focusId;
        else focusImagePPTPage(focusId);
    };
    const afterClose = () => {
        if (focusAfterClose.current !== null) {
            focusImagePPTPage(focusAfterClose.current);
            focusAfterClose.current = null;
        }
    };
    const pendingDeletion = server.generations.some((job) => deleting.includes(job.pageId) && job.purpose === "image" && imagePPTPending(job));
    const showGaps = !filters.length;
    const showHandles = showGaps && draft.pages.length > 1;
    const canMove = showHandles && !busy && !editor.conflict;
    const drag = usePageRailDrag(canMove, (pageId, position) => apply({ type: "move", pageId, position }));
    const openMove = (pageId: string, index: number) => {
        setMoving(pageId);
        setPosition(index + 1);
    };
    const insertionGap = (index: number, pageId?: string) => (
        <li className="ppt-page-gap" data-drop-target={drag.drop?.boundary === index || undefined}>
            <button
                type="button"
                aria-label={pageId ? `在第 ${index + 1} 页前插入空白页` : "在文稿末尾插入空白页"}
                title={pageId ? `在第 ${index + 1} 页前插入空白页` : "在文稿末尾插入空白页"}
                disabled={busy || editor.conflict || draft.pages.length >= 80}
                onClick={() => apply({ type: "insert", pageId, position: pageId ? "before" : "after" })}
            >
                <Plus size={14} aria-hidden />
            </button>
        </li>
    );
    const cards = (
        <ol ref={drag.listRef} className="ppt-page-list" data-reorder-active={Boolean(drag.drop) || undefined}>
            {visible.map((page) => {
                const index = draft.pages.findIndex((item) => item.id === page.id);
                const saved = server.pages.find((item) => item.id === page.id);
                const adopted = saved?.versions.find((version) => version.id === saved.adoptedVersionId);
                const isCurrent = page.id === editor.activeId;
                return (
                    <Fragment key={page.id}>
                        {showGaps && insertionGap(index, page.id)}
                        <li data-sort-page={page.id} data-dragged={drag.drop?.pageId === page.id || undefined} className={isCurrent ? "is-active" : undefined}>
                            <div className="ppt-page-select">
                                <Checkbox checked={selected.includes(page.id)} aria-label={"选择第 " + (index + 1) + " 页用于批量操作"} onChange={(event) => editor.setSelectedIds(selectImagePPTVisible(selected, [page.id], event.target.checked))} />
                                {showHandles ? (
                                    <button type="button" className="ppt-page-number ppt-page-grip" aria-label={`移动第 ${index + 1} 页`} title="拖动排序，或点击指定页位" disabled={!canMove} {...drag.handle(page.id, () => openMove(page.id, index))}>
                                        <MoveHorizontal size={14} aria-hidden />
                                        {index + 1}
                                    </button>
                                ) : (
                                    <span className="ppt-page-number">{index + 1}</span>
                                )}
                                <Dropdown
                                    trigger={["click"]}
                                    menu={{
                                        items: [
                                            { key: "before", label: "在此页前插入空白页", disabled: busy || draft.pages.length >= 80 },
                                            { key: "after", label: "在此页后插入空白页", disabled: busy || draft.pages.length >= 80 },
                                            { key: "copy", label: "复制内容与参考图（不复制图片）", disabled: busy || draft.pages.length >= 80 },
                                            { key: "up", label: "上移一页", disabled: busy || index === 0 },
                                            { key: "down", label: "下移一页", disabled: busy || index === draft.pages.length - 1 },
                                            { key: "move", label: "移动到指定页位", disabled: busy || draft.pages.length < 2 },
                                            { key: "delete", label: "删除此页", danger: true, disabled: busy },
                                        ],
                                        onClick: ({ key }) => {
                                            if (key === "before" || key === "after") apply({ type: "insert", pageId: page.id, position: key });
                                            else if (key === "copy") apply({ type: "copy", pageId: page.id });
                                            else if (key === "up" || key === "down") apply({ type: "move", pageId: page.id, position: index + (key === "up" ? 0 : 2) });
                                            else if (key === "delete") setDeleting([page.id]);
                                            else openMove(page.id, index);
                                        },
                                    }}
                                >
                                    <Button type="text" aria-label={"第 " + (index + 1) + " 页操作"} icon={<MoreHorizontal size={16} />} />
                                </Dropdown>
                            </div>
                            <button
                                type="button"
                                className="ppt-page-thumbnail"
                                data-page-id={page.id}
                                aria-current={isCurrent ? "page" : undefined}
                                aria-label={`预览第 ${index + 1} 页 ${page.title || "未命名页面"}`}
                                onClick={() => editor.setActiveId(page.id)}
                            >
                                <span className="ppt-thumbnail-image">
                                    {adopted?.resourceId && !imagePPTAdoptedUnreadable(page.id, server, [...resourceFailures, ...evidence]) ? (
                                        <img
                                            key={editor.resourceReadKey(page.id)}
                                            src={editor.resourceReadURL(page.id) || pptImageURL(adopted.resourceId)}
                                            loading="lazy"
                                            alt=""
                                            onError={() => onUnreadable(page.id, adopted.id, adopted.resourceId, server.revision)}
                                        />
                                    ) : (
                                        <ImagePlus size={24} aria-hidden />
                                    )}
                                </span>
                                <span className="ppt-thumbnail-caption">
                                    <span className="ppt-thumbnail-title">{page.title || "未命名页面"}</span>
                                    {isCurrent && (
                                        <span className="ppt-current-page-label" aria-hidden="true">
                                            当前页
                                        </span>
                                    )}
                                </span>
                            </button>
                            <div className="ppt-page-meta">
                                <div className="ppt-deck-states">
                                    {adopted && (
                                        <span className="ppt-deck-status" data-status="adopted">
                                            已采用
                                        </span>
                                    )}
                                    {states.get(page.id)!.map((status) => (
                                        <span key={status} className="ppt-deck-status" data-status={status}>
                                            {IMAGE_PPT_STATUS_LABELS[status]}
                                        </span>
                                    ))}
                                </div>
                            </div>
                        </li>
                    </Fragment>
                );
            })}
            {showGaps && draft.pages.length > 0 && insertionGap(draft.pages.length)}
        </ol>
    );
    const toolbar = (
        <section className="ppt-deck-toolbar" aria-label="整稿视图与筛选">
            <div className="ppt-deck-controls">
                {actions}
                <Button className="ppt-add-page" type="text" icon={<Plus size={16} />} disabled={busy || draft.pages.length >= 80} onClick={() => apply({ type: "insert", position: "after" })}>
                    添加页
                </Button>
                <Button type="text" icon={<ListFilter size={16} />} onClick={() => setFiltersOpen(true)} aria-label="筛选与批量管理">
                    筛选{filters.length ? ` ${filters.length}` : ""}
                    {selected.length ? ` · 已选 ${selected.length}` : ""}
                </Button>
            </div>
            {!!editor.activeId && !visibleIds.includes(editor.activeId) && (
                <Button type="link" onClick={() => setFilters([])}>
                    当前页已隐藏 · 清除筛选
                </Button>
            )}
        </section>
    );
    return (
        <>
            <AppModal className="image-ppt ppt-workflow-modal" open={filtersOpen} title="筛选与批量管理" onCancel={() => setFiltersOpen(false)} footer={null}>
                <div className="ppt-deck-filters">
                    <Select
                        mode="multiple"
                        aria-label="页面状态筛选，满足任一状态"
                        placeholder="全部状态（多选为满足任一）"
                        value={filters}
                        onChange={setFilters}
                        maxTagCount="responsive"
                        options={IMAGE_PPT_FILTERS.map((status) => ({ value: status, label: IMAGE_PPT_STATUS_LABELS[status] + " " + draft.pages.filter((page) => states.get(page.id)!.includes(status)).length }))}
                    />
                    <div className="ppt-deck-controls">
                        <Checkbox
                            checked={visible.length > 0 && visibleSelected.length === visible.length}
                            indeterminate={visibleSelected.length > 0 && visibleSelected.length < visible.length}
                            disabled={!visible.length}
                            onChange={(event) => editor.setSelectedIds(selectImagePPTVisible(selected, visibleIds, event.target.checked))}
                        >
                            全选筛选结果
                        </Checkbox>
                        <span>
                            已选 {selected.length}（筛选中 {visibleSelected.length}）
                        </span>
                        <Button disabled={!selected.length} onClick={() => editor.setSelectedIds([])}>
                            清空选择
                        </Button>
                        <Button
                            danger
                            icon={<Trash2 size={14} />}
                            disabled={busy || !selected.length}
                            onClick={() => {
                                setFiltersOpen(false);
                                setDeleting(selected);
                            }}
                        >
                            删除所选 {selected.length} 页
                        </Button>
                    </div>
                    <p className="ppt-muted">{draft.pages.length} / 80 页 · 全选仅影响筛选结果。清空选择与删除所选包含已选的隐藏页。</p>
                </div>
            </AppModal>
            <div className="ppt-editor-grid">
                <aside className="ppt-page-rail" aria-label="页面列表">
                    {toolbar}
                    {cards}
                    {!visible.length && <p className="ppt-muted">{draft.pages.length ? "没有符合筛选的页面。" : "文稿还没有页面。"}</p>}
                </aside>
                <div className="ppt-deck-detail">{children}</div>
            </div>
            <AppModal
                className="image-ppt ppt-workflow-modal ppt-deck-dialog"
                styles={{ body: { maxHeight: "65dvh", overflowY: "auto" } }}
                open={deleting.length > 0}
                title={"删除 " + deleting.length + " 页"}
                okText="确认从草稿删除"
                okButtonProps={{ danger: true, disabled: busy || pendingDeletion }}
                onCancel={() => setDeleting([])}
                afterClose={afterClose}
                onOk={() => {
                    apply({ type: "delete", pageIds: deleting }, true);
                    setDeleting([]);
                }}
            >
                <p>
                    共 {deleting.length} 页，其中 {deleting.filter((id) => !visibleIds.includes(id)).length} 页位于当前筛选外。此操作修改本地草稿，删除后仍需保存；保存后这些页面及候选历史将从项目移除。允许删除至空稿。
                </p>
                <ul>
                    {draft.pages
                        .filter((page) => deleting.includes(page.id))
                        .map((page) => (
                            <li key={page.id}>
                                {draft.pages.findIndex((item) => item.id === page.id) + 1}. {page.title || "未命名页面"}
                            </li>
                        ))}
                </ul>
                {pendingDeletion && <Alert type="warning" showIcon message="所选页仍有进行中的图片任务。请等待任务结束再删除；当前草稿已保留，不会自动取消任务。" />}
            </AppModal>
            <AppModal
                className="image-ppt ppt-workflow-modal ppt-deck-dialog"
                styles={{ body: { maxHeight: "65dvh", overflowY: "auto" } }}
                open={!!moving}
                title="移动到指定页位"
                okText="移动页面"
                okButtonProps={{ disabled: busy || !position || !Number.isInteger(position) || position < 1 || position > draft.pages.length }}
                onCancel={() => setMoving("")}
                afterClose={afterClose}
                onOk={() => {
                    apply({ type: "move", pageId: moving, position: position! }, true);
                    setMoving("");
                }}
            >
                <label className="ppt-field">
                    最终页位（1–{draft.pages.length}）<InputNumber min={1} max={draft.pages.length} precision={0} value={position} onChange={setPosition} />
                </label>
                <p>以移动后的文稿页码为准，当前页和已选页身份保持不变。</p>
            </AppModal>
        </>
    );
}
