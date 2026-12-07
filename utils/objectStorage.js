/**
 * Image storage on S3-compatible object storage (Contabo Object Storage).
 *
 * The bucket stays private. Images are stored as WebP (full size + thumbnail)
 * and served by this API at "<IMAGE_PROXY_BASE>/media/<key>", which reads the
 * object from the bucket once and keeps a copy on local disk.
 *
 * Enabled when S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY and
 * IMAGE_PROXY_BASE are set; otherwise uploads keep going to ImgBB.
 */
const crypto = require("crypto");
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
} = require("@aws-sdk/client-s3");

let sharp = null;
try {
  sharp = require("sharp");
} catch (e) {
  sharp = null;
}

const ENDPOINT = process.env.S3_ENDPOINT;
const BUCKET = process.env.S3_BUCKET;
const ACCESS_KEY = process.env.S3_ACCESS_KEY;
const SECRET_KEY = process.env.S3_SECRET_KEY;
const PUBLIC_BASE = (process.env.IMAGE_PROXY_BASE || "").replace(/\/+$/, "");
const CACHE_DIR =
  process.env.MEDIA_CACHE_DIR || path.join(__dirname, "..", ".media-cache");

// Everything this project stores lives under "<S3_PREFIX>/" in the bucket, so
// other projects can share the same bucket without mixing files.
const PREFIX = (process.env.S3_PREFIX || "bayajid-pharmacy-pos").replace(/^\/+|\/+$/g, "");
if (!/^[a-z0-9-]+$/.test(PREFIX)) throw new Error(`Invalid S3_PREFIX "${PREFIX}" (use a-z, 0-9, -)`);

const MAX_WIDTH = 2000;
const THUMB_WIDTH = 320;
const WEBP_QUALITY = 80;
// Keys we create: "<prefix>/<folder>/<yyyy>/<mm>/<32 hex>[_thumb].webp" (or another image
// extension). Only keys of this project are ever served.
const KEY_RE = new RegExp(
  `^${PREFIX}\\/[a-z0-9-]+\\/\\d{4}\\/\\d{2}\\/[a-f0-9]{32}(_thumb)?\\.(webp|jpg|jpeg|png|gif)$`
);
const CONTENT_TYPES = {
  webp: "image/webp",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
};

const enabled = Boolean(ENDPOINT && BUCKET && ACCESS_KEY && SECRET_KEY && PUBLIC_BASE);

const client = enabled
  ? new S3Client({
      endpoint: ENDPOINT,
      region: process.env.S3_REGION || "default",
      forcePathStyle: true,
      credentials: { accessKeyId: ACCESS_KEY, secretAccessKey: SECRET_KEY },
    })
  : null;

if (enabled) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  console.log(`🗄️  Object storage enabled: ${ENDPOINT}/${BUCKET}/${PREFIX} (served at ${PUBLIC_BASE}/media)`);
}

const MEDIA_PREFIX = `${PUBLIC_BASE}/media/`;

/** "<prefix>/<folder>/<yyyy>/<mm>/<id>" (no extension). id defaults to a random one. */
function keyBase(folder, id = crypto.randomBytes(16).toString("hex")) {
  if (!/^[a-z0-9-]+$/.test(folder)) throw new Error(`Invalid storage folder "${folder}"`);
  const now = new Date();
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${PREFIX}/${folder}/${yyyy}/${mm}/${id}`;
}

function mediaUrl(key) {
  return `${MEDIA_PREFIX}${key}`;
}

/** True for URLs this server hands out for stored media */
function isMediaUrl(url) {
  return (
    typeof url === "string" &&
    enabled &&
    url.startsWith(MEDIA_PREFIX) &&
    KEY_RE.test(url.slice(MEDIA_PREFIX.length))
  );
}

async function putObject(key, body, contentType) {
  await client.send(
    new PutObjectCommand({
      Bucket: BUCKET,
      Key: key,
      Body: body,
      ContentType: contentType,
      CacheControl: "public, max-age=31536000, immutable",
    })
  );
}

/**
 * Store an image: full size (max 2000px wide) and a thumbnail, both WebP.
 * Returns the same shape as uploadToImageBB so callers need no changes.
 */
async function uploadImage(buffer, fileName = "image", folder = "images") {
  if (!enabled) throw new Error("Object storage is not configured");
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error("Image buffer is empty");

  let full;
  let thumb;
  let width;
  let height;
  let ext = "webp";

  if (sharp) {
    const source = sharp(buffer, { animated: true, limitInputPixels: 100_000_000 }).rotate();
    const fullPipeline = source.clone().resize({ width: MAX_WIDTH, withoutEnlargement: true });
    const { data, info } = await fullPipeline
      .webp({ quality: WEBP_QUALITY, effort: 4 })
      .toBuffer({ resolveWithObject: true });
    full = data;
    width = info.width;
    height = info.pageHeight || info.height;
    thumb = await sharp(buffer, { limitInputPixels: 100_000_000 })
      .rotate()
      .resize({ width: THUMB_WIDTH, withoutEnlargement: true })
      .webp({ quality: 75 })
      .toBuffer();
  } else {
    // No sharp: store the original bytes for both sizes
    const guess = (fileName.split(".").pop() || "").toLowerCase();
    ext = CONTENT_TYPES[guess] ? guess : "jpg";
    full = buffer;
    thumb = buffer;
  }

  const base = keyBase(folder);
  const fullKey = `${base}.${ext}`;
  const thumbKey = `${base}_thumb.${ext}`;
  await Promise.all([
    putObject(fullKey, full, CONTENT_TYPES[ext]),
    putObject(thumbKey, thumb, CONTENT_TYPES[ext]),
  ]);

  const url = mediaUrl(fullKey);
  return {
    success: true,
    url,
    displayUrl: url,
    thumbUrl: mediaUrl(thumbKey),
    deleteUrl: null,
    key: fullKey,
    imageInfo: {
      width,
      height,
      size: full.length,
      extension: ext,
      filename: path.basename(fullKey),
    },
  };
}

const inflight = new Map();

async function fetchToCache(key, cacheFile) {
  const out = await client.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  const body = Buffer.from(await out.Body.transformToByteArray());
  const tmp = `${cacheFile}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmp, body);
  await fsp.rename(tmp, cacheFile);
}

/** Express handler for GET /media/* */
async function serveMedia(req, res) {
  const key = req.params[0] || "";
  if (!enabled || !KEY_RE.test(key)) return res.status(404).end();

  const ext = key.split(".").pop();
  const cacheFile = path.join(
    CACHE_DIR,
    `${crypto.createHash("sha1").update(key).digest("hex")}.${ext}`
  );

  try {
    if (!fs.existsSync(cacheFile)) {
      if (!inflight.has(key)) {
        inflight.set(key, fetchToCache(key, cacheFile).finally(() => inflight.delete(key)));
      }
      await inflight.get(key);
    }
    res.set("Content-Type", CONTENT_TYPES[ext] || "application/octet-stream");
    res.set("Cache-Control", "public, max-age=31536000, immutable");
    res.set("Cross-Origin-Resource-Policy", "cross-origin"); // used by other subdomains
    return res.sendFile(cacheFile);
  } catch (error) {
    const status = error?.$metadata?.httpStatusCode;
    if (status === 404 || error?.name === "NoSuchKey") return res.status(404).end();
    console.error(`Media fetch failed for ${key}: ${error.message}`);
    res.set("Cache-Control", "no-store");
    return res.status(502).end();
  }
}

module.exports = { enabled, PREFIX, uploadImage, serveMedia, isMediaUrl, putObject, mediaUrl, keyBase };
