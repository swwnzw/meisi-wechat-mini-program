# 上线前手工操作指导书

> 适用版本：v2.0.0，代码基线 `bac4a56`（可选后续版本）
> 适用对象：小程序管理员 / 开发者本人
> 本指导书只写**代码无法代做、必须人工在网页后台或客户端完成**的事。每节都给出：入口路径、逐屏步骤、预期现象、失败排查、回滚方式、留证要求。
>
> 敏感信息约定：文中 `<环境ID>`、`<AppID>`、`<管理员openid>` 均为占位符，请勿把真实值写进公开仓库或本文件。

---

## 0. 总览与优先级

| # | 任务 | 预计耗时 | 是否阻塞上线 | 依赖 |
| --- | --- | --- | --- | --- |
| 1 | 部署 8 个云函数并自检 | 15 分钟 | ✅ 阻塞 | 代码 `bac4a56` |
| 2 | 公众平台「消息推送」绑定 `mediacheck` | 10 分钟 | ⚠️ 图片内容安全合规必需 | 任务 1 |
| 3 | 云开发告警配置 + 验证 | 30 分钟 | ⚠️ 运维可观测必需 | 任务 1 |
| 4 | 云开发控制台配置核对与留证 | 30 分钟 | ✅ 阻塞（提审/备案材料） | 任务 1 |
| 5 | 第二账号注销全流程验证 | 20 分钟 | ⚠️ 注销功能上线前必验 | 任务 1 |
| 6 | 隐私保护指引后台逐项核对 | 20 分钟 | ✅ 阻塞（审核常问） | — |
| 7 | 真机 / 弱网矩阵抽测 | 60–90 分钟 | 建议上线前 | 任务 1 |
| 8 | Git TLS 校验修复 | 5 分钟 | 建议 | — |

建议顺序：1 → 4 → 2 → 3 → 6 → 5 → 7 → 8（先保证基础配置与权限，再做验证类）。

---

## 1. 部署 8 个云函数并自检

### 1.1 前置

- 微信开发者工具已登录、已打开本项目。
- 云开发已开通（当前为免费/基础套餐亦可，注意 2026-12-31 活动期后的计费规则）。
- 本地 `cloudfunctions/admin/config.local.js` 存在且含管理员 openid（该文件已 gitignore，不会进仓库）。

### 1.2 图形界面部署（推荐逐一点）

开发者工具左侧资源管理器 → 展开 `cloudfunctions/` → 右键函数目录 → **上传并部署：云端安装依赖（不上传 node_modules）**。

| 顺序 | 目录 | 说明 |
| --- | --- | --- |
| 1 | `login` | 含账号注销 `deleteAccount` |
| 2 | `stocking` | 档案主函数（状态机/事件） |
| 3 | `stats` | 统计聚合（含使用段） |
| 4 | `dict` | 字典 |
| 5 | `seed` | 字典种子（幂等） |
| 6 | `feedback` | 意见反馈入库 + 限流 + 筛查 |
| 7 | `admin` | 开发者后台（白名单） |
| 8 | `mediacheck` | 图片内容安全（异步送检 + 回调） |

> `mediacheck` 目录下的 `config.json` 会随部署一起上传，用于声明 `security.mediaCheckAsync` 权限，**不要删**。

### 1.3 命令行部署（备选，适合批量）

