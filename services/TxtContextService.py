import math
import re
from pathlib import Path
from typing import Any

from pathfinder_ucd_modern.core.config import DATA_ROOT


class TxtContextService:
    def __init__(self, txt_root: Path | None = None):
        self.txt_root = txt_root or DATA_ROOT / "txt"

    def search(self, query: str, limit: int = 4) -> dict[str, Any]:
        query = (query or "").strip()
        if not query:
            return {"query": query, "matches": [], "count": 0}

        terms = self._query_terms(query)
        matches = []
        for path in sorted(self.txt_root.glob("*.txt*")):
            text = path.read_text(encoding="utf-8", errors="ignore")
            doc_name = self._display_name(path)
            for index, chunk in enumerate(self._chunks(text)):
                score = self._score(query, terms, doc_name, chunk)
                if score <= 0:
                    continue
                matches.append({
                    "source": path.name,
                    "title": doc_name,
                    "chunk_index": index,
                    "score": round(score, 3),
                    "text": chunk[:2400],
                })

        matches.sort(key=lambda item: item["score"], reverse=True)
        selected = matches[:max(1, int(limit or 4))]
        return {
            "query": query,
            "matches": selected,
            "count": len(selected),
            "total_matches": len(matches),
        }

    def _chunks(self, text: str) -> list[str]:
        sections = re.split(r"\n(?=#{1,4}\s+)", text)
        chunks = []
        for section in sections:
            section = section.strip()
            if not section:
                continue
            if len(section) <= 2600:
                chunks.append(section)
                continue
            lines = section.splitlines()
            current = []
            current_len = 0
            for line in lines:
                if current and current_len + len(line) > 2200:
                    chunks.append("\n".join(current).strip())
                    current = []
                    current_len = 0
                current.append(line)
                current_len += len(line) + 1
            if current:
                chunks.append("\n".join(current).strip())
        return chunks

    def _score(self, query: str, terms: list[str], doc_name: str, chunk: str) -> float:
        haystack = f"{doc_name}\n{chunk}".lower()
        query_lower = query.lower()
        score = 0.0
        for term in terms:
            if term in haystack:
                score += 1.0 + min(3, haystack.count(term)) * 0.25
        if query_lower in haystack:
            score += 3.0
        for alias, boost_terms in DOC_ALIASES.items():
            if any(term in query_lower for term in boost_terms) and alias in doc_name.lower():
                score += 5.0
        return score / math.sqrt(max(1, len(chunk) / 800))

    def _query_terms(self, query: str) -> list[str]:
        words = re.findall(r"[A-Za-z0-9]+|[\u4e00-\u9fff]{2,}", query.lower())
        normalized = []
        for word in words:
            if word in STOP_WORDS or len(word) < 2:
                continue
            normalized.append(word)
        return sorted(set(normalized), key=len, reverse=True)

    def _display_name(self, path: Path) -> str:
        name = path.name
        while name.lower().endswith(".txt"):
            name = name[:-4]
        return name.replace("_", " ").strip()


STOP_WORDS = {
    "about", "what", "when", "where", "which", "with", "does", "the", "and",
    "for", "can", "how", "into", "uc", "ucd", "ucdavis", "davis",
}

DOC_ALIASES = {
    "ap": ["ap", "advanced placement", "credit", "credits"],
    "ib": ["ib", "international baccalaureate", "credit", "credits"],
    "math placement": ["math placement", "mra", "math readiness", "placement", "honorlock"],
    "chemistry placement": ["chemistry placement", "chem placement", "placement"],
}
