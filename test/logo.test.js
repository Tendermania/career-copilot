import test from "node:test";
import assert from "node:assert/strict";
import { readLogo } from "../lib/sitepage.js";

const reply = (status, headers, body = "") => async () => new Response(status >= 300 && status < 400 ? null : body, { status, headers });

test("a company logo is kept as a data URL", async () => {
  const data = await readLogo("https://acme.example.com/favicon.ico", reply(200, { "content-type": "image/png" }, "PNG"));
  assert.equal(data, `data:image/png;base64,${Buffer.from("PNG").toString("base64")}`);
});

test("a logo address can't reach this computer's network, even by redirect, and must be an image", async () => {
  await assert.rejects(() => readLogo("http://127.0.0.1/x.png"), /private network/);
  await assert.rejects(() => readLogo("https://acme.example.com/a", reply(302, { location: "http://192.168.1.1/x.png" })), /private network/);
  await assert.rejects(() => readLogo("https://acme.example.com/a", reply(200, { "content-type": "text/html" }, "<html>")), /not an image/);
});
