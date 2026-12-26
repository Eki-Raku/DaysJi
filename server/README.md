# 大世记 v0.1.1-s1 开发服务端

FastAPI 与 SQLite 提供 F09–F12 的账号、设备、普通记录同步和云端 AI API。私密记录永久留在原设备的账号空间。双端的系统认证只用于本机查看。SQLite 开发库与任务处理适用于单实例、单 worker。默认没有账号、邮件投递或 AI 服务配置。

[服务端架构设计](../docs/大世记服务端架构设计.md)列出了账号、数据边界、域名及上线检查。

## 启动与验证

从仓库根目录使用已安装依赖的 Python 3.12，或先在 `server/.venv` 安装 `server/requirements.txt`。

```sh
python3.12 -m venv server/.venv
server/.venv/bin/python -m pip install -r server/requirements.txt

# 可选，仅启用 DaysJi 项目的 Google 测试登录
source server/google-test.env.example
export DAYSJI_ALLOWED_ORIGINS='http://localhost:5173,http://127.0.0.1:5173'
server/.venv/bin/python -m uvicorn server.app:app --host 127.0.0.1 --port 8000 --workers 1 --no-access-log --no-proxy-headers
```

客户端 API 基地址为 `http://127.0.0.1:8000/v1`。本机跨域调试时将实际网页 Origin 加入白名单。其他环境的客户端连线使用 HTTPS。验证只运行服务端的隔离测试，SQLite 文件位于临时目录，邮件替身把验证码投放到测试用内存收件箱，HTTPX 的 `MockTransport` 验证模型请求格式。

```sh
server/.venv/bin/python -m unittest discover -s server/tests -v
```

需要在主线的本地联调代码中接入隔离收件箱时，可导入 `server.app.create_app` 并显式注入 `deliver(email, code)`。服务本身没有查询验证码的接口。也可传入独立的 `Settings(database=...)`，以免共用默认开发库。

## 账号留存、备份与恢复

在用账号资料保留至注销，用户主动删除的资料按对应功能规则清除。邮箱验证码或原 Google 账号重新验证通过后，SQLite 在同一事务内删除在线账号、普通数据及历史、设备、会话、AI 任务和该邮箱的在途验证码及限流记录。旧设备的会话随后失效。同邮箱重新注册会获得新的随机账号 ID。Google 注销会让同一身份未完成的旧验证失效，其他身份可以继续登录。排除标记只关联单次随机挑战，不存邮箱或 Google 用户 ID。挑战最多有效 5 分钟，验证结束即清除，过期项在后续请求中清理。客户端本机副本和此前已传给第三方的内容按各自规则处理。

私密记录仅保存在本机。本次发布前，由运维硬删除历史云端私密数据及跨设备私密授权，确认线上 `private_moves` 记录数为 0，并保留原有账号和普通数据。历史私密数据禁止迁移或备份。服务和备份恢复工具仅使用当前普通数据表。

可在停服后运行 `python -m server.preflight 在线库路径 备份路径` 逐个检查。只读检查仅给出文件序号和记录数，退出码非零时停止部署。服务启动也会拒绝含旧类型 items、operations 或四张历史授权表非空的库。该检查不能证明离线备份、日志、磁盘快照已销毁。需单独核对副本清单并记录处置结果。禁止将混合旧库直接覆盖到生产环境。

Windows 备份工具使用 Python 3.13 以上和 NTFS 权限。检查目录及暂存文件的实际访问控制列表，拒绝其他普通账户可读的路径。POSIX 保留 0700 和 0600 要求。

现有数据库首次用新版服务启动时自动补齐备份所需的库标识和注销序号。运维命令可独立运行，无需加载邮件、Google 或 AI 配置。请在仓库根目录执行，以下路径变量应由运维指向受控位置。

```sh
python3 -B -m server.backup create --database "$LIVE_DB" --directory "$BACKUP_DIR"
python3 -B -m server.backup prune --directory "$BACKUP_DIR" --retention-days 29
python3 -B -m server.backup restore --backup "$SNAPSHOT" --current-db "$LIVE_DB" --output "$NEW_DB"
```

