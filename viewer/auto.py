# Bind the quality control to the viewer's own Neko transport. Fail the build
# if an upstream client changes its connection or subscription lifecycle.
from pathlib import Path

request = 'send("signal/request",{video:{},audio:{}})'
connect = 'this.setStatus("connecting"),this.requestPeer()'
matches = []
for path in Path("/var/www").rglob("*.js"):
    source = path.read_text()
    if request not in source:
        continue
    if source.count(request) != 1 or source.count(connect) != 1:
        raise RuntimeError("Review updated Neko transport")
    matches.append(path)
    source = source.replace(connect, 'this.unsubs.push(window.ftQuality?.bind(this.session)??(()=>{})),' + connect)
    source = source.replace(request, 'send("signal/request",{video:window.ftQuality?.request()??{auto:true},audio:{}})')
    path.write_text(source)
if len(matches) != 1:
    raise RuntimeError("Review updated Neko client signal/request format")
