# 丝物手记（微信云开发版）

原生微信小程序 + 微信云开发（云函数 / 云数据库 / 云存储）实现的私密丝袜档案应用。
**不使用** uni-app、Vue、若依 / Spring 或任何自建后端；客户端不直接访问数据库，全部读写走云函数并以 OpenID 隔离。

- 当前版本：**v2.0.0**（成熟度优化版，审查与优化记录见 [AUDIT-2026-12.md](AUDIT-2026-12.md)，测试结果见 [TEST-REPORT.md](TEST-REPORT.md)）
- 代码仓库（同源双远程，`main` 分支同时跟踪）：
  - GitHub：https://github.com/swwnzw/meisi-wechat-mini-program
  - Gitee：https://gitee.com/swwn/meisi-wechat-mini-program
  - 一条命令推送两边：`pwsh -File .\scripts\push-all.ps1 -Message "提交说明"`
  - **GitHub 偶发连不上**（`Failed to connect to github.com port 443` / `Recv failure: Connection was reset`）属常见网络问题：脚本本身已对 `origin` 重试 3 次，若仍失败，**不要回滚提交**，等网络恢复后重跑同一条命令即可（脚本会先对齐差量，只补推缺的那一边）。
- AppID：`<你的小程序AppID>`

> **首次使用（本地配置文件，均已被 .gitignore 忽略、不会提交）**
> 1. 复制 `client/config.example.js` → `client/config.js`，把你自己的云环境 ID 填进 `ENV_ID`；
> 2. 复制 `project.config.example.json` → `project.config.json`，把 `appid` 换成你自己的小程序 AppID；
> 3. （可选）复制 `project.private.config.example.json` → `project.private.config.json`。
>
> 仓库里不包含真实的环境 ID、AppID、本机路径、个人档案数据与账号信息；示例文件里全部是占位符。


- 小程序根目录：`client/`（`project.config.json` 中 `miniprogramRoot=client/`）
- 云函数根目录：`cloudfunctions/`

---

## 1. 目录结构

```
miniprogram/
├─ project.config.json          # appid / miniprogramRoot=client/ / cloudfunctionRoot=cloudfunctions/ / urlCheck=false
├─ README.md
├─ AUDIT-2026-12.md             # 成熟度审查与 v2.0 优化报告
├─ TEST-REPORT.md               # 接口 / 页面 / 交互测试报告
├─ RELEASE-PLAN-v2.0.0.md       # 上线计划（角色 RACI / 里程碑 / 门禁 / 风险 / 回滚）
├─ RELEASE-CHECKLIST.md         # 上线前 46 项检查清单
├─ RELEASE-NOTES-v2.0.0.md      # 版本说明与提审备注
├─ UI-LAYOUT-SPEC.md           # 页面布局规范（每个页面的功能位置与理由）
├─ PRIVACY-GUIDELINE-COPY.md    # 隐私保护指引 / 备案 / 提审的可复制文案包
├─ client/                      # 小程序端
│  ├─ app.js  app.json  app.wxss
│  ├─ config.js                 # ENV_ID（云环境 ID）/ APP_VERSION 等配置
│  ├─ sitemap.json
│  ├─ custom-tab-bar/           # 自定义悬浮毛玻璃底栏（tabBar.custom=true；tab 页 onShow 同步选中态）
│  ├─ pages/
│  │  ├─ index/                 # 首页：问候 + 「我的丝袜」六格总览（可点直达）+ 待办 + 最近添加 + 快捷操作
│  │  ├─ bills/                 # 我的衣橱：分页 + 搜索（防抖 / 历史）+ 状态筛选 + 排序弹层 + 长按菜单
│  │  ├─ detail/                # 档案详情：图片九宫格 + 生命周期 + 「记录」卡（全部/损耗）+ 编辑/更多
│  │  ├─ record/                # 记一笔 / 编辑档案：分组表单 + 图片压缩上传 + 底部固定保存栏
│  │  ├─ stats/                 # 统计：概览（含状态分布）/ 使用（穿着次数·待报废）/ 趋势 / 成本 / 维度 五段
│  │  ├─ gallery/               # 图片档案：双列瀑布流 + 状态筛选 + 懒加载
│  │  ├─ settings/              # 我的：资料卡 + 三个趣味入口（今日穿哪条 / 随便翻一条 / 衣橱体检）+ 设置按钮 + 小贴士
│  │  ├─ prefs/                 # 设置：账号与资料 / 数据管理 / 意见反馈 / 关于·帮助·隐私 / 退出登录
│  │  ├─ feedback/              # 意见反馈：问题描述（草稿自动保存）+ 联系方式 + 自动附带环境信息，提交到云端 feedbacks（限流 + 内容筛查）
│  │  ├─ about/                 # 关于与隐私：版本、数据存储说明、隐私政策、用户协议、使用帮助
│  │  ├─ login/                 # 登录：微信一键登录 / 切换账号说明（退出后不再自动登录）
│  │  ├─ user/                  # 用户管理：头像（相册/相机 + 压缩）、昵称、账号标识、切换账号
│  │  ├─ data/                  # 数据管理：导出备份（JSON 复制）+ 清空全部数据（双确认）+ 注销账号（三步确认）
│  │  └─ admin/                 # 开发者后台（隐藏）：长按设置页底部版本号 5 次进入；概览 / 反馈处理 / 数据巡检 / 工具
│  ├─ components/
│  │  ├─ feedback/              # 自定义提示：toast / 居中确认框 / 底部菜单 / loading（替代原生弹窗）
│  │  ├─ nav-bar/               # 沉浸式顶部导航：状态栏/胶囊自适应 + 毛玻璃 + 返回/标题/品牌
│  │  └─ option-sheet/          # 底部选择器：选项右侧单选圆点 + 选中对勾
│  ├─ utils/
│  │  ├─ cloud.js               # 云函数调用封装（统一错误提示 / 图片上传）
│  │  ├─ store.js               # 跨页状态：脏标记 / tab 跳转意图 / 带 TTL 缓存（减少云函数调用）
│  │  ├─ bus.js                 # 极简事件总线（ui.js 与 feedback 组件通信）
│  │  ├─ tabbar.js              # 自定义底栏显隐（弹层/遮罩出现时收起）
│  │  ├─ wardrobe.js            # 衣橱条目轻量读取（随机推荐 / 衣橱体检 / 「穿一条」清单，带 20s 缓存）
│  │  ├─ format.js              # 日期、金额、标题、防抖等格式化
│  │  ├─ constants.js           # 状态机、动作、字典分类、统计维度等常量
│  │  └─ ui.js                  # toast / 确认框 / 输入框 / 动作菜单 / loading（优先自定义组件，无组件时原生兜底）
└─ cloudfunctions/
   ├─ login/                    # 登录 / users upsert
   ├─ stocking/                 # 档案主函数（增删改查 + 状态机 + 事件流水 + 导出 + 清空）
   ├─ stats/                    # 统计聚合
   ├─ dict/                     # 字典 list / add
   ├─ seed/                     # 幂等写入 8 类字典种子
   ├─ feedback/                 # 意见反馈：入库 + 限流 + 内容筛查
   ├─ mediacheck/               # 图片内容安全：mediaCheckAsync 送检 + 违规回调
   └─ admin/                    # 开发者后台：白名单校验 + 概览 / 反馈处理 / 巡检 / 清理测试数据
```

> 每个云函数只有 `index.js` + `package.json`（依赖仅 `wx-server-sdk`），不含 `node_modules`；部署时由开发者工具「云端安装依赖」安装。

---

## 2. 部署步骤（从零到可运行）

