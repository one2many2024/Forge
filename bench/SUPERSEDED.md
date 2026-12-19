# Superseded benchmark material (protocol v1)

Superseded on 2026-12-17 by `bench/PROTOCOL.md` (protocol v2, owner decision 2026-12-17). Nothing
listed here is a measure of Forge, and none of it is re-analysed under v2. The files are kept
byte-for-byte so their recorded hashes still verify.

| File | SHA-256 (line endings normalised) | Why superseded |
|---|---|---|
| `bench/PROTOCOL-v1-superseded.md` | `509ece8359cfb0eba1168192bfe51dca96265d6a6df67dc3d03ba4725c6956af` | v1 asked "do the hidden tests pass"; v2 asks about the quality of the result |
| `bench/PROTOCOL-AMENDMENT-2026-12-17.md` | `922d68c1eff7bf5756406673710cdefd1bbc2444926d375147a183421dd224a7` | its $4 per-run cap stopped every Forge run before its arc finished |
| `bench/results/2026-12-16-pilot/` | (results) | pilot; every Forge run hit the $4 cap |
| `bench/results/2026-12-17/` | (results) | invalid as a measure of Forge, see below |

`bench/PROTOCOL-v1-superseded.md` is an unchanged copy of v1 (`bench/PROTOCOL.md` until v2), so it
keeps v1's hash. The amendment keeps its name and content for the same reason; this file is its
superseded note rather than a header inside it, because a header would change its hash.

## Why the 2026-12-17 run (n=8) is invalid as a measure of Forge

- **No Forge run finished its process.** Each stopped at the $4 per-run cap or when the headless
  `claude -p` session ended with the background Workflow still running. The session log says why:
  `Background tasks still running 10m after the last turn (workflow "Autonomous forge arc: …");
  stopping them. Set CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0 to wait indefinitely.` The Workflow
  state files in those runs' config dirs record `status: "killed"`, `error: "Error: Workflow
  aborted"`. The runner had no signal for either stop.
- **The key came from the wrong place.** The run's Anthropic key was loaded from AgenTeam's
  `.env.local`, against the standing rule; that key then hit its account usage limit, which is why
  two tasks have no valid run. v2 reads keys only from `FORGE_BENCH_ANTHROPIC_API_KEY` and
  `FORGE_BENCH_OPENAI_API_KEY`, and a test fails if bench code reads any `.env.local`.
- `runs.jsonl` is unchanged. The v1 analyser is kept at `bench/v1/analyze.mjs` so the v1 results can
  still be reproduced against the v1 protocol; it never writes to `docs/`.
