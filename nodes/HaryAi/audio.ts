import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodePropertyOptions,
	INodeProperties,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeOperationError, sleep } from 'n8n-workflow';

import { AUDIO_MODELS } from '../shared/models';
import { audioOptions, findAudioModel } from '../shared/live';

// Seed Audio: ModelArk's synchronous POST /api/v3/contents/generations. One
// request does one task, set by the roles of its content items, and answers
// when it's done (ten seconds to a few minutes; a dubbing takes about as long
// as the video). Billed per second of generated audio by task; a failed or
// moderated request isn't. https://haryai.com/docs/audio.md

const TIMEOUT_MS = 30 * 60 * 1000;
const LANGUAGES = AUDIO_MODELS[0]?.dubbing ?? [];
const languageName = (code: string): string => {
	try {
		return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code;
	} catch {
		return code;
	}
};
// Inline files: a voice up to 15 MB, a clip to split or a video as the
// request allows (60 MB upstream; the gateway hosts a video itself).
const MB = 1024 * 1024;
const LIMIT = { voice: 15 * MB, separate: 40 * MB, video: 90 * MB, image: 10 * MB };

type Kind = 'audio' | 'image' | 'video';

/** The mime type of a file's bytes, for the kinds Seed Audio takes. */
function sniff(data: Buffer, kind: Kind): string | undefined {
	const ascii = (a: number, b: number) => data.subarray(a, b).toString('latin1');
	if (kind === 'audio') {
		if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'audio/wav';
		if (ascii(0, 3) === 'ID3' || (data[0] === 0xff && (data[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
		return undefined;
	}
	if (kind === 'video') {
		if (ascii(4, 8) !== 'ftyp') return undefined;
		return ascii(8, 12) === 'qt  ' ? 'video/quicktime' : 'video/mp4';
	}
	if (data[0] === 0x89 && data[1] === 0x50) return 'image/png';
	if (data[0] === 0xff && data[1] === 0xd8) return 'image/jpeg';
	if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
	if (ascii(0, 3) === 'GIF') return 'image/gif';
	if (ascii(0, 2) === 'BM') return 'image/bmp';
	return undefined;
}

const TAKES: Record<Kind, string> = { audio: 'wav or mp3', image: 'png, jpeg, webp, gif or bmp', video: 'mp4 or mov' };

/** A file input as the URL Seed Audio takes: an https URL or a data URI as
 *  given, else the name of a binary property of the input item, sent inline. */
async function mediaUrl(this: IExecuteFunctions, i: number, value: string, kind: Kind, what: string, limit: number): Promise<string> {
	const v = (value ?? '').trim();
	if (!v) throw new NodeOperationError(this.getNode(), `${what} is empty: give a binary property name or an https URL`, { itemIndex: i });
	if (/^data:/i.test(v) || /^https:\/\//i.test(v)) return v;
	if (/^http:\/\//i.test(v)) throw new NodeOperationError(this.getNode(), `${what}: the URL needs https`, { itemIndex: i });
	const binary = this.helpers.assertBinaryData(i, v);
	const data = await this.helpers.getBinaryDataBuffer(i, v);
	const mime = sniff(data, kind);
	if (!mime) {
		throw new NodeOperationError(this.getNode(), `${what}: Seed Audio takes ${TAKES[kind]}; "${binary.fileName ?? v}" is ${binary.mimeType}`, { itemIndex: i });
	}
	if (data.length > limit) {
		throw new NodeOperationError(this.getNode(), `${what} is ${Math.ceil(data.length / MB)} MB; send it as an https URL, or keep it under ${limit / MB} MB`, { itemIndex: i });
	}
	return `data:${mime};base64,${data.toString('base64')}`;
}

const modelField: INodeProperties = {
	displayName: 'Model Name or ID',
	name: 'audioModel',
	type: 'options',
	typeOptions: { loadOptionsMethod: 'getAudioModels' },
	default: 'doubao-seed-audio-1-5-261128', // the builder checks it is in AUDIO_MODELS
	description:
		'Unlock: the same model with fewer content limits; it fetches your files and stores its output outside mainland China. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
};

const FILE_HINT = 'The name of a binary property of the input item (for example data), or an https URL';

export const audioProperties: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		options: [
			{
				name: 'Dub Video',
				value: 'dub',
				action: 'Dub a video into another language',
				description: 'Dub a Chinese or English video into another language, the background kept, with subtitles in both languages',
			},
			{
				name: 'Generate Audio',
				value: 'generate',
				action: 'Generate audio',
				description: 'Speech, sound effects and music in one track from a prompt, with your own or preset voices, or the sound for an image or a video',
			},
			{
				name: 'Separate Audio',
				value: 'separate',
				action: 'Separate audio into tracks',
				description: 'Split audio into voices, sound effects and music',
			},
		],
		default: 'generate',
	},
	{
		displayName: 'Prompt',
		name: 'audioPrompt',
		type: 'string',
		typeOptions: { rows: 4 },
		required: true,
		default: '',
		description:
			'Every spoken line in quotes, with who says it (gender, age, voice), the emotion and pace, and any music or sound effects. Timing like [1.4s:7.4s] "line" places each line; the prompt sets the length, up to 6 minutes. Refer to voices as @Audio 1, @Audio 2.',
		displayOptions: { show: { operation: ['generate'] } },
	},
	{
		displayName: 'Tracks',
		name: 'separatePrompt',
		type: 'string',
		typeOptions: { rows: 2 },
		required: true,
		default: 'Separate into two tracks: all voices, and the music and sound effects together.',
		description: 'Which tracks you want, up to 6: voices, sound effects, background music, or kinds put together in one track',
		displayOptions: { show: { operation: ['separate'] } },
	},
	modelField,
	{
		displayName: 'Voices',
		name: 'voices',
		type: 'fixedCollection',
		typeOptions: { multipleValues: true },
		placeholder: 'Add Voice',
		default: {},
		description: 'Voices to speak with, up to 6: your clips (wav or mp3, 2 to 30 s each, 180 s together) or preset voices. They are @Audio 1, @Audio 2 … in this order.',
		displayOptions: { show: { operation: ['generate'] } },
		options: [
			{
				name: 'voice',
				displayName: 'Voice',
				values: [
					{
						displayName: 'Source',
						name: 'source',
						type: 'options',
						options: [
							{ name: 'Binary Property', value: 'binary' },
							{ name: 'Preset Voice', value: 'preset' },
							{ name: 'URL', value: 'url' },
						],
						default: 'binary',
					},
					{
						displayName: 'Value',
						name: 'value',
						type: 'string',
						default: '',
						description:
							'A binary property name, an https URL, or a preset voice ID such as zh_female_vv_uranus_bigtts (lists: https://docs.byteplus.com/en/docs/byteplusvoice/tts-voice-list)',
					},
				],
			},
		],
	},
	{
		displayName: 'Image',
		name: 'audioImage',
		type: 'string',
		default: '',
		description: `One image to make the sound for, alone (no voices or video). ${FILE_HINT}.`,
		displayOptions: { show: { operation: ['generate'] } },
	},
	{
		displayName: 'Video',
		name: 'audioVideo',
		type: 'string',
		default: '',
		description: `A video to make the sound for (mp4 or mov, 4 to 360 s, 360p to 1080p): the audio is as long as the video. Voices may come with it. ${FILE_HINT}.`,
		displayOptions: { show: { operation: ['generate'] } },
	},
	{
		displayName: 'Video',
		name: 'dubVideo',
		type: 'string',
		required: true,
		default: 'data',
		description: `A video with Chinese or English speech (mp4 or mov, 4 to 360 s, 360p to 1080p). ${FILE_HINT}.`,
		displayOptions: { show: { operation: ['dub'] } },
	},
	{
		displayName: 'Language',
		name: 'language',
		type: 'options',
		options: LANGUAGES.map((code) => ({ name: `${languageName(code)} (${code})`, value: code })).sort((a, b) => a.name.localeCompare(b.name)),
		default: 'en',
		description: 'The language to dub into',
		displayOptions: { show: { operation: ['dub'] } },
	},
	{
		displayName: 'Dialogue Enhancement',
		name: 'enhancement',
		type: 'options',
		options: [
			{ name: 'High', value: 'high' },
			{ name: 'Low', value: 'low' },
			{ name: 'Medium', value: 'medium' },
			{ name: 'Off', value: 'off' },
		],
		default: 'off',
		description: 'How much to lower the background under the speech. No extra charge.',
		displayOptions: { show: { operation: ['dub'] } },
	},
	{
		displayName: 'Glossary',
		name: 'glossary',
		type: 'string',
		typeOptions: { rows: 3 },
		default: '',
		description: 'One term per line, up to 20: "source = target" forces a translation (HaryAI = ハリーAI); a word alone is a name to hear right',
		displayOptions: { show: { operation: ['dub'] } },
	},
	{
		displayName: 'Audio',
		name: 'separateAudio',
		type: 'string',
		required: true,
		default: 'data',
		description: `The audio to split (wav or mp3, 2 to 360 s). ${FILE_HINT}.`,
		displayOptions: { show: { operation: ['separate'] } },
	},
	{
		displayName: 'Output Format',
		name: 'outputFormat',
		type: 'options',
		options: [
			{ name: 'MP3', value: 'mp3' },
			{ name: 'WAV', value: 'wav' },
		],
		default: 'mp3',
	},
	{
		displayName: 'Return Video',
		name: 'returnVideo',
		type: 'boolean',
		default: true,
		description: 'Whether to also return the video with the new audio (binary property "video"), when a video went in',
		displayOptions: { show: { operation: ['generate', 'dub'] } },
	},
];

export const audioLoadOptions = {
	async getAudioModels(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
		return audioOptions.call(this);
	},
};

/** Send one request and wait for its answer. The gateway may send spaces
 *  before the JSON, and an error after a 200. */
async function post(this: IExecuteFunctions, i: number, origin: string, body: IDataObject): Promise<IDataObject> {
	let reply: { statusCode: number; body: unknown };
	try {
		reply = (await this.helpers.httpRequestWithAuthentication.call(this, 'haryAiApi', {
			method: 'POST',
			url: `${origin}/api/v3/contents/generations`,
			json: true,
			body,
			timeout: TIMEOUT_MS,
			returnFullResponse: true,
			ignoreHttpStatusErrors: true,
		})) as { statusCode: number; body: unknown };
	} catch (error) {
		const e = error as { code?: string; cause?: { code?: string }; message?: string };
		const code = e.code ?? e.cause?.code;
		if (code === 'ENOTFOUND' || code === 'ECONNREFUSED' || code === 'EAI_AGAIN') {
			throw new NodeOperationError(this.getNode(), `Couldn't reach HaryAI (${code}); nothing was sent. Run again.`, { itemIndex: i });
		}
		throw new NodeOperationError(
			this.getNode(),
			`The connection dropped while HaryAI was working (${e.message ?? code}). The request may have been charged: check usage on https://haryai.com/en/dashboard before running again.`,
			{ itemIndex: i },
		);
	}
	const out = (typeof reply.body === 'string' ? JSON.parse(reply.body.trim() || '{}') : reply.body ?? {}) as IDataObject;
	const err = out.error as IDataObject | string | undefined;
	const audios = ((out.content as IDataObject | undefined)?.audios ?? []) as IDataObject[];
	if (reply.statusCode !== 200 || err || !audios.length) {
		const message = (typeof err === 'object' ? (err?.message as string) : err) || JSON.stringify(out);
		const why = reply.statusCode === 402 ? 'Balance too low. Top up on https://haryai.com/en/dashboard' : message.replace(/\.$/, '');
		throw new NodeOperationError(this.getNode(), `Audio request failed (${reply.statusCode}): ${why}. A failed request isn't charged.`, { itemIndex: i });
	}
	return out;
}

/** Links last 24 hours: every output is downloaded at once. */
async function download(this: IExecuteFunctions, url: string): Promise<Buffer> {
	for (let attempt = 1; ; attempt++) {
		try {
			return Buffer.from((await this.helpers.httpRequest({ method: 'GET', url, encoding: 'arraybuffer', timeout: 5 * 60 * 1000 })) as ArrayBuffer);
		} catch (error) {
			if (attempt >= 4) throw new NodeApiError(this.getNode(), error as JsonObject, { message: `Couldn't download ${url.split('?')[0]}` });
			await sleep(3000);
		}
	}
}

async function srt(this: IExecuteFunctions, items: unknown): Promise<string> {
	const item = ((items ?? []) as IDataObject[]).find((s) => s.format === 'srt' && s.url);
	return item ? (await download.call(this, item.url as string)).toString('utf8') : '';
}

function glossaryTerms(this: IExecuteFunctions, i: number, text: string): IDataObject[] {
	const terms: IDataObject[] = [];
	for (const line of text.split('\n')) {
		if (!line.trim()) continue;
		const [source, ...rest] = line.split('=');
		const s = source.trim();
		const t = rest.join('=').trim();
		if (!s || s.length > 50 || t.length > 50) {
			throw new NodeOperationError(this.getNode(), `Glossary line "${line.trim()}": a term and its translation, each up to 50 characters`, { itemIndex: i });
		}
		terms.push({ source: s, ...(t ? { target: t } : {}) });
	}
	if (terms.length > 20) throw new NodeOperationError(this.getNode(), 'At most 20 glossary lines', { itemIndex: i });
	return terms;
}

export async function executeAudio(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
	const items = this.getInputData();
	const out: INodeExecutionData[] = [];
	const cache: { cards?: IDataObject[] } = {};

	for (let i = 0; i < items.length; i++) {
		try {
			const credentials = await this.getCredentials('haryAiApi');
			const origin = new URL((credentials.baseUrl as string) || 'https://api.haryai.com').origin;
			const operation = this.getNodeParameter('operation', i) as string;
			const value = this.getNodeParameter('audioModel', i) as string;
			const model = await findAudioModel.call(this, value, cache);
			if (!model) throw new NodeOperationError(this.getNode(), `Unknown model ${value}`, { itemIndex: i });
			const format = this.getNodeParameter('outputFormat', i, 'mp3') as string;
			const returnVideo = operation !== 'separate' && (this.getNodeParameter('returnVideo', i, true) as boolean);

			let body: IDataObject;
			let withVideo = false;
			if (operation === 'generate') {
				const prompt = (this.getNodeParameter('audioPrompt', i) as string).trim();
				if (!prompt) throw new NodeOperationError(this.getNode(), 'The prompt is empty: write the lines to speak and the sound you want', { itemIndex: i });
				const voices = (((this.getNodeParameter('voices', i, {}) as IDataObject).voice ?? []) as IDataObject[]).filter((v) => (v.value as string)?.trim());
				const image = (this.getNodeParameter('audioImage', i, '') as string).trim();
				const video = (this.getNodeParameter('audioVideo', i, '') as string).trim();
				if (voices.length > model.references.audio) {
					throw new NodeOperationError(this.getNode(), `At most ${model.references.audio} voices`, { itemIndex: i });
				}
				if (image && (voices.length || video)) {
					throw new NodeOperationError(this.getNode(), 'An image goes alone: remove the voices and the video, or the image', { itemIndex: i });
				}
				const content: IDataObject[] = [{ type: 'text', text: prompt }];
				for (const [k, v] of voices.entries()) {
					const val = (v.value as string).trim();
					const url =
						v.source === 'preset'
							? val.startsWith('speaker://') ? val : `speaker://${val}`
							: await mediaUrl.call(this, i, val, 'audio', `Voice ${k + 1}`, LIMIT.voice);
					content.push({ type: 'audio_url', audio_url: { url }, role: 'reference_audio' });
				}
				if (image) content.push({ type: 'image_url', image_url: { url: await mediaUrl.call(this, i, image, 'image', 'Image', LIMIT.image) }, role: 'reference_image' });
				if (video) {
					content.push({ type: 'video_url', video_url: { url: await mediaUrl.call(this, i, video, 'video', 'Video', LIMIT.video) }, role: 'reference_video' });
					withVideo = true;
				}
				body = { model: model.id, content, output_format: format, include: ['subtitles.srt', ...(withVideo && returnVideo ? ['video_url'] : [])] };
			} else if (operation === 'dub') {
				const language = this.getNodeParameter('language', i) as string;
				if (model.dubbing.length && !model.dubbing.includes(language)) {
					throw new NodeOperationError(this.getNode(), `${model.name} dubs into ${model.dubbing.join(', ')}`, { itemIndex: i });
				}
				const terms = glossaryTerms.call(this, i, this.getNodeParameter('glossary', i, '') as string);
				const url = await mediaUrl.call(this, i, this.getNodeParameter('dubVideo', i) as string, 'video', 'Video', LIMIT.video);
				withVideo = true;
				body = {
					model: model.id,
					content: [{ type: 'video_url', video_url: { url }, role: 'dubbing_video' }],
					dubbing_config: {
						target_language: language,
						dialogue_enhancement: this.getNodeParameter('enhancement', i, 'off') as string,
						...(terms.length ? { glossaries: terms } : {}),
					},
					output_format: format,
					include: ['subtitles.srt', 'subtitles_source.srt', ...(returnVideo ? ['video_url'] : [])],
				};
			} else {
				const prompt = (this.getNodeParameter('separatePrompt', i) as string).trim();
				if (!prompt) throw new NodeOperationError(this.getNode(), 'Tracks is empty: say which tracks you want', { itemIndex: i });
				const url = await mediaUrl.call(this, i, this.getNodeParameter('separateAudio', i) as string, 'audio', 'Audio', LIMIT.separate);
				body = { model: model.id, output_format: format, content: [{ type: 'text', text: prompt }, { type: 'audio_url', audio_url: { url }, role: 'separate_audio' }] };
			}

			const reply = await post.call(this, i, origin, body);
			const content = reply.content as IDataObject;
			const audios = content.audios as IDataObject[];
			const id = (reply.id as string) || `audio-${Date.now()}`;
			const usage = (reply.usage ?? {}) as IDataObject;
			const mime = format === 'wav' ? 'audio/wav' : 'audio/mpeg';
			const item: INodeExecutionData = {
				json: { id, model: model.id, operation, billedSeconds: Math.ceil(Number(usage.duration_ms ?? 0) / 1000), usage },
				binary: {},
				pairedItem: i,
			};
			const tracks: IDataObject[] = [];
			for (const [k, a] of audios.entries()) {
				const property = k === 0 ? 'data' : `data_${k}`;
				const name = audios.length === 1 ? `${id}.${format}` : `${id}-${k + 1}.${format}`;
				item.binary![property] = await this.helpers.prepareBinaryData(await download.call(this, a.url as string), name, mime);
				if (operation === 'separate') tracks.push({ track: k + 1, binary: property, type: a.type ?? null, description: a.description ?? null });
			}
			if (operation === 'separate') item.json.tracks = tracks;
			const video = content.video_url as string | IDataObject | undefined;
			const videoUrl = typeof video === 'object' ? (video?.url as string) : video;
			if (videoUrl) item.binary!.video = await this.helpers.prepareBinaryData(await download.call(this, videoUrl), `${id}.mp4`, 'video/mp4');
			if (operation !== 'separate') item.json.subtitles = await srt.call(this, content.subtitles);
			if (operation === 'dub') item.json.sourceSubtitles = await srt.call(this, content.subtitles_source);
			out.push(item);
		} catch (error) {
			if (this.continueOnFail()) {
				out.push({ json: { error: (error as Error).message }, pairedItem: i });
				continue;
			}
			if (error instanceof NodeOperationError) throw new NodeOperationError(this.getNode(), error, { itemIndex: i });
			throw new NodeApiError(this.getNode(), error as JsonObject, { itemIndex: i });
		}
	}
	return [out];
}
