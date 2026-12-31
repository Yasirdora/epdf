# Contributing

Thank you for looking at epdf. Bug reports with a small input that shows the
fault are the most useful contribution.

## Set up

You need Node 20.19 or later and npm.

```bash
npm install
npm run build        # the packages import each other's dist: core, document, einvoice, templates
npm test
npm run typecheck
```

To work on one package:

```bash
npm run build --workspace packages/core
npm test --workspace packages/core
```

After a change in one package, build it again before you test a package that
depends on it.

## Rules for a change

1. **A fault gets a test first.** Add a test that fails because of the fault,
   then mend the code until it passes.
2. **Output stays deterministic.** The same input must give the same bytes: no
   clock, no random numbers, no `Intl`, no dependence on the platform. Each
   template has a test that builds twice and compares the bytes.
3. **No runtime dependencies.** The four packages depend only on each other.
4. **Say which rule you follow.** When a change concerns the PDF format,
   PDF/A or EN 16931, name the clause or the business rule in a comment or in
   the commit message (for example "ISO 32000-1 §7.9.2.2" or "BR-CO-25").
5. **Keep the public API stable.** Add to it when needed; rename or remove
   only with a reason given in the pull request.

## Checking the output

`scripts/` holds Python checks that read example PDFs with pypdf, a parser
independent of this code. A validator such as veraPDF (PDF/A) or Mustang
(Factur-X) is the right tool before you rely on a file for archiving or
invoicing; the test suite does not run them.

## Commits and pull requests

Small commits with a message that says what changed and why. A pull request
should pass `npm test` and `npm run typecheck`, and add an entry under
"Unreleased" in `CHANGELOG.md`.
