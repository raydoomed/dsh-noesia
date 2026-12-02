# Noesia 语音伴侣

DSH Web 插件：在会话聊天区顶部悬浮 Noesia 数字人。原生聊天、输入框、原生语音输入都不改；Noesia 只做两件事：

1. 用 **DeepSeek 官方 TTS** 朗读已完成的助手回复；
2. 按选择的模式，用 **Vidu 组件版** 渲染口型画面，或只用语音播放。

## 预览

![Noesia 语音伴侣](assets/banner-dark.png)

![Noesia 语音伴侣在 DSH 聊天区顶部](assets/screenshot.png)

## 使用

- 进入一个**已有消息**的会话，聊天区顶部会出现悬浮的 Noesia 待机动画。
- **默认不接通**：平时只有立绘，不建立 Vidu 会话、不产生费用。
- 点 **接通** 后先选模式：
  - **Vidu 数字人**：建立 Vidu 会话，助手回复由 DeepSeek TTS 朗读，并由 Vidu 驱动口型；
  - **语音**：只用 DeepSeek TTS 播放声音，不建立 Vidu 会话，不产生 Vidu 费用。
- 右侧按钮：接通、挂断、收起。挂断后回到纯立绘待机；要换模式，先挂断再重新接通。
- 向下滚动聊天会自动收起成右上角小头像；点小头像展开。
- 未配置 DeepSeek Key 时接通按钮不可用；只配置了 DeepSeek Key 时只能选语音模式。

输入框和语音识别是 DSH 原生的：麦克风由 `@deepseek-ai/dsh-experimental-voice-input-bundle` 提供，转写写进原生草稿。本插件不注册 `ctx.speechToText`、不调用 `getUserMedia`、不画聊天区和输入框。

## 安装

GitHub Release 安装：

```bash
dsh plugin --profile desktop add https://github.com/raydoomed/dsh-noesia/releases/download/v0.1.5/dsh-noesia-0.1.5.tgz
```

也可以在 DSH 的 **插件 → 添加插件** 里粘贴该 tarball URL。dshmarket 收录后可直接搜索 **Noesia voice companion** 安装。

## 配置

### 插件页配置（推荐）

侧边栏 **插件** → **Noesia 语音伴侣** → **语音连接**：

- `Vidu API Key`（仅数字人模式需要）
- `DeepSeek API Key`（TTS，所有模式都需要）
- 音色；高级里还有模型、API 地址和单条朗读上限

保存后字段是 **volatile** 的，宿主原地热更新，不需要重启或手改文件。密钥会写进当前 profile 的 `cordis.patch.yml`（界面遮住输入，文件本身是明文）。

### YAML 覆盖（可选）

也可以继续在 profile 的 `cordis.patch.yml` 里覆盖：

```yaml
- id: noesia
  name: "dsh-noesia"
  config:
    viduApiKey: "<VIDU_API_KEY>"
    deepseekApiKey: "<DEEPSEEK_API_KEY>"
    voiceId: stella
```

可选项：

| 字段 | 默认值 | 说明 |
|---|---|---|
| `voiceId` | `stella` | DeepSeek TTS 音色：`stella` / `tide` |
| `maxSpeakChars` | `4000` | 单条回复最多朗读字符数；超出部分截断 |
| `viduModel` | `vidu-s2` | Vidu 组件版模型 |
| `viduApiHost` | `https://api.vidu.cn` | Vidu 区域端点 |
| `deepseekTtsUrl` | `https://api.deepseek.com/v1/tools/tts` | DeepSeek TTS 端点 |

DeepSeek Key 缺失时不能接通；Vidu Key 缺失时仍可使用语音模式（Vidu 数字人选项不可用）。

## 数据与隐私

- 不上传工作区文件，不读取聊天记录以外的内容。
- 助手回复文本会发送给 **DeepSeek TTS**；选择数字人模式时，文本和形象图还会发送给 **Vidu**。语音模式不联系 Vidu。
- 用户语音由 DSH 官方本地 SenseVoice 转写，不经过本插件。
- 密钥只保存在当前 profile 的配置里，插件不会发送到自建服务器。请使用单独的、可随时撤销的 API key。
- 本包不包含任何用户会话、本地路径或测试截图。

