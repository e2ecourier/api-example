// All checks run offline, with no partner credentials.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { connect, payment, prepare } from "./example.mjs";
import { createShop } from "./shop.mjs";

test("only cash orders tell the rider to collect money", () => {
  assert.equal(payment("prepaid"), undefined);
  for (const mode of ["cod", "split", "refused"])
    assert.deepEqual(payment(mode), {
      method: "cash",
      cod_amount_minor: 175000,
    });
  for (const channel of ["mpesa", "card"])
    assert.deepEqual(payment(channel), {
      method: "merchant_direct",
      channel,
      amount_minor: 175000,
    });
  assert.throws(() => payment("other"));
});

const fixture = {
  CLIENT_ID: "sb_fixture",
  CLIENT_SECRET: "sk_test_placeholder",
};
const quiet = () => {};
test("reject production and unknown hosts before sending credentials", async () => {
  for (const SANDBOX_URL of [
    "https://api.end2endcourier.com",
    "https://example.org",
  ]) {
    let calls = 0;
    await assert.rejects(
      connect("check", { ...fixture, SANDBOX_URL }, () => calls++, quiet),
      /sandbox example/,
    );
    assert.equal(calls, 0);
  }
});

function mockApi(calls, enabled = true) {
  return async (url, options) => {
    assert.equal(options.redirect, "error");
    assert.equal(new URL(url).origin, "https://sandbox.end2endcourier.com");
    const path = new URL(url).pathname;
    calls.push({ path, ...options });
    if (path === "/oauth/token") {
      assert.equal(options.body.get("grant_type"), "client_credentials");
      assert.match(options.headers.Authorization, /^Basic /);
      return Response.json({ access_token: "at_test_example" });
    }
    assert.equal(options.headers.Authorization, "Bearer at_test_example");
    if (path.endsWith("/account"))
      return Response.json({
        environment: "sandbox",
        currency: "KES",
        client_id: fixture.CLIENT_ID,
        scopes: calls[0].body.get("scope").split(" "),
      });
    if (path.endsWith("/account/cod"))
      return Response.json({
        cod_enabled: enabled,
        billing: "business_wallet",
        max_cod_amount_minor: 200000,
      });
    if (path.endsWith("/quotes"))
      return Response.json({
        quote_id: "qt_demo",
        expires_at: new Date(Date.now() + 300000).toISOString(),
        price: { currency: "KES", transport_fee_minor: 18865 },
      });
    if (path.endsWith("/deliveries"))
      return Response.json(
        {
          delivery_id: "demo",
          price: { transport_fee_minor: 18865 },
          driver_collect_minor: 0,
        },
        { status: 201 },
      );
    if (path.endsWith("/events"))
      return Response.json({
        merchant_payment_status: "pending",
        driver_collect_minor: 0,
      });
    if (path.endsWith("/payment/confirm"))
      return Response.json({ merchant_payment_status: "confirmed" });
    if (path.endsWith("/tracking"))
      return Response.json({ status: "delivered" });
    if (path.endsWith("/collection"))
      return Response.json({
        cash_status: "not_required",
        merchant_payment_status: "confirmed",
      });
    assert.fail("Unexpected API call");
  };
}

test("disabled COD stops before a quote or booking", async () => {
  const calls = [];
  await assert.rejects(
    prepare("cod", fixture, mockApi(calls, false), quiet),
    /cannot book/,
  );
  assert.equal(calls.length, 3);
});

test("merchant payment, explicit confirmation and safe booking replay", async () => {
  const calls = [],
    lines = [];
  const checkout = await prepare("mpesa", fixture, mockApi(calls), (line) =>
    lines.push(line),
  );
  assert.equal(checkout.summary.riderCashKES, 0);
  assert.equal(checkout.summary.merchantDueKES, 1750);
  assert.equal(checkout.summary.transportKES, 188.65);
  assert.equal(calls.at(-1).path, "/v1/partners/quotes");
  assert.ok(calls[0].body.get("scope").includes("payments:confirm"));
  const result = await checkout.book();
  assert.equal(result.merchant, "confirmed");
  const posts = calls.filter((c) => c.path.endsWith("/deliveries"));
  assert.equal(posts.length, 2);
  assert.equal(posts[0].body, posts[1].body);
  const keys = calls.map((c) => c.headers["Idempotency-Key"]).filter(Boolean);
  assert.equal(keys[0], keys[1]);
  assert.equal(new Set(keys).size, keys.length - 1);
  assert.equal(JSON.parse(posts[0].body).collection.channel, "mpesa");
  assert.doesNotMatch(lines.join(" "), /at_test|sk_test|Basic |Bearer /);
});

test("local checkout rejects foreign origins and runs double-clicks once", async (t) => {
  let booked = 0;
  const server = createShop(async () => ({
    summary: { expires: new Date(Date.now() + 300000).toISOString() },
    book: async () => ({ delivery: ++booked }),
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port;
  const submit = (path, origin = base) =>
    fetch(base + path, {
      method: "POST",
      headers: { origin, "X-Demo": "checkout" },
    });
  assert.equal(
    (await submit("/quote/prepaid", "https://example.org")).status,
    403,
  );
  const { id } = await (await submit("/quote/prepaid")).json();
  await Promise.all(
    [1, 2].map(async () =>
      assert.equal((await submit("/book/" + id)).status, 200),
    ),
  );
  assert.equal(booked, 1);
});
