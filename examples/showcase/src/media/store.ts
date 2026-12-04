import { randomUUID } from "node:crypto";
import type pg from "pg";

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_ATTACHMENTS = 3;
type ImageMimeType = "image/jpeg" | "image/png" | "image/webp";

export interface MediaAttachment {
  readonly id: string;
  readonly name: string;
  readonly mimeType: ImageMimeType;
  readonly url: string;
}

export interface MediaUpload {
  readonly name: string;
  readonly mimeType: string;
  readonly data: string;
}

export class MediaError extends Error {
  constructor(readonly status: 400 | 404 | 413 | 415, readonly code: string) {
    super(code);
  }
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function requireId(id: string) {
  if (typeof id !== "string" || !uuid.test(id)) throw new MediaError(400, "INVALID_MEDIA_ID");
  return id.toLowerCase();
}

export function validatedAttachmentIds(ids: readonly string[]): string[] {
  if (!Array.isArray(ids) || ids.length > MAX_ATTACHMENTS) throw new MediaError(400, "INVALID_ATTACHMENT_COUNT");
  const normalized = ids.map(requireId);
  if (new Set(normalized).size !== normalized.length) throw new MediaError(400, "DUPLICATE_ATTACHMENT");
  return normalized;
}

function png(bytes: Buffer): boolean {
  if (bytes.length < 57 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return false;
  if (bytes.readUInt32BE(8) !== 13 || bytes.toString("latin1", 12, 16) !== "IHDR" ||
    !bytes.readUInt32BE(16) || !bytes.readUInt32BE(20)) return false;
  let data = false;
  for (let offset = 33; offset + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    offset += size + 12;
    if (offset > bytes.length) return false;
    if (type === "IDAT" && size > 0) data = true;
    if (type === "IEND") return size === 0 && offset === bytes.length && data;
  }
  return false;
}

function jpeg(bytes: Buffer): boolean {
  if (bytes.length < 20 || bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return false;
  let frame = false;
  for (let pos = 2; pos + 4 <= bytes.length;) {
    if (bytes[pos++] !== 0xff) return false;
    while (bytes[pos] === 0xff) pos++;
    if (pos + 3 > bytes.length) return false;
    const marker = bytes.readUInt8(pos++);
    const length = bytes.readUInt16BE(pos);
    if (length < 2 || pos + length > bytes.length) return false;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 8 || !bytes.readUInt16BE(pos + 3) || !bytes.readUInt16BE(pos + 5)) return false;
      frame = true;
    }
    if (marker === 0xda) return frame && pos + length < bytes.length - 2;
    pos += length;
  }
  return false;
}

function webp(bytes: Buffer): boolean {
  if (bytes.length < 25 || bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WEBP" ||
    bytes.readUInt32LE(4) !== bytes.length - 8) return false;
  let pixels = false;
  for (let pos = 12; pos + 8 <= bytes.length;) {
    const type = bytes.toString("latin1", pos, pos + 4);
    const size = bytes.readUInt32LE(pos + 4);
    const data = pos + 8;
    pos = data + size + (size % 2);
    if (pos > bytes.length) return false;
    if (type === "VP8 " && size >= 10 && bytes.readUIntBE(data + 3, 3) === 0x9d012a) pixels = true;
    if (type === "VP8L" && size >= 5 && bytes[data] === 0x2f) pixels = true;
    if (type === "ANMF" && size >= 24 && ["VP8 ", "VP8L", "ALPH"].includes(bytes.toString("latin1", data + 16, data + 20))) pixels = true;
    if (pos === bytes.length) return pixels;
  }
  return false;
}

function parseUpload(input: Partial<MediaUpload> | null | undefined) {
  if (!input || typeof input.name !== "string" || !input.name.trim() || input.name.length > 180 ||
    /[\\/\p{Cc}]/u.test(input.name)) throw new MediaError(400, "INVALID_ATTACHMENT_NAME");
  const { mimeType, data } = input;
  if (mimeType !== "image/jpeg" && mimeType !== "image/png" && mimeType !== "image/webp") throw new MediaError(415, "UNSUPPORTED_IMAGE_TYPE");
  if (typeof data !== "string" || !data.length) throw new MediaError(400, "INVALID_ATTACHMENT_DATA");
  if (data.length > 4 * Math.ceil(MAX_IMAGE_BYTES / 3)) throw new MediaError(413, "IMAGE_TOO_LARGE");
  const bytes = Buffer.from(data, "base64");
  if (bytes.length > MAX_IMAGE_BYTES) throw new MediaError(413, "IMAGE_TOO_LARGE");
  if (bytes.toString("base64") !== data) throw new MediaError(400, "INVALID_ATTACHMENT_DATA");
  const matches = { "image/jpeg": jpeg, "image/png": png, "image/webp": webp };
  if (!matches[mimeType](bytes)) throw new MediaError(415, "IMAGE_CONTENT_MISMATCH");
  return { name: input.name.trim(), mimeType, bytes };
}

type MediaRow = Pick<MediaAttachment, "id" | "name"> & { mime_type: ImageMimeType };
function metadata(sessionId: string, row: MediaRow): MediaAttachment {
  return { id: row.id, name: row.name, mimeType: row.mime_type, url: `/sessions/${sessionId}/attachments/${row.id}` };
}

export class MediaStore {
  constructor(private readonly pool: pg.Pool) {}

  async upload(sessionId: string, input: MediaUpload): Promise<MediaAttachment> {
    const session = requireId(sessionId);
    const { name, mimeType, bytes } = parseUpload(input);
    const result = await this.pool.query<MediaRow>(
      `INSERT INTO showcase_media_attachments (id, session_id, name, mime_type, bytes)
       SELECT $1, id, $3, $4, $5 FROM showcase_sessions WHERE id = $2
       RETURNING id, name, mime_type`,
      [randomUUID(), session, name, mimeType, bytes],
    );
    const row = result.rows[0];
    if (!row) throw new MediaError(404, "SESSION_NOT_FOUND");
    return metadata(session, row);
  }

  async read(sessionId: string, id: string): Promise<(MediaAttachment & { bytes: Buffer }) | null> {
    const session = requireId(sessionId);
    const result = await this.pool.query<MediaRow & { bytes: Buffer }>(
      "SELECT id, name, mime_type, bytes FROM showcase_media_attachments WHERE session_id = $1 AND id = $2",
      [session, requireId(id)],
    );
    const row = result.rows[0];
    return row ? { ...metadata(session, row), bytes: row.bytes } : null;
  }

  async resolve(sessionId: string, ids: readonly string[]): Promise<MediaAttachment[]> {
    const session = requireId(sessionId);
    const orderedIds = validatedAttachmentIds(ids);
    if (!orderedIds.length) return [];
    const result = await this.pool.query<MediaRow>(
      "SELECT id, name, mime_type FROM showcase_media_attachments WHERE session_id = $1 AND id = ANY($2::uuid[])",
      [session, orderedIds],
    );
    const rows = new Map(result.rows.map(row => [row.id, row]));
    return orderedIds.map(id => {
      const row = rows.get(id);
      if (!row) throw new MediaError(404, "ATTACHMENT_NOT_FOUND");
      return metadata(session, row);
    });
  }
}
