import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { FastifyBaseLogger } from 'fastify';
import { env } from './env.ts';

const s3 = new S3Client({
  endpoint: env.S3_ENDPOINT,
  // SeaweedFS ignores the region, but the SDK requires one to sign requests.
  region: 'us-east-1',
  forcePathStyle: true,
  credentials: { accessKeyId: env.S3_ACCESS_KEY, secretAccessKey: env.S3_SECRET_KEY },
  // The SDK waits forever by default; a stuck store must fail the upload instead of hanging it.
  requestHandler: { connectionTimeout: 5_000, requestTimeout: 60_000 },
});

export const fileUrl = (key: string) => `/files/${key}`;

export async function putFile(key: string, body: Buffer, contentType: string, contentDisposition?: string) {
  await s3.send(
    new PutObjectCommand({
      Bucket: env.S3_BUCKET,
      Key: key,
      Body: body,
      ContentType: contentType,
      ContentDisposition: contentDisposition,
    }),
  );
}

// Streams a local file up; a single PUT, so the store must accept objects of its size.
export async function putLocalFile(key: string, path: string, contentType: string) {
  const { size } = await stat(path);
  await s3.send(
    new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: key, Body: createReadStream(path), ContentLength: size, ContentType: contentType }),
  );
  return size;
}

export async function readFile(key: string) {
  const object = await s3.send(new GetObjectCommand({ Bucket: env.S3_BUCKET, Key: key }));
  if (!object.Body) throw new Error(`object ${key} has no body`);
  return { body: object.Body as Readable, size: object.ContentLength ?? null };
}

// Content type and disposition come along with the object.
export async function copyFile(fromKey: string, toKey: string) {
  await s3.send(new CopyObjectCommand({ Bucket: env.S3_BUCKET, CopySource: `${env.S3_BUCKET}/${fromKey}`, Key: toKey }));
}

// A leftover object only wastes space, so failed deletes are logged instead of failing the caller.
export async function deleteFiles(keys: string[], log: FastifyBaseLogger) {
  await Promise.all(
    keys.map((key) =>
      s3
        .send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: key }))
        .catch((err: unknown) => log.error({ err, key }, 'file delete failed')),
    ),
  );
}
