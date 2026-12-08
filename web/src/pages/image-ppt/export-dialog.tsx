import { useEffect, useRef, useState } from "react";
import { Alert, Button, Checkbox, Select } from "antd";
import { AppModal } from "@/components/ui/product/app-modal";
import { imagePPTCandidateCurrent } from "@/services/api/image-ppt";
import { imagePPTAdoptedUnreadable, imagePPTPreflightKey, type ImagePPTResourceFailure } from "@/services/image-ppt-editor";
import type { ImagePPTEditor } from "./use-image-ppt-editor";
import { focusImagePPTPage } from "./deck-workspace";
import type { ImagePPTExportFormat } from "@/services/image-ppt-export";

const EXPORT_ISSUE_LABELS: Record<string, string> = {
    image_ppt_export_not_generated: "未生成",
    image_ppt_export_candidate_not_adopted: "尚未采用图片",
    image_ppt_export_stale: "旧采用图需更新",
    image_ppt_export_aspect_ratio_changed: "画幅已更改，请重新出图并采用",
    image_ppt_export_resource_unreadable: "资源不可读",
    image_ppt_export_empty_document: "空文稿",
};
const EXPORT_FORMAT_LABELS = { pptx: "PPTX", pdf: "PDF", zip: "图片 ZIP" } as const;

