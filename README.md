# E2E Courier · Partner API example

Book a fictional bike ride from Westlands to Parklands in Nairobi. Use the browser checkout to follow the API calls or run the same steps from your terminal. The demo uses Node.js built-ins. No npm install, Postman account, real riders or payment provider required.

[Apply for access](https://portal.end2endcourier.com/developers) · [API reference](https://portal.end2endcourier.com/developers#reference) · [Diagrams & examples](https://portal.end2endcourier.com/developers#diagrams) · [AI guide](https://portal.end2endcourier.com/developers#ai) · [Guided sandbox](https://portal.end2endcourier.com/developers#sandbox)

## 1. Get ready

Install Node.js 22.21.1 or newer. Clone the example or [download the ZIP](https://github.com/e2ecourier/api-example/archive/refs/heads/main.zip). The tests run offline with fictional data and require no credentials.

```sh
git clone https://github.com/e2ecourier/api-example.git
cd api-example
node --test example.test.mjs
```

In **Partner API → API access**, apply once with your business name and use case. If your application is already approved, skip this step. Choose **Sandbox keys → Generate client secret**. Save the secret immediately. It is displayed once.

Supply the two values to your **Node process** through your secret store or a private local file named `.env` in this folder. Replace the placeholders below. Never commit this file or send credentials to a browser, chat or support ticket.

```dotenv
CLIENT_ID=replace_with_sandbox_client_id
CLIENT_SECRET=replace_with_sandbox_client_secret
```

This example only calls `https://sandbox.end2endcourier.com`. No URL setting is required. If you set `SANDBOX_URL` for an earlier version, remove it. The example rejects other hosts and redirects.

## 2. Check access and start the checkout

```sh
node --env-file=.env example.mjs check
node --env-file=.env shop.mjs
```

Open [the checkout](http://127.0.0.1:8787). Select **Prepaid in full**, then **Get a quote**. Check the transport fee. Only **Confirm and simulate delivery** books the ride. Watch the request trace for a repeated booking returning the same delivery ID. Stop the local server with Ctrl+C.

For a terminal-only run, use `node --env-file=.env example.mjs split`. Review the quote and enter `y` to book. Replace `split` with any scenario below. Omit `--env-file=.env` if you already supply environment variables.

## 3. Compare six scenarios

The example parcel costs KES 2,250. Except for prepaid orders, the shopper has already paid KES 500. Transport is a separate charge to the shop. API amounts use integer Kenyan cents, so KES 1,750 is `175000`.

| Scenario | What happens at the door | Expected outcome |
| --- | --- | --- |
| `prepaid` | Already paid in full | Rider collects zero |
| `cod` | Rider collects KES 1,750 | Full verified deposit releases rider |
| `split` | Rider collects KES 1,750 | First verified KES 875 leaves a hold. Second clears it |
| `refused` | Buyer declines | No cash collected, booking cancelled |
| `mpesa` | Buyer pays the shop by M-Pesa | Rider waits for confirmation and collects zero |
| `card` | Buyer pays the shop by card | Same confirmation rule as M-Pesa |

## 4. Follow one order in the code

- [checkout.html](checkout.html) sends only a scenario and a local quote reference to [shop.mjs](shop.mjs). The server holds credentials and booking state in memory.
- [example.mjs](example.mjs) exchanges the client ID and secret via `POST /oauth/token` using HTTP Basic and `grant_type=client_credentials`. The resulting bearer token lasts up to 15 minutes. A dashboard token cannot authorize merchant payment confirmation.
- The backend checks the sandbox account and COD capability, quotes a fictional route, then books with an external order ID and an `Idempotency-Key`. Quotes last five minutes. Each deliberate new checkout creates a new test order.
- The simulator advances the rider. It requires `sandbox:simulate`. Cash additionally needs `cod:write`. Merchant confirmation needs `payments:confirm`. Follow tracking and collection separately.

```mermaid
sequenceDiagram
    actor Buyer
    participant Shop as Shop backend
    participant API as E2E sandbox
    Buyer->>Shop: Get a quote
    Shop->>API: POST /oauth/token
    API-->>Shop: Scoped bearer token
    Shop->>API: GET /v1/partners/account and /account/cod
    Shop->>API: POST /v1/partners/quotes
    Shop-->>Buyer: Transport fee and payment instructions
    Buyer->>Shop: Confirm price
    Shop->>API: POST /v1/partners/deliveries with saved key
    API-->>Shop: delivery_id
    Shop->>API: Replay identical body and key
    API-->>Shop: Same delivery_id
    Shop->>API: Simulate assignment and pickup
    alt Cash on delivery
        Shop->>API: Simulate collection and verified deposits or refusal
    else Direct merchant payment
        Shop->>API: Simulate arrival, confirm test payment, then hand over
    else Prepaid
        Shop->>API: Simulate arrival and handover
    end
    Shop->>API: GET tracking and collection
    Shop-->>Buyer: Delivery and settlement status
```

**Keep this demo local.** The shop has no user authentication or persistent storage. In a real integration, authenticate the shopper, store the exact body and retry key before sending, reconcile uncertain results by `external_order_id`, and reuse valid tokens. Confirm merchant payments only after verifying the matching provider transaction. All payment confirmations and rider events here are simulations. Keep the request ID for support and exclude tokens, secrets and personal data.

## 5. Move your own backend to production

One approval covers both environments for customers. In [API access](https://portal.end2endcourier.com/developers#production), choose **Production keys → Generate live secret**. Keep the live credentials in your backend’s secret store. This demo cannot dispatch live orders.

Use `https://api.end2endcourier.com` in your own backend. Verify HTTPS, exchange the live credentials at `POST /oauth/token` and check `GET /v1/partners/account` for `production` and `partner_wallet` before booking. Live bookings are prepaid bike deliveries only. Fund the shop wallet first. A successful booking charges the fare and dispatches a rider. Keep cash collection and merchant payment at delivery in the sandbox.
