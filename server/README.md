# ⚠️ 已废弃 — 请勿使用本目录

本目录是上一版中继（客户端要填 Base URL / 访问令牌 / 模型），协议与当前客户端**不兼容**。
请改用全新的 **`hts-relay/`** 文件夹：客户端只填一枚由服务器签发的密钥，服务端统一存储并可暂停 / 恢复 / 重置 / 作废。
部署方式见 `hts-relay/README.md`。本目录保留仅供参考，可随时删除。

---

# Hts 自建翻译服务 · 部署与使用（旧版存档）

给**没有 VPN、不能翻墙**的电脑用的付费翻译通道。

## 它解决什么问题

国内电脑访问不了 OpenAI / Gemini / Google 等境外接口。解决办法是把付费 API Key
放在一台**能出境的服务器**（你的首尔服务器）上，国内客户端只访问你自己的域名：

```
国内电脑 (Hts)               首尔服务器                     付费上游
   │                            │                            │
   │  HTTPS 直连你的域名         │                            │
   │  带「服务令牌」             │  带「付费 Key」转发          │
   ├───────────────────────────>│───────────────────────────>│
   │<───────────────────────────┤<───────────────────────────┤
        译文                      译文                        译文
```

关键点：

- 客户端**不需要 VPN**，只需要能访问你自己的域名（国内直连韩国服务器通常没问题）。
- **付费 API Key 只存在服务器上**，客户端拿到的只是你自己签发的「服务令牌」。
- 域名走标准 443 + 自动 HTTPS，看起来就是一个普通 API 站点。
- 一个令牌可以给多台电脑用，也可以按 `label:token` 分给不同人；将来要做收费，
  就在这一层加账号 / 配额 / 账单，客户端不用改。

## 前置条件

| 需要 | 说明 |
|---|---|
| 一台境外服务器 | 你的首尔服务器，能访问上游付费 API；建议 Ubuntu 22.04+ / 2 核 2G 足够 |
| 一个域名 | 已有即可，用个低调的子域名，例如 `tr.example.com` |
| DNS A 记录 | 把子域名指向服务器公网 IP；**不要用 CDN 代理**（会破坏自动证书 / 增加不确定性） |
| 放行端口 | 服务器安全组 / 防火墙开放 **80、443**；8787 不要对外 |
| Docker | `curl -fsSL https://get.docker.com \| sh` + `apt install docker-compose-plugin` |

> 先在本机验证连通性：浏览器打开 `http://<你的服务器IP>` 或 `ping <域名>`。
> 证书签发要求 80 端口能被 Let's Encrypt 从公网访问到。

### 关于「没有 VPN 的电脑能不能连上」——务必先测

这不算翻墙（访问的是你自己的域名，不是绕过封锁去访问被禁服务），
但**跨境链路本身**仍要先验证。部署完成后，在目标电脑上先跑：

```bash
curl -s https://tr.example.com/health
```

- ✅ 返回 `{"ok":true,...}` → 直连可用，按「三」配置即可，**全程不需要 VPN**。
- ❌ 超时 / 连接被重置 → 该网络到这台服务器的链路被干扰。按下面顺序排查：
  1. 换一个低调的子域名（避免含敏感词），重新签发证书；
  2. 确认**没有套 CDN 代理**，走源站直连；
  3. 换服务器 IP（有些 IP 段被 QoS 限速），或换机房 / 线路（首尔直连线路对中国大陆更友好）；
  4. 若企业网络有出站白名单，把域名加入放行列表 —— 这是网络策略问题，不是软件问题。

> 提醒：如果目标电脑连任何境外地址都被完全切断，那任何「境外中转」方案都不通，
> 只能把中继放到**境内服务器**（境内服务器再走合规渠道调用境内可用的大模型，
> 例如智谱 / DeepSeek / 硅基流动），此时 `UPSTREAM_BASE_URL` 换成国内可直连的地址即可，
> 整套架构与客户端配置完全不用改。这也是本方案把「上游」做成可配变量的原因。

## 一、部署（服务器上操作，约 5 分钟）

```bash
# 1. 把 server/ 目录整个拷到服务器
scp -r server root@<服务器IP>:/opt/hts-relay
ssh root@<服务器IP>
cd /opt/hts-relay

# 2. 生成配置文件并填写（详见下方「配置项」）
cp .env.example .env
nano .env

# 3. 生成服务令牌（客户端要填的就是这个，不是上游 Key）
openssl rand -hex 32

# 4. 启动（Caddy 会自动申请并续期 HTTPS 证书）
docker compose up -d --build

# 5. 验证
curl https://tr.example.com/health
# 期望： {"ok":true,"service":"hts-translate-relay",...}
```

查看日志 / 重启：

```bash
docker compose logs -f relay
docker compose restart relay
docker compose pull && docker compose up -d   # 升级 Caddy
```

## 二、配置项（`.env`）

