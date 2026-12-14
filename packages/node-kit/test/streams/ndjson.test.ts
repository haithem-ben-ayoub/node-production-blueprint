import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { test } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { NdjsonParser, NdjsonSerializer, type NdjsonLine } from '../../src/index.ts';

async function parse(chunks: readonly (string | Buffer)[], maxLineBytes = 1_024) {
  const entries: NdjsonLine[] = [];
  await pipeline(
    Readable.from(chunks.map((chunk) => (typeof chunk === 'string' ? Buffer.from(chunk) : chunk))),
    new NdjsonParser({ maxLineBytes }),
    async (source: AsyncIterable<NdjsonLine>) => {
      for await (const entry of source) entries.push(entry);
    },
  );
  return entries;
}

async function serialize(values: readonly unknown[]): Promise<string> {
  let output = '';
  await pipeline(
    Readable.from(values),
    new NdjsonSerializer(),
    async (source: AsyncIterable<Buffer>) => {
      for await (const chunk of source) output += chunk.toString('utf8');
    },
  );
  return output;
}

test('parses lines split at every byte, including inside a multi-byte character', async () => {
  const bytes = Buffer.from('{"name":"Bédouin 🐪"}\n{"n":2}\n');
  const chunks = [...bytes].map((byte) => Buffer.from([byte]));
  assert.deepEqual(await parse(chunks), [
    { ok: true, line: 1, value: { name: 'Bédouin 🐪' } },
    { ok: true, line: 2, value: { n: 2 } },
  ]);
});

test('handles CRLF, skips blank lines without renumbering, flushes a last line without LF', async () => {
  assert.deepEqual(await parse(['{"a":1}\r\n\r\n   \n{"b":', '2}']), [
    { ok: true, line: 1, value: { a: 1 } },
    { ok: true, line: 4, value: { b: 2 } },
  ]);
});

test('reports a malformed line with its number and keeps parsing', async () => {
  const entries = await parse(['{"a":1}\nnot json\n{"c":3}\n']);
  assert.equal(entries.length, 3);
  const [first, second, third] = entries;
  assert.deepEqual(first, { ok: true, line: 1, value: { a: 1 } });
  assert.ok(second && !second.ok);
  assert.equal(second.line, 2);
  assert.match(second.error, /^Invalid JSON/);
  assert.deepEqual(third, { ok: true, line: 3, value: { c: 3 } });
});

test('reports invalid UTF-8 instead of replacing it silently', async () => {
  const invalid = Buffer.from([0x22, 0xff, 0x22, 0x0a]);
  assert.deepEqual(await parse([invalid, '{"ok":true}\n']), [
    { ok: false, line: 1, error: 'Invalid UTF-8' },
    { ok: true, line: 2, value: { ok: true } },
  ]);
});

test('ignores a UTF-8 byte order mark', async () => {
  assert.deepEqual(await parse(['﻿{"a":1}\n']), [{ ok: true, line: 1, value: { a: 1 } }]);
});

test('accepts a line of exactly maxLineBytes', async () => {
  assert.deepEqual(await parse(['"123456"\n'], 8), [{ ok: true, line: 1, value: '123456' }]);
});

test('flags an oversized line before its terminator arrives, then recovers', async () => {
  const parser = new NdjsonParser({ maxLineBytes: 8 });
  const entries: NdjsonLine[] = [];
  parser.on('data', (entry: NdjsonLine) => entries.push(entry));

  parser.write('{"payload":"0123456789'); // no LF yet: the limit is checked on arrival
  await tick();
  assert.deepEqual(entries, [{ ok: false, line: 1, error: 'Line exceeds 8 bytes' }]);

  parser.write('ABCDEFGHIJKLMNOPQRSTUVWXYZ"}\n{"b":2}\n');
  parser.end();
  await new Promise((resolve) => parser.on('end', resolve));
  assert.deepEqual(entries, [
    { ok: false, line: 1, error: 'Line exceeds 8 bytes' },
    { ok: true, line: 2, value: { b: 2 } },
  ]);
});

test('an oversized last line without LF yields a single error entry', async () => {
  assert.deepEqual(await parse(['{"a":1}\n', 'x'.repeat(50)], 10), [
    { ok: true, line: 1, value: { a: 1 } },
    { ok: false, line: 2, error: 'Line exceeds 10 bytes' },
  ]);
});

test('rejects an invalid maxLineBytes', () => {
  assert.throws(() => new NdjsonParser({ maxLineBytes: 0 }), RangeError);
});

test('serializes one JSON document per line', async () => {
  assert.equal(await serialize([{ a: 1 }, 'x', 0, [true]]), '{"a":1}\n"x"\n0\n[true]\n');
});

test('round-trips through serializer and parser', async () => {
  const values = [
    { id: 1, title: 'Écrire les ADR' },
    { id: 2, tags: ['a', 'b'] },
  ];
  const entries = await parse([await serialize(values)]);
  assert.deepEqual(
    entries.map((entry) => (entry.ok ? entry.value : entry.error)),
    values,
  );
});

test('fails the stream on values without a JSON representation', async () => {
  await assert.rejects(serialize([() => 1]), TypeError);
  await assert.rejects(serialize([1n]), TypeError);
  const cycle: Record<string, unknown> = {};
  cycle['self'] = cycle;
  await assert.rejects(serialize([cycle]), TypeError);
});

test('backpressure: a slow sink pauses the producer instead of buffering everything', async () => {
  const total = 200;
  const payload = 'x'.repeat(16 * 1_024); // ~16 KiB per line
  let produced = 0;
  let written = 0;
  let maxInFlight = 0;

  const source = new Readable({
    objectMode: true,
    highWaterMark: 1,
    read() {
      if (produced === total) {
        this.push(null);
        return;
      }
      produced++;
      maxInFlight = Math.max(maxInFlight, produced - written);
      this.push({ id: produced, payload });
    },
  });
  const slowSink = new Writable({
    highWaterMark: 1_024,
    write(_chunk, _encoding, callback) {
      written++;
      setImmediate(callback);
    },
  });

  await pipeline(source, new NdjsonSerializer({ writableHighWaterMark: 1 }), slowSink);

  assert.equal(written, total);
  // Without backpressure the source would run ahead by all 200 objects (~3.2 MiB). With it, the
  // lead is capped by the buffers between the stages (~64 KiB serializer readable side + 1 + 1).
  assert.ok(maxInFlight <= 10, `producer ran ${String(maxInFlight)} objects ahead of the sink`);
});
