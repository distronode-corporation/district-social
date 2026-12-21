# Review instructions

Failure in district-social means a post goes out that nobody approved, or a social account token or API key leaks. That's always Important. These are examples, not the whole list.

- A claim about behavior needs a file and a line as evidence.
- If a bug is part of a pattern, say so, so every case gets fixed.
- When the publish path (`src/publish.ts`) or the `CredentialStore` and `ApprovalGate` ports (`src/ports.ts`) change, check that the library still grants no approval itself and holds no credentials of its own.
- Read SECURITY.md and SECURITY-MODEL.md before judging anything security-shaped; they state what this repo protects.
- Skip lockfiles (but flag a new package, a changed source or integrity, or an install script in one), generated code (the vendored lexicon types in `src/bluesky-lexicon/`, but not the hand-written `blob-ref.ts`), captured fixtures (`src/__tests__/fixtures/`), and findings that only repeat what a CI check already reports.
- Style and naming are a Nit. Report five of those at most.
