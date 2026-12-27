// Unit tests for the AirSign n8n nodes. The AirSign API is mocked: every
// authenticated request goes through a fake helpers.httpRequestWithAuthentication.
// Run with `npm test` (builds first, then `node --test test/`).
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const { AirSign } = require('../dist/nodes/AirSign/AirSign.node.js');
const { AirSignTrigger } = require('../dist/nodes/AirSignTrigger/AirSignTrigger.node.js');
const G = require('../dist/nodes/AirSign/GenericFunctions.js');
const { AirSignClientCredentialsOAuth2Api } = require('../dist/credentials/AirSignClientCredentialsOAuth2Api.credentials.js');
const { AirSignOAuth2Api } = require('../dist/credentials/AirSignOAuth2Api.credentials.js');

/** Fake IExecuteFunctions. `routes` maps "METHOD path" to a response (or a function of the options). */
function makeContext({ params, routes = {}, items = [{ json: {} }], binary, downloads = {} }) {
	const calls = [];
	const ctx = {
		calls,
		getInputData: () => items,
		getNodeParameter: (name, _i, fallback) => (name in params ? params[name] : fallback),
		getNode: () => ({ name: 'AirSign', type: 'n8n-nodes-airsign.airSign', typeVersion: 1, parameters: {} }),
		continueOnFail: () => false,
		helpers: {
			httpRequestWithAuthentication: async function (credentialType, options) {
				const path = options.url.replace(G.AIRSIGN_API_BASE, '');
				calls.push({ credentialType, method: options.method, path, body: options.body, qs: options.qs });
				const key = `${options.method} ${path}`;
				if (!(key in routes)) throw Object.assign(new Error(`unexpected ${key}`), { httpCode: '404' });
				const r = routes[key];
				return typeof r === 'function' ? r(options) : r;
			},
			httpRequest: async (options) => {
				calls.push({ credentialType: null, method: options.method, path: options.url });
				return downloads[options.url];
			},
			assertBinaryData: () => binary,
			getBinaryDataBuffer: async () => binary.buffer,
			prepareBinaryData: async (buffer, fileName, mimeType) => ({ fileName, mimeType, size: buffer.length }),
			returnJsonArray: (arr) => arr.map((json) => ({ json })),
		},
	};
	return ctx;
}

describe('credentials', () => {
	test('client credentials grant against /oidc/token with scope api:all', () => {
		const c = new AirSignClientCredentialsOAuth2Api();
		const byName = Object.fromEntries(c.properties.map((p) => [p.name, p.default]));
		assert.deepEqual(c.extends, ['oAuth2Api']);
		assert.equal(byName.grantType, 'clientCredentials');
		assert.equal(byName.accessTokenUrl, 'https://api.airsign.com.au/oidc/token');
		assert.equal(byName.scope, 'api:all');
		assert.equal(byName.authentication, 'header'); // HTTP Basic client auth, as /oidc/token expects
		assert.equal(c.test.request.url, '/api/v1/Me');
	});

	test('OAuth2 uses PKCE against the AirSign authorization server', () => {
		const c = new AirSignOAuth2Api();
		const byName = Object.fromEntries(c.properties.map((p) => [p.name, p.default]));
		assert.equal(byName.grantType, 'pkce');
		assert.equal(byName.authUrl, 'https://api.airsign.com.au/auth/oauth2/authorize');
		assert.equal(byName.accessTokenUrl, 'https://api.airsign.com.au/auth/oauth2/token');
		assert.match(byName.scope, /write:sessions/);
		assert.match(byName.scope, /offline_access/);
	});
});

