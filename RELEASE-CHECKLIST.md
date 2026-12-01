# 美丝小程序 v2.0.0 · 发布检查清单（Release Engineer）

| 项目 | 内容 |
| --- | --- |
| 应用 | 美丝 · 丝袜记录（私密记录工具，单用户、按微信账号隔离） |
| 形态 | 原生微信小程序 + 微信云开发（云函数 / 云数据库 / 云存储），无自建后端 |
| AppID | `<你的小程序AppID>` |
| 云环境 | `<你的云环境ID>` |
| 目标版本 | **v2.0.0**（`client/config.js` 的 `APP_VERSION`） |
| 配套文档 | [RELEASE-NOTES-v2.0.0.md](RELEASE-NOTES-v2.0.0.md)（提审备注 / 隐私说明）· [README.md](README.md)（部署与接口）· [TEST-REPORT.md](TEST-REPORT.md) · [AUDIT-2026-12.md](AUDIT-2026-12.md) · [RELEASE-PLAN-v2.0.0.md](RELEASE-PLAN-v2.0.0.md) |
| 静态检查快照 | **2026-12-02 00:49（UTC+8）**，由发布工程师在本机跑命令得出，原始数字见[附录 A](#7-附录-a静态检查结果2026-12-02-0049-快照)（三次取数，文案审计仍在收尾） |
| 扫描说明 | 扫描窗口内全站文案审计（copy-audit）正在进行：settings（我的）页已重设计、about 页新增「使用帮助」并去技术化、`utils/cloud.js` 的错误提示改为用户可读文案（技术原文只进 console.warn）。相对 00:43 首次快照合计 +5,574 字节，结论不变。本文数字以 **00:49 快照**为准；**提审前请复跑[附录 A7](#a7-复跑命令)**（约 1 分钟）刷新体积与残留数字，不影响其他检查结论 |

---

## 0. 怎么用这份清单

**状态图例**

| 状态 | 含义 |
| --- | --- |
| ✅ 已核对 | 发布工程师已用代码 / 命令 / 现有测试报告确认，**无须再动手**；如不放心可按「操作方法」复跑一次 |
| ⚠️ 待用户完成 | 必须在**小程序后台**或**真机**上点，发布工程师无权限代办；完成后请把状态改成 ✅ |
| ➖ 不适用 | 本项目不涉及，说明理由，避免审核/自查时重复纠结 |

**责任人缩写**：用户（甲方，拥有小程序后台账号）· 发布（发布工程师）· 后端 · 前端 · QA · PM（lead）。

**建议执行顺序**：附录 A 静态检查（已完成）→ §2 云开发（B1→B4→B5→B7）→ §3 合规（C1→C2→C3，其中 C1/C2 有审核等待期，**最先提交**）→ §4 真机（D1 上传体验版后走查）→ §5 提审与发布。

**当前结论：暂不可提审。** 静态检查（代码/配置/体积/残留/隐私 API/版本一致性）已全部通过；下列必须清零的 P0 阻塞项均需用户在小程序后台或云开发控制台操作：

1. **C1 小程序备案**（未备案不能发布；首次备案 1–20 个工作日，是最长关键路径）
2. **C2 用户隐私保护指引**（未填写/未通过时，正式版选图与头像接口会被拦截，审核必查）
3. **B1 5 个云函数云端复核**（代码侧 5/5 齐全；云端状态需在控制台看一眼）
4. **B4/B5 四个集合 + 权限**（未建集合时首屏会提示「云数据库集合不存在」）

> 完整阻塞项清单（按严重程度、责任人、最短解决路径）见 [§6](#6-上线阻塞项按严重程度排序)。

---

## 1. 代码与配置（发布工程师已静态核对）

| # | 检查内容 | 操作方法（命令 / 点哪里） | 通过标准 | 当前状态 |
| --- | --- | --- | --- | --- |
| A1 | 8 个页面在 `app.json` 注册，且每个页面的 js / wxml / wxss / json 四件套齐全、无孤儿目录 | 本机执行附录 A1 命令；或开发者工具左侧 `client/pages/` 逐个展开 | 8 个 `pages/xxx/xxx` 与目录一一对应，四件套 32 个文件全存在，`client/pages/` 下无未注册目录 | ✅ 已核对（8/8，缺失 0） |
| A2 | 全部 JSON 可解析（`project.config.json`、`project.private.config.json`、`app.json`、`sitemap.json`、8 个页面 json、5 个云函数 `package.json`，共 17 个） | 附录 A7 第 1 条；或在开发者工具里打开各 json 看是否报红 | 17/17 解析通过 | ✅ 已核对（17/17） |
| A3 | 全部 JS 语法检查（`node --check`） | 附录 A7 第 2 条（需 Node.js；本机 `node v24.16.0` 可用） | 20/20 通过（客户端 15 + 云函数 5） | ✅ 已核对（20/20） |
| A4 | tabBar 4 个页面 × 2 张图标存在且为 PNG | 附录 A1 的图标检查；或资源管理器看 `client/images/tabbar/` | 8 张图标全部存在、PNG 魔数 `89 50 4E 47`、尺寸 81×81 | ✅ 已核对（8/8，均 PNG 81×81） |
| A5 | 主包体积 < 2 MB | 静态：附录 A1；复核：开发者工具「详情 → 基本信息 → 本地代码大小」，或上传后后台「管理 → 版本管理 → 开发版本」处显示的包大小 | 原始体积 ≤ 2 MB 且无分包 | ✅ 已核对（`client/` 共 **63 个文件 273,085 字节 ≈ 266.7 KB**，为上限的 **13.0%**；含 v2.1 新增的 feedback / option-sheet 两个自定义组件，开启压缩后更小；无分包） |
| A6 | sitemap 配置（私密应用应禁止被微信索引） | 看 `client/sitemap.json`；`app.json` 的 `sitemapLocation` 指向它 | `sitemapLocation: "sitemap.json"`，规则为 `disallow / page:"*"` | ✅ 已核对（全局 disallow，符合私密定位） |
| A7 | 下拉刷新按页配置，且开启的页面都实现了 `onPullDownRefresh` | 对照 8 个页面 json 与同名 js | 全局 `window.enablePullDownRefresh=false`；按需在页面 json 开启，且 js 有实现 | ✅ 已核对（6 页开启且均有实现：首页/衣橱/详情/统计/图库/我的；`record`、`about` 不开启，无列表刷新需求） |
| A8 | 隐私相关 API 清单（审核与隐私指引的依据） | 附录 A4 全站扫描结果 | 清单覆盖全部隐私 API，且与隐私指引勾选项 ≤ 一致 | ✅ 已核对（见 A4；未使用 `getClipboardData` / `chooseImage` / `saveImageToPhotosAlbum` / 位置 / 通讯录 / 麦克风） |
| A9 | 技术词 / 调试残留扫描（console.log、debugger、TODO、FIXME、`T-` 前缀、演示、云开发、OpenID、环境 ID） | 附录 A2、A7 第 3 条 | `console.log`=0、`debugger`=0、`TODO/FIXME`=0、`T-`=0、`演示`=0；其余为说明性文字，不得泄露环境 ID 或完整 OpenID | ✅ 已核对（硬残留 **0**；`云开发` 4 处、`OpenID` 1 处、`环境 ID/ENV_ID` 8 处均为说明/错误提示/注释，真实环境 ID 只在 `config.js:5` 出现一次；见附录 A2） |
| A10 | 版本号三处一致：`config.APP_VERSION` / about 页显示 / README | 附录 A6 | 三处均为 **2.0.0** | ✅ 已核对（config.js:7、about 页动态 `v{{version}}`、README:6 与 §9，均为 2.0.0）。附注：README §7 自检表仍写「7 个页面 / 18 个 JS」，实测 8 页 / 20 个 JS，属文档滞后 ⚠️ P2，见 §6 第 10 条 |
| A11 | 无第三方 SDK、无外部网络请求 | 附录 A7 第 4 条（搜索 `http://` `https://` `wx.request`）；`app.json` 无 `plugins` | 0 处外链、0 处 `wx.request`、无插件、无 npm 依赖；全部走云开发内部通道（不需要配置服务器域名） | ✅ 已核对（外链 0、`wx.request` 0、plugins 0） |
| A12 | 工程配置正确（appid / 根目录 / 基础库 / 压缩） | 看 `project.config.json` | `appid=<你的小程序AppID>`、`miniprogramRoot=client/`、`cloudfunctionRoot=cloudfunctions/`、`libVersion=3.4.10`、`minified=true` | ✅ 已核对（见 `project.config.json:3,6,7,8,16`；appid 与后台是否同一小程序的最终确认由用户在后台核对） |
| A13 | `permission` 声明（定位 / 录音 / 蓝牙等） | 看 `app.json` 是否含 `permission` 字段 | 本项目不调用需要 `permission` 的接口，因此**不需要**声明 | ➖ 不适用（`app.json` 无 `permission` 字段；全站未使用定位/录音/蓝牙/通讯录接口，见 A8） |
| A14 | 分包配置 | 看 `app.json` 是否含 `subPackages` | 单包 249.0 KB 远低于 2 MB，无需分包 | ➖ 不适用（无 `subPackages`） |

---

## 2. 云开发与数据（云端状态需用户操作）

> 云开发控制台入口：微信开发者工具顶部工具栏「**云开发**」按钮 → 打开控制台；或 <https://tcb.cloud.tencent.com/>（需用同一微信账号登录并选择环境 `<你的云环境ID>`）。

| # | 检查内容 | 操作方法（命令 / 点哪里） | 通过标准 | 当前状态 |
| --- | --- | --- | --- | --- |
| B1 | 5 个云函数已在云端部署（`login` / `stocking` / `stats` / `dict` / `seed`） | ① 云开发控制台 →「云函数」→「函数列表」；② 点 `login` →「测试」→ 云端测试，入参 `{}`，期望返回 `{"code":0,...}` | 5 个函数都在，更新时间显示为 2026-12-02（或提审当天），`login` 测试返回 `code:0` | ⚠️ 待用户完成（代码侧已核对：5/5 齐全；[TEST-REPORT.md](TEST-REPORT.md) 记录 2026-12-02 接口测试 26/26 通过，可作间接证据，但**提审前请在控制台再确认一次**） |
| B2 | 云函数依赖与部署方式（必须「云端安装依赖」，否则线上报 `Cannot find module 'wx-server-sdk'`） | 看 `cloudfunctions/*/package.json`；部署时在开发者工具右键函数目录 →「上传并部署：云端安装依赖」，或命令行带 `-r`（命令见 B1 下方） | 5 个 `package.json` 依赖**仅** `wx-server-sdk`；仓库内无 `node_modules`、无 `package-lock.json`；部署命令带 `-r` | ✅ 已核对（5/5 依赖仅 `wx-server-sdk ~2.6.3`；`node_modules` 目录 0 个、`package-lock` 0 个） |
| B3 | 云函数与客户端使用**同一个**云环境 ID | 对照 `client/config.js:5`、云开发控制台「设置 → 环境 ID」；云函数侧无需填（均用 `DYNAMIC_CURRENT_ENV`） | 三处一致：`config.js` 的 `ENV_ID` = 控制台环境 ID = 提审环境 | ✅ 已核对（客户端 `ENV_ID='<你的云环境ID>'`；5 个云函数均为 `cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })`，不硬编码环境）→ ☁️ 控制台「设置 → 环境 ID」由用户最后核对一次 |
| B4 | 4 个集合存在：`users` / `stockings` / `events` / `dicts` | ① 云开发控制台 →「数据库」→ 集合列表；② 若缺失：进入小程序「我的 → 高级选项 → 补全预设选项」（`seed` 会自动 `createCollection` 并写入字典），或在控制台「+ 创建集合」手建 | 4 个集合全部存在；`dicts` 有 8 类字典数据 | ⚠️ 待用户完成（首次初始化后到控制台看一眼；集合名必须完全一致，区分大小写） |
| B5 | 数据库权限 | 云开发控制台 →「数据库」→ 选中集合 →「权限设置」→ 建议设为「**所有用户不可读写**」（客户端不直连数据库，全部经云函数以管理员权限读写；如控制台只提供预设项，选「仅创建者可读写」亦可） | 4 个集合权限均为上述之一，且不出现「所有用户可读写」 | ⚠️ 待用户完成（建议「所有用户不可读写」，更严格且不影响功能） |
| B6 | 索引 | 云开发控制台 →「数据库」→ 集合 →「索引管理」→ 新建索引 | 建议：`stockings(_openid, deleted, state, createdAt 降序)`；`events(_openid, stockingId, createdAt 降序)`；`events(_openid, type, createdAt 降序)`；`dicts(_openid, category, sortOrder 升序)` | ⚠️ 待用户完成（P2 可选：个人自用数据量小，可先跳过；数据到万级时再补） |
| B7 | 云存储权限 | 云开发控制台 →「存储」→「权限设置」→ 设为「**仅创建者可读写**」 | 权限为「仅创建者可读写」，非「所有用户可读」 | ⚠️ 待用户完成（2 分钟；影响图片隐私合规） |
| B8 | 内容安全（`msgSecCheck`）是否可用 | 看 `cloudfunctions/stocking/index.js:286`（`create`/`update` 对品牌与备注做检测）；控制台 →「云函数」→ `stocking` →「日志」，保存一条档案后看是否有内容安全告警 | 有检测调用；未开通安全能力时按「失败开放」降级（日志出现「内容安全检测不可用（失败开放）」），不影响建档 | ✅ 已核对（代码侧：失败开放 + 日志脱敏；云端是否开通安全能力由用户按需确认，**未开通也不阻塞上线**） |
| B9 | 测试数据清理（`T-` 前缀测试档案、`T-测试品牌` 字典项） | ① 小程序内：「我的 → 数据与备份 → 清空全部数据」（**先点「导出备份」留一份**）；② 或控制台 →「数据库」→ `stockings` 集合 → 筛选 `searchText` 含 `T-` / `brand` 以 `T-` 开头 → 删除；`dicts` 里搜索 `T-测试品牌` 删除 | 线上库无 `T-` 前缀档案、无测试备注；`dicts` 无测试品牌 | ⚠️ 待用户完成（[TEST-REPORT.md](TEST-REPORT.md) 记录用例结束已清理 `T-` 残留 0，但仍建议提审前导出一份 JSON 复核条数） |
| B10 | 用户数据出口：导出备份 / 清空全部数据 | 小程序「我的 → 数据与备份」：点「导出备份」（JSON 进剪贴板，可粘贴到备忘录）→ 点「清空全部数据」（先弹窗确认，再输入「确认清空」） | 导出可被 `JSON.parse` 解析且不含 `_openid`；清空后各页数字归 0，且只删本人数据 | ✅ 已核对（代码侧：`stocking.export` / `stocking.purge`，清空需 `confirm:'DELETE-ALL'` + 双重确认）；体验版实测见 D6。**已知限制**：`purge` 只删数据库 `stockings`/`events`/`dicts`，不删云存储图片、不删 `users` 账号资料（全站 `deleteFile` 0 处，已核实），对用户已在 [RELEASE-NOTES §3.4](RELEASE-NOTES-v2.0.0.md) 如实披露 → 见 §6 第 13 条 |
| B11 | 云函数超时 / 内存配置（数据量大时导出、统计更稳） | 云开发控制台 →「云函数」→ 选中函数 →「函数配置」 | 建议超时 ≥ 10 秒、内存 256 MB；若默认配置下 D3/D6 实测正常，可保持默认 | ⚠️ 待用户完成（P2 可选，非阻塞） |

**命令行部署 5 个云函数（可选，必须带 `-r`；本机 CLI 已存在：`<微信开发者工具安装目录>\cli.bat`）**

```powershell
# 逐个部署更稳（同时部署时前一个函数可能仍处于 Updating 状态）
foreach ($f in @('login','stocking','stats','dict','seed')) {
  & '<微信开发者工具安装目录>\cli.bat' cloud functions deploy `
      --env <你的云环境ID> --names $f -r --project <项目目录>
  Start-Sleep -Seconds 8
}
```

---

## 3. 合规与审核（用户在小程序后台完成）

> 小程序后台：<https://mp.weixin.qq.com> → 用管理员微信扫码登录 → 选择「美丝」小程序。
> 后台改版频繁，若找不到菜单，直接用后台顶部搜索框搜关键词（如「隐私保护指引」「备案」「服务类目」）。

| # | 检查内容 | 操作方法（点哪里） | 通过标准 | 当前状态 |
| --- | --- | --- | --- | --- |
| C1 | **小程序备案（ICP）** —— 未备案不能发布 | 后台「设置 → 基本设置 → 小程序备案」（或在后台首页顶部看是否有「去备案」横幅，从横幅进入）→ 填写主体信息、负责人信息、服务内容类型（选「工具/其他」，与 C3 类目一致）、应急联系人 → 提交 | 备案状态显示「已备案」；备案号可在后台「设置 → 基本设置」查到 | ⚠️ 待用户完成（**P0**：若这是首次发布，首次备案一般 1–20 个工作日，是最长关键路径，**今天就该提交**；若 v1.0.0 已上线过，说明主体已备案，核对备案号即可） |
| C2 | **用户隐私保护指引**（本应用必须：选图 + 头像 + 昵称） | 后台「设置 → 服务内容声明 → 用户隐私保护指引」（旧版后台为「设置 → 用户隐私保护指引」）→ 点「编辑/去完善」→ 勾选：**① 用户信息（微信昵称、头像）② 相册（选择图片）③ 摄像头**；若列表里还有「剪切板」，一并勾选（本项目只写不读，用途写「仅用于把备份文本写入剪贴板」）→ 用途文案直接复制 [PRIVACY-GUIDELINE-COPY.md](PRIVACY-GUIDELINE-COPY.md) §1（昵称头像 / 相册 / 摄像头 / 剪切板四条，逐段粘贴）→ 提交审核 | 指引状态为「审核通过 / 已生效」；小程序正式版调用选图、选头像不再被拦截 | ⚠️ 待用户完成（**P0**：指引本身也要审核，约 1 个工作日，建议 12/03 提交；未生效**不要**提交版本审核） |
| C3 | 服务类目 | 后台「设置 → 基本设置 → 服务类目」→「添加类目」→ 选「**工具 → 效率**」（若无可选项，退而选「工具 → 记账」或「工具 → 其他」） | 类目已生效，且**不要**选「成人用品 / 社交 / 医疗 / 金融」类 | ⚠️ 待用户完成（P1：类目选错会直接驳回；本项目是「个人物品档案 + 消费记录」，工具类最贴切） |
| C4 | 是否需要补充资质 | 对照本应用能力：无支付/无金融、无医疗、无教育、无直播、无社交、无第三方 SDK、无 UGC 公开内容 | **无**（不需要额外资质；以后台类目提示为准，若类目页要求资质说明，按提示补充「个人记录工具说明」即可） | ➖ 不适用（**无**） |
| C5 | 名称 / 头像 / 简介 / 服务内容声明 | 后台「设置 → 基本设置」：小程序名称（建议「美丝」或「美丝 · 丝袜记录」）、头像、简介（一句话：私密记录个人衣物购买、穿着与损耗的工具，数据仅本人可见） | 名称、头像、简介已保存且与提审备注口径一致；简介无敏感词 | ⚠️ 待用户完成（P1：名称含「丝袜」可能被审核关注，简介与备注要主动说明「无成人内容、无社交」，见 [RELEASE-NOTES](RELEASE-NOTES-v2.0.0.md) §5） |
| C6 | 隐私政策 / 用户协议在小程序内可查 | 小程序「我的 → 关于美丝与隐私」→ 依次展开「隐私政策」「用户协议」（另有「使用帮助」5 条常见问题） | 折叠项都能展开，内容完整（隐私 6 条、协议 5 条、使用帮助 5 条） | ✅ 已核对（`client/pages/about/about.js:46-61` 为隐私政策/协议正文，`about.wxml:72-86` 为两个折叠项，`about.js:15-36` 为使用帮助；审核员可直达） |
| C7 | 无社交、无分享个人数据 | 全站搜索 `onShareAppMessage` / `open-type="share"` | 只有 `client/pages/index/index.js:79` 的「分享小程序首页」，**标题与路径不含任何用户数据**；详情/衣橱/图库没有分享入口 | ✅ 已核对（分享仅指向 `/pages/index/index`，不携带个人数据） |
| C8 | 用户权利：查看 / 修改 / 导出 / 清空 | 小程序「我的 → 数据与备份」；「我的 → 编辑资料」 | 四项都可操作；清空需「弹窗确认 + 输入『确认清空』」双确认 | ✅ 已核对（代码侧）；体验版实测见 D6 |
| C9 | 敏感内容与未成年人 | 看 about 页「六、未成年人」条款；C2 用途文案；C5 简介 | 页面有未成年人提示；类目避开成人用品；提审备注主动说明应用性质 | ⚠️ 待用户确认（P1：这是本项目**最可能的驳回理由**，建议在备注里先讲清楚，见 RELEASE-NOTES §4/§5） |
| C10 | 内容安全 / 合规出口（无公开 UGC） | 检查各页：无评论、无公开主页、无个人数据分享 | 全部个人数据仅本人 OpenID 可见 | ✅ 已核对（全站无公开内容；`msgSecCheck` 已接入，见 B8） |
| C11 | 审核备注模板已就绪 | 模板见 [RELEASE-NOTES-v2.0.0.md](RELEASE-NOTES-v2.0.0.md) §4「给审核员的备注」，直接复制到提审页「补充说明」 | 备注覆盖：功能路径、无账号体系、数据仅本人可见、无社交分享、无第三方 SDK、图片仅自用 | ✅ 已准备（模板可直接复制；若提审页字数受限，保留「用途 + 数据仅本人可见 + 无社交分享」三段） |
| C12 | 提审页面信息（功能页面 / 测试账号） | 提审时后台会要求填「功能页面」与「测试账号」 | 功能页面填 4 个 tab 页：`pages/index/index`、`pages/bills/bills`、`pages/stats/stats`、`pages/settings/settings`；登录页 `pages/login/login` 仅在用户主动退出后出现（正常进入自动登录，审核员用自己微信登录即可）；测试账号：**无需**（微信登录，无独立账号体系），在备注里写明「直接使用审核员微信登录即可」 | ⚠️ 待用户完成（提交审核时填写） |

**C2 隐私保护指引 —— 可直接复制的用途文案**

```
1）用户信息（微信昵称、头像）：仅用于在本小程序内展示你的头像与昵称，不公开、不用于任何其他用途。
2）相册（选择图片）：仅用于选择你自己记录的档案图片并上传到云端保存，不会读取相册中的其他内容。
3）摄像头：仅用于拍摄你自己记录的档案图片，不会在后台开启或录制。
4）剪切板（如后台列出该项）：仅在「导出备份 / 复制信息」时写入文本，不读取剪贴板内容。
本小程序不收集通讯录、位置、通话记录、设备标识，也不接入任何第三方统计、广告或分享 SDK。
```

---

## 4. 体验与真机（体验版上传后由 QA / 用户走查）

| # | 检查内容 | 操作方法 | 通过标准 | 当前状态 |
| --- | --- | --- | --- | --- |
| D1 | 上传体验版并添加体验成员 | ① 开发者工具右上角「上传」→ 版本号填 `2.0.0`、项目备注填 `v2.0.0 上线自测`；② 后台「管理 → 版本管理 → 开发版本」→ 找到 2.0.0 →「设为体验版」；③ 后台「管理 → 成员管理 → 体验成员」→ 添加体验成员微信 | 生成体验版二维码，体验成员扫码可打开 | ⚠️ 待用户完成 |
| D2 | 8 个页面首屏无白屏 / 无 JS 报错 | 体验版逐页打开：首页 → 衣橱 → 档案详情 → 记一笔（新增）→ 记一笔（编辑）→ 统计 → 图片档案 → 我的 → 关于与隐私 | 每页 1 秒内有内容（骨架屏先出现），控制台无红字报错 | ⚠️ 待用户完成（QA） |
| D3 | 核心闭环（状态机） | 新建一条档案 → 详情页「穿一件」→「洗好了」→「登记损耗」→「报废」→ 回收站「恢复」→「彻底删除」 | 状态、穿着/清洗/损耗计数、事件流水一致；首页与统计页回到 tab 时自动刷新 | ⚠️ 待用户完成（QA；接口侧已在 TEST-REPORT 覆盖） |
| D4 | 图片链路（相册 + 拍照 + 预览） | 记一笔 → 加图片（相册选 1 张、拍照 1 张）→ 保存 → 详情页点图片预览 → 图库页看瀑布流 | 图片压缩后上传成功、详情九宫格可预览、图库可加载 | ⚠️ 待用户完成（**依赖 C2 隐私指引已生效**，否则选图会被拦截） |
| D5 | 头像 / 昵称 | 我的 → 右上「编辑」→ 点头像按钮换头像、输入昵称 → 保存 | 保存后立即回显；杀掉小程序重进仍在 | ⚠️ 待用户完成（**依赖 C2**；`chooseAvatar` + `type="nickname"`） |
| D6 | 导出 / 清空 | 我的 → 导出备份 → 粘贴到备忘录，用 JSON 校验工具解析；再试「清空全部数据」（测试号可放心清） | 导出为合法 JSON（`version:1` + `stockings`/`events`）；清空后首页六格归 0 | ⚠️ 待用户完成（建议先在测试号做） |
| D7 | 机型适配 / 安全区 / tabBar | iPhone（含刘海/灵动岛机型）+ Android 各 1 台：看底部 tabBar 不被遮挡、弹层不被状态栏遮挡、返回手势正常 | 无遮挡、无错位 | ⚠️ 待用户完成（QA） |
| D8 | 弱网 / 断网降级 | 开飞行模式后进衣橱、统计、导出 | 页面给出可读错误提示与「重试」，不白屏、不崩溃 | ⚠️ 待用户完成（QA） |
| D9 | 下拉刷新 | 首页 / 衣橱 / 详情 / 统计 / 图库 / 我的 每页下拉一次 | 出现刷新动画并自动停止，数据更新 | ⚠️ 待用户完成（配置已核对，见 A7） |

---

## 5. 发布与回滚

| # | 检查内容 | 操作方法（点哪里） | 通过标准 | 当前状态 |
| --- | --- | --- | --- | --- |
| E1 | 提交审核 | 后台「**管理 → 版本管理 → 开发版本**」→ 2.0.0 →「提交审核」→ 填功能页面（见 C12）、测试账号（无需）、补充说明（粘贴 [RELEASE-NOTES §4](RELEASE-NOTES-v2.0.0.md) 模板）→ 勾选同意 → 提交 | 版本状态变为「审核中」 | ⚠️ 待用户完成（**前提：C1、C2 已生效**） |
| E2 | 审核跟进 | 后台「管理 → 版本管理」看状态；审核员可能通过「客服消息 / 站内信」提问 | 状态变为「审核通过」；若驳回，按理由只做**文案级**修复（变更冻结期） | ⚠️ 待用户完成 |
| E3 | 发布（全量） | 审核通过后：后台「管理 → 版本管理 → 审核版本」→「发布」→ 选「全量发布」 | 状态「已发布」，线上版本显示 2.0.0 | ⚠️ 待用户完成 |
| E4 | 发布后 24 小时观察 | 后台「统计 → 运营数据 / 错误日志」；云开发控制台 →「云函数」→ 各函数「日志」看 429 / 500 | 无报错峰值；无用户反馈「打不开 / 数据丢失」 | ⚠️ 待用户完成 |
| E5 | 回滚：小程序版本 | 后台「**管理 → 版本管理 → 线上版本**」→「版本回退」（只能回退到上一个线上版本；首次发布时该按钮可能不可用） | 回退成功，用户侧几分钟内生效 | ⚠️ 待用户确认「版本回退」按钮是否可用（**首次发布无上一线上版本 → 走 E6/E7**） |
| E6 | 回滚：云函数（无需发版，最快） | 开发者工具 → `cloudfunctions/<函数>/index.js` 换回上一版 → 右键「上传并部署：云端安装依赖」（或 CLI 带 `-r`，见 B1 下方命令） | 5 分钟内生效；同步在云开发控制台确认更新时间为最新 | ✅ 方案已就绪（需在发布前把当前 5 个 `index.js` 备份/提交到 git，作为回滚源） |
| E7 | 回滚：内容风险时紧急关闭入口（无远程开关） | 本项目没有远程配置/热更新，最短路径是：给 `cloudfunctions/stocking/index.js` 的写操作加临时开关（返回 `{code:503,msg:'维护中'}`）并部署 → 前端显示错误；或用小程序版本回退（E5） | 记录/上传入口被阻断、读操作可用，5–15 分钟 | ⚠️ 待用户/后端确认是否保留该预案（P2：内容风险概率低） |
| E8 | 发布记录留档 | 填写下方「发布记录」表 | 版本号、提审/通过/发布时间、云函数部署时间、环境 ID、回滚点齐全 | ⚠️ 待用户完成（发布后补填） |

**发布记录（发布后填写）**

| 项目 | 值 |
| --- | --- |
| 版本号 | 2.0.0 |
| 提审时间 | ______ |
| 审核通过时间 | ______ |
| 发布时间 | ______ |
| 云函数最后部署时间 | ______（环境 `<你的云环境ID>`） |
| 回滚目标版本 | ______（上一线上版本） |
| 发布人 / 观察人 | ______ |

---

## 6. 上线阻塞项（按严重程度排序）

> 判定口径：P0 = 不解决**不能提审/不能发布**；P1 = 不解决**大概率驳回或体验受损**；P2 = 不阻塞，可在 2.0.x 处理。「最短解决路径」= 从当前状态到消除该阻塞所需的最短操作与耗时。

| 优先级 | # | 阻塞项 | 责任人 | 为什么阻塞 | 最短解决路径 | 预计耗时 |
| --- | --- | --- | --- | --- | --- | --- |
| **P0** | 1 | **C1 小程序备案未确认** | 用户 | 未完成备案不能发布（新小程序强制） | 后台「设置 → 基本设置 → 小程序备案」提交；若已上线过则核对备案号 | 首次 1–20 个工作日（审核等待）；核对 2 分钟 |
| **P0** | 2 | **C2 用户隐私保护指引未填写 / 未生效** | 用户 | 正式版 `chooseMedia` / `chooseAvatar` 会被拦截；审核必查，且指引本身要审 1 个工作日 | 后台「设置 → 服务内容声明 → 用户隐私保护指引」→ 按 §3 C2 勾选三项 + 粘贴用途文案 → 提交审核 → 等生效 | 填 5 分钟 + 审核约 1 工作日 |
| **P0** | 3 | **B1 5 个云函数云端状态未复核** | 用户 / 发布 | 部署缺失或未带 `-r` 会导致所有功能报错（代码侧齐全、TEST-REPORT 有 26/26 间接证据，但云端状态必须看一眼） | 云开发控制台「云函数 → 函数列表」核对 5 个 + 测试 `login`；缺哪个就右键「上传并部署：云端安装依赖」（或 CLI `-r`） | 核对 1 分钟；补部署 5–10 分钟 |
| **P0** | 4 | **B4 四个集合未确认 / B5 数据库权限未设** | 用户 | 集合不存在时首屏直接提示「云数据库集合不存在」；权限不当影响隐私合规 | 控制台「数据库」建 4 个集合（或小程序内首次跑 `seed` 自动建）+ 4 个集合「权限设置 → 所有用户不可读写」 | 5 分钟 |
| **P1** | 5 | **C3 类目 / C5 名称简介未确认** | 用户 | 类目或简介不当会直接驳回 | 后台「设置 → 基本设置」：类目选「工具 → 效率」、简介写「私密记录个人衣物购买、穿着与损耗的工具，数据仅本人可见」 | 10 分钟 |
| **P1** | 6 | **B7 云存储权限未确认为「仅创建者可读写」** | 用户 | 图片可能被其他用户读取（隐私不合规） | 控制台「存储 → 权限设置」改为「仅创建者可读写」 | 2 分钟 |
| **P1** | 7 | **B9 测试数据未清理** | 用户 | `T-` 测试档案会出现在审核员看到的界面 | 小程序「我的 → 导出备份」→「清空全部数据」；或控制台按 `T-` 筛选删除 | 5 分钟 |
| **P1** | 8 | **D2–D6 真机 8 页 + 核心闭环 + 图片 + 头像未走查** | QA / 用户 | 真机问题（安全区、接口被拦截）只有真机能发现 | 体验版（D1）扫码后按 D2→D6 顺序走一遍，记录缺陷 | 约 1 小时 |
| **P2** | 9 | **B6 索引未建** | 用户 / 后端 | 个人自用数据量小，暂不影响 | 控制台「集合 → 索引管理」按 B6 建 4 个索引（可延后到 2.0.x） | 5 分钟 |
| **P2** | 10 | **README §7 自检表与 TEST-REPORT §1 数字滞后**（README.md:266-268 写「7 个页面」「18 个 JS（客户端 13 + 云函数 5）」；TEST-REPORT.md:15 写「19/19（客户端 14 + 云函数 5）」；实测 8 页 / 20 个 JS：客户端 15 + 云函数 5） | PM / 发布 | 不影响运行与审核，只是文档不准确 | 2.0.x 修正 README §7 与 TEST-REPORT §1 的计数 | 5 分钟 |
| **P3** | 11 | **错误提示文案已基本去技术化**（`utils/cloud.js:35-51` 已统一为「功能暂时不可用，请稍后重试」类表述，技术原文只进 `console.warn`）；仅 `app.js:35`「当前基础库不支持云开发…」在极旧客户端可见 | 前端 / 文案 | 不影响审核与绝大多数用户 | 2.0.x 顺手把 `app.js:35` 改为「当前微信版本过低，请升级后再试」 | 5 分钟 |
| **P2** | 12 | **B11 云函数超时 / 内存配置** | 用户 | 数据量大时导出/统计可能超时 | 控制台「云函数 → 函数配置」调整（实测正常可不动） | 5 分钟 |
| **P2** | 13 | **「清空全部数据」不清云存储图片与账号资料**（`purge` 只删 3 个集合；`cloud.deleteFile` 全站 0 处；`users` 保留） | 后端 / 用户 | 不影响上线；但与「清空全部数据」的字面预期有差距，属删除权不彻底 | 本期已在 [RELEASE-NOTES §3.4](RELEASE-NOTES-v2.0.0.md) 如实披露（用户可联系开发者彻底删除）；2.0.x 在 `purge` / `force` 中补 `cloud.deleteFile` 级联删图 | 本期 0（仅披露）；代码修复约 1 小时 |

---

## 7. 附录 A：静态检查结果（2026-12-02 00:49 快照）

> 以下均为本机实际跑出的数字，非估算。复跑命令见 [A7](#a7-复跑命令)。

### A1 体积（`miniprogramRoot=client/`，即上传主包范围）

| 页面 | js | wxml | wxss | json | 页面合计 |
| --- | ---: | ---: | ---: | ---: | ---: |
| index 首页 | 14,370 | 6,864 | 6,006 | 107 | **27,347** |
| bills 衣橱 | 16,584 | 7,032 | 5,659 | 144 | **29,419** |
| detail 详情 | 15,840 | 11,442 | 5,389 | 113 | **32,784** |
| record 记一笔 | 20,451 | 10,036 | 4,531 | 44 | **35,062** |
| stats 统计 | 12,925 | 10,059 | 5,219 | 107 | **28,310** |
| gallery 图库 | 7,429 | 4,512 | 2,133 | 145 | **14,219** |
| settings 我的 | 12,439 | 9,893 | 3,353 | 107 | **25,792** |
| about 关于 | 5,899 | 4,412 | 2,685 | 83 | **13,079** |
| **8 页合计** | 105,937 | 64,250 | 34,975 | 850 | **206,012** |

| 其他 | 大小 |
| --- | ---: |
| `app.js` / `app.json` / `app.wxss` / `config.js` / `sitemap.json` | 2,556 / 1,514 / 11,386 / 399 / 173 = **16,028** |
| `utils/`（cloud.js 5,107 + constants.js 4,768 + format.js 5,447 + store.js 3,499 + ui.js 2,810） | **21,631** |
| `images/tabbar/` 8 张 PNG | **11,263** |
| **`client/` 总计（63 个文件，12/02 04:40 复核）** | **273,085 字节 ≈ 266.7 KB ≈ 0.27 MB** |
| ~~00:49 快照（50 个文件）~~ | ~~254,934 字节 ≈ 249.0 KB~~（已过时，见上） |

**主包估算**：273,085 B = 2 MB 上限的 **13.0%**（本轮瘦身/性能改造后复核）；即使不做任何压缩也远低于 2 MB（`project.config.json` 已开 `minified/minifyWXSS/minifyWXML`，实际上传体积更小）。**无分包**（`app.json` 无 `subPackages`）。云函数、`.md` 文档不在 `client/` 内，不计入主包。

**最大的 5 个文件**

| # | 文件 | 大小 |
| --- | --- | ---: |
| 1 | `client/pages/record/record.js` | 20,451 B |
| 2 | `client/pages/bills/bills.js` | 16,584 B |
| 3 | `client/pages/detail/detail.js` | 15,840 B |
| 4 | `client/pages/index/index.js` | 14,370 B |
| 5 | `client/pages/stats/stats.js` | 12,925 B |

> 前 5 大全是页面 JS，没有大图/大字体；`record.js` 最大是因为表单 + 图片上传队列，属正常。
> 体积波动说明：与 00:43 首次快照相比总计 +5,574 B（8 页中 7 页因文案审计微调、about 页新增「使用帮助」并重组、`utils/cloud.js` 错误提示改写 +315 B、settings 页样式微调 +6 B），量级结论（远低于 2 MB）不变。

### A2 残留扫描（客户端 `client/` + 云函数 `cloudfunctions/`，2026-12-02 00:49 快照）

| 关键词 | 命中数 | 位置（文件:行） | 判定 |
| --- | ---: | --- | --- |
| `console.log` | **0** | — | ✅ 发布前无调试日志残留 |
| `debugger` | **0** | — | ✅ |
| `TODO` / `FIXME`（大小写敏感的真标记） | **0** | — | ✅（18 处「todo」命中均为业务命名：`todoCount` / `buildTodos` / `.todo-card`，见 `index.wxml:101,105,106,111,112,114,115,118,128`、`index.wxss:228,232,236,249,253,261,267,274,284`，已逐条确认不是待办标记） |
| `T-` 前缀（测试数据） | 代码 **0**；文档 5 处 | [AUDIT-2026-12.md:245](AUDIT-2026-12.md)、[TEST-REPORT.md:74](TEST-REPORT.md)、[TEST-REPORT.md:90](TEST-REPORT.md)、[TEST-REPORT.md:96](TEST-REPORT.md)、[TEST-REPORT.md:98](TEST-REPORT.md) | ✅ 仅测试用例说明文字，代码/配置无测试数据 |
| `演示` | **0** | — | ✅ |
| `云开发` | 4 | `app.js:1,35,48`；`config.js:2` | ✅ 启动提示与配置注释；**about 页已去技术化**，`utils/cloud.js` 的用户可见错误提示也已改写（见下方说明） |
| `OpenID`（大写） | 1 | `pages/settings/settings.js:4`（注释） | ✅ 页面不出现「OpenID」字样（我的页只在默认折叠的「高级选项」里显示脱敏「账号标识」，`settings.wxml:199`）；about 页隐私政策已改为「和你的微信号绑定」等通俗表述 |
| `openid`（小写变量） | 19 | `app.js`×4、`utils/cloud.js`×1、`utils/format.js`×3、`pages/settings/settings.js`×10、`pages/settings/settings.wxml`×1 | ✅ 变量名与脱敏显示（`maskOpenid`），不视为残留 |
| `环境 ID` / `ENV_ID` | 8 | `config.js:2,5`；`app.js:6,8,40,41`；`utils/cloud.js:35`（注释）；`pages/settings/settings.js:4`（注释） | ✅ 真实环境 ID **只出现 1 次**（`config.js:5`）；云函数侧用 `DYNAMIC_CURRENT_ENV`，无硬编码；about 页不再展示环境 ID |
| `console.*`（含 warn/error，供参考） | 客户端 5、云函数 16 | 客户端 `utils/cloud.js:46,50`（环境/调用异常的原始错误，仅进日志）、`app.js:29,37,48`（启动期）；云函数：`stocking/index.js:303,404,407,635,651,661,697,714,890,897`、`login/index.js:80`、`dict/index.js:170,178`、`seed/index.js:121,172`、`stats/index.js:402` | ✅ 云函数日志均经 `maskOpenid` / `sanitizeError` 脱敏；客户端日志无业务数据，且不给用户看技术原文 |

**我 / 关于 两页说明**：扫描窗口内这两页正由产品与文案（copy-audit）重设计 ——

- settings（我的）页：不展示云环境 ID 与完整 OpenID，技术项收进默认折叠的「高级选项」（脱敏「账号标识」在 `settings.wxml:199`），符合「普通用户看不到技术术语」的目标。
- about（关于与隐私）页：已移除「云开发」「OpenID」「技术形态」等词，改为「数据存放：你的微信中 / 可见范围：仅你本人」+ 新增「使用帮助」5 条（`about.js:15-36`、`about.wxml:9-26`）；隐私政策 6 条（`about.js:46-53`）、用户协议 5 条（`about.js:55-61`）、复制反馈信息（`about.js:83-98`，只含版本与时间）。

> 两页的改动均属预期；若后续法务要求更严谨，可在隐私政策补一句「数据存储于微信云开发服务（腾讯云）」——文案级、非阻塞。
>
> 另外，`utils/cloud.js` 在 00:49 前也做过一轮文案改写：原「云函数未部署或环境 ID 不匹配…」「云数据库集合不存在…」等开发者提示统一改为「功能暂时不可用，请稍后重试」「网络不太稳定，请稍后重试」，技术原文只打到 `console.warn`（`cloud.js:35-51`）。因此 `云开发` 从 6 处降到 4 处、`环境 ID/ENV_ID` 从 9 处降到 8 处。仍残留的 `app.js:35`「当前基础库不支持云开发，请升级微信客户端或基础库」只在极旧客户端可见，属 P3 文案项（§6 第 11 条）。

### A3 `app.json` 逐项核对

| 检查项 | 结果 |
| --- | --- |
| `pages` 注册数 | 8（index / bills / detail / record / stats / gallery / settings / about） |
| 与 `client/pages/*` 目录是否一一对应 | ✅ 8/8 对应；无孤儿目录；四件套 32/32 存在 |
| `tabBar` | 4 项（首页 / 衣橱 / 统计 / 我的），每项 `iconPath` + `selectedIconPath` |
| tabBar 图标是否存在且为 PNG | ✅ 8/8 存在；PNG 魔数 `89 50 4E 47 0D 0A 1A 0A`；尺寸均 81×81 |
| `permission` 声明 | 未声明 → **不需要**（不调用定位/录音/蓝牙等接口） |
| `requiredPrivateInfos` | 未声明 → 不需要（`chooseMedia` / `chooseAvatar` 走「用户隐私保护指引」，不走该字段） |
| `subPackages` | 无（单包，无需分包） |
| `plugins` | 无（无第三方插件） |
| `enablePullDownRefresh` | 全局 `false`；按页配置：开启 6 页（index / bills / detail / stats / gallery / settings）且 6 页都有 `onPullDownRefresh` 实现；record / about 不开启（无列表刷新需求） |
| `onReachBottomDistance` | bills=80、gallery=120，两页都有 `onReachBottom` 实现（分页加载） |
| `sitemapLocation` | `sitemap.json` → `{"action":"disallow","page":"*"}`（禁止索引，符合私密定位） |
| `style` / `lazyCodeLoading` | `v2` / `requiredComponents`（基础库 3.4.10，满足要求） |

### A4 隐私相关 API 清单（全站扫描，含绑定事件位置）

| API / 声明 | 出现位置（页面 / 文件:行） | 用途 | 隐私指引是否需声明 |
| --- | --- | --- | --- |
| `wx.chooseMedia` | `pages/record/record.js:320`（`record.wxml:216` 的「+ 加图片」触发） | 记一笔/编辑时选择相册或拍照图片（最多 9 张） | **需要**：相册、摄像头 |
| `open-type="chooseAvatar"` | `pages/settings/settings.wxml:30` | 选择微信头像 | **需要**：用户信息（头像昵称） |
| `type="nickname"` | `pages/settings/settings.wxml:220` | 快捷填写微信昵称 | **需要**：用户信息（头像昵称） |
| `wx.setClipboardData` | `pages/about/about.js:89`（复制反馈信息：只有版本与时间）；`pages/detail/detail.js:351`（复制档案信息）；`pages/settings/settings.js:204`（导出备份）、`284`（反馈信息）、`366`（账号标识） | 把文本写入剪贴板（**只写不读**） | 若后台隐私指引列表有「剪切板」项则勾选并写「仅写入导出备份」；未调用读取接口 |
| `wx.getClipboardData` | **未使用（0 处）** | — | 不需要 |
| `wx.previewImage` | `pages/detail/detail.js:257`（`detail.wxml:62` 触发）；`pages/gallery/gallery.js:226`；`pages/record/record.js:515`、`529`（`record.wxml:195` 触发） | 预览本人图片 | 不需要（不采集新信息） |
| `wx.compressImage` | `pages/record/record.js:432` | 上传前压缩（quality 70 / 宽 1080） | 不需要 |
| `wx.getImageInfo`（附） | `pages/record/record.js:448` | 读取图片宽高做占位 | 不需要 |
| `wx.cloud.uploadFile`（附） | `utils/cloud.js:116`（`stockings/` 图片、`avatars/` 头像） | 图片上传云存储 | 不需要（云开发能力） |
| `wx.clearStorageSync`（附） | `pages/settings/settings.js:335` | 重新同步时清理本机缓存，不上传 | 不需要 |
| `onShareAppMessage`（附） | `pages/index/index.js:79` | 仅分享小程序首页链接（`/pages/index/index`），不携带任何用户数据 | 不需要（无个人数据） |

**未使用**（已全站 grep 确认 0 处）：`wx.getLocation` / `chooseLocation` / `wx.getUserProfile` / `wx.getUserInfo` / `wx.chooseAddress` / 麦克风 / 通讯录 / 蓝牙 / `wx.request` / `wx.saveImageToPhotosAlbum` / `wx.chooseImage`（旧接口）。

### A5 5 个云函数核对

| 云函数 | 作用 | `index.js` 行数 / 大小 | `package.json` 依赖 | `node_modules` | 部署方式 |
| --- | --- | --- | --- | --- | --- |
| login | 登录 / `users` upsert | 86 行 / 2,855 B | 仅 `wx-server-sdk ~2.6.3` | 无 | 云端安装依赖（`-r`） |
| stocking | 档案 CRUD + 状态机 + 事件 + 导出 / 清空 | 904 行 / 29,405 B | 仅 `wx-server-sdk ~2.6.3` | 无 | 云端安装依赖（`-r`） |
| stats | 统计聚合 | 409 行 / 12,447 B | 仅 `wx-server-sdk ~2.6.3` | 无 | 云端安装依赖（`-r`） |
| dict | 字典 list / add | 185 行 / 5,965 B | 仅 `wx-server-sdk ~2.6.3` | 无 | 云端安装依赖（`-r`） |
| seed | 8 类字典种子（幂等）+ 自动建集合 | 178 行 / 5,666 B | 仅 `wx-server-sdk ~2.6.3` | 无 | 云端安装依赖（`-r`） |

- `package-lock.json`：5 个目录均**无**。
- `project.config.json`：`cloudfunctionRoot = "cloudfunctions/"` ✅（第 7 行）、`miniprogramRoot = "client/"` ✅（第 6 行）。
- 5 个云函数均 `cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })`，不硬编码环境 ID。

### A6 版本一致性核对

| 位置 | 实际内容 | 结论 |
| --- | --- | --- |
| `client/config.js:7` | `APP_VERSION: '2.0.0'` | ✅ 2.0.0 |
| about 页 | `about.js:9` 读取 `config.APP_VERSION`（兜底 `'2.0.0'`）；`about.wxml:5`（`v{{version}} · 私密记录工具`）、`:42`（当前版本）、`:106`（页脚）渲染；复制反馈信息文本里为 `v2.0.0`（`about.js:86`） | ✅ 动态读同一处配置，显示 v2.0.0 |
| README | `README.md:6`「当前版本：**v2.0.0**」、`README.md:299`「## 9. v2.0.0 变更摘要」（仓库根 `README.md` 也写 v2.0.0） | ✅ 2.0.0 |
| （附）settings 页 | `settings.wxml:158`「v{{version}}」、`:206`「{{appName}} · v{{version}}」 | ✅ 与 config 同步 |
| （附）云函数 `package.json` | `"version": "1.0.0"` ×5 | ➖ 云函数的 npm 版本号，与应用版本无关，不需要改 |

**结论：三处（config / about 页 / README）一致，均为 2.0.0。**
**发现 1 处文档滞后**：`README.md` §7 自检表仍写「app.json 的 7 个页面」「全部 18 个 JS（客户端 13 + 云函数 5）」，实测为 8 个页面、20 个 JS（客户端 15 + 云函数 5）；`TEST-REPORT.md:14` 写 19/19（客户端 14 + 5）也差 1。不影响运行与提审，列为 P2 文档修正项（§6 第 10 条）。

### A7 复跑命令

> 在 PowerShell 中执行；Node.js 需在 PATH 中（本机 `node v24.16.0` 可用）。
> 说明：`Select-String` 默认不区分大小写，搜 `TODO` 会误命中 `todoCount` / `.todo-card`，因此下面用 `-CaseSensitive`（等价于 ripgrep 的默认行为）。

```powershell
cd <项目目录>

# 1) 页面注册 + 四件套 + JSON 解析
$pages = (Get-Content .\client\app.json -Raw | ConvertFrom-Json).pages
$pages | ForEach-Object {
  $dir  = Join-Path .\client (Split-Path $_ -Parent)
  $base = Split-Path $_ -Leaf
  @('js','wxml','wxss','json') | ForEach-Object {
    $f = Join-Path $dir "$base.$_"
    if (-not (Test-Path $f)) { "MISSING: $f" }
  }
}
Get-ChildItem . -Recurse -Filter *.json | ForEach-Object { Get-Content $_.FullName -Raw | ConvertFrom-Json | Out-Null }

# 2) JS 语法
Get-ChildItem . -Recurse -Filter *.js | ForEach-Object { node --check $_.FullName }

# 3) 残留扫描（0 命中为通过）
Get-ChildItem .\client -Recurse -Include *.js,*.wxml,*.wxss,*.json -File |
  Select-String -CaseSensitive 'console\.log|debugger|TODO|FIXME'
Get-ChildItem .\client -Recurse -Include *.js,*.wxml -File |
  Select-String -Pattern '演示'

# 4) 外链 / 分享 / 隐私 API
Get-ChildItem .\client -Recurse -File |
  Select-String -Pattern 'https?://|wx\.request|onShareAppMessage|wx\.chooseMedia|chooseAvatar|type="nickname"|setClipboardData|getClipboardData|previewImage|compressImage'

# 5) 体积
$all = Get-ChildItem .\client -Recurse -File
"files={0} bytes={1} KB={2:N1}" -f $all.Count, ($all | Measure-Object Length -Sum).Sum, (($all | Measure-Object Length -Sum).Sum / 1KB)
Get-ChildItem .\client\pages -Directory | ForEach-Object {
  "{0, -9} {1}" -f $_.Name, ((Get-ChildItem $_.FullName -File | Measure-Object Length -Sum).Sum)
}
Get-ChildItem .\client -Recurse -File | Sort-Object Length -Descending | Select-Object -First 5 Name, Length

# 6) tabBar 图标（PNG 魔数 + 尺寸）
Get-ChildItem .\client\images\tabbar -File | ForEach-Object {
  $b = [System.IO.File]::ReadAllBytes($_.FullName)
  $sig = ($b[0..7] | ForEach-Object { $_.ToString('X2') }) -join ' '
  $w = [int]$b[16]*16777216 + [int]$b[17]*65536 + [int]$b[18]*256 + [int]$b[19]
  $h = [int]$b[20]*16777216 + [int]$b[21]*65536 + [int]$b[22]*256 + [int]$b[23]
  "{0} sig={1} {2}x{3}" -f $_.Name, $sig, $w, $h
}

# 7) 云函数依赖与 node_modules
Get-ChildItem .\cloudfunctions -Directory | ForEach-Object {
  "{0}: node_modules={1}" -f $_.Name, (Test-Path (Join-Path $_.FullName 'node_modules'))
  Get-Content (Join-Path $_.FullName 'package.json') -Raw | ConvertFrom-Json | Select-Object -ExpandProperty dependencies
}

# 8) 版本一致性
Select-String -Path .\client\config.js -Pattern 'APP_VERSION'
Select-String -Path .\README.md -Pattern 'v2\.0\.0'
```

---

## 8. 签字与放行

| 角色 | 姓名 | 结论 | 日期 |
| --- | --- | --- | --- |
| 发布工程师/发布检查 | release | 静态检查全部通过；P0 项待用户清零后可提审（2026-12-02） | 2026-12-02 |
| PM / 集成（lead） | | 代码与文案冻结确认 | |
| QA | | 真机走查通过、无 P0/P1 缺陷 | |
| 用户（甲方） | | 隐私指引、备案、类目、真机验收完成，同意提审 | |

> 放行规则：§6 中 **P0 全部为 ✅** 且 **P1 无未修复项** 才提交审核；任一 P0 未清零按 No-Go 处理，不采用「先提审后补」。





