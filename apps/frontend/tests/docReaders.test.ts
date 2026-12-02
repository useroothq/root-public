// Permissions on a document (GET-1182): the faces the list and the picker show are exactly the people
// the API lets open it.
//
// Run: node --test apps/frontend/tests/docReaders.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readersOf, type DocPerson } from "../src/lib/docReaders.ts";

const people: DocPerson[] = [
  { id: "op", name: "Olive", admin: true }, { id: "owner", name: "Otto", admin: true },
  { id: "rep", name: "Rae", teams: ["sdr"] }, { id: "csm", name: "Cy", teams: ["customer_success"] }, { id: "ae", name: "Abe" },
];
const ids = (xs: DocPerson[]) => xs.map((p) => p.id);

test("everyone, creator first", () => {
  assert.deepEqual(ids(readersOf({ visibility: "workspace", created_by: "ae" }, people)), ["ae", "op", "owner", "rep", "csm"]);
});
test("operators are the owners and admins", () => {
  assert.deepEqual(ids(readersOf({ visibility: "operators", created_by: "op" }, people)), ["op", "owner"]);
});
test("only me is the creator", () => {
  assert.deepEqual(ids(readersOf({ visibility: "boxes", created_by: "rep" }, people)), ["rep"]);
});
test("specific people: the people and teams named, the creator and admins", () => {
  assert.deepEqual(ids(readersOf({ visibility: "people", created_by: "op", shared_user_ids: ["ae"], shared_roles: ["sdr"] }, people)), ["op", "owner", "rep", "ae"]);
  assert.deepEqual(ids(readersOf({ visibility: "people", created_by: "op", shared_user_ids: [], shared_roles: [] }, people)), ["op", "owner"]);
});
