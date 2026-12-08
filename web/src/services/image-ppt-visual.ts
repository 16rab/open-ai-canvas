type VisualOption = [label: string, instruction: string];
type VisualField = { name: string; options?: VisualOption[]; placeholder?: string };

const perspective: VisualField = {
    name: "视角方案",
    options: [
        ["正面平视", "主视觉保持正面平视，适合标题页、人物与正面产品"],
        ["45° 斜视", "主视觉从约 45 度斜角展示，保留正面与侧面的层次"],
        ["顶视俯拍", "从正上方俯拍，适合桌面排布、流程和物品组合"],
        ["低机位仰视", "从较低视点轻度仰视，强调主体轮廓和纵深"],
        ["局部特写", "聚焦主体细节，保留文字所需空间"],
        ["等距视图", "使用等距视角，适合展示结构和系统关系"],
    ],
};
const viewpointField = perspective.name;

export const imagePPTVisualFields: Record<"project" | "page", VisualField[]> = {
    project: [
        perspective,
        {
            name: "整体调性",
            options: [
                ["极简商务", "克制专业，留白清晰"],
                ["编辑杂志", "强调标题层级与图文节奏"],
                ["科技产品", "几何图形、数据表达清晰"],
                ["教学讲解", "结构清楚，关键信息易扫读"],
                ["品牌发布", "画面有辨识度，突出核心主张"],
            ],
        },
        {
            name: "配色方案",
            options: [
                ["海军蓝与米白", "深蓝主色、米白背景、少量金色强调"],
                ["蓝紫科技", "蓝色与紫色渐变，浅色高对比文字"],
                ["暖白与橙", "暖白背景、墨灰文字、橙色强调"],
                ["黑白单色", "中性色为主，以明暗对比强调重点"],
                ["植物绿", "象牙白背景、墨绿与鼠尾草绿搭配"],
            ],
        },
        { name: "自定义颜色", placeholder: "如背景 #F5F1E8，主色 #17364C" },
        {
            name: "字体气质",
            options: [
                ["清晰无衬线", "标题与正文使用现代无衬线风格"],
                ["衬线标题", "标题用衬线风格，正文保持清晰的无衬线风格"],
                ["圆润亲和", "文字轮廓圆润，重点使用粗体"],
                ["科技等宽", "数据和编号采用等宽风格，正文清晰易读"],
            ],
        },
        {
            name: "视觉素材",
            options: [
                ["写实摄影", "使用自然光写实摄影"],
                ["扁平插画", "用简洁图形与少色平涂"],
                ["线稿图标", "统一线条粗细，控制装饰"],
                ["几何图形", "使用简单几何与抽象纹理"],
                ["文字与数据为主", "避免装饰图片，优先清晰表格与图示"],
            ],
        },
        {
            name: "信息密度",
            options: [
                ["演讲简洁", "保留全部原文，放大重点并增加留白"],
                ["均衡", "均衡安排图文比例和阅读节奏"],
                ["资料详尽", "保留全部文本，用分区、列表和层级减少拥挤"],
            ],
        },
    ],
    page: [
        perspective,
        {
            name: "页面角色",
            options: [
                ["开场封面", "优先突出主标题与副标题"],
                ["章节过渡", "突出章节名和编号"],
                ["观点论证", "先呈现结论，再排列支撑事实"],
                ["案例展示", "明确区分背景、方法和结果"],
                ["总结行动", "突出结论与下一步"],
            ],
        },
        {
            name: "图文版式",
            options: [
                ["左文右图", "左侧用排版承载正文，右侧放主体图"],
                ["左图右文", "左侧突出主体图，右侧排版正文"],
                ["居中主视觉", "中心视觉聚焦，文字排在安全区"],
                ["两栏对照", "用等宽双栏呈现对照关系"],
                ["三列卡片", "按三列对齐同层信息"],
                ["数据图表", "只使用原文给出的数据，绘制清晰图表"],
            ],
        },
        {
            name: "视觉比例",
            options: [
                ["文字为主", "给文字预留更多空间，画面作为补充"],
                ["图文均衡", "文字与主要画面各自有完整空间"],
                ["图片为主", "主图占据更多空间，全部原文仍在安全区内"],
            ],
        },
        {
            name: "强调方式",
            options: [
                ["突出一个结论", "对最重要结论单独加强层级"],
                ["突出关键数字", "只高亮原文中最重要的数字"],
                ["步骤编号", "使用清楚的序号和流程关系"],
                ["低调统一", "使用同一层级与克制的重点标记"],
            ],
        },
        { name: "本页颜色", placeholder: "如强调色 #C46340，背景用米白" },
    ],
};

