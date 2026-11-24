import type {
	IDataObject,
	IHookFunctions,
	INodeType,
	INodeTypeDescription,
	IWebhookFunctions,
	IWebhookResponseData,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';

import { SESSION_EVENTS, airsignApiRequest, flattenEvent } from '../AirSign/GenericFunctions';

/**
 * Starts a workflow when something happens to an AirSign signing session.
 * Activating the workflow registers the n8n webhook URL with AirSign
 * (POST /api/v1/Integration/n8n/Subscribe); deactivating removes it.
 */
export class AirSignTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'AirSign Trigger',
		name: 'airSignTrigger',
		icon: { light: 'file:../../icons/airsign.svg', dark: 'file:../../icons/airsign.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["events"].join(", ")}}',
		description: 'Starts the workflow when an AirSign signing session event happens',
		defaults: { name: 'AirSign Trigger' },
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'airSignClientCredentialsOAuth2Api', required: true }],
		webhooks: [
			{
				name: 'default',
				httpMethod: 'POST',
				responseMode: 'onReceived',
				path: 'webhook',
			},
		],
		properties: [
			{
				displayName:
					'Uses an AirSign API client (Client ID and Secret, Settings > API in AirSign). AirSign needs a public HTTPS URL for this n8n instance to deliver events.',
				name: 'notice',
				type: 'notice',
				default: '',
			},
			{
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				options: SESSION_EVENTS,
				required: true,
				default: ['session.completed'],
				description: 'The session events that start the workflow',
			},
		],
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const staticData = this.getWorkflowStaticData('node');
				return Boolean(staticData.webhookId);
			},

			async create(this: IHookFunctions): Promise<boolean> {
				const hookUrl = this.getNodeWebhookUrl('default') as string;
				const events = this.getNodeParameter('events') as string[];
				const response = await airsignApiRequest.call(this, 'POST', '/api/v1/Integration/n8n/Subscribe', {
					hookUrl,
					events,
					subscriptionKey: `n8n:${this.getWorkflow().id ?? ''}:${this.getNode().name}`,
				});
				if (!response?.id) return false;
				const staticData = this.getWorkflowStaticData('node');
				staticData.webhookId = response.id as string;
				return true;
			},

			async delete(this: IHookFunctions): Promise<boolean> {
				const staticData = this.getWorkflowStaticData('node');
				const webhookId = staticData.webhookId as string | undefined;
				if (webhookId) {
					try {
						await airsignApiRequest.call(
							this,
							'DELETE',
							`/api/v1/Integration/n8n/Unsubscribe/${encodeURIComponent(webhookId)}`,
						);
					} catch (error) {
						// Usually already removed on the AirSign side; don't block deactivation.
						this.logger.warn(
							`AirSign Trigger: could not remove webhook ${webhookId}: ${(error as Error).message}`,
						);
					}
					delete staticData.webhookId;
				}
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const body = this.getBodyData() as IDataObject;
		const events = this.getNodeParameter('events') as string[];
		if (body?.type && events.length && !events.includes(body.type as string)) {
			return {};
		}
		return {
			workflowData: [this.helpers.returnJsonArray([flattenEvent(body)])],
		};
	}
}
