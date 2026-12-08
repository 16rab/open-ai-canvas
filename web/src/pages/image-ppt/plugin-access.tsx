import { useQuery } from "@tanstack/react-query";
import { Button } from "antd";
import { Outlet, useNavigate } from "react-router";
import { WorkspacePage } from "@/components/layout/workspace-page";
import { WorkspaceErrorState, WorkspaceForbiddenState, WorkspaceLoadingState } from "@/components/layout/workspace-state";
import { IMAGE_PPT_PLUGIN_ID, IMAGE_PPT_PLUGIN_NAME } from "@/lib/plugins/image-ppt";
import { fetchPluginRuntimeState, pluginRuntimeQueryKey } from "@/services/api/plugins";
import { usePluginStore } from "@/stores/use-plugin-store";
import { useUserStore } from "@/stores/use-user-store";

export function ImagePPTPluginAccess() {
    const navigate = useNavigate();
    const userId = useUserStore((state) => state.user?.id ?? "");
    const canOpenPluginCenter = useUserStore((state) => state.features.pluginCenterEnabled);
    const current = usePluginStore((state) => state.pluginStates[IMAGE_PPT_PLUGIN_ID]);
    const runtime = useQuery({ queryKey: pluginRuntimeQueryKey(userId), queryFn: fetchPluginRuntimeState, enabled: Boolean(userId) && !current, staleTime: 30_000 });
    const state = current ?? runtime.data?.states[IMAGE_PPT_PLUGIN_ID];
    if (state?.effectiveEnabled) return <Outlet />;
    return (
        <WorkspacePage>
            {!state && runtime.isPending ? (
                <WorkspaceLoadingState label="正在确认图片 PPT 插件状态" rows={3} />
            ) : !state && runtime.isError ? (
                <WorkspaceErrorState title="无法确认图片 PPT 插件状态" onRetry={() => void runtime.refetch()} />
            ) : (
                <WorkspaceForbiddenState
                    title={state?.platformAvailable ? "图片 PPT 插件尚未启用" : "图片 PPT 插件暂不可用"}
                    description={state?.blockedReason || (canOpenPluginCenter && state?.canToggle ? "在插件中心启用后，可以继续打开已有项目。" : "请联系平台管理员。")}
                    action={
                        canOpenPluginCenter && state?.canToggle ? (
                            <Button type="primary" onClick={() => navigate(`/plugins?q=${encodeURIComponent(IMAGE_PPT_PLUGIN_NAME)}`)}>
                                前往插件中心
                            </Button>
                        ) : (
                            <Button onClick={() => navigate("/")}>返回创作台</Button>
                        )
                    }
                />
            )}
        </WorkspacePage>
    );
}
