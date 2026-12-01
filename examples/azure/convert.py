"""Convert the earliest contiguous, representable Azure trace window to a KV Serving Lab input."""
import argparse
from collections import deque
import csv
from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
import sys


SOURCE_SHA256 = "54e9a6d2a4bd06ba1e060304b900abbc74cbea53de96506e60fe5bb4f2277fb6"
CONFIG = {"tokenBudget": 64, "pageSize": 16, "capacityTokens": 4096,
          "chunkSize": 32, "maxActive": 8, "tokenLanes": 16}


def timestamp_ns(value):
    """Preserve fractional digits from the timezone-free CSV clock for elapsed-time arithmetic."""
    match = re.fullmatch(r"(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?", value)
    if not match:
        raise ValueError(f"invalid timestamp {value!r}")
    elapsed = datetime.strptime(match[1], "%Y-%m-%d %H:%M:%S") - datetime(1970, 1, 1)
    seconds = elapsed.days * 86400 + elapsed.seconds
    return seconds * 10**9 + int((match[2] or "0").ljust(9, "0"))


def select_window(csv_path, count, tick_ms):
    window = deque(maxlen=count)
    with csv_path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        required = {"TIMESTAMP", "ContextTokens", "GeneratedTokens"}
        if not required.issubset(reader.fieldnames or []):
            raise ValueError("expected TIMESTAMP, ContextTokens and GeneratedTokens columns")
        for number, row in enumerate(reader, start=1):
            try:
                instant = timestamp_ns(row["TIMESTAMP"])
                prompt = int(row["ContextTokens"])
                output = int(row["GeneratedTokens"])
            except (TypeError, ValueError) as error:
                raise ValueError(f"invalid CSV data row {number}: {error}") from error
            window.append((number, instant, prompt, output))
            if len(window) < count:
                continue
            first = window[0][1]
            requests = []
            previous = first
            work = 0
            for index, stamp, prompt, output in window:
                arrival = (stamp - first) // (tick_ms * 10**6)
                if not (previous <= stamp and arrival <= 1_000_000 and
                        1 <= prompt <= 2048 and 1 <= output <= 2048):
                    break
                # With a 4096-slot pool and 16-token pages, every individual
                # request within the field limits fits (maximum 4095 tokens).
                previous = stamp
                work += prompt + output - 1
                requests.append({"id": f"row-{index}", "arrival": arrival,
                                 "prompt": prompt, "output": output})
            if len(requests) == count and work <= 16384:
                return {"config": CONFIG.copy(), "requests": requests}
    raise ValueError(f"no contiguous representable window of {count} rows")


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as reader:
        for chunk in iter(lambda: reader.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv_file", type=Path)
    parser.add_argument("--count", type=int, default=8, help="consecutive source rows, 1 to 64")
    parser.add_argument("--tick-ms", type=int, default=10, help="source milliseconds per model arrival tick")
    parser.add_argument("--verify-source", action="store_true", help="require the pinned official CSV checksum")
    parser.add_argument("--out", type=Path, required=True, help="output experiment JSON path")
    args = parser.parse_args()
    if not 1 <= args.count <= 64 or args.tick_ms < 1:
        parser.error("count must be in 1..64 and tick-ms must be positive")
    try:
        if args.out.resolve() == args.csv_file.resolve():
            raise ValueError("choose different input and output paths")
        if args.verify_source and sha256(args.csv_file) != SOURCE_SHA256:
            raise ValueError("input bytes differ from the pinned Azure CSV")
        experiment = select_window(args.csv_file, args.count, args.tick_ms)
        args.out.write_bytes((json.dumps(experiment, indent=2) + "\n").encode("utf-8"))
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    rows = experiment["requests"]
    print(f"Wrote {len(rows)} requests, {rows[0]['id']} through {rows[-1]['id']}", file=sys.stderr)


if __name__ == "__main__":
    main()
