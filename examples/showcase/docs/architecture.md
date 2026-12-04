# Showcase architecture

```text
HTTP request
  -> domain session lookup
  -> compiled Intention Kernel agent
     -> canonical conversation context
     -> traditional or decision-model capability selection
     -> structured intention proposal from the configured chat model
     -> schema, availability, policy and dependency planning
     -> declared capability execution through injected ports
     -> fact and agenda reduction
     -> grounded response composition and review
     -> atomic PostgreSQL checkpoint, result and event commit
  -> response plus inspectable causal trace
```

## Dependency direction

`src/domains/*/agent.ts` declares capability contracts and contains domain behavior. It imports the public `intention-kernel` package only.

`src/kernel/*` implements provider and persistence adapters. Gemini, PostgreSQL and Zod never appear in the package's public contract.

`src/runtime.ts` compiles each domain manifest with both selection strategies. Switching strategies between messages uses the same session, facts and checkpoint. Each turn records the requested strategy and the model that performed selection.

`src/app.ts` is a thin transport boundary. It does not interpret language or make domain decisions.

## Safety properties exercised by E2E

- multiple read operations in one message form a dependency-aware plan;
- references resolve only against durable candidate facts;
- all writes require a server-owned confirmation interaction;
- a confirmation restatement cannot duplicate the write;
- an informational capability cannot erase an unrelated pending interaction;
- a repeated turn ID returns its committed result and creates no additional row;
- business statements come from cited capability evidence;
- normalized inputs, outputs, fact changes, interactions and effects are visible in redacted causal events;
- private chain-of-thought fields are never emitted.
