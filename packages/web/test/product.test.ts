import assert from "node:assert/strict";
import { test } from "node:test";
import { productName } from "../src/product.ts";

test("the product name is the one decided in D1b", () => {
  assert.equal(productName, "Almond Transfer Lite");
});
