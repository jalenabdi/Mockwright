import { useCallback, useEffect, useRef, useState } from "react";

import { getToken, WS_URL, type AnswerTimeline } from "../lib/api";

export type VoiceStatus = "idle" | "connecting" | "listening" | "finishing";

export type VoiceErrorCode = "mic_blocked" | "no_mic" | "voice_unavailable" | "voice_failed" | "session_expired";

const METER_BARS = 28;
const FINISH_TIMEOUT_MS = 6000;

interface ServerEvent {
  type: string;
  text?: string;
  raw?: string;
  duration?: number;
  words?: AnswerTimeline["words"];
  is_final?: boolean;
  code?: string;
  message?: string;
}

function joinTranscript(current: string, addition: string): string {
  const next = addition.trim();
  if (!next) return current;
  return current ? `${current.trimEnd()} ${next}` : next;
}

/**
 * Streams the microphone to the backend voice socket and collects a transcript.
 *
 * Protocol: see backend/app/routers/voice.py. Audio goes up as PCM16 mono 16 kHz
 * frames; transcript events come back. The transcript is only saved when the
 * user presses "Save Answer", through the same endpoint as typed answers.
 */
export function useVoiceAnswer(interviewId: number, options: { onSpeechStart?: () => void } = {}) {
  const onSpeechStartRef = useRef(options.onSpeechStart);
  onSpeechStartRef.current = options.onSpeechStart;

  const [status, setStatus] = useState<VoiceStatus>("idle");
  const [transcript, setTranscript] = useState("");
  const [rawTranscript, setRawTranscript] = useState("");
  const [speakingSeconds, setSpeakingSeconds] = useState(0);
  const [words, setWords] = useState<AnswerTimeline["words"]>([]);
  const [firstAudioFrameSentAt, setFirstAudioFrameSentAt] = useState<number | null>(null);
  const [interim, setInterimState] = useState("");
  const interimRef = useRef("");
  const rawInterimRef = useRef("");
  const setInterim = useCallback((value: string, raw = "") => {
    interimRef.current = value;
    rawInterimRef.current = raw;
    setInterimState(value);
  }, []);
  const [levels, setLevels] = useState<number[]>(() => Array(METER_BARS).fill(0));
  const [error, setError] = useState<{ code: VoiceErrorCode; message: string } | null>(null);

  const statusRef = useRef<VoiceStatus>("idle");
  const sessionRef = useRef(0);
  const socketRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const finishTimerRef = useRef<number | null>(null);

  const updateStatus = useCallback((next: VoiceStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const stopAudio = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    const context = audioContextRef.current;
    audioContextRef.current = null;
    if (context && context.state !== "closed") void context.close().catch(() => undefined);
    setLevels(Array(METER_BARS).fill(0));
  }, []);

  const teardown = useCallback(() => {
    sessionRef.current += 1;
    stopAudio();
    if (finishTimerRef.current !== null) {
      window.clearTimeout(finishTimerRef.current);
      finishTimerRef.current = null;
    }
    const socket = socketRef.current;
    socketRef.current = null;
    if (socket && socket.readyState <= WebSocket.OPEN) socket.close(1000);
    setInterim("");
    updateStatus("idle");
  }, [setInterim, stopAudio, updateStatus]);

  const fail = useCallback(
    (code: VoiceErrorCode, message: string) => {
      setError({ code, message });
      teardown();
    },
    [teardown],
  );

  const startAudio = useCallback(
    async (socket: WebSocket, stream: MediaStream) => {
      const context = new AudioContext();
      audioContextRef.current = context;
      await context.audioWorklet.addModule("/pcm-worklet.js");
      const source = context.createMediaStreamSource(stream);
      const capture = new AudioWorkletNode(context, "pcm-capture");
      // A silent sink keeps the graph running in every browser.
      const sink = context.createGain();
      sink.gain.value = 0;
      source.connect(capture);
      capture.connect(sink);
      sink.connect(context.destination);

      let sentAudio = false;
      capture.port.onmessage = (event: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => {
        if (socket.readyState === WebSocket.OPEN && statusRef.current === "listening") {
          socket.send(event.data.pcm);
          if (!sentAudio) {
            sentAudio = true;
            setFirstAudioFrameSentAt(performance.now());
          }
        }
        const level = Math.min(1, event.data.rms * 6);
        setLevels((previous) => [...previous.slice(1), level]);
      };
      if (context.state === "suspended") await context.resume();
    },
    [],
  );

  const start = useCallback(async () => {
    if (statusRef.current !== "idle") return;
    const session = ++sessionRef.current;
    setWords([]);
    setFirstAudioFrameSentAt(null);
    setError(null);
    setInterim("");
    updateStatus("connecting");

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (caught) {
      if (sessionRef.current !== session) return;
      const name = caught instanceof DOMException ? caught.name : "";
      if (name === "NotFoundError" || name === "OverconstrainedError") {
        fail("no_mic", "No microphone was found. Plug one in, or switch to Text.");
      } else {
        fail("mic_blocked", "Microphone access is blocked. Allow it in your browser’s site settings, or switch to Text.");
      }
      return;
    }
    if (sessionRef.current !== session) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    streamRef.current = stream;

    const socket = new WebSocket(`${WS_URL}/interviews/${interviewId}/voice`);
    socket.binaryType = "arraybuffer";
    socketRef.current = socket;

    socket.onopen = () => socket.send(JSON.stringify({ token: getToken() }));

    socket.onmessage = (message) => {
      if (socketRef.current !== socket || typeof message.data !== "string") return;
      let event: ServerEvent;
      try {
        event = JSON.parse(message.data) as ServerEvent;
      } catch {
        return;
      }
      switch (event.type) {
        case "ready":
          updateStatus("listening");
          startAudio(socket, stream).catch(() => {
            if (socketRef.current === socket) {
              fail("voice_failed", "Couldn’t start recording in this browser. Try Chrome or Edge, or switch to Text.");
            }
          });
          break;
        case "speech_started":
          onSpeechStartRef.current?.(); // barge-in: the interviewer stops talking
          break;
        case "transcript":
          onSpeechStartRef.current?.();
          if (event.is_final) {
            const duration = event.duration ?? 0;
            const finalWords = event.words;
            setTranscript((current) => joinTranscript(current, event.text ?? ""));
            setRawTranscript((current) => joinTranscript(current, event.raw ?? ""));
            if (finalWords?.length) setWords((current) => [...current, ...finalWords]);
            if (Number.isFinite(duration) && duration > 0) {
              setSpeakingSeconds((current) => current + duration);
            }
            setInterim("");
          } else {
            setInterim(event.text ?? "", event.raw ?? "");
          }
          break;
        case "closed":
          teardown();
          break;
        case "error":
          fail(
            event.code === "voice_unavailable" ? "voice_unavailable" : "voice_failed",
            event.message ?? "The voice connection dropped. Try again or switch to Text.",
          );
          break;
      }
    };

    socket.onclose = (closeEvent) => {
      if (socketRef.current !== socket) return; // already torn down on purpose
      if (closeEvent.code === 4401) {
        fail("session_expired", "Your session expired. Log in again to keep recording.");
      } else if (statusRef.current === "finishing") {
        teardown();
      } else {
        fail("voice_failed", "The voice connection dropped. Try again or switch to Text.");
      }
    };
  }, [fail, interviewId, setInterim, startAudio, teardown, updateStatus]);

  const stop = useCallback(() => {
    if (statusRef.current === "connecting") {
      teardown();
      return;
    }
    if (statusRef.current !== "listening") return;
    updateStatus("finishing");
    stopAudio();
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "stop" }));
    // Fold any interim words in if Deepgram never finalizes them.
    finishTimerRef.current = window.setTimeout(() => {
      const pending = interimRef.current;
      const rawPending = rawInterimRef.current;
      if (pending) setTranscript((current) => joinTranscript(current, pending));
      if (rawPending) setRawTranscript((current) => joinTranscript(current, rawPending));
      teardown();
    }, FINISH_TIMEOUT_MS);
  }, [stopAudio, teardown, updateStatus]);

  const reset = useCallback(() => {
    teardown();
    setTranscript("");
    setRawTranscript("");
    setSpeakingSeconds(0);
    setWords([]);
    setFirstAudioFrameSentAt(null);
    setError(null);
  }, [teardown]);

  useEffect(() => teardown, [teardown]);

  return {
    status, transcript, setTranscript, rawTranscript, speakingSeconds, words, firstAudioFrameSentAt,
    interim, levels, error, start, stop, reset,
  };
}
