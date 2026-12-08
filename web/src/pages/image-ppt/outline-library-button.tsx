import { Button } from "antd";
import { LibraryBig } from "lucide-react";
import { useState } from "react";
import { AssetLibraryPickerModal } from "@/components/assets/asset-library-picker-modal";
import { ASSET_CATEGORY_LABELS } from "@/lib/asset-category";
import { appendImagePPTOutlineSources } from "@/services/image-ppt-creation";
import type { Asset } from "@/stores/use-asset-store";

function documentDisabledReason(asset: Asset) {
    if (asset.status === "archived") return "请先恢复已归档的资料。";
    if (asset.kind !== "text" || !asset.data.content?.trim()) return "请选择有正文的文本素材。";
}

export function OutlineLibraryButton({ outline, disabled, onChange }: { outline: string; disabled?: boolean; onChange: (outline: string) => void }) {
    const [open, setOpen] = useState(false);
    return (
        <>
            <Button disabled={disabled} icon={<LibraryBig size={16} />} onClick={() => setOpen(true)}>
                从素材库添加资料
            </Button>
            {open && (
                <AssetLibraryPickerModal
                    open
                    remoteLibrary
                    remoteKind="text"
                    acceptRemoteItems
                    mediaKinds={["text"]}
                    remoteItemDisabledReason={documentDisabledReason}
                    items={[]}
                    categoryLabels={{ ...ASSET_CATEGORY_LABELS, all: "全部文本" }}
                    title="选择大纲参考资料"
                    emptyDescription="可先在影策素材库中保存文本，再回到这里选用。"
                    footerNote="将正文复制到大纲要求，保存后供大纲规划使用。"
                    confirmLabel={(count) => (count ? `追加 ${count} 份资料` : "追加资料")}
                    onClose={() => setOpen(false)}
                    onConfirm={(ids, items) => {
                        if (disabled) throw new Error("请等待当前操作完成。");
                        const selected = new Map(items?.map((item) => [item.id, item]));
                        const documents = ids.map((id) => {
                            const asset = selected.get(id)?.asset;
                            if (asset?.kind !== "text" || documentDisabledReason(asset)) throw new Error("所选资料已不可用，请重新选择。");
                            return { title: asset.title, content: asset.data.content };
                        });
                        onChange(appendImagePPTOutlineSources(outline, documents));
                        setOpen(false);
                    }}
                />
            )}
        </>
    );
}
