#!/usr/bin/env python3
"""Server for the Shadow//Signal English practice app."""

from __future__ import annotations

import json
import io
import os
import subprocess
import sys
import tempfile
import threading
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent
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

os.environ.setdefault("HF_HOME", str(MODEL_DIR))
os.environ.setdefault("HUGGINGFACE_HUB_CACHE", str(MODEL_DIR / "hub"))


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
    server_version = "ShadowSignal/0.1"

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
            except OSError:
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
            except OSError:
                self.send_json(500, {"error": "Не удалось прочитать список записей."})
            return
        if path == "/":
            path = "/index.html"
        candidate = (ROOT / path.lstrip("/")).resolve()
        if ROOT not in candidate.parents or not candidate.is_file():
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
        body = candidate.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        path = urlparse(self.path).path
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
            self.send_json(500, {
                "error": "Не получилось обработать запись.",
                "detail": f"{type(exc).__name__}: {exc}"[:500],
            })
        finally:
            if temp_path:
                try:
                    Path(temp_path).unlink(missing_ok=True)
                except OSError:
                    pass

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
            self.send_json(500, {"error": "Не удалось подготовить голос.", "detail": f"{type(exc).__name__}: {exc}"[:500]})
            return
        self.send_response(200)
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Content-Length", str(len(audio)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(audio)

def main():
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