在 `D:\软件\微信web开发者工具\` 目录下执行（路径按本机实际调整）：

```powershell
.\cli.bat cloud functions deploy --env <环境ID> --project D:\Fpan\swjilu\miniprogram --names login stocking stats dict seed feedback admin mediacheck --remote-npm-install
```

预期：末尾表格 `success=true`，`filesCount` 与各自目录文件数一致。
失败排查：
- 报「当前函数处于Creating状态，无法进行此操作」→ 首次创建后等 30–60 秒重试，属正常。
- 报 `Cannot find module 'wx-server-sdk'` → 忘了 `--remote-npm-install`（即 `-r`）。

### 1.4 部署后自检（每项 10 秒）

在开发者工具「云开发 → 云函数 → 云端测试」里按顺序调用，均应返回 `code: 0`：

| 函数 | 测试入参 | 期望 |
| --- | --- | --- |
| `login` | `{}` | `{code:0, openid, user}` |
| `stocking` | `{action:'list', page:1, pageSize:1, needSum:false}` | `{code:0, data:{list,...}}` |
| `stats` | `{action:'overview'}` | `{code:0, data:{total:12,...}}` |
| `dict` | `{action:'list'}` | `{code:0, data:{map:{...}}}` |
| `seed` | `{action:'run'}` | `{code:0}`（幂等，不会重复插入） |
| `feedback` | `{action:'latest'}` | `{code:0, data:null}`（除非有真实反馈） |
| `admin` | `{action:'whoami'}` | `{code:0, data:{isAdmin:true, ...}}` |
| `mediacheck` | `{action:'status', fileIDs:[]}` | `{code:0, data:{}}` |

回滚：云开发控制台 → 云函数 → 选中函数 → 版本管理 → 回退到上一版本（或重新部署旧提交）。

---

## 2. 公众平台绑定「消息推送」到 `mediacheck`

### 2.1 为什么必须做

图片违规检测是异步的：送检后微信只返回一个 `trace_id`，检测结果通过「消息推送」回调到你的服务。**如果没绑定，`media_checks` 里的记录会一直停在 `pending`，违规图片不会被删除**（功能可用，但合规链条不完整）。

### 2.2 步骤

1. 浏览器打开 [微信公众平台](https://mp.weixin.qq.com) → 用管理员微信扫码登录。
2. 左侧菜单 **开发 → 开发管理 → 开发设置**。
3. 找到 **消息推送** 区块 → 点「启用」。
4. 若页面提供「**使用云开发**」选项：选择云开发 → 环境选 `<环境ID>` → 云函数选 `mediacheck` → 保存。
   - 若页面只有 `URL / Token / EncodingAESKey` 表单（不同版本界面不同）：说明当前账号未开放云函数直连，请先保存草稿并联系云开发支持；**不要**随便填一个不存在的 URL，否则微信会判定推送失败并影响其它消息类型。
5. 保存后，页面应显示「已启用」，并出现「消息推送配置」记录。

### 2.3 验证（关键）

1. 打开小程序 → 衣橱 → 任一档案 → 编辑 → 添加一张**正常照片**（非违规内容，别拿违规图测试，有账号风险）→ 保存。
2. 30 秒内到 云开发控制台 → 云函数 → `mediacheck` → 日志，应能看到回调执行记录（包含 `TraceId`/`Event`）。
3. 再查 `media_checks` 集合：该图片记录的 `status` 应从 `pending` 变为 `pass`（正常图片）。
4. 若 30 秒内无日志：回到第 4 步检查配置；再检查云函数 `mediacheck` 是否在「消息推送」的下拉列表里。

### 2.4 失败排查

| 现象 | 可能原因 | 处理 |
| --- | --- | --- |
| 日志里 `submit` 报 `48001 api unauthorized` | 小程序未认证 / 未开通内容安全接口 | 后台完成认证后重试；未认证环境只能停在 pending |
| 有 `submit` 无回调 | 消息推送未绑定或绑定到了别的函数 | 重做 2.2 |
| 回调报 `errcode` 非 0 | 返回体不是微信要求的格式 | 检查 `mediacheck/index.js` 的 `onPush` 是否统一 `return {errcode:0}`（当前代码已处理） |
| 回调频繁超时 | 函数超时太短 | 云开发控制台把 `mediacheck` 超时设为 10 秒 |

回滚：消息推送页面点「停用」；图片功能不受影响（只是不再自动删违规图）。

### 2.5 已经验证过了（2026-12-06 复核）

本节无需再操作：`admin.mediaChecks` 自检显示已有图片回调成功回写——
`id=ebf15efc6b12f1c500b0ebf5694d1f83`，`createdAt=2026-12-04T17:00:53.729Z`，
`updatedAt=2026-12-04T17:04:35.632Z`，`status=pass`，`label=100`，`pushedBack=true`。
其余 3 条 `pending` 是绑定更早之前提交的图片。若以后新增环境，按 2.2 重新绑定即可。


> **2026-12-05 实测：绑好了，链路已通。** 证据链：档案图片送检生成 `media_checks` 记录（`status=pending`，`traceId=6b12f1c5-14d0cf31-39ff6b60`，创建于 01:00:53）→ 3 分 42 秒后 `mediacheck` 日志出现 `action:"onPush"`、`suggest:"pass"`、返回 `{errcode:0}` → 集合里该记录 `status` 变为 `pass`、`updatedAt=2026-12-04T17:04:35.632Z`。截图：`shots/console/media_checks-pass.png`、`shots/console/mediacheck-onpush-log.png`。
>
> 经验：结果不是秒回，**几分钟内都算正常**；判断是否「卡住」不要看 1 分钟内的状态，直接看 `mediacheck` 日志有没有 `onPush`（我已在代码里加了这条日志，没日志才是没配置/没推送）。

### 2.6 自定义域名与 HTTPS（2026-12-06 状态：等备案）

**现状一句话**：证书已签发、代码已上线，唯一卡点是 `siwushouji.cn` 的 **ICP 备案还在管局审核**，没备案就绑不了自定义域名。

| 环节 | 状态 | 说明 |
| --- | --- | --- |
| 域名 `siwushouji.cn` | 已注册（2026-12-05） | DNS 在腾讯云 DNSPod，`@`/`www` A 记录指向 `111.229.47.13` |
| SSL 证书 | ✅ 已签发 2 张 | `cubl9O6k`（`admin.siwushouji.cn`）、`cuTQYLsT`（`siwushouji.cn` + `www`），均 2027-03-05 到期；`已签发 2 / 申请中 0` |
| 自定义域名绑定 | ❌ 被备案阻塞 | HTTP 网关添加 `admin.siwushouji.cn` 报 `[InvalidParameter.HTTPServiceDomainNotICP] 域名未备案` |
| 证书「一键部署」到云开发 | ❌ 依赖上一步 | SSL 控制台 → 部署证书 → 部署类型选「云开发TCB」时提示「暂无匹配的域名，请先前往云开发TCB控制台添加资源」，即必须先绑域名才能部署证书 |
| 默认域名 HTTPS | ✅ 可用 | `https://yuntuoguan-359581-14-1322777083.sh.run.tcloudbase.com`（云托管自带证书，无需上传） |

**备案进度（订单号 `30179648669855731`，2026-12-06 00:04 提交）**：
提交初审 ✅ → **腾讯云审核中**（约 24 小时）→ 待提交管局 → 工信部短信核验（24 小时内回码）→ 管局审核（1–20 个工作日）。

> ⚠️ 腾讯云会用 `010-5610-3419 / 8024 / 8028 / 3415 / 8023` 打给备案手机号做核验；**第一次没接通 1 小时内再打一次，仍未接通直接驳回**。备案期间保持手机畅通、关闭骚扰拦截。

**备案通过后的动作（按顺序，约 10 分钟）**：
1. 云托管控制台 → 服务 `yuntuoguan` → 自定义域名 → 添加 `admin.siwushouji.cn`，证书关联选 `cubl9O6k`，协议类型 `HTTP -> HTTPS`；
2. 按页面提示在 DNSPod 给 `admin` 加 CNAME（指向云托管给出的目标域名）；
3. SSL 控制台 → `cuTQYLsT`/`cubl9O6k` → 「部署证书」→ 部署类型「云开发TCB」→ 选环境 `cloud1-d4g1cv1j3de9d541c` → 勾选域名 → 部署；
4. 验收：`https://admin.siwushouji.cn/healthz` 应返回 `{"ok":true,"env":true}`，`/login` 返回登录页，登录后会话与 IP 白名单正常；
5. 把截图与验收结果补到本节 + `docs/CONSOLE-EVIDENCE.md`。

