window.__ModuleLoader__.load({ id: "dsh-noesia", factory: (require) => {
var module = { exports: {} }; var exports = module.exports;
Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
let react = require("react");
let react_jsx_runtime = require("react/jsx-runtime");

// src/client/canvas-keyer.tsx
/**
* A low-resolution Canvas2D chroma keyer used for the live Vidu stream. The
* live path must keep working on software/RDP GPUs where a second WebGL
* context is unavailable; the raw RTC video stays underneath as a fallback.
*/
function CanvasKeyer({ video, active, onFrame, onUnavailable }) {
	const canvasRef = (0, react.useRef)(null);
	(0, react.useEffect)(() => {
		const canvas = canvasRef.current;
		if (canvas === null || video === null) return;
		const context = canvas.getContext("2d", { willReadFrequently: true });
		if (context === null) {
			onUnavailable?.();
			return;
		}
		const width = 240;
		const height = 320;
		canvas.width = width;
		canvas.height = height;
		let disposed = false;
		let raf = 0;
		let last = 0;
		let warned = false;
		let failures = 0;
		const draw = () => {
			if (disposed) return;
			const now = performance.now();
			if (now - last < 60) {
				raf = requestAnimationFrame(draw);
				return;
			}
			last = now;
			if (video.readyState < 2) {
				raf = requestAnimationFrame(draw);
				return;
			}
			try {
				context.clearRect(0, 0, width, height);
				context.drawImage(video, 0, 0, width, height);
				const image = context.getImageData(0, 0, width, height);
				const data = image.data;
				let hasContent = false;
				for (let index = 0; index < data.length; index += 4) {
					const red = data[index];
					const green = data[index + 1];
					const blue = data[index + 2];
					const dominance = green - Math.max(red, blue);
					if (green > 80 && dominance > 28) {
						const alpha = dominance >= 110 ? 0 : 1 - (dominance - 28) / 82;
						data[index + 3] = Math.round(255 * alpha);
						if (alpha < 1) data[index + 1] = Math.max(0, green - dominance);
					}
					if (data[index + 3] > 128 && red + green + blue > 90) hasContent = true;
				}
				context.putImageData(image, 0, 0);
				failures = 0;
				if (hasContent) onFrame?.();
			} catch (error) {
				failures += 1;
				if (!warned) {
					warned = true;
					console.warn("[noesia] canvas keyer failed:", error instanceof Error ? error.message : String(error));
				}
				if (failures >= 30) onUnavailable?.();
			}
			raf = requestAnimationFrame(draw);
		};
		if (active) draw();
		return () => {
			disposed = true;
			cancelAnimationFrame(raf);
			context.clearRect(0, 0, width, height);
		};
	}, [
		video,
		active,
		onFrame,
		onUnavailable
	]);
	return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("canvas", {
		ref: canvasRef,
		className: "noesia-canvas-keyer",
		"aria-hidden": "true",
		style: {
			display: "block",
			width: "100%",
			height: "100%",
			objectFit: "contain"
		}
	});
}

// src/client/rtc.ts
/**
* The SDK reports the remote user's level as 0–100 (mean of 256 frequency
* bins). A single digit is the track's noise floor rather than speech.
*/
const SILENCE_LEVEL = 10;
const ARTC_SRC = "https://g.alicdn.com/apsara-media-box/imp-web-rtc/7.3.4/aliyun-rtc-sdk.js";
let sdkPromise;
function loadArtiSdk() {
	if (typeof window === "undefined") return Promise.reject(/* @__PURE__ */ new Error("browser only"));
	if (window.AliRtcEngine !== void 0) return Promise.resolve();
	if (sdkPromise !== void 0) return sdkPromise;
	sdkPromise = new Promise((resolve, reject) => {
		const existing = document.querySelector("script[data-noesia-artc]");
		if (existing !== null) {
			const timer = setTimeout(() => {
				existing.remove();
				reject(/* @__PURE__ */ new Error("ARTC SDK load timeout"));
			}, 12e3);
			existing.addEventListener("load", () => {
				clearTimeout(timer);
				if (window.AliRtcEngine === void 0) {
					existing.remove();
					reject(/* @__PURE__ */ new Error("ARTC SDK loaded without window.AliRtcEngine"));
					return;
				}
				resolve();
			}, { once: true });
			existing.addEventListener("error", () => {
				clearTimeout(timer);
				existing.remove();
				reject(/* @__PURE__ */ new Error("ARTC SDK failed to load"));
			}, { once: true });
			return;
		}
		const script = document.createElement("script");
		script.src = ARTC_SRC;
		script.async = true;
		script.dataset.noesiaArtc = "1";
		const timer = setTimeout(() => {
			reject(/* @__PURE__ */ new Error("ARTC SDK load timeout"));
		}, 12e3);
		script.addEventListener("load", () => {
			clearTimeout(timer);
			if (window.AliRtcEngine === void 0) {
				reject(/* @__PURE__ */ new Error("ARTC SDK loaded without window.AliRtcEngine"));
				return;
			}
			resolve();
		}, { once: true });
		script.addEventListener("error", () => {
			clearTimeout(timer);
			reject(/* @__PURE__ */ new Error("ARTC SDK failed to load"));
		}, { once: true });
		document.head.append(script);
	});
	sdkPromise.catch(() => {
		sdkPromise = void 0;
	});
	return sdkPromise;
}
/**
* Join the Vidu-managed AliRTC channel and attach the remote character video to
* our hidden video element. The element is then chroma-keyed by KeyedVideo.
*/
function useViduRtc(rtc) {
	const [video, setVideo] = (0, react.useState)(null);
	const [joined, setJoined] = (0, react.useState)(false);
	const [error, setError] = (0, react.useState)(null);
	const [audioBlocked, setAudioBlocked] = (0, react.useState)(false);
	const [audible, setAudible] = (0, react.useState)(false);
	const engineRef = (0, react.useRef)(null);
	const key = rtc === null || rtc === void 0 ? "" : `${rtc.channelId}\u0000${rtc.token}\u0000${rtc.userId}`;
	(0, react.useEffect)(() => {
		if (key === "" || video === null) {
			setJoined(false);
			return;
		}
		const credentials = rtc;
		let disposed = false;
		let engine;
		let remoteUser;
		let remoteTrack = 1;
		let subscribed = false;
		const attach = (userId, track = 1) => {
			if (disposed || engine === void 0) return;
			try {
				engine.setRemoteViewConfig(video, userId, track);
				subscribed = true;
				remoteUser = userId;
				remoteTrack = track;
				setJoined(true);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				console.warn("[noesia] ARTC attach failed:", message);
				setError(message);
				return;
			}
			try {
				video.muted = false;
			} catch {}
		};
		const onVideoMeta = () => {
			console.info("[noesia] RTC video", video.videoWidth, video.videoHeight, "ready", video.readyState, "paused", video.paused);
		};
		const resume = () => {
			if (disposed) return;
			const attempt = (muted) => {
				video.muted = muted;
				const playing = video.play();
				if (playing === void 0) return;
				playing.then(() => {
					setAudioBlocked(muted);
				}).catch((error) => {
					if (!muted) {
						attempt(true);
						return;
					}
					setAudioBlocked(false);
					console.warn("[noesia] RTC video play blocked:", error instanceof Error ? error.message : String(error));
				});
			};
			attempt(false);
		};
		video.addEventListener("loadedmetadata", onVideoMeta);
		video.addEventListener("loadedmetadata", resume);
		video.addEventListener("canplay", resume);
		video.addEventListener("playing", onVideoMeta);
		video.addEventListener("resize", onVideoMeta);
		const watchdog = setInterval(() => {
			if (disposed || !subscribed) return;
			if (video.paused) {
				console.warn("[noesia] RTC video paused; resuming");
				resume();
			}
		}, 3e3);
		watchdog.unref?.();
		const run = async () => {
			try {
				await loadArtiSdk();
				if (disposed) return;
				const sdk = window.AliRtcEngine;
				if (sdk === void 0) throw new Error("ARTC SDK unavailable");
				sdk.setLogLevel?.(0);
				engine = sdk.getInstance();
				engineRef.current = engine;
				try {
					engine.enableAudioVolumeIndication?.(100);
				} catch {}
				try {
					engine.setDefaultSubscribeAllRemoteVideoStreams?.(true);
				} catch {}
				engine.on("videoSubscribeStateChanged", (...args) => {
					const userId = String(args[0] ?? "");
					const next = Number(args[2]);
					if (userId === "" || disposed) return;
					console.info("[noesia] RTC video state", userId, next);
					if (next === 3) attach(userId, 1);
					else if (next === 1 && remoteUser === userId) {
						try {
							engine?.setRemoteViewConfig(null, userId, remoteTrack);
						} catch {}
						remoteUser = void 0;
						subscribed = false;
						setJoined(false);
					}
				});
				const onScreenState = (...args) => {
					const userId = String(args[0] ?? "");
					const next = Number(args[2]);
					if (userId === "" || disposed) return;
					console.info("[noesia] RTC screen state", userId, next);
					if (next === 3) attach(userId, 2);
				};
				engine.on("screenShareSubscribeStateChanged", onScreenState);
				engine.on("screenSubscribeStateChanged", onScreenState);
				engine.on("remoteUserOnLineNotify", (...args) => {
					const userId = String(args[0] ?? "");
					if (userId !== "") attach(userId);
				});
				engine.on("remoteUserOffLineNotify", (...args) => {
					if (String(args[0] ?? "") !== remoteUser) return;
					setJoined(false);
					remoteUser = void 0;
					subscribed = false;
				});
				engine.on("bye", (...args) => {
					if (disposed) return;
					console.warn("[noesia] ARTC bye:", args[0]);
					setJoined(false);
					setError(`RTC closed${args[0] === void 0 ? "" : ` (${String(args[0])})`}`);
				});
				try {
					engine.setChannelProfile?.("interactive_live");
					engine.setClientRole?.("live");
				} catch {}
				try {
					await engine.joinChannel(credentials.token, credentials.userId);
				} catch {
					await engine.joinChannel({
						channelId: credentials.channelId,
						userId: credentials.userId,
						appId: credentials.appId,
						token: credentials.token
					}, credentials.userId);
				}
				if (disposed) return;
				try {
					engine.subscribeAllRemoteVideoStreams?.(true);
				} catch (error) {
					console.warn("[noesia] RTC video subscribe failed:", error instanceof Error ? error.message : String(error));
				}
				setError(null);
			} catch (failure) {
				if (disposed) return;
				const message = failure instanceof Error ? failure.message : String(failure);
				console.warn("[noesia] ARTC join failed:", message);
				setJoined(false);
				setError(message);
			}
		};
		run();
		return () => {
			disposed = true;
			setJoined(false);
			setError(null);
			setAudioBlocked(false);
			video.removeEventListener("loadedmetadata", onVideoMeta);
			video.removeEventListener("loadedmetadata", resume);
			video.removeEventListener("canplay", resume);
			video.removeEventListener("playing", onVideoMeta);
			video.removeEventListener("resize", onVideoMeta);
			clearInterval(watchdog);
			if (engine !== void 0) {
				try {
					if (subscribed && remoteUser !== void 0) engine.setRemoteViewConfig(null, remoteUser, remoteTrack);
				} catch {}
				engine.leaveChannel().catch(() => void 0);
				try {
					engine.destroy();
				} catch {}
			}
			engine = void 0;
			engineRef.current = null;
		};
	}, [key, video]);
	(0, react.useEffect)(() => {
		const engine = engineRef.current;
		if (engine === null || !joined) {
			setAudible(false);
			return;
		}
		const onVolume = (...args) => {
			const levels = args[0];
			if (!Array.isArray(levels)) return;
			let level = 0;
			for (const entry of levels) {
				if (entry === null || typeof entry !== "object") continue;
				const record = entry;
				if (record.userId === "" || record.userId === void 0) continue;
				level = Math.max(level, Number(record.volume) || 0);
			}
			setAudible(level > SILENCE_LEVEL);
		};
		try {
			engine.on("audioVolume", onVolume);
		} catch (error) {
			console.warn("[noesia] audio level indication unavailable:", error instanceof Error ? error.message : String(error));
		}
		return () => {
			try {
				engine.off?.("audioVolume", onVolume);
			} catch {}
			setAudible(false);
		};
	}, [joined]);
	const setAudioMuted = (0, react.useCallback)((mute) => {
		const engine = engineRef.current;
		try {
			engine?.muteAllRemoteAudioPlaying?.(mute);
		} catch {}
	}, []);
	const play = () => {
		if (video === null) return;
		video.muted = false;
		const playing = video.play();
		if (playing !== void 0) playing.then(() => {
			setAudioBlocked(false);
		}).catch(() => {
			video.muted = true;
			video.play().catch(() => void 0);
			setAudioBlocked(true);
		});
	};
	return {
		video,
		setVideo,
		joined,
		error,
		audioBlocked,
		audible,
		play,
		setAudioMuted
	};
}

// src/client/pcm-worklet.ts
/**
* AudioWorklet processor source. It runs on the audio thread, so scheduling
* cannot be delayed by React rendering or SSE handling. A single ring buffer
* feeds every render quantum; there are no per-chunk AudioBufferSource starts,
* which were the source of the periodic clicks.
*
* The ring is deliberately small. The main thread only posts more PCM after
* the worklet reports consumed frames, so a fast SSE/TTS producer cannot
* overwrite audio that has not played yet.
*/
const PCM_WORKLET_SOURCE = `
const RING_SECONDS = 4
const PREBUFFER_SECONDS = 0.2
const REPORT_FRAMES = 4096

class NoesiaPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.ring = new Float32Array(Math.ceil(sampleRate * RING_SECONDS))
    this.readIndex = 0
    this.writeIndex = 0
    this.available = 0
    this.playing = false
    this.prebuffer = Math.round(sampleRate * PREBUFFER_SECONDS)
    this.token = 0
    this.consumed = 0
    this.port.onmessage = (event) => {
      const data = event.data
      if (data && data.stop) {
        this.token = data.token ?? this.token
        this.readIndex = 0
        this.writeIndex = 0
        this.available = 0
        this.playing = false
        this.consumed = 0
        return
      }
      if (!data || !data.samples) return
      this.token = data.token ?? this.token
      let samples = data.samples
      const ring = this.ring
      if (samples.length >= ring.length) {
        samples = samples.subarray(samples.length - ring.length)
      }
      const free = ring.length - this.available
      if (samples.length > free) {
        this.port.postMessage({ type: 'overflow', dropped: samples.length - free, token: this.token })
        samples = samples.subarray(0, free)
      }
      let write = this.writeIndex
      for (let index = 0; index < samples.length; index += 1) {
        ring[write] = samples[index]
        write = (write + 1) % ring.length
      }
      this.writeIndex = write
      this.available += samples.length
    }
  }

  process(_inputs, outputs) {
    const output = outputs[0] && outputs[0][0]
    if (!output) return true
    output.fill(0)
    if (!this.playing) {
      if (this.available < this.prebuffer) return true
      this.playing = true
    }
    let written = 0
    while (written < output.length && this.available > 0) {
      output[written] = this.ring[this.readIndex]
      written += 1
      this.readIndex = (this.readIndex + 1) % this.ring.length
      this.available -= 1
    }
    if (this.available === 0) this.playing = false
    this.consumed += written
    if (this.consumed >= REPORT_FRAMES) {
      this.port.postMessage({ type: 'consumed', frames: this.consumed, token: this.token })
      this.consumed = 0
    }
    return true
  }
}
registerProcessor('noesia-pcm', NoesiaPcmProcessor)
`;

// src/client/pcm-player.ts
const SAMPLE_RATE = 24e3;
/** How much audio may be in the worklet at once. Must stay below the ring size. */
const MAX_IN_FLIGHT_SECONDS = 1.2;
function bytesOf(base64) {
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
	return bytes;
}
/**
* Feed raw s16le mono PCM into one AudioWorklet ring buffer.
*
* The worklet is the playback clock; the main thread only converts 24 kHz PCM
* to the device sample rate. It posts more PCM only after the worklet reports
* consumed frames, so a fast producer cannot overwrite unplayed audio.
*/
var PcmPlayer = class {
	context = null;
	node = null;
	ready = null;
	pending = [];
	postedFrames = 0;
	consumedFrames = 0;
	token = 0;
	stopped = true;
	held = false;
	chain = Promise.resolve();
	ensure() {
		if (this.ready === null) {
			const ready = this.setup();
			this.ready = ready;
			ready.catch(() => {
				if (this.ready === ready) this.ready = null;
			});
		}
		return this.ready;
	}
	async setup() {
		const context = new AudioContext();
		const blob = new Blob([PCM_WORKLET_SOURCE], { type: "application/javascript" });
		const url = URL.createObjectURL(blob);
		try {
			await context.audioWorklet.addModule(url);
		} finally {
			URL.revokeObjectURL(url);
		}
		const node = new AudioWorkletNode(context, "noesia-pcm", {
			numberOfInputs: 0,
			numberOfOutputs: 1,
			outputChannelCount: [1]
		});
		node.port.onmessage = (event) => {
			const data = event.data;
			if (data?.token !== this.token || this.stopped) return;
			if (data.type === "consumed") {
				this.consumedFrames += Math.max(0, data.frames ?? 0);
				this.drain();
				return;
			}
			if (data.type === "overflow") {
				const rate = this.context?.sampleRate ?? SAMPLE_RATE;
				this.postedFrames = this.consumedFrames + Math.round(rate * MAX_IN_FLIGHT_SECONDS);
			}
		};
		node.connect(context.destination);
		this.context = context;
		this.node = node;
		return context;
	}
	get suspended() {
		return this.context?.state === "suspended";
	}
	decode(base64) {
		const bytes = bytesOf(base64);
		const samples = Math.floor(bytes.byteLength / 2);
		const channel = new Float32Array(samples);
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		for (let index = 0; index < samples; index += 1) channel[index] = view.getInt16(index * 2, true) / 32768;
		return channel;
	}
	resample(input, rate) {
		if (rate === SAMPLE_RATE || input.length < 2) return input;
		const ratio = rate / SAMPLE_RATE;
		const length = Math.max(1, Math.round(input.length * ratio));
		const output = new Float32Array(length);
		for (let index = 0; index < length; index += 1) {
			const position = index / ratio;
			const left = Math.min(Math.floor(position), input.length - 1);
			const right = Math.min(left + 1, input.length - 1);
			const fraction = position - left;
			const a = input[left] ?? 0;
			const b = input[right] ?? a;
			output[index] = a + (b - a) * fraction;
		}
		return output;
	}
	drain() {
		const node = this.node;
		const rate = this.context?.sampleRate;
		if (node === null || rate === void 0 || this.stopped) return;
		const capacity = Math.round(rate * MAX_IN_FLIGHT_SECONDS);
		while (this.pending.length > 0) {
			const free = capacity - Math.max(0, this.postedFrames - this.consumedFrames);
			if (free <= 0) return;
			const chunk = this.pending[0];
			if (chunk.length <= free) {
				this.pending.shift();
				this.postedFrames += chunk.length;
				node.port.postMessage({
					samples: chunk,
					token: this.token
				}, [chunk.buffer]);
				continue;
			}
			const head = chunk.slice(0, free);
			this.pending[0] = chunk.slice(free);
			this.postedFrames += free;
			node.port.postMessage({
				samples: head,
				token: this.token
			}, [head.buffer]);
			return;
		}
	}
	push(base64) {
		const task = this.chain.then(() => this.enqueue(base64));
		this.chain = task.catch(() => void 0);
		return task;
	}
	async enqueue(base64) {
		const token = this.token;
		const context = await this.ensure();
		if (token !== this.token) return;
		if (this.node === null) return;
		this.stopped = false;
		if (context.state === "suspended" && !this.held) context.resume().catch(() => void 0);
		const decoded = this.decode(base64);
		if (decoded.length === 0) return;
		const samples = this.resample(decoded, context.sampleRate);
		this.pending.push(samples);
		if (!this.held) this.drain();
	}
	async start() {
		const context = await this.ensure();
		this.stopped = false;
		this.held = false;
		if (context.state !== "running") await context.resume();
		this.drain();
	}
	async resume() {
		this.held = false;
		if (this.context !== null && this.context.state !== "running") await this.context.resume();
		this.stopped = false;
		this.drain();
	}
	async suspend() {
		this.held = true;
		if (this.context !== null && this.context.state === "running") await this.context.suspend();
	}
	stop() {
		this.token += 1;
		this.stopped = true;
		this.held = false;
		this.pending = [];
		this.postedFrames = 0;
		this.consumedFrames = 0;
		this.node?.port.postMessage({
			stop: true,
			token: this.token
		});
	}
	close() {
		this.stop();
		this.node?.disconnect();
		this.node = null;
		const context = this.context;
		this.context = null;
		this.ready = null;
		if (context !== null) context.close().catch(() => void 0);
	}
};

// src/client/companion.ts
const EVENTS_PATH = "/noesia/events";
const STATE_PATH = "/noesia/state";
const CONTROL_PATH = "/noesia/control";
const MODE_KEY = "noesia-call-mode";
function readMode() {
	try {
		return window.localStorage.getItem(MODE_KEY) === "voice" ? "voice" : "vidu";
	} catch {
		return "vidu";
	}
}
function writeMode(mode) {
	try {
		window.localStorage.setItem(MODE_KEY, mode);
	} catch {}
}
function useCompanion(sessionId, onPcmCue) {
	const [state, setState] = (0, react.useState)(null);
	const [link, setLink] = (0, react.useState)("opening");
	(0, react.useEffect)(() => {
		setState(null);
		if (sessionId === void 0 || sessionId === "") {
			setLink("closed");
			return;
		}
		const source = new EventSource(`${EVENTS_PATH}?session=${encodeURIComponent(sessionId)}`);
		const onState = (event) => {
			if (typeof event.data !== "string") return;
			try {
				setState(JSON.parse(event.data));
				setLink("open");
			} catch {}
		};
		const onPcm = (event) => {
			if (typeof event.data !== "string" || onPcmCue === void 0) return;
			try {
				const body = JSON.parse(event.data);
				onPcmCue({
					stop: body.stop === true,
					pcm: typeof body.pcm === "string" ? body.pcm : void 0
				});
			} catch {}
		};
		source.addEventListener("state", onState);
		source.addEventListener("pcm", onPcm);
		source.addEventListener("open", () => {
			setLink("open");
		});
		source.addEventListener("error", () => {
			setLink(source.readyState === EventSource.CONNECTING ? "reconnecting" : "closed");
		});
		return () => {
			source.removeEventListener("state", onState);
			source.removeEventListener("pcm", onPcm);
			source.close();
		};
	}, [sessionId, onPcmCue]);
	(0, react.useEffect)(() => {
		if (sessionId === void 0 || sessionId === "" || link === "open") return;
		let stopped = false;
		let timer;
		const poll = async () => {
			try {
				const response = await fetch(`${STATE_PATH}?session=${encodeURIComponent(sessionId)}`, { cache: "no-store" });
				if (!response.ok || stopped) return;
				const body = await response.json();
				if (stopped) return;
				if (body.state !== null && body.state !== void 0) setState(body.state);
				else if (body.configured !== void 0) {
					const voiceReady = body.voiceReady ?? body.configured === true;
					const viduReady = body.viduReady ?? false;
					setState((previous) => previous ?? {
						sessionId,
						configured: voiceReady || viduReady,
						voiceReady,
						viduReady,
						mode: null,
						phase: "idle",
						speaking: false,
						thinking: false,
						voiceId: body.voiceId ?? "stella",
						rtc: null,
						billed: null,
						error: null
					});
				}
			} catch {} finally {
				if (!stopped) timer = setTimeout(() => {
					poll();
				}, 2e3);
			}
		};
		poll();
		return () => {
			stopped = true;
			if (timer !== void 0) clearTimeout(timer);
		};
	}, [sessionId, link]);
	return {
		state,
		link
	};
}
function useSessionId(anchorElement) {
	const [sessionId, setSessionId] = (0, react.useState)(void 0);
	(0, react.useEffect)(() => {
		const anchor = anchorElement;
		if (anchor === null) return;
		let stopped = false;
		const read = () => {
			if (stopped) return;
			const value = anchor.closest("[data-conversation-session]")?.getAttribute("data-conversation-session") ?? "";
			setSessionId(value === "" ? void 0 : value);
		};
		read();
		const observer = new MutationObserver(read);
		observer.observe(document.body, {
			subtree: true,
			childList: true,
			attributes: true,
			attributeFilter: ["data-conversation-session"]
		});
		const retry = setTimeout(read, 60);
		return () => {
			stopped = true;
			clearTimeout(retry);
			observer.disconnect();
		};
	}, [anchorElement]);
	return sessionId;
}
function useChatRect(anchor, hidden) {
	const [rect, setRect] = (0, react.useState)(null);
	(0, react.useEffect)(() => {
		if (hidden) {
			setRect(null);
			return;
		}
		if (anchor === null) return;
		const content = anchor.closest("[data-conversation-content]");
		if (content === null) return;
		const largest = Array.from(document.querySelectorAll("[data-conversation-content]")).reduce((best, candidate) => {
			if (best === null) return candidate;
			return candidate.clientWidth * candidate.clientHeight > best.clientWidth * best.clientHeight ? candidate : best;
		}, null);
		if (largest !== null && largest !== content) {
			setRect(null);
			return;
		}
		let frame = 0;
		const measure = () => {
			frame = 0;
			const box = content.getBoundingClientRect();
			if (box.width <= 0) {
				setRect(null);
				return;
			}
			setRect((previous) => {
				const next = {
					top: box.top,
					left: box.left,
					width: box.width
				};
				if (previous !== null && Math.abs(previous.top - next.top) < .5 && Math.abs(previous.left - next.left) < .5 && Math.abs(previous.width - next.width) < .5) return previous;
				return next;
			});
		};
		const later = () => {
			if (frame !== 0) return;
			frame = requestAnimationFrame(measure);
		};
		measure();
		const observer = new ResizeObserver(later);
		observer.observe(content);
		window.addEventListener("resize", later);
		return () => {
			cancelAnimationFrame(frame);
			observer.disconnect();
			window.removeEventListener("resize", later);
		};
	}, [anchor, hidden]);
	return rect;
}
/**
* Reserve a strip at the top of the conversation body for the companion while
* she is expanded. The scroll body stays a direct flex child, so its scrolling
* and composer behavior do not change; the strip sits outside the scrollport
* and can never cover a chat message.
*/
function useReservedSpace(anchor, height) {
	(0, react.useEffect)(() => {
		const content = anchor?.closest("[data-conversation-content]");
		if (content === null || content === void 0) return;
		const previous = content.style.paddingTop;
		content.style.paddingTop = height > 0 ? `${height}px` : "";
		return () => {
			content.style.paddingTop = previous;
		};
	}, [anchor, height]);
}
async function control(sessionId, action, mode) {
	const response = await fetch(CONTROL_PATH, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(mode === void 0 ? {
			session: sessionId,
			action
		} : {
			session: sessionId,
			action,
			mode
		})
	});
	if (!response.ok) {
		const body = await response.text().catch(() => "");
		throw new Error(`control ${action} failed${body === "" ? "" : `: ${body.slice(0, 120)}`}`);
	}
}
function statusText(state, link, t) {
	if (state === null) return link === "reconnecting" ? t("status.connecting") : t("status.idle");
	if (!state.voiceReady && !state.viduReady) return t("status.unconfigured");
	if (state.error !== null && !state.speaking) return `${t("status.error")}: ${state.error}`;
	if (state.phase === "idle") {
		if (state.billed !== null) return t("status.billed", { seconds: Math.round(state.billed) });
		return t("status.idle");
	}
	if (state.speaking) return t("status.speaking");
	if (state.thinking) return t("status.thinking");
	if (state.phase === "connecting") return t("status.connecting");
	if (state.phase === "live") return state.mode === "voice" ? t("status.voice") : t("status.live");
	if (state.billed !== null) return t("status.billed", { seconds: Math.round(state.billed) });
	return t("status.idle");
}

// src/client/style.ts
const STYLE = `
.noesia-layer { font-family: inherit; }
.noesia-btn {
  width: 34px; height: 34px; padding: 0; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  border: 1px solid var(--dsw-alias-border-l1);
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 88%, transparent);
  color: var(--dsw-alias-label-secondary);
  box-shadow: 0 4px 14px rgba(15, 18, 25, 0.10);
  cursor: pointer; pointer-events: auto;
  transition: transform 140ms ease, color 140ms ease, opacity 140ms ease;
  backdrop-filter: blur(10px);
}
.noesia-btn:hover { transform: translateY(-1px); color: var(--dsw-alias-label-primary); }
.noesia-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.noesia-btn[disabled] { opacity: 0.35; cursor: default; transform: none; }
.noesia-btn-danger { color: var(--dsw-alias-state-error-primary); }
.noesia-menu-item {
  width: 100%; padding: 7px 9px; border: 0; border-radius: 9px;
  display: flex; flex-direction: column; align-items: flex-start; gap: 1px;
  background: transparent; color: var(--dsw-alias-label-primary);
  font: inherit; text-align: left; cursor: pointer;
}
.noesia-menu-item small { color: var(--dsw-alias-label-secondary); font-size: 10px; line-height: 14px; }
.noesia-menu-item:hover:not([disabled]) { background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 70%, var(--dsw-alias-brand-primary) 30%); }
.noesia-menu-item[data-current="true"] { color: var(--dsw-alias-brand-primary); }
.noesia-menu-item[disabled] { opacity: 0.38; cursor: default; }
.noesia-bubble:hover { transform: scale(1.04); }
.noesia-pulse { animation: noesia-pulse 2.4s ease-in-out infinite; }
.noesia-in { animation: noesia-in 220ms ease-out both; }
.noesia-stage { animation: noesia-breathe 5.2s ease-in-out infinite; transform-origin: 50% 70%; }
.noesia-status-dot { width: 6px; height: 6px; border-radius: 50%; flex: none; background: var(--dsw-alias-label-secondary); opacity: .55; }
.noesia-status-dot[data-presence="listening"] { background: var(--dsw-alias-brand-primary); opacity: .9; animation: noesia-dot 2.6s ease-in-out infinite; }
.noesia-status-dot[data-presence="connecting"] { background: var(--dsw-alias-brand-primary); opacity: .8; animation: noesia-dot 1s ease-in-out infinite; }
.noesia-status-dot[data-presence="thinking"] { background: #d6a347; opacity: 1; animation: noesia-dot 1.1s ease-in-out infinite; }
.noesia-status-dot[data-presence="speaking"] { background: var(--dsw-alias-state-success-primary); opacity: 1; }
.noesia-status-dot[data-presence="error"] { background: var(--dsw-alias-state-error-primary); opacity: 1; }
.noesia-eq { display: inline-flex; align-items: flex-end; gap: 2px; height: 12px; margin-left: 1px; }
.noesia-eq i { display: block; width: 2px; border-radius: 2px; background: currentColor; animation: noesia-eq .8s ease-in-out infinite; }
.noesia-eq i:nth-child(2) { animation-delay: .12s; }
.noesia-eq i:nth-child(3) { animation-delay: .24s; }
.noesia-eq i:nth-child(4) { animation-delay: .36s; }
.noesia-think { display: inline-flex; gap: 2px; margin-left: 1px; }
.noesia-think i { width: 3px; height: 3px; border-radius: 50%; background: currentColor; animation: noesia-think 1.2s ease-in-out infinite; }
.noesia-think i:nth-child(2) { animation-delay: .15s; }
.noesia-think i:nth-child(3) { animation-delay: .3s; }
@keyframes noesia-in { from { opacity: 0; transform: translateY(4px) translateX(-50%) scale(.98); } to { opacity: 1; transform: translateY(0) translateX(-50%) scale(1); } }
@keyframes noesia-pulse { 0%,100% { opacity: .55; transform: scale(.98); } 50% { opacity: .95; transform: scale(1.02); } }
@keyframes noesia-breathe { 0%,100% { transform: scale(1); } 50% { transform: scale(1.008); } }
@keyframes noesia-dot { 0%,100% { opacity: .5; } 50% { opacity: 1; } }
@keyframes noesia-eq { 0%,100% { height: 3px; opacity: .55; } 50% { height: 11px; opacity: 1; } }
@keyframes noesia-think { 0%,100% { opacity: .3; transform: translateY(0); } 50% { opacity: 1; transform: translateY(-2px); } }
@media (prefers-reduced-motion: reduce) {
  .noesia-in, .noesia-pulse, .noesia-stage, .noesia-status-dot, .noesia-eq i, .noesia-think i { animation: none !important; }
  .noesia-btn { transition: none; }
}
`;

// src/client/widgets.tsx
function SpeakerIcon({ off }) {
	return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {
		width: "16",
		height: "16",
		viewBox: "0 0 24 24",
		"aria-hidden": "true",
		children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
			d: "M4 9.5h3.2L12 5.6v12.8L7.2 14.5H4z",
			fill: "currentColor"
		}), off ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
			d: "M16 9l4 6M20 9l-4 6",
			fill: "none",
			stroke: "currentColor",
			strokeWidth: "1.8",
			strokeLinecap: "round"
		}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
			d: "M15.5 8.6a4.6 4.6 0 0 1 0 6.8M18.2 6.2a8 8 0 0 1 0 11.6",
			fill: "none",
			stroke: "currentColor",
			strokeWidth: "1.6",
			strokeLinecap: "round"
		})]
	});
}
function PhoneIcon({ hangup = false }) {
	return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("svg", {
		width: "15",
		height: "15",
		viewBox: "0 0 24 24",
		"aria-hidden": "true",
		children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
			d: "M7.6 10.8c1.4 2.8 3.8 5.1 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1C10.6 21 3 13.4 3 4c0-.6.4-1 1-1h3.4c.6 0 1 .4 1 1 0 1.2.2 2.4.6 3.6.1.4 0 .7-.2 1l-2.2 2.2z",
			fill: "currentColor",
			transform: hangup ? "rotate(135 12 12)" : "rotate(-45 12 12)"
		})
	});
}
function CollapseIcon({ up }) {
	return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("svg", {
		width: "15",
		height: "15",
		viewBox: "0 0 24 24",
		"aria-hidden": "true",
		children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
			d: up ? "M6 14l6-6 6 6" : "M6 10l6 6 6-6",
			fill: "none",
			stroke: "currentColor",
			strokeWidth: "2",
			strokeLinecap: "round",
			strokeLinejoin: "round"
		})
	});
}
/** Presence pill under the stage: dot, one-line status, speaking/menu motion. */
function StatusPill({ t, status, presence, errorTitle, error }) {
	return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
		title: errorTitle,
		style: {
			position: "absolute",
			left: "50%",
			bottom: -2,
			transform: "translateX(-50%)",
			maxWidth: 250,
			padding: "2px 9px",
			borderRadius: 999,
			display: "flex",
			alignItems: "center",
			gap: 5,
			background: "color-mix(in srgb, var(--dsw-alias-bg-layer-1) 90%, transparent)",
			border: "1px solid var(--dsw-alias-border-l1)",
			color: error ? "var(--dsw-alias-state-error-primary)" : "var(--dsw-alias-label-secondary)",
			fontSize: 11,
			lineHeight: "16px",
			whiteSpace: "nowrap",
			overflow: "hidden",
			backdropFilter: "blur(8px)"
		},
		"data-noesia": "status",
		"data-presence": presence,
		children: [
			/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
				className: "noesia-status-dot",
				"data-presence": presence,
				"aria-hidden": "true"
			}),
			/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
				style: {
					overflow: "hidden",
					textOverflow: "ellipsis"
				},
				children: status
			}),
			presence === "speaking" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
				className: "noesia-eq",
				"aria-hidden": "true",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("i", {}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("i", {}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("i", {}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("i", {})
				]
			}) : null,
			presence === "thinking" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
				className: "noesia-think",
				"aria-hidden": "true",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("i", {}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("i", {}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("i", {})
				]
			}) : null
		]
	});
}
/** Shown on the stage when the browser needs a gesture before audio may play. */
function PlayAudioButton({ t, onClick }) {
	return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
		type: "button",
		className: "noesia-btn",
		onClick,
		title: t("action.play"),
		"aria-label": t("action.play"),
		style: {
			position: "absolute",
			left: "50%",
			bottom: 12,
			transform: "translateX(-50%)"
		},
		children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(SpeakerIcon, { off: false })
	});
}
/** Right-hand controls: connect (with mode menu), hang up, collapse. */
function ControlRail({ t, canConnect, canHangup, mode, modeMenu, modeReady, onToggleMenu, onChooseMode, onHangup, onCollapse }) {
	return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
		style: {
			display: "flex",
			flexDirection: "column",
			gap: 8,
			alignSelf: "center",
			pointerEvents: "auto"
		},
		children: [
			/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				style: {
					position: "relative",
					display: "flex"
				},
				"data-noesia": "mode-picker",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
					type: "button",
					className: "noesia-btn",
					disabled: !canConnect,
					onClick: onToggleMenu,
					title: t("action.connect"),
					"aria-label": t("action.connect"),
					"aria-expanded": modeMenu,
					"data-noesia": "connect",
					children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(SpeakerIcon, { off: false })
				}), modeMenu && canConnect ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "noesia-menu",
					role: "menu",
					"aria-label": t("mode.choose"),
					"data-noesia": "mode-menu",
					style: {
						position: "absolute",
						left: 42,
						top: 0,
						width: 172,
						padding: 6,
						display: "flex",
						flexDirection: "column",
						gap: 4,
						zIndex: 50,
						borderRadius: 14,
						border: "1px solid var(--dsw-alias-border-l1)",
						background: "var(--dsw-alias-bg-layer-1)",
						boxShadow: "0 12px 30px rgba(15, 18, 25, 0.18)"
					},
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
						type: "button",
						className: "noesia-menu-item",
						role: "menuitem",
						"data-current": mode === "vidu" ? "true" : void 0,
						disabled: !modeReady("vidu"),
						onClick: () => {
							onChooseMode("vidu");
						},
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("mode.vidu") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("small", { children: t("mode.viduHint") })]
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
						type: "button",
						className: "noesia-menu-item",
						role: "menuitem",
						"data-current": mode === "voice" ? "true" : void 0,
						disabled: !modeReady("voice"),
						onClick: () => {
							onChooseMode("voice");
						},
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("mode.voice") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("small", { children: t("mode.voiceHint") })]
					})]
				}) : null]
			}),
			/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
				type: "button",
				className: "noesia-btn noesia-btn-danger",
				disabled: !canHangup,
				onClick: onHangup,
				title: t("action.stop"),
				"aria-label": t("action.stop"),
				"data-noesia": "hangup",
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(PhoneIcon, { hangup: true })
			}),
			/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
				type: "button",
				className: "noesia-btn",
				onClick: onCollapse,
				title: t("action.collapse"),
				"aria-label": t("action.collapse"),
				"data-noesia": "collapse",
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(CollapseIcon, { up: false })
			})
		]
	});
}
/** Collapsed state: the small avatar button that reopens the layer. */
function Bubble({ t, style, speaking, accent, onExpand }) {
	return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
		type: "button",
		className: "noesia-bubble noesia-btn",
		style,
		title: t("action.expand"),
		"aria-label": t("action.expand"),
		onClick: onExpand,
		children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("img", {
			src: "/noesia/media/avatar.png",
			alt: "",
			style: {
				width: "100%",
				height: "100%",
				objectFit: "cover",
				objectPosition: "50% 12%"
			}
		}), speaking ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
			style: {
				position: "absolute",
				inset: -2,
				borderRadius: "50%",
				border: `2px solid ${accent}`,
				opacity: .7
			},
			className: "noesia-pulse"
		}) : null]
	});
}

