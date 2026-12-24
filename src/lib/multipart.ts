import type { FastifyRequest } from 'fastify'

export interface UploadedFile {
  buffer: Buffer
  mimetype: string
  filename: string
}

/**
 * Read the request's multipart file into memory, enforcing a size cap and an
 * allowed-MIME whitelist. Throws { statusCode } errors the global error
 * handler can surface.
 */
/**
 * SEC-2026-12-24 (L1 of the 3 Dec review): the browser's declared type is a
 * claim — check the file's first bytes say the same. Types without a known
 * signature here pass (none of our upload routes use one).
 */
export function bytesMatchType(buf: Buffer, mimetype: string): boolean {
  const at = (off: number, hex: string) => buf.length >= off + hex.length / 2 && buf.subarray(off, off + hex.length / 2).toString('hex') === hex
  switch (mimetype) {
    case 'image/png': return at(0, '89504e470d0a1a0a')
    case 'image/jpeg': return at(0, 'ffd8ff')
    case 'image/webp': return at(0, '52494646') && at(8, '57454250') // RIFF....WEBP
    case 'image/gif': return at(0, '47494638')
    case 'application/pdf': return at(0, '25504446') // %PDF
    case 'video/mp4': return at(4, '66747970') // ....ftyp
    case 'video/webm': return at(0, '1a45dfa3') // EBML
    default: return true
  }
}

export async function readUpload(
  request: FastifyRequest,
  { maxBytes, allowedTypes }: { maxBytes: number; allowedTypes: string[] },
): Promise<UploadedFile> {
  const data = await request.file({ limits: { fileSize: maxBytes } })
  if (!data) {
    const err = new Error('No file uploaded') as Error & { statusCode: number }
    err.statusCode = 400
    throw err
  }
  if (!allowedTypes.includes(data.mimetype)) {
    const err = new Error(`Allowed types: ${allowedTypes.join(', ')}`) as Error & { statusCode: number }
    err.statusCode = 422
    throw err
  }
  const chunks: Buffer[] = []
  for await (const chunk of data.file) chunks.push(chunk)
  if (data.file.truncated) {
    const err = new Error(`File too large (max ${Math.round(maxBytes / 1024 / 1024)} MB)`) as Error & {
      statusCode: number
    }
    err.statusCode = 422
    throw err
  }
  const buffer = Buffer.concat(chunks)
  if (!bytesMatchType(buffer, data.mimetype)) {
    const err = new Error(`That file is not a real ${data.mimetype.split('/')[1]?.toUpperCase() ?? 'file'}`) as Error & { statusCode: number }
    err.statusCode = 422
    throw err
  }
  return { buffer, mimetype: data.mimetype, filename: data.filename }
}
