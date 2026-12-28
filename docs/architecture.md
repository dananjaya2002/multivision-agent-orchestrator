# Architecture

```mermaid
flowchart LR
    A[CLI or owner dashboard] --> B[MultiVision task and approval layer]
    B --> C[Herdr runtime]
    C --> D[Agent session]
    D --> C
    C --> B
    B --> E[Saved task reports]
```

MultiVision owns task state, checkout reservations, and approval decisions. Herdr runs and observes sessions. Reports are recorded evidence, not a live process check. Runtime-native permission controls remain in effect.

## Engineering example: recovering a blocked checkout

A previous team can hold a checkout even when a dashboard no longer shows active work. Releasing the hold from an idle screen could allow concurrent changes. The recovery design reviews a specific team, checks ownership and pending work again at apply time, and requires evidence that its recorded workers exited. Unverifiable exit leaves the checkout blocked.

After the source import, link this example to the actual recovery guard and regression tests for replaced shells and stale reviews. Keep live acceptance separate from fixture tests.