// src/client/avatar.tsx
function AvatarLayer({ hero, children, t }) {
	const [anchor, setAnchor] = (0, react.useState)(null);
	const sessionId = useSessionId(anchor);
	const hidden = hero || sessionId === void 0;
	const rect = useChatRect(anchor, hidden);
	const [voiceBlocked, setVoiceBlocked] = (0, react.useState)(false);
	const [dictating, setDictating] = (0, react.useState)(false);
	const dictatingRef = (0, react.useRef)(false);
	const thinkingRef = (0, react.useRef)(false);
	const dictationTimer = (0, react.useRef)(null);
	const pcmPlayer = (0, react.useRef)(null);
	const handlePcm = (0, react.useCallback)((cue) => {
		if (cue.stop) {
			pcmPlayer.current?.stop();
			return;
		}
		const player = pcmPlayer.current ?? new PcmPlayer();
		pcmPlayer.current = player;
		if (cue.pcm === void 0) return;
		if (dictatingRef.current) player.suspend();
		player.push(cue.pcm).then(() => {
			setVoiceBlocked(player.suspended);
		}).catch(() => {
			setVoiceBlocked(true);
		});
	}, []);
	const feed = useCompanion(hidden ? void 0 : sessionId, handlePcm);
	const state = feed.state;
	const [mode, setMode] = (0, react.useState)(readMode);
	const [modeMenu, setModeMenu] = (0, react.useState)(false);
	const [manual, setManual] = (0, react.useState)(null);
	const [idleVideo, setIdleVideo] = (0, react.useState)(null);
	const [liveKeyed, setLiveKeyed] = (0, react.useState)(false);
	const [liveFallback, setLiveFallback] = (0, react.useState)(false);
	const [actionError, setActionError] = (0, react.useState)(null);
	const liveKeyedRef = (0, react.useRef)(false);
	const liveFrameAt = (0, react.useRef)(0);
	const handleLiveFrame = (0, react.useCallback)(() => {
		liveFrameAt.current = Date.now();
		if (!liveKeyedRef.current) {
			liveKeyedRef.current = true;
			setLiveKeyed(true);
		}
	}, []);
	const handleKeyerUnavailable = (0, react.useCallback)(() => {
		setLiveFallback(true);
	}, []);
	const rtc = useViduRtc(state?.mode === "vidu" ? state.rtc : null);
	(0, react.useEffect)(() => {
		if (idleVideo === null) return;
		idleVideo.muted = true;
		idleVideo.play().catch(() => void 0);
	}, [idleVideo]);
	(0, react.useEffect)(() => {
		thinkingRef.current = state?.thinking === true;
	}, [state?.thinking]);
	(0, react.useEffect)(() => {
		const finish = (active) => {
			if (dictationTimer.current !== null) {
				clearTimeout(dictationTimer.current);
				dictationTimer.current = null;
			}
			if (active) {
				if (!dictatingRef.current) {
					dictatingRef.current = true;
					setDictating(true);
					pcmPlayer.current?.suspend();
				}
				return;
			}
			if (!dictatingRef.current) return;
			if (mode === "vidu") {
				dictatingRef.current = false;
				setDictating(false);
				return;
			}
			dictationTimer.current = setTimeout(() => {
				dictationTimer.current = null;
				if (thinkingRef.current) pcmPlayer.current?.stop();
				else pcmPlayer.current?.resume();
				dictatingRef.current = false;
				setDictating(false);
			}, 900);
		};
		const read = () => {
			const phase = document.querySelector("[data-voice-activity]")?.dataset.voiceActivity ?? "idle";
			finish(phase === "recording" || phase === "transcribing");
		};
		const observer = new MutationObserver(read);
		observer.observe(document.body, {
			attributes: true,
			attributeFilter: ["data-voice-activity"],
			childList: true,
			subtree: true
		});
		read();
		return () => {
			observer.disconnect();
			if (dictationTimer.current !== null) clearTimeout(dictationTimer.current);
			dictationTimer.current = null;
		};
	}, [mode]);
	(0, react.useEffect)(() => {
		if (!rtc.joined) return;
		rtc.setAudioMuted(dictating);
	}, [
		rtc.joined,
		rtc.setAudioMuted,
		dictating
	]);
	(0, react.useEffect)(() => {
		if (state?.error !== null && state?.error !== void 0) console.error("[noesia] voice error:", state.error);
	}, [state?.error]);
	(0, react.useEffect)(() => () => {
		pcmPlayer.current?.close();
		pcmPlayer.current = null;
	}, []);
	(0, react.useEffect)(() => {
		if (state?.mode === "voice" && state.phase !== "idle") return;
		pcmPlayer.current?.stop();
		setVoiceBlocked(false);
	}, [state?.mode, state?.phase]);
	const collapsed = manual === "closed";
	const stageHeight = rect !== null && rect.width < 560 ? 120 : 148;
	useReservedSpace(anchor, hidden || collapsed || rect === null ? 0 : stageHeight + 12);
	const accent = "var(--dsw-alias-brand-primary)";
	const connect = async (selected) => {
		if (sessionId === void 0) return;
		setActionError(null);
		try {
			await control(sessionId, "connect", selected);
		} catch (error) {
			setActionError(error instanceof Error ? error.message : String(error));
		}
	};
	const chooseMode = (next) => {
		setMode(next);
		writeMode(next);
		setModeMenu(false);
		if (next === "voice") {
			const player = pcmPlayer.current ?? new PcmPlayer();
			pcmPlayer.current = player;
			player.start().then(() => {
				setVoiceBlocked(false);
			}).catch(() => {
				setVoiceBlocked(true);
			});
		}
		connect(next);
	};
	const stop = async () => {
		if (sessionId === void 0) return;
		setActionError(null);
		setModeMenu(false);
		try {
			await control(sessionId, "stop");
		} catch (error) {
			setActionError(error instanceof Error ? error.message : String(error));
		}
	};
	const playVoice = () => {
		const player = pcmPlayer.current;
		if (player === null) return;
		player.resume().then(() => {
			setVoiceBlocked(false);
		}).catch(() => {
			setVoiceBlocked(true);
		});
	};
	const playRtc = () => {
		rtc.play();
	};
	const liveJoined = rtc.joined && state?.rtc !== null && state?.rtc !== void 0;
	const idleVisible = !liveJoined || !liveKeyed && !liveFallback;
	const idleActive = !hidden && !collapsed && idleVisible;
	const avatarWidth = Math.round((stageHeight + 10) * .75);
	const rawVideoStyle = {
		position: "fixed",
		top: rect === null ? 0 : rect.top + 4,
		left: rect === null ? 0 : rect.left + rect.width / 2 - avatarWidth / 2,
		width: avatarWidth,
		height: stageHeight + 10,
		objectFit: "cover",
		borderRadius: 30,
		background: "#111014",
		boxShadow: "0 18px 42px rgba(15, 18, 25, 0.22)",
		zIndex: 39,
		pointerEvents: "none",
		opacity: liveJoined && !liveKeyed && liveFallback && !collapsed && rect !== null ? 1 : 0
	};
	(0, react.useEffect)(() => {
		if (!liveJoined) {
			liveKeyedRef.current = false;
			liveFrameAt.current = 0;
			setLiveKeyed(false);
			setLiveFallback(false);
			return;
		}
		setLiveFallback(false);
		const watchdog = setInterval(() => {
			if (Date.now() - liveFrameAt.current > 1500 && liveKeyedRef.current) {
				liveKeyedRef.current = false;
				setLiveKeyed(false);
			}
		}, 800);
		return () => {
			clearInterval(watchdog);
		};
	}, [liveJoined]);
	const overlay = (0, react.useMemo)(() => {
		if (rect === null) return null;
		return {
			position: "fixed",
			top: rect.top + 4,
			left: rect.left + rect.width / 2,
			width: Math.min(420, Math.max(260, rect.width - 24)),
			height: stageHeight + 10,
			transform: "translateX(-50%)",
			zIndex: 40,
			pointerEvents: "none",
			display: "flex",
			alignItems: "flex-start",
			justifyContent: "center",
			gap: 8
		};
	}, [rect, stageHeight]);
	const bubbleStyle = (0, react.useMemo)(() => {
		if (rect === null) return null;
		return {
			position: "fixed",
			top: rect.top + 4,
			left: rect.left + rect.width - 50,
			width: 36,
			height: 36,
			borderRadius: "50%",
			zIndex: 40,
			pointerEvents: "auto",
			overflow: "hidden",
			cursor: "pointer",
			border: "1px solid var(--dsw-alias-border-l1)",
			background: "var(--dsw-alias-bg-layer-1)",
			boxShadow: "0 4px 14px rgba(15, 18, 25, 0.14)",
			padding: 0
		};
	}, [rect]);
	const videoNote = state?.mode === "vidu" && state.phase === "live" ? state.rtc === null ? t("status.videoUnavailable") : rtc.error !== null ? t("status.videoError") : !liveJoined ? t("status.videoWaiting") : null : null;
	const speaking = state?.speaking === true || rtc.audible;
	const displayState = state !== null && speaking && !state.speaking ? {
		...state,
		speaking
	} : state;
	const status = actionError !== null ? actionError : videoNote !== null ? speaking ? `${t("status.speaking")} · ${videoNote}` : videoNote : statusText(displayState, feed.link, t);
	const canConnect = state === null || state.phase === "idle" && (state.voiceReady || state.viduReady);
	const canHangup = state !== null && (state.phase === "live" || state.phase === "connecting" || state.speaking);
	const presence = actionError !== null || state !== null && state.error !== null && !speaking ? "error" : state?.phase === "connecting" ? "connecting" : speaking ? "speaking" : state?.thinking === true ? "thinking" : state?.phase === "live" ? "listening" : "idle";
	const modeReady = (candidate) => state === null || (candidate === "voice" ? state.voiceReady : state.viduReady);
	const errorTone = actionError !== null || state?.error !== null && state?.error !== void 0;
	const errorTitle = actionError ?? (state?.phase === "live" && rtc.error !== null ? rtc.error : state?.phase === "live" && state.rtc === null ? t("status.videoUnavailable") : state?.error) ?? void 0;
	return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
		children,
		/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
			ref: setAnchor,
			"data-noesia": "anchor",
			style: { display: "none" },
			"aria-hidden": "true"
		}),
		/* @__PURE__ */ (0, react_jsx_runtime.jsx)("style", { children: STYLE }),
		hidden ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
			/* @__PURE__ */ (0, react_jsx_runtime.jsx)("video", {
				ref: setIdleVideo,
				src: "/noesia/media/idle.mp4",
				autoPlay: true,
				loop: true,
				muted: true,
				playsInline: true,
				preload: "auto",
				"data-noesia": "idle-source",
				style: {
					position: "fixed",
					width: 360,
					height: 480,
					opacity: 0,
					pointerEvents: "none",
					top: 0,
					left: 0,
					zIndex: -1
				},
				"aria-hidden": "true"
			}),
			/* @__PURE__ */ (0, react_jsx_runtime.jsx)("video", {
				ref: rtc.setVideo,
				autoPlay: true,
				playsInline: true,
				"data-noesia": "rtc-source",
				style: rawVideoStyle,
				"aria-hidden": "true"
			}),
			collapsed && bubbleStyle !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Bubble, {
				t,
				style: bubbleStyle,
				speaking,
				accent,
				onExpand: () => {
					setManual("open");
				}
			}) : null,
			!collapsed && overlay !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "noesia-layer noesia-in",
				style: overlay,
				role: "region",
				"aria-label": t("aria.avatar"),
				"data-noesia": "overlay",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "noesia-stage",
					style: {
						position: "relative",
						height: "100%",
						aspectRatio: "3 / 4",
						pointerEvents: "none"
					},
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						style: {
							position: "absolute",
							inset: 0,
							borderRadius: 30,
							overflow: "hidden",
							background: "transparent"
						},
						children: [
							idleVideo !== null && rect !== null && idleVisible ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								style: {
									position: "absolute",
									inset: 0,
									filter: "brightness(1.1) saturate(1.03)"
								},
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(CanvasKeyer, {
									video: idleVideo,
									active: idleActive
								})
							}) : null,
							rtc.video !== null && liveJoined ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								style: {
									position: "absolute",
									inset: 0,
									opacity: liveKeyed ? 1 : 0
								},
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(CanvasKeyer, {
									video: rtc.video,
									active: !hidden && !collapsed && liveJoined,
									onFrame: handleLiveFrame,
									onUnavailable: handleKeyerUnavailable
								})
							}) : null,
							voiceBlocked ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(PlayAudioButton, {
								t,
								onClick: playVoice
							}) : null,
							rtc.audioBlocked ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(PlayAudioButton, {
								t,
								onClick: playRtc
							}) : null
						]
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(StatusPill, {
						t,
						status,
						presence,
						errorTitle,
						error: errorTone
					})]
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ControlRail, {
					t,
					canConnect,
					canHangup,
					mode,
					modeMenu,
					modeReady,
					onToggleMenu: () => {
						setModeMenu((open) => !open);
					},
					onChooseMode: chooseMode,
					onHangup: () => {
						stop();
					},
					onCollapse: () => {
						setManual("closed");
					}
				})]
			}) : null
		] })
	] });
}

