# 大世记离线版原生接口

仅允许内置的单页资源调用。构建时复制 prototype/dist/大世记.html 为 index.html。无远端 URL，无外链导航，不记录请求内容。
JS 主动发起，Android window.DaysJi.postMessage(JSON.stringify({id,op,args}))，iOS window.webkit.messageHandlers.daysji.postMessage({id,op,args})。id 为字符串，args 总是字典。原生以安全的 JSON 编码调用 window.daysjiReply({id,ok:true,value}) 或 {id,ok:false,error:"可展示的中文错误提示"}，无返回内容用 null。串行执行写入，不把用户文本拼成脚本。

- load() → {ordinary:string|null}，普通区 JSON 字符串由前端生成。首次为 null，损坏要报错。
- unlock() → {vault:string|null}，每次新会话通过系统生物识别或设备凭据，解密已有私密区，首次为空。未设屏幕锁拒绝。密钥仅本机，永远不传给 JS。
- save({ordinary:string,vault?:string}) → null。若未传 vault，绝对不能覆盖盘上已有私密数据。传入则必须在认证后加密保存。两个分区单文件原子写入，普通区也加密，禁止备份。拒绝静默丢数据。
- lock() → null 清除认证状态与临时私密密钥。App 进入后台原生自行锁定并遮罩，调用 window.daysjiEvent?.('background') 通知 JS 清除，回到前台调用 window.daysjiEvent?.('foreground')。原生认证弹窗、相机和照片选择过程中不能弄丢当前前台编辑器或 OCR 请求，私密区不可调相机。
- scan({source:"camera"|"photos"}) → {image:string,lines:string[]}，image 是纠正方向且压缩过的 JPEG data URL，长边不超过 1800。取消返回 null。无字可返回空数组。清理临时文件，不落入相册，端内中文 OCR。
- notifications({request:boolean,items:[{id:string,at:number}]}) → {enabled:boolean}，at 为未来毫秒时间戳。request=true 时才触发系统通知授权。每次替换本应用的提醒，空数组清理。使用通用文案「大世记」「今天有一件事待查看」，无其他内容。最多 48 条，无网络。点开回应用首页。
- theme({dark:boolean}) → null，系统栏深浅色。Android 系统返回键调 window.daysjiBack()，返回 false 才退出。页面不自行处理通知以外的原生跳转。
