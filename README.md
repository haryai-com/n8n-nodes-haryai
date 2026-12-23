# n8n-nodes-haryai: Seedance 2.5, Seedream, Nano Banana, Seed Audio and DeepSeek in n8n

[中文](README.zh-CN.md)

An n8n community node for ByteDance's Seedance 2.5 video, Seedream 5.5 and Nano Banana images, and Seed Audio 1.5 (speech, sound and music, dubbing, track splitting), through [HaryAI](https://haryai.com/en/seedance-2-5-comfyui?utm_source=github&utm_medium=readme&utm_campaign=n8n-nodes-haryai). DeepSeek runs in n8n's own AI Agent through HaryAI (see below). Seedance 2.5 costs 12% less than BytePlus's official price, Seedream 20% less, Nano Banana 50% less, Seed Audio 8% less and DeepSeek 55% less. No BytePlus, Google or DeepSeek account needed.

One node, **HaryAI**, with three resources.

**Video** (Seedance):

- **Generate Video**: submit a task, wait for it and return the video as binary data plus its URL
- **Submit Task** and **Get Task**: for long jobs, submit now and read the result later
- **Draft**: a cheap 480p draft first (Seedance 2.5 and its Unlock); **Turn Draft Into Final** renders the one you like at 1080p
- **Return Last Frame**: the clip's last frame as a URL and as binary property `lastFrame`, to start the next clip from it
- text to video, first and last frame, reference images (up to 30; Flash 10), reference videos and audio by URL, generated sound and spoken lines with lip sync
- usable as a tool by the n8n AI Agent

**Image** (Seedream, Nano Banana):

- Seedream 5.5, Nano Banana 2.1 and Nano Banana 2: text to image, or follow or edit up to 14 reference images (Seedream 10; URLs or data URIs)
- returns the images as binary data (`data`, `data_1`, …)
- usable as a tool by the n8n AI Agent

**Audio** (Seed Audio):

- **Generate Audio**: speech, sound effects and music in one track from a prompt, with your own voices (wav or mp3), preset voices, or the sound for one image or a video (the video comes back with it)
- **Dub Video**: a Chinese or English video dubbed into one of 30 languages, the background kept, with subtitles in both languages
- **Separate Audio**: splits audio into up to 6 tracks (voices, sound effects, music, or kinds together)
- files go in as the name of a binary property of the input item, or an https URL; the audio comes back as binary data (`data`, `data_1`, …), a video as `video`, subtitles as SRT text
- a request answers when it's done: ten seconds to a few minutes, a dubbing about as long as the video

## Install

In n8n: **Settings > Community Nodes > Install**, enter `n8n-nodes-haryai`. For self-hosted n8n from the command line:

```sh
cd ~/.n8n/nodes && npm install n8n-nodes-haryai
```

## Credentials

Create a **HaryAI API** credential with your key from the [HaryAI account page](https://haryai.com/en/dashboard?utm_source=github&utm_medium=readme&utm_campaign=n8n-nodes-haryai). Leave Base URL as it is. The credential test lists your tasks, which is free. The node's model lists show the models your key may use.

## DeepSeek in the AI Agent

No extra node: n8n's own **OpenAI Chat Model** works with HaryAI.

1. Create an **OpenAI** credential: API Key is your HaryAI key, **Base URL** is `https://api.haryai.com/v1`. Its test reads the model list, which is free.
2. Under an **AI Agent**, add **OpenAI Chat Model** with that credential. In **Model**, choose DeepSeek V4.1 Flash (`deepseek-flash`), DeepSeek V4 Pro (`deepseek-v4-pro`), MiniMax M4 (`MiniMax-M4`), Kimi K3.1 Pro (`kimi-k3.1-pro`), Claude Opus 5.6 (`claude-opus-5-6`), Claude Opus 5.5 (`claude-opus-5-5`), Claude Fable 5.2 (`claude-fable-5-2`), Claude Sonnet 5.6 (`claude-sonnet-5-6`), Claude Sonnet 5.5 (`claude-sonnet-5-5`), Claude Haiku 5.5 (`claude-haiku-5-5`), GPT-6.2 Sol (`gpt-6.2-sol`), GPT-6.3 Astra (`gpt-6.3-astra`), GPT-6.2 Astra (`gpt-6.2-astra`), GPT-6.1 Terra (`gpt-6.1-terra`) or GPT-6 Luna (`gpt-6-luna`). The list shows every HaryAI model; only these chat models answer there.
3. Under **Options**, set **Maximum Number of Tokens** to 4096 or more. DeepSeek thinks before it answers, and a small limit can leave the answer empty.

Example: [an AI Agent writes the prompt, HaryAI makes the video](https://github.com/haryai-com/n8n-nodes-haryai/blob/master/examples/deepseek-writes-the-prompt.json) (Seedance 2.5 Flash, 480p). Import it, then pick your two credentials.

## Example

Manual Trigger, then HaryAI with Resource Video and Generate Video:

- Prompt: `A paper boat sailing down a rain gutter, close up, morning light`
- Model: Seedance 2.5 Flash, 480p, 16:9, 5 seconds

The output item has the task (status, `content.video_url`, `usage`) and the mp4 in binary property `data`, ready for Write Binary File, Google Drive, S3 or a social upload node.

For image to video, add an image with role First Frame and an image URL (or a data URI from an earlier node).

## Cost

From your HaryAI balance. Video per second: Seedance 2.5 at 720p $0.203, Seedance 2.5 Flash at 480p $0.059. Images: Seedream 5.5 1K $0.016, Nano Banana 2.1 1K $0.0168. Audio per minute of output: speech and sound $0.139, the sound for a video $0.832, dubbing $0.554, each split track $0.048. A failed or moderated request is not charged. All prices: [pricing](https://haryai.com/en/pricing?utm_source=github&utm_medium=readme&utm_campaign=n8n-nodes-haryai).

## Related

- [seedance-2.5-api](https://github.com/haryai-com/seedance-2.5-api): the API, curl examples, Q&A
- [comfyui-haryai](https://github.com/haryai-com/comfyui-haryai): video, images and DeepSeek in ComfyUI
- [seedance-skill](https://github.com/haryai-com/seedance-skill): Seedance 2.5 as a Claude Code and Codex skill
- [nano-banana-api](https://github.com/haryai-com/nano-banana-api): Nano Banana 2.1 and 2 through the OpenAI images API or Gemini's own format
- [seed-audio-skill](https://github.com/haryai-com/seed-audio-skill): Seed Audio in Claude Code and Codex
- API reference: [docs/video.md](https://haryai.com/docs/video.md), [docs/image.md](https://haryai.com/docs/image.md), [docs/audio.md](https://haryai.com/docs/audio.md)

MIT. Prices as of 2026-12-23.
