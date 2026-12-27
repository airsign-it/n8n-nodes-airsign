import type {
	IDataObject,
	IHookFunctions,
	INodeType,
	INodeTypeDescription,
	IWebhookFunctions,
	IWebhookResponseData,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { SESSION_EVENTS, airsignApiRequest, flattenEvent, isValidSignature } from '../AirSign/GenericFunctions';

/** Removes a webhook from AirSign. */
async function unsubscribe(this: IHookFunctions, webhookId: string): Promise<void> {
	try {
		await airsignApiRequest.call(
			this,
			'DELETE',
			`/api/v1/Integration/n8n/Unsubscribe/${encodeURIComponent(webhookId)}`,
		);
	} catch (error) {
		// Usually already removed on the AirSign side; don't block the workflow.
		this.logger.warn(`AirSign Trigger: could not remove webhook ${webhookId}: ${(error as Error).message}`);
	}
}

/**
 * Starts a workflow when something happens to an AirSign signing session.
 * Activating the workflow registers the n8n webhook URL with AirSign
 * (POST /api/v1/Integration/n8n/Subscribe); deactivating removes it.
 * Every delivery's signature is checked with the secret AirSign returns on subscribing.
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
				// Without the signing secret (subscribed by 0.1.0) deliveries can't be checked: subscribe again.
				const staticData = this.getWorkflowStaticData('node');
				return Boolean(staticData.webhookId && staticData.webhookSecret);
			},

			async create(this: IHookFunctions): Promise<boolean> {
				const staticData = this.getWorkflowStaticData('node');
				if (staticData.webhookId) await unsubscribe.call(this, staticData.webhookId as string);
				delete staticData.webhookId;
				delete staticData.webhookSecret;

				const hookUrl = this.getNodeWebhookUrl('default') as string;
				const events = this.getNodeParameter('events') as string[];
				const response = await airsignApiRequest.call(this, 'POST', '/api/v1/Integration/n8n/Subscribe', {
					hookUrl,
					events,
					subscriptionKey: `n8n:${this.getWorkflow().id ?? ''}:${this.getNode().name}`,
				});
				if (!response?.id) return false;
				if (!response.secret) {
					await unsubscribe.call(this, response.id as string);
					throw new NodeOperationError(
						this.getNode(),
						'AirSign did not return a signing secret, so its events could not be verified. Try again, or contact AirSign support.',
					);
				}
				staticData.webhookId = response.id as string;
				staticData.webhookSecret = response.secret as string;
				return true;
			},

			async delete(this: IHookFunctions): Promise<boolean> {
				const staticData = this.getWorkflowStaticData('node');
				if (staticData.webhookId) await unsubscribe.call(this, staticData.webhookId as string);
				delete staticData.webhookId;
				delete staticData.webhookSecret;
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		// Only AirSign knows the signing secret, so anything else posted to this URL is refused.
		const request = this.getRequestObject();
		if (!request.rawBody) await request.readRawBody();
		const secret = this.getWorkflowStaticData('node').webhookSecret as string | undefined;
		if (!isValidSignature(this.getHeaderData()['x-airsign-signature'], request.rawBody, secret)) {
			this.getResponseObject().status(401).json({ message: 'Invalid AirSign signature' });
			return { noWebhookResponse: true };
		}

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
