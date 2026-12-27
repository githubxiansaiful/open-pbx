"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  Info,
  Mic,
  MicOff,
  Pause,
  Phone,
  PhoneCall,
  PhoneForwarded,
  PhoneIncoming,
  PhoneOff,
  Play,
  RefreshCw,
  ShieldCheck,
  Volume2,
} from "lucide-react";
import {
  Invitation,
  Inviter,
  Registerer,
  RegistererState,
  Session,
  SessionState,
  UserAgent,
  type Web,
} from "sip.js";
import type { SoftphoneSessionPayload } from "@/lib/webrtc-config";
import { BROWSER_SOFTPHONE_LIMITATIONS } from "@/lib/webrtc-config";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Select,
} from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";

type RegUiState = "disconnected" | "connecting" | "registered" | "reconnecting" | "error";
type CallUiState = "idle" | "ringing_in" | "calling" | "connected";

interface MediaStatsSnapshot {
  iceState: string;
  packetsSent: number;
  packetsReceived: number;
  bytesSent: number;
  bytesReceived: number;
}

const KEYPAD: Array<{ digit: string; sub: string }> = [
  { digit: "1", sub: "" },
  { digit: "2", sub: "ABC" },
  { digit: "3", sub: "DEF" },
  { digit: "4", sub: "GHI" },
  { digit: "5", sub: "JKL" },
  { digit: "6", sub: "MNO" },
  { digit: "7", sub: "PQRS" },
  { digit: "8", sub: "TUV" },
  { digit: "9", sub: "WXYZ" },
  { digit: "*", sub: "" },
  { digit: "0", sub: "+" },
  { digit: "#", sub: "" },
];

