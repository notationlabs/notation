---
"@notation/reconciler": patch
---

Deploy searches for an order of the deletes of each group of connected loops by itself. A loop that no order removes now fails only the replaces on it, and many independent replaces that each need a switch no longer exhaust the search together: ten of them take 22 graphs instead of more than 1,000. The groups share a budget of 1,000 graphs, where the search used to start again with 1,000 after each time it reached the limit. Building the graph of a large stack also takes about a third of the time it did.
