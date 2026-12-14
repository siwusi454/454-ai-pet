# 肆伍肆的 AI 桌宠 · 弹幕助手

一个挂在直播间里的 AI 桌宠：**读弹幕、听主播说话、看直播画面，然后像观众一样回一句**，同时还带着一个能拖到桌面上的桌宠。

> 独立版，不再依赖 Coopanion。绿色包，解压即用。

---

## 它能做什么

| 能力 | 说明 |
|---|---|
| 📥 读弹幕 | 接入 B 站直播间，实时收弹幕、@ 消息 |
| 🎙️ 听主播说话 | 内置 SenseVoice 语音识别，本地转文字，不用联网 |
| 👀 看画面 | 定时抓直播画面 OCR（可选接视觉模型），让回复能接上直播内容 |
| 💬 回弹幕 | 被 @ 或叫到名字时秒回；平时按节奏挑着回 |
| 👋 向老板问好 | 配置一批昵称，他们发言时自动 @ 问好（每人每天一次） |
| 🗣️ 记住观众 | 按观众记录发过的弹幕，回复时能翻旧账 |
| 🐟 桌宠 | Coopanion 原版形象，能拖、能换配色、能说话，还能进 OBS |
| 🤖 QQ 机器人 | 接入 QQ 官方机器人，群里 @ 它就回，支持图片/语音/表情包 |
| 🎨 换模型 | 一套配置切 DeepSeek / 通义 / 智谱 / Kimi / Claude / Gemini / Ollama… |

---

## 快速开始

1. 到 [Releases](../../releases) 下载完整包（如 `454-ai-pet-v0.1.0.zip`），解压到任意目录
2. 双击 **`启动.bat`**（面板窗口和桌宠会自己出来）
3. 面板「配置」里填自己的信息：
   - **B 站登录** → 点「扫码登录」，用 B 站 App 扫
   - **直播间** → 填房间号，点「切换」
   - **模型 API** → 下拉选一个服务商，填 API Key，点「拉取列表」验证
4. 点「保存配置」
5. **开播**后会自动开始听主播说话、看画面；想真的发弹幕，把配置里的 `dryRun` 改成 `false`

> 出厂默认 `dryRun: true`：只生成回复、不真的发到直播间，方便先看效果。

详细步骤看压缩包里的 **`使用说明.md`** 和 **`QQ机器人配置说明.md`**。

---

## 更新

程序自带更新：面板 → 配置 → **版本更新** → 填更新源地址 → 检查更新 → 下载并更新。

更新只替换程序代码（约 1 MB），**不会动**你的 `config.json`、`data\`、`workspace\`。

默认开启了**国内加速**：GitHub 连不上时会自动走 `gh-proxy.com`、`ghfast.top`、`ghproxy.net` 等镜像。

---

## 支持的模型服务

OpenAI 兼容的都能用，地址填域名即可（`/v1` 和 `/chat/completions` 会自动补）：

```
DeepSeek 官方    https://api.deepseek.com                deepseek-flash / deepseek-v4-pro
通义千问         https://dashscope.aliyuncs.com/compatible-mode/v1
智谱 GLM         https://open.bigmodel.cn/api/paas/v4
月之暗面 Kimi    https://api.moonshot.cn/v1
硅基流动         https://api.siliconflow.cn/v1
OpenRouter       https://openrouter.ai/api/v1
Claude 官方      https://api.anthropic.com
Gemini 官方      https://generativelanguage.googleapis.com
Ollama 本地      http://127.0.0.1:11434
Azure OpenAI     https://xxx.openai.azure.com
```

也可以自己填任意 OpenAI 兼容的接口。

---

## 目录结构

```
弹幕助手\
├─ 启动.bat            双击启动
├─ 使用说明.md          完整说明
├─ QQ机器人配置说明.md    QQ 机器人怎么申请
├─ config.json         配置
├─ src\                程序源码（TypeScript）
├─ app\                桌面外壳（Electron 主进程）
├─ pet\                桌宠资源（Coopanion 原版形象）
├─ electron\           窗口运行时
├─ runtime\            Node / ffmpeg / sherpa-onnx
└─ data\
   ├─ models\sensevoice\   语音模型
   └─ bili-cookie.json     登录态（扫码后自动写入）
```

---

## 从源码运行

```
runtime\node.exe --experimental-strip-types src\app.ts
```

或者双击 `启动-开发.bat`（监听源码改动，保存后自动重启）。

打包：

```
双击 打包.bat
```

生成 `dist\弹幕助手.zip`、`dist\code-<版本>.zip`、`dist\update.json`。

---

## 许可证

**AGPL-3.0-or-later**，详见 [LICENSE](LICENSE) 和 [NOTICE.md](NOTICE.md)。

本项目包含 [Coopanion](https://github.com/coopanion) 的桌宠代码（同样 AGPL-3.0），因此整体以 AGPL 发布；源码即本仓库，未压缩未混淆。

字体与图标：无第三方字体，图标为文本符号。
第三方组件：Electron (MIT)、ws (MIT)、silk-wasm、sherpa-onnx / SenseVoice (Apache-2.0)。

---

## 免责声明

本程序与哔哩哔哩、腾讯 QQ、Coopanion 官方均无关联。
使用本程序产生的任何后果由使用者自行承担；请遵守相关平台的服务条款。
