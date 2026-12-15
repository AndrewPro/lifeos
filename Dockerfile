FROM python:3.13-slim
ARG LIFEOS_VERSION=dev
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 LIFEOS_DB=/data/lifeos.db LIFEOS_VERSION=${LIFEOS_VERSION}
WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd -u 1000 -M -s /usr/sbin/nologin lifeos && mkdir /data && chown 1000:1000 /data
COPY app ./app
COPY static ./static
COPY config ./config
USER 1000:1000
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=3s CMD python -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:8000/healthz',timeout=2)"
# Forwarded headers are not trusted from other hosts (uvicorn's default FORWARDED_ALLOW_IPS=127.0.0.1).
# Sign-in redirects use LIFEOS_PUBLIC_URL, so the app doesn't need the client's scheme or address.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
