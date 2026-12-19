# Neko defaults to manual selection. Request auto on every connection and reconnect.
# Refuse an incompatible client update instead of silently disabling adaptation.
from pathlib import Path

request = 'send("signal/request",{video:{},audio:{}})'
matches = []
for path in Path("/var/www").rglob("*.js"):
    source = path.read_text()
    if request in source:
        matches.append(path)
        path.write_text(source.replace(request, request.replace("video:{}", "video:{auto:true}")))
if len(matches) != 1:
    raise RuntimeError("Review updated Neko client signal/request format")
