"""Text delivered next to the Windows portable edition."""
def intro(full):
    edition = '完整绿色版' if full else '轻量绿色版'
    speech = '''要用本地配音或 DeepSeek 通话，在「通话中心」选择中文或日语。
  中文默认用大肥鱼 · Breeze TTS 2，日语默认用银龙 · Irodori。
  两套配音需要 NVIDIA 显卡及支持 CUDA 13 的驱动。Breeze 还需 BF16。首次加载模型需要一些时间。
  SenseVoice 和 Qwen3-ASR 都使用 CPU。可在「通话设置」选择。''' if full else '''本包适合文字聊天、QQ 私聊和 GPT-Live 原生通话。包含 SenseVoice，未附 Qwen3-ASR 和本地配音。
  想用大肥鱼的 DeepSeek 本地识别通话或中日语配音，请下载完整绿色版。'''
    return f'''DragonBot   ·   {edition}   ·   Windows x64

从这里开始

1. 完整解压到可写的本地目录，例如 D:\\DragonBot。请保留 app 文件夹。
2. 双击「启动 DragonBot.cmd」。首次打开会创建「用户数据」，无需安装环境或下载模型。
3. 打开「伙伴管理 → 模型与密钥」，为这位伙伴选择服务和模型。使用 API 时按需填写密钥。
   选择 OpenAI 订阅时，先在这台电脑上安装 Codex 并用 ChatGPT 登录。包内不带 Codex 或任何账号。
   配置好后点「保存并应用」。
4. 想先试打电话，给 Astra 配置可用的 GPT-Live，打开「通话中心」，选「原生」或「订阅原声」再点「语音通话」。
   不用绑定 QQ。通话需要联网、浏览器和麦克风。使用云端服务会消耗对应额度。
   在「通话中心 → 通话设置 → 翻译模型」选择字幕翻译模型。GPT-Live API 默认选「API · GPT-6 Luna」，订阅默认选「订阅 · GPT-6 Luna」。
   订阅不可用时不会自动切到付费 API。本地识别时锁定为「通话模型」，提示「翻译任务由通话模型完成」。
5. 想用 QQ 私聊，在「QQ」页点「绑定 QQ」，用手机 QQ 扫码。主动聊天、自然连发和 QQ 语音回复也在这一页设置。

声音和形象

  {speech}
  默认有银龙和大肥鱼。面板动态预览需要 Windows 的 WebView2 Runtime。
  个人 RVC 模型、需另外授权的 Cubism SDK 和系统驱动由你自行准备。

搬家和备份

  点窗口右上角的 × 会收至托盘。移动前请右键托盘图标，选「停止并退出」。
  伙伴、密钥、绑定和记忆单独保存在「用户数据」。同一台电脑、同一 Windows 用户下可移动整个文件夹。
  换绿色版时先解压到新目录，再把旧的「用户数据」复制到新目录，与新版的 app 放在一起。
  自己改过的 app\\local 配置、外接路径和第三方模型请另行备份。设过开机启动时，移动前先关，移好后再开。
  换电脑或 Windows 用户时，请先在「记忆」中导出，再在新电脑导入。原机加密的密钥和绑定需重新配置。
  分享时只发送原始压缩包。请勿转发用过的「用户数据」或自行重新打包工作目录。

遇到问题

  下载不完整或怀疑解压出错时，双击「工具\\检查文件.cmd」。它只核对随包文件，个人数据不参与校验。
  极简系统若提示缺少 VCRUNTIME140 或 MSVCP140，请使用微软的 Visual C++ x64 运行库。
  https://learn.microsoft.com/zh-cn/cpp/windows/latest-supported-vc-redist
  若解压工具报路径过长，请将 ZIP 放在磁盘根目录附近，在该目录打开 PowerShell 执行
  tar.exe -xf .\\DragonBot-Win64-Portable{'' if full else '-Lite'}.zip

  使用说明见 app\\docs\\使用说明.md。绿色版内置的角色美术仅限非商业使用，整包供个人非商业体验。
  自研代码、两条内置参考音、项目图标和三张界面截图的 MIT 许可见 app\\LICENSE。
  具体授权范围和第三方声明见 app\\docs\\THIRD_PARTY_NOTICES.md。
  分享时请保留上述文件、app\\NOTICE.txt、app\\licenses 和各组件附带的许可及署名。
  https://github.com/Silverdragon003/dragonbot'''


def notice(stage, full):
    text = (stage/'offline/NOTICE').read_text('utf-8-sig')
    a, b = text.index('offline/manifest.json'), text.index('\n形象\n')
    text = text[:a] + (
        'licenses/installer-origins.json 记录制作时使用的安装资源、校验值和上游地址，可能含未随本版分发的组件。\n'
        '实际随包文件及校验值见 runtime/checksums.json。部分许可在 licenses，其余见对应组件目录。\n'
    ) + text[b:]
    text = text.replace(
        '各组件、角色美术及参考音保留各自原有权利。',
        '第三方组件和角色美术按各自许可使用。内置参考音、项目图标和界面截图的 MIT 授权范围见 docs/THIRD_PARTY_NOTICES.md。'
    )
    text = text.replace('包内保留所需原始文件。安装器在本机将贴图与绑定信息整理为通话形象', '构建时将上游贴图与绑定信息整理为通话形象')
    text = text.replace('安装后各形象的', 'local/avatar 内各形象的')
    text = text.replace('npm 依赖以原始 tgz 提供，详见各包和锁文件。', 'npm 依赖请查阅随包的许可证及上游项目。')
    text = text.replace('保留原始压缩包、GPL 许可及 README', '随附 GPL 许可及 README')
    if full:
        text = text.replace('VoxCPM 2、Irodori-TTS', 'Irodori-TTS')
        text = text[:text.index('运行环境包含 uv、')] + (
            '运行时包含 python-build-standalone、PyTorch、torchaudio 等。Python 依赖和 CUDA 库适用各自许可。\n'
            '仅保留推理环境，省去开发头文件、安装缓存和部分前端资源。各模块原有许可证见 local/tts/lib 中对应包与 dist-info 目录。\n'
        )
    else:
        text = text[:text.index('可选语音引擎与模型')]
    return text