| 变量 | 必填 | 说明 |
|---|---|---|
| `DOMAIN` | ✅ | `tr.example.com`，Caddy 用它签证书 |
| `HTS_ACCESS_TOKEN` | ✅ | 客户端服务令牌，支持 `office:xxx,home:yyy` 多个 |
| `UPSTREAM_BASE_URL` | ✅ | 付费上游的 OpenAI 兼容地址，填到 `/v1` |
| `UPSTREAM_API_KEY` | ✅ | **你的付费 Key，只放这里** |
| `UPSTREAM_MODEL` | ✅ | 客户端发 `auto` 时实际使用的模型 |
| `HTS_ALLOW_MODELS` | 建议 | 客户端可显式指定的模型白名单，防令牌被盗刷贵模型 |
| `RATE_LIMIT_PER_MIN` | 可选 | 每令牌每分钟请求数，默认 120 |
| `MAX_BODY_BYTES` | 可选 | 请求体上限，默认 64KB |
| `UPSTREAM_TIMEOUT_MS` | 可选 | 上游超时，默认 25s |

常见上游 `UPSTREAM_BASE_URL`（都是 OpenAI 兼容协议，改这一项即可换供应商）：

| 上游 | Base URL | 参考模型 |
|---|---|---|
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-2.5-flash` |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` |
| 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` | `glm-4.5-flash` |
| 硅基流动 | `https://api.siliconflow.cn/v1` | `Qwen/Qwen2.5-7B-Instruct` |

> 想换供应商：改 `.env` 里三项 → `docker compose restart relay`，客户端**不用动**。

## 三、客户端配置（国内电脑上）

1. 打开 Hts 设置（托盘图标 → 偏好设置，或 `Alt+H`）→ **翻译服务**
2. 当前服务选 **「自建翻译服务」**
3. 填写：
   - **服务地址**：`https://tr.example.com/v1`（填到 `/v1`，会自动补 `/chat/completions`）
   - **访问令牌**：第一步 `openssl rand -hex 32` 生成的那串
   - **模型**：留空即可（服务端会用 `UPSTREAM_MODEL`）
4. 点「测试翻译」，输入一句英文按 Enter，出现译文即成功。

> 公网地址**必须 HTTPS**，明文 HTTP 只允许本机 / 局域网调试，客户端会主动拒绝连接。

## 四、给多台电脑 / 多人用

`.env` 里配多个令牌，一人一个，便于单独吊销和统计：

```bash
HTS_ACCESS_TOKEN=alice:令牌A,bob:令牌B,office:令牌C
```

每台电脑重复「三」即可。改完 `docker compose restart relay` 生效。

若要做成真正的收费服务，在这一层扩展：给每个 token 加数据库配额、余额和调用日志，
按量扣费即可；Hts 客户端和协议都不用改。

## 五、排错

| 现象 | 检查 |
|---|---|
| `/health` 打不开 | DNS A 记录是否生效；安全组 80/443；`docker compose ps`；`docker compose logs caddy` |
| 证书签不下来 | 域名必须已解析到本机、80 端口公网可达；不要套 CDN 代理；看 caddy 日志 |
| 客户端 401 | 令牌与 `.env` 的 `HTS_ACCESS_TOKEN` 是否一致；Authorization 是否带 `Bearer ` |
| 客户端 404 | 服务地址填到 `/v1`，不要带 `/chat/completions` |
| 客户端「公网服务必须使用 HTTPS」 | 地址改成 `https://` |
| 502「上游密钥无效」 | 服务器上的 `UPSTREAM_API_KEY` 过期 / 余额不足，看 relay 日志 |
| 502「上游不可达」 | 在服务器上 `curl` 一下上游地址，确认出站网络正常 |
| 429 | 触发限流；调大 `RATE_LIMIT_PER_MIN` 或稍后重试 |
| 400 模型不在允许列表 | 客户端模型留空，或把该模型加进 `HTS_ALLOW_MODELS` |
| 翻译慢 | 换更近的上游 / 换更快的模型；`UPSTREAM_TIMEOUT_MS` 可调 |

手动用 curl 测一整条链路（在任意能访问域名的机器上）：

```bash
curl -s https://tr.example.com/v1/chat/completions \
  -H "Authorization: Bearer <服务令牌>" \
  -H "Content-Type: application/json" \
  -d '{"model":"auto","messages":[{"role":"user","content":"Hello, world"}]}'
```

## 六、安全说明

- 只代理 `/v1/chat/completions` 与 `/v1/models`，**不是通用正向代理**，不会被拿去翻墙。
- 令牌使用恒定时间比较；请求体有大小上限；每令牌独立限流；模型有白名单。
- 上游 401/403 会被转换成 502 并给出通用提示，**不会把上游 Key 或原始错误回传客户端**。
- 日志只记录方法、状态、耗时和令牌标签，**不记录正文与任何 Key**。
- 8787 端口只在 Docker 内网暴露；对外只有 Caddy 的 443。
- `.env` 含付费 Key，不要提交到 git；服务器建议开防火墙只放行 22/80/443。

## 七、费用

成本 = 你的付费上游 API 调用费（按 token 计费）+ 已有服务器费用。
中继本身零依赖、无额外开销。建议在 `.env` 里用便宜模型（如 `gpt-4o-mini` /
`glm-4.5-flash`），并在上游控制台设置月度消费上限，防止令牌泄露造成损失。
