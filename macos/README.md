# Closure Assistant · macOS 实验版

在 Apple Silicon Mac 上用 AppKit 和 WKWebView 运行独立桌宠。可选联动仅针对 Codex / ChatGPT 桌面端。Windows 版的多客户端监控、全局快捷键、自动更新和主题加载尚未移植。

## 本机构建

需要 Apple Silicon、Xcode 或 Command Line Tools，以及能用系统 `afconvert` 读取 Ogg Vorbis 的 macOS。建议使用 macOS 15.4 或更高版本。请使用完整仓库，在根目录运行以下命令，或在 Finder 中双击 `macos/Build.command`。

```sh
./macos/Build.command
```

脚本在本机编译 arm64 应用，转换配音和音效，完成临时签名后打开 `macos/build/Closure Pet.app`。不需要 Node.js、Rust 或 Windows 工具链。重新构建前请退出旧版。若系统无法解码 Ogg，构建会报错并停止。当前没有公证过的安装包。

## 操作

- 左键点击互动，拖动移动。透明区域根据角色像素判断鼠标穿透。
- 右键打开设置。角色和气泡尺寸在收起面板或按 Esc 时一起应用。静音立即生效，保留音量值。首次使用默认日语、25% 音量。
- 从菜单栏爪印图标隐藏、显示、唤回到鼠标所在屏幕或退出。登录时启动和「仅 Codex 前台显示」默认关闭。
- 默认闲置一分钟后间歇播放待机动画，鼠标移入角色可唤醒。隐藏时暂停绘制、语音和鼠标检测。
- 打开或切回受支持的桌面客户端会恢复桌宠，客户端退出或最后一个普通窗口消失时自动隐藏。切换到其他应用时仍可显示。窗口判断使用系统通知和低频检查，只根据进程、窗口编号、图层和尺寸判断，无法可靠区分最小化与关闭最后一个窗口。

## 可选的 Codex 联动

当前识别的桌面端标识为 `com.openai.codex`。在设置中点击「查询官方用量」才会尝试启动桌面端自带的 Codex CLI，以标准输入输出调用 app-server 的额度和账户累计用量接口。该功能需要 Python 3，受客户端版本、登录状态和接口支持情况限制，不提供单轮 Token。深色配色入口只在 Finder 中显示配色文件。

桌宠通过 macOS 本地通知接收事件名。下面的命令只模拟事件，不会发起任务。

```sh
/usr/bin/notifyutil -p org.closurecodex.pet.start
/usr/bin/notifyutil -p org.closurecodex.pet.completion
```

在支持 [Hooks](https://learn.chatgpt.com/docs/hooks) 的 Codex 版本中，可将上述命令分别用于 `UserPromptSubmit` 和 `Stop`，将 `org.closurecodex.pet.interrupted` 用于 `Interrupt`。请自行复核命令和项目信任范围。构建脚本不会安装钩子、修改客户端设置或读取会话。Stop 仅表示本轮结束。仅在明确得知失败时才使用 `org.closurecodex.pet.failure`。本地通知没有身份认证，只用于展示，不作为任务结果凭证。

## 验证

```sh
./macos/Build.command --build-only
./macos/Build.command --smoke-test
```

冒烟测试需要已登录的图形桌面，会短暂显示测试窗口。测试使用独立标识、非持久化 WebKit 存储及模拟音频，检查页面加载、隐藏时暂停渲染、原地显示、右键面板和菜单栏唤回。要检查真实音频，请在普通构建中切换语言并试听。要检查客户端联动，请分别尝试最小化最后一个窗口、从 Dock 恢复和退出客户端。

## 资源和许可

脚本从 [共享桌宠目录](../shared/companion/upstream/) 读取动画、语音、字体、Spine 运行时及前端模块，复用当前检出版本的语音队列和语言回退规则。应用包包含原版权声明和许可。请参阅 [NOTICE](../shared/companion/upstream/NOTICE.md) 与[第三方声明](../THIRD-PARTY-NOTICES.md)。构建产物和转码资源仅供本机使用，请勿提交。
