# 圣诞新愿 V24 · 短链接系统

在 V23 单页贺卡（`index.html`，11,020,697 bytes）基础上新增 Cloudflare Pages Functions + Workers KV 短链接，**未重写页面、未改动美术素材与动画**。

## 1. 目录结构

```
December-Post-V24-Short-Links/
├── index.html              # V23 定向修改版（新增短链接运行时，其余逻辑原样保留）
├── _routes.json            # 仅 /api/cards 与 /c/* 走 Functions，首页静态资源不消耗函数请求
├── functions/
│   ├── api/cards.js        # POST 创建贺卡记录
│   └── c/[id].js           # GET 短链接入口，服务端注入 saved 节点
└── README.md
```

## 2. 云端配置（一次性）

1. Cloudflare Dashboard → Storage & Databases → Workers KV → 创建 namespace `DECEMBER_CARDS`。
2. Pages 项目 `december-post` → Settings → Bindings → Add → KV namespace：
   - Variable name：`CARDS`
   - KV namespace：`DECEMBER_CARDS`
   - Environment：Production
   - 预览环境建议另建 `DECEMBER_CARDS_PREVIEW`，绑定到 Preview 的 `CARDS`。
3. 绑定后必须重新部署才生效。
4. Git 集成保持现状：Framework preset = None，Build command 留空（界面强制填写时用 `exit 0`），Build output directory = `.`，Root directory 沿用现有设置。`functions/` 与 `_routes.json` 放在项目根目录，不使用 Dashboard 拖拽上传。

## 3. 接口

### POST /api/cards

- 请求体：`application/json`，即前端 `state` 加 `lang`。
- 校验：同源 Origin（跨站写入返回 403）、`content-type` 必须为 JSON（415）、请求体 ≤ 16 KB（413）、严格白名单枚举与长度（400）。
- 写入：ID 为 12 字节加密随机数的 Base64URL（16 字符），key = `card:<id>`，值形如
  `{"schemaVersion":1,"createdAt":"…","card":{…}}`。
- 成功：`201 {"id":"…","url":"https://<当前站点>/c/…"}`；所有响应均为 `Cache-Control: no-store`。
- 错误码：403 跨站 / 413 过大 / 415 类型错误 / 429 本地限流 / 503 存储异常。不返回堆栈信息。

### GET /c/[id]

- ID 格式非法 → 400；KV 未命中 → 404（提示“贺卡正在同步，请稍后重试”）；存储异常 → 503；静态资源异常 → 502。
- 命中后读取根路径 `/` 的静态首页，将 `card` JSON 注入原有 `<script id="saved" type="application/json">` 节点（`<`、`>`、`&` 全部转义为 `\u003c` 等形式，杜绝 `</script>` 注入），不做跳转。
- 响应头：`Content-Type: text/html; charset=utf-8`、`Cache-Control: private, no-store`、`X-Robots-Tag: noindex, nofollow`、`Referrer-Policy: no-referrer`。

## 4. 前端接入点（仅改动以下函数）

| 函数 | 改动 |
|---|---|
| `confirmPreview()` | 确认寄出时冻结 `state + lang` 快照并异步 `POST /api/cards`，成功后才 `go(5)`；生成中按钮禁用并显示双语提示；失败保留草稿可重试。 |
| `publicCardURL()` | 只返回已成功创建且与当前快照一致的短链接，不再编码 `#card=`。 |
| `copyCardLinkEN/CN()` | 统一读取已生成短链接；保留剪贴板降级与原有提示文案。 |
| `shareViaEN/CN()` | WhatsApp 用 `wa.me` 拼短链接，邮件 `mailto` 正文用短链接，微信 / Instagram 复制短链接。 |
| `shareLinkEN/CN()` | 遗留 `navigator.share` 通道改为使用同一短链接。 |
| `go()` | 进入第 5 步时若快照无对应链接，后台预热生成，避免分享时等待网络。 |
| `validate()` / `saved` / `receiver` | 未改动，旧 `#card=` 长链接继续兼容。 |

快照匹配规则：链接与 `{state, lang}` 序列化结果绑定。返回编辑且内容变化后自动失效并重新生成新 ID，旧 ID 内容不受影响；内容未变化则复用同一链接，重复复制不产生新写入。

## 5. 配额与限制

- KV 免费额度：每天 1,000 次写入、100,000 次读取、1 GB 存储（以控制台与官方文档为准）。
- 每次「确认寄出」只写入一次，重复复制/分享不写入。
- KV 为最终一致性存储，跨地区读取可能延迟约 60 秒或更久，因此不存在 ID 时展示“同步中，请稍后重试”，不缓存 404。
- `functions/api/cards.js` 内置 isolate 内存级限流（同 IP 每分钟 6 次），仅在单个 Worker 实例内有效，**不能替代** Cloudflare WAF / Rate Limiting 规则。生产环境建议在 Dashboard 为 `/api/cards` 配置免费限流规则；若账户免费套餐不支持该规则，则匿名写入无法被彻底保护，需向上游报告。
- 短链接不是访问授权，知晓链接即可查看，属预期行为。
- 未启用自动过期，数据保留时长由维护者决定。

## 6. 部署与回滚

1. 预览分支部署 → 检查 Functions 构建日志、`CARDS` 绑定、`POST /api/cards` 与 `GET /c/<id>` 响应。
2. 通过 QC 后合并至生产分支，由 Pages 自动部署，域名保持 `december-post-alf.pages.dev`。
3. 回滚：Cloudflare 项目 → Deployments → 选择上一版本 Rollback，或 revert 新提交。**不要删除 KV 数据**，已生成的贺卡链接需继续可用。

## 7. 本地验证

```bash
npx wrangler pages dev . --kv CARDS
```

`--kv CARDS` 使用本地 KV 模拟，可直接验证创建与读取链路。
# december-post

December Post 单页网站，使用 index.html 构建。
