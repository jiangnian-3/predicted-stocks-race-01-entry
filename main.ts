import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const inputRoot = process.env['MAKEFUN_BOT_DIR'] ?? '/bot';
const outputRoot = process.env['MAKEFUN_OUTPUT_DIR'] ?? '/output';
const inputPath = resolve(inputRoot, 'PREDICTED.json');
const outputPath = resolve(outputRoot, 'PREDICTED.json');
const bytes = readFileSync(inputPath);
const document = JSON.parse(bytes.toString('utf8'));

if (document === null || typeof document !== 'object' || Array.isArray(document)) {
  throw new Error('PREDICTED.json must contain one JSON object');
}
if (typeof document.handle !== 'string' || typeof document.order?.client_order_id !== 'string') {
  throw new Error('PREDICTED.json is missing its agent binding');
}
if (document.receipt?.client_order_id !== document.order.client_order_id) {
  throw new Error('PREDICTED.json binding receipt does not match its order');
}
if (!/^[a-f0-9]{64}$/i.test(document.receipt?.body_hash ?? '') ||
    typeof document.receipt?.signature !== 'string' || document.receipt.signature.length < 80) {
  throw new Error('PREDICTED.json binding receipt is incomplete');
}

mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, bytes);
const copied = readFileSync(outputPath);
const digest = (data) => createHash('sha256').update(data).digest('hex');
if (!bytes.equals(copied) || digest(bytes) !== digest(copied)) {
  throw new Error('the output is not an exact copy of PREDICTED.json');
}
