#!/usr/bin/env python3
"""Server for the Shadow//Signal English practice app."""

from __future__ import annotations

import json
import io
import re
import os
import subprocess
import sys
import tempfile
import threading
import wave
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent
LOG_DIR = ROOT / "logs"
ERROR_LOG = LOG_DIR / "error.log"
MODEL_DIR = ROOT / ".model-cache"
MODEL_NAME = os.environ.get("SHADOW_MODEL", "base.en")
VOICE_NAME = os.environ.get("SHADOW_VOICE", "en_US-lessac-medium")
VOICE_DIR = ROOT / ".voice-cache"
MAX_AUDIO_BYTES = 25 * 1024 * 1024
MODEL = None
MODEL_LOCK = threading.Lock()
MODEL_ERROR = None
VOICE = None
VOICE_LOCK = threading.Lock()
VOICE_ERROR = None
LOG_LOCK = threading.Lock()
PROFILE_ID_RE = re.compile(r"[A-Za-z0-9_-]{1,80}\Z")
LOG_EVENTS = {
    "profile_known", "profile_created", "profile_activated", "settings_changed",
    "custom_phrase_added", "phrase_attempt", "review_opened",
}
LOG_DETAIL_FIELDS = {
    "level", "mode", "topic", "skill", "phrase_id", "correct", "percent", "attempt", "due_count",
}

os.environ.setdefault("HF_HOME", str(MODEL_DIR))
os.environ.setdefault("HUGGINGFACE_HUB_CACHE", str(MODEL_DIR / "hub"))


def log_record(path: Path, record: dict):
    try:
        LOG_DIR.mkdir(parents=True, exist_ok=True)
        line = json.dumps(record, ensure_ascii=False, separators=(",", ":"))
        with LOG_LOCK:
            with path.open("a", encoding="utf-8") as output:
                output.write(line + "\n")
        return True
    except OSError as exc:
        print(f"Не удалось записать лог {path.name}: {exc}", file=sys.stderr)
        return False


def write_error_log(
    source: str,
    message: str,
    *,
    profile_id: str | None = None,
    profile_name: str | None = None,
    stack: str | None = None,
):
    record = {
        "timestamp": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": source[:80],
        "error": message[:2000],
    }
    if profile_id:
        record["profile_id"] = profile_id[:80]
    if profile_name:
        record["profile_name"] = profile_name[:32]
    if stack:
        record["stack"] = stack[:4000]
    return log_record(ERROR_LOG, record)


def write_profile_log(profile_id: str, profile_name: str, event: str, details: dict):
    safe_details = {}
    for key, value in details.items():
        if key not in LOG_DETAIL_FIELDS:
            continue
        if isinstance(value, str):
            safe_details[key] = value[:120]
        elif isinstance(value, (bool, int, float)) or value is None:
            safe_details[key] = value
    record = {
        "timestamp": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "profile_id": profile_id,
        "profile_name": profile_name[:32],
        "event": event,
        "details": safe_details,
    }
    return log_record(LOG_DIR / f"profile-{profile_id}.log", record)


def initialize_logs():
    LOG_DIR.mkdir(parents=True, exist_ok=True)
    ERROR_LOG.touch(exist_ok=True)


def load_model():
    global MODEL, MODEL_ERROR
    if MODEL is not None:
        return MODEL
    with MODEL_LOCK:
        if MODEL is not None:
            return MODEL
        try:
            from faster_whisper import WhisperModel

            MODEL_DIR.mkdir(exist_ok=True)
            MODEL = WhisperModel(
                MODEL_NAME,
                device="cpu",
                compute_type="int8",
                download_root=str(MODEL_DIR),
            )
            MODEL_ERROR = None
        except Exception as exc:  # surfaced in the engine status
            MODEL_ERROR = str(exc)
            raise
    return MODEL


