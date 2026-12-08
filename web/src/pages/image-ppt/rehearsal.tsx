import { useEffect, useRef, useState } from "react";
import { Button } from "antd";
import { RefreshCw } from "lucide-react";
import { imagePPTAdoptedUnreadable } from "@/services/image-ppt-editor";
import { pptImageURL } from "./editor-panels";
import type { ImagePPTEditor } from "./use-image-ppt-editor";

const displayTime = (ms: number) => {
    const seconds = Math.floor(ms / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

type RehearsalEditor = Pick<ImagePPTEditor, "server" | "busy" | "resourceFailures" | "resourceReadURL" | "resourceRetrying" | "retryAdoptedImage" | "markUnreadable">;

export function ImagePPTRehearsal({ editor, index, onMove }: { editor: RehearsalEditor; index: number; onMove: (offset: number) => void }) {
    const [clock, setClock] = useState<{ started: number; pageId: string }>();
    const [elapsedByPage, setElapsedByPage] = useState<Record<string, number>>({});
    const [now, setNow] = useState(Date.now);
    const container = useRef<HTMLDivElement>(null);
    const project = editor.server;
    const pages = project?.pages ?? [];
    const page = pages[index];
    const next = pages[index + 1];
    useEffect(() => container.current?.focus({ preventScroll: true }), []);
    useEffect(() => {
        if (!clock) return;
        const timer = window.setInterval(() => setNow(Date.now()), 250);
        return () => window.clearInterval(timer);
    }, [clock]);
    if (!project || !page) return null;
    const checkpoint = (nextPageId?: string) => {
        const timestamp = Date.now();
        setNow(timestamp);
        if (clock) setElapsedByPage((current) => ({ ...current, [clock.pageId]: (current[clock.pageId] || 0) + Math.max(0, timestamp - clock.started) }));
        setClock(nextPageId ? { started: timestamp, pageId: nextPageId } : undefined);
    };
    const move = (offset: number) => {
        const target = pages[index + offset];
        if (!target) return;
        container.current?.focus({ preventScroll: true });
        if (clock) checkpoint(target.id);
        onMove(offset);
    };
    const liveElapsed = clock ? Math.max(0, now - clock.started) : 0;
    const total = Object.values(elapsedByPage).reduce((sum, value) => sum + value, liveElapsed);
    const pageElapsed = (elapsedByPage[page.id] || 0) + (clock?.pageId === page.id ? liveElapsed : 0);
    const renderSlide = (item: (typeof pages)[number]) => {
        const adopted = item.versions.find((version) => version.id === item.adoptedVersionId);
        const unreadable = imagePPTAdoptedUnreadable(item.id, project, editor.resourceFailures);
        return (
            <div className="ppt-rehearsal-image" data-ppt-aspect={project.aspectRatio}>
                {!adopted?.resourceId ? (
                    <span>此页尚无采用图</span>
                ) : unreadable ? (
                    <div className="ppt-field">
                        <span role="status">采用图加载失败</span>
                        <Button
                            size="small"
                            icon={<RefreshCw size={14} />}
                            loading={editor.resourceRetrying === item.id}
                            disabled={Boolean(editor.busy)}
                            onClick={() => {
                                container.current?.focus({ preventScroll: true });
                                void editor.retryAdoptedImage(item.id);
                            }}
                        >
                            重新读取图片
                        </Button>
                    </div>
                ) : (
                    <img src={editor.resourceReadURL(item.id) || pptImageURL(adopted.resourceId)} alt={item.title} onError={() => editor.markUnreadable(item.id, adopted.id, adopted.resourceId, project.revision)} />
                )}
            </div>
        );
    };
    return (
        <div
            className="ppt-rehearsal"
            ref={container}
            tabIndex={0}
            onKeyDown={(event) => {
                if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                event.preventDefault();
                move(event.key === "ArrowLeft" ? -1 : 1);
            }}
        >
            <strong role="status">
                {index + 1} / {pages.length} · {page.title}
            </strong>
            {renderSlide(page)}
            <div className="ppt-deck-controls">
                <Button disabled={index === 0} onClick={() => move(-1)}>
                    上一页
                </Button>
                <Button disabled={index === pages.length - 1} onClick={() => move(1)}>
                    下一页
                </Button>
                <Button onClick={() => checkpoint(clock ? undefined : page.id)}>{clock ? "暂停计时" : total ? "继续计时" : "开始计时"}</Button>
                <Button
                    disabled={!clock && !total}
                    onClick={() => {
                        setClock(undefined);
                        setElapsedByPage({});
                    }}
                >
                    重置计时
                </Button>
                <span>
                    已讲 {displayTime(total)} · 本页 {displayTime(pageElapsed)}
                </span>
            </div>
            <details open>
                <summary>演讲备注</summary>
                <p>{page.notes || "暂无备注"}</p>
                {page.storyLink && <p>转场：{page.storyLink}</p>}
            </details>
            <details>
                <summary>{next ? `下一页 · ${next.title}` : "演示结束"}</summary>
                {next && renderSlide(next)}
            </details>
        </div>
    );
}
