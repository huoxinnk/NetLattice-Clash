/*
 * bytes.js — pure UTF-8 / Base64 / chunk helpers.
 *
 * Shared by the WebUI and the Node tests. No DOM, no network.
 * The controller takes Base64(UTF-8) for text arguments, and raw byte chunks
 * (Base64 encoded) for uploads. Chunks are cut on raw byte boundaries so a
 * multi-byte UTF-8 character may span two chunks and still reassembles
 * byte-for-byte on the device. Never cut by JavaScript string length.
 */

/** Maximum raw bytes per `ui upload-chunk` call (the contract allows <= 48 KiB). */
export const CHUNK_BYTES = 48 * 1024;
/** Maximum raw bytes per upload (the contract allows <= 8 MiB). */
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

/** Encode a JS string to UTF-8 bytes. */
export function utf8Bytes(text) {
  return encoder.encode(text == null ? "" : String(text));
}

/** UTF-8 byte length of a JS string. */
export function utf8ByteLength(text) {
  return utf8Bytes(text).byteLength;
}

/** Base64-encode arbitrary bytes without going through a JS string. */
export function bytesToBase64(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  const step = 0x8000;
  for (let offset = 0; offset < view.length; offset += step) {
    const slice = view.subarray(offset, Math.min(offset + step, view.length));
    binary += String.fromCharCode.apply(null, slice);
  }
  return btoa(binary);
}

/** Decode Base64 into bytes (standard alphabet, as produced by the controller). */
export function base64ToBytes(value) {
  const raw = atob(value == null ? "" : String(value));
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) {
    bytes[index] = raw.charCodeAt(index);
  }
  return bytes;
}

/** Base64(UTF-8) for a text argument (URLs, package lists, names, file names). */
export function utf8ToBase64(text) {
  return bytesToBase64(utf8Bytes(text));
}

/** Decode Base64(UTF-8) back to text. Used by tests and diagnostics only. */
export function base64ToText(value) {
  return decoder.decode(base64ToBytes(value));
}

/**
 * Slice bytes into chunks of at most `size` raw bytes. Returned chunks are
 * views into the input; callers must not mutate them.
 */
export function chunkBytes(bytes, size = CHUNK_BYTES) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const limit = Number.isFinite(size) && size >= 1 ? Math.floor(size) : CHUNK_BYTES;
  const chunks = [];
  for (let offset = 0; offset < view.length; offset += limit) {
    chunks.push(view.subarray(offset, Math.min(offset + limit, view.length)));
  }
  return chunks;
}

/** Concatenate byte chunks into a new Uint8Array (test helper). */
export function concatBytes(chunks) {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}
