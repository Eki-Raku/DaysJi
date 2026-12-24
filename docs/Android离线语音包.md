# Android 离线语音包

## 在大世记里怎么用

首次安装不含模型。打开「＋ → 手动录入」，按住麦克风。有可用的系统离线中文识别时，仍走系统服务。没有服务、缺少中文模型，或服务启动超过 3.5 秒仍无响应时，应用询问是否下载约 77 MB 的语音包。麦克风权限被拒、静音、上滑取消均不会触发下载。

- 只有点击下载才联网。收起面板后可以继续编辑，下载由当前应用进程继续。再次按住麦克风能查看进度。取消下载会清除临时文件。
- 下载完无需重启，也不会自动录音。重新按住说话，首次使用须授予麦克风权限。边说边显示临时结果，松手写入一次，上滑取消保留原文。
- 同一版本的语音包在重启和覆盖安装后继续使用。系统终止应用时未下完的部分会在下次重试前清理。暂不支持断点续传。
- 录音仅在内存中处理，不写文件、不上传。网络只用于用户选择的模型下载，来源是 Hugging Face。下载源不可达时可重试或继续键盘输入。

## 选型依据

在 Mac 上对每款模型分别跑完 [CAiRE/ASCEND 测试集](https://huggingface.co/datasets/CAiRE/ASCEND/tree/737e9800ae31be9932ba8464c80366559bd28424/main)的 1,315 条自然对话。大世记现有语音入口面向普通话，因此以中文和中英混说合计表现为主要依据，并单列纯英文作为对照。模型名链接到本次使用的固定版本。

| 流式 Zipformer INT8 | 文件合计 | 中文 685 条 | 中英混说 373 条 | 中文与混说合计 | 英文 257 条 |
| --- | ---: | ---: | ---: | ---: | ---: |
| [中文 14M](https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-zh-14M-2023-02-23/tree/204ad334e2e683fd295359930cc16fc0432a23ac) | 25.35 MB | 29.47% | **46.70%** | 38.69% | 108.90% |
| [中文 WenetSpeech](https://huggingface.co/pkufool/icefall-asr-zipformer-streaming-wenetspeech-20230615/tree/25585345e5c2d0e243996d99162b453905d3738d) | 77.11 MB | **16.75%** | 47.90% | **33.41%** | 143.69% |
| [中英双语](https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20/tree/98590b7ed6443e77b714204da2757d75e1a642f4) | 198.27 MB | 39.77% | 56.92% | 48.95% | **66.72%** |

表中均为错误率，越低越好。对参考文本和输出做 NFKC 规范化、转小写并去掉标点，汉字和数字按单字，英文按词。把每条的替换、插入和删除次数相加，再除以全部参考单元数。插入较多时可以超过 100%。中文与混说合计使用 10,313 个参考单元，三款分别出现 3,990、3,446、5,048 次编辑。没有对两组百分比取平均。

当前采用 WenetSpeech 中文模型。纯英文是双语模型的优势场景，三款对中英混说的错误率都较高。以上结果仅用于这三款模型的相对比较，不能代表特定手机的收音质量或日记口述准确率。

## 模拟器复核

Android 12L（API 32，arm64）断网，测试副本用应用原有的 `VoiceDecoder` 逐条读取同一批 16 kHz PCM。按 ASCEND 测试集原始行序分组，用 Python 3.12 的 `random.Random(20261224)` 依次从 zh、mixed、en 组用 `sample` 无放回抽取 32、20、12 条，每款跑 64 条。每条重建解码器。抽样用于复核端上表现，选型仍以完整测试集为准。

| 模型 | 中文 | 混说 | 中文与混说合计 | 英文 |
| --- | ---: | ---: | ---: | ---: |
| 25 MB | 27.56% | 53.28% | 40.94% | 109.09% |
| 77 MB | **17.78%** | 47.95% | **33.48%** | 151.14% |
| 198 MB | 37.78% | **36.48%** | 37.10% | **63.64%** |

中文和合计的首选都仍为 77 MB。混说单项在抽样与完整集上的优胜者不同，不能据此宣称某一款在混说上稳定领先。

Android 12L 和 Android 15（API 35）都通过实际下载、覆盖安装后断网加载、静音处理和返回关闭面板的检查。Android 15 的测试副本在采集后将帧替换为[公开样例](https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-zh-14M-2023-02-23/blob/204ad334e2e683fd295359930cc16fc0432a23ac/test_wavs/0.wav)，实测收到 15 次中间结果、松手只写入一次、上滑取消保留原文。模拟器虚拟麦克风未可靠传入可识别的人声，未验证实际麦克风的人声采集。标准 APK 不包含测试录音、替换逻辑或模型。

## 复测

测试集由 CAiRE 发布，许可为 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)。请从原始仓库取得录音和标注。本仓库不附带录音、逐条转写或权重。

1. 从上述固定版本下载 `main/test-00000-of-00001.parquet`。为每种模型各建一个目录，每个目录平放一套 INT8 的 encoder、decoder、joiner 和 `tokens.txt`，保留原始文件名。
2. 25 MB 与 198 MB 选择 `epoch-99-avg-1.int8.onnx` 的三份文件。77 MB 选择 `exp/*-epoch-12-avg-4-chunk-16-left-128.int8.onnx` 及 `data/lang_char/tokens.txt`，文件大小和摘要见 [VoiceModels.kt](../android/app/src/main/java/cn/daysji/android/VoiceModels.kt)。
3. 用 Python 3.12 在独立环境中运行以下命令。脚本离线读取本地文件，每款输出一行汇总。使用 16 kHz 单声道、100 ms 分帧、双线程 CPU、贪心解码，松手后补 500 ms 静音并刷新尾句。

```sh
python3 -m venv .venv-asr
.venv-asr/bin/python -m pip install sherpa-onnx==2.0.4 pyarrow==27.0.0 soundfile==0.14.0 numpy
.venv-asr/bin/python android/tools/compare_voice.py \
  main/test-00000-of-00001.parquet zh14m wenetspeech bilingual
```

## Android 实现与边界

- [原生协议](../mobile/bridge.md)沿用每次长按独立的会话标识。切换页面、切后台或失去音频焦点时停止采集，丢弃过期回调。系统端侧接口从 API 31 开始尝试，API 30 直接询问补充包。没有按厂商分支。
- [下载器](../android/app/src/main/java/cn/daysji/android/VoicePack.kt)仅接收内置清单，逐次检查 HTTPS 跳转、文件长度和 SHA-256。在应用私有的 `no_backup/voice/` 下先写临时目录，再整体重命名。解码前重新验证，损坏后重新询问下载。模型不随账号资料同步。
- [解码器](../android/app/src/main/java/cn/daysji/android/LocalVoice.kt)使用 [sherpa-onnx 2.0.4](https://github.com/k2-fsa/sherpa-onnx/releases/tag/v2.0.4) 和 ONNX Runtime。通用 APK 带 arm64-v8a、armeabi-v7a、x86、x86_64 四种架构，压缩后的语音原生库合计约 45.8 MB，另有桥接代码。模型单独占用 77,108,721 字节。
- 从 0.1.4 开始，[平台依赖例外](../LICENSE-EXCEPTION.md)列入 sherpa-onnx 及必要依赖。[许可文件](../android/app/src/main/assets/licenses)随 APK 提供。语音模型按需由原始仓库下载，网络可达性取决于设备所在的网络。
