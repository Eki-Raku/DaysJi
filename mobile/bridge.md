# 大世记原生接口

仅允许内置的单页资源调用。构建时复制 prototype/dist/大世记.html 为 index.html。页面不加载远程资源，外部请求经下列专用原生接口处理。禁止记录请求正文、令牌和服务密钥。
JS 主动发起，Android window.DaysJi.postMessage(JSON.stringify({id,op,args}))，iOS window.webkit.messageHandlers.daysji.postMessage({id,op,args})。id 为字符串，args 总是字典。原生以安全的 JSON 编码调用 window.daysjiReply({id,ok:true,value}) 或 {id,ok:false,error:"可展示的中文错误提示"}，无返回内容用 null。串行执行写入，不把用户文本拼成脚本。

- `load()` 返回 `{ordinary:string|null,storage:2,revision:string,legacy:boolean,parts?:string[]}`。首次为空，旧格式无分块时由 ordinary 读取完整文档。新格式下 ordinary 仅供提醒读取偏好、会话及接收设备版本，parts 按原顺序拼接为完整 JSON。损坏时禁止返回空库。
- `unlock()` 返回 `{vault:string|null,parts?:string[]}`。每次新会话先通过系统身份验证，再打开本机私密区，空区返回 `null`。Android 使用 `BiometricPrompt`，调用时不传 `CryptoObject`，支持强生物识别或设备凭据。iOS 使用 `LocalAuthentication` 验证设备所有者。无可用设备认证时拒绝打开。
- `save({ordinary,vault?,revision,parts,privateParts?})` 成功返回 `{revision:string}`。分块数组中的字符串是新内容，数字是同一分区上一版本的分块下标。宿主拒绝过时版本，先写新加密块，再原子替换双分区清单，最后回收无引用块。省略 `vault` 时只更新普通区。写入 `vault` 必须处于有效本机会话。原生层加密并原子提交快照。Android 使用普通记录已有的 Keystore 保护，iOS 使用设备本机 Keychain 保护。静态密钥独立于锁屏密码，私密数据排除系统备份和设备迁移。
- `lock()` 清除认证状态和可见私密内容。App 进入后台原生自行锁定并遮罩，调用 `window.daysjiEvent?.('background')` 通知 JS 清除，回到前台调用 `window.daysjiEvent?.('foreground')`。退出或切换账号时同样关闭当前私密会话。原生认证弹窗、相机和照片选择过程中保留当前前台编辑器或 OCR 请求。私密区不可调相机。
- `scan({source:"camera"|"photos",imageOnly?:boolean})` 返回 `{image:string,lines:string[],boxes?:Box[]}`。默认本机中文 OCR，可附归一化行坐标。开启整页 AI 时传 `imageOnly:true`，两端只返回纠正方向的 JPEG data URL（长边至多 1800 像素），行和坐标为空，不执行本机 OCR 或上传。取消返回 null，清理临时文件，不写入相册。
- notifications({request:boolean,items:[{id:string,at:number}]}) → {enabled:boolean}，at 为未来毫秒时间戳。request=true 时才触发系统通知授权。每次替换本应用的提醒，空数组清理。使用通用文案「大世记」「今天有一件事待查看」，无其他内容。最多 48 条，无网络。点击后按有效标识进入计划或回顾，失效时提示内容已更新。标识绑定接收设备、提醒时间、期次和内容版本，即使触发时刻相同也要重新校验。更新失败时可从「通知偏好」重试。
- theme({dark:boolean}) → null，系统栏深浅色。Android 系统返回键调 window.daysjiBack()，返回 false 才退出。页面不自行处理通知以外的原生跳转。

## 新增操作