**踩过的坑（已修）**：云托管服务曾出现「运行状态 = 已暂停」（页面没有「启动」按钮），后台整站打不开。恢复方式：服务详情 →「更新服务」→ 更新 Git 平台部署（`https://gitee.com/swwn/yunmeisi.git` / `main`，端口 80→8000）→「部署」→ 弹窗选「发布版本并自动切换流量至新版本」→ 确定；约 1 分钟后部署号状态变「正常」，`/healthz` 恢复 200。部署窗口内（约 75 秒）访问会返回 503，属正常现象。

---

## 3. 云开发告警配置（2026-12-05 实测版）

> 本节已按控制台实际界面重写。旧版「公众号消息 + 告警群」的写法**已过期**，以本节为准。

### 3.1 平台现状（先看这节，能省 20 分钟）

实测环境：`cloud1`（环境 ID `cloud1-d4g1cv1j3de9d541c`），已从「微信体验版」升级为「**个人版**」。

| 事实 | 实测结果 |
| --- | --- |
| 入口 | 云开发控制台 → 左下 **设置 → 告警设置** |
| 页面结构 | 顶部横幅 →「云开发告警群」区块 →「告警规则」区块（**自定义告警 / 基础告警** 两个页签） |
| 渠道 | 横幅明确写着「**告警群功能已下线，告警信息可前往 We 分析平台查看**」 |
| 体验版 vs 个人版 | **体验版**下「+ 添加告警策略」是灰的、基础告警页签点不动；**升级个人版后**才出现策略列表与可操作入口 |
| 已有策略 | 策略名「云函数错误次数」、资源类型「云函数」、条件「错误次数 > 1 次，持续 1 个周期，每 12 小时告警一次」、渠道「群告警」、操作「设置 / 删除」 |

结论：
1. **告警群渠道已下线**，不要把上线依赖放在「群里收消息」；告警记录去 **We 分析平台** 看。
2. 需要即时推送时，用 3.5 的兜底方案（monitor 云函数 + 企业微信机器人）。
3. 套餐没升级（体验版）时，告警页只能看、不能配——先升级再按本节操作。

### 3.2 核对已有策略（2 分钟）

1. 设置 → 告警设置 → 确认「自定义告警」页签下至少有一条策略（见 3.1 表格）。
2. 点该行右侧「设置」，确认：
   - 资源类型为「云函数」，覆盖 8 个函数（login / stocking / stats / dict / seed / feedback / admin / mediacheck）；
   - 告警条件按需要调整：当前是「错误次数 > 1 次」；想更敏感就改成「> 0 次、持续 1 个周期、每 1 小时」。
3. 截图留证：同屏要能看到左上角环境名「cloud1」与「个人版」徽标（见 `shots/console/alert-settings.png`）。

### 3.3 新增 / 调整策略（个人版可用）

| 策略名 | 资源类型 | 指标 | 条件 | 周期 | 频率 |
| --- | --- | --- | --- | --- | --- |
| `fn-error` | 云函数（8 个全选） | 错误次数 | > 0 | 持续 1 个周期 | 1 小时 |
| `stocking-slow` | 云函数 `stocking` | 运行时间 | > 2000 ms | 持续 2 个周期 | 1 小时 |
| `stats-slow` | 云函数 `stats` | 运行时间 | > 2000 ms | 持续 2 个周期 | 1 小时 |

操作：「+ 添加告警策略」→ 填名称 → 选资源类型/函数 → 选指标与阈值 → 选周期/频率 → 保存。

> 每次新建后立即截图；策略列表页与单条「设置」弹层各一张。

### 3.4 验证「错误次数会增长」（关键，10 分钟）

代码已改为「业务错误返回 code、未预期异常 throw」，但必须实际验证一次，否则无法确认告警链路通。

1. 在 `cloudfunctions/admin/index.js` 的 `exports.main` **最外层 try 之前**临时加一段：

   ```js
   if (event && event.action === '__alertTest') throw new Error('ALERT_TEST')
   ```

2. 重新部署 `admin`（`.\cli.bat cloud functions deploy --env cloud1-d4g1cv1j3de9d541c --project D:\Fpan\swjilu\miniprogram --names admin --remote-npm-install`）。
3. 云开发控制台 → 云函数 → `admin` → **云端测试** → 入参 `{"action":"__alertTest"}` → 运行。
   预期：调用失败（不是 `{code:...}` 结构）；控制台 **运营分析 → 监控图表 → 云函数 → 错误次数** 出现 1 次。
4. 等待 5–10 分钟（统计周期 5 分钟）。
   预期：**We 分析平台**出现告警记录（告警群已下线，群里不会收到消息）。
5. **回滚**：删掉第 1 步的临时分支 → 重新部署 `admin` → 云端测试 `{action:'whoami'}` 返回非管理员/正常结构即恢复。

若 10 分钟后没有告警记录：
- 确认环境已是个人版、策略处于启用状态；
- 错误次数曲线是否真的 +1（没涨说明异常仍被 catch 住了）；
- 告警条件是否写成「> 1 次」而实际只错了 1 次（改成 `> 0` 再测）。

### 3.5 企业微信群机器人（本轮已实现，推荐作为主通道）

平台告警群下线后，即时通知改由自建链路承担：**各云函数把未预期异常写 `ops_errors` → `monitor` 每 5 分钟聚合 → POST 企业微信群机器人**。

#### 3.5.1 代码与部署（已完成，无需重做）

| 组件 | 位置 | 说明 |
| --- | --- | --- |
| 异常上报 | `cloudfunctions/*/index.js` 里的 `reportOpsError()` | 各函数 catch 里在 `throw` 前写一条 `ops_errors`（`_openid:'system'`、`fn`、`action`、`msg`≤400 字、`at`、`sent:false`）；写入失败静默，不影响主流程 |
| 巡检函数 | `cloudfunctions/monitor/` | 动作 `check`（默认/定时）、`test`、`status`、`init` |
| 定时触发器 | `cloudfunctions/monitor/config.json` | `0 */5 * * * * *`（每 5 分钟；触发器随部署上传，控制台「版本与配置 → 触发器」可核对） |
| 集合 | `ops_errors`、`ops_state` | **权限必须设为「所有用户不可读写」**；已由 `monitor init` 创建并改好权限 |