### 2.1 导入项目

1. 打开微信开发者工具 → 「导入项目」。
2. 目录选择本文件夹：`miniprogram/`（不要选 `client/`，项目根在这里）。
3. AppID 填 `<你的小程序AppID>`（或使用自己的测试号，记得同步修改 `project.config.json` 的 `appid`）。
4. 导入后确认：详情 → 本地设置 → 小程序根目录为 `client/`、云函数根目录为 `cloudfunctions/`（由 `project.config.json` 自动读取）。

### 2.2 开通云开发并创建环境

1. 开发者工具工具栏点击「云开发」→ 开通（首次会提示创建环境）。
2. 新建环境（例如 `stockings-prod`），等待初始化完成。
3. 在「云开发控制台 → 设置 → 环境 ID」复制环境 ID，填到 `client/config.js`：

```js
module.exports = {
  ENV_ID: '你的云环境ID', // 例如 'stockings-prod-1gxxxxxx'
  // ...
}
```

> 未填写时会退化为「默认环境」（即开发者工具当前选中的云环境）；正式发布前务必填写，`config.js` 里的占位文案会被自动忽略。

### 2.3 上传并部署 7 个云函数

在开发者工具左侧资源管理器展开 `cloudfunctions/`，分别右键以下 8 个目录 → **上传并部署：云端安装依赖（不上传 node_modules）**：

| 云函数 | 作用 |
| --- | --- |
| `login` | 用 OPENID 在 `users` 集合 upsert 用户，返回 `{code, openid, user}` |
| `stocking` | 档案增删改查、生命周期流转、事件流水 |
| `stats` | 概览 / 状态 / 维度 / 趋势 / 成本 / 使用 / 待办 |
| `dict` | 字典 `list` / `add` |
| `seed` | 幂等写入 8 类字典种子（品牌/颜色/款式/材质/渠道/尺码/季节/场景） |
| `feedback` | 意见反馈入库 + 限流 + 内容筛查 |
| `admin` | 开发者后台：白名单校验 + 概览 / 反馈处理 / 数据巡检 / 清理测试数据 |
| `mediacheck` | 图片内容安全：异步送检 `mediaCheckAsync` + 违规回调（删文件、摘图） |

部署完成后可在「云开发控制台 → 云函数 → 函数列表」看到 8 个函数。

> `admin` 云函数的白名单写在 `cloudfunctions/admin/config.local.js`（已 gitignore，不会进公开仓库）或环境变量 `ADMIN_OPENIDS`（逗号分隔的 openid）。未配置时只有微信开发者工具里能看到入口提示，普通用户长按也进不去。

**命令行部署（可选，适合批量）**：必须带 `-r`（云端安装依赖），否则线上会报 `Cannot find module 'wx-server-sdk'`。

