# Intention Kernel Live Observatory

This Vue and Express application uses the public exports of the kernel in this checkout. It shows how a user message becomes a capability selection, a grounded response and a committed PostgreSQL checkpoint.

The interface exposes:

- live causal events while Gemini and capabilities are running;
- model tasks, interpreted objectives and the exact message evidence behind them;
- governed plan steps, validated inputs and safe planner reasons;
- capabilities, effects, confirmations, ports and concrete adapters;
- fact values, evidence, provenance and dependency lineage;
- grounding claims, interactions, artifacts, effects and committed checkpoints;
- turn-by-turn navigation and replay controls for earlier messages.

The showcase compiles the same three declarative agents with both capability selection strategies:

- commerce: catalog search, selection, comparison and confirmed quote creation;
- travel: destination discovery, selection, comparison and confirmed itinerary creation;
- support: grounded knowledge, ticket preparation, non-disruptive questions, confirmed ticket creation and status lookup.

The project deliberately keeps domain operations outside the kernel. Capabilities own business contracts and use injected ports; Gemini proposes intentions and writes natural grounded responses; the kernel validates schemas, dependencies, confirmation, state transitions, effects and causal events.

## Requirements

- Node.js 22 and npm 10
- Docker with Compose
- a Gemini API key, or an OpenRouter key with `SHOWCASE_MODEL_PROVIDER=openrouter`

From the repository root, open `examples/showcase`, copy `.env.example` to `.env` and set the key for your chosen provider. Run the following commands in that directory.

```bash
docker compose up -d --wait postgres
npm run kernel:install
npm run db:migrate
npm run dev
```

Open `http://127.0.0.1:4311`. The API remains available on `http://127.0.0.1:4310`.

`npm run build && npm start` serves the compiled interface and API together on `PORT` (default `4310`). For local port conflicts, set `PORT` and `SHOWCASE_UI_PORT` in `.env`. The development proxy follows `PORT`.

## Try the scenarios

### In the live observatory

