"""Vietnamese number-to-speech converter (converted from module `Rn`)."""

from __future__ import annotations

import re

_DIGITS = ["không", "một", "hai", "ba", "bốn", "năm", "sáu", "bảy", "tám", "chín"]
_SCALES = ["", "nghìn", "triệu"]

_UNITS: list[tuple[str, str]] = [
    ("km/h", "ki lô mét trên giờ"),
    ("m/s", "mét trên giây"),
    ("km", "ki lô mét"),
    ("cm", "xen ti mét"),
    ("mm", "mi li mét"),
    ("kg", "ki lô gam"),
    ("mg", "mi li gam"),
    ("ml", "mi li lít"),
    ("kw", "ki lô oát"),
    ("%", "phần trăm"),
    ("vnđ", "đồng"),
    ("vnd", "đồng"),
    ("đ", "đồng"),
    ("₫", "đồng"),
    ("usd", "đô la"),
    ("$", "đô la"),
    ("g", "gam"),
    ("l", "lít"),
    ("m", "mét"),
]

_UNIT_MAP: dict[str, str] = {u.lower(): word for u, word in _UNITS}
_UNIT_ALT = "|".join(re.escape(u) for u, _ in _UNITS)
_NUMBER_RE = re.compile(rf"(-)?([$₫])?(\d[\d.,]*\d|\d)({_UNIT_ALT})?", re.I)
_NON_WORD_RE = re.compile(r"[^0-9A-Za-zÀ-ỹĐđ]+")
_ASCII_ALPHA_RE = re.compile(r"^[A-Za-z]+$")


def _read_triplet(n: int, show_zero_hundred: bool) -> list[str]:
    hundreds = n // 100
    rem = n % 100
    tens = rem // 10
    ones = rem % 10
    out: list[str] = []
    if hundreds > 0 or show_zero_hundred:
        out.extend([_DIGITS[hundreds], "trăm"])
    if tens == 0:
        if ones > 0 and (hundreds > 0 or show_zero_hundred):
            out.append("lẻ")
        if ones > 0:
            out.append(_DIGITS[ones])
    elif tens == 1:
        out.append("mười")
        if ones == 5:
            out.append("lăm")
        elif ones > 0:
            out.append(_DIGITS[ones])
    else:
        out.extend([_DIGITS[tens], "mươi"])
        if ones == 1:
            out.append("mốt")
        elif ones == 5:
            out.append("lăm")
        elif ones > 0:
            out.append(_DIGITS[ones])
    return out


def read_cardinal(n: int) -> str:
    if n == 0:
        return "không"
    if n < 0:
        return "âm " + read_cardinal(-n)
    groups: list[int] = []
    cur = n
    while cur > 0:
        groups.append(cur % 1000)
        cur //= 1000
    top = len(groups) - 1
    while top > 0 and groups[top] == 0:
        top -= 1
    words: list[str] = []
    for i in range(top, -1, -1):
        val = groups[i]
        if val == 0:
            continue
        words.extend(_read_triplet(val, i < top))
        scale = _SCALES[i % 3]
        billions = " ".join(["tỷ"] * (i // 3))
        unit = f"{scale} {billions}".strip()
        if unit:
            words.append(unit)
    return " ".join(w for w in words if w)


def _read_digits(s: str) -> str:
    return " ".join(_DIGITS[int(ch)] for ch in s if "0" <= ch <= "9")


def _read_decimal(int_part: str, frac_part: str) -> str:
    head = read_cardinal(int(int_part, 10)) if int_part else "không"
    return f"{head} phẩy {_read_digits(frac_part)}"


def _read_number_token(token: str) -> str:
    m = re.match(r"^([\d.]+),(\d+)$", token)
    if m:
        return _read_decimal(m.group(1).replace(".", ""), m.group(2))
    if re.match(r"^\d{1,3}(\.\d{3})+$", token):
        return read_cardinal(int(token.replace(".", ""), 10))
    m = re.match(r"^(\d+)\.(\d+)$", token)
    if m:
        return _read_decimal(m.group(1), m.group(2))
    digits = re.sub(r"\D", "", token)
    if digits:
        if (len(digits) >= 2 and digits[0] == "0") or len(digits) > 15:
            return _read_digits(digits)
        return read_cardinal(int(digits, 10))
    return token


def expand_numbers_for_speech(text: str | None) -> str:
    def repl(match: re.Match[str]) -> str:
        sign, prefix_cur, num_tok, suffix_unit = match.groups()
        spoken = _read_number_token(num_tok)
        if sign == "-":
            spoken = "âm " + spoken
        parts = [spoken]
        if suffix_unit:
            word = _UNIT_MAP.get(suffix_unit.lower())
            if word:
                parts.append(word)
        if prefix_cur:
            word = _UNIT_MAP.get(prefix_cur.lower())
            if word:
                parts.append(word)
        return " ".join(p for p in parts if p)

    return _NUMBER_RE.sub(repl, str(text or ""))


def _count_english_syllables(word: str) -> int:
    groups = re.findall(r"[aeiouy]+", word.lower())
    return len(groups) if groups else 1


def vi_syllables_spoken(text: str | None) -> int:
    expanded = expand_numbers_for_speech(text)
    total = 0
    for tok in _NON_WORD_RE.split(expanded):
        if tok:
            if len(tok) >= 4 and _ASCII_ALPHA_RE.match(tok):
                total += _count_english_syllables(tok)
            else:
                total += 1
    return total