// src/client/config-page.tsx
function stringOf(value) {
	return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}
function draftOf(value) {
	const source = value ?? {};
	return {
		viduApiKey: stringOf(source.viduApiKey),
		deepseekApiKey: stringOf(source.deepseekApiKey),
		voiceId: stringOf(source.voiceId) || "stella",
		maxSpeakChars: stringOf(source.maxSpeakChars ?? 4e3),
		viduModel: stringOf(source.viduModel) || "vidu-s2",
		viduApiHost: stringOf(source.viduApiHost) || "https://api.vidu.cn",
		deepseekTtsUrl: stringOf(source.deepseekTtsUrl) || "https://api.deepseek.com/v1/tools/tts"
	};
}
function ConfigPage({ forms, t }) {
	const describe = forms?.describe();
	const [describeSnapshot, setDescribeSnapshot] = (0, react.useState)(() => describe?.getSnapshot() ?? { status: "idle" });
	const [form, setForm] = (0, react.useState)(void 0);
	const [snapshot, setSnapshot] = (0, react.useState)(() => form?.getSnapshot() ?? {
		status: "unavailable",
		writable: false
	});
	const [draft, setDraft] = (0, react.useState)(() => draftOf(snapshot.value));
	const [notice, setNotice] = (0, react.useState)("idle");
	(0, react.useEffect)(() => {
		if (describe === void 0) return;
		describe.ensure();
		const sync = () => {
			setDescribeSnapshot(describe.getSnapshot());
		};
		sync();
		return describe.subscribe(sync);
	}, [describe]);
	const namespace = (0, react.useMemo)(() => {
		const rows = describeSnapshot.view?.namespaces ?? [];
		return rows.find((row) => row.ns === "include:noesia" || row.ns === "noesia")?.ns ?? rows.find((row) => row.ns.includes("noesia"))?.ns;
	}, [describeSnapshot]);
	(0, react.useEffect)(() => {
		if (forms === void 0 || namespace === void 0) {
			setForm(void 0);
			return;
		}
		setForm(forms.get(namespace));
	}, [forms, namespace]);
	(0, react.useEffect)(() => {
		if (form === void 0) {
			setSnapshot({
				status: "unavailable",
				writable: false
			});
			return;
		}
		const sync = () => {
			setSnapshot(form.getSnapshot());
		};
		sync();
		return form.subscribe(sync);
	}, [form]);
	(0, react.useEffect)(() => {
		if (snapshot.status !== "ready") return;
		setDraft(draftOf(snapshot.value));
		setNotice((current) => current === "saved" || current === "failed" ? current : "idle");
	}, [snapshot.status, snapshot.revision]);
	const base = (0, react.useMemo)(() => draftOf(snapshot.value), [snapshot.value]);
	const dirty = Object.keys(draft).some((key) => draft[key] !== base[key]);
	const editable = snapshot.status === "ready" && snapshot.writable && notice !== "saving";
	const set = (key, value) => {
		setDraft((previous) => ({
			...previous,
			[key]: value
		}));
		setNotice("idle");
	};
	const save = async () => {
		if (form === void 0) return;
		const operations = [];
		for (const key of Object.keys(draft)) {
			if (draft[key] === base[key]) continue;
			let value = draft[key].trim();
			if (key === "maxSpeakChars") {
				const chars = Number(draft.maxSpeakChars);
				if (!Number.isFinite(chars)) {
					setNotice("failed");
					return;
				}
				value = Math.min(8e3, Math.max(200, Math.round(chars)));
			}
			operations.push({
				op: "set",
				path: [key],
				value
			});
		}
		if (operations.length === 0) {
			setNotice("unchanged");
			return;
		}
		setNotice("saving");
		try {
			const ok = await form.mutate(operations, snapshot.revision);
			setNotice(ok ? "saved" : "failed");
		} catch {
			setNotice("failed");
		}
	};
	if (form === void 0 && describeSnapshot.status !== "ready" && describeSnapshot.status !== "error") return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("section", {
		className: "noesia-config",
		"data-noesia": "config",
		children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("config.loading") })
	});
	if (snapshot.status === "loading") return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("section", {
		className: "noesia-config",
		"data-noesia": "config",
		children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("config.loading") })
	});
	if (snapshot.status === "unavailable") return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
		className: "noesia-config",
		"data-noesia": "config",
		children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("config.unavailable") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
			className: "noesia-config-hint",
			children: t("config.unavailableHint")
		})]
	});
	return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
		className: "noesia-config",
		"data-noesia": "config",
		children: [
			/* @__PURE__ */ (0, react_jsx_runtime.jsx)("style", { children: `
        .noesia-config { display: flex; flex-direction: column; gap: 12px; padding: 14px 16px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); }
        .noesia-config h4 { margin: 0; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-primary); }
        .noesia-config p { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
        .noesia-config-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 14px; }
        .noesia-config-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
        .noesia-config-field > span { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
        .noesia-config input, .noesia-config select {
          width: 100%; box-sizing: border-box; height: 32px; padding: 0 9px;
          border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px;
          background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary);
          font: inherit; font-size: 13px; outline: none;
        }
        .noesia-config input:focus, .noesia-config select:focus { border-color: var(--dsw-alias-brand-primary); }
        .noesia-config input:disabled, .noesia-config select:disabled { opacity: .55; }
        .noesia-config details { border-top: 1px dashed var(--dsw-alias-border-l1); padding-top: 10px; }
        .noesia-config summary { cursor: pointer; font-size: 12px; color: var(--dsw-alias-label-secondary); }
        .noesia-config-actions { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
        .noesia-config-status { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
        .noesia-config-status[data-tone="error"] { color: var(--dsw-alias-state-error-primary); }
        .noesia-config-status[data-tone="done"] { color: var(--dsw-alias-state-success-primary); }
        .noesia-config-save {
          height: 30px; padding: 0 14px; border: none; border-radius: 8px;
          background: var(--dsw-alias-brand-primary); color: #fff;
          font: inherit; font-size: 13px; cursor: pointer;
        }
        .noesia-config-save:disabled { opacity: .45; cursor: default; }
        .noesia-config-hint { font-size: 11px; line-height: 17px; color: var(--dsw-alias-label-secondary); }
        @media (max-width: 620px) { .noesia-config-grid { grid-template-columns: 1fr; } }
      ` }),
			/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h4", { children: t("config.title") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("config.description") })] }),
			/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "noesia-config-grid",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
						className: "noesia-config-field",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("config.viduKey") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							type: "password",
							value: draft.viduApiKey,
							disabled: !editable,
							autoComplete: "off",
							spellCheck: false,
							placeholder: t("config.placeholderVidu"),
							onChange: (event) => {
								set("viduApiKey", event.target.value);
							}
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
						className: "noesia-config-field",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("config.deepseekKey") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							type: "password",
							value: draft.deepseekApiKey,
							disabled: !editable,
							autoComplete: "off",
							spellCheck: false,
							placeholder: t("config.placeholderDeepseek"),
							onChange: (event) => {
								set("deepseekApiKey", event.target.value);
							}
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
						className: "noesia-config-field",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("config.voice") }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
							value: draft.voiceId,
							disabled: !editable,
							onChange: (event) => {
								set("voiceId", event.target.value);
							},
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
								value: "stella",
								children: "stella"
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
								value: "tide",
								children: "tide"
							})]
						})]
					})
				]
			}),
			/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("details", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("summary", { children: t("config.advanced") }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "noesia-config-grid",
				style: { marginTop: 10 },
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
						className: "noesia-config-field",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("config.viduModel") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							value: draft.viduModel,
							disabled: !editable,
							onChange: (event) => {
								set("viduModel", event.target.value);
							}
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
						className: "noesia-config-field",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("config.viduHost") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							value: draft.viduApiHost,
							disabled: !editable,
							onChange: (event) => {
								set("viduApiHost", event.target.value);
							}
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
						className: "noesia-config-field",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("config.ttsUrl") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							value: draft.deepseekTtsUrl,
							disabled: !editable,
							onChange: (event) => {
								set("deepseekTtsUrl", event.target.value);
							}
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
						className: "noesia-config-field",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("config.maxChars") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							type: "number",
							min: 200,
							max: 8e3,
							value: draft.maxSpeakChars,
							disabled: !editable,
							onChange: (event) => {
								set("maxSpeakChars", event.target.value);
							}
						})]
					})
				]
			})] }),
			/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "noesia-config-actions",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
					className: "noesia-config-status",
					"data-tone": notice === "failed" ? "error" : notice === "saved" ? "done" : void 0,
					role: "status",
					children: notice === "saving" ? t("config.saving") : notice === "saved" ? t("config.saved") : notice === "failed" ? t("config.failed") : notice === "unchanged" ? t("config.noChange") : !snapshot.writable ? t("config.readonly") : t("config.keysHint")
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
					type: "button",
					className: "noesia-config-save",
					disabled: !editable || !dirty,
					onClick: () => {
						save();
					},
					children: t("config.save")
				})]
			}),
			/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
				className: "noesia-config-hint",
				children: t("config.restartHint")
			})
		]
	});
}

