import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compareTaskIds, parseTaskIdFromFilename, taskIdKey } from "../task-id.js";

const ULID = "01JABCDEFGHJKMNPQRSTVWXYZ0";

describe("task ids", () => {
  it("parses numeric and ULID prefixes, and nothing else", () => {
    assert.equal(parseTaskIdFromFilename("0042-fix-it.md"), "0042");
    assert.equal(parseTaskIdFromFilename(`${ULID.toLowerCase()}-x.md`), ULID.toLowerCase());
    for (const name of [
      "README.md",
      "notes-about-x.md",
      "0042-x.txt",
      "0042-a/b.md",
      "01JIL-x.md",
    ]) {
      assert.equal(parseTaskIdFromFilename(name), null, name);
    }
  });

  it("keys drop zero padding and fold ULID case", () => {
    assert.equal(taskIdKey("0042"), "42");
    assert.equal(taskIdKey("0000"), "0");
    assert.equal(taskIdKey(ULID.toLowerCase()), ULID);
  });

  it("orders numeric ids by value, before ULIDs", () => {
    const ids = [ULID, "0100", "9", "0042", "01JAAAAAAAAAAAAAAAAAAAAAAA"];
    assert.deepEqual(ids.sort(compareTaskIds), [
      "9",
      "0042",
      "0100",
      "01JAAAAAAAAAAAAAAAAAAAAAAA",
      ULID,
    ]);
    assert.equal(compareTaskIds("42", "0042"), 0);
  });
});
