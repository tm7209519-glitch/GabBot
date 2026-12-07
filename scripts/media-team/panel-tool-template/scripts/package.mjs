// 将 Vite dist 打成主应用可导入的 zip；只包含构建产物，不携带源码或依赖。
import { cpSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
const dist = join(root, "dist");
cpSync(join(root, "manifest.json"), join(dist, "manifest.json"));

const crcTable = Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let i = 0; i < 8; i++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  return crc >>> 0;
});
const crc32 = (buffer) => {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};
const u16 = (value) => { const buffer = Buffer.alloc(2); buffer.writeUInt16LE(value); return buffer; };
const u32 = (value) => { const buffer = Buffer.alloc(4); buffer.writeUInt32LE(value >>> 0); return buffer; };
const files = [];
const walk = (directory, prefix = "") => {
  for (const name of readdirSync(directory).sort()) {
    const file = join(directory, name);
    const path = prefix ? `${prefix}/${name}` : name;
    if (statSync(file).isDirectory()) walk(file, path);
    else if (statSync(file).isFile()) files.push({ path, data: readFileSync(file) });
  }
};
walk(dist);

const local = [];
const central = [];
let offset = 0;
for (const file of files) {
  const name = Buffer.from(file.path, "utf8");
  const compressed = deflateRawSync(file.data, { level: 9 });
  const crc = crc32(file.data);
  const header = Buffer.concat([
    u32(0x04034b50), u16(20), u16(0x800), u16(8), u16(0), u16(0),
    u32(crc), u32(compressed.length), u32(file.data.length), u16(name.length), u16(0), name, compressed,
  ]);
  local.push(header);
  central.push(Buffer.concat([
    u32(0x02014b50), u16(20), u16(20), u16(0x800), u16(8), u16(0), u16(0),
    u32(crc), u32(compressed.length), u32(file.data.length), u16(name.length), u16(0), u16(0),
    u16(0), u16(0), u32(0), u32(offset), name,
  ]));
  offset += header.length;
}
const centralData = Buffer.concat(central);
const zip = Buffer.concat([
  ...local, centralData,
  u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length),
  u32(centralData.length), u32(offset), u16(0),
]);
const release = join(root, "release");
mkdirSync(release, { recursive: true });
const output = join(release, `${manifest.id}-${manifest.version}.zip`);
writeFileSync(output, zip);
console.log(`panel tool package: ${output}`);
