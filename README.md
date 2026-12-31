# 互换礼物抽签 · H5 版

> 线上地址：<https://gift-h5.pages.dev>（Cloudflare Pages + Workers，免费套餐即可）

一个「互换礼物 / 秘密圣诞老人」抽签小工具：大家各自填**名字 + 礼物寓意**（不直接说礼物是什么），发起人定一个**统一揭晓时间**；抽签结果在服务端生成并封存，到点自动揭晓，在此之前任何人都看不到；发起人也可以点「立刻揭晓」提前开，而且**只有发起人能点**。

## 玩法

1. 发起人打开 <https://gift-h5.pages.dev>，填「房间名称」（选填，默认「互换礼物」），点「创建房间」——**先有房间，其余都在房间里填**。
2. 进房间后，发起人先填自己的「名字」和「礼物寓意」，再点「设置揭晓时间」定好时间（可顺手打开「避免两人互送」）。
3. 点「复制链接」或「二维码」发给朋友；朋友打开链接 → 填名字 + 礼物寓意 → 加入。
4. 人齐后发起人点「开始抽签」→ 结果封存，页面只显示倒计时。
5. 到点自动揭晓；发起人也可以随时点「立刻揭晓」，或点「修改时间 / 设置」改揭晓时间。
6. 揭晓后每个人**只看到自己的**：我准备的礼物送给了谁、谁送给了我，以及这两份礼物的寓意。

规则要点：

- 均匀随机错排，保证**没有人抽到自己**；可选开启「避免两人互送」（3 人以上生效，生成一个完整的大环），抽签前可改。
- 没定揭晓时间之前不能抽签；抽签后成员不能再增减；至少 2 人才能抽签；抽签前可改自己的信息、发起人可移除成员、可退出房间。
- 揭晓时间用服务器时间判断，改手机本地时间无效。
- 已经抽完签还想加人：发起人点页面底部「重新开放加入（作废这次抽签）」→ 房间回到可加入状态（已有成员的名字和寓意都保留），新人填完你再抽一次。
- 身份默认跟着「浏览器」走：换手机/换浏览器会被当成新成员（会看到「加入」或「已经抽完签了」）。**换设备继续用**：在原设备房间页底部看「我的身份码」（6 位），在新设备打开房间链接 → 点「在别的设备上填过？用身份码继续」→ 输入即可；同一身份可以多台设备同时在线（原设备不掉线）。

## 架构（全在 Cloudflare 免费额度内）

```
浏览器
  │  https://gift-h5.pages.dev
  ▼
Cloudflare Pages（wrangler.toml）
  ├─ public/                     静态页面（index.html / app.js / style.css / vendor/qrcode.js）
  └─ functions/api/[[path]].js   Pages Function：把 /api/* 通过 Service Binding 转发给 API Worker
        │
        ▼
Cloudflare Worker  gift-h5-api（api-worker/）
  └─ Durable Object  GiftRoom（全局单实例，串行处理，强一致）
        └─ storage key "db" 存全部房间数据（含封存的配对结果）
```

- 配对结果只存在于 Durable Object 的存储里，**未揭晓前任何接口都不会下发**；客户端只看得到名单、寓意、倒计时。
- 用 Durable Object 而不是 KV：单实例串行 + 强一致，避免「刚建好的房间另一台手机查不到」。
- 为什么最终是 `pages.dev` 而不是 `workers.dev`：`*.workers.dev` 在国内会被 DNS 污染打不开，`*.pages.dev` 实测正常。

## 目录结构

```
gift-h5/
├─ wrangler.toml                 Pages 配置（站点 + API 服务绑定）
├─ functions/api/[[path]].js     Pages Function：/api/* 代理到 Worker
├─ api-worker/
│  ├─ wrangler.toml              Worker 配置（Durable Object 绑定 + 迁移）
│  └─ worker.js                  业务逻辑 + DO 存储 + 抽签算法
├─ public/
│  ├─ index.html / app.js / style.css
│  ├─ 404.html
│  └─ vendor/qrcode.js           本地二维码库
├─ server.js                     可选的本地 Node 版服务（同一套接口，方便离线调试）
├─ lib/draw.js                   本地 Node 版用的抽签算法
├─ 启动.command / 启动.bat        本地 Node 版一键启动（只在本地调试用）
└─ package.json                  wrangler 依赖
```

## 本地开发

```bash
npm install
# 本地 Node 版（同一 Wi-Fi 手机可访问，纯调试用）
node server.js            # 或双击 启动.command
# 本地 Worker 版
npx wrangler dev --port 8799 --persist-to .wrangler/state
```

## 部署（改完代码后）

```bash
npx wrangler login                                  # 只需一次
cd api-worker && npx wrangler deploy                # 部署 API Worker（改 worker.js 后）
cd .. && npx wrangler pages deploy --branch main    # 部署站点（改 public/ 或 functions/ 后）
```

- 首次部署需要：`npx wrangler pages project create gift-h5 --production-branch main`
- 数据存在 Durable Object 里；想清空所有房间，可以给 `GiftRoom` 加一个内部清空接口，或在 Cloudflare 控制台的 Durable Objects 里删掉该实例数据。

## 接口约定

统一 `{ ok: true, data }` 或 `{ ok: false, error, code }`，身份用请求头 `X-UID`（浏览器本地随机生成）。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/ping` | 健康检查，返回 `serverNow` |
| GET | `/api/room?code=XXXXXX` | 房间状态；只有揭晓后且是成员才会带 `result` |
| POST | `/api/create` | 创建房间 `{ roomName }`（只建房，成员/时间后填） |
| POST | `/api/join` | 加入 / 修改自己的信息 `{ code, name, meaning }`（发起人也是从这里填自己） |
| POST | `/api/draw` | 抽签（仅发起人） |
| POST | `/api/reveal` | 立刻揭晓（仅发起人） |
| POST | `/api/time`（别名 `/api/settings`） | 设置揭晓时间 / 避免互送开关 `{ revealAt?, avoidMutual? }`（仅发起人） |
| POST | `/api/remove` | 移除成员（仅发起人，抽签前） |
| POST | `/api/leave` | 退出房间（非发起人，抽签前） |
| POST | `/api/claim` | 用身份码把已有成员身份接到新设备 `{ code, claimCode }` |
| POST | `/api/reopen` | 发起人作废抽签、重新开放加入（保留名字/寓意/揭晓时间） |

## 说明

- 早先的微信小程序版代码在本地 `gift-draw/`（未放进本仓库），需要上线时可以用小程序云开发继续做。