Open the [local observatory](http://127.0.0.1:4311) and choose an agent. Open **Scenario guide**, click **Load first message** to copy the example into the empty message field, then send it. Send each follow-up as a separate turn. Select a turn to inspect its plan, capabilities and results.

| Agent | What to try | What to look for |
| --- | --- | --- |
| Commerce | Find laptops up to $1,500 and compare the first two. Select **Nimbus Pro 14**, ask for a quote for two units, then confirm. | The first turn runs both search and comparison. The product click submits the option and interaction IDs. After confirmation, **Quote** shows the quantity and total. |
| Travel | Find destinations in Portugal for up to $150 per night and compare the first two. Select **Lisbon** and ask for an itinerary from June 10 to June 14, 2027. Confirm when prompted. | Compare the nightly rates for Lisbon and Porto in **Destination comparison**. Check the destination and dates in **Itinerary**. |
| Support | Ask what to do about a declined card. Then ask the agent to prepare a ticket titled “Payment declined” and explain that the payment still fails after you checked the balance and billing address. Ask it to submit the ticket. Before confirming, ask “How long do approved refunds take?” Then confirm and ask for the ticket status. | The first answer draws on the **Declined card** article. The agent answers the refund question while keeping the ticket confirmation pending. After confirmation, compare the status reply with **Support ticket**. |

**Compare selection strategies.** Start a fresh Commerce session using **New conversation** (+). Turn off **Use decision models**, send the guide's first message and click a product. Save the session URL. Start another Commerce session, turn on **Use decision models** and repeat the same message and product choice. In each search turn, open **Model returned** (`model.completed`) for `capability.select` to see which provider and model answered. Compare the plan, the products returned and the saved selection. You can also switch strategies between turns in the same session.

The switch controls `capability.select`. Other chat tasks use the configured chat model. With Gemini, the selector tries Gemini Decisions first and can also try Perplexity Decider if an OpenRouter key is present. With OpenRouter, it tries the configured decision model, which defaults to Perplexity Decider. If the decision models fail or return an unusable response, selection can fall back to the chat model.

**Inspect an image.** Click **Attach**, choose a screenshot with legible text and ask “What does the screenshot say?” You can also send the image on its own. In the trace, look for `media.inspect`, which sends the image to the configured vision provider. Compare the answer with the screenshot in **Images**. Reload the session URL to see the image and conversation history again. Each message supports up to three JPEG, PNG or WebP images, up to 4 MiB each. With OpenRouter, choose a chat model that accepts images.

### On the public site

The [Intention Kernel homepage](https://simtlix.github.io/intention-kernel/) features four example conversations. From `examples/showcase`, return to the repository root to run them with Node.js 22 and npm 10.

```powershell
cd ../..
npm ci
npm run demo:e2e -- --list
```

Listing the scenarios runs locally. To execute one, set `GEMINI_API_KEY` in the same terminal. In PowerShell 7.1 or later, use `$env:GEMINI_API_KEY = Read-Host -MaskInput 'Gemini API key'` to hide the key as you type. Each command below calls Gemini and writes a report to `examples/.runs/<timestamp>/report.md`.

| Homepage scenario | Command from the library root | What to check in the report |
| --- | --- | --- |
| Simple conversation | `npm run demo:e2e -- --scenario=simple-conversation` | The greeting runs zero capabilities. The audit log retention question runs `knowledge.search` and produces `knowledge.answer`. |
| Multiple objectives | `npm run demo:e2e -- --scenario=complex-conversation` | One turn looks up service packages with `service.search` and searches the documentation with `knowledge.search`. |
| Controlled progress | `npm run demo:e2e -- --scenario=controlled-and-free-progress` | The log retention question leaves confirmation pending. Confirming records one write. Replaying that turn ID adds zero writes. |
| Nested workflow | `npm run demo:e2e -- --scenario=subgraph` | `workflow.design` produces a plan. The trace records `subgraph.node.started` and `subgraph.node.completed` for LangGraph nodes. |

The library's `examples/scenarios.ts` defines each conversation and its expected results. The [runnable examples guide](https://simtlix.github.io/intention-kernel/development/examples.html) also describes the two other scenarios available through `--list`.

## HTTP API

The default HTTP surface is:

- `GET /health`
- `POST /sessions` with `{ "domain": "commerce" | "travel" | "support" }`
- `POST /sessions/:id/messages` with `{ "text": "...", "turnId": "stable-id", "strategy": "traditional" }`. The optional `strategy` also accepts `"decision"`. Send `selection: { interactionId, optionId }` for a click or `attachmentIds: [id]` for uploaded images.
- `POST /sessions/:id/attachments` with `{ "name": "photo.png", "mimeType": "image/png", "data": "<base64>" }` returns the attachment ID and session-scoped image URL.
- `GET /sessions/:id/attachments/:attachmentId` returns the original image bytes.
- `GET /sessions/:id/trace`
- `GET /sessions/:id/journey`

## Real E2E validation

The E2E runner starts the HTTP app on an ephemeral local port and uses the configured real Gemini and PostgreSQL adapters. It asserts final responses, selected capabilities, normalized plan inputs, durable facts, interactions, writes, causal traces and replay safety. It writes `report.json` and `report.html` after every turn so a failed long run remains inspectable.

```bash
npm run e2e
npm run e2e -- --scenario=support-interruption-and-resume
npm run e2e -- --scenario=commerce-full-journey --output=.e2e-runs/commerce-check
```

`npm run verify` runs static gates followed by the complete real E2E suite. `npm run verify:static` performs type checking, linting and compilation without external calls.

`npm run e2e:interactive` exercises both selection strategies, an option click and an image upload over HTTP with PostgreSQL and local provider fixtures.

## Updating an existing local installation

`npm run kernel:install` installs and builds the root package, then installs the showcase dependencies from its lockfile. After editing kernel source, run `npm --prefix ../.. run build` to refresh the linked package.

Run `npm run db:migrate` before starting an updated showcase. Migrations preserve saved turns and add session-scoped image storage, the requested strategy, and separate event histories for retries. The journey view uses the trace of the attempt that committed the turn.
