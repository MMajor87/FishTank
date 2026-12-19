FROM ghcr.io/m1k1o/neko/firefox:3
COPY connection.js /var/www/connection.js
RUN grep -q '<head>' /var/www/index.html && sed -i 's|<head>|<head><script src="./connection.js"></script>|' /var/www/index.html
RUN apt-get update && apt-get install -y --no-install-recommends gstreamer1.0-tools && rm -rf /var/lib/apt/lists/*
COPY encoder.py /usr/local/bin/encoder.py
RUN sed -i 's|^command=/usr/bin/neko serve|command=/usr/bin/python3 /usr/local/bin/encoder.py serve|' /etc/neko/supervisord.conf && grep -q '^command=/usr/bin/python3 /usr/local/bin/encoder.py serve' /etc/neko/supervisord.conf
COPY auto.py /tmp/auto.py
RUN python3 /tmp/auto.py
