import assert from 'node:assert/strict';
import { test } from 'node:test';

import { b64ToBytes, bytesLabel, bytesToB64, escapeBytes, textToBytes, unescapeMonitorArg } from './bytes';
import { decodeValue, encodeValue, guessFormat } from './format';
import { parseClientLine, parseInfo, parseKeyspace } from './info';
import { parseNodes, parseRedisUrl } from './redis-url';
import { scriptLines, tokenize } from './tokenize';

const decoder = new TextDecoder();
const words = (line: string) => tokenize(line).map((b) => decoder.decode(b));

test('tokenize: espaços, aspas e escapes como no redis-cli', () => {
  assert.deepEqual(words('SET   chave   valor'), ['SET', 'chave', 'valor']);
  assert.deepEqual(words('SET k "olá mundo"'), ['SET', 'k', 'olá mundo']);
  assert.deepEqual(words(`SET k 'it\\'s'`), ['SET', 'k', "it's"]);
  assert.deepEqual(words('SET k "a\\nb\\t\\"c\\""'), ['SET', 'k', 'a\nb\t"c"']);
  assert.deepEqual(words('SET k ""'), ['SET', 'k', '']);
  assert.deepEqual([...(tokenize('SET k "\\x00\\xff"')[2] ?? [])], [0, 255]);
  assert.throws(() => tokenize('SET k "aberto'), /sem fechar/);
  assert.throws(() => tokenize('SET k "a"b'), /espaço/);
});

test('scriptLines ignora vazias e comentários', () => {
  assert.deepEqual(scriptLines('# cabeçalho\nGET a\n\n  // nota\n HGETALL b  \n'), ['GET a', 'HGETALL b']);
});

test('bytes: base64 ida e volta, rótulo de binário', () => {
  const bytes = Uint8Array.from([0, 1, 254, 255, 65]);
  assert.deepEqual([...b64ToBytes(bytesToB64(bytes))], [...bytes]);
  assert.equal(escapeBytes(bytes), '\\x00\\x01\\xfe\\xffA');
  assert.deepEqual(bytesLabel(textToBytes('user:1')), { text: 'user:1', binary: false });
  assert.equal(bytesLabel(bytes).binary, true);
});

test('formatos: JSON, hex, base64, gzip e msgpack voltam iguais', async () => {
  const json = await decodeValue(textToBytes('{"a":1,"b":[true]}'), 'json');
  assert.ok(json.ok);
  if (json.ok) assert.equal(json.text, '{\n  "a": 1,\n  "b": [\n    true\n  ]\n}');
  assert.equal(decoder.decode(await encodeValue('{ "a": 1 }', 'json')), '{"a":1}');

  const raw = Uint8Array.from([1, 2, 3, 250]);
  const hex = await decodeValue(raw, 'hex');
  assert.ok(hex.ok);
  if (hex.ok) assert.deepEqual([...(await encodeValue(hex.text, 'hex'))], [...raw]);
  assert.deepEqual([...(await encodeValue('AQID+g==', 'base64'))], [...raw]);

  const gz = await encodeValue('{"x":"y"}', 'gzip');
  assert.equal(guessFormat(gz), 'gzip');
  const back = await decodeValue(gz, 'gzip');
  assert.ok(back.ok);
  if (back.ok) assert.equal(back.text, '{\n  "x": "y"\n}');

  const mp = await encodeValue('{"n":1,"s":"a"}', 'msgpack');
  const mpBack = await decodeValue(mp, 'msgpack');
  assert.ok(mpBack.ok);
  if (mpBack.ok) assert.deepEqual(JSON.parse(mpBack.text), { n: 1, s: 'a' });

  const bad = await decodeValue(textToBytes('não é json'), 'json');
  assert.equal(bad.ok, false);
  assert.equal(guessFormat(Uint8Array.from([0xff, 0x00])), 'hex');
  assert.equal(guessFormat(textToBytes('[1,2]')), 'json');
});

test('INFO, keyspace e CLIENT LIST', () => {
  const info = parseInfo('# Server\r\nredis_version:7.2.4\r\nos:Linux\r\n\r\n# Keyspace\r\ndb0:keys=10,expires=2,avg_ttl=0\r\ndb3:keys=1,expires=0,avg_ttl=0\r\n');
  assert.equal(info.server?.redis_version, '7.2.4');
  assert.deepEqual(parseKeyspace(info.keyspace), [
    { db: 0, keys: 10, expires: 2 },
    { db: 3, keys: 1, expires: 0 },
  ]);
  assert.deepEqual(parseClientLine('id=3 addr=127.0.0.1:5000 name= age=12'), {
    id: '3',
    addr: '127.0.0.1:5000',
    name: '',
    age: '12',
  });
});

test('URL do Redis e lista de nós', () => {
  const c = parseRedisUrl('rediss://default:s%40nha@cache.exemplo.com:6380/2');
  assert.equal(c.host, 'cache.exemplo.com');
  assert.equal(c.port, 6380);
  assert.equal(c.password, 's@nha');
  assert.equal(c.username, 'default');
  assert.equal(c.db, 2);
  assert.equal(c.tls, true);
  assert.equal(parseRedisUrl('redis://localhost').port, 6379);
  assert.throws(() => parseRedisUrl('http://x'), /redis:\/\//);
  assert.deepEqual(parseNodes('a:1, b c:3 [::1]:7000', 26379), [
    { host: 'a', port: 1 },
    { host: 'b', port: 26379 },
    { host: 'c', port: 3 },
    { host: '::1', port: 7000 },
  ]);
});

test('MONITOR: desfaz os escapes do Redis e lê UTF-8', () => {
  assert.equal(unescapeMonitorArg('ol\\xc3\\xa1 mundo'), 'olá mundo');
  assert.equal(unescapeMonitorArg('a\\"b\\nc'), 'a"b\nc');
  assert.equal(unescapeMonitorArg('sem escape'), 'sem escape');
});
