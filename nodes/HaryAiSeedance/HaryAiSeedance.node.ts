import type {
	IDataObject,
	JsonObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError, sleep } from 'n8n-workflow';

import { VIDEO_MODELS, type VideoModel } from '../shared/models';
import { findModel, videoOptions } from '../shared/live';

const MAX_SECONDS = Math.max(...VIDEO_MODELS.map((m) => m.maxSeconds));
const DRAFT_MODELS = VIDEO_MODELS.filter((m) => m.draft);

async function api(
	this: IExecuteFunctions,
	method: IHttpRequestMethods,
	path: string,
	body?: IDataObject,
): Promise<IDataObject> {
	const credentials = await this.getCredentials('haryAiApi');
	const baseURL = ((credentials.baseUrl as string) || 'https://api.haryai.com/api/v3').replace(/\/$/, '');
	return (await this.helpers.httpRequestWithAuthentication.call(this, 'haryAiApi', {
		method,
		url: `${baseURL}${path}`,
		body,
		json: true,
	})) as IDataObject;
}

async function modelOf(this: IExecuteFunctions, value: string, i: number, cache: { cards?: IDataObject[] }): Promise<VideoModel> {
	const model = (await findModel.call(this, value, 'video', cache)) as VideoModel | undefined;
	if (!model) throw new NodeOperationError(this.getNode(), `Unknown model ${value}`, { itemIndex: i });
	return model;
}


/** Poll a task every 10 s until it ends; failed and moderated tasks are refunded in full. */
async function waitFor(this: IExecuteFunctions, id: string, i: number): Promise<IDataObject> {
	const deadline = Date.now() + (this.getNodeParameter('maxWait', i) as number) * 60_000;
	for (;;) {
		await sleep(10_000);
		let task: IDataObject;
		try {
			task = await api.call(this, 'GET', `/contents/generations/tasks/${id}`);
		} catch (error) {
			if (Date.now() > deadline) throw new NodeApiError(this.getNode(), error as JsonObject, { itemIndex: i });
			continue; // a dropped connection; the task keeps running
		}
		if (task.status === 'succeeded') return task;
		if (task.status === 'failed') {
			throw new NodeOperationError(this.getNode(), `Seedance task ${id} failed: ${JSON.stringify(task.error)}`, {
				itemIndex: i,
				description: 'The balance hold is refunded. Change the prompt or images and run again.',
			});
		}
		if (Date.now() > deadline) {
			throw new NodeOperationError(this.getNode(), `Task ${id} is still ${task.status}`, {
				itemIndex: i,
				description: 'Read it later with the Get Task operation.',
			});
		}
	}
}

/** The finished task, with the video (and the last frame, if asked for) as binary data. */
async function finished(this: IExecuteFunctions, id: string, i: number): Promise<INodeExecutionData> {
	const task = await waitFor.call(this, id, i);
	const item: INodeExecutionData = { json: task, pairedItem: i };
	if (this.getNodeParameter('download', i) as boolean) {
		// The links need no key and expire after 24 hours.
		const content = task.content as IDataObject;
		const get = async (url: string) =>
			Buffer.from((await this.helpers.httpRequest({ method: 'GET', url, encoding: 'arraybuffer' })) as ArrayBuffer);
		item.binary = { data: await this.helpers.prepareBinaryData(await get(content.video_url as string), `${id}.mp4`, 'video/mp4') };
		if (content.last_frame_url) {
			const frame = await get(content.last_frame_url as string);
			const mime = frame[0] === 0x89 ? 'image/png' : 'image/jpeg';
			item.binary.lastFrame = await this.helpers.prepareBinaryData(frame, `${id}-last-frame.${mime.split('/')[1]}`, mime);
		}
	}
	return item;
}

const making = { show: { operation: ['generate', 'submit'] } };

