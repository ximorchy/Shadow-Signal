#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$(readlink -f "$0")")"

if ! command -v uv >/dev/null 2>&1; then
  echo "Нужен uv для установки Python. Инструкция: https://docs.astral.sh/uv/getting-started/installation/"
  exit 1
fi

if ! uv python list --only-installed | grep -q '3\.12'; then
  echo "Устанавливаю Python 3.12 для распознавания речи…"
  uv python install 3.12
fi

if [[ ! -x .venv/bin/python ]]; then
  uv venv --python 3.12 .venv
fi

req_hash="$(sha256sum requirements.txt | cut -d ' ' -f 1)"
if [[ ! -f .venv/.shadow-signal-deps ]] || [[ "$(cat .venv/.shadow-signal-deps)" != "$req_hash" ]]; then
  echo "Устанавливаю и обновляю зависимости распознавания речи…"
  uv pip install --python .venv/bin/python -r requirements.txt
  printf '%s\n' "$req_hash" > .venv/.shadow-signal-deps
fi

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "Не найден ffmpeg. Установите его пакетным менеджером вашей системы и запустите снова."
  exit 1
fi

echo
echo "Открываю Shadow//Signal в браузере."
echo "Whisper base.en загрузится при первом распознавании (~145 МБ)."
echo "Голос Piper загрузится при первом прослушивании фразы."
echo "Остановка: Ctrl+C."
if command -v xdg-open >/dev/null 2>&1 && [[ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]]; then
  (sleep 1; xdg-open "http://127.0.0.1:8765" >/dev/null 2>&1 || true) &
fi
exec .venv/bin/python server.py
