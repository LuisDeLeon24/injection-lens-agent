# Lessons

Use this file after each ticket. Keep entries factual.

## Template

- Date:
- Ticket:
- What shipped:
- What broke:
- What we measured:
- What to do next time:
## 2026-12-29 Phase 2

- Date: 2026-12-29
- Ticket: Phase 2 red team
- What shipped: deterministic red-team generator, hardening from measured slips, OpenRouter-default LLM config
- What broke: spaced-letter collapse joined neighboring words; ROT13 views were skipped unless they looked like English instructions
- What we measured: 34 variants, 18 slips before hardening, 0 after, no LLM key
- What to do next time: keep baseline and hardened detectors separate so before/after stays measurable
- What not to repeat: treating a missing API key as a hard failure
