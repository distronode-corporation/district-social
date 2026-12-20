# Review instructions

Failure in district-social means a post goes out that nobody approved, or a social account token leaks. That's always Important.

- A claim about behavior needs a file and a line as evidence.
- If a bug is part of a pattern, say so, so every case gets fixed.
- When the publish path (`src/publish.ts`) or the `CredentialStore` and `ApprovalGate` ports (`src/ports.ts`) change, check that the library still grants no approval itself and holds no credentials of its own.
- Read SECURITY.md before judging anything security-shaped; it states what this repo protects.
- Skip lockfiles, generated code (the vendored lexicon types in `src/bluesky-lexicon/`), captured fixtures (`src/__tests__/fixtures/`), and anything CI already checks.
- Style and naming are a Nit. Report five of those at most.
