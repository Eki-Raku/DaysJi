# 大世记 0.1.1 原生接口

仅允许内置的单页资源调用。构建时复制 prototype/dist/大世记.html 为 index.html。页面不加载远程资源，外部请求经下列专用原生接口处理。禁止记录请求正文、令牌和服务密钥。
JS 主动发起，Android window.DaysJi.postMessage(JSON.stringify({id,op,args}))，iOS window.webkit.messageHandlers.daysji.postMessage({id,op,args})。id 为字符串，args 总是字典。原生以安全的 JSON 编码调用 window.daysjiReply({id,ok:true,value}) 或 {id,ok:false,error:"可展示的中文错误提示"}，无返回内容用 null。串行执行写入，不把用户文本拼成脚本。

- load() → {ordinary:string|null}，普通区 JSON 字符串由前端生成。首次为 null，损坏要报错。
- unlock() → {vault:string|null}，每次新会话通过系统生物识别或设备凭据，解密已有私密区，首次为空。未设屏幕锁拒绝。设备文件加密密钥留在原生层。私密同步密钥随受保护的分区解锁，仅用于客户端加解密。
- save({ordinary:string,vault?:string}) → null。若未传 vault，绝对不能覆盖盘上已有私密数据。传入则必须在认证后加密保存。两个分区单文件原子写入，普通区也加密，禁止备份。拒绝静默丢数据。
- lock() → null 清除认证状态与临时私密密钥。App 进入后台原生自行锁定并遮罩，调用 window.daysjiEvent?.('background') 通知 JS 清除，回到前台调用 window.daysjiEvent?.('foreground')。原生认证弹窗、相机和照片选择过程中不能弄丢当前前台编辑器或 OCR 请求，私密区不可调相机。
- scan({source:"camera"|"photos"}) → {image:string,lines:string[]}，image 是纠正方向且压缩过的 JPEG data URL，长边不超过 1800。取消返回 null。无字可返回空数组。可附带与行一一对应的归一化坐标 boxes。清理临时文件，不落入相册，端内中文 OCR。
- notifications({request:boolean,items:[{id:string,at:number}]}) → {enabled:boolean}，at 为未来毫秒时间戳。request=true 时才触发系统通知授权。每次替换本应用的提醒，空数组清理。使用通用文案「大世记」「今天有一件事待查看」，无其他内容。最多 48 条，无网络。点击后按有效标识进入计划或回顾，失效时提示内容已更新。标识绑定接收设备、提醒时间、期次和内容版本，即使触发时刻相同也要重新校验。更新失败时可从「通知偏好」重试。
- theme({dark:boolean}) → null，系统栏深浅色。Android 系统返回键调 window.daysjiBack()，返回 false 才退出。页面不自行处理通知以外的原生跳转。

## 新增操作

| 接口 | 使用场景和限制 |
| --- | --- |
| `appearance()` | 返回系统外观 `{dark}`。收到 `daysji-appearance` 后重新读取，用户选定的固定外观优先 |
| `notificationTarget()` | 冷启动、恢复或收到 `daysji-notification` 时读取一次 `{id}`。无目标返回空 ID。标识中不包含原文 |
| `voiceStart({session})` | 按下时生成唯一会话标识。端侧中文识别开始后返回 `null`。不支持、模型未装、麦克风被占用或权限被拒均返回错误，不提交云端 |
| `daysji-voice-level` | 原生向当前可见页面派发 `CustomEvent`。仅在当前录音会话就绪后读取 `detail.session` 和 `detail.level`（0 到 1），间隔约 80 ms。Android 识别器可能不提供音量。无采样时显示静态基线。事件不含音频、不持久化 |
| `daysji-voice-partial` | 原生向当前可见页面派发 `CustomEvent`，`detail = {session, text}`。`text` 是识别器这次回调给出的完整临时段，替换本会话上一次的临时段。空字符串清除预览。识别器可不提供中间结果。前端仅在当前会话就绪且仍按住时接收，松手、取消、锁定、离开、失败或超时清除。临时段只用于内存中的预览 |
| `voiceStop({session})` | 松手时停止采集并异步返回 `{text}`。同一会话最多插入一次，空结果保留原文 |
| `voiceCancel({session})` | 上滑后松手、系统返回、离开编辑器、锁屏或超时后取消。过期回执不得写回当前记录。音频不落盘 |
| `appInfo()` | 返回原生安装包的 `{platform,version,build}`。平台为 `android` 或 `ios` |
| `openProject({page})` | 仅支持 `repository`、`releases`、`issues`。宿主拼接固定的 GitHub 项目链接并在外部打开，不接收任意地址 |
| `updateCheck()`、`updateInstall()`、`updateSettings()`、`updateProgress()` | 仅 Android 支持。桥接不接受下载地址和安装路径，交给系统安装器后不得声称已安装。参见[更新协议](../docs/Android应用更新.md) |
| `scanImage({image})` | 在本机重新识别裁切或旋转的页图，返回格式同 scan |
| `exportRecords({text,private})` | 通过系统保存面板输出选定分区的 JSON 原文。私密导出先重新验证。取消不算成功 |
| `googleAuth({device,token?})` | 原生宿主申请一次性挑战并调起系统登录。无 token 时返回大世记会话，传已有会话 token 时须再次验证同一 Google 用户并注销账号。Google 凭证始终由宿主直接发往配置的服务端 |
| `cloud({op,token?,body})` | 仅支持[服务端接口](../server/README.md)中的常规操作（含照片识别一次性 AI 增强 `ai/photo`，其他端点仍拒绝图片）。Google 验证和注销仅由原生宿主调用。地址在构建时由 `DAYSJI_API_URL` 指定，空配置返回未配置提示 |
| `inference({base,key,model?,text?,photo?})` | 请求手机所选的 HTTPS 服务。无 `text` 与 `photo` 时获取模型列表；有 `text` 时仅提交已授权的已保存普通原文片段；照片识别一次性 AI 增强传 `photo`（同 `{kind:"text"\|"image",content:string,provider:string,confirmed:true}` 代替 `text`），仅该通路接受图片，其他端点与调用仍拒绝图片。自选与账号通路的图片均为 KMS 同规格的扁平 PNG，含用户遮盖、无原图元数据，最大 4 MiB。密钥不进入账号同步 |

本机记录与账号资料按所属用户分别保存。退出后可用同一账号重新登录接续尚未同步的资料。私密资料在解锁时同步，未授权设备需要恢复码或已授权设备生成的临时码。锁定后不得用空白私密区替换云端密文。