- **生成**　在同一个 SQLite 只读事务内复制普通服务数据，包含快照时已提交到 WAL 的数据。快照用专用备份目录和仅所有者可读写的文件保存。备份、异地副本和恢复暂存目录均应限制访问并使用静态加密。失败日志仅记录退出状态和固定错误，勿开启 shell 命令跟踪或把数据库内容写入日志。
- **轮转**　从生成命令开始取快照时的 UTC 时间起算，30 天等于连续 2,592,000 秒。达到第 30 天的时刻即拒绝恢复并符合默认清理条件，复制、改名、修改文件时间均不顺延期限。建议每日生成、每小时独立轮转，调度固定使用 UTC 并设 `--retention-days 29`，给调度失败和补跑留出一天。监控任务失败和积压，确保所有副本在各自 30 天期限前清除。轮转只扫描指定目录中名称与内部标记匹配的快照，跳过其他文件和符号链接。崩溃遗留的 `.daysji-stage-*`、无法核验的文件、未启用的恢复文件及异地副本由运维盘点并按原快照的期限清除。
- **恢复**　先停止 API、AI worker 和其他写入进程。必须显式提供该实例完整、可读且覆盖最后一次已确认注销的最新在线库，现场核对其来源与写入停止时间。工具锁定在线库以阻止并行写入，检查同源标识和注销序号。序号可以识别比快照更旧的注销状态，无法证明传入的库已经包含最后一次注销。缺少可信最新库或无法核实新鲜度时停止恢复，历史快照及其复制件不能充当在线库。当前库不可用时，本工具无法单靠备份安全恢复。
- **启用恢复文件**　恢复按在线库仍在用的随机账号 ID 过滤历史账号。同邮箱注册的新账号只在快照已经包含其新 ID 时保留。恢复文件从快照的普通数据生成。设备、会话、验证码、Google 挑战、AI 授权及任务由新会话重新建立。恢复沿用当前库已确认的普通副本撤回，排除已撤回的原文、历史和仍引用该原文的快照内容。其余数据回到快照时点，请核对快照之后新建账号或修改记录的影响。命令校验 SQLite 完整性及外键，只生成新文件。人工验收与切换前保持停写，若在线库恢复写入则须重新生成恢复文件。带备份标记的原始快照不能直接启动服务。

以上为待部署的运维步骤。本仓库的隔离验证使用临时目录、内存收件箱和本地 Google 签名测试，不验证线上部署和轮转。

## 环境配置

| 环境变量 | 用途 |
| --- | --- |
| `DAYSJI_DB_PATH` | SQLite 路径，默认 `server/.data/daysji.sqlite3` |
| `DAYSJI_ALLOWED_ORIGINS` | 逗号分隔的具体网页 Origin，默认无跨域放行 |
| `DAYSJI_GOOGLE_WEB_CLIENT_ID` | Android 原生登录要求的服务端客户端 ID，作为凭证的目标受众 |
| `DAYSJI_GOOGLE_ANDROID_CLIENT_ID` | 已登记包名和调试证书对应的 Android 客户端 ID，验证签发给哪个客户端 |
| `DAYSJI_GOOGLE_IOS_CLIENT_ID` | iOS 客户端 ID，须与 `ios/project.yml` 的前缀和回调配置对应 |
| `DAYSJI_RESEND_API_KEY` | 仅服务端注入，限定 `daysji.rakux.online` 发信权限。与下面的通用 SMTP 配置互斥 |
| `DAYSJI_SMTP_HOST`、`DAYSJI_SMTP_FROM` | SMTP 主机与发件邮箱，缺项时邮箱登录不可用，Google 登录独立配置 |
| `DAYSJI_SMTP_TLS`、`DAYSJI_SMTP_PORT` | `starttls` 默认 587，`ssl` 默认 465，校验服务器证书 |
| `DAYSJI_SMTP_USER`、`DAYSJI_SMTP_PASSWORD` | 邮件服务要求认证时成对设置 |
| `DAYSJI_AI_BASE_URL`、`DAYSJI_AI_API_KEY`、`DAYSJI_AI_MODEL` | OpenAI-compatible 服务的 HTTPS 基地址、访问凭证、模型名。服务在基地址后追加 `/chat/completions` |
| `DAYSJI_AI_PROVIDER`、`DAYSJI_AI_RETENTION` | 客户端展示的真实提供方和留存、删除说明。AI 配置缺项时 `me.configured` 为 `false` |

### Resend 验证码邮件