```powershell
# 逐个部署更稳（同时部署多个时，前一个函数可能仍处于 Updating 状态导致失败）
foreach ($f in @('login','stocking','stats','dict','seed','feedback','admin')) {
  & '<微信开发者工具安装目录>\cli.bat' cloud functions deploy `
      --env <你的环境ID> --names $f -r --project .\miniprogram
  Start-Sleep -Seconds 8
}
```

### 2.4 集合、权限与索引

集合**不再需要手工创建**：部署 `seed` 云函数后，在小程序「我的 → 初始化字典」或首次进入首页时调用一次，`seed` 会先尝试 `db.createCollection` 创建 4 个集合（已存在则忽略），再写入字典种子。

| 集合 | 用途 |
| --- | --- |
| `users` | 用户资料（openid、昵称、头像、创建/最近登录时间） |
| `stockings` | 档案主数据（品牌/颜色/款式/…/状态/计数/软删除） |
| `events` | 事件流水（create / wear / wash / damage / retire / resume） |
| `dicts` | 字典（8 类，按用户隔离） |

> 若云环境权限不允许云函数建集合，可在云开发控制台 → 数据库手动创建同名集合（名称必须完全一致），再调用一次「初始化字典」。`seed` 的返回里 `createdCollections` 会列出本次自动创建的集合。

**权限建议**：4 个集合均设为「仅创建者可读写」。
本项目客户端 **不直接读写数据库**，所有读写都经云函数（管理员权限）完成，并用 `cloud.getWXContext().OPENID` 过滤 `_openid`。因此也可以更严格地设为「所有用户不可读写」，不影响功能。

**建议索引**（数据库 → 集合 → 索引管理）：

| 集合 | 索引字段 |
| --- | --- |
| `users` | `_openid`（升序） |
| `stockings` | `_openid` + `deleted` + `state` + `createdAt`（降序）；另可加 `hasImage`、`purchaseDate`、`price` 单字段索引 |
| `events` | `_openid` + `stockingId` + `createdAt`（降序）；`_openid` + `type` + `createdAt`（降序） |
| `dicts` | `_openid` + `category` + `sortOrder`（升序） |

> 云数据库对 `_openid`、`_id` 等字段有默认索引；数据量较大（万级）时再补复合索引即可，个人使用可先跳过索引创建。

### 2.5 运行

1. 点击「编译」，首页显示问候与「我的丝袜」六格总览（首次为 0 件）。
2. 点击首页「记一笔」或衣橱页右下角「记一笔」，填写品牌、价格等并保存。
3. 第一次进入「记一笔」时，若字典为空会自动调用 `seed` 初始化 8 类字典；也可以在「我的 → 初始化字典」手动触发（幂等，可重复点击）。
4. 首页任一状态数字（在用 / 待洗 / 损耗 / 已报废 / 回收站）都能一次点击直达衣橱页对应清单；衣橱页点档案进入详情，按状态执行「穿一件 / 洗好了 / 登记损耗 / 报废 / 恢复使用」，首页与统计页会在下次进入时自动刷新（脏标记驱动，不需要手动刷新）。
5. 「我的 → 数据管理」可导出全部数据（JSON 到剪贴板，自行保存备份）或清空全部数据（需二次输入「确认清空」）。

> `seed` 云函数需要在小程序内调用（依赖 `OPENID`）。若在云开发控制台「测试」里手动执行，没有用户身份会返回 `{code:401}`，属正常现象。

---

## 3. 数据模型

### stockings（档案）

| 字段 | 说明 |
| --- | --- |
| `_id` / `_openid` | 主键 / 归属用户（云函数写入，全部查询按它过滤） |
| `brand` `color` `style` `material` `channel` | 品牌 / 颜色 / 款式 / 材质 / 渠道 |
| `price` `quantity` `purchaseDate` | 单价 / 数量（拆分后每条为 1）/ 购买日期 `YYYY-MM-DD` |
| `size` `season` `denier` `scenario` | 尺码 / 季节 / D 数 / 场景 |
| `tags` `note` `images` `hasImage` | 标签 / 备注 / 图片 `[{fileID,width,height}]` / 是否有图（用于图集筛选） |
| `searchText` | 冗余检索字段（品牌/颜色/款式/备注/标签等拼接小写，支持关键字搜索） |
| `state` | `NEW` / `IN_USE` / `NEED_WASH` / `DAMAGED` / `RETIRED` |
| `wearCount` `washCount` `damageCount` | 穿着 / 清洗 / 损耗次数 |
| `lastWorn` `lastWashed` `retiredAt` | 最近穿着 / 最近清洗 / 报废时间（ISO 字符串） |
| `createdAt` `updatedAt` `deleted` `deletedAt` | 建档 / 更新 / 软删除标记 / 删除时间 |
| `batchId` | 数量 > 1 拆分时的批次号 |

### events（事件流水）

`{ _openid, stockingId, type, fromState, toState, detail, note, createdAt }`

- `type`：`create` / `wear` / `wash` / `damage` / `retire` / `resume`
- `detail`：损耗事件含 `damageType` / `damageLevel` / `damagePart` / `remark`

### dicts（字典）

`{ _openid, category, value, sortOrder, createdAt, seeded? }`，`category` ∈ `brand/color/style/material/channel/size/season/scenario`。

### users（用户）

`{ _openid, openid, nickname, avatarUrl, createdAt, lastLoginAt }`

---

## 4. 云函数接口

所有云函数成功返回 `{ code: 0, data }`，业务失败返回 `{ code: 4xx, msg }`（`login` 额外在顶层返回 `openid`、`user`）。

### login

| 入参 | 说明 |
| --- | --- |
| `nickname?` / `avatarUrl?` | 可选，传入时更新用户资料 |

返回：`{ code: 0, openid, user }`；`users` 按 `_openid` upsert。

### stocking（按 `event.action` 路由）

| action | 入参 | 说明 |
| --- | --- | --- |
| `list` | `page` `pageSize`(1~50) `view=active/trash/retired` `state`（字符串或数组）`brand` `batchId` `keyword`(≤40) `hasImage` `sort=createdAt/purchaseDate/price` `order=desc/asc` | 分页列表 + 筛选 + 搜索；额外返回 `sum:{amount,count}`（当前筛选集合计），列表字段已做投影（不含 `_openid`/`searchText`） |
| `get` | `id` | 单条档案 |
| `create` | `data:{brand,color,style,material,channel,price,quantity,purchaseDate,size,season,denier,scenario,tags,note,images}` | 数量 > 1 时拆成 N 条（每条 `quantity=1`，同 `batchId`），每条写 1 条 `create` 事件 |
| `update` | `id` + `data`（白名单字段） | 编辑档案（不改变状态） |
| `remove` | `id` | 软删除 `deleted=true` |
| `restore` | `id` | 从回收站恢复 |
| `force` | `id` | 彻底删除，级联删除该档案的 `events`（需先软删除） |
| `wear` | `id` | `NEW/IN_USE → NEED_WASH`，`wearCount+1`、`lastWorn` |
| `wash` | `id` | `NEED_WASH → IN_USE`，`washCount+1`、`lastWashed` |
| `damage` | `id` + 可选 `damageType/damageLevel/damagePart/remark` | 非 `RETIRED → DAMAGED`，`damageCount+1`，写损耗事件 |
| `retire` | `id` | 非 `RETIRED → RETIRED` |
| `resume` | `id` | 仅 `DAMAGED → IN_USE` |
| `events` | `id` `page` `pageSize` | 事件流水分页（倒序） |
| `damages` | `id` `page` `pageSize` | 损耗事件分页 |
| `export` | — | 整库导出 `{version,exportedAt,user,stockings,events,counts}`（档案 ≤2000 / 事件 ≤5000，已剔除 `_openid`、`searchText`） |
| `purge` | `confirm:'DELETE-ALL'`（缺失返回 400） | 物理删除当前用户全部 `stockings`/`events`/`dicts`，返回 `{counts,purgedAt}`；不影响其他用户 |

**参数校验（v2.0）**：`pageSize` 1~50，字符串按字段截断（品牌等 ≤20、备注 ≤500、标签 ≤12×20、图片 ≤9），`price` 0~99999，`quantity` 1~20，`purchaseDate` 必须是真实存在的 `YYYY-MM-DD`，`state` 白名单；非法参数返回 400。写操作限流：`create` 30 次/分钟、其它 60 次/分钟，超限 429。

**内容安全**：`create`/`update` 会对品牌与备注调用 `msgSecCheck`；**失败开放**（未认证 / 无权限 / 超时时放行并告警），不会因为内容安全不可用导致建档失败。

**状态机守卫**：非法流转直接返回 `{code:400, msg}`，**不写事件、不更新数据**；所有操作先按 `_id + _openid` 校验归属。

### stats（按 `event.action` 路由）

| action | 入参 | 返回要点 |
| --- | --- | --- |
| `overview` | — | 在用口径（排除已删除与 `RETIRED`）：`total` `totalAmount`（在用口径）`totalAmountAll`（含已报废，首页/我的/统计统一展示）`monthAmount` `monthNew` `wears`；**v2.0 追加** `totalAll`（全部未删除）`retired`（已报废）`trashed`（回收站） |
| `states` | — | 全部未删除档案的状态分布 `list:[{state,count}]` |
| `dimension` | `dim`（brand/color/style/material/channel/size/season/scenario）`period`（all/month/year/days90）`limit` | `[{value,count,amount}]` 按数量倒序 |
| `trend` | `months`（默认 12） | 近 N 月 `[{month,label,count,amount}]`（按购买日期，缺省用建档时间） |
| `cost` | — | `totalAmount` `totalWears` `avgCost`（总花费÷总穿着）`neverWorn` `highest`（成本最高 Top5）`lowest`（成本最低 Top5） |
| `todos` | — | `wash`（待洗）/ `damage`（损耗）/ `idle`（90 天未穿）各含 `count` 与最多 20 条列表 |
| `home` | — | 首页合并接口：`{overview, states, todos, recent}`，一次调用返回首屏所需全部数据 |
| `snapshot` | — | 统计合并接口：`{overview, states, trend, cost, dimension}`，一次返回统计页 5 个区块 |

### dict

| action | 入参 | 说明 |
| --- | --- | --- |
| `list` | `category?` | 不传返回 `{map, items, total}`（8 类分组）；传则返回该分类列表 |
| `add` | `category` `value` | 去重后新增，返回 `{item, duplicated}` |

### seed

无 action；按当前 `OPENID` 幂等写入 8 类字典（重复执行只补缺失项），返回 `{inserted,total,categories,seededAt}`。

---

## 5. 图片与云存储

- 记一笔时 `wx.chooseMedia` 选择图片 → 通过 `wx.cloud.uploadFile` 上传到云存储 `stockings/` 目录，数据库只存 `cloud://` 文件 ID。
- 展示图片时直接使用 `<image src="cloud://...">`（基础库 2.2.3+ 原生支持云文件 ID），无需 `getTempFileURL` 换取临时链接。
- 图集与详情页用 `wx.previewImage` 预览（`urls` 直接传云文件 ID）。
- 上传头像到 `avatars/` 目录，并写回 `users.avatarUrl`。

云存储权限：默认「仅创建者可读写」即可；客户端只上传自己的图片，展示时通过云文件 ID 访问。

---

## 6. 真机调试与域名说明

- 云开发调用（`wx.cloud.callFunction` / `wx.cloud.uploadFile` / `<image src="cloud://">`）走微信内部通道，**不需要配置 request / uploadFile / downloadFile 合法域名**，真机预览、体验版、正式版均无需添加域名。
- 开发者工具里若仍看到「不在以下 request 合法域名列表中」的提示，通常是旧缓存或非云开发写法；本项目不发起任何 `wx.request`。
- 真机调试建议：开发者工具「详情 → 本地设置」勾选「不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书」，方便本地调试；上线时云开发无需域名白名单。
- 若之后接入自建图床 / 外部接口，才需要在「小程序后台 → 开发管理 → 开发设置 → 服务器域名」配置对应域名。
- 发布前请在小程序后台完善《用户隐私保护指引》（涉及头像、昵称、相册/摄像头选择图片）。

---

## 7. 验收自检

在项目根目录执行的结构与语法自检（ChatGPT / 开发者可直接复跑）：

