# Production Schedule Reflow - Technical Test Solution (TypeScript)

This repository implements a production schedule reflow system for a manufacturing facility with the following hard constraints:

- Dependency gating (`A` must finish before `B`)
- Work center exclusivity (no overlaps)
- Shift boundaries (pause outside shift, resume next shift)
- Maintenance windows (blocked time)
- Fixed maintenance work orders (cannot be moved)

The scheduler reads NDJSON documents, reflows work orders, validates constraints, and produces machine-readable outputs with change explanations and metrics.

## At A Glance

### What this solution delivers

1. Working reflow algorithm in TypeScript
2. Sample scenarios including required cases
3. Automated tests for core and edge behavior
4. AI prompt log in markdown
5. Detailed run instructions for local execution and demo recording

### Core behavior

- Tracks working minutes (`durationMinutes`), not elapsed wall-clock time
- Splits execution across shift segments
- Skips maintenance windows automatically
- Satisfies all parent dependencies before child start
- Fails fast on invalid input and circular dependency schedules

## Tech Stack

- Node.js + TypeScript
- `luxon` for UTC date/time handling
- `ts-node` for execution without build step
- Node built-in test runner (`node:test`)

## Project Structure

```text
src/
├── reflow/
│   ├── reflow.service.ts          # Main scheduling algorithm
│   ├── constraint-checker.ts      # Post-schedule validation
│   └── types.ts                   # Shared document/result types
├── utils/
│   └── date-utils.ts              # Shift/date helper functions
├── index.ts                       # CLI entry (single NDJSON run)
├── run-scenarios.ts               # Batch scenario runner
└── tests/
    └── reflow.spec.ts             # Automated test coverage

scenarios/
├── scenario_delay_cascade.ndjson
├── scenario_shift_and_maintenance.ndjson
├── scenario_multi_parent_dependency.ndjson
├── scenario_long_horizon.ndjson
└── scenario_impossible_cycle.ndjson

prompts/
└── ai-prompts.md
```

## Data Model

All documents use:

```ts
{
  docId: string;
  docType: string;
  data: Record<string, unknown>;
}
```

Implemented types:

- `workOrder`
- `workCenter`
- `manufacturingOrder` (supported for context in data, not required by current scheduler API)

## Algorithm Design

`src/reflow/reflow.service.ts` applies a dependency-aware forward scheduling approach.

1. Validate input data (IDs, timestamps, durations, shift definitions, maintenance windows)
2. Build dependency graph (`indegree`, `children`)
3. Compute critical-path minutes for priority ranking
4. Initialize per-work-center state:
- Forward cursor (prevents same-center overlap)
- Fixed blocked windows (maintenance windows + fixed maintenance work orders)
5. Process ready work orders through a priority queue:
- Topological feasibility first
- Critical path priority across centers
- Original ordering preservation within same center (stability)
6. Schedule movable work orders in active working segments only:
- Inside shifts
- Outside blocked windows
- Pause/resume until `durationMinutes` is fully consumed
7. Keep maintenance work orders fixed at original timestamps
8. Emit:
- `updatedWorkOrders`
- `changes` (before/after and reason)
- `metrics`
- `explanation`

## Constraint Coverage Matrix

| Constraint | Scheduling Mechanism | Validation Mechanism |
| --- | --- | --- |
| No overlap on work center | Forward-only work-center cursor | Active segment overlap scan |
| Dependencies | Child earliest start >= max parent end | Parent end <= child start |
| Shift boundaries | Segment consumption inside shift only | Active duration + boundary checks |
| Maintenance windows | Treated as fixed blocked ranges | Active-time overlap checks |
| Fixed maintenance WOs | Never moved | Optional strict overlap policy |

## Validation Modes (CLI flags)

Default run is strict for maintenance overlaps and does not enforce maintenance shift boundaries.

| Flag | Default | Effect |
| --- | --- | --- |
| `--allow-maint-overlap` | Off | Disables strict maintenance-vs-maintenance overlap reporting |
| `--enforce-maint-shifts` | Off | Also validates maintenance work orders against shift boundaries |

## Detailed Setup and Run Steps

### Prerequisites

1. Node.js 18+ (Node 20+ recommended)
2. npm 9+

Check versions:

```bash
node -v
npm -v
```

### Step 1: Install dependencies

From repo root:

```bash
npm install
```

### Step 2: Type-check the code

```bash
npm run typecheck
```

Expected result: no TypeScript errors.

