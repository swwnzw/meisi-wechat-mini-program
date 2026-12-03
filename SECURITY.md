# 安全与合规说明（SECURITY）

> 适用版本：v2.0.0（2026-12 清理与加固）
> 范围：`client/`（微信小程序原生代码）+ `cloudfunctions/`（5 个云函数）+ 仓库配置。
> 本文件记录本轮漏洞扫描的结论、已修复项、**仍需在微信云开发控制台人工核对的项**，以及有意保留的残余风险。

---

## 1. 结论概览

- 前端**无第三方库、无字体文件、无外部网络请求**（无 `wx.request` / `downloadFile`），无 `eval` / `new Function` / `rich-text` / `web-view` / 开放跳转，因此没有 XSS / 注入 / 开放重定向面。
- 5 个云函数**全部强制 `cloud.getWXContext().OPENID`**；所有读写都以 `_openid` 为条件，按 id 访问统一走 `loadOwned`（`_id + _openid` 双条件，404 不区分「不存在」与「别人的」）→ 未发现越权（IDOR）。
- 搜索关键词已 `escapeRegExp` + 长度上限；排序 / 视图 / 状态 / 维度 / 周期 / 分页全部白名单 + clamp → 未发现 NoSQL 注入或 ReDoS。
- 日志中的 openid 全部脱敏、错误信息截断，未知异常统一返回通用文案；仓库跟踪文件与 git 历史**无 AppID / 云环境 ID / 密钥 / 本机路径 / 真实 openid**。
- 未发现可直接远程利用的 Critical 级漏洞。风险集中在**图片内容安全、内容检测失败开放、删除闭环、限流可靠性、隐私声明一致性、依赖链陈旧**，详见第 4 节。

---

## 2. 本轮已修复 / 已加固

| # | 问题 | 修复 |
| --- | --- | --- |
| 1 | 导出静默截断，却被当作清空前的备份 | `export` 返回 `totals`（数据库真实条数）与 `truncated` 标记；客户端检测到截断时弹窗提示「备份可能不完整」，不再只报条数 |
| 2 | `purge` 会清空自定义字典项，但导出不含字典项 | `export` 新增 `dicts` 段与 `counts.dicts`；清空确认文案明确列出字典项与云端图片 |
| 3 | 删除 / 清空不删除云存储图片 | `force` 与 `purge` 先收集 `images[].fileID`，删库后调用 `cloud.deleteFile`（每批 ≤50，失败只记日志不阻断） |
| 4 | 档案图片允许任意 `https://` 外链（绕过内容安全、可作为追踪像素） | `normalizeImages` 只接受本环境 `cloud://`；头像同样只接受 `cloud://` |
| 5 | 内容安全覆盖不全 | `msgSecCheck` 扩展到：建档/编辑的全部文本字段与标签、损耗备注与事件备注、自定义字典项、用户昵称；`suggest=review` 也拦截（无法检测时仍失败开放，见 4.2） |
| 6 | 状态流转先读后写，双击/并发可重复计数 | `transition` 改为以「旧状态」为条件的 CAS 更新，冲突返回 409「操作有冲突，请刷新后重试」 |
| 7 | 读接口无限流（stats / list / export 等） | `stats` 增加读限流（600 次/分/人）；`stocking` 读操作 300 次/分/人、写 60 次/分/人、创建 30 次/分/人；`dict` 读 240 / 写 60；`login` 60 次/分 |
| 8 | 只取总数的列表也执行求和聚合 | `list` 新增 `needSum:false`；首页回收站角标、图库、随机推荐均不再触发聚合 |
| 9 | handler 查表可能命中原型链（`constructor` 等） | 改为 `Object.prototype.hasOwnProperty.call(...)`；未知 action 不再回显用户输入 |
| 10 | `seed` 把 `db.createCollection` 能力暴露给客户端 | 移除建集合逻辑；集合创建改为部署/控制台操作（README 2.4 已说明） |
| 11 | `get` / 事件流 / 字典返回内部字段 `_openid`、`searchText` | 统一投影剔除（导出同样剔除） |
| 12 | 依赖版本浮动、本地残留 pre-privacy 备份分支 | `wx-server-sdk` 由 `~2.6.3` 锁定为 `2.6.3`；删除本地 `backup/pre-privacy-scrub` 分支并 `git gc`；push 脚本仅推 `main` |
| 13 | 复制 openid / 导出含个人数据，缺少提示 | 复制账号标识前二次确认并提示不要公开；导出提示「含昵称、备注、图片文件名，勿粘贴到公共环境」 |
| 14 | 死代码 / 重复样式 / 无用资源 | 删除未用导出与函数、合并重复 WXSS、移除 8 张 PNG 图标（改用自绘内联 SVG），包体积约减少 12 KB |
| 15 | 反馈入库后无审核/处理界面，普通用户可能反复提交、投递广告 | 反馈改为入库（限流 10 分钟 1 次 + 24h 3 条 + 同内容拒绝）并做规则 + `msgSecCheck` 筛查；新增开发者后台（`admin` 云函数 + `pages/admin`）处理状态/回复/删除；`admin` 每个动作先校验 openid 白名单，非管理员 403 |
| 16 | 客户端云调用无超时、失败静默；用户看到「转圈」却不知是否失败 | 只读请求 5 s 超时并自动重试一次（仅 `CALL_FAIL`，写动作永不重试，避免重复写入）；同参并发请求去重；新增 `client/utils/logger.js`（实时日志）与 `onError` / `onUnhandledRejection`，只记错误文本与耗时，不记档案内容 |

