# Life Alignment

Life Alignment is a local-first Obsidian plugin for answering two questions with evidence:

1. Where did my human attention go?
2. Did that attention, its outcomes, and what I actually learned move me toward what matters most?

Life Alignment tracks finite human attention and lets you manually run delegated-AI or ambient workstreams in parallel. It does not inspect AI conversations, monitor other applications, or turn autonomous runtime into fake personal hours. Automatic agent observation remains a later, opt-in capability.

## What it does

- Starts, switches, and stops a foreground attention timer.
- Starts and stops any number of delegated-AI or ambient workstreams without interrupting human attention.
- Moves one foreground human-attention focus among open workstreams without stopping them.
- Stops completed workstreams while preserving history, or deletes mistaken recordings with confirmation.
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

The canonical event envelope distinguishes `human_attention`, `delegated_ai`, and `ambient` tracks. Manual parallel capture records each workstream independently, while weekly analytics report summed open-workstream duration, wall-clock coverage, and peak concurrency. Overlapping workstreams never inflate human-time totals.

Human focus segments carry a stable workstream link. This preserves the difference between an agent remaining active and the moments when you personally return to prompt, review, or decide.

## Parallel focus workflow

1. Start delegated workstreams such as Agent A and Agent B.
2. Select **Focus** on Agent A while you prompt or review it.
3. When Agent A is working, select **Focus** on Agent B. Both workstreams remain open.
4. Return to Agent A with **Focus**, then stop each workstream only when it is actually complete.
5. Use **Stop** to retain elapsed workstream history. Use **Delete recording** only to correct a mistaken entry.

Each Focus action ends the previous human-attention segment and starts a linked segment for the selected workstream. Human time therefore remains finite even when several agents run concurrently.

Deleting a workstream never deletes linked human-attention history. If that workstream currently has focus, the active focus segment ends and remains recorded.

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

The tag must exactly match `manifest.json` without a `v` prefix. Pushing a tag such as `0.3.1` runs all checks and publishes `main.js`, `manifest.json`, and `styles.css` as GitHub release assets.

## Roadmap

The next milestone extends manual parallel capture with an optional local observer for supported Codex and Cursor lifecycle metadata. It will use supported hooks or telemetry interfaces, default to metadata-only capture, and report AI concurrency separately from human attention. It will not parse private internal conversation databases.

## License

MIT
