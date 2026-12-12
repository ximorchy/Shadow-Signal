#!/usr/bin/env python3
"""Validate built-in phrase catalogs and their bundled audio files."""

from __future__ import annotations

import json
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LEVELS = ("A1", "A2", "B1", "B2", "C1")
TOPICS = {"everyday", "travel", "food", "work", "education", "health", "nature", "home", "people"}
SKILLS = {"general", "question", "past", "future", "modal", "conditional", "negative", "articles", "connected"}
WORD = re.compile(r"\b[\w’']+\b", re.UNICODE)


def validate_catalog(path: Path, real_audio: bool) -> list[str]:
    problems: list[str] = []
    try:
        items = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        return [f"{path.relative_to(ROOT)}: не удалось прочитать JSON: {exc}"]
    if not isinstance(items, list):
        return [f"{path.relative_to(ROOT)}: ожидается JSON-массив"]
    if len(items) != 250:
        problems.append(f"{path.relative_to(ROOT)}: ожидалось 250 фраз, найдено {len(items)}")

    counts: Counter[str] = Counter()
    ids: set[str] = set()
    for index, item in enumerate(items, start=1):
        label = f"{path.relative_to(ROOT)}:{index}"
        if not isinstance(item, dict):
            problems.append(f"{label}: элемент должен быть объектом")
            continue
        for field in ("id", "level", "title", "text", "topic", "skills"):
            if field not in item:
                problems.append(f"{label}: отсутствует поле {field}")
        phrase_id = item.get("id")
        if not isinstance(phrase_id, str) or not phrase_id.strip():
            problems.append(f"{label}: id должен быть непустой строкой")
        elif phrase_id in ids:
            problems.append(f"{label}: повторяется id {phrase_id}")
        else:
            ids.add(phrase_id)
        if not isinstance(item.get("title"), str) or not item["title"].strip():
            problems.append(f"{label}: title должен быть непустой строкой")
        level = item.get("level")
        if level not in LEVELS:
            problems.append(f"{label}: недопустимый уровень {level!r}")
        else:
            counts[level] += 1
        text = item.get("text")
        if not isinstance(text, str) or len(WORD.findall(text)) < 3 or not re.search(r"[.!?]$", text.strip()):
            problems.append(f"{label}: фраза должна содержать не менее трёх слов и заканчиваться знаком препинания")
        if item.get("topic") not in TOPICS:
            problems.append(f"{label}: неизвестная тема {item.get('topic')!r}")
        skills = item.get("skills")
        valid_skills = isinstance(skills, list) and bool(skills) and all(isinstance(skill, str) and skill in SKILLS for skill in skills)
        if not valid_skills or len(skills) != len(set(skills)):
            problems.append(f"{label}: skills должен быть непустым списком известных типов")
        if real_audio:
            for field in ("audio", "speaker", "license", "source_url"):
                if not isinstance(item.get(field), str) or not item[field].strip():
                    problems.append(f"{label}: отсутствует обязательное поле {field}")
            audio_name = item.get("audio", "")
            if audio_name and (Path(audio_name).name != audio_name or not (ROOT / "data" / "real_speakers" / audio_name).is_file()):
                problems.append(f"{label}: не найден аудиофайл {audio_name!r}")

    for level in LEVELS:
        if counts[level] != 50:
            problems.append(f"{path.relative_to(ROOT)}: для {level} ожидалось 50 фраз, найдено {counts[level]}")
    return problems


def main() -> int:
    catalogs = ((ROOT / "data" / "phrases.json", False), (ROOT / "data" / "real_phrases.json", True))
    problems = [problem for path, is_real in catalogs for problem in validate_catalog(path, is_real)]
    if problems:
        print("Проверка учебных данных не пройдена:")
        print("\n".join(f"- {problem}" for problem in problems))
        return 1
    print("Проверка пройдена: по 50 фраз на каждом уровне в обоих наборах; поля и аудиофайлы на месте.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
