import { Button, Select } from "antd";
import { ModelPicker } from "@/components/model-picker";
import { SettingsRow } from "@/components/ui/product/settings-row";
import { modelCapabilityConfigFor } from "@/lib/model-capabilities";
import { navigateToSettings } from "@/lib/settings-navigation";
import { scopedLocalStorage } from "@/lib/user-scope";
import type { AiConfig } from "@/stores/use-config-store";
import { readImagePPTSkillPreferences, type ImagePPTSkillPreferences } from "@/services/image-ppt-skill";

export type ProjectModelPreferences = { text?: string; image?: string; resolution?: string };

export function readProjectModels(id: string): ProjectModelPreferences {
    try {
        const saved = JSON.parse(scopedLocalStorage.getItem(`image-ppt:models:${id}`) || "null");
        if (!saved || typeof saved !== "object") return {};
        return {
            text: typeof saved.text === "string" ? saved.text : undefined,
            image: typeof saved.image === "string" ? saved.image : undefined,
            resolution: typeof saved.resolution === "string" ? saved.resolution : undefined,
        };
    } catch {
        return {};
    }
}

export function readProjectSkills(id: string): ImagePPTSkillPreferences {
    try {
        return readImagePPTSkillPreferences(JSON.parse(scopedLocalStorage.getItem(`image-ppt:skills:${id}`) || "null"));
    } catch {
        return {};
    }
}

export function saveProjectModels(id: string, value: ProjectModelPreferences) {
    scopedLocalStorage.setItem(`image-ppt:models:${id}`, JSON.stringify(value));
}

export function saveProjectSkills(id: string, value: ImagePPTSkillPreferences) {
    scopedLocalStorage.setItem(`image-ppt:skills:${id}`, JSON.stringify(value));
}

export function resolveProjectModels(config: AiConfig, value: ProjectModelPreferences) {
    const image = value.image || config.imageModel || config.model;
    const text = value.text || config.textModel || "";
    const profile = modelCapabilityConfigFor(config, image).image;
    const resolutions = profile?.resolution.supported ? profile.resolution.values : ["auto"];
    const preferred = value.resolution || config.imageResolution || "auto";
    const resolution = resolutions.includes(preferred) ? preferred : profile?.resolution.supported ? profile.resolution.default : "auto";
    return { image, text, resolution, resolutions, adjustableResolution: Boolean(profile?.resolution.supported) };
}

export function ProjectModelSettings({ config, value, onChange, disabled }: { config: AiConfig; value: ProjectModelPreferences; onChange: (value: ProjectModelPreferences) => void; disabled: boolean }) {
    const { image, text, resolution, resolutions, adjustableResolution } = resolveProjectModels(config, value);
    return (
        <section className="ppt-project-models" aria-label="项目模型与画面输出">
            <div className="ppt-panel-heading">
                <h3 className="ppt-section-title">模型与画面输出</h3>
                <Button type="link" disabled={disabled || !Object.values(value).some(Boolean)} onClick={() => onChange({})}>
                    使用账号默认模型
                </Button>
            </div>
            <div>
                <SettingsRow
                    controlClassName="w-3/5 min-w-0"
                    label="AI 文本模型"
                    control={<ModelPicker config={config} value={text} onChange={(model) => !disabled && onChange({ ...value, text: model })} capability="text" placeholder="选择 AI 文本模型" showSelectedPrice={false} showOptionPrices={false} fullWidth />}
                />
                <SettingsRow
                    controlClassName="w-3/5 min-w-0"
                    label="图片模型"
                    control={
                        <ModelPicker
                            config={config}
                            value={image}
                            onChange={(model) => !disabled && onChange({ ...value, image: model, resolution: undefined })}
                            capability="image"
                            placeholder="选择图片模型"
                            showSelectedPrice={false}
                            showOptionPrices={false}
                            fullWidth
                        />
                    }
                />
                <SettingsRow
                    controlClassName="w-3/5 min-w-0"
                    label="图片分辨率"
                    control={
                        <Select
                            className="w-full"
                            aria-label="图片分辨率"
                            value={resolution}
                            disabled={disabled || !adjustableResolution}
                            onChange={(resolution) => onChange({ ...value, resolution })}
                            options={resolutions.map((item) => ({ value: item, label: item.toUpperCase() }))}
                        />
                    }
                />
            </div>
            <div className="ppt-deck-controls">
                <span className="ppt-muted">模型选择记在当前账号、当前项目的浏览器设置里。</span>
                <Button type="link" disabled={disabled} onClick={() => navigateToSettings({ section: "models" })}>
                    管理账号模型
                </Button>
            </div>
        </section>
    );
}