| 检查项 | 结果 |
| --- | --- |
| JSON 可解析（`project.config.json`、`app.json`、`sitemap.json`、14 个页面 json、7 个云函数 `package.json`） | 全部通过 |
| `node --check` 检查全部 36 个 JS（客户端 29 + 云函数 7） | 36/36 通过 |
| `app.json` 的 14 个页面与 `client/pages/*` 目录一一对应（js/wxml/wxss/json 齐全） | 通过 |
| tabBar 4 个页面均在最外层 `custom-tab-bar/` 注册，图标为内联自绘 SVG（无 PNG / 无第三方图标库） | 通过 |
| 仓库无字体文件（无 `@font-face`）、无 `node_modules`、无第三方 JS | 通过 |
| `cloudfunctions/` 下 7 个云函数均含 `index.js` + `package.json`，依赖仅 `wx-server-sdk` | 通过 |
| 未创建 `node_modules`；未引用 `stockings/node_modules/@vue`（原生项目不需要 Vue） | 通过 |

复跑方式：

```powershell
# 1) JSON 解析
Get-ChildItem -Recurse -Filter *.json | ForEach-Object { Get-Content $_.FullName -Raw | ConvertFrom-Json | Out-Null }

# 2) JS 语法
Get-ChildItem -Recurse -Filter *.js | ForEach-Object { node --check $_.FullName }
```

---

## 8. 常见问题

| 现象 | 处理 |
| --- | --- |
| 提示「云函数未部署或环境 ID 不匹配」 | 确认 5 个云函数已「上传并部署：云端安装依赖」，且 `client/config.js` 的 `ENV_ID` 与环境一致 |
| 提示「云数据库集合不存在」 | 按 2.4 创建 `users` / `stockings` / `events` / `dicts` 四个集合 |
| 字典下拉为空 | 进入「我的 → 初始化字典」；或直接打开「记一笔」会自动 seed |
| 图片显示不出来 | 确认已开通云存储、上传成功；`images` 里存的是 `cloud://` 文件 ID |
| 长按删除后想找回 | 账单页切到「回收站」，长按选「恢复档案」；「彻底删除」才会级联删除事件 |
| 真机提示域名问题 | 云开发无需域名白名单；确认没有自行调用 `wx.request` 到外部接口 |
| 换了云环境 | 修改 `client/config.js` 的 `ENV_ID` 后重新编译；新环境需要重新部署云函数与创建集合 |

---

## 9. v2.0.0 变更摘要

完整的审查过程、问题清单与优化理由见 [AUDIT-2026-12.md](AUDIT-2026-12.md)，测试结果见 [TEST-REPORT.md](TEST-REPORT.md)。

### 9.1 新增 / 改进的功能

| 功能 | 位置 | 说明 |
| --- | --- | --- |
| 「我的丝袜」总览 | 首页 | 全部 / 在用 / 待洗 / 损耗 / 已报废 / 回收站 六格，点数字直达对应清单（tabBar 页用 `store.setIntent` 传筛选条件） |
| 最近添加 | 首页 | 最近 3 条档案预览，可进详情或「查看全部」 |
| 档案编辑 | 记录页 `record?id=` | 复用同一套表单，支持编辑与移除已有图片 |
| 搜索历史 | 衣橱页 | 本地保存最近 8 条，可点选 / 清空 |
| 排序筛选弹层 | 衣橱页 | 排序 + 正倒序收进底部弹层，顶部只留搜索 + 视图 + 状态芯片 |
| 同批次筛选 | 衣橱页 + `stocking.list` 的 `batchId` | 详情页「更多 → 查看同批次」可直接看拆分前的整批档案 |
| 记录卡（全部 / 损耗） | 详情页 | 把「事件流水 + 损耗记录」合并为一个卡内 tab |
| 数据导出 | 设置 → 数据管理 | `stocking.export` → JSON 字符串写入剪贴板，自行保存备份 |
| 清空全部数据 | 设置 → 数据管理 | `stocking.purge`，双确认 + 输入「确认清空」 |
| 开发者后台（隐藏） | 设置页底部版本号**长按 5 次** → `pages/admin/admin` | 云函数 `admin` 白名单校验；概览（用户/档案/事件/待处理反馈）、反馈处理（处理中/已处理/回复/删除）、数据巡检（测试档案/孤儿事件/图片不一致）、清理测试数据（需输入 `CLEAN-TEST`）；普通用户长按无反应 |
| 意见反馈 | 设置 → 意见反馈（`pages/feedback/feedback`） | 问题描述（5–500 字，草稿自动保存）+ 联系方式（选填）+ 自动附带版本/设备/来源页/脱敏账号；提交到云函数 `feedback` 入库（同一账号 10 分钟 1 次、24h 最多 3 条，内容经规则 + msgSecCheck 筛查，不合规直接拒绝）；不读取任何档案、图片或昵称 |
| 使用情况 | 统计页「使用」分段 | 累计穿着 / 平均每条 / 从未穿过 / 待报废 + 穿得最多 TOP5 + 破损待报废清单（来自 `stats.usage`；累计穿着只算在册，首页/概览的「累计穿着」含报废，二者口径已在页面注明） |
| 关于与隐私 | 新页面 `pages/about/about` | 版本、数据存储说明、隐私政策、用户协议、复制诊断信息 |
| 头像 / 昵称 | 我的 | 头像通过系统相册/相机选择（512px 压缩后上传）+ `type="nickname"` 昵称，保存写回 `users` |
| 状态说明 | 详情页生命周期 | 显示「当前状态 → 可用操作」，避免误操作 |
| 登录 / 退出 / 切换账号 | `pages/login/login` + `pages/user/user` | 微信一键登录；退出后本机不再自动登录并在登录页显示「上次登录账号」；切换账号：小程序固定跟随当前微信账号，需在微信「我 → 设置 → 切换账号」后重新打开；检测到 openid 变化会自动清空本地缓存，避免跨账号串数据 |
| 快照优先渲染 | 首页 / 统计 / 衣橱 / 图库 | 有本地快照时先出内容（3~20ms）再后台静默刷新，无快照才显示骨架屏 |
| 骨架屏 / 空态 / 错误重试 | 全部列表页 | 统一使用 `app.wxss` 的 `.skeleton` 等组件 |

### 9.2 性能

- `client/utils/store.js`：跨页脏标记 + 30s TTL 缓存，切 tab 不再无条件发云函数；写操作统一 `markAllDirty()`。
- `stocking.list` 服务端字段投影 + `sum` 聚合，列表只传展示必需字段。
- 图片：`chooseMedia` 只取压缩图，上传前再 `wx.compressImage`（1080px / quality 70），并发 ≤3；列表与图库 `lazy-load` + 宽高比占位。
- 搜索 350ms 防抖；统计页分段渲染且按脏标记刷新。

### 9.3 安全

- 全部读写经云函数并以 `_openid` 隔离；`update` 使用字段白名单，不能改 `state` / `_openid` / 计数。
- 入参校验与截断（见 §4），`pageSize` 上限 50，写操作 429 限流。
- 导出剔除 `_openid` / `searchText`；日志统一 `maskOpenid` 脱敏。
- 内容安全 `msgSecCheck` 失败开放；清空数据需 `confirm:'DELETE-ALL'` 且只删本人数据。

### 9.4 提示与选择体系（v2.1）

