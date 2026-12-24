"""Resolve quoted event times against a saved civil date."""
import re
from calendar import monthrange
from datetime import date, timedelta

DAYS = {
    "大前天": -3, "前天": -2, "昨天": -1, "昨日": -1, "今天": 0, "今日": 0,
    "昨晚": -1, "昨夜": -1, "昨早": -1, "当天": 0, "当日": 0, "今早": 0, "今晚": 0,
    "明天": 1, "明日": 1, "明早": 1, "明晚": 1, "后天": 2, "大后天": 3,
}
DIGITS = "零一二三四五六七八九"
NUMBER = r"(?:[0-9]{1,5}|[零一二两三四五六七八九十百千]{1,7})"
DAY_WORD = "|".join(DAYS)
# The longer calendar forms precede their shorter prefixes.
TIME_PATTERN = re.compile(
    rf"[0-9]{{4}}-[0-9]{{2}}-[0-9]{{2}}|"
    rf"[0-9]{{4}}\s*年(?:\s*[0-9]{{1,2}}\s*月(?:\s*[0-9]{{1,2}}\s*[日号])?)?|"
    rf"(?:前年|去年|今年|明年|后年)\s*(?:[0-9]{{1,2}}\s*月(?:\s*[0-9]{{1,2}}\s*[日号])?)?|"
    rf"(?:上|本|这|下)(?:个)?月(?:\s*[0-9]{{1,2}}\s*[日号])?|"
    rf"(?:上|本|这|下)(?:个)?(?:周|星期|礼拜)\s*[一二三四五六日天1-7]|"
    rf"{NUMBER}\s*(?:天|周|星期|个?月|年)\s*[前后](?!天|年)|"
    rf"{DAY_WORD}"
)
CLOCK = re.compile(
    r"\s*(?:凌晨|早上|上午|中午|下午|傍晚|晚上)?\s*"
    r"(?:(?:[0-9]{1,2}|[零一二两三四五六七八九十]{1,3})\s*点(?:半|[0-9]{1,2}分?)?|[0-9]{1,2}:[0-9]{2})?\s*"
)
WEEKDAY = {char: day for day, char in enumerate("一二三四五六日", 1)} | {"天": 7}


def saved_reference(value: dict) -> date | None:
    written = re.fullmatch(
        r"([0-9]{4}-[0-9]{2}-[0-9]{2})T[0-9]{2}:[0-9]{2}:[0-9]{2}"
        r"(?:\.[0-9]+)?(?:Z|[+-][0-9]{2}:[0-9]{2})",
        value.get("writtenAt") or "",
    )
    for candidate in (value.get("aiReferenceDate"), written[1] if written else None):
        if isinstance(candidate, str) and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", candidate):
            try:
                return date.fromisoformat(candidate)
            except ValueError:
                pass
    return None


def _number(value: str) -> int:
    if value.isascii():
        return int(value)
    units = {"十": 10, "百": 100, "千": 1000}
    total, digit = 0, None
    for char in value.replace("两", "二"):
        if char in units:
            total += (1 if digit is None else digit) * units[char]
            digit = None
        else:
            digit = DIGITS.index(char)
    return total + (digit or 0)


def _calendar(year: int, month: int | None = None, day: int | None = None) -> str:
    if not 1 <= year <= 9999:
        raise ValueError("invalid year")
    if month is None:
        return f"{year:04d}"
    if not 1 <= month <= 12:
        raise ValueError("invalid month")
    if day is None:
        return f"{year:04d}-{month:02d}"
    return date(year, month, day).isoformat()


def _resolve(word: str, reference: date | None) -> str | None:
    if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", word):
        return date.fromisoformat(word).isoformat()
    absolute = re.fullmatch(r"([0-9]{4})年(?:([0-9]{1,2})月(?:([0-9]{1,2})[日号])?)?", word)
    if absolute:
        return _calendar(*(int(part) if part else None for part in absolute.groups()))
    if reference is None:
        return None
    if word in DAYS:
        return (reference + timedelta(days=DAYS[word])).isoformat()
    year = re.fullmatch(r"(前年|去年|今年|明年|后年)(?:([0-9]{1,2})月(?:([0-9]{1,2})[日号])?)?", word)
    if year:
        delta = {"前年": -2, "去年": -1, "今年": 0, "明年": 1, "后年": 2}[year[1]]
        return _calendar(reference.year + delta, int(year[2]) if year[2] else None, int(year[3]) if year[3] else None)
    shifts = {"上": -1, "本": 0, "这": 0, "下": 1}
    month = re.fullmatch(r"([上本这下])个?月(?:([0-9]{1,2})[日号])?", word)
    if month:
        y, m = divmod(reference.year * 12 + reference.month - 1 + shifts[month[1]], 12)
        return _calendar(y, m + 1, int(month[2]) if month[2] else None)
    week = re.fullmatch(r"([上本这下])个?(?:周|星期|礼拜)([一二三四五六日天1-7])", word)
    if week:
        weekday = WEEKDAY[week[2]] if week[2] in WEEKDAY else int(week[2])
        return (reference + timedelta(days=shifts[week[1]] * 7 + weekday - reference.isoweekday())).isoformat()
    offset = re.fullmatch(rf"({NUMBER})(天|周|星期|个?月|年)(前|后)", word)
    if offset:
        count = _number(offset[1]) * (-1 if offset[3] == "前" else 1)
        unit = offset[2]
        if unit in {"天", "周", "星期"}:
            return (reference + timedelta(days=count * (1 if unit == "天" else 7))).isoformat()
        y, m = divmod(reference.year * 12 + reference.month - 1 + count * (12 if unit == "年" else 1), 12)
        return _calendar(y, m + 1, min(reference.day, monthrange(y, m + 1)[1]))
    return None


def event_date(expression: str, evidence: str, reference: date | None) -> str | None:
    # Resolve a complete token only. E.g. a model quoting “去年” from
    # “去年 3 月” must not discard the more precise source expression.
    expression = expression.strip()
    for match in TIME_PATTERN.finditer(evidence):
        calendar = match[0].strip()
        if not expression.startswith(calendar) or not CLOCK.fullmatch(expression[len(calendar):]):
            continue
        try:
            return _resolve(re.sub(r"\s+", "", calendar), reference)
        except (ValueError, OverflowError):
            return None
    return None
