import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import {
	AIRSIGN_API_BASE,
	MAX_PDF_BYTES,
	airsignApiRequest,
	credentialTypeOf,
	describeAirSignError,
	getTemplates,
	pdfSessionBody,
	recipientsFrom,
	variablesFrom,
	type SignaturePlacement,
	type UploadedPdfInfo,
} from './GenericFunctions';

const recipientsProperty = (operation: string, description: string) => ({
	displayName: 'Recipients',
	name: 'recipients',
	type: 'fixedCollection' as const,
	typeOptions: { multipleValues: true, sortable: true },
	placeholder: 'Add Recipient',
	default: {},
	description,
	displayOptions: { show: { resource: ['session'], operation: [operation] } },
	options: [
		{
			displayName: 'Recipient',
			name: 'recipient',
			values: [
				{ displayName: 'Name', name: 'name', type: 'string' as const, default: '' },
				{
					displayName: 'Email',
					name: 'email',
					type: 'string' as const,
					placeholder: 'name@email.com',
					default: '',
				},
				{
					displayName: 'Signing Order',
					name: 'signingOrder',
					type: 'number' as const,
					default: 0,
					description:
						'Optional routing level (1 = first). Signers with the same level are invited together. 0 keeps the default.',
				},
			],
		},
	],
});