- 提示统一走自定义组件 `components/feedback`：toast（成功/失败图标 + 圆角胶囊）、居中确认框、底部选项菜单、带遮罩的加载。`utils/ui.js` 保持原有 API，页面挂载组件后自动接管；未挂载时回退原生弹窗，保证任意页面都能用。
- 所有可选控件都有视觉标识：下拉/展开有箭头，互斥选项右侧有圆形单选点（选中=主色实心+白色对勾），记录页与详情页的选项改为底部选择器 `components/option-sheet`（不再是系统滚轮），衣橱排序弹层每项都有单选标识。
- 「我的」页只保留用户真正会用的入口：资料、数据与备份、帮助与反馈、关于；与 tabBar 重复的入口（我的档案/统计）和技术类「高级选项」均已移除。

### 9.5 上线前检查（微信公众平台后台，代码已就绪）
1. **用户隐私保护指引**：勾选「头像、昵称」「相册（选择图片）」「摄像头（拍照）」并填写用途，否则正式版 `chooseMedia` / `chooseAvatar` 会被拦截。
2. **数据库权限**：`users` / `stockings` / `events` / `dicts` 设为「所有用户不可读写」（客户端不直连数据库，只需云函数可访问）。
3. **云存储权限**：保持「仅创建者可读写」。
4. **索引**：`stockings(_openid, deleted, state, createdAt)`、`events(_openid, stockingId, createdAt)`、`events(_openid, type, createdAt)`、`dicts(_openid, category, sortOrder)`。
5. **订阅消息**（可选）：需要先申请模板（如「待清洗提醒」）后再接定时提醒。
6. **客服**（可选）：后台配置客服后，可把「设置 → 意见反馈」的复制诊断信息升级为 `wx.openCustomerServiceChat`。



### 9.6 性能与代码体积（本轮实测）

**云调用次数**（越少越快，移动网络下每次往返 ~400ms）

| 路径 | 优化前 | 优化后 |
| --- | --- | --- |
| 首页冷启动 | 4 次 | **1 次**（`stats.home`） |
| 统计页冷启动 | 5 次 | **1 次**（`stats.snapshot`） |
| 统计页热路径 / tab 二次进入 | 5 次 | **0 次** |
| 衣橱 / 图库热路径 | 1 次 | **0 次** |
| 衣橱搜索（命中瞬间） | 1 次 | **0 次**（本地即时过滤，350ms 后再云端复核） |

**内容就绪耗时**（devtools 自动化实测，已剔除固定导航开销）

| 路径 | 优化前 | 优化后 | 倍数 |
| --- | ---: | ---: | ---: |
| 衣橱热路径 | 659 ms | **12 ms** | ~55× |
| 图库热路径 | 485 ms | **16 ms** | ~30× |
| 衣橱过期后再进（后台刷新） | 513 ms | **20 ms** | ~26× |
| 搜索输入到只剩匹配项 | 848 ms | **13 ms** | ~65× |
| 统计页热路径 | 4 ms / 5 次调用 | 9 ms / **0 次** | — |
| 冷启动首屏 | 525 ms | 505 ms | 受网络限制，收益主要是调用次数减 75% |

> 说明：**「快 100 倍」只在热路径成立**（本地快照直接出内容、0 云调用）；冷启动首屏仍受网络往返限制（~500ms），无法做到 100×。实测最高为搜索 65×、衣橱 55×。

**代码与包体积**

| 指标 | 优化前 | 优化后 | 变化 |
| --- | ---: | ---: | ---: |
| 源码总行数（js/wxml/wxss/json，含注释空行） | 12,392 | 8,308 | **-33.0%** |
| 其中可执行代码行 | 10,609 | 8,121 | -23.4%（同期新增登录页/合并接口/快照等约 400 行） |
| WXSS 行数 | 3,856 | 1,251 | **-67.6%** |
| 主包体积（client/） | 298,930 B (291.9 KB) | **273,085 B (266.7 KB)** | -8.6%，2 MB 上限的 13% |
| 单页面最大 JS | 20,451 B | 15,240 B | -25.5% |

### 9.7 视觉与导航（本轮）

- **底部导航改为自定义悬浮毛玻璃底栏**（`custom-tab-bar/`）：半透明 + `backdrop-filter` 模糊、大圆角胶囊悬浮、选中项软胶囊高亮，与页面内容分离更轻；`app.json` 开启 `tabBar.custom`。
- **底部图标改内联自绘 SVG**（base64 写在 `custom-tab-bar/index.wxss`），删除 8 张 PNG 图标，既减小包体也避免图标素材来源不清。
- **顶部改为沉浸式自定义导航**（`components/nav-bar/`）：读取状态栏高度与微信胶囊位置自适应，毛玻璃背景，支持「返回 + 标题」「品牌 + 标题」「纯透明」三种形态；所有页面统一接入。
- **个性化首页**：问候语按时间段（清晨/上午/中午/下午/傍晚/夜间）切换 Hero 渐变氛围色，配光斑与大圆角数据条。
- **统一细节**：卡片圆角 26rpx、柔和投影、主按钮渐变、遮罩轻微模糊、底部操作栏毛玻璃；弹层/遮罩/loading 出现时自定义底栏自动收起，避免浮在遮罩之上。

### 9.8 入口精简与趣味化（本轮）

- **首页**：「记一笔」和「穿一条」并排；「穿一条」直接列出当前可穿（全新 + 可穿）的档案，选一条即可记一次穿着，写后自动刷新首页与待办。
- **我的**：去掉数据概览，改为三个趣味入口——「今日穿哪条」（随机推荐，可换一条 / 就它了）、「随便翻一条」（随机打开一份旧档案）、「衣橱体检」（从未穿过 / 待洗 / 60 天没穿 / 损耗四项体检与建议），底部一个「设置」按钮和随机小贴士。
- **新增设置页**（`pages/prefs`）：账号与资料、数据管理、意见反馈、关于·帮助·隐私、退出登录，是账号/数据/帮助的唯一入口。
- **重复清理**：我的页「数据概览 + 数据管理」、设置里「使用帮助 + 关于」两个同页入口、详情页「更多」里重复的「编辑档案」、用户管理页底部重复的账号隔离提示、关于页重复的应用名称与版本号，全部合并为单一入口。
- 文案同步更新：帮助/协议里「我的 → 数据与备份」改为「设置 → 数据管理」。

### 9.9 代码清理、字体许可与安全加固（本轮）

- **死代码**：删除未使用的 `bus.once/off`、`store.isDirty/snapshotClear 导出`、`stats.FIELDS.overview` 等；合并 data/user/prefs 三个页面里与 `app.wxss` 重复的 `.entry-*`、`.footer-*`、`.error-*` 样式；删除首页/登录/关于的遗留无用样式（约 40 行 WXSS）。
- **资源收敛**：8 张 PNG 图标改为自绘 SVG，`client/images/` 目录已移除；包体积约减少 12 KB。按去注释/压缩估算，客户端约 **268.8 KB**（源码含注释 339.4 KB，注释在上传压缩时剥离），仍为 2 MB 上限的约 13%。
- **注释**：为 439 个函数/方法补了中文注释（约 1,166 行），并保留每个 JS 的文件职责说明；注释不进入上传包。
- **字体**：全站只有系统字体栈（`-apple-system, BlinkMacSystemFont, "PingFang SC", ...`），没有 `@font-face`、没有字体文件；系统字体由操作系统/微信运行时提供，**不随包分发，无字体授权问题**，也就没有字体可删。
- **云函数**：全量 action 与客户端调用逐一比对，**没有 debug/test/维护型后门路由**；`seed` 移除客户端可触发的 `db.createCollection`；handler 查表改为 `hasOwnProperty`。
- **安全加固**：导出补 `totals/truncated/dicts`；彻底删除与清空会删除云端图片；图片与头像只接受 `cloud://`；内容安全检测扩展到所有用户可写文本；状态流转改 CAS；读接口补限流；`wx-server-sdk` 锁定 `2.6.3`；删除本地 pre-privacy 备份分支。
- **合规文件**：新增 `LICENSE`（MIT）、`THIRD-PARTY-NOTICES.md`（第三方依赖/字体/图标声明）、`SECURITY.md`（漏洞扫描结论、残余风险、控制台核对清单）。
- 详细结论与仍需在云开发控制台核对的 6 项，见 [SECURITY.md](SECURITY.md)。


