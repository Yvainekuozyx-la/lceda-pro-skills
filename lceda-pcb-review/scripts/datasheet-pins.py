"""Extract explicit table columns in PDF points. No inference from board data."""
import hashlib
import json
import re
import sys
from pathlib import Path


def extract(pdf, mpn, tables):
    import pymupdf
    data = Path(pdf).read_bytes()
    found = {}
    with pymupdf.open(stream=data, filetype="pdf") as doc:
        pattern = r"(?<![A-Za-z0-9_-])" + re.escape(mpn) + r"(?![A-Za-z0-9_-])"
        if not mpn or not any(re.search(pattern, p.get_text()) for p in doc):
            raise ValueError("Exact model missing from PDF")
        for page, top, bottom, left, right, start, end in tables:
            if not 1 <= page <= len(doc) or not left < right <= start < end:
                raise ValueError("Invalid page or columns")
            words = [w for w in doc[page-1].get_text("words") if top <= w[1] <= bottom]
            for x, y, _, _, num, *_ in words:
                if not left <= x < right or not re.fullmatch(r"[A-Z]*[0-9]+", num):
                    continue
                names = [w[4] for w in words if start <= w[0] < end and abs(w[1]-y) <= 2]
                if num in found or len(names) != 1:
                    raise ValueError("Duplicate or ambiguous row " + num)
                found[num] = dict(name=names[0], page=page, xy=[round(x, 2), round(y, 2)])
    if not found:
        raise ValueError("No rows")
    return dict(mpn=mpn, sha256=hashlib.sha256(data).hexdigest(), pins=found)


if __name__ == "__main__":
    config, out = sys.argv[1:]
    src = Path(config)
    jobs = json.loads(src.read_text(encoding="utf-8-sig"))
    result = {ref: extract(src.parent / job["pdf"], job["mpn"], job["tables"])
              for ref, job in jobs.items()}
    with open(out, "x", encoding="utf8") as f:
        json.dump(result, f, indent=2)