确认专用发信域名在 Resend 验证通过。将 [Resend 配置示例](resend.env.example) 中的变量通过密钥管理工具注入服务进程。不要把值写入项目文件、客户端或日志。使用 [SMTP 隐式 TLS](https://resend.com/docs/send-with-smtp) 连接 `smtp.resend.com:465`，用户名为 `resend`，发件人为 `大世记 <no-reply@daysji.rakux.online>`。启用前清除 `DAYSJI_SMTP_*`。两种配置同时出现时启动报错。

在已配置本机钥匙串的 Mac 上，可在启动服务的同一个终端执行以下命令。关闭命令跟踪，读取失败时不启动。部署环境使用独立受限密钥。

```sh
set +x
DAYSJI_RESEND_API_KEY="$(security find-generic-password -s cn.daysji.resend -a no-reply@daysji.rakux.online -w)" &&
  test -n "$DAYSJI_RESEND_API_KEY" &&
  DAYSJI_RESEND_API_KEY="$DAYSJI_RESEND_API_KEY" server/.venv/bin/python -m uvicorn server.app:app --host 127.0.0.1 --port 8000 --workers 1 --no-access-log --no-proxy-headers
unset DAYSJI_RESEND_API_KEY
```

验证码 10 分钟有效，验证成功后仅可使用一次，每码最多尝试 5 次。发码按邮箱设 60 秒间隔和每小时 5 次上限，同时按来源地址限制发码与验证。进程重启后需要重新取码。邮箱账号首次登录即注册。每次登录建立一个有效期 30 天的设备会话，撤销设备或退出立即使相应令牌失效。注销邮箱账号需以当前会话重新取码，成功后在一个事务中删除账号、设备、会话、同步项目、操作记录和 AI 结果。

## Google 测试登录

[DaysJi 的 OAuth 客户端](https://console.cloud.google.com/auth/clients?project=daysji)供「大世记」测试使用。示例文件只包含公开 ID。服务端和两端均不需要 Web 客户端密钥。仅轮换 Android 签名时，保留原客户端，将新证书的 SHA-1 和同一包名登记为另一个 Android 客户端。服务端分别以 `DAYSJI_GOOGLE_ANDROID_CLIENT_ID` 和 `DAYSJI_GOOGLE_ANDROID_RELEASE_CLIENT_ID` 精确匹配两个签名对应的 `azp`。Android 的 `aud` 仍是同一个 Web 客户端 ID。更换 Google 项目时，应同步更新 Android 的 `GoogleAuth.WEB_CLIENT_ID`、iOS 的 `DAYSJI_GOOGLE_IOS_CLIENT_ID_PREFIX` 和服务端环境变量。

1. 手机通过 `auth/google/challenge` 提交 `platform`、`device`，取回 `clientId` 和有效期 5 分钟的一次性 `nonce`。Android 用 Credential Manager，iOS 用系统认证会话和 PKCE。只请求身份和邮箱。
2. 原生宿主向 `auth/google` 提交相同的平台和设备名、挑战值及 `idToken`。服务端用 Google 验证库校验凭证，按 `sub` 认定账号。相同邮箱已有其他登录方式时停止合并。登录成功返回大世记会话及 `provider: google`。
3. 注销 Google 账号要带当前会话和新挑战，通过 `account/delete/google` 再次验证同一身份。登录后本机私密区仍由设备的系统认证保护。

本地测试用隔离证书及测试声明验证服务端逻辑。真实授权还需要 Google 测试用户、对应平台签名和可达的账号服务。不要在日志中记录授权码或令牌。

## 客户端对接

首尔联调包在运行 Android Gradle 或 `ios/build.sh` 的同一个终端中设置以下变量。保留端口和 `/v1` 路径。未设置时仍可构建纯本机版。详见[实际部署与数据目录](../docs/大世记服务端架构设计.md)。

```sh
export DAYSJI_API_URL=https://api-daysji.rakux.online:58444/v1
```

全部接口为 `POST /v1/<op>`，请求体为 JSON。`auth/code`、`auth/login`、`auth/google/challenge`、`auth/google` 公开，其余使用 `Authorization: Bearer <token>`。无参数操作发送 `{}`。错误响应是非 2xx 和 `{ "error": "中文提示" }`。

- **账号和设备** — `auth/code` 接受 `email`，`auth/login` 接受 `email`、`code`、`device`。登录返回 `token`、`userId`、`email`、`deviceId`。`me` 返回当前账号、设备列表和 AI 授权及配置说明。`devices/revoke` 接受 `id`，`account/delete` 接受新验证码 `code`。
- **同步** — `sync` 返回当前账号普通记录的 `items` 和 `conflicts`。支持 `entry`、`chain`、`plan`、`preferences`。携带旧私密同步字段或旧记录类型的请求整批返回 HTTP 422。传 `changes` 时，每项要求 `kind`、`id`、`base`、`opId`、`deleted`、`value`。新建使用 `base: 0`，删除使用 `value: null`。相同操作重复提交只确认原写入。版本不匹配时返回 HTTP 200、当前冲突项和当前完整清单，整批不写。已删 ID 持久保留删除标记，重新添加需使用新 ID。数据库保留操作、设备、版本和时间元数据，API 只提供当前内容和删除标记。一次提交最多 1000 项，HTTP 请求体最多 8 MiB。
- **普通转私密**　客户端先持久保存本机私密副本，再向 `sync` 提交原普通条目的 `kind: "entry"`、`id`、`base`、`opId`、`deleted: true`、`value: null`、`withdraw: true`。同批更新或删除仍引用该条目的普通数据。版本冲突或仍有当前引用时整批回滚，客户端应保留待撤回状态，处理冲突后重试。成功后清除普通原文、历史及关联 AI 任务，服务端返回带 `withdrawn: true` 的普通删除标记。其他设备收到后清除旧普通副本及其冲突缓存，服务端拒绝新增引用。发起端须在本批无冲突且收到该标记后确认撤回完成。已有的常规删除标记仍可按当前版本补交撤回。
- **历史版本**　向 `sync` 单独提交 `{"history":"普通记录 ID"}`，按时间倒序返回当前账号这条记录最近 30 个已被替换的版本。删除原文时同一事务清除旧版本。私密记录不存明文历史。
- **AI 整理** — 使用 `ai/consent` 的 `enabled` 改变授权，`ai/run` 以 `id`、`version` 显式提交已同步的普通条目。客户端负责选择新写条目或用户指定的历史条目。配置完整后才可开启授权，提供方、模型、服务地址或留存说明改变后需要重新授权。后台队列独立于保存，仅处理授权的已保存普通文字，最多发送 1200 字经标识遮蔽的正文片段，拒绝图片与待校文字。`ai/results` 返回 `pending`、`failed` 或 `ready`，可用结果的标签、对象、动作、摘句及事实状态带同版本的逐字证据，原文中的时间表述由摘句和证据保留。撤回停止排队任务并阻止在途结果发布，`ai/clear` 清除已发布和未完成的整理。修改、删除或转私密会使相关版本的任务和结果立即失效。已传到提供方的数据按配置展示的保留规则处理。
- **照片识别一次性 AI 增强** — `POST /v1/ai/photo` 使用 `Authorization: Bearer <token>`，面向已登录且授权账号 AI 的手机照片识别。手机整页编辑只发送 `kind: "image"`。服务端兼容旧版文字请求。图片响应中 `finish_reason: "length"` 视为失败。严格请求体为 `{ "kind": "text" | "image", "content": string, "provider": string, "confirmed": true }`，只即时转发模型并返回 `{ "output": string }`，不写入任务库，不自动保存，不进入常规 AI 队列。图片为在本机合成遮盖的整页 PNG，最长边 1800 像素，最大 4 MiB。仅该端点接受图片，`ai/run` 等其他端点仍拒绝图片。已送达第三方的内容无法撤回，受服务方留存规则约束。

测试覆盖本地 SMTP 投递边界与 OpenAI-compatible 请求格式。实际邮件送达、外部模型效果、双端宿主和浏览器验收须在对应环境另行确认。

## 分页同步

先部署新版服务。旧客户端继续发送原格式并收到完整列表，仍受其 8 MiB 接收限制。新端看到 `me.syncPages === 1` 才启用分页。原生提醒校验发送头 `X-DaysJi-View: reminders` 和空正文对象，仅取偏好。旧服务会忽略这个头。

- 首次请求传 `{"page":{}}`。每页至多 1000 项，记录正文预算 7 MiB。响应含 `snapshot`、`next`、`delta` 及原有字段。非空 next 是上一页的末项 kind、id，下一次传 `page: {snapshot,after:next}`，不重发 changes。续页可原样重试。旧端写入也在事务中推进快照。快照变化时返回 `restart:true`，客户端放弃半成品，至多尝试三轮。
- 上传按 UTF-8 字节和 1000 项双重拆批，撤回和解除关联保持原子性。写入附带本轮最近的 snapshot。仅当快照匹配且无冲突时服务可返回 `delta:true`，客户端只合并本批回执。否则读取完整分页视图。操作重试沿用原 opId。旧版快照恢复后会重新生成对账基准。
- 每次新同步仍从首个快照开始。当前协议不跨进程保存半份清单。单条超预算或单次撤回关联过多时拒绝整批并提示处理。