### 9.10 数据页精简、反馈页、使用统计与图片档案（本轮）

- **数据管理页精简**：「数据概览」卡与「换手机 / 重装怎么办」入口移除（换手机说明已在关于页 FAQ），页面只保留「导出备份」与「清空全部数据」两件事，不再重复统计页的数据。
- **意见反馈独立成页并提交后台**（`pages/feedback/feedback` + 云函数 `feedback`）：问题描述（500 字上限，少于 5 字拦截，草稿自动保存/恢复）、联系方式（选填）、自动附带版本 / 设备型号 / 系统 / 微信版本 / 来源页面 / 脱敏账号 ID；点「提交反馈」后写入云端 `feedbacks` 集合，同一账号 **10 分钟内只能提交 1 次**、24 小时最多 3 条，内容先过规则筛查（空白/过短/刷屏/网址与引流词）再过 `msgSecCheck`，不合规直接拒绝并给出原因。客户端只读当前页面上下文，**不读取档案、图片、昵称**；提交成功后输入框清空、草稿删除，页面显示「你上次提交：时间 · 待处理」。
- **统计新增「使用」分段**（`stats.usage` + `stats.snapshot.usage`）：累计穿着、平均每条穿着次数、从未穿过、待报废数量、穿得最多 TOP5、破损待报废清单（含「待报废」标签与损耗次数）。数据与概览的「累计穿着」同源（都用 `wearCount` 求和），不额外增加云调用：snapshot 一次返回 5 个分段所需数据。
- **图片档案**：为 15 条真实档案各配 2 张示意图（640×800 JPEG，共 30 张，云端 `stockings/real/` 目录），衣橱列表显示缩略图、详情页九宫格、图库瀑布流均已打通。图片为按品牌/颜色/厚度生成的示意图，后续可直接在「编辑档案」里替换为实拍图。
- **性能实测**（devtools 自动化 + 云端 60 条压力数据，15 条 → 75 条）：

| 项目 | 15 条 | 75 条 | 说明 |
| --- | ---: | ---: | --- |
| `stats.snapshot` 云调用 | ~489 ms | ~447 ms | 与条数无关，一次取全 5 段 |
| `stocking.list` 30 条 | ~517 ms | ~460 ms | 分页 + 字段投影，条数不敏感 |
| 衣橱列表渲染（setData） | 37 ms | 106 ms | 200 行时 222 ms，仍在 1 帧~2 帧内可接受 |
| 统计 Tab 本地切换 ×3 | 266 ms | 289 ms | 只切 tab 不重新请求 |

  > 结论：**数据量增加不会明显卡顿**——耗时主要在云函数往返（约 0.4–0.6 s，与条数基本无关），列表渲染 75 条约 0.1 s；真正影响首屏的是网络往返，已有快照优先渲染兜底。



### 9.11 真实使用/破损/报废历史与反馈后台（本轮）

- **真实历史数据**：给 15 条真实档案补齐使用轨迹 —— 在册 12 条（可穿 7 / 待洗 3 / 损耗 2）+ 报废 3 条；累计穿着 **42 次**（在册 37 次）、清洗 37 次、破损 6 次（勾丝/破洞/抽丝/起球，其中 1 次恢复后继续穿）、报废 3 条；时间线铺在 2026-11-06 ～ 12-02，事件流水共 100+ 条（create/wear/wash/damage/resume/retire）。
- **统计口径说明**：首页与统计概览的「累计穿着」含报废档案（42），统计「使用」分段只算在册（37，平均每条 3.1 次、从未穿过 0、待报废 2）；首页六格 = 全部 15 / 在用 12 / 待洗 3 / 损耗 2 / 报废 3 / 回收站 0，累计花费 ¥475.34（在册 ¥400.11）。
- **反馈后台**：新增云函数 `feedback`（集合 `feedbacks`，懒创建）：
  - `submit`：5–500 字、去零宽/HTML、必须含中文或字母、刷屏判定、引流/网址词表直接 403、`msgSecCheck` 命中拒绝；限流 **10 分钟 1 次**、24h 最多 3 条、24h 内相同内容拒绝；成功后入库 `content/contact/version/device/page/status/createdAt`；
  - `latest`：只返回本人最近一条的精简字段（不含 `_openid`），用于页面显示「上次提交」；
  - `removeMine`：仅测试清理用，需 `confirm:'DELETE-MY-FEEDBACK'`。
  - 客户端 `cloudApi.feedback(action, payload)` 统一封装；点「提交反馈」时按 403/429 分别弹窗提示（过短、含广告、太频繁等），提交成功清空输入并删除草稿。
- **图库口径**：图库默认只列在册档案，当前 12 件 × 2 张 = 24 张；报废档案的图仍保留在详情页，回收站清空时才删云端文件。
- **测试**：17 个自动化套件共 **441 项全部通过**（新增 v17 35 项覆盖历史数据分布/事件流水/反馈限流与筛查）；详见 [TEST-REPORT.md](TEST-REPORT.md) §22。

### 9.12 开发者后台（本轮）

- **不做独立 Web 管理端**：需要额外静态托管 + HTTP 触发器 + 另一套登录体系；改为「小程序内隐藏页面 + 服务端 openid 白名单」，复用微信身份，零额外部署。
- **入口**：设置页（`pages/prefs`）最底部版本号**长按 5 次** → 调 `admin.whoami`，是白名单账号才 `navigateTo('/pages/admin/admin')`；普通用户长按无反应、页面提示「没有开发者权限」。
- **白名单**：`cloudfunctions/admin/config.local.js` 的 `openids`（已 gitignore，随云函数部署但不进公开仓库）或环境变量 `ADMIN_OPENIDS`（逗号分隔）；两种都不配时 `whoami` 返回 `adminsConfigured:false`，入口不开放。
- **页面四个页签**：
  - 概览：用户数 / 档案总数 / 在用 / 报废 / 事件数 / 待处理反馈 + 今日新增、近 7 天、含图档案、回收站、云环境；
  - 反馈：按「待处理 / 处理中 / 已处理 / 全部」筛选，点开看全文与环境信息，可回复（≤300 字）、标记处理中/已处理、删除（需确认）；
  - 数据：巡检 —— 测试档案数、孤儿事件（抽样最近 200 条）、图片字段不一致、在用/未处理反馈；「清理测试数据」需再输入 `CLEAN-TEST`；
  - 工具：脱敏账号标识（可复制）、白名单状态、入口说明。
- **服务端保护**：`admin` 云函数每个动作都先 `cloud.getWXContext().OPENID` 校验白名单，非管理员一律 403；`feedbackRemove` / `cleanupTest` 需显式 confirm 字符串；所有写操作记录 `handledBy`（脱敏 openid）。
- **测试**：v18 29 项（入口/权限/概览/反馈状态流转/删除/巡检/清理/真实档案数量不变）全通过；普通人发起 `whoami` 只返回 `isAdmin:false`，不泄露任何数据。

### 9.13 响应时间优化与上线评审（本轮）

