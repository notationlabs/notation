---
"@notation/reconciler": patch
"@notation/std": patch
---

Notation redacts known credential values from source notices and warnings before displaying or recording them. Keep secrets out of diagnostics because Notation can only redact values it knows. If Notation cannot verify that Git ignores a generated dotenv file, it now explains when to initialise a repository.
