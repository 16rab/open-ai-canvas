import { useEffect, useRef, useState } from "react";
import { assertCurrentUserSession, captureUserSession } from "@/lib/user-scope";
import { ApiError } from "@/services/api/request";
import { decodeImagePPTCreateDraft, emptyImagePPTCreateDraft, encodeImagePPTCreateDraft, imagePPTCreateDraftApi, type ImagePPTCreateDraft, type ImagePPTCreateDraftSummary } from "@/services/image-ppt-create-draft";

type Status = "loading" | "empty" | "restored" | "saving" | "saved" | "read-error" | "write-error" | "conflict";

export function useImagePPTCreateDraft(userId: string, draftId: string, onCreated: (id: string) => void) {
    const [draft, setDraft] = useState(emptyImagePPTCreateDraft);
    const [status, setStatus] = useState<Status>(draftId ? "loading" : "empty");
    const [changed, setChanged] = useState(false);
    const [hasDraft, setHasDraft] = useState(false);
    const [error, setError] = useState("");
    const record = useRef<ImagePPTCreateDraftSummary | null>(null);
    const current = useRef(draft);
    const saved = useRef(draft);
    const timer = useRef<number | undefined>(undefined);
    const mounted = useRef(false);
    const paused = useRef(false);
    const conflict = useRef(false);
    const inFlight = useRef<Promise<void> | null>(null);
    const epoch = useRef(0);
    const onCreatedRef = useRef(onCreated);
    onCreatedRef.current = onCreated;

    const read = async (id = draftId) => {
        const attempt = ++epoch.current;
        const session = captureUserSession();
        setStatus("loading");
        setError("");
        try {
            const detail = id ? await imagePPTCreateDraftApi.get(id, session.signal) : null;
            assertCurrentUserSession(session);
            if (!mounted.current || attempt !== epoch.current) return;
            const snapshot = detail ? decodeImagePPTCreateDraft(detail.state) : emptyImagePPTCreateDraft();
            record.current = detail;
            current.current = saved.current = snapshot;
            conflict.current = false;
            setDraft(snapshot);
            setChanged(false);
            setHasDraft(Boolean(detail));
            setStatus(detail ? "restored" : "empty");
        } catch (cause) {
            if (mounted.current && attempt === epoch.current && !session.signal.aborted) {
                setError(cause instanceof Error ? cause.message : "无法读取草稿。");
                setStatus("read-error");
            }
        }
    };

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            epoch.current++;
            window.clearTimeout(timer.current);
        };
    }, []);

    useEffect(() => {
        if (draftId && record.current?.id === draftId) return;
        void read(draftId);
    }, [draftId]);

    const save = async (asCopy = false) => {
        if (!userId || paused.current || inFlight.current || (conflict.current && !asCopy) || (!asCopy && current.current === saved.current)) return;
        window.clearTimeout(timer.current);
        const session = captureUserSession();
        const snapshot = current.current;
        const previous = asCopy ? null : record.current;
        const attempt = epoch.current;
        const isCurrent = () => mounted.current && epoch.current === attempt && !session.signal.aborted;
        setStatus("saving");
        setError("");
        const request = (async () => {
            try {
                const state = await encodeImagePPTCreateDraft(snapshot);
                assertCurrentUserSession(session);
                if (!isCurrent()) return;
                const title = Array.from(snapshot.title.trim()).slice(0, 80).join("") || "未命名草稿";
                const detail = previous ? await imagePPTCreateDraftApi.save(previous.id, previous.revision, title, state, session.signal) : await imagePPTCreateDraftApi.create(title, state, session.signal);
                assertCurrentUserSession(session);
                if (!isCurrent()) return;
                record.current = detail;
                saved.current = snapshot;
                conflict.current = false;
                setHasDraft(true);
                if (!previous && !paused.current) onCreatedRef.current(detail.id);
                if (snapshot === current.current) {
                    setChanged(false);
                    setStatus("saved");
                } else if (!paused.current) {
                    window.clearTimeout(timer.current);
                    timer.current = window.setTimeout(() => void save(), 0);
                }
            } catch (cause) {
                if (!isCurrent()) return;
                const stale = cause instanceof ApiError && ["image_ppt_draft_revision_conflict", "image_ppt_draft_not_found"].includes(cause.reason ?? "");
                conflict.current ||= stale;
                setError(cause instanceof Error ? cause.message : "无法保存草稿。");
                setStatus(conflict.current ? "conflict" : "write-error");
            }
        })();
        inFlight.current = request;
        try {
            await request;
        } finally {
            if (inFlight.current === request) inFlight.current = null;
        }
    };

    const update = (apply: (previous: ImagePPTCreateDraft) => ImagePPTCreateDraft) => {
        current.current = apply(current.current);
        setDraft(current.current);
        setChanged(true);
        if (!userId || paused.current || conflict.current) return;
        setStatus("saving");
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => void save(), 600);
    };

    const pause = () => {
        paused.current = true;
        window.clearTimeout(timer.current);
    };
    const resume = () => {
        paused.current = false;
        if (record.current && record.current.id !== draftId) onCreatedRef.current(record.current.id);
        if (!conflict.current && current.current !== saved.current) void save();
    };
    const clear = async () => {
        const session = captureUserSession();
        pause();
        await inFlight.current;
        assertCurrentUserSession(session);
        const active = record.current;
        if (active) await imagePPTCreateDraftApi.remove(active.id, active.revision, session.signal);
        assertCurrentUserSession(session);
        record.current = null;
        current.current = saved.current = emptyImagePPTCreateDraft();
        conflict.current = false;
        setDraft(current.current);
        setChanged(false);
        setHasDraft(false);
        setStatus("empty");
    };
    return { draft, status, changed, hasDraft, error, read, update, save, pause, resume, clear, shouldWarn: () => current.current !== saved.current };
}
