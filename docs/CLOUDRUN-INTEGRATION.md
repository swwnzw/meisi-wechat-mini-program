# 小程序 ↔ 微信云托管（Django 服务）对接说明

> 目标：让小程序端的请求打到云托管服务 `django-ufcz`，并在 Django 里拿到可信的微信身份（`openid`），等价于云函数的 `cloud.getWXContext().OPENID`。
> 现状：仓库内没有 Django 代码（服务在云托管侧创建/模板生成），本文件给出**两侧可直接粘贴的代码**与控制台开关，落地时把 Django 工程放进仓库（建议目录 `server/`）再部署。

---

## 1. 先明确三件事

| 事项 | 云函数（现状） | 云托管（目标） |
| --- | --- | --- |
| 身份来源 | `cloud.getWXContext().OPENID` 由平台注入 | 小程序用 `wx.cloud.callContainer` 调用时，网关注入请求头 `X-WX-OPENID` |
| 数据库 | 云开发数据库 `db.collection` | Django 自己的库（云托管 MySQL / 外部 PG），**和云开发不是一套** |
| 调用限制 | 只能在有用户身份时调用 | 同样：只有「微信调用」带身份；公网直连没有 `X-WX-OPENID` |

结论：**云托管不是云开发的替代品**，两者数据不互通。要么把反馈等数据同步到云托管库，要么让 Django 通过云开发 HTTP 接口读云数据库（多一层调用，不推荐）。

---

## 2. 控制台开关（必须）

### 2.1 小程序侧

1. 微信开发者工具 → 云开发控制台 → **设置 → 环境**，记下环境 ID（文中 `<环境ID>`）。
2. 确认小程序已绑定云开发（本项目已绑定）。
3. 云托管服务 `django-ufcz` → **服务设置**：
   - 打开「**允许小程序调用**」（不同版本叫「微信调用」/「小程序调用」）。
   - 记下服务名：`django-ufcz`（`wx.cloud.callContainer` 的 `service` 参数用）。
   - 若服务是「公网访问」+「微信调用」都开，务必注意第 5 节的安全问题。

### 2.2 云托管侧

1. 部署方式：云托管控制台 → 服务 `django-ufcz` → 版本管理 → 新建版本（或本地 `Dockerfile` 构建后上传）。
2. 端口：Django 用 `gunicorn` 监听 `8000`，服务端口填 `8000`。
3. 环境变量：`DJANGO_SECRET_KEY`、`DJANGO_DEBUG=0`、`DJANGO_ALLOWED_HOSTS=*`（或云托管内网域名）。

---

## 3. Django 侧：读取微信身份（可直接粘贴）

### 3.1 中间件 `wx_identity.py`

```python
# server/wx_identity.py
import os

ADMIN_OPENIDS = {x.strip() for x in os.environ.get('ADMIN_OPENIDS', '').split(',') if x.strip()}


class WxIdentityMiddleware:
    """把云托管网关注入的 X-WX-OPENID 挂到 request.wx_openid。

    注意：
    1) 只有「微信调用」会注入该头；公网直连不会带，天然 401。
    2) 不要把该头当作唯一防线：服务若开放公网，需在网关侧禁止公网访问或另加签名。
    """

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        request.wx_openid = (request.headers.get('X-WX-OPENID') or '').strip()
        request.wx_is_admin = request.wx_openid in ADMIN_OPENIDS
        return self.get_response(request)
```

在 `settings.py` 的 `MIDDLEWARE` 末尾加上 `'wx_identity.WxIdentityMiddleware'`。

### 3.2 视图 `api/views.py`

```python
from django.http import JsonResponse
from django.views.decorators.csrf import csrf_exempt


def _need_openid(request):
    openid = getattr(request, 'wx_openid', '')
    if not openid:
        return None, JsonResponse({'code': 401, 'msg': '未获取到微信用户身份，请在小程序内调用'}, status=401)
    return openid, None


@csrf_exempt
def health(request):
    return JsonResponse({'code': 0, 'data': {'ok': True}})


@csrf_exempt
def feedback_list(request):
    openid, err = _need_openid(request)
    if err:
        return err
    is_admin = getattr(request, 'wx_is_admin', False)
    if not is_admin:
        return JsonResponse({'code': 403, 'msg': '当前账号没有开发者权限'}, status=403)
    # 示例：返回占位数据，落地时替换为 Django ORM 查询
    return JsonResponse({'code': 0, 'data': {'list': [], 'total': 0, 'operator': openid[:6] + '***'}})
```

### 3.3 路由 `api/urls.py` 与项目 `urls.py`

```python
# api/urls.py
from django.urls import path
from . import views

urlpatterns = [
    path('health', views.health),
    path('feedback/list', views.feedback_list),
]
```

```python
# 项目 urls.py
from django.contrib import admin
from django.urls import path, include

urlpatterns = [
    path('admin/', admin.site.urls),   # Django 自带后台，可选
    path('api/', include('api.urls')),
]
```

### 3.4 Dockerfile 要点（云托管）

```dockerfile
FROM python:3.11-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
ENV DJANGO_DEBUG=0
CMD ["gunicorn", "--bind", "0.0.0.0:8000", "--workers", "2", "yourproject.wsgi:application"]
```