规则：只聚合最近 **15 分钟**内 `sent:false` 的记录；按 `fn + msg 前 80 字` 分组，最多列 8 类；相同签名 **30 分钟**内不重复推送（`ops_state` 记 `lastKey/lastAt`）；发送成功后逐条标记 `sent:true`；`ops_errors` 保留 **7 天**，每次巡检顺手清 50 条过期记录。

> 定时器需要上传：`.\cli.bat cloud functions deploy --env cloud1-d4g1cv1j3de9d541c --project D:\Fpan\swjilu\miniprogram --names monitor --remote-npm-install` 会自动带上 `config.json` 里的 triggers。

#### 3.5.2 配置 webhook（5 分钟）

1. 企业微信（或微信企业号）里建一个群（可以只有自己，建议拉上另一位维护者）。
2. 群右上角 **… → 群机器人 → 添加机器人 → 新建**，名字填「丝物手记告警」，复制 **Webhook 地址**（形如 `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=xxxxxxxx`）。
3. 二选一填进代码：
   - **推荐（本地文件，已被 .gitignore 忽略）**：把 `cloudfunctions/monitor/config.local.example.js` 复制为 `config.local.js`，把 `webhook: ''` 填成上一步地址；
   - 或云开发控制台 → 云函数 → `monitor` → 版本与配置 → 环境变量，新增 `WECOM_WEBHOOK` = 该地址。
4. 重新部署 monitor（同 3.5.1 命令）。注意：`config.local.js` 会随云函数上传，但**不会进公开仓库**（`.gitignore` 已包含 `cloudfunctions/monitor/config.local.js`）。

#### 3.5.3 自检（必做）

云开发控制台 → 云函数 → `monitor` → 云端测试，依次运行：

| 入参 | 预期返回 | 说明 |
| --- | --- | --- |
| `{"action":"init"}` | `{"code":0,"data":{"created":[...]}}` | 首次创建集合；已创建则 `created` 为空数组 |
| `{"action":"status"}` | `{"code":0,"data":{"configured":true,"pending":0,"total":0,...}}` | `configured:false` 说明 webhook 没读到 |
| `{"action":"test"}` | `{"code":0,"data":{"sent":true}}` | **企业微信群 5 秒内收到「丝物手记 · 告警自检」** |
| `{"action":"fakeError"}` | `{"code":0,"data":{"sent":true,"count":1}}` | 造一条测试异常并立即巡检，验证「写异常 → 聚合 → 推送」整链，群里收到「云函数异常」消息 |
| `{"action":"clearTest"}` | `{"code":0,"data":{"removed":1}}` | 清理上一步造的测试记录（`action:'__selftest'`），避免污染巡检 |

> 实测记录（2026-12-05）：`test` 275 ms 返回 sent:true、`fakeError` 622 ms 返回 count:1 且记录 `sent:true`+`sentAt`、`clearTest` 105 ms 返回 removed:1，链路全部通过。

#### 3.5.4 验证真实异常链路（可选择）

推荐直接用 3.5.3 的 `fakeError`（无需改代码）。若想验证真实业务函数的异常也能被聚合：

1. 临时在 `cloudfunctions/admin/index.js` 的 `exports.main` 最外层加 `if (event.action === '__alertTest') throw new Error('ALERT_TEST')`；
2. 部署 admin → 云端测试 `{"action":"__alertTest"}`（会失败并写入 `ops_errors`）；
3. 等 5–10 分钟（或直接云端测试 `monitor` 的 `{"action":"check"}` 立即触发）；
4. 预期：企业微信群收到「丝物手记 · 云函数异常」，内容含 `admin`、`__alertTest`、`ALERT_TEST`；
5. 控制台 → 数据库 → `ops_errors` 里该条 `sent` 已变 `true`；
6. **回滚**：删掉临时分支 → 重新部署 admin。

#### 3.5.5 常见问题

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `test` 返回 500「未配置企业微信机器人 webhook」 | 既没有 `config.local.js` 也没配环境变量 | 按 3.5.2 配置后重新部署 |
| `test` 返回 500「企业微信发送失败」 | webhook 失效 / 机器人被移出群 / key 错 | 群里重新添加机器人换地址 |
| 群消息一直不来 | 定时触发器没上传 / monitor 未部署 | 控制台看 monitor 的「触发器」与「日志」 |
| `status.pending` 一直增长 | 巡检没有在跑，或 webhook 一直失败 | 手动 `{"action":"check"}` 看返回错误 |
| 群被刷屏 | 异常量很大 | 已有 30 分钟去重；如仍过多，改 `DEDUPE_WINDOW_MS` 或提高分组上限 |

> 与平台告警的关系：企业微信机器人负责**即时通知**，控制台「自定义告警」负责**平台侧兜底统计**（We 分析平台看记录），两者互补，建议都保留。

---

## 4. 云开发控制台配置核对与留证

> 目的：备案/提审/安全自查时需要「配置截图证据」。按 `docs/CONSOLE-EVIDENCE.md` 的清单逐项截图，**每张截图必须同屏含：云环境名称/ID、配置项名称、当前值、系统时间**。

### 4.1 集合权限（数据库 → 每个集合 → 权限设置）

| 集合 | 期望权限 |
| --- | --- |
| `stockings` | 仅创建者可读写 |
| `events` | 仅创建者可读写 |
| `dicts` | 仅创建者可读写 |
| `users` | 仅创建者可读写 |
| `feedbacks` | 所有用户不可读写（只有云函数可访问） |
| `media_checks` | 所有用户不可读写 |
| `ops_errors` / `ops_alerts`（如后续创建） | 所有用户不可读写 |

