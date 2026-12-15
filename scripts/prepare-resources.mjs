import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, writeFile, readFile, rename } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { resolve, join } from "node:path";

const destination = resolve(process.argv[2] ?? "work/开源软件精选");
const projects = [
  { slug: "localsend", name: "LocalSend", repository: "localsend/localsend", tag: "v1.18.2", file: "LocalSend-1.18.2-windows-x86-64.zip", license: "LICENSE", licenseName: "Apache-2.0" },
  { slug: "flow-launcher", name: "Flow Launcher", repository: "Flow-Launcher/Flow.Launcher", tag: "v2.1.4", file: "Flow-Launcher-Portable.zip", license: "LICENSE", licenseName: "MIT" },
  { slug: "notepad4", name: "Notepad4", repository: "zufuliu/notepad4", tag: "v26.10r6392", file: "Notepad4_HD_zh-Hans_x64_v26.10r6392.zip", license: "License.txt", licenseName: "BSD-3-Clause and bundled component notices" },
];
const digests = {
  localsend: "737aab1829d901e1d798cddd1e5fdc06ba9dfcc9ea50cfe3805e047005d5e71a",
  "flow-launcher": "32cd448751863eca7a4fa9ee282bb6fe4e617ec1c8f23af707796a72279ba1d8",
  notepad4: "dc455a1b951482401cfdd5a94ef13d017cd5ad0a3312c665b1648db39588d74a",
};
const digest = (bytes) => bytes && createHash("sha256").update(bytes).digest("hex");

await mkdir(destination, { recursive: true });
const manifest = [];
for (const project of projects) {
  const folder = join(destination, project.name, project.tag);
  await mkdir(folder, { recursive: true });
  const sourceUrl = `https://github.com/${project.repository}/releases/download/${project.tag}/${project.file}`;
  const licenseUrl = `https://raw.githubusercontent.com/${project.repository}/${project.tag}/${project.license}`;
  const filePath = join(folder, project.file);
  const sourceNote = join(folder, "来源与校验.txt");
  const licensePath = join(folder, "LICENSE.txt");
  const localLicense = await readFile(licensePath, "utf8").catch(() => "");
  if (!localLicense.trim()) {
    const license = await fetch(licenseUrl, { signal: AbortSignal.timeout(30_000) });
    if (!license.ok) throw new Error(`Cannot obtain version-matched license for ${project.name}: ${license.status}`);
    await writeFile(licensePath, await license.text());
  }
  const partial = `${filePath}.part`;
  const expected = digests[project.slug];
  let bytes = await readFile(filePath).catch(() => undefined);
  if (digest(bytes) !== expected) {
    bytes = await readFile(partial).catch(() => undefined);
    if (digest(bytes) !== expected) {
      const response = await fetch(sourceUrl, { signal: AbortSignal.timeout(240_000) });
      if (!response.ok || !response.body) throw new Error(`Download failed for ${project.name}: ${response.status}`);
      await pipeline(response.body, createWriteStream(partial));
      bytes = await readFile(partial);
    }
    if (digest(bytes) !== expected) throw new Error(`GitHub release digest mismatch for ${project.name}`);
    await rename(partial, filePath);
  }
  const sha256 = expected;
  const entry = { ...project, sourceUrl, licenseUrl, sha256, bytes: bytes.length, filePath: `${project.name}/${project.tag}/${project.file}`, preparedAt: new Date().toISOString() };
  manifest.push(entry);
  await writeFile(sourceNote, [
    `${project.name} ${project.tag}`, `原始发布包：${project.file}`, `官方来源：${sourceUrl}`, `项目：https://github.com/${project.repository}`,
    `许可证：${project.licenseName}`, `对应版本许可：${licenseUrl}`, `SHA-256：${sha256}`, `文件大小：${bytes.length} bytes`,
    "原始压缩包未修改。解压后应保留其许可证及第三方组件声明。",
    "本地计算的 SHA-256 与 GitHub 发布附件公布值一致。",
    "这是非官方整理副本，不代表原项目为本站背书。",
  ].join("\r\n"));
  console.log(`${project.name}: ${bytes.length} bytes prepared`);
}
await writeFile(join(destination, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log(`Resources prepared at ${destination}`);
