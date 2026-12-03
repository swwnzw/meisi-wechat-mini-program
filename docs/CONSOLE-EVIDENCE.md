# 控制台配置留证清单

> 目的：把「只有开发者自己能看到的配置」变成可审计的截图证据。上线前逐项截图，命名 `YYYYMMDD-<环境ID>-<项>-<序号>.png`，同屏必须能看到：环境 ID、配置项名称、当前值、时间。

## 1. 数据库集合与权限

云开发控制台 → 数据库 → 每个集合 → 权限设置。

| 集合 | 权限 | 说明 |
| --- | --- | --- |
| users | 仅创建者可读写 | 本人资料 |
| stockings | 仅创建者可读写 | 档案 |
| events | 仅创建者可读写 | 穿着/清洗/损耗事件 |
| dicts | 仅创建者可读写 | 自定义品牌/颜色等 |
| feedbacks | 所有用户不可读写 | 仅云函数可写，客户端只能走 feedback 云函数 |
| media_checks | 所有用户不可读写 | 图片检测结果 |
| ops_errors / ops_alerts（若启用） | 所有用户不可读写 | 运维数据 |

## 2. 索引

| 集合 | 索引字段 |
| --- | --- |
| stockings | `_openid + deleted + state + createdAt`；`_openid + createdAt`；`_openid + brand` |
| events | `_openid + stockingId + createdAt`；`_openid + stockingId + type + createdAt` |
| dicts | `_openid + category + sortOrder` |
| users | `_openid`（唯一） |
| feedbacks | `_openid + createdAt`；`status + createdAt` |
| media_checks | `traceId`；`_openid + createdAt` |

> 索引不是越多越好：写多读少的集合只保留查询真正用到的组合。

## 3. 云存储权限

云开发控制台 → 存储 → 权限设置：**仅创建者可读写**。
- 图片路径：`stockings/<openid 片段>/...`，头像 `avatars/...`。
- 不允许「所有用户可读」——否则知道 fileID 就能看别人图片。

## 4. 云函数配置

| 函数 | 超时 | 内存 | 说明 |
| --- | --- | --- | --- |
| stocking | 20s | 256MB | 业务主函数 |
| stats | 20s | 256MB | 聚合统计 |
| seed | 20s | 256MB | 批量初始化 |
| login / dict / feedback / admin / mediacheck | 10s | 256MB | 其余 |

其他检查：
- 环境变量 `ADMIN_OPENIDS`：仅本人 openid，逗号分隔；不要写进代码仓库。
- 触发器：除 mediacheck 的消息推送绑定外，不配置定时触发器（未启用 monitor 时）。
- HTTP 服务 / 静态托管：**未开通**（本小程序不需要）。
- 云函数依赖：`wx-server-sdk` 锁定 `2.6.3`。

## 5. 消息推送（图片内容安全闭环必需）

公众平台 → 开发管理 → 消息推送：
- [ ] 已启用
- [ ] 云函数选择 `mediacheck`
- [ ] 事件类型包含 `wxa_media_check`

> 不配也能用：图片检测状态停留在 pending，risky 结果无法自动删除图片；配了才会走「检测到违规 → 删文件 + 从档案摘掉」。

## 6. 隐私与合规

公众平台 → 设置 → 服务内容声明 → 用户隐私保护指引：
- [ ] 已声明收集的信息：图片（相册）、昵称头像、剪贴板写入、设备信息（型号/系统/微信版本）
- [ ] 已说明用途：图片用于档案展示（内容安全检测）、昵称头像用于展示、剪贴板仅写入反馈文本、设备信息仅用于问题定位
- [ ] 状态为「已通过」

## 7. 告警

见 `docs/ALERTING.md`：基础告警渠道、自定义告警规则、告警群成员，各截一张图。

## 8. 越权自测（第二账号）

用另一个微信号（非管理员）验证：
- [ ] 衣橱看不到 A 的档案（列表为空）
- [ ] 统计为 0
- [ ] 直接用已知 `_id` 调 `stocking.get` 返回「档案不存在或无权访问」
- [ ] `admin.overview` 返回 403「当前账号没有开发者权限」
- [ ] A 自己可以正常读取（正向对照）

## 9. 备份与恢复

- [ ] 控制台「数据库 → 导出」可导出 stockings/events/dicts/users（JSON），记录最近一次导出时间
- [ ] 应用内「设置 → 数据管理 → 导出备份」可用（复制 JSON 到剪贴板）
- [ ] 清空/注销类操作前必须已导出备份（流程里有提示）
