# 云开发告警配置与验证手册

> 适用范围：微信云开发（基础套餐）环境 `cloud1-d4g1cv1j3de9d541c`
> 本手册只讲「怎么配、怎么验证、怎么回滚」，代码侧改动见文末「代码前提」。

## 0. 一句话结论

- 免费/基础套餐**支持告警**，告警本身不单独收费；平台渠道只有两种：**公众号消息**（推给小程序管理员）+ **微信群（告警群）**，没有邮件、短信、企业微信。
  > 2026-12 实测：告警群渠道已下线，平台告警只能去 We 分析平台查看；即时通知改用本仓库自建的 **`monitor` 云函数 + 企业微信群机器人**（见第 4 节方案 A，已实现，配置步骤见 `GO-LIVE-MANUAL.md` 3.5）。
- 自定义告警**只支持云函数**，指标只有 **错误次数** 与 **运行时间**；没有错误率、没有 P95、没有并发告警。
- 监控图表里能看到：云函数调用次数/错误次数/平均运行时间、数据库读写次数与耗时档、存储容量与流量；这些**图表本身不发通知**，要通知必须建告警策略或开基础告警。
- 代码侧已把「未预期异常」改为记录结构化日志后 `throw`，平台「错误次数」才会增长（此前所有函数 catch 后返回 `{code:500}`，告警永远不会响）。

## 1. 配置前 2 分钟自检

| 检查项 | 位置 | 期望 |
| --- | --- | --- |
| 告警渠道是否可达 | 云开发控制台 → 设置 → 告警设置 | 已绑定公众号、已加入告警群 |
| 函数是否都部署成功 | 云开发控制台 → 云函数 | login/stocking/stats/dict/seed/feedback/admin/mediacheck 均「正常」 |
| 高级日志是否开启 | 云开发控制台 → 设置 → 日志服务 | 开启，保留 30 天 |
| 代码是否有 rethrow | 本仓库 `cloudfunctions/*/index.js` 的 main catch | 系统异常 `throw err`，业务错误仍 `return {code}` |

## 2. 自定义告警（云函数）

路径：云开发控制台 → 告警 → 自定义告警 → 新建。

规则 A：所有云函数错误
- 监控对象：云函数
- 函数：全选（login、stocking、stats、dict、seed、feedback、admin、mediacheck）
- 指标：错误次数 `> 0`
- 统计周期：5 分钟（固定）；持续：1 个周期；通知频率：1 小时
- 渠道：公众号消息 + 告警群

规则 B：核心函数慢请求
- 函数：stocking、stats
- 指标：运行时间 `> 2000 ms`（注意是**平均值**，不是 P95）
- 持续：2 个周期；频率：1 小时

> 每个环境最多 50 条自定义告警、每条最多 10 个条件；统计周期固定 5 分钟；持续 1–5 个周期；通知频率只能 1h/12h。

## 3. 基础告警（套餐配额）

路径：云开发控制台 → 设置 → 告警设置。

- 打开「公众号消息」与「告警群」两个渠道（配额 80% / 90% 的规则由官方内置，不可改）。
- 覆盖：调用次数、资源使用量、数据库容量/读/写、存储容量/上传/下载次数、CDN 流量与回源流量。
- 配额类告警**无法人为触发**，只能确认渠道可达：在告警群发一条测试消息、确认公众号能收到续费/停服类通知。

## 4. 验证告警真的会响（可回滚）

推荐用「临时异常分支」验证，验证完立刻回滚：

1. 在 `cloudfunctions/stocking/index.js` 的 main 里、限流之后临时加：
   ```js
   if (action === '__alertTest') throw new Error('ALERT_TEST')
   ```
2. 重新部署 stocking。
3. 开发者工具 → 云开发控制台 → 云函数 → stocking → 云端测试，入参：
   ```json
   { "action": "__alertTest" }
   ```
4. 5–10 分钟内应观察到：
   - 告警群/公众号收到「错误次数 > 0」消息；
   - 监控图表 → 云函数 → stocking 错误次数 +1；
   - 高级日志里能按 `requestId` 检索到 `level=error` 的结构化日志。
5. 回滚：删掉测试分支 → 重新部署 → 在控制台停用并删除该测试告警策略（如果单独建过）。

> 客户端不会传 `__alertTest`，该分支只在手动云端测试时可达；若担心长期留存，验证后删掉即可。