// src/client/locales.ts
const en = {
	"status.idle": "Ready",
	"status.connecting": "Connecting…",
	"status.speaking": "Speaking",
	"status.thinking": "Thinking",
	"status.voice": "Voice",
	"status.live": "Listening",
	"status.videoWaiting": "Connecting video…",
	"status.videoError": "Video connection failed",
	"status.videoUnavailable": "Video unavailable (no RTC credentials)",
	"status.error": "Voice error",
	"status.unconfigured": "Voice not configured",
	"status.billed": "Last session {seconds}s",
	"action.connect": "Connect",
	"action.stop": "Hang up",
	"mode.choose": "Choose call mode",
	"mode.vidu": "Vidu avatar",
	"mode.viduHint": "Avatar video and lip-sync",
	"mode.voice": "Voice",
	"mode.voiceHint": "Audio only",
	"action.collapse": "Collapse Noesia",
	"action.expand": "Expand Noesia",
	"action.play": "Play voice",
	"aria.avatar": "Noesia voice companion",
	"config.title": "Voice connection",
	"config.description": "DeepSeek key is required; Vidu key is only for the avatar mode. Native chat and voice input stay unchanged.",
	"config.viduKey": "Vidu API key (avatar mode only)",
	"config.deepseekKey": "DeepSeek API key (TTS only)",
	"config.voice": "Voice",
	"config.advanced": "Advanced",
	"config.viduModel": "Vidu model",
	"config.viduHost": "Vidu API host",
	"config.ttsUrl": "DeepSeek TTS URL",
	"config.maxChars": "Max characters per reply",
	"config.save": "Save",
	"config.saving": "Saving…",
	"config.saved": "Saved. The configuration is live.",
	"config.failed": "Save failed. The configuration may be overridden.",
	"config.noChange": "No changes.",
	"config.loading": "Reading configuration…",
	"config.unavailable": "This profile cannot edit the plugin configuration.",
	"config.unavailableHint": "Reload the page after the plugin has started, or edit the profile configuration directly.",
	"config.readonly": "The configuration is overridden by a higher layer and cannot be edited here.",
	"config.keysHint": "Keys live in the profile configuration. The UI masks them, but the file itself is plain text.",
	"config.restartHint": "These fields update live. If the avatar does not reconnect, refresh the page once.",
	"config.placeholderVidu": "vda_...",
	"config.placeholderDeepseek": "sk-..."
};
const zh = {
	"status.idle": "待机",
	"status.connecting": "正在接通…",
	"status.speaking": "说话中",
	"status.thinking": "在想",
	"status.voice": "语音中",
	"status.live": "聆听中",
	"status.videoWaiting": "画面接通中…",
	"status.videoError": "画面连接失败",
	"status.videoUnavailable": "画面不可用（Vidu 未返回 RTC 凭证）",
	"status.error": "语音出错",
	"status.unconfigured": "未配置语音",
	"status.billed": "上次通话 {seconds} 秒",
	"action.connect": "接通",
	"action.stop": "挂断",
	"mode.choose": "选择接通方式",
	"mode.vidu": "Vidu 数字人",
	"mode.viduHint": "数字人画面 + 口型",
	"mode.voice": "语音",
	"mode.voiceHint": "只播放声音",
	"action.collapse": "收起 Noesia",
	"action.expand": "展开 Noesia",
	"action.play": "播放语音",
	"aria.avatar": "Noesia 语音伴侣",
	"config.title": "语音连接",
	"config.description": "DeepSeek Key 必填；Vidu Key 只用于数字人模式。原生聊天和语音输入保持不变。",
	"config.viduKey": "Vidu API Key（仅数字人模式）",
	"config.deepseekKey": "DeepSeek API Key（仅 TTS）",
	"config.voice": "音色",
	"config.advanced": "高级",
	"config.viduModel": "Vidu 模型",
	"config.viduHost": "Vidu API 地址",
	"config.ttsUrl": "DeepSeek TTS 地址",
	"config.maxChars": "单条回复最多朗读字符数",
	"config.save": "保存",
	"config.saving": "保存中…",
	"config.saved": "已保存，配置已生效。",
	"config.failed": "保存失败，配置可能被更高层覆盖。",
	"config.noChange": "没有修改。",
	"config.loading": "正在读取配置…",
	"config.unavailable": "当前 profile 不能在这里编辑插件配置。",
	"config.unavailableHint": "等插件启动后刷新页面，或直接编辑 profile 配置。",
	"config.readonly": "配置被更高层覆盖，无法在这里编辑。",
	"config.keysHint": "密钥保存在 profile 配置里。界面会遮住输入，但配置文件本身是明文。",
	"config.restartHint": "这些字段是热更新的，保存后立即生效；如果数字人没有重新接上，刷新一次页面。",
	"config.placeholderVidu": "vda_...",
	"config.placeholderDeepseek": "sk-..."
};

