"""Aggregate official Peachtree intersection entry times into one-second counts."""
import argparse
import csv
from hashlib import sha256
import json
from pathlib import Path

SOURCE = "https://data.transportation.gov/resource/8ect-6jqj.csv"
WINDOW_SECONDS = 900
START_MS = 1163060000


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv_file", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    order = ["2", "1", "4", "3"]
    counts = [[0, 0, 0, 0] for _ in range(WINDOW_SECONDS)]
    with args.csv_file.open() as source:
        for row in csv.DictReader(source):
            offset = (int(row["entered_ms"]) - START_MS) // 1000
            if 0 <= offset < WINDOW_SECONDS:
                counts[offset][order.index(row["direction"])] += 1
    args.output.write_text(json.dumps({
        "source": SOURCE, "raw_sha256": sha256(args.csv_file.read_bytes()).hexdigest(),
        "intersection_id": 3, "movement": "through", "start_global_time_ms": START_MS,
        "approach_order": ["northbound", "eastbound", "southbound", "westbound"],
        "calibration_seconds": 450, "window_seconds": WINDOW_SECONDS, "counts": counts,
    }, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    main()
