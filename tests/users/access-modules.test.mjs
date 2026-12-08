import test from "node:test";
import assert from "node:assert/strict";
import {
  ACCESS_FAMILIES,
  ACCESS_SECTIONS,
  ACCESS_SECTION_KEYS,
  expandAccessKeys,
  familyForSection,
  normaliseModuleKeys,
} from "../../src/lib/access-modules.ts";

test("every access family is complete and covers at least one section", () => {
  assert.ok(ACCESS_FAMILIES.length >= 10, "the access list needs the school modules");
  const keys = ACCESS_FAMILIES.map((family) => family.key);
  assert.equal(new Set(keys).size, keys.length, "the family keys must be unique");
  for (const family of ACCESS_FAMILIES) {
    assert.ok(family.label, "a family needs a label");
    assert.ok(family.hint, "a family needs a hint for the administrator");
    assert.ok(family.menuLabels.length, "a family must cover at least one sidebar section");
  }
});

test("a tick is one sidebar section, not a whole family", () => {
  assert.equal(ACCESS_SECTIONS.length, ACCESS_SECTION_KEYS.length);
  assert.equal(new Set(ACCESS_SECTION_KEYS).size, ACCESS_SECTION_KEYS.length, "the sections must be unique");
  assert.ok(ACCESS_SECTION_KEYS.includes("Reporting Area"), "Reporting Area is its own tick");
  assert.ok(ACCESS_SECTION_KEYS.includes("Grades & Reports"), "Grades & Reports is its own tick");
  assert.equal(familyForSection("Reporting Area")?.key, "reporting");
  assert.equal(familyForSection("Nothing Here"), null);
});

test("only known sections survive the access list", () => {
  const modules = normaliseModuleKeys(["Fee Payment", "not-a-section", "Reporting Area", "Fee Payment"]);
  // The list keeps the order of the access list, not the order of the input.
  assert.deepEqual(modules, ["Fee Payment", "Reporting Area"]);
  assert.deepEqual(normaliseModuleKeys("Fee Payment"), []);
  assert.deepEqual(normaliseModuleKeys(undefined), []);
});

test("grants that were stored per family keep the sections they covered", () => {
  // An account saved before the list worked per section had a family key.
  assert.deepEqual(expandAccessKeys(["reporting"]), ["Reporting Area", "Grades & Reports"]);
  assert.deepEqual(normaliseModuleKeys(["reporting"]), ["Reporting Area", "Grades & Reports"]);
  assert.deepEqual(normaliseModuleKeys(["admission", "Fee Payment"]), ["Admission Management", "Fee Payment"]);
});
