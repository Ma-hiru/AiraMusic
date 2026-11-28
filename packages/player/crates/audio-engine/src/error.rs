use std::{io, path::PathBuf};
use symphonia::core::errors::Error as SymphoniaError;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum SourceError {
    #[error("could not open audio file {path:?}")]
    OpenFile {
        path: PathBuf,
        #[source]
        source: io::Error,
    },

    #[error("audio source is not a regular file: {0:?}")]
    NotAFile(PathBuf),

    #[error("audio HTTP request failed")]
    HttpRequest(#[source] reqwest::Error),

    #[error("audio HTTP request returned {0}")]
    HttpStatus(reqwest::StatusCode),

    #[error("could not read the audio HTTP response body")]
    HttpBody(#[source] reqwest::Error),

    #[error("invalid HTTP partial response or Content-Range")]
    InvalidContentRange,

    #[error("HTTP byte range starts at {actual}, expected {expected}")]
    UnexpectedHttpRangeStart { expected: u64, actual: u64 },

    #[error("HTTP byte range body length does not match Content-Range")]
    HttpRangeLength,

    #[error("HTTP server did not honor the byte range starting at {0}")]
    HttpRangeUnsupported(u64),

    #[error("HTTP audio source changed between range requests")]
    HttpRangeChanged,

    #[error("audio source was cancelled")]
    Cancelled,
}

#[derive(Debug, Error)]
pub enum DecodeError {
    #[error("could not identify the audio container")]
    Probe(#[source] SymphoniaError),

    #[error("no audio track was found")]
    NoAudioTrack,

    #[error("audio track {0} is missing audio codec parameters")]
    MissingAudioCodecParameters(u32),

    #[error("could not initialize the audio codec")]
    OpenCodec(#[source] SymphoniaError),

    #[error("could not read the next audio packet")]
    ReadPacket(#[source] SymphoniaError),

    #[error("could not decode an audio packet")]
    DecodePacket(#[source] SymphoniaError),

    #[error("the decoder returned an invalid PCM sample rate or channel layout")]
    InvalidPcmSpec,

    #[error("the audio source or track does not support seeking")]
    SeekUnsupported,

    #[error("the requested seek position is out of range for the audio track")]
    SeekOutOfRange,

    #[error("could not seek the audio track")]
    Seek(#[source] SymphoniaError),
}

#[derive(Debug, Error)]
pub enum PlaybackError {
    #[error(
        "invalid PCM block: expected {frames} frames of {channels} channels at {sample_rate} Hz, got {samples} samples"
    )]
    InvalidPcmBlock {
        frames: usize,
        channels: usize,
        sample_rate: u32,
        samples: usize,
    },

    #[error("PCM specification changed during playback from {expected:?} to {actual:?}")]
    PcmSpecChanged {
        expected: crate::pcm::PcmSpec,
        actual: crate::pcm::PcmSpec,
    },

    #[error("no default audio output device is available")]
    NoOutputDevice,

    #[error("could not enumerate audio output devices")]
    ListOutputDevices(#[source] cpal::Error),

    #[error("invalid audio output device identifier {id}")]
    InvalidOutputDeviceId {
        id: String,
        #[source]
        source: cpal::Error,
    },

    #[error("audio output device {0} is not available")]
    OutputDeviceUnavailable(String),

    #[error("could not query the audio output device configuration")]
    QueryOutputConfig(#[source] cpal::Error),

    #[error(
        "the output device has no usable PCM configuration (source: {sample_rate} Hz, {channels} channels)"
    )]
    UnsupportedOutputConfig { sample_rate: u32, channels: usize },

    #[error("unsupported audio output sample format {0}")]
    UnsupportedSampleFormat(cpal::SampleFormat),

    #[error("the PCM playback buffer size exceeds the platform limit")]
    BufferSizeOverflow,

    #[error("unsupported PCM channel layout {0:?}")]
    UnsupportedChannelLayout(crate::pcm::PcmChannelLayout),

    #[error("could not create the PCM resampler")]
    BuildResampler(#[source] rubato::ResamplerConstructionError),

    #[error("invalid buffer dimensions for PCM resampling")]
    ResampleBuffer(#[source] audioadapter_buffers::SizeError),

    #[error("could not resample the PCM block")]
    Resample(#[source] rubato::ResampleError),

    #[error("audio volume must be finite, got {0}")]
    InvalidVolume(f32),

    #[error("could not build the audio output stream")]
    BuildOutputStream(#[source] cpal::Error),

    #[error("could not start the audio output stream")]
    StartOutputStream(#[source] cpal::Error),

    #[error("could not pause the audio output stream")]
    PauseOutputStream(#[source] cpal::Error),

    #[error("the audio output stream failed")]
    OutputStream(#[source] cpal::Error),

    #[error("timed out waiting for audio output to make progress")]
    OutputStalled,

    #[error("playback is paused")]
    Paused,

    #[error("playback has finished")]
    Finished,
}

#[derive(Debug, Error)]
pub enum ControllerError {
    #[error("the audio controller requires a Tokio runtime")]
    Runtime(#[source] tokio::runtime::TryCurrentError),

    #[error("could not initialize the audio HTTP client")]
    HttpClient(#[source] reqwest::Error),

    #[error("could not start the audio controller thread")]
    StartThread(#[source] io::Error),

    #[error("the audio controller is closed")]
    Closed,

    #[error("no audio source is loaded")]
    NoSession,

    #[error("the audio decoder is still opening the source")]
    Loading,

    #[error("the audio decoder task failed")]
    DecoderTask(#[source] tokio::task::JoinError),
}