## 4.5 拉取模式：把告警投到「DSH 值守聊天」

云函数只能出网、**到不了本机 127.0.0.1**，所以「微信里直接收告警」采用**本机主动拉**：

1. `monitor` 新增两个动作（必须配合 `config.local.js` 的 `token`，未配置则一律 401）：
   - `action=fetch`：返回最近 15 分钟未发送的 `ops_errors`（`pending`、`markdown`、`alerts[{id,fn,action,msg,at}]`）。
   - `action=ack` + `{ ids: [...] }`：投递成功后回执，把记录标记 `sent:true`，避免重复提醒。
2. 云开发控制台给 `monitor` 开 HTTP 访问服务，路径如 `/alert`，得到
   `https://cloud1-d4g1cv1j3de9d541c.service.tcloudbase.com/alert`（HTTP 访问服务属付费能力，免费套餐不支持）。
3. 本机 `C:\Users\liuzhuangzhuang\.dsh\im\ops\` 下：
   - `alert-bridge.ps1`：拉取 → 投递到 DSH IM 投递接口 → ack；日志写 `bridge.log`。
   - `config.json`：`pullUrl`（HTTP 访问地址）、`token`（与 `config.local.js` 一致）、`botId`、`targetId`、可选 `deliveryUrl`（不填则按进程探测 DSH 端口）。
   - 计划任务 `DSH-CloudBase-AlertBridge` 每 5 分钟跑一次（Launched via powershell -NoProfile -File ... -Log）。
4. 验证：在 `stocking` 临时 `throw new Error('ALERT_TEST')` → 云端测试 → 5 分钟内本机 bridge 把 markdown 投到聊天里 → 回滚。

## 5. 兜底方案（官方告警不够用时）

官方告警只有「错误次数/运行时间 + 公众号/群」，没有错误率、没有 P95、没有并发。业务量上来后建议加一层自建巡检：

- 新增 `monitor` 云函数，`config.json` 配定时触发器（如每 5 分钟）：
  ```json
  { "triggers": [{ "name": "every5m", "type": "timer", "config": "0 */5 * * * * *" }] }
  ```
- 各函数在系统异常时**异步**写 `ops_errors`（失败不影响主流程；monitor 自身不写，防递归）。
- monitor 按 `fn/code` 聚合近 5 分钟：P0 函数 ≥1 次、其他 ≥3 次即写 `ops_alerts` 并 POST 企业微信群机器人。
- `alertKey = fn + 窗口` 去重；`ts` 建索引、7 天清理；admin 页可读集合展示。
- 需要推微信时再补「订阅消息」方案（`wx.requestSubscribeMessage` 预授权 + `cloud.openapi.subscribeMessage.send`），一次性订阅 1 次授权只能发 1 条，仅作补充。

## 6. 值班与回滚

- 至少 2 名管理员扫码进告警群；人员离职在「告警设置」里移除。
- 策略先「停用」观察一天再删除；云函数回滚用控制台「版本管理」。
- `ops_*` 集合权限设为「所有用户不可读写」；`media_checks` 同理。

## 7. 官方文档

- 告警：https://developers.weixin.qq.com/miniprogram/dev/wxcloudservice/wxcloud/guide/operations/alarm.html
- 监控图表：https://developers.weixin.qq.com/miniprogram/dev/wxcloudservice/wxcloud/guide/operations/dashboard.html
- 日志服务：https://developers.weixin.qq.com/miniprogram/dev/wxcloudservice/wxcloud/guide/functions/logservice.html
- 资源点计费：https://developers.weixin.qq.com/miniprogram/dev/wxcloudservice/wxcloud/billing/Billing_Instructions.html
- 定时触发器：https://developers.weixin.qq.com/miniprogram/dev/wxcloudservice/wxcloud/guide/functions/triggers.html

## 8. 代码前提（本仓库已做）

- 8 个云函数的 main catch：业务错误照旧 `return { code, msg }`；**未预期异常**先 `console.error(JSON.stringify({level:'error', fn, action, openid: 脱敏, err, at}))` 再 `throw err`。
- 集合不存在（-502005）仍返回友好文案，不抛。
- 客户端 `client/utils/logger.js` 记录慢调用（≥800ms）与失败，但**不进平台告警**，只进实时日志，用于排查。
