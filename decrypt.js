/**
 * WhatsApp media decryption using official Baileys utilities.
 *
 * Baileys handles:
 *   - HKDF key derivation  (getMediaKeys)
 *   - AES-256-CBC decryption
 *   - HMAC-SHA256 MAC validation
 *   - CDN download with correct WhatsApp headers
 *
 * No manual crypto is implemented here.
 */

import { downloadContentFromMessage } from '@whiskeysockets/baileys'
import logger from './logger.js'

/**
 * Supported WhatsApp media types.
 * 'image' covers both JPEG and WebP thumbnails.
 */
const SUPPORTED_TYPES = [
  'image',
  'video',
  'audio',
  'document',
  'sticker',
  'thumbnail-image',
  'thumbnail-video',
  'thumbnail-document',
]

/**
 * Detect MIME type from the first few bytes of the decrypted buffer.
 * Falls back to image/jpeg if unknown.
 *
 * @param {Buffer} buf
 * @returns {string} MIME type
 */
function detectMime(buf) {
  if (buf.length < 4) return 'application/octet-stream'
  const b = buf

  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46) return 'image/webp'
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif'
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return 'application/pdf'
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'video/webm'

  return 'application/octet-stream'
}

/**
 * Collect a Node.js Readable stream into a single Buffer.
 *
 * @param {import('stream').Readable} stream
 * @returns {Promise<Buffer>}
 */
async function streamToBuffer(stream) {
  const chunks = []
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  if (chunks.length === 0) {
    throw new Error('Decryption stream returned empty data')
  }
  return Buffer.concat(chunks)
}

/**
 * Download and decrypt a WhatsApp encrypted media file using Baileys.
 *
 * @param {object} params
 * @param {string}  params.url             - WhatsApp CDN URL (the .enc file URL)
 * @param {string}  params.mediaKey        - Base-64 encoded media key from the webhook
 * @param {string}  [params.directPath]    - Optional direct path for URL fallback
 * @param {string}  [params.fileSha256]    - Optional base-64 SHA-256 of decrypted file
 * @param {string}  [params.fileEncSha256] - Optional base-64 SHA-256 of encrypted file
 * @param {string}  [params.mediaType]     - Media type (default: 'image')
 * @returns {Promise<{ buffer: Buffer, mimeType: string }>}
 */
export async function decryptMedia({
  url,
  mediaKey,
  directPath = null,
  fileSha256 = null,
  fileEncSha256 = null,
  mediaType = 'image',
}) {
  if (!url) throw new Error('url is required')
  if (!mediaKey) throw new Error('mediaKey is required')

  if (!SUPPORTED_TYPES.includes(mediaType)) {
    throw new Error(`Unsupported mediaType "${mediaType}". Supported: ${SUPPORTED_TYPES.join(', ')}`)
  }

  /**
   * Build the minimal message-content object that Baileys expects.
   * Baileys' getMediaKeys() accepts mediaKey as a base-64 string — no
   * conversion needed.
   *
   * fileSha256 / fileEncSha256 are forwarded as Buffers when present so
   * Baileys can optionally validate them.
   */
  const msgContent = {
    url,
    mediaKey,
    ...(directPath && { directPath }),
    ...(fileSha256 && {
      fileSha256: Buffer.from(fileSha256, 'base64'),
    }),
    ...(fileEncSha256 && {
      fileEncSha256: Buffer.from(fileEncSha256, 'base64'),
    }),
  }

  logger.debug('Calling Baileys downloadContentFromMessage', {
    urlPrefix: url.slice(0, 60),
    mediaType,
    hasDirectPath: !!directPath,
    hasSha256: !!fileSha256,
  })

  let stream
  try {
    // Baileys internally:
    //   1. Derives IV + cipherKey + macKey via HKDF (getMediaKeys)
    //   2. Downloads the .enc file with WhatsApp CDN headers
    //   3. Validates HMAC-SHA256 MAC (last 10 bytes)
    //   4. Decrypts with AES-256-CBC
    //   5. Returns a Readable stream of the plain content
    stream = await downloadContentFromMessage(msgContent, mediaType)
  } catch (err) {
    const msg = err?.message || String(err)
    if (msg.includes('MAC') || msg.includes('mac')) {
      throw new Error(`MAC validation failed — wrong mediaKey or corrupted file: ${msg}`)
    }
    if (msg.includes('404') || msg.includes('403') || msg.includes('410')) {
      throw new Error(`CDN download failed (${msg}) — URL may have expired`)
    }
    throw new Error(`Baileys decryption error: ${msg}`)
  }

  const buffer = await streamToBuffer(stream)
  const mimeType = detectMime(buffer)

  logger.debug('Decryption complete', {
    bytes: buffer.length,
    detectedMime: mimeType,
  })

  return { buffer, mimeType }
}
