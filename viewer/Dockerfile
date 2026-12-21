FROM debian:trixie-slim AS build-encoder
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev pkg-config libgstreamer-plugins-base1.0-dev
COPY ftenc.c /src/ftenc.c
RUN gcc -shared -fPIC -O2 -Wall -Werror -o /libgstftenc.so /src/ftenc.c $(pkg-config --cflags --libs gstreamer-app-1.0 gstreamer-video-1.0)

FROM ghcr.io/m1k1o/neko/firefox:3
COPY connection.js compact.css /var/www/
RUN grep -q '<head>' /var/www/index.html && sed -i 's|<head>|<head><link rel="stylesheet" href="./compact.css"><script src="./connection.js"></script>|' /var/www/index.html
RUN apt-get update && apt-get install -y --no-install-recommends gstreamer1.0-tools && rm -rf /var/lib/apt/lists/*
COPY encoder.py /usr/local/bin/encoder.py
RUN sed -i 's|^command=/usr/bin/neko serve|command=/usr/bin/python3 /usr/local/bin/encoder.py serve|' /etc/neko/supervisord.conf && grep -q '^command=/usr/bin/python3 /usr/local/bin/encoder.py serve' /etc/neko/supervisord.conf
COPY auto.py /tmp/auto.py
RUN python3 /tmp/auto.py
COPY --from=build-encoder /libgstftenc.so /usr/local/lib/gstreamer-1.0/libgstftenc.so
ENV GST_PLUGIN_PATH=/usr/local/lib/gstreamer-1.0
RUN gst-inspect-1.0 ftenc >/dev/null
