# n8n-nodes-airsign

n8n community nodes for [AirSign](https://airsign.com.au), the Australian e-signature platform.

[Installation](#installation) · [Credentials](#credentials) · [Operations](#operations) · [Trigger](#trigger) · [Example workflows](#example-workflows) · [Develop](#develop)

## Installation

In n8n: **Settings > Community Nodes > Install** and enter `n8n-nodes-airsign`.
See the [n8n community nodes guide](https://docs.n8n.io/integrations/community-nodes/installation/).

API access is included in paid AirSign plans (Starter and up). It is not part of the Free plan.

## Credentials

| Credential | Use it for | How |
| --- | --- | --- |
| **AirSign Client ID and Secret OAuth2 API** | AirSign node and AirSign Trigger | In AirSign, **Settings > API**, create an API client and paste its Client ID and Client Secret. n8n exchanges them for a token at `https://api.airsign.com.au/oidc/token` (client credentials, scope `api:all`). |
| **AirSign OAuth2 API** | AirSign node | Sign in with your AirSign account (authorization code + PKCE). Requests run in your default AirSign organisation. Needs an OAuth client issued by AirSign. |

The trigger only takes the Client ID and Secret credential: AirSign's n8n webhook endpoints accept API-client tokens.

## Operations

**Session**
- **Send From Template**: create a session from an active template, fill its recipients in order and its variables. *Send Immediately* off creates a draft (the output has `draftUrl`).
- **Create From PDF**: upload a PDF from a binary field (max 7MB) and create a session for it. *Signature Placement*:
  - *Automatic*: if the PDF has no signature field, one signature per signer is added at the bottom of the last page.
  - *Below Anchor Text*: one signature per signer below the text you enter (signer 1 below its first occurrence, signer 2 below the second ...).
  - *Use the PDF's Own Fields*: nothing is added.
- **Get**: a session with each recipient's status.
- **Download Signed PDF**: every signed PDF of a completed session as its own item (binary), optionally plus the certificate of completion.

**Template**
- **Get Many**: list templates (active, draft or archived).

## Trigger

**AirSign Trigger** starts the workflow on session events: completed, created, declined, sent, recipient completed, signature applied. Activating the workflow registers its webhook URL with AirSign (`POST /api/v1/Integration/n8n/Subscribe`); deactivating removes it. AirSign must be able to reach the n8n instance over public HTTPS.

AirSign signs every event. The trigger checks the signature and answers 401 to anything that is unsigned, altered or more than 5 minutes old, so nobody else can start your workflow by posting to its URL. Keep the server's clock in sync. If you rotate this webhook's secret in AirSign, turn the workflow off and on again.

## Example workflows

Copy an example, paste it onto the n8n canvas, then choose your AirSign credential on each AirSign node.

**Send a template for signing.** Set the template and the recipient, then run it. It creates a draft you can check in AirSign; turn *Send Immediately* on to email the invitation straight away.

```json
{
  "nodes": [
    {
      "parameters": {},
      "id": "5f0c1f0e-6a55-4b0b-9a3e-2f1c7f0a1001",
      "name": "Start",
      "type": "n8n-nodes-base.manualTrigger",
      "typeVersion": 1,
      "position": [0, 0]
    },
    {
      "parameters": {
        "resource": "session",
        "operation": "sendFromTemplate",
        "templateId": "",
        "recipients": { "recipient": [{ "name": "Jane Smith", "email": "jane@example.com", "signingOrder": 0 }] },
        "sendImmediately": false,
        "additionalOptions": { "sessionName": "Service agreement - Jane Smith" }
      },
      "id": "5f0c1f0e-6a55-4b0b-9a3e-2f1c7f0a1002",
      "name": "Send From Template",
      "type": "n8n-nodes-airsign.airSign",
      "typeVersion": 1,
      "position": [240, 0]
    }
  ],
  "connections": {
    "Start": { "main": [[{ "node": "Send From Template", "type": "main", "index": 0 }]] }
  }
}
```

**Collect the signed PDFs when everyone has signed.** Activate it, and each completed session returns its signed PDFs plus the certificate of completion. Add a Google Drive, email or other node after it to file them.

```json
{
  "nodes": [
    {
      "parameters": { "events": ["session.completed"] },
      "id": "5f0c1f0e-6a55-4b0b-9a3e-2f1c7f0a2001",
      "name": "AirSign Trigger",
      "type": "n8n-nodes-airsign.airSignTrigger",
      "typeVersion": 1,
      "position": [0, 0],
      "webhookId": "5f0c1f0e-6a55-4b0b-9a3e-2f1c7f0a2002"
    },
    {
      "parameters": {
        "resource": "session",
        "operation": "downloadSignedPdf",
        "sessionId": "={{ $json.sessionId }}",
        "additionalOptions": { "includeCertificate": true }
      },
      "id": "5f0c1f0e-6a55-4b0b-9a3e-2f1c7f0a2003",
      "name": "Download Signed PDF",
      "type": "n8n-nodes-airsign.airSign",
      "typeVersion": 1,
      "position": [240, 0]
    }
  ],
  "connections": {
    "AirSign Trigger": { "main": [[{ "node": "Download Signed PDF", "type": "main", "index": 0 }]] }
  }
}
```

## Compatibility

Built with `@n8n/node-cli` 0.57 against `n8n-workflow` 2.x. No runtime dependencies.

## Develop

```
npm install --ignore-scripts   # n8n-workflow's optional isolated-vm needs build tools otherwise
npm run lint
npm test                       # builds, then runs the unit tests (AirSign API mocked)
npm run scan                   # @n8n/scan-community-package on this folder
AIRSIGN_CLIENT_ID=... AIRSIGN_CLIENT_SECRET=... node --test test/live.test.js   # demo org only
```

The live test refuses to run unless the API client belongs to the demo org "AirSign Directory Review (demo)". It creates a draft (never sent), archives it again, and subscribes/unsubscribes a test webhook.

## Resources

- [AirSign API docs](https://airsign.com.au/api-docs/overview)
- [AirSign + n8n](https://airsign.com.au/integrations/n8n)
