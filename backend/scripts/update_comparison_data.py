"""Update the published figures behind "Where you stand" on the dashboard.

Reads three open-data tables from Statistics Canada and writes the few figures
Folio shows to ``app/services/comparison/data/statcan.json``, which ships with
the app. Run it when a table has a new release, then review the diff:

    uv run python scripts/update_comparison_data.py
    uv run python scripts/update_comparison_data.py --from path/to/zips

``--from`` reads zips already downloaded (``11100016-eng.zip`` or
``11100016.zip``) instead of downloading them. The same tables always give the
same file. If a table's labels, units or symbols are not the expected ones, the
script stops and leaves the current file as it is.

Source: Statistics Canada, tables 11-10-0016-01, 36-10-0664-01 and
36-10-0112-01, used under the Statistics Canada Open Licence.
"""
import argparse
import csv
import io
import json
import re
import sys
import tempfile
import zipfile
from collections.abc import Iterator
from pathlib import Path

import httpx

DOWNLOAD_URL = "https://www150.statcan.gc.ca/n1/tbl/csv/{table}-eng.zip"
OUTPUT = Path(__file__).resolve().parents[1] / "app" / "services" / "comparison" / "data" / "statcan.json"

SURVEY = "11100016"
DEBT_SHARE = "36100664"
SAVING_RATE = "36100112"

# Folio's codes (app/schemas/comparison.py) and the tables' labels for them.
REGIONS = {
    "Canada": "CA",
    "Newfoundland and Labrador": "NL",
    "Prince Edward Island": "PE",
    "Nova Scotia": "NS",
    "New Brunswick": "NB",
    "Quebec": "QC",
    "Ontario": "ON",
    "Manitoba": "MB",
    "Saskatchewan": "SK",
    "Alberta": "AB",
    "British Columbia": "BC",
    "Québec, Quebec": "QUEBEC_CITY",
    "Montréal, Quebec": "MONTREAL",
    "Ottawa-Gatineau, Ontario/Quebec": "OTTAWA_GATINEAU",
    "Toronto, Ontario": "TORONTO",
    "Winnipeg, Manitoba": "WINNIPEG",
    "Calgary, Alberta": "CALGARY",
    "Edmonton, Alberta": "EDMONTON",
    "Vancouver, British Columbia": "VANCOUVER",
}
SURVEY_AGES = {
    "Under 35 years": "under_35",
    "35 to 44 years": "35_44",
    "45 to 54 years": "45_54",
    "55 to 64 years": "55_64",
    "65 years and older": "65_plus",
}
ACCOUNTS_AGES = {
    "Less than 35 years": "under_35",
    "35 to 44 years": "35_44",
    "45 to 54 years": "45_54",
    "55 to 64 years": "55_64",
    "65 years and over": "65_plus",
}
FAMILY_TYPES = {
    "Economic families": "family",
    "Persons not in an economic family": "person",
}
ITEMS = {
    "Net worth (total assets less total debt)": "net_worth",
    "Principal residence": "home",
    "Mortgage on principal residence": "mortgage",
    "Registered Retirement Savings Plans (RRSPs), Registered Retirement Income Funds (RRIFs), "
    "Locked-in Retirement Accounts (LIRAs) and other": "rrsp",
    "Tax Free Saving Accounts (TFSA)": "tfsa",
    "Deposits in financial institutions": "cash",
}
MEDIAN = "Median value for those holding asset or debt"
HOLDERS = "Percentage holding asset or debt"

# Published quality flags: "E" is "use with caution"; A to D are good to
# acceptable. The others stand in for a figure that isn't published.
CAUTION = "E"
RELIABLE = {"", "A", "B", "C", "D"}
NOT_PUBLISHED = {"F", "x", "..", "..."}


class TableChanged(Exception):
    """A table is not laid out as this script expects."""


def expect(ok: bool, problem: str) -> None:
    if not ok:
        raise TableChanged(problem)


def read_table(folder: Path, table: str) -> Iterator[dict[str, str]]:
    path = next((p for p in (folder / f"{table}-eng.zip", folder / f"{table}.zip") if p.exists()), None)
    expect(path is not None, f"No zip for table {table} in {folder}")
    with zipfile.ZipFile(path) as archive, archive.open(f"{table}.csv") as raw:
        yield from csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8-sig", newline=""))


def figure(row: dict[str, str], unit: str) -> tuple[float | None, bool]:
    """The row's value (None when not published) and whether to use it with caution."""
    where = f"{row['REF_DATE']} {row['GEO']} {row['VECTOR']}"
    expect(re.fullmatch(unit, row["UOM"]) is not None, f"{where}: unexpected unit {row['UOM']!r}")
    expect(row["SCALAR_FACTOR"].strip() == "units", f"{where}: unexpected scale {row['SCALAR_FACTOR']!r}")
    status = row["STATUS"].strip()
    if not row["VALUE"].strip():
        expect(status in NOT_PUBLISHED, f"{where}: no value, and unexpected symbol {status!r}")
        return None, False
    expect(status in RELIABLE | {CAUTION}, f"{where}: unexpected symbol {status!r}")
    return float(row["VALUE"]), status == CAUTION


def whole(value: float | None) -> int | None:
    return None if value is None else round(value)