export function ExportDialog({
    open,
    repairing,
    editor,
    onClose,
    onLocate,
    resourceFailures,
}: {
    open: boolean;
    repairing: boolean;
    editor: ImagePPTEditor;
    onClose: () => void;
    onLocate: (id: string) => void;
    resourceFailures: ImagePPTResourceFailure[];
}) {
    const [scope, setScope] = useState<"all" | "ready" | "current" | "selected">("all");
    const [format, setFormat] = useState<ImagePPTExportFormat>("pptx");
    const [allowStale, setAllowStale] = useState(false);
    const [request, setRequest] = useState<{ key: string; scopeKey: string } | null>(null);
    const [exportResult, setExportResult] = useState<"complete" | "failed" | null>(null);
    const focusTarget = useRef<string | null>(null);
    const server = editor.server!;
    const draft = editor.draft!;
    const readyIds = draft.pages
        .filter((page) => {
            const saved = server.pages.find((item) => item.id === page.id);
            const adopted = saved?.versions.find((version) => version.id === saved.adoptedVersionId);
            return saved && adopted?.resourceId && !saved.stale && imagePPTCandidateCurrent(saved, adopted) && !imagePPTAdoptedUnreadable(page.id, server, resourceFailures);
        })
        .map((page) => page.id);
    const pageIds = draft.pages.map((page) => page.id);
    const scopes = {
        all: pageIds,
        ready: readyIds,
        current: pageIds.filter((id) => id === editor.activeId),
        selected: pageIds.filter((id) => editor.selectedIds.includes(id)),
    };
    const ids = scopes[scope];
    const key = imagePPTPreflightKey(server.id, server.revision, ids, allowStale);
    const scopeKey = JSON.stringify([server.id, scope, ids, allowStale]);
    const report = editor.preflight;
    // Preflight can save the draft, advancing its revision without changing the requested scope.
    const matchingReport = open && !repairing && !editor.blocked && request?.scopeKey === scopeKey && report && imagePPTPreflightKey(report.projectId, report.revision, report.pageIds, report.allowStale) === key ? report : null;
    const canExport = Boolean(matchingReport?.canExport && ids.length && !matchingReport.issues.some((issue) => issue.blocking));
    const check = () => {
        setRequest({ key, scopeKey });
        setExportResult(null);
        void editor.checkExport(ids, allowStale);
    };
    useEffect(() => {
        if (open && !repairing && ids.length && !editor.preparationBlocked && (request?.key !== key || request?.scopeKey !== scopeKey) && !matchingReport) check();
    }, [open, repairing, ids.length, editor.preparationBlocked, request, key, scopeKey, matchingReport]);
    const issues = matchingReport?.issues ?? [];
    const blockingIssues = issues.filter((issue) => issue.blocking);
    const blocked = Array.from(new Set(blockingIssues.map((issue) => issue.pageId)))
        .map((pageId) => ({ pageId, issues: blockingIssues.filter((issue) => issue.pageId === pageId) }))
        .sort((a, b) => a.issues[0].pageNumber - b.issues[0].pageNumber);
    const renderIssues = (items: typeof blocked) => (
        <ul className="ppt-export-issue-list">
            {items.map((group) => (
                <li key={group.pageId || "document"}>
                    <div className="ppt-field">
                        <strong>
                            {group.pageId ? `第 ${group.issues[0].pageNumber} 页 · ` : ""}
                            {group.issues.map((issue) => EXPORT_ISSUE_LABELS[issue.issueCode] || issue.message).join("、")}
                        </strong>
                        {group.pageId && <span className="ppt-muted">{draft.pages.find((page) => page.id === group.pageId)?.title}</span>}
                    </div>
                    {group.pageId && draft.pages.some((page) => page.id === group.pageId) && (
                        <Button
                            type="link"
                            onClick={() => {
                                focusTarget.current = group.pageId;
                                setRequest(null);
                                setExportResult(null);
                                onLocate(group.pageId);
                            }}
                        >
                            查看页面
                        </Button>
                    )}
                </li>
            ))}
        </ul>
    );
    return (
        <AppModal
            className="image-ppt ppt-workflow-modal ppt-export-dialog"
            styles={{ body: { maxHeight: "min(65dvh, 42rem)", overflowY: "auto" } }}
            open={open && !repairing}
            title="导出演示文稿"
            width={580}
            okText={`导出 ${ids.length} 页 ${EXPORT_FORMAT_LABELS[format]}`}
            confirmLoading={editor.busy === "导出文件"}
            okButtonProps={{ disabled: !canExport }}
            onCancel={() => !editor.busy && onClose()}
            afterClose={() => {
                const pageId = focusTarget.current;
                focusTarget.current = null;
                if (pageId) focusImagePPTPage(pageId);
            }}
            onOk={async () => {
                if (matchingReport && canExport) {
                    setExportResult(null);
                    const completed = await editor.exportDeck(ids, allowStale, matchingReport, format);
                    setExportResult(completed ? "complete" : "failed");
                }
            }}
        >
            <div className="ppt-export-options">
                <label className="ppt-field">
                    文件格式
                    <Select
                        value={format}
                        disabled={!!editor.busy}
                        onChange={(value) => {
                            setFormat(value);
                            setExportResult(null);
                        }}
                        options={[
                            { value: "pptx", label: "图片式 PPTX" },
                            { value: "pdf", label: "PDF" },
                            { value: "zip", label: "逐页图片（ZIP）" },
                        ]}
                    />
                </label>
                <label className="ppt-field">
                    导出范围
                    <Select
                        aria-label="导出范围"
                        value={scope}
                        disabled={!!editor.busy}
                        onChange={(value) => {
                            setScope(value);
                            setAllowStale(false);
                            setRequest(null);
                            setExportResult(null);
                        }}
                        options={[
                            { value: "ready", label: "已就绪 " + scopes.ready.length + " 页" },
                            { value: "current", label: "当前页（" + scopes.current.length + " 页）" },
                            { value: "selected", label: "所选 " + scopes.selected.length + " 页" },
                            { value: "all", label: "整稿 " + scopes.all.length + " 页" },
                        ]}
                    />
                </label>
            </div>
            <div className="ppt-field ppt-export-readiness">
                {editor.error && <Alert type="error" showIcon role="alert" message={editor.error} closable onClose={() => editor.setError("")} />}
                <div role="status" aria-live="polite" aria-atomic="true">
                    {editor.busy === "导出预检" ? (
                        editor.dirty ? (
                            "正在保存并检查…"
                        ) : (
                            "正在检查页面…"
                        )
                    ) : editor.busy === "导出文件" ? (
                        `正在准备 ${EXPORT_FORMAT_LABELS[format]} · ${editor.exportProgress || "0 / " + ids.length} 页`
                    ) : exportResult === "complete" ? (
                        "已发起下载。"
                    ) : exportResult === "failed" ? (
                        "导出中断，请检查问题后重试。"
                    ) : !ids.length ? (
                        "当前范围没有可检查的页面。"
                    ) : canExport ? (
                        <strong>{ids.length} 页可导出</strong>
                    ) : matchingReport ? (
                        <strong>处理以下问题后可导出</strong>
                    ) : null}
                </div>
                {blocked.length > 0 && renderIssues(blocked)}
                {scope !== "ready" && (allowStale || issues.some((issue) => issue.issueCode === "image_ppt_export_stale")) && (
                    <Checkbox checked={allowStale} disabled={!!editor.busy} onChange={(event) => setAllowStale(event.target.checked)}>
                        允许使用需更新的旧图
                    </Checkbox>
                )}
                {!editor.busy && !matchingReport && request?.key === key && request.scopeKey === scopeKey && ids.length > 0 && (
                    <Button disabled={editor.preparationBlocked} onClick={check}>
                        重新检查
                    </Button>
                )}
            </div>
        </AppModal>
    );
}