`requirements.txt` 至少：`django`、`gunicorn`、`psycopg2-binary`（或 `mysqlclient`，按你的库）。

---

## 4. 小程序端：`callContainer` 调用

### 4.1 工具函数 `client/utils/container.js`

```js
// 云托管调用封装：与 utils/cloud.js 的 callFunction 用法对齐
const DEFAULT_TIMEOUT = 8000

function callContainer(path, data) {
  return new Promise(function (resolve, reject) {
    const env = getApp().globalData.cloudEnv || ''
    wx.cloud.callContainer({
      config: { env: env },
      path: path,
      method: 'POST',
      header: { 'X-WX-SERVICE': 'django-ufcz', 'content-type': 'application/json' },
      data: data || {},
      timeout: DEFAULT_TIMEOUT,
      success: function (res) {
        const body = res && res.data
        if (!body || typeof body !== 'object') return reject(new Error('返回格式异常'))
        if (body.code === 0) return resolve(body.data)
        reject(new Error(body.msg || '请求失败'))
      },
      fail: function (err) {
        reject(new Error((err && err.errMsg) || '网络异常'))
      }
    })
  })
}

module.exports = { callContainer: callContainer }
```

要点：
- `config.env` 必须是**小程序绑定的云开发环境 ID**，不是云托管环境名。
- `header['X-WX-SERVICE']` 填云托管服务名 `django-ufcz`（部分基础库版本用 `service` 字段，见 4.2）。
- 云托管地址不需要写域名，网关按服务名转发。

### 4.2 兼容写法（基础库差异）

部分基础库版本要求服务名放在 `service` 字段：

```js
wx.cloud.callContainer({
  config: { env: env },
  service: 'django-ufcz',
  path: '/api/health',
  method: 'POST',
  data: {},
  success: function (res) { console.log(res.statusCode, res.data) }
})
```

两种写法都失败时，直接在开发者工具控制台打印 `wx.canIUse('cloud.callContainer')` 确认基础库支持。

### 4.3 自测

在开发者工具控制台（小程序已登录）执行：

```js
const app = getApp()
wx.cloud.callContainer({
  config: { env: app.globalData.cloudEnv },
  path: '/api/health',
  method: 'POST',
  data: {},
  success: (res) => console.log('health', res.statusCode, res.data),
  fail: (e) => console.error('fail', e)
})
```

预期：`200 {"code":0,"data":{"ok":true}}`；再看云托管日志，`X-WX-OPENID` 应有值。

---

## 5. 安全注意（重要）

1. **不要只凭 `X-WX-OPENID` 做鉴权**。该头由网关注入，但如果服务同时开放公网访问，需要确认网关是否会剥离/覆盖外部伪造的同名头。稳妥做法：
   - 云托管服务设置里**关闭公网访问**，只留「微信调用」；
   - 或额外校验 `X-WX-SOURCE` 与来源 AppID；
   - 管理端接口再加一层 `ADMIN_OPENIDS` 白名单（3.2 已示范）。
2. 云托管侧数据库独立，**不要**把 Django 的 `SECRET_KEY`、数据库密码写进仓库或本文件；用云托管环境变量。
3. Django `DEBUG=False`，`ALLOWED_HOSTS` 不要用 `*` 暴露到公网。
4. 若只是做「Web 管理后台」，更好的选择是用 Django 自带 admin + 自己的登录（账号密码 + 管理员白名单），不必走微信身份；微信身份适合「小程序用户调用」。

---

## 6. 落地建议（按投入从小到大）

| 方案 | 做法 | 适用 |
| --- | --- | --- |
| A. 只做健康检查 | 只有 `/api/health`，验证链路 | 先跑通，30 分钟 |
| B. Web 管理后台（Django admin） | Django admin + 独立登录，电脑浏览器使用，不依赖微信身份 | 想看反馈列表/数据巡检，最实用 |
| C. 小程序 → 云托管业务接口 | 按本文 3–4 节实现，Django 存业务数据 | 需要脱离云开发数据库时 |
| D. 云托管接收微信消息推送 | 用公网 URL + Token 接 `wxa_media_check` 回调（替代云函数） | 云函数方案受限时 |

当前项目状态：反馈与档案都在云开发数据库，管理端已有小程序内开发者后台（`pages/admin`）。若要做 B，**不需要迁移数据**——Django 可直接调用云开发 HTTP API 读取 `feedbacks` 集合（需云开发访问凭据），或定期同步。

---

## 7. 验证清单

- [ ] 云托管服务 `django-ufcz` 已部署，`/api/health` 在服务日志里可见
- [ ] 服务设置已开「允许小程序调用」，公网访问按需关闭
- [ ] 小程序控制台执行 4.3 自测返回 200
- [ ] 云托管日志中 `X-WX-OPENID` 有值，且与小程序用户一致（可在开发者工具 `wx.cloud.callFunction login` 对比）
- [ ] 非管理员 openid 调管理接口返回 403
- [ ] 公网直接 curl 服务（若开放）确认他人无法伪造身份
