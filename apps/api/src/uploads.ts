import type { FastifyMultipartBaseOptions } from '@fastify/multipart';
import type { FastifyRequest } from 'fastify';
import sharp, { type ResizeOptions } from 'sharp';
import { ApiError } from './errors.ts';

const IMAGE_MAX_PIXELS = 4096 * 4096;
const RASTER_FORMATS = new Set(['png', 'jpeg', 'webp', 'gif']);
const SQUARE_SIZE = 256;
const EMOJI_SIZE = 128;
const STICKER_SIZE = 320;
const STICKER_FORMATS = new Set(['png', 'webp', 'gif']);
const BANNER_WIDTH = 960;
const BANNER_HEIGHT = 384;

const unsupportedImage = () => new ApiError(415, 'UNSUPPORTED_MEDIA', 'Desteklenmeyen dosya türü.');
const unreadableImage = () => new ApiError(415, 'UNSUPPORTED_MEDIA', 'Resim okunamadı. Bozuk ya da çok büyük olabilir.');

// Text fields may come before or after the file in the form.
export async function readUpload(request: FastifyRequest, field: string, maxBytes: number) {
  let upload: { buffer: Buffer; filename: string; mimetype: string } | null = null;
  const fields: Record<string, string> = {};
  // parts() accepts throwFileSizeLimit at runtime, but its type only lists busboy's options.
  const options: FastifyMultipartBaseOptions = {
    limits: { fileSize: maxBytes, files: 1, fields: 10, fieldSize: 1024 },
    throwFileSizeLimit: false,
  };
  for await (const part of request.parts(options)) {
    if (part.type === 'field') {
      if (typeof part.value === 'string') fields[part.fieldname] = part.value;
      continue;
    }
    const buffer = await part.toBuffer();
    if (part.fieldname !== field) continue;
    if (part.file.truncated) {
      throw new ApiError(413, 'PAYLOAD_TOO_LARGE', `Dosya en fazla ${maxBytes / 1024 / 1024} MB olabilir.`);
    }
    upload = { buffer, filename: part.filename, mimetype: part.mimetype };
  }
  if (!upload) throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { [field]: 'Bir dosya seç.' });
  return { ...upload, fields };
}

// metadata() only parses the header, so it runs without the pixel limit; null means "not a
// raster image we handle". Decoding afterwards keeps the limit.
async function rasterMetadata(input: Buffer) {
  const metadata = await sharp(input, { limitInputPixels: false })
    .metadata()
    .catch(() => null);
  if (!metadata || !RASTER_FORMATS.has(metadata.format)) return null;
  const pageHeight = metadata.pageHeight ?? metadata.height;
  if (metadata.width * pageHeight > IMAGE_MAX_PIXELS) throw unreadableImage();
  return { format: metadata.format, width: metadata.width, height: pageHeight, animated: (metadata.pages ?? 1) > 1, orientation: metadata.orientation ?? 1 };
}

// The area a person picked in the crop dialog, as fractions of the upright image: "x,y,width,height".
interface Crop {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function cropOf(fields: Record<string, string>): Crop | null {
  if (fields.crop === undefined) return null;
  const [x, y, width, height] = fields.crop.split(',').map(Number);
  const valid = [x, y, width, height].every((n) => n !== undefined && Number.isFinite(n) && n >= 0 && n <= 1);
  if (!valid || width! <= 0 || height! <= 0 || x! + width! > 1.001 || y! + height! > 1.001) {
    throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { crop: 'Kırpma alanı geçersiz.' });
  }
  return { x: x!, y: y!, width: width!, height: height! };
}

// Animated GIFs and WebPs stay animated. libvips reads only the first frame of an APNG.
async function toWebp(input: Buffer, width: number, height: number, options: ResizeOptions, formats = RASTER_FORMATS, crop: Crop | null = null) {
  const image = await rasterMetadata(input);
  if (!image || !formats.has(image.format)) throw unsupportedImage();
  try {
    const pipeline = sharp(input, { limitInputPixels: IMAGE_MAX_PIXELS, animated: image.animated });
    if (!image.animated) pipeline.autoOrient();
    if (crop) {
      // Animated images are never rotated; for a still one EXIF orientations 5-8 swap its sides.
      const turned = !image.animated && image.orientation >= 5;
      const [fullWidth, fullHeight] = turned ? [image.height, image.width] : [image.width, image.height];
      const left = Math.min(fullWidth - 1, Math.round(crop.x * fullWidth));
      const top = Math.min(fullHeight - 1, Math.round(crop.y * fullHeight));
      pipeline.extract({
        left,
        top,
        width: Math.max(1, Math.min(fullWidth - left, Math.round(crop.width * fullWidth))),
        height: Math.max(1, Math.min(fullHeight - top, Math.round(crop.height * fullHeight))),
      });
    }
    const buffer = await pipeline.resize(width, height, options).webp().toBuffer();
    return { buffer, animated: image.animated };
  } catch {
    throw unreadableImage();
  }
}

