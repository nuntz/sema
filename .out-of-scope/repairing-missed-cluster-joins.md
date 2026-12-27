# Repairing Items that missed each other on arrival

Two Items close enough to share a Cluster can miss each other when they arrive within moments of one another, because neither is in the vector index yet when the other is matched (ADR 0010, "Consequences"). Sema has no later step that finds such a pair and joins it. A later Item that matches both still brings them together.

## Why this is out of scope

**The known misses change nothing the user sees.** The judge step looks for a Loose Item's neighbours shortly after arrival, and logs any it was close enough to join. In its first three days, from 24 December 2026, it handled about 2,150 Loose Items and found 2. Each was a pair from one Feed. That is one Source, and a Story needs two, so joining either pair would have put nothing new on the Front Page. One of the pairs has since ended up in one Cluster without a repair.

**A repair carries a lasting risk.** It would be a second path that writes Clusters, in a delayed step of arrival or in the nightly rescore, and it would have to follow the same match rule and transaction as arrival. A merge can't be undone (ADR 0010), so a mistake there is permanent.

## What the evidence doesn't cover

Three days is a short sample, over a holiday when fewer Items arrived. The judge step also looks only at Loose Items, so it doesn't count two existing Clusters that missed each other. ADR 0010 found about 10 such misses among the 51 separated pairs in its sample.

## When to reconsider

Reopen this if missed pairs from different Sources turn up regularly, since those are Stories the user doesn't get. The judge step logs both Item IDs of each miss and counts them as `JudgeCloseEnoughToJoin`, and the late January 2027 review of its logging (#238) checks them. If that logging is removed, this count goes with it.

## Prior requests

- #237: "Join Items that were close enough but missed each other on arrival"
