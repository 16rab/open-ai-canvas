import { Select } from "antd";
import { IMAGE_PPT_ASPECT_OPTIONS, type ImagePPTAspectRatio } from "@/services/image-ppt-aspect-ratio";

export function AspectRatioField({ value, disabled, onChange }: { value: ImagePPTAspectRatio; disabled?: boolean; onChange: (value: ImagePPTAspectRatio) => void }) {
    return (
        <label className="ppt-field">
            演示画幅
            <Select aria-label="演示画幅" value={value} options={IMAGE_PPT_ASPECT_OPTIONS} disabled={disabled} onChange={onChange} />
        </label>
    );
}
