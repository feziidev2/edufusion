import test from "node:test";
import assert from "node:assert/strict";
import { validateUserInput } from "../../src/lib/user-account.ts";

test("a new account needs a name, a valid email and a long enough password", () => {
  assert.match(validateUserInput({}).error, /name/i);
  assert.match(validateUserInput({ name: "Test User", email: "not-an-email", password: "password123" }).error, /email/i);
  assert.match(validateUserInput({ name: "Test User", email: "test@example.com", password: "short" }).error, /password/i);
  assert.match(validateUserInput({ name: "Test User", email: "test@example.com", password: "password123", role: "superuser" }).error, /access/i);
});

test("a valid account keeps its values and defaults to full access", () => {
  const result = validateUserInput({
    name: "  Test User  ",
    email: "  Test.User@Example.com ",
    password: "password123",
    role: "",
  });

  assert.equal(result.ok, true);
  assert.equal(result.value.name, "Test User");
  assert.equal(result.value.email, "test.user@example.com");
  assert.equal(result.value.role, "admin");
  assert.equal(result.value.campusScope, "All Campuses");
});

test("a password is never echoed back in the result", () => {
  const result = validateUserInput({ name: "Test User", email: "test@example.com", password: "password123" });
  assert.equal(result.ok, true);
  assert.equal("password" in result.value, false);
});
