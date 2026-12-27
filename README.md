# PDF purchase order to checked order

A sales team gets purchase orders as PDFs by email and retypes them into the ERP all day. This demo reads the PDF, checks it, and leaves a person one screen to approve.

Live: https://po-to-order.hassanabrar.com (demo data, online until 10 January 2027)

## How it works

1. **The AI only reads.** It copies the order into a fixed JSON shape. It has no tools and cannot enter anything.
2. **Plain code decides.** [`src/check.ts`](src/check.ts) checks part numbers, contract prices, units and box sizes, sums, duplicate PO numbers, and that every part number, quantity, price and total the AI returned is printed in the PDF.
3. **A person approves.** The server runs the checks again on approval. An order with an open issue is refused, and approving twice returns the same order.
4. **One database per customer.** Each customer is its own Durable Object with its own SQLite database. There is no tenant column to forget.
5. **It learns from corrections.** Match a customer's own part number once and it is used for that customer's next order.

## What the evals changed

`npm run evals` reads 14 orders with the live model and compares each field with a hand-written answer. Results from the last run are in [`public/evals.json`](public/evals.json): 64 of 64 fields on four held-out orders, 163 of 170 on the ten sample orders used while tuning. It is a small test on invented orders.

- The first model wrote "Our reference OJ-2207" as the PO number, so a duplicate order passed. The checks now require the PO number to be printed in the PDF.
- That model also followed an instruction planted in a PDF and set prices to 0.01. The checks stopped it. The current model ignores the planted text.
- The current model reads 2.85 as 285 in the order written as a letter. That error is still there, on purpose: the checks stop the order and show why.

## What is faked or left out

The ERP is simulated. There is no email inbox and no OCR, so scanned PDFs are refused. There is no login: each browser gets its own private workspace, deleted a day after its last order is read.

## Run it

```sh
npm install
npm test
npx wrangler dev     # the AI binding needs a Cloudflare account
npm run samples      # rebuild the sample PDFs
MODEL=<model in wrangler.jsonc> npm run evals   # with wrangler dev running
```

Stack: TypeScript, Cloudflare Workers, Durable Objects (SQLite), Workers AI, Hono, PDF.js.

Built by Hassan Abrar, [hassanabrar.com](https://hassanabrar.com)