操作：数据库 → 选中集合 → 右上「权限设置」→ 选择对应项 → 保存 → 截图。

> **2026-12-05 实测结果**：`stockings` / `events` / `dicts` / `users` 已是「仅创建者可读写」✓；`media_checks`、`feedbacks` 原为「仅创建者可读写」，**已改为「所有用户不可读写」**✓（截图：`shots/console/perm-media_checks-nowrite.png`、`perm-feedbacks-nowrite.png`）。改权限会弹两次确认框（确认变更 → 变更完成），两次都要点「确定」。

### 4.2 索引

| 集合 | 索引字段 |
| --- | --- |
| `stockings` | `_openid + deleted + state + createdAt`（组合）、`_openid + createdAt` |
| `events` | `_openid + stockingId + createdAt`、`_openid + stockingId + type + createdAt` |
| `dicts` | `_openid + category + sortOrder` |
| `users` | `_openid`（唯一） |
| `feedbacks` | `_openid + createdAt`、`status + createdAt` |
| `media_checks` | `traceId`、`_openid + createdAt` |

操作：数据库 → 集合 → 索引管理 → 新建索引（字段顺序按上表）→ 截图索引列表页。

> **2026-12-05 实测进度（本轮已补齐）**：
>
> | 集合 | 已建索引 | 状态 |
> | --- | --- | --- |
> | `stockings` | `_openid`；`_openid + createdAt`（↓）；`idx_openid_deleted_state_createdAt`（`_openid`↑ + `deleted`↑ + `state`↑ + `createdAt`↓） | ✓ |
> | `events` | `_openid`；`idx_openid_stocking_createdAt`（`_openid`↑ + `stockingId`↑ + `createdAt`↓） | ✓ |
> | `dicts` | `_openid`；`idx_openid_category_sortOrder` | ✓ |
> | `feedbacks` | `_openid`；`idx_openid_createdAt`；`idx_status_createdAt` | ✓ |
> | `media_checks` | `_openid`；`idx_openid_createdAt`；`idx_traceId` | ✓ |
> | `users` | `_openid`（非唯一，已足够；尝试加「唯一」索引被拒，日志维度不影响功能） | ⚠️ 保持原样 |
>
> 建索引经验：名称不能含中文；字段行只有第一行右侧有「+」，点第二行的「✕」会删掉刚加的行；「唯一/非唯一」单选要手选；建完 5–10 秒生效（单列 8 KB、组合 20 KB）。索引变更后回归：v2-api 26/26、v12-real-data 62/62 全绿（曾发现蒋大猫·深肤的 `a01-1.jpg` 被早前测试上传替换成临时文件，已用 `stockings.update({data:{images:[a01-1,a01-2]}})` 复原，图库回到 12 件 24 张）。核对结果：15 条档案共 30 张图，全部为 `a01–a14/n01` 原始示意图，无测试上传残留。

### 4.3 云存储权限

云开发控制台 → 存储 → 权限设置 → 期望「仅创建者可读写」。截图。

> **2026-12-05 实测**：当前就是「仅创建者可读写」✓（截图 `shots/console/` 可补拍）。根目录下现有 `avatars/`、`stockings/`、`test/` 三个文件夹；`test/` 是早期上传测试遗留，确认无引用后可删。

### 4.4 云函数配置

| 函数 | 超时 | 内存 |
| --- | --- | --- |
| `stocking` / `stats` / `seed` | 20 秒 | 256 MB |
| `login` / `dict` / `feedback` / `admin` / `mediacheck` | 10 秒 | 256 MB |

操作：云函数 → 函数详情 → 配置 → 截图。

### 4.5 管理员白名单

云函数 `admin` → 配置 → 环境变量：应有 `ADMIN_OPENIDS=<管理员openid>`（或确认 `config.local.js` 已随部署上传）。截图时**把 openid 中间打码**，只留前 6 位与后 4 位。

> **2026-12-05 实测**：云函数列表 8 个全部「已部署」，最近更新时间 2026-12-05 01:40（截图 `shots/console/cloud-functions-list.png`）。
>
> **超时时间已逐个核对并修正**（默认值全是 3 秒，对统计/导出这类慢调用不够）：
>
> | 函数 | 原值 | 现值 |
> | --- | --- | --- |
> | stocking | 3 秒 | **20 秒** |
> | stats | 3 秒 | **20 秒** |
> | seed | 3 秒 | **20 秒** |
> | mediacheck | 3 秒 | **10 秒** |
> | admin | 3 秒 | **10 秒** |
> | feedback | 3 秒 | **10 秒** |
> | dict | 3 秒 | **10 秒** |
> | login | 3 秒 | **10 秒** |
>
> **改法（重要：两个控制台一个只读、一个可改）**：
> 1. 微信开发者工具里的「云开发控制台 v2.0.4」→ 云函数 → 点函数名，右侧是**只读**信息面板（能看到「超时时间 3s」，但改不了）。
> 2. 要改请到网页版 **腾讯云 CloudBase 控制台**：`https://tcb.cloud.tencent.com/dev?envId=cloud1-d4g1cv1j3de9d541c` → 左侧「云函数/托管」→「函数管理」→ 点函数名 →「函数配置」→ 右上「编辑」→ 改「执行超时」→「保存」。保存后状态短暂显示「函数更新中」，约 10–20 秒恢复「正常」。
> 3. 超时输入框点不中时，先点「−/+」按钮确认焦点，或直接点数字左侧边缘；`Ctrl+A` 后输入新值。
>
> **环境变量目前为空**（8 个函数都是）。`admin` 的管理员白名单走随包上传的 `cloudfunctions/admin/config.local.js`，不依赖环境变量，属于预期；如果以后想改用 `ADMIN_OPENIDS`，在这里「环境变量 → 可视化输入 → 添加」即可。

### 4.6 越权自测（用第二个微信号，6 条）

用另一个微信（非管理员）登录小程序，依次验证并截图：

