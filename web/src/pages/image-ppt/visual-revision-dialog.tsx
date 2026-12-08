import { useEffect, useRef, useState } from "react";
import { Alert, Button, Input } from "antd";
import { AppModal } from "@/components/ui/product/app-modal";
import { imagePPTCandidateCurrent, imagePPTPending } from "@/services/api/image-ppt";
import { localForageStorageForScope } from "@/lib/localforage-storage";
import { assertCurrentUserSession, captureUserSession } from "@/lib/user-scope";
import type { ImagePPTEditor } from "./use-image-ppt-editor";

type RevisionTarget = { pageId: string; inputHash: string; description: string; title?: string };
type Trial = { inputHash: string; previousVersionIds: string[] };
type SavedTrial = { targets: RevisionTarget[]; trial: Trial };
const section = "\n\n本轮画面修改：";
const storageKey = (projectId: string) => "image-ppt:visual-trial:" + projectId;

export async function readImagePPTTrial(projectId: string): Promise<SavedTrial | null> {
    const session = captureUserSession();
    const raw = await localForageStorageForScope(session.scope).getItem(storageKey(projectId));
    assertCurrentUserSession(session);
    if (typeof raw !== "string") return null;
    const saved: SavedTrial = JSON.parse(raw);
    if (
        !Array.isArray(saved?.targets) ||
        !saved.targets.length ||
        saved.targets.length > 80 ||
        new Set(saved.targets.map((item) => item?.pageId)).size !== saved.targets.length ||
        !saved.targets.every((item) => typeof item?.pageId === "string" && typeof item.inputHash === "string" && typeof item.description === "string" && item.description.length <= 12000 && (item.title === undefined || typeof item.title === "string")) ||
        typeof saved.trial?.inputHash !== "string" ||
        !Array.isArray(saved.trial.previousVersionIds) ||
        saved.trial.previousVersionIds.some((id) => typeof id !== "string")
    )
        return null;
    return saved;
}