// src/client/index.tsx
const inject = ["slots", "locale"];
const NS = "noesiaCompanion";
function apply(ctx) {
	const locale = ctx.locale;
	const bound = locale.bind(NS);
	const t = (key, params) => {
		let text = bound(key);
		if (params !== void 0) for (const [name, value] of Object.entries(params)) text = text.replaceAll(`{${name}}`, String(value));
		return text;
	};
	ctx.effect(() => locale.register(NS, {
		en,
		zh
	}));
	const configForms = ctx.get("configForms");
	const rawSlots = ctx.slots;
	ctx.inject(["configForms"], (configCtx) => {
		const forms = configCtx.configForms;
		configCtx.effect(() => rawSlots.inject("plugins.bundle.config", () => rawSlots.register({
			name: "plugins.bundle.config",
			key: "dsh-noesia",
			locale: NS
		}, () => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ConfigPage, {
			forms: forms ?? configForms,
			t
		}))));
	});
	ctx.effect(() => ctx.slots.inject("conversation.hero.frame", () => ctx.slots.register({
		name: "conversation.hero.frame",
		id: "noesia-avatar",
		order: 10
	}, (props) => {
		const owner = props;
		return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(AvatarLayer, {
			hero: owner.hero,
			t,
			children: owner.children
		});
	})));
}

exports.apply = apply;
exports.inject = inject;
return module.exports; } });