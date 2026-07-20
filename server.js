import 'dotenv/config'
import express from 'express'
import helmet from 'helmet'
import cors from 'cors'
import rateLimit from 'express-rate-limit'
import { decryptMedia } from './decrypt.js'
import logger from './logger.js'

const app = express()
const PORT = process.env.PORT || 3000
const NODE_ENV = process.env.NODE_ENV || 'development'

// ─── Security middleware ──────────────────────────────────────────────────────

app.use(helmet())

app.use(
  cors({
    origin: process.env.CORS_ORIGIN || '*',
    methods: ['GET', 'POST'],
  })
)

// Parse JSON bodies (limit prevents huge payloads)
app.use(express.json({ limit: '512kb' }))

// ─── Rate limiting ────────────────────────────────────────────────────────────

const limiter = rateLimit({
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || '900000', 10), // 15 min
  max: parseInt(process.env.RATE_LIMIT_MAX || '100', 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests — please try again later.' },
})

app.use('/decrypt', limiter)

// ─── Request logging ──────────────────────────────────────────────────────────

app.use((req, _res, next) => {
  logger.info(`${req.method} ${req.path}`, {
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  })
  next()
})

// ─── Health check ─────────────────────────────────────────────────────────────

app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    env: NODE_ENV,
  })
})

// ─── POST /decrypt ────────────────────────────────────────────────────────────

/**
 * Accepts a JSON body with WhatsApp media fields from the WappFly webhook,
 * decrypts the media using Baileys, and returns the raw binary image.
 *
 * Required body fields:
 *   url      {string} – WhatsApp CDN URL of the encrypted .enc file
 *   mediaKey {string} – Base-64 encoded media key
 *
 * Optional body fields:
 *   directPath    {string} – Direct path for CDN URL fallback
 *   fileSha256    {string} – Base-64 SHA-256 of the decrypted content
 *   fileEncSha256 {string} – Base-64 SHA-256 of the encrypted content
 *   mediaType     {string} – One of image|video|audio|document|sticker (default: image)
 *
 * Response:
 *   200 – Binary JPEG/image with Content-Type set to the detected MIME type
 *   400 – Validation error (missing fields, unsupported mediaType)
 *   422 – Decryption/MAC failure (bad mediaKey or corrupted data)
 *   500 – Unexpected server error
 *   503 – CDN download failure (URL expired)
 */
app.post('/decrypt', async (req, res) => {
  const startTime = Date.now()

  const {
    url,
    mediaKey,
    directPath,
    fileSha256,
    fileEncSha256,
    mediaType = 'image',
  } = req.body || {}

  // ── Validate required fields ────────────────────────────────────────────────
  if (!url || typeof url !== 'string') {
    return res.status(400).json({ error: 'url is required and must be a string' })
  }
  if (!mediaKey || typeof mediaKey !== 'string') {
    return res.status(400).json({ error: 'mediaKey is required and must be a base-64 string' })
  }

  logger.info('Decrypt request started', {
    urlPrefix: url.slice(0, 70),
    mediaType,
    hasDirectPath: !!directPath,
    hasSha256: !!fileSha256,
    hasEncSha256: !!fileEncSha256,
  })

  try {
    const { buffer, mimeType } = await decryptMedia({
      url,
      mediaKey,
      directPath: directPath || null,
      fileSha256: fileSha256 || null,
      fileEncSha256: fileEncSha256 || null,
      mediaType,
    })

    const duration = Date.now() - startTime

    logger.info('Decrypt request succeeded', {
      bytes: buffer.length,
      mimeType,
      durationMs: duration,
    })

    res.set({
      'Content-Type': mimeType,
      'Content-Length': buffer.length,
      'X-Decrypt-Duration-Ms': duration,
      'X-Detected-Mime': mimeType,
      'Cache-Control': 'no-store',
    })

    return res.send(buffer)
  } catch (err) {
    const duration = Date.now() - startTime
    const message = err?.message || 'Unknown error'

    logger.error('Decrypt request failed', { message, durationMs: duration })

    if (message.includes('MAC validation failed') || message.includes('Baileys decryption error')) {
      return res.status(422).json({
        error: 'Decryption failed',
        detail: message,
      })
    }

    if (message.includes('URL may have expired') || message.includes('CDN download failed')) {
      return res.status(503).json({
        error: 'Media download failed',
        detail: message,
      })
    }

    if (message.includes('required') || message.includes('Unsupported')) {
      return res.status(400).json({ error: message })
    }

    return res.status(500).json({
      error: 'Internal server error',
      detail: NODE_ENV === 'production' ? undefined : message,
    })
  }
})

// ─── 404 handler ──────────────────────────────────────────────────────────────

app.use((_req, res) => {
  res.status(404).json({ error: 'Not found' })
})

// ─── Global error handler ─────────────────────────────────────────────────────

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  logger.error('Unhandled express error', { message: err.message, stack: err.stack })
  res.status(500).json({ error: 'Internal server error' })
})

// ─── Start server ─────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  logger.info(`whatsapp-media-decrypt-api running`, {
    port: PORT,
    env: NODE_ENV,
    pid: process.pid,
  })
})

export default app
