// Node.js 22.21.1+. Only this backend receives the sandbox credentials.
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";

const primary = "https://sandbox.end2endcourier.com";
const alternate = "https://end2endcourier-sandbox.web.app";
const api = "/v1/partners";
const balance = 225000 - 50000; // KES 2,250 order less KES 500 already paid
export const scenarios = [
  "prepaid",
  "cod",
  "split",
  "refused",
  "mpesa",
  "card",
];

export function payment(mode) {
  if (!scenarios.includes(mode)) throw Error("Unknown payment scenario.");
  if (mode === "prepaid") return undefined;
  if (["mpesa", "card"].includes(mode))
    return { method: "merchant_direct", channel: mode, amount_minor: balance };
  return { method: "cash", cod_amount_minor: balance };
}

export async function connect(
  mode,
  env = process.env,
  send = fetch,
  log = console.log,
) {
  const { CLIENT_ID, CLIENT_SECRET, SANDBOX_URL = primary } = env;
  if (![primary, alternate].includes(SANDBOX_URL))
    throw Error("Choose a listed E2E sandbox URL.");
  if (!/^sb_[\w-]+$/.test(CLIENT_ID) || !/^sk_test_[\w-]+$/.test(CLIENT_SECRET))
    throw Error(
      "Set CLIENT_ID and CLIENT_SECRET from the approved sandbox application.",
    );

  const collection = mode === "check" ? undefined : payment(mode);
  const cash = collection?.method === "cash";
  const direct = collection?.method === "merchant_direct";
  const permissions = ["deliveries:read"];
  if (mode !== "check")
    permissions.push("quotes:write", "deliveries:write", "sandbox:simulate");
  if (cash) permissions.push("cod:write");
  if (direct) permissions.push("payments:confirm");

  // Trace only request paths and status codes. Never log credentials or bodies.
  async function request(path, headers, body) {
    const method = body ? "POST" : "GET";
    const response = await send(SANDBOX_URL + path, {
      method,
      headers,
      body,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    log(method + " " + path + " → " + response.status);
    const data = await response.json().catch(() => {
      throw Error("Expected a JSON response from the sandbox.");
    });
    if (!response.ok)
      throw Error(
        [response.status, data.code ?? data.error, data.request_id]
          .filter(Boolean)
          .join(" "),
      );
    return data;
  }

  const basic = Buffer.from(CLIENT_ID + ":" + CLIENT_SECRET).toString("base64");
  const grant = await request(
    "/oauth/token",
    { Authorization: "Basic " + basic },
    new URLSearchParams({
      grant_type: "client_credentials",
      scope: permissions.join(" "),
    }),
  );
  if (!/^at_test_[\w-]+$/.test(grant.access_token))
    throw Error("Expected a sandbox token.");
  const auth = { Authorization: "Bearer " + grant.access_token };
  const get = (path) => request(api + path, auth);
  const post = (path, body, key) =>
    request(
      path,
      {
        ...auth,
        "Content-Type": "application/json",
        ...(key && { "Idempotency-Key": key }),
      },
      JSON.stringify(body),
    );

  const account = await get("/account");
  if (
    account.environment !== "sandbox" ||
    account.currency !== "KES" ||
    account.client_id !== CLIENT_ID ||
    !permissions.every((p) => account.scopes.includes(p))
  )
    throw Error("Unexpected account, currency or permissions.");
  const policy = await get("/account/cod");
  if (
    cash &&
    !(
      policy.cod_enabled &&
      policy.billing === "business_wallet" &&
      policy.max_cod_amount_minor >= balance
    )
  )
    throw Error("This shop cannot book the example cash amount.");
  return { get, post, collection, codEnabled: policy.cod_enabled };
}

// Quote first. Keep the exact body and key for any retry of this order.
export async function prepare(
  mode,
  env = process.env,
  send = fetch,
  log = console.log,
) {
  const { get, post, collection } = await connect(mode, env, send, log);
  const quote = await post(api + "/quotes", {
    service: "bike",
    pickup: { address: "Example shop, Westlands", lat: -1.2676, lng: 36.8108 },
    dropoff: {
      address: "Example reception, Parklands",
      lat: -1.2601,
      lng: 36.8244,
    },
    parcel: { description: "Sealed parcel", weight_grams: 1200 },
  });
  const fee = quote.price.transport_fee_minor;
  if (
    !quote.quote_id ||
    quote.price.currency !== "KES" ||
    !Number.isSafeInteger(fee) ||
    fee < 0 ||
    !Date.parse(quote.expires_at)
  )
    throw Error("Unexpected quote.");
  const key = randomUUID();
  const order = {
    quote_id: quote.quote_id,
    external_order_id: "SHOP-" + randomUUID(),
    pickup_contact: { name: "Demo shop", phone: "+254000000001" },
    recipient: { name: "Demo buyer", phone: "+254000000002" },
    ...(collection && { collection }),
  };
  const summary = {
    reference: order.external_order_id,
    expires: quote.expires_at,
    transportKES: fee / 100,
    riderCashKES: (collection?.cod_amount_minor ?? 0) / 100,
    merchantDueKES: (collection?.amount_minor ?? 0) / 100,
  };

  async function book() {
    if (!(Date.parse(summary.expires) > Date.now()))
      throw Error("Quote expired. Confirm a new price.");
    const submit = () => post(api + "/deliveries", order, key);
    const delivery = await submit();
    const id = delivery.delivery_id;
    if (
      !id ||
      delivery.driver_collect_minor !== summary.riderCashKES * 100 ||
      delivery.price.transport_fee_minor !== fee
    )
      throw Error("Unexpected collection or transport fee.");
    // Demonstrate a lost response. Both requests must yield one booking.
    if ((await submit()).delivery_id !== id)
      throw Error("Duplicate delivery detected.");
    log("Retry returned the same delivery ID.");
    const path = "/deliveries/" + encodeURIComponent(id);
    log("Tracking · " + (await get(path + "/tracking")).status);

    // Everything below simulates a single test delivery. Never run this on live orders.
    const event = (action, amount_minor) =>
      post(
        "/sandbox/v1" + path + "/events",
        { action, ...(amount_minor && { amount_minor }) },
        randomUUID(),
      );
    await event("assigned");
    await event("picked_up");
    if (mode === "refused") {
      await event("refused");
    } else {
      if (!summary.riderCashKES) {
        const atDoor = await event("at_door");
        if (summary.merchantDueKES) {
          if (
            atDoor.merchant_payment_status !== "pending" ||
            atDoor.driver_collect_minor !== 0
          )
            throw Error("Unexpected merchant payment instruction.");
          // Fictional success only. Real merchants must verify a matching payment
          // with their provider before confirming it to E2E.
          const confirmation = await post(
            api + path + "/payment/confirm",
            {
              currency: "KES",
              channel: collection.channel,
              amount_minor: collection.amount_minor,
              payment_reference: "TEST-" + randomUUID(),
            },
            randomUUID(),
          );
          if (confirmation.merchant_payment_status !== "confirmed")
            throw Error("Hold the parcel.");
          log("Merchant confirmed the simulated payment. Rider cash KES 0.");
        }
      }
      await event("delivered");
      if (summary.riderCashKES) {
        const deposits =
          mode === "split" ? [balance / 2, balance / 2] : [balance];
        for (const amount of deposits) {
          await event("deposit_reported", amount);
          const { simulation } = await event("deposit_approved");
          log(
            "Cash still held · KES " +
              simulation.rider_held_minor / 100 +
              (simulation.rider_paused
                ? " · rider paused"
                : " · rider released"),
          );
        }
        await event("paid");
      }
    }
    const tracking = await get(path + "/tracking");
    const status = await get(path + "/collection");
    return {
      delivery: id,
      status: tracking.status,
      cash: status.cash_status,
      merchant: status.merchant_payment_status,
      settlement: status.settlement_status,
    };
  }
  return { summary, book };
}

async function main() {
  const mode = process.argv[2] ?? "check";
  if (mode === "check") {
    const account = await connect(mode);
    console.log(
      "Connected to the KES sandbox. COD enabled:",
      account.codEnabled,
    );
    return;
  }
  const { summary, book } = await prepare(mode);
  console.table(summary);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(
      "Book this test ride and simulate the scenario? [y/N] ",
    );
    if (/^y(es)?$/i.test(answer.trim())) console.table(await book());
    else console.log("Stopped before booking.");
  } finally {
    rl.close();
  }
}

if (import.meta.main)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
