import { useState } from "react";
import { Button, Input } from "antd";
import { Search } from "lucide-react";

import { useAvailableSkills } from "@/hooks/use-available-skills";
import type { Skill } from "@/services/api/skills";

export type SkillChoice = Pick<Skill, "skillId" | "skillName">;

export function SkillLibraryColumn({ open, selectedId, onSelect }: { open: boolean; selectedId: string; onSelect: (skill: SkillChoice) => void }) {
    const [keyword, setKeyword] = useState("");
    const { catalog, search, skills } = useAvailableSkills(open, keyword);
    return (
        <aside>
            <Input size="small" prefix={<Search className="size-3.5" />} allowClear placeholder="搜索技能库" value={keyword} onChange={(event) => setKeyword(event.target.value)} />
            <div className="drama-skill-import-list thin-scrollbar">
                {skills.map((skill) => (
                    <button key={skill.skillId} type="button" aria-pressed={skill.skillId === selectedId} onClick={() => onSelect(skill)}>
                        <strong>{skill.skillName}</strong>
                        <span>{skill.description}</span>
                    </button>
                ))}
                {catalog.isLoading && <div className="drama-skill-import-empty">正在读取技能库…</div>}
                {catalog.isSuccess && !skills.length && <div className="drama-skill-import-empty">{search ? "没有匹配的技能" : "技能库暂无可用技能"}</div>}
                {catalog.isError && (
                    <div role="alert" className="drama-skill-import-empty">
                        {catalog.error.message}
                    </div>
                )}
                {catalog.isError && !catalog.isFetchNextPageError && <Button onClick={() => catalog.refetch()}>重新读取</Button>}
                {catalog.hasNextPage && (
                    <Button size="small" loading={catalog.isFetchingNextPage} onClick={() => catalog.fetchNextPage()}>
                        {catalog.isFetchNextPageError ? "重新加载这一页" : "加载更多技能"}
                    </Button>
                )}
            </div>
        </aside>
    );
}
