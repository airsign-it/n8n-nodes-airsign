import type { Icon, ICredentialTestRequest, ICredentialType, INodeProperties } from 'n8n-workflow';

/**
 * AirSign API client (Client ID + Client Secret from Settings > API in AirSign).
 * n8n's OAuth2 client credentials grant exchanges them for a Bearer token at
 * POST https://api.airsign.com.au/oidc/token (HTTP Basic client auth, scope api:all)
 * and refreshes it when it expires. API access needs a paid AirSign plan (Starter and up).
 */
export class AirSignClientCredentialsOAuth2Api implements ICredentialType {
	name = 'airSignClientCredentialsOAuth2Api';

	extends = ['oAuth2Api'];

	displayName = 'AirSign Client ID and Secret OAuth2 API';

	icon: Icon = { light: 'file:../icons/airsign.svg', dark: 'file:../icons/airsign.dark.svg' };

	documentationUrl = 'https://airsign.com.au/api-docs/authentication';

	properties: INodeProperties[] = [
		{
			displayName:
				'Create an API client in AirSign under Settings > API and paste its Client ID and Client Secret below. API access is included in paid plans (Starter and up).',
			name: 'notice',
			type: 'notice',
			default: '',
		},
		{
			displayName: 'Grant Type',
			name: 'grantType',
			type: 'hidden',
			default: 'clientCredentials',
		},
		{
			displayName: 'Access Token URL',
			name: 'accessTokenUrl',
			type: 'hidden',
			default: 'https://api.airsign.com.au/oidc/token',
			required: true,
		},
		{
			displayName: 'Scope',
			name: 'scope',
			type: 'hidden',
			default: 'api:all',
		},
		{
			displayName: 'Auth URI Query Parameters',
			name: 'authQueryParameters',
			type: 'hidden',
			default: '',
		},
		{
			displayName: 'Authentication',
			name: 'authentication',
			type: 'hidden',
			default: 'header',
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
