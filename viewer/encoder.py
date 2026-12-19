"""Probe both NVENC sessions as the Neko user before replacing CPU defaults."""
import os
import subprocess
import sys

env = os.environ


def enable():
    fps = int(env["NEKO_MAX_FPS"])
    width, height = map(int, env["NEKO_DESKTOP_SCREEN"].split("@")[0].split("x"))
    common = f"nvh264enc preset=p3 tune=low-latency zerolatency=true gop-size={fps*2}"
    live = f"{common} bitrate=4000 ! video/x-h264,profile=constrained-baseline,stream-format=byte-stream,alignment=au"
    record = env.get("FT_NVENC_BROADCAST")
    chains = [live]
    if record:
        # Test the actual recording encoder settings without opening the RTMP sink.
        video = record.split("ximagesrc ", 1)[1]
        chains.append(video.split(" ! queue ! ", 1)[1].split(" ! mux.", 1)[0])
    probe = ["gst-launch-1.0", "-q"]
    for chain in chains:
        probe.extend(["videotestsrc", "num-buffers=8", "!",
                      f"video/x-raw,format=NV12,width={width},height={height},framerate={fps}/1",
                      "!", *chain.split(), "!", "fakesink"])
    subprocess.run(probe, check=True, timeout=8)
    env["NEKO_CAPTURE_VIDEO_CODEC"] = "h264"
    env["NEKO_CAPTURE_VIDEO_PIPELINE"] = (
        "ximagesrc display-name={display} show-pointer=true use-damage=false ! "
        f"video/x-raw,framerate={fps}/1 ! videoconvert ! video/x-raw,format=NV12 ! "
        f"queue ! {live} ! appsink name=appsink")
    if record:
        env["NEKO_CAPTURE_BROADCAST_PIPELINE"] = record


if env.get("FT_NVENC") == "1":
    try:
        enable()
        print("FishTank encoder selected NVENC", flush=True)
    except (ValueError, KeyError, IndexError, OSError, subprocess.SubprocessError):
        print("FishTank NVENC probe failed, using CPU", flush=True)

os.execv("/usr/bin/neko", ["neko", *sys.argv[1:]])
