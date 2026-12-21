// Isolate the encoder in a private pipeline: a driver error must not shut down
// Neko's outer capture pipeline, its WebRTC peers, or the recording audio mux.
#include <gst/app/gstappsrc.h>
#include <gst/app/gstappsink.h>
#include <gst/video/gstvideoencoder.h>
#include <gst/video/video-event.h>

#define PACKAGE "fishtank"
#define MAX_PENDING 6
#define FRAME_TIMEOUT (750 * GST_MSECOND)

typedef struct {
  GstVideoEncoder base;
  GstElement *worker;
  GstAppSrc *input;
  GstAppSink *output;
  GstCaps *raw;
  guint bitrate, gop, pending;
  gboolean recording, cpu;
} FtEnc;

typedef GstVideoEncoderClass FtEncClass;
G_DEFINE_TYPE(FtEnc, ft_enc, GST_TYPE_VIDEO_ENCODER)

enum { PROP_UNUSED, PROP_BITRATE, PROP_GOP, PROP_RECORDING };
static gint gpu_failed;

static void set_property(GObject *object, guint id, const GValue *value, GParamSpec *spec) {
  FtEnc *self = (FtEnc *)object;
  switch (id) {
    case PROP_BITRATE: self->bitrate = g_value_get_uint(value); break;
    case PROP_GOP: self->gop = g_value_get_uint(value); break;
    case PROP_RECORDING: self->recording = g_value_get_boolean(value); break;
    default: G_OBJECT_WARN_INVALID_PROPERTY_ID(object, id, spec);
  }
}

static void shutdown_worker(GstElement *worker, gpointer unused) {
  gst_element_set_state(worker, GST_STATE_NULL);
}

static void clear_worker(FtEnc *self, gboolean failed) {
  if (!self->worker) return;
  // Driver teardown can block. Keep it off the capture thread on failure.
  if (failed) gst_element_call_async(self->worker, shutdown_worker, NULL, NULL);
  else shutdown_worker(self->worker, NULL);
  gst_clear_object(&self->input);
  gst_clear_object(&self->output);
  gst_clear_object(&self->worker);
}

static gboolean open_worker(FtEnc *self, gboolean cpu) {
  self->cpu = cpu;
  const gchar *encoder = cpu ?
    "x264enc threads=2 speed-preset=veryfast tune=zerolatency bframes=0 key-int-max" :
    "nvh264enc rc-mode=cbr preset=p3 tune=low-latency zerolatency=true bframes=0 gop-size";
  gchar *desc = g_strdup_printf(
    "appsrc name=in format=time is-live=true ! %s=%u bitrate=%u ! "
    "video/x-h264,profile=%s,stream-format=byte-stream,alignment=au ! "
    "appsink name=out sync=false async=false enable-last-sample=false",
    encoder, self->gop, self->bitrate, self->recording ? "high" : "constrained-baseline");
  GError *error = NULL;
  self->worker = gst_parse_launch(desc, &error);
  g_free(desc);
  if (error) {
    g_error_free(error);
    clear_worker(self, FALSE);
    return FALSE;
  }
  self->input = GST_APP_SRC(gst_bin_get_by_name(GST_BIN(self->worker), "in"));
  self->output = GST_APP_SINK(gst_bin_get_by_name(GST_BIN(self->worker), "out"));
  gst_app_src_set_caps(self->input, self->raw);
  return gst_element_set_state(self->worker, GST_STATE_PLAYING) != GST_STATE_CHANGE_FAILURE;
}

static gboolean submit(FtEnc *self, GstVideoCodecFrame *frame) {
  if (GST_VIDEO_CODEC_FRAME_IS_FORCE_KEYFRAME(frame))
    gst_element_send_event(GST_ELEMENT(self->input),
      gst_video_event_new_downstream_force_key_unit(GST_CLOCK_TIME_NONE,
        GST_CLOCK_TIME_NONE, GST_CLOCK_TIME_NONE, TRUE, 0));
  return gst_app_src_push_buffer(self->input, gst_buffer_ref(frame->input_buffer)) == GST_FLOW_OK;
}

static gboolean fallback(FtEnc *self) {
  if (self->cpu) return FALSE;
  g_atomic_int_set(&gpu_failed, 1);
  g_printerr("FishTank NVENC failed, switching %s to CPU\n", self->recording ? "recording" : "live video");
  clear_worker(self, TRUE);
  if (!open_worker(self, TRUE)) return FALSE;
  // GstVideoEncoder retains the raw frames until finish_frame. The replacement
  // starts with an IDR and fresh parameter sets at the first missing timestamp.
  GList *frames = gst_video_encoder_get_frames(&self->base);
  gboolean ok = TRUE;
  for (GList *it = frames; it && ok; it = it->next) ok = submit(self, it->data);
  g_list_free_full(frames, (GDestroyNotify)gst_video_codec_frame_unref);
  return ok;
}

static gboolean worker_error(FtEnc *self) {
  GstBus *bus = gst_element_get_bus(self->worker);
  GstMessage *msg = gst_bus_pop_filtered(bus, GST_MESSAGE_ERROR);
  gst_object_unref(bus);
  if (!msg) return FALSE;
  gst_message_unref(msg);
  return TRUE;
}