- **诊断**：慢的主因不是统计算法，而是「串行云调用次数」与「等待期间无反馈」。单次云调用本身约 0.45–0.55 s，冷启动更慢；旧实现首页先 `ensureLogin` 再请求、详情页串行 3 次调用（档案被读 3 次）、统计每次切维度全表重算、列表一次请求 count + query + sum 三次扫描。
- **改动**（客户端 + 2 个云函数，已重新部署 `stats` / `stocking`）：
  - `stocking` 新增 **`detail`** 动作：一次返回档案 + 首页事件 + 首页损耗（事件/损耗各 `Promise.all([count, 分页查询])`），详情页由 3 次云调用降为 1 次，客户端保留 `get + loadRecords` 降级路径应对旧版云函数；
  - `stocking.list`：去掉独立 `count()`，改为 `Promise.all([列表查询, needSum ? 一次聚合(金额+条数) : count()])`；
  - `stats`：`collect()` 内全表读取与回收站计数并行，`home()` 内统计与「最近 3 条」并行；
  - 首页与统计页：取消「先登录再请求」，登录与首页请求并行；
  - 登录成功后延迟 1.2 s 预取 `stats.snapshot`（默认「品牌 · 全部」）与 `dict.list`，统计页命中预取时先秒开再后台补最新（静默刷新，不闪烁）；
  - 只读请求 5 s 超时 + 失败自动重试一次（写动作永不重试、不超时），同参并发去重；
  - 新增 `client/utils/logger.js`（`wx.getRealtimeLogManager` 优先），`app.js` 补 `onError` / `onUnhandledRejection`，只记错误与耗时，不记档案内容。
- **实测（云调用耗时，3 次均值；页面级数字受 `switchTab` 自身约 3 s 阻塞影响，不作准）**：

  | 场景 | 优化前 | 优化后 |
  | --- | ---: | ---: |
  | 首页 `stats.home` | 505–551 ms | 约 450 ms（与登录并行） |
  | 统计 `stats.snapshot` | 461 ms | 约 438 ms，且命中预取时先渲染 |
  | 详情页（档案 + 事件 + 损耗） | **1338 ms**（3 次串行） | **546 ms**（`stocking.detail` 一次），约 −59% |
  | 衣橱列表 `stocking.list` | 455–560 ms（3 次扫描） | 458–502 ms（并行，重数据下更稳） |
  | 字典 `dict.list` | 冷启动 2192 ms | 登录后预取，5 分钟缓存 |

- **上线评审**：新增 [`docs/PRODUCTION-READINESS.md`](docs/PRODUCTION-READINESS.md)，按「顶级大厂上线标准」梳理 9 个维度（功能地图 / 合规审核 / 工程质量 / 性能容量 / 稳定性可观测 / 数据安全 / 运营增长 / 风险登记 / 30 项签字清单），逐项给出现状、缺口、优先级与动作；P0 缺口集中在备案、后台隐私指引、云开发付费环境、账号注销、图片内容安全、云函数告警与真机验证。
- **测试**：18 个套件 **470 项**全绿（原 441 + v18 29），真实档案 12 条在册 / 3 条报废、¥400.11、累计穿着 42，数据零污染。

### 9.14 账号注销、图片内容安全、告警与隐私（本轮）

- **账号注销**（设置 → 数据管理 → 危险操作 → 注销账号）：
  - `login` 云函数新增 `action: 'deleteAccount'`，必须显式传 `confirm: 'DELETE-MY-ACCOUNT'`；支持 `dryRun: true` 只统计不删除。
  - 删除顺序：云存储图片/头像（每批 50）→ `stockings`/`events`/`dicts`/`feedbacks` → `users` 文档；任一步失败返回 500 并提示「已删除的数据不会恢复」（幂等，可重试）。
  - 客户端三步确认（说明影响 → 输入「注销」→ 执行），成功后清本地缓存与登录态、回登录页；同一微信号再进入即为全新账号。
- **图片内容安全（异步）**：同步 `imgSecCheck` 已于 2021 年停止更新且限制 750×1334/1MB，本应用压缩后长边 1080 会超限，因此改为 `security.mediaCheckAsync`：
  - 新增 `mediacheck` 云函数：`submit`（≤9 张、只收 `cloud://`、逐张送检并写 `media_checks`，30 次/分限流）、`status`（按 fileID 返回 pass/review/risky）、`onPush`（处理 `wxa_media_check` 推送：risky 时删除文件并从档案 `images` 摘掉）。
  - 客户端：记录页上传成功后自动送检（去重、失败静默），详情页打开时过滤 `risky` 图片。
  - **需要在公众平台 → 开发管理 → 消息推送里把事件推送到云函数 `mediacheck`**，risky 结果才会自动闭环；未配置时图片停在 pending，不影响功能。
- **云函数可告警**：此前 8 个函数 catch 后统一 `return {code:500}`，平台的「错误次数」永远不增长 → 告警永远不响。现改为：业务错误（400/401/403/404/409/429）照旧返回 code；未预期异常先写结构化日志（`level=error` + 函数名 + action + 脱敏 openid + 错误摘要 + 时间）再 `throw`，让平台能统计错误次数。
- **隐私授权**：公众平台声明只是后台登记，代码侧还需在 `client/app.json` 开启 `"__usePrivacyCheck__": true`，首次调用相册/剪贴板/头像昵称等隐私接口时由框架拉起官方隐私弹窗；不注册自定义 `onNeedPrivacyAuthorization` 避免误 resolve 不存在的按钮 id。
- **运维文档**：新增 [`docs/GO-LIVE-MANUAL.md`](docs/GO-LIVE-MANUAL.md)（上线前手工操作指导书：部署自检、消息推送绑定、告警配置与验证、控制台留证、第二账号注销验证、隐私核对、真机抽测、签字清单）、[`docs/ALERTING.md`](docs/ALERTING.md)（告警能配什么/不能配什么、配置步骤、可回滚的验证方法、monitor 兜底方案）、[`docs/DEVICE-MATRIX.md`](docs/DEVICE-MATRIX.md)（6 机型 × 弱网/异常网络验收清单）、[`docs/CONSOLE-EVIDENCE.md`](docs/CONSOLE-EVIDENCE.md)（集合权限/索引/存储权限/函数超时/消息推送/隐私指引/越权自测的留证清单）、[`docs/CLOUDRUN-INTEGRATION.md`](docs/CLOUDRUN-INTEGRATION.md)（小程序 ↔ 微信云托管 Django 服务对接：`callContainer`、`X-WX-OPENID`、Django 中间件与控制台开关）。

### 9.15 体验增强、成就等级体系与五项缺陷修复（本轮）

体验增强：

- 分享卡海报：详情页「更多 → 生成分享卡」，Canvas 绘制 750×1200 卡片，可直接保存到相册。
- 粘贴智能拆档：记一笔「粘贴填充」可从剪贴板文本识别品牌/颜色/款式/材质/季节/场景/D数/价格/数量/尺码，只填空字段。
- 统计「偏好画像」：分类页展示 8 个维度的最高项与占比摘要（云函数一次算全维度）。
- 衣橱多选批量：批量穿一次 / 洗好了 / 删除（3 件一批并发），按钮上实时显示**可执行数量**，与该状态不符的档案置灰并自动跳过。
- 档案图片长按排序：设封面 / 前移 / 后移 / 删除，顺序即云端顺序。
- 意见反馈回推：反馈页显示开发者回复。
- 埋点设备维度与漏斗：`app_open → home_view → bills_view → detail_view → record_submit`。
- 后台（cloudrun-admin）：admin/viewer 角色分离、TOTP 两步验证、审计筛选与 CSV 导出、转化漏斗与设备分布看板。

成就等级体系（本轮重做）：