### Step 3: Run full automated tests

```bash
npm test
```

This validates:

- Dependency behavior (including multi-parent)
- Shift boundary handling (including overnight shift)
- Maintenance pause/resume
- Cycle detection for impossible schedules
- Fail-fast input validation

### Step 4: Run all curated scenarios (recommended demo command)

```bash
npm run scenarios
```

This runs:

1. `scenarios/scenario_delay_cascade.ndjson`
2. `scenarios/scenario_shift_and_maintenance.ndjson`
3. `scenarios/scenario_multi_parent_dependency.ndjson`
4. `scenarios/scenario_long_horizon.ndjson`
5. `scenarios/scenario_impossible_cycle.ndjson` (expected failure case)

Expected console output per scenario:

- updated work order count
- number of changed orders
- validation issue count
- metrics object
- change-by-change explanation

### Step 4b: Run each scenario individually (explicit commands)

```bash
npx ts-node src/index.ts scenarios/scenario_delay_cascade.ndjson
npx ts-node src/index.ts scenarios/scenario_shift_and_maintenance.ndjson
npx ts-node src/index.ts scenarios/scenario_multi_parent_dependency.ndjson
npx ts-node src/index.ts scenarios/scenario_long_horizon.ndjson
npx ts-node src/index.ts scenarios/scenario_impossible_cycle.ndjson
```

## Scenario Results (Current Reference Run)

These are reference outputs from local runs using:

```bash
/usr/bin/time -p npx ts-node src/index.ts <scenario-file>
```

### `scenario_delay_cascade.ndjson`

- Updated work orders: `4`
- Changes: `3`
- Validation issues: `0`
- Runtime: `real 0.80s`
- Key metrics:
- `movedWorkOrders: 3`
- `unchangedWorkOrders: 1`
- `totalDelayIntroducedMinutes: 240`
- `utilizationPercent: 80`

### `scenario_shift_and_maintenance.ndjson`

- Updated work orders: `4`
- Changes: `3`
- Validation issues: `0`
- Runtime: `real 0.65s`
- Key metrics:
- `movedWorkOrders: 3`
- `unchangedWorkOrders: 1`
- `totalDelayIntroducedMinutes: 1140`
- `utilizationPercent: 100`

### `scenario_multi_parent_dependency.ndjson`

- Updated work orders: `3`
- Changes: `1`
- Validation issues: `0`
- Runtime: `real 0.62s`
- Key metrics:
- `movedWorkOrders: 1`
- `unchangedWorkOrders: 2`
- `totalDelayIntroducedMinutes: 90`
- `utilizationPercent: 80`

### `scenario_long_horizon.ndjson`

- Updated work orders: `1`
- Changes: `1`
- Validation issues: `0`
- Runtime: `real 0.63s`
- Key metrics:
- `movedWorkOrders: 1`
- `unchangedWorkOrders: 0`
- `totalDelayIntroducedMinutes: 20160`
- `utilizationPercent: 100`

### `scenario_impossible_cycle.ndjson`

- Expected behavior: throws error
- Observed error: `Not all work orders were scheduled... Likely a circular dependency.`
- Runtime: `real 0.64s`

### Step 5: Run a single dataset via CLI

```bash
npx ts-node src/index.ts scenarios/scenario_delay_cascade.ndjson
```

Alternative with strictness flags:

```bash
npx ts-node src/index.ts scenarios/scenario_shift_and_maintenance.ndjson --allow-maint-overlap
npx ts-node src/index.ts scenarios/scenario_shift_and_maintenance.ndjson --enforce-maint-shifts
```

### Step 5b: Generate your own dataset (NDJSON)

Use `generate_work_orders.py` to create synthetic Naologic-style documents.

Quick generate:

```bash
python3 generate_work_orders.py --out my_sample.ndjson
```

Recommended medium dataset (good for demos):

```bash
python3 generate_work_orders.py \
  --count-work-orders 750 \
  --work-centers 10 \
  --wo-per-mo 5 \
  --minutes-between 15 \
  --duration 60 \
  --maintenance-ratio 0.05 \
  --maintenance-windows-per-wc 2 \
  --days-span 30 \
  --seed 42 \
  --format ndjson \
  --out sample_750.ndjson
```

Large dataset (performance run):

