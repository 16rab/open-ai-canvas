import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";

type DropBoundary = { pageId: string; boundary: number | null };
type PageDrag = {
    handle: HTMLButtonElement;
    pointerId: number;
    pageId: string;
    index: number;
    startX: number;
    startY: number;
    x: number;
    y: number;
    frame: number;
    active: boolean;
    onKeyDown: (event: KeyboardEvent) => void;
};

function releaseDrag(current: PageDrag) {
    cancelAnimationFrame(current.frame);
    document.removeEventListener("keydown", current.onKeyDown);
    if (current.handle.hasPointerCapture(current.pointerId)) current.handle.releasePointerCapture(current.pointerId);
}

export function usePageRailDrag(enabled: boolean, onMove: (pageId: string, position: number) => void) {
    const listRef = useRef<HTMLOListElement>(null);
    const gesture = useRef<PageDrag | null>(null);
    const [drop, setDrop] = useState<DropBoundary | null>(null);
    const suppressClick = useRef(false);

    useEffect(() => {
        if (!enabled) setDrop(null);
        return () => {
            const current = gesture.current;
            gesture.current = null;
            if (current) releaseDrag(current);
        };
    }, [enabled]);

    function updateDrop(current: PageDrag, scroll: boolean) {
        const list = listRef.current;
        if (!list) return null;
        const bounds = list.getBoundingClientRect();
        const inside = current.x >= bounds.left && current.x < bounds.right && current.y >= bounds.top && current.y < bounds.bottom;
        const horizontal = getComputedStyle(list).flexDirection === "row";
        let target: number | null = null;
        if (inside) {
            const coordinate = horizontal ? current.x : current.y;
            if (scroll) {
                const start = horizontal ? bounds.left : bounds.top;
                const end = horizontal ? bounds.right : bounds.bottom;
                const edge = Math.min(32, (end - start) / 4);
                const movement = (Math.max(0, coordinate - (end - edge)) - Math.max(0, start + edge - coordinate)) / 3;
                if (movement && horizontal) list.scrollLeft += movement;
                else if (movement) list.scrollTop += movement;
            }
            const pages = Array.from(list.querySelectorAll<HTMLElement>(":scope > [data-sort-page]"));
            const next = pages.findIndex((page) => {
                const rect = page.getBoundingClientRect();
                return coordinate < (horizontal ? rect.left + rect.width / 2 : rect.top + rect.height / 2);
            });
            const boundary = next < 0 ? pages.length : next;
            current.index = pages.findIndex((page) => page.dataset.sortPage === current.pageId);
            if (current.index >= 0 && boundary !== current.index && boundary !== current.index + 1) target = boundary;
        }
        setDrop((previous) => (previous?.pageId === current.pageId && previous.boundary === target ? previous : { pageId: current.pageId, boundary: target }));
        return target;
    }

    function finish(event: PointerEvent<HTMLButtonElement>, commit: boolean) {
        const current = gesture.current;
        if (!current || current.pointerId !== event.pointerId) return;
        current.x = event.clientX;
        current.y = event.clientY;
        const boundary = commit && enabled && current.active ? updateDrop(current, false) : null;
        gesture.current = null;
        releaseDrag(current);
        setDrop(null);
        if (boundary !== null) onMove(current.pageId, boundary + (boundary < current.index ? 1 : 0));
    }

    return {
        listRef,
        drop: enabled ? drop : null,
        handle(pageId: string, openMove: () => void) {
            return {
                onPointerDown(event: PointerEvent<HTMLButtonElement>) {
                    if (!enabled || !event.isPrimary || event.button !== 0 || gesture.current) return;
                    suppressClick.current = false;
                    const handle = event.currentTarget;
                    handle.setPointerCapture(event.pointerId);
                    const current: PageDrag = {
                        handle,
                        pointerId: event.pointerId,
                        pageId,
                        index: -1,
                        startX: event.clientX,
                        startY: event.clientY,
                        x: event.clientX,
                        y: event.clientY,
                        frame: 0,
                        active: false,
                        onKeyDown(keyEvent) {
                            if (keyEvent.key !== "Escape") return;
                            keyEvent.preventDefault();
                            suppressClick.current = true;
                            gesture.current = null;
                            releaseDrag(current);
                            setDrop(null);
                        },
                    };
                    gesture.current = current;
                    document.addEventListener("keydown", current.onKeyDown);
                },
                onPointerMove(event: PointerEvent<HTMLButtonElement>) {
                    const current = gesture.current;
                    if (!current || current.pointerId !== event.pointerId) return;
                    current.x = event.clientX;
                    current.y = event.clientY;
                    if (!current.active && Math.hypot(current.x - current.startX, current.y - current.startY) < 6) return;
                    if (!current.active) {
                        current.active = true;
                        suppressClick.current = true;
                        const tick = () => {
                            if (gesture.current !== current) return;
                            updateDrop(current, true);
                            current.frame = requestAnimationFrame(tick);
                        };
                        current.frame = requestAnimationFrame(tick);
                    }
                },
                onPointerUp: (event: PointerEvent<HTMLButtonElement>) => finish(event, true),
                onPointerCancel: (event: PointerEvent<HTMLButtonElement>) => finish(event, false),
                onLostPointerCapture: (event: PointerEvent<HTMLButtonElement>) => finish(event, false),
                onClick(event: MouseEvent<HTMLButtonElement>) {
                    if (event.detail === 0 || !suppressClick.current) openMove();
                    suppressClick.current = false;
                },
            };
        },
    };
}
