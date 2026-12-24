# n8n-nodes-haryai：在 n8n 里用 Seedance 2.5、Seedream、Nano Banana、Seed Audio 和 DeepSeek

[English](README.md)

n8n 社区节点，通过 [HaryAI](https://haryai.com/zh/seedance-2-5-comfyui?utm_source=github&utm_medium=readme&utm_campaign=n8n-nodes-haryai) 调用字节的视频模型 Seedance 2.5、图片模型 Seedream 5.5 和 Nano Banana，以及音频模型 Seed Audio 1.5（配音、音效和音乐、视频翻译配音、音轨分离）。n8n 自带的 AI Agent 也能通过 HaryAI 调用 DeepSeek（见下文）。Seedance 2.5 是 BytePlus 官方价的 88 折，Seedream 是 8 折，Nano Banana 是 5 折，Seed Audio 是 92 折，DeepSeek 是 45 折。不用开 BytePlus、Google 或 DeepSeek 账号。

只有一个节点 **HaryAI**，分三个资源（Resource）。

**Video**（Seedance）：

- **Generate Video**：提交任务，等它完成，把视频作为二进制数据连同地址一起输出
- **Submit Task** 和 **Get Task**：时间长的任务可以先提交，之后再取结果
- **Draft**：先出一条便宜的 480p 样片（Seedance 2.5 及其 Unlock 版），满意后用 **Turn Draft Into Final** 出 1080p 成片
- **Return Last Frame**：同时返回视频的最后一帧，既有链接，也有二进制属性 `lastFrame`，可以用作下一段的首帧
- 支持文生视频、首帧和尾帧、参考图（最多 30 张，Flash 10 张）、用链接给参考视频和参考音频、生成声音以及台词配音对口型
- n8n 的 AI Agent 可以把它当工具调用

**Image**（Seedream、Nano Banana）：

- Seedream 5.5、Nano Banana 2.1 和 Nano Banana 2：文生图，也可以照着最多 14 张参考图（Seedream 最多 10 张）画或者改图（填链接或 data URI）
- 图片作为二进制数据输出（`data`、`data_1`……）
- n8n 的 AI Agent 可以把它当工具调用

**Audio**（Seed Audio）：

- **Generate Audio**：按提示词把台词、音效和音乐生成在一条音轨里，可以用你自己的声音（wav 或 mp3）或预置音色，也可以给一张图或一段视频配声音（视频会连同新声音一起返回）
- **Dub Video**：把中文或英文视频翻译配音成 30 种语言之一，保留背景声，同时给出两种语言的字幕
- **Separate Audio**：把一段音频拆成最多 6 条音轨（人声、音效、音乐，或几类合在一起）
- 文件填写输入数据里的二进制属性名，或者一个 https 链接；音频作为二进制数据输出（`data`、`data_1`……），视频在 `video` 里，字幕是 SRT 文本
- 请求做完才返回：十几秒到几分钟，翻译配音的耗时和视频长度差不多

## 安装

在 n8n 里打开 **Settings > Community Nodes > Install**，填写 `n8n-nodes-haryai`。自部署的 n8n 也可以用命令行安装：

```sh
cd ~/.n8n/nodes && npm install n8n-nodes-haryai
```

## 凭证

新建一个 **HaryAI API** 凭证，填写 [HaryAI 账户页](https://haryai.com/zh/dashboard?utm_source=github&utm_medium=readme&utm_campaign=n8n-nodes-haryai) 里的 key。Base URL 保持不变。测试凭证时调用的是查询任务列表，不扣费。节点里的模型列表列出的是这个 key 能用的模型。

## 在 AI Agent 里用 DeepSeek

不用另装节点，n8n 自带的 **OpenAI Chat Model** 就能接 HaryAI。

1. 新建一个 **OpenAI** 凭证：API Key 填写你的 HaryAI key，**Base URL** 填写 `https://api.haryai.com/v1`。测试凭证时读取的是模型列表，不扣费。
2. 在 **AI Agent** 下面添加 **OpenAI Chat Model**，选这个凭证。**Model** 选 DeepSeek V4.1 Flash (`deepseek-flash`)、DeepSeek V4 Pro (`deepseek-v4-pro`)、MiniMax M4 (`MiniMax-M4`)、Kimi K3.1 Pro (`kimi-k3.1-pro`)、Claude Opus 5.6 (`claude-opus-5-6`)、Claude Opus 5.5 (`claude-opus-5-5`)、Claude Fable 5.2 (`claude-fable-5-2`)、Claude Sonnet 5.6 (`claude-sonnet-5-6`)、Claude Sonnet 5.5 (`claude-sonnet-5-5`)、Claude Haiku 5.5 (`claude-haiku-5-5`)、GPT-6.2 Sol (`gpt-6.2-sol`)、GPT-6.3 Astra (`gpt-6.3-astra`)、GPT-6.2 Astra (`gpt-6.2-astra`)、GPT-6.1 Terra (`gpt-6.1-terra`) 或 GPT-6 Luna (`gpt-6-luna`)。列表里会出现 HaryAI 的全部模型，能对话的只有这几个。
3. 在 **Options** 里把 **Maximum Number of Tokens** 设为 4096 或更大。DeepSeek 会先思考再回答，上限太小可能拿不到回答。

示例：[AI Agent 写提示词，HaryAI 出视频](https://github.com/haryai-com/n8n-nodes-haryai/blob/master/examples/deepseek-writes-the-prompt.json)（Seedance 2.5 Flash，480p）。导入后选好你的两个凭证即可。

## 示例

Manual Trigger 接 HaryAI，Resource 选 Video，再选 Generate Video：

- Prompt：`雨后的排水沟里，一只纸船顺水漂下，特写，清晨的光`
- Model：Seedance 2.5 Flash，480p，16:9，5 秒

输出里有任务信息（status、`content.video_url`、`usage`），mp4 在二进制属性 `data` 里，可以直接接 Write Binary File、Google Drive、S3 或社交平台上传节点。

图生视频：添加一张图片，role 选 First Frame，填写图片地址（或者上一个节点给出的 data URI）。

## 费用

从 HaryAI 余额扣费。视频按秒：Seedance 2.5 720p 每秒 $0.203，Seedance 2.5 Flash 480p 每秒 $0.059。图片：Seedream 5.5 1K 每张 $0.016，Nano Banana 2.1 1K 每张 $0.0168。音频按生成的分钟数：生成语音和音效每分钟 $0.139，给视频配声音 $0.832，翻译配音 $0.554，音轨分离每条音轨 $0.048。失败或审核没过的请求不扣费。全部价格见 [价格页](https://haryai.com/zh/pricing?utm_source=github&utm_medium=readme&utm_campaign=n8n-nodes-haryai)。

## 相关

- [seedance-2.5-api](https://github.com/haryai-com/seedance-2.5-api)：接口本身、curl 示例和常见问题
- [comfyui-haryai](https://github.com/haryai-com/comfyui-haryai)：在 ComfyUI 里用视频、图片和 DeepSeek
- [seedance-skill](https://github.com/haryai-com/seedance-skill)：Claude Code 和 Codex 用的 Seedance 2.5 skill
- [nano-banana-api](https://github.com/haryai-com/nano-banana-api)：用 OpenAI 图片接口或 Gemini 原生格式调 Nano Banana 2.1 和 2
- [seed-audio-skill](https://github.com/haryai-com/seed-audio-skill)：Claude Code 和 Codex 用的 Seed Audio skill
- 接口文档：[docs/video.md](https://haryai.com/docs/video.md)、[docs/image.md](https://haryai.com/docs/image.md)、[docs/audio.md](https://haryai.com/docs/audio.md)

MIT 许可。价格截至 2026-12-24。