// Without a crop the image is cut to the middle.
const toCoverWebp = async (input: Buffer, width: number, height: number, crop: Crop | null) =>
  (await toWebp(input, width, height, { fit: 'cover' }, RASTER_FORMATS, crop)).buffer;

// Server icons and avatars: any accepted image becomes a 256x256 WebP.
export const toSquareWebp = (input: Buffer, crop: Crop | null = null) => toCoverWebp(input, SQUARE_SIZE, SQUARE_SIZE, crop);

// Profile and server banners, 5:2 like the card they sit on.
export const toBannerWebp = (input: Buffer, crop: Crop | null = null) => toCoverWebp(input, BANNER_WIDTH, BANNER_HEIGHT, crop);

// Custom emoji: a 128x128 WebP.
export const toEmojiWebp = (input: Buffer) =>
  toWebp(input, EMOJI_SIZE, EMOJI_SIZE, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } });

// Stickers keep their aspect ratio within 320x320 and are never enlarged; no JPEG (no transparency).
export const toStickerWebp = (input: Buffer) =>
  toWebp(input, STICKER_SIZE, STICKER_SIZE, { fit: 'inside', withoutEnlargement: true }, STICKER_FORMATS);

// Message images are re-encoded in their own format so EXIF/GPS metadata is dropped (sharp keeps
// none unless asked). GIFs are stored untouched to keep animation; they carry no EXIF.
export async function processImageAttachment(input: Buffer) {
  const image = await rasterMetadata(input);
  if (!image) return null;
  const contentType = `image/${image.format}`;
  if (image.format === 'gif') return { buffer: input, contentType, width: image.width, height: image.height };

  const pipeline = sharp(input, { limitInputPixels: IMAGE_MAX_PIXELS, animated: image.animated });
  // Rotating animated images only supports 180 degrees, and animated WebPs rarely carry EXIF.
  if (!image.animated) pipeline.autoOrient();
  if (image.format === 'png') pipeline.png();
  else if (image.format === 'jpeg') pipeline.jpeg({ quality: 90 });
  else pipeline.webp({ quality: 90 });
  try {
    const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
    return { buffer: data, contentType, width: info.width, height: info.pageHeight ?? info.height };
  } catch {
    throw unreadableImage();
  }
}

const startsWith = (buffer: Buffer, signature: string, offset = 0) =>
  buffer.subarray(offset, offset + signature.length).toString('latin1') === signature;

