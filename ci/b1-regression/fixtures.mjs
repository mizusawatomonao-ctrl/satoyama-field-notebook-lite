import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { crc32 } from "node:zlib";

const [, , source] = process.argv;
assert(source, "Usage: node fixtures.mjs <B1 public>");
const read = name => readFileSync(join(source, "tests/sample/input", name));
for (const name of ["a.png", "b.png"]) {
  const data = read(name);
  assert.equal(data.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", name);
  const counts = { IHDR: 0, IDAT: 0, IEND: 0 };
  let last;
  for (let at = 8; at < data.length;) {
    assert(at + 12 <= data.length && last !== "IEND", name);
    const size = data.readUInt32BE(at);
    const chunk = data.toString("ascii", at + 4, at + 8);
    const tail = at + 8 + size;
    assert(Object.hasOwn(counts, chunk) && tail + 4 <= data.length, name);
    assert.equal(crc32(data.subarray(at + 4, tail)), data.readUInt32BE(tail), name);
    if (at === 8) assert.equal(chunk, "IHDR", name);
    if (chunk === "IHDR") {
      assert.equal(size, 13, name);
      assert.equal(data.readUInt32BE(at + 8), 1440, name);
      assert.equal(data.readUInt32BE(at + 12), 960, name);
    }
    if (chunk === "IEND") assert.equal(size, 0, name);
    counts[chunk]++;
    last = chunk;
    at = tail + 4;
  }
  assert(counts.IHDR === 1 && counts.IDAT > 0 && counts.IEND === 1 && last === "IEND", name);
  console.log(`${name}: 1440×960, IHDR×1 IDAT×${counts.IDAT} IEND×1, all chunk CRCs match`);
}

const webm = read("c.webm");
function elements(start, end) {
  const list = [];
  function encoded(at, upper, keepMarker) {
    assert(at < end && webm[at] !== 0, "Invalid EBML integer");
    const width = Math.clz32(webm[at]) - 23;
    assert(width > 0 && width <= upper && at + width <= end);
    const mask = (128 >> (width - 1)) - 1;
    let value = BigInt(keepMarker ? webm[at] : webm[at] & mask);
    for (let offset = 1; offset < width; offset++) value = 256n * value + BigInt(webm[at + offset]);
    const unknown = !keepMarker && value === (1n << BigInt(7 * width)) - 1n;
    return { value, width, unknown };
  }
  for (let at = start; at < end;) {
    const label = encoded(at, 4, true);
    const id = label.value.toString(16);
    at += label.width;
    const size = encoded(at, 8, false);
    at += size.width;
    assert(!size.unknown || id === "18538067");
    assert(size.unknown || size.value <= BigInt(end - at));
    const tail = size.unknown ? end : at + Number(size.value);
    list.push({ id, start: at, end: tail, bytes: webm.subarray(at, tail) });
    at = tail;
  }
  return list;
}
const children = item => elements(item.start, item.end);
const ids = rows => rows.map(item => item.id);
const pick = (rows, id) => {
  const selected = rows.filter(item => item.id === id);
  assert.equal(selected.length, 1, id);
  return selected[0];
};
const number = item => item.bytes.readUIntBE(0, item.bytes.length);
const root = elements(0, webm.length);
assert.deepEqual(ids(root), ["1a45dfa3", "18538067"]);
const header = children(root[0]);
assert.deepEqual(ids(header), ["4286", "42f7", "42f2", "42f3", "4282", "4287", "4285"]);
assert.equal(pick(header, "4282").bytes.toString(), "webm");
const segment = children(root[1]);
assert.deepEqual(ids(segment), ["114d9b74", "ec", "1549a966", "1654ae6b", "1f43b675", "1c53bb6b"]);
assert(pick(segment, "ec").bytes.every(byte => byte === 0));
const info = children(pick(segment, "1549a966"));
assert.deepEqual(ids(info), ["2ad7b1", "4489", "4d80", "5741"]);
for (const id of ["4d80", "5741"]) assert.equal(pick(info, id).bytes.toString(), "Chrome");
const tracks = children(pick(segment, "1654ae6b"));
assert.deepEqual(ids(tracks), ["ae"]);
const track = children(tracks[0]);
assert.deepEqual(ids(track), ["d7", "73c5", "83", "55ee", "86", "e0"]);
assert.equal(number(pick(track, "83")), 1);
assert.equal(pick(track, "86").bytes.toString(), "V_VP8");
const video = children(pick(track, "e0"));
assert.deepEqual(ids(video), ["b0", "ba", "53c0"]);
assert.equal(number(pick(video, "b0")), 640);
assert.equal(number(pick(video, "ba")), 360);
for (const block of children(pick(segment, "1f43b675"))) {
  assert(["e7", "a3", "a0"].includes(block.id), "Cluster element " + block.id);
  if (block.id === "a0") {
    const entries = children(block);
    pick(entries, "a1");
    for (const entry of entries) {
      assert(["a1", "9b", "fb", "75a1"].includes(entry.id), "Block group element " + entry.id);
      if (entry.id === "75a1") {
        const more = children(entry);
        assert.deepEqual(ids(more), ["a6"]);
        const extra = children(more[0]);
        assert.deepEqual(ids(extra), ["ee", "a5"]);
        assert.equal(number(extra[0]), 1);
        assert(extra[1].bytes.length > 0);
      }
    }
  }
}
for (const seek of children(pick(segment, "114d9b74"))) {
  assert.equal(seek.id, "4dbb");
  assert.deepEqual(ids(children(seek)), ["53ab", "53ac"]);
}
for (const cue of children(pick(segment, "1c53bb6b"))) {
  assert.equal(cue.id, "bb");
  const entries = children(cue);
  assert.deepEqual(ids(entries), ["b3", "b7"]);
  assert.deepEqual(ids(children(pick(entries, "b7"))), ["f7", "f1"]);
}
console.log("c.webm: 640×360, one VP8 video track, Chrome mux/writer strings, codec track ID present");
console.log("Container has no title, tags, location, timestamps of recording, attachments or audio; compressed media payload not interpreted");
