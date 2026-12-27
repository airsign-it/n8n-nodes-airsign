// Live test against the AirSign API. DEMO ORG ONLY. Skipped unless both env vars are set:
//   AIRSIGN_CLIENT_ID=... AIRSIGN_CLIENT_SECRET=... node --test test/live.test.js
// The API client must belong to the demo org "AirSign Directory Review (demo)"; the first
// check refuses to continue otherwise. Sessions are created as drafts (never sent) and
// archived again; the test webhook subscription is removed at the end.
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { AirSign } = require('../dist/nodes/AirSign/AirSign.node.js');
const { AirSignTrigger } = require('../dist/nodes/AirSignTrigger/AirSignTrigger.node.js');

const DEMO_ORG_NAME = 'AirSign Directory Review (demo)';
// /api/v1/Me only fills organisationName for user tokens; API-client tokens get a fallback name, so check the id.
const DEMO_ORG_ID = '39f35c53-b4a6-452b-bfd1-2fae41976ae6';
const BASE = process.env.AIRSIGN_API_BASE_URL || 'https://api.airsign.com.au';
const clientId = process.env.AIRSIGN_CLIENT_ID;
const clientSecret = process.env.AIRSIGN_CLIENT_SECRET;
const live = clientId && clientSecret ? describe : describe.skip;

let token;
async function getToken() {
	const res = await fetch(`${BASE}/oidc/token`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/x-www-form-urlencoded',
			Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
		},
		body: 'grant_type=client_credentials&scope=api%3Aall',
	});
	assert.equal(res.status, 200, 'token request failed');
	return (await res.json()).access_token;
}

/** Real HTTP in place of n8n's helpers (n8n would add the same Bearer token). */
async function request(options, withAuth) {
	const url = new URL(options.url.startsWith('http') ? options.url : `${BASE}${options.url}`);
	for (const [k, v] of Object.entries(options.qs ?? {})) url.searchParams.set(k, String(v));
	const res = await fetch(url, {
		method: options.method,
		headers: {
			...(withAuth ? { Authorization: `Bearer ${token}` } : {}),
			...(options.body ? { 'Content-Type': 'application/json' } : {}),
		},
		body: options.body ? JSON.stringify(options.body) : undefined,
	});
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		throw Object.assign(new Error(`HTTP ${res.status}`), { response: { status: res.status, body } });
	}
	if (options.encoding === 'arraybuffer') return res.arrayBuffer();
	const text = await res.text();
	return text ? JSON.parse(text) : {};
}

function context(params) {
	const staticData = {};
	return {
		staticData,
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name, _i, fallback) => (name in params ? params[name] : fallback),
		getNode: () => ({ name: 'AirSign live test', type: 'n8n-nodes-airsign.airSign', typeVersion: 1, parameters: {} }),
		continueOnFail: () => false,
		getWorkflowStaticData: () => staticData,
		getNodeWebhookUrl: () => 'https://example.com/airsign-n8n-live-test',
		getWorkflow: () => ({ id: 'live-test' }),
		logger: { warn: console.warn },
		helpers: {
			httpRequestWithAuthentication: (_cred, options) => request(options, true),
			httpRequest: (options) => request(options, false),
		},
	};
}

live('AirSign n8n nodes, live (demo org only)', () => {
	const node = new AirSign();
	let draftId;

	before(async () => {
		token = await getToken();
		const me = await request({ method: 'GET', url: '/api/v1/Me' }, true);
		if (me?.organisationId !== DEMO_ORG_ID) {
			throw new Error(`Refusing to run: the API client belongs to org ${me?.organisationId} ("${me?.organisationName}"), not the demo org ${DEMO_ORG_NAME}.`);
		}
	});

	after(async () => {
		if (draftId) await request({ method: 'DELETE', url: `/api/v1/Session/${draftId}` }, true);
	});

	test('lists templates and creates a draft session from one', async () => {
		const [templates] = await node.execute.call(
			context({ resource: 'template', operation: 'getAll', limit: 50 }),
		);
		// The list's hasVariables is always false, so check each template's details for required variables.
		let template;
		for (const t of templates.map((x) => x.json)) {
			const detail = await request({ method: 'GET', url: `/api/v1/Template/${t.templateId}` }, true);
			if (!(detail.variables ?? []).some((v) => v.required)) { template = t; break; }
		}
		if (!template) return console.warn('No active template without variables in the demo org; skipped.');
		const [created] = await node.execute.call(
			context({
				resource: 'session',
				operation: 'sendFromTemplate',
				templateId: template.templateId,
				additionalOptions: { sessionName: 'n8n live test (draft)' },
				sendImmediately: false,
			}),
		);
		draftId = created[0].json.sessionId;
		const [got] = await node.execute.call(context({ resource: 'session', operation: 'get', sessionId: draftId }));
		assert.equal(got[0].json.status, 'draft');
	});

	test('trigger subscribes and unsubscribes on /Integration/n8n', async () => {
		const trigger = new AirSignTrigger();
		const ctx = context({ events: ['session.completed'] });
		assert.equal(await trigger.webhookMethods.default.create.call(ctx), true);
		assert.ok(ctx.staticData.webhookId);
		assert.match(ctx.staticData.webhookSecret, /^whsec_/);
		assert.equal(await trigger.webhookMethods.default.delete.call(ctx), true);
	});
});