| # | 操作 | 期望 |
| --- | --- | --- |
| 1 | 打开衣橱 | 空列表（看不到管理员的数据） |
| 2 | 打开统计 | 全部 0 / 空态 |
| 3 | 用管理员某条档案 `_id` 直接调 `stocking get` | 404「档案不存在或无权访问」 |
| 4 | 调 `admin overview` | 403「当前账号没有开发者权限」 |
| 5 | 设置页底部版本号长按 5 次 | 无任何反应（不暴露入口） |
| 6 | 管理员账号重复第 1–2 步 | 数据正常（正向对照） |

> 第 3 条的 `_id` 获取方式：管理员账号导出备份（数据管理 → 导出备份）后从 JSON 里取一条 `_id`，只在本机使用，勿外传。

### 4.7 留证文件命名

建议目录：`D:\Fpan\swjilu\evidence\`（不要提交到公开仓库）

```
YYYYMMDD-<环境ID前缀>-collection-权限-01.png
YYYYMMDD-<环境ID前缀>-index-stockings-01.png
YYYYMMDD-<环境ID前缀>-storage-权限-01.png
YYYYMMDD-<环境ID前缀>-fn-超时-01.png
YYYYMMDD-<环境ID前缀>-admin-白名单-01.png
YYYYMMDD-<环境ID前缀>-越权-01.png … -06.png
YYYYMMDD-<环境ID前缀>-alarm-策略-01.png
YYYYMMDD-<环境ID前缀>-msgpush-配置-01.png
```

---

## 5. 第二账号注销全流程验证

> 注销会**真删**数据，只能用测试账号做。当前真实账号（15 条档案）不要动。

### 5.1 准备测试账号

1. 准备第二个微信号（家人/备用号），在小程序里登录。
2. 造一点数据：新建 2 条档案（含 1 张图片）、点一次「穿一条」、提交 1 条意见反馈、加 1 个自定义品牌。
3. 记录预期数量：`stockings=2`、`events≥3`、`dicts≥1`、`feedbacks=1`、云存储图片 1 张。

### 5.2 执行注销

1. 设置 → 数据管理 → 危险操作 → **注销账号**。
2. 弹窗 1：阅读影响说明 → 点「继续」。
3. 弹窗 2：输入「注销」→ 确认。
4. 预期：约 1–3 秒后 toast 显示「账号已注销，删除档案 2 条、记录 3 条」，随后自动回到登录页。

### 5.3 验证数据确实删除

用开发者工具（管理员身份）到云开发控制台核对：

| 检查 | 期望 |
| --- | --- |
| `stockings` | 测试 openid 的记录为 0 |
| `events` | 同上为 0 |
| `dicts` | 自定义品牌已删（种子字典仍在，属正常） |
| `feedbacks` | 测试账号的反馈为 0 |
| `users` | 测试 openid 的文档已删 |
| 云存储 | 该账号上传的图片已不存在 |

再让测试账号重新进入小程序：应显示全新空态（并重新生成 users 文档）。

### 5.4 失败排查

| 现象 | 处理 |
| --- | --- |
| 提示「缺少注销确认」 | 客户端确认文案与云函数常量不一致，检查 `DELETE-MY-ACCOUNT` |
| 提示「注销未完成，请稍后重试」 | 网络或删除中途失败；数据已删部分不会恢复，重试即可（幂等）；查 `login` 云函数日志 |
| 删除后仍能看到旧数据 | 本地缓存未清 → 检查是否回到登录页、`clearStorageSync` 是否执行；或旧快照残留，重进小程序 |

---

## 6. 隐私保护指引后台逐项核对

> **入口更正（2026-12-05 实测）**：「服务内容声明」不是左侧菜单，而是「设置 → 基本设置」页面**最下方**的区块。区块里三行：`用户隐私保护指引`（状态「已更新」+「去完善」）、`用户生成内容场景声明`（本小程序无 UGC，保持未声明）、`小程序订单中心path设置`（无订单，保持待设置）。
>
> **本轮已定位并修复「声明未生效」的根因**：后台原来选的是「本小程序开发者承诺并保证，**未以任何方式处理用户的任何信息**」，但代码实际用到 相册 / 摄像头 / 剪切板 / 头像昵称 / 设备信息 —— 声明与实际不符，微信就不会按你填的类型弹隐私弹窗，相册等接口还可能被直接拦截。
>
> 已改为「本小程序处理了用户信息，将如实填写并及时更新用户信息处理情况」，勾选 5 项并逐条填用途，联系方式留 `1538957115@qq.com`，通知方式填「弹窗提示」，提交后提示「设置成功」。截图：`shots/console/privacy-servicestatement.png`、`privacy-old-declaration.png`、`privacy-contact-email.png`、`privacy-updated-success.png`。

### 6.0 逐项填写（照抄即可）

打开「用户隐私保护指引 → 去完善」→ 选第二项「本小程序处理了用户信息」→ 点「增加信息类型」→ 弹窗勾选下面 5 项 →「输入」→ 回到正文，在每条「用途」里填对应文案：

| 勾选的信息类型 | 用途文案（直接复制） |
| --- | --- |
| 用户信息（微信昵称、头像） | 展示个人资料与档案归属 |
| 选中的照片或视频信息 | 上传档案图片并预览穿搭照片 |
| 摄像头 | 拍摄档案照片 |
| 设备信息 | 记录机型与系统版本便于问题定位 |
| 剪切板 | 复制反馈内容与备份文本 |

**不要勾选**：位置、通讯录、麦克风、身份证号、发布内容等（全站未使用，多勾选审核更慢、责任更大）。

两处必填（漏了提交会弹黄色「请完善通知方式」）：
1. **第 4.2 节「你的权益」**：下拉选 `邮箱` → 填真实可达邮箱（当前 `1538957115@qq.com`）。
2. **第 6.2 节**：`再次以 [弹窗提示] 方式告知并征得你的明示同意` —— 这个空必须填「弹窗提示」。

最后滚到底 →「预览后提交协议」→ 勾选底部承诺框 →「确定并提交协议」→ 出现绿色「设置成功」。

> 6.0 已经覆盖全部操作步骤，不再重复；下面只保留验证部分。

### 6.1 验证隐私弹窗真的会弹

1. 用**从未授权过**的微信号打开小程序 → 衣橱 → 记一笔 → 添加图片。
2. 预期：弹出「用户隐私保护指引」弹窗，含「同意/拒绝」；点同意后可正常选图。
3. 若没弹窗直接可用：检查 `client/app.json` 的 `__usePrivacyCheck__` 是否为 `true`，以及小程序是否已发布该版本（开发版也要重新编译/重启）。

---

## 7. 真机 / 弱网矩阵抽测

> 完整清单见 `docs/DEVICE-MATRIX.md`。时间有限时至少做下面 6 项。

| # | 场景 | 操作 | 判定 |
| --- | --- | --- | --- |
| 1 | iPhone 刘海屏 | 首页 → 衣橱 → 统计 → 我的 | 自定义导航与底部 tabBar 不重叠、不遮挡；弹层不被 tabBar 压住 |
| 2 | 安卓中低端（360×780） | 同上 + 记一笔 | 布局不溢出、键盘不遮挡输入框 |
| 3 | 深色模式 | 系统切深色后重进 | 文字可读、无白底黑字突兀（当前设计为浅色固定，记录是否可接受） |
| 4 | 大字号 | 系统字号调大后重进 | 不截断关键按钮（如「洗好了」「记一笔」） |
| 5 | Slow 3G | 开发者工具切 Slow 3G / 真机开弱网 | 5 秒内出现加载态；失败有「重试」；不会白屏 |
| 6 | 断网重连 | 飞行模式开关一次 | 写操作失败提示「可能已写入」；只读请求自动重试一次 |

留证：每项 1 张截图（真机截图或开发者工具截图均可），命名 `YYYYMMDD-device-<机型>-<项>.png`。

---

## 8. Git TLS 校验修复（安全项）

当前本仓库与全局 git 都设置了 `http.sslVerify=false`，推送时会关闭 TLS 证书校验（有中间人风险）。

### 8.1 先确认

```powershell
git config --get http.sslVerify          # 输出 false 即关闭
git config --global --get http.sslVerify # 全局设置
```

### 8.2 修复

```powershell
# 仓库级
cd D:\Fpan\swjilu\miniprogram
git config --unset http.sslVerify
# 全局（如果全局也是 false）
git config --global --unset http.sslVerify
```

删除后若推送 GitHub 报 `SSL certificate problem: unable to get local issuer certificate`（本机实测就是这样）：**不要**重新关校验，改用 Windows 证书存储：

```powershell
git config --global http.sslBackend schannel
```

> 原因：Git for Windows 自带的 OpenSSL + `ca-bundle.crt` 在本机不认 GitHub 的证书链；`schannel` 走 Windows 系统证书库，既能正常校验又不会报错。若公司网络有自签证书，则改为 `git config --global http.sslCAInfo "C:\path\to\corporate-ca.pem"`。

### 8.3 验证

```powershell
git ls-remote origin | Select-Object -First 1
git push origin main
git -C D:\Fpan\swjilu\miniprogram push gitee main
```

预期：正常返回远程分支、推送成功，且不再出现 `TLS certificate verification has been disabled` 警告。

> **2026-12-05 实测**：`http.sslVerify` 仓库级与全局级原本都是 `false`，已全部 unset；改用 `http.sslBackend=schannel` 后 `origin`（GitHub）与 `gitee` 双远端推送均成功，最终 `差量 0 / 0`。

---

## 9. 上线签字清单

全部勾选后即可提审。

- [ ] 1. 8 个云函数已部署，1.4 自检表全 `code:0`
- [ ] 2. 公众平台消息推送已绑定 `mediacheck`，正常图片送检后 `status=pass`
- [ ] 3. 告警策略已按 3.2 核对（至少 1 条「云函数错误次数」），并验证过一次「错误次数 +1 → We 分析平台出现告警记录」，临时测试分支已删除并重新部署
- [ ] 4. 控制台权限/索引/存储/超时/白名单/越权 6 项已截图留证（权限、存储、超时已实测通过；索引已建齐（users 唯一索引保留原样），越权待第二账号）
- [ ] 5. 第二账号注销全流程验证通过，数据确实删除
- [ ] 6. 隐私指引已按对照表更新并审核通过；首次授权会弹官方隐私弹窗（**2026-12-05 已在后台提交成功，待正式发布后验证弹窗**）
- [ ] 7. 真机/弱网 6 项抽测完成，无阻塞问题
- [ ] 8. Git TLS 校验已恢复（`http.sslVerify` 为空或 true）
- [ ] 9. 真实账号数据核对：在册 12 / 报废 3 / 共 15，累计花费 ¥400.11，图库 24 张
- [ ] 10. `git log -1` 与线上代码一致，双远端已同步（差量 0/0）

---

## 附：常见问题

**Q：为什么告警是「公众号消息 + 群」，不能发邮件？**
A：云开发控制台只提供这两种渠道。要邮件/企业微信，需自建 `monitor` 云函数 + 机器人 Webhook（见 `docs/ALERTING.md` 方案 A），本轮未实现。

**Q：`mediacheck` 一直 pending 有风险吗？**
A：图片仅本人可见，风险低于公开社区；但内容安全合规链条需要回调闭环，正式上线前应完成第 2 节。

**Q：注销能撤销吗？**
A：不能。客户端已做三步确认；真实账号（15 条档案）务必只在测试账号上验证。

**Q：控制台配置改了要重新部署代码吗？**
A：不需要。只有第 3.4 节的临时测试分支改代码，必须删掉并重新部署。

**Q：备案还在进行中，能先上线吗？**
A：不能。小程序必须先完成备案才能发布，代码侧已就绪，等备案通过即可按本指导书逐项完成。

---

## 12. 自定义域名 admin.siwushouji.cn（2026-12-06 状态：卡在备案）

**目标**：管理后台（云托管服务 `yuntuoguan`）用 `https://admin.siwushouji.cn` 访问，替代默认域名。