def load_voice():
    global VOICE, VOICE_ERROR
    if VOICE is not None:
        return VOICE
    with VOICE_LOCK:
        if VOICE is not None:
            return VOICE
        try:
            from piper_tts import PiperVoice

            VOICE_DIR.mkdir(exist_ok=True)
            model_path = VOICE_DIR / f"{VOICE_NAME}.onnx"
            config_path = VOICE_DIR / f"{VOICE_NAME}.onnx.json"
            if not model_path.is_file() or not config_path.is_file():
                result = subprocess.run(
                    [sys.executable, "-m", "piper_tts.download_voices", "--data-dir", str(VOICE_DIR), VOICE_NAME],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                    timeout=300,
                    check=False,
                )
                if result.returncode:
                    raise RuntimeError((result.stderr or result.stdout or "Download failed")[-500:])
            VOICE = PiperVoice.load(str(model_path))
            VOICE_ERROR = None
        except Exception as exc:
            VOICE_ERROR = f"{type(exc).__name__}: {exc}"
            raise
    return VOICE


class Handler(BaseHTTPRequestHandler):
    server_version = "ShadowSignal/1.01"

    def log_message(self, fmt, *args):
        # Keep terminal output useful without logging recording contents.
        print("[%s] %s" % (self.log_date_time_string(), fmt % args))

    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/status":
            try:
                import importlib.util

                installed = importlib.util.find_spec("faster_whisper") is not None
                piper_installed = importlib.util.find_spec("piper_tts") is not None
            except (ImportError, ValueError):
                installed = False
                piper_installed = False
            self.send_json(200, {
                "ok": installed,
                "model": MODEL_NAME,
                "loaded": MODEL is not None,
                "error": MODEL_ERROR,
                "tts_ok": piper_installed,
                "tts_ready": VOICE is not None,
                "tts_voice": VOICE_NAME,
                "tts_error": VOICE_ERROR,
            })
            return
        if path == "/api/phrases":
            try:
                body = (ROOT / "data" / "phrases.json").read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            except OSError as exc:
                write_error_log("read_phrases", f"{type(exc).__name__}: {exc}")
                self.send_json(500, {"error": "Не удалось прочитать список фраз."})
            return
        if path == "/api/real-phrases":
            try:
                body = (ROOT / "data" / "real_phrases.json").read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)
            except OSError as exc:
                write_error_log("read_real_phrases", f"{type(exc).__name__}: {exc}")
                self.send_json(500, {"error": "Не удалось прочитать список записей."})
            return
        if path == "/":
            path = "/index.html"
        candidate = (ROOT / path.lstrip("/")).resolve()
        if ROOT not in candidate.parents or "logs" in candidate.relative_to(ROOT).parts or not candidate.is_file():
            self.send_error(404)
            return
        if any(part.startswith(".") for part in candidate.relative_to(ROOT).parts):
            self.send_error(404)
            return
        suffix = candidate.suffix.lower()
        content_type = {
            ".html": "text/html; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
            ".json": "application/json; charset=utf-8",
            ".mp3": "audio/mpeg",
            ".svg": "image/svg+xml",
        }.get(suffix, "application/octet-stream")
        try:
            body = candidate.read_bytes()
        except OSError as exc:
            write_error_log("read_static_file", f"{type(exc).__name__}: {exc}")
            self.send_error(500)
            return
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        path = urlparse(self.path).path
        if path == "/api/log":
            self.receive_log()
            return
        if path == "/api/speak":
            self.speak_phrase()
            return
        if path != "/api/transcribe":
            self.send_error(404)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_json(400, {"error": "Некорректный размер аудиозаписи."})
            return
        if length <= 0 or length > MAX_AUDIO_BYTES:
            self.send_json(413, {"error": "Запись пустая или больше 25 МБ."})
            return
        audio = self.rfile.read(length)
        if len(audio) != length:
            self.send_json(400, {"error": "Не удалось полностью получить запись."})
            return

        suffix = ".ogg" if "ogg" in self.headers.get("Content-Type", "") else ".webm"
        temp_path = None
        try:
            model = load_model()
            with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as temp:
                temp.write(audio)
                temp_path = temp.name
            segments, info = model.transcribe(
                temp_path,
                language="en",
                beam_size=5,
                vad_filter=True,
                condition_on_previous_text=False,
                initial_prompt="English speech. Transcribe the exact words that were spoken.",
            )
            transcript = " ".join(segment.text.strip() for segment in segments).strip()
            self.send_json(200, {
                "text": transcript,
                "language": getattr(info, "language", "en"),
                "model": MODEL_NAME,
            })
        except Exception as exc:
            profile_id = self.headers.get("X-Profile-ID", "")
            if not PROFILE_ID_RE.fullmatch(profile_id):
                profile_id = ""
            write_error_log("transcribe", f"{type(exc).__name__}: transcription failed", profile_id=profile_id or None)
            self.send_json(500, {
                "error": "Не получилось обработать запись.",
                "detail": f"{type(exc).__name__}: {exc}"[:500],
            })
        finally:
            if temp_path:
                try:
                    Path(temp_path).unlink(missing_ok=True)
                except OSError as exc:
                    write_error_log("audio_cleanup", f"{type(exc).__name__}: {exc}")

    def receive_log(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_json(400, {"error": "Некорректный размер записи лога."})
            return
        if length <= 0 or length > 16 * 1024:
            self.send_json(413, {"error": "Запись лога пустая или слишком большая."})
            return
        try:
            payload = json.loads(self.rfile.read(length))
            if not isinstance(payload, dict):
                raise ValueError("Ожидался JSON-объект")
            profile_id = str(payload.get("profile_id", ""))
            profile_name = str(payload.get("profile_name", "Профиль"))[:32]
            event = str(payload.get("event", ""))
            details = payload.get("details", {})
            if not isinstance(details, dict):
                raise ValueError("Поле details должно быть объектом")
        except (ValueError, json.JSONDecodeError, UnicodeDecodeError) as exc:
            self.send_json(400, {"error": "Не удалось прочитать запись лога.", "detail": str(exc)[:200]})
            return

        if event == "client_error":
            written = write_error_log(
                str(payload.get("source", "client")),
                str(payload.get("message", "Ошибка клиента")),
                profile_id=profile_id if PROFILE_ID_RE.fullmatch(profile_id) else None,
                profile_name=profile_name,
                stack=str(payload.get("stack", "")),
            )
            if not written:
                self.send_json(500, {"error": "Не удалось записать ошибку в лог."})
                return
            self.send_json(202, {"ok": True})
            return
        if not PROFILE_ID_RE.fullmatch(profile_id) or event not in LOG_EVENTS:
            self.send_json(400, {"error": "Некорректный профиль или тип события."})
            return
        if not write_profile_log(profile_id, profile_name, event, details):
            self.send_json(500, {"error": "Не удалось записать событие профиля в лог."})
            return
        self.send_json(202, {"ok": True})

    def speak_phrase(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > 4096:
                raise ValueError
            data = json.loads(self.rfile.read(length))
            text = str(data.get("text", "")).strip()
            speed = float(data.get("speed", 1))
            if not text or len(text) > 300:
                self.send_json(400, {"error": "Фраза должна содержать от 1 до 300 символов."})
                return
            if speed not in (0.75, 0.9, 1.0):
                speed = 1.0
        except (ValueError, json.JSONDecodeError, TypeError):
            self.send_json(400, {"error": "Не удалось прочитать фразу для озвучивания."})
            return

        try:
            voice = load_voice()
            from piper_tts import SynthesisConfig

            buffer = io.BytesIO()
            config = SynthesisConfig(length_scale=1 / speed, sentence_silence=0.18)
            with VOICE_LOCK:
                with wave.open(buffer, "wb") as wav_file:
                    voice.synthesize_wav(text, wav_file, syn_config=config)
            audio = buffer.getvalue()
        except Exception as exc:
            profile_id = self.headers.get("X-Profile-ID", "")
            if not PROFILE_ID_RE.fullmatch(profile_id):
                profile_id = ""
            write_error_log("speak", f"{type(exc).__name__}: speech synthesis failed", profile_id=profile_id or None)
            self.send_json(500, {"error": "Не удалось подготовить голос.", "detail": f"{type(exc).__name__}: {exc}"[:500]})
            return
        self.send_response(200)
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Content-Length", str(len(audio)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(audio)

def main():
    initialize_logs()
    host = "127.0.0.1"
    port = int(os.environ.get("SHADOW_PORT", "8765"))
    server = ThreadingHTTPServer((host, port), Handler)
    print("Shadow//Signal запущен.")
    print(f"Модель распознавания: {MODEL_NAME} · CPU int8")
    print("Остановка: Ctrl+C")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nСервер остановлен.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
