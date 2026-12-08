import { describe, expect, test } from "bun:test";
import { decodeImagePPTCreateDraft, emptyImagePPTCreateDraft, encodeImagePPTCreateDraft, IMAGE_PPT_CLOUD_DRAFT_FILE_BUDGET } from "../src/services/image-ppt-create-draft";
import { imagePPTCreationPages } from "../src/services/image-ppt-creation";
import { IMAGE_PPT_SOURCE_ACCEPT, readImagePPTSourceDocument } from "../src/services/image-ppt-project-documents";

describe("image PPT cloud draft", () => {
    test("defaults to topic without changing a stored source-first draft", async () => {
        const fresh = emptyImagePPTCreateDraft();
        expect(fresh.mode).toBe("topic");
        const previous = { ...fresh, mode: "sources" as const, inputs: { sources: "原有的大纲要求" }, step: 0 };
        expect(decodeImagePPTCreateDraft(await encodeImagePPTCreateDraft(previous))).toEqual(previous);
    });
    test("round-trips wizard settings and original attachment bytes through JSON", async () => {
        const file = new File(["  # 原始 Markdown\n"], "source.MD", { type: "text/markdown", lastModified: 1700000000000 });
        const source = await readImagePPTSourceDocument(file, [], new AbortController().signal);
        const draft = emptyImagePPTCreateDraft();
        draft.title = "Review";
        draft.mode = "document";
        draft.inputs = { document: "# Slide\nBody", report: "Purpose" };
        draft.step = 2;
        draft.report = { purpose: "Review", audience: "Team", points: "Results" };
        draft.lastOrganizedReport = "Purpose";
        draft.sourceDocuments = [{ ...source, excludeFromPlanning: true }];
        draft.models = { text: "model-a", image: "model-b", resolution: "1k" };
        draft.aspectRatio = "9:16";
        draft.style = "Editorial";
        draft.fixedCount = true;
        draft.pageCount = 8;
        draft.preview = imagePPTCreationPages(draft.mode, draft.inputs.document!);
        const recovered = decodeImagePPTCreateDraft(JSON.parse(JSON.stringify(await encodeImagePPTCreateDraft(draft))));
        const { sourceDocuments, ...fields } = recovered;
        expect({ ...fields, sourceDocuments: draft.sourceDocuments }).toEqual(draft);
        const [{ file: restored, ...metadata }] = sourceDocuments;
        expect({ ...metadata, file }).toEqual(draft.sourceDocuments[0]);
        expect(restored.name).toBe(file.name);
        expect(restored.type).toBe(file.type);
        expect(restored.lastModified).toBe(file.lastModified);
        expect(await restored.text()).toBe(await file.text());
    });

    test("rejects oversized originals and serialized wizard text", async () => {
        const draft = emptyImagePPTCreateDraft();
        const source = await readImagePPTSourceDocument(new File(["Notes"], "notes.txt"), [], new AbortController().signal);
        await expect(encodeImagePPTCreateDraft({ ...draft, sourceDocuments: [{ ...source, file: new File([new Uint8Array(IMAGE_PPT_CLOUD_DRAFT_FILE_BUDGET + 1)], "notes.txt") }] })).rejects.toThrow("1 MiB");
        await expect(encodeImagePPTCreateDraft({ ...draft, inputs: { document: "中".repeat(700000) } })).rejects.toThrow("云端保存上限");
    });
});

test("rejects new PDF and DOCX before reading file contents regardless of supplied MIME", async () => {
    const allowed = [".md", ".markdown", ".txt"];
    expect(IMAGE_PPT_SOURCE_ACCEPT.split(",")).toEqual(allowed);
    for (const name of ["notes.PDF", "notes.docx"]) {
        const file = new File(["not usable"], name, { type: "text/plain" });
        Object.defineProperty(file, "text", {
            value: () => {
                throw new Error("must not read");
            },
        });
        await expect(readImagePPTSourceDocument(file, [], new AbortController().signal)).rejects.toThrow("Markdown 或 TXT");
    }
    for (const extension of allowed) {
        const parsed = await readImagePPTSourceDocument(new File(["Notes"], `source${extension}`), [], new AbortController().signal);
        expect(parsed.text).toBe("Notes");
    }
});
