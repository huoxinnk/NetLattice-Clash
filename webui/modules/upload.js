/*
 * upload.js — orchestration for local YAML chunk uploads.
 *
 * Contract: upload-begin -> upload-chunk* (serial, <= 48 KiB raw each) ->
 * upload-commit; on any failure or cancel call upload-abort (best effort).
 * `bytes` are raw file bytes (or TextEncoder output for pasted text).
 */

import { CHUNK_BYTES, MAX_UPLOAD_BYTES, chunkBytes } from "./bytes.js";
import { ApiError } from "./bridge.js";

/**
 * @param {object} options
 * @param {object} options.api               API client created by createApi()
 * @param {Uint8Array} options.bytes          raw YAML bytes
 * @param {string} options.fileName           name recorded by upload-commit
 * @param {(progress: object) => void} [options.onProgress]
 * @param {() => boolean} [options.shouldCancel]
 * @param {number} [options.chunkSize]        raw bytes per chunk (tests may lower it)
 * @returns {Promise<object>} controller's upload-commit data
 */
export async function uploadYaml({ api, bytes, fileName, onProgress = () => {}, shouldCancel = () => false, chunkSize = CHUNK_BYTES }) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError("uploadYaml expects a Uint8Array");
  if (bytes.byteLength === 0) throw new ApiError("empty_file", "文件为空，无法上传。", { kind: "client" });
  if (bytes.byteLength > MAX_UPLOAD_BYTES) throw new ApiError("file_too_large", "文件超过 8 MiB 上限，无法上传。", { kind: "client" });
  const name = typeof fileName === "string" && fileName.trim() ? fileName.trim() : "config.yaml";
  const cancelled = () => {
    try {
      return !!shouldCancel();
    } catch (error) {
      return false;
    }
  };
  if (cancelled()) throw new ApiError("cancelled", "已取消上传。", { kind: "cancel" });

  const begin = await api.uploadBegin();
  const uploadId = begin && typeof begin.upload_id === "string" ? begin.upload_id : "";
  if (!uploadId || !/^[0-9a-fA-F]{32}$/.test(uploadId)) {
    throw new ApiError("invalid_response", "上传会话无效：控制器未返回有效的上传编号。", { kind: "protocol" });
  }

  let committed = false;
  const total = bytes.byteLength;
  try {
    const chunks = chunkBytes(bytes, chunkSize);
    const chunkCount = chunks.length;
    let sent = 0;
    onProgress({ phase: "uploading", sent: 0, total, chunkIndex: 0, chunkCount });

    for (let index = 0; index < chunks.length; index += 1) {
      if (cancelled()) throw new ApiError("cancelled", "已取消上传。", { kind: "cancel" });
      const chunk = chunks[index];
      const response = await api.uploadChunk(uploadId, chunk);
      sent += chunk.byteLength;
      let acknowledged = sent;
      if (response && typeof response.received_bytes === "number" && Number.isFinite(response.received_bytes)) {
        acknowledged = Math.min(total, Math.max(0, response.received_bytes));
      }
      onProgress({
        phase: "uploading",
        sent: acknowledged,
        total,
        chunkIndex: index + 1,
        chunkCount,
      });
    }

    if (cancelled()) throw new ApiError("cancelled", "已取消上传。", { kind: "cancel" });
    onProgress({ phase: "validating", sent: total, total, chunkIndex: chunkCount, chunkCount });
    const result = await api.uploadCommit(uploadId, name);
    committed = true;
    onProgress({ phase: "done", sent: total, total, chunkIndex: chunkCount, chunkCount });
    return result;
  } catch (error) {
    if (!committed) {
      try {
        await api.uploadAbort(uploadId);
      } catch (ignored) {
        /* best effort: the controller also clears temporary uploads on commit failure */
      }
    }
    throw error;
  }
}
