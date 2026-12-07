import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { unzipTextFiles } from "./zip";

function zipFixture(entries: Record<string, string>): ArrayBuffer {
  const u16 = (value: number) => { const buffer = Buffer.alloc(2); buffer.writeUInt16LE(value); return buffer; };
  const u32 = (value: number) => { const buffer = Buffer.alloc(4); buffer.writeUInt32LE(value); return buffer; };
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [path, text] of Object.entries(entries)) {
    const name = Buffer.from(path);
    const data = Buffer.from(text);
    const compressed = deflateRawSync(data);
    const header = Buffer.concat([
      u32(0x04034b50), u16(20), u16(0x800), u16(8), u16(0), u16(0),
      u32(0), u32(compressed.length), u32(data.length), u16(name.length), u16(0), name, compressed,
    ]);
    local.push(header);
    central.push(Buffer.concat([
      u32(0x02014b50), u16(20), u16(20), u16(0x800), u16(8), u16(0), u16(0),
      u32(0), u32(compressed.length), u32(data.length), u16(name.length), u16(0), u16(0),
      u16(0), u16(0), u32(0), u32(offset), name,
    ]));
    offset += header.length;
  }
  const centralData = Buffer.concat(central);
  const buffer = Buffer.concat([...local, centralData,
    u32(0x06054b50), u16(0), u16(0), u16(entriesCount(entries)), u16(entriesCount(entries)),
    u32(centralData.length), u32(offset), u16(0)]);
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
}

const entriesCount = (entries: Record<string, string>) => Object.keys(entries).length;

describe("面板工具 zip 解包", () => {
  it("读取 deflate 文本条目", async () => {
    const files = await unzipTextFiles(zipFixture({ "manifest.json": '{"id":"demo"}', "panel.js": "export default 1;", "assets/icon.svg": "<svg/>" }));
    expect(files.get("manifest.json")).toBe('{"id":"demo"}');
    expect(files.get("panel.js")).toBe("export default 1;");
    expect(files.get("assets/icon.svg")).toBe("<svg/>");
  });

  it("拒绝非 zip 输入", async () => {
    await expect(unzipTextFiles(new TextEncoder().encode("not a zip").buffer as ArrayBuffer)).rejects.toThrow("不是有效的 zip 文件");
  });
});
