/**
 * Copy every ImgBB image referenced in MongoDB to object storage (Contabo)
 * and point the database at the new "<IMAGE_PROXY_BASE>/media/..." URLs.
 *
 *   node scripts/migrateImagesToObjectStorage.js --dry-run     # count only
 *   node scripts/migrateImagesToObjectStorage.js --limit 3     # try a few images
 *   node scripts/migrateImagesToObjectStorage.js               # everything
 *   node scripts/migrateImagesToObjectStorage.js --revert scripts/backups/<file>.json
 *
 * Safe to run again: each ImgBB URL always maps to the same object key, and
 * only fields that still hold an ImgBB URL are changed. Every change is written
 * to scripts/backups/ first, which --revert uses to restore the old URLs.
 */
require("dotenv").config();
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const sharp = require("sharp");
const storage = require("../utils/objectStorage");

const IBB_RE = /^https:\/\/i\.ibb\.co\/[A-Za-z0-9]{3,32}\/[^/?#\\]+$/;
const CONCURRENCY = 6;
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const limitArg = args.indexOf("--limit");
const limit = limitArg >= 0 ? parseInt(args[limitArg + 1], 10) : Infinity;
const revertArg = args.indexOf("--revert");

function walk(value, p, found) {
  if (typeof value === "string") {
    if (IBB_RE.test(value)) found.push({ path: p, url: value });
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => walk(v, p ? `${p}.${i}` : String(i), found));
  } else if (value && typeof value === "object" && !(value instanceof Date) && !value._bsontype) {
    for (const [k, v] of Object.entries(value)) walk(v, p ? `${p}.${k}` : k, found);
  }
}

function toId(id) {
  return /^[a-f0-9]{24}$/.test(id) ? new mongoose.Types.ObjectId(id) : id;
}

const FOLDERS = { products: "products", categories: "categories", users: "users", customers: "prescriptions" };

/** Same ImgBB URL -> same key: "<prefix>/<folder>/<yyyy>/<mm>/<md5 of url>.webp" */
function keyFor(url, collection) {
  const folder = FOLDERS[collection] || collection.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  const id = crypto.createHash("md5").update(url).digest("hex");
  return `${storage.keyBase(folder, id)}.webp`;
}

async function copyOne(url, collection) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`ImgBB ${response.status}`);
  const input = Buffer.from(await response.arrayBuffer());
  const output = await sharp(input, { animated: true, limitInputPixels: 100_000_000 })
    .rotate()
    .resize({ width: 2000, withoutEnlargement: true })
    .webp({ quality: 80, effort: 4 })
    .toBuffer();
  const key = keyFor(url, collection);
  await storage.putObject(key, output, "image/webp");
  return { url: storage.mediaUrl(key), before: input.length, after: output.length };
}

async function revert(file) {
  const backup = JSON.parse(fs.readFileSync(file, "utf8"));
  const db = mongoose.connection.db;
  let n = 0;
  for (const c of backup.changes) {
    const r = await db
      .collection(c.collection)
      .updateOne({ _id: toId(c._id), [c.path]: c.new }, { $set: { [c.path]: c.old } });
    n += r.modifiedCount;
  }
  console.log(`Reverted ${n} of ${backup.changes.length} fields`);
}

async function main() {
  if (!storage.enabled) throw new Error("Object storage is not configured (S3_* / IMAGE_PROXY_BASE in .env)");
  await mongoose.connect(process.env.MONGO_URI);
  const db = mongoose.connection.db;

  if (revertArg >= 0) return revert(args[revertArg + 1]);

  // 1. Find every ImgBB URL in every collection
  const refs = [];
  for (const { name } of await db.listCollections().toArray()) {
    for await (const doc of db.collection(name).find({})) {
      const found = [];
      walk(doc, "", found);
      for (const f of found) refs.push({ collection: name, _id: doc._id, ...f });
    }
  }
  const unique = [...new Set(refs.map((r) => r.url))];
  const collectionOf = new Map();
  for (const r of refs) if (!collectionOf.has(r.url)) collectionOf.set(r.url, r.collection);
  console.log(`Found ${refs.length} ImgBB references, ${unique.length} unique images`);
  if (dryRun) return;

  // 2. Copy images to object storage
  const todo = unique.slice(0, limit);
  const mapping = new Map();
  const failed = [];
  let bytesBefore = 0;
  let bytesAfter = 0;
  let next = 0;
  async function worker() {
    while (next < todo.length) {
      const url = todo[next++];
      try {
        const r = await copyOne(url, collectionOf.get(url));
        mapping.set(url, r.url);
        bytesBefore += r.before;
        bytesAfter += r.after;
      } catch (e) {
        failed.push({ url, error: e.message });
      }
      const done = mapping.size + failed.length;
      if (done % 25 === 0 || done === todo.length) console.log(`  copied ${done}/${todo.length}`);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  // 3. Back up, then update the database
  const changes = refs
    .filter((r) => mapping.has(r.url))
    .map((r) => ({ collection: r.collection, _id: String(r._id), path: r.path, old: r.url, new: mapping.get(r.url) }));
  const dir = path.join(__dirname, "backups");
  fs.mkdirSync(dir, { recursive: true });
  const backupFile = path.join(dir, `image-migration-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(backupFile, JSON.stringify({ changes, failed }, null, 2));
  console.log(`Backup written: ${backupFile}`);

  let updated = 0;
  for (const c of changes) {
    const r = await db
      .collection(c.collection)
      .updateOne({ _id: toId(c._id), [c.path]: c.old }, { $set: { [c.path]: c.new } });
    updated += r.modifiedCount;
  }

  console.log(`Copied ${mapping.size} images (${(bytesBefore / 1e6).toFixed(1)} MB -> ${(bytesAfter / 1e6).toFixed(1)} MB as WebP)`);
  console.log(`Updated ${updated} database fields`);
  if (failed.length) {
    console.log(`${failed.length} images could not be copied (left unchanged):`);
    failed.slice(0, 20).forEach((f) => console.log(`  ${f.url}  ${f.error}`));
  }
}

main()
  .catch((e) => {
    console.error("Migration failed:", e.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
