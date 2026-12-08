import { useCallback, useEffect, useRef, useState } from "react";
import { assertCurrentUserSession, captureUserSession } from "@/lib/user-scope";
import { localForageStorageForScope } from "@/lib/localforage-storage";
import { ApiError } from "@/services/api/request";
import {
    imagePPTApi,
    imagePPTDocument,
    imagePPTDocumentEqual,
    imagePPTIndependentDraft,
    imagePPTGenerationHasCandidate,
    imagePPTPending,
    imagePPTError,
    type ImagePPTProject,
    type ImagePPTDocument,
    type ImagePPTPurpose,
    type ImagePPTGeneration,
    type ImagePPTAssetCatalog,
    type ImagePPTAssetInput,
    type ImagePPTAssetNeed,
    type ImagePPTAssetCategory,
    type ImagePPTAssetApplyInput,
    type ImagePPTAssetImpact,
} from "@/services/api/image-ppt";
import { prepareImagePPTQuote, submitImagePPTQuote, type FrozenImagePPTRequest } from "@/services/image-ppt-generation";
import { loadImagePPTSkill } from "@/services/image-ppt-skill";
import { persistImagePPTSource, readImagePPTSourceDocument } from "@/services/image-ppt-project-documents";
import { assertImagePPTAssetImpact, bindImagePPTAssetNeed, imagePPTElementPromptTarget, imagePPTReferenceIds } from "@/services/image-ppt-assets";
import { exportImagePPT, readImagePPTResource, type ImagePPTExportFormat } from "@/services/image-ppt-export";
import type { AiConfig } from "@/stores/use-config-store";
import {
    assertImagePPTExportIdentity,
    changeImagePPTPages,
    imagePPTPreflightKey,
    withImagePPTClientResourceIssues,
    completeImagePPTResourceRetry,
    imagePPTAdoptedResource,
    imagePPTResourceKey,
    type ImagePPTResourceRetry,
    type ImagePPTResourceFailure,
    type ImagePPTPageAction,
} from "@/services/image-ppt-editor";
import type { ImagePPTExportPreflight } from "@/services/api/image-ppt";

export type ImagePPTProposal = { generation: ImagePPTGeneration; value: string; baseline: string; revision: number };
type RecoverableDraft = { revision: number; document: ImagePPTDocument };

