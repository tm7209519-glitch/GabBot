// 胡扯AI 定制：前端最小 zip 解压（stored + deflate），用于「导入面板工具包」。
// 只读文本文件（manifest.json / panel.js），不执行任何内容；无第三方依赖，
// 用浏览器原生 DecompressionStream('deflate-raw') 解压 deflate 条目。

/** 与服务端 PANEL_TOOL_PACKAGE_LIMITS 对齐：解压后单文件与总量上限，挡下 zip bomb。 */
export const UNZIP_LIMITS = { fileBytes: 4 * 1024 * 1024, totalBytes: 4 * 1024 * 1024, files: 32 } as const;

/** 解压一个 zip 文件，返回「相对路径 → 文本内容」映射。目录项被跳过。 */
export async function unzipTextFiles(buffer: ArrayBuffer): Promise<Map<string, string>> {
  const data = new Uint8Array(buffer);
  const view = new DataView(buffer);

  // 1) 从尾部找 End of Central Directory（EOCD），签名 0x06054b50。
  let eocd = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 65_557); i--) {
    if (data[i] === 0x50 && data[i + 1] === 0x4b && data[i + 2] === 0x05 && data[i + 3] === 0x06) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("不是有效的 zip 文件");

  const entriesCount = view.getUint16(eocd + 10, true);
  const centralDirOffset = view.getUint32(eocd + 16, true);

  const result = new Map<string, string>();
  let offset = centralDirOffset;
  let total = 0;
  const decoder = new TextDecoder();

  for (let i = 0; i < entriesCount; i++) {
    // Central directory entry 签名 0x02014b50。
    if (view.getUint32(offset, true) !== 0x02014b50) throw new Error("zip 中央目录损坏");
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localHeaderOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(data.subarray(offset + 46, offset + 46 + nameLen));

    if (!name.endsWith("/")) {
      if (result.size >= UNZIP_LIMITS.files) throw new Error(`工具包最多包含 ${UNZIP_LIMITS.files} 个文件`);
      // Local file header 签名 0x04034b50，读它的 name/extra 长度定位数据起点。
      const localNameLen = view.getUint16(localHeaderOffset + 26, true);
      const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const compressed = data.subarray(dataStart, dataStart + compressedSize);

      let uncompressed: Uint8Array;
      if (method === 0) {
        uncompressed = compressed;
      } else if (method === 8) {
        const stream = new DecompressionStream("deflate-raw");
        const decompressed = await new Response(new Blob([compressed]).stream().pipeThrough(stream)).arrayBuffer();
        uncompressed = new Uint8Array(decompressed);
      } else {
        throw new Error(`不支持的 zip 压缩方式 ${method}（文件 ${name}）`);
      }
      if (uncompressed.byteLength > UNZIP_LIMITS.fileBytes) throw new Error(`工具包文件过大：${name}`);
      total += uncompressed.byteLength;
      if (total > UNZIP_LIMITS.totalBytes) throw new Error("工具包解压后超过 4 MB");
      result.set(name, decoder.decode(uncompressed));
    }

    offset += 46 + nameLen + extraLen + commentLen;
  }

  return result;
}
