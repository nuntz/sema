---
status: accepted
---

# The Judge runs after arrival and can't change a Cluster

Reports of one event often score below the similarity an Item needs to join a Cluster, so they stay Loose Items. Lowering the threshold would chain unrelated Items together, and since ADR 0010 one wrong match can merge two Clusters for good. A small language model, the Judge, can answer whether a Loose Item reports the same event as a nearby Cluster. Before its Verdicts change anything, they need checking on live Items, without putting arrival at risk.

## Decision

The Judge runs as a separate step with its own queue, function and role. Once an arriving Item is saved, and if it is still loose, the item worker queues its ID. The judge step then runs its own search for nearby Clusters, asks the model, and logs the Verdicts. Nothing reads them back into Sema.

Its role has no action that can write to the table, so a mistake in its code can't change a Cluster or an Item. Acting on a Verdict would need a new permission as well as new code. That is a separate decision.

Arrival never depends on the Judge. The item worker makes one attempt to queue the ID, alongside the vector index write and with a short time limit. A failed send is counted and the Item is never judged. It doesn't fail or repeat the arrival.

All of an Item's questions go to the model together, within one time limit. A model error or timeout is logged and counted, not retried.

The Judge is turned on per user by a row in the table, read for every Item. A missing, unreadable or unknown value means off, so a deploy never turns it on.

## Consequences

- Some Items are never judged: a send fails, or the model doesn't answer in time. That is acceptable while Verdicts are only logged.
- The judge step searches moments after arrival, so it can see Items that arrived later. If it finds one close enough to join by itself, it logs that and asks nothing.
- While the Judge is off, arrival still queues IDs, and the judge step discards them.
- The Verdict log holds Item text, which expires after 14 days. It has its own storage prefix because expiry is set per prefix and the Archive must never expire.

## Considered Options

- **Judging inside the item worker, before the Item is saved.** Rejected: a slow or failing model would delay every arrival it touched, and the item worker's role can write to Clusters.
- **Sending the neighbours that arrival found.** Rejected: it gives the Judge exactly what arrival saw, but changes the matching code.
- **A Lambda setting as the off switch.** Rejected: a change made by hand lasts only until the next deploy.
- **Asking whether the Item is news first, and remembering answers.** Rejected: it cuts the questions by more than half, but they cost about a cent a day. It adds a round of waiting and a store, and hides what the news check costs.