export class AirSign implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'AirSign',
		name: 'airSign',
		icon: { light: 'file:../../icons/airsign.svg', dark: 'file:../../icons/airsign.dark.svg' },
		group: ['output'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Send documents for e-signature with AirSign and download the signed PDFs',
		defaults: { name: 'AirSign' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [
			{
				name: 'airSignClientCredentialsOAuth2Api',
				required: true,
				displayOptions: { show: { authentication: ['clientCredentials'] } },
			},
			{
				name: 'airSignOAuth2Api',
				required: true,
				displayOptions: { show: { authentication: ['oAuth2'] } },
			},
		],
		properties: [
			{
				displayName: 'Authentication',
				name: 'authentication',
				type: 'options',
				options: [
					{ name: 'Client ID and Secret', value: 'clientCredentials' },
					{ name: 'OAuth2', value: 'oAuth2' },
				],
				default: 'clientCredentials',
			},
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Session', value: 'session' },
					{ name: 'Template', value: 'template' },
				],
				default: 'session',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['session'] } },
				options: [
					{
						name: 'Create From PDF',
						value: 'createFromPdf',
						description: 'Upload a PDF and create a signing session for it',
						action: 'Create a session from a PDF',
					},
					{
						name: 'Download Signed PDF',
						value: 'downloadSignedPdf',
						description: 'Download the signed documents of a completed session',
						action: 'Download the signed documents of a session',
					},
					{
						name: 'Get',
						value: 'get',
						description: 'Get a session and the status of each recipient',
						action: 'Get a session',
					},
					{
						name: 'Send From Template',
						value: 'sendFromTemplate',
						description: 'Create a session from a template and send it for signing',
						action: 'Send a session from a template',
					},
				],
				default: 'sendFromTemplate',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['template'] } },
				options: [
					{
						name: 'Get Many',
						value: 'getAll',
						description: 'List the templates of your organisation',
						action: 'Get many templates',
					},
				],
				default: 'getAll',
			},

			// ---------- Session: Send From Template ----------
			{
				displayName: 'Template Name or ID',
				name: 'templateId',
				type: 'options',
				typeOptions: { loadOptionsMethod: 'getTemplates' },
				required: true,
				default: '',
				description:
					'An active AirSign template. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
				displayOptions: { show: { resource: ['session'], operation: ['sendFromTemplate'] } },
			},
			recipientsProperty(
				'sendFromTemplate',
				"Fills the template's recipients in order. Leave empty to keep the template's own recipients.",
			),
			{
				displayName: 'Variables',
				name: 'variables',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true },
				placeholder: 'Add Variable',
				default: {},
				description: "Values for the template's variables",
				displayOptions: { show: { resource: ['session'], operation: ['sendFromTemplate'] } },
				options: [
					{
						displayName: 'Variable',
						name: 'variable',
						values: [
							{ displayName: 'Key', name: 'key', type: 'string', default: '' },
							{ displayName: 'Value', name: 'value', type: 'string', default: '' },
						],
					},
				],
			},

			// ---------- Session: Create From PDF ----------
			{
				displayName: 'Input Binary Field',
				name: 'binaryPropertyName',
				type: 'string',
				default: 'data',
				required: true,
				hint: 'The name of the input binary field containing the PDF (max 7MB)',
				displayOptions: { show: { resource: ['session'], operation: ['createFromPdf'] } },
			},
			recipientsProperty('createFromPdf', 'The people who need to sign, in signing order'),
			{
				displayName: 'Signature Placement',
				name: 'signaturePlacement',
				type: 'options',
				options: [
					{
						name: 'Automatic',
						value: 'auto',
						description:
							"If the PDF has no signature field, add one per signer at the bottom of the last page",
					},
					{
						name: 'Below Anchor Text',
						value: 'anchor',
						description:
							'Add one signature per signer below the text you enter (signer 1 below its first occurrence, signer 2 below the second, ...)',
					},
					{
						name: "Use the PDF's Own Fields",
						value: 'none',
						description: 'Add nothing; the PDF already has a signature field for every signer',
					},
				],
				default: 'auto',
				required: true,
				displayOptions: { show: { resource: ['session'], operation: ['createFromPdf'] } },
			},
			{
				displayName: 'Anchor Text',
				name: 'anchorText',
				type: 'string',
				default: '',
				placeholder: 'Signature',
				required: true,
				displayOptions: {
					show: { resource: ['session'], operation: ['createFromPdf'], signaturePlacement: ['anchor'] },
				},
			},

			// ---------- Shared by both create operations ----------
			{
				displayName: 'Send Immediately',
				name: 'sendImmediately',
				type: 'boolean',
				default: true,
				required: true,
				description:
					'Whether to email the signing invitations now. Turn off to create a draft you can review in AirSign (the output has its draftUrl).',
				displayOptions: {
					show: { resource: ['session'], operation: ['sendFromTemplate', 'createFromPdf'] },
				},
			},

			{
				displayName: 'Additional Options',
				name: 'additionalOptions',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				displayOptions: { show: { resource: ['session'], operation: ['sendFromTemplate', 'createFromPdf'] } },
				options: [
					{
						displayName: 'Session Name',
						name: 'sessionName',
						type: 'string',
						default: '',
						description:
							'Name shown in AirSign and in the signing emails. Defaults to the template or file name.',
					},
				],
			},

			// ---------- Session: Get / Download ----------
			{
				displayName: 'Session ID',
				name: 'sessionId',
				type: 'string',
				required: true,
				default: '',
				displayOptions: {
					show: { resource: ['session'], operation: ['get', 'downloadSignedPdf'] },
				},
			},
			{
				displayName: 'Additional Options',
				name: 'additionalOptions',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				displayOptions: { show: { resource: ['session'], operation: ['downloadSignedPdf'] } },
				options: [
					{
						displayName: 'Include Certificate of Completion',
						name: 'includeCertificate',
						type: 'boolean',
						default: false,
						description: 'Whether to also return the certificate of completion as an extra item',
					},
					{
						displayName: 'Put Output File in Field',
						name: 'outputBinaryPropertyName',
						type: 'string',
						default: 'data',
						hint: 'Each signed PDF is returned as its own item with the file in this binary field',
					},
				],
			},

			// ---------- Template: Get Many ----------
			{
				displayName: 'Limit',
				name: 'limit',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 100 },
				default: 50,
				description: 'Max number of results to return',
				displayOptions: { show: { resource: ['template'], operation: ['getAll'] } },
			},
			{
				displayName: 'Additional Options',
				name: 'additionalOptions',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				displayOptions: { show: { resource: ['template'], operation: ['getAll'] } },
				options: [
					{
						displayName: 'Status',
						name: 'templateStatus',
						type: 'options',
						options: [
							{ name: 'Active', value: 'active' },
							{ name: 'Archived', value: 'archived' },
							{ name: 'Draft', value: 'draft' },
						],
						default: 'active',
						description: 'Which templates to list',
					},
				],
			},
		],
	};

	methods = {
		loadOptions: { getTemplates },
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;
				const options = this.getNodeParameter('additionalOptions', i, {}) as {
					sessionName?: string;
					outputBinaryPropertyName?: string;
					includeCertificate?: boolean;
					templateStatus?: string;
				};
				const sessionName = (options.sessionName ?? '').trim();

				if (resource === 'template' && operation === 'getAll') {
					const response = await airsignApiRequest.call(this, 'GET', '/api/v1/Templates', undefined, {
						status: options.templateStatus || 'active',
						limit: this.getNodeParameter('limit', i) as number,
					});
					for (const t of (response?.templates ?? []) as IDataObject[]) {
						returnData.push({ json: t, pairedItem: { item: i } });
					}
					continue;
				}

				if (resource !== 'session') {
					throw new NodeOperationError(this.getNode(), `Unsupported resource "${resource}"`, {
						itemIndex: i,
					});
				}

				if (operation === 'sendFromTemplate') {
					const body: IDataObject = {
						templateId: this.getNodeParameter('templateId', i) as string,
						sendImmediately: this.getNodeParameter('sendImmediately', i) as boolean,
					};
					if (sessionName) body.name = sessionName;
					const recipients = recipientsFrom(this.getNodeParameter('recipients', i, {}) as IDataObject);
					if (recipients.length) body.recipients = recipients;
					const variables = variablesFrom(this.getNodeParameter('variables', i, {}) as IDataObject);
					if (Object.keys(variables).length) body.variableValues = variables;
					const response = await airsignApiRequest.call(this, 'POST', '/api/v1/SessionFromTemplate', body);
					returnData.push({ json: response as IDataObject, pairedItem: { item: i } });
					continue;
				}

				if (operation === 'createFromPdf') {
					const binaryPropertyName = this.getNodeParameter('binaryPropertyName', i) as string;
					const binary = this.helpers.assertBinaryData(i, binaryPropertyName);
					const buffer = await this.helpers.getBinaryDataBuffer(i, binaryPropertyName);
					if (buffer.length > MAX_PDF_BYTES) {
						throw new NodeOperationError(this.getNode(), 'The PDF is larger than 7MB, the most AirSign accepts.', {
							itemIndex: i,
						});
					}
					const recipients = recipientsFrom(this.getNodeParameter('recipients', i, {}) as IDataObject);
					if (!recipients.length) {
						throw new NodeOperationError(this.getNode(), 'Add at least one recipient.', { itemIndex: i });
					}
					const fileName = binary.fileName || 'document.pdf';
					const upload = await airsignApiRequest.call(this, 'POST', '/api/v1/File', {
						fileName,
						data: buffer.toString('base64'),
					});
					const name = sessionName || fileName.replace(/\.pdf$/i, '');
					let body: IDataObject;
					try {
						body = pdfSessionBody({
							name,
							upload: upload as unknown as UploadedPdfInfo,
							recipients,
							placement: this.getNodeParameter('signaturePlacement', i) as SignaturePlacement,
							anchorText: this.getNodeParameter('anchorText', i, '') as string,
							sendImmediately: this.getNodeParameter('sendImmediately', i) as boolean,
						});
					} catch (error) {
						throw new NodeOperationError(this.getNode(), (error as Error).message, { itemIndex: i });
					}
					const response = await airsignApiRequest.call(this, 'POST', '/api/v1/Session', body);
					returnData.push({ json: response as IDataObject, pairedItem: { item: i } });
					continue;
				}

				const sessionId = encodeURIComponent((this.getNodeParameter('sessionId', i) as string).trim());

				if (operation === 'get') {
					const response = await airsignApiRequest.call(this, 'GET', `/api/v1/Session/${sessionId}`);
					returnData.push({ json: response as IDataObject, pairedItem: { item: i } });
					continue;
				}

				if (operation === 'downloadSignedPdf') {
					const field = options.outputBinaryPropertyName || 'data';
					const response = await airsignApiRequest.call(
						this,
						'GET',
						`/api/v1/Session/${sessionId}/Documents`,
					);
					const documents = (response?.documents ?? []) as unknown as Array<{
						fileId: string;
						fileName: string;
						url: string;
					}>;
					for (const doc of documents) {
						// Pre-signed storage URL: fetched without the AirSign credentials.
						const data = (await this.helpers.httpRequest({
							method: 'GET',
							url: doc.url,
							encoding: 'arraybuffer',
							json: false,
						})) as ArrayBuffer;
						const fileName = doc.fileName || `${doc.fileId}.pdf`;
						returnData.push({
							json: { sessionId: response.sessionId, sessionStatus: response.sessionStatus, fileId: doc.fileId, fileName },
							binary: {
								[field]: await this.helpers.prepareBinaryData(Buffer.from(data), fileName, 'application/pdf'),
							},
							pairedItem: { item: i },
						});
					}
					if (options.includeCertificate) {
						let certificate: ArrayBuffer;
						try {
							certificate = (await this.helpers.httpRequestWithAuthentication.call(
								this,
								credentialTypeOf.call(this),
								{
									method: 'GET',
									url: `${AIRSIGN_API_BASE}/api/v1/Session/${sessionId}/Certificate`,
									encoding: 'arraybuffer',
									json: false,
								},
							)) as ArrayBuffer;
						} catch (error) {
							throw new NodeApiError(this.getNode(), error as JsonObject, {
								message: describeAirSignError(error),
								itemIndex: i,
							});
						}
						const fileName = `certificate-${decodeURIComponent(sessionId)}.pdf`;
						returnData.push({
							json: { sessionId: decodeURIComponent(sessionId), fileName, certificate: true },
							binary: {
								[field]: await this.helpers.prepareBinaryData(Buffer.from(certificate), fileName, 'application/pdf'),
							},
							pairedItem: { item: i },
						});
					}
					continue;
				}

				throw new NodeOperationError(this.getNode(), `Unsupported operation "${operation}"`, { itemIndex: i });
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}
				// Keeps the AirSign message and description of NodeApiErrors; NodeOperationErrors pass through.
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}

		return [returnData];
	}
}
