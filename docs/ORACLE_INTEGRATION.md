# Oracle Integration Guide

This guide explains how third-party oracle providers can register with the platform, sign and submit match outcome reports, and verify their submissions against a staging/testnet environment.

> **Related reading:** See [`docs/architecture.md`](./architecture.md) for the overall system architecture, service boundaries, and data flow between the API, the oracle service, and the database.

---

## Table of Contents

1. [Overview](#overview)
2. [Oracle Registration](#oracle-registration)
3. [Signing Scheme](#signing-scheme)
4. [Submission Payload](#submission-payload)
5. [Test-Submission Procedure](#test-submission-procedure)
6. [Troubleshooting](#troubleshooting)

---

## Overview

Oracles are trusted external parties that report the outcome of a match. Each oracle:

- Has a registered **address** and **public key** stored in the `registered_oracles` table.
- Signs every report with its **Ed25519** private key.
- Submits reports to `POST /api/oracle/submit`.
- Can read back its submitted reports via `GET /api/oracle/reports/:match_id`.

The API verifies every submission in `OracleService.verifyOracleReport` before accepting it. Reports that fail signature verification, reference an unregistered oracle, or contain invalid fields are rejected.

---

## Oracle Registration

### 1. Prerequisites

Before you can submit reports you must be whitelisted as an oracle. Registration is an **admin-controlled** process — there is no self-service endpoint.

You will need to provide:

| Item | Description |
| --- | --- |
| `address` | A stable identifier for your oracle (e.g. a Stellar public key or an operator-chosen address string). |
| `public_key` | Your **Ed25519** public key, encoded as a hex string. |
| `name` | A human-readable name for the oracle (used in logs and admin tooling). |

### 2. Key generation

Generate an Ed25519 key pair. Example using Node.js:

```js
const { generateKeyPairSync } = require('crypto');

const { publicKey, privateKey } = generateKeyPairSync('ed25519');

// Export the raw public key as hex for registration.
const rawPublicKey = publicKey.export({ type: 'spki', format: 'der' });
// The last 32 bytes of the SPKI DER encoding are the raw Ed25519 public key.
const publicKeyHex = rawPublicKey.subarray(rawPublicKey.length - 32).toString('hex');

console.log('public_key (hex):', publicKeyHex);
// Keep privateKey secret. Never commit it or share it.
```

Store your private key in a secure secret manager. The platform never needs your private key.

### 3. Whitelisting

Registration is performed by an administrator through the migration/seed process defined in:

- `backend/migrations/1753000000001_register-oracle-public-keys.js`

This migration inserts oracle records into the `registered_oracles` table. The table schema is:

| Column | Type | Notes |
| --- | --- | --- |
| `address` | `string` | Unique oracle address. |
| `public_key` | `string` | Ed25519 public key (hex). |
| `name` | `string` | Human-readable oracle name. |
| `active` | `boolean` | Whether the oracle may submit reports. |
| `created_at` | `timestamp` | When the oracle was registered. |

To onboard a new oracle, an administrator adds an entry to the migration (or the equivalent admin/whitelisting tooling) with your `address`, `public_key`, and `name`, then runs the migration. Once the record exists and `active` is `true`, your submissions will be accepted.

> **Note:** If your oracle is deactivated (`active = false`), submissions are rejected even if the signature is valid.

---

## Signing Scheme

Reports are authenticated with **Ed25519** signatures. The API verifies signatures in `OracleService.verifyOracleReport`.

### Canonical payload

The signature is computed over a **canonical serialization** of exactly three fields:

| Field | Type | Description |
| --- | --- | --- |
| `match_id` | `string` | The identifier of the match being reported. |
| `outcome` | `string` | One of `fighter_a`, `fighter_b`, `draw`, `no_contest`. |
| `reported_at` | `string` | ISO-8601 timestamp of when the outcome was observed. |

The canonical payload is the UTF-8 encoding of the JSON object containing **only** these three fields, serialized with keys in the order shown above and no extra whitespace:

```json
{"match_id":"<match_id>","outcome":"<outcome>","reported_at":"<reported_at>"}
```

> **Important:** Do not include any additional fields (such as `oracle_address` or `signature`) in the signed payload. Sign only the three fields above, in the exact order and format shown.

### Signature encoding

- Algorithm: **Ed25519**
- Encoding: **base64** (standard, padded) — this is the value sent in the `signature` field of the submission payload.

### Reference implementation

```js
const crypto = require('crypto');

function canonicalPayload({ match_id, outcome, reported_at }) {
  // Keys must appear in this exact order with no extra whitespace.
  return JSON.stringify({ match_id, outcome, reported_at });
}

function signReport(privateKey, report) {
  const payload = Buffer.from(canonicalPayload(report), 'utf8');
  const signature = crypto.sign(null, payload, privateKey);
  return signature.toString('base64');
}
```

The API reconstructs the same canonical payload from the submitted fields and verifies the base64-decoded signature against the oracle's registered `public_key`.

---

## Submission Payload

### Endpoint

```
POST /api/oracle/submit
Content-Type: application/json
```

### JSON schema

```json
{
  "oracle_address": "string",
  "match_id": "string",
  "outcome": "fighter_a | fighter_b | draw | no_contest",
  "reported_at": "string (ISO-8601)",
  "signature": "string (base64)"
}
```

### Field descriptions

| Field | Required | Type | Description |
| --- | --- | --- | --- |
| `oracle_address` | Yes | `string` | The `address` you registered in `registered_oracles`. Used to look up your public key. |
| `match_id` | Yes | `string` | Identifier of the match. Must match the `match_id` that was signed. |
| `outcome` | Yes | `string` | Match outcome. Allowed values: `fighter_a`, `fighter_b`, `draw`, `no_contest`. |
| `reported_at` | Yes | `string` | ISO-8601 timestamp (e.g. `2025-01-15T18:30:00.000Z`). Must match the value that was signed. |
| `signature` | Yes | `string` | Base64-encoded Ed25519 signature over the canonical payload (see [Signing Scheme](#signing-scheme)). |

### Allowed `outcome` values

| Value | Meaning |
| --- | --- |
| `fighter_a` | The first fighter (fighter A) won. |
| `fighter_b` | The second fighter (fighter B) won. |
| `draw` | The match ended in a draw. |
| `no_contest` | The match was ruled a no-contest. |

### Example request

```http
POST /api/oracle/submit HTTP/1.1
Host: staging.example.com
Content-Type: application/json

{
  "oracle_address": "GORACLEADDRESS0000000000000000000000000000000000000000",
  "match_id": "match_12345",
  "outcome": "fighter_a",
  "reported_at": "2025-01-15T18:30:00.000Z",
  "signature": "<base64-encoded-ed25519-signature>"
}
```

### Example response

On success (`201 Created`):

```json
{
  "id": "report_98765",
  "match_id": "match_12345",
  "oracle_address": "GORACLEADDRESS0000000000000000000000000000000000000000",
  "outcome": "fighter_a",
  "reported_at": "2025-01-15T18:30:00.000Z",
  "verified": true,
  "created_at": "2025-01-15T18:31:02.000Z"
}
```

On failure (`400 Bad Request` / `401 Unauthorized`):

```json
{
  "error": "Invalid signature",
  "code": "ORACLE_SIGNATURE_INVALID"
}
```

Common error codes:

| Code | Meaning |
| --- | --- |
| `ORACLE_NOT_REGISTERED` | `oracle_address` is not present in `registered_oracles` or is inactive. |
| `ORACLE_SIGNATURE_INVALID` | Signature verification failed. Check the canonical payload and encoding. |
| `INVALID_OUTCOME` | `outcome` is not one of the allowed values. |
| `INVALID_REPORTED_AT` | `reported_at` is not a valid ISO-8601 timestamp. |
| `MATCH_NOT_FOUND` | `match_id` does not reference a known match. |

---

## Test-Submission Procedure

Follow these steps to validate your integration end-to-end against a staging/testnet endpoint.

### Step 1 — Confirm registration

Ensure your oracle is registered and active in the staging environment. Ask the platform administrator to confirm your `address` and `public_key` are present in `registered_oracles` with `active = true`.

### Step 2 — Prepare a test match

Obtain a valid `match_id` from the staging environment (e.g. from the match listing API or from the administrator). Do not use production match IDs.

### Step 3 — Build and sign the report

```js
const crypto = require('crypto');

const report = {
  match_id: 'match_12345',
  outcome: 'fighter_a',
  reported_at: new Date().toISOString(),
};

const canonical = JSON.stringify({
  match_id: report.match_id,
  outcome: report.outcome,
  reported_at: report.reported_at,
});

const signature = crypto
  .sign(null, Buffer.from(canonical, 'utf8'), privateKey)
  .toString('base64');

const body = {
  oracle_address: 'GORACLEADDRESS0000000000000000000000000000000000000000',
  ...report,
  signature,
};
```

### Step 4 — Submit the report

```bash
curl -X POST https://staging.example.com/api/oracle/submit \
  -H "Content-Type: application/json" \
  -d @report.json
```

Confirm you receive a `201 Created` response with `"verified": true`.

### Step 5 — Verify the stored report

Read the report back to confirm it was persisted and verified:

```bash
curl https://staging.example.com/api/oracle/reports/match_12345
```

Example response:

```json
{
  "match_id": "match_12345",
  "reports": [
    {
      "id": "report_98765",
      "oracle_address": "GORACLEADDRESS0000000000000000000000000000000000000000",
      "outcome": "fighter_a",
      "reported_at": "2025-01-15T18:30:00.000Z",
      "verified": true,
      "created_at": "2025-01-15T18:31:02.000Z"
    }
  ]
}
```

### Step 6 — Test negative cases

Before going live, verify that your client handles rejections correctly:

- **Tampered payload:** Change `outcome` after signing — expect `ORACLE_SIGNATURE_INVALID`.
- **Unregistered oracle:** Submit with an unknown `oracle_address` — expect `ORACLE_NOT_REGISTERED`.
- **Invalid outcome:** Submit `outcome: "winner"` — expect `INVALID_OUTCOME`.
- **Malformed timestamp:** Submit `reported_at: "yesterday"` — expect `INVALID_REPORTED_AT`.

### Step 7 — Go live

Once all positive and negative tests pass on staging, coordinate with the platform administrator to register your oracle in production and switch your submission endpoint to the production URL.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `ORACLE_SIGNATURE_INVALID` | Canonical payload mismatch (extra fields, wrong key order, whitespace) or wrong encoding. | Sign exactly `{"match_id":...,"outcome":...,"reported_at":...}` with no whitespace; encode signature as base64. |
| `ORACLE_NOT_REGISTERED` | Address not whitelisted or `active = false`. | Confirm registration with the administrator. |
| `INVALID_REPORTED_AT` | Timestamp not ISO-8601. | Use `new Date().toISOString()` or an equivalent ISO-8601 string. |
| `INVALID_OUTCOME` | Outcome not in allowed set. | Use one of `fighter_a`, `fighter_b`, `draw`, `no_contest`. |
| `MATCH_NOT_FOUND` | Unknown `match_id`. | Use a valid match ID from the target environment. |

For architecture context and service responsibilities, see [`docs/architecture.md`](./architecture.md).