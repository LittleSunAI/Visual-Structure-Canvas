# Role contracts

Пятнадцать JSON contracts находятся в `docs/agent-system/roles/`. Contract
задаёт purpose, capability, allowed inputs, required outputs, forbidden actions,
structured escalation codes и обязательные receipt fields.

Context packet хранит hash contract. Generic execution slot обязан вернуть тот
же role id и hash. Model/reasoning не записываются в role contract: они
принадлежат immutable routing snapshot.

Capability classes:

- `readonly` — анализ, решения и reviews;
- `workspace` — implementation и test analysis;
- `visual` — запись visual evidence без изменения product source.