| 接口 | 使用场景和限制 |
| --- | --- |
| `appearance()` | 返回系统外观 `{dark}`。收到 `daysji-appearance` 后重新读取，用户选定的固定外观优先 |
| `notificationTarget()` | 冷启动、恢复或收到 `daysji-notification` 时读取一次 `{id}`。无目标返回空 ID。标识中不包含原文 |
| `voiceStart({session})` | 按下时生成唯一会话标识。端侧中文识别开始后返回 `null`。Android 缺少可用的中文端侧服务或模型时返回 `VOICE_PACK_REQUIRED`。仅在当前编辑器展示下载询问。权限拒绝、麦克风忙、无语音、主动取消均不触发下载，全程不使用联网转写 |
| `voicePackStatus()`、`voicePackDownload()`、`voicePackCancel()` | 仅 Android。无参数，返回 `{state, received, total, error?}`，状态为 `missing / downloading / failed / ready`，大小按字节。仅用户主动点下载或重试才联网。收起不取消，完成不自启录音。[下载和校验](../docs/Android离线语音包.md) |
| `daysji-voice-level` | 原生向当前可见页面派发 `CustomEvent`。仅在当前录音会话就绪后读取 `detail.session` 和 `detail.level`（0 到 1），间隔约 80 ms。Android 识别器可能不提供音量。无采样时显示静态基线。事件不含音频、不持久化 |
| `daysji-voice-partial` | 原生向当前可见页面派发 `CustomEvent`，`detail = {session, text}`。`text` 是识别器这次回调给出的完整临时段，替换本会话上一次的临时段。空字符串清除预览。识别器可不提供中间结果。前端仅在当前会话就绪且仍按住时接收，松手、取消、锁定、离开、失败或超时清除。临时段只用于内存中的预览 |
| `voiceStop({session})` | 松手时停止采集并异步返回 `{text}`。同一会话最多插入一次，空结果保留原文 |
| `voiceCancel({session})` | 上滑后松手、系统返回、离开编辑器、锁屏或超时后取消。过期回执不得写回当前记录。音频不落盘 |
| `appInfo()` | 返回原生安装包的 `{platform,version,build}`。平台为 `android` 或 `ios` |
| `openProject({page})` | 仅支持 `repository`、`releases`、`issues`。宿主拼接固定的 GitHub 项目链接并在外部打开，不接收任意地址 |
| `updateCheck({automatic: boolean})`、`updateSkip({version})` | 双端自动检查传 `true`，优先读取静态清单。手动检查传 `false`，优先查询 GitHub API。限流等待期内只读清单。只跳过本机明确选中的版本。手动检查仍可查看已跳过版本。 |
| `updateDownload({version})`、`updateInstall({version})`、`updateSettings()`、`updateProgress()` | Android 分开下载与安装，桥接不接受地址和路径。iOS 保留置灰操作并提示，不调用安装桥。参见[更新协议](../docs/Android应用更新.md) |
| `scanImage({image})` | 在本机重新识别裁切或旋转的页图，返回格式同 scan |
| `exportRecords({text,private})` | 通过系统保存面板输出当前资料区的普通记录 JSON。仅接受普通分区，拒绝 `private:true`。取消不算成功 |
| `googleAuth({device,token?})` | 原生宿主申请一次性挑战并调起系统登录。无 token 时返回大世记会话，传已有会话 token 时须再次验证同一 Google 用户并注销账号。Google 凭证始终由宿主直接发往配置的服务端 |
| `cloud({op,token?,body})` | 仅支持[服务端接口](../server/README.md)中的常规操作（含照片识别一次性 AI 增强 `ai/photo`，其他端点仍拒绝图片）。Google 验证和注销仅由原生宿主调用。地址在构建时由 `DAYSJI_API_URL` 指定，空配置返回未配置提示 |
| `inference({base,key,model?,text?,photo?})` | 无正文或照片时列出模型。后台整理只用 `text` 传授权的已保存普通原文片段。新照片只用 `photo: {kind:"image",content:string,provider:string,confirmed:true}`。自选与账号渠道都只发送合成遮盖的完整 PNG，去除元数据，最大 4 MiB。整页请求时限 60 秒，截断结果视为失败，密钥不进入账号同步 |

私密资料按设备上的未登录区及各账号分区保存。重新登录原账号只可打开当前设备上该账号的分区。普通记录可以接续同步。普通转私密时，联机接口只提交远端普通副本的撤回变更。

检测到旧版私密资料时，启动只提示。保留后仍可使用普通记录和新的本机私密区。仅在用户选择清理并再次确认后调用 `discardLegacy({confirmed:true,revision})`。旧密文、钥匙及其标识不得经由桥接返回，旧云同步继续关闭。

首次成功写入时逐分区迁移。锁定时原样保留私密分区。降级前必须先在设置中执行「存储格式回退」，验证设备身份后以 `rollback:true` 和最新完整分区写回旧格式。未处理的旧密文存在时禁止回退，因为旧应用可能在启动时自动清理它。回退完成后直接退出，继续在新版编辑会再次迁移。不可直接用旧程序写入分块格式。

读取、保存等待 90 秒。保存回执丢失时停止写入，锁定私密区并提示重新读取。请求编号按页面区分，过期或重复回执不生效。授权、选图、导出和更新下载等待 10 分钟，云端、推理和图片识别等待 180 秒，其余 30 秒。
