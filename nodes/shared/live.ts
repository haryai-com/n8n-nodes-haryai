import type { IDataObject, IExecuteFunctions, ILoadOptionsFunctions, INodePropertyOptions } from 'n8n-workflow';

import { AUDIO_MODELS, IMAGE_MODELS, VIDEO_MODELS, type AudioModel, type ImageModel, type VideoModel } from './models';

type Context = IExecuteFunctions | ILoadOptionsFunctions;

/** The models this credential's key may use (GET /v1/models): each comes with
 *  its card (kind, name, resolutions, seconds, references, draft, sizes). */
export async function keyModels(this: Context): Promise<IDataObject[]> {
	const credentials = await this.getCredentials('haryAiApi');
	const origin = new URL((credentials.baseUrl as string) || 'https://api.haryai.com').origin;
	const reply = (await this.helpers.httpRequestWithAuthentication.call(this, 'haryAiApi', {
		method: 'GET',
		url: `${origin}/v1/models`,
		json: true,
	})) as IDataObject;
	return (reply.data ?? []) as IDataObject[];
}

// A model in the generated list keeps its option value ('full', 'seedream' …):
// saved workflows store it. Any other model's value is its id.
export function videoModel(card: IDataObject): VideoModel {
	const id = card.id as string;
	const known = VIDEO_MODELS.find((m) => m.id === id);
	const seconds = (card.seconds ?? {}) as IDataObject;
	return {
		value: known?.value ?? id,
		id,
		name: (card.name as string) ?? known?.name ?? id,
		description: (card.bestFor as string) ?? known?.description ?? '',
		resolutions: (card.resolutions as string[]) ?? known?.resolutions ?? [],
		minSeconds: (seconds.min as number) ?? known?.minSeconds ?? 4,
		maxSeconds: (seconds.max as number) ?? known?.maxSeconds ?? 15,
		references: (card.references as VideoModel['references']) ?? known?.references ?? { image: 0, video: 0, audio: 0, seconds: 30 },
		draft: (card.draft as boolean) ?? known?.draft ?? false,
		api: (card.api as string) ?? known?.api ?? 'ark',
		...(((card.audio as string) ?? known?.audio) === 'always' && { audio: 'always' as const }),
		...(((card.nativeApi as string) ?? known?.nativeApi) && { nativeApi: (card.nativeApi as string) ?? known?.nativeApi }),
	};
}

export function imageModel(card: IDataObject): ImageModel {
	const id = card.id as string;
	const known = IMAGE_MODELS.find((m) => m.id === id);
	return {
		value: known?.value ?? id,
		id,
		name: (card.name as string) ?? known?.name ?? id,
		description: (card.bestFor as string) ?? known?.description ?? '',
		sizes: (card.sizes as string[]) ?? known?.sizes ?? [],
		dialect: (card.dialect as string) ?? known?.dialect ?? 'size',
		maxImages: known?.maxImages ?? 14,
	};
}

/** An audio model: the card's name, limits and best use over the generated
 *  list's; tracks and dubbing languages come from the list (the cards don't
 *  carry them), else Seed Audio's. */
export function audioModel(card: IDataObject): AudioModel {
	const id = card.id as string;
	const known = AUDIO_MODELS.find((m) => m.id === id) ?? AUDIO_MODELS[0];
	const seconds = (card.seconds ?? {}) as IDataObject;
	return {
		value: id,
		id,
		name: (card.name as string) ?? known?.name ?? id,
		description: (card.bestFor as string) ?? known?.description ?? '',
		maxSeconds: (seconds.max as number) ?? known?.maxSeconds ?? 360,
		references: (card.references as AudioModel['references']) ?? known?.references ?? { audio: 6, image: 1, video: 1 },
		tracks: known?.tracks ?? 6,
		dubbing: known?.dubbing ?? [],
	};
}

const option = (m: VideoModel | ImageModel | AudioModel): INodePropertyOptions => ({ name: m.name, value: m.value, description: m.description });

/** The generated list's models first, in its order; then any others by name. */
function ordered<T extends VideoModel | ImageModel | AudioModel>(models: T[], known: Array<VideoModel | ImageModel | AudioModel>): T[] {
	const rank = (m: T) => {
		const k = known.findIndex((x) => x.id === m.id);
		return k < 0 ? known.length : k;
	};
	return [...models].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

export async function videoOptions(this: ILoadOptionsFunctions, draftOnly: boolean): Promise<INodePropertyOptions[]> {
	const models = ordered((await keyModels.call(this)).filter((c) => c.kind === 'video').map(videoModel), VIDEO_MODELS);
	return models.filter((m) => !draftOnly || m.draft).map(option);
}

export async function imageOptions(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	return ordered((await keyModels.call(this)).filter((c) => c.kind === 'image').map(imageModel), IMAGE_MODELS).map(option);
}

export async function audioOptions(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	return ordered((await keyModels.call(this)).filter((c) => c.kind === 'audio').map(audioModel), AUDIO_MODELS).map(option);
}

/** An audio model by option value: the key's card when it lists it, else the
 *  generated list. */
export async function findAudioModel(
	this: IExecuteFunctions,
	value: string,
	cache: { cards?: IDataObject[] },
): Promise<AudioModel | undefined> {
	try {
		cache.cards ??= await keyModels.call(this);
	} catch {
		cache.cards = [];
	}
	const card = cache.cards.find((c) => c.id === value && c.kind === 'audio');
	if (card) return audioModel(card);
	return AUDIO_MODELS.find((m) => m.value === value || m.id === value);
}

/** The model an option value names: the key's card when the key lists it (a
 *  model from the dropdown), else the generated list (an older card-less
 *  gateway, or a value typed as an expression). */
export async function findModel(
	this: IExecuteFunctions,
	value: string,
	kind: 'video' | 'image',
	cache: { cards?: IDataObject[] },
): Promise<VideoModel | ImageModel | undefined> {
	const fallback: Array<VideoModel | ImageModel> = kind === 'video' ? VIDEO_MODELS : IMAGE_MODELS;
	const known = fallback.find((m) => m.value === value || m.id === value);
	const id = known?.id ?? value;
	try {
		cache.cards ??= await keyModels.call(this);
	} catch {
		cache.cards = [];
	}
	const card = cache.cards.find((c) => c.id === id && c.kind === kind && (kind === 'video' ? c.resolutions : c.sizes));
	if (card) return kind === 'video' ? videoModel(card) : imageModel(card);
	return known;
}
