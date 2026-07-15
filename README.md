# Life Alignment

Life Alignment is a local-first Obsidian plugin for answering two questions with evidence:

1. Where did my human attention go?
2. Did that attention, its outcomes, and what I actually learned move me toward what matters most?

The first release deliberately tracks human attention only. It does not inspect AI conversations, monitor other applications, or turn autonomous AI runtime into fake personal hours. Its event schema is ready for a later, opt-in coding-agent observer that will keep human attention and parallel AI workstreams separate.

## What it does

- Starts, switches, and stops a foreground attention timer.
- Repairs missed intervals in a daily timeline.
- Lets you start quickly with a title and classify entries later in a batch inbox.
- Maps time to configurable life-direction paths, foundations, obligations, and drift.
- Records outcomes separately from understanding.
- Uses weekly evidence checks for important learning rather than inferring understanding from time spent.
- Generates a local Markdown weekly review without rewriting existing journal notes.
- Stores durable, versioned JSONL records in your vault and exports JSON or CSV.
- Works with Obsidian desktop and mobile; the desktop status bar is an optional convenience.

## Data model

Life Alignment keeps three ideas separate:

- **Human attention** is finite foreground time.
- **Outcomes** progress from unassessed to produced, verified, accepted, and effective.
- **Understanding evidence** progresses from consumed to recognized, explainable, independently applied, retained, and transferred.

An AI-generated artifact can be accepted without becoming part of your understanding. The plugin represents that honestly.

The canonical event envelope already distinguishes `human_attention`, `delegated_ai`, and `ambient` tracks. Version 0.1.0 writes only human-attention, outcome, and understanding events. Future overlapping agent runs will not inflate human-time totals.

## Privacy

- No telemetry.
- No analytics sent to the author.
- No network requests at runtime.
- No prompts, model responses, code, clipboard contents, screenshots, or AI-client databases are read.
- All records remain in the vault paths you configure.

## Default vault paths

- Event records: `05-Journals/06-time-alignment/records/`
- Alignment profiles: `05-Journals/06-time-alignment/profiles.json`
- Weekly reports: `06-One-Week-Memory/Time Alignment Review — YYYY-Www.md`
- Report template: `Templates/Basic Note Template.md`

Every path is configurable. Existing daily and weekly journal files are not modified.

## Install with BRAT

1. Install and enable BRAT in Obsidian.
2. Choose **Add beta plugin**.
3. Enter `ljklonepiece/obsidian-life-alignment`.
4. Enable **Life Alignment** in Community Plugins.
5. Open the Life Alignment settings and configure the red-dot source, buckets, and weekly targets.

## Manual installation

Copy these release assets into `<vault>/.obsidian/plugins/life-alignment/`:

- `main.js`
- `manifest.json`
- `styles.css`

Reload Obsidian and enable Life Alignment.

## Development

Requirements: Node 24 LTS and npm.

```bash
nvm use
npm ci
npm run dev
```

Quality gates:

```bash
npm run lint
npm test
npm run build
npm run validate:release
```

## Release

The tag must exactly match `manifest.json` without a `v` prefix. Pushing a tag such as `0.1.0` runs all checks and publishes `main.js`, `manifest.json`, and `styles.css` as GitHub release assets.

## Roadmap

The next milestone is an optional local observer for supported Codex and Cursor lifecycle metadata. It will use supported hooks or telemetry interfaces, default to metadata-only capture, and report AI concurrency separately from human attention. It will not parse private internal conversation databases.

## License

MIT
