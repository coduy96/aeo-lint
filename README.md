# `aeo-lint` — Free Offline Technical AEO & `llms.txt` Linter (MIT)

> **ParrotRank offers both [ParrotRank Cloud](https://parrotrank.com)** (hosted OAuth 2.1 Streamable HTTP MCP server at `https://mcp.parrotrank.com/mcp` with live Google SERP, ChatGPT/Perplexity/Google AI Mode/Gemini citations, Core Web Vitals, and Pay-As-You-Go non-expiring credits from $19) **and MIT open-source local/CLI tools** like `aeo-lint` below.

`aeo-lint` is a **100% offline, `$0` COGS** technical AEO (Answer Engine Optimization) and `llms.txt` validator for coding agents, CI pipelines, and developers. No API keys, signup, or network calls required.

## What It Audits Offline

- **`robots.txt` AI Bots:** Distinguishes live AI search/retrieval bots (`OAI-SearchBot`, `ChatGPT-User`, `PerplexityBot`, `Claude-SearchBot`, `Claude-User`, `GrokBot`) from AI training crawlers (`GPTBot`, `CCBot`).
- **`llms.txt` & `llms-full.txt`:** Validates H1 brand title, blockquote summary, structured Markdown links, and broken link checks.
- **JSON-LD Schema:** Validates structured data (`SoftwareApplication`, `FAQPage`, `Article`, `Organization`, `Product`, etc.), canonicals, and flags deprecated `HowTo` schema.
- **Answer-First Copy (`<=60` words):** Measures whether opening paragraphs under H1–H3 headings directly answer target buyer queries for clean LLM extraction.
- **Actionable `fixes[]`:** Outputs compact JSON or Markdown built for AI coding agent context windows.

## Quick Start (`$0`, Zero API Keys)

```bash
# Run locally against a built site directory (zero API keys)
npx aeo-lint --dir ./dist --json

# Check answer-first coverage against a target query
npx aeo-lint --dir ./dist --query "best mcp seo tool"

# Audit a single HTML file (auto-discovers sibling robots.txt and llms.txt)
npx aeo-lint ./dist/index.html

# Or audit a live public URL and verify llms.txt links
npx aeo-lint https://example.com --check-links --json
```

## Upgrade to Live Google SERP & 4-Engine AI Citations (ParrotRank Cloud)

When you need live Google SERP rankings, ChatGPT/Perplexity/Google AI Mode/Gemini brand citation checks (`1–5 cr`), Core Web Vitals (Google PSI v5), Ahrefs DR/backlinks, or Weekly Auto-Watchdog alerts, connect **ParrotRank Cloud** (starts with **20 free credits, no card required**, then non-expiring PAYG packs from **$19 / 1,900 credits** — no $129–$199/mo subscription or $50 DataForSEO minimum):

```bash
# 1-command OAuth 2.1 MCP setup in Claude Code
claude mcp add --transport http parrotrank https://mcp.parrotrank.com/mcp

# Or authenticate the thin CLI
npx parrotrank login
```

## Links

- **Free Online `llms.txt` Checker & Generator:** https://parrotrank.com/tools/llms-txt-checker
- **Pricing & Non-Expiring PAYG Credits:** https://parrotrank.com/pricing
- **Compare ParrotRank vs DataForSEO, Ahrefs & Semrush MCP:** https://parrotrank.com/vs/dataforseo-ahrefs-semrush
- **Official Documentation & OpenAPI 3.1 Spec:** https://parrotrank.com/docs | https://parrotrank.com/openapi.json

## License

MIT — see [LICENSE](./LICENSE).
