import { Button } from "antd";
import { ArrowLeft, Image, Presentation } from "lucide-react";
import type { ImagePPTProject } from "@/services/api/image-ppt";
import { resolveResourceUrl, resourceStorageKey } from "@/services/api/resources";
import { imagePPTCanvasPageSource } from "@/services/image-ppt-canvas";

export function CanvasPPTSidebar({ project, pageId, busy, error, onRetry, onSelect, onBack }: { project?: ImagePPTProject; pageId: string; busy: boolean; error: boolean; onRetry: () => void; onSelect: (id: string) => void; onBack: () => void }) {
    return (
        <aside aria-label="PPT 页面目录" className="canvas-project-sidebar relative z-[var(--z-panel)] flex w-28 shrink-0 flex-col border-r border-border bg-background lg:w-[var(--canvas-sidebar-width)]">
            <header className="canvas-project-sidebar-header flex h-12 shrink-0 items-center gap-1 border-b border-border px-2">
                <Button type="text" size="small" icon={<ArrowLeft size={15} />} aria-label="返回 PPT" title="返回 PPT" onClick={onBack} />
                <span className="truncate text-xs font-semibold" title={project?.title}>
                    {project?.title || "图片 PPT"}
                </span>
            </header>
            <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain p-2" data-canvas-wheel-scroll>
                {error ? (
                    <Button size="small" onClick={onRetry}>
                        重试加载
                    </Button>
                ) : !project ? (
                    <p className="text-xs">正在加载页面…</p>
                ) : !project.pages.length ? (
                    <p className="text-xs">暂无页面</p>
                ) : (
                    project.pages.map((page, index) => {
                        const source = imagePPTCanvasPageSource(page);
                        return (
                            <button
                                key={page.id}
                                type="button"
                                aria-current={page.id === pageId ? "page" : undefined}
                                disabled={busy}
                                onClick={() => onSelect(page.id)}
                                className={`mb-1 flex w-full min-w-0 items-center gap-2 rounded-md px-1 py-2 text-left text-xs hover:bg-surface-hover focus-visible:outline ${page.id === pageId ? "bg-surface-hover font-semibold" : ""}`}
                            >
                                <span className="tabular-nums">{index + 1}</span>
                                <span className="hidden h-7 w-12 shrink-0 items-center justify-center overflow-hidden rounded bg-surface-hover lg:flex">
                                    {source ? <img alt="" loading="lazy" className="h-full w-full object-contain" src={resolveResourceUrl(resourceStorageKey(source.resourceId))} /> : <Image size={14} aria-hidden />}
                                </span>
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate" title={page.title}>
                                        {page.title}
                                    </span>
                                    <span className="block truncate text-foreground/60">{source ? "已采用" : page.adoptedVersionId ? "采用图待更新" : "未采用"}</span>
                                </span>
                            </button>
                        );
                    })
                )}
            </div>
            <footer className="border-t border-border p-2">
                <Button size="small" type="text" icon={<Presentation size={14} />} onClick={onBack}>
                    文稿
                </Button>
            </footer>
        </aside>
    );
}