def survey_figures(folder: Path) -> dict:
    """Median and share of holders per region, age group, family type and item."""
    latest = ""
    found: dict[tuple[str, str, str, str], dict[str, tuple[float | None, bool]]] = {}
    for row in read_table(folder, SURVEY):
        if row["REF_DATE"] < latest:
            continue
        if row["REF_DATE"] > latest:
            latest = row["REF_DATE"]
            found = {}
        region = REGIONS.get(row["GEO"])
        age = SURVEY_AGES.get(row["Age group"])
        family = FAMILY_TYPES.get(row["Economic family type"])
        item = ITEMS.get(row["Assets and debts"])
        statistic = row["Statistics"]
        if (
            not (region and age and family and item)
            or statistic not in (MEDIAN, HOLDERS)
            or row["Confidence intervals"] != "Estimate"
        ):
            continue
        cell = found.setdefault((region, age, family, item), {})
        expect(statistic not in cell, f"Table {SURVEY} has two figures for {region} {age} {family} {item}")
        cell[statistic] = figure(row, r"\d{4} constant dollars" if statistic == MEDIAN else "Percentage")

    expect(re.fullmatch(r"\d{4}", latest) is not None, f"Table {SURVEY}: unexpected period {latest!r}")
    groups: dict[str, dict] = {}
    for region in REGIONS.values():
        for age in SURVEY_AGES.values():
            for family in FAMILY_TYPES.values():
                group = groups[f"{region}/{age}/{family}"] = {}
                for item in ITEMS.values():
                    where = f"{region} {age} {family} {item}"
                    cell = found.get((region, age, family, item), {})
                    expect(cell.keys() == {MEDIAN, HOLDERS}, f"Table {SURVEY} has no row for {where}")
                    median, caution = cell[MEDIAN]
                    holders, _ = cell[HOLDERS]
                    expect(holders is None or 0 <= holders <= 100, f"{where}: {holders}% of families")
                    expect(median is None or median > 0 or item == "net_worth", f"{where}: median {median}")
                    group[item] = [whole(median), holders, caution]
    # Always published; without them the labels no longer mean what they did.
    for age in SURVEY_AGES.values():
        for item, (median, holders, _) in groups[f"CA/{age}/family"].items():
            expect(median is not None and holders is not None, f"No figure for Canada, {age}, {item}")
    return {"period": latest, "groups": groups}


def quarter(ref_date: str) -> str:
    """"2026-07" -> "Q3 2026"."""
    match = re.fullmatch(r"(\d{4})-(01|04|07|10)", ref_date)
    expect(match is not None, f"Unexpected quarter {ref_date!r}")
    return f"Q{(int(match[2]) + 2) // 3} {match[1]}"


def latest_percentages(folder: Path, table: str, wanted: dict[str, str], key: str, only: dict[str, str]) -> dict:
    """The newest quarter with a figure for everything in ``wanted`` (label -> code)."""
    periods: dict[str, dict[str, float]] = {}
    for row in read_table(folder, table):
        code = wanted.get(row[key])
        if code is None or row["GEO"] != "Canada" or any(row[k] != v for k, v in only.items()):
            continue
        value, _ = figure(row, "Percent")
        if value is not None:
            expect(-100 <= value <= 100, f"Table {table}: {value}% for {code}")
            period = periods.setdefault(row["REF_DATE"], {})
            expect(code not in period, f"Table {table} has two figures for {code} in {row['REF_DATE']}")
            period[code] = value
    complete = [p for p, values in periods.items() if len(values) == len(wanted)]
    expect(bool(complete), f"Table {table} has no quarter with a figure for each of: {', '.join(wanted)}")
    latest = max(complete)
    return {"period": quarter(latest), "values": {code: periods[latest][code] for code in wanted.values()}}


def build(folder: Path) -> dict:
    debt_share = latest_percentages(
        folder,
        DEBT_SHARE,
        ACCOUNTS_AGES,
        "Characteristics",
        {"Net worth indicators (wealth)": "Liabilities as a share of total assets"},
    )
    saving_rate = latest_percentages(
        folder,
        SAVING_RATE,
        {"Household saving rate": "rate"},
        "Estimates",
        {"Seasonal adjustment": "Seasonally adjusted at annual rates"},
    )
    return {
        "survey": survey_figures(folder),
        "debt_share": debt_share,
        "saving_rate": {"period": saving_rate["period"], "value": saving_rate["values"]["rate"]},
    }


def render(data: dict) -> str:
    """JSON with one group per line, so an update is easy to review."""
    groups = data["survey"]["groups"]
    lines = ",\n".join(f"   {json.dumps(name)}: {json.dumps(group)}" for name, group in groups.items())
    return (
        "{\n"
        f' "saving_rate": {json.dumps(data["saving_rate"])},\n'
        f' "debt_share": {json.dumps(data["debt_share"])},\n'
        ' "survey": {\n'
        f'  "period": {json.dumps(data["survey"]["period"])},\n'
        '  "groups": {\n'
        f"{lines}\n"
        "  }\n }\n}\n"
    )


def download(folder: Path) -> None:
    for table in (SURVEY, DEBT_SHARE, SAVING_RATE):
        url = DOWNLOAD_URL.format(table=table)
        print(f"Downloading {url}")
        with httpx.stream("GET", url, timeout=120, follow_redirects=True) as response:
            response.raise_for_status()
            with (folder / f"{table}-eng.zip").open("wb") as out:
                for chunk in response.iter_bytes():
                    out.write(chunk)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--from", dest="folder", type=Path, help="folder with the zips already downloaded")
    parser.add_argument("--output", type=Path, default=OUTPUT)
    args = parser.parse_args()
    try:
        if args.folder:
            data = build(args.folder)
        else:
            with tempfile.TemporaryDirectory() as temp:
                download(Path(temp))
                data = build(Path(temp))
    except (TableChanged, KeyError, ValueError, zipfile.BadZipFile, httpx.HTTPError) as exc:
        # A KeyError is a column, or the zip's CSV, that is no longer there.
        print(f"Nothing written: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1
    args.output.write_text(render(data), encoding="utf-8", newline="\n")
    print(
        f"{args.output}: survey {data['survey']['period']}, debt share {data['debt_share']['period']}, "
        f"saving rate {data['saving_rate']['period']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
