import asyncio
import base64
import gc
import io
import json
import logging
import re
import secrets
import time
from concurrent.futures import ThreadPoolExecutor

from aiohttp import BodyPartReader, web
from PIL import Image, UnidentifiedImageError
from gpu import bind_model_gpu


MODEL = "flux2-klein-4b"
CHECKPOINT = "/models/flux2-klein-4b"
MAX_REFERENCES = 5  # The PDFit storyboard permits five actors per panel.
MAX_FILE = 4 * 1024 * 1024
MAX_TEXT = 64 * 1024
MAX_BODY = MAX_REFERENCES * MAX_FILE + 2 * MAX_TEXT
FIELDS = {"model", "size", "prompt", "n", "response_format", "seed"}


class InvalidInput(ValueError):
    pass


def error(message, status, code="invalid_request", headers=None):
    return web.json_response({"error": {"code": code, "message": message}}, status=status, headers=headers)


def fields(data):
    if not isinstance(data, dict) or data.keys() - FIELDS:
        raise InvalidInput("Unknown request field")
    if data.get("model") != MODEL or str(data.get("n", 1)) != "1":
        raise InvalidInput(f"Use model {MODEL} and n=1")
    if data.get("response_format", "b64_json") != "b64_json":
        raise InvalidInput("Only b64_json is supported")
    prompt = data.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt.encode()) > MAX_TEXT:
        raise InvalidInput("A non-empty text prompt is required")
    size = data.get("size", "1024x1024")
    match = re.fullmatch(r"(\d{3,4})x(\d{3,4})", size) if isinstance(size, str) else None
    if not match:
        raise InvalidInput("Invalid image size")
    width, height = map(int, match.groups())
    if (min(width, height) < 256 or max(width, height) > 1536 or width % 64 or height % 64
            or width * height > 1536 * 1024 or max(width, height) > 3 * min(width, height)):
        raise InvalidInput("Image size exceeds the supported range")
    seed = data.get("seed", secrets.randbits(32))
    if not re.fullmatch(r"[0-9]{1,10}", str(seed)) or int(seed) > 0xffffffff:
        raise InvalidInput("Invalid seed")
    return prompt.strip(), width, height, int(seed)


async def read_input(request):
    if request.content_length and request.content_length > MAX_BODY:
        raise InvalidInput("Request is too large")
    if request.path.endswith("/generations"):
        if request.content_type != "application/json":
            raise InvalidInput("Generations require JSON")
        raw = await request.read()
        if len(raw) > MAX_TEXT * 2:
            raise InvalidInput("Request is too large")
        return fields(json.loads(raw)), []
    if request.content_type != "multipart/form-data":
        raise InvalidInput("Edits require multipart image uploads")
    reader = await request.multipart()
    parts, photos = {}, []
    total = 0
    while (part := await reader.next()) is not None:
        if not isinstance(part, BodyPartReader):
            raise InvalidInput("Nested multipart fields are unsupported")
        photo = part.name in ("image", "image[]")
        if photo:
            if len(photos) >= MAX_REFERENCES or part.filename is None:
                raise InvalidInput("Supply one to five uploaded images")
        elif part.name not in FIELDS or part.name in parts or part.filename is not None:
            raise InvalidInput("Unexpected multipart field")
        chunks = bytearray()
        while chunk := await part.read_chunk(65536):
            total += len(chunk)
            if total > MAX_BODY or len(chunks) + len(chunk) > (MAX_FILE if photo else MAX_TEXT):
                raise InvalidInput("Multipart field is too large")
            chunks.extend(chunk)
        if photo:
            photos.append(chunks)
        else:
            parts[part.name] = chunks.decode("utf-8")
    if not photos:
        raise InvalidInput("Edits require at least one uploaded image")
    return fields(parts), photos


def reference(data):
    try:
        with Image.open(io.BytesIO(data), formats=("PNG", "JPEG", "WEBP")) as source:
            if min(source.size) < 16 or source.width * source.height > 4_194_304 or getattr(source, "is_animated", False):
                raise InvalidInput("Invalid reference dimensions or animation")
            source.thumbnail((640, 640), Image.Resampling.LANCZOS)
            if min(source.size) < 16:
                raise InvalidInput("Invalid reference aspect ratio")
            rgba = source.convert("RGBA")
            rgb = Image.new("RGB", rgba.size, "#eeeeea")
            rgb.paste(rgba, mask=rgba.getchannel("A"))
            return rgb
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as problem:
        raise InvalidInput("Invalid uploaded image") from problem


class Illustrator:
    def __init__(self):
        self.gpu = bind_model_gpu()
        import torch
        from diffusers import Flux2KleinPipeline
        print(f"Comic illustrator GPU: {self.gpu['name']} ({self.gpu['uuid']}, PCI {self.gpu['pci']})", flush=True)
        self.pipe = Flux2KleinPipeline.from_pretrained(CHECKPOINT, dtype=torch.bfloat16,
                                                       use_safetensors=True, local_files_only=True)
        self.pipe.enable_model_cpu_offload()
        self.pipe.set_progress_bar_config(disable=True)
        self.worker = ThreadPoolExecutor(max_workers=1)
        self.lock = asyncio.Lock()
        self.admitted = 0

    def draw(self, args, uploads):
        import torch
        prompt, width, height, seed = args
        photos = [reference(data) for data in uploads]
        try:
            with torch.inference_mode():
                image = self.pipe(prompt=prompt, image=photos or None, width=width, height=height,
                                  num_inference_steps=4, guidance_scale=1.0,
                                  generator=torch.Generator("cpu").manual_seed(seed)).images[0]
            png = io.BytesIO()
            image.save(png, format="PNG")
            return base64.b64encode(png.getvalue()).decode("ascii")
        except Exception:
            self.pipe.maybe_free_model_hooks()
            gc.collect()
            torch.cuda.empty_cache()
            raise

    async def generate(self, request):
        if self.admitted >= 3:
            return error("model_busy", 503, "model_busy", {"Retry-After": "5"})
        self.admitted += 1
        try:
            try:
                args, photos = await asyncio.wait_for(read_input(request), 30)
            except (ValueError, AssertionError, KeyError, web.HTTPRequestEntityTooLarge):
                return error("Invalid image request, fields or size", 400)
            except TimeoutError:
                return error("Upload timed out", 408)
            async with self.lock:
                if request.transport is None or request.transport.is_closing():
                    return error("Client disconnected", 408)
                data = await asyncio.get_running_loop().run_in_executor(self.worker, self.draw, args, photos)
            return web.json_response({"created": int(time.time()), "data": [{"b64_json": data}]})
        except InvalidInput as problem:
            return error(str(problem), 400)
        except Exception:
            logging.exception("Comic image generation failed")
            return error("Image generation failed", 500, "generation_failed")
        finally:
            self.admitted -= 1

    async def cleanup(self, _):
        self.worker.shutdown(wait=True, cancel_futures=True)


async def models(_):
    return web.json_response({"object": "list", "data": [{"id": MODEL, "object": "model", "owned_by": "local"}]})


def app():
    illustrator = Illustrator()
    application = web.Application(client_max_size=MAX_BODY)
    async def health(_):
        return web.json_response({"status": "ok", "model": MODEL, "gpu": illustrator.gpu})

    application.router.add_get("/health", health)
    application.router.add_get("/v1/models", models)
    application.router.add_post("/v1/images/edits", illustrator.generate)
    application.router.add_post("/v1/images/generations", illustrator.generate)
    application.on_cleanup.append(illustrator.cleanup)
    return application


if __name__ == "__main__":
    web.run_app(app(), host="0.0.0.0", port=8000)
