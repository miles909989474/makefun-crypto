import { closeSync, fstatSync, mkdirSync, openSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { TextDecoder } from 'node:util';

const filename = 'PREDICTED.json';
const maxBytes = 16_384;
type JsonObject = Record<string, unknown>;

function readInput(path: string): Buffer {
  const fd = openSync(path, 'r');
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) throw new Error('Input must be a regular file');
    if (info.size === 0) throw new Error('Input file is empty');
    if (info.size > maxBytes) throw new Error(`Input exceeds ${maxBytes} bytes`);

    // Read one extra byte to detect growth between stat and read.
    const data = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const count = readSync(fd, data, offset, data.length - offset, null);
      if (count === 0) break;
      offset += count;
    }
    if (offset !== info.size) throw new Error('Input size changed during read');
    return data.subarray(0, offset);
  } finally {
    closeSync(fd);
  }
}

function parseDocument(data: Buffer): unknown {
  let source: string;
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    throw new Error('Input contains invalid UTF-8');
  }
  try {
    return JSON.parse(source);
  } catch {
    // Parser diagnostics can include fragments of the signed document.
    throw new Error('Invalid JSON syntax');
  }
}

function requireObject(value: unknown, name: string): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${name} must be a JSON object`);
  }
  if (Object.keys(value).length === 0) {
    throw new Error(`${name} must be a non-empty object`);
  }
  return value as JsonObject;
}

function validate(input: unknown) {
  const doc = requireObject(input, 'Document');
  for (const key of ['handle', 'order', 'receipt']) {
    if (!Object.hasOwn(doc, key)) throw new Error(`Missing required field: ${key}`);
  }
  if (typeof doc.handle !== 'string' || doc.handle.trim().length === 0) {
    throw new Error('handle must be a non-empty string');
  }
  const order = requireObject(doc.order, 'order');
  const receipt = requireObject(doc.receipt, 'receipt');
  for (const [orderKey, receiptKey] of [
    ['id', 'order_id'],
    ['agent_id', 'agent_id'],
    ['client_order_id', 'client_order_id'],
  ]) {
    if (Object.hasOwn(order, orderKey) && Object.hasOwn(receipt, receiptKey)
        && order[orderKey] !== receipt[receiptKey]) {
      throw new Error(`order.${orderKey} and receipt.${receiptKey} disagree`);
    }
  }
  return { orderFields: Object.keys(order).length, receiptFields: Object.keys(receipt).length };
}

function publish(directory: string, data: Buffer) {
  mkdirSync(directory, { recursive: true });
  const destination = join(directory, filename);
  const temporary = join(directory, `.${filename}.${randomUUID()}`);
  const fd = openSync(temporary, 'wx');
  try {
    try {
      writeFileSync(fd, data);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, destination);
  } catch (error) {
    unlinkSync(temporary);
    throw error;
  }
  return destination;
}

function main() {
  const input = join(process.env.MAKEFUN_BOT_DIR ?? '/bot', filename);
  const directory = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const data = readInput(input);
  const summary = validate(parseDocument(data));
  const output = publish(directory, data);
  console.log(`Validated ${data.length} bytes of UTF-8 JSON, handle present, ` +
    `${summary.orderFields} order fields, ${summary.receiptFields} receipt fields. Copied to ${output}`);
}

try {
  main();
} catch (error) {
  const message = error instanceof Error ? error.message : 'Unexpected error';
  console.error(`${filename}: ${message}`);
  process.exitCode = 1;
}
