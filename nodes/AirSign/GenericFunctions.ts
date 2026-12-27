import { createHmac, timingSafeEqual } from 'node:crypto';

import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	INodePropertyOptions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';

export const AIRSIGN_API_BASE = 'https://api.airsign.com.au';

/** Largest PDF the Upload File endpoint accepts (7MB decoded). */
export const MAX_PDF_BYTES = 7 * 1024 * 1024;

type AirSignContext = IExecuteFunctions | ILoadOptionsFunctions | IHookFunctions;

/** The credential a node uses, from its Authentication parameter. */
export function credentialTypeOf(this: AirSignContext): string {
	let authentication = 'clientCredentials';
	try {
		authentication = this.getNodeParameter('authentication', 0, 'clientCredentials') as string;
	} catch {
		// Nodes without an Authentication parameter (the trigger) use the API client.
	}
	return authentication === 'oAuth2' ? 'airSignOAuth2Api' : 'airSignClientCredentialsOAuth2Api';
}

/** Authenticated call to the AirSign REST API. */
export async function airsignApiRequest(
	this: AirSignContext,
	method: IHttpRequestMethods,
	path: string,
	body?: IDataObject,
	qs?: IDataObject,
): Promise<IDataObject> {
	const options: IHttpRequestOptions = {
		method,
		url: `${AIRSIGN_API_BASE}${path}`,
		headers: { Accept: 'application/json', 'User-Agent': 'AirSign-n8n/1.0' },
		json: true,
	};
	if (body !== undefined) options.body = body;
	if (qs !== undefined) options.qs = qs;
	try {
		return (await this.helpers.httpRequestWithAuthentication.call(
			this,
			credentialTypeOf.call(this),
			options,
		)) as IDataObject;
	} catch (error) {
		throw new NodeApiError(this.getNode(), error as JsonObject, {
			message: describeAirSignError(error),
		});
	}
}

/** Turns an AirSign error body ({ message, error }) into one readable line. */
export function describeAirSignError(error: unknown): string {
	const e = error as {
		message?: string;
		description?: string;
		httpCode?: string;
		response?: { status?: number; body?: unknown; data?: unknown };
		cause?: { response?: { status?: number; body?: unknown; data?: unknown } };
	};
	const response = e?.response ?? e?.cause?.response;
	const raw = (response?.body ?? response?.data) as { message?: string; error?: string } | undefined;
	const status = response?.status ?? e?.httpCode;
	const detail = raw?.message || raw?.error || e?.description || e?.message || 'Unknown error';
	if (String(status) === '403' && /scope|api access|plan/i.test(detail)) {
		return `AirSign refused the request (403): ${detail}. API access needs a paid AirSign plan (Starter and up).`;
	}
	return status ? `AirSign API error ${status}: ${detail}` : `AirSign API error: ${detail}`;
}

/** Active templates for the template dropdown. */
export async function getTemplates(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const response = await airsignApiRequest.call(this, 'GET', '/api/v1/Templates', undefined, {
		status: 'active',
		limit: 100,
	});
	const templates = (response?.templates ?? []) as unknown as Array<{ templateId: string; name: string }>;
	return templates
		.map((t) => ({ name: t.name, value: t.templateId }))
		.sort((a, b) => a.name.localeCompare(b.name));
}

export interface RecipientInput {
	name: string;
	email: string;
	signingOrder?: number;
}

/** fixedCollection { recipient: [...] } -> clean recipient list. */
export function recipientsFrom(collection: IDataObject | undefined): RecipientInput[] {
	const list = ((collection?.recipient as IDataObject[] | undefined) ?? []).map((r) => {
		const out: RecipientInput = {
			name: String(r.name ?? '').trim(),
			email: String(r.email ?? '').trim(),
		};
		const order = Number(r.signingOrder);
		if (Number.isFinite(order) && order > 0) out.signingOrder = order;
		return out;
	});
	return list;
}

/** fixedCollection { variable: [{ key, value }] } -> { key: value }. */
export function variablesFrom(collection: IDataObject | undefined): IDataObject {
	const out: IDataObject = {};
	for (const v of (collection?.variable as IDataObject[] | undefined) ?? []) {
		const key = String(v.key ?? '').trim();
		if (key) out[key] = v.value ?? '';
	}
	return out;
}

export interface UploadedPdfInfo {
	fileId: string;
	pageCount?: number;
	pages?: Array<{ pageNumber: number; width: number; height: number }>;
	hasSignatureField?: boolean;
}

export type SignaturePlacement = 'auto' | 'anchor' | 'none';

