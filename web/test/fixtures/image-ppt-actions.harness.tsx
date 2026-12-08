import { afterEach, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import type { ComponentProps, ReactNode } from "react";
import type { ImagePPTExportPreflight, ImagePPTProject } from "@/services/api/image-ppt";
import type { ImagePPTResourceFailure } from "@/services/image-ppt-editor";

const dom = new Window({ url: "http://localhost/image-ppt" });
for (const [key, value] of Object.entries({ window: dom, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");

// Render native controls for the UI-library boundary; keep the dialog and its effects real.
mock.module("antd", () => ({
    Alert: () => null,
    Button: ({ disabled, children, onClick }: { disabled?: boolean; children: ReactNode; onClick: () => void }) => (
        <button disabled={disabled} onClick={onClick}>
            {children}
        </button>
    ),
    Checkbox: () => null,
    Select: ({ value, onChange, options, "aria-label": label }: { value: string; onChange: (value: string) => void; options: { value: string; label: string }[]; "aria-label"?: string }) => (
        <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
            {options.map((option) => (
                <option key={option.value} value={option.value}>
                    {option.label}
                </option>
            ))}
        </select>
    ),
}));
mock.module("@/components/ui/product/app-modal", () => ({
    AppModal: ({ open, okText, okButtonProps, onOk, children }: { open: boolean; okText: string; okButtonProps: { disabled: boolean }; onOk: () => void; children: ReactNode }) =>
        open ? (
            <section>
                {children}
                <button disabled={okButtonProps.disabled} onClick={onOk}>
                    {okText}
                </button>
            </section>
        ) : null,
}));
mock.module("@/pages/image-ppt/deck-workspace", () => ({ focusImagePPTPage() {} }));
mock.module("@/pages/image-ppt/editor-panels", () => ({ pptImageURL: (resourceId: string) => `/resource/${resourceId}` }));

const { ExportDialog } = await import("@/pages/image-ppt/export-dialog");
const { ImagePPTRehearsal } = await import("@/pages/image-ppt/rehearsal");
const pages = ["a", "b", "c"].map((id, index) => ({
    id,
    title: id,
    versions: index === 1 ? [{ id: "version-b", resourceId: "resource-b" }] : [],
    adoptedVersionId: index === 1 ? "version-b" : "",
})) as ImagePPTProject["pages"];
const project = { id: "project", revision: 1, aspectRatio: "16:9", pages } as ImagePPTProject;
const passReport = (pageIds: string[], revision = 1): ImagePPTExportPreflight => ({ projectId: project.id, revision, pageIds, allowStale: false, canExport: true, issues: [], adoptedVersions: [] });
const container = document.createElement("div");
document.body.append(container);
let root: ReturnType<typeof createRoot> | null = null;
const render = async (element: ReactNode) => {
    root ??= createRoot(container);
    await act(async () => root?.render(element));
};
afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
});
const findButton = (text: string) => Array.from(container.querySelectorAll("button")).find((button) => button.textContent === text)!;
const selectScope = async (value: string) => {
    const select = container.querySelector<HTMLSelectElement>('select[aria-label="导出范围"]')!;
    await act(async () => {
        select.value = value;
        select.dispatchEvent(new dom.Event("change", { bubbles: true }) as unknown as Event);
    });
};

for (const scope of ["current", "selected"] as const) {
    test(`${scope} scope checks and exports the live page IDs after repair`, async () => {
        const checkExport = mock((_ids: string[], _allowStale: boolean) => Promise.resolve());
        const exportDeck = mock(async (_ids: string[], _allowStale: boolean, _report: ImagePPTExportPreflight, _format: string) => true);
        const beforeIds = scope === "current" ? ["a"] : ["a", "b"];
        const afterIds = scope === "current" ? ["c"] : ["b", "c"];
        const editor = { server: project, draft: project, activeId: "a", selectedIds: ["b", "a"], checkExport, exportDeck, preflight: null } as unknown as ComponentProps<typeof ExportDialog>["editor"];
        const show = (repairing = false) => render(<ExportDialog open repairing={repairing} editor={editor} onClose={() => {}} onLocate={() => {}} resourceFailures={[]} />);
        await show();
        await selectScope(scope);
        expect(checkExport).toHaveBeenLastCalledWith(beforeIds, false);
        editor.preflight = passReport(beforeIds);
        await show();
        expect(findButton(`导出 ${beforeIds.length} 页 PPTX`).disabled).toBe(false);
        await show(true);
        editor.activeId = "c";
        editor.selectedIds = ["c", "b", "missing"];
        await show();
        expect(checkExport).toHaveBeenLastCalledWith(afterIds, false);
        const buttonText = `导出 ${afterIds.length} 页 PPTX`;
        expect(findButton(buttonText).disabled).toBe(true);
        // A save inside preflight may advance the revision; its matching report remains valid.
        editor.server = { ...project, revision: 2 };
        editor.preflight = passReport(afterIds, 2);
        const count = checkExport.mock.calls.length;
        await show();
        expect(checkExport.mock.calls.length).toBe(count);
        await act(async () => findButton(buttonText).click());
        expect(exportDeck).toHaveBeenLastCalledWith(afterIds, false, editor.preflight, "pptx");
    });
}

test("rehearsal distinguishes missing and failed images, retries, and preserves arrow navigation", async () => {
    const failure = { projectId: project.id, revision: 1, pageId: "b", versionId: "version-b", resourceId: "resource-b" };
    let failures: ImagePPTResourceFailure[] = [];
    let readURL = "";
    const move = mock((_offset: number) => {});
    const markUnreadable = mock((_pageId: string, _versionId: string, _resourceId: string, _revision: number) => {
        failures = [failure];
    });
    const retryAdoptedImage = mock(async (_pageId: string) => {
        failures = [];
        readURL = "blob:rehearsal-retry";
        return true;
    });
    const show = (index: number) => render(<ImagePPTRehearsal index={index} onMove={move} editor={{ server: project, busy: "", resourceFailures: failures, resourceRetrying: "", resourceReadURL: () => readURL, retryAdoptedImage, markUnreadable }} />);
    await show(0);
    expect(container.textContent).toContain("此页尚无采用图");
    expect(container.textContent).not.toContain("采用图加载失败");
    await show(1);
    await act(async () => container.querySelector("img")!.dispatchEvent(new dom.Event("error") as unknown as Event));
    expect(markUnreadable).toHaveBeenCalledWith("b", "version-b", "resource-b", 1);
    await show(1);
    expect(container.textContent).toContain("采用图加载失败");
    const retry = findButton("重新读取图片");
    retry.focus();
    await act(async () => retry.click());
    expect(retryAdoptedImage).toHaveBeenCalledWith("b");
    await show(1);
    expect(container.querySelector("img")!.getAttribute("src")).toBe("blob:rehearsal-retry");
    expect(document.activeElement).toBe(container.querySelector(".ppt-rehearsal")!);
    await act(async () => document.activeElement!.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }) as unknown as Event));
    expect(move).toHaveBeenCalledWith(1);
});