- 规则在客户端 `client/utils/achievements.js` 一处定义，云端只落库供排行榜读取，避免两端口径漂移。
- **9 枚徽章 × 5 级**，合计最高 45 级：开张（档案总数 1/3/10/30/60）、记一笔（记录数 1/5/15/40/100）、初次穿搭（穿着次数 1/5/20/60/150）、连击（连续记录天数 2/5/10/20/40）、穿着天数（7/30/90/180/365）、穿回本（最低单次成本 5/3/2/1/0.5，越低越好）、洗护达人（清洗次数 5/20/50/120/300）、断舍离（报废 1/3/8/20/40）、十条衣橱（档案 10/20/40/80/150）。越往后增长越陡，符合「越到后面越难」。
- 称号随等级变化：新来的 → 刚开张 → 有习惯的人 → 常客 → 熟练玩家 → 衣橱老手 → 整理达人 → 丝物专家 → 丝袜仙人。
- 入口在「我的」页**用户名右侧的 `Lv.N` 徽章**，点进去是成就页：等级卡（总等级 + 称号 + 进度条 + 已解锁 X/9）里**内嵌整面「勋章墙」**——每枚徽章一张小卡，标 `Lv.n` 与五个进度点，能看出「下一级还差多少」。
- **排行榜在「我的」页也能直接看**：资料卡下方一张「成就排行」卡，标题右侧显示 `第 N 名 · 共 M 人`，列出前三名（名次、昵称、`Lv.N`），自己不在前三时额外补一行高亮「（我）」；点卡片任意处进入成就页看完整榜单，加载失败显示「…点我重试」，无数据时提示先记一笔。
- 分工明确：**勋章只在等级卡里展示，排行榜只排名次/昵称/等级**（`等级排行` 卡不再混放徽章数），成就页底部另有「想看得更细」入口跳到统计页。
- 排行口径：等级在「我的」页与成就页都会顺手 `sync` 到云端，页面顺序是「先算并同步等级 → 再拉排行」；自己那一行用本地刚算的等级兜底并标「（我）」，没同步过等级的账号显示「未定级」，因此不会出现「资料卡 Lv.14、排行里还是 Lv.13」这种不一致。
- 字典新增入口在字段选择弹层里：点开「品牌/颜色/款式…」的选项面板，底部有「＋ 新增品牌」这类按钮（原来挂在字段标签右侧的内联「＋新增」已移除），新增成功后弹层里的选项与新值会立即刷新并选中。
- 新增云函数 `achievement`：`sync`（把 `achLevel/achUnlocked/achTitle/achUpdatedAt` 写到 `users`，不建用户、可重复调用）与 `rank`（读 `users` 内存排序，只返回昵称 + 脱敏账号 + 等级，不回 openid 明文；不依赖数据库索引）。
- 首次登录即解锁「开张」1 级，记录第一条时「记一笔」2 级——最低门槛刻意做得容易，先给正反馈。

五项缺陷修复（用户实测反馈）：

| 现象 | 根因 | 处理 |
| --- | --- | --- |
| 分享卡保存相册失败 | 页面调 `track()` 但没引入埋点模块，云端成功后抛 `ReferenceError`，被 catch 归一成「暂时连不上」 | 补齐 `utils/analytics` 引用；保存链路重写为 `requirePrivacyAuthorize → getSetting → authorize → saveImageToPhotosAlbum`，并区分未授权/隐私未声明/用户取消 |
| 批量操作失败 | 不是网络问题：`wash` 只接受「待洗」、`wear` 只接受「全新/可穿」，全选后状态不符的被云函数 400 拒绝 | 批量前按状态筛目标，按钮显示可执行数量、不可执行的自动跳过，结束提示「已处理 N 件，M 件状态不符已跳过」 |
| 保存修改「暂时连不上」 | 同一类 `track` 未引用导致的成功回调异常 | 补引用后保存成功；云端写入与提示均正常 |
| 品牌/材质/款式等不能添加 | 记录页只有「新增品牌」一个入口，其余 7 类维度无新增途径 | 改为 8 类维度（品牌/颜色/款式/材质/渠道/尺码/季节/场景）每个字段标题右侧都有「＋新增」，写入后立即回填并更新缓存 |
| 提交反馈后出现 `un…` 提示 | 反馈页同样缺 `track` 引用，成功回调抛异常；且成功提示走后置逻辑 | 补引用；提交成功后清空草稿与输入、`loadLatest()` 刷新「你上次提交」 |

数据口径提醒：等级与徽章全部由 `stats snapshot` 派生（档案/事件/成本/使用），所以删除或清空数据后等级会相应回落，这是预期行为。

## 11. 仓库隐私

- 本仓库为公开仓库，已移除：云环境 ID、小程序 AppID、本机绝对路径、真实账号信息与个人档案数据。
- `client/config.js`、`project.config.json`、`project.private.config.json` 已加入 `.gitignore`，仅保留对应 `*.example` 模板。
- 提交历史已重写（旧历史不再包含上述信息）；如发现遗漏，欢迎提 issue。

## 12. 许可证

- 本项目代码采用 **MIT License**，见 [LICENSE](LICENSE)。
- 第三方依赖、字体与图标来源声明见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)：小程序端无第三方代码、无字体文件、图标为自绘；云函数仅依赖 MIT 的 `wx-server-sdk`（服务端安装，不随小程序分发）。
- 安全扫描结论、已修复项与残余风险见 [SECURITY.md](SECURITY.md)。

## 9.13 订阅消息（待洗 / 久未穿提醒）

**为什么做**：用户不会天天打开小程序，待洗的丝袜和两个月没穿的条目需要被动提醒。

**当前状态**：代码已就绪并部署（云函数 `subscribe`，3 files / 3.2 KB），但**模板 ID 还没申请**，
所以设置页点「待洗 / 久未穿提醒」只会提示「开发者还没配置模板」，云函数定时任务跑起来也是 `skipped: template-missing`。

**申请与配置步骤（需要在微信公众平台操作，约 3 分钟）**：

1. 微信公众平台 → 小程序 → 功能 → **订阅消息** → 我的模板 → 选用模板。
2. 建议选这三类（名称可能略有差异，按自己账号能选的来）：
   - 待洗衣物提醒（字段：衣物数量 / 衣物名称 / 温馨提示）
   - 长期未穿提醒（字段：未穿天数 / 衣物名称 / 温馨提示）
   - 反馈处理完成（字段：反馈内容 / 处理结果 / 回复时间）
3. 每条模板复制「模板 ID」（形如 `Xk3...`）。
4. 填两处：
   - 客户端：`client/utils/subscribe-templates.js` 的 `WASH / IDLE / FEEDBACK`（模板 ID 不是密钥，可以进仓库）。
   - 云端：云函数 `subscribe` 的环境变量 `TEMPLATE_WASH / TEMPLATE_IDLE / TEMPLATE_FEEDBACK`
     （云托管式配置：云开发控制台 → 云函数 → subscribe → 版本与配置 → 配置 → 环境变量）。
5. 重新部署 `subscribe`，在设置页点一次「待洗 / 久未穿提醒」完成订阅授权。

**工作机制**：`wx.requestSubscribeMessage` → 云函数 `subscribe` 的 `save` 落库 `subscriptions`；
云函数定时触发器 `0 0 20 * * * *`（每天 20:00）调 `remind`，对有 `NEED_WASH` 的档案发待洗提醒、
对 `IN_USE` 且 `lastWorn` 超过 60 天的发久未穿提醒；每人每天每类最多一条（`subscribe_sent` 去重，失败也记原因）。
批量上限每次 1000 条档案、单次订阅只能推一次，因此提醒频率要克制。
