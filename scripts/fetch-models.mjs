import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const DEFAULT_MANIFEST_PATH = path.join(REPO_ROOT, "src", "models", "manifest.json");
const DEFAULT_OUT_DIR = path.join(REPO_ROOT, "public", "models");

async function sha256File(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

async function fileExists(filePath) {
  try {
    const info = await stat(filePath);
    return info.isFile();
  } catch {
    return false;
  }
}

async function safeUnlink(filePath) {
  try {
    await unlink(filePath);
  } catch (err) {
    if (err && err.code !== "ENOENT") {
      throw err;
    }
  }
}

async function downloadAndHash(response, destPath) {
  const hash = createHash("sha256");

  if (response.body) {
    const readable = Readable.fromWeb(response.body);
    const out = createWriteStream(destPath);

    try {
      await new Promise((resolve, reject) => {
        readable.on("data", (chunk) => {
          hash.update(chunk);
        });
        readable.on("error", reject);
        out.on("error", reject);
        out.on("finish", resolve);
        readable.pipe(out);
      });
    } catch (err) {
      out.destroy();
      await safeUnlink(destPath);
      throw err;
    }

    return hash.digest("hex");
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  hash.update(buffer);
  await writeFile(destPath, buffer);
  return hash.digest("hex");
}

export async function fetchModels({
  manifestPath = DEFAULT_MANIFEST_PATH,
  outDir = DEFAULT_OUT_DIR,
  fetchImpl = globalThis.fetch
} = {}) {
  const raw = await readFile(manifestPath, "utf8");
  const manifest = JSON.parse(raw);

  await mkdir(outDir, { recursive: true });

  for (const [key, entry] of Object.entries(manifest)) {
    const entryRemoteOnly = entry.remoteOnly === true;
    const assets = Array.isArray(entry.assets) ? entry.assets : [entry];
    for (const asset of assets) {
      const { localFile, url, sha256 } = asset;
      const remoteOnly = entryRemoteOnly || asset.remoteOnly === true;
      if (!localFile || path.basename(localFile) !== localFile) {
        throw new Error(`Invalid localFile for model "${key}": ${localFile}`);
      }

      const destPath = path.join(outDir, localFile);

      if (remoteOnly) {
        await safeUnlink(destPath);
        console.log(`[skip] ${localFile} (remoteOnly)`);
        continue;
      }

      if (await fileExists(destPath)) {
        const existingDigest = await sha256File(destPath);
        if (existingDigest === sha256) {
          console.log(`[ok] ${localFile} already verified (${sha256})`);
          continue;
        }
        console.log(`[refetch] ${localFile} digest mismatch on disk; re-downloading`);
      }

      console.log(`[fetch] ${localFile} <- ${url}`);
      const response = await fetchImpl(url);
      if (!response.ok) {
        throw new Error(`Failed to fetch ${localFile} (${url}): HTTP ${response.status}`);
      }

      const actualDigest = await downloadAndHash(response, destPath);
      if (actualDigest !== sha256) {
        await safeUnlink(destPath);
        throw new Error(
          `SHA-256 mismatch for ${localFile}: expected ${sha256}, got ${actualDigest}`
        );
      }

      console.log(`[verified] ${localFile} (${actualDigest})`);
    }
  }
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  fetchModels().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
