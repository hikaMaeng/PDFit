FROM pytorch/pytorch:2.11.0-cuda12.8-cudnn9-runtime

WORKDIR /opt/comic-illustrator
COPY requirements.txt .
RUN python -m venv --system-site-packages --without-pip /opt/comic-env
ENV PATH="/opt/comic-env/bin:${PATH}"
RUN python -m pip install --no-cache-dir -r requirements.txt

ENV HF_HUB_OFFLINE=1 \
    HF_HOME=/tmp/huggingface \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1
COPY server.py gpu.py ./
USER 65534:65534
EXPOSE 8000
HEALTHCHECK --interval=20s --timeout=5s --start-period=180s \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=3).read()"
CMD ["python", "server.py"]