## 实现要点

- **形象**：`assets/greenscreen/noesia_greenscreen.png` 作为 Vidu 输入图；
  `assets/idle_video.mp4`（H.264，兼容 Chromium）作为待机循环，Canvas2D 去绿幕后透明悬浮。
- **音频**：DeepSeek TTS 返回 24 kHz / 16-bit / 单声道 PCM。数字人模式按 **20 ms** 帧推给 Vidu，页面直接播放 Vidu RTC 流里的音频，因此口型与声音同源；语音模式把 PCM 按回复分段流式推给页面，由 Web Audio 队列直接播放，不建立 Vidu 会话。
- **朗读内容**：DeepSeek TTS 前先清洗 Markdown，跳过代码块、表格、图片与裸链接；表格-only 回复改读“表格内容在屏幕上，请查看聊天区。”，空段直接跳过。
- **画面**：Vidu 组件版通过托管 ARTC 频道推流；页面加载阿里云 ARTC Web SDK
  （`g.alicdn.com`），订阅远端视频后用 Canvas2D 去绿幕；去绿幕失败时回退原始 RTC 视频。
- **会话**：默认不接通；用户点“接通”并选择模式后才开始。宿主监听 `session/event` 的
  `assistant/message`，只在已接通会话里朗读；用户发新消息时停止当前语音，数字人模式还会向 Vidu 发 `type=7` 打断。
  插件停用/页面关闭会挂断，避免继续计费。
- **网络接口**：SSE `/noesia/events?session=...` 推状态和语音片段；
  `POST /noesia/control` 控制；`/noesia/media/...` 提供待机视频和形象图；
  `/noesia/events` 里的 `pcm` 事件提供流式语音。全部经 `ctx.connection.admit` 鉴权。

## 构建

```bash
npm install
npx tsdown          # lib/index.js（host, esm）+ lib/client.js（浏览器 bundle）
npx tsc --noEmit    # 类型检查
```

`lib/client.js` 必须保持 `window.__ModuleLoader__.load({ id, factory })` 外壳，由 `tsdown.config.ts` 注入。

## 发布

当前走 **GitHub Release + dshmarket 收录**，不依赖 npm：

1. GitHub 仓库：`raydoomed/dsh-noesia`，包含已构建的 `lib/`、`assets/`、`cordis.patch.yml` 和清单。
2. 打 tag `v0.1.5`，把 `npm pack` 生成的 `dsh-noesia-0.1.5.tgz` 作为 Release 附件；上面的安装命令用的就是这个 URL。
3. 在 dshmarket 点 **申请收录插件**，提交 GitHub 仓库/Release 来源；市场通过后用户可搜索安装。

可选：如果以后注册了 npm 账号，也可以 `npm publish` 发布无 scope 的 `dsh-noesia`，但市场会自动优先使用已验证的 npm 包，不是必须。

当前本地 profile 已改为 `dsh-noesia` 开发链接；普通用户安装的是 GitHub Release 里的 `dsh-noesia` 包。

## 许可

- **代码**：MIT，见 [LICENSE](LICENSE)。
- **形象资源**：`assets/` 和 `icon.png` 只授权随本插件使用，不授权单独提取、二次分发或作为其他产品的角色素材，见 [NOTICE.md](NOTICE.md)。
- 绿色背景形象图保留 TC260 AIGC 标识；它不包含任何终端用户信息。

如果你的本意是让其他项目也能复用这个角色形象，需要在发布前把 `NOTICE.md` 改成明确的素材许可；否则请保持默认的“仅随插件使用”。

## 已知限制

- 真实 Vidu 会话、ARTC 入会、DeepSeek TTS 出声取决于账号、配额和网络；本包按官方协议实现。
- ARTC Web SDK 从阿里云 CDN 加载；离线或 CDN 被拦截时只剩待机动画和声音。
- Vidu 中国区默认 `https://api.vidu.cn`；其他区域在插件页高级里改为 `https://api.vidu.com`（key 也必须是该区域的）。
- Vidu 输出背景如果不是绿色，去绿幕不会移除它；画面会作为圆角卡片显示。
- 密钥由当前 profile 的配置层保存；插件本身不建账号、不代存密钥。