```bash
python3 generate_work_orders.py \
  --count-work-orders 100000 \
  --work-centers 10 \
  --wo-per-mo 5 \
  --minutes-between 15 \
  --duration 60 \
  --maintenance-ratio 0.05 \
  --maintenance-windows-per-wc 2 \
  --days-span 30 \
  --seed 42 \
  --format ndjson \
  --out sample_100k.ndjson
```

Run reflow on generated file:

```bash
npx ts-node src/index.ts sample_750.ndjson
```

### Step 6: Inspect generated output artifacts

Single-run CLI (`src/index.ts`) writes:

- `updated_work_orders.json`
- `changes.json`
- `validation_issues.json`
- `metrics.json`
- `explanation.txt`

Use these files for Loom walkthrough and evaluator review.

### Step 7: Run the large sample (performance sanity run)

```bash
npm run reflow
```

This command executes:

```bash
ts-node src/index.ts sample_100k.ndjson
```

## Scenario Mapping to Requirements

### Required scenario: Delay cascade

- File: `scenarios/scenario_delay_cascade.ndjson`
- Demonstrates downstream impact after upstream delay/constraint push

### Required scenario: Shift or maintenance conflict

- File: `scenarios/scenario_shift_and_maintenance.ndjson`
- Demonstrates pause/resume and blocked-window avoidance

### Additional scenarios included

- `scenarios/scenario_multi_parent_dependency.ndjson`
- `scenarios/scenario_long_horizon.ndjson`
- `scenarios/scenario_impossible_cycle.ndjson`

## Expected CLI Usage

```bash
npx ts-node src/index.ts <path-to-ndjson> [--allow-maint-overlap] [--enforce-maint-shifts]
```

If no input file is passed, the CLI exits with usage help.

## Metrics and Output Semantics

`metrics.json` includes:

- `movedWorkOrders`
- `unchangedWorkOrders`
- `totalWorkOrders`
- `totalDelayIntroducedMinutes` (sum of positive end-time deltas)
- `totalEndDeltaMinutes`
- `maxEndDeltaMinutes`
- `totalWorkingMinutes`
- `totalAvailableShiftMinutes`
- `utilizationPercent`
- `totalIdleMinutes`
- `workCenterAnalysis[]` with:
- `workCenterId`
- `totalWorkingMinutes`
- `totalAvailableShiftMinutes`
- `utilizationPercent`
- `totalIdleMinutes`
- `movedWorkOrders`

`changes.json` includes, for each moved work order:

- old/new start and end
- minute deltas
- textual reason describing dominant constraint(s)

## Complexity

- Topological traversal: `O(N + E)`
- Ready queue operations: `O(N log N)`
- Shift/block stepping: proportional to crossed shift and block segments per order

## Fail-Fast Error Handling

The scheduler throws clear errors for:

- Unknown `workCenterId`
- Unknown dependency ID
- Invalid timestamps
- Negative/invalid `durationMinutes`
- Invalid shift definitions (`dayOfWeek`, `startHour`, `endHour`)
- Invalid maintenance windows (`start >= end`)
- Unschedulable cyclic dependency graphs

## Loom Demo Guide (5-10 min)

Suggested structure:

1. Open architecture briefly (`src/reflow/reflow.service.ts`, `src/reflow/constraint-checker.ts`)
2. Run `npm run scenarios`
3. Highlight required two scenarios:
- delay cascade
- shift/maintenance handling
4. Show impossible-cycle failure behavior
5. Run `npm test` quickly to show automated coverage
6. Open generated files (`changes.json`, `metrics.json`, `validation_issues.json`) and explain:
- what moved
- by how much
- why

## Bonus Coverage Included

- Automated tests
- Cycle detection via topological processing completeness check
- Multi-parent dependency support
- Multiple sample scenarios beyond minimum requirement
- AI prompt documentation: `prompts/ai-prompts.md`

## Trade-offs and Known Limits

- Priority strategy is pragmatic (critical path + stability), not globally optimal across all objectives.
- Current API does not optimize against due dates from manufacturing orders.
- Setup-time modeling (`setupTimeMinutes`) is not enabled yet.
- If advanced optimization is needed, see `@upgrade` path below.

## `@upgrade` Next Steps

Potential future improvements:

1. Add explicit cycle detection report with full cycle path extraction
2. Add due-date-aware objective function and lateness minimization
3. Add optional setup/changeover-time modeling
4. Add richer impossible-schedule diagnostics with actionable remediation hints
5. Add per-work-center Gantt export for visualization

## AI Prompt Log

AI prompts used during design/debugging are documented in:

- `prompts/ai-prompts.md`