/**
 * Signature fields to add to an uploaded PDF so every signer can sign.
 * - auto: only when the PDF has no signature field of its own; one signature per signer
 *   along the bottom of the last page (three per row).
 * - anchor: one signature per signer below the Nth occurrence of the anchor text
 *   (signer 1 -> 1st occurrence, signer 2 -> 2nd, ...).
 * - none: rely on the PDF's own fields.
 */
export function signatureFieldsFor(
	upload: UploadedPdfInfo,
	recipientKeys: string[],
	placement: SignaturePlacement,
	anchorText = '',
): IDataObject[] {
	if (placement === 'none') return [];
	if (placement === 'anchor') {
		const anchor = anchorText.trim();
		if (!anchor) throw new Error('Enter the anchor text to place signatures below.');
		return recipientKeys.map((key, i) => ({
			fieldType: 'signature',
			recipient: key,
			name: `signature_${key}`,
			anchor,
			placement: 'below',
			anchorOccurrence: i + 1,
		}));
	}
	if (upload.hasSignatureField) return [];
	const pages = upload.pages ?? [];
	const last = pages.length ? pages[pages.length - 1] : undefined;
	const page = last?.pageNumber ?? upload.pageCount ?? 1;
	const height = last?.height ?? 842;
	return recipientKeys.map((key, i) => ({
		fieldType: 'signature',
		recipient: key,
		name: `signature_${key}`,
		page,
		x: 40 + (i % 3) * 180,
		y: Math.max(20, height - 90 - Math.floor(i / 3) * 70),
		w: 150,
		h: 50,
	}));
}

/** Body for POST /api/v1/Session from an uploaded PDF. */
export function pdfSessionBody(params: {
	name: string;
	upload: UploadedPdfInfo;
	recipients: RecipientInput[];
	placement: SignaturePlacement;
	anchorText?: string;
	sendImmediately: boolean;
}): IDataObject {
	const recipients = params.recipients.map((r, i) => ({
		key: `signer${i + 1}`,
		name: r.name,
		email: r.email,
		...(r.signingOrder ? { signingOrder: r.signingOrder } : {}),
	}));
	const fields = signatureFieldsFor(
		params.upload,
		recipients.map((r) => r.key),
		params.placement,
		params.anchorText,
	);
	const file: IDataObject = { type: 'uploadedPdf', fileId: params.upload.fileId };
	if (fields.length) file.fields = fields;
	return {
		name: params.name,
		sendImmediately: params.sendImmediately,
		files: [file],
		recipients,
	};
}

/** The session events AirSign sends to webhooks. */
export const SESSION_EVENTS: INodePropertyOptions[] = [
	{ name: 'Session Completed', value: 'session.completed', description: 'Every signer has finished' },
	{ name: 'Session Created', value: 'session.created' },
	{ name: 'Session Declined', value: 'session.declined', description: 'A signer declined to sign' },
	{ name: 'Session Sent', value: 'session.email_sent', description: 'A signing invitation was emailed' },
	{ name: 'Recipient Completed', value: 'session.recipient_completed', description: 'One signer finished their part' },
	{ name: 'Signature Applied', value: 'session.signature_applied' },
];

/** How far a delivery's timestamp may be from this server's clock (retries are signed again when sent). */
export const SIGNATURE_TOLERANCE_SECONDS = 5 * 60;

/**
 * Checks X-AirSign-Signature ("t=<unix seconds>,v1=<hex>"): v1 is the HMAC-SHA256 of
 * "<t>.<raw body>" with the webhook's signing secret. Old timestamps are refused so a
 * captured delivery can't be replayed later.
 */
export function isValidSignature(
	header: unknown,
	rawBody: Buffer | string | undefined,
	secret: string | undefined,
	nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
	if (typeof header !== 'string' || rawBody === undefined || !secret) return false;
	const match = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(header.trim());
	if (!match) return false;
	const [, timestamp, signature] = match;
	if (Math.abs(nowSeconds - Number(timestamp)) > SIGNATURE_TOLERANCE_SECONDS) return false;
	const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest();
	return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

/** Flattens an AirSign webhook delivery into one item. */
export function flattenEvent(body: IDataObject): IDataObject {
	const data = (body?.data ?? {}) as IDataObject;
	const attributes = (data.attributes ?? {}) as IDataObject;
	return {
		eventId: body?.id,
		event: body?.type,
		createdAt: body?.createdAt,
		object: data.object,
		sessionId: data.object === 'session' || !data.object ? data.id : attributes.sessionId,
		organisationId: data.organisationId,
		...attributes,
	};
}
