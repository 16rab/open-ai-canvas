import { useEffect, useRef, useState } from "react";
import { Alert } from "antd";
import { CanvasNodeRegionEditDialog, type CanvasImageRegionEditPayload } from "@/components/canvas/canvas-node-region-edit-dialog";
import { AppModal } from "@/components/ui/product/app-modal";
import { formatCredits } from "@/constant/credits";
import { buildRegionEditPrompt } from "@/lib/canvas/image-region-edit";
import { assertCurrentUserSession, captureUserSession } from "@/lib/user-scope";
import { parseBackendGenerationResult, prepareBackendGenerationTask } from "@/services/api/generation-task";
import { assertKnownImagePPTQuote, imagePPTApi, imagePPTError, type ImagePPTProject, type ImagePPTVersion } from "@/services/api/image-ppt";
import { resolveResourceUrl, resourceIdFromStorageKey, resourceStorageKey } from "@/services/api/resources";
import { waitForGenerationTask } from "@/services/api/task-center";
import { imagePPTImageConfig, submitImagePPTQuote, type FrozenImagePPTRequest } from "@/services/image-ppt-generation";
import type { AiConfig } from "@/stores/use-config-store";

export function RegionRefineDialog({ project, base, config, resolution, onClose, onSaved }: { project: ImagePPTProject; base: ImagePPTVersion; config: AiConfig; resolution: string; onClose: () => void; onSaved: (versionId: string) => void }) {
    const [pending, setPending] = useState<{ request: FrozenImagePPTRequest; regions: CanvasImageRegionEditPayload["regions"] }>();
    const [phase, setPhase] = useState("");
    const [error, setError] = useState("");
    const lock = useRef(false);
    const taskId = useRef("");
    const generated = useRef("");
    const abort = useRef<AbortController | null>(null);
    useEffect(() => () => abort.current?.abort(), []);
    const run = async (action: (signal: AbortSignal) => Promise<void>) => {
        if (lock.current) return;
        lock.current = true;
        const controller = new AbortController();
        abort.current = controller;
        const session = captureUserSession();
        const signal = AbortSignal.any([controller.signal, session.signal]);
        setError("");
        try {
            await action(signal);
            assertCurrentUserSession(session);
        } catch (cause) {
            if (!signal.aborted) setError(imagePPTError(cause));
        } finally {
            lock.current = false;
            if (!signal.aborted) setPhase("");
        }
    };
    const quote = (payload: CanvasImageRegionEditPayload) =>
        void run(async (signal) => {
            setPhase("正在获取报价");
            if (!payload.regions.length || payload.regions.length > 16 || payload.size.width !== base.width || payload.size.height !== base.height) throw new Error("图片尺寸或选区已变化，请重新打开精修。");
            if (payload.regions.some((a, index) => payload.regions.slice(index + 1).some((b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height))) {
                throw new Error("选区不能重叠，请调整后再报价。");
            }
            const selected = payload.generationConfig?.model || config.imageModel || config.model;
            const imageConfig = imagePPTImageConfig({ ...config, quality: payload.generationConfig?.quality || config.quality }, selected, resolution, project.aspectRatio);
            const prompt = buildRegionEditPrompt({ ...payload, annotatedReference: false, mask: false }) + "\n输出与原图相同画幅的完整幻灯片，不裁切、不缩放或移动原有版面。";
            const task = await prepareBackendGenerationTask({ mode: "image", config: imageConfig, prompt, signal });
            task.input = { ...task.input, imagePPTRegionBaseVersionId: base.id };
            const quote = await imagePPTApi.quote(project.id, { expectedRevision: project.revision, pageId: base.pageId, purpose: "region_image", task });
            if (signal.aborted) return;
            assertKnownImagePPTQuote(quote);
            if (quote.projectId !== project.id || quote.pageId !== base.pageId || quote.revision !== project.revision || quote.purpose !== "region_image" || quote.options.aspectRatio !== project.aspectRatio) throw new Error("精修报价与当前页面不匹配。");
            setPending({ request: { quote, task, idempotencyKey: crypto.randomUUID(), pageTitle: "框选精修" }, regions: payload.regions });
        });
    const submit = () =>
        pending &&
        void run(async (signal) => {
            setPhase("正在生成精修图");
            if (!taskId.current) taskId.current = (await submitImagePPTQuote(project.id, pending.request)).taskId;
            if (!generated.current) {
                const task = await waitForGenerationTask(taskId.current, { signal });
                if (task.status !== "succeeded") throw new Error(task.error || "精修任务未成功，可返回后重新报价。");
                const images = parseBackendGenerationResult(task).images as Array<{ resourceId?: string; storageKey?: string }> | undefined;
                const resource = images?.length === 1 ? images[0].resourceId || resourceIdFromStorageKey(images[0].storageKey) : undefined;
                if (!resource) throw new Error("生成结果没有返回可用的图片资源。");
                generated.current = resource;
            }
            signal.throwIfAborted();
            setPhase("正在保存精修候选");
            const regions = pending.regions.map(({ x, y, width, height }) => ({ x, y, width, height }));
            const result = await imagePPTApi.regionCandidate(project.id, base.pageId, { expectedRevision: project.revision, baseVersionId: base.id, editedResourceId: generated.current, regions }, signal);
            const previous = new Set(project.pages.find((page) => page.id === base.pageId)?.versions.map(({ id }) => id));
            const candidate = result.pages.find((page) => page.id === base.pageId)?.versions.find(({ id }) => !previous.has(id));
            if (!signal.aborted) onSaved(candidate?.id || "");
        });
    const storageKey = resourceStorageKey(base.resourceId);
    return (
        <>
            <CanvasNodeRegionEditDialog
                open
                image={{ url: resolveResourceUrl(storageKey), storageKey }}
                config={config}
                maxRegions={16}
                confirmLabel="查看报价"
                onClose={() => !pending && !phase && !error && onClose()}
                onConfirm={(payload) => {
                    if (!pending && !phase && !error) quote(payload);
                }}
            />
            {(pending || phase || error) && (
                <AppModal
                    open
                    title="框选精修"
                    onCancel={() => !phase && onClose()}
                    closable={!phase}
                    maskClosable={false}
                    keyboard={!phase}
                    okText={pending ? (error ? "重试当前步骤" : "确认生成") : "返回"}
                    okButtonProps={{ disabled: Boolean(phase) }}
                    confirmLoading={Boolean(phase)}
                    onOk={() => (pending ? submit() : setError(""))}
                >
                    {phase && <p role="status">{phase}…</p>}
                    {pending && (
                        <p>
                            生成 1 张图片，最高 {formatCredits(pending.request.quote.maxChargeMicrocredits)} 积分。结果只回贴到 {pending.regions.length} 处选区，保存为候选图。
                        </p>
                    )}
                    {error && <Alert showIcon type="error" message={error} />}
                </AppModal>
            )}
        </>
    );
}
