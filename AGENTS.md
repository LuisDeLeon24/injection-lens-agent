<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Agent rules

- One ticket, one pull request. Do not mix unrelated work.
- Run lint, unit tests, typecheck, and the production build before opening or updating a PR.
- Never merge a pull request. Leave merge to the repository owner.
- Do not commit API keys, `.env` files, or other secrets.
- Keep the deterministic detector path working when no LLM key is configured.
