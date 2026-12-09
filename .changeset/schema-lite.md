---
"acture": minor
---

New entry `acture/schema-lite`: `shallowCheck`, `checkedSchema` (`{ jsonSchema, safeParse, parse }`) and `newId`, importing nothing. `jsonParams` and `shallowCheck` now also check a top-level string property's `minLength`, `maxLength` (code points) and `pattern`, so arguments that broke a stated rule are now refused at dispatch; `required` and `properties` are read as own keys only, and an `enum` with object members is no longer compared by identity (it refused every value).