export class HaryAiSeedance implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'HaryAI Seedance',
		name: 'haryAiSeedance',
		icon: { light: 'file:haryai.svg', dark: 'file:haryai.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"]}}',
		description: 'Make videos with Seedance 2.5 and Seedance 2.5 Flash through HaryAI',
		defaults: { name: 'HaryAI Seedance' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [{ name: 'haryAiApi', required: true }],
		properties: [
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Generate Video',
						value: 'generate',
						action: 'Generate a video and wait for it',
						description: 'Submit a task, wait until it finishes and return the video',
					},
					{
						name: 'Get Task',
						value: 'get',
						action: 'Get a video task',
						description: 'Get the status of a task, and its video URL once it has succeeded',
					},
					{
						name: 'Submit Task',
						value: 'submit',
						action: 'Submit a video task',
						description: 'Submit a task and return its ID without waiting',
					},
					{
						name: 'Turn Draft Into Final',
						value: 'final',
						action: 'Turn a draft into the final video',
						description: 'Render a finished draft again at 1080p and wait for it',
					},
				],
				default: 'generate',
			},
			{
				displayName: 'Task ID',
				name: 'taskId',
				type: 'string',
				required: true,
				default: '',
				description: 'For Turn Draft Into Final: the task ID of a draft that has succeeded',
				displayOptions: { show: { operation: ['get', 'final'] } },
			},
			{
				displayName: 'Prompt',
				name: 'prompt',
				type: 'string',
				typeOptions: { rows: 4 },
				required: true,
				default: '',
				description:
					'Subject, action, camera, light, style. Put spoken lines in quotes and turn on Generate Audio.',
				displayOptions: making,
			},
			{
				displayName: 'Model Name or ID',
				name: 'model',
				type: 'options',
				typeOptions: { loadOptionsMethod: 'getVideoModels' },
				default: 'full', // the builder checks it is in VIDEO_MODELS
				description: 'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
				displayOptions: making,
			},
			{
				displayName: 'Model Name or ID',
				name: 'model',
				type: 'options',
				typeOptions: { loadOptionsMethod: 'getDraftModels' },
				default: 'full',
				description: 'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
				displayOptions: { show: { operation: ['final'] } },
			},
			{
				displayName: 'Resolution',
				name: 'resolution',
				type: 'options',
				options: [
					{ name: '480p', value: '480p' },
					{ name: '720p', value: '720p' },
					{ name: '1080p (Seedance 2.5 Only)', value: '1080p' },
				],
				default: '720p',
				displayOptions: making,
			},
			{
				displayName: 'Aspect Ratio',
				name: 'ratio',
				type: 'options',
				options: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'].map((r) => ({ name: r, value: r })),
				default: '16:9',
				displayOptions: making,
			},
			{
				displayName: 'Duration (Seconds)',
				name: 'duration',
				type: 'number',
				typeOptions: { minValue: 4, maxValue: MAX_SECONDS },
				default: 5,
				description: 'Billed per second of output',
				displayOptions: making,
			},
			{
				displayName: 'Generate Audio',
				name: 'generateAudio',
				type: 'boolean',
				default: false,
				description: 'Whether to generate sound, including spoken lines with lip sync',
				displayOptions: making,
			},
			{
				displayName: 'Draft',
				name: 'draft',
				type: 'boolean',
				default: false,
				description: `Whether to make a cheap 480p draft first (${DRAFT_MODELS.map((m) => m.name).join(', ')}). Turn the one you like into the 1080p final with Turn Draft Into Final.`,
				displayOptions: making,
			},
			{
				displayName: 'Images',
				name: 'images',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true },
				placeholder: 'Add Image',
				default: {},
				description:
					'Image URLs or data URIs. Use a first frame (and optionally a last frame), or reference images, not both.',
				displayOptions: making,
				options: [
					{
						name: 'image',
						displayName: 'Image',
						values: [
							{
								displayName: 'URL',
								name: 'url',
								type: 'string',
								default: '',
							},
							{
								displayName: 'Role',
								name: 'role',
								type: 'options',
								options: [
									{ name: 'First Frame', value: 'first_frame' },
									{ name: 'Last Frame', value: 'last_frame' },
									{ name: 'Reference Image', value: 'reference_image' },
								],
								default: 'first_frame',
							},
						],
					},
				],
			},
			{
				displayName: 'Reference Videos and Audio',
				name: 'media',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true },
				placeholder: 'Add Video or Audio',
				default: {},
				description:
					'Public URLs. Videos (mp4 or mov, 480p or more) and audio (mp3 or wav) run 2 to 30 s each, videos 30 s together. Not together with a first or last frame.',
				displayOptions: making,
				options: [
					{
						name: 'item',
						displayName: 'Item',
						values: [
							{
								displayName: 'URL',
								name: 'url',
								type: 'string',
								default: '',
							},
							{
								displayName: 'Type',
								name: 'type',
								type: 'options',
								options: [
									{ name: 'Video', value: 'video' },
									{ name: 'Audio', value: 'audio' },
								],
								default: 'video',
							},
						],
					},
				],
			},
			{
				displayName: 'Return Last Frame',
				name: 'returnLastFrame',
				type: 'boolean',
				default: false,
				description:
					'Whether to also return the last frame (content.last_frame_url, and binary property "lastFrame" when downloading), to start the next clip from it',
				displayOptions: { show: { operation: ['generate', 'submit', 'final'] } },
			},
			{
				displayName: 'Download Video',
				name: 'download',
				type: 'boolean',
				default: true,
				description: 'Whether to return the video as binary data (property "data") as well as its URL',
				displayOptions: { show: { operation: ['generate', 'final'] } },
			},
			{
				displayName: 'Max Wait (Minutes)',
				name: 'maxWait',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 60 },
				default: 15,
				description: 'Stop waiting after this long; the task keeps running and can be read with Get Task',
				displayOptions: { show: { operation: ['generate', 'final'] } },
			},
		],
	};

	methods = {
		loadOptions: {
			async getVideoModels(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				return videoOptions.call(this, false);
			},
			async getDraftModels(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				return videoOptions.call(this, true);
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const out: INodeExecutionData[] = [];
		const cache: { cards?: IDataObject[] } = {};

		for (let i = 0; i < items.length; i++) {
			try {
				const operation = this.getNodeParameter('operation', i) as string;

				if (operation === 'get') {
					const id = this.getNodeParameter('taskId', i) as string;
					out.push({ json: await api.call(this, 'GET', `/contents/generations/tasks/${id}`), pairedItem: i });
					continue;
				}

				const model = await modelOf.call(this, this.getNodeParameter('model', i) as string, i, cache);
				const lastFrame = this.getNodeParameter('returnLastFrame', i, false) as boolean;

				if (operation === 'final') {
					// The final keeps the draft's prompt, references, duration and ratio.
					if (!model.draft) throw new NodeOperationError(this.getNode(), `${model.name} has no draft mode`, { itemIndex: i });
					const draftId = (this.getNodeParameter('taskId', i) as string).trim();
					const submitted = await api.call(this, 'POST', '/contents/generations/tasks', {
						model: model.id,
						content: [{ type: 'draft_task', draft_task: { id: draftId } }],
						...(lastFrame ? { return_last_frame: true } : {}),
					});
					out.push(await finished.call(this, submitted.id as string, i));
					continue;
				}

				const draft = this.getNodeParameter('draft', i, false) as boolean;
				const resolution = draft ? '480p' : (this.getNodeParameter('resolution', i) as string);
				if (draft && !model.draft) {
					throw new NodeOperationError(this.getNode(), `${model.name} has no draft mode; use ${DRAFT_MODELS.map((m) => m.name).join(' or ')}`, { itemIndex: i });
				}
				if (!model.resolutions.includes(resolution)) {
					throw new NodeOperationError(this.getNode(), `${model.name} has ${model.resolutions.join(' and ')} only`, { itemIndex: i });
				}
				const duration = this.getNodeParameter('duration', i) as number;
				if (duration < model.minSeconds || duration > model.maxSeconds) {
					throw new NodeOperationError(this.getNode(), `${model.name} makes ${model.minSeconds} to ${model.maxSeconds} seconds`, { itemIndex: i });
				}
				const images = (((this.getNodeParameter('images', i, {}) as IDataObject).image ?? []) as IDataObject[]).filter((im) => im.url);
				const media = (((this.getNodeParameter('media', i, {}) as IDataObject).item ?? []) as IDataObject[]).filter((m) => m.url);
				const roles = images.map((im) => im.role as string);
				const frames = roles.some((r) => r !== 'reference_image');
				if (frames && (roles.includes('reference_image') || media.length)) {
					throw new NodeOperationError(this.getNode(), 'Use a first/last frame, or reference images, videos and audio, not both', { itemIndex: i });
				}
				const { image: maxImages, video: maxVideos, audio: maxAudio } = model.references;
				const videos = media.filter((m) => m.type === 'video');
				const audio = media.filter((m) => m.type === 'audio');
				if (images.length > (frames ? 2 : maxImages) || videos.length > maxVideos || audio.length > maxAudio) {
					throw new NodeOperationError(this.getNode(), `${model.name} takes up to ${maxImages} reference images, ${maxVideos} videos and ${maxAudio} audio clips (or a first and last frame)`, { itemIndex: i });
				}

				// Always send duration: without it the longest clip is held from the balance.
				const body: IDataObject = {
					model: model.id,
					content: [
						{ type: 'text', text: this.getNodeParameter('prompt', i) as string },
						...images.map((im) => ({ type: 'image_url', image_url: { url: im.url }, role: im.role })),
						...videos.map((m) => ({ type: 'video_url', video_url: { url: m.url }, role: 'reference_video' })),
						...audio.map((m) => ({ type: 'audio_url', audio_url: { url: m.url }, role: 'reference_audio' })),
					],
					duration,
					resolution,
					ratio: this.getNodeParameter('ratio', i) as string,
					generate_audio: this.getNodeParameter('generateAudio', i) as boolean,
					...(draft ? { draft: true } : {}),
					...(lastFrame ? { return_last_frame: true } : {}),
				};
				const submitted = await api.call(this, 'POST', '/contents/generations/tasks', body);

				if (operation === 'submit') {
					out.push({ json: submitted, pairedItem: i });
					continue;
				}
				out.push(await finished.call(this, submitted.id as string, i));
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
}
