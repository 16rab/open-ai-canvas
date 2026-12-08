# 宿主运行合同

- 插件 ID 为 `image-ppt`，由影策的官方插件目录加载。管理员控制平台可用性，账号通过插件中心保存个人启停状态。
- 工作台沿用 `/image-ppt`，业务接口沿用 `/api/image-ppt/v1/projects`。工作台运行代码、权限校验、模型调度和项目数据由支持此插件的影策版本提供。
- 插件包声明应用入口与所用能力。需要随支持该工作台的影策版本一同发布。
- 停用会阻止打开工作台和提交新的 PPT 请求。已被系统接收的任务仍按平台流程完成。

<!-- YINGCE_MANIFEST_CONTRACT_START -->
## Manifest 完整接口定义

以下 JSON 与插件包内实际 `manifest.json` 逐字段一致，覆盖插件身份、权限、配置、鉴权、参数、校验、创建、Agent、查询、取消、结果下载、响应和 Agent 响应映射。`documentation` 字段的值就是当前完整文档；为避免文档在自身内部无限递归，JSON 中仅用等义占位文本表示正文。

```json
{
  "apiVersion": "yingce.plugin/v1",
  "id": "image-ppt",
  "name": "图片 PPT",
  "version": "1.0.0",
  "author": "影策",
  "description": "从主题或逐页文稿制作图片演示，管理素材、生成候选、审片、排练并导出 PPTX。",
  "enabled": true,
  "surfaces": [
    "fullscreen"
  ],
  "runtime": {
    "backend": "trusted-backend"
  },
  "permissions": [
    "asset.read",
    "asset.search",
    "asset.upload",
    "canvas.write",
    "generation.run",
    "ai.text",
    "media.read"
  ],
  "contributes": {
    "commands": [
      {
        "id": "image-ppt.open",
        "label": "打开图片 PPT 工作台"
      }
    ],
    "importExport": [
      "image-pptx"
    ]
  },
  "documentation": "<当前插件的完整 documentation，由 README.md 与 docs/interface.md 拼接而成；为避免 JSON 递归，此处不重复展开正文。>"
}
```
<!-- YINGCE_MANIFEST_CONTRACT_END -->
