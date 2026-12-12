import type {
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

import { audioLoadOptions, audioProperties, executeAudio } from './audio';
import { executeImage, imageLoadOptions, imageProperties } from './image';
import { executeVideo, videoLoadOptions, videoProperties } from './video';

/** A resource's fields, shown only when it is picked. */
function forResource(resource: string, properties: INodeProperties[]): INodeProperties[] {
	return properties.map((p) => ({
		...p,
		displayOptions: { ...p.displayOptions, show: { ...p.displayOptions?.show, resource: [resource] } },
	}));
}

/** One node, as n8n's verification asks (one regular node per package):
 *  Video (Seedance), Image (Seedream, Nano Banana, GPT-Image) and Audio (Seed
 *  Audio) are its resources. */
export class HaryAi implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'HaryAI',
		name: 'haryAi',
		icon: { light: 'file:haryai.svg', dark: 'file:haryai.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["resource"] + ": " + $parameter["operation"]}}',
		description: 'Make videos with Seedance, images with Seedream, Nano Banana and GPT-Image, and audio with Seed Audio through HaryAI',
		defaults: { name: 'HaryAI' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [{ name: 'haryAiApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Video', value: 'video' },
					{ name: 'Image', value: 'image' },
					{ name: 'Audio', value: 'audio' },
				],
				default: 'video',
			},
			...forResource('video', videoProperties),
			...forResource('image', imageProperties),
			...forResource('audio', audioProperties),
		],
	};

	methods = {
		loadOptions: { ...videoLoadOptions, ...imageLoadOptions, ...audioLoadOptions },
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const resource = this.getNodeParameter('resource', 0) as string;
		if (resource === 'audio') return executeAudio.call(this);
		return resource === 'image' ? executeImage.call(this) : executeVideo.call(this);
	}
}