describe('AirSign node', () => {
	const node = new AirSign();

	test('Send From Template posts recipients, variables and sendImmediately', async () => {
		const ctx = makeContext({
			params: {
				authentication: 'clientCredentials',
				resource: 'session',
				operation: 'sendFromTemplate',
				templateId: 'tpl-1',
				additionalOptions: { sessionName: ' Offer - Jane ' },
				recipients: { recipient: [{ name: 'Jane Smith', email: 'jane@example.com', signingOrder: 0 }] },
				variables: { variable: [{ key: 'start_date', value: '2027-01-04' }, { key: ' ', value: 'x' }] },
				sendImmediately: true,
			},
			routes: { 'POST /api/v1/SessionFromTemplate': { sessionId: 's-1', status: 'pending' } },
		});
		const [out] = await node.execute.call(ctx);
		assert.equal(out[0].json.sessionId, 's-1');
		const call = ctx.calls[0];
		assert.equal(call.credentialType, 'airSignClientCredentialsOAuth2Api');
		assert.deepEqual(call.body, {
			templateId: 'tpl-1',
			sendImmediately: true,
			name: 'Offer - Jane',
			recipients: [{ name: 'Jane Smith', email: 'jane@example.com' }],
			variableValues: { start_date: '2027-01-04' },
		});
	});

	test('Send From Template with OAuth2 and no recipients keeps the template recipients', async () => {
		const ctx = makeContext({
			params: {
				authentication: 'oAuth2',
				resource: 'session',
				operation: 'sendFromTemplate',
				templateId: 'tpl-2',
				sendImmediately: false,
			},
			routes: { 'POST /api/v1/SessionFromTemplate': { sessionId: 's-2', status: 'draft', draftUrl: 'https://app/x' } },
		});
		const [out] = await node.execute.call(ctx);
		assert.equal(out[0].json.draftUrl, 'https://app/x');
		assert.equal(ctx.calls[0].credentialType, 'airSignOAuth2Api');
		assert.deepEqual(ctx.calls[0].body, { templateId: 'tpl-2', sendImmediately: false });
	});

	test('Create From PDF uploads the file, then adds a signature per signer on the last page', async () => {
		const pdf = Buffer.from('%PDF-1.7 test');
		const ctx = makeContext({
			params: {
				resource: 'session',
				operation: 'createFromPdf',
				binaryPropertyName: 'data',
				recipients: {
					recipient: [
						{ name: 'A One', email: 'a@example.com' },
						{ name: 'B Two', email: 'b@example.com', signingOrder: 2 },
					],
				},
				signaturePlacement: 'auto',
				sendImmediately: false,
			},
			binary: { fileName: 'Supplier Terms.pdf', buffer: pdf },
			routes: {
				'POST /api/v1/File': {
					fileId: 'f-1',
					pageCount: 2,
					pages: [
						{ pageNumber: 1, width: 595.28, height: 841.89 },
						{ pageNumber: 2, width: 595.28, height: 841.89 },
					],
					hasSignatureField: false,
				},
				'POST /api/v1/Session': (o) => ({ sessionId: 's-3', status: 'draft', echo: o.body }),
			},
		});
		const [out] = await node.execute.call(ctx);
		const [upload, create] = ctx.calls;
		assert.deepEqual(upload.body, { fileName: 'Supplier Terms.pdf', data: pdf.toString('base64') });
		assert.equal(create.body.name, 'Supplier Terms');
		assert.equal(create.body.sendImmediately, false);
		assert.deepEqual(create.body.recipients, [
			{ key: 'signer1', name: 'A One', email: 'a@example.com' },
			{ key: 'signer2', name: 'B Two', email: 'b@example.com', signingOrder: 2 },
		]);
		const fields = create.body.files[0].fields;
		assert.equal(create.body.files[0].type, 'uploadedPdf');
		assert.equal(create.body.files[0].fileId, 'f-1');
		assert.equal(fields.length, 2);
		assert.deepEqual(
			fields.map((f) => [f.fieldType, f.recipient, f.page]),
			[
				['signature', 'signer1', 2],
				['signature', 'signer2', 2],
			],
		);
		assert.ok(fields[1].x > fields[0].x);
		assert.equal(out[0].json.sessionId, 's-3');
	});

	test('Create From PDF adds nothing when the PDF already has a signature field', async () => {
		const ctx = makeContext({
			params: {
				resource: 'session',
				operation: 'createFromPdf',
				binaryPropertyName: 'data',
				recipients: { recipient: [{ name: 'A', email: 'a@example.com' }] },
				signaturePlacement: 'auto',
				sendImmediately: true,
				additionalOptions: { sessionName: ' Lease ' },
			},
			binary: { fileName: 'lease.pdf', buffer: Buffer.from('%PDF') },
			routes: {
				'POST /api/v1/File': { fileId: 'f-2', pageCount: 1, hasSignatureField: true },
				'POST /api/v1/Session': { sessionId: 's-4' },
			},
		});
		await node.execute.call(ctx);
		assert.equal(ctx.calls[1].body.files[0].fields, undefined);
		assert.equal(ctx.calls[1].body.name, 'Lease');
	});

	test('Create From PDF anchors one signature per signer to successive occurrences', () => {
		const fields = G.signatureFieldsFor({ fileId: 'f' }, ['signer1', 'signer2'], 'anchor', ' Signature ');
		assert.deepEqual(
			fields.map((f) => [f.recipient, f.anchor, f.placement, f.anchorOccurrence]),
			[
				['signer1', 'Signature', 'below', 1],
				['signer2', 'Signature', 'below', 2],
			],
		);
		assert.throws(() => G.signatureFieldsFor({ fileId: 'f' }, ['signer1'], 'anchor', '  '), /anchor text/);
		assert.deepEqual(G.signatureFieldsFor({ fileId: 'f' }, ['signer1'], 'none'), []);
	});

	test('Create From PDF rejects files over 7MB and missing recipients before calling AirSign', async () => {
		const big = makeContext({
			params: { resource: 'session', operation: 'createFromPdf', binaryPropertyName: 'data', recipients: {} },
			binary: { fileName: 'big.pdf', buffer: Buffer.alloc(G.MAX_PDF_BYTES + 1) },
		});
		await assert.rejects(node.execute.call(big), /7MB/);
		const none = makeContext({
			params: { resource: 'session', operation: 'createFromPdf', binaryPropertyName: 'data', recipients: {} },
			binary: { fileName: 'a.pdf', buffer: Buffer.from('%PDF') },
		});
		await assert.rejects(node.execute.call(none), /at least one recipient/);
		assert.equal(big.calls.length + none.calls.length, 0);
	});

	test('Get returns the session', async () => {
		const ctx = makeContext({
			params: { resource: 'session', operation: 'get', sessionId: ' s-5 ' },
			routes: { 'GET /api/v1/Session/s-5': { sessionId: 's-5', status: 'completed' } },
		});
		const [out] = await node.execute.call(ctx);
		assert.equal(out[0].json.status, 'completed');
	});

	test('Download Signed PDF returns one binary item per document (pre-signed URL fetched without credentials)', async () => {
		const ctx = makeContext({
			params: {
				resource: 'session',
				operation: 'downloadSignedPdf',
				sessionId: 's-6',
				additionalOptions: { outputBinaryPropertyName: 'pdf', includeCertificate: true },
				authentication: 'clientCredentials',
			},
			routes: {
				'GET /api/v1/Session/s-6/Documents': {
					sessionId: 's-6',
					sessionStatus: 'completedAndGenerated',
					documents: [
						{ fileId: 'd1', fileName: 'signed-a.pdf', url: 'https://storage.example/a?sig=1' },
						{ fileId: 'd2', fileName: 'signed-b.pdf', url: 'https://storage.example/b?sig=2' },
					],
					expiresInSeconds: 36000,
				},
				'GET /api/v1/Session/s-6/Certificate': new Uint8Array([1, 2, 3]).buffer,
			},
			downloads: {
				'https://storage.example/a?sig=1': new Uint8Array([37, 80, 68, 70]).buffer,
				'https://storage.example/b?sig=2': new Uint8Array([37, 80, 68, 70, 45]).buffer,
			},
		});
		const [out] = await node.execute.call(ctx);
		assert.equal(out.length, 3);
		assert.deepEqual(out.map((o) => o.binary.pdf.fileName), ['signed-a.pdf', 'signed-b.pdf', 'certificate-s-6.pdf']);
		assert.equal(out[1].binary.pdf.size, 5);
		assert.equal(out[2].json.certificate, true);
		const storageCalls = ctx.calls.filter((c) => c.path.startsWith('https://storage.example'));
		assert.equal(storageCalls.length, 2);
		assert.ok(storageCalls.every((c) => c.credentialType === null));
	});

	test('Template Get Many returns one item per template', async () => {
		const ctx = makeContext({
			params: { resource: 'template', operation: 'getAll', additionalOptions: { templateStatus: 'draft' }, limit: 10 },
			routes: {
				'GET /api/v1/Templates': (o) => {
					assert.deepEqual(o.qs, { status: 'draft', limit: 10 });
					return { templates: [{ templateId: 't1', name: 'NDA' }, { templateId: 't2', name: 'Lease' }] };
				},
			},
		});
		const [out] = await node.execute.call(ctx);
		assert.deepEqual(out.map((o) => o.json.templateId), ['t1', 't2']);
	});

	test('template dropdown is sorted by name', async () => {
		const ctx = makeContext({
			params: {},
			routes: { 'GET /api/v1/Templates': { templates: [{ templateId: 'b', name: 'Zeta' }, { templateId: 'a', name: 'Alpha' }] } },
		});
		const options = await node.methods.loadOptions.getTemplates.call(ctx);
		assert.deepEqual(options, [
			{ name: 'Alpha', value: 'a' },
			{ name: 'Zeta', value: 'b' },
		]);
	});

	test('API errors become readable NodeApiErrors; a 403 explains the plan requirement', async () => {
		const err = Object.assign(new Error('Request failed'), {
			response: { status: 403, body: { error: 'Insufficient scope' } },
		});
		assert.match(G.describeAirSignError(err), /403.*Insufficient scope.*paid AirSign plan/);
		const ctx = makeContext({
			params: { resource: 'session', operation: 'get', sessionId: 'missing' },
		});
		await assert.rejects(node.execute.call(ctx), (e) => e.constructor.name === 'NodeOperationError' && /AirSign API error/.test(e.message));
	});

	test('continueOnFail returns the error as an item', async () => {
		const ctx = makeContext({ params: { resource: 'session', operation: 'get', sessionId: 'missing' } });
		ctx.continueOnFail = () => true;
		const [out] = await node.execute.call(ctx);
		assert.match(out[0].json.error, /AirSign API error/);
	});
});