**已完成**
1. DNSPod 已添加 `_cloudbase-challenge.admin` TXT = `cloud1-d4g1cv1j3de9d541c`（CloudBase 域名归属校验，控制台显示「域名归属校验通过」）。
2. SSL 证书 `cubi9O6k`（admin.siwushouji.cn，TrustAsia C1 DV Free，2026-12-06 签发，2027-03-05 到期）已签发。
3. 云托管服务 `yuntuoguan` 曾处于「已暂停（实例数 0）」，已用「更新服务 → 部署（分支 main）→ 自动切换流量」重新部署 **011 版本** 恢复；`/healthz` 与 `/login` 均返回 200。

**当前阻塞**
- 在 CloudBase「HTTP 网关 → 域名及路由 → 添加自定义域名」提交时返回：
  `[InvalidParameter.HTTPServiceDomainNotICP] 域名未备案`（腾讯云与工信部数据同步需 1 小时）。
- 结论：**ICP 备案通过前，自定义域名无法绑定**，与 DNS、证书配置无关。

**备案通过后（建议同步 1 小时后再操作）按序执行**
1. CloudBase → HTTP 网关 → 域名及路由 → 添加自定义域名：域名 `admin.siwushouji.cn`，接入方式「云开发接入」，证书选 `admin.siwushouji.cn - cubi9O6k`，协议 HTTP→HTTPS，确定。
2. DNSPod 添加 CNAME：主机记录 `admin`，记录值 `cloud1-d4g1cv1j3de9d541c.service.tcloudbase.com`（以控制台最终给出的 CNAME 目标为准）。
3. 校验：`Resolve-DnsName admin.siwushouji.cn`，浏览器打开 `https://admin.siwushouji.cn/login` 确认可登录。

