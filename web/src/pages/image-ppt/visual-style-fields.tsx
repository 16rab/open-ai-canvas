import { useState } from "react";
import { Alert, Button, Dropdown, Input, Select } from "antd";
import { ChevronDown, Sparkles } from "lucide-react";
import { appendImagePPTPromptPreset, imagePPTPromptPresets, imagePPTViewpoint, imagePPTVisualFields, readImagePPTVisualStyle, writeImagePPTVisualStyle } from "@/services/image-ppt-visual";
import { useGlobalAgentStore } from "@/stores/use-global-agent-store";

const fieldLabels: Record<string, string> = { 视角方案: "主视觉镜头视角", 视觉比例: "图文占比" };

export function VisualStyleFields({ value, scope, projectStyle = "", onChange, disabled }: { value: string; scope: keyof typeof imagePPTVisualFields; projectStyle?: string; onChange: (value: string) => void; disabled?: boolean }) {
    const [tooLong, setTooLong] = useState(false);
    const { text, settings } = readImagePPTVisualStyle(value, scope);
    const count = Object.keys(settings).length;
    const viewpoint = imagePPTViewpoint(scope === "project" ? value : projectStyle, scope === "page" ? value : undefined);
    const projectViewpoint = scope === "page" ? imagePPTViewpoint(projectStyle) : undefined;
    const overridden = viewpoint?.scope === "page" && projectViewpoint && viewpoint.label !== projectViewpoint.label ? projectViewpoint.label : "";
    const update = (nextText: string, nextSettings: Record<string, string>) => {
        const next = writeImagePPTVisualStyle(nextText, nextSettings, scope);
        setTooLong(next.length > 12000);
        if (next.length <= 12000 || next.length < value.length) onChange(next);
    };
    return (
        <div className="ppt-visual-style">
            <details className="ppt-visual-settings">
                <summary>
                    {scope === "project" ? "全局视觉预设" : "本页视觉预设"}
                    {viewpoint && (
                        <span className="ppt-muted">
                            {" "}
                            · {viewpoint.label}
                            {scope === "page" && (overridden ? `（覆盖整稿的${overridden}）` : viewpoint.scope === "page" ? "（本页设定）" : "（继承整稿）")}
                        </span>
                    )}
                    {!viewpoint && count > 0 && <span className="ppt-muted"> · 已设置 {count} 项</span>}
                </summary>
                <p className="ppt-muted">{scope === "project" ? "全局视觉为整稿设定默认画面。本页可单独覆盖视角，制作技能用于补充未指定的细节。" : "本页可覆盖整稿的视角；留空时沿用整稿预设。图文占比只调整画面中图和文字的空间。"}</p>
                <div className="ppt-visual-fields">
                    {imagePPTVisualFields[scope].map(({ name, options, placeholder }) => (
                        <label className="ppt-field" key={name}>
                            {fieldLabels[name] || name}
                            {options ? (
                                <Select
                                    aria-label={fieldLabels[name] || name}
                                    value={settings[name] || ""}
                                    disabled={disabled}
                                    onChange={(next) => update(text, { ...settings, [name]: next })}
                                    options={[{ value: "", label: scope === "project" ? "不选预设" : "跟随整稿" }, ...options.map(([label]) => ({ value: label, label }))]}
                                />
                            ) : (
                                <Input aria-label={name} value={settings[name] || ""} disabled={disabled} maxLength={100} placeholder={placeholder} onChange={(event) => update(text, { ...settings, [name]: event.target.value })} />
                            )}
                        </label>
                    ))}
                </div>
            </details>
            <label className="ppt-field">
                {scope === "project" ? "整稿视觉提示词" : "本页视觉提示词"}
                <Input.TextArea
                    rows={4}
                    value={text}
                    maxLength={12000}
                    disabled={disabled}
                    placeholder={scope === "project" ? "配色、字体、留白、图像风格，以及哪些规则适用于整稿" : "留空沿用整稿，也可按本页内容调整构图或风格"}
                    onChange={(event) => update(event.target.value, settings)}
                />
            </label>
            <div className="ppt-deck-controls">
                {scope === "project" && (
                    <Dropdown
                        menu={{
                            items: imagePPTPromptPresets.map(({ id, label }) => ({ key: id, label })),
                            onClick: ({ key }) => {
                                const preset = imagePPTPromptPresets.find(({ id }) => id === key);
                                if (preset) update(appendImagePPTPromptPreset(text, preset.text), settings);
                            },
                        }}
                        trigger={["click"]}
                        disabled={disabled}
                    >
                        <Button size="small" icon={<ChevronDown size={14} />}>
                            插入提示词预设
                        </Button>
                    </Dropdown>
                )}
                <Button
                    size="small"
                    disabled={disabled}
                    icon={<Sparkles size={14} />}
                    onClick={() =>
                        useGlobalAgentStore.getState().requestPrefill({
                            text: `请帮我改写${scope === "project" ? "整稿" : "本页"}的图片 PPT 视觉提示词。只输出可直接使用的视觉提示词，不改原文，不添加事实；保持共用规则与单页构图的区别。\n想调整的方向：\n\n${scope === "page" && projectStyle.trim() ? `整稿背景：\n${projectStyle}\n\n` : ""}当前提示词：\n${value.trim() || "（未填写）"}`,
                            autoSubmit: false,
                        })
                    }
                >
                    请小影帮改
                </Button>
            </div>
            {tooLong && <Alert type="error" showIcon message="风格文字与选项合计最多 12000 字符，请缩短后再修改。" />}
        </div>
    );
}
