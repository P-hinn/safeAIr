FROM python:3.12-slim

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
 && pip install --no-cache-dir https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl \
 && pip install --no-cache-dir https://github.com/explosion/spacy-models/releases/download/de_core_news_sm-3.8.0/de_core_news_sm-3.8.0-py3-none-any.whl

COPY app ./app

# Die großen temporären spaCy-Puffer zwischen Anfragen an das System
# zurückgeben und die Anzahl getrennter glibc-Speicherbereiche begrenzen.
ENV MALLOC_TRIM_THRESHOLD_=131072 MALLOC_ARENA_MAX=2

EXPOSE 8001
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8001"]
