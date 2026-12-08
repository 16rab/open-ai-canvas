import { useSkillLibraryAccess } from "@/lib/skill-access";
import { SettingsRow } from "@/components/ui/product/settings-row";
import { IMAGE_PPT_SKILL_LIMIT_BYTES, IMAGE_PPT_SKILL_STEPS, type ImagePPTSkillPreferences } from "@/services/image-ppt-skill";
import { PromptSkillField } from "../projects/prompt-skill";

export function ProjectSkillSettings({ visible, value, onChange, disabled }: { visible: boolean; value: ImagePPTSkillPreferences; onChange: (value: ImagePPTSkillPreferences) => void; disabled: boolean }) {
    const allowed = useSkillLibraryAccess();
    if (!allowed || !visible) return null;
    return (
        <section className="ppt-project-models" aria-label="制作技能">
            <h3 className="ppt-section-title">制作技能</h3>
            <p className="ppt-muted">按步骤选用制作方法。单页视觉覆盖整稿默认值，Skill 补充未指定的细节。</p>
            <div>
                {IMAGE_PPT_SKILL_STEPS.map(({ purpose, label }) => (
                    <SettingsRow
                        key={purpose}
                        controlClassName="w-3/5 min-w-0"
                        label={label}
                        control={
                            <PromptSkillField
                                compact
                                disabled={disabled}
                                value={value[purpose]}
                                onChange={(ref) => onChange({ ...value, [purpose]: ref })}
                                maxBytes={IMAGE_PPT_SKILL_LIMIT_BYTES}
                                copy={{ title: `为${label}选择技能`, detail: "从技能库选择用于本步骤的方法文件。", empty: "使用内置规则", foot: "只影响本步骤之后提交的任务。" }}
                            />
                        }
                    />
                ))}
            </div>
        </section>
    );
}
