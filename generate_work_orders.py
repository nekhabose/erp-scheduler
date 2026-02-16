#!/usr/bin/env python3
"""
Generate Naologic-style documents for the Production Schedule Reflow challenge.

Outputs:
- workOrder docs (many, scalable to 100k+)
- workCenter docs (few)
- manufacturingOrder docs (derived from work orders)

Formats:
- ndjson (recommended for 100k+): one JSON doc per line
- json (single JSON array): still streamed, but file is a giant array

NDJSON rules: one valid JSON value per line, separated by newline, no array wrapper. :contentReference[oaicite:0]{index=0}
Python json.dumps: use to serialize objects safely. :contentReference[oaicite:1]{index=1}
"""

import argparse
import json
import random
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Tuple


def iso_z(dt: datetime) -> str:
    dt = dt.astimezone(timezone.utc).replace(microsecond=0)
    return dt.isoformat().replace("+00:00", "Z")


def parse_start(s: str) -> datetime:
    s = s.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    dt = datetime.fromisoformat(s)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


@dataclass(frozen=True)
class Shift:
    day_of_week: int  # 0-6, Sunday=0
    start_hour: int   # 0-23
    end_hour: int     # 0-23


def default_shifts_mon_fri_8_17() -> List[Shift]:
    # Monday=1 .. Friday=5
    return [Shift(d, 8, 17) for d in range(1, 6)]


def build_work_centers(n: int, shifts: List[Shift]) -> List[Dict]:
    work_centers = []
    for i in range(1, n + 1):
        wc_id = f"WC-{i:03d}"
        work_centers.append(
            {
                "docId": wc_id,
                "docType": "workCenter",
                "data": {
                    "name": f"Extrusion Line {i}",
                    "shifts": [
                        {
                            "dayOfWeek": sh.day_of_week,
                            "startHour": sh.start_hour,
                            "endHour": sh.end_hour,
                        }
                        for sh in shifts
                    ],
                    "maintenanceWindows": [],  # filled later optionally
                },
            }
        )
    return work_centers


def add_maintenance_windows(
    work_centers: List[Dict],
    start_dt: datetime,
    days_span: int,
    windows_per_wc: int,
    window_minutes_min: int,
    window_minutes_max: int,
    seed: int,
) -> None:
    rng = random.Random(seed)
    for wc in work_centers:
        windows = []
        for _ in range(windows_per_wc):
            day_offset = rng.randint(0, max(0, days_span - 1))
            # pick a time during working hours-ish, but it is fine if it spills
            hour = rng.randint(8, 15)
            minute = rng.choice([0, 15, 30, 45])
            w_start = (start_dt + timedelta(days=day_offset)).replace(hour=hour, minute=minute, second=0)
            dur = rng.randint(window_minutes_min, window_minutes_max)
            w_end = w_start + timedelta(minutes=dur)
            windows.append(
                {
                    "startDate": iso_z(w_start),
                    "endDate": iso_z(w_end),
                    "reason": "Planned maintenance",
                }
            )
        wc["data"]["maintenanceWindows"] = sorted(windows, key=lambda x: x["startDate"])


def work_order_doc(
    wo_num: int,
    mo_num: int,
    wc_id: str,
    start_dt: datetime,
    duration_min: int,
    depends_on: List[str],
    is_maintenance: bool,
) -> Dict:
    wo_id = f"WO-{wo_num:06d}"
    end_dt = start_dt + timedelta(minutes=duration_min)
    return {
        "docId": wo_id,
        "docType": "workOrder",
        "data": {
            "workOrderNumber": wo_id,
            "manufacturingOrderId": f"MO-{mo_num:06d}",
            "workCenterId": wc_id,
            "startDate": iso_z(start_dt),
            "endDate": iso_z(end_dt),
            "durationMinutes": duration_min,
            "isMaintenance": is_maintenance,
            "dependsOnWorkOrderIds": depends_on,
        },
    }


def manufacturing_order_doc(mo_num: int, due_date: datetime, item_id: str, qty: int) -> Dict:
    mo_id = f"MO-{mo_num:06d}"
    return {
        "docId": mo_id,
        "docType": "manufacturingOrder",
        "data": {
            "manufacturingOrderNumber": mo_id,
            "itemId": item_id,
            "quantity": qty,
            "dueDate": iso_z(due_date),
        },
    }


def make_dependency_chain_for_mo(wo_ids: List[str]) -> Dict[str, List[str]]:
    # For a sequence of WOs within an MO, make a simple chain: A -> B -> C...
    # Returns mapping wo_id -> dependsOnWorkOrderIds
    deps: Dict[str, List[str]] = {}
    prev: str = ""
    for wo_id in wo_ids:
        deps[wo_id] = [prev] if prev else []
        prev = wo_id
    return deps


def write_ndjson(path: str, docs_iter) -> None:
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        for doc in docs_iter:
            f.write(json.dumps(doc, ensure_ascii=False))
            f.write("\n")


