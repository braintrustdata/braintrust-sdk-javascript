---
"braintrust": patch
---

fix(audio): keep call recording from holding up live calls

The recorder no longer re-reads all the audio it has buffered on every frame of a call. It also mixes a finished segment in short steps, taking turns with encoding, instead of all at once. Upgrade `@braintrust/audio` as well to get the full improvement.