// Non-image files are served with a type only when their content matches a known media or
// document signature; the client's type just picks audio vs video for shared containers and
// marks plain text. Anything else is application/octet-stream (and downloads).
export function fileContentType(buffer: Buffer, clientMimetype: string) {
  const client = clientMimetype.split(/[;,]/)[0]?.trim().toLowerCase() ?? '';
  if (startsWith(buffer, '%PDF-')) return 'application/pdf';
  if (startsWith(buffer, 'PK\x03\x04') || startsWith(buffer, 'PK\x05\x06')) return 'application/zip';
  if (startsWith(buffer, 'ftyp', 4)) return client === 'audio/mp4' ? 'audio/mp4' : 'video/mp4';
  if (startsWith(buffer, '\x1A\x45\xDF\xA3')) return client === 'audio/webm' ? 'audio/webm' : 'video/webm';
  if (startsWith(buffer, 'OggS')) return 'audio/ogg';
  if (startsWith(buffer, 'RIFF') && startsWith(buffer, 'WAVE', 8)) return 'audio/wav';
  if (startsWith(buffer, 'fLaC')) return 'audio/flac';
  if (startsWith(buffer, 'ID3') || (buffer[0] === 0xff && ((buffer[1] ?? 0) & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (client === 'text/plain' && !buffer.includes(0)) return 'text/plain';
  return 'application/octet-stream';
}

// Voice messages must be audio-only recordings: WebM/Matroska with an Opus or Vorbis track and no
// video codec, Ogg Opus/Vorbis without Theora, or MP4 whose only handlers are sound. Codec ids sit
// in the first bytes of WebM and Ogg; MP4 handler boxes can be anywhere (moov may come last).
const MATROSKA_VIDEO_CODECS = ['V_VP8', 'V_VP9', 'V_AV1', 'V_MPEG', 'V_THEORA', 'V_MS/', 'V_UNCOMPRESSED'];

function mp4Handlers(buffer: Buffer) {
  const handlers = new Set<string>();
  for (let at = buffer.indexOf('hdlr'); at !== -1; at = buffer.indexOf('hdlr', at + 4)) {
    // hdlr box: type, version+flags (4), pre_defined (4), handler_type (4).
    handlers.add(buffer.subarray(at + 12, at + 16).toString('latin1'));
  }
  return handlers;
}

export function voiceContentType(buffer: Buffer) {
  const head = buffer.subarray(0, 64 * 1024);
  const has = (marker: string) => head.includes(marker, 0, 'latin1');
  if (startsWith(buffer, '\x1A\x45\xDF\xA3')) {
    return (has('A_OPUS') || has('A_VORBIS')) && !MATROSKA_VIDEO_CODECS.some(has) ? 'audio/webm' : null;
  }
  if (startsWith(buffer, 'OggS')) return (has('OpusHead') || has('\x01vorbis')) && !has('\x80theora') ? 'audio/ogg' : null;
  if (startsWith(buffer, 'ftyp', 4)) {
    const handlers = mp4Handlers(buffer);
    return handlers.has('soun') && !handlers.has('vide') ? 'audio/mp4' : null;
  }
  return null;
}

// Soundboard clips: MP3, Ogg (Opus/Vorbis), WAV or audio-only M4A. The duration comes from the
// container (Ogg granule, WAV data size, MP4 mvhd) or from counting MP3 frames, the way decoders
// read them; null means the format is not one of these or its length can't be read. Clients also
// stop playback at the limit, so a file whose metadata understates its length still can't run on.
export function soundboardAudio(buffer: Buffer): { contentType: string; durationMs: number } | null {
  let contentType: string | null = null;
  let seconds: number | null = null;
  if (startsWith(buffer, 'RIFF') && startsWith(buffer, 'WAVE', 8)) {
    contentType = 'audio/wav';
    seconds = wavSeconds(buffer);
  } else if (startsWith(buffer, 'OggS')) {
    contentType = voiceContentType(buffer);
    seconds = contentType ? oggSeconds(buffer) : null;
  } else if (startsWith(buffer, 'ftyp', 4)) {
    contentType = voiceContentType(buffer);
    seconds = contentType ? mp4Seconds(buffer) : null;
  } else if (fileContentType(buffer, '') === 'audio/mpeg') {
    contentType = 'audio/mpeg';
    seconds = mp3Seconds(buffer);
  }
  if (!contentType || seconds === null || !Number.isFinite(seconds) || seconds <= 0) return null;
  return { contentType, durationMs: Math.ceil(seconds * 1000) };
}

function wavSeconds(buffer: Buffer) {
  let byteRate = 0;
  for (let at = 12; at + 8 <= buffer.length; ) {
    const id = buffer.toString('latin1', at, at + 4);
    const size = buffer.readUInt32LE(at + 4);
    if (id === 'fmt ' && at + 20 <= buffer.length) byteRate = buffer.readUInt32LE(at + 16);
    // Streaming writers leave the data size at 0xFFFFFFFF; the bytes present are what plays.
    if (id === 'data') return byteRate > 0 ? Math.min(size, buffer.length - at - 8) / byteRate : null;
    at += 8 + size + (size % 2);
  }
  return null;
}

// Walks every page; a second logical stream (or bytes between pages) is refused.
function oggSeconds(buffer: Buffer) {
  let serial: number | null = null;
  let granule = -1n;
  let at = 0;
  while (at + 27 <= buffer.length) {
    if (!startsWith(buffer, 'OggS', at) || buffer[at + 4] !== 0) return null;
    const segments = buffer[at + 26]!;
    if (at + 27 + segments > buffer.length) break;
    let body = 0;
    for (let i = 0; i < segments; i++) body += buffer[at + 27 + i]!;
    const pageSerial = buffer.readUInt32LE(at + 14);
    if (serial !== null && pageSerial !== serial) return null;
    serial = pageSerial;
    const pageGranule = buffer.readBigInt64LE(at + 6);
    if (pageGranule !== -1n) granule = pageGranule;
    at += 27 + segments + body;
  }
  if (granule < 0n) return null;
  const opus = buffer.indexOf('OpusHead', 0, 'latin1');
  if (opus !== -1 && opus + 12 <= buffer.length) return (Number(granule) - buffer.readUInt16LE(opus + 10)) / 48000;
  const vorbis = buffer.indexOf('\x01vorbis', 0, 'latin1');
  if (vorbis !== -1 && vorbis + 16 <= buffer.length) {
    const rate = buffer.readUInt32LE(vorbis + 12);
    return rate > 0 ? Number(granule) / rate : null;
  }
  return null;
}

// Follows the box tree to moov/mvhd instead of searching for the bytes, which may occur in mdat.
function mp4Seconds(buffer: Buffer) {
  function child(type: string, start: number, end: number): [number, number] | null {
    for (let at = start; at + 8 <= end; ) {
      let size = buffer.readUInt32BE(at);
      let header = 8;
      if (size === 1) {
        if (at + 16 > end) return null;
        size = Number(buffer.readBigUInt64BE(at + 8));
        header = 16;
      } else if (size === 0) size = end - at;
      if (size < header) return null;
      if (buffer.toString('latin1', at + 4, at + 8) === type) return [at + header, Math.min(at + size, end)];
      at += size;
    }
    return null;
  }
  const moov = child('moov', 0, buffer.length);
  const mvhd = moov && child('mvhd', moov[0], moov[1]);
  if (!mvhd) return null;
  const [at, end] = mvhd;
  const v1 = buffer[at] === 1;
  if (at + (v1 ? 32 : 20) > end) return null;
  const timescale = buffer.readUInt32BE(at + (v1 ? 20 : 12));
  const duration = v1 ? Number(buffer.readBigUInt64BE(at + 24)) : buffer.readUInt32BE(at + 16);
  return timescale > 0 ? duration / timescale : null;
}

const MP3_BITRATES = {
  v1l1: [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  v1l2: [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  v1l3: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  v2l1: [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  v2l23: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const MP3_SAMPLE_RATES: Record<number, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

function mp3Frame(buffer: Buffer, at: number) {
  if (at + 4 > buffer.length || buffer[at] !== 0xff || (buffer[at + 1]! & 0xe0) !== 0xe0) return null;
  const version = (buffer[at + 1]! >> 3) & 3;
  const layer = (buffer[at + 1]! >> 1) & 3;
  const bitrateIndex = buffer[at + 2]! >> 4;
  const rateIndex = (buffer[at + 2]! >> 2) & 3;
  const padding = (buffer[at + 2]! >> 1) & 1;
  if (version === 1 || layer === 0 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null;
  const v1 = version === 3;
  const table = layer === 3 ? (v1 ? MP3_BITRATES.v1l1 : MP3_BITRATES.v2l1) : v1 ? (layer === 2 ? MP3_BITRATES.v1l2 : MP3_BITRATES.v1l3) : MP3_BITRATES.v2l23;
  const bitrate = table[bitrateIndex]! * 1000;
  const sampleRate = MP3_SAMPLE_RATES[version]![rateIndex]!;
  const samples = layer === 3 ? 384 : layer === 2 || v1 ? 1152 : 576;
  const length = layer === 3 ? (Math.floor((12 * bitrate) / sampleRate) + padding) * 4 : Math.floor(((samples / 8) * bitrate) / sampleRate) + padding;
  return { length, seconds: samples / sampleRate };
}

// Decoders resync past junk, so every chain of frames in the file counts, not only the first one.
// A lone header-looking pair of bytes is not a frame unless the next frame follows it.
function mp3Seconds(buffer: Buffer) {
  let at = 0;
  if (startsWith(buffer, 'ID3') && buffer.length >= 10) {
    const size = ((buffer[6]! & 0x7f) << 21) | ((buffer[7]! & 0x7f) << 14) | ((buffer[8]! & 0x7f) << 7) | (buffer[9]! & 0x7f);
    at = 10 + size + (buffer[5]! & 0x10 ? 10 : 0);
  }
  let seconds = 0;
  let frames = 0;
  let inChain = false;
  while (at + 4 <= buffer.length) {
    const frame = mp3Frame(buffer, at);
    const next = frame && at + frame.length;
    if (frame && next !== null && (inChain || next === buffer.length || mp3Frame(buffer, next))) {
      seconds += frame.seconds;
      frames++;
      at = next;
      inChain = true;
    } else {
      at++;
      inChain = false;
    }
  }
  return frames > 0 ? seconds : null;
}
