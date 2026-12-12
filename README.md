# `aeo-lint` — Offline Technical AEO Linter (MIT)

> **ParrotRank offers both [ParrotRank Cloud](https://parrotrank.com)** (managed Streamable HTTP MCP server at `https://mcp.parrotrank.com/mcp` with live Google SERP, ChatGPT/Perplexity/Google AI Mode citations, Core Web Vitals, and Pay-As-You-Go non-expiring credits) **and MIT open-source local/CLI tools** like `aeo-lint` below.

`aeo-lint` is a **100% offline, `$0` COGS** technical AEO (Answer Engine Optimization) analyzer for coding agents, CI pipelines, and developers. No API keys or network calls required.

## What It Audits Offline
- **`robots.txt` AI Bots:** Distinguishes AI search/retrieval bots (`OAI-SearchBot`, `PerplexityBot`, `Claude-SearchBot`, `ChatGPT-User`) from AI training crawlers (`GPTBot`, `CCBot`).
- **`llms.txt` & `llms-full.txt`:** Validates title, blockquote summary, structured links, and broken link checks.
- **JSON-LD Schema:** Validates structured data (`SoftwareApplication`, `FAQPage`, `Article`, `Organization`, `Product`, etc.).
- **Answer-First Copy (`<60` words):** Measures whether key H2/H3 sections open with crisp, citation-ready direct answers.
- **Actionable `fixes[]`:** Outputs compact JSON or Markdown built for agent context windows.

## Quick Start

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

## Upgrade to Live SERP & AI Citations (ParrotRank Cloud)
When you need live Google SERP positions, ChatGPT/Perplexity/Gemini brand citations, Core Web Vitals, or weekly automated Watchdog monitoring across domains, connect ParrotRank Cloud (starts with **20 free credits, no card required**):

```bash
npx parrotrank login
# Or add directly to Claude Code:
claude mcp add --transport http parrotrank https://mcp.parrotrank.com/mcp \
  --header "Authorization: Bearer <YOUR_PARROTRANK_API_KEY>"
```

## License
MIT — see [LICENSE](./LICENSE).