| 17 | 未提供账号注销，用户无法删除自己的全部数据 | `login` 新增 `deleteAccount`：必须显式确认 + `dryRun` 预检，按「云存储文件 → 业务集合 → users」顺序删除，失败返回 500 且可重试；客户端三步确认后清缓存并回登录页 |
| 18 | 图片无内容安全，违规图片可能长期驻留 | 新增 `mediacheck` 云函数（`mediaCheckAsync` 异步送检 + `wxa_media_check` 回调）；上传后自动送检、详情页过滤 `risky`；同步 `imgSecCheck` 因停更与尺寸限制未采用 |
| 19 | 云函数异常被 catch 后 `return {code:500}`，平台「错误次数」永不增长，告警形同虚设 | 8 个云函数改为「业务错误返回 code、未预期异常写结构化日志后 `throw`」，平台错误次数可统计；告警配置步骤见 `docs/ALERTING.md` |
| 20 | 隐私接口调用缺少代码侧授权开关 | `client/app.json` 开启 `__usePrivacyCheck__`，首次调用相册/剪贴板/头像等由框架拉起官方隐私弹窗；不再注册自定义 `onNeedPrivacyAuthorization`（避免误 resolve 不存在的按钮 id） |
---

## 3. 云开发控制台必须人工核对（代码无法覆盖）

> 这几项是静态扫描无法验证、但直接决定数据隔离的配置，发布前逐项确认。

1. **数据库权限**：`users` / `stockings` / `events` / `dicts` 四个集合设为「仅创建者可读写」或自定义规则（客户端不直连 DB，规则只作为第二道防线；若设为「所有用户可读写」，改包客户端可绕过云函数直接读写他人数据）。
2. **云存储权限**：设为私有读/仅创建者可读；避免 fileID 泄漏后被任意人访问。
3. **云函数触发方式**：确认控制台未额外开启 HTTP 访问服务 / 定时触发器。
4. **内容安全能力**：确认 `msgSecCheck` 已开通类目权限；如需图片审核，开通 `mediaCheckAsync`（当前未接入，见 4.1）。
5. **用户隐私保护指引**：按 `PRIVACY-GUIDELINE-COPY.md` 的对照表逐项声明：微信昵称/头像、相册、摄像头、剪贴板（只写）；若后台要求，接入 `wx.requirePrivacyAuthorize` / `__usePrivacyCheck__`（当前代码未接入，见 4.6）。
6. **实际依赖版本**：在云开发控制台查看云函数安装的 `protobufjs` / `axios` / `jsonwebtoken` / `xml2js` 版本（见第 5 节）。
7. **开发者后台白名单**：确认 `cloudfunctions/admin/config.local.js`（或云函数环境变量 `ADMIN_OPENIDS`）里只有你自己的 openid；该文件已 gitignore，**不要提交**。检查 `feedbacks` 集合权限为「仅创建者可读写」，后台读写只走 `admin` 云函数。

---

## 4. 残余风险（有意保留 / 待后续迭代）

### 4.1 图片内容安全「异步闭环」依赖控制台配置（中）
已接入 `mediaCheckAsync` 异步送检，但违规结果需在公众平台把「消息推送」绑定到云函数 `mediacheck`（事件 `wxa_media_check`）才会自动删文件 / 摘图；未配置时图片停在 pending，内容仍可见。
**后续**：上线前完成消息推送绑定并做一次真图验证；另可加客户端单文件大小与 MIME 复核。

### 4.2 文本内容检测「失败开放」（中）
`msgSecCheck` 不可用（未开通、限频、抖动）时放行并记日志，这是可用性取舍。
**后续**：接入失败告警；或对高频用户改为失败关闭；或补本地敏感词兜底。