export function useImagePPTEditor(id: string) {
    const [server, setServer] = useState<ImagePPTProject | null>(null);
    const [draft, setDraft] = useState<ImagePPTDocument | null>(null);
    const [remote, setRemote] = useState<ImagePPTProject | null>(null);
    const [activeId, setActiveId] = useState("");
    const [revisionConflict, setRevisionConflict] = useState(false);
    const conflictRef = useRef(false);
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState("");
    const [recovery, setRecovery] = useState<RecoverableDraft | null>(null);
    const [cached, setCached] = useState(false);
    const [loading, setLoading] = useState(true);
    const [assets, setAssets] = useState<ImagePPTAssetCatalog | null>(null);
    const assetsRef = useRef(assets);
    assetsRef.current = assets;
    const assetSequence = useRef(0);
    const [assetsLoading, setAssetsLoading] = useState(false);
    const [assetError, setAssetError] = useState("");
    const [catalogConflict, setCatalogConflict] = useState(false);
    const [frozen, setFrozen] = useState<FrozenImagePPTRequest[]>([]);
    const [proposal, setProposal] = useState<ImagePPTProposal | null>(null);
    const [exportProgress, setExportProgress] = useState("");
    const [resourceFailures, setResourceFailures] = useState<ImagePPTResourceFailure[]>([]);
    const resourceFailuresRef = useRef(resourceFailures);
    const resourceRetryRef = useRef<ImagePPTResourceRetry | null>(null);
    const [resourceRetrying, setResourceRetrying] = useState("");
    const [resourceReadKeys, setResourceReadKeys] = useState<Record<string, string>>({});
    const resourceReadURLs = useRef<Record<string, string>>({});
    const resourceReadURL = (pageId: string) => {
        const identity = server && imagePPTAdoptedResource(server, pageId);
        return identity ? resourceReadURLs.current[imagePPTResourceKey(identity)] || "" : "";
    };
    const resourceReadKey = (pageId: string) => {
        const identity = server && imagePPTAdoptedResource(server, pageId);
        return identity ? resourceReadKeys[imagePPTResourceKey(identity)] || "" : "";
    };
    const markUnreadable = (pageId: string, versionId: string, resourceId: string, revision: number) => {
        if (!mounted.current) return;
        const failure = { projectId: id, revision, pageId, versionId, resourceId };
        const project = serverRef.current;
        const page = project?.pages.find((item) => item.id === pageId);
        if (!project || project.id !== id || project.revision !== revision || page?.adoptedVersionId !== versionId || !page.versions.some((version) => version.id === versionId && version.resourceId === resourceId)) return;
        if (resourceRetryRef.current && imagePPTResourceKey(resourceRetryRef.current) === imagePPTResourceKey(failure)) resourceRetryRef.current = null;
        const current = resourceFailuresRef.current;
        if (!current.some((item) => JSON.stringify(item) === JSON.stringify(failure))) {
            resourceFailuresRef.current = [...current, failure];
            setResourceFailures(resourceFailuresRef.current);
            setPreflight(null);
        }
    };
    const mounted = useRef(true);
    const serverRef = useRef(server);
    serverRef.current = server;
    const draftRef = useRef(draft);
    draftRef.current = draft;
    const lock = useRef(false);
    const localWrite = useRef(Promise.resolve());
    const lastLocalValue = useRef("");
    const attemptedAutosave = useRef<ImagePPTDocument | null>(null);
    const draftCacheKey = `image-ppt-draft:${id}`;
    const cancelled = useRef(false);
    const dirty = Boolean(server && draft && !imagePPTDocumentEqual(server, draft));
    const conflict = revisionConflict || Boolean(remote);
    const preparationBlocked = conflict || Boolean(busy) || Boolean(recovery);
    const blocked = dirty || preparationBlocked;

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            cancelled.current = true;
            Object.values(resourceReadURLs.current).forEach((url) => URL.revokeObjectURL(url));
            resourceReadURLs.current = {};
        };
    }, []);
    useEffect(() => {
        for (const [key, url] of Object.entries(resourceReadURLs.current)) {
            const [projectId, revision] = JSON.parse(key) as [string, number];
            if (projectId !== server?.id || revision !== server?.revision) {
                URL.revokeObjectURL(url);
                delete resourceReadURLs.current[key];
            }
        }
    }, [server?.id, server?.revision]);
    const accept = useCallback((project: ImagePPTProject, replaceDraft = true) => {
        if (!mounted.current) return;
        setServer(project);
        serverRef.current = project;
        if (replaceDraft) {
            const next = imagePPTDocument(project);
            setDraft(next);
            draftRef.current = next;
        }
        if (replaceDraft) {
            setActiveId((current) => (project.pages.some((page) => page.id === current) ? current : project.pages[0]?.id || ""));
            setSelectedIds((current) => current.filter((pageId) => project.pages.some((page) => page.id === pageId)));
        }
    }, []);
    const fail = useCallback((cause: unknown) => {
        if (!mounted.current || (cause instanceof DOMException && cause.name === "AbortError")) return;
        setError(imagePPTError(cause));
    }, []);
    const refreshAssets = useCallback(async () => {
        const sequence = ++assetSequence.current;
        const session = captureUserSession();
        setAssetsLoading(true);
        setAssetError("");
        try {
            const result = await imagePPTApi.assets(id, session.signal);
            assertCurrentUserSession(session);
            if (result.projectId !== id || !result.catalogRevision) throw new Error("素材目录未返回有效的项目标识或目录版本。");
            if (mounted.current && sequence === assetSequence.current) {
                assetsRef.current = result;
                setAssets(result);
            }
        } catch (cause) {
            if (mounted.current && !session.signal.aborted && sequence === assetSequence.current) setAssetError(imagePPTError(cause));
        } finally {
            if (mounted.current && sequence === assetSequence.current) setAssetsLoading(false);
        }
    }, [id]);
    useEffect(() => {
        if (server?.id) void refreshAssets();
    }, [server?.id, server?.revision, refreshAssets]);
    const refresh = useCallback(
        async (silent = false) => {
            const session = captureUserSession();
            const cache = !serverRef.current
                ? Promise.resolve(localForageStorageForScope(session.scope).getItem(draftCacheKey))
                      .then((raw): RecoverableDraft | null => {
                          const copy = raw ? (JSON.parse(raw) as RecoverableDraft) : null;
                          return copy && Number.isInteger(copy.revision) && copy.revision > 0 && Array.isArray(copy.document?.pages) ? copy : null;
                      })
                      .catch(() => null)
                : Promise.resolve(null);
            try {
                const [project, copy] = await Promise.all([imagePPTApi.get(id, session.signal), cache]);
                assertCurrentUserSession(session);
                if (!mounted.current) return;
                const old = serverRef.current,
                    local = draftRef.current;
                if (old && project.revision < old.revision) return;
                if (!old) setRecovery(copy && !imagePPTDocumentEqual(project, copy.document) ? copy : null);
                const modified = Boolean(old && local && !imagePPTDocumentEqual(old, local));
                if (conflictRef.current || (old && project.revision !== old.revision && modified)) {
                    conflictRef.current = true;
                    setRevisionConflict(true);
                    setRemote(project);
                    return;
                }
                accept(project, !modified);
                if (!silent) setError("");
            } catch (cause) {
                const copy = await cache;
                if (copy && mounted.current && !session.signal.aborted && !serverRef.current) setRecovery(copy);
                if (!silent) fail(cause);
            } finally {
                if (mounted.current) setLoading(false);
            }
        },
        [id, draftCacheKey, accept, fail],
    );
    useEffect(() => {
        void refresh();
    }, [refresh]);
    const hasPending = server?.generations?.some(imagePPTPending);
    useEffect(() => {
        if (!hasPending) return;
        const timer = window.setInterval(() => {
            if (!lock.current) void refresh(true);
        }, 3500);
        return () => window.clearInterval(timer);
    }, [hasPending, refresh]);
    useEffect(() => {
        if (!dirty) return;
        const guard = (event: BeforeUnloadEvent) => {
            event.preventDefault();
            event.returnValue = "";
        };
        window.addEventListener("beforeunload", guard);
        return () => window.removeEventListener("beforeunload", guard);
    }, [dirty]);

    const update = (change: (value: ImagePPTDocument) => ImagePPTDocument) => {
        if (lock.current) return;
        setCached(false);
        setDraft((current) => {
            if (!current) return current;
            const next = change(current);
            draftRef.current = next;
            return next;
        });
        setFrozen([]);
    };
    const requireSaved = () => {
        const project = serverRef.current,
            local = draftRef.current;
        if (!project || !local || conflictRef.current || remote || recovery || !imagePPTDocumentEqual(project, local)) throw new Error("请先保存草稿并解决版本冲突，再执行此操作。");
        return project;
    };
    const operation = async (label: string, action: () => Promise<void>) => {
        if (lock.current) return;
        lock.current = true;
        setBusy(label);
        setError("");
        const session = captureUserSession();
        try {
            await action();
            assertCurrentUserSession(session);
        } catch (cause) {
            fail(cause);
            if (cause instanceof ApiError && cause.reason === "image_ppt_asset_catalog_conflict") {
                if (mounted.current) setCatalogConflict(true);
                await refreshAssets();
            }
            if (cause instanceof ApiError && cause.reason === "image_ppt_revision_conflict") {
                conflictRef.current = true;
                if (mounted.current) setRevisionConflict(true);
                if (mounted.current) setFrozen([]);
                try {
                    const latest = await imagePPTApi.get(id, session.signal);
                    assertCurrentUserSession(session);
                    if (mounted.current) {
                        setRemote(latest);
                        setFrozen([]);
                    }
                } catch (readError) {
                    fail(readError);
                }
            }
        } finally {
            lock.current = false;
            if (mounted.current) {
                setBusy("");
                setExportProgress("");
            }
        }
    };
    const requireCatalog = () => {
        const catalog = assetsRef.current;
        if (!catalog || catalogConflict || assetsLoading || assetError) throw new Error("请先加载并核对最新素材目录，再提交素材变更。");
        return catalog;
    };
    const importSourceDocument = (file: File) =>
        operation("导入项目资料", async () => {
            const session = captureUserSession();
            const current = draftRef.current;
            if (!current || conflictRef.current) throw new Error("请先解决项目版本冲突。");
            const revision = serverRef.current?.revision;
            const sources = current.sourceDocuments ?? [];
            const parsed = await readImagePPTSourceDocument(file, sources, session.signal);
            if (!mounted.current) return;
            const source = await persistImagePPTSource(parsed, session);
            if (!mounted.current) return;
            const latest = draftRef.current;
            if (!latest || conflictRef.current || serverRef.current?.revision !== revision) throw new Error("项目已更新，请核对后重新导入资料。");
            const next = { ...latest, sourceDocuments: [...sources, source] };
            draftRef.current = next;
            setDraft(next);
            setFrozen([]);
        });
    const writeAssets = async (label: string, action: (catalog: ImagePPTAssetCatalog) => Promise<ImagePPTAssetCatalog>): Promise<ImagePPTAssetCatalog | null> => {
        let completed: ImagePPTAssetCatalog | null = null;
        await operation(label, async () => {
            const catalog = requireCatalog();
            const session = captureUserSession();
            const sequence = ++assetSequence.current;
            const result = await action(catalog);
            assertCurrentUserSession(session);
            if (result.projectId !== id || !result.catalogRevision) throw new Error("素材变更返回的目录标识不匹配，请刷新核对。");
            if (mounted.current && sequence === assetSequence.current) {
                assetsRef.current = result;
                setAssets(result);
                setAssetsLoading(false);
                completed = result;
            }
            // Catalog-only metadata/version changes never accept a project or clear a frozen quote.
        });
        return completed;
    };
    const createAsset = async (input: Omit<ImagePPTAssetInput, "expectedCatalogRevision">, pageIds: string[] = [], need?: ImagePPTAssetNeed, elementDraftId?: string) => {
        if ((draftRef.current?.projectAssets?.length ?? 0) >= 256) throw new Error("项目素材不能超过 256 项。");
        const previous = new Set(assetsRef.current?.assets.map((asset) => asset.id));
        const completed = await writeAssets("新增素材", (catalog) => imagePPTApi.createAsset(id, { ...input, expectedCatalogRevision: catalog.catalogRevision }));
        if (!completed) return false;
        const created = assetsRef.current?.assets.find((asset) => !previous.has(asset.id) && asset.versions.some((version) => version.resourceId === input.resourceId));
        if (!created) {
            setError("素材已创建，但暂无法确认项目关联，请从账号素材中导入。");
            return false;
        }
        const ref = { assetId: created.id, versionId: created.latestVersionId };
        const current = draftRef.current;
        if (!current) return false;
        const next = {
            ...current,
            projectAssets: [...(current.projectAssets || []), ref],
            elementDrafts: elementDraftId ? current.elementDrafts?.filter(({ id }) => id !== elementDraftId) : current.elementDrafts,
        };
        const pages = current.pages.map((page) => (pageIds.includes(page.id) ? bindImagePPTAssetNeed(page, ref, need) : page));
        try {
            if (pageIds.some((pageId) => !current.pages.some((page) => page.id === pageId))) throw new Error("目标页已删除，请重新选择页面。");
            for (const page of pages) imagePPTReferenceIds(next, page, assetsRef.current!);
            update(() => ({ ...next, pages }));
        } catch (cause) {
            update(() => next);
            setError("素材已加入项目，但未绑定：" + imagePPTError(cause));
        }
        return created;
    };
    const updateAsset = (assetId: string, input: { title?: string; category?: ImagePPTAssetCategory; note?: string; prompt?: string }) =>
        writeAssets("保存素材信息", (catalog) => imagePPTApi.updateAsset(id, assetId, { ...input, expectedCatalogRevision: catalog.catalogRevision }));
    const addAssetVersion = (assetId: string, resourceId: string) => writeAssets("新增素材版本", (catalog) => imagePPTApi.addAssetVersion(id, assetId, { expectedCatalogRevision: catalog.catalogRevision, resourceId }));
    const previewAsset = async (assetId: string, input: ImagePPTAssetApplyInput) => {
        let result: ImagePPTAssetImpact | null = null;
        await operation("预览素材影响", async () => {
            const project = requireSaved();
            requireCatalog();
            const session = captureUserSession();
            const impact = await imagePPTApi.assetImpact(id, assetId, input);
            assertCurrentUserSession(session);
            const latest = requireSaved();
            if (latest.revision !== project.revision) throw new Error("页面已变化，请重新预览素材影响。");
            assertImagePPTAssetImpact(latest, assetId, input, impact);
            if (mounted.current) result = impact;
        });
        return result;
    };
    const applyAsset = async (assetId: string, input: ImagePPTAssetApplyInput, preview: ImagePPTAssetImpact) => {
        let completed = false;
        await operation("应用固定素材版本", async () => {
            const project = requireSaved();
            requireCatalog();
            assertImagePPTAssetImpact(project, assetId, input, preview);
            if (!preview.changedPageIds.length) throw new Error("没有实际变更页；未提交素材更新。");
            const session = captureUserSession();
            const result = await imagePPTApi.applyAsset(id, assetId, input);
            assertCurrentUserSession(session);
            assertImagePPTAssetImpact(project, assetId, input, result.impact);
            if (result.project.id !== id || result.project.revision !== project.revision + 1) throw new Error("素材应用结果的项目版本不匹配，请刷新核对。");
            accept(result.project);
            setFrozen([]);
            setPreflight(null);
            completed = true;
        });
        return completed;
    };
    const saveCurrentDraft = async () => {
        const project = serverRef.current;
        const document = draftRef.current;
        if (!project || !document || conflictRef.current || remote || recovery) throw new Error("请先处理待恢复草稿或版本冲突。");
        if (imagePPTDocumentEqual(project, document)) return project;
        const session = captureUserSession();
        const result = await imagePPTApi.save(id, project.revision, imagePPTDocument(document));
        assertCurrentUserSession(session);
        accept(result);
        setFrozen([]);
        return result;
    };
    const save = () =>
        operation("保存草稿", async () => {
            await saveCurrentDraft();
        });
    const saveRef = useRef(save);
    saveRef.current = save;
    useEffect(() => {
        if (!server || !draft || recovery) return;
        const session = captureUserSession();
        const storage = localForageStorageForScope(session.scope);
        if (dirty) {
            const value = JSON.stringify({ revision: server.revision, document: imagePPTDocument(draft) });
            lastLocalValue.current = value;
            localWrite.current = localWrite.current
                .catch(() => {})
                .then(async () => {
                    assertCurrentUserSession(session);
                    await storage.setItem(draftCacheKey, value);
                    const written = (await storage.getItem(draftCacheKey)) === value;
                    if (mounted.current && !session.signal.aborted && draftRef.current === draft) setCached(written);
                })
                .catch(() => {
                    if (mounted.current && !session.signal.aborted && draftRef.current === draft) setCached(false);
                });
        } else if (lastLocalValue.current) {
            const savedValue = lastLocalValue.current;
            lastLocalValue.current = "";
            setCached(false);
            localWrite.current = localWrite.current
                .catch(() => {})
                .then(async () => {
                    assertCurrentUserSession(session);
                    if ((await storage.getItem(draftCacheKey)) === savedValue) await storage.removeItem(draftCacheKey);
                })
                .catch(() => {});
        }
    }, [dirty, draft, server?.revision, draftCacheKey, recovery]);
    useEffect(() => {
        if (!draft || !dirty || !draft.title.trim() || frozen.length || proposal || recovery || conflict || busy || attemptedAutosave.current === draft) return;
        const timer = window.setTimeout(() => {
            attemptedAutosave.current = draft;
            void saveRef.current();
        }, 1200);
        return () => window.clearTimeout(timer);
    }, [busy, conflict, dirty, draft, frozen.length, proposal, recovery]);
    const restoreLocalDraft = (action: "restore" | "copy" | "discard", onCreated: (id: string) => void) =>
        operation("处理本机草稿", async () => {
            if (!recovery || !serverRef.current) return;
            const session = captureUserSession();
            if (action === "restore") {
                if (serverRef.current.revision !== recovery.revision) throw new Error("服务器已有新版，请将本机草稿另存副本。");
                draftRef.current = recovery.document;
                setDraft(recovery.document);
                setActiveId((current) => (recovery.document.pages.some((page) => page.id === current) ? current : (recovery.document.pages[0]?.id ?? "")));
                setSelectedIds((selected) => selected.filter((id) => recovery.document.pages.some((page) => page.id === id)));
                setRecovery(null);
                return;
            }
            const copy = action === "copy" ? await imagePPTApi.create(imagePPTIndependentDraft(recovery.document)) : undefined;
            assertCurrentUserSession(session);
            await localForageStorageForScope(session.scope).removeItem(draftCacheKey);
            assertCurrentUserSession(session);
            setRecovery(null);
            if (copy) onCreated(copy.id);
        });
    const saveVisualRevision = async (changes: readonly { pageId: string; inputHash: string; description: string; title?: string }[]) => {
        let saved: ImagePPTProject | undefined;
        await operation("保存精修提示词", async () => {
            const project = requireSaved();
            const patch = new Map(changes.map((change) => [change.pageId, change]));
            if (
                !patch.size ||
                patch.size !== changes.length ||
                changes.some(
                    (change) =>
                        (!change.description.trim() && !change.title?.trim()) ||
                        change.description.length > 12000 ||
                        (change.title !== undefined && (!change.title.trim() || new TextEncoder().encode(change.title.trim()).length > 240)) ||
                        !project.pages.some((page) => page.id === change.pageId && page.inputHash === change.inputHash) ||
                        project.generations.some((job) => job.pageId === change.pageId && imagePPTPending(job)),
                )
            ) {
                throw new Error("页面输入已更新或有任务正在运行，请重新预览。");
            }
            const document = imagePPTDocument(project);
            document.pages = document.pages.map((page) => {
                const change = patch.get(page.id);
                return change ? { ...page, description: change.description, title: change.title?.trim() ?? page.title } : page;
            });
            const session = captureUserSession();
            const result = await imagePPTApi.save(id, project.revision, document);
            assertCurrentUserSession(session);
            accept(result);
            setFrozen([]);
            saved = result;
        });
        return saved;
    };
    const quote = (purpose: ImagePPTPurpose, pageIds: string[], config: AiConfig, model: string, resolution: string, skillRef?: Parameters<typeof loadImagePPTSkill>[0], instruction?: string) =>
        operation("获取冻结报价", async () => {
            const project = await saveCurrentDraft();
            const session = captureUserSession();
            const requests: FrozenImagePPTRequest[] = [];
            const isElement = purpose === "element_prompt" || purpose === "element_image";
            const ids: Array<string | undefined> = purpose === "outline" || purpose === "assets" || (isElement && !pageIds.length) ? [undefined] : pageIds;
            if (!ids.length) throw new Error("请选择至少一页。");
            if (
                purpose === "image" &&
                project.generations.some((job) => job.purpose === "image" && ids.includes(job.pageId) && (imagePPTPending(job) || (job.status === "unknown" && project.pages.some((page) => page.id === job.pageId && page.inputHash === job.inputHash))))
            )
                throw new Error("所选页面存在进行中或结果待确认的任务，请在任务列表核对后再生成。");
            if (isElement && project.generations.some((job) => job.purpose === purpose && job.elementKey === instruction && ids.includes(job.pageId || undefined) && imagePPTPending(job))) {
                throw new Error("此参考元素已有进行中的任务。");
            }
            const skill = skillRef ? await loadImagePPTSkill(skillRef) : undefined;
            assertCurrentUserSession(session);
            for (const pageId of ids) {
                requests.push(await prepareImagePPTQuote(project, purpose, config, model, resolution, pageId, skill, instruction));
                assertCurrentUserSession(session);
                if (!mounted.current) return;
            }
            if (serverRef.current?.revision !== project.revision || !imagePPTDocumentEqual(project, draftRef.current!)) throw new Error("项目已变化，请重新获取报价。");
            setFrozen(requests);
        });
    const runQuotes = () =>
        operation("串行提交生成", async () => {
            const project = requireSaved();
            const session = captureUserSession();
            cancelled.current = false;
            for (const request of frozen) {
                if (cancelled.current || !mounted.current) break;
                if (request.quote.revision !== project.revision) throw new Error("报价对应的项目版本已变化。");
                const generation = await submitImagePPTQuote(id, request);
                assertCurrentUserSession(session);
                if (!mounted.current) return;
                setServer((current) => (current ? { ...current, generations: [generation, ...(current.generations || []).filter((item) => item.id !== generation.id)] } : current));
                if (request.quote.purpose === "image") {
                    // Wait on the persisted project task state before submitting the next paid page.
                    let finished = !imagePPTPending(generation);
                    if (finished && generation.status !== "succeeded") throw new Error(`${request.pageTitle}：${generation.error || generation.status}。后续页面未提交。`);
                    while (!finished && !cancelled.current && mounted.current) {
                        await new Promise<void>((resolve) => {
                            const finish = () => {
                                window.clearTimeout(timer);
                                session.signal.removeEventListener("abort", finish);
                                resolve();
                            };
                            const timer = window.setTimeout(finish, 2500);
                            session.signal.addEventListener("abort", finish, { once: true });
                            if (session.signal.aborted) finish();
                        });
                        assertCurrentUserSession(session);
                        if (cancelled.current || !mounted.current) break;
                        const latest = await imagePPTApi.get(id, session.signal);
                        assertCurrentUserSession(session);
                        if (cancelled.current || !mounted.current) break;
                        if (latest.revision !== project.revision) {
                            conflictRef.current = true;
                            setRevisionConflict(true);
                            setRemote(latest);
                            throw new Error("生成期间项目已变化，已停止后续提交。当前任务结果将保留为候选。");
                        }
                        accept(latest, false);
                        const state = latest.generations.find((item) => item.id === generation.id);
                        if (!state) throw new Error("暂时无法确认任务状态，已停止后续提交；请刷新后核对，勿重复付费。");
                        finished = !imagePPTPending(state);
                        if (finished && state.status !== "succeeded") throw new Error(`${request.pageTitle}：${state.error || state.status}。后续页面未提交。`);
                    }
                    if (cancelled.current || !mounted.current) break;
                    const persisted = await imagePPTApi.get(id, session.signal);
                    assertCurrentUserSession(session);
                    if (cancelled.current || !mounted.current) break;
                    if (persisted.revision !== project.revision) {
                        conflictRef.current = true;
                        setRevisionConflict(true);
                        setRemote(persisted);
                        throw new Error("生成期间项目已变化，已停止后续提交。当前结果保留为候选。");
                    }
                    accept(persisted, false);
                    const persistedTask = persisted.generations.find((item) => item.id === generation.id);
                    if (!persistedTask || !imagePPTGenerationHasCandidate(persisted, persistedTask)) throw new Error("任务尚未产生有效候选图片，已停止后续页面提交。请刷新核对，勿重复付费。");
                }
            }
            if (mounted.current) setFrozen([]);
            if (mounted.current) await refresh(true);
        });
    const adopt = (pageId: string, versionId: string) =>
        operation("采用候选图片", async () => {
            const project = requireSaved();
            const session = captureUserSession();
            const result = await imagePPTApi.adopt(id, pageId, project.revision, versionId);
            assertCurrentUserSession(session);
            accept(result);
            setFrozen([]);
        });
    const adoptCandidates = (selections: Array<{ pageId: string; versionId: string }>) =>
        operation("采用所选候选", async () => {
            const project = requireSaved();
            const session = captureUserSession();
            const result = await imagePPTApi.adoptCandidates(id, project.revision, selections);
            assertCurrentUserSession(session);
            accept(result);
            setFrozen([]);
            setPreflight(null);
        });
    const changePages = (action: ImagePPTPageAction) => {
        if (lock.current || !draftRef.current) return;
        try {
            const next = changeImagePPTPages({ document: draftRef.current, activeId, selectedIds }, action);
            update(() => next.document);
            setActiveId(next.activeId);
            setSelectedIds(next.selectedIds);
            setError("");
            return next.activeId;
        } catch (cause) {
            fail(cause);
        }
    };
    const [preflight, setPreflight] = useState<ImagePPTExportPreflight | null>(null);
    const retryAdoptedImage = async (pageId: string) => {
        let completed = false;
        await operation("重新读取图片", async () => {
            const project = serverRef.current;
            const identity = project && imagePPTAdoptedResource(project, pageId);
            if (!identity) throw new Error("当前页面没有可重新读取的已采用图片。");
            const session = captureUserSession();
            // Preserve the known failure throughout the read; new failures invalidate this attempt.
            markUnreadable(pageId, identity.versionId, identity.resourceId, identity.revision);
            const attempt = { ...identity, attemptId: crypto.randomUUID() };
            resourceRetryRef.current = attempt;
            if (mounted.current) setResourceRetrying(pageId);
            try {
                const image = await readImagePPTResource(identity.resourceId);
                assertCurrentUserSession(session);
                const current = serverRef.current;
                if (!mounted.current || !current) return;
                const before = resourceFailuresRef.current;
                const after = completeImagePPTResourceRetry(current, before, resourceRetryRef.current, attempt, true);
                if (after === before) throw new Error("采用图片或读取状态已变化，请按当前页面重新读取。");
                const readKey = imagePPTResourceKey(attempt);
                const previousURL = resourceReadURLs.current[readKey];
                resourceReadURLs.current[readKey] = URL.createObjectURL(image.blob);
                if (previousURL) URL.revokeObjectURL(previousURL);
                resourceFailuresRef.current = after;
                setResourceFailures(after);
                setResourceReadKeys((keys) => ({ ...keys, [imagePPTResourceKey(attempt)]: attempt.attemptId }));
                setPreflight(null);
                completed = true;
            } catch (cause) {
                assertCurrentUserSession(session);
                markUnreadable(pageId, identity.versionId, identity.resourceId, identity.revision);
                throw cause;
            } finally {
                if (resourceRetryRef.current?.attemptId === attempt.attemptId) resourceRetryRef.current = null;
                if (mounted.current) setResourceRetrying("");
            }
        });
        return completed;
    };
    const checkExport = (pageIds: string[], allowStale: boolean) =>
        operation("导出预检", async () => {
            setPreflight(null);
            const project = await saveCurrentDraft();
            if (!pageIds.length) throw new Error("请选择至少一页，空范围不会作为整稿提交。");
            const session = captureUserSession();
            const report = await imagePPTApi.exportPreflight(id, { expectedRevision: project.revision, pageIds, allowStale });
            assertCurrentUserSession(session);
            if (imagePPTPreflightKey(report.projectId, report.revision, report.pageIds, report.allowStale) !== imagePPTPreflightKey(project.id, project.revision, pageIds, allowStale)) throw new Error("预检范围与当前文稿不一致，请重新检查。");
            if (mounted.current) setPreflight(withImagePPTClientResourceIssues(report, project, resourceFailuresRef.current));
        });
    const exportDeck = async (pageIds: string[], allowStale: boolean, report: ImagePPTExportPreflight, format: ImagePPTExportFormat = "pptx") => {
        let completed = false;
        await operation("导出文件", async () => {
            if (mounted.current) setExportProgress("");
            const project = requireSaved();
            const session = captureUserSession();
            if (
                !pageIds.length ||
                !report.canExport ||
                report.issues.some((issue) => issue.blocking) ||
                imagePPTPreflightKey(report.projectId, report.revision, report.pageIds, report.allowStale) !== imagePPTPreflightKey(project.id, project.revision, pageIds, allowStale)
            )
                throw new Error("导出预检已失效，请按当前范围重新检查。");
            const manifest = await imagePPTApi.exportManifest(id, { expectedRevision: project.revision, pageIds, allowStale, adoptedVersions: report.adoptedVersions.map(({ pageId, versionId }) => ({ pageId, versionId })) });
            assertCurrentUserSession(session);
            assertImagePPTExportIdentity(manifest, report);
            if (manifest.aspectRatio !== project.aspectRatio) throw new Error("导出清单画幅与项目不符，请重新检查。");
            await exportImagePPT(
                manifest,
                (completed, total) => {
                    if (mounted.current) setExportProgress(`${completed} / ${total}`);
                },
                (page) => {
                    if (mounted.current) markUnreadable(page.pageId, page.versionId, page.resourceId, manifest.revision);
                },
                format,
            );
            assertCurrentUserSession(session);
            if (mounted.current) setExportProgress("");
            completed = true;
        });
        return completed;
    };
    const copyConflict = (onCreated: (projectId: string) => void) =>
        operation("保存独立草稿副本", async () => {
            if (!draftRef.current || !serverRef.current) throw new Error("没有可保存的本地草稿。");
            const session = captureUserSession();
            const copy = await imagePPTApi.create(imagePPTIndependentDraft(draftRef.current));
            assertCurrentUserSession(session);
            if (!mounted.current) return;
            accept(remote || serverRef.current);
            setRemote(null);
            conflictRef.current = false;
            setRevisionConflict(false);
            setFrozen([]);
            setError("");
            onCreated(copy.id);
        });
    const showProposal = (generation: ImagePPTGeneration) => {
        if (!server || !draft || dirty || conflict) {
            setError("请先保存草稿并解决版本冲突，再比较提案。");
            return;
        }
        const page = draft.pages.find((item) => item.id === generation.pageId);
        const baseline =
            generation.purpose === "outline"
                ? JSON.stringify(draft.pages, null, 2)
                : generation.purpose === "assets"
                  ? JSON.stringify(
                        draft.pages.map(({ id, title, assetNeeds }) => ({ id, title, assetNeeds })),
                        null,
                        2,
                    )
                  : generation.purpose === "element_prompt"
                    ? imagePPTElementPromptTarget(draft, assets, generation.elementKey || "", generation.pageId)?.prompt || ""
                    : page?.description || "";
        setProposal({ generation, value: generation.proposal, baseline, revision: server.revision });
    };
    return {
        server,
        draft,
        remote,
        activeId,
        setActiveId,
        selectedIds,
        setSelectedIds,
        error,
        setError,
        busy,
        recovery,
        cached,
        restoreLocalDraft,
        loading,
        dirty,
        conflict,
        blocked,
        preparationBlocked,
        frozen,
        setFrozen,
        proposal,
        setProposal,
        exportProgress,
        resourceFailures,
        markUnreadable,
        resourceRetrying,
        resourceReadKey,
        resourceReadURL,
        retryAdoptedImage,
        update,
        importSourceDocument,
        save,
        saveVisualRevision,
        quote,
        assets,
        assetsLoading,
        assetError,
        catalogConflict,
        refreshAssets,
        reviewCatalogConflict: () => {
            if (!assetError && !assetsLoading && assetsRef.current) setCatalogConflict(false);
        },
        createAsset,
        updateAsset,
        addAssetVersion,
        previewAsset,
        applyAsset,
        runQuotes,
        adopt,
        adoptCandidates,
        exportDeck,
        changePages,
        preflight,
        checkExport,
        refresh,
        showProposal,
        copyConflict,
        stopSerial: () => {
            cancelled.current = true;
        },
        resolveConflict: (keepDraft: boolean) => {
            if (!remote) return;
            accept(remote, !keepDraft);
            setRemote(null);
            conflictRef.current = false;
            setRevisionConflict(false);
            setFrozen([]);
        },
    };
}

export type ImagePPTEditor = ReturnType<typeof useImagePPTEditor>;
