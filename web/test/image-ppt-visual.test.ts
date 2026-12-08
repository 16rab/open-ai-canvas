import { describe, expect, test } from "bun:test";
import { appendImagePPTPromptPreset, imagePPTPromptPresets, imagePPTProjectStyleForPage, imagePPTViewpoint, readImagePPTVisualStyle, writeImagePPTVisualStyle } from "../src/services/image-ppt-visual";
import { imagePPTPromptWithSkill, readImagePPTSkillPreferences } from "../src/services/image-ppt-skill";
import { IMAGE_PPT_OUTLINE_PRESETS, imagePPTCreationPages, imagePPTFixedPageCount, imagePPTOutlineWithPageCount } from "../src/services/image-ppt-creation";
import { blankImagePPTPage, parseOutlineProposal } from "../src/services/api/image-ppt";
import { applyImagePPTLayout, recommendImagePPTLayout } from "../src/services/image-ppt-layout";

describe("image PPT visual style controls", () => {
    test("keeps old default skill files and restores explicit method files per step", () => {
        expect(readImagePPTSkillPreferences({ outline: "legacy", assets: { skillId: "chosen", skillName: "方法", path: "references/assets.md" }, image: { skillId: "missing-path" }, other: "ignored" })).toEqual({
            outline: { skillId: "legacy", skillName: "", path: "SKILL.md" },
            assets: { skillId: "chosen", skillName: "方法", path: "references/assets.md" },
        });
    });
    test("uses presets as editable outlines and changes only its own layout instruction", () => {
        const outline = IMAGE_PPT_OUTLINE_PRESETS.find((item) => item.id === "defense")!;
        expect(imagePPTCreationPages("outline", outline.pages.join("\n")).map((page) => page.title)).toEqual([...outline.pages]);
        const process = recommendImagePPTLayout({ ...blankImagePPTPage(), title: "项目时间线" }, 1).layout;
        const comparison = recommendImagePPTLayout({ ...blankImagePPTPage(), title: "两个方案对比" }, 1).layout;
        const draft = applyImagePPTLayout("自定义要求", process) + "\n后续补充";
        const revised = applyImagePPTLayout(draft, comparison);
        expect(revised).toContain("自定义要求\n后续补充");
        expect(revised).toContain(comparison.direction);
        expect(revised).not.toContain(process.direction);
    });
    test("inserts editable preset text without discarding manual instructions or duplicating the preset", () => {
        const preset = imagePPTPromptPresets[0];
        const text = appendImagePPTPromptPreset("保留品牌标志", preset.text);
        expect(text).toBe(`保留品牌标志\n\n${preset.text}`);
        expect(appendImagePPTPromptPreset(text, preset.text)).toBe(text);
        const edited = text.replace("深蓝", "深绿");
        const style = writeImagePPTVisualStyle(edited, { 视角方案: "正面平视" }, "project");
        const override = writeImagePPTVisualStyle("本页以双栏展示数据", { 视角方案: "顶视俯拍" }, "page");
        expect(imagePPTProjectStyleForPage(style, override)).toBe(edited);
        expect(readImagePPTVisualStyle(style, "project").text).toBe(edited);
    });
    test("keeps manual style instructions and saved options together", () => {
        const notes = "品牌规范\n\n正文须使用深色。";
        const settings = { 整体调性: "极简商务", 自定义颜色: "#1D3557" };
        const saved = writeImagePPTVisualStyle(notes, settings, "project");
        expect(saved).toContain("克制专业，留白清晰");
        expect(saved).toContain("#1D3557");
        expect(readImagePPTVisualStyle(saved, "project")).toEqual({ text: notes, settings });
        const edited = writeImagePPTVisualStyle(notes, { ...settings, 整体调性: "科技产品" }, "project");
        expect(edited).not.toContain("克制专业");
        expect(readImagePPTVisualStyle(edited, "project").text).toBe(notes);
        expect(writeImagePPTVisualStyle(notes, {}, "project")).toBe(notes);
    });

    test("leaves old or unsupported style text editable even if it resembles a settings block", () => {
        const legacy = "保留原有颜色\n\n[视觉设置]\n配色方案：品牌手册\n[/视觉设置]";
        expect(readImagePPTVisualStyle(legacy, "project")).toEqual({ text: legacy, settings: {} });
        const page = writeImagePPTVisualStyle(legacy, { 图文版式: "两栏对照" }, "page");
        expect(page).toContain("等宽双栏");
        expect(readImagePPTVisualStyle(page, "page")).toEqual({ text: legacy, settings: { 图文版式: "两栏对照" } });
    });

    test("renders the selected perspective as an actual prompt instruction", () => {
        const style = writeImagePPTVisualStyle("", { 视角方案: "顶视俯拍" }, "page");
        expect(style).toContain("从正上方俯拍");
        expect(readImagePPTVisualStyle(style, "page").settings.视角方案).toBe("顶视俯拍");
    });

    test("uses the page perspective and omits the competing project preset while retaining other visual instructions", () => {
        const project = writeImagePPTVisualStyle("统一品牌风格", { 视角方案: "正面平视", 配色方案: "植物绿" }, "project");
        const page = writeImagePPTVisualStyle("", { 视角方案: "顶视俯拍" }, "page");
        expect(imagePPTViewpoint(project)).toEqual({ label: "正面平视", scope: "project" });
        expect(imagePPTViewpoint(project, page)).toEqual({ label: "顶视俯拍", scope: "page" });
        expect(imagePPTProjectStyleForPage(project, "")).toBe(project);
        expect(readImagePPTVisualStyle(imagePPTProjectStyleForPage(project, page), "project")).toEqual({ text: "统一品牌风格", settings: { 配色方案: "植物绿" } });
    });

    test("retains a fixed AI page count and rejects a mismatched proposal", () => {
        expect(imagePPTOutlineWithPageCount("汇报主题")).toBe("汇报主题");
        expect(imagePPTFixedPageCount(imagePPTOutlineWithPageCount("汇报主题", 2))).toBe(2);
        expect(() => imagePPTOutlineWithPageCount("汇报主题", 81)).toThrow("1–80");
        const response = JSON.stringify([{ title: "第一页", content: "摘要" }]);
        expect(() => parseOutlineProposal(response, 2)).toThrow("指定了 2 页");
        expect(parseOutlineProposal(response, 1)).toHaveLength(1);
    });

    test("adds Skill guidance to the same prompt while keeping the requested output contract", () => {
        const prompt = "Return exactly two slides as a JSON array.";
        expect(imagePPTPromptWithSkill(prompt)).toBe(prompt);
        const withSkill = imagePPTPromptWithSkill(prompt, { name: "汇报规范", instructions: "先结论后证据" });
        expect(withSkill.startsWith(prompt)).toBe(true);
        expect(withSkill).toContain("output format");
        expect(withSkill).toContain("resolved page and presentation styles");
        expect(withSkill).toContain("assigned reference images above are fixed");
        expect(withSkill).toContain("先结论后证据");
    });
});
