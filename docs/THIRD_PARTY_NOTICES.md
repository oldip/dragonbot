# 独立许可与第三方声明

## MIT 授权范围

[根目录的 MIT 许可证](../LICENSE) 适用于 DragonBot 已确认授权的自研代码，包括根目录的启动、安装和更新脚本，以及 `desktop/`、`src/`、`web/`、`voice/`、`scripts/` 和 `tests/` 中的自研程序和测试。

以下六个文件也按同一份 MIT 许可证授权，可以单独复用、修改、分发或商用。复制或分发全部或实质性部分时，请保留原版权和许可声明。

| 项目素材 | 文件 |
| --- | --- |
| 银龙参考音 | `assets/voices/iro.wav` |
| 大肥鱼参考音 | `assets/voices/whale.wav` |
| 项目图标 | `assets/astra.ico` |
| 界面截图 | `docs/images/panel.png`、`docs/images/call-desktop.jpg`、`docs/images/call-phone.jpg` |

## 角色美术

| 内容 | 使用范围与来源 |
| --- | --- |
| 银龙（银白龙姬） | ZipZipPipe 原案，Sonata1015 制作。[角色使用说明](https://github.com/Sonata1015/aigirls-live2d-usmodels/blob/13845c2d0b8988f794b0979861f77ff05f44cff9/characters/astra/LICENSE.md)限个人非商业使用，要求保留原作者署名、来源和改动说明。 |
| 大肥鱼（蓝鲸女仆） | 上善无形原案，ZipZipPipe 设计女仆造型，Sonata1015 制作。[角色美术及其改编](https://github.com/Sonata1015/aigirls-live2d-cnmodels/blob/56cfa05797a4a439d534031e1a4fbc7a56d37493/characters/deepseek/LICENSE.md)采用 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans)。仅限非商业使用，分享时注明署名、来源、许可及修改，分享改编作品时须按相同方式授权。 |

DragonBot 将两套形象的贴图和绑定打包，在通话中接入口型、表情和动作。详细署名见[项目致谢](https://github.com/Silverdragon003/dragonbot#credits)。用户自行导入的角色、参考音和变声模型按各自授权使用。

## 渲染引擎

**LangCore Live2D Studio**　渲染、物理模拟和绑定解析代码适用 [AGPL-3.0-only](https://github.com/Misakago/langcore-live2d-studio/blob/eb433788158fd100ab014bb8f872af3085455424/LICENSE)。安装器选取固定版本的源文件，生成构建入口并打包为浏览器使用的 `runtime.js`。每套形象的 `langcore/` 目录内保留引擎源码、`LICENSE` 和 `entry.js`，同级形象目录的 `NOTICE.md` 记录版本和重建命令。

分发编译后的引擎（含交付给浏览器的版本）时，要按 [LangCore 交付说明](https://github.com/Misakago/langcore-live2d-studio/blob/eb433788158fd100ab014bb8f872af3085455424/docs/ASSETS_LICENSE.md#original-characters)提供与该构建相符的源码和构建、安装脚本。若集成后构成受 AGPL 约束的组合程序，须按 AGPL 履行对整体的许可和源码提供义务。修改后的程序支持远程交互时，须向远程交互用户显著提供免费获取该版本完整对应源码的网络入口。

**Live2D Cubism**　用户自行取得的 SDK、Core 与 Framework 遵循 [Live2D 授权条款](https://www.live2d.com/en/sdk/license/)。安装后可在 `avatar/cubism-web-5r6/` 中查阅许可、声明和可再分发文件列表。参见[安装说明](可选组件.md#本机安装-cubism)。

## 语音与记忆模型

推理代码、权重和配套模型可能采用不同许可。下表对应安装器的[配音模型清单](../scripts/setup/models.json)和[识别模型来源](../src/calls/local-asr.mjs)。

| 组件 | 许可与核对位置 |
| --- | --- |
| Breeze TTS 2 | [原版模型许可 v1.1](https://huggingface.co/BreezeBlue/Breeze-TTS-2/blob/3e28c5151381a722f1d8661b4118c298caa77aa4/LICENSE)和 [INT4 模型许可 v1.0](https://huggingface.co/alimpfard/breeze-tts-2-int4/blob/4c7823d8a6312969ce03908b097310b9dc0e78c7/MODEL_LICENSE)均限研究或非商业用途，商用须另获书面许可。[原版](https://github.com/breezeblue-ai/breeze-tts/blob/a43d19e718b322e1cb3b2aa66f6d37d7945f4b21/LICENSE)和 [INT4 版](https://github.com/alimpfard/breeze-tts-2/blob/26d42f53dbad35074f8acf41f29c122bb4235c48/LICENSE)推理代码均采用 Apache-2.0，这项许可不适用于模型权重。 |
| Irodori-TTS | [Irodori-TTS v5 Small 模型](https://huggingface.co/Aratako/Irodori-TTS-v5-Small/blob/041d283300abd513046421c706165700e0b2c1dd/README.md)和[引擎](https://github.com/Aratako/Irodori-TTS/blob/aeff5930839bd729b293b651b2371aa4e4c669bf/LICENSE)采用 MIT。配套组件另见 [DACVAE 代码](https://github.com/facebookresearch/dacvae/blob/414c20785fc3a28373073ea8ef7a1316eeeaca6e/LICENSE)、[日语权重](https://huggingface.co/Aratako/Semantic-DACVAE-Japanese-32dim)、[SilentCipher 代码](https://github.com/SesameAILabs/silentcipher/blob/d46d7d0893a583d8968ab3a6626e2289faec9152/LICENSE)和[权重](https://huggingface.co/Sony/SilentCipher)。 |
| VoxCPM | [VoxCPM2 模型](https://huggingface.co/openbmb/VoxCPM2/blob/7936080b41163874f38610f46f438e2c0757f9fd/README.md)与 [VoxCPM 引擎](https://github.com/OpenBMB/VoxCPM/tree/300e4260b509066151d623dc9c0aa922cf82232b)采用 Apache-2.0。 |
| 本地识别 | [SenseVoiceSmall](https://huggingface.co/FunAudioLLM/SenseVoiceSmall) 原模型标注 FunASR Model License v1.1，[Qwen3-ASR 0.6B](https://huggingface.co/Qwen/Qwen3-ASR-0.6B) 原模型标注 Apache-2.0。[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 采用 Apache-2.0，[Silero VAD](https://github.com/snakers4/silero-vad) 采用 MIT。 |
| 向量记忆 | [BGE-small-zh-v1.5 量化版](https://huggingface.co/Xenova/bge-small-zh-v1.5/tree/75c43b069aac4d136ba6bc1122f995fedcfd2781) 随附的 [MIT 声明](../src/memory/engine/BGE-LICENSE.txt) 署名 staoxiao，仅对应 BGE 模型。 |

## 软件依赖

- **QQ 接入**　`@tencent-connect/qqbot-nodejs` 采用 MIT。`qrcode-terminal` 附有 Apache-2.0 许可，其中 `vendor/QRCode/` 的代码另有 MIT 声明。
- **QQ 语音解码**　[`silk-wasm`](https://github.com/idranme/silk-wasm)（© 2024 idranme）附有 MIT 许可，见 `node_modules/silk-wasm/LICENSE`。
- **运行环境**　Node.js、Python、WebView2、cloudflared、FFmpeg、推理库和其他依赖保留各自许可。FFmpeg 的许可取决于实际构建，安装器提供的版本附有 `bin/ffmpeg-LICENSE.txt`。
- **版本清单**　见[主程序依赖](../package-lock.json)、[记忆引擎依赖](../src/memory/engine/package-lock.json)、[语音识别依赖](../scripts/setup/asr-lock.json)与[配音组件](../scripts/setup/tts.mjs)。完整条款以所用版本的许可、版权声明和附带通知为准。

## 在哪里查看随包许可

| 获取方式 | 核对位置 |
| --- | --- |
| 源码包 | 根目录 `LICENSE`、各源文件的声明，以及下载组件目录中的许可文件。形象安装目录为 `avatar/silver-v1/` 和 `avatar/whale-v1/`。 |
| 绿色版 | `app/LICENSE`、`app/NOTICE.txt`、`app/licenses/` 和 `app/local/avatar/`。实际随包文件见 `app/runtime/checksums.json`。 |

第三方素材和组件的具体授权范围以各自的许可原文为准。