export function VisualRevisionDialog({ open, editor, pageIds, onClose, onQuote, onSaved }: { open: boolean; editor: ImagePPTEditor; pageIds: string[]; onClose: () => void; onQuote: (ids: string[]) => void; onSaved: (saved: boolean) => void }) {
    const [feedback, setFeedback] = useState("");
    const [newTitle, setNewTitle] = useState("");
    const [targets, setTargets] = useState<RevisionTarget[]>([]);
    const [trial, setTrial] = useState<Trial>();
    const [batchSaved, setBatchSaved] = useState(false);
    const [status, setStatus] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const submittingRef = useRef(false);
    const mountedRef = useRef(false);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);
    const server = editor.server!;
    const resume = pageIds.length === 0;
    useEffect(() => {
        if (!resume) return;
        let mounted = true;
        void readImagePPTTrial(server.id)
            .then((saved) => {
                if (!mounted) return;
                if (!saved) {
                    setStatus("此设备上没有可继续的试页。");
                    return;
                }
                setTargets(saved.targets);
                setTrial(saved.trial);
            })
            .catch(() => {
                if (mounted) setStatus("无法读取此设备上的试页记录。");
            });
        return () => {
            mounted = false;
        };
    }, [resume, server.id]);
    const trialPage = server.pages.find((page) => page.id === targets[0]?.pageId);
    const adopted = trialPage?.versions.find((version) => version.id === trialPage.adoptedVersionId);
    const trialApproved = Boolean(trial && trialPage?.inputHash === trial.inputHash && adopted && imagePPTCandidateCurrent(trialPage, adopted) && !trial.previousVersionIds.includes(adopted.id));
    const remaining = targets.slice(1);
    const usable = (target: RevisionTarget) =>
        (target.description.trim() || target.title?.trim()) &&
        target.description.length <= 12000 &&
        server.pages.some((page) => page.id === target.pageId && page.inputHash === target.inputHash) &&
        !server.generations.some((job) => job.pageId === target.pageId && imagePPTPending(job));
    const preview = () => {
        const pageSet = server.pages.filter((page) => pageIds.includes(page.id));
        if (pageSet.length !== pageIds.length || (!feedback.trim() && !newTitle.trim())) return;
        setTargets(
            pageSet.map((page) => ({
                pageId: page.id,
                inputHash: page.inputHash,
                description: feedback.trim() ? [page.description.split(/(?:^|\n\n)本轮画面修改：/u)[0].trim(), feedback.trim()].join(section).trim() : page.description,
                title: pageIds.length === 1 ? newTitle.trim() || undefined : undefined,
            })),
        );
    };
    const submit = async (batch: boolean) => {
        const changes = batch ? remaining : targets.slice(0, 1);
        if (submittingRef.current || !changes.length || !changes.every(usable) || (batch && !trialApproved)) return;
        submittingRef.current = true;
        setSubmitting(true);
        const previousVersionIds = trialPage?.versions.map((version) => version.id) || [];
        const session = captureUserSession();
        const saved = await editor.saveVisualRevision(changes);
        if (!saved || session.signal.aborted || !mountedRef.current) {
            submittingRef.current = false;
            if (mountedRef.current) setSubmitting(false);
            return;
        }
        let checkpoint: SavedTrial | null = null;
        if (batch) setBatchSaved(true);
        else {
            const page = saved.pages.find((item) => item.id === changes[0].pageId);
            if (!page) {
                submittingRef.current = false;
                setSubmitting(false);
                return;
            }
            const nextTrial = { inputHash: page.inputHash, previousVersionIds };
            setTrial(nextTrial);
            checkpoint = { targets, trial: nextTrial };
            editor.setActiveId(page.id);
        }
        try {
            const storage = localForageStorageForScope(session.scope);
            if (checkpoint) await storage.setItem(storageKey(server.id), JSON.stringify(checkpoint));
            else await storage.removeItem(storageKey(server.id));
            assertCurrentUserSession(session);
            if (mountedRef.current) onSaved(Boolean(checkpoint));
        } catch {
            if (!session.signal.aborted && mountedRef.current) editor.setError("提示词已保存到项目，但此设备未能更新精修继续记录。");
        } finally {
            submittingRef.current = false;
            if (mountedRef.current) setSubmitting(false);
        }
        if (session.signal.aborted || !mountedRef.current) return;
        onClose();
        onQuote(changes.map((change) => change.pageId));
    };
    return (
        <AppModal
            className="image-ppt ppt-workflow-modal"
            open={open}
            title="改画面"
            onCancel={onClose}
            footer={[
                <Button key="close" onClick={onClose}>
                    返回
                </Button>,
                ...(!trial && targets.length > 0
                    ? [
                          <Button key="trial" type="primary" loading={submitting} disabled={editor.blocked || !usable(targets[0])} onClick={() => void submit(false)}>
                              保存试页并查看报价
                          </Button>,
                      ]
                    : []),
                ...(trial && remaining.length > 0 && !batchSaved
                    ? [
                          <Button key="batch" type="primary" loading={submitting} disabled={editor.blocked || !trialApproved || !remaining.every(usable)} onClick={() => void submit(true)}>
                              保存其余页并查看报价
                          </Button>,
                      ]
                    : []),
            ]}
        >
            <p className="ppt-muted">预览新提示词，先生成一页。采用试页后，可为其余页面保存并获取报价。</p>
            {editor.error && <Alert type="error" message={editor.error} />}
            {status && <p role="status">{status}</p>}
            {trial && <Alert type={trialApproved ? "success" : "info"} message={batchSaved ? "其余页面的提示词已保存。" : trialApproved ? "试页已采用。" : "请先生成试页，并在文稿中采用新候选。"} />}
            {trial && trialPage && !trialApproved && (
                <Button
                    onClick={() => {
                        editor.setActiveId(trialPage.id);
                        onClose();
                    }}
                >
                    返回试页
                </Button>
            )}
            {!trial && !resume && (
                <>
                    {pageIds.length === 1 && (
                        <label className="ppt-field">
                            替换本页标题（可选）
                            <Input value={newTitle} maxLength={80} placeholder={server.pages.find((page) => page.id === pageIds[0])?.title} onChange={(event) => setNewTitle(event.target.value)} />
                        </label>
                    )}
                    <label className="ppt-field">
                        本轮画面修改要求
                        <Input.TextArea value={feedback} maxLength={2000} onChange={(event) => setFeedback(event.target.value)} />
                    </label>
                </>
            )}
            {!trial && !resume && (
                <Button disabled={editor.blocked || (!feedback.trim() && !newTitle.trim())} onClick={preview}>
                    预览新提示词
                </Button>
            )}
            {targets.map((target, index) => {
                const page = server.pages.find((item) => item.id === target.pageId);
                return (
                    <details key={target.pageId} open={index === 0 ? true : undefined} className="ppt-field">
                        <summary>
                            {page?.title || "页面已移除"}
                            {index === 0 && " · 试页"}
                        </summary>
                        {target.title &&
                            (trial ? (
                                <p>新标题：{target.title}</p>
                            ) : (
                                <p>
                                    标题：{page?.title} → {target.title}
                                </p>
                            ))}
                        {page && (index !== 0 || !trial) && <p className="ppt-muted">原提示词：{page.description || "未填写"}</p>}
                        <label className="ppt-field">
                            新提示词
                            <Input.TextArea
                                rows={5}
                                maxLength={12000}
                                value={target.description}
                                readOnly={batchSaved || Boolean(trial && index === 0)}
                                onChange={(event) => {
                                    const description = event.target.value;
                                    setTargets((items) => items.map((item) => (item.pageId === target.pageId ? { ...item, description } : item)));
                                }}
                            />
                        </label>
                    </details>
                );
            })}
        </AppModal>
    );
}