static GstFlowReturn collect(FtEnc *self, gboolean drain) {
  while (self->pending) {
    gboolean wait = drain || self->pending >= MAX_PENDING;
    GstSample *sample = gst_app_sink_try_pull_sample(self->output, wait ? FRAME_TIMEOUT : 0);
    if (!sample) {
      if (!wait && !worker_error(self)) break;
      if (!fallback(self)) return GST_FLOW_ERROR;
      if (drain) gst_app_src_end_of_stream(self->input);
      continue;
    }
    // Both codecs have B-frames disabled, so output order equals input order.
    GstVideoCodecFrame *frame = gst_video_encoder_get_oldest_frame(&self->base);
    if (!frame) {
      gst_sample_unref(sample);
      return GST_FLOW_ERROR;
    }
    frame->output_buffer = gst_buffer_copy(gst_sample_get_buffer(sample));
    gst_sample_unref(sample);
    if (!GST_BUFFER_FLAG_IS_SET(frame->output_buffer, GST_BUFFER_FLAG_DELTA_UNIT))
      GST_VIDEO_CODEC_FRAME_SET_SYNC_POINT(frame);
    frame->dts = frame->pts;
    self->pending--;
    GstFlowReturn flow = gst_video_encoder_finish_frame(&self->base, frame);
    if (flow != GST_FLOW_OK) return flow;
  }
  return GST_FLOW_OK;
}

static GstFlowReturn handle_frame(GstVideoEncoder *base, GstVideoCodecFrame *frame) {
  FtEnc *self = (FtEnc *)base;
  self->pending++;
  gboolean ok = submit(self, frame);
  gst_video_codec_frame_unref(frame);
  if (!ok && !fallback(self)) return GST_FLOW_ERROR;
  return collect(self, FALSE);
}

static GstFlowReturn finish(GstVideoEncoder *base) {
  FtEnc *self = (FtEnc *)base;
  if (!self->input) return GST_FLOW_OK;
  gst_app_src_end_of_stream(self->input);
  return collect(self, TRUE);
}

static gboolean stop(GstVideoEncoder *base) {
  FtEnc *self = (FtEnc *)base;
  clear_worker(self, FALSE);
  gst_clear_caps(&self->raw);
  self->pending = 0;
  return TRUE;
}

static gboolean start_worker(FtEnc *self) {
  if (open_worker(self, g_atomic_int_get(&gpu_failed))) return TRUE;
  return fallback(self);
}

static gboolean flush(GstVideoEncoder *base) {
  FtEnc *self = (FtEnc *)base;
  clear_worker(self, FALSE);
  self->pending = 0;
  return !self->raw || start_worker(self);
}

static gboolean set_format(GstVideoEncoder *base, GstVideoCodecState *state) {
  FtEnc *self = (FtEnc *)base;
  if (finish(base) != GST_FLOW_OK) return FALSE;
  stop(base);
  self->raw = gst_caps_ref(state->caps);
  GstCaps *caps = gst_caps_from_string("video/x-h264,stream-format=byte-stream,alignment=au");
  gst_caps_set_simple(caps, "profile", G_TYPE_STRING,
    self->recording ? "high" : "constrained-baseline", NULL);
  GstVideoCodecState *out = gst_video_encoder_set_output_state(base, caps, state);
  gst_video_codec_state_unref(out);
  return start_worker(self);
}

static void ft_enc_init(FtEnc *self) {
  self->gop = 60;
  self->bitrate = 4000;
}

static void ft_enc_class_init(FtEncClass *klass) {
  GObjectClass *obj = G_OBJECT_CLASS(klass);
  GstElementClass *element = GST_ELEMENT_CLASS(klass);
  obj->set_property = set_property;
  g_object_class_install_property(obj, PROP_BITRATE, g_param_spec_uint(
    "bitrate", "Bitrate", "Target kbit/s", 1, 100000, 4000, G_PARAM_WRITABLE));
  g_object_class_install_property(obj, PROP_GOP, g_param_spec_uint(
    "gop", "GOP", "Keyframe interval", 1, 600, 60, G_PARAM_WRITABLE));
  g_object_class_install_property(obj, PROP_RECORDING, g_param_spec_boolean(
    "recording", "Recording", "Use High profile", FALSE, G_PARAM_WRITABLE));
  gst_element_class_set_static_metadata(element, "FishTank H264", "Codec/Encoder/Video",
    "NVENC with CPU fallback", "FishTank");
  GstCaps *sink = gst_caps_from_string("video/x-raw,format=NV12");
  GstCaps *src = gst_caps_from_string("video/x-h264,stream-format=byte-stream,alignment=au");
  gst_element_class_add_pad_template(element, gst_pad_template_new("sink", GST_PAD_SINK, GST_PAD_ALWAYS, sink));
  gst_element_class_add_pad_template(element, gst_pad_template_new("src", GST_PAD_SRC, GST_PAD_ALWAYS, src));
  gst_caps_unref(sink);
  gst_caps_unref(src);
  klass->set_format = set_format;
  klass->handle_frame = handle_frame;
  klass->finish = finish;
  klass->stop = stop;
  klass->flush = flush;
}

static gboolean register_encoder(GstPlugin *plugin) {
  return gst_element_register(plugin, "ftenc", GST_RANK_NONE, ft_enc_get_type());
}

GST_PLUGIN_DEFINE(GST_VERSION_MAJOR, GST_VERSION_MINOR, ftenc, "FishTank H264",
                  register_encoder, "1.0", "Proprietary", PACKAGE, "https://github.com/MMajor87/FishTank")
