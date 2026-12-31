# Third-party notices — email inbox (K-35)

The thread-resolution rule in `domain/emailThreading.ts` (match In-Reply-To / References ids inside the
same mailbox, ids capped at 80) is adapted from GentleMail's `apps/mail/src/lib/threads.ts`, and the
recipient-to-mailbox resolution idea in the ingest service follows its `apps/mail/src/lib/inbound.ts`.
GentleMail's subject-matching fallback and its Cloudflare D1/R2 storage, login and app are intentionally
not used.

GentleMail is MIT-licensed. Its licence text follows.

MIT License

Copyright (c) 2026 Softwaiz

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the
following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial
portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT
LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
