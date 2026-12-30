# Security

## Reporting a vulnerability

Please report a suspected vulnerability privately, through GitHub's
"Report a vulnerability" button on the repository's Security tab
(<https://github.com/Yasirdora/epdf/security/advisories/new>). Do not open a
public issue for it.

Say which package and version is affected and, if you can, include the input
that shows the problem.

## Supported versions

Fixes go into the latest released version of each `@epdf/*` package.

## What to keep in mind when you use epdf

- **Fonts and images are parsed, not sandboxed.** `@epdf/core` reads TrueType
  and JPEG bytes that you pass in. A malformed file can make it throw or give a
  broken result; it cannot make it run code. If the files come from people you do not trust, catch the
  error and limit their size before you call the library.
- **`extractAttachment` reads only PDFs that epdf wrote.** It looks for the
  structures of epdf's own writer and is not a general PDF parser. Do not use
  it to decide whether a PDF from elsewhere is safe.
- **Attachments are data.** A PDF that carries `document.json` or
  `factur-x.xml` carries whatever was put into it. Validate that data like any
  other input before you act on it.
- **Link targets are written as given.** `href` and `page.link()` accept any
  URI scheme. If the address comes from someone else, check the scheme
  (`https:`, `mailto:`) before you pass it on.
- **Text is not sanitised for meaning.** The library escapes text so that it
  cannot break the PDF or the XML, and nothing more.

The packages have no runtime dependencies and make no network requests.
