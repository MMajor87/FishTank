"""Configure Neko live video independently of its recording pipeline."""
import json
import os
import re
import subprocess
import sys

env = os.environ


def configure(gpu, adaptive):
    fps = int(env["NEKO_MAX_FPS"])
    width, height = map(int, env["NEKO_DESKTOP_SCREEN"].split("@")[0].split("x"))
    profiles = [("high", 4000, height, fps)]
    if adaptive:
        profiles.extend([("medium", 1800, min(height, 540), min(fps, 30)),
                         ("low", 650, min(height, 360), min(fps, 15))])
    pipelines = {}
    probe = ["gst-launch-1.0", "-q"]
    for name, bitrate, h, rate in profiles:
        w = 2 * round(width * h / height / 2)
        encoder = (f"nvh264enc rc-mode=cbr preset=p3 tune=low-latency zerolatency=true gop-size={rate*2}"
                   if gpu else f"x264enc threads=2 speed-preset=veryfast tune=zerolatency key-int-max={rate*2}")
        scale = "videoscale ! " if h != height else ""
        fmt = "NV12" if gpu else "I420"
        chain = (f"{scale}videoconvert ! video/x-raw,format={fmt},width={w},height={h} ! "
                 f"queue ! {encoder} bitrate={bitrate} ! h264parse config-interval=-1 ! "
                 "video/x-h264,profile=constrained-baseline,stream-format=byte-stream,alignment=au")
        # Probe the native encoder directly. Only the running pipeline may
        # switch to software internally, so a failed probe cannot look healthy.
        runtime = chain.replace(encoder, f"ftenc gop={rate*2}") if gpu else chain
        pipelines[name] = ("ximagesrc display-name={display} show-pointer=true use-damage=false ! "
                           f"video/x-raw,framerate={rate}/1 ! {runtime} ! appsink name=appsink")
        probe.extend(["videotestsrc", "num-buffers=8", "!",
                      f"video/x-raw,format=BGRx,width={width},height={height},framerate={rate}/1",
                      "!", *chain.split(), "!", "fakesink"])
    record = env.get("FT_NVENC_BROADCAST") if gpu else None
    if record:
        video = record.split("ximagesrc ", 1)[1]
        chain = video.split(" ! queue ! ", 1)[1].split(" ! mux.", 1)[0]
        probe.extend(["videotestsrc", "num-buffers=8", "!",
                      f"video/x-raw,format=NV12,width={width},height={height},framerate={fps}/1",
                      "!", *chain.split(), "!", "fakesink"])
        match = re.search(r"bitrate=(\d+)", chain)
        if not match:
            raise ValueError("Missing recording bitrate")
        bitrate = int(match[1])
        replacement = (f"ftenc recording=true bitrate={bitrate} gop={fps*2} ! "
                       "h264parse config-interval=-1 ! video/x-h264,profile=high,stream-format=avc,alignment=au")
        # Hold audio while the replacement encoder primes. Otherwise flvmux
        # can clamp late video frames to a single timestamp after a timeout.
        record = record.replace(chain, replacement).replace(
            "flvmux name=mux", "flvmux name=mux latency=1200000000").replace(
            "queue ! voaacenc", "queue max-size-time=2000000000 ! voaacenc")
    # Exercise all possible simultaneous sessions before publishing any settings.
    subprocess.run(probe, check=True, timeout=8)
    env["NEKO_CAPTURE_VIDEO_CODEC"] = "h264"
    if adaptive:
        env["NEKO_CAPTURE_VIDEO_PIPELINES"] = json.dumps(pipelines)
        sys.argv.append("--capture.video.ids=" + ",".join(pipelines))
        env["NEKO_WEBRTC_ESTIMATOR_ENABLED"] = "true"
        env["NEKO_WEBRTC_ESTIMATOR_INITIAL_BITRATE"] = "4000000"
        # React to sustained congestion sooner than the default 24-second stall window.
        env["NEKO_WEBRTC_ESTIMATOR_STALLED_DURATION"] = "8s"
        env["NEKO_WEBRTC_ESTIMATOR_UNSTABLE_DURATION"] = "3s"
        env["NEKO_WEBRTC_ESTIMATOR_DOWNGRADE_BACKOFF"] = "5s"
    else:
        env["NEKO_CAPTURE_VIDEO_PIPELINE"] = pipelines["high"]
    if record:
        env["NEKO_CAPTURE_BROADCAST_PIPELINE"] = record


gpu = env.get("FT_NVENC") == "1"
adaptive = env.get("FT_ADAPTIVE") == "1"
for hardware in ([True, False] if gpu else [False]):
    if not hardware and not adaptive:
        break
    try:
        configure(hardware, adaptive)
        print("FishTank encoder selected", "NVENC" if hardware else "CPU",
              "adaptive" if adaptive else "fixed", flush=True)
        break
    except (ValueError, KeyError, IndexError, OSError, subprocess.SubprocessError):
        print("FishTank NVENC probe failed, using CPU" if hardware else
              "FishTank adaptive probe failed, using Neko defaults", flush=True)

os.execv("/usr/bin/neko", ["neko", *sys.argv[1:]])