describe('AirSign Trigger', () => {
	const trigger = new AirSignTrigger();
	const SECRET = 'whsec_test';

	function hookContext(routes) {
		const ctx = makeContext({ params: { events: ['session.completed', 'session.declined'] }, routes });
		const staticData = {};
		Object.assign(ctx, {
			staticData,
			getWorkflowStaticData: () => staticData,
			getNodeWebhookUrl: () => 'https://n8n.example.com/webhook/abc/webhook',
			getWorkflow: () => ({ id: 'wf-1' }),
			logger: { warn: (m) => ctx.calls.push({ warn: m }) },
		});
		return ctx;
	}

	/** The header AirSign sends (libs/services/webhook.service.ts generateWebhookHeaders). */
	function sign(raw, secret = SECRET, timestamp = Math.floor(Date.now() / 1000)) {
		return `t=${timestamp},v1=${createHmac('sha256', secret).update(`${timestamp}.${raw}`).digest('hex')}`;
	}

	/** A delivery arriving at the webhook. `signature` null sends no header. */
	function deliveryContext(body, { signature, secret = SECRET, raw = JSON.stringify(body), lazyBody = false } = {}) {
		const ctx = hookContext({});
		if (secret) ctx.staticData.webhookSecret = secret;
		const request = {
			rawBody: lazyBody ? undefined : Buffer.from(raw),
			readRawBody: async () => {
				request.rawBody = Buffer.from(raw);
			},
		};
		const header = signature === undefined ? sign(raw) : signature;
		ctx.response = {};
		const response = {
			status: (code) => ((ctx.response.status = code), response),
			json: (value) => ((ctx.response.body = value), response),
		};
		Object.assign(ctx, {
			getBodyData: () => body,
			getHeaderData: () => (header === null ? {} : { 'x-airsign-signature': header }),
			getRequestObject: () => request,
			getResponseObject: () => response,
		});
		return ctx;
	}

	const delivery = {
		id: 'evt_1',
		type: 'session.completed',
		apiVersion: '2024-01',
		createdAt: '2026-11-17T10:00:00.000Z',
		data: {
			object: 'session',
			id: 'sess-9',
			organisationId: 'org-1',
			attributes: { name: 'NDA – Zoë', status: 'completedAndGenerated' },
		},
	};

	test('activating subscribes and keeps the signing secret; deactivating unsubscribes and forgets it', async () => {
		const ctx = hookContext({
			'POST /api/v1/Integration/n8n/Subscribe': { id: 'wh-1', secret: SECRET },
			'DELETE /api/v1/Integration/n8n/Unsubscribe/wh-1': '',
		});
		const m = trigger.webhookMethods.default;
		assert.equal(await m.checkExists.call(ctx), false);
		assert.equal(await m.create.call(ctx), true);
		assert.deepEqual(ctx.staticData, { webhookId: 'wh-1', webhookSecret: SECRET });
		assert.equal(await m.checkExists.call(ctx), true);
		const sub = ctx.calls[0];
		assert.equal(sub.credentialType, 'airSignClientCredentialsOAuth2Api');
		assert.deepEqual(sub.body, {
			hookUrl: 'https://n8n.example.com/webhook/abc/webhook',
			events: ['session.completed', 'session.declined'],
			subscriptionKey: 'n8n:wf-1:AirSign',
		});
		assert.equal(await m.delete.call(ctx), true);
		assert.equal(ctx.calls[1].path, '/api/v1/Integration/n8n/Unsubscribe/wh-1');
		assert.deepEqual(ctx.staticData, {});
	});

	test('a subscription made by 0.1.0 (no secret) is replaced', async () => {
		const ctx = hookContext({
			'POST /api/v1/Integration/n8n/Subscribe': { id: 'wh-2', secret: SECRET },
			'DELETE /api/v1/Integration/n8n/Unsubscribe/wh-old': '',
		});
		ctx.staticData.webhookId = 'wh-old';
		const m = trigger.webhookMethods.default;
		assert.equal(await m.checkExists.call(ctx), false);
		assert.equal(await m.create.call(ctx), true);
		assert.deepEqual(ctx.calls.map((c) => c.method), ['DELETE', 'POST']);
		assert.deepEqual(ctx.staticData, { webhookId: 'wh-2', webhookSecret: SECRET });
	});

	test('activating fails, and removes the webhook, when AirSign returns no secret', async () => {
		const ctx = hookContext({
			'POST /api/v1/Integration/n8n/Subscribe': { id: 'wh-3' },
			'DELETE /api/v1/Integration/n8n/Unsubscribe/wh-3': '',
		});
		await assert.rejects(trigger.webhookMethods.default.create.call(ctx), /signing secret/);
		assert.equal(ctx.calls[1].path, '/api/v1/Integration/n8n/Unsubscribe/wh-3');
		assert.deepEqual(ctx.staticData, {});
	});

	test('deactivating still succeeds when AirSign already removed the webhook', async () => {
		const ctx = hookContext({});
		ctx.staticData.webhookId = 'gone';
		assert.equal(await trigger.webhookMethods.default.delete.call(ctx), true);
		assert.ok(ctx.calls.some((c) => c.warn && /gone/.test(c.warn)));
	});

	test('a signed delivery is flattened into one item; other event types are ignored', async () => {
		for (const lazyBody of [false, true]) {
			const res = await trigger.webhook.call(deliveryContext(delivery, { lazyBody }));
			assert.deepEqual(res.workflowData[0][0].json, {
				eventId: 'evt_1',
				event: 'session.completed',
				createdAt: '2026-11-17T10:00:00.000Z',
				object: 'session',
				sessionId: 'sess-9',
				organisationId: 'org-1',
				name: 'NDA – Zoë',
				status: 'completedAndGenerated',
			});
		}
		assert.deepEqual(await trigger.webhook.call(deliveryContext({ ...delivery, type: 'session.created' })), {});
	});

	test('unsigned, forged, altered and replayed deliveries get a 401 and never start the workflow', async () => {
		const raw = JSON.stringify(delivery);
		const now = Math.floor(Date.now() / 1000);
		const refused = {
			'no signature': { signature: null },
			'wrong secret': { signature: sign(raw, 'whsec_other') },
			'body changed after signing': { signature: sign(raw.replace('sess-9', 'sess-1')) },
			'older than 5 minutes': { signature: sign(raw, SECRET, now - 301) },
			'timestamp swapped': { signature: sign(raw, SECRET, now - 301).replace(/^t=\d+/, `t=${now}`) },
			'dated in the future': { signature: sign(raw, SECRET, now + 330) },
			'malformed header': { signature: 'v1=abc' },
			'no stored secret': { secret: null },
			'signed with an empty secret': { secret: null, signature: sign(raw, '') },
		};
		for (const [name, options] of Object.entries(refused)) {
			const ctx = deliveryContext(delivery, options);
			assert.deepEqual(await trigger.webhook.call(ctx), { noWebhookResponse: true }, name);
			assert.equal(ctx.response.status, 401, name);
		}
	});
});