def write_json_array(path: str, docs_iter) -> None:
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write("[\n")
        first = True
        for doc in docs_iter:
            if not first:
                f.write(",\n")
            first = False
            f.write(json.dumps(doc, ensure_ascii=False))
        f.write("\n]\n")


def generate_docs(
    count_work_orders: int,
    work_centers: List[Dict],
    start_dt: datetime,
    minutes_between: int,
    duration_min: int,
    wo_per_mo: int,
    maintenance_ratio: float,
    seed: int,
):
    rng = random.Random(seed)

    wc_ids = [wc["docId"] for wc in work_centers]
    n_mo = (count_work_orders + wo_per_mo - 1) // wo_per_mo

    # Yield workCenters first
    for wc in work_centers:
        yield wc

    # Build manufacturing orders (lightweight)
    for mo_num in range(1, n_mo + 1):
        due = start_dt + timedelta(days=7, hours=(mo_num % 8))
        item_id = f"ITEM-{(mo_num % 25) + 1:03d}"
        qty = 10 + (mo_num % 90)
        yield manufacturing_order_doc(mo_num, due, item_id, qty)

    # Work orders with per-MO dependency chains
    wo_num = 1
    for mo_num in range(1, n_mo + 1):
        # determine how many WOs in this MO (last MO may be partial)
        remaining = count_work_orders - (wo_num - 1)
        k = min(wo_per_mo, remaining)

        # pre-assign ids so dependencies reference stable ids
        wo_ids = [f"WO-{(wo_num + i):06d}" for i in range(k)]
        dep_map = make_dependency_chain_for_mo(wo_ids)

        for i in range(k):
            this_wo_num = wo_num + i
            this_wo_id = wo_ids[i]

            # stagger starts globally, not per work center
            planned_start = start_dt + timedelta(minutes=(this_wo_num - 1) * minutes_between)

            # assign a work center (spread evenly, with some randomness)
            wc_id = wc_ids[(this_wo_num - 1) % len(wc_ids)]
            if rng.random() < 0.20:
                wc_id = rng.choice(wc_ids)

            # mark some as maintenance and lock them
            is_maint = rng.random() < maintenance_ratio

            # keep maintenance as independent by default, unless you want otherwise
            depends_on = dep_map[this_wo_id] if not is_maint else []

            yield work_order_doc(
                wo_num=this_wo_num,
                mo_num=mo_num,
                wc_id=wc_id,
                start_dt=planned_start,
                duration_min=duration_min,
                depends_on=depends_on,
                is_maintenance=is_maint,
            )

        wo_num += k


def main():
    p = argparse.ArgumentParser(description="Generate Naologic reflow challenge sample data at scale.")
    p.add_argument("--count-work-orders", type=int, default=100, help="Number of workOrder docs to generate.")
    p.add_argument("--work-centers", type=int, default=5, help="Number of workCenter docs.")
    p.add_argument("--wo-per-mo", type=int, default=5, help="Work orders per manufacturing order.")
    p.add_argument("--minutes-between", type=int, default=30, help="Minutes between consecutive planned starts.")
    p.add_argument("--duration", type=int, default=60, help="Work order durationMinutes.")
    p.add_argument("--maintenance-ratio", type=float, default=0.05, help="Fraction of work orders that are maintenance.")
    p.add_argument("--maintenance-windows-per-wc", type=int, default=1, help="Maintenance windows per work center.")
    p.add_argument("--maintenance-window-min", type=int, default=60, help="Min maintenance window minutes.")
    p.add_argument("--maintenance-window-max", type=int, default=180, help="Max maintenance window minutes.")
    p.add_argument("--start", type=str, default="2026-02-13T08:00:00Z", help="Start datetime (ISO 8601).")
    p.add_argument("--days-span", type=int, default=14, help="How many days to spread maintenance windows across.")
    p.add_argument("--seed", type=int, default=42, help="Random seed.")
    p.add_argument("--format", choices=["ndjson", "json"], default="ndjson", help="Output format.")
    p.add_argument("--out", type=str, default="naologic_sample.ndjson", help="Output file path.")
    args = p.parse_args()

    start_dt = parse_start(args.start)

    shifts = default_shifts_mon_fri_8_17()
    work_centers = build_work_centers(args.work_centers, shifts)
    add_maintenance_windows(
        work_centers=work_centers,
        start_dt=start_dt,
        days_span=args.days_span,
        windows_per_wc=args.maintenance_windows_per_wc,
        window_minutes_min=args.maintenance_window_min,
        window_minutes_max=args.maintenance_window_max,
        seed=args.seed,
    )

    docs_iter = generate_docs(
        count_work_orders=args.count_work_orders,
        work_centers=work_centers,
        start_dt=start_dt,
        minutes_between=args.minutes_between,
        duration_min=args.duration,
        wo_per_mo=args.wo_per_mo,
        maintenance_ratio=args.maintenance_ratio,
        seed=args.seed,
    )

    if args.format == "ndjson":
        write_ndjson(args.out, docs_iter)
    else:
        write_json_array(args.out, docs_iter)

    print(f"Wrote docs to {args.out} (format={args.format}).")


if __name__ == "__main__":
    main()
