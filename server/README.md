# 大世记 v0.1.1-s1 开发服务端

FastAPI 与 SQLite 提供 F09–F12 的账号、设备、普通同步、私密密文同步和云端 AI API。SQLite 开发库与任务处理适用于单实例、单 worker。默认没有账号、邮件投递或 AI 服务配置。

## 启动与验证

从仓库根目录使用已安装依赖的 Python 3.12，或先在 `server/.venv` 安装 `server/requirements.txt`。

```sh
python3.12 -m venv server/.venv
server/.venv/bin/python -m pip install -r server/requirements.txt

export DAYSJI_ALLOWED_ORIGINS='http://localhost:5173,http://127.0.0.1:5173'
server/.venv/bin/python -m uvicorn server.app:app --host 127.0.0.1 --port 8000 --workers 1 --no-access-log --no-proxy-headers
```

客户端 API 基地址为 `http://127.0.0.1:8000/v1`。本机跨域调试时将实际网页 Origin 加入白名单。其他环境的客户端连线使用 HTTPS。验证只运行服务端的隔离测试，SQLite 文件位于临时目录，邮件替身把验证码投放到测试用内存收件箱，HTTPX 的 `MockTransport` 验证模型请求格式。

```sh
server/.venv/bin/python -m unittest discover -s server/tests -v
```

需要在主线的本地联调代码中接入隔离收件箱时，可导入 `server.app.create_app` 并显式注入 `deliver(email, code)`。服务本身没有查询验证码的接口。也可传入独立的 `Settings(database=...)`，以免共用默认开发库。

## 环境配置

| 环境变量 | 用途 |
| --- | --- |
| `DAYSJI_DB_PATH` | SQLite 路径，默认 `server/.data/daysji.sqlite3` |
| `DAYSJI_ALLOWED_ORIGINS` | 逗号分隔的具体网页 Origin，默认无跨域放行 |
| `DAYSJI_SMTP_HOST`、`DAYSJI_SMTP_FROM` | SMTP 主机与发件邮箱，缺项时发码和登录会返回 503 |
| `DAYSJI_SMTP_TLS`、`DAYSJI_SMTP_PORT` | `starttls` 默认 587，`ssl` 默认 465，校验服务器证书 |
| `DAYSJI_SMTP_USER`、`DAYSJI_SMTP_PASSWORD` | 邮件服务要求认证时成对设置 |
| `DAYSJI_AI_BASE_URL`、`DAYSJI_AI_API_KEY`、`DAYSJI_AI_MODEL` | OpenAI-compatible 服务的 HTTPS 基地址、访问凭证、模型名。服务在基地址后追加 `/chat/completions` |
| `DAYSJI_AI_PROVIDER`、`DAYSJI_AI_RETENTION` | 客户端展示的真实提供方和留存、删除说明。AI 配置缺项时 `me.configured` 为 `false` |

验证码 10 分钟有效，验证成功后仅可使用一次，每码最多尝试 5 次。发码按邮箱设 60 秒间隔和每小时 5 次上限，同时按来源地址限制发码与验证。进程重启后需要重新取码。登录、注册与找回共用邮箱验证。每次登录建立一个有效期 30 天的设备会话，撤销设备或退出立即使相应令牌失效。注销需以当前会话重新取码，成功后在一个事务中删除账号、设备、会话、同步项目、操作记录和 AI 结果。

## 客户端对接

全部接口为 `POST /v1/<op>`，请求体为 JSON。`auth/code`、`auth/login` 公开，其余使用 `Authorization: Bearer <token>`。无参数操作发送 `{}`。错误响应是非 2xx 和 `{ "error": "中文提示" }`。

- **账号和设备** — `auth/code` 接受 `email`，`auth/login` 接受 `email`、`code`、`device`。登录返回 `token`、`userId`、`email`、`deviceId`。`me` 返回当前账号、设备列表和 AI 授权及配置说明。`devices/revoke` 接受 `id`，`account/delete` 接受新验证码 `code`。
- **同步** — `sync` 返回当前账号完整的 `items` 及 `conflicts`。传 `changes` 时，每项要求 `kind`、`id`、`base`、`opId`、`deleted`、`value`。新建使用 `base: 0`，删除使用 `value: null`。相同操作重复提交只确认原写入。版本不匹配时返回 HTTP 200、当前冲突项和当前完整清单，整批不写。已删 ID 持久保留删除标记，重新添加需使用新 ID。数据库保留操作、设备、版本和时间元数据，API 只提供当前内容和删除标记。一次提交最多 1000 项，HTTP 请求体最多 8 MiB。
- **私密同步** — `vault` 与 `envelope` 仅接受 `{ "ciphertext": "标准 Base64" }`。使用客户端生成的随机标识，约定的 `root` 可用。恢复码、原始密钥、密文验证及解锁由客户端处理。服务端可观察账号归属、随机标识、版本、写入时间和密文大小。普通转私密时客户端可在同一批内提交密文、普通项删除及引用修改。被删除记录的明文和 AI 结果随该批撤下。
- **历史版本**　向 `sync` 单独提交 `{"history":"普通记录 ID"}`，按时间倒序返回当前账号这条记录最近 30 个已被替换的版本。删除原文时同一事务清除旧版本。私密记录不存明文历史。
- **AI 整理** — 使用 `ai/consent` 的 `enabled` 改变授权，`ai/run` 以 `id`、`version` 显式提交已同步的普通条目。客户端负责选择新写条目或用户指定的历史条目。配置完整后才可开启授权，提供方、模型、服务地址或留存说明改变后需要重新授权。后台队列独立于保存，最多发送 1200 字经标识遮蔽的正文片段。`ai/results` 返回 `pending`、`failed` 或 `ready`，可用结果的标签、对象、动作、摘句及事实状态带同版本的逐字证据，原文中的时间表述由摘句和证据保留。撤回停止排队任务并阻止在途结果发布，`ai/clear` 清除已发布和未完成的整理。修改、删除或转私密会使相关版本的任务和结果立即失效。已传到提供方的数据按配置展示的保留规则处理。

测试覆盖本地 SMTP 投递边界与 OpenAI-compatible 请求格式。实际邮件送达、外部模型效果、双端宿主和浏览器验收须在对应环境另行确认。
