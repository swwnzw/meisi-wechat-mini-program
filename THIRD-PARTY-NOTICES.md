# 第三方组件与资源声明（THIRD-PARTY NOTICES）

> 结论：**小程序主包（`client/`）不包含任何第三方可执行代码、字体或图标库**，因此不随包分发任何第三方许可证。
> 云函数在部署时由微信云开发安装 `wx-server-sdk`，该依赖**不进入本仓库、也不分发给终端用户**，下表仅作合规记录。

扫描时间：2026-12（npm registry 实时查询，HTTP 200）。

## 1. 小程序端

| 项目 | 来源 | 许可证 / 说明 |
| --- | --- | --- |
| WXML / WXSS / JS 全部业务代码 | 本项目原创 | MIT（见 `LICENSE`） |
| 页面内图标（箭头、对勾、圆点、单选点） | CSS 绘制 | 无外部资源 |
| 底部导航图标（首页/衣橱/统计/我的） | 手绘 SVG 路径，base64 内联在 `client/custom-tab-bar/index.wxss` | 自绘，无第三方图标库资源 |
| 字体 | 仅系统字体栈：`-apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", Helvetica, sans-serif` | 由操作系统/微信运行时提供，**不随包分发**；无 `@font-face`、无字体文件，故无字体授权义务 |
| 图片素材 | 仅用户自己上传的照片（云存储） | 用户内容，不属于第三方素材 |

## 2. 云函数端（服务端依赖，不随小程序分发）

| 依赖 | 版本约束 | 许可证 | 是否进入本仓库 |
| --- | --- | --- | --- |
| `wx-server-sdk` | `2.6.3`（已去 `~`，精确锁定） | MIT | 否，部署时由云端安装 |

`wx-server-sdk@2.6.3` 的传递依赖（部署时解析，仅供合规参考）：`tslib`（0BSD）、`protobufjs`（BSD-3-Clause）、`json-bigint`（MIT）、`@cloudbase/node-sdk`（MIT）、`tcb-admin-node`（MIT）。均为宽松许可证，无 GPL/AGPL 等传染性许可证。

> 注意：上游 `wx-server-sdk` 内部声明了浮动依赖（如 `tcb-admin-node: latest`），且本仓库未提交 `package-lock.json`，因此云函数实际安装的传递依赖版本不可完全复现。若需要 SBOM/可复现构建，建议在 `cloudfunctions/*` 下提交 lockfile，并评估升级到 `wx-server-sdk` 4.x（见 `SECURITY.md` 的依赖章节）。

## 3. 资源与许可边界

- 仓库不包含 `node_modules`、`miniprogram_npm`、vendor 目录或第三方插件（`app.json` 无 `plugins`）。
- 客户端不发任何外部网络请求（无 `wx.request` / `downloadFile`），只调用微信云开发。
- 若后续引入第三方 UI 库、图标库或字体，请先在本文件登记其名称、版本、许可证与版权声明，再提交。
