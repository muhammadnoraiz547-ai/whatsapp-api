# whatsapp-media-decrypt-api

A production-ready REST API that downloads and decrypts WhatsApp encrypted media
using the official **[Baileys](https://github.com/WhiskeySockets/Baileys)** library.

Designed to work as the decryption backend for **WappFly** webhooks and as an
**n8n HTTP Request** node target.

---

## How it works

```
WappFly webhook  →  POST /decrypt  →  Baileys utilities  →  binary JPEG response
                     (url + mediaKey)    (HKDF + AES-256-CBC
                                          + HMAC-SHA256 MAC)
```

Baileys internally:

1. Derives `IV + cipherKey + macKey` via **HKDF** (`getMediaKeys`)
2. Downloads the `.enc` file from the WhatsApp CDN with correct headers
3. Validates the **HMAC-SHA256 MAC** (last 10 bytes of the file)
4. Decrypts with **AES-256-CBC**
5. Returns a readable stream of the plain media

No manual crypto is implemented — 100% Baileys utilities.

---

## Project structure

```
whatsapp-media-decrypt-api/
├── server.js        ← Express app, routes, middleware
├── decrypt.js       ← Baileys-powered decryption logic
├── logger.js        ← Winston logger
├── package.json
├── .env.example     ← Copy to .env and fill in
└── README.md
```

---

## Prerequisites

| Requirement | Version |
|-------------|---------|
| Node.js     | ≥ 18.0  |
| npm         | ≥ 9.0   |

---

## Installation

```bash
# 1. Clone / copy the project
git clone <your-repo-url>
cd whatsapp-media-decrypt-api

# 2. Install dependencies
npm install

# 3. Create your .env file
cp .env.example .env
# Edit .env as needed (PORT, LOG_LEVEL, etc.)
```

---

## Running locally

### Development (auto-restart on file changes)

```bash
npm run dev
```

### Production

```bash
npm start
```

The server starts on `http://localhost:3000` by default (override with `PORT` in `.env`).

---

## API Reference

### `GET /health`

Health check — always returns 200.

```json
{
  "status": "ok",
  "timestamp": "2025-01-01T00:00:00.000Z",
  "uptime": 123.4,
  "env": "production"
}
```

---

### `POST /decrypt`

Download and decrypt a WhatsApp encrypted media file.

**Request headers**

```
Content-Type: application/json
```

**Request body**

| Field          | Type   | Required | Description                                         |
|----------------|--------|----------|-----------------------------------------------------|
| `url`          | string | ✅       | WhatsApp CDN URL of the encrypted `.enc` file       |
| `mediaKey`     | string | ✅       | Base-64 encoded media key from the webhook          |
| `directPath`   | string | ❌       | Direct path used as CDN URL fallback                |
| `fileSha256`   | string | ❌       | Base-64 SHA-256 of the decrypted content (optional validation) |
| `fileEncSha256`| string | ❌       | Base-64 SHA-256 of the encrypted content (optional validation) |
| `mediaType`    | string | ❌       | `image` (default) \| `video` \| `audio` \| `document` \| `sticker` |

**Success response — `200 OK`**

```
Content-Type: image/jpeg          (or image/png, image/webp — auto-detected)
Content-Length: <bytes>
X-Decrypt-Duration-Ms: 342
X-Detected-Mime: image/jpeg

<binary image data>
```

**Error responses**

| Code | Meaning                                          |
|------|--------------------------------------------------|
| 400  | Missing / invalid `url` or `mediaKey`            |
| 422  | Decryption failed — wrong mediaKey or bad data   |
| 429  | Rate limit exceeded                              |
| 503  | CDN download failed — URL may have expired       |
| 500  | Unexpected server error                          |

---

## Testing with Postman

1. **Method:** `POST`
2. **URL:** `http://localhost:3000/decrypt`
3. **Headers:** `Content-Type: application/json`
4. **Body → raw → JSON:**

```json
{
  "url": "https://mmg.whatsapp.net/v/t62.7117-24/...enc",
  "mediaKey": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  "directPath": "/v/t62.7117-24/...",
  "fileSha256": "abc123...base64==",
  "fileEncSha256": "xyz789...base64=="
}
```

5. **Send** → Under **Body**, choose **"Save Response → Save to file"** or click **"Visualize"** for image preview.

> **Tip:** In Postman, set the response format to "image" in the response pane to preview the JPEG directly.

---

## Using with n8n HTTP Request node

| Setting         | Value                                           |
|-----------------|-------------------------------------------------|
| Method          | POST                                            |
| URL             | `http://your-server:3000/decrypt`               |
| Body Content Type | JSON                                          |
| Body            | `{ "url": "{{ $json.imageMessage.url }}", "mediaKey": "{{ $json.imageMessage.mediaKey }}", "directPath": "{{ $json.imageMessage.directPath }}", "fileSha256": "{{ $json.imageMessage.fileSha256 }}", "fileEncSha256": "{{ $json.imageMessage.fileEncSha256 }}" }` |
| Response Format | **File**                                        |

The binary output can then be passed directly to a Write Binary File node,
an S3 upload node, or any other binary-compatible n8n node.

---

## Deploying on Render

### Steps

1. Push your code to a **GitHub** repository.

2. Log in to [render.com](https://render.com) → **New → Web Service**.

3. Connect your GitHub repository.

4. Configure the service:

   | Setting       | Value                    |
   |---------------|--------------------------|
   | Environment   | Node                     |
   | Build Command | `npm install`            |
   | Start Command | `npm start`              |
   | Node Version  | 18 or 20                 |

5. Add **Environment Variables** in the Render dashboard:

   | Key             | Value         |
   |-----------------|---------------|
   | `NODE_ENV`      | `production`  |
   | `PORT`          | `3000`        |
   | `LOG_LEVEL`     | `info`        |
   | `CORS_ORIGIN`   | Your n8n URL or `*` |

6. Click **Deploy**. Render will install dependencies and start the server.

7. Your API will be live at `https://your-service-name.onrender.com/decrypt`.

> **Note:** Render free-tier services spin down after inactivity. Use a paid plan or configure a keep-alive ping for production workloads.

---

## Environment variables reference

| Variable               | Default        | Description                              |
|------------------------|----------------|------------------------------------------|
| `PORT`                 | `3000`         | Server port                              |
| `NODE_ENV`             | `development`  | `development` or `production`            |
| `LOG_LEVEL`            | `info`         | Winston log level                        |
| `RATE_LIMIT_WINDOW_MS` | `900000`       | Rate limit window in ms (15 min)         |
| `RATE_LIMIT_MAX`       | `100`          | Max requests per IP per window           |
| `CORS_ORIGIN`          | `*`            | Allowed CORS origin(s)                   |

---

## WappFly webhook mapping

WappFly sends the following in `imageMessage`:

```json
{
  "imageMessage": {
    "url": "https://mmg.whatsapp.net/...",
    "mediaKey": "BASE64_ENCODED_KEY",
    "directPath": "/v/t62...",
    "fileSha256": "BASE64_SHA256",
    "fileEncSha256": "BASE64_ENC_SHA256"
  }
}
```

Map these fields directly to the `POST /decrypt` body.

---

## License

MIT
