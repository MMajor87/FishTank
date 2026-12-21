FROM golang:1.25-trixie AS neko-source
RUN apt-get update && apt-get install -y --no-install-recommends libx11-dev libxrandr-dev libxtst-dev libgtk-3-dev libxcvt-dev libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev
WORKDIR /src
RUN git init && git remote add origin https://github.com/m1k1o/neko.git && git fetch --depth 1 origin 92420ca8e4709c1ac49961c4bf5d3cc786d44f0d && git checkout --detach FETCH_HEAD
WORKDIR /src/server
RUN go mod download

COPY shutter.patch /tmp/shutter.patch
RUN cd /src && sed -i 's/\r$//' /tmp/shutter.patch && git apply /tmp/shutter.patch
COPY shutter.go pkg/shutter/shutter.go
COPY shutter-handler.go internal/api/room/shutter.go
RUN --mount=type=cache,target=/root/.cache/go-build ./build

FROM debian:trixie-slim AS build-encoder
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev pkg-config libgstreamer-plugins-base1.0-dev
COPY ftenc.c /src/ftenc.c
RUN gcc -shared -fPIC -O2 -Wall -Werror -o /libgstftenc.so /src/ftenc.c $(pkg-config --cflags --libs gstreamer-app-1.0 gstreamer-video-1.0)

FROM ghcr.io/m1k1o/neko/firefox:3
COPY --from=neko-source /src/server/bin/neko /usr/bin/neko
COPY --from=neko-source /src/server/bin/plugins/ /etc/neko/plugins/
COPY connection.js compact.css shutter.js /var/www/
RUN grep -q '<head>' /var/www/index.html && sed -i 's|<head>|<head><link rel="stylesheet" href="./compact.css"><script src="./shutter.js"></script><script src="./connection.js"></script>|' /var/www/index.html
RUN apt-get update && apt-get install -y --no-install-recommends gstreamer1.0-tools && rm -rf /var/lib/apt/lists/*
COPY encoder.py /usr/local/bin/encoder.py
RUN sed -i 's|^command=/usr/bin/neko serve|command=/usr/bin/python3 /usr/local/bin/encoder.py serve|' /etc/neko/supervisord.conf && grep -q '^command=/usr/bin/python3 /usr/local/bin/encoder.py serve' /etc/neko/supervisord.conf
COPY auto.py /tmp/auto.py
RUN python3 /tmp/auto.py
COPY --from=build-encoder /libgstftenc.so /usr/local/lib/gstreamer-1.0/libgstftenc.so
ENV GST_PLUGIN_PATH=/usr/local/lib/gstreamer-1.0
RUN gst-inspect-1.0 ftenc >/dev/null
