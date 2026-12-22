import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodePropertyOptions,
	INodeProperties,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';

import { IMAGE_MODELS, type ImageModel } from '../shared/models';
import { findModel, imageOptions } from '../shared/live';

const ALL_SIZES = [...new Set(IMAGE_MODELS.flatMap((m) => m.sizes))];
// Seedream's pixels per size at 1:1; 1.5K stays under the 2.61 MP price step.
const SEEDREAM_PIXELS: Record<string, number> = { '1K': 1024 * 1024, '1.5K': 2_330_000, '2K': 2048 * 2048 };

/** WIDTHxHEIGHT for Seedream at a ratio and size, in multiples of 16. */
function seedreamSize(ratio: string, size: string): string {
	const [rw, rh] = ratio.split(':').map(Number);
	const w = Math.sqrt((SEEDREAM_PIXELS[size] * rw) / rh);
	const r16 = (x: number) => Math.max(16, Math.floor(x / 16) * 16);
	return `${r16(w)}x${r16((w * rh) / rw)}`;
}

/** GPT-Image (dialect "openai", OpenAI's own Images API): about 1024², 2048²
 *  or 3840x2160 in area, no side over 3840, multiples of 16. */
const OPENAI_PIXELS: Record<string, number> = { '1K': 1024 * 1024, '2K': 2048 * 2048, '4K': 3840 * 2160 };
function openaiSize(ratio: string, size: string): string {
	const [rw, rh] = ratio.split(':').map(Number);
	let w = Math.sqrt(((OPENAI_PIXELS[size] ?? OPENAI_PIXELS['1K']) * rw) / rh);
	let h = (w * rh) / rw;
	const over = Math.max(w, h) / 3840;
	if (over > 1) {
		w /= over;
		h /= over;
	}
	const r16 = (x: number) => Math.max(16, Math.floor(x / 16) * 16);
	return `${r16(w)}x${r16(h)}`;
}

function mimeOf(data: Buffer): string {
	if (data[0] === 0x89 && data[1] === 0x50) return 'image/png';
	if (data[0] === 0xff && data[1] === 0xd8) return 'image/jpeg';
	return 'image/webp';
}

/** A reference image's bytes. Fetched without the HaryAI key: the URL can be anyone's. */
async function referenceBytes(this: IExecuteFunctions, url: string): Promise<Buffer> {
	if (url.startsWith('data:')) return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
	return Buffer.from((await this.helpers.httpRequest({ method: 'GET', url, encoding: 'arraybuffer' })) as ArrayBuffer);
}

export const imageProperties: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		options: [
			{
				name: 'Generate Image',
				value: 'generate',
				action: 'Generate an image',
				description: 'Make images from a prompt, optionally following or editing reference images',
			},
		],
		default: 'generate',
	},
	{
		displayName: 'Prompt',
		name: 'prompt',
		type: 'string',
		typeOptions: { rows: 4 },
		required: true,
		default: '',
		description: 'What to draw, or what to change in the reference images. Refer to them as Image 1, Image 2.',
	},
	{
		displayName: 'Model Name or ID',
		name: 'model',
		type: 'options',
		typeOptions: { loadOptionsMethod: 'getImageModels' },
		default: 'seedream', // the builder checks it is in IMAGE_MODELS
		description: 'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
	},
	{
		displayName: 'Size',
		name: 'size',
		type: 'options',
		options: ALL_SIZES.map((s) => ({ name: s, value: s })),
		default: '1K',
		description: IMAGE_MODELS.map((m) => `${m.name}: ${m.sizes.join(', ')}`).join('. '),
	},
	{
		displayName: 'Aspect Ratio',
		name: 'ratio',
		type: 'options',
		options: ['1:1', '3:4', '4:3', '9:16', '16:9', '2:3', '3:2', '21:9'].map((r) => ({ name: r, value: r })),
		default: '1:1',
	},
	{
		displayName: 'Number of Images',
		name: 'count',
		type: 'number',
		typeOptions: { minValue: 1, maxValue: 4 },
		default: 1,
		description: 'Seedream and GPT-Image; Nano Banana makes one image',
		displayOptions: { show: { model: IMAGE_MODELS.filter((m) => m.dialect === 'size' || m.dialect === 'openai').map((m) => m.value) } },
	},
	{
		displayName: 'Reference Images',
		name: 'images',
		type: 'fixedCollection',
		typeOptions: { multipleValues: true },
		placeholder: 'Add Image',
		default: {},
		description: 'Image URLs or data URIs to follow or edit, up to 14 (Seedream takes fewer). Each is billed for Seedream.',
		options: [
			{
				name: 'image',
				displayName: 'Image',
				values: [{ displayName: 'URL', name: 'url', type: 'string', default: '' }],
			},
		],
	},
];

export const imageLoadOptions = {
	async getImageModels(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
		return imageOptions.call(this);
	},
};

