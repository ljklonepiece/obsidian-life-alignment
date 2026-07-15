# Repository guidance

This repository contains the Life Alignment Obsidian plugin.

- Keep runtime code mobile-compatible: use Obsidian and Web APIs, not Node or Electron APIs.
- Keep all user data local. Runtime network access and telemetry are out of scope for milestone 1.
- Human attention, autonomous AI runtime, outcomes, and understanding are different measures; never sum them into a single time total.
- Use append-only, versioned event records and explicit migrations.
- Do not parse private AI-client databases or conversation content.
- Preserve user-authored Markdown outside plugin-owned markers.
- Add or update tests for timer transitions, event folding, analytics, evidence rules, and report generation.
- Run `npm run check` and `npm run validate:release` before release.
