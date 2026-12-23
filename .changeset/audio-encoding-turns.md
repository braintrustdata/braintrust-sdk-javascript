---
"@braintrust/audio": patch
---

fix(audio): keep call recording from holding up live calls

Recordings are encoded and packaged in short steps that share a time budget in each event loop turn, so calls whose segments finish together no longer add up to a long block. Upgrade `braintrust` as well to get the full improvement.