describe('README', () => {
	test('example workflows only use nodes, operations and parameters that exist', () => {
		const readme = readFileSync(join(__dirname, '..', 'README.md'), 'utf8');
		const examples = [...readme.matchAll(/```json\r?\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));
		assert.equal(examples.length, 2);
		const types = {
			'n8n-nodes-airsign.airSign': new AirSign().description,
			'n8n-nodes-airsign.airSignTrigger': new AirSignTrigger().description,
		};
		for (const { nodes, connections } of examples) {
			const names = nodes.map((n) => n.name);
			for (const [from, { main }] of Object.entries(connections)) {
				assert.ok(names.includes(from));
				for (const { node } of main.flat()) assert.ok(names.includes(node));
			}
			const ours = nodes.filter((n) => types[n.type]);
			assert.ok(ours.length);
			for (const n of ours) {
				const { properties } = types[n.type];
				for (const [key, value] of Object.entries(n.parameters)) {
					const matches = properties.filter((p) => p.name === key);
					assert.ok(matches.length, `${n.name}: ${key}`);
					if (key === 'operation') assert.ok(matches.some((p) => p.options.some((o) => o.value === value)));
					if (key === 'events') for (const e of value) assert.ok(matches[0].options.some((o) => o.value === e), e);
				}
			}
		}
	});
});
