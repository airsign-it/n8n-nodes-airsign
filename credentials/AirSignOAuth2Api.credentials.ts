import type { Icon, ICredentialTestRequest, ICredentialType, INodeProperties } from 'n8n-workflow';

/**
 * Sign in with an AirSign account (OAuth 2.0 authorization code with PKCE).
 * Requests run against the user's default AirSign organisation.
 * The AirSign Trigger node needs the Client ID and Secret credential instead.
 */
export class AirSignOAuth2Api implements ICredentialType {
	name = 'airSignOAuth2Api';

	extends = ['oAuth2Api'];

	displayName = 'AirSign OAuth2 API';

	icon: Icon = { light: 'file:../icons/airsign.svg', dark: 'file:../icons/airsign.dark.svg' };

	documentationUrl = 'https://airsign.com.au/integrations/n8n';

	properties: INodeProperties[] = [
		{
			displayName: 'Grant Type',
			name: 'grantType',
			type: 'hidden',
			default: 'pkce',
		},
		{
			displayName: 'Authorization URL',
			name: 'authUrl',
			type: 'hidden',
			default: 'https://api.airsign.com.au/auth/oauth2/authorize',
			required: true,
		},
		{
			displayName: 'Access Token URL',
			name: 'accessTokenUrl',
			type: 'hidden',
			default: 'https://api.airsign.com.au/auth/oauth2/token',
			required: true,
		},
		{
			displayName: 'Scope',
			name: 'scope',
			type: 'hidden',
			default:
				'openid profile email offline_access read:sessions write:sessions read:templates write:templates read:files write:files read:webhooks write:webhooks',
		},
		{
			displayName: 'Auth URI Query Parameters',
			name: 'authQueryParameters',
			type: 'hidden',
			default: 'resource=https://api.airsign.com.au',
		},
		{
			displayName: 'Authentication',
			name: 'authentication',
			type: 'hidden',
			default: 'body',
		},
	];

	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://api.airsign.com.au',
			url: '/api/v1/Me',
			method: 'GET',
		},
	};
}