export const imagePPTPromptPresets = [
    { id: "business", label: "清晰商务", text: "全稿沿用深蓝、暖白与单一强调色；标题用粗体无衬线，正文保持清晰、中等密度；各页对齐到同一网格和安全边距。封面突出主标题，数据页优先图表与数字，结论页突出下一步，不复用同一构图。" },
    { id: "editorial", label: "杂志叙事", text: "全稿沿用暖白、炭黑与少量朱红；使用有辨识度的标题和清晰的正文；摄影保留自然光与真实质感。封面可用全幅摄影，案例页可做不对称图文，数据页改用规整网格。" },
    { id: "technical", label: "技术讲解", text: "全稿使用浅色背景、石墨色正文与青绿色强调；统一图示线宽、节点标记和数字层级。架构页用分组关系，流程页用步骤，指标页突出对比；只呈现原文提供的数据。" },
] as const;

export function appendImagePPTPromptPreset(text: string, instruction: string) {
    return text.includes(instruction) ? text : [text.trimEnd(), instruction].filter(Boolean).join("\n\n");
}

const VISUAL_START = "[视觉设置]\n";
const VISUAL_END = "\n[/视觉设置]";

export function readImagePPTVisualStyle(value: string, scope: keyof typeof imagePPTVisualFields) {
    const settings: Record<string, string> = {};
    if (!value.endsWith(VISUAL_END)) return { text: value, settings };
    const separator = value.lastIndexOf("\n\n" + VISUAL_START);
    const start = separator < 0 ? 0 : separator + 2;
    if (!value.startsWith(VISUAL_START, start)) return { text: value, settings };
    for (const line of value.slice(start + VISUAL_START.length, -VISUAL_END.length).split("\n")) {
        const field = imagePPTVisualFields[scope].find((item) => line.startsWith(item.name + "："));
        if (!field || Object.hasOwn(settings, field.name)) return { text: value, settings: {} };
        const instruction = line.slice(field.name.length + 1);
        const option = field.options?.find((item) => item[1] === instruction);
        if (!instruction || (field.options && !option)) return { text: value, settings: {} };
        settings[field.name] = option?.[0] ?? instruction;
    }
    return { text: value.slice(0, Math.max(0, separator)), settings };
}

export function writeImagePPTVisualStyle(text: string, settings: Record<string, string>, scope: keyof typeof imagePPTVisualFields) {
    const lines = imagePPTVisualFields[scope].flatMap(({ name, options }) => {
        const value = settings[name];
        const instruction = options ? options.find((item) => item[0] === value)?.[1] : value?.replace(/[\r\n]+/gu, " ");
        return instruction ? [name + "：" + instruction] : [];
    });
    return lines.length ? [text, VISUAL_START + lines.join("\n") + VISUAL_END].filter(Boolean).join("\n\n") : text;
}

export function imagePPTViewpoint(projectStyle: string, pageStyle = "") {
    const page = readImagePPTVisualStyle(pageStyle, "page").settings[viewpointField];
    if (page) return { label: page, scope: "page" } as const;
    const project = readImagePPTVisualStyle(projectStyle, "project").settings[viewpointField];
    return project ? ({ label: project, scope: "project" } as const) : undefined;
}

export function imagePPTProjectStyleForPage(projectStyle: string, pageStyle: string) {
    const page = readImagePPTVisualStyle(pageStyle, "page").settings;
    const { text, settings } = readImagePPTVisualStyle(projectStyle, "project");
    const overrides = [...(page[viewpointField] ? [viewpointField] : []), ...(page["本页颜色"] ? ["自定义颜色", "配色方案"] : settings["自定义颜色"] ? ["配色方案"] : [])];
    if (!overrides.some((name) => settings[name])) return projectStyle;
    for (const name of overrides) delete settings[name];
    return writeImagePPTVisualStyle(text, settings, "project");
}