### 4.3 限流是单实例内存桶（中）
云函数多实例/冷启动会各自清零，限流只能抬高滥用成本，不是可信边界。
**后续**：改用数据库计数集合或云开发防刷能力做跨实例限流。

### 4.4 创建接口无幂等键（中）
请求超时后重试可能产生重复档案/事件（客户端有 `submitting` 守卫）。
**后续**：客户端生成 `requestId`，服务端以 `(_openid, requestId)` 去重；批量写入用事务。

### 4.5 导出走剪贴板（中）
JSON 含昵称、价格、备注、图片 fileID；剪贴板是系统共享资源，可能被其他 App 读取。
**现状**：已加二次提示与截断告警；未改文件导出。
**后续**：改为 `FileSystemManager` 写文件/分享，或分批游标导出。

### 4.6 隐私授权链路未显式接入（中）
代码使用相册/摄像头/剪贴板/昵称接口，但仓库没有 `wx.requirePrivacyAuthorize` 等接入代码，依赖微信后台的隐私指引声明。
**后续**：按官方文档接入隐私授权弹窗，并与 `PRIVACY-GUIDELINE-COPY.md` 保持同步。

### 4.7 深分页与全量统计成本（低）
`list` 支持 `page ≤ 10000`（skip 深翻页），`stats` 单次最多 5000 条、50 次数据库往返。
**后续**：游标分页替代 skip；统计改聚合。

### 4.8 本地快照留存（低）
列表/统计快照写入 `wx` 本地存储（30s TTL，退出登录与换账号会清理），设备被他人短暂持有时可读。
**后续**：快照按时间/进入前台清理，或减少敏感字段落盘。

### 4.9 `purge` 不删除账号资料（低，已文档化）
清空数据删除档案、记录、字典项与云端图片，**保留昵称与头像**；确认文案与隐私说明已明确写出这一例外。若需要「连账号一起删除」，属于另一个产品决策，需同时处理登录态重建。

### 4.10 开发者后台白名单与审计（低）
管理员 openid 白名单存放在 `cloudfunctions/admin/config.local.js`（已 gitignore，但它会随云函数代码上传到云端，有云开发控制台权限的人能看到）或环境变量；后台目前只记录 `handledBy`（脱敏 openid）/`updatedAt`，没有独立的操作审计表。
**后续**：白名单改走环境变量并限制控制台权限；反馈状态变更与删除写入只追加的 `admin_logs` 集合；后台操作加二次确认（删除已有 confirm，清理已有 `CLEAN-TEST`）。

---

## 5. 依赖与供应链

- 云函数仅依赖 `wx-server-sdk`，本轮已从 `~2.6.3` 锁定为 **2.6.3**（MIT）。
- 该版本内部依赖较旧：`protobufjs ^6`、`@cloudbase/node-sdk 2.9.1`（间接 `axios 0.21.x` / `jsonwebtoken 8.x` / `xml2js 0.4.x`），OSV 上这些包存在多条 advisory（SSRF、原型污染、验签绕过等）。
- **本项目没有可利用入口**：云函数只把常量请求发给腾讯云 API，用户输入不会拼进出站 URL，也不加载外部 proto；因此当前不构成可直接利用的远程漏洞。但依赖树陈旧 + 无 `package-lock.json`（其中 `tcb-admin-node: latest` 为浮动依赖）意味着**部署不可复现**。
- 建议升级路径：`wx-server-sdk` → 4.x（解析更新版 `protobufjs` / `jsonwebtoken` / `xml2js`），在各云函数目录提交 lockfile，然后重新回归。升级属破坏性变更，请单独安排并回归。

---

## 6. 复跑与巡检

```powershell
# 1) JS 语法
Get-ChildItem -Recurse -Filter *.js client,cloudfunctions | ForEach-Object { node --check $_.FullName }

# 2) JSON 可解析
Get-ChildItem -Recurse -Filter *.json client,cloudfunctions | ForEach-Object { Get-Content $_.FullName -Raw | ConvertFrom-Json | Out-Null }

# 3) 敏感信息扫描（应为空）
git ls-files | Select-String -Pattern "config\.js|project\.config\.json"
git grep -n -E "wx[0-9a-f]{16}|cloud1-[a-z0-9]+|AKID|secret|token" -- . ":(exclude)*.md"

# 4) 字体 / 第三方资源扫描（应为空）
Get-ChildItem -Recurse -Include *.ttf,*.otf,*.woff,*.woff2 | Select-Object FullName
```

发布前另需人工执行第 3 节的 6 项云控制台核对。
