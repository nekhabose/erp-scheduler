# AI Prompt Log

This file documents key prompts used while building and refining the scheduling solution.

## Prompt 1: Reflow algorithm skeleton

Create a TypeScript reflow service for work orders that respects:

- dependency ordering (multiple parents)
- one active order per work center
- work-center shifts (pause/resume across non-working time)
- maintenance windows and fixed maintenance work orders.

## Prompt 2: Validation checker design

Design a constraint checker that validates:

- dependency violations
- work-center overlap violations
- shift boundary violations for active processing time
- maintenance window conflicts.

## Prompt 3: Edge-case debugging

Given overlap issues in output, analyze whether the issue is in scheduler logic or in validation assumptions when work spans multiple shifts and blocked intervals.

## Prompt 4: Submission hardening

Map current implementation to take-home rubric and identify missing deliverables (scenarios, README depth, metrics, impossible-case handling).

## Prompt 5: Optimization metrics completion

Extend the scheduler metrics to fully cover:

- total delay introduced as sum of positive end-time deltas
- moved vs unchanged work-order counts
- global utilization and idle minutes
- per-work-center utilization and idle analysis.

## Prompt 6: Minimize affected work orders

Add a deterministic post-pass that attempts to restore moved work orders to their original timestamps and keeps the restoration only when the full schedule remains globally valid under all hard constraints.

## Prompt 7: Scenario-driven documentation

Rewrite README as an evaluator-facing runbook with:

- exact setup steps
- explicit commands for each scenario
- expected outputs and output file semantics
- dataset generation instructions
- trade-offs, limitations, and upgrade path.

## Prompt 8: Validation mode communication

Document and explain CLI validation flags:

- default strict maintenance overlap behavior
- optional maintenance-overlap relaxation
- optional enforcement of maintenance shift validation