**补充**
- 旧证书 `cuTQYLsT` 已签发（`siwushouji.cn` + `www.siwushouji.cn`，2027-03-05 到期），可直接用于用户自己的网站。
- `www` / 裸域的 A 记录仍指向 `111.229.47.13`，与 CloudBase 无关；`_cloudbase-challenge`、`_cloudbase-challenge.www` 两条 TXT 现在无害，可留待确认后再删。
**更新（2026-12-06 01:35）**
- CloudBase 侧域名 `admin.siwushouji.cn` 已加入列表（证书状态「正常」，状态仍「失败」）；路由管理里已出现同名分组。
- DNSPod 已添加 `admin` CNAME → `cloud1-d4g1cv1j3de9d541c.service.tcloudbase.com`，公网解析已验证：
  `admin.siwushouji.cn CNAME cloud1-d4g1cv1j3de9d541c.service.tcloudbase.com → 124.223.146.214 / 124.223.148.238`。
- 实测：`http://admin.siwushouji.cn/login` 返回 302（已到达 CloudBase 网关）；`https://…` 仍被 reset（域名未激活，证书未生效）。
- 也就是说：**DNS + 证书 + 域名登记都齐了，只等 ICP 备案**；备案通过后回到 CloudBase 点一次「编辑 → 确定」让它重新校验，或直接刷新等待状态转「正常」。

### 12.1 域名规划定稿（2026-12-06 决定）

**结论：后台固定用 `admin.siwushouji.cn`，裸域与 `www` 留给官网，不再改动。**

| 域名 | 用途 | 解析 | 证书 |
| --- | --- | --- | --- |
| `siwushouji.cn` | 官网/落地页（备案号展示位） | A `111.229.47.13`（自有服务器） | `cuTQYLsT` |
| `www.siwushouji.cn` | 官网主入口 | A `111.229.47.13` | `cuTQYLsT` |
| `admin.siwushouji.cn` | **管理后台**（云托管 `yuntuoguan`） | CNAME → `cloud1-d4g1cv1j3de9d541c.service.tcloudbase.com` | `cubi9O6k` |

**为什么不用裸域当后台入口（三个理由）**
1. 备案按**主域名**计，子域名不额外备案、不额外花钱；用 `admin` 子域不会增加任何备案工作量。
2. 裸域一旦被后台占用，将来官网要么换域名、要么挂到二级路径，等于把选择权提前锁死。
3. `www` 已明确归官网（2026-12-05 决定），若后台改用裸域，`www` 与裸域的证书/解析策略会不一致，维护成本反而更高。

**唯一代价**：多一张免费 DV 证书（90 天有效，到期前重签；CloudBase 免费额度 50 张/账号）。当前 `cubi9O6k` 到期时间 **2027-03-05**。

**不变式（后续所有改动都要守住）**
- 生产入口只写 `https://admin.siwushouji.cn/login`；云托管默认域名 `yuntuoguan-359581-14-1322777083.sh.run.tcloudbase.com` 仅用于调试，**不要**写进文档、二维码、对外说明。
- 后台只允许管理员登录：账号密码在云托管环境变量 `ADMIN_USER`/`ADMIN_PASS`，登录失败 10 分钟 5 次锁定（`login_attempts`），操作留痕于 `admin_audit`。
- 裸域/`www` 的 A 记录与 `_cloudbase-challenge*.admin` 的 TXT 互不影响，改一边不要动另一边。

**若将来改主意（后台直接绑裸域），按此顺序回滚**
1. CloudBase「HTTP 网关 → 域名及路由」删除 `admin.siwushouji.cn`（连同同名路由分组）。
2. DNSPod 删除 `admin` CNAME 与 `_cloudbase-challenge.admin` TXT。
3. SSL 控制台不续签 `cubi9O6k`（到期自动失效即可）。
4. 把 `@`/`www` 的 A 记录改成 CNAME → `cloud1-d4g1cv1j3de9d541c.service.tcloudbase.com`，再在网关提交裸域、绑定 `cuTQYLsT`。
5. 同步更新本文档 §12 与 README 中的后台入口。