function formatTimer(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function SoftphoneView({
  availableExtensions,
  defaultExtension,
  canSwitchExtension,
}: {
  availableExtensions: Array<{ number: string; displayName: string }>;
  defaultExtension: string | null;
  canSwitchExtension: boolean;
}) {
  const { pushToast } = useToast();

  // Registration & config state
  const [selectedExt, setSelectedExt] = useState<string>(
    defaultExtension ?? availableExtensions[0]?.number ?? "",
  );
  const [regState, setRegState] = useState<RegUiState>("disconnected");
  const [regDetail, setRegDetail] = useState<string>("Not connected yet");
  const [activeSessionInfo, setActiveSessionInfo] = useState<SoftphoneSessionPayload | null>(null);

  // Microphone & audio device state
  const [micStatus, setMicStatus] = useState<"unknown" | "granted" | "denied" | "unavailable">(
    "unknown",
  );
  const [micError, setMicError] = useState<string | null>(null);
  const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([]);
  const [audioOutputs, setAudioOutputs] = useState<MediaDeviceInfo[]>([]);
  const [selectedMicId, setSelectedMicId] = useState<string>("");
  const [selectedSpeakerId, setSelectedSpeakerId] = useState<string>("");

  // Call state
  const [dialValue, setDialValue] = useState<string>("");
  const [callState, setCallState] = useState<CallUiState>("idle");
  const [remoteParty, setRemoteParty] = useState<string>("");
  const [isMuted, setIsMuted] = useState(false);
  const [isOnHold, setIsOnHold] = useState(false);
  const [callSeconds, setCallSeconds] = useState(0);
  const [transferTarget, setTransferTarget] = useState("");
  const [showTransfer, setShowTransfer] = useState(false);
  const [dtmfLog, setDtmfLog] = useState<string>("");
  const [mediaStats, setMediaStats] = useState<MediaStatsSnapshot>({
    iceState: "new",
    packetsSent: 0,
    packetsReceived: 0,
    bytesSent: 0,
    bytesReceived: 0,
  });

  // Mutable refs for SIP.js lifecycle
  const uaRef = useRef<UserAgent | null>(null);
  const registererRef = useRef<Registerer | null>(null);
  const sessionRef = useRef<Session | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const statsIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const callTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopCallTimers = useCallback(() => {
    if (callTimerRef.current) {
      clearInterval(callTimerRef.current);
      callTimerRef.current = null;
    }
    if (statsIntervalRef.current) {
      clearInterval(statsIntervalRef.current);
      statsIntervalRef.current = null;
    }
  }, []);

  const clearRemoteAudio = useCallback(() => {
    const el = remoteAudioRef.current;
    if (el) {
      el.pause();
      el.srcObject = null;
    }
  }, []);

  const attachRemoteMedia = useCallback(
    (session: Session) => {
      const sdh = session.sessionDescriptionHandler as Web.SessionDescriptionHandler | undefined;
      const pc = sdh?.peerConnection;
      if (!pc) return;

      const remoteStream = new MediaStream();
      for (const receiver of pc.getReceivers()) {
        if (receiver.track) remoteStream.addTrack(receiver.track);
      }
      const audioEl = remoteAudioRef.current;
      if (audioEl) {
        audioEl.srcObject = remoteStream;
        const sinkCapable = audioEl as HTMLAudioElement & {
          setSinkId?: (id: string) => Promise<void>;
        };
        if (selectedSpeakerId && typeof sinkCapable.setSinkId === "function") {
          void sinkCapable.setSinkId(selectedSpeakerId).catch(() => {});
        }
        void audioEl.play().catch(() => {});
      }

      // Poll real WebRTC RTCPeerConnection stats (verifies live DTLS-SRTP two-way RTP audio)
      if (statsIntervalRef.current) clearInterval(statsIntervalRef.current);
      statsIntervalRef.current = setInterval(() => {
        const currentSdh = sessionRef.current
          ?.sessionDescriptionHandler as Web.SessionDescriptionHandler | undefined;
        const currentPc = currentSdh?.peerConnection;
        if (!currentPc) return;
        void currentPc.getStats().then((report) => {
          let packetsSent = 0;
          let packetsReceived = 0;
          let bytesSent = 0;
          let bytesReceived = 0;
          report.forEach((stat) => {
            if (stat.type === "outbound-rtp" && stat.kind === "audio") {
              packetsSent += Number(stat.packetsSent ?? 0);
              bytesSent += Number(stat.bytesSent ?? 0);
            } else if (stat.type === "inbound-rtp" && stat.kind === "audio") {
              packetsReceived += Number(stat.packetsReceived ?? 0);
              bytesReceived += Number(stat.bytesReceived ?? 0);
            }
          });
          setMediaStats({
            iceState: currentPc.iceConnectionState,
            packetsSent,
            packetsReceived,
            bytesSent,
            bytesReceived,
          });
        });
      }, 1000);
    },
    [selectedSpeakerId],
  );

  const resetCallUi = useCallback(() => {
    stopCallTimers();
    clearRemoteAudio();
    sessionRef.current = null;
    setCallState("idle");
    setRemoteParty("");
    setIsMuted(false);
    setIsOnHold(false);
    setCallSeconds(0);
    setShowTransfer(false);
    setTransferTarget("");
    setDtmfLog("");
  }, [clearRemoteAudio, stopCallTimers]);

  const bindSessionLifecycle = useCallback(
    (session: Session) => {
      sessionRef.current = session;
      session.stateChange.addListener((state) => {
        if (state === SessionState.Established) {
          setCallState("connected");
          setCallSeconds(0);
          if (callTimerRef.current) clearInterval(callTimerRef.current);
          callTimerRef.current = setInterval(() => {
            setCallSeconds((prev) => prev + 1);
          }, 1000);
          attachRemoteMedia(session);
        } else if (state === SessionState.Terminated) {
          resetCallUi();
        }
      });
    },
    [attachRemoteMedia, resetCallUi],
  );

  const refreshDevices = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter((d) => d.kind === "audioinput");
      const outputs = devices.filter((d) => d.kind === "audiooutput");
      setAudioInputs(inputs);
      setAudioOutputs(outputs);
    } catch {
      // ignore enumeration errors until permission granted
    }
  }, []);

  const ensureMicPermission = useCallback(async (): Promise<boolean> => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setMicStatus("unavailable");
      setMicError(
        "Microphone API is unavailable in this browser or context. Use HTTPS (or localhost) with a WebRTC-capable browser.",
      );
      return false;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: selectedMicId ? { deviceId: { exact: selectedMicId } } : true,
      });
      for (const track of stream.getTracks()) track.stop();
      setMicStatus("granted");
      setMicError(null);
      await refreshDevices();
      return true;
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        setMicStatus("denied");
        setMicError(
          "Microphone access was denied. Allow microphone permissions in your browser site settings and retry.",
        );
      } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        setMicStatus("unavailable");
        setMicError("No microphone device was detected on this system.");
      } else {
        setMicStatus("denied");
        setMicError(
          err instanceof Error ? err.message : "Could not access microphone for WebRTC calling.",
        );
      }
      return false;
    }
  }, [refreshDevices, selectedMicId]);

  const disconnectUa = useCallback(async () => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    const active = sessionRef.current;
    if (active) {
      try {
        if (active.state === SessionState.Established) {
          await active.bye();
        } else if (active instanceof Inviter && active.state === SessionState.Establishing) {
          await active.cancel();
        } else if (active instanceof Invitation && active.state === SessionState.Initial) {
          await active.reject();
        }
      } catch {
        // ignore cleanup errors
      }
    }
    resetCallUi();
    try {
      await registererRef.current?.unregister();
    } catch {
      // ignore
    }
    try {
      await uaRef.current?.stop();
    } catch {
      // ignore
    }
    registererRef.current = null;
    uaRef.current = null;
    setRegState("disconnected");
    setRegDetail("Disconnected");
  }, [resetCallUi]);

  const connectSoftphone = useCallback(
    async (extOverride?: string) => {
      const targetExt = extOverride ?? selectedExt;
      await disconnectUa();
      setRegState("connecting");
      setRegDetail("Requesting authorized WebRTC session…");

      try {
        const qs = targetExt ? `?extension=${encodeURIComponent(targetExt)}` : "";
        const res = await fetch(`/api/v1/softphone/session${qs}`, { cache: "no-store" });
        const body = (await res.json()) as {
          ok?: boolean;
          data?: SoftphoneSessionPayload;
          error?: { message?: string };
        };
        if (!res.ok || !body.ok || !body.data) {
          throw new Error(body.error?.message ?? "Could not initialize softphone session.");
        }

        const cfg = body.data;
        setActiveSessionInfo(cfg);

        const isHttps = typeof window !== "undefined" && window.location.protocol === "https:";
        const serverUrl = isHttps ? cfg.wssServerUrl : cfg.wsServerUrl;
        const uri = UserAgent.makeURI(`sip:${cfg.sipUsername}@${cfg.sipDomain}`);
        if (!uri) throw new Error("Invalid SIP URI.");

        const ua = new UserAgent({
          uri,
          displayName: cfg.displayName,
          authorizationUsername: cfg.sipUsername,
          authorizationPassword: cfg.sipSecret,
          transportOptions: {
            server: serverUrl,
            connectionTimeout: 10,
          },
          sessionDescriptionHandlerFactoryOptions: {
            iceGatheringTimeout: 1500,
            peerConnectionConfiguration: {
              iceServers: cfg.iceServers,
            },
          },
          logLevel: "warn",
          delegate: {
            onDisconnect: (err) => {
              if (!uaRef.current) return;
              setRegState("reconnecting");
              setRegDetail(err ? `Signaling dropped: ${err.message}` : "Reconnecting WebSocket…");
              if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
              reconnectTimerRef.current = setTimeout(() => {
                if (uaRef.current) {
                  void uaRef.current.reconnect().catch(() => {});
                }
              }, 2500);
            },
            onConnect: () => {
              setRegDetail(`Connected via ${serverUrl}`);
              if (registererRef.current) {
                void registererRef.current.register().catch(() => {});
              }
            },
            onInvite: (invitation: Invitation) => {
              if (sessionRef.current) {
                void invitation.reject({ statusCode: 486 });
                return;
              }
              const caller =
                invitation.remoteIdentity.displayName ||
                invitation.remoteIdentity.uri.user ||
                "Unknown Caller";
              setRemoteParty(caller);
              setCallState("ringing_in");
              bindSessionLifecycle(invitation);
            },
          },
        });

        uaRef.current = ua;
        const registerer = new Registerer(ua, { expires: 180 });
        registererRef.current = registerer;

        registerer.stateChange.addListener((st) => {
          if (st === RegistererState.Registered) {
            setRegState("registered");
            setRegDetail(`Registered as Ext ${cfg.extensionNumber} (${cfg.sipUsername})`);
          } else if (st === RegistererState.Unregistered) {
            setRegState("disconnected");
            setRegDetail("Unregistered");
          }
        });

        await ua.start();
        await registerer.register();
        await refreshDevices();
      } catch (err) {
        setRegState("error");
        setRegDetail(err instanceof Error ? err.message : "Registration failed");
      }
    },
    [bindSessionLifecycle, disconnectUa, refreshDevices, selectedExt],
  );

  // Clean teardown on unmount or tab close (prevents orphaned calls/registrations)
  useEffect(() => {
    const onBeforeUnload = () => {
      void disconnectUa();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      void disconnectUa();
    };
  }, [disconnectUa]);

  const handlePlaceCall = async (overrideTarget?: string) => {
    const num = (overrideTarget ?? dialValue).trim();
    if (!num) return;
    if (!uaRef.current || !activeSessionInfo || regState !== "registered") {
      pushToast({
        variant: "error",
        title: "Softphone not registered",
        description: "Connect and register your WebRTC extension before placing a call.",
      });
      return;
    }

    const micOk = await ensureMicPermission();
    if (!micOk) return;

    const targetUri = UserAgent.makeURI(`sip:${num}@${activeSessionInfo.sipDomain}`);
    if (!targetUri) {
      pushToast({ variant: "error", title: "Invalid dial target" });
      return;
    }

    try {
      const inviter = new Inviter(uaRef.current, targetUri, {
        sessionDescriptionHandlerOptions: {
          constraints: {
            audio: selectedMicId ? { deviceId: { exact: selectedMicId } } : true,
            video: false,
          },
        },
      });
      setRemoteParty(num);
      setCallState("calling");
      bindSessionLifecycle(inviter);
      await inviter.invite();
    } catch (err) {
      resetCallUi();
      pushToast({
        variant: "error",
        title: "Call failed",
        description: err instanceof Error ? err.message : "Could not initiate WebRTC call.",
      });
    }
  };

  const handleAnswerIncoming = async () => {
    const current = sessionRef.current;
    if (!(current instanceof Invitation)) return;
    const micOk = await ensureMicPermission();
    if (!micOk) return;
    try {
      await current.accept({
        sessionDescriptionHandlerOptions: {
          constraints: {
            audio: selectedMicId ? { deviceId: { exact: selectedMicId } } : true,
            video: false,
          },
        },
      });
    } catch (err) {
      resetCallUi();
      pushToast({
        variant: "error",
        title: "Could not answer call",
        description: err instanceof Error ? err.message : "Answer failed.",
      });
    }
  };

  const handleHangup = async () => {
    const current = sessionRef.current;
    if (!current) {
      resetCallUi();
      return;
    }
    try {
      if (current.state === SessionState.Established) {
        await current.bye();
      } else if (current instanceof Inviter) {
        await current.cancel();
      } else if (current instanceof Invitation) {
        await current.reject();
      }
    } finally {
      resetCallUi();
    }
  };

  const handleToggleMute = () => {
    const sdh = sessionRef.current
      ?.sessionDescriptionHandler as Web.SessionDescriptionHandler | undefined;
    const pc = sdh?.peerConnection;
    if (!pc) return;
    const nextMuted = !isMuted;
    for (const sender of pc.getSenders()) {
      if (sender.track && sender.track.kind === "audio") {
        sender.track.enabled = !nextMuted;
      }
    }
    setIsMuted(nextMuted);
  };

  const handleToggleHold = async () => {
    const current = sessionRef.current;
    if (!current || current.state !== SessionState.Established) return;
    const nextHold = !isOnHold;
    try {
      await current.invite({
        sessionDescriptionHandlerOptions: {
          hold: nextHold,
        } as Record<string, unknown>,
      });
      setIsOnHold(nextHold);
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Hold toggle failed",
        description: err instanceof Error ? err.message : "Re-INVITE rejected",
      });
    }
  };

  const handleKeypadPress = (digit: string) => {
    if (callState === "connected" && sessionRef.current) {
      const sdh = sessionRef.current
        .sessionDescriptionHandler as Web.SessionDescriptionHandler | undefined;
      if (sdh && typeof sdh.sendDtmf === "function") {
        sdh.sendDtmf(digit);
      }
      setDtmfLog((prev) => `${prev}${digit}`.slice(-24));
    } else {
      setDialValue((prev) => `${prev}${digit}`.slice(0, 24));
    }
  };

  const handleTransfer = async () => {
    const current = sessionRef.current;
    const target = transferTarget.trim();
    if (!current || !activeSessionInfo || !target) return;
    const targetUri = UserAgent.makeURI(`sip:${target}@${activeSessionInfo.sipDomain}`);
    if (!targetUri) return;
    try {
      await current.refer(targetUri);
      pushToast({ variant: "success", title: `Transferred call to ${target}` });
      setShowTransfer(false);
      setTransferTarget("");
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Transfer failed",
        description: err instanceof Error ? err.message : "SIP REFER rejected",
      });
    }
  };

  const regTone =
    regState === "registered"
      ? "ok"
      : regState === "connecting" || regState === "reconnecting"
        ? "warn"
        : regState === "error"
          ? "err"
          : "neutral";

  return (
    <div className="space-y-5">
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Browser Softphone</h1>
          <p className="mt-0.5 text-sm text-ink-secondary">
            WebRTC SIP.js phone using DTLS-SRTP media encryption over private Asterisk WebSocket signaling.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={regTone} dot data-testid="softphone-reg-badge">
            {regState === "registered"
              ? `Registered · Ext ${activeSessionInfo?.extensionNumber ?? ""}`
              : regState === "connecting"
                ? "Connecting…"
                : regState === "reconnecting"
                  ? "Reconnecting…"
                  : regState === "error"
                    ? "Registration Error"
                    : "Disconnected"}
          </Badge>
          {regState === "registered" ? (
            <Button variant="outline" size="sm" onClick={() => void disconnectUa()}>
              Disconnect
            </Button>
          ) : (
            <Button
              size="sm"
              data-testid="softphone-connect-btn"
              onClick={() => void connectSoftphone()}
              disabled={regState === "connecting" || !selectedExt}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${regState === "connecting" ? "animate-spin" : ""}`}
              />
              {regState === "connecting" ? "Connecting…" : "Register Phone"}
            </Button>
          )}
        </div>
      </div>

      {/* Denied / Unavailable Microphone Banner */}
      {micError ? (
        <div
          role="alert"
          data-testid="softphone-mic-error"
          className="flex flex-col gap-3 rounded-lg border border-red-500/30 bg-red-500/10 p-3.5 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2.5 text-xs">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
            <div>
              <p className="font-semibold text-ink">Microphone Permission Required</p>
              <p className="mt-0.5 text-ink-secondary">{micError}</p>
            </div>
          </div>
          <Button variant="outline" size="sm" onClick={() => void ensureMicPermission()}>
            Retry Mic Check
          </Button>
        </div>
      ) : null}

      {/* Main Responsive Split Grid (Mobile-first single column, Desktop 12-col split) */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Softphone Dialpad & Call Stage */}
        <Card className="lg:col-span-6">
          <CardHeader className="py-3.5">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2 text-base">
                <Phone className="h-4 w-4 text-ink-muted" />
                Dialpad & Active Call
              </CardTitle>
              <span className="font-mono text-xs text-ink-muted" data-testid="softphone-call-state">
                {callState === "connected"
                  ? `Connected · ${formatTimer(callSeconds)}`
                  : callState === "calling"
                    ? "Calling…"
                    : callState === "ringing_in"
                      ? "Incoming Call"
                      : "Ready"}
              </span>
            </div>
          </CardHeader>

          <CardContent className="space-y-4">
            {/* Incoming Call Alert Card */}
            {callState === "ringing_in" ? (
              <div
                data-testid="softphone-incoming-card"
                className="rounded-lg border-2 border-emerald-500/40 bg-emerald-500/10 p-4 text-center"
              >
                <div className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-full bg-emerald-600 text-white">
                  <PhoneIncoming className="h-5 w-5" />
                </div>
                <p className="text-xs font-medium uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                  Incoming Call
                </p>
                <p className="mt-0.5 text-lg font-semibold text-ink">{remoteParty}</p>
                <div className="mt-3 flex justify-center gap-3">
                  <Button
                    size="md"
                    data-testid="softphone-answer-btn"
                    onClick={() => void handleAnswerIncoming()}
                    className="bg-emerald-600 text-white hover:bg-emerald-700"
                  >
                    <PhoneCall className="h-4 w-4" />
                    Answer
                  </Button>
                  <Button
                    variant="destructive"
                    size="md"
                    data-testid="softphone-decline-btn"
                    onClick={() => void handleHangup()}
                  >
                    <PhoneOff className="h-4 w-4" />
                    Decline
                  </Button>
                </div>
              </div>
            ) : null}

            {/* Active Call Banner */}
            {callState === "calling" || callState === "connected" ? (
              <div className="rounded-lg border border-border bg-subtle/60 p-3.5 text-center">
                <p className="text-xs uppercase tracking-wider text-ink-muted">
                  {callState === "calling"
                    ? "Dialing…"
                    : isOnHold
                      ? "Call On Hold"
                      : "In Call (DTLS-SRTP)"}
                </p>
                <p className="mt-0.5 font-mono text-lg font-semibold text-ink">{remoteParty}</p>
                {dtmfLog ? (
                  <p className="mt-1 font-mono text-xs text-ink-secondary">DTMF: {dtmfLog}</p>
                ) : null}
                <div className="mt-3 flex flex-wrap justify-center gap-2">
                  <Button
                    variant={isMuted ? "destructive" : "outline"}
                    size="sm"
                    onClick={handleToggleMute}
                    disabled={callState !== "connected"}
                  >
                    {isMuted ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                    {isMuted ? "Unmute" : "Mute"}
                  </Button>
                  <Button
                    variant={isOnHold ? "primary" : "outline"}
                    size="sm"
                    onClick={() => void handleToggleHold()}
                    disabled={callState !== "connected"}
                  >
                    {isOnHold ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                    {isOnHold ? "Resume" : "Hold"}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setShowTransfer((prev) => !prev)}
                    disabled={callState !== "connected"}
                  >
                    <ArrowRightLeft className="h-3.5 w-3.5" />
                    Transfer
                  </Button>
                </div>

                {showTransfer && callState === "connected" ? (
                  <div className="mt-3 flex gap-2">
                    <Input
                      aria-label="Transfer destination extension"
                      value={transferTarget}
                      onChange={(e) => setTransferTarget(e.target.value)}
                      placeholder="Target ext (e.g. 102)"
                      className="h-8 text-xs"
                    />
                    <Button size="sm" onClick={() => void handleTransfer()}>
                      <PhoneForwarded className="h-3.5 w-3.5" />
                      Send
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Number Entry */}
            <div className="flex gap-2">
              <Input
                aria-label="Dial number or extension"
                data-testid="softphone-dial-input"
                value={dialValue}
                onChange={(e) => setDialValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && callState === "idle") {
                    void handlePlaceCall();
                  }
                }}
                placeholder="Enter extension (e.g. 102, *43, *65)"
                className="h-11 font-mono text-base"
              />
              {dialValue ? (
                <Button
                  variant="outline"
                  size="md"
                  className="h-11"
                  onClick={() => setDialValue("")}
                >
                  Clear
                </Button>
              ) : null}
            </div>

            {/* Mobile-friendly 44px+ Touch Dialpad */}
            <div className="grid grid-cols-3 gap-2">
              {KEYPAD.map((k) => (
                <button
                  key={k.digit}
                  type="button"
                  onClick={() => handleKeypadPress(k.digit)}
                  className="flex min-h-[52px] flex-col items-center justify-center rounded-lg border border-border bg-card text-ink transition-colors hover:bg-hover active:bg-subtle"
                >
                  <span className="font-mono text-lg font-semibold leading-none">{k.digit}</span>
                  {k.sub ? (
                    <span className="mt-0.5 text-[10px] tracking-widest text-ink-muted">
                      {k.sub}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>

            {/* Primary Call / Hangup Action Bar */}
            <div className="flex gap-2 pt-1">
              {callState === "idle" ? (
                <Button
                  size="lg"
                  data-testid="softphone-call-btn"
                  className="h-11 flex-1"
                  onClick={() => void handlePlaceCall()}
                  disabled={regState !== "registered" || !dialValue.trim()}
                >
                  <PhoneCall className="h-4 w-4" />
                  Call
                </Button>
              ) : (
                <Button
                  variant="destructive"
                  size="lg"
                  data-testid="softphone-hangup-btn"
                  className="h-11 flex-1"
                  onClick={() => void handleHangup()}
                >
                  <PhoneOff className="h-4 w-4" />
                  Hang Up
                </Button>
              )}
              {callState === "idle" ? (
                <Button
                  variant="outline"
                  size="lg"
                  className="h-11"
                  title="Dial *43 Asterisk two-way RTP echo test"
                  onClick={() => {
                    setDialValue("*43");
                    void handlePlaceCall("*43");
                  }}
                  disabled={regState !== "registered"}
                >
                  Echo *43
                </Button>
              ) : null}
            </div>
          </CardContent>
        </Card>

        {/* Right Column: Extension / Audio Devices / Live Diagnostics / Honest Limitations */}
        <div className="space-y-4 lg:col-span-6">
          <Card>
            <CardHeader className="py-3">
              <CardTitle className="flex items-center gap-2 text-sm">
                <Volume2 className="h-4 w-4 text-ink-muted" />
                Line & Audio Devices
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {canSwitchExtension ? (
                <div className="space-y-1.5">
                  <Label htmlFor="sp-ext">WebRTC Extension</Label>
                  <Select
                    id="sp-ext"
                    value={selectedExt}
                    onChange={(e) => setSelectedExt(e.target.value)}
                    disabled={regState === "registered" || regState === "connecting"}
                  >
                    {availableExtensions.map((ext) => (
                      <option key={ext.number} value={ext.number}>
                        {ext.number} — {ext.displayName}
                      </option>
                    ))}
                  </Select>
                </div>
              ) : (
                <div className="rounded-md border border-border bg-subtle/60 px-3 py-2 text-xs text-ink-secondary">
                  Assigned Extension:{" "}
                  <span className="font-mono font-semibold text-ink">
                    {selectedExt || "Unassigned"}
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="sp-mic">Microphone Input</Label>
                  <Select
                    id="sp-mic"
                    value={selectedMicId}
                    onChange={(e) => setSelectedMicId(e.target.value)}
                  >
                    <option value="">System Default Microphone</option>
                    {audioInputs.map((d, idx) => (
                      <option key={d.deviceId || idx} value={d.deviceId}>
                        {d.label || `Microphone ${idx + 1}`}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="sp-spk">Speaker Output</Label>
                  <Select
                    id="sp-spk"
                    value={selectedSpeakerId}
                    onChange={(e) => setSelectedSpeakerId(e.target.value)}
                  >
                    <option value="">System Default Speaker</option>
                    {audioOutputs.map((d, idx) => (
                      <option key={d.deviceId || idx} value={d.deviceId}>
                        {d.label || `Speaker ${idx + 1}`}
                      </option>
                    ))}
                  </Select>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                <span className="text-ink-muted">
                  Mic permission:{" "}
                  <span className="font-medium text-ink">{micStatus}</span>
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  data-testid="softphone-test-mic-btn"
                  onClick={() => void ensureMicPermission()}
                >
                  <Mic className="h-3.5 w-3.5" />
                  Test Microphone
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Live WebRTC & Transport Diagnostics */}
          <Card>
            <CardHeader className="py-3">
              <CardTitle className="flex items-center gap-2 text-sm">
                <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                Signaling & DTLS-SRTP Media Status
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-ink-muted">Status</span>
                <span className="truncate font-mono text-ink" data-testid="softphone-reg-detail">
                  {regDetail}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-ink-muted">ICE Connection State</span>
                <span className="font-mono text-ink" data-testid="softphone-ice-state">
                  {mediaStats.iceState}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 pt-1">
                <div className="rounded-md border border-border bg-subtle/50 p-2">
                  <p className="text-[11px] text-ink-muted">RTP Sent</p>
                  <p className="font-mono text-sm font-semibold text-ink" data-testid="softphone-rtp-tx">
                    {mediaStats.packetsSent} pkts
                  </p>
                </div>
                <div className="rounded-md border border-border bg-subtle/50 p-2">
                  <p className="text-[11px] text-ink-muted">RTP Received</p>
                  <p className="font-mono text-sm font-semibold text-ink" data-testid="softphone-rtp-rx">
                    {mediaStats.packetsReceived} pkts
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Honest Browser Softphone Limitations */}
          <Card>
            <CardHeader className="py-3">
              <CardTitle className="flex items-center gap-2 text-sm">
                <Info className="h-4 w-4 text-ink-muted" />
                Browser Softphone Limitations
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              <ul className="list-disc space-y-1.5 pl-4 text-xs leading-relaxed text-ink-secondary">
                {BROWSER_SOFTPHONE_LIMITATIONS.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
