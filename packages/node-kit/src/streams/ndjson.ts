import { Transform, type TransformCallback, type TransformOptions } from 'node:stream';

// lib.d.ts types the result as `string`, but it is `undefined` for functions, symbols, undefined.
const stringify: (value: unknown) => string | undefined = JSON.stringify;
const LF = 0x0a;
const CR = 0x0d;

/** One input line, numbered from 1 (blank lines count but produce no entry). */
export type NdjsonLine =
  | { readonly ok: true; readonly line: number; readonly value: unknown }
  | { readonly ok: false; readonly line: number; readonly error: string };

export interface NdjsonParserOptions {
  /**
   * Maximum bytes buffered for a single line (CR included). Checked on every chunk, before a line
   * terminator is seen: an oversized line yields one error entry and its remaining bytes are
   * discarded up to the next LF, so memory stays bounded whatever the input.
   */
  readonly maxLineBytes: number;
  /** Object high-water mark of the readable side. */
  readonly readableHighWaterMark?: number | undefined;
}

/**
 * Bytes → {@link NdjsonLine} objects. A malformed line produces an error entry instead of failing
 * the stream, so that a consumer can report problems line by line and keep going.
 *
 * Handles LF and CRLF, chunk boundaries anywhere (including inside a multi-byte character), a
 * UTF-8 BOM and a last line without a trailing LF. Invalid UTF-8 is a line error, never
 * silently replaced.
 */
export class NdjsonParser extends Transform {
  readonly #maxLineBytes: number;
  readonly #decoder = new TextDecoder('utf-8', { fatal: true });
  #pending: Buffer[] = [];
  #pendingBytes = 0;
  #discarding = false;
  #lineNumber = 0;

  constructor(options: NdjsonParserOptions) {
    const transformOptions: TransformOptions = { readableObjectMode: true };
    if (options.readableHighWaterMark !== undefined) {
      transformOptions.readableHighWaterMark = options.readableHighWaterMark;
    }
    super(transformOptions);
    if (!Number.isInteger(options.maxLineBytes) || options.maxLineBytes < 1) {
      throw new RangeError('maxLineBytes must be a positive integer');
    }
    this.#maxLineBytes = options.maxLineBytes;
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(LF, start);
      const end = newline === -1 ? chunk.length : newline;
      this.#append(chunk.subarray(start, end));
      if (newline === -1) break;
      this.#endLine();
      start = newline + 1;
    }
    callback();
  }

  override _flush(callback: TransformCallback): void {
    if (this.#pendingBytes > 0 || this.#discarding) this.#endLine();
    callback();
  }

  #append(bytes: Buffer): void {
    if (this.#discarding || bytes.length === 0) return;
    if (this.#pendingBytes + bytes.length > this.#maxLineBytes) {
      this.#discarding = true;
      this.#pending = [];
      this.#pendingBytes = 0;
      this.push({
        ok: false,
        line: this.#lineNumber + 1,
        error: `Line exceeds ${String(this.#maxLineBytes)} bytes`,
      } satisfies NdjsonLine);
      return;
    }
    this.#pending.push(bytes);
    this.#pendingBytes += bytes.length;
  }

  #endLine(): void {
    const line = ++this.#lineNumber;
    if (this.#discarding) {
      this.#discarding = false;
      return;
    }

    let bytes = Buffer.concat(this.#pending, this.#pendingBytes);
    this.#pending = [];
    this.#pendingBytes = 0;
    if (bytes.at(-1) === CR) bytes = bytes.subarray(0, -1);

    let text: string;
    try {
      // Non-streaming decode: each call is independent and drops a leading BOM.
      text = this.#decoder.decode(bytes);
    } catch {
      this.push({ ok: false, line, error: 'Invalid UTF-8' } satisfies NdjsonLine);
      return;
    }
    if (text.trim() === '') return;

    try {
      this.push({ ok: true, line, value: JSON.parse(text) as unknown } satisfies NdjsonLine);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.push({ ok: false, line, error: `Invalid JSON: ${message}` } satisfies NdjsonLine);
    }
  }
}

/**
 * Values → NDJSON bytes, one `JSON.stringify` per line. A value that has no JSON representation
 * (`undefined`, a function, a `BigInt`, a cycle) fails the stream: it is a programming error on
 * the producing side, not bad input.
 */
export class NdjsonSerializer extends Transform {
  constructor(options: { readonly writableHighWaterMark?: number | undefined } = {}) {
    const transformOptions: TransformOptions = { writableObjectMode: true };
    if (options.writableHighWaterMark !== undefined) {
      transformOptions.writableHighWaterMark = options.writableHighWaterMark;
    }
    super(transformOptions);
  }

  override _transform(
    value: unknown,
    _encoding: BufferEncoding,
    callback: TransformCallback,
  ): void {
    let json: string | undefined;
    try {
      json = stringify(value);
    } catch (error) {
      callback(error instanceof Error ? error : new TypeError(String(error)));
      return;
    }
    if (json === undefined) {
      callback(new TypeError(`Value of type ${typeof value} cannot be serialized to JSON`));
      return;
    }
    callback(null, `${json}\n`);
  }
}