export async function executeImage(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
	const items = this.getInputData();
	const out: INodeExecutionData[] = [];
	const cache: { cards?: IDataObject[] } = {};

	for (let i = 0; i < items.length; i++) {
		try {
			const credentials = await this.getCredentials('haryAiApi');
			const origin = new URL((credentials.baseUrl as string) || 'https://api.haryai.com').origin;
			const prompt = this.getNodeParameter('prompt', i) as string;
			const value = this.getNodeParameter('model', i) as string;
			const model = (await findModel.call(this, value, 'image', cache)) as ImageModel | undefined;
			if (!model) throw new NodeOperationError(this.getNode(), `Unknown model ${value}`, { itemIndex: i });
			const size = this.getNodeParameter('size', i) as string;
			const ratio = this.getNodeParameter('ratio', i) as string;
			if (!model.sizes.includes(size)) {
				throw new NodeOperationError(this.getNode(), `${model.name} has ${model.sizes.join(', ')} only`, { itemIndex: i });
			}
			const refs = (((this.getNodeParameter('images', i, {}) as IDataObject).image ?? []) as IDataObject[])
				.map((im) => (im.url as string)?.trim())
				.filter(Boolean);
			if (refs.length > model.maxImages) {
				throw new NodeOperationError(this.getNode(), `${model.name} takes at most ${model.maxImages} reference images`, { itemIndex: i });
			}

			let reply: IDataObject;
			if (model.dialect === 'size') {
				reply = (await this.helpers.httpRequestWithAuthentication.call(this, 'haryAiApi', {
					method: 'POST',
					url: `${origin}/v1/images/generations`,
					json: true,
					body: {
						model: model.id,
						prompt,
						n: this.getNodeParameter('count', i, 1) as number,
						size: seedreamSize(ratio, size),
						response_format: 'b64_json',
						watermark: false,
						...(refs.length ? { image: refs } : {}),
					},
				})) as IDataObject;
			} else if (model.dialect === 'openai' && !refs.length) {
				// GPT-Image: OpenAI's Images API, pixels and quality (high: the quality its price is quoted at).
				reply = (await this.helpers.httpRequestWithAuthentication.call(this, 'haryAiApi', {
					method: 'POST',
					url: `${origin}/v1/images/generations`,
					json: true,
					body: { model: model.id, prompt, n: this.getNodeParameter('count', i, 1) as number, size: openaiSize(ratio, size), quality: 'high' },
				})) as IDataObject;
			} else if (refs.length) {
				// Edits take uploaded files (multipart), as OpenAI's /images/edits:
				// Nano Banana's fields and "image", GPT-Image's own fields and "image[]".
				const gpt = model.dialect === 'openai';
				const boundary = `haryai${Date.now().toString(16)}`;
				const parts: Buffer[] = [];
				const field = (name: string, value: string) =>
					parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
				field('model', model.id);
				field('prompt', prompt);
				if (gpt) {
					field('size', openaiSize(ratio, size));
					field('quality', 'high');
					field('n', String(this.getNodeParameter('count', i, 1) as number));
				} else {
					field('aspect_ratio', ratio);
					field('image_size', size);
				}
				for (const [k, url] of refs.entries()) {
					const data = await referenceBytes.call(this, url);
					parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${gpt ? 'image[]' : 'image'}"; filename="ref-${k}"\r\nContent-Type: ${mimeOf(data)}\r\n\r\n`));
					parts.push(data, Buffer.from('\r\n'));
				}
				parts.push(Buffer.from(`--${boundary}--\r\n`));
				const raw = await this.helpers.httpRequestWithAuthentication.call(this, 'haryAiApi', {
					method: 'POST',
					url: `${origin}/v1/images/edits`,
					headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
					body: Buffer.concat(parts),
				});
				reply = (typeof raw === 'string' ? JSON.parse(raw) : raw) as IDataObject;
			} else {
				reply = (await this.helpers.httpRequestWithAuthentication.call(this, 'haryAiApi', {
					method: 'POST',
					url: `${origin}/v1/images/generations`,
					json: true,
					body: { model: model.id, prompt, aspect_ratio: ratio, image_size: size },
				})) as IDataObject;
			}

			const data = (reply.data ?? []) as IDataObject[];
			if (!data.length) throw new NodeOperationError(this.getNode(), `No image in the reply: ${JSON.stringify(reply)}`, { itemIndex: i });
			const item: INodeExecutionData = { json: { model: model.id, images: data.length, usage: reply.usage ?? null }, binary: {}, pairedItem: i };
			for (const [k, d] of data.entries()) {
				const bytes = Buffer.from(d.b64_json as string, 'base64');
				const mime = mimeOf(bytes);
				item.binary![k === 0 ? 'data' : `data_${k}`] = await this.helpers.prepareBinaryData(bytes, `image-${k + 1}.${mime.split('/')[1]}`, mime);
			}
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
